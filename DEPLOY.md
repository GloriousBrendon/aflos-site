# Deploying aflos.chat

The site is one Cloudflare Worker, `aflos-site`, on the Workers free plan:

- `public/` is served as static assets. `public/_headers` adds the security headers.
- `src/index.js` runs only for `/api/*`, `/download/*` and `/healthz`.
- The quote rate limit is a SQLite-backed Durable Object, `QuoteLimiter`, with one object per visitor IP.
- Quote emails go over SMTP to Zoho Mail (`smtppro.zoho.com:465`, implicit TLS) through a Workers TCP socket, using `worker-mailer`.

Settings are in `wrangler.jsonc` (`vars`). Secrets live only in Cloudflare and are never in git.

## Run it locally

```sh
npm install
npx wrangler dev          # http://localhost:8787
```

Local secrets go in `.dev.vars` next to `wrangler.jsonc`. Git ignores this file.

```
SMTP_USER=strange@aflos.chat
SMTP_PASS=...
QUOTE_TO=quotes@aflos.chat
```

To test without sending real mail, run a local fake SMTP server on 127.0.0.1:2525 (plain TCP, accepts any login) and add these lines. `SMTP_SECURE=false` turns off TLS and exists only for this case:

```
SMTP_HOST=127.0.0.1
SMTP_PORT=2525
SMTP_SECURE=false
```


Without the SMTP secrets or `QUOTE_TO`, `/healthz` says `"mailConfigured": false` and the form answers "The quote form isn't set up yet".

## First deploy

The aflos.chat zone must be **active** on Cloudflare before the custom domains can be added.

1. Log in: `npx wrangler login`. This opens a browser to authorise wrangler on your Cloudflare account.
2. Set the secrets. Wrangler asks for each value, so nothing ends up in your shell history.
   ```sh
   npx wrangler secret put SMTP_USER       # strange@aflos.chat
   npx wrangler secret put SMTP_PASS       # a Zoho app password
   npx wrangler secret put QUOTE_TO        # quotes@aflos.chat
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

Mail for aflos.chat is hosted by Zoho Mail. The mailbox `strange@aflos.chat` has the aliases `quotes@` and `noreply@`. The Worker logs in to Zoho's SMTP server as `SMTP_USER` with an app password, and sends from the `noreply@` alias.

DNS (Zoho's US data centre, which `smtppro.zoho.com` belongs to):

| What | Type | Name | Content |
|---|---|---|---|
| MX | MX 10 | `@` | `mx.zoho.com` |
| MX | MX 20 | `@` | `mx2.zoho.com` |
| MX | MX 50 | `@` | `mx3.zoho.com` |
| SPF (the only `v=spf1` record) | TXT | `@` | `v=spf1 include:zohomail.com ~all` |
| Zoho verification | TXT | `@` | `zoho-verification=…`, from Zoho |
| DKIM | TXT | `<selector>._domainkey` | the key Zoho generates under Mail Admin → Domains → aflos.chat → DKIM |
| DMARC | TXT | `_dmarc` | `v=DMARC1; p=none; adkim=r; aspf=r` |

- Once DKIM is verified in Zoho, outgoing mail is signed as aflos.chat, so DMARC passes on DKIM. SPF also aligns, because the envelope sender is `noreply@aflos.chat`.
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
