// Wallet submissions. One panel message (embed + "Submit Wallet" button) in the server's wallet channel. Members
// with a mapped role (OG / WL / Public ...) press it, paste their PUBLIC Solana address in a modal, and it is saved
// for THIS server: one wallet per member, one member per wallet, updatable until the deadline / close. Admins
// export a CSV with /wallet export. Everything is stored with guild_id and read from the database on every press,
// so the button keeps working after a restart (the custom IDs carry no state).
//
//   handleComponent()   "wl:submit" (opens the modal), "wl:modal" (saves), "wl:mine" (shows my wallet)
//   validateWallet()    base58, 32 bytes; seed phrases / private keys are refused and never stored or logged
//   buildExport()       the CSV (columns: CSV_COLUMNS below), with CSV / formula injection guard
//   postPanel()         post or re-post the panel (/wallet panel)
//
// Plan: "wallets" (premium; HΛVØCZ always has it). Channels: getFeatureChannel(guild, 'wallet' | 'walletLog').
// Submission lines go to the wallet log channel (else the private logs channel). Errors and admin actions go ONLY
// to the server's logs channel. Tables + the wallet_submit function: supabase/migration_wallets.sql.
const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, MessageFlags, PermissionFlagsBits } = require('discord.js');
const supabase = require('./db');
const guilds = require('./guilds');
const plans = require('./plans');
const { getTextChannel } = require('./utils');

const P = PermissionFlagsBits;

// ================================================================ CSV EXPORT FORMAT (change it here)
// The columns of /wallet export, in this order. Change this one line after checking the launchpad's template
// (for example launchmynft). Every name must be a key of CSV_COLUMN_DEFS below.
const CSV_COLUMNS = ['wallet', 'list', 'discord_id', 'discord_username', 'submitted_at'];
// every column that can be exported: name -> how its value is made
//   r = the saved submission row, m = the member now (null if they left), current = their list label now
const CSV_COLUMN_DEFS = {
  wallet: (r) => r.wallet,
  list: (r, m, current) => current, // the list the member is on NOW (re-checked at export)
  list_at_submit: (r) => r.list_label || '', // the list that applied when they submitted
  discord_id: (r) => r.user_id,
  discord_username: (r, m) => m?.user?.username || r.username || '',
  submitted_at: (r) => toIso(r.created_at),
  updated_at: (r) => toIso(r.updated_at),
};
const CSV_LINE_END = '\n';
// ================================================================

const COOLDOWN_MS = 3000; // per member, between two presses of the same button
const MAX_ROLES = 25; // mapped roles per server
const MAX_DEADLINE_MS = 365 * 24 * 60 * 60 * 1000;
const PAGE = 1000; // Supabase returns at most 1,000 rows per request
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const toIso = (v) => (v ? new Date(v).toISOString() : '');
const unix = (d) => Math.floor(new Date(d).getTime() / 1000);
const ts = (d, f) => `<t:${unix(d)}:${f}>`;
const short = (w) => (w && w.length > 10 ? `${w.slice(0, 4)}…${w.slice(-4)}` : String(w || ''));
const eph = (content, extra = {}) => ({ content: String(content).slice(0, 1990), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] }, ...extra });
const plural = (n, w) => `${n} ${w}${Number(n) === 1 ? '' : 's'}`;

function check(error, what) {
  if (error) throw new Error(`wallets ${what}: ${error.message}`);
}
const tableHint = (err) => (/wallet/.test(err?.message || '') && /(does not exist|schema cache|relation|function)/i.test(err.message) ? ' (run supabase/migration_wallets.sql in Supabase first)' : '');

// ---------------------------------------------------------------- address check
// number of bytes a base58 string decodes to (null = not base58)
function base58Length(s) {
  let n = 0n;
  for (const c of s) {
    const i = B58.indexOf(c);
    if (i < 0) return null;
    n = n * 58n + BigInt(i);
  }
  let len = 0;
  while (n > 0n) {
    n /= 256n;
    len++;
  }
  for (const c of s) {
    if (c !== '1') break;
    len++; // each leading "1" is a zero byte
  }
  return len;
}

const NEVER_SHARE = '**Never share your seed phrase or private key with anyone**, not the team, not Vexo, not "support". Nobody legit will ever ask for it.';
const LEAKED = 'If you pasted it anywhere else, move your funds to a new wallet right away.';
// input -> { wallet } | { error, kind: 'seed' | 'private' | 'invalid' }. The input itself is never logged or stored.
function validateWallet(input) {
  const s = String(input ?? '').trim();
  if (!s) return { kind: 'invalid', error: 'Please paste your **public** Solana wallet address.' };
  const words = s.split(/\s+/).filter(Boolean);
  if (words.length >= 12) return { kind: 'seed', error: `🚫 That looks like a **seed phrase** (recovery words). I did **not** save it.\n${NEVER_SHARE}\n${LEAKED}\nPlease paste only your **public** wallet address.` };
  const compact = s.replace(/\s+/g, '');
  const privateKey =
    /^\[\s*\d{1,3}(\s*,\s*\d{1,3}){15,}\s*,?\s*\]$/.test(s) || // keypair file: [12,34,...]
    /^(0x)?[0-9a-fA-F]{64,}$/.test(compact) || // hex secret key
    /^[1-9A-HJ-NP-Za-km-z]{45,}$/.test(compact); // base58 longer than an address (a Solana private key is ~88 characters)
  if (privateKey) return { kind: 'private', error: `🚫 That looks like a **private key**, not a wallet address. I did **not** save it.\n${NEVER_SHARE}\n${LEAKED}\nPlease paste only your **public** wallet address (32 to 44 characters).` };
  if (/^0x[0-9a-fA-F]{40}$/.test(s)) return { kind: 'invalid', error: '❌ That is an Ethereum / EVM address. Please paste your **Solana** wallet address.' };
  if (words.length > 1) return { kind: 'invalid', error: '❌ A wallet address has no spaces. Please paste only your **public** Solana wallet address.' };
  if (!ADDRESS_RE.test(s) || base58Length(s) !== 32) return { kind: 'invalid', error: '❌ That is not a valid Solana wallet address. It should be 32 to 44 characters (letters and numbers, no 0, O, I or l). Copy it from your wallet app and try again.' };
  return { wallet: s };
}

// ---------------------------------------------------------------- database (every query scoped by guild_id)
const DEFAULT_SETTINGS = { status: 'closed', deadline: null, log_mode: 'full', panel_channel_id: null, panel_message_id: null };
async function getSettings(guildId) {
  const { data, error } = await supabase.from('wallet_settings').select('*').eq('guild_id', guilds.gid(guildId)).maybeSingle();
  check(error, 'settings');
  return { ...DEFAULT_SETTINGS, ...(data || {}), guild_id: guilds.gid(guildId) };
}
async function saveSettings(guildId, patch) {
  const row = { guild_id: guilds.gid(guildId), ...patch, updated_at: new Date().toISOString() };
  const { data, error } = await supabase.from('wallet_settings').upsert(row, { onConflict: 'guild_id' }).select().maybeSingle();
  check(error, 'save settings');
  return { ...DEFAULT_SETTINGS, ...(data || row) };
}
const isOpen = (st, now = Date.now()) => st.status === 'open' && (!st.deadline || Date.parse(st.deadline) > now);

async function listRoles(guildId) {
  const { data, error } = await supabase.from('wallet_roles').select('*').eq('guild_id', guilds.gid(guildId));
  check(error, 'roles');
  return (data || []).sort((a, b) => Number(b.priority) - Number(a.priority) || String(a.label).localeCompare(String(b.label)) || String(a.role_id).localeCompare(String(b.role_id)));
}
function cleanLabel(text) {
  const label = String(text || '').replace(/\s+/g, ' ').trim();
  if (!/^[\p{L}\p{N}][\p{L}\p{N} _\-.]{0,31}$/u.test(label)) return null;
  return label;
}
async function addRole(guildId, roleId, label, priority = 0) {
  const g = guilds.gid(guildId);
  const roles = await listRoles(g);
  if (!roles.some((r) => r.role_id === String(roleId)) && roles.length >= MAX_ROLES) return { error: `A server can map at most ${MAX_ROLES} roles. Remove one first.` };
  const { data, error } = await supabase.from('wallet_roles').upsert({ guild_id: g, role_id: String(roleId), label, priority }, { onConflict: 'guild_id,role_id' }).select().maybeSingle();
  check(error, 'add role');
  return { row: data || { guild_id: g, role_id: String(roleId), label, priority } };
}
async function removeRole(guildId, roleId) {
  const { data, error } = await supabase.from('wallet_roles').delete().eq('guild_id', guilds.gid(guildId)).eq('role_id', String(roleId)).select();
  check(error, 'remove role');
  return (data || []).length;
}

async function getSubmission(guildId, userId) {
  const { data, error } = await supabase.from('wallet_submissions').select('*').eq('guild_id', guilds.gid(guildId)).eq('user_id', String(userId)).maybeSingle();
  check(error, 'read');
  return data || null;
}
async function allSubmissions(guildId) {
  const out = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from('wallet_submissions').select('*').eq('guild_id', guilds.gid(guildId)).order('id', { ascending: true }).range(from, from + PAGE - 1);
    check(error, 'list');
    out.push(...(data || []));
    if (!data || data.length < PAGE) return out;
  }
}
async function removeSubmission(guildId, userId) {
  const { data, error } = await supabase.from('wallet_submissions').delete().eq('guild_id', guilds.gid(guildId)).eq('user_id', String(userId)).select();
  check(error, 'remove');
  return (data || [])[0] || null;
}
// THE one way a wallet is saved: the database function checks open / deadline / duplicate and saves, atomically
async function submit(guildId, userId, username, wallet, label) {
  const { data, error } = await supabase.rpc('wallet_submit', { p_guild: guilds.gid(guildId), p_user: String(userId), p_username: String(username || '').slice(0, 100), p_wallet: wallet, p_label: label });
  check(error, 'wallet_submit');
  return typeof data === 'string' ? JSON.parse(data) : data || {};
}

// ---------------------------------------------------------------- eligibility
// the member's role ids (GuildMember or the raw API member) + @everyone (the server id), so "@everyone" can be a list
function roleIdsOf(member, guildId) {
  const ids = new Set(guildId ? [String(guildId)] : []);
  const r = member?.roles;
  if (Array.isArray(r)) r.forEach((id) => ids.add(String(id)));
  else if (r?.cache) for (const id of r.cache.keys()) ids.add(String(id));
  return ids;
}
// the highest-priority mapped role the member has -> { label, roleId, priority } | null
function eligibility(roles, memberRoleIds) {
  const has = memberRoleIds instanceof Set ? memberRoleIds : new Set(memberRoleIds || []);
  const hit = (roles || []).filter((r) => has.has(String(r.role_id))).sort((a, b) => Number(b.priority) - Number(a.priority) || String(a.role_id).localeCompare(String(b.role_id)))[0];
  return hit ? { label: hit.label, roleId: String(hit.role_id), priority: Number(hit.priority) } : null;
}
const roleMention = (guildId, id) => (String(id) === String(guildId) ? '@everyone' : `<@&${id}>`);
function rolesText(guildId, roles) {
  const byLabel = new Map();
  for (const r of roles) {
    if (!byLabel.has(r.label)) byLabel.set(r.label, []);
    byLabel.get(r.label).push(roleMention(guildId, r.role_id));
  }
  return [...byLabel.entries()].map(([label, ids]) => `**${label}**: ${ids.join(', ')}`).join('\n');
}
const notEligibleText = (guildId, roles) => `🙏 Sorry, you are not eligible to submit a wallet right now. You need one of these roles:\n${rolesText(guildId, roles)}`.slice(0, 1900);
function closedText(st) {
  if (st.status === 'open' && st.deadline && Date.parse(st.deadline) <= Date.now()) return `⏰ Wallet submissions closed at the deadline (${ts(st.deadline, 'f')}).`;
  return '🔒 Wallet submissions are closed right now.';
}

// ---------------------------------------------------------------- channels (always THIS server's, verified)
async function ownChannel(client, guildId, id) {
  if (!id) return null;
  const ch = await getTextChannel(client, id);
  if (!ch) return null;
  return String(ch.guildId || ch.guild?.id || '') === String(guildId) ? ch : null; // never another server's channel
}
function missingPerms(guild, channel, need) {
  const me = guild?.members?.me;
  const perms = me && channel?.permissionsFor ? channel.permissionsFor(me) : null;
  if (!perms) return [];
  return need.filter(([bit]) => !perms.has(bit)).map(([, n]) => n);
}
const POST_NEED = [[P.ViewChannel, 'View Channel'], [P.SendMessages, 'Send Messages'], [P.EmbedLinks, 'Embed Links']];
// the wallet submit channel -> { channel } | { error }
async function walletChannel(client, guild) {
  const guildId = String(guild.id);
  const s = guilds.settings(guildId);
  const id = guilds.getFeatureChannel(s, 'wallet'); // /setup first, .env only in HΛVØCZ, never the shop
  if (!id) return { error: `Wallet channel not set, run /setup${s.isHome ? ' (or set WALLET_CHANNEL_ID)' : ''}.` };
  const channel = await ownChannel(client, guildId, id);
  if (!channel) return { error: `I cannot find the wallet channel <#${id}> in this server. Run /setup and choose the Wallet submit channel again.` };
  const missing = missingPerms(guild, channel, POST_NEED);
  if (missing.length) return { error: `⚠️ I cannot post in the wallet channel <#${id}>: I am missing **${missing.join(', ')}** there. Fix: Server Settings > Roles > Vexo (or that channel's permissions) > turn ${missing.length === 1 ? 'it' : 'them'} on, then try again.` };
  return { channel };
}
// where submission lines go: the wallet log channel, else the private logs channel (never the wallet / shop channel by itself)
function walletLogChannelId(guildId) {
  const s = guilds.settings(guildId);
  return guilds.getFeatureChannel(s, 'walletLog') || guilds.getFeatureChannel(s, 'logs');
}
// /setup: a short warning when the chosen wallet log channel can be seen by everyone
function publicLogWarning(guild, channel) {
  try {
    const everyone = guild?.roles?.everyone;
    if (channel?.permissionsFor && everyone && channel.permissionsFor(everyone)?.has(P.ViewChannel)) {
      return '\n⚠️ **Everyone can see this channel**, so the wallet addresses posted there are public. Choose a private staff channel, or use `/wallet logmode mode:short` to show shortened addresses.';
    }
  } catch {}
  return '';
}

// ---------------------------------------------------------------- logs
// errors and admin actions: ONLY this server's logs channel
async function adminLog(client, guildId, title, lines, color = 0x3498db) {
  try {
    const ch = await ownChannel(client, guildId, guilds.logsChannelId(guilds.settings(guildId)));
    if (!ch) return;
    const embed = new EmbedBuilder().setTitle(title).setColor(color).setDescription(lines.filter(Boolean).join('\n').slice(0, 3900)).setTimestamp();
    await ch.send({ embeds: [embed], allowedMentions: { parse: [] } });
  } catch (err) {
    console.error('wallet log:', err.message);
  }
}
// one line per submit / update in the wallet log channel
async function submissionLog(client, guildId, { userId, label, wallet, isNew, mode }) {
  try {
    const ch = await ownChannel(client, guildId, walletLogChannelId(guildId));
    if (!ch) return;
    const shown = mode === 'short' ? short(wallet) : wallet;
    await ch.send({ content: `${isNew ? '🆕 **New**' : '🔄 **Updated**'} · <@${userId}> · **${label}** · \`${shown}\` · ${ts(Date.now(), 'f')}`, allowedMentions: { parse: [] } });
  } catch (err) {
    console.error('wallet submission log:', err.message);
  }
}

// ---------------------------------------------------------------- the panel
function panelPayload(guildId, st, roles) {
  const open = isOpen(st);
  const status = open ? (st.deadline ? `🟢 **Open** until ${ts(st.deadline, 'f')} (${ts(st.deadline, 'R')})` : '🟢 **Open** (no deadline set yet)') : st.status === 'open' && st.deadline ? `🔴 **Closed** (deadline ${ts(st.deadline, 'f')} has passed)` : '🔴 **Closed**';
  const who = roles.length ? rolesText(guildId, roles) : '*The team has not chosen the roles yet.*';
  const embed = new EmbedBuilder()
    .setTitle('💼 Wallet Submission')
    .setColor(open ? 0x2ecc71 : 0x95a5a6)
    .setDescription(
      [
        'Submit your **public Solana wallet address** for the list.',
        '',
        `**Status:** ${status}`,
        '',
        '**Who can submit** (your list = your highest role below):',
        who,
        '',
        'Press **Submit Wallet** and paste your address. You can press it again to **update** your wallet until submissions close. One wallet per member, and a wallet can only be used by one member.',
        '',
        `⚠️ **Only your public address.** ${NEVER_SHARE}`,
      ].join('\n').slice(0, 4000)
    )
    .setFooter({ text: 'Press "My wallet" to see what you submitted.' });
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('wl:submit').setLabel('Submit Wallet').setEmoji('💼').setStyle(ButtonStyle.Success).setDisabled(!open),
    new ButtonBuilder().setCustomId('wl:mine').setLabel('My wallet').setStyle(ButtonStyle.Secondary)
  );
  return { embeds: [embed], components: [row], allowedMentions: { parse: [] } };
}
async function fetchPanel(client, guildId, st) {
  if (!st.panel_channel_id || !st.panel_message_id) return null;
  const ch = await ownChannel(client, guildId, st.panel_channel_id);
  if (!ch) return null;
  return Promise.resolve(ch.messages.fetch(st.panel_message_id)).catch(() => null);
}
// edit the panel to show the current status / roles (best effort, never throws). -> true if edited
async function refreshPanel(client, guildId) {
  try {
    const [st, roles] = await Promise.all([getSettings(guildId), listRoles(guildId)]);
    const msg = await fetchPanel(client, guildId, st);
    if (!msg) return false;
    await msg.edit(panelPayload(guildId, st, roles));
    return true;
  } catch (err) {
    console.error('wallet panel refresh:', err.message);
    return false;
  }
}
// post (or re-post) the panel in THIS server's wallet channel. -> { message, channel } | { error }
async function postPanel(client, guild) {
  const guildId = String(guild.id);
  const ch = await walletChannel(client, guild);
  if (ch.error) return { error: ch.error };
  const [st, roles] = await Promise.all([getSettings(guildId), listRoles(guildId)]);
  let message;
  try {
    message = await ch.channel.send(panelPayload(guildId, st, roles));
  } catch (err) {
    await adminLog(client, guildId, '⚠️ Wallet error', [`Could not post the wallet panel in <#${ch.channel.id}>: ${err.message}`], 0xe74c3c);
    return { error: `⚠️ I could not post the panel in <#${ch.channel.id}> (${err.message}). Check that I have **Send Messages** and **Embed Links** there.` };
  }
  const old = await fetchPanel(client, guildId, st);
  if (old && old.id !== message.id) await Promise.resolve(old.delete?.()).catch(() => {}); // the old panel goes away (only ours, only in this server)
  await saveSettings(guildId, { panel_channel_id: String(ch.channel.id), panel_message_id: String(message.id) });
  return { message, channel: ch.channel, roles, settings: st };
}

// ---------------------------------------------------------------- deadline
// "3d", "24h", "2026-12-24 18:00" (UTC), a Discord timestamp "<t:1767000000:f>", unix seconds, or "9 pm"
function parseDeadline(text, now = Date.now()) {
  const s = String(text || '').trim();
  if (!s) return { error: 'Empty deadline.' };
  let at = null;
  const tm = s.match(/^<t:(\d{9,11})(?::[a-zA-Z])?>$/) || s.match(/^(\d{9,11})$/);
  const dm = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2}))?(?:\s*UTC|Z)?$/i);
  if (tm) at = new Date(Number(tm[1]) * 1000);
  else if (dm) at = new Date(Date.UTC(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]), Number(dm[4] || 23), Number(dm[5] || (dm[4] ? 0 : 59))));
  else {
    const g = require('./giveaway');
    const ms = g.parseDuration(s);
    if (ms) at = new Date(now + ms);
    else {
      try {
        const orderTime = require('./tasks/orderTime');
        const host = orderTime.readOrder(s, { kind: 'simple' }).host;
        if (host?.type === 'clock') {
          const r = orderTime.resolveClockFromNow(host.clock, now);
          at = r?.at || r?.tomorrow || null;
        }
      } catch {}
    }
  }
  if (!at || Number.isNaN(at.getTime())) return { error: 'I could not read the deadline. Use for example `3d`, `24h`, `2026-12-24 18:00` (UTC) or a Discord timestamp like `<t:1767000000:f>`.' };
  if (at.getTime() <= now + 60000) return { error: 'The deadline must be at least 1 minute in the future.' };
  if (at.getTime() - now > MAX_DEADLINE_MS) return { error: 'The deadline can be at most 1 year away.' };
  return { at };
}

// ---------------------------------------------------------------- CSV
function csvCell(v) {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // formula injection guard (Excel / Sheets would run it)
  if (/[",\r\n]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}
const csvLine = (cells) => cells.map(csvCell).join(',');

// fetch the members (in chunks) -> Map(userId -> GuildMember) | null when the member list cannot be read
async function fetchMembers(guild, ids) {
  if (!guild?.members?.fetch) return null;
  const map = new Map();
  try {
    for (let i = 0; i < ids.length; i += 100) {
      const got = await guild.members.fetch({ user: ids.slice(i, i + 100) });
      for (const [id, m] of got) map.set(String(id), m);
    }
    return map;
  } catch (err) {
    console.error('wallet export members:', err.message);
    return null;
  }
}

// o: { list, walletOnly, header (default true), includeIneligible, columns } -> { csv, count, skipped, membersChecked } | { error }
async function buildExport(guild, o = {}) {
  const guildId = String(guild.id);
  const columns = o.walletOnly ? ['wallet'] : o.columns || CSV_COLUMNS;
  const bad = columns.filter((c) => !CSV_COLUMN_DEFS[c]);
  if (bad.length) return { error: `Unknown CSV column(s): ${bad.join(', ')}. Fix CSV_COLUMNS in src/wallets.js.` };
  const [rows, roles] = await Promise.all([allSubmissions(guildId), listRoles(guildId)]);
  const wanted = o.list ? String(o.list).trim().toLowerCase() : '';
  if (wanted && !roles.some((r) => r.label.toLowerCase() === wanted)) return { error: `There is no list called "${String(o.list).slice(0, 40)}". Lists: ${[...new Set(roles.map((r) => r.label))].join(', ') || 'none (use /wallet roles add)'}.` };
  const members = await fetchMembers(guild, rows.map((r) => String(r.user_id)));
  const lines = o.header === false ? [] : [csvLine(columns)];
  let count = 0;
  let skipped = 0;
  for (const r of rows) {
    const m = members ? members.get(String(r.user_id)) || null : null;
    // eligibility re-checked now (left the server / lost the role = not on any list). Member list unreadable = saved list.
    const current = members ? eligibility(roles, roleIdsOf(m, guildId))?.label || '' : r.list_label || '';
    if (members && !m) {
      if (!o.includeIneligible) {
        skipped++;
        continue;
      }
    } else if (!current && !o.includeIneligible) {
      skipped++;
      continue;
    }
    if (wanted && current.toLowerCase() !== wanted) continue;
    lines.push(csvLine(columns.map((c) => CSV_COLUMN_DEFS[c](r, m, current))));
    count++;
  }
  return { csv: lines.join(CSV_LINE_END) + (lines.length ? CSV_LINE_END : ''), count, skipped, membersChecked: !!members, columns };
}

async function stats(guildId) {
  const [rows, roles, st] = await Promise.all([allSubmissions(guildId), listRoles(guildId), getSettings(guildId)]);
  const byList = new Map([...new Set(roles.map((r) => r.label))].map((l) => [l, 0]));
  for (const r of rows) byList.set(r.list_label || '(no list)', (byList.get(r.list_label || '(no list)') || 0) + 1);
  return { total: rows.length, unique: new Set(rows.map((r) => r.wallet)).size, byList, roles, settings: st };
}

// ---------------------------------------------------------------- buttons + modal
const lastPress = new Map(); // `${guildId}:${userId}:${action}` -> time
function allowPress(key, now = Date.now()) {
  if (now - (lastPress.get(key) || 0) < COOLDOWN_MS) return false;
  lastPress.set(key, now);
  if (lastPress.size > 5000) for (const [k, t] of lastPress) if (now - t > 60000) lastPress.delete(k);
  return true;
}
function walletModal(current) {
  const input = new TextInputBuilder()
    .setCustomId('wallet')
    .setLabel('Your PUBLIC Solana wallet address')
    .setPlaceholder('Public address only. NEVER your seed phrase or private key.')
    .setStyle(TextInputStyle.Short)
    .setMinLength(1)
    .setMaxLength(1000) // long enough to catch a pasted seed phrase / key and refuse it
    .setRequired(true);
  if (current) input.setValue(current);
  return new ModalBuilder().setCustomId('wl:modal').setTitle('Submit your wallet').addComponents(new ActionRowBuilder().addComponents(input));
}

// every component / modal whose customId starts with "wl:" (routed from events/interactionCreate.js after the feature lock)
async function handleComponent(interaction) {
  if (interaction.user?.bot) return null; // bots never submit
  const guildId = String(interaction.guildId);
  const userId = String(interaction.user.id);
  const action = String(interaction.customId).split(':')[1];
  try {
    if (!plans.hasFeature(guildId, 'wallets')) return await interaction.reply(eph(plans.lockedText(false)));
    if (!allowPress(`${guildId}:${userId}:${action}`)) return await interaction.reply(eph('⏳ Easy, one click at a time. Try again in a few seconds.'));

    if (action === 'submit') {
      // the modal must be the FIRST answer, so everything is read in one go
      const [st, roles, mine] = await Promise.all([getSettings(guildId), listRoles(guildId), getSubmission(guildId, userId)]);
      if (!isOpen(st)) {
        if (st.status === 'open') refreshPanel(interaction.client, guildId).catch(() => {}); // the deadline passed: show it on the panel
        return await interaction.reply(eph(closedText(st)));
      }
      if (!roles.length) return await interaction.reply(eph('Wallet submissions are not ready yet: the team has not chosen which roles can submit.'));
      if (!eligibility(roles, roleIdsOf(interaction.member, guildId))) return await interaction.reply(eph(notEligibleText(guildId, roles)));
      return await interaction.showModal(walletModal(mine?.wallet));
    }

    if (action === 'mine') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const [mine, st] = await Promise.all([getSubmission(guildId, userId), getSettings(guildId)]);
      if (!mine) return await interaction.editReply(eph(`You have not submitted a wallet yet.${isOpen(st) ? ' Press **Submit Wallet** to do it.' : ''}`));
      return await interaction.editReply(eph(`💼 Your wallet: \`${mine.wallet}\`\nList: **${mine.list_label || '-'}** · submitted ${ts(mine.created_at, 'f')}${mine.updated_at && mine.updated_at !== mine.created_at ? ` · updated ${ts(mine.updated_at, 'f')}` : ''}${isOpen(st) ? '\nYou can update it with **Submit Wallet** until submissions close.' : ''}`));
    }

    if (action === 'modal') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const v = validateWallet(interaction.fields?.getTextInputValue?.('wallet')); // never logged, never stored when refused
      if (v.error) return await interaction.editReply(eph(v.error));
      const [st, roles] = await Promise.all([getSettings(guildId), listRoles(guildId)]);
      if (!isOpen(st)) return await interaction.editReply(eph(closedText(st)));
      const el = eligibility(roles, roleIdsOf(interaction.member, guildId)); // re-checked at submit time
      if (!el) return await interaction.editReply(eph(roles.length ? notEligibleText(guildId, roles) : 'Wallet submissions are not ready yet.'));
      const res = await submit(guildId, userId, interaction.user.username, v.wallet, el.label);
      if (!res.ok) {
        if (res.code === 'taken') return await interaction.editReply(eph('❌ This wallet address is already submitted by **another member** of this server. Each wallet can only be used by one member. Please use your own wallet.'));
        if (res.code === 'closed') return await interaction.editReply(eph(closedText(st)));
        return await interaction.editReply(eph('Something went wrong, please press **Submit Wallet** again.'));
      }
      const until = st.deadline ? ` until ${ts(st.deadline, 'f')}` : ' until submissions close';
      if (res.code === 'unchanged') return await interaction.editReply(eph(`✅ That is already your saved wallet for **${el.label}**: \`${v.wallet}\`. Nothing changed.`));
      await submissionLog(interaction.client, guildId, { userId, label: el.label, wallet: v.wallet, isNew: !!res.is_new, mode: st.log_mode });
      return await interaction.editReply(eph(`✅ Your wallet is ${res.is_new ? 'saved' : 'updated'} for **${el.label}**: \`${v.wallet}\`\nYou can update it${until} by pressing **Submit Wallet** again.`));
    }
    return await interaction.reply(eph('Unknown wallet button.'));
  } catch (err) {
    console.error(`wallet ${action}:`, err.message); // never the submitted text
    await adminLog(interaction.client, guildId, '⚠️ Wallet error', [`"${action}" by <@${userId}> failed: ${err.message}${tableHint(err)}`], 0xe74c3c);
    const msg = 'Something went wrong, please try again. Your wallet was not changed.';
    if (interaction.deferred || interaction.replied) return interaction.editReply(eph(msg)).catch(() => {});
    return interaction.reply(eph(msg)).catch(() => {});
  }
}

module.exports = {
  CSV_COLUMNS, CSV_COLUMN_DEFS,
  validateWallet, base58Length, parseDeadline, csvCell, csvLine, short,
  getSettings, saveSettings, isOpen, listRoles, addRole, removeRole, cleanLabel, getSubmission, allSubmissions, removeSubmission, submit,
  roleIdsOf, eligibility, rolesText, walletChannel, walletLogChannelId, publicLogWarning, adminLog, submissionLog,
  panelPayload, refreshPanel, postPanel, fetchMembers, buildExport, stats, handleComponent, tableHint,
  MAX_ROLES,
  _test: { lastPress },
};
