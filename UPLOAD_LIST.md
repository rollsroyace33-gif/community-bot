# salesfeed-v1: what to upload (GitHub website > open the folder > Add file > Upload files)

Built on top of **mintfeed-v1** (already live). Upload ALL files below in ONE commit (src/salesFeed.js needs the
new src/mintFeed.js; if only one of them is uploaded, /setup and /status say which file is outdated).

| File in deploy-pack                              | GitHub folder    |
|--------------------------------------------------|------------------|
| src/salesFeed.js (NEW)                           | src/             |
| src/mintFeed.js                                  | src/             |
| src/guilds.js                                    | src/             |
| src/build.js                                     | src/             |
| src/buildCheck.js                                | src/             |
| src/index.js                                     | src/             |
| src/commands/setup.js                            | src/commands/    |
| src/commands/status.js                           | src/commands/    |
| src/commands/help.js                             | src/commands/    |
| supabase/migration_salesfeed.sql (NEW)           | supabase/        |
| tests/salesfeed.test.js (NEW)                    | tests/           |
| tests/fixtures/salesfeed-real-txs.json (NEW)     | tests/fixtures/  |
| tests/mintfeed.test.js                           | tests/           |
| package.json                                     | (top folder)     |
| .env.example                                     | (top folder)     |
| docs/VEXO_UPGRADE_PROGRESS.md                    | docs/            |

SQL (Supabase > SQL Editor; BACK UP FIRST; TEST project first, then live):
1. supabase/migration_salesfeed.sql (creates ONE new table, sales_feed_state; changes nothing else)

Render > Environment: NOTHING new (the same HELIUS_API_KEY as the mint feed).
No `npm run deploy` needed (no new slash command).

Check after the deploy:
- startup log: "build: salesfeed-v1", "[salesFeed] running" and "sales feed started (home server only)"
- /setup in HΛVØCZ: buttons "Sales feed channel" + "Sales feed test (dry run)" next to the mint feed buttons
- pick your sales channel -> /setup and /status show "Sales feed: #channel · on"
- "Sales feed test (dry run)" -> TEST posts (HΛVØCZ has no sale yet, so real sales of ANOTHER collection, marked demo)
