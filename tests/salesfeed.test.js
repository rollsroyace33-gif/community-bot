// Sales Feed (build salesfeed-v1): HΛVØCZ-only live sale posts (Magic Eden, Tensor, other marketplaces).
// Run: node tests/salesfeed.test.js
// Fully offline: the Solana RPC (Helius), Discord and Supabase are faked. Nothing is sent anywhere.
// The sales are REAL mainnet transactions (tests/fixtures/salesfeed-real-txs.json, read on 2026-12-11), with the
// collection, NFT and wallets swapped for test addresses.
const assert = require('assert');
const crypto = require('crypto');

const HOME = '100000000000000001';
const A = '200000000000000002'; // a customer server
const REMO = '111111111111111110';
const BOT = '999999999999999999';
const src = (p) => require.resolve(`../src/${p}`);
const REAL = require('./fixtures/salesfeed-real-txs.json').txs;

// ---------------------------------------------------------------- addresses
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
const addr = () => {
  const b = crypto.randomBytes(32);
  b[0] = b[0] || 1;
  return b58(b);
};
const sigId = () => b58(crypto.randomBytes(64));
const COL = addr(); // the HΛVØCZ collection
const MACH = addr(); // its mint machine
const CORE = 'CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d';
const DEMO = 'G5c6svnCr76wYoyxPMgdAkHzur89HLEk1VnXNVF52qhk';

Object.assign(process.env, {
  DISCORD_TOKEN: 'x', CLIENT_ID: 'x', GUILD_ID: HOME, HOME_GUILD_ID: HOME, OWNER_ID: REMO, SUPABASE_URL: 'http://fake', SUPABASE_SERVICE_KEY: 'x',
  AI_PROVIDER: 'openai', OPENAI_API_KEY: 'x', BOSS_USER_ID: REMO, LOGS_CHANNEL_ID: 'home-logs', CONTROL_CHANNEL_ID: 'home-ctl', MARKETPLACE_CHANNEL_ID: 'home-shop',
  MINT_COLLECTION_ADDRESS: COL, MINT_MACHINE_ADDRESS: MACH, HELIUS_API_KEY: 'test-key-123', MINT_SUPPLY: '', MINT_FEED_MENTION_MEMBERS: '',
  MINT_TEST_MACHINE_ADDRESS: '', MINT_TEST_COLLECTION_ADDRESS: '', MINT_RPC_URL: '',
});

// the parties of each real sale (as read from the chain): replaced in the copies
const PARTS = {
  me_sale_1: { asset: 'Ccw94YwKKLL2HtTZZEogCRYGoRwtxJ1YKCBqJ5LwoAno', buyer: '9ArgSJU1WtgibeDz5MQubbP2y3zTg847ptC9YHNZZwyL', seller: '9Z7JAFv8495ecyzWD2WwSrz9m8MKBvBtTEZPD5RJZVYJ', price: 346907361, market: 'Magic Eden' },
  me_sale_2: { price: 340000000, market: 'Magic Eden' },
  other_7aru_sale: { asset: '4hbqfRjXupa9JNvU6coG3em6K5hmqXuqoLHKozf6FSjM', buyer: '3gHk1gPUDyoGPCzyo2d8AUW6apPYYNc2cZoTqdZtiGy6', seller: '9Z7JAFv8495ecyzWD2WwSrz9m8MKBvBtTEZPD5RJZVYJ', price: 400000000, market: 'Other marketplace' },
  tensor_sale: { asset: '7gp4JNeoJZZ8AkmoRtRdBQ1DSYUM6MB2tXNUnxrxgUTT', buyer: '4kTHyzBmwV9M52wmMHT4Bb8svcaicxTbwujfg3y336Mj', seller: 'D9LnkPakConfqAHytTz4jCLNwhhekcrSKtFjPWdxVhXK', price: 10820709, market: 'Tensor' },
};
const NOT_SALES = ['me_listing', 'me_cancel_listing', 'other_7aru_listing', 'other_7aru_delisting', 'tensor_listing', 'tensor_delisting', 'wallet_transfer'];

// ---------------------------------------------------------------- fake chain + Helius
const chain = { sigs: [], txs: {}, assets: {}, down: false, calls: 0, txVersions: [] };
function addTx(tx, addresses) {
  const signature = sigId();
  chain.sigs.unshift({ signature, err: tx.meta?.err || null, addresses });
  chain.txs[signature] = { blockTime: 1765000000 + chain.sigs.length, ...tx };
  return signature;
}
// a copy of a real transaction for OUR collection, with a new NFT and new wallets (unless given)
function realTx(name, { collection = COL, buyer = addr(), seller = addr(), image = true } = {}) {
  const r = REAL[name];
  let json = JSON.stringify(r.tx).split(r.collection).join(collection);
  const p = PARTS[name] || {};
  const asset = addr();
  if (p.asset) json = json.split(p.asset).join(asset);
  if (p.buyer) json = json.split(p.buyer).join(buyer);
  if (p.seller) json = json.split(p.seller).join(seller);
  const tx = JSON.parse(json);
  delete tx.blockTime;
  chain.assets[asset] = { name: `HΛVØCZ #${Object.keys(chain.assets).length + 1}`, image: image ? `https://img.example/${asset}.png` : '' };
  const signature = addTx(tx, [collection]);
  return { signature, asset, buyer, seller };
}
const sale = (o) => realTx('other_7aru_sale', o);
// a LaunchMyNFT mint: touches the mint machine AND the collection (the sales feed must ignore it)
function mintTx() {
  return addTx({
    transaction: { message: { accountKeys: [{ pubkey: addr(), signer: true, writable: true }, { pubkey: MACH }, { pubkey: COL }], instructions: [] } },
    meta: { err: null, fee: 5000, preBalances: [], postBalances: [], innerInstructions: [], logMessages: ['Program F9SixdqdmEBP5kprp2gZPZNeMmfHJRCTMFjN22dx3akf invoke [1]', 'Program log: Instruction: MintCore', 'Program F9SixdqdmEBP5kprp2gZPZNeMmfHJRCTMFjN22dx3akf success'] },
  }, [MACH, COL]);
}

global.fetch = async (url, opts = {}) => {
  if (!String(url).includes('helius-rpc.com')) return { ok: false, status: 404, json: async () => ({}) };
  chain.calls++;
  if (chain.down) return { ok: false, status: 503, json: async () => ({}) };
  assert.ok(String(url).includes('api-key=test-key-123'), 'the Helius key is sent in the URL');
  const { method, params } = JSON.parse(opts.body);
  const ok = (result) => ({ ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: 'vexo', result }) });
  if (method === 'getSignaturesForAddress') {
    const [address, o] = params;
    let list = chain.sigs.filter((s) => s.addresses.includes(address));
    if (address === DEMO && !list.length) list = Object.entries(REAL).filter(([, r]) => r.collection === DEMO).map(([name]) => ({ signature: `demo-${name}`, err: null }));
    if (o.before) list = list.slice(list.findIndex((s) => s.signature === o.before) + 1);
    if (o.until) {
      const i = list.findIndex((s) => s.signature === o.until);
      if (i >= 0) list = list.slice(0, i);
    }
    return ok(list.slice(0, o.limit || 1000).map(({ signature, err }) => ({ signature, err })));
  }
  if (method === 'getTransaction') {
    chain.txVersions.push(params[1].maxSupportedTransactionVersion);
    if (String(params[0]).startsWith('demo-')) return ok(REAL[params[0].slice(5)].tx);
    return ok(chain.txs[params[0]] || null);
  }
  if (method === 'getAccountInfo') return ok({ value: null });
  if (method === 'getAsset') {
    const a = chain.assets[params.id];
    if (!a) return ok(null);
    return ok({ id: params.id, content: { metadata: { name: a.name }, links: { image: a.image || undefined } }, grouping: [{ group_key: 'collection', group_value: COL }] });
  }
  return ok(null);
};

// ---------------------------------------------------------------- fake Supabase (the same as the mint feed test)
const tables = { guilds: [], sales_feed_state: [], mint_feed_state: [], wallet_submissions: [], event_claims: new Map() };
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
      if (table === 'sales_feed_state' && stateTableMissing) return { data: null, error: { code: '42P01', message: 'relation "sales_feed_state" does not exist' } };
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
const sent = []; // { ch, content, embeds, allowedMentions }
let failSend = false;
const memberNames = new Map(); // userId -> display name
function fakeGuild(id) {
  const list = new Map();
  const guild = {
    id, name: id === HOME ? 'HΛVØCZ' : 'Customer', ownerId: REMO, systemChannel: null,
    members: { me: { id: BOT, permissions: { has: () => true } }, fetchMe: async () => guild.members.me, cache: new Map(), fetch: async (uid) => { if (!memberNames.has(uid)) throw new Error('Unknown Member'); return { id: uid, displayName: memberNames.get(uid) }; } },
    channels: { cache: list, fetch: async () => list, create: async (o) => guild.add({ id: `new-${o.name}`, name: o.name }) },
    roles: { cache: new Map() },
    add(c) {
      const ch = {
        type: ChannelType.GuildText, parentId: null, isTextBased: () => true, guild, guildId: id, permissionsFor: () => ({ has: () => true }),
        send: async (m) => {
          if (failSend && ch.id === 'sales-ch') throw new Error('Missing Access');
          sent.push({ ch: ch.id, content: m.content, embeds: (m.embeds || []).map((e) => (e.toJSON ? e.toJSON() : e)), allowedMentions: m.allowedMentions });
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
for (const id of ['sales-ch', 'sales-ch2', 'mint-ch', 'home-logs', 'home-ctl', 'home-shop', 'test-ch']) homeGuild.add({ id, name: id });
const custGuild = fakeGuild(A);
custGuild.add({ id: 'cust-sales', name: 'sales' });
const allChannels = () => new Map([...homeGuild.channels.cache, ...custGuild.channels.cache]);
const client = { user: { id: BOT }, channels: { fetch: async (cid) => allChannels().get(cid) || null }, users: { fetch: async () => null }, guilds: { cache: new Map([[HOME, homeGuild], [A, custGuild]]) } };
homeGuild.client = client;
custGuild.client = client;

// ---------------------------------------------------------------- load the bot
const guilds = require(src('guilds.js'));
const mintFeed = require(src('mintFeed.js'));
let salesFeed = require(src('salesFeed.js'));
Object.assign(salesFeed._test.T, { sendGapMs: 0, imageWaitMs: 0, batchGapMs: 0 });
Object.assign(mintFeed._test.T, { sendGapMs: 0, imageWaitMs: 0, imageRetryMs: 1 });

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
function setRows({ homeSales = 'sales-ch', custSales = 'cust-sales', homeMint = '' } = {}) {
  tables.guilds = [
    { guild_id: HOME, name: 'HΛVØCZ', status: 'active', settings: { channels: { salesFeed: homeSales, mintFeed: homeMint } } },
    { guild_id: A, name: 'Customer', status: 'active', boss_user_id: REMO, trial_started_at: new Date().toISOString(), trial_ends_at: new Date(Date.now() + 9e8).toISOString(), settings: { channels: { salesFeed: custSales, logs: 'cust-logs' } } },
  ];
  guilds._test.rows.clear();
  for (const r of tables.guilds) guilds._test.rows.set(r.guild_id, clone(r));
}
function resetAll() {
  salesFeed._test.reset();
  mintFeed._test.reset();
  Object.assign(chain, { sigs: [], txs: {}, assets: {}, down: false, calls: 0, txVersions: [] });
  tables.sales_feed_state = [];
  tables.mint_feed_state = [];
  tables.wallet_submissions = [];
  tables.event_claims.clear();
  memberNames.clear();
  stateTableMissing = false;
  failSend = false;
  sent.length = 0;
  process.env.HELIUS_API_KEY = 'test-key-123';
  process.env.MINT_COLLECTION_ADDRESS = COL;
  process.env.MINT_MACHINE_ADDRESS = MACH;
  setRows();
}
const posts = (ch = 'sales-ch') => sent.filter((s) => s.ch === ch);
const saleEmbeds = (ch = 'sales-ch') => posts(ch).flatMap((s) => s.embeds).filter((e) => / sold!$/.test(e.title));
const field = (e, n) => e.fields.find((f) => f.name === n)?.value;

(async () => {
  say('== 1. Home server only ==');
  await test('customer servers: no sales feed channel, even when a value is saved; nothing runs without the home channel', async () => {
    resetAll();
    assert.equal(guilds.getFeatureChannel(A, 'salesFeed'), '');
    assert.equal(guilds.settings(A).channels.salesFeed, undefined);
    assert.equal(guilds.getFeatureChannel(HOME, 'salesFeed'), 'sales-ch');
    setRows({ homeSales: '' });
    sale();
    assert.deepEqual(await salesFeed.tick(client), { off: 'no channel' });
    assert.equal(chain.calls, 0, 'no RPC call at all without the home channel');
    assert.equal(sent.length, 0);
  });

  await test('/setup: sales feed buttons + picker in the home server only, next to the mint feed ones; saved choice; none = off', async () => {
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
    const json = (it) => JSON.stringify(it.out.at(-1).components.map((r) => r.toJSON()));
    // customer: nothing, and a forged picker value is not saved
    const c1 = comp(custGuild, 'setup:salesch');
    await setupCmd.handleComponent(c1);
    assert.ok(!json(c1).includes('salesFeed') && !json(c1).includes('setup:sales'), 'no sales feed picker or button in a customer server');
    assert.ok(!/Sales feed/.test(c1.out.at(-1).content));
    tables.guilds.find((r) => r.guild_id === A).settings.channels.salesFeed = '';
    guilds._test.rows.get(A).settings.channels.salesFeed = '';
    await setupCmd.handleComponent(comp(custGuild, 'setup:ch:salesFeed', ['cust-sales']));
    assert.equal(tables.guilds.find((r) => r.guild_id === A).settings.channels.salesFeed, '', 'not saved for a customer server');
    const c3 = comp(custGuild, 'setup:salestest');
    await setupCmd.handleComponent(c3);
    assert.ok(!json(c3).includes('salesrun'));
    // home: button -> picker -> saved
    const h1 = comp(homeGuild, 'setup:salesch');
    await setupCmd.handleComponent(h1);
    assert.ok(json(h1).includes('setup:ch:salesFeed'));
    await setupCmd.handleComponent(comp(homeGuild, 'setup:ch:salesFeed', ['sales-ch2']));
    assert.equal(guilds.getFeatureChannel(HOME, 'salesFeed'), 'sales-ch2');
    assert.equal(tables.guilds.find((r) => r.guild_id === HOME).settings.channels.salesFeed, 'sales-ch2', 'saved in the guilds table');
    assert.equal(guilds.getFeatureChannel(HOME, 'mintFeed'), '', 'the mint feed channel is not touched');
    const h2 = comp(homeGuild, 'setup:ch:salesFeed', []);
    await setupCmd.handleComponent(h2);
    assert.equal(guilds.getFeatureChannel(HOME, 'salesFeed'), '');
    assert.match(h2.out.at(-1).content, /sales feed is off/);
    const ids = h2.out.at(-1).components[1].toJSON().components.map((b) => b.custom_id);
    assert.deepEqual(ids, ['setup:createhome', 'setup:mintch', 'setup:minttest', 'setup:salesch', 'setup:salestest']);
    assert.match(h2.out.at(-1).content, /Mint feed: .*\nSales feed: \*not set\* · off \(pick the sales feed channel in \/setup\)/);
    // picked again: the panel shows the channel and the status
    const h3 = comp(homeGuild, 'setup:ch:salesFeed', ['sales-ch']);
    await setupCmd.handleComponent(h3);
    assert.match(h3.out.at(-1).content, /✅ Sales feed channel \(every HΛVØCZ sale is posted there\) is now <#sales-ch>\./);
    assert.match(h3.out.at(-1).content, /Sales feed: <#sales-ch> · on/);
    // "Create missing channels" never creates a sales feed channel
    assert.ok(!require(src('setup.js')).KEYS.salesFeed);
  });

  await test('/status and /help: the sales feed appears in the home server only', async () => {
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
    assert.match(text(hs), /Sales feed: <#sales-ch> \(on \(starts with the bot\)\)/);
    const cs = slash(custGuild);
    await statusCmd.execute(cs);
    assert.ok(!/Sales feed/.test(text(cs)));
    const hh = slash(homeGuild);
    await helpCmd.execute(hh);
    assert.match(text(hh), /Sales feed <#sales-ch>/);
    assert.match(text(hh), /Admins: sales feed/);
    const ch = slash(custGuild);
    await helpCmd.execute(ch);
    assert.ok(!/[Ss]ales feed/.test(text(ch)));
  });

  say('== 2. Reading REAL mainnet sales ==');
  await test('real sales: Magic Eden (its own sale price), Tensor (sale event), another marketplace (program shown); buyer + seller right', async () => {
    for (const [name, p] of Object.entries(PARTS)) {
      const r = REAL[name];
      const [it, ...more] = salesFeed.parseSaleTx(r.tx, r.signature, { collection: r.collection });
      assert.equal(more.length, 0, `${name}: one sale`);
      assert.ok(it, `${name}: found`);
      assert.equal(it.priceLamports, p.price, `${name}: price`);
      assert.equal(it.marketplace, p.market, `${name}: marketplace`);
      assert.equal(it.approx, false, `${name}: exact price from the marketplace`);
      if (p.buyer) assert.equal(it.buyer, p.buyer, `${name}: buyer`);
      if (p.seller) assert.equal(it.seller, p.seller, `${name}: seller`);
      if (p.asset) assert.equal(it.assetId, p.asset, `${name}: NFT`);
    }
    // another collection's sale is never ours
    assert.deepEqual(salesFeed.parseSaleTx(REAL.me_sale_1.tx, 'x', { collection: COL }), []);
  });

  await test('real NOT-sales are ignored: listings, delistings, cancelled listing, wallet transfer (a listing refunds a little rent)', async () => {
    for (const name of NOT_SALES) {
      const r = REAL[name];
      assert.deepEqual(salesFeed.parseSaleTx(r.tx, r.signature, { collection: r.collection }), [], `${name} is not a sale`);
    }
    assert.deepEqual(salesFeed.parseSaleTx({ meta: { err: { InstructionError: [0, 'x'] } } }, 'f', { collection: COL }), [], 'a failed transaction is not a sale');
  });

  await test('Tensor sale event: decoded; a sale paid in a token is shown as such (not as SOL)', async () => {
    const r = REAL.tensor_sale;
    const noop = r.tx.meta.innerInstructions.flatMap((g) => g.instructions).find((ix) => ix.programId === 'TCMPhJdwDryooaGtiocG1u3xcYbRpiJzb283XfCZsDp');
    const raw = mintFeed.b58decode(noop.data);
    const ev = salesFeed.decodeTakeEvent(raw);
    assert.equal(ev.amount, 10820709);
    assert.equal(ev.currency, null);
    assert.equal(ev.taker, PARTS.tensor_sale.buyer);
    assert.equal(salesFeed.decodeTakeEvent(Buffer.alloc(200)), null, 'other data is not an event');
    const d = salesFeed.saleEmbedData({ nonSol: true, buyer: addr(), seller: addr(), marketplace: 'Tensor', program: 'TCMPhJdwDryooaGtiocG1u3xcYbRpiJzb283XfCZsDp', assetId: addr() });
    assert.equal(field(d, 'Price'), 'paid in a token (not SOL)');
  });

  await test('embed: NFT name + image, price, marketplace link, shortened wallets; unknown program shown by its short address', async () => {
    const asset = addr();
    const buyer = addr();
    const seller = addr();
    const d = salesFeed.saleEmbedData({ assetId: asset, buyer, seller, priceLamports: 346907361, marketplace: 'Magic Eden', program: 'M2mx93ekt1fmXSVkTrUL9xVFHkmME8HTUi5Cyc5aF7K', signature: 'SIG', name: 'HΛVØCZ #7', image: 'https://img.example/7.png', blockTime: 1765000000 });
    assert.equal(d.title, 'HΛVØCZ #7 sold!');
    assert.equal(d.image, 'https://img.example/7.png');
    assert.equal(d.url, `https://solscan.io/token/${asset}`);
    assert.equal(field(d, 'Price'), '0.3469 SOL');
    assert.equal(field(d, 'Marketplace'), `[Magic Eden](https://magiceden.io/item-details/${asset})`);
    assert.equal(field(d, 'Buyer'), `[${buyer.slice(0, 4)}…${buyer.slice(-4)}](https://solscan.io/account/${buyer})`);
    assert.equal(field(d, 'Seller'), `[${seller.slice(0, 4)}…${seller.slice(-4)}](https://solscan.io/account/${seller})`);
    assert.equal(field(d, 'Transaction'), '[View on Solscan](https://solscan.io/tx/SIG)');
    assert.match(d.footer, /sales feed$/);
    assert.equal(field(salesFeed.saleEmbedData({ assetId: asset, buyer, seller, priceLamports: 1, marketplace: 'Tensor', program: 'TCMPhJdwDryooaGtiocG1u3xcYbRpiJzb283XfCZsDp' }), 'Marketplace'), `[Tensor](https://www.tensor.trade/item/${asset})`);
    assert.equal(field(salesFeed.saleEmbedData({ assetId: asset, buyer, seller, priceLamports: 1, marketplace: 'Other marketplace', program: '7Aru291A64wrTkUDaRv6HqxVBre6ivXWL94cUoCtQF9V' }), 'Marketplace'), 'Other marketplace (7Aru…QF9V)');
    assert.equal(field(salesFeed.saleEmbedData({ assetId: asset, buyer, seller, priceLamports: 123456789, approx: true, marketplace: 'Other marketplace' }), 'Price'), '≈ 0.1235 SOL');
  });

  say('== 3. Live feed ==');
  await test('first run starts from now (no old sales); then every sale is posted with image, price, marketplace, buyer, seller', async () => {
    resetAll();
    sale(); // history before the feed was switched on
    assert.deepEqual(await salesFeed.tick(client), { initialized: true });
    assert.equal(sent.length, 0, 'no history posted');
    const me = realTx('me_sale_1');
    const ts = realTx('tensor_sale');
    const ot = sale();
    realTx('me_listing'); // not a sale
    mintTx(); // a mint touches the collection too: not a sale
    const r = await salesFeed.tick(client);
    assert.equal(r.found, 3);
    const e = saleEmbeds();
    assert.equal(posts().length, 1);
    assert.equal(posts()[0].content, '💸 **3 new sales!**');
    assert.deepEqual(e.map((x) => x.url), [me.asset, ts.asset, ot.asset].map((a) => `https://solscan.io/token/${a}`), 'in chain order');
    assert.deepEqual(e.map((x) => field(x, 'Price')), ['0.3469 SOL', '0.0108 SOL', '0.4 SOL']);
    assert.ok(field(e[0], 'Marketplace').startsWith('[Magic Eden]'));
    assert.ok(field(e[1], 'Marketplace').startsWith('[Tensor]'));
    assert.equal(field(e[2], 'Marketplace'), 'Other marketplace (7Aru…QF9V)');
    assert.equal(e[0].image.url, `https://img.example/${me.asset}.png`);
    assert.match(e[0].title, /^HΛVØCZ #\d+ sold!$/);
    assert.ok(field(e[0], 'Buyer').includes(me.buyer) && field(e[0], 'Seller').includes(me.seller));
    assert.deepEqual(posts()[0].allowedMentions, { parse: [] });
    assert.ok(chain.txVersions.every((v) => v === 1), 'transactions are read with version 1 allowed (newer transactions)');
    assert.equal(tables.sales_feed_state[0].watch_address, COL);
  });

  await test('buyer / seller known to Vexo (wallet submitted here): Discord display name as plain text, never a ping', async () => {
    resetAll();
    await salesFeed.tick(client);
    const buyer = addr();
    const seller = addr();
    tables.wallet_submissions.push({ guild_id: HOME, user_id: '444444444444444440', wallet: buyer }, { guild_id: HOME, user_id: '555555555555555550', wallet: seller });
    memberNames.set('444444444444444440', 'Remo_*the*_buyer');
    memberNames.set('555555555555555550', '@everyone');
    tables.wallet_submissions.push({ guild_id: A, user_id: '666666666666666660', wallet: addr() });
    sale({ buyer, seller });
    const unknownSeller = addr();
    sale({ buyer, seller: unknownSeller });
    await salesFeed.tick(client);
    const e = saleEmbeds();
    assert.equal(field(e[0], 'Buyer'), 'Remo\\_\\*the\\*\\_buyer', 'display name, markdown escaped');
    assert.ok(!field(e[0], 'Seller').includes('@everyone'), 'a name can never ping');
    assert.ok(field(e[0], 'Seller').includes('everyone'));
    assert.ok(!JSON.stringify(e).includes('<@'), 'no member mention');
    assert.equal(field(e[1], 'Seller'), `[${unknownSeller.slice(0, 4)}…${unknownSeller.slice(-4)}](https://solscan.io/account/${unknownSeller})`, 'unknown wallet = shortened wallet');
  });

  await test('12 sales at once -> 3 messages of 5 + 5 + 2, none dropped, none twice', async () => {
    resetAll();
    await salesFeed.tick(client);
    const assets = [];
    for (let i = 0; i < 12; i++) assets.push(sale().asset);
    await salesFeed.tick(client);
    assert.deepEqual(posts().map((p) => p.embeds.length), [5, 5, 2]);
    assert.deepEqual(saleEmbeds().map((e) => e.url), assets.map((a) => `https://solscan.io/token/${a}`));
  });

  await test('restart: only newer sales are posted, never the old ones again', async () => {
    resetAll();
    await salesFeed.tick(client);
    const a = sale();
    await salesFeed.tick(client);
    assert.equal(tables.sales_feed_state[0].last_signature, a.signature);
    salesFeed._test.reset(); // memory gone, position in the database
    const b = sale();
    await salesFeed.tick(client);
    assert.deepEqual(saleEmbeds().map((e) => e.url), [a.asset, b.asset].map((x) => `https://solscan.io/token/${x}`));
  });

  await test('two copies of the bot at the same time (deploy overlap): every sale is posted once', async () => {
    resetAll();
    await salesFeed.tick(client);
    delete require.cache[src('salesFeed.js')];
    delete require.cache[src('claims.js')];
    const copy2 = require(src('salesFeed.js'));
    Object.assign(copy2._test.T, { sendGapMs: 0, imageWaitMs: 0, batchGapMs: 0 });
    for (let i = 0; i < 7; i++) sale();
    await Promise.all([salesFeed.tick(client), copy2.tick(client)]);
    await Promise.all([salesFeed.tick(client), copy2.tick(client)]);
    const urls = saleEmbeds().map((e) => e.url);
    assert.equal(urls.length, 7, `7 sales, got ${urls.length}`);
    assert.equal(new Set(urls).size, 7);
    assert.ok([...tables.event_claims.keys()].every((k) => k.startsWith('salesfeed:')));
    copy2._test.reset();
  });

  await test('the mint feed keeps working on its own: mints go to the mint channel, sales to the sales channel', async () => {
    resetAll();
    setRows({ homeMint: 'mint-ch' });
    await salesFeed.tick(client);
    await mintFeed.tick(client);
    sale();
    mintTx();
    await salesFeed.tick(client);
    await mintFeed.tick(client);
    assert.equal(saleEmbeds().length, 1);
    assert.equal(saleEmbeds('mint-ch').length, 0, 'no sale in the mint channel');
    assert.equal(posts('sales-ch').filter((p) => p.embeds.some((e) => /minted!/.test(e.title))).length, 0, 'no mint in the sales channel');
    assert.equal(tables.mint_feed_state.length, 1, 'the mint feed keeps its own state');
    assert.equal(tables.sales_feed_state.length, 1);
  });

  say('== 4. Off switches and errors ==');
  await test('missing HELIUS_API_KEY: off with ONE clear line in the logs channel; MINT_COLLECTION_ADDRESS=off: off silently', async () => {
    resetAll();
    process.env.HELIUS_API_KEY = '';
    assert.equal(salesFeed.startTimer(client), false);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(await salesFeed.tick(client), { off: 'HELIUS_API_KEY is missing' });
    assert.equal(posts('home-logs').length, 1);
    assert.equal(posts('home-logs')[0].embeds[0].title, '💸 Sales feed problem');
    assert.match(posts('home-logs')[0].embeds[0].description, /Sales feed is OFF: HELIUS_API_KEY is missing/);
    assert.equal(posts().length, 0);
    assert.match(salesFeed.statusText(), /off \(HELIUS_API_KEY is missing\)/);
    resetAll();
    process.env.MINT_COLLECTION_ADDRESS = 'off';
    assert.equal(salesFeed.startTimer(client), false);
    await new Promise((r) => setImmediate(r));
    assert.equal(sent.length, 0);
    assert.equal(chain.calls, 0);
    salesFeed.stopTimer();
  });

  await test('RPC down: no crash, one log line (not every check), the key never shown; when back, no sale is lost', async () => {
    resetAll();
    await salesFeed.tick(client);
    const s = sale();
    chain.down = true;
    const r1 = await salesFeed.tick(client);
    await salesFeed.tick(client);
    assert.match(r1.error, /HTTP 503/);
    assert.equal(posts('home-logs').length, 1);
    assert.ok(!JSON.stringify(sent).includes('test-key-123'));
    assert.match(salesFeed.statusText(), /last problem: Sales feed check failed/);
    chain.down = false;
    await salesFeed.tick(client);
    assert.deepEqual(saleEmbeds().map((e) => e.url), [`https://solscan.io/token/${s.asset}`]);
    assert.ok(!/last problem/.test(salesFeed.statusText()));
  });

  await test('the sales channel cannot be written: sales wait (logs channel told) and are posted once it works again', async () => {
    resetAll();
    await salesFeed.tick(client);
    sale();
    sale();
    failSend = true;
    await salesFeed.tick(client);
    assert.equal(posts().length, 0);
    assert.match(posts('home-logs')[0].embeds[0].description, /could not post sales/);
    failSend = false;
    await salesFeed.tick(client);
    assert.equal(saleEmbeds().length, 2);
  });

  await test('without the sales_feed_state table (SQL not run yet): still posts, nothing twice in this run', async () => {
    resetAll();
    stateTableMissing = true;
    await salesFeed.tick(client);
    sale();
    await salesFeed.tick(client);
    await salesFeed.tick(client);
    assert.equal(saleEmbeds().length, 1);
    assert.match(salesFeed.statusText(), /migration_salesfeed\.sql/);
  });

  say('== 5. Dry run ==');
  await test('dry run: real HΛVØCZ sales marked TEST; none yet = real sales of a demo collection, clearly marked; no key = sample', async () => {
    resetAll();
    for (let i = 0; i < 4; i++) sale();
    const note = await salesFeed.dryRun(client, homeGuild.channels.cache.get('test-ch'));
    let p = posts('test-ch');
    assert.equal(p.length, 1);
    assert.match(p[0].content, /TEST/);
    assert.equal(p[0].embeds.length, 3);
    assert.ok(p[0].embeds.every((e) => e.title.startsWith('🧪 TEST · ') && e.footer.text.startsWith('TEST')));
    assert.match(note, /Found 3 recent real sale\(s\) of the HΛVØCZ collection/);
    assert.equal(tables.sales_feed_state.length, 0, 'nothing saved');
    assert.equal(tables.event_claims.size, 0, 'nothing claimed');
    assert.equal(posts().length, 0, 'the real sales channel is not touched');
    // no HΛVØCZ sale yet (the real situation now): the demo collection
    chain.sigs = [];
    const note2 = await salesFeed.dryRun(client, homeGuild.channels.cache.get('test-ch'));
    p = posts('test-ch');
    assert.match(note2, /No HΛVØCZ sale/);
    assert.match(note2, /ANOTHER Core collection/);
    assert.match(p[1].content, /NOT HΛVØCZ NFTs/);
    assert.ok(p[1].embeds.length >= 1 && p[1].embeds.every((e) => /demo: a sale of ANOTHER collection/.test(e.footer.text)));
    // no key: a sample
    process.env.HELIUS_API_KEY = '';
    const note3 = await salesFeed.dryRun(client, homeGuild.channels.cache.get('test-ch'));
    assert.match(note3, /HELIUS_API_KEY is missing/);
    assert.match(posts('test-ch')[2].embeds[0].title, /^🧪 TEST · .*\(sample\) sold!$/);
  });

  say('== 6. Build ==');
  await test('build marker and the outdated-file check', async () => {
    assert.match(require(src('build.js')).BUILD, /^[a-z0-9-]+-v\d+$/); // salesfeed-v1 or a later build (holders-v1, ...)
    assert.deepEqual(require(src('buildCheck.js')).staleFiles(), []);
    assert.equal(salesFeed.DEMO_COLLECTION, DEMO);
  });

  say(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
