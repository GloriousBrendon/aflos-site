# Deploying aflos.chat

The site is one Cloudflare Worker, `aflos-site`, on the Workers free plan:

- `public/` is served as static assets. `public/_headers` adds the security headers.
- `src/index.js` runs only for `/api/*`, `/download/*` and `/healthz`.
- The quote rate limit is a SQLite-backed Durable Object, `QuoteLimiter`, with one object per visitor IP.
- Mail goes through Brevo's transactional email API.

Settings are in `wrangler.jsonc` (`vars`). Secrets live only in Cloudflare and are never in git.

## Run it locally

```sh
npm install
npx wrangler dev          # http://localhost:8787
```

Local secrets go in `.dev.vars` next to `wrangler.jsonc`. Git ignores this file.

```
BREVO_API_KEY=...
# BREVO_API_URL=http://127.0.0.1:2526/v3/smtp/email   # point the quote form at a mock instead of Brevo
```

Without `BREVO_API_KEY`, `/healthz` says `"mailConfigured": false` and the form answers "The quote form isn't set up yet".

## First deploy

The aflos.chat zone must be **active** on Cloudflare before the custom domains can be added.

1. Log in: `npx wrangler login`. This opens a browser to authorise wrangler on your Cloudflare account.
2. Set the secrets. Wrangler asks for each value, so nothing ends up in your shell history.
   ```sh
   npx wrangler secret put BREVO_API_KEY
   npx wrangler secret put GITHUB_TOKEN    # optional, read-only public repo access
   ```
   If the Worker doesn't exist yet, `secret put` offers to create it. Answer yes.
3. Deploy: `npx wrangler deploy`. This uploads the Worker and `public/`, and creates the Durable Object class. It also attaches the custom domains `aflos.chat` and `www.aflos.chat` from `routes`, which creates their DNS records and certificates. The deploy fails if either name already has a CNAME record, so delete any old A, AAAA or CNAME records for `@` and `www` first.
4. Redirect www to the bare domain with a rule in the Cloudflare dashboard. Single Redirects run before the Worker, so www requests never reach it. On the free plan this uses one of the 10 Single Redirect rules.
   - Go to aflos.chat → **Rules** → **Create rule** → **Redirect Rule**, and pick the template **Redirect from WWW to root**. Or set it up by hand:
     - **Request URL** (wildcard pattern): `http*://www.aflos.chat/*`
     - **Target URL**: `https://aflos.chat/${2}`
     - **Status code**: `301`
     - **Preserve query string**: on
   - Under **SSL/TLS** → **Edge Certificates**, turn on **Always Use HTTPS**.
5. Check it:
   ```sh
   curl -s https://aflos.chat/healthz                        # {"ok":true,"mailConfigured":true}
   curl -sI https://www.aflos.chat/download/windows          # 301 to https://aflos.chat/download/windows
   curl -sI https://aflos.chat/download/windows              # 302 to the newest Aflos-Setup-*.exe
   ```

`workers_dev` is `false`, so there's no `*.workers.dev` copy of the site. The Cache API only works on custom domains anyway.

## Mail DNS (aflos.chat)

| What | Type | Name | Content | Proxy |
|---|---|---|---|---|
| Email Routing | MX ×3, added by Cloudflare | `@` | `route1/2/3.mx.cloudflare.net` | n/a |
| SPF (exactly one record) | TXT | `@` | `v=spf1 include:_spf.mx.cloudflare.net include:spf.brevo.com ~all` | n/a |
| Brevo verification | TXT | `@` | `brevo-code:…`, copied from Brevo | n/a |
| Brevo DKIM | CNAME or TXT, as Brevo shows them | e.g. `brevo1._domainkey`, `brevo2._domainkey` | copied from Brevo | **DNS only** |
| DMARC | TXT | `_dmarc` | `v=DMARC1; p=none; adkim=r; aspf=r` | n/a |

- In **Email Routing**, route `quotes@aflos.chat` to your own inbox and verify that inbox.
- When you turn Email Routing on, Cloudflare adds its own SPF record. Edit that record into the combined one above; don't add a second.
- In Brevo, add and authenticate aflos.chat under Senders & Domains, then add `noreply@aflos.chat` as a sender.
- Both emails are sent as plain text with `contactPixelTrackingConsent: false`, so there's nowhere for an open pixel. If Brevo has open or click tracking switched on for transactional email, turn it off as well.
- Once DKIM passes in a received email's headers, change DMARC to `p=quarantine`.

## Update

```sh
git pull
npm install
npx wrangler deploy
```

Changes to `main` go through a pull request. To go back to the previous version: `npx wrangler rollback`.

## Logs

```sh
npx wrangler tail                   # live logs: [quote] sent / dropped / send failed, [release], [download]
npx wrangler tail --status error    # only failed requests
```

Static file requests don't run the Worker, so they don't show up here.
