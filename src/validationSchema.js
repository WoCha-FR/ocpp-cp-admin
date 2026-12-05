const { toIsoDateTime } = require('./chargingProfiles');

// Date-time OCPP complet (ex. 2026-11-22T10:00:00Z) : une date seule ou sans fuseau est
// normalisée (un « date-time » incomplet est refusé par la validation stricte des bornes)
const isoDateTimeSanitizer = { customSanitizer: { options: (v) => toIsoDateTime(v) } };

const User = {
  useremail: {
    in: ['body'],
    isEmail: { options: { allow_ip_domain: false } },
    normalizeEmail: { options: { gmail_remove_dots: false } },
    trim: true,
    errorMessage: 'VALIDATION_USER_EMAIL_INVALID',
  },
  password: {
    in: ['body'],
    trim: true,
    isString: true,
    isStrongPassword: { options: { minLength: 8, maxLength: 50 } },
    errorMessage: 'VALIDATION_USER_PASSWORD',
  },
  shortname: {
    in: ['body'],
    matches: { options: /^[a-zA-ZÀ-Ÿ0-9-_ ]*$/ },
    isLength: { options: { min: 2, max: 50 } },
    trim: true,
    errorMessage: 'VALIDATION_USER_SHORTNAME',
  },
};

const UserUpdate = {
  useremail: {
    in: ['body'],
    isEmail: { options: { allow_ip_domain: false } },
    normalizeEmail: { options: { gmail_remove_dots: false } },
    trim: true,
    errorMessage: 'VALIDATION_USER_EMAIL_INVALID',
  },
  shortname: {
    in: ['body'],
    matches: { options: /^[a-zA-ZÀ-Ÿ0-9-_ ]*$/ },
    isLength: { options: { min: 2, max: 50 } },
    trim: true,
    errorMessage: 'VALIDATION_USER_SHORTNAME',
  },
  password: {
    in: ['body'],
    optional: { options: { values: 'falsy' } },
    trim: true,
    isString: true,
    isStrongPassword: { options: { minLength: 8, maxLength: 50 } },
    errorMessage: 'VALIDATION_USER_PASSWORD',
  },
};

const Site = {
  name: {
    in: ['body'],
    matches: { options: /^[a-zA-ZÀ-Ÿ0-9-_,.' ]*$/ },
    isLength: { options: { min: 3, max: 75 } },
    trim: true,
    errorMessage: 'VALIDATION_SITE_NAME',
  },
  address: {
    in: ['body'],
    optional: { options: { values: 'falsy' } },
    matches: { options: /^[a-zA-ZÀ-Ÿ0-9\-_,.' ]*$/ },
    isLength: { options: { min: 5, max: 255 } },
    trim: true,
    errorMessage: 'VALIDATION_SITE_ADDRESS',
  },
  // Badge web automatique autorisé sur ce site (absent = inchangé, autorisé à la création)
  auto_web_badge: {
    in: ['body'],
    optional: true,
    isIn: { options: [['0', '1']] },
    toInt: true,
    errorMessage: 'VALIDATION_SITE_AUTO_WEB_BADGE',
  },
};

const UserSite = {
  useremail: {
    in: ['body'],
    isEmail: { options: { allow_ip_domain: false } },
    normalizeEmail: { options: { gmail_remove_dots: false } },
    trim: true,
    errorMessage: 'VALIDATION_USER_EMAIL_INVALID',
  },
};

const ChargePoint = {
  identity: {
    in: ['body'],
    matches: { options: /^[A-Z0-9-_]*$/ },
    isLength: { options: { min: 5, max: 45 } },
    trim: true,
    errorMessage: 'VALIDATION_CHARGEPOINT_IDENTITY',
  },
  name: {
    in: ['body'],
    optional: { options: { nullable: true } },
    matches: { options: /^[a-zA-ZÀ-Ÿ0-9\-_ &+]*$/ },
    isLength: { options: { min: 4, max: 75 } },
    trim: true,
    errorMessage: 'VALIDATION_CHARGEPOINT_NAME',
  },
  password: {
    in: ['body'],
    optional: { options: { nullable: true } },
    matches: { options: /^[a-zA-Z0-9]*$/ },
    // 8-40 : plage couvrant les deux versions (minimum OCPP 1.6 = 8, maximum OCPP 2.0.1 = 40) ; OCPP 2.0.1 impose 16 minimum (A00.FR.205), indiqué en aide dans l'UI
    isLength: { options: { min: 8, max: 40 } },
    trim: true,
    errorMessage: 'VALIDATION_CHARGEPOINT_PASSWORD',
  },
  mode: {
    in: ['body'],
    isInt: true,
    isIn: { options: [[1, 2, 3]] },
    errorMessage: 'VALIDATION_CHARGEPOINT_MODE',
  },
  site_id: {
    in: ['body'],
    isInt: { options: { gt: 0 } },
    errorMessage: 'VALIDATION_CHARGEPOINT_SITE',
  },
  authorized: {
    in: ['body'],
    optional: true,
    isInt: true,
    isIn: { options: [[0, 1]] },
    errorMessage: 'VALIDATION_CHARGEPOINT_AUTHORIZED',
  },
};

const ChargePointSite = {
  site_id: { isInt: { options: { gt: 0 } }, errorMessage: 'VALIDATION_CHARGEPOINT_SITE' },
};

const ConnectorDetails = {
  connector_name: {
    in: ['body'],
    optional: { options: { nullable: true } },
    matches: { options: /^[a-zA-ZÀ-Ÿ0-9-_ ]*$/ },
    isLength: { options: { min: 0, max: 50 } },
    trim: true,
    errorMessage: 'VALIDATION_CONNECTOR_NAME',
  },
  connector_power: {
    in: ['body'],
    isInt: { options: { min: 1, max: 900 } },
    errorMessage: 'VALIDATION_CONNECTOR_POWER',
  },
  connector_type: {
    in: ['body'],
    matches: { options: /^[a-zA-Z0-9-_ ]*$/ },
    trim: true,
    errorMessage: 'VALIDATION_CONNECTOR_TYPE',
  },
};

const IdTag = {
  id_tag: {
    in: ['body'],
    matches: { options: /^[a-zA-Z0-9]*$/ },
    isLength: { options: { min: 6, max: 20 } },
    trim: true,
    errorMessage: 'VALIDATION_IDTAG_FORMAT',
  },
  token_type: {
    in: ['body'],
    optional: true,
    isIn: {
      options: [
        [
          'ISO14443',
          'ISO15693',
          'KeyCode',
          'Local',
          'MacAddress',
          'eMA',
          'EVCCID',
          'NoAuthorization',
          'Central',
          'DirectPayment',
        ],
      ],
    },
    errorMessage: 'VALIDATION_IDTAG_TOKEN_TYPE',
  },
  user_id: { in: ['body'], optional: { options: { nullable: true } }, isInt: true },
  site_id: { in: ['body'], optional: { options: { nullable: true } }, isInt: true },
  description: {
    in: ['body'],
    optional: { options: { values: 'falsy' } },
    isLength: { options: { min: 1, max: 255 } },
    trim: true,
    errorMessage: 'VALIDATION_IDTAG_DESCRIPTION',
  },
  expiry_date: {
    in: ['body'],
    optional: { options: { values: 'falsy' } },
    isISO8601: true,
    errorMessage: 'VALIDATION_IDTAG_EXPIRY_DATE',
  },
  active: { in: ['body'], optional: true, isInt: true, isIn: { options: [[0, 1]] } },
  category: {
    in: ['body'],
    optional: true,
    isIn: { options: [['pro', 'perso']] },
    errorMessage: 'VALIDATION_IDTAG_CATEGORY',
  },
};

const UserProfile = {
  useremail: {
    in: ['body'],
    optional: { options: { values: 'falsy' } },
    isEmail: { options: { allow_ip_domain: false } },
    normalizeEmail: { options: { gmail_remove_dots: false } },
    trim: true,
    errorMessage: 'VALIDATION_USER_EMAIL_INVALID',
  },
  shortname: {
    in: ['body'],
    optional: { options: { values: 'falsy' } },
    matches: { options: /^[a-zA-ZÀ-Ÿ0-9-_ ]*$/ },
    isLength: { options: { min: 2, max: 50 } },
    trim: true,
    errorMessage: 'VALIDATION_USER_SHORTNAME',
  },
  currentPassword: {
    in: ['body'],
    optional: { options: { values: 'falsy' } },
    isLength: { options: { min: 1 } },
    errorMessage: 'VALIDATION_USER_CURRENT_PASSWORD',
  },
  newPassword: {
    in: ['body'],
    optional: { options: { values: 'falsy' } },
    isStrongPassword: { options: { minLength: 8, maxLength: 50 } },
    trim: true,
    isString: true,
    errorMessage: 'VALIDATION_USER_PASSWORD',
  },
  langue: {
    in: ['body'],
    optional: { options: { values: 'falsy' } },
    matches: { options: /^[a-z]{2}$/ },
    trim: true,
    errorMessage: 'VALIDATION_USER_LANG',
  },
  ntif_pushuser: {
    in: ['body'],
    optional: { options: { values: 'falsy' } },
    matches: { options: /^[a-zA-Z0-9]*$/ },
    isLength: { options: { min: 30, max: 30 } },
    trim: true,
    errorMessage: 'VALIDATION_PUSHOVER_USER',
  },
  ntif_pushtokn: {
    in: ['body'],
    optional: { options: { values: 'falsy' } },
    matches: { options: /^[a-zA-Z0-9]*$/ },
    isLength: { options: { min: 30, max: 30 } },
    trim: true,
    errorMessage: 'VALIDATION_PUSHOVER_TOKEN',
  },
};

const ForgotPassword = {
  useremail: {
    in: ['body'],
    isEmail: { options: { allow_ip_domain: false } },
    normalizeEmail: { options: { gmail_remove_dots: false } },
    trim: true,
    errorMessage: 'VALIDATION_USER_EMAIL_INVALID',
  },
};

const ResetPassword = {
  token: {
    in: ['body'],
    matches: { options: /^[a-f0-9]{64}$/ },
    trim: true,
    errorMessage: 'VALIDATION_PASSWORD_RESET_TOKEN',
  },
  newPassword: {
    in: ['body'],
    isStrongPassword: { options: { minLength: 8, maxLength: 50 } },
    trim: true,
    isString: true,
    errorMessage: 'VALIDATION_USER_PASSWORD',
  },
};

const ResendSetupPassword = {
  userId: { in: ['body'], isInt: { options: { gt: 0 } }, errorMessage: 'VALIDATION_USER_ID' },
};

const Login = {
  useremail: {
    in: ['body'],
    isEmail: { options: { allow_ip_domain: false } },
    normalizeEmail: { options: { gmail_remove_dots: false } },
    trim: true,
    errorMessage: 'VALIDATION_USER_EMAIL_INVALID',
  },
  password: {
    in: ['body'],
    isString: true,
    isLength: { options: { min: 8, max: 200 } },
    trim: true,
    errorMessage: 'VALIDATION_USER_PASSWORD',
  },
};

const IdParam = {
  id: { in: ['params'], isInt: { options: { gt: 0 } }, toInt: true, errorMessage: 'VALIDATION_ID' },
};

const SiteIdParam = {
  siteId: {
    in: ['params'],
    isInt: { options: { gt: 0 } },
    toInt: true,
    errorMessage: 'VALIDATION_SITE_ID',
  },
};

const SiteUserParams = {
  siteId: {
    in: ['params'],
    isInt: { options: { gt: 0 } },
    toInt: true,
    errorMessage: 'VALIDATION_SITE_ID',
  },
  userId: {
    in: ['params'],
    isInt: { options: { gt: 0 } },
    toInt: true,
    errorMessage: 'VALIDATION_USER_ID',
  },
};

// Rôle global : admin ou user (la base refuse tout autre valeur). « manager » est un rôle de
// site (user_sites.role), jamais un rôle global.
const UserRole = {
  role: {
    in: ['body'],
    isIn: { options: [['admin', 'user']] },
    errorMessage: 'VALIDATION_USER_ROLE',
  },
};

// Correction du badge d'une session : badge choisi + motif obligatoire (tracé)
const BadgeCorrection = {
  id_tag_id: {
    in: ['body'],
    isInt: { options: { gt: 0 } },
    toInt: true,
    errorMessage: 'VALIDATION_CORRECTION_TAG',
  },
  reason: {
    in: ['body'],
    isString: true,
    trim: true,
    isLength: { options: { min: 3, max: 500 } },
    errorMessage: 'VALIDATION_CORRECTION_REASON',
  },
};

const UserDisabled = {
  disabled: {
    in: ['body'],
    isBoolean: { options: { strict: true } },
    toBoolean: true,
    errorMessage: 'VALIDATION_USER_DISABLED',
  },
};

const UserSitesAssignment = {
  sites: {
    in: ['body'],
    isArray: { options: { min: 0, max: 500 } },
    errorMessage: 'VALIDATION_USER_SITES_ARRAY',
  },
  'sites.*.site_id': {
    in: ['body'],
    isInt: { options: { gt: 0 } },
    toInt: true,
    errorMessage: 'VALIDATION_SITE_ID',
  },
  'sites.*.role': {
    in: ['body'],
    isIn: { options: [['manager', 'user']] },
    errorMessage: 'VALIDATION_SITE_ROLE',
  },
  'sites.*.authorized': {
    in: ['body'],
    isIn: { options: [[0, 1, true, false]] },
    errorMessage: 'VALIDATION_AUTHORIZED',
  },
};

const SiteUserPatch = {
  authorized: {
    in: ['body'],
    optional: true,
    isIn: { options: [[0, 1, true, false]] },
    errorMessage: 'VALIDATION_AUTHORIZED',
  },
  role: {
    in: ['body'],
    optional: true,
    isIn: { options: [['manager', 'user']] },
    errorMessage: 'VALIDATION_SITE_ROLE',
  },
};

const StartCharge = {
  chargepoint_id: {
    in: ['body'],
    isInt: { options: { gt: 0 } },
    toInt: true,
    errorMessage: 'VALIDATION_CHARGEPOINT_ID',
  },
  connector_id: {
    in: ['body'],
    isInt: { options: { gt: 0 } },
    toInt: true,
    errorMessage: 'VALIDATION_CONNECTOR_ID',
  },
  // OCPP 2.0.1 : EVSE ciblé (les connectorId sont numérotés par EVSE)
  evse_id: {
    in: ['body'],
    optional: { options: { nullable: true } },
    isInt: { options: { gt: 0 } },
    toInt: true,
    errorMessage: 'VALIDATION_EVSE_ID',
  },
};

// Démarrage depuis le site web par un utilisateur : badge choisi parmi ses badges valides
// (obligatoire quand il en a plusieurs — voir GET /user/start-charge/id-tags)
const UserStartCharge = {
  ...StartCharge,
  id_tag: {
    in: ['body'],
    optional: { options: { nullable: true } },
    isString: true,
    isLength: { options: { min: 1, max: 36 } },
    trim: true,
    errorMessage: 'VALIDATION_ID_TAG',
  },
};

const UserStartChargeIdTagsQuery = {
  chargepoint_id: {
    in: ['query'],
    isInt: { options: { gt: 0 } },
    toInt: true,
    errorMessage: 'VALIDATION_CHARGEPOINT_ID',
  },
};

const StopCharge = {
  chargepoint_id: {
    in: ['body'],
    isInt: { options: { gt: 0 } },
    toInt: true,
    errorMessage: 'VALIDATION_CHARGEPOINT_ID',
  },
  transaction_id: {
    in: ['body'],
    customSanitizer: { options: (val) => String(val) },
    notEmpty: true,
    errorMessage: 'VALIDATION_TRANSACTION_ID',
  },
};

const TransactionsQuery = {
  chargepoint_id: {
    in: ['query'],
    optional: true,
    isInt: { options: { gt: 0 } },
    toInt: true,
    errorMessage: 'VALIDATION_CHARGEPOINT_ID',
  },
  site_id: {
    in: ['query'],
    optional: true,
    isInt: { options: { gt: 0 } },
    toInt: true,
    errorMessage: 'VALIDATION_SITE_ID',
  },
  // Sessions d'un salarié (export avant suppression de son compte)
  user_id: {
    in: ['query'],
    optional: true,
    isInt: { options: { gt: 0 } },
    toInt: true,
    errorMessage: 'VALIDATION_USER_ID',
  },
  status: {
    in: ['query'],
    optional: true,
    isIn: { options: [['Active', 'Completed', 'Rejected', 'Stopped', 'Error']] },
    errorMessage: 'VALIDATION_TRANSACTION_STATUS',
  },
  category: {
    in: ['query'],
    optional: true,
    isIn: { options: [['pro', 'perso']] },
    errorMessage: 'VALIDATION_IDTAG_CATEGORY',
  },
  from: { in: ['query'], optional: true, isISO8601: true, errorMessage: 'VALIDATION_DATE_FROM' },
  to: { in: ['query'], optional: true, isISO8601: true, errorMessage: 'VALIDATION_DATE_TO' },
  limit: {
    in: ['query'],
    optional: true,
    custom: {
      options: (value) => {
        if (value === 'all') return true;
        const n = parseInt(value, 10);
        return Number.isInteger(n) && n >= 1 && n <= 200;
      },
    },
    errorMessage: 'VALIDATION_LIMIT',
  },
  page: {
    in: ['query'],
    optional: true,
    isInt: { options: { min: 1 } },
    toInt: true,
    errorMessage: 'VALIDATION_PAGE',
  },
};

// Export « remboursement » : agrégat par site puis par salarié
const ReimbursementQuery = {
  site_id: {
    in: ['query'],
    optional: true,
    isInt: { options: { gt: 0 } },
    toInt: true,
    errorMessage: 'VALIDATION_SITE_ID',
  },
  category: {
    in: ['query'],
    optional: true,
    isIn: { options: [['pro', 'perso']] },
    errorMessage: 'VALIDATION_IDTAG_CATEGORY',
  },
  from: { in: ['query'], optional: true, isISO8601: true, errorMessage: 'VALIDATION_DATE_FROM' },
  to: { in: ['query'], optional: true, isISO8601: true, errorMessage: 'VALIDATION_DATE_TO' },
};

const UserTransactionsQuery = {
  status: {
    in: ['query'],
    optional: true,
    isIn: { options: [['Active', 'Completed', 'Rejected', 'Stopped', 'Error']] },
    errorMessage: 'VALIDATION_TRANSACTION_STATUS',
  },
  category: {
    in: ['query'],
    optional: true,
    isIn: { options: [['pro', 'perso']] },
    errorMessage: 'VALIDATION_IDTAG_CATEGORY',
  },
  from: { in: ['query'], optional: true, isISO8601: true, errorMessage: 'VALIDATION_DATE_FROM' },
  to: { in: ['query'], optional: true, isISO8601: true, errorMessage: 'VALIDATION_DATE_TO' },
  limit: {
    in: ['query'],
    optional: true,
    custom: {
      options: (value) => {
        if (value === 'all') return true;
        const n = parseInt(value, 10);
        return Number.isInteger(n) && n >= 1 && n <= 200;
      },
    },
    errorMessage: 'VALIDATION_LIMIT',
  },
  page: {
    in: ['query'],
    optional: true,
    isInt: { options: { min: 1 } },
    toInt: true,
    errorMessage: 'VALIDATION_PAGE',
  },
};

const OcppMessagesQuery = {
  chargepoint_id: {
    in: ['query'],
    optional: true,
    isInt: { options: { gt: 0 } },
    toInt: true,
    errorMessage: 'VALIDATION_CHARGEPOINT_ID',
  },
  origin: {
    in: ['query'],
    optional: true,
    isIn: { options: [['csms', 'chargepoint', 'system']] },
    errorMessage: 'VALIDATION_OCPP_ORIGIN',
  },
  message_type: {
    in: ['query'],
    optional: true,
    isIn: { options: [['CALL', 'CALLRESULT', 'CALLERROR', 'EVENT']] },
    errorMessage: 'VALIDATION_OCPP_MESSAGE_TYPE',
  },
  action: {
    in: ['query'],
    optional: true,
    customSanitizer: {
      options: (value) => {
        if (!value) return undefined;
        const arr = Array.isArray(value) ? value : [value];
        return arr.map((v) => String(v).trim()).filter((v) => v.length > 0);
      },
    },
    custom: {
      options: (value) => {
        if (!value) return true;
        const arr = Array.isArray(value) ? value : [value];
        return arr.every((v) => typeof v === 'string' && v.length >= 1 && v.length <= 64);
      },
    },
    errorMessage: 'VALIDATION_OCPP_ACTION',
  },
  date_from: {
    in: ['query'],
    optional: true,
    custom: {
      options: (v) => {
        if (/^\d{4}-\d{2}-\d{2}$/.test(v) || /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v))
          return true;
        throw new Error('VALIDATION_DATE_FROM');
      },
    },
  },
  date_to: {
    in: ['query'],
    optional: true,
    custom: {
      options: (v) => {
        if (/^\d{4}-\d{2}-\d{2}$/.test(v) || /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v))
          return true;
        throw new Error('VALIDATION_DATE_TO');
      },
    },
  },
  before: {
    in: ['query'],
    optional: true,
    custom: {
      options: (v) => {
        if (/^\d{4}-\d{2}-\d{2}$/.test(v) || /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v))
          return true;
        throw new Error('VALIDATION_BEFORE');
      },
    },
  },
};

const IdTagEventsQuery = {
  chargepoint_id: {
    in: ['query'],
    optional: true,
    isInt: { options: { gt: 0 } },
    toInt: true,
    errorMessage: 'VALIDATION_CHARGEPOINT_ID',
  },
  id_tag: {
    in: ['query'],
    optional: true,
    matches: { options: /^[a-zA-Z0-9]*$/ },
    isLength: { options: { min: 6, max: 20 } },
    trim: true,
    errorMessage: 'VALIDATION_IDTAG_FORMAT',
  },
  status: {
    in: ['query'],
    optional: true,
    isIn: { options: [['Accepted', 'Blocked', 'Expired', 'Invalid']] },
    errorMessage: 'VALIDATION_IDTAG_STATUS',
  },
  limit: {
    in: ['query'],
    optional: true,
    isInt: { options: { min: 1, max: 200 } },
    toInt: true,
    errorMessage: 'VALIDATION_LIMIT',
  },
};

const ErrorEventsQuery = {
  chargepoint_id: {
    in: ['query'],
    optional: true,
    isInt: { options: { gt: 0 } },
    toInt: true,
    errorMessage: 'VALIDATION_CHARGEPOINT_ID',
  },
  site_id: {
    in: ['query'],
    optional: true,
    isInt: { options: { gt: 0 } },
    toInt: true,
    errorMessage: 'VALIDATION_SITE_ID',
  },
  event_type: {
    in: ['query'],
    optional: true,
    isIn: {
      options: [
        ['status_error', 'disconnect', 'heartbeat_timeout', 'security_event', 'notify_event'],
      ],
    },
    errorMessage: 'VALIDATION_EVENT_TYPE',
  },
  level: {
    in: ['query'],
    optional: true,
    isIn: { options: [['blocking', 'warning']] },
    errorMessage: 'VALIDATION_ERROR_LEVEL',
  },
  ocpp_version: {
    in: ['query'],
    optional: true,
    isIn: { options: [['1.6', '2.0.1']] },
    errorMessage: 'VALIDATION_OCPP_VERSION',
  },
  from: {
    in: ['query'],
    optional: true,
    isISO8601: true,
    errorMessage: 'VALIDATION_DATE_FROM',
  },
  to: {
    in: ['query'],
    optional: true,
    isISO8601: true,
    errorMessage: 'VALIDATION_DATE_TO',
  },
  limit: {
    in: ['query'],
    optional: true,
    custom: {
      options: (value) => {
        if (value === 'all') return true;
        const n = parseInt(value, 10);
        return Number.isInteger(n) && n >= 1 && n <= 500;
      },
    },
    errorMessage: 'VALIDATION_LIMIT',
  },
  offset: {
    in: ['query'],
    optional: true,
    isInt: { options: { min: 0 } },
    toInt: true,
    errorMessage: 'VALIDATION_OFFSET',
  },
};

// ── Dictionnaire des codes d'erreur fournisseur ──
// Fabricant / modèle tels que reçus dans le BootNotification (CiString20 en 1.6, 50 en 2.0.1) ;
// modèle vide = tous les modèles du fabricant
const vendorField = (location) => ({
  in: [location],
  isString: true,
  trim: true,
  isLength: { options: { min: 1, max: 50 } },
  errorMessage: 'VALIDATION_VENDOR',
});
const modelField = (location) => ({
  in: [location],
  optional: true,
  isString: true,
  trim: true,
  isLength: { options: { max: 50 } },
  errorMessage: 'VALIDATION_MODEL',
});

const VendorErrorCodesQuery = {
  vendor: vendorField('query'),
  model: modelField('query'),
};

const VendorErrorCodesImportQuery = {
  vendor: vendorField('query'),
  model: modelField('query'),
  mode: {
    in: ['query'],
    optional: true,
    isIn: { options: [['merge', 'replace']] },
    errorMessage: 'VALIDATION_IMPORT_MODE',
  },
};

const VendorErrorCodeFields = {
  code: {
    in: ['body'],
    isString: true,
    trim: true,
    isLength: { options: { min: 1, max: 50 } },
    errorMessage: 'VALIDATION_VENDOR_CODE',
  },
  label: {
    in: ['body'],
    isString: true,
    trim: true,
    isLength: { options: { min: 1, max: 500 } },
    errorMessage: 'VALIDATION_VENDOR_CODE_LABEL',
  },
  details: {
    in: ['body'],
    optional: { options: { values: 'null' } },
    isString: true,
    trim: true,
    isLength: { options: { max: 2000 } },
    errorMessage: 'VALIDATION_VENDOR_CODE_DETAILS',
  },
};

const VendorErrorCode = {
  vendor: vendorField('body'),
  model: modelField('body'),
  ...VendorErrorCodeFields,
};

const OcppCommand = {
  method: {
    in: ['body'],
    isString: true,
    isLength: { options: { min: 1, max: 64 } },
    matches: { options: /^[A-Za-z][A-Za-z0-9]*$/ },
    errorMessage: 'VALIDATION_OCPP_METHOD',
  },
  params: { in: ['body'], optional: true, isObject: true, errorMessage: 'VALIDATION_OCPP_PARAMS' },
};

const ChargepointConfigUpdate = {
  key: {
    in: ['params'],
    isString: true,
    isLength: { options: { min: 1, max: 64 } },
    matches: { options: /^[a-zA-Z0-9_.-]+$/ },
    errorMessage: 'VALIDATION_CONFIG_KEY',
  },
  value: {
    in: ['body'],
    isString: true,
    isLength: { options: { min: 1, max: 1024 } },
    errorMessage: 'VALIDATION_CONFIG_VALUE',
  },
};

const InitConfig = {
  key: {
    in: ['body'],
    isString: true,
    isLength: { options: { min: 1, max: 64 } },
    matches: { options: /^[a-zA-Z0-9_.-]+$/ },
    errorMessage: 'VALIDATION_CONFIG_KEY',
  },
  value: {
    in: ['body'],
    isString: true,
    isLength: { options: { min: 1, max: 1024 } },
    errorMessage: 'VALIDATION_CONFIG_VALUE',
  },
};

const InitConfigUpdate = {
  value: {
    in: ['body'],
    isString: true,
    isLength: { options: { min: 1, max: 1024 } },
    optional: { options: { nullable: true } },
    errorMessage: 'VALIDATION_CONFIG_VALUE',
  },
  enabled: {
    in: ['body'],
    isBoolean: true,
    toBoolean: true,
    optional: { options: { nullable: true } },
  },
};

const OCPP_VAR_COMPONENT_REGEX = /^[a-zA-Z0-9_.-]+$/;
const OCPP_VAR_NAME_REGEX = /^[a-zA-Z0-9_.-]+$/;
const OCPP_ATTRIBUTE_VALUES = ['Actual', 'Target', 'MinSet', 'MaxSet'];

const InitVariable = {
  component: {
    in: ['body'],
    isString: true,
    isLength: { options: { min: 1, max: 64 } },
    matches: { options: OCPP_VAR_COMPONENT_REGEX },
    errorMessage: 'VALIDATION_VARIABLE_COMPONENT',
  },
  variable: {
    in: ['body'],
    isString: true,
    isLength: { options: { min: 1, max: 64 } },
    matches: { options: OCPP_VAR_NAME_REGEX },
    errorMessage: 'VALIDATION_VARIABLE_NAME',
  },
  attribute: {
    in: ['body'],
    isString: true,
    isIn: { options: [OCPP_ATTRIBUTE_VALUES] },
    optional: { options: { nullable: true } },
    errorMessage: 'VALIDATION_VARIABLE_ATTRIBUTE',
  },
  value: {
    in: ['body'],
    isString: true,
    isLength: { options: { min: 0, max: 1024 } },
    errorMessage: 'VALIDATION_CONFIG_VALUE',
  },
  enabled: {
    in: ['body'],
    isBoolean: true,
    toBoolean: true,
    optional: { options: { nullable: true } },
  },
  // Instance de la variable dans le Device Model (ex. MessageTimeout « Default ») ; vide = aucune
  instance: {
    in: ['body'],
    optional: { options: { values: 'falsy' } },
    isString: true,
    trim: true,
    isLength: { options: { min: 0, max: 50 } },
    matches: { options: OCPP_VAR_NAME_REGEX },
    errorMessage: 'VALIDATION_VARIABLE_INSTANCE',
  },
};

const InitVariableUpdate = {
  value: {
    in: ['body'],
    isString: true,
    isLength: { options: { min: 0, max: 1024 } },
    optional: { options: { nullable: true } },
    errorMessage: 'VALIDATION_CONFIG_VALUE',
  },
  enabled: {
    in: ['body'],
    isBoolean: true,
    toBoolean: true,
    optional: { options: { nullable: true } },
  },
};

const NotificationPreferences = {
  preferences: {
    in: ['body'],
    isArray: { options: { min: 0, max: 200 } },
    errorMessage: 'VALIDATION_PREF_ARRAY',
  },
  'preferences.*.event_type': {
    in: ['body'],
    isString: true,
    isLength: { options: { min: 1, max: 64 } },
    trim: true,
    errorMessage: 'VALIDATION_PREF_EVENT',
  },
  'preferences.*.channel': {
    in: ['body'],
    isIn: { options: [['email', 'pushover', 'webpush']] },
    errorMessage: 'VALIDATION_PREF_CHANNEL',
  },
  'preferences.*.enabled': {
    in: ['body'],
    isIn: { options: [[0, 1, true, false]] },
    errorMessage: 'VALIDATION_PREF_ENABLED',
  },
};

const PushSubscribe = {
  'subscription.endpoint': {
    in: ['body'],
    isURL: true,
    isLength: { options: { min: 1, max: 2048 } },
    errorMessage: 'VALIDATION_PUSH_ENDPOINT',
  },
  'subscription.keys.p256dh': {
    in: ['body'],
    isString: true,
    isLength: { options: { min: 20, max: 512 } },
    errorMessage: 'VALIDATION_PUSH_P256DH',
  },
  'subscription.keys.auth': {
    in: ['body'],
    isString: true,
    isLength: { options: { min: 8, max: 128 } },
    errorMessage: 'VALIDATION_PUSH_AUTH',
  },
};

const PushUnsubscribe = {
  endpoint: {
    in: ['body'],
    optional: true,
    isURL: true,
    isLength: { options: { min: 1, max: 2048 } },
    errorMessage: 'VALIDATION_PUSH_ENDPOINT',
  },
};

const PendingChargepointIdentity = {
  identity: {
    in: ['params'],
    matches: { options: /^[A-Z0-9-_]*$/ },
    isLength: { options: { min: 5, max: 45 } },
    trim: true,
    errorMessage: 'VALIDATION_CHARGEPOINT_IDENTITY',
  },
};

const NotificationsLogQuery = {
  limit: {
    in: ['query'],
    optional: true,
    isInt: { options: { min: 1, max: 200 } },
    toInt: true,
    errorMessage: 'VALIDATION_LIMIT',
  },
};

const CreateChargingProfile = {
  connector_id: {
    in: ['body'],
    isInt: { options: { min: 0 } },
    toInt: true,
    errorMessage: 'VALIDATION_CONNECTOR_ID',
  },
  stack_level: {
    in: ['body'],
    optional: { options: { values: 'falsy' } },
    isInt: { options: { min: 0, max: 99 } },
    toInt: true,
    errorMessage: 'VALIDATION_STACK_LEVEL',
  },
  profile_purpose: {
    in: ['body'],
    isIn: { options: [['ChargePointMaxProfile', 'TxDefaultProfile', 'ChargingStationMaxProfile']] },
    errorMessage: 'VALIDATION_PROFILE_PURPOSE',
  },
  profile_kind: {
    in: ['body'],
    isIn: { options: [['Absolute', 'Recurring', 'Relative']] },
    errorMessage: 'VALIDATION_PROFILE_KIND',
  },
  recurrency_kind: {
    in: ['body'],
    optional: { options: { nullable: true } },
    isIn: { options: [['Daily', 'Weekly']] },
    errorMessage: 'VALIDATION_RECURRENCY_KIND',
  },
  valid_from: {
    in: ['body'],
    optional: { options: { nullable: true } },
    isISO8601: true,
    ...isoDateTimeSanitizer,
    errorMessage: 'VALIDATION_DATE_FROM',
  },
  valid_to: {
    in: ['body'],
    optional: { options: { nullable: true } },
    isISO8601: true,
    ...isoDateTimeSanitizer,
    errorMessage: 'VALIDATION_DATE_TO',
  },
  // Ancrage du calendrier des profils Absolute / Recurring (défaut calculé côté serveur)
  start_schedule: {
    in: ['body'],
    optional: { options: { nullable: true } },
    isISO8601: true,
    ...isoDateTimeSanitizer,
    errorMessage: 'VALIDATION_START_SCHEDULE',
  },
  charging_rate_unit: {
    in: ['body'],
    isIn: { options: [['W', 'A']] },
    errorMessage: 'VALIDATION_CHARGING_RATE_UNIT',
  },
  schedule_periods: {
    in: ['body'],
    isArray: { options: { min: 1, max: 99 } },
    errorMessage: 'VALIDATION_SCHEDULE_PERIODS',
  },
  'schedule_periods.*.startPeriod': {
    in: ['body'],
    isInt: { options: { min: 0 } },
    toInt: true,
    errorMessage: 'VALIDATION_PERIOD_START',
  },
  'schedule_periods.*.limit': {
    in: ['body'],
    isFloat: { options: { min: 0 } },
    toFloat: true,
    errorMessage: 'VALIDATION_PERIOD_LIMIT',
  },
  'schedule_periods.*.numberPhases': {
    in: ['body'],
    optional: { options: { nullable: true } },
    isInt: { options: { min: 1, max: 3 } },
    toInt: true,
    errorMessage: 'VALIDATION_PERIOD_PHASES',
  },
};

const ClearChargingProfileFilter = {
  profile_id: {
    in: ['body'],
    optional: { options: { nullable: true } },
    isInt: { options: { gt: 0 } },
    toInt: true,
    errorMessage: 'VALIDATION_PROFILE_ID',
  },
  connector_id: {
    in: ['body'],
    optional: { options: { nullable: true } },
    isInt: { options: { min: 0 } },
    toInt: true,
    errorMessage: 'VALIDATION_CONNECTOR_ID',
  },
  profile_purpose: {
    in: ['body'],
    optional: { options: { nullable: true } },
    isIn: { options: [['ChargePointMaxProfile', 'TxDefaultProfile', 'ChargingStationMaxProfile']] },
    errorMessage: 'VALIDATION_PROFILE_PURPOSE',
  },
  stack_level: {
    in: ['body'],
    optional: { options: { nullable: true } },
    isInt: { options: { min: 0, max: 99 } },
    toInt: true,
    errorMessage: 'VALIDATION_STACK_LEVEL',
  },
};

const GetCompositeSchedule = {
  connector_id: {
    in: ['body'],
    isInt: { options: { min: 0 } },
    toInt: true,
    errorMessage: 'VALIDATION_CONNECTOR_ID',
  },
  duration: {
    in: ['body'],
    isInt: { options: { min: 1 } },
    toInt: true,
    errorMessage: 'VALIDATION_DURATION',
  },
  charging_rate_unit: {
    in: ['body'],
    optional: { options: { nullable: true } },
    isIn: { options: [['W', 'A']] },
    errorMessage: 'VALIDATION_CHARGING_RATE_UNIT',
  },
};

const CreateReservation = {
  connector_id: {
    in: ['body'],
    isInt: { options: { min: 1 } },
    toInt: true,
    errorMessage: 'VALIDATION_CONNECTOR_ID',
  },
  id_tag: {
    in: ['body'],
    isString: true,
    isLength: { options: { min: 1, max: 20 } },
    trim: true,
    errorMessage: 'VALIDATION_ID_TAG',
  },
  expiry_date: {
    in: ['body'],
    isISO8601: true,
    ...isoDateTimeSanitizer,
    errorMessage: 'VALIDATION_EXPIRY_DATE',
  },
};

const ReservationIdParam = {
  reservationId: {
    in: ['params'],
    isInt: { options: { min: 1 } },
    toInt: true,
    errorMessage: 'VALIDATION_ID',
  },
};

const EvseDetails = {
  evse_name: {
    in: ['body'],
    optional: { options: { nullable: true } },
    matches: { options: /^[a-zA-ZÀ-Ÿ0-9-_ ]*$/ },
    isLength: { options: { min: 0, max: 50 } },
    trim: true,
    errorMessage: 'VALIDATION_EVSE_NAME',
  },
};

function isValidAdminCleanupDate(v) {
  return /^\d{4}-\d{2}-\d{2}$/.test(v) || /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v);
}

const AdminCleanupBeforeRequired = {
  before: {
    in: ['body'],
    custom: {
      options: (v) => {
        if (typeof v === 'string' && isValidAdminCleanupDate(v)) return true;
        throw new Error('VALIDATION_BEFORE');
      },
    },
  },
};

const AdminCleanupBeforeOptional = {
  before: {
    in: ['body'],
    optional: true,
    custom: {
      options: (v) => {
        if (v == null || (typeof v === 'string' && isValidAdminCleanupDate(v))) return true;
        throw new Error('VALIDATION_BEFORE');
      },
    },
  },
};

const AdminNotificationLogCleanupQuery = {
  before: {
    in: ['query'],
    custom: {
      options: (v) => {
        if (typeof v === 'string' && isValidAdminCleanupDate(v)) return true;
        throw new Error('VALIDATION_BEFORE');
      },
    },
  },
};

const AdminChargepointsCompareQuery = {
  ids: {
    in: ['query'],
    custom: {
      options: (v) => {
        if (typeof v !== 'string') throw new Error('VALIDATION_IDS');
        const parts = v.split(',');
        if (parts.length < 2 || parts.length > 4) throw new Error('VALIDATION_IDS');
        if (!parts.every((p) => /^\d+$/.test(p))) throw new Error('VALIDATION_IDS');
        return true;
      },
    },
  },
};

module.exports = {
  User,
  UserUpdate,
  Site,
  UserSite,
  ChargePoint,
  ChargePointSite,
  ConnectorDetails,
  EvseDetails,
  IdTag,
  UserProfile,
  ForgotPassword,
  ResetPassword,
  ResendSetupPassword,
  Login,
  IdParam,
  SiteIdParam,
  SiteUserParams,
  UserRole,
  UserDisabled,
  BadgeCorrection,
  UserSitesAssignment,
  SiteUserPatch,
  StartCharge,
  UserStartCharge,
  UserStartChargeIdTagsQuery,
  StopCharge,
  TransactionsQuery,
  ReimbursementQuery,
  UserTransactionsQuery,
  OcppMessagesQuery,
  IdTagEventsQuery,
  ErrorEventsQuery,
  VendorErrorCodesQuery,
  VendorErrorCodesImportQuery,
  VendorErrorCode,
  VendorErrorCodeFields,
  OcppCommand,
  ChargepointConfigUpdate,
  InitConfig,
  InitConfigUpdate,
  InitVariable,
  InitVariableUpdate,
  NotificationPreferences,
  PushSubscribe,
  PushUnsubscribe,
  PendingChargepointIdentity,
  NotificationsLogQuery,
  CreateChargingProfile,
  ClearChargingProfileFilter,
  GetCompositeSchedule,
  CreateReservation,
  ReservationIdParam,
  AdminCleanupBeforeRequired,
  AdminCleanupBeforeOptional,
  AdminNotificationLogCleanupQuery,
  AdminChargepointsCompareQuery,
};
