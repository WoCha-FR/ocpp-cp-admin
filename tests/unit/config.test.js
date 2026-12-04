'use strict';

const { deepGet, deepSet, castEnvValue, applyConfigEdits } = require('../../src/config');

describe('config — deepGet', () => {
  const obj = { a: { b: { c: 42 } }, x: 'hello' };

  it('gets a shallow key', () => {
    expect(deepGet(obj, 'x')).toBe('hello');
  });

  it('gets a nested key', () => {
    expect(deepGet(obj, 'a.b.c')).toBe(42);
  });

  it('returns undefined for missing key', () => {
    expect(deepGet(obj, 'a.z')).toBeUndefined();
  });

  it('returns undefined for deeply missing key', () => {
    expect(deepGet(obj, 'a.b.c.d')).toBeUndefined();
  });

  it('returns undefined for null intermediate', () => {
    expect(deepGet({ a: null }, 'a.b')).toBeUndefined();
  });
});

describe('config — deepSet', () => {
  it('sets a shallow key', () => {
    const obj = {};
    deepSet(obj, 'key', 'val');
    expect(obj.key).toBe('val');
  });

  it('sets a nested key', () => {
    const obj = {};
    deepSet(obj, 'a.b.c', 99);
    expect(obj.a.b.c).toBe(99);
  });

  it('creates intermediate objects', () => {
    const obj = {};
    deepSet(obj, 'x.y', true);
    expect(obj.x).toEqual({ y: true });
  });

  it('overwrites an existing value', () => {
    const obj = { a: { b: 1 } };
    deepSet(obj, 'a.b', 2);
    expect(obj.a.b).toBe(2);
  });

  it('replaces a non-object intermediate with an object', () => {
    const obj = { a: 'string' };
    deepSet(obj, 'a.b', 'val');
    expect(obj.a.b).toBe('val');
  });
});

describe('config — castEnvValue', () => {
  it('returns string as-is when type=string', () => {
    expect(castEnvValue('true', 'string')).toBe('true');
    expect(castEnvValue('42', 'string')).toBe('42');
  });

  it('casts "true" to boolean true', () => {
    expect(castEnvValue('true', 'auto')).toBe(true);
  });

  it('casts "false" to boolean false', () => {
    expect(castEnvValue('false', 'auto')).toBe(false);
  });

  it('casts numeric string to number', () => {
    expect(castEnvValue('3000', 'auto')).toBe(3000);
  });

  it('returns string when not a bool/number', () => {
    expect(castEnvValue('localhost', 'auto')).toBe('localhost');
  });

  it('returns string when value is blank', () => {
    expect(castEnvValue('  ', 'auto')).toBe('  ');
  });

  it('splits csv-array into array of trimmed strings', () => {
    expect(castEnvValue('connector_available,connector_unavailable', 'csv-array')).toEqual([
      'connector_available',
      'connector_unavailable',
    ]);
  });

  it('csv-array trims whitespace and filters empty strings', () => {
    expect(castEnvValue(' a , , b ', 'csv-array')).toEqual(['a', 'b']);
  });

  it('csv-array with single value returns single-element array', () => {
    expect(castEnvValue('server_started', 'csv-array')).toEqual(['server_started']);
  });
});

// RET-02 : l'éditeur envoie tous les champs, y compris ceux laissés vides car absents du fichier
describe('config — applyConfigEdits (éditeur de configuration)', () => {
  it('un nombre vide absent du fichier reste absent (la valeur par défaut s’applique, pas 0)', () => {
    const raw = applyConfigEdits(
      { ocpp: { wsPort: 9000 } },
      { 'retention.sessionsDays': '', 'retention.meterValuesDays': '', 'ocpp.wsRateLimitPerMinute': '' }
    );
    expect(deepGet(raw, 'retention.sessionsDays')).toBeUndefined();
    expect(deepGet(raw, 'ocpp.wsRateLimitPerMinute')).toBeUndefined();
    expect(raw).toEqual({ ocpp: { wsPort: 9000 } });
  });

  it('un nombre vidé retire la clé présente (retour à la valeur par défaut)', () => {
    const raw = applyConfigEdits(
      { retention: { sessionsDays: 0, ocppMessagesDays: 30 } },
      { 'retention.sessionsDays': '  ', 'retention.ocppMessagesDays': null }
    );
    expect(raw.retention).toEqual({});
  });

  it('nombres saisis : convertis, 0 explicite conservé, valeur invalide ignorée', () => {
    const raw = applyConfigEdits(
      { retention: { rejectionsDays: 365 } },
      { 'retention.sessionsDays': '30', 'retention.meterValuesDays': '0', 'retention.rejectionsDays': 'abc' }
    );
    expect(raw.retention).toEqual({ sessionsDays: 30, meterValuesDays: 0, rejectionsDays: 365 });
  });

  it('booléens, listes et chaînes inchangés ; clé inconnue ignorée', () => {
    const raw = applyConfigEdits(
      {},
      {
        'retention.enabled': 'true',
        'ocpp.wss.enabled': false,
        'ocpp.host': '0.0.0.0',
        'not.a.field': 'x',
      }
    );
    expect(raw).toEqual({ retention: { enabled: true }, ocpp: { wss: { enabled: false }, host: '0.0.0.0' } });
  });
});
