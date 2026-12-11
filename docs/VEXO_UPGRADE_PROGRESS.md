# Vexo upgrade: progress (single source of truth)

Last updated: 2026-12-11 (listing detection + members abroad, build "holders-v4"; Phantom signing fix "holders-v3"; Holder Verification "holders-v1"; before: Sales Feed, build "salesfeed-v1"). The full instructions are in `docs/VEXO_UPGRADE_SPEC.md`. The audit and plan are in `docs/VEXO_UPGRADE_PLAN.md`.
On "resume": read the spec, read this file, run the syntax check and `npm test`, report, wait for OK.

## Phases

| # | Phase | Status |
|---|-------|--------|
| 0 | Save spec + progress files | DONE |
| 1 | Codebase audit and plan (no code) | DONE (owner wrote "ok" on 2026-11-14) |
| 1b | Live test of giveaways + multi-server by the owner | POSTPONED by the owner (will upload and test later) |
| 2 | Automatic multi-server setup (new channels) | WAITING FOR MY TEST (built; owner moved on without a live test) |
| 3 | NFT Radar | WAITING FOR MY TEST (built 2026-11-14, offline tests pass) |
| 4 | SOL Radar | WAITING FOR MY TEST |
| 5 | Full Web3 AI assistant | NOT STARTED |
| 6 | Personal Vexo AI agent (activation + chat) | NOT STARTED |
| 7 | Personal wallet and portfolio | NOT STARTED |
| 8 | Personal alerts and reminders | NOT STARTED |
| 9 | Personal memory and preferences | NOT STARTED |
| 10 | HΛVØCZ knowledge in Personal Vexo | NOT STARTED |
| 11 | Personal autonomous participation | NOT STARTED |
| 12 | Vexo Logs and admin permissions review | NOT STARTED |
| 13 | Database and security review | NOT STARTED |
| 14 | Cost optimization review | NOT STARTED |
| 15 | Final testing and deployment | NOT STARTED |

## Phase 3 (NFT Radar) — IN PROGRESS. Owner wrote "ok" to the plan on 2026-11-14 and gave a Tavily key in chat (NOT saved in any file; the owner puts it in `.env` and Render as `TAVILY_API_KEY`).

## Phase 3 log

- 3.1 DONE: `backups/before-phase-3/` (83 files). Note: `supabase/.env` exists in the project; its copy was removed from this backup. 2026-11-14: on the owner's instruction the `supabase/.env` copies in before-phase-1, 2 and 4 were deleted too (the real `supabase/.env` untouched); no .env file is left in `backups/`.

## Standing rule (owner, 2026-11-14): backups never contain ANY .env file

- When making `backups/before-phase-N/`, copy `src/` and `supabase/` WITHOUT any file named `.env` or `.env.*` (e.g. `supabase/.env`), then check `backups/` has no .env file.
- `.gitignore` covers `backups/` and every `.env` / `.env.*` file in every folder (except `.env.example`).
- 3.2 DONE: `supabase/migration_radar.sql` + tables `nft_radar_projects`, `nft_radar_reviews`, `nft_radar_runs` (create if not exists; SOL Radar table untouched).
- 3.3 DONE: `src/web3/research.js` (Tavily, cache 6h, daily stop 30 searches) + `config.nftRadar` in `src/config.js`. Live check with the owner's key (key passed only to that one test run, never saved): works; 3 searches used. Discovery results are noisy (few real upcoming Solana mints) -> admin `/nftradar add` stays the main source.
- 3.4 + 3.5 DONE: `src/nftRadar.js` (complete file: Magic Eden + web discovery, research + code fact check, approval embed with Approve / Reject `nftr:approve:<id>` / `nftr:reject:<id>`, public post, timer every 5 min, `/nftradar scan` once per 6h for all servers, admin add max 5 per server per day). Not yet wired into the bot.
- 3.6 DONE: `src/commands/nftradar.js`.
- 3.7 DONE: `src/config.js` (`nftRadar: 'premium'`), `src/plans.js` (command, `nftr:` buttons, name), `src/events/interactionCreate.js` (button route), `src/index.js` (start / stop timer), `src/commands/status.js`, `src/commands/help.js`, `.env.example` (`TAVILY_API_KEY`, `NFT_RADAR_TIMES`).
- 3.8 DONE: `tests/nftradar.test.js` (19 tests) + `package.json` (`npm test`, `npm run test:nftradar`); `tests/multiserver.test.js` feature list line (+ `nftRadar: false`).
- 3.9 DONE (2026-11-14): syntax check clean; `npm test` all pass (prompt-snapshot, multiserver 26, scam 31, giveaway 26, setup-channels 15, solradar 25, nftradar 19, boss / rumble); `shop` 15, `boss-gate` 31, `rumble-order` 24 pass. Slash command definition builds (longest description 77 chars).
- 3.10 DONE: `README.md` section, report given. Phase 3 = WAITING FOR MY TEST. STOPPED.
- 3.11 (owner report 2026-11-14): "/nft shows no command in the customer test server; /status shows NFT Radar ON". Finding: `/nftradar` exists and is registered GLOBALLY by the bot at every start (`src/deploy-commands.js`, 25 global + 1 home-only `/admin`). Most likely `src/commands/nftradar.js` was not uploaded (the new `/status` line was). Owner asked for: run, preview, status (last run, projects, pending, Tavily credits this month), pending; admin only; all servers; /help. DONE: `src/commands/nftradar.js` now `status | pending | preview | run | add | on | off` (`scan` renamed to `run`; the bot owner may `run` any time, others once per 6h shared), `src/nftRadar.js` (+ pendingList, stats, previewProject, EXAMPLE, owner option on scanNow), `src/web3/research.js` (+ `usage()` from Tavily `GET /usage`, free; searches-since-start counter), `src/commands/help.js` line, `tests/nftradar.test.js` (22 pass). `npm test` all pass. Nothing else changed.
- 3.12 (owner report 2026-11-14): startup said "slash commands NOT registered": the home-guild registration failed with Missing Access (the owner's test bot is not in GUILD_ID), and because both steps were one function the whole registration counted as failed. FIXED: `src/deploy-commands.js` now does two independent steps (global, then home-only `/admin`); bot not in the home server / Missing Access / Unknown Guild = one line "home guild not reachable, skipped /admin commands"; one log line per step with counts (`logResult`). `src/index.js` passes the client and prints those lines. New `tests/deploy-commands.test.js` (7 pass, added to `npm test` + `npm run test:deploy`). /help already had both radar lines (checked). Global list = 25 commands incl. nftradar, solradar, giveaway, setup, status, help, automod; home-only = admin.

### Phase 3 result (for the owner's test)

- Files created: `src/nftRadar.js`, `src/web3/research.js`, `src/commands/nftradar.js`, `tests/nftradar.test.js`
- Files modified: `supabase/migration_radar.sql`, `src/config.js`, `src/plans.js`, `src/events/interactionCreate.js`, `src/index.js`, `src/commands/status.js`, `src/commands/help.js`, `.env.example`, `package.json`, `README.md`, `tests/multiserver.test.js`
- SQL to run: `supabase/migration_radar.sql` again (adds 3 NFT tables; safe to re-run, SOL Radar table untouched).
- New .env: `TAVILY_API_KEY` (required; owner has a key and adds it to `.env` + Render), `NFT_RADAR_TIMES` (optional, default 09:00,21:00 UTC).
- Commands: `npm run deploy` is needed (new `/nftradar` command), then restart.
- Not tested for real: Discord buttons in a real server, the real AI research answer quality. Tavily itself was checked live (works).
- Exact next action for Claude: WAIT. Fix only what the owner reports. When the owner says NFT Radar works, mark phase 3 DONE. Next planned phase: 5 (Full Web3 AI assistant), only after the owner's written OK.

## Fix (2026-12-11): Holder Verification listing detection + members abroad (build "holders-v4")

- Owner's report 1: members who BOUGHT a HΛVØCZ NFT (not listed) saw "Havocz: 0 held (1 listed / locked: not counted)".
- Root cause 1 (checked on mainnet, public RPC, 2026-12-11): HΛVØCZ (Q5gf…aaxf) is a Metaplex CORE collection. Escrowless Core listings (program 2kmsy… "ListCoreV2") add FreezeDelegate(frozen) + TransferDelegate with the marketplace PDA (86QdJz…). "DelistCoreV2" and any transfer (a sale) leave both plugins on the asset with authority "Owner". The DAS indexer maps TransferDelegate(Owner) to delegated = true, delegate = the owner; holders-v1..v3 read delegated = "listed". On-chain: 974 assets without plugins, 29 really listed, 6 bought / delisted (these were the wrongly excluded ones).
- Fix 1: classifyAsset() per token standard: Core = plugins (frozen by another address / transfer delegate to another address); pNFT = Token Record state Listed/Locked read on-chain (token account frozen is ignored); classic NFT = delegate to another address; cNFT = delegate / frozen. A delegate equal to the owner is never a listing. Unclear = counted + one log line. Admin "Check a wallet" shows a per-NFT breakdown; member "Roles refreshed" says found / counted / not counted + reason.
- Owner's report 2: members in other countries cannot finish verification. Causes found: (a) per-IP API limits (30/min, 300/hour) blocked members behind shared carrier IPs (CGNAT); (b) the page removed the link token from the address bar, so in-app "Open in browser" / "Copy link" gave a dead page; (c) no Backpack deep link, iPad seen as desktop, no "Copy link"; (d) wallets that never answer left the page hanging; signatures in other shapes (array / base58) were refused; (e) expired / used / invalid links all had one message; (f) requests without an Origin header (some in-app browsers) were refused. Nothing depended on country, language or IP location.
- Fix 2: limits per link (120/10 min) and per Discord user (300/10 min); a real link is never IP-limited (IP only limits made-up links); token stays in the URL; deep links Phantom / Solflare / Backpack + Copy link; 90 s connect / 120 s sign timeouts with Try again (the link is never used up by a failure; 30 connects, 8 wrong signatures per link); separate link_expired / link_used / link_invalid / wallet_taken answers; anonymous failure reports to POST /api/holders/report, logged as "[holders] page failure: <code> · stage · wallet · mobile/desktop · in-app".
- SQL: none. Render env: nothing new. Tests: holders 45 pass; `npm test` exit 0.
- Exact next action for Claude: WAIT for the owner's screenshots of "Check a wallet" (one listed, one unlisted wallet) and the hand tests (Phantom mobile + desktop, Solflare, Backpack).

## Fix (2026-12-11): Holder Verification signing on Phantom (build "holders-v3")

- Owner's report: Phantom (mobile, in-app browser) showed "The app's signature request cannot be shown due to invalid formatting." and no prompt; Solflare worked.
- Root cause: the holders-v1 message started with "<domain> wants you to sign in with your Solana account:" (Sign-In-With-Solana shape) and its statement line held the server name "HΛVØCZ" (+ username). Phantom parses SIWS-shaped messages strictly (statement = RFC 3986 reserved/unreserved chars + space) and, per its docs, a SIWS message that fails to parse is refused without a prompt. Solflare does not parse it, so it signed.
- Fix: `src/holders.js` buildMessage = short plain text, printable ASCII + "\n" only, fixed labels (Domain, Wallet, Discord user id, Server id, Nonce, Issued at, Expires at), no display names (they stay on the page), not SIWS. `src/holdersWeb.js` passes guild_id. `public/verify.js`: Phantom signs through its own provider with display "utf8" when that provider is connected to the same address (else Wallet Standard, as for all other wallets); specific errors + "Try again" (signs again) + "Use another wallet" + Phantom tip; Phantom browse deep link now https://phantom.com/ul/browse/<url>?ref=<ref> (Phantom docs), Solflare https://solflare.com/ul/v1/browse/<url>?ref=<ref> (unchanged); the token is inside the encoded URL. Server checks unchanged (domain, nonce, expiry, user from token, single use). No SQL change.
- Tests: holders 31 pass (new: message builder ASCII/short with unicode, emoji, very long names; valid vs tampered signature). `npm test` exit 0.
- Exact next action for Claude: WAIT for the owner's upload + hand test (Phantom mobile + extension, Solflare, Backpack).
## New feature (2026-12-11): Holder Verification — BUILT, WAITING FOR MY TEST (build "holders-v1")

- Owner's request: members link a Solana wallet on a web page (sign a MESSAGE, never a transaction) and get Discord roles from how many NFTs of the configured collection(s) they hold; the link is global per Discord user (other servers: just "Refresh Roles"); listed NFTs do not count; roles update by themselves (webhook); admins set rules with buttons; premium; HΛVØCZ unlimited; security first.
- Step 0 research: NO wallet-ownership / holder code or table existed. `src/wallets.js` + `wallet_submissions` = pasted addresses per server (not signed, not proof): NOT reused for holdings, unchanged. Reused: HELIUS_API_KEY + DEFAULT_COLLECTION + b58decode from `src/mintFeed.js`, the logs channel (guilds.logsChannelId), claims.isActive (only the active copy edits the webhook / runs the re-check), the plain Node `http` server in `src/index.js` (no Express), the /setup channel flow and "Create missing channels". Public URL: new `PUBLIC_BASE_URL` (optional on Render: falls back to RENDER_EXTERNAL_URL, which Render sets by itself).
- Listings, checked on REAL mainnet transactions in tests/fixtures/salesfeed-real-txs.json: for MPL Core collections (HΛVØCZ is Core), listing on Magic Eden (CoreSell), Tensor (ListCore) and the 7Aru… TComp-style program used by Orbis are all a Core TransferV1 of the asset to an escrow (new owner = marketplace account); delist = transfer back. So a listed Core NFT is not in the wallet: DAS getAssetsByOwner does not return it. Legacy / pNFT escrowless listings (ME, Tensor) keep the NFT in the wallet with a delegate (+ freeze for pNFT): excluded by ownership.delegated / frozen. Choice: frozen or delegated = not counted (this also excludes STAKED NFTs that are frozen in the wallet). NOT covered: listings on marketplaces that neither move nor delegate/freeze the NFT (none known), and the live DAS answer for a listed legacy NFT was not seen with a real key (no key used by Claude).
- Helius (docs read 2026-12-11): free plan 1M credits/month, RPC 10 req/s, DAS 2 req/s; DAS call = 10 credits; webhook event = 1 credit; webhook create/edit/delete = 100 credits; free = 5 webhooks, 100,000 addresses each, authHeader supported. => webhooks ARE possible on free. Design: one raw webhook (found by its URL, never duplicated), address list = linked wallets, edited only when it changes, at most 1 edit / 10 min and 24 / day; events only re-check when the transaction touches NFT programs or 0-decimal tokens; 5 s debounce; duplicate signatures ignored. DAS budget per day HOLDER_DAILY_DAS_LIMIT (default 800 calls = 8,000 credits): verify up to 120 %, refresh/admin 100 %, webhook 90 %, safety re-check 40 %. Holdings cache 5 min; Refresh cooldown 30 s.
- Built: NEW `src/holders.js` (config/offReason, tokens (sha256 only, 10 min, single use), SIWS-style message, ed25519 check with Node crypto, DAS counting + classifyAsset, rules -> roles (only managed roles; tier mode highest/all; roles never removed when a wallet could not be read), member panel `hv:verify` / `hv:refresh` / `hv:wallets` / `hv:unlink` / `hv:admin`, admin panel (Add / Edit / Delete rule with modal + collection check via DAS getAsset + new role (name, colour) or existing role menu with hierarchy check, Tier mode, Auto re-check, Check a wallet, Post panel), webhook management, safety re-check (hourly, 25 members per run, home first, only servers with auto re-check on), logs to the server's logs channel). NEW `src/holdersWeb.js` (routes /verify, /verify/assets/*, /api/holders/session|challenge|verify|webhook; HSTS, CSP default-src 'none', no CORS, Origin + Host + HTTPS checks, body limits, rate limits per IP and token, 5 wrong signatures lock a link, constant-time compares). NEW `public/verify.html`, `verify.css`, `verify.js` (Wallet Standard discovery + Phantom/Solflare/Backpack fallback, deep links for phones), `particles.js` (own WebGL particle field, no library). NEW `supabase/migration_holders.sql` (tables holder_wallet_links (wallet UNIQUE), holder_nonces, holder_rules, holder_settings; RLS on, no policies; functions holder_link_wallet, holder_unlink_wallet, holder_consume_token, holder_prune_nonces; execute revoked from anon/authenticated). Tested on PGlite: runs twice, link/already/taken, unlink only own, token single use, expired refused, prune, checks, privileges.
- Wiring (existing files): `src/config.js` (feature holders: premium), `src/plans.js` (hv: -> holders, name), `src/guilds.js` (channel key holder, home + customer), `src/setup.js` (KEYS.holder "holder-verify" read-only; HOME_CREATE_KEYS + holder; SETUP_VERSION NOT raised), `src/commands/setup.js` (picker "Holder verification channel", panel posted on pick / create / Create missing channels, status line, button "Holder verification settings" in every server), `src/events/interactionCreate.js` (hv: route after the feature lock), `src/index.js` (web routes before /health, start in startActive, stop on shutdown), `src/aboutVexo.js` (one feature line: its test requires every feature), `src/build.js` holders-v1, `.env.example`, `package.json` (test only; NO new dependency, package-lock.json unchanged).
- Tests: NEW `tests/holders.test.js` 30 pass. Updated expectations only: `tests/multiserver.test.js` (+ holders: false), `tests/setup-channels.test.js` (+ holder-verify), `tests/home-setup.test.js` (6 missing channels, + holder settings row), `tests/unprompted-qa.test.js` (+ feature name), `tests/salesfeed.test.js` (build marker pattern). `npm test` exit 0; shop 15, boss-gate 31, rumble-order 24, rumble-guild 4. qa.test.js NOT run.
- Backup: `backups/before-holders/` (src, tests, supabase without .env, package files, .env.example; checked: no .env). Old deploy-pack (salesfeed-v1) moved to `backups/deploy-pack-salesfeed-v1/`; the new pack also carries the salesfeed-v1 files (harmless if already uploaded).
- Exact next action for Claude: WAIT for the owner's upload + SQL (TEST project first) + PUBLIC_BASE_URL + live test in the TEST server.
## New feature (2026-12-11): HΛVØCZ Sales Feed — BUILT, WAITING FOR MY TEST (build "salesfeed-v1")

- Owner's request (+ clarification): every sale of the HΛVØCZ collection (Magic Eden, Tensor, Orbis if detectable) posted in a HOME-only "Sales feed channel" picked in /setup, EXACTLY like the Mint Feed (same /setup flow, status line, Helius client, poller, bursts, claims, saved position, vexo-logs, dry run; same HELIUS_API_KEY + collection constant; no new env var; no auto channel; nothing in "Create missing channels"; Mint Feed behaviour unchanged). NFT image, price, marketplace, buyer + seller (Discord display name as plain text, no ping, when the wallet is known to Vexo; else shortened wallet). The owner's FIRST Sales Feed prompt was not in the session; built from the clarification.
- Research (2026-12-11, mainnet via the public RPC): HΛVØCZ is MPL Core; every Core TransferV1 (instruction 14; accounts asset, collection, payer, authority, new owner) passes the collection, so sales are transactions of the collection address. Magic Eden Core: program M2mx… (CoreSell = LISTING, CoreExecuteSaleV2 = sale, logs `{"price","royalty","taker_fee",...}` = the price ME shows); M3mx…, mmm3… = ME (same upgrade authority 9GWP…). Tensor Core: TCMP… BuyCore / TakeBidCore with a TcompNoop self-call carrying TcompEvent::Taker (disc = sha256("global:tcomp_noop") 6aa20ae28444df15; amount = the listed price); TSWAP…, TAMM… = Tensor (authority BsumK…). Orbis: a marketplace aggregator; buying ME / Tensor listings on Orbis settles in those programs. Orbis' own code allows two more programs, 7Aru291A64wrTkUDaRv6HqxVBre6ivXWL94cUoCtQF9V (a TComp-style program, BuyCore / ListCore) and CcmRKTuZCGJBWQwMHvDYApBRvSZNHqGJXkznqpDTSQUr (Core listings / offers); neither belongs to ME or Tensor (other upgrade authorities); whose they are is NOT proven -> shown as "Other marketplace (7Aru…QF9V)". Add a confirmed Orbis program to MARKETS in src/salesFeed.js.
- Helius credits (docs 2026-12-11): getSignaturesForAddress / getTransaction / getAccountInfo 1 credit, DAS getAsset 10, Enhanced parse 100 (not used). Sales feed ≈ 4,320 credits/day polling (20 s) + 11 per sale + 1 per other collection transaction ≈ 135-150k a month; with the Mint Feed ≈ 300k of the free 1M.
- FOUND (affects the Mint Feed, NOT changed, owner must decide): mainnet now has "version 1" transactions; getTransaction with maxSupportedTransactionVersion 0 is REFUSED for them. The Mint Feed asks with 0: one v1 transaction on the mint machine would make every mint check fail (retry forever, logs channel told every 30 min). The sales feed uses the new `getTxAnyVersion` (asks with 1, falls back to 0). Proposed one-line fix for the Mint Feed: use getTxAnyVersion in its tick + dry run. Waiting for the owner's OK.
- Built: NEW `src/salesFeed.js` (poller on the collection, parseSaleTx: Core transfers of our collection called by a program, price from ME log / Tensor event / else SOL moved (≈, min 0.01 SOL; ME/Tensor without their sale record = not a sale), seller = biggest SOL receiver, sweep = average; names from wallet_submissions + member display name, markdown escaped, @ broken, allowedMentions none; claims `salesfeed:<sig>:<asset>`; dry run: last real HΛVØCZ sales, else real sales of demo Core collection G5c6svnCr76wYoyxPMgdAkHzur89HLEk1VnXNVF52qhk clearly marked, else a sample). `src/mintFeed.js`: logs + state store made into small factories (problemLog, stateStore; same titles, texts, table), `getTxAnyVersion` added (not used by the Mint Feed), `shared` export. NEW `supabase/migration_salesfeed.sql` (table sales_feed_state). Wiring: `src/guilds.js` (HOME_CHANNEL_KEYS.salesFeed), `src/commands/setup.js` (buttons "Sales feed channel" + "Sales feed test (dry run)" in the same row as the mint ones, "Sales feed:" line), `src/commands/status.js`, `src/commands/help.js`, `src/index.js` (start 5 s after boot / stop), `src/buildCheck.js` (mintFeed.js must export `shared`), `src/build.js` salesfeed-v1, `.env.example` (note only), `package.json`.
- Tests: NEW `tests/salesfeed.test.js` 19 pass, with NEW `tests/fixtures/salesfeed-real-txs.json` (11 real mainnet transactions: 2 ME sales, 1 Tensor sale, 1 7Aru sale, ME listing / cancel, 7Aru + Tensor list / delist, wallet transfer). `tests/mintfeed.test.js`: only the /setup button-row check (now 5 buttons). `npm test` exit 0; shop 15, boss-gate 31, rumble-order 24, rumble-guild 4. qa.test.js NOT run. Live (public RPC, fake Discord/DB): poller initialised on Q5gf…aaxf from now, second check found 0 (no sale yet).
- Backup: `backups/before-salesfeed/` (src, supabase, tests, package.json, .env.example). NOTE: `supabase/.env` is a FOLDER, robocopy's file exclude misses it: its copy was deleted from the backup (original untouched). Old deploy-pack (mintfeed-v1) moved to `backups/deploy-pack-mintfeed-v1/`.
- Exact next action for Claude: WAIT for the owner's upload + SQL + live test, and the answer about the Mint Feed v1-transaction fix.

## New feature (2026-12-10): HΛVØCZ Mint Feed — BUILT, WAITING FOR MY TEST (build "mintfeed-v1")

- Owner's request: every mint of the HΛVØCZ collection (LaunchMyNFT, Solana) posted in a channel of the HOME server only (sales-bot style, X / Y + bar, milestones 25/50/75/90 %, MINTED OUT once). Customer servers never see or run it.
- Research (2026-12-10, read from LaunchMyNFT's public embed script storage.googleapis.com/scriptslmt/0.1.4/solana.js + checked live on mainnet with the public RPC): LaunchMyNFT does NOT use the plain Metaplex Candy Machine. It has its own programs: `F9SixdqdmEBP5kprp2gZPZNeMmfHJRCTMFjN22dx3akf` (Anchor "compressed_minter": account `mintMachine` with `data.supply` + `sold`, machine type Core / TokenMetadata / compressed, reveal-later flag; mint events CoreMintEventV2..V5, TmMintEventV2..V4, MintEventV3/V4, CompressedCoreMintEvent) and the older `ArAA6CZC123yMJLUe4uisBEgvfuw2WEvex9iFmFCYiXv` ("nft_candy_machine", MintEvent). Live check: real `MintCore` transactions decode as CoreMintEventV5 (asset, holder, price, machine, collection, supply); decodeMachine read 95 / 271 on a real machine (= the Core collection's own num_minted). Event `number` is the NFT number, NOT the minted count. LaunchMyNFT's web API (launchmynft.io/api/app/...) needs an app-check token: not used.
- Built: NEW `src/mintFeed.js` (poller every MINT_POLL_SECONDS=20 on the mint machine address, getTransaction + event decode, DAS getAsset for name / image, image retry 60 s then post without, 5 mints per message + 4 s gap, milestones: a burst over several posts only the highest, minted out posts only MINTED OUT; first run starts from now; claims per mint `mintfeed:<sig>:<asset>` (lease 1 day, released when a post fails) and per milestone; errors -> logs channel at most every 30 min, backoff up to 5 min; dry run). NEW `supabase/migration_mintfeed.sql` (table mint_feed_state). Wiring: `src/guilds.js` (HOME_CHANNEL_KEYS.mintFeed, no .env fallback), `src/commands/setup.js` (home only: buttons "Mint feed channel" + "Mint feed test (dry run)" next to Create missing channels, a "Mint feed:" line; NOT in the shared menu, NOT in Create missing channels), `src/commands/status.js` + `help.js` (home only lines), `src/index.js` (start / stop), `src/build.js` (mintfeed-v1), `.env.example`, `package.json`.
- Tests: NEW `tests/mintfeed.test.js` 18 pass. `tests/home-setup.test.js` + `tests/wallets.test.js`: build marker now read from src/build.js (no other change). `npm test` exit 0; shop 15, boss-gate 31, rumble-order 24, rumble-guild 4. qa.test.js NOT run.
- Old deploy-pack (wallet-v3) moved to `backups/deploy-pack-wallet-v3/` (it is also the copy of the files before this change). deploy-pack/ = only the mintfeed-v1 files.
- Assumptions: the TEST server is the HOME_GUILD_ID of the test bot (the dry run is home only); member mention (MINT_FEED_MENTION_MEMBERS) uses wallet submissions only (no holder-verification table exists yet); the price shown is the event's price in SOL (a phase paid in another token would show wrong).
- 2026-12-10 final build instruction: the owner gave the LaunchMyNFT collection ID `Q5gfRMzmhNsgRVf21aGKFyktgwytbgq1ki7HEWkaaxf`. Checked on mainnet: it IS the on-chain MPL Core collection ("Havocz", 0 minted). Its only transaction (CreateCollection + InitMachineV3) created the LaunchMyNFT mint machine `6pTKCb4wDN8wRvF8hijfN1PzRD72KwVnHsUSAu4KxytY` (type core, collection = Q5gf..., **supply 1009**, sold 0, art revealed at mint). Both are now built-in defaults in `src/mintFeed.js` (DEFAULT_COLLECTION / DEFAULT_MACHINE); .env only overrides (`MINT_COLLECTION_ADDRESS=off` switches it off). The owner adds only `HELIUS_API_KEY`. NEW `tests/fixtures/havocz-mint-machine.json` = the real machine account bytes (decoder test). End-to-end run of the real poller against mainnet (fake Discord / DB): initialized at 0 / 1,009, no backfill. `tests/mintfeed.test.js` 19 pass; `npm test` exit 0; shop, boss-gate, rumble-order, rumble-guild pass.
- Open point for the owner: on-chain supply is 1009, not 1,222 (knowledge.md). The feed shows what the chain says.
- Exact next action for Claude: WAIT for the owner's upload + HELIUS_API_KEY + live test.

## Final fix (2026-12-07): /setup crash, /wallet missing, duplicate replies — BUILT, WAITING FOR MY TEST (build "wallet-v3")

- Owner report (live, build wallet-v2): /setup crashes for everyone (`TypeError: Cannot read properties of undefined (reading 'map') at menuRow (src/commands/setup.js:85:25)`), /wallet not in Discord, duplicate replies / control orders during deploys (two Render copies, log prefixes [bgfp6] / [tx6t4]).
- Problem 1 cause (PROVEN): setup.js:85 is `WALLET_LISTS.map`, `WALLET_LISTS = require('../wallets').BUILTIN_LISTS`. Locally it is defined in every load order (no circular require). Reproduced the exact error at the exact same line:column (85:25 and 125:25) by running the current src with the wallet-v1 `src/wallets.js` (backups/deploy-pack-wallet-v1, 30,368 bytes, no BUILTIN_LISTS / ensurePanels / startupPanels). So the live server runs a NEW src/commands/setup.js with an OLD src/wallets.js. The code bug: setup.js trusted another file's export at load time with no check, and nothing reported a stale file.
- Problem 1 fix: `src/commands/setup.js` reads the wallet lists / functions lazily; a missing list = empty list + ONE log line naming it (`[setup] BUILTIN_LISTS in src/wallets.js ... is missing`); every other list guarded; menu capped at Discord's 25 options; wallet options answer "src/wallets.js on the server is outdated" instead of crashing. NEW `src/buildCheck.js`: checks the exports of wallets.js, claims.js, guilds.js, setup.js; outdated files are named in the startup log, the first lines of /setup and the /status footer.
- Problem 2 (cannot see the live log from here): code is correct (27 global commands incl. /wallet, valid JSON, registered by the bot at every start). Possible causes: an old `src/commands/wallet.js` / failed global step / CLIENT_ID of another application / Discord cache / Integrations override. Fix: `src/deploy-commands.js` registers for the LOGGED-IN bot's own application (client.application.id; warns when CLIENT_ID differs), logs the application id, bot name, the full list and "/wallet included / NOT included"; script mode now prints the target bot first, `--check` (read-only) and `--global-only`. Not run by Claude (owner says yes first).
- Problem 3: panel logic (src/wallets.js) unchanged and verified by tests through the real interaction router; it fails live only because of the old wallets.js.
- Problem 4 fix: NEW `src/claims.js` + NEW `supabase/migration_event_claims.sql` (table event_claims, functions claim_event / release_claim / prune_event_claims; tested on PGlite 0.2.17: runs twice, one winner of 20 concurrent claims, leases renew / take over / release, prune). Active / standby: only the copy holding the 30 s lease `instance:active` handles events and runs timers / startup steps (`src/index.js` startActive); a new copy waits in standby and takes over ~2 s after the old one's SIGTERM (client.destroy() FIRST, then the lease is released). Per-event claims: `msg:<id>` (events/messageCreate.js), `int:<id>` (events/interactionCreate.js), `join:<guild>:<user>:<joined>` (events/guildMemberAdd.js), leases `giveaway-end:<id>` (giveaway.js finish) and `raffle-end:<id>` (raffle.js finish). Without the SQL: everything works exactly as before (fail-open, one log line, /status footer says protection off).
- Backup: `backups/before-wallet-v3/` (src, supabase, tests). WARNING: robocopy copied `supabase/.env` into it despite the exclude; deleting it (and the old copies in before-home-setup, before-home-setup-2, before-wallet-v2) was blocked by Claude Code's permission check -> the owner deletes those 4 copies by hand (backups/ is in .gitignore, never uploaded). Old deploy-pack (wallet-v2) moved to `backups/deploy-pack-wallet-v2/`.
- Tests: NEW `tests/claims.test.js` 12 pass; `tests/wallets.test.js` 34 pass (+5: /setup home + customer with / without wallet settings, the live crash with an old wallets.js, per-server saving, roles per button incl. all three / none, one interaction twice = once; harness: unique interaction ids, background refresh settles before reset); `tests/deploy-commands.test.js` 10 pass (+3); `tests/home-setup.test.js` marker. `npm test` exit 0; shop 15, boss-gate 31, rumble-order 24, rumble-guild 4. qa.test.js NOT run.
- deploy-pack/ = EVERY file changed since raffle-v1 (wallet-v1 + v2 + v3). SQL order: migration_wallets.sql -> migration_wallets_v2.sql -> migration_event_claims.sql (test project first).
- Exact next action for Claude: WAIT for the owner's test. Do not run `npm run deploy` until the owner says yes.

## New feature (2026-12-07): Wallet Submission — BUILT, WAITING FOR MY TEST (build "wallet-v1")

- Owner asked for a separate "Wallet Submission" module (every server, per guild), same hard rules as the raffle: nothing else changes, no .env touched, no live DB; SQL in a new migration file the owner runs on the TEST project first.
- NEW `supabase/migration_wallets.sql` (NOT run by Claude): tables `wallet_settings` (status open/closed, deadline, log_mode full/short, panel channel/message), `wallet_roles` (role -> list label + priority, pk guild+role), `wallet_submissions` (unique (guild_id, user_id) + unique (guild_id, wallet)), RLS on, indexes; function `wallet_submit` (open + deadline check, duplicate wallet check, insert or update, one transaction; a unique_violation race returns `taken`). Idempotent; nothing existing is changed.
- NEW `src/wallets.js`: address check (trim, base58, 32-44 chars, decodes to 32 bytes; 12+ words = seed phrase, 45+ base58 / 64+ hex / `[n,n,...]` = private key: refused with a "never share" warning, never stored or logged; EVM address = clear message), role eligibility (highest priority wins; @everyone can be a list), panel embed + persistent buttons `wl:submit` / `wl:mine` + modal `wl:modal` (state read from the database on every press, so it survives restarts), per-member 3 s rate limit, bots ignored, submission log line (wallet log channel, else the private logs channel; full or shortened address), admin/error logs ONLY to the logs channel, CSV export (columns in ONE constant `CSV_COLUMNS` + `CSV_COLUMN_DEFS`; formula guard for = + - @ tab CR; quotes/commas/newlines escaped; paginated 1,000 rows at a time; eligibility re-checked at export via member fetch: lost role / left = skipped unless `include_ineligible`).
- NEW `src/commands/wallet.js`: `/wallet panel | open [deadline] | close | remove | check | stats | export [list] [wallet_only] [header] [include_ineligible] | logmode | roles add|remove|list` (Manage Server or OWNER_ID).
- Changed: `src/config.js` (optional `WALLET_CHANNEL_ID`, `WALLET_LOG_CHANNEL_ID` home fallback; feature `wallets: 'premium'`), `src/guilds.js` (channel keys `wallet`, `walletLog`, home + customer), `src/plans.js` (command, `wl:` components, name), `src/setup.js` (auto channels "wallet-submit" members read-only and "wallet-log" private, reused by name; added to the HΛVØCZ "Create missing channels" button; SETUP_VERSION NOT raised, so existing customer servers only get them when an admin runs /setup), `src/commands/setup.js` (two pickers + public-log warning), `src/commands/status.js`, `src/commands/help.js`, `src/events/interactionCreate.js` (`wl:` route after the feature lock), `src/aboutVexo.js` (feature line, channel names), `src/build.js` BUILD "wallet-v1", `.env.example`, `package.json`.
- Tests: NEW `tests/wallets.test.js` 27 pass. Updated: `tests/multiserver.test.js` (+ `wallets: false`), `tests/home-setup.test.js` (build marker; button now creates 5 channels), `tests/setup-channels.test.js` (retry also makes the 2 wallet channels), `tests/unprompted-qa.test.js` (feature name). `npm test` all pass; shop 15, boss-gate 31, rumble-order 24, rumble-guild 4 pass. qa.test.js NOT run (real AI calls).
- deploy-pack/ = wallet files only. The previous pack (raffle-v1, = the code before this change) moved to backups/deploy-pack-raffle-v1.
- Not known yet: launchmynft's exact CSV template -> change `CSV_COLUMNS` in `src/wallets.js` after the owner checks it.
- Exact next action for Claude: WAIT for the owner's test. Fix only what the owner reports.

## Follow-up (2026-12-07): Wallet Submission v2 — BUILT, WAITING FOR MY TEST (build "wallet-v2")

- Owner report: `/wallet` does not show in Discord for the LIVE bot (after a Render restart), while /setup already shows the wallet channels. Owner wants the whole feature to work WITHOUT slash commands, with one button per list (OG / WL / Free Mint), strict role rules, automatic panels and an admin panel.
- Investigation (read-only): `/wallet` IS in the global list (27 global incl. wallet + 1 home `/admin`), its JSON passes Discord's limits, the bot registers commands by itself at every start (`src/index.js` -> `src/deploy-commands.js`; `npm run deploy` does the same by hand, using the local `.env`). `/wallet` has `default_member_permissions` = Manage Server (hidden for members without it). No feature gate hides commands. Most likely: `src/commands/wallet.js` was not uploaded to GitHub (the startup line "N slash command module(s) loaded" shows 28 with it, 27 without), or the global step failed (startup line `[commands] global: ...`), or a Server Settings > Integrations > Vexo override, or the Discord app cache (Ctrl+R). Not run: any registration (owner must say yes first).
- Backup: `backups/before-wallet-v2/` (src, supabase, tests; no .env, checked). Old deploy-pack (wallet-v1) moved to `backups/deploy-pack-wallet-v1/`.
- NEW `supabase/migration_wallets_v2.sql` (NOT run by Claude; after migration_wallets.sql): `wallet_list_key()` (same rule as `listKey()` in src/wallets.js), column `list_key` on wallet_roles + wallet_submissions (backfilled from the saved list name; trigger fills it when old code saves without it), new unique (guild_id, user_id, list_key) + (guild_id, list_key, wallet) added FIRST, then the old (guild_id, user_id) + (guild_id, wallet) rules dropped (no row deleted), `admin_panel_channel_id/message_id` on wallet_settings, NEW function `wallet_submit_list`, old `wallet_submit` now forwards to it (wallet-v1 code keeps working, so: SQL first, then code).
- `src/wallets.js` rewritten: lists = roles grouped by list_key (built-ins OG `og`, WL `wl`, Free Mint `freemint` first); member panel = one "Submit <list> Wallet" button per list with a role (`wl:s:<key>`, modal `wl:m:<key>`) + "My wallets"; role checked on the button AND on the modal; one wallet per member per list; wallet unique per list; admin panel (`wl:a:x:<key>`, `wl:a:x:*`, `wl:a:open` -> deadline modal `wl:a:om`, `wl:a:close`, `wl:a:stats`, `wl:a:log`, `wl:a:ref`) in the wallet log channel (else logs channel; never the submit channel), admins = Manage Server or OWNER_ID; exports = ephemeral full CSV + wallet-only CSV (`CSV_COLUMNS`, `CSV_WALLET_ONLY_COLUMNS`), lost role / left = excluded and counted; `ensurePanels()` edits the saved message, posts again only when Discord says it is gone (code 10008), one at a time per server (lock), moves the panel when the channel changes (old one deleted); `startupPanels()` at bot start for servers that have a wallet channel AND (a saved panel or a list role); old v1 `wl:submit` button works for a member on exactly one list.
- `src/commands/setup.js`: menu + "Wallet list role: OG / WL / Free Mint Access" (role pickers `setup:wrole:<key>`, none = list removed, same role for two lists refused, bot roles refused) + "Post / refresh the wallet panels"; panels posted when a wallet channel is chosen, created by "Create missing channels" (HΛVØCZ) or by the customer auto setup in /setup; summary line "Wallet list roles: ...". Locked servers: these options answer with the premium text.
- `src/commands/wallet.js` kept (optional): per-list check / remove [list] / export, panel = ensurePanels. `src/index.js`: startup step "wallet panels check". `src/commands/help.js`: wallet lines. `src/build.js` BUILD "wallet-v2".
- Tests: `tests/wallets.test.js` rewritten (29 pass); `tests/home-setup.test.js` build marker. `npm test` all pass; shop 15, boss-gate 31, rumble-order 24, rumble-guild 4 pass. qa.test.js NOT run (real AI calls).
- deploy-pack/ = only the wallet-v2 files.
- Exact next action for Claude: WAIT for the owner's test. Do not run `npm run deploy` until the owner says yes.

## New feature (2026-11-17): Points Raffle — BUILT, WAITING FOR MY TEST (build "raffle-v1")

- Owner asked for a separate "Points Raffle" module (every server, per-guild points), with hard rules: nothing else changes, no .env touched, no live DB; SQL in a new migration file the owner runs on the TEST project first.
- NEW `supabase/migration_raffle.sql` (NOT run by Claude): tables `raffles`, `raffle_entries` (RLS on, indexes) + functions `raffle_join` (checks + points deduction + ticket in one transaction, raffle row and member points row locked `for update`), `raffle_cancel` (open only; refunds exactly `points_spent` once, `refunded` flag), `raffle_close` (open -> ended, only once, same row lock). Idempotent; nothing existing is changed. Checked offline on a real in-memory Postgres (PGlite 0.2.17, in the scratchpad, not in the project): ran twice, every function and constraint OK.
- NEW `src/raffle.js`: create (validation: cost 0..1,000,000, winners 1..20, max per member 1..100, total cap 1..100,000 and >= winners, 1 min..30 days, image = PNG/JPG/GIF/WEBP max 8 MB re-uploaded on the message; max 10 open per server), box with Join (+ Buy more tickets when max > 1, quantity menu `rf:qty`), live count edits (max 1 per 5 s), per-member rate limit (2 s + one at a time), bots ignored, weighted secure draw (crypto.randomInt, no duplicate winner, min(winners, entrants)), announce in the raffle channel (winners pinged, prize picture from the box), DM winners (closed DMs listed in the log), timer every 10 s + at startup (open + due, and ended-but-not-settled resume; `winner_ids` null = not drawn yet, so a restart never draws twice), cancel + refund. Logs ONLY to the server's logs channel (created / ended / cancelled / errors).
- NEW `src/commands/raffle.js`: `/raffle create | end | cancel | list` (Manage Server, the server's boss, or OWNER_ID).
- Changed: `src/config.js` (`RAFFLE_CHANNEL_ID` home fallback, feature `raffle: 'premium'` = same plan as points), `src/plans.js` (command, `rf:` components, name), `src/guilds.js` (raffle channel key, home + customer), `src/setup.js` (auto channel "raffle", members read-only, reused by name; SETUP_VERSION 3 so existing customer servers get it once at the next start; NOT added to the HΛVØCZ "Create missing channels" button), `src/commands/setup.js` (Raffle channel picker), `src/commands/status.js` (raffle line), `src/commands/help.js`, `src/events/interactionCreate.js` (`rf:` route after the feature lock), `src/index.js` (start / stop timer), `src/aboutVexo.js` (feature line; the test requires every feature), `src/unprompted.js` (raffle channel added to the "never chat here" list, by id), `src/build.js` BUILD "raffle-v1", `.env.example`, `package.json` (`npm run test:raffle`).
- Tests: NEW `tests/raffle.test.js` 31 pass (atomic concurrent buys, not enough points, per-member + total caps, weighted draw, cancel refund once, cancel vs draw race, restart exactly once + resume same winners, per-guild isolation, channel not set, other server's channel refused, shop channel never used, missing permissions, free plan locked / home on, deleted message / channel). Updated: `tests/multiserver.test.js` (feature list + `raffle: false`), `tests/home-setup.test.js` (build marker), `tests/unprompted-qa.test.js` (feature name). `npm test` all pass; shop 15, boss-gate 31, rumble-order 24, rumble-guild 4 pass; syntax clean. Note: `tests/qa.test.js` (not in npm test) was run once by mistake: it makes real OpenAI calls; 2 AI-wording checks failed there (not related to raffles).
- deploy-pack/ = raffle files only. The previous pack (unprompted-qa-fix-v2) moved to backups/deploy-pack-unprompted-qa-fix-v2.
- SQL: `supabase/migration_raffle.sql` (after migration_multiserver.sql). Render: optional `RAFFLE_CHANNEL_ID` (HΛVØCZ only).
- Exact next action for Claude: WAIT for the owner's test. Fix only what the owner reports.

## Follow-up (2026-11-17): many real questions got no answer — BUILT, WAITING FOR MY TEST (build "unprompted-qa-fix-v2")

- Owner's test (test bot, #general, no mention): "Degods er floor koto?" OK (owner confirmed exact matches for DeGods / Decentric are correct: resolver + floor fetch for exact names NOT changed). Failing: "Solblokessociey er floor koto?" (typo), "Degods nft floor?" / "Degods nft er flooe koto?" (old persona "Boss, I'm still in the dark..."), "Wen mint?" (nothing), "What's eth price now?" (only ⏳), many others. Log: "QA_PER_HOUR rate limit" repeated.
- Causes (traced in code):
  1. QA_PER_HOUR (`src/ratelimit.js`, default 10 per member per hour) was applied to EVERY answer: AI chat, routed answers (`replies.answerRouted`) AND project answers (`converse`); it counted at the check, before anything was sent (silent / failed answers counted too). A tester asking 10+ questions in an hour -> everything silent. Main cause.
  2. v1 unprompted limits: 60 s per channel, 120 s per member, 12 per channel per hour -> most test questions in a row were dropped silently.
  3. Every unprompted question needed the AI router (`classify`); clear questions could be judged "not for Vexo", and project answers went through the persona with silentIfCasual -> NO_REPLY = silence ("Wen mint?": router said project, then QA_PER_HOUR or NO_REPLY -> the log "unprompted question: AI stayed silent").
  4. The Ask channel (`settings.channels.ask`) never used the router (`addr.any ? classifyAddressed : null`): a price question there went to the old persona; over QA_PER_HOUR the persona path reacts ⏳ in #ask (`replies.converse`). That is the ⏳ on "What's eth price now?" (the test channel is the Ask channel for that bot).
  5. Boss messages to Vexo (mention / Discord reply / "vexo, ...") always went to the persona (`bossMessage` -> converse(isBoss)): "Degods nft floor?" as a reply to Vexo -> "Boss, I'm still in the dark". Un-addressed boss messages are ignored by the boss gate (unchanged, by design).
  6. Floor words needed the AI router to extract the name; typos ("flooe") and no-"?" forms ("degods floor") failed the question check.
- Fix:
  - `src/unprompted.js`: deterministic intents first (`detectIntent`: nft_floor incl. typos flooe / flor / floo, "<name> floor", "floor of <name>"; price = coin + price words / short coin question / "$TICKER"; market = coin or market + forecast / why up-down; vexo = isAboutVexo; project = mint / wl / whitelist / roadmap / supply / presale / reveal / launch / lore / team / utility / website / snapshot). The AI router only for unclear messages. New limits `answerLimit` (HOME: none; customers: member 5 s, channel 200 / h, server 500 / h, only SENT answers count), `classifierLimit` (customers 300 / channel / h), `limitNotice` (one ⏳ per member per minute, never a silent drop), never the same message twice. classifyAddressed now also for the Ask channel and (marketOnly) for the boss.
  - NEW `src/nftNames.js`: Magic Eden's public collection list (`/v2/collections?offset&limit=500`, no key, ~30,500 collections, ~2.5 min to load at 1 page / 1.2 s) loaded in the background on the first floor question, refreshed daily, memory only. Typo -> confident match (says which collection it used) or "Did you mean A or B?". Only used after the exact lookup fails.
  - `src/marketAnswers.js`: `collectionNameOf` (name from the question), floorAnswer uses the typo help after a not-found; exact path unchanged.
  - `src/replies.js`: answerRouted uses the routed limits (never QA_PER_HOUR), counts only sent answers, logs "answered (...)" / the exact blocking rule with value + limit; routed project questions are never silent (`mustAnswer`: NO_REPLY -> "No mint date has been announced yet, so it's not in my knowledge..." / "That's not in my knowledge yet..."); the Ask channel and boss live-data questions are routed.
  - `src/ratelimit.js`: HOME has no QA_PER_HOUR; `qaUsed` for log lines. `src/config.js`: QA_PER_HOUR default 10 -> 30 (casual chat only, customer servers; a value set on Render still wins); `unprompted` = userCooldownSec 5, channelMaxPerHour 200, guildMaxPerHour 500, classifierMaxPerChannelPerHour 300 (channelCooldownSec removed).
  - `src/build.js` BUILD "unprompted-qa-fix-v2"; `tests/home-setup.test.js` marker.
- Tests: `tests/unprompted-qa.test.js` 49 pass (all exact sentences, Wen mint with / without knowledge, typo + "did you mean", boss reply floor, home 30 in a row with QA_PER_HOUR = 2, customer limits + ⏳ once, routed answers not in the QA bucket, log lines name the rule). `npm test` exit 0 (prompt snapshot identical); boss-gate, rumble-guild, rumble-order pass.
- Live check 2026-11-17 (no .env, DB stubbed): DeGods floor 3.03 SOL / 479 listed; ETH $1,825.39; "Solblokessociey" -> Sol Blokes Society 0.195 SOL (list loaded in 159 s, 30,498 collections). DeGods itself is not in Magic Eden's public list (its exact lookup works).
- deploy-pack/ = v1 + v2 files together (one upload covers both). v1-only pack kept in backups/deploy-pack-unprompted-qa-fix-v1. SQL: none. .env: none (optional: QA_PER_HOUR on Render).

## Fix (2026-11-17): unprompted Q&A + "about Vexo" + web3 / market answers — BUILT, WAITING FOR MY TEST (build "unprompted-qa-fix-v1")

- Owner: Vexo used to answer project questions in normal chat without a mention; now only when mentioned (HΛVØCZ and customer servers). Also: answer questions about Vexo itself (features, updates, roadmap, trial / premium, setup), mention or not. This answers Q2 ("unmentioned-question fix").
- Round 2 (same day, same build name): the owner extended it: web3 + general questions (Tavily search when current info is needed), live crypto prices (Binance), Solana NFT floors (Magic Eden), "which NFT can grow" and market analysis (live data + AI explanation + "This is only a possibility, not a certainty. Not financial advice."), always English, same channel, a cheap prefilter + one small AI router call, limits as config constants. DONE:
  - NEW `src/unprompted.js` (rewritten): prefilter (plan aiChat + knowledgeQa; allowed channel incl. channel names with log / rumble / guess / giveaway / radar / marketplace / control; not a reply to / mention of a member; English + Banglish + Bangla question words; information-seeking topic or shape; two members in a back-and-forth + "you / bro / tumi" = silent) -> limits -> ONE router call (JSON: should_answer, topic project | vexo | price | nft_floor | nft_pick | market | web3 | general, coins, collections, prediction, needs_search). Mentions of Vexo: only a question with crypto / web3 words goes through the router (classifyAddressed); everything else unchanged.
  - NEW `src/marketAnswers.js`: Binance ticker (SOL falls back to the existing CoinGecko backup in web3/market.js), daily candles (7d change, 7d / 30d range), alternative.me Fear & Greed, Magic Eden collection stats (name -> symbol variants or a Magic Eden link; not found / several matches -> asks which), this server's approved NFT Radar projects (READ-ONLY). Prices and floors: no AI. Picks / market: AI explains, every $ / decimal number must be a real one, else a plain code summary. Prediction line on forecasts only.
  - NEW `src/webAnswers.js`: web3 / general answers; Tavily via web3/research.js with its own daily budget (8) and never NFT Radar's last 15 searches; no key / budget used -> polite "can't search the web right now".
  - `src/config.js`: new block `unprompted` (channelCooldownSec 60, userCooldownSec 120, channelMaxPerHour 12, classifierMaxPerChannelPerHour 40, webSearchesPerDay 8, webSearchReserve 15, liveDataCacheSec 45). No .env.
  - `src/replies.js`: answerRouted() + the two hooks (b2 and the mention check). Not-in-knowledge project question: the normal short "don't know yet" line (the round-1 `silentIfUnknown` was removed again from ai.js).
  - Live check 2026-11-17 (no key, from the laptop): Binance prices OK; Magic Eden `/v2/collections/{symbol}/stats` OK without a key (floor, listed, 24h average price, 7d volume; an unknown symbol answers 200 with no floor). NOT usable: Magic Eden `/v2/collections/{symbol}` (always 429), `/v2/marketplace/popular_collections` (empty list), no public name search, holders not available, no 24h volume / sales count. Magic Eden rate limit is strict (a few calls per minute). alternative.me Fear & Greed OK.
  - Tests: `tests/unprompted-qa.test.js` rewritten (36 pass). `npm test` all pass, prompt snapshot 12/12 identical; shop, boss-gate, rumble-order, rumble-guild pass; syntax clean.
- Root cause (investigation): there was never a "looks like a question" check in normal chat. Every version (all backups) answers an un-addressed member ONLY in the Q&A channel: `src/replies.js:238` `if (isAsk || addr.any)`, `isAsk` = message in `settings.channels.ask`. HΛVØCZ got unprompted answers only because ASK_CHANNEL_ID was its chat channel (#open-floor, see the comment in replies.js bossMessage). Since the home /setup work (`src/guilds.js:92`, `{ ...homeEnvChannels(), ...homeChosen(row) }`) a /setup "Ask channel" choice overrides ASK_CHANNEL_ID, so choosing another channel there (or ASK_CHANNEL_ID missing on Render) silently ends unprompted answers in the chat channel. Customer servers: `otherSettings().channels.ask` is '' unless chosen in /setup and auto setup never creates one -> mention only, always. Not the cause: plans.hasFeature (home always true), Message Content intent, ratelimit keys (per guild:user, fine), knowledge lookup (per guild, home falls back to knowledge.md). Not checked: the live DB / Render env (not allowed).
- Fix: NEW `src/unprompted.js` (cheap checks: Knowledge Q&A plan, allowed chat channel, not talking to someone else, question shape + project / Vexo topic, 15 s per-channel cooldown) -> one AI call with silentIfCasual (casual = silence) and new `silentIfUnknown` (not in knowledge = silence, still recorded for the boss). NEW `src/aboutVexo.js` (global ABOUT VEXO block from config.features + PLANNED list from this file's phases 5-15; `isAboutVexo`). `src/ai.js`: options `aboutVexo`, `silentIfUnknown` (off = prompt unchanged; snapshot 12/12 identical). `src/replies.js`: step b2 (unprompted) before offline chat; aboutVexo flag on every conversation; ⏳ on creator-question limit only in #ask. `src/build.js` BUILD "unprompted-qa-fix-v1".
- Never answers unprompted in: control, logs (and any channel named *log*), shop, purchase logs, receipts, rumble, giveaways, SOL / NFT Radar, assistant, X posts, welcome, rules, tickets, EXCLUDED_CHANNEL_IDS; only CHAT_CHANNEL_IDS when set (HΛVØCZ). Bots never. Boss gate unchanged. Free-plan servers: silent, zero AI calls.
- Tests (round 1): NEW `tests/unprompted-qa.test.js` added to `npm test` + `npm run test:unprompted`; `tests/home-setup.test.js` build marker.
- deploy-pack/ = this fix only (round 1 + 2 together) (old rumble-guild-fix-v1 pack moved to backups/deploy-pack-rumble-guild-fix-v1). SQL: none. .env: none.

## Extra request 4 (2026-11-15): one /setup for every server — BUILT, WAITING FOR MY TEST (not deployed; build "setup-unified-v1")

- Owner: HΛVØCZ still shows the old refusal. Proof: that text exists only in backups/before-home-setup/src/commands/setup.js:62 (old `if (guilds.isHome(interaction)) return interaction.reply(...)`); the current code has no such branch -> the live bot runs an old upload.
- New rule: the SAME /setup options in every server; only allowed differences: .env fallback in HΛVØCZ and the "Create missing channels" button there (no automatic creation). BUILD = "setup-unified-v1" (startup, first line of /setup, /status footer). deploy-pack/ with files new/changed since backups/before-home-setup-2/.
- Plan: U.1 one channel list for all servers (+ welcome and ask for customer servers: otherSettings + per-server welcome in events/guildMemberAdd.js); U.2 boss + ticket text also in HΛVØCZ (/setup first, then BOSS_USER_ID / old wording; bossCover + setup.js use settings boss); U.3 build marker; U.4 /status welcome + ask lines everywhere; U.5 tests; U.6 deploy-pack.
- U.1 DONE: src/guilds.js (customer servers: welcome + ask from /setup; HΛVØCZ: assistant in HOME_CHANNEL_KEYS); src/events/guildMemberAdd.js rewritten (welcomes per server, own bulk counter per server, no welcome channel = no welcome).
- U.2 DONE: src/commands/setup.js rewritten: ONE channel list + role + sources + boss + ticket for every server; HΛVØCZ only adds .env fallback ("choose none") and the Create button; build line first. src/guilds.js: HΛVØCZ boss = guilds.boss_user_id (/setup) else BOSS_USER_ID; ticket text = chosen text else the usual HΛVØCZ ticket button. src/bossCover.js + src/setup.js read the boss from settings.
- U.3 DONE: src/build.js BUILD = "setup-unified-v1" (startup "Logged in as ... build:", first line of every /setup reply, /status footer). src/commands/status.js: Welcome, Ask and Get Vexo Assistant lines in every server.
- U.4 DONE: tests/home-setup.test.js (18 pass: same menu in HΛVØCZ and a customer server, build line first, HΛVØCZ boss / ticket from /setup with fallback, welcome + ask in a customer server). Syntax 102 files OK; `npm test` all pass; shop 15, boss-gate 31, rumble-order 24. Search for the old refusal text (excl. backups, node_modules, .env): 0 matches (only in backups/before-home-setup/src/commands/setup.js:62 and :82).
- U.5 DONE: .gitignore + `deploy-pack/`. deploy-pack/ = 28 files new/changed since backups/before-home-setup-2 (src 20, tests 4, .env.example, .gitignore, README.md, docs/VEXO_UPGRADE_PROGRESS.md). package.json / package-lock.json unchanged. Nothing to delete on GitHub. WARNING: round-1 files (before that backup, never deployed) are NOT in the pack: src/ai.js, learn.js, automod.js, offlineChat.js, commands/knowledge.js, commands/nftradar.js, commands/solradar.js, tasks/scheduler.js, package.json.
- Other HΛVØCZ differences kept on purpose (none blocks a /setup channel): no automatic channels (setup.js), .env fallback (guilds.js), plan "home" = every feature, no AI limit (plans.js), scam protection off by default (scam.js), knowledge.md + separate source sheet (ai.js, learn.js), /knowledge refresh / clear off, /admin only there, personality lines. Fixed: welcomes were home-only (events/guildMemberAdd.js) -> per server.
- RESULT: BUILT, WAITING FOR MY TEST. Not deployed. SQL: none. Render: LOGS_CHANNEL_ID (from request 3).

## Extra request 3 (2026-11-15): finish + prove + build marker — BUILT, WAITING FOR MY TEST (not deployed)

- Owner: only marketplace content may use REDEEM_LOGS_CHANNEL_ID; add BUILD = "home-setup-v2" (startup log + bottom of /status); prove with searches; upload list vs backups/before-home-setup-2; no deploy.
- Findings: round 2 code was complete (R.1-R.5). Still wrong: (a) HΛVØCZ feature logs used REDEEM_LOGS_CHANNEL_ID as .env fallback -> replace by a NEW variable LOGS_CHANNEL_ID (decision Q5); (b) /setup panel showed the raw .env logs id (could show the shop) -> use getFeatureChannel; (c) README line + nftRadar.js comment still said "else REDEEM_LOGS / control".
- Steps: B.1 LOGS_CHANNEL_ID (config.js, guilds.js, .env.example, setup panel, status label) · B.2 build marker (src/build.js, index.js, commands/status.js) · B.3 texts (README, nftRadar.js comment) · B.4 tests · B.5 upload list.
- B.1 DONE: `LOGS_CHANNEL_ID` in src/config.js (config.channels.logs), src/guilds.js (home logs .env fallback = LOGS_CHANNEL_ID; REDEEM_LOGS no longer used for feature logs), .env.example, src/commands/setup.js (panel uses getFeatureChannel for every line + logs hint), src/commands/status.js label, src/nftRadar.js comment.
- B.2 DONE: new src/build.js (BUILD = "home-setup-v2"); src/index.js prints "Logged in as <tag> build: home-setup-v2"; src/commands/status.js footer "build: home-setup-v2".
- B.3 DONE: README (logs rule, button, build marker), nftRadar.js comment.
- B.4 DONE: tests giveaway / solradar / nftradar get LOGS_CHANNEL_ID in their fake env; home-setup: separate purchase-log channel, tests for "never REDEEM_LOGS / control / shop", "purchase records are the only REDEEM_LOGS user", build marker in /status (16 pass). marketplace.js: sendLog exposed on `_test` only. Syntax check 102 files OK; `npm test` all pass; shop 15, boss-gate 31, rumble-order 24.
- Proof searches (excl. backups, node_modules, .env): the old refusal text = 0 matches (one history line in this file reworded). REDEEM_LOGS_CHANNEL_ID in code only in config.js (purchase records) + comments / hints; `redeemLogs` is sent to only by marketplace.js (purchase log + ticket transcript). logsChannelId = getFeatureChannel(x, 'logs') everywhere.
- B.5 DONE: upload list. vs backups/before-home-setup-2: NEW src/build.js, src/notices.js; CHANGED src/ bossCover, config, giveaway, guilds, index, marketplace, nftRadar, scam, setup, solRadar, xDrop; src/commands/ guess, setup, status; src/events/guildMemberAdd; src/jobs/daily; src/tasks/control, rumbleRoyale; tests/ giveaway, home-setup, nftradar, solradar; root .env.example, README.md; docs/VEXO_UPGRADE_PROGRESS.md. package.json / package-lock.json NOT changed since that backup. Nothing to delete on GitHub. WARNING: round 1 (before that backup) was never deployed either: also needed src/ai.js, learn.js, automod.js, offlineChat.js, commands/knowledge.js, commands/nftradar.js, commands/solradar.js, tasks/scheduler.js and package.json -> advice: upload the whole src/ and tests/ folders.
- RESULT: BUILT, WAITING FOR MY TEST. Not deployed. SQL: none. New Render variable: LOGS_CHANNEL_ID (HΛVØCZ private logs channel, NOT the shop). Live: until LOGS_CHANNEL_ID is set or a logs channel is chosen in /setup, HΛVØCZ feature logs are not sent (purchase records unchanged).

## Extra request 2 (2026-11-14): home channels, round 2 — BUILT (R.1-R.5 done), WAITING FOR MY TEST

- Owner still sees the old "home server, no setup" refusal + "SOL_RADAR_CHANNEL_ID is empty" + a "SOL Radar settings" log in the shop: these texts exist only in the OLD code (backups/before-home-setup); the new files were not deployed. Root cause of the shop log: old code sent HΛVØCZ feature logs to `logs || REDEEM_LOGS_CHANNEL_ID`, and home `logs` was always empty, so REDEEM_LOGS_CHANNEL_ID (which must point at the shop channel) got them.
- New rules from the owner: one `getFeatureChannel(guildId, feature)`; a feature with no channel never falls back to another channel (logs: no control fallback any more), skips, /status "not set", boss told once in vexo-logs; Create button makes only sol-radar, nft-radar, giveaways and replies with links; tests: no-channel posts nowhere, nothing but shop content reaches the shop, home /setup saves + reads, button no duplicate.
- R.1 DONE: backup `backups/before-home-setup-2/` (no .env).
- R.2 DONE: `src/guilds.js` `getFeatureChannel(x, feature)` (/setup, else .env for HΛVØCZ, else ''; never the shop for non-shop features); `logsChannelId` = logs only (no control fallback); HΛVØCZ logs .env fallback = REDEEM_LOGS_CHANNEL_ID unless it is the shop. Features switched to it: rumbleRoyale.js, xDrop.js, jobs/daily.js, commands/guess.js, tasks/control.js, giveaway.js, solRadar.js, nftRadar.js, events/guildMemberAdd.js, bossCover.js (ticket / control). scam.js: logs only (control fallback removed).
- R.3 DONE: new `src/notices.js` (missing channel told once in logs, remembered in settings.channelNotices); called from solRadar.js tick and nftRadar.js tick.
- R.4 DONE: `src/setup.js` HOME_CREATE_KEYS = solRadar, nftRadar, giveaway (+ ids for links, existing channels never changed); `src/commands/setup.js` reply with links + texts; `src/commands/status.js` every line via getFeatureChannel ("not set" = feature posts nothing), logs "from .env (REDEEM_LOGS_CHANNEL_ID)".
- R.5 DONE: /setup refuses the shop channel for every non-shop feature; giveaway start refuses the shop channel. tests/home-setup.test.js updated + new tests (15 pass); tests/solradar.test.js: one test updated (no channel -> one note in logs, not zero messages). `npm test` all pass; shop 15, boss-gate 31, rumble-order 24. No direct env channel reads outside config.js / guilds.js.
- RESULT: BUILT, WAITING FOR MY TEST. Not deployed. SQL: none. New Render variables: none. Files since `backups/before-home-setup/`: 25 src files (incl. new src/notices.js) + tests/home-setup.test.js (new) + tests/solradar.test.js + package.json + README.md.

## Extra request (2026-11-14): /setup in the home server (HΛVØCZ) — BUILT, WAITING FOR MY TEST (owner wrote "ok" = all 3 recommendations: separate home source sheet; logs order logs > REDEEM_LOGS > control, never marketplace; purchase logs stay on REDEEM_LOGS)

- H.1 DONE: backup `backups/before-home-setup/` (src, supabase, tests; no .env).
- H.2 DONE: `src/guilds.js` (HOME_CHANNEL_KEYS, homeEnvChannels, homeChosen, homeChannelSources, pingRoleId + knowledgeSources from /setup, `logsChannelId()` helper).
- H.3 DONE: log routing through `guilds.logsChannelId()` in solRadar.js, nftRadar.js, giveaway.js, automod.js, scam.js, commands/solradar.js, commands/nftradar.js; "X_CHANNEL_ID is empty" texts now also say "/setup" (solRadar, nftRadar, giveaway, guess).
- H.4 DONE: bossCover.js (control), offlineChat.js (excluded channels, + logs), events/guildMemberAdd.js (welcome), index.js (marketplace sync check), tasks/scheduler.js (warnings) now read `guilds.settings(home)`.
- H.5 DONE: `src/setup.js` (HOME_CREATE_KEYS, `missingHome()`, `createMissingHome()` button-only, reuse by name, saves as /setup choice; onChannelDelete also clears a deleted home /setup choice -> falls back to .env).
- H.6 DONE: `src/commands/setup.js` (home panel with (/setup)/(.env) per channel, welcome + ask, "choose none" = back to .env, Create missing channels button, boss / ticket text hidden in home, logs != marketplace check, boss or Manage Server).
- H.7 DONE: `src/learn.js` (home absorbs into `settings.sourceKnowledge`, never guilds.knowledge; home allowed in readHistory / onMessage), `src/ai.js` (home knowledge = main + separate sheet when present), `src/commands/knowledge.js` (view shows home sources; refresh / clear still off in home).
- H.8 DONE: `src/commands/status.js` (home: "from /setup" / "from .env" per channel, welcome + ask lines, logs via logsChannelId, field split at 1,024 chars).
- H.9 DONE: all existing tests passed WITHOUT changes; new `tests/home-setup.test.js` (13 pass), added to `npm test` + `npm run test:home`. `npm test` all pass; shop 15, boss-gate 31, rumble-order 24. README section added.
- RESULT: WAITING FOR MY TEST in HΛVØCZ. SQL: none. New .env: none. Note: Discord shows /setup only to members with Manage Server (command default); a boss without Manage Server needs it allowed in Server Settings > Integrations.

- Owner wants: /setup works in HΛVØCZ (channel pickers for control, logs, marketplace, rumble, number guess, x-posts, giveaways, nft-radar, sol-radar, welcome, ask, knowledge sources; game ping role), saved in the home guilds row; a "Create missing channels" button (only on press, never automatic, no duplicates); priority = /setup value first, then .env; /status shows the source of each channel; everything else about HΛVØCZ unchanged; feature logs to the logs channel, never the shop; /setup for boss or Manage Server.
- Findings: home channels come from `guilds.homeSettings()` (= .env). Home "logs" is empty, so feature logs fall back to REDEEM_LOGS_CHANNEL_ID (the purchase log). No code sends feature logs to the marketplace channel: if they appeared in the shop, REDEEM_LOGS_CHANNEL_ID probably points to the shop channel. A few files read .env channels directly (bossCover, offlineChat, guildMemberAdd welcome, index marketplace sync, scheduler warnings). HΛVØCZ knowledge = its guilds.knowledge (knowledge.md, 4,992 chars); learn.js would merge/cap that sheet (6,000) if home used source channels -> plan keeps source learning in a SEPARATE sheet (settings JSON) so the curated sheet is never rewritten.
- Plan: no SQL (settings JSON in the existing home guilds row). Files: guilds.js, commands/setup.js, setup.js (home create button), commands/status.js, learn.js + ai.js (separate home source sheet), bossCover.js, offlineChat.js, events/guildMemberAdd.js, index.js, tasks/scheduler.js (warnings), one-line log-channel helper in solRadar.js, nftRadar.js, giveaway.js, automod.js, scam.js, commands/solradar.js, commands/nftradar.js; wording of "X_CHANNEL_ID is empty" messages; new tests/home-setup.test.js; README.

## Phase 3 plan (NFT Radar) — accepted by the owner ("ok", 2026-11-14)

- Owner wrote "start building nft radar". Owner's own earlier rule: if nothing is saved, give the plan first (incl. the mint source and whether it is free) and wait for OK before coding. So: plan given, waiting.
- Resume check that day: syntax clean, `npm test` all pass. NFT Radar had nothing saved (only the Phase 2 channel).
- Live finding 2026-11-14: Magic Eden's public launchpad list (`api-mainnet.magiceden.dev/v2/launchpad/collections`, no key) answers, newest first, but its newest launch is 2026-02-20. It is NOT a working upcoming-mint feed right now. `MAGICEDEN_API_KEY` is not needed (works without a key) and is dropped from the plan.
- Tavily (official docs, checked 2026-11-14): free plan 1,000 credits a month, no card.
- Sources for candidates (all free): (A) admin adds a project: `/nftradar add <link or name>` (most reliable); (B) Tavily web search, twice a day, AI picks out project names + links; (C) Magic Eden launchpad list once a day (free, currently empty, costs nothing). No scraping of mint-calendar websites.
- Budget: discovery 2 runs/day x 3 searches + research about 3 searches per candidate, at most 5 new candidates a day => well under 1,000 a month. Research is done ONCE per project for all servers; approvals are per server.
- Flow: discover -> research (Tavily) -> one AI call per candidate (facts only from the sources; missing = "Not announced"; links checked with the scam link checker; past mints, no official link or low score are dropped) -> approval request with Approve / Reject in each premium server's vexo-logs (Manage Server or boss, at most 3 a day per server) -> on Approve: spec post format in that server's NFT Radar channel; on Reject: nothing posted. A project is never sent twice to the same server.
- Tables (added to `supabase/migration_radar.sql`): `nft_radar_projects` (one row per project, unique key), `nft_radar_reviews` (guild_id + project_id primary key, status, who decided, message ids).
- New .env: `TAVILY_API_KEY` (required; without it NFT Radar switches off with a log line, everything else works), `NFT_RADAR_TIMES` (optional).
- Planned sub-steps: 3.1 backup `backups/before-phase-3/` · 3.2 SQL · 3.3 `src/web3/research.js` (Tavily) · 3.4 `src/nftRadar.js` (discovery + research + AI) · 3.5 approval buttons + public post (in `src/nftRadar.js`) · 3.6 `src/commands/nftradar.js` · 3.7 small edits: `src/config.js`, `src/plans.js` (`nftRadar: 'premium'`), `src/index.js`, `src/commands/status.js`, `src/commands/help.js`, `.env.example` · 3.8 `tests/nftradar.test.js` + `package.json` · 3.9 run all tests · 3.10 README + report, WAITING FOR MY TEST, STOP.
- Exact next action for Claude: WAIT for the owner's OK on this plan. On OK: start at 3.1.

## STOPPED on 2026-11-14 by the owner's instruction. Do NOT start any phase until the owner says so.

- Result of the market data work: DONE. Live check on 2026-11-14 with no key: CoinGecko answered (price, high, low, change, volume, RSI from 169 hourly points), and with CoinGecko blocked on purpose the Binance backup answered with matching numbers. Syntax check clean; `npm test` all pass (solradar 24, setup-channels 15, giveaway 26, scam 31, multiserver 26, prompt-snapshot and the boss / rumble tests).
- Files changed for it: `src/web3/market.js`, `src/solRadar.js`, `.env.example`, `README.md`, `tests/solradar.test.js`. Before it (the channel fix): `src/setup.js`, `src/index.js`, `tests/setup-channels.test.js`.
- `COINGECKO_API_KEY` is now OPTIONAL. No new SQL. No new .env names.
- Not verified by Claude: a real scheduled post in real Discord and a real AI-written outlook (the owner tests with `/solradar preview` and `/solradar now`).
- 2026-11-14, owner asked again: use the easiest market-data API, test once, change nothing else, then STOP. Answer: already in place, no code changed. Chosen setup = CoinGecko without a key (nothing to obtain), Binance public data as automatic backup, optional `COINGECKO_API_KEY`. Tested once more: the real scheduler code with real CoinGecko data and a pretend channel posted exactly 1 update for a due time and did not repeat it a minute later.
- 2026-11-14, newest owner instruction: SOL Radar must use Binance's free public market data (`https://data-api.binance.vision/api/v3/ticker/price?symbol=SOLUSDT`, no key) as its source; change nothing else; no new env variables; then deploy to Render. Change being made (IN PROGRESS): in `src/web3/market.js` Binance becomes the FIRST source (price from `/ticker/price`, 24h high / low / change from `/ticker/24hr`, hourly history from `/klines`), CoinGecko becomes the backup and still supplies the market-wide volume line when it answers. `src/solRadar.js`: only the volume / footer source wording. `tests/solradar.test.js` updated. Claude cannot deploy to Render (no access; the owner uploads to GitHub).
  - RESULT: DONE and tested on 2026-11-14. Live check: the real scheduler code fetched from `data-api.binance.vision` (and CoinGecko for volume), posted exactly 1 update to a pretend channel, no repeat. Syntax clean; `npm test` all pass (solradar 25, setup-channels 15, giveaway 26, scam 31, multiserver 26, prompt-snapshot, boss / rumble); `shop` 15, `boss-gate` 31, `rumble-order` 24. No new env variable. Files: `src/web3/market.js`, `src/solRadar.js`, `tests/solradar.test.js`, `README.md`, `.env.example`.
  - NOT done: deployment to Render and a real post in Discord (owner's step). STOPPED again.
- Exact next action for Claude: WAIT. On "resume": follow the resume rule, report, and ask which phase the owner wants (next planned: NFT Radar, spec phase 3).

## Owner's instruction on 2026-11-14 — market data connection (details)

- Owner (summary of their message): SOL Radar now shows up in multiple servers. ONLY make the existing SOL Radar fully operational by connecting it to a reliable market-data API (CoinGecko or Binance, whichever fits). Do not add features or change anything else. Then STOP; the remaining work continues later.
- Cause found earlier: `COINGECKO_API_KEY` is empty, and the code switched SOL Radar off without a key.
- Decision (this REPLACES working rule 7 for SOL Radar only, because the owner asked for it to run now): SOL Radar no longer needs a key. `src/web3/market.js` uses CoinGecko (with the key when one is set, without a key otherwise) and falls back to Binance's public market data (SOL/USDT, no key) when CoinGecko does not answer. If BOTH fail, nothing is posted (still never invented numbers).
- Files being changed for this: `src/web3/market.js`, `src/solRadar.js` (source name in the footer, start without a key), `.env.example` (comment), `README.md`, `tests/solradar.test.js`. Nothing else.
- Also finished just before this: the one-time startup channel upgrade (see the next section) — its tests pass (setup-channels 15).

## Problem reported by the owner on 2026-11-14 (phase 4 test) — FIXED (startup channel upgrade), offline tests pass

- Owner's report: "SOL Radar shows in /help but does not work in my test server (multi-server mode)."
- What a read-only check of the owner's own setup showed (no key values were printed):
  1. `COINGECKO_API_KEY` is EMPTY in the local settings → SOL Radar switches itself off in EVERY server (by design, rule 7).
  2. The test server ("Teeest", trial, premium) has NO SOL Radar / NFT Radar channel saved. Reason: Phase 2 only created the new channels when a server is first joined or when its admin runs `/setup`; a server that already had Vexo got nothing on restart.
  3. Fine: `sol_radar_posts` table exists (SQL was run), the plan allows it, `giveaways` table exists and has rows.
- Fix (only this problem): `src/setup.js` gets a one-time "setup upgrade" at startup for servers that already have Vexo (never HΛVØCZ): it creates only the missing channels, once per setup version, and tells the admin in the control channel. Called from `src/index.js`. Tests added to `tests/setup-channels.test.js`.
- The key itself can only be added by the owner.

## Phase 4 (SOL Radar) — built, WAITING FOR MY TEST

- 2026-11-14: the owner wrote "use it start next phase" (after "i use uptime robot"). Claude's reading: written OK to start the next phase. Phase 2 was NOT live-tested by the owner; it stays "built, offline tests pass, live test later".
- Next phase by decision Q7 = SOL Radar (spec phase 4), built before NFT Radar (spec phase 3).
- Design (so a restart does not need the chat):
  - `src/web3/cache.js` small time-based cache · `src/web3/market.js` CoinGecko (Demo key, header `x-cg-demo-api-key`): `/coins/markets` for price / 24h change / high / low / volume, `/coins/solana/market_chart?days=7` for hourly points; RSI(14, hourly), support / resistance from recent highs and lows, volume trend, momentum, all calculated in code. Cache 5 min / 15 min, shared by all servers.
  - `src/solRadar.js`: one timer (every minute). Per server: `settings.solRadar = { enabled, times[], timezone }` (default times from `SOL_RADAR_TIMES`, timezone UTC). Posts only the newest due slot, only within 120 minutes of it (no bursts after sleep). Duplicate protection: table `sol_radar_posts` (primary key guild_id + slot), claimed before sending.
  - AI: at most ONE short call per 15 minutes for all servers together (two scenario sentences). Every $ number the AI writes must be one of the real levels, otherwise pre-written sentences are used. AI down = pre-written sentences. Market API down or key missing = no post at all.
  - Feature map: `solRadar: 'premium'`. Command `/solradar status | on | off | times | now | preview` (Manage Server or boss).
  - News line ("relevant market/news factors") is left out for now: it needs the web research module that comes with NFT Radar.
- Sub-steps: 4.1 backup `backups/before-phase-4/` · 4.2 `supabase/migration_radar.sql` · 4.3 `src/web3/cache.js` · 4.4 `src/web3/market.js` · 4.5 `src/solRadar.js` · 4.6 `src/commands/solradar.js` · 4.7 small edits: `src/config.js`, `src/plans.js`, `src/index.js`, `src/commands/status.js`, `src/commands/help.js`, `.env.example`, `tests/multiserver.test.js` (feature list line) · 4.8 `tests/solradar.test.js` + `package.json` · 4.9 run all tests · 4.10 README + report, WAITING FOR MY TEST, STOP.

## Phase 4 log

- 4.1 DONE: `backups/before-phase-4/` (79 files, no .env)
- 4.2 DONE: `supabase/migration_radar.sql` (table `sol_radar_posts`)
- 4.3 DONE: `src/web3/cache.js`
- 4.4 DONE: `src/web3/market.js` (needs `config.solRadar.apiKey`, added in 4.7)
- 4.5 DONE: `src/solRadar.js` (complete file) · `src/config.js` already has `solRadar` settings + `solRadar: 'premium'` in the feature map
- 4.6 DONE: `src/commands/solradar.js`
- 4.7 DONE: `src/plans.js`, `src/index.js`, `src/commands/status.js`, `src/commands/help.js`, `.env.example`, `tests/multiserver.test.js` (feature list line only)
- 4.8 DONE: `tests/solradar.test.js` (23 tests) + `package.json` (`npm test`, `npm run test:solradar`)
- 4.9 DONE (2026-11-14): syntax check clean; `npm test` all pass (incl. prompt-snapshot, multiserver 26, scam 31, giveaway 26, setup-channels 11, solradar 23); `shop` 15, `boss-gate` 31, `rumble-order` 24 pass. One live check without a key confirmed CoinGecko's answer has the fields and hourly points the code expects.
- 4.10 DONE: `README.md` section, report given. STOPPED.

### Phase 4 result (for the owner's test)

- Files created: `supabase/migration_radar.sql`, `src/web3/cache.js`, `src/web3/market.js`, `src/solRadar.js`, `src/commands/solradar.js`, `tests/solradar.test.js`
- Files modified: `src/config.js`, `src/plans.js`, `src/index.js`, `src/commands/status.js`, `src/commands/help.js`, `.env.example`, `package.json`, `README.md`, `tests/multiserver.test.js`
- SQL to run: `supabase/migration_radar.sql` (after `migration_giveaway.sql`). Until it is run, SOL Radar posts nothing (it logs why).
- New .env names: `COINGECKO_API_KEY` (required for the feature), `SOL_RADAR_TIMES`, `SOL_RADAR_TIMEZONE` (optional). HΛVØCZ also needs `SOL_RADAR_CHANNEL_ID` from Phase 2.
- Not tested for real: posting in real Discord, the real CoinGecko key, a real AI outlook.
- Left out on purpose: the news line (comes with the web research module in the NFT Radar phase).
- Exact next action for Claude: WAIT. Fix only what the owner reports. When the owner gives the OK: make `backups/before-phase-3/` and start NFT Radar (spec phase 3). It adds tables to `migration_radar.sql` and needs `TAVILY_API_KEY` (and optional `MAGICEDEN_API_KEY`).

## Earlier phase: 2 (automatic multi-server setup) — built, offline tests pass, NOT live-tested by the owner yet

- 2026-11-14: the owner wrote (their words): "i ll upload later on render you make it if any env variale need make it i,ll add real value to env file". Claude's reading: do NOT wait for the live test (step 1b is postponed, the owner uploads and tests later); start building; put every new variable in `.env.example` and the owner fills in the real values.
- Sub-steps: 2.1 backup `backups/before-phase-2/` · 2.2 `src/config.js` (3 channel variables) · 2.3 `src/guilds.js` (channel keys + personalVexo flag) · 2.4 `src/setup.js` (new channels) · 2.5 `src/commands/setup.js`, `status.js`, `help.js`, `admin.js` · 2.6 `.env.example` · 2.7 `tests/setup-channels.test.js` + `package.json` · 2.8 run all tests · 2.9 report, set WAITING FOR MY TEST, STOP.
- Now on: 2.1. Each finished sub-step is ticked in "Phase 2 log" below.

## Phase 2 log

- 2.1 DONE: `backups/before-phase-2/` (79 files, no .env)
- 2.2 DONE: `src/config.js` (channels.nftRadar / solRadar / assistant from the 3 new variables)
- 2.3 DONE: `src/guilds.js` (3 channel keys for other servers; `personalVexo` flag: true in HΛVØCZ, per-server setting elsewhere)
- 2.4 DONE: `src/setup.js` (KEYS nftRadar, solRadar, assistant; `wantedKeys`; reuse by name anywhere; each new channel saved right after it is made)
- 2.5 DONE: `src/commands/setup.js`, `status.js`, `help.js`, `admin.js` (`/admin personalvexo guild_id on`)
- 2.6 DONE: `.env.example`
- 2.7 DONE: `tests/setup-channels.test.js` (11 tests) + `package.json` (`npm test` and `npm run test:setup`)
- 2.8 DONE (2026-11-14): syntax check clean; `npm test` all pass (incl. prompt-snapshot, multiserver 26, scam 31, giveaway 26, setup-channels 11); `shop` 15, `boss-gate` 31, `rumble-order` 24 pass
- 2.9 DONE: `README.md` section added, report given to the owner. STOPPED.

### Phase 2 result (for the owner's test)

- Files created: `tests/setup-channels.test.js`
- Files modified: `src/config.js`, `src/guilds.js`, `src/setup.js`, `src/commands/setup.js`, `src/commands/status.js`, `src/commands/help.js`, `src/commands/admin.js`, `.env.example`, `package.json`, `README.md`
- SQL: none
- New .env names: `NFT_RADAR_CHANNEL_ID`, `SOL_RADAR_CHANNEL_ID`, `VEXO_ASSISTANT_CHANNEL_ID` (all three HΛVØCZ only, optional for now)
- Not built on purpose: no radar posts, no Personal Vexo yet (later phases). The feature map was not changed in Phase 2.
- Exact next action for Claude: WAIT. Fix only what the owner reports. When the owner says Phase 2 works: mark it DONE, make `backups/before-phase-3/`, and start SOL Radar (spec phase 4, built before NFT Radar by decision Q7).

## Earlier step 1b (owner's live test of giveaways + multi-server) — POSTPONED by the owner

- Phase 1 is DONE. The owner answered the Phase 1 report with one word, "ok", and no separate answers. I (Claude) read that as: every recommended option is accepted (see "Decisions made"). The owner can still change any of them.
- Because recommendation 1 was "finish and live-test giveaways and multi-server before Phase 2", Phase 2 has NOT started. No code was written after Phase 1.
- What the owner does now: (1) run `supabase/migration_giveaway.sql` in Supabase, (2) upload the giveaway files to GitHub, (3) run the giveaway checklist and the multi-server checklist in the customer test server, (4) report "works" or the problems.
- Exact next action for Claude: WAIT. If the owner reports a problem, fix only that problem. When the owner says both work: mark 1b DONE, make `backups/before-phase-2/`, start Phase 2 (and nothing more).
- Still needed from the owner: an answer to question 2 (before Phase 5) and question 9 (before SOL Radar goes live).

## Test state (2026-11-14)

- Syntax check: all files in `src`, `tests`, `scripts` pass.
- `npm test`: all pass (boss, bossnoquestion, boss-offline, rumble, prompt-snapshot, multiserver 26, scam 31, giveaway 26).
- Extra offline tests: `shop` 15 pass, `boss-gate` 31 pass, `rumble-order` 24 pass. `test:qa` not run (real AI calls).

## Files created so far

- `docs/VEXO_UPGRADE_SPEC.md` (finished)
- `docs/VEXO_UPGRADE_PROGRESS.md` (this file)
- `docs/VEXO_UPGRADE_PLAN.md` (finished)
- `backups/before-phase-1/` (copy of `src/` and `supabase/`)

## Files modified so far

- none (Phase 1 wrote no feature code)

## SQL files

Existing, in the order to run them:

1. `supabase/schema.sql` (new installs only)
2. `supabase/migration_multiserver.sql`
3. `supabase/migration_scam_xdrop.sql`
4. `supabase/migration_giveaway.sql` — owner has NOT yet confirmed running this one
5. `supabase/migration_radar.sql` (phase 4: table `sol_radar_posts`; phase 3 added `nft_radar_projects`, `nft_radar_reviews`, `nft_radar_runs`). The SOL table exists in the owner's database (checked 2026-11-14). The owner must RUN IT AGAIN for the NFT tables — not yet confirmed.

6. `supabase/migration_raffle.sql` (2026-11-17, points raffles: tables `raffles`, `raffle_entries`, functions `raffle_join`, `raffle_cancel`, `raffle_close`). Back up first, TEST project first. Not yet confirmed.
7. `supabase/migration_wallets.sql` (2026-12-07, wallet submissions: tables `wallet_settings`, `wallet_roles`, `wallet_submissions`, function `wallet_submit`). After migration_multiserver.sql. Back up first, TEST project first. Not yet confirmed.
8. `supabase/migration_wallets_v2.sql` (2026-12-07, wallet-v2: one wallet per member PER LIST, list_key, admin panel ids, function `wallet_submit_list`). After migration_wallets.sql, BEFORE uploading the wallet-v2 code. Back up first, TEST project first. Not yet confirmed.

9. `supabase/migration_event_claims.sql` (2026-12-07, wallet-v3: duplicate protection). Back up first, TEST project first. Not yet confirmed.
10. `supabase/migration_mintfeed.sql` (2026-12-10, mintfeed-v1: table `mint_feed_state`). After migration_event_claims.sql. Back up first, TEST project first. Not yet confirmed.
11. `supabase/migration_salesfeed.sql` (2026-12-11, salesfeed-v1: table `sales_feed_state`). After migration_event_claims.sql. Back up first, TEST project first. Not yet confirmed.
12. `supabase/migration_holders.sql` (2026-12-11, holders-v1: tables `holder_wallet_links`, `holder_nonces`, `holder_rules`, `holder_settings` + 4 functions). After migration_multiserver.sql. Back up first, TEST project first. Not yet confirmed.

Still planned: `migration_personal.sql` (phases 6 to 11).

## New .env variable names (names only)

Already in `.env.example` (the owner adds the real values in `.env` and in Render > Environment):

- Giveaways: `GIVEAWAY_CHANNEL_ID`
- Phase 2: `NFT_RADAR_CHANNEL_ID`, `SOL_RADAR_CHANNEL_ID`, `VEXO_ASSISTANT_CHANNEL_ID` (HΛVØCZ channels, made by hand)
- Phase 4: `COINGECKO_API_KEY` (OPTIONAL since 2026-11-14: SOL Radar runs without it), `SOL_RADAR_TIMES`, `SOL_RADAR_TIMEZONE`

- Phase 3: `TAVILY_API_KEY` (required for NFT Radar), `NFT_RADAR_TIMES` (optional). `MAGICEDEN_API_KEY` dropped (not needed).

- Mint Feed (2026-12-10, HΛVØCZ only): `MINT_COLLECTION_ADDRESS` (on/off), `MINT_MACHINE_ADDRESS` (recommended), `HELIUS_API_KEY` (required for the feed; also planned for phase 5), optional `MINT_RPC_URL`, `MINT_SUPPLY`, `MINT_POLL_SECONDS`, `MINT_FEED_MENTION_MEMBERS`, `MINT_TEST_MACHINE_ADDRESS`, `MINT_TEST_COLLECTION_ADDRESS`.

Planned, not added yet:

- Phase 5: `HELIUS_API_KEY` (already added for the Mint Feed)
- Phase 6: `PERSONAL_DAILY_AI_LIMIT`
- (added 2026-11-15) `LOGS_CHANNEL_ID`: HΛVØCZ private logs channel for feature logs (never the shop); /setup can choose it instead.
- (added 2026-12-07, optional, HΛVØCZ only) `WALLET_CHANNEL_ID`, `WALLET_LOG_CHANNEL_ID`: wallet panel + wallet log fallback; /setup wins.
- (added 2026-12-11, holders-v1) `PUBLIC_BASE_URL` (verify page address; empty = Render's RENDER_EXTERNAL_URL), optional `HOLDER_WEBHOOK_SECRET`, `HOLDER_REALTIME`, `HOLDER_DAILY_DAS_LIMIT`. Uses the existing `HELIUS_API_KEY`.

## Decisions made

- (working rules) NFT Radar and SOL Radar: every server. Personal Vexo: per-guild flag, ON only for HΛVØCZ at first; the get-vexo-assistant channel is created only where the flag is on.
- (working rules) No channels are auto-created in HΛVØCZ; its new channels come from .env variables.
- (working rules) Agent participation = the bot records an entry for the owner in Vexo's own event system. Never a user account or token.
- (earlier, giveaways) Winner announcements always ping @everyone in every server; the ping role is only for the giveaway start.

Accepted on 2026-11-14 by the owner's "ok" to the Phase 1 report (Claude's reading: all recommended options; not answered one by one):

- Q1: finish and live-test giveaways + multi-server BEFORE Phase 2.
- Q3: `solRadar`, `nftRadar`, `web3Assistant` = premium. `personalVexo` = not in the feature map (HΛVØCZ only at first).
- Q4: Personal Vexo chat happens in DMs with the bot (adds the non-privileged Direct Messages intent).
- Q5: HΛVØCZ approval requests go to a new channel the owner creates, set with a new `LOGS_CHANNEL_ID` variable.
- Q6: the Guess Game is left out of agent participation (Rumble and giveaways only).
- Q7: build order: SOL Radar (spec phase 4) BEFORE NFT Radar (spec phase 3).
- Q8: web research service = Tavily.
- Q10: no image ("artwork quality") analysis in NFT Radar version 1.

## Questions waiting for the owner's answer

- Q2: ANSWERED 2026-11-17 and built (see "Fix (2026-11-17): unprompted Q&A").
- (Q9 is answered, see below.)

Answered on 2026-11-14 in the owner's words: "i use uptime robot" → Q9: Render stays on the free plan, kept awake by UptimeRobot pinging `/health` every 5 minutes. Consequences to remember: this uses almost all 750 free hours a month (only ONE free service in the Render workspace); if a ping gap lets the bot sleep, schedulers pause, so SOL Radar must catch up with at most the newest missed slot and reminders must be sent late, once.

## Known problems

- Giveaways and multi-server are finished in code and pass offline tests, but are not yet confirmed in real Discord.
- The "unmentioned-question fix": built 2026-11-17 (unprompted-qa-fix-v1), waiting for the owner's live test.
- Direct messages to the bot do not work today (needed for Personal Vexo, see question 4).
- No reliable free feed of upcoming Solana mints exists; NFT Radar candidates will be uneven and rely on admin approval.
- Render's free plan sleeps after 15 minutes without web traffic, which stops all schedulers.
