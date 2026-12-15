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
// MPL Core shapes as Helius DAS returns them, from the real HΛVØCZ assets on mainnet (2026-12-11):
//   listed   = escrowless "ListCoreV2": FreezeDelegate frozen + TransferDelegate, both the marketplace's address
//   delisted = "DelistCoreV2" or a sale: the plugins stay, authority back to Owner, not frozen. DAS maps a
//              TransferDelegate with authority Owner to delegated: true, delegate = THE OWNER (the holders-v1..v3 bug)
const MKT = addr('marketplace-pda-86QdJz');
const STAKE = addr('staking-program');
const coreListed = (w, extra = {}) => nft(w, COLL, { ownership: { owner: w, frozen: true, delegated: true, delegate: MKT }, plugins: { freeze_delegate: { index: 0, authority: { type: 'Address', address: MKT }, data: { frozen: true } }, transfer_delegate: { index: 1, authority: { type: 'Address', address: MKT }, data: {} } }, ...extra });
const coreDelisted = (w, extra = {}) => nft(w, COLL, { ownership: { owner: w, frozen: false, delegated: true, delegate: w }, plugins: { freeze_delegate: { index: 0, authority: { type: 'Owner', address: null }, data: { frozen: false } }, transfer_delegate: { index: 1, authority: { type: 'Owner', address: null }, data: {} } }, ...extra });
const coreStaked = (w) => nft(w, COLL, { ownership: { owner: w, frozen: true, delegated: false, delegate: null }, plugins: { freeze_delegate: { authority: { type: 'Address', address: STAKE }, data: { frozen: true } } } });
const pnft = (w, delegate = null) => nft(w, COLL, { interface: 'ProgrammableNFT', content: { metadata: { token_standard: 'ProgrammableNonFungible' } }, ownership: { owner: w, frozen: true, delegated: !!delegate, delegate } });
const chainAccounts = {}; // address -> Buffer (Token Records for the fake getMultipleAccounts)
let accountsDown = false;
const tokenRecord = (state) => Buffer.from([11, 255, state, 0, 0, 0]); // Key::TokenRecord, bump, TokenState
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
    if (body.method === 'getMultipleAccounts') {
      if (accountsDown) return { ok: false, status: 503, json: async () => ({}), text: async () => '' };
      return ok({ result: { value: body.params[0].map((a) => (chainAccounts[a] ? { data: [chainAccounts[a].toString('base64'), 'base64'], owner: 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s' } : null)) } });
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
  for (const k of Object.keys(chainAccounts)) delete chainAccounts[k];
  accountsDown = false;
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
    assert.match(second.verify.json.error, /already linked to a DIFFERENT Discord account/);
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
      [nft(w, COLL, { interface: 'V1_NFT', ownership: { owner: w, delegated: true, delegate: addr('me') } }), false], // escrowless listing of a classic NFT
      [nft(w, COLL, { ownership: { owner: w, frozen: true } }), false], // Core, frozen (DAS frozen = FreezeDelegate only)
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
    assetsByOwner[w] = [nft(w, COLL), coreListed(w)];
    const chk = modal('hv:m:check', { wallet: w });
    await holders.handleComponent(chk);
    assert.match(said(chk), /2 found · \*\*1 counted\*\*\\n✅ Counted \(free\): \*\*1\*\*.+Not counted \(listed \/ locked by another authority\): \*\*1\*\*: 1 listed for sale/); // holders-v5 wording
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
  await test('rate limits: made-up links from one IP are refused after a while; the limiter itself', async () => {
    await reset();
    web._test.buckets.clear();
    const [max] = web._test.LIMITS.badIp;
    let last;
    for (let i = 0; i <= max; i++) last = await request('POST', '/api/holders/session', { body: { t: addr(`fake${i}`).slice(0, 43).padEnd(43, 'x') }, headers: { 'x-forwarded-for': '203.0.113.9' } });
    assert.equal(last.status, 429);
    assert.equal(last.json.code, 'rate_limited');
    web._test.buckets.clear();
    assert.equal(web._test.limited('tok:x', 2, 60000), false);
    assert.equal(web._test.limited('tok:x', 2, 60000), false);
    assert.equal(web._test.limited('tok:x', 2, 60000), true);
    web._test.buckets.clear();
  });
  await test(`too many WRONG signatures lock the link (${web._test.MAX_ATTEMPTS} tries)`, async () => {
    await reset();
    web._test.buckets.clear();
    const kp = keypair();
    const t = await newToken();
    const ch = await request('POST', '/api/holders/challenge', { body: { t, wallet: kp.address } });
    for (let i = 0; i < web._test.MAX_ATTEMPTS; i++) await request('POST', '/api/holders/verify', { body: { t, wallet: kp.address, signature: keypair().sign(ch.json.message).toString('base64') } });
    const v = await request('POST', '/api/holders/verify', { body: { t, wallet: kp.address, signature: kp.sign(ch.json.message).toString('base64') } });
    assert.equal(v.status, 429);
    web._test.buckets.clear();
  });

  console.log('== 10. holders-v4: listing detection per token standard ==');
  const cls = (a, w) => holders.classifyAsset(a, w);
  await test('Metaplex Core (HΛVØCZ): listed / staked do not count; bought or delisted (plugins back to Owner) DO count', async () => {
    const w = addr('core-wallet');
    const listed = cls(coreListed(w), w);
    assert.deepEqual([listed.standard, listed.counts, listed.reason, listed.listing], ['core', false, 'listed', 'listed']);
    assert.match(listed.why, /escrowless listing/);
    const delisted = cls(coreDelisted(w), w);
    assert.deepEqual([delisted.counts, delisted.reason, delisted.listing, delisted.delegated, delisted.frozen], [true, 'ok', 'not_listed', false, false], 'THE BUG: DAS says delegated=true, delegate=owner: not a listing');
    const staked = cls(coreStaked(w), w);
    assert.deepEqual([staked.counts, staked.reason], [false, 'locked']);
    assert.equal(cls(nft(w, COLL), w).counts, true, 'no plugins');
    // transfer delegate to another address without freeze: listed
    assert.equal(cls(nft(w, COLL, { plugins: { transfer_delegate: { authority: { type: 'Address', address: MKT } } } }), w).reason, 'listed');
    // transfer delegate "Address" that is the owner itself: not a listing
    assert.equal(cls(nft(w, COLL, { plugins: { transfer_delegate: { authority: { type: 'Address', address: w } } } }), w).counts, true);
    // frozen by the owner itself / permanent creator freeze: counted (not a listing), marked unclear
    const own = cls(nft(w, COLL, { plugins: { freeze_delegate: { authority: { type: 'Owner' }, data: { frozen: true } } } }), w);
    assert.deepEqual([own.counts, own.listing], [true, 'uncertain']);
    assert.deepEqual([cls(nft(w, COLL, { plugins: { permanent_freeze_delegate: { authority: { type: 'Address', address: STAKE } , data: { frozen: true } } } }), w).counts], [true]);
    // DAS without plugin details: delegate = owner -> counted; delegate = someone else -> counted but unclear; frozen -> locked
    assert.equal(cls(nft(w, COLL, { ownership: { owner: w, delegated: true, delegate: w } }), w).reason, 'ok');
    assert.equal(cls(nft(w, COLL, { ownership: { owner: w, delegated: true, delegate: MKT } }), w).reason, 'uncertain');
    assert.equal(cls(nft(w, COLL, { ownership: { owner: w, frozen: true } }), w).reason, 'locked');
    // escrow listing (Magic Eden CoreSell / Tensor ListCore): the NFT is not in the wallet
    assert.deepEqual([cls(nft(MKT, COLL), w).counts, cls(nft(MKT, COLL), w).listing], [false, 'escrow']);
  });
  await test('the reported bug, end to end: a member who BOUGHT a Core NFT gets the role and "1 found · 1 counted"', async () => {
    await reset();
    role(guildHome, 'role-holder');
    rule(HOME, 'Holder', COLL, 1, 'role-holder');
    const m = addMember(guildHome, U1);
    const w = addr('buyer');
    tables.holder_wallet_links.push({ id: nextId++, discord_id: U1, wallet: w });
    assetsByOwner[w] = [coreDelisted(w)];
    const it = interaction(guildHome, 'hv:refresh');
    await holders.handleComponent(it);
    const text = said(it);
    assert.ok(m.has('role-holder'), 'role given');
    assert.match(text, /Havocz\*\*: 1 found · \*\*1 counted\*\*/);
    assert.ok(!/not counted/.test(text), text);
    assert.match(text, /Not counted \(listed \/ locked by another authority\): \*\*0\*\*/, 'holders-v5: the three groups are shown');
    assert.match(text, /Your holder roles: <@&role-holder>/);
  });
  await test('Core: listing removes the role, delisting brings it back; member text names found / counted / excluded + reason', async () => {
    await reset();
    role(guildHome, 'role-holder');
    rule(HOME, 'Holder', COLL, 1, 'role-holder');
    const m = addMember(guildHome, U1);
    const w = addr('lister');
    tables.holder_wallet_links.push({ id: nextId++, discord_id: U1, wallet: w });
    const a = coreDelisted(w);
    assetsByOwner[w] = [a, coreStaked(w)];
    await holders.syncMember(client, guildHome, U1, { fresh: true });
    assert.ok(m.has('role-holder'));
    const listedNow = coreListed(w, { id: a.id });
    assetsByOwner[w] = [listedNow, coreStaked(w)];
    const r = await holders.syncMember(client, guildHome, U1, { fresh: true });
    assert.ok(!m.has('role-holder'), 'listed: role removed');
    r.rules = tables.holder_rules;
    // holders-v5 wording: three groups; STAKING_AUTHORITIES is empty here, so the staked one is "locked by another authority"
    const sh = (x) => `${x.slice(0, 4)}…${x.slice(-4)}`;
    assert.equal(holders.collectionLine(tables.holder_rules, COLL, r), `**Havocz**: 2 found · **0 counted**\n✅ Counted (free): **0**\n🔒 Counted (staked): **0**\n❌ Not counted (listed / locked by another authority): **2**: 1 listed for sale (1× \`${sh(MKT)}\`), 1 locked by another authority (1× \`${sh(STAKE)}\`)`);
    assetsByOwner[w] = [coreDelisted(w, { id: a.id }), coreStaked(w)];
    await holders.syncMember(client, guildHome, U1, { fresh: true });
    assert.ok(m.has('role-holder'), 'delisted: role back');
  });
  await test('pNFT: the always-frozen token account is ignored; a delegate is settled by the on-chain Token Record', async () => {
    await reset();
    const w = 'EVvkoxurtifh1rtC5rW91MD3wqxP9f4PZqKXWdkWBoVK';
    const plain = pnft(w);
    assert.deepEqual([cls(plain, w).standard, cls(plain, w).counts, cls(plain, w).reason], ['pnft', true, 'ok'], 'frozen by design: still counted');
    assert.equal(cls(pnft(w, w), w).counts, true, 'delegate = owner: counted');
    const listed = pnft(w, MKT);
    const locked = pnft(w, STAKE);
    const unlocked = pnft(w, addr('some-delegate'));
    const unknown = pnft(w, addr('no-record'));
    chainAccounts[holders.tokenRecordOf(listed.id, holders.ataOf(w, listed.id))] = tokenRecord(2);
    chainAccounts[holders.tokenRecordOf(locked.id, holders.ataOf(w, locked.id))] = tokenRecord(1);
    chainAccounts[holders.tokenRecordOf(unlocked.id, holders.ataOf(w, unlocked.id))] = tokenRecord(0);
    assetsByOwner[w] = [plain, listed, locked, unlocked, unknown];
    const lines = [];
    const orig = console.log;
    console.log = (s) => lines.push(String(s));
    let h;
    try {
      h = await holders.getHoldings(w, { fresh: true, detail: true });
    } finally {
      console.log = orig;
    }
    const by = (a) => h.items.find((x) => x.mint === a.id);
    assert.deepEqual([by(listed).counts, by(listed).reason], [false, 'listed']);
    assert.deepEqual([by(locked).counts, by(locked).reason], [false, 'locked']);
    assert.deepEqual([by(unlocked).counts, by(unlocked).listing], [true, 'not_listed']);
    assert.deepEqual([by(unknown).counts, by(unknown).listing], [true, 'uncertain'], 'no record: counted, never refused on a guess');
    assert.equal(h.counts[COLL], 3);
    assert.deepEqual(h.excluded[COLL], { listed: 1, locked: 1 });
    assert.equal(lines.filter((l) => /counted as held, status unclear/.test(l)).length, 1, 'one short log line');
    assert.ok(!lines.join('').includes(w), 'the log line has no full wallet address');
    // the RPC that reads Token Records fails: every delegated pNFT counts (nothing is taken away on an error)
    accountsDown = true;
    const h2 = await holders.getHoldings(w, { fresh: true });
    assert.equal(h2.counts[COLL], 5);
  });
  await test('classic NFT and compressed NFT: a delegate (another address) = listed; frozen alone = unclear (counted)', async () => {
    const w = addr('classic');
    const classic = (o) => nft(w, COLL, { interface: 'V1_NFT', ownership: { owner: w, frozen: false, delegated: false, delegate: null, ...o } });
    const cnft = (o) => nft(w, COLL, { interface: 'V1_NFT', compression: { compressed: true }, ownership: { owner: w, frozen: false, delegated: false, delegate: null, ...o } });
    assert.equal(cls(classic({}), w).standard, 'nft');
    assert.equal(cls(classic({}), w).counts, true);
    assert.equal(cls(classic({ delegated: true, delegate: MKT, frozen: true }), w).reason, 'listed');
    assert.equal(cls(classic({ delegated: true, delegate: MKT }), w).reason, 'listed');
    assert.equal(cls(classic({ delegated: true, delegate: w }), w).counts, true);
    assert.deepEqual([cls(classic({ frozen: true }), w).counts, cls(classic({ frozen: true }), w).listing], [true, 'uncertain']);
    assert.equal(cls(cnft({}), w).standard, 'compressed');
    assert.equal(cls(cnft({ delegated: true, delegate: MKT }), w).reason, 'listed');
    assert.equal(cls(cnft({ frozen: true }), w).reason, 'locked');
    assert.equal(cls(cnft({}), w).counts, true);
  });
  await test('program addresses: the derived token account equals a REAL mainnet account; Token Record parsing', async () => {
    // owner EVvk…BoVK, mint 3tME…nvQq -> token account 8c3j…jQ9 (read from mainnet 2026-12-11)
    assert.equal(holders.ataOf('EVvkoxurtifh1rtC5rW91MD3wqxP9f4PZqKXWdkWBoVK', '3tMEU8kJeUwMzg5SnPuCBdQtH3HKDgi5wsz7zA2mnvQq'), '8c3jEUL9HzDwjMM6MvVEtoiYXSrXNBSqxmSKZkJcjQ9');
    assert.equal(holders.isOnCurve(require(src('mintFeed.js')).b58decode('EVvkoxurtifh1rtC5rW91MD3wqxP9f4PZqKXWdkWBoVK')), true, 'a wallet is on the curve');
    assert.equal(holders.isOnCurve(require(src('mintFeed.js')).b58decode('8c3jEUL9HzDwjMM6MvVEtoiYXSrXNBSqxmSKZkJcjQ9')), false, 'a program address is not');
    assert.equal(holders.tokenRecordState(tokenRecord(2)), 'listed');
    assert.equal(holders.tokenRecordState(tokenRecord(1)), 'locked');
    assert.equal(holders.tokenRecordState(tokenRecord(0)), 'unlocked');
    assert.equal(holders.tokenRecordState(Buffer.from([4, 0, 2])), null, 'not a Token Record');
  });
  await test('admin "Check a wallet": a per-NFT breakdown (short mint, standard, frozen, delegated, delegate, state, counted + reason)', async () => {
    await reset();
    rule(HOME, 'Holder', COLL, 1, 'role-holder');
    const w = addr('check-breakdown');
    const l = coreListed(w);
    const d = coreDelisted(w);
    assetsByOwner[w] = [d, l, nft(w, COLL2)];
    const it = interaction(guildHome, 'hv:m:check', { admin: true });
    it.isModalSubmit = () => true;
    it.fields = { getTextInputValue: () => w };
    await holders.handleComponent(it);
    const embed = it.out.at(-1).embeds[0].toJSON();
    const lines = embed.description.split('\n').filter((x) => /^(❌|✅|⚠️|🔒) `/.test(x)); // holders-v5: group titles in between
    assert.equal(lines.length, 2, 'only NFTs of the rule collections');
    assert.ok(embed.description.startsWith('**❌ Not counted'), 'group titles');
    assert.ok(lines[0].startsWith('❌'), 'not counted first');
    const short4 = (s) => `${s.slice(0, 4)}…${s.slice(-4)}`;
    assert.ok(lines[0].includes(short4(l.id)) && /Core · frozen yes · delegated yes .+ · LISTED · NOT counted: Core: frozen \+ transfer delegate/.test(lines[0]), lines[0]);
    assert.ok(lines[1].includes(short4(d.id)) && /✅ .+ Core · frozen no · delegated no · not listed · counted: Core: delegate plugins back to the owner/.test(lines[1]), lines[1]);
    assert.equal(tables.holder_wallet_links.length, 0, 'nothing assigned');
  });

  console.log('== 11. holders-v4: members abroad / shared IPs / clear errors ==');
  await test('CGNAT: 40 members behind ONE IP all verify; made-up links from that IP never block a real link', async () => {
    await reset();
    rule(HOME, 'Holder', COLL, 1, 'role-holder');
    const ip = { 'x-forwarded-for': '100.64.0.7' };
    for (let i = 0; i < 40; i++) {
      const uid = String(600000000000000000n + BigInt(i));
      const kp = keypair();
      const t = await newToken(uid);
      assert.equal((await request('POST', '/api/holders/session', { body: { t }, headers: ip })).status, 200);
      const ch = await request('POST', '/api/holders/challenge', { body: { t, wallet: kp.address }, headers: ip });
      assert.equal(ch.status, 200, `member ${i}`);
      const v = await request('POST', '/api/holders/verify', { body: { t, wallet: kp.address, message: ch.json.message, signature: kp.sign(ch.json.message).toString('base64') }, headers: ip });
      assert.equal(v.status, 200, `member ${i}: ${v.text}`);
    }
    // someone on the same IP sends made-up links until the IP is flagged
    for (let i = 0; i <= web._test.LIMITS.badIp[0]; i++) await request('POST', '/api/holders/session', { body: { t: 'Z'.repeat(42) + String(i % 10) }, headers: ip });
    assert.equal((await request('POST', '/api/holders/session', { body: { t: 'Y'.repeat(43) }, headers: ip })).status, 429, 'made-up links: refused');
    const t = await newToken(U2);
    assert.equal((await request('POST', '/api/holders/session', { body: { t }, headers: ip })).status, 200, 'a real link from the same IP: works');
    // even after a restart (the bot no longer remembers the link): still looked up and allowed
    holders._test.reset();
    holders._test.setClient(client);
    assert.equal((await request('POST', '/api/holders/session', { body: { t }, headers: ip })).status, 200, 'after restart: works');
  });
  await test('rate limits are per LINK and per DISCORD USER: one busy link / user never affects another', async () => {
    await reset();
    const ip = { 'x-forwarded-for': '100.64.0.8' };
    const t1 = await newToken(U1);
    const t2 = await newToken(U2);
    const [max] = web._test.LIMITS.token;
    let last;
    for (let i = 0; i <= max; i++) last = await request('POST', '/api/holders/session', { body: { t: t1 }, headers: ip });
    assert.equal(last.status, 429);
    assert.equal(last.json.code, 'rate_limited');
    assert.equal((await request('POST', '/api/holders/session', { body: { t: t2 }, headers: ip })).status, 200, 'another link on the same IP');
    // per user: all links of one Discord user together
    web._test.buckets.clear();
    web._test.buckets.set(`user:${U1}`, { count: web._test.LIMITS.user[0], reset: Date.now() + 60000 });
    const t3 = await newToken(U1);
    assert.equal((await request('POST', '/api/holders/session', { body: { t: t3 }, headers: ip })).status, 429);
    assert.equal((await request('POST', '/api/holders/session', { body: { t: t2 }, headers: ip })).status, 200, 'other user unaffected');
  });
  await test('link states have separate answers + codes: expired / already used / not valid / wallet of another account', async () => {
    await reset();
    rule(HOME, 'Holder', COLL, 1, 'role-holder');
    const kp = keypair();
    const done = await verifyFlow(kp, { uid: U1 });
    const used = await request('POST', '/api/holders/session', { body: { t: done.t } });
    assert.deepEqual([used.status, used.json.code], [410, 'link_used']);
    assert.match(used.json.error, /already used/);
    const t = await newToken(U2);
    tables.holder_nonces.find((r) => r.token_hash === holders.sha256(t)).expires_at = new Date(Date.now() - 1000).toISOString();
    const exp = await request('POST', '/api/holders/session', { body: { t } });
    assert.deepEqual([exp.status, exp.json.code], [410, 'link_expired']);
    assert.match(exp.json.error, /expired/);
    const bad = await request('POST', '/api/holders/session', { body: { t: 'Q'.repeat(43) } });
    assert.deepEqual([bad.status, bad.json.code], [410, 'link_invalid']);
    const taken = await verifyFlow(kp, { uid: U2 });
    assert.deepEqual([taken.verify.status, taken.verify.json.code], [409, 'wallet_taken']);
    assert.match(taken.verify.json.error, /DIFFERENT Discord account/);
  });
  await test('a failed signature never uses up the link: "Try again" with the same link works', async () => {
    await reset();
    const kp = keypair();
    const t = await newToken();
    const ch = await request('POST', '/api/holders/challenge', { body: { t, wallet: kp.address } });
    const wrong = await request('POST', '/api/holders/verify', { body: { t, wallet: kp.address, message: ch.json.message, signature: keypair().sign(ch.json.message).toString('base64') } });
    assert.deepEqual([wrong.status, wrong.json.code], [400, 'bad_signature']);
    const garbage = await request('POST', '/api/holders/verify', { body: { t, wallet: kp.address, message: ch.json.message, signature: 'not-a-signature' } });
    assert.equal(garbage.status, 400);
    const ok = await request('POST', '/api/holders/verify', { body: { t, wallet: kp.address, message: ch.json.message, signature: kp.sign(ch.json.message).toString('base64') } });
    assert.equal(ok.status, 200, ok.text);
  });
  await test('Origin: missing (some in-app browsers) is accepted, another site or "null" is refused', async () => {
    await reset();
    const t = await newToken();
    assert.equal((await request('POST', '/api/holders/session', { body: { t }, headers: { origin: null } })).status, 200);
    assert.equal((await request('POST', '/api/holders/session', { body: { t }, headers: { origin: 'null' } })).status, 403);
    assert.equal((await request('POST', '/api/holders/session', { body: { t }, headers: { origin: 'https://evil.example.com' } })).status, 403);
    assert.equal((await request('POST', '/api/holders/session', { body: { t }, headers: { host: `${DOMAIN}:443` } })).status, 200, 'Host with :443');
  });
  await test('anonymous failure report: one short log line, known codes only, never a token or a wallet address', async () => {
    await reset();
    const lines = [];
    const orig = console.log;
    console.log = (s) => lines.push(String(s));
    const t = await newToken();
    const w = keypair().address;
    try {
      const r = await request('POST', '/api/holders/report', { body: { code: 'user_rejected', stage: 'sign', wallet: 'Phantom', mobile: true, inapp: 'discord', t, address: w } });
      assert.equal(r.status, 204);
      await request('POST', '/api/holders/report', { body: { code: 'evil<script>', stage: 'sign' } });
      await request('POST', '/api/holders/report', { body: { code: 'no_wallet_found', stage: 'load', wallet: w } });
    } finally {
      console.log = orig;
    }
    const mine = lines.filter((l) => l.includes('page failure'));
    assert.deepEqual(mine, ['[holders] page failure: user_rejected · stage sign · wallet phantom · mobile · in-app discord', '[holders] page failure: no_wallet_found · stage load · wallet other · desktop · in-app ?']);
    assert.ok(!lines.join('\n').includes(t) && !lines.join('\n').includes(w));
  });
  await test('the page: keeps the link in the address bar, deep links for Phantom / Solflare / Backpack, timeouts, failure codes', async () => {
    const page = fs.readFileSync(path.join(__dirname, '..', 'public/verify.js'), 'utf8');
    assert.ok(!/replaceState/.test(page), 'the token is not removed from the address bar (in-app "Open in browser" needs it)');
    for (const s of ['https://phantom.app/ul/browse/', 'https://solflare.com/ul/v1/browse/', 'https://backpack.app/ul/v1/browse/', 'SIGN_TIMEOUT_MS', 'CONNECT_TIMEOUT_MS', "'/api/holders/report'", 'keepalive', 'no_wallet_found', 'user_rejected', 'network_error', 'link_invalid', 'link_(expired|used|invalid)']) assert.ok(page.includes(s), s);
    assert.ok(!/geolocation|navigator\.language|Intl\.|timeZone|toLocale/.test(page), 'nothing depends on country, language or time zone');
    const webSrc = fs.readFileSync(path.join(__dirname, '..', 'src/holdersWeb.js'), 'utf8');
    assert.ok(!/accept-language|cf-ipcountry|geo/i.test(webSrc.replace(/geolocation=\(\)/, '')), 'the server does not look at country / language headers');
  });

  console.log('== 12. holders-v5: staked NFTs (STAKING_AUTHORITIES) count ==');
  const STAKE2 = addr('staking-program-2');
  const OTHER = addr('unknown-locker');
  // the HΛVØCZ collection of these tests is COLL (the real one is built in): MINT_COLLECTION_ADDRESS points at it
  const withEnv = async (vars, fn) => {
    const old = {};
    for (const k of Object.keys(vars)) old[k] = process.env[k];
    Object.assign(process.env, vars);
    try {
      return await fn();
    } finally {
      for (const [k, v] of Object.entries(old)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  };
  const frozenBy = (w, type, address, col = COLL, extra = {}) => nft(w, col, { ownership: { owner: w, frozen: true, delegated: false, delegate: null }, plugins: { freeze_delegate: { authority: { type, address }, data: { frozen: true } }, ...extra } });
  await test('env parsing: several addresses, spaces / new lines, an invalid entry (one log line, its text never printed), empty', async () => {
    const p = holders.parseStakingAuthorities;
    assert.deepEqual([...p(`${STAKE},${STAKE2}`).set], [STAKE, STAKE2]);
    assert.deepEqual([...p(`  ${STAKE} ,\n ${STAKE2} , `).set], [STAKE, STAKE2], 'whitespace tolerated');
    const bad = p(`${STAKE}, not-an-address, ${STAKE}abc`);
    assert.deepEqual([[...bad.set], bad.bad], [[STAKE], 2]);
    assert.equal(p('').set.size, 0);
    assert.equal(p(undefined).set.size, 0);
    holders._test.reset();
    const lines = [];
    const orig = console.log;
    console.log = (s) => lines.push(String(s));
    try {
      await withEnv({ STAKING_AUTHORITIES: `${STAKE}, secret-looking-typo` }, async () => {
        assert.deepEqual([...holders.stakingAuthorities()], [STAKE]);
        holders.stakingAuthorities();
        holders.stakingAuthorities();
      });
    } finally {
      console.log = orig;
    }
    assert.equal(lines.filter((l) => /STAKING_AUTHORITIES: 1 invalid entry ignored/.test(l)).length, 1, lines.join('|'));
    assert.ok(!lines.join('').includes('secret-looking-typo'), 'the invalid text is never printed');
    await withEnv({ STAKING_AUTHORITIES: '' }, async () => assert.equal(holders.stakingAuthorities().size, 0));
  });
  await test('Core: staked (allowlisted authority) counts; marketplace / unknown freeze does not; owner leftover counts as free', async () => {
    holders._test.reset();
    const w = addr('staker');
    await withEnv({ STAKING_AUTHORITIES: `${STAKE}, ${STAKE2}`, MINT_COLLECTION_ADDRESS: COLL }, async () => {
      const st = cls(coreStaked(w), w);
      assert.deepEqual([st.counts, st.reason, st.listing, st.authority], [true, 'staked', 'staked', STAKE]);
      assert.match(st.why, /staked/);
      assert.equal(cls(frozenBy(w, 'Address', STAKE2), w).reason, 'staked', 'second address of the list');
      const mk = cls(coreListed(w), w);
      assert.deepEqual([mk.counts, mk.reason, mk.authority], [false, 'listed', MKT], 'frozen by the marketplace: not counted');
      const unk = cls(frozenBy(w, 'Address', OTHER), w);
      assert.deepEqual([unk.counts, unk.reason, unk.authority], [false, 'locked', OTHER], 'frozen by an unknown authority: not counted');
      const left = cls(coreDelisted(w), w);
      assert.deepEqual([left.counts, left.reason, left.listing], [true, 'ok', 'not_listed'], 'owner-authority leftover plugin, not frozen: free');
      // never because of the plugin alone: an allowlisted authority that does NOT freeze -> plain free, not "staked"
      assert.equal(cls(nft(w, COLL, { plugins: { freeze_delegate: { authority: { type: 'Address', address: STAKE }, data: { frozen: false } } } }), w).listing, 'not_listed');
      // frozen by the staking address but with a transfer delegate of ANOTHER address: not counted
      assert.equal(cls(frozenBy(w, 'Address', STAKE, COLL, { transfer_delegate: { authority: { type: 'Address', address: MKT } } }), w).counts, false);
      // a transfer delegate that is the staking address itself: still staked
      assert.equal(cls(frozenBy(w, 'Address', STAKE, COLL, { transfer_delegate: { authority: { type: 'Address', address: STAKE } } }), w).reason, 'staked');
      // the authority type must be Address (an UpdateAuthority freeze naming the same address is not "staked")
      assert.equal(cls(frozenBy(w, 'UpdateAuthority', STAKE), w).counts, false);
      // another collection (customer server): the HΛVØCZ staking list does not apply
      assert.equal(cls(frozenBy(w, 'Address', STAKE, COLL2), w).reason, 'locked');
      // DAS without plugin details: authority unknown -> not counted, as before
      assert.equal(cls(nft(w, COLL, { ownership: { owner: w, frozen: true } }), w).counts, false);
      // moved out of the wallet: never counted
      assert.equal(cls(nft(MKT, COLL), w).counts, false);
    });
  });
  await test('exact address match only (never a substring / prefix / different case)', async () => {
    holders._test.reset();
    const w = addr('exact');
    const near = STAKE.slice(0, -1) + (STAKE.endsWith('A') ? 'B' : 'A');
    await withEnv({ STAKING_AUTHORITIES: `${STAKE}`, MINT_COLLECTION_ADDRESS: COLL }, async () => {
      assert.equal(cls(frozenBy(w, 'Address', near), w).counts, false, 'one character different');
      assert.equal(cls(frozenBy(w, 'Address', STAKE.toLowerCase()), w).counts, false, 'different case');
      assert.equal(cls(frozenBy(w, 'Address', STAKE.slice(0, 20)), w).counts, false, 'prefix');
      assert.equal(cls(frozenBy(w, 'Address', ''), w).counts, false, 'no address');
    });
    await withEnv({ STAKING_AUTHORITIES: `${STAKE}${STAKE2}`, MINT_COLLECTION_ADDRESS: COLL }, async () => {
      assert.equal(holders.stakingAuthorities().size, 0, 'two addresses glued together are invalid');
      assert.equal(cls(coreStaked(w), w).counts, false);
    });
  });
  await test('STAKING_AUTHORITIES empty or missing: an unlisted freeze stays locked (old behaviour) + /setup line', async () => {
    holders._test.reset();
    const w = addr('old');
    for (const v of [undefined, '', '  ,  ']) {
      await withEnv({ MINT_COLLECTION_ADDRESS: COLL }, async () => {
        if (v === undefined) delete process.env.STAKING_AUTHORITIES;
        else process.env.STAKING_AUTHORITIES = v;
        holders._test.reset();
        const r = cls(coreStaked(w), w);
        assert.deepEqual([r.counts, r.reason, r.listing], [false, 'locked', 'locked']);
        assert.equal(cls(coreListed(w), w).reason, 'listed');
        assert.equal(cls(coreDelisted(w), w).counts, true);
      });
    }
    delete process.env.STAKING_AUTHORITIES;
    await reset();
    // holders-v6: the confirmed authority is built in, so the home line always says staked NFTs count
    assert.match(await holders.setupLine(HOME), /staked NFTs count \(1 staking authority, built in\)$/);
    assert.ok(!/staking authority not set/.test(await holders.setupLine(HOME)));
    assert.ok(!/staking/.test(await holders.setupLine(A)), 'customer servers: no hint');
    await withEnv({ STAKING_AUTHORITIES: STAKE }, async () => {
      assert.match(await holders.setupLine(HOME), /staked NFTs count \(2 staking authorities\)/);
    });
    await withEnv({ STAKING_AUTHORITIES: holders.BUILTIN_STAKING_AUTHORITIES[0] }, async () => {
      assert.match(await holders.setupLine(HOME), /staked NFTs count \(1 staking authority\)/, 'the same address twice = 1');
    });
  });
  await test('holders-v6: the REAL HΛVØCZ staking authority Ff7fK5…ohHz is built in: staked counts without any env; others do not', async () => {
    holders._test.reset();
    const REAL_COLL = 'Q5gfRMzmhNsgRVf21aGKFyktgwytbgq1ki7HEWkaaxf';
    const REAL_STAKE = 'Ff7fK5xb3zcAQUtLMQZF3ijjcHXjqPgZYN41q7aNohHz';
    const REAL_MKT = '86QdJzQMhJ8iKjvapfQoLdfw8NARxo7C276KoeRd8jiC'; // escrowless marketplace listing PDA (program 2kmsy…)
    assert.deepEqual(holders.BUILTIN_STAKING_AUTHORITIES, [REAL_STAKE]);
    const w = addr('real-staker');
    delete process.env.STAKING_AUTHORITIES;
    delete process.env.MINT_COLLECTION_ADDRESS;
    // exactly the DAS shape of the 17 real assets: FreezeDelegate frozen, authority Address Ff7f…, no transfer delegate
    const st = cls(frozenBy(w, 'Address', REAL_STAKE, REAL_COLL), w);
    assert.deepEqual([st.counts, st.reason, st.listing, st.authority], [true, 'staked', 'staked', REAL_STAKE], 'staked counts, no env needed');
    // the 1 real asset that also carries a leftover TransferDelegate with authority Owner: still staked
    assert.equal(cls(frozenBy(w, 'Address', REAL_STAKE, REAL_COLL, { transfer_delegate: { authority: { type: 'Owner', address: null } } }), w).reason, 'staked');
    // the real marketplace listing (frozen + transfer delegate 86Qd…): NOT counted
    const mk = cls(frozenBy(w, 'Address', REAL_MKT, REAL_COLL, { transfer_delegate: { authority: { type: 'Address', address: REAL_MKT } } }), w);
    assert.deepEqual([mk.counts, mk.reason], [false, 'listed']);
    // another authority / near miss / wrong type / another collection: NOT counted
    assert.equal(cls(frozenBy(w, 'Address', OTHER, REAL_COLL), w).counts, false);
    assert.equal(cls(frozenBy(w, 'Address', REAL_STAKE.slice(0, -1) + 'j', REAL_COLL), w).counts, false, 'one character different');
    assert.equal(cls(frozenBy(w, 'UpdateAuthority', REAL_STAKE, REAL_COLL), w).counts, false, 'authority type must be Address');
    assert.equal(cls(frozenBy(w, 'Address', REAL_STAKE, COLL2), w).counts, false, 'built-in authority only for the HΛVØCZ collection');
    // staked by Ff7f… but a marketplace can also transfer it: NOT counted
    assert.equal(cls(frozenBy(w, 'Address', REAL_STAKE, REAL_COLL, { transfer_delegate: { authority: { type: 'Address', address: REAL_MKT } } }), w).counts, false);
    // the env still ADDS authorities and is tolerant of quotes / "KEY=value" (the holders-v5 cause)
    for (const v of [`"${STAKE}"`, `STAKING_AUTHORITIES=${STAKE}`, `[${STAKE}]`, `'${STAKE}'; `]) {
      assert.deepEqual([...holders.parseStakingAuthorities(v).set], [STAKE], v);
    }
    await withEnv({ STAKING_AUTHORITIES: `"${STAKE}"` }, async () => {
      holders._test.reset();
      assert.equal(cls(frozenBy(w, 'Address', STAKE, REAL_COLL), w).reason, 'staked', 'env address, quoted');
      assert.equal(cls(frozenBy(w, 'Address', REAL_STAKE, REAL_COLL), w).reason, 'staked', 'built-in still on');
    });
  });
  await test('end to end: 15 staked + 2 free + 1 listed -> role kept; three groups in "Roles refreshed" and "Check a wallet"; staking never changes roles', async () => {
    await reset();
    await withEnv({ STAKING_AUTHORITIES: STAKE, MINT_COLLECTION_ADDRESS: COLL }, async () => {
      role(guildHome, 'role-holder');
      role(guildHome, 'role-whale');
      rule(HOME, 'Holder', COLL, 1, 'role-holder');
      rule(HOME, 'Whale', COLL, 15, 'role-whale');
      const m = addMember(guildHome, U1);
      const w = addr('big-staker');
      tables.holder_wallet_links.push({ id: nextId++, discord_id: U1, wallet: w });
      const free = [coreDelisted(w), nft(w, COLL)];
      const stakedOnes = Array.from({ length: 15 }, () => coreStaked(w));
      // all 17 free first: Whale
      const unstakedOnes = stakedOnes.map((a) => nft(w, COLL, { id: a.id }));
      assetsByOwner[w] = [...free, ...unstakedOnes];
      await holders.syncMember(client, guildHome, U1, { fresh: true });
      assert.ok(m.has('role-whale'), 'whale before staking');
      // stake 15: nothing changes
      assetsByOwner[w] = [...free, ...stakedOnes, coreListed(w)];
      const r = await holders.syncMember(client, guildHome, U1, { fresh: true });
      assert.ok(m.has('role-whale'), 'staking must not remove the role');
      assert.deepEqual([r.removed.length, r.counts[COLL], r.staked[COLL]], [0, 17, 15]);
      const it = interaction(guildHome, 'hv:refresh');
      await holders.handleComponent(it);
      const text = JSON.parse(said(it))[0].c;
      assert.match(text, /Roles refreshed/);
      assert.match(text, /\*\*Havocz\*\*: 18 found · \*\*17 counted\*\*/);
      assert.match(text, /✅ Counted \(free\): \*\*2\*\*: in the wallet, not frozen/);
      assert.match(text, new RegExp(`🔒 Counted \\(staked\\): \\*\\*15\\*\\*: frozen by staking authority 15× \`${STAKE.slice(0, 4)}…${STAKE.slice(-4)}\``));
      assert.match(text, new RegExp(`❌ Not counted \\(listed / locked by another authority\\): \\*\\*1\\*\\*: 1 listed for sale \\(1× \`${MKT.slice(0, 4)}…${MKT.slice(-4)}\`\\)`));
      assert.ok(!text.includes(STAKE) && !text.includes(MKT), 'authorities are shortened');
      // Flex: staked NFTs are among the counted ("held") ids
      const h = await holders.getHoldings(w, { fresh: true, detail: true });
      for (const a of stakedOnes) assert.ok(h.held[COLL].includes(a.id), 'staked NFT can be flexed');
      // admin breakdown: three group titles, not counted first
      const e = holders.breakdownEmbed(h.items, [COLL]).toJSON();
      const d = e.description;
      const iNot = d.indexOf('❌ Not counted (listed / locked by another authority)** (1)');
      const iSt = d.indexOf('🔒 Counted (staked)** (15)');
      const iFree = d.indexOf('✅ Counted (free)** (2)');
      assert.ok(iNot >= 0 && iSt > iNot && iFree > iSt, d.slice(0, 300));
      assert.match(d, /STAKED · counted: Core: staked/);
      // unstake again: still whale, nothing removed
      assetsByOwner[w] = [...free, ...unstakedOnes];
      const r2 = await holders.syncMember(client, guildHome, U1, { fresh: true });
      assert.deepEqual([m.has('role-whale'), r2.removed.length], [true, 0]);
      // a genuinely listed / moved NFT still lowers the count: list 15 on the marketplace -> Whale removed
      assetsByOwner[w] = [...free, ...stakedOnes.map((a) => coreListed(w, { id: a.id }))];
      await holders.syncMember(client, guildHome, U1, { fresh: true });
      assert.deepEqual([m.has('role-whale'), m.has('role-holder')], [false, true]);
    });
  });
  await test('a member whose role was wrongly removed (holders-v4, staked) gets it back on the next re-check once the env is set', async () => {
    await reset();
    role(guildHome, 'role-holder');
    rule(HOME, 'Holder', COLL, 1, 'role-holder');
    const m = addMember(guildHome, U2);
    const w = addr('staker-v4');
    tables.holder_wallet_links.push({ id: nextId++, discord_id: U2, wallet: w });
    assetsByOwner[w] = Array.from({ length: 15 }, () => coreStaked(w));
    await withEnv({ MINT_COLLECTION_ADDRESS: COLL }, async () => {
      await holders.syncMember(client, guildHome, U2, { fresh: true });
      assert.equal(m.has('role-holder'), false, 'old behaviour: 15 locked, 0 counted');
    });
    await withEnv({ STAKING_AUTHORITIES: STAKE, MINT_COLLECTION_ADDRESS: COLL }, async () => {
      holders._test.reset();
      const r = await holders.syncMember(client, guildHome, U2, { fresh: true });
      assert.deepEqual([m.has('role-holder'), r.added], [true, ['role-holder']]);
    });
  });
  delete process.env.STAKING_AUTHORITIES;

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
