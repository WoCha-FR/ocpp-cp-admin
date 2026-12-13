'use strict';

// ── Échéances des certificats (page d'administration) ──
// Lecture à chaque appel (les certificats sont rechargés à chaud) via crypto.X509Certificate :
// aucun appel à openssl. Pour un fichier qui contient une chaîne (fullchain.pem), seul le premier
// certificat est lu : le certificat du serveur lui-même, ou la première CA d'un fichier de CA.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const WARN_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const PEM_RE = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/;

// "CN=foo\nO=bar" → "foo" (à défaut, le sujet complet sur une ligne)
function commonName(dn) {
  const cn = /(?:^|\n)CN=([^\n]+)/.exec(dn || '');
  return cn ? cn[1] : (dn || '').replace(/\n/g, ', ');
}

function statusFor(validTo, now) {
  const daysLeft = Math.floor((validTo.getTime() - now.getTime()) / DAY_MS);
  if (validTo.getTime() <= now.getTime()) return { status: 'expired', daysLeft };
  return { status: daysLeft < WARN_DAYS ? 'expiring' : 'ok', daysLeft };
}

/**
 * Lit le premier certificat PEM d'un fichier.
 * @returns {{ file, status, subject?, issuer?, validFrom?, validTo?, daysLeft? }}
 *   status : ok | expiring (< WARN_DAYS jours) | expired | missing | unreadable
 */
function readCertificateInfo(filePath, now = new Date()) {
  let content;
  try {
    content = fs.readFileSync(filePath, 'utf-8');
  } catch (e) {
    return { file: filePath, status: e.code === 'ENOENT' ? 'missing' : 'unreadable' };
  }
  const pem = PEM_RE.exec(content);
  if (!pem) return { file: filePath, status: 'unreadable' };
  let cert;
  try {
    cert = new crypto.X509Certificate(pem[0]);
  } catch {
    return { file: filePath, status: 'unreadable' };
  }
  const validTo = new Date(cert.validTo);
  return {
    file: filePath,
    subject: commonName(cert.subject),
    issuer: commonName(cert.issuer),
    validFrom: new Date(cert.validFrom).toISOString(),
    validTo: validTo.toISOString(),
    ...statusFor(validTo, now),
  };
}

/**
 * Certificats utilisés par l'application, selon la configuration :
 *   - webuiHttps : certificat HTTPS de l'interface (si webui.https.enabled)
 *   - wssRsa / wssEcdsa : certificats du serveur OCPP WSS (si ocpp.wss.enabled)
 *   - wssRootCa : racine ajoutée à la chaîne WSS (ocpp.wss.rootCaFile)
 *   - wssManualCa : CA manuelle des certificats clients (ocpp.wss.caFile)
 *   - localCa : CA locale qui signe les certificats des bornes (seulement si elle existe)
 * et, à part, les certificats clients des bornes non archivées.
 *
 * @param {object} p
 * @param {object} p.config            configuration applicative
 * @param {string} p.configDir         dossier de référence des chemins relatifs
 * @param {string} p.localCaCertPath   chemin absolu du certificat de la CA locale
 * @param {Array}  p.chargepoints      bornes { id, identity, cpname, archived_at }
 * @param {(identity: string) => string|null} p.clientCertPath  chemin du certificat client, ou null
 */
function getCertificatesStatus({
  config,
  configDir,
  localCaCertPath,
  chargepoints,
  clientCertPath,
  now = new Date(),
}) {
  const resolve = (f) => path.resolve(configDir, f);
  const server = [];
  const add = (kind, file) => {
    if (file) server.push({ kind, ...readCertificateInfo(resolve(file), now) });
  };

  const https = config.webui?.https;
  if (https?.enabled) add('webuiHttps', https.certFile);

  const wss = config.ocpp?.wss;
  if (wss?.enabled) {
    add('wssRsa', wss.rsa?.certFile);
    add('wssEcdsa', wss.ecdsa?.certFile);
    add('wssRootCa', wss.rootCaFile);
    add('wssManualCa', wss.caFile);
  }
  if (localCaCertPath && fs.existsSync(localCaCertPath)) {
    server.push({ kind: 'localCa', ...readCertificateInfo(localCaCertPath, now) });
  }

  const clients = [];
  for (const cp of chargepoints || []) {
    if (cp.archived_at) continue;
    const certPath = clientCertPath(cp.identity);
    if (!certPath) continue;
    clients.push({
      chargepointId: cp.id,
      identity: cp.identity,
      cpname: cp.cpname || null,
      ...readCertificateInfo(certPath, now),
    });
  }
  // Les plus proches de l'expiration d'abord (illisibles en tête : à traiter)
  const order = (c) => (c.validTo ? Date.parse(c.validTo) : -Infinity);
  clients.sort((a, b) => order(a) - order(b));

  return { warnDays: WARN_DAYS, server, chargepoints: clients };
}

module.exports = { WARN_DAYS, readCertificateInfo, getCertificatesStatus };
