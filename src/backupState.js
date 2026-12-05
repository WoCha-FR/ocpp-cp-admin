'use strict';

// ── Date de la dernière sauvegarde générée depuis l'interface ──
// Petit fichier d'état à côté de la base (pas de table : réglages et états hors base). Il note
// la génération de l'archive : le navigateur peut encore annuler ou perdre le téléchargement.

const fs = require('fs');
const path = require('path');
const logger = require('./logger').scope('BACKUP');

// Nommé d'après la base (cpadmin.db → cpadmin.db.last-backup.json) : plusieurs bases dans le même
// dossier (instance de test e2e, par exemple) ne partagent pas la même date
function stateFilePath(dbPath) {
  return `${dbPath}.last-backup.json`;
}

/** @returns {{ at: string, sizeBytes: number|null }|null} */
function readLastBackup(dbPath) {
  try {
    const data = JSON.parse(fs.readFileSync(stateFilePath(dbPath), 'utf-8'));
    if (typeof data.at !== 'string' || Number.isNaN(Date.parse(data.at))) return null;
    return { at: data.at, sizeBytes: Number.isFinite(data.sizeBytes) ? data.sizeBytes : null };
  } catch {
    return null;
  }
}

// Un échec d'écriture n'empêche pas la sauvegarde : simple avertissement au journal
function recordBackup(dbPath, { at = new Date().toISOString(), sizeBytes = null } = {}) {
  try {
    fs.writeFileSync(stateFilePath(dbPath), JSON.stringify({ at, sizeBytes }));
  } catch (e) {
    logger.warn(`Unable to record the backup date: ${e.message}`);
  }
}

module.exports = { readLastBackup, recordBackup, stateFilePath };
