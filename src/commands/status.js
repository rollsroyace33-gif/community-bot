// /status: this server's plan, days left, enabled features and configured channels.
const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags, EmbedBuilder } = require('discord.js');
const config = require('../config');
const guilds = require('../guilds');
const plans = require('../plans');
const automod = require('../automod');
const scam = require('../scam');
const setup = require('../setup');

// Discord allows 1,024 characters per embed field: long text is split by lines into more fields
function fieldsOf(name, text) {
  const out = [];
  let cur = '';
  for (const line of String(text).split('\n')) {
    if (cur && cur.length + line.length + 1 > 1024) {
      out.push(cur);
      cur = '';
    }
    cur = cur ? `${cur}\n${line}` : line.slice(0, 1024);
  }
  if (cur) out.push(cur);
  return out.map((value, i) => ({ name: i ? `${name} (continued)` : name, value }));
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('status')
    .setDescription('[Admin] Plan, days left, enabled features and channels of this server')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  async execute(interaction) {
    const eph = { flags: MessageFlags.Ephemeral };
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return interaction.reply({ content: 'Admins only.', ...eph });
    const s = guilds.settings(interaction);
    const row = guilds.get(interaction);
    const p = plans.plan(interaction);
    const end = p.endsAt ? ` · ends <t:${Math.floor(p.endsAt.getTime() / 1000)}:D> (**${p.daysLeft}** day${p.daysLeft === 1 ? '' : 's'} left)` : '';
    const planText = { home: 'Home server: every feature, no limits', paid: `**Premium**${end}`, trial: `**Free trial**${end}`, free: '**Free plan** (premium features locked)', unknown: 'Not set up yet: run /setup' }[p.kind];
    const feats = Object.entries(plans.featureList(interaction))
      .map(([f, on]) => `${on ? '✅' : '🔒'} ${plans.FEATURE_NAMES[f] || f}${config.features[f] === 'free' ? ' (free)' : ''}`)
      .join('\n');
    const ch = (id) => (id ? `<#${id}>` : 'not set');
    const c = s.channels;
    // HΛVØCZ: where each channel comes from (/setup wins over .env)
    const src = s.isHome ? guilds.homeChannelSources() : {};
    // each feature's channel exactly as the feature itself gets it (not set = that feature posts nothing)
    const f = (key) => guilds.getFeatureChannel(s, key);
    const from = (key) => (!s.isHome || !f(key) ? '' : src[key]?.from === 'setup' ? ' · from /setup' : src[key]?.from === 'env' ? ` · from .env${key === 'logs' ? ' (LOGS_CHANNEL_ID)' : ''}` : '');
    const solRadar = require('../solRadar');
    const solRadarNote = solRadar.blocker(s.guildId) ? 'not posting, see /solradar status' : `${solRadar.settingsOf(s.guildId).times.length} updates a day`;
    const channels = [
      `Control: ${ch(f('control'))}${from('control')}`,
      `Marketplace: ${ch(f('marketplace'))}${from('marketplace')}`,
      `Rumble: ${ch(f('rumble'))}${from('rumble')}`,
      `Number guess: ${ch(f('general'))}${from('general')}`,
      `X posts: ${ch(f('xDrop'))}${f('xDrop') ? ` (${config.xDrop.points} points per X post link)` : ''}${from('xDrop')}`,
      `Giveaways: ${ch(f('giveaway'))}${from('giveaway')}`,
      `Raffle: ${ch(f('raffle'))}${f('raffle') ? (plans.hasFeature(interaction, 'raffle') ? ' (available)' : ' (locked: premium)') : ' (run /setup)'}${from('raffle')}`,
      `Wallet submit: ${ch(f('wallet'))}${f('wallet') ? (plans.hasFeature(interaction, 'wallets') ? ' (available)' : ' (locked: premium)') : ' (run /setup)'}${from('wallet')}`,
      `Wallet log: ${f('walletLog') ? `${ch(f('walletLog'))}${from('walletLog')}` : f('logs') ? 'not set (uses the logs channel)' : 'not set'}`,
      `NFT Radar: ${ch(f('nftRadar'))}${f('nftRadar') ? ` (${require('../nftRadar').blocker(s.guildId) ? 'not running, see /nftradar status' : 'on, posts after approval'})` : ''}${from('nftRadar')}`,
      `SOL Radar: ${ch(f('solRadar'))}${f('solRadar') ? ` (${solRadarNote})` : ''}${from('solRadar')}`,
      ...(s.isHome ? [`Mint feed: ${ch(f('mintFeed'))} (${(() => { try { return require('../mintFeed').statusText(); } catch { return 'src/mintFeed.js missing'; } })()})${from('mintFeed')}`] : []), // HΛVØCZ only
      ...(s.isHome ? [`Sales feed: ${ch(f('salesFeed'))} (${(() => { try { return require('../salesFeed').statusText(); } catch { return 'src/salesFeed.js missing'; } })()})${from('salesFeed')}`] : []), // HΛVØCZ only
      await (async () => { try { return await require('../flex').setupLine(s.guildId); } catch { return 'Flex: src/flex.js missing'; } })(), // src/flex.js
      `Welcome: ${ch(f('welcome'))}${from('welcome')}`,
      `Ask (Q&A): ${ch(f('ask'))}${from('ask')}`,
      ...(s.personalVexo ? [`Get Vexo Assistant: ${ch(f('assistant'))}${from('assistant')}`] : []),
      `Logs: ${ch(f('logs'))}${from('logs')}`,
      `Game ping role: ${s.pingRoleId ? `<@&${s.pingRoleId}>` : 'none'}`,
      `Boss: ${s.bossUserId ? `<@${s.bossUserId}>` : 'not set'}`,
      `Knowledge sources: ${s.knowledgeSources.length ? `${s.knowledgeSources.map(ch).join(', ')}${s.isHome ? ' (separate sheet, knowledge.md unchanged)' : ''}` : s.isHome ? 'knowledge.md + control channel' : 'none chosen (run /setup)'}`,
    ].join('\n');
    const am = automod.rules(s.guildId);
    const on = Object.keys(automod.RULES).filter((k) => am[k] === true);
    const embed = new EmbedBuilder()
      .setTitle(`Vexo status · ${interaction.guild?.name || s.name}`)
      .setColor(p.premium ? 0x2ecc71 : 0x95a5a6)
      .addFields(
        { name: 'Plan', value: planText },
        { name: 'Features', value: feats },
        ...fieldsOf('Channels and roles', channels),
        { name: 'Auto mod', value: on.length ? `On: ${on.join(', ')} · action: ${am.action}` : 'All rules off' }
      );
    const sc = scam.settings(s.guildId);
    const scamOn = sc.enabled && plans.hasFeature(interaction, 'automod');
    embed.addFields({ name: 'Scam protection', value: !sc.enabled ? 'Off (turn on with `/automod scam on:true`)' : !scamOn ? 'On, but locked (premium feature)' : `On · mode: ${sc.mode === 'alert' ? 'alert only (never kicks or bans)' : 'auto (deletes, kicks or bans scammers)'}` });
    // permission check: everything the invite link asks for (other servers), or what scam protection needs (HΛVØCZ, only when on)
    try {
      if (!s.isHome) {
        const missing = await setup.missingPermissions(interaction.guild);
        embed.addFields({ name: 'Permissions', value: missing.length ? `⚠️ Missing: **${missing.join(', ')}**. Fix: Server Settings > Roles > Vexo > turn them on.${missing.some((m) => /Kick|Ban/.test(m)) ? ' Without Kick Members and Ban Members I can only delete scam messages.' : ''}` : '✅ I have every permission I need. For kicks and bans my **Vexo** role must also be above the member roles.' });
      } else if (sc.enabled && scam.permissionWarning(interaction.guild)) {
        embed.addFields({ name: 'Permissions', value: scam.permissionWarning(interaction.guild) });
      }
    } catch {}
    if (!s.isHome) embed.addFields({ name: 'AI calls today', value: `${row?.ai_calls_today ?? 0} of ${config.defaultDailyAiLimit}`, inline: true });
    if (!s.isHome && !p.premium && config.supportContact) embed.addFields({ name: 'Unlock premium', value: config.supportContact.slice(0, 1000) });
    // which upload is live + an outdated file left on the server + duplicate protection (src/claims.js)
    let extra = '';
    try {
      const stale = require('../buildCheck').staleFiles().map((x) => x.file);
      if (stale.length) extra += ` · ⚠️ outdated: ${stale.join(', ')}`;
      const c = require('../claims').status();
      extra += c.protection ? '' : ' · duplicate protection off (run migration_event_claims.sql)';
    } catch {}
    embed.setFooter({ text: `build: ${require('../build').BUILD}${extra}`.slice(0, 2000) });
    return interaction.reply({ embeds: [embed], allowedMentions: { parse: [] }, ...eph });
  },
};
