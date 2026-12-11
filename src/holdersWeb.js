// The Holder Verification web page + API (build holders-v1), served by the bot's own small web server (src/index.js).
// handle(req, res) answers ONLY these paths and returns false for everything else (so /health and / stay as before):
//
//   GET  /verify                      the page (public/verify.html; the token is read by the page's own script)
//   GET  /verify/assets/<file>        its CSS / JS (a fixed list of files: nothing else on disk can be read)
//   POST /api/holders/session         { t }                     -> who is verifying, for which server
//   POST /api/holders/challenge       { t, wallet }             -> the exact message to sign (new nonce)
//   POST /api/holders/verify          { t, wallet, signature }  -> checks everything, links the wallet, gives roles
//   POST /api/holders/webhook         Helius (Authorization header = the webhook secret)
//   POST /api/holders/report          { code, stage, wallet, mobile, inapp } -> one anonymous log line (holders-v4)
//
// holders-v4: rate limits per LINK and per DISCORD USER (never per shared IP for a real link: mobile carriers put many
// members behind one IP); separate answers + codes for expired / used / unknown links; a missing Origin header (some
// in-app browsers) is accepted, a different one is still refused. Nothing depends on country, language or location.
//
// Security: the Discord user and server ALWAYS come from the token's database row, never from the browser. The server
// rebuilds the signed message itself (domain, user, server, nonce, times) and only accepts an ed25519 signature over
// exactly that text by the wallet's key. Tokens: single use (atomic), 10 minutes, only a hash stored. HTTPS only + HSTS,
// strict CSP, no CORS (same origin only), Origin check, body size limits, per-IP and per-token rate limits,
// constant-time comparisons, generic errors, nothing secret in the logs. The page only ever asks the wallet to
// connect and to sign a message.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const holders = require('./holders');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
// the ONLY files that can be served (name -> [file on disk, content type])
const STATIC = {
  'verify.css': ['verify.css', 'text/css; charset=utf-8'],
  'verify.js': ['verify.js', 'text/javascript; charset=utf-8'],
  'particles.js': ['particles.js', 'text/javascript; charset=utf-8'],
};
const MAX_API_BODY = 8 * 1024;
const MAX_HOOK_BODY = 4 * 1024 * 1024;
const MAX_CHALLENGES = 30; // wallet connects per token (a member may switch wallets / apps / retry several times)
const MAX_ATTEMPTS = 8; // WRONG signatures per token (a cancelled or failed signing in the wallet never counts)
// Rate limits (holders-v4). Many members can share ONE public IP (mobile carriers, CGNAT, campus / office networks),
// so the limits are per LINK and per DISCORD USER. A request carrying a link this bot made is never limited by IP.
// The IP only limits requests with links that do not exist (guessing), and a very high flood guard.
const LIMITS = {
  token: [120, 10 * 60000], // API calls per link per 10 minutes
  user: [300, 10 * 60000], // API calls per Discord user per 10 minutes (all their links together)
  badIp: [60, 10 * 60000], // unknown links per IP per 10 minutes, then unknown links from that IP wait
  unknownIp: [600, 60000], // API calls without a known link per IP per minute (flood guard)
  page: [1500, 60000], // page + asset loads per IP per minute
  report: [30, 10 * 60000], // failure reports per IP per 10 minutes (extra ones are dropped silently)
};
// what the page shows for each link state (and the machine code the page reacts to)
const LINK_ERRORS = {
  unknown: [410, 'link_invalid', 'This link is not valid. Go back to Discord and press Verify Holder to get a new link (always use the newest one).'],
  expired: [410, 'link_expired', 'This link has expired (a link works for 10 minutes). Go back to Discord and press Verify Holder for a new one.'],
  used: [410, 'link_used', 'This link was already used. If your wallet is not linked yet, press Verify Holder in Discord for a new link. To update your roles, press Refresh Roles.'],
};
const linkError = (state) => {
  const [status, code, error] = LINK_ERRORS[state] || LINK_ERRORS.unknown;
  return [status, { error, code }];
};
const err = (status, code, error) => [status, { error, code }];
// the failure codes the page may report (anything else is dropped)
const REPORT_CODES = new Set(['no_wallet_found', 'user_rejected', 'sign_failed', 'sign_timeout', 'connect_failed', 'connect_timeout', 'unsupported_wallet', 'bad_signature_format', 'link_expired', 'link_used', 'link_invalid', 'wallet_taken', 'wallet_limit', 'wallet_mismatch', 'message_mismatch', 'bad_signature', 'too_many_tries', 'rate_limited', 'network_error', 'server_error', 'unavailable']);
const REPORT_STAGES = new Set(['load', 'connect', 'challenge', 'sign', 'verify']);
const REPORT_WALLETS = new Set(['phantom', 'solflare', 'backpack', 'other', 'none']);

// ---------------------------------------------------------------- headers
const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: https://cdn.discordapp.com",
  "connect-src 'self'",
  "font-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  'upgrade-insecure-requests',
].join('; ');
function securityHeaders(extra = {}) {
  return {
    'Strict-Transport-Security': 'max-age=63072000; includeSubDomains',
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cache-Control': 'no-store',
    ...extra,
  };
}
function send(res, status, body, type = 'application/json; charset=utf-8', extra = {}) {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, securityHeaders({ 'Content-Type': type, ...extra }));
  res.end(data);
}
const json = (res, status, obj) => send(res, status, obj);

// ---------------------------------------------------------------- rate limits (in memory, per process)
const buckets = new Map();
function limited(key, max, windowMs, now = Date.now()) {
  let b = buckets.get(key);
  if (!b || now >= b.reset) {
    b = { count: 0, reset: now + windowMs };
    buckets.set(key, b);
  }
  b.count++;
  if (buckets.size > 50000) for (const [k, v] of buckets) if (now >= v.reset) buckets.delete(k);
  return b.count > max;
}
// the count so far, without adding one
function reached(key, max, now = Date.now()) {
  const b = buckets.get(key);
  return !!b && now < b.reset && b.count >= max;
}
const lim = (key, [max, windowMs]) => limited(key, max, windowMs);
// Render puts the real visitor address first in X-Forwarded-For
const ipOf = (req) => String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket?.remoteAddress || '?';

// ---------------------------------------------------------------- helpers
function safeEqual(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y) && String(a).length === String(b).length;
}
function readBody(req, max) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let over = false;
    const chunks = [];
    req.on('data', (c) => {
      if (over) return; // the rest is read and thrown away; the answer (413, connection closed) is already on its way
      size += c.length;
      if (size > max) {
        over = true;
        chunks.length = 0;
        reject(Object.assign(new Error('too large'), { status: 413 }));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => !over && resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
async function readJson(req, max) {
  const text = await readBody(req, max);
  try {
    return JSON.parse(text || '{}');
  } catch {
    throw Object.assign(new Error('bad json'), { status: 400 });
  }
}
const fileCache = new Map();
function readPublic(name) {
  if (!fileCache.has(name)) fileCache.set(name, fs.readFileSync(path.join(PUBLIC_DIR, name)));
  return fileCache.get(name);
}
// signature from the browser: base64 (64 bytes)
function sigBytes(s) {
  const t = String(s || '');
  if (!/^[A-Za-z0-9+/=_-]{80,100}$/.test(t)) return null;
  const b = Buffer.from(t.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  return b.length === 64 ? b : null;
}
const isProd = (c) => c.base.startsWith('https://');
// the request came over HTTPS (Render terminates TLS and says so in X-Forwarded-Proto)
const overHttps = (req) => String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';

// the message for a token row (or null when the row has no challenge yet)
function expectedMessage(row, c) {
  if (!row?.nonce || !row?.wallet || !row?.issued_at) return null;
  return holders.buildMessage({
    domain: c.domain, wallet: row.wallet, discordId: row.discord_id, guildId: row.guild_id,
    nonce: row.nonce, issuedAt: row.issued_at, expiresAt: row.expires_at,
  });
}

// ---------------------------------------------------------------- API
const TAKEN = 'This wallet is already linked to a DIFFERENT Discord account. Sign in to Discord with that account and unlink it in My Wallets, or connect another wallet here.';
async function apiSession(body, row) {
  return [200, { username: row.username, guildName: row.guild_name, guildIcon: row.guild_icon || null, expiresAt: new Date(row.expires_at).toISOString(), domain: holders.cfg().domain }];
}
async function apiChallenge(body, row) {
  const c = holders.cfg();
  const wallet = String(body.wallet || '').trim();
  if (!holders.isAddress(wallet)) return err(400, 'wallet_mismatch', 'That wallet address is not valid.');
  if (Number(row.challenges) >= MAX_CHALLENGES) return err(429, 'too_many_tries', 'Too many tries with this link. Go back to Discord and press Verify Holder for a new link.');
  const nonce = crypto.randomBytes(16).toString('base64url');
  const issuedAt = new Date().toISOString();
  await holders.updateToken(body.t, { nonce, wallet, issued_at: issuedAt, challenges: Number(row.challenges || 0) + 1 });
  const message = expectedMessage({ ...row, nonce, wallet, issued_at: issuedAt }, c);
  return [200, { message }];
}
async function apiVerify(body, row) {
  const c = holders.cfg();
  const token = body.t;
  if (Number(row.attempts) >= MAX_ATTEMPTS) return err(429, 'too_many_tries', 'Too many wrong signatures with this link. Go back to Discord and press Verify Holder for a new link.');
  const wallet = String(body.wallet || '').trim();
  const expected = expectedMessage(row, c);
  // the wallet must be the one the message was made for, and the challenge must still be fresh (a newer connect,
  // e.g. the same link opened in a second tab / app, replaces it)
  if (!expected || !holders.isAddress(wallet) || !safeEqual(wallet, row.wallet)) return err(400, 'wallet_mismatch', 'This link was opened again somewhere else (another tab or app) or the wallet changed. Connect your wallet again on THIS page and sign.');
  // if the page sends the text it signed, it must be EXACTLY ours (domain, user, server, nonce, times)
  if (body.message !== undefined && !safeEqual(String(body.message), expected)) {
    await holders.updateToken(token, { attempts: Number(row.attempts || 0) + 1 });
    return err(400, 'message_mismatch', 'The signed message does not match (the link may be open in another tab). Connect your wallet again on this page and sign.');
  }
  const sig = sigBytes(body.signature);
  if (!sig || !holders.verifySignature(expected, sig, wallet)) {
    await holders.updateToken(token, { attempts: Number(row.attempts || 0) + 1 });
    return err(400, 'bad_signature', 'The signature could not be verified. Make sure you sign with the same wallet account you connected.');
  }
  // a wallet belongs to ONE Discord account
  const owner = await holders.ownerOf(wallet);
  if (owner && owner !== String(row.discord_id)) return err(409, 'wallet_taken', TAKEN);
  if (!owner && (await holders.walletsOf(row.discord_id)).length >= holders.MAX_WALLETS_PER_USER) return err(409, 'wallet_limit', `You already have ${holders.MAX_WALLETS_PER_USER} wallets linked. Unlink one in My Wallets first.`);
  // single use: only ONE request can ever get past this line for a token (replays stop here)
  const used = await holders.consumeToken(token);
  if (!used) return linkError('used');
  const linked = await holders.linkWallet(row.discord_id, wallet);
  if (linked === 'taken') return err(409, 'wallet_taken', TAKEN);
  const result = await holders.onLinked(String(row.discord_id), wallet, String(row.guild_id));
  return [200, { ok: true, already: linked === 'already', guildName: row.guild_name, roles: result.roleNames || [], complete: result.complete !== false, status: result.status }];
}

// ---------------------------------------------------------------- the router
// -> true when this module answered the request
function handle(req, res) {
  const url = String(req.url || '').split('?')[0];
  const isApi = url.startsWith('/api/holders/');
  const isPage = url === '/verify' || url === '/verify/' || url.startsWith('/verify/assets/');
  if (!isApi && !isPage) return false;
  serve(req, res, url, isApi).catch((err) => {
    const status = err.status || 500;
    if (status >= 500) console.error('[holdersWeb]', String(err.message || err).replace(/(api[-_]?key=)[^&\s"']+/gi, '$1***').slice(0, 200));
    if (!res.headersSent) {
      const body = { error: status === 413 ? 'Request too large.' : status === 400 ? 'Bad request.' : 'Something went wrong. Please try again in a moment.' };
      send(res, status, body, 'application/json; charset=utf-8', status === 413 ? { Connection: 'close' } : {});
      if (status === 413) res.on('finish', () => req.destroy?.());
    }
  });
  return true;
}

async function serve(req, res, url, isApi) {
  const c = holders.cfg();
  const ip = ipOf(req);

  // ---- Helius webhook: authenticated by its secret header, never rate-limited by IP
  if (url === '/api/holders/webhook') {
    if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
    if (!c.webhookSecret || !safeEqual(String(req.headers.authorization || ''), c.webhookSecret)) {
      if (limited(`hookfail:${ip}`, 20, 60000)) return json(res, 429, { error: 'Too many requests' });
      return json(res, 401, { error: 'Unauthorized' });
    }
    const body = await readJson(req, MAX_HOOK_BODY);
    json(res, 200, { ok: true }); // answer Helius at once; the work happens after a short debounce
    try {
      holders.handleWebhook(body);
    } catch (err) {
      console.error('[holdersWeb] webhook:', String(err.message).slice(0, 200));
    }
    return undefined;
  }

  // ---- HTTPS only (Render: X-Forwarded-Proto). The page lives on ONE address: the one in the signed message.
  if (isProd(c) && !overHttps(req)) {
    if (isApi) return json(res, 400, { error: 'HTTPS required.' });
    res.writeHead(301, securityHeaders({ Location: `${c.base}${url}` }));
    return res.end();
  }
  if (c.domain && String(req.headers.host || '').toLowerCase().replace(/:443$/, '') !== c.domain.toLowerCase()) {
    if (isApi) return json(res, 400, { error: 'Wrong address.' });
    const q = String(req.url || '').includes('?') ? `?${String(req.url).split('?').slice(1).join('?')}` : '';
    res.writeHead(301, securityHeaders({ Location: `${c.base}${url}${q}` }));
    return res.end();
  }

  // ---- static page + assets
  if (!isApi) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Method not allowed' });
    if (lim(`page:${ip}`, LIMITS.page)) return send(res, 429, 'Too many requests', 'text/plain; charset=utf-8');
    if (url === '/verify' || url === '/verify/') return send(res, 200, readPublic('verify.html'), 'text/html; charset=utf-8');
    const name = url.slice('/verify/assets/'.length);
    const f = Object.prototype.hasOwnProperty.call(STATIC, name) ? STATIC[name] : null;
    if (!f) return send(res, 404, 'not found', 'text/plain; charset=utf-8');
    return send(res, 200, readPublic(f[0]), f[1], { 'Cache-Control': 'public, max-age=300' });
  }

  // ---- API: POST, same origin only, JSON, rate-limited
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
  // Origin: another site's page is refused. Some in-app / wallet browsers send no Origin on a same-site request:
  // that is allowed, because a cross-site JSON POST cannot happen without a CORS preflight, which this server never
  // allows (no CORS headers), so a request without Origin can only come from this page or a non-browser client.
  const origin = req.headers.origin;
  if (!c.base || (origin !== undefined && String(origin) !== c.base)) return json(res, 403, { error: 'Forbidden', code: 'forbidden' });
  if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) return json(res, 415, { error: 'Unsupported content type' });
  if (url === '/api/holders/report') return report(req, res, ip);
  if (holders.offReason(c)) return json(res, 503, { error: 'Holder verification is not available right now.', code: 'unavailable' });
  const body = await readJson(req, MAX_API_BODY);
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return json(res, 400, { error: 'Bad request.' });
  const tk = String(body.t || '');
  const hash = /^[A-Za-z0-9_-]{43}$/.test(tk) ? holders.sha256(tk) : '';
  // A link this bot made (or already saw valid) is NEVER limited by IP. When an IP sent many made-up links
  // (LIMITS.badIp) or floods (LIMITS.unknownIp), a link this process does not know yet (e.g. after a restart) is still
  // looked up: a real one passes, only made-up ones get "too many requests". So one IP can never lock out a valid link.
  const known = !!hash && holders.isIssuedToken(hash);
  if (!known && (reached(`badip:${ip}`, LIMITS.badIp[0]) || lim(`apiu:${ip}`, LIMITS.unknownIp))) {
    const st0 = hash ? await holders.tokenStatus(tk) : { state: 'unknown' };
    if (st0.state === 'unknown') return json(res, 429, { error: 'Too many requests. Please wait a few minutes.', code: 'rate_limited' });
  }
  if (!hash) {
    lim(`badip:${ip}`, LIMITS.badIp);
    const [s, o] = linkError('unknown');
    return json(res, s, o);
  }
  if (lim(`tok:${hash}`, LIMITS.token)) return json(res, 429, { error: 'Too many requests for this link. Please wait a minute and try again.', code: 'rate_limited' });
  const st = await holders.tokenStatus(tk);
  if (st.state !== 'ok') {
    if (st.state === 'unknown') lim(`badip:${ip}`, LIMITS.badIp);
    const [s, o] = linkError(st.state);
    return json(res, s, o);
  }
  if (lim(`user:${st.row.discord_id}`, LIMITS.user)) return json(res, 429, { error: 'Too many requests. Please wait a minute and try again.', code: 'rate_limited' });
  let out;
  if (url === '/api/holders/session') out = await apiSession(body, st.row);
  else if (url === '/api/holders/challenge') out = await apiChallenge(body, st.row);
  else if (url === '/api/holders/verify') out = await apiVerify(body, st.row);
  else out = [404, { error: 'Not found' }];
  return json(res, out[0], out[1]);
}

// ---- anonymous failure report from the page: one short log line, no token, no wallet address, no IP
async function report(req, res, ip) {
  const body = await readJson(req, 1024).catch(() => ({}));
  json(res, 204, '');
  if (lim(`report:${ip}`, LIMITS.report)) return;
  const pick = (v, set, def) => (set.has(String(v || '').toLowerCase()) ? String(v).toLowerCase() : def);
  const code = REPORT_CODES.has(String(body?.code || '')) ? String(body.code) : '';
  if (!code) return;
  const stage = pick(body.stage, REPORT_STAGES, '?');
  const wallet = pick(body.wallet, REPORT_WALLETS, 'other');
  const device = body.mobile === true ? 'mobile' : 'desktop';
  const inapp = ['discord', 'wallet', 'other', 'no'].includes(String(body.inapp)) ? String(body.inapp) : '?';
  console.log(`[holders] page failure: ${code} · stage ${stage} · wallet ${wallet} · ${device} · in-app ${inapp}`);
}

module.exports = { handle, securityHeaders, CSP, _test: { buckets, limited, reached, LIMITS, MAX_ATTEMPTS, MAX_CHALLENGES, safeEqual, sigBytes, expectedMessage, fileCache } };
