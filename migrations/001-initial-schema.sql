-- Migration 001: Schéma initial
-- Création de toutes les tables de base

CREATE TABLE IF NOT EXISTS sites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sname TEXT(75) UNIQUE NOT NULL,
  address TEXT,
  currency TEXT DEFAULT 'EUR',
  timezone TEXT DEFAULT 'Europe/Paris',
  default_price_per_kwh REAL,
  archived_at TEXT,
  auto_web_badge INTEGER NOT NULL DEFAULT 1 CHECK (auto_web_badge IN (0, 1)),
  created_at TEXT DEFAULT (datetime('now'))
);

-- Grilles datées (migration 014) : chacune s'applique à partir de valid_from (jour local du site)
-- jusqu'à la suivante ; avant la première, la grille « depuis l'origine » (sites.default_price_per_kwh
-- et tranches sans version_id)
CREATE TABLE IF NOT EXISTS site_tariff_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id INTEGER NOT NULL,
  valid_from TEXT NOT NULL,
  default_price_per_kwh REAL,
  created_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE,
  UNIQUE (site_id, valid_from)
);

CREATE TABLE IF NOT EXISTS site_tariff_periods (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id INTEGER NOT NULL,
  label TEXT,
  days TEXT NOT NULL DEFAULT '1,2,3,4,5,6,7',
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  price_per_kwh REAL NOT NULL,
  version_id INTEGER REFERENCES site_tariff_versions(id) ON DELETE CASCADE,
  FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_site_tariff_periods_site ON site_tariff_periods(site_id);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  useremail TEXT UNIQUE NOT NULL,
  password TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('admin','user')),
  shortname TEXT,
  langue TEXT DEFAULT 'fr',
  auth_gglid TEXT UNIQUE,
  ntif_pushuser TEXT DEFAULT NULL,
  ntif_pushtokn TEXT DEFAULT NULL,
  created_at TEXT DEFAULT (datetime('now')),
  last_login TEXT DEFAULT NULL,
  disabled_at TEXT
);

CREATE TABLE IF NOT EXISTS user_sites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  site_id INTEGER NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('manager', 'user') ),
  authorized INTEGER(1) DEFAULT 1 CHECK (authorized IN (0, 1)),
  created_at TEXT DEFAULT (datetime('now') ),
  FOREIGN KEY (user_id)
  REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (site_id)
  REFERENCES sites(id) ON DELETE CASCADE,
  UNIQUE (user_id,site_id)
);

CREATE TABLE IF NOT EXISTS users_password_resets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  token TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used INTEGER(1) DEFAULT 0 CHECK (used IN (0, 1)),
  created_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS chargepoints (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  identity TEXT(45) UNIQUE NOT NULL,
  cpname TEXT(75),
  password TEXT,
  mode INTEGER(1) DEFAULT 1 CHECK(mode IN (1,2,3)),
  authorized INTEGER(1) DEFAULT 1 CHECK(authorized IN (0,1)),
  ocpp_version TEXT DEFAULT NULL,   -- NULL = version inconnue
  vendor TEXT(25),
  model TEXT(20),
  serial_number TEXT(25),
  firmware_version TEXT(50),
  iccid TEXT(20),
  imsi TEXT(20),
  meter_sn TEXT(25),
  meter_type TEXT(25),
  meter_value INTEGER DEFAULT 0,
  site_id INTEGER,
  cpstatus TEXT DEFAULT 'Unavailable',
  last_heartbeat TEXT,
  error_code TEXT DEFAULT 'NoError',
  error_info TEXT,
  vendor_id TEXT,
  vendor_error_code TEXT,
  connected INTEGER DEFAULT 0,
  connected_wss INTEGER DEFAULT 0,
  endpoint_address TEXT,
  feat_trigger INTEGER DEFAULT 0,
  feat_firmware INTEGER DEFAULT 0,
  feat_local_list INTEGER DEFAULT 0,
  feat_reservation INTEGER DEFAULT 0,
  feat_smartcharging INTEGER DEFAULT 0,
  has_connector0 INTEGER DEFAULT 0,
  initialized INTEGER DEFAULT 0,
  archived_at TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (site_id) REFERENCES sites(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS evses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chargepoint_id INTEGER NOT NULL REFERENCES chargepoints(id),
  evse_id INTEGER NOT NULL, -- OCPP EVSE number
  evse_name TEXT,
  status TEXT DEFAULT 'Available',
  created_at TEXT DEFAULT (datetime('now')),
  UNIQUE (chargepoint_id, evse_id)
);

CREATE TABLE IF NOT EXISTS connectors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chargepoint_id INTEGER NOT NULL,
  evse_id INTEGER, -- NULL pour les bornes 1.6
  connector_id INTEGER NOT NULL,
  connector_name TEXT,
  cnstatus TEXT DEFAULT 'Available',
  cnstatus_raw TEXT, -- statut brut 2.0.1 avant normalisation
  error_code TEXT DEFAULT 'NoError',
  info TEXT,
  vendor_id TEXT,
  vendor_error_code TEXT,
  meter_value INTEGER,
  connector_power INTEGER,
  connector_type TEXT,
  updated_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (chargepoint_id) REFERENCES chargepoints(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS chargepoint_config (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chargepoint_id INTEGER NOT NULL,
  key TEXT NOT NULL,
  value TEXT,
  readonly INTEGER DEFAULT 0,
  updated_at TEXT DEFAULT (datetime('now')),
  is_override INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (chargepoint_id) REFERENCES chargepoints(id) ON DELETE CASCADE,
  UNIQUE(chargepoint_id, key)
);

CREATE TABLE IF NOT EXISTS chargepoint_variables (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  chargepoint_id INTEGER NOT NULL,
  component      TEXT NOT NULL,
  variable       TEXT NOT NULL,
  attribute      TEXT NOT NULL DEFAULT 'Actual',  -- Actual | Target | MinSet | MaxSet
  instance       TEXT NOT NULL DEFAULT '',
  evse_id        INTEGER NOT NULL DEFAULT 0,
  connector_id   INTEGER NOT NULL DEFAULT 0,
  value          TEXT,
  readonly       INTEGER DEFAULT 0,
  is_override    INTEGER NOT NULL DEFAULT 0,
  updated_at     TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (chargepoint_id) REFERENCES chargepoints(id) ON DELETE CASCADE,
  UNIQUE (chargepoint_id, component, variable, attribute, instance, evse_id, connector_id)
);

CREATE TABLE IF NOT EXISTS chargepoint_init_config (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,
  value TEXT NOT NULL,
  enabled INTEGER DEFAULT 1 CHECK(enabled IN (0,1)),
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS chargepoint_init_variables (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  component   TEXT NOT NULL,                    -- nom du composant OCPP 2.0.1
  variable    TEXT NOT NULL,                    -- nom de la variable
  attribute   TEXT NOT NULL DEFAULT 'Actual',   -- Actual | Target | MinSet | MaxSet
  instance    TEXT NOT NULL DEFAULT '',         -- instance de la variable ('' = aucune)
  value       TEXT NOT NULL,
  enabled     INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (component, variable, attribute, instance)
);

CREATE TABLE IF NOT EXISTS charging_profiles (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  chargepoint_id      INTEGER NOT NULL REFERENCES chargepoints(id) ON DELETE CASCADE,
  profile_id          INTEGER NOT NULL,           -- chargingProfileId (OCPP)
  connector_id        INTEGER NOT NULL DEFAULT 0, -- 0 = borne entière (1.6) / null = CS (2.0.1)
  evse_id             INTEGER,                    -- OCPP 2.0.1 seulement
  stack_level         INTEGER NOT NULL DEFAULT 0,
  profile_purpose     TEXT NOT NULL,              -- ChargePointMaxProfile | TxDefaultProfile (1.6) | ChargingStationMaxProfile | TxDefaultProfile (2.0.1)
  profile_kind        TEXT NOT NULL,              -- Absolute | Recurring | Relative
  recurrency_kind     TEXT,                       -- Daily | Weekly
  valid_from          TEXT,                       -- ISO datetime
  valid_to            TEXT,                       -- ISO datetime
  charging_rate_unit  TEXT NOT NULL DEFAULT 'W',  -- W | A
  schedule_json       TEXT NOT NULL,              -- JSON complet du chargingSchedule (ou tableau pour 2.0.1)
  ocpp_version        TEXT NOT NULL DEFAULT '1.6',
  status              TEXT NOT NULL DEFAULT 'Pending', -- Pending | Accepted | Rejected
  created_at          TEXT DEFAULT (datetime('now')),
  updated_at          TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS reservations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chargepoint_id INTEGER NOT NULL REFERENCES chargepoints(id) ON DELETE CASCADE,
  connector_id INTEGER,           -- OCPP 1.6 : connectorId (NULL si 2.0.1)
  evse_id INTEGER,                -- OCPP 2.0.1 : evseId (NULL si 1.6)
  reservation_id INTEGER NOT NULL,
  id_tag TEXT NOT NULL,
  expiry_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Pending',
  created_at TEXT DEFAULT (datetime('now')),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL
);

-- transaction_id : généré par le CSMS en 1.6, par la borne en 2.0.1 (unique pour cette borne
-- seulement) → unicité par (chargepoint_id, transaction_id).
-- status : Active | Completed | Rejected (démarrage refusé par le CSMS : énergie gardée, jamais facturée)
-- closed_by : station (arrêt envoyé par la borne) | server (clôture heuristique du serveur,
-- corrigeable par l'arrêt réel de la borne) | NULL (en cours ou antérieure à la migration 010)
-- site_id / user_id / user_name / tag_category : figés au démarrage (site de la borne, titulaire
-- et catégorie du badge), sans clé étrangère pour survivre aux suppressions (migration 013)
CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  transaction_id TEXT(36),
  chargepoint_id INTEGER NOT NULL,
  evse_id INTEGER, -- référence EVSE 2.0.1
  connector_id INTEGER NOT NULL,
  charging_state TEXT,
  id_tag TEXT,
  id_token_type TEXT,
  start_source TEXT DEFAULT 'rfid' CHECK(start_source IN ('rfid', 'web', 'local', 'remote')),
  meter_start INTEGER,
  meter_stop INTEGER,
  start_time TEXT,
  stop_time TEXT,
  stop_reason TEXT,
  status TEXT DEFAULT 'Active',
  power INTEGER,
  energy INTEGER,
  cost REAL,
  cost_currency TEXT,
  cost_details TEXT,
  closed_by TEXT CHECK (closed_by IN ('station', 'server')),
  site_id INTEGER,
  user_id INTEGER,
  user_name TEXT,
  tag_category TEXT CHECK (tag_category IN ('pro', 'perso')),
  UNIQUE (chargepoint_id, transaction_id),
  FOREIGN KEY (chargepoint_id) REFERENCES chargepoints(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_transactions_cp_status ON transactions(chargepoint_id, status);
CREATE INDEX IF NOT EXISTS idx_transactions_site ON transactions(site_id, start_time);
CREATE INDEX IF NOT EXISTS idx_transactions_user ON transactions(user_id, start_time);

-- Journal des corrections d'une session (migration 014) : badge corrigé ou coût recalculé
-- après un tarif saisi en retard ; instantané avant / après pour les régularisations
CREATE TABLE IF NOT EXISTS transaction_corrections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  transaction_id INTEGER NOT NULL,
  site_id INTEGER,
  kind TEXT NOT NULL CHECK (kind IN ('badge', 'tariff')),
  reason TEXT,
  author_id INTEGER,
  author_name TEXT,
  old_id_tag TEXT,
  new_id_tag TEXT,
  old_user_id INTEGER,
  new_user_id INTEGER,
  old_user_name TEXT,
  new_user_name TEXT,
  old_category TEXT,
  new_category TEXT,
  old_cost REAL,
  new_cost REAL,
  old_currency TEXT,
  new_currency TEXT,
  energy_wh INTEGER,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_tx_corrections_tx ON transaction_corrections(transaction_id);
CREATE INDEX IF NOT EXISTS idx_tx_corrections_site ON transaction_corrections(site_id, created_at);

CREATE TABLE IF NOT EXISTS transactions_values (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chargepoint_id INTEGER NOT NULL,
  transaction_id TEXT(36) NOT NULL,
  energie TEXT,
  courant TEXT,
  soc TEXT,
  temperature TEXT,
  tension TEXT,
  frequence TEXT,
  UNIQUE (chargepoint_id, transaction_id),
  FOREIGN KEY (chargepoint_id, transaction_id)
    REFERENCES transactions(chargepoint_id, transaction_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS ocpp_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chargepoint_id INTEGER NOT NULL,
  origin TEXT NOT NULL CHECK(origin IN ('chargepoint','csms','system')),
  message_type TEXT NOT NULL CHECK(message_type IN ('CALL','CALLRESULT','CALLERROR','EVENT')),
  action TEXT,
  payload TEXT,
  timestamp TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (chargepoint_id) REFERENCES chargepoints(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS id_tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  id_tag TEXT (36) NOT NULL,
  token_type TEXT DEFAULT 'ISO14443', -- ISO14443 | KeyCode | MacAddress…
  group_id_token TEXT, -- groupIdToken 2.0.1
  user_id INTEGER,
  site_id INTEGER,
  active INTEGER (1) DEFAULT 1 CHECK (active IN (0, 1)),
  expiry_date TEXT,
  description TEXT,
  category TEXT NOT NULL DEFAULT 'perso' CHECK (category IN ('pro', 'perso')), -- pro = remboursable
  created_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE SET NULL,
  FOREIGN KEY (site_id) REFERENCES sites (id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS id_tags_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chargepoint_id INTEGER NOT NULL,
  connector_id INTEGER,
  id_tag TEXT NOT NULL,
  status TEXT NOT NULL,
  reason TEXT,
  source TEXT DEFAULT 'authorize',
  timestamp TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (chargepoint_id) REFERENCES chargepoints(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS notification_preferences (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'email',
  enabled INTEGER(1) DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  UNIQUE (user_id, event_type, channel)
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  endpoint TEXT NOT NULL UNIQUE,
  keys_p256dh TEXT NOT NULL,
  keys_auth TEXT NOT NULL,
  user_agent TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS notification_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  channel TEXT NOT NULL,
  title TEXT,
  body TEXT,
  success INTEGER(1) DEFAULT 1,
  error_message TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS error_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chargepoint_id INTEGER NOT NULL REFERENCES chargepoints(id),
  ocpp_version TEXT NOT NULL DEFAULT '1.6',
  event_type TEXT NOT NULL,
  connector_id INTEGER,
  status TEXT,
  error_code TEXT,
  vendor_id TEXT,
  vendor_error_code TEXT,
  evse_id INTEGER,
  component TEXT,
  variable TEXT,
  severity INTEGER,
  tech_code TEXT,
  tech_info TEXT,
  info TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Dictionnaire des codes d'erreur fournisseur : clé fabricant + modèle ('' = tous les modèles)
CREATE TABLE IF NOT EXISTS vendor_error_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  vendor TEXT NOT NULL COLLATE NOCASE,
  model TEXT NOT NULL DEFAULT '' COLLATE NOCASE,
  code TEXT NOT NULL COLLATE NOCASE,
  label TEXT NOT NULL,
  details TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (vendor, model, code)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_connectors_unique ON connectors(chargepoint_id, COALESCE(evse_id, 0), connector_id);
CREATE INDEX IF NOT EXISTS idx_user_token ON users_password_resets(token);
CREATE UNIQUE INDEX IF NOT EXISTS idx_id_tag_site ON id_tags(id_tag, COALESCE(site_id, 0));
CREATE INDEX IF NOT EXISTS idx_auth_events_cp ON id_tags_events(chargepoint_id, timestamp);
CREATE INDEX IF NOT EXISTS idx_auth_events_tag ON id_tags_events(id_tag);
CREATE INDEX IF NOT EXISTS idx_notif_prefs_user ON notification_preferences(user_id);
CREATE INDEX IF NOT EXISTS idx_push_subs_user ON push_subscriptions(user_id);
CREATE INDEX IF NOT EXISTS idx_notif_log_user ON notification_log(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_charging_profiles_cp ON charging_profiles(chargepoint_id, connector_id, stack_level);
CREATE INDEX IF NOT EXISTS idx_ocpp_messages_cp_ts ON ocpp_messages(chargepoint_id, timestamp);
CREATE INDEX IF NOT EXISTS idx_error_events_cp_ts ON error_events(chargepoint_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_error_events_ts ON error_events(created_at DESC);

INSERT OR IGNORE INTO users (useremail, password, role, shortname) VALUES ('admin@admin.com', '$2b$10$OHSdpl41Wv4kFwtYqfmyRu2rjEzi1QI3n6W33S1gn1PVn5Ue4mTTG', 'admin', 'Admin');
INSERT OR IGNORE INTO chargepoint_init_config (key, value, enabled) VALUES
  ('HeartbeatInterval', '600', 1),
  ('WebSocketPingInterval', '60', 0),
  ('ConnectionTimeOut', '60', 0),
  ('StopTransactionOnEVSideDisconnect', 'true', 0),
  ('UnlockConnectorOnEVSideDisconnect', 'true', 0),
  ('StopTransactionOnInvalidId', 'true', 0),
  ('TransactionMessageAttempts', '3', 0),
  ('TransactionMessageRetryInterval', '60', 0),
  ('MeterValueSampleInterval', '60', 0),
  ('MeterValuesSampledData', 'Energy.Active.Import.Register,Power.Active.Import', 0),
  ('ClockAlignedDataInterval', '0', 0),
  ('LocalPreAuthorize', 'true', 0),
  -- Démarrages à distance sans Authorize préalable (badges générés ADMIN / MGR-x / WEB-x)
  ('AuthorizeRemoteTxRequests', 'false', 1),
  ('AllowOfflineTxForUnknownId', 'false', 0),
  ('MinimumStatusDuration', '0', 0),
  ('ResetRetries', '3', 0),
  ('LocalAuthListEnabled', 'false', 0);
INSERT OR IGNORE INTO chargepoint_init_variables (component, variable, value, enabled) VALUES
  -- OCPPCommCtrlr — Communication OCPP
  ('OCPPCommCtrlr', 'HeartbeatInterval',       '600', 1),   -- secondes (0 = utiliser intervalle réseau)
  ('OCPPCommCtrlr', 'WebSocketPingInterval',   '60', 0),    -- secondes
  ('OCPPCommCtrlr', 'ResetRetries',            '3', 0),
  -- (MessageTimeout, MessageAttempts, MessageAttemptInterval : variables à instance, voir plus bas)
  -- TxCtrlr — Gestion des transactions
  ('TxCtrlr', 'EVConnectionTimeOut',           '60', 0),    -- secondes, was ConnectionTimeOut
  ('TxCtrlr', 'StopTxOnEVSideDisconnect',      'true', 0),  -- was StopTransactionOnEVSideDisconnect
  ('TxCtrlr', 'StopTxOnInvalidId',             'true', 0),  -- was StopTransactionOnInvalidId
  ('TxCtrlr', 'TxStartPoint',                  'PowerPathClosed', 0),
  ('TxCtrlr', 'TxStopPoint',                   'EVConnected', 0),
  ('TxCtrlr', 'MaxEnergyOnInvalidId',          '0', 0),     -- Wh, 0 = désactivé
  -- SampledDataCtrlr — Mesures périodiques
  ('SampledDataCtrlr', 'Enabled',              'true', 0),
  ('SampledDataCtrlr', 'TxUpdatedInterval',    '60', 0),   -- secondes, was MeterValueSampleInterval
  ('SampledDataCtrlr', 'TxUpdatedMeasurands',  'Energy.Active.Import.Register,Power.Active.Import', 0),
  ('SampledDataCtrlr', 'TxStartedMeasurands',  '', 0),
  ('SampledDataCtrlr', 'TxEndedMeasurands',    'Energy.Active.Import.Register', 0),
  -- AlignedDataCtrlr — Mesures alignées sur l'horloge
  ('AlignedDataCtrlr', 'Interval',             '0', 0),    -- secondes, was ClockAlignedDataInterval
  -- AuthCtrlr — Autorisation
  ('AuthCtrlr', 'AuthorizeRemoteStart',        'false', 1),  -- badges générés : pas d'Authorize préalable
  ('AuthCtrlr', 'LocalAuthorizeOffline',       'true', 0),
  ('AuthCtrlr', 'LocalPreAuthorize',           'true', 0),  -- was LocalPreAuthorize
  ('AuthCtrlr', 'OfflineTxForUnknownIdEnabled','false', 0), -- was AllowOfflineTxForUnknownId
  ('AuthCtrlr', 'DisableRemoteAuthorization',  'false', 0),
  -- LocalAuthListCtrlr — Liste locale d'autorisation
  ('LocalAuthListCtrlr', 'Enabled',            'false', 0), -- was LocalAuthListEnabled
  -- ClockCtrlr — Horloge
  ('ClockCtrlr', 'TimeSource',                 'Heartbeat', 0),
  ('ClockCtrlr', 'TimeOffset',                 '+00:00', 0), -- décalage RFC 3339
  -- ReservationCtrlr — Réservations
  ('ReservationCtrlr', 'Enabled',              'false', 0),
  ('ReservationCtrlr', 'NonEvseSpecific',       'false', 0),
  -- SmartChargingCtrlr — Smart charging
  ('SmartChargingCtrlr', 'Enabled',            'false', 0),
  ('SmartChargingCtrlr', 'PeriodsPerSchedule', '3', 0),
  ('SmartChargingCtrlr', 'Phases3to1',         'false', 0),
  -- DisplayMessageCtrlr — Messages affichés
  ('DisplayMessageCtrlr', 'Enabled',           'false', 0);
-- Variables qui n'existent qu'avec une instance (Device Model 2.0.1)
INSERT OR IGNORE INTO chargepoint_init_variables (component, variable, instance, value, enabled) VALUES
  ('OCPPCommCtrlr', 'MessageTimeout',          'Default',          '30', 0),  -- secondes
  ('OCPPCommCtrlr', 'MessageAttempts',         'TransactionEvent', '3', 0),   -- was TransactionMessageAttempts
  ('OCPPCommCtrlr', 'MessageAttemptInterval',  'TransactionEvent', '60', 0);  -- was TransactionMessageRetryInterval
