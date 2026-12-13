const db = require('./database');
const notifications = require('./notifications');
const logger = require('./logger').scope('OCPP');
const {
  broadcast,
  getConnectedClients,
  pendingRemoteStarts,
  trackRepeatedAuthReject,
  registerCallClientImpl,
  registerHandlersFn,
  checkConnectorErrorCooldown,
  debounceAvailabilityNotif,
} = require('./ocpp-common');
const {
  lastKnownMeterStop,
  isRealTransactionId,
  pickRecoveryCandidate,
  parseHeartbeatInterval,
} = require('./txRecovery');
const { parseSampledValues } = require('./meterSamples');
const {
  isGeneratedTag,
  registerPendingRemoteStart,
  findPendingRemoteStart,
} = require('./remoteStarts');
const { toIsoDateTime, pushChargingProfiles } = require('./chargingProfiles');
const { startBlockReason } = require('./chargepointPolicy');

const OCPP16_STANDARD_KEYS = [
  'AllowOfflineTxForUnknownId',
  'AuthorizationCacheEnabled',
  'AuthorizeRemoteTxRequests',
  'BlinkRepeat',
  'ClockAlignedDataInterval',
  'ConnectionTimeOut',
  'ConnectorPhaseRotation',
  'ConnectorPhaseRotationMaxLength',
  'HeartbeatInterval',
  'LightIntensity',
  'LocalAuthorizeOffline',
  'LocalPreAuthorize',
  'MaxEnergyOnInvalidId',
  'MeterValuesAlignedData',
  'MeterValuesAlignedDataMaxLength',
  'MeterValuesSampledData',
  'MeterValuesSampledDataMaxLength',
  'MeterValueSampleInterval',
  'MinimumStatusDuration',
  'NumberOfConnectors',
  'ResetRetries',
  'StopTransactionOnEVSideDisconnect',
  'StopTransactionOnInvalidId',
  'StopTxnAlignedData',
  'StopTxnAlignedDataMaxLength',
  'StopTxnSampledData',
  'StopTxnSampledDataMaxLength',
  'SupportedFeatureProfiles',
  'TransactionMessageAttempts',
  'TransactionMessageRetryInterval',
  'UnlockConnectorOnEVSideDisconnect',
  'WebSocketPingInterval',
  'ChargeProfileMaxStackLevel',
  'ChargingScheduleAllowedChargingRateUnit',
  'ChargingScheduleMaxPeriods',
  'ConnectorSwitch3to1PhaseSupported',
  'MaxChargingProfilesInstalled',
  'LocalAuthListEnabled',
  'LocalAuthListMaxLength',
  'SendLocalListMaxLength',
  'ReserveConnectorZeroSupported',
];

const OCPP16_CONNECTOR_STATUSES = new Set([
  'Available',
  'Preparing',
  'Charging',
  'SuspendedEVSE',
  'SuspendedEV',
  'Finishing',
  'Reserved',
  'Unavailable',
  'Faulted',
]);

const OCPP16_ERROR_CODES = new Set([
  'ConnectorLockFailure',
  'EVCommunicationError',
  'GroundFailure',
  'HighTemperature',
  'InternalError',
  'LocalListConflict',
  'NoError',
  'OtherError',
  'OverCurrentFailure',
  'OverVoltage',
  'PowerMeterFailure',
  'PowerSwitchFailure',
  'ReaderFailure',
  'ResetFailure',
  'UnderVoltage',
  'WeakSignal',
]);

const initSeqVersions = new Map();

function ocppStatusToChargingState(status) {
  const map = {
    Charging: 'Charging',
    SuspendedEV: 'SuspendedEV',
    SuspendedEVSE: 'SuspendedEVSE',
    Finishing: 'EVConnected',
    Preparing: 'EVConnected',
  };
  return map[status] ?? null;
}

function sanitizeText(value, maxLen) {
  if (value == null) return null;
  const normalized = String(value)
    .split('')
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 32 && code !== 127;
    })
    .join('')
    .replace(/[<>]/g, '')
    .trim();
  if (!normalized) return null;
  return normalized.slice(0, maxLen);
}

function sanitizeEnum(value, allowed, fallback) {
  if (typeof value !== 'string') return fallback;
  return allowed.has(value) ? value : fallback;
}

// StopTransaction.conf — idTagInfo du badge qui a arrêté la transaction. La borne met à jour
// son cache d'autorisation avec cette réponse (spec 1.6, Authorization Cache) : répondre
// Accepted pour un badge bloqué ou inconnu le ferait ensuite accepter hors ligne.
// Même règle que Authorize (mode 3 libre : tout badge accepté). Sans idTag dans la requête,
// idTagInfo est omis (champ facultatif).
function stopTransactionResponse(cp, idTag, tx) {
  if (!idTag) return {};
  if (cp.mode === 3 && !startBlockReason(cp)) return { idTagInfo: { status: 'Accepted' } };
  if (isGeneratedTag(idTag)) {
    // Badge généré (démarrage à distance) : légitime seulement pour sa propre transaction
    return { idTagInfo: { status: tx && tx.id_tag === idTag ? 'Accepted' : 'Blocked' } };
  }
  const auth = db.authorizeIdTag(idTag, cp.site_id);
  return {
    idTagInfo: {
      status: auth.status,
      ...(auth.tag && auth.tag.expiry_date
        ? { expiryDate: toIsoDateTime(auth.tag.expiry_date) }
        : {}),
    },
  };
}

// ── Commandes CSMS → borne (OCPP 1.6) ──
async function callClient16(identity, method, params) {
  const client = getConnectedClients().get(identity);
  if (!client) throw new Error(`Chargepoint ${identity} not connected`);

  const cp = db.getChargepointByIdentity(identity);
  const cpId = cp ? cp.id : null;

  if (cpId) db.addOcppMessage(cpId, 'csms', 'CALL', method, params);
  broadcast(
    'ocpp_message',
    {
      identity,
      origin: 'csms',
      message_type: 'CALL',
      action: method,
      payload: params,
    },
    cp?.site_id ?? null
  );
  logger.info(`Calling ${method} on ${identity} with params: ${JSON.stringify(params)}`);

  let result;
  try {
    result = await client.call(method, params);
  } catch (err) {
    if (cpId) db.addOcppMessage(cpId, 'chargepoint', 'CALLERROR', method, { error: err.message });
    broadcast(
      'ocpp_message',
      {
        identity,
        origin: 'chargepoint',
        message_type: 'CALLERROR',
        action: method,
        payload: { error: err.message },
      },
      cp?.site_id ?? null
    );
    logger.warn(`Error response for ${method} from ${identity}: ${err.message}`);
    throw err;
  }

  if (cpId) db.addOcppMessage(cpId, 'chargepoint', 'CALLRESULT', method, result);
  broadcast(
    'ocpp_message',
    {
      identity,
      origin: 'chargepoint',
      message_type: 'CALLRESULT',
      action: method,
      payload: result,
    },
    cp?.site_id ?? null
  );
  logger.debug(`Received response for ${method} from ${identity}: ${JSON.stringify(result)}`);

  if (method === 'GetConfiguration' && result && result.configurationKey) {
    if (cp) {
      db.bulkUpsertChargepointConfig(cp.id, result.configurationKey);
      broadcast(
        'chargepoint_config_update',
        { identity, chargepointId: cp.id },
        cp.site_id ?? null
      );
    }
  }

  return result;
}

function isDisconnectionError(e) {
  const msg = e.message || '';
  return (
    msg.includes('not connected') ||
    msg.toLowerCase().includes('disconnected') ||
    msg.includes('going away') ||
    msg.includes('socket not open')
  );
}

// ── Handlers entrants (borne → CSMS) OCPP 1.6 ──
function register16Handlers(client, loggedHandle) {
  const identity = client.identity;
  const cpRecord = db.getChargepointByIdentity(identity);
  const chargepointId = cpRecord ? cpRecord.id : null;
  let pendingStatusAfterBootCallback = null;
  let refreshTimer = null;

  // ── BootNotification ──
  loggedHandle('BootNotification', (params) => {
    clearTimeout(refreshTimer);
    const safeVendor = sanitizeText(params.chargePointVendor, 25);
    const safeModel = sanitizeText(params.chargePointModel, 20);
    const safeSerial = sanitizeText(params.chargePointSerialNumber, 25);
    const safeFirmware = sanitizeText(params.firmwareVersion, 50);
    const safeIccid = sanitizeText(params.iccid, 20);
    const safeImsi = sanitizeText(params.imsi, 20);
    const safeMeterSn = sanitizeText(params.meterSerialNumber, 25);
    const safeMeterType = sanitizeText(params.meterType, 25);

    db.updateChargepointByIdentity(identity, {
      vendor: safeVendor,
      model: safeModel,
      serial_number: safeSerial,
      firmware_version: safeFirmware,
      iccid: safeIccid,
      imsi: safeImsi,
      meter_sn: safeMeterSn,
      meter_type: safeMeterType,
      cpstatus: 'Available',
      connected: 1,
    });

    const cp = db.getChargepointByIdentity(identity);
    broadcast('chargepoint_update', cp, cp?.site_id ?? null);

    const seqVersion = (initSeqVersions.get(identity) || 0) + 1;
    initSeqVersions.set(identity, seqVersion);

    setImmediate(
      async (cp, seqVersion) => {
        if (!cp || cp.initialized) return;

        const isSuperseded = () => initSeqVersions.get(identity) !== seqVersion;

        let disconnectedDuringInit = false;
        let lastFailedStep = null;

        // Step 1/5 — ClearCache
        if (isSuperseded()) return;
        try {
          logger.debug(`[InitSeq] ${identity} step 1/5 — ClearCache`);
          await callClient16(identity, 'ClearCache', {});
        } catch (e) {
          logger.warn(`[InitSeq] ${identity} ClearCache: ${e.message}`);
          if (isDisconnectionError(e)) {
            disconnectedDuringInit = true;
            lastFailedStep = 'ClearCache';
          }
        }

        // Step 2/5 — ClearChargingProfile
        if (isSuperseded()) return;
        try {
          const existingProfiles = db.getChargingProfiles(cp.id);
          if (existingProfiles.length === 0) {
            logger.debug(`[InitSeq] ${identity} step 2/5 — ClearChargingProfile`);
            await callClient16(identity, 'ClearChargingProfile', {});
          } else {
            // Borne neuve ou réinitialisée : elle n'a pas les profils gérés, on les lui renvoie.
            // Aux reconnexions ordinaires, la borne les conserve (pas de séquence d'initialisation)
            const pushed = await pushChargingProfiles(
              '1.6',
              existingProfiles,
              (method, params) => callClient16(identity, method, params),
              (p, status) => db.updateChargingProfileStatus(p.id, status)
            );
            logger.info(
              `[InitSeq] ${identity} step 2/5 — ${pushed.sent} managed profile(s) pushed ` +
                `(${pushed.accepted} accepted, ${pushed.rejected} rejected, ${pushed.errors} error(s))`
            );
            if (pushed.lastError) throw pushed.lastError;
          }
        } catch (e) {
          logger.warn(`[InitSeq] ${identity} ClearChargingProfile: ${e.message}`);
          if (isDisconnectionError(e)) {
            disconnectedDuringInit = true;
            lastFailedStep = 'ClearChargingProfile';
          }
        }

        // Step 3/5 — GetConfiguration
        // Valeurs relevées sur la borne : la base garde la valeur voulue d'une clé verrouillée,
        // l'étape 5 compare donc à ce relevé (clé absente = relevé échoué → renvoi)
        const reported = new Map();
        const keepReported = (res) => {
          for (const item of res?.configurationKey ?? []) reported.set(item.key, item.value);
        };
        if (isSuperseded()) return;
        try {
          logger.debug(`[InitSeq] ${identity} step 3/5 — GetConfiguration (all keys)`);
          keepReported(await callClient16(identity, 'GetConfiguration', {}));
        } catch (e) {
          logger.warn(
            `[InitSeq] ${identity} GetConfiguration (all keys): ${e.message} — falling back to paginated`
          );
          if (isDisconnectionError(e)) {
            disconnectedDuringInit = true;
            lastFailedStep = 'GetConfiguration';
          }

          if (!isSuperseded()) {
            let maxKeys = 20;
            try {
              const res = await callClient16(identity, 'GetConfiguration', {
                key: ['GetConfigurationMaxKeys'],
              });
              const parsed = parseInt(res?.configurationKey?.[0]?.value, 10);
              if (parsed > 0) maxKeys = parsed;
            } catch (e2) {
              logger.warn(
                `[InitSeq] ${identity} GetConfigurationMaxKeys: ${e2.message} — using default ${maxKeys}`
              );
              if (isDisconnectionError(e2)) {
                disconnectedDuringInit = true;
                lastFailedStep = lastFailedStep ?? 'GetConfiguration';
              }
            }

            logger.debug(
              `[InitSeq] ${identity} GetConfiguration paginated (maxKeys=${maxKeys}, total=${OCPP16_STANDARD_KEYS.length})`
            );
            for (let i = 0; i < OCPP16_STANDARD_KEYS.length; i += maxKeys) {
              if (isSuperseded()) break;
              const chunk = OCPP16_STANDARD_KEYS.slice(i, i + maxKeys);
              try {
                keepReported(await callClient16(identity, 'GetConfiguration', { key: chunk }));
              } catch (e2) {
                logger.warn(
                  `[InitSeq] ${identity} GetConfiguration chunk [${i}..${i + maxKeys - 1}]: ${e2.message}`
                );
                if (isDisconnectionError(e2)) {
                  disconnectedDuringInit = true;
                  lastFailedStep = lastFailedStep ?? 'GetConfiguration';
                }
              }
            }
          }
        }

        // Step 4/5 — ChangeConfiguration (global defaults)
        if (isSuperseded()) return;
        const globals = db.getEnabledInitialChargepointConfig();
        const rebootKeys = [];
        const rejectedKeys = [];
        const notSupportedKeys = [];
        for (const cfg of globals) {
          if (isSuperseded()) break;
          const current = db.getChargepointConfigByKey(cp.id, cfg.key);
          if (current?.is_override) continue;
          // La borne a déjà la bonne valeur : rien à envoyer. Comparaison au relevé de l'étape 3,
          // pas à la base : celle-ci peut être périmée (matériel remplacé, remise à zéro usine)
          // si le relevé a échoué → clé absente du relevé = renvoi
          if (reported.has(cfg.key) && reported.get(cfg.key) === cfg.value) continue;
          try {
            logger.debug(`[InitSeq] ${identity} step 4/5 — ChangeConfiguration ${cfg.key}`);
            const result = await callClient16(identity, 'ChangeConfiguration', {
              key: cfg.key,
              value: cfg.value,
            });
            if (result?.status === 'Accepted' || result?.status === 'RebootRequired') {
              db.upsertChargepointConfig(cp.id, cfg.key, cfg.value, false);
              if (result.status === 'RebootRequired') {
                logger.warn(`[InitSeq] ${identity} ChangeConfiguration ${cfg.key}: RebootRequired`);
                rebootKeys.push(cfg.key);
              }
            } else if (result.status === 'Rejected') {
              logger.warn(`[InitSeq] ${identity} ChangeConfiguration ${cfg.key}: Rejected`);
              rejectedKeys.push(cfg.key);
            } else {
              logger.warn(`[InitSeq] ${identity} ChangeConfiguration ${cfg.key}: NotSupported`);
              notSupportedKeys.push(cfg.key);
            }
          } catch (e) {
            logger.warn(`[InitSeq] ${identity} ChangeConfiguration ${cfg.key}: ${e.message}`);
            if (isDisconnectionError(e)) {
              disconnectedDuringInit = true;
              lastFailedStep = lastFailedStep ?? `ChangeConfiguration(${cfg.key})`;
            }
          }
        }

        // Step 5/5 — ChangeConfiguration (override configs)
        if (isSuperseded()) return;
        const overrideConfigs = db.getChargepointOverrideConfigs(cp.id);
        for (const cfg of overrideConfigs) {
          if (isSuperseded()) break;
          // La borne a déjà la valeur verrouillée : rien à renvoyer
          if (reported.has(cfg.key) && reported.get(cfg.key) === cfg.value) continue;
          try {
            logger.debug(
              `[InitSeq] ${identity} step 5/5 — ChangeConfiguration override ${cfg.key}`
            );
            const result = await callClient16(identity, 'ChangeConfiguration', {
              key: cfg.key,
              value: cfg.value,
            });
            // Même classement qu'à l'étape 4 : une valeur verrouillée refusée par la borne
            // n'est pas appliquée, elle doit figurer dans la notification
            if (result?.status === 'RebootRequired') {
              rebootKeys.push(cfg.key);
            } else if (result?.status !== 'Accepted') {
              logger.warn(
                `[InitSeq] ${identity} Locked ChangeConfiguration ${cfg.key}: ${result?.status}`
              );
              if (result?.status === 'Rejected') rejectedKeys.push(cfg.key);
              else notSupportedKeys.push(cfg.key);
            }
          } catch (e) {
            logger.warn(
              `[InitSeq] ${identity} Locked ChangeConfiguration ${cfg.key}: ${e.message}`
            );
            if (isDisconnectionError(e)) {
              disconnectedDuringInit = true;
              lastFailedStep = lastFailedStep ?? `ChangeConfiguration(${cfg.key})`;
            }
          }
        }

        if (isSuperseded()) return;

        if (disconnectedDuringInit) {
          logger.warn(
            `[InitSeq] ${identity} initialization interrupted at step "${lastFailedStep}" — will retry on reconnect`
          );
          return;
        }

        if (rebootKeys.length > 0 || rejectedKeys.length > 0 || notSupportedKeys.length > 0) {
          notifications
            .emit('init_config_result', { identity, rebootKeys, rejectedKeys, notSupportedKeys })
            .catch(() => {});
        }

        db.markChargepointInitialized(cp.id);
        logger.debug(`[InitSeq] ${identity} initialization sequence completed`);
      },
      cp,
      seqVersion
    );

    const hbConfig = db.getInitialChargepointConfigByKey('HeartbeatInterval');
    const heartbeatInterval = parseHeartbeatInterval(hbConfig?.value);
    return {
      status: 'Accepted',
      interval: heartbeatInterval,
      currentTime: new Date().toISOString(),
    };
  });

  // ── Heartbeat ──
  loggedHandle('Heartbeat', (_params) => {
    const cp = db.getChargepointByIdentity(identity);
    broadcast(
      'chargepoint_heartbeat',
      { identity, last_heartbeat: cp?.last_heartbeat },
      cp?.site_id ?? null
    );
    return { currentTime: new Date().toISOString() };
  });

  // ── StatusNotification ──
  loggedHandle('StatusNotification', (params) => {
    if (pendingStatusAfterBootCallback) {
      pendingStatusAfterBootCallback();
      pendingStatusAfterBootCallback = null;
    }
    const cp = db.getChargepointByIdentity(identity);
    if (cp) {
      const safeStatus = sanitizeEnum(params.status, OCPP16_CONNECTOR_STATUSES, 'Unavailable');
      const safeErrorCode = sanitizeEnum(params.errorCode, OCPP16_ERROR_CODES, 'OtherError');
      const safeInfo = sanitizeText(params.info, 255);
      const safeVendorId = sanitizeText(params.vendorId, 255);
      const safeVendorErrorCode = sanitizeText(params.vendorErrorCode, 255);

      if (params.connectorId === 0) {
        db.updateChargepointStatus(identity, safeStatus, true, {
          error_code: safeErrorCode,
          error_info: safeInfo,
          vendor_id: safeVendorId,
          vendor_error_code: safeVendorErrorCode,
        });
        db.updateChargepointByIdentity(identity, { has_connector0: 1 });
      }
      const existingConnector = db.getConnectorByChargepointAndId(cp.id, params.connectorId);
      const previousStatus = existingConnector?.cnstatus || null;
      db.upsertConnector(
        cp.id,
        params.connectorId,
        safeStatus,
        safeErrorCode,
        safeInfo,
        safeVendorId,
        safeVendorErrorCode,
        null,
        safeStatus
      );
      if (params.connectorId !== 0) {
        if (safeStatus === 'Reserved') {
          db.activateReservationByConnector(cp.id, params.connectorId);
          broadcast('reservation_updated', { chargepoint_id: cp.id }, cp.site_id ?? null);
        } else if (['Charging', 'SuspendedEV', 'SuspendedEVSE'].includes(safeStatus)) {
          const activeTx = db.getActiveTransactionByConnector(cp.id, params.connectorId);
          if (activeTx) {
            const changed = db.startUsingReservationByConnectorAndIdTag(
              cp.id,
              params.connectorId,
              activeTx.id_tag
            );
            if (changed > 0)
              broadcast('reservation_updated', { chargepoint_id: cp.id }, cp.site_id ?? null);
          }
        } else if (['Available', 'Faulted', 'Unavailable'].includes(safeStatus)) {
          db.expireActiveReservationByConnector(cp.id, params.connectorId);
          db.fulfillInUseReservationByConnector(cp.id, params.connectorId);
          broadcast('reservation_updated', { chargepoint_id: cp.id }, cp.site_id ?? null);
        }
        if (cp.cpstatus === 'Unavailable' || cp.cpstatus === 'Planned' || cp.cpstatus === null) {
          const allConnectors = db.getConnectorsByChargepoint(cp.id);
          const derivedStatus = allConnectors.some((c) => c.cnstatus !== 'Unavailable')
            ? 'Available'
            : 'Unavailable';
          db.updateChargepointStatus(identity, derivedStatus, true);
        }
        const activeTx = db
          .getTransactions({ chargepoint_id: cp.id, status: 'Active' })
          .find((t) => t.connector_id === params.connectorId);
        if (activeTx) {
          if (safeStatus === 'Available') {
            // Borne revenue Available sans StopTransaction — fermer la transaction orpheline.
            // Clôture heuristique (closed_by = server) : la spec ne garantit pas l'ordre entre
            // StatusNotification et StopTransaction ; si l'arrêt réel arrive ensuite, il corrige
            // la session (compteur, heure, raison, coût)
            db.stopTransaction(
              cp.id,
              activeTx.transaction_id,
              lastKnownMeterStop(activeTx),
              params.timestamp || new Date().toISOString(),
              'EVDisconnected',
              'server'
            );
            broadcast(
              'transaction_stop',
              {
                identity,
                transactionId: activeTx.transaction_id,
                reason: 'EVDisconnected',
              },
              cp.site_id ?? null
            );
            logger.warn(
              `StatusNotification: closed orphan transaction ${activeTx.transaction_id} on ${identity} #${params.connectorId} (no StopTransaction received)`
            );
          } else {
            const chargingState = ocppStatusToChargingState(safeStatus);
            if (chargingState !== null) {
              db.updateTransactionChargingState(cp.id, activeTx.transaction_id, chargingState);
              broadcast(
                'transaction_updated',
                {
                  identity,
                  connectorId: params.connectorId,
                  transactionId: activeTx.transaction_id,
                  charging_state: chargingState,
                },
                cp.site_id ?? null
              );
            }
          }
        }
      }
      const updatedCp = db.getChargepointByIdentity(identity);
      const connectors = db.getConnectorsByChargepoint(cp.id);
      broadcast('status_update', { chargepoint: updatedCp, connectors }, cp.site_id ?? null);
      if (
        safeStatus === 'Available' &&
        (previousStatus === 'Unavailable' || previousStatus === 'Faulted')
      ) {
        debounceAvailabilityNotif(identity, params.connectorId, () => {
          notifications
            .emit(
              'connector_available',
              {
                identity,
                connector_id: params.connectorId,
                cp_name: updatedCp ? updatedCp.cpname : null,
                cn_name:
                  connectors.find((c) => c.connector_id === params.connectorId)?.connector_name ||
                  null,
                site_name: updatedCp ? updatedCp.site_name : null,
              },
              { siteId: updatedCp ? updatedCp.site_id : null }
            )
            .catch(() => {});
        });
      }
      if (safeStatus === 'Unavailable') {
        debounceAvailabilityNotif(identity, params.connectorId, () => {
          notifications
            .emit(
              'connector_unavailable',
              {
                identity,
                connector_id: params.connectorId,
                cp_name: updatedCp ? updatedCp.cpname : null,
                cn_name:
                  connectors.find((c) => c.connector_id === params.connectorId)?.connector_name ||
                  null,
                site_name: updatedCp ? updatedCp.site_name : null,
              },
              { siteId: updatedCp ? updatedCp.site_id : null }
            )
            .catch(() => {});
        });
      }
      if (safeStatus === 'Faulted' || safeErrorCode !== 'NoError') {
        logger.warn(
          `Connector error on ${identity} #${params.connectorId}: status=${safeStatus} errorCode=${safeErrorCode}`
        );
        db.insertErrorEvent(cp.id, 'status_error', {
          ocpp_version: '1.6',
          connector_id: params.connectorId,
          status: safeStatus,
          error_code: safeErrorCode,
          vendor_id: safeVendorId,
          vendor_error_code: safeVendorErrorCode,
          info: safeInfo,
        });
        broadcast('error_event', { chargepoint_id: cp.id }, cp.site_id ?? null);
        // Faulted = panne bloquante (connector_error) ; code d'erreur sans Faulted (ex.
        // HighTemperature pendant une charge) = avertissement (connector_warning). Anti-rebond
        // distinct par niveau : une panne qui suit un avertissement du même code est notifiée.
        const notifEvent = safeStatus === 'Faulted' ? 'connector_error' : 'connector_warning';
        if (
          checkConnectorErrorCooldown(
            identity,
            params.connectorId,
            `${notifEvent}:${safeErrorCode}`
          )
        ) {
          notifications
            .emit(
              notifEvent,
              {
                identity,
                connector_id: params.connectorId,
                status: safeStatus,
                error_code: safeErrorCode,
                vendor_error_code: safeVendorErrorCode || null,
                vendor_error_label:
                  db.lookupVendorErrorCode(cp.vendor, cp.model, safeVendorErrorCode)?.label ?? null,
                info: safeInfo || null,
                cp_name: updatedCp ? updatedCp.cpname : null,
                cn_name:
                  connectors.find((c) => c.connector_id === params.connectorId)?.connector_name ||
                  null,
                site_name: updatedCp ? updatedCp.site_name : null,
              },
              { siteId: updatedCp ? updatedCp.site_id : null }
            )
            .catch(() => {});
        }
      }
      if (params.connectorId > 0 && safeStatus === 'SuspendedEV') {
        const activeTx = db
          .getTransactions({ chargepoint_id: cp.id, status: 'Active' })
          .find((t) => t.connector_id === params.connectorId);
        if (activeTx && activeTx.tag_user_id && activeTx.energy > 0) {
          notifications
            .emit(
              'charge_suspended_ev',
              {
                identity,
                connector_id: params.connectorId,
                energy_kwh: (activeTx.energy / 1000).toFixed(2),
                cp_name: updatedCp ? updatedCp.cpname : null,
                cn_name:
                  connectors.find((c) => c.connector_id === params.connectorId)?.connector_name ||
                  null,
                site_name: updatedCp ? updatedCp.site_name : null,
              },
              { userId: activeTx.tag_user_id }
            )
            .catch(() => {});
        }
      }
      if (
        cp.mode === 2 &&
        !startBlockReason(cp) &&
        params.connectorId > 0 &&
        safeStatus === 'Preparing'
      ) {
        const idTag = `MGR-${cp.site_id}`;
        const existingTag = db.getIdTagByTag(idTag);
        if (!existingTag) {
          db.createIdTag(idTag, null, cp.site_id, `Tag manager site ${cp.site_id} auto`, null, 0);
        }
        // Démarrage mémorisé avec son badge (voir remoteStarts.js)
        const pendingKey = registerPendingRemoteStart(
          pendingRemoteStarts,
          identity,
          params.connectorId,
          { source: 'remote', userId: null, idTag }
        );

        callClient16(identity, 'RemoteStartTransaction', {
          idTag,
          connectorId: params.connectorId,
        })
          .then((result) => {
            logger.info(
              `RemoteStartTransaction Plug&Charge executed for ${identity} #${params.connectorId}: ${result.status}`
            );
            if (result.status !== 'Accepted') {
              pendingRemoteStarts.delete(pendingKey);
            }
          })
          .catch((err) => {
            logger.error(
              `RemoteStartTransaction Plug&Charge mode error for ${identity} #${params.connectorId}: ${err.message}`
            );
            pendingRemoteStarts.delete(pendingKey);
          });
      }
    }
    return {};
  });

  // ── Authorize ──
  loggedHandle('Authorize', (params) => {
    if (isGeneratedTag(params.idTag)) {
      // Borne avec AuthorizeRemoteTxRequests=true : elle fait autoriser le badge d'un démarrage
      // à distance avant de démarrer. Un badge généré (ADMIN / MGR-x / WEB-x) n'est accepté
      // que si un démarrage à distance avec CE badge est en attente sur CETTE borne.
      if (findPendingRemoteStart(pendingRemoteStarts, identity, { idTag: params.idTag })) {
        logger.info(`Authorize ${identity}: generated badge accepted (pending remote start)`);
        return { idTagInfo: { status: 'Accepted' } };
      }
      if (chargepointId) {
        db.addIdTagEvent(
          chargepointId,
          null,
          params.idTag,
          'Blocked',
          'auto_tag_rfid',
          'authorize'
        );
      }
      return { idTagInfo: { status: 'Blocked' } };
    }

    const cp = db.getChargepointByIdentity(identity);
    const siteId = cp ? cp.site_id : null;
    const authResult = db.authorizeIdTag(params.idTag, siteId);

    if (cp && cp.mode === 3 && !startBlockReason(cp)) {
      logger.info(
        `Authorize result for ${identity}: Accepted (free mode, raw DB: ${authResult.status})`
      );
      return { idTagInfo: { status: 'Accepted' } };
    }

    logger.info(`Authorize result for ${identity}: ${authResult.status}`);
    if (authResult.status !== 'Accepted' && chargepointId) {
      db.addIdTagEvent(
        chargepointId,
        null,
        params.idTag,
        authResult.status,
        authResult.reason,
        'authorize'
      );
      broadcast(
        'auth_rejected',
        {
          identity,
          id_tag: params.idTag,
          status: authResult.status,
          reason: authResult.reason,
          source: 'authorize',
          cp_name: cp ? cp.cpname : null,
        },
        cp?.site_id ?? null
      );
      trackRepeatedAuthReject(params.idTag, identity, cp);
    }

    return {
      idTagInfo: {
        status: authResult.status,
        ...(authResult.tag && authResult.tag.expiry_date
          ? { expiryDate: toIsoDateTime(authResult.tag.expiry_date) }
          : {}),
      },
    };
  });

  // ── StartTransaction ──
  loggedHandle('StartTransaction', (params) => {
    logger.info(`StartTransaction from ${identity} #${params.connectorId}`);
    const cp = db.getChargepointByIdentity(identity);
    let startSource = 'rfid';
    // Démarrage à distance en attente : seulement s'il a été demandé AVEC CE BADGE. Un autre
    // badge présenté sur le connecteur pendant l'attente reste contrôlé normalement.
    const pending = findPendingRemoteStart(pendingRemoteStarts, identity, {
      connectorId: params.connectorId,
      idTag: params.idTag,
    });
    if (pending) {
      startSource = pending.entry.source || 'remote';
      pendingRemoteStarts.delete(pending.key);
    } else if (cp && cp.mode === 3) {
      startSource = 'local';
    }

    let authStatus = 'Accepted';
    let authReason = null;
    if (cp && cp.mode === 1 && startSource === 'rfid') {
      if (isGeneratedTag(params.idTag)) {
        authStatus = 'Blocked';
        authReason = 'auto_tag_rfid';
      } else {
        const siteId = cp ? cp.site_id : null;
        const authResult = db.authorizeIdTag(params.idTag, siteId);
        authStatus = authResult.status;
        authReason = authResult.reason;
      }
    }
    // Borne sans site : démarrage refusé quel que soit le mode, y compris à distance. La
    // session est enregistrée comme refusée (jamais facturée)
    const blockReason = startBlockReason(cp);
    if (blockReason) {
      authStatus = 'Blocked';
      authReason = blockReason;
    }
    if (authStatus !== 'Accepted' && chargepointId) {
      db.addIdTagEvent(chargepointId, null, params.idTag, authStatus, authReason, 'authorize');
      broadcast(
        'auth_rejected',
        {
          identity,
          id_tag: params.idTag,
          status: authStatus,
          reason: authReason,
          source: 'authorize',
          cp_name: cp ? cp.cpname : null,
        },
        cp?.site_id ?? null
      );
      trackRepeatedAuthReject(params.idTag, identity, cp);
    }

    let transactionId = 0;
    // StartTransaction rejoué (réponse perdue → la borne retente) : même connecteur, même
    // badge, même compteur, même horodatage → on renvoie la transaction déjà créée au lieu
    // de la clore comme « orpheline » puis d'en recréer une (doublon, énergie perdue).
    // Une transaction refusée est elle aussi enregistrée (statut Rejected) : on cherche le
    // doublon parmi les transactions du même statut.
    const sameStatusOnConnector = cp
      ? db
          .getTransactions({
            chargepoint_id: cp.id,
            status: authStatus === 'Accepted' ? 'Active' : 'Rejected',
          })
          .filter((t) => t.connector_id === params.connectorId)
      : [];
    const duplicate = sameStatusOnConnector.find(
      (t) =>
        t.id_tag === params.idTag &&
        t.meter_start === params.meterStart &&
        t.start_time === params.timestamp &&
        (authStatus === 'Accepted' || t.stop_time == null)
    );
    if (duplicate) {
      logger.warn(
        `StartTransaction: duplicate of ${duplicate.status} transaction ${duplicate.transaction_id} on ${identity} #${params.connectorId} (retransmission) — existing transaction returned`
      );
      transactionId = duplicate.transaction_id;
    } else if (cp && authStatus !== 'Accepted') {
      // Démarrage refusé : la borne a DÉJÀ démarré la transaction (StartTransaction.req) et
      // attend un transactionId. On l'enregistre (statut Rejected, jamais facturée) pour
      // retrouver son StopTransaction et garder l'énergie délivrée avant la coupure.
      const rejected = db.createTransaction(
        cp.id,
        params.connectorId,
        params.idTag,
        params.meterStart,
        params.timestamp,
        startSource,
        { evse_id: null, id_token_type: 'ISO14443', status: 'Rejected' }
      );
      transactionId = rejected.transaction_id;
      logger.warn(
        `StartTransaction refused (${authStatus}) on ${identity} #${params.connectorId}: transaction ${transactionId} recorded as Rejected`
      );
    } else if (cp && authStatus === 'Accepted') {
      const orphans = sameStatusOnConnector;
      for (const orphan of orphans) {
        // Le compteur au démarrage de la nouvelle session borne la précédente (clôture
        // heuristique : un StopTransaction réel arrivant ensuite corrige la session)
        db.stopTransaction(
          cp.id,
          orphan.transaction_id,
          params.meterStart,
          params.timestamp,
          'Other',
          'server'
        );
        broadcast(
          'transaction_stop',
          {
            identity,
            transactionId: orphan.transaction_id,
            reason: 'Other',
          },
          cp?.site_id ?? null
        );
        logger.warn(
          `StartTransaction: closed orphan transaction ${orphan.transaction_id} on ${identity} #${params.connectorId}`
        );
      }
      const connectorRecord = db.getConnectorByChargepointAndId(cp.id, params.connectorId);
      const initialChargingState =
        (connectorRecord && ocppStatusToChargingState(connectorRecord.cnstatus)) || 'Charging';
      const tx = db.createTransaction(
        cp.id,
        params.connectorId,
        params.idTag,
        params.meterStart,
        params.timestamp,
        startSource,
        { evse_id: null, charging_state: initialChargingState, id_token_type: 'ISO14443' }
      );
      transactionId = tx.transaction_id;
      if (params.meterStart > 0) {
        db.updateConnectorMeterValue(cp.id, params.connectorId, params.meterStart);
      }
      broadcast(
        'transaction_start',
        {
          identity,
          connectorId: params.connectorId,
          transactionId,
          idTag: params.idTag,
        },
        cp?.site_id ?? null
      );
      const siteId = cp ? cp.site_id : null;
      const connectors = db.getConnectorsByChargepoint(cp.id);
      notifications
        .emit(
          'site_transaction_started',
          {
            identity,
            connector_id: params.connectorId,
            cp_name: cp ? cp.cpname : null,
            cn_name:
              connectors.find((c) => c.connector_id === params.connectorId)?.connector_name || null,
            site_name: cp ? cp.site_name : null,
          },
          { siteId }
        )
        .catch(() => {});
      if (params.idTag) {
        const tag = db.getIdTagByTag(params.idTag, siteId);
        if (tag && tag.user_id) {
          notifications
            .emit(
              'transaction_started',
              {
                identity,
                connector_id: params.connectorId,
                transaction_id: transactionId,
                cp_name: cp ? cp.cpname : null,
                cn_name:
                  connectors.find((c) => c.connector_id === params.connectorId)?.connector_name ||
                  null,
                site_name: cp ? cp.site_name : null,
              },
              { userId: tag.user_id }
            )
            .catch(() => {});
        }
      }
      if (params.reservationId != null) {
        const reservation = db.getReservationByOcppId(cp.id, params.reservationId);
        if (reservation && reservation.status === 'Active' && reservation.id_tag === params.idTag) {
          db.updateReservationStatus(reservation.id, 'InUse');
          broadcast('reservation_updated', { chargepoint_id: cp.id }, cp.site_id ?? null);
        }
      }
    }

    return {
      transactionId: parseInt(transactionId, 10),
      idTagInfo: { status: authStatus },
    };
  });

  // ── StopTransaction ──
  loggedHandle('StopTransaction', (params) => {
    // Valider meterStop : si la borne envoie meterStop <= meter_start alors que de l'énergie
    // a été consommée (firmware en Suspended EV), corriger avec meter_start + energy
    let meterStop = params.meterStop;
    const cp = db.getChargepointByIdentity(identity);
    if (!cp) return {};
    // Transactions identifiées par (borne, transactionId)
    const preTx = db.getTransactionByTransactionId(cp.id, params.transactionId);
    if (
      preTx &&
      preTx.status === 'Active' &&
      preTx.energy != null &&
      preTx.energy > 0 &&
      (meterStop == null || meterStop <= preTx.meter_start)
    ) {
      const corrected = preTx.meter_start + preTx.energy;
      logger.warn(
        `StopTransaction meterStop incohérent (${meterStop}) sur ${identity} tx ${params.transactionId}, corrigé à ${corrected}`
      );
      meterStop = corrected;
    }

    // Transaction refusée au démarrage : on garde l'énergie délivrée, sans facturation ni
    // notification
    if (preTx?.status === 'Rejected') {
      db.stopRejectedTransaction(
        cp.id,
        params.transactionId,
        meterStop,
        params.timestamp,
        params.reason
      );
      logger.info(
        `StopTransaction for rejected transaction ${params.transactionId} on ${identity}`
      );
      return stopTransactionResponse(cp, params.idTag, preTx);
    }

    // Déjà close : retransmission (rien à faire) ou clôture heuristique du serveur que l'arrêt
    // réel de la borne corrige (compteur, heure, raison, coût) — sans nouvelle notification
    if (preTx?.status === 'Completed') {
      const corrected =
        preTx.closed_by === 'server'
          ? db.correctServerClosedTransaction(
              cp.id,
              params.transactionId,
              meterStop,
              params.timestamp,
              params.reason
            )
          : null;
      if (corrected) {
        logger.warn(
          `StopTransaction ${params.transactionId} on ${identity}: transaction closed by the server ` +
            `corrected with the real stop (meter ${preTx.meter_stop} → ${corrected.meter_stop})`
        );
        if (corrected.meter_stop != null) {
          db.updateConnectorMeterValue(cp.id, corrected.connector_id, corrected.meter_stop);
        }
        broadcast(
          'transaction_stop',
          {
            identity,
            transactionId: corrected.transaction_id,
            meterStop: corrected.meter_stop,
            reason: corrected.stop_reason,
          },
          cp.site_id ?? null
        );
      } else {
        logger.info(
          `StopTransaction ${params.transactionId} on ${identity}: transaction already closed — ignored`
        );
      }
      return stopTransactionResponse(cp, params.idTag, preTx);
    }

    let stoppedTx = null;
    let closed = false;
    if (preTx) {
      ({ tx: stoppedTx, closed } = db.stopTransaction(
        cp.id,
        params.transactionId,
        meterStop,
        params.timestamp,
        params.reason
      ));
    } else {
      // Fallback : transactionId inconnu (ex. base restaurée) → on ne devine QUE sans ambiguïté :
      //  - transactionId 0 : jamais de repli, sinon on couperait la recharge d'un autre connecteur ;
      //  - une seule transaction active sur la borne, sinon on ne sait pas laquelle clore.
      const activeTxs = db.getTransactions({ chargepoint_id: cp.id, status: 'Active' });
      const activeTx = isRealTransactionId(params.transactionId)
        ? pickRecoveryCandidate(activeTxs)
        : null;
      if (activeTx) {
        ({ tx: stoppedTx, closed } = db.stopTransaction(
          cp.id,
          activeTx.transaction_id,
          meterStop,
          params.timestamp,
          params.reason || 'Other'
        ));
        logger.warn(
          `[Recovery] StopTransaction txId inconnu ${params.transactionId} sur ${identity}, ` +
            `tx ${activeTx.transaction_id} fermée (seule transaction active)`
        );
      } else {
        logger.warn(
          `[Recovery] StopTransaction txId inconnu ${params.transactionId} sur ${identity} ignoré ` +
            `(${activeTxs.length} tx active(s), pas de repli sans ambiguïté)`
        );
      }
    }

    logger.info(`StopTransaction from ${identity} #${stoppedTx?.connector_id ?? '?'}`);
    // Notifications et diffusion uniquement si une transaction active vient réellement d'être
    // close (un StopTransaction retransmis ne renotifie pas)
    if (stoppedTx && closed) {
      const resolvedTransactionId = stoppedTx.transaction_id;
      broadcast(
        'transaction_stop',
        { identity, transactionId: resolvedTransactionId, meterStop, reason: params.reason },
        cp.site_id ?? null
      );
      const cpForTx = db.getChargepointById(stoppedTx.chargepoint_id);
      if (cpForTx && meterStop != null) {
        db.updateConnectorMeterValue(cpForTx.id, stoppedTx.connector_id, meterStop);
      }
      const siteId = cpForTx ? cpForTx.site_id : null;
      const tag = stoppedTx.id_tag ? db.getIdTagByTag(stoppedTx.id_tag, siteId) : null;
      const connectors = cpForTx ? db.getConnectorsByChargepoint(cpForTx.id) : [];
      let energyKwh = null;
      let duration = null;
      if (stoppedTx.meter_stop != null && stoppedTx.meter_start != null) {
        energyKwh = ((stoppedTx.meter_stop - stoppedTx.meter_start) / 1000).toFixed(2);
      }
      if (stoppedTx.start_time && stoppedTx.stop_time) {
        const diffMs = new Date(stoppedTx.stop_time) - new Date(stoppedTx.start_time);
        const mins = Math.floor(diffMs / 60000);
        duration =
          mins >= 60
            ? `${Math.floor(mins / 60)}h${String(mins % 60).padStart(2, '0')}`
            : `${mins} min`;
      }
      notifications
        .emit(
          'site_transaction_stopped',
          {
            identity,
            connector_id: stoppedTx.connector_id,
            energy_kwh: energyKwh,
            duration,
            stop_reason: params.reason || 'Local',
            cp_name: cpForTx ? cpForTx.cpname : null,
            cn_name:
              connectors.find((c) => c.connector_id === stoppedTx.connector_id)?.connector_name ||
              null,
            site_name: cpForTx ? cpForTx.site_name : null,
          },
          { siteId }
        )
        .catch(() => {});
      if (tag && tag.user_id) {
        notifications
          .emit(
            'transaction_stopped',
            {
              identity,
              connector_id: stoppedTx.connector_id,
              energy_kwh: energyKwh,
              duration,
              transaction_id: resolvedTransactionId,
              stop_reason: params.reason || 'Local',
              cp_name: cpForTx ? cpForTx.cpname : null,
              cn_name:
                connectors.find((c) => c.connector_id === stoppedTx.connector_id)?.connector_name ||
                null,
              site_name: cpForTx ? cpForTx.site_name : null,
            },
            { userId: tag.user_id }
          )
          .catch(() => {});
      }
      if (cpForTx && stoppedTx.id_tag) {
        const changed = db.fulfillReservationByConnectorAndIdTag(
          cpForTx.id,
          stoppedTx.connector_id,
          stoppedTx.id_tag
        );
        if (changed > 0)
          broadcast('reservation_updated', { chargepoint_id: cpForTx.id }, cpForTx.site_id ?? null);
      }
    }

    return stopTransactionResponse(cp, params.idTag, preTx ?? stoppedTx);
  });

  // ── MeterValues ──
  loggedHandle('MeterValues', (params) => {
    const cp = db.getChargepointByIdentity(identity);
    if (cp && params.meterValue) {
      logger.info(`MeterValues from ${identity} #${params.connectorId}`);
      // Chaque entrée meterValue a son horodatage : toutes alimentent le graphe (une borne qui
      // renvoie un lot après une coupure réseau envoie plusieurs entrées dans un seul message).
      // Mesures sans measurand = Energy.Active.Import.Register (défaut spec), mesures par phase
      // et tensions phase-à-phase gérées dans meterSamples.js.
      const entries = params.meterValue.map((mv) => ({
        timestamp: mv.timestamp || null,
        ...parseSampledValues(mv.sampledValue || []),
      }));
      const lastOf = (key) => {
        for (let i = entries.length - 1; i >= 0; i--)
          if (entries[i][key] !== null) return entries[i][key];
        return null;
      };
      const powerW = lastOf('powerW');
      const energyWh = lastOf('energyWh');
      if (energyWh !== null) {
        if (params.connectorId === 0) db.updateChargepointMeterValue(cp.id, energyWh);
        else db.updateConnectorMeterValue(cp.id, params.connectorId, energyWh);
      }

      if (energyWh !== null) {
        const updatedCp = db.getChargepointByIdentity(identity);
        broadcast(
          'chargepoint_meter_update',
          { identity, meter_value: updatedCp?.meter_value },
          cp?.site_id ?? null
        );
      }

      let txId = params.transactionId || null;
      if (!txId && cp) {
        const activeTx = db.getActiveTransactionByConnector(cp.id, params.connectorId);
        if (activeTx) txId = activeTx.transaction_id;
      }

      if (txId) {
        let tx = db.getTransactionByTransactionId(cp.id, txId);
        if (!tx) {
          const activeTx = db.getActiveTransactionByConnector(cp.id, params.connectorId);
          if (activeTx) {
            logger.warn(
              `MeterValues txId inconnu ${txId} depuis ${identity}, redirigé vers tx active ${activeTx.transaction_id}`
            );
            txId = activeTx.transaction_id;
            tx = activeTx;
          } else {
            logger.warn(`Received MeterValues for unknown transaction ${txId} from ${identity}`);
            return {};
          }
        }
        // Session close par une heuristique du serveur : des relevés mis en file pendant une
        // coupure peuvent encore arriver avant l'arrêt réel. On les garde pour le graphe (et
        // la répartition du coût par tranche quand l'arrêt réel corrigera la session).
        const serverClosed = tx.status === 'Completed' && tx.closed_by === 'server';
        if (tx.status !== 'Active' && !serverClosed) {
          logger.warn(
            `MeterValues pour transaction clôturée ${txId} depuis ${identity} — ignorés` +
              (energyWh !== null ? ` (énergie reçue: ${Math.round(energyWh)} Wh)` : '')
          );
          return {};
        }
        if (tx.status === 'Active') {
          db.updateTransactionPowerEnergy(
            cp.id,
            txId,
            powerW !== null ? Math.round(powerW) : null,
            energyWh !== null ? Math.round(energyWh) : null
          );
        } else {
          logger.info(
            `MeterValues for transaction ${txId} closed by the server on ${identity} — kept for the chart`
          );
        }

        for (const e of entries) {
          if (!e.timestamp) continue;
          const unixTs = Math.floor(new Date(e.timestamp).getTime() / 1000);
          const tvData = {};
          if (e.powerOffered !== null || e.powerW !== null || e.energyWh !== null) {
            let relativeEnergy = null;
            if (e.energyWh !== null) {
              const meterStart = tx.meter_start != null ? tx.meter_start : 0;
              relativeEnergy = Math.round(e.energyWh - meterStart);
            }
            tvData.energieEntry = {
              x: unixTs,
              offer: e.powerOffered !== null ? Math.round(e.powerOffered) : null,
              power: e.powerW !== null ? Math.round(e.powerW) : null,
              energy: relativeEnergy,
            };
          }
          if (
            e.currentOffered !== null ||
            e.currentL1 !== null ||
            e.currentL2 !== null ||
            e.currentL3 !== null
          ) {
            tvData.courantEntry = {
              x: unixTs,
              offer: e.currentOffered,
              l1: e.currentL1,
              l2: e.currentL2,
              l3: e.currentL3,
            };
          }
          if (e.socValue !== null) tvData.socEntry = { x: unixTs, y: e.socValue };
          if (e.tempValue !== null) tvData.tempEntry = { x: unixTs, y: e.tempValue };
          if (e.voltageL1 !== null || e.voltageL2 !== null || e.voltageL3 !== null) {
            tvData.tensionEntry = { x: unixTs, l1: e.voltageL1, l2: e.voltageL2, l3: e.voltageL3 };
          }
          if (e.freqValue !== null) tvData.freqEntry = { x: unixTs, y: e.freqValue };
          if (Object.keys(tvData).length > 0) {
            db.upsertTransactionValues(cp.id, txId, tvData);
          }
        }
        if (tx.status === 'Active') {
          broadcast(
            'transaction_updated',
            {
              identity,
              connectorId: params.connectorId,
              transactionId: txId,
              power: powerW !== null ? Math.round(powerW) : null,
              energy: energyWh !== null ? Math.round(energyWh) : null,
            },
            cp?.site_id ?? null
          );
        }
      }

      broadcast(
        'meter_values',
        {
          identity,
          connectorId: params.connectorId,
          meterValue: params.meterValue,
        },
        cp?.site_id ?? null
      );
    }
    return {};
  });

  // ── DataTransfer ──
  // Aucune extension constructeur n'est implémentée côté CSMS : spec 1.6 « DataTransfer »
  // → UnknownVendorId quand le vendorId n'est pas reconnu (et non Accepted, qui laisserait
  // croire à la borne que sa donnée a été traitée)
  loggedHandle('DataTransfer', (_params) => {
    return { status: 'UnknownVendorId' };
  });

  // ── DiagnosticsStatusNotification ──
  loggedHandle('DiagnosticsStatusNotification', (params) => {
    if (params.status === 'Uploaded' || params.status === 'UploadFailed') {
      const updatedCp = db.getChargepointByIdentity(identity);
      broadcast(
        'diagnostics_upload',
        { identity, status: params.status },
        updatedCp?.site_id ?? null
      );
      notifications
        .emit('diagnostics_upload', {
          identity,
          status: params.status,
          cp_name: updatedCp ? updatedCp.cpname : null,
          site_name: updatedCp ? updatedCp.site_name : null,
        })
        .catch(() => {});
    }
    return {};
  });

  // ── FirmwareStatusNotification ──
  loggedHandle('FirmwareStatusNotification', (params) => {
    const updatedCp = db.getChargepointByIdentity(identity);
    broadcast('firmware_status', { identity, status: params.status }, updatedCp?.site_id ?? null);
    if (
      params.status === 'Installed' ||
      params.status === 'InstallationFailed' ||
      params.status === 'DownloadFailed'
    ) {
      notifications
        .emit('firmware_status', {
          identity,
          status: params.status,
          cp_name: updatedCp ? updatedCp.cpname : null,
          site_name: updatedCp ? updatedCp.site_name : null,
        })
        .catch(() => {});
    }
    return {};
  });

  // Après reconnexion sans BootNotification : demander à la borne de renvoyer son état
  if (cpRecord && cpRecord.initialized) {
    let cancelled = false;
    refreshTimer = setTimeout(async () => {
      const current = db.getChargepointByIdentity(identity);
      if (!current || !current.connected || current.cpstatus) return;

      logger.info(
        `[StateRefresh] ${identity}: reconnecté sans BootNotification, envoi TriggerMessage`
      );
      try {
        await callClient16(identity, 'TriggerMessage', { requestedMessage: 'BootNotification' });
      } catch (e) {
        logger.warn(
          `[StateRefresh] ${identity}: TriggerMessage(BootNotification) échoué: ${e.message}`
        );
        return;
      }

      // Attendre que la borne complète sa séquence de boot (certaines envoient
      // StatusNotification automatiquement en réponse au trigger BootNotification)
      const statusReceived = await new Promise((resolve) => {
        const timer = setTimeout(() => {
          pendingStatusAfterBootCallback = null;
          resolve(false);
        }, 10000);
        pendingStatusAfterBootCallback = () => {
          clearTimeout(timer);
          resolve(true);
        };
      });

      if (cancelled) return;
      if (!db.getChargepointByIdentity(identity)?.connected) return;

      if (statusReceived) {
        logger.info(
          `[StateRefresh] ${identity}: StatusNotification auto-reçu, skip TriggerMessage(StatusNotification)`
        );
        return;
      }

      try {
        await callClient16(identity, 'TriggerMessage', { requestedMessage: 'StatusNotification' });
      } catch (e) {
        logger.warn(
          `[StateRefresh] ${identity}: TriggerMessage(StatusNotification) échoué: ${e.message}`
        );
      }
    }, 20000);

    client.once('close', () => {
      clearTimeout(refreshTimer);
      cancelled = true;
    });
  }
}

// ── Enregistrement au chargement du module ──
registerHandlersFn('1.6', register16Handlers);
registerCallClientImpl('1.6', callClient16);

module.exports = { register16Handlers, callClient16, OCPP16_STANDARD_KEYS };
