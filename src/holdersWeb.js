// The Holder Verification web page + API (build holders-v1), served by the bot's own small web server (src/index.js).
// handle(req, res) answers ONLY these paths and returns false for everything else (so /health and / stay as before):
//
//   GET  /verify                      the page (public/verify.html; the token is read by the page's own script)
//   GET  /verify/assets/<file>        its CSS / JS (a fixed list of files: nothing else on disk can be read)
//   POST /api/holders/session         { t }                     -> who is verifying, for which server
//   POST /api/holders/challenge       { t, wallet }             -> the exact message to sign (new nonce)
//   POST /api/holders/verify          { t, wallet, signature }  -> checks everything, links the wallet, gives roles
//   POST /api/holders/webhook         Helius (Authorization header = the webhook secret)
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
const MAX_CHALLENGES = 10; // per token
const MAX_ATTEMPTS = 5; // wrong signatures per token
const GENERIC = 'This link is invalid or has expired. Go back to Discord and press **Verify Holder** again.'.replace(/\*\*/g, '');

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
    domain: c.domain, base: c.base, wallet: row.wallet, discordId: row.discord_id, username: row.username, guildName: row.guild_name,
    nonce: row.nonce, issuedAt: new Date(row.issued_at).toISOString(), expiresAt: new Date(row.expires_at).toISOString(),
  });
}

// ---------------------------------------------------------------- API
async function apiSession(body) {
  const row = await holders.activeToken(body.t);
  if (!row) return [410, { error: GENERIC }];
  return [200, { username: row.username, guildName: row.guild_name, guildIcon: row.guild_icon || null, expiresAt: new Date(row.expires_at).toISOString(), domain: holders.cfg().domain }];
}
async function apiChallenge(body) {
  const c = holders.cfg();
  const row = await holders.activeToken(body.t);
  if (!row) return [410, { error: GENERIC }];
  const wallet = String(body.wallet || '').trim();
  if (!holders.isAddress(wallet)) return [400, { error: 'That wallet address is not valid.' }];
  if (Number(row.challenges) >= MAX_CHALLENGES) return [429, { error: 'Too many tries with this link. Go back to Discord and press Verify Holder again.' }];
  const nonce = crypto.randomBytes(16).toString('base64url');
  const issuedAt = new Date().toISOString();
  await holders.updateToken(body.t, { nonce, wallet, issued_at: issuedAt, challenges: Number(row.challenges || 0) + 1 });
  const message = expectedMessage({ ...row, nonce, wallet, issued_at: issuedAt }, c);
  return [200, { message }];
}
async function apiVerify(body) {
  const c = holders.cfg();
  const token = body.t;
  const row = await holders.activeToken(token);
  if (!row) return [410, { error: GENERIC }];
  if (Number(row.attempts) >= MAX_ATTEMPTS) return [429, { error: 'Too many wrong signatures with this link. Go back to Discord and press Verify Holder again.' }];
  const wallet = String(body.wallet || '').trim();
  const expected = expectedMessage(row, c);
  // the wallet must be the one the message was made for, and the challenge must still be fresh
  if (!expected || !holders.isAddress(wallet) || !safeEqual(wallet, row.wallet)) return [400, { error: 'Please connect your wallet and sign again.' }];
  // if the page sends the text it signed, it must be EXACTLY ours (domain, user, server, nonce, times)
  if (body.message !== undefined && !safeEqual(String(body.message), expected)) {
    await holders.updateToken(token, { attempts: Number(row.attempts || 0) + 1 });
    return [400, { error: 'The signed message does not match. Please sign again on this page.' }];
  }
  const sig = sigBytes(body.signature);
  if (!sig || !holders.verifySignature(expected, sig, wallet)) {
    await holders.updateToken(token, { attempts: Number(row.attempts || 0) + 1 });
    return [400, { error: 'The signature could not be verified. Make sure you sign with the wallet you connected.' }];
  }
  // a wallet belongs to ONE Discord account
  const owner = await holders.ownerOf(wallet);
  if (owner && owner !== String(row.discord_id)) return [409, { error: 'This wallet is already linked to another Discord account. Unlink it there first (My Wallets), then try again.' }];
  if (!owner && (await holders.walletsOf(row.discord_id)).length >= holders.MAX_WALLETS_PER_USER) return [409, { error: `You already have ${holders.MAX_WALLETS_PER_USER} wallets linked. Unlink one in My Wallets first.` }];
  // single use: only ONE request can ever get past this line for a token (replays stop here)
  const used = await holders.consumeToken(token);
  if (!used) return [410, { error: GENERIC }];
  const linked = await holders.linkWallet(row.discord_id, wallet);
  if (linked === 'taken') return [409, { error: 'This wallet is already linked to another Discord account. Unlink it there first (My Wallets), then try again.' }];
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
  if (c.domain && String(req.headers.host || '') !== c.domain) {
    if (isApi) return json(res, 400, { error: 'Wrong address.' });
    const q = String(req.url || '').includes('?') ? `?${String(req.url).split('?').slice(1).join('?')}` : '';
    res.writeHead(301, securityHeaders({ Location: `${c.base}${url}${q}` }));
    return res.end();
  }

  // ---- static page + assets
  if (!isApi) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Method not allowed' });
    if (limited(`page:${ip}`, 120, 60000)) return send(res, 429, 'Too many requests', 'text/plain; charset=utf-8');
    if (url === '/verify' || url === '/verify/') return send(res, 200, readPublic('verify.html'), 'text/html; charset=utf-8');
    const name = url.slice('/verify/assets/'.length);
    const f = Object.prototype.hasOwnProperty.call(STATIC, name) ? STATIC[name] : null;
    if (!f) return send(res, 404, 'not found', 'text/plain; charset=utf-8');
    return send(res, 200, readPublic(f[0]), f[1], { 'Cache-Control': 'public, max-age=300' });
  }

  // ---- API: POST, same origin only, JSON, rate-limited
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
  const origin = String(req.headers.origin || '');
  if (!c.base || origin !== c.base) return json(res, 403, { error: 'Forbidden' });
  if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) return json(res, 415, { error: 'Unsupported content type' });
  if (limited(`api:${ip}`, 30, 60000) || limited(`apih:${ip}`, 300, 3600000)) return json(res, 429, { error: 'Too many requests. Please wait a minute.' });
  if (holders.offReason(c)) return json(res, 503, { error: 'Holder verification is not available right now.' });
  const body = await readJson(req, MAX_API_BODY);
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return json(res, 400, { error: 'Bad request.' });
  const tk = String(body.t || '');
  if (!/^[A-Za-z0-9_-]{43}$/.test(tk)) return json(res, 410, { error: GENERIC });
  if (limited(`tok:${holders.sha256(tk)}`, 40, 10 * 60000)) return json(res, 429, { error: 'Too many requests for this link.' });
  let out;
  if (url === '/api/holders/session') out = await apiSession(body);
  else if (url === '/api/holders/challenge') out = await apiChallenge(body);
  else if (url === '/api/holders/verify') out = await apiVerify(body);
  else out = [404, { error: 'Not found' }];
  return json(res, out[0], out[1]);
}

module.exports = { handle, securityHeaders, CSP, _test: { buckets, limited, safeEqual, sigBytes, expectedMessage, fileCache } };
