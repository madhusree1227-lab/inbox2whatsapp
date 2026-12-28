# inBox2Whatsapp — Personal WhatsApp Web service

A standalone service around [whatsapp-web.js](https://wwebjs.dev) with `LocalAuth`.
Each app user links their own WhatsApp account by QR code. It does not use the
WhatsApp Business API.

whatsapp-web.js is unofficial. WhatsApp can restrict accounts that automate
messages, and a WhatsApp Web update can break the library until it is upgraded.

## Environment variables

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `WHATSAPP_SERVICE_SECRET` | yes | none | Shared Bearer secret, at least 32 characters (`openssl rand -hex 32`). |
| `PORT` | set by Railway | `8080` | HTTP port. Listens on `0.0.0.0`. |
| `SESSION_DIR` | on Railway | `<volume>/sessions`, else `./.sessions` | Session storage on a persistent volume. |
| `MAX_SESSIONS` | no | `1` in Docker (`5` if unset locally) | Accounts running at once. Each Chromium uses ~450–900 MB RSS; use `1` on ~1 GB containers (with disk hibernation) or allocate 2+ GB RAM for multiple concurrent browsers. |
| `MAX_CONCURRENT_LAUNCHES` | no | `1` | Limits simultaneous Chromium startups so cold boots do not spike RAM. |
| `PUPPETEER_EXECUTABLE_PATH` | no | set in the Dockerfile | Chromium binary. |
| `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` | recommended | `0` on Railway | Set to `15` so browsers can close cleanly. |

The main inBox2Whatsapp server needs `WHATSAPP_SERVICE_URL` (this service's HTTPS
URL) and the same `WHATSAPP_SERVICE_SECRET`.

## API

`GET /health` is public. Everything else needs `Authorization: Bearer <secret>`.
Only your backend may hold the secret: it is trusted to name any `userId`.

| Endpoint | Input | Result |
|---|---|---|
| `POST /internal/whatsapp/connect` | `userId` | Starts the user's session. |
| `GET /internal/whatsapp/status` | `userId` query | `status`, `qrCodeDataUrl`, account details. |
| `POST /internal/whatsapp/send` | `userId`, `message`, `recipientPhone` (empty means yourself) | `confirmed`, `messageId`. |
| `POST /internal/whatsapp/disconnect` | `userId`, `logout` | `logout: true` unlinks the device; otherwise the link is kept. |
| `POST /internal/admin/whatsapp/diagnostics` | `X-Admin-Request: true` | DNS, HTTPS, optional isolated Chromium navigation probe, capacity, and sanitized session timings. |

`status` is `connecting`, `qr_ready`, `connected`, `disconnected` or `error`.
`confirmed: true` means WhatsApp accepted the message, not that it was read or delivered.

## Deploy on Railway

1. Set the service root directory to `whatsapp-service`.
2. Attach a volume at `/data` and set `SESSION_DIR=/data/sessions`.
3. Set `WHATSAPP_SERVICE_SECRET` and `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=15`.
4. Set the healthcheck path to `/health`.
5. Keep one replica and leave serverless sleep off.

The session files give full access to the linked accounts. Restrict access to the volume.
