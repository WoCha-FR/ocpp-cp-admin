'use strict';

// Migration 015 : noms des variables initiales 2.0.1 de relevés conformes au Device Model.

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const { initNewDatabase } = require('../../src/migrator');

const MIGRATION = fs.readFileSync(
  path.resolve(__dirname, '../../migrations/015-init-variables-sampled-data.sql'),
  'utf-8'
);

const OLD_NAMES = [
  'SampledDataEnabled',
  'SampledDataTxUpdatedInterval',
  'SampledDataTxUpdatedMeasurands',
  'SampledDataTxStartedMeasurands',
  'SampledDataTxEndedMeasurands',
  'SampledDataAlignedDataInterval',
];

function oldDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE chargepoint_init_variables (
      id INTEGER PRIMARY KEY AUTOINCREMENT, component TEXT NOT NULL, variable TEXT NOT NULL,
      attribute TEXT NOT NULL DEFAULT 'Actual', instance TEXT NOT NULL DEFAULT '',
      value TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (component, variable, attribute, instance));
    INSERT INTO chargepoint_init_variables (id, component, variable, value, enabled) VALUES
      (1, 'SampledDataCtrlr', 'SampledDataEnabled', 'false', 1),
      (2, 'SampledDataCtrlr', 'SampledDataTxUpdatedInterval', '30', 1),
      (3, 'SampledDataCtrlr', 'SampledDataTxUpdatedMeasurands', 'SoC', 0),
      (4, 'SampledDataCtrlr', 'SampledDataTxStartedMeasurands', '', 0),
      (5, 'SampledDataCtrlr', 'SampledDataTxEndedMeasurands', 'Energy.Active.Import.Register', 0),
      (6, 'SampledDataCtrlr', 'SampledDataAlignedDataInterval', '900', 1),
      (7, 'OCPPCommCtrlr', 'HeartbeatInterval', '600', 1);
  `);
  return db;
}

const row = (db, component, variable) =>
  db
    .prepare('SELECT * FROM chargepoint_init_variables WHERE component = ? AND variable = ?')
    .get(component, variable);

const oldRows = (db) =>
  db
    .prepare('SELECT variable FROM chargepoint_init_variables')
    .all()
    .filter((r) => OLD_NAMES.includes(r.variable));

describe('migration 015 — variables de relevés conformes au Device Model 2.0.1', () => {
  let db;
  beforeEach(() => {
    db = oldDb();
  });
  afterEach(() => db.close());

  it('renomme les variables en gardant identifiant, valeur et activation', () => {
    db.exec(MIGRATION);
    expect(row(db, 'SampledDataCtrlr', 'Enabled')).toMatchObject({
      id: 1,
      value: 'false',
      enabled: 1,
    });
    expect(row(db, 'SampledDataCtrlr', 'TxUpdatedInterval')).toMatchObject({
      id: 2,
      value: '30',
      enabled: 1,
    });
    expect(row(db, 'SampledDataCtrlr', 'TxUpdatedMeasurands')).toMatchObject({
      value: 'SoC',
      enabled: 0,
    });
    expect(row(db, 'SampledDataCtrlr', 'TxStartedMeasurands').value).toBe('');
    expect(row(db, 'SampledDataCtrlr', 'TxEndedMeasurands').id).toBe(5);
    expect(oldRows(db)).toEqual([]);
  });

  it('déplace l’intervalle des relevés alignés vers AlignedDataCtrlr', () => {
    db.exec(MIGRATION);
    expect(row(db, 'AlignedDataCtrlr', 'Interval')).toMatchObject({
      id: 6,
      value: '900',
      enabled: 1,
    });
  });

  it('ne touche pas aux autres variables', () => {
    db.exec(MIGRATION);
    expect(row(db, 'OCPPCommCtrlr', 'HeartbeatInterval')).toMatchObject({ id: 7, value: '600' });
  });

  it('garde la variable déjà ajoutée au bon nom et supprime l’ancienne', () => {
    db.exec(`
      INSERT INTO chargepoint_init_variables (id, component, variable, value, enabled) VALUES
        (20, 'SampledDataCtrlr', 'TxUpdatedInterval', '15', 1),
        (21, 'AlignedDataCtrlr', 'Interval', '300', 0);
    `);
    db.exec(MIGRATION);
    expect(row(db, 'SampledDataCtrlr', 'TxUpdatedInterval')).toMatchObject({
      id: 20,
      value: '15',
    });
    expect(row(db, 'AlignedDataCtrlr', 'Interval')).toMatchObject({ id: 21, value: '300' });
    expect(oldRows(db)).toEqual([]);
  });

  it('base neuve (schéma 001) : mêmes noms et mêmes valeurs par défaut', () => {
    const fresh = new Database(':memory:');
    initNewDatabase(fresh);
    const expected = [
      ['SampledDataCtrlr', 'Enabled', 'true'],
      ['SampledDataCtrlr', 'TxUpdatedInterval', '60'],
      [
        'SampledDataCtrlr',
        'TxUpdatedMeasurands',
        'Energy.Active.Import.Register,Power.Active.Import',
      ],
      ['SampledDataCtrlr', 'TxStartedMeasurands', ''],
      ['SampledDataCtrlr', 'TxEndedMeasurands', 'Energy.Active.Import.Register'],
      ['AlignedDataCtrlr', 'Interval', '0'],
    ];
    for (const [component, variable, value] of expected) {
      expect(row(fresh, component, variable)).toMatchObject({ value, enabled: 0 });
    }
    expect(oldRows(fresh)).toEqual([]);
    fresh.close();
  });
});
