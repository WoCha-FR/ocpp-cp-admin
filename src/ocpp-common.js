const { RPCServer, createRPCError } = require('ocpp-rpc');
const bcrypt = require('bcryptjs');
const { getConfig } = require('./config');
const db = require('./database');
const notifications = require('./notifications');
const { verifyClientCertMatchesIdentity, isClientCertRevoked } = require('./certAuthority');
const { lastKnownMeterStop, parseHeartbeatInterval } = require('./txRecovery');
const { registerPendingRemoteStart, isGeneratedTag } = require('./remoteStarts');
const { getProxiedAddress } = require('./proxyProtocol');
const logger = require('./logger').scope('OCPP');

// ── État partagé ──
let wsBroadcast = null;
const connectedClients = new Map();
const pendingRemoteStarts = new Map();
const pendingChargepoints = new Map();
// Bornes inconnues refusées par un administrateur (identité → date du refus) : rejetées en
// silence jusqu'au redémarrage, au lieu de revenir en attente (et de notifier) à chaque tentative.
// Créer une borne avec cette identité lève le refus. Taille bornée (identités les plus anciennes
// oubliées).
const refusedChargepoints = new Map();
const REFUSED_CHARGEPOINTS_MAX = 1000;
// Bornes inconnues en attente d'approbation : même limite de taille
const PENDING_CHARGEPOINTS_MAX = 1000;

function refuseUnknownChargepoint(identity) {
  pendingChargepoints.delete(identity);
  refusedChargepoints.delete(identity);
  refusedChargepoints.set(identity, new Date().toISOString());
  while (refusedChargepoints.size > REFUSED_CHARGEPOINTS_MAX) {
    refusedChargepoints.delete(refusedChargepoints.keys().next().value);
  }
}

// Borne enregistrée sous cette identité : plus en attente ni refusée
function clearUnknownChargepoint(identity) {
  pendingChargepoints.delete(identity);
  refusedChargepoints.delete(identity);
}
const authRejectTracker = new Map();
const reconnectTracker = new Map();
const refusedNotifCooldown = new Map();
const connectorErrorCooldown = new Map();
const availabilityDebounceTimers = new Map();
const pendingOfflineNotifs = new Map();

// Connexions OCPP par adresse IP et par minute (ocpp.wsRateLimitPerMinute, 0 = sans limite).
// 10 par défaut : les bornes d'un site derrière une même box partagent une adresse publique et se
// reconnectent toutes ensemble après une coupure de courant.
const wsRateTracker = new Map();
const WS_RATE_DEFAULT = 10;
const WS_RATE_WINDOW_MS = 60 * 1000;
const OCPP_IDENTITY_RE = /^[A-Z0-9_-]{5,45}$/;

// ── Utilitaires ──
function wsRateLimitPerMinute() {
  const value = Number(getConfig().ocpp?.wsRateLimitPerMinute);
  return Number.isFinite(value) && value >= 0 ? value : WS_RATE_DEFAULT;
}

function checkWsRateLimit(ip) {
  const max = wsRateLimitPerMinute();
  if (max === 0) return true;
  const now = Date.now();
  let attempts = wsRateTracker.get(ip) || [];
  attempts = attempts.filter((t) => now - t < WS_RATE_WINDOW_MS);
  if (attempts.length >= max) {
    wsRateTracker.set(ip, attempts);
    return false;
  }
  attempts.push(now);
  wsRateTracker.set(ip, attempts);
  return true;
}

function checkRefusedNotifCooldown(identity, reason) {
  const config = getConfig();
  const cooldownMs = ((config.notifs && config.notifs.refusedCooldownMinutes) || 60) * 60 * 1000;
  const now = Date.now();
  const key = reason ? `${identity}:${reason}` : identity;
  const last = refusedNotifCooldown.get(key);
  if (!last || now - last > cooldownMs) {
    refusedNotifCooldown.set(key, now);
    return true;
  }
  return false;
}

function checkConnectorErrorCooldown(identity, connectorId, errorCode) {
  const config = getConfig();
  const cooldownMs =
    ((config.notifs && config.notifs.connectorErrorCooldownMinutes) || 60) * 60 * 1000;
  const now = Date.now();
  const key = `${identity}:${connectorId}:${errorCode}`;
  const last = connectorErrorCooldown.get(key);
  if (!last || now - last > cooldownMs) {
    connectorErrorCooldown.set(key, now);
    return true;
  }
  return false;
}

function debounceAvailabilityNotif(identity, connectorId, notifFn) {
  const config = getConfig();
  const delayMs = ((config.notifs && config.notifs.availabilityDebounceSeconds) || 5) * 1000;
  const key = `${identity}:${connectorId}`;
  const existing = availabilityDebounceTimers.get(key);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    availabilityDebounceTimers.delete(key);
    notifFn();
  }, delayMs);
  availabilityDebounceTimers.set(key, timer);
}

function setBroadcast(fn) {
  wsBroadcast = fn;
}

function broadcast(type, data, siteId = null) {
  if (wsBroadcast) wsBroadcast(JSON.stringify({ type, data }), siteId);
}

// Fermeture des connexions temps réel de l'interface d'un compte (désactivé ou supprimé) :
// enregistrée par server.js, qui détient les sockets
let uiSessionCloser = null;
function setUiSessionCloser(fn) {
  uiSessionCloser = fn;
}
function closeUiSessions(userId) {
  if (uiSessionCloser) uiSessionCloser(userId);
}

function getSiteIdByIdentity(identity) {
  if (!identity) return null;
  return db.getChargepointByIdentity(identity)?.site_id ?? null;
}

function getConnectedClients() {
  return connectedClients;
}

// ── Pattern registration — handlers et callClient (évite les dépendances circulaires) ──
let _register16Handlers = null;
let _register201Handlers = null;
let _callClient16 = null;
let _callClient201 = null;

function registerHandlersFn(version, fn) {
  if (version === '1.6') _register16Handlers = fn;
  else _register201Handlers = fn;
}

function registerCallClientImpl(version, fn) {
  if (version === '1.6') _callClient16 = fn;
  else _callClient201 = fn;
}

async function callClient(identity, method, params) {
  const cp = db.getChargepointByIdentity(identity);
  if (cp?.ocpp_version === '2.0.1') {
    if (!_callClient201) throw new Error('OCPP 2.0.1 callClient not registered');
    return _callClient201(identity, method, params);
  }
  if (!_callClient16) throw new Error('OCPP 1.6 callClient not registered');
  return _callClient16(identity, method, params);
}

// ── Factory loggedHandle ──
function makeLoggedHandle(client, identity, chargepointId) {
  return function loggedHandle(action, handler) {
    client.handle(action, (msg) => {
      const params = msg.params;
      if (chargepointId) db.addOcppMessage(chargepointId, 'chargepoint', 'CALL', action, params);
      logger.debug(`Received ${action} from ${identity}: ${JSON.stringify(params)}`);
      db.touchLastHeartbeat(identity);
      broadcast(
        'ocpp_message',
        {
          identity,
          origin: 'chargepoint',
          message_type: 'CALL',
          action,
          payload: params,
        },
        getSiteIdByIdentity(identity)
      );
      try {
        const result = handler(params);
        if (chargepointId) db.addOcppMessage(chargepointId, 'csms', 'CALLRESULT', action, result);
        logger.debug(`Responding to ${action} from ${identity}: ${JSON.stringify(result)}`);
        broadcast(
          'ocpp_message',
          {
            identity,
            origin: 'csms',
            message_type: 'CALLRESULT',
            action,
            payload: result,
          },
          getSiteIdByIdentity(identity)
        );
        return result;
      } catch (err) {
        if (chargepointId)
          db.addOcppMessage(chargepointId, 'csms', 'CALLERROR', action, { error: err.message });
        logger.error(`Error handling ${action} from csms to ${identity}: ${err.message}`);
        broadcast(
          'ocpp_message',
          {
            identity,
            origin: 'csms',
            message_type: 'CALLERROR',
            action,
            payload: { error: err.message },
          },
          getSiteIdByIdentity(identity)
        );
        throw err;
      }
    });
  };
}

// ── Factory serveur OCPP ──
// ocpp.trustProxyProto : le reverse proxy (Traefik…) a terminé le TLS de la borne et le signale
// par X-Forwarded-Proto (https / wss). À n'activer que derrière un proxy de confiance (l'en-tête
// est sinon falsifiable) ; ne sert qu'au classement de la connexion, jamais à l'authentification.
function isTlsTerminatedUpstream(handshake, config) {
  if (!config.ocpp?.trustProxyProto) return false;
  const raw = handshake.headers?.['x-forwarded-proto'];
  if (!raw) return false;
  const proto = String(raw).split(',')[0].trim().toLowerCase();
  return proto === 'https' || proto === 'wss';
}

function getClientIp(handshake, config) {
  // Port WSS derrière un proxy en TCP passthrough : adresse annoncée par le PROXY protocol
  const proxied = getProxiedAddress(handshake.request?.socket);
  if (proxied) return proxied;
  if (config.webui?.trustProxy) {
    const forwarded = handshake.headers?.['x-forwarded-for'];
    if (forwarded) return forwarded.split(',')[0].trim();
    const realIp = handshake.headers?.['x-real-ip'];
    if (realIp) return realIp.trim();
  }
  return handshake.remoteAddress || 'unknown';
}

function createOCPPServerBase(options = {}) {
  const isWSS = options.isWSS || false;
  const config = getConfig();
  const protocols = options.protocols || ['ocpp1.6'];
  let withStrictMode = config.ocpp.strictMode ?? true;
  if (protocols.length === 0) {
    withStrictMode = false;
  }

  const server = new RPCServer({
    protocols,
    strictMode: withStrictMode,
    deferPingsOnActivity: true,
    callTimeoutMs: (config.ocpp.callTimeoutSeconds || 60) * 1000,
    maxBadMessages: 10,
  });

  server.auth((accept, reject, handshake) => {
    if (protocols.length === 0) {
      return reject(503, 'No OCPP version enabled on this server');
    }
    const clientIp = getClientIp(handshake, config);
    if (!checkWsRateLimit(clientIp)) {
      logger.warn(`OCPP WS rate limit exceeded for IP: ${clientIp}`);
      return reject(429, 'Too many connection attempts');
    }

    // TLS terminé en amont par un reverse proxy (Traefik…) : la connexion arrive en WS clair mais
    // le lien borne ↔ proxy est chiffré. Classement uniquement (affichage « WSS », logs, raison
    // d'un refus) : aucun effet sur l'authentification — le mot de passe reste exigé et le mTLS
    // est impossible (le certificat client n'est jamais transmis par le proxy).
    const tlsUpstream = !isWSS && isTlsTerminatedUpstream(handshake, config);
    const transportLabel = isWSS ? 'WSS' : tlsUpstream ? 'WSS (TLS terminated by proxy)' : 'WS';

    logger.debug(`Connection attempt: ${handshake.identity} on ${transportLabel}`);

    if (!handshake.identity) {
      return reject(400, 'Missing identity');
    }
    if (!OCPP_IDENTITY_RE.test(handshake.identity)) {
      logger.warn(
        `Connection refused: invalid charge point identity format "${handshake.identity}"`
      );
      return reject(400, 'Invalid identity format');
    }

    let cp = db.getChargepointByIdentity(handshake.identity);
    const providedPassword = handshake.password ? handshake.password.toString('utf8') : null;

    let hasClientCert = false;
    let clientCertVerified = false;
    let clientCertRevoked = false;
    let tlsSocket = null;
    if (isWSS) {
      try {
        const socket = handshake.request && handshake.request.socket;
        tlsSocket = socket;
        const peerCert = socket && socket.getPeerCertificate();
        hasClientCert = peerCert && peerCert.subject && Object.keys(peerCert.subject).length > 0;
        clientCertRevoked = !!hasClientCert && isClientCertRevoked(peerCert);
        clientCertVerified =
          hasClientCert &&
          socket.authorized === true &&
          verifyClientCertMatchesIdentity(peerCert, handshake.identity) &&
          !clientCertRevoked;
        // eslint-disable-next-line no-unused-vars
      } catch (e) {
        // Pas de certificat client disponible
      }

      logger.debug(
        `WSS TLS details for ${handshake.identity}: remote=${clientIp}, ${formatTlsSession(tlsSocket)}, ` +
          `password_sent=${!!providedPassword}, ${formatClientCert(describeClientCert(tlsSocket, handshake.identity))}`
      );

      if (hasClientCert) {
        const chain = describeClientCertChain(tlsSocket);
        logger.debug(
          `WSS client certificate chain for ${handshake.identity}: ${formatClientCertChain(chain)}`
        );
        const pems = chain.map((c) => c.pem).filter(Boolean);
        if (pems.length > 0) {
          // Niveau trace (silly) : ~120 lignes par tentative, trop verbeux pour debug
          logger.silly(
            `WSS client certificate chain PEM for ${handshake.identity}:\n${pems.join('\n')}`
          );
        }
        logger.info(`WSS connection with client certificate: ${handshake.identity}`);
      } else if (providedPassword) {
        logger.info(`WSS connection with Basic Auth: ${handshake.identity}`);
      } else {
        logger.debug(`WSS connection without authentication: ${handshake.identity}`);
      }
    }

    // Certificat client révoqué (régénéré, borne renommée, archivée ou supprimée) : refusé dans
    // tous les cas. Sans ce contrôle, une borne sans mot de passe et sans enforcement serait
    // acceptée par le contrôle du mot de passe malgré la révocation.
    if (clientCertRevoked) {
      logger.warn(
        `Connection refused: ${handshake.identity} presented a revoked client certificate ` +
          `(remote=${clientIp}, ${formatClientCert(describeClientCert(tlsSocket, handshake.identity))})`
      );
      if (checkRefusedNotifCooldown(handshake.identity, 'cert_revoked')) {
        notifications
          .emit('chargepoint_refused', { identity: handshake.identity, reason: 'cert_revoked' })
          .catch(() => {});
      }
      return reject(401, 'Client certificate revoked');
    }

    // ── Enforcement des profils de sécurité OCPP (WS+Auth, WSS+Auth, WSS+mTLS) ──
    // Root cause d'un ancien bug où des bornes 2.0.1 se connectaient en WS nu sans
    // authentification, un mode non reconnu par le spec 2.0.1 (comportement firmware
    // indéfini). Opt-in indépendamment par version : ocpp.v201.enforceSecurityProfile /
    // ocpp.v16.enforceSecurityProfile.
    const is201Attempt = protocols.includes('ocpp2.0.1') && !!handshake.protocols?.has('ocpp2.0.1');
    const is16Attempt = protocols.includes('ocpp1.6') && !!handshake.protocols?.has('ocpp1.6');
    const attemptedVersion = is201Attempt ? '2.0.1' : is16Attempt ? '1.6' : null;
    const enforceForVersion =
      (is201Attempt && config.ocpp.v201?.enforceSecurityProfile) ||
      (is16Attempt && config.ocpp.v16?.enforceSecurityProfile);
    if (enforceForVersion) {
      const validProfile = (isWSS && hasClientCert && clientCertVerified) || !!providedPassword;
      if (!validProfile) {
        // ws_no_auth : WS clair sans mot de passe ; wss_no_auth : WSS (ou TLS terminé par le
        // proxy, ocpp.trustProxyProto) sans mot de passe ni certificat
        const reason =
          hasClientCert && !clientCertVerified
            ? 'mtls_invalid'
            : isWSS || tlsUpstream
              ? 'wss_no_auth'
              : 'ws_no_auth';
        const cert = describeClientCert(tlsSocket, handshake.identity);
        const causes = explainSecurityProfileRefusal({
          isWSS,
          cert,
          hasPassword: !!providedPassword,
          caFileConfigured: !!config.ocpp.wss?.caFile,
          identity: handshake.identity,
        });
        logger.warn(
          `Connection refused: ${handshake.identity} does not meet an approved OCPP ${attemptedVersion} security profile ` +
            `[reason=${reason}] causes: ${causes.join(' | ') || 'unknown'}; transport=${transportLabel}, ` +
            `remote=${clientIp}, password_sent=${!!providedPassword}, ` +
            `ca_file_configured=${!!config.ocpp.wss?.caFile}, ${formatTlsSession(tlsSocket)}, ${formatClientCert(cert)}`
        );
        if (checkRefusedNotifCooldown(handshake.identity, reason)) {
          notifications
            .emit('chargepoint_refused', { identity: handshake.identity, reason })
            .catch(() => {});
        }
        return reject(401, `OCPP ${attemptedVersion} security profile not met`);
      }
    }

    // Borne archivée : identité réservée (historique conservé), connexion refusée jusqu'à sa
    // restauration. Une borne qui la remplace doit recevoir une nouvelle identité.
    if (cp && cp.archived_at) {
      logger.warn(`Connection refused: charge point ${handshake.identity} is archived`);
      if (checkRefusedNotifCooldown(handshake.identity, 'archived')) {
        notifications
          .emit('chargepoint_refused', { identity: handshake.identity, reason: 'archived' })
          .catch(() => {});
      }
      return reject(401, 'Charge point archived');
    }

    if (cp && !cp.authorized) {
      logger.warn(`Connection refused: charge ${handshake.identity} point not authorized`);
      if (checkRefusedNotifCooldown(handshake.identity, 'not_authorized')) {
        notifications
          .emit('chargepoint_refused', {
            identity: handshake.identity,
            reason: 'not_authorized',
          })
          .catch(() => {});
      }
      return reject(401, 'Charge point not authorized');
    }

    if (!cp && refusedChargepoints.has(handshake.identity)) {
      logger.debug(
        `Connection refused: unknown charge point ${handshake.identity} was refused by an administrator`
      );
      return reject(401, 'Charge point refused');
    }

    if (!cp) {
      if (config.ocpp.autoAddUnknownChargepoints) {
        logger.info(`Unknown ${handshake.identity} added automatically`);
        cp = db.createChargepoint(
          handshake.identity,
          handshake.identity,
          providedPassword,
          0,
          null
        );
        notifications
          .emit('autoadd_chargepoint', {
            identity: handshake.identity,
          })
          .catch(() => {});
      } else if (config.ocpp.pendingUnknownChargepoints) {
        logger.info(`Unknown ${handshake.identity} pending approval`);
        const alreadyPending = pendingChargepoints.has(handshake.identity);
        // Taille bornée : au-delà, les identités en attente les plus anciennes sont oubliées
        // (des identités inventées en masse ne remplissent pas la mémoire)
        pendingChargepoints.delete(handshake.identity);
        while (pendingChargepoints.size >= PENDING_CHARGEPOINTS_MAX) {
          pendingChargepoints.delete(pendingChargepoints.keys().next().value);
        }
        pendingChargepoints.set(handshake.identity, {
          identity: handshake.identity,
          remoteAddress: clientIp,
          password: providedPassword,
          timestamp: new Date().toISOString(),
        });
        broadcast('pending_chargepoint', {
          identity: handshake.identity,
          remoteAddress: clientIp,
          timestamp: new Date().toISOString(),
        });
        if (!alreadyPending) {
          notifications
            .emit('pending_chargepoint', { identity: handshake.identity })
            .catch(() => {});
        }
        return reject(401, 'Charge point pending approval');
      } else {
        logger.info(`Connection refused: unknown charge point ${handshake.identity}`);
        if (checkRefusedNotifCooldown(handshake.identity, 'unknown')) {
          notifications
            .emit('chargepoint_refused', {
              identity: handshake.identity,
              reason: 'unknown',
            })
            .catch(() => {});
        }
        return reject(401, 'Unknown charge point');
      }
    }

    const dbPassword = cp.password || null;

    // WSS + certificat client vérifié (CA reconnue, CN == identity) : le certificat est
    // l'identifiant de la borne (Security Profile 3, pas de Basic Auth). Un mot de passe
    // résiduel envoyé par la borne ou conservé en BDD ne doit donc ni la faire refuser
    // ni être exigé (ex. borne passée du profil 2 au profil 3). Seuls les faits sont logués.
    if (isWSS && clientCertVerified) {
      if (providedPassword || dbPassword) {
        logger.info(
          `mTLS client certificate verified for ${handshake.identity}: Basic Auth password check skipped ` +
            `(password_sent=${!!providedPassword}, password_in_db=${!!dbPassword})`
        );
      }
      logger.info(
        `Connection accepted for ${handshake.identity}: auth_method=mtls (client certificate verified, CN == identity)`
      );
      return accept({ identity: handshake.identity, remoteAddress: clientIp });
    }

    if (!providedPassword && dbPassword) {
      logger.warn(
        `Connection refused: ${handshake.identity} password required but missing (${describePasswordAttempt(handshake, providedPassword, isWSS)})`
      );
      if (checkRefusedNotifCooldown(handshake.identity, 'password_required')) {
        notifications
          .emit('chargepoint_refused', {
            identity: handshake.identity,
            reason: 'password_required',
          })
          .catch(() => {});
      }
      return reject(401, 'Password required');
    }
    if (providedPassword && !dbPassword) {
      logger.warn(
        `Connection refused: ${handshake.identity} password provided but not expected (${describePasswordAttempt(handshake, providedPassword, isWSS)})`
      );
      if (checkRefusedNotifCooldown(handshake.identity, 'password_unexpected')) {
        notifications
          .emit('chargepoint_refused', {
            identity: handshake.identity,
            reason: 'password_unexpected',
          })
          .catch(() => {});
      }
      return reject(401, 'Password not expected');
    }
    if (providedPassword && dbPassword && !bcrypt.compareSync(providedPassword, dbPassword)) {
      logger.warn(
        `Connection refused: ${handshake.identity} invalid password (${describePasswordAttempt(handshake, providedPassword, isWSS)})`
      );
      if (checkRefusedNotifCooldown(handshake.identity, 'invalid_password')) {
        notifications
          .emit('chargepoint_refused', {
            identity: handshake.identity,
            reason: 'invalid_password',
          })
          .catch(() => {});
      }
      return reject(401, 'Invalid password');
    }

    const outcome = describeAcceptedAuth({
      isWSS,
      cert: describeClientCert(tlsSocket, handshake.identity),
      hasPassword: !!providedPassword,
      caFileConfigured: !!config.ocpp.wss?.caFile,
      identity: handshake.identity,
    });
    logger[outcome.level](
      `Connection accepted for ${handshake.identity}: ${outcome.message}` +
        (tlsUpstream ? ', transport=WSS (TLS terminated by proxy)' : '')
    );
    accept({ identity: handshake.identity, remoteAddress: clientIp, tlsUpstream });
  });

  server.on('client', (client) => {
    const identity = client.identity;

    // Reconnexions en boucle : toute connexion acceptée compte, y compris après une fermeture
    // propre (borne qui redémarre en boucle). Alerte au seuil (notifs.flapThreshold).
    const flapping = trackFlapping(identity);

    const existingClient = connectedClients.get(identity);
    if (existingClient) {
      const oldAddr = existingClient.session?.remoteAddress;
      const newAddr = client.session?.remoteAddress;
      if (oldAddr && newAddr && oldAddr !== newAddr) {
        logger.warn(`Duplicate identity suspected: ${identity} from ${oldAddr} AND ${newAddr}`);
        const cpDup = db.getChargepointByIdentity(identity);
        notifications
          .emit(
            'duplicate_identity',
            {
              identity,
              old_address: oldAddr,
              new_address: newAddr,
              site_name: cpDup ? cpDup.site_name : null,
            },
            { siteId: cpDup ? cpDup.site_id : null }
          )
          .catch(() => {});
      }
      // Reconnexion par-dessus une connexion encore ouverte au seuil : la nouvelle est refusée
      if (flapping) {
        try {
          client.close();
          // eslint-disable-next-line no-unused-vars
        } catch (e) {
          /* empty */
        }
        return;
      }
      logger.debug(`Reconnection detected, closing existing connection: ${identity}`);
      try {
        existingClient.close();
        // eslint-disable-next-line no-unused-vars
      } catch (e) {
        // ignorer les erreurs de fermeture
      }
    }

    const cpExisting = db.getChargepointByIdentity(identity);
    const previousVersion = cpExisting?.ocpp_version;
    const ocppVersion = client.protocol === 'ocpp2.0.1' ? '2.0.1' : '1.6';

    if (previousVersion && previousVersion !== ocppVersion) {
      logger.warn(`[${identity}] OCPP protocol changed: ${previousVersion} → ${ocppVersion}`);
      if (cpExisting) {
        const activeTxs = db.getTransactions({ chargepoint_id: cpExisting.id, status: 'Active' });
        for (const tx of activeTxs) {
          db.stopTransaction(
            cpExisting.id,
            tx.transaction_id,
            lastKnownMeterStop(tx),
            new Date().toISOString(),
            'PowerLoss',
            'server'
          );
          logger.info(
            `[${identity}] Transaction ${tx.transaction_id} closed (PowerLoss, protocol change)`
          );
        }
        db.clearChargingProfilesByFilter(cpExisting.id, {});
        // Connecteurs : clé (EVSE, connecteur) en 2.0.1, connecteur seul en 1.6
        db.remapConnectorsForProtocol(cpExisting.id, ocppVersion);
        db.resetChargepointInitialized(cpExisting.id);
        logger.info(
          `[${identity}] State reset for protocol change — InitSeq will re-run on BootNotification`
        );
      }
      pendingRemoteStarts.delete(identity);
    }

    logger.info(`Chargepoint connected: ${identity} (protocol: ${ocppVersion})`);
    connectedClients.set(identity, client);
    db.updateChargepointByIdentity(identity, {
      connected: 1,
      // WSS natif, ou TLS terminé en amont par le reverse proxy (ocpp.trustProxyProto)
      connected_wss: isWSS || client.session?.tlsUpstream ? 1 : 0,
      endpoint_address: client.session.remoteAddress || null,
      ocpp_version: ocppVersion,
    });
    broadcast('chargepoint_connected', { identity }, getSiteIdByIdentity(identity));

    client.on('strictValidationFailure', ({ method, error, outbound, isCall }) => {
      if (!outbound && !isCall) {
        logger.warn(
          `[${identity}] Strict mode violation on ${method}.conf: ${error?.message} — this chargepoint is not OCPP strict-mode compliant. Set ocpp.strictMode to false in the configuration to avoid errors.`
        );
        broadcast('strict_mode_violation', { identity, method }, getSiteIdByIdentity(identity));
      }
    });

    const pendingOffline = pendingOfflineNotifs.get(identity);
    if (pendingOffline !== undefined) {
      clearTimeout(pendingOffline);
      pendingOfflineNotifs.delete(identity);
      logger.debug(
        `[${identity}] Reconnexion dans la période de grâce — notifications online/offline supprimées`
      );
    } else {
      const cpForNotif = db.getChargepointByIdentity(identity);
      notifications
        .emit(
          'chargepoint_online',
          {
            identity,
            cp_name: cpForNotif ? cpForNotif.cpname : null,
            site_name: cpForNotif ? cpForNotif.site_name : null,
          },
          { siteId: cpForNotif ? cpForNotif.site_id : null }
        )
        .catch(() => {});
    }

    const cpRecord = cpExisting ?? db.getChargepointByIdentity(identity);
    const chargepointId = cpRecord ? cpRecord.id : null;

    if (chargepointId) {
      const connectPayload = { ocpp_version: client.protocol === 'ocpp2.0.1' ? '2.0.1' : '1.6' };
      db.addOcppMessage(chargepointId, 'system', 'EVENT', 'Connect', connectPayload);
      broadcast(
        'ocpp_message',
        {
          identity,
          origin: 'system',
          message_type: 'EVENT',
          action: 'Connect',
          payload: connectPayload,
        },
        getSiteIdByIdentity(identity)
      );
    }

    const loggedHandle = makeLoggedHandle(client, identity, chargepointId);

    if (client.protocol === 'ocpp2.0.1' && _register201Handlers) {
      _register201Handlers(client, loggedHandle);
    } else if (_register16Handlers) {
      _register16Handlers(client, loggedHandle);
    } else {
      logger.error(`No OCPP handler registered for protocol: ${client.protocol || 'ocpp1.6'}`);
    }

    client.handle(({ method, params }) => {
      db.touchLastHeartbeat(identity);
      logger.warn(`OCPP method not managed ${method} from ${identity}`);
      if (chargepointId) db.addOcppMessage(chargepointId, 'chargepoint', 'CALL', method, params);
      broadcast(
        'ocpp_message',
        {
          identity,
          origin: 'chargepoint',
          message_type: 'CALL',
          action: method,
          payload: params,
        },
        getSiteIdByIdentity(identity)
      );
      const err = createRPCError('NotImplemented');
      if (chargepointId)
        db.addOcppMessage(chargepointId, 'csms', 'CALLERROR', method, {
          error: 'NotImplemented',
        });
      broadcast(
        'ocpp_message',
        {
          identity,
          origin: 'csms',
          message_type: 'CALLERROR',
          action: method,
          payload: { error: 'NotImplemented' },
        },
        getSiteIdByIdentity(identity)
      );
      throw err;
    });

    client.once('close', () => {
      if (connectedClients.get(identity) !== client) {
        return;
      }
      logger.info(`Chargepoint ${identity} disconnected`);
      connectedClients.delete(identity);
      db.updateChargepointByIdentity(identity, {
        connected: 0,
        connected_wss: 0,
        endpoint_address: null,
        cpstatus: null,
        has_connector0: 0,
      });
      broadcast('chargepoint_disconnected', { identity }, getSiteIdByIdentity(identity));
      const cpDisc = db.getChargepointByIdentity(identity);
      if (cpDisc) {
        db.resetConnectorsByChargepoint(cpDisc.id);
        const disconnectPayload = { reason: client._disconnectReason || null };
        db.addOcppMessage(cpDisc.id, 'system', 'EVENT', 'Disconnect', disconnectPayload);
        broadcast(
          'ocpp_message',
          {
            identity,
            origin: 'system',
            message_type: 'EVENT',
            action: 'Disconnect',
            payload: disconnectPayload,
          },
          cpDisc.site_id ?? null
        );
      }
      if (!NO_OFFLINE_ALERT_REASONS.has(client._disconnectReason)) {
        const cfg = getConfig();
        const graceMs = ((cfg.notifs && cfg.notifs.reconnectGracePeriodSeconds) ?? 60) * 1000;
        const timerId = setTimeout(() => {
          pendingOfflineNotifs.delete(identity);
          const cpOffline = db.getChargepointByIdentity(identity);
          notifications
            .emit(
              'chargepoint_offline',
              {
                identity,
                cp_name: cpOffline ? cpOffline.cpname : null,
                site_name: cpOffline ? cpOffline.site_name : null,
              },
              { siteId: cpOffline ? cpOffline.site_id : null }
            )
            .catch(() => {});
          if (cpOffline) {
            db.insertErrorEvent(cpOffline.id, 'disconnect', {
              ocpp_version: cpOffline.ocpp_version || '1.6',
            });
            broadcast('error_event', { chargepoint_id: cpOffline.id }, cpOffline.site_id ?? null);
          }
        }, graceMs);
        pendingOfflineNotifs.set(identity, timerId);
      }
    });
  });

  return server;
}

// ── Déconnexion forcée ──
// Raisons de déconnexion qui ne terminent PAS les sessions de charge : coupure réseau présumée
// (heartbeat) ou révocation du certificat (la borne peut continuer à charger hors ligne puis
// envoyer son arrêt réel à la reconnexion). Toute autre raison = dé-autorisation explicite.
// identity_changed / archived : refusés pendant une session (aucune transaction à clore), mais
// une transaction ne doit jamais être close par ces opérations d'administration
// Déconnexions voulues par l'admin : ni notification « hors ligne », ni événement d'erreur
const NO_OFFLINE_ALERT_REASONS = new Set(['heartbeat_timeout', 'identity_changed', 'archived']);
const NO_TX_CLOSE_REASONS = new Set([
  'heartbeat_timeout',
  'cert_revoked',
  'identity_changed',
  'archived',
]);

function disconnectChargepoint(identity, reason = null) {
  const client = connectedClients.get(identity);
  if (client) {
    logger.info(`Forced disconnection (de-authorisation) for ${identity}`);
    if (reason) client._disconnectReason = reason;
    // Un timeout de heartbeat n'est pas une fin de session : la borne peut continuer à charger
    // hors ligne puis envoyer son StopTransaction/TransactionEvent(Ended) réel à la reconnexion.
    // Clore ici figerait le coût sur une énergie fausse.
    // Seule une dé-autorisation explicite clôt les transactions côté serveur (closed_by =
    // server : un arrêt réel envoyé ensuite par la borne corrige encore la session).
    const cp = db.getChargepointByIdentity(identity);
    if (cp && !NO_TX_CLOSE_REASONS.has(reason)) {
      const activeTxs = db.getTransactions({ chargepoint_id: cp.id, status: 'Active' });
      for (const tx of activeTxs) {
        db.stopTransaction(
          cp.id,
          tx.transaction_id,
          lastKnownMeterStop(tx),
          new Date().toISOString(),
          'DeAuthorized',
          'server'
        );
      }
    }
    try {
      client.close();
      // eslint-disable-next-line no-unused-vars
    } catch (e) {
      // ignorer les erreurs de fermeture
    }
  }
}

// ── Suivi des rejets d'autorisation répétés ──
function trackRepeatedAuthReject(idTag, identity, cp) {
  const config = getConfig();
  const AUTH_REJECT_THRESHOLD = (config.notifs && config.notifs.authRejectThreshold) || 3;
  const AUTH_REJECT_WINDOW_MS =
    ((config.notifs && config.notifs.authRejectWindowMinutes) || 5) * 60 * 1000;
  const now = Date.now();
  const tracker = authRejectTracker.get(idTag);

  if (tracker && now - tracker.firstTime < AUTH_REJECT_WINDOW_MS) {
    tracker.count++;
    tracker.lastIdentity = identity;
    tracker.lastCpName = cp ? cp.cpname : null;
    tracker.lastSiteId = cp ? cp.site_id : null;

    if (tracker.count === AUTH_REJECT_THRESHOLD) {
      logger.warn(
        `Repeated auth rejections for tag ${idTag}: ${tracker.count} in ${AUTH_REJECT_WINDOW_MS / 1000}s`
      );
      notifications
        .emit(
          'repeated_auth_rejected',
          {
            identity,
            id_tag: idTag,
            count: tracker.count,
            window_minutes: Math.round(AUTH_REJECT_WINDOW_MS / 60000),
            last_chargepoint: cp ? cp.cpname || identity : identity,
            cp_name: cp ? cp.cpname : null,
            site_name: cp ? cp.site_name : null,
          },
          { siteId: cp ? cp.site_id : null }
        )
        .catch(() => {});
    }
  } else {
    authRejectTracker.set(idTag, {
      count: 1,
      firstTime: now,
      lastIdentity: identity,
      lastCpName: cp ? cp.cpname : null,
      lastSiteId: cp ? cp.site_id : null,
    });
  }
  if (authRejectTracker.size > 50) {
    for (const [tag, data] of authRejectTracker) {
      if (now - data.firstTime > AUTH_REJECT_WINDOW_MS) authRejectTracker.delete(tag);
    }
  }
}

// ── Détection flapping ──
function trackFlapping(identity) {
  const config = getConfig();
  const FLAP_WINDOW_MS = ((config.notifs && config.notifs.flapWindowMinutes) || 2) * 60 * 1000;
  const FLAP_THRESHOLD = (config.notifs && config.notifs.flapThreshold) || 4;
  const now = Date.now();
  const flap = reconnectTracker.get(identity);
  if (flap && now - flap.firstTime < FLAP_WINDOW_MS) {
    flap.count++;
    if (flap.count === FLAP_THRESHOLD) {
      logger.error(
        `Identity flapping: ${identity} (${flap.count} reconnections in ${FLAP_WINDOW_MS / 1000}s)`
      );
      const cpFlap = db.getChargepointByIdentity(identity);
      notifications
        .emit(
          'identity_flapping',
          {
            identity,
            count: flap.count,
            seconds: Math.round((now - flap.firstTime) / 1000),
            site_name: cpFlap ? cpFlap.site_name : null,
          },
          { siteId: cpFlap ? cpFlap.site_id : null }
        )
        .catch(() => {});
      return true;
    }
  } else {
    reconnectTracker.set(identity, { count: 1, firstTime: now });
  }
  if (reconnectTracker.size > 50) {
    for (const [id, data] of reconnectTracker) {
      if (now - data.firstTime > FLAP_WINDOW_MS) reconnectTracker.delete(id);
    }
  }
  return false;
}

// ── Heartbeat Watchdog ──
const WATCHDOG_CHECK_INTERVAL_MS = 60 * 1000;
const HEARTBEAT_MISS_FACTOR = 2;
let heartbeatWatchdogTimer = null;

function startHeartbeatWatchdog() {
  heartbeatWatchdogTimer = setInterval(() => {
    // Intervalle imposé à la borne (BootNotificationResponse.interval) : clé 1.6
    // HeartbeatInterval, ou variable 2.0.1 OCPPCommCtrlr.HeartbeatInterval — chacune avec sa
    // valeur initiale globale, éventuellement surchargée sur la borne
    const initHeartbeat16 = parseHeartbeatInterval(
      db.getInitialChargepointConfigByKey('HeartbeatInterval')?.value
    );
    const initHeartbeat201 = parseHeartbeatInterval(
      db.getInitialChargepointVariableByKey('OCPPCommCtrlr', 'HeartbeatInterval')?.value
    );

    const now = Date.now();
    for (const [identity] of connectedClients) {
      const cp = db.getChargepointByIdentity(identity);
      if (!cp || !cp.last_heartbeat) continue;

      const heartbeatInterval =
        cp.ocpp_version === '2.0.1'
          ? parseHeartbeatInterval(
              db.getChargepointVariableByKey(cp.id, 'OCPPCommCtrlr', 'HeartbeatInterval')?.value,
              initHeartbeat201
            )
          : parseHeartbeatInterval(
              db.getChargepointConfigByKey(cp.id, 'HeartbeatInterval')?.value,
              initHeartbeat16
            );
      // 0 = la borne choisit elle-même (pas d'intervalle imposé) : rien à surveiller, sinon
      // timeout = 0 → déconnexion immédiate
      if (!(heartbeatInterval > 0)) continue;
      const timeoutMs = heartbeatInterval * HEARTBEAT_MISS_FACTOR * 1000;
      logger.debug(
        `Watchdog check ${identity}: HeartbeatInterval=${heartbeatInterval}s, timeout=${timeoutMs / 1000}s`
      );

      const lastHb = new Date(cp.last_heartbeat).getTime();
      if (now - lastHb > timeoutMs) {
        const secondsElapsed = Math.round((now - lastHb) / 1000);
        const limitSeconds = heartbeatInterval * HEARTBEAT_MISS_FACTOR;
        logger.warn(
          `Heartbeat timeout for ${identity}: last heartbeat ${secondsElapsed}s ago (limit: ${limitSeconds}s)`
        );
        notifications
          .emit(
            'chargepoint_heartbeat_timeout',
            {
              identity,
              cp_name: cp.cpname || identity,
              site_name: cp.site_name || '',
              seconds_elapsed: secondsElapsed,
              limit_seconds: limitSeconds,
            },
            { siteId: cp.site_id }
          )
          .catch(() => {});
        db.insertErrorEvent(cp.id, 'heartbeat_timeout', {
          ocpp_version: cp.ocpp_version || '1.6',
        });
        broadcast('error_event', { chargepoint_id: cp.id }, cp.site_id ?? null);
        const heartbeatTimeoutPayload = {
          seconds_elapsed: secondsElapsed,
          limit_seconds: limitSeconds,
        };
        db.addOcppMessage(cp.id, 'system', 'EVENT', 'HeartbeatTimeout', heartbeatTimeoutPayload);
        broadcast(
          'ocpp_message',
          {
            identity,
            origin: 'system',
            message_type: 'EVENT',
            action: 'HeartbeatTimeout',
            payload: heartbeatTimeoutPayload,
          },
          cp.site_id ?? null
        );
        disconnectChargepoint(identity, 'heartbeat_timeout');
      }
    }
    for (const [ip, attempts] of wsRateTracker) {
      if (attempts.every((t) => now - t >= WS_RATE_WINDOW_MS)) wsRateTracker.delete(ip);
    }
  }, WATCHDOG_CHECK_INTERVAL_MS);
}

function stopHeartbeatWatchdog() {
  if (heartbeatWatchdogTimer) {
    clearInterval(heartbeatWatchdogTimer);
    heartbeatWatchdogTimer = null;
  }
}

// ── Reservation Cleanup Watchdog ──
const RESERVATION_CLEANUP_INTERVAL_MS = 60 * 1000;
const RESERVATION_GRACE_SECONDS = 60;
let reservationCleanupTimer = null;

function startReservationCleanupWatchdog() {
  reservationCleanupTimer = setInterval(async () => {
    const expired = db.getExpiredActiveReservations(RESERVATION_GRACE_SECONDS);
    logger.debug(`Reservation cleanup: ${expired.length} expired reservation(s) to process`);
    for (const reservation of expired) {
      if (!connectedClients.has(reservation.identity)) continue;
      try {
        const result = await callClient(reservation.identity, 'CancelReservation', {
          reservationId: reservation.reservation_id,
        });
        const status = result?.status ?? 'Rejected';
        // Accepted : la borne a annulé la réservation. Rejected : la borne ne la connaît plus —
        // cas normal après l'expiryDate, la borne libère d'elle-même une réservation expirée
        // (spec CancelReservation : Rejected si aucune réservation ne correspond). Dans les deux
        // cas elle est terminée : on la marque Expired, sinon le CancelReservation serait
        // renvoyé chaque minute indéfiniment (1.6 n'a pas de ReservationStatusUpdate).
        db.updateReservationStatus(reservation.id, 'Expired');
        broadcast(
          'reservation_updated',
          { chargepoint_id: reservation.chargepoint_id },
          db.getChargepointById(reservation.chargepoint_id)?.site_id ?? null
        );
        if (status === 'Accepted') {
          logger.info(
            `Reservation ${reservation.reservation_id} auto-expired on ${reservation.identity}`
          );
        } else {
          logger.info(
            `Reservation ${reservation.reservation_id} already released by ${reservation.identity} (CancelReservation ${status}) — marked Expired`
          );
        }
      } catch (e) {
        logger.error(
          `Failed to cancel expired reservation ${reservation.reservation_id} on ${reservation.identity}: ${e.message}`
        );
      }
    }
  }, RESERVATION_CLEANUP_INTERVAL_MS);
}

function stopReservationCleanupWatchdog() {
  if (reservationCleanupTimer) {
    clearInterval(reservationCleanupTimer);
    reservationCleanupTimer = null;
  }
}

async function remoteStopTransaction(identity, transactionId) {
  const cp = db.getChargepointByIdentity(identity);
  if (cp?.ocpp_version === '2.0.1') {
    return callClient(identity, 'RequestStopTransaction', { transactionId });
  }
  return callClient(identity, 'RemoteStopTransaction', { transactionId: Number(transactionId) });
}

// evseId (2.0.1) : identifiant de l'EVSE à démarrer. Les connectorId sont numérotés par EVSE
// (connecteur 1 sur chaque EVSE) : sur une borne multi-EVSE, connectorId ne désigne donc pas
// l'EVSE. À défaut d'evseId explicite, on retombe sur connectorId (borne mono-connecteur par EVSE).
//
// `pending` ({ source, userId }) : le démarrage est mémorisé (avec le badge et, en 2.0.1, le
// remoteStartId) jusqu'au StartTransaction / TransactionEvent(Started) — voir remoteStarts.js.
// La mémorisation est retirée si la borne refuse ou ne répond pas.
async function remoteStartTransaction(
  identity,
  connectorId,
  idToken,
  evseId = null,
  pending = null
) {
  const cp = db.getChargepointByIdentity(identity);
  const is201 = cp?.ocpp_version === '2.0.1';
  const remoteStartId = is201 ? Math.floor(Math.random() * 2147483647) : undefined;
  const key = pending
    ? registerPendingRemoteStart(pendingRemoteStarts, identity, connectorId, {
        source: pending.source || 'remote',
        userId: pending.userId ?? null,
        idTag: idToken,
        ...(is201 ? { remoteStartId } : {}),
      })
    : null;
  try {
    let result;
    if (is201) {
      // Badge généré par le CSMS (ADMIN / MGR-x / WEB-x) : type « Central » (IdTokenEnumType :
      // identifiant généré par le CSMS) ; sinon le type réel du badge
      const tag = db.getIdTagByTag(idToken, cp.site_id);
      const tokenType = isGeneratedTag(idToken) ? 'Central' : tag?.token_type || 'ISO14443';
      result = await callClient(identity, 'RequestStartTransaction', {
        remoteStartId,
        evseId: evseId ?? connectorId,
        idToken: { idToken, type: tokenType },
      });
    } else {
      result = await callClient(identity, 'RemoteStartTransaction', {
        connectorId,
        idTag: idToken,
      });
    }
    if (key && result?.status !== 'Accepted') pendingRemoteStarts.delete(key);
    return result;
  } catch (err) {
    if (key) pendingRemoteStarts.delete(key);
    throw err;
  }
}

// ── Diagnostic d'un refus de profil de sécurité : le plus verbeux possible ──
// Résumé du certificat client présenté par la borne (null si aucun) pour les logs.
function describeClientCert(socket, identity) {
  let peer;
  try {
    peer = socket && socket.getPeerCertificate ? socket.getPeerCertificate() : null;
  } catch {
    peer = null;
  }
  if (!peer || !peer.subject || Object.keys(peer.subject).length === 0) return { present: false };
  return {
    present: true,
    subjectCN: peer.subject.CN ?? null,
    issuerCN: peer.issuer?.CN ?? null,
    serial: peer.serialNumber ?? null,
    fingerprint256: peer.fingerprint256 ?? null,
    validFrom: peer.valid_from ?? null,
    validTo: peer.valid_to ?? null,
    tlsAuthorized: socket.authorized === true,
    tlsAuthorizationError: socket.authorizationError ? String(socket.authorizationError) : null,
    cnMatchesIdentity: verifyClientCertMatchesIdentity(peer, identity),
    revoked: isClientCertRevoked(peer),
  };
}

// Résumé non sensible d'une tentative de connexion avec mot de passe (jamais la valeur) :
// aide à voir si la borne envoie autre chose que ce qui est enregistré (longueur, jeu de
// caractères, forme hexadécimale) et quels sous-protocoles OCPP elle propose.
function describePasswordAttempt(handshake, password, isWSS) {
  let shape = 'none';
  if (password) {
    if (/[^ -~]/.test(password)) shape = 'non-ascii';
    else if (/^[0-9a-f]+$/i.test(password) && password.length % 2 === 0) shape = 'hex';
    else if (/^[a-z0-9]+$/i.test(password)) shape = 'alphanumeric';
    else shape = 'contains-special-characters';
  }
  const protocols = handshake && handshake.protocols ? [...handshake.protocols].join(',') : 'n/a';
  return (
    `transport=${isWSS ? 'WSS' : 'WS'}, password_length=${password ? password.length : 0}, ` +
    `password_shape=${shape}, offered_protocols=${protocols || 'none'}`
  );
}

const toPem = (der) =>
  `-----BEGIN CERTIFICATE-----\n${der
    .toString('base64')
    .match(/.{1,64}/g)
    .join('\n')}\n-----END CERTIFICATE-----`;

// Chaîne de certificats effectivement envoyée par la borne (feuille puis émetteurs que Node a
// pu relier), avec le PEM de chacun : permet de récupérer la CA d'un fabricant dans les logs.
// Un client n'envoie qu'une seule chaîne (une seule identité) ; si seul la feuille est
// présente, la CA émettrice n'a pas été envoyée par la borne.
function describeClientCertChain(socket) {
  let cert;
  try {
    cert = socket && socket.getPeerCertificate ? socket.getPeerCertificate(true) : null;
  } catch {
    return [];
  }
  const chain = [];
  const seen = new Set();
  while (cert && cert.subject && Object.keys(cert.subject).length > 0 && chain.length < 10) {
    const key = cert.fingerprint256 || cert.serialNumber || String(chain.length);
    if (seen.has(key)) break;
    seen.add(key);
    chain.push({
      subjectCN: cert.subject.CN ?? null,
      issuerCN: cert.issuer?.CN ?? null,
      serial: cert.serialNumber ?? null,
      fingerprint256: cert.fingerprint256 ?? null,
      selfSigned: cert.issuerCertificate === cert,
      pem: cert.raw ? toPem(cert.raw) : null,
    });
    if (cert.issuerCertificate === cert) break;
    cert = cert.issuerCertificate;
  }
  return chain;
}

function formatClientCertChain(chain) {
  if (chain.length === 0) return 'client_chain=none';
  const items = chain.map(
    (c, i) =>
      `${i + 1}:{subject_CN=${c.subjectCN}, issuer_CN=${c.issuerCN}, serial=${c.serial}, sha256=${c.fingerprint256}${c.selfSigned ? ', self_signed=true' : ''}}`
  );
  const note =
    chain.length === 1 && !chain[0].selfSigned
      ? ` — only the leaf was presented: the issuing CA "${chain[0].issuerCN}" was not sent by the charge point`
      : '';
  return `client_chain(${chain.length})=[${items.join(' | ')}]${note}`;
}

function formatClientCert(cert) {
  if (!cert.present) return 'client_cert=none';
  return (
    `client_cert={subject_CN=${cert.subjectCN}, issuer_CN=${cert.issuerCN}, serial=${cert.serial}, ` +
    `valid=${cert.validFrom} -> ${cert.validTo}, sha256=${cert.fingerprint256}, ` +
    `tls_authorized=${cert.tlsAuthorized}, tls_authorization_error=${cert.tlsAuthorizationError}, ` +
    `cn_matches_identity=${cert.cnMatchesIdentity}, revoked=${cert.revoked}}`
  );
}

function formatTlsSession(socket) {
  if (!socket || !socket.getProtocol) return 'tls=n/a';
  return `tls=${socket.getProtocol() || 'n/a'} cipher=${socket.getCipher?.()?.name || 'n/a'}`;
}

// Causes lisibles du refus (une ou plusieurs), à partir de ce que le serveur a constaté
// Comment une connexion non vérifiée par certificat a été acceptée (jamais en mTLS vérifié,
// traité à part) : mot de passe, ou aucune authentification si l'enforcement est désactivé.
// Un certificat client présenté mais non vérifié est signalé en warn avec ses causes.
function describeAcceptedAuth({ isWSS, cert, hasPassword, caFileConfigured, identity }) {
  const method = hasPassword
    ? 'auth_method=basic_auth'
    : 'auth_method=none (no authentication, security profile enforcement disabled for this version)';
  if (!isWSS || !cert.present) return { level: 'info', message: method };
  const causes = explainSecurityProfileRefusal({
    isWSS,
    cert,
    hasPassword,
    caFileConfigured,
    identity,
  });
  return {
    level: 'warn',
    message:
      `${method} — client certificate presented but NOT verified (mTLS not used): ` +
      `${causes.join(' | ') || 'unknown'}`,
  };
}

function explainSecurityProfileRefusal({ isWSS, cert, hasPassword, caFileConfigured, identity }) {
  const causes = [];
  if (!isWSS) {
    if (!hasPassword) {
      causes.push('plain WS connection without Basic Auth password (WS requires a password)');
    }
    return causes;
  }
  if (!cert.present) {
    if (!hasPassword) {
      causes.push(
        'no client certificate received during the TLS handshake and no Basic Auth password'
      );
    }
    return causes;
  }
  if (!cert.tlsAuthorized) {
    causes.push(
      `client certificate not trusted by the server TLS layer (${cert.tlsAuthorizationError || 'no verification error reported'})`
    );
    if (!caFileConfigured) {
      causes.push(
        'ocpp.wss.caFile is EMPTY: only the default public CAs are trusted, so a certificate signed by the local client CA cannot be verified — set ocpp.wss.caFile to certs/clients/ca.crt and restart'
      );
    }
  }
  if (cert.revoked) {
    causes.push(
      'client certificate has been revoked (regenerated or charge point deleted) — install the current certificate on the charge point'
    );
  }
  if (!cert.cnMatchesIdentity) {
    causes.push(
      `certificate CN "${cert.subjectCN}" does not match the connection identity "${identity}"`
    );
  }
  return causes;
}

// ── Handshake TLS refusé (WSS) : sans ce handler, l'échec est silencieux ──
// Typiquement : la borne ne fait pas confiance au certificat serveur, ou le serveur
// refuse son certificat client. Nécessaire pour diagnostiquer une borne qui ne se connecte pas.
function createTlsClientErrorHandler(log) {
  return (err, socket) => {
    const proxied = getProxiedAddress(socket);
    const remote = proxied
      ? `${proxied} (via ${socket.remoteAddress})`
      : socket?.remoteAddress
        ? `${socket.remoteAddress}:${socket.remotePort}`
        : 'unknown';
    const reason = err.code ? `${err.code} - ${err.message}` : err.message;
    log.warn(`WSS TLS handshake failed from ${remote}: ${reason}`);
  };
}

module.exports = {
  createOCPPServerBase,
  createTlsClientErrorHandler,
  describeClientCert,
  describeClientCertChain,
  describeAcceptedAuth,
  describePasswordAttempt,
  formatClientCertChain,
  explainSecurityProfileRefusal,
  setBroadcast,
  broadcast,
  setUiSessionCloser,
  closeUiSessions,
  getConnectedClients,
  callClient,
  registerCallClientImpl,
  registerHandlersFn,
  disconnectChargepoint,
  trackRepeatedAuthReject,
  startHeartbeatWatchdog,
  stopHeartbeatWatchdog,
  startReservationCleanupWatchdog,
  stopReservationCleanupWatchdog,
  remoteStopTransaction,
  remoteStartTransaction,
  pendingRemoteStarts,
  pendingChargepoints,
  refusedChargepoints,
  refuseUnknownChargepoint,
  clearUnknownChargepoint,
  checkConnectorErrorCooldown,
  debounceAvailabilityNotif,
  getSiteIdByIdentity,
};
