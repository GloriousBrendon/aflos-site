// Aflos website server: static files, release downloads and the business quote mailer.
// Node 20+. One dependency: nodemailer.
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, normalize, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import nodemailer from 'nodemailer';

const env = process.env;
const PORT = Number(env.PORT || 8080);
const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), 'public');
const REPO = env.GITHUB_REPO || 'GloriousBrendon/Aflos';
const TRUST_PROXY = env.TRUST_PROXY !== 'false';

// ---------- mail ----------
const required = ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'MAIL_FROM', 'QUOTE_TO'];
const missing = required.filter(k => !env[k]);
if (missing.length) console.warn(`[mail] not configured, quote form will fail. Missing: ${missing.join(', ')}`);

const transport = missing.length ? null : nodemailer.createTransport({
  host: env.SMTP_HOST,
  port: Number(env.SMTP_PORT || 587),
  secure: env.SMTP_SECURE === 'true' || Number(env.SMTP_PORT) === 465,
  auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
});
let mailReady = false; // set by the login check below; reported as "mail" on /healthz
if (transport) transport.verify().then(
  () => { mailReady = true; console.log('[mail] SMTP ready'); },
  e => { mailReady = false; console.error('[mail] SMTP check failed:', e.message); });

// ---------- helpers ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8', '.json': 'application/json', '.xml': 'application/xml', '.webmanifest': 'application/manifest+json',
};
const SECURITY = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' https://api.github.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};
const send = (res, code, body, headers = {}) => {
  res.writeHead(code, { ...SECURITY, ...headers });
  res.end(body);
};
const json = (res, code, obj) => send(res, code, JSON.stringify(obj), { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
const clientIp = req => (TRUST_PROXY && (req.headers['cf-connecting-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0].trim())) || req.socket.remoteAddress;
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max);
const oneLine = (v, max) => clean(v, max).replace(/[\r\n]+/g, ' ');
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function readBody(req, limit = 20_000) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > limit) throw Object.assign(new Error('too large'), { code: 413 }); chunks.push(c); }
  return Buffer.concat(chunks).toString('utf8');
}

// ---------- latest release (cached) ----------
let cache = { at: 0, data: null };
async function latestRelease() {
  if (cache.data && Date.now() - cache.at < 10 * 60_000) return cache.data;
  const headers = { 'User-Agent': 'aflos-site', Accept: 'application/vnd.github+json' };
  if (env.GITHUB_TOKEN) headers.Authorization = `Bearer ${env.GITHUB_TOKEN}`;
  const r = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=10`, { headers });
  if (!r.ok) throw new Error(`GitHub ${r.status}`);
  const list = (await r.json()).filter(x => !x.draft && (env.INCLUDE_PRERELEASES !== 'false' || !x.prerelease));
  const rel = list.find(x => x.assets?.some(a => /^Aflos-Setup-.*\.exe$/.test(a.name)));
  if (!rel) throw new Error('no release with assets');
  const find = re => { const a = rel.assets.find(a => re.test(a.name)); return a && { name: a.name, size: a.size, url: a.browser_download_url }; };
  const data = {
    tag: rel.tag_name, date: rel.published_at, pre: rel.prerelease, page: rel.html_url,
    windows: find(/^Aflos-Setup-.*\.exe$/), linux: find(/^aflos-.*-linux-x86_64\.tar\.gz$/), sums: find(/^SHA256SUMS$/),
  };
  cache = { at: Date.now(), data };
  return data;
}

// ---------- rate limit: 5 quote requests per IP per hour ----------
const hits = new Map();
function limited(ip) {
  const now = Date.now(), win = 60 * 60_000;
  const list = (hits.get(ip) || []).filter(t => now - t < win);
  if (list.length >= 5) { hits.set(ip, list); return true; }
  list.push(now); hits.set(ip, list); return false;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (v.every(t => now - t > 3_600_000)) hits.delete(k); }, 600_000).unref();

// ---------- quote ----------
const SIZES = ['Under 5', '5 to 15', '16 to 50', '51 to 200', 'Over 200'];
const SITES = ['1', '2 to 5', 'More than 5', "We're fully remote"];
const NEEDS = ['LAN mode for outages', 'Hosted seed and relay', 'Self-hosted seed and relay', 'On-site archive box', 'Commercial licence', 'Pilot programme'];

async function handleQuote(req, res) {
  if (!String(req.headers['content-type'] || '').includes('application/json')) return json(res, 415, { ok: false, error: 'Send the form as JSON.' });
  const ip = clientIp(req);
  let body;
  try { body = JSON.parse(await readBody(req)); } catch (e) { return json(res, e.code || 400, { ok: false, error: 'The form data could not be read.' }); }

  // Bots: a filled honeypot or a form sent within 3 seconds of loading. Pretend it worked.
  if (clean(body.website, 200) || Number(body.t) < 3000) { console.log(`[quote] dropped likely bot from ${ip}`); return json(res, 200, { ok: true }); }
  if (limited(ip)) return json(res, 429, { ok: false, error: 'Too many requests from your network.' });

  const q = {
    name: oneLine(body.name, 120),
    company: oneLine(body.company, 160),
    email: oneLine(body.email, 200),
    phone: oneLine(body.phone, 40),
    size: SIZES.includes(body.size) ? body.size : '',
    sites: SITES.includes(body.sites) ? body.sites : '',
    needs: Array.isArray(body.needs) ? body.needs.filter(n => NEEDS.includes(n)) : [],
    message: clean(body.message, 4000),
  };
  if (!q.name || !q.company || !q.size) return json(res, 400, { ok: false, error: 'Fill in your name, company and team size.' });
  if (!/^[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+$/.test(q.email)) return json(res, 400, { ok: false, error: 'Enter a valid email address.' });
  if (!transport) return json(res, 503, { ok: false, error: 'The quote form isn’t set up yet.' });

  const rows = [
    ['Name', q.name], ['Company', q.company], ['Email', q.email], ['Phone', q.phone || '—'],
    ['Team size', q.size], ['Offices or sites', q.sites || '—'], ['Interested in', q.needs.join(', ') || '—'],
  ];
  const text = rows.map(([k, v]) => `${k}: ${v}`).join('\n') + `\n\nMessage:\n${q.message || '—'}\n\n-- \nSent from the Aflos website (${ip}) at ${new Date().toISOString()}`;
  const html = `<table cellpadding="6" style="font:14px sans-serif;border-collapse:collapse">${rows.map(([k, v]) => `<tr><td style="color:#666">${esc(k)}</td><td><b>${esc(v)}</b></td></tr>`).join('')}</table>`
    + `<p style="font:14px sans-serif;white-space:pre-wrap">${esc(q.message || '—')}</p>`;

  try {
    await transport.sendMail({
      from: env.MAIL_FROM,
      to: env.QUOTE_TO,
      replyTo: { name: q.name, address: q.email },
      subject: `Aflos Business quote: ${q.company} (${q.size})`,
      text, html,
    });
    if (env.SEND_CONFIRMATION === 'true') {
      await transport.sendMail({
        from: env.MAIL_FROM,
        to: { name: q.name, address: q.email },
        replyTo: env.QUOTE_TO,
        subject: 'We got your Aflos Business quote request',
        text: `Hi ${q.name.split(' ')[0]},\n\nThanks for asking about Aflos Business for ${q.company}. We'll reply with a quote, usually within two working days.\n\nWhat you sent:\n\n${rows.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\n${q.message ? 'Message:\n' + q.message + '\n\n' : ''}Aflos`,
      }).catch(e => console.error('[quote] confirmation failed:', e.message));
    }
    console.log(`[quote] sent for ${q.company} (${q.size}) from ${ip}`);
    return json(res, 200, { ok: true });
  } catch (e) {
    console.error('[quote] send failed:', e.message);
    return json(res, 502, { ok: false, error: 'The mail server didn’t accept the request.' });
  }
}

// ---------- static ----------
async function serveStatic(req, res, path) {
  if (path.endsWith('/')) path += 'index.html';
  try {
    const file = normalize(join(ROOT, decodeURIComponent(path)));
    if (!file.startsWith(ROOT)) return send(res, 403, 'Forbidden');
    const s = await stat(file);
    if (!s.isFile()) throw new Error();
    const ext = extname(file);
    const cacheCtl = ext === '.html' ? 'no-cache' : /\.(woff2|png|ico|svg)$/.test(ext) ? 'public, max-age=604800' : 'public, max-age=3600';
    const body = req.method === 'HEAD' ? null : await readFile(file);
    return send(res, 200, body, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': cacheCtl, 'Content-Length': s.size });
  } catch (e) {
    if (e instanceof URIError) return send(res, 400, 'Bad request', { 'Content-Type': 'text/plain; charset=utf-8' });
    return send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' });
  }
}

// ---------- router ----------
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (p === '/healthz') return json(res, 200, { ok: true, mail: mailReady, mailConfigured: !!transport });
    if (p === '/api/quote') return req.method === 'POST' ? await handleQuote(req, res) : json(res, 405, { ok: false });
    if (p === '/api/release') {
      try { return send(res, 200, JSON.stringify(await latestRelease()), { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300' }); }
      catch (e) { console.error('[release]', e.message); return json(res, 502, { ok: false }); }
    }
    const dl = p.match(/^\/download\/(windows|linux|sums)$/);
    if (dl) {
      try { const a = (await latestRelease())[dl[1]]; if (a) return send(res, 302, '', { Location: a.url, 'Cache-Control': 'no-store' }); } catch (e) { console.error('[download]', e.message); }
      return send(res, 302, '', { Location: `https://github.com/${REPO}/releases` });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
    return await serveStatic(req, res, p);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 500, 'Server error');
  }
}).listen(PORT, () => console.log(`Aflos site on :${PORT}`));
