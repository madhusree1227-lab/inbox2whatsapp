# inBox2Whatsapp — Personal WhatsApp Web Service

This standalone Node.js service powers real **personal WhatsApp Web QR-code authentication** via `whatsapp-web.js` and `LocalAuth` persistent session storage. No WhatsApp Business API or Meta Business account is required.

> **Important disclosure:** `whatsapp-web.js` is an unofficial third-party library and is not endorsed by WhatsApp. It may stop working when WhatsApp Web updates or lead to temporary/permanent account restrictions. Use responsibly and disconnect whenever not needed.

## Deployment (Persistent Host Required)

Because WhatsApp Web requires a running headless Chromium session and durable disk storage for `LocalAuth`, deploy this folder on a persistent container host (e.g., Railway, Render, Fly.io, DigitalOcean App Platform, or a VPS with Docker):

```bash
cd whatsapp-service
docker build -t inbox2whatsapp-worker .
docker run -d \
  -p 4000:4000 \
  -v inbox2wa_sessions:/data/wwebjs_auth \
  -e WHATSAPP_SERVICE_SECRET="$(openssl rand -hex 32)" \
  inbox2whatsapp-worker
```

Then configure two secrets on the main **inBox2Whatsapp** server:
- `WHATSAPP_SERVICE_URL` — HTTPS URL of this deployed worker (e.g., `https://wa-worker.yourdomain.com`)
- `WHATSAPP_SERVICE_SECRET` — the exact same shared secret configured on the worker
