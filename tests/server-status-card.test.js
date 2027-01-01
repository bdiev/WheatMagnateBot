'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ActionRowBuilder, ButtonBuilder, Client, ComponentType, MessagePayload } = require('discord.js');
const { buildServerStatusMessage, isServerStatusMessage, serverStatusBlocks } = require('../discord/server-status-card');

const { STATUS_EMOJIS: icons } = require('../discord/emojis');

const bot = { name: 'WheatMagnate', inGame: true, uptime: '4h 48m', playtime: '577d 16h', health: 20, food: 20 };
const server = { players: 36, tps: 19.42, ping: '23 ms', whitelist: [':a: One', ':b: Two'], nearby: [] };
const view = extra => ({ host: 'oldfag.org', server, bot, ...extra });

assert.deepEqual(serverStatusBlocks(view()), [
  `### oldfag.org\n🟢 Online, **36** players\n-# ${icons.tps} TPS 19.4 · ${icons.serverPing} ping 23 ms`,
  `**${icons.whitelist} Whitelist**\n:a: One\n:b: Two`,
  '-# Nobody nearby · in game 4h 48m · played 577d 16h'
]);

const uneasy = serverStatusBlocks(view({ bot: { ...bot, health: 9.4, food: 17 }, server: { ...server, tps: 11, nearby: [':x: Foe, 42 blocks'], whitelist: [] } }));
assert.match(uneasy[0], /TPS 11\.0 🔴/, 'a bad TPS stands out');
assert.deepEqual(uneasy.slice(1), ['-# Nobody from the whitelist is online', `**${icons.nearby} Nearby**\n:x: Foe, 42 blocks`,
  `⚠️ ${icons.health} Health **9.5/20** · ${icons.food} food **17/20**\n-# In game 4h 48m · played 577d 16h`]);

const out = { ...bot, inGame: false, notice: 'Trying to reconnect' };
assert.equal(serverStatusBlocks(view({ bot: out, watchedBy: 'Miner' })).at(-1), '**WheatMagnate is out of the game**\nTrying to reconnect\n-# Watched by Miner');
assert.match(serverStatusBlocks(view({ bot: out, server: null }))[0], /No bot is in the game/);
assert.match(serverStatusBlocks(view({ server: { ...server, whitelist: Array.from({ length: 13 }, (_, i) => `P${i}`) } }))[1], /P9\n-# and 3 more$/);

const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('seen_button').setLabel('Seen').setStyle(2));
const message = buildServerStatusMessage({ ...view(), headUrl: 'https://example.org/h.png', buttons: [row.toJSON().components], now: 1_700_000_000_000 });
const parts = message.components[0].components;
assert.deepEqual(parts.map(part => part.type), [ComponentType.Section, ComponentType.Separator, ComponentType.TextDisplay,
  ComponentType.Separator, ComponentType.TextDisplay, ComponentType.Separator, ComponentType.ActionRow]);
assert.match(parts[4].content, /Updated <t:1700000000:R>$/);
assert.notEqual(message.components[0].accent_color, buildServerStatusMessage({ ...view({ bot: out }), headUrl: 'x' }).components[0].accent_color);
assert.equal(isServerStatusMessage(message, 'seen_button'), true, 'the card is found again');
assert.equal(isServerStatusMessage({ components: [row.toJSON()], embeds: [{}] }, 'seen_button'), true, 'and so is the embed before it');
assert.equal(isServerStatusMessage({ components: [] }, 'seen_button'), false);

// What discord.js really sends when the old embed message is edited
const client = new Client({ intents: [] });
const { body } = MessagePayload.create({ client }, message).resolveBody();
assert.equal(body.flags, 32768);
assert.deepEqual([body.content, body.embeds], [undefined, []]);
assert.deepEqual(body.allowed_mentions.parse, []);
assert.equal(body.components[0].accent_color, 0x57c84d);
assert.equal(body.components[0].components.at(-1).components[0].custom_id, 'seen_button');

const source = fs.readFileSync(path.resolve(__dirname, '..', 'bot.js'), 'utf8');
assert.match(source, /channel\.send\(getServerStatusMessage\(\)\)/);
assert.equal((source.match(/statusMessage\.edit\(getServerStatusMessage\(/g) || []).length, 2, 'a card can never be edited back into an embed');
assert.doesNotMatch(source, /statusMessage\.edit\(\{/);
console.log('Server Status card tests passed.');

// The address of the head changes with the skin, or Discord would keep the old picture
(async () => {
  const { createHeadUrl } = require('../discord/head-url');
  let [time, hash, asked] = [0, 'aaa', 0];
  const headUrl = createHeadUrl({ now: () => time, ttlMs: 100, retryMs: 10, resolveSkin: async () => { asked += 1; if (!hash) throw new Error('offline'); return { textureHash: hash }; } });
  const settled = async () => { headUrl('Magnate'); await new Promise(setImmediate); return headUrl('magnate'); };
  assert.equal(headUrl('Magnate'), 'https://minotar.net/helm/Magnate/128.png', 'until the skin is known');
  assert.equal(await settled(), 'https://mc-heads.net/avatar/aaa/128.png');
  hash = 'bbb';
  time = 99;
  assert.equal(await settled(), 'https://mc-heads.net/avatar/aaa/128.png');
  assert.equal(asked, 1);
  time = 100;
  assert.equal(await settled(), 'https://mc-heads.net/avatar/bbb/128.png');
  hash = null;
  time = 200;
  assert.equal(await settled(), 'https://mc-heads.net/avatar/bbb/128.png', 'the last known skin stays');
  hash = 'ccc';
  time = 210;
  assert.equal(await settled(), 'https://mc-heads.net/avatar/ccc/128.png', 'asked again soon after a failure');
  // A card that is sent once waits for the skin, though not for an answer that does not come
  const player = { username: 'Oak', uuid: 'u-1' };
  const once = createHeadUrl({ resolveSkin: async ({ uuid }) => ({ textureHash: `of-${uuid}` }) });
  assert.equal(await once.load(player), 'https://mc-heads.net/avatar/of-u-1/128.png');
  const silent = createHeadUrl({ waitMs: 5, resolveSkin: () => new Promise(() => {}) });
  assert.equal(await silent.load(player), 'https://minotar.net/helm/u-1/128.png');
})().catch(error => { console.error(error); process.exitCode = 1; });
