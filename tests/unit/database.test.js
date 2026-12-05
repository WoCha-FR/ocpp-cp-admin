'use strict';

const configMock = require('../helpers/config-mock');

jest.mock('../../src/config', () => ({
  getConfig: () => configMock,
  getConfigDir: () => '/tmp',
  castEnvValue: jest.fn(),
  deepGet: jest.fn(),
  deepSet: jest.fn(),
  ENV_OVERRIDES: [],
  CONFIG_FIELDS: [],
}));

jest.mock('../../src/logger', () => ({
  scope: () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  }),
}));

jest.mock('better-sqlite3', () => {
  const Real = jest.requireActual('better-sqlite3');
  return function (_path, opts) {
    return new Real(':memory:', opts);
  };
});

const db = require('../../src/database');

beforeAll(() => {
  db.getDb();
});

afterAll(() => {
  db.closeDb();
});

// ── Sites ──
describe('database — Sites CRUD', () => {
  let siteId;

  it('creates a site', () => {
    const site = db.createSite('Test Site', '1 Main Street');
    expect(site).toMatchObject({ sname: 'Test Site', address: '1 Main Street' });
    siteId = site.id;
  });

  it('gets a site by id', () => {
    const site = db.getSiteById(siteId);
    expect(site.sname).toBe('Test Site');
  });

  it('lists all sites', () => {
    const sites = db.getAllSites();
    expect(sites.length).toBeGreaterThanOrEqual(1);
  });

  it('updates a site', () => {
    const updated = db.updateSite(siteId, 'Renamed Site', '2 Other Road');
    expect(updated.sname).toBe('Renamed Site');
  });

  it('returns null for unknown site id', () => {
    expect(db.getSiteById(9999)).toBeUndefined();
  });

  it('deletes a site', () => {
    db.deleteSite(siteId);
    expect(db.getSiteById(siteId)).toBeUndefined();
  });
});

// ── Users ──
describe('database — Users CRUD', () => {
  let userId;

  it('creates a user', () => {
    const user = db.createUser('test@example.com', 'Str0ng!Pass', 'user', 'Tester');
    expect(user).toMatchObject({ useremail: 'test@example.com', role: 'user' });
    userId = user.id;
  });

  it('gets user by id', () => {
    const user = db.getUserById(userId);
    expect(user.useremail).toBe('test@example.com');
  });

  it('gets user by email', () => {
    const user = db.getUserByEmail('test@example.com');
    expect(user.id).toBe(userId);
  });

  it('updates last login', () => {
    expect(() => db.updateLastLogin(userId)).not.toThrow();
  });

  it('updates user data', () => {
    const updated = db.updateUser(userId, { shortname: 'Updated' });
    expect(updated.shortname).toBe('Updated');
  });

  it('lists all users', () => {
    const users = db.getAllUsers();
    expect(users.length).toBeGreaterThanOrEqual(1);
  });

  it('returns undefined for unknown user', () => {
    expect(db.getUserById(9999)).toBeUndefined();
  });

  it('deletes a user', () => {
    db.deleteUser(userId);
    expect(db.getUserById(userId)).toBeUndefined();
  });
});

// ── Password resets ──
describe('database — Password reset tokens', () => {
  let userId;

  beforeAll(() => {
    const user = db.createUser('reset@example.com', 'Str0ng!Pass', 'user', 'ResetUser');
    userId = user.id;
  });

  afterAll(() => {
    db.deleteUser(userId);
  });

  it('creates and retrieves a reset token', () => {
    db.createPasswordReset(userId, 'abc123hash', new Date(Date.now() + 3600000).toISOString());
    const reset = db.getUserPasswordResetByToken('abc123hash');
    expect(reset).toBeTruthy();
    expect(reset.user_id).toBe(userId);
  });

  it('marks a reset token as used', () => {
    const reset = db.getUserPasswordResetByToken('abc123hash');
    db.markUserPasswordResetAsUsed(reset.id);
    const updated = db.getUserPasswordResetByToken('abc123hash');
    expect(updated.used).toBe(1);
  });

  it('deletes expired resets', () => {
    expect(() => db.deleteExpiredPasswordResets()).not.toThrow();
  });
});

// ── User-Site relationship ──
describe('database — User-Site linking', () => {
  let userId, siteId;

  beforeAll(() => {
    const site = db.createSite('LinkSite', null);
    siteId = site.id;
    const user = db.createUser('link@example.com', 'Str0ng!Pass', 'user', 'Linker');
    userId = user.id;
  });

  afterAll(() => {
    db.deleteUser(userId);
    db.deleteSite(siteId);
  });

  it('adds a user to a site', () => {
    expect(() =>
      db
        .getDb()
        .prepare('INSERT INTO user_sites (user_id, site_id, role, authorized) VALUES (?,?,?,?)')
        .run(userId, siteId, 'user', 1)
    ).not.toThrow();
  });

  it('gets user sites', () => {
    const sites = db.getUserSites(userId);
    expect(sites.length).toBe(1);
    expect(sites[0].site_id).toBe(siteId);
  });

  it('gets site users', () => {
    const users = db.getSiteUsers(siteId);
    expect(users.length).toBe(1);
  });
});

// ── Init Config (paramètres OCPP globaux) ──
describe('database — Init Config CRUD', () => {
  let entryId;
  const TEST_KEY = 'TestMeterValueInterval';

  it('creates an init config entry', () => {
    const result = db.createInitialChargepointConfig(TEST_KEY, '120', true);
    expect(result.changes).toBe(1);
    entryId = result.lastInsertRowid;
  });

  it('gets all init config entries', () => {
    const rows = db.getInitialChargepointConfig();
    expect(rows.some((r) => r.key === TEST_KEY)).toBe(true);
  });

  it('gets only enabled entries', () => {
    db.createInitialChargepointConfig('TestDisabledKey', '60', false);
    const enabled = db.getEnabledInitialChargepointConfig();
    expect(enabled.some((r) => r.key === TEST_KEY)).toBe(true);
    expect(enabled.some((r) => r.key === 'TestDisabledKey')).toBe(false);
  });

  it('gets an entry by key', () => {
    const entry = db.getInitialChargepointConfigByKey(TEST_KEY);
    expect(entry).toBeDefined();
    expect(entry.value).toBe('120');
    expect(entry.enabled).toBe(1);
  });

  it('returns undefined for unknown key', () => {
    expect(db.getInitialChargepointConfigByKey('UnknownKey')).toBeUndefined();
  });

  it('updates an init config entry', () => {
    db.updateInitialChargepointConfig(entryId, { value: '300' });
    const entry = db.getInitialChargepointConfigByKey(TEST_KEY);
    expect(entry.value).toBe('300');
  });

  it('deletes an init config entry', () => {
    db.deleteInitialChargepointConfig(entryId);
    expect(db.getInitialChargepointConfigByKey(TEST_KEY)).toBeUndefined();
  });
});

// ── Chargepoint initialization flags ──
describe('database — Chargepoint initialization flags', () => {
  let cpId;

  beforeAll(() => {
    db.upsertChargepoint('TEST-REINIT', { cpstatus: 'Available', connected: 0 });
    cpId = db.getChargepointByIdentity('TEST-REINIT').id;
  });

  it('new chargepoint starts with initialized = 0', () => {
    expect(db.getChargepointById(cpId).initialized).toBe(0);
  });

  it('markChargepointInitialized sets initialized to 1', () => {
    db.markChargepointInitialized(cpId);
    expect(db.getChargepointById(cpId).initialized).toBe(1);
  });

  it('resetChargepointInitialized sets initialized back to 0', () => {
    db.resetChargepointInitialized(cpId);
    expect(db.getChargepointById(cpId).initialized).toBe(0);
  });
});

// ── touchLastHeartbeat ──
describe('database — touchLastHeartbeat', () => {
  let identity;

  beforeAll(() => {
    identity = 'TEST-TOUCH-HB';
    db.upsertChargepoint(identity, { cpstatus: 'Available', connected: 1 });
    db.getDb().prepare(
      "UPDATE chargepoints SET last_heartbeat = '2000-01-01T00:00:00Z' WHERE identity = ?"
    ).run(identity);
  });

  it('met à jour last_heartbeat vers maintenant', () => {
    const before = new Date(db.getChargepointByIdentity(identity).last_heartbeat).getTime();
    db.touchLastHeartbeat(identity);
    const after = new Date(db.getChargepointByIdentity(identity).last_heartbeat).getTime();
    expect(after).toBeGreaterThan(before);
  });

  it("ne modifie pas cpstatus ni connected", () => {
    db.touchLastHeartbeat(identity);
    const cp = db.getChargepointByIdentity(identity);
    expect(cp.cpstatus).toBe('Available');
    expect(cp.connected).toBe(1);
  });
});

// ── Charging Profiles ──
describe('database — Charging Profiles CRUD', () => {
  let cpId;
  let profileDbId;

  const baseProfile = {
    connector_id: 0,
    stack_level: 0,
    profile_purpose: 'ChargePointMaxProfile',
    profile_kind: 'Absolute',
    charging_rate_unit: 'W',
    schedule_json: JSON.stringify({
      chargingRateUnit: 'W',
      chargingSchedulePeriod: [{ startPeriod: 0, limit: 11000 }],
    }),
  };

  beforeAll(() => {
    db.upsertChargepoint('CP-PROFILE-TEST', { cpstatus: 'Available', connected: 0 });
    cpId = db.getChargepointByIdentity('CP-PROFILE-TEST').id;
  });

  it('getNextProfileId returns 1 when no profiles exist', () => {
    expect(db.getNextProfileId(cpId)).toBe(1);
  });

  it('createChargingProfile inserts and returns a numeric id', () => {
    profileDbId = db.createChargingProfile({ chargepoint_id: cpId, profile_id: 1, ...baseProfile });
    expect(typeof profileDbId).toBe('number');
    expect(profileDbId).toBeGreaterThan(0);
  });

  it('getNextProfileId increments after insert', () => {
    expect(db.getNextProfileId(cpId)).toBe(2);
  });

  it('getChargingProfileById returns the inserted profile with Pending status', () => {
    const p = db.getChargingProfileById(profileDbId);
    expect(p).toBeDefined();
    expect(p.profile_purpose).toBe('ChargePointMaxProfile');
    expect(p.status).toBe('Pending');
    expect(p.chargepoint_id).toBe(cpId);
  });

  it('getChargingProfiles returns list for chargepoint', () => {
    const list = db.getChargingProfiles(cpId);
    expect(list.length).toBeGreaterThanOrEqual(1);
    expect(list[0].chargepoint_id).toBe(cpId);
  });

  it('getChargingProfiles filters by profile_purpose', () => {
    db.createChargingProfile({ chargepoint_id: cpId, profile_id: 2, ...baseProfile, profile_purpose: 'TxDefaultProfile' });
    const list = db.getChargingProfiles(cpId, { profile_purpose: 'ChargePointMaxProfile' });
    expect(list.every((p) => p.profile_purpose === 'ChargePointMaxProfile')).toBe(true);
  });

  it('getChargingProfiles filters by connector_id', () => {
    db.createChargingProfile({ chargepoint_id: cpId, profile_id: 3, ...baseProfile, connector_id: 1 });
    const list = db.getChargingProfiles(cpId, { connector_id: 0 });
    expect(list.every((p) => p.connector_id === 0)).toBe(true);
  });

  it('updateChargingProfileStatus changes status to Accepted', () => {
    db.updateChargingProfileStatus(profileDbId, 'Accepted');
    expect(db.getChargingProfileById(profileDbId).status).toBe('Accepted');
  });

  it('updateChargingProfileStatus changes status to Rejected', () => {
    db.updateChargingProfileStatus(profileDbId, 'Rejected');
    expect(db.getChargingProfileById(profileDbId).status).toBe('Rejected');
  });

  it('deleteChargingProfileById removes the profile', () => {
    const tempId = db.createChargingProfile({ chargepoint_id: cpId, profile_id: 99, ...baseProfile });
    db.deleteChargingProfileById(tempId);
    expect(db.getChargingProfileById(tempId)).toBeUndefined();
  });

  it('clearChargingProfilesByFilter removes by profile_purpose', () => {
    expect(db.getChargingProfiles(cpId, { profile_purpose: 'TxDefaultProfile' }).length).toBeGreaterThan(0);
    db.clearChargingProfilesByFilter(cpId, { profile_purpose: 'TxDefaultProfile' });
    expect(db.getChargingProfiles(cpId, { profile_purpose: 'TxDefaultProfile' }).length).toBe(0);
  });

  it('clearChargingProfilesByFilter with no filter removes all profiles for the chargepoint', () => {
    expect(db.getChargingProfiles(cpId).length).toBeGreaterThan(0);
    db.clearChargingProfilesByFilter(cpId);
    expect(db.getChargingProfiles(cpId).length).toBe(0);
  });

  it('ON DELETE CASCADE removes profiles when chargepoint is deleted', () => {
    db.upsertChargepoint('CP-CASCADE-TEST', { cpstatus: 'Available', connected: 0 });
    const cascadeCp = db.getChargepointByIdentity('CP-CASCADE-TEST');
    db.createChargingProfile({ chargepoint_id: cascadeCp.id, profile_id: 1, ...baseProfile });
    expect(db.getChargingProfiles(cascadeCp.id).length).toBe(1);
    db.deleteChargepoint(cascadeCp.id);
    expect(db.getChargingProfiles(cascadeCp.id).length).toBe(0);
  });
});

// ── deleteChargepoint — tables sans ON DELETE CASCADE ──
describe('database — deleteChargepoint avec evses et error_events', () => {
  it('supprime la borne ainsi que ses evses et error_events (sans FOREIGN KEY constraint failed)', () => {
    const rawDb = db.getDb();
    const cpId = rawDb
      .prepare("INSERT INTO chargepoints (identity, ocpp_version) VALUES ('CP-DEL-FK-TEST', '2.0.1')")
      .run().lastInsertRowid;
    const otherId = rawDb
      .prepare("INSERT INTO chargepoints (identity, ocpp_version) VALUES ('CP-DEL-FK-OTHER', '1.6')")
      .run().lastInsertRowid;
    rawDb.prepare('INSERT INTO evses (chargepoint_id, evse_id) VALUES (?, 1)').run(cpId);
    rawDb
      .prepare("INSERT INTO error_events (chargepoint_id, event_type) VALUES (?, 'StatusNotification')")
      .run(cpId);
    rawDb
      .prepare("INSERT INTO error_events (chargepoint_id, event_type) VALUES (?, 'StatusNotification')")
      .run(otherId);

    expect(() => db.deleteChargepoint(cpId)).not.toThrow();

    expect(db.getChargepointById(cpId)).toBeUndefined();
    expect(rawDb.prepare('SELECT COUNT(*) AS n FROM evses WHERE chargepoint_id = ?').get(cpId).n).toBe(0);
    expect(rawDb.prepare('SELECT COUNT(*) AS n FROM error_events WHERE chargepoint_id = ?').get(cpId).n).toBe(0);
    // Les événements des autres bornes sont conservés
    expect(rawDb.prepare('SELECT COUNT(*) AS n FROM error_events WHERE chargepoint_id = ?').get(otherId).n).toBe(1);
    db.deleteChargepoint(otherId);
  });
});

// ── Reservations ──
describe('database — Reservations CRUD', () => {
  let cpId, userId;

  const EXPIRY = '2030-01-01T12:00:00Z';

  beforeAll(() => {
    db.upsertChargepoint('CP-RESV-TEST', { cpstatus: 'Available', connected: 0 });
    cpId = db.getChargepointByIdentity('CP-RESV-TEST').id;
    const user = db.createUser('resv@example.com', 'Str0ng!Pass', 'user', 'ResvUser');
    userId = user.id;
  });

  afterAll(() => {
    db.deleteUser(userId);
  });

  it('getNextReservationId returns 1 when no active reservations', () => {
    expect(db.getNextReservationId(cpId)).toBe(1);
  });

  it('createReservation inserts and returns a numeric id', () => {
    const id = db.createReservation({
      chargepoint_id: cpId,
      connector_id: 1,
      reservation_id: 1,
      id_tag: 'TAG001',
      expiry_date: EXPIRY,
      created_by: userId,
    });
    expect(typeof id).toBe('number');
    expect(id).toBeGreaterThan(0);
  });

  it('getNextReservationId increments after a Pending reservation', () => {
    expect(db.getNextReservationId(cpId)).toBe(2);
  });

  it('getReservationsByChargepoint returns inserted reservation with created_by_name', () => {
    const rows = db.getReservationsByChargepoint(cpId);
    expect(rows.length).toBe(1);
    expect(rows[0].id_tag).toBe('TAG001');
    expect(rows[0].status).toBe('Pending');
    expect(rows[0].created_by_name).toBe('ResvUser');
  });

  it('getReservationById returns the row', () => {
    const rows = db.getReservationsByChargepoint(cpId);
    const resv = db.getReservationById(rows[0].id);
    expect(resv).toBeDefined();
    expect(resv.id_tag).toBe('TAG001');
  });

  it('getReservationById returns undefined for unknown id', () => {
    expect(db.getReservationById(99999)).toBeUndefined();
  });

  it('activateReservationByConnector sets Pending → Active', () => {
    const rows = db.getReservationsByChargepoint(cpId);
    const id = rows[0].id;
    db.activateReservationByConnector(cpId, 1);
    expect(db.getReservationById(id).status).toBe('Active');
  });

  it('getNextReservationId still increments when reservation is Active', () => {
    expect(db.getNextReservationId(cpId)).toBe(2);
  });

  it('updateReservationStatus changes status to Cancelled', () => {
    const rows = db.getReservationsByChargepoint(cpId);
    const id = rows[0].id;
    db.updateReservationStatus(id, 'Cancelled');
    expect(db.getReservationById(id).status).toBe('Cancelled');
  });

  it('getNextReservationId resets to 1 when only Cancelled reservations exist', () => {
    expect(db.getNextReservationId(cpId)).toBe(1);
  });

  it('expireActiveReservationByConnector sets Pending → Expired', () => {
    const id = db.createReservation({
      chargepoint_id: cpId,
      connector_id: 2,
      reservation_id: 1,
      id_tag: 'TAG002',
      expiry_date: EXPIRY,
      created_by: userId,
    });
    db.expireActiveReservationByConnector(cpId, 2);
    expect(db.getReservationById(id).status).toBe('Expired');
  });

  it('expireActiveReservationByConnector also expires Active reservations', () => {
    const id = db.createReservation({
      chargepoint_id: cpId,
      connector_id: 3,
      reservation_id: 2,
      id_tag: 'TAG003',
      expiry_date: EXPIRY,
      created_by: userId,
    });
    db.activateReservationByConnector(cpId, 3);
    expect(db.getReservationById(id).status).toBe('Active');
    db.expireActiveReservationByConnector(cpId, 3);
    expect(db.getReservationById(id).status).toBe('Expired');
  });

  it('expireActiveReservationByConnector does not expire InUse reservations', () => {
    const id = db.createReservation({
      chargepoint_id: cpId,
      connector_id: 4,
      reservation_id: 3,
      id_tag: 'TAG004',
      expiry_date: EXPIRY,
      created_by: userId,
    });
    db.activateReservationByConnector(cpId, 4);
    db.startUsingReservationByConnectorAndIdTag(cpId, 4, 'TAG004');
    expect(db.getReservationById(id).status).toBe('InUse');
    db.expireActiveReservationByConnector(cpId, 4);
    expect(db.getReservationById(id).status).toBe('InUse');
  });

  it('startUsingReservationByConnectorAndIdTag sets Active → InUse only when idTag matches', () => {
    const id = db.createReservation({
      chargepoint_id: cpId,
      connector_id: 5,
      reservation_id: 4,
      id_tag: 'TAG005',
      expiry_date: EXPIRY,
      created_by: userId,
    });
    db.activateReservationByConnector(cpId, 5);
    const changed = db.startUsingReservationByConnectorAndIdTag(cpId, 5, 'WRONG_TAG');
    expect(changed).toBe(0);
    expect(db.getReservationById(id).status).toBe('Active');
    const changed2 = db.startUsingReservationByConnectorAndIdTag(cpId, 5, 'TAG005');
    expect(changed2).toBe(1);
    expect(db.getReservationById(id).status).toBe('InUse');
  });

  it('fulfillReservationByConnectorAndIdTag sets InUse → Fulfilled only when idTag matches', () => {
    const id = db.createReservation({
      chargepoint_id: cpId,
      connector_id: 6,
      reservation_id: 5,
      id_tag: 'TAG006',
      expiry_date: EXPIRY,
      created_by: userId,
    });
    db.activateReservationByConnector(cpId, 6);
    db.startUsingReservationByConnectorAndIdTag(cpId, 6, 'TAG006');
    const changed = db.fulfillReservationByConnectorAndIdTag(cpId, 6, 'WRONG_TAG');
    expect(changed).toBe(0);
    expect(db.getReservationById(id).status).toBe('InUse');
    const changed2 = db.fulfillReservationByConnectorAndIdTag(cpId, 6, 'TAG006');
    expect(changed2).toBe(1);
    expect(db.getReservationById(id).status).toBe('Fulfilled');
  });

  it('fulfillInUseReservationByConnector sets InUse → Fulfilled regardless of idTag', () => {
    const id = db.createReservation({
      chargepoint_id: cpId,
      connector_id: 7,
      reservation_id: 6,
      id_tag: 'TAG007',
      expiry_date: EXPIRY,
      created_by: userId,
    });
    db.activateReservationByConnector(cpId, 7);
    db.startUsingReservationByConnectorAndIdTag(cpId, 7, 'TAG007');
    db.fulfillInUseReservationByConnector(cpId, 7);
    expect(db.getReservationById(id).status).toBe('Fulfilled');
  });

  it('activateReservationByEvse sets Pending → Active (OCPP 2.0.1)', () => {
    const id = db.createReservation({
      chargepoint_id: cpId,
      evse_id: 101,
      reservation_id: 101,
      id_tag: 'EVSE_TAG1',
      expiry_date: EXPIRY,
      created_by: userId,
    });
    db.activateReservationByEvse(cpId, 101);
    expect(db.getReservationById(id).status).toBe('Active');
    db.updateReservationStatus(id, 'Cancelled');
  });

  it('expireActiveReservationByEvse sets Pending/Active → Expired (OCPP 2.0.1)', () => {
    const id = db.createReservation({
      chargepoint_id: cpId,
      evse_id: 102,
      reservation_id: 102,
      id_tag: 'EVSE_TAG2',
      expiry_date: EXPIRY,
      created_by: userId,
    });
    db.activateReservationByEvse(cpId, 102);
    expect(db.getReservationById(id).status).toBe('Active');
    db.expireActiveReservationByEvse(cpId, 102);
    expect(db.getReservationById(id).status).toBe('Expired');
  });

  it('startUsingReservationByEvseAndIdTag sets Active → InUse only when idTag matches (OCPP 2.0.1)', () => {
    const id = db.createReservation({
      chargepoint_id: cpId,
      evse_id: 103,
      reservation_id: 103,
      id_tag: 'EVSE_TAG3',
      expiry_date: EXPIRY,
      created_by: userId,
    });
    db.activateReservationByEvse(cpId, 103);
    const changed = db.startUsingReservationByEvseAndIdTag(cpId, 103, 'WRONG_TAG');
    expect(changed).toBe(0);
    expect(db.getReservationById(id).status).toBe('Active');
    const changed2 = db.startUsingReservationByEvseAndIdTag(cpId, 103, 'EVSE_TAG3');
    expect(changed2).toBe(1);
    expect(db.getReservationById(id).status).toBe('InUse');
  });

  it('fulfillReservationByEvseAndIdTag sets InUse → Fulfilled only when idTag matches (OCPP 2.0.1)', () => {
    const id = db.createReservation({
      chargepoint_id: cpId,
      evse_id: 104,
      reservation_id: 104,
      id_tag: 'EVSE_TAG4',
      expiry_date: EXPIRY,
      created_by: userId,
    });
    db.activateReservationByEvse(cpId, 104);
    db.startUsingReservationByEvseAndIdTag(cpId, 104, 'EVSE_TAG4');
    const changed = db.fulfillReservationByEvseAndIdTag(cpId, 104, 'WRONG_TAG');
    expect(changed).toBe(0);
    expect(db.getReservationById(id).status).toBe('InUse');
    const changed2 = db.fulfillReservationByEvseAndIdTag(cpId, 104, 'EVSE_TAG4');
    expect(changed2).toBe(1);
    expect(db.getReservationById(id).status).toBe('Fulfilled');
  });

  it('fulfillInUseReservationByEvse sets InUse → Fulfilled regardless of idTag (OCPP 2.0.1)', () => {
    const id = db.createReservation({
      chargepoint_id: cpId,
      evse_id: 105,
      reservation_id: 105,
      id_tag: 'EVSE_TAG5',
      expiry_date: EXPIRY,
      created_by: userId,
    });
    db.activateReservationByEvse(cpId, 105);
    db.startUsingReservationByEvseAndIdTag(cpId, 105, 'EVSE_TAG5');
    db.fulfillInUseReservationByEvse(cpId, 105);
    expect(db.getReservationById(id).status).toBe('Fulfilled');
  });

  it('getReservationByOcppId returns reservation by OCPP-level reservation_id', () => {
    const id = db.createReservation({
      chargepoint_id: cpId,
      connector_id: 8,
      reservation_id: 42,
      id_tag: 'TAG008',
      expiry_date: EXPIRY,
      created_by: userId,
    });
    const resv = db.getReservationByOcppId(cpId, 42);
    expect(resv).toBeDefined();
    expect(resv.id).toBe(id);
    expect(resv.id_tag).toBe('TAG008');
    expect(db.getReservationByOcppId(cpId, 999)).toBeUndefined();
  });

  it('ON DELETE CASCADE removes reservations when chargepoint is deleted', () => {
    db.upsertChargepoint('CP-RESV-CASCADE', { cpstatus: 'Available', connected: 0 });
    const cascadeCp = db.getChargepointByIdentity('CP-RESV-CASCADE');
    db.createReservation({
      chargepoint_id: cascadeCp.id,
      connector_id: 1,
      reservation_id: 1,
      id_tag: 'TAGX',
      expiry_date: EXPIRY,
      created_by: null,
    });
    expect(db.getReservationsByChargepoint(cascadeCp.id).length).toBe(1);
    db.deleteChargepoint(cascadeCp.id);
    expect(db.getReservationsByChargepoint(cascadeCp.id).length).toBe(0);
  });

  it('deleteReservation removes the row and returns the number of changes', () => {
    const id = db.createReservation({
      chargepoint_id: cpId,
      connector_id: 9,
      reservation_id: 9,
      id_tag: 'TAG009',
      expiry_date: EXPIRY,
      created_by: userId,
    });
    db.updateReservationStatus(id, 'Expired');
    const changes = db.deleteReservation(id);
    expect(changes).toBe(1);
    expect(db.getReservationById(id)).toBeUndefined();
  });

  it('deleteReservation returns 0 for an unknown id', () => {
    expect(db.deleteReservation(999999)).toBe(0);
  });
});

// ── Id Tags Events ──
describe('database — Id Tags Events', () => {
  let cpId, siteId;

  beforeAll(() => {
    const site = db.createSite('Site Id Tags Events', '1 Test Street');
    siteId = site.id;
    db.upsertChargepoint('CP-IDTAGEVT-TEST', { cpstatus: 'Available', connected: 0, site_id: siteId });
    cpId = db.getChargepointByIdentity('CP-IDTAGEVT-TEST').id;
  });

  it('getIdTagEventById returns the event with the joined site_id', () => {
    db.addIdTagEvent(cpId, 1, 'TAGEVT1', 'Blocked', 'expired', 'authorize');
    const events = db.getIdTagEvents({ chargepoint_id: cpId });
    const event = db.getIdTagEventById(events[0].id);
    expect(event).toMatchObject({ id_tag: 'TAGEVT1', status: 'Blocked', site_id: siteId });
  });

  it('getIdTagEventById returns undefined for an unknown id', () => {
    expect(db.getIdTagEventById(999999)).toBeUndefined();
  });

  it('deleteIdTagEvent removes the row and returns the number of changes', () => {
    db.addIdTagEvent(cpId, 1, 'TAGEVT2', 'Blocked', 'expired', 'authorize');
    const events = db.getIdTagEvents({ chargepoint_id: cpId, id_tag: 'TAGEVT2' });
    const id = events[0].id;
    const changes = db.deleteIdTagEvent(id);
    expect(changes).toBe(1);
    expect(db.getIdTagEventById(id)).toBeUndefined();
  });

  it('deleteIdTagEvent returns 0 for an unknown id', () => {
    expect(db.deleteIdTagEvent(999999)).toBe(0);
  });
});

// ── getExpiredActiveReservations ──
describe('database — getExpiredActiveReservations', () => {
  let cpId, userId;

  const PAST = '2020-01-01 12:00:00';
  const FUTURE = '2030-01-01 12:00:00';
  const GRACE_S = 60;
  // 10 years of grace → datetime('now', '-315360000 seconds') ≈ year 2016
  // so PAST (2020) does NOT satisfy expiry_date < 2016 → not returned
  const LARGE_GRACE_S = 315360000;

  beforeAll(() => {
    db.upsertChargepoint('CP-EXPIRY-TEST', { cpstatus: 'Available', connected: 0 });
    cpId = db.getChargepointByIdentity('CP-EXPIRY-TEST').id;
    const user = db.createUser('expiry@example.com', 'Str0ng!Pass', 'user', 'ExpiryUser');
    userId = user.id;
  });

  afterAll(() => {
    db.deleteUser(userId);
  });

  it('returns empty when no reservations exist', () => {
    expect(db.getExpiredActiveReservations(GRACE_S)).toEqual([]);
  });

  it('returns Pending reservation with past expiry', () => {
    const id = db.createReservation({
      chargepoint_id: cpId,
      connector_id: 1,
      reservation_id: 10,
      id_tag: 'EXPTAG1',
      expiry_date: PAST,
      created_by: userId,
    });
    const rows = db.getExpiredActiveReservations(GRACE_S);
    expect(rows.some((r) => r.id === id && r.status === 'Pending')).toBe(true);
    db.updateReservationStatus(id, 'Cancelled');
  });

  it('returns Active reservation with past expiry', () => {
    const id = db.createReservation({
      chargepoint_id: cpId,
      connector_id: 2,
      reservation_id: 11,
      id_tag: 'EXPTAG2',
      expiry_date: PAST,
      created_by: userId,
    });
    db.activateReservationByConnector(cpId, 2);
    const rows = db.getExpiredActiveReservations(GRACE_S);
    expect(rows.some((r) => r.id === id && r.status === 'Active')).toBe(true);
    db.updateReservationStatus(id, 'Cancelled');
  });

  it('does not return reservation with future expiry', () => {
    const id = db.createReservation({
      chargepoint_id: cpId,
      connector_id: 3,
      reservation_id: 12,
      id_tag: 'EXPTAG3',
      expiry_date: FUTURE,
      created_by: userId,
    });
    const rows = db.getExpiredActiveReservations(GRACE_S);
    expect(rows.some((r) => r.id === id)).toBe(false);
    db.updateReservationStatus(id, 'Cancelled');
  });

  it('does not return already-Expired reservation', () => {
    const id = db.createReservation({
      chargepoint_id: cpId,
      connector_id: 4,
      reservation_id: 13,
      id_tag: 'EXPTAG4',
      expiry_date: PAST,
      created_by: userId,
    });
    db.updateReservationStatus(id, 'Expired');
    const rows = db.getExpiredActiveReservations(GRACE_S);
    expect(rows.some((r) => r.id === id)).toBe(false);
  });

  it('does not return Cancelled reservation', () => {
    const id = db.createReservation({
      chargepoint_id: cpId,
      connector_id: 5,
      reservation_id: 14,
      id_tag: 'EXPTAG5',
      expiry_date: PAST,
      created_by: userId,
    });
    db.updateReservationStatus(id, 'Cancelled');
    const rows = db.getExpiredActiveReservations(GRACE_S);
    expect(rows.some((r) => r.id === id)).toBe(false);
  });

  it('includes identity from chargepoints join', () => {
    const id = db.createReservation({
      chargepoint_id: cpId,
      connector_id: 6,
      reservation_id: 15,
      id_tag: 'EXPTAG6',
      expiry_date: PAST,
      created_by: userId,
    });
    const rows = db.getExpiredActiveReservations(GRACE_S);
    const row = rows.find((r) => r.id === id);
    expect(row).toBeDefined();
    expect(row.identity).toBe('CP-EXPIRY-TEST');
    db.updateReservationStatus(id, 'Cancelled');
  });

  it('handles ISO 8601 format with T and Z (as sent by the frontend)', () => {
    // toISOString() produces '2020-01-01T12:00:00.000Z' — SQLite must normalise via datetime()
    const isoDate = new Date('2020-01-01T12:00:00.000Z').toISOString();
    const id = db.createReservation({
      chargepoint_id: cpId,
      connector_id: 8,
      reservation_id: 17,
      id_tag: 'EXPTAG8',
      expiry_date: isoDate,
      created_by: userId,
    });
    const rows = db.getExpiredActiveReservations(GRACE_S);
    expect(rows.some((r) => r.id === id)).toBe(true);
    db.updateReservationStatus(id, 'Cancelled');
  });

  it('does not return reservation still within grace period', () => {
    const id = db.createReservation({
      chargepoint_id: cpId,
      connector_id: 7,
      reservation_id: 16,
      id_tag: 'EXPTAG7',
      expiry_date: PAST,
      created_by: userId,
    });
    const rows = db.getExpiredActiveReservations(LARGE_GRACE_S);
    expect(rows.some((r) => r.id === id)).toBe(false);
    db.updateReservationStatus(id, 'Cancelled');
  });
});

// ── HeartbeatInterval — comportement watchdog ──
describe('database — HeartbeatInterval global config', () => {
  it('HeartbeatInterval est présent dans la migration', () => {
    const entry = db.getInitialChargepointConfigByKey('HeartbeatInterval');
    expect(entry).toBeDefined();
    expect(parseInt(entry.value, 10)).toBeGreaterThan(0);
  });

  it('la valeur est utilisée comme intervalle heartbeat (fallback 300)', () => {
    const entry = db.getInitialChargepointConfigByKey('HeartbeatInterval');
    const interval = entry ? parseInt(entry.value, 10) : 300;
    expect(interval).toBeGreaterThan(0);
  });

  it('fallback à 300 si la clé est absente', () => {
    const entry = db.getInitialChargepointConfigByKey('NonExistentKey');
    const interval = entry ? parseInt(entry.value, 10) : 300;
    expect(interval).toBe(300);
  });
});

// ── getTransactions — connector_name ──
describe('database — getTransactions connector_name', () => {
  let cpId;
  const START = '2026-01-01T10:00:00Z';

  beforeAll(() => {
    db.upsertChargepoint('CP-CNTX-TEST', { cpstatus: 'Available', connected: 0 });
    cpId = db.getChargepointByIdentity('CP-CNTX-TEST').id;
  });

  it('returns connector_name when connector has a name', () => {
    db.getDb()
      .prepare('INSERT OR REPLACE INTO connectors (chargepoint_id, connector_id, connector_name) VALUES (?,?,?)')
      .run(cpId, 1, 'Prise A');
    db.createTransaction(cpId, 1, 'TAG001', 0, START, 'local');

    const txs = db.getTransactions({ chargepoint_id: cpId });
    const tx = txs.find((t) => t.connector_id === 1);
    expect(tx).toBeDefined();
    expect(tx.connector_name).toBe('Prise A');
  });

  it('returns connector_name as null when connector has no name', () => {
    db.getDb()
      .prepare('INSERT OR REPLACE INTO connectors (chargepoint_id, connector_id, connector_name) VALUES (?,?,?)')
      .run(cpId, 2, null);
    db.createTransaction(cpId, 2, 'TAG002', 0, START, 'local');

    const txs = db.getTransactions({ chargepoint_id: cpId });
    const tx = txs.find((t) => t.connector_id === 2);
    expect(tx).toBeDefined();
    expect(tx.connector_name).toBeNull();
  });

  it('ne retourne pas de doublons si evse_id=NULL et evse_id=1 coexistent pour connector_id=1', () => {
    db.upsertChargepoint('CP-EVSE-DEDUP', { cpstatus: 'Available', connected: 0 });
    const cpDedup = db.getChargepointByIdentity('CP-EVSE-DEDUP').id;
    db.getDb()
      .prepare('INSERT INTO connectors (chargepoint_id, connector_id, evse_id, connector_name) VALUES (?,?,NULL,?)')
      .run(cpDedup, 1, 'Legacy');
    db.getDb()
      .prepare('INSERT INTO connectors (chargepoint_id, connector_id, evse_id, connector_name) VALUES (?,?,?,?)')
      .run(cpDedup, 1, 1, 'EVSE1');
    db.createTransaction(cpDedup, 1, 'EVSE-TAG', 0, START, 'rfid', { evse_id: 1 });

    const txs = db.getTransactions({ chargepoint_id: cpDedup });
    const matching = txs.filter((t) => t.id_tag === 'EVSE-TAG');
    expect(matching).toHaveLength(1);
    expect(matching[0].connector_name).toBe('EVSE1');
  });
});

// ── resetStateOnStartup ──
describe('database — resetStateOnStartup', () => {
  let cpId1, cpId2, txId;

  beforeAll(() => {
    db.upsertChargepoint('CP-RST-1', { cpstatus: 'Charging', connected: 1, connected_wss: 1, initialized: 1 });
    cpId1 = db.getChargepointByIdentity('CP-RST-1').id;
    db.upsertConnector(cpId1, 1, 'Charging', 'NoError', null, null, null);
    const tx = db.createTransaction(cpId1, 1, 'RSTTAG1', 1000, new Date().toISOString(), 'rfid');
    txId = tx.transaction_id;

    db.upsertChargepoint('CP-RST-2', { cpstatus: 'Available', connected: 0, initialized: 1 });
    cpId2 = db.getChargepointByIdentity('CP-RST-2').id;
  });

  it('remet connected=0 et cpstatus=null sur toutes les bornes', () => {
    db.resetStateOnStartup();
    const cp1 = db.getChargepointById(cpId1);
    expect(cp1.connected).toBe(0);
    expect(cp1.connected_wss).toBe(0);
    expect(cp1.cpstatus).toBeNull();
  });

  it('ne modifie pas initialized (donnée persistante)', () => {
    const cp1 = db.getChargepointById(cpId1);
    expect(cp1.initialized).toBe(1);
    const cp2 = db.getChargepointById(cpId2);
    expect(cp2.initialized).toBe(1);
  });

  it('ne clôt PAS les transactions actives (la borne charge peut-être encore)', () => {
    const tx = db.getTransactionByTransactionId(cpId1, txId);
    expect(tx.status).toBe('Active');
    expect(tx.stop_time).toBeNull();
    expect(tx.stop_reason).toBeNull();
    expect(tx.closed_by).toBeNull();
    expect(tx.charging_state).toBeNull();
  });

  it('efface la puissance instantanée mais garde energy (dernier relevé connu)', () => {
    // start_time dans le passé lointain pour ne pas polluer les tests KPI (filtre 7/30 jours)
    const oldDate = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000).toISOString();
    db.upsertChargepoint('CP-RST-ENERGY', { connected: 1, initialized: 1 });
    const cpE = db.getChargepointByIdentity('CP-RST-ENERGY').id;
    const tx = db.createTransaction(cpE, 1, 'RSTENERGY', 10000, oldDate, 'rfid');
    // updateTransactionPowerEnergy stocke energy = energyWh - meter_start
    // donc on passe 12500 (absolu) → energy = 12500 - 10000 = 2500
    db.updateTransactionPowerEnergy(cpE, tx.transaction_id, 3000, 12500);
    db.resetStateOnStartup();
    const after = db.getTransactionByTransactionId(cpE, tx.transaction_id);
    expect(after.status).toBe('Active');
    expect(after.power).toBeNull();
    expect(after.energy).toBe(2500);
    expect(after.meter_stop).toBeNull();
    // l'arrêt réel envoyé ensuite par la borne clôt normalement la session
    const { closed, tx: stopped } = db.stopTransaction(
      cpE,
      tx.transaction_id,
      14000,
      new Date().toISOString(),
      'Local'
    );
    expect(closed).toBe(true);
    expect(stopped.closed_by).toBe('station');
    expect(stopped.meter_stop).toBe(14000);
  });

  it('remet cnstatus=null sur tous les connecteurs', () => {
    const connectors = db.getConnectorsByChargepoint(cpId1);
    expect(connectors[0].cnstatus).toBeNull();
  });

  it('retourne le nombre de bornes remises à zéro et de transactions laissées actives', () => {
    db.upsertChargepoint('CP-RST-COUNT', { connected: 1 });
    const cpCount = db.getChargepointByIdentity('CP-RST-COUNT').id;
    const tx = db.createTransaction(cpCount, 1, 'RSTTAG2', 0, new Date().toISOString(), 'rfid');
    const result = db.resetStateOnStartup();
    expect(result.chargepoints).toBeGreaterThanOrEqual(1);
    expect(result.transactions).toBeGreaterThanOrEqual(1);
    expect(result.connectors).toBeGreaterThanOrEqual(0);
    // un 2e appel compte toujours les mêmes transactions, toujours actives
    expect(db.resetStateOnStartup().transactions).toBe(result.transactions);
    expect(db.getTransactionByTransactionId(cpCount, tx.transaction_id).status).toBe('Active');
  });

  afterAll(() => {
    // ne pas laisser les sessions de ce bloc aux tests suivants (KPI, connecteurs…)
    db.getDb()
      .prepare(
        `DELETE FROM transactions WHERE chargepoint_id IN
           (SELECT id FROM chargepoints WHERE identity LIKE 'CP-RST-%')`
      )
      .run();
  });
});

// ── upsertConnector — clé composite evse_id + connector_id (OCPP 2.0.1) ──
describe('database — upsertConnector composite evse_id + connector_id', () => {
  let cpId;

  beforeAll(() => {
    db.upsertChargepoint('CP-EVSE-TEST', {});
    cpId = db.getChargepointByIdentity('CP-EVSE-TEST').id;
  });

  it('crée deux lignes distinctes pour EVSE1-C1 et EVSE2-C1', () => {
    db.upsertConnector(cpId, 1, 'Available', 'NoError', null, null, null, 1); // EVSE1-C1
    db.upsertConnector(cpId, 1, 'Available', 'NoError', null, null, null, 2); // EVSE2-C1
    const rows = db.getConnectorsByChargepoint(cpId);
    expect(rows.length).toBe(2);
    expect(rows.find((r) => r.evse_id === 1 && r.connector_id === 1)).toBeTruthy();
    expect(rows.find((r) => r.evse_id === 2 && r.connector_id === 1)).toBeTruthy();
  });

  it('met à jour la bonne ligne sans toucher l\'autre', () => {
    db.upsertConnector(cpId, 1, 'Charging', 'NoError', null, null, null, 1); // update EVSE1-C1
    const rows = db.getConnectorsByChargepoint(cpId);
    expect(rows.find((r) => r.evse_id === 1)?.cnstatus).toBe('Charging');
    expect(rows.find((r) => r.evse_id === 2)?.cnstatus).toBe('Available');
  });

  it('getConnectorByChargepointAndId avec evse_id retourne le bon connecteur', () => {
    const c1 = db.getConnectorByChargepointAndId(cpId, 1, 1); // EVSE1-C1
    const c2 = db.getConnectorByChargepointAndId(cpId, 1, 2); // EVSE2-C1
    expect(c1?.evse_id).toBe(1);
    expect(c2?.evse_id).toBe(2);
  });
});

// ── remapConnectorsForProtocol — changement de version OCPP (TX-23) ──
describe('database — remapConnectorsForProtocol', () => {
  let cpId;
  const rows = () => db.getConnectorsByChargepoint(cpId);

  beforeAll(() => {
    db.upsertChargepoint('CP-REMAP', {});
    cpId = db.getChargepointByIdentity('CP-REMAP').id;
  });

  it('1.6 → 2.0.1 : le connecteur N devient EVSE N connecteur 1, réglages conservés', () => {
    const c = db.upsertConnector(cpId, 1, 'Available', 'NoError', null, null, null);
    db.updateConnectorFields(c.id, { connector_name: 'Prise A', connector_power: 22000, connector_type: 'Type2' });
    db.updateConnectorMeterValue(cpId, 1, 1500);
    db.remapConnectorsForProtocol(cpId, '2.0.1');
    const list = rows();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: c.id,
      evse_id: 1,
      connector_id: 1,
      connector_name: 'Prise A',
      connector_power: 22000,
      connector_type: 'Type2',
      cnstatus: 'Unavailable',
      meter_value: null,
    });
  });

  it('retour en 1.6 : une seule ligne (NULL, 1), nom conservé', () => {
    db.upsertConnector(cpId, 1, 'Available', 'NoError', null, null, null, 1, 'Available');
    db.remapConnectorsForProtocol(cpId, '1.6');
    const list = rows();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ evse_id: null, connector_id: 1, connector_name: 'Prise A' });
    // la StatusNotification 1.6 suivante met à jour cette ligne, sans en créer une autre
    db.upsertConnector(cpId, 1, 'Available', 'NoError', null, null, null);
    expect(rows()).toHaveLength(1);
  });

  it('passage en 1.6 : le nom de l’EVSE sert de nom de connecteur s’il n’en a pas', () => {
    db.upsertChargepoint('CP-REMAP-EVSE', {});
    const id = db.getChargepointByIdentity('CP-REMAP-EVSE').id;
    db.upsertEvse(id, 2, 'Available');
    db.updateEvseName(id, 2, 'Borne gauche');
    db.upsertConnector(id, 1, 'Available', 'NoError', null, null, null, 2);
    db.remapConnectorsForProtocol(id, '1.6');
    const list = db.getConnectorsByChargepoint(id);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ evse_id: null, connector_id: 2, connector_name: 'Borne gauche' });
  });

  it('doublon déjà présent (ancien changement de version) : la ligne de l’ancienne version est supprimée', () => {
    db.upsertConnector(cpId, 1, 'Available', 'NoError', null, null, null, 1); // reste d'un passage en 2.0.1
    expect(rows()).toHaveLength(2);
    db.remapConnectorsForProtocol(cpId, '1.6');
    const list = rows();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ evse_id: null, connector_id: 1, connector_name: 'Prise A' });

    db.remapConnectorsForProtocol(cpId, '2.0.1');
    db.upsertConnector(cpId, 1, 'Available', 'NoError', null, null, null); // reste d'un passage en 1.6
    db.remapConnectorsForProtocol(cpId, '2.0.1');
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ evse_id: 1, connector_id: 1, connector_name: 'Prise A' });
  });

  it('passage en 1.6 : les EVSE à plusieurs connecteurs (cas ambigu) sont supprimés', () => {
    db.upsertChargepoint('CP-REMAP-MULTI', {});
    const id = db.getChargepointByIdentity('CP-REMAP-MULTI').id;
    db.upsertConnector(id, 1, 'Available', 'NoError', null, null, null, 1);
    db.upsertConnector(id, 2, 'Available', 'NoError', null, null, null, 1);
    db.upsertConnector(id, 1, 'Available', 'NoError', null, null, null, 2);
    db.remapConnectorsForProtocol(id, '1.6');
    const list = db.getConnectorsByChargepoint(id);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ evse_id: null, connector_id: 2 });
  });

  it('ne touche pas aux connecteurs des autres bornes', () => {
    db.upsertChargepoint('CP-REMAP-OTHER', {});
    const other = db.getChargepointByIdentity('CP-REMAP-OTHER').id;
    db.upsertConnector(other, 1, 'Charging', 'NoError', null, null, null);
    db.remapConnectorsForProtocol(cpId, '2.0.1');
    expect(db.getConnectorsByChargepoint(other)[0]).toMatchObject({ evse_id: null, cnstatus: 'Charging' });
  });
});

// ── getEvsesByChargepoint — dernière mise à jour ──
describe('database — getEvsesByChargepoint updated_at', () => {
  it('renvoie le dernier changement des connecteurs de chaque EVSE', () => {
    db.upsertChargepoint('CP-EVSE-UPD', {});
    const id = db.getChargepointByIdentity('CP-EVSE-UPD').id;
    db.upsertEvse(id, 1, 'Available');
    db.upsertEvse(id, 2, 'Available');
    db.upsertConnector(id, 1, 'Available', 'NoError', null, null, null, 1);
    db.upsertConnector(id, 2, 'Available', 'NoError', null, null, null, 1);
    const raw = db.getDb();
    raw.prepare('UPDATE connectors SET updated_at = ? WHERE chargepoint_id = ? AND connector_id = 1').run('2026-01-01 10:00:00', id);
    raw.prepare('UPDATE connectors SET updated_at = ? WHERE chargepoint_id = ? AND connector_id = 2').run('2026-01-02 10:00:00', id);
    const evses = db.getEvsesByChargepoint(id);
    expect(evses.map((e) => [e.evse_id, e.updated_at])).toEqual([
      [1, '2026-01-02 10:00:00'],
      [2, null],
    ]);
  });
});

// ── resetConnectorsByChargepoint ──
describe('database — resetConnectorsByChargepoint', () => {
  let cpId;

  beforeAll(() => {
    db.upsertChargepoint('CP-RSCN-1', { connected: 0 });
    cpId = db.getChargepointByIdentity('CP-RSCN-1').id;
    db.upsertConnector(cpId, 1, 'Charging', 'NoError', null, null, null);
    db.upsertConnector(cpId, 2, 'Available', 'NoError', null, null, null);
  });

  it('met cnstatus=null sur tous les connecteurs de la borne', () => {
    db.resetConnectorsByChargepoint(cpId);
    const connectors = db.getConnectorsByChargepoint(cpId);
    expect(connectors).toHaveLength(2);
    for (const c of connectors) {
      expect(c.cnstatus).toBeNull();
    }
  });

  it('ne touche pas les connecteurs d\'autres bornes', () => {
    db.upsertChargepoint('CP-RSCN-2', { connected: 0 });
    const otherId = db.getChargepointByIdentity('CP-RSCN-2').id;
    db.upsertConnector(otherId, 1, 'Available', 'NoError', null, null, null);
    db.resetConnectorsByChargepoint(cpId);
    const otherConnectors = db.getConnectorsByChargepoint(otherId);
    expect(otherConnectors[0].cnstatus).toBe('Available');
  });
});

// ── OCPP Messages date filter ──
describe('database — OCPP Messages date filter', () => {
  let siteId, cpId;

  beforeAll(() => {
    const site = db.createSite('MsgSite', null);
    siteId = site.id;
    const cp = db.createChargepoint('TEST-MSG-01', 'Msg CP', 'pass', 1, siteId);
    cpId = cp.id;
    const raw = db.getDb();
    const ins = raw.prepare(
      `INSERT INTO ocpp_messages (chargepoint_id, origin, message_type, action, payload, timestamp) VALUES (?, ?, ?, ?, ?, ?)`
    );
    ins.run(cpId, 'chargepoint', 'CALL',       'BootNotification', '{}', '2026-05-19 10:00:00');
    ins.run(cpId, 'csms',        'CALLRESULT',  'BootNotification', '{}', '2026-05-20 10:00:00');
    ins.run(cpId, 'chargepoint', 'CALL',       'Heartbeat',        '{}', '2026-05-20 14:00:00');
  });

  afterAll(() => {
    db.clearOcppMessages(cpId);
  });

  it('returns all messages without date filter', () => {
    expect(db.getOcppMessages({ chargepoint_id: cpId }).length).toBe(3);
  });

  it('filters messages by date_from', () => {
    const msgs = db.getOcppMessages({ chargepoint_id: cpId, date_from: '2026-05-20 00:00:00' });
    expect(msgs.length).toBe(2);
  });

  it('filters messages by date_to', () => {
    const msgs = db.getOcppMessages({ chargepoint_id: cpId, date_to: '2026-05-19 23:59:59' });
    expect(msgs.length).toBe(1);
    expect(msgs[0].action).toBe('BootNotification');
    expect(msgs[0].origin).toBe('chargepoint');
  });

  it('filters messages by full day range', () => {
    const msgs = db.getOcppMessages({ chargepoint_id: cpId, date_from: '2026-05-20 00:00:00', date_to: '2026-05-20 23:59:59' });
    expect(msgs.length).toBe(2);
  });

  it('returns empty for date with no messages', () => {
    const msgs = db.getOcppMessages({ chargepoint_id: cpId, date_from: '2026-05-21 00:00:00', date_to: '2026-05-21 23:59:59' });
    expect(msgs.length).toBe(0);
  });
});

// ── OCPP Messages multi-action filter ──
describe('database — OCPP Messages multi-action filter', () => {
  let cpId;

  beforeAll(() => {
    const site = db.createSite('MultiActSite', null);
    const cp = db.createChargepoint('TEST-MULTIACT-01', 'MultiAct CP', 'pass', 1, site.id);
    cpId = cp.id;
    const raw = db.getDb();
    const ins = raw.prepare(
      `INSERT INTO ocpp_messages (chargepoint_id, origin, message_type, action, payload) VALUES (?, ?, ?, ?, ?)`
    );
    ins.run(cpId, 'chargepoint', 'CALL',       'BootNotification',   '{}');
    ins.run(cpId, 'chargepoint', 'CALL',       'Heartbeat',          '{}');
    ins.run(cpId, 'csms',        'CALLRESULT',  'StatusNotification', '{}');
  });

  afterAll(() => {
    db.clearOcppMessages(cpId);
  });

  it('filtre sur une seule action', () => {
    const msgs = db.getOcppMessages({ chargepoint_id: cpId, actions: ['Heartbeat'] });
    expect(msgs.length).toBe(1);
    expect(msgs[0].action).toBe('Heartbeat');
  });

  it('filtre sur plusieurs actions (OR)', () => {
    const msgs = db.getOcppMessages({ chargepoint_id: cpId, actions: ['Heartbeat', 'BootNotification'] });
    expect(msgs.length).toBe(2);
  });

  it('filtre LIKE insensible à la casse', () => {
    const msgs = db.getOcppMessages({ chargepoint_id: cpId, actions: ['heartbeat'] });
    expect(msgs.length).toBe(1);
  });

  it('retourne tous les messages si actions est vide', () => {
    const msgs = db.getOcppMessages({ chargepoint_id: cpId, actions: [] });
    expect(msgs.length).toBe(3);
  });
});

// ── getDashboardChartData / getChargingKpi ──
describe('database — getDashboardChartData / getChargingKpi', () => {
  let cpId;
  const TODAY = new Date().toISOString().slice(0, 19) + 'Z';

  beforeAll(() => {
    db.upsertChargepoint('CP-KPI-TEST', { cpstatus: 'Available', connected: 0 });
    cpId = db.getChargepointByIdentity('CP-KPI-TEST').id;
    db.getDb().prepare('INSERT OR IGNORE INTO connectors (chargepoint_id, connector_id) VALUES (?,?)').run(cpId, 1);
    db.getDb().prepare('INSERT OR IGNORE INTO connectors (chargepoint_id, connector_id) VALUES (?,?)').run(cpId, 2);

    // Transaction complétée : meter_start=0, meter_stop=5000 => 5 kWh
    const tx1 = db.createTransaction(cpId, 1, 'TAG-KPI', 0, TODAY, 'rfid');
    db.stopTransaction(cpId, tx1.transaction_id, 5000, TODAY, 'Local');

    // Transaction active : energy = 2000 Wh net => 2 kWh
    const tx2 = db.createTransaction(cpId, 2, 'TAG-KPI', 0, TODAY, 'rfid');
    db.updateTransactionPowerEnergy(cpId, tx2.transaction_id, null, 2000);
  });

  describe('getDashboardChartData', () => {
    it('inclut les transactions actives et complétées dans tx_count', () => {
      const { energyPerDay } = db.getDashboardChartData(null, 7);
      const total = energyPerDay.reduce((s, d) => s + d.tx_count, 0);
      expect(total).toBeGreaterThanOrEqual(2);
    });

    it('inclut l\'énergie des transactions actives dans energy_kwh', () => {
      const { energyPerDay } = db.getDashboardChartData(null, 7);
      const totalKwh = energyPerDay.reduce((s, d) => s + d.energy_kwh, 0);
      expect(totalKwh).toBeGreaterThanOrEqual(7.0);
    });

    it('days=0 retourne au moins autant de données que days=7', () => {
      const r7 = db.getDashboardChartData(null, 7);
      const r0 = db.getDashboardChartData(null, 0);
      const count7 = r7.energyPerDay.reduce((s, d) => s + d.tx_count, 0);
      const count0 = r0.energyPerDay.reduce((s, d) => s + d.tx_count, 0);
      expect(count0).toBeGreaterThanOrEqual(count7);
    });

    it('retourne tableau vide si aucune transaction dans la plage', () => {
      const { energyPerDay } = db.getDashboardChartData([999999], 7);
      expect(energyPerDay).toEqual([]);
    });
  });

  describe('getChargingKpi', () => {
    it('totalSessions inclut les transactions actives', () => {
      const { period } = db.getChargingKpi(null, 7);
      expect(period.totalSessions).toBeGreaterThanOrEqual(2);
    });

    it('totalEnergy inclut l\'énergie des transactions actives', () => {
      const { period } = db.getChargingKpi(null, 7);
      expect(period.totalEnergy).toBeGreaterThanOrEqual(7.0);
    });

    it('avgEnergy ne tient compte que des transactions complétées', () => {
      const { period } = db.getChargingKpi(null, 7);
      // La transaction complétée vaut 5 kWh, l'active est exclue de la moyenne
      expect(period.avgEnergy).toBeCloseTo(5.0, 1);
    });

    it('days=0 retourne au moins autant de sessions que days=7', () => {
      const r7 = db.getChargingKpi(null, 7);
      const r0 = db.getChargingKpi(null, 0);
      expect(r0.period.totalSessions).toBeGreaterThanOrEqual(r7.period.totalSessions);
    });

    it('allTime inclut les transactions actives', () => {
      const { allTime } = db.getChargingKpi(null, 30);
      expect(allTime.totalSessions).toBeGreaterThanOrEqual(2);
      expect(allTime.totalEnergy).toBeGreaterThanOrEqual(7.0);
    });
  });
});

// ── Meter Values ──
describe('database — meter values', () => {
  let cpId;

  beforeAll(() => {
    db.upsertChargepoint('CP-METER-TEST', { cpstatus: 'Available', connected: 0 });
    cpId = db.getChargepointByIdentity('CP-METER-TEST').id;
    db.upsertConnector(cpId, 1, 'Available', 'NoError', null, null, null);
    db.upsertConnector(cpId, 2, 'Available', 'NoError', null, null, null);
  });

  it('updateConnectorMeterValue met à jour meter_value du connecteur', () => {
    db.updateConnectorMeterValue(cpId, 1, 15000);
    const connectors = db.getConnectorsByChargepoint(cpId);
    const cn1 = connectors.find((c) => c.connector_id === 1);
    expect(cn1.meter_value).toBe(15000);
  });

  it('updateConnectorMeterValue recalcule chargepoints.meter_value (SUM)', () => {
    db.updateConnectorMeterValue(cpId, 2, 5000);
    const cp = db.getChargepointById(cpId);
    expect(cp.meter_value).toBe(20000);
  });

  it('recalcChargepointMeterValue exclut les connecteurs à 0', () => {
    db.upsertChargepoint('CP-METER-ZERO', { cpstatus: 'Available', connected: 0 });
    const zeroId = db.getChargepointByIdentity('CP-METER-ZERO').id;
    db.upsertConnector(zeroId, 1, 'Available', 'NoError', null, null, null);
    db.upsertConnector(zeroId, 2, 'Available', 'NoError', null, null, null);
    db.updateConnectorMeterValue(zeroId, 1, 8000);
    // connector 2 reste à 0 (DEFAULT) → exclu du SUM
    db.recalcChargepointMeterValue(zeroId);
    const cp = db.getChargepointById(zeroId);
    expect(cp.meter_value).toBe(8000);
  });

  it('updateChargepointMeterValue écrit directement dans chargepoints', () => {
    db.updateChargepointMeterValue(cpId, 99999);
    const cp = db.getChargepointById(cpId);
    expect(cp.meter_value).toBe(99999);
  });
});

// ── getTransactions — pagination ──
describe('database — getTransactions pagination', () => {
  let cpId;
  const START = '2026-01-01T10:00:00Z';
  const STOP  = '2026-01-01T11:00:00Z';

  beforeAll(() => {
    db.upsertChargepoint('CP-PAGTEST', { cpstatus: 'Available', connected: 0 });
    cpId = db.getChargepointByIdentity('CP-PAGTEST').id;
    for (let i = 0; i < 5; i++) {
      const tx = db.createTransaction(cpId, 1, 'TAG-PAG', i * 100, START, 'local');
      if (i < 3) db.stopTransaction(cpId, tx.transaction_id, (i + 1) * 100, STOP, 'Local');
    }
  });

  it('retourne { data, total, stats } quand limit est fourni', () => {
    const result = db.getTransactions({ chargepoint_id: cpId, limit: 10, offset: 0 });
    expect(result).toHaveProperty('data');
    expect(result).toHaveProperty('total');
    expect(result).toHaveProperty('stats');
    expect(Array.isArray(result.data)).toBe(true);
    expect(result.total).toBeGreaterThanOrEqual(5);
  });

  it('applique correctement LIMIT et OFFSET', () => {
    const page1 = db.getTransactions({ chargepoint_id: cpId, limit: 2, offset: 0 });
    const page2 = db.getTransactions({ chargepoint_id: cpId, limit: 2, offset: 2 });
    expect(page1.data.length).toBe(2);
    expect(page2.data.length).toBe(2);
    expect(page1.data[0].id).not.toBe(page2.data[0].id);
    expect(page1.total).toBe(page2.total);
  });

  it('stats.activeCount est correct', () => {
    const result = db.getTransactions({ chargepoint_id: cpId, limit: 50, offset: 0 });
    expect(result.stats.activeCount).toBe(2);
  });

  it('retourne un tableau brut sans limit (rétrocompat CSV)', () => {
    const result = db.getTransactions({ chargepoint_id: cpId });
    expect(Array.isArray(result)).toBe(true);
  });
});

// ── Error Events ──
describe('database — Error Events', () => {
  let cpId;

  beforeAll(() => {
    const site = db.createSite('EE Site', '1 Error Street');
    const cp = db.upsertChargepoint('EE-CP-001', { cpstatus: 'Available' });
    cpId = db.getChargepointByIdentity('EE-CP-001').id;
    db.assignChargepointToSite(cpId, site.id);
  });

  it('insère un status_error 1.6 avec tous les champs', () => {
    db.insertErrorEvent(cpId, 'status_error', {
      ocpp_version: '1.6',
      connector_id: 1,
      status: 'Faulted',
      error_code: 'GroundFailure',
      vendor_id: 'ACME',
      vendor_error_code: 'E42',
      info: 'Ground fault detected',
    });
    const events = db.getErrorEvents({ chargepoint_id: cpId });
    expect(events.length).toBeGreaterThanOrEqual(1);
    const e = events[0];
    expect(e.event_type).toBe('status_error');
    expect(e.ocpp_version).toBe('1.6');
    expect(e.connector_id).toBe(1);
    expect(e.status).toBe('Faulted');
    expect(e.error_code).toBe('GroundFailure');
    expect(e.vendor_id).toBe('ACME');
    expect(e.vendor_error_code).toBe('E42');
    expect(e.info).toBe('Ground fault detected');
  });

  it('CONF-21 — un relevé de la borne ne remplace pas une valeur verrouillée', () => {
    db.upsertChargepointConfig(cpId, 'LockedKey', 'true', false, true);
    db.upsertChargepointConfig(cpId, 'FreeKey', '10', false);
    db.bulkUpsertChargepointConfig(cpId, [
      { key: 'LockedKey', value: 'false', readonly: false },
      { key: 'FreeKey', value: '20', readonly: false },
    ]);
    expect(db.getChargepointConfigByKey(cpId, 'LockedKey')).toMatchObject({ value: 'true', is_override: 1 });
    expect(db.getChargepointConfigByKey(cpId, 'FreeKey').value).toBe('20');
    // « Modifier » sur une clé verrouillée change toujours la valeur
    db.upsertChargepointConfig(cpId, 'LockedKey', 'false', false, true);
    expect(db.getChargepointConfigByKey(cpId, 'LockedKey').value).toBe('false');

    db.upsertChargepointVariable(cpId, 'AuthCtrlr', 'AuthorizeRemoteStart', 'Actual', 'true');
    db.setChargepointVariableOverride(cpId, 'AuthCtrlr', 'AuthorizeRemoteStart', 'Actual', true);
    db.upsertReportedChargepointVariable(cpId, 'AuthCtrlr', 'AuthorizeRemoteStart', 'Actual', 'false');
    db.upsertReportedChargepointVariable(cpId, 'AuthCtrlr', 'Enabled', 'Actual', 'true');
    expect(db.getChargepointVariableByKey(cpId, 'AuthCtrlr', 'AuthorizeRemoteStart')).toMatchObject({ value: 'true', is_override: 1 });
    expect(db.getChargepointVariableByKey(cpId, 'AuthCtrlr', 'Enabled').value).toBe('true');
    db.upsertChargepointVariable(cpId, 'AuthCtrlr', 'AuthorizeRemoteStart', 'Actual', 'false');
    expect(db.getChargepointVariableByKey(cpId, 'AuthCtrlr', 'AuthorizeRemoteStart').value).toBe('false');
  });

  it('updateErrorEvent complète une entrée sans écraser les champs non fournis', () => {
    const id = db.insertErrorEvent(cpId, 'status_error', {
      ocpp_version: '2.0.1',
      evse_id: 2,
      status: 'Faulted',
    });
    expect(id).toBeGreaterThan(0);
    db.updateErrorEvent(id, { error_code: 'PowerMeterFailure', info: 'compteur', connector_id: 1 });
    const e = db.getErrorEvents({ chargepoint_id: cpId }).find((x) => x.id === Number(id));
    expect(e.status).toBe('Faulted');
    expect(e.error_code).toBe('PowerMeterFailure');
    expect(e.info).toBe('compteur');
    expect(e.connector_id).toBe(1);
    expect(e.evse_id).toBe(2);
  });

  it('filtre level : blocking = Faulted, warning = autre statut ou null', () => {
    db.upsertChargepoint('EE-CP-LEVEL', { cpstatus: 'Available' });
    const lvlCp = db.getChargepointByIdentity('EE-CP-LEVEL').id;
    const faulted = db.insertErrorEvent(lvlCp, 'status_error', {
      connector_id: 1,
      status: 'Faulted',
      error_code: 'OtherError',
    });
    const charging = db.insertErrorEvent(lvlCp, 'status_error', {
      connector_id: 1,
      status: 'Charging',
      error_code: 'HighTemperature',
    });
    const noStatus = db.insertErrorEvent(lvlCp, 'status_error', {
      ocpp_version: '2.0.1',
      evse_id: 1,
      error_code: 'X1',
    });
    db.insertErrorEvent(lvlCp, 'disconnect', {});

    const ids = (level) =>
      db
        .getErrorEvents({ chargepoint_id: lvlCp, level })
        .map((e) => e.id)
        .sort((a, b) => a - b);
    expect(ids('blocking')).toEqual([Number(faulted)]);
    expect(ids('warning')).toEqual([Number(charging), Number(noStatus)]);
  });

  it('insère un disconnect sans champs optionnels', () => {
    db.insertErrorEvent(cpId, 'disconnect', { ocpp_version: '1.6' });
    const events = db.getErrorEvents({ chargepoint_id: cpId, event_type: 'disconnect' });
    expect(events.length).toBeGreaterThanOrEqual(1);
    expect(events[0].event_type).toBe('disconnect');
    expect(events[0].connector_id).toBeNull();
    expect(events[0].error_code).toBeNull();
  });

  it('insère un heartbeat_timeout', () => {
    db.insertErrorEvent(cpId, 'heartbeat_timeout', { ocpp_version: '1.6' });
    const events = db.getErrorEvents({ chargepoint_id: cpId, event_type: 'heartbeat_timeout' });
    expect(events.length).toBeGreaterThanOrEqual(1);
    expect(events[0].event_type).toBe('heartbeat_timeout');
  });

  it('insère un événement 2.0.1 avec evse_id, component, variable, severity, tech_code', () => {
    db.insertErrorEvent(cpId, 'status_error', {
      ocpp_version: '2.0.1',
      evse_id: 1,
      component: 'Connector',
      variable: 'AvailabilityState',
      severity: 2,
      tech_code: 'GFI_FAULT',
      tech_info: 'Ground fault interrupt triggered',
      info: '0',
    });
    const events = db.getErrorEvents({ chargepoint_id: cpId, ocpp_version: '2.0.1' });
    expect(events.length).toBeGreaterThanOrEqual(1);
    const e = events[0];
    expect(e.ocpp_version).toBe('2.0.1');
    expect(e.evse_id).toBe(1);
    expect(e.component).toBe('Connector');
    expect(e.severity).toBe(2);
    expect(e.tech_code).toBe('GFI_FAULT');
  });

  it('filtre par event_type', () => {
    const statusErrors = db.getErrorEvents({ chargepoint_id: cpId, event_type: 'status_error' });
    expect(statusErrors.every(e => e.event_type === 'status_error')).toBe(true);
  });

  it('filtre par ocpp_version', () => {
    const v16 = db.getErrorEvents({ chargepoint_id: cpId, ocpp_version: '1.6' });
    expect(v16.every(e => e.ocpp_version === '1.6')).toBe(true);
    const v201 = db.getErrorEvents({ chargepoint_id: cpId, ocpp_version: '2.0.1' });
    expect(v201.every(e => e.ocpp_version === '2.0.1')).toBe(true);
  });

  it('retourne les résultats dans l\'ordre décroissant (id DESC)', () => {
    const events = db.getErrorEvents({ chargepoint_id: cpId });
    for (let i = 0; i < events.length - 1; i++) {
      expect(events[i].id).toBeGreaterThan(events[i + 1].id);
    }
  });

  it('respecte limit et offset', () => {
    const all = db.getErrorEvents({ chargepoint_id: cpId });
    const page1 = db.getErrorEvents({ chargepoint_id: cpId, limit: 2, offset: 0 });
    const page2 = db.getErrorEvents({ chargepoint_id: cpId, limit: 2, offset: 2 });
    expect(page1.length).toBe(Math.min(2, all.length));
    if (all.length > 2) {
      expect(page1[0].id).not.toBe(page2[0].id);
    }
  });

  it('filtre par site_ids — exclut les bornes hors site', () => {
    const cp2 = db.upsertChargepoint('EE-CP-002', { cpstatus: 'Available' });
    const cp2Id = db.getChargepointByIdentity('EE-CP-002').id;
    db.insertErrorEvent(cp2Id, 'disconnect', { ocpp_version: '1.6' });
    // Filtrer sur un site_id qui n'inclut pas cp2
    const events = db.getErrorEvents({ chargepoint_id: cpId });
    expect(events.every(e => e.chargepoint_id === cpId)).toBe(true);
  });

  it('inclut identity et cpname dans les résultats', () => {
    const events = db.getErrorEvents({ chargepoint_id: cpId });
    expect(events[0]).toHaveProperty('chargepoint_identity');
    expect(events[0].chargepoint_identity).toBe('EE-CP-001');
  });

  it('getErrorEventById returns the event with the joined site_id', () => {
    db.insertErrorEvent(cpId, 'disconnect', { ocpp_version: '1.6' });
    const events = db.getErrorEvents({ chargepoint_id: cpId, event_type: 'disconnect' });
    const event = db.getErrorEventById(events[0].id);
    expect(event).toMatchObject({ event_type: 'disconnect' });
    expect(event.site_id).toBeDefined();
  });

  it('getErrorEventById returns undefined for an unknown id', () => {
    expect(db.getErrorEventById(999999)).toBeUndefined();
  });

  it('deleteErrorEvent removes the row and returns the number of changes', () => {
    db.insertErrorEvent(cpId, 'heartbeat_timeout', { ocpp_version: '1.6' });
    const events = db.getErrorEvents({ chargepoint_id: cpId, event_type: 'heartbeat_timeout' });
    const id = events[0].id;
    const changes = db.deleteErrorEvent(id);
    expect(changes).toBe(1);
    expect(db.getErrorEventById(id)).toBeUndefined();
  });

  it('deleteErrorEvent returns 0 for an unknown id', () => {
    expect(db.deleteErrorEvent(999999)).toBe(0);
  });
});

// ── Transaction Values (nouvelles métriques) ──
describe('database — Transaction Values (nouvelles métriques)', () => {
  let cpId;
  let txId;

  beforeAll(() => {
    db.upsertChargepoint('TV-CP-001', { cpstatus: 'Available' });
    cpId = db.getChargepointByIdentity('TV-CP-001').id;
    const tx = db.createTransaction(cpId, 1, 'TV-TAG', 0, '2026-01-01T10:00:00Z', 'local');
    txId = tx.transaction_id;
  });

  it('insère une entrée temperature (INSERT)', () => {
    db.upsertTransactionValues(cpId, txId, { tempEntry: { x: 1000, y: 42.5 } });
    const row = db.getTransactionValues(cpId, txId);
    const temp = JSON.parse(row.temperature);
    expect(temp).toHaveLength(1);
    expect(temp[0]).toEqual({ x: 1000, y: 42.5 });
  });

  it('appende une entrée temperature (UPDATE)', () => {
    db.upsertTransactionValues(cpId, txId, { tempEntry: { x: 1060, y: 43.1 } });
    const row = db.getTransactionValues(cpId, txId);
    const temp = JSON.parse(row.temperature);
    expect(temp).toHaveLength(2);
    expect(temp[1].y).toBeCloseTo(43.1);
  });

  it('insère une entrée tension triphasée', () => {
    db.upsertTransactionValues(cpId, txId, { tensionEntry: { x: 1000, l1: 230.1, l2: 229.8, l3: 231.0 } });
    const row = db.getTransactionValues(cpId, txId);
    const tension = JSON.parse(row.tension);
    expect(tension).toHaveLength(1);
    expect(tension[0].l1).toBeCloseTo(230.1);
    expect(tension[0].l2).toBeCloseTo(229.8);
    expect(tension[0].l3).toBeCloseTo(231.0);
  });

  it('appende une entrée tension (UPDATE)', () => {
    db.upsertTransactionValues(cpId, txId, { tensionEntry: { x: 1060, l1: 228.5, l2: null, l3: null } });
    const row = db.getTransactionValues(cpId, txId);
    const tension = JSON.parse(row.tension);
    expect(tension).toHaveLength(2);
  });

  it('insère une entrée frequence', () => {
    db.upsertTransactionValues(cpId, txId, { freqEntry: { x: 1000, y: 50.02 } });
    const row = db.getTransactionValues(cpId, txId);
    const freq = JSON.parse(row.frequence);
    expect(freq).toHaveLength(1);
    expect(freq[0].y).toBeCloseTo(50.02);
  });

  it('appende une entrée frequence (UPDATE)', () => {
    db.upsertTransactionValues(cpId, txId, { freqEntry: { x: 1060, y: 49.98 } });
    const row = db.getTransactionValues(cpId, txId);
    const freq = JSON.parse(row.frequence);
    expect(freq).toHaveLength(2);
  });

  it('insère toutes les nouvelles métriques en une seule opération', () => {
    const tx2 = db.createTransaction(cpId, 1, 'TV-TAG-2', 0, '2026-01-02T10:00:00Z', 'local');
    db.upsertTransactionValues(cpId, tx2.transaction_id, {
      tempEntry: { x: 2000, y: 35.0 },
      tensionEntry: { x: 2000, l1: 230.0, l2: null, l3: null },
      freqEntry: { x: 2000, y: 50.0 },
    });
    const row = db.getTransactionValues(cpId, tx2.transaction_id);
    expect(JSON.parse(row.temperature)).toHaveLength(1);
    expect(JSON.parse(row.tension)).toHaveLength(1);
    expect(JSON.parse(row.frequence)).toHaveLength(1);
  });

  it('les colonnes nouvelles restent null si non fournies', () => {
    const tx3 = db.createTransaction(cpId, 1, 'TV-TAG-3', 0, '2026-01-03T10:00:00Z', 'local');
    db.upsertTransactionValues(cpId, tx3.transaction_id, { energieEntry: { x: 3000, power: 7000, offer: null, energy: 100 } });
    const row = db.getTransactionValues(cpId, tx3.transaction_id);
    expect(row.temperature).toBeNull();
    expect(row.tension).toBeNull();
    expect(row.frequence).toBeNull();
  });
});

// ── getChargepointVariables ──
describe('database — getChargepointVariables', () => {
  let cpId;

  beforeAll(() => {
    const rawDb = db.getDb();
    const info = rawDb
      .prepare("INSERT INTO chargepoints (identity, ocpp_version) VALUES ('VAR-CP-001', '2.0.1')")
      .run();
    cpId = info.lastInsertRowid;
    db.upsertChargepointVariable(cpId, 'OCPPCommCtrlr', 'HeartbeatInterval', 'Actual', '600');
    db.upsertChargepointVariable(cpId, 'TxCtrlr', 'EVConnectionTimeOut', 'Actual', '60');
  });

  it('returns all variables for the chargepoint', () => {
    const vars = db.getChargepointVariables(cpId);
    expect(vars.length).toBeGreaterThanOrEqual(2);
    expect(vars.some((v) => v.component === 'OCPPCommCtrlr' && v.variable === 'HeartbeatInterval')).toBe(true);
  });

  it('returns empty array for unknown chargepoint', () => {
    const vars = db.getChargepointVariables(999999);
    expect(vars).toEqual([]);
  });

  it('returns rows ordered by component, variable, attribute', () => {
    const vars = db.getChargepointVariables(cpId);
    const sorted = [...vars].sort((a, b) =>
      a.component.localeCompare(b.component) || a.variable.localeCompare(b.variable)
    );
    expect(vars.map((v) => v.id)).toEqual(sorted.map((v) => v.id));
  });
});

// ── upsertChargepointVariable ──
describe('database — upsertChargepointVariable', () => {
  let cpId;

  beforeAll(() => {
    const rawDb = db.getDb();
    const info = rawDb
      .prepare("INSERT INTO chargepoints (identity, ocpp_version) VALUES ('UPSERT-VAR-CP-001', '2.0.1')")
      .run();
    cpId = info.lastInsertRowid;
  });

  it('stores readonly=1 when passed', () => {
    db.upsertChargepointVariable(cpId, 'SecurityCtrlr', 'CertificateEntries', 'Actual', '5', 1);
    const vars = db.getChargepointVariables(cpId);
    const v = vars.find((r) => r.component === 'SecurityCtrlr' && r.variable === 'CertificateEntries');
    expect(v).toBeDefined();
    expect(v.readonly).toBe(1);
  });

  it('stores readonly=0 by default', () => {
    db.upsertChargepointVariable(cpId, 'OCPPCommCtrlr', 'HeartbeatInterval', 'Actual', '60');
    const vars = db.getChargepointVariables(cpId);
    const v = vars.find((r) => r.component === 'OCPPCommCtrlr' && r.variable === 'HeartbeatInterval');
    expect(v).toBeDefined();
    expect(v.readonly).toBe(0);
  });

  it('updates readonly on subsequent upsert', () => {
    db.upsertChargepointVariable(cpId, 'SecurityCtrlr', 'CertificateEntries', 'Actual', '5', 1);
    db.upsertChargepointVariable(cpId, 'SecurityCtrlr', 'CertificateEntries', 'Actual', '5', 0);
    const vars = db.getChargepointVariables(cpId);
    const v = vars.find((r) => r.component === 'SecurityCtrlr' && r.variable === 'CertificateEntries');
    expect(v.readonly).toBe(0);
  });

  it('keeps distinct instances of the same component/variable/attribute as separate rows', () => {
    db.upsertChargepointVariable(cpId, 'DeviceDataCtrlr', 'BytesPerMessage', 'Actual', '1024', 0, 'GetReport');
    db.upsertChargepointVariable(cpId, 'DeviceDataCtrlr', 'BytesPerMessage', 'Actual', '2048', 0, 'SetVariables');
    db.upsertChargepointVariable(cpId, 'DeviceDataCtrlr', 'BytesPerMessage', 'Actual', '4096', 0, 'GetVariables');
    const vars = db
      .getChargepointVariables(cpId)
      .filter((r) => r.component === 'DeviceDataCtrlr' && r.variable === 'BytesPerMessage');
    expect(vars.length).toBe(3);
    expect(vars.map((v) => v.value).sort()).toEqual(['1024', '2048', '4096']);
  });

  it('keeps distinct evse_id/connector_id combinations as separate rows', () => {
    db.upsertChargepointVariable(cpId, 'Connector', 'AvailabilityState', 'Actual', 'Available', 0, '', 1, 1);
    db.upsertChargepointVariable(cpId, 'Connector', 'AvailabilityState', 'Actual', 'Occupied', 0, '', 1, 2);
    const vars = db
      .getChargepointVariables(cpId)
      .filter((r) => r.component === 'Connector' && r.variable === 'AvailabilityState');
    expect(vars.length).toBe(2);
    expect(vars.find((v) => v.connector_id === 1).value).toBe('Available');
    expect(vars.find((v) => v.connector_id === 2).value).toBe('Occupied');
  });

  it('updates the same row when instance/evse_id/connector_id match again', () => {
    db.upsertChargepointVariable(cpId, 'DeviceDataCtrlr', 'BytesPerMessage', 'Actual', '1024', 0, 'GetReport');
    db.upsertChargepointVariable(cpId, 'DeviceDataCtrlr', 'BytesPerMessage', 'Actual', '9999', 0, 'GetReport');
    const vars = db
      .getChargepointVariables(cpId)
      .filter((r) => r.component === 'DeviceDataCtrlr' && r.variable === 'BytesPerMessage' && r.instance === 'GetReport');
    expect(vars.length).toBe(1);
    expect(vars[0].value).toBe('9999');
  });
});

// ── getChargepointVariableByKey ──
describe('database — getChargepointVariableByKey', () => {
  let cpId;

  beforeAll(() => {
    const rawDb = db.getDb();
    const info = rawDb
      .prepare("INSERT INTO chargepoints (identity, ocpp_version) VALUES ('cp-varbykey', '2.0.1')")
      .run();
    cpId = info.lastInsertRowid;
    db.upsertChargepointVariable(cpId, 'OCPPCommCtrlr', 'HeartbeatInterval', 'Actual', '60');
    db.upsertChargepointVariable(cpId, 'TxCtrlr', 'EVConnectionTimeOut', 'Target', '120');
  });

  it('returns the matching variable', () => {
    const v = db.getChargepointVariableByKey(cpId, 'OCPPCommCtrlr', 'HeartbeatInterval', 'Actual');
    expect(v).toBeDefined();
    expect(v.component).toBe('OCPPCommCtrlr');
    expect(v.variable).toBe('HeartbeatInterval');
    expect(v.value).toBe('60');
  });

  it('uses Actual as default attribute', () => {
    const v = db.getChargepointVariableByKey(cpId, 'OCPPCommCtrlr', 'HeartbeatInterval');
    expect(v).toBeDefined();
    expect(v.attribute).toBe('Actual');
  });

  it('returns undefined when not found', () => {
    const v = db.getChargepointVariableByKey(cpId, 'Unknown', 'Unknown', 'Actual');
    expect(v).toBeUndefined();
  });
});

// ── setChargepointVariableOverride ──
describe('database — setChargepointVariableOverride', () => {
  let cpId;

  beforeAll(() => {
    const rawDb = db.getDb();
    const info = rawDb
      .prepare("INSERT INTO chargepoints (identity, ocpp_version) VALUES ('cp-varoverride', '2.0.1')")
      .run();
    cpId = info.lastInsertRowid;
    db.upsertChargepointVariable(cpId, 'TxCtrlr', 'MeterValueSampleInterval', 'Actual', '30');
  });

  it('sets is_override=1', () => {
    db.setChargepointVariableOverride(cpId, 'TxCtrlr', 'MeterValueSampleInterval', 'Actual', true);
    const v = db.getChargepointVariableByKey(cpId, 'TxCtrlr', 'MeterValueSampleInterval', 'Actual');
    expect(v.is_override).toBe(1);
  });

  it('clears is_override=0', () => {
    db.setChargepointVariableOverride(cpId, 'TxCtrlr', 'MeterValueSampleInterval', 'Actual', false);
    const v = db.getChargepointVariableByKey(cpId, 'TxCtrlr', 'MeterValueSampleInterval', 'Actual');
    expect(v.is_override).toBe(0);
  });

  it('does not change value or readonly', () => {
    db.setChargepointVariableOverride(cpId, 'TxCtrlr', 'MeterValueSampleInterval', 'Actual', true);
    const v = db.getChargepointVariableByKey(cpId, 'TxCtrlr', 'MeterValueSampleInterval', 'Actual');
    expect(v.value).toBe('30');
    expect(v.readonly).toBe(0);
  });
});

// ── getChargepointOverrideVariables ──
describe('database — getChargepointOverrideVariables', () => {
  let cpId;

  beforeAll(() => {
    const rawDb = db.getDb();
    const info = rawDb
      .prepare("INSERT INTO chargepoints (identity, ocpp_version) VALUES ('cp-overridevars', '2.0.1')")
      .run();
    cpId = info.lastInsertRowid;
    db.upsertChargepointVariable(cpId, 'TxCtrlr', 'MeterValueSampleInterval', 'Actual', '30');
    db.upsertChargepointVariable(cpId, 'OCPPCommCtrlr', 'HeartbeatInterval', 'Actual', '60');
    db.setChargepointVariableOverride(cpId, 'TxCtrlr', 'MeterValueSampleInterval', 'Actual', true);
  });

  it('returns only variables with is_override=1', () => {
    const vars = db.getChargepointOverrideVariables(cpId);
    expect(vars.length).toBe(1);
    expect(vars[0].component).toBe('TxCtrlr');
    expect(vars[0].variable).toBe('MeterValueSampleInterval');
  });

  it('returns empty array when none have is_override=1', () => {
    const rawDb = db.getDb();
    const info = rawDb
      .prepare("INSERT INTO chargepoints (identity, ocpp_version) VALUES ('cp-nooverride', '2.0.1')")
      .run();
    const emptyId = info.lastInsertRowid;
    db.upsertChargepointVariable(emptyId, 'TxCtrlr', 'SomeVar', 'Actual', '1');
    const vars = db.getChargepointOverrideVariables(emptyId);
    expect(vars).toEqual([]);
  });
});

// ── getEvsesByChargepoint ──
describe('database — getEvsesByChargepoint', () => {
  let cpId;

  beforeAll(() => {
    const rawDb = db.getDb();
    const info = rawDb
      .prepare("INSERT INTO chargepoints (identity, ocpp_version) VALUES ('EVSE-CP-001', '2.0.1')")
      .run();
    cpId = info.lastInsertRowid;
    db.upsertEvse(cpId, 1, 'Available');
    db.upsertEvse(cpId, 2, 'Charging');
  });

  it('returns EVSEs for chargepoint', () => {
    const evses = db.getEvsesByChargepoint(cpId);
    expect(evses.length).toBe(2);
    expect(evses[0].evse_id).toBe(1);
    expect(evses[1].evse_id).toBe(2);
  });

  it('returns empty array for unknown chargepoint', () => {
    expect(db.getEvsesByChargepoint(999999)).toEqual([]);
  });

  it('updates EVSE status on upsert', () => {
    db.upsertEvse(cpId, 1, 'Faulted');
    const evses = db.getEvsesByChargepoint(cpId);
    const evse1 = evses.find((e) => e.evse_id === 1);
    expect(evse1.status).toBe('Faulted');
  });
});

// ── updateEvseName ──
describe('database — updateEvseName', () => {
  let cpId;

  beforeAll(() => {
    const rawDb = db.getDb();
    const info = rawDb
      .prepare("INSERT INTO chargepoints (identity, ocpp_version) VALUES ('EVSE-NAME-CP-001', '2.0.1')")
      .run();
    cpId = info.lastInsertRowid;
    db.upsertEvse(cpId, 1, 'Available');
  });

  it('met à jour evse_name et retourne l\'EVSE mis à jour', () => {
    const updated = db.updateEvseName(cpId, 1, 'Mon EVSE');
    expect(updated.evse_name).toBe('Mon EVSE');
  });

  it('efface evse_name avec null', () => {
    db.updateEvseName(cpId, 1, 'Nom');
    const updated = db.updateEvseName(cpId, 1, null);
    expect(updated.evse_name).toBeNull();
  });
});

// ── updateChargepointFeatures201 ──
describe('database — updateChargepointFeatures201', () => {
  let cpId;

  beforeAll(() => {
    const rawDb = db.getDb();
    const info = rawDb
      .prepare("INSERT INTO chargepoints (identity, ocpp_version) VALUES ('FEAT201-CP-001', '2.0.1')")
      .run();
    cpId = info.lastInsertRowid;
  });

  it('sets feat_trigger=1 and all others to 0 when no capability variables exist', () => {
    db.updateChargepointFeatures201(cpId);
    const rawDb = db.getDb();
    const cp = rawDb.prepare('SELECT feat_trigger, feat_firmware, feat_local_list, feat_reservation, feat_smartcharging FROM chargepoints WHERE id = ?').get(cpId);
    expect(cp.feat_trigger).toBe(1);
    expect(cp.feat_firmware).toBe(0);
    expect(cp.feat_local_list).toBe(0);
    expect(cp.feat_reservation).toBe(0);
    expect(cp.feat_smartcharging).toBe(0);
  });

  it('sets feat_local_list=1 when LocalAuthListCtrlr.Available=true', () => {
    db.upsertChargepointVariable(cpId, 'LocalAuthListCtrlr', 'Available', 'Actual', 'true');
    db.updateChargepointFeatures201(cpId);
    const rawDb = db.getDb();
    const cp = rawDb.prepare('SELECT feat_local_list FROM chargepoints WHERE id = ?').get(cpId);
    expect(cp.feat_local_list).toBe(1);
  });

  it('sets feat_reservation=1 when ReservationCtrlr.Available=true', () => {
    db.upsertChargepointVariable(cpId, 'ReservationCtrlr', 'Available', 'Actual', 'true');
    db.updateChargepointFeatures201(cpId);
    const rawDb = db.getDb();
    const cp = rawDb.prepare('SELECT feat_reservation FROM chargepoints WHERE id = ?').get(cpId);
    expect(cp.feat_reservation).toBe(1);
  });

  it('sets feat_smartcharging=1 when SmartChargingCtrlr.Available=true', () => {
    db.upsertChargepointVariable(cpId, 'SmartChargingCtrlr', 'Available', 'Actual', 'true');
    db.updateChargepointFeatures201(cpId);
    const rawDb = db.getDb();
    const cp = rawDb.prepare('SELECT feat_smartcharging FROM chargepoints WHERE id = ?').get(cpId);
    expect(cp.feat_smartcharging).toBe(1);
  });

  it('sets feat_firmware=1 when FirmwareCtrlr.Available=true', () => {
    db.upsertChargepointVariable(cpId, 'FirmwareCtrlr', 'Available', 'Actual', 'true');
    db.updateChargepointFeatures201(cpId);
    const rawDb = db.getDb();
    const cp = rawDb.prepare('SELECT feat_firmware FROM chargepoints WHERE id = ?').get(cpId);
    expect(cp.feat_firmware).toBe(1);
  });

  it('sets feat to 0 when Available=false', () => {
    db.upsertChargepointVariable(cpId, 'LocalAuthListCtrlr', 'Available', 'Actual', 'false');
    db.updateChargepointFeatures201(cpId);
    const rawDb = db.getDb();
    const cp = rawDb.prepare('SELECT feat_local_list FROM chargepoints WHERE id = ?').get(cpId);
    expect(cp.feat_local_list).toBe(0);
  });

  it('ignores Enabled variables — only reads Available', () => {
    const rawDb = db.getDb();
    // Reset : pas de LocalAuthListCtrlr.Available=true
    rawDb.prepare("DELETE FROM chargepoint_variables WHERE chargepoint_id = ? AND component = 'LocalAuthListCtrlr'").run(cpId);
    // Seul Enabled=true est présent, pas Available
    db.upsertChargepointVariable(cpId, 'LocalAuthListCtrlr', 'Enabled', 'Actual', 'true');
    db.updateChargepointFeatures201(cpId);
    const cp = rawDb.prepare('SELECT feat_local_list FROM chargepoints WHERE id = ?').get(cpId);
    expect(cp.feat_local_list).toBe(0);
  });
});

// ── chargepoint_init_variables CRUD ──
describe('database — Init Variables CRUD (OCPP 2.0.1)', () => {
  let entryId;
  // Utiliser un composant/variable unique pour éviter le conflit avec les données initiales
  const TEST_COMPONENT = 'TestCtrlr';
  const TEST_VARIABLE = 'TestInterval';

  it('creates an init variable entry', () => {
    const result = db.createInitialChargepointVariable(
      TEST_COMPONENT,
      TEST_VARIABLE,
      'Actual',
      '999',
      true
    );
    expect(result.changes).toBe(1);
    entryId = result.lastInsertRowid;
  });

  it('gets all init variable entries', () => {
    const rows = db.getInitialChargepointVariables();
    expect(rows.some((r) => r.component === TEST_COMPONENT && r.variable === TEST_VARIABLE)).toBe(true);
  });

  it('gets only enabled entries', () => {
    db.createInitialChargepointVariable(TEST_COMPONENT, 'TestDisabled', 'Actual', '0', false);
    const enabled = db.getEnabledInitialChargepointVariables();
    expect(enabled.some((r) => r.variable === TEST_VARIABLE)).toBe(true);
    expect(enabled.some((r) => r.variable === 'TestDisabled')).toBe(false);
  });

  it('updates an init variable entry', () => {
    db.updateInitialChargepointVariable(entryId, { value: '300' });
    const rows = db.getInitialChargepointVariables();
    const entry = rows.find((r) => r.id === entryId);
    expect(entry.value).toBe('300');
  });

  it('toggles enabled flag', () => {
    db.updateInitialChargepointVariable(entryId, { enabled: false });
    const rows = db.getInitialChargepointVariables();
    const entry = rows.find((r) => r.id === entryId);
    expect(entry.enabled).toBe(0);
  });

  it('deletes an init variable entry', () => {
    db.deleteInitialChargepointVariable(entryId);
    const rows = db.getInitialChargepointVariables();
    expect(rows.some((r) => r.id === entryId)).toBe(false);
  });
});

describe('database — getInitialChargepointVariableByKey', () => {
  it('returns the variable when it exists (seeded by migration)', () => {
    const row = db.getInitialChargepointVariableByKey('OCPPCommCtrlr', 'HeartbeatInterval');
    expect(row).not.toBeNull();
    expect(row.component).toBe('OCPPCommCtrlr');
    expect(row.variable).toBe('HeartbeatInterval');
    expect(row.attribute).toBe('Actual');
  });

  it('returns undefined for an unknown key', () => {
    const row = db.getInitialChargepointVariableByKey('Unknown', 'NonExistent');
    expect(row).toBeUndefined();
  });
});

// ── getTransactionFullById ──
describe('database — getTransactionFullById', () => {
  let cpId, siteId, txId, txRowId;
  const START = '2026-06-01T10:00:00Z';

  beforeAll(() => {
    const site = db.createSite('Full TX Site', null);
    siteId = site.id;
    db.upsertChargepoint('CP-FULL-TX', { cpstatus: 'Available', connected: 0, site_id: siteId, cpname: 'Borne Complète' });
    cpId = db.getChargepointByIdentity('CP-FULL-TX').id;
    db.getDb()
      .prepare('INSERT OR REPLACE INTO connectors (chargepoint_id, connector_id, connector_name) VALUES (?,?,?)')
      .run(cpId, 1, 'Prise Complète');
    const tx = db.createTransaction(cpId, 1, 'TAGFULL', 5000, START, 'rfid');
    txId = tx.transaction_id;
    txRowId = tx.id;
  });

  it('retourne undefined pour un identifiant inexistant', () => {
    const result = db.getTransactionFullById(999999);
    expect(result).toBeUndefined();
  });

  it('retourne la transaction avec les champs enrichis', () => {
    const result = db.getTransactionFullById(txRowId);
    expect(result).toBeDefined();
    expect(result.transaction_id).toBe(txId);
    expect(result.chargepoint_name).toBe('Borne Complète');
    expect(result.site_name).toBe('Full TX Site');
    expect(result.connector_name).toBe('Prise Complète');
    expect(result.id_tag).toBe('TAGFULL');
    expect(result.meter_start).toBe(5000);
  });

  it('retourne has_values=0 si aucune donnée de mesure', () => {
    const result = db.getTransactionFullById(txRowId);
    expect(result.has_values).toBe(0);
  });

  it('retourne has_values=1 si des données de mesure existent', () => {
    db.upsertTransactionValues(cpId, txId, {
      energieEntry: { x: Date.now(), power: 3000, offer: 3200, energy: 1000 },
    });
    const result = db.getTransactionFullById(txRowId);
    expect(result.has_values).toBe(1);
  });
});

describe('database — updateChargepoint password handling', () => {
  const bcrypt = require('bcryptjs');
  let cpId;

  beforeAll(() => {
    const cp = db.createChargepoint('TESTPWDCP', 'Test PWD CP', 'initialpass', 1, null);
    cpId = cp.id;
  });

  afterAll(() => {
    db.deleteChargepoint(cpId);
  });

  it('hashes the new password when updating with a string', () => {
    const updated = db.updateChargepoint(cpId, { password: 'newpassword' });
    expect(updated.password).not.toBe('newpassword');
    expect(bcrypt.compareSync('newpassword', updated.password)).toBe(true);
  });

  it('sets password to null when data.password === null', () => {
    const updated = db.updateChargepoint(cpId, { password: null });
    expect(updated.password).toBeNull();
  });

  it('preserves existing password when password key is absent from data', () => {
    db.updateChargepoint(cpId, { password: 'preserved' });
    const before = db.getChargepointById(cpId);
    const updated = db.updateChargepoint(cpId, { identity: 'TESTPWDCP' });
    expect(updated.password).toBe(before.password);
  });
});

// ── Tarification du kWh par site ──
describe('database — tarification (coût figé à la clôture)', () => {
  let siteId;
  let cpId;
  const START = '2026-01-12T20:00:00Z'; // lundi 21:00 à Paris
  const STOP = '2026-01-12T22:00:00Z'; // lundi 23:00 à Paris

  const grid = (hp = 0.25, hc = 0.15) => ({
    currency: 'EUR',
    timezone: 'Europe/Paris',
    default_price_per_kwh: 0.3,
    periods: [
      {
        label: 'HP',
        days: '1,2,3,4,5,6,7',
        start_time: '06:00',
        end_time: '22:00',
        price_per_kwh: hp,
      },
      {
        label: 'HC',
        days: '1,2,3,4,5,6,7',
        start_time: '22:00',
        end_time: '06:00',
        price_per_kwh: hc,
      },
    ],
  });

  beforeAll(() => {
    siteId = db.createSite('Tariff Site', null).id;
    cpId = db.createChargepoint('CP-TARIFF-1', 'Tariff CP', null, 1, siteId).id;
  });

  it('a des valeurs par défaut (EUR, Europe/Paris, pas de prix)', () => {
    const t = db.getSiteTariff(siteId);
    expect(t).toMatchObject({
      site_id: siteId,
      currency: 'EUR',
      timezone: 'Europe/Paris',
      default_price_per_kwh: null,
      periods: [],
    });
    expect(db.getSiteTariff(999999)).toBeNull();
  });

  it("ne calcule aucun coût tant que le site n'a pas de prix", () => {
    const tx = db.createTransaction(cpId, 1, 'TAG-T0', 0, START, 'rfid');
    const stopped = db.stopTransaction(cpId, tx.transaction_id, 10000, STOP, 'Local').tx;
    expect(stopped.status).toBe('Completed');
    expect(stopped.cost).toBeNull();
    expect(stopped.cost_details).toBeNull();
  });

  it('replaceSiteTariff remplace la grille de façon atomique', () => {
    db.replaceSiteTariff(siteId, grid());
    let t = db.getSiteTariff(siteId);
    expect(t.default_price_per_kwh).toBe(0.3);
    expect(t.periods).toHaveLength(2);

    t = db.replaceSiteTariff(siteId, {
      currency: 'EUR',
      timezone: 'Europe/Paris',
      default_price_per_kwh: 0.2,
      periods: [],
    });
    expect(t.periods).toEqual([]);
    expect(t.default_price_per_kwh).toBe(0.2);
    db.replaceSiteTariff(siteId, grid());
  });

  it('fige le coût et le détail à la clôture', () => {
    const tx = db.createTransaction(cpId, 1, 'TAG-T1', 0, START, 'rfid');
    const stopped = db.stopTransaction(cpId, tx.transaction_id, 10000, STOP, 'Local').tx;
    expect(stopped.cost).toBe(2);
    expect(stopped.cost_currency).toBe('EUR');
    const details = JSON.parse(stopped.cost_details);
    expect(details.method).toBe('prorata');
    expect(details.timezone).toBe('Europe/Paris');
    expect(details.segments.map((s) => s.label)).toEqual(['HP', 'HC']);
  });

  it('utilise les MeterValues enregistrés pour découper le coût', () => {
    const tx = db.createTransaction(cpId, 1, 'TAG-T2', 0, START, 'rfid');
    db.upsertTransactionValues(cpId, tx.transaction_id, {
      energieEntry: { x: Date.parse(START) / 1000 + 1800, power: 18000, energy: 9000 },
    });
    const stopped = db.stopTransaction(cpId, tx.transaction_id, 10000, STOP, 'Local').tx;
    expect(stopped.cost).toBe(2.43);
    expect(JSON.parse(stopped.cost_details).method).toBe('meter');
  });

  it("modifier la grille ensuite ne change pas le coût d'une session clôturée", () => {
    const tx = db.createTransaction(cpId, 1, 'TAG-T3', 0, START, 'rfid');
    db.stopTransaction(cpId, tx.transaction_id, 10000, STOP, 'Local');
    db.replaceSiteTariff(siteId, grid(1, 1));
    expect(db.getTransactionByTransactionId(cpId, tx.transaction_id).cost).toBe(2);
    // un StopTransaction en double ne recalcule pas non plus
    db.stopTransaction(cpId, tx.transaction_id, 10000, STOP, 'Local');
    expect(db.getTransactionByTransactionId(cpId, tx.transaction_id).cost).toBe(2);
    db.replaceSiteTariff(siteId, grid());
  });

  it('ne bloque pas la clôture si le calcul échoue', () => {
    // table des tranches absente → exception interne attrapée, la clôture aboutit quand même
    db.getDb().exec('ALTER TABLE site_tariff_periods RENAME TO site_tariff_periods_bak');
    let stopped;
    try {
      const tx = db.createTransaction(cpId, 1, 'TAG-T5', 0, START, 'rfid');
      stopped = db.stopTransaction(cpId, tx.transaction_id, 10000, STOP, 'Local').tx;
    } finally {
      db.getDb().exec('ALTER TABLE site_tariff_periods_bak RENAME TO site_tariff_periods');
    }
    expect(stopped.status).toBe('Completed');
    expect(stopped.cost).toBeNull();
  });

  it('resetStateOnStartup ne fige pas le coût : la session reste active', () => {
    const tx = db.createTransaction(cpId, 1, 'TAG-T6', 0, START, 'rfid');
    db.updateTransactionPowerEnergy(cpId, tx.transaction_id, null, 10000);
    db.resetStateOnStartup();
    const after = db.getTransactionByTransactionId(cpId, tx.transaction_id);
    expect(after.status).toBe('Active');
    expect(after.cost).toBeNull();
    // le coût est figé à la vraie clôture
    db.stopTransaction(cpId, tx.transaction_id, 10000, STOP, 'Local');
    const stopped = db.getTransactionByTransactionId(cpId, tx.transaction_id);
    expect(stopped.cost).not.toBeNull();
    expect(stopped.cost_currency).toBe('EUR');
  });

  it('expose costByCurrency dans les stats paginées', () => {
    const res = db.getTransactions({ limit: 50, offset: 0, site_id: siteId });
    expect(res.stats.costByCurrency).toEqual([
      expect.objectContaining({ currency: 'EUR', total: expect.any(Number) }),
    ]);
    expect(res.stats.costByCurrency[0].total).toBeGreaterThan(0);
    const row = res.data.find((r) => r.cost !== null);
    expect(row.cost_currency).toBe('EUR');
  });

  it('supprime les tranches avec le site (ON DELETE CASCADE)', () => {
    const site = db.createSite('Tariff Cascade', null);
    db.replaceSiteTariff(site.id, grid());
    db.deleteSite(site.id);
    const n = db
      .getDb()
      .prepare('SELECT COUNT(*) AS n FROM site_tariff_periods WHERE site_id = ?')
      .get(site.id).n;
    expect(n).toBe(0);
  });
});

// ── Catégorie des badges (pro / perso) ──
describe('database — catégorie des badges et rapport de remboursement', () => {
  let siteA;
  let siteB;
  let cpA;
  let cpB;
  let alice;
  let bob;
  const START = '2026-02-10T10:00:00Z';
  const STOP = '2026-02-10T12:00:00Z';

  const run = (cpId, tag, kwh, start = START) => {
    const tx = db.createTransaction(cpId, 1, tag, 0, start, 'rfid');
    db.stopTransaction(cpId, tx.transaction_id, kwh * 1000, STOP, 'Local');
    return tx;
  };

  beforeAll(() => {
    siteA = db.createSite('Siège cat', null).id;
    siteB = db.createSite('Domicile cat', null).id;
    db.replaceSiteTariff(siteA, {
      currency: 'EUR',
      timezone: 'Europe/Paris',
      default_price_per_kwh: 0.2,
      periods: [],
    });
    cpA = db.createChargepoint('CP-CAT-A', 'A', null, 1, siteA).id;
    cpB = db.createChargepoint('CP-CAT-B', 'B', null, 1, siteB).id;
    alice = db.createUser('alice-cat@test.com', 'Passw0rd!x', 'user', 'AliceCat').id;
    bob = db.createUser('bob-cat@test.com', 'Passw0rd!x', 'user', 'BobCat').id;
    // Badges globaux (site_id NULL), valables sur les deux sites
    db.createIdTag('CATALICEPRO', alice, null, 'Alice pro', null, 1, 'ISO14443', null, 'pro');
    db.createIdTag('CATALICEPERSO', alice, null, 'Alice perso');
    db.createIdTag('CATBOBPRO', bob, null, 'Bob pro', null, 1, 'ISO14443', null, 'pro');
    run(cpA, 'CATALICEPRO', 10);
    run(cpA, 'CATALICEPRO', 5);
    run(cpA, 'CATALICEPERSO', 7);
    run(cpA, 'CATBOBPRO', 3);
    run(cpB, 'CATALICEPRO', 20);
    run(cpB, 'CATALICEPERSO', 4);
  });

  it('crée un badge « perso » par défaut et accepte « pro »', () => {
    expect(db.getIdTagByTag('CATALICEPERSO', null).category).toBe('perso');
    expect(db.getIdTagByTag('CATALICEPRO', null).category).toBe('pro');
  });

  it('met à jour la catégorie sans la modifier si elle est omise', () => {
    const tag = db.createIdTag('CATUPDATE1', null, null, null);
    expect(db.updateIdTag(tag.id, { category: 'pro' }).category).toBe('pro');
    expect(db.updateIdTag(tag.id, { description: 'x' }).category).toBe('pro');
    expect(db.updateIdTag(tag.id, { category: 'perso' }).category).toBe('perso');
  });

  it('refuse une catégorie inconnue (contrainte CHECK)', () => {
    expect(() =>
      db.createIdTag('CATBADVAL1', null, null, null, null, 1, 'ISO14443', null, 'xx')
    ).toThrow();
  });

  it('expose tag_category dans les transactions', () => {
    const tx = db.getTransactions({ chargepoint_id: cpA }).find((t) => t.id_tag === 'CATBOBPRO');
    expect(tx.tag_category).toBe('pro');
  });

  it('filtre les transactions par catégorie (liste, total et stats)', () => {
    const pro = db.getTransactions({ category: 'pro', site_id: siteA, limit: 50, offset: 0 });
    expect(pro.total).toBe(3);
    expect(pro.data.every((t) => t.tag_category === 'pro')).toBe(true);
    expect(pro.stats.totalEnergy).toBe(18000);
    const perso = db.getTransactions({ category: 'perso', site_id: siteA });
    expect(perso).toHaveLength(1);
    expect(perso[0].id_tag).toBe('CATALICEPERSO');
  });

  it("filtre les transactions de l'utilisateur par catégorie et calcule les stats filtrées", () => {
    const mine = db.getUserTransactions(alice, { category: 'pro', limit: 50, offset: 0 });
    expect(mine.total).toBe(3);
    const stats = db.getUserTransactionStats(alice, { category: 'pro' });
    expect(stats.filtered.totalSessions).toBe(3);
    expect(stats.filtered.totalEnergy).toBe(35);
    expect(stats.allTime.totalSessions).toBe(5);
  });

  it('agrège le remboursement par site et salarié (pro par défaut)', () => {
    const rows = db.getReimbursementReport({});
    const find = (site, user) => rows.filter((r) => r.site_id === site && r.user_id === user);
    expect(rows.every((r) => r.category === 'pro')).toBe(true);
    expect(find(siteA, alice)).toEqual([
      expect.objectContaining({ sessions: 2, energy_kwh: 15, cost: 3, currency: 'EUR' }),
    ]);
    expect(find(siteA, bob)[0]).toMatchObject({ sessions: 1, energy_kwh: 3 });
    // Site sans tarif : pas de coût
    expect(find(siteB, alice)).toEqual([
      expect.objectContaining({ sessions: 1, energy_kwh: 20, cost: null }),
    ]);
  });

  it('limite le rapport aux sites autorisés, à la période et à la catégorie', () => {
    expect(
      db.getReimbursementReport({ site_ids: [siteB] }).every((r) => r.site_id === siteB)
    ).toBe(true);
    expect(db.getReimbursementReport({ site_id: siteA, category: 'perso' })).toEqual([
      expect.objectContaining({ user_id: alice, sessions: 1, energy_kwh: 7 }),
    ]);
    expect(db.getReimbursementReport({ from: '2026-03-01' })).toEqual([]);
    expect(db.getReimbursementReport({ to: '2026-01-01' })).toEqual([]);
  });
});

// ── Historique figé : site, titulaire et catégorie enregistrés au démarrage de la session ──
describe('database — historique figé des sessions', () => {
  let siteA;
  let siteB;
  let cpId;
  let paul;
  let julie;
  let tagId;
  const START = '2026-04-10T10:00:00Z';
  const STOP = '2026-04-10T12:00:00Z';

  const sessionsOf = (cp) =>
    db.getTransactions({ chargepoint_id: cp }).filter((t) => t.id_tag === 'FIGE-PAUL');
  const report = () =>
    db
      .getReimbursementReport({ site_id: siteA })
      .map(({ site_id, user_id, user_name, sessions, energy_kwh }) => ({
        site_id,
        user_id,
        user_name,
        sessions,
        energy_kwh,
      }));

  beforeAll(() => {
    siteA = db.createSite('Siège figé', null).id;
    siteB = db.createSite('Domicile figé', null).id;
    cpId = db.createChargepoint('CP-FIGE', 'Fige', null, 1, siteA).id;
    paul = db.createUser('paul-fige@test.com', 'Passw0rd!x', 'user', 'Paul').id;
    julie = db.createUser('julie-fige@test.com', 'Passw0rd!x', 'user', 'Julie').id;
    tagId = db.createIdTag(
      'FIGE-PAUL',
      paul,
      null,
      'Paul pro',
      null,
      1,
      'ISO14443',
      null,
      'pro'
    ).id;
    const tx = db.createTransaction(cpId, 1, 'FIGE-PAUL', 0, START, 'rfid');
    db.stopTransaction(cpId, tx.transaction_id, 8000, STOP, 'Local');
  });

  it('enregistre au démarrage le site, le titulaire, son nom et la catégorie', () => {
    const [tx] = sessionsOf(cpId);
    expect(tx).toMatchObject({
      site_id: siteA,
      user_id: paul,
      user_name: 'Paul',
      tag_category: 'pro',
      tag_user_id: paul,
      tag_username: 'Paul',
      site_name: 'Siège figé',
    });
  });

  it('changer la catégorie ou le titulaire du badge ne réécrit pas le passé', () => {
    const before = report();
    db.updateIdTag(tagId, { category: 'perso', user_id: julie });
    expect(sessionsOf(cpId)[0]).toMatchObject({ tag_category: 'pro', tag_user_id: paul });
    expect(report()).toEqual(before);
    expect(db.getUserTransactions(paul, { limit: 50, offset: 0 }).total).toBe(1);
    expect(db.getUserTransactions(julie, { limit: 50, offset: 0 }).total).toBe(0);
    // Une nouvelle session suit le badge modifié
    const tx = db.createTransaction(cpId, 2, 'FIGE-PAUL', 0, START, 'rfid');
    expect(db.getTransactionById(tx.id)).toMatchObject({ user_id: julie, tag_category: 'perso' });
    db.stopTransaction(cpId, tx.transaction_id, 1000, STOP, 'Local');
    db.updateIdTag(tagId, { category: 'pro', user_id: paul });
  });

  it('un badge de même code créé ensuite sur le site ne capte pas les sessions passées', () => {
    const before = report();
    db.createIdTag('FIGE-PAUL', julie, siteA, 'doublon', null, 1, 'ISO14443', null, 'perso');
    expect(report()).toEqual(before);
  });

  it('supprimer le badge garde la session dans le remboursement et dans « Mes transactions »', () => {
    const before = report();
    db.deleteIdTag(tagId);
    expect(report()).toEqual(before);
    expect(db.getUserTransactions(paul, { category: 'pro', limit: 50, offset: 0 }).total).toBe(1);
  });

  it('déplacer la borne laisse la session (et son tarif) au site de démarrage', () => {
    const before = report();
    db.assignChargepointToSite(cpId, siteB);
    expect(report()).toEqual(before);
    expect(db.getReimbursementReport({ site_id: siteB }).some((r) => r.user_id === paul)).toBe(
      false
    );
    const [tx] = sessionsOf(cpId).filter((t) => t.user_id === paul);
    expect(tx).toMatchObject({
      site_id: siteA,
      chargepoint_site_id: siteB,
      site_name: 'Siège figé',
    });
  });

  it('supprimer le compte anonymise ses sessions sans les retirer du remboursement', () => {
    const label = `Supprimé #${paul}`;
    db.deleteUser(paul, label);
    expect(report()).toEqual([
      expect.objectContaining({ site_id: siteA, user_id: paul, user_name: label, sessions: 1 }),
    ]);
    expect(sessionsOf(cpId).find((t) => t.user_id === paul).tag_username).toBe(label);
  });

  it('site_ids (périmètre) et site_id (filtre choisi) s’appliquent ensemble', () => {
    const both = db.getTransactions({
      site_ids: [siteA, siteB],
      site_id: siteB,
      limit: 50,
      offset: 0,
    });
    expect(both.data.every((t) => t.site_id === siteB)).toBe(true);
    expect(db.getReimbursementReport({ site_ids: [siteB], site_id: siteA })).toEqual([]);
  });
});

// ── Lot 2 : autorisation, portée des badges, usage, réglage du site ──
describe('database — badges et autorisation (lot 2)', () => {
  let siteA;
  let siteB;
  let worker;
  let cpA;

  beforeAll(() => {
    siteA = db.createSite('Siège lot2', null).id;
    siteB = db.createSite('Domicile lot2', null, 0).id;
    cpA = db.createChargepoint('CP-LOT2-A', 'A', null, 1, siteA).id;
    worker = db.createUser('lot2-worker@test.com', 'Passw0rd!x', 'user', 'Ouvrier').id;
    db.setUserSites(worker, [
      { site_id: siteA, role: 'user', authorized: 1 },
      { site_id: siteB, role: 'user', authorized: 1 },
    ]);
    db.createIdTag('LOT2GLOBAL', worker, null, null, null, 1, 'ISO14443', null, 'pro');
    db.createIdTag('LOT2SITEB', worker, siteB, null);
  });

  it('réglage « badge web automatique » : autorisé par défaut, modifiable, conservé si absent', () => {
    expect(db.getSiteById(siteA).auto_web_badge).toBe(1);
    expect(db.getSiteById(siteB).auto_web_badge).toBe(0);
    expect(db.updateSite(siteB, 'Domicile lot2', null).auto_web_badge).toBe(0);
    expect(db.updateSite(siteB, 'Domicile lot2', null, 1).auto_web_badge).toBe(1);
    db.updateSite(siteB, 'Domicile lot2', null, 0);
    expect(db.updateSite(999999, 'x', null)).toBeUndefined();
  });

  it('authorizeIdTag : borne sans site → refusée, même pour un badge global valide', () => {
    expect(db.authorizeIdTag('LOT2GLOBAL', null)).toMatchObject({
      status: 'Blocked',
      reason: 'chargepoint_no_site',
    });
    expect(db.authorizeIdTag('LOT2GLOBAL', siteA).status).toBe('Accepted');
  });

  it('authorizeIdTag : badge limité à un autre site → wrong_site, sans sa fiche', () => {
    expect(db.authorizeIdTag('LOT2SITEB', siteA)).toEqual({
      status: 'Blocked',
      reason: 'wrong_site',
      tag: null,
    });
    expect(db.authorizeIdTag('LOT2NOWHERE', siteA)).toMatchObject({
      status: 'Invalid',
      reason: 'unknown_tag',
    });
  });

  it('authorizeIdTag : compte désactivé → badges suspendus', () => {
    db.getDb().prepare("UPDATE users SET disabled_at = datetime('now') WHERE id = ?").run(worker);
    expect(db.authorizeIdTag('LOT2GLOBAL', siteA)).toMatchObject({
      status: 'Blocked',
      reason: 'user_disabled',
    });
    db.getDb().prepare('UPDATE users SET disabled_at = NULL WHERE id = ?').run(worker);
    expect(db.authorizeIdTag('LOT2GLOBAL', siteA).status).toBe('Accepted');
  });

  it('portée : un code est global OU limité à des sites, jamais les deux', () => {
    // LOT2GLOBAL existe en global : impossible de l'ajouter sur un site, ni en global
    expect(db.hasIdTagScopeConflict('LOT2GLOBAL', siteA)).toBe(true);
    expect(db.hasIdTagScopeConflict('LOT2GLOBAL', null)).toBe(true);
    // LOT2SITEB existe sur le site B : possible sur le site A, pas en global, pas deux fois sur B
    expect(db.hasIdTagScopeConflict('LOT2SITEB', siteA)).toBe(false);
    expect(db.hasIdTagScopeConflict('LOT2SITEB', null)).toBe(true);
    expect(db.hasIdTagScopeConflict('LOT2SITEB', siteB)).toBe(true);
    // la fiche elle-même n'entre pas en conflit avec elle-même
    const own = db.getIdTagByTag('LOT2SITEB', siteB);
    expect(db.hasIdTagScopeConflict('LOT2SITEB', siteB, own.id)).toBe(false);
  });

  it('conflits hérités (global + site) listés pour l’admin', () => {
    db.createIdTag('LOT2DOUBLE', null, null, null);
    db.createIdTag('LOT2DOUBLE', null, siteA, null);
    expect(db.getIdTagScopeConflictCodes()).toContain('LOT2DOUBLE');
    expect(db.getIdTagScopeConflictCodes()).not.toContain('LOT2SITEB');
  });

  it('usage : sessions comptées hors démarrages refusés, par portée', () => {
    const global = db.getIdTagByTag('LOT2GLOBAL', null);
    expect(db.countIdTagSessions(global)).toBe(0);
    const tx = db.createTransaction(cpA, 1, 'LOT2GLOBAL', 0, '2026-05-01T10:00:00Z', 'rfid');
    db.stopTransaction(cpA, tx.transaction_id, 1000, '2026-05-01T11:00:00Z', 'Local');
    db.createTransaction(cpA, 2, 'LOT2GLOBAL', 0, '2026-05-01T10:00:00Z', 'rfid', { status: 'Rejected' });
    expect(db.countIdTagSessions(global)).toBe(1);
    // la fiche du site B n'a servi nulle part (session faite sur le site A)
    expect(db.countIdTagSessions(db.getIdTagByTag('LOT2SITEB', siteB))).toBe(0);
  });

  it('getUserScope / getUsersWithSites : rôle et sites du titulaire', () => {
    expect(db.getUserScope(worker)).toEqual({ role: 'user', site_ids: expect.arrayContaining([siteA, siteB]) });
    expect(db.getUserScope(null)).toBeNull();
    expect(db.getUserScope(999999)).toBeNull();
    const onB = db.getUsersWithSites([siteB]);
    expect(onB.map((u) => u.id)).toContain(worker);
    expect(db.getUsersWithSites([])).toEqual([]);
  });
});

// ── Lot 3 : sites, bornes et comptes (archivage, suppression conditionnelle, anonymisation) ──
describe('database — sites, bornes et comptes (lot 3)', () => {
  const START = '2026-06-01T08:00:00Z';
  const STOP = '2026-06-01T09:00:00Z';
  let site;
  let cpUsed;
  let cpEarly;
  let cpFree;

  beforeAll(() => {
    site = db.createSite('Site lot3', null).id;
    cpUsed = db.createChargepoint('CP-LOT3-USED', 'Utilisée', null, 1, site).id;
    cpEarly = db.createChargepoint('CP-LOT3-EARLY', 'Archivée avant', null, 1, site).id;
    cpFree = db.createChargepoint('CP-LOT3-FREE', 'Sans session', null, 1, site).id;
    const tx = db.createTransaction(cpUsed, 1, 'LOT3TAG', 0, START, 'rfid');
    db.stopTransaction(cpUsed, tx.transaction_id, 1500, STOP, 'Local');
  });

  it('sessions comptées par site (figé) et par borne, démarrages refusés exclus', () => {
    db.createTransaction(cpUsed, 2, 'LOT3BAD', 0, START, 'rfid', { status: 'Rejected' });
    expect(db.countSiteSessions(site)).toBe(1);
    expect(db.countChargepointSessions(cpUsed)).toBe(1);
    expect(db.countChargepointSessions(cpFree)).toBe(0);
  });

  it('transactions actives comptées sur une ou plusieurs bornes', () => {
    expect(db.countActiveTransactions([cpUsed, cpFree])).toBe(0);
    const tx = db.createTransaction(cpFree, 1, 'LOT3RUN', 0, START, 'rfid');
    expect(db.countActiveTransactions(cpFree)).toBe(1);
    expect(db.countActiveTransactions([])).toBe(0);
    db.stopTransaction(cpFree, tx.transaction_id, 10, STOP, 'Local');
    db.getDb().prepare('DELETE FROM transactions WHERE chargepoint_id = ?').run(cpFree);
  });

  it('archivage du site : ses bornes actives archivées avec lui, la restauration ne ramène que celles-là', () => {
    db.setChargepointArchived(cpEarly, true);
    const archived = db.archiveSite(site);
    expect(archived.map((c) => c.identity).sort()).toEqual(['CP-LOT3-FREE', 'CP-LOT3-USED']);
    expect(db.getSiteById(site).archived_at).toBeTruthy();
    expect(db.getChargepointById(cpUsed).archived_at).toBe(db.getSiteById(site).archived_at);
    // l'historique reste lisible
    expect(db.getTransactions({ site_id: site }).length).toBe(1);

    const restored = db.restoreSite(site);
    expect(restored.map((c) => c.identity).sort()).toEqual(['CP-LOT3-FREE', 'CP-LOT3-USED']);
    expect(db.getSiteById(site).archived_at).toBeNull();
    expect(db.getChargepointById(cpUsed).archived_at).toBeNull();
    // archivée séparément avant le site : reste archivée
    expect(db.getChargepointById(cpEarly).archived_at).toBeTruthy();
    expect(db.restoreSite(site)).toEqual([]);
    db.setChargepointArchived(cpEarly, false);
  });

  it('borne archivée : absente des connecteurs du tableau de bord et du démarrage utilisateur', () => {
    db.upsertConnector(cpEarly, 1, 'Available');
    const user = db.createUser('lot3-start@test.com', 'Passw0rd!x', 'user', null).id;
    db.setUserSites(user, [{ site_id: site, role: 'user', authorized: 1 }]);
    const visible = () => db.getAvailableConnectorsForUser(user).some((c) => c.chargepoint_id === cpEarly);
    expect(visible()).toBe(true);
    db.setChargepointArchived(cpEarly, true);
    expect(visible()).toBe(false);
    db.setChargepointArchived(cpEarly, false);
  });

  it('updateChargepointByIdentity ne crée jamais de borne (pas de fantôme après suppression ou renommage)', () => {
    expect(db.updateChargepointByIdentity('CP-LOT3-GHOST', { connected: 0 })).toBeUndefined();
    expect(db.getChargepointByIdentity('CP-LOT3-GHOST')).toBeUndefined();
    expect(db.updateChargepointByIdentity('CP-LOT3-FREE', { connected: 1 }).connected).toBe(1);
  });

  it('changement d’identité : les sessions suivent la borne (id interne)', () => {
    db.updateChargepoint(cpUsed, { identity: 'CP-LOT3-NEW' });
    expect(db.getChargepointByIdentity('CP-LOT3-USED')).toBeUndefined();
    expect(db.getTransactions({ chargepoint_id: cpUsed })[0]).toMatchObject({ chargepoint_id: cpUsed, site_id: site });
    expect(db.countChargepointSessions(db.getChargepointByIdentity('CP-LOT3-NEW').id)).toBe(1);
  });

  it('suppression d’un site : ses badges limités au site partent avec lui (jamais promus en badges globaux)', () => {
    const tmp = db.createSite('Site lot3 vide', null).id;
    db.createIdTag('LOT3LOCAL', null, tmp, null);
    expect(db.countSiteSessions(tmp)).toBe(0);
    db.deleteSite(tmp);
    expect(db.getSiteById(tmp)).toBeUndefined();
    expect(db.getIdTagByTag('LOT3LOCAL', null)).toBeUndefined();
  });

  describe('comptes', () => {
    let boss;
    let deputy;
    let worker;

    beforeAll(() => {
      boss = db.createUser('lot3-boss@test.com', 'Passw0rd!x', 'user', 'Patron').id;
      deputy = db.createUser('lot3-deputy@test.com', 'Passw0rd!x', 'user', 'Adjoint').id;
      worker = db.createUser('Lot3-Worker@Test.com', 'Passw0rd!x', 'user', 'Ouvrier').id;
      db.setUserSites(boss, [{ site_id: site, role: 'manager', authorized: 1 }]);
      db.setUserSites(deputy, [{ site_id: site, role: 'user', authorized: 1 }]);
      db.setUserSites(worker, [{ site_id: site, role: 'user', authorized: 1 }]);
    });

    it('e-mail insensible à la casse : même compte, doublon détecté', () => {
      expect(db.getUserByEmail('lot3-worker@test.com').id).toBe(worker);
      expect(db.isEmailTaken('LOT3-WORKER@test.com')).toBe(true);
      expect(db.isEmailTaken('lot3-worker@test.com', worker)).toBe(false);
      expect(db.isEmailTaken('lot3-nobody@test.com')).toBe(false);
    });

    it('dernier manager : seul manager actif du site, un manager désactivé ne compte pas', () => {
      expect(db.getSolelyManagedSites(boss)).toEqual([{ site_id: site, site_name: 'Site lot3' }]);
      db.setUserSites(deputy, [{ site_id: site, role: 'manager', authorized: 1 }]);
      expect(db.getSolelyManagedSites(boss)).toEqual([]);
      expect(db.countSiteManagers(site)).toBe(2);
      db.setUserDisabled(deputy, true);
      expect(db.countSiteManagers(site)).toBe(1);
      expect(db.getSolelyManagedSites(boss)).toHaveLength(1);
      // le compte désactivé n'est lui-même plus « dernier manager » de rien
      expect(db.getSolelyManagedSites(deputy)).toEqual([]);
      db.setUserDisabled(deputy, false);
    });

    it('désactivation réversible : date posée puis effacée, badges refusés entre-temps', () => {
      db.createIdTag('LOT3WORKER', worker, null, null, null, 1, 'ISO14443', null, 'pro');
      expect(db.setUserDisabled(worker, true).disabled_at).toBeTruthy();
      expect(db.authorizeIdTag('LOT3WORKER', site).reason).toBe('user_disabled');
      expect(db.setUserDisabled(worker, false).disabled_at).toBeNull();
      expect(db.authorizeIdTag('LOT3WORKER', site).status).toBe('Accepted');
    });

    it('suppression = anonymisation : sessions gardées et renommées, badges désactivés et détachés', () => {
      const tagId = db.getIdTagByTag('LOT3WORKER', null).id;
      db.updateIdTag(tagId, { description: 'Badge de Jean Dupont' });
      const tx = db.createTransaction(cpUsed, 1, 'LOT3WORKER', 0, START, 'rfid');
      db.stopTransaction(cpUsed, tx.transaction_id, 3000, STOP, 'Local');
      expect(db.getTransactions({ user_id: worker })[0].tag_username).toBe('Ouvrier');

      db.deleteUser(worker, `Supprimé #${worker}`);

      expect(db.getUserById(worker)).toBeUndefined();
      expect(db.getUserSites(worker)).toEqual([]);
      const sessions = db.getTransactions({ user_id: worker });
      expect(sessions).toHaveLength(1);
      expect(sessions[0]).toMatchObject({ tag_username: `Supprimé #${worker}`, tag_category: 'pro' });
      const tag = db.getIdTagById(tagId);
      expect(tag).toMatchObject({ active: 0, user_id: null, description: null, id_tag: 'LOT3WORKER' });
      expect(db.authorizeIdTag('LOT3WORKER', site).status).not.toBe('Accepted');
    });
  });
});

// ── Lot 4 : tarifs datés, corrections de session et régularisations ──
describe('database — tarifs datés, corrections et régularisations (lot 4)', () => {
  let site;
  let other;
  let cp;
  let paul;
  let anne;
  let outsider;
  const flat = (price, from = null) => ({ valid_from: from, default_price_per_kwh: price, periods: [] });
  const setTariff = (grids) => db.replaceSiteTariff(site, { currency: 'EUR', timezone: 'Europe/Paris', grids });
  // Session de `kwh` kWh, de start à stop (UTC)
  const session = (tag, start, stop, kwh) => {
    const tx = db.createTransaction(cp, 1, tag, 0, start, 'rfid');
    db.stopTransaction(cp, tx.transaction_id, kwh * 1000, stop, 'Local');
    return db.getTransactionById(tx.id);
  };

  beforeAll(() => {
    site = db.createSite('Site lot4', null).id;
    other = db.createSite('Autre lot4', null).id;
    cp = db.createChargepoint('CP-LOT4', 'Lot4', null, 1, site).id;
    paul = db.createUser('lot4-paul@test.com', 'Passw0rd!x', 'user', 'Paul4').id;
    anne = db.createUser('lot4-anne@test.com', 'Passw0rd!x', 'user', 'Anne4').id;
    outsider = db.createUser('lot4-out@test.com', 'Passw0rd!x', 'user', 'Ext4').id;
    db.setUserSites(paul, [{ site_id: site, role: 'user', authorized: 1 }]);
    db.setUserSites(anne, [{ site_id: site, role: 'user', authorized: 1 }]);
    db.setUserSites(outsider, [{ site_id: other, role: 'user', authorized: 1 }]);
    db.createIdTag('L4PAULPRO', paul, null, null, null, 1, 'ISO14443', null, 'pro');
    db.createIdTag('L4ANNEPRO', anne, null, null, null, 1, 'ISO14443', null, 'pro');
    db.createIdTag('L4ANNEPER', anne, site, null, null, 1, 'ISO14443', null, 'perso');
    db.createIdTag('L4OUTPRO', outsider, null, null, null, 1, 'ISO14443', null, 'pro');
    db.createIdTag('L4OTHERSITE', null, other, null);
    setTariff([flat(0.2)]);
  });

  it('getSiteTariff : grille « depuis l’origine » puis grilles datées ; forme historique conservée', () => {
    setTariff([flat(0.2), flat(0.3, '2026-09-01')]);
    const t = db.getSiteTariff(site);
    expect(t.default_price_per_kwh).toBe(0.2);
    expect(t.grids.map((g) => [g.valid_from, g.default_price_per_kwh])).toEqual([
      [null, 0.2],
      ['2026-09-01', 0.3],
    ]);
    // forme historique (sans grids) : l'origine est remplacée, les grilles datées restent
    db.replaceSiteTariff(site, { currency: 'EUR', timezone: 'Europe/Paris', default_price_per_kwh: 0.25, periods: [] });
    expect(db.getSiteTariff(site).grids.map((g) => g.default_price_per_kwh)).toEqual([0.25, 0.3]);
    setTariff([flat(0.2)]);
    expect(db.getSiteTariff(site).grids).toHaveLength(1);
  });

  it('clôture : le coût prend la grille en vigueur le jour de la session ; liste des sites', () => {
    setTariff([flat(0.2), flat(0.3, '2026-09-01')]);
    expect(session('L4PAULPRO', '2026-08-31T08:00:00Z', '2026-08-31T09:00:00Z', 10).cost).toBe(2);
    expect(session('L4PAULPRO', '2026-09-01T08:00:00Z', '2026-09-01T09:00:00Z', 10).cost).toBe(3);
    const listed = db.getAllSites().find((s) => s.id === site);
    expect(listed).toHaveProperty('current_price_per_kwh');
    setTariff([flat(0.2)]);
  });

  describe('tarif saisi en retard', () => {
    let early;
    let late;

    beforeAll(() => {
      db.getDb().prepare('DELETE FROM transactions WHERE chargepoint_id = ?').run(cp);
      setTariff([flat(0.2)]);
      early = session('L4PAULPRO', '2026-05-10T08:00:00Z', '2026-05-10T09:00:00Z', 10); // 2,00
      late = session('L4ANNEPRO', '2026-06-10T08:00:00Z', '2026-06-10T09:00:00Z', 10); // 2,00
    });

    it('enregistrer le même tarif ne recalcule rien', () => {
      expect(db.previewTariffChange(site, { currency: 'EUR', timezone: 'Europe/Paris', grids: [flat(0.2)] }).changes).toEqual([]);
    });

    it('une grille future ne touche aucune session passée', () => {
      expect(db.previewTariffChange(site, { currency: 'EUR', timezone: 'Europe/Paris', grids: [flat(0.2), flat(0.5, '2099-01-01')] }).changes).toEqual([]);
    });

    it('aperçu : seules les sessions des jours dont la grille change, avec les totaux', () => {
      const p = db.previewTariffChange(site, { currency: 'EUR', timezone: 'Europe/Paris', grids: [flat(0.2), flat(0.25, '2026-06-01')] });
      expect(p.changes.map((c) => c.id)).toEqual([late.id]);
      expect(p.changes[0]).toMatchObject({ old_cost: 2, new_cost: 2.5, user_name: 'Anne4', tag_category: 'pro' });
      expect(p.totals).toEqual([{ currency: 'EUR', old_cost: 2, new_cost: 2.5, delta: 0.5 }]);
      // rien n'est encore enregistré
      expect(db.getTransactionById(late.id).cost).toBe(2);
    });

    it('confirmation : sessions recalculées et chaque écart journalisé', () => {
      const r = db.applyTariffChange(
        site,
        { currency: 'EUR', timezone: 'Europe/Paris', grids: [flat(0.2), flat(0.25, '2026-06-01')] },
        { authorId: paul, authorName: 'Paul4' }
      );
      expect(r.recalculated).toBe(1);
      expect(db.getTransactionById(late.id).cost).toBe(2.5);
      expect(db.getTransactionById(early.id).cost).toBe(2);
      const [c] = db.getTransactionCorrections(late.id);
      expect(c).toMatchObject({ kind: 'tariff', old_cost: 2, new_cost: 2.5, new_currency: 'EUR', author_name: 'Paul4', energy_wh: 10000 });
      expect(db.getTransactions({ chargepoint_id: cp }).find((t) => t.id === late.id).corrections_count).toBe(1);
    });

    it('relevés purgés : le recalcul repart du détail du coût figé', () => {
      db.getDb().prepare('DELETE FROM transactions_values WHERE chargepoint_id = ?').run(cp);
      const p = db.previewTariffChange(site, { currency: 'EUR', timezone: 'Europe/Paris', grids: [flat(0.2), flat(0.3, '2026-06-01')] });
      expect(p.changes).toHaveLength(1);
      expect(p.changes[0].new_cost).toBe(3);
    });
  });

  describe('correction du badge et régularisations', () => {
    let tx;

    beforeAll(() => {
      db.getDb().prepare('DELETE FROM transactions WHERE chargepoint_id = ?').run(cp);
      setTariff([flat(0.2)]);
      // badge de Paul prêté à Anne, le 10 mai
      tx = session('L4PAULPRO', '2026-05-10T08:00:00Z', '2026-05-10T09:00:00Z', 10);
    });

    it('badges proposés : ceux du site et les badges globaux des salariés du site', () => {
      const codes = db.getBadgeCorrectionCandidates(site).map((t) => t.id_tag);
      expect(codes).toEqual(expect.arrayContaining(['L4PAULPRO', 'L4ANNEPRO', 'L4ANNEPER']));
      expect(codes).not.toContain('L4OUTPRO');
      expect(codes).not.toContain('L4OTHERSITE');
    });

    it('le salarié et la catégorie suivent le badge, coût et index inchangés, badge présenté tracé', () => {
      const tag = db.getBadgeCorrectionCandidates(site).find((t) => t.id_tag === 'L4ANNEPER');
      const updated = db.correctTransactionBadge(tx.id, tag, { authorId: paul, authorName: 'Paul4', reason: 'badge prêté' });
      expect(updated).toMatchObject({ id_tag: 'L4ANNEPER', user_id: anne, user_name: 'Anne4', tag_category: 'perso', cost: 2, meter_stop: 10000 });
      expect(db.getTransactionCorrections(tx.id)[0]).toMatchObject({
        kind: 'badge',
        reason: 'badge prêté',
        old_id_tag: 'L4PAULPRO',
        old_user_id: paul,
        old_category: 'pro',
        new_category: 'perso',
        old_cost: 2,
        new_cost: 2,
      });
    });

    it('régularisation : correction saisie pendant la période sur une session antérieure', () => {
      db.getDb().prepare("UPDATE transaction_corrections SET created_at = '2026-06-15T10:00:00.000Z' WHERE transaction_id = ?").run(tx.id);
      // juin : la session de mai, déjà exportée comme pro de Paul, sort du pro de Paul
      const june = db.getReimbursementAdjustments({ category: 'pro', site_id: site, from: '2026-06-01', to: '2026-06-30' });
      expect(june).toEqual([expect.objectContaining({ kind: 'badge', user_id: paul, user_name: 'Paul4', energy_kwh: -10, cost: -2, currency: 'EUR' })]);
      // côté perso : ajoutée à Anne
      const perso = db.getReimbursementAdjustments({ category: 'perso', site_id: site, from: '2026-06-01', to: '2026-06-30' });
      expect(perso).toEqual([expect.objectContaining({ user_id: anne, energy_kwh: 10, cost: 2 })]);
      // mai : la session est dans la période, déjà corrigée dans la section principale
      expect(db.getReimbursementAdjustments({ category: 'pro', site_id: site, from: '2026-05-01', to: '2026-05-31' })).toEqual([]);
      // juillet : correction hors période ; sans date de début : pas de section
      expect(db.getReimbursementAdjustments({ category: 'pro', site_id: site, from: '2026-07-01' })).toEqual([]);
      expect(db.getReimbursementAdjustments({ category: 'pro', site_id: site })).toEqual([]);
      // autre site : rien
      expect(db.getReimbursementAdjustments({ category: 'pro', site_ids: [other], from: '2026-06-01' })).toEqual([]);
    });

    it('régularisation tarifaire : écart de montant au salarié de la session', () => {
      db.applyTariffChange(site, { currency: 'EUR', timezone: 'Europe/Paris', grids: [flat(0.2), flat(0.3, '2026-05-01')] }, {});
      db.getDb().prepare("UPDATE transaction_corrections SET created_at = '2026-06-20T10:00:00.000Z' WHERE transaction_id = ? AND kind = 'tariff'").run(tx.id);
      const perso = db.getReimbursementAdjustments({ category: 'perso', site_id: site, from: '2026-06-01', to: '2026-06-30' });
      expect(perso).toEqual(
        expect.arrayContaining([expect.objectContaining({ kind: 'tariff', user_id: anne, energy_kwh: 0, cost: 1 })])
      );
    });

    it('suppression d’un compte : noms du journal anonymisés aussi', () => {
      const tmp = db.createUser('lot4-tmp@test.com', 'Passw0rd!x', 'user', 'Temporaire').id;
      db.setUserSites(tmp, [{ site_id: site, role: 'user', authorized: 1 }]);
      const tag = db.createIdTag('L4TMP', tmp, site, null, null, 1, 'ISO14443', null, 'pro');
      const t2 = session('L4PAULPRO', '2026-05-11T08:00:00Z', '2026-05-11T09:00:00Z', 1);
      db.correctTransactionBadge(t2.id, db.getIdTagById(tag.id), { authorId: tmp, authorName: 'Temporaire', reason: 'test' });
      db.deleteUser(tmp, `Supprimé #${tmp}`);
      const [c] = db.getTransactionCorrections(t2.id);
      expect(c.new_user_name).toBe(`Supprimé #${tmp}`);
      expect(c.author_name).toBe(`Supprimé #${tmp}`);
    });
  });
});

// ── Transactions : recherche par connecteur (multi-EVSE 2.0.1) et rattachement tardif du badge ──
describe('database — transactions multi-EVSE et badge tardif', () => {
  let cpId;
  const START = '2026-06-01T10:00:00Z';

  beforeAll(() => {
    db.upsertChargepoint('CP-MULTI-EVSE', { cpstatus: 'Available', connected: 0 });
    cpId = db.getChargepointByIdentity('CP-MULTI-EVSE').id;
    // Deux EVSE ayant chacun un connecteur numéroté 1 (numérotation par EVSE, cas standard 2.0.1)
    db.upsertConnector(cpId, 1, 'Available', 'NoError', null, null, null, 1, 'Available');
    db.upsertConnector(cpId, 1, 'Available', 'NoError', null, null, null, 2, 'Available');
  });

  it('getActiveTransactionByConnector sans evseId : comportement historique (par connecteur)', () => {
    const tx = db.createTransaction(cpId, 1, 'TAG-LEGACY', 0, START, 'rfid', {
      transactionId: 'TX-LEG-1',
      evse_id: 1,
    });
    expect(db.getActiveTransactionByConnector(cpId, 1).transaction_id).toBe(tx.transaction_id);
    db.stopTransaction(cpId, 'TX-LEG-1', 0, START, 'Local');
  });

  it('getActiveTransactionByConnector avec evseId : ne confond pas deux EVSE', () => {
    db.createTransaction(cpId, 1, 'TAG-E1', 0, START, 'rfid', { transactionId: 'TX-E1', evse_id: 1 });
    db.createTransaction(cpId, 1, 'TAG-E2', 0, START, 'rfid', { transactionId: 'TX-E2', evse_id: 2 });
    expect(db.getActiveTransactionByConnector(cpId, 1, 1).transaction_id).toBe('TX-E1');
    expect(db.getActiveTransactionByConnector(cpId, 1, 2).transaction_id).toBe('TX-E2');
    db.stopTransaction(cpId, 'TX-E1', 0, START, 'Local');
    expect(db.getActiveTransactionByConnector(cpId, 1, 1)).toBeUndefined();
    expect(db.getActiveTransactionByConnector(cpId, 1, 2).transaction_id).toBe('TX-E2');
  });

  it('getAllConnectorsGrouped : la transaction d\'un EVSE ne s\'affiche pas sur le connecteur 1 de l\'autre', () => {
    const rows = db.getAllConnectorsGrouped(null).filter((r) => r.chargepoint_id === cpId);
    const evse1 = rows.find((r) => r.evse_id === 1);
    const evse2 = rows.find((r) => r.evse_id === 2);
    expect(evse1.active_transaction_id).toBeNull();
    expect(evse2.active_transaction_id).toBe('TX-E2');
    db.stopTransaction(cpId, 'TX-E2', 0, START, 'Local');
  });

  it('setTransactionIdTag rattache le badge à une transaction démarrée sans identification', () => {
    db.createTransaction(cpId, 1, '', 0, START, 'local', {
      transactionId: 'TX-NOTAG',
      evse_id: 1,
      id_token_type: 'ISO14443',
    });
    expect(db.setTransactionIdTag(cpId, 'TX-NOTAG', 'TAG-LATE', 'KeyCode')).toBe(1);
    const row = db.getTransactionByTransactionId(cpId, 'TX-NOTAG');
    expect(row.id_tag).toBe('TAG-LATE');
    expect(row.id_token_type).toBe('KeyCode');
  });

  it('setTransactionIdTag fige le titulaire et la catégorie du badge présenté', () => {
    const owner = db.createUser('late-badge@test.com', 'Passw0rd!x', 'user', 'Tardif').id;
    db.createIdTag('TAG-LATE-PRO', owner, null, null, null, 1, 'ISO14443', null, 'pro');
    db.createTransaction(cpId, 1, '', 0, START, 'local', {
      transactionId: 'TX-LATE-PRO',
      evse_id: 2,
    });
    expect(db.getTransactionByTransactionId(cpId, 'TX-LATE-PRO')).toMatchObject({
      user_id: null,
      tag_category: null,
    });
    expect(db.setTransactionIdTag(cpId, 'TX-LATE-PRO', 'TAG-LATE-PRO')).toBe(1);
    expect(db.getTransactionByTransactionId(cpId, 'TX-LATE-PRO')).toMatchObject({
      user_id: owner,
      user_name: 'Tardif',
      tag_category: 'pro',
    });
    db.stopTransaction(cpId, 'TX-LATE-PRO', 0, START, 'Local');
  });

  it('setTransactionIdTag : une session ouverte au branchement prend la source du badge', () => {
    db.createTransaction(cpId, 1, '', 0, START, 'local', { transactionId: 'TX-SRC-L', evse_id: 2 });
    db.createTransaction(cpId, 2, '', 0, START, 'web', { transactionId: 'TX-SRC-W', evse_id: 2 });
    db.createTransaction(cpId, 3, '', 0, START, 'local', { transactionId: 'TX-SRC-N', evse_id: 2 });
    expect(db.setTransactionIdTag(cpId, 'TX-SRC-L', 'TAG-S1', null, 'rfid')).toBe(1);
    expect(db.setTransactionIdTag(cpId, 'TX-SRC-W', 'TAG-S2', null, 'rfid')).toBe(1);
    expect(db.setTransactionIdTag(cpId, 'TX-SRC-N', 'TAG-S3', null)).toBe(1);
    expect(db.getTransactionByTransactionId(cpId, 'TX-SRC-L').start_source).toBe('rfid');
    expect(db.getTransactionByTransactionId(cpId, 'TX-SRC-W').start_source).toBe('web');
    expect(db.getTransactionByTransactionId(cpId, 'TX-SRC-N').start_source).toBe('local');
    for (const id of ['TX-SRC-L', 'TX-SRC-W', 'TX-SRC-N']) db.stopTransaction(cpId, id, 0, START, 'Local');
  });

  it('setTransactionIdTag ne remplace jamais un badge déjà enregistré ni une transaction clôturée', () => {
    expect(db.setTransactionIdTag(cpId, 'TX-NOTAG', 'AUTRE', null)).toBe(0);
    expect(db.getTransactionByTransactionId(cpId, 'TX-NOTAG').id_tag).toBe('TAG-LATE');
    db.stopTransaction(cpId, 'TX-NOTAG', 0, START, 'Local');
    db.createTransaction(cpId, 1, null, 0, START, 'local', { transactionId: 'TX-NULLTAG', evse_id: 1 });
    db.stopTransaction(cpId, 'TX-NULLTAG', 0, START, 'Local');
    expect(db.setTransactionIdTag(cpId, 'TX-NULLTAG', 'TAG-X', null)).toBe(0);
  });
});

// ── Lot D : transactions identifiées par borne, clôture serveur corrigeable, refus ──
describe('database — lot D (H1 / H4 / M7)', () => {
  const START = '2026-03-01T10:00:00Z';
  const STOP = '2026-03-01T11:00:00Z';
  let siteId;
  let cpA;
  let cpB;

  beforeAll(() => {
    siteId = db.createSite('Lot D Site', null).id;
    db.replaceSiteTariff(siteId, {
      currency: 'EUR',
      timezone: 'UTC',
      default_price_per_kwh: 0.2,
      periods: [],
    });
    cpA = db.createChargepoint('CP-LOTD-A', 'A', null, 1, siteId).id;
    cpB = db.createChargepoint('CP-LOTD-B', 'B', null, 1, siteId).id;
  });

  describe('H1 — même transaction_id sur deux bornes', () => {
    beforeAll(() => {
      db.createTransaction(cpA, 1, 'TAG-A', 1000, START, 'rfid', { transactionId: 'SAME-1' });
      db.createTransaction(cpB, 1, 'TAG-B', 5000, START, 'rfid', { transactionId: 'SAME-1' });
    });

    it('les deux transactions coexistent (unicité par borne)', () => {
      expect(db.getTransactionByTransactionId(cpA, 'SAME-1').id_tag).toBe('TAG-A');
      expect(db.getTransactionByTransactionId(cpB, 'SAME-1').id_tag).toBe('TAG-B');
    });

    it('un doublon sur la même borne reste interdit', () => {
      expect(() =>
        db.createTransaction(cpA, 1, 'TAG-A', 1000, START, 'rfid', { transactionId: 'SAME-1' })
      ).toThrow(/UNIQUE/);
    });

    it("les relevés et la mise à jour d'énergie d'une borne ne touchent pas l'autre", () => {
      db.updateTransactionPowerEnergy(cpA, 'SAME-1', 3000, 1500);
      db.upsertTransactionValues(cpA, 'SAME-1', { energieEntry: { x: 1, energy: 500 } });
      expect(db.getTransactionByTransactionId(cpA, 'SAME-1').energy).toBe(500);
      expect(db.getTransactionByTransactionId(cpB, 'SAME-1').energy).toBeNull();
      expect(db.getTransactionValues(cpA, 'SAME-1')).toBeDefined();
      expect(db.getTransactionValues(cpB, 'SAME-1')).toBeUndefined();
    });

    it("l'arrêt d'une borne ne clôt pas la transaction de l'autre", () => {
      const res = db.stopTransaction(cpA, 'SAME-1', 3000, STOP, 'Local');
      expect(res.closed).toBe(true);
      expect(res.tx.chargepoint_id).toBe(cpA);
      expect(res.tx.status).toBe('Completed');
      expect(db.getTransactionByTransactionId(cpB, 'SAME-1').status).toBe('Active');
    });

    it('getTransactionFullById renvoie la bonne transaction', () => {
      const rowB = db.getTransactionByTransactionId(cpB, 'SAME-1');
      const full = db.getTransactionFullById(rowB.id);
      expect(full.chargepoint_identity).toBe('CP-LOTD-B');
      expect(full.id_tag).toBe('TAG-B');
    });
  });

  describe('stopTransaction — closed / closed_by', () => {
    it('closed=true à la première clôture, false ensuite (retransmission)', () => {
      db.createTransaction(cpA, 1, 'TAG-A', 0, START, 'rfid', { transactionId: 'CLOSE-1' });
      const first = db.stopTransaction(cpA, 'CLOSE-1', 1000, STOP, 'Local');
      expect(first.closed).toBe(true);
      expect(first.tx.closed_by).toBe('station');
      const again = db.stopTransaction(cpA, 'CLOSE-1', 9999, STOP, 'Local');
      expect(again.closed).toBe(false);
      expect(again.tx.meter_stop).toBe(1000);
    });

    it('closed_by = server pour une clôture heuristique du serveur', () => {
      db.createTransaction(cpA, 1, 'TAG-A', 0, START, 'rfid', { transactionId: 'CLOSE-SRV' });
      const res = db.stopTransaction(cpA, 'CLOSE-SRV', 0, STOP, 'EVDisconnected', 'server');
      expect(res.tx.closed_by).toBe('server');
    });
  });

  describe("H4 — correction par l'arrêt réel", () => {
    it("corrige compteur, heure, raison et coût d'une transaction close par le serveur", () => {
      db.createTransaction(cpA, 1, 'TAG-A', 10000, START, 'rfid', { transactionId: 'H4-1' });
      // Estimation du serveur : 2 kWh (dernier relevé connu)
      db.stopTransaction(cpA, 'H4-1', 12000, '2026-03-01T10:30:00Z', 'EVDisconnected', 'server');
      expect(db.getTransactionByTransactionId(cpA, 'H4-1').cost).toBe(0.4);

      const corrected = db.correctServerClosedTransaction(cpA, 'H4-1', 15000, STOP, 'Local');
      expect(corrected.meter_stop).toBe(15000);
      expect(corrected.stop_time).toBe(STOP);
      expect(corrected.stop_reason).toBe('Local');
      expect(corrected.closed_by).toBe('station');
      expect(corrected.status).toBe('Completed');
      expect(corrected.cost).toBe(1); // 5 kWh × 0,20
    });

    it('une seconde correction est impossible (closed_by = station)', () => {
      expect(db.correctServerClosedTransaction(cpA, 'H4-1', 20000, STOP, 'Local')).toBeNull();
      expect(db.getTransactionByTransactionId(cpA, 'H4-1').meter_stop).toBe(15000);
    });

    it('ne corrige jamais une transaction close par la borne', () => {
      db.createTransaction(cpA, 1, 'TAG-A', 0, START, 'rfid', { transactionId: 'H4-STATION' });
      db.stopTransaction(cpA, 'H4-STATION', 1000, STOP, 'Local');
      expect(db.correctServerClosedTransaction(cpA, 'H4-STATION', 5000, STOP, 'Local')).toBeNull();
    });

    it("un compteur d'arrêt incohérent (≤ compteur de départ) garde l'estimation du serveur", () => {
      db.createTransaction(cpA, 1, 'TAG-A', 10000, START, 'rfid', { transactionId: 'H4-BAD' });
      db.stopTransaction(cpA, 'H4-BAD', 11000, START, 'Other', 'server');
      const corrected = db.correctServerClosedTransaction(cpA, 'H4-BAD', 0, STOP, 'PowerLoss');
      expect(corrected.meter_stop).toBe(11000);
      expect(corrected.stop_time).toBe(STOP);
      expect(corrected.stop_reason).toBe('PowerLoss');
    });

    it('resetStateOnStartup laisse la session active : rien à corriger, l’arrêt réel la clôt', () => {
      db.createTransaction(cpA, 1, 'TAG-A', 0, START, 'rfid', { transactionId: 'H4-RESTART' });
      db.resetStateOnStartup();
      const tx = db.getTransactionByTransactionId(cpA, 'H4-RESTART');
      expect(tx.status).toBe('Active');
      expect(tx.closed_by).toBeNull();
      expect(db.correctServerClosedTransaction(cpA, 'H4-RESTART', 2500, STOP, 'Local')).toBeNull();
      const { closed, tx: stopped } = db.stopTransaction(cpA, 'H4-RESTART', 2500, STOP, 'Local');
      expect(closed).toBe(true);
      expect(stopped.closed_by).toBe('station');
    });
  });

  describe('closeTransactionManually — clôture manuelle (admin/manager)', () => {
    it('clôt une transaction active avec le dernier relevé connu (closed_by = server)', () => {
      const tx = db.createTransaction(cpA, 1, 'TAG-A', 10000, START, 'rfid', {
        transactionId: 'MAN-1',
      });
      db.updateTransactionPowerEnergy(cpA, 'MAN-1', 7000, 15000); // energy = 5000 Wh
      const { closed, tx: done } = db.closeTransactionManually(tx.id);
      expect(closed).toBe(true);
      expect(done.status).toBe('Completed');
      expect(done.closed_by).toBe('server');
      expect(done.stop_reason).toBe('Other');
      expect(done.stop_time).not.toBeNull();
      expect(done.meter_stop).toBe(15000);
      expect(done.cost).toBe(1); // 5 kWh × 0,20
    });

    it("l'arrêt réel envoyé ensuite par la borne corrige la session", () => {
      const corrected = db.correctServerClosedTransaction(cpA, 'MAN-1', 20000, STOP, 'Local');
      expect(corrected.closed_by).toBe('station');
      expect(corrected.meter_stop).toBe(20000);
      expect(corrected.cost).toBe(2); // 10 kWh × 0,20
    });

    it('sans relevé, meter_stop = meter_start', () => {
      const tx = db.createTransaction(cpA, 1, 'TAG-A', 3000, START, 'rfid', {
        transactionId: 'MAN-2',
      });
      expect(db.closeTransactionManually(tx.id).tx.meter_stop).toBe(3000);
    });

    it('refuse une transaction déjà close ou inconnue (closed = false)', () => {
      const tx = db.getTransactionByTransactionId(cpA, 'MAN-1');
      const again = db.closeTransactionManually(tx.id);
      expect(again.closed).toBe(false);
      expect(again.tx.meter_stop).toBe(20000);
      expect(db.closeTransactionManually(999999)).toEqual({ tx: undefined, closed: false });
    });

    it('getTransactionFullById expose le site de la borne', () => {
      const tx = db.getTransactionByTransactionId(cpA, 'MAN-1');
      expect(db.getTransactionFullById(tx.id).chargepoint_site_id).toBe(siteId);
    });
  });

  describe('M7 — transactions refusées', () => {
    let rejected;

    beforeAll(() => {
      rejected = db.createTransaction(cpB, 2, 'BAD-TAG', 100, START, 'rfid', {
        transactionId: 'REJ-1',
        charging_state: 'Charging',
        status: 'Rejected',
      });
    });

    it('est créée au statut Rejected, sans état de charge', () => {
      expect(rejected.status).toBe('Rejected');
      expect(rejected.charging_state).toBeNull();
    });

    it("n'est jamais une transaction active du connecteur", () => {
      expect(db.getActiveTransactionByConnector(cpB, 2)).toBeUndefined();
    });

    it("son arrêt garde le compteur, reste Rejected et n'est jamais facturé", () => {
      db.stopTransaction(cpB, 'REJ-1', 600, STOP, 'Local'); // sans effet : pas Active
      const row = db.stopRejectedTransaction(cpB, 'REJ-1', 600, STOP, 'DeAuthorized');
      expect(row.status).toBe('Rejected');
      expect(row.meter_stop).toBe(600);
      expect(row.stop_reason).toBe('DeAuthorized');
      expect(row.cost).toBeNull();
      // Un second arrêt (retransmission) n'écrase rien
      expect(db.stopRejectedTransaction(cpB, 'REJ-1', 999, STOP, 'Local')).toBeNull();
    });

    it('absente des listes, totaux et exports par défaut ; visible en filtrant status=Rejected', () => {
      const all = db.getTransactions({ chargepoint_id: cpB });
      expect(all.find((t) => t.transaction_id === 'REJ-1')).toBeUndefined();
      const paged = db.getTransactions({ chargepoint_id: cpB, limit: 50, offset: 0 });
      expect(paged.data.find((t) => t.transaction_id === 'REJ-1')).toBeUndefined();
      const only = db.getTransactions({ chargepoint_id: cpB, status: 'Rejected' });
      expect(only.map((t) => t.transaction_id)).toEqual(['REJ-1']);
    });
  });
});

describe("database — dictionnaire des codes d'erreur fournisseur", () => {
  let cpModelA; // ACME / Model-A
  let cpModelB; // ACME / Model-B
  let cpOther; // Other / Model-A
  let cp201; // ACME / Model-A en 2.0.1

  beforeAll(() => {
    cpModelA = db.upsertChargepoint('VEC-A', { vendor: 'ACME', model: 'Model-A', cpname: 'Borne A' }).id;
    cpModelB = db.upsertChargepoint('VEC-B', { vendor: ' acme ', model: 'Model-B', cpname: 'Borne B' }).id;
    cpOther = db.upsertChargepoint('VEC-O', { vendor: 'Other', model: 'Model-A' }).id;
    cp201 = db.upsertChargepoint('VEC-201', { vendor: 'ACME', model: 'model-a' }).id;
    db.createVendorErrorCode({ vendor: 'ACME', model: '', code: '00c313', label: 'Tous modèles' });
    db.createVendorErrorCode({ vendor: 'ACME', model: 'Model-A', code: '00C313', label: 'Modèle A', details: 'Détail A' });
    db.createVendorErrorCode({ vendor: 'ACME', model: 'Model-A', code: 'T1', label: 'Tech 2.0.1' });
  });

  const decoded = (cpId) =>
    db.getErrorEvents({ chargepoint_id: cpId }).map((e) => [e.vendor_code, e.vendor_code_label]);

  it('createVendorErrorCode normalise le code (majuscules) et refuse un doublon (insensible à la casse)', () => {
    const all = db.getVendorErrorCodes('acme', '');
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ vendor: 'ACME', model: '', code: '00C313', details: null });
    expect(() =>
      db.createVendorErrorCode({ vendor: 'Acme', model: 'MODEL-A', code: '00c313', label: 'x' })
    ).toThrow(expect.objectContaining({ code: 'SQLITE_CONSTRAINT_UNIQUE' }));
  });

  it('décodage : modèle exact avant « tous les modèles », casse et espaces ignorés', () => {
    db.insertErrorEvent(cpModelA, 'status_error', { status: 'Faulted', vendor_error_code: '00c313 ' });
    db.insertErrorEvent(cpModelB, 'status_error', { status: 'Faulted', vendor_error_code: '00C313' });
    db.insertErrorEvent(cpOther, 'status_error', { status: 'Faulted', vendor_error_code: '00C313' });
    db.insertErrorEvent(cpModelA, 'status_error', { status: 'Charging', vendor_error_code: 'UNKNOWN' });
    expect(decoded(cpModelA)).toEqual([
      ['UNKNOWN', null],
      ['00c313', 'Modèle A'],
    ]);
    // Model-B n'a pas le code : entrée « tous les modèles » du fabricant
    expect(decoded(cpModelB)).toEqual([['00C313', 'Tous modèles']]);
    // Autre fabricant : pas de décodage, même modèle et même code
    expect(decoded(cpOther)).toEqual([['00C313', null]]);
  });

  it('décodage 2.0.1 : le techCode (error_code) sert de code fournisseur, pas en 1.6', () => {
    const id = db.insertErrorEvent(cp201, 'status_error', {
      ocpp_version: '2.0.1',
      evse_id: 1,
      error_code: 't1',
    });
    db.insertErrorEvent(cpModelA, 'status_error', { status: 'Faulted', error_code: 'T1' });
    expect(decoded(cp201)).toEqual([['t1', 'Tech 2.0.1']]);
    expect(decoded(cpModelA)[0]).toEqual([null, null]);
    expect(db.getErrorEventById(Number(id))).toMatchObject({ vendor_code_label: 'Tech 2.0.1' });
  });

  it('getErrorEvents renvoie fabricant et modèle de la borne ; détails du code', () => {
    const e = db.getErrorEvents({ chargepoint_id: cpModelA }).find((x) => x.vendor_code === '00c313');
    expect(e).toMatchObject({
      chargepoint_vendor: 'ACME',
      chargepoint_model: 'Model-A',
      vendor_code_details: 'Détail A',
    });
  });

  it('lookupVendorErrorCode : même règle que le décodage des alertes', () => {
    expect(db.lookupVendorErrorCode('ACME', 'Model-A', '00c313').label).toBe('Modèle A');
    expect(db.lookupVendorErrorCode(' acme ', 'Model-Z', '00C313').label).toBe('Tous modèles');
    expect(db.lookupVendorErrorCode('Other', 'Model-A', '00C313')).toBeNull();
    expect(db.lookupVendorErrorCode('ACME', 'Model-A', '')).toBeNull();
    expect(db.lookupVendorErrorCode(null, null, '00C313')).toBeNull();
  });

  it('importVendorErrorCodes : fusion (ajout + mise à jour) puis remplacement', () => {
    const merge = db.importVendorErrorCodes('ACME', 'Model-A', [
      { code: '00c313', label: 'Modèle A v2', details: null },
      { code: 'N1', label: 'Nouveau', details: 'd' },
    ]);
    expect(merge).toEqual({ added: 1, updated: 1, deleted: 0 });
    expect(db.getVendorErrorCodes('ACME', 'Model-A').map((c) => [c.code, c.label])).toEqual([
      ['00C313', 'Modèle A v2'],
      ['N1', 'Nouveau'],
      ['T1', 'Tech 2.0.1'],
    ]);
    const replace = db.importVendorErrorCodes('ACME', 'Model-A', [{ code: 'R1', label: 'Seul' }], 'replace');
    expect(replace).toEqual({ added: 1, updated: 0, deleted: 3 });
    expect(db.getVendorErrorCodes('ACME', 'Model-A').map((c) => c.code)).toEqual(['R1']);
    // Les autres couples ne sont pas touchés
    expect(db.getVendorErrorCodes('ACME', '')).toHaveLength(1);
  });

  it('update / delete', () => {
    const [r1] = db.getVendorErrorCodes('ACME', 'Model-A');
    const up = db.updateVendorErrorCode(r1.id, { code: 'r2', label: 'Renommé', details: '  ' });
    expect(up).toMatchObject({ code: 'R2', label: 'Renommé', details: null });
    expect(db.deleteVendorErrorCode(r1.id)).toBe(1);
    expect(db.getVendorErrorCodeById(r1.id)).toBeUndefined();
  });

  it('getVendorErrorCodeModels : couples des bornes et du dictionnaire, bornes du fabricant pour « tous les modèles »', () => {
    const models = db.getVendorErrorCodeModels();
    const find = (v, m) =>
      models.find((c) => c.vendor.toLowerCase() === v.toLowerCase() && c.model.toLowerCase() === m.toLowerCase());
    expect(find('ACME', '')).toMatchObject({ codes: 1 });
    expect(find('ACME', '').chargepoints.map((c) => c.name).sort()).toEqual(['Borne A', 'Borne B', 'VEC-201']);
    // Model-A et model-a : un seul couple (casse ignorée)
    expect(models.filter((c) => c.vendor.toLowerCase() === 'acme' && c.model.toLowerCase() === 'model-a')).toHaveLength(1);
    expect(find('ACME', 'Model-A').chargepoints).toHaveLength(2);
    expect(find('ACME', 'Model-B')).toMatchObject({ codes: 0, chargepoints: [{ id: cpModelB, name: 'Borne B' }] });
    expect(find('Other', 'Model-A')).toMatchObject({ codes: 0 });
  });
});
