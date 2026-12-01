// Aflos website Worker: release downloads and the business quote mailer.
// Static files in public/ are served by Workers static assets; this code only
// runs for /api/*, /download/* and /healthz (see run_worker_first in wrangler.jsonc).
import { DurableObject } from 'cloudflare:workers';

const HOUR = 60 * 60_000;

// Same headers as public/_headers, which covers static files. Keep them in sync.
const SECURITY = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' https://api.github.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};

// ---------- helpers ----------
const send = (code, body, headers = {}) => new Response(body, { status: code, headers: { ...SECURITY, ...headers } });
const json = (code, obj) => send(code, JSON.stringify(obj), { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
const withSecurity = res => { const r = new Response(res.body, res); for (const [k, v] of Object.entries(SECURITY)) r.headers.set(k, v); return r; };
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max);
const oneLine = (v, max) => clean(v, max).replace(/[\r\n]+/g, ' ');
// Also escapes { and } so text from the form can't be read as Brevo template syntax.
const esc = s => String(s).replace(/[&<>"'{}]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '{': '&#123;', '}': '&#125;' }[c]));

async function readBody(request, limit = 20_000) {
  if (!request.body) return '';
  let size = 0; const chunks = [];
  for await (const c of request.body) { size += c.length; if (size > limit) throw Object.assign(new Error('too large'), { code: 413 }); chunks.push(c); }
  const all = new Uint8Array(size); let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.length; }
  return new TextDecoder().decode(all);
}

// ---------- latest release (cached 10 min per Cloudflare location) ----------
async function latestRelease(env, ctx, origin) {
  const cache = caches.default;
  const key = new Request(`${origin}/__cache/release`);
  const hit = await cache.match(key);
  if (hit) return hit.json();

  const repo = env.GITHUB_REPO || 'GloriousBrendon/Aflos';
  const headers = { 'User-Agent': 'aflos-site', Accept: 'application/vnd.github+json' };
  if (env.GITHUB_TOKEN) headers.Authorization = `Bearer ${env.GITHUB_TOKEN}`;
  const r = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=10`, { headers });
  if (!r.ok) throw new Error(`GitHub ${r.status}`);
  const list = (await r.json()).filter(x => !x.draft && (env.INCLUDE_PRERELEASES !== 'false' || !x.prerelease));
  const rel = list.find(x => x.assets?.some(a => /^Aflos-Setup-.*\.exe$/.test(a.name)));
  if (!rel) throw new Error('no release with assets');
  const find = re => { const a = rel.assets.find(a => re.test(a.name)); return a && { name: a.name, size: a.size, url: a.browser_download_url }; };
  const data = {
    tag: rel.tag_name, date: rel.published_at, pre: rel.prerelease, page: rel.html_url,
    windows: find(/^Aflos-Setup-.*\.exe$/), linux: find(/^aflos-.*-linux-x86_64\.tar\.gz$/), sums: find(/^SHA256SUMS$/),
  };
  ctx.waitUntil(cache.put(key, new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=600' } })));
  return data;
}

// ---------- rate limit: 5 quote requests per IP per hour ----------
// One Durable Object per IP, so the count is exact across all Cloudflare locations.
export class QuoteLimiter extends DurableObject {
  async hit() {
    const now = Date.now();
    const list = (this.ctx.storage.kv.get('hits') || []).filter(t => now - t < HOUR);
    const limited = list.length >= 5;
    if (!limited) list.push(now);
    this.ctx.storage.kv.put('hits', list);
    await this.ctx.storage.setAlarm(now + HOUR); // forget this IP an hour after its last request
    return limited;
  }
  async alarm() { await this.ctx.storage.deleteAll(); }
}

// ---------- mail (Brevo transactional email API) ----------
const address = s => { const m = /^\s*"?(.*?)"?\s*<([^>]+)>\s*$/.exec(s || ''); return m ? { name: m[1], email: m[2] } : { email: String(s).trim() }; };
const textToHtml = t => `<p style="font:14px sans-serif;white-space:pre-wrap">${esc(t)}</p>`;

async function sendMail(env, msg) {
  // BREVO_API_URL is only for local tests against a mock; production uses Brevo.
  const r = await fetch(env.BREVO_API_URL || 'https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': env.BREVO_API_KEY, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ sender: address(env.MAIL_FROM), ...msg }),
  });
  if (!r.ok) throw new Error(`Brevo ${r.status}: ${(await r.text()).slice(0, 300)}`);
}

// ---------- quote ----------
const SIZES = ['Under 5', '5 to 15', '16 to 50', '51 to 200', 'Over 200'];
const SITES = ['1', '2 to 5', 'More than 5', "We're fully remote"];
const NEEDS = ['LAN mode for outages', 'Hosted seed and relay', 'Self-hosted seed and relay', 'On-site archive box', 'Commercial licence', 'Pilot programme'];

const mailConfigured = env => !!(env.BREVO_API_KEY && env.MAIL_FROM && env.QUOTE_TO);

async function handleQuote(request, env) {
  if (!String(request.headers.get('content-type') || '').includes('application/json')) return json(415, { ok: false, error: 'Send the form as JSON.' });
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  let body;
  try { body = JSON.parse(await readBody(request)); } catch (e) { return json(e.code || 400, { ok: false, error: 'The form data could not be read.' }); }

  // Bots: a filled honeypot or a form sent within 3 seconds of loading. Pretend it worked.
  if (clean(body.website, 200) || Number(body.t) < 3000) { console.log(`[quote] dropped likely bot from ${ip}`); return json(200, { ok: true }); }
  if (await env.QUOTE_LIMITER.getByName(ip).hit()) return json(429, { ok: false, error: 'Too many requests from your network.' });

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
  if (!q.name || !q.company || !q.size) return json(400, { ok: false, error: 'Fill in your name, company and team size.' });
  if (!/^[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+$/.test(q.email)) return json(400, { ok: false, error: 'Enter a valid email address.' });
  if (!mailConfigured(env)) return json(503, { ok: false, error: 'The quote form isn’t set up yet.' });

  const rows = [
    ['Name', q.name], ['Company', q.company], ['Email', q.email], ['Phone', q.phone || '—'],
    ['Team size', q.size], ['Offices or sites', q.sites || '—'], ['Interested in', q.needs.join(', ') || '—'],
  ];
  const text = rows.map(([k, v]) => `${k}: ${v}`).join('\n') + `\n\nMessage:\n${q.message || '—'}\n\n-- \nSent from the Aflos website (${ip}) at ${new Date().toISOString()}`;
  const html = `<table cellpadding="6" style="font:14px sans-serif;border-collapse:collapse">${rows.map(([k, v]) => `<tr><td style="color:#666">${esc(k)}</td><td><b>${esc(v)}</b></td></tr>`).join('')}</table>`
    + `<p style="font:14px sans-serif;white-space:pre-wrap">${esc(q.message || '—')}</p>`;

  try {
    await sendMail(env, {
      to: [{ email: env.QUOTE_TO }],
      replyTo: { name: q.name, email: q.email },
      subject: `Aflos Business quote: ${q.company} (${q.size})`,
      textContent: text, htmlContent: html,
    });
    if (env.SEND_CONFIRMATION === 'true') {
      const confirm = `Hi ${q.name.split(' ')[0]},\n\nThanks for asking about Aflos Business for ${q.company}. We'll reply with a quote, usually within two working days.\n\nWhat you sent:\n\n${rows.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\n${q.message ? 'Message:\n' + q.message + '\n\n' : ''}Aflos`;
      await sendMail(env, {
        to: [{ name: q.name, email: q.email }],
        replyTo: { email: env.QUOTE_TO },
        subject: 'We got your Aflos Business quote request',
        // Brevo requires htmlContent without a template, so the text is sent as HTML too.
        textContent: confirm, htmlContent: textToHtml(confirm),
      }).catch(e => console.error('[quote] confirmation failed:', e.message));
    }
    console.log(`[quote] sent for ${q.company} (${q.size}) from ${ip}`);
    return json(200, { ok: true });
  } catch (e) {
    console.error('[quote] send failed:', e.message);
    return json(502, { ok: false, error: 'The mail server didn’t accept the request.' });
  }
}

// ---------- router ----------
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const p = url.pathname;
    const repo = env.GITHUB_REPO || 'GloriousBrendon/Aflos';
    try {
      if (p === '/healthz') return json(200, { ok: true, mailConfigured: mailConfigured(env) });
      if (p === '/api/quote') return request.method === 'POST' ? await handleQuote(request, env) : json(405, { ok: false });
      if (p === '/api/release') {
        try { return send(200, JSON.stringify(await latestRelease(env, ctx, url.origin)), { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300' }); }
        catch (e) { console.error('[release]', e.message); return json(502, { ok: false }); }
      }
      const dl = p.match(/^\/download\/(windows|linux|sums)$/);
      if (dl) {
        try { const a = (await latestRelease(env, ctx, url.origin))[dl[1]]; if (a) return send(302, '', { Location: a.url, 'Cache-Control': 'no-store' }); } catch (e) { console.error('[download]', e.message); }
        return send(302, '', { Location: `https://github.com/${repo}/releases` });
      }
      // Anything else under /api/* or /download/*: fall through to static files (a 404).
      return withSecurity(await env.ASSETS.fetch(request));
    } catch (e) {
      console.error(e);
      return send(500, 'Server error');
    }
  },
};
