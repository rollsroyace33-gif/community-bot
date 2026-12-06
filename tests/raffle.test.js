// Points raffles: /raffle, Join / Buy more, atomic ticket buying, weighted draw, cancel + refund, restart, isolation.
// Run: node tests/raffle.test.js
// Fully offline: Discord and Supabase are faked. Nothing is sent anywhere.
// The fake database runs the SAME rules as supabase/migration_raffle.sql (raffle_join / raffle_cancel / raffle_close),
// including the row locks, with pauses between every read and write so that concurrent calls really interleave.
const assert = require('assert');

const HOME = '100000000000000001';
const A = '200000000000000002'; // customer server in its trial (premium)
const B = '400000000000000004'; // another customer server in its trial
const FREE = '300000000000000003'; // customer server on the free plan
const REMO = '111111111111111110';
const BOT = '999999999999999999';
const U = (n) => `5000000000000000${String(n).padStart(2, '0')}`;
Object.assign(process.env, {
  DISCORD_TOKEN: 'x', CLIENT_ID: 'x', GUILD_ID: HOME, HOME_GUILD_ID: HOME, OWNER_ID: REMO, SUPABASE_URL: 'http://fake', SUPABASE_SERVICE_KEY: 'x',
  AI_PROVIDER: 'openai', OPENAI_API_KEY: 'x', BOSS_USER_ID: REMO, TRIAL_DAYS: '15', SUPPORT_CONTACT: 'Contact remo.sol to pay.',
  LOGS_CHANNEL_ID: 'home-logs', REDEEM_LOGS_CHANNEL_ID: 'home-logs', MARKETPLACE_CHANNEL_ID: 'home-shop', RAFFLE_CHANNEL_ID: 'home-raffle', CONTROL_CHANNEL_ID: 'home-ctl', TIMEZONE: 'UTC',
});
const src = (p) => require.resolve(`../src/${p}`);

// ---------------------------------------------------------------- fake Supabase
const tables = { guilds: [], users: [], point_log: [], raffles: [], raffle_entries: [] };
const clone = (o) => (o === undefined ? o : JSON.parse(JSON.stringify(o)));
const pause = () => new Promise((r) => setImmediate(r));
let nextId = 1;
// row locks ("select ... for update"): one holder at a time, released at the end of the transaction
const locks = new Map();
async function lock(key) {
  while (locks.has(key)) await locks.get(key).p;
  let release;
  const p = new Promise((r) => (release = r));
  locks.set(key, { p, release });
}
function unlockAll(keys) {
  for (const k of keys) {
    const l = locks.get(k);
    locks.delete(k);
    l?.release();
  }
}
const nowIso = () => new Date().toISOString();
let rpcFail = null; // name of an rpc that fails once (simulated database error)

async function raffleJoin(a) {
  const held = [];
  try {
    if (!(a.p_tickets >= 1 && a.p_tickets <= 1000)) return { ok: false, code: 'bad_amount' };
    await lock(`raffle:${a.p_raffle}`); held.push(`raffle:${a.p_raffle}`);
    await pause();
    const r = tables.raffles.find((x) => x.id === a.p_raffle && x.guild_id === a.p_guild);
    if (!r) return { ok: false, code: 'not_found' };
    if (r.status !== 'open' || Date.parse(r.ends_at) <= Date.now()) return { ok: false, code: 'closed' };
    await pause();
    const e = tables.raffle_entries.find((x) => x.raffle_id === a.p_raffle && x.user_id === a.p_user);
    const have = e ? e.tickets : 0;
    if (have + a.p_tickets > r.max_tickets_per_user) return { ok: false, code: 'max_user', tickets: have, max: r.max_tickets_per_user };
    if (r.max_total_tickets !== null && r.tickets_sold + a.p_tickets > r.max_total_tickets) return { ok: false, code: 'sold_out', tickets: have, left: Math.max(0, r.max_total_tickets - r.tickets_sold) };
    const cost = r.entry_cost * a.p_tickets;
    await lock(`user:${a.p_guild}:${a.p_user}`); held.push(`user:${a.p_guild}:${a.p_user}`);
    let u = tables.users.find((x) => x.guild_id === a.p_guild && x.user_id === a.p_user);
    if (!u) tables.users.push((u = { guild_id: a.p_guild, user_id: a.p_user, points: 0 }));
    await pause();
    const balance = u.points;
    if (balance < cost) return { ok: false, code: 'no_points', balance, cost, tickets: have };
    await pause();
    if (cost > 0) {
      u.points = balance - cost;
      assert.ok(u.points >= 0, 'check (points >= 0)');
      tables.point_log.push({ guild_id: a.p_guild, user_id: a.p_user, amount: -cost, reason: `raffle #${a.p_raffle} tickets x${a.p_tickets} user ${a.p_user}` });
    }
    await pause();
    if (e) Object.assign(e, { tickets: e.tickets + a.p_tickets, points_spent: e.points_spent + cost });
    else tables.raffle_entries.push({ raffle_id: a.p_raffle, guild_id: a.p_guild, user_id: a.p_user, tickets: a.p_tickets, points_spent: cost, refunded: false });
    r.tickets_sold += a.p_tickets;
    if (!have) r.entrants += 1;
    return { ok: true, code: 'ok', tickets: have + a.p_tickets, balance: u.points, cost, tickets_sold: r.tickets_sold, entrants: r.entrants };
  } finally {
    unlockAll(held);
  }
}
async function raffleCancel(a) {
  const held = [];
  try {
    await lock(`raffle:${a.p_raffle}`); held.push(`raffle:${a.p_raffle}`);
    await pause();
    const r = tables.raffles.find((x) => x.id === a.p_raffle && x.guild_id === a.p_guild);
    if (!r) return { ok: false, code: 'not_found' };
    if (r.status !== 'open') return { ok: false, code: 'not_open', status: r.status };
    Object.assign(r, { status: 'cancelled', settled: true, ended_at: nowIso() });
    let users = 0;
    let pts = 0;
    for (const e of tables.raffle_entries.filter((x) => x.raffle_id === a.p_raffle && !x.refunded && x.points_spent > 0)) {
      let u = tables.users.find((x) => x.guild_id === a.p_guild && x.user_id === e.user_id);
      if (!u) tables.users.push((u = { guild_id: a.p_guild, user_id: e.user_id, points: 0 }));
      u.points += e.points_spent;
      tables.point_log.push({ guild_id: a.p_guild, user_id: e.user_id, amount: e.points_spent, reason: `raffle #${a.p_raffle} refund user ${e.user_id}` });
      e.refunded = true;
      users++;
      pts += e.points_spent;
    }
    return { ok: true, code: 'ok', refunded_users: users, refunded_points: pts };
  } finally {
    unlockAll(held);
  }
}
async function raffleClose(a) {
  const held = [];
  try {
    await lock(`raffle:${a.p_raffle}`); held.push(`raffle:${a.p_raffle}`);
    await pause();
    const r = tables.raffles.find((x) => x.id === a.p_raffle && x.guild_id === a.p_guild && x.status === 'open');
    if (!r) return null;
    Object.assign(r, { status: 'ended', ended_at: nowIso() });
    return clone(r);
  } finally {
    unlockAll(held);
  }
}

const fakeDb = {
  async rpc(name, a) {
    if (rpcFail === name) {
      rpcFail = null;
      return { data: null, error: { message: 'simulated database error' } };
    }
    if (name === 'raffle_join') return { data: await raffleJoin(a), error: null };
    if (name === 'raffle_cancel') return { data: await raffleCancel(a), error: null };
    if (name === 'raffle_close') return { data: await raffleClose(a), error: null };
    if (name === 'count_ai_call') return { data: 1, error: null };
    return { data: 0, error: null };
  },
  from(table) {
    const q = { op: 'select', f: [], single: false, head: false };
    const api = {
      select: (_c, o) => ((q.head = !!o?.head), api), order: () => ((q.desc = true), api), limit: () => api,
      eq: (k, v) => (q.f.push((r) => r[k] === v), api),
      lte: (k, v) => (q.f.push((r) => r[k] <= v), api),
      insert: (row) => ((q.op = 'insert'), (q.row = row), api),
      update: (p) => ((q.op = 'update'), (q.p = p), api),
      delete: () => ((q.op = 'delete'), api),
      single: () => ((q.single = true), api), maybeSingle: () => ((q.single = true), api),
      then: (res, rej) => Promise.resolve(run()).then(res, rej),
    };
    function run() {
      const rows = (tables[table] ||= []);
      if (q.op === 'insert') {
        const r = table === 'raffles'
          ? { id: nextId++, message_id: null, tickets_sold: 0, entrants: 0, settled: false, winner_ids: null, ended_at: null, created_at: nowIso(), ...clone(q.row) }
          : { ...clone(q.row) };
        rows.push(r);
        return { data: q.single ? clone(r) : [clone(r)], error: null };
      }
      let m = rows.filter((r) => q.f.every((f) => f(r)));
      if (q.op === 'delete') {
        for (const r of m) rows.splice(rows.indexOf(r), 1);
        return { data: null, error: null };
      }
      if (q.op === 'update') m.forEach((r) => Object.assign(r, clone(q.p)));
      if (q.head) return { count: m.length, data: null, error: null };
      if (q.desc) m = [...m].sort((a, b) => b.id - a.id);
      return { data: q.single ? (m[0] ? clone(m[0]) : null) : m.map(clone), error: null };
    }
    return api;
  },
};
require.cache[src('db.js')] = { id: src('db.js'), filename: src('db.js'), loaded: true, exports: fakeDb };
global.fetch = async () => ({ ok: true, status: 200, arrayBuffer: async () => new Uint8Array([137, 80, 78, 71, 1, 2, 3]).buffer });

// ---------------------------------------------------------------- fake Discord
const { PermissionFlagsBits: P } = require('discord.js');
const sent = [];
const channels = {};
const chanPerms = {};
const dms = [];
const closedDms = new Set();
const flat = (m) => ({
  content: m.content || '',
  embeds: (m.embeds || []).map((e) => e.toJSON?.() || e),
  components: (m.components || []).map((c) => c.toJSON?.() || c),
  files: (m.files || []).map((f) => f.name),
  allowedMentions: m.allowedMentions || null,
});
function chan(id, guildId) {
  return (channels[id] ||= {
    id, guildId, type: 0, name: id, isTextBased: () => true,
    permissionsFor: () => ({ has: (bit) => !chanPerms[id] || chanPerms[id].has(bit) }),
    send: async (m) => {
      if (chanPerms[id] && !chanPerms[id].has(P.SendMessages)) throw new Error('Missing Permissions');
      const rec = { id: `s${sent.length + 1}`, ch: id, edits: [], ...flat(m) };
      rec.edit = async (e) => (rec.edits.push(flat(e)), rec);
      rec.attachments = { first: () => (rec.files.length ? { url: `https://cdn.fake/${rec.files[0]}` } : undefined) };
      sent.push(rec);
      return rec;
    },
    messages: {
      fetch: async (mid) => {
        const rec = sent.find((r) => r.id === mid && r.ch === id && !r.deleted);
        if (!rec) throw new Error('Unknown Message');
        return rec;
      },
    },
  });
}
const guildsFake = {};
const client = {
  user: { id: BOT },
  channels: { fetch: async (id) => (channels[id] && !channels[id].deleted ? channels[id] : null) },
  guilds: { cache: { get: (id) => guildsFake[id] } },
  users: { fetch: async (id) => ({ id, send: async (m) => { if (closedDms.has(id)) throw new Error('Cannot send messages to this user'); dms.push({ to: id, ...flat(m) }); } }) },
};
for (const [id, name] of [[HOME, 'HΛVØCZ'], [A, 'Moon Cats'], [B, 'Sun Dogs'], [FREE, 'Free Frogs']]) {
  guildsFake[id] = { id, name, client, members: { me: { id: BOT } }, channels: { cache: { get: (c) => channels[c] } } };
}
// channels of every server
chan('home-raffle', HOME); chan('home-logs', HOME); chan('home-shop', HOME);
chan('a-raffle', A); chan('a-logs', A); chan('a-shop', A);
chan('b-raffle', B); chan('b-logs', B);
chan('f-raffle', FREE); chan('f-logs', FREE);

// a button / menu press
function press(guildId, userId, customId, { values = null, bot = false } = {}) {
  const it = {
    guildId, guild: guildsFake[guildId], client, customId, values, user: { id: userId, bot }, replied: false, deferred: false,
    memberPermissions: { has: () => false },
    inGuild: () => true, isAutocomplete: () => false, isChatInputCommand: () => false,
    isButton: () => !values, isStringSelectMenu: () => !!values, isRepliable: () => true,
    out: [],
    reply: async (m) => ((it.replied = true), it.out.push(flat(m))),
    deferReply: async () => (it.deferred = true),
    deferUpdate: async () => (it.deferred = true),
    editReply: async (m) => it.out.push(flat(typeof m === 'string' ? { content: m } : m)),
    followUp: async (m) => it.out.push(flat(m)),
  };
  return it;
}
// a /raffle command
function slash(guildId, userId, sub, opts = {}, { manage = true } = {}) {
  const it = {
    guildId, guild: guildsFake[guildId], client, commandName: 'raffle', user: { id: userId }, member: { roles: { cache: { has: () => false } } },
    memberPermissions: { has: (p) => manage && p === P.ManageGuild },
    inGuild: () => true, isAutocomplete: () => false, isChatInputCommand: () => true,
    options: {
      getSubcommand: () => sub, getString: (k) => opts[k] ?? null, getInteger: (k) => opts[k] ?? null, getAttachment: (k) => opts[k] ?? null,
    },
    out: [],
    reply: async (m) => it.out.push(flat(typeof m === 'string' ? { content: m } : m)), deferReply: async () => {},
    editReply: async (m) => it.out.push(flat(typeof m === 'string' ? { content: m } : m)),
  };
  return it;
}
const last = (it) => it.out[it.out.length - 1]?.content || '';

// ---------------------------------------------------------------- load the bot
const guilds = require(src('guilds.js'));
const plans = require(src('plans.js'));
const raffle = require(src('raffle.js'));
const command = require(src('commands/raffle.js'));
const onInteraction = require(src('events/interactionCreate.js'));
const setup = require(src('setup.js'));
client.commands = new Map([['raffle', command]]);

const quiet = { log: console.log };
Object.assign(console, { log: () => {}, debug: () => {}, warn: () => {}, error: () => {} });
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
    say(`FAIL  ${name}\n      ${String(err.stack).split('\n').slice(0, 5).join('\n      ')}`);
  }
}

const iso = (days) => new Date(Date.now() + days * 86400000).toISOString();
async function reset() {
  tables.users = [];
  tables.point_log = [];
  tables.raffles = [];
  tables.raffle_entries = [];
  sent.length = 0;
  dms.length = 0;
  closedDms.clear();
  for (const k of Object.keys(chanPerms)) delete chanPerms[k];
  for (const c of Object.values(channels)) c.deleted = false;
  raffle._test.lastPress.clear();
  raffle._test.inFlight.clear();
  raffle._test.busy.clear();
  rpcFail = null;
  tables.guilds = [
    { guild_id: HOME, name: 'HΛVØCZ', status: 'active', settings: {} },
    { guild_id: A, name: 'Moon Cats', status: 'active', boss_user_id: U(90), trial_ends_at: iso(10), settings: { channels: { raffle: 'a-raffle', logs: 'a-logs', marketplace: 'a-shop' } } },
    { guild_id: B, name: 'Sun Dogs', status: 'active', boss_user_id: U(91), trial_ends_at: iso(10), settings: { channels: { raffle: 'b-raffle', logs: 'b-logs' } } },
    { guild_id: FREE, name: 'Free Frogs', status: 'active', boss_user_id: U(92), trial_ends_at: iso(-1), settings: { channels: { raffle: 'f-raffle', logs: 'f-logs' } } },
  ];
  await guilds.load();
}
const setPoints = (guildId, userId, points) => {
  const u = tables.users.find((x) => x.guild_id === guildId && x.user_id === userId);
  if (u) u.points = points;
  else tables.users.push({ guild_id: guildId, user_id: userId, points });
};
const pointsOf = (guildId, userId) => tables.users.find((x) => x.guild_id === guildId && x.user_id === userId)?.points ?? null;
const row = (id) => tables.raffles.find((r) => r.id === id);
async function make(guildId, o = {}) {
  const res = await raffle.create({
    guild: guildsFake[guildId], client, hostId: o.hostId || U(90), title: 'Big raffle', prize: '1 SOL', entryCost: 10, winners: 1, maxPerUser: 1, maxTotal: null,
    endsAt: new Date(Date.now() + 3600000), image: null, ...o,
  });
  assert.ok(res.row, res.error);
  return res.row;
}
const pastDue = (id) => (row(id).ends_at = new Date(Date.now() - 1000).toISOString());
const inChannel = (ch) => sent.filter((m) => m.ch === ch);

(async () => {
  say('== 1. Create ==');
  await test('/raffle create posts the box in THIS server\'s raffle channel with Join + Buy more, and logs only to vexo-logs', async () => {
    const it = slash(A, U(90), 'create', { title: 'Moon raffle', prize: 'WL spot', entry_cost: 25, duration: '24h', winners: 2, max_tickets: 5, total_tickets: 100, image: { url: 'https://cdn/x.png', name: 'x.png', contentType: 'image/png', size: 100 } });
    await command.execute(it);
    assert.match(last(it), /The raffle is live/);
    const r = tables.raffles[0];
    assert.equal(r.guild_id, A);
    assert.equal(r.channel_id, 'a-raffle');
    assert.deepEqual([r.entry_cost, r.winners_count, r.max_tickets_per_user, r.max_total_tickets, r.image_name], [25, 2, 5, 100, 'raffle.png']);
    const box = inChannel('a-raffle')[0];
    assert.ok(box && r.message_id === box.id);
    const e = box.embeds[0];
    assert.match(e.title, /Moon raffle/);
    assert.equal(e.image.url, 'attachment://raffle.png');
    assert.deepEqual(box.files, ['raffle.png']);
    for (const f of ['Prize', 'Entry', 'Winners', 'Ends', 'Tickets sold', 'Entrants']) assert.ok(e.fields.some((x) => x.name.includes(f)), f);
    assert.ok(e.fields.some((x) => x.value === '25 points per ticket'));
    assert.ok(e.fields.some((x) => /<t:\d+:R>/.test(x.value)));
    const buttons = box.components[0].components.map((c) => c.custom_id);
    assert.deepEqual(buttons, [`rf:join:${r.id}`, `rf:more:${r.id}`]);
    assert.equal(inChannel('a-logs').length, 1);
    assert.match(inChannel('a-logs')[0].embeds[0].title, /Raffle created/);
    assert.equal(sent.length, 2, 'nothing anywhere else (no shop, no other server)');
  });
  await test('max 1 ticket per member: only the Join button; cost 0 shows "Free"', async () => {
    const r = await make(A, { entryCost: 0 });
    const box = inChannel('a-raffle')[0];
    assert.deepEqual(box.components[0].components.map((c) => c.custom_id), [`rf:join:${r.id}`]);
    assert.ok(box.embeds[0].fields.some((x) => x.name.includes('Entry') && x.value === 'Free'));
  });
  await test('input checks: cost, winners, tickets, duration, image', async () => {
    const bad = [
      [{ entryCost: -1 }, /entry cost/], [{ entryCost: raffle.MAX_COST + 1 }, /entry cost/], [{ entryCost: 1.5 }, /entry cost/],
      [{ winners: 0 }, /winners/], [{ winners: raffle.MAX_WINNERS + 1 }, /winners/],
      [{ maxPerUser: 0 }, /Max tickets/], [{ maxPerUser: raffle.MAX_PER_USER + 1 }, /Max tickets/],
      [{ maxTotal: 0 }, /total ticket cap/], [{ maxTotal: 2, winners: 3 }, /lower than the number of winners/],
      [{ endsAt: new Date(Date.now() - 1000) }, /future/], [{ endsAt: new Date(Date.now() + 31 * 86400000) }, /30 days/],
      [{ title: '  ' }, /title/], [{ prize: '' }, /prize/],
    ];
    for (const [o, re] of bad) {
      const res = await raffle.create({ guild: guildsFake[A], client, hostId: U(90), title: 'T', prize: 'P', entryCost: 1, winners: 1, maxPerUser: 1, maxTotal: null, endsAt: new Date(Date.now() + 3600000), ...o });
      assert.match(res.error || '', re, JSON.stringify(o));
    }
    assert.match(raffle.resolveEnd({ duration: '45d' }).error, /30 days/);
    assert.match(raffle.resolveEnd({ duration: 'soon' }).error, /could not read/);
    assert.ok(raffle.resolveEnd({ duration: '3d' }).endsAt);
    const it = slash(A, U(90), 'create', { title: 'x', prize: 'y', entry_cost: 1, duration: '1h', image: { url: 'u', name: 'doc.pdf', contentType: 'application/pdf', size: 10 } });
    await command.execute(it);
    assert.match(last(it), /not a picture/);
    const big = slash(A, U(90), 'create', { title: 'x', prize: 'y', entry_cost: 1, duration: '1h', image: { url: 'u', name: 'a.png', contentType: 'image/png', size: 9 * 1024 * 1024 } });
    await command.execute(big);
    assert.match(last(big), /too big/);
    assert.equal(tables.raffles.length, 0);
    assert.equal(sent.length, 0);
  });
  await test('raffle channel not set: "Raffle channel not set, run /setup", nothing posted anywhere', async () => {
    tables.guilds.find((g) => g.guild_id === A).settings.channels.raffle = '';
    await guilds.load();
    const it = slash(A, U(90), 'create', { title: 'x', prize: 'y', entry_cost: 1, duration: '1h' });
    await command.execute(it);
    assert.match(last(it), /^Raffle channel not set, run \/setup\.$/);
    assert.equal(sent.length, 0);
    assert.equal(tables.raffles.length, 0);
  });
  await test('a saved raffle channel that belongs to ANOTHER server is refused; the shop channel is never used', async () => {
    tables.guilds.find((g) => g.guild_id === A).settings.channels.raffle = 'b-raffle';
    await guilds.load();
    const it = slash(A, U(90), 'create', { title: 'x', prize: 'y', entry_cost: 1, duration: '1h' });
    await command.execute(it);
    assert.match(last(it), /cannot find the raffle channel/);
    tables.guilds.find((g) => g.guild_id === A).settings.channels.raffle = 'a-shop';
    await guilds.load();
    const it2 = slash(A, U(90), 'create', { title: 'x', prize: 'y', entry_cost: 1, duration: '1h' });
    await command.execute(it2);
    assert.match(last(it2), /Raffle channel not set/);
    assert.equal(sent.length, 0);
  });
  await test('missing permissions in the raffle channel are named clearly', async () => {
    chanPerms['a-raffle'] = new Set([P.ViewChannel, P.SendMessages]);
    const it = slash(A, U(90), 'create', { title: 'x', prize: 'y', entry_cost: 1, duration: '1h' });
    await command.execute(it);
    assert.match(last(it), /Embed Links, Attach Files/);
    assert.equal(sent.length, 0);
  });
  await test('HΛVØCZ: RAFFLE_CHANNEL_ID fallback works; a /setup choice wins; members without Manage Server are refused', async () => {
    const r = await make(HOME);
    assert.equal(r.channel_id, 'home-raffle');
    assert.equal(inChannel('home-logs').length, 1);
    chan('home-raffle-2', HOME);
    await guilds.patchSettings(HOME, { channels: { raffle: 'home-raffle-2' } });
    const r2 = await make(HOME);
    assert.equal(r2.channel_id, 'home-raffle-2');
    await guilds.patchSettings(HOME, { channels: { raffle: '' } });
    const it = slash(HOME, U(5), 'create', { title: 'x', prize: 'y', entry_cost: 1, duration: '1h' }, { manage: false });
    await command.execute(it);
    assert.match(last(it), /Only admins/);
    const owner = slash(A, REMO, 'list', {}, { manage: false }); // the bot owner may host anywhere
    await command.execute(owner);
    assert.match(last(owner), /Open/);
  });

  say('== 2. Buying tickets ==');
  await test('Join deducts the entry cost from THIS server\'s points; private confirmation with remaining points and tickets', async () => {
    const r = await make(A, { entryCost: 30 });
    setPoints(A, U(1), 100);
    const it = press(A, U(1), `rf:join:${r.id}`);
    await onInteraction(it);
    assert.equal(pointsOf(A, U(1)), 70);
    assert.match(last(it), /1 ticket\*\* for \*\*30 points/);
    assert.match(last(it), /Remaining points: \*\*70/);
    assert.equal(tables.raffle_entries[0].tickets, 1);
    assert.equal(row(r.id).tickets_sold, 1);
    assert.equal(row(r.id).entrants, 1);
    assert.ok(tables.point_log.some((l) => l.amount === -30 && l.guild_id === A));
  });
  await test('not enough points: rejected with balance and cost, nothing taken, no ticket', async () => {
    const r = await make(A, { entryCost: 50 });
    setPoints(A, U(2), 20);
    const it = press(A, U(2), `rf:join:${r.id}`);
    await onInteraction(it);
    assert.match(last(it), /Not enough points.*50 points.*20 points/s);
    assert.equal(pointsOf(A, U(2)), 20);
    assert.equal(tables.raffle_entries.length, 0);
    assert.equal(row(r.id).tickets_sold, 0);
  });
  await test('max tickets per member is enforced (Join twice, Buy more past the limit)', async () => {
    const r = await make(A, { entryCost: 1, maxPerUser: 3 });
    setPoints(A, U(3), 100);
    await onInteraction(press(A, U(3), `rf:join:${r.id}`));
    raffle._test.lastPress.clear();
    const again = press(A, U(3), `rf:join:${r.id}`);
    await onInteraction(again);
    assert.match(last(again), /already in with \*\*1 ticket/);
    raffle._test.lastPress.clear();
    const more = press(A, U(3), `rf:more:${r.id}`);
    await onInteraction(more);
    const menu = more.out[more.out.length - 1].components[0].components[0];
    assert.equal(menu.custom_id, `rf:qty:${r.id}`);
    assert.deepEqual(menu.options.map((o) => o.value), ['1', '2']); // only what is still allowed
    raffle._test.lastPress.clear();
    const tooMany = press(A, U(3), `rf:qty:${r.id}`, { values: ['5'] });
    await onInteraction(tooMany);
    assert.match(last(tooMany), /the most one member can have/);
    raffle._test.lastPress.clear();
    const two = press(A, U(3), `rf:qty:${r.id}`, { values: ['2'] });
    await onInteraction(two);
    assert.match(last(two), /now have \*\*3 tickets/);
    assert.equal(pointsOf(A, U(3)), 97);
    raffle._test.lastPress.clear();
    const full = press(A, U(3), `rf:more:${r.id}`);
    await onInteraction(full);
    assert.match(last(full), /the most one member can have/);
  });
  await test('total ticket cap: sold out is enforced', async () => {
    const r = await make(A, { entryCost: 0, maxPerUser: 5, maxTotal: 3 });
    const res1 = await raffle.buy(A, r.id, U(1), 2);
    const res2 = await raffle.buy(A, r.id, U(2), 2);
    const res3 = await raffle.buy(A, r.id, U(2), 1);
    const res4 = await raffle.buy(A, r.id, U(3), 1);
    assert.deepEqual([res1.ok, res2.code, res3.ok, res4.code], [true, 'sold_out', true, 'sold_out']);
    assert.equal(row(r.id).tickets_sold, 3);
  });
  await test('ATOMIC: 20 simultaneous buys by one member never double-spend or go below 0', async () => {
    const r = await make(A, { entryCost: 30, maxPerUser: 50 });
    setPoints(A, U(4), 100);
    const results = await Promise.all(Array.from({ length: 20 }, () => raffle.buy(A, r.id, U(4), 1)));
    assert.equal(results.filter((x) => x.ok).length, 3);
    assert.equal(results.filter((x) => x.code === 'no_points').length, 17);
    assert.equal(pointsOf(A, U(4)), 10);
    assert.equal(tables.raffle_entries.find((e) => e.user_id === U(4)).tickets, 3);
    assert.equal(row(r.id).tickets_sold, 3);
    assert.equal(row(r.id).entrants, 1);
    assert.equal(tables.point_log.filter((l) => l.user_id === U(4)).reduce((s, l) => s + l.amount, 0), -90);
  });
  await test('ATOMIC: many members at once against the per-member and total limits', async () => {
    const r = await make(A, { entryCost: 5, maxPerUser: 2, maxTotal: 7 });
    for (let i = 10; i < 20; i++) setPoints(A, U(i), 1000);
    const calls = [];
    for (let i = 10; i < 20; i++) for (let k = 0; k < 3; k++) calls.push(raffle.buy(A, r.id, U(i), 1));
    await Promise.all(calls);
    assert.equal(row(r.id).tickets_sold, 7);
    assert.ok(tables.raffle_entries.every((e) => e.tickets <= 2));
    assert.equal(tables.raffle_entries.reduce((s, e) => s + e.tickets, 0), 7);
    assert.equal(row(r.id).entrants, tables.raffle_entries.length);
    const spent = 10 * 1000 - tables.users.filter((u) => u.guild_id === A).reduce((s, u) => s + u.points, 0);
    assert.equal(spent, 7 * 5);
  });
  await test('button spam is rate-limited per member; bots are ignored', async () => {
    const r = await make(A, { entryCost: 0, maxPerUser: 10 });
    const first = press(A, U(5), `rf:join:${r.id}`);
    const second = press(A, U(5), `rf:join:${r.id}`);
    await Promise.all([onInteraction(first), onInteraction(second)]);
    assert.match(last(second), /one click at a time/);
    assert.equal(tables.raffle_entries.length, 1);
    const bot = press(A, U(6), `rf:join:${r.id}`, { bot: true });
    await onInteraction(bot);
    assert.equal(bot.out.length, 0);
    assert.equal(tables.raffle_entries.length, 1);
  });
  await test('a database error while buying: the member is told no points were taken, the error goes to vexo-logs only', async () => {
    const r = await make(A, { entryCost: 5 });
    setPoints(A, U(7), 50);
    rpcFail = 'raffle_join';
    const it = press(A, U(7), `rf:join:${r.id}`);
    await onInteraction(it);
    assert.match(last(it), /No points were taken/);
    assert.equal(pointsOf(A, U(7)), 50);
    assert.ok(inChannel('a-logs').some((m) => /Raffle error/.test(m.embeds[0]?.title)));
    assert.equal(inChannel('a-raffle').length, 1, 'only the box itself, no error in the raffle channel');
  });
  await test('the box updates live (tickets sold and entrants)', async () => {
    const r = await make(A, { entryCost: 0, maxPerUser: 3 });
    await onInteraction(press(A, U(8), `rf:join:${r.id}`));
    await new Promise((res) => setTimeout(res, 5200));
    const box = inChannel('a-raffle')[0];
    const e = box.edits[box.edits.length - 1].embeds[0];
    assert.equal(e.fields.find((f) => f.name.includes('Tickets sold')).value, '1');
    assert.equal(e.fields.find((f) => f.name.includes('Entrants')).value, '1');
  });

  say('== 3. Draw ==');
  await test('weighted draw: never the same member twice, exactly min(winners, entrants), weighted by tickets, secure random by default', async () => {
    const entries = [{ user_id: 'a', tickets: 1 }, { user_id: 'b', tickets: 5 }, { user_id: 'c', tickets: 2 }, { user_id: 'd', tickets: 0 }];
    for (let i = 0; i < 500; i++) {
      const w = raffle.weightedDraw(entries, 2);
      assert.equal(w.length, 2);
      assert.equal(new Set(w).size, 2);
      assert.ok(!w.includes('d'), 'no tickets = no chance');
    }
    assert.deepEqual(raffle.weightedDraw(entries, 10).sort(), ['a', 'b', 'c']); // winners > entrants
    assert.deepEqual(raffle.weightedDraw([], 3), []);
    let nine = 0;
    for (let i = 0; i < 4000; i++) if (raffle.weightedDraw([{ user_id: 'x', tickets: 9 }, { user_id: 'y', tickets: 1 }], 1)[0] === 'x') nine++;
    assert.ok(nine > 3400 && nine < 3800, `9 of 10 tickets should win about 90% (got ${nine / 40}%)`);
    // ties: exactly equal tickets get exactly equal ranges (checked with a counting random source)
    const seen = { p: 0, q: 0 };
    for (let k = 0; k < 4; k++) seen[raffle.weightedDraw([{ user_id: 'p', tickets: 2 }, { user_id: 'q', tickets: 2 }], 1, () => k)[0]]++;
    assert.deepEqual(seen, { p: 2, q: 2 });
  });
  await test('at the end time: winners drawn and announced in the raffle channel (pinged + DM), box disabled, points NOT refunded', async () => {
    const r = await make(A, { entryCost: 10, winners: 2, maxPerUser: 5 });
    for (const [n, t] of [[21, 1], [22, 3], [23, 2]]) {
      setPoints(A, U(n), 100);
      await raffle.buy(A, r.id, U(n), t);
    }
    closedDms.add(U(22));
    pastDue(r.id);
    await raffle.tick(client);
    const saved = row(r.id);
    assert.deepEqual([saved.status, saved.settled, saved.winner_ids.length, new Set(saved.winner_ids).size], ['ended', true, 2, 2]);
    const ann = inChannel('a-raffle').filter((m) => /RAFFLE WINNER/.test(m.content));
    assert.equal(ann.length, 1);
    assert.deepEqual(ann[0].allowedMentions.users.sort(), [...saved.winner_ids].sort());
    assert.equal(ann[0].embeds[0].fields.find((f) => f.name.includes('Entrants')).value, '3');
    const box = inChannel('a-raffle')[0];
    assert.ok(box.edits.at(-1).components[0].components.every((c) => c.disabled));
    assert.deepEqual([pointsOf(A, U(21)), pointsOf(A, U(22)), pointsOf(A, U(23))], [90, 70, 80]);
    assert.equal(dms.length, saved.winner_ids.filter((w) => w !== U(22)).length);
    const logs = inChannel('a-logs').map((m) => m.embeds[0].description).join('\n');
    assert.match(logs, /Winners \(2 of 2\)/);
    if (saved.winner_ids.includes(U(22))) assert.match(logs, /Could not DM/);
    assert.equal(sent.filter((m) => !['a-raffle', 'a-logs'].includes(m.ch)).length, 0);
  });
  await test('the announcement shows the prize picture', async () => {
    const r = await make(A, { image: { buffer: Buffer.from([1]), name: 'raffle.png' } });
    setPoints(A, U(24), 100);
    await raffle.buy(A, r.id, U(24), 1);
    pastDue(r.id);
    await raffle.tick(client);
    const ann = inChannel('a-raffle').find((m) => /RAFFLE WINNER/.test(m.content));
    assert.equal(ann.embeds[0].image.url, 'https://cdn.fake/raffle.png');
  });
  await test('no entrants: closed without winners, nobody pinged, no DM', async () => {
    const r = await make(A);
    pastDue(r.id);
    await raffle.tick(client);
    assert.deepEqual([row(r.id).status, row(r.id).settled, row(r.id).winner_ids], ['ended', true, []]);
    const end = inChannel('a-raffle').at(-1);
    assert.match(end.content, /Nobody entered/);
    assert.deepEqual(end.allowedMentions, { parse: [] });
    assert.equal(dms.length, 0);
  });
  await test('/raffle end draws now; buying after the draw is refused; a second end is refused', async () => {
    const r = await make(A, { entryCost: 0 });
    await raffle.buy(A, r.id, U(25), 1);
    const it = slash(A, U(90), 'end', { id: r.id });
    await command.execute(it);
    assert.match(last(it), /is drawn/);
    assert.deepEqual(row(r.id).winner_ids, [U(25)]);
    assert.equal((await raffle.buy(A, r.id, U(26), 1)).code, 'closed');
    raffle._test.lastPress.clear();
    const late = press(A, U(26), `rf:join:${r.id}`);
    await onInteraction(late);
    assert.match(last(late), /already closed/);
    const again = slash(A, U(90), 'end', { id: r.id });
    await command.execute(again);
    assert.match(last(again), /already ended/);
  });

  say('== 4. Cancel ==');
  await test('/raffle cancel refunds every member exactly what they spent, once', async () => {
    const r = await make(A, { entryCost: 15, maxPerUser: 4 });
    setPoints(A, U(31), 100);
    setPoints(A, U(32), 100);
    await raffle.buy(A, r.id, U(31), 1);
    await raffle.buy(A, r.id, U(32), 3);
    assert.deepEqual([pointsOf(A, U(31)), pointsOf(A, U(32))], [85, 55]);
    const it = slash(A, U(90), 'cancel', { id: r.id });
    await command.execute(it);
    assert.match(last(it), /60 points were refunded to 2 members/);
    assert.deepEqual([pointsOf(A, U(31)), pointsOf(A, U(32))], [100, 100]);
    assert.equal(row(r.id).status, 'cancelled');
    const again = slash(A, U(90), 'cancel', { id: r.id });
    await command.execute(again);
    assert.match(last(again), /not open anymore/);
    assert.deepEqual([pointsOf(A, U(31)), pointsOf(A, U(32))], [100, 100]);
    assert.ok(inChannel('a-raffle')[0].edits.at(-1).embeds[0].title.includes('Cancelled'));
    assert.ok(inChannel('a-logs').some((m) => /Raffle cancelled/.test(m.embeds[0].title)));
    await raffle.tick(client); // a cancelled raffle is never drawn
    assert.equal(inChannel('a-raffle').filter((m) => /WINNER|Raffle over/.test(m.content)).length, 0);
  });
  await test('cancel after the draw is refused (ticket points are not refunded after a draw)', async () => {
    const r = await make(A, { entryCost: 10 });
    setPoints(A, U(33), 10);
    await raffle.buy(A, r.id, U(33), 1);
    await raffle.finish(client, r.id, { by: U(90), guildId: A });
    const res = await raffle.cancel(client, r.id, { by: U(90), guildId: A });
    assert.match(res.error, /not open anymore/);
    assert.equal(pointsOf(A, U(33)), 0);
  });
  await test('cancel and draw at the same moment: exactly one wins, never both', async () => {
    const r = await make(A, { entryCost: 10 });
    setPoints(A, U(34), 10);
    await raffle.buy(A, r.id, U(34), 1);
    pastDue(r.id);
    const [c] = await Promise.all([raffle.cancel(client, r.id, { by: U(90), guildId: A }), raffle.tick(client)]);
    const s = row(r.id);
    if (s.status === 'cancelled') {
      assert.ok(c.row);
      assert.equal(pointsOf(A, U(34)), 10);
      assert.equal(inChannel('a-raffle').filter((m) => /WINNER/.test(m.content)).length, 0);
    } else {
      assert.ok(c.error);
      assert.equal(pointsOf(A, U(34)), 0);
      assert.equal(inChannel('a-raffle').filter((m) => /WINNER/.test(m.content)).length, 1);
    }
  });

  say('== 5. Restart ==');
  await test('restart: a raffle that ended while the bot was offline is drawn exactly once (startTimer + parallel ticks)', async () => {
    const r = await make(A, { entryCost: 0 });
    await raffle.buy(A, r.id, U(41), 1);
    pastDue(r.id);
    await Promise.all([raffle.startTimer(client), raffle.tick(client), raffle.finish(client, r.id)]);
    raffle.stopTimer();
    await raffle.tick(client);
    assert.equal(inChannel('a-raffle').filter((m) => /RAFFLE WINNER/.test(m.content)).length, 1);
    assert.equal(inChannel('a-logs').filter((m) => /Raffle ended/.test(m.embeds[0].title)).length, 1);
    assert.equal(row(r.id).settled, true);
  });
  await test('restart in the middle (closed + drawn, not announced): the SAME winners are announced, never drawn again', async () => {
    const r = await make(A, { entryCost: 0, winners: 1 });
    for (let i = 42; i < 48; i++) await raffle.buy(A, r.id, U(i), 1);
    Object.assign(row(r.id), { status: 'ended', ended_at: new Date().toISOString(), winner_ids: [U(45)], settled: false });
    await raffle.tick(client);
    assert.deepEqual(row(r.id).winner_ids, [U(45)]);
    const ann = inChannel('a-raffle').filter((m) => /RAFFLE WINNER/.test(m.content));
    assert.equal(ann.length, 1);
    assert.match(ann[0].content, new RegExp(U(45)));
  });
  await test('an open raffle not yet due is untouched by the timer; the box message or channel deleted never crashes the draw', async () => {
    const r = await make(A, { entryCost: 0 });
    await raffle.tick(client);
    assert.equal(row(r.id).status, 'open');
    await raffle.buy(A, r.id, U(48), 1);
    inChannel('a-raffle')[0].deleted = true;
    pastDue(r.id);
    await raffle.tick(client);
    assert.equal(row(r.id).settled, true);
    const r2 = await make(A, { entryCost: 0 });
    await raffle.buy(A, r2.id, U(49), 1);
    channels['a-raffle'].deleted = true;
    pastDue(r2.id);
    await raffle.tick(client);
    assert.equal(row(r2.id).settled, true);
    assert.ok(inChannel('a-logs').some((m) => /raffle channel is gone/.test(m.embeds[0].description)));
  });

  say('== 6. Separate servers ==');
  await test('a raffle and the points of server A never affect server B', async () => {
    const ra = await make(A, { entryCost: 10 });
    const rb = await make(B, { entryCost: 10 });
    setPoints(A, U(51), 100);
    setPoints(B, U(51), 100);
    await onInteraction(press(A, U(51), `rf:join:${ra.id}`));
    assert.deepEqual([pointsOf(A, U(51)), pointsOf(B, U(51))], [90, 100]);
    raffle._test.lastPress.clear();
    const cross = press(B, U(51), `rf:join:${ra.id}`); // A's button id pressed from server B
    await onInteraction(cross);
    assert.match(last(cross), /cannot find this raffle/);
    assert.equal((await raffle.buy(B, ra.id, U(51), 1)).code, 'not_found');
    assert.deepEqual([pointsOf(A, U(51)), pointsOf(B, U(51))], [90, 100]);
    const endFromB = slash(B, U(91), 'end', { id: ra.id });
    await command.execute(endFromB);
    assert.match(last(endFromB), /cannot find raffle #\d+ in this server/);
    const cancelFromB = await raffle.cancel(client, ra.id, { by: U(91), guildId: B });
    assert.ok(cancelFromB.error);
    assert.equal(row(ra.id).status, 'open');
    const listB = slash(B, U(91), 'list');
    await command.execute(listB);
    assert.ok(!last(listB).includes(`**#${ra.id}**`) && last(listB).includes(`**#${rb.id}**`));
    assert.equal(sent.filter((m) => m.ch.startsWith('b-') && m.content.includes(String(ra.id))).length, 0);
  });

  say('== 7. Plans, setup, commands ==');
  await test('locked in a customer server on the free plan (command + buttons); always on in HΛVØCZ and trial servers', async () => {
    assert.equal(plans.hasFeature(HOME, 'raffle'), true);
    assert.equal(plans.hasFeature(A, 'raffle'), true);
    assert.equal(plans.hasFeature(FREE, 'raffle'), false);
    const it = slash(FREE, U(92), 'create', { title: 'x', prize: 'y', entry_cost: 1, duration: '1h' });
    await onInteraction(it);
    assert.match(last(it), /premium feature/);
    const btn = press(FREE, U(1), 'rf:join:1');
    await onInteraction(btn);
    assert.match(last(btn), /not available/);
    const res = await raffle.create({ guild: guildsFake[FREE], client, hostId: U(92), title: 'x', prize: 'y', entryCost: 0, endsAt: new Date(Date.now() + 3600000) });
    assert.match(res.error, /premium/);
    assert.equal(sent.length, 0);
    const home = slash(HOME, REMO, 'list');
    await onInteraction(home);
    assert.match(last(home), /Open/);
  });
  await test('setup: customer servers get an auto-created "raffle" channel; /setup has a Raffle channel picker; HΛVØCZ gets nothing created', () => {
    assert.equal(setup.KEYS.raffle.name, 'raffle');
    assert.ok(setup.wantedKeys(A).some(([k]) => k === 'raffle'));
    assert.ok(setup.SETUP_VERSION >= 3);
    assert.ok(require(src('commands/setup.js')).CHANNEL_KEYS.raffle);
    assert.ok(!setup.HOME_CREATE_KEYS.includes('raffle'));
    assert.equal(guilds.getFeatureChannel(B, 'raffle'), 'b-raffle');
    assert.equal(guilds.getFeatureChannel(FREE, 'raffle'), 'f-raffle');
    assert.equal(guilds.HOME_CHANNEL_KEYS.raffle, 'raffle');
  });
  await test('/raffle is a global slash command with valid options', () => {
    const { globalBody } = require(src('deploy-commands.js')).bodies();
    const cmd = globalBody.find((c) => c.name === 'raffle');
    assert.ok(cmd);
    assert.deepEqual(cmd.options.map((o) => o.name), ['create', 'end', 'cancel', 'list']);
    const create = cmd.options[0].options;
    assert.deepEqual(create.filter((o) => o.required).map((o) => o.name), ['title', 'prize', 'entry_cost']);
    for (const o of create) assert.ok(o.description.length <= 100);
  });

  say(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
