'use strict';

const mockDb = {
  getChargepointByIdentity: jest.fn(),
  getChargepointById: jest.fn(),
  updateChargepointByIdentity: jest.fn(),
  addOcppMessage: jest.fn(),
  createTransaction: jest.fn(),
  stopTransaction: jest.fn(),
  correctServerClosedTransaction: jest.fn(),
  stopRejectedTransaction: jest.fn(),
  getTransactions: jest.fn(() => []),
  getTransactionByTransactionId: jest.fn(),
  getActiveTransactionByConnector: jest.fn(),
  updateChargepointStatus: jest.fn(),
  touchLastHeartbeat: jest.fn(),
  upsertConnector: jest.fn(),
  upsertEvse: jest.fn(),
  getConnectorByChargepointAndId: jest.fn(),
  getConnectorsByChargepoint: jest.fn(() => []),
  authorizeIdTag: jest.fn(),
  addIdTagEvent: jest.fn(),
  getIdTagByTag: jest.fn(),
  updateConnectorMeterValue: jest.fn(),
  updateEvseMeterValue: jest.fn(),
  updateChargepointMeterValue: jest.fn(),
  updateTransactionPowerEnergy: jest.fn(),
  upsertTransactionValues: jest.fn(),
  updateTransactionChargingState: jest.fn(),
  getInitialChargepointConfigByKey: jest.fn(() => ({ value: '300' })),
  getInitialChargepointVariableByKey: jest.fn(() => ({ value: '300' })),
  getEnabledInitialChargepointVariables: jest.fn(() => []),
  getChargepointOverrideVariables: jest.fn(() => []),
  getChargingProfiles: jest.fn(() => []),
  updateChargingProfileStatus: jest.fn(),
  markChargepointInitialized: jest.fn(),
  upsertChargepointVariable: jest.fn(),
  upsertReportedChargepointVariable: jest.fn(),
  updateChargepointFeatures201: jest.fn(),
  activateReservationByConnector: jest.fn(),
  expireActiveReservationByConnector: jest.fn(),
  fulfillInUseReservationByConnector: jest.fn(),
  startUsingReservationByConnectorAndIdTag: jest.fn(() => 0),
  getReservationByOcppId: jest.fn(),
  fulfillReservationByConnectorAndIdTag: jest.fn(() => 0),
  activateReservationByEvse: jest.fn(),
  expireActiveReservationByEvse: jest.fn(),
  startUsingReservationByEvseAndIdTag: jest.fn(() => 0),
  fulfillInUseReservationByEvse: jest.fn(),
  fulfillReservationByEvseAndIdTag: jest.fn(() => 0),
  updateReservationStatus: jest.fn(),
  insertErrorEvent: jest.fn(),
  lookupVendorErrorCode: jest.fn(() => null),
  updateErrorEvent: jest.fn(),
  updateConnectorCnstatus: jest.fn(),
  createIdTag: jest.fn(),
  setTransactionIdTag: jest.fn(() => 1),
  getChargepointVariableByKey: jest.fn(),
};

jest.mock('../../src/database', () => mockDb);

const mockNotifications = { emit: jest.fn().mockResolvedValue(undefined) };
jest.mock('../../src/notifications', () => mockNotifications);

jest.mock('../../src/logger', () => ({
  scope: () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
    silly: jest.fn(),
  }),
}));

const mockConnectedClients = new Map();
const mockBroadcast = jest.fn();
const mockTrackRepeatedAuthReject = jest.fn();
const mockDebounceAvailabilityNotif = jest.fn((identity, connectorId, fn) => fn());
const mockCheckConnectorErrorCooldown = jest.fn(() => true);
const mockPendingRemoteStarts = new Map();

jest.mock('../../src/ocpp-common', () => ({
  broadcast: mockBroadcast,
  getConnectedClients: jest.fn(() => mockConnectedClients),
  trackRepeatedAuthReject: mockTrackRepeatedAuthReject,
  registerCallClientImpl: jest.fn(),
  registerHandlersFn: jest.fn(),
  debounceAvailabilityNotif: mockDebounceAvailabilityNotif,
  checkConnectorErrorCooldown: mockCheckConnectorErrorCooldown,
  pendingRemoteStarts: mockPendingRemoteStarts,
}));

const {
  callClient201,
  register201Handlers,
  startSourceFor,
  _resetRecentFaults,
} = require('../../src/ocpp-server-201');

function makeLoggedHandle(client) {
  return function loggedHandle(action, handler) {
    client._handlers[action] = handler;
  };
}

function makeClient(identity) {
  return {
    identity,
    protocol: 'ocpp2.0.1',
    call: jest.fn().mockResolvedValue({}),
    handle: jest.fn(),
    once: jest.fn(),
    _handlers: {},
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockConnectedClients.clear();
  mockPendingRemoteStarts.clear();
  _resetRecentFaults();
});

// ── callClient201 ──
describe('ocpp-server-201 — callClient201', () => {
  it('throws when chargepoint not connected', async () => {
    await expect(callClient201('UNKNOWN', 'Reset', {})).rejects.toThrow('not connected');
  });

  it('calls the client and returns result', async () => {
    const mockClient = { call: jest.fn().mockResolvedValue({ status: 'Accepted' }) };
    mockConnectedClients.set('CP001', mockClient);
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1 });

    const result = await callClient201('CP001', 'Reset', { type: 'Soft' });
    expect(result).toEqual({ status: 'Accepted' });
    expect(mockClient.call).toHaveBeenCalledWith('Reset', { type: 'Soft' });
  });

  it('broadcasts outbound CALL and inbound CALLRESULT', async () => {
    const mockClient = { call: jest.fn().mockResolvedValue({ status: 'Accepted' }) };
    mockConnectedClients.set('CP001', mockClient);
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1 });

    await callClient201('CP001', 'Reset', { type: 'Soft' });
    expect(mockBroadcast).toHaveBeenCalledWith(
      'ocpp_message',
      expect.objectContaining({ message_type: 'CALL' }),
      null
    );
    expect(mockBroadcast).toHaveBeenCalledWith(
      'ocpp_message',
      expect.objectContaining({ message_type: 'CALLRESULT' }),
      null
    );
  });

  it('works when cp is null (no DB record)', async () => {
    const mockClient = { call: jest.fn().mockResolvedValue({}) };
    mockConnectedClients.set('CP002', mockClient);
    mockDb.getChargepointByIdentity.mockReturnValue(null);

    await expect(callClient201('CP002', 'Reset', {})).resolves.toEqual({});
  });

  it('broadcasts CALLERROR and rethrows on client.call error', async () => {
    const mockClient = { call: jest.fn().mockRejectedValue(new Error('timeout')) };
    mockConnectedClients.set('CP003', mockClient);
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 3 });

    await expect(callClient201('CP003', 'Reset', {})).rejects.toThrow('timeout');
    expect(mockBroadcast).toHaveBeenCalledWith(
      'ocpp_message',
      expect.objectContaining({ message_type: 'CALLERROR' }),
      null
    );
  });
});

// ── BootNotification ──
describe('ocpp-server-201 — BootNotification', () => {
  let client;

  beforeEach(() => {
    client = makeClient('CP001');
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, site_id: 1 });
    register201Handlers(client, makeLoggedHandle(client));
  });

  it('registers the handler', () => {
    expect(client._handlers['BootNotification']).toBeDefined();
  });

  it('returns Accepted with heartbeat interval and currentTime', () => {
    const result = client._handlers['BootNotification']({
      chargingStation: { vendorName: 'ABB', model: 'Terra DC' },
    });
    expect(result.status).toBe('Accepted');
    expect(result.interval).toBe(300);
    expect(result.currentTime).toBeDefined();
  });

  it('maps chargingStation fields to updateChargepointByIdentity', () => {
    client._handlers['BootNotification']({
      chargingStation: {
        vendorName: 'ABB',
        model: 'Terra',
        serialNumber: 'SN123',
        firmwareVersion: '1.0.0',
        modem: { iccid: '12345', imsi: '67890' },
      },
    });
    expect(mockDb.updateChargepointByIdentity).toHaveBeenCalledWith(
      'CP001',
      expect.objectContaining({
        vendor: 'ABB',
        model: 'Terra',
        serial_number: 'SN123',
        firmware_version: '1.0.0',
        iccid: '12345',
        imsi: '67890',
      })
    );
  });

  it('sanitizes vendor/model fields (strips XSS and truncates)', () => {
    client._handlers['BootNotification']({
      chargingStation: {
        vendorName: '<script>alert(1)</script>',
        model: 'M' + 'X'.repeat(80),
      },
    });
    expect(mockDb.updateChargepointByIdentity).toHaveBeenCalledWith(
      'CP001',
      expect.objectContaining({
        vendor: 'scriptalert(1)/script',
        model: 'M' + 'X'.repeat(19),
      })
    );
  });

  it('broadcasts chargepoint_update after upsert', () => {
    client._handlers['BootNotification']({ chargingStation: { vendorName: 'X' } });
    expect(mockBroadcast).toHaveBeenCalledWith(
      'chargepoint_update',
      expect.any(Object),
      expect.anything()
    );
  });

  it('uses default 300s interval when variable not found', () => {
    mockDb.getInitialChargepointVariableByKey.mockReturnValue(null);
    const result = client._handlers['BootNotification']({ chargingStation: { vendorName: 'X' } });
    expect(result.interval).toBe(300);
  });
});

// ── Heartbeat ──
describe('ocpp-server-201 — Heartbeat', () => {
  let client;

  beforeEach(() => {
    client = makeClient('CP001');
    mockDb.getChargepointByIdentity.mockReturnValue({
      id: 1,
      site_id: 1,
      last_heartbeat: new Date().toISOString(),
    });
    register201Handlers(client, makeLoggedHandle(client));
  });

  it('returns currentTime', () => {
    const result = client._handlers['Heartbeat']({});
    expect(result.currentTime).toBeDefined();
  });

  it('does not call updateChargepointStatus (handled by makeLoggedHandle)', () => {
    mockDb.updateChargepointStatus.mockClear();
    client._handlers['Heartbeat']({});
    expect(mockDb.updateChargepointStatus).not.toHaveBeenCalled();
  });

  it('broadcasts chargepoint_heartbeat', () => {
    client._handlers['Heartbeat']({});
    expect(mockBroadcast).toHaveBeenCalledWith(
      'chargepoint_heartbeat',
      expect.any(Object),
      expect.anything()
    );
  });
});

// ── Authorize ──
describe('ocpp-server-201 — Authorize', () => {
  let client;

  beforeEach(() => {
    client = makeClient('CP001');
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, mode: 1, site_id: 1 });
    mockDb.authorizeIdTag.mockReturnValue({ status: 'Accepted', tag: null });
    register201Handlers(client, makeLoggedHandle(client));
  });

  it('returns idTokenInfo.status Accepted for valid tag', () => {
    const result = client._handlers['Authorize']({
      idToken: { idToken: 'TAG001', type: 'ISO14443' },
    });
    expect(result.idTokenInfo.status).toBe('Accepted');
  });

  it('reads idToken from idToken.idToken (not flat idTag)', () => {
    client._handlers['Authorize']({ idToken: { idToken: 'TAG002', type: 'ISO14443' } });
    expect(mockDb.authorizeIdTag).toHaveBeenCalledWith('TAG002', 1, 'ISO14443');
  });

  it('passes token type to authorizeIdTag for type validation', () => {
    client._handlers['Authorize']({ idToken: { idToken: 'TAG003', type: 'KeyCode' } });
    expect(mockDb.authorizeIdTag).toHaveBeenCalledWith('TAG003', 1, 'KeyCode');
  });

  it('passes null token type when idToken has no type field', () => {
    client._handlers['Authorize']({ idToken: { idToken: 'TAG004' } });
    expect(mockDb.authorizeIdTag).toHaveBeenCalledWith('TAG004', 1, null);
  });

  it('returns Invalid when token type mismatches stored type', () => {
    mockDb.authorizeIdTag.mockReturnValue({ status: 'Invalid', reason: 'type_mismatch', tag: {} });
    const result = client._handlers['Authorize']({ idToken: { idToken: 'TAG005', type: 'KeyCode' } });
    expect(result.idTokenInfo.status).toBe('Invalid');
  });

  it('returns idTokenInfo.status Invalid for unknown tag and tracks rejection', () => {
    mockDb.authorizeIdTag.mockReturnValue({ status: 'Invalid', reason: 'unknown', tag: null });
    const result = client._handlers['Authorize']({
      idToken: { idToken: 'BAD', type: 'ISO14443' },
    });
    expect(result.idTokenInfo.status).toBe('Invalid');
    expect(mockTrackRepeatedAuthReject).toHaveBeenCalledWith('BAD', 'CP001', expect.any(Object));
  });

  it('includes cacheExpiryDateTime in idTokenInfo when tag has expiry_date', () => {
    mockDb.authorizeIdTag.mockReturnValue({
      status: 'Accepted',
      tag: { expiry_date: '2030-01-01T00:00:00Z' },
    });
    const result = client._handlers['Authorize']({
      idToken: { idToken: 'TAG_EXP', type: 'ISO14443' },
    });
    expect(result.idTokenInfo).toEqual({
      status: 'Accepted',
      cacheExpiryDateTime: '2030-01-01T00:00:00Z',
    });
  });

  it('omits cacheExpiryDateTime when tag has no expiry_date', () => {
    mockDb.authorizeIdTag.mockReturnValue({ status: 'Accepted', tag: { expiry_date: null } });
    const result = client._handlers['Authorize']({
      idToken: { idToken: 'TAG_NOEXP', type: 'ISO14443' },
    });
    expect(result.idTokenInfo).toEqual({ status: 'Accepted' });
  });

  it('always accepts in mode 3 (free charging)', () => {
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, mode: 3, site_id: 1 });
    mockDb.authorizeIdTag.mockReturnValue({ status: 'Invalid' });
    const result = client._handlers['Authorize']({
      idToken: { idToken: 'ANY', type: 'ISO14443' },
    });
    expect(result.idTokenInfo.status).toBe('Accepted');
  });

  it.each(['WEB-5', 'ADMIN', 'MGR-3'])(
    'blocks auto-tag prefix "%s" (clone protection)',
    (idTag) => {
      const result = client._handlers['Authorize']({ idToken: { idToken: idTag, type: 'ISO14443' } });
      expect(result.idTokenInfo.status).toBe('Blocked');
      expect(mockDb.authorizeIdTag).not.toHaveBeenCalled();
      expect(mockDb.addIdTagEvent).toHaveBeenCalledWith(
        1, null, idTag, 'Blocked', 'auto_tag_rfid', 'authorize'
      );
    }
  );
});

// ── StatusNotification ──
describe('ocpp-server-201 — StatusNotification', () => {
  let client;
  const TS = new Date().toISOString();

  beforeEach(() => {
    client = makeClient('CP001');
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, site_id: 1 });
    mockDb.getConnectorByChargepointAndId.mockReturnValue(null);
    mockDb.getConnectorsByChargepoint.mockReturnValue([]);
    mockDb.getTransactions.mockReturnValue([]);
    mockDb.getActiveTransactionByConnector.mockReturnValue(null);
    mockDb.startUsingReservationByEvseAndIdTag.mockReturnValue(0);
    register201Handlers(client, makeLoggedHandle(client));
  });

  it('evseId=0 updates chargepoint status and does not touch connectors', () => {
    client._handlers['StatusNotification']({
      evseId: 0,
      connectorId: 0,
      connectorStatus: 'Available',
      timestamp: TS,
    });
    expect(mockDb.updateChargepointStatus).toHaveBeenCalledWith('CP001', 'Available', true);
    expect(mockDb.upsertConnector).not.toHaveBeenCalled();
  });

  it('maps Occupied → cnstatus=Preparing + cnstatus_raw=Occupied', () => {
    client._handlers['StatusNotification']({
      evseId: 1,
      connectorId: 1,
      connectorStatus: 'Occupied',
      timestamp: TS,
    });
    expect(mockDb.upsertConnector).toHaveBeenCalledWith(
      1, 1, 'Preparing', 'NoError', null, null, null, 1, 'Occupied'
    );
  });

  it('maps Available → cnstatus=Available', () => {
    client._handlers['StatusNotification']({
      evseId: 1,
      connectorId: 1,
      connectorStatus: 'Available',
      timestamp: TS,
    });
    expect(mockDb.upsertConnector).toHaveBeenCalledWith(
      1, 1, 'Available', 'NoError', null, null, null, 1, 'Available'
    );
  });

  it('calls upsertEvse with evseId and mapped cnstatus', () => {
    client._handlers['StatusNotification']({
      evseId: 2,
      connectorId: 1,
      connectorStatus: 'Available',
      timestamp: TS,
    });
    expect(mockDb.upsertEvse).toHaveBeenCalledWith(1, 2, 'Available');
    // connector_id en DB doit être params.connectorId (1), pas evseId (2)
    expect(mockDb.upsertConnector).toHaveBeenCalledWith(
      1, 1, 'Available', 'NoError', null, null, null, 2, 'Available'
    );
  });

  it('EVSE1-Connector2 et EVSE2-Connector1 appellent upsertConnector avec le bon connectorId', () => {
    jest.clearAllMocks();
    client._handlers['StatusNotification']({
      evseId: 1,
      connectorId: 2,
      connectorStatus: 'Available',
      timestamp: TS,
    });
    expect(mockDb.upsertConnector).toHaveBeenCalledWith(
      1, 2, 'Available', 'NoError', null, null, null, 1, 'Available'
    );

    jest.clearAllMocks();
    client._handlers['StatusNotification']({
      evseId: 2,
      connectorId: 1,
      connectorStatus: 'Available',
      timestamp: TS,
    });
    expect(mockDb.upsertConnector).toHaveBeenCalledWith(
      1, 1, 'Available', 'NoError', null, null, null, 2, 'Available'
    );
  });

  it('activates reservation by evseId and broadcasts when status is Reserved', () => {
    client._handlers['StatusNotification']({
      evseId: 2,
      connectorId: 1,
      connectorStatus: 'Reserved',
      timestamp: TS,
    });
    expect(mockDb.activateReservationByEvse).toHaveBeenCalledWith(1, 2);
    expect(mockDb.activateReservationByConnector).not.toHaveBeenCalled();
    expect(mockBroadcast).toHaveBeenCalledWith(
      'reservation_updated',
      { chargepoint_id: 1 },
      expect.anything()
    );
  });

  it('calls debounceAvailabilityNotif when transitioning from Unavailable to Available', () => {
    mockDb.getConnectorByChargepointAndId.mockReturnValue({ cnstatus: 'Unavailable' });
    client._handlers['StatusNotification']({
      evseId: 1,
      connectorId: 1,
      connectorStatus: 'Available',
      timestamp: TS,
    });
    expect(mockDebounceAvailabilityNotif).toHaveBeenCalledWith('CP001', 1, expect.any(Function));
  });

  it('inserts error event for Faulted status', () => {
    client._handlers['StatusNotification']({
      evseId: 1,
      connectorId: 1,
      connectorStatus: 'Faulted',
      timestamp: TS,
    });
    expect(mockDb.insertErrorEvent).toHaveBeenCalledWith(
      1,
      'status_error',
      expect.objectContaining({ ocpp_version: '2.0.1', evse_id: 1, connector_id: 1, status: 'Faulted' })
    );
    // Le statut n'est pas un code d'erreur : le code arrive par NotifyEvent Problem
    expect(mockDb.insertErrorEvent.mock.calls[0][2].error_code).toBeUndefined();
    expect(mockBroadcast).toHaveBeenCalledWith('error_event', { chargepoint_id: 1 }, expect.anything());
  });

  it('closes orphan transaction when connector becomes Available', () => {
    mockDb.getTransactions.mockReturnValue([
      { transaction_id: 'TX-OLD', connector_id: 1, meter_start: 500 },
    ]);
    client._handlers['StatusNotification']({
      evseId: 1,
      connectorId: 1,
      connectorStatus: 'Available',
      timestamp: TS,
    });
    expect(mockDb.stopTransaction).toHaveBeenCalledWith(1, 'TX-OLD', 500, TS, 'EVDisconnected', 'server');
  });

  it('returns empty object', () => {
    const result = client._handlers['StatusNotification']({
      evseId: 1,
      connectorId: 1,
      connectorStatus: 'Available',
      timestamp: TS,
    });
    expect(result).toEqual({});
  });

  it('preserves Charging when StatusNotification(Occupied) fires during active Charging transaction', () => {
    mockDb.getActiveTransactionByConnector.mockReturnValueOnce({
      transaction_id: 'TX-001',
      charging_state: 'Charging',
    });
    client._handlers['StatusNotification']({
      evseId: 1,
      connectorId: 1,
      connectorStatus: 'Occupied',
      timestamp: TS,
    });
    expect(mockDb.upsertConnector).toHaveBeenCalledWith(
      1, 1, 'Charging', 'NoError', null, null, null, 1, 'Occupied'
    );
    expect(mockBroadcast).toHaveBeenCalledWith('status_update', expect.any(Object), expect.anything());
  });

  it('uses Preparing when StatusNotification(Occupied) fires with no active transaction', () => {
    mockDb.getActiveTransactionByConnector.mockReturnValueOnce(null);
    client._handlers['StatusNotification']({
      evseId: 1,
      connectorId: 1,
      connectorStatus: 'Occupied',
      timestamp: TS,
    });
    expect(mockDb.upsertConnector).toHaveBeenCalledWith(
      1, 1, 'Preparing', 'NoError', null, null, null, 1, 'Occupied'
    );
  });

  it('Plug&Charge mode 2 : envoie RequestStartTransaction quand Occupied sans transaction active', async () => {
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, mode: 2, site_id: 42 });
    mockDb.getActiveTransactionByConnector.mockReturnValue(null);
    mockDb.getIdTagByTag.mockReturnValue(null);
    mockConnectedClients.set('CP001', client);

    client._handlers['StatusNotification']({
      evseId: 1,
      connectorId: 1,
      connectorStatus: 'Occupied',
      timestamp: TS,
    });

    await new Promise((r) => setImmediate(r));

    expect(client.call).toHaveBeenCalledWith('RequestStartTransaction', {
      remoteStartId: expect.any(Number),
      evseId: 1,
      idToken: { idToken: 'MGR-42', type: 'Central' },
    });
    expect(mockDb.createIdTag).toHaveBeenCalledWith('MGR-42', null, 42, expect.any(String), null, 0);
  });

  it('Plug&Charge mode 2 : ne déclenche pas RequestStartTransaction si transaction déjà active', async () => {
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, mode: 2, site_id: 42 });
    mockDb.getActiveTransactionByConnector.mockReturnValue({ transaction_id: 'TX-001', charging_state: 'Charging' });
    mockConnectedClients.set('CP001', client);

    client._handlers['StatusNotification']({
      evseId: 1,
      connectorId: 1,
      connectorStatus: 'Occupied',
      timestamp: TS,
    });

    await new Promise((r) => setImmediate(r));

    expect(client.call).not.toHaveBeenCalledWith('RequestStartTransaction', expect.anything());
  });

  describe('Plug&Charge mode 2 : uniquement sur un nouveau branchement', () => {
    const occupied = () =>
      client._handlers['StatusNotification']({
        evseId: 1,
        connectorId: 1,
        connectorStatus: 'Occupied',
        timestamp: TS,
      });

    beforeEach(() => {
      mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, mode: 2, site_id: 42 });
      mockDb.getActiveTransactionByConnector.mockReturnValue(null);
      mockConnectedClients.set('CP001', client);
    });

    it.each(['Available', 'Unavailable', 'Reserved', 'Faulted'])(
      'déclenche depuis le statut précédent %s',
      async (previous) => {
        mockDb.getConnectorByChargepointAndId.mockReturnValue({ cnstatus: previous });
        occupied();
        await new Promise((r) => setImmediate(r));
        expect(client.call).toHaveBeenCalledWith('RequestStartTransaction', expect.anything());
      }
    );

    it.each(['Finishing', 'Preparing', 'Charging', 'SuspendedEV', 'SuspendedEVSE'])(
      'ne redémarre PAS depuis %s (véhicule resté branché après un arrêt)',
      async (previous) => {
        mockDb.getConnectorByChargepointAndId.mockReturnValue({ cnstatus: previous });
        occupied();
        await new Promise((r) => setImmediate(r));
        expect(client.call).not.toHaveBeenCalledWith('RequestStartTransaction', expect.anything());
      }
    );

    it('déclenche sur le premier statut connu (reconnexion, véhicule déjà branché)', async () => {
      mockDb.getConnectorByChargepointAndId.mockReturnValue(null);
      occupied();
      await new Promise((r) => setImmediate(r));
      expect(client.call).toHaveBeenCalledWith('RequestStartTransaction', expect.anything());
    });
  });

  it('mode 1 : ne déclenche pas RequestStartTransaction sur Occupied', async () => {
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, mode: 1, site_id: 42 });
    mockDb.getActiveTransactionByConnector.mockReturnValue(null);
    mockConnectedClients.set('CP001', client);

    client._handlers['StatusNotification']({
      evseId: 1,
      connectorId: 1,
      connectorStatus: 'Occupied',
      timestamp: TS,
    });

    await new Promise((r) => setImmediate(r));

    expect(client.call).not.toHaveBeenCalledWith('RequestStartTransaction', expect.anything());
  });
});

// ── TransactionEvent Started ──
describe('ocpp-server-201 — TransactionEvent Started', () => {
  let client;
  const TS = new Date().toISOString();

  beforeEach(() => {
    client = makeClient('CP001');
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, mode: 1, site_id: 1 });
    mockDb.authorizeIdTag.mockReturnValue({ status: 'Accepted' });
    mockDb.createTransaction.mockReturnValue({ transaction_id: 'TX-ABC' });
    mockDb.getTransactions.mockReturnValue([]);
    mockDb.getTransactionByTransactionId.mockReturnValue(undefined);
    mockDb.getIdTagByTag.mockReturnValue(null);
    mockDb.getConnectorsByChargepoint.mockReturnValue([]);
    register201Handlers(client, makeLoggedHandle(client));
  });

  it('creates a transaction and returns idTokenInfo Accepted', () => {
    const result = client._handlers['TransactionEvent']({
      eventType: 'Started',
      triggerReason: 'Authorized',
      transactionInfo: { transactionId: 'TX-001' },
      idToken: { idToken: 'TAG001', type: 'ISO14443' },
      evse: { id: 1 },
      meterValue: [],
      timestamp: TS,
    });
    expect(result.idTokenInfo.status).toBe('Accepted');
    expect(mockDb.createTransaction).toHaveBeenCalled();
  });

  it('includes cacheExpiryDateTime in idTokenInfo when tag has expiry_date', () => {
    mockDb.authorizeIdTag.mockReturnValue({
      status: 'Accepted',
      tag: { expiry_date: '2030-01-01T00:00:00Z' },
    });
    const result = client._handlers['TransactionEvent']({
      eventType: 'Started',
      triggerReason: 'Authorized',
      transactionInfo: { transactionId: 'TX-EXP' },
      idToken: { idToken: 'TAG_EXP', type: 'ISO14443' },
      evse: { id: 1 },
      meterValue: [],
      timestamp: TS,
    });
    expect(result.idTokenInfo).toEqual({
      status: 'Accepted',
      cacheExpiryDateTime: '2030-01-01T00:00:00Z',
    });
  });

  it('maps triggerReason Authorized → start_source rfid', () => {
    client._handlers['TransactionEvent']({
      eventType: 'Started',
      triggerReason: 'Authorized',
      transactionInfo: { transactionId: 'TX-002' },
      idToken: { idToken: 'TAG001', type: 'ISO14443' },
      evse: { id: 1 },
      meterValue: [],
      timestamp: TS,
    });
    expect(mockDb.createTransaction).toHaveBeenCalledWith(
      expect.anything(), expect.anything(), expect.anything(), expect.anything(), expect.anything(),
      'rfid',
      expect.any(Object)
    );
  });

  it('maps triggerReason RemoteStart → start_source remote', () => {
    client._handlers['TransactionEvent']({
      eventType: 'Started',
      triggerReason: 'RemoteStart',
      transactionInfo: { transactionId: 'TX-003' },
      idToken: { idToken: 'WEB-1', type: 'ISO14443' },
      evse: { id: 1 },
      meterValue: [],
      timestamp: TS,
    });
    expect(mockDb.createTransaction).toHaveBeenCalledWith(
      expect.anything(), expect.anything(), expect.anything(), expect.anything(), expect.anything(),
      'remote',
      expect.any(Object)
    );
  });

  // TX-02 : « badge puis câble » → Started(CablePluggedIn) AVEC le badge. Le jeton fait la
  // source (et donc le contrôle du badge en mode 1), pas le déclencheur.
  const startedWith = (triggerReason, idToken, transactionId = 'TX-004') =>
    client._handlers['TransactionEvent']({
      eventType: 'Started',
      triggerReason,
      transactionInfo: { transactionId },
      idToken,
      evse: { id: 1 },
      meterValue: [],
      timestamp: TS,
    });
  const createdSource = () => mockDb.createTransaction.mock.calls[0][5];
  const createdStatus = () => mockDb.createTransaction.mock.calls[0][6].status ?? 'Active';

  it('CablePluggedIn with a badge → start_source rfid, badge checked', () => {
    startedWith('CablePluggedIn', { idToken: 'TAG001', type: 'ISO14443' });
    expect(mockDb.authorizeIdTag).toHaveBeenCalledWith('TAG001', expect.anything(), 'ISO14443');
    expect(createdSource()).toBe('rfid');
  });

  it('CablePluggedIn without badge, or with a NoAuthorization token → start_source local', () => {
    startedWith('CablePluggedIn', undefined, 'TX-A');
    startedWith('CablePluggedIn', { idToken: '', type: 'NoAuthorization' }, 'TX-B');
    expect(mockDb.createTransaction.mock.calls.map((c) => c[5])).toEqual(['local', 'local']);
    expect(mockDb.authorizeIdTag).not.toHaveBeenCalled();
  });

  it('mode 1: unknown badge on CablePluggedIn (e.g. started offline) → recorded as Rejected', () => {
    mockDb.authorizeIdTag.mockReturnValue({ status: 'Invalid', reason: 'unknown_tag', tag: null });
    const result = startedWith('CablePluggedIn', { idToken: 'INCONNU001', type: 'ISO14443' });
    expect(result.idTokenInfo.status).toBe('Invalid');
    expect(createdStatus()).toBe('Rejected');
    expect(mockDb.addIdTagEvent).toHaveBeenCalledWith(
      expect.anything(), null, 'INCONNU001', 'Invalid', 'unknown_tag', 'authorize'
    );
  });

  it('mode 1: generated badge on CablePluggedIn → Blocked', () => {
    const result = startedWith('CablePluggedIn', { idToken: 'WEB-7', type: 'ISO14443' });
    expect(result.idTokenInfo.status).toBe('Blocked');
    expect(mockDb.authorizeIdTag).not.toHaveBeenCalled();
  });

  it('free mode: badge on CablePluggedIn accepted without check', () => {
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, mode: 3, site_id: 1 });
    const result = startedWith('CablePluggedIn', { idToken: 'INCONNU001', type: 'ISO14443' });
    expect(result.idTokenInfo.status).toBe('Accepted');
    expect(mockDb.authorizeIdTag).not.toHaveBeenCalled();
    expect(createdStatus()).toBe('Active');
  });

  it('startSourceFor: token first, then the trigger table', () => {
    expect(startSourceFor('EVDetected', { idToken: 'AA:BB', type: 'MacAddress' })).toBe('rfid');
    expect(startSourceFor('PowerPathClosed', null)).toBe('local');
    expect(startSourceFor('Authorized', undefined)).toBe('rfid');
    expect(startSourceFor('SomethingElse', undefined)).toBe('rfid');
  });

  it('passes transactionId as string (not Number)', () => {
    client._handlers['TransactionEvent']({
      eventType: 'Started',
      triggerReason: 'Authorized',
      transactionInfo: { transactionId: 'TX-STRING-001' },
      idToken: { idToken: 'TAG001', type: 'ISO14443' },
      evse: { id: 1 },
      meterValue: [],
      timestamp: TS,
    });
    expect(mockDb.createTransaction).toHaveBeenCalledWith(
      expect.anything(), expect.anything(), expect.anything(), expect.anything(), expect.anything(),
      expect.anything(),
      expect.objectContaining({ transactionId: 'TX-STRING-001' })
    );
  });

  it('creates transaction with evse_id and charging_state=EVConnected when absent', () => {
    client._handlers['TransactionEvent']({
      eventType: 'Started',
      triggerReason: 'Authorized',
      transactionInfo: { transactionId: 'TX-005' },
      idToken: { idToken: 'TAG001', type: 'ISO14443' },
      evse: { id: 2 },
      meterValue: [],
      timestamp: TS,
    });
    expect(mockDb.createTransaction).toHaveBeenCalledWith(
      expect.anything(), expect.anything(), expect.anything(), expect.anything(), expect.anything(),
      expect.anything(),
      expect.objectContaining({ evse_id: 2, charging_state: 'EVConnected' })
    );
  });

  it('creates transaction with charging_state from message when provided', () => {
    client._handlers['TransactionEvent']({
      eventType: 'Started',
      triggerReason: 'Authorized',
      transactionInfo: { transactionId: 'TX-006', chargingState: 'Charging' },
      idToken: { idToken: 'TAG001', type: 'ISO14443' },
      evse: { id: 2 },
      meterValue: [],
      timestamp: TS,
    });
    expect(mockDb.createTransaction).toHaveBeenCalledWith(
      expect.anything(), expect.anything(), expect.anything(), expect.anything(), expect.anything(),
      expect.anything(),
      expect.objectContaining({ evse_id: 2, charging_state: 'Charging' })
    );
  });

  it('closes orphan active transaction on same connector before creating new one', () => {
    mockDb.getTransactions.mockReturnValue([
      { transaction_id: 'TX-OLD', connector_id: 1 },
    ]);
    client._handlers['TransactionEvent']({
      eventType: 'Started',
      triggerReason: 'Authorized',
      transactionInfo: { transactionId: 'TX-NEW' },
      idToken: { idToken: 'TAG001', type: 'ISO14443' },
      evse: { id: 1 },
      meterValue: [],
      timestamp: TS,
    });
    // Pas de compteur connu : meter_stop = 0 (et non null, qui ferait perdre l'énergie)
    expect(mockDb.stopTransaction).toHaveBeenCalledWith(1, 'TX-OLD', 0, TS, 'Other', 'server');
    expect(mockDb.createTransaction).toHaveBeenCalled();
  });

  it('closes the orphan with the new session meter start when it is consistent', () => {
    mockDb.getTransactions.mockReturnValue([
      { transaction_id: 'TX-OLD', connector_id: 1, meter_start: 1000, energy: 500 },
    ]);
    client._handlers['TransactionEvent']({
      eventType: 'Started',
      triggerReason: 'Authorized',
      transactionInfo: { transactionId: 'TX-NEW' },
      idToken: { idToken: 'TAG001', type: 'ISO14443' },
      evse: { id: 1 },
      meterValue: [
        { sampledValue: [{ measurand: 'Energy.Active.Import.Register', value: '1800' }] },
      ],
      timestamp: TS,
    });
    expect(mockDb.stopTransaction).toHaveBeenCalledWith(1, 'TX-OLD', 1800, TS, 'Other', 'server');
  });

  it('closes the orphan with the last known meter when the new session meter is unusable', () => {
    mockDb.getTransactions.mockReturnValue([
      { transaction_id: 'TX-OLD', connector_id: 1, meter_start: 1000, energy: 500 },
    ]);
    client._handlers['TransactionEvent']({
      eventType: 'Started',
      triggerReason: 'Authorized',
      transactionInfo: { transactionId: 'TX-NEW' },
      idToken: { idToken: 'TAG001', type: 'ISO14443' },
      evse: { id: 1 },
      meterValue: [],
      timestamp: TS,
    });
    expect(mockDb.stopTransaction).toHaveBeenCalledWith(1, 'TX-OLD', 1500, TS, 'Other', 'server');
  });

  it('does not close the transaction of another EVSE that also uses connectorId 1', () => {
    mockDb.getTransactions.mockReturnValue([
      { transaction_id: 'TX-EVSE1', connector_id: 1, evse_id: 1 },
    ]);
    client._handlers['TransactionEvent']({
      eventType: 'Started',
      triggerReason: 'Authorized',
      transactionInfo: { transactionId: 'TX-EVSE2' },
      idToken: { idToken: 'TAG001', type: 'ISO14443' },
      evse: { id: 2, connectorId: 1 },
      meterValue: [],
      timestamp: TS,
    });
    expect(mockDb.stopTransaction).not.toHaveBeenCalled();
    expect(mockDb.createTransaction).toHaveBeenCalled();
  });

  it('is idempotent on a retransmitted Started (transactionId already known)', () => {
    mockDb.getTransactionByTransactionId.mockReturnValueOnce({
      transaction_id: 'TX-DUP',
      status: 'Active',
      connector_id: 1,
    });
    mockDb.getTransactions.mockReturnValue([{ transaction_id: 'TX-DUP', connector_id: 1 }]);
    const result = client._handlers['TransactionEvent']({
      eventType: 'Started',
      triggerReason: 'Authorized',
      transactionInfo: { transactionId: 'TX-DUP' },
      idToken: { idToken: 'TAG001', type: 'ISO14443' },
      evse: { id: 1 },
      meterValue: [],
      timestamp: TS,
    });
    expect(mockDb.stopTransaction).not.toHaveBeenCalled();
    expect(mockDb.createTransaction).not.toHaveBeenCalled();
    expect(result).toEqual({ idTokenInfo: { status: 'Accepted' } });
  });

  it('does not close active transaction on a different connector', () => {
    mockDb.getTransactions.mockReturnValue([
      { transaction_id: 'TX-OTHER', connector_id: 2 },
    ]);
    client._handlers['TransactionEvent']({
      eventType: 'Started',
      triggerReason: 'Authorized',
      transactionInfo: { transactionId: 'TX-NEW' },
      idToken: { idToken: 'TAG001', type: 'ISO14443' },
      evse: { id: 1 },
      meterValue: [],
      timestamp: TS,
    });
    expect(mockDb.stopTransaction).not.toHaveBeenCalled();
    expect(mockDb.createTransaction).toHaveBeenCalled();
  });

  it('blocks auto-tag prefix in mode 1 rfid (StartTransaction defense)', () => {
    const result = client._handlers['TransactionEvent']({
      eventType: 'Started',
      triggerReason: 'Authorized',
      transactionInfo: { transactionId: 'TX-BLOCK' },
      idToken: { idToken: 'WEB-5', type: 'ISO14443' },
      evse: { id: 1 },
      meterValue: [],
      timestamp: TS,
    });
    expect(result.idTokenInfo.status).toBe('Blocked');
    // M7 : la transaction refusée est enregistrée (Rejected) pour que ses Updated / Ended la
    // retrouvent, sans notification de démarrage ni clôture d'orpheline
    expect(mockDb.createTransaction).toHaveBeenCalledWith(
      1,
      1,
      'WEB-5',
      0,
      TS,
      'rfid',
      expect.objectContaining({ transactionId: 'TX-BLOCK', evse_id: 1, status: 'Rejected' })
    );
    expect(mockDb.stopTransaction).not.toHaveBeenCalled();
    expect(mockNotifications.emit).not.toHaveBeenCalled();
  });

  it('M7 — Started refusé retransmis : reste refusé, aucune nouvelle transaction', () => {
    mockDb.getTransactionByTransactionId.mockReturnValueOnce({
      transaction_id: 'TX-BLOCK',
      status: 'Rejected',
    });
    const result = client._handlers['TransactionEvent']({
      eventType: 'Started',
      triggerReason: 'Authorized',
      transactionInfo: { transactionId: 'TX-BLOCK' },
      idToken: { idToken: 'WEB-5', type: 'ISO14443' },
      evse: { id: 1 },
      meterValue: [],
      timestamp: TS,
    });
    expect(result.idTokenInfo.status).toBe('Blocked');
    expect(mockDb.createTransaction).not.toHaveBeenCalled();
  });

  it('H1 — retransmission détectée par (borne, transactionId)', () => {
    client._handlers['TransactionEvent']({
      eventType: 'Started',
      triggerReason: 'Authorized',
      transactionInfo: { transactionId: 'TX-SCOPE' },
      idToken: { idToken: 'TAG001', type: 'ISO14443' },
      evse: { id: 1 },
      meterValue: [],
      timestamp: TS,
    });
    expect(mockDb.getTransactionByTransactionId).toHaveBeenCalledWith(1, 'TX-SCOPE');
  });

  it('does not block auto-tag when source is remote (RemoteStart flow)', () => {
    mockDb.createTransaction.mockReturnValue({ transaction_id: 'TX-WEB' });
    const result = client._handlers['TransactionEvent']({
      eventType: 'Started',
      triggerReason: 'RemoteStart',
      transactionInfo: { transactionId: 'TX-WEB' },
      idToken: { idToken: 'WEB-5', type: 'ISO14443' },
      evse: { id: 1 },
      meterValue: [],
      timestamp: TS,
    });
    expect(result.idTokenInfo.status).toBe('Accepted');
    expect(mockDb.createTransaction).toHaveBeenCalled();
  });

  it('broadcasts transaction_start', () => {
    client._handlers['TransactionEvent']({
      eventType: 'Started',
      triggerReason: 'Authorized',
      transactionInfo: { transactionId: 'TX-BCAST' },
      idToken: { idToken: 'TAG001', type: 'ISO14443' },
      evse: { id: 1 },
      meterValue: [],
      timestamp: TS,
    });
    expect(mockBroadcast).toHaveBeenCalledWith(
      'transaction_start',
      expect.any(Object),
      expect.anything()
    );
  });

  it('calls updateEvseMeterValue when meterStart > 0', () => {
    client._handlers['TransactionEvent']({
      eventType: 'Started',
      triggerReason: 'Authorized',
      transactionInfo: { transactionId: 'TX-METER' },
      idToken: { idToken: 'TAG001', type: 'ISO14443' },
      evse: { id: 1 },
      meterValue: [{
        timestamp: TS,
        sampledValue: [{ measurand: 'Energy.Active.Import.Register', value: '5000', unitOfMeasure: { unit: 'Wh' } }],
      }],
      timestamp: TS,
    });
    expect(mockDb.updateEvseMeterValue).toHaveBeenCalledWith(1, 1, 5000);
  });

  it('passes evseId=2 to updateEvseMeterValue when meterStart > 0 on EVSE2', () => {
    client._handlers['TransactionEvent']({
      eventType: 'Started',
      triggerReason: 'Authorized',
      transactionInfo: { transactionId: 'TX-EVSE2' },
      idToken: { idToken: 'TAG001', type: 'ISO14443' },
      evse: { id: 2 },
      meterValue: [{ timestamp: TS, sampledValue: [
        { measurand: 'Energy.Active.Import.Register', value: '5000', unitOfMeasure: { unit: 'Wh' } },
      ]}],
      timestamp: TS,
    });
    expect(mockDb.updateEvseMeterValue).toHaveBeenCalledWith(1, 2, 5000);
  });

  it('does not call updateEvseMeterValue when meterStart === 0', () => {
    client._handlers['TransactionEvent']({
      eventType: 'Started',
      triggerReason: 'Authorized',
      transactionInfo: { transactionId: 'TX-NOMTR' },
      idToken: { idToken: 'TAG001', type: 'ISO14443' },
      evse: { id: 1 },
      meterValue: [],
      timestamp: TS,
    });
    expect(mockDb.updateEvseMeterValue).not.toHaveBeenCalled();
  });

  it('broadcasts status_update even when chargingState absent (fallback EVConnected→Preparing)', () => {
    client._handlers['TransactionEvent']({
      eventType: 'Started',
      triggerReason: 'Authorized',
      transactionInfo: { transactionId: 'TX-SU1' },
      idToken: { idToken: 'TAG001', type: 'ISO14443' },
      evse: { id: 1 },
      meterValue: [],
      timestamp: TS,
    });
    expect(mockBroadcast).toHaveBeenCalledWith('status_update', expect.any(Object), expect.anything());
    expect(mockDb.updateConnectorCnstatus).toHaveBeenCalledWith(1, 1, 1, 'Preparing');
  });

  it('broadcasts status_update with Charging when chargingState is Charging', () => {
    client._handlers['TransactionEvent']({
      eventType: 'Started',
      triggerReason: 'Authorized',
      transactionInfo: { transactionId: 'TX-SU2', chargingState: 'Charging' },
      idToken: { idToken: 'TAG001', type: 'ISO14443' },
      evse: { id: 1 },
      meterValue: [],
      timestamp: TS,
    });
    expect(mockBroadcast).toHaveBeenCalledWith('status_update', expect.any(Object), expect.anything());
    expect(mockDb.updateConnectorCnstatus).toHaveBeenCalledWith(1, 1, 1, 'Charging');
  });

  it('broadcasts status_update even when evseId is null (skips DB update, still broadcasts)', () => {
    client._handlers['TransactionEvent']({
      eventType: 'Started',
      triggerReason: 'Authorized',
      transactionInfo: { transactionId: 'TX-SU3' },
      idToken: { idToken: 'TAG001', type: 'ISO14443' },
      // pas d'evse
      meterValue: [],
      timestamp: TS,
    });
    expect(mockBroadcast).toHaveBeenCalledWith('status_update', expect.any(Object), expect.anything());
    expect(mockDb.updateConnectorCnstatus).not.toHaveBeenCalled();
  });
});

// ── TransactionEvent Updated ──
describe('ocpp-server-201 — TransactionEvent Updated', () => {
  let client;
  const TS = new Date().toISOString();

  beforeEach(() => {
    client = makeClient('CP001');
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, site_id: 1 });
    mockDb.getTransactionByTransactionId.mockReturnValue({
      transaction_id: 'TX-001',
      status: 'Active',
      meter_start: 0,
      connector_id: 1,
    });
    register201Handlers(client, makeLoggedHandle(client));
  });

  it("H4 — Updated tardif d'une transaction close par le serveur : relevés gardés, rien d'autre", () => {
    mockDb.getTransactionByTransactionId.mockReturnValue({
      transaction_id: 'TX-001',
      status: 'Completed',
      closed_by: 'server',
      meter_start: 1000,
      connector_id: 1,
      evse_id: 1,
    });
    const result = client._handlers['TransactionEvent']({
      eventType: 'Updated',
      triggerReason: 'MeterValuePeriodic',
      transactionInfo: { transactionId: 'TX-001', chargingState: 'Charging' },
      idToken: { idToken: 'TAG001', type: 'ISO14443' },
      meterValue: [
        { timestamp: TS, sampledValue: [{ measurand: 'Energy.Active.Import.Register', value: '3500' }] },
      ],
      timestamp: TS,
    });
    expect(result).toEqual({});
    expect(mockDb.upsertTransactionValues).toHaveBeenCalledWith(
      1,
      'TX-001',
      expect.objectContaining({ energieEntry: expect.objectContaining({ energy: 2500 }) })
    );
    expect(mockDb.updateTransactionPowerEnergy).not.toHaveBeenCalled();
    expect(mockDb.updateTransactionChargingState).not.toHaveBeenCalled();
    expect(mockDb.setTransactionIdTag).not.toHaveBeenCalled();
    expect(mockBroadcast).not.toHaveBeenCalledWith('transaction_updated', expect.anything(), expect.anything());
  });

  it("H2 — transactionId inconnu sans evse : pas de redirection vers la transaction d'un autre EVSE", () => {
    mockDb.getTransactionByTransactionId.mockReturnValue(null);
    mockDb.getActiveTransactionByConnector.mockReturnValue({
      transaction_id: 'TX-OTHER-EVSE',
      status: 'Active',
      meter_start: 0,
    });
    client._handlers['TransactionEvent']({
      eventType: 'Updated',
      triggerReason: 'MeterValuePeriodic',
      transactionInfo: { transactionId: 'TX-UNKNOWN' },
      meterValue: [
        { timestamp: TS, sampledValue: [{ measurand: 'Energy.Active.Import.Register', value: '3500' }] },
      ],
      timestamp: TS,
    });
    expect(mockDb.getActiveTransactionByConnector).not.toHaveBeenCalled();
    expect(mockDb.updateTransactionPowerEnergy).not.toHaveBeenCalled();
    expect(mockDb.upsertTransactionValues).not.toHaveBeenCalled();
  });

  it('returns empty object', () => {
    const result = client._handlers['TransactionEvent']({
      eventType: 'Updated',
      transactionInfo: { transactionId: 'TX-001' },
      meterValue: [],
      timestamp: TS,
    });
    expect(result).toEqual({});
  });

  it('calls updateTransactionChargingState when chargingState present', () => {
    client._handlers['TransactionEvent']({
      eventType: 'Updated',
      transactionInfo: { transactionId: 'TX-001', chargingState: 'SuspendedEV' },
      meterValue: [],
      timestamp: TS,
    });
    expect(mockDb.updateTransactionChargingState).toHaveBeenCalledWith(1, 'TX-001', 'SuspendedEV');
  });

  it('broadcasts transaction_updated', () => {
    client._handlers['TransactionEvent']({
      eventType: 'Updated',
      transactionInfo: { transactionId: 'TX-001' },
      meterValue: [],
      timestamp: TS,
    });
    expect(mockBroadcast).toHaveBeenCalledWith(
      'transaction_updated',
      expect.any(Object),
      expect.anything()
    );
  });

  it('processes Energy.Active.Import.Register in Wh from unitOfMeasure', () => {
    client._handlers['TransactionEvent']({
      eventType: 'Updated',
      transactionInfo: { transactionId: 'TX-001' },
      meterValue: [{
        timestamp: TS,
        sampledValue: [{
          measurand: 'Energy.Active.Import.Register',
          value: '5000',
          unitOfMeasure: { unit: 'Wh' },
        }],
      }],
      timestamp: TS,
    });
    expect(mockDb.updateTransactionPowerEnergy).toHaveBeenCalledWith(1, 'TX-001', null, 5000);
  });

  it('processes Power.Active.Import in W from unitOfMeasure', () => {
    client._handlers['TransactionEvent']({
      eventType: 'Updated',
      transactionInfo: { transactionId: 'TX-001' },
      meterValue: [{
        timestamp: TS,
        sampledValue: [{
          measurand: 'Power.Active.Import',
          value: '7400',
          unitOfMeasure: { unit: 'W' },
        }],
      }],
      timestamp: TS,
    });
    expect(mockDb.updateTransactionPowerEnergy).toHaveBeenCalledWith(1, 'TX-001', 7400, null);
  });

  it('returns early without crash when tx not found', () => {
    mockDb.getTransactionByTransactionId.mockReturnValue(null);
    expect(() => {
      client._handlers['TransactionEvent']({
        eventType: 'Updated',
        transactionInfo: { transactionId: 'TX-UNKNOWN' },
        meterValue: [],
        timestamp: TS,
      });
    }).not.toThrow();
  });

  it('broadcasts status_update with Preparing fallback for unknown chargingState', () => {
    client._handlers['TransactionEvent']({
      eventType: 'Updated',
      transactionInfo: { transactionId: 'TX-001', chargingState: 'UnknownFutureState' },
      evse: { id: 1 },
      meterValue: [],
      timestamp: TS,
    });
    expect(mockDb.updateConnectorCnstatus).toHaveBeenCalledWith(1, 1, 1, 'Preparing');
    expect(mockBroadcast).toHaveBeenCalledWith('status_update', expect.any(Object), expect.anything());
  });

  it('broadcasts meter_values when meterValue array is not empty', () => {
    const mv = [{
      timestamp: TS,
      sampledValue: [{ measurand: 'Energy.Active.Import.Register', value: '1000', unitOfMeasure: { unit: 'Wh' } }],
    }];
    client._handlers['TransactionEvent']({
      eventType: 'Updated',
      transactionInfo: { transactionId: 'TX-001' },
      evse: { id: 1 },
      meterValue: mv,
      timestamp: TS,
    });
    expect(mockBroadcast).toHaveBeenCalledWith(
      'meter_values',
      expect.objectContaining({ identity: 'CP001', connectorId: 1 }),
      expect.anything()
    );
  });

  it('does not broadcast meter_values when meterValue array is empty', () => {
    client._handlers['TransactionEvent']({
      eventType: 'Updated',
      transactionInfo: { transactionId: 'TX-001' },
      evse: { id: 1 },
      meterValue: [],
      timestamp: TS,
    });
    const meterValuesBroadcasts = mockBroadcast.mock.calls.filter(c => c[0] === 'meter_values');
    expect(meterValuesBroadcasts).toHaveLength(0);
  });

  it('passes evseId=2 to updateEvseMeterValue when energyWh present on EVSE2', () => {
    client._handlers['TransactionEvent']({
      eventType: 'Updated',
      transactionInfo: { transactionId: 'TX-001' },
      evse: { id: 2 },
      meterValue: [{ timestamp: TS, sampledValue: [
        { measurand: 'Energy.Active.Import.Register', value: '8000', unitOfMeasure: { unit: 'Wh' } },
      ]}],
      timestamp: TS,
    });
    expect(mockDb.updateEvseMeterValue).toHaveBeenCalledWith(1, 2, 8000);
  });
});

// ── TransactionEvent Updated : badge présenté en cours de transaction ──
describe('ocpp-server-201 — TransactionEvent Updated with idToken', () => {
  let client;
  let tx;
  const TS = new Date().toISOString();
  const updated = (idToken = { idToken: 'TAG001', type: 'ISO14443' }) =>
    client._handlers['TransactionEvent']({
      eventType: 'Updated',
      triggerReason: 'Authorized',
      transactionInfo: { transactionId: 'TX-001' },
      idToken,
      evse: { id: 1 },
      meterValue: [],
      timestamp: TS,
    });

  beforeEach(() => {
    client = makeClient('CP001');
    tx = { transaction_id: 'TX-001', status: 'Active', meter_start: 0, connector_id: 1, evse_id: 1, id_tag: null };
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, mode: 1, site_id: 1, cpname: 'CP', site_name: 'S' });
    mockDb.getTransactionByTransactionId.mockReturnValue(tx);
    mockDb.getConnectorsByChargepoint.mockReturnValue([]);
    mockDb.getIdTagByTag.mockReturnValue(null);
    mockDb.authorizeIdTag.mockReturnValue({ status: 'Accepted', tag: null });
    mockDb.setTransactionIdTag.mockReturnValue(1);
    register201Handlers(client, makeLoggedHandle(client));
  });

  it('authorizes the badge and attaches it to the tag-less transaction', () => {
    const result = updated();
    expect(mockDb.authorizeIdTag).toHaveBeenCalledWith('TAG001', 1, 'ISO14443');
    // Session ouverte au branchement : le badge en devient la source
    expect(mockDb.setTransactionIdTag).toHaveBeenCalledWith(1, 'TX-001', 'TAG001', 'ISO14443', 'rfid');
    expect(result).toEqual({ idTokenInfo: { status: 'Accepted' } });
  });

  it('refuses a rejected badge: idTokenInfo carries the status, nothing is attached', () => {
    mockDb.authorizeIdTag.mockReturnValue({ status: 'Blocked', reason: 'inactive_tag', tag: null });
    const result = updated();
    expect(result).toEqual({ idTokenInfo: { status: 'Blocked' } });
    expect(mockDb.setTransactionIdTag).not.toHaveBeenCalled();
    expect(mockDb.addIdTagEvent).toHaveBeenCalledWith(1, null, 'TAG001', 'Blocked', 'inactive_tag', 'authorize');
    expect(mockTrackRepeatedAuthReject).toHaveBeenCalled();
  });

  it('blocks auto-generated virtual tags presented on the reader', () => {
    const result = updated({ idToken: 'MGR-1', type: 'ISO14443' });
    expect(result).toEqual({ idTokenInfo: { status: 'Blocked' } });
    expect(mockDb.authorizeIdTag).not.toHaveBeenCalled();
  });

  it('does not re-check the badge that already owns the transaction (e.g. stop with same badge)', () => {
    tx.id_tag = 'TAG001';
    const result = updated();
    expect(mockDb.authorizeIdTag).not.toHaveBeenCalled();
    expect(mockDb.setTransactionIdTag).not.toHaveBeenCalled();
    expect(result).toEqual({ idTokenInfo: { status: 'Accepted' } });
  });

  it('answers a different badge without replacing the transaction owner', () => {
    tx.id_tag = 'OWNER';
    const result = updated({ idToken: 'OTHER', type: 'ISO14443' });
    expect(mockDb.authorizeIdTag).toHaveBeenCalled();
    expect(mockDb.setTransactionIdTag).not.toHaveBeenCalled();
    expect(result).toEqual({ idTokenInfo: { status: 'Accepted' } });
  });

  it('accepts without controlling the badge when the charge point is not in mode 1', () => {
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, mode: 3, site_id: 1 });
    const result = updated();
    expect(mockDb.authorizeIdTag).not.toHaveBeenCalled();
    expect(result).toEqual({ idTokenInfo: { status: 'Accepted' } });
  });

  it('notifies the badge owner once the badge is attached', () => {
    mockDb.getIdTagByTag.mockReturnValue({ user_id: 7 });
    updated();
    expect(mockNotifications.emit).toHaveBeenCalledWith(
      'transaction_started',
      expect.objectContaining({ transaction_id: 'TX-001' }),
      { userId: 7 }
    );
  });

  it('returns {} (no idTokenInfo) when the event carries no idToken', () => {
    const result = client._handlers['TransactionEvent']({
      eventType: 'Updated',
      transactionInfo: { transactionId: 'TX-001' },
      meterValue: [],
      timestamp: TS,
    });
    expect(result).toEqual({});
  });
});

// ── TransactionEvent Ended ──
describe('ocpp-server-201 — TransactionEvent Ended', () => {
  let client;
  const TS = new Date().toISOString();
  const HOUR_AGO = new Date(Date.now() - 3600000).toISOString();
  // Ligne de transaction (recherche par borne + transactionId) ; `over` complète / remplace
  const txRow = (id, over = {}) => ({
    id: 7,
    transaction_id: id,
    chargepoint_id: 1,
    connector_id: 1,
    evse_id: null,
    id_tag: null,
    status: 'Active',
    meter_start: 0,
    energy: null,
    start_time: HOUR_AGO,
    ...over,
  });
  let rowOverrides;
  const ended = (txId, over = {}) =>
    client._handlers['TransactionEvent']({
      eventType: 'Ended',
      triggerReason: 'Local',
      transactionInfo: { transactionId: txId },
      meterValue: [],
      timestamp: TS,
      ...over,
    });

  beforeEach(() => {
    client = makeClient('CP001');
    rowOverrides = {};
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, site_id: 1 });
    // Par défaut : la transaction existe et est active sur cette borne
    mockDb.getTransactionByTransactionId.mockImplementation((cpId, id) => txRow(id, rowOverrides));
    // db.stopTransaction → { tx: ligne close, closed: true }
    mockDb.stopTransaction.mockImplementation((cpId, id, meterStop, stopTime) => ({
      tx: txRow(id, { ...rowOverrides, status: 'Completed', meter_stop: meterStop, stop_time: stopTime }),
      closed: true,
    }));
    mockDb.getChargepointById.mockReturnValue({ id: 1, site_id: 1, cpname: 'CP', site_name: 'S' });
    mockDb.getConnectorsByChargepoint.mockReturnValue([]);
    register201Handlers(client, makeLoggedHandle(client));
  });

  afterEach(() => {
    mockDb.getTransactionByTransactionId.mockReset();
    mockDb.stopTransaction.mockReset();
  });

  it('calls stopTransaction scoped to the charging station', () => {
    ended('TX-001');
    expect(mockDb.getTransactionByTransactionId).toHaveBeenCalledWith(1, 'TX-001');
    expect(mockDb.stopTransaction).toHaveBeenCalledWith(1, 'TX-001', null, TS, 'Local');
  });

  it('reads the stop reason from transactionInfo.stoppedReason', () => {
    ended('TX-002', {
      triggerReason: 'EVDeparted',
      transactionInfo: { transactionId: 'TX-002', stoppedReason: 'EVDisconnected' },
    });
    expect(mockDb.stopTransaction).toHaveBeenCalledWith(1, 'TX-002', null, TS, 'EVDisconnected');
  });

  it('stoppedReason takes precedence over triggerReason', () => {
    ended('TX-PREC', {
      triggerReason: 'StopAuthorized',
      transactionInfo: { transactionId: 'TX-PREC', stoppedReason: 'PowerLoss' },
    });
    expect(mockDb.stopTransaction).toHaveBeenCalledWith(1, 'TX-PREC', null, TS, 'PowerLoss');
  });

  it.each([
    ['StopAuthorized', 'Local'],
    ['RemoteStop', 'Remote'],
    ['EVDeparted', 'EVDisconnected'],
    ['EVCommunicationLost', 'Other'],
  ])(
    'falls back on triggerReason %s → stop_reason %s when stoppedReason is absent',
    (trigger, expected) => {
      ended('TX-FB', { triggerReason: trigger });
      expect(mockDb.stopTransaction).toHaveBeenCalledWith(1, 'TX-FB', null, TS, expected);
    }
  );

  it('never stores a triggerReason as stop reason (unknown value → Local)', () => {
    ended('TX-UNK', { triggerReason: 'MeterValuePeriodic' });
    expect(mockDb.stopTransaction).toHaveBeenCalledWith(1, 'TX-UNK', null, TS, 'Local');
  });

  it('maps triggerReason Deauthorized → stop_reason DeAuthorized', () => {
    ended('TX-003', { triggerReason: 'Deauthorized' });
    expect(mockDb.stopTransaction).toHaveBeenCalledWith(1, 'TX-003', null, TS, 'DeAuthorized');
  });

  it('maps stoppedReason ImmediateReset → stop_reason HardReset (UI vocabulary)', () => {
    ended('TX-RESET', {
      triggerReason: 'ResetCommand',
      transactionInfo: { transactionId: 'TX-RESET', stoppedReason: 'ImmediateReset' },
    });
    expect(mockDb.stopTransaction).toHaveBeenCalledWith(1, 'TX-RESET', null, TS, 'HardReset');
  });

  it('uses the Transaction.End sample, not the Transaction.Begin one, as meterStop', () => {
    ended('TX-METER', {
      triggerReason: 'StopAuthorized',
      meterValue: [
        { sampledValue: [{ measurand: 'Energy.Active.Import.Register', value: '1000', context: 'Transaction.Begin' }] },
        { sampledValue: [{ measurand: 'Energy.Active.Import.Register', value: '1000', context: 'Transaction.Begin' }] },
        { sampledValue: [{ measurand: 'Energy.Active.Import.Register', value: '5500', context: 'Transaction.End' }] },
      ],
    });
    expect(mockDb.stopTransaction).toHaveBeenCalledWith(1, 'TX-METER', 5500, TS, 'Local');
  });

  it('uses the last energy sample as meterStop when no context is given', () => {
    ended('TX-METER2', {
      triggerReason: 'StopAuthorized',
      meterValue: [
        { sampledValue: [{ measurand: 'Energy.Active.Import.Register', value: '1000' }] },
        { sampledValue: [{ measurand: 'Energy.Active.Import.Register', value: '4200' }] },
      ],
    });
    expect(mockDb.stopTransaction).toHaveBeenCalledWith(1, 'TX-METER2', 4200, TS, 'Local');
  });

  it('extracts meterStop from meterValue Energy.Active.Import.Register', () => {
    ended('TX-ENERGY', {
      meterValue: [
        {
          timestamp: TS,
          sampledValue: [
            { measurand: 'Energy.Active.Import.Register', value: '12500', unitOfMeasure: { unit: 'Wh' } },
          ],
        },
      ],
    });
    expect(mockDb.stopTransaction).toHaveBeenCalledWith(1, 'TX-ENERGY', 12500, TS, 'Local');
  });

  describe('unknown transactionId fallback', () => {
    const active = (id, evse) => ({
      transaction_id: id,
      evse_id: evse,
      connector_id: 1,
      start_time: TS,
      status: 'Active',
    });

    beforeEach(() => {
      mockDb.getTransactionByTransactionId.mockImplementation((cpId, id) =>
        id === 'TX-UNKNOWN' ? null : txRow(id, { evse_id: 1 })
      );
    });

    it('H2 — sans evse (facultatif après le 1er événement) : aucun repli, même avec une seule transaction active', () => {
      mockDb.getTransactions.mockReturnValue([active('TX-EVSE1', 1)]);
      ended('TX-UNKNOWN', { triggerReason: 'Deauthorized' });
      expect(mockDb.stopTransaction).not.toHaveBeenCalled();
      expect(mockNotifications.emit).not.toHaveBeenCalled();
    });

    it('does not close the transaction of another EVSE', () => {
      mockDb.getTransactions.mockReturnValue([active('TX-EVSE1', 1)]);
      ended('TX-UNKNOWN', { triggerReason: 'Deauthorized', evse: { id: 2 } });
      expect(mockDb.stopTransaction).not.toHaveBeenCalled();
    });

    it('closes the only active transaction when it is compatible (EVSE matches)', () => {
      mockDb.getTransactions.mockReturnValue([active('TX-ONLY', 1)]);
      ended('TX-UNKNOWN', { triggerReason: 'StopAuthorized', evse: { id: 1 } });
      expect(mockDb.stopTransaction).toHaveBeenCalledWith(1, 'TX-ONLY', null, TS, 'Local');
    });

    it('does not guess when several transactions are active on the same EVSE', () => {
      mockDb.getTransactions.mockReturnValue([active('TX-A', 1), active('TX-B', 1)]);
      ended('TX-UNKNOWN', { evse: { id: 1 } });
      expect(mockDb.stopTransaction).not.toHaveBeenCalled();
    });
  });

  it('M7 — Ended d\'une transaction refusée au Started : compteur gardé, ni clôture facturée ni notification', () => {
    rowOverrides = { status: 'Rejected' };
    ended('TX-REJ', {
      triggerReason: 'Deauthorized',
      meterValue: [{ sampledValue: [{ measurand: 'Energy.Active.Import.Register', value: '120' }] }],
    });
    expect(mockDb.stopRejectedTransaction).toHaveBeenCalledWith(1, 'TX-REJ', 120, TS, 'DeAuthorized');
    expect(mockDb.stopTransaction).not.toHaveBeenCalled();
    expect(mockNotifications.emit).not.toHaveBeenCalled();
  });

  it("H4 — l'Ended réel corrige une transaction close par le serveur, sans notification", () => {
    rowOverrides = { status: 'Completed', closed_by: 'server', meter_stop: 3000, evse_id: 2 };
    mockDb.correctServerClosedTransaction.mockReturnValue({
      transaction_id: 'TX-SRV',
      evse_id: 2,
      meter_stop: 4500,
      stop_reason: 'EVDisconnected',
    });
    ended('TX-SRV', {
      triggerReason: 'EVDeparted',
      meterValue: [{ sampledValue: [{ measurand: 'Energy.Active.Import.Register', value: '4500' }] }],
    });
    expect(mockDb.correctServerClosedTransaction).toHaveBeenCalledWith(
      1,
      'TX-SRV',
      4500,
      TS,
      'EVDisconnected'
    );
    expect(mockDb.stopTransaction).not.toHaveBeenCalled();
    expect(mockDb.updateEvseMeterValue).toHaveBeenCalledWith(1, 2, 4500);
    expect(mockBroadcast).toHaveBeenCalledWith(
      'transaction_stop',
      expect.objectContaining({ transactionId: 'TX-SRV', meterStop: 4500 }),
      1
    );
    expect(mockNotifications.emit).not.toHaveBeenCalled();
  });

  it('M2 — Ended retransmis (transaction déjà close par la borne) : aucune notification', () => {
    rowOverrides = { status: 'Completed', closed_by: 'station', meter_stop: 1000 };
    ended('TX-DUP');
    expect(mockDb.stopTransaction).not.toHaveBeenCalled();
    expect(mockDb.correctServerClosedTransaction).not.toHaveBeenCalled();
    expect(mockNotifications.emit).not.toHaveBeenCalled();
    expect(mockBroadcast).not.toHaveBeenCalledWith('transaction_stop', expect.any(Object), expect.anything());
  });

  it('broadcasts transaction_stop when transaction exists', () => {
    ended('TX-004');
    expect(mockBroadcast).toHaveBeenCalledWith('transaction_stop', expect.any(Object), expect.anything());
  });

  it('does not broadcast transaction_stop when transaction not found', () => {
    mockDb.getTransactionByTransactionId.mockReturnValue(null);
    mockDb.getTransactions.mockReturnValue([]);
    ended('TX-INVALID', { triggerReason: 'Deauthorized' });
    expect(mockBroadcast).not.toHaveBeenCalledWith('transaction_stop', expect.any(Object), expect.anything());
  });

  it('emits site and user notifications when transaction found with valid tag', () => {
    rowOverrides = { id_tag: 'TAG001' };
    mockDb.getIdTagByTag.mockReturnValue({ user_id: 99 });
    ended('TX-005', {
      meterValue: [{ sampledValue: [{ measurand: 'Energy.Active.Import.Register', value: '5000' }] }],
    });
    expect(mockNotifications.emit).toHaveBeenCalledWith(
      'site_transaction_stopped',
      expect.objectContaining({ energy_kwh: '5.00' }),
      expect.any(Object)
    );
    expect(mockNotifications.emit).toHaveBeenCalledWith(
      'transaction_stopped',
      expect.objectContaining({ transaction_id: 'TX-005' }),
      expect.objectContaining({ userId: 99 })
    );
  });

  it('calls fulfillReservationByEvseAndIdTag when transaction has evse_id', () => {
    rowOverrides = { evse_id: 2, id_tag: 'TAG001' };
    mockDb.fulfillReservationByEvseAndIdTag.mockReturnValue(1);
    ended('TX-006');
    expect(mockDb.fulfillReservationByEvseAndIdTag).toHaveBeenCalledWith(1, 2, 'TAG001');
    expect(mockDb.fulfillReservationByConnectorAndIdTag).not.toHaveBeenCalled();
    expect(mockBroadcast).toHaveBeenCalledWith('reservation_updated', { chargepoint_id: 1 }, expect.anything());
  });

  it('falls back to fulfillReservationByConnectorAndIdTag when transaction has no evse_id', () => {
    rowOverrides = { evse_id: null, id_tag: 'TAG001' };
    mockDb.fulfillReservationByConnectorAndIdTag.mockReturnValue(1);
    ended('TX-006b');
    expect(mockDb.fulfillReservationByConnectorAndIdTag).toHaveBeenCalledWith(1, 1, 'TAG001');
    expect(mockDb.fulfillReservationByEvseAndIdTag).not.toHaveBeenCalled();
    expect(mockBroadcast).toHaveBeenCalledWith('reservation_updated', { chargepoint_id: 1 }, expect.anything());
  });

  it('does not broadcast reservation_updated when no InUse reservation matched', () => {
    rowOverrides = { id_tag: 'TAG001' };
    mockDb.fulfillReservationByConnectorAndIdTag.mockReturnValue(0);
    ended('TX-007');
    expect(mockBroadcast.mock.calls.filter((c) => c[0] === 'reservation_updated')).toHaveLength(0);
  });

  it('passes stoppedTx.evse_id to updateEvseMeterValue when meterStop present', () => {
    rowOverrides = { evse_id: 2, id_tag: 'TAG001' };
    ended('TX-EVSE2STOP', {
      meterValue: [
        {
          timestamp: TS,
          sampledValue: [
            { measurand: 'Energy.Active.Import.Register', value: '9000', unitOfMeasure: { unit: 'Wh' } },
          ],
        },
      ],
    });
    expect(mockDb.updateEvseMeterValue).toHaveBeenCalledWith(1, 2, 9000);
  });
});

// ── MeterValues (hors-transaction) ──
describe('ocpp-server-201 — MeterValues', () => {
  let client;
  const TS = new Date().toISOString();

  beforeEach(() => {
    client = makeClient('CP001');
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, site_id: 1 });
    register201Handlers(client, makeLoggedHandle(client));
  });

  it('returns empty object', () => {
    const result = client._handlers['MeterValues']({ evseId: 1, meterValue: [] });
    expect(result).toEqual({});
  });

  it('calls updateEvseMeterValue when evseId > 0 and energyWh present', () => {
    client._handlers['MeterValues']({
      evseId: 1,
      meterValue: [{
        timestamp: TS,
        sampledValue: [{
          measurand: 'Energy.Active.Import.Register',
          value: '3000',
          unitOfMeasure: { unit: 'Wh' },
        }],
      }],
    });
    expect(mockDb.updateEvseMeterValue).toHaveBeenCalledWith(1, 1, 3000);
  });

  it('converts kWh to Wh', () => {
    client._handlers['MeterValues']({
      evseId: 1,
      meterValue: [{
        timestamp: TS,
        sampledValue: [{
          measurand: 'Energy.Active.Import.Register',
          value: '3.5',
          unitOfMeasure: { unit: 'kWh' },
        }],
      }],
    });
    expect(mockDb.updateEvseMeterValue).toHaveBeenCalledWith(1, 1, 3500);
  });

  it('updates chargepoint meter when evseId=0', () => {
    client._handlers['MeterValues']({
      evseId: 0,
      meterValue: [{
        timestamp: TS,
        sampledValue: [{
          measurand: 'Energy.Active.Import.Register',
          value: '7500',
          unitOfMeasure: { unit: 'Wh' },
        }],
      }],
    });
    expect(mockDb.updateChargepointMeterValue).toHaveBeenCalledWith(1, 7500);
  });

  it('passes evseId=2 to updateEvseMeterValue for EVSE2', () => {
    client._handlers['MeterValues']({
      evseId: 2,
      meterValue: [{ timestamp: TS, sampledValue: [
        { measurand: 'Energy.Active.Import.Register', value: '4000', unitOfMeasure: { unit: 'Wh' } },
      ]}],
    });
    expect(mockDb.updateEvseMeterValue).toHaveBeenCalledWith(1, 2, 4000);
  });

  it('broadcasts meter_values for each meterValue entry', () => {
    client._handlers['MeterValues']({
      evseId: 1,
      meterValue: [{
        timestamp: TS,
        sampledValue: [{
          measurand: 'Power.Active.Import',
          value: '11000',
          unitOfMeasure: { unit: 'W' },
        }],
      }],
    });
    expect(mockBroadcast).toHaveBeenCalledWith(
      'meter_values',
      expect.any(Object),
      expect.anything()
    );
  });
});

// ── NotifyReport ──
describe('ocpp-server-201 — NotifyReport', () => {
  let client;

  beforeEach(() => {
    client = makeClient('CP001');
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, site_id: 1 });
    register201Handlers(client, makeLoggedHandle(client));
  });

  it('returns empty object', () => {
    const result = client._handlers['NotifyReport']({ seqNo: 0, tbc: false, reportData: [] });
    expect(result).toEqual({});
  });

  it('calls upsertReportedChargepointVariable for each report entry', () => {
    client._handlers['NotifyReport']({
      seqNo: 0,
      tbc: true,
      reportData: [
        {
          component: { name: 'OCPPCommCtrlr' },
          variable: { name: 'HeartbeatInterval' },
          variableAttribute: [{ type: 'Actual', value: '300' }],
        },
      ],
    });
    expect(mockDb.upsertReportedChargepointVariable).toHaveBeenCalledWith(
      1, 'OCPPCommCtrlr', 'HeartbeatInterval', 'Actual', '300', 0, '', 0, 0
    );
  });

  it('passes readonly=1 when mutability is ReadOnly', () => {
    client._handlers['NotifyReport']({
      seqNo: 0,
      tbc: false,
      reportData: [
        {
          component: { name: 'SecurityCtrlr' },
          variable: { name: 'CertificateEntries' },
          variableAttribute: [{ type: 'Actual', value: '5', mutability: 'ReadOnly' }],
        },
      ],
    });
    expect(mockDb.upsertReportedChargepointVariable).toHaveBeenCalledWith(
      1, 'SecurityCtrlr', 'CertificateEntries', 'Actual', '5', 1, '', 0, 0
    );
  });

  it('passes readonly=0 when mutability is ReadWrite', () => {
    client._handlers['NotifyReport']({
      seqNo: 0,
      tbc: false,
      reportData: [
        {
          component: { name: 'OCPPCommCtrlr' },
          variable: { name: 'HeartbeatInterval' },
          variableAttribute: [{ type: 'Actual', value: '60', mutability: 'ReadWrite' }],
        },
      ],
    });
    expect(mockDb.upsertReportedChargepointVariable).toHaveBeenCalledWith(
      1, 'OCPPCommCtrlr', 'HeartbeatInterval', 'Actual', '60', 0, '', 0, 0
    );
  });

  it('passes variable.instance to upsertReportedChargepointVariable', () => {
    client._handlers['NotifyReport']({
      seqNo: 0,
      tbc: false,
      reportData: [
        {
          component: { name: 'DeviceDataCtrlr' },
          variable: { name: 'BytesPerMessage', instance: 'GetReport' },
          variableAttribute: [{ type: 'Actual', value: '1024' }],
        },
      ],
    });
    expect(mockDb.upsertReportedChargepointVariable).toHaveBeenCalledWith(
      1, 'DeviceDataCtrlr', 'BytesPerMessage', 'Actual', '1024', 0, 'GetReport', 0, 0
    );
  });

  it('passes component.evse.id to upsertReportedChargepointVariable', () => {
    client._handlers['NotifyReport']({
      seqNo: 0,
      tbc: false,
      reportData: [
        {
          component: { name: 'Connector', evse: { id: 1 } },
          variable: { name: 'AvailabilityState' },
          variableAttribute: [{ type: 'Actual', value: 'Available' }],
        },
      ],
    });
    expect(mockDb.upsertReportedChargepointVariable).toHaveBeenCalledWith(
      1, 'Connector', 'AvailabilityState', 'Actual', 'Available', 0, '', 1, 0
    );
  });

  it('passes component.evse.connectorId to upsertReportedChargepointVariable', () => {
    client._handlers['NotifyReport']({
      seqNo: 0,
      tbc: false,
      reportData: [
        {
          component: { name: 'Connector', evse: { id: 1, connectorId: 2 } },
          variable: { name: 'AvailabilityState' },
          variableAttribute: [{ type: 'Actual', value: 'Available' }],
        },
      ],
    });
    expect(mockDb.upsertReportedChargepointVariable).toHaveBeenCalledWith(
      1, 'Connector', 'AvailabilityState', 'Actual', 'Available', 0, '', 1, 2
    );
  });

  it('calls upsertReportedChargepointVariable for multiple attributes on one variable', () => {
    client._handlers['NotifyReport']({
      seqNo: 0,
      tbc: false,
      reportData: [
        {
          component: { name: 'ChargingStation' },
          variable: { name: 'SupplyPhases' },
          variableAttribute: [
            { type: 'Actual', value: '3' },
            { type: 'Target', value: '3' },
          ],
        },
      ],
    });
    expect(mockDb.upsertReportedChargepointVariable).toHaveBeenCalledTimes(2);
  });

  it('does NOT broadcast config_refreshed when tbc=true (more batches coming)', () => {
    client._handlers['NotifyReport']({ seqNo: 0, tbc: true, reportData: [] });
    const configBroadcasts = mockBroadcast.mock.calls.filter((c) => c[0] === 'config_refreshed');
    expect(configBroadcasts).toHaveLength(0);
  });

  it('broadcasts config_refreshed when tbc=false (last batch)', () => {
    client._handlers['NotifyReport']({ seqNo: 1, tbc: false, reportData: [] });
    expect(mockBroadcast).toHaveBeenCalledWith(
      'config_refreshed',
      expect.objectContaining({ identity: 'CP001' }),
      expect.anything()
    );
  });

  it('calls updateChargepointFeatures201 when tbc=false (last batch)', () => {
    client._handlers['NotifyReport']({ seqNo: 0, tbc: false, reportData: [] });
    expect(mockDb.updateChargepointFeatures201).toHaveBeenCalledWith(1);
  });

  it('does NOT call updateChargepointFeatures201 when tbc=true (more batches coming)', () => {
    client._handlers['NotifyReport']({ seqNo: 0, tbc: true, reportData: [] });
    expect(mockDb.updateChargepointFeatures201).not.toHaveBeenCalled();
  });

  it('skips entries with missing component or variable name', () => {
    client._handlers['NotifyReport']({
      seqNo: 0,
      tbc: false,
      reportData: [
        { component: null, variable: { name: 'X' }, variableAttribute: [{ type: 'Actual', value: '1' }] },
        { component: { name: 'C' }, variable: null, variableAttribute: [{ type: 'Actual', value: '1' }] },
      ],
    });
    expect(mockDb.upsertReportedChargepointVariable).not.toHaveBeenCalled();
  });
});

// ── ReservationStatusUpdate ──
describe('ocpp-server-201 — ReservationStatusUpdate', () => {
  let client;

  beforeEach(() => {
    client = makeClient('CP001');
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, site_id: 1 });
    mockDb.getReservationByOcppId.mockReturnValue({ id: 10, status: 'Active' });
    register201Handlers(client, makeLoggedHandle(client));
  });

  it('returns empty object', () => {
    const result = client._handlers['ReservationStatusUpdate']({
      reservationId: 5,
      reservationUpdateStatus: 'Expired',
    });
    expect(result).toEqual({});
  });

  it('maps Expired → updates reservation status to Expired', () => {
    client._handlers['ReservationStatusUpdate']({
      reservationId: 5,
      reservationUpdateStatus: 'Expired',
    });
    expect(mockDb.updateReservationStatus).toHaveBeenCalledWith(10, 'Expired');
  });

  it('maps Removed → updates reservation status to Expired', () => {
    client._handlers['ReservationStatusUpdate']({
      reservationId: 5,
      reservationUpdateStatus: 'Removed',
    });
    expect(mockDb.updateReservationStatus).toHaveBeenCalledWith(10, 'Expired');
  });

  it('maps Failed → updates reservation status to Expired', () => {
    client._handlers['ReservationStatusUpdate']({
      reservationId: 5,
      reservationUpdateStatus: 'Failed',
    });
    expect(mockDb.updateReservationStatus).toHaveBeenCalledWith(10, 'Expired');
  });

  it('broadcasts reservation_updated', () => {
    client._handlers['ReservationStatusUpdate']({
      reservationId: 5,
      reservationUpdateStatus: 'Expired',
    });
    expect(mockBroadcast).toHaveBeenCalledWith(
      'reservation_updated',
      { chargepoint_id: 1 },
      expect.anything()
    );
  });

  it('does nothing when reservation not found', () => {
    mockDb.getReservationByOcppId.mockReturnValue(null);
    expect(() => {
      client._handlers['ReservationStatusUpdate']({
        reservationId: 99,
        reservationUpdateStatus: 'Expired',
      });
    }).not.toThrow();
    expect(mockDb.updateReservationStatus).not.toHaveBeenCalled();
  });
});

// ── BootNotification — séquence d'init async (setImmediate) ──
describe('ocpp-server-201 — BootNotification init sequence', () => {
  let client;

  beforeEach(() => {
    client = makeClient('CP001');
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, initialized: false, site_id: 1 });
    mockConnectedClients.set('CP001', client);
    register201Handlers(client, makeLoggedHandle(client));
  });

  async function flushThroughInit() {
    await new Promise((resolve) => setImmediate(resolve));
    const gbCall = client.call.mock.calls.find(([m]) => m === 'GetBaseReport');
    if (gbCall) {
      client._handlers['NotifyReport']({
        requestId: gbCall[1].requestId,
        seqNo: 0,
        tbc: false,
        reportData: [],
      });
    }
    await new Promise((resolve) => setImmediate(resolve));
  }

  it('envoie ClearCache', async () => {
    client._handlers['BootNotification']({ chargingStation: { vendorName: 'X' } });
    await new Promise((resolve) => setImmediate(resolve));
    expect(client.call).toHaveBeenCalledWith('ClearCache', {});
  });

  it('envoie ClearChargingProfile quand aucun profil en DB', async () => {
    mockDb.getChargingProfiles.mockReturnValue([]);
    client._handlers['BootNotification']({ chargingStation: { vendorName: 'X' } });
    await new Promise((resolve) => setImmediate(resolve));
    expect(client.call).toHaveBeenCalledWith('ClearChargingProfile', {});
  });

  it('renvoie les profils gérés quand il y en a (borne neuve ou réinitialisée)', async () => {
    mockDb.getChargingProfiles.mockReturnValue([{ id: 1, profile_id: 10, connector_id: 0, stack_level: 0, profile_purpose: 'ChargePointMaxProfile', profile_kind: 'Absolute', schedule_json: JSON.stringify({ chargingRateUnit: 'W', chargingSchedulePeriod: [{ startPeriod: 0, limit: 4000 }] }) }]);
    client.call.mockImplementation(async (method) =>
      method === 'SetChargingProfile' ? { status: 'Accepted' } : {}
    );
    client._handlers['BootNotification']({ chargingStation: { vendorName: 'X' } });
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
    expect(client.call).toHaveBeenCalledWith('ClearChargingProfile', {});
    expect(client.call).toHaveBeenCalledWith('SetChargingProfile', {
      evseId: 0,
      chargingProfile: expect.objectContaining({
        id: 10,
        chargingProfilePurpose: 'ChargingStationMaxProfile',
      }),
    });
    expect(mockDb.updateChargingProfileStatus).toHaveBeenCalledWith(1, 'Accepted');
  });

  it('envoie GetBaseReport', async () => {
    client._handlers['BootNotification']({ chargingStation: { vendorName: 'X' } });
    await new Promise((resolve) => setImmediate(resolve));
    expect(client.call).toHaveBeenCalledWith('GetBaseReport', expect.objectContaining({ reportBase: 'FullInventory' }));
  });

  it('envoie SetVariables pour chaque variable initiale activée', async () => {
    mockDb.getEnabledInitialChargepointVariables.mockReturnValue([
      { component: 'OCPPCommCtrlr', variable: 'HeartbeatInterval', attribute: 'Actual', value: '60' },
    ]);
    client.call.mockResolvedValue({ setVariableResult: [{ attributeStatus: 'Accepted' }] });
    client._handlers['BootNotification']({ chargingStation: { vendorName: 'X' } });
    await flushThroughInit();
    expect(client.call).toHaveBeenCalledWith('SetVariables', {
      setVariableData: [{
        component: { name: 'OCPPCommCtrlr' },
        variable: { name: 'HeartbeatInterval' },
        attributeType: 'Actual',
        attributeValue: '60',
      }],
    });
  });

  it("n'écrase pas une variable verrouillée (override) par la valeur globale, mais la ré-applique à l'étape 5/5", async () => {
    const locked = { component: 'OCPPCommCtrlr', variable: 'HeartbeatInterval', attribute: 'Actual', value: '60' };
    mockDb.getEnabledInitialChargepointVariables.mockReturnValue([
      locked,
      { component: 'TxCtrlr', variable: 'EVConnectionTimeOut', attribute: 'Actual', value: '30' },
    ]);
    mockDb.getChargepointVariableByKey.mockImplementation((_cp, component, variable) =>
      component === 'OCPPCommCtrlr' && variable === 'HeartbeatInterval' ? { is_override: 1 } : undefined
    );
    mockDb.getChargepointOverrideVariables.mockReturnValue([{ ...locked, value: '120' }]);
    client.call.mockResolvedValue({ setVariableResult: [{ attributeStatus: 'Accepted' }] });
    client._handlers['BootNotification']({ chargingStation: { vendorName: 'X' } });
    await flushThroughInit();

    const sets = client.call.mock.calls.filter(([m]) => m === 'SetVariables');
    const values = sets.map(([, p]) => `${p.setVariableData[0].variable.name}=${p.setVariableData[0].attributeValue}`);
    // valeur globale (60) jamais envoyée pour la variable verrouillée ; seule la valeur locale (120) l'est
    expect(values).toEqual(['EVConnectionTimeOut=30', 'HeartbeatInterval=120']);
    mockDb.getChargepointVariableByKey.mockReset();
    mockDb.getChargepointOverrideVariables.mockReturnValue([]);
  });

  describe('CONF-21 — comparaison au relevé de la borne', () => {
    const locked = { component: 'AuthCtrlr', variable: 'AuthorizeRemoteStart', attribute: 'Actual', value: 'true', instance: '', evse_id: 0, connector_id: 0 };
    const reportOf = (value) => [{
      component: { name: 'AuthCtrlr' },
      variable: { name: 'AuthorizeRemoteStart' },
      variableAttribute: [{ type: 'Actual', value, mutability: 'ReadWrite' }],
    }];

    async function runInit(reportData) {
      client._handlers['BootNotification']({ chargingStation: { vendorName: 'X' } });
      await new Promise((resolve) => setImmediate(resolve));
      const gbCall = client.call.mock.calls.find(([m]) => m === 'GetBaseReport');
      if (gbCall && reportData) {
        client._handlers['NotifyReport']({ requestId: gbCall[1].requestId, seqNo: 0, tbc: false, reportData });
      }
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
      return client.call.mock.calls
        .filter(([m]) => m === 'SetVariables')
        .map(([, p]) => `${p.setVariableData[0].variable.name}=${p.setVariableData[0].attributeValue}`);
    }

    beforeEach(() => {
      mockDb.getEnabledInitialChargepointVariables.mockReturnValue([]);
      mockDb.getChargepointOverrideVariables.mockReturnValue([locked]);
      client.call.mockImplementation(async (method) =>
        method === 'GetBaseReport' ? { status: 'Accepted' } : { setVariableResult: [{ attributeStatus: 'Accepted' }] }
      );
    });

    afterEach(() => {
      mockDb.getChargepointOverrideVariables.mockReturnValue([]);
      mockDb.getChargepointVariableByKey.mockReset();
      client.call.mockReset();
      client.call.mockResolvedValue({});
    });

    it('étape 5 : la borne a déjà la valeur verrouillée → rien envoyé', async () => {
      expect(await runInit(reportOf('true'))).toEqual([]);
    });

    it('étape 5 : la borne a une autre valeur → valeur verrouillée renvoyée', async () => {
      expect(await runInit(reportOf('false'))).toEqual(['AuthorizeRemoteStart=true']);
    });

    it('le relevé passe par upsertReportedChargepointVariable (verrou préservé en base)', async () => {
      await runInit(reportOf('false'));
      expect(mockDb.upsertReportedChargepointVariable).toHaveBeenCalledWith(
        1, 'AuthCtrlr', 'AuthorizeRemoteStart', 'Actual', 'false', 0, '', 0, 0
      );
      expect(mockDb.upsertChargepointVariable).not.toHaveBeenCalledWith(
        1, 'AuthCtrlr', 'AuthorizeRemoteStart', 'Actual', 'false', 0, '', 0, 0
      );
    });

    const txReport = (variable, value) => ({
      component: { name: 'TxCtrlr' },
      variable: { name: variable },
      variableAttribute: [{ type: 'Actual', value, mutability: 'ReadWrite' }],
    });
    const globals = [
      { component: 'TxCtrlr', variable: 'EVConnectionTimeOut', attribute: 'Actual', value: '30' },
      { component: 'TxCtrlr', variable: 'StopTxOnInvalidId', attribute: 'Actual', value: 'true' },
    ];

    it('étape 4 : la borne a déjà la valeur globale (relevé) → pas de SetVariables', async () => {
      mockDb.getChargepointOverrideVariables.mockReturnValue([]);
      mockDb.getEnabledInitialChargepointVariables.mockReturnValue(globals);
      expect(
        await runInit([txReport('EVConnectionTimeOut', '30'), txReport('StopTxOnInvalidId', 'false')])
      ).toEqual(['StopTxOnInvalidId=true']);
    });

    it('étape 4 : relevé échoué, base périmée à la bonne valeur → variable envoyée quand même', async () => {
      mockDb.getChargepointOverrideVariables.mockReturnValue([]);
      mockDb.getEnabledInitialChargepointVariables.mockReturnValue(globals);
      // La base a la valeur cible (ancien matériel), la borne n'a rien relevé
      mockDb.getChargepointVariableByKey.mockReturnValue({ value: '30', is_override: 0 });
      expect(await runInit([])).toEqual(['EVConnectionTimeOut=30', 'StopTxOnInvalidId=true']);
    });
  });

  it('M6 — envoie l’instance de la variable et l’enregistre avec elle', async () => {
    mockDb.getEnabledInitialChargepointVariables.mockReturnValue([
      {
        component: 'OCPPCommCtrlr',
        variable: 'MessageTimeout',
        attribute: 'Actual',
        instance: 'Default',
        value: '30',
      },
    ]);
    client.call.mockResolvedValue({ setVariableResult: [{ attributeStatus: 'Accepted' }] });
    client._handlers['BootNotification']({ chargingStation: { vendorName: 'X' } });
    await flushThroughInit();
    expect(client.call).toHaveBeenCalledWith('SetVariables', {
      setVariableData: [
        {
          component: { name: 'OCPPCommCtrlr' },
          variable: { name: 'MessageTimeout', instance: 'Default' },
          attributeType: 'Actual',
          attributeValue: '30',
        },
      ],
    });
    expect(mockDb.getChargepointVariableByKey).toHaveBeenCalledWith(
      1,
      'OCPPCommCtrlr',
      'MessageTimeout',
      'Actual',
      'Default'
    );
    expect(mockDb.upsertChargepointVariable).toHaveBeenCalledWith(
      1,
      'OCPPCommCtrlr',
      'MessageTimeout',
      'Actual',
      '30',
      0,
      'Default'
    );
  });

  it('upsert la variable en DB après SetVariables Accepted', async () => {
    mockDb.getEnabledInitialChargepointVariables.mockReturnValue([
      { component: 'OCPPCommCtrlr', variable: 'HeartbeatInterval', attribute: 'Actual', value: '60' },
    ]);
    client.call.mockResolvedValue({ setVariableResult: [{ attributeStatus: 'Accepted' }] });
    client._handlers['BootNotification']({ chargingStation: { vendorName: 'X' } });
    await flushThroughInit();
    expect(mockDb.upsertChargepointVariable).toHaveBeenCalledWith(
      1, 'OCPPCommCtrlr', 'HeartbeatInterval', 'Actual', '60', 0, ''
    );
  });

  it('appelle markChargepointInitialized après la séquence réussie', async () => {
    client._handlers['BootNotification']({ chargingStation: { vendorName: 'X' } });
    await flushThroughInit();
    expect(mockDb.markChargepointInitialized).toHaveBeenCalledWith(1);
  });

  it('saute la séquence si la borne est déjà initialisée', async () => {
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, initialized: true, site_id: 1 });
    const client2 = makeClient('CP002');
    mockConnectedClients.set('CP002', client2);
    register201Handlers(client2, makeLoggedHandle(client2));
    client2._handlers['BootNotification']({ chargingStation: { vendorName: 'X' } });
    await new Promise((resolve) => setImmediate(resolve));
    expect(client2.call).not.toHaveBeenCalledWith('ClearCache', expect.anything());
    expect(mockDb.markChargepointInitialized).not.toHaveBeenCalled();
  });

  it("n'appelle pas markChargepointInitialized en cas d'erreur de déconnexion", async () => {
    client.call.mockRejectedValue(new Error('not connected'));
    client._handlers['BootNotification']({ chargingStation: { vendorName: 'X' } });
    await new Promise((resolve) => setImmediate(resolve));
    expect(mockDb.markChargepointInitialized).not.toHaveBeenCalled();
  });

  it("n'upsert pas la variable en DB si SetVariables retourne un statut non-Accepted", async () => {
    mockDb.getEnabledInitialChargepointVariables.mockReturnValue([
      { component: 'OCPPCommCtrlr', variable: 'HeartbeatInterval', attribute: 'Actual', value: '60' },
    ]);
    client.call.mockResolvedValue({ setVariableResult: [{ attributeStatus: 'Rejected' }] });
    client._handlers['BootNotification']({ chargingStation: { vendorName: 'X' } });
    await flushThroughInit();
    expect(mockDb.upsertChargepointVariable).not.toHaveBeenCalled();
  });

  it('envoie SetVariables pour chaque variable en override (step 5/5)', async () => {
    mockDb.getChargepointOverrideVariables.mockReturnValue([
      { component: 'TxCtrlr', variable: 'MeterValueSampleInterval', attribute: 'Actual', value: '30' },
    ]);
    client.call.mockResolvedValue({ setVariableResult: [{ attributeStatus: 'Accepted' }] });
    client._handlers['BootNotification']({ chargingStation: { vendorName: 'X' } });
    await flushThroughInit();
    expect(client.call).toHaveBeenCalledWith('SetVariables', {
      setVariableData: [{
        component: { name: 'TxCtrlr' },
        variable: { name: 'MeterValueSampleInterval' },
        attributeType: 'Actual',
        attributeValue: '30',
      }],
    });
    expect(mockDb.markChargepointInitialized).toHaveBeenCalledWith(1);
  });

  it('ne upsert pas la variable DB après SetVariables override (valeur déjà en DB)', async () => {
    mockDb.getChargepointOverrideVariables.mockReturnValue([
      { component: 'TxCtrlr', variable: 'MeterValueSampleInterval', attribute: 'Actual', value: '30' },
    ]);
    client.call.mockResolvedValue({ setVariableResult: [{ attributeStatus: 'Accepted' }] });
    client._handlers['BootNotification']({ chargingStation: { vendorName: 'X' } });
    await flushThroughInit();
    expect(mockDb.upsertChargepointVariable).not.toHaveBeenCalledWith(
      expect.anything(), 'TxCtrlr', 'MeterValueSampleInterval', expect.anything(), expect.anything()
    );
  });

  it("n'envoie pas SetVariables avant la fin des NotifyReport", async () => {
    mockDb.getEnabledInitialChargepointVariables.mockReturnValue([
      { component: 'OCPPCommCtrlr', variable: 'HeartbeatInterval', attribute: 'Actual', value: '60' },
    ]);
    // GetBaseReport accepté : un NotifyReport va suivre, on l'attend avant SetVariables
    client.call.mockImplementation((method) =>
      Promise.resolve(method === 'GetBaseReport' ? { status: 'Accepted' } : {})
    );
    client._handlers['BootNotification']({ chargingStation: { vendorName: 'X' } });
    await new Promise((resolve) => setImmediate(resolve));
    expect(client.call).not.toHaveBeenCalledWith('SetVariables', expect.anything());
  });

  it("n'attend pas de NotifyReport quand GetBaseReport est refusé (Rejected / NotSupported)", async () => {
    mockDb.getEnabledInitialChargepointVariables.mockReturnValue([
      { component: 'OCPPCommCtrlr', variable: 'HeartbeatInterval', attribute: 'Actual', value: '60' },
    ]);
    client.call.mockImplementation((method) =>
      Promise.resolve(method === 'GetBaseReport' ? { status: 'NotSupported' } : {})
    );
    client._handlers['BootNotification']({ chargingStation: { vendorName: 'X' } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(client.call).toHaveBeenCalledWith('SetVariables', expect.anything());
  });

  // Notification « Config initiale » : redémarrage requis, refus et variables non supportées
  const respondSetVariables = (statusFor) =>
    client.call.mockImplementation((method, params) => {
      if (method !== 'SetVariables') return Promise.resolve({});
      const name = params.setVariableData[0].variable.name;
      return Promise.resolve({ setVariableResult: [{ attributeStatus: statusFor[name] }] });
    });

  it('notifie les variables initiales refusées ou inconnues (step 4/5)', async () => {
    mockDb.getChargepointOverrideVariables.mockReturnValue([]);
    mockDb.getEnabledInitialChargepointVariables.mockReturnValue([
      { component: 'OCPPCommCtrlr', variable: 'HeartbeatInterval', attribute: 'Actual', value: '60' },
      { component: 'TxCtrlr', variable: 'EVConnectionTimeOut', attribute: 'Actual', value: '30' },
      { component: 'X', variable: 'Inconnue', attribute: 'Actual', value: '1' },
    ]);
    respondSetVariables({
      HeartbeatInterval: 'RebootRequired',
      EVConnectionTimeOut: 'Rejected',
      Inconnue: 'UnknownVariable',
    });
    client._handlers['BootNotification']({ chargingStation: { vendorName: 'X' } });
    await flushThroughInit();
    expect(mockNotifications.emit).toHaveBeenCalledWith('init_config_result', {
      identity: 'CP001',
      rebootKeys: ['OCPPCommCtrlr.HeartbeatInterval'],
      rejectedKeys: ['TxCtrlr.EVConnectionTimeOut'],
      notSupportedKeys: ['X.Inconnue'],
    });
  });

  it('notifie une valeur verrouillée refusée par la borne (step 5/5)', async () => {
    mockDb.getEnabledInitialChargepointVariables.mockReturnValue([]);
    mockDb.getChargepointOverrideVariables.mockReturnValue([
      { component: 'OCPPCommCtrlr', variable: 'WebSocketPingInterval', attribute: 'Actual', value: '30' },
    ]);
    respondSetVariables({ WebSocketPingInterval: 'Rejected' });
    client._handlers['BootNotification']({ chargingStation: { vendorName: 'X' } });
    await flushThroughInit();
    expect(mockNotifications.emit).toHaveBeenCalledWith('init_config_result', {
      identity: 'CP001',
      rebootKeys: [],
      rejectedKeys: ['OCPPCommCtrlr.WebSocketPingInterval'],
      notSupportedKeys: [],
    });
  });

  it('aucune notification quand toutes les variables sont acceptées', async () => {
    mockDb.getEnabledInitialChargepointVariables.mockReturnValue([
      { component: 'OCPPCommCtrlr', variable: 'HeartbeatInterval', attribute: 'Actual', value: '60' },
    ]);
    mockDb.getChargepointOverrideVariables.mockReturnValue([
      { component: 'OCPPCommCtrlr', variable: 'WebSocketPingInterval', attribute: 'Actual', value: '30' },
    ]);
    respondSetVariables({ HeartbeatInterval: 'Accepted', WebSocketPingInterval: 'Accepted' });
    client._handlers['BootNotification']({ chargingStation: { vendorName: 'X' } });
    await flushThroughInit();
    expect(mockNotifications.emit).not.toHaveBeenCalledWith('init_config_result', expect.anything());
    mockDb.getEnabledInitialChargepointVariables.mockReturnValue([]);
    mockDb.getChargepointOverrideVariables.mockReturnValue([]);
  });

  it('stoppe la boucle override si déconnecté pendant le step 5/5', async () => {
    mockDb.getChargepointOverrideVariables.mockReturnValue([
      { component: 'TxCtrlr', variable: 'MeterValueSampleInterval', attribute: 'Actual', value: '30' },
    ]);
    client.call
      .mockResolvedValueOnce({})  // ClearCache
      .mockResolvedValueOnce({})  // GetBaseReport
      .mockRejectedValue(new Error('not connected'));
    client._handlers['BootNotification']({ chargingStation: { vendorName: 'X' } });
    await new Promise((resolve) => setImmediate(resolve));
    expect(mockDb.markChargepointInitialized).not.toHaveBeenCalled();
  });
});

// ── DataTransfer ──
describe('ocpp-server-201 — DataTransfer', () => {
  let client;

  beforeEach(() => {
    client = makeClient('CP001');
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, site_id: 1 });
    register201Handlers(client, makeLoggedHandle(client));
  });

  it('enregistre le handler', () => {
    expect(client._handlers['DataTransfer']).toBeDefined();
  });

  // Aucune extension constructeur : la spec impose UnknownVendorId pour un vendorId non reconnu
  it('retourne UnknownVendorId (aucun vendorId reconnu)', () => {
    const result = client._handlers['DataTransfer']({
      vendorId: 'ACME', messageId: 'Ping', data: 'hello',
    });
    expect(result).toEqual({ status: 'UnknownVendorId' });
  });

  it('retourne UnknownVendorId même sans payload', () => {
    const result = client._handlers['DataTransfer']({});
    expect(result).toEqual({ status: 'UnknownVendorId' });
  });
});

// ── FirmwareStatusNotification ──
describe('ocpp-server-201 — FirmwareStatusNotification', () => {
  let client;

  beforeEach(() => {
    client = makeClient('CP001');
    mockDb.getChargepointByIdentity.mockReturnValue({
      id: 1, site_id: 10, cpname: 'CP-1', site_name: 'Site A',
    });
    register201Handlers(client, makeLoggedHandle(client));
  });

  it('enregistre le handler', () => {
    expect(client._handlers['FirmwareStatusNotification']).toBeDefined();
  });

  it('retourne un objet vide', () => {
    const result = client._handlers['FirmwareStatusNotification']({ status: 'Downloading' });
    expect(result).toEqual({});
  });

  it('broadcast firmware_status pour tout statut', () => {
    client._handlers['FirmwareStatusNotification']({ status: 'Downloading' });
    expect(mockBroadcast).toHaveBeenCalledWith(
      'firmware_status', { identity: 'CP001', status: 'Downloading' }, 10
    );
  });

  it('émet une notification pour le statut Installed', async () => {
    client._handlers['FirmwareStatusNotification']({ status: 'Installed' });
    await Promise.resolve();
    expect(mockNotifications.emit).toHaveBeenCalledWith(
      'firmware_status', expect.objectContaining({ status: 'Installed' })
    );
  });

  it('émet une notification pour InstallationFailed', async () => {
    client._handlers['FirmwareStatusNotification']({ status: 'InstallationFailed' });
    await Promise.resolve();
    expect(mockNotifications.emit).toHaveBeenCalledWith(
      'firmware_status', expect.objectContaining({ status: 'InstallationFailed' })
    );
  });

  it('émet une notification pour DownloadFailed', async () => {
    client._handlers['FirmwareStatusNotification']({ status: 'DownloadFailed' });
    await Promise.resolve();
    expect(mockNotifications.emit).toHaveBeenCalledWith(
      'firmware_status', expect.objectContaining({ status: 'DownloadFailed' })
    );
  });

  it.each(['InstallVerificationFailed', 'InvalidSignature'])(
    'L6 — échec 2.0.1 %s (firmware signé) : notification',
    async (status) => {
      client._handlers['FirmwareStatusNotification']({ status });
      await Promise.resolve();
      expect(mockNotifications.emit).toHaveBeenCalledWith(
        'firmware_status',
        expect.objectContaining({ status })
      );
    }
  );

  it("n'émet pas de notification pour Downloading", async () => {
    client._handlers['FirmwareStatusNotification']({ status: 'Downloading' });
    await Promise.resolve();
    expect(mockNotifications.emit).not.toHaveBeenCalled();
  });
});

// ── LogStatusNotification ──
describe('ocpp-server-201 — LogStatusNotification', () => {
  let client;

  beforeEach(() => {
    client = makeClient('CP001');
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, site_id: 5 });
    register201Handlers(client, makeLoggedHandle(client));
  });

  it('enregistre le handler', () => {
    expect(client._handlers['LogStatusNotification']).toBeDefined();
  });

  it('retourne un objet vide', () => {
    const result = client._handlers['LogStatusNotification']({ status: 'Uploading', requestId: 1 });
    expect(result).toEqual({});
  });

  it('broadcast diagnostics_upload sur Uploaded (+ notification)', () => {
    client._handlers['LogStatusNotification']({ status: 'Uploaded', requestId: 1 });
    expect(mockBroadcast).toHaveBeenCalledWith(
      'diagnostics_upload',
      { identity: 'CP001', status: 'Uploaded', rawStatus: 'Uploaded' },
      5
    );
    expect(mockNotifications.emit).toHaveBeenCalledWith(
      'diagnostics_upload',
      expect.objectContaining({ identity: 'CP001', status: 'Uploaded' })
    );
  });

  // UploadLogStatusEnumType 2.0.1 : l'échec s'appelle UploadFailure (pas UploadFailed)
  it.each(['UploadFailure', 'BadMessage', 'NotSupportedOperation', 'PermissionDenied'])(
    'M5 — échec %s : diffusé comme UploadFailed pour l’interface, notifié avec le statut reçu',
    (status) => {
      client._handlers['LogStatusNotification']({ status, requestId: 1 });
      expect(mockBroadcast).toHaveBeenCalledWith(
        'diagnostics_upload',
        { identity: 'CP001', status: 'UploadFailed', rawStatus: status },
        5
      );
      expect(mockNotifications.emit).toHaveBeenCalledWith(
        'diagnostics_upload',
        expect.objectContaining({ status })
      );
    }
  );

  it("« UploadFailed » (vocabulaire 1.6) n'est pas un statut 2.0.1 : ignoré", () => {
    client._handlers['LogStatusNotification']({ status: 'UploadFailed', requestId: 1 });
    expect(mockBroadcast).not.toHaveBeenCalledWith(
      'diagnostics_upload',
      expect.anything(),
      expect.anything()
    );
  });

  it("ne broadcast pas pour le statut Uploading", () => {
    client._handlers['LogStatusNotification']({ status: 'Uploading', requestId: 1 });
    expect(mockBroadcast).not.toHaveBeenCalledWith(
      'diagnostics_upload', expect.anything(), expect.anything()
    );
  });
});

// ── Messages non exploités (réponses stub conformes au schéma) ──
describe('ocpp-server-201 — messages non exploités', () => {
  let client;

  beforeEach(() => {
    client = makeClient('CP001');
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, site_id: 5 });
    register201Handlers(client, makeLoggedHandle(client));
  });

  it.each([
    ['NotifyChargingLimit', {}],
    ['ClearedChargingLimit', {}],
    ['ReportChargingProfiles', {}],
    ['NotifyEVChargingNeeds', { status: 'Rejected' }],
    ['NotifyEVChargingSchedule', { status: 'Rejected' }],
    ['SignCertificate', { status: 'Rejected' }],
    ['GetCertificateStatus', { status: 'Failed' }],
    ['Get15118EVCertificate', { status: 'Failed', exiResponse: '' }],
  ])('%s répond %j au lieu de NotImplemented', (action, expected) => {
    expect(client._handlers[action]).toBeDefined();
    expect(client._handlers[action]({})).toEqual(expected);
  });
});

// ── SecurityEventNotification ──
describe('ocpp-server-201 — SecurityEventNotification', () => {
  let client;

  beforeEach(() => {
    client = makeClient('CP001');
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, site_id: 3 });
    register201Handlers(client, makeLoggedHandle(client));
  });

  it('enregistre le handler', () => {
    expect(client._handlers['SecurityEventNotification']).toBeDefined();
  });

  it('retourne un objet vide', () => {
    const result = client._handlers['SecurityEventNotification']({
      type: 'SettingSystemTime', timestamp: new Date().toISOString(),
    });
    expect(result).toEqual({});
  });

  it('insère un error_event en DB', () => {
    client._handlers['SecurityEventNotification']({
      type: 'SettingSystemTime', techInfo: 'NTP sync failed',
    });
    expect(mockDb.insertErrorEvent).toHaveBeenCalledWith(
      1, 'security_event',
      expect.objectContaining({ ocpp_version: '2.0.1', tech_code: 'SettingSystemTime', tech_info: 'NTP sync failed' })
    );
  });

  it('stocke null pour techInfo quand absent', () => {
    client._handlers['SecurityEventNotification']({ type: 'SettingSystemTime' });
    expect(mockDb.insertErrorEvent).toHaveBeenCalledWith(
      1, 'security_event', expect.objectContaining({ tech_info: null })
    );
  });

  it('broadcast error_event', () => {
    client._handlers['SecurityEventNotification']({ type: 'SettingSystemTime' });
    expect(mockBroadcast).toHaveBeenCalledWith('error_event', { chargepoint_id: 1 }, 3);
  });

  it('ne fait rien si la borne est inconnue', () => {
    mockDb.getChargepointByIdentity.mockReturnValue(null);
    expect(() => client._handlers['SecurityEventNotification']({ type: 'X' })).not.toThrow();
    expect(mockDb.insertErrorEvent).not.toHaveBeenCalled();
  });
});

// ── StateRefresh TriggerMessage ──
describe('ocpp-server-201 — StateRefresh TriggerMessage', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('envoie TriggerMessage(BootNotification) + TriggerMessage(StatusNotification) après 20s si initialized=1', async () => {
    const client = makeClient('CP001');
    client.call = jest.fn().mockResolvedValue({ status: 'Accepted' });
    mockDb.getChargepointByIdentity
      .mockReturnValueOnce({ id: 1, initialized: 1, site_id: 1 })  // cpRecord à l'enregistrement
      .mockReturnValue({ id: 1, connected: 1, site_id: 1 });        // appels suivants
    mockConnectedClients.set('CP001', client);

    register201Handlers(client, makeLoggedHandle(client));
    await jest.advanceTimersByTimeAsync(30001); // 20s outer + 10s inner (StatusNotification attendu)

    expect(client.call).toHaveBeenCalledWith('TriggerMessage', { requestedMessage: 'BootNotification' });
    expect(client.call).toHaveBeenCalledWith('TriggerMessage', { requestedMessage: 'StatusNotification' });
  });

  it("ne déclenche pas TriggerMessage si initialized=0 (nouvelle borne)", async () => {
    const client = makeClient('CP001');
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, initialized: 0, site_id: 1 });

    register201Handlers(client, makeLoggedHandle(client));
    await jest.advanceTimersByTimeAsync(20001);

    expect(client.call).not.toHaveBeenCalledWith('TriggerMessage', expect.anything());
  });

  it('ne déclenche pas TriggerMessage si cpRecord est null (borne inconnue)', async () => {
    const client = makeClient('CP001');
    mockDb.getChargepointByIdentity.mockReturnValue(null);

    register201Handlers(client, makeLoggedHandle(client));
    await jest.advanceTimersByTimeAsync(20001);

    expect(client.call).not.toHaveBeenCalledWith('TriggerMessage', expect.anything());
  });

  it('enregistre un listener close pour annuler le timer', () => {
    const client = makeClient('CP001');
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, initialized: 1, site_id: 1 });

    register201Handlers(client, makeLoggedHandle(client));

    expect(client.once).toHaveBeenCalledWith('close', expect.any(Function));
  });

  it('annule le TriggerMessage si la borne se déconnecte avant 20s', async () => {
    const client = makeClient('CP001');
    let closeCallback;
    client.once = jest.fn((event, cb) => { if (event === 'close') closeCallback = cb; });
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, initialized: 1, site_id: 1 });

    register201Handlers(client, makeLoggedHandle(client));
    closeCallback();
    await jest.advanceTimersByTimeAsync(20001);

    expect(client.call).not.toHaveBeenCalledWith('TriggerMessage', expect.anything());
  });

  it("n'envoie pas TriggerMessage(StatusNotification) si TriggerMessage(BootNotification) échoue", async () => {
    const client = makeClient('CP001');
    client.call = jest.fn().mockRejectedValue(new Error('not connected'));
    mockDb.getChargepointByIdentity
      .mockReturnValueOnce({ id: 1, initialized: 1, site_id: 1 })
      .mockReturnValue({ id: 1, connected: 1, site_id: 1 });
    mockConnectedClients.set('CP001', client);

    register201Handlers(client, makeLoggedHandle(client));
    await jest.advanceTimersByTimeAsync(20001);

    expect(client.call).toHaveBeenCalledWith('TriggerMessage', { requestedMessage: 'BootNotification' });
    expect(client.call).not.toHaveBeenCalledWith('TriggerMessage', { requestedMessage: 'StatusNotification' });
  });

  it("n'envoie pas TriggerMessage(StatusNotification) si la borne est déconnectée après le délai de 10s", async () => {
    const client = makeClient('CP001');
    client.call = jest.fn().mockResolvedValue({ status: 'Accepted' });
    mockDb.getChargepointByIdentity
      .mockReturnValueOnce({ id: 1, initialized: 1, site_id: 1 })  // cpRecord
      .mockReturnValueOnce({ id: 1, connected: 1, site_id: 1 })    // timer check
      .mockReturnValueOnce({ id: 1, site_id: 1 })                   // callClient201 pour TriggerMessage Boot
      .mockReturnValue({ id: 1, connected: 0, site_id: 1 });        // vérification après 10s: déconnecté
    mockConnectedClients.set('CP001', client);

    register201Handlers(client, makeLoggedHandle(client));
    await jest.advanceTimersByTimeAsync(30001); // 20s outer + 10s inner

    expect(client.call).toHaveBeenCalledWith('TriggerMessage', { requestedMessage: 'BootNotification' });
    expect(client.call).not.toHaveBeenCalledWith('TriggerMessage', { requestedMessage: 'StatusNotification' });
  });

  it('retry TriggerMessage(BootNotification) après 15s si Rejected, puis tente StatusNotification', async () => {
    const client = makeClient('CP001');
    client.call = jest.fn()
      .mockResolvedValueOnce({ status: 'Rejected' })  // Boot 1 → Rejected
      .mockResolvedValueOnce({ status: 'Rejected' })  // Boot 2 (retry) → Rejected
      .mockResolvedValueOnce({ status: 'Accepted' }); // Status 1 → Accepted
    mockDb.getChargepointByIdentity
      .mockReturnValueOnce({ id: 1, initialized: 1, site_id: 1 })
      .mockReturnValue({ id: 1, connected: 1, site_id: 1 });
    mockConnectedClients.set('CP001', client);

    register201Handlers(client, makeLoggedHandle(client));
    await jest.advanceTimersByTimeAsync(36000); // 20s + 15s retry + marge

    expect(client.call).toHaveBeenNthCalledWith(1, 'TriggerMessage', { requestedMessage: 'BootNotification' });
    expect(client.call).toHaveBeenNthCalledWith(2, 'TriggerMessage', { requestedMessage: 'BootNotification' });
    expect(client.call).toHaveBeenNthCalledWith(3, 'TriggerMessage', { requestedMessage: 'StatusNotification' });
    expect(client.call).toHaveBeenCalledTimes(3);
  });

  it("n'envoie pas TriggerMessage(StatusNotification) si borne déconnectée pendant le retry Boot", async () => {
    const client = makeClient('CP001');
    client.call = jest.fn().mockResolvedValue({ status: 'Rejected' });
    mockDb.getChargepointByIdentity
      .mockReturnValueOnce({ id: 1, initialized: 1, site_id: 1 }) // register
      .mockReturnValueOnce({ id: 1, connected: 1, site_id: 1 })   // timer check
      .mockReturnValueOnce({ id: 1, site_id: 1 })                  // callClient201 Boot 1
      .mockReturnValue({ id: 1, connected: 0, site_id: 1 });       // après 15s: déconnecté
    mockConnectedClients.set('CP001', client);

    register201Handlers(client, makeLoggedHandle(client));
    await jest.advanceTimersByTimeAsync(36000); // 20s + 15s retry + marge

    expect(client.call).toHaveBeenCalledTimes(1); // Boot 1 seulement
    expect(client.call).not.toHaveBeenCalledWith('TriggerMessage', { requestedMessage: 'StatusNotification' });
  });

  it('retry TriggerMessage(StatusNotification) après 15s si Rejected', async () => {
    const client = makeClient('CP001');
    client.call = jest.fn()
      .mockResolvedValueOnce({ status: 'Accepted' })  // Boot → Accepted
      .mockResolvedValueOnce({ status: 'Rejected' })  // Status 1 → Rejected
      .mockResolvedValueOnce({ status: 'Accepted' }); // Status 2 (retry) → Accepted
    mockDb.getChargepointByIdentity
      .mockReturnValueOnce({ id: 1, initialized: 1, site_id: 1 })
      .mockReturnValue({ id: 1, connected: 1, site_id: 1 });
    mockConnectedClients.set('CP001', client);

    register201Handlers(client, makeLoggedHandle(client));
    await jest.advanceTimersByTimeAsync(46000); // 20s Boot + 10s attente Status + 15s retry + marge

    expect(client.call).toHaveBeenNthCalledWith(1, 'TriggerMessage', { requestedMessage: 'BootNotification' });
    expect(client.call).toHaveBeenNthCalledWith(2, 'TriggerMessage', { requestedMessage: 'StatusNotification' });
    expect(client.call).toHaveBeenNthCalledWith(3, 'TriggerMessage', { requestedMessage: 'StatusNotification' });
    expect(client.call).toHaveBeenCalledTimes(3);
  });
});

describe('ocpp-server-201 — NotifyEvent', () => {
  let client;

  beforeEach(() => {
    jest.clearAllMocks();
    client = makeClient('CP001');
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, site_id: 3 });
    register201Handlers(client, makeLoggedHandle(client));
  });

  it('enregistre le handler', () => {
    expect(client._handlers['NotifyEvent']).toBeDefined();
  });

  it('retourne un objet vide', () => {
    const result = client._handlers['NotifyEvent']({ generatedAt: new Date().toISOString(), seqNo: 0, eventData: [] });
    expect(result).toEqual({});
  });

  it('insère un error_event pour un trigger Alerting', () => {
    client._handlers['NotifyEvent']({
      generatedAt: '2026-06-05T17:27:23.735Z', seqNo: 0,
      eventData: [{
        eventId: 1, timestamp: '2026-06-05T17:27:23.735Z',
        trigger: 'Alerting', eventNotificationType: 'HardWiredNotification',
        component: { name: 'Connector', evse: { id: 1, connectorId: 1 } },
        variable: { name: 'Tripped' }, actualValue: 'true',
      }],
    });
    expect(mockDb.insertErrorEvent).toHaveBeenCalledWith(1, 'notify_event',
      expect.objectContaining({
        ocpp_version: '2.0.1', evse_id: 1, connector_id: 1,
        component: 'Connector', variable: 'Tripped',
        tech_code: 'Alerting', tech_info: 'HardWiredNotification',
        info: 'true',
      })
    );
  });

  it('utilise techCode en priorité sur trigger pour tech_code', () => {
    client._handlers['NotifyEvent']({
      eventData: [{ trigger: 'Alerting', techCode: 'SpecificCode', eventNotificationType: 'HardWiredNotification',
        component: { name: 'Connector' }, variable: { name: 'Problem' } }],
    });
    expect(mockDb.insertErrorEvent).toHaveBeenCalledWith(1, 'notify_event',
      expect.objectContaining({ tech_code: 'SpecificCode' })
    );
  });

  it('ignore les événements Delta et Periodic', () => {
    client._handlers['NotifyEvent']({
      eventData: [
        { trigger: 'Delta', component: { name: 'Meter' }, variable: { name: 'Energy' } },
        { trigger: 'Periodic', component: { name: 'Meter' }, variable: { name: 'Power' } },
      ],
    });
    expect(mockDb.insertErrorEvent).not.toHaveBeenCalled();
    expect(mockBroadcast).not.toHaveBeenCalled();
  });

  it('insère uniquement les Alerting dans un tableau mixte', () => {
    client._handlers['NotifyEvent']({
      eventData: [
        { trigger: 'Delta', component: { name: 'Meter' }, variable: { name: 'Energy' } },
        { trigger: 'Alerting', component: { name: 'Connector' }, variable: { name: 'Problem' }, actualValue: 'true' },
      ],
    });
    expect(mockDb.insertErrorEvent).toHaveBeenCalledTimes(1);
  });

  it('broadcast error_event', () => {
    client._handlers['NotifyEvent']({
      eventData: [{ trigger: 'Alerting', component: { name: 'Connector' }, variable: { name: 'Problem' } }],
    });
    expect(mockBroadcast).toHaveBeenCalledWith('error_event', { chargepoint_id: 1 }, 3);
  });

  it('ne fait rien si la borne est inconnue', () => {
    mockDb.getChargepointByIdentity.mockReturnValue(null);
    expect(() => client._handlers['NotifyEvent']({
      eventData: [{ trigger: 'Alerting', component: { name: 'X' }, variable: { name: 'Y' } }],
    })).not.toThrow();
    expect(mockDb.insertErrorEvent).not.toHaveBeenCalled();
  });
});

// ── Défaut de connecteur 2.0.1 : Faulted + NotifyEvent Problem fusionnés ──
describe('ocpp-server-201 — défaut connecteur (Faulted + Problem)', () => {
  const TS = new Date().toISOString();
  let client;
  const problem = (actualValue, extra = {}) => ({
    eventData: [{
      eventId: 1, timestamp: TS, trigger: 'Alerting', actualValue,
      techCode: 'PowerMeterFailure', eventNotificationType: 'HardWiredNotification',
      component: { name: 'Connector', evse: { id: 1, connectorId: 1 } },
      variable: { name: 'Problem' }, ...extra,
    }],
  });
  const faulted = () => client._handlers['StatusNotification']({
    evseId: 1, connectorId: 1, connectorStatus: 'Faulted', timestamp: TS,
  });
  const connectorErrorNotifs = () =>
    mockNotifications.emit.mock.calls.filter(([type]) => type === 'connector_error');
  const connectorWarningNotifs = () =>
    mockNotifications.emit.mock.calls.filter(([type]) => type === 'connector_warning');

  beforeEach(() => {
    jest.useFakeTimers();
    client = makeClient('CP001');
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, site_id: 3, cpname: 'Borne', site_name: 'Site' });
    mockDb.getConnectorByChargepointAndId.mockReturnValue({ cnstatus: 'Available' });
    mockDb.insertErrorEvent.mockReturnValue(42);
    register201Handlers(client, makeLoggedHandle(client));
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    mockDb.insertErrorEvent.mockReset();
  });

  it('Problem puis Faulted : une seule entrée Erreur connecteur avec le code technique', () => {
    client._handlers['NotifyEvent'](problem('true'));
    faulted();
    expect(mockDb.insertErrorEvent).toHaveBeenCalledTimes(1);
    expect(mockDb.insertErrorEvent).toHaveBeenCalledWith(1, 'status_error', expect.objectContaining({
      ocpp_version: '2.0.1', evse_id: 1, connector_id: 1, error_code: 'PowerMeterFailure',
    }));
    expect(mockDb.updateErrorEvent).toHaveBeenCalledWith(42, { status: 'Faulted' });
    // Notification différée, puis envoyée comme panne (Faulted reçu entre-temps)
    expect(connectorErrorNotifs()).toHaveLength(0);
    jest.advanceTimersByTime(5000);
    expect(connectorErrorNotifs()).toHaveLength(1);
    expect(connectorWarningNotifs()).toHaveLength(0);
    expect(connectorErrorNotifs()[0][1]).toEqual(expect.objectContaining({
      identity: 'CP001', connector_id: 1, error_code: 'PowerMeterFailure', cp_name: 'Borne',
      status: 'Faulted',
    }));
  });

  it('Problem seul : avertissement (connector_warning) après le délai, statut null', () => {
    client._handlers['NotifyEvent'](problem('true'));
    jest.advanceTimersByTime(4999);
    expect(connectorWarningNotifs()).toHaveLength(0);
    jest.advanceTimersByTime(1);
    expect(connectorWarningNotifs()).toHaveLength(1);
    expect(connectorErrorNotifs()).toHaveLength(0);
    expect(connectorWarningNotifs()[0][1]).toEqual(expect.objectContaining({
      error_code: 'PowerMeterFailure', status: null,
    }));
  });

  it('techCode connu du dictionnaire (fabricant + modèle) : signification dans la notification', () => {
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, site_id: 3, cpname: 'Borne', vendor: 'ACME', model: 'M1' });
    mockDb.lookupVendorErrorCode.mockReturnValueOnce({ code: 'POWERMETERFAILURE', label: 'Compteur en défaut' });
    client._handlers['NotifyEvent'](problem('true'));
    jest.advanceTimersByTime(5000);
    expect(mockDb.lookupVendorErrorCode).toHaveBeenCalledWith('ACME', 'M1', 'PowerMeterFailure');
    expect(connectorWarningNotifs()[0][1]).toEqual(expect.objectContaining({
      vendor_error_label: 'Compteur en défaut',
    }));
  });

  it('Problem notifié en avertissement puis Faulted : notification de panne en plus', () => {
    client._handlers['NotifyEvent'](problem('true'));
    jest.advanceTimersByTime(5000);
    expect(connectorWarningNotifs()).toHaveLength(1);
    faulted();
    expect(mockDb.insertErrorEvent).toHaveBeenCalledTimes(1);
    expect(connectorErrorNotifs()).toHaveLength(1);
    faulted(); // un second Faulted ne renotifie pas
    expect(connectorErrorNotifs()).toHaveLength(1);
  });

  it('Problem levé avant le délai : pas de notification', () => {
    client._handlers['NotifyEvent'](problem('true'));
    client._handlers['NotifyEvent'](problem('false', { cleared: true }));
    jest.advanceTimersByTime(10000);
    expect(connectorWarningNotifs()).toHaveLength(0);
    expect(connectorErrorNotifs()).toHaveLength(0);
  });

  it('Faulted puis Problem : l\'entrée Faulted reçoit le code, notification immédiate', () => {
    faulted();
    expect(connectorErrorNotifs()).toHaveLength(0);
    client._handlers['NotifyEvent'](problem('true', { techInfo: 'compteur muet' }));
    expect(mockDb.insertErrorEvent).toHaveBeenCalledTimes(1);
    expect(mockDb.updateErrorEvent).toHaveBeenCalledWith(42, {
      error_code: 'PowerMeterFailure', info: 'compteur muet', connector_id: 1,
    });
    expect(connectorErrorNotifs()).toHaveLength(1);
    jest.advanceTimersByTime(10000);
    expect(connectorErrorNotifs()).toHaveLength(1);
  });

  it('Faulted seul : notification Faulted après le délai d\'attente du code', () => {
    faulted();
    jest.advanceTimersByTime(4999);
    expect(connectorErrorNotifs()).toHaveLength(0);
    jest.advanceTimersByTime(1);
    expect(connectorErrorNotifs()).toHaveLength(1);
    expect(connectorErrorNotifs()[0][1]).toEqual(expect.objectContaining({ error_code: 'Faulted', status: 'Faulted' }));
  });

  it('Problem levé (false / cleared) : rien en base, rien notifié', () => {
    client._handlers['NotifyEvent'](problem('false', { cleared: true }));
    client._handlers['NotifyEvent'](problem('true', { cleared: true }));
    expect(mockDb.insertErrorEvent).not.toHaveBeenCalled();
    expect(connectorErrorNotifs()).toHaveLength(0);
  });

  it('Problem pris en compte même en trigger Delta', () => {
    client._handlers['NotifyEvent'](problem('true', { trigger: 'Delta' }));
    expect(mockDb.insertErrorEvent).toHaveBeenCalledWith(1, 'status_error',
      expect.objectContaining({ error_code: 'PowerMeterFailure' }));
  });

  it('défaut levé puis Faulted : nouvelle entrée', () => {
    client._handlers['NotifyEvent'](problem('true'));
    client._handlers['NotifyEvent'](problem('false', { cleared: true }));
    faulted();
    expect(mockDb.insertErrorEvent).toHaveBeenCalledTimes(2);
  });

  it('respecte l\'anti-rebond partagé avec la 1.6', () => {
    mockCheckConnectorErrorCooldown.mockReturnValueOnce(false);
    client._handlers['NotifyEvent'](problem('true'));
    jest.advanceTimersByTime(5000);
    expect(mockCheckConnectorErrorCooldown).toHaveBeenCalledWith(
      'CP001', 1, 'connector_warning:PowerMeterFailure'
    );
    expect(connectorWarningNotifs()).toHaveLength(0);
  });
});

// ── Réconciliation des transactions via GetTransactionStatus ──
describe('ocpp-server-201 — TxReconcile GetTransactionStatus', () => {
  const ACTIVE_TX = { transaction_id: 'TX-1', status: 'Active', meter_start: 1000, energy: 500 };
  let client;

  beforeEach(() => {
    jest.useFakeTimers();
    client = makeClient('CP001');
    mockConnectedClients.set('CP001', client);
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, connected: 1, site_id: 7 });
    mockDb.getTransactions.mockReturnValue([ACTIVE_TX]);
    mockDb.getTransactionByTransactionId.mockReturnValue(ACTIVE_TX);
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    mockDb.getTransactions.mockReturnValue([]);
    mockDb.getTransactionByTransactionId.mockReset();
  });

  const run = async (ms = 30001) => {
    register201Handlers(client, makeLoggedHandle(client));
    await jest.advanceTimersByTimeAsync(ms);
  };

  it('ferme la transaction quand la borne confirme : terminée et aucun message en attente', async () => {
    client.call.mockResolvedValue({ ongoingIndicator: false, messagesInQueue: false });
    await run();

    expect(client.call).toHaveBeenCalledWith('GetTransactionStatus', { transactionId: 'TX-1' });
    expect(mockDb.stopTransaction).toHaveBeenCalledWith(1, 'TX-1', 1500, expect.any(String), 'Other', 'server');
    expect(mockBroadcast).toHaveBeenCalledWith(
      'transaction_stop',
      expect.objectContaining({ identity: 'CP001', transactionId: 'TX-1', meterStop: 1500 }),
      7
    );
  });

  it('ne ferme pas la transaction si elle est toujours en cours côté borne', async () => {
    client.call.mockResolvedValue({ ongoingIndicator: true, messagesInQueue: false });
    await run();
    expect(mockDb.stopTransaction).not.toHaveBeenCalled();
  });

  it('ne ferme pas si ongoingIndicator est absent (réponse non concluante)', async () => {
    client.call.mockResolvedValue({ messagesInQueue: false });
    await run();
    expect(mockDb.stopTransaction).not.toHaveBeenCalled();
  });

  it('ne ferme pas si des messages sont en attente, puis re-vérifie une fois après 60s', async () => {
    client.call.mockResolvedValue({ ongoingIndicator: false, messagesInQueue: true });
    await run(30001 + 60001);

    expect(mockDb.stopTransaction).not.toHaveBeenCalled();
    const calls = client.call.mock.calls.filter(([m]) => m === 'GetTransactionStatus');
    expect(calls).toHaveLength(2);
  });

  it('ne ferme pas si la transaction a été clôturée pendant l\'attente de la réponse', async () => {
    client.call.mockResolvedValue({ ongoingIndicator: false, messagesInQueue: false });
    mockDb.getTransactionByTransactionId.mockReturnValue({ ...ACTIVE_TX, status: 'Completed' });
    await run();
    expect(mockDb.stopTransaction).not.toHaveBeenCalled();
  });

  it('utilise meter_start quand aucune énergie n\'a été cumulée', async () => {
    const tx = { ...ACTIVE_TX, energy: null };
    mockDb.getTransactions.mockReturnValue([tx]);
    mockDb.getTransactionByTransactionId.mockReturnValue(tx);
    client.call.mockResolvedValue({ ongoingIndicator: false, messagesInQueue: false });
    await run();
    expect(mockDb.stopTransaction).toHaveBeenCalledWith(1, 'TX-1', 1000, expect.any(String), 'Other', 'server');
  });

  it('abandonne sans erreur si la borne ne supporte pas GetTransactionStatus', async () => {
    client.call.mockRejectedValue(new Error('NotImplemented'));
    await run();
    expect(client.call).toHaveBeenCalledTimes(1);
    expect(mockDb.stopTransaction).not.toHaveBeenCalled();
  });

  it('n\'interroge pas la borne s\'il n\'y a aucune transaction active', async () => {
    mockDb.getTransactions.mockReturnValue([]);
    await run();
    expect(client.call).not.toHaveBeenCalledWith('GetTransactionStatus', expect.anything());
  });

  it('n\'interroge pas la borne si elle est inconnue (cpRecord null)', async () => {
    mockDb.getChargepointByIdentity.mockReturnValue(null);
    await run();
    expect(client.call).not.toHaveBeenCalledWith('GetTransactionStatus', expect.anything());
  });

  it('annule la vérification si la borne se déconnecte avant 30s', async () => {
    const closeCallbacks = [];
    client.once = jest.fn((event, cb) => { if (event === 'close') closeCallbacks.push(cb); });
    client.call.mockResolvedValue({ ongoingIndicator: false, messagesInQueue: false });

    register201Handlers(client, makeLoggedHandle(client));
    closeCallbacks.forEach((cb) => cb());
    await jest.advanceTimersByTimeAsync(30001);

    expect(client.call).not.toHaveBeenCalledWith('GetTransactionStatus', expect.anything());
  });
});

// ── Lot B : conformité spec ──
describe('ocpp-server-201 — conformité OCPP (lot B)', () => {
  let client;
  const TS = new Date().toISOString();

  beforeEach(() => {
    client = makeClient('CP001');
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, mode: 1, site_id: 1 });
    mockDb.getTransactionByTransactionId.mockReturnValue({
      transaction_id: 'TX-001', status: 'Active', meter_start: 0, connector_id: 1, evse_id: 1, id_tag: 'T',
    });
    register201Handlers(client, makeLoggedHandle(client));
  });

  it.each([
    'NotifyCustomerInformation',
    'NotifyDisplayMessages',
    'NotifyMonitoringReport',
    'PublishFirmwareStatusNotification',
  ])('%s est acquitté par {} (schéma) au lieu de NotImplemented', (action) => {
    expect(client._handlers[action]).toBeDefined();
    expect(client._handlers[action]({})).toEqual({});
  });

  it('interprète unitOfMeasure.multiplier (12.5 Wh × 10^3 = 12500 Wh)', () => {
    client._handlers['TransactionEvent']({
      eventType: 'Updated',
      transactionInfo: { transactionId: 'TX-001' },
      evse: { id: 1 },
      meterValue: [{ timestamp: TS, sampledValue: [
        { measurand: 'Energy.Active.Import.Register', value: '12.5', unitOfMeasure: { unit: 'Wh', multiplier: 3 } },
      ]}],
      timestamp: TS,
    });
    expect(mockDb.updateTransactionPowerEnergy).toHaveBeenCalledWith(1, 'TX-001', null, 12500);
  });

  it('une puissance par phase ne remplace pas la puissance totale', () => {
    client._handlers['TransactionEvent']({
      eventType: 'Updated',
      transactionInfo: { transactionId: 'TX-001' },
      evse: { id: 1 },
      meterValue: [{ timestamp: TS, sampledValue: [
        { measurand: 'Power.Active.Import', value: '7400', phase: 'L1' },
        { measurand: 'Power.Active.Import', value: '7000' },
        { measurand: 'Power.Active.Import', value: '7600', phase: 'L2' },
      ]}],
      timestamp: TS,
    });
    expect(mockDb.updateTransactionPowerEnergy).toHaveBeenCalledWith(1, 'TX-001', 7000, null);
  });

  it("une tension phase-à-phase (L1-L2) n'écrase pas la tension L1", () => {
    client._handlers['TransactionEvent']({
      eventType: 'Updated',
      transactionInfo: { transactionId: 'TX-001' },
      evse: { id: 1 },
      meterValue: [{ timestamp: TS, sampledValue: [
        { measurand: 'Voltage', value: '230', phase: 'L1-N' },
        { measurand: 'Voltage', value: '398', phase: 'L1-L2' },
      ]}],
      timestamp: TS,
    });
    expect(mockDb.upsertTransactionValues).toHaveBeenCalledWith(
      1,
      'TX-001',
      expect.objectContaining({ tensionEntry: expect.objectContaining({ l1: 230 }) })
    );
  });

  describe('BootNotification : interval toujours entier', () => {
    it.each([[undefined], [{ value: 'abc' }], [{ value: '' }], [{ value: '-5' }]])(
      'config %p → 300 (jamais NaN)',
      (cfg) => {
        mockDb.getInitialChargepointVariableByKey.mockReturnValueOnce(cfg);
        const res = client._handlers['BootNotification']({ chargingStation: { vendorName: 'X', model: 'M' } });
        expect(res.interval).toBe(300);
        expect(res.status).toBe('Accepted');
      }
    );
    it('config valide conservée', () => {
      mockDb.getInitialChargepointVariableByKey.mockReturnValueOnce({ value: '60' });
      const res = client._handlers['BootNotification']({ chargingStation: { vendorName: 'X', model: 'M' } });
      expect(res.interval).toBe(60);
    });
  });

  it('Authorize : cacheExpiryDateTime est un date-time complet même si la date stockée est une date seule', () => {
    mockDb.authorizeIdTag.mockReturnValue({
      status: 'Accepted',
      tag: { expiry_date: '2099-12-31' },
    });
    const res = client._handlers['Authorize']({ idToken: { idToken: 'TAG1', type: 'ISO14443' } });
    expect(res.idTokenInfo.cacheExpiryDateTime).toBe('2099-12-31T00:00:00Z');
  });
});

// ── Lot E : démarrages à distance en mode 1 (H3) ──
describe('ocpp-server-201 — lot E démarrage à distance (H3)', () => {
  let client;
  const TS = new Date().toISOString();

  beforeEach(() => {
    client = makeClient('CP001');
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, mode: 1, site_id: 1 });
    mockDb.getTransactionByTransactionId.mockReturnValue(null);
    mockDb.getTransactions.mockReturnValue([]);
    mockDb.getConnectorsByChargepoint.mockReturnValue([]);
    mockDb.createTransaction.mockReturnValue({ transaction_id: 'TX-R' });
    register201Handlers(client, makeLoggedHandle(client));
  });

  afterEach(() => mockDb.getTransactionByTransactionId.mockReset());

  it('Started avec remoteStartId (triggerReason ChargingStateChanged) : badge généré accepté, source mémorisée', () => {
    mockPendingRemoteStarts.set('CP001_1', {
      source: 'web',
      userId: 3,
      idTag: 'ADMIN',
      remoteStartId: 4242,
    });
    const result = client._handlers['TransactionEvent']({
      eventType: 'Started',
      triggerReason: 'ChargingStateChanged',
      transactionInfo: { transactionId: 'TX-R', remoteStartId: 4242, chargingState: 'Charging' },
      idToken: { idToken: 'ADMIN', type: 'Central' },
      evse: { id: 1, connectorId: 1 },
      meterValue: [],
      timestamp: TS,
    });
    expect(result.idTokenInfo.status).toBe('Accepted');
    expect(mockDb.authorizeIdTag).not.toHaveBeenCalled();
    expect(mockDb.createTransaction.mock.calls[0][5]).toBe('web');
    expect(mockDb.createTransaction.mock.calls[0][6]).not.toHaveProperty('status', 'Rejected');
    expect(mockPendingRemoteStarts.has('CP001_1')).toBe(false);
  });

  it('Started avec remoteStartId sans attente mémorisée (ex. serveur redémarré) : démarrage à distance', () => {
    const result = client._handlers['TransactionEvent']({
      eventType: 'Started',
      triggerReason: 'Authorized',
      transactionInfo: { transactionId: 'TX-R', remoteStartId: 99 },
      idToken: { idToken: 'MGR-1', type: 'Central' },
      evse: { id: 1 },
      meterValue: [],
      timestamp: TS,
    });
    expect(result.idTokenInfo.status).toBe('Accepted');
    expect(mockDb.createTransaction.mock.calls[0][5]).toBe('remote');
  });

  it('Started sans remoteStartId ni attente : badge généré toujours bloqué en mode 1', () => {
    const result = client._handlers['TransactionEvent']({
      eventType: 'Started',
      triggerReason: 'Authorized',
      transactionInfo: { transactionId: 'TX-R' },
      idToken: { idToken: 'ADMIN', type: 'ISO14443' },
      evse: { id: 1 },
      meterValue: [],
      timestamp: TS,
    });
    expect(result.idTokenInfo.status).toBe('Blocked');
  });

  it('M9 — un autre badge pendant une attente reste contrôlé', () => {
    mockPendingRemoteStarts.set('CP001_1', { source: 'web', idTag: 'WEB-5', remoteStartId: 1 });
    mockDb.authorizeIdTag.mockReturnValue({ status: 'Invalid', reason: 'unknown_tag', tag: null });
    const result = client._handlers['TransactionEvent']({
      eventType: 'Started',
      triggerReason: 'Authorized',
      transactionInfo: { transactionId: 'TX-R' },
      idToken: { idToken: 'OTHER', type: 'ISO14443' },
      evse: { id: 1 },
      meterValue: [],
      timestamp: TS,
    });
    expect(result.idTokenInfo.status).toBe('Invalid');
    expect(mockPendingRemoteStarts.has('CP001_1')).toBe(true);
  });

  it('câble branché d’abord (F02) : Updated(RemoteStart) avec badge généré accepté et rattaché', () => {
    mockDb.getTransactionByTransactionId.mockReturnValue({
      transaction_id: 'TX-PLUG',
      status: 'Active',
      id_tag: null,
      meter_start: 0,
      connector_id: 1,
      evse_id: 1,
    });
    mockPendingRemoteStarts.set('CP001_1', { source: 'web', idTag: 'MGR-1', remoteStartId: 7 });
    const result = client._handlers['TransactionEvent']({
      eventType: 'Updated',
      triggerReason: 'RemoteStart',
      transactionInfo: { transactionId: 'TX-PLUG', remoteStartId: 7 },
      idToken: { idToken: 'MGR-1', type: 'Central' },
      meterValue: [],
      timestamp: TS,
    });
    expect(result.idTokenInfo.status).toBe('Accepted');
    // Source de la demande (démarrage depuis le site web)
    expect(mockDb.setTransactionIdTag).toHaveBeenCalledWith(1, 'TX-PLUG', 'MGR-1', 'Central', 'web');
    expect(mockPendingRemoteStarts.has('CP001_1')).toBe(false);
  });

  it('Updated(Authorized) avec badge généré et sans démarrage à distance : bloqué', () => {
    mockDb.getTransactionByTransactionId.mockReturnValue({
      transaction_id: 'TX-PLUG',
      status: 'Active',
      id_tag: null,
      meter_start: 0,
      connector_id: 1,
      evse_id: 1,
    });
    const result = client._handlers['TransactionEvent']({
      eventType: 'Updated',
      triggerReason: 'Authorized',
      transactionInfo: { transactionId: 'TX-PLUG' },
      idToken: { idToken: 'ADMIN', type: 'ISO14443' },
      meterValue: [],
      timestamp: TS,
    });
    expect(result.idTokenInfo.status).toBe('Blocked');
    expect(mockDb.setTransactionIdTag).not.toHaveBeenCalled();
  });

  it('Authorize (AuthorizeRemoteStart=true) : badge généré accepté seulement avec une attente sur cette borne', () => {
    expect(
      client._handlers['Authorize']({ idToken: { idToken: 'ADMIN', type: 'Central' } }).idTokenInfo
        .status
    ).toBe('Blocked');
    mockPendingRemoteStarts.set('CP001_1', { source: 'web', idTag: 'ADMIN', remoteStartId: 5 });
    expect(
      client._handlers['Authorize']({ idToken: { idToken: 'ADMIN', type: 'Central' } }).idTokenInfo
        .status
    ).toBe('Accepted');
  });
});

// ── Lot 2 : borne sans site = inactive, quel que soit son mode ──
describe('ocpp-server-201 — borne sans site (inactive)', () => {
  let client;
  const TS = new Date().toISOString();

  beforeEach(() => {
    client = makeClient('CP001');
    mockDb.authorizeIdTag.mockReturnValue({ status: 'Blocked', reason: 'chargepoint_no_site', tag: null });
    mockDb.createTransaction.mockReturnValue({ transaction_id: 'TX-NS' });
    mockDb.getTransactions.mockReturnValue([]);
    mockDb.getTransactionByTransactionId.mockReturnValue(undefined);
    mockDb.getIdTagByTag.mockReturnValue(null);
    mockDb.getConnectorsByChargepoint.mockReturnValue([]);
    register201Handlers(client, makeLoggedHandle(client));
  });

  it('Authorize : mode libre refusé sans site', () => {
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, mode: 3, site_id: null });
    const result = client._handlers['Authorize']({ idToken: { idToken: 'ANY001', type: 'ISO14443' } });
    expect(result.idTokenInfo.status).toBe('Blocked');
  });

  it.each([1, 3])('Started mode %i : session enregistrée refusée', (mode) => {
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, mode, site_id: null });
    const result = client._handlers['TransactionEvent']({
      eventType: 'Started',
      triggerReason: 'Authorized',
      transactionInfo: { transactionId: 'TX-NS' },
      idToken: { idToken: 'ANY001', type: 'ISO14443' },
      evse: { id: 1 },
      meterValue: [],
      timestamp: TS,
    });
    expect(result.idTokenInfo.status).toBe('Blocked');
    expect(mockDb.createTransaction).toHaveBeenCalledWith(
      1, 1, 'ANY001', 0, TS, expect.any(String),
      expect.objectContaining({ status: 'Rejected' })
    );
    expect(mockDb.addIdTagEvent).toHaveBeenCalledWith(1, null, 'ANY001', 'Blocked', 'chargepoint_no_site', 'authorize');
  });

  it('Started : un démarrage à distance (RemoteStart) est refusé aussi', () => {
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, mode: 1, site_id: null });
    const result = client._handlers['TransactionEvent']({
      eventType: 'Started',
      triggerReason: 'RemoteStart',
      transactionInfo: { transactionId: 'TX-NS2', remoteStartId: 12 },
      idToken: { idToken: 'WEB-5', type: 'Central' },
      evse: { id: 1 },
      meterValue: [],
      timestamp: TS,
    });
    expect(result.idTokenInfo.status).toBe('Blocked');
  });

  it('Plug & Charge (mode 2) : aucun RequestStartTransaction sans site', async () => {
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, mode: 2, site_id: null });
    mockDb.getActiveTransactionByConnector.mockReturnValue(null);
    mockDb.getConnectorByChargepointAndId.mockReturnValue(null);
    mockConnectedClients.set('CP001', client);
    client._handlers['StatusNotification']({ evseId: 1, connectorId: 1, connectorStatus: 'Occupied', timestamp: TS });
    await new Promise((r) => setImmediate(r));
    expect(client.call).not.toHaveBeenCalledWith('RequestStartTransaction', expect.anything());
    expect(mockDb.createIdTag).not.toHaveBeenCalled();
  });
});
