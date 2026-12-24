'use strict';

const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { cardMessage, section, separator, text, thumbnail } = require('./cards');
const { COLORS, vitalsText } = require('./server-status-card');

const button = (id, label, style = ButtonStyle.Secondary) =>
  new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);

/**
 * The owner's panel: how the bot is doing, then every feature next to its own button.
 * bot       { name, headUrl, inGame, uptime, notice, health, food, nearby }
 * features  [{ name, state, buttonId, buttonLabel }]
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
    ...features.map(({ name, state, buttonId, buttonLabel }) =>
      section(`**${name}**\n-# ${state}`, button(buttonId, buttonLabel))),
    separator(),
    new ActionRowBuilder().addComponents(
      button('drop_button', 'Drop items'),
      paused
        ? button('pause_resume_button', 'Resume bot', ButtonStyle.Success)
        : button('pause_resume_button', 'Pause bot', ButtonStyle.Danger)
    ),
    ...(accountRow ? [accountRow] : [])
  ], bot.inGame ? COLORS.online : paused ? COLORS.busy : COLORS.offline);
}

module.exports = { buildAdminPanelMessage };
