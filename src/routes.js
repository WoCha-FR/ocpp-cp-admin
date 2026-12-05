const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const express = require('express');
const crypto = require('crypto');
const { checkSchema, validationResult, matchedData } = require('express-validator');

const { createRateLimiters } = require('./rateLimits');
const passport = require('passport');
const db = require('./database');
const {
  getConnectedClients,
  callClient,
  broadcast,
  disconnectChargepoint,
  closeUiSessions,
  remoteStopTransaction,
  remoteStartTransaction,
  pendingChargepoints,
  refuseUnknownChargepoint,
  clearUnknownChargepoint,
} = require('./ocpp-common');
const { OCPP16_STANDARD_KEYS } = require('./ocpp-server-16');
const { buildSetVariableData } = require('./ocppVariables');
const { isGeneratedTag } = require('./remoteStarts');
const certAuthority = require('./certAuthority');
const retention = require('./retention');
const { checkCommandAllowed } = require('./ocppCommandPolicy');
const { startBlockReason } = require('./chargepointPolicy');
const { canAccessIdTag, idTagWriteError, canOwnGlobalTag } = require('./idTagPolicy');
const { createBackupArchive } = require('./backupArchive');
const { getCertificatesStatus } = require('./certificatesStatus');
const { getEnvironmentInfo } = require('./systemInfo');
const {
  parseErrorCodesCsv,
  buildErrorCodesCsv,
  CsvImportError,
  TEMPLATE_ROWS: CSV_TEMPLATE_ROWS,
  MAX_BYTES: CSV_MAX_BYTES,
} = require('./csvImport');
const { getWssRootCaBundle } = require('./wssRootCa');
const schema = require('./validationSchema');
const notifications = require('./notifications');
const {
  getConfig,
  getConfigDir,
  getConfigFilePath,
  ENV_OVERRIDES,
  CONFIG_FIELDS,
  deepGet,
  applyConfigEdits,
} = require('./config');
const { trad, SUPPORTED_LANGUAGES, i18next } = require('./i18n');
const tariff = require('./tariff');
const { withErrorLevel } = require('./errorEvents');
const { sessionEnergyEntries, withSessionBounds } = require('./txChartPoints');
const {
  mapPurpose,
  normalizeProfileInput,
  buildSetChargingProfileParams,
  pushChargingProfiles,
} = require('./chargingProfiles');
const { buildTransactionsCsv, buildReimbursementCsv, csvCell } = require('./transactionsCsv');
const logger = require('./logger').scope('AUTH');

const router = express.Router();
const config = getConfig();
const googleAuthEnabled = config.auth?.google?.enabled === true;

// ── Rate limiters (voir rateLimits.js) ──
const limiters = createRateLimiters();
router.use(limiters.api);
const loginLimiter = limiters.login;

// Fonction utilitaire
function errorResponse(res, status, messageOrCode) {
  if (messageOrCode?.startsWith('ERR_') || messageOrCode?.startsWith('VALIDATION_')) {
    return res.status(status).json({ error: messageOrCode });
  }
  // Gestion des erreurs imprévues
  return res.status(status).json({ error: 'ERR_INTERNAL', details: messageOrCode });
}

function validateSchema(...schemas) {
  return [
    checkSchema(Object.assign({}, ...schemas)),
    (req, res, next) => {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array().map((e) => e.msg) });
      }
      next();
    },
  ];
}

const TX_PAGE_SIZE_DEFAULT = 50;
const TX_PAGE_SIZE_MAX = 200;

function parsePagination(req, defaultLimit = TX_PAGE_SIZE_DEFAULT) {
  const limit = req.query.limit
    ? Math.min(Number(req.query.limit), TX_PAGE_SIZE_MAX)
    : defaultLimit;
  const page = req.query.page ? Math.max(1, Number(req.query.page)) : 1;
  return { limit, page, offset: (page - 1) * limit };
}

function generateResetToken(userId, expiresInMinutes = 30) {
  db.deleteExpiredPasswordResets();
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const expiresAt = new Date(Date.now() + expiresInMinutes * 60 * 1000).toISOString();
  db.createPasswordReset(userId, tokenHash, expiresAt);
  return token;
}

function generatePwd(len = 12) {
  const chars =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*()_+|}{[]:;?><,./-=';
  let password = '';
  for (let i = 0; i < len; i++) {
    const randomIndex = crypto.randomInt(chars.length);
    password += chars[randomIndex];
  }
  return password;
}

// ── Middleware d'authentification (Passport) ──
function requireAuth(req, res, next) {
  if (!req.isAuthenticated()) {
    return res.status(401).json({ error: 'ERR_NOT_AUTHENTICATED' });
  }
  next();
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ error: 'ERR_NOT_AUTHENTICATED' });
    }
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'ERR_ACCESS_DENIED' });
    }
    next();
  };
}

// Vérifie que l'utilisateur est admin OU manager sur au moins un site
function requireManager(req, res, next) {
  if (!req.isAuthenticated()) {
    return res.status(401).json({ error: 'ERR_NOT_AUTHENTICATED' });
  }
  if (req.user.role === 'admin') return next();
  const hasManagedSite = (req.user.sites || []).some((s) => s.role === 'manager');
  if (!hasManagedSite) {
    return res.status(403).json({ error: 'ERR_ACCESS_DENIED' });
  }
  next();
}

// Retourne les IDs des sites accessibles par l'utilisateur
function getUserSiteIds(req) {
  const user = req.user;
  if (user.role === 'admin') return null; // null = accès total
  return (user.sites || []).map((s) => s.site_id);
}

// Retourne les IDs des sites gérés (rôle manager) par l'utilisateur
function getUserManagedSiteIds(req) {
  const user = req.user;
  if (user.role === 'admin') return null; // null = accès total
  return (user.sites || []).filter((s) => s.role === 'manager').map((s) => s.site_id);
}

// Filtre les données des pages de gestion sur les sites GÉRÉS par l'utilisateur (un site où il
// n'est que simple utilisateur n'y apparaît pas)
function filterBySite(req, data) {
  const siteIds = getUserManagedSiteIds(req);
  if (siteIds === null) return data; // admin
  if (siteIds.length === 0) return [];
  return data.filter((item) => siteIds.includes(item.site_id));
}

// ══════════════════════════════════════
//  AUTH (Passport.js)
// ══════════════════════════════════════
router.post('/auth/login', loginLimiter, ...validateSchema(schema.Login), (req, res, next) => {
  passport.authenticate('local', (err, user, info) => {
    if (err) return next(err);
    if (!user) {
      return res.status(401).json({ error: info?.message || 'ERR_INVALID_AUTH' });
    }
    req.logIn(user, (err) => {
      if (err) return next(err);
      res.json({
        id: user.id,
        useremail: user.useremail,
        shortname: user.shortname,
        role: user.role,
        langue: user.langue,
        sites: user.sites,
      });
    });
  })(req, res, next);
});

router.post('/auth/logout', (req, res, next) => {
  req.logout((err) => {
    if (err) return next(err);
    req.session.destroy((err) => {
      if (err) return next(err);
      res.json({ ok: true });
    });
  });
});

router.get('/auth/me', (req, res) => {
  if (!req.isAuthenticated()) {
    return res.status(401).json({ error: 'ERR_NOT_AUTHENTICATED' });
  }
  res.json(req.user);
});

router.get('/auth/default-credentials-check', requireAuth, (req, res) => {
  const user = db.getUserByEmail(req.user.useremail);
  const bcrypt = require('bcryptjs');
  const defaultEmail = user.useremail === 'admin@admin.com';
  const defaultPassword = bcrypt.compareSync('admin123', user.password);
  res.json({ defaultEmail, defaultPassword });
});

if (googleAuthEnabled) {
  router.get(
    '/auth/google/login',
    passport.authenticate('google', { scope: ['email', 'profile'] })
  );

  router.get('/auth/google/callback', (req, res, next) => {
    passport.authenticate('google', (err, user, info) => {
      if (err) return next(err);
      if (!user) {
        const msg = encodeURIComponent(info?.message || 'ERR_GOOGLE_ERROR');
        return res.redirect(`/?error=${msg}`);
      }
      req.logIn(user, (err) => {
        if (err) return next(err);
        res.redirect('/');
      });
    })(req, res, next);
  });
}

// ══════════════════════════════════════
//  PASSWORD RESET
// ══════════════════════════════════════
const forgotPasswordLimiter = limiters.forgotPassword;

router.post(
  '/auth/forgot-password',
  forgotPasswordLimiter,
  checkSchema(schema.ForgotPassword),
  (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array().map((e) => e.msg) });
    }
    const { useremail } = matchedData(req);
    const user = db.getUserByEmail(useremail);

    // Réponse identique que l'utilisateur existe ou non (anti-énumération) ; un compte désactivé
    // ne reçoit pas de lien (sa connexion reste refusée)
    if (!user || user.disabled_at) {
      return res.json({ ok: true });
    }
    // Génération du token de réinitialisation et enregistrement dans la base
    const token = generateResetToken(user.id);
    // Notification par email avec le lien de réinitialisation
    const publicUrl = config.webui.publicUrl || `http://localhost:${config.webui.httpPort}`;
    const resetLink = `${publicUrl}/?resetToken=${token}`;
    notifications.sendPasswordResetEmail(user, resetLink).catch((err) => {
      logger.error(`Failed to send password reset email: ${err.message}`);
    });
    res.json({ ok: true });
  }
);

router.post('/auth/reset-password', checkSchema(schema.ResetPassword), (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ error: errors.array().map((e) => e.msg) });
  }
  const { token, newPassword } = matchedData(req);
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const reset = db.getUserPasswordResetByToken(tokenHash);

  if (!reset || reset.used === 1 || new Date(reset.expires_at) < new Date()) {
    return res.status(400).json({ error: 'ERR_INVALID_RESET_TOKEN' });
  }

  db.updateUser(reset.user_id, { password: newPassword });
  db.markUserPasswordResetAsUsed(reset.id);

  res.json({ ok: true });
});

router.post(
  '/auth/resend-setup-password',
  requireManager,
  checkSchema(schema.ResendSetupPassword),
  (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array().map((e) => e.msg) });
    }
    const data = matchedData(req);
    const result = db.getUserById(data.userId);
    if (!result) return res.status(404).json({ error: 'ERR_UNKNOWN_USER' });
    if (result.disabled_at) return res.status(409).json({ error: 'ERR_ACCOUNT_DISABLED' });
    // Vérifier que le manager gère un site de l'utilisateur
    if (req.user.role !== 'admin') {
      const userSiteIds = db.getUserSiteIds(result.id);
      const managedIds = getUserManagedSiteIds(req);
      if (managedIds !== null && !userSiteIds.some((id) => managedIds.includes(id))) {
        return res.status(403).json({ error: 'ERR_USER_NOT_MANAGED' });
      }
    }
    // Generation et enregistrement du token pour création mot de passe
    const token = generateResetToken(result.id, 1440); // token valable 24h pour la configuration du mot de passe initial
    // Envoyer un email à l'utilisateur pour définir son mot de passe
    const publicUrl = config.webui.publicUrl || `http://localhost:${config.webui.httpPort}`;
    const resetLink = `${publicUrl}/?resetToken=${token}`;
    notifications.sendPasswordSetupEmail(result, resetLink).catch((err) => {
      logger.error(`Failed to send password setup email: ${err.message}`);
    });
    res.json({ ok: true });
  }
);

// ══════════════════════════════════════
//  SETTINGS (config publique côté client)
// ══════════════════════════════════════
router.get('/appsettings', (req, res) => {
  const config = getConfig();
  const languageLabels = {};
  for (const lng of SUPPORTED_LANGUAGES) {
    const label = i18next.t('language_label', { lng });
    languageLabels[lng] = label && label !== 'language_label' ? label : `🌐 ${lng.toUpperCase()}`;
  }
  res.json({
    cpoName: config.cpoName || '',
    publicUrl: config.webui?.publicUrl || `http://localhost:${config.webui?.httpPort || 3000}`,
    ocppWsUrl: config.ocpp?.ocppWsUrl || `ws://ws.cpadmin.local:${config.ocpp?.wsPort || 9000}`,
    ocppWssEnabled: config.ocpp?.wss?.enabled === true,
    ocppWssUrl:
      config.ocpp?.wss?.ocppWsUrl || `wss://ws.cpadmin.local:${config.ocpp?.wss?.wssPort || 9001}`,
    google: googleAuthEnabled,
    supportedLanguages: SUPPORTED_LANGUAGES,
    languageLabels,
    v16Enabled: config.ocpp?.v16?.enabled ?? true,
    v201Enabled: config.ocpp?.v201?.enabled ?? false,
  });
});

router.get('/ocppsettings', requireManager, (req, res) => {
  const config = getConfig();
  res.json({
    diagnosticsLocation: config.ocpp?.diagnosticsLocation || '',
  });
});

// Téléchargement du certificat racine WSS (dépannage validation borne) — ressource globale
// Bundle PEM : rootCaFile + certificats serveur RSA/ECDSA auto-signés (une borne reçoit l'une ou l'autre chaîne)
router.get('/wss-root-ca', requireManager, (req, res) => {
  const bundle = getWssRootCaBundle();
  if (!bundle) {
    return res.status(404).json({ error: 'ERR_ROOT_CA_NOT_CONFIGURED' });
  }
  res.setHeader('Content-Disposition', 'attachment; filename="ocpp-wss-root-ca.crt"');
  res.setHeader('Content-Type', 'application/x-pem-file');
  res.send(bundle);
});

// ══════════════════════════════════════
//  SITES
// ══════════════════════════════════════
router.get('/sites', requireAuth, (req, res) => {
  const sites = db.getAllSites();
  const siteIds = getUserSiteIds(req);
  if (siteIds === null) return res.json(sites); // admin
  return res.json(sites.filter((s) => siteIds.includes(s.id)));
});

router.get('/sites/:id', requireAuth, ...validateSchema(schema.IdParam), (req, res) => {
  const siteId = Number(req.params.id);
  const site = db.getSiteById(siteId);
  if (!site) return res.status(404).json({ error: 'ERR_SITE_NOT_FOUND' });
  const siteIds = getUserSiteIds(req);
  if (siteIds !== null && !siteIds.includes(siteId)) {
    return res.status(403).json({ error: 'ERR_ACCESS_DENIED' });
  }
  res.json(site);
});

router.post('/sites', requireRole('admin'), checkSchema(schema.Site), (req, res) => {
  const result = validationResult(req);
  if (!result.isEmpty()) {
    return res.status(400).json({ error: result.array().map((e) => e.msg) });
  }
  const data = matchedData(req);
  try {
    const site = db.createSite(data.name, data.address, data.auto_web_badge ?? 1);
    res.status(201).json(site);
  } catch (e) {
    errorResponse(res, 400, e.message);
  }
});

router.put(
  '/sites/:id',
  requireRole('admin'),
  ...validateSchema(schema.IdParam, schema.Site),
  (req, res) => {
    const result = validationResult(req);
    if (!result.isEmpty()) {
      return res.status(400).json({ error: result.array().map((e) => e.msg) });
    }
    const data = matchedData(req);
    if (siteArchivedError(res, Number(req.params.id))) return;
    try {
      const site = db.updateSite(
        Number(req.params.id),
        data.name,
        data.address,
        data.auto_web_badge
      );
      if (!site) return res.status(404).json({ error: 'ERR_SITE_NOT_FOUND' });
      res.json(site);
    } catch (e) {
      errorResponse(res, 400, e.message);
    }
  }
);

// Site archivé : lecture et export seulement (admin et ses managers) ; toute écriture est refusée
// jusqu'à sa restauration. Répond 409 et retourne true si le site est archivé.
function siteArchivedError(res, siteId) {
  const site = siteId ? db.getSiteById(siteId) : null;
  if (site && site.archived_at) {
    res.status(409).json({ error: 'ERR_SITE_ARCHIVED' });
    return true;
  }
  return false;
}

// Certificat client d'une borne retirée (archivage, changement d'identité) : révoqué et effacé
function revokeChargepointCert(identity, reason) {
  try {
    certAuthority.removeClientCertificate(identity, reason);
  } catch (e) {
    logger.warn(`Client cert cleanup failed for ${identity}: ${e.message}`);
  }
}

function generateChargepointCert(identity) {
  certAuthority
    .generateClientCertificate(identity)
    .catch((e) => logger.warn(`Client cert generation failed for ${identity}: ${e.message}`));
}

// Suppression définitive : seulement un site sans aucune session (sinon l'archiver)
router.delete('/sites/:id', requireRole('admin'), ...validateSchema(schema.IdParam), (req, res) => {
  const siteId = Number(req.params.id);
  if (!db.getSiteById(siteId)) return res.status(404).json({ error: 'ERR_SITE_NOT_FOUND' });
  const count = db.countSiteSessions(siteId);
  if (count > 0) return res.status(409).json({ error: 'ERR_SITE_HAS_SESSIONS', count });
  db.deleteSite(siteId);
  res.json({ ok: true });
});

// Archivage : site et bornes retirés (connexion OCPP refusée, certificats révoqués), historique
// conservé et consultable par l'admin et les managers du site
router.post(
  '/sites/:id/archive',
  requireRole('admin'),
  ...validateSchema(schema.IdParam),
  (req, res) => {
    const siteId = Number(req.params.id);
    const site = db.getSiteById(siteId);
    if (!site) return res.status(404).json({ error: 'ERR_SITE_NOT_FOUND' });
    if (site.archived_at) return res.status(409).json({ error: 'ERR_SITE_ARCHIVED' });
    const cpIds = db.getChargepointsBySite(siteId).map((cp) => cp.id);
    if (db.countActiveTransactions(cpIds) > 0) {
      return res.status(409).json({ error: 'ERR_CHARGEPOINT_SESSION_ACTIVE' });
    }
    const archived = db.archiveSite(siteId);
    for (const cp of archived) {
      disconnectChargepoint(cp.identity, 'archived');
      revokeChargepointCert(cp.identity, 'chargepoint_archived');
    }
    res.json({ ...db.getSiteById(siteId), archived_chargepoints: archived.length });
  }
);

router.post(
  '/sites/:id/restore',
  requireRole('admin'),
  ...validateSchema(schema.IdParam),
  (req, res) => {
    const siteId = Number(req.params.id);
    const site = db.getSiteById(siteId);
    if (!site) return res.status(404).json({ error: 'ERR_SITE_NOT_FOUND' });
    const restored = db.restoreSite(siteId);
    for (const cp of restored) generateChargepointCert(cp.identity);
    res.json({ ...db.getSiteById(siteId), restored_chargepoints: restored.length });
  }
);

// ── Tarification du kWh d'un site (managers du site + admin) ──
function assertSiteManaged(req, res, siteId) {
  if (req.user.role !== 'admin') {
    const managedIds = getUserManagedSiteIds(req);
    if (managedIds !== null && !managedIds.includes(siteId)) {
      res.status(403).json({ error: 'ERR_SITE_NOT_MANAGED' });
      return false;
    }
  }
  if (!db.getSiteById(siteId)) {
    res.status(404).json({ error: 'ERR_SITE_NOT_FOUND' });
    return false;
  }
  return true;
}

router.get(
  '/sites/:siteId/tariff',
  requireManager,
  ...validateSchema(schema.SiteIdParam),
  (req, res) => {
    const siteId = Number(req.params.siteId);
    if (!assertSiteManaged(req, res, siteId)) return;
    res.json(db.getSiteTariff(siteId));
  }
);

router.put(
  '/sites/:siteId/tariff',
  requireManager,
  ...validateSchema(schema.SiteIdParam),
  (req, res) => {
    const siteId = Number(req.params.siteId);
    if (!assertSiteManaged(req, res, siteId)) return;
    if (siteArchivedError(res, siteId)) return;
    const input = tariff.normalizeTariffInput(req.body);
    if (!input) return res.status(400).json({ error: ['VALIDATION_TARIFF_BODY'] });
    const { valid, errors } = tariff.validateTariff(input);
    if (!valid) {
      return res.status(400).json({
        error: [...new Set(errors.map((e) => e.code))],
        details: errors,
      });
    }
    // Un tarif saisi en retard change le coût de sessions déjà clôturées (et peut-être déjà
    // remboursées) : aperçu (dry_run), puis enregistrement seulement sur confirmation explicite.
    // Chaque écart est journalisé et ressort en régularisation dans l'export remboursement.
    const { changes, totals } = db.previewTariffChange(siteId, input);
    const preview = {
      count: changes.length,
      totals,
      sessions: changes.slice(0, 100).map((c) => ({
        id: c.id,
        transaction_id: c.transaction_id,
        start_time: c.start_time,
        user_name: c.user_name,
        tag_category: c.tag_category,
        old_cost: c.old_cost,
        old_currency: c.old_currency,
        new_cost: c.new_cost,
        new_currency: c.new_currency,
      })),
    };
    if (req.body.dry_run === true) return res.json({ preview });
    if (changes.length > 0 && req.body.confirm !== true) {
      return res.status(409).json({ error: 'ERR_TARIFF_RECALC_CONFIRM_REQUIRED', preview });
    }
    const { tariff: saved, recalculated } = db.applyTariffChange(siteId, input, {
      authorId: req.user.id,
      authorName: req.user.shortname || req.user.useremail,
    });
    if (recalculated > 0) {
      logger.info(
        `Tariff of site #${siteId} changed by ${req.user.useremail}: ${recalculated} session(s) recalculated`
      );
    }
    res.json({ ...saved, recalculated });
  }
);

// ── Utilisateurs d'un site (pour les managers) ──
router.get(
  '/sites/:siteId/users',
  requireManager,
  ...validateSchema(schema.SiteIdParam),
  (req, res) => {
    const siteId = Number(req.params.siteId);
    // Vérifier que le manager gère ce site
    if (req.user.role !== 'admin') {
      const managedIds = getUserManagedSiteIds(req);
      if (managedIds !== null && !managedIds.includes(siteId)) {
        return res.status(403).json({ error: 'ERR_SITE_NOT_MANAGED' });
      }
    }
    res.json(db.getSiteUsers(siteId));
  }
);

router.get(
  '/sites/:siteId/users/stats',
  requireManager,
  ...validateSchema(schema.SiteIdParam),
  (req, res) => {
    const siteId = Number(req.params.siteId);
    if (req.user.role !== 'admin') {
      const managedIds = getUserManagedSiteIds(req);
      if (managedIds !== null && !managedIds.includes(siteId)) {
        return res.status(403).json({ error: 'ERR_SITE_NOT_MANAGED' });
      }
    }
    res.json(db.getSiteUsersWithStats(siteId));
  }
);

router.post(
  '/sites/:siteId/users',
  requireManager,
  ...validateSchema(schema.SiteIdParam, schema.UserSite),
  (req, res) => {
    const siteId = Number(req.params.siteId);
    // Vérifier que le manager gère ce site
    if (req.user.role !== 'admin') {
      const managedIds = getUserManagedSiteIds(req);
      if (managedIds !== null && !managedIds.includes(siteId)) {
        return res.status(403).json({ error: 'ERR_SITE_NOT_MANAGED' });
      }
    }
    if (siteArchivedError(res, siteId)) return;
    // Valider les données
    const result = validationResult(req);
    if (!result.isEmpty()) {
      return res.status(400).json({ error: result.array().map((e) => e.msg) });
    }
    const data = matchedData(req);
    const { useremail } = data;
    const password = generatePwd(); // Générer un mot de passe aléatoire pour les nouveaux utilisateurs
    if (!useremail) return res.status(400).json({ error: 'ERR_EMAIL_REQUIRED' });
    try {
      const result = db.addUserToSite(useremail, siteId, password);
      if (result.isNew) {
        // Generation et enregistrement du token pour création mot de passe
        const token = generateResetToken(result.user.id, 1440); // token valable 24h pour la configuration du mot de passe initial
        // Envoyer un email à l'utilisateur pour définir son mot de passe
        const publicUrl = config.webui.publicUrl || `http://localhost:${config.webui.httpPort}`;
        const resetLink = `${publicUrl}/?resetToken=${token}`;
        notifications.sendPasswordSetupEmail(result.user, resetLink).catch((err) => {
          logger.error(`Failed to send password setup email: ${err.message}`);
        });
      } else {
        // Notifier l'utilisateur existant qu'il a été ajouté à un nouveau site
        notifications.sendAddedToSiteEmail(result.user, db.getSiteById(siteId)).catch((err) => {
          logger.error(`Failed to send added to site email: ${err.message}`);
        });
      }
      res.status(201).json({ ...result.user, isNew: result.isNew });
    } catch (e) {
      errorResponse(res, 400, e.message);
    }
  }
);

router.patch(
  '/sites/:siteId/users/:userId',
  requireManager,
  ...validateSchema(schema.SiteUserParams, schema.SiteUserPatch),
  (req, res) => {
    const siteId = Number(req.params.siteId);
    const userId = Number(req.params.userId);
    if (req.user.role !== 'admin') {
      const managedIds = getUserManagedSiteIds(req);
      if (managedIds !== null && !managedIds.includes(siteId)) {
        return res.status(403).json({ error: 'ERR_SITE_NOT_MANAGED' });
      }
    }
    if (siteArchivedError(res, siteId)) return;
    const data = matchedData(req);

    // Gestion du changement de rôle
    if (data.role !== undefined) {
      // Interdire de changer son propre rôle
      if (userId === req.user.id) {
        return res.status(400).json({ error: 'ERR_CANNOT_CHANGE_OWN_ROLE' });
      }
      // Interdire de promouvoir un admin global en manager de site
      const targetUser = db.getUserById(userId);
      if (targetUser && targetUser.role === 'admin') {
        return res.status(400).json({ error: 'ERR_CANNOT_CHANGE_ADMIN_SITE_ROLE' });
      }
      // Interdire de rétrograder le dernier manager (actif) du site
      if (data.role === 'user' && soleManagerOf(userId, [siteId]).length > 0) {
        return res.status(400).json({ error: 'ERR_LAST_SITE_MANAGER' });
      }
      db.setUserSiteRole(userId, siteId, data.role);
    }

    // Gestion du changement d'autorisation
    if (data.authorized !== undefined) {
      const authorized =
        data.authorized === true || data.authorized === 1 || data.authorized === '1' ? 1 : 0;
      db.setUserSiteAuthorized(userId, siteId, authorized);
      // Notifier l'utilisateur du changement de statut
      const user = db.getUserById(userId);
      const site = db.getSiteById(siteId);
      if (authorized) {
        notifications.sendReactivatedInSiteEmail(user, site).catch((err) => {
          logger.error(`Failed to send reactivated in site email: ${err.message}`);
        });
      } else {
        notifications.sendSuspendedInSiteEmail(user, site).catch((err) => {
          logger.error(`Failed to send suspended in site email: ${err.message}`);
        });
      }
    }

    res.json({ ok: true });
  }
);

router.delete(
  '/sites/:siteId/users/:userId',
  requireManager,
  ...validateSchema(schema.SiteUserParams),
  (req, res) => {
    const siteId = Number(req.params.siteId);
    const userId = Number(req.params.userId);
    // Vérifier que le manager gère ce site
    if (req.user.role !== 'admin') {
      const managedIds = getUserManagedSiteIds(req);
      if (managedIds !== null && !managedIds.includes(siteId)) {
        return res.status(403).json({ error: 'ERR_SITE_NOT_MANAGED' });
      }
    }
    if (siteArchivedError(res, siteId)) return;
    if (soleManagerOf(userId, [siteId]).length > 0) {
      return res.status(400).json({ error: 'ERR_LAST_SITE_MANAGER' });
    }
    db.removeUserFromSite(userId, siteId);
    // Notifier l'utilisateur qu'il a été retiré du site
    const user = db.getUserById(userId);
    const site = db.getSiteById(siteId);
    notifications.sendRemovedFromSiteEmail(user, site).catch((err) => {
      logger.error(`Failed to send removed from site email: ${err.message}`);
    });
    res.json({ ok: true });
  }
);

// ══════════════════════════════════════
//  USERS
// ══════════════════════════════════════
// Sites (parmi siteIds, ou tous si null) dont ce compte est le seul manager actif
function soleManagerOf(userId, siteIds = null) {
  return db
    .getSolelyManagedSites(userId)
    .filter((s) => siteIds === null || siteIds.includes(s.site_id));
}

function lastManagerError(res, sites) {
  return res.status(400).json({
    error: 'ERR_LAST_SITE_MANAGER',
    params: { sites: sites.map((s) => s.site_name).join(', ') },
  });
}

function activeAdminCount() {
  return db.getAllUsers().filter((u) => u.role === 'admin' && !u.disabled_at).length;
}

router.get('/users', requireRole('admin'), (req, res) => {
  res.json(db.getAllUsers());
});

router.post(
  '/users',
  requireRole('admin'),
  ...validateSchema(schema.User, schema.UserRole),
  (req, res) => {
    const result = validationResult(req);
    if (!result.isEmpty()) {
      return res.status(400).json({ error: result.array().map((e) => e.msg) });
    }
    const data = matchedData(req);
    if (db.isEmailTaken(data.useremail)) {
      return res.status(409).json({ error: 'ERR_EMAIL_ALREADY_USED' });
    }
    try {
      const user = db.createUser(data.useremail, data.password, req.body.role, data.shortname);
      res.status(201).json(user);
    } catch (e) {
      errorResponse(res, 400, e.message);
    }
  }
);

router.put(
  '/users/:id',
  requireRole('admin'),
  ...validateSchema(schema.IdParam, schema.UserUpdate, schema.UserRole),
  (req, res) => {
    const result = validationResult(req);
    if (!result.isEmpty()) {
      return res.status(400).json({ error: result.array().map((e) => e.msg) });
    }
    const data = matchedData(req);
    data.role = req.body.role; // role validated by schema.UserRole; kept explicit for readability
    try {
      const targetId = Number(req.params.id);
      const target = db.getUserById(targetId);
      if (!target) return res.status(404).json({ error: 'ERR_UNKNOWN_USER' });
      if (data.useremail && db.isEmailTaken(data.useremail, targetId)) {
        return res.status(409).json({ error: 'ERR_EMAIL_ALREADY_USED' });
      }
      if (target.role === 'admin' && data.role === 'user' && !target.disabled_at) {
        if (activeAdminCount() <= 1) {
          return res.status(403).json({ error: 'ERR_CANNOT_DEMOTE_LAST_ADMIN' });
        }
      }
      const user = db.updateUser(targetId, data);
      res.json(user);
    } catch (e) {
      errorResponse(res, 400, e.message);
    }
  }
);

// Suppression = anonymisation immédiate : les sessions restent, renommées
// « Supprimé #id » ; les badges sont désactivés et détachés (database.deleteUser)
router.delete('/users/:id', requireRole('admin'), ...validateSchema(schema.IdParam), (req, res) => {
  const targetId = Number(req.params.id);
  if (targetId === req.user.id) {
    return res.status(403).json({ error: 'ERR_CANNOT_DELETE_SELF' });
  }
  const target = db.getUserById(targetId);
  if (!target) return res.status(404).json({ error: 'ERR_UNKNOWN_USER' });
  if (target.role === 'admin' && !target.disabled_at && activeAdminCount() <= 1) {
    return res.status(403).json({ error: 'ERR_CANNOT_DELETE_LAST_ADMIN' });
  }
  const sole = soleManagerOf(targetId);
  if (sole.length > 0) return lastManagerError(res, sole);
  const label = i18next.t('users.uDeletedUserName', { id: targetId, lng: req.user.langue || 'fr' });
  db.deleteUser(targetId, label);
  closeUiSessions(targetId);
  res.json({ ok: true });
});

// Désactivation (réversible) : connexion et badges suspendus, rien n'est effacé
router.put(
  '/users/:id/disabled',
  requireRole('admin'),
  ...validateSchema(schema.IdParam, schema.UserDisabled),
  (req, res) => {
    const result = validationResult(req);
    if (!result.isEmpty()) {
      return res.status(400).json({ error: result.array().map((e) => e.msg) });
    }
    const targetId = Number(req.params.id);
    const disabled = matchedData(req).disabled;
    const target = db.getUserById(targetId);
    if (!target) return res.status(404).json({ error: 'ERR_UNKNOWN_USER' });
    if (disabled) {
      if (targetId === req.user.id) {
        return res.status(403).json({ error: 'ERR_CANNOT_DISABLE_SELF' });
      }
      if (target.role === 'admin' && !target.disabled_at && activeAdminCount() <= 1) {
        return res.status(403).json({ error: 'ERR_CANNOT_DISABLE_LAST_ADMIN' });
      }
      const sole = soleManagerOf(targetId);
      if (sole.length > 0) return lastManagerError(res, sole);
    }
    const user = db.setUserDisabled(targetId, disabled);
    if (disabled) closeUiSessions(targetId);
    res.json(user);
  }
);

// ── Sites assignés ──
router.put(
  '/users/:id/sites',
  requireRole('admin'),
  ...validateSchema(schema.IdParam, schema.UserSitesAssignment),
  (req, res) => {
    const userId = Number(req.params.id);
    const user = db.getUserById(userId);
    if (!user) return res.status(404).json({ error: 'ERR_UNKNOWN_USER' });
    const sites = req.body.sites;
    if (!Array.isArray(sites)) return res.status(400).json({ error: 'ERR_INVALID_SITES' });
    // Dernier manager : il ne peut perdre ni le site ni son rôle de manager
    const keptManaged = sites.filter((s) => s.role === 'manager').map((s) => Number(s.site_id));
    const lost = soleManagerOf(userId).filter((s) => !keptManaged.includes(s.site_id));
    if (lost.length > 0) return lastManagerError(res, lost);
    // Pas de nouveau rattachement à un site archivé (les liens existants sont conservés)
    const currentIds = (user.sites || []).map((s) => s.site_id);
    for (const s of sites) {
      const siteId = Number(s.site_id);
      if (!currentIds.includes(siteId) && siteArchivedError(res, siteId)) return;
    }
    try {
      db.setUserSites(userId, sites);
      res.json(db.getUserById(userId));
    } catch (e) {
      errorResponse(res, 400, e.message);
    }
  }
);

// ── Préférences de notification (administration) ──
router.get(
  '/users/:id/notifications/preferences',
  requireRole('admin'),
  ...validateSchema(schema.IdParam),
  (req, res) => {
    const targetId = Number(req.params.id);
    const target = db.getUserById(targetId);
    if (!target) return res.status(404).json({ error: 'ERR_UNKNOWN_USER' });
    res.json(loadNotificationPreferences(target));
  }
);

router.put(
  '/users/:id/notifications/preferences',
  requireRole('admin'),
  ...validateSchema(schema.IdParam, schema.NotificationPreferences),
  (req, res) => {
    const targetId = Number(req.params.id);
    const target = db.getUserById(targetId);
    if (!target) return res.status(404).json({ error: 'ERR_UNKNOWN_USER' });
    const { preferences } = req.body;
    if (!Array.isArray(preferences)) {
      return res.status(400).json({ error: 'ERR_USERPREF_TABLE' });
    }
    const allowedEvents = notifications.getEventsForUser(target);
    const invalid = preferences.filter((p) => !allowedEvents[p.event_type]);
    if (invalid.length > 0) {
      return res.status(403).json({
        error: 'ERR_UNAUTHORIZED_EVENTS',
        params: { events: invalid.map((p) => p.event_type).join(', ') },
      });
    }
    db.setNotificationPreferencesBulk(targetId, preferences);
    res.json({ ok: true });
  }
);

// ══════════════════════════════════════
//  CHARGEPOINTS
// ══════════════════════════════════════
router.get('/chargepoints', requireManager, (req, res) => {
  let cps = db.getAllChargepoints();
  cps = filterBySite(req, cps);
  // Ajouter les connecteurs pour chaque CP (une seule requête groupée, pas de N+1)
  const connectorsByCp = db.getConnectorsByChargepoints(cps.map((cp) => cp.id));
  cps = cps.map((cp) => ({
    ...cp,
    connectors: connectorsByCp.get(cp.id) || [],
    online: getConnectedClients().has(cp.identity),
  }));
  res.json(cps);
});

// ── Bornes en attente de validation ──
router.get('/chargepoints/pending', requireRole('admin'), (req, res) => {
  const list = Array.from(pendingChargepoints.values());
  res.json(list);
});

router.post(
  '/chargepoints/pending/:identity/accept',
  requireRole('admin'),
  ...validateSchema(schema.PendingChargepointIdentity, schema.ChargePointSite),
  (req, res) => {
    const result = validationResult(req);
    if (!result.isEmpty()) {
      return res.status(400).json({ error: result.array().map((e) => e.msg) });
    }
    const data = matchedData(req);
    const identity = req.params.identity;
    const pending = pendingChargepoints.get(identity);
    if (!pending) return res.status(404).json({ error: 'ERR_NO_PENDING_CHARGEPOINT' });
    if (siteArchivedError(res, data.site_id)) return;

    try {
      const cp = db.createChargepoint(identity, identity, pending.password, 0, data.site_id);
      clearUnknownChargepoint(identity);
      broadcast('chargepoint_update', cp, cp.site_id ?? null);
      generateChargepointCert(identity);
      res.json(cp);
    } catch (e) {
      errorResponse(res, 400, e.message);
    }
  }
);

router.delete(
  '/chargepoints/pending/:identity',
  requireRole('admin'),
  ...validateSchema(schema.PendingChargepointIdentity),
  (req, res) => {
    const identity = req.params.identity;
    if (!pendingChargepoints.has(identity))
      return res.status(404).json({ error: 'ERR_NO_PENDING_CHARGEPOINT' });
    // Refus mémorisé : ses tentatives suivantes sont rejetées sans revenir en attente
    refuseUnknownChargepoint(identity);
    res.json({ ok: true });
  }
);

router.get(
  '/chargepoints/:id',
  requireManager,
  ...validateSchema(schema.IdParam),
  async (req, res) => {
    const cp = db.getChargepointById(Number(req.params.id));
    if (!cp) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });
    // Vérifier que le manager gère ce site
    if (req.user.role !== 'admin') {
      const managedIds = getUserManagedSiteIds(req);
      if (managedIds !== null && !managedIds.includes(cp.site_id)) {
        return res.status(403).json({ error: 'ERR_SITE_NOT_MANAGED' });
      }
    }
    cp.connectors = db.getConnectorsByChargepoint(cp.id);
    cp.evses = db.getEvsesByChargepoint(cp.id);
    // Signification du code fournisseur de la borne (dictionnaire fabricant + modèle)
    const vendorCode = db.lookupVendorErrorCode(cp.vendor, cp.model, cp.vendor_error_code);
    cp.vendor_code_label = vendorCode?.label ?? null;
    cp.vendor_code_details = vendorCode?.details ?? null;
    cp.online = getConnectedClients().has(cp.identity);
    cp.hasClientCert = certAuthority.hasClientCert(cp.identity);
    cp.clientCertExpiresAt = cp.hasClientCert
      ? await certAuthority.getClientCertExpiry(cp.identity)
      : null;
    res.json(cp);
  }
);

// Génération / régénération du certificat client mTLS d'une borne (admin uniquement :
// contrairement au root CA serveur, ce certificat porte une clé privée sensible)
router.post(
  '/chargepoints/:id/client-cert',
  requireRole('admin'),
  ...validateSchema(schema.IdParam),
  async (req, res) => {
    const cp = db.getChargepointById(Number(req.params.id));
    if (!cp) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });
    try {
      const { revokedPrevious } = await certAuthority.generateClientCertificate(cp.identity);
      // L'ancien certificat est désormais révoqué : une session ouverte avec lui (certificat
      // possiblement compromis) est coupée sans clore les sessions de charge en cours
      if (revokedPrevious) disconnectChargepoint(cp.identity, 'cert_revoked');
      const clientCertExpiresAt = await certAuthority.getClientCertExpiry(cp.identity);
      res.json({ hasClientCert: true, clientCertExpiresAt });
    } catch (e) {
      if (e.message === 'ERR_OPENSSL_UNAVAILABLE') {
        return res.status(503).json({ error: 'ERR_OPENSSL_UNAVAILABLE' });
      }
      errorResponse(res, 500, e.message);
    }
  }
);

// Téléchargement du certificat client mTLS (accessible au gestionnaire du site,
// comme le root CA WSS : il en a besoin pour déployer le certificat sur la borne)
router.get(
  '/chargepoints/:id/client-cert/download',
  requireManager,
  ...validateSchema(schema.IdParam),
  (req, res) => {
    const cp = db.getChargepointById(Number(req.params.id));
    if (!cp) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });
    if (req.user.role !== 'admin') {
      const managedIds = getUserManagedSiteIds(req);
      if (managedIds !== null && !managedIds.includes(cp.site_id)) {
        return res.status(403).json({ error: 'ERR_SITE_NOT_MANAGED' });
      }
    }
    // ?withRoot=1 : ajoute la/les racine(s) serveur au PEM (firmware à emplacement de fichier unique)
    let rootBundle = null;
    if (req.query.withRoot === '1') {
      rootBundle = getWssRootCaBundle();
      if (!rootBundle) return res.status(404).json({ error: 'ERR_ROOT_CA_NOT_CONFIGURED' });
    }
    const pem = certAuthority.getCombinedClientCertPem(cp.identity, rootBundle);
    if (!pem) return res.status(404).json({ error: 'ERR_CLIENT_CERT_NOT_FOUND' });
    // Nom distinct selon que la racine serveur est incluse ou non, pour ne pas confondre les deux fichiers
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${cp.identity}-client${rootBundle ? '-with-root' : ''}.pem"`
    );
    res.setHeader('Content-Type', 'application/x-pem-file');
    // Contient la clé privée de la borne : jamais de cache (navigateur, proxy)
    res.setHeader('Cache-Control', 'no-store');
    res.send(pem);
  }
);

router.put(
  '/chargepoints/:id',
  requireRole('admin'),
  ...validateSchema(schema.IdParam, schema.ChargePoint),
  (req, res) => {
    const result = validationResult(req);
    if (!result.isEmpty()) {
      return res.status(400).json({ error: result.array().map((e) => e.msg) });
    }
    const data = matchedData(req);
    // matchedData écarte les champs optionnels à null : on conserve explicitement la
    // demande de suppression du mot de passe (null) pour la distinguer d'un champ absent
    if (req.body.password === null) data.password = null;
    const before = db.getChargepointById(Number(req.params.id));
    if (!before) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });
    if (before.archived_at) return res.status(409).json({ error: 'ERR_CHARGEPOINT_ARCHIVED' });
    const identityChanged = !!data.identity && data.identity !== before.identity;
    const siteChanged = data.site_id !== undefined && Number(data.site_id) !== before.site_id;
    // Identité ou site : jamais pendant une session (elle resterait rattachée à l'ancien état)
    if ((identityChanged || siteChanged) && db.countActiveTransactions(before.id) > 0) {
      return res.status(409).json({ error: 'ERR_CHARGEPOINT_SESSION_ACTIVE' });
    }
    if (siteChanged && siteArchivedError(res, data.site_id)) return;
    if (identityChanged && db.getChargepointByIdentity(data.identity)) {
      return res.status(409).json({ error: 'ERR_CHARGEPOINT_IDENTITY_TAKEN' });
    }
    try {
      const cp = db.updateChargepoint(before.id, data);
      if (identityChanged) {
        // Remplacement d'une borne ou correction de saisie : l'historique suit (lié à l'id
        // interne). L'ancienne connexion est coupée et son certificat (CN = ancienne identité)
        // révoqué ; un nouveau est généré. La borne qui attendait sous la nouvelle identité
        // n'est plus « en attente ».
        disconnectChargepoint(before.identity, 'identity_changed');
        revokeChargepointCert(before.identity, 'identity_changed');
        generateChargepointCert(cp.identity);
        clearUnknownChargepoint(cp.identity);
        // Nouveau matériel : la configuration par défaut lui sera envoyée au premier BootNotification
        db.resetChargepointInitialized(cp.id);
        logger.info(`Chargepoint #${cp.id} identity changed: ${before.identity} -> ${cp.identity}`);
      } else if (before.authorized && !cp.authorized) {
        // Si authorized passe de 1 à 0, déconnecter la borne immédiatement
        disconnectChargepoint(cp.identity);
      }
      res.json({ ...cp, identity_changed: identityChanged });
    } catch (e) {
      errorResponse(res, 400, e.message);
    }
  }
);

router.put(
  '/chargepoints/:id/assign',
  requireRole('admin'),
  ...validateSchema(schema.IdParam, schema.ChargePointSite),
  (req, res) => {
    const result = validationResult(req);
    if (!result.isEmpty()) {
      return res.status(400).json({ error: result.array().map((e) => e.msg) });
    }
    const data = matchedData(req);
    const before = db.getChargepointById(Number(req.params.id));
    if (!before) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });
    if (before.archived_at) return res.status(409).json({ error: 'ERR_CHARGEPOINT_ARCHIVED' });
    if (Number(data.site_id) !== before.site_id && db.countActiveTransactions(before.id) > 0) {
      return res.status(409).json({ error: 'ERR_CHARGEPOINT_SESSION_ACTIVE' });
    }
    if (siteArchivedError(res, data.site_id)) return;
    try {
      const cp = db.assignChargepointToSite(before.id, data.site_id);
      res.json(cp);
    } catch (e) {
      errorResponse(res, 400, e.message);
    }
  }
);

router.post('/chargepoints', requireRole('admin'), checkSchema(schema.ChargePoint), (req, res) => {
  const result = validationResult(req);
  if (!result.isEmpty()) {
    return res.status(400).json({ error: result.array().map((e) => e.msg) });
  }
  const data = matchedData(req);
  if (siteArchivedError(res, data.site_id)) return;
  // Identité déjà enregistrée, y compris par une borne archivée (identité réservée)
  if (db.getChargepointByIdentity(data.identity)) {
    return res.status(409).json({ error: 'ERR_CHARGEPOINT_IDENTITY_TAKEN' });
  }
  try {
    const cp = db.createChargepoint(
      data.identity,
      data.name,
      data.password,
      data.mode,
      data.site_id
    );
    clearUnknownChargepoint(data.identity);
    generateChargepointCert(data.identity);
    res.status(201).json(cp);
  } catch (e) {
    errorResponse(res, 400, e.message);
  }
});

router.delete(
  '/chargepoints/:id',
  requireRole('admin'),
  ...validateSchema(schema.IdParam),
  (req, res) => {
    const cp = db.getChargepointById(Number(req.params.id));
    if (!cp) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });
    // Suppression définitive seulement sans aucune session (elle les effacerait) : sinon archiver
    const count = db.countChargepointSessions(cp.id);
    if (count > 0) return res.status(409).json({ error: 'ERR_CHARGEPOINT_HAS_SESSIONS', count });
    disconnectChargepoint(cp.identity, 'archived');
    db.deleteChargepoint(cp.id);
    // Certificat révoqué + clé privée effacée : une identité réutilisée plus tard ne doit pas
    // hériter d'un certificat encore valide dont l'ancienne borne détient la clé
    revokeChargepointCert(cp.identity, 'chargepoint_deleted');
    res.json({ ok: true });
  }
);

// Archivage : connexion refusée, certificat révoqué, identité réservée, historique conservé
router.post(
  '/chargepoints/:id/archive',
  requireRole('admin'),
  ...validateSchema(schema.IdParam),
  (req, res) => {
    const cp = db.getChargepointById(Number(req.params.id));
    if (!cp) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });
    if (cp.archived_at) return res.status(409).json({ error: 'ERR_CHARGEPOINT_ARCHIVED' });
    if (db.countActiveTransactions(cp.id) > 0) {
      return res.status(409).json({ error: 'ERR_CHARGEPOINT_SESSION_ACTIVE' });
    }
    const archived = db.setChargepointArchived(cp.id, true);
    disconnectChargepoint(cp.identity, 'archived');
    revokeChargepointCert(cp.identity, 'chargepoint_archived');
    res.json(archived);
  }
);

router.post(
  '/chargepoints/:id/restore',
  requireRole('admin'),
  ...validateSchema(schema.IdParam),
  (req, res) => {
    const cp = db.getChargepointById(Number(req.params.id));
    if (!cp) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });
    if (!cp.archived_at) return res.json(cp);
    if (siteArchivedError(res, cp.site_id)) return;
    const restored = db.setChargepointArchived(cp.id, false);
    generateChargepointCert(cp.identity);
    res.json(restored);
  }
);

// ── Commandes OCPP vers la borne ──
router.post(
  '/chargepoints/:id/command',
  requireManager,
  ...validateSchema(schema.IdParam, schema.OcppCommand),
  async (req, res) => {
    const cp = db.getChargepointById(Number(req.params.id));
    if (!cp) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });
    // Vérifier que le manager gère ce site
    if (req.user.role !== 'admin') {
      const managedIds = getUserManagedSiteIds(req);
      if (managedIds !== null && !managedIds.includes(cp.site_id)) {
        return res.status(403).json({ error: 'ERR_SITE_NOT_MANAGED' });
      }
    }

    const client = getConnectedClients().get(cp.identity);
    if (!client) return res.status(400).json({ error: 'ERR_CHARGEPOINT_OFFLINE' });

    const method = req.body.method;
    const params = req.body.params || {};

    // Un manager ne dispose que des commandes d'exploitation (Reset, disponibilité…) : toute
    // autre méthode OCPP (ChangeConfiguration, UpdateFirmware…) est réservée à l'admin
    const policy = checkCommandAllowed(req.user.role, method, params, getConfig());
    if (!policy.ok) {
      logger.warn(
        `OCPP command ${method} refused for ${req.user.useremail} (role ${req.user.role}) on ${cp.identity}`
      );
      return res.status(403).json({ error: policy.error });
    }

    try {
      let callParams = params;
      if (cp.ocpp_version === '2.0.1' && method === 'ChangeAvailability') {
        const { type, evseId, connectorId } = params;
        const id = evseId ?? connectorId ?? null;
        callParams = { operationalStatus: type };
        if (id != null && id !== 0) callParams.evse = { id };
      }
      // GetLog 2.0.1 : requestId obligatoire (entier) et choisi par le CSMS. L'interface ne peut
      // pas le calculer dans un attribut data-on* (littéraux seulement) : le serveur le fournit
      if (
        cp.ocpp_version === '2.0.1' &&
        method === 'GetLog' &&
        !Number.isInteger(params.requestId)
      ) {
        callParams = { ...params, requestId: Math.floor(Math.random() * 2147483647) };
      }
      const result = await callClient(cp.identity, method, callParams);
      res.json({ result });
    } catch (e) {
      db.addOcppMessage(cp.id, 'chargepoint', 'CALLERROR', method, { error: e.message });
      errorResponse(res, 500, e.message);
    }
  }
);

// ── Charging Profiles ──
router.get(
  '/chargepoints/:id/charging-profiles',
  requireManager,
  ...validateSchema(schema.IdParam),
  (req, res) => {
    const cp = db.getChargepointById(Number(req.params.id));
    if (!cp) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });
    if (req.user.role !== 'admin') {
      const managedIds = getUserManagedSiteIds(req);
      if (managedIds !== null && !managedIds.includes(cp.site_id)) {
        return res.status(403).json({ error: 'ERR_SITE_NOT_MANAGED' });
      }
    }
    res.json(db.getChargingProfiles(cp.id));
  }
);

router.post(
  '/chargepoints/:id/charging-profiles',
  requireManager,
  ...validateSchema(schema.IdParam, schema.CreateChargingProfile),
  async (req, res) => {
    const cp = db.getChargepointById(Number(req.params.id));
    if (!cp) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });
    if (req.user.role !== 'admin') {
      const managedIds = getUserManagedSiteIds(req);
      if (managedIds !== null && !managedIds.includes(cp.site_id)) {
        return res.status(403).json({ error: 'ERR_SITE_NOT_MANAGED' });
      }
    }
    const client = getConnectedClients().get(cp.identity);
    if (!client) return res.status(400).json({ error: 'ERR_CHARGEPOINT_OFFLINE' });

    // Cohérence avec la spec (profil Max sur connecteur 0, recurrencyKind requis pour Recurring)
    // et complétion de l'ancrage startSchedule : voir chargingProfiles.js
    const normalized = normalizeProfileInput(req.body);
    if (normalized.error) return res.status(400).json({ error: normalized.error });
    const input = normalized.value;

    const profile_id = db.getNextProfileId(cp.id);
    const version = cp.ocpp_version === '2.0.1' ? '2.0.1' : '1.6';

    const dbId = db.createChargingProfile({
      chargepoint_id: cp.id,
      profile_id,
      connector_id: input.connector_id,
      stack_level: input.stack_level,
      profile_purpose: input.profile_purpose,
      profile_kind: input.profile_kind,
      recurrency_kind: input.recurrency_kind,
      valid_from: input.valid_from,
      valid_to: input.valid_to,
      charging_rate_unit: input.charging_rate_unit,
      schedule_json: input.schedule,
    });

    try {
      const result = await callClient(
        cp.identity,
        'SetChargingProfile',
        buildSetChargingProfileParams(version, { ...input, profile_id })
      );
      const status = result?.status ?? 'Rejected';
      db.updateChargingProfileStatus(dbId, status);
      broadcast('charging_profile_updated', { chargepoint_id: cp.id }, cp.site_id ?? null);
      res.json({ status, id: dbId });
    } catch (e) {
      db.deleteChargingProfileById(dbId);
      errorResponse(res, 500, e.message);
    }
  }
);

router.post(
  '/chargepoints/:id/charging-profiles/clear',
  requireManager,
  ...validateSchema(schema.IdParam, schema.ClearChargingProfileFilter),
  async (req, res) => {
    const cp = db.getChargepointById(Number(req.params.id));
    if (!cp) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });
    if (req.user.role !== 'admin') {
      const managedIds = getUserManagedSiteIds(req);
      if (managedIds !== null && !managedIds.includes(cp.site_id)) {
        return res.status(403).json({ error: 'ERR_SITE_NOT_MANAGED' });
      }
    }
    const client = getConnectedClients().get(cp.identity);
    if (!client) return res.status(400).json({ error: 'ERR_CHARGEPOINT_OFFLINE' });

    const { profile_id, connector_id, profile_purpose, stack_level } = req.body;

    const ocppParams = {};
    if (cp.ocpp_version === '2.0.1') {
      if (profile_id != null) ocppParams.chargingProfileId = profile_id;
      const criteria = {};
      if (connector_id != null) criteria.evseId = connector_id;
      if (profile_purpose) {
        criteria.chargingProfilePurpose = mapPurpose('2.0.1', profile_purpose);
      }
      if (stack_level != null) criteria.stackLevel = stack_level;
      if (Object.keys(criteria).length > 0) ocppParams.chargingProfileCriteria = criteria;
    } else {
      if (profile_id != null) ocppParams.id = profile_id;
      if (connector_id != null) ocppParams.connectorId = connector_id;
      if (profile_purpose) ocppParams.chargingProfilePurpose = mapPurpose('1.6', profile_purpose);
      if (stack_level != null) ocppParams.stackLevel = stack_level;
    }

    try {
      const result = await callClient(cp.identity, 'ClearChargingProfile', ocppParams);
      // « Unknown » = aucun profil ne correspond côté borne (ex. perdu au redémarrage) : les
      // lignes correspondantes de la base sont périmées et doivent pouvoir être supprimées
      if (result?.status === 'Accepted' || result?.status === 'Unknown') {
        const filters = {};
        if (profile_id != null) filters.profile_id = profile_id;
        if (connector_id != null) filters.connector_id = connector_id;
        if (profile_purpose) filters.profile_purpose = profile_purpose;
        if (stack_level != null) filters.stack_level = stack_level;
        db.clearChargingProfilesByFilter(cp.id, filters);
        broadcast('charging_profile_updated', { chargepoint_id: cp.id }, cp.site_id ?? null);
      }
      res.json({ status: result?.status ?? 'Unknown' });
    } catch (e) {
      errorResponse(res, 500, e.message);
    }
  }
);

router.post(
  '/chargepoints/:id/charging-profiles/push-all',
  requireManager,
  ...validateSchema(schema.IdParam),
  async (req, res) => {
    const cp = db.getChargepointById(Number(req.params.id));
    if (!cp) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });
    if (req.user.role !== 'admin') {
      const managedIds = getUserManagedSiteIds(req);
      if (managedIds !== null && !managedIds.includes(cp.site_id)) {
        return res.status(403).json({ error: 'ERR_SITE_NOT_MANAGED' });
      }
    }
    const client = getConnectedClients().get(cp.identity);
    if (!client) return res.status(400).json({ error: 'ERR_CHARGEPOINT_OFFLINE' });

    let result;
    try {
      result = await pushChargingProfiles(
        cp.ocpp_version === '2.0.1' ? '2.0.1' : '1.6',
        db.getChargingProfiles(cp.id),
        (method, params) => callClient(cp.identity, method, params),
        (p, status) => db.updateChargingProfileStatus(p.id, status)
      );
    } catch (e) {
      return errorResponse(res, 500, e.message);
    }
    const { sent, accepted, rejected, errors } = result;

    broadcast('charging_profile_updated', { chargepoint_id: cp.id }, cp.site_id ?? null);
    res.json({ sent, accepted, rejected, errors });
  }
);

router.post(
  '/chargepoints/:id/charging-profiles/composite-schedule',
  requireManager,
  ...validateSchema(schema.IdParam, schema.GetCompositeSchedule),
  async (req, res) => {
    const cp = db.getChargepointById(Number(req.params.id));
    if (!cp) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });
    if (req.user.role !== 'admin') {
      const managedIds = getUserManagedSiteIds(req);
      if (managedIds !== null && !managedIds.includes(cp.site_id)) {
        return res.status(403).json({ error: 'ERR_SITE_NOT_MANAGED' });
      }
    }
    const client = getConnectedClients().get(cp.identity);
    if (!client) return res.status(400).json({ error: 'ERR_CHARGEPOINT_OFFLINE' });

    const { connector_id, duration, charging_rate_unit } = req.body;
    const ocppParams =
      cp.ocpp_version === '2.0.1'
        ? { evseId: connector_id, duration }
        : { connectorId: connector_id, duration };
    if (charging_rate_unit) ocppParams.chargingRateUnit = charging_rate_unit;

    try {
      const result = await callClient(cp.identity, 'GetCompositeSchedule', ocppParams);
      res.json(result);
    } catch (e) {
      errorResponse(res, 500, e.message);
    }
  }
);

router.delete(
  '/chargepoints/:id/charging-profiles/:profileDbId',
  requireManager,
  ...validateSchema(schema.IdParam),
  async (req, res) => {
    const cp = db.getChargepointById(Number(req.params.id));
    if (!cp) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });
    if (req.user.role !== 'admin') {
      const managedIds = getUserManagedSiteIds(req);
      if (managedIds !== null && !managedIds.includes(cp.site_id)) {
        return res.status(403).json({ error: 'ERR_SITE_NOT_MANAGED' });
      }
    }
    const profileDbId = Number(req.params.profileDbId);
    if (!profileDbId) return res.status(400).json({ error: 'VALIDATION_ID' });
    const profile = db.getChargingProfileById(profileDbId);
    if (!profile || profile.chargepoint_id !== cp.id) {
      return res.status(404).json({ error: 'ERR_PROFILE_NOT_FOUND' });
    }

    if (profile.status === 'Rejected') {
      db.deleteChargingProfileById(profileDbId);
      broadcast('charging_profile_updated', { chargepoint_id: cp.id }, cp.site_id ?? null);
      return res.json({ status: 'Accepted' });
    }

    const client = getConnectedClients().get(cp.identity);
    if (!client) return res.status(400).json({ error: 'ERR_CHARGEPOINT_OFFLINE' });

    try {
      const clearParams =
        cp.ocpp_version === '2.0.1'
          ? { chargingProfileId: profile.profile_id }
          : { id: profile.profile_id };
      const result = await callClient(cp.identity, 'ClearChargingProfile', clearParams);
      // « Unknown » : le profil n'existe plus côté borne (perdu au redémarrage…) ; on supprime
      // quand même la ligne, sinon elle resterait indéfiniment impossible à retirer de l'UI
      if (result?.status === 'Accepted' || result?.status === 'Unknown') {
        db.deleteChargingProfileById(profileDbId);
        broadcast('charging_profile_updated', { chargepoint_id: cp.id }, cp.site_id ?? null);
      }
      res.json({ status: result?.status ?? 'Unknown' });
    } catch (e) {
      errorResponse(res, 500, e.message);
    }
  }
);

// ── Reservations ──
router.get(
  '/chargepoints/:id/reservations',
  requireManager,
  ...validateSchema(schema.IdParam),
  (req, res) => {
    const cp = db.getChargepointById(Number(req.params.id));
    if (!cp) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });
    if (req.user.role !== 'admin') {
      const managedIds = getUserManagedSiteIds(req);
      if (managedIds !== null && !managedIds.includes(cp.site_id)) {
        return res.status(403).json({ error: 'ERR_SITE_NOT_MANAGED' });
      }
    }
    res.json(db.getReservationsByChargepoint(cp.id));
  }
);

router.post(
  '/chargepoints/:id/reservations',
  requireManager,
  ...validateSchema(schema.IdParam, schema.CreateReservation),
  async (req, res) => {
    const cp = db.getChargepointById(Number(req.params.id));
    if (!cp) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });
    if (startBlockReason(cp)) return res.status(409).json({ error: 'ERR_CHARGEPOINT_NO_SITE' });

    if (req.user.role !== 'admin') {
      const managedIds = getUserManagedSiteIds(req);
      if (managedIds !== null && !managedIds.includes(cp.site_id)) {
        return res.status(403).json({ error: 'ERR_SITE_NOT_MANAGED' });
      }
    }
    const client = getConnectedClients().get(cp.identity);
    if (!client) return res.status(400).json({ error: 'ERR_CHARGEPOINT_OFFLINE' });

    const { connector_id, id_tag, expiry_date } = req.body;
    const reservation_id = db.getNextReservationId(cp.id);

    try {
      let result;
      if (cp.ocpp_version === '2.0.1') {
        // Type de jeton réel du badge (ISO14443 par défaut) : un type différent de celui que la
        // borne lira sur le badge ferait refuser la réservation à l'utilisation
        const tokenType = isGeneratedTag(id_tag)
          ? 'Central'
          : db.getIdTagByTag(id_tag, cp.site_id)?.token_type || 'ISO14443';
        result = await callClient(cp.identity, 'ReserveNow', {
          id: reservation_id,
          expiryDateTime: expiry_date,
          idToken: { idToken: id_tag, type: tokenType },
          evseId: connector_id,
        });
      } else {
        result = await callClient(cp.identity, 'ReserveNow', {
          connectorId: connector_id,
          expiryDate: expiry_date,
          idTag: id_tag,
          reservationId: reservation_id,
        });
      }
      const status = result?.status ?? 'Rejected';
      if (status !== 'Accepted') return res.json({ status });
      const id = db.createReservation({
        chargepoint_id: cp.id,
        connector_id: cp.ocpp_version === '2.0.1' ? null : connector_id,
        evse_id: cp.ocpp_version === '2.0.1' ? connector_id : null,
        reservation_id,
        id_tag,
        expiry_date,
        created_by: req.user.id,
      });
      broadcast('reservation_updated', { chargepoint_id: cp.id }, cp.site_id ?? null);
      res.status(201).json({ status, id });
    } catch (e) {
      errorResponse(res, 500, e.message);
    }
  }
);

router.delete(
  '/reservations/:reservationId',
  requireManager,
  ...validateSchema(schema.ReservationIdParam),
  async (req, res) => {
    const reservation = db.getReservationById(Number(req.params.reservationId));
    if (!reservation) return res.status(404).json({ error: 'ERR_RESERVATION_NOT_FOUND' });
    const cp = db.getChargepointById(reservation.chargepoint_id);
    if (!cp) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });
    if (req.user.role !== 'admin') {
      const managedIds = getUserManagedSiteIds(req);
      if (managedIds !== null && !managedIds.includes(cp.site_id)) {
        return res.status(403).json({ error: 'ERR_SITE_NOT_MANAGED' });
      }
    }
    const client = getConnectedClients().get(cp.identity);
    if (!client) return res.status(400).json({ error: 'ERR_CHARGEPOINT_OFFLINE' });

    try {
      const result = await callClient(cp.identity, 'CancelReservation', {
        reservationId: reservation.reservation_id,
      });
      const status = result?.status ?? 'Rejected';
      if (status === 'Accepted') {
        db.updateReservationStatus(reservation.id, 'Cancelled');
        broadcast('reservation_updated', { chargepoint_id: cp.id }, cp.site_id ?? null);
      }
      res.json({ status });
    } catch (e) {
      errorResponse(res, 500, e.message);
    }
  }
);

router.delete(
  '/reservations/:reservationId/delete',
  requireManager,
  ...validateSchema(schema.ReservationIdParam),
  (req, res) => {
    const reservation = db.getReservationById(Number(req.params.reservationId));
    if (!reservation) return res.status(404).json({ error: 'ERR_RESERVATION_NOT_FOUND' });
    const cp = db.getChargepointById(reservation.chargepoint_id);
    if (!cp) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });
    if (req.user.role !== 'admin') {
      const managedIds = getUserManagedSiteIds(req);
      if (managedIds !== null && !managedIds.includes(cp.site_id)) {
        return res.status(403).json({ error: 'ERR_SITE_NOT_MANAGED' });
      }
    }
    if (
      reservation.status === 'Pending' ||
      reservation.status === 'Active' ||
      reservation.status === 'InUse'
    ) {
      return res.status(400).json({ error: 'ERR_RESERVATION_NOT_TERMINATED' });
    }
    db.deleteReservation(reservation.id);
    broadcast('reservation_updated', { chargepoint_id: cp.id }, cp.site_id ?? null);
    res.json({ ok: true });
  }
);

// ══════════════════════════════════════
//  CONNECTEURS (vue globale)
// ══════════════════════════════════════
router.get('/connectors', requireManager, (req, res) => {
  const siteIds = getUserManagedSiteIds(req);
  const connectors = db.getAllConnectorsGrouped(siteIds);
  // Enrichir avec l'état online
  const enriched = connectors.map((c) => ({
    ...c,
    online: getConnectedClients().has(c.chargepoint_identity),
  }));
  res.json(enriched);
});

// Modifier les champs d'un connecteur (nom, puissance, type)
router.put(
  '/connectors/:id',
  requireManager,
  ...validateSchema(schema.IdParam, schema.ConnectorDetails),
  (req, res) => {
    const result = validationResult(req);
    if (!result.isEmpty()) {
      return res.status(400).json({ error: result.array().map((e) => e.msg) });
    }
    const data = matchedData(req);

    // Vérifier que le manager gère ce site
    const cp = db.getConnectorById(Number(req.params.id));
    if (!cp) return res.status(404).json({ error: 'ERR_CONNECTOR_NOT_FOUND' });
    if (req.user.role !== 'admin') {
      const managedIds = getUserManagedSiteIds(req);
      if (managedIds !== null && !managedIds.includes(cp.site_id)) {
        return res.status(403).json({ error: 'ERR_SITE_NOT_MANAGED' });
      }
    }

    try {
      const { connector_name, connector_power, connector_type } = data;
      const connector = db.updateConnectorFields(Number(req.params.id), {
        connector_name:
          connector_name !== undefined
            ? connector_name.trim() === ''
              ? null
              : connector_name
            : undefined,
        connector_power:
          connector_power !== undefined
            ? connector_power === '' || connector_power === null
              ? null
              : parseInt(connector_power, 10)
            : undefined,
        connector_type: connector_type !== undefined ? connector_type : undefined,
      });
      res.json(connector);
    } catch (e) {
      errorResponse(res, 400, e.message);
    }
  }
);

// Démarrer une recharge depuis la page connecteurs (admin/manager)
router.post(
  '/connectors/start-charge',
  requireManager,
  ...validateSchema(schema.StartCharge),
  async (req, res) => {
    const { chargepoint_id, connector_id } = req.body;

    const cp = db.getChargepointById(Number(chargepoint_id));
    if (!cp) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });
    if (startBlockReason(cp)) return res.status(409).json({ error: 'ERR_CHARGEPOINT_NO_SITE' });

    // Vérifier que le manager gère ce site
    if (req.user.role !== 'admin') {
      const managedIds = getUserManagedSiteIds(req);
      if (managedIds !== null && !managedIds.includes(cp.site_id)) {
        return res.status(403).json({ error: 'ERR_SITE_NOT_MANAGED' });
      }
    }

    const client = getConnectedClients().get(cp.identity);
    if (!client) return res.status(400).json({ error: 'ERR_CHARGEPOINT_OFFLINE' });

    let idTag;
    // Créer/récup un idTag pour admin
    if (req.user.role === 'admin') {
      idTag = `ADMIN`;
      const existingTag = db.getIdTagByTag(idTag, null);
      if (!existingTag) {
        db.createIdTag(idTag, null, null, `Tag admin auto`, null, 0);
      }
    } else {
      // Créer/récup un idTag pour manager sur ce site
      idTag = `MGR-${cp.site_id}`;
      const existingTag = db.getIdTagByTag(idTag, cp.site_id);
      if (!existingTag) {
        db.createIdTag(idTag, null, cp.site_id, `Tag manager site ${cp.site_id} auto`, null, 0);
      }
    }

    try {
      // Démarrage mémorisé avec son badge jusqu'au StartTransaction (voir remoteStarts.js)
      const result = await remoteStartTransaction(
        cp.identity,
        Number(connector_id),
        idTag,
        req.body.evse_id ?? null,
        { source: 'web', userId: null }
      );
      res.json({ result, idTag });
    } catch (err) {
      errorResponse(res, 500, err.message);
    }
  }
);

// Arrêter une recharge depuis la page connecteurs (admin/manager)
router.post(
  '/connectors/stop-charge',
  requireManager,
  ...validateSchema(schema.StopCharge),
  async (req, res) => {
    const { chargepoint_id, transaction_id } = req.body;

    const cp = db.getChargepointById(Number(chargepoint_id));
    if (!cp) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });

    // Vérifier que le manager gère ce site
    if (req.user.role !== 'admin') {
      const managedIds = getUserManagedSiteIds(req);
      if (managedIds !== null && !managedIds.includes(cp.site_id)) {
        return res.status(403).json({ error: 'ERR_SITE_NOT_MANAGED' });
      }
    }

    const client = getConnectedClients().get(cp.identity);
    if (!client) return res.status(400).json({ error: 'ERR_CHARGEPOINT_OFFLINE' });

    try {
      const result = await remoteStopTransaction(cp.identity, transaction_id);
      res.json({ result });
    } catch (err) {
      errorResponse(res, 500, err.message);
    }
  }
);

// ── EVSEs de la borne (OCPP 2.0.1) ──
router.get(
  '/chargepoints/:id/evses',
  requireRole('admin'),
  ...validateSchema(schema.IdParam),
  (req, res) => {
    const cp = db.getChargepointById(Number(req.params.id));
    if (!cp) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });
    res.json(db.getEvsesByChargepoint(cp.id));
  }
);

router.put(
  '/chargepoints/:id/evses/:evseId',
  requireRole('admin'),
  ...validateSchema(schema.IdParam, schema.EvseDetails),
  (req, res) => {
    const result = validationResult(req);
    if (!result.isEmpty()) return res.status(400).json({ error: result.array().map((e) => e.msg) });
    const cp = db.getChargepointById(Number(req.params.id));
    if (!cp) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });
    const { evse_name } = matchedData(req);
    const evse = db.updateEvseName(cp.id, Number(req.params.evseId), evse_name ?? null);
    if (!evse) return res.status(404).json({ error: 'ERR_EVSE_NOT_FOUND' });
    res.json(evse);
  }
);

// ── Configuration de la borne ──
router.get(
  '/chargepoints/:id/config',
  requireRole('admin'),
  ...validateSchema(schema.IdParam),
  (req, res) => {
    const cp = db.getChargepointById(Number(req.params.id));
    if (!cp) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });
    if (cp.ocpp_version === '2.0.1') return res.json(db.getChargepointVariables(cp.id));
    res.json(db.getChargepointConfig(cp.id));
  }
);

router.post(
  '/chargepoints/:id/config/refresh',
  requireRole('admin'),
  ...validateSchema(schema.IdParam),
  async (req, res) => {
    const cp = db.getChargepointById(Number(req.params.id));
    if (!cp) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });

    const client = getConnectedClients().get(cp.identity);
    if (!client) return res.status(400).json({ error: 'ERR_CHARGEPOINT_OFFLINE' });

    if (client.protocol === 'ocpp2.0.1') {
      try {
        const result = await callClient(cp.identity, 'GetBaseReport', {
          requestId: Math.floor(Date.now() / 1000) % 2147483647,
          reportBase: 'FullInventory',
        });
        return res.json({ result, config: db.getChargepointVariables(cp.id) });
      } catch (e) {
        return errorResponse(res, 500, e.message);
      }
    }

    try {
      const result = await callClient(cp.identity, 'GetConfiguration', {});
      return res.json({ result, config: db.getChargepointConfig(cp.id) });
    } catch (e) {
      logger.warn(
        `[ConfigRefresh] ${cp.identity} GetConfiguration: ${e.message} — falling back to paginated`
      );

      let maxKeys = 20;
      try {
        const r = await callClient(cp.identity, 'GetConfiguration', {
          key: ['GetConfigurationMaxKeys'],
        });
        const parsed = parseInt(r?.configurationKey?.[0]?.value, 10);
        if (parsed > 0) maxKeys = parsed;
      } catch (e2) {
        logger.warn(
          `[ConfigRefresh] ${cp.identity} GetConfigurationMaxKeys: ${e2.message} — using default ${maxKeys}`
        );
      }

      let anySuccess = false;
      for (let i = 0; i < OCPP16_STANDARD_KEYS.length; i += maxKeys) {
        const chunk = OCPP16_STANDARD_KEYS.slice(i, i + maxKeys);
        try {
          await callClient(cp.identity, 'GetConfiguration', { key: chunk });
          anySuccess = true;
        } catch (e2) {
          logger.warn(
            `[ConfigRefresh] ${cp.identity} chunk [${i}..${i + maxKeys - 1}]: ${e2.message}`
          );
        }
      }
      if (!anySuccess) {
        return errorResponse(res, 500, 'ERR_GETCONFIGURATION_FAILED');
      }
    }
    res.json({ config: db.getChargepointConfig(cp.id) });
  }
);

router.post(
  '/chargepoints/:id/config/get-key',
  requireRole('admin'),
  ...validateSchema(schema.IdParam),
  async (req, res) => {
    const key = typeof req.body?.key === 'string' ? req.body.key.trim() : '';
    if (!key) return res.status(400).json({ error: 'ERR_KEY_REQUIRED' });

    const cp = db.getChargepointById(Number(req.params.id));
    if (!cp) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });

    const client = getConnectedClients().get(cp.identity);
    if (!client) return res.status(400).json({ error: 'ERR_CHARGEPOINT_OFFLINE' });

    if (client.protocol === 'ocpp2.0.1') {
      const dotIdx = key.indexOf('.');
      if (dotIdx === -1) return res.status(400).json({ error: 'ERR_INVALID_KEY_FORMAT' });
      const component = key.slice(0, dotIdx);
      const variable = key.slice(dotIdx + 1);
      try {
        const result = await callClient(cp.identity, 'GetVariables', {
          getVariableData: [
            {
              component: { name: component },
              variable: { name: variable },
              attributeType: 'Actual',
            },
          ],
        });
        const r = result?.getVariableResult?.[0];
        const found = r?.attributeStatus === 'Accepted';
        return res.json({
          found,
          entry: found ? { key, value: r.attributeValue ?? '' } : null,
          unknown: found ? [] : [key],
        });
      } catch (e) {
        return errorResponse(res, 500, e.message);
      }
    }

    try {
      const result = await callClient(cp.identity, 'GetConfiguration', { key: [key] });
      const found = Array.isArray(result?.configurationKey) && result.configurationKey.length > 0;
      res.json({
        found,
        entry: found ? result.configurationKey[0] : null,
        unknown: result?.unknownKey ?? [],
      });
    } catch (e) {
      errorResponse(res, 500, e.message);
    }
  }
);

router.put(
  '/chargepoints/:id/config/:key',
  requireRole('admin'),
  ...validateSchema(schema.IdParam, schema.ChargepointConfigUpdate),
  async (req, res) => {
    const cp = db.getChargepointById(Number(req.params.id));
    if (!cp) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });

    const client = getConnectedClients().get(cp.identity);
    if (!client) return res.status(400).json({ error: 'ERR_CHARGEPOINT_OFFLINE' });

    const key = req.params.key;
    const value = req.body.value;

    if (value === undefined || value === null) {
      return res.status(400).json({ error: 'ERR_VALUE_REQUIRED' });
    }

    if (client.protocol === 'ocpp2.0.1') {
      try {
        const dotIdx = key.indexOf('.');
        if (dotIdx === -1) return res.status(400).json({ error: 'ERR_INVALID_KEY_FORMAT' });
        const component = key.slice(0, dotIdx);
        const variable = key.slice(dotIdx + 1);
        const GLOBAL_ONLY_VARS_201 = [
          { component: 'OCPPCommCtrlr', variable: 'HeartbeatInterval' },
        ];
        if (GLOBAL_ONLY_VARS_201.some((v) => v.component === component && v.variable === variable))
          return res.status(400).json({ error: 'ERR_KEY_NOT_OVERRIDABLE' });
        const result = await callClient(cp.identity, 'SetVariables', {
          setVariableData: [
            {
              component: { name: component },
              variable: { name: variable },
              attributeType: 'Actual',
              attributeValue: String(value),
            },
          ],
        });
        // Le CSMS ne retient la valeur que si la borne l'a acceptée (attributeStatus :
        // Accepted | RebootRequired ; sinon Rejected, UnknownComponent, UnknownVariable,
        // NotSupportedAttributeType) — comme pour ChangeConfiguration en 1.6
        const attributeStatus = result?.setVariableResult?.[0]?.attributeStatus;
        if (attributeStatus === 'Accepted' || attributeStatus === 'RebootRequired') {
          db.upsertChargepointVariable(cp.id, component, variable, 'Actual', String(value));
        }
        return res.json({ result, status: attributeStatus ?? 'Rejected' });
      } catch (e) {
        return errorResponse(res, 500, e.message);
      }
    }

    const GLOBAL_ONLY_KEYS = ['HeartbeatInterval'];
    if (GLOBAL_ONLY_KEYS.includes(key)) {
      return res.status(400).json({ error: 'ERR_KEY_NOT_OVERRIDABLE' });
    }

    try {
      const result = await callClient(cp.identity, 'ChangeConfiguration', {
        key,
        value: String(value),
      });

      if (result.status === 'Accepted' || result.status === 'RebootRequired') {
        const existing = db.getChargepointConfigByKey(cp.id, key);
        db.upsertChargepointConfig(
          cp.id,
          key,
          String(value),
          false,
          existing?.is_override ?? false
        );
      }

      res.json({ result, status: result.status });
    } catch (e) {
      errorResponse(res, 500, e.message);
    }
  }
);

router.patch(
  '/chargepoints/:id/config/:key/override',
  requireRole('admin'),
  ...validateSchema(schema.IdParam),
  (req, res) => {
    const cp = db.getChargepointById(Number(req.params.id));
    if (!cp) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });
    const key = req.params.key;
    const isOverride = req.body.is_override === true;

    if (cp.ocpp_version === '2.0.1') {
      const dotIdx = key.indexOf('.');
      if (dotIdx === -1) return res.status(400).json({ error: 'ERR_INVALID_KEY_FORMAT' });
      const component = key.slice(0, dotIdx);
      const variable = key.slice(dotIdx + 1);
      const GLOBAL_ONLY = [{ component: 'OCPPCommCtrlr', variable: 'HeartbeatInterval' }];
      if (GLOBAL_ONLY.some((v) => v.component === component && v.variable === variable))
        return res.status(400).json({ error: 'ERR_KEY_NOT_OVERRIDABLE' });
      const existing = db.getChargepointVariableByKey(cp.id, component, variable, 'Actual');
      if (!existing) return res.status(404).json({ error: 'ERR_CONFIG_KEY_NOT_FOUND' });
      db.setChargepointVariableOverride(cp.id, component, variable, 'Actual', isOverride);
      return res.json({ ok: true });
    }

    const existing = db.getChargepointConfigByKey(cp.id, key);
    if (!existing) return res.status(404).json({ error: 'ERR_CONFIG_KEY_NOT_FOUND' });
    db.setChargepointConfigOverride(cp.id, key, isOverride);
    res.json({ ok: true });
  }
);

// ══════════════════════════════════════
//  INIT CONFIG (chargepoint defaults)
// ══════════════════════════════════════
router.get('/init-config', requireRole('admin'), (req, res) => {
  res.json(db.getInitialChargepointConfig());
});

router.post(
  '/init-config',
  requireRole('admin'),
  ...validateSchema(schema.InitConfig),
  (req, res) => {
    const { key, value } = matchedData(req);
    try {
      const result = db.createInitialChargepointConfig(key, value, false);
      res.json({ id: result.lastInsertRowid });
    } catch (e) {
      if (e.message?.includes('UNIQUE')) {
        return errorResponse(res, 409, 'INIT_CONFIG_KEY_EXISTS');
      }
      errorResponse(res, 500, e.message);
    }
  }
);

router.put(
  '/init-config/:id',
  requireRole('admin'),
  ...validateSchema(schema.IdParam, schema.InitConfigUpdate),
  (req, res) => {
    const { id } = req.params;
    const data = matchedData(req, { locations: ['body'] });
    db.updateInitialChargepointConfig(Number(id), data);
    res.json({ ok: true });
  }
);

router.delete(
  '/init-config/:id',
  requireRole('admin'),
  ...validateSchema(schema.IdParam),
  (req, res) => {
    db.deleteInitialChargepointConfig(Number(req.params.id));
    res.json({ ok: true });
  }
);

// ── Init-config variables OCPP 2.0.1 (CRUD) ──
router.get('/init-config/variables', requireRole('admin'), (req, res) => {
  res.json(db.getInitialChargepointVariables());
});

router.post(
  '/init-config/variables',
  requireRole('admin'),
  ...validateSchema(schema.InitVariable),
  (req, res) => {
    const { component, variable, attribute, value, enabled, instance } = matchedData(req);
    try {
      const result = db.createInitialChargepointVariable(
        component,
        variable,
        attribute || 'Actual',
        value,
        enabled ?? false,
        instance || ''
      );
      res.json({ id: result.lastInsertRowid });
    } catch (e) {
      if (e.message?.includes('UNIQUE')) {
        return errorResponse(res, 409, 'INIT_VARIABLE_EXISTS');
      }
      errorResponse(res, 500, e.message);
    }
  }
);

router.put(
  '/init-config/variables/:id',
  requireRole('admin'),
  ...validateSchema(schema.IdParam, schema.InitVariableUpdate),
  (req, res) => {
    const { id } = req.params;
    const data = matchedData(req, { locations: ['body'] });
    db.updateInitialChargepointVariable(Number(id), data);
    res.json({ ok: true });
  }
);

const GLOBAL_ONLY_VARS_201 = [{ component: 'OCPPCommCtrlr', variable: 'HeartbeatInterval' }];

router.delete(
  '/init-config/variables/:id',
  requireRole('admin'),
  ...validateSchema(schema.IdParam),
  (req, res) => {
    const row = db.getInitialChargepointVariables().find((v) => v.id === Number(req.params.id));
    if (
      row &&
      GLOBAL_ONLY_VARS_201.some((g) => g.component === row.component && g.variable === row.variable)
    ) {
      return errorResponse(res, 400, 'ERR_VAR_NOT_DELETABLE');
    }
    db.deleteInitialChargepointVariable(Number(req.params.id));
    res.json({ ok: true });
  }
);

router.post('/init-config/variables/cascade-all', requireRole('admin'), async (req, res) => {
  const vars = db.getEnabledInitialChargepointVariables();
  const chargepoints = db.getAllChargepoints().filter((cp) => cp.ocpp_version === '2.0.1');
  const clients = getConnectedClients();

  const applied = [];
  const queued = [];
  const skipped = [];
  const errors = [];

  for (const cp of chargepoints) {
    const isOnline = clients.has(cp.identity);
    let cpQueued = false;

    for (const v of vars) {
      // Variable verrouillée (override) sur cette borne : la valeur globale ne l'écrase pas
      // (même règle que pour OCPP 1.6)
      const existing = db.getChargepointVariableByKey(
        cp.id,
        v.component,
        v.variable,
        v.attribute || 'Actual',
        v.instance || ''
      );
      if (existing?.is_override) {
        skipped.push({
          identity: cp.identity,
          key: `${v.component}.${v.variable}`,
          reason: 'override',
        });
        continue;
      }
      // La borne a déjà la bonne valeur : rien à envoyer (même règle que pour OCPP 1.6)
      if (existing?.value === v.value) continue;
      if (isOnline) {
        try {
          const result = await callClient(cp.identity, 'SetVariables', {
            setVariableData: [buildSetVariableData(v)],
          });
          const setResult = result?.setVariableResult?.[0];
          if (
            setResult?.attributeStatus === 'Accepted' ||
            setResult?.attributeStatus === 'RebootRequired'
          ) {
            db.upsertChargepointVariable(
              cp.id,
              v.component,
              v.variable,
              v.attribute || 'Actual',
              v.value,
              0,
              v.instance || ''
            );
            applied.push({ identity: cp.identity, key: `${v.component}.${v.variable}` });
          } else {
            errors.push({
              identity: cp.identity,
              key: `${v.component}.${v.variable}`,
              reason: setResult?.attributeStatus,
            });
          }
        } catch (e) {
          errors.push({
            identity: cp.identity,
            key: `${v.component}.${v.variable}`,
            reason: e.message,
          });
        }
      } else if (!cpQueued) {
        db.resetChargepointInitialized(cp.id);
        queued.push({ identity: cp.identity });
        cpQueued = true;
      }
    }
  }

  res.json({ applied, queued, skipped, errors });
});

router.post(
  '/init-config/chargepoint/:id/apply',
  requireRole('admin'),
  ...validateSchema(schema.IdParam),
  async (req, res) => {
    const cp = db.getChargepointById(Number(req.params.id));
    if (!cp) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });

    const client = getConnectedClients().get(cp.identity);
    if (!client) return res.status(400).json({ error: 'ERR_CHARGEPOINT_OFFLINE' });

    if (cp.ocpp_version === '2.0.1') {
      const vars = db.getEnabledInitialChargepointVariables();
      for (const v of vars) {
        // Variable verrouillée (override) : on ne touche pas (même règle que pour OCPP 1.6)
        if (
          db.getChargepointVariableByKey(
            cp.id,
            v.component,
            v.variable,
            v.attribute || 'Actual',
            v.instance || ''
          )?.is_override
        ) {
          continue;
        }
        try {
          const result = await callClient(cp.identity, 'SetVariables', {
            setVariableData: [buildSetVariableData(v)],
          });
          const setResult = result?.setVariableResult?.[0];
          if (
            setResult?.attributeStatus === 'Accepted' ||
            setResult?.attributeStatus === 'RebootRequired'
          ) {
            db.upsertChargepointVariable(
              cp.id,
              v.component,
              v.variable,
              v.attribute || 'Actual',
              v.value,
              0,
              v.instance || ''
            );
          }
        } catch (e) {
          logger.warn(
            `[InitSeq] ${cp.identity} SetVariables ${v.component}.${v.variable}: ${e.message}`
          );
        }
      }
      return res.json({ ok: true });
    }

    const globals = db.getEnabledInitialChargepointConfig();
    for (const cfg of globals) {
      const current = db.getChargepointConfigByKey(cp.id, cfg.key);
      if (current?.is_override) continue; // override admin, on ne touche pas
      try {
        const result = await callClient(cp.identity, 'ChangeConfiguration', {
          key: cfg.key,
          value: cfg.value,
        });
        if (result?.status === 'Accepted' || result?.status === 'RebootRequired') {
          db.upsertChargepointConfig(cp.id, cfg.key, cfg.value, false);
        }
      } catch (e) {
        logger.warn(`[InitSeq] ${cp.identity} ChangeConfiguration ${cfg.key}: ${e.message}`);
      }
    }
    // La branche 1.6 ne répondait jamais (requête pendante jusqu'au timeout client)
    return res.json({ ok: true });
  }
);

router.post('/init-config/cascade-all', requireRole('admin'), async (req, res) => {
  const configs = db.getEnabledInitialChargepointConfig();
  // Clés de configuration 1.6 (ChangeConfiguration) : les bornes 2.0.1 ont leurs propres
  // variables (/init-config/variables/cascade-all) — ChangeConfiguration n'existe pas en 2.0.1
  const chargepoints = db.getAllChargepoints().filter((cp) => cp.ocpp_version !== '2.0.1');
  const clients = getConnectedClients();

  const applied = [];
  const queued = [];
  const skipped = [];
  const errors = [];

  for (const cp of chargepoints) {
    const isOnline = clients.has(cp.identity);
    let cpQueued = false;

    for (const cfg of configs) {
      const current = db.getChargepointConfigByKey(cp.id, cfg.key);
      if (current?.is_override) {
        skipped.push({ identity: cp.identity, key: cfg.key, reason: 'override' });
        continue;
      }
      if (current?.value === cfg.value) continue;

      if (isOnline) {
        try {
          const result = await callClient(cp.identity, 'ChangeConfiguration', {
            key: cfg.key,
            value: cfg.value,
          });
          if (result?.status === 'Accepted' || result?.status === 'RebootRequired') {
            db.upsertChargepointConfig(cp.id, cfg.key, cfg.value, false, false);
            applied.push({ identity: cp.identity, key: cfg.key });
          } else {
            errors.push({ identity: cp.identity, key: cfg.key, reason: result?.status });
          }
        } catch (e) {
          errors.push({ identity: cp.identity, key: cfg.key, reason: e.message });
        }
      } else if (!cpQueued) {
        db.resetChargepointInitialized(cp.id);
        queued.push({ identity: cp.identity });
        cpQueued = true;
      }
    }
  }

  res.json({ applied, queued, skipped, errors });
});

router.post(
  '/chargepoints/:id/reinitialize',
  requireRole('admin'),
  ...validateSchema(schema.IdParam),
  (req, res) => {
    const cp = db.getChargepointById(Number(req.params.id));
    if (!cp) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });
    db.resetChargepointInitialized(cp.id);
    res.json({ ok: true });
  }
);

// ══════════════════════════════════════
//  TRANSACTIONS
// ══════════════════════════════════════
router.get(
  '/transactions',
  requireManager,
  ...validateSchema(schema.TransactionsQuery),
  (req, res) => {
    const filters = {};
    if (req.query.chargepoint_id) filters.chargepoint_id = Number(req.query.chargepoint_id);
    if (req.query.site_id) filters.site_id = Number(req.query.site_id);
    if (req.query.status) filters.status = req.query.status;
    if (req.query.category) filters.category = req.query.category;
    if (req.query.from) filters.from = req.query.from;
    if (req.query.to) filters.to = req.query.to;
    if (req.query.limit === 'all') {
      filters.limit = 999999;
      filters.offset = 0;
    } else {
      const { limit, offset } = parsePagination(req);
      filters.limit = limit;
      filters.offset = offset;
    }

    const user = req.user;
    if (user.role !== 'admin') {
      const siteIds = getUserManagedSiteIds(req);
      if (siteIds && siteIds.length > 0) {
        filters.site_ids = siteIds;
      } else if (siteIds && siteIds.length === 0) {
        return res.json({
          data: [],
          total: 0,
          stats: { totalEnergy: 0, activeCount: 0, totalMinutes: 0, costByCurrency: [] },
        });
      }
    }

    res.json(db.getTransactions(filters));
  }
);

router.get(
  '/transactions/csv',
  requireManager,
  ...validateSchema(schema.TransactionsQuery),
  (req, res) => {
    const filters = {};
    if (req.query.chargepoint_id) filters.chargepoint_id = Number(req.query.chargepoint_id);
    if (req.query.site_id) filters.site_id = Number(req.query.site_id);
    if (req.query.status) filters.status = req.query.status;
    if (req.query.category) filters.category = req.query.category;
    if (req.query.from) filters.from = req.query.from;
    if (req.query.to) filters.to = req.query.to;
    // Export des sessions d'un salarié avant la suppression de son compte (admin)
    if (req.query.user_id && req.user.role === 'admin') filters.user_id = Number(req.query.user_id);

    const user = req.user;
    if (user.role !== 'admin') {
      const siteIds = getUserManagedSiteIds(req);
      if (siteIds && siteIds.length > 0) {
        filters.site_ids = siteIds;
      } else if (siteIds && siteIds.length === 0) {
        return res.status(403).json({ error: 'ERR_NO_AUTHORIZED_SITE' });
      }
    }

    const transactions = db.getTransactions(filters);
    const csv = buildTransactionsCsv(transactions, {
      withUser: true,
      lng: req.user.langue || 'fr',
    });
    const filename = `transactions-${new Date().toISOString().slice(0, 10)}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csv);
  }
);

// Export « remboursement » : sessions des badges d'une catégorie (pro par défaut),
// agrégées par site puis par salarié
router.get(
  '/transactions/reimbursement/csv',
  requireManager,
  ...validateSchema(schema.ReimbursementQuery),
  (req, res) => {
    const filters = { category: req.query.category || 'pro' };
    if (req.query.site_id) filters.site_id = Number(req.query.site_id);
    if (req.query.from) filters.from = req.query.from;
    if (req.query.to) filters.to = req.query.to;

    if (req.user.role !== 'admin') {
      const siteIds = getUserManagedSiteIds(req);
      if (siteIds && siteIds.length > 0) {
        filters.site_ids = siteIds;
      } else if (siteIds && siteIds.length === 0) {
        return res.status(403).json({ error: 'ERR_NO_AUTHORIZED_SITE' });
      }
    }

    // Corrections saisies pendant la période sur des sessions antérieures (déjà exportées)
    const csv = buildReimbursementCsv(db.getReimbursementReport(filters), {
      lng: req.user.langue || 'fr',
      adjustments: db.getReimbursementAdjustments(filters),
    });
    const filename = `remboursement-${filters.category}-${new Date().toISOString().slice(0, 10)}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csv);
  }
);

// ══════════════════════════════════════
//  TRANSACTION DETAIL (métadonnées)
// ══════════════════════════════════════
// Admin, manager du site où la session a eu lieu (site figé au démarrage), ou titulaire du badge
function canViewTransaction(req, tx) {
  if (req.user.role === 'admin') return true;
  if (tx.tag_user_id != null && tx.tag_user_id === req.user.id) return true;
  const managedIds = getUserManagedSiteIds(req);
  return !!(tx.site_id && managedIds && managedIds.includes(tx.site_id));
}

// :id = identifiant interne de la transaction (transactions.id) : le transaction_id OCPP n'est
// unique que pour une borne (2.0.1 : généré par la borne), il ne peut pas servir de clé d'URL
router.get('/transactions/:id', requireAuth, ...validateSchema(schema.IdParam), (req, res) => {
  const tx = db.getTransactionFullById(Number(req.params.id));
  if (!tx) return res.status(404).json({ error: 'Not found' });
  if (!canViewTransaction(req, tx)) return res.status(403).json({ error: 'ERR_ACCESS_DENIED' });
  res.json({
    ...tx,
    corrections: db.getTransactionCorrections(tx.id),
    can_correct: canCorrectTransaction(req, tx),
  });
});

// Correction du badge d'une session : admin, ou manager du site de la session (site figé au
// démarrage), y compris sur ses propres sessions. Jamais une session refusée, ni sur un site
// archivé. Le coût et les index ne changent pas.
function canCorrectTransaction(req, tx) {
  if (!tx || !['Completed', 'Active'].includes(tx.status) || !tx.site_id) return false;
  const site = db.getSiteById(tx.site_id);
  if (!site || site.archived_at) return false;
  if (req.user.role === 'admin') return true;
  const managedIds = getUserManagedSiteIds(req);
  return !!(managedIds && managedIds.includes(tx.site_id));
}

// Badges du site de la session ; un gestionnaire n'y voit que ceux de son périmètre (mêmes règles
// que la page Badges : badges globaux des salariés dont tous les sites sont les siens)
function badgeCandidates(req, tx) {
  const ctx = idTagPolicyContext(req);
  return db
    .getBadgeCorrectionCandidates(tx.site_id)
    .filter((t) => !isGeneratedTag(t.id_tag))
    .filter((t) => ctx.isAdmin || canAccessIdTag(ctx, t, db.getUserScope(t.user_id)));
}

router.get(
  '/transactions/:id/badge-candidates',
  requireManager,
  ...validateSchema(schema.IdParam),
  (req, res) => {
    const tx = db.getTransactionById(Number(req.params.id));
    if (!tx) return res.status(404).json({ error: 'Not found' });
    if (!canCorrectTransaction(req, tx)) {
      return res.status(403).json({ error: 'ERR_TRANSACTION_NOT_CORRECTABLE' });
    }
    res.json(badgeCandidates(req, tx));
  }
);

router.post(
  '/transactions/:id/badge-correction',
  requireManager,
  ...validateSchema(schema.IdParam, schema.BadgeCorrection),
  (req, res) => {
    const result = validationResult(req);
    if (!result.isEmpty()) {
      return res.status(400).json({ error: result.array().map((e) => e.msg) });
    }
    const data = matchedData(req);
    const tx = db.getTransactionById(Number(req.params.id));
    if (!tx) return res.status(404).json({ error: 'Not found' });
    if (!canCorrectTransaction(req, tx)) {
      return res.status(403).json({ error: 'ERR_TRANSACTION_NOT_CORRECTABLE' });
    }
    // Uniquement un badge enregistré pour le site de la session
    const tag = badgeCandidates(req, tx).find((t) => t.id === data.id_tag_id);
    if (!tag) return res.status(400).json({ error: 'ERR_CORRECTION_TAG_NOT_ALLOWED' });
    if (
      tag.id_tag === tx.id_tag &&
      (tag.user_id ?? null) === (tx.user_id ?? null) &&
      tag.category === tx.tag_category
    ) {
      return res.status(400).json({ error: 'ERR_CORRECTION_NO_CHANGE' });
    }
    const updated = db.correctTransactionBadge(tx.id, tag, {
      authorId: req.user.id,
      authorName: req.user.shortname || req.user.useremail,
      reason: data.reason,
    });
    logger.info(
      `Transaction #${tx.id} badge corrected by ${req.user.useremail}: ${tx.id_tag} -> ${tag.id_tag}`
    );
    res.json({ transaction: updated, corrections: db.getTransactionCorrections(tx.id) });
  }
);

// Clôture manuelle d'une transaction restée active en base alors que la borne ne la
// renverra jamais (borne hors service, file hors ligne perdue…). Rien n'est envoyé à la borne :
// ce n'est pas un arrêt de charge. Clôture closed_by = server, avec le dernier relevé connu :
// un arrêt réel envoyé plus tard par la borne corrige encore la session.
router.post(
  '/transactions/:id/close',
  requireManager,
  ...validateSchema(schema.IdParam),
  (req, res) => {
    const tx = db.getTransactionById(Number(req.params.id));
    if (!tx) return res.status(404).json({ error: 'Not found' });
    const cp = db.getChargepointById(tx.chargepoint_id);
    if (!cp) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });

    if (req.user.role !== 'admin') {
      const managedIds = getUserManagedSiteIds(req);
      if (managedIds !== null && !managedIds.includes(cp.site_id)) {
        return res.status(403).json({ error: 'ERR_SITE_NOT_MANAGED' });
      }
    }

    const { tx: closedTx, closed } = db.closeTransactionManually(tx.id);
    if (!closed) return res.status(409).json({ error: 'ERR_TRANSACTION_NOT_ACTIVE' });

    logger.info(
      `Transaction ${tx.transaction_id} on ${cp.identity} closed manually by ${req.user.useremail}`
    );
    broadcast(
      'transaction_stop',
      { identity: cp.identity, transactionId: tx.transaction_id, reason: 'Other' },
      cp.site_id ?? null
    );
    res.json({ transaction: closedTx });
  }
);

// ══════════════════════════════════════
//  TRANSACTION VALUES (graphiques)
// ══════════════════════════════════════
router.get(
  '/transactions/:id/values',
  requireAuth,
  ...validateSchema(schema.IdParam),
  (req, res) => {
    const tx = db.getTransactionFullById(Number(req.params.id));
    if (!tx) return res.status(404).json({ error: 'Not found' });
    if (!canViewTransaction(req, tx)) {
      return res.status(403).json({ error: 'ERR_ACCESS_DENIED' });
    }
    const values = db.getTransactionValues(tx.chargepoint_id, tx.transaction_id);

    const energie = withSessionBounds(
      sessionEnergyEntries(values && values.energie, tx.cost_details),
      tx
    );

    if (!values)
      return res.json({
        energie,
        courant: [],
        soc: [],
        temperature: [],
        tension: [],
        frequence: [],
      });
    res.json({
      energie,
      courant: values.courant ? JSON.parse(values.courant) : [],
      soc: values.soc ? JSON.parse(values.soc) : [],
      temperature: values.temperature ? JSON.parse(values.temperature) : [],
      tension: values.tension ? JSON.parse(values.tension) : [],
      frequence: values.frequence ? JSON.parse(values.frequence) : [],
    });
  }
);

// ══════════════════════════════════════
//  OCPP MESSAGES
// ══════════════════════════════════════
router.get(
  '/ocpp-messages',
  requireManager,
  ...validateSchema(schema.OcppMessagesQuery),
  (req, res) => {
    const filters = {};
    if (req.query.chargepoint_id) filters.chargepoint_id = Number(req.query.chargepoint_id);
    if (req.query.origin) filters.origin = req.query.origin;
    if (req.query.message_type) filters.message_type = req.query.message_type;
    if (req.query.action)
      filters.actions = Array.isArray(req.query.action) ? req.query.action : [req.query.action];
    if (req.query.date_from) filters.date_from = req.query.date_from;
    if (req.query.date_to) filters.date_to = req.query.date_to;

    // Empêcher un manager de voir tous les messages hors de ses sites
    if (req.user.role !== 'admin') {
      const siteIds = getUserManagedSiteIds(req);
      if (siteIds && siteIds.length > 0) {
        filters.site_ids = siteIds;
      } else if (siteIds && siteIds.length === 0) {
        return res.json([]);
      }
    }

    res.json(db.getOcppMessages(filters));
  }
);

router.delete(
  '/ocpp-messages',
  requireRole('admin'),
  ...validateSchema(schema.OcppMessagesQuery),
  (req, res) => {
    const deleted = db.clearOcppMessages(
      req.query.chargepoint_id ? Number(req.query.chargepoint_id) : null,
      req.query.before || null
    );
    res.json({ deleted });
  }
);

router.get(
  '/ocpp-messages/csv',
  requireManager,
  ...validateSchema(schema.OcppMessagesQuery),
  (req, res) => {
    const filters = {};
    if (req.query.chargepoint_id) filters.chargepoint_id = Number(req.query.chargepoint_id);
    if (req.query.origin) filters.origin = req.query.origin;
    if (req.query.message_type) filters.message_type = req.query.message_type;
    if (req.query.action)
      filters.actions = Array.isArray(req.query.action) ? req.query.action : [req.query.action];
    if (req.query.date_from) filters.date_from = req.query.date_from;
    if (req.query.date_to) filters.date_to = req.query.date_to;

    if (req.user.role !== 'admin') {
      const siteIds = getUserManagedSiteIds(req);
      if (siteIds && siteIds.length > 0) {
        filters.site_ids = siteIds;
      } else if (siteIds && siteIds.length === 0) {
        return res.json([]);
      }
    }

    const messages = db.getOcppMessages(filters);
    const lng = req.user.langue || 'fr';
    const headers = [
      trad('csvExportTitle.log_timestamp', { lng }),
      trad('csvExportTitle.chargepoint', { lng }),
      trad('csvExportTitle.log_origin', { lng }),
      trad('csvExportTitle.log_message_type', { lng }),
      trad('csvExportTitle.log_action', { lng }),
      trad('csvExportTitle.log_payload', { lng }),
    ];
    const csvRows = [headers.join(';')];
    for (const m of messages) {
      // Action et payload viennent de la borne : formules neutralisées (injection CSV)
      const row = [
        m.timestamp || '',
        m.chargepoint_identity || '',
        m.origin || '',
        m.message_type || '',
        m.action || '',
        m.payload || '',
      ].map(csvCell);
      csvRows.push(row.join(';'));
    }

    const csv = '﻿' + csvRows.join('\r\n');
    const cpIdentity = req.query.chargepoint_id
      ? messages[0]?.chargepoint_identity || req.query.chargepoint_id
      : 'all';
    const filename = `logs-${cpIdentity}-${new Date().toISOString().slice(0, 10)}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csv);
  }
);

// ══════════════════════════════════════
//  ID TAGS
// ══════════════════════════════════════
// Contexte des droits sur les badges (voir idTagPolicy.js)
function idTagPolicyContext(req) {
  return { isAdmin: req.user.role === 'admin', managedSiteIds: getUserManagedSiteIds(req) || [] };
}

// Badges générés par le CSMS (ADMIN, MGR-x, WEB-x) : ni modifiés ni supprimés à la main
function generatedTagError(idTag, action) {
  if (!isGeneratedTag(idTag)) return null;
  return action === 'delete' ? 'ERR_AUTOTAG_NO_DELETE' : 'ERR_AUTOTAG_READONLY';
}

router.get('/id-tags', requireManager, (req, res) => {
  const ctx = idTagPolicyContext(req);
  const conflicts = new Set(db.getIdTagScopeConflictCodes());
  const tags = db
    .getAllIdTags()
    .map((t) => ({
      ...t,
      can_manage: !isGeneratedTag(t.id_tag) && canAccessIdTag(ctx, t, db.getUserScope(t.user_id)),
      scope_conflict: conflicts.has(t.id_tag),
    }))
    // Un gestionnaire ne voit que les badges qu'il gère (badges de ses sites, badges globaux de
    // ses salariés) et les badges générés de ses sites
    .filter(
      (t) => ctx.isAdmin || t.can_manage || (t.site_id && ctx.managedSiteIds.includes(t.site_id))
    );
  res.json(tags);
});

// Titulaires possibles d'un badge : tous les utilisateurs pour l'admin, les salariés de ses
// sites pour un gestionnaire. global_allowed : un badge global peut lui être rattaché
router.get('/id-tags/assignable-users', requireManager, (req, res) => {
  const ctx = idTagPolicyContext(req);
  const users = db.getUsersWithSites(ctx.isAdmin ? null : ctx.managedSiteIds);
  res.json(
    users
      .filter((u) => ctx.isAdmin || u.role !== 'admin')
      .map((u) => ({
        id: u.id,
        name: u.shortname || u.useremail,
        site_ids: u.site_ids,
        global_allowed: canOwnGlobalTag(ctx, { role: u.role, site_ids: u.site_ids }),
      }))
  );
});

router.get('/id-tags/:id', requireManager, ...validateSchema(schema.IdParam), (req, res) => {
  const tag = db.getIdTagById(Number(req.params.id));
  if (!tag) return res.status(404).json({ error: 'ERR_TAG_NOT_FOUND' });
  if (!canAccessIdTag(idTagPolicyContext(req), tag, db.getUserScope(tag.user_id))) {
    return res.status(403).json({ error: 'ERR_SITE_NOT_MANAGED' });
  }
  res.json(tag);
});

router.post('/id-tags', requireManager, checkSchema(schema.IdTag), (req, res) => {
  const result = validationResult(req);
  if (!result.isEmpty()) {
    return res.status(400).json({ error: result.array().map((e) => e.msg) });
  }
  const data = matchedData(req);
  // Préfixes réservés aux badges générés (ADMIN, MGR-, WEB-)
  if (isGeneratedTag(data.id_tag)) return res.status(400).json({ error: 'ERR_TAG_RESERVED' });
  const next = { site_id: data.site_id || null, user_id: data.user_id ?? null };
  if (siteArchivedError(res, next.site_id)) return;
  const denied = idTagWriteError(idTagPolicyContext(req), next, db.getUserScope(next.user_id));
  if (denied) {
    return res.status(denied === 'ERR_SITE_REQUIRED' ? 400 : 403).json({ error: denied });
  }
  // Un code est soit global, soit limité à des sites : jamais les deux, ni deux fois le même site
  if (db.hasIdTagScopeConflict(data.id_tag, next.site_id)) {
    return res.status(400).json({ error: 'ERR_TAG_ALREADY_EXISTS' });
  }
  try {
    const tag = db.createIdTag(
      data.id_tag,
      next.user_id,
      next.site_id,
      data.description,
      data.expiry_date,
      data.active,
      data.token_type,
      null,
      data.category
    );
    res.status(201).json(tag);
  } catch (e) {
    errorResponse(res, 400, e.message);
  }
});

router.put(
  '/id-tags/:id',
  requireManager,
  ...validateSchema(schema.IdParam, schema.IdTag),
  (req, res) => {
    const existing = db.getIdTagById(Number(req.params.id));
    if (!existing) return res.status(404).json({ error: 'ERR_TAG_NOT_FOUND' });
    const generated = generatedTagError(existing.id_tag, 'update');
    if (generated) return res.status(403).json({ error: generated });
    const result = validationResult(req);
    if (!result.isEmpty()) {
      return res.status(400).json({ error: result.array().map((e) => e.msg) });
    }
    const data = matchedData(req);
    // Préserver les valeurs null explicites (matchedData les exclut à cause de optional+nullable)
    if (req.body.site_id === null && data.site_id === undefined) data.site_id = null;
    if (req.body.user_id === null && data.user_id === undefined) data.user_id = null;
    if (req.body.expiry_date === null && data.expiry_date === undefined) data.expiry_date = null;
    // Le code identifie la carte et son historique : il ne change pas (nouvelle carte = nouveau badge)
    if (data.id_tag !== existing.id_tag) {
      return res.status(400).json({ error: 'ERR_TAG_CODE_IMMUTABLE' });
    }
    const next = {
      site_id: data.site_id !== undefined ? data.site_id || null : existing.site_id,
      user_id: data.user_id !== undefined ? data.user_id : existing.user_id,
    };
    if (next.site_id !== existing.site_id && siteArchivedError(res, next.site_id)) return;
    const denied = idTagWriteError(idTagPolicyContext(req), next, db.getUserScope(next.user_id), {
      existing,
      existingOwner: db.getUserScope(existing.user_id),
    });
    if (denied) {
      return res.status(denied === 'ERR_SITE_REQUIRED' ? 400 : 403).json({ error: denied });
    }
    if (
      next.site_id !== existing.site_id &&
      db.hasIdTagScopeConflict(existing.id_tag, next.site_id, existing.id)
    ) {
      return res.status(400).json({ error: 'ERR_TAG_ALREADY_EXISTS' });
    }
    try {
      const tag = db.updateIdTag(existing.id, { ...data, ...next });
      if (!tag) return res.status(404).json({ error: 'ERR_TAG_NOT_FOUND' });
      res.json(tag);
    } catch (e) {
      errorResponse(res, 400, e.message);
    }
  }
);

router.delete('/id-tags/:id', requireManager, ...validateSchema(schema.IdParam), (req, res) => {
  const existing = db.getIdTagById(Number(req.params.id));
  if (!existing) return res.status(404).json({ error: 'ERR_TAG_NOT_FOUND' });
  const generated = generatedTagError(existing.id_tag, 'delete');
  if (generated) return res.status(403).json({ error: generated });
  if (!canAccessIdTag(idTagPolicyContext(req), existing, db.getUserScope(existing.user_id))) {
    return res.status(403).json({ error: 'ERR_SITE_NOT_MANAGED' });
  }
  // Un badge qui a servi reste référencé par l'historique : il se désactive, il ne se supprime pas
  const sessions = db.countIdTagSessions(existing);
  if (sessions > 0) return res.status(409).json({ error: 'ERR_TAG_USED', count: sessions });
  db.deleteIdTag(existing.id);
  res.json({ ok: true });
});

// ══════════════════════════════════════
//  ID TAGS EVENTS (rejets d'autorisation)
// ══════════════════════════════════════
router.get(
  '/id-tags-events',
  requireManager,
  ...validateSchema(schema.IdTagEventsQuery),
  (req, res) => {
    const filters = {};
    if (req.query.chargepoint_id) filters.chargepoint_id = Number(req.query.chargepoint_id);
    if (req.query.id_tag) filters.id_tag = req.query.id_tag;
    if (req.query.status) filters.status = req.query.status;
    const pagination = parsePagination(req);
    filters.limit = pagination.limit;
    // Filtrer par sites gérés
    const siteIds = getUserManagedSiteIds(req);
    if (siteIds !== null) filters.site_ids = siteIds;
    const events = db.getIdTagEvents(filters);
    res.json(events);
  }
);

router.delete(
  '/id-tags-events/:id',
  requireManager,
  ...validateSchema(schema.IdParam),
  (req, res) => {
    const existing = db.getIdTagEventById(Number(req.params.id));
    if (!existing) return res.status(404).json({ error: 'ERR_EVENT_NOT_FOUND' });
    if (req.user.role !== 'admin') {
      const managedSiteIds = getUserManagedSiteIds(req);
      if (
        managedSiteIds !== null &&
        (!existing.site_id || !managedSiteIds.includes(existing.site_id))
      ) {
        return res.status(403).json({ error: 'ERR_SITE_NOT_MANAGED' });
      }
    }
    db.deleteIdTagEvent(existing.id);
    res.json({ ok: true });
  }
);

// ══════════════════════════════════════
//  ERROR EVENTS
// ══════════════════════════════════════
router.get(
  '/error-events',
  requireManager,
  ...validateSchema(schema.ErrorEventsQuery),
  (req, res) => {
    const filters = {};
    if (req.query.chargepoint_id) filters.chargepoint_id = Number(req.query.chargepoint_id);
    if (req.query.site_id) filters.site_id = Number(req.query.site_id);
    if (req.query.event_type) filters.event_type = req.query.event_type;
    if (req.query.level) filters.level = req.query.level;
    if (req.query.ocpp_version) filters.ocpp_version = req.query.ocpp_version;
    if (req.query.from) filters.from = req.query.from;
    if (req.query.to) filters.to = req.query.to;
    if (req.query.limit === 'all') {
      filters.limit = null;
    } else if (req.query.limit) {
      filters.limit = Number(req.query.limit);
    }
    if (req.query.offset) filters.offset = Number(req.query.offset);
    const siteIds = getUserManagedSiteIds(req);
    if (siteIds !== null) filters.site_ids = siteIds;
    res.json(db.getErrorEvents(filters).map(withErrorLevel));
  }
);

router.delete(
  '/error-events/:id',
  requireManager,
  ...validateSchema(schema.IdParam),
  (req, res) => {
    const existing = db.getErrorEventById(Number(req.params.id));
    if (!existing) return res.status(404).json({ error: 'ERR_EVENT_NOT_FOUND' });
    if (req.user.role !== 'admin') {
      const managedSiteIds = getUserManagedSiteIds(req);
      if (
        managedSiteIds !== null &&
        (!existing.site_id || !managedSiteIds.includes(existing.site_id))
      ) {
        return res.status(403).json({ error: 'ERR_SITE_NOT_MANAGED' });
      }
    }
    db.deleteErrorEvent(existing.id);
    res.json({ ok: true });
  }
);

// ══════════════════════════════════════
//  DASHBOARD STATS
// ══════════════════════════════════════
router.get('/dashboard', requireManager, (req, res) => {
  const allCps = db.getAllChargepoints();
  const filtered = filterBySite(req, allCps);
  const connected = filtered.filter((cp) => getConnectedClients().has(cp.identity));
  const siteIds = getUserManagedSiteIds(req);
  const sitesCount = siteIds === null ? db.getAllSites().length : siteIds.length;

  // Filtrer les transactions actives par sites
  const txFilters = { status: 'Active' };
  if (siteIds !== null && siteIds.length > 0) {
    txFilters.site_ids = siteIds;
  }

  // Stats connecteurs
  const connectors = db.getAllConnectorsGrouped(siteIds);
  const connectedIdentities = getConnectedClients();
  const connectorStats = {
    Available: 0,
    Preparing: 0,
    Charging: 0,
    SuspendedEV: 0,
    SuspendedEVSE: 0,
    Finishing: 0,
    Reserved: 0,
    Unavailable: 0,
    Faulted: 0,
    Offline: 0,
    WithError: 0,
  };
  connectors.forEach((c) => {
    const online = connectedIdentities.has(c.chargepoint_identity);
    if (!online) {
      connectorStats.Offline++;
    } else {
      if (c.cnstatus) {
        if (Object.prototype.hasOwnProperty.call(connectorStats, c.cnstatus))
          connectorStats[c.cnstatus]++;
        else connectorStats[c.cnstatus] = 1;
      }
      if (c.error_code && c.error_code !== 'NoError' && c.cnstatus !== 'Faulted')
        connectorStats.WithError++;
    }
  });

  res.json({
    totalChargepoints: filtered.length,
    connectedChargepoints: connected.length,
    totalSites: sitesCount,
    activeTransactions:
      siteIds === null || siteIds.length > 0 ? db.getTransactions(txFilters).length : 0,
    totalConnectors: connectors.length,
    connectorStats,
  });
});

router.get('/dashboard/chart-data', requireManager, (req, res) => {
  const siteIds = getUserManagedSiteIds(req);
  const rawDays = Number(req.query.days);
  const days = isNaN(rawDays) || rawDays < 0 ? 30 : rawDays === 0 ? 0 : Math.min(rawDays, 365);
  res.json(db.getDashboardChartData(siteIds, days));
});

router.get('/dashboard/kpi', requireManager, (req, res) => {
  const siteIds = getUserManagedSiteIds(req);
  const rawDays = Number(req.query.days);
  const days = isNaN(rawDays) || rawDays < 0 ? 30 : rawDays === 0 ? 0 : Math.min(rawDays, 365);
  res.json(db.getChargingKpi(siteIds, days));
});

// ══════════════════════════════════════
//  DASHBOARD UTILISATEUR
// ══════════════════════════════════════
router.get('/user/dashboard', requireAuth, (req, res) => {
  try {
    const stats = db.getUserDashboardStats(req.user.id);
    const connectors = db.getAvailableConnectorsForUser(req.user.id);
    const enriched = connectors.map((c) => ({
      ...c,
      online: getConnectedClients().has(c.chargepoint_identity),
      is_own_transaction: c.active_user_id === req.user.id,
    }));
    const totalCount = enriched.filter((c) => c.site_authorized).length;
    const availableCount = enriched.filter(
      (c) =>
        c.online && c.site_authorized && (c.cnstatus === 'Available' || c.cnstatus === 'Preparing')
    ).length;

    res.json({
      ...stats,
      totalConnectors: totalCount,
      availableConnectors: availableCount,
      connectors: enriched,
    });
  } catch (err) {
    errorResponse(res, 500, err.message);
  }
});

// ══════════════════════════════════════
//  RECHARGE UTILISATEUR (depuis le site web)
// ══════════════════════════════════════

// Récupérer les connecteurs disponibles pour l'utilisateur connecté
router.get('/user/available-connectors', requireAuth, (req, res) => {
  try {
    const connectors = db.getAvailableConnectorsForUser(req.user.id);
    // Enrichir avec l'état online et la détection de transaction propre
    const enriched = connectors.map((c) => ({
      ...c,
      online: getConnectedClients().has(c.chargepoint_identity),
      is_own_transaction: c.active_user_id === req.user.id,
    }));
    res.json(enriched);
  } catch (err) {
    errorResponse(res, 500, err.message);
  }
});

// Borne accessible à l'utilisateur pour un démarrage depuis le site web : { cp } ou { status, error }
function getUserStartChargepoint(req, chargepointId) {
  const cp = db.getChargepointById(Number(chargepointId));
  if (!cp) return { status: 404, error: 'ERR_CHARGEPOINT_NOT_FOUND' };
  // Borne sans site : inactive (voir chargepointPolicy.js)
  if (startBlockReason(cp)) return { status: 409, error: 'ERR_CHARGEPOINT_NO_SITE' };
  // Vérifier que l'utilisateur est autorisé sur le site de la borne (l'admin l'est toujours)
  if (cp.site_id && req.user.role !== 'admin') {
    const userSite = (req.user.sites || []).find((s) => s.site_id === cp.site_id);
    if (!userSite || !userSite.authorized) {
      return { status: 403, error: 'ERR_USER_NOT_AUTHORIZED_IN_SITE' };
    }
  }
  return { cp };
}

function getUserStartTags(req, cp) {
  return db.getUserStartIdTags(req.user.id, cp.site_id, {
    ignoreUserSite: req.user.role === 'admin',
  });
}

// Badge web automatique autorisé sur le site de la borne (réglage du site, admin)
function siteAllowsAutoWebBadge(cp) {
  const site = cp.site_id ? db.getSiteById(cp.site_id) : null;
  return !!site && site.auto_web_badge !== 0;
}

// Badges utilisables par l'utilisateur pour démarrer sur cette borne (choix dans la confirmation
// quand il y en a plusieurs). autoWeb : aucun badge → badge web automatique au démarrage ;
// blocked : des badges, mais aucun valide (expirés, désactivés…) → démarrage refusé ;
// noBadge : aucun badge et badge web automatique interdit sur ce site → démarrage refusé.
router.get(
  '/user/start-charge/id-tags',
  requireAuth,
  ...validateSchema(schema.UserStartChargeIdTagsQuery),
  (req, res) => {
    const { cp, status, error } = getUserStartChargepoint(req, req.query.chargepoint_id);
    if (!cp) return res.status(status).json({ error });
    const { candidates, usable } = getUserStartTags(req, cp);
    const autoWebAllowed = siteAllowsAutoWebBadge(cp);
    res.json({
      idTags: usable,
      autoWeb: candidates === 0 && autoWebAllowed,
      blocked: candidates > 0 && usable.length === 0,
      noBadge: candidates === 0 && !autoWebAllowed,
    });
  }
);

// Démarrer une recharge depuis le site web
router.post(
  '/user/start-charge',
  requireAuth,
  ...validateSchema(schema.UserStartCharge),
  async (req, res) => {
    const { chargepoint_id, connector_id } = req.body;
    const requested = req.body.id_tag || null;

    const { cp, status, error } = getUserStartChargepoint(req, chargepoint_id);
    if (!cp) return res.status(status).json({ error });

    const client = getConnectedClients().get(cp.identity);
    if (!client) return res.status(400).json({ error: 'ERR_CHARGEPOINT_OFFLINE' });

    // Badge du démarrage : un démarrage à distance en attente n'est pas recontrôlé à la réception
    // de la transaction, le badge doit donc être valide ici (actif, non expiré, bon site…).
    const { candidates, usable } = getUserStartTags(req, cp);
    let idTag;
    if (candidates === 0) {
      // Aucun badge pour ce site : badge web automatique lié à l'utilisateur, si le site le permet
      if (!siteAllowsAutoWebBadge(cp)) {
        return res.status(403).json({ error: 'ERR_NO_BADGE_FOR_SITE' });
      }
      idTag = `WEB-${req.user.id}`;
      if (requested && requested !== idTag) {
        return res.status(400).json({ error: 'ERR_ID_TAG_NOT_USABLE' });
      }
      // Déjà créé lors d'un démarrage précédent : réutilisé s'il appartient bien à l'utilisateur
      // (fiche multi-sites) ; une fiche au nom d'un autre, ou propre à ce site, est refusée
      const existingWebTag = db.getIdTagByTag(idTag, cp.site_id);
      if (existingWebTag) {
        if (existingWebTag.user_id !== req.user.id || existingWebTag.site_id) {
          return res.status(403).json({ error: 'ERR_NO_VALID_ID_TAG' });
        }
      } else {
        db.createIdTag(
          idTag,
          req.user.id,
          null,
          `Tag web auto (${req.user.shortname || req.user.useremail})`,
          null,
          0
        );
      }
    } else if (usable.length === 0) {
      // Badges expirés / désactivés / bloqués : pas de repli sur le badge web automatique,
      // qui contournerait le blocage décidé par l'administrateur
      return res.status(403).json({ error: 'ERR_NO_VALID_ID_TAG' });
    } else if (requested) {
      if (!usable.some((t) => t.id_tag === requested)) {
        return res.status(400).json({ error: 'ERR_ID_TAG_NOT_USABLE' });
      }
      idTag = requested;
    } else if (usable.length === 1) {
      idTag = usable[0].id_tag;
    } else {
      // Plusieurs badges valides (pro / perso…) : le choix revient à l'utilisateur
      return res.status(409).json({ error: 'ERR_ID_TAG_CHOICE_REQUIRED' });
    }

    try {
      // Démarrage marqué « web » et mémorisé avec son badge jusqu'au StartTransaction
      const result = await remoteStartTransaction(
        cp.identity,
        Number(connector_id),
        idTag,
        req.body.evse_id ?? null,
        { source: 'web', userId: req.user.id }
      );
      res.json({ result, idTag });
    } catch (err) {
      errorResponse(res, 500, err.message);
    }
  }
);

// Stats KPI des transactions de l'utilisateur courant
router.get(
  '/user/transactions/stats',
  requireAuth,
  ...validateSchema(schema.UserTransactionsQuery),
  (req, res) => {
    const filters = {};
    if (req.query.from) filters.from = req.query.from;
    if (req.query.to) filters.to = req.query.to;
    if (req.query.category) filters.category = req.query.category;
    res.json(db.getUserTransactionStats(req.user.id, filters));
  }
);

// Historique des transactions de l'utilisateur courant
router.get(
  '/user/transactions',
  requireAuth,
  ...validateSchema(schema.UserTransactionsQuery),
  (req, res) => {
    const filters = {};
    if (req.query.status) filters.status = req.query.status;
    if (req.query.category) filters.category = req.query.category;
    if (req.query.from) filters.from = req.query.from;
    if (req.query.to) filters.to = req.query.to;
    if (req.query.limit === 'all') {
      filters.limit = 999999;
      filters.offset = 0;
    } else {
      const { limit, offset } = parsePagination(req);
      filters.limit = limit;
      filters.offset = offset;
    }
    res.json(db.getUserTransactions(req.user.id, filters));
  }
);

// Export CSV des transactions de l'utilisateur courant
router.get(
  '/user/transactions/csv',
  requireAuth,
  ...validateSchema(schema.UserTransactionsQuery),
  (req, res) => {
    const filters = {};
    if (req.query.status) filters.status = req.query.status;
    if (req.query.category) filters.category = req.query.category;
    if (req.query.from) filters.from = req.query.from;
    if (req.query.to) filters.to = req.query.to;
    const transactions = db.getUserTransactions(req.user.id, filters);
    const csv = buildTransactionsCsv(transactions, {
      withUser: false,
      withTotal: true,
      lng: req.user.langue || 'fr',
    });
    const filename = `mes-transactions-${new Date().toISOString().slice(0, 10)}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csv);
  }
);

// Arrêter une recharge depuis le site web
router.post(
  '/user/stop-charge',
  requireAuth,
  ...validateSchema(schema.StopCharge),
  async (req, res) => {
    const { chargepoint_id, transaction_id } = req.body;

    const cp = db.getChargepointById(Number(chargepoint_id));
    if (!cp) return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });

    // Vérifier que la transaction appartient à l'utilisateur
    const transactions = db.getTransactions({ chargepoint_id: cp.id, status: 'Active' });
    const tx = transactions.find((t) => t.transaction_id === transaction_id);
    if (!tx) return res.status(404).json({ error: 'ERR_TRANSACTION_NOT_FOUND' });

    // Vérifier que la session appartient à l'utilisateur (titulaire figé au démarrage, sauf admin)
    if (req.user.role !== 'admin' && tx.tag_user_id !== req.user.id) {
      return res.status(403).json({ error: 'ERR_TRANSACTION_NOT_OWNED' });
    }

    const client = getConnectedClients().get(cp.identity);
    if (!client) return res.status(400).json({ error: 'ERR_CHARGEPOINT_OFFLINE' });

    try {
      const result = await remoteStopTransaction(cp.identity, transaction_id);
      res.json({ result });
    } catch (err) {
      errorResponse(res, 500, err.message);
    }
  }
);

// ══════════════════════════════════════
//  PROFIL UTILISATEUR
// ══════════════════════════════════════

// Récupérer le profil de l'utilisateur connecté
router.get('/user/profile', requireAuth, (req, res) => {
  const user = db.getUserById(req.user.id);
  if (!user) return res.status(404).json({ error: 'ERR_UNKNOWN_USER' });
  res.json({
    id: user.id,
    useremail: user.useremail,
    shortname: user.shortname,
    role: user.role,
    langue: user.langue,
    ntif_pushuser: user.ntif_pushuser,
    ntif_pushtokn: user.ntif_pushtokn,
  });
});

// Mettre à jour le profil (email, nom, mot de passe)
router.put('/user/profile', requireAuth, checkSchema(schema.UserProfile), (req, res) => {
  const result = validationResult(req);
  if (!result.isEmpty()) {
    return res.status(400).json({ error: result.array().map((e) => e.msg) });
  }
  const data = matchedData(req);
  const userId = req.user.id;

  // Vérifier le mot de passe actuel si changement de mot de passe
  if (data.newPassword) {
    const user = db.getUserByEmail(req.user.useremail);
    const bcrypt = require('bcryptjs');
    if (!data.currentPassword || !bcrypt.compareSync(data.currentPassword, user.password)) {
      return res.status(403).json({ error: 'ERR_WRONG_ACTUAL_PASSWORD' });
    }
  }

  // Vérifier que le nouvel email n'est pas déjà pris par un autre utilisateur
  if (data.useremail && data.useremail !== req.user.useremail) {
    const existing = db.getUserByEmail(data.useremail);
    if (existing && existing.id !== userId) {
      return res.status(409).json({ error: 'ERR_EMAIL_ALREADY_USED' });
    }
  }

  try {
    const updateData = {};
    if (data.useremail) updateData.useremail = data.useremail;
    if (data.shortname !== undefined) updateData.shortname = data.shortname;
    if (data.newPassword) updateData.password = data.newPassword;
    if (data.ntif_pushuser !== undefined) updateData.ntif_pushuser = data.ntif_pushuser;
    if (data.ntif_pushtokn !== undefined) updateData.ntif_pushtokn = data.ntif_pushtokn;
    if (data.langue !== undefined) updateData.langue = data.langue;

    const updated = db.updateUser(userId, updateData);
    // Mettre à jour la session
    req.user.useremail = updated.useremail;
    req.user.shortname = updated.shortname;
    res.json({
      id: updated.id,
      useremail: updated.useremail,
      shortname: updated.shortname,
      role: updated.role,
      langue: updated.langue,
      ntif_pushuser: updated.ntif_pushuser,
      ntif_pushtokn: updated.ntif_pushtokn,
    });
  } catch (e) {
    errorResponse(res, 400, e.message);
  }
});

// ══════════════════════════════════════
//  NOTIFICATIONS
// ══════════════════════════════════════

// Construit les événements/préférences/canaux d'un utilisateur, en matérialisant
// en DB les préférences par défaut pour les événements sans entrée existante.
function loadNotificationPreferences(user) {
  const events = notifications.getEventsForUser(user);
  const channels = notifications.getAvailableChannels();
  const prefs = db.getNotificationPreferences(user.id);

  const eventsWithPrefs = new Set(prefs.map((p) => p.event_type));
  const missingPrefs = [];
  for (const [eventType, eventDef] of Object.entries(events)) {
    if (!eventsWithPrefs.has(eventType)) {
      for (const channel of channels) {
        missingPrefs.push({
          event_type: eventType,
          channel,
          enabled: eventDef.defaultChannels.includes(channel),
        });
      }
    }
  }
  if (missingPrefs.length > 0) {
    db.setNotificationPreferencesBulk(user.id, missingPrefs);
  }

  const allPrefs = missingPrefs.length > 0 ? db.getNotificationPreferences(user.id) : prefs;
  return { events, preferences: allPrefs, channels };
}

// Récupérer les événements disponibles et les préférences de l'utilisateur connecté
router.get('/notifications/preferences', requireAuth, (req, res) => {
  const { events, preferences, channels } = loadNotificationPreferences(req.user);
  const subscriptions = db.getPushSubscriptions(req.user.id);
  res.json({
    events,
    preferences,
    channels,
    hasPushSubscription: subscriptions.length > 0,
  });
});

// Mettre à jour les préférences de notification
router.put(
  '/notifications/preferences',
  requireAuth,
  ...validateSchema(schema.NotificationPreferences),
  (req, res) => {
    const { preferences } = req.body;
    if (!Array.isArray(preferences)) {
      return res.status(400).json({ error: 'ERR_USERPREF_TABLE' });
    }
    // Vérifier que l'utilisateur ne configure que des événements auxquels il a accès
    const allowedEvents = notifications.getEventsForUser(req.user);
    const invalid = preferences.filter((p) => !allowedEvents[p.event_type]);
    if (invalid.length > 0) {
      return res.status(403).json({
        error: 'ERR_UNAUTHORIZED_EVENTS',
        params: { events: invalid.map((p) => p.event_type).join(', ') },
      });
    }
    db.setNotificationPreferencesBulk(req.user.id, preferences);
    res.json({ ok: true });
  }
);

// Enregistrer un abonnement Web Push
router.post(
  '/notifications/push/subscribe',
  requireAuth,
  ...validateSchema(schema.PushSubscribe),
  (req, res) => {
    const { subscription } = req.body;
    if (!subscription || !subscription.endpoint || !subscription.keys) {
      return res.status(400).json({ error: 'ERR_INVALID_SUBSCRIPTION' });
    }
    db.savePushSubscription(req.user.id, subscription, req.headers['user-agent']);
    res.json({ ok: true });
  }
);

// Supprimer un abonnement Web Push
router.post(
  '/notifications/push/unsubscribe',
  requireAuth,
  ...validateSchema(schema.PushUnsubscribe),
  (req, res) => {
    const { endpoint } = req.body;
    if (endpoint) {
      db.deletePushSubscriptionByUser(req.user.id, endpoint);
    } else {
      db.deletePushSubscriptionsByUser(req.user.id);
    }
    res.json({ ok: true });
  }
);

// Récupérer la clé publique VAPID (nécessaire côté client pour s'abonner)
router.get('/notifications/push/vapid-key', (req, res) => {
  const config = getConfig();
  if (
    !config.notifs ||
    !config.notifs.webpush ||
    !config.notifs.webpush.enabled ||
    !config.notifs.webpush.vapidPublicKey
  ) {
    return res.status(404).json({ error: 'ERR_WEBPUSH_NOT_CONFIGURED' });
  }
  res.json({ publicKey: config.notifs.webpush.vapidPublicKey });
});

// Historique des notifications (pour l'utilisateur connecté)
router.get(
  '/notifications/log',
  requireAuth,
  ...validateSchema(schema.NotificationsLogQuery),
  (req, res) => {
    const { limit } = parsePagination(req);
    res.json(db.getNotificationLog(req.user.id, limit));
  }
);

router.delete('/notifications/log', requireAuth, (req, res) => {
  db.clearNotificationLog(req.user.id);
  res.json({ ok: true });
});

// ══════════════════════════════════════
//  CONFIG EDITOR
// ══════════════════════════════════════
router.get('/configeditor', requireRole('admin'), (req, res) => {
  const rawFile = JSON.parse(fs.readFileSync(getConfigFilePath(), 'utf-8'));
  const fields = CONFIG_FIELDS.map((field) => {
    const envEntry = ENV_OVERRIDES.find((e) => e.path.join('.') === field.key);
    const envVar = envEntry?.env ?? null;
    const envValue = envVar ? (process.env[envVar] ?? null) : null;
    return {
      ...field,
      envVar,
      envValue,
      fileValue: deepGet(rawFile, field.key) ?? null,
    };
  });
  res.json({ fields });
});

router.put('/configeditor', requireRole('admin'), (req, res) => {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return res.status(400).json({ error: 'ERR_INVALID_BODY' });
  }
  const rawFile = JSON.parse(fs.readFileSync(getConfigFilePath(), 'utf-8'));
  applyConfigEdits(rawFile, req.body);
  const missingRequired = CONFIG_FIELDS.filter(
    (f) => f.required && deepGet(rawFile, f.key) == null
  );
  if (missingRequired.length > 0) {
    return res
      .status(400)
      .json({ error: 'ERR_REQUIRED_MISSING', fields: missingRequired.map((f) => f.key) });
  }
  fs.writeFileSync(getConfigFilePath(), JSON.stringify(rawFile, null, 2));
  res.json({ success: true });
  setTimeout(() => {
    spawn(process.execPath, process.argv.slice(1), {
      detached: true,
      stdio: 'inherit',
      env: process.env,
      cwd: process.cwd(),
    }).unref();
    process.exit(0);
  }, 300);
});

// ══════════════════════════════════════
//  CODES D'ERREUR FOURNISSEUR (dictionnaire, admin)
// ══════════════════════════════════════
// Clé fabricant + modèle (model '' = tous les modèles). Saisie manuelle ou import CSV
// `code;label;details` (cf. src/csvImport.js).

function sendCsv(res, filename, content) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(content);
}

const isUniqueViolation = (e) => e?.code === 'SQLITE_CONSTRAINT_UNIQUE';

router.get('/vendor-error-codes/models', requireRole('admin'), (req, res) => {
  res.json(db.getVendorErrorCodeModels());
});

router.get('/vendor-error-codes/template.csv', requireRole('admin'), (req, res) => {
  sendCsv(res, 'error-codes-template.csv', buildErrorCodesCsv(CSV_TEMPLATE_ROWS));
});

router.get(
  '/vendor-error-codes/export.csv',
  requireRole('admin'),
  ...validateSchema(schema.VendorErrorCodesQuery),
  (req, res) => {
    const { vendor, model = '' } = matchedData(req, { locations: ['query'] });
    const slug = (v) => v.replace(/[^A-Za-z0-9_-]+/g, '_');
    const filename = `error-codes-${slug(vendor)}-${model ? slug(model) : 'all'}.csv`;
    sendCsv(res, filename, buildErrorCodesCsv(db.getVendorErrorCodes(vendor, model)));
  }
);

router.get(
  '/vendor-error-codes',
  requireRole('admin'),
  ...validateSchema(schema.VendorErrorCodesQuery),
  (req, res) => {
    const { vendor, model = '' } = matchedData(req, { locations: ['query'] });
    res.json(db.getVendorErrorCodes(vendor, model));
  }
);

router.post(
  '/vendor-error-codes',
  requireRole('admin'),
  ...validateSchema(schema.VendorErrorCode),
  (req, res) => {
    const data = matchedData(req, { locations: ['body'] });
    try {
      const created = db.createVendorErrorCode({ ...data, model: data.model ?? '' });
      logger.info(
        `Vendor error code ${created.code} (${created.vendor}/${created.model || '*'}) added by ${req.user.useremail}`
      );
      res.status(201).json(created);
    } catch (e) {
      if (isUniqueViolation(e)) return res.status(409).json({ error: 'ERR_VENDOR_CODE_EXISTS' });
      errorResponse(res, 400, e.message);
    }
  }
);

router.put(
  '/vendor-error-codes/:id',
  requireRole('admin'),
  ...validateSchema(schema.IdParam, schema.VendorErrorCodeFields),
  (req, res) => {
    const id = Number(req.params.id);
    if (!db.getVendorErrorCodeById(id)) {
      return res.status(404).json({ error: 'ERR_VENDOR_CODE_NOT_FOUND' });
    }
    try {
      const updated = db.updateVendorErrorCode(id, matchedData(req, { locations: ['body'] }));
      logger.info(
        `Vendor error code ${updated.code} (${updated.vendor}/${updated.model || '*'}) updated by ${req.user.useremail}`
      );
      res.json(updated);
    } catch (e) {
      if (isUniqueViolation(e)) return res.status(409).json({ error: 'ERR_VENDOR_CODE_EXISTS' });
      errorResponse(res, 400, e.message);
    }
  }
);

router.delete(
  '/vendor-error-codes/:id',
  requireRole('admin'),
  ...validateSchema(schema.IdParam),
  (req, res) => {
    const existing = db.getVendorErrorCodeById(Number(req.params.id));
    if (!existing) return res.status(404).json({ error: 'ERR_VENDOR_CODE_NOT_FOUND' });
    db.deleteVendorErrorCode(existing.id);
    logger.info(
      `Vendor error code ${existing.code} (${existing.vendor}/${existing.model || '*'}) deleted by ${req.user.useremail}`
    );
    res.json({ ok: true });
  }
);

// Import : le fichier est envoyé tel quel (corps brut, 1 Mo max) ; fabricant, modèle et mode
// (merge = ajout + mise à jour, replace = remplace tous les codes du couple) en paramètres
const rawCsvBody = (req, res, next) =>
  express.raw({ type: () => true, limit: CSV_MAX_BYTES })(req, res, (err) => {
    if (err?.type === 'entity.too.large') {
      return res.status(413).json({ error: 'ERR_CSV_TOO_LARGE' });
    }
    next(err);
  });

router.post(
  '/vendor-error-codes/import',
  requireRole('admin'),
  rawCsvBody,
  ...validateSchema(schema.VendorErrorCodesImportQuery),
  (req, res) => {
    const { vendor, model = '', mode = 'merge' } = matchedData(req, { locations: ['query'] });
    let parsed;
    try {
      parsed = parseErrorCodesCsv(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0));
    } catch (e) {
      if (e instanceof CsvImportError) return res.status(400).json({ error: e.code });
      throw e;
    }
    const result = db.importVendorErrorCodes(vendor, model, parsed.rows, mode);
    logger.info(
      `Vendor error codes imported (${vendor}/${model || '*'}, ${mode}) by ${req.user.useremail}: ` +
        `${result.added} added, ${result.updated} updated, ${result.deleted} removed, ${parsed.rejected.length} rejected`
    );
    res.json({
      ...result,
      total: parsed.rows.length,
      rejected: parsed.rejected,
      warnings: parsed.warnings,
      encoding: parsed.encoding,
    });
  }
);

// ══════════════════════════════════════
//  ADMIN — SYSTÈME
// ══════════════════════════════════════
const APP_VERSION = require('../package.json').version;

router.get('/admin/info', requireRole('admin'), (req, res) => {
  const stats = db.getSystemStats();
  res.json({
    version: APP_VERSION,
    uptimeSeconds: process.uptime(),
    memory: process.memoryUsage(),
    dbSizeBytes: stats.dbSizeBytes,
    counts: stats.counts,
    connected: {
      db: stats.connectedDb,
      live: getConnectedClients().size,
      total: stats.totalChargepoints,
    },
    schema: stats.schema,
    env: getEnvironmentInfo({
      sqliteVersion: stats.sqliteVersion,
      logLevel: getConfig().loglevel || 'error',
    }),
    lastBackup: stats.lastBackup,
  });
});

// ── E-mail de test ──
// État du canal e-mail et adresse qui recevra le test (celle de l'administrateur connecté)
router.get('/admin/notifications/test-email', requireRole('admin'), (req, res) => {
  res.json({ enabled: getConfig().notifs?.mail?.enabled === true, to: req.user.useremail });
});

router.post(
  '/admin/notifications/test-email',
  requireRole('admin'),
  limiters.testEmail,
  async (req, res) => {
    const result = await notifications.sendTestEmail(req.user);
    if (result.disabled) return res.status(409).json({ error: 'ERR_MAIL_DISABLED' });
    // Le message d'erreur SMTP est renvoyé tel quel : réservé aux admins, il sert au diagnostic
    if (!result.success) {
      return res.status(502).json({ error: 'ERR_MAIL_FAILED', detail: result.error });
    }
    res.json({ ok: true, to: req.user.useremail });
  }
);

// Échéances des certificats : serveur (HTTPS, WSS, racine, CA) et certificats clients des bornes
router.get('/admin/certificates', requireRole('admin'), (req, res) => {
  res.json(
    getCertificatesStatus({
      config: getConfig(),
      configDir: getConfigDir(),
      localCaCertPath: certAuthority.clientCaPaths().certPath,
      chargepoints: db.getAllChargepoints(),
      clientCertPath: (identity) =>
        certAuthority.hasClientCert(identity)
          ? certAuthority.getClientCertPaths(identity).certPath
          : null,
    })
  );
});

// Archive ZIP : base SQLite + certificats critiques (CA locale, certs par borne, CA mTLS) + MANIFEST.txt
router.get('/admin/db/backup', requireRole('admin'), async (req, res) => {
  const dateStamp = new Date().toISOString().slice(0, 10);
  // L'archive contient la CA locale et les clés privées des bornes : dossier temporaire
  // privé (0700, créé par mkdtemp) et non des fichiers lisibles de tous dans /tmp
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cpadmin-backup-'));
  const sqlitePath = path.join(tmpDir, 'db.sqlite');
  const zipPath = path.join(tmpDir, 'backup.zip');
  const cleanup = () => {
    fs.rm(tmpDir, { recursive: true, force: true }, () => {});
  };
  try {
    await db.backupDatabase(sqlitePath);
    const config = getConfig();
    const { warnings } = await createBackupArchive({
      sqlitePath,
      dbEntryName: config.dbname || 'cpadmin.db',
      outPath: zipPath,
      config,
      configDir: getConfigDir(),
    });
    for (const w of warnings) logger.warn(`Backup: ${w}`);
    db.recordDatabaseBackup({ sizeBytes: fs.statSync(zipPath).size });
  } catch (e) {
    logger.error(`Backup failed: ${e.message}`);
    cleanup();
    return res.status(500).json({ error: 'ERR_BACKUP_FAILED' });
  }
  res.download(zipPath, `cpadmin-backup-${dateStamp}.zip`, cleanup);
});

// ── Nettoyage des données ──
router.get('/admin/cleanup/stats', requireRole('admin'), (req, res) => {
  res.json(db.getCleanupStats());
});

router.delete(
  '/admin/cleanup/transaction-values',
  requireRole('admin'),
  ...validateSchema(schema.AdminCleanupBeforeRequired),
  (req, res) => {
    res.json({ deleted: db.deleteTransactionValuesBefore(req.body.before) });
  }
);

router.delete(
  '/admin/cleanup/id-tag-events',
  requireRole('admin'),
  ...validateSchema(schema.AdminCleanupBeforeRequired),
  (req, res) => {
    res.json({ deleted: db.deleteIdTagEventsBefore(req.body.before) });
  }
);

router.delete(
  '/admin/cleanup/error-events',
  requireRole('admin'),
  ...validateSchema(schema.AdminCleanupBeforeRequired),
  (req, res) => {
    res.json({ deleted: db.deleteErrorEventsBefore(req.body.before) });
  }
);

router.delete(
  '/admin/cleanup/reservations',
  requireRole('admin'),
  ...validateSchema(schema.AdminCleanupBeforeOptional),
  (req, res) => {
    res.json({ deleted: db.deleteExpiredReservations(req.body.before || null) });
  }
);

router.delete(
  '/admin/cleanup/notification-log',
  requireRole('admin'),
  ...validateSchema(schema.AdminNotificationLogCleanupQuery),
  (req, res) => {
    res.json({ deleted: db.deleteNotificationLogBefore(req.query.before) });
  }
);

// ── Rétention automatique ──
// État : activation (et sa source), durées, aperçu de ce que le prochain passage effacerait
router.get('/admin/retention', requireRole('admin'), (req, res) => {
  res.json(retention.getRetentionStatus());
});

// Passage immédiat (rétention active seulement)
router.post('/admin/retention/run', requireRole('admin'), (req, res) => {
  if (!retention.getRetentionActivation().enabled) {
    return res.status(409).json({ error: 'ERR_RETENTION_DISABLED' });
  }
  const run = retention.runRetention();
  res.json({ ...retention.getRetentionStatus(), counts: run.counts });
});

router.post('/admin/db/vacuum', requireRole('admin'), (req, res) => {
  db.vacuumDatabase();
  res.json({ ok: true });
});

// ── Comparaison des paramètres OCPP entre bornes ──
router.get(
  '/admin/chargepoints/compare',
  requireRole('admin'),
  ...validateSchema(schema.AdminChargepointsCompareQuery),
  (req, res) => {
    const ids = [...new Set(req.query.ids.split(',').map(Number))];
    const cps = ids.map((id) => db.getChargepointById(id)).filter(Boolean);
    if (cps.length !== ids.length) {
      return res.status(404).json({ error: 'ERR_CHARGEPOINT_NOT_FOUND' });
    }
    const versions = new Set(cps.map((cp) => cp.ocpp_version || '1.6'));
    if (versions.size > 1) {
      return res.status(400).json({ error: 'ERR_MIXED_OCPP_VERSION' });
    }
    const version = [...versions][0];
    const chargepoints = cps.map((cp) => ({
      id: cp.id,
      identity: cp.identity,
      name: cp.cpname,
      vendor: cp.vendor,
      model: cp.model,
    }));

    const rowsMap = new Map();
    if (version === '2.0.1') {
      for (const cp of cps) {
        for (const v of db.getChargepointVariables(cp.id)) {
          const rowKey = [v.component, v.variable, v.attribute, v.instance].join('|');
          if (!rowsMap.has(rowKey)) {
            rowsMap.set(rowKey, {
              component: v.component,
              variable: v.variable,
              attribute: v.attribute,
              instance: v.instance,
              sortKey: rowKey,
              values: {},
            });
          }
          rowsMap.get(rowKey).values[cp.id] = { value: v.value, is_override: !!v.is_override };
        }
      }
    } else {
      for (const cp of cps) {
        for (const c of db.getChargepointConfig(cp.id)) {
          if (!rowsMap.has(c.key)) {
            rowsMap.set(c.key, { key: c.key, sortKey: c.key, values: {} });
          }
          rowsMap.get(c.key).values[cp.id] = { value: c.value, is_override: !!c.is_override };
        }
      }
    }

    const rows = [...rowsMap.values()]
      .sort((a, b) => a.sortKey.localeCompare(b.sortKey))
      .map((row) => {
        // eslint-disable-next-line no-unused-vars
        const { sortKey, ...rest } = row;
        const missing = !cps.every((cp) => rest.values[cp.id] !== undefined);
        const presentValues = cps
          .filter((cp) => rest.values[cp.id] !== undefined)
          .map((cp) => rest.values[cp.id].value);
        const valuesDiffer = new Set(presentValues).size > 1;
        return { ...rest, diff: missing || valuesDiffer, missing, valuesDiffer };
      });

    res.json({ version, chargepoints, rows });
  }
);

module.exports = router;
