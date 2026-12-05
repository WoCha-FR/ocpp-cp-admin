'use strict';

const fs = require('fs');
const path = require('path');
const {
  parseErrorCodesCsv,
  buildErrorCodesCsv,
  TEMPLATE_ROWS,
  MAX_ROWS,
} = require('../../src/csvImport');

const DELTA = fs.readFileSync(path.join(__dirname, '../fixtures/delta-error-codes.csv'));
const BOM = String.fromCharCode(0xfeff);

const errCode = (fn) => {
  try {
    fn();
  } catch (e) {
    return e.code;
  }
  return null;
};

describe('parseErrorCodesCsv', () => {
  it('fichier Delta (en-tête renommé) : 143 codes, colonnes vides et séparateurs ignorés', () => {
    const r = parseErrorCodesCsv(DELTA);
    expect(r.separator).toBe(';');
    expect(r.encoding).toBe('utf-8');
    expect(r.rows).toHaveLength(143);
    expect(r.rejected).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.rows.find((x) => x.code === '00C313')).toMatchObject({
      label: 'Stop charging at CurrentDemand',
      details: null,
    });
    // Zéros de tête conservés, libellé sans espace final
    expect(r.rows[0]).toMatchObject({ line: 2, code: '004001' });
    expect(r.rows.find((x) => x.code === '004002').label).toBe(
      'System input voltage (L2 or L3) is lower than workable range'
    );
  });

  it('séparateur virgule, BOM, guillemets doublés, séparateur et retour à la ligne entre guillemets', () => {
    const csv = `${BOM}code,label,details\r\n00a001,"Label, with ""quotes""","line1\nline2"\r\n00A002,Simple,\r\n`;
    const r = parseErrorCodesCsv(Buffer.from(csv, 'utf8'));
    expect(r.separator).toBe(',');
    expect(r.rows).toEqual([
      { line: 2, code: '00A001', label: 'Label, with "quotes"', details: 'line1\nline2' },
      { line: 4, code: '00A002', label: 'Simple', details: null },
    ]);
  });

  it('en-tête insensible à la casse et aux espaces, colonnes en trop et ordre libre', () => {
    const r = parseErrorCodesCsv('Extra;LABEL ; Code ;Details\nx;Libellé;E1;Détail\n');
    expect(r.rows).toEqual([{ line: 2, code: 'E1', label: 'Libellé', details: 'Détail' }]);
  });

  it('colonne details facultative', () => {
    expect(parseErrorCodesCsv('code;label\nE1;L1').rows).toEqual([
      { line: 2, code: 'E1', label: 'L1', details: null },
    ]);
  });

  it.each([
    ['Alarm code;Description\n004001;x', 'ERR_CSV_HEADER'],
    ['code;details\nE1;x', 'ERR_CSV_HEADER'],
    ['', 'ERR_CSV_EMPTY'],
    [';;;\r\n;;;\r\n', 'ERR_CSV_EMPTY'],
  ])('fichier refusé : %j → %s', (csv, code) => {
    expect(errCode(() => parseErrorCodesCsv(Buffer.from(csv)))).toBe(code);
  });

  it('trop de lignes ou trop volumineux : refusé', () => {
    const many = ['code;label', ...Array.from({ length: MAX_ROWS + 1 }, (_, i) => `C${i};L`)];
    expect(errCode(() => parseErrorCodesCsv(many.join('\n')))).toBe('ERR_CSV_TOO_MANY_ROWS');
    expect(errCode(() => parseErrorCodesCsv(Buffer.alloc(1024 * 1024 + 1, 'a')))).toBe(
      'ERR_CSV_TOO_LARGE'
    );
  });

  it('lignes sans code, sans libellé ou trop longues : rejetées avec leur numéro', () => {
    const csv = ['code;label', ';Sans code', 'E2;', 'E3;OK', `${'X'.repeat(51)};Trop long`].join(
      '\n'
    );
    const r = parseErrorCodesCsv(csv);
    expect(r.rows.map((x) => x.code)).toEqual(['E3']);
    expect(r.rejected).toEqual([
      { line: 2, reason: 'missing_code' },
      { line: 3, reason: 'missing_label', code: 'E2' },
      { line: 5, reason: 'too_long', code: 'X'.repeat(51) },
    ]);
  });

  it('code en double : la dernière ligne est retenue, avec un avertissement', () => {
    const r = parseErrorCodesCsv('code;label\nE1;Premier\ne1;Second\n');
    expect(r.rows).toEqual([{ line: 3, code: 'E1', label: 'Second', details: null }]);
    expect(r.warnings).toEqual([{ line: 3, reason: 'duplicate', code: 'E1' }]);
  });

  it('fichier Windows-1252 (CSV Excel non UTF-8) : relu correctement, avec un avertissement', () => {
    const buf = Buffer.concat([Buffer.from('code;label\nE1;'), Buffer.from([0xe9, 0x74, 0xe9])]);
    const r = parseErrorCodesCsv(buf);
    expect(r.encoding).toBe('windows-1252');
    expect(r.rows[0].label).toBe('été');
    expect(r.warnings).toEqual([{ reason: 'encoding_windows1252' }]);
  });

  it('caractère de remplacement (�) déjà présent : avertissement', () => {
    const r = parseErrorCodesCsv(Buffer.from('code;label\nE1;Temp�rature', 'utf8'));
    expect(r.warnings).toEqual([{ reason: 'encoding_replacement' }]);
  });
});

describe('buildErrorCodesCsv', () => {
  it('fichier type : en-tête code;label;details, BOM, réimportable sans erreur', () => {
    const csv = buildErrorCodesCsv(TEMPLATE_ROWS);
    expect(csv.startsWith(`${BOM}code;label;details\r\n`)).toBe(true);
    const r = parseErrorCodesCsv(Buffer.from(csv, 'utf8'));
    expect(r.rejected).toEqual([]);
    expect(r.rows.map(({ code, label, details }) => ({ code, label, details }))).toEqual(
      TEMPLATE_ROWS
    );
  });

  it('export puis réimport à l’identique (Delta, guillemets, « ; », formules neutralisées)', () => {
    const rows = [
      ...parseErrorCodesCsv(DELTA).rows,
      { code: 'Q1', label: 'a;b "c"', details: 'multi\nligne' },
      { code: 'F1', label: '=SUM(A1)', details: '-détail' },
      { code: '-1', label: 'Code négatif', details: null },
    ].map(({ code, label, details }) => ({ code, label, details }));
    const csv = buildErrorCodesCsv(rows);
    expect(csv).toContain("'=SUM(A1)");
    const again = parseErrorCodesCsv(Buffer.from(csv, 'utf8')).rows.map(
      ({ code, label, details }) => ({ code, label, details })
    );
    expect(again).toEqual(rows);
  });
});
