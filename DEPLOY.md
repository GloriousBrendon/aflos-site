# Deploying aflos.chat

The site is one Cloudflare Worker, `aflos-site`, on the Workers free plan:

- `public/` is served as static assets. `public/_headers` adds the security headers.
- `src/index.js` runs only for `/api/*`, `/download/*` and `/healthz`.
- The quote rate limit is a SQLite-backed Durable Object, `QuoteLimiter`, with one object per visitor IP.
- Quote emails go through Cloudflare Email Service, using the `send_email` binding `EMAIL`. It may only send from `noreply@aflos.chat`.

Settings are in `wrangler.jsonc` (`vars`). Secrets live only in Cloudflare and are never in git.

## Run it locally

```sh
npm install
npx wrangler dev          # http://localhost:8787
```

Local secrets go in `.dev.vars` next to `wrangler.jsonc`. Git ignores this file.

```
QUOTE_TO=you@example.com
```

Locally, the `EMAIL` binding is simulated: wrangler logs each email and writes its text to `.wrangler/tmp/email/`, and nothing is sent. To send real email from `wrangler dev`, set `"remote": true` on the binding.

Without `QUOTE_TO`, `/healthz` says `"mailConfigured": false` and the form answers "The quote form isn't set up yet".

## First deploy

The aflos.chat zone must be **active** on Cloudflare before the custom domains can be added.

1. Log in: `npx wrangler login`. This opens a browser to authorise wrangler on your Cloudflare account.
2. Set the secrets. Wrangler asks for each value, so nothing ends up in your shell history.
   ```sh
   npx wrangler secret put QUOTE_TO        # your verified Email Routing destination address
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

## Mail (aflos.chat)

Quotes are sent by Cloudflare Email Service and received by Email Routing. Both live in the Cloudflare dashboard under **Email Service**.

1. **Email Routing** (receiving): route `quotes@aflos.chat` to your inbox, and verify that inbox as a destination address.
2. **Email Sending**: onboard aflos.chat as a sending domain. Cloudflare adds and locks these records on the `cf-bounce` subdomain:

| Type | Name | Content |
|---|---|---|
| MX ×3 | `cf-bounce` | `route1/2/3.mx.cloudflare.net` |
| TXT (SPF) | `cf-bounce` | `v=spf1 include:_spf.mx.cloudflare.net ~all` |
| TXT (DKIM) | `cf-bounce._domainkey` | the public key Cloudflare generates |

3. **Recipient:** on the Workers Free plan, Email Service only sends to verified destination addresses. `QUOTE_TO` (a secret) must be one of them, such as the inbox from step 1. Those sends are free and don't count towards any daily limit.

On the bare domain:

| What | Type | Name | Content |
|---|---|---|---|
| Email Routing | MX ×3 | `@` | `route1/2/3.mx.cloudflare.net`, managed by Email Routing |
| SPF | TXT | `@` | `v=spf1 include:_spf.mx.cloudflare.net ~all`, managed by Email Routing; leave it alone |
| DMARC | TXT | `_dmarc` | `v=DMARC1; p=none; adkim=r; aspf=r` |

- If there's no DMARC record when you onboard sending, Cloudflare adds `p=reject`. If one already exists, Cloudflare leaves it alone.
- DKIM is signed as aflos.chat (selector `cf-bounce`), so DMARC passes on DKIM. With relaxed alignment, SPF on `cf-bounce.aflos.chat` aligns too.
- Once DKIM has passed for a week, change DMARC to `p=quarantine`.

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
