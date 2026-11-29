const crypto = require('crypto');
const http = require('http');
const https = require('https');
const net = require('net');
const fs = require('fs');
const express = require('express');
const { marked } = require('marked');
const session = require('express-session');
const SqliteStore = require('better-sqlite3-session-store')(session);
const helmet = require('helmet');
const path = require('path');
const { WebSocketServer } = require('ws');
const { i18next, SUPPORTED_LANGUAGES } = require('./i18n');

const logger = require('./logger').scope('CPADM');
const { getConfig, getConfigDir } = require('./config');
const db = require('./database');
const passport = require('./auth');
const { attachProxyProtocol } = require('./proxyProtocol');
const {
  createOCPPServerBase,
  setBroadcast,
  setUiSessionCloser,
  createTlsClientErrorHandler,
  startHeartbeatWatchdog,
  stopHeartbeatWatchdog,
  startReservationCleanupWatchdog,
  stopReservationCleanupWatchdog,
  getConnectedClients,
  pendingChargepoints,
} = require('./ocpp-common');

const certAuthority = require('./certAuthority');
const { startRetentionScheduler, stopRetentionScheduler } = require('./retention');
const { buildServerChain } = require('./wssRootCa');
const { checkSessionSecret } = require('./sessionSecretCheck');
const routes = require('./routes');
const notifications = require('./notifications');
const { getMetricsText } = require('./metrics');

const logWEBUI = logger.scope('WEBUI');
const logOCPP = logger.scope('OCPP');

const config = getConfig();
logger.setLevel(config.loglevel || 'error');
const HTTP_HOST = config.webui.httpHost || 'localhost';
const HTTP_PORT = config.webui.httpPort || 3000;
const HTTPS_PORT = config.webui.https?.httpsPort || 3001;
const OCPP_HOST = config.ocpp.host || '0.0.0.0';
const OCPP_WS_PORT = config.ocpp.wsPort || 9000;
const OCPP_WSS_PORT = config.ocpp.wss?.wssPort || 9001;
const uiSslEnabled = config.webui.https && config.webui.https.enabled;
const wsSslEnabled = config.ocpp.wss && config.ocpp.wss.enabled;
const ocppStrictClientCert = config.ocpp.wss?.strictClientCert === true;
// Charger les handlers — déclenche registerHandlersFn + registerCallClientImpl
if (config.ocpp.v16?.enabled !== false) require('./ocpp-server-16');
if (config.ocpp.v201?.enabled) require('./ocpp-server-201');

// ── Initialiser la DB ──
const sqliteDb = db.getDb();

// ── RAZ au démarrage : états de connexion et statuts remis à zéro ──
// Les transactions actives sont conservées : un redémarrage du serveur n'arrête pas les charges
// (la borne continue hors ligne et renvoie son arrêt réel à la reconnexion ; la réconciliation
// se fait sur StatusNotification / GetTransactionStatus).
{
  const r = db.resetStateOnStartup();
  if (r.chargepoints > 0 || r.connectors > 0) {
    logger.info(
      `Startup cleanup: ${r.chargepoints} chargepoint(s) reset, ${r.connectors} connector(s) reset`
    );
  } else {
    logger.debug('Startup cleanup: nothing to reset');
  }
  if (r.transactions > 0) {
    logger.info(
      `Startup: ${r.transactions} transaction(s) left active, waiting for the chargepoint to reconnect`
    );
  }
}

// ── Initialiser le système de notifications ──
notifications.init();

// ── Express App ──
const app = express();
if (config.webui.trustProxy) {
  app.set('trust proxy', config.webui.trustProxy);
}
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: true, limit: '100kb' }));
app.use((req, res, next) => {
  res.locals.cspNonce = crypto.randomBytes(16).toString('base64');
  next();
});
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        // Inline event handlers migrated to delegated data handlers.
        scriptSrc: ["'self'", (req, res) => `'nonce-${res.locals.cspNonce}'`],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        // 'self' couvre déjà les WebSockets vers la même origine (ws:// et wss://)
        connectSrc: ["'self'"],
        fontSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
      },
    },
  })
);
const sessionMiddleware = session({
  store: new SqliteStore({
    client: sqliteDb,
    expired: {
      clear: true,
      intervalMs: 15 * 60 * 1000, // nettoyage toutes les 15 min
    },
  }),
  secret: config.webui.sessionSecret || crypto.randomBytes(32).toString('hex'),
  resave: false,
  saveUninitialized: false,
  cookie: {
    maxAge: 24 * 60 * 60 * 1000, // 24h
    httpOnly: true,
    secure: uiSslEnabled, // cookie sécurisé si HTTPS activé
    sameSite: 'lax',
  },
});
app.use(sessionMiddleware);

// ── Passport ──
app.use(passport.initialize());
app.use(passport.session());

// ── Middleware CSRF (double-submit cookie) ──
// Le serveur place un token XSRF-TOKEN lisible par JS.
// Le frontend doit le renvoyer dans le header X-XSRF-Token sur chaque mutation.
const CSRF_COOKIE = 'XSRF-TOKEN';
const CSRF_HEADER = 'x-xsrf-token';
const CSRF_SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function readCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return null;
}

app.use((req, res, next) => {
  let token = readCookie(req, CSRF_COOKIE);
  if (!token) {
    token = crypto.randomBytes(32).toString('hex');
    res.cookie(CSRF_COOKIE, token, {
      httpOnly: false, // doit être lisible par le JS frontend
      secure: uiSslEnabled,
      sameSite: 'lax',
      path: '/',
    });
  }
  if (!CSRF_SAFE_METHODS.has(req.method)) {
    const headerToken = req.headers[CSRF_HEADER];
    if (!headerToken || headerToken !== token) {
      return res.status(403).json({ error: 'csrf_invalid' });
    }
  }
  next();
});

// Redirect HTTP to HTTPS si SSL activé
if (uiSslEnabled) {
  app.use((req, res, next) => {
    if (!req.secure && req.path !== '/healthz' && req.path !== '/metrics') {
      return res.redirect(`https://${req.hostname}:${HTTPS_PORT}${req.url}`);
    }
    next();
  });
}

// API routes
app.use('/api', routes);

// 404 pour les routes /api/* non trouvées (retourne JSON au lieu de la SPA)
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'not_found' });
});

// Liveness endpoint for container orchestrators and Docker health checks.
app.get('/healthz', (req, res) => {
  res.status(200).json({ status: 'ok' });
});

// Prometheus metrics endpoint.
// Protected by bearer token if config.metrics.bearerToken is set.
app.get('/metrics', (req, res) => {
  const metricsToken = config.metrics?.bearerToken;
  if (metricsToken) {
    const auth = req.headers.authorization || '';
    const expected = Buffer.from(`Bearer ${metricsToken}`);
    const actual = Buffer.from(auth);
    const match = actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
    if (!match) {
      return res.status(401).set('WWW-Authenticate', 'Bearer realm="metrics"').end();
    }
  }
  res.set('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
  res.send(getMetricsText({ getConnectedClients, pendingChargepoints }, uiClients));
});

// Lire index.html une seule fois au démarrage
const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf-8');

// Préparer le JSON des traductions (une seule fois, mis en cache)
const i18nResources = {};
for (const lng of SUPPORTED_LANGUAGES) {
  i18nResources[lng] = { translation: i18next.getResourceBundle(lng, 'translation') };
}
const defaultLang = config.language || 'fr';
const languageLabels = {};
for (const lng of SUPPORTED_LANGUAGES) {
  const label = i18next.t('language_label', { lng });
  languageLabels[lng] = label && label !== 'language_label' ? label : `🌐 ${lng.toUpperCase()}`;
}
const i18nScript = `<script nonce="__CSP_NONCE__">window.__I18N__=${JSON.stringify(i18nResources)};window.__SUPPORTED_LANGUAGES__=${JSON.stringify(SUPPORTED_LANGUAGES)};window.__DEFAULT_LANG__=${JSON.stringify(defaultLang)};window.__LANGUAGE_LABELS__=${JSON.stringify(languageLabels)};</script>`;

// Apply CSP nonce placeholder to all script tags in the base HTML template.
const indexHtmlWithNoncePlaceholder = indexHtml.replace(
  /<script\b/g,
  '<script nonce="__CSP_NONCE__"'
);

// Préparer le HTML final avec les traductions injectées (une seule fois, mis en cache)
// Inject near <head> so it is independent from script tag formatting (nonce/SRI/order).
const finalHtmlTemplate = indexHtmlWithNoncePlaceholder.replace(
  '<head>',
  `<head>\n  ${i18nScript}`
);

// ── Pages légales (publiques, sans authentification) ──

function detectLegalLang(req) {
  const query = req.query?.lang;
  if (query && typeof query === 'string') return query.slice(0, 5);
  const accepted = req.acceptsLanguages();
  if (Array.isArray(accepted)) {
    for (const l of accepted) {
      const short = l.split('-')[0];
      if (short && short.length === 2) return short;
    }
  }
  return config.language || 'fr';
}

function resolveLegalFile(type, lang) {
  const defaultLang = config.language || 'fr';
  const configDir = getConfigDir();
  const candidates = [
    path.join(configDir, 'legal', `${type}.${lang}.md`),
    path.join(__dirname, '..', 'public', 'legal', `${type}.${lang}.md`),
    path.join(configDir, 'legal', `${type}.${defaultLang}.md`),
    path.join(__dirname, '..', 'public', 'legal', `${type}.${defaultLang}.md`),
  ];
  return candidates.find((f) => fs.existsSync(f));
}

function wrapLegalHtml(content, lang, appName) {
  const backlink = i18next.t('legal.back', { lng: lang });
  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${appName}</title>
  <link rel="stylesheet" href="/css/app.css">
  <style>
    body { background: var(--bg-body); color: var(--text-primary); }
    .legal-page { max-width: 800px; margin: 40px auto; padding: 0 24px 80px; }
    .legal-back { display: inline-block; margin-bottom: 28px; color: var(--primary); text-decoration: none; font-size: 14px; }
    .legal-back:hover { text-decoration: underline; }
    .legal-page h1 { font-size: 1.6rem; margin-bottom: 4px; }
    .legal-page h2 { font-size: 1.1rem; margin-top: 2em; border-bottom: 1px solid var(--border); padding-bottom: 4px; }
    .legal-page h3 { font-size: 1rem; margin-top: 1.4em; }
    .legal-page p, .legal-page li { line-height: 1.7; color: var(--text-primary); }
    .legal-page ul { padding-left: 1.4em; }
    .legal-page blockquote { border-left: 3px solid var(--border); margin: 0 0 1em; padding: 8px 16px; color: var(--text-secondary); background: var(--bg-surface); border-radius: 0 var(--radius) var(--radius) 0; }
    .legal-page a { color: var(--primary); }
    .legal-app { font-size: 1.8rem; font-weight: 600; color: var(--text-secondary); margin-bottom: 32px; }
  </style>
</head>
<body>
  <div class="legal-page">
    <a href="/about" class="legal-back">&#8592; ${backlink}</a>
    <p class="legal-app">${appName}</p>
    ${content}
  </div>
</body>
</html>`;
}

function wrapAboutHtml(lang, appName) {
  const t = (key) => i18next.t(key, { lng: lang });
  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${appName} – ${t('legal.about')}</title>
  <link rel="stylesheet" href="/css/app.css">
  <style>
    body { background: var(--bg-body); color: var(--text-primary); }
    .about-page { max-width: 680px; margin: 60px auto; padding: 0 24px 80px; text-align: center; }
    .about-logo { max-width: 160px; margin: 0 auto 24px; display: block; }
    .about-title { font-size: 1.8rem; font-weight: 700; margin-bottom: 8px; }
    .about-subtitle { font-size: 1.1rem; color: var(--text-secondary); margin-bottom: 24px; }
    .about-desc { font-size: 0.95rem; line-height: 1.7; color: var(--text-primary); margin-bottom: 32px; text-align: left; }
    .about-features { text-align: left; margin-bottom: 32px; }
    .about-features h2 { font-size: 1rem; font-weight: 600; margin-bottom: 12px; }
    .about-features ul { padding-left: 1.4em; }
    .about-features li { line-height: 2; }
    .about-access { background: var(--bg-surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 14px 18px; margin-bottom: 20px; font-size: 0.9rem; color: var(--text-secondary); text-align: left; }
    .about-access strong { display: block; margin-bottom: 4px; color: var(--text-primary); }
    .about-signin { display: inline-block; margin-top: 12px; padding: 10px 28px; background: var(--primary); color: #fff; border-radius: var(--radius); text-decoration: none; font-weight: 600; font-size: 1rem; }
    .about-signin:hover { opacity: 0.88; }
    .about-footer { margin-top: 40px; padding-top: 16px; border-top: 1px solid var(--border); font-size: 0.85rem; color: var(--text-secondary); }
    .about-footer a { color: var(--text-secondary); text-decoration: none; }
    .about-footer a:hover { text-decoration: underline; }
  </style>
</head>
<body>
  <div class="about-page">
    <img src="/logo-400.png" alt="${appName}" class="about-logo">
    <h1 class="about-title">${t('about.title')}</h1>
    <p class="about-subtitle">${t('about.subtitle')}</p>
    <p class="about-desc">${t('about.description')}</p>
    <div class="about-features">
      <h2>${t('about.featuresTitle')}</h2>
      <ul>
        <li>${t('about.feature1')}</li>
        <li>${t('about.feature2')}</li>
        <li>${t('about.feature3')}</li>
        <li>${t('about.feature4')}</li>
        <li>${t('about.feature5')}</li>
      </ul>
    </div>
    <div class="about-access">
      <strong>${t('about.accessTitle')}</strong>
      ${t('about.accessNotice')}
    </div>
    <div class="about-access">
      <strong>${t('about.googleDataTitle')}</strong>
      ${t('about.googleDataNotice')}
    </div>
    <a href="/" class="about-signin">${t('about.signin')}</a>
    <div class="about-footer">
      <a href="/privacy" rel="noopener noreferrer">${t('legal.privacy')}</a>
      <span aria-hidden="true"> · </span>
      <a href="/terms" rel="noopener noreferrer">${t('legal.terms')}</a>
    </div>
  </div>
</body>
</html>`;
}

app.get('/about', (req, res) => {
  const lang = detectLegalLang(req);
  res.type('html').send(wrapAboutHtml(lang, config.cpoName || 'CP Admin'));
});

app.get('/privacy', (req, res) => {
  const lang = detectLegalLang(req);
  const mdPath = resolveLegalFile('privacy', lang);
  if (!mdPath) return res.status(404).send('Not found');
  const html = marked.parse(fs.readFileSync(mdPath, 'utf8'));
  res.type('html').send(wrapLegalHtml(html, lang, config.cpoName || 'CP Admin'));
});

app.get('/terms', (req, res) => {
  const lang = detectLegalLang(req);
  const mdPath = resolveLegalFile('terms', lang);
  if (!mdPath) return res.status(404).send('Not found');
  const html = marked.parse(fs.readFileSync(mdPath, 'utf8'));
  res.type('html').send(wrapLegalHtml(html, lang, config.cpoName || 'CP Admin'));
});

// Servir flatpickr, chartjs & i18next depuis node_modules
app.use(
  '/vendor/flatpickr',
  express.static(path.join(__dirname, '..', 'node_modules', 'flatpickr', 'dist'), { index: false })
);
app.use(
  '/vendor/chartjs',
  express.static(path.join(__dirname, '..', 'node_modules', 'chart.js', 'dist'), { index: false })
);
app.use(
  '/vendor/i18next',
  express.static(path.join(__dirname, '..', 'node_modules', 'i18next', 'dist', 'umd'), {
    index: false,
  })
);
// Servir l'UI statique (index: false pour que le catch-all serve le HTML avec i18n)
app.use(express.static(path.join(__dirname, '..', 'public'), { index: false }));
app.get('/{*splat}', (req, res) => {
  res.type('html').send(finalHtmlTemplate.replaceAll('__CSP_NONCE__', res.locals.cspNonce));
});

// ── Middleware d'erreur centralisé ──
// Doit être déclaré après toutes les routes pour capturer next(err)
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  logWEBUI.error('Unhandled route error:', err);
  const status = err.status || err.statusCode || 500;
  const message = status < 500 ? err.message : 'internal_error';
  res.status(status).json({ error: message });
});

// ── Helper : charger une paire cert/clé SSL ──
function loadCertKeyPair(label, certFile, keyFile, log) {
  if (!certFile || !keyFile) {
    log.error(`${label}: cert/key configuration missing from config.json`);
    process.exit(1);
  }
  const certPath = path.resolve(getConfigDir(), certFile);
  const keyPath = path.resolve(getConfigDir(), keyFile);
  if (!fs.existsSync(certPath)) {
    log.error(`${label}: Certificate not found: ${certPath}`);
    process.exit(1);
  }
  if (!fs.existsSync(keyPath)) {
    log.error(`${label}: Private key not found: ${keyPath}`);
    process.exit(1);
  }
  log.debug(`${label}: Certificate loaded: ${certPath}`);
  return { cert: fs.readFileSync(certPath), key: fs.readFileSync(keyPath) };
}

// ── Chemins des certificats surveillés ──
const watchedCertPaths = new Set();
let certReloadTimer = null;

// ── Construire les options TLS pour UI HTTPS ──
function buildUiSslOptions() {
  return loadCertKeyPair(
    'HTTPS',
    config.webui.https.certFile,
    config.webui.https.keyFile,
    logWEBUI
  );
}

// ── Construire les options TLS pour OCPP WSS (RSA & ECDSA) ──
function buildWsSslOptions() {
  const pairs = [
    { name: 'RSA', conf: config.ocpp.wss.rsa },
    { name: 'ECDSA', conf: config.ocpp.wss.ecdsa },
  ];
  const loaded = pairs.map(({ name, conf }) =>
    loadCertKeyPair(`WSS ${name}`, conf?.certFile, conf?.keyFile, logOCPP)
  );
  const options = {
    cert: loaded.map((p) => p.cert),
    key: loaded.map((p) => p.key),
    requestCert: true, // Demander un certificat client (Security Profile 3)
    rejectUnauthorized: ocppStrictClientCert, // true = profile 3 strict, false = mode mixte profile 2/3
  };
  if (config.ocpp.wss.caFile) {
    const caPath = path.resolve(getConfigDir(), config.ocpp.wss.caFile);
    if (fs.existsSync(caPath)) {
      options.ca = fs.readFileSync(caPath);
    } else {
      logOCPP.warn(`WSS: CA file not found (ignored): ${caPath}`);
    }
  }
  if (config.ocpp.wss.rootCaFile) {
    const rootCaPath = path.resolve(getConfigDir(), config.ocpp.wss.rootCaFile);
    if (fs.existsSync(rootCaPath)) {
      // Racine ajoutée à chaque chaîne seulement si elle n'y figure pas déjà et si elle ne
      // correspond pas au certificat auto-signé de l'autre paire (RSA / ECDSA)
      const certs = options.cert;
      options.cert = certs.map((c, i) =>
        buildServerChain(
          c,
          certs.filter((_, j) => j !== i)
        )
      );
    } else {
      logOCPP.warn(`WSS: root CA file not found (ignored): ${rootCaPath}`);
    }
  }
  return options;
}

// ── Rechargement à chaud des certificats TLS (sans redémarrage) ──
function reloadCerts() {
  for (const p of watchedCertPaths) {
    if (!fs.existsSync(p)) {
      logger.error(`Certificate file missing during reload: ${p} — reload skipped`);
      return;
    }
  }
  try {
    if (uiSslEnabled && httpsServer) {
      httpsServer.setSecureContext(buildUiSslOptions());
      logWEBUI.info('UI HTTPS: TLS certificates hot-reloaded');
    }
    if (wsSslEnabled && ocppHttpsServer) {
      ocppHttpsServer.setSecureContext(buildWsSslOptions());
      logOCPP.info('OCPP WSS: TLS certificates hot-reloaded');
    }
  } catch (err) {
    if (err.code === 'EACCES') {
      logger.error(
        `Failed to hot-reload TLS certificates: permission denied on "${err.path}". ` +
          `The app user cannot read the file. Fix with: chmod o+r "${err.path}" ` +
          `or add a post-renewal hook to your certificate manager to fix permissions. ` +
          `Server keeps running with existing certificates.`
      );
    } else {
      logger.error(
        'Failed to hot-reload TLS certificates (server keeps running with existing certificates):',
        err
      );
    }
  }
}

// ── Surveillance des fichiers certificats ──
function watchCertFiles() {
  if (watchedCertPaths.size === 0) return;
  for (const certPath of watchedCertPaths) {
    fs.watchFile(certPath, { interval: 60_000, persistent: false }, (curr, prev) => {
      if (curr.mtimeMs !== prev.mtimeMs) {
        if (certReloadTimer) clearTimeout(certReloadTimer);
        certReloadTimer = setTimeout(() => {
          logger.info(`Certificate changed: ${path.basename(certPath)} — reloading TLS context`);
          reloadCerts();
        }, 500);
      }
    });
  }
  logger.debug(`Watching ${watchedCertPaths.size} certificate file(s) for TLS hot-reload`);
}

// ── Charger les certificats SSL pour UI HTTPS ──
let uiSslOptions = null;
if (uiSslEnabled) {
  uiSslOptions = buildUiSslOptions();
  watchedCertPaths.add(path.resolve(getConfigDir(), config.webui.https.certFile));
  watchedCertPaths.add(path.resolve(getConfigDir(), config.webui.https.keyFile));
}

// ── Charger les certificats SSL (RSA & ECDSA) pour OCPP WSS ──
let wsSslOptions = null;

if (wsSslEnabled) {
  wsSslOptions = buildWsSslOptions();
  for (const conf of [config.ocpp.wss.rsa, config.ocpp.wss.ecdsa]) {
    if (conf?.certFile) watchedCertPaths.add(path.resolve(getConfigDir(), conf.certFile));
    if (conf?.keyFile) watchedCertPaths.add(path.resolve(getConfigDir(), conf.keyFile));
  }
  if (config.ocpp.wss.caFile) {
    const caPath = path.resolve(getConfigDir(), config.ocpp.wss.caFile);
    if (fs.existsSync(caPath)) watchedCertPaths.add(caPath);
  }
  if (config.ocpp.wss.rootCaFile) {
    const rootCaPath = path.resolve(getConfigDir(), config.ocpp.wss.rootCaFile);
    if (fs.existsSync(rootCaPath)) watchedCertPaths.add(rootCaPath);
  }
  logOCPP.debug(`WSS: RSA & ECDSA certificates loaded (strictClientCert=${ocppStrictClientCert})`);
  const clientCaWarning = certAuthority.getClientCaConfigWarning();
  if (clientCaWarning) logOCPP.warn(`WSS: ${clientCaWarning}`);
  if (ocppStrictClientCert) {
    logOCPP.info(
      'WSS strict client certificate validation enabled (OCPP Security Profile 3 strict)'
    );
  } else if (config.ocpp.wss.caFile) {
    logOCPP.info(
      'WSS mixed mode enabled: Profile 2 (Basic Auth) and Profile 3 (client cert) accepted'
    );
  } else {
    logOCPP.info(
      'WSS mixed mode enabled: Profile 2 (Basic Auth) accepted; Profile 3 (client cert) ' +
        'only verifiable with public CAs because ocpp.wss.caFile is empty'
    );
  }
}

// ── HTTP Server pour l'UI + WebSocket temps réel ──
const httpServer = http.createServer(app);
const httpsServer = uiSslEnabled ? https.createServer(uiSslOptions, app) : null;

// WebSocket pour le temps réel côté UI
const uiClients = new Set();

function attachUIWebSocket(server, label) {
  const wss = new WebSocketServer({ server, path: '/ws' });
  wss.on('connection', (ws, req) => {
    sessionMiddleware(req, {}, () => {
      const userId = req.session?.passport?.user;
      if (!userId) {
        ws.close(4401, 'Unauthorized');
        return;
      }
      const dbUser = db.getUserById(userId);
      if (!dbUser || dbUser.disabled_at) {
        ws.close(4401, 'Unauthorized');
        return;
      }
      const dbSites = db.getUserSites(userId);
      ws.userId = userId;
      ws.userRole = dbUser?.role ?? 'user';
      ws.userSiteIds = (dbSites || []).map((s) => s.site_id);
      uiClients.add(ws);
      logWEBUI.debug(`UI WS Client connected${label} (${uiClients.size} total)`);
      ws.on('close', () => {
        uiClients.delete(ws);
        logWEBUI.debug(`UI WS Client disconnected${label} (${uiClients.size} total)`);
      });
    });
  });
}

attachUIWebSocket(httpServer, '');
if (httpsServer) attachUIWebSocket(httpsServer, ' (secure)');

function broadcastToUI(message, siteId = null) {
  for (const client of uiClients) {
    if (client.readyState !== 1) continue;
    if (siteId === null || client.userRole === 'admin' || client.userSiteIds?.includes(siteId)) {
      client.send(message);
    }
  }
}

// Connecter le broadcast OCPP → UI
setBroadcast(broadcastToUI);
// Compte désactivé ou supprimé : ses écrans ouverts cessent de recevoir les mises à jour
setUiSessionCloser((userId) => {
  for (const client of uiClients) {
    if (client.userId === userId) client.close(4401, 'Unauthorized');
  }
});

// ── Serveur OCPP sur port unique ──
const ocppProtocols = [];
if (config.ocpp.v201?.enabled) ocppProtocols.push('ocpp2.0.1');
if (config.ocpp.v16?.enabled !== false) ocppProtocols.push('ocpp1.6');
if (ocppProtocols.length === 0) {
  logOCPP.warn(
    'No OCPP version enabled (v16 and v201 both disabled) — OCPP server will reject all connections'
  );
}
const ocppServer = createOCPPServerBase({ protocols: ocppProtocols });
let ocppWssServer = null;
let ocppHttpsServer = null;
// ocpp.wss.proxyProtocol : le reverse proxy (Traefik en TCP passthrough) annonce l'adresse réelle
// de la borne par un en-tête PROXY protocol, lu avant le TLS (voir proxyProtocol.js)
let ocppProxyServer = null;

async function start() {
  // Démarrer le serveur OCPP WS (toujours actif)
  await ocppServer.listen(OCPP_WS_PORT, OCPP_HOST);
  logOCPP.info(
    `OCPP WS server listening on ws://${OCPP_HOST}:${OCPP_WS_PORT} [${ocppProtocols.join(', ') || 'none'}]`
  );
  // Démarrer le serveur OCPP WSS en parallèle si SSL activé
  if (wsSslEnabled) {
    ocppWssServer = createOCPPServerBase({ protocols: ocppProtocols, isWSS: true });
    ocppHttpsServer = https.createServer(wsSslOptions);
    ocppHttpsServer.on('upgrade', ocppWssServer.handleUpgrade);
    ocppHttpsServer.on('tlsClientError', createTlsClientErrorHandler(logOCPP));
    await new Promise((resolve, reject) => {
      const listener =
        config.ocpp.wss.proxyProtocol === true ? net.createServer() : ocppHttpsServer;
      if (listener !== ocppHttpsServer) {
        ocppProxyServer = listener;
        attachProxyProtocol(ocppProxyServer, ocppHttpsServer, { log: logOCPP });
      }
      listener.once('error', reject);
      listener.listen(OCPP_WSS_PORT, OCPP_HOST, () => {
        logOCPP.info(
          `OCPP WSS server listening on wss://${OCPP_HOST}:${OCPP_WSS_PORT} [${ocppProtocols.join(', ') || 'none'}]` +
            (ocppProxyServer ? ' (PROXY protocol required)' : '')
        );
        resolve();
      });
    });
  }
  // Démarrer le serveur HTTP (UI + API)
  httpServer.listen(HTTP_PORT, HTTP_HOST, () => {
    logWEBUI.info(`Web interface available at http://${HTTP_HOST}:${HTTP_PORT}`);
    logWEBUI.info(`WebSocket UI available at ws://${HTTP_HOST}:${HTTP_PORT}/ws`);
  });
  if (uiSslEnabled) {
    httpsServer.listen(HTTPS_PORT, HTTP_HOST, () => {
      logWEBUI.info(`Web interface available at https://${HTTP_HOST}:${HTTPS_PORT}`);
    });
  }
  // Démarrer la surveillance des certificats TLS
  watchCertFiles();
  // Démarrer le watchdog de heartbeat
  startHeartbeatWatchdog();
  logOCPP.info('Heartbeat watchdog started');
  // Démarrer le scheduler de nettoyage des réservations expirées non libérées
  startReservationCleanupWatchdog();
  logOCPP.info('Reservation cleanup watchdog started');
  // Rétention automatique (passage quotidien ; inactive tant que l'admin ne l'a pas activée sur
  // une instance mise à jour)
  startRetentionScheduler();
  // Secret de session absent, d'exemple (« change-me… ») ou trop court : avertissement dans les
  // logs et dans la notification de démarrage envoyée aux admins (l'application démarre quand même)
  const sessionSecretIssue = checkSessionSecret(config.webui.sessionSecret);
  if (sessionSecretIssue) logWEBUI.warn(sessionSecretIssue.message);
  // Emission d'une notification de démarrage
  notifications.emit('server_started', {
    sessionSecretIssue: sessionSecretIssue ? sessionSecretIssue.code : null,
  });
}

function flushAndExit(code) {
  logger.on('finish', () => process.exit(code));
  logger.end();
}

start().catch((err) => {
  logger.error('Start-up error:', err);
  flushAndExit(1);
});

// ── Graceful Shutdown ──
let isShuttingDown = false;

async function gracefulShutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  logger.debug(`Signal received: ${signal}. Stop in progress...`);

  const TIMEOUT = 10_000;
  const forceExit = setTimeout(() => {
    logger.error('Timeout exceeded, forced stop.');
    flushAndExit(1);
  }, TIMEOUT);

  try {
    // 0. Arrêter les watchdogs et la surveillance des certificats
    stopHeartbeatWatchdog();
    stopReservationCleanupWatchdog();
    stopRetentionScheduler();
    for (const p of watchedCertPaths) fs.unwatchFile(p);
    if (certReloadTimer) clearTimeout(certReloadTimer);
    await notifications.emit('server_stopping', { signal });
    // 1. Fermer les clients WebSocket UI
    for (const client of uiClients) {
      client.close(1001, 'Server shutting down');
    }
    // Les charges en cours ne sont PAS arrêtées : seule la borne termine une transaction. Elle
    // continue hors ligne pendant la coupure (mise à jour d'image, redémarrage) et renvoie ses
    // messages de transaction à la reconnexion.
    // 2. Fermer le serveur OCPP WS
    await ocppServer.close();
    // 3. Fermer le serveur OCPP WSS (si actif)
    if (ocppWssServer) await ocppWssServer.close();
    if (ocppProxyServer) {
      await new Promise((resolve) => ocppProxyServer.close(resolve));
    }
    if (ocppHttpsServer) {
      await new Promise((resolve) => ocppHttpsServer.close(resolve));
    }
    // 4. Fermer le serveur HTTP & HTTPS
    await new Promise((resolve) => httpServer.close(resolve));
    if (httpsServer) {
      await new Promise((resolve) => httpsServer.close(resolve));
    }
    // (statuts et connexions remis à zéro au prochain démarrage : resetStateOnStartup)
    // 5. Fermer la base de données SQLite
    db.closeDb();
    // 6. Arrêt complet
    logger.debug('Clean stop complete.');
    clearTimeout(forceExit);
    logger.on('finish', () => process.exit(0));
    logger.end();
  } catch (err) {
    logger.error('Error during stop :', err);
    clearTimeout(forceExit);
    flushAndExit(1);
  }
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

process.on('uncaughtException', (err) => {
  logger.error('Exception not caught', err);
  gracefulShutdown('uncaughtException');
});

process.on('unhandledRejection', (reason) => {
  logger.error('Promise rejected and not managed', { reason });
  gracefulShutdown('unhandledRejection');
});
