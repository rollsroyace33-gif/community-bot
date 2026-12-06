// One Discord event = handled ONCE, even when two copies of the bot run at the same time.
//
// Why: during a deploy / restart Render starts the NEW copy before it stops the OLD one, so for a short while two
// copies are logged in and both receive every Discord event (log prefixes like [bgfp6] and [tx6t4]).
//
// Two protections, both stored in the database (table event_claims, supabase/migration_event_claims.sql):
//   1. ACTIVE / STANDBY: only one copy is "active" (a 30 s lease it renews every 10 s). A new copy waits in standby
//      (it ignores Discord events and starts no timers) until the old one stops: on SIGTERM the old copy logs out of
//      Discord and gives the lease back right away, so the new copy takes over within ~2 s. A copy that crashed
//      without giving it back loses it after 30 s.
//   2. CLAIMS: every action that must happen once claims a unique key first (message id, interaction id, member join,
//      giveaway / raffle end). The first copy wins; the second one silently skips.
//
// Safe by default: when the table / functions are not there yet (SQL not run), or the database does not answer,
// everything is handled exactly as before (every copy active, every claim won). Nothing is ever blocked by an error.
const os = require('os');
const crypto = require('crypto');
const supabase = require('./db');

// this copy of the bot (Render instance + process + random part)
const INSTANCE = `${String(process.env.RENDER_INSTANCE_ID || os.hostname() || 'local').slice(0, 40)}:${process.pid}:${crypto.randomBytes(3).toString('hex')}`;
const LEADER_KEY = 'instance:active';
const LEASE_SEC = 30; // the active role is lost 30 s after the last renewal
const RENEW_MS = 10000; // the active copy renews every 10 s
const POLL_MS = 2000; // a standby copy checks every 2 s whether it can take over
const RETRY_MISSING_MS = 10 * 60 * 1000; // SQL not run yet: check again every 10 minutes
const PRUNE_MS = 60 * 60 * 1000; // old claims are deleted once an hour (by the active copy)
const KEEP_DAYS = 3;

let missingSince = 0; // > 0 = the table / functions are missing (fail-open) since then
let warned = false;
let leader = false;
let stopped = false;
let started = false;
let loopTimer = null;
let pruneTimer = null;

const isMissing = (err) =>
  ['42883', '42P01', 'PGRST202', 'PGRST205'].includes(err?.code) ||
  (/claim_event|release_claim|prune_event_claims|event_claims/.test(err?.message || '') && /(does not exist|schema cache|could not find)/i.test(err?.message || ''));

function noteMissing(err) {
  missingSince = Date.now();
  if (!warned) {
    warned = true;
    console.error(`[claims] duplicate protection is OFF: ${err.message}. Run supabase/migration_event_claims.sql in Supabase (until then every copy handles every event, as before).`);
  }
}
const available = () => !missingSince || Date.now() - missingSince > RETRY_MISSING_MS;

// key: unique text (max 200). leaseSec: null = forever (one-time events); a number = a lease that can be taken over
// when it runs out, or renewed by the same copy. -> true = this copy handles it, false = another copy already does.
async function claim(key, { kind = '', guildId = null, leaseSec = null } = {}) {
  if (!available()) return true;
  try {
    const { data, error } = await supabase.rpc('claim_event', {
      p_key: String(key).slice(0, 200),
      p_instance: INSTANCE,
      p_kind: String(kind || '').slice(0, 40),
      p_guild: guildId ? String(guildId) : null,
      p_lease_seconds: leaseSec == null ? null : Math.max(1, Math.floor(leaseSec)),
    });
    if (error) throw error;
    if (missingSince) console.log('[claims] duplicate protection is ON (event_claims found)');
    missingSince = 0;
    return !(data === false || data === 'false'); // only an explicit "false" means another copy has it
  } catch (err) {
    if (isMissing(err)) noteMissing(err);
    else console.error(`[claims] ${kind || 'claim'} ${String(key).slice(0, 80)}: ${err.message} (handled anyway)`);
    return true; // never lose an event because of the database
  }
}

// give a lease back (only this copy's own lease)
async function release(key) {
  if (!available()) return false;
  try {
    const { data, error } = await supabase.rpc('release_claim', { p_key: String(key).slice(0, 200), p_instance: INSTANCE });
    if (error) throw error;
    return data === true;
  } catch (err) {
    if (isMissing(err)) noteMissing(err);
    else console.error(`[claims] release ${String(key).slice(0, 80)}: ${err.message}`);
    return false;
  }
}

async function prune() {
  if (!available()) return 0;
  try {
    const { data, error } = await supabase.rpc('prune_event_claims', { p_days: KEEP_DAYS });
    if (error) throw error;
    return Number(data) || 0;
  } catch (err) {
    if (isMissing(err)) noteMissing(err);
    else console.error(`[claims] prune: ${err.message}`);
    return 0;
  }
}

// ---------------------------------------------------------------- active / standby
// onActive runs ONCE, the first time this copy becomes the active one (start timers, startup checks there).
async function startLeadership(onActive, { log = console.log } = {}) {
  if (started) return;
  started = true;
  let ran = false;
  let waitLogged = false;
  const step = async () => {
    loopTimer = null;
    if (stopped) return;
    const won = await claim(LEADER_KEY, { kind: 'active', leaseSec: LEASE_SEC });
    if (stopped) return;
    if (won && !leader) {
      leader = true;
      log(`[instance] ${INSTANCE}: this copy is ACTIVE${missingSince ? ' (duplicate protection off: run supabase/migration_event_claims.sql)' : ''}`);
      if (!ran) {
        ran = true;
        Promise.resolve()
          .then(onActive)
          .catch((err) => console.error('[instance] startup as active copy failed:', err && err.stack ? err.stack : err));
      }
    } else if (!won && leader) {
      leader = false;
      console.error(`[instance] ${INSTANCE}: another copy took over (this one was too slow to renew): STANDBY now`);
    } else if (!won && !waitLogged) {
      waitLogged = true;
      log(`[instance] ${INSTANCE}: another copy is active (deploy / restart overlap): STANDBY, events ignored until it stops`);
    }
    loopTimer = setTimeout(step, leader ? RENEW_MS : POLL_MS);
    loopTimer.unref?.();
  };
  if (!pruneTimer) {
    pruneTimer = setInterval(() => leader && !stopped && prune(), PRUNE_MS);
    pruneTimer.unref?.();
  }
  await step();
}

// true = this copy handles Discord events now
const isActive = () => leader && !stopped;

// SIGTERM: stop at once and hand over (the caller logs out of Discord first)
async function stop() {
  stopped = true;
  if (loopTimer) clearTimeout(loopTimer);
  if (pruneTimer) clearInterval(pruneTimer);
  loopTimer = null;
  pruneTimer = null;
  const was = leader;
  leader = false;
  if (was) await release(LEADER_KEY);
}

// event handler wrapper: a standby copy ignores the event
const whenActive = (fn) => (...args) => (isActive() ? fn(...args) : undefined);

module.exports = {
  INSTANCE, LEADER_KEY, LEASE_SEC,
  claim, release, prune, startLeadership, isActive, stop, whenActive,
  status: () => ({ instance: INSTANCE, active: isActive(), protection: !missingSince }),
  _test: {
    reset() {
      if (loopTimer) clearTimeout(loopTimer);
      if (pruneTimer) clearInterval(pruneTimer);
      missingSince = 0;
      warned = false;
      leader = false;
      stopped = false;
      started = false;
      loopTimer = null;
      pruneTimer = null;
    },
    setLeader(v) {
      leader = !!v;
      stopped = false;
    },
  },
};
