# Docker Deployment

Six Docker Compose files are available in the `docker/` folder.
Choose the one that matches your infrastructure.

> **Unknown charge points** are put **pending approval** in every compose file (`CPADMIN_OCPP_AUTO_ADD=false`, `CPADMIN_OCPP_PENDING_UNKNOWN=true`): an administrator accepts them in one click (a notification is sent). Do not enable `AUTO_ADD` on an Internet-facing server — any device that connects would be registered.
>
> **Session secret**: replace `CPADMIN_SESSION_SECRET` (32+ random characters). With the example value, a too short or an empty secret, a warning is logged at startup and added to the *Server started* notification.

> **🇫🇷 [Version française](README.fr.md)**

---

## Available Files

| File | Use Case |
|---|---|
| `docker-compose.http.yml` | Simple deployment, HTTP only |
| `docker-compose.https.yml` | Simple deployment, HTTPS/WSS managed by the app |
| `docker-compose.yml` | Full stack with Traefik (HTTPS, TLS termination) + FTP |
| `docker-compose.tls.yml` | Full stack with Traefik, HTTPS + WSS passthrough + cert export |
| `docker-compose.traefik-ext.yml` | External Traefik — HTTPS, TLS termination (no Traefik deployed) |
| `docker-compose.tls-ext.yml` | External Traefik — HTTPS + WSS passthrough (no Traefik deployed) |

---

### `docker-compose.http.yml` — App Only (HTTP + WS)

The simplest setup. The application is exposed directly without a reverse proxy.

- **Port 3000**: web interface (HTTP)
- **Port 9000**: OCPP WebSocket server

```bash
docker compose -f docker/docker-compose.http.yml up -d
```

> Suitable for internal use, development, or when an external reverse proxy is already in place.

**Variables to replace before starting:**

| Variable / Value | Role | Mandatory |
|---|---|---|
| `CPADMIN_PUBLIC_URL=http://localhost:3000` | Public URL of the web interface (used in notification links) | Yes |
| `CPADMIN_OCPP_WS_URL=ws://localhost:9000` | OCPP WebSocket URL given to charge points | Yes |
| `CPADMIN_DIAGNOSTICS_URL=ftp://ocpp:changeme@localhost` | FTP URL where charge points send diagnostics — adapt host and credentials | Yes |
| `CPADMIN_SESSION_SECRET=change-me-in-production` | Session signing secret — use at least 32 random characters | Yes |
| FTP `USERS=ocpp\|changeme` | FTP username and password | Yes |
| FTP `ADDRESS=localhost` | External address used by charge points in FTP passive mode | Yes |

---

### `docker-compose.https.yml` — App Only (HTTPS + WSS)

The application handles TLS itself. Certificates are obtained via **Let's Encrypt** (certbot standalone) and automatically deployed to `./data/config/certs/`.

- **Port 3001**: web interface (HTTPS)
- **Port 9000**: OCPP WebSocket (unencrypted — Security Profile 1 when the charge point sends a password)
- **Port 9001**: OCPP WebSocket Secure (TLS managed by the app, Security Profile 2/3)

**First start — obtain certificates before launching the full stack:**

```bash
docker compose -f docker/docker-compose.https.yml up certbot
# Wait for "[certbot] Certificates deployed." then:
docker compose -f docker/docker-compose.https.yml up -d
```

**Variables to replace before starting:**

| Variable / Value | Role | Mandatory |
|---|---|---|
| `CERTBOT_DOMAIN=cpadmin.example.com` | Domain for Let's Encrypt certificate — must be publicly reachable | Yes |
| `CERTBOT_EMAIL=admin@example.com` | Email for Let's Encrypt expiry alerts | Yes |
| `CPADMIN_PUBLIC_URL=https://cpadmin.example.com` | Public HTTPS URL of the web interface | Yes |
| `CPADMIN_OCPP_WS_URL=ws://cpadmin.example.com:9000` | OCPP WS URL (charge points without TLS) | Yes |
| `CPADMIN_OCPP_WSS_URL=wss://cpadmin.example.com:9001` | OCPP WSS URL (charge points with TLS) | Yes |
| `CPADMIN_DIAGNOSTICS_URL=ftp://ocpp:changeme@cpadmin.example.com` | FTP URL for diagnostics — adapt host and credentials | Yes |
| `CPADMIN_SESSION_SECRET=change-me-in-production` | Session signing secret — use at least 32 random characters | Yes |
| FTP `USERS=ocpp\|changeme` | FTP username and password | Yes |
| FTP `ADDRESS=cpadmin.example.com` | External address for FTP passive mode | Yes |

**Prerequisites:**
- Port 80 must be publicly reachable for the ACME HTTP challenge
- `CPADMIN_WEBUI_HTTPS_ENABLED=true` and `CPADMIN_OCPP_WSS_ENABLED=true` are already set in the compose file — no manual `config.json` changes needed
- `CPADMIN_OCPP_WSS_ROOT_CA_FILE=certs/isrg-root-x1.pem` is also already set: the app ships with the Let's Encrypt root certificate (`ISRG Root X1`), so charge point WSS certificate troubleshooting downloads work out of the box (see [Root CA — WSS server certificate troubleshooting](../README.md#root-ca--wss-server-certificate-troubleshooting))

---

### `docker-compose.yml` — Traefik + FTP (HTTPS, TLS Termination)

Full stack with three services:

| Service | Role |
|---|---|
| **Traefik** | Reverse proxy, HTTPS (Let's Encrypt via TLS challenge) + WSS on port 443 |
| **ocpp-cp-admin** | Application (HTTP + WS internally) |
| **FTP** | FTP server for charge point diagnostics retrieval |

**Traefik Routing:**
- `http://cpadmin.local` → redirect to HTTPS
- `https://cpadmin.local` → web interface (TLS terminated by Traefik)
- `ws://ws.cpadmin.local` (port 80) → OCPP WebSocket (charge points without TLS)
- `wss://ws.cpadmin.local` (port 443) → OCPP WebSocket (TLS terminated by Traefik — Security Profile 2, password; mTLS / Profile 3 is impossible behind a TLS-terminating proxy)

`CPADMIN_OCPP_TRUST_PROXY_PROTO=true` is set: charge points connected over `wss://` through Traefik are shown as connected over WSS (no effect on authentication).

```bash
docker compose -f docker/docker-compose.yml up -d
```

> The app does not handle TLS — Traefik takes care of it via Let's Encrypt.

**Variables to replace before starting:**

| Variable / Value | Role | Mandatory |
|---|---|---|
| `admin@cpadmin.local` (ACME email in `command:`) | Email for Let's Encrypt expiry alerts | Yes |
| `cpadmin.local` (all Traefik labels) | Domain of the web interface | Yes |
| `ws.cpadmin.local` (all Traefik labels) | Domain of the OCPP WebSocket endpoint | Yes |
| `CPADMIN_PUBLIC_URL=https://cpadmin.local` | Public HTTPS URL of the web interface | Yes |
| `CPADMIN_OCPP_WS_URL=ws://ws.cpadmin.local` | OCPP WS URL given to charge points | Yes |
| `CPADMIN_OCPP_WSS_URL=wss://ws.cpadmin.local` | OCPP WSS URL given to charge points | Yes |
| `CPADMIN_DIAGNOSTICS_URL=ftp://ocpp:changeme@ftp.cpadmin.local` | FTP URL for diagnostics — same credentials as the FTP `USERS` below | Yes |
| `CPADMIN_SESSION_SECRET=change-me-with-a-random-secret` | Session signing secret — use at least 32 random characters | Yes |
| FTP `USERS=ocpp\|changeme` | FTP username and password | Yes |
| FTP `ADDRESS=ftp.cpadmin.local` | External address for FTP passive mode | Yes |

---

### `docker-compose.tls.yml` — Traefik + FTP (HTTPS + WSS Passthrough)

Fully secured version. Traefik handles HTTPS for the web interface (Let's Encrypt) and performs **TCP passthrough** for OCPP WSS, allowing the app to manage TLS and client certificate authentication (Security Profile 3).

Traefik generates **two certificates** (RSA2048 + ECDSA P-256) via Let's Encrypt. They are automatically extracted to `./data/config/certs/` by two dedicated `cert-dumper` services.

| Service | Role |
|---|---|
| **Traefik** | HTTPS reverse proxy (Let's Encrypt, RSA + ECDSA) + TCP passthrough WSS |
| **cert-dumper-rsa** | Watches `acme-rsa.json` and copies the RSA certificate of `CERT_DOMAIN` to `./data/config/certs/` |
| **cert-dumper-ecdsa** | Watches `acme-ecdsa.json` and copies the ECDSA certificate of `CERT_DOMAIN` to `./data/config/certs/` |
| **cert-init** | One-shot: generates a local CA + shared client certificate (`client.pem`) in `./data/config/certs/` — skipped on subsequent starts if files already exist |
| **ocpp-cp-admin** | Application (OCPP WSS managed internally) |
| **FTP** | FTP server for diagnostics |

**Routing:**
- `https://cpadmin.local` (port 443) → web interface (TLS terminated by Traefik)
- `http://cpadmin.local` (port 80) → automatic redirect to HTTPS
- `ws://ws.cpadmin.local` (port 80) → OCPP WS (charge points without TLS)
- `wss://ws.cpadmin.local` (port 443) → OCPP WSS (TCP passthrough — TLS managed by the app)

```bash
docker compose -f docker/docker-compose.tls.yml up -d
```

**Variables to replace before starting:**

| Variable / Value | Role | Mandatory |
|---|---|---|
| `admin@cpadmin.local` (ACME email, repeated for RSA and ECDSA resolvers) | Email for Let's Encrypt expiry alerts | Yes |
| `cpadmin.local` (all Traefik labels) | Domain of the web interface | Yes |
| `ws.cpadmin.local` (all Traefik labels) | Domain of the OCPP WebSocket endpoint | Yes |
| `CERT_DOMAIN=cpadmin.local` (both cert-dumpers) | **Main** domain of the certificate — same value as `tls.domains[0].main` in the labels | Yes |
| `CPADMIN_PUBLIC_URL=https://cpadmin.local` | Public HTTPS URL of the web interface | Yes |
| `CPADMIN_OCPP_WS_URL=ws://ws.cpadmin.local` | OCPP WS URL (charge points without TLS) | Yes |
| `CPADMIN_OCPP_WSS_URL=wss://ws.cpadmin.local` | OCPP WSS URL (charge points with TLS, Security Profile 2/3) | Yes |
| `CPADMIN_DIAGNOSTICS_URL=ftp://ocpp:changeme@ftp.cpadmin.local` | FTP URL for diagnostics — same credentials as the FTP `USERS` below | Yes |
| FTP `USERS=ocpp\|changeme` | FTP username and password | Yes |
| FTP `ADDRESS=ftp.cpadmin.local` | External address for FTP passive mode | Yes |

**Prerequisites:**
- `CPADMIN_OCPP_WSS_ENABLED=true` is already set in the compose file — no manual `config.json` changes needed
- **Real WSS charge point address (PROXY protocol)**: in TCP passthrough, the app only sees Traefik's address (connection limit shared by every WSS charge point, duplicate identities not detected). The compose file therefore has Traefik send a PROXY protocol v2 header (`configs.traefik-ocpp`, loaded with `--providers.file.filename`, and the `serversTransport=ocpp-proxy-protocol@file` label) and sets `CPADMIN_OCPP_WSS_PROXY_PROTOCOL=true`. Both go together: without the header, the app closes the WSS connection. The `configs` block with `content` requires Docker Compose 2.23 or later. The app's port 9001 must not be published (only Traefik must reach it).
- The cert-dumpers automatically populate `./data/config/certs/` with `rsa-server.crt`, `rsa-server.key`, `ecdsa-server.crt`, `ecdsa-server.key` — no manual certificate handling required. Private keys are given to the app user (UID/GID 10001) with mode `600`. If the certificate of `CERT_DOMAIN` cannot be found, the cert-dumper logs an explicit error (expected only at the very first start, before Traefik has obtained the certificate) — otherwise the app would keep the 7-day bootstrap certificate created by `cert-init`
- `CPADMIN_OCPP_WSS_ROOT_CA_FILE=certs/isrg-root-x1.pem` is also already set: the app ships with the Let's Encrypt root certificate (`ISRG Root X1`), so charge point WSS certificate troubleshooting downloads work out of the box (see [Root CA — WSS server certificate troubleshooting](../README.md#root-ca--wss-server-certificate-troubleshooting))

**Security Profile 3 — client certificate authentication:**

On first `docker compose up`, `cert-init` automatically generates in `./data/config/certs/`:
- `ca.key` / `ca.crt` — local CA (validity: 10 years)
- `client.key` / `client.crt` / `client.pem` — single shared certificate for all charge points (validity: 1 year)

To activate Security Profile 3, add the following to `config.json` and restart:

```json
"wss": {
  "strictClientCert": true,
  "caFile": "certs/ca.crt"
}
```

Then deploy `./data/config/certs/client.pem` (contains certificate + private key) to each charge point.

> `cert-init` is idempotent: files already present are never overwritten. To renew the client certificate, delete `client.pem` and restart the stack.

> **Generic certificate, no identity binding:** the certificate generated by `cert-init` has a generic `CN` (`ocpp-client`), shared by all charge points — it does **not** satisfy [OCPP security profile enforcement](../README.md#ocpp-security-profile-enforcement) (`ocpp.v16.enforceSecurityProfile` / `ocpp.v201.enforceSecurityProfile`), which requires `CN` to match each charge point's exact identity. If you plan to enable enforcement, use the app's [automatic per-charge-point certificate generation](../README.md#automatic-client-certificate-generation) instead, and point `caFile` at `ocpp.wss.clientCa.certFile` (default `certs/clients/ca.crt`) rather than at `cert-init`'s `ca.crt`.

---

### `docker-compose.traefik-ext.yml` — External Traefik (HTTPS, TLS Termination)

Same routing as `docker-compose.yml` but without deploying a Traefik container. Use this when Traefik is already running on your host.

**Prerequisites:**

1. Create the shared Docker network (once):
   ```bash
   docker network create traefik
   ```
   Adapt the name in the compose file if your network is named differently.
2. In your existing Traefik, enable Docker discovery on that network: `providers.docker.network = traefik`
3. Find your certresolver name and replace `letsencrypt` in the two `certresolver` labels.

   Look at your Traefik static configuration (YAML, TOML, or CLI flags) for the `certificatesResolvers` section:

   ```yaml
   # traefik.yml (static config)
   certificatesResolvers:
     myresolver:        # ← this is the name to use
       acme:
         email: admin@example.com
         storage: /letsencrypt/acme.json
         tlsChallenge: {}
   ```

   Then replace `letsencrypt` in the compose labels:
   ```yaml
   - "traefik.http.routers.ui.tls.certresolver=myresolver"
   - "traefik.http.routers.ocpp-wss.tls.certresolver=myresolver"
   ```

   > If `keyType` is not specified in your Traefik config, the resolver uses **RSA2048** by default.

```bash
docker compose -f docker/docker-compose.traefik-ext.yml up -d
```

**Variables to replace before starting:**

| Variable / Value | Role | Mandatory |
|---|---|---|
| `cpadmin.local` (Traefik labels) | Domain of the web interface | Yes |
| `ws.cpadmin.local` (Traefik labels) | Domain of the OCPP WebSocket endpoint | Yes |
| `letsencrypt` (certresolver labels) | Name of your existing Traefik Let's Encrypt resolver | Yes |
| `CPADMIN_PUBLIC_URL=https://cpadmin.local` | Public HTTPS URL of the web interface | Yes |
| `CPADMIN_OCPP_WS_URL=ws://ws.cpadmin.local` | OCPP WS URL given to charge points | Yes |
| `CPADMIN_OCPP_WSS_URL=wss://ws.cpadmin.local` | OCPP WSS URL given to charge points | Yes |
| `CPADMIN_DIAGNOSTICS_URL=ftp://ocpp:changeme@ftp.cpadmin.local` | FTP URL for diagnostics — same credentials as the FTP `USERS` below | Yes |
| `CPADMIN_SESSION_SECRET=change-me-with-a-random-secret` | Session signing secret — use at least 32 random characters | Yes |
| FTP `USERS=ocpp\|changeme` | FTP username and password | Yes |
| FTP `ADDRESS=ftp.cpadmin.local` | External address for FTP passive mode | Yes |

---

### `docker-compose.tls-ext.yml` — External Traefik (HTTPS + WSS Passthrough)

Same routing as `docker-compose.tls.yml` but without deploying a Traefik container. Traefik performs TCP passthrough for OCPP WSS — the app manages TLS and client certificate authentication (Security Profile 3).

**Prerequisites:**

1. Create the shared Docker network (once):
   ```bash
   docker network create traefik
   ```
2. In your existing Traefik, enable Docker discovery on that network: `providers.docker.network = traefik`
3. Identify your certresolver names and their key type.

   In your Traefik static configuration, look for the `keyType` field under `certificatesResolvers`:

   ```yaml
   # traefik.yml (static config)
   certificatesResolvers:
     letsencrypt-rsa:
       acme:
         keyType: RSA2048    # ← RSA resolver
         email: admin@example.com
         storage: /letsencrypt/acme-rsa.json
         httpChallenge:
           entryPoint: web
     letsencrypt-ecdsa:
       acme:
         keyType: EC256      # ← ECDSA resolver
         email: admin@example.com
         storage: /letsencrypt/acme-ecdsa.json
         httpChallenge:
           entryPoint: web
   ```

   > If `keyType` is absent, Traefik defaults to **RSA2048**.

   **I have two resolvers (RSA + ECDSA):** replace `letsencrypt-rsa` and `letsencrypt-ecdsa` in the labels with your resolver names.

   **I have a single resolver:** use the same name for both `letsencrypt-rsa` and `letsencrypt-ecdsa` labels. The OCPP WSS passthrough will still work — the app manages TLS itself. Only the ECDSA cert generation is skipped, which has no impact if your charge points do not require it.
   ```yaml
   - "traefik.http.routers.ui.tls.certresolver=myresolver"
   - "traefik.http.routers.ui-ecdsa.tls.certresolver=myresolver"  # same resolver
   ```
   In this case the cert-dumper for ECDSA will look for `acme-ecdsa.json` — point both cert-dumper volume mounts to the same file.

4. Adapt the cert-dumper volume mount to point to your Traefik's letsencrypt directory (the one containing `acme-rsa.json` and `acme-ecdsa.json`):
   ```yaml
   # Bind mount example (host path):
   - /opt/traefik/letsencrypt:/traefik:ro
   # Or, if Traefik uses a named Docker volume:
   - letsencrypt:/traefik:ro
   # (add at the bottom: volumes: { letsencrypt: { external: true } })
   ```

```bash
docker compose -f docker/docker-compose.tls-ext.yml up -d
```

**Variables to replace before starting:**

| Variable / Value | Role | Mandatory |
|---|---|---|
| `cpadmin.local` (Traefik labels) | Domain of the web interface | Yes |
| `ws.cpadmin.local` (Traefik labels) | Domain of the OCPP WebSocket endpoint | Yes |
| `letsencrypt-rsa` / `letsencrypt-ecdsa` (certresolver labels) | Names of your existing Traefik RSA/ECDSA resolvers | Yes |
| cert-dumper volume `/opt/traefik/letsencrypt` | Path to your external Traefik's letsencrypt folder | Yes |
| `CERT_DOMAIN=cpadmin.local` (both cert-dumpers) | **Main** domain of the certificate — same value as `tls.domains[0].main` in the labels | Yes |
| `CPADMIN_PUBLIC_URL=https://cpadmin.local` | Public HTTPS URL of the web interface | Yes |
| `CPADMIN_OCPP_WS_URL=ws://ws.cpadmin.local` | OCPP WS URL (charge points without TLS) | Yes |
| `CPADMIN_OCPP_WSS_URL=wss://ws.cpadmin.local` | OCPP WSS URL (charge points with TLS, Security Profile 2/3) | Yes |
| `CPADMIN_DIAGNOSTICS_URL=ftp://ocpp:changeme@ftp.cpadmin.local` | FTP URL for diagnostics — same credentials as the FTP `USERS` below | Yes |
| FTP `USERS=ocpp\|changeme` | FTP username and password | Yes |
| FTP `ADDRESS=ftp.cpadmin.local` | External address for FTP passive mode | Yes |

**Prerequisites:**
- `CPADMIN_OCPP_WSS_ROOT_CA_FILE=certs/isrg-root-x1.pem` is already set in the compose file: the app ships with the Let's Encrypt root certificate (`ISRG Root X1`), so charge point WSS certificate troubleshooting downloads work out of the box (see [Root CA — WSS server certificate troubleshooting](../README.md#root-ca--wss-server-certificate-troubleshooting))

**Real WSS charge point address (PROXY protocol, optional):** without it, the app only sees Traefik's address for WSS charge points. Define the transport in the dynamic configuration (`file` provider) of your Traefik:

```yaml
tcp:
  serversTransports:
    ocpp-proxy-protocol:
      proxyProtocol:
        version: 2
```

then uncomment, together, `CPADMIN_OCPP_WSS_PROXY_PROTOCOL=true` and the `serversTransport=ocpp-proxy-protocol@file` label in the compose file (without the header, the app closes the WSS connection).

**Security Profile 3 — client certificate authentication:** see `docker-compose.tls.yml` section above, the `cert-init` service works identically.

---

## Updating the Image

```bash
docker compose pull && docker compose up -d
```

Stopping the container does not interrupt ongoing charging: charge points keep charging offline during the outage, reconnect, then send their queued messages; sessions are reconciled on reconnection (see [Transaction handling](../README.md#transaction-handling)).

---

## Mounted Volume Permissions

The entrypoint runs as root to seed default files into empty volumes (`config/`, `public/img/`) and fix their ownership. It then drops privileges to a dedicated non-root user (`app`, **UID/GID 10001**) via `su-exec` before starting the application.

The certificate services of the compose files (certbot, cert-dumpers, cert-init) give the TLS private keys to this UID with mode `600`: they are never readable by other accounts of the host.

This means volume permissions are handled automatically — no manual `chown` is required on the host.

---

## Data Directory Structure

All compose files use **bind mounts** under a `./data/` directory, relative to the compose file location. This makes your data directly accessible on the host filesystem.

```
./data/
├── config/            # config.json + certificates (certs/, pre-seeded with isrg-root-x1.pem)
├── logs/              # application log files
├── ftp/               # FTP diagnostics files (ocpp/ subfolder)
├── public-img/        # custom static images (optional, uncomment in compose)
├── locales-custom/    # custom locale files (optional, uncomment in compose)
└── letsencrypt/       # Traefik ACME files (docker-compose.tls.yml only)
```

> The `letsencrypt` named Docker volume is only used in `docker-compose.yml` (managed by Docker, not accessible directly on the host).

---

## Environment Variables

Values from `config.json` can be overridden by environment variables (the JSON file is not modified).

### Deployment / URLs

| Variable | JSON Config | Example |
|---|---|---|
| `CPADMIN_PUBLIC_URL` | `webui.publicUrl` | `https://cpadmin.example.com` |
| `CPADMIN_HTTP_HOST` | `webui.httpHost` | `0.0.0.0` |
| `CPADMIN_TRUST_PROXY` | `webui.trustProxy` | `true` (required behind a reverse proxy) |
| `CPADMIN_OCPP_WS_URL` | `ocpp.ocppWsUrl` | `ws://ws.example.com` |
| `CPADMIN_OCPP_WSS_URL` | `ocpp.wss.ocppWsUrl` | `wss://ws.example.com:9001` |
| `CPADMIN_OCPP_WSS_ROOT_CA_FILE` | `ocpp.wss.rootCaFile` | `certs/isrg-root-x1.pem` — already set in the Let's Encrypt compose files, see below |
| `CPADMIN_DIAGNOSTICS_URL` | `ocpp.diagnosticsLocation` | `ftp://ftp.example.com` |
| `CPADMIN_SESSION_SECRET` | `webui.sessionSecret` | |

### General Configuration

| Variable | JSON Config | Example |
|---|---|---|
| `CPADMIN_LOGLEVEL` | `loglevel` | `debug`, `info`, `error` |
| `LOG_CONSOLE` | *(no JSON equivalent)* | `true` — force console log output (useful for temporary debugging in production) |
| `CPADMIN_LANGUAGE` | `language` | Any locale code from `locales/` folder (e.g. `fr`, `en`) |
| `CPADMIN_CPO_NAME` | `cpoName` | `My CPO` |

### Feature Activation

| Variable | JSON Config | Example |
|---|---|---|
| `CPADMIN_WEBUI_HTTPS_ENABLED` | `webui.https.enabled` | `true` (enable native HTTPS on the web interface) |
| `CPADMIN_OCPP_WSS_ENABLED` | `ocpp.wss.enabled` | `true` (enable native WSS on the OCPP server) |
| `CPADMIN_OCPP_WSS_PROXY_PROTOCOL` | `ocpp.wss.proxyProtocol` | `true` (Traefik TCP-passthrough stacks: real WSS charge point address through the PROXY protocol — set in `docker-compose.tls.yml`) |

### OCPP Behavior

| Variable | JSON Config | Example |
|---|---|---|
| `CPADMIN_OCPP_STRICT_MODE` | `ocpp.strictMode` | `false` (disable strict validation of OCPP messages against the JSON schemas) |
| `CPADMIN_OCPP_CALL_TIMEOUT` | `ocpp.callTimeoutSeconds` | `45` |
| `CPADMIN_OCPP_WS_RATE_LIMIT` | `ocpp.wsRateLimitPerMinute` | `10` (OCPP connections per minute and per IP address, `0` = no limit) |
| `CPADMIN_OCPP_AUTO_ADD` | `ocpp.autoAddUnknownChargepoints` | `false` (default of the compose files: unknown charge points are put pending approval, see `CPADMIN_OCPP_PENDING_UNKNOWN`) |
| `CPADMIN_OCPP_PENDING_UNKNOWN` | `ocpp.pendingUnknownChargepoints` | `true` (queue unknown charge points for approval) |
| `CPADMIN_OCPP_V16_ENABLED` | `ocpp.v16.enabled` | `false` (disable OCPP 1.6 support) |
| `CPADMIN_OCPP_V16_ENFORCE_SECURITY_PROFILE` | `ocpp.v16.enforceSecurityProfile` | `true` (refuse OCPP 1.6 connections without an OCPP security profile, see [OCPP security profile enforcement](../README.md#ocpp-security-profile-enforcement)) |
| `CPADMIN_OCPP_V201_ENABLED` | `ocpp.v201.enabled` | `true` (enable OCPP 2.0.1 support) |
| `CPADMIN_OCPP_V201_ENFORCE_SECURITY_PROFILE` | `ocpp.v201.enforceSecurityProfile` | `true` (same for OCPP 2.0.1) |
| `CPADMIN_OCPP_TRUST_PROXY_PROTO` | `ocpp.trustProxyProto` | `true` (Traefik TLS-termination stacks: a charge point connected over WSS through Traefik is shown as WSS — no effect on authentication) |

### Mail Configuration

| Variable | JSON Config | Example |
|---|---|---|
| `CPADMIN_MAIL_ENABLED` | `notifs.mail.enabled` | `true` |
| `CPADMIN_MAIL_FROM` | `notifs.mail.from` | `CPADMIN <noreply@example.com>` |
| `CPADMIN_MAIL_HOST` | `notifs.mail.transport.host` | |
| `CPADMIN_MAIL_PORT` | `notifs.mail.transport.port` | |
| `CPADMIN_MAIL_USER` | `notifs.mail.transport.auth.user` | |
| `CPADMIN_MAIL_PASS` | `notifs.mail.transport.auth.pass` | |
| `CPADMIN_MAIL_SECURE` | `notifs.mail.transport.secure` | `true` (SSL/TLS from start) |

### WebPush Configuration

| Variable | JSON Config | Example |
|---|---|---|
| `CPADMIN_WEBPUSH_ENABLED` | `notifs.webpush.enabled` | `true` |
| `CPADMIN_VAPID_PUBLIC_KEY` | `notifs.webpush.vapidPublicKey` | |
| `CPADMIN_VAPID_PRIVATE_KEY` | `notifs.webpush.vapidPrivateKey` | |
| `CPADMIN_VAPID_SUBJECT` | `notifs.webpush.vapidSubject` | `mailto:admin@example.com` |

### Pushover Configuration

| Variable | JSON Config | Example |
|---|---|---|
| `CPADMIN_PUSHOVER_ENABLED` | `notifs.pushover.enabled` | `true` |

### Notification Defaults

| Variable | JSON Config | Example |
|---|---|---|
| `CPADMIN_NOTIF_DISABLED_EVENTS` | `notifs.defaultDisabledEvents` | `connector_available,connector_unavailable` |
| `CPADMIN_NOTIF_RECONNECT_GRACE_PERIOD` | `notifs.reconnectGracePeriodSeconds` | `60` (seconds before an offline notification) |
| `CPADMIN_NOTIF_AVAILABILITY_DEBOUNCE` | `notifs.availabilityDebounceSeconds` | `5` (seconds before an available / unavailable notification) |

### Google Auth Configuration

| Variable | JSON Config | Example |
|---|---|---|
| `CPADMIN_GOOGLE_AUTH_ENABLED` | `auth.google.enabled` | `true` |
| `CPADMIN_GOOGLE_CLIENT_ID` | `auth.google.client_id` | |
| `CPADMIN_GOOGLE_CLIENT_SECRET` | `auth.google.client_secret` | |

### Prometheus Metrics

| Variable | JSON Config | Example |
|---|---|---|
| `CPADMIN_METRICS_TOKEN` | `metrics.bearerToken` | `my-secret-token` |

> If not set, `/metrics` is accessible without authentication (suitable for private/Docker networks).

### Data Retention

| Variable | JSON Config | Example |
|---|---|---|
| `CPADMIN_RETENTION_ENABLED` | `retention.enabled` | `true` |
| `CPADMIN_RETENTION_OCPP_MESSAGES_DAYS` | `retention.ocppMessagesDays` | `90` |
| `CPADMIN_RETENTION_REJECTIONS_DAYS` | `retention.rejectionsDays` | `365` |
| `CPADMIN_RETENTION_ERROR_EVENTS_DAYS` | `retention.errorEventsDays` | `365` |
| `CPADMIN_RETENTION_RESERVATIONS_DAYS` | `retention.reservationsDays` | `365` |
| `CPADMIN_RETENTION_NOTIFICATIONS_DAYS` | `retention.notificationsDays` | `365` |
| `CPADMIN_RETENTION_METER_VALUES_DAYS` | `retention.meterValuesDays` | `730` |
| `CPADMIN_RETENTION_SESSIONS_DAYS` | `retention.sessionsDays` | `1825` (sessions anonymized, never deleted) |

> Durations in days, `0` = never. A **new installation** gets `config.json` from `config.sample.json` (created by the entrypoint), where retention is enabled. An **upgraded instance** keeps its `config.json` without the `retention` key: automatic deletion stays **disabled** until you enable it — check what would be deleted in **System Administration → Cleanup**, make a backup, then set `CPADMIN_RETENTION_ENABLED=true` in the compose file (or `retention.enabled` in the configuration editor). See *Data Lifecycle* in the main README.

> Booleans (`true`/`false`) and numbers are automatically converted.
> Secrets are always treated as strings.

---

### Adding a Custom Locale (Docker)

Built-in locales (`en`, `fr`) are embedded in the image and updated with each release. To add a new language or override existing translations, place `.json` files in the `locales-custom` volume:

```bash
# Copy the volume mount point (find the actual path with docker volume inspect)
docker cp my-de.json ocpp-cp-admin:/app/locales-custom/de.json
docker restart ocpp-cp-admin
```

Custom files are **merged on top** of built-in locales:
- A file with an existing locale code (e.g. `fr.json`) overrides specific keys, keeping the rest intact.
- A file with a new code (e.g. `de.json`) registers the language.
