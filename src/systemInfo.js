'use strict';

// ── Environnement d'exécution (page d'administration, aide au support) ──

const fs = require('fs');
const os = require('os');

// Conteneur : /.dockerenv (Docker) ou /run/.containerenv (Podman)
function isContainer(exists = fs.existsSync) {
  return exists('/.dockerenv') || exists('/run/.containerenv');
}

/**
 * @param {object} p
 * @param {string} p.sqliteVersion  version de SQLite (select sqlite_version())
 * @param {string} p.logLevel       niveau de log de la configuration
 */
function getEnvironmentInfo({ sqliteVersion, logLevel, exists } = {}) {
  return {
    node: process.version,
    sqlite: sqliteVersion || null,
    // OpenSSL embarqué dans Node (TLS) ; la génération des certificats des bornes utilise,
    // elle, le binaire openssl du système
    openssl: process.versions.openssl || null,
    platform: `${os.type()} ${os.release()} (${process.arch})`,
    container: isContainer(exists),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || null,
    logLevel: logLevel || null,
  };
}

module.exports = { getEnvironmentInfo, isContainer };
