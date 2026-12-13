# OCPP CP Admin

**Système de gestion de bornes de recharge (CSMS)** pour opérateurs de charge (CPO), compatible avec les protocoles **OCPP 1.6-J** et **OCPP 2.0.1**.

OCPP CP Admin permet de superviser et piloter une infrastructure de recharge pour véhicules électriques : gestion des bornes, des utilisateurs, des transactions de charge, alertes en temps réel et tableau de bord analytique.

> **🇬🇧 [English version](README.md)**

---

## Table des matières

- [Fonctionnalités](#fonctionnalités)
- [Architecture](#architecture)
- [Prérequis](#prérequis)
- [Installation](#installation)
  - [Node.js](#installation-nodejs)
  - [Docker / Docker Compose](#installation-docker)
  - [Bare-metal (systemd)](#déploiement-bare-metal-systemd)
- [Variables d'environnement](#variables-denvironnement)
- [Configuration](#configuration)
  - [Général](#général)
  - [Interface Web (WebUI)](#interface-web-webui)
  - [Serveur OCPP](#serveur-ocpp)
  - [Notifications](#notifications)
  - [Authentification Google OAuth](#authentification-google-oauth)
  - [Rétention des données](#rétention-des-données)
  - [Pages légales](#pages-légales)
- [Certificats TLS](#certificats-tls)
  - [HTTPS — Interface Web](#https--interface-web)
  - [WSS — Serveur OCPP](#wss--serveur-ocpp-profils-de-sécurité-2--3)
- [Démarrage](#démarrage)
- [Tarification de l'énergie](#tarification-de-lénergie)
- [Badges professionnels / personnels et exports de remboursement](#badges-professionnels--personnels-et-exports-de-remboursement)
- [Codes d'erreur fournisseur](#codes-derreur-fournisseur)
- [Cycle de vie des données](#cycle-de-vie-des-données)
  - [Principes](#principes)
  - [Règles par élément](#règles-par-élément)
  - [Procédures courantes](#procédures-courantes)
  - [Rétention automatique](#rétention-automatique)
- [Rôles et permissions](#rôles-et-permissions)
- [Protocole OCPP (1.6 et 2.0.1)](#protocole-ocpp-16-et-201)
  - [Opérations supportées — OCPP 1.6](#opérations-supportées--ocpp-16)
  - [Opérations supportées — OCPP 2.0.1](#opérations-supportées--ocpp-201)
  - [Séquence d'initialisation](#séquence-dinitialisation)
  - [Gestion des transactions](#gestion-des-transactions)
  - [Démarrages à distance](#démarrages-à-distance)
  - [Connexion des bornes](#connexion-des-bornes)
  - [Profils de sécurité](#profils-de-sécurité)
  - [Heartbeat et surveillance des connexions](#heartbeat-et-surveillance-des-connexions)
- [Notifications](#système-de-notifications)
- [Journalisation](#journalisation)
- [Internationalisation](#internationalisation)
- [Scripts de développement](#scripts-de-développement)
- [Base de données](#base-de-données)
  - [Sauvegarde](#sauvegarde)
  - [Tables principales](#tables-principales)

---

## Fonctionnalités

### Gestion des bornes de recharge
- Enregistrement manuel ou découverte automatique des bornes
- Approbation des bornes en attente de connexion
- Affectation des bornes à des sites (une borne sans site est inactive : aucune recharge n'y démarre)
- Archivage et restauration d'une borne, remplacement d'une borne par changement d'identifiant OCPP en gardant son historique — voir [Cycle de vie des données](#cycle-de-vie-des-données)
- Bornes OCPP 1.6 et OCPP 2.0.1 côte à côte (bornes multi-EVSE prises en charge en 2.0.1)
- Supervision en temps réel (statut connecteur, heartbeat, erreurs)
- Configuration à distance des bornes (GetConfiguration / ChangeConfiguration en 1.6, GetBaseReport / SetVariables en 2.0.1) et configuration par défaut appliquée automatiquement à la première connexion
- Historique des messages OCPP (CALL / CALLRESULT / CALLERROR)

### Gestion des sites et utilisateurs
- Architecture multi-sites
- Rôles hiérarchiques : Admin, Manager, Utilisateur
- Autorisation par site et par utilisateur
- Authentification locale (email / mot de passe) ou Google OAuth 2.0
- Réinitialisation de mot de passe par email avec jeton sécurisé
- Archivage des sites, désactivation des comptes, suppression d'un compte par anonymisation — voir [Cycle de vie des données](#cycle-de-vie-des-données)

### Transactions et suivi de charge
- Suivi des transactions actives et terminées
- Données temps réel : énergie (Wh), puissance (W), courant (A par phase), état de charge (SOC %), température (°C), tension (V par phase), fréquence (Hz)
- Historique des transactions avec filtres ; les sessions refusées au démarrage (badge non autorisé) sont conservées avec le statut *Refusée*, jamais facturées — voir [Gestion des transactions](#gestion-des-transactions)
- Un redémarrage du serveur (mise à jour d'image…) n'interrompt pas les charges en cours : les sessions restent actives et sont réconciliées à la reconnexion des bornes
- Sessions clôturées par le serveur (message de fin perdu, connecteur revenu disponible…) corrigées par l'arrêt réel de la borne quand il arrive ensuite ; clôture manuelle d'une session restée active (borne qui ne revient pas)
- Export CSV des transactions (avec les colonnes de coût lorsqu'un tarif est configuré) ; les cellules qui pourraient être lues comme une formule de tableur (`=`, `+`, `-`, `@`…) sont précédées d'une apostrophe
- Tarification du kWh par site (tranches horaires, jours de la semaine, grilles datées), coût de chaque session figé à la clôture — voir [Tarification de l'énergie](#tarification-de-lénergie)
- Site, salarié et catégorie du badge figés au démarrage de chaque session : modifier ensuite un badge, un compte ou une borne ne réécrit pas l'historique
- Correction tracée du badge d'une session, régularisations dans l'export remboursement
- Tableau de bord personnel pour les utilisateurs

### Historique des événements d'erreur
- Journal persistant des erreurs matérielles/réseau : fautes `StatusNotification`, déconnexions (après la période de grâce), timeouts heartbeat
- Les erreurs connecteur sont classées selon le statut reçu avec le code d'erreur : **Panne borne** (`Faulted` sur le connecteur 0), **Panne connecteur** (`Faulted`) ou **Avertissement** (code d'erreur sans `Faulted`, par exemple `HighTemperature` pendant une charge qui continue ; en OCPP 2.0.1, `Problem` sans statut `Faulted`). La colonne *Statut* affiche le statut OCPP au moment de l'alerte
- Signification des codes fournisseur (`vendorErrorCode` 1.6, `techCode` 2.0.1) affichée sous le code, selon le fabricant et le modèle de la borne — voir [Codes d'erreur fournisseur](#codes-derreur-fournisseur)
- Dictionnaire des codes d'erreur fournisseur par fabricant et modèle (page **Configuration** > onglet **Codes fournisseur**) : saisie, import / export CSV
- Vue globale filtrable par borne, type d'événement, version OCPP et plage de dates
- Accessible aux managers et administrateurs
- Mise à jour temps réel via WebSocket

### Gestion des badges RFID
- Création et gestion de badges (ID Tags), avec une catégorie **professionnel / personnel** — voir [Badges professionnels / personnels et exports de remboursement](#badges-professionnels--personnels-et-exports-de-remboursement)
- Génération automatique de badges pour les démarrages à distance (`ADMIN`, `MGR-<site>`, `WEB-<utilisateur>`), refusés lorsqu'ils sont présentés comme carte RFID — voir [Démarrages à distance](#démarrages-à-distance)
- Suivi des expirations et des rejets d'autorisation

### Profils de charge (Charging Profiles)
- Création et application de profils de charge sur les bornes via `SetChargingProfile`
- Types supportés : `ChargePointMaxProfile` (limite globale de la borne) et `TxDefaultProfile` (profil par défaut de transaction)
- Planification périodique (hebdomadaire) ou relative avec puissance configurable par plage horaire
- Les profils absolus et récurrents sont ancrés par un « départ du calendrier » (`startSchedule`, facultatif) : laissé vide, un profil absolu démarre à son début de validité (ou maintenant) et un profil récurrent à minuit UTC du jour ; les débuts de période sont des secondes depuis cette origine. Les profils de limite maximale s'appliquent à la borne entière (connecteur 0)
- Effacement ciblé ou global des profils via `ClearChargingProfile`
- Profils gérés renvoyés à l'initialisation de la borne (première connexion, **Réinitialiser**, changement d'identifiant) ; ensuite, la borne les conserve, y compris à ses reconnexions et redémarrages. Le bouton **Réinitialiser et réappliquer** efface les profils de la borne et lui renvoie ceux enregistrés

### Réservations de connecteurs
- Réservation d'un connecteur (1.6) ou d'un EVSE (2.0.1) pour un badge RFID donné via `ReserveNow`
- Annulation à la demande via `CancelReservation`
- Expiration automatique : par `StatusNotification` / `ReservationStatusUpdate` (2.0.1), et par une surveillance côté serveur qui libère les réservations dont la date d'expiration est passée

### Notifications multi-canaux
- **Email** (SMTP via Nodemailer)
- **Web Push** (notifications navigateur via Service Worker)
- **Pushover** (notifications push mobiles)
- 22 types d'événements avec filtrage par rôle
- Préférences par utilisateur et par canal

### Tableau de bord et analytique
- Statistiques en temps réel : bornes connectées, transactions actives, états des connecteurs
- KPIs de charge : énergie, durée, fréquence
- Graphiques historiques (plage de dates configurable)

### Sécurité et monitoring
- Détection de connexions en boucle (flapping)
- Détection d'identités dupliquées (même identifiant depuis plusieurs IPs)
- Rate limiting par adresse IP : 10 échecs de connexion / 15 min, 5 demandes de mot de passe oublié / 15 min, 300 requêtes API non authentifiées / min (adresse lue derrière le reverse proxy si `webui.trustProxy`)
- En-têtes de sécurité HTTP (Helmet)
- Journalisation structurée avec rotation des fichiers
- Génération automatique de certificats clients mTLS par borne (CA locale intégrée)
- Enforcement optionnel des profils de sécurité OCPP, par version (1.6 / 2.0.1) — WS/WSS+Auth, WSS+mTLS

### Application web progressive (PWA)
- Installable sur desktop et mobile (Web App Manifest)
- Interface responsive (mobile-first)
- Thème clair/sombre
- Notifications push via Service Worker
- Point d'accès `/healthz` pour le monitoring
- Point d'accès `/metrics` au format Prometheus (protection optionnelle par bearer token)

### Administration système
- Informations système : version de l'application, uptime, mémoire Node.js, taille de la base SQLite, environnement (versions de Node.js, SQLite et OpenSSL, système, conteneur, fuseau horaire, niveau de log), schéma de la base (dernière migration appliquée, avec un avertissement si la base a été mise à jour par une version plus récente de l'application), bornes connectées, compteurs d'enregistrements par table
- Certificats : échéance du certificat HTTPS de l'interface, des certificats du serveur OCPP WSS (RSA/ECDSA), de la racine de la chaîne WSS, de la CA des certificats clients (manuelle ou locale) et des certificats clients des bornes, avec une alerte à moins de 30 jours (seul le premier certificat d'un fichier de chaîne est lu)
- E-mail de test : envoie un e-mail de test à l'administrateur connecté pour vérifier la configuration SMTP (`notifs.mail`), avec l'erreur du serveur de messagerie affichée en cas d'échec ; limité à 5 envois par 15 minutes
- Archive de sauvegarde (ZIP) téléchargeable : base SQLite (sûre en WAL, sans interruption de service) + certificats critiques (CA cliente locale, certificats par borne, CA mTLS manuelle) ; la date de la dernière archive générée depuis cette page est affichée sous le bouton (dans `<dbname>.last-backup.json` à côté de la base), avec une alerte s'il n'y en a aucune ou si elle date de plus de 30 jours
- Nettoyage des données historiques avec filtre par date : courbes de mesures (les transactions elles-mêmes sont conservées), messages OCPP, événements ID tags, événements d'erreur, journal des notifications, réservations expirées — ainsi qu'un VACUUM de la base
- Rétention automatique quotidienne (durées configurables, aperçu de ce qui serait effacé) — voir [Rétention automatique](#rétention-automatique)
- Console OCPP brute : envoi de n'importe quelle commande avec des paramètres JSON libres à une borne connectée, avec un historique en session
- Comparaison des paramètres OCPP entre bornes de même version OCPP, avec mise en évidence des écarts et des valeurs forcées (overrides)
- Réservée aux administrateurs

---

## Architecture

```
┌─────────────────────────────────────────────────────────┐
│                   Navigateur / Mobile                   │
└──────────────────┬──────────────────────────────────────┘
                   │ HTTP/HTTPS
┌──────────────────▼──────────────────────────────────────┐
│         Serveur Web Express (Port 3000/3001)            │
│  ┌────────────────────────────────────────────────────┐ │
│  │ API REST                                           │ │
│  │ Auth, Sites, Utilisateurs, Bornes, Transactions    │ │
│  │ Notifications, Tableau de bord                     │ │
│  └────────────────────────────────────────────────────┘ │
└──────────────────┬──────────────────────────────────────┘
                   │
    ┌──────────────┼──────────────┐
    │              │              │
┌───▼─────┐  ┌─────▼────┐  ┌──────▼──────┐
│ SQLite  │  │ Sessions │  │ Diffusion   │
│  (BDD)  │  │ (SQLite) │  │ temps réel  │
└─────────┘  └──────────┘  └─────────────┘
                   │
┌──────────────────▼──────────────────────────────────────┐
│         Serveur OCPP (WS Port 9000 / WSS Port 9001)     │
│  ┌────────────────────────────────────────────────────┐ │
│  │ OCPP 1.6 / 2.0.1 RPC                               │ │
│  │ Authentification (mot de passe + certificat client)│ │
│  │ Handlers : Boot, Authorize, Transactions ...       │ │
│  │ Commandes distantes : RemoteStart, ChangeConfig... │ │
│  └────────────────────────────────────────────────────┘ │
└──────────────────┬──────────────────────────────────────┘
                   │ WebSocket OCPP 1.6 / 2.0.1
          ┌────────▼────────┐
          │  Bornes EVSE    │
          └─────────────────┘
```

### Stack technique

| Composant | Technologie |
|---|---|
| Runtime | Node.js 22 |
| Framework web | Express 5 |
| Base de données | SQLite 3 (better-sqlite3, mode WAL) |
| Protocole OCPP | ocpp-rpc (OCPP 1.6-J et OCPP 2.0.1) |
| Authentification | Passport.js (local + Google OAuth 2.0) |
| Hachage mot de passe | bcryptjs |
| Sécurité HTTP | Helmet, express-rate-limit |
| Email | Nodemailer |
| Push Web | web-push |
| Journalisation | Winston + rotation quotidienne |
| i18n | i18next |
| Linting | ESLint + Prettier |

---

## Prérequis

- **Node.js** >= 22
- **npm** >= 10
- Ou **Docker** / **Docker Compose**

---

## Installation

### Installation Node.js

```bash
# Cloner le dépôt
git clone <url-du-depot>
cd ocpp-cp-admin

# Installer les dépendances
npm install

# Copier la configuration exemple
cp config/config.sample.json config/config.json
```

Éditez `config/config.json` selon vos besoins (voir la section [Configuration](#configuration)).

### Installation Docker

L'image est disponible sur **GitHub Container Registry** et **Docker Hub** :

```bash
docker pull ghcr.io/wocha-fr/ocpp-cp-admin:latest
# ou
docker pull wocha/ocpp-cp-admin:latest
```

Six fichiers Docker Compose sont disponibles dans le dossier `docker/`, adaptés à différents scénarios de déploiement :

| Fichier | Description |
|---|---|
| `docker-compose.http.yml` | App seule — HTTP + WS (ports 3000/9000) |
| `docker-compose.https.yml` | App seule — HTTPS + WSS (ports 3001/9000/9001, certbot inclus) |
| `docker-compose.yml` | Stack complète : Traefik (HTTPS, TLS termination) + App + FTP |
| `docker-compose.tls.yml` | Stack complète : Traefik (HTTPS + WSS passthrough) + export certs + App + FTP |
| `docker-compose.traefik-ext.yml` | Comme `docker-compose.yml`, avec un Traefik existant (externe) |
| `docker-compose.tls-ext.yml` | Comme `docker-compose.tls.yml`, avec un Traefik existant (externe) |

```bash
# Exemple : stack complète avec Traefik
docker compose -f docker/docker-compose.yml up -d

# Exemple : app seule HTTP
docker compose -f docker/docker-compose.http.yml up -d
```

Les stacks avec Traefik incluent :
- **Reverse proxy** avec routage par nom d'hôte (`cpadmin.local`, `ws.cpadmin.local`)
- **Serveur FTP** pour la récupération des diagnostics de bornes
- **Support Let's Encrypt** (variante TLS)
- **TCP passthrough** pour le WSS OCPP avec authentification par certificat client (variante TLS)

Consultez le fichier [`docker/README.md`](docker/README.md) pour le détail de chaque compose.

**Ports exposés :**

| Port | Usage |
|------|-------|
| 3000 | Interface Web (HTTP) |
| 3001 | Interface Web (HTTPS, si activé) |
| 9000 | Serveur OCPP (WebSocket) |
| 9001 | Serveur OCPP (WebSocket Secure, si activé) |

**Volumes :**

| Volume | Contenu |
|--------|---------|
| `/app/config` | Configuration, base de données et certificats (`certs/`) |
| `/app/logs` | Fichiers de journalisation |
| `/app/public/img` | Images statiques |
| `/app/locales-custom` | Fichiers de locale personnalisés (ajout ou surcharge de traductions) |

Le point d'accès `/healthz` est utilisé pour le health check Docker (HTTP GET, toutes les 30s).

Le point d'accès `/metrics` expose des métriques au format Prometheus (bornes, transactions, connecteurs par statut, uptime, heap). Accessible sans authentification par défaut ; définir `metrics.bearerToken` (ou `CPADMIN_METRICS_TOKEN`) pour exiger un bearer token.

Au premier démarrage, si `config/config.json` n'existe pas, il est créé automatiquement depuis `config.sample.json`.

L'entrypoint s'exécute en root pour copier les fichiers par défaut et corriger les permissions des volumes, puis bascule vers un utilisateur non-root dédié (`app`) via `su-exec`.

### Déploiement bare-metal (systemd)

Pour les serveurs sans Docker, un fichier unit systemd est fourni dans `scripts/`.

**1. Créer un utilisateur dédié et déployer l'application :**

```bash
sudo useradd --system --no-create-home --shell /usr/sbin/nologin ocpp-cp-admin
sudo mkdir -p /opt/ocpp-cp-admin
sudo cp -r . /opt/ocpp-cp-admin
sudo chown -R ocpp-cp-admin:ocpp-cp-admin /opt/ocpp-cp-admin
cd /opt/ocpp-cp-admin && sudo -u ocpp-cp-admin npm ci --omit=dev
```

**2. Configurer les variables d'environnement :**

```bash
# Copier le template et renseigner les valeurs
sudo mkdir -p /etc/ocpp-cp-admin
sudo cp scripts/env.example /etc/ocpp-cp-admin/env
sudo nano /etc/ocpp-cp-admin/env
sudo chmod 600 /etc/ocpp-cp-admin/env

# Puis décommenter la ligne EnvironmentFile= dans le fichier unit :
# EnvironmentFile=/etc/ocpp-cp-admin/env
```

Consultez [`scripts/env.example`](scripts/env.example) pour la liste complète des variables disponibles.

**3. Installer et démarrer le service :**

```bash
sudo cp scripts/ocpp-cp-admin.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now ocpp-cp-admin

# Consulter les logs
journalctl -u ocpp-cp-admin -f
```

---

## Variables d'environnement

Les valeurs de `config.json` peuvent être surchargées par variables d'environnement. Le fichier JSON reste la base de configuration ; les variables d'environnement prennent le dessus si elles sont définies.

### Déploiement / URLs

| Variable | Config JSON | Exemple |
|---|---|---|
| `CPADMIN_PUBLIC_URL` | `webui.publicUrl` | `https://cpadmin.example.com` |
| `CPADMIN_HTTP_HOST` | `webui.httpHost` | `0.0.0.0` |
| `CPADMIN_TRUST_PROXY` | `webui.trustProxy` | `true` (requis derrière un reverse proxy) |
| `CPADMIN_OCPP_WS_URL` | `ocpp.ocppWsUrl` | `ws://ws.example.com` |
| `CPADMIN_OCPP_WSS_URL` | `ocpp.wss.ocppWsUrl` | `wss://ws.example.com:9001` |
| `CPADMIN_OCPP_WSS_ROOT_CA_FILE` | `ocpp.wss.rootCaFile` | `certs/isrg-root-x1.pem` (voir [Root CA — dépannage du certificat serveur WSS](#root-ca--dépannage-du-certificat-serveur-wss)) |
| `CPADMIN_DIAGNOSTICS_URL` | `ocpp.diagnosticsLocation` | `ftp://ftp.example.com` |
| `CPADMIN_SESSION_SECRET` | `webui.sessionSecret` | |

### Configuration générale

| Variable | Config JSON | Exemple |
|---|---|---|
| `CPADMIN_LOGLEVEL` | `loglevel` | `debug`, `info`, `error` |
| `LOG_CONSOLE` | *(pas d'équivalent JSON)* | `true` — force l'affichage des logs en console (utile pour déboguer temporairement en production) |
| `CPADMIN_LANGUAGE` | `language` | Tout code locale du dossier `locales/` (ex. `fr`, `en`) |
| `CPADMIN_CPO_NAME` | `cpoName` | `Mon CPO` |

### Activation des fonctionnalités

| Variable | Config JSON | Exemple |
|---|---|---|
| `CPADMIN_WEBUI_HTTPS_ENABLED` | `webui.https.enabled` | `true` (activer le HTTPS natif sur l'interface web) |
| `CPADMIN_OCPP_WSS_ENABLED` | `ocpp.wss.enabled` | `true` (activer le WSS natif sur le serveur OCPP) |
| `CPADMIN_OCPP_WSS_PROXY_PROTOCOL` | `ocpp.wss.proxyProtocol` | `true` (WSS derrière Traefik en TCP passthrough : adresse réelle des bornes) |

### Comportement OCPP

| Variable | Config JSON | Exemple |
|---|---|---|
| `CPADMIN_OCPP_STRICT_MODE` | `ocpp.strictMode` | `false` (désactiver la validation stricte des messages OCPP par les schémas JSON) |
| `CPADMIN_OCPP_CALL_TIMEOUT` | `ocpp.callTimeoutSeconds` | `45` |
| `CPADMIN_OCPP_WS_RATE_LIMIT` | `ocpp.wsRateLimitPerMinute` | `10` (connexions OCPP par minute et par adresse IP, `0` = sans limite) |
| `CPADMIN_OCPP_AUTO_ADD` | `ocpp.autoAddUnknownChargepoints` | `false` (`true` enregistre automatiquement les bornes inconnues — à éviter sur un serveur exposé à Internet) |
| `CPADMIN_OCPP_PENDING_UNKNOWN` | `ocpp.pendingUnknownChargepoints` | `true` (mettre les bornes inconnues en attente d'approbation) |
| `CPADMIN_OCPP_V16_ENABLED` | `ocpp.v16.enabled` | `false` (désactiver le support OCPP 1.6) |
| `CPADMIN_OCPP_V16_ENFORCE_SECURITY_PROFILE` | `ocpp.v16.enforceSecurityProfile` | `true` (voir [Enforcement des profils de sécurité OCPP](#enforcement-des-profils-de-sécurité-ocpp)) |
| `CPADMIN_OCPP_V201_ENABLED` | `ocpp.v201.enabled` | `true` (activer le support OCPP 2.0.1) |
| `CPADMIN_OCPP_V201_ENFORCE_SECURITY_PROFILE` | `ocpp.v201.enforceSecurityProfile` | `true` (voir [Enforcement des profils de sécurité OCPP](#enforcement-des-profils-de-sécurité-ocpp)) |
| `CPADMIN_OCPP_TRUST_PROXY_PROTO` | `ocpp.trustProxyProto` | `true` (derrière un reverse proxy type Traefik) |

### Configuration mail

| Variable | Config JSON | Exemple |
|---|---|---|
| `CPADMIN_MAIL_ENABLED` | `notifs.mail.enabled` | `true` |
| `CPADMIN_MAIL_FROM` | `notifs.mail.from` | `CPADMIN <noreply@example.com>` |
| `CPADMIN_MAIL_HOST` | `notifs.mail.transport.host` | |
| `CPADMIN_MAIL_PORT` | `notifs.mail.transport.port` | |
| `CPADMIN_MAIL_USER` | `notifs.mail.transport.auth.user` | |
| `CPADMIN_MAIL_PASS` | `notifs.mail.transport.auth.pass` | |
| `CPADMIN_MAIL_SECURE` | `notifs.mail.transport.secure` | `true` (SSL/TLS dès la connexion) |

### Configuration WebPush

| Variable | Config JSON | Exemple |
|---|---|---|
| `CPADMIN_WEBPUSH_ENABLED` | `notifs.webpush.enabled` | `true` |
| `CPADMIN_VAPID_PUBLIC_KEY` | `notifs.webpush.vapidPublicKey` | |
| `CPADMIN_VAPID_PRIVATE_KEY` | `notifs.webpush.vapidPrivateKey` | |
| `CPADMIN_VAPID_SUBJECT` | `notifs.webpush.vapidSubject` | `mailto:admin@example.com` |

### Configuration Pushover

| Variable | Config JSON | Exemple |
|---|---|---|
| `CPADMIN_PUSHOVER_ENABLED` | `notifs.pushover.enabled` | `true` |

### Désactivation par défaut d'événements

| Variable | Config JSON | Exemple |
|---|---|---|
| `CPADMIN_NOTIF_DISABLED_EVENTS` | `notifs.defaultDisabledEvents` | `connector_available,connector_unavailable` |
| `CPADMIN_NOTIF_RECONNECT_GRACE_PERIOD` | `notifs.reconnectGracePeriodSeconds` | `60` (secondes avant une notification « hors ligne ») |
| `CPADMIN_NOTIF_AVAILABILITY_DEBOUNCE` | `notifs.availabilityDebounceSeconds` | `5` (secondes avant une notification disponible / indisponible) |

### Configuration Google Auth

| Variable | Config JSON | Exemple |
|---|---|---|
| `CPADMIN_GOOGLE_AUTH_ENABLED` | `auth.google.enabled` | `true` |
| `CPADMIN_GOOGLE_CLIENT_ID` | `auth.google.client_id` | |
| `CPADMIN_GOOGLE_CLIENT_SECRET` | `auth.google.client_secret` | |

### Métriques Prometheus

| Variable | Config JSON | Exemple |
|---|---|---|
| `CPADMIN_METRICS_TOKEN` | `metrics.bearerToken` | `mon-token-secret` |

> Si non défini, `/metrics` est accessible sans authentification (adapté aux réseaux privés/Docker).

### Durées de rétention

| Variable | Config JSON | Exemple |
|---|---|---|
| `CPADMIN_RETENTION_ENABLED` | `retention.enabled` | `true` — active l'effacement automatique quotidien (absent du fichier : inactif) |
| `CPADMIN_RETENTION_OCPP_MESSAGES_DAYS` | `retention.ocppMessagesDays` | `90` |
| `CPADMIN_RETENTION_REJECTIONS_DAYS` | `retention.rejectionsDays` | `365` (événements de badge : autorisations, rejets) |
| `CPADMIN_RETENTION_ERROR_EVENTS_DAYS` | `retention.errorEventsDays` | `365` |
| `CPADMIN_RETENTION_RESERVATIONS_DAYS` | `retention.reservationsDays` | `365` (réservations terminées) |
| `CPADMIN_RETENTION_NOTIFICATIONS_DAYS` | `retention.notificationsDays` | `365` |
| `CPADMIN_RETENTION_METER_VALUES_DAYS` | `retention.meterValuesDays` | `730` (courbes de mesure ; le coût figé reste) |
| `CPADMIN_RETENTION_SESSIONS_DAYS` | `retention.sessionsDays` | `1825` (sessions anonymisées, jamais supprimées) |

> Durées en jours ; `0` = jamais. Voir [Rétention automatique](#rétention-automatique).

> Les booléens (`true`/`false`) et les nombres sont convertis automatiquement.
> Les secrets sont toujours traités comme des chaînes de caractères.

---

## Configuration

Le fichier de configuration est `config/config.json`. En mode développement (`NODE_ENV=development`), le fichier `config/config.dev.json` est utilisé s'il existe.

Les valeurs du fichier de configuration peuvent être surchargées par variables d'environnement (voir la section [Variables d'environnement](#variables-denvironnement)).

### Éditeur de configuration (UI)

Les administrateurs peuvent modifier la configuration directement depuis l'interface web via **Paramètres → Configuration**. L'éditeur affiche tous les paramètres regroupés par section dans un tableau à trois colonnes :

- **Valeur fichier** — la valeur actuellement stockée dans `config.json`
- **Variable d'env.** — le nom de la variable d'environnement associée et sa valeur courante (ou *non définie* si absente)
- **Nouvelle valeur** — champ éditable pré-rempli avec la valeur effective (la surcharge env a priorité sur la valeur fichier)

Les champs obligatoires sont validés avant l'enregistrement. L'application redémarre automatiquement après une sauvegarde réussie.

> Les variables d'environnement sont affichées à titre informatif uniquement — elles ne peuvent pas être modifiées depuis l'interface. L'éditeur écrit uniquement dans `config.json`.

### Général

| Paramètre | Type | Défaut | Description |
|---|---|---|---|
| `loglevel` | string | `"error"` | Niveau de log : `error`, `warn`, `info`, `debug`, `trace` (`trace` ajoute le PEM complet des certificats clients, très verbeux) |
| `language` | string | `"fr"` | Langue par défaut de l'application (tout code locale du dossier `locales/`, ex. `fr`, `en`) |
| `dbname` | string | `"cpadmin.db"` | Nom du fichier de base de données SQLite |
| `cpoName` | string | `"CP Admin"` | Nom de l'organisation (affiché dans l'interface) |

### Interface Web (WebUI)

```json
"webui": {
  "httpHost": "localhost",
  "httpPort": 3000,
  "trustProxy": false,
  "publicUrl": "http://localhost:3000",
  "sessionSecret": "",
  "https": {
    "enabled": false,
    "httpsPort": 3001,
    "certFile": "certs/server.crt",
    "keyFile": "certs/server.key"
  }
}
```

| Paramètre | Description |
|---|---|
| `httpHost` | Adresse d'écoute HTTP (`0.0.0.0` pour écouter sur toutes les interfaces) |
| `httpPort` | Port HTTP |
| `trustProxy` | Activer si derrière un reverse proxy (`true` ou nombre de proxies) |
| `publicUrl` | URL publique de l'application (utilisée dans les emails, le callback Google OAuth) |
| `sessionSecret` | Clé secrète pour les sessions (générée automatiquement si vide à chaque démarrage) |
| `https.enabled` | Activer le serveur HTTPS |
| `https.httpsPort` | Port HTTPS |
| `https.certFile` / `keyFile` | Chemins vers les fichiers certificat et clé TLS (relatifs au dossier `config/`) |

### Serveur OCPP

```json
"ocpp": {
  "host": "0.0.0.0",
  "wsPort": 9000,
  "strictMode": true,
  "callTimeoutSeconds": 45,
  "wsRateLimitPerMinute": 10,
  "autoAddUnknownChargepoints": false,
  "pendingUnknownChargepoints": true,
  "trustProxyProto": false,
  "ocppWsUrl": "ws://ws.cpadmin.local:9000",
  "diagnosticsLocation": "ftp://example.com/diagnostics",
  "v16":  { "enabled": true, "enforceSecurityProfile": false },
  "v201": { "enabled": false, "enforceSecurityProfile": false },
  "wss": {
    "enabled": false,
    "wssPort": 9001,
    "strictClientCert": false,
    "proxyProtocol": false,
    "ocppWsUrl": "wss://ws.cpadmin.local:9001",
    "rsa": { "certFile": "...", "keyFile": "..." },
    "ecdsa": { "certFile": "...", "keyFile": "..." },
    "caFile": "",
    "rootCaFile": "",
    "clientCa": {
      "certFile": "certs/clients/ca.crt",
      "keyFile": "certs/clients/ca.key",
      "certValidityDays": 1825
    }
  }
}
```

| Paramètre | Description |
|---|---|
| `host` | Adresse d'écoute du serveur OCPP |
| `wsPort` | Port WebSocket (WS) |
| `strictMode` | Mode strict OCPP (validation des messages) |
| `callTimeoutSeconds` | Délai d'attente en secondes pour la réponse à un appel OCPP |
| `wsRateLimitPerMinute` | Connexions OCPP acceptées par minute et par adresse IP (10 par défaut, `0` = sans limite). Les bornes d'un site derrière une même box partagent une adresse IP et se reconnectent ensemble après une coupure : prévoir au moins leur nombre |
| `autoAddUnknownChargepoints` | Ajouter automatiquement les bornes inconnues qui se connectent |
| `pendingUnknownChargepoints` | Mettre les bornes inconnues en attente d'approbation admin |
| `trustProxyProto` | Faire confiance à l'en-tête `X-Forwarded-Proto` (`https` / `wss`) pour reconnaître une connexion WSS terminée en amont par un reverse proxy (ex. Traefik) qui transmet ensuite en WS clair à l'application : la borne est affichée connectée en WSS et les logs l'indiquent. Aucun effet sur l'authentification. À n'activer que derrière un tel proxy — voir [Enforcement des profils de sécurité OCPP](#enforcement-des-profils-de-sécurité-ocpp) |
| `ocppWsUrl` | URL WebSocket OCPP à communiquer (pour la configuration des bornes) |
| `diagnosticsLocation` | URL de destination pour l'upload des diagnostics |
| `v16.enabled` | Activer le support OCPP 1.6 (défaut : `true`) — mettre à `false` pour désactiver ; un warning est loggué et toutes les connexions sont rejetées si les deux versions sont désactivées |
| `v16.enforceSecurityProfile` | Rejeter les connexions OCPP 1.6 qui ne respectent aucun des 3 profils de sécurité reconnus par le spec (défaut : `false`) — voir [Enforcement des profils de sécurité OCPP](#enforcement-des-profils-de-sécurité-ocpp) |
| `v201.enabled` | Activer le support OCPP 2.0.1 (défaut : `false`) — voir [Opérations supportées — OCPP 2.0.1](#opérations-supportées--ocpp-201) |
| `v201.enforceSecurityProfile` | Rejeter les connexions OCPP 2.0.1 qui ne respectent aucun des 3 profils de sécurité reconnus par le spec (défaut : `false`) — voir [Enforcement des profils de sécurité OCPP](#enforcement-des-profils-de-sécurité-ocpp) |
| `wss.enabled` | Activer le WebSocket Secure (TLS) |
| `wss.strictClientCert` | Exiger un certificat client valide |
| `wss.proxyProtocol` | Lire l'adresse réelle des bornes dans l'en-tête PROXY protocol (v1 ou v2) envoyé avant le TLS par un reverse proxy en TCP passthrough (défaut : `false`) — voir [Enforcement des profils de sécurité OCPP](#enforcement-des-profils-de-sécurité-ocpp) |
| `wss.rsa` / `ecdsa` | Certificats serveur pour WSS (double algorithme supporté, chemins relatifs au dossier `config/`) |
| `wss.caFile` | Autorité de certification pour la validation des certificats clients (chemin relatif au dossier `config/`) — sans rapport avec `rootCaFile` ci-dessous, utilisé uniquement pour les certificats clients entrants (mTLS, Security Profile 3) |
| `wss.rootCaFile` | Certificat racine pour dépanner les échecs de connexion des bornes — voir [Root CA — dépannage du certificat serveur WSS](#root-ca--dépannage-du-certificat-serveur-wss) |
| `wss.clientCa` | CA locale utilisée pour émettre automatiquement un certificat client par borne (`certFile`/`keyFile`, auto-initialisée au premier certificat généré) et durée de validité par défaut des certificats émis (`certValidityDays`) — voir [Génération automatique de certificats clients](#génération-automatique-de-certificats-clients) |

### Notifications

```json
"notifs": {
  "authRejectThreshold": 3,
  "authRejectWindowMinutes": 5,
  "flapThreshold": 4,
  "flapWindowMinutes": 2,
  "refusedCooldownMinutes": 60,
  "reconnectGracePeriodSeconds": 60,
  "availabilityDebounceSeconds": 5,
  "mail": {
    "enabled": false,
    "from": "CPADMIN <noreply@cpadmin.local>",
    "transport": {
      "host": "smtp.example.com",
      "port": 587,
      "secure": false,
      "auth": { "user": "...", "pass": "..." }
    }
  },
  "webpush": {
    "enabled": false,
    "vapidSubject": "mailto:admin@example.com",
    "vapidPublicKey": "",
    "vapidPrivateKey": ""
  },
  "pushover": {
    "enabled": false
  }
}
```

| Paramètre | Description |
|---|---|
| `authRejectThreshold` | Nombre de rejets d'autorisation RFID avant notification |
| `authRejectWindowMinutes` | Fenêtre de temps pour le comptage des rejets RFID (minutes) |
| `flapThreshold` | Nombre de connexions d'une borne dans la fenêtre avant alerte flapping (toute connexion acceptée compte, même après une déconnexion propre) |
| `flapWindowMinutes` | Fenêtre de temps pour la détection de flapping (minutes) |
| `refusedCooldownMinutes` | Délai entre deux notifications `chargepoint_refused` pour la même identité (défaut : 60 min) |
| `reconnectGracePeriodSeconds` | Délai de grâce en secondes avant l'envoi de la notification hors ligne. Si la borne se reconnecte dans ce délai, les notifications offline et online sont supprimées (défaut : `60`) |
| `availabilityDebounceSeconds` | Délai de debounce (secondes) avant envoi des notifications Available/Unavailable. Évite les alertes parasites des bornes qui alternent rapidement le statut à la connexion (défaut : `5`) |
| `mail.enabled` | Activer les notifications par email |
| `mail.from` | Adresse d'expéditeur |
| `mail.transport` | Configuration du transport SMTP (Nodemailer) |
| `webpush.enabled` | Activer les notifications Web Push |
| `webpush.vapid*` | Clés VAPID pour Web Push (à générer) |
| `pushover.enabled` | Activer les notifications Pushover |
| `defaultDisabledEvents` | Événements désactivés par défaut pour les utilisateurs sans préférences enregistrées (liste comma via env) |

### Authentification Google OAuth

```json
"auth": {
  "google": {
    "enabled": false,
    "client_id": "",
    "client_secret": ""
  }
}
```

Si activé, les utilisateurs peuvent se connecter via leur compte Google. Le compte Google est associé par adresse email à un utilisateur existant. L'URL de callback OAuth est dérivée de `webui.publicUrl`.

### Rétention des données

```json
"retention": {
  "enabled": true,
  "ocppMessagesDays": 90,
  "rejectionsDays": 365,
  "errorEventsDays": 365,
  "reservationsDays": 365,
  "notificationsDays": 365,
  "meterValuesDays": 730,
  "sessionsDays": 1825
}
```

| Paramètre | Défaut | Description |
|---|---|---|
| `enabled` | `false` si la clé est absente | Active l'effacement automatique (un passage par jour). `config.sample.json` l'active : une **installation neuve** le démarre actif, une **instance mise à jour** (dont le `config.json` n'a pas cette clé) le garde inactif jusqu'à ce que l'admin l'active |
| `ocppMessagesDays` | `90` | Journal OCPP (messages échangés avec les bornes) |
| `rejectionsDays` | `365` | Événements de badge (autorisations et rejets) |
| `errorEventsDays` | `365` | Alertes et erreurs des bornes |
| `reservationsDays` | `365` | Réservations terminées (honorées, annulées, expirées) |
| `notificationsDays` | `365` | Journal des notifications envoyées |
| `meterValuesDays` | `730` | Courbes de mesure des sessions (le coût figé et son détail restent) |
| `sessionsDays` | `1825` | Sessions : **anonymisées**, jamais supprimées |

Durées en jours, `0` = jamais. Fonctionnement détaillé : [Rétention automatique](#rétention-automatique).

---

### Pages légales

L'application expose deux routes publiques (accessibles sans authentification) :

| URL | Contenu |
|---|---|
| `/privacy` | Politique de confidentialité |
| `/terms` | Conditions d'utilisation |

Les liens vers ces pages sont affichés en bas de la page de connexion. Ces URL doivent être renseignées dans la configuration de la [console Google API](https://console.developers.google.com/) (écran de consentement OAuth).

**Contenu par défaut** fourni dans `public/legal/` (livré avec l'application). Ces modèles génériques indiquent les sections à personnaliser (nom de l'opérateur, coordonnées de contact, etc.).

**Personnalisation du contenu** — placez vos propres fichiers Markdown dans `config/legal/` pour remplacer les valeurs par défaut sans modifier les fichiers de l'application :

```bash
mkdir -p config/legal

# Remplacer la politique de confidentialité française
cp public/legal/privacy.fr.md config/legal/privacy.fr.md
# Éditer config/legal/privacy.fr.md

# Ajouter une langue absente par défaut (ex : allemand, ajouté via locales-custom/)
cp public/legal/privacy.fr.md config/legal/privacy.de.md
# Traduire et éditer config/legal/privacy.de.md
```

Convention de nommage des fichiers : `{privacy|terms}.{lang}.md` (ex : `privacy.fr.md`, `terms.en.md`).

La langue est résolue dans l'ordre suivant : paramètre `?lang=`, en-tête `Accept-Language` du navigateur, puis `config.language`. Si aucun fichier n'est trouvé pour la langue demandée, l'application bascule sur la langue par défaut.

**Docker** — aucune modification requise. Le dossier `config/` est déjà monté comme volume (`./data/config:/app/config`) ; placez vos fichiers de remplacement dans `./data/config/legal/` sur l'hôte.

---

## Certificats TLS

Les certificats sont stockés dans le dossier `config/certs/` (tous les chemins dans `config.json` sont relatifs à `config/`).

L'application supporte le **rechargement à chaud** : lorsqu'un fichier de certificat change sur le disque, le serveur recharge son contexte TLS automatiquement — sans redémarrage. Les liens symboliques pointant vers le dossier `live/` de Let's Encrypt tirent pleinement profit de ce mécanisme.

---

### HTTPS — Interface Web

> Nécessite `webui.https.enabled: true`.

**Développement — certificat auto-signé :**

```bash
mkdir -p config/certs
openssl req -x509 -newkey rsa:4096 -sha256 -days 365 -nodes \
  -keyout config/certs/server.key \
  -out    config/certs/server.crt \
  -subj   "/CN=localhost" \
  -addext "subjectAltName=DNS:localhost,IP:127.0.0.1"
```

**Production — Let's Encrypt (liens symboliques, renouvellement automatique) :**

```bash
certbot certonly --standalone -d cpadmin.example.com

mkdir -p config/certs
ln -sf /etc/letsencrypt/live/cpadmin.example.com/fullchain.pem config/certs/server.crt
ln -sf /etc/letsencrypt/live/cpadmin.example.com/privkey.pem   config/certs/server.key
```

Les liens symboliques pointant toujours vers les derniers fichiers d'archive après `certbot renew`, aucun hook post-renouvellement n'est nécessaire — le serveur détecte le changement et recharge automatiquement.

Extrait `config.json` :

```json
"webui": {
  "https": {
    "enabled": true,
    "httpsPort": 3001,
    "certFile": "certs/server.crt",
    "keyFile":  "certs/server.key"
  }
}
```

---

### WSS — Serveur OCPP (Profils de sécurité 2 / 3)

> Nécessite `ocpp.wss.enabled: true`. Le serveur charge **simultanément un certificat RSA et un certificat ECDSA** afin de prendre en charge le plus grand nombre d'implémentations de bornes.

**Développement — RSA + ECDSA auto-signés :**

```bash
mkdir -p config/certs

# RSA
openssl req -x509 -newkey rsa:4096 -sha256 -days 365 -nodes \
  -keyout config/certs/rsa-server.key \
  -out    config/certs/rsa-server.crt \
  -subj   "/CN=ws.cpadmin.local" \
  -addext "subjectAltName=DNS:ws.cpadmin.local,IP:127.0.0.1"

# ECDSA
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -sha256 -days 365 -nodes \
  -keyout config/certs/ecdsa-server.key \
  -out    config/certs/ecdsa-server.crt \
  -subj   "/CN=ws.cpadmin.local" \
  -addext "subjectAltName=DNS:ws.cpadmin.local,IP:127.0.0.1"
```

**Production — Let's Encrypt (liens symboliques, renouvellement automatique) :**

```bash
# Certificat RSA (par défaut)
certbot certonly --standalone -d ws.cpadmin.example.com

# Certificat ECDSA (lignée séparée)
certbot certonly --standalone -d ws.cpadmin.example.com \
  --key-type ecdsa --cert-name ws-cpadmin-ecdsa

mkdir -p config/certs

# Liens symboliques RSA
ln -sf /etc/letsencrypt/live/ws.cpadmin.example.com/fullchain.pem config/certs/rsa-server.crt
ln -sf /etc/letsencrypt/live/ws.cpadmin.example.com/privkey.pem   config/certs/rsa-server.key

# Liens symboliques ECDSA
ln -sf /etc/letsencrypt/live/ws-cpadmin-ecdsa/fullchain.pem config/certs/ecdsa-server.crt
ln -sf /etc/letsencrypt/live/ws-cpadmin-ecdsa/privkey.pem   config/certs/ecdsa-server.key
```

Extrait `config.json` :

```json
"ocpp": {
  "wss": {
    "enabled": true,
    "wssPort": 9001,
    "strictClientCert": false,
    "rsa":   { "certFile": "certs/rsa-server.crt",  "keyFile": "certs/rsa-server.key" },
    "ecdsa": { "certFile": "certs/ecdsa-server.crt", "keyFile": "certs/ecdsa-server.key" },
    "caFile": "",
    "rootCaFile": ""
  }
}
```

#### Root CA — dépannage du certificat serveur WSS

Certaines bornes valident le certificat serveur WSS par rapport à leur propre magasin de confiance. Si le certificat configuré ci-dessus (`rsa`/`ecdsa` `certFile`) n'est pas reconnu par la borne — certificat auto-signé jamais provisionné côté borne, ou root CA obsolète dans un firmware ancien — la connexion échoue. `ocpp.wss.rootCaFile` répond à ce cas : il permet à un gestionnaire de site de télécharger le certificat racine depuis la fiche borne pour l'importer manuellement sur l'appareil, et il est aussi ajouté automatiquement à la chaîne de certificats servie pendant le handshake WSS, pour les bornes dont la pile TLS a besoin de recevoir la chaîne complète explicitement.

Ceci est sans rapport avec `ocpp.wss.caFile`, qui valide uniquement les **certificats clients entrants** (mTLS, Security Profile 3).

Le choix du fichier à renseigner dans `rootCaFile` dépend du **type de certificat** utilisé pour `rsa`/`ecdsa`, pas du mode d'installation (Docker ou standalone) ni de l'environnement (dev/prod) :

- **Certificat auto-signé** (généré via `openssl req -x509 ...` ci-dessus) : le certificat serveur est déjà sa propre racine — `rootCaFile` pointe directement vers le même fichier (ex. `certs/rsa-server.crt`). Si RSA et ECDSA sont tous deux auto-signés, le fichier téléchargé est un bundle PEM contenant les deux certificats : une borne reçoit l'un ou l'autre selon les algorithmes qu'elle annonce, et `rootCaFile` peut même rester vide dans ce cas.
- **Certificat issu d'une CA** (Let's Encrypt ou tout autre fournisseur public/privé) : le `fullchain.pem`/`certFile` fourni par la CA n'inclut généralement pas la racine (convention Let's Encrypt notamment) — il faut récupérer le certificat racine séparément auprès du fournisseur et le placer dans `config/certs/root-ca.crt`. Exemple avec Let's Encrypt (`ISRG Root X1`, stable jusqu'en 2035) :
  ```bash
  curl -o config/certs/root-ca.crt https://letsencrypt.org/certs/isrgrootx1.pem
  ```
  (vérifier l'URL exacte sur https://letsencrypt.org/certificates/ au moment de la lecture). Pour un autre fournisseur, se référer à sa documentation pour obtenir son certificat racine.
  > **Docker + Let's Encrypt** : le certificat `ISRG Root X1` est livré avec l'application dans `config/certs/isrg-root-x1.pem` — aucun `curl` nécessaire. Les trois docker-compose basés sur Let's Encrypt (`docker-compose.https.yml`, `docker-compose.tls.yml`, `docker-compose.tls-ext.yml`) définissent déjà `CPADMIN_OCPP_WSS_ROOT_CA_FILE=certs/isrg-root-x1.pem`, donc c'est activé automatiquement. Les installations standalone peuvent pointer manuellement vers ce même fichier vendored (voir ci-dessous) plutôt que de le télécharger.
- **Borne à un seul fichier installable** : certains firmwares n'ont qu'un emplacement pour le fichier mTLS, qui remplace alors la racine serveur et empêche la vérification du serveur. Le bouton « Télécharger avec la racine du serveur » de la fiche borne renvoie le PEM client (certificat + clé) suivi du bundle de racines serveur (`?withRoot=1` sur `GET /api/chargepoints/:id/client-cert/download`).
- `config.json` : `"rootCaFile": "certs/root-ca.crt"` (CA tierce), `"certs/isrg-root-x1.pem"` (racine Let's Encrypt fournie, voir ci-dessus), ou `"certs/rsa-server.crt"` (auto-signé).

C'est un **recours de dépannage** : avec Let's Encrypt, la plupart des bornes modernes font déjà confiance à `ISRG Root X1` nativement (racine dans les magasins publics depuis ~2016) — le téléchargement ne sert qu'aux bornes anciennes/firmware figé ou aux déploiements en CA privée/auto-signée.

#### Profil de sécurité 3 — Authentification par certificat client

Le serveur vérifie que le certificat client est signé par une CA de confiance (`wss.caFile`). Deux façons d'obtenir des certificats clients :

- **Génération automatique par borne** (recommandée — voir [Génération automatique de certificats clients](#génération-automatique-de-certificats-clients)) : l'application joue le rôle de CA locale et émet un certificat par borne avec `CN` = identité de la borne. Nécessaire si vous prévoyez d'activer l'[enforcement des profils de sécurité OCPP](#enforcement-des-profils-de-sécurité-ocpp), qui exige la correspondance CN == identité pour valider le mTLS.
- **Certificat manuel générique** : créez votre propre CA avec `openssl` et émettez un **certificat unique partagé par toutes les bornes** (CN générique, non lié à une identité de borne précise), puis réglez `strictClientCert: true` et `caFile` sur le certificat de cette CA. C'est une option légère valable pour du mTLS basique (Profil 3) sans binding par borne — mais **elle ne peut pas satisfaire l'enforcement des profils de sécurité**, qui exige que le `CN` corresponde exactement à l'identité de chaque borne.

> **Mode mixte** (`strictClientCert: false` avec `caFile` renseigné) : le serveur demande un certificat mais accepte également l'authentification par mot de passe (Profil 2). Les certificats présentés sont validés contre la CA.

#### Génération automatique de certificats clients

Alternative à la CA/certificat manuel ci-dessus : l'application peut jouer le rôle de CA locale et émettre automatiquement un certificat client **par borne**, avec `CN` = identité exacte de la borne. Aucune dépendance ajoutée — utilise le binaire `openssl` du système (`child_process.execFile`, jamais `exec`, pour éviter toute injection shell).

**Prérequis :** `openssl` doit être disponible sur le PATH du serveur. Sa disponibilité est vérifiée à la demande ; si absent (cas courant sous Windows sans outils de développement installés), la génération échoue proprement (`ERR_OPENSSL_UNAVAILABLE`) sans affecter le reste de l'application.

**Fonctionnement :**
1. Au premier certificat généré, une CA locale auto-signée est créée dans `ocpp.wss.clientCa.certFile`/`keyFile` (défaut : `certs/clients/ca.crt`/`ca.key`) si elle n'existe pas déjà.
2. Un certificat client est généré automatiquement à la création d'une borne (`POST /chargepoints`) ou à l'acceptation d'une borne en attente — stocké dans `config/certs/clients/cp-<identity>/{cert.pem,key.pem}`.
3. La section **Certificats** de la fiche borne (gestionnaires du site de la borne et admins) propose :
   - le **certificat racine du serveur** (`ocpp-wss-root-ca.crt`, voir [Root CA](#root-ca--dépannage-du-certificat-serveur-wss)) — aussi disponible par le bouton **Certificat racine WSS** en haut de la liste des bornes, avant même qu'une borne existe ;
   - le **certificat client** (PEM combiné cert+clé, `<identity>-client.pem`) ;
   - le **certificat client avec la racine serveur** (`<identity>-client-with-root.pem`, pour les firmwares n'ayant qu'un emplacement de certificat) ;
   - la date d'expiration du certificat client.

   Les gestionnaires peuvent télécharger ces fichiers puisqu'ils les déploient sur la borne. **Générer ou régénérer** le certificat reste réservé à l'admin, car cela émet une nouvelle clé privée (la régénération demande une confirmation).
4. La durée de validité par défaut est `ocpp.wss.clientCa.certValidityDays` (5 ans).
5. **Régénérer révoque immédiatement l'ancien certificat** : son empreinte est ajoutée à `certs/clients/revoked.json` (consultée à chaque connexion mTLS, sans redémarrage, incluse dans l'archive de sauvegarde) et la session en cours de la borne est coupée — sans terminer ses sessions de charge. Toute connexion qui présente l'ancien certificat est ensuite refusée (`401`, raison `cert_revoked`), que l'enforcement soit activé ou non. Attention : une borne sans mot de passe peut encore se connecter **sans** certificat tant que l'enforcement de sa version n'est pas activé — activez-le pour que le mTLS protège réellement. Supprimer une borne révoque aussi son certificat et efface sa clé privée. Les certificats émis par une CA manuelle (`ocpp.wss.caFile`) ne sont pas concernés par cette liste.

**Pour que le serveur WSS fasse confiance aux certificats ainsi émis**, pointez `ocpp.wss.caFile` vers le même fichier que `ocpp.wss.clientCa.certFile` (ou copiez-le), puis redémarrez l'application — `caFile` reste le seul mécanisme de confiance mTLS, la CA de génération n'est pas injectée automatiquement dans la chaîne de validation.

```json
"wss": {
  "caFile": "certs/clients/ca.crt",
  "clientCa": {
    "certFile": "certs/clients/ca.crt",
    "keyFile": "certs/clients/ca.key",
    "certValidityDays": 1825
  }
}
```

Cette génération par borne (CN == identité) est un **prérequis** pour l'enforcement des profils de sécurité OCPP en mode mTLS, quelle que soit la version — voir [Enforcement des profils de sécurité OCPP](#enforcement-des-profils-de-sécurité-ocpp).

---

## Démarrage

### Mode production

```bash
npm start
```

### Mode développement

```bash
npm run start-dev
```

L'application démarre :
1. Le serveur web Express sur le port configuré (défaut : 3000)
2. Le serveur OCPP WebSocket sur le port configuré (défaut : 9000)
3. Les migrations de base de données sont exécutées automatiquement au démarrage

Un compte administrateur par défaut est créé au premier démarrage si la base de données est vide :

| | |
|---|---|
| **Email** | `admin@admin.com` |
| **Mot de passe** | `admin123` |

> **⚠️ Important :** Changez l'adresse email et le mot de passe de ce compte dès la première connexion.

---

## Tarification de l'énergie

Chaque site peut disposer de sa propre **grille de prix du kWh**. Elle sert à estimer la part des recharges dans la facture globale d'électricité, et à fournir un justificatif de note de frais aux personnes qui rechargent un véhicule professionnel à domicile.

### Configurer un tarif

Sur la page **Sites**, le bouton **Tarif** (managers du site et administrateurs) ouvre la page **Tarification** du site. Un site a une grille « depuis l'origine » et, au besoin, des **grilles datées** (voir [Tarifs datés](#tarifs-datés)) : la page les liste comme des **périodes** (début, fin, prix par défaut, nombre de tranches, état passée / en vigueur / à venir). On choisit une période pour voir son détail, puis **Modifier** ouvre l'édition de cette seule période ; la devise et le fuseau horaire se modifient à part. Chaque grille contient :

| Champ | Description |
|---|---|
| Devise | Code ISO à 3 lettres (`EUR`, `CHF`…), `EUR` par défaut |
| Fuseau horaire | Fuseau IANA du site (`Europe/Paris`…), `Europe/Paris` par défaut. Les tranches sont évaluées dans ce fuseau, changements d'heure inclus |
| Prix par défaut | Prix du kWh appliqué aux heures **non couvertes** par une tranche. **Laissé vide, aucun coût n'est calculé pour le site.** Obligatoire dès qu'il y a au moins une tranche |
| Tranches | Libellé (ex. `HP`, `HC`), jours de la semaine (lun → dim), heure de début, heure de fin (`24:00` autorisé en fin), prix du kWh |

Règles :

- Une tranche dont l'heure de fin est antérieure à l'heure de début passe minuit (ex. `22:00 → 06:00`). Elle **appartient entièrement au jour où elle commence** : une tranche `22:00 → 06:00` du vendredi couvre le vendredi 22:00 jusqu'au samedi 06:00.
- Les tranches ne doivent pas se chevaucher, y compris sur la partie qui déborde sur le lendemain. Par exemple, une tranche `22:00 → 06:00` du vendredi et une tranche `00:00 → 24:00` du samedi se chevauchent ; utilisez plutôt `06:00 → 24:00` pour le samedi.
- Exemple — heures creuses en semaine et tarif week-end :

  | Libellé | Jours | Tranche | Prix |
  |---|---|---|---|
  | HC | lun–ven | `22:00 → 06:00` | 0,15 |
  | Week-end | sam–dim | `06:00 → 24:00` | 0,10 |
  | *(défaut)* | toutes les autres heures | | 0,25 |

### Tarifs datés

- Une **grille datée** s'applique **à partir de son jour** (minuit, heure du site) jusqu'à la grille datée suivante ; avant la première, c'est la grille « depuis l'origine ». **+ Nouvelle période** demande d'abord la date de début, puis ouvre l'édition d'une copie de la période en vigueur à cette date ; **Dupliquer…** fait de même à partir de la période choisie. Chaque enregistrement ne change qu'une période : en cas d'annulation de l'aperçu de recalcul, rien n'est gardé.
- **Une hausse connue à l'avance** (nouveau contrat d'électricité au 1er février…) se saisit avant sa date : elle s'applique d'elle-même aux sessions de ce jour-là, sans rien recalculer.
- Une session à cheval sur deux grilles est découpée à minuit, chaque part au prix de sa grille.
- Une grille sans prix par défaut signifie « pas de tarif à partir de cette date » : une session qui consomme ce jour-là n'a pas de coût.
- **Tarif saisi en retard** : si l'enregistrement change le coût de sessions **déjà clôturées**, l'application affiche d'abord un aperçu (nombre de sessions, ancien et nouveau total, écart, exemples) et n'enregistre qu'après confirmation. Les sessions concernées sont alors recalculées et **chaque écart est tracé** (journal des corrections de la session) ; celles déjà exportées ressortent dans la section [Régularisations](#corriger-le-badge-dune-session-et-régularisations) de l'export remboursement suivant. Seuls les jours dont la grille change sont recalculés.
- Si les courbes de mesure d'une session ont été purgées, le recalcul repart du détail du coût figé, qui garde la répartition horaire de l'énergie.

### Calcul du coût

- Le coût est calculé **à la clôture de la session** (tous les chemins de clôture : StopTransaction / TransactionEvent `Ended`, sessions orphelines, clôture manuelle) puis **figé** sur la transaction (`cost`, `cost_currency`, `cost_details`). Seule exception : une session clôturée par le serveur (message de fin non reçu) est recalculée une fois quand l'arrêt réel de la borne arrive ensuite — voir [Gestion des transactions](#gestion-des-transactions).
- Les sessions refusées au démarrage (statut *Refusée*) n'ont jamais de coût.
- L'énergie est répartie entre les tranches à partir des **MeterValues** reçus pendant la session (courbe d'énergie cumulée linéaire par morceaux). Si la borne n'en a envoyé aucun, l'énergie est **répartie au prorata de la durée** (la méthode utilisée est indiquée dans le détail de la session).
- Le coût d'une session ne change ensuite que par un [tarif saisi en retard](#tarifs-datés), après confirmation et avec une trace de l'écart. Les index de la borne ne sont jamais corrigés.
- Le tarif appliqué est celui du **site où la session a eu lieu** (figé au démarrage) : déplacer la borne ensuite ne change pas le site ni le tarif de ses sessions passées.
- Un échec du calcul n'empêche jamais la clôture d'une session (elle n'a simplement pas de coût).

### Où trouver les coûts

- **Transactions** (managers/admins) et **Mes transactions** (utilisateurs) : colonne *Coût* et carte KPI de coût (les totaux sont regroupés par devise, des devises différentes ne sont jamais additionnées).
- **Détail d'une session** : détail du coût par tranche (période, kWh, prix, montant), méthode de calcul et fuseau horaire.
- **Exports CSV** (export global/par site et export personnel) : quatre colonnes supplémentaires — `Coût`, `Devise`, `Prix moyen (/kWh)` et `Détail tarifaire` (ex. `HP 6.20 kWh × 0.2500 = 1.55 | HC 12.00 kWh × 0.1500 = 1.80`). Elles sont vides pour les sessions sans coût. Chaque utilisateur ne voit que le coût de ses propres sessions. Une colonne `Catégorie` (badge professionnel / personnel) est également présente. Les cellules commençant par `=`, `+`, `-` ou `@` (badge, nom d'utilisateur… — sauf les nombres) sont précédées d'une apostrophe pour qu'un tableur ne les exécute jamais comme une formule.

> L'accès au détail d'une session (`GET /api/transactions/:id`) est réservé aux administrateurs, aux managers du site de la borne et au propriétaire du badge RFID utilisé.

---

## Badges professionnels / personnels et exports de remboursement

Chaque badge RFID possède une **catégorie** : `personnel` (par défaut) ou `professionnel`. Elle permet de séparer ce qui doit être remboursé (recharge d'un véhicule de société) de la consommation privée, quel que soit le site où le badge est utilisé.

### Renseigner la catégorie

- Sur la page **Badges RFID**, le formulaire de création/modification propose un sélecteur **Catégorie**, et la liste a une colonne et un filtre *Catégorie*.
- Les badges existants (et les badges `MGR-*` / `WEB-*` créés automatiquement) sont **personnels** par défaut : passez en *professionnel* les badges à rembourser.
- Un badge *professionnel* doit être **associé à un utilisateur**, sinon ses sessions apparaissent sans nom dans le rapport par salarié.

### Configuration type : entreprise multi-sites

Exemple : une entreprise avec un siège et des bornes chez trois salariés, ajoutée à une instance qui gère déjà d'autres sites.

- **Un site par contrat d'électricité** (siège, domicile de chaque salarié) avec son propre [tarif](#tarification-de-lénergie) : l'export remboursement regroupe par site, donc par titulaire de contrat.
- Le **responsable de l'entreprise est manager** de ces sites ; le salarié qui héberge une borne reste **simple utilisateur** de son domicile (il ne doit pas être manager, sinon il pourrait s'attribuer des badges professionnels).
- **Liez chaque salarié à tous les sites** où il peut charger : sinon l'autorisation est refusée avec `user_not_linked`.
- **Badge professionnel global** (*Tous les sites*) : valable au siège et chez les collègues, l'hébergeur de la borne est remboursé. **Badge personnel limité au domicile** : accepté chez soi, non remboursé.
- Sur un domicile, décochez **« Badge web automatique »** dans la fiche du site (admin) : un démarrage depuis le web n'est alors possible qu'avec un badge enregistré.

### Règles des badges

- **Code figé** : le code d'un badge ne se modifie pas (le titulaire, la catégorie, le site et l'expiration oui). Un code est **soit global, soit limité à des sites**, jamais les deux ; les doublons hérités sont signalés à l'admin.
- **Badge déjà utilisé** : il ne se supprime pas (son historique en dépend) ; l'application propose de le **désactiver**.
- **Badges générés** (`ADMIN`, `MGR-*`, `WEB-*`) : réservés à l'application, ni modifiables ni supprimables ; ces préfixes ne peuvent pas servir de code.
- **Gestionnaire** : il crée et modifie les badges de ses sites, rattachés aux salariés de ses sites. Il gère le badge global d'un salarié seulement si **tous les sites de ce salarié sont parmi les siens** (jamais celui d'un administrateur) ; il ne voit que ces badges globaux-là.
- Un compte **désactivé** a ses badges refusés.

### Filtres et exports

- Page **Transactions** (managers/admins) : filtre *Catégorie*, également appliqué à l'export CSV, et colonne `Catégorie`.
- Page **Mes transactions** (tous les utilisateurs) : même filtre *Catégorie*, appliqué à la liste, aux KPI et à l'export CSV. Le CSV personnel se termine par une **ligne de total** (kWh et coût par devise) : filtré sur *professionnel*, c'est une note de frais prête à l'emploi.
- **Export remboursement** (bouton de la page **Transactions**, managers/admins) : CSV agrégé **par site puis par salarié** — nombre de sessions terminées, énergie (kWh) et coût par devise, avec un total par site. Il suit les filtres de la page (site, catégorie — **professionnel** par défaut — et dates). Un manager n'obtient que les sites qu'il gère. Les sessions d'un site sans tarif ont un coût vide. Avec une date de début, il se termine par une section **Régularisations** (voir ci-dessous).
- Le site, le salarié et la catégorie d'une session sont **figés à son démarrage** : modifier ou supprimer ensuite le badge, renommer le salarié ou déplacer la borne ne change pas les exports passés.

> L'application n'est pas la pièce comptable : c'est le relevé exporté, archivé avec le paiement dans l'outil comptable, qui fait foi (et qui doit être conservé selon vos obligations comptables).

### Corriger le badge d'une session et régularisations

- **Erreur de badge** (badge prêté, mauvais badge présenté, session sans badge) : sur la fiche de la session, **Corriger le badge** (admin, ou manager du site de la session, y compris sur ses propres sessions). On choisit le bon badge parmi ceux enregistrés pour le site, avec un **motif obligatoire** ; le salarié et la catégorie suivent le badge. Le coût et les index de la borne ne changent pas. Impossible sur une session refusée ou un site archivé.
- Chaque correction (badge ou tarif) est **tracée** sur la fiche de la session : date, auteur, avant / après, motif. Le badge présenté à la borne y reste visible.
- **Régularisations** : l'export remboursement d'une période (avec une date de début) ajoute les corrections **saisies pendant la période sur des sessions antérieures**, donc déjà exportées : écart de montant (tarif recalculé) ou transfert de la session (retirée de l'ancien salarié ou de l'ancienne catégorie, ajoutée au nouveau), avec un total par devise. Une correction sur une session de la période même est déjà dans les totaux de la section principale. Exportez chaque période après sa fin : une correction faite après l'export d'une période, sur une session de cette période, n'apparaît que dans l'export suivant si elle est saisie pendant la période suivante.

> Confidentialité : les sessions des badges personnels restent visibles des managers du site (l'entreprise paie les bornes) ; seuls les exports séparent les deux catégories.

---

## Codes d'erreur fournisseur

Les bornes accompagnent souvent une erreur d'un **code propre au fabricant** (`vendorErrorCode` en OCPP 1.6, `techCode` du `NotifyEvent` en OCPP 2.0.1), par exemple `00C313`. Le dictionnaire des codes fournisseur donne leur signification : la page **Alertes**, la fiche de la borne et les notifications de panne / d'avertissement affichent alors le libellé à côté du code, sans passer par la documentation du fabricant.

### Fabricant et modèle

- Les codes sont rangés par **fabricant + modèle**, tels que la borne les envoie dans son `BootNotification` (visibles sur sa fiche), car la table des codes change d'un modèle à l'autre chez un même fabricant. Fabricant, modèle et code sont comparés sans tenir compte de la casse.
- Une liste **« Tous les modèles »** d'un fabricant sert quand le modèle exact de la borne n'a pas le code. Le modèle exact est toujours prioritaire.
- Les codes sont conservés en texte et en majuscules : les zéros de tête restent (`004001`).

### Gérer le dictionnaire

Page **Configuration** > onglet **Codes fournisseur** (administrateurs) :
- Choisir le couple fabricant / modèle : ceux des bornes connues sont proposés, avec les bornes concernées ; **Autre fabricant / modèle** permet d'en saisir un avant qu'une borne de ce modèle soit connectée.
- **Ajouter / Modifier / Supprimer** un code à la main (code, libellé, détails facultatifs), ou **Ajouter ce code** directement depuis une alerte dont le code est inconnu.
- **Importer un CSV** pour le couple sélectionné : **Fusionner** (ajoute les nouveaux codes, met à jour les existants) ou **Remplacer** (supprime d'abord tous les codes du couple). Un compte-rendu indique les codes ajoutés et mis à jour, et les lignes rejetées avec leur numéro et la raison.
- **Exporter en CSV** (même format, réimportable) et **Télécharger le fichier type**.

### Format du fichier CSV

```csv
code;label;details
00C313;Stop charging at CurrentDemand;
004005;Temperature of air inlet or input contactor is higher than workable range;Vérifier les filtres à air
```

- Première ligne : en-tête avec les colonnes **`code`** et **`label`** (obligatoires) et **`details`** (facultative), dans n'importe quel ordre, sans tenir compte de la casse ni des espaces. Les autres colonnes sont ignorées. Sans `code` ou `label`, le fichier est refusé.
- Séparateur `;` ou `,` (détecté automatiquement), guillemets CSV acceptés. Les lignes vides et les colonnes vides ajoutées par Excel (`;;;;`) sont ignorées.
- Une ligne sans code ou sans libellé est rejetée. Si un code apparaît deux fois, la dernière ligne l'emporte (avertissement dans le compte-rendu).
- Encodage UTF-8 conseillé (depuis Excel : *Enregistrer sous > CSV UTF-8*). Un fichier Windows-1252 (« CSV » simple d'Excel) est relu avec un avertissement.
- 1 Mo et 5 000 lignes au maximum.
- Fichier d'un fabricant avec d'autres noms de colonnes (par exemple `Alarm code;Description`) : renommer l'en-tête en `code;label` avant l'import.

Le dictionnaire est stocké dans la base (table `vendor_error_codes`) : il est inclus dans la sauvegarde.

---

## Cycle de vie des données

### Principes

- Une session **fige à son démarrage** son site, son salarié et sa catégorie ; son coût est **figé à sa clôture**. Les changements faits ensuite sur les sites, bornes, badges ou comptes ne valent que pour l'avenir.
- Après coup, une session ne change que dans deux cas, **tracés** : une [erreur de badge](#corriger-le-badge-dune-session-et-régularisations) ou un [tarif saisi en retard](#tarifs-datés). Les index de la borne ne sont jamais corrigés.
- Ce qui porte un historique se **retire** (archivage, désactivation) au lieu d'être supprimé.
- Les données techniques ont une durée de conservation ; les sessions sont anonymisées au bout de la leur ([rétention automatique](#rétention-automatique)).

### Règles par élément

| Élément | Modifiable | Retrait | Suppression définitive |
|---|---|---|---|
| **Site** | nom, adresse, tarifs, badge web automatique (admin) | **archivage** avec ses bornes : lecture et export pour l'admin et ses managers, aucune modification ; **restaurable** | seulement sans aucune session (ses badges limités au site partent avec lui) |
| **Borne** | nom, identifiant OCPP, site, mode | **archivage** : connexion OCPP refusée, certificat révoqué, identifiant réservé, historique conservé ; **restaurable** | seulement sans aucune session (les démarrages refusés ne comptent pas) |
| **Badge** | titulaire, catégorie, site, expiration — **code figé** | désactivation | seulement s'il n'a jamais servi |
| **Compte** | e-mail (unique, sans tenir compte des majuscules), nom, rôle, sites | **désactivation** : connexion, session ouverte et badges suspendus ; réversible | **anonymisation immédiate** (voir ci-dessous) |
| **Session** | badge seulement (motif), coût par un tarif saisi en retard | — | jamais : anonymisée à l'échéance de la rétention |

Autres règles :

- **Borne sans site : inactive.** Sa connexion est acceptée (pour la configurer et l'affecter) mais tout démarrage est refusé, quel que soit son mode ; une session qu'elle lancerait malgré tout est enregistrée refusée, jamais facturée. L'admin en est averti par un bandeau.
- **Changement d'identifiant, déplacement ou archivage d'une borne** : refusés pendant une recharge en cours.
- **Dernier manager actif d'un site** : impossible de le retirer, de le rétrograder, de le désactiver ou de le supprimer (nommez d'abord un autre manager). Un site sans aucun manager reste permis.
- **Rôle global** : `admin` ou `user` ; « manager » est un rôle par site.

### Procédures courantes

**Un site n'est plus supervisé (contrat résilié, salarié parti…)**
1. Exportez au besoin son historique (Transactions, filtre site ; export remboursement).
2. Page **Sites** → **Archiver** : le site et ses bornes sont retirés, leurs connexions refusées et leurs certificats révoqués. L'historique reste consultable et exportable par l'admin et les managers du site.
3. **Restaurer** le ramène avec les bornes archivées en même temps que lui (nouveaux certificats générés). **Supprimer** n'est possible que pour un site sans aucune session : sinon l'application propose l'archivage.

**Remplacer une borne (panne, nouveau matériel) ou corriger une erreur de saisie de l'identifiant**
1. Si la nouvelle borne s'est déjà présentée, elle peut apparaître en attente : ne l'acceptez pas.
2. Page **Bornes** → **Modifier** la borne existante → nouvel **identifiant OCPP** (hors recharge en cours).
3. L'historique reste sur la borne ; l'ancienne connexion est coupée, l'ancien certificat client révoqué et un nouveau généré : réinstallez-le si la borne utilise le mTLS. L'ancien identifiant est refusé ensuite.

**Retirer une borne sans la remplacer** : **Archiver** (identifiant réservé, restauration possible). **Supprimer** seulement une borne sans aucune session (borne de test, erreur de création).

**Un salarié quitte l'entreprise**
- **Désactiver** le compte (page Utilisateurs) : connexion et badges refusés immédiatement, rien n'est effacé, réactivation possible.
- **Supprimer** le compte : la fenêtre propose d'abord l'**export CSV de ses sessions** (à archiver si vous devez les garder nominativement). La suppression est définitive et **anonymise** : ses sessions restent dans les totaux et les remboursements sous le nom « Supprimé #n », ses badges sont désactivés, détachés et vidés de leur description, son nom disparaît du journal des corrections.
- S'il est le dernier manager d'un site, nommez d'abord un autre manager.

**Badge perdu ou volé** : désactivez-le (page Badges). Créez un nouveau badge avec le nouveau code : l'ancien code ne peut être ni modifié ni réattribué.

**Session attribuée au mauvais salarié** : [corrigez le badge](#corriger-le-badge-dune-session-et-régularisations) de la session, avec un motif.

**Nouveau prix de l'électricité** : ajoutez une [grille datée](#tarifs-datés) à la date du changement, idéalement avant. Saisie en retard, elle recalcule après confirmation les sessions concernées, et l'écart ressort en régularisation.

**Droit à l'effacement (RGPD)** : supprimez le compte (anonymisation immédiate). Les sauvegardes ZIP déjà produites restent ce qu'elles sont : traitez-les selon votre politique de sauvegarde.

### Rétention automatique

Un passage par jour (le premier quelques minutes après le démarrage) supprime les données techniques échues et anonymise les sessions échues :

| Données | Conservation par défaut | Traitement |
|---|---|---|
| Journal OCPP | 90 jours | supprimé |
| Événements de badge (autorisations, rejets) | 1 an | supprimés |
| Alertes et erreurs des bornes | 1 an | supprimées |
| Réservations terminées | 1 an | supprimées |
| Journal des notifications | 1 an | supprimé |
| Courbes de mesure des sessions | 2 ans | supprimées (le coût figé et son détail restent) |
| Sessions | 5 ans | **anonymisées** : badge, salarié et nom effacés de la session et de son journal de corrections ; site, catégorie, énergie et coût restent dans les totaux |

- Les durées se règlent dans la [configuration](#rétention-des-données) (`retention.*Days`) ou par les variables `CPADMIN_RETENTION_*` ; `0` = jamais. Une session en cours n'est jamais touchée.
- **Activation** : `retention.enabled` (ou `CPADMIN_RETENTION_ENABLED`). Une **installation neuve** part de `config.sample.json`, où elle est active. Une **instance mise à jour** garde son `config.json`, sans cette clé : l'effacement reste **inactif** jusqu'à ce que l'admin l'active.
- **Après une mise à jour** : page **Administration système → Nettoyage**, le panneau *Rétention automatique* montre pour chaque donnée la durée, la date limite et le nombre de lignes qui seraient traitées aujourd'hui. Faites une **sauvegarde** (onglet Informations), ajustez les durées si besoin, puis passez `retention.enabled` à `true` (bouton *Activer dans la configuration* → éditeur de configuration, section *Rétention des données*, avec redémarrage ; ou `CPADMIN_RETENTION_ENABLED=true`). Une fois active, **Exécuter maintenant** lance un passage immédiat.
- Chaque passage est tracé dans le journal de l'application ; les purges manuelles par date restent disponibles dans le même onglet.
- La conservation de 5 ans couvre les besoins de l'application (statistiques, contestations) ; la pièce comptable à conserver plus longtemps est le relevé exporté, archivé dans votre outil comptable.

---

## Rôles et permissions

L'application repose sur trois niveaux de rôles hiérarchiques :

### Administrateur (`admin`)

Accès complet à toutes les fonctionnalités :
- Gestion de tous les sites, utilisateurs et bornes : archivage et restauration des sites et des bornes, désactivation et suppression (anonymisation) des comptes
- Réglage « badge web automatique » des sites
- Configuration globale de l'application
- Approbation des bornes en attente
- Visualisation de toutes les transactions et messages OCPP
- Export CSV global
- Tarifs de l'énergie de tous les sites
- Accès exclusif à la page Administration système (infos système/sauvegarde, nettoyage des données, console OCPP brute, comparaison des paramètres OCPP) et à la page Configuration (paramètres de l'application, configuration initiale des bornes, codes d'erreur fournisseur)
- Peut également être utilisateur sur un ou plusieurs sites

### Manager (`manager`)

Gestion restreinte aux sites autorisés :
- Supervision des bornes de ses sites
- Gestion des utilisateurs de ses sites
- Démarrage / arrêt de charge à distance
- Opérations courantes sur les bornes : `Reset`, `ChangeAvailability`, `UnlockConnector`, `TriggerMessage`, `ClearCache`, `GetLocalListVersion`, et l'envoi des diagnostics / journaux vers l'`ocpp.diagnosticsLocation` configuré uniquement (la route générique `POST /api/chargepoints/:id/command` refuse toute autre commande OCPP à un manager — configuration, firmware, certificats… sont réservés à l'admin)
- Visualisation des transactions de ses sites
- Export CSV de ses sites
- Configuration du tarif de l'énergie (prix du kWh) de ses sites, grilles datées comprises
- Badges de ses sites, rattachés aux salariés de ses sites ; badge global d'un salarié dont tous les sites sont les siens
- Correction du badge des sessions de ses sites (y compris les siennes), export remboursement de ses sites
- Les pages de gestion (transactions, badges, alertes…) sont limitées aux sites qu'il **gère** ; un site où il n'est que simple utilisateur n'y apparaît pas
- Peut également être utilisateur sur un ou plusieurs sites

### Utilisateur (`user`)

Accès limité à la recharge :
- Voir les connecteurs disponibles sur ses sites autorisés
- Démarrer et arrêter ses propres sessions de charge
- Consulter son historique de transactions
- Exporter ses transactions en CSV (avec le coût de ses sessions lorsque le site a un tarif)
- Gérer ses préférences de notifications

---

## API REST (endpoints sélectionnés)

| Méthode | Endpoint | Accès | Description |
|---|---|---|---|
| `GET` | `/api/error-events` | manager+ | Journal paginé des événements d'erreur. Paramètres : `chargepoint_id`, `event_type` (`status_error`\|`disconnect`\|`heartbeat_timeout`\|`security_event`\|`notify_event`), `level` (`blocking`\|`warning`), `ocpp_version` (`1.6`\|`2.0.1`), `from`, `to` (ISO 8601), `limit` (max 500), `offset`. Chaque événement porte `level` (`blocking_cp`\|`blocking`\|`warning` pour une erreur connecteur) et `vendor_code`, `vendor_code_label`, `vendor_code_details` (code fournisseur et sa signification) |
| `GET` | `/api/vendor-error-codes?vendor=&model=` | admin | Codes du dictionnaire pour un fabricant + modèle (`model` vide = tous les modèles). `GET /api/vendor-error-codes/models` : couples fabricant / modèle (bornes et dictionnaire). `POST /api/vendor-error-codes`, `PUT` / `DELETE /api/vendor-error-codes/:id` : saisie (`409 ERR_VENDOR_CODE_EXISTS` si le code existe déjà) |
| `POST` | `/api/vendor-error-codes/import?vendor=&model=&mode=` | admin | Import CSV (corps brut, 1 Mo max.), `mode` `merge` (défaut) ou `replace`. Renvoie `added`, `updated`, `deleted`, `rejected[]` (`line`, `reason`), `warnings[]`. `GET /api/vendor-error-codes/template.csv` : fichier type ; `GET /api/vendor-error-codes/export.csv?vendor=&model=` : export |
| `GET` | `/api/transactions`, `/api/transactions/csv`, `/api/user/transactions`, `/api/user/transactions/stats`, `/api/user/transactions/csv` | manager+ / utilisateur | Acceptent un filtre `category` (`pro`\|`perso`) sur le badge utilisé pour la session, et un filtre `status` (`Active`\|`Completed`\|`Rejected`). Les sessions refusées (`Rejected`) ne sont renvoyées que si elles sont explicitement filtrées |
| `GET` | `/api/sites/:siteId/tariff` | manager du site / admin | Tarif d'un site : `currency`, `timezone` et `grids[]` (la première « depuis l'origine » avec `valid_from: null`, puis les grilles datées) ; chaque grille a `default_price_per_kwh` et `periods[]` (`label`, `days` en jours ISO `1`–`7`, `start_time`, `end_time`, `price_per_kwh`). `default_price_per_kwh` / `periods` à la racine = grille « depuis l'origine » |
| `PUT` | `/api/sites/:siteId/tariff` | manager du site / admin | Remplace atomiquement le tarif (`grids[]` ; sans `grids`, seule la grille « depuis l'origine » est remplacée). `dry_run: true` renvoie l'aperçu des sessions clôturées dont le coût changerait ; sans `confirm: true`, un tel changement est refusé (`409 ERR_TARIFF_RECALC_CONFIRM_REQUIRED` avec l'aperçu). `400` avec des codes `ERR_TARIFF_*` si invalide. `409 ERR_SITE_ARCHIVED` sur un site archivé |
| `POST` | `/api/sites/:id/archive`, `/api/sites/:id/restore` | admin | Archive (avec ses bornes) / restaure un site. `DELETE /api/sites/:id` : `409 ERR_SITE_HAS_SESSIONS` s'il a des sessions |
| `POST` | `/api/chargepoints/:id/archive`, `/api/chargepoints/:id/restore` | admin | Archive / restaure une borne. `DELETE /api/chargepoints/:id` : `409 ERR_CHARGEPOINT_HAS_SESSIONS` si elle a des sessions |
| `PUT` | `/api/users/:id/disabled` | admin | `{ "disabled": true\|false }` : désactive / réactive un compte. `DELETE /api/users/:id` anonymise le compte |
| `GET` | `/api/transactions/:id/badge-candidates` | admin / manager du site de la session | Badges proposés pour corriger la session |
| `POST` | `/api/transactions/:id/badge-correction` | admin / manager du site de la session | `{ "id_tag_id": n, "reason": "…" }` : corrige le badge (motif de 3 à 500 caractères) |
| `GET` | `/api/admin/retention` | admin | État de la rétention : activation et sa source (`env`, `config`, `default`), durées, dates limites, aperçu, dernier passage. `POST /api/admin/retention/run` : passage immédiat (rétention active) |
| `GET` | `/api/transactions/reimbursement/csv` | manager du site / admin | CSV de remboursement par site puis salarié, suivi des régularisations de la période quand `from` est donné. Paramètres : `site_id`, `category` (`pro`\|`perso`, défaut `pro`), `from`, `to` (ISO 8601) |
| `GET` | `/api/transactions/:id` | admin / manager du site / propriétaire du badge | Détail d'une session, avec le coût figé `cost`, `cost_currency` et `cost_details`, et le journal `corrections[]`. `:id` est l'**identifiant interne** de la session (champ `id` des listes), et non le `transaction_id` OCPP — unique seulement par borne en OCPP 2.0.1 |
| `GET` | `/api/transactions/:id/values` | admin / manager du site / propriétaire du badge | Séries de comptage d'une transaction (même `:id`) : `energie`, `courant`, `soc`, `temperature`, `tension`, `frequence` |
| `GET` | `/metrics` | token optionnel | Métriques au format Prometheus |
| `GET` | `/healthz` | public | Vérification de santé |

---

## Protocole OCPP (1.6 et 2.0.1)

L'application implémente **OCPP 1.6-J** et **OCPP 2.0.1** (JSON sur WebSocket). Les deux versions peuvent fonctionner en même temps sur les mêmes ports : la version est négociée avec chaque borne par le sous-protocole WebSocket (`ocpp1.6` / `ocpp2.0.1`). OCPP 1.6 est activé par défaut ; OCPP 2.0.1 s'active avec `ocpp.v201.enabled: true` (ou `CPADMIN_OCPP_V201_ENABLED=true`).

### Opérations supportées — OCPP 1.6

#### Borne → Serveur (requêtes entrantes)

| Opération | Description |
|---|---|
| **BootNotification** | Notification de démarrage de la borne (informations constructeur, firmware) — déclenche la [séquence d'initialisation](#séquence-dinitialisation) à la première connexion |
| **Heartbeat** | Signal de vie périodique |
| **StatusNotification** | Changement de statut d'un connecteur ou de la borne |
| **Authorize** | Demande d'autorisation d'un badge RFID |
| **StartTransaction** | Début de session de charge (un badge refusé est quand même enregistré, voir [Gestion des transactions](#gestion-des-transactions)) |
| **StopTransaction** | Fin de session de charge (raison d'arrêt, énergie consommée) ; la réponse donne le statut réel du badge utilisé pour arrêter |
| **MeterValues** | Données de comptage temps réel (énergie, puissance, courant, SOC, température, tension, fréquence) ; les valeurs `SignedData` sont ignorées |
| **DataTransfer** | Échange de données propriétaires constructeur (aucune extension constructeur implémentée : réponse `UnknownVendorId`, comme l'exige la spécification) |
| **DiagnosticsStatusNotification** | Statut de l'upload de diagnostics |
| **FirmwareStatusNotification** | Statut d'avancement de la mise à jour firmware |

#### Serveur → Borne (commandes)

| Opération | Utilisée pour |
|---|---|
| **RemoteStartTransaction** / **RemoteStopTransaction** | Démarrer / arrêter une session de charge depuis l'interface |
| **GetConfiguration** / **ChangeConfiguration** | Lire et modifier les clés de configuration |
| **SetChargingProfile** / **ClearChargingProfile** / **GetCompositeSchedule** | [Profils de charge](#profils-de-charge-charging-profiles) |
| **ReserveNow** / **CancelReservation** | Réservations de connecteur (les réservations expirées sont libérées automatiquement) |
| **Reset** (Soft / Hard), **ChangeAvailability**, **UnlockConnector**, **TriggerMessage**, **ClearCache**, **GetLocalListVersion**, **GetDiagnostics** | Opérations depuis la fiche de la borne |

### Opérations supportées — OCPP 2.0.1

#### Borne → Serveur (requêtes entrantes)

| Opération | Description |
|---|---|
| **BootNotification**, **Heartbeat**, **StatusNotification** | Démarrage, signal de vie, statut des connecteurs (par EVSE) |
| **Authorize** | Autorisation d'un badge (`idToken`) ; le type de jeton est comparé au type enregistré pour le badge |
| **TransactionEvent** | Événements `Started` / `Updated` / `Ended` d'une session (badge présenté après le branchement, démarrage à distance corrélé par `remoteStartId`, raison d'arrêt lue dans `stoppedReason`, relevés de compteur) |
| **MeterValues** | Relevés de compteur hors transaction |
| **NotifyReport** | Inventaire du device model (réponse à `GetBaseReport`), enregistré comme variables de la borne |
| **ReservationStatusUpdate** | Réservation expirée / retirée par la borne |
| **FirmwareStatusNotification**, **LogStatusNotification** | Avancement de la mise à jour firmware et de l'envoi des journaux (les échecs sont notifiés) |
| **SecurityEventNotification**, **NotifyEvent** | Événements de sécurité et événements d'alerte / critiques du device model, enregistrés dans l'historique des événements d'erreur |
| **DataTransfer** | Réponse `UnknownVendorId` (aucune extension constructeur) |
| **NotifyChargingLimit**, **ClearedChargingLimit**, **ReportChargingProfiles**, **NotifyCustomerInformation**, **NotifyDisplayMessages**, **NotifyMonitoringReport**, **PublishFirmwareStatusNotification** | Acquittés (informatifs, non exploités) |
| **SignCertificate**, **GetCertificateStatus**, **Get15118EVCertificate**, **NotifyEVChargingNeeds**, **NotifyEVChargingSchedule** | Refus explicite (`Rejected` / `Failed`) : gestion des certificats par OCPP et ISO 15118 non supportées |

#### Serveur → Borne (commandes)

| Opération | Utilisée pour |
|---|---|
| **RequestStartTransaction** / **RequestStopTransaction** | Démarrer / arrêter une session de charge (un EVSE peut être ciblé sur les bornes multi-EVSE) |
| **GetTransactionStatus** | Après une reconnexion, vérifie que les sessions encore actives en base existent toujours sur la borne |
| **GetBaseReport**, **GetVariables** / **SetVariables** | Lire le device model et modifier des variables (y compris les variables à instance, ex. `MessageTimeout[Default]`) |
| **SetChargingProfile** / **ClearChargingProfile** / **GetCompositeSchedule** | [Profils de charge](#profils-de-charge-charging-profiles) (`ChargingStationMaxProfile`, `TxDefaultProfile`) |
| **ReserveNow** / **CancelReservation** | Réservations d'EVSE |
| **Reset** (Immediate / OnIdle), **ChangeAvailability**, **UnlockConnector**, **TriggerMessage**, **ClearCache**, **GetLocalListVersion**, **GetLog** | Opérations depuis la fiche de la borne |

**Non supporté en OCPP 2.0.1 :** la gestion des certificats par OCPP (`InstallCertificate`, `CertificateSigned`, `SignCertificate`… — les certificats clients sont émis par l'application, voir [Génération automatique de certificats clients](#génération-automatique-de-certificats-clients)), ISO 15118 / Plug & Charge, `GetChargingProfiles`, la gestion de la liste locale d'autorisation, les messages d'affichage, la supervision (monitoring) et le champ `totalCost` de `TransactionEventResponse`.

Pour les deux versions, les administrateurs peuvent envoyer toute autre commande, avec des paramètres JSON libres, depuis la console OCPP brute (page Administration système).

### Séquence d'initialisation

À la première connexion d'une borne (ou après **Réinitialiser** sur sa fiche), le serveur exécute :

1. `ClearCache` ;
2. `ClearChargingProfile` ; si l'application gère des profils pour cette borne, ils lui sont ensuite renvoyés (`SetChargingProfile`) ;
3. la lecture de la configuration — `GetConfiguration` (1.6, paginé si besoin) ou `GetBaseReport` + `NotifyReport` (2.0.1) ;
4. l'application de la **configuration par défaut** (*Paramètres → Configuration OCPP par défaut*) : clés `ChangeConfiguration` (1.6) ou variables `SetVariables` (2.0.1), sauf les valeurs verrouillées (override) sur cette borne ;
5. la ré-application des valeurs verrouillées sur cette borne.

La configuration par défaut impose `AuthorizeRemoteTxRequests=false` (1.6) et `AuthCtrlr.AuthorizeRemoteStart=false` (2.0.1), pour qu'une borne ne demande pas l'autorisation du badge d'un démarrage à distance (voir [Démarrages à distance](#démarrages-à-distance)). Une variable OCPP 2.0.1 peut porter une **instance** (champ du formulaire de la configuration par défaut). *Appliquer à toutes les bornes* n'envoie les clés 1.6 qu'aux bornes 1.6 et les variables 2.0.1 qu'aux bornes 2.0.1 ; les bornes hors ligne les reçoivent à leur prochaine initialisation.

### Gestion des transactions

- **Transactions identifiées par borne** : en 2.0.1 le `transactionId` est généré par la borne et n'est unique que pour elle. Dans l'interface et l'API, une session est désignée par son identifiant interne (`id`).
- **Démarrage refusé** : quand le badge est refusé au `StartTransaction` / `TransactionEvent(Started)`, la session est quand même enregistrée avec le statut **Refusée** (`Rejected` ; en 1.6 la borne reçoit un vrai `transactionId`, et non `0`) : l'énergie délivrée avant la coupure est conservée, mais la session n'est jamais facturée et elle est exclue des listes, totaux et exports (filtre *Refusée* de la page Transactions).
- **Redémarrage du serveur** : un arrêt du serveur (mise à jour d'image Docker, redémarrage, plantage) n'arrête pas les charges et ne clôt pas les sessions. Seule la borne termine une transaction : elle continue à charger hors ligne et renvoie ses messages mis en file à la reconnexion. Au redémarrage, seuls l'état de connexion et les statuts sont remis à zéro ; les sessions actives sont réconciliées quand la borne se reconnecte (demande d'état par `TriggerMessage`, puis règles ci-dessous). Un timeout de heartbeat ne clôt pas non plus les sessions, pour la même raison.
- **Sessions clôturées par le serveur** : le serveur clôt lui-même une session quand il ne peut plus attendre son message de fin — connecteur revenu `Available`, nouvelle session sur le même connecteur, changement de version OCPP, dé-autorisation, ou borne 2.0.1 qui confirme la fin via `GetTransactionStatus`. Si le vrai `StopTransaction` / `TransactionEvent(Ended)` arrive ensuite (la spécification ne garantit pas l'ordre des messages), il **corrige** la session (compteur, heure, raison d'arrêt) et le coût est recalculé, sans nouvelle notification. Les relevés reçus en retard pour une telle session sont conservés pour le graphique.
- **Clôture manuelle** : une session restée active alors que la borne ne la renverra jamais (borne hors service ou remplacée, file hors ligne perdue) peut être close depuis son détail, bouton *Clore manuellement* (admin ou manager du site, `POST /api/transactions/:id/close`). Rien n'est envoyé à la borne — pour arrêter réellement une charge, utilisez *Arrêter la recharge* sur la page Connecteurs. La session est close avec le dernier relevé connu, comme une clôture du serveur : un arrêt réel reçu ensuite la corrige.
- **Retransmissions** : un `StartTransaction`, `TransactionEvent(Started)`, `StopTransaction` ou `Ended` renvoyé par la borne (réponse perdue) ne crée jamais de doublon et ne renvoie pas de notification.

### Démarrages à distance

Les démarrages depuis l'interface utilisent le badge de l'utilisateur ou un **badge généré** par l'application (`ADMIN`, `MGR-<site>`, `WEB-<utilisateur>`, envoyé avec le type de jeton `Central` en 2.0.1). Les badges générés sont refusés lorsqu'ils sont présentés comme carte RFID. Pendant un démarrage à distance, le serveur mémorise le badge (et le `remoteStartId` en 2.0.1) pendant 60 secondes :

- un `Authorize` de ce badge, venant de cette borne, est accepté — utile pour les bornes dont la clé `AuthorizeRemoteTxRequests` / `AuthorizeRemoteStart` est en lecture seule ;
- seul ce badge échappe au contrôle d'autorisation : un autre badge présenté sur le connecteur entre-temps est toujours contrôlé.

Le badge d'un démarrage à distance n'étant pas recontrôlé à l'arrivée de la transaction, un démarrage depuis le **tableau de bord utilisateur** n'utilise qu'un badge de l'utilisateur valide sur le site de la borne (actif, non expiré, utilisateur autorisé sur le site — les mêmes contrôles qu'une carte RFID) :

- plusieurs badges valides (ex. professionnel et personnel) : la confirmation demande lequel utiliser (`GET /api/user/start-charge/id-tags`, puis `id_tag` dans `POST /api/user/start-charge` ; sans choix, l'API répond `409`) ;
- des badges, mais aucun valide (expirés, désactivés…) : le démarrage est refusé — pas de repli sur le badge `WEB-<utilisateur>`, qui contournerait la décision de l'administrateur ;
- aucun badge pour ce site : le badge `WEB-<utilisateur>` est créé et utilisé.

### Connexion des bornes

Les bornes se connectent via WebSocket à l'URL :
```
ws://<host>:<wsPort>/<identity>
```

Ou en mode sécurisé :
```
wss://<host>:<wssPort>/<identity>
```

Où `<identity>` est l'identifiant unique de la borne (enregistré dans l'application).

### Profils de sécurité

Les profils de sécurité OCPP (security whitepaper OCPP 1.6, OCPP 2.0.1 partie 2 — A00) :

| Profil | Transport | Authentification de la borne |
|---|---|---|
| **Profil 1** | WS (non chiffré) | Mot de passe (Basic Auth dans le handshake WebSocket) |
| **Profil 2** | WSS (TLS) | Mot de passe (Basic Auth) |
| **Profil 3** | WSS (TLS) | Certificat client TLS (mTLS) |

Une connexion **sans aucune authentification** (WS nu sans mot de passe) ne correspond à aucun de ces profils ; elle est acceptée par défaut pour compatibilité, et peut être refusée par version OCPP — voir [Enforcement des profils de sécurité OCPP](#enforcement-des-profils-de-sécurité-ocpp).

Les bornes doivent être enregistrées et autorisées dans l'application pour pouvoir se connecter. Les bornes non reconnues peuvent être :
- **Rejetées** (comportement par défaut)
- **Ajoutées automatiquement** (`autoAddUnknownChargepoints: true`)
- **Mises en attente** d'approbation (`pendingUnknownChargepoints: true`) : une notification à la première tentative. **Accepter** crée la borne ; **Refuser** la retire de la liste et rejette ses tentatives suivantes sans notification jusqu'au redémarrage du serveur (créer une borne avec cet identifiant lève le refus)

#### Enforcement des profils de sécurité OCPP

> Opt-in **indépendamment par version OCPP**, via `ocpp.v16.enforceSecurityProfile` et `ocpp.v201.enforceSecurityProfile` — activer l'un n'affecte pas l'autre, ce qui permet de migrer un parc mixte 1.6/2.0.1 version par version.

Par défaut, une borne peut se connecter en WS nu sans aucune authentification — un mode que ni le security whitepaper OCPP 1.6 ni le spec OCPP 2.0.1 ne reconnaissent comme valide, ce qui peut provoquer un comportement firmware indéfini côté borne (ex. rejet de commandes `TriggerMessage`). Activer `enforceSecurityProfile: true` sur une version restreint ses connexions aux 3 profils de sécurité approuvés par le spec :

| Profil accepté | Condition vérifiée |
|---|---|
| WS + Basic Auth | Mot de passe fourni dans le handshake (WS ou WSS) |
| WSS + Basic Auth | Mot de passe fourni dans le handshake (WS ou WSS) |
| WSS + mTLS | Certificat client validé par la chaîne TLS (`socket.authorized === true`) **et** `CN` du certificat == identité de la borne |

Toute tentative de connexion sur une version soumise à l'enforcement qui ne correspond à aucun de ces profils est rejetée (`401`), avec une notification admin automatique (raison `wss_no_auth` si aucune authentification n'est présentée en WSS, `ws_no_auth` si une connexion WS en clair n'envoie pas de mot de passe, `mtls_invalid` si un certificat client est présenté mais invalide ou l'identité ne correspond pas).

**Mot de passe et mTLS** : quand un certificat client est vérifié (CA reconnue et `CN` == identité), le mot de passe Basic Auth n'est ni exigé ni contrôlé — le certificat est l'identifiant (Security Profile 3), que l'enforcement soit activé ou non. Un mot de passe encore envoyé par la borne (par exemple gardé en mémoire après un changement de profil) ou encore enregistré pour elle côté serveur ne provoque pas de refus ; il est seulement logué. Sans certificat vérifié, les contrôles de mot de passe s'appliquent comme avant.

**Longueur du mot de passe** : le mot de passe d'une borne fait 8 à 40 caractères alphanumériques (plage commune à OCPP 1.6 et 2.0.1). Attention : OCPP 2.0.1 (A00.FR.205) exige **16 caractères au minimum** ; une borne en 2.0.1 peut refuser un mot de passe plus court. Utilisez 16 caractères ou plus pour les bornes 2.0.1.

**Prérequis pour le mode mTLS** : chaque borne doit posséder un certificat client dont le `CN` correspond exactement à son identité — voir [Génération automatique de certificats clients](#génération-automatique-de-certificats-clients). Un certificat unique partagé par toutes les bornes (CN générique) ne satisfait pas cette condition sous enforcement.

**Reverse proxy (Traefik, etc.)** : avec `ocpp.trustProxyProto: true`, une connexion arrivant en WS clair sur l'application avec l'en-tête `X-Forwarded-Proto: https` (ou `wss`) est considérée comme sécurisée par TLS en amont : la borne est affichée connectée en **WSS**, les logs indiquent `WSS (TLS terminated by proxy)` et un refus est classé `wss_no_auth`. Cela **n'a aucun effet sur l'authentification** : le mot de passe reste exigé. À n'activer que derrière un reverse proxy qui pose cet en-tête (sinon un client pourrait le falsifier). **Le mode WSS+mTLS reste impossible derrière un reverse proxy qui termine le TLS** (le certificat client n'est pas transmis à l'application) : seuls les profils Basic Auth restent utilisables dans ce cas.

**Reverse proxy en TCP passthrough (WSS + mTLS)** : le TLS arrive intact sur l'application, mais l'adresse de la connexion est celle du proxy. Toutes les bornes WSS partagent alors la limite de connexions (10 par minute et par adresse) et une identité en double n'est pas détectée. Avec `ocpp.wss.proxyProtocol: true` (`CPADMIN_OCPP_WSS_PROXY_PROTOCOL=true`), l'application lit l'adresse réelle dans l'en-tête PROXY protocol (v1 ou v2) que le proxy envoie avant le TLS ; elle sert à la limite de connexions, à la détection des doublons, aux journaux et à la fiche de la borne. Le proxy doit envoyer cet en-tête (Traefik : `serversTransport` TCP avec `proxyProtocol`, voir `docker/docker-compose.tls.yml`) : une connexion sans en-tête est coupée. À n'activer que si le port WSS n'est joignable que par le proxy (sinon un client pourrait annoncer l'adresse de son choix).

**Avertissement au démarrage** : quand l'enforcement est activé sur une version alors que `ocpp.wss.caFile` est vide, un avertissement est logué au démarrage — les certificats clients ne peuvent pas être vérifiés, toute connexion mTLS serait donc refusée (le message indique le chemin de la CA client locale quand elle existe).

### Heartbeat et surveillance des connexions

Le serveur utilise deux mécanismes complémentaires pour détecter les bornes déconnectées ou silencieuses.

#### Ping WebSocket (niveau transport)
La bibliothèque `ocpp-rpc` envoie des trames ping WebSocket à chaque borne à son intervalle par défaut (30 secondes). En l'absence de pong, la connexion est immédiatement interrompue. Ce mécanisme détecte les coupures réseau (perte de lien 4G, timeout NAT, etc.) en ~60 secondes, indépendamment de la configuration OCPP.

Le report d'activité (`deferPingsOnActivity`) est activé : si une borne envoie activement des messages OCPP (ex. `MeterValues`), le ping est reporté jusqu'à ce que la connexion soit idle, ce qui réduit le trafic inutile sur les connexions à la consommation.

#### Watchdog heartbeat (niveau applicatif)
Un watchdog côté serveur vérifie périodiquement si chaque borne connectée a bien envoyé un message `Heartbeat` récemment. Une borne n'ayant pas envoyé de heartbeat depuis `HeartbeatInterval × 2` secondes est déconnectée de force.

L'intervalle de heartbeat est un **paramètre système global** géré exclusivement dans *Paramètres → Configuration OCPP par défaut* : la clé `HeartbeatInterval` pour les bornes OCPP 1.6 et la variable `OCPPCommCtrlr.HeartbeatInterval` pour les bornes OCPP 2.0.1. Il est renvoyé dans la réponse au `BootNotification`, appliqué lors de l'initialisation et ne peut pas être surchargé par borne. Le watchdog relit en base, à chaque cycle, la valeur correspondant à la version OCPP de chaque borne, de sorte qu'une modification prend effet immédiatement sans redémarrage du serveur.

Lorsqu'une borne est déconnectée par le watchdog, une notification **Borne morte (timeout heartbeat)** est envoyée aux admins et managers (web push par défaut, email en option). La notification générique *borne hors ligne* est supprimée dans ce cas pour éviter les doublons.

> **Valeur par défaut :** 600 secondes. Le timeout effectif avant déconnexion est de 1200 secondes (20 minutes).

---

## Système de notifications

L'application propose un système d'alertes piloté par les événements.

### Canaux disponibles

| Canal | Configuration requise |
|---|---|
| **Email** | Serveur SMTP (`notifs.mail`) |
| **Web Push** | Clés VAPID (`notifs.webpush`) |
| **Pushover** | Token et clé utilisateur (dans le profil utilisateur) |

### Types d'événements

#### Événements Administrateur

| Événement | Description |
|---|---|
| Démarrage / arrêt serveur | Le serveur OCPP a démarré ou s'est arrêté |
| Borne en attente | Une borne inconnue tente de se connecter |
| Ajout automatique de borne | Une borne inconnue a été ajoutée automatiquement |
| Identité dupliquée | Même identifiant de borne depuis une IP différente |
| Flapping | Reconnexions rapides et répétées d'une borne |
| Connexion refusée | Une borne a été refusée (inconnue, non autorisée, mot de passe absent ou faux, profil de sécurité non respecté…) — au plus une fois par `refusedCooldownMinutes` pour une même identité et une même raison |
| Résultat de l'initialisation | Clés / variables de la configuration par défaut refusées, non supportées ou nécessitant un redémarrage |
| Envoi des diagnostics / journaux | Envoi terminé ou en échec |
| Mise à jour firmware | Firmware installé ou mise à jour en échec |

#### Événements Manager

| Événement | Description |
|---|---|
| Borne en ligne / hors ligne | Changement d'état de connexion d'une borne |
| **Borne morte (timeout heartbeat)** | Déconnexion forcée côté serveur d'une borne qui ne répond plus |
| Connecteur disponible / indisponible | Changement de statut d'un connecteur |
| Connecteur en panne | Un connecteur (ou la borne, connecteur 0) passe en `Faulted` : panne bloquante |
| Avertissement connecteur | Un connecteur signale un code d'erreur sans passer en `Faulted` (ex. `HighTemperature` pendant une charge qui continue) ; en OCPP 2.0.1, `Problem` sans `Faulted` dans les 5 secondes. Si le `Faulted` arrive après l'avertissement, une notification de panne est envoyée en plus. Ces deux notifications donnent le code fournisseur et sa signification quand elle est dans le [dictionnaire](#codes-derreur-fournisseur) |
| Rejets d'autorisation répétés | Seuil de rejets atteint pour un badge |
| Transaction démarrée / terminée | Activité de charge sur un site |

#### Événements Utilisateur

| Événement | Description |
|---|---|
| Transaction démarrée / terminée | Ma session de charge démarre ou se termine |
| Véhicule chargé | Le véhicule ne consomme plus d'énergie (connecteur `SuspendedEV`, charge cible atteinte) : il peut être débranché |

Chaque utilisateur peut configurer ses préférences de notification (quels événements recevoir et sur quels canaux) via les paramètres de l'application.

> **Comportement par défaut :** Les utilisateurs n'ayant jamais configuré leurs préférences reçoivent tous les événements applicables à leur rôle par **email** (si le SMTP est configuré). Ce comportement peut être restreint en listant des événements dans `notifs.defaultDisabledEvents` (config.json) ou `CPADMIN_NOTIF_DISABLED_EVENTS` (env). Les utilisateurs peuvent toujours surcharger ces défauts dans leur profil.

---

## Journalisation

L'application utilise **Winston** avec rotation quotidienne des fichiers de log.

| Fichier | Contenu | Rétention |
|---|---|---|
| `logs/app-YYYY-MM-DD.log` | Tous les logs (selon le niveau configuré) | 30 jours |
| `logs/error-YYYY-MM-DD.log` | Erreurs uniquement | 90 jours |

Taille maximale par fichier : 20 Mo.

Les scopes de logging prédéfinis sont : `CPADM` (application), `WEBUI` (serveur web), `AUTH` (authentification), `OCPP` (serveur OCPP), `CERTCA` (autorité de certification des certificats clients), `NOTIF`, `NOTIFMAIL`, `NOTIFPUSH`, `NOTIFPUSHOVER` (notifications), `SQLDB` (base de données).

En mode développement, les logs sont également affichés en console avec coloration par scope.

Pour activer temporairement la sortie console en production (ex. pour diagnostiquer une erreur au démarrage), définir la variable d'environnement `LOG_CONSOLE=true` :

```bash
LOG_CONSOLE=true npm start
```

La sortie console en production utilise du texte brut (sans couleurs ANSI).

---

## Internationalisation

L'application est livrée avec :
- **Français** (`fr`) — langue par défaut
- **Anglais** (`en`)

La langue par défaut est configurée dans `config.json` (`language`) ou via la variable d'environnement `CPADMIN_LANGUAGE`. Chaque utilisateur peut choisir sa langue préférée dans son profil.

Les traductions incluent l'interface, les notifications, les exports CSV et les formats de dates.

### Ajouter une nouvelle langue

De nouvelles langues peuvent être ajoutées **sans modifier le code source**. Le moteur i18n découvre automatiquement tous les fichiers `.json` du dossier `locales/` au démarrage.

Pour ajouter une langue (ex. allemand `de`) :

1. Copier un fichier de locale existant comme modèle :
   ```bash
   cp locales/en.json locales/de.json
   ```
2. Traduire toutes les valeurs dans `locales/de.json` (conserver les clés inchangées)
3. Mettre à jour la section `language_label` et `_localeConfig` pour la nouvelle locale :
   ```json
   {
     "language_label": "🇩🇪 Deutsch",
     "_localeConfig": {
       "dateFns": "de",
       "flatpickrLocale": "de",
       "dateFormat": "d.m.Y",
       "dateTimeFormat": "d.m.Y H:i"
     }
   }
   ```
4. Définir la nouvelle langue par défaut (optionnel) :
   - Dans `config.json` : `"language": "de"`
   - Ou via variable d'environnement : `CPADMIN_LANGUAGE=de`
5. Redémarrer l'application

> Avec Docker, les locales intégrées (`en`, `fr`) font partie de l'image et sont mises à jour à chaque nouvelle version. Pour ajouter une locale personnalisée **sans reconstruire l'image**, placez le fichier `.json` dans le volume `locales-custom`. Les fichiers personnalisés sont fusionnés par-dessus les locales intégrées — les clés du fichier personnalisé surchargent celles de l'image, le reste est conservé. Voir [`docker/README.fr.md`](docker/README.fr.md) pour les détails.

---

## Scripts de développement

```bash
# Démarrer en production
npm start

# Démarrer en mode développement
npm run start-dev

# Démarrer en mode développement avec surveillance des fichiers (rechargement automatique)
npm run start-watch

# Vérifier le style de code (ESLint sur src/)
npm run lint:check

# Corriger automatiquement les problèmes de style
npm run lint:fix

# Formater le code avec Prettier
npm run format:fix

# Vérifier le formatage sans modifier
npm run format:check

# Sauvegarder la base de données (voir Base de données > Sauvegarde)
npm run backup

# Lancer les tests
npm test

# Lancer les tests en mode surveillance
npm run test:watch

# Lancer les tests avec rapport de couverture
npm run test:coverage

# Lancer les tests en mode CI (couverture + forceExit)
npm run test:ci

# Tests de bout en bout (Playwright — démarre l'application sur le port 3099 avec une base e2e.db dédiée)
npm run test:e2e
# … avec l'interface interactive de Playwright
npm run test:e2e:ui

# Analyser les secrets dans les fichiers source
npm run audit:secrets

# Auditer les dépendances npm pour les vulnérabilités critiques (production / dépendances de dev incluses)
npm run audit:deps
npm run audit:depsdev
```

---

## Base de données

L'application utilise **SQLite** avec le mode **WAL** (Write-Ahead Logging) pour de meilleures performances en concurrence.

Les migrations sont exécutées automatiquement au démarrage depuis le dossier `migrations/`. La base de données est créée dans le dossier `config/` avec le nom configuré (défaut : `cpadmin.db`).

### Sauvegarde

Un script de sauvegarde est fourni dans `scripts/backup.js`. Il utilise l'API de sauvegarde en ligne de `better-sqlite3`, compatible WAL et sans interruption de service. La même archive est téléchargeable depuis la page Administration système (admin uniquement).

Chaque sauvegarde est une **archive ZIP** contenant :

- la base SQLite ;
- la **CA cliente locale** (`certs/clients/ca.crt`, `ca.key`, `ca.srl`) et les **certificats clients par borne** (`certs/clients/cp-<identity>/`) ;
- la **CA mTLS manuelle** définie dans `ocpp.wss.caFile` (et sa clé privée si elle est trouvée à côté — un avertissement est émis sinon) ;
- un `MANIFEST.txt` listant le contenu inclus et les éventuels avertissements.

Ces certificats ne sont pas régénérables sans réémettre et redéployer un certificat sur chaque borne. Les certificats serveur (Let's Encrypt / Traefik), le certificat HTTPS de l'interface web et la racine publique ne sont **pas** inclus. L'archive contient des clés privées : la stocker de façon sécurisée.

```bash
# Sauvegarde avec les paramètres par défaut (7 sauvegardes conservées dans config/backups/)
npm run backup

# Destination et rétention personnalisées
node scripts/backup.js --backup-dir /mnt/nas/backups --keep 30

# Chemin de base de données personnalisé
node scripts/backup.js --db-path /data/cpadmin.db --backup-dir /backups
```

Les fichiers de sauvegarde sont nommés `cpadmin_YYYY-MM-DD_HH-MM-SS.zip`. Les sauvegardes excédant la limite `--keep` sont supprimées automatiquement (les anciennes sauvegardes `.db` des versions précédentes sont aussi rotées).

**Procédure de restauration :**

1. Arrêter l'application.
2. Dézipper la sauvegarde souhaitée dans le dossier de config (les entrées sont relatives à celui-ci ; celles sous `external/` viennent de l'extérieur, voir `MANIFEST.txt`) :
   ```bash
   unzip -o config/backups/cpadmin_YYYY-MM-DD_HH-MM-SS.zip -d config
   ```
   (pour une ancienne sauvegarde `.db` : `cp config/backups/cpadmin_….db config/cpadmin.db`)
3. Supprimer les fichiers WAL s'ils existent :
   ```bash
   rm -f config/cpadmin.db-shm config/cpadmin.db-wal
   ```
4. Redémarrer l'application.

**Docker — sauvegarde planifiée (optionnel) :**

Ajouter ce service dans votre `docker-compose.yml` :

```yaml
backup:
  image: ghcr.io/wocha-fr/ocpp-cp-admin:latest
  restart: unless-stopped
  entrypoint: /bin/sh
  command: >
    -c "while true; do
          node /app/scripts/backup.js --backup-dir /backups --keep 30;
          sleep 86400;
        done"
  volumes:
    - ./data/config:/app/config
    - ./data/backups:/backups
  environment:
    - NODE_ENV=production
```

### Tables principales

| Table | Description |
|---|---|
| `sites` | Sites de recharge (avec les réglages de tarif `currency`, `timezone`, `default_price_per_kwh`) |
| `site_tariff_periods` | Tranches tarifaires d'un site (libellé, jours, heures de début/fin, prix du kWh) ; `version_id` NULL = grille « depuis l'origine » |
| `site_tariff_versions` | Grilles datées d'un site (`valid_from`, prix par défaut) |
| `users` | Comptes utilisateurs |
| `user_sites` | Association utilisateurs ↔ sites (avec rôle) |
| `chargepoints` | Bornes de recharge enregistrées |
| `evses` | EVSE des bornes OCPP 2.0.1 |
| `connectors` | Connecteurs des bornes |
| `chargepoint_config` | Clés de configuration des bornes OCPP 1.6 (avec l'indicateur de valeur verrouillée / override) |
| `chargepoint_variables` | Variables du device model des bornes OCPP 2.0.1 (composant, variable, attribut, instance, EVSE) |
| `chargepoint_init_config` / `chargepoint_init_variables` | Configuration OCPP par défaut appliquée aux bornes (clés 1.6 / variables 2.0.1) |
| `id_tags` | Badges RFID (propriétaire, site, expiration, catégorie pro/perso, type de jeton) |
| `id_tags_events` | Refus d'autorisation des badges |
| `transactions` | Sessions de charge, identifiées par borne (`chargepoint_id`, `transaction_id`) : statut `Active` / `Completed` / `Rejected`, site, salarié et catégorie figés au démarrage (`site_id`, `user_id`, `user_name`, `tag_category`), coût figé (`cost`, `cost_currency`, `cost_details`), `closed_by` (`station` ou `server`) |
| `transactions_values` | Données de comptage temps réel d'une session |
| `transaction_corrections` | Journal des corrections d'une session (badge corrigé, coût recalculé) : auteur, motif, avant / après |
| `ocpp_messages` | Journal des messages OCPP |
| `users_password_resets` | Jetons de réinitialisation de mot de passe |
| `charging_profiles` | Profils de charge appliqués sur les bornes |
| `reservations` | Réservations de connecteurs actives et historiques |
| `error_events` | Journal persistant des erreurs matérielles/réseau (fautes StatusNotification, déconnexions, timeouts heartbeat, événements de sécurité, événements d'alerte du device model) |
| `vendor_error_codes` | Dictionnaire des codes d'erreur fournisseur : fabricant, modèle (`''` = tous les modèles), code, libellé, détails |
| `notification_preferences` / `push_subscriptions` / `notification_log` | Préférences de notification par utilisateur et canal, abonnements Web Push, notifications envoyées |

---

## Licence

Ce projet est distribue sous licence GNU Affero General Public License v3.0 (AGPL-3.0-only).

- Texte complet de la licence : [LICENSE](LICENSE)
- Copyright : [COPYRIGHT](COPYRIGHT)
- Auteurs : [AUTHORS](AUTHORS)
- Processus de contribution : [CONTRIBUTING.md](CONTRIBUTING.md)

Toute version modifiee et exploitee comme service reseau doit fournir son code source correspondant sous AGPL-3.0-only.
