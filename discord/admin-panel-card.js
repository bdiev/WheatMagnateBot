'use strict';

const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { cardMessage, section, separator, text, thumbnail } = require('./cards');
const { STATUS_EMOJIS } = require('./emojis');
const { COLORS, vitalsText } = require('./server-status-card');

const button = (id, label, style = ButtonStyle.Secondary, emoji = null) => {
  const built = new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
  return emoji ? built.setEmoji(emoji) : built;
};

/**
 * The owner's panel: how the bot is doing, then every feature next to its own button.
 * bot       { name, headUrl, inGame, uptime, notice, health, food, nearby }
 * features  [{ icon, name, state, buttonId, buttonLabel }]
 */
function buildAdminPanelMessage({ bot, features, paused, accountRow = null, notice = null }) {
  const nearby = bot.nearby.length ? `⚠️ Nearby: ${bot.nearby.join(', ')}` : '-# Nobody nearby';
  const status = bot.inGame
    ? [`🟢 In game${bot.uptime ? ` for ${bot.uptime}` : ''}`, vitalsText(bot), nearby]
    : [`${paused ? '⏸️ Paused' : '🔴 Out of the game'}`, bot.notice && bot.notice !== 'Paused' && `-# ${bot.notice}`];
  return cardMessage([
    section([`### ${bot.name}`, ...status].filter(Boolean).join('\n'), thumbnail(bot.headUrl, bot.name)),
    ...(notice ? [text(notice)] : []),
    separator(),
    ...features.map(({ icon, name, state, buttonId, buttonLabel }) =>
      section(`**${icon ? `${icon} ` : ''}${name}**\n-# ${state}`, button(buttonId, buttonLabel))),
    separator(),
    new ActionRowBuilder().addComponents(
      button('drop_button', 'Drop items', ButtonStyle.Secondary, STATUS_EMOJIS.drop),
      paused
        ? button('pause_resume_button', 'Resume bot', ButtonStyle.Success, STATUS_EMOJIS.resume)
        : button('pause_resume_button', 'Pause bot', ButtonStyle.Danger, STATUS_EMOJIS.pause)
    ),
    ...(accountRow ? [accountRow] : [])
  ], bot.inGame ? COLORS.online : paused ? COLORS.busy : COLORS.offline);
}

module.exports = { buildAdminPanelMessage };
