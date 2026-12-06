// /wallet: wallet submissions (admins). Optional: everything also works without it, through /setup (list roles,
// channels, "Post / refresh the wallet panels") and the admin panel in the wallet log channel. Logic: src/wallets.js.
//   /wallet panel | open [deadline] | close | remove user [list] | stats | check user | export [list] [wallet_only] [header] [include_ineligible]
//   /wallet logmode mode | /wallet roles add role label [priority] | remove role | list
// Manage Server or the bot owner only. Members use the "Submit <list> Wallet" buttons on the panel.
const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags, AttachmentBuilder } = require('discord.js');
const wallets = require('../wallets');
const guilds = require('../guilds');

const t = (d, f) => `<t:${Math.floor(new Date(d).getTime() / 1000)}:${f}>`;
const panelHint = async (interaction) => `\n${wallets.panelNote(await wallets.ensurePanels(interaction.client, interaction.guild))}`;
// a list given by name or key -> the list | null
const findList = (lists, text) => {
  const w = String(text || '').trim().toLowerCase();
  return lists.find((l) => l.key === w || l.label.toLowerCase() === w || l.key === wallets.listKey(w)) || null;
};

async function run(interaction, say) {
  const group = interaction.options.getSubcommandGroup(false);
  const sub = interaction.options.getSubcommand();
  const guild = interaction.guild;
  const guildId = guilds.gid(interaction);
  const by = interaction.user.id;
  const client = interaction.client;
  const roleTag = (id) => (String(id) === guildId ? '@everyone' : `<@&${id}>`);

  if (group === 'roles') {
    if (sub === 'list') {
      const roles = await wallets.listRoles(guildId);
      if (!roles.length) return say('No roles are mapped yet. Choose the OG / WL / Free Mint Access roles in `/setup`, or add one with `/wallet roles add role:@OG label:OG`.');
      const lines = roles.map((r) => `**${r.label}** · ${roleTag(r.role_id)} · priority ${r.priority}${String(r.role_id) !== guildId && guild?.roles?.cache && !guild.roles.cache.has(String(r.role_id)) ? ' · ⚠️ role deleted' : ''}`);
      return say(`**Wallet lists** (one Submit button per list; a member can submit in every list whose role they have):\n${lines.join('\n')}`);
    }
    const role = interaction.options.getRole('role');
    if (!role) return say('Choose a role.');
    if (sub === 'add') {
      if (role.managed) return say('That role belongs to a bot or integration. Choose a normal member role.');
      const label = wallets.cleanLabel(interaction.options.getString('label'));
      if (!label) return say('The list name must be 1 to 32 characters: letters, numbers, spaces, - _ . (for example `OG`, `WL`, `Public`).');
      const priority = interaction.options.getInteger('priority') ?? 0;
      const res = await wallets.addRole(guildId, role.id, label, priority);
      if (res.error) return say(res.error);
      const shown = res.row?.label || label;
      await wallets.adminLog(client, guildId, '💼 Wallet list role mapped', [`${roleTag(role.id)} → **${shown}** (priority ${priority}) by <@${by}>`]);
      return say(`✅ ${roleTag(role.id)} → **${shown}** (priority ${priority}).${await panelHint(interaction)}`);
    }
    if (sub === 'remove') {
      const n = await wallets.removeRole(guildId, role.id);
      if (!n) return say('That role is not mapped to a list.');
      await wallets.adminLog(client, guildId, '💼 Wallet list role removed', [`<@&${role.id}> removed by <@${by}>. Members who only had this role can no longer submit in that list (their saved wallet stays until you remove it).`]);
      return say(`✅ <@&${role.id}> is no longer mapped to a list.${await panelHint(interaction)}`);
    }
  }

  if (sub === 'panel') {
    const res = await wallets.postPanel(client, guild);
    if (res.error) return say(res.error);
    const notes = [];
    if (!res.lists.length) notes.push('⚠️ No list has a role yet, so nobody can submit: choose the roles in `/setup`.');
    if (!wallets.isOpen(res.settings)) notes.push('🔒 Submissions are closed. Open them with the **Open submissions** button on the admin panel (or `/wallet open`).');
    return say(`${wallets.panelNote(res.result)}${notes.length ? `\n${notes.join('\n')}` : ''}`);
  }
  if (sub === 'open') {
    const ch = await wallets.walletChannel(client, guild);
    if (ch.error) return say(ch.error);
    const text = interaction.options.getString('deadline');
    let deadline = null;
    if (text) {
      const d = wallets.parseDeadline(text);
      if (d.error) return say(d.error);
      deadline = d.at.toISOString();
    }
    const st = await wallets.saveSettings(guildId, { status: 'open', deadline, updated_by: String(by) });
    await wallets.adminLog(client, guildId, '🟢 Wallet submissions opened', [`By <@${by}> · ${deadline ? `deadline ${t(deadline, 'f')}` : 'no deadline'}`]);
    const roles = await wallets.listRoles(guildId);
    return say(`${wallets.statusText(st)}.${await panelHint(interaction)}${roles.length ? '' : '\n⚠️ No list has a role yet, so nobody can submit: choose the roles in `/setup`.'}`);
  }
  if (sub === 'close') {
    await wallets.saveSettings(guildId, { status: 'closed', updated_by: String(by) });
    await wallets.adminLog(client, guildId, '🔴 Wallet submissions closed', [`By <@${by}>.`]);
    return say(`🔴 Wallet submissions are closed. Saved wallets are kept; export them with the admin panel or \`/wallet export\`.${await panelHint(interaction)}`);
  }
  if (sub === 'logmode') {
    const mode = interaction.options.getString('mode') === 'short' ? 'short' : 'full';
    await wallets.saveSettings(guildId, { log_mode: mode, updated_by: String(by) });
    await wallets.adminLog(client, guildId, '💼 Wallet log mode changed', [`Now: **${mode}** addresses, by <@${by}>.`]);
    await wallets.ensurePanels(client, guild);
    const logId = wallets.walletLogChannelId(guildId);
    return say(`✅ The wallet log now shows **${mode === 'short' ? 'shortened (abcd…wxyz)' : 'full'}** addresses${logId ? ` in <#${logId}>` : ' (no wallet log or logs channel is set: run /setup)'}.`);
  }
  if (sub === 'remove') {
    const user = interaction.options.getUser('user');
    const listText = interaction.options.getString('list');
    let list = null;
    if (listText) {
      list = findList(wallets.listsOf(await wallets.listRoles(guildId)), listText);
      if (!list) return say(`There is no list called "${String(listText).slice(0, 40)}".`);
    }
    const rows = await wallets.removeSubmission(guildId, user.id, list?.key || null);
    if (!rows.length) return say(`<@${user.id}> has no saved wallet${list ? ` in the **${list.label}** list` : ''} in this server.`);
    const what = rows.map((r) => `\`${r.wallet}\` (${r.list_label || '-'})`).join(', ');
    await wallets.adminLog(client, guildId, '🗑️ Wallet removed', [`<@${user.id}> (${user.id}) · ${what} · removed by <@${by}>`], 0xe67e22);
    return say(`🗑️ Removed the wallet${rows.length === 1 ? '' : 's'} of <@${user.id}>: ${what}. They can submit again while submissions are open.`);
  }
  if (sub === 'check') {
    const user = interaction.options.getUser('user');
    const [rows, roles] = await Promise.all([wallets.getSubmissions(guildId, user.id), wallets.listRoles(guildId)]);
    const lists = wallets.listsOf(roles);
    let member = null;
    try {
      member = await guild.members.fetch(user.id);
    } catch {}
    const now = member ? wallets.listsFor(lists, wallets.roleIdsOf(member, guildId)).map((l) => l.label).join(', ') || 'none' : 'not in the server';
    if (!rows.length) return say(`<@${user.id}> has no saved wallet. Lists now: **${now}**.`);
    const lines = rows.map((r) => `**${r.list_label || '-'}**: \`${r.wallet}\` · submitted ${t(r.created_at, 'f')}${r.updated_at && r.updated_at !== r.created_at ? ` · updated ${t(r.updated_at, 'f')}` : ''}`);
    return say(`💼 <@${user.id}>\n${lines.join('\n')}\nLists now: **${now}**`);
  }
  if (sub === 'stats') {
    const s = await wallets.stats(guildId);
    return say(wallets.statsText(s, wallets.walletLogChannelId(guildId)));
  }
  if (sub === 'export') {
    const listOpt = interaction.options.getString('list');
    const res = await wallets.buildExport(guild, {
      list: listOpt,
      walletOnly: interaction.options.getBoolean('wallet_only') === true,
      header: interaction.options.getBoolean('header') !== false,
      includeIneligible: interaction.options.getBoolean('include_ineligible') === true,
    });
    if (res.error) return say(res.error);
    if (!res.count) return say(`No wallets to export${res.skipped ? ` (${res.skipped} excluded: lost the list role or left the server; use \`include_ineligible:true\` to include them)` : ''}.`);
    const listPart = res.list ? `-${String(res.list.label).replace(/[^\w-]+/g, '_').slice(0, 20)}` : '';
    const name = `wallets${listPart}-${new Date().toISOString().slice(0, 10)}.csv`;
    await wallets.adminLog(client, guildId, '📤 Wallets exported', [`${res.count} wallet(s)${res.list ? ` · list ${res.list.label}` : ''} · by <@${by}>`]);
    const notes = [`📤 **${res.count}** wallet(s) · columns: \`${res.columns.join(',')}\``];
    if (res.skipped) notes.push(`${res.skipped} excluded (lost the list role or left the server).`);
    if (!res.membersChecked) notes.push('⚠️ I could not read the member list, so roles were NOT re-checked.');
    return interaction.editReply({ content: notes.join('\n'), files: [new AttachmentBuilder(Buffer.from(res.csv, 'utf8'), { name })], allowedMentions: { parse: [] } });
  }
  return say('Unknown wallet command.');
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('wallet')
    .setDescription('[Admin] Wallet submissions: role-based lists and CSV export')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('panel').setDescription('Post or refresh the wallet panel and the admin panel'))
    .addSubcommand((s) => s.setName('open').setDescription('Open submissions').addStringOption((o) => o.setName('deadline').setDescription('Optional: 3d, 24h, 2026-12-24 18:00 (UTC) or <t:1767000000:f>').setMaxLength(60)))
    .addSubcommand((s) => s.setName('close').setDescription('Close submissions (saved wallets are kept)'))
    .addSubcommand((s) =>
      s
        .setName('remove')
        .setDescription("Remove a member's wallet (one list or all)")
        .addUserOption((o) => o.setName('user').setDescription('The member').setRequired(true))
        .addStringOption((o) => o.setName('list').setDescription('Only this list, e.g. OG (default: every list)').setMaxLength(32))
    )
    .addSubcommand((s) => s.setName('check').setDescription("See a member's wallets and lists").addUserOption((o) => o.setName('user').setDescription('The member').setRequired(true)))
    .addSubcommand((s) => s.setName('stats').setDescription('Counts per list and total unique wallets'))
    .addSubcommand((s) =>
      s
        .setName('export')
        .setDescription('Download the wallets as a CSV file (only you see it)')
        .addStringOption((o) => o.setName('list').setDescription('Only this list, e.g. OG').setMaxLength(32))
        .addBooleanOption((o) => o.setName('wallet_only').setDescription('Only the wallet column'))
        .addBooleanOption((o) => o.setName('header').setDescription('Include the header line (default: yes)'))
        .addBooleanOption((o) => o.setName('include_ineligible').setDescription('Also members who lost their role or left (default: no)'))
    )
    .addSubcommand((s) => s.setName('logmode').setDescription('Show full or shortened wallet addresses in the wallet log').addStringOption((o) => o.setName('mode').setDescription('full or short').setRequired(true).addChoices({ name: 'full address', value: 'full' }, { name: 'shortened (abcd…wxyz)', value: 'short' })))
    .addSubcommandGroup((g) =>
      g
        .setName('roles')
        .setDescription('Which roles can submit, and their list names')
        .addSubcommand((s) =>
          s
            .setName('add')
            .setDescription('Map a role to a list (OG, WL, Public...)')
            .addRoleOption((o) => o.setName('role').setDescription('The Discord role').setRequired(true))
            .addStringOption((o) => o.setName('label').setDescription('List name, e.g. OG').setRequired(true).setMaxLength(32))
            .addIntegerOption((o) => o.setName('priority').setDescription('Order of the buttons on the panel (higher = first)').setMinValue(-100).setMaxValue(100))
        )
        .addSubcommand((s) => s.setName('remove').setDescription('Unmap a role').addRoleOption((o) => o.setName('role').setDescription('The Discord role').setRequired(true)))
        .addSubcommand((s) => s.setName('list').setDescription('Show the mapped roles'))
    ),
  async execute(interaction) {
    const eph = { flags: MessageFlags.Ephemeral };
    if (!wallets.isAdmin(interaction)) return interaction.reply({ content: 'Only admins (Manage Server) can manage wallet submissions. Members: press your list\'s **Submit Wallet** button on the wallet panel.', ...eph });
    await interaction.deferReply(eph);
    const say = (content) => interaction.editReply({ content: String(content).slice(0, 1950), allowedMentions: { parse: [] } });
    try {
      return await run(interaction, say);
    } catch (err) {
      console.error('wallet command:', err.message);
      await wallets.adminLog(interaction.client, guilds.gid(interaction), '⚠️ Wallet error', [`/wallet by <@${interaction.user.id}> failed: ${err.message}${wallets.tableHint(err)}`], 0xe74c3c);
      const hint = wallets.tableHint(err) ? ' The wallet tables are missing or old: run `supabase/migration_wallets.sql` and then `supabase/migration_wallets_v2.sql` in Supabase first.' : '';
      return say(`Something went wrong, nothing was changed.${hint}`);
    }
  },
};
