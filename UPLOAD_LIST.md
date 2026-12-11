# holders-v4 (listing detection + members abroad): what to upload (GitHub > open the folder > Add file > Upload files)

Needs holders-v3 already uploaded. Upload these 6 files in ONE commit:

| File in deploy-pack             | GitHub folder |
|---------------------------------|---------------|
| src/holders.js                  | src/          |
| src/holdersWeb.js               | src/          |
| src/build.js                    | src/          |
| public/verify.js                | public/       |
| tests/holders.test.js           | tests/        |
| docs/VEXO_UPGRADE_PROGRESS.md   | docs/         |

SQL: NONE (no database change).
Render env: nothing new.
No `npm run deploy` needed.

After the deploy: the startup log shows "build: holders-v4". Then press "Verify Holder" again for a new link
(old links still work until they expire, but the new page needs a fresh load).
Failure reports from the page appear in the Render log as: [holders] page failure: <code> · stage ... · wallet ... · mobile/desktop · in-app ...
