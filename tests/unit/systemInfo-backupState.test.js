'use strict';

// Environnement d'exécution et date de la dernière sauvegarde (page d'administration)

const fs = require('fs');
const os = require('os');
const path = require('path');

const mockWarn = jest.fn();
jest.mock('../../src/logger', () => ({
  scope: () => ({ info: jest.fn(), warn: mockWarn, error: jest.fn(), debug: jest.fn() }),
}));

const { getEnvironmentInfo, isContainer } = require('../../src/systemInfo');
const { readLastBackup, recordBackup, stateFilePath } = require('../../src/backupState');

describe('getEnvironmentInfo', () => {
  it('versions, système, fuseau et niveau de log', () => {
    const env = getEnvironmentInfo({
      sqliteVersion: '3.50.0',
      logLevel: 'info',
      exists: () => false,
    });
    expect(env).toMatchObject({
      node: process.version,
      sqlite: '3.50.0',
      openssl: process.versions.openssl,
      container: false,
      logLevel: 'info',
    });
    expect(env.platform).toContain(process.arch);
    expect(typeof env.timeZone).toBe('string');
  });

  it('conteneur détecté par /.dockerenv ou /run/.containerenv', () => {
    expect(isContainer((p) => p === '/.dockerenv')).toBe(true);
    expect(isContainer((p) => p === '/run/.containerenv')).toBe(true);
    expect(isContainer(() => false)).toBe(false);
  });
});

describe('backupState', () => {
  let dir;
  let dbPath;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cpadmin-backupstate-'));
    dbPath = path.join(dir, 'cpadmin.db');
    mockWarn.mockClear();
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('aucune sauvegarde notée → null', () => {
    expect(readLastBackup(dbPath)).toBeNull();
  });

  it('note puis relit la date et la taille, fichier à côté de la base', () => {
    recordBackup(dbPath, { at: '2026-12-05T10:00:00.000Z', sizeBytes: 1234 });
    expect(stateFilePath(dbPath)).toBe(path.join(dir, 'cpadmin.db.last-backup.json'));
    expect(readLastBackup(dbPath)).toEqual({ at: '2026-12-05T10:00:00.000Z', sizeBytes: 1234 });
  });

  it('fichier corrompu ou date invalide → null', () => {
    fs.writeFileSync(stateFilePath(dbPath), '{pas du json');
    expect(readLastBackup(dbPath)).toBeNull();
    fs.writeFileSync(stateFilePath(dbPath), JSON.stringify({ at: 'hier', sizeBytes: 1 }));
    expect(readLastBackup(dbPath)).toBeNull();
  });

  it("échec d'écriture : avertissement, sans exception", () => {
    expect(() => recordBackup(path.join(dir, 'absent', 'cpadmin.db'))).not.toThrow();
    expect(mockWarn).toHaveBeenCalledTimes(1);
  });
});
