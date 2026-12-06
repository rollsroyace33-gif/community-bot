// Registers the slash commands with Discord, in TWO separate steps:
//   1. GLOBAL: every command that is not homeOnly (it appears in every server the bot is in), server-only (no DMs).
//      This is what customer servers use (/setup, /status, /help, /nftradar, /solradar, /giveaway, /automod, ...).
//   2. HOME: commands marked homeOnly (the owner's /admin), ONLY in the home server (HΛVØCZ, HOME_GUILD_ID / GUILD_ID).
//      This also replaces the old "HΛVØCZ only" copies of the commands, so nothing shows up twice there.
// A failure in one step never stops the other. If the bot is not in the home server (for example a test bot),
// step 2 is skipped with one short line.
// The bot runs this by itself on every start (index.js). You can also run it by hand:  npm run deploy
const fs = require('fs');
const path = require('path');
const { REST, Routes } = require('discord.js');
const config = require('./config');

function loadCommands() {
  const dir = path.join(__dirname, 'commands');
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.js'))
    .map((f) => require(path.join(dir, f)));
}

const json = (c) => ({ ...c.data.toJSON(), contexts: [0], integration_types: [0] }); // 0 = inside servers only
function bodies() {
  const all = loadCommands();
  return { globalBody: all.filter((c) => !c.homeOnly).map(json), homeBody: all.filter((c) => c.homeOnly).map(json) };
}

// Discord's answer when the bot is not in that server (or cannot see it)
const NOT_REACHABLE = new Set([50001, 10004]); // Missing Access, Unknown Guild
const shortError = (err) => String(err?.rawError?.message || err?.message || err).split('\n')[0].slice(0, 200);

// client (optional): the logged-in bot, used to see whether it is in the home server before trying.
// Returns { global: { ok, count, error? }, home: { ok, count, skipped?, error? } }. Never throws.
async function registerCommands(client = null, { rest: restOverride = null, appId: appOverride = null, globalOnly = false } = {}) {
  const { globalBody, homeBody } = bodies();
  const rest = restOverride || new REST({ version: '10' }).setToken(config.token);
  // THE application of the logged-in token (never another bot's): the running bot knows it; CLIENT_ID is the fallback
  const loggedIn = String(appOverride || client?.application?.id || client?.user?.id || '').trim();
  const configured = String(config.clientId || '').trim();
  const appId = loggedIn || configured;
  const out = { appId, bot: client?.user?.tag || null, global: { ok: false, count: globalBody.length }, home: { ok: false, count: homeBody.length } };
  if (loggedIn && configured && loggedIn !== configured) out.clientIdMismatch = { configured, used: loggedIn };

  // step 1: global commands (customer servers)
  try {
    const saved = await rest.put(Routes.applicationCommands(appId), { body: globalBody });
    out.global.ok = true;
    out.global.names = (Array.isArray(saved) ? saved : globalBody).map((c) => c.name).sort();
  } catch (err) {
    out.global.error = shortError(err);
  }

  // step 2: home-only commands (/admin), only if the bot is in the home server
  const homeId = String(config.homeGuildId || '').trim();
  if (globalOnly) {
    out.home.skipped = 'global only';
  } else if (!homeId) {
    out.home.skipped = 'no HOME_GUILD_ID / GUILD_ID set';
  } else if (client?.guilds?.cache && client.isReady?.() && !client.guilds.cache.has(homeId)) {
    out.home.skipped = 'not a member';
  } else {
    try {
      await rest.put(Routes.applicationGuildCommands(appId, homeId), { body: homeBody });
      out.home.ok = true;
    } catch (err) {
      if (NOT_REACHABLE.has(err?.code) || /Missing Access|Unknown Guild/i.test(String(err?.message))) out.home.skipped = 'not reachable';
      else out.home.error = shortError(err);
    }
  }
  return out;
}

// one log line per step
function logResult(r, log = console.log, logError = console.error) {
  const target = r.appId ? ` (application ${r.appId}${r.bot ? `, bot ${r.bot}` : ''})` : '';
  if (r.clientIdMismatch) logError(`[commands] WARNING: CLIENT_ID (${r.clientIdMismatch.configured}) is NOT this bot's application id (${r.clientIdMismatch.used}). Commands were registered for the logged-in bot (${r.clientIdMismatch.used}). Fix CLIENT_ID in the environment.`);
  if (r.global.ok) {
    const names = r.global.names || [];
    log(`[commands] global: registered ${r.global.count} command(s) for all servers${target}${names.length ? `; /wallet ${names.includes('wallet') ? 'included' : 'NOT included'}` : ''}`);
    if (names.length) log(`[commands] global list: ${names.map((n) => `/${n}`).join(' ')}`);
  } else logError(`[commands] global: FAILED to register ${r.global.count} command(s)${target}: ${r.global.error} (run "npm run deploy" to retry)`);
  if (r.home.ok) log(`[commands] home guild: registered ${r.home.count} command(s) (/admin)`);
  else if (r.home.skipped === 'global only') log('[commands] home guild: skipped (--global-only)');
  else if (r.home.skipped) log('[commands] home guild not reachable, skipped /admin commands');
  else logError(`[commands] home guild: FAILED to register ${r.home.count} command(s): ${r.home.error}`);
}

// read-only: which bot this token is, and which global commands Discord has for it now. Never registers anything.
async function check({ rest: restOverride = null, log = console.log } = {}) {
  const rest = restOverride || new REST({ version: '10' }).setToken(config.token);
  const app = await rest.get(Routes.currentApplication());
  const live = await rest.get(Routes.applicationCommands(app.id));
  const mine = bodies().globalBody.map((c) => c.name).sort();
  const names = (live || []).map((c) => c.name).sort();
  log(`Target bot: ${app.name} (application id ${app.id})${config.clientId && String(config.clientId) !== String(app.id) ? ` · NOTE: CLIENT_ID in the environment is ${config.clientId}, a different application` : ''}`);
  log(`Discord has now: ${names.length} global command(s); /wallet ${names.includes('wallet') ? 'IS' : 'is NOT'} registered`);
  log(`This code has: ${mine.length} global command(s)${mine.filter((n) => !names.includes(n)).length ? `; not registered yet: ${mine.filter((n) => !names.includes(n)).map((n) => `/${n}`).join(' ')}` : '; all registered'}`);
  return { app: { id: app.id, name: app.name }, registered: names, code: mine };
}

module.exports = { registerCommands, logResult, bodies, check };

// run directly: node src/deploy-commands.js  (npm run deploy)
//   --check        only SHOW which bot the token belongs to and what is registered (changes nothing)
//   --global-only  register the global commands only (skip the home-server /admin step)
// The target is always the bot of DISCORD_TOKEN (read from Discord), printed first. The token is never printed.
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.includes('--check')) {
    check().catch((err) => {
      console.error(`Check failed: ${shortError(err)}`);
      process.exitCode = 1;
    });
  } else {
    (async () => {
      const rest = new REST({ version: '10' }).setToken(config.token);
      const app = await rest.get(Routes.currentApplication());
      console.log(`Registering for bot: ${app.name} (application id ${app.id})`);
      const r = await registerCommands(null, { rest, appId: app.id, globalOnly: args.includes('--global-only') });
      r.bot = app.name;
      logResult(r);
      if (!r.global.ok) process.exitCode = 1;
    })().catch((err) => {
      console.error(`Registration failed: ${shortError(err)}`);
      process.exitCode = 1;
    });
  }
}
