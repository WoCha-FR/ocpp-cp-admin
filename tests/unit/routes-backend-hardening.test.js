'use strict';

const fs = require('fs');
const path = require('path');

describe('Backend hardening regressions', () => {
  const routesPath = path.join(__dirname, '../../src/routes.js');
  const dbPath = path.join(__dirname, '../../src/database.js');

  it('wires the shared rate limiters (behaviour tested in rateLimits.test.js)', () => {
    const src = fs.readFileSync(routesPath, 'utf8');
    expect(src).toMatch(/router\.use\(limiters\.api\)/);
    expect(src).toMatch(/const loginLimiter = limiters\.login;/);
    expect(src).toMatch(/router\.post\('\/auth\/login', loginLimiter,/);
    expect(src).toMatch(/const forgotPasswordLimiter = limiters\.forgotPassword;/);
    expect(src).not.toMatch(/keyGenerator:/);
  });

  it('remembers a refused pending charge point and lifts it when the identity is registered (SEC-03)', () => {
    const src = fs.readFileSync(routesPath, 'utf8');
    const del = src.slice(src.indexOf("router.delete(\n  '/chargepoints/pending/:identity'"));
    expect(del.slice(0, 600)).toMatch(/refuseUnknownChargepoint\(identity\)/);
    expect(src.match(/clearUnknownChargepoint\(/g)).toHaveLength(3);
    expect(src).not.toMatch(/pendingChargepoints\.delete\(/);
  });

  it('keeps an explicit null password in PUT /chargepoints/:id (matchedData drops it)', () => {
    const src = fs.readFileSync(routesPath, 'utf8');
    const putRoute = src.slice(src.indexOf("'/chargepoints/:id',\n  requireRole('admin'),\n  ...validateSchema(schema.IdParam, schema.ChargePoint)"));
    expect(putRoute).toMatch(/if \(req\.body\.password === null\) data\.password = null;/);
  });

  it('unsubscribes push endpoint only for current user', () => {
    const routes = fs.readFileSync(routesPath, 'utf8');
    const db = fs.readFileSync(dbPath, 'utf8');
    expect(routes).toMatch(/db\.deletePushSubscriptionByUser\(req\.user\.id,\s*endpoint\)/);
    expect(db).toMatch(/function deletePushSubscriptionByUser\(userId,\s*endpoint\)/);
    expect(db).toMatch(/DELETE FROM push_subscriptions WHERE user_id = \? AND endpoint = \?/);
  });

  it('restreint le rapport de remboursement aux sites gérés par le manager', () => {
    const src = fs.readFileSync(routesPath, 'utf8');
    const start = src.indexOf("'/transactions/reimbursement/csv'");
    expect(start).toBeGreaterThan(-1);
    const route = src.slice(start, src.indexOf('TRANSACTION DETAIL', start));
    expect(route).toMatch(/requireManager/);
    expect(route).toMatch(/getUserManagedSiteIds\(req\)/);
    expect(route).toMatch(/category: req\.query\.category \|\| 'pro'/);
    // La route doit être déclarée avant /transactions/:id
    expect(start).toBeLessThan(src.indexOf("'/transactions/:id'"));
  });

  it('transmet la catégorie du badge à la création et applique le filtre aux routes self-service', () => {
    const src = fs.readFileSync(routesPath, 'utf8');
    expect(src).toMatch(/data\.token_type,\s*null,\s*data\.category/);
    const userSection = src.slice(
      src.indexOf("'/user/transactions/stats'"),
      src.indexOf("'/user/stop-charge'")
    );
    // stats + liste + CSV
    expect(userSection.match(/filters\.category = req\.query\.category/g)).toHaveLength(3);
    expect(userSection).toMatch(/withTotal: true/);
  });
});


describe('Lot A — transactions : régressions routes', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../src/routes.js'), 'utf8');

  it("POST /init-config/chargepoint/:id/apply répond aussi pour une borne 1.6 (requête pendante)", () => {
    const start = src.indexOf("'/init-config/chargepoint/:id/apply'");
    expect(start).toBeGreaterThan(-1);
    const end = src.indexOf("router.post('/init-config/cascade-all'", start);
    const route = src.slice(start, end);
    // La branche 2.0.1 répond dans son bloc ; la branche 1.6 doit répondre après sa boucle
    const after16 = route.slice(route.indexOf('getEnabledInitialChargepointConfig()'));
    expect(after16).toMatch(/return res\.json\(\{ ok: true \}\)/);
  });

  it('les démarrages à distance transmettent evse_id (connectorId est numéroté par EVSE en 2.0.1)', () => {
    const calls = src.match(/remoteStartTransaction\(\s*cp\.identity,[^;]*;/g) || [];
    expect(calls).toHaveLength(2);
    for (const call of calls) expect(call).toMatch(/req\.body\.evse_id \?\? null/);
  });
});

describe('Lot B — conformité OCPP : régressions routes', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../src/routes.js'), 'utf8');
  const routeBlock = (startMarker, endMarker) => {
    const start = src.indexOf(startMarker);
    expect(start).toBeGreaterThan(-1);
    return src.slice(start, src.indexOf(endMarker, start));
  };

  it('PUT config 2.0.1 : la valeur n\'est enregistrée que si SetVariables est Accepted / RebootRequired', () => {
    const route = routeBlock("'/chargepoints/:id/config/:key',\n  requireRole('admin'),\n  ...validateSchema(schema.IdParam, schema.ChargepointConfigUpdate)", 'GLOBAL_ONLY_KEYS');
    expect(route).toMatch(/setVariableResult\?\.\[0\]\?\.attributeStatus/);
    expect(route).toMatch(/if \(attributeStatus === 'Accepted' \|\| attributeStatus === 'RebootRequired'\) \{\s*db\.upsertChargepointVariable/);
    // la réponse expose le statut (l'UI affiche une erreur si ≠ Accepted)
    expect(route).toMatch(/res\.json\(\{ result, status: attributeStatus \?\? 'Rejected' \}\)/);
  });

  it('création de profil : validation spec + construction partagée (chargingProfiles.js)', () => {
    const route = routeBlock("router.post(\n  '/chargepoints/:id/charging-profiles',", "router.post(\n  '/chargepoints/:id/charging-profiles/clear'");
    expect(route).toMatch(/normalizeProfileInput\(req\.body\)/);
    expect(route).toMatch(/res\.status\(400\)\.json\(\{ error: normalized\.error \}\)/);
    expect(route).toMatch(/buildSetChargingProfileParams\(version,/);
  });

  it('« tout renvoyer » réutilise la même construction (une seule logique 1.6 / 2.0.1)', () => {
    const route = routeBlock("'/chargepoints/:id/charging-profiles/push-all'", "'/chargepoints/:id/charging-profiles/composite-schedule'");
    // Logique partagée avec la séquence d'initialisation (chargingProfiles.pushChargingProfiles,
    // qui construit chaque SetChargingProfile avec buildSetChargingProfileParams)
    expect(route).toMatch(/pushChargingProfiles\(/);
    expect(route).not.toMatch(/csChargingProfiles/);
  });

  it('ClearChargingProfile « Unknown » : la ligne périmée est supprimée (suppression et effacement filtré)', () => {
    const del = routeBlock("'/chargepoints/:id/charging-profiles/:profileDbId',\n  requireManager", '// ── Reservations ──');
    expect(del).toMatch(/result\?\.status === 'Accepted' \|\| result\?\.status === 'Unknown'/);
    const clear = routeBlock("'/chargepoints/:id/charging-profiles/clear'", "'/chargepoints/:id/charging-profiles/push-all'");
    expect(clear).toMatch(/result\?\.status === 'Accepted' \|\| result\?\.status === 'Unknown'/);
    expect(clear).toMatch(/mapPurpose\('1\.6', profile_purpose\)/);
    expect(clear).toMatch(/mapPurpose\('2\.0\.1', profile_purpose\)/);
  });

  it('ReserveNow 2.0.1 : type de jeton réel du badge (pas ISO14443 figé)', () => {
    const route = routeBlock("'/chargepoints/:id/reservations',\n  requireManager,\n  ...validateSchema(schema.IdParam, schema.CreateReservation)", "'/reservations/:reservationId',\n  requireManager");
    expect(route).toMatch(/db\.getIdTagByTag\(id_tag, cp\.site_id\)\?\.token_type \|\| 'ISO14443'/);
    expect(route).toMatch(/idToken: \{ idToken: id_tag, type: tokenType \}/);
  });
});

describe('Lot C — sécurité : régressions routes', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../src/routes.js'), 'utf8');
  const routeBlock = (startMarker, endMarker) => {
    const start = src.indexOf(startMarker);
    expect(start).toBeGreaterThan(-1);
    return src.slice(start, src.indexOf(endMarker, start));
  };

  it('POST /chargepoints/:id/command : la politique est appliquée AVANT tout envoi à la borne', () => {
    const route = routeBlock("'/chargepoints/:id/command'", '// ── Charging Profiles ──');
    const policyAt = route.indexOf('checkCommandAllowed(req.user.role, method, params, getConfig())');
    expect(policyAt).toBeGreaterThan(-1);
    expect(route).toMatch(/return res\.status\(403\)\.json\(\{ error: policy\.error \}\)/);
    expect(policyAt).toBeLessThan(route.indexOf('await callClient('));
    // la route reste réservée aux managers (et admins) : jamais ouverte à un simple utilisateur
    expect(route).toMatch(/requireManager/);
  });

  it('régénération du certificat : l\'ancienne session (certificat révoqué) est coupée sans clore les sessions de charge', () => {
    const route = routeBlock("'/chargepoints/:id/client-cert',\n  requireRole('admin')", "'/chargepoints/:id/client-cert/download'");
    expect(route).toMatch(/const \{ revokedPrevious \} = await certAuthority\.generateClientCertificate/);
    expect(route).toMatch(/if \(revokedPrevious\) disconnectChargepoint\(cp\.identity, 'cert_revoked'\)/);
  });

  it('suppression d\'une borne : certificat révoqué et clé privée effacée', () => {
    const route = routeBlock("router.delete(\n  '/chargepoints/:id',", '// ── Commandes OCPP vers la borne ──');
    expect(route).toMatch(/revokeChargepointCert\(cp\.identity, 'chargepoint_deleted'\)/);
    // une erreur de nettoyage ne doit pas faire échouer la suppression
    const helper = routeBlock('function revokeChargepointCert(', 'function generateChargepointCert(');
    expect(helper).toMatch(/certAuthority\.removeClientCertificate\(identity, reason\)/);
    expect(helper).toMatch(/catch \(e\)/);
  });

  it('téléchargement du certificat client (clé privée) : jamais mis en cache', () => {
    const route = routeBlock("'/chargepoints/:id/client-cert/download'", "router.put(\n  '/chargepoints/:id',");
    expect(route).toMatch(/res\.setHeader\('Cache-Control', 'no-store'\)/);
  });

  it('sauvegarde : fichiers temporaires dans un dossier privé (mkdtemp), nettoyé en fin de requête', () => {
    const route = routeBlock("'/admin/db/backup'", '// ── Nettoyage des données ──');
    expect(route).toMatch(/fs\.mkdtempSync\(path\.join\(os\.tmpdir\(\), 'cpadmin-backup-'\)\)/);
    expect(route).toMatch(/fs\.rm\(tmpDir, \{ recursive: true, force: true \}/);
    // plus de fichiers directement dans /tmp (lisibles de tous les utilisateurs locaux)
    expect(route).not.toMatch(/path\.join\(os\.tmpdir\(\), `cpadmin-backup-/);
  });

  it('init-config 2.0.1 (cascade-all et apply) : une variable verrouillée (override) n\'est pas écrasée', () => {
    const cascade = routeBlock("router.post('/init-config/variables/cascade-all'", "router.post(\n  '/init-config/chargepoint/:id/apply'");
    expect(cascade).toMatch(/db\.getChargepointVariableByKey\(/);
    expect(cascade).toMatch(/existing\?\.is_override/);
    expect(cascade).toMatch(/reason: 'override'/);
    // CONF-21 : variable déjà à la bonne valeur sur la borne → ni envoi ni « appliquée » (comme en 1.6)
    expect(cascade).toMatch(/if \(existing\?\.value === v\.value\) continue;/);
    const apply = routeBlock("'/init-config/chargepoint/:id/apply'", "router.post('/init-config/cascade-all'");
    expect(apply).toMatch(/getChargepointVariableByKey\(\s*cp\.id,\s*v\.component,\s*v\.variable/);
    expect(apply).toMatch(/\?\.is_override/);
  });

  it('CONF-24 — GetLog 2.0.1 : requestId entier fourni par le serveur s\'il manque ou n\'est pas entier', () => {
    const route = routeBlock("'/chargepoints/:id/command'", '// ── Configuration de la borne ──');
    expect(route).toMatch(/method === 'GetLog' &&\s*!Number\.isInteger\(params\.requestId\)/);
    expect(route).toMatch(/requestId: Math\.floor\(Math\.random\(\) \* 2147483647\)/);
  });

  it('CONF-24 — aucun attribut data-on* ne calcule une valeur (littéraux seulement)', () => {
    const html = fs.readFileSync(path.join(__dirname, '../../public/index.html'), 'utf8');
    const attrs = html.match(/data-on\w+="[^"]*"/g) || [];
    expect(attrs.filter((a) => /Math\.|Date\.now|new Date/.test(a))).toEqual([]);
  });

  it('M8 — cascade des clés 1.6 : les bornes 2.0.1 sont exclues', () => {
    const start = src.indexOf("router.post('/init-config/cascade-all'");
    expect(start).toBeGreaterThan(-1);
    const cascade = src.slice(start, start + 600);
    expect(cascade).toMatch(/getAllChargepoints\(\)\s*\.filter\(\(cp\) => cp\.ocpp_version !== '2\.0\.1'\)/);
  });

  it('M6 — variables initiales 2.0.1 : SetVariables construit avec buildSetVariableData (instance)', () => {
    const cascade = routeBlock(
      "router.post('/init-config/variables/cascade-all'",
      "'/init-config/chargepoint/:id/apply'"
    );
    expect(cascade).toMatch(/setVariableData: \[buildSetVariableData\(v\)\]/);
    const apply = routeBlock("'/init-config/chargepoint/:id/apply'", "router.post('/init-config/cascade-all'");
    expect(apply).toMatch(/setVariableData: \[buildSetVariableData\(v\)\]/);
  });
});
