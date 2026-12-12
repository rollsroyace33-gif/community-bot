# flex-v1 (Flex + HΛVØCZ supply facts): what to upload (GitHub > open the folder > Add file > Upload files)

Upload ALL these files. Put each one in the GitHub folder shown (one commit per folder is fine; Render redeploys).

| File in deploy-pack                    | GitHub folder     | New / changed |
|----------------------------------------|-------------------|---------------|
| src/flex.js                            | src/              | NEW           |
| src/holders.js                         | src/              | changed       |
| src/guilds.js                          | src/              | changed       |
| src/config.js                          | src/              | changed       |
| src/plans.js                           | src/              | changed       |
| src/aboutVexo.js                       | src/              | changed       |
| src/build.js                           | src/              | changed       |
| src/holdersWeb.js                      | src/              | same as holders-v4 (harmless if already uploaded) |
| src/events/messageCreate.js            | src/events/       | changed       |
| src/commands/setup.js                  | src/commands/     | changed       |
| src/commands/status.js                 | src/commands/     | changed       |
| src/commands/help.js                   | src/commands/     | changed       |
| public/verify.js                       | public/           | same as holders-v4 (harmless if already uploaded) |
| tests/flex.test.js                     | tests/            | NEW           |
| tests/holders.test.js                  | tests/            | same as holders-v4 |
| tests/multiserver.test.js              | tests/            | changed       |
| tests/unprompted-qa.test.js            | tests/            | changed       |
| tests/qa.test.js                       | tests/            | changed       |
| tests/fixtures/prompts.havocz.json     | tests/fixtures/   | changed       |
| supabase/fix_havocz_supply_1010.sql    | supabase/         | NEW (you run it yourself, see below) |
| knowledge.md                           | (main folder)     | changed       |
| .env.example                           | (main folder)     | changed (comment only) |
| package.json                           | (main folder)     | changed (test line only, no new package) |
| docs/VEXO_UPGRADE_PROGRESS.md          | docs/             | changed       |

SQL order:
1. NO table SQL is needed for Flex.
2. `supabase/fix_havocz_supply_1010.sql` (the supply text Vexo answers from). TEST project first, then the real one.
   It saves a backup first, can be run twice, deletes nothing. After it: Render > Manual Deploy > Restart service.

Render env: nothing new. No `npm run deploy` needed (no new slash command).

After the deploy: the startup log shows "build: flex-v1". /setup shows a "Flex:" line and a **Flex channel** button.
