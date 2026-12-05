'use strict';

// ── PROXY protocol (v1 et v2) sur le port OCPP WSS ──
// Derrière un reverse proxy en TCP passthrough (Traefik), le TLS arrive intact sur l'application
// mais l'adresse de la connexion est celle du proxy : limite de connexions commune à toutes les
// bornes, identités en double jamais détectées. Le proxy envoie alors, avant le TLS, un en-tête
// PROXY protocol portant l'adresse réelle de la borne (spécification HAProxy).
//
// ocpp.wss.proxyProtocol : à n'activer que si le port WSS n'est joignable que par le proxy (un
// client direct pourrait sinon annoncer l'adresse de son choix). Une connexion sans en-tête
// valide est coupée.

const net = require('net');

const V2_SIGNATURE = Buffer.from([
  0x0d, 0x0a, 0x0d, 0x0a, 0x00, 0x0d, 0x0a, 0x51, 0x55, 0x49, 0x54, 0x0a,
]);
const V1_PREFIX = Buffer.from('PROXY ', 'ascii');
const V1_MAX_LENGTH = 107; // CRLF compris
const V2_MAX_LENGTH = 16 + 2048; // en-tête fixe + adresses et TLV (bornés)

// Adresse IPv6 (16 octets) en notation compacte : plus longue suite de groupes nuls → « :: »
function formatIpv6(buf) {
  const groups = [];
  for (let i = 0; i < 16; i += 2) groups.push(buf.readUInt16BE(i).toString(16));
  if (groups.slice(0, 6).every((g, i) => (i < 5 ? g === '0' : g === 'ffff'))) {
    return `::ffff:${buf[12]}.${buf[13]}.${buf[14]}.${buf[15]}`;
  }
  let bestStart = -1;
  let bestLen = 0;
  for (let i = 0; i < 8;) {
    if (groups[i] !== '0') {
      i++;
      continue;
    }
    let j = i;
    while (j < 8 && groups[j] === '0') j++;
    if (j - i > bestLen) [bestStart, bestLen] = [i, j - i];
    i = j;
  }
  if (bestLen < 2) return groups.join(':');
  const head = groups.slice(0, bestStart).join(':');
  const tail = groups.slice(bestStart + bestLen).join(':');
  return `${head}::${tail}`;
}

function startsWithPrefixOf(buffer, signature) {
  const n = Math.min(buffer.length, signature.length);
  return buffer.subarray(0, n).equals(signature.subarray(0, n));
}

function parseV2(buffer) {
  if (buffer.length < 16) return { needMore: true };
  const verCmd = buffer[12];
  if (verCmd >> 4 !== 2) return { error: 'unsupported PROXY protocol v2 version' };
  const length = 16 + buffer.readUInt16BE(14);
  if (length > V2_MAX_LENGTH) return { error: 'PROXY protocol v2 header too long' };
  if (buffer.length < length) return { needMore: true };
  const command = verCmd & 0x0f;
  if (command === 0x0) return { length, local: true }; // LOCAL : contrôle de santé du proxy
  if (command !== 0x1) return { error: 'unknown PROXY protocol v2 command' };
  const family = buffer[13] >> 4;
  if (family === 0x1 && length >= 16 + 12) {
    const a = buffer.subarray(16, 20);
    return { length, address: `${a[0]}.${a[1]}.${a[2]}.${a[3]}`, port: buffer.readUInt16BE(24) };
  }
  if (family === 0x2 && length >= 16 + 36) {
    return { length, address: formatIpv6(buffer.subarray(16, 32)), port: buffer.readUInt16BE(48) };
  }
  // AF_UNSPEC / AF_UNIX : pas d'adresse IP exploitable
  return { length, local: true };
}

function parseV1(buffer) {
  const end = buffer.indexOf('\r\n', 0, 'ascii');
  if (end === -1) {
    return buffer.length >= V1_MAX_LENGTH
      ? { error: 'PROXY protocol v1 header too long' }
      : { needMore: true };
  }
  const length = end + 2;
  if (length > V1_MAX_LENGTH) return { error: 'PROXY protocol v1 header too long' };
  const parts = buffer.subarray(0, end).toString('ascii').split(' ');
  if (parts[1] === 'UNKNOWN') return { length, local: true };
  if ((parts[1] !== 'TCP4' && parts[1] !== 'TCP6') || parts.length !== 6) {
    return { error: 'invalid PROXY protocol v1 header' };
  }
  // Adresse reprise dans les journaux, la limite de connexions et la fiche de la borne : une
  // adresse IP de la famille annoncée, rien d'autre
  if (net.isIP(parts[2]) !== (parts[1] === 'TCP4' ? 4 : 6)) {
    return { error: 'invalid PROXY protocol v1 address' };
  }
  const port = Number(parts[4]);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    return { error: 'invalid PROXY protocol v1 port' };
  }
  return { length, address: parts[2], port };
}

/**
 * Lit un en-tête PROXY protocol au début de `buffer`.
 * @returns {{needMore: true} | {error: string} | {length: number, local: true}
 *   | {length: number, address: string, port: number}} length = taille de l'en-tête
 */
function parseProxyHeader(buffer) {
  if (startsWithPrefixOf(buffer, V2_SIGNATURE)) {
    return buffer.length < V2_SIGNATURE.length ? { needMore: true } : parseV2(buffer);
  }
  if (startsWithPrefixOf(buffer, V1_PREFIX)) {
    return buffer.length < V1_PREFIX.length ? { needMore: true } : parseV1(buffer);
  }
  return { error: 'missing PROXY protocol header' };
}

// Adresse réelle annoncée par le proxy, par socket TCP brut
const proxiedAddresses = new WeakMap();

/** Adresse annoncée pour une connexion (socket brut, ou TLSSocket qui l'enveloppe) */
function getProxiedAddress(socket) {
  if (!socket) return null;
  return proxiedAddresses.get(socket) ?? proxiedAddresses.get(socket._parent) ?? null;
}

/**
 * Lit l'en-tête PROXY protocol de chaque connexion reçue par `netServer`, puis la confie à
 * `tlsServer` (serveur HTTPS du port WSS) comme si elle lui était arrivée directement.
 */
function attachProxyProtocol(netServer, tlsServer, { timeoutMs = 5000, log = null } = {}) {
  netServer.on('connection', (socket) => {
    let buffer = Buffer.alloc(0);
    const remote = `${socket.remoteAddress}:${socket.remotePort}`;

    const cleanup = () => {
      clearTimeout(timer);
      socket.removeListener('data', onData);
      socket.removeListener('error', onError);
      socket.removeListener('end', onEnd);
    };
    const fail = (reason) => {
      cleanup();
      if (log) log.warn(`WSS connection from ${remote} closed: ${reason}`);
      socket.destroy();
    };
    const onError = () => cleanup();
    const onEnd = () => fail('closed before the PROXY protocol header');
    const onData = (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      const result = parseProxyHeader(buffer);
      if (result.needMore) return;
      if (result.error) return fail(result.error);
      cleanup();
      socket.pause();
      if (!result.local) proxiedAddresses.set(socket, result.address);
      const rest = buffer.subarray(result.length);
      if (rest.length > 0) socket.unshift(rest);
      tlsServer.emit('connection', socket);
    };
    const timer = setTimeout(() => fail('no PROXY protocol header received in time'), timeoutMs);
    if (timer.unref) timer.unref();

    socket.on('data', onData);
    socket.on('error', onError);
    socket.on('end', onEnd);
  });
}

module.exports = { parseProxyHeader, attachProxyProtocol, getProxiedAddress };
