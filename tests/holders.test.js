// Holder verification (build holders-v1): signature checks, single-use tokens, wallet links, counting (listed NFTs
// excluded, several wallets added together), roles (only managed roles, tier modes), cooldown, the Helius webhook
// (authentication, idempotency), premium gating, missing key, RPC failure, web security, and a scan that fails when
// the page or the bot code would ever ask a wallet for a transaction. Run: node tests/holders.test.js
// Fully offline: Discord, Supabase and Helius are faked. Nothing is sent anywhere.
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const http = require('http');

const HOME = '100000000000000001';
const A = '200000000000000002'; // customer server in its trial (premium)
const FREE = '300000000000000003'; // customer server on the free plan
const REMO = '111111111111111110';
const BOT = '999999999999999999';
const U1 = '500000000000000001';
const U2 = '500000000000000002';
const BASE = 'https://verify.example.com';
const DOMAIN = 'verify.example.com';
Object.assign(process.env, {
  DISCORD_TOKEN: 'x', CLIENT_ID: 'x', GUILD_ID: HOME, HOME_GUILD_ID: HOME, OWNER_ID: REMO, SUPABASE_URL: 'http://fake', SUPABASE_SERVICE_KEY: 'x',
  AI_PROVIDER: 'openai', OPENAI_API_KEY: 'x', BOSS_USER_ID: REMO, TRIAL_DAYS: '15', LOGS_CHANNEL_ID: 'home-logs', TIMEZONE: 'UTC',
  HELIUS_API_KEY: 'test-helius-key', PUBLIC_BASE_URL: BASE, HOLDER_WEBHOOK_SECRET: '', HOLDER_REALTIME: '', HOLDER_DAILY_DAS_LIMIT: '',
});
const src = (p) => require.resolve(`../src/${p}`);

// ---------------------------------------------------------------- base58 + keys
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58(bytes) {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let s = '';
  while (n > 0n) {
    s = B58[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    s = `1${s}`;
  }
  return s;
}
function keypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const raw = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url');
  return { address: b58(raw), sign: (msg) => crypto.sign(null, Buffer.from(msg, 'utf8'), privateKey) };
}
const addr = (seed) => b58(crypto.createHash('sha256').update(String(seed)).digest());
const COLL = addr('collection-havocz');
const COLL2 = addr('collection-other');

// ---------------------------------------------------------------- fake Supabase
const tables = { guilds: [], holder_wallet_links: [], holder_nonces: [], holder_rules: [], holder_settings: [] };
const clone = (o) => (o === undefined ? o : JSON.parse(JSON.stringify(o)));
let nextId = 1;
const claimKeys = new Set();
let dbDown = false;
const fakeDb = {
  async rpc(name, a) {
    if (name === 'claim_event') {
      if (a.p_lease_seconds != null) return { data: true, error: null };
      if (claimKeys.has(a.p_key)) return { data: false, error: null };
      claimKeys.add(a.p_key);
      return { data: true, error: null };
    }
    // = holder_link_wallet() in supabase/migration_holders.sql (wallet unique across Discord accounts)
    if (name === 'holder_link_wallet') {
      const ex = tables.holder_wallet_links.find((r) => r.wallet === a.p_wallet);
      if (!ex) {
        tables.holder_wallet_links.push({ id: nextId++, discord_id: a.p_discord, wallet: a.p_wallet, verified_at: new Date().toISOString() });
        return { data: 'linked', error: null };
      }
      return { data: ex.discord_id === a.p_discord ? 'already' : 'taken', error: null };
    }
    if (name === 'holder_unlink_wallet') {
      const i = tables.holder_wallet_links.findIndex((r) => r.wallet === a.p_wallet && r.discord_id === a.p_discord);
      if (i < 0) return { data: false, error: null };
      tables.holder_wallet_links.splice(i, 1);
      return { data: true, error: null };
    }
    // = holder_consume_token(): atomic single use
    if (name === 'holder_consume_token') {
      const r = tables.holder_nonces.find((x) => x.token_hash === a.p_hash && !x.used_at && Date.parse(x.expires_at) > Date.now());
      if (!r) return { data: [], error: null };
      r.used_at = new Date().toISOString();
      return { data: [clone(r)], error: null };
    }
    return { data: 0, error: null };
  },
  from(table) {
    const q = { op: 'select', f: [], single: false, range: null };
    const api = {
      select: () => api, order: (k) => ((q.order = k), api), limit: () => api, range: (a, b) => ((q.range = [a, b]), api),
      eq: (k, v) => (q.f.push((r) => String(r[k]) === String(v)), api),
      in: (k, vs) => (q.f.push((r) => vs.includes(r[k])), api),
      insert: (row) => ((q.op = 'insert'), (q.row = row), api),
      upsert: (row, o) => ((q.op = 'upsert'), (q.row = row), (q.keys = String(o?.onConflict || 'id').split(',')), api),
      update: (p) => ((q.op = 'update'), (q.p = p), api),
      delete: () => ((q.op = 'delete'), api),
      single: () => ((q.single = true), api), maybeSingle: () => ((q.single = true), api),
      then: (res, rej) => Promise.resolve(run()).then(res, rej),
    };
    function run() {
      if (dbDown) return { data: null, error: { message: 'simulated database error' } };
      const rows = (tables[table] ||= []);
      if (q.op === 'insert') {
        const r = { id: nextId++, ...clone(q.row) };
        rows.push(r);
        return { data: q.single ? clone(r) : [clone(r)], error: null };
      }
      if (q.op === 'upsert') {
        let r = rows.find((x) => q.keys.every((k) => x[k] === q.row[k]));
        if (r) Object.assign(r, clone(q.row));
        else rows.push((r = { ...clone(q.row) }));
        return { data: q.single ? clone(r) : [clone(r)], error: null };
      }
      let m = rows.filter((r) => q.f.every((f) => f(r)));
      if (q.op === 'delete') {
        for (const r of m) rows.splice(rows.indexOf(r), 1);
        return { data: null, error: null };
      }
      if (q.op === 'update') m.forEach((r) => Object.assign(r, clone(q.p)));
      if (q.order) m = [...m].sort((a, b) => (a[q.order] > b[q.order] ? 1 : -1));
      if (q.range) m = m.slice(q.range[0], q.range[1] + 1);
      return { data: q.single ? (m[0] ? clone(m[0]) : null) : m.map(clone), error: null };
    }
    return api;
  },
};
require.cache[src('db.js')] = { id: src('db.js'), filename: src('db.js'), loaded: true, exports: fakeDb };

// ---------------------------------------------------------------- fake Helius (DAS + webhook API)
const assetsByOwner = {}; // wallet -> [asset]
let dasDown = false;
let dasCalls = 0;
const hookCalls = [];
let hooks = []; // webhooks on the fake Helius account
const nft = (owner, collection, extra = {}) => ({ id: addr(Math.random()), interface: 'MplCoreAsset', burnt: false, grouping: [{ group_key: 'collection', group_value: collection }], ownership: { owner, frozen: false, delegated: false, delegate: null }, ...extra });
global.fetch = async (url, opts = {}) => {
  const u = String(url);
  const ok = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
  if (u.includes('/v0/webhooks')) {
    hookCalls.push({ method: opts.method, url: u, body: opts.body ? JSON.parse(opts.body) : null });
    if (opts.method === 'GET') return ok(hooks);
    if (opts.method === 'POST') {
      const w = { webhookID: `wh${hooks.length + 1}`, ...JSON.parse(opts.body) };
      hooks.push(w);
      return ok(w);
    }
    if (opts.method === 'PUT') {
      const id = u.split('/v0/webhooks/')[1].split('?')[0];
      const w = hooks.find((x) => x.webhookID === id);
      Object.assign(w, JSON.parse(opts.body));
      return ok(w);
    }
    return ok({});
  }
  if (u.startsWith('https://mainnet.helius-rpc.com/?api-key=')) {
    const body = JSON.parse(opts.body);
    dasCalls++;
    if (dasDown) return { ok: false, status: 503, json: async () => ({}), text: async () => '' };
    if (body.method === 'getAssetsByOwner') {
      const all = assetsByOwner[body.params.ownerAddress] || [];
      const page = body.params.page;
      return ok({ result: { items: all.slice((page - 1) * 1000, page * 1000), total: all.length } });
    }
    if (body.method === 'getAsset') {
      if (body.params.id === COLL) return ok({ result: { interface: 'MplCoreCollection', content: { metadata: { name: 'Havocz' } } } });
      return ok({ error: { message: 'Asset not found' } });
    }
  }
  throw new Error(`unexpected fetch ${u}`);
};

// ---------------------------------------------------------------- fake Discord
const { PermissionFlagsBits: P } = require('discord.js');
const logs = [];
const channels = {};
function textChannel(id, guildId) {
  return (channels[id] ||= { id, guildId, isTextBased: () => true, sent: [], permissionsFor: () => ({ has: () => true }), send: async (m) => { const rec = { id: `m${Math.random()}`, ...m, edit: async () => rec, delete: async () => {} }; channels[id].sent.push(rec); if (id.endsWith('logs')) logs.push(m); return rec; }, messages: { fetch: async (mid) => channels[id].sent.find((x) => x.id === mid) || Promise.reject(Object.assign(new Error('Unknown Message'), { code: 10008 })) } });
}
textChannel('home-logs', HOME);
function makeGuild(id, name) {
  const roles = new Map();
  const g = {
    id, name, ownerId: REMO,
    roles: { cache: roles, everyone: { id }, create: async ({ name: n }) => { const r = { id: `r-${n}`, name: n, position: 1, managed: false }; roles.set(r.id, r); return r; } },
    members: {
      me: { id: BOT, permissions: { has: (bit) => g.botPerms.has(bit) }, roles: { highest: { position: 50 } } },
      cache: new Map(),
      fetch: async (uid) => {
        const m = g.members.cache.get(uid);
        if (!m) throw new Error('Unknown Member');
        return m;
      },
    },
    botPerms: new Set([P.ManageRoles]),
    iconURL: () => `https://cdn.discordapp.com/icons/${id}/x.png`,
  };
  return g;
}
function addMember(g, uid, roleIds = []) {
  const set = new Set(roleIds);
  const m = {
    id: uid, user: { id: uid, username: `user${uid.slice(-2)}` }, changes: [],
    roles: { cache: { has: (r) => set.has(r) }, add: async (r) => { set.add(r); m.changes.push(`+${r}`); }, remove: async (r) => { set.delete(r); m.changes.push(`-${r}`); } },
    has: (r) => set.has(r),
  };
  g.members.cache.set(uid, m);
  return m;
}
const role = (g, id, position = 10, managed = false) => g.roles.cache.set(id, { id, name: id, position, managed });
const guildHome = makeGuild(HOME, 'HΛVØCZ');
const guildA = makeGuild(A, 'Moon Cats');
const guildFree = makeGuild(FREE, 'Free Frogs');
const client = {
  user: { id: BOT },
  guilds: { cache: new Map([[HOME, guildHome], [A, guildA], [FREE, guildFree]]) },
  channels: { fetch: async (id) => channels[id] || null },
};

// ---------------------------------------------------------------- modules
const guilds = require(src('guilds.js'));
const holders = require(src('holders.js'));
const web = require(src('holdersWeb.js'));
const claims = require(src('claims.js'));

// ---------------------------------------------------------------- tiny test runner
let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`PASS  ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL  ${name}\n      ${err && err.stack ? err.stack.split('\n').slice(0, 4).join('\n      ') : err}`);
  }
}
const day = 86400000;
async function reset() {
  holders._test.reset();
  Object.assign(holders._test.T, { debounceMs: 5, walletGapMs: 0, recheckGapMs: 0 });
  for (const k of ['holder_wallet_links', 'holder_nonces', 'holder_rules', 'holder_settings']) tables[k] = [];
  tables.guilds = [
    { guild_id: HOME, name: 'HΛVØCZ', status: 'active', settings: {} },
    { guild_id: A, name: 'Moon Cats', status: 'active', settings: { channels: { logs: 'a-logs' } }, trial_ends_at: new Date(Date.now() + 10 * day).toISOString() },
    { guild_id: FREE, name: 'Free Frogs', status: 'active', settings: {}, trial_ends_at: new Date(Date.now() - day).toISOString() },
  ];
  dbDown = false;
  await guilds.load();
  for (const k of Object.keys(assetsByOwner)) delete assetsByOwner[k];
  dasDown = false;
  dasCalls = 0;
  hooks = [];
  hookCalls.length = 0;
  logs.length = 0;
  process.env.HELIUS_API_KEY = 'test-helius-key';
  process.env.PUBLIC_BASE_URL = BASE;
  process.env.HOLDER_REALTIME = '';
  holders._test.setClient(client);
  claims._test.setLeader(true);
  web._test.buckets.clear();
}
const rule = (guildId, name, collection, min, roleId) => tables.holder_rules.push({ id: nextId++, guild_id: guildId, name, collection, collection_name: collection === COLL ? 'Havocz' : 'Other', min_count: min, role_id: roleId });

// ---------------------------------------------------------------- web helpers: a real local HTTP server
let server;
let port;
function request(method, urlPath, { body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body);
    const h = { host: DOMAIN, 'x-forwarded-proto': 'https', origin: BASE, 'content-type': 'application/json', ...headers };
    for (const k of Object.keys(h)) if (h[k] === null) delete h[k];
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers: h, setHost: false }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => {
        let j = null;
        try {
          j = JSON.parse(text);
        } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json: j });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}
async function newToken(uid = U1, guild = guildHome) {
  const t = await holders.createToken({ discordId: uid, username: `user${uid.slice(-2)}`, guildId: guild.id, guildName: guild.name, guildIcon: guild.iconURL() });
  assert.ok(t.token, t.error);
  return t.token;
}
// the whole page flow: session -> challenge -> sign -> verify
async function verifyFlow(kp, { uid = U1, guild = guildHome, token, tamper } = {}) {
  const t = token || (await newToken(uid, guild));
  const s = await request('POST', '/api/holders/session', { body: { t } });
  const ch = await request('POST', '/api/holders/challenge', { body: { t, wallet: kp.address } });
  if (ch.status !== 200) return { t, session: s, challenge: ch };
  let message = ch.json.message;
  if (tamper) message = tamper(message);
  const signature = kp.sign(message).toString('base64');
  const v = await request('POST', '/api/holders/verify', { body: { t, wallet: kp.address, message, signature } });
  return { t, session: s, challenge: ch, verify: v, message, signature };
}

(async () => {
  server = http.createServer((req, res) => {
    if (!web.handle(req, res)) {
      res.writeHead(404);
      res.end('not found');
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;

  console.log('== 1. Signature verification ==');
  await test('valid signature: wallet linked to the TOKEN\'s user, roles given at once in the server where Verify was pressed', async () => {
    await reset();
    role(guildHome, 'role-holder');
    rule(HOME, 'Holder', COLL, 1, 'role-holder');
    const m = addMember(guildHome, U1);
    const kp = keypair();
    assetsByOwner[kp.address] = [nft(kp.address, COLL)];
    const r = await verifyFlow(kp);
    assert.equal(r.session.status, 200);
    assert.equal(r.session.json.username, 'user01');
    assert.equal(r.session.json.guildName, 'HΛVØCZ');
    assert.equal(r.verify.status, 200, r.verify.text);
    assert.equal(r.verify.json.ok, true);
    assert.deepEqual(r.verify.json.roles, ['role-holder']);
    assert.ok(m.has('role-holder'));
    assert.equal(tables.holder_wallet_links.length, 1);
    assert.equal(tables.holder_wallet_links[0].discord_id, U1);
    // the message carries the domain, user, server, nonce, issued-at and expiry
    for (const part of [`Domain: ${DOMAIN}`, `Wallet: ${kp.address}`, `Discord user id: ${U1}`, `Server id: ${HOME}`, 'Nonce: ', 'Issued at: ', 'Expires at: ', 'NOT a transaction']) assert.ok(r.message.includes(part), part);
    // plain ASCII, no display names, not a (half) Sign-In-With-Solana message (Phantom refuses those)
    assert.ok(/^[\x20-\x7E\n]+$/.test(r.message), 'printable ASCII + \\n only');
    assert.ok(!r.message.includes('HΛVØCZ') && !r.message.includes('user01'), 'names stay on the page, not in the message');
    assert.ok(!/wants you to sign in/i.test(r.message), 'not SIWS-shaped');
    // only the token's HASH is stored, never the token
    assert.ok(!JSON.stringify(tables.holder_nonces).includes(r.t));
    assert.equal(tables.holder_nonces[0].token_hash, holders.sha256(r.t));
  });
  await test('wrong signer: refused, nothing linked, the attempt is counted', async () => {
    await reset();
    rule(HOME, 'Holder', COLL, 1, 'role-holder');
    addMember(guildHome, U1);
    const kp = keypair();
    const other = keypair();
    const t = await newToken();
    const ch = await request('POST', '/api/holders/challenge', { body: { t, wallet: kp.address } });
    const v = await request('POST', '/api/holders/verify', { body: { t, wallet: kp.address, message: ch.json.message, signature: other.sign(ch.json.message).toString('base64') } });
    assert.equal(v.status, 400);
    assert.match(v.json.error, /could not be verified/);
    assert.equal(tables.holder_wallet_links.length, 0);
    assert.equal(tables.holder_nonces[0].attempts, 1);
    assert.ok(!tables.holder_nonces[0].used_at, 'a failed try does not use the link up');
  });
  await test('message builder: always short printable ASCII (unicode / emoji / very long names never reach it); signature valid vs tampered', async () => {
    const kp = keypair();
    const base = { domain: DOMAIN, wallet: kp.address, discordId: U1, guildId: HOME, nonce: 'abcDEF123_-xyz', issuedAt: '2026-12-11T10:00:00.123Z', expiresAt: new Date(Date.parse('2026-12-11T10:10:00Z')) };
    const weird = { username: '🔥ŁØŘĐ'.repeat(200) + '‮', guildName: 'HΛVØCZ 💀  \r\n ' + 'x'.repeat(5000) };
    const m = holders.buildMessage({ ...base, ...weird });
    assert.equal(m, holders.buildMessage(base), 'display names are not part of the message');
    assert.ok(/^[\x20-\x7E\n]+$/.test(m), 'printable ASCII + \\n only');
    assert.ok(!m.includes('\r') && !/ \n| $/.test(m), 'no CR, no trailing spaces');
    assert.ok(m.length < 400, `short (${m.length})`);
    assert.ok(m.split('\n').every((l) => l.length <= 80), 'no long lines');
    assert.ok(m.includes('Issued at: 2026-12-11T10:00:00Z') && m.includes('Expires at: 2026-12-11T10:10:00Z'));
    // a non-ASCII value that somehow got into an id field is dropped, never signed
    assert.ok(/^[\x20-\x7E\n]+$/.test(holders.buildMessage({ ...base, discordId: '12Λ3' })));
    // signature: exact bytes verify; any change does not
    const sig = kp.sign(m);
    assert.equal(holders.verifySignature(m, sig, kp.address), true);
    assert.equal(holders.verifySignature(m.replace(U1, '999'), sig, kp.address), false);
    assert.equal(holders.verifySignature(`${m}\n`, sig, kp.address), false);
    assert.equal(holders.verifySignature(m.replace(/\n/g, '\r\n'), sig, kp.address), false);
    const bad = Buffer.from(sig);
    bad[5] ^= 1;
    assert.equal(holders.verifySignature(m, bad, kp.address), false);
    assert.equal(holders.verifySignature(m, sig, keypair().address), false);
  });
  await test('wrong domain (a message signed for another site): refused, even with a valid signature over it', async () => {
    await reset();
    rule(HOME, 'Holder', COLL, 1, 'role-holder');
    addMember(guildHome, U1);
    const kp = keypair();
    const r = await verifyFlow(kp, { tamper: (m) => m.replace(DOMAIN, 'evil.example.com') });
    assert.equal(r.verify.status, 400);
    assert.match(r.verify.json.error, /does not match/);
    // the same forged text without sending the message: the server checks the signature against ITS message -> refused
    const t = await newToken();
    const ch = await request('POST', '/api/holders/challenge', { body: { t, wallet: kp.address } });
    const forged = ch.json.message.replace(DOMAIN, 'evil.example.com');
    const v = await request('POST', '/api/holders/verify', { body: { t, wallet: kp.address, signature: kp.sign(forged).toString('base64') } });
    assert.equal(v.status, 400);
    assert.equal(tables.holder_wallet_links.length, 0);
  });
  await test('replayed token / nonce: the second use of the same link and signature is refused (single use)', async () => {
    await reset();
    rule(HOME, 'Holder', COLL, 1, 'role-holder');
    addMember(guildHome, U1);
    const kp = keypair();
    const r = await verifyFlow(kp);
    assert.equal(r.verify.status, 200);
    const again = await request('POST', '/api/holders/verify', { body: { t: r.t, wallet: kp.address, message: r.message, signature: r.signature } });
    assert.equal(again.status, 410);
    const s = await request('POST', '/api/holders/session', { body: { t: r.t } });
    assert.equal(s.status, 410, 'a used link no longer opens');
    // a signature from an OLD challenge is useless after a new challenge (new nonce)
    const t = await newToken();
    const c1 = await request('POST', '/api/holders/challenge', { body: { t, wallet: kp.address } });
    await request('POST', '/api/holders/challenge', { body: { t, wallet: kp.address } });
    const old = await request('POST', '/api/holders/verify', { body: { t, wallet: kp.address, signature: kp.sign(c1.json.message).toString('base64') } });
    assert.equal(old.status, 400);
  });
  await test('expired link: session, challenge and verify all refuse it; a made-up token too', async () => {
    await reset();
    const kp = keypair();
    const t = await newToken();
    const ch = await request('POST', '/api/holders/challenge', { body: { t, wallet: kp.address } });
    tables.holder_nonces[0].expires_at = new Date(Date.now() - 1000).toISOString();
    assert.equal((await request('POST', '/api/holders/session', { body: { t } })).status, 410);
    const v = await request('POST', '/api/holders/verify', { body: { t, wallet: kp.address, message: ch.json.message, signature: kp.sign(ch.json.message).toString('base64') } });
    assert.equal(v.status, 410);
    assert.equal((await request('POST', '/api/holders/session', { body: { t: 'A'.repeat(43) } })).status, 410);
    assert.equal(tables.holder_wallet_links.length, 0);
  });
  await test('the identity always comes from the token: extra user / guild fields in the request are ignored', async () => {
    await reset();
    rule(HOME, 'Holder', COLL, 1, 'role-holder');
    addMember(guildHome, U1);
    const kp = keypair();
    const t = await newToken(U1);
    const ch = await request('POST', '/api/holders/challenge', { body: { t, wallet: kp.address, discordId: U2, guildId: A } });
    assert.ok(ch.json.message.includes(U1) && !ch.json.message.includes(U2));
    const v = await request('POST', '/api/holders/verify', { body: { t, wallet: kp.address, signature: kp.sign(ch.json.message).toString('base64'), discordId: U2 } });
    assert.equal(v.status, 200);
    assert.equal(tables.holder_wallet_links[0].discord_id, U1);
  });
  await test('verifySignature: pure checks (valid, wrong key, wrong length, garbage)', async () => {
    const kp = keypair();
    const msg = 'hello';
    assert.equal(holders.verifySignature(msg, kp.sign(msg), kp.address), true);
    assert.equal(holders.verifySignature(msg, keypair().sign(msg), kp.address), false);
    assert.equal(holders.verifySignature(msg, Buffer.alloc(10), kp.address), false);
    assert.equal(holders.verifySignature(msg, kp.sign(msg), 'not-an-address'), false);
    assert.equal(holders.verifySignature(`${msg}!`, kp.sign(msg), kp.address), false);
  });

  console.log('== 2. Wallet links ==');
  await test('a wallet can be linked to only ONE Discord account; the second account gets a clear message', async () => {
    await reset();
    rule(HOME, 'Holder', COLL, 1, 'role-holder');
    addMember(guildHome, U1);
    addMember(guildHome, U2);
    const kp = keypair();
    assert.equal((await verifyFlow(kp, { uid: U1 })).verify.status, 200);
    const second = await verifyFlow(kp, { uid: U2 });
    assert.equal(second.verify.status, 409);
    assert.match(second.verify.json.error, /already linked to another Discord account/);
    assert.equal(tables.holder_wallet_links.length, 1);
    assert.equal(tables.holder_wallet_links[0].discord_id, U1);
    assert.ok(!tables.holder_nonces.find((x) => x.discord_id === U2).used_at, 'the refused link is not used up');
    // the same account again: fine ("already")
    const same = await verifyFlow(kp, { uid: U1 });
    assert.equal(same.verify.status, 200);
    assert.equal(same.verify.json.already, true);
  });
  await test('several wallets of one account are ADDED together (2 + 3 = 5 -> Whale)', async () => {
    await reset();
    role(guildHome, 'role-holder');
    role(guildHome, 'role-whale');
    rule(HOME, 'Holder', COLL, 1, 'role-holder');
    rule(HOME, 'Whale', COLL, 5, 'role-whale');
    const m = addMember(guildHome, U1);
    const k1 = keypair();
    const k2 = keypair();
    assetsByOwner[k1.address] = [nft(k1.address, COLL), nft(k1.address, COLL)];
    assetsByOwner[k2.address] = [nft(k2.address, COLL), nft(k2.address, COLL), nft(k2.address, COLL)];
    await verifyFlow(k1);
    assert.ok(m.has('role-holder') && !m.has('role-whale'));
    await verifyFlow(k2);
    assert.ok(m.has('role-whale'));
    assert.ok(!m.has('role-holder'), 'highest tier only (default): Holder removed');
  });

  console.log('== 3. What counts ==');
  await test('listed / delegated / frozen / burnt / not-owned / unverified-collection NFTs do NOT count', async () => {
    const w = addr('wallet-x');
    const cases = [
      [nft(w, COLL), true],
      [nft(w, COLL, { ownership: { owner: w, delegated: true, delegate: addr('me') } }), false], // escrowless listing (ME / Tensor legacy, pNFT)
      [nft(w, COLL, { ownership: { owner: w, frozen: true } }), false], // locked
      [nft(w, COLL, { burnt: true }), false],
      [nft(addr('escrow'), COLL), false], // moved to a marketplace escrow (MPL Core listings)
      [nft(w, COLL, { plugins: { freeze_delegate: { data: { frozen: true }, authority: { type: 'Address', address: addr('stake') } } } }), false],
      [nft(w, COLL, { plugins: { transfer_delegate: { authority: { type: 'Address', address: addr('mkt') } } } }), false],
      [nft(w, COLL, { plugins: { transfer_delegate: { authority: { type: 'Owner' } } } }), true],
      [nft(w, COLL, { grouping: [{ group_key: 'collection', group_value: COLL, verified: false }] }), false],
    ];
    cases.forEach(([a, want], i) => assert.equal(holders.classifyAsset(a, w).counts, want, `case ${i}`));
    assert.equal(holders.classifyAsset(cases[1][0], w).reason, 'listed');
  });
  await test('listing removes the role, delisting gives it back (Refresh Roles path, holdings re-read)', async () => {
    await reset();
    role(guildHome, 'role-holder');
    rule(HOME, 'Holder', COLL, 1, 'role-holder');
    const m = addMember(guildHome, U1);
    const kp = keypair();
    const item = nft(kp.address, COLL);
    assetsByOwner[kp.address] = [item];
    await verifyFlow(kp);
    assert.ok(m.has('role-holder'));
    item.ownership = { owner: addr('escrow-me') }; // listed on Magic Eden (Core: moved to escrow)
    await holders.syncMember(client, guildHome, U1, { fresh: true });
    assert.ok(!m.has('role-holder'), 'listed: role removed');
    item.ownership = { owner: kp.address };
    await holders.syncMember(client, guildHome, U1, { fresh: true });
    assert.ok(m.has('role-holder'), 'delisted: role back');
  });

  console.log('== 4. Roles ==');
  await test('only the roles of THIS server\'s rules are touched; other roles stay exactly as they are', async () => {
    await reset();
    role(guildHome, 'role-holder');
    role(guildHome, 'role-og');
    rule(HOME, 'Holder', COLL, 1, 'role-holder');
    const m = addMember(guildHome, U1, ['role-og', 'role-unrelated']);
    const plan = holders.desiredRoles(tables.holder_rules, {}, 'highest');
    assert.deepEqual([...plan.managed], ['role-holder']);
    const res = await holders.applyRoles(guildHome, m, { managed: new Set(['role-holder']), desired: new Set() });
    assert.deepEqual(res, { added: [], removed: [], problems: [] });
    assert.ok(m.has('role-og') && m.has('role-unrelated'));
    tables.holder_wallet_links.push({ id: nextId++, discord_id: U1, wallet: addr('w-u1') });
    await holders.syncMember(client, guildHome, U1, { fresh: true });
    assert.deepEqual(m.changes, [], 'no NFTs: nothing to add, nothing else removed');
    assert.ok(m.has('role-og') && m.has('role-unrelated'));
  });
  await test('tier modes: "highest" = one tier per collection, "all" = every matching tier; collections are separate', async () => {
    const rules = [
      { collection: COLL, min_count: 1, role_id: 'h', name: 'Holder' },
      { collection: COLL, min_count: 5, role_id: 'w', name: 'Whale' },
      { collection: COLL, min_count: 10, role_id: 'og', name: 'OG' },
      { collection: COLL2, min_count: 1, role_id: 'x', name: 'Other' },
    ];
    const hi = holders.desiredRoles(rules, { [COLL]: 7, [COLL2]: 1 }, 'highest');
    assert.deepEqual([...hi.desired].sort(), ['w', 'x']);
    const all = holders.desiredRoles(rules, { [COLL]: 7, [COLL2]: 1 }, 'all');
    assert.deepEqual([...all.desired].sort(), ['h', 'w', 'x']);
    assert.deepEqual([...holders.desiredRoles(rules, { [COLL]: 0 }, 'all').desired], []);
    assert.deepEqual([...holders.desiredRoles(rules, { [COLL]: 12 }, 'highest').desired], ['og']);
  });
  await test('role hierarchy / permission problems are named clearly and reported in the logs channel, never thrown', async () => {
    await reset();
    role(guildHome, 'role-high', 99);
    role(guildHome, 'role-bot', 5, true);
    assert.match(holders.roleProblem(guildHome, 'role-high'), /below/);
    assert.match(holders.roleProblem(guildHome, 'role-bot'), /bot or an integration/);
    assert.match(holders.roleProblem(guildHome, 'missing'), /no longer exists/);
    guildHome.botPerms = new Set();
    assert.match(holders.roleProblem(guildHome, 'role-high'), /Manage Roles/);
    guildHome.botPerms = new Set([P.ManageRoles]);
    rule(HOME, 'Holder', COLL, 1, 'role-high');
    addMember(guildHome, U1);
    const kp = keypair();
    assetsByOwner[kp.address] = [nft(kp.address, COLL)];
    tables.holder_wallet_links.push({ id: nextId++, discord_id: U1, wallet: kp.address });
    const r = await holders.syncMember(client, guildHome, U1, { fresh: true });
    assert.equal(r.problems.length, 1);
    assert.ok(logs.some((l) => JSON.stringify(l).includes('Drag the **Vexo** role')), 'told in the logs channel');
  });

  console.log('== 5. Buttons: cooldown, gating, rule limits ==');
  function interaction(guild, customId, { uid = U1, admin = false, values } = {}) {
    const it = {
      id: `i${Math.random()}`, customId, guildId: guild.id, guild, client, user: { id: uid, username: `user${uid.slice(-2)}` }, member: guild.members.cache.get(uid), values,
      memberPermissions: { has: (bit) => admin && (bit === P.ManageGuild || bit === P.Administrator) },
      inGuild: () => true, isAutocomplete: () => false, isChatInputCommand: () => false, isButton: () => true, isStringSelectMenu: () => false, isModalSubmit: () => false,
      out: [], deferred: false, replied: false,
      reply: async (m) => { it.replied = true; it.out.push(m); },
      deferReply: async () => { it.deferred = true; },
      editReply: async (m) => { it.out.push(m); },
      followUp: async (m) => { it.out.push(m); },
      update: async (m) => { it.out.push(m); },
      deferUpdate: async () => { it.deferred = true; },
      showModal: async (m) => { it.modal = m; },
    };
    return it;
  }
  const said = (it) => JSON.stringify(it.out.map((m) => ({ c: m.content, e: (m.embeds || []).map((e) => e.toJSON?.() || e) })));
  await test('Refresh Roles: about 30 s cooldown per member; no wallet = a Verify button', async () => {
    await reset();
    rule(HOME, 'Holder', COLL, 1, 'role-holder');
    addMember(guildHome, U1);
    const a = interaction(guildHome, 'hv:refresh');
    await holders.handleComponent(a);
    assert.match(said(a), /no wallet linked/);
    assert.ok(JSON.stringify(a.out.at(-1).components.map((c) => c.toJSON())).includes('hv:verify'));
    const b = interaction(guildHome, 'hv:refresh');
    await holders.handleComponent(b);
    assert.match(said(b), /wait \d+ s/);
    assert.ok(holders.cooldownLeft(U1) > 25000 && holders.cooldownLeft(U1) <= holders.REFRESH_COOLDOWN_MS);
    assert.equal(holders.cooldownLeft(U1, Date.now() + 31000), 0);
  });
  await test('Verify Holder: a private link button to PUBLIC_BASE_URL/verify?t=..., the token is bound to the user + server', async () => {
    await reset();
    rule(A, 'Holder', COLL, 1, 'role-a');
    addMember(guildA, U2);
    const it = interaction(guildA, 'hv:verify', { uid: U2 });
    await holders.handleComponent(it);
    const m = it.out.at(-1);
    assert.ok(m.flags, 'ephemeral');
    const url = m.components[0].toJSON().components[0].url;
    assert.ok(url.startsWith(`${BASE}/verify?t=`));
    const token = url.split('t=')[1];
    const row = tables.holder_nonces[0];
    assert.equal(row.token_hash, holders.sha256(token));
    assert.equal(row.discord_id, U2);
    assert.equal(row.guild_id, A);
    assert.ok(Date.parse(row.expires_at) - Date.now() <= 10 * 60 * 1000 + 1000);
  });
  await test('premium gating: a customer server without premium is blocked by the feature lock; HΛVØCZ never is', async () => {
    await reset();
    const route = require(src('events/interactionCreate.js'));
    const free = interaction(guildFree, 'hv:verify', { admin: true });
    await route(free);
    assert.match(said(free), /premium feature/);
    const plans = require(src('plans.js'));
    assert.equal(plans.hasFeature(FREE, 'holders'), false);
    assert.equal(plans.hasFeature(A, 'holders'), true, 'trial = premium');
    assert.equal(plans.hasFeature(HOME, 'holders'), true);
    const r = await holders.syncMember(client, guildFree, U1);
    assert.equal(r.status, 'locked', 'background work skips a locked server too');
    const home = interaction(guildHome, 'hv:verify');
    await route(home);
    assert.match(said(home), /no holder roles set up yet/, 'home: reaches the feature (no lock)');
  });
  await test('rule limit: a customer server gets at most 10 rules; HΛVØCZ is unlimited', async () => {
    await reset();
    for (let i = 1; i <= holders.MAX_RULES_CUSTOMER; i++) {
      rule(A, `T${i}`, COLL, i, `ra${i}`);
      rule(HOME, `T${i}`, COLL, i, `rh${i}`);
    }
    const a = interaction(guildA, 'hv:a:add', { admin: true });
    await holders.handleComponent(a);
    assert.match(said(a), /at most 10 holder rules/);
    assert.equal(a.modal, undefined);
    const h = interaction(guildHome, 'hv:a:add', { admin: true });
    await holders.handleComponent(h);
    assert.ok(h.modal, 'home: the Add rule form opens');
    const member = interaction(guildHome, 'hv:a:add');
    await holders.handleComponent(member);
    assert.match(said(member), /Manage Server/, 'members cannot open admin actions');
  });

  await test('admin "Add rule": collection checked on-chain; "create new role" path and "existing role" path; "Check a wallet" assigns nothing', async () => {
    await reset();
    const modal = (customId, fields) => {
      const it = interaction(guildHome, customId, { admin: true });
      it.isModalSubmit = () => true;
      it.isButton = () => false;
      it.fields = { getTextInputValue: (k) => fields[k] ?? '' };
      return it;
    };
    const open = interaction(guildHome, 'hv:a:add', { admin: true });
    await holders.handleComponent(open);
    const form = open.modal.toJSON();
    assert.equal(form.components.length, 5);
    assert.equal(form.components[1].components[0].value, require(src('mintFeed.js')).DEFAULT_COLLECTION, 'HΛVØCZ: the collection is pre-filled');
    // a wrong collection is refused with the reason
    const bad = modal('hv:m:add', { name: 'Holder', collection: addr('nope'), min: '1' });
    await holders.handleComponent(bad);
    assert.match(said(bad), /could not find that address/);
    assert.equal(tables.holder_rules.length, 0);
    // (B) create a new role with a colour
    const made = modal('hv:m:add', { name: 'Whale', collection: COLL, min: '5', newrole: 'Havocz Whale', color: '#E11D48' });
    await holders.handleComponent(made);
    assert.match(said(made), /Created <@&r-Havocz Whale>/);
    assert.deepEqual(tables.holder_rules.map((r) => [r.name, r.min_count, r.role_id, r.collection_name]), [['Whale', 5, 'r-Havocz Whale', 'Havocz']]);
    // (A) an existing role from the role menu; a role above the bot is refused first
    role(guildHome, 'role-too-high', 99);
    role(guildHome, 'role-holder', 5);
    const pick = modal('hv:m:add', { name: 'Holder', collection: COLL, min: '1' });
    await holders.handleComponent(pick);
    const menuId = pick.out.at(-1).components[0].toJSON().components[0].custom_id;
    assert.match(menuId, /^hv:a:role:[0-9a-f]+$/);
    const high = interaction(guildHome, menuId, { admin: true, values: ['role-too-high'] });
    await holders.handleComponent(high);
    assert.match(said(high), /Drag the \*\*Vexo\*\* role ABOVE/);
    const ok = interaction(guildHome, menuId, { admin: true, values: ['role-holder'] });
    await holders.handleComponent(ok);
    assert.match(said(ok), /Rule \*\*Holder\*\* saved/);
    assert.equal(tables.holder_rules.length, 2);
    // Check a wallet: shows what it WOULD get, changes nothing
    const w = addr('check-me');
    assetsByOwner[w] = [nft(w, COLL), nft(w, COLL, { ownership: { owner: w, delegated: true } })];
    const chk = modal('hv:m:check', { wallet: w });
    await holders.handleComponent(chk);
    assert.match(said(chk), /1 counted \(\+1 listed \/ locked, not counted\)/);
    assert.match(said(chk), /Would get: <@&role-holder>/);
    assert.equal(tables.holder_wallet_links.length, 0);
  });

  console.log('== 6. Webhook (instant updates) ==');
  await test('webhook: wrong / missing Authorization = 401; the right secret = 200', async () => {
    await reset();
    const secret = holders.cfg().webhookSecret;
    assert.ok(secret && secret !== process.env.HELIUS_API_KEY, 'derived secret, not the key itself');
    assert.equal((await request('POST', '/api/holders/webhook', { body: [], headers: { authorization: null } })).status, 401);
    assert.equal((await request('POST', '/api/holders/webhook', { body: [], headers: { authorization: 'nope' } })).status, 401);
    assert.equal((await request('POST', '/api/holders/webhook', { body: [], headers: { authorization: secret } })).status, 200);
  });
  await test('webhook: an NFT transaction of a linked wallet re-checks that member (debounced), a repeat is handled once', async () => {
    await reset();
    role(guildHome, 'role-holder');
    rule(HOME, 'Holder', COLL, 1, 'role-holder');
    const m = addMember(guildHome, U1);
    const kp = keypair();
    tables.holder_wallet_links.push({ id: nextId++, discord_id: U1, wallet: kp.address });
    await holders._test.loadLinkMap();
    const tx = (sig) => ({ transaction: { signatures: [sig], message: { accountKeys: [kp.address, 'CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d'] } }, meta: {} });
    assetsByOwner[kp.address] = [nft(kp.address, COLL)]; // bought one
    const secret = holders.cfg().webhookSecret;
    await request('POST', '/api/holders/webhook', { body: [tx('sig1'), tx('sig2')], headers: { authorization: secret } });
    await request('POST', '/api/holders/webhook', { body: [tx('sig1')], headers: { authorization: secret } }); // Helius retry
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(m.has('role-holder'));
    assert.equal(dasCalls, 1, 'two transactions + a retry = ONE re-check');
    assert.equal(holders.handleWebhook([tx('sig1')]).matched, 0, 'same signature again: ignored');
    // a swap of a fungible token (no NFT program, no 0-decimal token): ignored, no credits spent
    const swap = { transaction: { signatures: ['sig3'], message: { accountKeys: [kp.address, 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4'] } }, meta: { postTokenBalances: [{ owner: kp.address, uiTokenAmount: { decimals: 6 } }] } };
    assert.equal(holders.handleWebhook([swap]).matched, 0);
  });
  await test('webhook address list: created / edited only when it changes, batched, with the secret as authHeader', async () => {
    await reset();
    const kp = keypair();
    tables.holder_wallet_links.push({ id: nextId++, discord_id: U1, wallet: kp.address });
    await holders._test.setupWebhook();
    assert.equal(hooks.length, 1);
    assert.deepEqual(hooks[0].accountAddresses, [kp.address]);
    assert.equal(hooks[0].webhookURL, `${BASE}/api/holders/webhook`);
    assert.equal(hooks[0].authHeader, holders.cfg().webhookSecret);
    assert.equal(hooks[0].webhookType, 'raw');
    const edits = () => hookCalls.filter((c) => c.method !== 'GET').length;
    const before = edits();
    holders._test.reset();
    holders._test.setClient(client);
    await holders._test.setupWebhook(); // restart: same list -> no edit
    assert.equal(edits(), before, 'no edit when nothing changed (each edit costs 100 credits)');
    const k2 = keypair();
    await holders.onLinked(U1, k2.address, HOME);
    assert.equal(holders._test.webhook.dirty, true);
    await holders._test.flushWebhook(true);
    assert.equal(edits(), before + 1);
    assert.deepEqual(hooks[0].accountAddresses.sort(), [kp.address, k2.address].sort());
    holders._test.webhook.dirty = true;
    assert.equal(await holders._test.flushWebhook(false), false, 'a second edit within 10 minutes waits (batched)');
  });

  console.log('== 7. Off switches and failures ==');
  await test('missing HELIUS_API_KEY or PUBLIC_BASE_URL: the feature is off with the reason; no link is made; the API says unavailable', async () => {
    await reset();
    delete process.env.HELIUS_API_KEY;
    assert.match(holders.offReason(), /HELIUS_API_KEY is missing/);
    const r = await holders.start(client);
    assert.equal(r.on, false);
    rule(HOME, 'Holder', COLL, 1, 'role-holder');
    const it = interaction(guildHome, 'hv:verify');
    await holders.handleComponent(it);
    assert.match(said(it), /not available right now \(HELIUS_API_KEY is missing\)/);
    assert.equal(tables.holder_nonces.length, 0);
    process.env.HELIUS_API_KEY = 'test-helius-key';
    const savedRender = process.env.RENDER_EXTERNAL_URL;
    delete process.env.RENDER_EXTERNAL_URL;
    process.env.PUBLIC_BASE_URL = '';
    assert.match(holders.offReason(), /PUBLIC_BASE_URL is missing/);
    process.env.PUBLIC_BASE_URL = 'http://not-https.example.com';
    assert.match(holders.offReason(), /must start with https/);
    process.env.PUBLIC_BASE_URL = BASE;
    if (savedRender !== undefined) process.env.RENDER_EXTERNAL_URL = savedRender;
    assert.match(await holders.setupLine(HOME), /🟢 on/);
  });
  await test('Helius / RPC failure: nothing crashes and NO role is removed (only additions from known data)', async () => {
    await reset();
    role(guildHome, 'role-holder');
    rule(HOME, 'Holder', COLL, 1, 'role-holder');
    const m = addMember(guildHome, U1, ['role-holder']);
    tables.holder_wallet_links.push({ id: nextId++, discord_id: U1, wallet: addr('w-down') });
    dasDown = true;
    const r = await holders.syncMember(client, guildHome, U1, { fresh: true });
    assert.equal(r.complete, false);
    assert.ok(m.has('role-holder'), 'the role is kept while Helius is down');
    const it = interaction(guildHome, 'hv:refresh');
    await holders.handleComponent(it);
    assert.match(said(it), /did not remove any role/);
    const res = await holders.syncEverywhere(client, U1, { fresh: true });
    assert.ok(Array.isArray(res));
    dbDown = true;
    const it2 = interaction(guildHome, 'hv:wallets', { uid: U2 });
    await holders.handleComponent(it2); // database down: a friendly answer, no throw
    assert.match(said(it2), /went wrong/);
  });
  await test('daily DAS budget: the safety re-check stops at its share; Verify may still run', async () => {
    await reset();
    process.env.HOLDER_DAILY_DAS_LIMIT = '10';
    const w = addr('budget');
    assetsByOwner[w] = [];
    for (let i = 0; i < 4; i++) await holders.getHoldings(w, { fresh: true, priority: 'recheck' });
    await assert.rejects(holders.getHoldings(w, { fresh: true, priority: 'recheck' }), /budget/);
    await holders.getHoldings(w, { fresh: true, priority: 'verify' });
    process.env.HOLDER_DAILY_DAS_LIMIT = '';
  });

  console.log('== 8. Web security ==');
  await test('security headers on the page; static files from a fixed list only; no path tricks', async () => {
    await reset();
    const p = await request('GET', '/verify?t=abc', { headers: { 'content-type': null, origin: null } });
    assert.equal(p.status, 200);
    assert.match(p.headers['content-security-policy'], /default-src 'none'/);
    assert.match(p.headers['content-security-policy'], /frame-ancestors 'none'/);
    assert.ok(!/unsafe-inline|unsafe-eval|http:/.test(p.headers['content-security-policy']));
    assert.match(p.headers['strict-transport-security'], /max-age=\d+/);
    assert.equal(p.headers['x-frame-options'], 'DENY');
    assert.equal(p.headers['referrer-policy'], 'no-referrer');
    assert.equal(p.headers['access-control-allow-origin'], undefined, 'no CORS');
    assert.equal((await request('GET', '/verify/assets/verify.js', { headers: { origin: null } })).status, 200);
    assert.equal((await request('GET', '/verify/assets/..%2f..%2fsrc%2fconfig.js', { headers: { origin: null } })).status, 404);
    assert.equal((await request('GET', '/verify/assets/../../.env', { headers: { origin: null } })).status, 404);
    assert.equal((await request('GET', '/verify/assets/constructor', { headers: { origin: null } })).status, 404);
  });
  await test('HTTPS only (http is redirected / refused), one host only, API needs the same Origin + JSON', async () => {
    await reset();
    const plain = await request('GET', '/verify', { headers: { 'x-forwarded-proto': 'http' } });
    assert.equal(plain.status, 301);
    assert.equal(plain.headers.location, `${BASE}/verify`);
    assert.equal((await request('POST', '/api/holders/session', { body: { t: 'x' }, headers: { 'x-forwarded-proto': 'http' } })).status, 400);
    const other = await request('GET', '/verify', { headers: { host: 'vexo.onrender.com' } });
    assert.equal(other.status, 301, 'another host name is sent to the one in the signed message');
    assert.equal((await request('POST', '/api/holders/session', { body: { t: 'x' }, headers: { origin: 'https://evil.example.com' } })).status, 403);
    assert.equal((await request('POST', '/api/holders/session', { body: 't=x', headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status, 415);
    assert.equal((await request('GET', '/api/holders/session')).status, 405);
    assert.equal((await request('POST', '/api/holders/session', { body: 'x'.repeat(20000) })).status, 413);
  });
  await test('rate limits: per IP on the API, per token', async () => {
    await reset();
    web._test.buckets.clear();
    let last;
    for (let i = 0; i < 31; i++) last = await request('POST', '/api/holders/session', { body: { t: 'B'.repeat(43) }, headers: { 'x-forwarded-for': '203.0.113.9' } });
    assert.equal(last.status, 429);
    web._test.buckets.clear();
    assert.equal(web._test.limited('tok:x', 2, 60000), false);
    assert.equal(web._test.limited('tok:x', 2, 60000), false);
    assert.equal(web._test.limited('tok:x', 2, 60000), true);
    web._test.buckets.clear();
  });
  await test('too many wrong signatures lock the link (5 tries)', async () => {
    await reset();
    web._test.buckets.clear();
    const kp = keypair();
    const t = await newToken();
    const ch = await request('POST', '/api/holders/challenge', { body: { t, wallet: kp.address } });
    for (let i = 0; i < 5; i++) await request('POST', '/api/holders/verify', { body: { t, wallet: kp.address, signature: keypair().sign(ch.json.message).toString('base64') } });
    const v = await request('POST', '/api/holders/verify', { body: { t, wallet: kp.address, signature: kp.sign(ch.json.message).toString('base64') } });
    assert.equal(v.status, 429);
    web._test.buckets.clear();
  });

  console.log('== 9. Never a transaction ==');
  await test('the page and the holder code never ask a wallet for a transaction, a seed phrase or a private key', async () => {
    const root = path.join(__dirname, '..');
    const files = ['public/verify.js', 'public/verify.html', 'public/particles.js', 'src/holders.js', 'src/holdersWeb.js'];
    const banned = [/signTransaction/i, /signAllTransactions/i, /sendTransaction/i, /signAndSendTransaction/i, /solana:sign(And)?Send/i, /<input[^>]*(seed|mnemonic|private)/i, /<textarea/i];
    for (const f of files) {
      const text = fs.readFileSync(path.join(root, f), 'utf8');
      for (const re of banned) assert.ok(!re.test(text), `${f} must not contain ${re}`);
    }
    const page = fs.readFileSync(path.join(root, 'public/verify.js'), 'utf8');
    const features = [...page.matchAll(/'(standard|solana):[A-Za-z]+'/g)].map((x) => x[0]);
    assert.deepEqual([...new Set(features)].sort(), ["'solana:signMessage'", "'standard:connect'"], 'only connect + signMessage are ever requested');
    assert.ok(!/https?:\/\/(?!phantom\.app|phantom\.com|solflare\.com|backpack\.app|discord\.com)/.test(page.replace(/'https:\/\/cdn\.discordapp\.com\\\/'/g, '').replace(/https:\\\/\\\/cdn\\\.discordapp\\\.com\\\//g, '')), 'no third-party URLs except wallet / Discord links');
    const html = fs.readFileSync(path.join(root, 'public/verify.html'), 'utf8');
    assert.ok(!/<script[^>]+src="https?:/i.test(html) && !/<link[^>]+href="https?:/i.test(html), 'no CDN, everything served from this site');
  });

  server.close();
  holders._test.reset();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
