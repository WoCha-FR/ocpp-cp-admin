// Import / export CSV du dictionnaire des codes d'erreur fournisseur (sans dépendance).
//
// Format : en-tête fixe `code;label;details` (ou séparé par des virgules), noms de colonnes
// reconnus sans tenir compte de la casse ni des espaces. `code` et `label` sont obligatoires,
// `details` est facultatif, les colonnes en trop sont ignorées.
// Tolérances pour les fichiers enregistrés depuis Excel : BOM UTF-8, encodage Windows-1252
// (« CSV » simple d'Excel), colonnes vides à droite, lignes entièrement vides, guillemets CSV,
// fins de ligne CRLF / LF mélangées.

const MAX_BYTES = 1024 * 1024;
const MAX_ROWS = 5000;
const MAX_CODE = 50;
const MAX_LABEL = 500;
const MAX_DETAILS = 2000;

class CsvImportError extends Error {
  constructor(code, extra = {}) {
    super(code);
    this.code = code;
    Object.assign(this, extra);
  }
}

const BOM = String.fromCharCode(0xfeff);
const stripBom = (t) => (t.startsWith(BOM) ? t.slice(1) : t);

// Octets → texte. UTF-8 par défaut ; un fichier qui n'est pas de l'UTF-8 valide est relu en
// Windows-1252 (enregistrement « CSV (séparateur : point-virgule) » d'Excel en français).
function decodeCsv(input) {
  if (typeof input === 'string') return { text: stripBom(input), encoding: 'utf-8' };
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input || []);
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    return { text: stripBom(text), encoding: 'utf-8' };
  } catch {
    return { text: new TextDecoder('windows-1252').decode(buf), encoding: 'windows-1252' };
  }
}

// Séparateur de la ligne d'en-tête : « ; » s'il y en a plus que de « , » (hors guillemets)
function detectSeparator(text) {
  let semi = 0;
  let comma = 0;
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === '\n' || ch === '\r')) break;
    else if (!quoted && ch === ';') semi++;
    else if (!quoted && ch === ',') comma++;
  }
  return semi > comma ? ';' : ',';
}

// Analyse RFC 4180 : guillemets doublés, séparateurs et retours à la ligne entre guillemets.
// Retourne les enregistrements avec le numéro de leur première ligne dans le fichier.
function parseRecords(text, sep) {
  const records = [];
  let cells = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let startLine = 1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else {
        if (ch === '\n') line++;
        cell += ch;
      }
    } else if (ch === '"' && cell === '') {
      // Guillemet ouvrant seulement en début de cellule ; ailleurs, caractère ordinaire
      quoted = true;
    } else if (ch === sep) {
      cells.push(cell);
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      cells.push(cell);
      records.push({ line: startLine, cells });
      cells = [];
      cell = '';
      line++;
      startLine = line;
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || cells.length > 0) {
    cells.push(cell);
    records.push({ line: startLine, cells });
  }
  return records;
}

const normalizeHeader = (h) => h.replace(/\s+/g, '').toLowerCase();

// Cellule protégée contre l'injection de formule à l'export (préfixe « ' ») : retiré à l'import
// pour qu'un export se réimporte à l'identique
const FORMULA_START = /^[=+\-@\t\r]/;
function unprotect(s) {
  return s.startsWith("'") && FORMULA_START.test(s.slice(1)) ? s.slice(1) : s;
}

/**
 * Analyse un fichier CSV de codes d'erreur fournisseur.
 * @param {Buffer|string} input contenu du fichier
 * @returns {{ rows: {line:number, code:string, label:string, details:string|null}[],
 *   rejected: {line:number, reason:string, code?:string}[],
 *   warnings: {line?:number, reason:string, code?:string}[], encoding: string, separator: string }}
 * @throws {CsvImportError} ERR_CSV_TOO_LARGE, ERR_CSV_EMPTY, ERR_CSV_HEADER, ERR_CSV_TOO_MANY_ROWS
 */
function parseErrorCodesCsv(input) {
  const size = typeof input === 'string' ? Buffer.byteLength(input) : input?.length || 0;
  if (size > MAX_BYTES) throw new CsvImportError('ERR_CSV_TOO_LARGE');
  const { text, encoding } = decodeCsv(input);
  const separator = detectSeparator(text);
  const records = parseRecords(text, separator).filter((r) => r.cells.some((c) => c.trim()));
  if (records.length === 0) throw new CsvImportError('ERR_CSV_EMPTY');

  const header = records[0].cells.map(normalizeHeader);
  const idx = {
    code: header.indexOf('code'),
    label: header.indexOf('label'),
    details: header.indexOf('details'),
  };
  if (idx.code < 0 || idx.label < 0) throw new CsvImportError('ERR_CSV_HEADER');
  if (records.length - 1 > MAX_ROWS) throw new CsvImportError('ERR_CSV_TOO_MANY_ROWS');

  const warnings = [];
  if (encoding !== 'utf-8') warnings.push({ reason: 'encoding_windows1252' });
  if (text.includes('�')) warnings.push({ reason: 'encoding_replacement' });

  const byCode = new Map();
  const rejected = [];
  for (const { line, cells } of records.slice(1)) {
    const get = (i) => (i >= 0 && i < cells.length ? unprotect(cells[i].trim()) : '');
    const code = get(idx.code).toUpperCase();
    const label = get(idx.label);
    const details = get(idx.details) || null;
    if (!code) {
      rejected.push({ line, reason: 'missing_code' });
      continue;
    }
    if (!label) {
      rejected.push({ line, reason: 'missing_label', code });
      continue;
    }
    if (
      code.length > MAX_CODE ||
      label.length > MAX_LABEL ||
      (details?.length ?? 0) > MAX_DETAILS
    ) {
      rejected.push({ line, reason: 'too_long', code });
      continue;
    }
    // Même code deux fois : la dernière ligne l'emporte
    if (byCode.has(code)) {
      warnings.push({ line, reason: 'duplicate', code });
      byCode.delete(code);
    }
    byCode.set(code, { line, code, label, details });
  }
  return { rows: [...byCode.values()], rejected, warnings, encoding, separator };
}

// Cellule d'export : guillemets si nécessaire, formules neutralisées (CWE-1236)
function csvCell(v) {
  let s = String(v ?? '');
  if (FORMULA_START.test(s) && !(s.trim() !== '' && Number.isFinite(Number(s)))) s = `'${s}`;
  return /[";,\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * CSV du dictionnaire (fichier type ou export), réimportable tel quel : BOM UTF-8 (accents
 * corrects dans Excel), séparateur « ; » comme les autres exports, fins de ligne CRLF.
 * @param {{code:string, label:string, details?:string|null}[]} rows
 */
function buildErrorCodesCsv(rows) {
  const lines = ['code;label;details'];
  for (const r of rows) lines.push([r.code, r.label, r.details].map(csvCell).join(';'));
  return `${BOM}${lines.join('\r\n')}\r\n`;
}

const TEMPLATE_ROWS = [
  { code: '00C313', label: 'Stop charging at CurrentDemand', details: null },
  {
    code: '004005',
    label: 'Temperature of air inlet or input contactor is higher than workable range',
    details: 'Check the air filters',
  },
];

module.exports = {
  parseErrorCodesCsv,
  buildErrorCodesCsv,
  CsvImportError,
  TEMPLATE_ROWS,
  MAX_BYTES,
  MAX_ROWS,
  MAX_CODE,
  MAX_LABEL,
  MAX_DETAILS,
};
