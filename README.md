# Aflos website

The site for Aflos: what it is, Personal vs Business, downloads, and a business quote form that emails you.

```
public/        the site (one HTML page, fonts and brand images from design/brand/aflos)
server.js      serves public/, the download links and the quote mailer (Node 20+, only needs nodemailer)
Dockerfile     node:22-alpine image
compose.yml    runs it on 127.0.0.1:8080 for your reverse proxy or Cloudflare Tunnel
.env.example   settings: copy to .env
```

## Run it

```sh
cp .env.example .env     # fill in SMTP and QUOTE_TO
docker compose up -d --build
curl localhost:8080/healthz   # "mail": true once the SMTP login check passed; "mailConfigured": true when SMTP settings exist
```

Without Docker: `npm install && node --env-file=.env server.js`.

Point your reverse proxy (or a Cloudflare Tunnel) at `127.0.0.1:8080`. The server reads the visitor's IP from `CF-Connecting-IP` or `X-Forwarded-For` for rate limiting. Set `TRUST_PROXY=false` if nothing sits in front of it.

## Downloads

Visitors download straight from the site. There's no GitHub page in between:

| Link | Goes to |
|---|---|
| `/download/windows` | the newest `Aflos-Setup-*.exe` |
| `/download/linux` | the newest `aflos-*-linux-x86_64.tar.gz` |
| `/download/sums` | that release's `SHA256SUMS` |
| `/api/release` | version, date and file sizes, used by the page |

The server asks GitHub for the newest release every 10 minutes, so a new tag shows up on the site by itself, with no redeploy. Pre-releases count, because every Aflos beta is published as one; set `INCLUDE_PRERELEASES=false` once you ship stable releases. The files are still hosted on GitHub, so you pay no bandwidth for them. If GitHub can't be reached, the links fall back to the releases page.

The page also detects the visitor's OS, so the main button says "Download for Windows" or "Download for Linux". On Linux, the Linux row is listed first.

## Quote form

`POST /api/quote` emails the request to `QUOTE_TO`, with Reply-To set to the customer, so you just hit reply. With `SEND_CONFIRMATION=true` the customer also gets a "we got your request" email.

Spam protection, with no captcha and nothing third-party:
- a hidden honeypot field
- forms sent less than 3 seconds after the page loaded are dropped (the bot is told it worked)
- 5 requests per IP per hour
- 20 KB body limit, allow-listed dropdown and checkbox values, newlines stripped from header fields

Any SMTP account works. For mail from your own domain, use your domain's mailbox or a transactional service (Brevo, Zoho, Mailgun or Amazon SES), and add SPF and DKIM for `MAIL_FROM`'s domain so quotes don't land in spam.

## Things to change

- The reply time promised after sending ("usually within two working days") is in `public/index.html` and `server.js`.
- "Pilots planned for early 2027" in the Business section.
- `og:image` is relative. Make it an absolute URL once you have a domain, so link previews show it.

## Privacy

The page loads nothing from third parties. Fonts and images are self-hosted, and there's no analytics. The only outside request is the page asking `api.github.com` for the release, and only when `/api/release` isn't there. The CSP in `server.js` enforces this.

Fonts: Michroma and IBM Plex Sans, SIL Open Font License (`public/fonts/OFL-*.txt`).
