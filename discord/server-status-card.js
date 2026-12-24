'use strict';

const { MessageFlags } = require('discord.js');
const { getTpsIndicator } = require('./aggregate-obsidian-status');

const MAX_LISTED_PLAYERS = 10;
const COLORS = Object.freeze({ online: 0x57c84d, offline: 0xe5534b, busy: 0xf0b232 });
// Discord component types
const ACTION_ROW = 1;
const SECTION = 9;
const TEXT = 10;
const THUMBNAIL = 11;
const SEPARATOR = 14;
const CONTAINER = 17;

/**
 * Discord wraps right after a custom emoji image even across a no-break space,
 * so each player gets a line of its own to keep the head beside the name.
 */
function playerBlock(title, players) {
  const hidden = players.length - MAX_LISTED_PLAYERS;
  return [`**${title}**`, ...players.slice(0, MAX_LISTED_PLAYERS), ...(hidden > 0 ? [`-# and ${hidden} more`] : [])].join('\n');
}

/** Full health and food carry no information, so they are told only once either drops. */
function vitalsText({ health, food }) {
  const [hp, hunger] = [health, food].map(value => Math.round(value * 2) / 2);
  if (hp >= 20 && hunger >= 20) return null;
  return `${Math.min(hp, hunger) <= 10 ? '⚠️ ' : ''}Health **${hp}/20**, food **${hunger}/20**`;
}

/**
 * The status as blocks of Discord text, the first one being the server itself.
 * server  { players, tps, ping, whitelist, nearby } as the watching bot sees it, or null;
 * bot     { name, inGame, uptime, playtime, health, food, notice }.
 */
function serverStatusBlocks({ host, server, bot, watchedBy = null }) {
  const blocks = [];
  if (server) {
    const mood = getTpsIndicator(server.tps);
    const tps = server.tps == null ? 'is being measured' : `${Number(server.tps).toFixed(1)}${mood === '🟢' ? '' : ` ${mood}`}`;
    blocks.push(`### ${host}\n🟢 Online, **${server.players}** players\n-# TPS ${tps} · ping ${server.ping}`);
    blocks.push(server.whitelist.length ? playerBlock('Whitelist', server.whitelist) : '-# Nobody from the whitelist is online');
    // Only the main bot looks around itself
    if (bot.inGame && server.nearby.length) blocks.push(playerBlock('Nearby', server.nearby));
  } else {
    blocks.push(`### ${host}\n🔴 No bot is in the game`);
  }
  if (bot.inGame) {
    const quiet = [server && !server.nearby.length ? 'Nobody nearby' : null, `in game ${bot.uptime}`, `played ${bot.playtime}`].filter(Boolean).join(' · ');
    blocks.push([vitalsText(bot), `-# ${quiet[0].toUpperCase()}${quiet.slice(1)}`].filter(Boolean).join('\n'));
  } else {
    blocks.push([`**${bot.name} is out of the game**`, bot.notice, watchedBy ? `-# Watched by ${watchedBy}` : null].filter(Boolean).join('\n'));
  }
  return blocks;
}

/** The whole message: a card with the blocks parted by lines and the buttons at its foot. */
function buildServerStatusMessage({ buttons = [], busy = false, headUrl, now = Date.now(), ...status }) {
  const [server, ...blocks] = serverStatusBlocks(status);
  const text = content => ({ type: TEXT, content });
  const updated = `\n-# Updated <t:${Math.floor(now / 1000)}:R>`;
  blocks[blocks.length - 1] += updated;
  return {
    flags: MessageFlags.IsComponentsV2,
    // The message was an embed before; it must have none to become a card
    embeds: [],
    allowedMentions: { parse: [] },
    components: [{
      type: CONTAINER,
      accent_color: busy ? COLORS.busy : status.bot.inGame ? COLORS.online : COLORS.offline,
      components: [
        { type: SECTION, components: [text(server)], accessory: { type: THUMBNAIL, media: { url: headUrl }, description: status.bot.name } },
        ...blocks.flatMap(block => [{ type: SEPARATOR }, text(block)]),
        { type: SEPARATOR },
        ...buttons.map(row => ({ type: ACTION_ROW, components: row }))
      ]
    }]
  };
}

/** A card has no title to look for, so the status message is known by its own button. */
function isServerStatusMessage(message, buttonId) {
  const holds = parts => (parts || []).some(part =>
    (part.customId ?? part.custom_id ?? part.data?.custom_id) === buttonId || holds(part.components));
  return holds(message?.components);
}

module.exports = { buildServerStatusMessage, isServerStatusMessage, serverStatusBlocks };
