# mintfeed-v1: what to upload (GitHub website > open the folder > Add file > Upload files)

IMPORTANT FIRST: this pack is built on top of build **wallet-v3**. If wallet-v3 is not on GitHub yet, upload
`backups/deploy-pack-wallet-v3/` first (it contains src/claims.js, src/buildCheck.js and others that this build needs).

| File in deploy-pack                     | GitHub folder   |
|-----------------------------------------|-----------------|
| src/mintFeed.js (NEW)                   | src/            |
| src/guilds.js                           | src/            |
| src/build.js                            | src/            |
| src/index.js                            | src/            |
| src/commands/setup.js                   | src/commands/   |
| src/commands/status.js                  | src/commands/   |
| src/commands/help.js                    | src/commands/   |
| supabase/migration_mintfeed.sql (NEW)   | supabase/       |
| tests/mintfeed.test.js (NEW)            | tests/          |
| tests/fixtures/havocz-mint-machine.json (NEW) | tests/fixtures/ |
| tests/home-setup.test.js                | tests/          |
| tests/wallets.test.js                   | tests/          |
| package.json                            | (top folder)    |
| .env.example                            | (top folder)    |
| docs/VEXO_UPGRADE_PROGRESS.md           | docs/           |

SQL order (Supabase > SQL Editor; BACK UP FIRST; TEST project first, then live):
1. supabase/migration_event_claims.sql (only if not run yet: it came with wallet-v3)
2. supabase/migration_mintfeed.sql

Render > Environment: add ONLY HELIUS_API_KEY (the collection and mint machine addresses are built in).
Check: the startup log shows "build: mintfeed-v1" and "[mintFeed] running"; /status shows "Mint feed: ...".
