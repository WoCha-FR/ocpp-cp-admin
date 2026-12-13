'use strict';

const configMock = {
  ocpp: {
    strictMode: true,
    callTimeoutSeconds: 60,
    autoAddUnknownChargepoints: false,
    pendingUnknownChargepoints: false,
  },
  notifs: {
    refusedCooldownMinutes: 60,
    authRejectThreshold: 3,
    authRejectWindowMinutes: 5,
    flapWindowMinutes: 2,
    flapThreshold: 4,
  },
};

// Dossier de config pointé par le test de révocation (revoked.json) ; inexistant par défaut
let mockConfigDir = '/nonexistent-cpadmin-config';
jest.mock('../../src/config', () => ({
  getConfig: jest.fn(() => configMock),
  getConfigDir: jest.fn(() => mockConfigDir),
}));

jest.mock('../../src/logger', () => ({
  scope: () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
    silly: jest.fn(),
  }),
}));

const mockDb = {
  getChargepointByIdentity: jest.fn(),
  getChargepointById: jest.fn(),
  updateChargepointByIdentity: jest.fn(),
  getTransactions: jest.fn(() => []),
  stopTransaction: jest.fn(),
  getInitialChargepointConfigByKey: jest.fn(),
  getChargepointConfigByKey: jest.fn(),
  getInitialChargepointVariableByKey: jest.fn(),
  getChargepointVariableByKey: jest.fn(),
  addOcppMessage: jest.fn(),
  getExpiredActiveReservations: jest.fn(() => []),
  updateReservationStatus: jest.fn(),
  resetConnectorsByChargepoint: jest.fn(),
  insertErrorEvent: jest.fn(),
  getIdTagByTag: jest.fn(() => null),
  resetChargepointInitialized: jest.fn(),
  clearChargingProfilesByFilter: jest.fn(),
  remapConnectorsForProtocol: jest.fn(),
};

jest.mock('../../src/database', () => mockDb);

const mockNotifications = { emit: jest.fn().mockResolvedValue(undefined) };
jest.mock('../../src/notifications', () => mockNotifications);

jest.mock('ocpp-rpc', () => {
  const { EventEmitter } = require('events');
  class MockRPCServer extends EventEmitter {
    constructor() {
      super();
      this._authFn = null;
    }
    auth(fn) {
      this._authFn = fn;
    }
  }
  return {
    RPCServer: MockRPCServer,
    createRPCError: (code) => {
      const e = new Error(code);
      e.rpcCode = code;
      return e;
    },
  };
});

jest.mock('bcryptjs', () => ({ compareSync: jest.fn(() => true) }));

// Adresse annoncée par le PROXY protocol (port WSS derrière Traefik en passthrough)
const mockGetProxiedAddress = jest.fn(() => null);
jest.mock('../../src/proxyProtocol', () => ({
  getProxiedAddress: (...args) => mockGetProxiedAddress(...args),
}));

const ocppCommon = require('../../src/ocpp-common');

beforeEach(() => {
  jest.clearAllMocks();
  ocppCommon.getConnectedClients().clear();
});

// ── broadcast ──
describe('ocpp-common — broadcast', () => {
  it('does nothing before setBroadcast is called', () => {
    expect(() => ocppCommon.broadcast('test', {})).not.toThrow();
  });

  it('calls the registered fn with serialized payload and null siteId', () => {
    const fn = jest.fn();
    ocppCommon.setBroadcast(fn);
    ocppCommon.broadcast('event', { x: 1 });
    expect(fn).toHaveBeenCalledWith(JSON.stringify({ type: 'event', data: { x: 1 } }), null);
  });

  it('passes siteId as second argument to the registered fn', () => {
    const fn = jest.fn();
    ocppCommon.setBroadcast(fn);
    ocppCommon.broadcast('event', { x: 1 }, 42);
    expect(fn).toHaveBeenCalledWith(JSON.stringify({ type: 'event', data: { x: 1 } }), 42);
  });
});

// ── getConnectedClients ──
describe('ocpp-common — getConnectedClients', () => {
  it('returns a Map', () => {
    expect(ocppCommon.getConnectedClients()).toBeInstanceOf(Map);
  });
});

// ── createOCPPServerBase auth validation ──
describe('ocpp-common — createOCPPServerBase auth', () => {
  it('rejects invalid identity format before DB checks', () => {
    const server = ocppCommon.createOCPPServerBase();
    const accept = jest.fn();
    const reject = jest.fn();
    server._authFn(accept, reject, {
      identity: 'cp<script>',
      remoteAddress: '127.0.0.1',
    });
    expect(reject).toHaveBeenCalledWith(400, 'Invalid identity format');
    expect(accept).not.toHaveBeenCalled();
    expect(mockDb.getChargepointByIdentity).not.toHaveBeenCalled();
  });

  it('refuse une borne archivée (identité réservée), même autorisée et sans mot de passe', () => {
    mockDb.getChargepointByIdentity.mockReturnValue({
      authorized: 1,
      password: null,
      archived_at: '2026-06-01T00:00:00.000Z',
    });
    const server = ocppCommon.createOCPPServerBase();
    const accept = jest.fn();
    const reject = jest.fn();
    server._authFn(accept, reject, { identity: 'CPARCH', remoteAddress: '127.0.0.1' });
    expect(reject).toHaveBeenCalledWith(401, 'Charge point archived');
    expect(accept).not.toHaveBeenCalled();
  });
});

// ── SEC-03 : borne inconnue refusée par un administrateur ──
describe('ocpp-common — borne inconnue refusée', () => {
  let ip = 0;
  const attempt = (identity) => {
    const server = ocppCommon.createOCPPServerBase();
    const accept = jest.fn();
    const reject = jest.fn();
    server._authFn(accept, reject, { identity, remoteAddress: `10.3.0.${++ip}` });
    return { accept, reject };
  };
  const pendingNotifs = () =>
    mockNotifications.emit.mock.calls.filter(([type]) => type === 'pending_chargepoint');

  beforeEach(() => {
    configMock.ocpp.pendingUnknownChargepoints = true;
    mockDb.getChargepointByIdentity.mockReturnValue(undefined);
    mockNotifications.emit.mockClear();
  });

  afterEach(() => {
    configMock.ocpp.pendingUnknownChargepoints = false;
  });

  it('une fois refusée, ses tentatives sont rejetées sans revenir en attente ni notifier', () => {
    expect(attempt('CPREFUSED1').reject).toHaveBeenCalledWith(401, 'Charge point pending approval');
    expect(pendingNotifs()).toHaveLength(1);

    ocppCommon.refuseUnknownChargepoint('CPREFUSED1');
    expect(ocppCommon.pendingChargepoints.has('CPREFUSED1')).toBe(false);

    for (let i = 0; i < 3; i++) {
      expect(attempt('CPREFUSED1').reject).toHaveBeenCalledWith(401, 'Charge point refused');
    }
    expect(ocppCommon.pendingChargepoints.has('CPREFUSED1')).toBe(false);
    expect(pendingNotifs()).toHaveLength(1);
  });

  it('créer une borne avec cette identité lève le refus', () => {
    ocppCommon.refuseUnknownChargepoint('CPREFUSED2');
    ocppCommon.clearUnknownChargepoint('CPREFUSED2');
    expect(attempt('CPREFUSED2').reject).toHaveBeenCalledWith(401, 'Charge point pending approval');
  });

  it("le refus ne touche pas une borne enregistrée sous cette identité", () => {
    ocppCommon.refuseUnknownChargepoint('CPREFUSED3');
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 3, authorized: 1, password: null });
    const { accept, reject } = attempt('CPREFUSED3');
    expect(reject).not.toHaveBeenCalledWith(401, 'Charge point refused');
    expect(accept).toHaveBeenCalled();
    ocppCommon.clearUnknownChargepoint('CPREFUSED3');
  });

  it('garde au plus 1000 identités refusées, les plus anciennes oubliées', () => {
    for (let i = 0; i < 1005; i++) ocppCommon.refuseUnknownChargepoint(`CPCAP${i}`);
    expect(ocppCommon.refusedChargepoints.size).toBe(1000);
    expect(ocppCommon.refusedChargepoints.has('CPCAP0')).toBe(false);
    expect(ocppCommon.refusedChargepoints.has('CPCAP1004')).toBe(true);
    ocppCommon.refusedChargepoints.clear();
  });

  it('garde au plus 1000 bornes en attente, les plus anciennes oubliées', () => {
    ocppCommon.pendingChargepoints.clear();
    for (let i = 0; i < 1005; i++) attempt(`CPPEND${i}`);
    expect(ocppCommon.pendingChargepoints.size).toBe(1000);
    expect(ocppCommon.pendingChargepoints.has('CPPEND0')).toBe(false);
    expect(ocppCommon.pendingChargepoints.has('CPPEND1004')).toBe(true);
    // Une borne qui retente passe en fin de liste : elle n'est pas la prochaine oubliée
    attempt('CPPEND5');
    attempt('CPPEND_NEW');
    expect(ocppCommon.pendingChargepoints.has('CPPEND5')).toBe(true);
    expect(ocppCommon.pendingChargepoints.has('CPPEND6')).toBe(false);
    ocppCommon.pendingChargepoints.clear();
  });
});

// ── Fermeture des écrans d'un compte désactivé ou supprimé ──
describe('ocpp-common — closeUiSessions', () => {
  it('délègue à la fonction enregistrée par le serveur web', () => {
    const fn = jest.fn();
    ocppCommon.setUiSessionCloser(fn);
    ocppCommon.closeUiSessions(42);
    expect(fn).toHaveBeenCalledWith(42);
  });
});

// ── getClientIp — résolution IP derrière proxy ──
describe('ocpp-common — getClientIp via trustProxy', () => {
  const CP = { authorized: true, password: null };

  afterEach(() => {
    delete configMock.webui;
  });

  it('retourne remoteAddress quand trustProxy est désactivé, même avec x-forwarded-for', () => {
    configMock.webui = { trustProxy: false };
    mockDb.getChargepointByIdentity.mockReturnValue(CP);
    const server = ocppCommon.createOCPPServerBase();
    const accept = jest.fn();
    const reject = jest.fn();
    server._authFn(accept, reject, {
      identity: 'CP001',
      remoteAddress: '127.0.0.1',
      headers: { 'x-forwarded-for': '1.2.3.4, 172.18.0.1' },
    });
    expect(accept).toHaveBeenCalledWith(expect.objectContaining({ remoteAddress: '127.0.0.1' }));
  });

  it('retourne la première IP de x-forwarded-for quand trustProxy est activé', () => {
    configMock.webui = { trustProxy: true };
    mockDb.getChargepointByIdentity.mockReturnValue(CP);
    const server = ocppCommon.createOCPPServerBase();
    const accept = jest.fn();
    const reject = jest.fn();
    server._authFn(accept, reject, {
      identity: 'CP001',
      remoteAddress: '172.18.0.1',
      headers: { 'x-forwarded-for': '1.2.3.4, 172.18.0.1' },
    });
    expect(accept).toHaveBeenCalledWith(expect.objectContaining({ remoteAddress: '1.2.3.4' }));
  });

  it('retourne x-real-ip quand trustProxy est activé et x-forwarded-for absent', () => {
    configMock.webui = { trustProxy: true };
    mockDb.getChargepointByIdentity.mockReturnValue(CP);
    const server = ocppCommon.createOCPPServerBase();
    const accept = jest.fn();
    const reject = jest.fn();
    server._authFn(accept, reject, {
      identity: 'CP001',
      remoteAddress: '172.18.0.1',
      headers: { 'x-real-ip': '5.6.7.8' },
    });
    expect(accept).toHaveBeenCalledWith(expect.objectContaining({ remoteAddress: '5.6.7.8' }));
  });

  it('retourne l’adresse annoncée par le PROXY protocol, avant x-forwarded-for', () => {
    configMock.webui = { trustProxy: true };
    mockDb.getChargepointByIdentity.mockReturnValue(CP);
    const socket = {};
    mockGetProxiedAddress.mockImplementation((s) => (s === socket ? '203.0.113.7' : null));
    const server = ocppCommon.createOCPPServerBase();
    const accept = jest.fn();
    server._authFn(accept, jest.fn(), {
      identity: 'CP001',
      remoteAddress: '172.18.0.2',
      headers: { 'x-forwarded-for': '1.2.3.4' },
      request: { socket },
    });
    mockGetProxiedAddress.mockImplementation(() => null);
    expect(accept).toHaveBeenCalledWith(expect.objectContaining({ remoteAddress: '203.0.113.7' }));
  });
});

// ── registerHandlersFn / registerCallClientImpl ──
describe('ocpp-common — register helpers', () => {
  it('registers 1.6 and 2.0.1 handler fns without error', () => {
    expect(() => ocppCommon.registerHandlersFn('1.6', jest.fn())).not.toThrow();
    expect(() => ocppCommon.registerHandlersFn('2.0.1', jest.fn())).not.toThrow();
  });

  it('registers 1.6 and 2.0.1 callClient impls without error', () => {
    expect(() => ocppCommon.registerCallClientImpl('1.6', jest.fn())).not.toThrow();
    expect(() => ocppCommon.registerCallClientImpl('2.0.1', jest.fn())).not.toThrow();
  });
});

// ── callClient ──
describe('ocpp-common — callClient', () => {
  it('routes to 1.6 impl', async () => {
    mockDb.getChargepointByIdentity.mockReturnValue({ ocpp_version: '1.6' });
    const impl = jest.fn().mockResolvedValue({ status: 'Accepted' });
    ocppCommon.registerCallClientImpl('1.6', impl);
    const result = await ocppCommon.callClient('CP001', 'Reset', { type: 'Soft' });
    expect(impl).toHaveBeenCalledWith('CP001', 'Reset', { type: 'Soft' });
    expect(result).toEqual({ status: 'Accepted' });
  });

  it('routes to 2.0.1 impl', async () => {
    mockDb.getChargepointByIdentity.mockReturnValue({ ocpp_version: '2.0.1' });
    const impl = jest.fn().mockResolvedValue({ status: 'Accepted' });
    ocppCommon.registerCallClientImpl('2.0.1', impl);
    await ocppCommon.callClient('CP002', 'Reset', {});
    expect(impl).toHaveBeenCalledWith('CP002', 'Reset', {});
  });

  it('throws when 1.6 impl is null', async () => {
    mockDb.getChargepointByIdentity.mockReturnValue({ ocpp_version: '1.6' });
    ocppCommon.registerCallClientImpl('1.6', null);
    await expect(ocppCommon.callClient('CP003', 'Reset', {})).rejects.toThrow(
      'OCPP 1.6 callClient not registered'
    );
  });

  it('throws when 2.0.1 impl is null', async () => {
    mockDb.getChargepointByIdentity.mockReturnValue({ ocpp_version: '2.0.1' });
    ocppCommon.registerCallClientImpl('2.0.1', null);
    await expect(ocppCommon.callClient('CP004', 'Reset', {})).rejects.toThrow(
      'OCPP 2.0.1 callClient not registered'
    );
  });
});

// ── disconnectChargepoint ──
describe('ocpp-common — disconnectChargepoint', () => {
  it('does nothing for unknown identity', () => {
    expect(() => ocppCommon.disconnectChargepoint('GHOST')).not.toThrow();
  });

  it('closes client and stops active transactions', () => {
    const mockClient = { close: jest.fn() };
    ocppCommon.getConnectedClients().set('CP_DISC', mockClient);
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, site_id: 1 });
    mockDb.getTransactions.mockReturnValue([{ transaction_id: 42, meter_start: 100 }]);
    ocppCommon.disconnectChargepoint('CP_DISC');
    expect(mockClient.close).toHaveBeenCalled();
    expect(mockDb.stopTransaction).toHaveBeenCalledWith(1, 42, 100, expect.any(String), 'DeAuthorized', 'server');
  });

  it('closes with meter_start + accumulated energy, not meter_start (0 kWh billed)', () => {
    const mockClient = { close: jest.fn() };
    ocppCommon.getConnectedClients().set('CP_NRJ', mockClient);
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, site_id: 1 });
    mockDb.getTransactions.mockReturnValue([{ transaction_id: 43, meter_start: 100, energy: 2500 }]);
    ocppCommon.disconnectChargepoint('CP_NRJ');
    expect(mockDb.stopTransaction).toHaveBeenCalledWith(1, 43, 2600, expect.any(String), 'DeAuthorized', 'server');
  });

  it('cert_revoked: coupe la session du certificat révoqué sans clore les sessions de charge', () => {
    const mockClient = { close: jest.fn() };
    ocppCommon.getConnectedClients().set('CP_REV', mockClient);
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, site_id: 1 });
    mockDb.getTransactions.mockReturnValue([{ transaction_id: 45, meter_start: 100, energy: 900 }]);
    ocppCommon.disconnectChargepoint('CP_REV', 'cert_revoked');
    expect(mockClient.close).toHaveBeenCalled();
    expect(mockDb.stopTransaction).not.toHaveBeenCalled();
  });

  it('heartbeat_timeout: closes the connection but leaves active transactions open', () => {
    const mockClient = { close: jest.fn() };
    ocppCommon.getConnectedClients().set('CP_HB', mockClient);
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, site_id: 1 });
    mockDb.getTransactions.mockReturnValue([{ transaction_id: 44, meter_start: 100, energy: 900 }]);
    ocppCommon.disconnectChargepoint('CP_HB', 'heartbeat_timeout');
    expect(mockClient.close).toHaveBeenCalled();
    expect(mockDb.stopTransaction).not.toHaveBeenCalled();
    expect(mockClient._disconnectReason).toBe('heartbeat_timeout');
  });

  it('handles client.close() throwing without propagating', () => {
    const mockClient = { close: jest.fn(() => { throw new Error('already closed'); }) };
    ocppCommon.getConnectedClients().set('CP_ERR', mockClient);
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 2 });
    mockDb.getTransactions.mockReturnValue([]);
    expect(() => ocppCommon.disconnectChargepoint('CP_ERR')).not.toThrow();
  });
});

// ── trackRepeatedAuthReject ──
describe('ocpp-common — trackRepeatedAuthReject', () => {
  it('does not emit on first rejection', () => {
    ocppCommon.trackRepeatedAuthReject('TAG_A', 'CP001', null);
    expect(mockNotifications.emit).not.toHaveBeenCalled();
  });

  it('does not emit below threshold', () => {
    ocppCommon.trackRepeatedAuthReject('TAG_B', 'CP001', null);
    ocppCommon.trackRepeatedAuthReject('TAG_B', 'CP001', null);
    expect(mockNotifications.emit).not.toHaveBeenCalled();
  });

  it('emits repeated_auth_rejected on threshold (3)', () => {
    const cp = { cpname: 'TestCP', site_id: 10, site_name: 'Site A' };
    ocppCommon.trackRepeatedAuthReject('TAG_C', 'CP001', cp);
    ocppCommon.trackRepeatedAuthReject('TAG_C', 'CP001', cp);
    ocppCommon.trackRepeatedAuthReject('TAG_C', 'CP001', cp);
    expect(mockNotifications.emit).toHaveBeenCalledWith(
      'repeated_auth_rejected',
      expect.objectContaining({ id_tag: 'TAG_C', count: 3 }),
      expect.any(Object)
    );
  });
});

// ── startHeartbeatWatchdog / stopHeartbeatWatchdog ──
describe('ocpp-common — heartbeat watchdog', () => {
  it('starts and stops without error', () => {
    mockDb.getInitialChargepointConfigByKey.mockReturnValue({ value: '60' });
    mockDb.getChargepointConfigByKey.mockReturnValue(null);
    ocppCommon.startHeartbeatWatchdog();
    expect(() => ocppCommon.stopHeartbeatWatchdog()).not.toThrow();
  });

  it('stopHeartbeatWatchdog is idempotent', () => {
    expect(() => ocppCommon.stopHeartbeatWatchdog()).not.toThrow();
    expect(() => ocppCommon.stopHeartbeatWatchdog()).not.toThrow();
  });

  it('journalise un EVENT/HeartbeatTimeout dans ocpp_messages avant la déconnexion', async () => {
    jest.useFakeTimers();
    try {
      const mockClient = { close: jest.fn() };
      ocppCommon.getConnectedClients().set('CP_HB_TIMEOUT', mockClient);
      mockDb.getInitialChargepointConfigByKey.mockReturnValue({ value: '60' });
      mockDb.getChargepointConfigByKey.mockReturnValue(null);
      mockDb.getChargepointByIdentity.mockReturnValue({
        id: 7,
        site_id: 3,
        cpname: 'CP HB',
        site_name: 'Site',
        ocpp_version: '1.6',
        last_heartbeat: new Date(Date.now() - 200000).toISOString(),
      });

      ocppCommon.startHeartbeatWatchdog();
      await jest.advanceTimersByTimeAsync(60000);

      expect(mockDb.addOcppMessage).toHaveBeenCalledWith(
        7,
        'system',
        'EVENT',
        'HeartbeatTimeout',
        expect.objectContaining({ seconds_elapsed: expect.any(Number), limit_seconds: 120 })
      );
    } finally {
      ocppCommon.stopHeartbeatWatchdog();
      ocppCommon.getConnectedClients().delete('CP_HB_TIMEOUT');
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });

  it('L2 — borne 2.0.1 : utilise OCPPCommCtrlr.HeartbeatInterval, pas la clé 1.6', async () => {
    jest.useFakeTimers();
    try {
      mockDb.addOcppMessage.mockClear();
      const mockClient = { close: jest.fn() };
      ocppCommon.getConnectedClients().set('CP_HB_201', mockClient);
      // Clé 1.6 à 60 s (limite 120 s) mais variable 2.0.1 à 900 s (limite 1800 s)
      mockDb.getInitialChargepointConfigByKey.mockReturnValue({ value: '60' });
      mockDb.getChargepointConfigByKey.mockReturnValue(null);
      mockDb.getInitialChargepointVariableByKey.mockReturnValue({ value: '900' });
      mockDb.getChargepointVariableByKey.mockReturnValue(null);
      mockDb.getChargepointByIdentity.mockReturnValue({
        id: 9,
        site_id: 3,
        ocpp_version: '2.0.1',
        last_heartbeat: new Date(Date.now() - 600000).toISOString(), // 10 min
      });

      ocppCommon.startHeartbeatWatchdog();
      await jest.advanceTimersByTimeAsync(60000);

      expect(mockDb.getChargepointVariableByKey).toHaveBeenCalledWith(
        9,
        'OCPPCommCtrlr',
        'HeartbeatInterval'
      );
      expect(mockClient.close).not.toHaveBeenCalled();
      expect(mockDb.addOcppMessage.mock.calls.filter((c) => c[3] === 'HeartbeatTimeout')).toHaveLength(0);
    } finally {
      ocppCommon.stopHeartbeatWatchdog();
      ocppCommon.getConnectedClients().delete('CP_HB_201');
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });

  // Intervalle 0 (la borne choisit) ou valeur non numérique : timeout = 0 / NaN ne doit
  // ni déconnecter immédiatement une borne saine, ni la rendre invisible au watchdog
  describe.each([
    ['0 (pas d\'intervalle imposé)', { value: '0' }, null, 0],
    ['non numérique → repli 300 s', { value: 'abc' }, null, 600],
  ])('intervalle global %s', (_label, globalCfg, cpCfg, expectedLimit) => {
    it(expectedLimit === 0 ? 'ne surveille pas la borne' : `utilise limit_seconds=${expectedLimit}`, async () => {
      jest.useFakeTimers();
      try {
        mockDb.addOcppMessage.mockClear();
        const mockClient = { close: jest.fn() };
        ocppCommon.getConnectedClients().set('CP_HB_ZERO', mockClient);
        mockDb.getInitialChargepointConfigByKey.mockReturnValue(globalCfg);
        mockDb.getChargepointConfigByKey.mockReturnValue(cpCfg);
        mockDb.getChargepointByIdentity.mockReturnValue({
          id: 8,
          site_id: 3,
          ocpp_version: '1.6',
          last_heartbeat: new Date(Date.now() - 700000).toISOString(),
        });

        ocppCommon.startHeartbeatWatchdog();
        await jest.advanceTimersByTimeAsync(60000);

        const timeouts = mockDb.addOcppMessage.mock.calls.filter((c) => c[3] === 'HeartbeatTimeout');
        if (expectedLimit === 0) {
          expect(timeouts).toHaveLength(0);
          expect(mockClient.close).not.toHaveBeenCalled();
        } else {
          expect(timeouts).toHaveLength(1);
          expect(timeouts[0][4]).toMatchObject({ limit_seconds: expectedLimit });
        }
      } finally {
        ocppCommon.stopHeartbeatWatchdog();
        ocppCommon.getConnectedClients().delete('CP_HB_ZERO');
        jest.clearAllTimers();
        jest.useRealTimers();
      }
    });
  });
});

// ── startReservationCleanupWatchdog / stopReservationCleanupWatchdog ──
describe('ocpp-common — reservation cleanup watchdog', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockDb.getExpiredActiveReservations.mockReturnValue([]);
  });

  afterEach(() => {
    ocppCommon.stopReservationCleanupWatchdog();
    jest.useRealTimers();
  });

  it('starts and stops without error', () => {
    ocppCommon.startReservationCleanupWatchdog();
    expect(() => ocppCommon.stopReservationCleanupWatchdog()).not.toThrow();
  });

  it('stopReservationCleanupWatchdog is idempotent', () => {
    expect(() => ocppCommon.stopReservationCleanupWatchdog()).not.toThrow();
    expect(() => ocppCommon.stopReservationCleanupWatchdog()).not.toThrow();
  });

  it('sends CancelReservation and marks Expired when chargepoint is connected', async () => {
    const reservation = { id: 7, reservation_id: 42, chargepoint_id: 99, identity: 'CP-CLEANUP' };
    mockDb.getExpiredActiveReservations.mockReturnValue([reservation]);
    mockDb.getChargepointByIdentity.mockReturnValue({ ocpp_version: '1.6' });
    const impl = jest.fn().mockResolvedValue({ status: 'Accepted' });
    ocppCommon.registerCallClientImpl('1.6', impl);
    ocppCommon.getConnectedClients().set('CP-CLEANUP', {});

    ocppCommon.startReservationCleanupWatchdog();
    await jest.advanceTimersByTimeAsync(60000);

    expect(impl).toHaveBeenCalledWith('CP-CLEANUP', 'CancelReservation', { reservationId: 42 });
    expect(mockDb.updateReservationStatus).toHaveBeenCalledWith(7, 'Expired');
  });

  it('M4 — CancelReservation Rejected (réservation déjà libérée par la borne) : marquée Expired, sans nouvel envoi', async () => {
    const reservation = { id: 8, reservation_id: 43, chargepoint_id: 99, identity: 'CP-CLEANUP' };
    // La réservation n'est renvoyée qu'une fois : marquée Expired, elle sort de la liste
    mockDb.getExpiredActiveReservations.mockReturnValueOnce([reservation]).mockReturnValue([]);
    mockDb.getChargepointByIdentity.mockReturnValue({ ocpp_version: '1.6' });
    const impl = jest.fn().mockResolvedValue({ status: 'Rejected' });
    ocppCommon.registerCallClientImpl('1.6', impl);
    ocppCommon.getConnectedClients().set('CP-CLEANUP', {});

    ocppCommon.startReservationCleanupWatchdog();
    await jest.advanceTimersByTimeAsync(60000);
    expect(mockDb.updateReservationStatus).toHaveBeenCalledWith(8, 'Expired');

    await jest.advanceTimersByTimeAsync(120000);
    expect(impl).toHaveBeenCalledTimes(1);
  });

  it("reste à traiter si l'appel échoue (borne injoignable) : nouvel essai à la minute suivante", async () => {
    const reservation = { id: 10, reservation_id: 45, chargepoint_id: 99, identity: 'CP-CLEANUP' };
    mockDb.getExpiredActiveReservations.mockReturnValue([reservation]);
    mockDb.getChargepointByIdentity.mockReturnValue({ ocpp_version: '1.6' });
    ocppCommon.registerCallClientImpl('1.6', jest.fn().mockRejectedValue(new Error('timeout')));
    ocppCommon.getConnectedClients().set('CP-CLEANUP', {});

    ocppCommon.startReservationCleanupWatchdog();
    await jest.advanceTimersByTimeAsync(60000);

    expect(mockDb.updateReservationStatus).not.toHaveBeenCalled();
  });

  it('skips offline chargepoints without calling callClient', async () => {
    const reservation = { id: 9, reservation_id: 44, chargepoint_id: 99, identity: 'CP-OFFLINE' };
    mockDb.getExpiredActiveReservations.mockReturnValue([reservation]);
    const impl = jest.fn();
    ocppCommon.registerCallClientImpl('1.6', impl);

    ocppCommon.startReservationCleanupWatchdog();
    await jest.advanceTimersByTimeAsync(60000);

    expect(impl).not.toHaveBeenCalled();
    expect(mockDb.updateReservationStatus).not.toHaveBeenCalled();
  });

  it('swallows callClient errors without crashing the interval', async () => {
    const reservation = { id: 10, reservation_id: 45, chargepoint_id: 99, identity: 'CP-ERR' };
    mockDb.getExpiredActiveReservations.mockReturnValue([reservation]);
    mockDb.getChargepointByIdentity.mockReturnValue({ ocpp_version: '1.6' });
    const impl = jest.fn().mockRejectedValue(new Error('network timeout'));
    ocppCommon.registerCallClientImpl('1.6', impl);
    ocppCommon.getConnectedClients().set('CP-ERR', {});

    ocppCommon.startReservationCleanupWatchdog();
    await expect(jest.advanceTimersByTimeAsync(60000)).resolves.not.toThrow();
    expect(mockDb.updateReservationStatus).not.toHaveBeenCalled();
  });

  it('broadcasts reservation_updated on successful cancel', async () => {
    const fn = jest.fn();
    ocppCommon.setBroadcast(fn);
    const reservation = { id: 11, reservation_id: 46, chargepoint_id: 55, identity: 'CP-BCAST' };
    mockDb.getExpiredActiveReservations.mockReturnValue([reservation]);
    mockDb.getChargepointByIdentity.mockReturnValue({ ocpp_version: '1.6' });
    ocppCommon.registerCallClientImpl('1.6', jest.fn().mockResolvedValue({ status: 'Accepted' }));
    ocppCommon.getConnectedClients().set('CP-BCAST', {});

    ocppCommon.startReservationCleanupWatchdog();
    await jest.advanceTimersByTimeAsync(60000);

    expect(fn).toHaveBeenCalledWith(
      JSON.stringify({ type: 'reservation_updated', data: { chargepoint_id: 55 } }),
      null
    );
  });
});

// ── pendingChargepoints ──
describe('ocpp-common — pendingChargepoints', () => {
  it('is exported as a Map', () => {
    expect(ocppCommon.pendingChargepoints).toBeInstanceOf(Map);
  });
});

// ── pendingRemoteStarts ──
describe('ocpp-common — pendingRemoteStarts', () => {
  it('is exported as a Map', () => {
    expect(ocppCommon.pendingRemoteStarts).toBeInstanceOf(Map);
  });
});

// ── connexion chargepoint — ocpp_version ──
describe('ocpp-common — connexion chargepoint — ocpp_version', () => {
  const { EventEmitter } = require('events');

  function makeVersionedClient(identity, protocol) {
    const client = new EventEmitter();
    client.identity = identity;
    client.session = { remoteAddress: '1.2.3.4' };
    client.protocol = protocol;
    client.close = jest.fn();
    client.handle = jest.fn();
    return client;
  }

  beforeEach(() => {
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, site_id: 1 });
    ocppCommon.registerHandlersFn('1.6', jest.fn());
    ocppCommon.registerHandlersFn('2.0.1', jest.fn());
  });

  it('appelle updateChargepointByIdentity avec ocpp_version="2.0.1" pour un client ocpp2.0.1', () => {
    const server = ocppCommon.createOCPPServerBase();
    const client = makeVersionedClient('CP201-CONN', 'ocpp2.0.1');
    server.emit('client', client);
    expect(mockDb.updateChargepointByIdentity).toHaveBeenCalledWith(
      'CP201-CONN',
      expect.objectContaining({ ocpp_version: '2.0.1' })
    );
  });

  it('appelle updateChargepointByIdentity avec ocpp_version="1.6" pour un client ocpp1.6', () => {
    const server = ocppCommon.createOCPPServerBase();
    const client = makeVersionedClient('CP16-CONN', 'ocpp1.6');
    server.emit('client', client);
    expect(mockDb.updateChargepointByIdentity).toHaveBeenCalledWith(
      'CP16-CONN',
      expect.objectContaining({ ocpp_version: '1.6' })
    );
  });

  it('fallback sur ocpp_version="1.6" pour un protocole inconnu', () => {
    const server = ocppCommon.createOCPPServerBase();
    const client = makeVersionedClient('CP-UNK-CONN', 'unknown');
    server.emit('client', client);
    expect(mockDb.updateChargepointByIdentity).toHaveBeenCalledWith(
      'CP-UNK-CONN',
      expect.objectContaining({ ocpp_version: '1.6' })
    );
  });

  it('journalise un EVENT/Connect dans ocpp_messages à la connexion', () => {
    const server = ocppCommon.createOCPPServerBase();
    const client = makeVersionedClient('CP201-CONN-EVT', 'ocpp2.0.1');
    server.emit('client', client);
    expect(mockDb.addOcppMessage).toHaveBeenCalledWith(
      1,
      'system',
      'EVENT',
      'Connect',
      expect.objectContaining({ ocpp_version: '2.0.1' })
    );
  });
});

// ── changement de protocole OCPP ──
describe('ocpp-common — changement de protocole OCPP', () => {
  const { EventEmitter } = require('events');

  function makeVersionedClient(identity, protocol) {
    const client = new EventEmitter();
    client.identity = identity;
    client.session = { remoteAddress: '1.2.3.4' };
    client.protocol = protocol;
    client.close = jest.fn();
    client.handle = jest.fn();
    return client;
  }

  beforeEach(() => {
    ocppCommon.registerHandlersFn('1.6', jest.fn());
    ocppCommon.registerHandlersFn('2.0.1', jest.fn());
  });

  it('ferme les transactions actives et reset initialized lors du changement 1.6 → 2.0.1', () => {
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 10, site_id: 1, ocpp_version: '1.6' });
    mockDb.getTransactions.mockReturnValue([
      { transaction_id: '101', meter_start: 5000 },
      { transaction_id: '102', meter_start: 6000 },
    ]);
    const server = ocppCommon.createOCPPServerBase();
    const client = makeVersionedClient('CP-SWITCH', 'ocpp2.0.1');
    server.emit('client', client);

    expect(mockDb.stopTransaction).toHaveBeenCalledTimes(2);
    expect(mockDb.stopTransaction).toHaveBeenCalledWith(10, '101', 5000, expect.any(String), 'PowerLoss', 'server');
    expect(mockDb.stopTransaction).toHaveBeenCalledWith(10, '102', 6000, expect.any(String), 'PowerLoss', 'server');
    expect(mockDb.clearChargingProfilesByFilter).toHaveBeenCalledWith(10, {});
    expect(mockDb.remapConnectorsForProtocol).toHaveBeenCalledWith(10, '2.0.1');
    expect(mockDb.resetChargepointInitialized).toHaveBeenCalledWith(10);
    expect(mockDb.updateChargepointByIdentity).toHaveBeenCalledWith(
      'CP-SWITCH',
      expect.objectContaining({ ocpp_version: '2.0.1' })
    );
  });

  it('ferme les transactions actives et reset initialized lors du changement 2.0.1 → 1.6', () => {
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 11, site_id: 1, ocpp_version: '2.0.1' });
    mockDb.getTransactions.mockReturnValue([{ transaction_id: '201', meter_start: 1000 }]);
    const server = ocppCommon.createOCPPServerBase();
    const client = makeVersionedClient('CP-SWITCH-BACK', 'ocpp1.6');
    server.emit('client', client);

    expect(mockDb.stopTransaction).toHaveBeenCalledWith(11, '201', 1000, expect.any(String), 'PowerLoss', 'server');
    expect(mockDb.clearChargingProfilesByFilter).toHaveBeenCalledWith(11, {});
    expect(mockDb.remapConnectorsForProtocol).toHaveBeenCalledWith(11, '1.6');
    expect(mockDb.resetChargepointInitialized).toHaveBeenCalledWith(11);
  });

  it('ne déclenche rien si le protocole ne change pas (1.6 → 1.6)', () => {
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 12, site_id: 1, ocpp_version: '1.6' });
    const server = ocppCommon.createOCPPServerBase();
    const client = makeVersionedClient('CP-SAME-PROTO', 'ocpp1.6');
    server.emit('client', client);

    expect(mockDb.remapConnectorsForProtocol).not.toHaveBeenCalled();
    expect(mockDb.stopTransaction).not.toHaveBeenCalled();
    expect(mockDb.clearChargingProfilesByFilter).not.toHaveBeenCalled();
    expect(mockDb.resetChargepointInitialized).not.toHaveBeenCalled();
  });

  it('ne déclenche rien si la borne se connecte pour la première fois (ocpp_version null)', () => {
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 13, site_id: 1, ocpp_version: null });
    const server = ocppCommon.createOCPPServerBase();
    const client = makeVersionedClient('CP-FIRST-TIME', 'ocpp2.0.1');
    server.emit('client', client);

    expect(mockDb.stopTransaction).not.toHaveBeenCalled();
    expect(mockDb.clearChargingProfilesByFilter).not.toHaveBeenCalled();
    expect(mockDb.resetChargepointInitialized).not.toHaveBeenCalled();
  });

  it('supprime pendingRemoteStarts lors du changement de protocole', () => {
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 14, site_id: 1, ocpp_version: '1.6' });
    mockDb.getTransactions.mockReturnValue([]);
    ocppCommon.pendingRemoteStarts.set('CP-PENDING', { source: 'remote' });
    const server = ocppCommon.createOCPPServerBase();
    const client = makeVersionedClient('CP-PENDING', 'ocpp2.0.1');
    server.emit('client', client);

    expect(ocppCommon.pendingRemoteStarts.has('CP-PENDING')).toBe(false);
  });
});

// ── période de grâce offline (reconnectGracePeriodSeconds) ──
describe('ocpp-common — période de grâce offline', () => {
  const { EventEmitter } = require('events');

  function makeClient(identity) {
    const client = new EventEmitter();
    client.identity = identity;
    client.session = { remoteAddress: '1.2.3.4' };
    client.protocol = 'ocpp1.6';
    client.close = jest.fn();
    client.handle = jest.fn();
    return client;
  }

  beforeEach(() => {
    jest.useFakeTimers();
    configMock.notifs.reconnectGracePeriodSeconds = 60;
    ocppCommon.registerHandlersFn('1.6', jest.fn());
    mockDb.getChargepointByIdentity.mockReturnValue({
      id: 1,
      cpname: 'Test CP',
      site_id: 10,
      site_name: 'Site Test',
    });
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('émet chargepoint_online immédiatement à la connexion', () => {
    const server = ocppCommon.createOCPPServerBase();
    const client = makeClient('CP_GRACE_ONLINE');

    server.emit('client', client);

    expect(mockNotifications.emit).toHaveBeenCalledWith(
      'chargepoint_online',
      expect.objectContaining({ identity: 'CP_GRACE_ONLINE' }),
      expect.any(Object)
    );
  });

  it("ne déclenche pas la notification offline avant l'expiration de la période de grâce", async () => {
    const server = ocppCommon.createOCPPServerBase();
    const client = makeClient('CP_GRACE_WAIT');
    server.emit('client', client);
    jest.clearAllMocks();

    client.emit('close');

    await jest.advanceTimersByTimeAsync(59000);
    expect(mockNotifications.emit).not.toHaveBeenCalledWith(
      'chargepoint_offline',
      expect.any(Object),
      expect.any(Object)
    );
  });

  it('envoie chargepoint_offline après la période de grâce si la borne reste déconnectée', async () => {
    const server = ocppCommon.createOCPPServerBase();
    const client = makeClient('CP_GRACE_EXPIRE');
    server.emit('client', client);
    jest.clearAllMocks();

    client.emit('close');

    await jest.advanceTimersByTimeAsync(61000);
    expect(mockNotifications.emit).toHaveBeenCalledWith(
      'chargepoint_offline',
      expect.objectContaining({ identity: 'CP_GRACE_EXPIRE' }),
      expect.any(Object)
    );
  });

  it('supprime les notifications offline et online si reconnexion dans la période de grâce', async () => {
    const server = ocppCommon.createOCPPServerBase();
    const client1 = makeClient('CP_GRACE_FAST');
    const client2 = makeClient('CP_GRACE_FAST');
    server.emit('client', client1);
    jest.clearAllMocks();

    client1.emit('close');

    await jest.advanceTimersByTimeAsync(30000);
    server.emit('client', client2);

    await jest.advanceTimersByTimeAsync(40000);

    expect(mockNotifications.emit).not.toHaveBeenCalledWith(
      'chargepoint_offline',
      expect.any(Object),
      expect.any(Object)
    );
    expect(mockNotifications.emit).not.toHaveBeenCalledWith(
      'chargepoint_online',
      expect.any(Object),
      expect.any(Object)
    );
  });

  it('émet chargepoint_online si la borne se reconnecte après la période de grâce', async () => {
    const server = ocppCommon.createOCPPServerBase();
    const client1 = makeClient('CP_GRACE_LATE');
    const client2 = makeClient('CP_GRACE_LATE');
    server.emit('client', client1);
    jest.clearAllMocks();

    client1.emit('close');

    await jest.advanceTimersByTimeAsync(61000);
    jest.clearAllMocks();

    server.emit('client', client2);
    expect(mockNotifications.emit).toHaveBeenCalledWith(
      'chargepoint_online',
      expect.objectContaining({ identity: 'CP_GRACE_LATE' }),
      expect.any(Object)
    );
  });

  it("n'envoie pas de notification offline si la déconnexion est due à heartbeat_timeout", async () => {
    const server = ocppCommon.createOCPPServerBase();
    const client = makeClient('CP_GRACE_HBT');
    server.emit('client', client);
    jest.clearAllMocks();

    client._disconnectReason = 'heartbeat_timeout';
    client.emit('close');

    await jest.advanceTimersByTimeAsync(120000);
    expect(mockNotifications.emit).not.toHaveBeenCalledWith(
      'chargepoint_offline',
      expect.any(Object),
      expect.any(Object)
    );
  });

  it.each(['archived', 'identity_changed'])(
    "déconnexion voulue (%s) : ni notification offline ni événement d'erreur",
    async (reason) => {
      const server = ocppCommon.createOCPPServerBase();
      const client = makeClient(`CP_GRACE_${reason.toUpperCase()}`);
      server.emit('client', client);
      jest.clearAllMocks();

      client._disconnectReason = reason;
      client.emit('close');

      await jest.advanceTimersByTimeAsync(120000);
      expect(mockNotifications.emit).not.toHaveBeenCalledWith(
        'chargepoint_offline',
        expect.any(Object),
        expect.any(Object)
      );
      expect(mockDb.insertErrorEvent).not.toHaveBeenCalled();
    }
  );

  it('journalise un EVENT/Disconnect immédiatement à la fermeture, sans attendre la période de grâce', () => {
    const server = ocppCommon.createOCPPServerBase();
    const client = makeClient('CP_GRACE_DISCONNECT_EVT');
    server.emit('client', client);
    jest.clearAllMocks();

    client.emit('close');

    expect(mockDb.addOcppMessage).toHaveBeenCalledWith(
      1,
      'system',
      'EVENT',
      'Disconnect',
      expect.objectContaining({ reason: null })
    );
  });

  it("journalise le reason='heartbeat_timeout' dans le payload Disconnect", () => {
    const server = ocppCommon.createOCPPServerBase();
    const client = makeClient('CP_GRACE_DISCONNECT_HBT');
    server.emit('client', client);
    jest.clearAllMocks();

    client._disconnectReason = 'heartbeat_timeout';
    client.emit('close');

    expect(mockDb.addOcppMessage).toHaveBeenCalledWith(
      1,
      'system',
      'EVENT',
      'Disconnect',
      expect.objectContaining({ reason: 'heartbeat_timeout' })
    );
  });
});

// ── Reconnexions en boucle (flapping) ──
// SEC-19 : seules les reconnexions par-dessus une connexion encore ouverte étaient comptées ; une
// borne qui se reconnecte en boucle avec des fermetures propres n'était jamais signalée.
describe('ocpp-common — reconnexions en boucle (flapping)', () => {
  const { EventEmitter } = require('events');

  function makeClient(identity) {
    const client = new EventEmitter();
    client.identity = identity;
    client.session = { remoteAddress: '1.2.3.4' };
    client.protocol = 'ocpp1.6';
    client.close = jest.fn();
    client.handle = jest.fn();
    return client;
  }

  const flapNotifs = () =>
    mockNotifications.emit.mock.calls.filter(([type]) => type === 'identity_flapping');

  // n connexions de la même identité, chacune fermée proprement avant la suivante
  async function cleanCycles(server, identity, n, gapMs = 10_000) {
    const clients = [];
    for (let i = 0; i < n; i++) {
      const c = makeClient(identity);
      server.emit('client', c);
      clients.push(c);
      c.emit('close');
      await jest.advanceTimersByTimeAsync(gapMs);
    }
    return clients;
  }

  beforeEach(() => {
    jest.useFakeTimers();
    ocppCommon.registerHandlersFn('1.6', jest.fn());
    mockDb.getChargepointByIdentity.mockReturnValue({ id: 1, site_id: 10, site_name: 'Site' });
    mockNotifications.emit.mockClear();
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('signale 4 connexions fermées proprement en moins de 2 minutes, une seule fois, sans couper', async () => {
    const server = ocppCommon.createOCPPServerBase();
    const clients = await cleanCycles(server, 'CP_FLAP_CLEAN', 5);
    expect(flapNotifs()).toHaveLength(1);
    expect(flapNotifs()[0][1]).toMatchObject({ identity: 'CP_FLAP_CLEAN', count: 4 });
    expect(flapNotifs()[0][2]).toEqual({ siteId: 10 });
    expect(clients.every((c) => c.close.mock.calls.length === 0)).toBe(true);
  });

  it('ne signale rien sous le seuil (3 connexions)', async () => {
    const server = ocppCommon.createOCPPServerBase();
    await cleanCycles(server, 'CP_FLAP_THREE', 3);
    expect(flapNotifs()).toHaveLength(0);
  });

  it('ne signale rien si les connexions sont espacées au-delà de la fenêtre', async () => {
    const server = ocppCommon.createOCPPServerBase();
    await cleanCycles(server, 'CP_FLAP_SLOW', 4, 50_000);
    expect(flapNotifs()).toHaveLength(0);
  });

  it('reconnexions par-dessus une connexion encore ouverte : la 4e est refusée', () => {
    const server = ocppCommon.createOCPPServerBase();
    const clients = [1, 2, 3, 4].map(() => makeClient('CP_FLAP_OVERLAP'));
    clients.forEach((c) => server.emit('client', c));
    expect(flapNotifs()).toHaveLength(1);
    expect(clients[3].close).toHaveBeenCalled();
    expect(clients[2].close).not.toHaveBeenCalled();
  });
});

// ── remoteStopTransaction ──
describe('ocpp-common — remoteStopTransaction', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('calls RequestStopTransaction with string transactionId for 2.0.1', async () => {
    mockDb.getChargepointByIdentity.mockReturnValue({ ocpp_version: '2.0.1' });
    const impl = jest.fn().mockResolvedValue({ status: 'Accepted' });
    ocppCommon.registerCallClientImpl('2.0.1', impl);

    await ocppCommon.remoteStopTransaction('CP001', 'TX-STRING-001');

    expect(impl).toHaveBeenCalledWith('CP001', 'RequestStopTransaction', { transactionId: 'TX-STRING-001' });
  });

  it('keeps transactionId as string (not coerced to Number) for 2.0.1', async () => {
    mockDb.getChargepointByIdentity.mockReturnValue({ ocpp_version: '2.0.1' });
    const impl = jest.fn().mockResolvedValue({ status: 'Accepted' });
    ocppCommon.registerCallClientImpl('2.0.1', impl);

    await ocppCommon.remoteStopTransaction('CP001', 'TX-ABC-123');

    const [, , params] = impl.mock.calls[0];
    expect(typeof params.transactionId).toBe('string');
    expect(params.transactionId).toBe('TX-ABC-123');
  });

  it('calls RemoteStopTransaction with Number transactionId for 1.6', async () => {
    mockDb.getChargepointByIdentity.mockReturnValue({ ocpp_version: '1.6' });
    const impl = jest.fn().mockResolvedValue({ status: 'Accepted' });
    ocppCommon.registerCallClientImpl('1.6', impl);

    await ocppCommon.remoteStopTransaction('CP001', '42');

    expect(impl).toHaveBeenCalledWith('CP001', 'RemoteStopTransaction', { transactionId: 42 });
  });
});

// ── remoteStartTransaction ──
describe('ocpp-common — createTlsClientErrorHandler', () => {
  it('logge un warn avec l\'adresse distante, le code et le message', () => {
    const log = { warn: jest.fn() };
    const handler = ocppCommon.createTlsClientErrorHandler(log);
    const err = Object.assign(new Error('tlsv1 alert unknown ca'), {
      code: 'ERR_SSL_TLSV1_ALERT_UNKNOWN_CA',
    });
    handler(err, { remoteAddress: '10.42.10.50', remotePort: 51234 });
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith(
      'WSS TLS handshake failed from 10.42.10.50:51234: ERR_SSL_TLSV1_ALERT_UNKNOWN_CA - tlsv1 alert unknown ca'
    );
  });

  it('supporte une erreur sans code et un socket sans adresse', () => {
    const log = { warn: jest.fn() };
    const handler = ocppCommon.createTlsClientErrorHandler(log);
    handler(new Error('socket hang up'), {});
    expect(log.warn).toHaveBeenCalledWith('WSS TLS handshake failed from unknown: socket hang up');
  });
});

// ── mTLS vérifié : le mot de passe Basic Auth n'est ni exigé ni contrôlé ──
describe('ocpp-common — mTLS vérifié et mot de passe', () => {
  const PROTOCOLS = ['ocpp2.0.1', 'ocpp1.6'];

  const mtlsSocket = (cn, authorized = true) => ({
    getPeerCertificate: () => ({ subject: { CN: cn } }),
    authorized,
  });

  // IP distincte par connexion : le rate limit par IP est partagé entre les tests du fichier
  let ipCounter = 0;
  function connect({
    identity,
    dbPassword,
    sentPassword,
    socket,
    protocol = 'ocpp1.6',
    isWSS = true,
  }) {
    mockDb.getChargepointByIdentity.mockReturnValue({ authorized: true, password: dbPassword });
    const server = ocppCommon.createOCPPServerBase({ protocols: PROTOCOLS, isWSS });
    const accept = jest.fn();
    const reject = jest.fn();
    server._authFn(accept, reject, {
      identity,
      remoteAddress: `10.30.0.${++ipCounter}`,
      protocols: new Set([protocol]),
      password: sentPassword ? Buffer.from(sentPassword) : undefined,
      request: { socket },
    });
    return { accept, reject };
  }

  beforeEach(() => {
    configMock.ocpp.v16 = { enforceSecurityProfile: true };
    configMock.ocpp.v201 = { enforceSecurityProfile: true };
  });

  afterEach(() => {
    delete configMock.ocpp.v16;
    delete configMock.ocpp.v201;
  });

  it.each([
    ['sans mot de passe envoyé ni en BDD', null, undefined],
    ["mot de passe envoyé alors qu'aucun n'est en BDD", null, 'stale-pass'],
    ['mot de passe en BDD mais non envoyé (borne passée au profil 3)', 'hash', undefined],
    ["mot de passe envoyé erroné alors qu'un est en BDD", 'hash', 'wrong-pass'],
  ])('accepte un certificat vérifié %s', (_label, dbPassword, sentPassword) => {
    const { accept, reject } = connect({
      identity: 'CP16-MTLS-PW',
      dbPassword,
      sentPassword,
      socket: mtlsSocket('CP16-MTLS-PW'),
    });
    expect(reject).not.toHaveBeenCalled();
    expect(accept).toHaveBeenCalledWith(expect.objectContaining({ identity: 'CP16-MTLS-PW' }));
  });

  it('accepte aussi en OCPP 2.0.1 avec mot de passe résiduel', () => {
    const { accept, reject } = connect({
      identity: 'CP201-MTLS-PW',
      dbPassword: null,
      sentPassword: 'stale-pass',
      socket: mtlsSocket('CP201-MTLS-PW'),
      protocol: 'ocpp2.0.1',
    });
    expect(reject).not.toHaveBeenCalled();
    expect(accept).toHaveBeenCalled();
  });

  it("continue de contrôler le mot de passe si le certificat n'est pas vérifié (profil 2)", () => {
    const { accept, reject } = connect({
      identity: 'CP16-NOVERIF',
      dbPassword: null,
      sentPassword: 'stale-pass',
      socket: mtlsSocket('CP16-NOVERIF', false),
    });
    expect(reject).toHaveBeenCalledWith(401, 'Password not expected');
    expect(accept).not.toHaveBeenCalled();
  });

  it("continue de contrôler le mot de passe si le CN ne correspond pas à l'identity", () => {
    const { accept, reject } = connect({
      identity: 'CP16-CNMISMATCH',
      dbPassword: 'hash',
      sentPassword: undefined,
      socket: mtlsSocket('SOME-OTHER-CP'),
    });
    expect(reject).toHaveBeenCalled();
    expect(accept).not.toHaveBeenCalled();
  });

  it('exige toujours le mot de passe en WS (sans TLS) quand un mot de passe existe en BDD', () => {
    const { accept, reject } = connect({
      identity: 'CP16-WS-PW',
      dbPassword: 'hash',
      sentPassword: undefined,
      socket: undefined,
      isWSS: false,
    });
    expect(reject).toHaveBeenCalled();
    expect(accept).not.toHaveBeenCalled();
  });
});

describe('ocpp-common — diagnostic des refus de profil de sécurité', () => {
  const certSocket = (peer, extra = {}) => ({
    getPeerCertificate: () => peer,
    authorized: true,
    ...extra,
  });
  const goodPeer = {
    subject: { CN: 'CP-A' },
    issuer: { CN: 'OCPP-CP-Admin Local CA' },
    serialNumber: '01',
    fingerprint256: 'AA:BB',
    valid_from: 'Jan  1 00:00:00 2026 GMT',
    valid_to: 'Jan  1 00:00:00 2031 GMT',
  };

  it('describeClientCert : aucun certificat présenté', () => {
    expect(ocppCommon.describeClientCert(certSocket({}), 'CP-A')).toEqual({ present: false });
    expect(ocppCommon.describeClientCert(null, 'CP-A')).toEqual({ present: false });
  });

  it('describeClientCert : certificat valide et CN conforme', () => {
    const d = ocppCommon.describeClientCert(certSocket(goodPeer), 'CP-A');
    expect(d).toMatchObject({
      present: true,
      subjectCN: 'CP-A',
      issuerCN: 'OCPP-CP-Admin Local CA',
      tlsAuthorized: true,
      tlsAuthorizationError: null,
      cnMatchesIdentity: true,
    });
  });

  it('describeClientCert : remonte authorizationError et CN différent', () => {
    const d = ocppCommon.describeClientCert(
      certSocket(goodPeer, { authorized: false, authorizationError: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }),
      'CP-B'
    );
    expect(d.tlsAuthorized).toBe(false);
    expect(d.tlsAuthorizationError).toBe('UNABLE_TO_VERIFY_LEAF_SIGNATURE');
    expect(d.cnMatchesIdentity).toBe(false);
  });

  describe('chaîne de certificats client', () => {
    const makeCert = (cn, issuerCn, raw) => ({
      subject: { CN: cn },
      issuer: { CN: issuerCn },
      serialNumber: `SER-${cn}`,
      fingerprint256: `FP-${cn}`,
      raw: Buffer.from(raw),
    });
    const chainSocket = (leaf) => ({ getPeerCertificate: () => leaf });

    it('renvoie la feuille seule quand la borne n\'envoie pas la CA', () => {
      const chain = ocppCommon.describeClientCertChain(
        chainSocket(makeCert('CP-A', 'Autel CA', 'leaf-der'))
      );
      expect(chain).toHaveLength(1);
      expect(chain[0]).toMatchObject({ subjectCN: 'CP-A', issuerCN: 'Autel CA', selfSigned: false });
      expect(chain[0].pem).toMatch(/^-----BEGIN CERTIFICATE-----\n.+\n-----END CERTIFICATE-----$/s);
      expect(ocppCommon.formatClientCertChain(chain)).toMatch(
        /only the leaf was presented: the issuing CA "Autel CA" was not sent/
      );
    });

    it('suit les émetteurs jusqu\'à la racine auto-signée', () => {
      const root = makeCert('Root', 'Root', 'root-der');
      root.issuerCertificate = root;
      const inter = makeCert('Inter', 'Root', 'inter-der');
      inter.issuerCertificate = root;
      const leaf = makeCert('CP-A', 'Inter', 'leaf-der');
      leaf.issuerCertificate = inter;
      const chain = ocppCommon.describeClientCertChain(chainSocket(leaf));
      expect(chain.map((c) => c.subjectCN)).toEqual(['CP-A', 'Inter', 'Root']);
      expect(chain[2].selfSigned).toBe(true);
      const text = ocppCommon.formatClientCertChain(chain);
      expect(text).toMatch(/client_chain\(3\)=/);
      expect(text).not.toMatch(/only the leaf/);
    });

    it('ne boucle pas sur une chaîne circulaire', () => {
      const a = makeCert('A', 'B', 'a-der');
      const b = makeCert('B', 'A', 'b-der');
      a.issuerCertificate = b;
      b.issuerCertificate = a;
      expect(ocppCommon.describeClientCertChain(chainSocket(a))).toHaveLength(2);
    });

    it('renvoie une liste vide sans certificat ou sans socket', () => {
      expect(ocppCommon.describeClientCertChain(chainSocket({}))).toEqual([]);
      expect(ocppCommon.describeClientCertChain(null)).toEqual([]);
      expect(ocppCommon.formatClientCertChain([])).toBe('client_chain=none');
    });
  });

  const explain = (over) =>
    ocppCommon.explainSecurityProfileRefusal({
      isWSS: true,
      cert: { present: false },
      hasPassword: false,
      caFileConfigured: true,
      identity: 'CP-A',
      ...over,
    });

  it('explain : WS nu sans mot de passe', () => {
    expect(explain({ isWSS: false }).join(' ')).toMatch(/plain WS connection without Basic Auth/);
  });

  it('explain : WSS sans certificat ni mot de passe', () => {
    expect(explain({}).join(' ')).toMatch(/no client certificate received/);
  });

  it('explain : certificat non approuvé et caFile vide → indique la config à corriger', () => {
    const causes = explain({
      cert: {
        present: true,
        tlsAuthorized: false,
        tlsAuthorizationError: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
        cnMatchesIdentity: true,
      },
      caFileConfigured: false,
    }).join(' ');
    expect(causes).toMatch(/not trusted by the server TLS layer \(UNABLE_TO_VERIFY_LEAF_SIGNATURE\)/);
    expect(causes).toMatch(/ocpp\.wss\.caFile is EMPTY/);
  });

  it('explain : certificat approuvé mais CN différent de l\'identity', () => {
    const causes = explain({
      cert: { present: true, tlsAuthorized: true, subjectCN: 'CP-H', cnMatchesIdentity: false },
    });
    expect(causes).toHaveLength(1);
    expect(causes[0]).toMatch(/CN "CP-H" does not match the connection identity "CP-A"/);
  });

  describe('describePasswordAttempt', () => {
    const hs = (protocols) => ({ protocols: new Set(protocols) });

    it('décrit longueur, forme et protocoles sans jamais révéler la valeur', () => {
      const text = ocppCommon.describePasswordAttempt(hs(['ocpp2.0.1', 'ocpp1.6']), 'jeremie88', false);
      expect(text).toBe(
        'transport=WS, password_length=9, password_shape=alphanumeric, offered_protocols=ocpp2.0.1,ocpp1.6'
      );
      expect(text).not.toMatch(/jeremie88/);
    });

    it('reconnaît une forme hexadécimale, des caractères spéciaux et du non-ASCII', () => {
      expect(ocppCommon.describePasswordAttempt(hs([]), 'a1b2c3d4', true)).toMatch(/password_shape=hex/);
      expect(ocppCommon.describePasswordAttempt(hs([]), 'pa$$word!', true)).toMatch(
        /password_shape=contains-special-characters/
      );
      expect(ocppCommon.describePasswordAttempt(hs([]), 'cafépass', true)).toMatch(
        /password_shape=non-ascii/
      );
    });

    it('gère l\'absence de mot de passe et de protocoles', () => {
      expect(ocppCommon.describePasswordAttempt({}, null, true)).toBe(
        'transport=WSS, password_length=0, password_shape=none, offered_protocols=n/a'
      );
      expect(ocppCommon.describePasswordAttempt(hs([]), null, true)).toMatch(/offered_protocols=none/);
    });
  });

  describe('describeAcceptedAuth', () => {
    const accepted = (over) =>
      ocppCommon.describeAcceptedAuth({
        isWSS: true,
        cert: { present: false },
        hasPassword: false,
        caFileConfigured: true,
        identity: 'CP-A',
        ...over,
      });

    it('WS ou WSS avec mot de passe et sans certificat : info basic_auth', () => {
      expect(accepted({ hasPassword: true })).toEqual({
        level: 'info',
        message: 'auth_method=basic_auth',
      });
      expect(accepted({ isWSS: false, hasPassword: true }).level).toBe('info');
    });

    it('sans mot de passe ni certificat (enforcement désactivé) : info auth_method=none', () => {
      const r = accepted({});
      expect(r.level).toBe('info');
      expect(r.message).toMatch(/auth_method=none .*enforcement disabled/);
    });

    it('certificat présenté mais non vérifié, accepté par mot de passe : warn avec les causes', () => {
      const r = accepted({
        hasPassword: true,
        cert: {
          present: true,
          tlsAuthorized: false,
          tlsAuthorizationError: 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
          cnMatchesIdentity: true,
        },
      });
      expect(r.level).toBe('warn');
      expect(r.message).toMatch(/auth_method=basic_auth/);
      expect(r.message).toMatch(/client certificate presented but NOT verified \(mTLS not used\)/);
      expect(r.message).toMatch(/UNABLE_TO_GET_ISSUER_CERT_LOCALLY/);
    });

    it('certificat non vérifié et aucun mot de passe : warn auth_method=none', () => {
      const r = accepted({
        cert: { present: true, tlsAuthorized: true, subjectCN: 'CP-H', cnMatchesIdentity: false },
      });
      expect(r.level).toBe('warn');
      expect(r.message).toMatch(/auth_method=none/);
      expect(r.message).toMatch(/CN "CP-H" does not match/);
    });

    it('WS (sans TLS) n\'émet jamais d\'avertissement de certificat', () => {
      expect(accepted({ isWSS: false, cert: { present: true } }).level).toBe('info');
    });
  });
});

describe('ocpp-common — remoteStartTransaction', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('calls RequestStartTransaction with evseId and idToken object for 2.0.1', async () => {
    mockDb.getChargepointByIdentity.mockReturnValue({ ocpp_version: '2.0.1', site_id: 1 });
    mockDb.getIdTagByTag.mockReturnValue({ token_type: 'ISO14443' });
    const impl = jest.fn().mockResolvedValue({ status: 'Accepted' });
    ocppCommon.registerCallClientImpl('2.0.1', impl);

    await ocppCommon.remoteStartTransaction('CP001', 2, 'TAG001');

    expect(impl).toHaveBeenCalledWith('CP001', 'RequestStartTransaction', {
      remoteStartId: expect.any(Number),
      evseId: 2,
      idToken: { idToken: 'TAG001', type: 'ISO14443' },
    });
  });

  it('uses the explicit evseId (connectorId is numbered per EVSE, not an EVSE id)', async () => {
    mockDb.getChargepointByIdentity.mockReturnValue({ ocpp_version: '2.0.1', site_id: 1 });
    mockDb.getIdTagByTag.mockReturnValue({ token_type: 'ISO14443' });
    const impl = jest.fn().mockResolvedValue({ status: 'Accepted' });
    ocppCommon.registerCallClientImpl('2.0.1', impl);

    // connecteur 1 de l'EVSE 2 : sans evseId explicite on démarrerait l'EVSE 1
    await ocppCommon.remoteStartTransaction('CP001', 1, 'TAG001', 2);

    expect(impl.mock.calls[0][2].evseId).toBe(2);
  });

  it('idToken.type falls back to ISO14443 when tag not found in DB', async () => {
    mockDb.getChargepointByIdentity.mockReturnValue({ ocpp_version: '2.0.1', site_id: 1 });
    mockDb.getIdTagByTag.mockReturnValue(null);
    const impl = jest.fn().mockResolvedValue({ status: 'Accepted' });
    ocppCommon.registerCallClientImpl('2.0.1', impl);

    await ocppCommon.remoteStartTransaction('CP001', 1, '04A1B2C3');

    const [, , params] = impl.mock.calls[0];
    expect(params.idToken.type).toBe('ISO14443');
  });

  it.each(['WEB-5', 'ADMIN', 'MGR-2'])(
    "L4 — badge généré %s : type « Central » (identifiant généré par le CSMS)",
    async (tag) => {
      mockDb.getChargepointByIdentity.mockReturnValue({ ocpp_version: '2.0.1', site_id: 1 });
      // Même si la base lui attribue un autre type
      mockDb.getIdTagByTag.mockReturnValue({ token_type: 'ISO14443' });
      const impl = jest.fn().mockResolvedValue({ status: 'Accepted' });
      ocppCommon.registerCallClientImpl('2.0.1', impl);

      await ocppCommon.remoteStartTransaction('CP001', 1, tag);

      expect(impl.mock.calls[0][2].idToken).toEqual({ idToken: tag, type: 'Central' });
    }
  );

  it('idToken.type uses stored token_type from DB for 2.0.1', async () => {
    mockDb.getChargepointByIdentity.mockReturnValue({ ocpp_version: '2.0.1', site_id: 1 });
    mockDb.getIdTagByTag.mockReturnValue({ token_type: 'KeyCode' });
    const impl = jest.fn().mockResolvedValue({ status: 'Accepted' });
    ocppCommon.registerCallClientImpl('2.0.1', impl);

    await ocppCommon.remoteStartTransaction('CP001', 1, 'KEY001');

    const [, , params] = impl.mock.calls[0];
    expect(params.idToken.type).toBe('KeyCode');
  });

  it('calls RemoteStartTransaction with connectorId and idTag for 1.6', async () => {
    mockDb.getChargepointByIdentity.mockReturnValue({ ocpp_version: '1.6' });
    const impl = jest.fn().mockResolvedValue({ status: 'Accepted' });
    ocppCommon.registerCallClientImpl('1.6', impl);

    await ocppCommon.remoteStartTransaction('CP001', 1, 'TAG001');

    expect(impl).toHaveBeenCalledWith('CP001', 'RemoteStartTransaction', {
      connectorId: 1,
      idTag: 'TAG001',
    });
  });

  describe('mémorisation du démarrage en attente (badge + remoteStartId)', () => {
    afterEach(() => ocppCommon.pendingRemoteStarts.clear());

    it('2.0.1 : mémorise source, utilisateur, badge et le remoteStartId envoyé', async () => {
      mockDb.getChargepointByIdentity.mockReturnValue({ ocpp_version: '2.0.1', site_id: 1 });
      mockDb.getIdTagByTag.mockReturnValue(null);
      const impl = jest.fn().mockResolvedValue({ status: 'Accepted' });
      ocppCommon.registerCallClientImpl('2.0.1', impl);

      await ocppCommon.remoteStartTransaction('CP001', 1, 'WEB-5', null, {
        source: 'web',
        userId: 5,
      });

      const sentId = impl.mock.calls[0][2].remoteStartId;
      expect(ocppCommon.pendingRemoteStarts.get('CP001_1')).toEqual({
        source: 'web',
        userId: 5,
        idTag: 'WEB-5',
        remoteStartId: sentId,
      });
    });

    it('1.6 : mémorise le badge (pas de remoteStartId)', async () => {
      mockDb.getChargepointByIdentity.mockReturnValue({ ocpp_version: '1.6' });
      ocppCommon.registerCallClientImpl('1.6', jest.fn().mockResolvedValue({ status: 'Accepted' }));
      await ocppCommon.remoteStartTransaction('CP001', 2, 'ADMIN', null, { source: 'web' });
      expect(ocppCommon.pendingRemoteStarts.get('CP001_2')).toEqual({
        source: 'web',
        userId: null,
        idTag: 'ADMIN',
      });
    });

    it('retire la mémorisation si la borne refuse', async () => {
      mockDb.getChargepointByIdentity.mockReturnValue({ ocpp_version: '1.6' });
      ocppCommon.registerCallClientImpl('1.6', jest.fn().mockResolvedValue({ status: 'Rejected' }));
      await ocppCommon.remoteStartTransaction('CP001', 1, 'ADMIN', null, { source: 'web' });
      expect(ocppCommon.pendingRemoteStarts.has('CP001_1')).toBe(false);
    });

    it("retire la mémorisation si l'appel échoue", async () => {
      mockDb.getChargepointByIdentity.mockReturnValue({ ocpp_version: '1.6' });
      ocppCommon.registerCallClientImpl('1.6', jest.fn().mockRejectedValue(new Error('timeout')));
      await expect(
        ocppCommon.remoteStartTransaction('CP001', 1, 'ADMIN', null, { source: 'web' })
      ).rejects.toThrow('timeout');
      expect(ocppCommon.pendingRemoteStarts.has('CP001_1')).toBe(false);
    });

    it('sans `pending`, rien n’est mémorisé', async () => {
      mockDb.getChargepointByIdentity.mockReturnValue({ ocpp_version: '1.6' });
      ocppCommon.registerCallClientImpl('1.6', jest.fn().mockResolvedValue({ status: 'Accepted' }));
      await ocppCommon.remoteStartTransaction('CP001', 1, 'TAG001');
      expect(ocppCommon.pendingRemoteStarts.size).toBe(0);
    });
  });
});

// ── Enforcement des profils de sécurité OCPP 2.0.1 ──
describe('ocpp-common — enforcement des profils de sécurité OCPP 2.0.1', () => {
  const PROTOCOLS = ['ocpp2.0.1', 'ocpp1.6'];

  function makeSocket({ hasCert = false, cn = null, authorized = true } = {}) {
    return {
      getPeerCertificate: () => (hasCert ? { subject: { CN: cn } } : {}),
      authorized,
    };
  }

  beforeEach(() => {
    configMock.ocpp.v201 = { enforceSecurityProfile: true };
    mockDb.getChargepointByIdentity.mockReturnValue({ authorized: true, password: null });
  });

  afterEach(() => {
    delete configMock.ocpp.v201;
  });

  it('laisse passer OCPP 1.6 sans authentification même avec enforcement activé', () => {
    const server = ocppCommon.createOCPPServerBase({ protocols: PROTOCOLS });
    const accept = jest.fn();
    const reject = jest.fn();
    server._authFn(accept, reject, {
      identity: 'CP16-NOAUTH',
      remoteAddress: '127.0.0.1',
      protocols: new Set(['ocpp1.6']),
    });
    expect(reject).not.toHaveBeenCalled();
    expect(accept).toHaveBeenCalled();
  });

  it('laisse passer une tentative 2.0.1 sans authentification quand enforcement est désactivé', () => {
    configMock.ocpp.v201.enforceSecurityProfile = false;
    const server = ocppCommon.createOCPPServerBase({ protocols: PROTOCOLS });
    const accept = jest.fn();
    const reject = jest.fn();
    server._authFn(accept, reject, {
      identity: 'CP201-NOENFORCE',
      remoteAddress: '127.0.0.1',
      protocols: new Set(['ocpp2.0.1']),
    });
    expect(reject).not.toHaveBeenCalled();
    expect(accept).toHaveBeenCalled();
  });

  it('rejette une tentative 2.0.1 en WS nu sans authentification (ws_no_auth)', () => {
    const server = ocppCommon.createOCPPServerBase({ protocols: PROTOCOLS });
    const accept = jest.fn();
    const reject = jest.fn();
    server._authFn(accept, reject, {
      identity: 'CP201-WSNOAUTH',
      remoteAddress: '127.0.0.1',
      protocols: new Set(['ocpp2.0.1']),
    });
    expect(reject).toHaveBeenCalledWith(401, 'OCPP 2.0.1 security profile not met');
    expect(accept).not.toHaveBeenCalled();
    expect(mockNotifications.emit).toHaveBeenCalledWith(
      'chargepoint_refused',
      expect.objectContaining({ identity: 'CP201-WSNOAUTH', reason: 'ws_no_auth' })
    );
  });

  it('accepte une tentative 2.0.1 en WS+Basic Auth (profil 1)', () => {
    mockDb.getChargepointByIdentity.mockReturnValue({ authorized: true, password: 'hash' });
    const server = ocppCommon.createOCPPServerBase({ protocols: PROTOCOLS });
    const accept = jest.fn();
    const reject = jest.fn();
    server._authFn(accept, reject, {
      identity: 'CP201-WSAUTH',
      remoteAddress: '127.0.0.1',
      protocols: new Set(['ocpp2.0.1']),
      password: Buffer.from('secret'),
    });
    expect(reject).not.toHaveBeenCalled();
    expect(accept).toHaveBeenCalled();
  });

  it('accepte une tentative 2.0.1 en WSS+mTLS avec CN == identity (profil 3)', () => {
    const server = ocppCommon.createOCPPServerBase({ protocols: PROTOCOLS, isWSS: true });
    const accept = jest.fn();
    const reject = jest.fn();
    server._authFn(accept, reject, {
      identity: 'CP201-MTLS-OK',
      remoteAddress: '127.0.0.1',
      protocols: new Set(['ocpp2.0.1']),
      request: { socket: makeSocket({ hasCert: true, cn: 'CP201-MTLS-OK', authorized: true }) },
    });
    expect(reject).not.toHaveBeenCalled();
    expect(accept).toHaveBeenCalled();
  });

  describe('ocpp.trustProxyProto — TLS terminé par le reverse proxy (classement seulement)', () => {
    // Adresse distincte par tentative : ne pas consommer la limite de connexions par IP des
    // autres tests (10 / minute)
    let n = 0;
    const handshake = (identity, extra = {}) => ({
      identity,
      remoteAddress: `10.99.0.${++n}`,
      protocols: new Set(['ocpp2.0.1']),
      headers: { 'x-forwarded-proto': 'https' },
      ...extra,
    });
    afterEach(() => {
      delete configMock.ocpp.trustProxyProto;
    });

    it('activé : la connexion est marquée TLS en amont (tlsUpstream) mais le mot de passe reste exigé', () => {
      configMock.ocpp.trustProxyProto = true;
      const server = ocppCommon.createOCPPServerBase({ protocols: PROTOCOLS });
      const accept = jest.fn();
      const reject = jest.fn();
      server._authFn(accept, reject, handshake('CP201-PROXY-NOAUTH'));
      // Toujours refusée sans authentification, raison classée « WSS »
      expect(reject).toHaveBeenCalledWith(401, 'OCPP 2.0.1 security profile not met');
      expect(mockNotifications.emit).toHaveBeenCalledWith(
        'chargepoint_refused',
        expect.objectContaining({ identity: 'CP201-PROXY-NOAUTH', reason: 'wss_no_auth' })
      );
    });

    it('activé + Basic Auth : acceptée avec tlsUpstream=true', () => {
      configMock.ocpp.trustProxyProto = true;
      mockDb.getChargepointByIdentity.mockReturnValue({ authorized: true, password: 'hash' });
      const server = ocppCommon.createOCPPServerBase({ protocols: PROTOCOLS });
      const accept = jest.fn();
      server._authFn(accept, jest.fn(), handshake('CP201-PROXY', { password: Buffer.from('secret') }));
      expect(accept).toHaveBeenCalledWith(expect.objectContaining({ tlsUpstream: true }));
    });

    it.each([
      ['réglage désactivé', false, 'https'],
      ['en-tête http', true, 'http'],
      ['en-tête absent', true, undefined],
    ])('%s : tlsUpstream=false', (_label, setting, proto) => {
      configMock.ocpp.trustProxyProto = setting;
      mockDb.getChargepointByIdentity.mockReturnValue({ authorized: true, password: 'hash' });
      const server = ocppCommon.createOCPPServerBase({ protocols: PROTOCOLS });
      const accept = jest.fn();
      server._authFn(
        accept,
        jest.fn(),
        handshake('CP201-NOPROXY', {
          password: Buffer.from('secret'),
          headers: proto ? { 'x-forwarded-proto': proto } : {},
        })
      );
      expect(accept).toHaveBeenCalledWith(expect.objectContaining({ tlsUpstream: false }));
    });

    it('la borne connectée derrière le proxy est enregistrée connected_wss=1', () => {
      const { EventEmitter } = require('events');
      mockDb.getChargepointByIdentity.mockReturnValue({ id: 3, site_id: 1, ocpp_version: '2.0.1' });
      ocppCommon.registerHandlersFn('2.0.1', jest.fn());
      const server = ocppCommon.createOCPPServerBase({ protocols: PROTOCOLS });
      const client = new EventEmitter();
      Object.assign(client, {
        identity: 'CP201-PROXY-WSS',
        session: { remoteAddress: '1.2.3.4', tlsUpstream: true },
        protocol: 'ocpp2.0.1',
        close: jest.fn(),
        handle: jest.fn(),
      });
      server.emit('client', client);
      expect(mockDb.updateChargepointByIdentity).toHaveBeenCalledWith(
        'CP201-PROXY-WSS',
        expect.objectContaining({ connected_wss: 1 })
      );
      ocppCommon.getConnectedClients().delete('CP201-PROXY-WSS');
    });
  });

  describe('certificat client révoqué (régénéré ou borne supprimée)', () => {
    const FP = 'AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99';
    let cfgDir;

    beforeEach(() => {
      cfgDir = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'cpadmin-revoked-'));
      require('fs').mkdirSync(require('path').join(cfgDir, 'certs', 'clients'), { recursive: true });
      mockConfigDir = cfgDir;
    });
    afterEach(() => {
      mockConfigDir = '/nonexistent-cpadmin-config';
      require('fs').rmSync(cfgDir, { recursive: true, force: true });
    });

    const socketWith = (fingerprint256) => ({
      getPeerCertificate: () => ({ subject: { CN: 'CP201-MTLS-REV' }, fingerprint256 }),
      authorized: true,
    });
    const connect = (socket) => {
      const server = ocppCommon.createOCPPServerBase({ protocols: PROTOCOLS, isWSS: true });
      const accept = jest.fn();
      const reject = jest.fn();
      server._authFn(accept, reject, {
        identity: 'CP201-MTLS-REV',
        remoteAddress: '10.99.0.7',
        protocols: new Set(['ocpp2.0.1']),
        request: { socket },
      });
      return { accept, reject };
    };

    it("rejette un certificat dont l'empreinte est révoquée (cert_revoked), CN pourtant correct", () => {
      require('fs').writeFileSync(
        require('path').join(cfgDir, 'certs', 'clients', 'revoked.json'),
        JSON.stringify({ [FP]: { identity: 'CP201-MTLS-REV', reason: 'regenerated' } })
      );
      const { accept, reject } = connect(socketWith(FP));
      expect(reject).toHaveBeenCalledWith(401, 'Client certificate revoked');
      expect(accept).not.toHaveBeenCalled();
      expect(mockNotifications.emit).toHaveBeenCalledWith(
        'chargepoint_refused',
        expect.objectContaining({ identity: 'CP201-MTLS-REV', reason: 'cert_revoked' })
      );
    });

    it('rejette aussi un certificat révoqué sans enforcement, borne sans mot de passe', () => {
      configMock.ocpp.v201.enforceSecurityProfile = false;
      require('fs').writeFileSync(
        require('path').join(cfgDir, 'certs', 'clients', 'revoked.json'),
        JSON.stringify({ [FP]: { identity: 'CP201-MTLS-REV', reason: 'regenerated' } })
      );
      const { accept, reject } = connect(socketWith(FP));
      expect(reject).toHaveBeenCalledWith(401, 'Client certificate revoked');
      expect(accept).not.toHaveBeenCalled();
    });

    it('accepte le nouveau certificat (autre empreinte) de la même borne', () => {
      require('fs').writeFileSync(
        require('path').join(cfgDir, 'certs', 'clients', 'revoked.json'),
        JSON.stringify({ [FP]: { identity: 'CP201-MTLS-REV' } })
      );
      const { accept, reject } = connect(socketWith('11:22:33'));
      expect(reject).not.toHaveBeenCalled();
      expect(accept).toHaveBeenCalled();
    });

    it('sans liste de révocation : comportement inchangé', () => {
      const { accept, reject } = connect(socketWith(FP));
      expect(reject).not.toHaveBeenCalled();
      expect(accept).toHaveBeenCalled();
    });
  });

  it('rejette une tentative 2.0.1 en WSS sans certificat ni mot de passe (wss_no_auth)', () => {
    const server = ocppCommon.createOCPPServerBase({ protocols: PROTOCOLS, isWSS: true });
    const accept = jest.fn();
    const reject = jest.fn();
    server._authFn(accept, reject, {
      identity: 'CP201-WSSNOAUTH',
      remoteAddress: '127.0.0.1',
      protocols: new Set(['ocpp2.0.1']),
      request: { socket: makeSocket({ hasCert: false }) },
    });
    expect(reject).toHaveBeenCalledWith(401, 'OCPP 2.0.1 security profile not met');
    expect(accept).not.toHaveBeenCalled();
    expect(mockNotifications.emit).toHaveBeenCalledWith(
      'chargepoint_refused',
      expect.objectContaining({ identity: 'CP201-WSSNOAUTH', reason: 'wss_no_auth' })
    );
  });

  it('rejette WSS+mTLS quand le CN ne correspond pas à l\'identité (mtls_invalid)', () => {
    const server = ocppCommon.createOCPPServerBase({ protocols: PROTOCOLS, isWSS: true });
    const accept = jest.fn();
    const reject = jest.fn();
    server._authFn(accept, reject, {
      identity: 'CP201-MTLS-BADCN',
      remoteAddress: '127.0.0.1',
      protocols: new Set(['ocpp2.0.1']),
      request: { socket: makeSocket({ hasCert: true, cn: 'SOME-OTHER-CP', authorized: true }) },
    });
    expect(reject).toHaveBeenCalledWith(401, 'OCPP 2.0.1 security profile not met');
    expect(accept).not.toHaveBeenCalled();
    expect(mockNotifications.emit).toHaveBeenCalledWith(
      'chargepoint_refused',
      expect.objectContaining({ identity: 'CP201-MTLS-BADCN', reason: 'mtls_invalid' })
    );
  });

  it('rejette WSS+mTLS quand le certificat client n\'est pas validé par la chaîne TLS (mtls_invalid)', () => {
    const server = ocppCommon.createOCPPServerBase({ protocols: PROTOCOLS, isWSS: true });
    const accept = jest.fn();
    const reject = jest.fn();
    server._authFn(accept, reject, {
      identity: 'CP201-MTLS-UNAUTH',
      remoteAddress: '127.0.0.1',
      protocols: new Set(['ocpp2.0.1']),
      request: {
        socket: makeSocket({ hasCert: true, cn: 'CP201-MTLS-UNAUTH', authorized: false }),
      },
    });
    expect(reject).toHaveBeenCalledWith(401, 'OCPP 2.0.1 security profile not met');
    expect(mockNotifications.emit).toHaveBeenCalledWith(
      'chargepoint_refused',
      expect.objectContaining({ identity: 'CP201-MTLS-UNAUTH', reason: 'mtls_invalid' })
    );
  });
});

// ── Enforcement des profils de sécurité OCPP 1.6 ──
describe('ocpp-common — enforcement des profils de sécurité OCPP 1.6', () => {
  const PROTOCOLS = ['ocpp2.0.1', 'ocpp1.6'];

  function makeSocket({ hasCert = false, cn = null, authorized = true } = {}) {
    return {
      getPeerCertificate: () => (hasCert ? { subject: { CN: cn } } : {}),
      authorized,
    };
  }

  beforeEach(() => {
    configMock.ocpp.v16 = { enforceSecurityProfile: true };
    mockDb.getChargepointByIdentity.mockReturnValue({ authorized: true, password: null });
  });

  afterEach(() => {
    delete configMock.ocpp.v16;
  });

  it('laisse passer OCPP 2.0.1 sans authentification même avec enforcement 1.6 activé', () => {
    const server = ocppCommon.createOCPPServerBase({ protocols: PROTOCOLS });
    const accept = jest.fn();
    const reject = jest.fn();
    server._authFn(accept, reject, {
      identity: 'CP201-NOAUTH',
      remoteAddress: '10.10.10.10',
      protocols: new Set(['ocpp2.0.1']),
    });
    expect(reject).not.toHaveBeenCalled();
    expect(accept).toHaveBeenCalled();
  });

  it('laisse passer une tentative 1.6 sans authentification quand enforcement est désactivé', () => {
    configMock.ocpp.v16.enforceSecurityProfile = false;
    const server = ocppCommon.createOCPPServerBase({ protocols: PROTOCOLS });
    const accept = jest.fn();
    const reject = jest.fn();
    server._authFn(accept, reject, {
      identity: 'CP16-NOENFORCE',
      remoteAddress: '10.10.10.10',
      protocols: new Set(['ocpp1.6']),
    });
    expect(reject).not.toHaveBeenCalled();
    expect(accept).toHaveBeenCalled();
  });

  it('rejette une tentative 1.6 en WS nu sans authentification (ws_no_auth)', () => {
    const server = ocppCommon.createOCPPServerBase({ protocols: PROTOCOLS });
    const accept = jest.fn();
    const reject = jest.fn();
    server._authFn(accept, reject, {
      identity: 'CP16-WSNOAUTH',
      remoteAddress: '10.10.10.10',
      protocols: new Set(['ocpp1.6']),
    });
    expect(reject).toHaveBeenCalledWith(401, 'OCPP 1.6 security profile not met');
    expect(accept).not.toHaveBeenCalled();
    expect(mockNotifications.emit).toHaveBeenCalledWith(
      'chargepoint_refused',
      expect.objectContaining({ identity: 'CP16-WSNOAUTH', reason: 'ws_no_auth' })
    );
  });

  it('accepte une tentative 1.6 en WS+Basic Auth (profil 1)', () => {
    mockDb.getChargepointByIdentity.mockReturnValue({ authorized: true, password: 'hash' });
    const server = ocppCommon.createOCPPServerBase({ protocols: PROTOCOLS });
    const accept = jest.fn();
    const reject = jest.fn();
    server._authFn(accept, reject, {
      identity: 'CP16-WSAUTH',
      remoteAddress: '10.10.10.10',
      protocols: new Set(['ocpp1.6']),
      password: Buffer.from('secret'),
    });
    expect(reject).not.toHaveBeenCalled();
    expect(accept).toHaveBeenCalled();
  });

  it('accepte une tentative 1.6 en WSS+mTLS avec CN == identity (profil 3)', () => {
    const server = ocppCommon.createOCPPServerBase({ protocols: PROTOCOLS, isWSS: true });
    const accept = jest.fn();
    const reject = jest.fn();
    server._authFn(accept, reject, {
      identity: 'CP16-MTLS-OK',
      remoteAddress: '10.10.10.10',
      protocols: new Set(['ocpp1.6']),
      request: { socket: makeSocket({ hasCert: true, cn: 'CP16-MTLS-OK', authorized: true }) },
    });
    expect(reject).not.toHaveBeenCalled();
    expect(accept).toHaveBeenCalled();
  });

  it('rejette une tentative 1.6 en WSS sans certificat ni mot de passe (wss_no_auth)', () => {
    const server = ocppCommon.createOCPPServerBase({ protocols: PROTOCOLS, isWSS: true });
    const accept = jest.fn();
    const reject = jest.fn();
    server._authFn(accept, reject, {
      identity: 'CP16-WSSNOAUTH',
      remoteAddress: '10.10.10.10',
      protocols: new Set(['ocpp1.6']),
      request: { socket: makeSocket({ hasCert: false }) },
    });
    expect(reject).toHaveBeenCalledWith(401, 'OCPP 1.6 security profile not met');
    expect(accept).not.toHaveBeenCalled();
    expect(mockNotifications.emit).toHaveBeenCalledWith(
      'chargepoint_refused',
      expect.objectContaining({ identity: 'CP16-WSSNOAUTH', reason: 'wss_no_auth' })
    );
  });

  it('rejette WSS+mTLS quand le CN ne correspond pas à l\'identité (mtls_invalid)', () => {
    const server = ocppCommon.createOCPPServerBase({ protocols: PROTOCOLS, isWSS: true });
    const accept = jest.fn();
    const reject = jest.fn();
    server._authFn(accept, reject, {
      identity: 'CP16-MTLS-BADCN',
      remoteAddress: '10.10.10.10',
      protocols: new Set(['ocpp1.6']),
      request: { socket: makeSocket({ hasCert: true, cn: 'SOME-OTHER-CP', authorized: true }) },
    });
    expect(reject).toHaveBeenCalledWith(401, 'OCPP 1.6 security profile not met');
    expect(accept).not.toHaveBeenCalled();
    expect(mockNotifications.emit).toHaveBeenCalledWith(
      'chargepoint_refused',
      expect.objectContaining({ identity: 'CP16-MTLS-BADCN', reason: 'mtls_invalid' })
    );
  });

  it('rejette WSS+mTLS quand le certificat client n\'est pas validé par la chaîne TLS (mtls_invalid)', () => {
    const server = ocppCommon.createOCPPServerBase({ protocols: PROTOCOLS, isWSS: true });
    const accept = jest.fn();
    const reject = jest.fn();
    server._authFn(accept, reject, {
      identity: 'CP16-MTLS-UNAUTH',
      remoteAddress: '10.10.10.10',
      protocols: new Set(['ocpp1.6']),
      request: {
        socket: makeSocket({ hasCert: true, cn: 'CP16-MTLS-UNAUTH', authorized: false }),
      },
    });
    expect(reject).toHaveBeenCalledWith(401, 'OCPP 1.6 security profile not met');
    expect(mockNotifications.emit).toHaveBeenCalledWith(
      'chargepoint_refused',
      expect.objectContaining({ identity: 'CP16-MTLS-UNAUTH', reason: 'mtls_invalid' })
    );
  });
});

// ── Limite de connexions OCPP par adresse IP (ocpp.wsRateLimitPerMinute) ──
describe('ocpp-common — limite de connexions par adresse IP', () => {
  let ipCounter = 0;
  function attempts(count, ip) {
    mockDb.getChargepointByIdentity.mockReturnValue(null);
    const server = ocppCommon.createOCPPServerBase({ protocols: ['ocpp1.6'] });
    const codes = [];
    for (let i = 0; i < count; i++) {
      const reject = jest.fn();
      server._authFn(jest.fn(), reject, {
        identity: `CP-RATE-${i}`,
        remoteAddress: ip,
        protocols: new Set(['ocpp1.6']),
        request: { socket: {} },
      });
      codes.push(reject.mock.calls[0]?.[0] === 429 ? 429 : 'ok');
    }
    return codes;
  }

  afterEach(() => {
    delete configMock.ocpp.wsRateLimitPerMinute;
  });

  it('10 connexions par minute par défaut, puis refus 429', () => {
    const codes = attempts(11, `10.40.0.${++ipCounter}`);
    expect(codes.filter((c) => c === 'ok')).toHaveLength(10);
    expect(codes[10]).toBe(429);
  });

  it('limite réglable', () => {
    configMock.ocpp.wsRateLimitPerMinute = 3;
    expect(attempts(4, `10.40.0.${++ipCounter}`)).toEqual(['ok', 'ok', 'ok', 429]);
  });

  it('0 = sans limite', () => {
    configMock.ocpp.wsRateLimitPerMinute = 0;
    expect(attempts(200, `10.40.0.${++ipCounter}`)).not.toContain(429);
  });
});
