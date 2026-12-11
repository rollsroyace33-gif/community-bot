# holders-v3 (Phantom signing fix): what to upload (GitHub > open the folder > Add file > Upload files)

Needs holders-v1 already uploaded (it is). Upload these 6 files in ONE commit:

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

After the deploy: startup log shows "build: holders-v3". Old verification links must NOT be reused:
press "Verify Holder" in Discord again for a new link.
