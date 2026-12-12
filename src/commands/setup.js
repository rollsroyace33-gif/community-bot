// /setup: the SAME setup for every server, HΛVØCZ included: the same menu, the same channel pickers, the same
// checks, and the choices saved per server in the guilds table. Manage Server or the boss of this server.
//
// The only differences in HΛVØCZ (the home server):
//   - anything NOT chosen in /setup falls back to its .env value (choose "none" in a picker = back to .env);
//   - nothing is created automatically: a "Create missing channels" button creates sol-radar, nft-radar and
//     giveaways only when pressed. Customer servers get their channels from the automatic setup instead.
const {
  SlashCommandBuilder, PermissionFlagsBits, MessageFlags, ActionRowBuilder, StringSelectMenuBuilder, ChannelSelectMenuBuilder,
  RoleSelectMenuBuilder, UserSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, ChannelType, ButtonBuilder, ButtonStyle,
} = require('discord.js');
const guilds = require('../guilds');
const plans = require('../plans');
const setup = require('../setup');
const learn = require('../learn');
const identity = require('../identity');
const { BUILD } = require('../build');

const EPH = { flags: MessageFlags.Ephemeral };
const BUILD_LINE = `-# build: ${BUILD}`;
// ONE list of channels for every server (saved key -> label). "assistant" only where Personal Vexo is on.
const CHANNEL_KEYS = {
  control: 'Control channel (private, talk to Vexo)',
  logs: 'Logs channel (private: feature logs, approvals, scam alerts)',
  marketplace: 'Marketplace channel (points shop)',
  rumble: 'Rumble channel',
  games: 'Number guess + daily top chatter channel',
  xDrop: 'X posts channel (members earn points for X links)',
  giveaway: 'Giveaway channel',
  raffle: 'Raffle channel (points raffles)',
  nftRadar: 'NFT Radar channel',
  solRadar: 'SOL Radar channel',
  welcome: 'Welcome channel (new members)',
  ask: 'Ask channel (Q&A)',
  assistant: 'Get Vexo Assistant channel (members request Personal Vexo)',
  wallet: 'Wallet submit channel (the Submit Wallet panel)',
  walletLog: 'Wallet log channel (keep PRIVATE: shows wallet addresses)',
  holder: 'Holder verification channel (the Verify Holder panel)',
};
const SHORT = { control: 'Control', logs: 'Logs', marketplace: 'Marketplace', rumble: 'Rumble', games: 'Number guess', xDrop: 'X posts', giveaway: 'Giveaways', raffle: 'Raffle', nftRadar: 'NFT Radar', solRadar: 'SOL Radar', welcome: 'Welcome', ask: 'Ask (Q&A)', assistant: 'Get Vexo Assistant', wallet: 'Wallet submit', walletLog: 'Wallet log', holder: 'Holder verify' };
// saved key -> the settings.channels key the features read
const FEATURE_OF = { games: 'general' };

// the channel choices (identical everywhere; a key tied to a switched-off flag is hidden)
const channelKeys = (guildId) => Object.entries(CHANNEL_KEYS).filter(([k]) => !setup.KEYS[k]?.flag || guilds.settings(guildId)[setup.KEYS[k].flag] === true);
// HΛVØCZ only, not in the shared menu (customer servers never see it): its own buttons below the menu
const MINT_LABEL = 'Mint feed channel (every HΛVØCZ mint is posted there)';
const SALES_LABEL = 'Sales feed channel (every HΛVØCZ sale is posted there)';
const HOME_FEEDS = { mintFeed: MINT_LABEL, salesFeed: SALES_LABEL }; // HΛVØCZ-only feed channels (never in the menu)
const labelOf = (key) => CHANNEL_KEYS[key] || HOME_FEEDS[key] || (key === 'flex' ? 'Flex channel' : key);
// Manage Server, or the boss of THIS server
const isManager = (interaction) => !!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) || identity.isBoss(interaction.user, interaction);

// the same summary in every server; HΛVØCZ also shows where each value comes from
function summary(guildId) {
  const s = guilds.settings(guildId);
  const home = s.isHome;
  const src = home ? guilds.homeChannelSources() : {};
  const tag = (key) => (!home ? '' : src[key]?.from === 'setup' ? ' (/setup)' : src[key]?.from === 'env' ? ' (.env)' : '');
  const line = (k) => {
    const key = FEATURE_OF[k] || k;
    const id = guilds.getFeatureChannel(s, key); // exactly the channel the feature uses
    return `${SHORT[k] || k}: ${id ? `<#${id}>${tag(key)}` : '*not set*'}`;
  };
  const keys = channelKeys(guildId).map(([k]) => k);
  const rows = [];
  for (let i = 0; i < keys.length; i += 3) rows.push(keys.slice(i, i + 3).map(line).join(' · '));
  const row = guilds.get(guildId);
  const saved = row?.settings || {};
  const roleFrom = home ? (typeof saved.pingRoleId === 'string' ? ' (/setup)' : s.pingRoleId ? ' (.env)' : '') : '';
  const bossFrom = home ? (String(row?.boss_user_id || '').trim() ? ' (/setup)' : s.bossUserId ? ' (.env)' : '') : '';
  rows.push(`Game ping role: ${s.pingRoleId ? `<@&${s.pingRoleId}>${roleFrom}` : '*none*'} · Boss: ${s.bossUserId ? `<@${s.bossUserId}>${bossFrom}` : '*not set*'}`);
  const sources = arr(s.knowledgeSources, 'knowledge source list');
  rows.push(`Knowledge sources: ${sources.length ? sources.map((id) => `<#${id}>`).join(', ') : '*none chosen*'}`);
  rows.push(`Ticket instructions: ${s.ticketInstructions ? `"${s.ticketInstructions}"` : home ? '*the usual HΛVØCZ ticket button (not changed)*' : '*not set*'}`);
  if (!guilds.getFeatureChannel(s, 'logs')) rows.push(`(No logs channel: feature logs and notices are not sent anywhere${home ? '. Choose one here or set LOGS_CHANNEL_ID. Purchase records keep going to REDEEM_LOGS_CHANNEL_ID' : ''}.)`);
  return rows.join('\n');
}

// ---- robustness: /setup must open even when something it reads is missing (an old file on the server, a list
// that is not defined, a table not created yet). A missing item = an empty list / no option + ONE log line naming it.
const warned = new Set();
function warnOnce(item, why) {
  if (warned.has(item)) return;
  warned.add(item);
  console.error(`[setup] ${item} is missing: ${why}. /setup still opens without it.`);
}
const arr = (v, item) => {
  if (Array.isArray(v)) return v;
  if (item) warnOnce(item, `expected a list, got ${v === null ? 'null' : typeof v}`);
  return [];
};
// wallet submissions live in src/wallets.js: read lazily, never assumed to be there
function walletsModule() {
  try {
    return require('../wallets');
  } catch (err) {
    warnOnce('src/wallets.js', `cannot be loaded (${err.message})`);
    return {};
  }
}
// THE three list roles /setup offers (OG, WL, Free Mint Access). An old src/wallets.js has no BUILTIN_LISTS.
const walletLists = () => arr(walletsModule().BUILTIN_LISTS, 'BUILTIN_LISTS in src/wallets.js (an older src/wallets.js is on the server: upload the new one)').filter((l) => l && l.key && l.label);
// a function of src/wallets.js, or null (+ one log line) when the file on the server does not have it
function walletFn(name) {
  const fn = walletsModule()[name];
  if (typeof fn === 'function') return fn;
  warnOnce(`${name}() in src/wallets.js`, 'an older src/wallets.js is on the server: upload the new one');
  return null;
}
const MAX_MENU = 25; // Discord's limit of options in one select menu

function menuRow(guildId) {
  const lists = walletLists();
  const options = [
    ...arr(channelKeys(guildId), 'channel keys').map(([value, label]) => ({ label: String(label).slice(0, 100), value: `ch:${value}` })),
    { label: 'Role to ping for games', value: 'role' },
    { label: 'Knowledge source channels (announcements, roadmap, rules, FAQ...)', value: 'sources' },
    { label: 'Boss (the admin Vexo obeys in the control channel)', value: 'boss' },
    { label: 'Ticket instructions (how winners and buyers claim prizes)', value: 'ticket' },
    ...lists.map((l) => ({ label: `Wallet list role: ${String(l.role || l.label).replace(/ role$/, '')}`.slice(0, 100), value: `wrole:${l.key}` })),
    ...(lists.length ? [{ label: 'Post / refresh the wallet panels', value: 'wpanel' }] : []),
  ];
  if (options.length > MAX_MENU) warnOnce('menu space', `${options.length} options, Discord allows ${MAX_MENU}: the last ones are left out`);
  return new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('setup:menu').setPlaceholder('What do you want to change?').addOptions(...options.slice(0, MAX_MENU)));
}
// wallet submissions: the three list roles (OG, WL, Free Mint Access) and the two panels (src/wallets.js)
async function walletLine(guildId) {
  const lists0 = walletLists();
  const listsOf = walletFn('listsOf');
  const listRoles = walletFn('listRoles');
  if (!lists0.length || !listsOf || !listRoles) return 'Wallet list roles: *(not available: src/wallets.js on the server is outdated, upload it again)*';
  try {
    const lists = arr(listsOf(await listRoles(guildId)), 'saved wallet lists');
    const one = (b) => {
      const l = lists.find((x) => x.key === b.key);
      return `${b.label}: ${l ? arr(l.roleIds).map((id) => `<@&${id}>`).join(', ') : '*not set*'}`;
    };
    const extra = lists.filter((l) => !lists0.some((b) => b.key === l.key));
    return `Wallet list roles: ${lists0.map(one).join(' · ')}${extra.length ? ` · +${extra.length} more (/wallet roles list)` : ''}`;
  } catch {
    return 'Wallet list roles: *(wallet tables not ready: run the wallet SQL in Supabase)*';
  }
}
// post / update both wallet panels -> a note for the setup message ('' when the feature is locked here)
async function walletPanels(interaction) {
  if (!plans.hasFeature(interaction.guildId, 'wallets')) return '';
  const ensure = walletFn('ensurePanels');
  const note = walletFn('panelNote');
  if (!ensure || !note) return '⚠️ The wallet panels could not be posted: src/wallets.js on the server is outdated (upload it again).';
  try {
    return note(await ensure(interaction.client, interaction.guild)) || '';
  } catch (err) {
    console.error('setup wallet panels:', err.message);
    return `⚠️ The wallet panels could not be posted: ${err.message}`;
  }
}
// holder verification lives in src/holders.js: read lazily, never assumed to be there
function holdersModule() {
  try {
    return require('../holders');
  } catch (err) {
    warnOnce('src/holders.js', `cannot be loaded (${err.message})`);
    return null;
  }
}
// post / update the holder verification panel -> a note ('' when the feature is locked or the file is missing)
async function holderPanel(interaction) {
  const h = holdersModule();
  if (!h || !plans.hasFeature(interaction.guildId, 'holders')) return '';
  try {
    return h.panelNote(await h.ensurePanel(interaction.client, interaction.guild)) || '';
  } catch (err) {
    console.error('setup holder panel:', err.message);
    return `⚠️ The holder verification panel could not be posted: ${err.message}`;
  }
}
async function holderLine(guildId) {
  const h = holdersModule();
  return h ? `\n${await h.setupLine(guildId)}` : '';
}
// every server: the button that opens the holder verification admin panel (rules, tier mode, check a wallet)
// + the Flex channel picker (src/flex.js)
const holderRow = () =>
  new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('setup:holders').setLabel('Holder verification settings').setEmoji('🛡️').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('setup:flexch').setLabel('Flex channel').setEmoji('💎').setStyle(ButtonStyle.Secondary)
  );
const FLEX_LABEL = 'Flex channel (verified holders type "flex" to show their NFT)';
// Flex lives in src/flex.js: one /setup line ('' when the file is missing)
async function flexLine(guildId) {
  try {
    return `\n${await require('../flex').setupLine(guildId)}`;
  } catch (err) {
    warnOnce('src/flex.js', err.message);
    return '';
  }
}
const createRow = (missing) =>
  new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('setup:createhome').setLabel(missing.length ? `Create missing channels (${missing.length})` : 'Create missing channels').setStyle(ButtonStyle.Primary).setDisabled(!missing.length),
    // HΛVØCZ mint feed (src/mintFeed.js): pick the channel, and a TEST dry run
    new ButtonBuilder().setCustomId('setup:mintch').setLabel('Mint feed channel').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('setup:minttest').setLabel('Mint feed test (dry run)').setStyle(ButtonStyle.Secondary),
    // HΛVØCZ sales feed (src/salesFeed.js): the same two buttons
    new ButtonBuilder().setCustomId('setup:salesch').setLabel('Sales feed channel').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('setup:salestest').setLabel('Sales feed test (dry run)').setStyle(ButtonStyle.Secondary)
  );
// HΛVØCZ: one line about the mint feed
function mintLine(guildId) {
  try {
    const id = guilds.getFeatureChannel(guildId, 'mintFeed');
    return `\nMint feed: ${id ? `<#${id}>` : '*not set*'} · ${require('../mintFeed').statusText()}`;
  } catch (err) {
    warnOnce('src/mintFeed.js', err.message);
    return '';
  }
}
// HΛVØCZ: one line about the sales feed
function salesLine(guildId) {
  try {
    const id = guilds.getFeatureChannel(guildId, 'salesFeed');
    return `\nSales feed: ${id ? `<#${id}>` : '*not set*'} · ${require('../salesFeed').statusText()}`;
  } catch (err) {
    warnOnce('src/salesFeed.js', err.message);
    return '';
  }
}

async function panel(guild, note = '') {
  const guildId = guild?.id || guilds.homeId();
  const home = guilds.isHome(guildId);
  const missing = home && guild ? arr(await setup.missingHome(guild), 'missing home channels') : [];
  const homeNote = home
    ? `\nHome server: a value chosen here is used instead of the .env value; anything not chosen keeps its .env value. ${missing.length ? `Missing: ${missing.map((k) => `**${SHORT[k] || k}**`).join(', ')} (press **Create missing channels**).` : 'SOL Radar, NFT Radar, Giveaways, Wallet submit, Wallet log and Holder verify all have a channel.'}`
    : '';
  const stale = require('../buildCheck').staleText();
  return {
    content: `${BUILD_LINE}\n${stale ? `${stale}\n` : ''}${note ? `${note}\n\n` : ''}**Vexo setup**\n${summary(guildId)}\n${await walletLine(guildId)}${await holderLine(guildId)}${await flexLine(guildId)}${home ? mintLine(guildId) + salesLine(guildId) : ''}${homeNote}\n\nPick something to change, or dismiss this message when you are done.`.slice(0, 1990),
    components: home ? [menuRow(guildId), createRow(missing), holderRow()] : [menuRow(guildId), holderRow()],
    allowedMentions: { parse: [] },
  };
}

async function execute(interaction) {
  if (!isManager(interaction)) return interaction.reply({ content: `${BUILD_LINE}\nOnly the boss or members with Manage Server can use /setup.`, ...EPH });
  await interaction.deferReply(EPH);
  if (!guilds.get(interaction)) await guilds.join(interaction.guild); // joined while the bot was offline (HΛVØCZ: its row only)
  let note = '';
  // customer servers: the automatic setup makes what is missing. HΛVØCZ: nothing automatic (the button does it).
  if (!guilds.isHome(interaction)) {
    const res = await setup.ensureChannels(interaction.guild);
    if (res.error === 'missing_permissions') note = setup.permissionHelp(res.missing);
    else if (res.error) note = `⚠️ Setup hit a problem: ${res.error}. Try /setup again.`;
    else {
      const created = arr(res.created, 'created channel list');
      const stillMissing = arr(res.missing, 'missing permission list');
      note = created.length ? `✅ Created: ${created.map((k) => `**${setup.KEYS[k]?.name || k}**`).join(', ')}.` : '✅ Everything is in place, nothing new was created.';
      if (stillMissing.length) note += `\n⚠️ Still missing permissions: **${stillMissing.join(', ')}** (some features will not work until my role has them).`;
      if (created.includes('marketplace') && plans.hasFeature(interaction, 'marketplace')) {
        await require('../marketplace').ensureHeader(interaction.client, interaction.guildId).catch(() => {});
      }
      // a wallet channel was just created: its panels are posted right away
      if (created.includes('wallet') || created.includes('walletLog')) {
        const w = await walletPanels(interaction);
        if (w) note += `\n${w}`;
      }
      // a holder verification channel was just created: its panel is posted right away
      if (created.includes('holder')) {
        const hp = await holderPanel(interaction);
        if (hp) note += `\n${hp}`;
      }
    }
  }
  return interaction.editReply(await panel(interaction.guild, note));
}

// every component / modal whose customId starts with "setup:" (routed from interactionCreate)
async function handleComponent(interaction) {
  if (!isManager(interaction)) return interaction.reply({ content: `${BUILD_LINE}\nOnly the boss or members with Manage Server can do this.`, ...EPH });
  const guildId = interaction.guildId;
  const home = guilds.isHome(guildId);
  const [, kind, key] = interaction.customId.split(':');
  const textTypes = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
  const withMenu = (content, row) => interaction.update({ content: `${BUILD_LINE}\n${content}`, components: [row, menuRow(guildId)], allowedMentions: { parse: [] } });
  const show = async (note = '') => interaction.update(await panel(interaction.guild, note));

  // ---- HΛVØCZ: the "Create missing channels" button (the only way channels are ever made there)
  if (kind === 'createhome') {
    if (!home) return show();
    await interaction.deferUpdate();
    const res = await setup.createMissingHome(interaction.guild);
    let note;
    if (res.error === 'missing_permissions') note = setup.permissionHelp(res.missing);
    else if (res.error) note = `⚠️ I could not create the channels: ${res.error}.`;
    else {
      const created = arr(res.created, 'created channel list');
      const reused = arr(res.reused, 'reused channel list');
      const ids = res.ids || {};
      if (!created.length && !reused.length) note = '✅ Nothing was missing.';
      else note = [created.length && `✅ Created: ${created.map((k) => `${SHORT[k] || k} <#${ids[k]}>`).join(', ')}.`, reused.length && `♻️ Found and now using: ${reused.map((k) => `${SHORT[k] || k} <#${ids[k]}>`).join(', ')} (already existed, not duplicated or changed).`].filter(Boolean).join('\n');
    }
    if (res.ids?.wallet || res.ids?.walletLog) {
      const w = await walletPanels(interaction); // the wallet channels are set now: post their panels
      if (w) note += `\n${w}`;
    }
    if (res.ids?.holder) {
      const hp = await holderPanel(interaction); // the holder verification channel is set now: post its panel
      if (hp) note += `\n${hp}`;
    }
    return interaction.editReply(await panel(interaction.guild, note));
  }

  // ---- holder verification settings (every server): opens its own private admin panel
  if (kind === 'holders') {
    const h = holdersModule();
    if (!h) return show('⚠️ Holder verification is not available: src/holders.js on the server is missing or outdated (upload it again).');
    return h.openAdmin(interaction);
  }

  // ---- Flex channel (every server): saved like every other channel; choose none = Flex off (HΛVØCZ: the chat channel)
  if (kind === 'flexch') {
    const picker = new ChannelSelectMenuBuilder().setCustomId('setup:ch:flex').setChannelTypes(...textTypes).setMinValues(0).setMaxValues(1).setPlaceholder('Choose the Flex channel');
    return withMenu(`Choose the channel to use as: **${FLEX_LABEL}**\nVerified holders type \`flex\`, \`flex crown\` or \`flex #123\` there and I show one of their NFTs. It needs at least one holder rule (Holder verification settings).${home ? ' Choose none to use the chat channel (Ask / Welcome) again.' : ' Choose none to turn Flex off.'}`, new ActionRowBuilder().addComponents(picker));
  }

  // ---- HΛVØCZ mint feed: channel picker, and the TEST dry run (never in other servers)
  if (kind === 'mintch' || kind === 'minttest' || kind === 'mintrun') {
    if (!home) return show();
    if (kind === 'mintch') {
      const picker = new ChannelSelectMenuBuilder().setCustomId('setup:ch:mintFeed').setChannelTypes(...textTypes).setMinValues(0).setMaxValues(1).setPlaceholder('Choose the mint feed channel');
      return withMenu(`Choose the channel to use as: **${MINT_LABEL}**\nEvery new mint is posted there by itself (no command). Choose none to turn the mint feed off.`, new ActionRowBuilder().addComponents(picker));
    }
    if (kind === 'minttest') {
      const picker = new ChannelSelectMenuBuilder().setCustomId('setup:mintrun').setChannelTypes(...textTypes).setMaxValues(1).setPlaceholder('Choose a channel for the TEST posts');
      return withMenu('**Mint feed test (dry run)**: choose a channel. I post the last few real mints of the collection there, marked **TEST** (nothing is saved, the real feed is not touched). No real mint yet = one clearly marked sample.', new ActionRowBuilder().addComponents(picker));
    }
    await interaction.deferUpdate();
    const channel = interaction.guild.channels.cache.get(interaction.values[0]) || (await interaction.client.channels.fetch(interaction.values[0]).catch(() => null));
    let note;
    try {
      note = await require('../mintFeed').dryRun(interaction.client, channel);
    } catch (err) {
      note = `⚠️ Mint feed test failed: ${err.message}`;
    }
    return interaction.editReply(await panel(interaction.guild, note));
  }

  // ---- HΛVØCZ sales feed: channel picker, and the TEST dry run (never in other servers). Same as the mint feed.
  if (kind === 'salesch' || kind === 'salestest' || kind === 'salesrun') {
    if (!home) return show();
    if (kind === 'salesch') {
      const picker = new ChannelSelectMenuBuilder().setCustomId('setup:ch:salesFeed').setChannelTypes(...textTypes).setMinValues(0).setMaxValues(1).setPlaceholder('Choose the sales feed channel');
      return withMenu(`Choose the channel to use as: **${SALES_LABEL}**\nEvery sale on Magic Eden, Tensor and other marketplaces is posted there by itself (no command). Choose none to turn the sales feed off.`, new ActionRowBuilder().addComponents(picker));
    }
    if (kind === 'salestest') {
      const picker = new ChannelSelectMenuBuilder().setCustomId('setup:salesrun').setChannelTypes(...textTypes).setMaxValues(1).setPlaceholder('Choose a channel for the TEST posts');
      return withMenu(`**Sales feed test (dry run)**: choose a channel. I post the last few real sales of the collection there, marked **TEST** (nothing is saved, the real feed is not touched). No ${guilds.settings(guildId).name} sale yet = real sales of another collection, clearly marked as a demo. This can take up to a minute.`, new ActionRowBuilder().addComponents(picker));
    }
    await interaction.deferUpdate();
    const channel = interaction.guild.channels.cache.get(interaction.values[0]) || (await interaction.client.channels.fetch(interaction.values[0]).catch(() => null));
    let note;
    try {
      note = await require('../salesFeed').dryRun(interaction.client, channel);
    } catch (err) {
      note = `⚠️ Sales feed test failed: ${err.message}`;
    }
    return interaction.editReply(await panel(interaction.guild, note));
  }

  // ---- the main menu: show the matching picker (the same in every server)
  if (kind === 'menu') {
    const pick = interaction.values[0];
    if (pick.startsWith('ch:')) {
      const k = pick.slice(3);
      const picker = new ChannelSelectMenuBuilder().setCustomId(`setup:ch:${k}`).setChannelTypes(ChannelType.GuildText).setPlaceholder('Choose a channel');
      if (home) picker.setMinValues(0).setMaxValues(1); // HΛVØCZ: choose none = use the .env value again
      const walletNote = k === 'walletLog' ? '\n⚠️ Every wallet submission is posted there. A **public** channel exposes members\' wallet addresses: pick a private staff channel. The wallet admin panel (exports, open / close) is posted there too. Not set = the private logs channel is used. Full or shortened addresses: the **Log** button on the admin panel.' : k === 'wallet' ? '\nThe wallet panel (one Submit button per list) is posted there automatically.' : k === 'holder' ? '\nThe holder verification panel (Verify Holder, Refresh Roles, My Wallets) is posted there automatically. Set the rules with **Holder verification settings**.' : '';
      return withMenu(`Choose the channel to use as: **${labelOf(k)}**${walletNote}${home ? '\n(Choose none to go back to the .env value.)' : ''}`, new ActionRowBuilder().addComponents(picker));
    }
    if (pick === 'role') return withMenu('Choose the role I ping when a game opens (choose none to ping nobody).', new ActionRowBuilder().addComponents(new RoleSelectMenuBuilder().setCustomId('setup:role').setMinValues(0).setMaxValues(1).setPlaceholder('Choose a role')));
    if (pick === 'sources') return withMenu(`Choose the channels I should learn from (announcements, roadmap, lore, rules, FAQ...). I read their history once and keep learning from new posts. I never learn from normal chat channels unless you pick them here.${home ? ' In this server they are learned into a separate sheet: knowledge.md and the facts the boss taught are never changed.' : ''}`, new ActionRowBuilder().addComponents(new ChannelSelectMenuBuilder().setCustomId('setup:sources').setChannelTypes(...textTypes).setMinValues(0).setMaxValues(10).setPlaceholder('Choose up to 10 channels')));
    if (pick.startsWith('wrole:')) {
      const list = walletLists().find((l) => l.key === pick.slice(6));
      if (!list) return show();
      if (!plans.hasFeature(guildId, 'wallets')) return show(plans.lockedText(true));
      return withMenu(`Choose the **${list.role}**: only members with this role can press **Submit ${list.label} Wallet** on the wallet panel. Choose none to remove the ${list.label} list from the panel.`, new ActionRowBuilder().addComponents(new RoleSelectMenuBuilder().setCustomId(`setup:wrole:${list.key}`).setMinValues(0).setMaxValues(1).setPlaceholder(`Choose the ${list.role}`)));
    }
    if (pick === 'wpanel') {
      if (!plans.hasFeature(guildId, 'wallets')) return show(plans.lockedText(true));
      await interaction.deferUpdate();
      return interaction.editReply(await panel(interaction.guild, (await walletPanels(interaction)) || 'Nothing to post.'));
    }
    if (pick === 'boss') return withMenu('Choose the admin I call "boss" and obey in the control channel.', new ActionRowBuilder().addComponents(new UserSelectMenuBuilder().setCustomId('setup:boss').setPlaceholder('Choose a member')));
    if (pick === 'ticket') {
      const current = guilds.settings(guildId).ticketInstructions || guilds.DEFAULT_TICKET_TEXT;
      const input = new TextInputBuilder().setCustomId('text').setLabel('What should winners and buyers do?').setStyle(TextInputStyle.Paragraph).setMaxLength(300).setRequired(true).setValue(current.slice(0, 300));
      return interaction.showModal(new ModalBuilder().setCustomId('setup:ticketmodal').setTitle('Ticket instructions').addComponents(new ActionRowBuilder().addComponents(input)));
    }
    return show();
  }

  // ---- a picker was used: save (the same saving in every server: this server's guilds row)
  if (kind === 'ticketmodal') {
    const text = interaction.fields.getTextInputValue('text').replace(/@(everyone|here)/gi, '').replace(/\s+/g, ' ').trim().slice(0, 300);
    await guilds.update(guildId, { ticket_instructions: text || guilds.DEFAULT_TICKET_TEXT });
    return show('✅ Ticket instructions saved.');
  }
  if (kind === 'ch') {
    if (!channelKeys(guildId).some(([k]) => k === key) && !(HOME_FEEDS[key] && home) && key !== 'flex') return show(); // not a channel this server can set
    const id = interaction.values[0] || '';
    if (!id && key === 'flex') {
      await guilds.patchSettings(guildId, { channels: { flex: '' } });
      return show(home ? '✅ Flex channel removed: Flex uses the chat channel (Ask / Welcome) again.' : '✅ Flex channel removed: Flex is off.');
    }
    if (!id) {
      if (!home) return show();
      await guilds.patchSettings(guildId, { channels: { [key]: '' } });
      const removed = { mintFeed: '✅ Mint feed channel removed: the mint feed is off.', salesFeed: '✅ Sales feed channel removed: the sales feed is off.' };
      return show(removed[key] || `✅ ${labelOf(key)}: back to the .env value.`);
    }
    // only shop content goes to the shop: no other feature may use the marketplace channel
    const c = guilds.settings(guildId).channels;
    if (key !== 'marketplace' && id === c.marketplace) {
      return show(`⚠️ <#${id}> is the marketplace (shop) channel. Only shop content goes there, so it cannot also be the ${labelOf(key)}. Choose a different channel.`);
    }
    if (key === 'marketplace' && id === c.logs) {
      return show('⚠️ The logs channel and the marketplace (shop) channel must be different channels. Logs never go to the shop.');
    }
    const channel = interaction.guild.channels.cache.get(id);
    const me = interaction.guild.members.me;
    const perms = channel && me ? channel.permissionsFor(me) : null;
    if (perms && !perms.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
      return show(`⚠️ I cannot see or write in <#${id}>. Give my role **View Channel** and **Send Messages** there, then choose it again.`);
    }
    await guilds.patchSettings(guildId, { channels: { [key]: id } });
    if (key === 'marketplace' && plans.hasFeature(guildId, 'marketplace')) await require('../marketplace').ensureHeader(interaction.client, guildId).catch(() => {});
    if (key === 'wallet' || key === 'walletLog') {
      // the panel goes to the new channel right away (the old one is removed: never two panels)
      await interaction.deferUpdate();
      const warnFn = key === 'walletLog' ? walletFn('publicLogWarning') : null;
      const warn = warnFn ? warnFn(interaction.guild, channel) || '' : '';
      const w = await walletPanels(interaction);
      return interaction.editReply(await panel(interaction.guild, `✅ ${labelOf(key)} is now <#${id}>.${warn}${w ? `\n${w}` : ''}`));
    }
    if (key === 'holder') {
      // the holder verification panel goes to the new channel right away (the old one is removed: never two panels)
      await interaction.deferUpdate();
      const hp = await holderPanel(interaction);
      return interaction.editReply(await panel(interaction.guild, `✅ ${labelOf(key)} is now <#${id}>.${hp ? `\n${hp}` : ''}`));
    }
    return show(`✅ ${labelOf(key)} is now <#${id}>.`);
  }
  if (kind === 'wrole') {
    const list = walletLists().find((l) => l.key === key);
    if (!list) return show();
    if (!plans.hasFeature(guildId, 'wallets')) return show(plans.lockedText(true));
    const setListRole = walletFn('setListRole');
    if (!setListRole) return show('⚠️ The wallet list role cannot be saved: src/wallets.js on the server is outdated (upload it again). Nothing was changed.');
    await interaction.deferUpdate();
    const id = interaction.values[0] || '';
    const res = await setListRole(guildId, list.key, id || null, { managed: !!(id && interaction.roles?.get?.(id)?.managed) });
    if (res.error) return interaction.editReply(await panel(interaction.guild, `⚠️ ${res.error}`));
    const adminLog = walletFn('adminLog');
    if (adminLog) await adminLog(interaction.client, guildId, '💼 Wallet list role set', [`**${list.label}**: ${id ? `<@&${id}>` : 'none (list removed)'} by <@${interaction.user.id}> (/setup)`]);
    const w = await walletPanels(interaction);
    return interaction.editReply(await panel(interaction.guild, `✅ ${list.role}: ${id ? `<@&${id}>` : '*none* (the ' + list.label + ' button is removed from the panel)'}.${w ? `\n${w}` : ''}`));
  }
  if (kind === 'role') {
    const id = interaction.values[0] || '';
    await guilds.patchSettings(guildId, { pingRoleId: id });
    return show(id ? `✅ I will ping <@&${id}> for games. (The role must be mentionable, or my role needs "Mention @everyone, @here and All Roles".)` : '✅ I will not ping any role for games.');
  }
  if (kind === 'boss') {
    const id = interaction.values[0];
    if (interaction.users?.get(id)?.bot) return show('⚠️ A bot cannot be the boss. Choose a member.');
    await guilds.update(guildId, { boss_user_id: id });
    return show(`✅ <@${id}> is now my boss in this server.`);
  }
  if (kind === 'sources') {
    const ids = [...interaction.values];
    await guilds.patchSettings(guildId, { knowledgeSources: ids });
    if (!ids.length) return show(home ? '✅ No knowledge source channels. I use knowledge.md and what the boss teaches me in the control channel.' : '✅ No knowledge source channels. I only learn what the boss teaches me in the control channel.');
    if (!plans.hasFeature(guildId, 'knowledgeQa')) return show(`✅ Saved. ${plans.lockedText(true)} I will read these channels when premium is active (use \`/knowledge refresh\`).`);
    await show('✅ Saved. 📚 I am reading the history of the new source channels now. This can take a minute; check the result with `/knowledge view`.');
    // in the background: never blocks the menu
    learn
      .readNewSources(interaction.client, guildId)
      .then((results) => {
        const lines = results.map((r) => `<#${r.channelId}>: ${r.error ? `⚠️ ${r.error}` : `read ${r.read} messages, learned from ${r.learned} posts`}`);
        if (lines.length) return interaction.followUp({ content: `📚 Finished reading:\n${lines.join('\n')}`.slice(0, 1900), allowedMentions: { parse: [] }, ...EPH });
        return null;
      })
      .catch((err) => console.error('setup sources:', err.message));
    return null;
  }
  return show();
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('setup')
    .setDescription('[Admin] Set up Vexo: channels, game ping role, knowledge sources, ticket text')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  execute,
  handleComponent,
  CHANNEL_KEYS,
};
