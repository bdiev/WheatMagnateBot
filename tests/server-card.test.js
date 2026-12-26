'use strict';

const assert = require('node:assert/strict');
const sharp = require('sharp');
const { Client, MessagePayload } = require('discord.js');
const { PGlite } = require('@electric-sql/pglite');
const { createServerCard, renderServerChart, scaleTop, serverCardCommand } = require('../discord/server-card');

const content = message => message.components[0].components.map(part => part.content).filter(Boolean).join('\n');
const status = { host: 'oldfag.org', server: { players: 36, tps: 19.42, ping: '23 ms', whitelist: [], nearby: [] }, bot: { name: 'Bot', inGame: true } };

(async () => {
  assert.deepEqual([0, 7, 36, 100, 101].map(scaleTop), [10, 10, 40, 100, 150]);
  assert.equal(serverCardCommand().toJSON().default_member_permissions, undefined, 'open to everyone');

  const db = new PGlite();
  await db.exec(`
    CREATE TABLE server_online_hourly (bucket TIMESTAMPTZ PRIMARY KEY, sample_count BIGINT, player_sum BIGINT);
    CREATE TABLE bot_tps_samples (sampled_at TIMESTAMPTZ, tps NUMERIC(5,2));
  `);
  const view = { ...status };
  const card = createServerCard({ pool: db, getStatus: () => view });
  const empty = await card.build();
  assert.match(content(empty), /Nothing was recorded/);
  assert.deepEqual(empty.files, []);

  await db.exec(`
    INSERT INTO server_online_hourly VALUES
      (date_trunc('hour', NOW()), 10, 300), (date_trunc('hour', NOW()) - INTERVAL '5 hours', 30, 1500),
      (date_trunc('hour', NOW()) - INTERVAL '24 hours', 60, 60000);
    INSERT INTO bot_tps_samples VALUES (NOW(), 20), (date_trunc('hour', NOW()) - INTERVAL '5 hours', 11), (NOW() - INTERVAL '3 days', 1);
  `);
  const message = await card.build();
  assert.match(content(message), /^### oldfag\.org\n🟢 Online, \*\*36\*\* players/);
  assert.match(content(message), /Players: \*\*45\*\* on average, busiest hour <t:\d+:t> with about \*\*50\*\*/, 'hours weigh by their samples; a day ago is left out');
  assert.match(content(message), /TPS: \*\*15\.5\*\* on average, lowest \*\*11\.0\*\* at <t:\d+:t>/);
  const { body, files } = await MessagePayload.create({ client: new Client({ intents: [] }) }, message).resolveBody().resolveFiles();
  assert.equal(files.length, 1);
  const media = body.components[0].components.find(part => part.type === 12);
  assert.equal(media.items[0].media.url, `attachment://${files[0].name}`);

  const hours = Array.from({ length: 24 }, (_, index) => ({ players: index === 3 ? null : 100, tps: index === 0 ? 5 : 20 }));
  const { data, info } = await sharp(await renderServerChart(hours)).raw().toBuffer({ resolveWithObject: true });
  const at = (slot, y) => [...data.subarray((y * info.width + 64 + slot * 26 + 13) * info.channels, (y * info.width + 64 + slot * 26 + 13) * info.channels + 3)];
  assert.deepEqual(at(2, 150), [87, 200, 77]);
  assert.deepEqual(at(3, 150), [30, 31, 34], 'an hour without a bot stays empty');
  assert.deepEqual(at(0, 320), [229, 83, 75], 'a bad TPS is red');
  assert.deepEqual(at(1, 320), [92, 179, 255]);

  view.server = null;
  assert.match(content(await card.build()), /No bot is in the game/);
  await db.close();
  console.log('Server card tests passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
