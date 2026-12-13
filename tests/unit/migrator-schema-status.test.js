'use strict';

// État du schéma (page d'administration) et détection d'une base plus récente que le code.

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const mockWarn = jest.fn();
jest.mock('../../src/logger', () => ({
  scope: () => ({ info: jest.fn(), warn: mockWarn, error: jest.fn(), debug: jest.fn() }),
}));

const { initNewDatabase, runMigrations, getSchemaStatus } = require('../../src/migrator');

const FILES = fs
  .readdirSync(path.resolve(__dirname, '../../migrations'))
  .filter((f) => f.endsWith('.sql'))
  .sort();

describe('getSchemaStatus', () => {
  let db;
  beforeEach(() => {
    mockWarn.mockClear();
    db = new Database(':memory:');
    initNewDatabase(db);
  });
  afterEach(() => db.close());

  it('base à jour : dernière migration connue, aucune inconnue', () => {
    const st = getSchemaStatus(db);
    expect(st.latest.filename).toBe(FILES[FILES.length - 1]);
    expect(st.latest.appliedAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(st.applied).toBe(FILES.length);
    expect(st.known).toBe(FILES.length);
    expect(st.unknownInDb).toEqual([]);
  });

  it('base plus récente que le code : migrations inconnues listées, la plus récente en dernière', () => {
    db.prepare('INSERT INTO schema_migrations (filename) VALUES (?), (?)').run(
      '999-future-b.sql',
      '998-future-a.sql'
    );
    const st = getSchemaStatus(db);
    expect(st.unknownInDb).toEqual(['998-future-a.sql', '999-future-b.sql']);
    expect(st.latest.filename).toBe('999-future-b.sql');
    expect(st.applied).toBe(FILES.length + 2);
    expect(st.known).toBe(FILES.length);
  });

  it('runMigrations avertit au démarrage si la base contient des migrations inconnues', () => {
    runMigrations(db);
    expect(mockWarn).not.toHaveBeenCalled();
    db.prepare('INSERT INTO schema_migrations (filename) VALUES (?)').run('999-future.sql');
    runMigrations(db);
    expect(mockWarn).toHaveBeenCalledTimes(1);
    expect(mockWarn.mock.calls[0][0]).toContain('999-future.sql');
  });
});
