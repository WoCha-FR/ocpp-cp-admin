'use strict';

const net = require('net');
const { parseProxyHeader, attachProxyProtocol, getProxiedAddress } = require('../../src/proxyProtocol');

const SIGNATURE = Buffer.from([0x0d, 0x0a, 0x0d, 0x0a, 0x00, 0x0d, 0x0a, 0x51, 0x55, 0x49, 0x54, 0x0a]);

function v2Header({ command = 0x1, family = 0x1, address = Buffer.alloc(0), tlv = Buffer.alloc(0) } = {}) {
  const body = Buffer.concat([address, tlv]);
  const fixed = Buffer.alloc(4);
  fixed[0] = 0x20 | command;
  fixed[1] = (family << 4) | 0x1;
  fixed.writeUInt16BE(body.length, 2);
  return Buffer.concat([SIGNATURE, fixed, body]);
}

function ipv4Block(src, srcPort) {
  const b = Buffer.alloc(12);
  src.split('.').forEach((n, i) => (b[i] = Number(n)));
  b[4] = 10;
  b[7] = 1;
  b.writeUInt16BE(srcPort, 8);
  b.writeUInt16BE(9001, 10);
  return b;
}

function ipv6Block(groups, srcPort) {
  const b = Buffer.alloc(36);
  groups.forEach((g, i) => b.writeUInt16BE(g, i * 2));
  b.writeUInt16BE(srcPort, 32);
  b.writeUInt16BE(9001, 34);
  return b;
}

describe('parseProxyHeader — v2', () => {
  it('lit une adresse IPv4 et indique la taille de l’en-tête (TLV compris)', () => {
    const header = v2Header({ address: ipv4Block('203.0.113.7', 51000), tlv: Buffer.from([0x04, 0x00, 0x01, 0x00]) });
    expect(parseProxyHeader(Buffer.concat([header, Buffer.from('suite')]))).toEqual({
      length: header.length,
      address: '203.0.113.7',
      port: 51000,
    });
  });

  it('lit une adresse IPv6 en notation compacte', () => {
    const header = v2Header({ family: 0x2, address: ipv6Block([0x2001, 0xdb8, 0, 0, 0, 0, 0, 1], 443) });
    expect(parseProxyHeader(header)).toMatchObject({ address: '2001:db8::1', port: 443 });
    const mapped = v2Header({ family: 0x2, address: ipv6Block([0, 0, 0, 0, 0, 0xffff, 0xc633, 0x6409], 1) });
    expect(parseProxyHeader(mapped).address).toBe('::ffff:198.51.100.9');
  });

  it('LOCAL ou famille non IP : pas d’adresse', () => {
    expect(parseProxyHeader(v2Header({ command: 0x0, family: 0x0 }))).toEqual({ length: 16, local: true });
    expect(parseProxyHeader(v2Header({ family: 0x0 }))).toEqual({ length: 16, local: true });
  });

  it('en-tête incomplet : attend la suite, quelle que soit la coupure', () => {
    const header = v2Header({ address: ipv4Block('203.0.113.7', 1) });
    for (let n = 1; n < header.length; n++) {
      expect(parseProxyHeader(header.subarray(0, n))).toEqual({ needMore: true });
    }
  });

  it('refuse une version inconnue, une commande inconnue, un en-tête trop long', () => {
    const badVersion = v2Header({ address: ipv4Block('1.2.3.4', 1) });
    badVersion[12] = 0x11;
    expect(parseProxyHeader(badVersion).error).toMatch(/version/);
    expect(parseProxyHeader(v2Header({ command: 0x5 })).error).toMatch(/command/);
    const tooLong = v2Header();
    tooLong.writeUInt16BE(4000, 14);
    expect(parseProxyHeader(tooLong).error).toMatch(/too long/);
  });
});

describe('parseProxyHeader — v1', () => {
  it('lit TCP4 et TCP6', () => {
    const line = 'PROXY TCP4 203.0.113.7 10.0.0.1 51000 9001\r\n';
    expect(parseProxyHeader(Buffer.from(line + '\x16\x03'))).toEqual({
      length: line.length,
      address: '203.0.113.7',
      port: 51000,
    });
    expect(parseProxyHeader(Buffer.from('PROXY TCP6 2001:db8::1 ::1 443 9001\r\n')).address).toBe('2001:db8::1');
  });

  it('UNKNOWN : pas d’adresse ; incomplet : attend ; invalide : refusé', () => {
    expect(parseProxyHeader(Buffer.from('PROXY UNKNOWN\r\n'))).toEqual({ length: 15, local: true });
    expect(parseProxyHeader(Buffer.from('PROXY TCP4 1.2.3.4'))).toEqual({ needMore: true });
    expect(parseProxyHeader(Buffer.from('PRO'))).toEqual({ needMore: true });
    expect(parseProxyHeader(Buffer.from('PROXY UDP4 1.2.3.4 5.6.7.8 1 2\r\n')).error).toBeDefined();
    expect(parseProxyHeader(Buffer.from('PROXY TCP4 1.2.3.4 5.6.7.8 99999 2\r\n')).error).toMatch(/port/);
    expect(parseProxyHeader(Buffer.from('PROXY ' + 'x'.repeat(120))).error).toMatch(/too long/);
  });

  it('adresse source invalide ou d’une autre famille : refusé', () => {
    expect(parseProxyHeader(Buffer.from('PROXY TCP4 <b>x</b> 5.6.7.8 1 2\r\n')).error).toMatch(/address/);
    expect(parseProxyHeader(Buffer.from('PROXY TCP4 2001:db8::1 5.6.7.8 1 2\r\n')).error).toMatch(/address/);
    expect(parseProxyHeader(Buffer.from('PROXY TCP6 1.2.3.4 ::1 1 2\r\n')).error).toMatch(/address/);
    expect(parseProxyHeader(Buffer.from('PROXY TCP4 999.1.1.1 5.6.7.8 1 2\r\n')).error).toMatch(/address/);
  });
});

it('sans en-tête (ClientHello TLS direct) : refusé', () => {
  expect(parseProxyHeader(Buffer.from([0x16, 0x03, 0x01, 0x02, 0x00]))).toEqual({
    error: 'missing PROXY protocol header',
  });
});

// Avec de vrais sockets et le vrai serveur HTTPS du port WSS : l'en-tête est retiré, le TLS qui
// le suit (dans le même paquet ou non) arrive intact. Un serveur HTTP en clair ne conviendrait pas :
// il lit le socket natif et ignorerait les octets remis en tête après l'en-tête.
const opensslAvailableSync = (() => {
  try {
    require('child_process').execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
const describeIfOpenssl = opensslAvailableSync ? describe : describe.skip;

describeIfOpenssl('attachProxyProtocol (TLS, openssl requis pour le certificat de test)', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const https = require('https');
  const tls = require('tls');
  let dir;
  let proxyServer;
  let appServer;
  let port;
  const log = { warn: jest.fn() };

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cpadmin-proxyproto-'));
    const key = path.join(dir, 'key.pem');
    const cert = path.join(dir, 'cert.pem');
    require('child_process').execFileSync(
      'openssl',
      ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes',
        '-days', '1', '-subj', '/CN=localhost', '-keyout', key, '-out', cert],
      { stdio: 'ignore', env: { ...process.env, MSYS2_ARG_CONV_EXCL: '*' } }
    );
    appServer = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (req, res) => {
      res.end(JSON.stringify({ address: getProxiedAddress(req.socket) }));
    });
    proxyServer = net.createServer();
    attachProxyProtocol(proxyServer, appServer, { timeoutMs: 300, log });
    await new Promise((resolve) => proxyServer.listen(0, '127.0.0.1', resolve));
    port = proxyServer.address().port;
  });

  afterAll(async () => {
    await new Promise((resolve) => proxyServer.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // Requête HTTPS précédée de `header`. `coalesce` : un relais TCP (le rôle de Traefik) envoie
  // l'en-tête et le ClientHello dans la même écriture
  async function requestThrough(header, { coalesce = false } = {}) {
    let relay = null;
    let target = port;
    const relayed = new Set();
    if (coalesce) {
      relay = net.createServer((client) => {
        const upstream = net.connect(port, '127.0.0.1');
        relayed.add(client).add(upstream);
        upstream.on('error', () => client.destroy());
        client.on('error', () => upstream.destroy());
        client.once('data', (hello) => {
          upstream.write(Buffer.concat([header, hello]));
          client.pipe(upstream);
          upstream.pipe(client);
        });
      });
      await new Promise((resolve) => relay.listen(0, '127.0.0.1', resolve));
      target = relay.address().port;
    }
    const data = await new Promise((resolve) => {
      const raw = net.connect(target, '127.0.0.1');
      raw.on('error', () => {});
      raw.on('close', () => resolve(null));
      raw.on('connect', () => {
        if (!coalesce) raw.write(header);
        const t = tls.connect({ socket: raw, rejectUnauthorized: false }, () => {
          t.write('GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
        });
        let body = '';
        t.on('data', (d) => (body += d));
        t.on('error', () => {});
        t.on('end', () => {
          resolve(body);
          raw.destroy();
        });
      });
    });
    if (relay) {
      for (const socket of relayed) socket.destroy();
      await new Promise((resolve) => relay.close(resolve));
    }
    return data;
  }

  it('en-tête v2 et ClientHello dans la même écriture : adresse annoncée, TLS intact', async () => {
    const header = v2Header({ address: ipv4Block('203.0.113.7', 51000) });
    expect(await requestThrough(header, { coalesce: true })).toContain('{"address":"203.0.113.7"}');
  });

  it('en-tête v1 seul, puis TLS', async () => {
    const header = Buffer.from('PROXY TCP4 198.51.100.9 10.0.0.1 4000 9001\r\n');
    expect(await requestThrough(header)).toContain('{"address":"198.51.100.9"}');
  });

  it('LOCAL (contrôle de santé du proxy) : connexion acceptée sans adresse annoncée', async () => {
    const header = v2Header({ command: 0x0, family: 0x0 });
    expect(await requestThrough(header, { coalesce: true })).toContain('{"address":null}');
  });

  it('sans en-tête : connexion coupée et journalisée', async () => {
    log.warn.mockClear();
    const result = await new Promise((resolve) => {
      https
        .get({ host: '127.0.0.1', port, rejectUnauthorized: false, agent: false }, () => resolve('accepted'))
        .on('error', (e) => resolve(e.code));
    });
    expect(result).not.toBe('accepted');
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('missing PROXY protocol header'));
  });

  it('en-tête trop lent : connexion coupée', async () => {
    log.warn.mockClear();
    await new Promise((resolve) => {
      const socket = net.connect(port, '127.0.0.1');
      socket.on('close', resolve);
      socket.on('error', () => {});
      socket.on('connect', () => socket.write('PROXY TCP4'));
    });
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('in time'));
  });
});
