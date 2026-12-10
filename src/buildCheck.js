// Finds files on the server that are OLDER than the rest of the upload (a file that was not replaced on GitHub).
// The wallet-v2 crash of /setup came from exactly that: src/commands/setup.js was new, src/wallets.js was the old
// wallet-v1 file (no BUILTIN_LISTS), so a list that should exist was undefined.
// Each entry: a file and the names it must export in this build. Missing names = an old file.
// Used by: the startup log (index.js), /status (footer) and /setup (a warning line). Never throws.
const CHECKS = [
  {
    file: 'src/wallets.js',
    load: () => require('./wallets'),
    needs: ['BUILTIN_LISTS', 'listsOf', 'listRoles', 'setListRole', 'ensurePanels', 'panelNote', 'startupPanels', 'publicLogWarning', 'adminLog', 'handleComponent'],
  },
  { file: 'src/claims.js', load: () => require('./claims'), needs: ['claim', 'release', 'startLeadership', 'isActive', 'whenActive', 'stop'] },
  { file: 'src/guilds.js', load: () => require('./guilds'), needs: ['getFeatureChannel', 'settings', 'patchSettings'] },
  { file: 'src/setup.js', load: () => require('./setup'), needs: ['KEYS', 'ensureChannels', 'missingHome', 'createMissingHome'] },
  // the sales feed uses the mint feed's shared pieces: an older src/mintFeed.js has no `shared`
  { file: 'src/mintFeed.js', load: () => require('./mintFeed'), needs: ['shared', 'cfg', 'offReason', 'startTimer', 'statusText', 'dryRun'] },
];

// -> [{ file, missing: [names] }] (empty = every checked file is current)
function staleFiles() {
  const out = [];
  for (const c of CHECKS) {
    try {
      const m = c.load();
      const missing = c.needs.filter((n) => m == null || m[n] === undefined);
      if (missing.length) out.push({ file: c.file, missing });
    } catch (err) {
      out.push({ file: c.file, missing: [`cannot load: ${String(err.message).split('\n')[0].slice(0, 120)}`] });
    }
  }
  return out;
}
// one short line for Discord ('' when everything is current)
function staleText() {
  const s = staleFiles();
  return s.length ? `⚠️ Outdated file(s) on the server: ${s.map((x) => x.file).join(', ')}. Upload ${s.length === 1 ? 'it' : 'them'} to GitHub again.` : '';
}

module.exports = { staleFiles, staleText, CHECKS };
