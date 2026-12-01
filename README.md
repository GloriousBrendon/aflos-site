# Aflos website

The site for Aflos: what it is, Personal vs Business, downloads, and a business quote form that emails you. It runs on Cloudflare Workers (free plan) at https://aflos.chat.

```
public/          the site (one HTML page, fonts and brand images from design/brand/aflos), served as static assets
public/_headers  security headers and cache times for the static files
src/index.js     the Worker: /api/release, /download/*, /api/quote and /healthz
wrangler.jsonc   Worker config: assets, custom domains, Durable Object, settings
DEPLOY.md        how to run it locally, deploy, and read the logs
```

## Run it

```sh
npm install
npx wrangler dev                              # http://localhost:8787
curl localhost:8787/healthz                   # {"ok":true,"mailConfigured":true} once QUOTE_TO is set
npm test                                      # unit tests for the form helpers (src/form.js)
```

For the quote form locally, put `QUOTE_TO=...` in a `.dev.vars` file (git ignores it). `wrangler dev` simulates the email binding: it logs each email and writes the text to `.wrangler/tmp/email/` instead of sending it. Deploying and secrets are in [DEPLOY.md](DEPLOY.md).

Only `/api/*`, `/download/*` and `/healthz` run Worker code. Everything else is a static file, which costs no Worker requests.

## Settings

In `wrangler.jsonc` under `vars`:

| Name | Value |
|---|---|
| `MAIL_FROM` | who they're from (`Aflos <noreply@aflos.chat>`) |
| `GITHUB_REPO` | `GloriousBrendon/Aflos` |
| `INCLUDE_PRERELEASES` | `true` while Aflos betas are published as pre-releases |

Secrets, set with `npx wrangler secret put <NAME>`:

- `QUOTE_TO`: where quote requests go. On the Workers Free plan this must be a verified Email Routing destination address. It's a secret rather than a var because this repo is public and the address is a personal inbox.
- `GITHUB_TOKEN` (optional): read-only access to public repositories.

The `EMAIL` binding (`send_email` in `wrangler.jsonc`) sends through Cloudflare Email Service and may only send from `noreply@aflos.chat`.

## Downloads

Visitors download straight from the site. There's no GitHub page in between:

| Link | Goes to |
|---|---|
| `/download/windows` | the newest `Aflos-Setup-*.exe` |
| `/download/linux` | the newest `aflos-*-linux-x86_64.tar.gz` |
| `/download/sums` | that release's `SHA256SUMS` |
| `/api/release` | version, date and file sizes, used by the page |

The Worker asks GitHub for the newest release and keeps the answer for 10 minutes in each Cloudflare location's cache, so a new tag shows up on the site by itself, with no redeploy. Pre-releases count, because every Aflos beta is published as one; set `INCLUDE_PRERELEASES` to `false` once you ship stable releases. The files are still hosted on GitHub, so you pay no bandwidth for them. If GitHub can't be reached, the links fall back to the releases page.

GitHub allows 60 unauthenticated requests an hour per IP address, and Workers share outgoing addresses with other Workers. If `/api/release` starts failing, add a `GITHUB_TOKEN` (a fine-grained token with read-only access to public repositories is enough).

The page also detects the visitor's OS, so the main button says "Download for Windows" or "Download for Linux". On Linux, the Linux row is listed first.

## Quote form

`POST /api/quote` emails the request to `QUOTE_TO` through Cloudflare Email Service (the `EMAIL` binding), from `Aflos <noreply@aflos.chat>` with Reply-To set to the customer, so you just hit reply. The customer gets no email; the page tells them the request was sent.

The email is plain text. The visitor's IP isn't in it. Template syntax (`{{ }}`, `{% %}`) in anything the visitor typed is broken up with a space first.

Spam protection, with no captcha and nothing third-party:
- a hidden honeypot field
- forms sent less than 3 seconds after the page loaded, or without a valid load time, are dropped (the bot is told it worked)
- 5 requests per IP per hour, counted in one Durable Object per IP, so the limit holds across all Cloudflare locations
- 20 KB body limit, allow-listed dropdown and checkbox values, newlines stripped from header fields

aflos.chat has to be onboarded as an Email Service sending domain. DEPLOY.md has the steps and records.

## Things to change

- The reply time promised after sending ("usually within two working days") is in `public/index.html` and `src/index.js`.
- "Pilots planned for early 2027" in the Business section.

## Privacy

The page loads nothing from third parties. Fonts and images are self-hosted, and there's no analytics. The only outside request is the page asking `api.github.com` for the release, and only when `/api/release` isn't there. The CSP in `public/_headers` and `src/index.js` enforces this.

Fonts: Michroma and IBM Plex Sans, SIL Open Font License (`public/fonts/OFL-*.txt`).
