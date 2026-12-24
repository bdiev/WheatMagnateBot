'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');

// The module keeps its caches under data/ of the folder the bot runs in
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'player-heads-'));
const startFolder = process.cwd();
process.chdir(folder);
const { STATUS_EMOJIS } = require('../discord/emojis');
const { createPlayerHeadEmojis } = require('../discord/player-head-emojis');

const calls = [];
const emojis = new Map();
emojis.find = test => [...emojis.values()].find(test);
emojis.filter = test => new Map([...emojis].filter(([, emoji]) => test(emoji)));
let nextId = 100;
const manager = {
  fetch: async () => emojis,
  create: async ({ name }) => {
    const id = String(nextId++);
    const emoji = {
      id,
      name,
      delete: async () => { calls.push(`delete ${emoji.name}`); emojis.delete(id); },
      setName: async value => { calls.push(`rename ${emoji.name} ${value}`); emoji.name = value; return emoji; }
    };
    calls.push(`create ${name}`);
    emojis.set(id, emoji);
    return emoji;
  }
};
const client = { isReady: () => true, application: { emojis: manager }, channels: { fetch: async () => null } };
const whitelist = ['Fresh_Player'];
const cache = () => JSON.parse(fs.readFileSync(path.join('data', 'player_head_emojis.json'), 'utf8'));

(async () => {
  const skin = color => sharp({ create: { width: 8, height: 8, channels: 4, background: color } }).png().toBuffer();
  let image = await skin('#d63748');
  global.fetch = async () => new Response(image, { headers: { 'content-type': 'image/png' } });

  const create = () => createPlayerHeadEmojis({
    channelId: '1',
    getDiscordClient: () => client,
    getWhitelist: () => whitelist,
    refreshWhitelist: async () => { calls.push('refresh'); }
  });
  const heads = create();

  assert.equal(heads.getPlayerHeadEmoji('Stranger'), STATUS_EMOJIS.players);
  assert.equal(calls.length, 0, 'a player off the whitelist gets no emoji of their own');

  await heads.reconcileWhitelistedPlayerHeadEmojis();
  assert.deepEqual(calls.splice(0), ['refresh', 'create Fresh_Player']);
  assert.equal(heads.getPlayerHeadEmoji('fresh_player'), '<:Fresh_Player:100>');
  assert.deepEqual(cache(), { fresh_player: '<:Fresh_Player:100>' }, 'heads of players off the whitelist are dropped');

  await heads.reconcileWhitelistedPlayerHeadEmojis();
  assert.deepEqual(calls.splice(0), ['refresh'], 'an unchanged skin is not uploaded again');

  image = await skin('#3748d6');
  await heads.reconcileWhitelistedPlayerHeadEmojis();
  assert.deepEqual(calls.splice(0), ['refresh', 'create Fresh_Player_skin', 'delete Fresh_Player', 'rename Fresh_Player_skin Fresh_Player']);

  await heads.recreatePlayerHeadEmoji('Fresh_Player');
  assert.deepEqual(calls.splice(0), ['create Fresh_Player_skin', 'delete Fresh_Player', 'rename Fresh_Player_skin Fresh_Player'],
    'a re-added player gets a fresh emoji even with the same skin');

  assert.equal(create().formatPlayerHeadName('Fresh_Player', 'bold'), '<:Fresh_Player:102>\u00A0**Fresh_Player**',
    'the cache survives a restart');

  whitelist.length = 0;
  assert.equal(await heads.deletePlayerHeadEmoji('Fresh_Player'), true);
  assert.deepEqual(calls, ['delete Fresh_Player']);
  assert.deepEqual(cache(), {});

  console.log('Player head emojis tests passed.');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  process.chdir(startFolder);
  fs.rmSync(folder, { recursive: true, force: true });
});
