// Flex (build flex-v1): trigger parsing (fast path + AI fallback), filler words, trait matching, counted NFTs only,
// the "verify first" hint, cooldowns, two bot copies, no wallet address in the post, channel / collection / premium
// gating, and the message handler (a flex never also gets a Q&A reply). Run: node tests/flex.test.js
// Fully offline: Discord, Supabase, Helius and the AI are faked. Nothing is sent anywhere.
const assert = require('assert');
const crypto = require('crypto');

const HOME = '100000000000000001';
const A = '200000000000000002'; // customer server in its trial (premium)
const FREE = '300000000000000003'; // customer server on the free plan
const NOCOL = '400000000000000004'; // trial server with a Flex channel but no holder rule
const REMO = '111111111111111110';
const BOT = '999999999999999999';
const U1 = '500000000000000001'; // verified holder
const U2 = '500000000000000002'; // not verified
const U3 = '500000000000000003'; // verified, but only listed NFTs
Object.assign(process.env, {
  DISCORD_TOKEN: 'x', CLIENT_ID: 'x', GUILD_ID: HOME, HOME_GUILD_ID: HOME, OWNER_ID: REMO, SUPABASE_URL: 'http://fake', SUPABASE_SERVICE_KEY: 'x',
  AI_PROVIDER: 'openai', OPENAI_API_KEY: 'x', BOSS_USER_ID: REMO, TRIAL_DAYS: '15', LOGS_CHANNEL_ID: 'home-logs', TIMEZONE: 'UTC',
  ASK_CHANNEL_ID: 'home-chat', WELCOME_CHANNEL_ID: 'home-welcome',
  HELIUS_API_KEY: 'test-helius-key', PUBLIC_BASE_URL: 'https://verify.example.com', HOLDER_WEBHOOK_SECRET: '', HOLDER_REALTIME: '', HOLDER_DAILY_DAS_LIMIT: '',
});
const src = (p) => require.resolve(`../src/${p}`);

// ---------------------------------------------------------------- base58 addresses
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58(bytes) {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let s = '';
  while (n > 0n) {
    s = B58[Number(n % 58n)] + s;
    n /= 58n;
  }
  return s;
}
const addr = (seed) => b58(crypto.createHash('sha256').update(String(seed)).digest());
const COLL = addr('collection-havocz');
const COLL2 = addr('collection-other');
const W1 = addr('wallet-1');
const W1b = addr('wallet-1b');
const W3 = addr('wallet-3');
const MKT = addr('marketplace');

// ---------------------------------------------------------------- fake Supabase
const tables = { guilds: [], holder_wallet_links: [], holder_rules: [], holder_settings: [] };
const clone = (o) => (o === undefined ? o : JSON.parse(JSON.stringify(o)));
const claimKeys = new Set();
const fakeDb = {
  async rpc(name, a) {
    if (name === 'claim_event') {
      if (a.p_lease_seconds != null) return { data: true, error: null };
      if (claimKeys.has(a.p_key)) return { data: false, error: null };
      claimKeys.add(a.p_key);
      return { data: true, error: null };
    }
    return { data: 0, error: null };
  },
  from(table) {
    const q = { f: [], single: false };
    const api = {
      select: () => api, order: () => api, limit: () => api, range: () => api,
      eq: (k, v) => (q.f.push((r) => String(r[k]) === String(v)), api),
      insert: () => api, upsert: () => api, update: () => api, delete: () => api,
      single: () => ((q.single = true), api), maybeSingle: () => ((q.single = true), api),
      then: (res, rej) => Promise.resolve(run()).then(res, rej),
    };
    function run() {
      const m = (tables[table] || []).filter((r) => q.f.every((f) => f(r)));
      return { data: q.single ? (m[0] ? clone(m[0]) : null) : m.map(clone), error: null };
    }
    return api;
  },
};
require.cache[src('db.js')] = { id: src('db.js'), filename: src('db.js'), loaded: true, exports: fakeDb };

// ---------------------------------------------------------------- fake Helius DAS
const assetsByOwner = {};
let dasCalls = 0;
const core = (owner, collection, name, attributes, extra = {}) => ({
  id: addr(`${owner}:${name}:${Math.random()}`),
  interface: 'MplCoreAsset',
  burnt: false,
  grouping: [{ group_key: 'collection', group_value: collection }],
  ownership: { owner, frozen: false, delegated: false, delegate: null },
  content: { metadata: { name, attributes }, links: { image: `https://img.example.com/${encodeURIComponent(name)}.png` }, files: [] },
  ...extra,
});
const listed = (owner, name, attributes) =>
  core(owner, COLL, name, attributes, { ownership: { owner, frozen: true, delegated: true, delegate: MKT }, plugins: { freeze_delegate: { authority: { type: 'Address', address: MKT }, data: { frozen: true } }, transfer_delegate: { authority: { type: 'Address', address: MKT }, data: {} } } });
assetsByOwner[W1] = [
  core(W1, COLL, 'Havocz #123', [{ trait_type: 'Headwear', value: 'Golden Crown' }, { trait_type: 'Body', value: 'Skeleton' }, { trait_type: 'Background', value: 'Red' }]),
  core(W1, COLL, 'Havocz #7', [{ trait_type: 'Headwear', value: 'Beanie' }, { trait_type: 'Body', value: 'Zombie' }, { trait_type: 'Background', value: 'Shredded Blue' }]),
  listed(W1, 'Havocz #900', [{ trait_type: 'Headwear', value: 'Diamond Tiara' }, { trait_type: 'Body', value: 'Robot' }]),
  core(W1, COLL2, 'Other #1', [{ trait_type: 'Hat', value: 'Pirate Hat' }]),
];
assetsByOwner[W1b] = [core(W1b, COLL, 'Havocz #55', [{ trait_type: 'Eyes', value: 'Laser' }, { trait_type: 'Headwear', value: 'Silver Crown' }])];
assetsByOwner[W3] = [listed(W3, 'Havocz #300', [{ trait_type: 'Headwear', value: 'Crown' }])];
global.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.startsWith('https://mainnet.helius-rpc.com/?api-key=')) {
    const body = JSON.parse(opts.body);
    dasCalls++;
    if (body.method === 'getAssetsByOwner') {
      const all = assetsByOwner[body.params.ownerAddress] || [];
      return { ok: true, status: 200, json: async () => ({ result: { items: all.slice((body.params.page - 1) * 1000, body.params.page * 1000) } }) };
    }
  }
  throw new Error(`unexpected fetch ${u}`);
};

// ---------------------------------------------------------------- fake Discord
const channels = {};
function textChannel(id, guildId) {
  return (channels[id] ||= { id, guildId, isTextBased: () => true, sent: [], send: async (m) => (channels[id].sent.push(m), m) });
}
for (const [id, g] of [['home-logs', HOME], ['a-logs', A]]) textChannel(id, g);
const client = { user: { id: BOT }, channels: { fetch: async (id) => channels[id] || null } };
const guildObj = (id) => ({ id, name: `g${id.slice(-1)}` });
let msgN = 0;
function msg(guildId, channelId, userId, content, { failImage = false } = {}) {
  const replies = [];
  return {
    id: `m${++msgN}`,
    guild: guildObj(guildId),
    guildId,
    channelId,
    content,
    author: { id: userId, bot: false, username: `user${userId.slice(-1)}` },
    member: { displayName: `Holder ${userId.slice(-1)}` },
    client,
    replies,
    reply: async (p) => {
      if (failImage && p.embeds?.[0]?.data?.image) throw new Error('Invalid Form Body');
      replies.push(p);
      return { id: `r${msgN}` };
    },
  };
}

// ---------------------------------------------------------------- data
const future = new Date(Date.now() + 10 * 86400000).toISOString();
const past = new Date(Date.now() - 86400000).toISOString();
const guilds = require(src('guilds.js'));
const rows = guilds._test.rows;
rows.set(HOME, { guild_id: HOME, status: 'active', settings: { channels: { holder: 'home-verify' } } });
rows.set(A, { guild_id: A, status: 'active', trial_ends_at: future, settings: { channels: { flex: 'a-flex', holder: 'a-verify', logs: 'a-logs' } } });
rows.set(FREE, { guild_id: FREE, status: 'active', trial_ends_at: past, settings: { channels: { flex: 'f-flex' } } });
rows.set(NOCOL, { guild_id: NOCOL, status: 'active', trial_ends_at: future, settings: { channels: { flex: 'n-flex' } } });
tables.holder_rules.push(
  { id: 1, guild_id: HOME, collection: COLL, min_count: 1, role_id: 'r1', name: 'Holder' },
  { id: 2, guild_id: A, collection: COLL, min_count: 1, role_id: 'r2', name: 'Holder' },
  { id: 3, guild_id: FREE, collection: COLL, min_count: 1, role_id: 'r3', name: 'Holder' }
);
tables.holder_wallet_links.push({ id: 1, discord_id: U1, wallet: W1 }, { id: 2, discord_id: U1, wallet: W1b }, { id: 3, discord_id: U3, wallet: W3 });

const holders = require(src('holders.js'));
const flex = require(src('flex.js'));
const ai = { calls: [], mode: 'ok', answer: '{"intent":"flex","trait":"crown","number":null,"confidence":0.95}' };
flex._test.deps.ai = () => ({
  chat: async (system, user, opts) => {
    ai.calls.push({ system, user, opts });
    if (ai.mode === 'error') throw new Error('AI down');
    return ai.answer;
  },
});

// the message handler with every other handler faked (only the order / "no second reply" is tested)
const respondCalls = [];
const stub = (p, exports) => (require.cache[src(p)] = { id: src(p), filename: src(p), loaded: true, exports });
stub('replies.js', { respond: async (m) => (respondCalls.push(m.id), { isAsk: false }), welcomeBack: async () => {} });
stub('tasks/index.js', { handleMessage: async () => false, handleControlMessage: async () => false });
stub('xDrop.js', { handle: async () => false });
stub('automod.js', { handle: async () => false });
stub('learn.js', { onMessage: () => {} });
stub('points.js', { isEligible: () => false, recordMessage: async () => {}, today: () => '2026-12-13' });
stub('offlineChat.js', { noteHuman: () => {} });
const onMessage = require(src('events/messageCreate.js'));

// ---------------------------------------------------------------- tiny test runner
let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    flex._test.reset();
    holders._test.holdingsCache.clear();
    ai.calls.length = 0;
    ai.mode = 'ok';
    ai.answer = '{"intent":"flex","trait":"crown","number":null,"confidence":0.95}';
    await fn();
    passed++;
    console.log(`PASS  ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL  ${name}\n      ${err && err.stack ? err.stack.split('\n').slice(0, 3).join('\n      ') : err}`);
  }
}
const silence = async (fn) => {
  const { log, error } = console;
  console.log = () => {};
  console.error = () => {};
  try {
    return await fn();
  } finally {
    Object.assign(console, { log, error });
  }
};
const run = (m) => silence(() => flex.handle(m));
const embedOf = (m) => m.replies[0]?.embeds?.[0]?.data;
const textOf = (p) => JSON.stringify(p);

(async () => {
  // ---------------------------------------------------------------- parsing
  await test('fast path: every example command parses without AI', () => {
    const P = (t) => flex.parse(t, { botId: BOT });
    assert.deepEqual(P('flex'), { kind: 'flex', mode: 'random', trait: null, number: null });
    assert.equal(P('flex nft').mode, 'random');
    assert.equal(P('flex my nft').mode, 'random');
    assert.equal(P('Flex!').mode, 'random');
    assert.deepEqual([P('flex crown').mode, P('flex crown').trait], ['trait', 'crown']);
    assert.equal(P('flex my crown').trait, 'crown');
    assert.equal(P('flex a skeleton').trait, 'skeleton');
    assert.equal(P('flex my golden crown nft').trait, 'golden crown');
    assert.equal(P(`<@${BOT}> flex crown`).trait, 'crown');
    assert.equal(P(`<@!${BOT}> flex`).mode, 'random');
    assert.deepEqual([P('flex #123').mode, P('flex #123').number], ['number', 123]);
    assert.equal(P('flex 123').number, 123);
    assert.equal(P('flex help').mode, 'help');
    assert.equal(P('vexo flex crown').trait, 'crown');
    assert.equal(P('yo flex the skeleton one pls').trait, 'skeleton');
  });

  await test('statements about flexing, long chat and messages to others are never a flex (and never sent to the AI)', () => {
    const P = (t) => flex.parse(t, { botId: BOT }).kind;
    for (const t of ['I will flex later', "don't flex", 'dont flex', 'no flex', 'flexing is fun', 'he flexed yesterday', 'what does flex mean', 'stop flex', 'flex is cool', "they're gonna flex", 'hello everyone', 'nice nft']) assert.equal(P(t), 'none', t);
    assert.equal(P('so yesterday i was talking with my friend about how people like to flex their nfts all the time'), 'none');
    assert.equal(P('<@123456789012345678> flex your crown'), 'none'); // talking to another member
  });

  await test('the AI fallback is only for unclear short messages', () => {
    const P = (t) => flex.parse(t, { botId: BOT }).kind;
    assert.equal(P('bro flex your crown pls'), 'maybe');
    assert.equal(P('can u flex my skeleton one'), 'maybe');
    assert.equal(P('time to flex'), 'maybe');
  });

  await test('filler words are removed from the trait phrase, the list lives in one constants block', () => {
    for (const w of ['my', 'your', 'a', 'an', 'the', 'one', 'some', 'any', 'random', 'nft', 'nfts', 'pls', 'please', 'with', 'of', 'me']) assert.ok(flex.FILLER.has(w), w);
    assert.equal(flex.parse('flex me a random nft with crown').trait, 'crown');
    assert.equal(flex.parse('flex me some random nft with a crown please').kind, 'maybe'); // 9 words: too long for the fast path
    assert.equal(flex.parse('flex any of the skeletons').trait, 'skeletons');
    assert.ok(flex.LIMITS.userCooldownMs === 20000 && flex.LIMITS.channelPerMinute === 6 && flex.LIMITS.aiMinConfidence === 0.8);
  });

  await test('AI answer reading: only intent "flex" with confidence >= 0.8; anything else is silence', () => {
    assert.deepEqual(flex.readAiAnswer('{"intent":"flex","trait":"crown","number":null,"confidence":0.9}'), { kind: 'flex', mode: 'trait', trait: 'crown', number: null });
    assert.equal(flex.readAiAnswer('{"intent":"flex","trait":"my skeleton one","number":null,"confidence":0.8}').trait, 'skeleton');
    assert.equal(flex.readAiAnswer('{"intent":"flex","trait":null,"number":123,"confidence":0.99}').number, 123);
    assert.equal(flex.readAiAnswer('{"intent":"flex","trait":null,"number":null,"confidence":1}').mode, 'random');
    assert.equal(flex.readAiAnswer('{"intent":"not_flex","trait":null,"number":null,"confidence":0.99}'), null);
    assert.equal(flex.readAiAnswer('{"intent":"flex","trait":"crown","number":null,"confidence":0.79}'), null);
    assert.equal(flex.readAiAnswer('{"intent":"flex","trait":"crown"}'), null);
    assert.equal(flex.readAiAnswer('sure, flexing now'), null);
    assert.equal(flex.readAiAnswer(''), null);
    assert.equal(flex.readAiAnswer('[1,2]'), null);
  });

  // ---------------------------------------------------------------- matching
  const nfts = [
    { id: '1', name: 'Havocz #123', attrs: [{ trait: 'Headwear', value: 'Golden Crown' }, { trait: 'Body', value: 'Skeleton' }, { trait: 'Background', value: 'Red' }] },
    { id: '2', name: 'Havocz #7', attrs: [{ trait: 'Headwear', value: 'Beanie' }, { trait: 'Body', value: 'Zombie' }, { trait: 'Background', value: 'Shredded Blue' }] },
    { id: '3', name: 'Havocz #55', attrs: [{ trait: 'Eyes', value: 'Laser' }, { trait: 'Headwear', value: 'Silver Crown' }] },
  ];
  const ids = (list) => list.map((x) => x.nft.id).sort();
  await test('trait matching: case, whole word, substring, trait names, multi-word, plural, no match', () => {
    assert.deepEqual(ids(flex.matchTrait(nfts, 'CROWN')), ['1', '3']);
    assert.deepEqual(ids(flex.matchTrait(nfts, 'golden crown')), ['1']);
    assert.deepEqual(ids(flex.matchTrait(nfts, 'skeletons')), ['1']);
    assert.deepEqual(ids(flex.matchTrait(nfts, 'skel')), ['1']); // part of a word
    assert.deepEqual(ids(flex.matchTrait(nfts, 'red')), ['1']); // whole word "Red" wins over "Shredded"
    assert.deepEqual(ids(flex.matchTrait(nfts, 'eyes')), ['3']); // a trait NAME
    assert.deepEqual(ids(flex.matchTrait(nfts, 'laser silver')), ['3']); // every word, different traits
    assert.deepEqual(ids(flex.matchTrait(nfts, 'zombie crown')), []);
    assert.deepEqual(ids(flex.matchTrait(nfts, 'dragon')), []);
    const hit = flex.matchTrait(nfts, 'golden crown')[0];
    assert.deepEqual([...hit.hits], [0]);
    assert.equal(flex.numberOf('Havocz #0123'), 123);
    assert.equal(flex.numberOf('Havocz 42'), 42);
    assert.equal(flex.numberOf('Havocz'), null);
  });

  await test('DAS data -> name, image and traits (content attributes + Core attribute plugin), no hard-coded trait list', () => {
    const m = flex.compact({ id: 'x', grouping: [{ group_key: 'collection', group_value: COLL }], content: { metadata: { name: 'A #1', attributes: [{ trait_type: 'Mood', value: 'Angry' }, { trait_type: 'Level', value: 7 }] }, files: [{ uri: 'https://f.example/a.png', mime: 'image/png' }], links: {} }, plugins: { attributes: { data: { attribute_list: [{ key: 'Aura', value: 'Fire' }, { key: 'Mood', value: 'Angry' }] } } } });
    assert.deepEqual(m.attrs, [{ trait: 'Mood', value: 'Angry' }, { trait: 'Level', value: '7' }, { trait: 'Aura', value: 'Fire' }]);
    assert.equal(m.image, 'https://f.example/a.png');
    assert.equal(m.collection, COLL);
    assert.equal(flex.compact({ id: 'y', content: { links: { image: 'javascript:alert(1)' } } }).image, '');
  });

  // ---------------------------------------------------------------- the handler
  await test('random flex: counted NFTs of the rule collection only (never listed, never another collection); crimson embed, no wallet', async () => {
    const seen = new Set();
    for (let i = 0; i < 40; i++) {
      flex._test.reset();
      const m = msg(HOME, 'home-chat', U1, 'flex');
      assert.equal(await run(m), true);
      const e = embedOf(m);
      assert.equal(e.color, 0xe11d48);
      seen.add(e.title);
      const all = textOf(m.replies[0]);
      for (const w of [W1, W1b, W3]) assert.ok(!all.includes(w) && !all.includes(w.slice(0, 4) + '…'), 'no wallet address');
      assert.match(e.description, /Flexed by \*\*Holder 1\*\*/);
      assert.ok(e.image?.url?.startsWith('https://img.example.com/'));
      assert.deepEqual(m.replies[0].allowedMentions, { parse: [], users: [U1], repliedUser: true });
    }
    assert.deepEqual([...seen].sort(), ['Havocz #123', 'Havocz #55', 'Havocz #7']); // both wallets, never #900 (listed) or Other #1
  });

  await test('trait flex: "flex my crown" picks a crown NFT and highlights the trait; no match = a short line', async () => {
    for (let i = 0; i < 15; i++) {
      flex._test.reset();
      const m = msg(HOME, 'home-chat', U1, 'flex my crown');
      await run(m);
      const e = embedOf(m);
      assert.ok(['Havocz #123', 'Havocz #55'].includes(e.title), e.title);
      assert.match(e.description, /✨ \*\*Headwear: (Golden|Silver) Crown\*\*/);
    }
    flex._test.reset();
    const m = msg(HOME, 'home-chat', U1, 'flex diamond tiara'); // only on the LISTED NFT
    await run(m);
    assert.match(m.replies[0].content, /None of your NFTs has \*\*diamond tiara\*\*/);
    assert.ok(!m.replies[0].embeds);
  });

  await test('"flex #123" shows that NFT; a number they do not hold gets a short line; "flex help" explains', async () => {
    const m = msg(HOME, 'home-chat', U1, 'flex #123');
    await run(m);
    assert.equal(embedOf(m).title, 'Havocz #123');
    flex._test.reset();
    const m2 = msg(HOME, 'home-chat', U1, 'flex #900'); // listed
    await run(m2);
    assert.match(m2.replies[0].content, /You don't hold #900/);
    flex._test.reset();
    const m3 = msg(HOME, 'home-chat', U1, 'flex help');
    await run(m3);
    assert.match(m3.replies[0].content, /`flex <trait>`/);
  });

  await test('not verified: ONE hint pointing to the holder-verify channel, then silence; only listed NFTs = the other hint', async () => {
    const m = msg(HOME, 'home-chat', U2, 'flex');
    assert.equal(await run(m), true);
    assert.match(m.replies[0].content, /Only verified holders can flex\. Link your wallet in <#home-verify>/);
    assert.ok(!m.replies[0].embeds);
    flex._test.reset();
    const m3 = msg(HOME, 'home-chat', U3, 'flex');
    await run(m3);
    assert.match(m3.replies[0].content, /can't find a counted NFT/);
  });

  await test('the hint is rate-limited: a second flex by the same unverified member 25 s later gets no reply', async () => {
    const m = msg(HOME, 'home-chat', U2, 'flex');
    await run(m);
    assert.equal(m.replies.length, 1);
    // pretend the 20 s cooldown is over, but not the 30-minute hint limit
    const real = Date.now;
    Date.now = () => real() + 25000;
    try {
      const m2 = msg(HOME, 'home-chat', U2, 'flex');
      assert.equal(await run(m2), true);
      assert.equal(m2.replies.length, 0);
    } finally {
      Date.now = real;
    }
  });

  await test('cooldown: a second flex within 20 s is dropped, with at most ONE short notice', async () => {
    const m1 = msg(HOME, 'home-chat', U1, 'flex');
    await run(m1);
    assert.equal(m1.replies.length, 1);
    const m2 = msg(HOME, 'home-chat', U1, 'flex crown');
    assert.equal(await run(m2), true);
    assert.match(m2.replies[0].content, /You can flex again in \d+s/);
    const m3 = msg(HOME, 'home-chat', U1, 'flex');
    assert.equal(await run(m3), true);
    assert.equal(m3.replies.length, 0);
  });

  await test('channel limit: at most 6 flexes per channel per minute, the rest is dropped silently', async () => {
    let posted = 0;
    for (let i = 0; i < 9; i++) {
      const uid = `6000000000000000${String(i).padStart(2, '0')}`;
      tables.holder_wallet_links.push({ id: 100 + i, discord_id: uid, wallet: W1 });
      const m = msg(HOME, 'home-chat', uid, 'flex');
      await run(m);
      posted += m.replies.length;
    }
    tables.holder_wallet_links.splice(-9);
    assert.equal(posted, 6);
  });

  await test('two bot copies: the second copy never answers the same message', async () => {
    const m = msg(HOME, 'home-chat', U1, 'flex');
    await run(m);
    flex._test.reset(); // even with no cooldown left, the claim stops the second answer
    assert.equal(await run(m), true);
    assert.equal(m.replies.length, 1);
    assert.ok(claimKeys.has(`flex:${m.id}`));
  });

  await test('AI fallback: called once for an unclear message, acted on for a sure "flex"', async () => {
    const m = msg(HOME, 'home-chat', U1, 'bro flex your crown pls');
    assert.equal(await run(m), true);
    assert.equal(ai.calls.length, 1);
    assert.equal(ai.calls[0].opts.json, true);
    assert.ok(ai.calls[0].opts.maxTokens <= 80);
    assert.match(embedOf(m).description, /Crown/);
  });

  await test('AI fallback: not_flex, low confidence, bad JSON or an AI error = silence (normal chat continues)', async () => {
    for (const [mode, answer] of [['ok', '{"intent":"not_flex","trait":null,"number":null,"confidence":0.97}'], ['ok', '{"intent":"flex","trait":"crown","number":null,"confidence":0.5}'], ['ok', 'not json'], ['error', '']]) {
      flex._test.reset();
      ai.mode = mode;
      ai.answer = answer;
      const m = msg(HOME, 'home-chat', U1, 'can u flex my skeleton one');
      assert.equal(await run(m), false, `${mode} ${answer}`);
      assert.equal(m.replies.length, 0);
    }
    assert.equal(ai.calls.length, 4);
  });

  await test('the AI is NOT called for clean commands, statements, unverified members or members in a cooldown', async () => {
    for (const t of ['flex', 'flex nft', 'flex my nft', 'flex crown', 'flex my crown', 'flex a skeleton', 'flex my golden crown nft', `<@${BOT}> flex crown`, 'flex #123', 'flex help']) {
      flex._test.reset();
      await run(msg(HOME, 'home-chat', U1, t));
    }
    for (const t of ['I will flex later', "don't flex", 'flexing is fun']) assert.equal(await run(msg(HOME, 'home-chat', U1, t)), false);
    flex._test.reset();
    assert.equal(await run(msg(HOME, 'home-chat', U2, 'bro flex your crown pls')), false); // no linked wallet
    flex._test.reset();
    await run(msg(HOME, 'home-chat', U1, 'flex'));
    assert.equal(await run(msg(HOME, 'home-chat', U1, 'bro flex your crown pls')), false); // in the cooldown
    assert.equal(ai.calls.length, 0);
  });

  await test('the AI hourly cap holds across members', async () => {
    let n = 0;
    for (let i = 0; i < flex.LIMITS.aiPerHour + 5; i++) {
      flex._test.deps.ai = () => ({ chat: async () => (n++, '{"intent":"not_flex","trait":null,"number":null,"confidence":0.99}') });
      const uid = `7000000000000000${String(i).padStart(2, '0')}`;
      tables.holder_wallet_links.push({ id: 200 + i, discord_id: uid, wallet: W1 });
      await silence(() => flex.handle(msg(HOME, 'home-chat', uid, 'bro flex your crown pls')));
    }
    tables.holder_wallet_links.splice(-(flex.LIMITS.aiPerHour + 5));
    flex._test.deps.ai = () => ({ chat: async (system, user, opts) => (ai.calls.push({ system, user, opts }), ai.answer) });
    assert.equal(n, flex.LIMITS.aiPerHour);
  });

  await test('repeated flexes reuse the holder cache: no extra Helius call within 5 minutes', async () => {
    const before = dasCalls;
    await run(msg(HOME, 'home-chat', U1, 'flex'));
    assert.equal(dasCalls - before, 2); // two linked wallets = two reads
    const real = Date.now;
    let posted = 0;
    try {
      for (let i = 1; i <= 5; i++) {
        Date.now = () => real() + i * 21000; // each one after the 20 s cooldown, all within 5 minutes
        const m = msg(HOME, 'home-chat', U1, 'flex crown');
        await run(m);
        posted += m.replies.filter((r) => r.embeds).length;
      }
    } finally {
      Date.now = real;
    }
    assert.equal(posted, 5);
    assert.equal(dasCalls - before, 2); // the 5 extra flexes cost no Helius call
  });

  await test('no image: posted without it; an image Discord refuses: posted again without it', async () => {
    const m = msg(HOME, 'home-chat', U1, 'flex #123', { failImage: true });
    await run(m);
    assert.equal(m.replies.length, 1);
    assert.equal(embedOf(m).image, undefined);
    assert.equal(embedOf(m).title, 'Havocz #123');
  });

  await test('names and traits cannot ping or format: @everyone is broken, markdown escaped', () => {
    const e = flex.flexEmbed({ name: '@everyone #1', image: '', attrs: [{ trait: 'Hat', value: '@here *bold*' }] }, { by: '<@123> boss' }).data;
    assert.ok(!/@(everyone|here)/.test(e.description) && !e.description.includes('<@123>'));
    assert.ok(e.description.includes('@​here'));
    assert.ok(e.description.includes('\\*bold\\*'));
  });

  // ---------------------------------------------------------------- gating
  await test('feature off: other channel, no Flex channel, no holder rule, free plan = silent, no Helius, no AI', async () => {
    const before = dasCalls;
    assert.equal(await run(msg(HOME, 'home-general', U1, 'flex')), false); // not the Flex channel
    assert.equal(await run(msg(FREE, 'f-flex', U1, 'flex')), false); // free plan (premium feature)
    assert.equal(await run(msg(NOCOL, 'n-flex', U1, 'flex')), false); // no holder rule / collection
    const saved = rows.get(A).settings.channels.flex;
    rows.get(A).settings.channels.flex = '';
    assert.equal(flex.channelOf(A), ''); // customer servers: no fallback channel
    assert.equal(await run(msg(A, 'a-flex', U1, 'flex')), false);
    rows.get(A).settings.channels.flex = saved;
    assert.equal(dasCalls, before);
    assert.equal(ai.calls.length, 0);
    assert.match(await flex.setupLine(FREE), /premium/);
    assert.match(await flex.setupLine(NOCOL), /no holder rule/);
  });

  await test('premium server: its own rule collection works in its own Flex channel', async () => {
    const m = msg(A, 'a-flex', U1, 'flex');
    assert.equal(await run(m), true);
    assert.ok(embedOf(m).title.startsWith('Havocz #'));
    assert.match(await flex.setupLine(A), /Flex: <#a-flex> · 🟢 on/);
  });

  await test('channel: the /setup choice first; HΛVØCZ falls back to its chat (Ask, then Welcome) channel', () => {
    assert.equal(flex.channelOf(HOME), 'home-chat');
    rows.get(HOME).settings.channels.flex = 'home-flex';
    assert.equal(flex.channelOf(HOME), 'home-flex');
    rows.get(HOME).settings.channels.flex = '';
    assert.equal(flex.channelOf(HOME), 'home-chat');
    assert.equal(flex.channelOf(A), 'a-flex');
  });

  await test('errors: a Helius failure = one friendly line for the member + one line in the logs channel', async () => {
    const real = global.fetch;
    global.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
    const logsBefore = channels['a-logs'].sent.length;
    try {
      const m = msg(A, 'a-flex', U1, 'flex');
      assert.equal(await run(m), true);
      assert.match(m.replies[0].content, /can't read your wallet right now/);
      assert.equal(channels['a-logs'].sent.length, logsBefore + 1);
      assert.match(channels['a-logs'].sent.at(-1).content, /^⚠️ Flex: wallet check failed/);
      assert.ok(!channels['a-logs'].sent.at(-1).content.includes('test-helius-key'));
    } finally {
      global.fetch = real;
    }
  });

  // ---------------------------------------------------------------- the message handler
  await test('messageCreate: a flex gets ONLY the flex reply (no Q&A); normal chat and statements still go to Q&A', async () => {
    respondCalls.length = 0;
    const m = msg(HOME, 'home-chat', U1, 'flex crown');
    await silence(() => onMessage(m));
    assert.equal(m.replies.length, 1);
    assert.ok(m.replies[0].embeds);
    assert.equal(respondCalls.length, 0);
    for (const t of ['what is the roadmap?', 'I will flex later', 'flexing is fun']) {
      const n = msg(HOME, 'home-chat', U1, t);
      await silence(() => onMessage(n));
      assert.equal(n.replies.length, 0, t);
    }
    assert.equal(respondCalls.length, 3);
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
