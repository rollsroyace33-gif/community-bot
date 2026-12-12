// /help: what Vexo can do in this server (locked features are marked).
const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags, EmbedBuilder } = require('discord.js');
const config = require('../config');
const plans = require('../plans');
const guilds = require('../guilds');
const scam = require('../scam');

module.exports = {
  data: new SlashCommandBuilder().setName('help').setDescription('What Vexo can do in this server'),
  async execute(interaction) {
    const has = (f) => plans.hasFeature(interaction, f);
    const mark = (f) => (has(f) ? '' : ' 🔒');
    const isAdmin = !!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild);
    const xChannel = guilds.settings(interaction).channels.xDrop;
    const gwChannel = guilds.settings(interaction).channels.giveaway;
    const rfChannel = guilds.getFeatureChannel(interaction, 'raffle');
    const wlChannel = guilds.getFeatureChannel(interaction, 'wallet');
    const scamOn = scam.settings(interaction).enabled && has('automod');
    const mfChannel = guilds.isHome(interaction) ? guilds.getFeatureChannel(interaction, 'mintFeed') : ''; // HΛVØCZ only
    const sfChannel = guilds.isHome(interaction) ? guilds.getFeatureChannel(interaction, 'salesFeed') : ''; // HΛVØCZ only
    const fxChannel = (() => { try { return require('../flex').channelOf(interaction.guildId); } catch { return ''; } })(); // src/flex.js
    const embed = new EmbedBuilder()
      .setTitle('Vexo help')
      .setColor(0x5865f2)
      .setDescription(`I'm Vexo, created by ${config.creatorName}. 🔒 = premium feature that is locked in this server right now.`)
      .addFields(
        { name: 'For everyone', value: [`\`/ask\` ask about this community${mark('knowledgeQa')}`, `\`/points\` your balance · \`/leaderboard\` top 10${mark('points')}`, `Marketplace channel: **Purchase** and **My Points** buttons${mark('marketplace')}`, ...(xChannel ? [`X posts channel <#${xChannel}>: drop your X post link, get ${config.xDrop.points} points${mark('points')}`] : []), ...(scamOn ? ['See a scam? Reply to that message with the word "scam" and I will check it'] : []), `Talk to me: mention me or say "vexo"${mark('aiChat')}`, 'Games: press **Join** on a Rumble Royale, type numbers in a Number Guess Game', `Giveaways${gwChannel ? ` in <#${gwChannel}>` : ''}: press **Join** on a giveaway, one entry per member${mark('giveaway')}`, `Raffles${rfChannel ? ` in <#${rfChannel}>` : ''}: press **Join** / **Buy more tickets** to buy tickets with your points${mark('raffle')}`, `Wallets${wlChannel ? ` in <#${wlChannel}>` : ''}: press your list's **Submit Wallet** button (OG, WL, Free Mint...) to submit or update your public Solana address (never your seed phrase)${mark('wallets')}`, ...(mfChannel ? [`Mint feed <#${mfChannel}>: every new ${config.homeGuildName} mint is posted live, with the minted / supply progress`] : []), ...(sfChannel ? [`Sales feed <#${sfChannel}>: every ${config.homeGuildName} sale (Magic Eden, Tensor and others) is posted live, with price, buyer and seller`] : []), ...(fxChannel ? [`Flex <#${fxChannel}>: verified holders type \`flex\`, \`flex crown\` or \`flex #123\` to show one of their NFTs${mark('flex')}`] : [])].join('\n') }
      );
      if (isAdmin && guilds.isHome(interaction)) embed.addFields({ name: 'Admins: mint feed (this server only)', value: '`/setup` > **Mint feed channel**: pick the channel, mints are posted by themselves (no command). `/setup` > **Mint feed test (dry run)**: posts the last few real mints marked TEST. The HΛVØCZ collection is built in; needs HELIUS_API_KEY.' });
      if (isAdmin && guilds.isHome(interaction)) embed.addFields({ name: 'Admins: sales feed (this server only)', value: '`/setup` > **Sales feed channel**: pick the channel, sales are posted by themselves (no command). `/setup` > **Sales feed test (dry run)**: posts the last few real sales marked TEST. Same collection and HELIUS_API_KEY as the mint feed.' });
    if (isAdmin) {
      embed.addFields(
        { name: 'Admins: setup', value: '`/setup` channels (incl. the X posts, giveaway, raffle, NFT Radar and SOL Radar channels), game ping role, knowledge source channels, boss, ticket text\n`/status` plan, days left, features, channels' },
        { name: 'Admins: games and giveaways (free)', value: `\`/rumble start|cancel|status\` Rumble Royale\n\`/guess start|cancel|status\` Number Guess Game\n\`/giveaway start|end|reroll|cancel|list\` giveaways with a Join button, optional picture, required role and points prize${mark('giveaway')}` },
        { name: 'Admins: points raffles', value: `\`/raffle create\` title, prize, picture, entry cost in points per ticket (0 = free), winners, duration, max tickets per member, total ticket cap\n\`/raffle end\` draw now · \`/raffle cancel\` cancel and refund everyone · \`/raffle list\`${mark('raffle')}` },
        { name: 'Admins: wallet submissions', value: `No command needed: \`/setup\` > Wallet list role (OG, WL, Free Mint Access) and the wallet channels; the panel is posted by itself. The admin panel in the wallet log channel has Export CSV, Open / Close, Stats.\nOptional: \`/wallet roles add|remove|list\` more lists · \`/wallet panel\` refresh the panels\n\`/wallet open\` (optional deadline) · \`/wallet close\` · \`/wallet stats\` · \`/wallet check\` · \`/wallet remove\`\n\`/wallet export\` CSV file (filter by list, wallet column only) · \`/wallet logmode\` full or shortened addresses in the log${mark('wallets')}` },
        { name: 'Admins: radar', value: `\`/solradar status|on|off|times|now|preview\` SOL Radar: 4 to 5 SOL market updates a day in the SOL Radar channel${mark('solRadar')}\n\`/nftradar status|pending|preview|run|add|on|off\` NFT Radar: upcoming Solana mints, posted only after an admin presses Approve in the logs channel${mark('nftRadar')}` },
        { name: 'Admins: premium', value: [`\`/knowledge view|refresh|clear\`${mark('knowledgeQa')}`, `\`/automod\` rules on/off, blocked words, allowed links${mark('automod')}`, `\`/automod scam\` scam protection on/off, auto or alert-only · \`/automod scamphrase\` · \`/automod trustrole\` · \`/automod test\` dry run${mark('automod')}`, `\`/additem\` \`/edititem\` \`/removeitem\` \`/listitems\` \`/pending\` \`/refund\` \`/setupmarketplace\`${mark('marketplace')}`, `\`/addpoints\` \`/removepoints\`${mark('points')}`, `Control channel: write orders in plain language ("host a rumble at 8 pm, prize 100 points", "remember: mint is on March 3")${mark('aiChat')}`, `Control channel: "host a giveaway for 1 NFT, 24 hours, 2 winners" (attach a picture if you like)${mark('giveaway_orders')}`].join('\n') }
      );
    }
    return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  },
};
