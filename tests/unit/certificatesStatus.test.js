'use strict';

// Échéances des certificats (page d'administration) : lecture X509, statuts, sélection selon la
// configuration. La date « now » est injectée pour placer le certificat de test à l'échéance voulue.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  WARN_DAYS,
  readCertificateInfo,
  getCertificatesStatus,
} = require('../../src/certificatesStatus');

const FIXTURES = path.resolve(__dirname, '../fixtures/wss-root-ca');
const LEAF = path.join(FIXTURES, 'ca-signed-leaf.crt');
const ROOT = path.join(FIXTURES, 'ca-root.crt');
const VALID_TO = new Date(new crypto.X509Certificate(fs.readFileSync(LEAF)).validTo);
const DAY = 24 * 60 * 60 * 1000;
const daysBefore = (n) => new Date(VALID_TO.getTime() - n * DAY);

let tmpDir;
beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cpadmin-certs-'));
});
afterAll(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

describe('readCertificateInfo', () => {
  it('lit sujet, émetteur et échéance ; ok au-delà du seuil', () => {
    const info = readCertificateInfo(LEAF, daysBefore(WARN_DAYS + 10));
    expect(info).toMatchObject({
      file: LEAF,
      subject: 'leaf.local',
      issuer: 'Test Public Root',
      validTo: VALID_TO.toISOString(),
      status: 'ok',
      daysLeft: WARN_DAYS + 10,
    });
  });

  it('expiring sous le seuil, expired une fois la date passée', () => {
    expect(readCertificateInfo(LEAF, daysBefore(5))).toMatchObject({
      status: 'expiring',
      daysLeft: 5,
    });
    expect(readCertificateInfo(LEAF, new Date(VALID_TO.getTime() + DAY)).status).toBe('expired');
  });

  it('chaîne (fullchain) : seul le premier certificat est lu', () => {
    const chain = path.join(tmpDir, 'fullchain.pem');
    fs.writeFileSync(chain, fs.readFileSync(LEAF, 'utf-8') + fs.readFileSync(ROOT, 'utf-8'));
    expect(readCertificateInfo(chain).subject).toBe('leaf.local');
  });

  it('fichier absent → missing, contenu non PEM ou corrompu → unreadable', () => {
    expect(readCertificateInfo(path.join(tmpDir, 'absent.pem')).status).toBe('missing');
    const garbage = path.join(tmpDir, 'garbage.pem');
    fs.writeFileSync(garbage, 'pas un certificat');
    expect(readCertificateInfo(garbage).status).toBe('unreadable');
    const broken = path.join(tmpDir, 'broken.pem');
    fs.writeFileSync(broken, '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n');
    expect(readCertificateInfo(broken).status).toBe('unreadable');
  });
});

describe('getCertificatesStatus', () => {
  const base = {
    configDir: FIXTURES,
    localCaCertPath: path.join(os.tmpdir(), 'cpadmin-absent-local-ca.crt'),
    chargepoints: [],
    clientCertPath: () => null,
  };

  it('HTTPS et WSS désactivés : aucun certificat serveur', () => {
    const st = getCertificatesStatus({
      ...base,
      config: { webui: { https: { enabled: false, certFile: 'ca-signed-leaf.crt' } }, ocpp: {} },
    });
    expect(st.warnDays).toBe(WARN_DAYS);
    expect(st.server).toEqual([]);
    expect(st.chargepoints).toEqual([]);
  });

  it('HTTPS + WSS activés : chemins résolus depuis le dossier de configuration', () => {
    const st = getCertificatesStatus({
      ...base,
      localCaCertPath: ROOT,
      config: {
        webui: { https: { enabled: true, certFile: 'ca-signed-leaf.crt' } },
        ocpp: {
          wss: {
            enabled: true,
            rsa: { certFile: 'rsa-selfsigned.crt' },
            ecdsa: { certFile: 'ecdsa-selfsigned.crt' },
            rootCaFile: 'ca-root.crt',
            caFile: 'absent-ca.crt',
          },
        },
      },
    });
    expect(st.server.map((c) => c.kind)).toEqual([
      'webuiHttps',
      'wssRsa',
      'wssEcdsa',
      'wssRootCa',
      'wssManualCa',
      'localCa',
    ]);
    expect(st.server[0].file).toBe(LEAF);
    expect(st.server.find((c) => c.kind === 'wssManualCa').status).toBe('missing');
  });

  it('bornes : archivées et sans certificat ignorées, triées par échéance', () => {
    const unreadable = path.join(tmpDir, 'unreadable.pem');
    fs.writeFileSync(unreadable, 'x');
    const paths = { CP1: LEAF, CP2: unreadable, CP3: LEAF, CP4: null };
    const st = getCertificatesStatus({
      ...base,
      config: { ocpp: {} },
      chargepoints: [
        { id: 1, identity: 'CP1', cpname: 'Borne 1' },
        { id: 2, identity: 'CP2', cpname: null },
        { id: 3, identity: 'CP3', cpname: 'Archivée', archived_at: '2026-01-01 00:00:00' },
        { id: 4, identity: 'CP4', cpname: 'Sans certificat' },
      ],
      clientCertPath: (identity) => paths[identity],
    });
    expect(st.chargepoints.map((c) => c.identity)).toEqual(['CP2', 'CP1']);
    expect(st.chargepoints[0]).toMatchObject({
      chargepointId: 2,
      status: 'unreadable',
      cpname: null,
    });
    expect(st.chargepoints[1]).toMatchObject({ chargepointId: 1, cpname: 'Borne 1', status: 'ok' });
  });
});
