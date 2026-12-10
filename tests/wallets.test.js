// Wallet submissions v2: one Submit button per list (OG / WL / Free Mint ...), each needs THAT list's role; one wallet
// per member per list; a wallet once per list; panels posted / kept by themselves (/setup, startup), never twice;
// the admin panel (exports, open / close, stats) for admins only; CSV + formula guard; per-server isolation;
// address checks and seed phrase refusal; feature lock. Run: node tests/wallets.test.js
// Fully offline: Discord and Supabase are faked. Nothing is sent anywhere.
// The fake database runs the SAME rules as supabase/migration_wallets_v2.sql (wallet_submit_list + the two unique
// constraints), with a pause in the middle so that two presses at the same moment really interleave.
const assert = require('assert');
const crypto = require('crypto');

const HOME = '100000000000000001';
const A = '200000000000000002'; // customer server in its trial (premium)
const B = '400000000000000004'; // another customer server in its trial
const FREE = '300000000000000003'; // customer server on the free plan
const REMO = '111111111111111110'; // bot owner
const BOT = '999999999999999999';
const U = (n) => `5000000000000000${String(n).padStart(2, '0')}`;
Object.assign(process.env, {
  DISCORD_TOKEN: 'x', CLIENT_ID: 'x', GUILD_ID: HOME, HOME_GUILD_ID: HOME, OWNER_ID: REMO, SUPABASE_URL: 'http://fake', SUPABASE_SERVICE_KEY: 'x',
  AI_PROVIDER: 'openai', OPENAI_API_KEY: 'x', BOSS_USER_ID: REMO, TRIAL_DAYS: '15', SUPPORT_CONTACT: 'Contact remo.sol to pay.',
  LOGS_CHANNEL_ID: 'home-logs', REDEEM_LOGS_CHANNEL_ID: 'home-logs', MARKETPLACE_CHANNEL_ID: 'home-shop', CONTROL_CHANNEL_ID: 'home-ctl', TIMEZONE: 'UTC',
  WALLET_CHANNEL_ID: 'home-wallet', WALLET_LOG_CHANNEL_ID: '',
});
const src = (p) => require.resolve(`../src/${p}`);

// ---------------------------------------------------------------- addresses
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
const addr = (seed) => b58(crypto.createHash('sha256').update(String(seed)).digest()); // a valid 32-byte address
const W1 = addr('one');
const W2 = addr('two');
const W3 = addr('three');
const W4 = addr('four');
const SEED12 = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
const SEED24 = `${SEED12} ${SEED12}`;
const PRIV58 = b58(crypto.createHash('sha512').update('secret').digest()); // 64 bytes, ~88 characters
const PRIVHEX = crypto.createHash('sha256').update('k').digest('hex');

// ---------------------------------------------------------------- fake Supabase
const tables = { guilds: [], wallet_settings: [], wallet_roles: [], wallet_submissions: [] };
const clone = (o) => (o === undefined ? o : JSON.parse(JSON.stringify(o)));
const pause = () => new Promise((r) => setImmediate(r));
let nextId = 1;
let rpcFail = false;
const claimKeys = new Set(); // event_claims (duplicate protection)
const nowIso = () => new Date().toISOString();

// = wallet_submit_list() in supabase/migration_wallets_v2.sql
async function walletSubmitList(a) {
  const subs = tables.wallet_submissions;
  const st = tables.wallet_settings.find((x) => x.guild_id === a.p_guild);
  if (!st || st.status !== 'open' || (st.deadline && Date.parse(st.deadline) <= Date.now())) return { ok: false, code: 'closed' };
  const takenByOther = () => subs.some((x) => x.guild_id === a.p_guild && x.list_key === a.p_list_key && x.wallet === a.p_wallet && x.user_id !== a.p_user);
  if (takenByOther()) return { ok: false, code: 'taken' };
  await pause(); // another press may run here
  const old = subs.find((x) => x.guild_id === a.p_guild && x.user_id === a.p_user && x.list_key === a.p_list_key);
  if (takenByOther()) return { ok: false, code: 'taken' }; // the unique (guild_id, list_key, wallet) constraint at write time
  if (old) {
    if (old.wallet === a.p_wallet) {
      Object.assign(old, { username: a.p_username, list_label: a.p_label });
      return { ok: true, code: 'unchanged', is_new: false, previous_wallet: old.wallet, created_at: old.created_at, updated_at: old.updated_at };
    }
    const prev = old.wallet;
    Object.assign(old, { wallet: a.p_wallet, username: a.p_username, list_label: a.p_label, updated_at: new Date(Date.now() + 1).toISOString() });
    return { ok: true, code: 'ok', is_new: false, previous_wallet: prev, created_at: old.created_at, updated_at: old.updated_at };
  }
  const t = nowIso();
  subs.push({ id: nextId++, guild_id: a.p_guild, user_id: a.p_user, username: a.p_username, wallet: a.p_wallet, list_label: a.p_label, list_key: a.p_list_key, created_at: t, updated_at: t });
  return { ok: true, code: 'ok', is_new: true, previous_wallet: null, created_at: t, updated_at: t };
}

const fakeDb = {
  async rpc(name, a) {
    if (rpcFail && !['claim_event', 'release_claim'].includes(name)) { // the simulated error hits the wallet call, not the duplicate-protection claim
      rpcFail = false;
      return { data: null, error: { message: 'simulated database error' } };
    }
    if (name === 'wallet_submit_list') return { data: await walletSubmitList(a), error: null };
    // = claim_event() in supabase/migration_event_claims.sql (one-time keys; leases always free here)
    if (name === 'claim_event') {
      if (a.p_lease_seconds != null) return { data: true, error: null };
      if (claimKeys.has(a.p_key)) return { data: false, error: null };
      claimKeys.add(a.p_key);
      return { data: true, error: null };
    }
    if (name === 'count_ai_call') return { data: 1, error: null };
    return { data: 0, error: null };
  },
  from(table) {
    const q = { op: 'select', f: [], single: false, ret: false, range: null };
    const api = {
      select: () => ((q.ret = true), api), order: (k) => ((q.order = k), api), limit: () => api, range: (a, b) => ((q.range = [a, b]), api),
      eq: (k, v) => (q.f.push((r) => r[k] === v), api),
      insert: (row) => ((q.op = 'insert'), (q.row = row), api),
      upsert: (row, o) => ((q.op = 'upsert'), (q.row = row), (q.keys = String(o?.onConflict || 'id').split(',')), api),
      update: (p) => ((q.op = 'update'), (q.p = p), api),
      delete: () => ((q.op = 'delete'), api),
      single: () => ((q.single = true), api), maybeSingle: () => ((q.single = true), api),
      then: (res, rej) => Promise.resolve(run()).then(res, rej),
    };
    function run() {
      const rows = (tables[table] ||= []);
      if (q.op === 'insert') {
        const r = { ...clone(q.row) };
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
        return { data: q.ret ? m.map(clone) : null, error: null };
      }
      if (q.op === 'update') m.forEach((r) => Object.assign(r, clone(q.p)));
      if (q.single && m.length > 1) return { data: null, error: { message: 'JSON object requested, multiple (or no) rows returned' } };
      if (q.order) m = [...m].sort((a, b) => (a[q.order] > b[q.order] ? 1 : -1));
      if (q.range) m = m.slice(q.range[0], q.range[1] + 1);
      return { data: q.single ? (m[0] ? clone(m[0]) : null) : m.map(clone), error: null };
    }
    return api;
  },
};
require.cache[src('db.js')] = { id: src('db.js'), filename: src('db.js'), loaded: true, exports: fakeDb };

// ---------------------------------------------------------------- fake Discord
const { PermissionFlagsBits: P } = require('discord.js');
const sent = [];
const channels = {};
const chanPerms = {}; // channel id -> Set of bits the bot has (missing = all)
const publicChannels = new Set(); // channels @everyone can see
const flat = (m) => ({
  content: m.content || '',
  embeds: (m.embeds || []).map((e) => e.toJSON?.() || e),
  components: (m.components || []).map((c) => c.toJSON?.() || c),
  files: (m.files || []).map((f) => ({ name: f.name, text: Buffer.isBuffer(f.attachment) ? f.attachment.toString('utf8') : '' })),
});
function chan(id, guildId) {
  return (channels[id] ||= {
    id, guildId, type: 0, name: id, isTextBased: () => true,
    permissionsFor: (who) => ({ has: (bit) => (who?.id === guildId ? publicChannels.has(id) : !chanPerms[id] || [].concat(bit).every((b) => chanPerms[id].has(b))) }),
    send: async (m) => {
      if (chanPerms[id] && !chanPerms[id].has(P.SendMessages)) throw new Error('Missing Permissions');
      const rec = { id: `s${sent.length + 1}`, ch: id, edits: [], deleted: false, ...flat(m) };
      rec.edit = async (e) => {
        if (rec.deleted) throw Object.assign(new Error('Unknown Message'), { code: 10008 });
        rec.edits.push(flat(e));
        return rec;
      };
      rec.delete = async () => (rec.deleted = true);
      sent.push(rec);
      return rec;
    },
    messages: {
      fetch: async (mid) => {
        if (fetchDown) throw new Error('Service Unavailable');
        const rec = sent.find((r) => r.id === mid && r.ch === id && !r.deleted);
        if (!rec) throw Object.assign(new Error('Unknown Message'), { code: 10008 });
        return rec;
      },
    },
  });
}
let fetchDown = false; // Discord not answering
const members = {}; // guildId -> Map(userId -> member)
function setMember(guildId, userId, roleIds) {
  const m = { id: userId, user: { id: userId, username: `user${userId.slice(-2)}` }, roles: { cache: new Map([guildId, ...roleIds].map((r) => [r, { id: r }])) } };
  (members[guildId] ||= new Map()).set(userId, m);
  return m;
}
const guildsFake = {};
const client = {
  user: { id: BOT },
  channels: { fetch: async (id) => (channels[id] && !channels[id].deleted ? channels[id] : null) },
  guilds: { cache: { get: (id) => guildsFake[id], values: () => Object.values(guildsFake) } },
};
for (const [id, name] of [[HOME, 'HΛVØCZ'], [A, 'Moon Cats'], [B, 'Sun Dogs'], [FREE, 'Free Frogs']]) {
  guildsFake[id] = {
    id, name, client,
    roles: { everyone: { id }, cache: new Map() },
    members: {
      me: { id: BOT },
      fetch: async (arg) => {
        const all = members[id] || new Map();
        if (typeof arg === 'string') {
          if (!all.has(arg)) throw new Error('Unknown Member');
          return all.get(arg);
        }
        return new Map((arg?.user || []).filter((u) => all.has(u)).map((u) => [u, all.get(u)]));
      },
    },
    channels: { cache: { get: (c) => channels[c] } },
  };
}
for (const g of ['home', 'a', 'b', 'f']) for (const c of ['wallet', 'wallet2', 'wlog', 'logs', 'shop']) chan(`${g}-${c}`, { home: HOME, a: A, b: B, f: FREE }[g]);

let interactionSeq = 0; // every fake interaction has its own id (the duplicate protection claims it)
// a button press or a modal submit, through the real interactionCreate router
function press(guildId, userId, customId, { wallet = null, fields = null, bot = false, manage = false } = {}) {
  const modal = wallet !== null || fields !== null;
  const values = fields || { wallet };
  const it = {
    id: `I${++interactionSeq}`, guildId, guild: guildsFake[guildId], client, customId, user: { id: userId, username: `user${userId.slice(-2)}`, bot },
    member: members[guildId]?.get(userId) || { roles: [] },
    memberPermissions: { has: (p) => manage && p === P.ManageGuild }, replied: false, deferred: false,
    inGuild: () => true, isAutocomplete: () => false, isChatInputCommand: () => false,
    isButton: () => !modal, isStringSelectMenu: () => false, isModalSubmit: () => modal, isRepliable: () => true,
    fields: modal ? { getTextInputValue: (k) => values[k] ?? '' } : undefined,
    out: [], modal: null,
    reply: async (m) => ((it.replied = true), it.out.push(flat(m))),
    deferReply: async () => (it.deferred = true),
    editReply: async (m) => it.out.push(flat(typeof m === 'string' ? { content: m } : m)),
    followUp: async (m) => it.out.push(flat(m)),
    showModal: async (m) => ((it.replied = true), (it.modal = m.toJSON())),
  };
  return it;
}
// a /setup menu choice or picker, through the real interactionCreate router
function setupPick(guildId, userId, customId, values = [], { manage = true, roles = [] } = {}) {
  const it = {
    id: `I${++interactionSeq}`, guildId, guild: guildsFake[guildId], client, customId, values, user: { id: userId, username: 'admin' },
    member: members[guildId]?.get(userId) || { roles: [] }, roles: new Map(roles.map((r) => [r.id, r])),
    memberPermissions: { has: (p) => manage && p === P.ManageGuild },
    inGuild: () => true, isAutocomplete: () => false, isChatInputCommand: () => false,
    isButton: () => false, isStringSelectMenu: () => true, isModalSubmit: () => false, isRepliable: () => true,
    out: [],
    reply: async (m) => it.out.push(flat(m)), update: async (m) => it.out.push(flat(m)), deferUpdate: async () => {},
    editReply: async (m) => it.out.push(flat(m)), showModal: async () => {},
  };
  return it;
}
// a /wallet command, through the real interactionCreate router
function slash(guildId, userId, sub, opts = {}, { manage = true, group = null } = {}) {
  const it = {
    id: `I${++interactionSeq}`, guildId, guild: guildsFake[guildId], client, commandName: 'wallet', user: { id: userId, username: 'admin' }, member: members[guildId]?.get(userId) || { roles: [] },
    memberPermissions: { has: (p) => manage && p === P.ManageGuild },
    inGuild: () => true, isAutocomplete: () => false, isChatInputCommand: () => true,
    options: {
      getSubcommandGroup: () => group, getSubcommand: () => sub,
      getString: (k) => opts[k] ?? null, getInteger: (k) => opts[k] ?? null, getBoolean: (k) => opts[k] ?? null,
      getUser: (k) => opts[k] ?? null, getRole: (k) => opts[k] ?? null,
    },
    out: [],
    reply: async (m) => it.out.push(flat(typeof m === 'string' ? { content: m } : m)), deferReply: async () => {},
    editReply: async (m) => it.out.push(flat(typeof m === 'string' ? { content: m } : m)),
  };
  return it;
}
const last = (it) => it.out[it.out.length - 1]?.content || '';
const inChannel = (ch) => sent.filter((m) => m.ch === ch && !m.deleted);
const allText = () => sent.map((m) => JSON.stringify(m)).join('\n');
const latest = (m) => (m.edits.length ? m.edits.at(-1) : m); // what the message shows now
const buttonsOf = (m) => latest(m).components.flatMap((r) => r.components);
const ids = (m) => buttonsOf(m).map((c) => c.custom_id);

// ---------------------------------------------------------------- load the bot
let guilds = require(src('guilds.js'));
let wallets = require(src('wallets.js'));
let plans = require(src('plans.js'));
let command = require(src('commands/wallet.js'));
let onInteraction = require(src('events/interactionCreate.js'));
client.commands = new Map([['wallet', command]]);

const quiet = { log: console.log };
const errors = [];
Object.assign(console, { log: () => {}, debug: () => {}, warn: () => {}, error: (...a) => errors.push(a.map(String).join(' ')) });
const say = (...a) => quiet.log(...a);
let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await reset();
    await fn();
    passed++;
    say(`PASS  ${name}`);
  } catch (err) {
    failed++;
    say(`FAIL  ${name}\n      ${String(err.stack).split('\n').slice(0, 6).join('\n      ')}`);
  }
}

const iso = (days) => new Date(Date.now() + days * 86400000).toISOString();
async function reset() {
  await new Promise((r) => setTimeout(r, 30)); // background panel refreshes of the previous test finish first
  tables.wallet_settings = [];
  tables.wallet_roles = [];
  tables.wallet_submissions = [];
  sent.length = 0;
  errors.length = 0;
  fetchDown = false;
  for (const k of Object.keys(chanPerms)) delete chanPerms[k];
  publicChannels.clear();
  for (const c of Object.values(channels)) c.deleted = false;
  for (const k of Object.keys(members)) delete members[k];
  wallets._test.lastPress.clear();
  rpcFail = false;
  claimKeys.clear();
  tables.guilds = [
    { guild_id: HOME, name: 'HΛVØCZ', status: 'active', settings: {} },
    { guild_id: A, name: 'Moon Cats', status: 'active', boss_user_id: U(90), trial_ends_at: iso(10), settings: { channels: { wallet: 'a-wallet', walletLog: 'a-wlog', logs: 'a-logs', marketplace: 'a-shop' } } },
    { guild_id: B, name: 'Sun Dogs', status: 'active', boss_user_id: U(91), trial_ends_at: iso(10), settings: { channels: { wallet: 'b-wallet', logs: 'b-logs' } } },
    { guild_id: FREE, name: 'Free Frogs', status: 'active', boss_user_id: U(92), trial_ends_at: iso(-1), settings: { channels: { wallet: 'f-wallet', logs: 'f-logs' } } },
  ];
  await guilds.load();
}
const R = (guildId, role) => `${guildId}-${role}`;
// the three lists + open, straight in the tables (what /setup's role pickers + Open do)
const LISTS = [['og', 'OG', 30], ['wl', 'WL', 20], ['freemint', 'Free Mint', 10]];
function prepare(guildId, { lists = LISTS, status = 'open', deadline = null, log_mode = 'full' } = {}) {
  for (const [key, label, priority] of lists) tables.wallet_roles.push({ guild_id: guildId, role_id: R(guildId, key), label, list_key: key, priority });
  tables.wallet_settings.push({ guild_id: guildId, status, deadline, log_mode });
}
// press a list's Submit button, then submit the modal -> { button: refusal text | null, text: modal reply, modal }
async function submitAs(guildId, userId, key, wallet) {
  const b = press(guildId, userId, `wl:s:${key}`);
  await onInteraction(b);
  wallets._test.lastPress.clear();
  if (!b.modal) return { button: last(b), text: null };
  const m = press(guildId, userId, b.modal.custom_id, { wallet });
  await onInteraction(m);
  wallets._test.lastPress.clear();
  return { button: null, text: last(m), modal: b.modal };
}
const subsOf = (guildId) => tables.wallet_submissions.filter((s) => s.guild_id === guildId);
const settingsOf = (guildId) => tables.wallet_settings.find((s) => s.guild_id === guildId);

(async () => {
  say('== 1. Address checks ==');
  await test('valid Solana addresses pass (spaces around are trimmed)', () => {
    for (const w of ['11111111111111111111111111111111', 'So11111111111111111111111111111111111111112', 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', W1, W2, W3]) {
      assert.equal(wallets.validateWallet(w).wallet, w, w);
    }
    assert.equal(wallets.validateWallet(`   ${W1}\n `).wallet, W1);
    for (let i = 0; i < 200; i++) assert.ok(wallets.validateWallet(addr(`r${i}`)).wallet);
  });
  await test('invalid addresses are refused with a clear message', () => {
    const bad = ['', '   ', 'abc', W1.slice(0, 31), `${W1}0`, W1.replace(/.$/, '0'), W1.replace(/.$/, 'O'), W1.replace(/.$/, 'l'), `${W1.slice(0, 10)} ${W1.slice(10)}`,
      '0x52908400098527886E0F7030069857D2E4169EE7', 'hello world', b58(crypto.randomBytes(31)), 'z'.repeat(44)];
    for (const w of bad) {
      const v = wallets.validateWallet(w);
      assert.ok(v.error && !v.wallet, JSON.stringify(w));
      assert.equal(v.kind, 'invalid', JSON.stringify(w));
    }
    assert.match(wallets.validateWallet('0x52908400098527886E0F7030069857D2E4169EE7').error, /Ethereum/);
  });
  await test('seed phrases and private keys are refused with the "never share" warning', () => {
    for (const [w, kind] of [[SEED12, 'seed'], [SEED24, 'seed'], [SEED12.toUpperCase().replace(/ /g, '\n'), 'seed'], [PRIV58, 'private'], [PRIVHEX, 'private'], [`0x${PRIVHEX}`, 'private'], [`[${Array.from({ length: 64 }, (_, i) => i).join(',')}]`, 'private']]) {
      const v = wallets.validateWallet(w);
      assert.equal(v.kind, kind, w.slice(0, 20));
      assert.match(v.error, /Never share your seed phrase or private key/);
      assert.match(v.error, /did \*\*not\*\* save it/);
    }
  });
  await test('list keys follow the SQL rule (wallet_list_key): "Free Mint" -> freemint, no letters -> list + md5', () => {
    assert.equal(wallets.listKey('OG'), 'og');
    assert.equal(wallets.listKey('Free Mint'), 'freemint');
    assert.equal(wallets.listKey(' W.L-2 '), 'wl2');
    assert.equal(wallets.listKey('ÖÄ'), `list${crypto.createHash('md5').update('ÖÄ').digest('hex').slice(0, 8)}`);
    assert.deepEqual(wallets.BUILTIN_LISTS.map((l) => l.key), ['og', 'wl', 'freemint']);
  });

  say('== 2. One button per list, strict role rules ==');
  await test('each list button needs THAT list\'s role: WL-only cannot use OG, OG-only cannot use WL, only Free Mint Access can use Free Mint', async () => {
    prepare(A);
    setMember(A, U(1), [R(A, 'wl')]);
    setMember(A, U(2), [R(A, 'og')]);
    setMember(A, U(3), [R(A, 'og'), R(A, 'wl')]);
    let r = await submitAs(A, U(1), 'og', W1);
    assert.equal(r.text, null, 'no modal');
    assert.match(r.button, new RegExp(`This list is only for <@&${R(A, 'og')}> holders`));
    assert.match(r.button, /You can submit in: \*\*WL\*\*/);
    r = await submitAs(A, U(2), 'wl', W1);
    assert.match(r.button, new RegExp(`only for <@&${R(A, 'wl')}> holders`));
    for (const u of [U(1), U(2), U(3)]) assert.match((await submitAs(A, u, 'freemint', W1)).button, new RegExp(`only for <@&${R(A, 'freemint')}> holders`));
    assert.equal(subsOf(A).length, 0);
    // the modal itself re-checks the role (a member cannot skip the button)
    const m = press(A, U(1), 'wl:m:og', { wallet: W1 });
    await onInteraction(m);
    assert.match(last(m), /only for .* holders/);
    assert.equal(subsOf(A).length, 0);
  });
  await test('a member with two roles submits one wallet in EACH list (separately); "My wallets" shows both; the log names the list', async () => {
    prepare(A);
    setMember(A, U(1), [R(A, 'og'), R(A, 'wl')]);
    const og = await submitAs(A, U(1), 'og', W1);
    assert.equal(og.modal.custom_id, 'wl:m:og');
    assert.match(og.text, /saved for \*\*OG\*\*/);
    assert.match((await submitAs(A, U(1), 'wl', W2)).text, /saved for \*\*WL\*\*/);
    assert.deepEqual(subsOf(A).map((s) => [s.list_key, s.wallet]), [['og', W1], ['wl', W2]]);
    const log = inChannel('a-wlog').filter((m) => m.content);
    assert.equal(log.length, 2);
    assert.match(log[0].content, new RegExp(`^\\*\\*OG\\*\\* · <@${U(1)}> · \`${W1}\` · 🆕 \\*\\*New\\*\\* · <t:\\d+:f>$`));
    assert.match(log[1].content, /^\*\*WL\*\*/);
    const mine = press(A, U(1), 'wl:mine');
    await onInteraction(mine);
    assert.match(last(mine), new RegExp(`\\*\\*OG\\*\\*: \`${W1}\``));
    assert.match(last(mine), new RegExp(`\\*\\*WL\\*\\*: \`${W2}\``));
    assert.match(last(mine), /Lists you can submit in now: \*\*OG\*\*, \*\*WL\*\*/);
    assert.equal(inChannel('a-wallet').length, 0, 'nothing posted in the public wallet channel');
  });
  await test('one wallet per member per list: pressing again updates it (modal prefilled), "Updated" in the log; same wallet = unchanged', async () => {
    prepare(A);
    setMember(A, U(1), [R(A, 'og')]);
    await submitAs(A, U(1), 'og', W1);
    const r = await submitAs(A, U(1), 'og', W2);
    assert.equal(r.modal.components[0].components[0].value, W1, 'the modal shows the saved wallet');
    assert.match(r.text, /updated for \*\*OG\*\*/);
    assert.deepEqual(subsOf(A).map((s) => s.wallet), [W2]);
    assert.match(inChannel('a-wlog')[1].content, /Updated/);
    const same = await submitAs(A, U(1), 'og', W2);
    assert.match(same.text, /already your saved wallet/);
    assert.equal(inChannel('a-wlog').length, 2, 'no log line when nothing changed');
  });
  await test('in one list a wallet belongs to one member (also when both press at the same moment); across lists the same wallet is fine', async () => {
    prepare(A);
    setMember(A, U(1), [R(A, 'og')]);
    setMember(A, U(2), [R(A, 'og'), R(A, 'wl')]);
    setMember(A, U(3), [R(A, 'og')]);
    await submitAs(A, U(1), 'og', W1);
    const r = await submitAs(A, U(2), 'og', W1);
    assert.match(r.text, /already submitted in the \*\*OG\*\* list by \*\*another member\*\*/);
    assert.match((await submitAs(A, U(2), 'wl', W1)).text, /saved for \*\*WL\*\*/, 'the same wallet in another list is fine');
    // a race: two members, one new wallet, both submit in OG together
    const [x, y] = [press(A, U(2), 'wl:m:og', { wallet: W3 }), press(A, U(3), 'wl:m:og', { wallet: W3 })];
    await Promise.all([onInteraction(x), onInteraction(y)]);
    assert.equal(subsOf(A).filter((s) => s.wallet === W3 && s.list_key === 'og').length, 1);
    assert.equal([last(x), last(y)].filter((t) => /another member/.test(t)).length, 1);
    // the same member uses one wallet in two lists: allowed
    setMember(A, U(4), [R(A, 'og'), R(A, 'wl')]);
    await submitAs(A, U(4), 'og', W4);
    assert.match((await submitAs(A, U(4), 'wl', W4)).text, /saved for \*\*WL\*\*/);
  });
  await test('a role lost between the button and the modal = refused; a list without a role = no button, refused', async () => {
    prepare(A, { lists: [['og', 'OG', 30]] });
    setMember(A, U(5), [R(A, 'og')]);
    const b = press(A, U(5), 'wl:s:og');
    await onInteraction(b);
    assert.ok(b.modal);
    setMember(A, U(5), []);
    const m = press(A, U(5), 'wl:m:og', { wallet: W2 });
    await onInteraction(m);
    assert.match(last(m), /only for .* holders/);
    wallets._test.lastPress.clear();
    const wl = press(A, U(5), 'wl:s:wl');
    await onInteraction(wl);
    assert.match(last(wl), /not open for submissions any more/);
    assert.equal(subsOf(A).length, 0);
  });
  await test('update before close works; closed blocks the button, the modal and the database; deadline passed = closed', async () => {
    prepare(A, { deadline: new Date(Date.now() + 60000).toISOString() });
    setMember(A, U(1), [R(A, 'og')]);
    await submitAs(A, U(1), 'og', W1);
    assert.match((await submitAs(A, U(1), 'og', W2)).text, /updated/);
    const b = press(A, U(1), 'wl:s:og');
    await onInteraction(b);
    assert.ok(b.modal);
    settingsOf(A).deadline = new Date(Date.now() - 1000).toISOString();
    const m = press(A, U(1), 'wl:m:og', { wallet: W3 });
    await onInteraction(m);
    assert.match(last(m), /closed at the deadline/);
    wallets._test.lastPress.clear();
    assert.match((await submitAs(A, U(1), 'og', W3)).button, /closed at the deadline/);
    settingsOf(A).status = 'closed';
    settingsOf(A).deadline = null;
    assert.match((await submitAs(A, U(1), 'og', W3)).button, /closed right now/);
    assert.equal((await wallets.submit(A, U(1), 'x', W3, 'og', 'OG')).code, 'closed');
    assert.deepEqual(subsOf(A).map((s) => s.wallet), [W2]);
  });
  await test('the old v1 "Submit Wallet" button still works for a member on exactly one list', async () => {
    prepare(A);
    setMember(A, U(1), [R(A, 'wl')]);
    setMember(A, U(2), [R(A, 'og'), R(A, 'wl')]);
    const b = press(A, U(1), 'wl:submit');
    await onInteraction(b);
    assert.equal(b.modal.custom_id, 'wl:m:wl');
    const two = press(A, U(2), 'wl:submit');
    await onInteraction(two);
    assert.match(last(two), /panel is outdated/);
    await new Promise((r) => setTimeout(r, 30)); // the outdated panel is refreshed in the background: let it finish here
    assert.equal(inChannel('a-wallet').length, 1, 'the new panel was posted');
  });

  say('== 3. Panels: automatic, never twice ==');
  await test('/setup: choosing the OG role posts the panel + admin panel; choosing WL edits the SAME panel (no duplicate); a used role is refused', async () => {
    const setupCmd = require(src('commands/setup.js'));
    let it = setupPick(A, U(90), 'setup:menu', ['wrole:og']);
    await onInteraction(it);
    assert.match(JSON.stringify(it.out), /setup:wrole:og/);
    assert.ok(JSON.stringify(it.out).includes('Choose the **OG role**'));
    it = setupPick(A, U(90), 'setup:wrole:og', [R(A, 'og')]);
    await onInteraction(it);
    assert.match(last(it), /OG role: <@&200000000000000002-og>/);
    assert.match(last(it), /Wallet panel posted in <#a-wallet>/);
    assert.match(last(it), /Wallet admin panel posted in <#a-wlog>/);
    assert.match(last(it), /Wallet list roles: OG: <@&200000000000000002-og> · WL: \*not set\* · Free Mint: \*not set\*/);
    assert.equal(inChannel('a-wallet').length, 1);
    const panel = inChannel('a-wallet')[0];
    assert.deepEqual(ids(panel), ['wl:s:og', 'wl:mine']);
    assert.equal(buttonsOf(panel)[0].label, 'Submit OG Wallet');
    it = setupPick(A, U(90), 'setup:wrole:wl', [R(A, 'wl')]);
    await onInteraction(it);
    it = setupPick(A, U(90), 'setup:wrole:freemint', [R(A, 'fm')]);
    await onInteraction(it);
    assert.match(last(it), /Wallet panel updated in <#a-wallet>/);
    assert.equal(inChannel('a-wallet').length, 1, 'still ONE panel');
    assert.deepEqual(ids(panel), ['wl:s:og', 'wl:s:wl', 'wl:s:freemint', 'wl:mine']);
    assert.deepEqual(buttonsOf(panel).slice(0, 3).map((b) => b.label), ['Submit OG Wallet', 'Submit WL Wallet', 'Submit Free Mint Wallet']);
    assert.equal(inChannel('a-wlog').length, 1, 'ONE admin panel');
    // the same role for two lists: refused, nothing changed
    it = setupPick(A, U(90), 'setup:wrole:wl', [R(A, 'og')]);
    await onInteraction(it);
    assert.match(last(it), /already the role of the \*\*OG\*\* list/);
    assert.deepEqual(tables.wallet_roles.map((r) => [r.list_key, r.role_id]), [['og', R(A, 'og')], ['wl', R(A, 'wl')], ['freemint', R(A, 'fm')]]);
    // a bot / integration role: refused
    it = setupPick(A, U(90), 'setup:wrole:wl', ['botrole'], { roles: [{ id: 'botrole', managed: true }] });
    await onInteraction(it);
    assert.match(last(it), /bot or integration/);
    // choose none = the list (and its button) is gone
    it = setupPick(A, U(90), 'setup:wrole:wl', []);
    await onInteraction(it);
    assert.deepEqual(ids(panel), ['wl:s:og', 'wl:s:freemint', 'wl:mine']);
    assert.ok(setupCmd.CHANNEL_KEYS.wallet && setupCmd.CHANNEL_KEYS.walletLog);
    // members cannot use /setup
    const m = setupPick(A, U(1), 'setup:wrole:og', [R(A, 'x')], { manage: false });
    await onInteraction(m);
    assert.match(last(m), /Only the boss or members with Manage Server/);
    assert.equal(tables.wallet_roles.find((r) => r.list_key === 'og').role_id, R(A, 'og'));
  });
  await test('/setup: a new wallet channel moves the panel there (old one deleted); "Post / refresh" never posts a second one', async () => {
    prepare(A);
    await onInteraction(setupPick(A, U(90), 'setup:menu', ['wpanel']));
    assert.equal(inChannel('a-wallet').length, 1);
    await onInteraction(setupPick(A, U(90), 'setup:menu', ['wpanel']));
    await onInteraction(setupPick(A, U(90), 'setup:menu', ['wpanel']));
    assert.equal(inChannel('a-wallet').length, 1, 'refresh edits, never re-posts');
    assert.equal(inChannel('a-wlog').length, 1);
    const it = setupPick(A, U(90), 'setup:ch:wallet', ['a-wallet2']);
    await onInteraction(it);
    assert.match(last(it), /Wallet submit channel .* is now <#a-wallet2>/);
    assert.match(last(it), /Wallet panel moved in <#a-wallet2>/);
    assert.equal(inChannel('a-wallet').length, 0, 'the old panel is gone');
    assert.equal(inChannel('a-wallet2').length, 1);
    assert.equal(settingsOf(A).panel_channel_id, 'a-wallet2');
  });
  await test('two refreshes at the same moment still make ONE panel; Discord not answering = no second panel', async () => {
    prepare(A);
    await Promise.all([wallets.ensurePanels(client, guildsFake[A]), wallets.ensurePanels(client, guildsFake[A]), wallets.ensurePanels(client, guildsFake[A])]);
    assert.equal(inChannel('a-wallet').length, 1);
    assert.equal(inChannel('a-wlog').length, 1);
    fetchDown = true;
    const r = await wallets.ensurePanels(client, guildsFake[A]);
    assert.equal(r.member.status, 'error');
    assert.equal(inChannel('a-wallet').length, 1, 'not posted again while Discord does not answer');
  });
  await test('startup: a deleted panel is posted again, an existing one is only edited; servers that do not use it are left alone', async () => {
    prepare(A);
    prepare(B, { lists: [] }); // B: no list role and never had a panel
    prepare(FREE); // locked: free plan
    let r = await wallets.startupPanels(client);
    assert.equal(inChannel('a-wallet').length, 1);
    assert.equal(inChannel('b-wallet').length, 0, 'B does not use wallet submissions');
    assert.equal(inChannel('f-wallet').length, 0, 'a locked server gets nothing');
    const first = inChannel('a-wallet')[0];
    r = await wallets.startupPanels(client);
    assert.equal(inChannel('a-wallet').length, 1, 'a restart never makes a second panel');
    assert.ok(first.edits.length >= 1);
    first.deleted = true; // an admin deleted the panel while the bot was offline
    r = await wallets.startupPanels(client);
    assert.equal(r.posted >= 1, true);
    assert.equal(inChannel('a-wallet').length, 1, 'posted again');
    assert.notEqual(inChannel('a-wallet')[0].id, first.id);
    assert.equal(settingsOf(A).panel_message_id, inChannel('a-wallet')[0].id);
    assert.ok(inChannel('home-wallet').length === 0, 'HΛVØCZ without lists or a panel: nothing posted');
  });
  await test('closed panel: Submit buttons disabled; Open (admin panel) enables them; missing permissions = clear error, nothing posted', async () => {
    prepare(A, { status: 'closed' });
    await wallets.ensurePanels(client, guildsFake[A]);
    const panel = inChannel('a-wallet')[0];
    assert.equal(buttonsOf(panel)[0].disabled, true);
    assert.equal(buttonsOf(panel).at(-1).custom_id, 'wl:mine');
    assert.notEqual(buttonsOf(panel).at(-1).disabled, true, 'My wallets always works');
    chanPerms['b-wallet'] = new Set([P.ViewChannel, P.SendMessages]);
    prepare(B);
    const r = await wallets.ensurePanels(client, guildsFake[B]);
    assert.match(r.member.error, /missing \*\*Embed Links\*\*/);
    assert.equal(inChannel('b-wallet').length, 0);
  });

  say('== 4. Admin panel (no slash command needed) ==');
  await test('admin buttons work only for admins (Manage Server or the bot owner)', async () => {
    prepare(A);
    setMember(A, U(1), [R(A, 'og')]);
    for (const id of ['wl:a:x:og', 'wl:a:x:*', 'wl:a:close', 'wl:a:open', 'wl:a:stats', 'wl:a:log', 'wl:a:ref']) {
      const it = press(A, U(1), id);
      await onInteraction(it);
      assert.match(last(it), /Only admins/, id);
      assert.equal(it.modal, null);
      wallets._test.lastPress.clear();
    }
    assert.equal(settingsOf(A).status, 'open');
    const owner = press(A, REMO, 'wl:a:stats');
    await onInteraction(owner);
    assert.match(last(owner), /Wallet submissions/);
  });
  await test('Open (with deadline modal) / Close / Log mode / Stats from the admin panel; panels follow', async () => {
    prepare(A, { status: 'closed' });
    await wallets.ensurePanels(client, guildsFake[A]);
    const admin = inChannel('a-wlog')[0];
    assert.ok(ids(admin).includes('wl:a:open'));
    assert.deepEqual(ids(admin).slice(0, 3), ['wl:a:x:og', 'wl:a:x:wl', 'wl:a:x:freemint']);
    assert.deepEqual(buttonsOf(admin).slice(0, 4).map((b) => b.label), ['Export OG CSV', 'Export WL CSV', 'Export Free Mint CSV', 'Export all (list column)']);
    let it = press(A, U(90), 'wl:a:open', { manage: true });
    await onInteraction(it);
    assert.equal(it.modal.custom_id, 'wl:a:om');
    it = press(A, U(90), 'wl:a:om', { manage: true, fields: { deadline: 'soon' } });
    await onInteraction(it);
    assert.match(last(it), /could not read the deadline/);
    assert.equal(settingsOf(A).status, 'closed');
    wallets._test.lastPress.clear();
    it = press(A, U(90), 'wl:a:om', { manage: true, fields: { deadline: '3d' } });
    await onInteraction(it);
    assert.match(last(it), /Open\*\* until <t:\d+:f>/);
    assert.ok(Math.abs(Date.parse(settingsOf(A).deadline) - (Date.now() + 3 * 86400000)) < 5000);
    assert.equal(buttonsOf(inChannel('a-wallet')[0])[0].disabled, false, 'the member panel is open now');
    assert.ok(ids(admin).includes('wl:a:close'));
    it = press(A, U(90), 'wl:a:log', { manage: true });
    await onInteraction(it);
    assert.equal(settingsOf(A).log_mode, 'short');
    assert.ok(buttonsOf(admin).some((b) => b.label === 'Log: short addresses'));
    setMember(A, U(1), [R(A, 'og')]);
    await submitAs(A, U(1), 'og', W1);
    const line = inChannel('a-wlog').find((m) => m.content.includes('OG'));
    assert.ok(line.content.includes(`${W1.slice(0, 4)}…${W1.slice(-4)}`) && !line.content.includes(W1), 'short mode');
    it = press(A, U(90), 'wl:a:stats', { manage: true });
    await onInteraction(it);
    assert.match(last(it), /Total submissions: \*\*1\*\*/);
    assert.match(last(it), /\*\*OG\*\*: 1/);
    assert.match(latest(admin).embeds[0].description, /\*\*OG\*\* \(<@&.*\): 1/);
    wallets._test.lastPress.clear();
    it = press(A, U(90), 'wl:a:close', { manage: true });
    await onInteraction(it);
    assert.equal(settingsOf(A).status, 'closed');
    assert.equal(buttonsOf(inChannel('a-wallet')[0])[0].disabled, true);
    assert.equal(inChannel('a-wlog').filter((m) => m.embeds.length).length, 1, 'still ONE admin panel');
  });
  await test('Export buttons: ephemeral CSV + wallet-only file, one list or all (list column), members who lost the role excluded and counted', async () => {
    prepare(A);
    setMember(A, U(1), [R(A, 'og'), R(A, 'wl')]);
    setMember(A, U(2), [R(A, 'og')]);
    setMember(A, U(3), [R(A, 'og')]);
    setMember(A, U(4), [R(A, 'freemint')]);
    await submitAs(A, U(1), 'og', W1);
    await submitAs(A, U(1), 'wl', W2);
    await submitAs(A, U(2), 'og', W2);
    await submitAs(A, U(3), 'og', W3);
    await submitAs(A, U(4), 'freemint', W4);
    setMember(A, U(3), []); // lost the OG role after submitting
    members[A].delete(U(4)); // left the server
    const before = sent.length;
    let it = press(A, U(90), 'wl:a:x:og', { manage: true });
    await onInteraction(it);
    let out = it.out.at(-1);
    assert.match(out.content, /\*\*2\*\* wallet\(s\) for the \*\*OG\*\* list/);
    assert.match(out.content, /1 excluded \(lost the list role or left the server\)/);
    assert.equal(out.files.length, 2);
    assert.match(out.files[0].name, /^wallets-OG-\d{4}-\d\d-\d\d\.csv$/);
    assert.match(out.files[1].name, /^wallets-OG-\d{4}-\d\d-\d\d-wallet-only\.csv$/);
    const lines = out.files[0].text.trim().split('\n');
    assert.equal(lines[0], 'wallet,list,discord_id,discord_username,submitted_at');
    assert.deepEqual(lines.slice(1).map((l) => l.split(',').slice(0, 3).join(',')), [`${W1},OG,${U(1)}`, `${W2},OG,${U(2)}`]);
    assert.equal(out.files[1].text, `wallet\n${W1}\n${W2}\n`);
    wallets._test.lastPress.clear();
    it = press(A, U(90), 'wl:a:x:*', { manage: true });
    await onInteraction(it);
    out = it.out.at(-1);
    assert.match(out.content, /\*\*3\*\* wallet\(s\) for all lists/);
    assert.match(out.content, /2 excluded/);
    assert.match(out.files[0].text, new RegExp(`${W2},WL,${U(1)}`));
    assert.match(out.files[0].text, new RegExp(`${W2},OG,${U(2)}`));
    assert.equal(out.files[0].text.includes(W3) || out.files[0].text.includes(W4), false);
    wallets._test.lastPress.clear();
    it = press(A, U(90), 'wl:a:x:freemint', { manage: true });
    await onInteraction(it);
    assert.match(last(it), /No wallets to export for the \*\*Free Mint\*\* list\.\n1 excluded/);
    assert.equal(sent.slice(before).filter((m) => m.files.length).length, 0, 'a file is never posted in a channel');
    assert.ok(inChannel('a-logs').some((m) => /exported/.test(m.embeds[0]?.title)));
  });
  await test('CSV: one constant for the columns, escaping, formula-injection guard', async () => {
    assert.deepEqual(wallets.CSV_COLUMNS, ['wallet', 'list', 'discord_id', 'discord_username', 'submitted_at']);
    assert.deepEqual(wallets.CSV_WALLET_ONLY_COLUMNS, ['wallet']);
    assert.equal(wallets.csvCell('a,b'), '"a,b"');
    assert.equal(wallets.csvCell('say "hi"'), '"say ""hi"""');
    assert.equal(wallets.csvCell('two\nlines'), '"two\nlines"');
    for (const c of ['=SUM(A1)', '+1', '-1', '@cmd', '\tx']) assert.ok(wallets.csvCell(c).startsWith("'") || wallets.csvCell(c).startsWith('"\''), c);
    assert.equal(wallets.csvCell('=1,2'), '"\'=1,2"');
    assert.equal(wallets.csvCell(W1), W1);
    prepare(A);
    setMember(A, U(1), [R(A, 'og')]);
    members[A].get(U(1)).user.username = '=cmd|evil,"x"';
    await submitAs(A, U(1), 'og', W1);
    const ex = await wallets.buildExport(guildsFake[A]);
    const lines = ex.csv.trim().split('\n');
    assert.ok(lines[1].startsWith(`${W1},OG,${U(1)},"'=cmd|evil,""x""",`), lines[1]);
    assert.match(lines[1], /,\d{4}-\d\d-\d\dT[\d:.]+Z$/);
    assert.match((await wallets.buildExport(guildsFake[A], { list: 'Diamond' })).error, /no list called "Diamond"/);
    assert.match((await wallets.buildExport(guildsFake[A], { columns: ['wallet', 'nope'] })).error, /Unknown CSV column/);
  });

  say('== 5. Seed phrase safety ==');
  await test('a seed phrase / private key in the modal: refused, never stored, never logged anywhere', async () => {
    prepare(A);
    setMember(A, U(1), [R(A, 'og')]);
    for (const secret of [SEED12, SEED24, PRIV58, PRIVHEX]) {
      const r = await submitAs(A, U(1), 'og', secret);
      assert.match(r.text, /Never share your seed phrase or private key/);
    }
    assert.equal(subsOf(A).length, 0);
    const everything = allText() + errors.join('\n') + JSON.stringify(tables);
    for (const secret of ['abandon ability', PRIV58, PRIVHEX]) assert.ok(!everything.includes(secret), 'the secret is nowhere');
  });

  say('== 6. Servers are separate; plans ==');
  await test('server A never sees server B: same wallet allowed in both, own settings, panels, export, stats, logs', async () => {
    prepare(A);
    prepare(B, { status: 'closed' });
    setMember(A, U(1), [R(A, 'og')]);
    setMember(B, U(2), [R(B, 'og')]);
    assert.match((await submitAs(A, U(1), 'og', W1)).text, /saved/);
    assert.match((await submitAs(B, U(2), 'og', W1)).button, /closed/, 'B is closed, A being open does not matter');
    settingsOf(B).status = 'open';
    assert.match((await submitAs(B, U(2), 'og', W1)).text, /saved/, 'the same wallet in another server is fine');
    // a member of B pressing A's role-less id cannot use B's role in A
    setMember(A, U(2), [R(B, 'og')]);
    assert.match((await submitAs(A, U(2), 'og', W2)).button, /only for/);
    const ex = await wallets.buildExport(guildsFake[A]);
    assert.equal(ex.count, 1);
    assert.ok(!ex.csv.includes(U(2)));
    assert.equal((await wallets.stats(A)).total, 1);
    await wallets.ensurePanels(client, guildsFake[A]);
    await wallets.ensurePanels(client, guildsFake[B]);
    assert.equal(inChannel('a-wallet').length, 1);
    assert.equal(inChannel('b-wallet').length, 1);
    assert.equal(inChannel('b-logs').filter((m) => m.embeds[0]?.title?.includes('admin')).length, 1, 'B has no wallet log: its admin panel is in its PRIVATE logs channel');
    assert.equal(inChannel('b-logs').filter((m) => m.content.includes(W1)).length, 1, 'and its submission lines');
    const rm = slash(A, U(90), 'remove', { user: { id: U(2) } });
    await onInteraction(rm);
    assert.match(last(rm), /no saved wallet in this server/);
    assert.equal(subsOf(B).length, 1, "A cannot remove B's wallet");
  });
  await test('HΛVØCZ: always on, channel from .env (WALLET_CHANNEL_ID), panels + lines in the private logs channel', async () => {
    prepare(HOME);
    setMember(HOME, U(1), [R(HOME, 'wl')]);
    assert.equal(plans.hasFeature(HOME, 'wallets'), true);
    const r = await wallets.ensurePanels(client, guildsFake[HOME]);
    assert.equal(r.member.status, 'posted');
    assert.equal(inChannel('home-wallet').length, 1);
    assert.equal(inChannel('home-logs').length, 1, 'the admin panel (no wallet log channel set)');
    assert.match((await submitAs(HOME, U(1), 'wl', W1)).text, /saved for \*\*WL\*\*/);
    assert.equal(inChannel('home-logs').filter((m) => m.content.includes(W1)).length, 1);
  });
  await test('free-plan server: buttons, admin buttons, /setup wallet options and /wallet are locked; nothing posted', async () => {
    prepare(FREE);
    setMember(FREE, U(1), [R(FREE, 'og')]);
    assert.equal(plans.hasFeature(FREE, 'wallets'), false);
    assert.equal(plans.hasFeature(A, 'wallets'), true);
    const it = slash(FREE, U(92), 'panel');
    await onInteraction(it);
    assert.match(last(it), /premium feature/);
    const b = press(FREE, U(1), 'wl:s:og');
    await onInteraction(b);
    assert.equal(b.modal, null);
    assert.match(last(b), /not available/);
    const m = press(FREE, U(1), 'wl:m:og', { wallet: W1 });
    await onInteraction(m);
    const adm = press(FREE, U(92), 'wl:a:x:og', { manage: true });
    await onInteraction(adm);
    assert.match(last(adm), /premium feature/);
    assert.equal(adm.out.some((o) => o.files.length), false);
    const s = setupPick(FREE, U(92), 'setup:menu', ['wpanel']);
    await onInteraction(s);
    assert.match(last(s), /premium feature/);
    const s2 = setupPick(FREE, U(92), 'setup:wrole:og', [R(FREE, 'x')]);
    await onInteraction(s2);
    assert.match(last(s2), /premium feature/);
    assert.equal((await wallets.ensurePanels(client, guildsFake[FREE])).locked, true);
    assert.equal(subsOf(FREE).length, 0);
    assert.equal(sent.length, 0);
  });

  say('== 7. Restart, spam, errors, /wallet (optional) ==');
  await test('the buttons keep working after a restart (nothing lives only in memory)', async () => {
    prepare(A);
    setMember(A, U(1), [R(A, 'og')]);
    await wallets.ensurePanels(client, guildsFake[A]);
    const id = ids(inChannel('a-wallet')[0])[0];
    for (const k of Object.keys(require.cache)) if (k.includes(`${require('path').sep}src${require('path').sep}`) && !k.endsWith('db.js')) delete require.cache[k];
    wallets = require(src('wallets.js'));
    command = require(src('commands/wallet.js'));
    onInteraction = require(src('events/interactionCreate.js'));
    guilds = require(src('guilds.js'));
    plans = require(src('plans.js'));
    await guilds.load();
    client.commands = new Map([['wallet', command]]);
    const b = press(A, U(1), id);
    await onInteraction(b);
    assert.equal(b.modal?.custom_id, 'wl:m:og');
    const m = press(A, U(1), 'wl:m:og', { wallet: W1 });
    await onInteraction(m);
    assert.match(last(m), /saved/);
    await wallets.startupPanels(client);
    assert.equal(inChannel('a-wallet').length, 1);
  });
  await test('button spam is rate-limited per member; bots are ignored; a database error is logged without the wallet', async () => {
    prepare(A);
    setMember(A, U(1), [R(A, 'og')]);
    const a = press(A, U(1), 'wl:mine');
    await onInteraction(a);
    const b = press(A, U(1), 'wl:mine');
    await onInteraction(b);
    assert.match(last(b), /one click at a time/);
    const bot = press(A, U(3), 'wl:s:og', { bot: true });
    await onInteraction(bot);
    assert.equal(bot.out.length + (bot.modal ? 1 : 0), 0);
    wallets._test.lastPress.clear();
    rpcFail = true;
    const r = await submitAs(A, U(1), 'og', W2);
    assert.match(r.text, /Something went wrong.*not changed/);
    const err = inChannel('a-logs').find((m) => /Wallet error/.test(m.embeds[0]?.title));
    assert.ok(err);
    assert.ok(!JSON.stringify(err).includes(W2));
  });
  await test('/wallet still works: roles add (list key) / list / remove, panel, stats, check, remove one list, export; members refused', async () => {
    let it = slash(A, U(90), 'add', { role: { id: R(A, 'pub') }, label: 'Public', priority: 5 }, { group: 'roles' });
    await onInteraction(it);
    assert.match(last(it), /→ \*\*Public\*\* \(priority 5\)/);
    assert.equal(tables.wallet_roles[0].list_key, 'public');
    it = slash(A, U(90), 'add', { role: { id: R(A, 'og') }, label: 'og' }, { group: 'roles' });
    await onInteraction(it);
    assert.deepEqual(tables.wallet_roles.map((r) => [r.list_key, r.label]), [['public', 'Public'], ['og', 'OG']], 'a built-in list keeps its name');
    it = slash(A, U(90), 'add', { role: { id: R(A, 'wl') }, label: '=HYPERLINK("x")' }, { group: 'roles' });
    await onInteraction(it);
    assert.match(last(it), /list name must be/);
    it = slash(A, U(90), 'list', {}, { group: 'roles' });
    await onInteraction(it);
    assert.match(last(it), new RegExp(`\\*\\*Public\\*\\* · <@&${R(A, 'pub')}> · priority 5`));
    assert.equal(inChannel('a-wallet').length, 1, 'roles add already posted the panel');
    await wallets.saveSettings(A, { status: 'open' });
    it = slash(A, U(90), 'panel');
    await onInteraction(it);
    assert.match(last(it), /Wallet panel updated in <#a-wallet>/);
    assert.equal(inChannel('a-wallet').length, 1);
    assert.deepEqual(ids(inChannel('a-wallet')[0]), ['wl:s:og', 'wl:s:public', 'wl:mine'], 'OG first, then the others');
    setMember(A, U(1), [R(A, 'og'), R(A, 'pub')]);
    await submitAs(A, U(1), 'og', W1);
    await submitAs(A, U(1), 'public', W2);
    it = slash(A, U(90), 'check', { user: { id: U(1) } });
    await onInteraction(it);
    assert.match(last(it), new RegExp(`\\*\\*OG\\*\\*: \`${W1}\``));
    assert.match(last(it), /Lists now: \*\*OG, Public\*\*/);
    it = slash(A, U(90), 'stats');
    await onInteraction(it);
    assert.match(last(it), /Total submissions: \*\*2\*\* · members: \*\*1\*\* · unique wallets: \*\*2\*\*/);
    it = slash(A, U(90), 'export', { list: 'public', wallet_only: true });
    await onInteraction(it);
    assert.equal(it.out.at(-1).files[0].text, `wallet\n${W2}\n`);
    it = slash(A, U(90), 'remove', { user: { id: U(1) }, list: 'og' });
    await onInteraction(it);
    assert.match(last(it), /Removed the wallet of/);
    assert.deepEqual(subsOf(A).map((s) => s.list_key), ['public']);
    const member = slash(A, U(1), 'export', {}, { manage: false });
    await onInteraction(member);
    assert.match(last(member), /Only admins/);
    it = slash(A, U(90), 'remove', { role: { id: R(A, 'pub') } }, { group: 'roles' });
    await onInteraction(it);
    assert.match(last(it), /no longer mapped/);
    assert.deepEqual(ids(inChannel('a-wallet')[0]), ['wl:s:og', 'wl:mine'], 'the panel follows');
  });
  await test('/setup and the wallet log: a public wallet log channel gets a warning; the wallet channels stay in the setup', async () => {
    publicChannels.add('a-wlog');
    assert.match(wallets.publicLogWarning(guildsFake[A], channels['a-wlog']), /Everyone can see this channel/);
    assert.equal(wallets.publicLogWarning(guildsFake[A], channels['a-logs']), '');
    const setup = require(src('setup.js'));
    assert.equal(setup.KEYS.wallet.name, 'wallet-submit');
    assert.equal(setup.KEYS.walletLog.private, true);
    assert.ok(setup.HOME_CREATE_KEYS.includes('wallet') && setup.HOME_CREATE_KEYS.includes('walletLog'));
    const it = setupPick(A, U(90), 'setup:menu', ['ch:walletLog']);
    await onInteraction(it);
    const menu = JSON.stringify(it.out);
    for (const v of ['wrole:og', 'wrole:wl', 'wrole:freemint', 'wpanel']) assert.ok(menu.includes(v), v);
    assert.ok(menu.includes('Wallet list role: Free Mint Access'));
  });
  await test('/help and /status show the wallet lines (also in a locked free server)', async () => {
    const help = require(src('commands/help.js'));
    const status = require(src('commands/status.js'));
    for (const g of [A, FREE]) {
      const mk = () => ({ ...slash(g, U(90), ''), commandName: 'help' });
      const h = mk();
      await help.execute(h);
      const helpText = JSON.stringify(h.out);
      assert.match(helpText, /No command needed/);
      assert.match(helpText, /Submit Wallet/);
      for (const f of h.out[0].embeds[0].fields) assert.ok(f.value.length <= 1024, f.name);
      const s = mk();
      s.guild.members.me = { id: BOT, permissions: { has: () => true } };
      await status.execute(s);
      const st = JSON.stringify(s.out);
      assert.match(st, /Wallet submit: <#\w-wallet>/);
      assert.match(st, g === A ? /\(available\)/ : /locked: premium/);
      s.guild.members.me = { id: BOT };
    }
  });

  // ================================================================ wallet-v3 (the live /setup crash + owner's checks)
  say('== 8. wallet-v3: /setup never crashes, panels, roles, duplicates ==');
  const setupCmd = require(src('commands/setup.js'));
  client.commands.set('setup', setupCmd);
  // /setup typed in a server, through the real interactionCreate router
  function setupSlash(guildId, userId = REMO) {
    const g = guildsFake[guildId];
    g.channels.fetch ||= async () => new Map(Object.values(channels).filter((c) => c.guildId === guildId && !c.deleted).map((c) => [c.id, c]));
    g.channels.cache.has ||= (id) => !!channels[id] && channels[id].guildId === guildId && !channels[id].deleted;
    const it = slash(guildId, userId, null, {}, { manage: true });
    it.commandName = 'setup';
    it.deferReply = async () => {};
    return it;
  }
  const menuOf = (it) => {
    const msg = it.out.at(-1);
    const menu = (msg.components || []).flatMap((r) => r.components || []).find((c) => c.custom_id === 'setup:menu');
    return menu ? menu.options.map((o) => o.value) : [];
  };
  const crashed = (it) => it.out.some((m) => /Something went wrong/.test(m.content || ''));
  // what the live server had: a NEW src/commands/setup.js with an OLD src/wallets.js (wallet-v1: no BUILTIN_LISTS)
  async function withOldWalletsFile(fn) {
    const real = require.cache[src('wallets.js')].exports;
    const old = { ...real };
    for (const k of ['BUILTIN_LISTS', 'listsOf', 'setListRole', 'ensurePanels', 'panelNote', 'startupPanels', 'publicLogWarning']) delete old[k];
    require.cache[src('wallets.js')].exports = old;
    try {
      return await fn();
    } finally {
      require.cache[src('wallets.js')].exports = real;
    }
  }

  await test('/setup opens in HΛVØCZ AND a customer server, with and without wallet settings: wallet channels + the 3 role selectors', async () => {
    for (const [g, withWallet] of [[HOME, false], [HOME, true], [A, false], [A, true]]) {
      if (withWallet) prepare(g);
      const it = setupSlash(g);
      await onInteraction(it);
      assert.ok(!crashed(it), `no crash in ${g === HOME ? 'HΛVØCZ' : 'customer'} (${withWallet ? 'with' : 'without'} wallet settings): ${errors.join(' | ').slice(0, 600)}`);
      const content = it.out.at(-1).content;
      assert.ok(content.startsWith(`-# build: ${require('../src/build').BUILD}`), content.slice(0, 40));
      const v = menuOf(it);
      for (const want of ['ch:wallet', 'ch:walletLog', 'wrole:og', 'wrole:wl', 'wrole:freemint', 'wpanel']) assert.ok(v.includes(want), `${want} in the menu (${g})`);
      assert.ok(v.length <= 25, 'Discord allows 25 options');
      assert.match(content, /Wallet list roles: OG: .* · WL: .* · Free Mint: /);
      if (withWallet) assert.match(content, /OG: <@&[^>]*-og>/);
      assert.ok(!/Outdated file/.test(content));
      tables.wallet_roles = [];
      tables.wallet_settings = [];
    }
    // the labels the admin sees
    const it = setupSlash(A);
    await onInteraction(it);
    const opts = it.out.at(-1).components[0].components[0].options.map((o) => o.label);
    for (const l of ['Wallet submit channel (the Submit Wallet panel)', 'Wallet list role: OG', 'Wallet list role: WL', 'Wallet list role: Free Mint Access']) assert.ok(opts.includes(l), l);
  });

  await test('THE live crash: new setup.js + OLD wallets.js -> /setup still opens (HΛVØCZ + customer), names the outdated file, logs the missing item', async () => {
    await withOldWalletsFile(async () => {
      for (const g of [HOME, A]) {
        const it = setupSlash(g);
        await onInteraction(it);
        assert.ok(!crashed(it), 'no "Something went wrong"');
        const content = it.out.at(-1).content;
        assert.match(content, /Outdated file\(s\) on the server: src\/wallets\.js/);
        assert.match(content, /Wallet list roles: \*\(not available: src\/wallets\.js on the server is outdated/);
        const v = menuOf(it);
        assert.ok(v.includes('ch:control') && v.includes('ch:wallet'), 'every other option is still there');
        assert.ok(!v.some((x) => x.startsWith('wrole:')), 'no role picker without the list definitions');
      }
      assert.ok(errors.some((e) => e.includes('[setup] BUILTIN_LISTS in src/wallets.js') && e.includes('is missing')), errors.join(' | '));
      // an old menu message still on screen: picking a wallet role is answered, never a crash
      const pick = setupPick(A, U(90), 'setup:wrole:og', [R(A, 'og')]);
      await onInteraction(pick);
      assert.ok(!crashed(pick));
      assert.equal(tables.wallet_roles.length, 0, 'nothing saved');
      // choosing the wallet channel still saves; the panel note says why no panel came
      const ch = setupPick(A, U(90), 'setup:ch:wallet', ['a-wallet2']);
      await onInteraction(ch);
      assert.ok(!crashed(ch));
      assert.match(last(ch), /is now <#a-wallet2>/);
      assert.match(last(ch), /wallet panels could not be posted: src\/wallets\.js on the server is outdated/);
    });
    assert.deepEqual(require(src('buildCheck.js')).staleFiles(), [], 'with the real file nothing is outdated');
  });

  await test('saving the wallet channels and the 3 roles in /setup persists PER SERVER (A, B and HΛVØCZ separate)', async () => {
    for (const [g, sub, log] of [[A, 'a-wallet2', 'a-logs'], [B, 'b-wallet2', 'b-wlog'], [HOME, 'home-wallet2', 'home-wlog']]) {
      await onInteraction(setupPick(g, REMO, 'setup:ch:wallet', [sub]));
      await onInteraction(setupPick(g, REMO, 'setup:ch:walletLog', [log]));
      for (const k of ['og', 'wl', 'freemint']) await onInteraction(setupPick(g, REMO, `setup:wrole:${k}`, [R(g, k)]));
    }
    for (const [g, sub, log] of [[A, 'a-wallet2', 'a-logs'], [B, 'b-wallet2', 'b-wlog'], [HOME, 'home-wallet2', 'home-wlog']]) {
      const row = tables.guilds.find((r) => r.guild_id === g);
      assert.equal(row.settings.channels.wallet, sub, `${g} wallet channel saved in its own row`);
      assert.equal(row.settings.channels.walletLog, log);
      assert.deepEqual(tables.wallet_roles.filter((r) => r.guild_id === g).map((r) => r.list_key).sort(), ['freemint', 'og', 'wl']);
    }
    await guilds.load(); // a restart reads the same
    assert.equal(guilds.getFeatureChannel(guilds.settings(A), 'wallet'), 'a-wallet2');
    assert.equal(guilds.getFeatureChannel(guilds.settings(B), 'wallet'), 'b-wallet2');
    assert.equal(guilds.getFeatureChannel(guilds.settings(HOME), 'wallet'), 'home-wallet2', 'HΛVØCZ: /setup wins over WALLET_CHANNEL_ID');
    // one panel + one admin panel per server, in its own channels
    for (const [sub, log] of [['a-wallet2', 'a-logs'], ['b-wallet2', 'b-wlog'], ['home-wallet2', 'home-wlog']]) {
      assert.equal(inChannel(sub).length, 1, `${sub}: one panel`);
      assert.equal(inChannel(log).filter((m) => (m.embeds[0]?.title || '').includes('admin')).length, 1, `${log}: one admin panel`);
      assert.deepEqual(ids(inChannel(sub)[0]), ['wl:s:og', 'wl:s:wl', 'wl:s:freemint', 'wl:mine']);
    }
  });

  await test('roles per button: all three roles = all three lists; one role = only its list; no role = polite refusal everywhere', async () => {
    prepare(A);
    setMember(A, U(1), [R(A, 'og'), R(A, 'wl'), R(A, 'freemint')]);
    setMember(A, U(2), [R(A, 'freemint')]);
    setMember(A, U(3), []);
    const r1 = await submitAs(A, U(1), 'og', W1);
    const r2 = await submitAs(A, U(1), 'wl', W2);
    const r3 = await submitAs(A, U(1), 'freemint', W3);
    assert.match(r1.text, /saved for \*\*OG\*\*/);
    assert.match(r2.text, /saved for \*\*WL\*\*/);
    assert.match(r3.text, /saved for \*\*Free Mint\*\*/);
    assert.equal(tables.wallet_submissions.filter((s) => s.user_id === U(1)).length, 3);
    assert.match((await submitAs(A, U(2), 'og', W4)).button, /only for <@&200000000000000002-og> holders.*You can submit in: \*\*Free Mint\*\*/);
    assert.match((await submitAs(A, U(2), 'freemint', W4)).text, /saved for \*\*Free Mint\*\*/);
    for (const k of ['og', 'wl', 'freemint']) {
      const r = await submitAs(A, U(3), k, W4);
      assert.match(r.button, /🙏 This list is only for .* holders\./);
      assert.ok(!/You can submit in/.test(r.button));
    }
    // the same wallet by two members in one list: refused; the first member's wallet is untouched
    setMember(A, U(4), [R(A, 'og')]);
    assert.match((await submitAs(A, U(4), 'og', W1)).text, /already submitted in the \*\*OG\*\* list by \*\*another member\*\*/);
    assert.equal(tables.wallet_submissions.find((s) => s.user_id === U(1) && s.list_key === 'og').wallet, W1);
  });

  await test('one Discord interaction reaching two copies of the bot is handled ONCE (wallet submit, /setup save)', async () => {
    prepare(A);
    setMember(A, U(1), [R(A, 'og')]);
    const b = press(A, U(1), 'wl:s:og');
    await onInteraction(b);
    wallets._test.lastPress.clear();
    const m = press(A, U(1), b.modal.custom_id, { wallet: W1 });
    const sameEvent = { ...m, out: [] };
    sameEvent.editReply = async (x) => sameEvent.out.push(flat(x));
    sameEvent.deferReply = async () => {};
    await onInteraction(m);
    wallets._test.lastPress.clear();
    await onInteraction(sameEvent); // the other copy gets the SAME interaction id
    assert.equal(sameEvent.out.length, 0, 'the second copy says nothing');
    assert.equal(inChannel('a-wlog').filter((x) => x.content.includes(W1)).length, 1, 'ONE log line');
    const s = setupPick(A, U(90), 'setup:ch:wallet', ['a-wallet2']);
    await onInteraction(s);
    await onInteraction({ ...s, out: [] });
    assert.equal(inChannel('a-wallet2').length, 1, 'ONE panel');
  });

  say(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
