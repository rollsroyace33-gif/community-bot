// /wallet: wallet submissions (admins). All the logic is in src/wallets.js.
//   /wallet panel | open [deadline] | close | remove user | stats | check user | export [list] [wallet_only] [header] [include_ineligible]
//   /wallet logmode mode | /wallet roles add role label [priority] | remove role | list
// Manage Server or the bot owner only. Members use the "Submit Wallet" button on the panel.
const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags, AttachmentBuilder } = require('discord.js');
const wallets = require('../wallets');
const guilds = require('../guilds');
const config = require('../config');

const isAdmin = (interaction) => !!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) || (!!config.ownerId && String(interaction.user?.id) === config.ownerId);
const t = (d, f) => `<t:${Math.floor(new Date(d).getTime() / 1000)}:${f}>`;

function statusLine(st) {
  if (wallets.isOpen(st)) return st.deadline ? `🟢 Open until ${t(st.deadline, 'f')} (${t(st.deadline, 'R')})` : '🟢 Open (no deadline)';
  return st.status === 'open' && st.deadline ? `🔴 Closed (deadline ${t(st.deadline, 'f')} passed)` : '🔴 Closed';
}
const panelHint = async (interaction) => ((await wallets.refreshPanel(interaction.client, interaction.guildId)) ? ' The panel is updated.' : ' Post the panel with `/wallet panel`.');

async function run(interaction, say) {
  const group = interaction.options.getSubcommandGroup(false);
  const sub = interaction.options.getSubcommand();
  const guild = interaction.guild;
  const guildId = guilds.gid(interaction);
  const by = interaction.user.id;
  const client = interaction.client;

  if (group === 'roles') {
    if (sub === 'list') {
      const roles = await wallets.listRoles(guildId);
      if (!roles.length) return say('No roles are mapped yet. Add one with `/wallet roles add role:@OG label:OG priority:3`.');
      const lines = roles.map((r) => `**${r.label}** · ${String(r.role_id) === guildId ? '@everyone' : `<@&${r.role_id}>`} · priority ${r.priority}${String(r.role_id) !== guildId && guild?.roles?.cache && !guild.roles.cache.has(String(r.role_id)) ? ' · ⚠️ role deleted' : ''}`);
      return say(`**Wallet lists** (a member's list = their highest-priority role here):\n${lines.join('\n')}`);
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
      await wallets.adminLog(client, guildId, '💼 Wallet list role mapped', [`${String(role.id) === guildId ? '@everyone' : `<@&${role.id}>`} → **${label}** (priority ${priority}) by <@${by}>`]);
      return say(`✅ ${String(role.id) === guildId ? '@everyone' : `<@&${role.id}>`} → **${label}** (priority ${priority}).${await panelHint(interaction)}`);
    }
    if (sub === 'remove') {
      const n = await wallets.removeRole(guildId, role.id);
      if (!n) return say('That role is not mapped to a list.');
      await wallets.adminLog(client, guildId, '💼 Wallet list role removed', [`<@&${role.id}> removed by <@${by}>. Members who only had this role are no longer eligible (their saved wallet stays until you remove it).`]);
      return say(`✅ <@&${role.id}> is no longer mapped to a list.${await panelHint(interaction)}`);
    }
  }

  if (sub === 'panel') {
    const res = await wallets.postPanel(client, guild);
    if (res.error) return say(res.error);
    await wallets.adminLog(client, guildId, '💼 Wallet panel posted', [`In <#${res.channel.id}> by <@${by}>.`]);
    const notes = [];
    if (!res.roles.length) notes.push('⚠️ No roles are mapped yet, so nobody can submit: `/wallet roles add`.');
    if (!wallets.isOpen(res.settings)) notes.push('🔒 Submissions are closed. Open them with `/wallet open`.');
    return say(`✅ The wallet panel is posted in <#${res.channel.id}>.${notes.length ? `\n${notes.join('\n')}` : ''}`);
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
    return say(`${statusLine(st)}.${await panelHint(interaction)}${roles.length ? '' : '\n⚠️ No roles are mapped yet, so nobody can submit: `/wallet roles add`.'}`);
  }
  if (sub === 'close') {
    await wallets.saveSettings(guildId, { status: 'closed', updated_by: String(by) });
    await wallets.adminLog(client, guildId, '🔴 Wallet submissions closed', [`By <@${by}>.`]);
    return say(`🔴 Wallet submissions are closed. Saved wallets are kept; export them with \`/wallet export\`.${await panelHint(interaction)}`);
  }
  if (sub === 'logmode') {
    const mode = interaction.options.getString('mode') === 'short' ? 'short' : 'full';
    await wallets.saveSettings(guildId, { log_mode: mode, updated_by: String(by) });
    await wallets.adminLog(client, guildId, '💼 Wallet log mode changed', [`Now: **${mode}** addresses, by <@${by}>.`]);
    const logId = wallets.walletLogChannelId(guildId);
    return say(`✅ The wallet log now shows **${mode === 'short' ? 'shortened (abcd…wxyz)' : 'full'}** addresses${logId ? ` in <#${logId}>` : ' (no wallet log or logs channel is set: run /setup)'}.`);
  }
  if (sub === 'remove') {
    const user = interaction.options.getUser('user');
    const row = await wallets.removeSubmission(guildId, user.id);
    if (!row) return say(`<@${user.id}> has no saved wallet in this server.`);
    await wallets.adminLog(client, guildId, '🗑️ Wallet removed', [`<@${user.id}> (${user.id}) · \`${row.wallet}\` · list ${row.list_label || '-'} · removed by <@${by}>`], 0xe67e22);
    return say(`🗑️ Removed the wallet of <@${user.id}> (\`${row.wallet}\`). They can submit again while submissions are open.`);
  }
  if (sub === 'check') {
    const user = interaction.options.getUser('user');
    const row = await wallets.getSubmission(guildId, user.id);
    const roles = await wallets.listRoles(guildId);
    let member = null;
    try {
      member = await guild.members.fetch(user.id);
    } catch {}
    const now = member ? wallets.eligibility(roles, wallets.roleIdsOf(member, guildId))?.label || 'not eligible' : 'not in the server';
    if (!row) return say(`<@${user.id}> has no saved wallet. List now: **${now}**.`);
    return say(`💼 <@${user.id}>: \`${row.wallet}\`\nList at submit: **${row.list_label || '-'}** · list now: **${now}**\nSubmitted ${t(row.created_at, 'f')}${row.updated_at && row.updated_at !== row.created_at ? ` · updated ${t(row.updated_at, 'f')}` : ''}`);
  }
  if (sub === 'stats') {
    const s = await wallets.stats(guildId);
    const lists = [...s.byList.entries()].map(([l, n]) => `**${l}**: ${n}`).join('\n') || 'no lists yet';
    const logId = wallets.walletLogChannelId(guildId);
    return say([`**Wallet submissions** · ${statusLine(s.settings)}`, `Total submissions: **${s.total}** · unique wallets: **${s.unique}**`, '**Per list (at submit time):**', lists, `Log: ${logId ? `<#${logId}>` : 'not set'} · ${s.settings.log_mode === 'short' ? 'shortened' : 'full'} addresses`].join('\n'));
  }
  if (sub === 'export') {
    const res = await wallets.buildExport(guild, {
      list: interaction.options.getString('list'),
      walletOnly: interaction.options.getBoolean('wallet_only') === true,
      header: interaction.options.getBoolean('header') !== false,
      includeIneligible: interaction.options.getBoolean('include_ineligible') === true,
    });
    if (res.error) return say(res.error);
    if (!res.count) return say(`No wallets to export${res.skipped ? ` (${res.skipped} skipped: no longer eligible or left the server; use \`include_ineligible:true\` to include them)` : ''}.`);
    const listPart = interaction.options.getString('list') ? `-${String(interaction.options.getString('list')).replace(/[^\w-]+/g, '_').slice(0, 20)}` : '';
    const name = `wallets${listPart}-${new Date().toISOString().slice(0, 10)}.csv`;
    await wallets.adminLog(client, guildId, '📤 Wallets exported', [`${res.count} wallet(s)${interaction.options.getString('list') ? ` · list ${interaction.options.getString('list')}` : ''} · by <@${by}>`]);
    const notes = [`📤 **${res.count}** wallet(s) · columns: \`${res.columns.join(',')}\``];
    if (res.skipped) notes.push(`${res.skipped} skipped (no longer eligible or left the server).`);
    if (!res.membersChecked) notes.push('⚠️ I could not read the member list, so the list labels are the ones saved at submit time (not re-checked).');
    return interaction.editReply({ content: notes.join('\n'), files: [new AttachmentBuilder(Buffer.from(res.csv, 'utf8'), { name })], allowedMentions: { parse: [] } });
  }
  return say('Unknown wallet command.');
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('wallet')
    .setDescription('[Admin] Wallet submissions: role-based lists and CSV export')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((s) => s.setName('panel').setDescription('Post (or re-post) the Submit Wallet panel in the wallet channel'))
    .addSubcommand((s) => s.setName('open').setDescription('Open submissions').addStringOption((o) => o.setName('deadline').setDescription('Optional: 3d, 24h, 2026-12-24 18:00 (UTC) or <t:1767000000:f>').setMaxLength(60)))
    .addSubcommand((s) => s.setName('close').setDescription('Close submissions (saved wallets are kept)'))
    .addSubcommand((s) => s.setName('remove').setDescription("Remove a member's wallet").addUserOption((o) => o.setName('user').setDescription('The member').setRequired(true)))
    .addSubcommand((s) => s.setName('check').setDescription("See a member's wallet and list").addUserOption((o) => o.setName('user').setDescription('The member').setRequired(true)))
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
            .addIntegerOption((o) => o.setName('priority').setDescription('Higher wins when a member has several roles (default 0)').setMinValue(-100).setMaxValue(100))
        )
        .addSubcommand((s) => s.setName('remove').setDescription('Unmap a role').addRoleOption((o) => o.setName('role').setDescription('The Discord role').setRequired(true)))
        .addSubcommand((s) => s.setName('list').setDescription('Show the mapped roles'))
    ),
  async execute(interaction) {
    const eph = { flags: MessageFlags.Ephemeral };
    if (!isAdmin(interaction)) return interaction.reply({ content: 'Only admins (Manage Server) can manage wallet submissions. Members: press **Submit Wallet** on the wallet panel.', ...eph });
    await interaction.deferReply(eph);
    const say = (content) => interaction.editReply({ content: String(content).slice(0, 1950), allowedMentions: { parse: [] } });
    try {
      return await run(interaction, say);
    } catch (err) {
      console.error('wallet command:', err.message);
      await wallets.adminLog(interaction.client, guilds.gid(interaction), '⚠️ Wallet error', [`/wallet by <@${interaction.user.id}> failed: ${err.message}${wallets.tableHint(err)}`], 0xe74c3c);
      const hint = wallets.tableHint(err) ? ' The wallet tables are missing: run `supabase/migration_wallets.sql` in Supabase first.' : '';
      return say(`Something went wrong, nothing was changed.${hint}`);
    }
  },
};
