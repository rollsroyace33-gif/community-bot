// Mint Feed (build mintfeed-v1): every mint of the HΛVØCZ collection on LaunchMyNFT (Solana) is posted live in
// the HOME server's "Mint feed channel" (chosen in /setup, home only). Customer servers never see or run this.
//
//   where mints come from   LaunchMyNFT's own on-chain mint program (not a plain Metaplex Candy Machine):
//                             F9Sixdqd...  "mint machine" program (current launches: Core, Token Metadata, compressed)
//                             ArAA6CZC...  older "nft_candy_machine" program (old launches)
//                           Every mint transaction writes to the collection's mint machine account, and the program
//                           writes a "mint event" (asset, buyer, price, metadata url) into the transaction logs.
//                           Vexo reads those transactions from a Solana RPC (Helius: normal RPC + DAS for the
//                           NFT name / image). No LaunchMyNFT API or key is used.
//   minted / supply         read from the mint machine account ("sold" and "supply"). Without a machine address:
//                           the Core collection account ("num minted") + MINT_SUPPLY.
//   restart safe            the last handled transaction + minted count + announced milestones are saved in
//                           mint_feed_state (supabase/migration_mintfeed.sql). First run = starts from NOW, no history.
//   two copies (deploy)     only the active copy runs the timer (src/claims.js), and every post first claims a unique
//                           key (claims.claim): the second copy skips it.
//   bursts                  up to 5 mints per message, one message every few seconds. A mint is never dropped.
//   errors                  one clear line in the logs channel (never the mint channel), retry with backoff, never
//                           crashes the bot. No HELIUS_API_KEY = off, with ONE clear line in the logs channel.
//
// The HΛVØCZ collection + mint machine addresses are built in (DEFAULT_COLLECTION / DEFAULT_MACHINE below).
// .env: HELIUS_API_KEY (the only one needed). Optional overrides: MINT_COLLECTION_ADDRESS (or "off"),
// MINT_MACHINE_ADDRESS, MINT_SUPPLY, MINT_POLL_SECONDS, MINT_FEED_MENTION_MEMBERS, MINT_RPC_URL,
// MINT_TEST_MACHINE_ADDRESS, MINT_TEST_COLLECTION_ADDRESS. Key values are never logged.
const crypto = require('crypto');
const { EmbedBuilder, PermissionFlagsBits } = require('discord.js');
const supabase = require('./db');
const config = require('./config');
const guilds = require('./guilds');
const claims = require('./claims');
const { getTextChannel } = require('./utils');

const BRAND_COLOR = 0xe11d48; // HΛVØCZ crimson
const PROGRAM_MACHINE = 'F9SixdqdmEBP5kprp2gZPZNeMmfHJRCTMFjN22dx3akf'; // LaunchMyNFT mint machine program
const PROGRAM_LEGACY = 'ArAA6CZC123yMJLUe4uisBEgvfuw2WEvex9iFmFCYiXv'; // LaunchMyNFT older candy machine program
const LMNFT_PROGRAMS = [PROGRAM_MACHINE, PROGRAM_LEGACY];
const MILESTONES = [25, 50, 75, 90]; // percent; "soldout" is announced separately
const PER_MESSAGE = 5; // mints grouped into one message
const MAX_TX_PER_TICK = 40; // transactions read per check (the rest follow on the next check)
const MAX_SIG_PAGES = 30; // up to 3,000 new transactions are found after a long downtime
const CLAIM_LEASE_SEC = 24 * 3600; // a claimed mint stays claimed for a day (given back if the post failed)
const LOG_EVERY_MS = 30 * 60 * 1000; // the same problem is written to the logs channel at most every 30 minutes
const MAX_BACKOFF_MS = 5 * 60 * 1000;
const RPC_TIMEOUT_MS = 15000;
const EXPLORER = 'https://solscan.io';

// timings (tests set them to 0)
const T = { sendGapMs: 4000, imageWaitMs: 60000, imageRetryMs: 10000 };

// ---------------------------------------------------------------- settings (.env, read on every check)
// THE HΛVØCZ collection (public addresses, no secret). Checked on mainnet 2026-12-10: the collection is an MPL Core
// collection "Havocz"; its LaunchMyNFT mint machine was created in the same transaction (InitMachineV3) and points
// back to it (type core, supply 1009, art revealed at mint). .env values override them; MINT_COLLECTION_ADDRESS=off
// switches the feed off.
const DEFAULT_COLLECTION = 'Q5gfRMzmhNsgRVf21aGKFyktgwytbgq1ki7HEWkaaxf';
const DEFAULT_MACHINE = '6pTKCb4wDN8wRvF8hijfN1PzRD72KwVnHsUSAu4KxytY';
const ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const envText = (k) => String(process.env[k] || '').trim();
function cfg() {
  const key = envText('HELIUS_API_KEY');
  const rpcUrl = envText('MINT_RPC_URL') || (key ? `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(key)}` : '');
  const raw = envText('MINT_COLLECTION_ADDRESS');
  const collection = /^off$/i.test(raw) ? '' : raw || DEFAULT_COLLECTION;
  // the default machine belongs to the default collection only (another collection needs its own MINT_MACHINE_ADDRESS)
  const machine = envText('MINT_MACHINE_ADDRESS') || (collection === DEFAULT_COLLECTION ? DEFAULT_MACHINE : '');
  const supply = Math.floor(Number(envText('MINT_SUPPLY')) || 0);
  const pollSec = Math.min(300, Math.max(10, Math.floor(Number(envText('MINT_POLL_SECONDS')) || 20)));
  return {
    collection,
    machine,
    watch: machine || collection, // the address whose transactions are read
    supply: supply > 0 ? supply : null,
    rpcUrl,
    pollMs: pollSec * 1000,
    mention: /^(1|true|yes|on)$/i.test(envText('MINT_FEED_MENTION_MEMBERS')),
    testMachine: envText('MINT_TEST_MACHINE_ADDRESS'),
    testCollection: envText('MINT_TEST_COLLECTION_ADDRESS'),
  };
}
// why the feature is off ('' = on). 'silent' reasons are never logged.
function offReason(c = cfg()) {
  if (!c.collection) return 'silent:switched off (MINT_COLLECTION_ADDRESS=off)';
  if (!ADDRESS_RE.test(c.collection)) return 'MINT_COLLECTION_ADDRESS is not a valid Solana address';
  if (c.machine && !ADDRESS_RE.test(c.machine)) return 'MINT_MACHINE_ADDRESS is not a valid Solana address';
  if (!c.rpcUrl) return 'HELIUS_API_KEY is missing';
  return '';
}
// error text without any key in it
const clean = (s) => String(s || '').replace(/(api[-_]?key=)[^&\s"']+/gi, '$1***').slice(0, 300);

// ---------------------------------------------------------------- base58 + a small Borsh reader
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58encode(bytes) {
  const buf = Buffer.from(bytes);
  let n = BigInt(`0x${buf.toString('hex') || '0'}`);
  let out = '';
  while (n > 0n) {
    out = B58[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of buf) {
    if (b !== 0) break;
    out = `1${out}`;
  }
  return out;
}
function b58decode(s) {
  let n = 0n;
  for (const ch of String(s)) {
    const i = B58.indexOf(ch);
    if (i < 0) throw new Error('not base58');
    n = n * 58n + BigInt(i);
  }
  let hex = n === 0n ? '' : n.toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  const lead = String(s).match(/^1*/)[0].length;
  return Buffer.concat([Buffer.alloc(lead), Buffer.from(hex, 'hex')]);
}
class Reader {
  constructor(buf, offset = 0) {
    this.b = Buffer.from(buf);
    this.o = offset;
  }
  need(n) {
    if (this.o + n > this.b.length) throw new Error('data too short');
  }
  u8() {
    this.need(1);
    return this.b[this.o++];
  }
  bool() {
    return this.u8() !== 0;
  }
  u16() {
    this.need(2);
    const v = this.b.readUInt16LE(this.o);
    this.o += 2;
    return v;
  }
  u32() {
    this.need(4);
    const v = this.b.readUInt32LE(this.o);
    this.o += 4;
    return v;
  }
  u64() {
    this.need(8);
    const v = this.b.readBigUInt64LE(this.o);
    this.o += 8;
    return Number(v);
  }
  pk() {
    this.need(32);
    const v = b58encode(this.b.subarray(this.o, this.o + 32));
    this.o += 32;
    return v;
  }
  str() {
    const n = this.u32();
    if (n > 20000) throw new Error('string too long');
    this.need(n);
    const v = this.b.toString('utf8', this.o, this.o + n);
    this.o += n;
    return v;
  }
  skip(n) {
    this.need(n);
    this.o += n;
  }
}
const disc = (pre) => crypto.createHash('sha256').update(pre).digest().subarray(0, 8);

// ---------------------------------------------------------------- mint events (from LaunchMyNFT's own program IDLs)
const CORE_V2 = [['mintId', 'pk'], ['url', 'str'], ['collection', 'pk'], ['authority', 'pk'], ['machine', 'pk']];
const TM_V2 = [['mintId', 'pk'], ['url', 'str'], ['number', 'u32'], ['collection', 'pk'], ['authority', 'pk'], ['machine', 'pk']];
const MINT_V1 = [['collection', 'pk'], ['number', 'u32'], ['authority', 'pk'], ['holder', 'pk']];
const EVENTS = {
  [PROGRAM_MACHINE]: {
    CoreMintEventV2: CORE_V2,
    CoreMintEventV3: [...CORE_V2, ['number', 'u32'], ['editionNumber', 'optU32']],
    CoreMintEventV4: [...CORE_V2, ['number', 'u32'], ['supply', 'u32'], ['editionNumber', 'optU32']],
    CoreMintEventV5: [...CORE_V2, ['number', 'u32'], ['supply', 'u32'], ['editionNumber', 'optU32'], ['price', 'u64'], ['holder', 'pk']],
    CompressedCoreMintEvent: [['url', 'str'], ['tree', 'pk'], ['numMinted', 'u64'], ['collection', 'pk'], ['authority', 'pk'], ['machine', 'pk'], ['number', 'u32'], ['supply', 'u32'], ['editionNumber', 'optU32'], ['price', 'u64'], ['holder', 'pk']],
    MintEvent: MINT_V1,
    MintEventV3: [...MINT_V1, ['supply', 'u32']],
    MintEventV4: [...MINT_V1, ['machine', 'pk'], ['supply', 'u32'], ['price', 'u64']],
    TmMintEventV2: TM_V2,
    TmMintEventV3: [...TM_V2, ['supply', 'u32']],
    TmMintEventV4: [...TM_V2, ['supply', 'u32'], ['price', 'u64'], ['holder', 'pk']],
  },
  [PROGRAM_LEGACY]: {
    MintEvent: [['mint', 'pk'], ['cm', 'pk'], ['minter', 'pk'], ['revealingLater', 'bool'], ['feeLamports', 'u64'], ['spentLamports', 'u64'], ['uri', 'str'], ['sold', 'u64']],
  },
};
// program -> { discriminator hex -> event name }
const EVENT_INDEX = Object.fromEntries(Object.entries(EVENTS).map(([p, evs]) => [p, Object.fromEntries(Object.keys(evs).map((n) => [disc(`event:${n}`).toString('hex'), n]))]));
const EVENT_CPI_TAG = Buffer.from('e445a52e51cb9a1d', 'hex'); // Anchor emit_cpi! prefix

// bytes of one event -> { event, ...fields } or null (not a mint event)
function decodeEvent(programId, bytes) {
  let buf = Buffer.from(bytes);
  if (buf.length >= 16 && buf.subarray(0, 8).equals(EVENT_CPI_TAG)) buf = buf.subarray(8);
  if (buf.length < 8) return null;
  const name = EVENT_INDEX[programId]?.[buf.subarray(0, 8).toString('hex')];
  if (!name) return null;
  const r = new Reader(buf, 8);
  const out = { event: name };
  for (const [field, type] of EVENTS[programId][name]) {
    if (type === 'optU32') out[field] = r.u8() ? r.u32() : null;
    else out[field] = r[type]();
  }
  return out;
}

// one event -> a mint item (the same shape for every event version)
function itemOf(ev, { signature, blockTime, feePayer, index }) {
  return {
    key: `${signature}:${ev.mintId || ev.mint || `i${index}`}`,
    signature,
    blockTime: blockTime || null,
    assetId: ev.mintId || ev.mint || null,
    url: ev.url || ev.uri || '',
    collection: ev.collection || null,
    machine: ev.machine || ev.cm || null,
    minter: ev.holder || ev.minter || feePayer || null,
    priceLamports: ev.price ?? ev.spentLamports ?? null,
    nftNumber: ev.number ?? null,
    eventSupply: ev.supply || null,
    sold: ev.sold ?? ev.numMinted ?? null,
    event: ev.event,
    name: '',
    image: '',
    minted: null,
  };
}

// one transaction (getTransaction, jsonParsed) -> the mints of OUR collection in it, in order
function parseMintTx(tx, signature, filter = {}) {
  if (!tx || !tx.meta || tx.meta.err) return [];
  const keys = (tx.transaction?.message?.accountKeys || []).map((k) => (typeof k === 'string' ? { pubkey: k } : k));
  const feePayer = keys[0]?.pubkey || null;
  const ctx = { signature, blockTime: tx.blockTime, feePayer };
  const events = [];
  // 1. "Program data:" log lines, with the program that wrote them (invoke stack)
  const stack = [];
  const instructions = []; // instruction names of LaunchMyNFT's programs (real mints: "MintCore", ...)
  for (const line of tx.meta.logMessages || []) {
    const ins = /^Program log: Instruction: (\w+)/.exec(line);
    if (ins && LMNFT_PROGRAMS.includes(stack[stack.length - 1])) instructions.push(ins[1]);
    let m = /^Program (\w+) invoke \[\d+\]/.exec(line);
    if (m) {
      stack.push(m[1]);
      continue;
    }
    m = /^Program (\w+) (success|failed)/.exec(line);
    if (m) {
      stack.pop();
      continue;
    }
    m = /^Program data: (\S+)/.exec(line);
    if (m && LMNFT_PROGRAMS.includes(stack[stack.length - 1])) {
      try {
        const ev = decodeEvent(stack[stack.length - 1], Buffer.from(m[1], 'base64'));
        if (ev) events.push(ev);
      } catch {}
    }
  }
  // 2. events emitted as an inner instruction (emit_cpi)
  if (!events.length) {
    for (const group of tx.meta.innerInstructions || []) {
      for (const ix of group.instructions || []) {
        if (!LMNFT_PROGRAMS.includes(ix.programId) || typeof ix.data !== 'string') continue;
        try {
          const ev = decodeEvent(ix.programId, b58decode(ix.data));
          if (ev) events.push(ev);
        } catch {}
      }
    }
  }
  const ours = (it) => (!filter.collection || !it.collection || it.collection === filter.collection) && (!filter.machine || !it.machine || it.machine === filter.machine);
  const items = events.map((ev, index) => itemOf(ev, { ...ctx, index })).filter(ours);
  if (items.length || events.length) return items;

  // 3. fallback (a newer event version Vexo does not know yet): a LaunchMyNFT "Mint..." instruction that creates new
  //    NFTs. New Core assets / token mints sign their own creation. They are checked against the collection with DAS
  //    later. Setup / admin instructions (InitMachine, UpdatePhase, SetName...) are never read as mints.
  if (!instructions.some((n) => /^mint/i.test(n))) return [];
  const pre = new Set((tx.meta.preTokenBalances || []).map((b) => b.mint));
  const created = new Set();
  for (const k of keys.slice(1)) if (k.signer) created.add(k.pubkey);
  for (const b of tx.meta.postTokenBalances || []) {
    if (!pre.has(b.mint) && b.uiTokenAmount?.decimals === 0 && b.uiTokenAmount?.amount === '1') created.add(b.mint);
  }
  return [...created].map((id, index) => ({ ...itemOf({ event: 'unknown', mintId: id }, { ...ctx, index }), needsCheck: true }));
}

// ---------------------------------------------------------------- Solana RPC (Helius)
async function rpc(method, params, url = cfg().rpcUrl) {
  if (!url) throw new Error('HELIUS_API_KEY is missing');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), RPC_TIMEOUT_MS);
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 'vexo', method, params }), signal: ctrl.signal });
    if (!res.ok) throw new Error(`RPC ${method}: HTTP ${res.status}${res.status === 401 || res.status === 403 ? ' (check HELIUS_API_KEY)' : ''}`);
    const j = await res.json();
    if (j.error) throw new Error(`RPC ${method}: ${j.error.message || JSON.stringify(j.error)}`);
    return j.result;
  } catch (err) {
    throw new Error(clean(err.name === 'AbortError' ? `RPC ${method}: timeout` : err.message));
  } finally {
    clearTimeout(timer);
  }
}
const getTx = (signature) => rpc('getTransaction', [signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }]);
// the same, but also accepts the newer "version 1" transactions (seen on mainnet in December 2026; asking with
// version 0 makes the RPC refuse them). Used by the sales feed. An RPC that does not know version 1 yet is asked
// again with version 0.
async function getTxAnyVersion(signature) {
  try {
    return await rpc('getTransaction', [signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }]);
  } catch (err) {
    if (!/maxSupportedTransactionVersion|invalid/i.test(err.message) || /version \(1\) is not supported/i.test(err.message)) throw err;
    return getTx(signature);
  }
}

// new transaction signatures of an address after `until`, OLDEST first
async function newSignatures(address, until) {
  const out = [];
  let before;
  for (let page = 0; page < MAX_SIG_PAGES; page++) {
    const opts = { limit: 100, commitment: 'confirmed' };
    if (until) opts.until = until;
    if (before) opts.before = before;
    const res = (await rpc('getSignaturesForAddress', [address, opts])) || [];
    out.push(...res);
    if (res.length < 100) break;
    before = res[res.length - 1].signature;
  }
  return out.reverse();
}

// ---------------------------------------------------------------- minted / supply from the chain
const REVEAL = { 0: 'not-allowed', 1: 'allowed' };
// LaunchMyNFT mint machine account -> { sold, supply, kind, collection, reveal }
function decodeMachine(data) {
  const buf = Buffer.from(data);
  const d = buf.subarray(0, 8);
  if (!d.equals(disc('account:MintMachine')) && !d.equals(disc('account:mintMachine'))) return null;
  const r = new Reader(buf, 8);
  r.u8(); // bump
  r.pk(); // seed
  r.skip(8); // tableSlot
  r.pk(); // authority
  r.bool(); // ordered
  const name = r.str();
  r.str(); // url
  r.str(); // symbol
  const creators = r.u32();
  r.skip(creators * 33); // { address, share }
  r.u16(); // seller fee
  const supply = r.u32();
  const sold = r.u32();
  const out = { sold, supply, name, kind: 'unknown', collection: null, reveal: null };
  try {
    const v = r.u8();
    const kinds = ['compressed', 'fairlaunch', 'liquid', 'core', 'tokenMetadata', 'coreMule', 'compressedCore'];
    out.kind = kinds[v] || 'unknown';
    if ([0, 3, 4, 5, 6].includes(v)) out.collection = r.pk();
    if (v === 3 || v === 4) {
      const some = r.u8();
      out.reveal = some ? REVEAL[r.u8()] || 'later' : 'at-mint'; // Some(..) = art is revealed later (placeholder first)
    }
  } catch {}
  return out;
}
// MPL Core collection account -> { minted (num_minted), size (current_size) }
function decodeCoreCollection(data) {
  const buf = Buffer.from(data);
  if (buf[0] !== 5) return null; // Key::CollectionV1
  const r = new Reader(buf, 1);
  r.pk(); // update authority
  const name = r.str();
  r.str(); // uri
  return { name, minted: r.u32(), size: r.u32() };
}
async function accountData(address) {
  const res = await rpc('getAccountInfo', [address, { encoding: 'base64', commitment: 'confirmed' }]);
  const v = res?.value;
  if (!v?.data) return null;
  return { owner: v.owner, data: Buffer.from(Array.isArray(v.data) ? v.data[0] : v.data, 'base64') };
}
// -> { minted, supply, source, machine? } (values may be null when they cannot be read)
async function readCounts(c) {
  if (c.machine) {
    const acc = await accountData(c.machine);
    const m = acc ? decodeMachine(acc.data) : null;
    if (m) return { minted: m.sold, supply: m.supply || c.supply || null, source: 'machine', machine: m };
  }
  if (c.collection) {
    const acc = await accountData(c.collection);
    const col = acc ? decodeCoreCollection(acc.data) : null;
    if (col) return { minted: col.minted, supply: c.supply || null, source: 'collection' };
  }
  return { minted: null, supply: c.supply || null, source: 'none' };
}

// ---------------------------------------------------------------- NFT name + image (DAS, then the metadata file)
const httpUrl = (u) => {
  const s = String(u || '').trim();
  if (/^ipfs:\/\//i.test(s)) return `https://ipfs.io/ipfs/${s.replace(/^ipfs:\/\/(ipfs\/)?/i, '')}`;
  if (/^ar:\/\//i.test(s)) return `https://arweave.net/${s.slice(5)}`;
  return /^https?:\/\//i.test(s) ? s : '';
};
async function fetchJson(url) {
  const u = httpUrl(url);
  if (!u) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(u, { signal: ctrl.signal });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
async function enrichOne(item, c) {
  if (item.assetId) {
    try {
      const a = await rpc('getAsset', { id: item.assetId }, c.rpcUrl);
      const group = (a?.grouping || []).find((g) => g.group_key === 'collection')?.group_value;
      if (item.needsCheck && group) item.notOurs = !!c.collection && group !== c.collection;
      if (item.needsCheck && a && !group) item.notOurs = true; // not part of any collection: not a mint of ours
      item.name ||= a?.content?.metadata?.name || '';
      item.image ||= httpUrl(a?.content?.links?.image) || httpUrl(a?.content?.files?.[0]?.cdn_uri) || httpUrl(a?.content?.files?.[0]?.uri) || '';
      if (!item.url && a?.content?.json_uri) item.url = a.content.json_uri;
    } catch {}
  }
  if ((!item.image || !item.name) && item.url) {
    const j = await fetchJson(item.url);
    if (j) {
      item.name ||= String(j.name || '');
      item.image ||= httpUrl(j.image) || httpUrl(j.properties?.files?.[0]?.uri) || '';
    }
  }
  return item;
}
// fills name + image; an image that is not there yet is retried for a short time, then the mint is posted without it
async function enrich(items, c, waitMs = T.imageWaitMs) {
  await Promise.all(items.map((it) => enrichOne(it, c)));
  const start = Date.now();
  while (items.some((it) => !it.image && !it.notOurs) && Date.now() - start < waitMs) {
    await sleep(Math.min(T.imageRetryMs, waitMs));
    await Promise.all(items.filter((it) => !it.image && !it.notOurs).map((it) => enrichOne(it, c)));
  }
  return items.filter((it) => !it.notOurs);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

// ---------------------------------------------------------------- messages
const fmt = (n) => Number(n).toLocaleString('en-US');
const short = (a) => (a && a.length > 10 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a || '?');
function progressLine(minted, supply) {
  if (minted == null) return '';
  if (!supply) return `Minted **${fmt(minted)}**`;
  const pct = Math.min(100, Math.floor((minted / supply) * 100));
  const filled = Math.round((Math.min(minted, supply) / supply) * 16);
  return `Minted **${fmt(minted)} / ${fmt(supply)}** (${pct}%)\n\`${'█'.repeat(filled)}${'░'.repeat(16 - filled)}\``;
}
const sol = (lamports) => `${(lamports / 1e9).toLocaleString('en-US', { maximumFractionDigits: 4 })} SOL`;
// one mint -> its embed data (plain object, testable)
function mintEmbedData(item, { supply = null, test = false, memberId = null } = {}) {
  const name = item.name || (item.nftNumber != null ? `${config.homeGuildName} #${item.nftNumber}` : `${config.homeGuildName} NFT`);
  const fields = [{ name: 'Minter', value: `${memberId ? `<@${memberId}> · ` : ''}${item.minter ? `[${short(item.minter)}](${EXPLORER}/account/${item.minter})` : 'unknown'}`, inline: true }];
  if (item.priceLamports != null) fields.push({ name: 'Price', value: item.priceLamports > 0 ? sol(item.priceLamports) : 'Free', inline: true });
  if (item.signature && !item.mock) fields.push({ name: 'Transaction', value: `[View on Solscan](${EXPLORER}/tx/${item.signature})`, inline: true });
  return {
    title: `${test ? '🧪 TEST · ' : ''}${name} minted!`.slice(0, 256),
    url: item.assetId && !item.mock ? `${EXPLORER}/token/${item.assetId}` : null,
    description: progressLine(item.minted, supply || item.eventSupply) || null,
    fields,
    image: item.image || null,
    footer: test ? 'TEST · dry run, not a new mint' : `${config.homeGuildName} mint feed`,
    timestamp: item.blockTime ? new Date(item.blockTime * 1000) : null,
  };
}
function toEmbed(d) {
  const e = new EmbedBuilder().setColor(BRAND_COLOR).setTitle(d.title).addFields(d.fields).setFooter({ text: d.footer });
  if (d.url) e.setURL(d.url);
  if (d.description) e.setDescription(d.description);
  if (d.image) e.setImage(d.image);
  if (d.timestamp) e.setTimestamp(d.timestamp);
  return e;
}
function milestoneEmbed(m, minted, supply, test = false) {
  const e = new EmbedBuilder().setColor(BRAND_COLOR).setTimestamp();
  if (m === 'soldout') {
    e.setTitle(`${test ? '🧪 TEST · ' : ''}🏁 MINTED OUT!`).setDescription(`All **${fmt(supply)}** ${config.homeGuildName} NFTs are minted. Thank you to every minter! 🖤\n${progressLine(supply, supply)}`);
  } else {
    e.setTitle(`${test ? '🧪 TEST · ' : ''}🎯 ${m}% minted!`).setDescription(`${progressLine(minted, supply)}`);
  }
  return e;
}
// milestones reached and not announced yet, in order (+ 'soldout' when minted == supply)
function dueMilestones(minted, supply, announced = []) {
  if (minted == null || !supply) return [];
  const done = new Set((announced || []).map(String));
  const out = MILESTONES.filter((m) => minted * 100 >= m * supply && !done.has(String(m))).map(String);
  if (minted >= supply && !done.has('soldout')) out.push('soldout');
  return out;
}
// items -> groups of at most PER_MESSAGE
const groups = (items, size = PER_MESSAGE) => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, i * size + size));

// optional (MINT_FEED_MENTION_MEMBERS=true): minter wallets that a member submitted in this server -> { wallet: userId }
async function membersOf(guildId, wallets) {
  const list = [...new Set(wallets.filter(Boolean))];
  if (!list.length) return {};
  try {
    const { data, error } = await supabase.from('wallet_submissions').select('user_id,wallet').eq('guild_id', guilds.gid(guildId)).in('wallet', list);
    if (error) return {};
    return Object.fromEntries((data || []).map((r) => [r.wallet, r.user_id]));
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------- logs channel (never the feed channel)
// One problem logger per feed (the mint feed and the sales feed each have their own): every problem goes to the
// console, and to the home logs channel at most every 30 minutes per kind of problem.
function problemLog(tag, title) {
  const lastLog = new Map();
  const p = {
    last: '', // the last problem ('' = everything works)
    async log(client, kind, text) {
      p.last = clean(text);
      console.error(`[${tag}] ${p.last}`);
      if (Date.now() - (lastLog.get(kind) || 0) < LOG_EVERY_MS) return;
      lastLog.set(kind, Date.now());
      try {
        const ch = await getTextChannel(client, guilds.logsChannelId(guilds.homeId()));
        if (ch) await ch.send({ embeds: [new EmbedBuilder().setTitle(title).setColor(0xe67e22).setDescription(`${p.last}\nI keep retrying by myself.`).setTimestamp()], allowedMentions: { parse: [] } });
      } catch (err) {
        console.error(`[${tag}] log:`, err.message);
      }
    },
    reset() {
      lastLog.clear();
      p.last = '';
    },
  };
  return p;
}
const problems = problemLog('mintFeed', '⛏️ Mint feed problem');
const logProblem = problems.log;

// ---------------------------------------------------------------- saved state (one row per home server)
// One store per feed table (mint_feed_state, sales_feed_state). Without the table (SQL not run yet) the feed keeps
// working in memory only, with ONE console line.
function stateStore(table, tag, migration, toRow) {
  const isMissing = (e) => ['42P01', 'PGRST205', 'PGRST204'].includes(e?.code) || new RegExp(table).test(e?.message || '');
  const s = {
    missing: false,
    async load(guildId) {
      const { data, error } = await supabase.from(table).select('*').eq('guild_id', guildId).maybeSingle();
      if (error) {
        if (isMissing(error)) {
          if (!s.missing) console.error(`[${tag}] table ${table} is missing: run supabase/${migration}. Until then the position is kept in memory only (a restart starts from now).`);
          s.missing = true;
          return null;
        }
        throw new Error(`${table} read: ${error.message}`);
      }
      s.missing = false;
      return data || null;
    },
    async save(st) {
      if (s.missing) return false;
      try {
        const { error } = await supabase.from(table).upsert({ ...toRow(st), updated_at: new Date().toISOString() }, { onConflict: 'guild_id' });
        if (error) {
          if (isMissing(error)) s.missing = true;
          console.error(`[${tag}] save: ${error.message}`);
          return false;
        }
        return true;
      } catch (err) {
        console.error(`[${tag}] save: ${err.message}`);
        return false;
      }
    },
  };
  return s;
}
const store = stateStore('mint_feed_state', 'mintFeed', 'migration_mintfeed.sql', (st) => ({ guild_id: st.guild_id, watch_address: st.watch_address, last_signature: st.last_signature, minted_count: st.minted_count, supply: st.supply, milestones_announced: st.milestones_announced || [] }));
const loadState = (guildId) => store.load(guildId);
const saveState = (st) => store.save(st);

// ---------------------------------------------------------------- the poller
const mem = { loaded: false, state: null, scanCursor: null }; // state = the saved row (kept in memory)
let outbox = []; // found mints, not posted yet (oldest first)
let txOrder = []; // [{ signature, left }] in chain order: the saved position moves only past fully posted transactions
const postedKeys = new Set(); // posted by this process
let timer = null;
let busy = false;
let failures = 0;
let lastOkAt = 0;


async function getState(guildId, c) {
  if (!mem.loaded) {
    mem.state = await loadState(guildId);
    mem.loaded = true;
    mem.scanCursor = null;
  }
  if (mem.state && mem.state.watch_address === c.watch) return { st: mem.state, fresh: false };
  // first run (or a new address): start from NOW, never post old mints, already passed milestones count as announced
  const [latest] = (await rpc('getSignaturesForAddress', [c.watch, { limit: 1, commitment: 'confirmed' }])) || [];
  const counts = await readCounts(c).catch(() => ({ minted: null, supply: c.supply }));
  const st = {
    guild_id: guildId,
    watch_address: c.watch,
    last_signature: latest?.signature || null,
    minted_count: counts.minted,
    supply: counts.supply || null,
    milestones_announced: dueMilestones(counts.minted, counts.supply, []),
  };
  mem.state = st;
  mem.scanCursor = null;
  outbox = [];
  txOrder = [];
  await saveState(st);
  console.log(`[mintFeed] started from now (watching ${short(c.watch)}${counts.minted != null ? `, minted ${counts.minted}${counts.supply ? ` / ${counts.supply}` : ''}` : ''})`);
  return { st, fresh: true };
}

// post the outbox in groups; false = a send failed (kept for the next check)
async function flush(client, guildId, channelId, c, st) {
  const channel = await getTextChannel(client, channelId);
  if (!channel) {
    await logProblem(client, 'channel', `I cannot find the mint feed channel <#${channelId}>. Pick it again in /setup. ${outbox.length} mint(s) are waiting.`);
    return false;
  }
  const me = channel.guild?.members?.me;
  const perms = me && channel.permissionsFor ? channel.permissionsFor(me) : null;
  if (perms && !perms.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) {
    await logProblem(client, 'perms', `I cannot post in <#${channelId}>: give my role View Channel, Send Messages and Embed Links there. ${outbox.length} mint(s) are waiting.`);
    return false;
  }
  let first = true;
  while (outbox.length) {
    if (!first) await sleep(T.sendGapMs); // never more than one message every few seconds
    first = false;
    const batch = outbox.slice(0, PER_MESSAGE);
    // claim each mint: a second copy of the bot (deploy overlap) skips what this copy posts
    const mine = [];
    for (const it of batch) {
      if (postedKeys.has(it.key)) continue;
      if (await claims.claim(`mintfeed:${it.key}`, { kind: 'mint-feed', guildId, leaseSec: CLAIM_LEASE_SEC })) mine.push(it);
    }
    if (mine.length) {
      const members = c.mention ? await membersOf(guildId, mine.map((it) => it.minter)) : {};
      const supply = st.supply;
      try {
        await channel.send({
          content: mine.length > 1 ? `🔥 **${mine.length} new mints!**` : undefined,
          embeds: mine.map((it) => toEmbed(mintEmbedData(it, { supply, memberId: members[it.minter] || null }))),
          allowedMentions: { parse: [] },
        });
      } catch (err) {
        for (const it of mine) await claims.release(`mintfeed:${it.key}`); // give them back: tried again later
        await logProblem(client, 'send', `I could not post mints in <#${channelId}> (${err.message}). ${outbox.length} mint(s) are waiting.`);
        return false;
      }
      for (const it of mine) {
        postedKeys.add(it.key);
        if (it.minted != null) st.minted_count = Math.max(st.minted_count || 0, it.minted);
      }
    }
    // done (posted here or by the other copy): move the saved position past fully posted transactions
    outbox = outbox.slice(batch.length);
    for (const it of batch) {
      const t = txOrder.find((x) => x.signature === it.signature);
      if (t) t.left--;
    }
    advance(st);
    await saveState(st);
    await announceMilestones(client, guildId, channel, st);
  }
  if (postedKeys.size > 20000) postedKeys.clear();
  return true;
}
function advance(st) {
  while (txOrder.length && txOrder[0].left <= 0) st.last_signature = txOrder.shift().signature;
}

// a jump over several milestones (a burst) posts only the highest one; minted out posts only MINTED OUT.
// The skipped ones are marked as announced too, so they never come later.
async function announceMilestones(client, guildId, channel, st) {
  const due = dueMilestones(st.minted_count, st.supply, st.milestones_announced);
  if (due.length > 1) {
    st.milestones_announced = [...(st.milestones_announced || []), ...due.slice(0, -1)];
    await saveState(st);
  }
  for (const m of due.slice(-1)) {
    const key = `mintfeed:${guildId}:${st.watch_address}:${m}`;
    if (await claims.claim(key, { kind: 'mint-milestone', guildId, leaseSec: CLAIM_LEASE_SEC })) {
      try {
        await channel.send({ embeds: [milestoneEmbed(m === 'soldout' ? 'soldout' : Number(m), st.minted_count, st.supply)], allowedMentions: { parse: [] } });
      } catch (err) {
        await claims.release(key);
        await logProblem(client, 'send', `I could not post the ${m === 'soldout' ? 'MINTED OUT' : `${m}%`} message (${err.message}).`);
        return;
      }
    }
    st.milestones_announced = [...(st.milestones_announced || []), m];
    await saveState(st);
  }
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
    const channelId = guilds.getFeatureChannel(guildId, 'mintFeed');
    if (!channelId) return { off: 'no channel' }; // not picked in /setup: silent
    const { st, fresh } = await getState(guildId, c);
    if (fresh) {
      lastOkAt = Date.now();
      failures = 0;
      return { initialized: true };
    }
    // mints that could not be posted last time go first
    if (outbox.length && !(await flush(client, guildId, channelId, c, st))) return { waiting: outbox.length };

    const sigs = await newSignatures(c.watch, mem.scanCursor || st.last_signature);
    const take = sigs.slice(0, MAX_TX_PER_TICK);
    const found = [];
    const order = [];
    for (const s of take) {
      let items = [];
      if (!s.err) {
        const tx = await getTx(s.signature);
        if (!tx) throw new Error(`transaction ${short(s.signature)} is not readable yet`); // tried again on the next check
        items = parseMintTx(tx, s.signature, { collection: c.collection, machine: c.machine });
      }
      order.push({ signature: s.signature, items });
      found.push(...items);
    }
    let posted = 0;
    if (take.length) {
      const counts = await readCounts(c).catch(() => null);
      if (counts?.supply) st.supply = counts.supply;
      else if (!st.supply) st.supply = found.find((it) => it.eventSupply)?.eventSupply || c.supply || null;
      const ready = await enrich(found, c);
      const keep = new Set(ready.map((it) => it.key));
      // minted number of each mint: the chain's count, aligned to the newest mint found; else the saved count + 1, +2...
      const base = st.minted_count;
      ready.forEach((it, i) => {
        if (it.sold != null && it.event === 'MintEvent') it.minted = it.sold;
        else if (counts?.minted != null) it.minted = Math.max(counts.minted - (ready.length - 1 - i), base != null ? base + 1 : 1);
        else if (base != null) it.minted = base + i + 1;
      });
      for (const o of order) txOrder.push({ signature: o.signature, left: o.items.filter((it) => keep.has(it.key)).length });
      outbox.push(...ready);
      mem.scanCursor = take[take.length - 1].signature;
      posted = ready.length;
      if (!outbox.length) {
        advance(st);
        await saveState(st);
      }
      if (outbox.length && !(await flush(client, guildId, channelId, c, st))) return { found: posted, waiting: outbox.length };
    }
    failures = 0;
    lastOkAt = Date.now();
    problems.last = '';
    return { found: posted, more: sigs.length > take.length };
  } catch (err) {
    failures++;
    await logProblem(client, 'rpc', `Mint feed check failed: ${clean(err.message)}. Retrying in ${Math.round(nextDelay(c) / 1000)} s.`);
    return { error: clean(err.message) };
  } finally {
    busy = false;
  }
}
const nextDelay = (c = cfg()) => (failures ? Math.min(MAX_BACKOFF_MS, c.pollMs * 2 ** Math.min(failures, 6)) : c.pollMs);

function schedule(client, ms) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(async () => {
    timer = null;
    let res;
    try {
      res = await tick(client);
    } catch (err) {
      console.error('[mintFeed] tick:', err.message);
    }
    if (stopped) return;
    schedule(client, res?.more ? 1000 : nextDelay());
  }, ms);
  timer.unref?.();
}
let stopped = false;
// start at bot start (active copy only). -> true = running
function startTimer(client) {
  stopped = false;
  const c = cfg();
  const off = offReason(c);
  if (off.startsWith('silent:')) return false; // no collection address: off, nothing logged
  if (off) {
    logProblem(client, 'config', `Mint feed is OFF: ${off}.`).catch(() => {});
    return false;
  }
  console.log(`[mintFeed] running: checks every ${c.pollMs / 1000} s (${c.machine ? 'mint machine' : 'collection'} ${short(c.watch)}), home server only`);
  schedule(client, 3000);
  return true;
}
function stopTimer() {
  stopped = true;
  if (timer) clearTimeout(timer);
  timer = null;
}

// /status line (home only)
function statusText() {
  const c = cfg();
  const off = offReason(c);
  if (off) return `off (${off.replace(/^silent:/, '')})`;
  if (!guilds.getFeatureChannel(guilds.homeId(), 'mintFeed')) return 'off (pick the mint feed channel in /setup)';
  const st = mem.state;
  const count = st?.minted_count != null ? ` · minted ${fmt(st.minted_count)}${st.supply ? ` / ${fmt(st.supply)}` : ''}` : '';
  return `${timer ? 'on' : 'on (starts with the bot)'}${count}${problems.last ? ` · last problem: ${problems.last.slice(0, 120)}` : ''}${store.missing ? ' · run migration_mintfeed.sql' : ''}`;
}

// ---------------------------------------------------------------- dry run (TEST): /setup > "Mint feed test"
// Posts the last few REAL mints of the collection (or of MINT_TEST_MACHINE_ADDRESS / MINT_TEST_COLLECTION_ADDRESS)
// to the chosen channel, marked TEST. No claims, nothing saved. No real mint found = one clearly marked sample.
// -> a short note for the /setup message.
async function dryRun(client, channel, { count = 3 } = {}) {
  if (!channel) return '⚠️ Mint feed test: I cannot find that channel.';
  const c = cfg();
  const useTest = !!(c.testMachine || c.testCollection);
  const t = useTest ? { ...c, machine: c.testMachine, collection: c.testCollection, watch: c.testMachine || c.testCollection } : c;
  const notes = [];
  let items = [];
  let counts = null;
  if (!c.rpcUrl) notes.push('HELIUS_API_KEY is missing: posted a sample instead of real mints.');
  else if (!t.watch) notes.push('The mint feed is switched off (MINT_COLLECTION_ADDRESS=off): posted a sample instead of real mints.');
  else {
    try {
      counts = await readCounts(t);
      const m = counts.machine;
      if (m) notes.push(`Mint machine read: **${fmt(m.sold)} / ${fmt(m.supply)}** minted · type: ${m.kind}${m.collection ? ` · collection ${short(m.collection)}${t.collection && m.collection !== t.collection ? ' ⚠️ NOT the collection address in .env' : ''}` : ''}${m.reveal ? ` · art: ${m.reveal === 'at-mint' ? 'revealed at mint' : 'placeholder until reveal'}` : ''}.`);
      else if (counts.source === 'collection') notes.push(`Collection read: **${fmt(counts.minted)}** minted${counts.supply ? ` / ${fmt(counts.supply)}` : ' (supply: set MINT_SUPPLY or MINT_MACHINE_ADDRESS)'}.`);
      else notes.push('⚠️ I could not read minted / supply from the address (check MINT_MACHINE_ADDRESS).');
      const sigs = (await rpc('getSignaturesForAddress', [t.watch, { limit: 60, commitment: 'confirmed' }])) || [];
      for (const s of sigs) {
        if (s.err) continue;
        items.push(...parseMintTx(await getTx(s.signature), s.signature, { collection: t.collection, machine: t.machine }).reverse());
        if (items.length >= count) break;
      }
      items = items.slice(0, count).reverse(); // oldest first
      items = await enrich(items, t, Math.min(T.imageWaitMs, 15000));
      items.forEach((it, i) => {
        if (counts?.minted != null) it.minted = Math.max(1, counts.minted - (items.length - 1 - i));
      });
      notes.push(items.length ? `Found ${items.length} recent real mint(s)${useTest ? ' of the TEST address' : ''}.` : 'No real mint found in the last 60 transactions: posted a sample.');
    } catch (err) {
      notes.push(`⚠️ RPC problem: ${clean(err.message)}. Posted a sample.`);
      items = [];
    }
  }
  if (!items.length) {
    items = [{ key: 'sample', mock: true, name: `${config.homeGuildName} #0001 (sample)`, minter: '11111111111111111111111111111111', priceLamports: 500000000, minted: 1, image: '', signature: '', assetId: null }];
    counts = { supply: counts?.supply || c.supply || null }; // the real supply when it could be read
  }
  const supply = counts?.supply || items.find((it) => it.eventSupply)?.eventSupply || null;
  try {
    for (const [i, g] of groups(items).entries()) {
      if (i) await sleep(T.sendGapMs);
      await channel.send({
        content: '🧪 **TEST** (mint feed dry run): these are not new mints.',
        embeds: g.map((it) => toEmbed(mintEmbedData(it, { supply, test: true }))),
        allowedMentions: { parse: [] },
      });
    }
  } catch (err) {
    return `⚠️ Mint feed test: I could not post in <#${channel.id}> (${err.message}).`;
  }
  return `✅ Mint feed test posted in <#${channel.id}>.\n${notes.join('\n')}`.slice(0, 900);
}

module.exports = {
  startTimer,
  stopTimer,
  tick,
  dryRun,
  statusText,
  offReason,
  cfg,
  DEFAULT_COLLECTION,
  DEFAULT_MACHINE,
  BRAND_COLOR,
  PROGRAM_MACHINE,
  PROGRAM_LEGACY,
  // pure helpers (tests)
  parseMintTx,
  decodeEvent,
  decodeMachine,
  decodeCoreCollection,
  mintEmbedData,
  progressLine,
  dueMilestones,
  groups,
  b58encode,
  b58decode,
  // shared with the sales feed (src/salesFeed.js): the same Helius client, poller pieces, embeds and logs
  shared: { Reader, disc, b58decode, rpc, getTxAnyVersion, newSignatures, enrich, membersOf, toEmbed, problemLog, stateStore, clean, short, fmt, sol, sleep, ADDRESS_RE, EXPLORER, PER_MESSAGE, MAX_TX_PER_TICK, CLAIM_LEASE_SEC, MAX_BACKOFF_MS },
  _test: {
    T,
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
      store.missing = false;
      problems.reset();

    },
    mem,
    get outbox() {
      return outbox;
    },
  },
};
