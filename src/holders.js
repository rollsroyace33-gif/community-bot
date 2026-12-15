// Holder Verification (build holders-v1). A SEPARATE feature: nothing else in Vexo depends on it.
//
//   MEMBER PANEL   in the holder verification channel (chosen / created in /setup): "Verify Holder", "Refresh Roles",
//                  "My Wallets" (+ a small admin button). Works without slash commands; state is in the database.
//   VERIFY         a one-time link (random token, only its SHA-256 hash is stored, 10 minutes, single use, bound to the
//                  Discord user + this server) to PUBLIC_BASE_URL/verify. The member connects a wallet there and signs a
//                  plain MESSAGE (free, never a transaction). src/holdersWeb.js checks the ed25519 signature, links the
//                  wallet to the Discord user (globally, a wallet belongs to ONE account) and calls onLinked() here.
//   COUNTING       Helius DAS getAssetsByOwner per wallet (one call per 1,000 NFTs, cached 5 minutes), summed over ALL
//                  wallets of the member. Only NFTs that are really in the wallet and not listed / locked count. The
//                  listing signal depends on the token standard (Core plugins, pNFT Token Record, classic delegate):
//                  see classifyAsset() (holders-v4). Escrow listings move the NFT away, so it leaves the wallet.
//                  holders-v5: a HΛVØCZ Core NFT frozen by one of STAKING_AUTHORITIES (the owner's own non-custodial
//                  staking) is STAKED and counts; any other freeze still does not count. holders-v6: the owner's
//                  confirmed staking authority is built in for the HΛVØCZ collection (no env var needed).
//   ROLES          per server rules (collection + minimum -> role). Only the roles of THIS server's rules are ever added
//                  or removed. Tier mode "highest" (default: one tier per collection) or "all".
//   INSTANT        a Helius webhook (raw) on every linked wallet: a transaction of a linked wallet that touches NFTs =
//                  that member is re-checked a few seconds later in every server. The address list is kept in sync by
//                  itself, batched (at most one edit per 10 minutes, 24 a day: each edit costs 100 credits).
//   SAFETY NET     a slow, capped re-check of linked members (home server first) + the Refresh Roles button.
//   CREDITS        a daily DAS budget (HOLDER_DAILY_DAS_LIMIT, default 800 calls = 8,000 credits) shared by priority.
//
// Plan: feature "holders" (premium; HΛVØCZ always). Off (with the reason in /setup) when HELIUS_API_KEY or the public
// URL is missing. Errors go to the server's logs channel and never crash the bot.
// Tables: supabase/migration_holders.sql. Reused: HELIUS_API_KEY + the HΛVØCZ collection constant (src/mintFeed.js),
// the logs channel, claims (active copy only), the web server in src/index.js.
const crypto = require('crypto');
const {
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, MessageFlags,
  PermissionFlagsBits, RoleSelectMenuBuilder, StringSelectMenuBuilder,
} = require('discord.js');
const supabase = require('./db');
const guilds = require('./guilds');
const plans = require('./plans');
const claims = require('./claims');
const { getTextChannel } = require('./utils');

const P = PermissionFlagsBits;
const FEATURE = 'holders';
const BRAND = 0xe11d48; // crimson
const TOKEN_TTL_MS = 10 * 60 * 1000; // a verification link works 10 minutes
const MAX_LINKS_PER_10MIN = 5; // "Verify Holder" presses per member per 10 minutes
const REFRESH_COOLDOWN_MS = 30 * 1000; // "Refresh Roles" per member
const HOLDINGS_TTL_MS = 5 * 60 * 1000; // a wallet's holdings are reused for 5 minutes
const MAX_RULES_CUSTOMER = 10; // holder rules per customer server (HΛVØCZ: no limit)
const MAX_WALLETS_PER_USER = 10; // linked wallets per Discord account
const DAS_PAGE = 1000; // getAssetsByOwner page size (Helius maximum)
const DAS_MAX_PAGES = 5; // up to 5,000 NFTs per wallet are read
const DEFAULT_DAILY_DAS = 800; // DAS calls a day (10 credits each = 8,000 credits a day, ~240,000 a month at most)
// share of the daily DAS budget each kind of work may use (verify may go a little over, the safety re-check least)
const BUDGET_SHARE = { verify: 1.2, refresh: 1, admin: 1, webhook: 0.9, flex: 0.7, recheck: 0.4 };
const WEBHOOK_EDIT_GAP_MS = 10 * 60 * 1000; // address-list edits: at most one per 10 minutes
const WEBHOOK_EDITS_PER_DAY = 24; // ... and 24 a day (2,400 credits a day at the very most)
const RECHECK_TICK_MS = 60 * 60 * 1000; // the safety re-check runs about once an hour
const RECHECK_PER_RUN = 25; // members re-checked per run (each = 1 DAS call per wallet)
const LOG_EVERY_MS = 30 * 60 * 1000; // the same problem in the same server is logged at most every 30 minutes
const DAS_TIMEOUT_MS = 15000;
const ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const COLOR_RE = /^#?([0-9a-fA-F]{6})$/;

// timings the tests shorten
const T = { debounceMs: 5000, walletGapMs: 15000, recheckGapMs: 2000, recheckAfterMs: 12 * 3600 * 1000, recheckAfterNoHookMs: 3 * 3600 * 1000 };

// the Mint Feed's shared pieces (base58, error cleaning) + the built-in HΛVØCZ collection. Read lazily.
const mint = () => require('./mintFeed');

// NFT programs: a webhook transaction that touches none of them (and moves no 0-decimal token) is ignored
const NFT_PROGRAMS = new Set([
  'CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d', // Metaplex Core
  'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s', // Metaplex Token Metadata
  'BGUMAp9Gq7iTEuizy4pqaxsTyUCBK68MDfK752saRPUY', // Bubblegum (compressed NFTs)
  'M2mx93ekt1fmXSVkTrUL9xVFHkmME8HTUi5Cyc5aF7K', // Magic Eden
  'TCMPhJdwDryooaGtiocG1u3xcYbRpiJzb283XfCZsDp', // Tensor (TComp)
  'TSWAPaqyCSx2KABk68Shruf4rp7CxcNi8hAsbdwmHbN', // Tensor (TSwap)
  '7Aru291A64wrTkUDaRv6HqxVBre6ivXWL94cUoCtQF9V', // TComp-style program also used by Orbis
]);

// ================================================================ settings (.env, read every time)
const env = (k) => String(process.env[k] || '').trim();
function cfg() {
  const key = env('HELIUS_API_KEY');
  const raw = env('PUBLIC_BASE_URL') || env('RENDER_EXTERNAL_URL');
  let base = '';
  let domain = '';
  let urlError = '';
  if (raw) {
    try {
      const u = new URL(raw);
      const local = /^(localhost|127\.0\.0\.1)$/.test(u.hostname);
      if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) urlError = 'PUBLIC_BASE_URL must start with https://';
      else {
        base = u.origin;
        domain = u.host;
      }
    } catch {
      urlError = 'PUBLIC_BASE_URL is not a valid web address';
    }
  }
  const limit = Math.floor(Number(env('HOLDER_DAILY_DAS_LIMIT')));
  return {
    key,
    dasUrl: key ? `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(key)}` : '',
    base,
    domain,
    urlError,
    realtime: !/^(0|off|false|no)$/i.test(env('HOLDER_REALTIME')),
    dailyDas: limit > 0 ? limit : DEFAULT_DAILY_DAS,
    // the webhook password Helius sends back in the Authorization header: HOLDER_WEBHOOK_SECRET, else derived from
    // the Helius key (no extra secret to manage; it cannot be turned back into the key)
    webhookSecret: env('HOLDER_WEBHOOK_SECRET') || (key ? crypto.createHmac('sha256', key).update('vexo-holders-webhook-v1').digest('hex') : ''),
  };
}
// why the feature is off ('' = on)
function offReason(c = cfg()) {
  if (!c.key) return 'HELIUS_API_KEY is missing';
  if (c.urlError) return c.urlError;
  if (!c.base) return 'PUBLIC_BASE_URL is missing (the web address of the verify page)';
  return '';
}
const clean = (s) => String(s || '').replace(/(api[-_]?key=)[^&\s"']+/gi, '$1***').slice(0, 300);
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const short = (w) => (w && w.length > 10 ? `${w.slice(0, 4)}…${w.slice(-4)}` : String(w || ''));
// names inside the signed message / embeds: one line, no control characters, no markdown mentions
const oneLine = (s, max) => String(s || '').replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const eph = (content, extra = {}) => ({ content: String(content).slice(0, 1990), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] }, ...extra });

// a real Solana address: base58, decodes to exactly 32 bytes
function isAddress(s) {
  if (!ADDRESS_RE.test(String(s || ''))) return false;
  try {
    return mint().b58decode(s).length === 32;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- staking authorities (holders-v5)
// STAKING_AUTHORITIES: comma-separated PUBLIC Solana addresses of the owner's own NON-CUSTODIAL staking (the Core
// FreezeDelegate authority it sets). A HΛVØCZ NFT frozen by EXACTLY one of them (authority type Address) is staked and
// COUNTS. Anything else that is frozen stays "listed / locked" (not counted), as before. Empty = old behaviour.
// Invalid entries are ignored with one log line (their text is never printed).
// holders-v6: the owner's CONFIRMED staking authority is BUILT IN for the real HΛVØCZ collection (it works without
// the env var; holders-v5 needed STAKING_AUTHORITIES in Render and it did not reach the bot). Checked on-chain
// 2026-12-15: it freezes 17 HΛVØCZ assets (FreezeDelegate, authority type Address, no third-party transfer delegate).
// STAKING_AUTHORITIES still ADDS addresses (e.g. a future second staking authority).
const BUILTIN_STAKING_AUTHORITIES = ['Ff7fK5xb3zcAQUtLMQZF3ijjcHXjqPgZYN41q7aNohHz'];
const staking = { raw: null, set: new Set(), logged: '' };
function parseStakingAuthorities(raw) {
  const set = new Set();
  let bad = 0;
  // tolerant: "KEY=value" pasted whole, quotes or brackets around the list / an address
  const text = String(raw || '').replace(/^\s*STAKING_AUTHORITIES\s*=/i, '');
  for (const piece of text.split(/[,;\s]+/)) {
    const part = piece.replace(/^["'`[(]+|["'`\])]+$/g, '');
    if (!part) continue;
    if (isAddress(part)) set.add(part);
    else bad++;
  }
  return { set, bad };
}
function stakingAuthorities() {
  const raw = env('STAKING_AUTHORITIES');
  if (staking.raw !== raw) {
    const { set, bad } = parseStakingAuthorities(raw);
    staking.raw = raw;
    staking.set = set;
    if (bad && staking.logged !== raw) {
      staking.logged = raw;
      console.log(`[holders] STAKING_AUTHORITIES: ${bad} invalid entr${bad === 1 ? 'y' : 'ies'} ignored (${set.size} valid address${set.size === 1 ? '' : 'es'} used)`);
    }
  }
  return staking.set;
}
// the collection(s) the staking list applies to: the HΛVØCZ collection (built in, or MINT_COLLECTION_ADDRESS)
function stakingCollections() {
  const out = new Set([mint().DEFAULT_COLLECTION]);
  const own = env('MINT_COLLECTION_ADDRESS');
  if (own && isAddress(own)) out.add(own);
  return out;
}
// the staking authorities that count for ONE collection: the built-in one only for the real HΛVØCZ collection,
// STAKING_AUTHORITIES for every staking collection above. Any other collection: none.
function stakingAllowFor(collection) {
  const out = new Set();
  if (!collection || !stakingCollections().has(collection)) return out;
  if (collection === mint().DEFAULT_COLLECTION) for (const a of BUILTIN_STAKING_AUTHORITIES) out.add(a);
  for (const a of stakingAuthorities()) out.add(a);
  return out;
}

// ================================================================ database
function check(error, what) {
  if (error) throw new Error(`holders ${what}: ${error.message}${/holder_/.test(error.message || '') && /(does not exist|schema cache|relation|function)/i.test(error.message) ? ' (run supabase/migration_holders.sql in Supabase first)' : ''}`);
}

// rules of every server, cached 60 s (one query for all servers)
const rulesCache = { at: 0, byGuild: new Map() };
async function allRules(force = false) {
  if (!force && Date.now() - rulesCache.at < 60000) return rulesCache.byGuild;
  const { data, error } = await supabase.from('holder_rules').select('*').order('id');
  check(error, 'rules read');
  const by = new Map();
  for (const r of data || []) {
    const g = String(r.guild_id);
    if (!by.has(g)) by.set(g, []);
    by.get(g).push({ ...r, min_count: Number(r.min_count) });
  }
  rulesCache.byGuild = by;
  rulesCache.at = Date.now();
  return by;
}
const rulesOf = async (guildId, force = false) => (await allRules(force)).get(String(guildId)) || [];
const dropRules = () => (rulesCache.at = 0);

const DEFAULT_SETTINGS = { channel_id: null, panel_message_id: null, tier_mode: 'highest', auto_recheck: true };
const settingsCache = new Map();
async function getSettings(guildId) {
  const id = String(guildId);
  const hit = settingsCache.get(id);
  if (hit && Date.now() - hit.at < 60000) return hit.row;
  const { data, error } = await supabase.from('holder_settings').select('*').eq('guild_id', id).maybeSingle();
  check(error, 'settings read');
  const row = { ...DEFAULT_SETTINGS, ...(data || {}), guild_id: id };
  settingsCache.set(id, { at: Date.now(), row });
  return row;
}
async function saveSettings(guildId, patch) {
  const id = String(guildId);
  const cur = await getSettings(id);
  const row = { ...cur, ...patch, guild_id: id, updated_at: new Date().toISOString() };
  const { error } = await supabase.from('holder_settings').upsert(row, { onConflict: 'guild_id' });
  check(error, 'settings save');
  settingsCache.set(id, { at: Date.now(), row });
  return row;
}

async function walletsOf(discordId) {
  const { data, error } = await supabase.from('holder_wallet_links').select('wallet,verified_at').eq('discord_id', String(discordId)).order('id');
  check(error, 'wallets read');
  return (data || []).map((r) => r.wallet);
}
async function ownerOf(wallet) {
  const { data, error } = await supabase.from('holder_wallet_links').select('discord_id').eq('wallet', wallet).maybeSingle();
  check(error, 'wallet owner read');
  return data ? String(data.discord_id) : null;
}
// -> 'linked' | 'already' | 'taken'
async function linkWallet(discordId, wallet) {
  const { data, error } = await supabase.rpc('holder_link_wallet', { p_discord: String(discordId), p_wallet: wallet });
  check(error, 'link');
  return String(data);
}
async function unlinkWallet(discordId, wallet) {
  const { data, error } = await supabase.rpc('holder_unlink_wallet', { p_discord: String(discordId), p_wallet: wallet });
  check(error, 'unlink');
  return data === true;
}
async function allLinks() {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from('holder_wallet_links').select('discord_id,wallet').order('id').range(from, from + 999);
    check(error, 'links read');
    out.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

// ---------------------------------------------------------------- verification tokens
const linkPresses = new Map(); // userId -> [times]
// -> { token, url, expiresAt } | { error }
async function createToken({ discordId, username, guildId, guildName, guildIcon }) {
  const c = cfg();
  const off = offReason(c);
  if (off) return { error: `Holder verification is off: ${off}.` };
  const now = Date.now();
  const recent = (linkPresses.get(discordId) || []).filter((t) => now - t < TOKEN_TTL_MS);
  if (recent.length >= MAX_LINKS_PER_10MIN) return { error: 'You asked for a lot of links. Please wait a few minutes and use the last one.' };
  recent.push(now);
  linkPresses.set(discordId, recent);
  const token = crypto.randomBytes(32).toString('base64url'); // 256 random bits; only its hash is stored
  const expiresAt = new Date(now + TOKEN_TTL_MS).toISOString();
  const icon = /^https:\/\/cdn\.discordapp\.com\//.test(String(guildIcon || '')) ? String(guildIcon) : null;
  const { error } = await supabase.from('holder_nonces').insert({
    token_hash: sha256(token), discord_id: String(discordId), username: oneLine(username, 40), guild_id: String(guildId), guild_name: oneLine(guildName, 80), guild_icon: icon, expires_at: expiresAt,
  });
  check(error, 'token save');
  rememberToken(sha256(token), now + TOKEN_TTL_MS);
  return { token, url: `${c.base}/verify?t=${token}`, expiresAt };
}
// links this bot made (hash -> expiry, in memory): the web page never IP-limits a request that carries one of them,
// so members behind the same mobile-carrier address (CGNAT) never block each other
const issuedTokens = new Map();
function rememberToken(hash, until) {
  issuedTokens.set(hash, until);
  if (issuedTokens.size > 20000) for (const [k, v] of issuedTokens) if (v <= Date.now()) issuedTokens.delete(k);
}
const isIssuedToken = (hash) => (issuedTokens.get(hash) || 0) > Date.now();
// -> { state: 'ok' | 'expired' | 'used' | 'unknown', row }
async function tokenStatus(token) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(String(token || ''))) return { state: 'unknown', row: null };
  const { data, error } = await supabase.from('holder_nonces').select('*').eq('token_hash', sha256(token)).maybeSingle();
  check(error, 'token read');
  if (!data) return { state: 'unknown', row: null };
  if (data.used_at) return { state: 'used', row: data };
  if (Date.parse(data.expires_at) <= Date.now()) return { state: 'expired', row: data };
  rememberToken(data.token_hash, Date.parse(data.expires_at));
  return { state: 'ok', row: data };
}
// the token's row while it is unused and not expired (null otherwise)
async function activeToken(token) {
  const s = await tokenStatus(token);
  return s.state === 'ok' ? s.row : null;
}
async function updateToken(token, patch) {
  const { error } = await supabase.from('holder_nonces').update(patch).eq('token_hash', sha256(token));
  check(error, 'token update');
}
// single use, atomic -> the row, or null when it was already used / expired
async function consumeToken(token) {
  const { data, error } = await supabase.rpc('holder_consume_token', { p_hash: sha256(token) });
  check(error, 'token use');
  const row = Array.isArray(data) ? data[0] : data;
  return row && row.token_hash ? row : null;
}

// ---------------------------------------------------------------- the message the member signs
// A short PLAIN-TEXT message: printable ASCII + "\n" only, fixed labels. It is deliberately NOT a
// Sign-In-With-Solana message: Phantom parses anything that starts with "... wants you to sign in with your
// Solana account:" as SIWS and refuses it without a prompt when one character breaks the SIWS grammar (holders-v1
// put the server name "HΛVØCZ" there -> "invalid formatting"). Display names stay on the web page; the message
// carries only numbers / base58 / base64url / the domain.
// The server ALWAYS rebuilds this text from the token's row; it never signs-off on text sent by the browser.
const asciiOnly = (s, max) => String(s ?? '').replace(/[^\x20-\x7E]/g, '').trim().slice(0, max);
const isoSec = (t) => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
function buildMessage({ domain, wallet, discordId, guildId, nonce, issuedAt, expiresAt }) {
  const text = [
    'Vexo holder verification',
    '',
    'Sign to link this wallet to your Discord account.',
    'This is NOT a transaction: no fee, no access to funds.',
    '',
    `Domain: ${asciiOnly(domain, 253)}`,
    `Wallet: ${asciiOnly(wallet, 44)}`,
    `Discord user id: ${asciiOnly(discordId, 20)}`,
    `Server id: ${asciiOnly(guildId, 20)}`,
    `Nonce: ${asciiOnly(nonce, 64)}`,
    `Issued at: ${isoSec(issuedAt)}`,
    `Expires at: ${isoSec(expiresAt)}`,
  ].join('\n');
  if (!/^[\x20-\x7E\n]+$/.test(text)) throw new Error('signed message is not plain ASCII'); // never happens: belt and braces
  return text;
}
// ed25519 check with Node's own crypto (no extra library)
function verifySignature(message, signature, wallet) {
  try {
    const pub = mint().b58decode(wallet);
    const sig = Buffer.isBuffer(signature) ? signature : Buffer.from(signature);
    if (pub.length !== 32 || sig.length !== 64) return false;
    const key = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: pub.toString('base64url') }, format: 'jwk' });
    return crypto.verify(null, Buffer.from(String(message), 'utf8'), key, sig);
  } catch {
    return false;
  }
}

// ================================================================ DAS budget + holdings
const budget = { day: '', used: 0 };
function allowDas(priority) {
  const day = new Date().toISOString().slice(0, 10);
  if (budget.day !== day) {
    budget.day = day;
    budget.used = 0;
  }
  const share = BUDGET_SHARE[priority] ?? BUDGET_SHARE.recheck;
  if (budget.used >= cfg().dailyDas * share) return false;
  budget.used++;
  return true;
}
class BudgetError extends Error {}

async function das(method, params, priority) {
  const c = cfg();
  if (!c.dasUrl) throw new Error('HELIUS_API_KEY is missing');
  if (!allowDas(priority)) throw new BudgetError('daily Helius budget for holder checks is used up');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), DAS_TIMEOUT_MS);
  try {
    const res = await fetch(c.dasUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 'vexo-holders', method, params }), signal: ctrl.signal });
    if (!res.ok) throw new Error(`DAS ${method}: HTTP ${res.status}${res.status === 401 || res.status === 403 ? ' (check HELIUS_API_KEY)' : ''}`);
    const j = await res.json();
    if (j.error) throw new Error(`DAS ${method}: ${j.error.message || JSON.stringify(j.error)}`);
    return j.result;
  } catch (err) {
    if (err instanceof BudgetError) throw err;
    throw new Error(clean(err.name === 'AbortError' ? `DAS ${method}: timeout` : err.message));
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------- is an NFT listed? (holders-v4)
// The listing signal depends on the token standard. Checked against real mainnet data on 2026-12-11:
//
//   METAPLEX CORE (HΛVØCZ: collection Q5gf…aaxf is an MPL Core collection). No SPL token account exists, so the
//     truth is the asset's own plugins. An escrowless Core listing (e.g. program 2kmsy… "ListCoreV2") ADDS a
//     FreezeDelegate { frozen: true } + a TransferDelegate, both with authority = the marketplace's address. Delisting
//     ("DelistCoreV2") sets frozen = false and REVOKES the authorities back to "Owner"; a Core transfer (a sale) also
//     resets them to "Owner". The plugins stay on the asset after that. Helius DAS then reports
//     ownership.delegated = true with delegate = THE OWNER'S OWN ADDRESS (the DAS indexer maps a TransferDelegate
//     with authority Owner to the owner). holders-v1..v3 read ownership.delegated as "listed": every NFT that was
//     ever bought or delisted on such a marketplace was wrongly "listed / locked". On-chain on 2026-12-11: 974 assets
//     without plugins, 29 really listed (frozen, delegate 86QdJz…), 6 bought / delisted (authority Owner, not frozen).
//     Escrow listings (Magic Eden CoreSell, Tensor ListCore) move the asset to the marketplace: not in the wallet.
//     -> listed / locked ONLY when FreezeDelegate.frozen = true, or a TransferDelegate belongs to another address.
//   PROGRAMMABLE NFT (pNFT). The SPL token account is ALWAYS frozen (by design), so ownership.frozen means nothing.
//     The truth is the Token Record account: state Listed (2) or Locked (1). It is read on-chain only for pNFTs
//     that have a delegate (the rare case); unreadable = counted, with a log line.
//   CLASSIC NFT (V1_NFT / LEGACY_NFT / print). Escrowless listings (Magic Eden / Tensor) put a delegate (another
//     address) on the token account, usually + freeze. Delegate = listed. Frozen with NO delegate = unclear: counted.
//   COMPRESSED NFT (Bubblegum). A leaf delegate that is another address = listed; frozen (Bubblegum v2) = locked.
//   A delegate equal to the owner is NEVER a listing.
// Anything unclear counts as HELD (a member is never refused a role on a guess), with one short log line.
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const TOKEN_METADATA_PROGRAM = 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s';
const TOKEN_RECORD_KEY = 11; // mpl-token-metadata Key::TokenRecord
const TOKEN_STATES = ['unlocked', 'locked', 'listed']; // TokenState at byte 2 of a Token Record

function standardOf(a) {
  if (a?.compression?.compressed === true) return 'compressed';
  const i = String(a?.interface || '');
  const ts = String(a?.content?.metadata?.token_standard || '');
  if (i === 'MplCoreAsset') return 'core';
  if (i === 'ProgrammableNFT' || ts === 'ProgrammableNonFungible' || ts === 'ProgrammableNonFungibleEdition') return 'pnft';
  if (/^(V1_NFT|V2_NFT|LEGACY_NFT|V1_PRINT)$/.test(i) || ts === 'NonFungible' || ts === 'NonFungibleEdition') return 'nft';
  return i ? i.toLowerCase() : 'unknown';
}
const authOf = (p) => ({ type: String(p?.authority?.type || ''), address: String(p?.authority?.address || '') });

// One asset from DAS -> { collection, counts, reason, standard, frozen, delegated, delegate, listing, why, mint }
//   reason: ok | uncertain (counted) | staked (counted, holders-v5) | listed | locked | burnt | not_owner | no_collection
//   listing: not_listed | staked | listed | locked | escrow | uncertain | check_record (pNFT: the Token Record decides)
//   authority: the freeze authority / delegate address behind a staked, listed or locked NFT ('' = none)
function classifyAsset(a, wallet) {
  const mintId = String(a?.id || '');
  if (!a || a.burnt) return { collection: null, counts: false, reason: 'burnt', standard: standardOf(a), mint: mintId, listing: 'not_listed', why: 'burnt' };
  const g = (a.grouping || []).find((x) => x && x.group_key === 'collection' && x.verified !== false && x.group_value);
  const collection = g ? String(g.group_value) : null;
  const o = a.ownership || {};
  const owner = String(o.owner || '');
  const standard = standardOf(a);
  const delegate = String(o.delegate || '');
  const base = { collection, standard, mint: mintId, frozen: o.frozen === true, delegated: o.delegated === true, delegate, authority: '' };
  const held = (why, listing = 'not_listed') => ({ ...base, counts: !!collection, reason: !collection ? 'no_collection' : listing === 'uncertain' ? 'uncertain' : 'ok', listing, why });
  const out = (reason, why, listing = reason) => ({ ...base, counts: false, reason, listing, why });
  if (owner !== String(wallet)) return out('not_owner', 'not in this wallet (moved to a marketplace escrow or sold)', 'escrow');
  // a delegate that is another address (the owner's own address is no delegate at all)
  const thirdParty = !!delegate && delegate !== owner;

  if (standard === 'core') {
    const pl = a.plugins;
    if (pl && typeof pl === 'object') {
      const fd = pl.freeze_delegate;
      const td = pl.transfer_delegate;
      const fa = authOf(fd);
      const ta = authOf(td);
      const tdOther = !!td && (ta.type === 'Address' || ta.type === 'address') && !!ta.address && ta.address !== owner;
      base.frozen = fd?.data?.frozen === true;
      base.delegated = tdOther;
      base.delegate = tdOther ? ta.address : '';
      base.authority = fd?.data?.frozen === true && fa.address ? fa.address : tdOther ? ta.address : '';
      // holders-v5: frozen by the owner's OWN staking authority (exact address match, authority type Address, HΛVØCZ
      // collection only) = staked: it COUNTS. A transfer delegate of another (non-staking) address = not staked.
      if (fd?.data?.frozen === true && fa.type.toLowerCase() === 'address' && fa.address && collection) {
        const allow = stakingAllowFor(collection);
        if (allow.has(fa.address) && (!tdOther || allow.has(ta.address))) {
          return { ...held(`Core: staked (frozen by staking authority ${short(fa.address)})`, 'staked'), reason: 'staked' };
        }
      }
      if (fd?.data?.frozen === true && fa.type.toLowerCase() !== 'owner') {
        // frozen by someone else: an escrowless listing when the same address can also transfer it, else a lock (staking...)
        return tdOther && (!fa.address || fa.address === ta.address) ? out('listed', `Core: frozen + transfer delegate ${short(ta.address)} (escrowless listing)`) : out('locked', `Core: frozen by ${short(fa.address) || fa.type || 'a delegate'} (staking or another lock)`);
      }
      if (tdOther) return out('listed', `Core: transfer delegate ${short(ta.address)} can move it`);
      if (fd?.data?.frozen === true) return held('Core: frozen by the owner itself (not a listing)', 'uncertain');
      if (pl.permanent_freeze_delegate?.data?.frozen === true) return held('Core: permanent freeze by the creator (not a listing)', 'uncertain');
      if (td || fd) return held('Core: delegate plugins back to the owner (bought or delisted), not frozen');
      return held('Core: no freeze, no delegate');
    }
    // plugins missing in the DAS answer: DAS "frozen" comes only from FreezeDelegate (reliable); a delegate alone is not
    if (o.frozen === true) return out('locked', 'Core: frozen (DAS, plugins not shown)');
    if (thirdParty) return held(`Core: delegate ${short(delegate)} without plugin details`, 'uncertain');
    return held('Core: not frozen');
  }
  if (standard === 'pnft') {
    // the token account of a pNFT is always frozen: never a signal. Only a third-party delegate needs the Token Record.
    if (thirdParty) return { ...held(`pNFT: delegate ${short(delegate)}, Token Record not read yet`, 'uncertain'), listing: 'check_record' };
    return held('pNFT: no delegate (token account frozen by design)');
  }
  if (thirdParty) base.authority = delegate;
  if (standard === 'nft' || standard === 'compressed') {
    const what = standard === 'nft' ? 'NFT' : 'cNFT';
    if (thirdParty) return out('listed', `${what}: delegate ${short(delegate)}${o.frozen === true ? ' + frozen' : ''} (escrowless listing)`);
    if (o.frozen === true && standard === 'compressed') return out('locked', 'cNFT: frozen');
    if (o.frozen === true) return held('NFT: frozen without a delegate (unclear)', 'uncertain');
    return held(`${what}: no delegate`);
  }
  if (thirdParty || o.frozen === true) return held(`${standard}: ${thirdParty ? `delegate ${short(delegate)}` : 'frozen'} (unknown standard)`, 'uncertain');
  return held(`${standard}: no delegate`);
}

// ---- program addresses (no extra library): ed25519 "is on the curve" + find_program_address, as Solana does it
const ED_P = (1n << 255n) - 19n;
const modp = (x) => ((x % ED_P) + ED_P) % ED_P;
function powmod(b, e) {
  let r = 1n;
  b = modp(b);
  while (e > 0n) {
    if (e & 1n) r = (r * b) % ED_P;
    b = (b * b) % ED_P;
    e >>= 1n;
  }
  return r;
}
const ED_D = modp(-121665n * powmod(121666n, ED_P - 2n));
function isOnCurve(bytes) {
  const b = Buffer.from(bytes);
  b[31] &= 0x7f;
  const y = modp(BigInt(`0x${Buffer.from(b).reverse().toString('hex')}`));
  const y2 = (y * y) % ED_P;
  const x2 = modp((y2 - 1n) * powmod(modp(ED_D * y2 + 1n), ED_P - 2n));
  if (x2 === 0n) return true;
  return powmod(x2, (ED_P - 1n) / 2n) === 1n;
}
function findPda(seeds, programId) {
  const prog = mint().b58decode(programId);
  for (let bump = 255; bump >= 0; bump--) {
    const h = crypto.createHash('sha256');
    for (const s of seeds) h.update(s);
    h.update(Buffer.from([bump])).update(prog).update('ProgramDerivedAddress');
    const d = h.digest();
    if (!isOnCurve(d)) return mint().b58encode(d);
  }
  throw new Error('no program address');
}
const pk = (s) => mint().b58decode(s);
const ataOf = (owner, mintAddr) => findPda([pk(owner), pk(TOKEN_PROGRAM), pk(mintAddr)], ATA_PROGRAM);
const tokenRecordOf = (mintAddr, tokenAccount) => findPda([Buffer.from('metadata'), pk(TOKEN_METADATA_PROGRAM), pk(mintAddr), Buffer.from('token_record'), pk(tokenAccount)], TOKEN_METADATA_PROGRAM);
// Token Record bytes -> 'unlocked' | 'locked' | 'listed' | null (not a Token Record)
function tokenRecordState(buf) {
  if (!buf || buf.length < 3 || buf[0] !== TOKEN_RECORD_KEY) return null;
  return TOKEN_STATES[buf[2]] || null;
}
// pNFTs with a delegate: read their Token Records (one RPC call per 100) and settle listed / locked / held
async function settlePnfts(wallet, list, priority) {
  for (let i = 0; i < list.length; i += 100) {
    const part = list.slice(i, i + 100);
    let values = null;
    try {
      const recs = part.map((x) => tokenRecordOf(x.mint, ataOf(wallet, x.mint)));
      const r = await das('getMultipleAccounts', [recs, { encoding: 'base64' }], priority);
      values = r?.value || null;
    } catch (err) {
      for (const x of part) x.why = `pNFT: delegate ${short(x.delegate)}, Token Record unreadable (${clean(err.message).slice(0, 60)}): counted`;
    }
    part.forEach((x, k) => {
      if (!values) return;
      const v = values[k];
      const state = v?.data?.[0] ? tokenRecordState(Buffer.from(v.data[0], 'base64')) : null;
      if (state === 'listed' || state === 'locked') Object.assign(x, { counts: false, reason: state, listing: state, why: `pNFT: Token Record state ${state === 'listed' ? 'Listed' : 'Locked'} (delegate ${short(x.delegate)})` });
      else if (state === 'unlocked') Object.assign(x, { reason: x.collection ? 'ok' : 'no_collection', listing: 'not_listed', why: `pNFT: delegate ${short(x.delegate)} but Token Record Unlocked` });
      else x.why = `pNFT: delegate ${short(x.delegate)}, no Token Record found: counted`;
    });
  }
  for (const x of list) if (x.listing === 'check_record') x.listing = 'uncertain';
}

// Flex (src/flex.js) registers fn(assets): it gets the DAS data of the counted NFTs of holder-rule collections every
// time a wallet is read, so it can show their image and traits without any extra Helius call. null = nobody listens.
const assetHook = { fn: null };
const onAssets = (fn) => (assetHook.fn = typeof fn === 'function' ? fn : null);
const holdingsCache = new Map(); // wallet -> { at, counts, skipped, found, excluded, uncertain, held, tracked }
const uncertainLogged = new Map(); // wallet -> last log time (one line per wallet per 30 minutes)
// a wallet's holdings per collection. fresh = ignore the 5-minute cache. detail = also return every classified
// NFT (admin "Check a wallet"). Throws when Helius cannot be asked.
//   counts[col]   NFTs that count          skipped[col]  NFTs that do not (listed / locked)
//   found[col]    NFTs of col in the wallet excluded[col] { listed: n, locked: n }   uncertain[col] counted, unclear
//   staked[col]   counted NFTs that are staked (holders-v5)
//   auth[col]     { staked: { address: n }, listed: { address: n }, locked: { address: n } } (for the wording)
async function getHoldings(wallet, { fresh = false, priority = 'refresh', detail = false } = {}) {
  const hit = holdingsCache.get(wallet);
  if (!fresh && !detail && hit && Date.now() - hit.at < HOLDINGS_TTL_MS) return hit;
  const items = [];
  const raw = new Map(); // asset id -> DAS asset (only for the Flex hook below)
  for (let page = 1; page <= DAS_MAX_PAGES; page++) {
    const r = await das('getAssetsByOwner', { ownerAddress: wallet, page, limit: DAS_PAGE }, priority);
    const list = r?.items || [];
    for (const a of list) {
      items.push(classifyAsset(a, wallet));
      if (assetHook.fn && a?.id) raw.set(String(a.id), a);
    }
    if (list.length < DAS_PAGE) break;
  }
  const pending = items.filter((x) => x.listing === 'check_record' && x.collection);
  if (pending.length) await settlePnfts(wallet, pending, priority);
  const counts = {};
  const skipped = {};
  const found = {};
  const excluded = {};
  const uncertain = {};
  const staked = {};
  const auth = {};
  const addAuth = (x, group) => {
    const g = ((auth[x.collection] ||= {})[group] ||= {});
    const k = x.authority || (x.delegated && x.delegate) || '';
    g[k] = (g[k] || 0) + 1;
  };
  const why = new Set();
  // Flex (src/flex.js): the ids of the COUNTED NFTs of every collection that is in a holder rule (any server)
  const tracked = new Set();
  for (const list of rulesCache.byGuild.values()) for (const r of list) tracked.add(String(r.collection));
  const held = {};
  for (const x of items) {
    if (!x.collection || x.reason === 'burnt' || x.reason === 'not_owner') continue;
    found[x.collection] = (found[x.collection] || 0) + 1;
    if (x.counts) {
      counts[x.collection] = (counts[x.collection] || 0) + 1;
      if (tracked.has(x.collection) && x.mint) (held[x.collection] ||= []).push(x.mint);
      if (x.listing === 'staked') {
        staked[x.collection] = (staked[x.collection] || 0) + 1;
        addAuth(x, 'staked');
      }
      if (x.listing === 'uncertain') {
        uncertain[x.collection] = (uncertain[x.collection] || 0) + 1;
        why.add(x.why);
      }
    } else {
      skipped[x.collection] = (skipped[x.collection] || 0) + 1;
      const e = (excluded[x.collection] ||= {});
      e[x.reason] = (e[x.reason] || 0) + 1;
      addAuth(x, x.reason === 'listed' ? 'listed' : 'locked');
    }
  }
  if (why.size && Date.now() - (uncertainLogged.get(wallet) || 0) > LOG_EVERY_MS) {
    uncertainLogged.set(wallet, Date.now());
    if (uncertainLogged.size > 5000) uncertainLogged.delete(uncertainLogged.keys().next().value);
    console.log(`[holders] wallet ${short(wallet)}: ${Object.values(uncertain).reduce((s, n) => s + n, 0)} NFT(s) counted as held, status unclear: ${[...why].slice(0, 2).join('; ').slice(0, 200)}`);
  }
  const out = { at: Date.now(), counts, skipped, found, excluded, uncertain, staked, auth, held, tracked: [...tracked] };
  if (assetHook.fn) {
    try {
      assetHook.fn(Object.values(held).flat().map((id) => raw.get(id)).filter(Boolean));
    } catch (err) {
      console.error(`[holders] flex hook: ${clean(err.message)}`);
    }
  }
  holdingsCache.set(wallet, out);
  if (holdingsCache.size > 20000) holdingsCache.delete(holdingsCache.keys().next().value);
  return detail ? { ...out, items } : out;
}
// every wallet of a member, summed. complete = false when a wallet could not be read (then roles are only ADDED,
// never removed: a Helius problem must never take roles away).
async function countsFor(wallets, { fresh = false, freshWallets = null, priority = 'refresh' } = {}) {
  const counts = {};
  const skipped = {};
  const found = {};
  const excluded = {};
  const uncertain = {};
  const staked = {};
  const auth = {};
  const add = (into, from) => {
    for (const [k, n] of Object.entries(from || {})) into[k] = (into[k] || 0) + n;
  };
  let complete = true;
  let error = '';
  for (const w of wallets) {
    try {
      const h = await getHoldings(w, { fresh: fresh || !!freshWallets?.has(w), priority });
      add(counts, h.counts);
      add(skipped, h.skipped);
      add(found, h.found);
      add(uncertain, h.uncertain);
      add(staked, h.staked);
      for (const [k, e] of Object.entries(h.excluded || {})) add((excluded[k] ||= {}), e);
      for (const [k, groups] of Object.entries(h.auth || {})) for (const [g, m] of Object.entries(groups)) add(((auth[k] ||= {})[g] ||= {}), m);
    } catch (err) {
      const old = holdingsCache.get(w);
      complete = false;
      error = err.message;
      if (old) add(counts, old.counts); // last known (adds only)
    }
  }
  return { counts, skipped, found, excluded, uncertain, staked, auth, complete, error };
}

// ================================================================ rules -> roles
// -> { managed: Set(roleIds of this server's rules), desired: Set, chosen: [rules] }
function desiredRoles(rules, counts, tierMode = 'highest') {
  const managed = new Set(rules.map((r) => String(r.role_id)));
  const matched = rules.filter((r) => (counts[r.collection] || 0) >= Number(r.min_count));
  let chosen = matched;
  if (tierMode !== 'all') {
    const best = new Map(); // collection -> highest min_count reached
    for (const r of matched) best.set(r.collection, Math.max(best.get(r.collection) || 0, Number(r.min_count)));
    chosen = matched.filter((r) => Number(r.min_count) === best.get(r.collection));
  }
  return { managed, desired: new Set(chosen.map((r) => String(r.role_id))), chosen };
}

// why the bot cannot give this role ('' = it can)
function roleProblem(guild, roleId) {
  const me = guild?.members?.me;
  if (!me?.permissions?.has?.(P.ManageRoles)) return 'I need the **Manage Roles** permission (Server Settings > Roles > Vexo).';
  const role = guild.roles?.cache?.get?.(String(roleId));
  if (!role) return `The role ${roleId} no longer exists. Edit or delete that rule.`;
  if (String(role.id) === String(guild.id)) return '@everyone cannot be a holder role.';
  if (role.managed) return `<@&${role.id}> belongs to a bot or an integration, so I cannot give it. Choose another role.`;
  const mine = me.roles?.highest?.position ?? 0;
  if (mine <= (role.position ?? 0)) return `My role is below <@&${role.id}>. Drag the **Vexo** role ABOVE it in Server Settings > Roles.`;
  return '';
}

// add / remove ONLY the managed roles. allowRemove = false when the holdings are incomplete.
async function applyRoles(guild, member, plan, { allowRemove = true, reason = 'Vexo holder verification' } = {}) {
  const out = { added: [], removed: [], problems: [] };
  for (const id of plan.managed) {
    const has = !!member.roles?.cache?.has?.(id);
    const want = plan.desired.has(id);
    if (has === want || (!want && !allowRemove)) continue;
    const problem = roleProblem(guild, id);
    if (problem) {
      out.problems.push(problem);
      continue;
    }
    try {
      if (want) {
        await member.roles.add(id, reason);
        out.added.push(id);
      } else {
        await member.roles.remove(id, reason);
        out.removed.push(id);
      }
    } catch (err) {
      out.problems.push(`<@&${id}>: ${clean(err.message)}`);
    }
  }
  return out;
}

// ---------------------------------------------------------------- logs (this server's logs channel only)
const lastLog = new Map();
async function adminLog(client, guildId, title, lines, { color = 0x3498db, throttleKey = null } = {}) {
  try {
    if (throttleKey) {
      const k = `${guildId}:${throttleKey}`;
      if (Date.now() - (lastLog.get(k) || 0) < LOG_EVERY_MS) return;
      lastLog.set(k, Date.now());
    }
    const id = guilds.logsChannelId(guilds.settings(String(guildId)));
    const ch = await getTextChannel(client, id);
    if (!ch || String(ch.guildId || ch.guild?.id || '') !== String(guildId)) return;
    await ch.send({ embeds: [new EmbedBuilder().setTitle(title).setColor(color).setDescription(lines.filter(Boolean).join('\n').slice(0, 3900)).setTimestamp()], allowedMentions: { parse: [] } });
  } catch (err) {
    console.error('[holders] log:', clean(err.message));
  }
}

// ---------------------------------------------------------------- one member in one server
let clientRef = null;
async function fetchMember(guild, userId) {
  try {
    return guild.members.cache?.get?.(String(userId)) || (await guild.members.fetch(String(userId)));
  } catch {
    return null; // not in this server
  }
}
// -> { status: 'ok' | 'locked' | 'no_rules' | 'not_member' | 'no_wallets' | 'error', added, removed, problems, counts, chosen, complete }
async function syncMember(client, guild, userId, opts = {}) {
  const guildId = String(guild.id);
  if (!plans.hasFeature(guildId, FEATURE)) return { status: 'locked' };
  const rules = await rulesOf(guildId);
  if (!rules.length) return { status: 'no_rules' };
  const member = opts.member || (await fetchMember(guild, userId));
  if (!member) return { status: 'not_member' };
  const wallets = opts.wallets || (await walletsOf(userId));
  const st = await getSettings(guildId);
  const res = wallets.length ? await countsFor(wallets, opts) : { counts: {}, skipped: {}, complete: true, error: '' };
  const plan = desiredRoles(rules, res.counts, st.tier_mode);
  const applied = await applyRoles(guild, member, plan, { allowRemove: res.complete });
  if (applied.problems.length) {
    await adminLog(client, guildId, '🛡️ Holder roles: problem', [...new Set(applied.problems)].slice(0, 5), { color: 0xe67e22, throttleKey: 'roles' });
  }
  if (!res.complete && res.error) {
    console.error(`[holders] guild ${guildId}: holdings incomplete (${clean(res.error)}): roles only added, none removed`);
  }
  return { status: wallets.length ? 'ok' : 'no_wallets', ...applied, counts: res.counts, skipped: res.skipped, found: res.found || {}, excluded: res.excluded || {}, uncertain: res.uncertain || {}, staked: res.staked || {}, auth: res.auth || {}, chosen: plan.chosen, complete: res.complete, error: res.error, wallets };
}
// every server with holder rules where this member is (home server first). Never throws.
async function syncEverywhere(client, userId, opts = {}) {
  const results = [];
  if (!client) return results;
  let by;
  try {
    by = await allRules();
  } catch (err) {
    console.error('[holders] sync:', err.message);
    return results;
  }
  let wallets;
  try {
    wallets = await walletsOf(userId);
  } catch (err) {
    console.error('[holders] sync:', err.message);
    return results;
  }
  const ids = [...by.keys()].sort((a, b) => (guilds.isHome(b) ? 1 : 0) - (guilds.isHome(a) ? 1 : 0));
  for (const gid of ids) {
    if (opts.skipGuild && String(opts.skipGuild) === gid) continue;
    const guild = client.guilds?.cache?.get?.(gid);
    if (!guild) continue;
    try {
      if (opts.onlyAuto && !(await getSettings(gid)).auto_recheck) continue;
      const r = await syncMember(client, guild, userId, { ...opts, wallets });
      results.push({ guildId: gid, ...r });
    } catch (err) {
      console.error(`[holders] sync in guild ${gid}:`, clean(err.message));
      results.push({ guildId: gid, status: 'error', error: err.message });
    }
  }
  return results;
}

// ================================================================ linked wallets in memory (webhook matching)
const linkMap = new Map(); // wallet -> discordId
let linkMapLoaded = false;
async function loadLinkMap() {
  const rows = await allLinks();
  linkMap.clear();
  for (const r of rows) linkMap.set(r.wallet, String(r.discord_id));
  linkMapLoaded = true;
  return linkMap.size;
}

// called by the web page after a verified signature: the wallet is linked. Applies roles in the server where the
// member pressed Verify (awaited, for the page) and, in the background, in every other server.
async function onLinked(discordId, wallet, guildId) {
  linkMap.set(wallet, String(discordId));
  holdingsCache.delete(wallet);
  webhook.dirty = true;
  scheduleWebhookFlush();
  const client = clientRef;
  let result = { status: 'error', error: 'bot not ready' };
  const guild = client?.guilds?.cache?.get?.(String(guildId));
  if (guild) {
    try {
      result = await syncMember(client, guild, discordId, { fresh: true, priority: 'verify' });
    } catch (err) {
      result = { status: 'error', error: err.message };
    }
    const roleNames = (result.chosen || []).map((r) => r.name);
    adminLog(client, String(guildId), '🛡️ Wallet verified', [`<@${discordId}> linked \`${short(wallet)}\``, roleNames.length ? `Tiers: ${roleNames.join(', ')}` : 'No holder tier reached.'], { color: 0x2ecc71 }).catch(() => {});
  }
  syncEverywhere(client, discordId, { skipGuild: guildId, priority: 'verify' }).catch(() => {});
  // for the web page: the names of the roles the member has now (plain text, no ids)
  const roleNames = (result.chosen || []).map((r) => guild?.roles?.cache?.get?.(String(r.role_id))?.name || r.name);
  return { status: result.status, complete: result.complete !== false, roleNames, problems: (result.problems || []).length };
}
async function onUnlinked(discordId, wallet) {
  linkMap.delete(wallet);
  holdingsCache.delete(wallet);
  webhook.dirty = true;
  scheduleWebhookFlush();
}

// ================================================================ Helius webhook (instant updates)
// the Helius webhook API (docs 2026: mainnet.helius-rpc.com; older hosts kept as fallbacks, tried only on HTTP 404)
const WEBHOOK_API = ['https://mainnet.helius-rpc.com/v0/webhooks', 'https://api-mainnet.helius-rpc.com/v0/webhooks', 'https://api.helius.xyz/v0/webhooks'];
const webhook = { id: null, url: '', apiBase: WEBHOOK_API[0], apiConfirmed: false, addresses: new Set(), dirty: false, lastEditAt: 0, editDay: '', edits: 0, timer: null, status: 'off', lastError: '' };
const webhookUrl = (c = cfg()) => `${c.base}/api/holders/webhook`;

async function heliusApi(method, path, body) {
  const c = cfg();
  let lastErr;
  for (const base of [webhook.apiBase, ...WEBHOOK_API.filter((b) => b !== webhook.apiBase)]) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), DAS_TIMEOUT_MS);
    try {
      const res = await fetch(`${base}${path}?api-key=${encodeURIComponent(c.key)}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: ctrl.signal });
      if (res.status === 404 && !webhook.apiConfirmed) throw Object.assign(new Error(`webhook API ${method}: HTTP 404`), { tryNext: true });
      const text = await res.text();
      if (!res.ok) throw new Error(`webhook API ${method}: HTTP ${res.status} ${clean(text).slice(0, 160)}`);
      webhook.apiBase = base;
      webhook.apiConfirmed = true;
      return text ? JSON.parse(text) : null;
    } catch (err) {
      lastErr = err;
      if (!err.tryNext) break;
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(clean(lastErr?.name === 'AbortError' ? 'webhook API: timeout' : lastErr?.message));
}
const webhookBody = (c, addresses) => ({ webhookURL: webhookUrl(c), transactionTypes: ['ANY'], accountAddresses: [...addresses], webhookType: 'raw', authHeader: c.webhookSecret });

// startup: find OUR webhook (by its URL) or create it; make its address list = the linked wallets. Edits cost 100
// credits, so it is only edited when the lists differ.
async function setupWebhook() {
  const c = cfg();
  if (offReason(c) || !c.realtime) {
    webhook.status = c.realtime ? 'off' : 'disabled';
    return webhook.status;
  }
  try {
    if (!linkMapLoaded) await loadLinkMap();
    const list = await heliusApi('GET', '');
    const mine = (Array.isArray(list) ? list : []).find((w) => String(w.webhookURL || '') === webhookUrl(c));
    const want = new Set(linkMap.keys());
    if (mine) {
      webhook.id = mine.webhookID;
      webhook.addresses = new Set(mine.accountAddresses || []);
      const same = want.size === webhook.addresses.size && [...want].every((a) => webhook.addresses.has(a)) && mine.webhookType === 'raw' && mine.authHeader === c.webhookSecret;
      webhook.dirty = !same;
    } else if (want.size) {
      const made = await heliusApi('POST', '', webhookBody(c, want));
      webhook.id = made?.webhookID || null;
      webhook.addresses = want;
      countEdit();
      webhook.dirty = false;
    } else {
      webhook.dirty = false; // nothing linked yet: created with the first wallet
    }
    webhook.status = 'on';
    webhook.lastError = '';
    if (webhook.dirty) await flushWebhook(true);
  } catch (err) {
    webhook.status = 'error';
    webhook.lastError = clean(err.message);
    console.error(`[holders] webhook setup: ${webhook.lastError} (instant updates off; the safety re-check runs more often)`);
  }
  return webhook.status;
}
function countEdit() {
  const day = new Date().toISOString().slice(0, 10);
  if (webhook.editDay !== day) {
    webhook.editDay = day;
    webhook.edits = 0;
  }
  webhook.edits++;
  webhook.lastEditAt = Date.now();
}
function editAllowed() {
  const day = new Date().toISOString().slice(0, 10);
  if (webhook.editDay !== day) return true;
  return webhook.edits < WEBHOOK_EDITS_PER_DAY;
}
// push the current address list to Helius (batched)
async function flushWebhook(force = false) {
  const c = cfg();
  if (!webhook.dirty || offReason(c) || !c.realtime || !claims.isActive?.()) return false;
  if (!force && Date.now() - webhook.lastEditAt < WEBHOOK_EDIT_GAP_MS) return false;
  if (!editAllowed()) return false;
  const want = new Set(linkMap.keys());
  try {
    if (!webhook.id) {
      if (!want.size) {
        webhook.dirty = false;
        return false;
      }
      const made = await heliusApi('POST', '', webhookBody(c, want));
      webhook.id = made?.webhookID || null;
    } else if (!want.size) {
      await heliusApi('DELETE', `/${encodeURIComponent(webhook.id)}`);
      webhook.id = null;
    } else {
      await heliusApi('PUT', `/${encodeURIComponent(webhook.id)}`, webhookBody(c, want));
    }
    countEdit();
    webhook.addresses = want;
    webhook.dirty = false;
    webhook.status = 'on';
    webhook.lastError = '';
    return true;
  } catch (err) {
    countEdit(); // a failed edit may still have cost credits: it counts
    webhook.lastError = clean(err.message);
    console.error(`[holders] webhook update: ${webhook.lastError}`);
    return false;
  }
}
function scheduleWebhookFlush() {
  if (webhook.timer || !cfg().realtime) return;
  const wait = Math.max(5000, WEBHOOK_EDIT_GAP_MS - (Date.now() - webhook.lastEditAt));
  webhook.timer = setTimeout(async () => {
    webhook.timer = null;
    await flushWebhook().catch(() => {});
    if (webhook.dirty) scheduleWebhookFlush(); // still not sent (gap / daily cap): try again later
  }, wait);
  webhook.timer.unref?.();
}

// ---------------------------------------------------------------- webhook events
const seenSigs = new Set();
const pendingUsers = new Map(); // discordId -> { timer, wallets: Set }
const lastWalletCheck = new Map(); // wallet -> time of the last webhook re-check
const keyOf = (k) => (typeof k === 'string' ? k : k?.pubkey || '');
// every address in a raw transaction + whether it touches NFTs
function txInfo(tx) {
  const msg = tx?.transaction?.message || {};
  const meta = tx?.meta || {};
  const addrs = new Set();
  for (const k of msg.accountKeys || []) addrs.add(keyOf(k));
  for (const k of meta.loadedAddresses?.writable || []) addrs.add(k);
  for (const k of meta.loadedAddresses?.readonly || []) addrs.add(k);
  const bal = [...(meta.preTokenBalances || []), ...(meta.postTokenBalances || [])];
  for (const b of bal) if (b?.owner) addrs.add(b.owner);
  let nft = bal.some((b) => Number(b?.uiTokenAmount?.decimals) === 0);
  if (!nft) for (const a of addrs) if (NFT_PROGRAMS.has(a)) nft = true;
  return { signature: tx?.transaction?.signatures?.[0] || tx?.signature || '', addresses: addrs, nft };
}
// the webhook body (already authenticated) -> { txs, matched } ; the re-checks run a few seconds later
function handleWebhook(body) {
  const txs = Array.isArray(body) ? body : body ? [body] : [];
  let matched = 0;
  for (const tx of txs.slice(0, 500)) {
    const info = txInfo(tx);
    if (info.signature) {
      if (seenSigs.has(info.signature)) continue; // Helius retries: handled once
      seenSigs.add(info.signature);
      if (seenSigs.size > 10000) seenSigs.delete(seenSigs.values().next().value);
    }
    if (!info.nft) continue;
    for (const a of info.addresses) {
      const owner = linkMap.get(a);
      if (!owner) continue;
      matched++;
      holdingsCache.delete(a);
      queueUser(owner, a);
    }
  }
  return { txs: txs.length, matched };
}
function queueUser(discordId, wallet) {
  let p = pendingUsers.get(discordId);
  if (!p) {
    p = { timer: null, wallets: new Set() };
    pendingUsers.set(discordId, p);
  }
  p.wallets.add(wallet);
  if (p.timer) clearTimeout(p.timer); // debounce: a burst of transactions = one re-check
  p.timer = setTimeout(() => runQueued(discordId), T.debounceMs);
  p.timer.unref?.();
}
async function runQueued(discordId) {
  const p = pendingUsers.get(discordId);
  pendingUsers.delete(discordId);
  if (!p) return;
  const now = Date.now();
  const fresh = new Set([...p.wallets].filter((w) => now - (lastWalletCheck.get(w) || 0) >= T.walletGapMs));
  for (const w of fresh) lastWalletCheck.set(w, now);
  try {
    await syncEverywhere(clientRef, discordId, { freshWallets: fresh, priority: 'webhook' });
  } catch (err) {
    console.error('[holders] webhook re-check:', clean(err.message));
  }
}

// ================================================================ safety re-check (slow, capped, home first)
const lastUserCheck = new Map();
let recheckTimer = null;
let recheckRunning = false;
async function recheckRun() {
  if (recheckRunning || !clientRef || offReason() || !claims.isActive?.()) return { checked: 0 };
  recheckRunning = true;
  let checked = 0;
  try {
    if (!linkMapLoaded) await loadLinkMap();
    const after = webhook.status === 'on' ? T.recheckAfterMs : T.recheckAfterNoHookMs;
    const users = [...new Set(linkMap.values())].filter((u) => Date.now() - (lastUserCheck.get(u) || 0) >= after);
    const home = clientRef.guilds?.cache?.get?.(guilds.homeId());
    users.sort((a, b) => (home?.members?.cache?.has?.(b) ? 1 : 0) - (home?.members?.cache?.has?.(a) ? 1 : 0));
    for (const u of users.slice(0, RECHECK_PER_RUN)) {
      lastUserCheck.set(u, Date.now());
      const r = await syncEverywhere(clientRef, u, { onlyAuto: true, priority: 'recheck' });
      checked++;
      if (r.some((x) => /budget/.test(String(x.error || '')))) break; // the re-check's share of the budget is used up
      await new Promise((res) => setTimeout(res, T.recheckGapMs + Math.floor(Math.random() * 1000)));
    }
  } catch (err) {
    console.error('[holders] safety re-check:', clean(err.message));
  } finally {
    recheckRunning = false;
  }
  return { checked };
}
function scheduleRecheck() {
  const jitter = Math.floor(Math.random() * 5 * 60 * 1000);
  recheckTimer = setTimeout(async () => {
    await recheckRun().catch(() => {});
    supabase.rpc('holder_prune_nonces', {}).then(() => {}, () => {});
    if (recheckTimer) scheduleRecheck();
  }, RECHECK_TICK_MS + jitter);
  recheckTimer.unref?.();
}

// ================================================================ the member panel
function rulesText(guildId, rules) {
  if (!rules.length) return '*The team has not set up holder roles yet.*';
  return rules
    .slice(0, 25)
    .map((r) => `• **${oneLine(r.name, 40)}**: ${r.min_count}+ ${oneLine(r.collection_name || short(r.collection), 40)} → <@&${r.role_id}>`)
    .join('\n');
}
function panelPayload(guildId, rules) {
  const c = cfg();
  const embed = new EmbedBuilder()
    .setTitle('🛡️ Holder Verification')
    .setColor(BRAND)
    .setDescription(
      [
        'Hold our NFTs? Link your Solana wallet **once** and get your holder roles automatically.',
        '',
        '**How it works**',
        '1. Press **Verify Holder**: you get a private one-time link (valid 10 minutes).',
        '2. Connect your wallet on the page and **sign a message**. It is free: **not a transaction**, no fee, no access to your funds.',
        '3. Your roles are given right away. Your wallet stays linked in every server that uses Vexo: there, just press **Refresh Roles**.',
        '',
        '**Roles**',
        rulesText(guildId, rules),
        '',
        'NFTs that are **listed for sale** do not count. Roles update by themselves when you buy, sell, list, delist or move NFTs. You can link several wallets: they are added together.',
        '',
        `🔒 Vexo never asks for your seed phrase or for a transaction.${c.domain ? ` The link always opens on **${c.domain}**.` : ''}`,
      ].join('\n').slice(0, 4000)
    );
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('hv:verify').setLabel('Verify Holder').setEmoji('🛡️').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('hv:refresh').setLabel('Refresh Roles').setEmoji('🔄').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('hv:wallets').setLabel('My Wallets').setEmoji('👛').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('hv:admin').setLabel('Admin').setEmoji('⚙️').setStyle(ButtonStyle.Secondary)
  );
  return { embeds: [embed], components: [row], allowedMentions: { parse: [] } };
}

const isGone = (err) => [10003, 10008].includes(err?.code) || /Unknown (Message|Channel)/i.test(String(err?.message));
const panelLocks = new Map();
// post or update this server's panel (never two). -> { status: 'posted'|'updated'|'moved'|'no_channel'|'locked'|'error', channelId, error }
async function ensurePanel(client, guild) {
  const guildId = String(guild.id);
  if (!plans.hasFeature(guildId, FEATURE)) return { status: 'locked' };
  const prev = panelLocks.get(guildId) || Promise.resolve();
  const run = prev.catch(() => {}).then(async () => {
    try {
      const channelId = guilds.getFeatureChannel(guilds.settings(guildId), 'holder');
      if (!channelId) return { status: 'no_channel' };
      const ch = await getTextChannel(client, channelId);
      if (!ch || String(ch.guildId || ch.guild?.id || '') !== guildId) return { status: 'error', error: `I cannot find <#${channelId}> in this server. Choose the holder verification channel again in /setup.` };
      const me = guild.members?.me;
      const perms = me && ch.permissionsFor ? ch.permissionsFor(me) : null;
      if (perms && !perms.has([P.ViewChannel, P.SendMessages, P.EmbedLinks])) return { status: 'error', error: `I need **View Channel, Send Messages, Embed Links** in <#${channelId}>.` };
      const [st, rules] = await Promise.all([getSettings(guildId), rulesOf(guildId, true)]);
      const payload = panelPayload(guildId, rules);
      let old = null;
      if (st.panel_message_id && st.channel_id) {
        const oldCh = String(st.channel_id) === String(ch.id) ? ch : await getTextChannel(client, st.channel_id);
        if (oldCh) {
          try {
            old = await oldCh.messages.fetch(st.panel_message_id);
          } catch (err) {
            if (!isGone(err)) throw err; // Discord did not answer: never post a second panel
          }
        }
      }
      if (old && String(st.channel_id) === String(ch.id)) {
        try {
          await old.edit(payload);
          return { status: 'updated', channelId: String(ch.id) };
        } catch (err) {
          if (!isGone(err)) throw err;
          old = null;
        }
      }
      const msg = await ch.send(payload);
      await saveSettings(guildId, { channel_id: String(ch.id), panel_message_id: String(msg.id) });
      if (old) await Promise.resolve(old.delete?.()).catch(() => {});
      return { status: old ? 'moved' : 'posted', channelId: String(ch.id) };
    } catch (err) {
      console.error(`[holders] panel in guild ${guildId}: ${clean(err.message)}`);
      return { status: 'error', error: clean(err.message) };
    }
  });
  panelLocks.set(guildId, run);
  run.finally(() => panelLocks.get(guildId) === run && panelLocks.delete(guildId));
  return run;
}
function panelNote(r) {
  if (!r) return '';
  if (r.status === 'locked') return plans.lockedText(true);
  if (r.status === 'error') return `⚠️ Holder panel: ${r.error}`;
  if (r.status === 'no_channel') return 'Holder panel: no channel set (choose it in /setup).';
  return `✅ Holder verification panel ${r.status === 'updated' ? 'updated' : r.status === 'moved' ? 'moved' : 'posted'} in <#${r.channelId}>.`;
}
// /setup summary line
async function setupLine(guildId) {
  try {
    const id = guilds.getFeatureChannel(guilds.settings(String(guildId)), 'holder');
    const off = offReason();
    let n = '?';
    try {
      n = (await rulesOf(guildId)).length;
    } catch {
      n = '? (run supabase/migration_holders.sql)';
    }
    const locked = !plans.hasFeature(String(guildId), FEATURE);
    // holders-v5: the HΛVØCZ home server shows whether staked NFTs count
    const nStake = new Set([...BUILTIN_STAKING_AUTHORITIES, ...stakingAuthorities()]).size;
    const stakeHint = !guilds.isHome(String(guildId)) ? '' : nStake ? ` · staked NFTs count (${nStake} staking authorit${nStake === 1 ? 'y' : 'ies'}${stakingAuthorities().size ? '' : ', built in'})` : '\n-# staking authority not set: staked NFTs are not counted';
    return `Holder verification: ${id ? `<#${id}>` : '*not set*'} · ${n} rule(s) · ${off ? `⚠️ off: ${off}` : locked ? '⭐ premium' : '🟢 on'}${!off && webhook.status === 'on' ? ' · instant updates on' : ''}${stakeHint}`;
  } catch (err) {
    return `Holder verification: ⚠️ ${clean(err.message)}`;
  }
}

// ================================================================ admin panel
const isAdmin = (interaction) => !!interaction.memberPermissions?.has?.(P.ManageGuild) || !!interaction.memberPermissions?.has?.(P.Administrator);
const maxRules = (guildId) => (guilds.isHome(guildId) ? Infinity : MAX_RULES_CUSTOMER);

async function adminPayload(guild, note = '') {
  const guildId = String(guild.id);
  const off = offReason();
  let rules = [];
  let st = { ...DEFAULT_SETTINGS };
  let dbError = '';
  try {
    [rules, st] = await Promise.all([rulesOf(guildId, true), getSettings(guildId)]);
  } catch (err) {
    dbError = err.message;
  }
  const lim = maxRules(guildId);
  const lines = [
    off ? `⚠️ **Off:** ${off}. Add it in Render > Environment, then restart.` : `🟢 **On.** Verify page: ${cfg().base}/verify`,
    `Instant updates (Helius webhook): **${webhook.status === 'on' ? 'on' : webhook.status === 'disabled' ? 'off (HOLDER_REALTIME=off)' : webhook.status === 'error' ? `not working: ${webhook.lastError || 'see logs'}` : 'off'}**`,
    `**Tier mode:** ${st.tier_mode === 'all' ? 'all matching roles' : 'highest tier only per collection (lower tiers removed)'}`,
    `**Automatic safety re-check:** ${st.auto_recheck ? 'on' : 'off'}`,
    '',
    `**Rules** (${rules.length}${lim === Infinity ? '' : ` of ${lim}`}):`,
    rules.length ? rules.map((r, i) => `${i + 1}. **${oneLine(r.name, 40)}**: ${r.min_count}+ of ${oneLine(r.collection_name || '', 40)} \`${short(r.collection)}\` → <@&${r.role_id}>`).join('\n') : '*No rules yet: press **Add rule**.*',
    dbError ? `\n⚠️ ${dbError}` : '',
    note ? `\n${note}` : '',
  ];
  const embed = new EmbedBuilder().setTitle('⚙️ Holder verification · admin').setColor(0x34495e).setDescription(lines.filter((x) => x !== null).join('\n').slice(0, 4000));
  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('hv:a:add').setLabel('Add rule').setEmoji('➕').setStyle(ButtonStyle.Success).setDisabled(rules.length >= lim || !!dbError),
    new ButtonBuilder().setCustomId('hv:a:edit').setLabel('Edit rule').setEmoji('✏️').setStyle(ButtonStyle.Primary).setDisabled(!rules.length),
    new ButtonBuilder().setCustomId('hv:a:del').setLabel('Delete rule').setEmoji('🗑️').setStyle(ButtonStyle.Danger).setDisabled(!rules.length),
    new ButtonBuilder().setCustomId('hv:a:check').setLabel('Check a wallet').setEmoji('🔎').setStyle(ButtonStyle.Secondary).setDisabled(!!off)
  );
  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('hv:a:tier').setLabel(st.tier_mode === 'all' ? 'Tier mode: all roles' : 'Tier mode: highest only').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('hv:a:auto').setLabel(st.auto_recheck ? 'Auto re-check: on' : 'Auto re-check: off').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('hv:a:post').setLabel('Post / refresh panel').setEmoji('📌').setStyle(ButtonStyle.Secondary)
  );
  return { embeds: [embed], components: [row1, row2], allowedMentions: { parse: [] } };
}
// from the panel's Admin button or the /setup button: a private admin panel
async function openAdmin(interaction) {
  if (!isAdmin(interaction)) return interaction.reply(eph('Only members with **Manage Server** or **Administrator** can change holder verification.'));
  if (!plans.hasFeature(interaction.guildId, FEATURE)) return interaction.reply(eph(plans.lockedText(true)));
  return interaction.reply({ ...(await adminPayload(interaction.guild)), flags: MessageFlags.Ephemeral });
}

// admin "Check a wallet": one line per NFT of the rule collections (not counted first), as many as fit
const STD_LABEL = { core: 'Core', pnft: 'pNFT', nft: 'NFT', compressed: 'cNFT' };
function breakdownLine(x) {
  const mark = !x.counts ? '❌' : x.listing === 'uncertain' ? '⚠️' : x.listing === 'staked' ? '🔒' : '✅';
  const state = { not_listed: 'not listed', staked: 'STAKED', listed: 'LISTED', locked: 'LOCKED', uncertain: 'unclear', escrow: 'escrow' }[x.listing] || x.listing;
  const deleg = x.delegated ? `yes ${short(x.delegate) || ''}`.trim() : 'no';
  return `${mark} \`${short(x.mint)}\` ${STD_LABEL[x.standard] || x.standard} · frozen ${x.frozen ? 'yes' : 'no'} · delegated ${deleg} · ${state} · ${x.counts ? 'counted' : 'NOT counted'}: ${oneLine(x.why, 90)}`;
}
function breakdownEmbed(items, cols) {
  const want = new Set(cols);
  const mine = items.filter((x) => x.collection && (!want.size || want.has(x.collection)) && x.reason !== 'burnt' && x.reason !== 'not_owner');
  // holders-v5: three groups, not counted first
  const group = (x) => (!x.counts ? 0 : x.listing === 'staked' ? 1 : 2);
  const rank = (x) => group(x) * 2 + (x.listing === 'uncertain' ? 0 : 1);
  mine.sort((a, b) => rank(a) - rank(b));
  const titles = ['**❌ Not counted (listed / locked by another authority)**', '**🔒 Counted (staked)**', '**✅ Counted (free)**'];
  const lines = [];
  let size = 0;
  let lastGroup = -1;
  for (const x of mine) {
    const g = group(x);
    const l = g !== lastGroup ? `${lastGroup === -1 ? '' : '\n'}${titles[g]} (${mine.filter((y) => group(y) === g).length})\n${breakdownLine(x)}` : breakdownLine(x);
    lastGroup = g;
    if (size + l.length + 1 > 3700) break;
    lines.push(l);
    size += l.length + 1;
  }
  const rest = mine.length - lines.length;
  if (rest > 0) lines.push(`… and ${rest} more, not shown (the list starts with the ones that do not count)`);
  if (!mine.length) lines.push('No NFT of the rule collections in this wallet.');
  return new EmbedBuilder().setTitle(`Per-NFT breakdown (${mine.length})`).setColor(0x34495e).setDescription(lines.join('\n').slice(0, 4000)).setFooter({ text: '✅ counted (free) · 🔒 counted (staked) · ⚠️ counted, status unclear (logged) · ❌ not counted' });
}

// rule drafts between the modal and the role menu (in memory, 15 minutes)
const drafts = new Map();
function saveDraft(d) {
  const id = crypto.randomBytes(6).toString('hex');
  drafts.set(id, { ...d, at: Date.now() });
  for (const [k, v] of drafts) if (Date.now() - v.at > 15 * 60 * 1000) drafts.delete(k);
  return id;
}

function ruleModal(customId, title, r = {}, guildId = '') {
  const input = (id, label, value, { required = true, max = 44, style = TextInputStyle.Short, placeholder = '' } = {}) => {
    const t = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(required).setMaxLength(max);
    if (value) t.setValue(String(value).slice(0, max));
    if (placeholder) t.setPlaceholder(placeholder);
    return new ActionRowBuilder().addComponents(t);
  };
  const defCollection = r.collection || (guilds.isHome(guildId) ? mint().DEFAULT_COLLECTION : '');
  return new ModalBuilder()
    .setCustomId(customId)
    .setTitle(title)
    .addComponents(
      input('name', 'Rule name (e.g. Holder, Whale, OG)', r.name || '', { max: 40 }),
      input('collection', 'Collection address (on-chain)', defCollection, { placeholder: 'The verified collection address' }),
      input('min', 'Minimum NFTs held', r.min_count ? String(r.min_count) : '1', { max: 6 }),
      input('newrole', 'New role name (empty = pick existing role)', '', { required: false, max: 80 }),
      input('color', 'New role colour (hex, e.g. #E11D48)', '', { required: false, max: 7 })
    );
}

// validate a collection with DAS -> { name } | { error }
async function checkCollection(address) {
  if (!isAddress(address)) return { error: 'That is not a valid Solana address. Paste the **on-chain collection address** (not the Magic Eden name).' };
  let a;
  try {
    a = await das('getAsset', { id: address }, 'admin');
  } catch (err) {
    return { error: /not found|invalid/i.test(err.message) ? 'I could not find that address on-chain as an NFT collection.' : `I could not check it right now (${clean(err.message)}). Try again in a minute.` };
  }
  if (!a) return { error: 'I could not find that address on-chain as an NFT collection.' };
  const parent = (a.grouping || []).find((g) => g.group_key === 'collection')?.group_value;
  if (a.interface !== 'MplCoreCollection' && parent && parent !== address) return { error: `That address is ONE NFT, not the collection. Its collection is \`${parent}\`: use that address.` };
  const name = oneLine(a.content?.metadata?.name || a.content?.metadata?.symbol || '', 60) || short(address);
  return { name };
}

// modal values -> { draft } | { error }
async function draftFromModal(interaction, ruleId = null) {
  const f = (k) => String(interaction.fields.getTextInputValue(k) || '').trim();
  const name = oneLine(f('name'), 40);
  const collection = f('collection');
  const min = Math.floor(Number(f('min')));
  if (!name) return { error: 'Please give the rule a name.' };
  if (!Number.isFinite(min) || min < 1 || min > 100000) return { error: 'Minimum NFTs must be a whole number from 1 to 100000.' };
  const col = await checkCollection(collection);
  if (col.error) return { error: col.error };
  const newRole = oneLine(f('newrole'), 80);
  const colorRaw = f('color');
  let color = null;
  if (colorRaw) {
    const m = colorRaw.match(COLOR_RE);
    if (!m) return { error: 'The colour must be a hex code like #E11D48.' };
    color = parseInt(m[1], 16);
  }
  return { draft: { guildId: String(interaction.guildId), userId: interaction.user.id, ruleId, name, collection, collectionName: col.name, min, newRole, color } };
}

async function saveRule(interaction, d, roleId) {
  const row = { guild_id: d.guildId, name: d.name, collection: d.collection, collection_name: d.collectionName, min_count: d.min, role_id: String(roleId), updated_at: new Date().toISOString() };
  if (d.ruleId) {
    const { error } = await supabase.from('holder_rules').update(row).eq('id', d.ruleId).eq('guild_id', d.guildId);
    check(error, 'rule update');
  } else {
    const count = (await rulesOf(d.guildId, true)).length;
    if (count >= maxRules(d.guildId)) throw new Error(`This server can have at most ${MAX_RULES_CUSTOMER} holder rules.`);
    const { error } = await supabase.from('holder_rules').insert({ ...row, created_by: interaction.user.id });
    check(error, 'rule save');
  }
  dropRules();
  adminLog(interaction.client, d.guildId, '🛡️ Holder rule saved', [`**${d.name}**: ${d.min}+ ${d.collectionName} \`${short(d.collection)}\` → <@&${roleId}> by <@${interaction.user.id}>`]).catch(() => {});
  await ensurePanel(interaction.client, interaction.guild).catch(() => {});
}

async function createRole(guild, name, color) {
  const problem = guild.members?.me?.permissions?.has?.(P.ManageRoles) ? '' : 'I need the **Manage Roles** permission to create a role.';
  if (problem) return { error: problem };
  try {
    const role = await guild.roles.create({ name, ...(color != null ? { colors: { primaryColor: color } } : {}), mentionable: false, hoist: false, reason: 'Vexo holder verification rule' });
    return { role };
  } catch (err) {
    return { error: `I could not create the role: ${clean(err.message)}` };
  }
}

function roleMenu(draftId, keep = false) {
  const rows = [new ActionRowBuilder().addComponents(new RoleSelectMenuBuilder().setCustomId(`hv:a:role:${draftId}`).setMinValues(1).setMaxValues(1).setPlaceholder('Choose the role for this rule'))];
  if (keep) rows.push(new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`hv:a:keep:${draftId}`).setLabel('Keep the current role').setStyle(ButtonStyle.Secondary)));
  return rows;
}

async function handleAdmin(interaction, parts) {
  if (!isAdmin(interaction)) return interaction.reply(eph('Only members with **Manage Server** or **Administrator** can do this.'));
  const guild = interaction.guild;
  const guildId = String(interaction.guildId);
  const [, , action, arg] = parts;
  const refresh = async (note) => interaction.update(await adminPayload(guild, note));

  if (action === 'add') {
    const rules = await rulesOf(guildId, true);
    if (rules.length >= maxRules(guildId)) return interaction.reply(eph(`This server can have at most ${MAX_RULES_CUSTOMER} holder rules. Delete one first.`));
    return interaction.showModal(ruleModal('hv:m:add', 'Add a holder rule', {}, guildId));
  }
  if (action === 'edit' || action === 'del') {
    const rules = (await rulesOf(guildId, true)).slice(0, 25);
    if (!rules.length) return refresh('No rules yet.');
    const menu = new StringSelectMenuBuilder().setCustomId(action === 'edit' ? 'hv:a:editpick' : 'hv:a:delpick').setPlaceholder(action === 'edit' ? 'Choose the rule to edit' : 'Choose the rule to DELETE').addOptions(...rules.map((r) => ({ label: `${r.name}: ${r.min_count}+ ${r.collection_name || short(r.collection)}`.slice(0, 100), value: String(r.id) })));
    return interaction.reply({ ...eph(action === 'edit' ? 'Which rule?' : 'Which rule should be deleted? (Members keep the role; it is just no longer managed by Vexo.)'), components: [new ActionRowBuilder().addComponents(menu)] });
  }
  if (action === 'editpick') {
    const r = (await rulesOf(guildId, true)).find((x) => String(x.id) === String(interaction.values[0]));
    if (!r) return interaction.update({ content: 'That rule no longer exists.', components: [] });
    return interaction.showModal(ruleModal(`hv:m:edit:${r.id}`, 'Edit holder rule', r, guildId));
  }
  if (action === 'delpick') {
    const r = (await rulesOf(guildId, true)).find((x) => String(x.id) === String(interaction.values[0]));
    if (!r) return interaction.update({ content: 'That rule no longer exists.', components: [] });
    const { error } = await supabase.from('holder_rules').delete().eq('id', r.id).eq('guild_id', guildId);
    check(error, 'rule delete');
    dropRules();
    adminLog(interaction.client, guildId, '🛡️ Holder rule deleted', [`**${r.name}** (<@&${r.role_id}>) by <@${interaction.user.id}>`]).catch(() => {});
    await ensurePanel(interaction.client, guild).catch(() => {});
    return interaction.update({ content: `✅ Rule **${r.name}** deleted. Members keep <@&${r.role_id}>; Vexo no longer manages it.`, components: [], allowedMentions: { parse: [] } });
  }
  if (action === 'tier') {
    const st = await getSettings(guildId);
    await saveSettings(guildId, { tier_mode: st.tier_mode === 'all' ? 'highest' : 'all' });
    return refresh(`✅ Tier mode changed. Members get the new mode at their next check (Refresh Roles, a wallet change or the safety re-check).`);
  }
  if (action === 'auto') {
    const st = await getSettings(guildId);
    await saveSettings(guildId, { auto_recheck: !st.auto_recheck });
    return refresh(`✅ Automatic safety re-check ${st.auto_recheck ? 'off' : 'on'}.`);
  }
  if (action === 'post') {
    await interaction.deferUpdate();
    const r = await ensurePanel(interaction.client, guild);
    return interaction.editReply(await adminPayload(guild, panelNote(r)));
  }
  if (action === 'check') {
    const t = new TextInputBuilder().setCustomId('wallet').setLabel('Solana wallet address').setStyle(TextInputStyle.Short).setRequired(true).setMinLength(32).setMaxLength(44);
    return interaction.showModal(new ModalBuilder().setCustomId('hv:m:check').setTitle('Check a wallet (nothing is assigned)').addComponents(new ActionRowBuilder().addComponents(t)));
  }
  if (action === 'role' || action === 'keep') {
    const d = drafts.get(arg);
    if (!d || d.guildId !== guildId || d.userId !== interaction.user.id) return interaction.update({ content: 'This form expired. Press **Add rule** / **Edit rule** again.', components: [] });
    const roleId = action === 'keep' ? d.currentRoleId : interaction.values[0];
    const problem = roleProblem(guild, roleId);
    if (problem) return interaction.update({ content: `⚠️ ${problem}\nChoose another role, or fix it and choose again.`, components: roleMenu(arg, !!d.currentRoleId), allowedMentions: { parse: [] } });
    try {
      await saveRule(interaction, d, roleId);
    } catch (err) {
      return interaction.update({ content: `⚠️ ${clean(err.message)}`, components: [] });
    }
    drafts.delete(arg);
    return interaction.update({ content: `✅ Rule **${d.name}** saved: ${d.min}+ **${d.collectionName}** → <@&${roleId}>. The panel was updated.`, components: [], allowedMentions: { parse: [] } });
  }
  return refresh();
}

async function handleModal(interaction, parts) {
  if (!isAdmin(interaction)) return interaction.reply(eph('Only members with **Manage Server** or **Administrator** can do this.'));
  const guild = interaction.guild;
  const [, , kind, arg] = parts;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  if (kind === 'check') {
    const wallet = String(interaction.fields.getTextInputValue('wallet') || '').trim();
    if (!isAddress(wallet)) return interaction.editReply(eph('That is not a valid Solana wallet address.'));
    const rules = await rulesOf(interaction.guildId, true);
    let h;
    try {
      h = await getHoldings(wallet, { fresh: true, priority: 'admin', detail: true });
    } catch (err) {
      return interaction.editReply(eph(`⚠️ I could not read that wallet right now: ${clean(err.message)}`));
    }
    const st = await getSettings(interaction.guildId);
    const plan = desiredRoles(rules, h.counts, st.tier_mode);
    const cols = [...new Set(rules.map((r) => r.collection))];
    const lines = cols.map((col) => collectionLine(rules, col, h));
    const owner = await ownerOf(wallet).catch(() => null);
    const content = [`🔎 \`${wallet}\` (check only, nothing was assigned)`, owner ? `Linked to: <@${owner}>` : 'Not linked to any Discord account.', ...lines, '', plan.chosen.length ? `Would get: ${plan.chosen.map((r) => `<@&${r.role_id}> (${r.name})`).join(', ')}` : 'Would get: **no holder role**.'].join('\n');
    return interaction.editReply({ ...eph(content), embeds: [breakdownEmbed(h.items || [], cols)] });
  }
  const ruleId = kind === 'edit' ? Number(arg) : null;
  let current = null;
  if (ruleId) {
    current = (await rulesOf(interaction.guildId, true)).find((r) => Number(r.id) === ruleId);
    if (!current) return interaction.editReply(eph('That rule no longer exists.'));
  } else if ((await rulesOf(interaction.guildId, true)).length >= maxRules(interaction.guildId)) {
    return interaction.editReply(eph(`This server can have at most ${MAX_RULES_CUSTOMER} holder rules.`));
  }
  const res = await draftFromModal(interaction, ruleId);
  if (res.error) return interaction.editReply(eph(`⚠️ ${res.error}`));
  const d = res.draft;
  if (d.newRole) {
    const made = await createRole(guild, d.newRole, d.color);
    if (made.error) return interaction.editReply(eph(`⚠️ ${made.error}`));
    try {
      await saveRule(interaction, d, made.role.id);
    } catch (err) {
      return interaction.editReply(eph(`⚠️ ${clean(err.message)}`));
    }
    return interaction.editReply(eph(`✅ Created <@&${made.role.id}> and saved rule **${d.name}**: ${d.min}+ **${d.collectionName}**. The panel was updated.`));
  }
  const id = saveDraft({ ...d, currentRoleId: current ? String(current.role_id) : null });
  return interaction.editReply({ ...eph(`Collection found: **${d.collectionName}**. Now choose the role for **${d.name}** (${d.min}+).${current ? ' Or keep the current role.' : ''}\nMy role must be ABOVE the role you choose.`), components: roleMenu(id, !!current) });
}

// ================================================================ member buttons
const refreshPresses = new Map();
function cooldownLeft(userId, now = Date.now()) {
  const last = refreshPresses.get(userId) || 0;
  return Math.max(0, REFRESH_COOLDOWN_MS - (now - last));
}
const verifyRow = () => new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('hv:verify').setLabel('Verify Holder').setEmoji('🛡️').setStyle(ButtonStyle.Success));

// holders-v5: three groups per collection (a member with no NFT of it gets the first line only):
//   **Havocz**: 18 found · **17 counted**
//   ✅ Counted (free): **2**: in the wallet, not frozen
//   🔒 Counted (staked): **15**: frozen by staking authority `Ff7f…ohHz`
//   ❌ Not counted (listed / locked by another authority): **1**: 1 listed for sale (`86Qd…8jiC`)
const authList = (m) =>
  Object.entries(m || {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([a, n]) => (a ? `${n}× \`${short(a)}\`` : `${n}× unknown authority`))
    .join(', ');
function collectionLine(rules, col, r) {
  const nm = oneLine(rules.find((x) => x.collection === col)?.collection_name || short(col), 40);
  const counted = r.counts?.[col] || 0;
  const notCounted = r.skipped?.[col] || 0;
  const stakedN = Math.min(counted, r.staked?.[col] || 0);
  const free = counted - stakedN;
  const found = Math.max(r.found?.[col] || 0, counted + notCounted);
  const head = `**${nm}**: ${found} found · **${counted} counted**`;
  if (!found) return head;
  const ex = r.excluded?.[col] || {};
  const au = r.auth?.[col] || {};
  const other = notCounted - (ex.listed || 0) - (ex.locked || 0);
  const why = [
    ex.listed ? `${ex.listed} listed for sale${authList(au.listed) ? ` (${authList(au.listed)})` : ''}` : '',
    ex.locked ? `${ex.locked} locked by another authority${authList(au.locked) ? ` (${authList(au.locked)})` : ''}` : '',
    other > 0 ? `${other} other` : '',
  ].filter(Boolean).join(', ');
  return [
    head,
    `✅ Counted (free): **${free}**${free ? ': in the wallet, not frozen' : ''}`,
    `🔒 Counted (staked): **${stakedN}**${stakedN ? `: frozen by staking authority ${authList(au.staked)}` : ''}`,
    `❌ Not counted (listed / locked by another authority): **${notCounted}**${notCounted ? `: ${why || 'listed / locked'}` : ''}`,
  ].join('\n');
}
function resultText(guild, r) {
  if (r.status === 'no_rules') return 'This server has no holder roles set up yet.';
  if (r.status === 'not_member') return 'I could not find you in this server.';
  const lines = [];
  lines.push(`👛 Linked wallets: **${(r.wallets || []).length}**`);
  const rules = r.rules || [];
  const cols = [...new Set(rules.map((x) => x.collection))];
  for (const col of cols) lines.push(collectionLine(rules, col, r));
  if (cols.some((c) => r.skipped?.[c])) lines.push('*Listed NFTs, and NFTs locked by another authority, do not count. Delist / unlock and they count again within a minute (or press Refresh Roles).*');
  lines.push(r.chosen?.length ? `Your holder roles: ${r.chosen.map((x) => `<@&${x.role_id}>`).join(', ')}` : 'You do not reach a holder tier here yet.');
  if (r.added?.length) lines.push(`➕ Added: ${r.added.map((id) => `<@&${id}>`).join(', ')}`);
  if (r.removed?.length) lines.push(`➖ Removed: ${r.removed.map((id) => `<@&${id}>`).join(', ')}`);
  if (r.problems?.length) lines.push('⚠️ I could not change some roles (the team was told in the logs).');
  if (!r.complete) lines.push('⚠️ I could not read every wallet right now, so I did not remove any role. Try again in a few minutes.');
  return lines.join('\n');
}

async function handleComponent(interaction) {
  const id = String(interaction.customId || '');
  const parts = id.split(':');
  try {
    if (interaction.isModalSubmit?.() && parts[1] === 'm') return await handleModal(interaction, parts);
    if (parts[1] === 'a') return await handleAdmin(interaction, parts);
    if (id === 'hv:admin') return await openAdmin(interaction);
    const off = offReason();
    const guildId = String(interaction.guildId);
    if (id === 'hv:verify') {
      if (off) return interaction.reply(eph(`Holder verification is not available right now (${guilds.isHome(guildId) || isAdmin(interaction) ? off : 'the team is setting it up'}).`));
      const rules = await rulesOf(guildId);
      if (!rules.length) return interaction.reply(eph('This server has no holder roles set up yet. Please try again later.'));
      const wallets = await walletsOf(interaction.user.id);
      if (wallets.length >= MAX_WALLETS_PER_USER) return interaction.reply(eph(`You already have ${MAX_WALLETS_PER_USER} wallets linked (the maximum). Unlink one in **My Wallets** first, or press **Refresh Roles**.`));
      const icon = interaction.guild?.iconURL?.({ size: 128, extension: 'png' }) || null;
      const t = await createToken({ discordId: interaction.user.id, username: interaction.user.username, guildId, guildName: interaction.guild?.name || 'this server', guildIcon: icon });
      if (t.error) return interaction.reply(eph(t.error));
      const c = cfg();
      const embed = new EmbedBuilder()
        .setTitle('🛡️ Your private verification link')
        .setColor(BRAND)
        .setDescription(
          [
            `Valid for **10 minutes**, works **once**, only for **you** (${oneLine(interaction.user.username, 40)}). Do not share it.`,
            '',
            '• Connect your wallet and **sign a message**. It is free: no transaction, no fee, no access to your funds.',
            '• **Never** enter a seed phrase or private key. Vexo never asks for them.',
            `• Check the address bar: it must be **${c.domain}**.`,
            '',
            '📱 On a phone: tap the button, then **Open in Phantom / Solflare / Backpack** on the page. Discord\'s own browser has no wallet. Or long-press the button, copy the link and paste it in your wallet app\'s browser.',
            '🔁 If signing fails or you cancel, press **Try again** on the page: the same link keeps working for 10 minutes.',
            wallets.length ? `\nYou already have ${wallets.length} wallet(s) linked: this adds another one.` : '',
          ].join('\n')
        );
      const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(t.url).setLabel('Open verification page'));
      return interaction.reply({ embeds: [embed], components: [row], flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    }
    if (id === 'hv:refresh') {
      if (off) return interaction.reply(eph('Holder verification is not available right now.'));
      const left = cooldownLeft(interaction.user.id);
      if (left > 0) return interaction.reply(eph(`Please wait ${Math.ceil(left / 1000)} s before refreshing again.`));
      refreshPresses.set(interaction.user.id, Date.now());
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const wallets = await walletsOf(interaction.user.id);
      if (!wallets.length) return interaction.editReply({ ...eph('You have no wallet linked yet. Press **Verify Holder** to link one (one time, it then works in every server with Vexo).'), components: [verifyRow()] });
      const r = await syncMember(interaction.client, interaction.guild, interaction.user.id, { wallets, member: interaction.member?.roles?.add ? interaction.member : null, priority: 'refresh' });
      r.rules = await rulesOf(guildId);
      return interaction.editReply(eph(`🔄 **Roles refreshed**\n${resultText(interaction.guild, r)}`));
    }
    if (id === 'hv:wallets') {
      const wallets = await walletsOf(interaction.user.id);
      if (!wallets.length) return interaction.reply({ ...eph('You have no wallet linked. Press **Verify Holder** to link one.'), components: [verifyRow()] });
      const menu = new StringSelectMenuBuilder().setCustomId('hv:unlink').setPlaceholder('Unlink a wallet').addOptions(...wallets.slice(0, 25).map((w) => ({ label: `Unlink ${short(w)}`, description: w.slice(0, 100), value: w })));
      return interaction.reply({ ...eph(`👛 **Your linked wallets** (they count in every server with Vexo, added together):\n${wallets.map((w) => `• \`${w}\``).join('\n')}\n\nTo remove one, choose it below. Your roles are updated right after.`), components: [new ActionRowBuilder().addComponents(menu)] });
    }
    if (id === 'hv:unlink') {
      const wallet = String(interaction.values?.[0] || '');
      await interaction.deferUpdate();
      const ok = await unlinkWallet(interaction.user.id, wallet); // only the member's OWN wallet can be removed
      if (!ok) return interaction.editReply({ ...eph('That wallet is not linked to your account.'), components: [] });
      await onUnlinked(interaction.user.id, wallet);
      let note = '';
      try {
        const r = await syncMember(interaction.client, interaction.guild, interaction.user.id, { priority: 'refresh' });
        if (r.removed?.length) note = `\n➖ Removed here: ${r.removed.map((x) => `<@&${x}>`).join(', ')}`;
      } catch {}
      syncEverywhere(interaction.client, interaction.user.id, { skipGuild: guildId, priority: 'refresh' }).catch(() => {});
      return interaction.editReply({ ...eph(`✅ Unlinked \`${wallet}\`.${note}`), components: [] });
    }
    return null;
  } catch (err) {
    console.error('[holders] interaction:', clean(err.message));
    adminLog(interaction.client, String(interaction.guildId), '🛡️ Holder verification error', [clean(err.message)], { color: 0xe74c3c, throttleKey: 'interaction' }).catch(() => {});
    const msg = eph(/migration_holders/.test(err.message) ? '⚠️ Holder verification is not ready: the database tables are missing (the team must run supabase/migration_holders.sql).' : 'Something went wrong, please try again in a moment.');
    if (interaction.deferred || interaction.replied) await interaction.followUp(msg).catch(() => {});
    else await interaction.reply(msg).catch(() => {});
    return null;
  }
}

// ================================================================ start / stop (active copy only, from src/index.js)
// -> { on, reason, panels: { checked, posted, failed }, webhook }
async function start(client) {
  clientRef = client;
  const off = offReason();
  if (off) {
    console.log(`[holders] holder verification is off: ${off}`);
    return { on: false, reason: off };
  }
  const out = { on: true, panels: { checked: 0, posted: 0, failed: 0 }, webhook: 'off' };
  try {
    await loadLinkMap();
  } catch (err) {
    console.error(`[holders] ${err.message}`);
    return { on: false, reason: err.message };
  }
  for (const guild of client.guilds.cache.values()) {
    try {
      const gid = String(guild.id);
      if (!plans.hasFeature(gid, FEATURE) || !guilds.getFeatureChannel(guilds.settings(gid), 'holder')) continue;
      const st = await getSettings(gid);
      if (!st.panel_message_id) continue; // never posted there: /setup does it
      out.panels.checked++;
      const r = await ensurePanel(client, guild);
      if (r.status === 'posted' || r.status === 'moved') out.panels.posted++;
      if (r.status === 'error') out.panels.failed++;
    } catch (err) {
      out.panels.failed++;
      console.error(`[holders] panel check: ${clean(err.message)}`);
    }
  }
  out.webhook = await setupWebhook();
  if (!recheckTimer) scheduleRecheck();
  return out;
}
function stop() {
  if (recheckTimer) clearTimeout(recheckTimer);
  recheckTimer = null;
  if (webhook.timer) clearTimeout(webhook.timer);
  webhook.timer = null;
  for (const p of pendingUsers.values()) if (p.timer) clearTimeout(p.timer);
  pendingUsers.clear();
}

// the Discord client, as soon as the bot is logged in (before start(): a standby copy can still answer the web page)
function attachClient(client) {
  if (!clientRef) clientRef = client;
}

module.exports = {
  FEATURE,
  cfg,
  offReason,
  attachClient,
  start,
  stop,
  handleComponent,
  openAdmin,
  ensurePanel,
  panelNote,
  setupLine,
  // used by the web page (src/holdersWeb.js)
  activeToken,
  tokenStatus,
  isIssuedToken,
  updateToken,
  consumeToken,
  buildMessage,
  verifySignature,
  isAddress,
  walletsOf,
  ownerOf,
  linkWallet,
  onLinked,
  handleWebhook,
  MAX_WALLETS_PER_USER,
  // used by Flex (src/flex.js)
  rulesOf,
  onAssets,
  // pure helpers + constants (tests)
  classifyAsset,
  standardOf,
  isOnCurve,
  findPda,
  ataOf,
  tokenRecordOf,
  tokenRecordState,
  collectionLine,
  breakdownLine,
  breakdownEmbed,
  parseStakingAuthorities,
  stakingAuthorities,
  stakingAllowFor,
  BUILTIN_STAKING_AUTHORITIES,
  desiredRoles,
  applyRoles,
  roleProblem,
  countsFor,
  getHoldings,
  syncMember,
  syncEverywhere,
  createToken,
  cooldownLeft,
  txInfo,
  sha256,
  MAX_RULES_CUSTOMER,
  REFRESH_COOLDOWN_MS,
  _test: {
    T,
    webhook,
    budget,
    linkMap,
    holdingsCache,
    refreshPresses,
    pendingUsers,
    flushWebhook,
    setupWebhook,
    loadLinkMap,
    recheckRun,
    setClient: (c) => (clientRef = c),
    reset() {
      stop();
      holdingsCache.clear();
      rulesCache.at = 0;
      settingsCache.clear();
      linkMap.clear();
      linkMapLoaded = false;
      seenSigs.clear();
      lastWalletCheck.clear();
      lastUserCheck.clear();
      refreshPresses.clear();
      linkPresses.clear();
      issuedTokens.clear();
      uncertainLogged.clear();
      Object.assign(staking, { raw: null, set: new Set(), logged: '' });
      drafts.clear();
      lastLog.clear();
      budget.day = '';
      budget.used = 0;
      Object.assign(webhook, { id: null, apiBase: WEBHOOK_API[0], apiConfirmed: false, addresses: new Set(), dirty: false, lastEditAt: 0, editDay: '', edits: 0, timer: null, status: 'off', lastError: '' });
    },
  },
};
