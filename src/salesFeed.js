// Sales Feed (build salesfeed-v1): every sale of the HΛVØCZ collection on a Solana marketplace is posted live in
// the HOME server's "Sales feed channel" (chosen in /setup, home only). Customer servers never see or run this.
// Built exactly like the mint feed (src/mintFeed.js) and it reuses its pieces: the Helius client, the poller loop,
// bursts of 5 per message, the claims against double posts, the saved position, the logs channel, the dry run.
//
//   where sales come from   HΛVØCZ is an MPL Core collection. Every transfer of a Core NFT of a collection has to
//                           pass the collection account, so every sale is a transaction of the collection address.
//                           Vexo reads those (the same address the mint feed knows: DEFAULT_COLLECTION or
//                           MINT_COLLECTION_ADDRESS) and keeps the ones where a marketplace moved the NFT for SOL.
//   marketplace             the program that moved the NFT (checked on mainnet, December 2026):
//                             Magic Eden  M2mx… (listings + bids, CoreExecuteSaleV2), M3mx…, mmm3… (pools)
//                             Tensor      TCMP… (BuyCore / TakeBidCore), TSWAP…, TAMM…
//                           Orbis: buying a Magic Eden / Tensor listing on Orbis settles through those programs, so it
//                           shows as Magic Eden / Tensor. Orbis' own listings use a program Orbis does not publish:
//                           such a sale is still posted, as "Other marketplace" with the program's short address.
//                           Add confirmed program addresses to MARKETS below.
//   price                   Magic Eden: the sale price it writes in its log (what Magic Eden shows). Tensor-style
//                           programs: the amount in their sale event. Otherwise: from the SOL that moved (marked ≈).
//   buyer / seller          the Discord display name (plain text, never a ping) when the wallet was submitted to
//                           Vexo in this server (wallet_submissions); else the shortened wallet.
//   restart safe            the last handled transaction is saved in sales_feed_state (migration_salesfeed.sql).
//                           First run = starts from NOW, no history. Two copies: claims `salesfeed:<tx>:<nft>`.
//
// .env: nothing new. HELIUS_API_KEY (the same key as the mint feed); MINT_COLLECTION_ADDRESS=off switches both off.
const { escapeMarkdown, PermissionFlagsBits } = require('discord.js');
const config = require('./config');
const guilds = require('./guilds');
const claims = require('./claims');
const { getTextChannel } = require('./utils');
const mintFeed = require('./mintFeed');

const S = mintFeed.shared;
const CORE = 'CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d';
const TRANSFER_V1 = 14; // MPL Core instruction number of TransferV1 (accounts: asset, collection, payer, authority, new owner, ...)
const MARKETS = {
  M2mx93ekt1fmXSVkTrUL9xVFHkmME8HTUi5Cyc5aF7K: 'Magic Eden',
  M3mxk5W2tt27WGT7THox7PmgRDp4m6NEhL5xvxrBfS1: 'Magic Eden',
  mmm3XBJg5gk8XJxEKBvdgptZz6SgK4tXvn36sodowMc: 'Magic Eden',
  TCMPhJdwDryooaGtiocG1u3xcYbRpiJzb283XfCZsDp: 'Tensor',
  TSWAPaqyCSx2KABk68Shruf4rp7CxcNi8hAsbdwmHbN: 'Tensor',
  TAMM6ub33ij1mbetoMyVBLeKY5iP41i4UPUJQGkhfsg: 'Tensor',
  // Orbis: add its program address(es) here as 'Orbis' once a real Orbis sale shows which one it is
};
const ITEM_URL = {
  'Magic Eden': (asset) => `https://magiceden.io/item-details/${asset}`,
  Tensor: (asset) => `https://www.tensor.trade/item/${asset}`,
};
const MIN_SALE_LAMPORTS = 1000000; // 0.001 SOL: less than that moving is not a sale (a transfer, listing, delisting)
const FALLBACK_MIN_LAMPORTS = 10000000; // 0.01 SOL: an unknown program must move at least this much to count as a sale
const SMALL_ACCOUNT = 10000000; // 0.01 SOL: a closed account this small was rent (a listing), not part of the price
// A real Core collection with regular Magic Eden / Tensor-style sales (mainnet, December 2026). Only used by the
// dry run while HΛVØCZ has no sale yet, and its posts say so.
const DEMO_COLLECTION = 'G5c6svnCr76wYoyxPMgdAkHzur89HLEk1VnXNVF52qhk';

// timings (tests set them to 0)
const T = { sendGapMs: 4000, imageWaitMs: 20000, batchGapMs: 500 };

const cfg = () => mintFeed.cfg(); // the same key, collection and check interval as the mint feed
const offReason = (c = cfg()) => mintFeed.offReason(c);

// ---------------------------------------------------------------- reading one transaction
const keysOf = (tx) => (tx.transaction?.message?.accountKeys || []).map((k) => (typeof k === 'string' ? { pubkey: k } : k));
// program frames from the logs: [{ program, ins: [instruction names], logs: [lines] }] in order
function framesOf(logs) {
  const frames = [];
  const stack = [];
  for (const line of logs || []) {
    let m = /^Program (\w+) invoke \[\d+\]/.exec(line);
    if (m) {
      const f = { program: m[1], ins: [], logs: [] };
      frames.push(f);
      stack.push(f);
      continue;
    }
    if (/^Program \w+ (success|failed)/.test(line)) {
      stack.pop();
      continue;
    }
    const top = stack[stack.length - 1];
    if (!top) continue;
    m = /^Program log: Instruction: (\w+)/.exec(line);
    if (m) top.ins.push(m[1]);
    else if (line.startsWith('Program log: ')) top.logs.push(line.slice(13));
  }
  return frames;
}
// Magic Eden: the JSON it logs when a sale is executed ({"price":..,"royalty":..,"taker_fee":..}). Listing (CoreSell)
// and bid (BuyV2) logs have a price too but no fees: they are not sales.
function meSalePrices(frames) {
  const out = [];
  for (const f of frames) {
    if (MARKETS[f.program] !== 'Magic Eden') continue;
    for (const l of f.logs) {
      if (!l.startsWith('{')) continue;
      try {
        const j = JSON.parse(l);
        if (Number(j.price) > 0 && ('royalty' in j || 'taker_fee' in j || 'maker_fee' in j)) out.push(Number(j.price));
      } catch {}
    }
  }
  return out;
}
// Tensor-style sale event (TcompNoop self-call carrying TcompEvent::Taker) -> { amount, currency, assetId } or null
const TCOMP_NOOP = S.disc('global:tcomp_noop');
function decodeTakeEvent(bytes) {
  const buf = Buffer.from(bytes);
  if (buf.length < 60 || !buf.subarray(0, 8).equals(TCOMP_NOOP) || buf[8] !== 1) return null; // 1 = Taker (a sale)
  try {
    const r = new S.Reader(buf, 9);
    const taker = r.pk();
    if (r.u8()) r.pk(); // bid id
    r.u8(); // target
    r.u8(); // field
    if (r.u8()) r.pk(); // field id
    const amount = r.u64();
    r.u32(); // quantity
    r.skip(32); // tcomp fee, taker broker fee, maker broker fee, creator fee
    const currency = r.u8() ? r.pk() : null; // null = SOL
    let assetId = null;
    try {
      if (r.u8()) assetId = r.pk();
    } catch {}
    return { taker, amount, currency, assetId };
  } catch {
    return null;
  }
}
// the SOL that moved, when the marketplace says nothing: what the buyer paid (without the network fee), else what
// everybody else received (a bid: the money was already in the bid account)
function paidFromBalances(tx, keys, buyer) {
  const pre = tx.meta.preBalances || [];
  const post = tx.meta.postBalances || [];
  const feePayer = keys[0]?.pubkey;
  const fee = Number(tx.meta.fee) || 0;
  let received = 0;
  let refunds = 0;
  let buyerDelta = 0;
  keys.forEach((k, i) => {
    const d = (post[i] ?? 0) - (pre[i] ?? 0);
    if (k.pubkey === buyer) buyerDelta = d;
    else if (d > 0) received += d;
    if ((post[i] ?? 0) === 0 && (pre[i] ?? 0) > 0 && pre[i] <= SMALL_ACCOUNT && k.pubkey !== buyer) refunds += pre[i]; // a closed listing account
  });
  const buyerPaid = -buyerDelta - (feePayer === buyer ? fee : 0);
  // the seller signed (a bid was accepted): what the seller received is net of the network fee it paid
  const others = received - refunds + (feePayer && feePayer !== buyer ? fee : 0);
  if (buyerPaid >= MIN_SALE_LAMPORTS) return others >= MIN_SALE_LAMPORTS ? Math.min(buyerPaid, others) : buyerPaid;
  return Math.max(0, others);
}
// the biggest receiver of SOL other than the buyer = the seller (royalties and fees are smaller parts of the price)
function sellerOf(tx, keys, buyer) {
  const pre = tx.meta.preBalances || [];
  const post = tx.meta.postBalances || [];
  let best = null;
  let bestGain = 0;
  keys.forEach((k, i) => {
    const d = (post[i] ?? 0) - (pre[i] ?? 0);
    if (k.pubkey !== buyer && !MARKETS[k.pubkey] && d > bestGain) {
      best = k.pubkey;
      bestGain = d;
    }
  });
  return best;
}

// one transaction (jsonParsed) -> the sales of OUR collection in it, in order
function parseSaleTx(tx, signature, { collection } = {}) {
  if (!tx || !tx.meta || tx.meta.err || !collection) return [];
  const keys = keysOf(tx);
  const outer = tx.transaction?.message?.instructions || [];
  // 1. every Core TransferV1 of an NFT of our collection, with the program that called it
  const transfers = [];
  const isOurTransfer = (ix) => {
    if (ix.programId !== CORE || typeof ix.data !== 'string' || (ix.accounts || []).length < 5 || ix.accounts[1] !== collection) return false;
    try {
      return S.b58decode(ix.data)[0] === TRANSFER_V1;
    } catch {
      return false;
    }
  };
  for (const g of tx.meta.innerInstructions || []) {
    const list = g.instructions || [];
    list.forEach((ix, n) => {
      if (!isOurTransfer(ix)) return;
      let caller = outer[g.index]?.programId || null;
      if (ix.stackHeight > 2) {
        for (let j = n - 1; j >= 0; j--) {
          if (list[j].stackHeight === ix.stackHeight - 1) {
            caller = list[j].programId;
            break;
          }
        }
      }
      transfers.push({ asset: ix.accounts[0], buyer: ix.accounts[4], caller });
    });
  }
  // a transfer called directly by a wallet (no marketplace program) is a gift / move, not a sale
  if (!transfers.length) return [];

  const frames = framesOf(tx.meta.logMessages);
  const invoked = [...new Set(frames.map((f) => f.program))];
  const mePrices = meSalePrices(frames);
  const takes = [];
  for (const g of tx.meta.innerInstructions || []) {
    for (const ix of g.instructions || []) {
      if (ix.programId === CORE || typeof ix.data !== 'string' || !frames.some((f) => f.program === ix.programId && f.ins.includes('TcompNoop'))) continue;
      try {
        const ev = decodeTakeEvent(S.b58decode(ix.data));
        if (ev) takes.push(ev);
      } catch {}
    }
  }
  const n = transfers.length;
  const out = [];
  transfers.forEach((t, i) => {
    if (t.buyer === CORE) return; // no new owner given
    const program = MARKETS[t.caller] ? t.caller : invoked.find((p) => MARKETS[p]) || t.caller;
    const marketplace = MARKETS[program] || 'Other marketplace';
    let price = null;
    let approx = false;
    let nonSol = false;
    const take = takes.find((e) => e.assetId === t.asset) || (takes.length === n ? takes[i] : null);
    // Magic Eden and Tensor-style programs say themselves when something was SOLD: without that record it was a
    // listing, delisting or bid change (seen on mainnet: a listing refunds a little rent, which is not a sale)
    const selfReporting = marketplace === 'Magic Eden' || frames.some((f) => f.program === t.caller && f.ins.includes('TcompNoop'));
    if (marketplace === 'Magic Eden') {
      if (mePrices.length === n) price = mePrices[i];
      else if (mePrices.length) {
        price = Math.round(mePrices.reduce((a, b) => a + b, 0) / n);
        approx = true;
      }
    } else if (take) {
      if (take.currency) nonSol = true;
      else price = take.amount;
    }
    if (price == null && !nonSol) {
      if (selfReporting) return;
      const total = paidFromBalances(tx, keys, t.buyer);
      if (total < FALLBACK_MIN_LAMPORTS) return;
      price = Math.round(total / n);
      approx = true;
    }
    const seller = n === 1 ? sellerOf(tx, keys, t.buyer) : null;
    // a real sale: money moved to somebody other than the buyer (listing, delisting and plain moves do not)
    if (!nonSol && !(price >= MIN_SALE_LAMPORTS)) return;
    if (n === 1 && (!seller || seller === t.buyer)) return;
    out.push({
      key: `${signature}:${t.asset}`,
      signature,
      blockTime: tx.blockTime || null,
      assetId: t.asset,
      buyer: t.buyer,
      seller,
      priceLamports: nonSol ? null : price,
      approx,
      nonSol,
      marketplace,
      program,
      sweep: n > 1 ? n : 0,
      name: '',
      image: '',
      url: '',
    });
  });
  return out;
}

// ---------------------------------------------------------------- messages
// wallets submitted to Vexo in this server -> { wallet: display name } (plain text, never a ping)
async function namesOf(client, guildId, wallets) {
  const ids = await S.membersOf(guildId, wallets);
  const out = {};
  const guild = client?.guilds?.cache?.get(guildId);
  for (const [wallet, userId] of Object.entries(ids)) {
    let name = '';
    try {
      const m = guild?.members?.cache?.get(userId) || (guild?.members?.fetch ? await guild.members.fetch(userId).catch(() => null) : null);
      name = m?.displayName || '';
      if (!name && client?.users?.fetch) {
        const u = await client.users.fetch(userId).catch(() => null);
        name = u?.globalName || u?.username || '';
      }
    } catch {}
    if (name) out[wallet] = escapeMarkdown(name.replace(/@/g, '@​')).slice(0, 64);
  }
  return out;
}
const who = (wallet, names = {}) => {
  if (!wallet) return 'several (sweep)';
  if (names[wallet]) return names[wallet];
  return `[${S.short(wallet)}](${S.EXPLORER}/account/${wallet})`;
};
const priceText = (it) => (it.nonSol ? 'paid in a token (not SOL)' : `${it.approx ? '≈ ' : ''}${S.sol(it.priceLamports)}${it.sweep ? ` (sweep of ${it.sweep}, average)` : ''}`);
function marketText(it) {
  if (ITEM_URL[it.marketplace] && it.assetId && !it.mock) return `[${it.marketplace}](${ITEM_URL[it.marketplace](it.assetId)})`;
  if (MARKETS[it.program] || !it.program) return it.marketplace;
  return `${it.marketplace} (${S.short(it.program)})`;
}
// one sale -> its embed data (plain object, testable; the same shape the mint feed uses)
function saleEmbedData(item, { names = {}, test = false, demo = false } = {}) {
  const name = item.name || `${demo ? 'Demo' : config.homeGuildName} NFT`;
  const fields = [
    { name: 'Price', value: priceText(item), inline: true },
    { name: 'Marketplace', value: marketText(item), inline: true },
    { name: 'Buyer', value: who(item.buyer, names), inline: true },
    { name: 'Seller', value: who(item.seller, names), inline: true },
  ];
  if (item.signature && !item.mock) fields.push({ name: 'Transaction', value: `[View on Solscan](${S.EXPLORER}/tx/${item.signature})`, inline: true });
  return {
    title: `${test ? '🧪 TEST · ' : ''}${name} sold!`.slice(0, 256),
    url: item.assetId && !item.mock ? `${S.EXPLORER}/token/${item.assetId}` : null,
    description: null,
    fields,
    image: item.image || null,
    footer: test ? `TEST · dry run, not a new sale${demo ? ' · demo: a sale of ANOTHER collection' : ''}` : `${config.homeGuildName} sales feed`,
    timestamp: item.blockTime ? new Date(item.blockTime * 1000) : null,
  };
}

// ---------------------------------------------------------------- logs channel + saved state (the mint feed's pieces)
const problems = S.problemLog('salesFeed', '💸 Sales feed problem');
const logProblem = problems.log;
const store = S.stateStore('sales_feed_state', 'salesFeed', 'migration_salesfeed.sql', (st) => ({ guild_id: st.guild_id, watch_address: st.watch_address, last_signature: st.last_signature }));

// ---------------------------------------------------------------- the poller
const mem = { loaded: false, state: null, scanCursor: null };
let outbox = []; // found sales, not posted yet (oldest first)
let txOrder = []; // [{ signature, left }]: the saved position moves only past fully posted transactions
const postedKeys = new Set();
let timer = null;
let busy = false;
let failures = 0;
let postedCount = 0; // posted since the bot started (for /status)
let stopped = false;

async function getState(guildId, c) {
  if (!mem.loaded) {
    mem.state = await store.load(guildId);
    mem.loaded = true;
    mem.scanCursor = null;
  }
  if (mem.state && mem.state.watch_address === c.collection) return { st: mem.state, fresh: false };
  // first run (or a new collection): start from NOW, never post old sales
  const [latest] = (await S.rpc('getSignaturesForAddress', [c.collection, { limit: 1, commitment: 'confirmed' }])) || [];
  const st = { guild_id: guildId, watch_address: c.collection, last_signature: latest?.signature || null };
  mem.state = st;
  mem.scanCursor = null;
  outbox = [];
  txOrder = [];
  await store.save(st);
  console.log(`[salesFeed] started from now (watching collection ${S.short(c.collection)})`);
  return { st, fresh: true };
}
function advance(st) {
  while (txOrder.length && txOrder[0].left <= 0) st.last_signature = txOrder.shift().signature;
}

// post the outbox in groups of 5; false = a send failed (kept for the next check)
async function flush(client, guildId, channelId, st) {
  const channel = await getTextChannel(client, channelId);
  if (!channel) {
    await logProblem(client, 'channel', `I cannot find the sales feed channel <#${channelId}>. Pick it again in /setup. ${outbox.length} sale(s) are waiting.`);
    return false;
  }
  const me = channel.guild?.members?.me;
  const perms = me && channel.permissionsFor ? channel.permissionsFor(me) : null;
  if (perms && !perms.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) {
    await logProblem(client, 'perms', `I cannot post in <#${channelId}>: give my role View Channel, Send Messages and Embed Links there. ${outbox.length} sale(s) are waiting.`);
    return false;
  }
  let first = true;
  while (outbox.length) {
    if (!first) await S.sleep(T.sendGapMs);
    first = false;
    const batch = outbox.slice(0, S.PER_MESSAGE);
    const mine = [];
    for (const it of batch) {
      if (postedKeys.has(it.key)) continue;
      if (await claims.claim(`salesfeed:${it.key}`, { kind: 'sales-feed', guildId, leaseSec: S.CLAIM_LEASE_SEC })) mine.push(it);
    }
    if (mine.length) {
      const names = await namesOf(client, guildId, mine.flatMap((it) => [it.buyer, it.seller]));
      try {
        await channel.send({
          content: mine.length > 1 ? `💸 **${mine.length} new sales!**` : undefined,
          embeds: mine.map((it) => S.toEmbed(saleEmbedData(it, { names }))),
          allowedMentions: { parse: [] },
        });
      } catch (err) {
        for (const it of mine) await claims.release(`salesfeed:${it.key}`); // given back: tried again later
        await logProblem(client, 'send', `I could not post sales in <#${channelId}> (${err.message}). ${outbox.length} sale(s) are waiting.`);
        return false;
      }
      for (const it of mine) postedKeys.add(it.key);
      postedCount += mine.length;
    }
    outbox = outbox.slice(batch.length);
    for (const it of batch) {
      const t = txOrder.find((x) => x.signature === it.signature);
      if (t) t.left--;
    }
    advance(st);
    await store.save(st);
  }
  if (postedKeys.size > 20000) postedKeys.clear();
  return true;
}

// one check. Returns what happened (used by the tests and /status).
async function tick(client) {
  if (busy) return { skipped: 'busy' };
  busy = true;
  const c = cfg();
  try {
    const off = offReason(c);
    if (off) return { off };
    const guildId = guilds.homeId(); // HOME server only
    const channelId = guilds.getFeatureChannel(guildId, 'salesFeed');
    if (!channelId) return { off: 'no channel' }; // not picked in /setup: silent, no RPC call
    const { st, fresh } = await getState(guildId, c);
    if (fresh) {
      failures = 0;
      return { initialized: true };
    }
    if (outbox.length && !(await flush(client, guildId, channelId, st))) return { waiting: outbox.length };

    const sigs = await S.newSignatures(c.collection, mem.scanCursor || st.last_signature);
    const take = sigs.slice(0, S.MAX_TX_PER_TICK);
    const found = [];
    const order = [];
    for (const s of take) {
      let items = [];
      if (!s.err) {
        const tx = await S.getTxAnyVersion(s.signature);
        if (!tx) throw new Error(`transaction ${S.short(s.signature)} is not readable yet`); // tried again on the next check
        items = parseSaleTx(tx, s.signature, { collection: c.collection });
      }
      order.push({ signature: s.signature, items });
      found.push(...items);
    }
    let posted = 0;
    if (take.length) {
      const ready = await S.enrich(found, c, T.imageWaitMs);
      const keep = new Set(ready.map((it) => it.key));
      for (const o of order) txOrder.push({ signature: o.signature, left: o.items.filter((it) => keep.has(it.key)).length });
      outbox.push(...ready);
      mem.scanCursor = take[take.length - 1].signature;
      posted = ready.length;
      if (!outbox.length) {
        advance(st);
        await store.save(st);
      }
      if (outbox.length && !(await flush(client, guildId, channelId, st))) return { found: posted, waiting: outbox.length };
    }
    failures = 0;
    problems.last = '';
    return { found: posted, more: sigs.length > take.length };
  } catch (err) {
    failures++;
    await logProblem(client, 'rpc', `Sales feed check failed: ${S.clean(err.message)}. Retrying in ${Math.round(nextDelay(c) / 1000)} s.`);
    return { error: S.clean(err.message) };
  } finally {
    busy = false;
  }
}
const nextDelay = (c = cfg()) => (failures ? Math.min(S.MAX_BACKOFF_MS, c.pollMs * 2 ** Math.min(failures, 6)) : c.pollMs);

function schedule(client, ms) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(async () => {
    timer = null;
    let res;
    try {
      res = await tick(client);
    } catch (err) {
      console.error('[salesFeed] tick:', err.message);
    }
    if (stopped) return;
    schedule(client, res?.more ? 1000 : nextDelay());
  }, ms);
  timer.unref?.();
}
// start at bot start (active copy only). -> true = running
function startTimer(client) {
  stopped = false;
  const c = cfg();
  const off = offReason(c);
  if (off.startsWith('silent:')) return false;
  if (off) {
    logProblem(client, 'config', `Sales feed is OFF: ${off}.`).catch(() => {});
    return false;
  }
  console.log(`[salesFeed] running: checks every ${c.pollMs / 1000} s (collection ${S.short(c.collection)}), home server only`);
  schedule(client, 5000); // a little after the mint feed (3 s): never both at the same moment
  return true;
}
function stopTimer() {
  stopped = true;
  if (timer) clearTimeout(timer);
  timer = null;
}

// /setup + /status line (home only)
function statusText() {
  const c = cfg();
  const off = offReason(c);
  if (off) return `off (${off.replace(/^silent:/, '')})`;
  if (!guilds.getFeatureChannel(guilds.homeId(), 'salesFeed')) return 'off (pick the sales feed channel in /setup)';
  return `${timer ? 'on' : 'on (starts with the bot)'}${postedCount ? ` · ${S.fmt(postedCount)} sale(s) posted since the start` : ''}${problems.last ? ` · last problem: ${problems.last.slice(0, 120)}` : ''}${store.missing ? ' · run migration_salesfeed.sql' : ''}`;
}

// ---------------------------------------------------------------- dry run (TEST): /setup > "Sales feed test"
// Posts the last few REAL sales of the HΛVØCZ collection to the chosen channel, marked TEST. While HΛVØCZ has no
// sale yet: real sales of a demo Core collection, clearly marked as another collection. Nothing found = one sample.
// No claims, nothing saved. -> a short note for the /setup message.
async function findSales(collection, { want, maxTx }) {
  const items = [];
  let before;
  let read = 0;
  let failed = 0; // transactions the RPC did not give (busy / rate limit): said in the note, never counted as "no sale"
  while (read < maxTx && items.length < want) {
    const sigs = (await S.rpc('getSignaturesForAddress', [collection, { limit: 100, commitment: 'confirmed', ...(before ? { before } : {}) }])) || [];
    if (!sigs.length) break;
    before = sigs[sigs.length - 1].signature;
    const ok = sigs.filter((s) => !s.err);
    for (let i = 0; i < ok.length && read < maxTx && items.length < want; i += 4) {
      if (read) await S.sleep(T.batchGapMs); // 4 reads per 0.5 s: under the Helius free plan's 10 requests a second
      const part = ok.slice(i, i + 4);
      read += part.length;
      const txs = await Promise.all(part.map((s) => S.getTxAnyVersion(s.signature).catch(() => null)));
      txs.forEach((tx, j) => {
        if (!tx) failed++;
        items.push(...parseSaleTx(tx, part[j].signature, { collection }).reverse());
      });
    }
    if (sigs.length < 100) break;
  }
  return { items: items.slice(0, want).reverse(), read, failed }; // oldest first
}
const unread = (r) => (r.failed ? ` (${r.failed} of them could not be read: the RPC was busy, try again later)` : '');
async function dryRun(client, channel, { count = 3 } = {}) {
  if (!channel) return '⚠️ Sales feed test: I cannot find that channel.';
  const c = cfg();
  const notes = [];
  let items = [];
  let demo = false;
  if (!c.rpcUrl) notes.push('HELIUS_API_KEY is missing: posted a sample instead of real sales.');
  else if (!c.collection) notes.push('The feeds are switched off (MINT_COLLECTION_ADDRESS=off): posted a sample instead of real sales.');
  else {
    try {
      const own = await findSales(c.collection, { want: count, maxTx: 100 });
      items = own.items;
      if (items.length) notes.push(`Found ${items.length} recent real sale(s) of the ${config.homeGuildName} collection.`);
      else {
        notes.push(`No ${config.homeGuildName} sale in the last ${own.read} transaction(s) of the collection yet${unread(own)}.`);
        const d = await findSales(DEMO_COLLECTION, { want: count, maxTx: 400 });
        items = d.items;
        demo = items.length > 0;
        notes.push(demo ? `To show the real message, I posted ${items.length} real sale(s) of ANOTHER Core collection (demo, marked TEST).` : `No demo sale found either in ${d.read} transaction(s)${unread(d)}: posted a sample.`);
      }
      items = await S.enrich(items, { ...c, collection: demo ? DEMO_COLLECTION : c.collection }, Math.min(T.imageWaitMs, 10000));
    } catch (err) {
      notes.push(`⚠️ RPC problem: ${S.clean(err.message)}. Posted a sample.`);
      items = [];
      demo = false;
    }
  }
  if (!items.length) items = [{ key: 'sample', mock: true, name: `${config.homeGuildName} #0001 (sample)`, buyer: '11111111111111111111111111111111', seller: 'So11111111111111111111111111111111111111112', priceLamports: 1500000000, marketplace: 'Magic Eden', program: 'M2mx93ekt1fmXSVkTrUL9xVFHkmME8HTUi5Cyc5aF7K', image: '', signature: '', assetId: null }];
  try {
    const names = items[0].mock ? {} : await namesOf(client, guilds.homeId(), items.flatMap((it) => [it.buyer, it.seller]));
    for (let i = 0; i < items.length; i += S.PER_MESSAGE) {
      if (i) await S.sleep(T.sendGapMs);
      await channel.send({
        content: `🧪 **TEST** (sales feed dry run): these are not new sales${demo ? ` and they are NOT ${config.homeGuildName} NFTs (demo collection)` : ''}.`,
        embeds: items.slice(i, i + S.PER_MESSAGE).map((it) => S.toEmbed(saleEmbedData(it, { names, test: true, demo }))),
        allowedMentions: { parse: [] },
      });
    }
  } catch (err) {
    return `⚠️ Sales feed test: I could not post in <#${channel.id}> (${err.message}).`;
  }
  return `✅ Sales feed test posted in <#${channel.id}>.\n${notes.join('\n')}`.slice(0, 900);
}

module.exports = {
  startTimer,
  stopTimer,
  tick,
  dryRun,
  statusText,
  MARKETS,
  DEMO_COLLECTION,
  // pure helpers (tests)
  parseSaleTx,
  decodeTakeEvent,
  saleEmbedData,
  _test: {
    T,
    mem,
    reset() {
      stopTimer();
      mem.loaded = false;
      mem.state = null;
      mem.scanCursor = null;
      outbox = [];
      txOrder = [];
      postedKeys.clear();
      busy = false;
      failures = 0;
      postedCount = 0;
      store.missing = false;
      problems.reset();
    },
    get outbox() {
      return outbox;
    },
  },
};
