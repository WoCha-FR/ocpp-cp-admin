# Déploiement Docker

Six fichiers Docker Compose sont disponibles dans le dossier `docker/`.
Choisissez celui qui correspond à votre infrastructure.

> **Bornes inconnues** : elles sont **mises en attente d'approbation** dans tous les fichiers compose (`CPADMIN_OCPP_AUTO_ADD=false`, `CPADMIN_OCPP_PENDING_UNKNOWN=true`) : un administrateur les accepte en un clic (une notification est envoyée). N'activez pas `AUTO_ADD` sur un serveur exposé à Internet — tout équipement qui se connecte serait enregistré.
>
> **Secret de session** : remplacez `CPADMIN_SESSION_SECRET` (32 caractères aléatoires ou plus). Avec la valeur d'exemple, un secret trop court ou vide, un avertissement est journalisé au démarrage et ajouté à la notification *Serveur démarré*.

> **🇬🇧 [English version](README.md)**

---

## Fichiers disponibles

| Fichier | Cas d'usage |
|---|---|
| `docker-compose.http.yml` | Déploiement simple, HTTP uniquement |
| `docker-compose.https.yml` | Déploiement simple, HTTPS/WSS géré par l'app |
| `docker-compose.yml` | Stack complète avec Traefik (HTTPS, TLS termination) + FTP |
| `docker-compose.tls.yml` | Stack complète avec Traefik, HTTPS + WSS passthrough + export des certs |
| `docker-compose.traefik-ext.yml` | Traefik externe — HTTPS, TLS termination (sans Traefik déployé) |
| `docker-compose.tls-ext.yml` | Traefik externe — HTTPS + WSS passthrough (sans Traefik déployé) |

---

### `docker-compose.http.yml` — App seule (HTTP + WS)

Le plus simple. L'application est exposée directement sans reverse proxy.

- **Port 3000** : interface web (HTTP)
- **Port 9000** : serveur OCPP WebSocket

```bash
docker compose -f docker/docker-compose.http.yml up -d
```

> Adapté pour un usage interne, du développement, ou si un reverse proxy externe est déjà en place.

**Variables à adapter avant le démarrage :**

| Variable / Valeur | Rôle | Obligatoire |
|---|---|---|
| `CPADMIN_PUBLIC_URL=http://localhost:3000` | URL publique de l'interface (liens dans les notifications) | Oui |
| `CPADMIN_OCPP_WS_URL=ws://localhost:9000` | URL WebSocket OCPP communiquée aux bornes | Oui |
| `CPADMIN_DIAGNOSTICS_URL=ftp://ocpp:changeme@localhost` | URL FTP pour les diagnostics — adapter l'hôte et les identifiants | Oui |
| `CPADMIN_SESSION_SECRET=change-me-in-production` | Secret de signature des sessions — utiliser au moins 32 caractères aléatoires | Oui |
| FTP `USERS=ocpp\|changeme` | Identifiants FTP (utilisateur et mot de passe) | Oui |
| FTP `ADDRESS=localhost` | Adresse externe utilisée par les bornes en mode passif FTP | Oui |

---

### `docker-compose.https.yml` — App seule (HTTPS + WSS)

L'application gère elle-même le TLS. Les certificats sont obtenus via **Let's Encrypt** (certbot standalone) et automatiquement déposés dans `./data/config/certs/`.

- **Port 3001** : interface web (HTTPS)
- **Port 9000** : OCPP WebSocket non chiffré (Security Profile 1 quand la borne envoie un mot de passe)
- **Port 9001** : OCPP WebSocket Secure (TLS géré par l'app, Security Profile 2/3)

**Premier démarrage — obtenir les certificats avant de lancer le reste de la stack :**

```bash
docker compose -f docker/docker-compose.https.yml up certbot
# Attendre le message "[certbot] Certificates deployed." puis :
docker compose -f docker/docker-compose.https.yml up -d
```

**Variables à adapter avant le démarrage :**

| Variable / Valeur | Rôle | Obligatoire |
|---|---|---|
| `CERTBOT_DOMAIN=cpadmin.example.com` | Domaine pour le certificat Let's Encrypt — doit être accessible publiquement | Oui |
| `CERTBOT_EMAIL=admin@example.com` | E-mail pour les alertes d'expiration Let's Encrypt | Oui |
| `CPADMIN_PUBLIC_URL=https://cpadmin.example.com` | URL HTTPS publique de l'interface | Oui |
| `CPADMIN_OCPP_WS_URL=ws://cpadmin.example.com:9000` | URL OCPP WS (bornes sans TLS) | Oui |
| `CPADMIN_OCPP_WSS_URL=wss://cpadmin.example.com:9001` | URL OCPP WSS (bornes avec TLS) | Oui |
| `CPADMIN_DIAGNOSTICS_URL=ftp://ocpp:changeme@cpadmin.example.com` | URL FTP pour les diagnostics — adapter l'hôte et les identifiants | Oui |
| `CPADMIN_SESSION_SECRET=change-me-in-production` | Secret de signature des sessions — utiliser au moins 32 caractères aléatoires | Oui |
| FTP `USERS=ocpp\|changeme` | Identifiants FTP | Oui |
| FTP `ADDRESS=cpadmin.example.com` | Adresse externe pour le mode passif FTP | Oui |

**Prérequis :**
- Le port 80 doit être accessible publiquement pour le challenge ACME HTTP
- `CPADMIN_WEBUI_HTTPS_ENABLED=true` et `CPADMIN_OCPP_WSS_ENABLED=true` sont déjà définis dans le compose — aucune modification manuelle de `config.json` n'est nécessaire
- `CPADMIN_OCPP_WSS_ROOT_CA_FILE=certs/isrg-root-x1.pem` est également déjà défini : l'application embarque le certificat racine Let's Encrypt (`ISRG Root X1`), donc le téléchargement de dépannage du certificat WSS depuis la fiche borne fonctionne dès le départ (voir [Root CA — dépannage du certificat serveur WSS](../README.fr.md#root-ca--dépannage-du-certificat-serveur-wss))

---

### `docker-compose.yml` — Traefik + FTP (HTTPS, TLS termination)

Stack complète avec trois services :

| Service | Rôle |
|---|---|
| **Traefik** | Reverse proxy, HTTPS (Let's Encrypt via TLS challenge) + WSS sur le port 443 |
| **ocpp-cp-admin** | Application (HTTP + WS en interne) |
| **FTP** | Serveur FTP pour la récupération des diagnostics de bornes |

**Routage Traefik :**
- `http://cpadmin.local` → redirection vers HTTPS
- `https://cpadmin.local` → interface web (TLS terminé par Traefik)
- `ws://ws.cpadmin.local` (port 80) → OCPP WebSocket (bornes sans TLS)
- `wss://ws.cpadmin.local` (port 443) → OCPP WebSocket (TLS terminé par Traefik — Security Profile 2, mot de passe ; le mTLS / Profile 3 est impossible derrière un proxy qui termine le TLS)

`CPADMIN_OCPP_TRUST_PROXY_PROTO=true` est positionné : les bornes connectées en `wss://` via Traefik apparaissent connectées en WSS (sans effet sur l'authentification).

```bash
docker compose -f docker/docker-compose.yml up -d
```

> L'app ne gère pas le TLS — Traefik s'en charge via Let's Encrypt.

**Variables à adapter avant le démarrage :**

| Variable / Valeur | Rôle | Obligatoire |
|---|---|---|
| `admin@cpadmin.local` (email ACME dans `command:`) | E-mail pour les alertes d'expiration Let's Encrypt | Oui |
| `cpadmin.local` (labels Traefik) | Domaine de l'interface web | Oui |
| `ws.cpadmin.local` (labels Traefik) | Domaine du point d'entrée WebSocket OCPP | Oui |
| `CPADMIN_PUBLIC_URL=https://cpadmin.local` | URL HTTPS publique de l'interface | Oui |
| `CPADMIN_OCPP_WS_URL=ws://ws.cpadmin.local` | URL OCPP WS communiquée aux bornes | Oui |
| `CPADMIN_OCPP_WSS_URL=wss://ws.cpadmin.local` | URL OCPP WSS communiquée aux bornes | Oui |
| `CPADMIN_DIAGNOSTICS_URL=ftp://ocpp:changeme@ftp.cpadmin.local` | URL FTP pour les diagnostics — mêmes identifiants que `USERS` du service FTP ci-dessous | Oui |
| `CPADMIN_SESSION_SECRET=change-me-with-a-random-secret` | Secret de signature des sessions — utiliser au moins 32 caractères aléatoires | Oui |
| FTP `USERS=ocpp\|changeme` | Identifiants FTP | Oui |
| FTP `ADDRESS=ftp.cpadmin.local` | Adresse externe pour le mode passif FTP | Oui |

---

### `docker-compose.tls.yml` — Traefik + FTP (HTTPS + WSS passthrough)

Version sécurisée complète. Traefik gère le HTTPS pour l'interface web (Let's Encrypt) et fait du **TCP passthrough** pour le WSS OCPP, permettant à l'app de gérer le TLS et l'authentification par certificat client (Security Profile 3).

Traefik génère **deux certificats** (RSA2048 + ECDSA P-256) via Let's Encrypt. Ils sont automatiquement extraits vers `./data/config/certs/` par deux services `cert-dumper` dédiés.

| Service | Rôle |
|---|---|
| **Traefik** | Reverse proxy HTTPS (Let's Encrypt, RSA + ECDSA) + TCP passthrough WSS |
| **cert-dumper-rsa** | Surveille `acme-rsa.json` et copie le certificat RSA de `CERT_DOMAIN` dans `./data/config/certs/` |
| **cert-dumper-ecdsa** | Surveille `acme-ecdsa.json` et copie le certificat ECDSA de `CERT_DOMAIN` dans `./data/config/certs/` |
| **cert-init** | One-shot : génère une CA locale + certificat client partagé (`client.pem`) dans `./data/config/certs/` — ignoré si les fichiers existent déjà |
| **ocpp-cp-admin** | Application (OCPP WSS géré en interne) |
| **FTP** | Serveur FTP pour les diagnostics |

**Routage :**
- `https://cpadmin.local` (port 443) → interface web (TLS terminé par Traefik)
- `http://cpadmin.local` (port 80) → redirection automatique vers HTTPS
- `ws://ws.cpadmin.local` (port 80) → OCPP WS (bornes sans TLS)
- `wss://ws.cpadmin.local` (port 443) → OCPP WSS (TCP passthrough — TLS géré par l'app)

```bash
docker compose -f docker/docker-compose.tls.yml up -d
```

**Variables à adapter avant le démarrage :**

| Variable / Valeur | Rôle | Obligatoire |
|---|---|---|
| `admin@cpadmin.local` (email ACME, répété pour les resolvers RSA et ECDSA) | E-mail pour les alertes d'expiration Let's Encrypt | Oui |
| `cpadmin.local` (labels Traefik) | Domaine de l'interface web | Oui |
| `ws.cpadmin.local` (labels Traefik) | Domaine du point d'entrée WebSocket OCPP | Oui |
| `CERT_DOMAIN=cpadmin.local` (les deux cert-dumpers) | Domaine **principal** du certificat — même valeur que `tls.domains[0].main` dans les labels | Oui |
| `CPADMIN_PUBLIC_URL=https://cpadmin.local` | URL HTTPS publique de l'interface | Oui |
| `CPADMIN_OCPP_WS_URL=ws://ws.cpadmin.local` | URL OCPP WS (bornes sans TLS) | Oui |
| `CPADMIN_OCPP_WSS_URL=wss://ws.cpadmin.local` | URL OCPP WSS (bornes avec TLS, Security Profile 2/3) | Oui |
| `CPADMIN_DIAGNOSTICS_URL=ftp://ocpp:changeme@ftp.cpadmin.local` | URL FTP pour les diagnostics — mêmes identifiants que `USERS` du service FTP ci-dessous | Oui |
| FTP `USERS=ocpp\|changeme` | Identifiants FTP | Oui |
| FTP `ADDRESS=ftp.cpadmin.local` | Adresse externe pour le mode passif FTP | Oui |

**Prérequis :**
- `CPADMIN_OCPP_WSS_ENABLED=true` est déjà défini dans le compose — aucune modification manuelle de `config.json` n'est nécessaire
- **Adresse réelle des bornes WSS (PROXY protocol)** : en TCP passthrough, l'application ne voit que l'adresse de Traefik (limite de connexions commune à toutes les bornes WSS, identités en double non détectées). Le compose fait donc envoyer par Traefik un en-tête PROXY protocol v2 (`configs.traefik-ocpp`, chargé par `--providers.file.filename`, et label `serversTransport=ocpp-proxy-protocol@file`) et active `CPADMIN_OCPP_WSS_PROXY_PROTOCOL=true`. Les deux vont ensemble : sans l'en-tête, l'application coupe la connexion WSS. Le bloc `configs` avec `content` demande Docker Compose 2.23 ou plus récent. Le port 9001 de l'application ne doit pas être publié (seul Traefik doit le joindre).
- Les cert-dumpers alimentent automatiquement `./data/config/certs/` avec `rsa-server.crt`, `rsa-server.key`, `ecdsa-server.crt`, `ecdsa-server.key` — aucune manipulation manuelle de certificats n'est nécessaire. Les clés privées sont attribuées à l'utilisateur de l'app (UID/GID 10001) en mode `600`. Si le certificat de `CERT_DOMAIN` est introuvable, le cert-dumper journalise une erreur explicite (normal uniquement au tout premier démarrage, avant que Traefik ait obtenu le certificat) — sinon l'app garderait le certificat d'amorçage de 7 jours créé par `cert-init`
- `CPADMIN_OCPP_WSS_ROOT_CA_FILE=certs/isrg-root-x1.pem` est également déjà défini : l'application embarque le certificat racine Let's Encrypt (`ISRG Root X1`), donc le téléchargement de dépannage du certificat WSS depuis la fiche borne fonctionne dès le départ (voir [Root CA — dépannage du certificat serveur WSS](../README.fr.md#root-ca--dépannage-du-certificat-serveur-wss))

**Security Profile 3 — authentification par certificat client :**

Au premier `docker compose up`, `cert-init` génère automatiquement dans `./data/config/certs/` :
- `ca.key` / `ca.crt` — CA locale (validité : 10 ans)
- `client.key` / `client.crt` / `client.pem` — certificat partagé par toutes les bornes (validité : 1 an)

Pour activer le Security Profile 3, ajouter dans `config.json` et redémarrer :

```json
"wss": {
  "strictClientCert": true,
  "caFile": "certs/ca.crt"
}
```

Déposer ensuite `./data/config/certs/client.pem` (contient certificat + clé privée) sur chaque borne.

> `cert-init` est idempotent : les fichiers déjà présents ne sont jamais écrasés. Pour renouveler le certificat client, supprimer `client.pem` et relancer la stack.

> **Certificat générique, sans binding par identité :** le certificat généré par `cert-init` a un `CN` générique (`ocpp-client`), partagé par toutes les bornes — il ne satisfait **pas** l'[enforcement des profils de sécurité OCPP](../README.fr.md#enforcement-des-profils-de-sécurité-ocpp) (`ocpp.v16.enforceSecurityProfile` / `ocpp.v201.enforceSecurityProfile`), qui exige que le `CN` corresponde exactement à l'identité de chaque borne. Si vous prévoyez d'activer l'enforcement, utilisez plutôt la [génération automatique de certificats par borne](../README.fr.md#génération-automatique-de-certificats-clients) de l'application, et pointez `caFile` vers `ocpp.wss.clientCa.certFile` (défaut `certs/clients/ca.crt`) plutôt que vers le `ca.crt` de `cert-init`.

---

---

### `docker-compose.traefik-ext.yml` — Traefik externe (HTTPS, TLS termination)

Même routage que `docker-compose.yml` mais sans déployer de conteneur Traefik. À utiliser lorsque Traefik est déjà en cours d'exécution sur votre serveur.

**Prérequis :**

1. Créer le réseau Docker partagé (une seule fois) :
   ```bash
   docker network create traefik
   ```
   Adapter le nom dans le compose si votre réseau s'appelle autrement.
2. Dans votre Traefik existant, activer la découverte Docker sur ce réseau : `providers.docker.network = traefik`
3. Trouver le nom de votre certresolver et remplacer `letsencrypt` dans les deux labels `certresolver`.

   Dans la configuration statique de Traefik (YAML, TOML ou flags CLI), rechercher la section `certificatesResolvers` :

   ```yaml
   # traefik.yml (config statique)
   certificatesResolvers:
     monresolver:       # ← c'est ce nom qu'il faut utiliser
       acme:
         email: admin@example.com
         storage: /letsencrypt/acme.json
         tlsChallenge: {}
   ```

   Remplacer ensuite `letsencrypt` dans les labels du compose :
   ```yaml
   - "traefik.http.routers.ui.tls.certresolver=monresolver"
   - "traefik.http.routers.ocpp-wss.tls.certresolver=monresolver"
   ```

   > Si `keyType` n'est pas précisé dans votre config Traefik, le resolver utilise **RSA2048** par défaut.

```bash
docker compose -f docker/docker-compose.traefik-ext.yml up -d
```

**Variables à adapter avant le démarrage :**

| Variable / Valeur | Rôle | Obligatoire |
|---|---|---|
| `cpadmin.local` (labels Traefik) | Domaine de l'interface web | Oui |
| `ws.cpadmin.local` (labels Traefik) | Domaine du point d'entrée WebSocket OCPP | Oui |
| `letsencrypt` (labels certresolver) | Nom du resolver Let's Encrypt de votre Traefik existant | Oui |
| `CPADMIN_PUBLIC_URL=https://cpadmin.local` | URL HTTPS publique de l'interface | Oui |
| `CPADMIN_OCPP_WS_URL=ws://ws.cpadmin.local` | URL OCPP WS communiquée aux bornes | Oui |
| `CPADMIN_OCPP_WSS_URL=wss://ws.cpadmin.local` | URL OCPP WSS communiquée aux bornes | Oui |
| `CPADMIN_DIAGNOSTICS_URL=ftp://ocpp:changeme@ftp.cpadmin.local` | URL FTP pour les diagnostics — mêmes identifiants que `USERS` du service FTP ci-dessous | Oui |
| `CPADMIN_SESSION_SECRET=change-me-with-a-random-secret` | Secret de signature des sessions — utiliser au moins 32 caractères aléatoires | Oui |
| FTP `USERS=ocpp\|changeme` | Identifiants FTP | Oui |
| FTP `ADDRESS=ftp.cpadmin.local` | Adresse externe pour le mode passif FTP | Oui |

---

### `docker-compose.tls-ext.yml` — Traefik externe (HTTPS + WSS passthrough)

Même routage que `docker-compose.tls.yml` mais sans déployer de conteneur Traefik. Traefik effectue un TCP passthrough pour le WSS OCPP — l'app gère le TLS et l'authentification par certificat client (Security Profile 3).

**Prérequis :**

1. Créer le réseau Docker partagé (une seule fois) :
   ```bash
   docker network create traefik
   ```
2. Dans votre Traefik existant, activer la découverte Docker sur ce réseau : `providers.docker.network = traefik`
3. Identifier le nom et le type de clé de vos certresolvers.

   Dans la configuration statique de Traefik, repérer le champ `keyType` sous `certificatesResolvers` :

   ```yaml
   # traefik.yml (config statique)
   certificatesResolvers:
     letsencrypt-rsa:
       acme:
         keyType: RSA2048    # ← resolver RSA
         email: admin@example.com
         storage: /letsencrypt/acme-rsa.json
         httpChallenge:
           entryPoint: web
     letsencrypt-ecdsa:
       acme:
         keyType: EC256      # ← resolver ECDSA
         email: admin@example.com
         storage: /letsencrypt/acme-ecdsa.json
         httpChallenge:
           entryPoint: web
   ```

   > Si `keyType` est absent, Traefik utilise **RSA2048** par défaut.

   **J'ai deux resolvers (RSA + ECDSA) :** remplacer `letsencrypt-rsa` et `letsencrypt-ecdsa` dans les labels par vos noms de resolvers.

   **Je n'ai qu'un seul resolver :** utiliser le même nom pour les deux labels `letsencrypt-rsa` et `letsencrypt-ecdsa`. Le WSS OCPP en passthrough fonctionnera quand même — l'app gère le TLS elle-même. Seule la génération du cert ECDSA est ignorée, ce qui n'a aucun impact si vos bornes ne l'exigent pas.
   ```yaml
   - "traefik.http.routers.ui.tls.certresolver=monresolver"
   - "traefik.http.routers.ui-ecdsa.tls.certresolver=monresolver"  # même resolver
   ```
   Dans ce cas, pointer les deux bind mounts des cert-dumpers vers le même fichier acme.

4. Adapter le bind mount des cert-dumpers pour pointer vers le dossier letsencrypt de votre Traefik (celui contenant `acme-rsa.json` et `acme-ecdsa.json`) :
   ```yaml
   # Exemple chemin hôte :
   - /opt/traefik/letsencrypt:/traefik:ro
   # Ou, si Traefik utilise un volume Docker nommé :
   - letsencrypt:/traefik:ro
   # (ajouter en bas : volumes: { letsencrypt: { external: true } })
   ```

```bash
docker compose -f docker/docker-compose.tls-ext.yml up -d
```

**Variables à adapter avant le démarrage :**

| Variable / Valeur | Rôle | Obligatoire |
|---|---|---|
| `cpadmin.local` (labels Traefik) | Domaine de l'interface web | Oui |
| `ws.cpadmin.local` (labels Traefik) | Domaine du point d'entrée WebSocket OCPP | Oui |
| `letsencrypt-rsa` / `letsencrypt-ecdsa` (labels certresolver) | Noms des resolvers RSA/ECDSA de votre Traefik existant | Oui |
| volume cert-dumper `/opt/traefik/letsencrypt` | Chemin vers le dossier letsencrypt de votre Traefik externe | Oui |
| `CERT_DOMAIN=cpadmin.local` (les deux cert-dumpers) | Domaine **principal** du certificat — même valeur que `tls.domains[0].main` dans les labels | Oui |
| `CPADMIN_PUBLIC_URL=https://cpadmin.local` | URL HTTPS publique de l'interface | Oui |
| `CPADMIN_OCPP_WS_URL=ws://ws.cpadmin.local` | URL OCPP WS (bornes sans TLS) | Oui |
| `CPADMIN_OCPP_WSS_URL=wss://ws.cpadmin.local` | URL OCPP WSS (bornes avec TLS, Security Profile 2/3) | Oui |
| `CPADMIN_DIAGNOSTICS_URL=ftp://ocpp:changeme@ftp.cpadmin.local` | URL FTP pour les diagnostics — mêmes identifiants que `USERS` du service FTP ci-dessous | Oui |
| FTP `USERS=ocpp\|changeme` | Identifiants FTP | Oui |
| FTP `ADDRESS=ftp.cpadmin.local` | Adresse externe pour le mode passif FTP | Oui |

**Prérequis :**
- `CPADMIN_OCPP_WSS_ROOT_CA_FILE=certs/isrg-root-x1.pem` est déjà défini dans le compose : l'application embarque le certificat racine Let's Encrypt (`ISRG Root X1`), donc le téléchargement de dépannage du certificat WSS depuis la fiche borne fonctionne dès le départ (voir [Root CA — dépannage du certificat serveur WSS](../README.fr.md#root-ca--dépannage-du-certificat-serveur-wss))

**Adresse réelle des bornes WSS (PROXY protocol, optionnel) :** sans lui, l'application ne voit que l'adresse de Traefik pour les bornes WSS. Définir le transport dans la configuration dynamique (fournisseur `file`) de votre Traefik :

```yaml
tcp:
  serversTransports:
    ocpp-proxy-protocol:
      proxyProtocol:
        version: 2
```

puis décommenter, ensemble, `CPADMIN_OCPP_WSS_PROXY_PROTOCOL=true` et le label `serversTransport=ocpp-proxy-protocol@file` du compose (sans l'en-tête, l'application coupe la connexion WSS).

**Security Profile 3 — authentification par certificat client :** voir la section `docker-compose.tls.yml` ci-dessus, le service `cert-init` fonctionne de manière identique.

---

## Mise à jour de l'image

```bash
docker compose pull && docker compose up -d
```

L'arrêt du conteneur n'interrompt pas les charges en cours : les bornes continuent hors ligne pendant la coupure, se reconnectent, puis renvoient leurs messages mis en file ; les sessions sont réconciliées à la reconnexion (voir [Gestion des transactions](../README.fr.md#gestion-des-transactions)).

---

## Permissions des volumes montés

L'entrypoint s'exécute en root pour copier les fichiers par défaut dans les volumes vides (`config/`, `public/img/`) et corriger leurs permissions. Il bascule ensuite vers un utilisateur non-root dédié (`app`, **UID/GID 10001**) via `su-exec` avant de lancer l'application.

Les services de certificats des fichiers compose (certbot, cert-dumpers, cert-init) attribuent les clés privées TLS à cet UID en mode `600` : elles ne sont jamais lisibles par les autres comptes de l'hôte.

Les permissions des volumes sont donc gérées automatiquement — aucun `chown` manuel n'est nécessaire côté hôte.

---

## Structure du dossier de données

Tous les composes utilisent des **bind mounts** sous un dossier `./data/`, relatif à l'emplacement du fichier compose. Vos données sont ainsi directement accessibles sur le système hôte.

```
./data/
├── config/            # config.json + certificats (certs/, pré-alimenté avec isrg-root-x1.pem)
├── logs/              # fichiers de logs applicatifs
├── ftp/               # fichiers de diagnostics FTP (sous-dossier ocpp/)
├── public-img/        # images statiques personnalisées (optionnel, décommenter dans le compose)
├── locales-custom/    # fichiers de locale personnalisés (optionnel, décommenter dans le compose)
└── letsencrypt/       # fichiers ACME Traefik (docker-compose.tls.yml uniquement)
```

> Le volume nommé Docker `letsencrypt` n'est utilisé que dans `docker-compose.yml` (géré par Docker, non accessible directement sur l'hôte).

---

## Variables d'environnement

Les valeurs de `config.json` peuvent être surchargées par variables d'environnement (le fichier JSON n'est pas modifié).

### Déploiement / URLs

| Variable | Config JSON | Exemple |
|---|---|---|
| `CPADMIN_PUBLIC_URL` | `webui.publicUrl` | `https://cpadmin.example.com` |
| `CPADMIN_HTTP_HOST` | `webui.httpHost` | `0.0.0.0` |
| `CPADMIN_TRUST_PROXY` | `webui.trustProxy` | `true` (requis derrière un reverse proxy) |
| `CPADMIN_OCPP_WS_URL` | `ocpp.ocppWsUrl` | `ws://ws.example.com` |
| `CPADMIN_OCPP_WSS_URL` | `ocpp.wss.ocppWsUrl` | `wss://ws.example.com:9001` |
| `CPADMIN_OCPP_WSS_ROOT_CA_FILE` | `ocpp.wss.rootCaFile` | `certs/isrg-root-x1.pem` — déjà défini dans les compose Let's Encrypt, voir ci-dessous |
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
| `CPADMIN_OCPP_WSS_PROXY_PROTOCOL` | `ocpp.wss.proxyProtocol` | `true` (stacks Traefik en TCP passthrough : adresse réelle des bornes WSS par le PROXY protocol — défini dans `docker-compose.tls.yml`) |

### Comportement OCPP

| Variable | Config JSON | Exemple |
|---|---|---|
| `CPADMIN_OCPP_STRICT_MODE` | `ocpp.strictMode` | `false` (désactiver la validation stricte des messages OCPP par les schémas JSON) |
| `CPADMIN_OCPP_CALL_TIMEOUT` | `ocpp.callTimeoutSeconds` | `45` |
| `CPADMIN_OCPP_WS_RATE_LIMIT` | `ocpp.wsRateLimitPerMinute` | `10` (connexions OCPP par minute et par adresse IP, `0` = sans limite) |
| `CPADMIN_OCPP_AUTO_ADD` | `ocpp.autoAddUnknownChargepoints` | `false` (défaut des fichiers compose : les bornes inconnues sont mises en attente d'approbation, voir `CPADMIN_OCPP_PENDING_UNKNOWN`) |
| `CPADMIN_OCPP_PENDING_UNKNOWN` | `ocpp.pendingUnknownChargepoints` | `true` (mettre les bornes inconnues en attente d'approbation) |
| `CPADMIN_OCPP_V16_ENABLED` | `ocpp.v16.enabled` | `false` (désactiver le support OCPP 1.6) |
| `CPADMIN_OCPP_V16_ENFORCE_SECURITY_PROFILE` | `ocpp.v16.enforceSecurityProfile` | `true` (refuser les connexions OCPP 1.6 sans profil de sécurité OCPP, voir [Enforcement des profils de sécurité OCPP](../README.fr.md#enforcement-des-profils-de-sécurité-ocpp)) |
| `CPADMIN_OCPP_V201_ENABLED` | `ocpp.v201.enabled` | `true` (activer le support OCPP 2.0.1) |
| `CPADMIN_OCPP_V201_ENFORCE_SECURITY_PROFILE` | `ocpp.v201.enforceSecurityProfile` | `true` (idem pour OCPP 2.0.1) |
| `CPADMIN_OCPP_TRUST_PROXY_PROTO` | `ocpp.trustProxyProto` | `true` (stacks Traefik avec terminaison TLS : une borne connectée en WSS via Traefik est affichée en WSS — aucun effet sur l'authentification) |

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

### Rétention des données

| Variable | Config JSON | Exemple |
|---|---|---|
| `CPADMIN_RETENTION_ENABLED` | `retention.enabled` | `true` |
| `CPADMIN_RETENTION_OCPP_MESSAGES_DAYS` | `retention.ocppMessagesDays` | `90` |
| `CPADMIN_RETENTION_REJECTIONS_DAYS` | `retention.rejectionsDays` | `365` |
| `CPADMIN_RETENTION_ERROR_EVENTS_DAYS` | `retention.errorEventsDays` | `365` |
| `CPADMIN_RETENTION_RESERVATIONS_DAYS` | `retention.reservationsDays` | `365` |
| `CPADMIN_RETENTION_NOTIFICATIONS_DAYS` | `retention.notificationsDays` | `365` |
| `CPADMIN_RETENTION_METER_VALUES_DAYS` | `retention.meterValuesDays` | `730` |
| `CPADMIN_RETENTION_SESSIONS_DAYS` | `retention.sessionsDays` | `1825` (sessions anonymisées, jamais supprimées) |

> Durées en jours, `0` = jamais. Une **installation neuve** reçoit un `config.json` copié de `config.sample.json` (par l'entrypoint), où la rétention est active. Une **instance mise à jour** garde son `config.json` sans clé `retention` : l'effacement automatique reste **inactif** jusqu'à son activation — vérifiez ce qui serait effacé dans **Administration système → Nettoyage**, faites une sauvegarde, puis ajoutez `CPADMIN_RETENTION_ENABLED=true` au fichier compose (ou `retention.enabled` dans l'éditeur de configuration). Voir *Cycle de vie des données* dans le README principal.

> Les booléens (`true`/`false`) et les nombres sont convertis automatiquement.
> Les secrets sont toujours traités comme des chaînes de caractères.

---

### Ajouter une locale personnalisée (Docker)

Les locales intégrées (`en`, `fr`) font partie de l'image et sont mises à jour à chaque nouvelle version. Pour ajouter une nouvelle langue ou surcharger des traductions existantes, placez des fichiers `.json` dans le volume `locales-custom` :

```bash
# Copier un fichier de locale dans le conteneur
docker cp mon-de.json ocpp-cp-admin:/app/locales-custom/de.json
docker restart ocpp-cp-admin
```

Les fichiers personnalisés sont **fusionnés par-dessus** les locales intégrées :
- Un fichier avec un code existant (ex. `fr.json`) surcharge uniquement les clés présentes, le reste est conservé.
- Un fichier avec un nouveau code (ex. `de.json`) enregistre la langue comme disponible.
