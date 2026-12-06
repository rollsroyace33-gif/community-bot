// Wallet submissions (build wallet-v3; this file must export BUILTIN_LISTS, src/buildCheck.js checks it).
// Everything works WITHOUT slash commands:
//
//   MEMBER PANEL  in the wallet submit channel: one button per list ("Submit OG Wallet", "Submit WL Wallet",
//                 "Submit Free Mint Wallet", ...) + "My wallets". A list's button is shown only when a role is set
//                 for it. A member can submit only in a list whose role they have NOW; one wallet per member per
//                 list (a member with two of the roles submits once in each); in one list a wallet belongs to one
//                 member (the same wallet may be in two lists). Press again to update until the deadline / close.
//   ADMIN PANEL   in the wallet log channel (else the private logs channel): Export <list> CSV, Export all,
//                 Open / Close, Stats, log address mode, Refresh. Manage Server (or the bot owner) only.
//                 Exports are ephemeral files (only the admin who pressed sees them), eligibility re-checked.
//
// The panels are posted and kept up to date by ensurePanels(): from /setup (channel chosen / created, list role
// chosen, "Post / refresh the wallet panels"), from the admin buttons, and at startup (a deleted panel is posted
// again). The message ids are saved per server, so a panel is edited in place and never posted twice.
//
// Lists: the roles table (wallet_roles) maps a role to a list (list_key + label). /setup sets the three built-in
// lists (OG, WL, Free Mint); /wallet roles add can still add more lists. Nothing lives only in memory: the custom
// ids carry only the list key, everything else is read from the database on every press (survives restarts).
// Plan: "wallets" (premium; HΛVØCZ always has it). Tables: supabase/migration_wallets.sql + migration_wallets_v2.sql.
const crypto = require('crypto');
const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, MessageFlags, PermissionFlagsBits, AttachmentBuilder } = require('discord.js');
const supabase = require('./db');
const guilds = require('./guilds');
const plans = require('./plans');
const config = require('./config');
const { getTextChannel } = require('./utils');

const P = PermissionFlagsBits;

// ================================================================ CSV EXPORT FORMAT (change it here)
// The columns of every export, in this order. Change this one line after checking the launchpad's template
// (for example launchmynft). Every name must be a key of CSV_COLUMN_DEFS below.
const CSV_COLUMNS = ['wallet', 'list', 'discord_id', 'discord_username', 'submitted_at'];
// the "wallet only" file that comes with every export (and /wallet export wallet_only:true)
const CSV_WALLET_ONLY_COLUMNS = ['wallet'];
// every column that can be exported: name -> how its value is made
//   r = the saved submission row, m = the member now (null if they left), x = { label } of the row's list
const CSV_COLUMN_DEFS = {
  wallet: (r) => r.wallet,
  list: (r, m, x) => x.label, // the list this wallet was submitted in
  list_key: (r, m, x) => x.key,
  list_at_submit: (r) => r.list_label || '', // the list name saved when they submitted
  discord_id: (r) => r.user_id,
  discord_username: (r, m) => m?.user?.username || r.username || '',
  submitted_at: (r) => toIso(r.created_at),
  updated_at: (r) => toIso(r.updated_at),
};
const CSV_LINE_END = '\n';
// ================================================================

// the three lists /setup offers (role pickers). Any other list can be added with /wallet roles add.
const BUILTIN_LISTS = [
  { key: 'og', label: 'OG', role: 'OG role', priority: 30 },
  { key: 'wl', label: 'WL', role: 'WL role', priority: 20 },
  { key: 'freemint', label: 'Free Mint', role: 'Free Mint Access role', priority: 10 },
];

const COOLDOWN_MS = 3000; // per member, between two presses of the same button
const MAX_ROLES = 25; // mapped roles per server
const MAX_PANEL_LISTS = 20; // buttons on the member panel (4 rows of 5; the 5th row is "My wallets")
const MAX_ADMIN_LISTS = 10; // export buttons on the admin panel (2 rows of 5)
const MAX_DEADLINE_MS = 365 * 24 * 60 * 60 * 1000;
const PAGE = 1000; // Supabase returns at most 1,000 rows per request
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const toIso = (v) => (v ? new Date(v).toISOString() : '');
const unix = (d) => Math.floor(new Date(d).getTime() / 1000);
const ts = (d, f) => `<t:${unix(d)}:${f}>`;
const short = (w) => (w && w.length > 10 ? `${w.slice(0, 4)}…${w.slice(-4)}` : String(w || ''));
const eph = (content, extra = {}) => ({ content: String(content).slice(0, 1990), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] }, ...extra });

function check(error, what) {
  if (error) throw new Error(`wallets ${what}: ${error.message}`);
}
const tableHint = (err) =>
  /wallet|list_key/.test(err?.message || '') && /(does not exist|schema cache|relation|function|column)/i.test(err.message)
    ? ' (run supabase/migration_wallets.sql and then supabase/migration_wallets_v2.sql in Supabase first)'
    : '';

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

// ---------------------------------------------------------------- lists
// "Free Mint" -> "freemint". The SAME rule as wallet_list_key() in supabase/migration_wallets_v2.sql.
function listKey(label) {
  const s = String(label ?? '').replace(/[^A-Za-z0-9]+/g, '').toLowerCase();
  return s || `list${crypto.createHash('md5').update(String(label ?? ''), 'utf8').digest('hex').slice(0, 8)}`;
}
const keyOf = (row) => row.list_key || listKey(row.label ?? row.list_label);
const builtin = (key) => BUILTIN_LISTS.find((b) => b.key === key) || null;

// role rows -> [{ key, label, roleIds, priority }]: OG, WL, Free Mint first, then the others (priority, name)
function listsOf(roles) {
  const map = new Map();
  for (const r of roles || []) {
    const key = keyOf(r);
    if (!map.has(key)) map.set(key, { key, label: String(r.label), roleIds: [], priority: Number(r.priority) || 0 });
    const l = map.get(key);
    l.roleIds.push(String(r.role_id));
    l.priority = Math.max(l.priority, Number(r.priority) || 0);
  }
  const order = (k) => {
    const i = BUILTIN_LISTS.findIndex((b) => b.key === k);
    return i < 0 ? 99 : i;
  };
  return [...map.values()].sort((a, b) => order(a.key) - order(b.key) || b.priority - a.priority || a.label.localeCompare(b.label));
}
// the member's role ids (GuildMember or the raw API member) + @everyone (the server id), so "@everyone" can be a list
function roleIdsOf(member, guildId) {
  const ids = new Set(guildId ? [String(guildId)] : []);
  const r = member?.roles;
  if (Array.isArray(r)) r.forEach((id) => ids.add(String(id)));
  else if (r?.cache) for (const id of r.cache.keys()) ids.add(String(id));
  return ids;
}
const inList = (list, ids) => !!list && list.roleIds.some((id) => ids.has(String(id)));
// the lists a member can submit in now
const listsFor = (lists, ids) => lists.filter((l) => inList(l, ids));
// (kept for /wallet check) the first list the member is in -> { label, key } | null
function eligibility(roles, memberRoleIds) {
  const has = memberRoleIds instanceof Set ? memberRoleIds : new Set(memberRoleIds || []);
  const l = listsFor(listsOf(roles), has)[0];
  return l ? { label: l.label, key: l.key } : null;
}
const roleMention = (guildId, id) => (String(id) === String(guildId) ? '@everyone' : `<@&${id}>`);
const roleMentions = (guildId, list) => list.roleIds.map((id) => roleMention(guildId, id)).join(' or ');
const rolesText = (guildId, lists) => lists.map((l) => `**${l.label}**: ${roleMentions(guildId, l)}`).join('\n');
function closedText(st) {
  if (st.status === 'open' && st.deadline && Date.parse(st.deadline) <= Date.now()) return `⏰ Wallet submissions closed at the deadline (${ts(st.deadline, 'f')}).`;
  return '🔒 Wallet submissions are closed right now.';
}

// ---------------------------------------------------------------- database (every query scoped by guild_id)
const DEFAULT_SETTINGS = { status: 'closed', deadline: null, log_mode: 'full', panel_channel_id: null, panel_message_id: null, admin_panel_channel_id: null, admin_panel_message_id: null };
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
// /wallet roles add: map a role to a list (the list key comes from the name)
async function addRole(guildId, roleId, label, priority = 0) {
  const g = guilds.gid(guildId);
  const roles = await listRoles(g);
  if (!roles.some((r) => r.role_id === String(roleId)) && roles.length >= MAX_ROLES) return { error: `A server can map at most ${MAX_ROLES} roles. Remove one first.` };
  const b = builtin(listKey(label));
  const row = { guild_id: g, role_id: String(roleId), label: b ? b.label : label, list_key: listKey(label), priority };
  const { data, error } = await supabase.from('wallet_roles').upsert(row, { onConflict: 'guild_id,role_id' }).select().maybeSingle();
  check(error, 'add role');
  return { row: data || row };
}
async function removeRole(guildId, roleId) {
  const { data, error } = await supabase.from('wallet_roles').delete().eq('guild_id', guilds.gid(guildId)).eq('role_id', String(roleId)).select();
  check(error, 'remove role');
  return (data || []).length;
}
// /setup: THE role of a built-in list (OG / WL / Free Mint). roleId null = the list is switched off.
// -> { ok, previous: [role ids] } | { error }
async function setListRole(guildId, key, roleId, { managed = false } = {}) {
  const g = guilds.gid(guildId);
  const b = builtin(key);
  if (!b) return { error: 'Unknown list.' };
  const roles = await listRoles(g);
  const id = roleId ? String(roleId) : '';
  if (id) {
    if (managed) return { error: 'That role belongs to a bot or integration. Choose a normal member role.' };
    const other = roles.find((r) => String(r.role_id) === id && keyOf(r) !== key);
    if (other) return { error: `<@&${id}> is already the role of the **${other.label}** list. Each list needs its own role: choose a different one.` };
  }
  const previous = roles.filter((r) => keyOf(r) === key && String(r.role_id) !== id).map((r) => String(r.role_id));
  for (const old of previous) {
    const { error } = await supabase.from('wallet_roles').delete().eq('guild_id', g).eq('role_id', old);
    check(error, 'set list role');
  }
  if (id) {
    const { error } = await supabase.from('wallet_roles').upsert({ guild_id: g, role_id: id, label: b.label, list_key: key, priority: b.priority }, { onConflict: 'guild_id,role_id' }).select().maybeSingle();
    check(error, 'set list role');
  }
  return { ok: true, previous };
}

async function getSubmission(guildId, userId, key) {
  const { data, error } = await supabase.from('wallet_submissions').select('*').eq('guild_id', guilds.gid(guildId)).eq('user_id', String(userId)).eq('list_key', String(key)).maybeSingle();
  check(error, 'read');
  return data || null;
}
async function getSubmissions(guildId, userId) {
  const { data, error } = await supabase.from('wallet_submissions').select('*').eq('guild_id', guilds.gid(guildId)).eq('user_id', String(userId));
  check(error, 'read');
  return data || [];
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
// key given: only that list; no key: every list of that member -> the removed rows
async function removeSubmission(guildId, userId, key = null) {
  let q = supabase.from('wallet_submissions').delete().eq('guild_id', guilds.gid(guildId)).eq('user_id', String(userId));
  if (key) q = q.eq('list_key', String(key));
  const { data, error } = await q.select();
  check(error, 'remove');
  return data || [];
}
// THE one way a wallet is saved: the database function checks open / deadline / duplicate and saves, atomically
async function submit(guildId, userId, username, wallet, key, label) {
  const { data, error } = await supabase.rpc('wallet_submit_list', { p_guild: guilds.gid(guildId), p_user: String(userId), p_username: String(username || '').slice(0, 100), p_wallet: wallet, p_list_key: String(key), p_label: String(label) });
  check(error, 'wallet_submit_list');
  return typeof data === 'string' ? JSON.parse(data) : data || {};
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
const permText = (id, missing) => `⚠️ I cannot post in <#${id}>: I am missing **${missing.join(', ')}** there. Fix: Server Settings > Roles > Vexo (or that channel's permissions) > turn ${missing.length === 1 ? 'it' : 'them'} on.`;
// the wallet submit channel -> { channel } | { error }
async function walletChannel(client, guild) {
  const guildId = String(guild.id);
  const s = guilds.settings(guildId);
  const id = guilds.getFeatureChannel(s, 'wallet'); // /setup first, .env only in HΛVØCZ, never the shop
  if (!id) return { error: `Wallet channel not set, run /setup${s.isHome ? ' (or set WALLET_CHANNEL_ID)' : ''}.` };
  const channel = await ownChannel(client, guildId, id);
  if (!channel) return { error: `I cannot find the wallet channel <#${id}> in this server. Run /setup and choose the Wallet submit channel again.` };
  const missing = missingPerms(guild, channel, POST_NEED);
  if (missing.length) return { error: permText(id, missing) };
  return { channel };
}
// where submission lines AND the admin panel go: the wallet log channel, else the private logs channel
function walletLogChannelId(guildId) {
  const s = guilds.settings(guildId);
  return guilds.getFeatureChannel(s, 'walletLog') || guilds.getFeatureChannel(s, 'logs');
}
// /setup: a short warning when the chosen wallet log channel can be seen by everyone
function publicLogWarning(guild, channel) {
  try {
    const everyone = guild?.roles?.everyone;
    if (channel?.permissionsFor && everyone && channel.permissionsFor(everyone)?.has(P.ViewChannel)) {
      return '\n⚠️ **Everyone can see this channel**, so the wallet addresses posted there are public. Choose a private staff channel, or press **Log: full addresses** on the wallet admin panel to show shortened addresses.';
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
// one line per submit / update in the wallet log channel: list, member, wallet, new / updated, time
async function submissionLog(client, guildId, { userId, label, wallet, isNew, mode }) {
  try {
    const ch = await ownChannel(client, guildId, walletLogChannelId(guildId));
    if (!ch) return;
    const shown = mode === 'short' ? short(wallet) : wallet;
    await ch.send({ content: `**${label}** · <@${userId}> · \`${shown}\` · ${isNew ? '🆕 **New**' : '🔄 **Updated**'} · ${ts(Date.now(), 'f')}`, allowedMentions: { parse: [] } });
  } catch (err) {
    console.error('wallet submission log:', err.message);
  }
}

// ---------------------------------------------------------------- the two panels
function statusText(st) {
  if (isOpen(st)) return st.deadline ? `🟢 **Open** until ${ts(st.deadline, 'f')} (${ts(st.deadline, 'R')})` : '🟢 **Open** (no deadline set)';
  return st.status === 'open' && st.deadline ? `🔴 **Closed** (deadline ${ts(st.deadline, 'f')} has passed)` : '🔴 **Closed**';
}
const rowsOf = (buttons) => {
  const rows = [];
  for (let i = 0; i < buttons.length; i += 5) rows.push(new ActionRowBuilder().addComponents(...buttons.slice(i, i + 5)));
  return rows;
};
// the member panel: one Submit button per list that has a role
function panelPayload(guildId, st, lists) {
  const open = isOpen(st);
  const shown = lists.slice(0, MAX_PANEL_LISTS);
  const who = shown.length ? rolesText(guildId, shown) : '*The team has not chosen the list roles yet.*';
  const embed = new EmbedBuilder()
    .setTitle('💼 Wallet Submission')
    .setColor(open ? 0x2ecc71 : 0x95a5a6)
    .setDescription(
      [
        'Submit your **public Solana wallet address** for the list you are on.',
        '',
        `**Status:** ${statusText(st)}`,
        '',
        '**Lists** (each button needs that list\'s role):',
        who,
        '',
        'Press the button of **your** list and paste your address. You can press it again to **update** your wallet until submissions close. Have two of these roles? Submit one wallet in **each** list. In one list, a wallet can be used by only one member.',
        '',
        `⚠️ **Only your public address.** ${NEVER_SHARE}`,
      ].join('\n').slice(0, 4000)
    )
    .setFooter({ text: 'Press "My wallets" to see what you submitted.' });
  const buttons = shown.map((l) => new ButtonBuilder().setCustomId(`wl:s:${l.key}`).setLabel(`Submit ${l.label} Wallet`.slice(0, 80)).setEmoji('💼').setStyle(ButtonStyle.Success).setDisabled(!open));
  const rows = rowsOf(buttons);
  rows.push(new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('wl:mine').setLabel('My wallets').setStyle(ButtonStyle.Secondary)));
  return { embeds: [embed], components: rows, allowedMentions: { parse: [] } };
}
// the admin panel: exports, open / close, stats, log mode, refresh
function adminPayload(guildId, st, lists, counts) {
  const shown = lists.slice(0, MAX_ADMIN_LISTS);
  const countLine = (l) => `**${l.label}** (${roleMentions(guildId, l)}): ${counts ? counts.get(l.key) || 0 : '?'}`;
  const embed = new EmbedBuilder()
    .setTitle('🛠️ Wallet submissions · admin')
    .setColor(0x34495e)
    .setDescription(
      [
        `**Status:** ${statusText(st)}`,
        `**Log:** ${st.log_mode === 'short' ? 'shortened addresses (abcd…wxyz)' : 'full addresses'}`,
        '',
        '**Wallets per list:**',
        lists.length ? lists.map(countLine).join('\n') : '*No list has a role yet: run /setup and choose the OG / WL / Free Mint Access roles.*',
        counts ? `-# counts as of ${ts(Date.now(), 'R')} · press Stats to update` : '',
        '',
        'Only admins (Manage Server) can use these buttons. Exports are files **only you** see; members who lost the list role or left are left out (the reply says how many).',
      ].filter((x) => x !== null).join('\n').slice(0, 4000)
    );
  const exportButtons = shown.map((l) => new ButtonBuilder().setCustomId(`wl:a:x:${l.key}`).setLabel(`Export ${l.label} CSV`.slice(0, 80)).setEmoji('📤').setStyle(ButtonStyle.Primary));
  const rows = rowsOf(exportButtons);
  const open = isOpen(st);
  rows.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('wl:a:x:*').setLabel('Export all (list column)').setEmoji('📦').setStyle(ButtonStyle.Primary),
      open ? new ButtonBuilder().setCustomId('wl:a:close').setLabel('Close submissions').setEmoji('🔴').setStyle(ButtonStyle.Danger) : new ButtonBuilder().setCustomId('wl:a:open').setLabel('Open submissions').setEmoji('🟢').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('wl:a:stats').setLabel('Stats').setEmoji('📊').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('wl:a:log').setLabel(st.log_mode === 'short' ? 'Log: short addresses' : 'Log: full addresses').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('wl:a:ref').setLabel('Refresh panels').setEmoji('🔄').setStyle(ButtonStyle.Secondary)
    )
  );
  return { embeds: [embed], components: rows, allowedMentions: { parse: [] } };
}

// one panel at a time per server (two /setup clicks at once never post two panels)
const locks = new Map();
function withLock(guildId, fn) {
  const run = (locks.get(guildId) || Promise.resolve()).catch(() => {}).then(fn);
  locks.set(guildId, run);
  run.catch(() => {}).finally(() => locks.get(guildId) === run && locks.delete(guildId));
  return run;
}
const isGone = (err) => [10003, 10008].includes(err?.code) || /Unknown (Message|Channel)/i.test(String(err?.message));
const FIELDS = { member: ['panel_channel_id', 'panel_message_id'], admin: ['admin_panel_channel_id', 'admin_panel_message_id'] };
// edit the saved panel message, or post it (again) and save its id. Never two: the old one is only replaced when
// Discord says it is gone (deleted) or it is in another channel (then the old one is deleted after the new post).
// -> { status: 'posted' | 'updated' | 'recreated' | 'moved' | 'no_channel' | 'error', channelId, error }
async function syncOne(client, guild, kind, st, payload, targetId) {
  const guildId = String(guild.id);
  const [chField, msgField] = FIELDS[kind];
  if (!targetId) return { status: 'no_channel' };
  const target = await ownChannel(client, guildId, targetId);
  if (!target) return { status: 'error', channelId: String(targetId), error: `I cannot find <#${targetId}> in this server. Run /setup and choose the channel again.` };
  const missing = missingPerms(guild, target, POST_NEED);
  if (missing.length) return { status: 'error', channelId: String(target.id), error: permText(target.id, missing) };
  let old = null; // the saved message, if it still exists
  if (st[msgField]) {
    const oldCh = String(st[chField] || '') === String(target.id) ? target : await ownChannel(client, guildId, st[chField]);
    if (oldCh) {
      try {
        old = await oldCh.messages.fetch(st[msgField]);
      } catch (err) {
        if (!isGone(err)) throw err; // Discord did not answer: do NOT post a second panel
      }
    }
  }
  if (old && String(st[chField]) === String(target.id)) {
    try {
      await old.edit(payload());
      return { status: 'updated', channelId: String(target.id) };
    } catch (err) {
      if (!isGone(err)) throw err;
      old = null; // deleted a moment ago: post it again below
    }
  }
  const message = await target.send(payload());
  await saveSettings(guildId, { [chField]: String(target.id), [msgField]: String(message.id) });
  if (old) await Promise.resolve(old.delete?.()).catch(() => {}); // the panel moved to another channel: the old one goes
  return { status: old ? 'moved' : st[msgField] ? 'recreated' : 'posted', channelId: String(target.id) };
}
async function countsByList(guildId) {
  const counts = new Map();
  for (const r of await allSubmissions(guildId)) counts.set(keyOf({ list_key: r.list_key, label: r.list_label }), (counts.get(keyOf({ list_key: r.list_key, label: r.list_label })) || 0) + 1);
  return counts;
}
// post or update BOTH panels of this server. Never throws. -> { member, admin } (see syncOne) | { locked: true }
async function ensurePanels(client, guild) {
  const guildId = String(guild.id);
  if (!plans.hasFeature(guildId, 'wallets')) return { locked: true, member: { status: 'locked' }, admin: { status: 'locked' } };
  return withLock(guildId, async () => {
    const out = {};
    let st;
    let lists;
    try {
      const [s, roles] = await Promise.all([getSettings(guildId), listRoles(guildId)]);
      st = s;
      lists = listsOf(roles);
    } catch (err) {
      const e = { status: 'error', error: `${err.message}${tableHint(err)}` };
      return { member: e, admin: e };
    }
    const memberId = guilds.getFeatureChannel(guilds.settings(guildId), 'wallet');
    try {
      out.member = await syncOne(client, guild, 'member', st, () => panelPayload(guildId, st, lists), memberId);
    } catch (err) {
      out.member = { status: 'error', error: err.message };
    }
    const adminId = walletLogChannelId(guildId);
    if (adminId && String(adminId) === String(memberId)) {
      out.admin = { status: 'error', error: 'The wallet log channel is the same as the wallet submit channel. Choose a PRIVATE wallet log channel in /setup.' };
    } else {
      try {
        const counts = await countsByList(guildId).catch(() => null);
        out.admin = await syncOne(client, guild, 'admin', st, () => adminPayload(guildId, st, lists, counts), adminId);
      } catch (err) {
        out.admin = { status: 'error', error: err.message };
      }
    }
    for (const [k, r] of Object.entries(out)) if (r.status === 'error') console.error(`[wallets] ${k} panel in guild ${guildId}: ${r.error}`);
    return out;
  });
}
// one or two short lines for /setup and the admin buttons
function panelNote(r) {
  if (!r || r.locked) return r?.locked ? plans.lockedText(true) : '';
  const word = { posted: 'posted', updated: 'updated', recreated: 'posted again', moved: 'moved' };
  const part = (name, x) => {
    if (!x) return '';
    if (x.status === 'error') return `⚠️ ${name}: ${x.error}`;
    if (x.status === 'no_channel') return `${name}: no channel set (choose it in /setup).`;
    return `✅ ${name} ${word[x.status] || x.status} in <#${x.channelId}>.`;
  };
  return [part('Wallet panel', r.member), part('Wallet admin panel', r.admin)].filter(Boolean).join('\n');
}
// (kept) edit the panels after a change -> true when the member panel is there
async function refreshPanel(client, guildId) {
  const guild = client?.guilds?.cache?.get?.(String(guildId));
  if (!guild) return false;
  const r = await ensurePanels(client, guild);
  return ['updated', 'posted', 'recreated', 'moved'].includes(r.member?.status);
}
// (kept for /wallet panel) -> { message?, channel, settings, lists } | { error }
async function postPanel(client, guild) {
  const ch = await walletChannel(client, guild);
  if (ch.error) return { error: ch.error };
  const r = await ensurePanels(client, guild);
  if (r.member?.status === 'error') return { error: r.member.error };
  return { channel: ch.channel, result: r, settings: await getSettings(guild.id), lists: listsOf(await listRoles(guild.id)) };
}
// bot start: every server that uses wallet submissions (a saved panel or a list role) and has a wallet channel
// gets its panels checked; a deleted panel is posted again. Never throws. -> { checked, posted, failed }
async function startupPanels(client) {
  const out = { checked: 0, posted: 0, failed: 0 };
  for (const guild of client.guilds.cache.values()) {
    const guildId = String(guild.id);
    try {
      if (!plans.hasFeature(guildId, 'wallets')) continue;
      if (!guilds.getFeatureChannel(guilds.settings(guildId), 'wallet')) continue;
      const [st, roles] = await Promise.all([getSettings(guildId), listRoles(guildId)]);
      if (!st.panel_message_id && !st.admin_panel_message_id && !roles.length) continue; // this server does not use it
      out.checked++;
      const r = await ensurePanels(client, guild);
      const statuses = [r.member?.status, r.admin?.status];
      if (statuses.some((s) => ['posted', 'recreated', 'moved'].includes(s))) out.posted++;
      if (statuses.includes('error')) out.failed++;
    } catch (err) {
      out.failed++;
      console.error(`[wallets] panel check in guild ${guildId}: ${err.message}${tableHint(err)}`);
      if (tableHint(err)) break; // the tables are not there: one line is enough
    }
  }
  return out;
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
    const unique = [...new Set(ids)];
    for (let i = 0; i < unique.length; i += 100) {
      const got = await guild.members.fetch({ user: unique.slice(i, i + 100) });
      for (const [id, m] of got) map.set(String(id), m);
    }
    return map;
  } catch (err) {
    console.error('wallet export members:', err.message);
    return null;
  }
}

// o: { list (key or name), walletOnly, header (default true), includeIneligible, columns }
// -> { csv, count, skipped, membersChecked, columns, list } | { error }
// Each row is checked NOW: the member must still be in the server AND still have a role of that row's list.
async function buildExport(guild, o = {}) {
  const guildId = String(guild.id);
  const columns = o.walletOnly ? CSV_WALLET_ONLY_COLUMNS : o.columns || CSV_COLUMNS;
  const bad = columns.filter((c) => !CSV_COLUMN_DEFS[c]);
  if (bad.length) return { error: `Unknown CSV column(s): ${bad.join(', ')}. Fix CSV_COLUMNS in src/wallets.js.` };
  const [rows, roles] = await Promise.all([allSubmissions(guildId), listRoles(guildId)]);
  const lists = listsOf(roles);
  let wanted = null;
  if (o.list) {
    const w = String(o.list).trim().toLowerCase();
    wanted = lists.find((l) => l.key === w || l.label.toLowerCase() === w || l.key === listKey(w)) || null;
    if (!wanted) return { error: `There is no list called "${String(o.list).slice(0, 40)}". Lists: ${lists.map((l) => l.label).join(', ') || 'none (choose the list roles in /setup)'}.` };
  }
  const mine = rows.filter((r) => !wanted || keyOf({ list_key: r.list_key, label: r.list_label }) === wanted.key);
  const members = await fetchMembers(guild, mine.map((r) => String(r.user_id)));
  const lines = o.header === false ? [] : [csvLine(columns)];
  let count = 0;
  let skipped = 0;
  for (const r of mine) {
    const key = keyOf({ list_key: r.list_key, label: r.list_label });
    const list = lists.find((l) => l.key === key) || null;
    const m = members ? members.get(String(r.user_id)) || null : null;
    // member list unreadable = kept (the reply says it was not re-checked)
    const eligible = !members || (!!m && inList(list, roleIdsOf(m, guildId)));
    if (!eligible && !o.includeIneligible) {
      skipped++;
      continue;
    }
    lines.push(csvLine(columns.map((c) => CSV_COLUMN_DEFS[c](r, m, { label: list?.label || r.list_label || key, key }))));
    count++;
  }
  return { csv: lines.join(CSV_LINE_END) + (lines.length ? CSV_LINE_END : ''), count, skipped, membersChecked: !!members, columns, list: wanted };
}
const fileSafe = (s) => String(s).replace(/[^\w-]+/g, '_').slice(0, 20);

async function stats(guildId) {
  const [rows, roles, st] = await Promise.all([allSubmissions(guildId), listRoles(guildId), getSettings(guildId)]);
  const lists = listsOf(roles);
  const byList = new Map(lists.map((l) => [l.label, 0]));
  for (const r of rows) {
    const key = keyOf({ list_key: r.list_key, label: r.list_label });
    const label = lists.find((l) => l.key === key)?.label || r.list_label || '(no list)';
    byList.set(label, (byList.get(label) || 0) + 1);
  }
  return { total: rows.length, unique: new Set(rows.map((r) => r.wallet)).size, members: new Set(rows.map((r) => r.user_id)).size, byList, roles, lists, settings: st };
}
function statsText(s, logId) {
  const lists = [...s.byList.entries()].map(([l, n]) => `**${l}**: ${n}`).join('\n') || 'no lists yet';
  return [`**Wallet submissions** · ${statusText(s.settings)}`, `Total submissions: **${s.total}** · members: **${s.members}** · unique wallets: **${s.unique}**`, '**Per list:**', lists, `Log: ${logId ? `<#${logId}>` : 'not set'} · ${s.settings.log_mode === 'short' ? 'shortened' : 'full'} addresses`].join('\n');
}

// ---------------------------------------------------------------- buttons + modals
const lastPress = new Map(); // `${guildId}:${userId}:${action}` -> time
function allowPress(key, now = Date.now()) {
  if (now - (lastPress.get(key) || 0) < COOLDOWN_MS) return false;
  lastPress.set(key, now);
  if (lastPress.size > 5000) for (const [k, t] of lastPress) if (now - t > 60000) lastPress.delete(k);
  return true;
}
function walletModal(list, current) {
  const input = new TextInputBuilder()
    .setCustomId('wallet')
    .setLabel('Your PUBLIC Solana wallet address')
    .setPlaceholder('Public address only. NEVER your seed phrase or private key.')
    .setStyle(TextInputStyle.Short)
    .setMinLength(1)
    .setMaxLength(1000) // long enough to catch a pasted seed phrase / key and refuse it
    .setRequired(true);
  if (current) input.setValue(current);
  return new ModalBuilder().setCustomId(`wl:m:${list.key}`).setTitle(`${list.label} wallet`.slice(0, 45)).addComponents(new ActionRowBuilder().addComponents(input));
}
function deadlineModal() {
  const input = new TextInputBuilder().setCustomId('deadline').setLabel('Deadline (optional)').setPlaceholder('3d, 24h, 2026-12-24 18:00 (UTC). Empty = no deadline').setStyle(TextInputStyle.Short).setMaxLength(60).setRequired(false);
  return new ModalBuilder().setCustomId('wl:a:om').setTitle('Open wallet submissions').addComponents(new ActionRowBuilder().addComponents(input));
}
const isAdmin = (interaction) => !!interaction.memberPermissions?.has(P.ManageGuild) || (!!config.ownerId && String(interaction.user?.id) === config.ownerId);
const notInListText = (guildId, list, mineLists) =>
  `🙏 This list is only for ${roleMentions(guildId, list)} holders.${mineLists.length ? ` You can submit in: ${mineLists.map((l) => `**${l.label}**`).join(', ')}.` : ''}`;
// the old v1 button / modal (one "Submit Wallet" for everyone): the list is the member's only list, if they have one
function legacyList(lists, ids) {
  const mine = listsFor(lists, ids);
  return mine.length === 1 ? mine[0] : null;
}

// the admin buttons ("wl:a:...") and the Open modal
async function handleAdmin(interaction, parts) {
  const guildId = String(interaction.guildId);
  const guild = interaction.guild;
  const client = interaction.client;
  const by = String(interaction.user.id);
  const [, , action, key] = parts;
  if (!isAdmin(interaction)) return interaction.reply(eph('Only admins (Manage Server) can use the wallet admin buttons.'));
  if (action === 'open') {
    const ch = await walletChannel(client, guild);
    if (ch.error) return interaction.reply(eph(ch.error));
    return interaction.showModal(deadlineModal());
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const say = (text, extra = {}) => interaction.editReply(eph(text, extra));
  if (action === 'om') {
    const text = String(interaction.fields?.getTextInputValue?.('deadline') || '').trim();
    let deadline = null;
    if (text) {
      const d = parseDeadline(text);
      if (d.error) return say(`${d.error}\nNothing changed: press **Open submissions** again.`);
      deadline = d.at.toISOString();
    }
    const st = await saveSettings(guildId, { status: 'open', deadline, updated_by: by });
    await adminLog(client, guildId, '🟢 Wallet submissions opened', [`By <@${by}> · ${deadline ? `deadline ${ts(deadline, 'f')}` : 'no deadline'}`]);
    const r = await ensurePanels(client, guild);
    return say(`${statusText(st)}.\n${panelNote(r)}`);
  }
  if (action === 'close') {
    const st = await saveSettings(guildId, { status: 'closed', updated_by: by });
    await adminLog(client, guildId, '🔴 Wallet submissions closed', [`By <@${by}>.`]);
    const r = await ensurePanels(client, guild);
    return say(`${statusText(st)}. Saved wallets are kept: export them with the Export buttons.\n${panelNote(r)}`);
  }
  if (action === 'log') {
    const st = await getSettings(guildId);
    const mode = st.log_mode === 'short' ? 'full' : 'short';
    await saveSettings(guildId, { log_mode: mode, updated_by: by });
    await adminLog(client, guildId, '💼 Wallet log mode changed', [`Now: **${mode}** addresses, by <@${by}>.`]);
    await ensurePanels(client, guild);
    return say(`✅ The wallet log now shows **${mode === 'short' ? 'shortened (abcd…wxyz)' : 'full'}** addresses.`);
  }
  if (action === 'stats') {
    const s = await stats(guildId);
    await ensurePanels(client, guild); // the counts on the admin panel are updated too
    return say(statsText(s, walletLogChannelId(guildId)));
  }
  if (action === 'ref') {
    const r = await ensurePanels(client, guild);
    return say(panelNote(r) || 'Nothing to refresh.');
  }
  if (action === 'x') {
    const all = !key || key === '*';
    const o = { list: all ? null : key };
    const full = await buildExport(guild, o);
    if (full.error) return say(full.error);
    const walletOnly = await buildExport(guild, { ...o, walletOnly: true });
    const name = all ? 'all' : fileSafe(full.list.label);
    const what = all ? 'all lists' : `the **${full.list.label}** list`;
    const excluded = full.skipped ? `\n${full.skipped} excluded (lost the list role or left the server).` : '';
    const notChecked = full.membersChecked ? '' : '\n⚠️ I could not read the member list, so roles were NOT re-checked.';
    if (!full.count) return say(`No wallets to export for ${what}.${excluded}${notChecked}`);
    const date = new Date().toISOString().slice(0, 10);
    await adminLog(client, guildId, '📤 Wallets exported', [`${full.count} wallet(s) · ${all ? 'all lists' : `list ${full.list.label}`} · ${full.skipped} excluded · by <@${by}> (admin panel)`]);
    return say(`📤 **${full.count}** wallet(s) for ${what} · columns: \`${full.columns.join(',')}\` (+ a wallet-only file)${excluded}${notChecked}`, {
      files: [
        new AttachmentBuilder(Buffer.from(full.csv, 'utf8'), { name: `wallets-${name}-${date}.csv` }),
        new AttachmentBuilder(Buffer.from(walletOnly.csv, 'utf8'), { name: `wallets-${name}-${date}-wallet-only.csv` }),
      ],
    });
  }
  return say('Unknown wallet admin button.');
}

// every component / modal whose customId starts with "wl:" (routed from events/interactionCreate.js after the feature lock)
//   wl:s:<list>  Submit button of a list (opens the modal)      wl:m:<list>  the modal (saves)
//   wl:mine      My wallets                                      wl:a:...     the admin panel
//   wl:submit / wl:modal  the old v1 panel (works when the member is on exactly one list)
async function handleComponent(interaction) {
  if (interaction.user?.bot) return null; // bots never submit
  const guildId = String(interaction.guildId);
  const userId = String(interaction.user.id);
  const parts = String(interaction.customId).split(':');
  const action = parts[1];
  try {
    if (!plans.hasFeature(guildId, 'wallets')) return await interaction.reply(eph(plans.lockedText(isAdmin(interaction))));
    if (!allowPress(`${guildId}:${userId}:${parts.slice(1).join(':')}`)) return await interaction.reply(eph('⏳ Easy, one click at a time. Try again in a few seconds.'));
    if (action === 'a') return await handleAdmin(interaction, parts);

    if (action === 's' || action === 'submit') {
      // the modal must be the FIRST answer, so everything is read in one go
      const [st, roles] = await Promise.all([getSettings(guildId), listRoles(guildId)]);
      if (!isOpen(st)) {
        if (st.status === 'open') refreshPanel(interaction.client, guildId).catch(() => {}); // the deadline passed: show it on the panel
        return await interaction.reply(eph(closedText(st)));
      }
      const lists = listsOf(roles);
      const ids = roleIdsOf(interaction.member, guildId);
      if (!lists.length) return await interaction.reply(eph('Wallet submissions are not ready yet: the team has not chosen the list roles.'));
      const list = action === 's' ? lists.find((l) => l.key === parts[2]) : legacyList(lists, ids);
      if (!list) {
        if (action === 'submit') {
          const mine = listsFor(lists, ids);
          refreshPanel(interaction.client, guildId).catch(() => {});
          return await interaction.reply(eph(mine.length ? 'This panel is outdated. Please use the new panel: it has one button per list.' : `🙏 Sorry, you are not on any list. The lists:\n${rolesText(guildId, lists)}`.slice(0, 1900)));
        }
        refreshPanel(interaction.client, guildId).catch(() => {});
        return await interaction.reply(eph('This list is not open for submissions any more.'));
      }
      if (!inList(list, ids)) return await interaction.reply(eph(notInListText(guildId, list, listsFor(lists, ids))));
      const mine = await getSubmission(guildId, userId, list.key);
      return await interaction.showModal(walletModal(list, mine?.wallet));
    }

    if (action === 'mine') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const [rows, st, roles] = await Promise.all([getSubmissions(guildId, userId), getSettings(guildId), listRoles(guildId)]);
      const lists = listsOf(roles);
      const can = listsFor(lists, roleIdsOf(interaction.member, guildId));
      const canText = can.length ? `Lists you can submit in now: ${can.map((l) => `**${l.label}**`).join(', ')}.` : 'You do not have any list role right now.';
      if (!rows.length) return await interaction.editReply(eph(`You have not submitted a wallet yet. ${canText}`));
      const lines = rows.map((r) => {
        const key = keyOf({ list_key: r.list_key, label: r.list_label });
        const label = lists.find((l) => l.key === key)?.label || r.list_label || key;
        return `**${label}**: \`${r.wallet}\` · submitted ${ts(r.created_at, 'f')}${r.updated_at && r.updated_at !== r.created_at ? ` · updated ${ts(r.updated_at, 'f')}` : ''}`;
      });
      return await interaction.editReply(eph(`💼 Your wallets:\n${lines.join('\n')}\n${canText}${isOpen(st) ? '\nYou can update a wallet with its list button until submissions close.' : ''}`));
    }

    if (action === 'm' || action === 'modal') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const v = validateWallet(interaction.fields?.getTextInputValue?.('wallet')); // never logged, never stored when refused
      if (v.error) return await interaction.editReply(eph(v.error));
      const [st, roles] = await Promise.all([getSettings(guildId), listRoles(guildId)]);
      if (!isOpen(st)) return await interaction.editReply(eph(closedText(st)));
      const lists = listsOf(roles);
      const ids = roleIdsOf(interaction.member, guildId); // re-checked at submit time
      const list = action === 'm' ? lists.find((l) => l.key === parts[2]) : legacyList(lists, ids);
      if (!list) return await interaction.editReply(eph('This list is not open for submissions any more. Nothing was saved.'));
      if (!inList(list, ids)) return await interaction.editReply(eph(notInListText(guildId, list, listsFor(lists, ids))));
      const res = await submit(guildId, userId, interaction.user.username, v.wallet, list.key, list.label);
      if (!res.ok) {
        if (res.code === 'taken') return await interaction.editReply(eph(`❌ This wallet address is already submitted in the **${list.label}** list by **another member**. In one list, each wallet can be used by only one member. Please use your own wallet.`));
        if (res.code === 'closed') return await interaction.editReply(eph(closedText(st)));
        return await interaction.editReply(eph(`Something went wrong, please press **Submit ${list.label} Wallet** again.`));
      }
      const until = st.deadline ? ` until ${ts(st.deadline, 'f')}` : ' until submissions close';
      if (res.code === 'unchanged') return await interaction.editReply(eph(`✅ That is already your saved wallet for **${list.label}**: \`${v.wallet}\`. Nothing changed.`));
      await submissionLog(interaction.client, guildId, { userId, label: list.label, wallet: v.wallet, isNew: !!res.is_new, mode: st.log_mode });
      return await interaction.editReply(eph(`✅ Your wallet is ${res.is_new ? 'saved' : 'updated'} for **${list.label}**: \`${v.wallet}\`\nYou can update it${until} by pressing **Submit ${list.label} Wallet** again.`));
    }
    return await interaction.reply(eph('Unknown wallet button.'));
  } catch (err) {
    console.error(`wallet ${action}:`, err.message); // never the submitted text
    await adminLog(interaction.client, guildId, '⚠️ Wallet error', [`"${parts.slice(1, 3).join(':')}" by <@${userId}> failed: ${err.message}${tableHint(err)}`], 0xe74c3c);
    const msg = 'Something went wrong, please try again. Your wallet was not changed.';
    if (interaction.deferred || interaction.replied) return interaction.editReply(eph(msg)).catch(() => {});
    return interaction.reply(eph(msg)).catch(() => {});
  }
}

module.exports = {
  CSV_COLUMNS, CSV_WALLET_ONLY_COLUMNS, CSV_COLUMN_DEFS, BUILTIN_LISTS,
  validateWallet, base58Length, parseDeadline, csvCell, csvLine, short, listKey, listsOf, listsFor, inList,
  getSettings, saveSettings, isOpen, listRoles, addRole, removeRole, setListRole, cleanLabel, getSubmission, getSubmissions, allSubmissions, removeSubmission, submit,
  roleIdsOf, eligibility, rolesText, statusText, walletChannel, walletLogChannelId, publicLogWarning, adminLog, submissionLog,
  panelPayload, adminPayload, ensurePanels, panelNote, refreshPanel, postPanel, startupPanels, fetchMembers, buildExport, stats, statsText, handleComponent, tableHint, isAdmin,
  MAX_ROLES,
  _test: { lastPress, locks },
};
