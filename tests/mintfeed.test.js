// Mint Feed (build mintfeed-v1): HΛVØCZ-only live mint posts from LaunchMyNFT (Solana).
// Run: node tests/mintfeed.test.js
// Fully offline: the Solana RPC (Helius), Discord and Supabase are faked. Nothing is sent anywhere.
const assert = require('assert');
const crypto = require('crypto');

const HOME = '100000000000000001';
const A = '200000000000000002'; // a customer server
const REMO = '111111111111111110';
const BOT = '999999999999999999';
const src = (p) => require.resolve(`../src/${p}`);

// ---------------------------------------------------------------- addresses + encoders (independent of src/mintFeed.js)
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58(bytes) {
  let n = BigInt(`0x${Buffer.from(bytes).toString('hex')}`);
  let s = '';
  while (n > 0n) {
    s = B58[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b) break;
    s = `1${s}`;
  }
  return s;
}
const rndKey = () => {
  const b = crypto.randomBytes(32);
  b[0] = b[0] || 1;
  return b;
};
const addr = () => b58(rndKey());
const sigId = () => b58(crypto.randomBytes(64));
const bytesOf = (a) => {
  let n = 0n;
  for (const ch of a) n = n * 58n + BigInt(B58.indexOf(ch));
  return Buffer.from(n.toString(16).padStart(64, '0'), 'hex');
};
const d8 = (pre) => crypto.createHash('sha256').update(pre).digest().subarray(0, 8);
const u8 = (v) => Buffer.from([v]);
const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16LE(v); return b; };
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; };
const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
const str = (s) => Buffer.concat([u32(Buffer.byteLength(s)), Buffer.from(s)]);
const pk = (a) => bytesOf(a);

const COL = addr(); // the HΛVØCZ collection
const MACH = addr(); // its LaunchMyNFT mint machine
const OTHER_COL = addr();
const AUTH = addr();
const PROGRAM_MACHINE = 'F9SixdqdmEBP5kprp2gZPZNeMmfHJRCTMFjN22dx3akf';
const PROGRAM_LEGACY = 'ArAA6CZC123yMJLUe4uisBEgvfuw2WEvex9iFmFCYiXv';

Object.assign(process.env, {
  DISCORD_TOKEN: 'x', CLIENT_ID: 'x', GUILD_ID: HOME, HOME_GUILD_ID: HOME, OWNER_ID: REMO, SUPABASE_URL: 'http://fake', SUPABASE_SERVICE_KEY: 'x',
  AI_PROVIDER: 'openai', OPENAI_API_KEY: 'x', BOSS_USER_ID: REMO, LOGS_CHANNEL_ID: 'home-logs', CONTROL_CHANNEL_ID: 'home-ctl', MARKETPLACE_CHANNEL_ID: 'home-shop',
  MINT_COLLECTION_ADDRESS: COL, MINT_MACHINE_ADDRESS: MACH, HELIUS_API_KEY: 'test-key-123', MINT_SUPPLY: '', MINT_FEED_MENTION_MEMBERS: '',
  MINT_TEST_MACHINE_ADDRESS: '', MINT_TEST_COLLECTION_ADDRESS: '', MINT_RPC_URL: '',
});

// CoreMintEventV5 (LaunchMyNFT mint machine program)
function coreEventV5({ mintId, holder, price, number, supply = 1222, collection = COL, machine = MACH, url = 'https://arweave.net/meta.json' }) {
  return Buffer.concat([d8('event:CoreMintEventV5'), pk(mintId), str(url), pk(collection), pk(AUTH), pk(machine), u32(number), u32(supply), u8(0), u64(price), pk(holder)]);
}
// legacy nft_candy_machine MintEvent
function legacyEvent({ mint, holder, spent, sold }) {
  return Buffer.concat([d8('event:MintEvent'), pk(mint), pk(MACH), pk(holder), u8(0), u64(5000), u64(spent), str('https://arweave.net/x.json'), u64(sold)]);
}
// LaunchMyNFT mint machine account (Core, reveal later = Some(NotAllowed))
function machineAccount(sold, supply, reveal = true) {
  return Buffer.concat([
    d8('account:MintMachine'), u8(254), pk(addr()), u64(123), pk(AUTH), u8(0), str('HAVOCZ'), str('https://x/'), str('HVZ'),
    u32(1), pk(AUTH), u8(100), u16(500), u32(supply), u32(sold), u8(3), pk(COL), ...(reveal ? [u8(1), u8(0)] : [u8(0)]), Buffer.alloc(64),
  ]);
}

// ---------------------------------------------------------------- fake chain + Helius
const chain = { sigs: [], txs: {}, sold: 0, supply: 1222, assets: {}, down: false, calls: 0, noImage: false, reveal: true };
function addTx(tx) {
  const signature = sigId();
  chain.sigs.unshift({ signature, err: tx.meta?.err || null, slot: chain.sigs.length + 1 });
  chain.txs[signature] = { blockTime: 1765000000 + chain.sigs.length, ...tx };
  return signature;
}
function mint({ holder = addr(), price = 500000000, collection = COL, image = true } = {}) {
  const mintId = addr();
  chain.sold++;
  const ev = coreEventV5({ mintId, holder, price, number: chain.sold, collection });
  chain.assets[mintId] = { name: `HΛVØCZ #${chain.sold}`, image: image ? `https://img.example/${chain.sold}.png` : '', collection };
  const signature = addTx({
    transaction: { message: { accountKeys: [{ pubkey: holder, signer: true, writable: true }, { pubkey: mintId, signer: true, writable: true }, { pubkey: MACH, signer: false, writable: true }, { pubkey: PROGRAM_MACHINE, signer: false, writable: false }] } },
    meta: { err: null, fee: 5000, logMessages: ['Program ComputeBudget111111111111111111111111111111 invoke [1]', 'Program ComputeBudget111111111111111111111111111111 success', `Program ${PROGRAM_MACHINE} invoke [1]`, 'Program log: Instruction: MintCore', `Program CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d invoke [2]`, 'Program CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d success', `Program data: ${ev.toString('base64')}`, `Program ${PROGRAM_MACHINE} success`], innerInstructions: [] },
  });
  return { signature, mintId, holder };
}
const adminTx = () => addTx({ transaction: { message: { accountKeys: [{ pubkey: AUTH, signer: true }, { pubkey: MACH }] } }, meta: { err: null, logMessages: [`Program ${PROGRAM_MACHINE} invoke [1]`, 'Program log: Instruction: UpdatePhases', `Program ${PROGRAM_MACHINE} success`] } });
const failedTx = () => addTx({ transaction: { message: { accountKeys: [{ pubkey: addr(), signer: true }] } }, meta: { err: { InstructionError: [0, 'Custom'] }, logMessages: [] } });

global.fetch = async (url, opts = {}) => {
  if (!String(url).includes('helius-rpc.com')) return { ok: false, status: 404, json: async () => ({}) }; // metadata files: not reachable offline
  chain.calls++;
  if (chain.down) return { ok: false, status: 503, json: async () => ({}) };
  assert.ok(String(url).includes('api-key=test-key-123'), 'the Helius key is sent in the URL');
  const { method, params } = JSON.parse(opts.body);
  const ok = (result) => ({ ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: 'vexo', result }) });
  if (method === 'getSignaturesForAddress') {
    const [, o] = params;
    let list = chain.sigs;
    if (o.before) list = list.slice(list.findIndex((s) => s.signature === o.before) + 1);
    if (o.until) {
      const i = list.findIndex((s) => s.signature === o.until);
      if (i >= 0) list = list.slice(0, i);
    }
    return ok(list.slice(0, o.limit || 1000));
  }
  if (method === 'getTransaction') return ok(chain.txs[params[0]] || null);
  if (method === 'getAccountInfo') {
    if (params[0] !== MACH) return ok({ value: null });
    return ok({ value: { owner: PROGRAM_MACHINE, data: [machineAccount(chain.sold, chain.supply, chain.reveal).toString('base64'), 'base64'] } });
  }
  if (method === 'getAsset') {
    const a = chain.assets[params.id];
    if (!a) return ok(null);
    return ok({ id: params.id, content: { metadata: { name: a.name }, links: { image: chain.noImage ? undefined : a.image || undefined } }, grouping: [{ group_key: 'collection', group_value: a.collection }] });
  }
  return ok(null);
};

// ---------------------------------------------------------------- fake Supabase
const tables = { guilds: [], mint_feed_state: [], wallet_submissions: [], event_claims: new Map() };
let stateTableMissing = false;
const clone = (o) => (o === undefined ? o : JSON.parse(JSON.stringify(o)));
const fakeDb = {
  async rpc(name, a) {
    const now = Date.now();
    if (name === 'claim_event') {
      const lease = a.p_lease_seconds == null ? null : now + a.p_lease_seconds * 1000;
      const c = tables.event_claims.get(a.p_key);
      if (!c || (c.expires !== null && lease !== null && (c.expires < now || c.instance === a.p_instance))) {
        tables.event_claims.set(a.p_key, { instance: a.p_instance, expires: lease });
        return { data: true, error: null };
      }
      return { data: false, error: null };
    }
    if (name === 'release_claim') {
      const c = tables.event_claims.get(a.p_key);
      if (c && c.instance === a.p_instance) tables.event_claims.delete(a.p_key);
      return { data: !!c, error: null };
    }
    return { data: 0, error: null };
  },
  from(table) {
    const q = { op: 'select', f: [], single: false };
    const api = {
      select: () => api, order: () => api, limit: () => api, range: () => api, gte: () => api,
      eq: (k, v) => (q.f.push((r) => r[k] === v), api),
      in: (k, vs) => (q.f.push((r) => vs.includes(r[k])), api),
      insert: (row) => ((q.op = 'insert'), (q.row = row), api),
      upsert: (row) => ((q.op = 'upsert'), (q.row = row), api),
      update: (p) => ((q.op = 'update'), (q.p = p), api),
      delete: () => ((q.op = 'delete'), api),
      single: () => ((q.single = true), api), maybeSingle: () => ((q.single = true), api),
      then: (res, rej) => Promise.resolve(run()).then(res, rej),
    };
    function run() {
      if (table === 'mint_feed_state' && stateTableMissing) return { data: null, error: { code: '42P01', message: 'relation "mint_feed_state" does not exist' } };
      const rows = (tables[table] ||= []);
      if (q.op === 'insert') {
        rows.push(clone(q.row));
        return { data: clone(q.row), error: null };
      }
      if (q.op === 'upsert') {
        const i = rows.findIndex((r) => r.guild_id === q.row.guild_id);
        if (i >= 0) rows[i] = { ...rows[i], ...clone(q.row) };
        else rows.push(clone(q.row));
        return { data: null, error: null };
      }
      const m = rows.filter((r) => q.f.every((f) => f(r)));
      if (q.op === 'update') m.forEach((r) => Object.assign(r, clone(q.p)));
      return { data: q.single ? (m[0] ? clone(m[0]) : null) : m.map(clone), error: null };
    }
    return api;
  },
};
require.cache[src('db.js')] = { id: src('db.js'), filename: src('db.js'), loaded: true, exports: fakeDb };

// ---------------------------------------------------------------- fake Discord
const { PermissionFlagsBits: P, ChannelType } = require('discord.js');
const sent = []; // { ch, content, embeds }
let failSend = false;
function fakeGuild(id) {
  const list = new Map();
  const guild = {
    id, name: id === HOME ? 'HΛVØCZ' : 'Customer', ownerId: REMO, systemChannel: null,
    members: { me: { id: BOT, permissions: { has: () => true } }, fetchMe: async () => guild.members.me },
    channels: { cache: list, fetch: async () => list, create: async (o) => guild.add({ id: `new-${o.name}`, name: o.name }) },
    roles: { cache: new Map() },
    add(c) {
      const ch = {
        type: ChannelType.GuildText, parentId: null, isTextBased: () => true, guild, guildId: id, permissionsFor: () => ({ has: () => true }),
        send: async (m) => {
          if (failSend && ch.id === 'mint-ch') throw new Error('Missing Access');
          sent.push({ ch: ch.id, content: m.content, embeds: (m.embeds || []).map((e) => (e.toJSON ? e.toJSON() : e)) });
          return { id: `m${sent.length}` };
        },
        messages: { fetch: async () => new Map() },
        ...c,
      };
      list.set(ch.id, ch);
      return ch;
    },
  };
  return guild;
}
const homeGuild = fakeGuild(HOME);
for (const id of ['mint-ch', 'mint-ch2', 'home-logs', 'home-ctl', 'home-shop', 'test-ch']) homeGuild.add({ id, name: id });
const custGuild = fakeGuild(A);
custGuild.add({ id: 'cust-mint', name: 'mints' });
const allChannels = () => new Map([...homeGuild.channels.cache, ...custGuild.channels.cache]);
const client = { user: { id: BOT }, channels: { fetch: async (cid) => allChannels().get(cid) || null }, guilds: { cache: new Map([[HOME, homeGuild], [A, custGuild]]) } };
homeGuild.client = client;
custGuild.client = client;

// ---------------------------------------------------------------- load the bot
const guilds = require(src('guilds.js'));
let mintFeed = require(src('mintFeed.js'));
const T = mintFeed._test.T;
Object.assign(T, { sendGapMs: 0, imageWaitMs: 0, imageRetryMs: 1 });

const quiet = { log: console.log };
Object.assign(console, { log: () => {}, debug: () => {}, warn: () => {}, error: () => {} });
const say = (...a) => quiet.log(...a);
let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    say(`PASS  ${name}`);
  } catch (err) {
    failed++;
    say(`FAIL  ${name}\n      ${err.stack.split('\n').slice(0, 5).join('\n      ')}`);
  }
}
function setRows({ homeMint = 'mint-ch', custMint = 'cust-mint' } = {}) {
  tables.guilds = [
    { guild_id: HOME, name: 'HΛVØCZ', status: 'active', settings: { channels: { mintFeed: homeMint } } },
    { guild_id: A, name: 'Customer', status: 'active', boss_user_id: REMO, trial_started_at: new Date().toISOString(), trial_ends_at: new Date(Date.now() + 9e8).toISOString(), settings: { channels: { mintFeed: custMint, logs: 'cust-logs' } } },
  ];
  guilds._test.rows.clear();
  for (const r of tables.guilds) guilds._test.rows.set(r.guild_id, clone(r));
}
function resetAll() {
  mintFeed._test.reset();
  Object.assign(chain, { sigs: [], txs: {}, sold: 0, supply: 1222, assets: {}, down: false, calls: 0, noImage: false, reveal: true });
  tables.mint_feed_state = [];
  tables.wallet_submissions = [];
  tables.event_claims.clear();
  stateTableMissing = false;
  failSend = false;
  sent.length = 0;
  process.env.HELIUS_API_KEY = 'test-key-123';
  process.env.MINT_COLLECTION_ADDRESS = COL;
  process.env.MINT_MACHINE_ADDRESS = MACH;
  process.env.MINT_FEED_MENTION_MEMBERS = '';
  setRows();
}
const posts = (ch = 'mint-ch') => sent.filter((s) => s.ch === ch);
const mintEmbeds = () => posts().flatMap((s) => s.embeds).filter((e) => /minted!$/.test(e.title) && !/^🎯|🏁/.test(e.title));
const titles = () => posts().flatMap((s) => s.embeds.map((e) => e.title));

(async () => {
  say('== 1. Home server only ==');
  await test('customer servers: no mint feed channel, even when a value is saved; the poller only ever uses the home server', async () => {
    resetAll();
    assert.equal(guilds.getFeatureChannel(A, 'mintFeed'), '');
    assert.equal(guilds.settings(A).channels.mintFeed, undefined);
    assert.equal(guilds.getFeatureChannel(HOME, 'mintFeed'), 'mint-ch');
    // home has no channel, the customer server has one: nothing runs, nothing is posted anywhere
    setRows({ homeMint: '' });
    mint();
    const r = await mintFeed.tick(client);
    assert.deepEqual(r, { off: 'no channel' });
    assert.equal(chain.calls, 0, 'no RPC call at all without the home channel');
    assert.equal(sent.length, 0);
  });

  await test('/setup: the mint feed buttons and picker exist only in the home server', async () => {
    resetAll();
    const setupCmd = require(src('commands/setup.js'));
    const comp = (guild, customId, values = []) => {
      const it = {
        guildId: guild.id, guild, client, user: { id: REMO }, customId, values,
        memberPermissions: { has: (p) => p === P.ManageGuild },
        out: [], reply: async (m) => it.out.push(m), update: async (m) => it.out.push(m), deferUpdate: async () => {}, editReply: async (m) => it.out.push(m), followUp: async (m) => it.out.push(m),
      };
      return it;
    };
    // customer: the buttons do nothing, a forged picker value is not saved
    const c1 = comp(custGuild, 'setup:mintch');
    await setupCmd.handleComponent(c1);
    assert.ok(!JSON.stringify(c1.out.at(-1).components.map((r) => r.toJSON())).includes('mintFeed'), 'no mint feed picker in a customer server');
    assert.ok(!/Mint feed/.test(c1.out.at(-1).content), 'no mint feed line in a customer server');
    const c2 = comp(custGuild, 'setup:ch:mintFeed', ['cust-mint']);
    tables.guilds.find((r) => r.guild_id === A).settings.channels.mintFeed = '';
    guilds._test.rows.get(A).settings.channels.mintFeed = '';
    await setupCmd.handleComponent(c2);
    assert.equal(tables.guilds.find((r) => r.guild_id === A).settings.channels.mintFeed, '', 'not saved for a customer server');
    const c3 = comp(custGuild, 'setup:minttest');
    await setupCmd.handleComponent(c3);
    assert.ok(!JSON.stringify(c3.out.at(-1).components.map((r) => r.toJSON())).includes('mintrun'));
    // home: button -> picker -> saved
    const h1 = comp(homeGuild, 'setup:mintch');
    await setupCmd.handleComponent(h1);
    assert.ok(JSON.stringify(h1.out.at(-1).components.map((r) => r.toJSON())).includes('setup:ch:mintFeed'));
    await setupCmd.handleComponent(comp(homeGuild, 'setup:ch:mintFeed', ['mint-ch2']));
    assert.equal(guilds.getFeatureChannel(HOME, 'mintFeed'), 'mint-ch2');
    const h2 = comp(homeGuild, 'setup:ch:mintFeed', []);
    await setupCmd.handleComponent(h2);
    assert.equal(guilds.getFeatureChannel(HOME, 'mintFeed'), '');
    assert.match(h2.out.at(-1).content, /mint feed is off/);
    // the home panel shows the two buttons next to Create missing channels
    const ids = h2.out.at(-1).components[1].toJSON().components.map((b) => b.custom_id);
    assert.deepEqual(ids.slice(0, 3), ['setup:createhome', 'setup:mintch', 'setup:minttest']); // + the sales feed buttons (salesfeed-v1)
    assert.match(h2.out.at(-1).content, /Mint feed: \*not set\*/);
  });

  await test('/status and /help: the mint feed appears in the home server only', async () => {
    resetAll();
    const statusCmd = require(src('commands/status.js'));
    const helpCmd = require(src('commands/help.js'));
    const slash = (guild) => {
      const it = { guildId: guild.id, guild, client, user: { id: REMO }, memberPermissions: { has: () => true }, out: [], reply: async (m) => it.out.push(m) };
      return it;
    };
    const text = (it) => JSON.stringify(it.out.at(-1).embeds.map((e) => e.toJSON()));
    const hs = slash(homeGuild);
    await statusCmd.execute(hs);
    assert.match(text(hs), /Mint feed: <#mint-ch>/);
    const cs = slash(custGuild);
    await statusCmd.execute(cs);
    assert.ok(!/Mint feed/.test(text(cs)));
    const hh = slash(homeGuild);
    await helpCmd.execute(hh);
    assert.match(text(hh), /Mint feed <#mint-ch>/);
    assert.match(text(hh), /Admins: mint feed/);
    const ch = slash(custGuild);
    await helpCmd.execute(ch);
    assert.ok(!/[Mm]int feed/.test(text(ch)));
  });

  say('== 2. Reading a mint transaction ==');
  await test('a sample LaunchMyNFT mint transaction -> embed data (name, image, minter, price, tx link, X / Y + bar)', async () => {
    resetAll();
    chain.sold = 2;
    const holder = addr();
    const m = mint({ holder, price: 500000000 });
    const items = mintFeed.parseMintTx(chain.txs[m.signature], m.signature, { collection: COL, machine: MACH });
    assert.equal(items.length, 1);
    const it = items[0];
    assert.equal(it.assetId, m.mintId);
    assert.equal(it.minter, holder);
    assert.equal(it.priceLamports, 500000000);
    assert.equal(it.collection, COL);
    assert.equal(it.machine, MACH);
    Object.assign(it, { name: 'HΛVØCZ #3', image: 'https://img.example/3.png', minted: 3 });
    const d = mintFeed.mintEmbedData(it, { supply: 1222 });
    assert.equal(d.title, 'HΛVØCZ #3 minted!');
    assert.equal(d.image, 'https://img.example/3.png');
    assert.equal(d.url, `https://solscan.io/token/${m.mintId}`);
    const f = Object.fromEntries(d.fields.map((x) => [x.name, x.value]));
    assert.equal(f.Minter, `[${holder.slice(0, 4)}…${holder.slice(-4)}](https://solscan.io/account/${holder})`);
    assert.equal(f.Price, '0.5 SOL');
    assert.equal(f.Transaction, `[View on Solscan](https://solscan.io/tx/${m.signature})`);
    assert.match(d.description, /^Minted \*\*3 \/ 1,222\*\* \(0%\)\n`░{16}`$/);
    assert.match(mintFeed.progressLine(611, 1222), /611 \/ 1,222\*\* \(50%\)\n`█{8}░{8}`/);
    assert.equal(mintFeed.mintEmbedData(it, { supply: 1222 }).footer, `${require(src('config.js')).homeGuildName} mint feed`);
  });

  await test('other event forms: older program event, emit_cpi inner instruction; another collection, failed and admin transactions are ignored', async () => {
    resetAll();
    const holder = addr();
    const mintId = addr();
    const legacy = { meta: { err: null, logMessages: [`Program ${PROGRAM_LEGACY} invoke [1]`, `Program data: ${legacyEvent({ mint: mintId, holder, spent: 990000000, sold: 41 }).toString('base64')}`, `Program ${PROGRAM_LEGACY} success`] }, transaction: { message: { accountKeys: [{ pubkey: holder, signer: true }] } } };
    const [l] = mintFeed.parseMintTx(legacy, 'sigL', { collection: COL });
    assert.equal(l.assetId, mintId);
    assert.equal(l.minter, holder);
    assert.equal(l.priceLamports, 990000000);
    assert.equal(l.sold, 41);
    const cpiData = mintFeed.b58encode(Buffer.concat([Buffer.from('e445a52e51cb9a1d', 'hex'), coreEventV5({ mintId, holder, price: 1, number: 7 })]));
    const cpi = { meta: { err: null, logMessages: [`Program ${PROGRAM_MACHINE} invoke [1]`, `Program ${PROGRAM_MACHINE} success`], innerInstructions: [{ index: 0, instructions: [{ programId: PROGRAM_MACHINE, data: cpiData, accounts: [] }] }] }, transaction: { message: { accountKeys: [{ pubkey: holder, signer: true }] } } };
    assert.equal(mintFeed.parseMintTx(cpi, 'sigC', { collection: COL })[0].assetId, mintId);
    const other = mint({ collection: OTHER_COL });
    assert.equal(mintFeed.parseMintTx(chain.txs[other.signature], other.signature, { collection: COL }).length, 0, 'another collection is never posted');
    assert.equal(mintFeed.parseMintTx(chain.txs[failedTx()], 'x', { collection: COL }).length, 0, 'a failed transaction is not a mint');
    assert.equal(mintFeed.parseMintTx(chain.txs[adminTx()], 'y', { collection: COL }).length, 0, 'an admin transaction is not a mint');
    assert.equal(mintFeed.b58decode(mintFeed.b58encode(pk(COL))).toString('hex'), pk(COL).toString('hex'));
    // a machine being set up (seen on mainnet: CreateCollection + InitMachineV3, a new key signs) is NOT a mint
    const newKey = addr();
    const init = { meta: { err: null, logMessages: ['Program CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d invoke [1]', 'Program log: Instruction: CreateCollection', 'Program CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d success', `Program ${PROGRAM_MACHINE} invoke [1]`, 'Program log: Instruction: InitMachineV3', `Program ${PROGRAM_MACHINE} success`] }, transaction: { message: { accountKeys: [{ pubkey: AUTH, signer: true }, { pubkey: newKey, signer: true }] } } };
    assert.deepEqual(mintFeed.parseMintTx(init, 'sigI', { collection: COL }), []);
    // a mint whose event version is unknown: still found (the new asset signs), checked with DAS later
    const unknownMint = { meta: { err: null, logMessages: [`Program ${PROGRAM_MACHINE} invoke [1]`, 'Program log: Instruction: MintCoreV9', `Program data: ${Buffer.concat([d8('event:CoreMintEventV9'), Buffer.alloc(40)]).toString('base64')}`, `Program ${PROGRAM_MACHINE} success`] }, transaction: { message: { accountKeys: [{ pubkey: holder, signer: true }, { pubkey: newKey, signer: true }] } } };
    const [u] = mintFeed.parseMintTx(unknownMint, 'sigU', { collection: COL });
    assert.deepEqual([u.assetId, u.minter, u.needsCheck], [newKey, holder, true]);
  });

  await test('the mint machine account gives minted / supply / type / reveal (placeholder until reveal)', async () => {
    const m = mintFeed.decodeMachine(machineAccount(305, 1222, true));
    assert.deepEqual([m.sold, m.supply, m.kind, m.collection, m.reveal], [305, 1222, 'core', COL, 'not-allowed']);
    assert.equal(mintFeed.decodeMachine(machineAccount(0, 1222, false)).reveal, 'at-mint');
    assert.equal(mintFeed.decodeMachine(Buffer.alloc(200)), null, 'another account is not read as a machine');
    // the REAL HΛVØCZ mint machine (mainnet bytes, 2026-12-10)
    const real = require('./fixtures/havocz-mint-machine.json');
    assert.equal(real.address, mintFeed.DEFAULT_MACHINE);
    assert.equal(real.owner, mintFeed.PROGRAM_MACHINE);
    const h = mintFeed.decodeMachine(Buffer.from(real.data, 'base64'));
    assert.deepEqual([h.sold, h.supply, h.kind, h.collection, h.reveal, h.name], [0, 1009, 'core', mintFeed.DEFAULT_COLLECTION, 'at-mint', 'Havocz']);
  });

  say('== 3. Progress, milestones, minted out ==');
  await test('each milestone once, MINTED OUT once', async () => {
    assert.deepEqual(mintFeed.dueMilestones(305, 1222, []), []);
    assert.deepEqual(mintFeed.dueMilestones(306, 1222, []), ['25']);
    assert.deepEqual(mintFeed.dueMilestones(306, 1222, ['25']), []);
    assert.deepEqual(mintFeed.dueMilestones(1100, 1222, ['25']), ['50', '75', '90']);
    assert.deepEqual(mintFeed.dueMilestones(1222, 1222, ['25', '50', '75', '90']), ['soldout']);
    assert.deepEqual(mintFeed.dueMilestones(1222, 1222, ['25', '50', '75', '90', 'soldout']), []);
    assert.deepEqual(mintFeed.dueMilestones(null, 1222, []), []);
    assert.deepEqual(mintFeed.dueMilestones(10, null, []), []);
  });

  await test('live: crossing 25% posts one milestone; a burst over several posts only the highest; MINTED OUT once; never again', async () => {
    resetAll();
    chain.supply = 8;
    chain.sold = 1;
    assert.deepEqual(await mintFeed.tick(client), { initialized: true }); // starts from now
    mint();
    await mintFeed.tick(client); // 2 / 8 = 25%
    assert.equal(titles().filter((t) => /25% minted/.test(t)).length, 1);
    for (let i = 0; i < 6; i++) mint(); // 8 / 8
    await mintFeed.tick(client);
    await mintFeed.tick(client);
    await mintFeed.tick(client);
    const t = titles();
    // burst of 6 = one message of 5 (2 -> 7 of 8: 50% and 75% reached, only 75% posted) + one of 1 (8 of 8: MINTED OUT only)
    for (const [m, n] of [['25', 1], ['50', 0], ['75', 1], ['90', 0]]) assert.equal(t.filter((x) => x.includes(`${m}% minted`)).length, n, `${m}%: ${n}`);
    assert.equal(t.filter((x) => /MINTED OUT/.test(x)).length, 1);
    assert.equal(mintEmbeds().length, 7);
    assert.deepEqual(tables.mint_feed_state[0].milestones_announced, ['25', '50', '75', '90', 'soldout']);
    // restart: nothing announced again
    mintFeed._test.reset();
    await mintFeed.tick(client);
    assert.equal(titles().filter((x) => /MINTED OUT/.test(x)).length, 1);
  });

  say('== 4. Bursts ==');
  await test('12 mints at once -> 3 messages of 5 + 5 + 2, none dropped, none twice', async () => {
    resetAll();
    assert.deepEqual(mintFeed.groups([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]).map((g) => g.length), [5, 5, 2]);
    await mintFeed.tick(client);
    const minted = [];
    for (let i = 0; i < 12; i++) minted.push(mint().mintId);
    await mintFeed.tick(client);
    assert.deepEqual(posts().map((p) => p.embeds.length), [5, 5, 2]);
    assert.equal(posts()[0].content, '🔥 **5 new mints!**');
    const urls = mintEmbeds().map((e) => e.url);
    assert.deepEqual(urls, minted.map((id) => `https://solscan.io/token/${id}`), 'every mint, in order, once');
    assert.deepEqual(mintEmbeds().map((e) => /Minted \*\*(\d+)/.exec(e.description)[1]), Array.from({ length: 12 }, (_, i) => String(i + 1)));
  });

  say('== 5. Restart and two copies ==');
  await test('first run starts from now (no backfill); after a restart only newer mints are posted, never the old ones again', async () => {
    resetAll();
    for (let i = 0; i < 5; i++) mint(); // history before the feed was switched on
    adminTx();
    assert.deepEqual(await mintFeed.tick(client), { initialized: true });
    assert.equal(sent.length, 0, 'no history posted');
    const a = mint();
    await mintFeed.tick(client);
    assert.equal(mintEmbeds().length, 1);
    assert.equal(tables.mint_feed_state[0].last_signature, a.signature);
    assert.equal(tables.mint_feed_state[0].minted_count, 6);
    // restart (memory gone, state in the database)
    mintFeed._test.reset();
    const b = mint();
    await mintFeed.tick(client);
    assert.deepEqual(mintEmbeds().map((e) => e.url), [a.mintId, b.mintId].map((id) => `https://solscan.io/token/${id}`));
    assert.equal(tables.mint_feed_state[0].last_signature, b.signature);
  });

  await test('two copies of the bot at the same time (deploy overlap): every mint is posted once', async () => {
    resetAll();
    await mintFeed.tick(client);
    // a second copy: its own memory and its own claim instance id, the same database and chain
    delete require.cache[src('mintFeed.js')];
    delete require.cache[src('claims.js')];
    const copy2 = require(src('mintFeed.js'));
    Object.assign(copy2._test.T, { sendGapMs: 0, imageWaitMs: 0, imageRetryMs: 1 });
    for (let i = 0; i < 7; i++) mint();
    await Promise.all([mintFeed.tick(client), copy2.tick(client)]);
    await Promise.all([mintFeed.tick(client), copy2.tick(client)]);
    const urls = mintEmbeds().map((e) => e.url);
    assert.equal(urls.length, 7, `7 mints, got ${urls.length}`);
    assert.equal(new Set(urls).size, 7, 'no mint twice');
    copy2._test.reset();
  });

  say('== 6. Off switches and errors ==');
  await test('the HΛVØCZ addresses are built in; .env only overrides them', async () => {
    resetAll();
    process.env.MINT_COLLECTION_ADDRESS = '';
    process.env.MINT_MACHINE_ADDRESS = '';
    let c = mintFeed.cfg();
    assert.equal(c.collection, 'Q5gfRMzmhNsgRVf21aGKFyktgwytbgq1ki7HEWkaaxf');
    assert.equal(c.machine, '6pTKCb4wDN8wRvF8hijfN1PzRD72KwVnHsUSAu4KxytY');
    assert.equal(c.watch, c.machine, 'the mint machine is watched');
    assert.equal(mintFeed.offReason(c), '', 'on with only HELIUS_API_KEY set');
    process.env.MINT_COLLECTION_ADDRESS = COL; // another collection without its machine: the HΛVØCZ machine is NOT used
    c = mintFeed.cfg();
    assert.deepEqual([c.collection, c.machine, c.watch], [COL, '', COL]);
    process.env.MINT_MACHINE_ADDRESS = MACH;
    assert.equal(mintFeed.cfg().machine, MACH);
    process.env.MINT_COLLECTION_ADDRESS = 'off';
    assert.equal(mintFeed.cfg().collection, '');
  });

  await test('missing HELIUS_API_KEY: off with ONE clear line in the logs channel; MINT_COLLECTION_ADDRESS=off: off silently', async () => {
    resetAll();
    process.env.HELIUS_API_KEY = '';
    assert.equal(mintFeed.startTimer(client), false);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(await mintFeed.tick(client), { off: 'HELIUS_API_KEY is missing' });
    assert.equal(posts('home-logs').length, 1);
    assert.match(posts('home-logs')[0].embeds[0].description, /HELIUS_API_KEY is missing/);
    assert.equal(posts().length, 0, 'never in the mint channel');
    assert.match(mintFeed.statusText(), /off \(HELIUS_API_KEY is missing\)/);
    resetAll();
    process.env.MINT_COLLECTION_ADDRESS = 'off';
    assert.equal(mintFeed.startTimer(client), false);
    await new Promise((r) => setImmediate(r));
    assert.equal(sent.length, 0, 'nothing logged, nothing posted');
    assert.equal(chain.calls, 0);
    mintFeed.stopTimer();
  });

  await test('RPC down: no crash, one log line (not repeated every check), backoff; when it is back, no mint is lost', async () => {
    resetAll();
    await mintFeed.tick(client);
    const m = mint();
    chain.down = true;
    const r1 = await mintFeed.tick(client);
    const r2 = await mintFeed.tick(client);
    assert.match(r1.error, /HTTP 503/);
    assert.ok(r2.error);
    assert.equal(posts('home-logs').length, 1, 'one line in the logs channel');
    assert.ok(!JSON.stringify(sent).includes('test-key-123'), 'the key is never written anywhere');
    assert.equal(posts().length, 0);
    chain.down = false;
    await mintFeed.tick(client);
    assert.deepEqual(mintEmbeds().map((e) => e.url), [`https://solscan.io/token/${m.mintId}`]);
  });

  await test('missing image: retried for a short time, then posted without the image (never skipped)', async () => {
    resetAll();
    Object.assign(T, { imageWaitMs: 30, imageRetryMs: 10 });
    await mintFeed.tick(client);
    chain.noImage = true;
    const before = chain.calls;
    mint();
    await mintFeed.tick(client);
    Object.assign(T, { imageWaitMs: 0, imageRetryMs: 1 });
    const e = mintEmbeds();
    assert.equal(e.length, 1);
    assert.equal(e[0].image, undefined);
    assert.equal(e[0].title, `HΛVØCZ #${chain.sold} minted!`, 'the name still comes from DAS');
    assert.ok(chain.calls - before >= 5, 'the image was asked for again before posting');
  });

  await test('the mint channel cannot be written: mints wait (logs channel told) and are posted once it works again', async () => {
    resetAll();
    await mintFeed.tick(client);
    mint();
    mint();
    failSend = true;
    await mintFeed.tick(client);
    assert.equal(posts().length, 0);
    assert.match(posts('home-logs')[0].embeds[0].description, /could not post mints/);
    failSend = false;
    await mintFeed.tick(client);
    assert.equal(mintEmbeds().length, 2);
  });

  await test('without the mint_feed_state table (SQL not run yet): still posts, nothing twice in this run', async () => {
    resetAll();
    stateTableMissing = true;
    await mintFeed.tick(client);
    mint();
    await mintFeed.tick(client);
    await mintFeed.tick(client);
    assert.equal(mintEmbeds().length, 1);
    assert.match(mintFeed.statusText(), /migration_mintfeed\.sql/);
  });

  say('== 7. Optional member mention, dry run ==');
  await test('member mention: OFF by default (wallet only); ON shows the member who submitted that wallet', async () => {
    resetAll();
    const holder = addr();
    tables.wallet_submissions.push({ guild_id: HOME, user_id: '444444444444444440', wallet: holder });
    await mintFeed.tick(client);
    mint({ holder });
    await mintFeed.tick(client);
    assert.ok(!JSON.stringify(mintEmbeds()[0].fields).includes('<@'), 'no member by default');
    process.env.MINT_FEED_MENTION_MEMBERS = 'true';
    mint({ holder });
    await mintFeed.tick(client);
    assert.ok(mintEmbeds()[1].fields[0].value.startsWith('<@444444444444444440> · ['));
  });

  await test('dry run: posts the last real mints marked TEST to the chosen channel; saves nothing, claims nothing', async () => {
    resetAll();
    for (let i = 0; i < 5; i++) mint();
    const note = await mintFeed.dryRun(client, homeGuild.channels.cache.get('test-ch'));
    const p = posts('test-ch');
    assert.equal(p.length, 1);
    assert.match(p[0].content, /TEST/);
    assert.equal(p[0].embeds.length, 3);
    assert.ok(p[0].embeds.every((e) => e.title.startsWith('🧪 TEST · ') && e.footer.text.startsWith('TEST')));
    assert.deepEqual(p[0].embeds.map((e) => /Minted \*\*(\d+)/.exec(e.description)[1]), ['3', '4', '5']);
    assert.match(note, /Mint machine read: \*\*5 \/ 1,222\*\* minted · type: core/);
    assert.match(note, /placeholder until reveal/);
    assert.equal(tables.mint_feed_state.length, 0);
    assert.equal(tables.event_claims.size, 0);
    assert.equal(posts().length, 0, 'the real mint channel is not touched');
    // no key: a clearly marked sample
    process.env.HELIUS_API_KEY = '';
    const note2 = await mintFeed.dryRun(client, homeGuild.channels.cache.get('test-ch'));
    assert.match(note2, /HELIUS_API_KEY is missing/);
    assert.match(posts('test-ch')[1].embeds[0].title, /^🧪 TEST · .*\(sample\) minted!$/);
    // key present but no mint yet (the real situation before launch): the sample shows the REAL supply
    process.env.HELIUS_API_KEY = 'test-key-123';
    chain.sigs = [];
    chain.sold = 0;
    chain.supply = 1009;
    const note3 = await mintFeed.dryRun(client, homeGuild.channels.cache.get('test-ch'));
    assert.match(note3, /0 \/ 1,009\*\* minted/);
    assert.match(note3, /posted a sample/);
    assert.match(posts('test-ch')[2].embeds[0].description, /Minted \*\*1 \/ 1,009\*\*/);
  });

  say(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
