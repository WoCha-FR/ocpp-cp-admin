-- Dictionnaire des codes d'erreur fournisseur (vendorErrorCode 1.6, techCode 2.0.1).
-- Les tables de codes changent d'un modèle à l'autre chez un même fabricant : la clé est
-- fabricant + modèle (chargepoints.vendor / chargepoints.model, reçus dans le BootNotification).
-- model = '' : entrée valable pour tous les modèles du fabricant, utilisée seulement quand le
-- modèle exact de la borne n'a pas ce code. Codes conservés en texte (zéros de tête), en
-- majuscules ; comparaisons insensibles à la casse.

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
