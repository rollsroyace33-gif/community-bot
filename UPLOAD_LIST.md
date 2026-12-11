# holders-v1: what to upload (GitHub website > open the folder > Add file > Upload files)

Upload ALL files below in ONE commit. Part C is the salesfeed-v1 pack again: if you already uploaded salesfeed-v1,
these files are identical and uploading them again is harmless. If you did NOT, they are REQUIRED (the new
src/index.js and /setup need them).

## A. New files (holder verification)

| File in deploy-pack                  | GitHub folder              |
|--------------------------------------|----------------------------|
| src/holders.js (NEW)                 | src/                       |
| src/holdersWeb.js (NEW)              | src/                       |
| public/verify.html (NEW)             | public/  (new folder)      |
| public/verify.css (NEW)              | public/                    |
| public/verify.js (NEW)               | public/                    |
| public/particles.js (NEW)            | public/                    |
| supabase/migration_holders.sql (NEW) | supabase/                  |
| tests/holders.test.js (NEW)          | tests/                     |

The `public` folder is new: on GitHub open the top folder > Add file > Upload files > drag the whole `public`
folder from deploy-pack (GitHub keeps the folder name).

## B. Changed files (small wiring only)

| File in deploy-pack                  | GitHub folder              |
|--------------------------------------|----------------------------|
| src/config.js                        | src/                       |
| src/plans.js                         | src/                       |
| src/guilds.js                        | src/                       |
| src/setup.js                         | src/                       |
| src/aboutVexo.js                     | src/                       |
| src/build.js                         | src/                       |
| src/index.js                         | src/                       |
| src/commands/setup.js                | src/commands/              |
| src/events/interactionCreate.js      | src/events/                |
| tests/multiserver.test.js            | tests/                     |
| tests/setup-channels.test.js         | tests/                     |
| tests/home-setup.test.js             | tests/                     |
| tests/unprompted-qa.test.js          | tests/                     |
| tests/salesfeed.test.js              | tests/                     |
| package.json                         | (top folder)               |
| .env.example                         | (top folder)               |
| docs/VEXO_UPGRADE_PROGRESS.md        | docs/                      |

package-lock.json: NOT changed (no new npm package). Do not upload it.

## C. salesfeed-v1 files (same as the previous pack)

| File in deploy-pack                     | GitHub folder    |
|-----------------------------------------|------------------|
| src/salesFeed.js                        | src/             |
| src/mintFeed.js                         | src/             |
| src/buildCheck.js                       | src/             |
| src/commands/status.js                  | src/commands/    |
| src/commands/help.js                    | src/commands/    |
| supabase/migration_salesfeed.sql        | supabase/        |
| tests/mintfeed.test.js                  | tests/           |
| tests/fixtures/salesfeed-real-txs.json  | tests/fixtures/  |

## SQL (Supabase > SQL Editor). BACK UP FIRST. TEST project first, then live.

1. (only if not done yet) supabase/migration_event_claims.sql, supabase/migration_mintfeed.sql, supabase/migration_salesfeed.sql
2. supabase/migration_holders.sql (creates 4 NEW tables + 4 NEW functions; changes nothing else; safe to run twice)

## Render > Environment

- HELIUS_API_KEY: already there (the Mint Feed uses it). Nothing new to add for it.
- PUBLIC_BASE_URL: optional. Empty = Render's own address is used automatically. With a custom domain:
  `https://verify.your-domain.com` (no slash at the end). See the report for the domain setup.
- Nothing else is required. (Optional: HOLDER_REALTIME, HOLDER_DAILY_DAS_LIMIT, HOLDER_WEBHOOK_SECRET.)

No `npm run deploy` needed (no new slash command).

## Check after the deploy

- startup log: "build: holders-v1" and "holder verification started: ... instant updates on" (or "off (reason)")
- open `<your address>/verify` in a browser: the page opens and says the link is invalid (no token): that is correct
- /setup: new line "Holder verification: ...", new picker "Holder verification channel", new button
  "Holder verification settings"
