'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ButtonStyle, Client, MessageFlags, MessagePayload } = require('discord.js');
const { PGlite } = require('@electric-sql/pglite');
const sharp = require('sharp');
const { createCardCommands } = require('../discord/card-commands');
const { agoText, createPlayerCards, lastVisit, lengthText, playerCardCommands, similarNames } = require('../discord/player-card');
const { loadTexture, renderSkinSheet } = require('../discord/skin-image');
const { keepCard } = require('../discord/cards');
const { createPlaytimeFeature } = require('../features/playtime');

const { formatPlaytime } = createPlaytimeFeature({ pool: null });
const uuid = '11111111-1111-4111-8111-111111111111';
const hour = 3_600_000;
const ago = ms => new Date(Date.now() - ms);

const content = message => message.components[0].components.flatMap(part => part.components?.map(item => item.content) || [part.content]).filter(Boolean).join('\n');
const buttons = message => message.components[0].components.at(-1).components || [];
const profileUrl = name => `https://example.org/player/${name}`;
const buildWith = ({ views }) => (name, command = 'player') => views.find(view => view.command === command).build(name);

function testPureParts() {
  const now = Date.now();
  assert.equal(agoText(now - 60_000, now), '1 minute ago');
  assert.equal(agoText(now - 5 * hour, now), '5 hours ago');
  assert.equal(agoText(now - 72 * hour, now), '3 days ago');
  assert.equal(agoText(now - 65 * 24 * hour, now), '2 months ago');
  assert.deepEqual(similarNames('OakRuner', ['Stranger', 'OakRunners', 'OakRunner']), ['OakRunner', 'OakRunners']);

  assert.deepEqual([0.5, 1, 45, 100, 366, 800].map(days => lengthText(0, days * 24 * hour)),
    [null, '1 day', '45 days', '3 months', '1 year', '2 years 2 months']);

  const joined = ms => ({ event_type: 'player_joined', occurred_at: ago(ms) });
  const left = ms => ({ event_type: 'player_left', occurred_at: ago(ms) });
  const events = [joined(1 * hour), left(5 * hour), joined(7 * hour)];
  assert.equal(lastVisit(events, { isOnline: true, onlineSince: ago(1 * hour) }).seconds, 7200, 'the visit before the running one');
  assert.equal(lastVisit(events, { isOnline: true, onlineSince: null }), null, 'an unknown start leaves the previous visit unknown');
  assert.equal(lastVisit([left(1 * hour), left(3 * hour)], { isOnline: false }).seconds, null, 'no length without a join');
  assert.equal(lastVisit([], { isOnline: false }), null);

  const commands = playerCardCommands().map(command => command.toJSON());
  assert.deepEqual(commands.map(command => command.name), ['player', 'skins', 'names']);
  for (const command of commands) {
    assert.equal(command.default_member_permissions, undefined, 'the commands are open to everyone');
    assert.equal(command.options[0].autocomplete, true);
  }
}

async function createDatabase() {
  const db = new PGlite();
  await db.exec(`
    CREATE TABLE player_activity (id SERIAL PRIMARY KEY, username VARCHAR(255) UNIQUE, player_uuid UUID, last_seen TIMESTAMP, last_online TIMESTAMP,
      online_since TIMESTAMPTZ, registration_at TIMESTAMPTZ, is_online BOOLEAN DEFAULT FALSE, last_ping_ms INTEGER, admin_notes TEXT,
      observed_message_count BIGINT, observed_message_count_at TIMESTAMPTZ);
    CREATE TABLE player_name_history (player_uuid UUID, username VARCHAR(32), first_seen TIMESTAMPTZ DEFAULT NOW(), last_seen TIMESTAMPTZ DEFAULT NOW());
    CREATE TABLE player_skin_history (id BIGSERIAL, player_uuid UUID, texture_hash VARCHAR(128), texture_url TEXT, model VARCHAR(16), first_seen TIMESTAMPTZ, last_seen TIMESTAMPTZ);
    CREATE TABLE player_cape_history (id BIGSERIAL, player_uuid UUID, cape_hash VARCHAR(128), cape_url TEXT, cape_name TEXT, cape_source TEXT, first_seen TIMESTAMPTZ, last_seen TIMESTAMPTZ);
    CREATE TABLE whitelist (username VARCHAR(255), player_uuid UUID);
    CREATE TABLE player_playtime (username VARCHAR(255), player_uuid UUID, total_seconds BIGINT, tracking_since TIMESTAMPTZ);
    CREATE TABLE player_playtime_daily (identity_key TEXT, day DATE, seconds BIGINT);
    CREATE TABLE game_chat_messages (username VARCHAR(255), player_uuid UUID, message_count INTEGER, created_at TIMESTAMPTZ);
    CREATE TABLE player_session_events (id BIGSERIAL, username VARCHAR(255), event_type VARCHAR(32), occurred_at TIMESTAMPTZ);
    INSERT INTO player_activity (username, player_uuid, last_seen, online_since, registration_at, is_online, last_ping_ms, admin_notes, observed_message_count, observed_message_count_at)
      VALUES ('OakRunner', '${uuid}', NOW(), NOW() - INTERVAL '2 hours', '2021-03-12', TRUE, 64, 'secret note', 1000, NOW() - INTERVAL '1 day');
    INSERT INTO player_activity (username, last_seen, registration_at) VALUES
      ('Mira_Stone_', NOW() - INTERVAL '5 days', '2023-08-03'), ('DarkOak', NOW() - INTERVAL '3 days', NULL), ('bad name!', NOW(), NULL);
    INSERT INTO player_name_history VALUES ('${uuid}', 'OakRunner', '2024-05-01', NOW()), ('${uuid}', 'Old_Oak_', '2022-01-01', '2023-01-01'), ('${uuid}', 'OldOak', '2023-01-02', '2024-04-30');
    INSERT INTO player_skin_history (player_uuid, texture_hash, texture_url, model, first_seen, last_seen)
      SELECT '${uuid}', 'skin' || n, 'https://textures.minecraft.net/texture/skin' || n, 'slim', '2024-01-01'::timestamptz + n * INTERVAL '1 day', '2024-02-01'::timestamptz + n * INTERVAL '1 day' FROM generate_series(1, 10) n;
    INSERT INTO player_cape_history (player_uuid, cape_hash, cape_url, cape_name, cape_source, first_seen, last_seen) VALUES ('${uuid}', 'cape1', 'https://textures.minecraft.net/texture/cape1', 'Migrator', 'mojang', '2024-03-01', '2024-03-01');
    INSERT INTO whitelist VALUES ('OakRunner', '${uuid}');
    INSERT INTO player_playtime VALUES ('OakRunner', '${uuid}', 356400, NULL), ('Mira_Stone_', NULL, 7200, NULL),
      ('Longest', NULL, 356000, NOW() - INTERVAL '1 hour'), ('Shorter', NULL, 100, NULL);
    INSERT INTO player_playtime_daily VALUES ('${uuid}', (NOW() AT TIME ZONE 'UTC')::date, 3600), ('${uuid}', (NOW() AT TIME ZONE 'UTC')::date - 6, 7200),
      ('${uuid}', (NOW() AT TIME ZONE 'UTC')::date - 7, 999999), ('mira_stone_', (NOW() AT TIME ZONE 'UTC')::date - 5, 4800);
    INSERT INTO game_chat_messages VALUES ('OakRunner', '${uuid}', 5, NOW()), ('OldOak', '${uuid}', 500, NOW() - INTERVAL '2 days'), ('Mira_Stone_', NULL, 3, NOW());
    INSERT INTO player_session_events (username, event_type, occurred_at) VALUES
      ('OldOak', 'player_joined', NOW() - INTERVAL '30 hours'), ('OldOak', 'player_left', NOW() - INTERVAL '27 hours'), ('OakRunner', 'player_joined', NOW() - INTERVAL '2 hours'),
      ('Mira_Stone_', 'player_joined', NOW() - INTERVAL '122 hours'), ('Mira_Stone_', 'player_left', NOW() - INTERVAL '120 hours');
  `);
  return db;
}

async function testCards(cards) {
  const buildMessage = buildWith(cards);
  const online = await buildMessage('oakrunner');
  const onlineText = content(online);
  assert.match(onlineText, /^### OakRunner\n🟢 Online for \*\*2h 0m\*\*\n-# Whitelist · first joined <t:\d+:D>/);
  assert.match(onlineText, /Total \*\*4d 3h 0m\*\* · #2 by playtime\n7 days \*\*3h 0m\*\* · today \*\*1h 0m\*\*/, 'seven days end with today');
  assert.match(onlineText, /Previous visit\*\*\nEnded <t:\d+:f> · lasted \*\*3h 0m\*\*/, 'a visit under the old name counts');
  assert.match(onlineText, /1,005 messages · <:Server_Ping_5:\d+> ping 64 ms/, 'messages older than the server total are not added to it');
  assert.doesNotMatch(JSON.stringify(online), /secret note/, 'admin notes stay out of the card');
  assert.deepEqual(buttons(online).map(button => button.label), ['Skins', 'Names', 'Refresh', 'Open profile']);
  assert.equal(buttons(online).at(-1).style, ButtonStyle.Link);
  for (const command of ['player', 'skins', 'names']) {
    const ids = buttons(await buildMessage('DarkOak', command)).map(button => button.custom_id).filter(Boolean);
    assert.equal(new Set(ids).size, ids.length, 'Discord refuses a card with the same button id twice');
    assert.deepEqual(['player', 'skins', 'names'].filter(tab => !ids.includes(`${tab}_card:DarkOak`)), command === 'player' ? [] : [command]);
  }

  assert.match(content(await buildMessage('OldOak')), /### OakRunner[\s\S]*searched as OldOak/, 'an old name finds the player');

  const offline = await buildMessage('Mira_Stone_');
  assert.match(content(offline), /^### Mira\\_Stone\\_\n🔴 Offline, last seen <t:\d+:R>\n-# First joined/, 'underscores do not turn into markdown');
  assert.match(content(offline), /Last visit\*\*\nEnded <t:\d+:f> · lasted \*\*2h 0m\*\*/);
  assert.match(content(offline), /#3 by playtime/, 'the running session of others counts for the place');
  assert.match(content(offline), /-# <:Book_Orange:\d+> 3 messages$/, 'no ping for a player out of the game');
  assert.notEqual(offline.components[0].accent_color, online.components[0].accent_color);

  const unknown = await buildMessage('OakRuner');
  assert.match(content(unknown), /No player called OakRuner/);
  assert.deepEqual(buttons(unknown).map(button => button.custom_id), ['player_card:OakRunner']);
  assert.match(content(await buildMessage('Nobody_Like')), /never seen this name on the server\.$/);
  assert.match(content(await buildMessage("x'; DROP--")), /No player called/);

  assert.doesNotMatch(content(await buildMessage('DarkOak')), /by playtime/, 'no place without playtime');

  const { body } = MessagePayload.create({ client: new Client({ intents: [] }) }, online).resolveBody();
  assert.equal(body.flags, MessageFlags.IsComponentsV2);

  const names = content(await buildMessage('oldoak', 'names'));
  assert.match(names, /^### OakRunner\n<:Book_Yellow:\d+> \*\*3\*\* names seen on the server\n`3` \*\*OakRunner\*\*\n-# Now · since <t:\d+:D> · \d year/);
  assert.match(names, /`2` \*\*OldOak\*\*\n-# <t:\d+:D> → <t:\d+:D> · 1 year 3 months\n`1` \*\*Old\\_Oak\\_\*\*\n/, 'the latest former name comes first');
  assert.deepEqual(buttons(await buildMessage('OakRunner', 'names')).map(button => button.url).filter(Boolean), [profileUrl('OakRunner'), `https://namemc.com/profile/${uuid}`]);
  assert.match(content(await buildMessage('DarkOak', 'names')), /No other names were seen/);

  const typo = await buildMessage('OakRuner', 'skins');
  assert.deepEqual(buttons(typo).map(button => button.custom_id), ['skins_card:OakRunner'], 'a similar name keeps the command');
  assert.match(content(await buildMessage('DarkOak', 'skins')), /No skins of this player are saved yet/);
}

async function testSkins(db) {
  const sheets = [];
  const heads = createPlayerCards({ pool: db, profileUrl, formatPlaytime, renderSheet: async () => Buffer.from('png'), loadHeadUrl: async player => `https://heads.example/${player.username}` });
  for (const command of ['player', 'skins', 'names']) {
    assert.match(JSON.stringify((await buildWith(heads)('OakRunner', command)).components), /https:\/\/heads\.example\/OakRunner/, `${command} shows the current head`);
  }
  const cards = createPlayerCards({ pool: db, profileUrl, formatPlaytime, renderSheet: async sheet => { sheets.push(sheet); return Buffer.from('png'); } });
  const card = await buildWith(cards)('OakRunner', 'skins');
  assert.deepEqual(sheets[0].skins.map(skin => skin.hash), ['skin10', 'skin9', 'skin8', 'skin7', 'skin6', 'skin5', 'skin4', 'skin3'], 'the latest eight');
  assert.match(content(card), / Skins\*\*\n1\. <t:\d+:d> to <t:\d+:d>[\s\S]*\n8\. [\s\S]* Capes\*\*\n1\. Migrator · <t:\d+:d>$/);
  assert.equal(card.components[0].components.find(part => part.type === 12).items[0].media.url, `attachment://${card.files[0].name}`);

  // A slim 64x64 skin with a red head, a see-through hat and a blue sleeve on the left arm
  const pixels = Buffer.alloc(64 * 64 * 4);
  const paint = (x, y, w, h, color) => { for (let py = y; py < y + h; py += 1) for (let px = x; px < x + w; px += 1) pixels.set(color, (py * 64 + px) * 4); };
  paint(8, 8, 8, 8, [255, 0, 0, 255]);
  paint(36, 52, 4, 12, [0, 255, 0, 255]);
  paint(52, 52, 3, 12, [0, 0, 255, 255]);
  const skin = await sharp(pixels, { raw: { width: 64, height: 64, channels: 4 } }).png().toBuffer();
  const asked = [];
  const fetchImpl = async address => { asked.push(address.href); return { ok: true, arrayBuffer: async () => skin }; };
  const load = item => loadTexture(item, { fetchImpl });
  const sheet = await renderSkinSheet({ skins: [{ hash: 'a', url: 'https://textures.minecraft.net/texture/a', model: 'slim' }, { hash: 'b', url: 'https://evil.example/b', model: 'classic' }], capes: [] }, { load });
  assert.deepEqual(asked, ['https://textures.minecraft.net/texture/a'], 'only the texture server is asked');
  const { data, info } = await sharp(sheet).raw().toBuffer({ resolveWithObject: true });
  const at = (x, y) => [...data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3)];
  // The figure starts 18 pixels into its cell; a pixel of the skin is 6 wide
  const figure = (x, y) => at(8 + 18 + x * 6 + 3, 8 + 14 + y * 6 + 3);
  assert.deepEqual(figure(5, 2), [255, 0, 0], 'the head');
  assert.deepEqual(figure(13, 10), [0, 0, 255], 'the sleeve lies over the arm');
  assert.deepEqual(figure(15, 10), [49, 51, 56], 'a slim arm is three pixels wide');
  await loadTexture({ hash: 'a', url: 'https://textures.minecraft.net/texture/a' }, { fetchImpl });
  assert.equal(asked.length, 1, 'a texture is loaded once');
}

async function testSuggestions(cards) {
  assert.deepEqual((await cards.suggest('oak')).map(choice => choice.name), ['OakRunner · online', 'DarkOak · 3 days ago'], 'names that start with it come first');
  assert.deepEqual(await cards.suggest('_'), [{ name: 'Mira_Stone_ · 5 days ago', value: 'Mira_Stone_' }], 'an underscore is not a wildcard');
  assert.equal((await cards.suggest('')).length, 3, 'names Discord could not send back are left out');
  assert.deepEqual(await cards.suggest('bad name'), []);
}

async function testInteractions(db) {
  const started = [];
  const deadline = Date.now() + 45_000;
  const cards = createCardCommands({ views: createPlayerCards({ pool: db, profileUrl, formatPlaytime }).views,
    startTemporary: async (interaction, ttl) => { started.push([interaction.calls.length, ttl]); },
    temporaryDeadline: id => id === 'open' ? deadline : null });
  const make = (kind, extra) => {
    const calls = [];
    const record = name => async payload => { calls.push([name, payload]); };
    return { calls, isAutocomplete: () => kind === 'auto', isChatInputCommand: () => kind === 'command', isButton: () => kind === 'button', guildId: '1',
      user: { id: 'anyone' }, commandName: 'player', customId: '', options: { getString: () => 'OakRunner', getFocused: () => 'dark' },
      deferReply: record('deferReply'), deferUpdate: record('deferUpdate'), editReply: record('editReply'), respond: record('respond'), ...extra };
  };
  const command = make('command');
  assert.equal(await cards.handle(command), true);
  assert.deepEqual(command.calls[0], ['deferReply', undefined], 'everyone in the channel sees the card');
  assert.match(content(command.calls[1][1]), /OakRunner[\s\S]*\n-# Closes <t:\d+:R>$/);
  assert.deepEqual(started, [[2, 120_000]], 'the card goes away after two minutes, counted once it is shown');

  const refresh = make('button', { customId: 'player_card:DarkOak', message: { id: 'open', flags: MessageFlags.IsComponentsV2 } });
  keepCard(refresh);
  assert.equal(await cards.handle(refresh), true);
  assert.equal(refresh.calls[0][0], 'deferUpdate');
  assert.match(content(refresh.calls[1][1]), /### DarkOak/);
  assert.deepEqual(refresh.calls[1][1].attachments, [], 'a redrawn card drops its old picture');
  assert.ok(content(refresh.calls[1][1]).endsWith(`-# Closes <t:${Math.floor(deadline / 1000)}:R>`), 'refreshing keeps the closing time');
  assert.equal(started.length, 1, 'and does not start the timer again');

  const tab = make('button', { customId: 'names_card:OakRunner', message: { id: 'open', flags: MessageFlags.IsComponentsV2 } });
  await cards.handle(tab);
  assert.equal(tab.calls[0][0], 'deferUpdate', 'a tab redraws the same card');
  assert.match(content(tab.calls[1][1]), /names seen on the server/);
  assert.equal(started.length, 1);

  await cards.handle(make('button', { customId: 'player_card:DarkOak', message: { id: 'from before a restart', flags: MessageFlags.IsComponentsV2 } }));
  assert.equal(started.length, 2, 'a card that lost its timer gets a new one');

  const auto = make('auto');
  assert.equal(await cards.handle(auto), true);
  assert.equal(auto.calls[0][1][0].value, 'DarkOak');
  assert.equal(await cards.handle(make('command', { commandName: 'panel' })), false, 'other commands go on');
  assert.equal(await cards.handle(make('auto', { commandName: 'other' })), false);

  const error = console.error;
  console.error = () => {};
  const broken = createCardCommands({ views: createPlayerCards({ pool: { query: async () => { throw new Error('db secret'); } }, profileUrl, formatPlaytime }).views });
  const failed = make('command');
  await broken.handle(failed);
  const failedAuto = make('auto');
  await broken.handle(failedAuto);
  console.error = error;
  assert.match(content(failed.calls.at(-1)[1]), /Could not load this/);
  assert.doesNotMatch(JSON.stringify(failed.calls), /db secret/);
  assert.deepEqual(failedAuto.calls, [['respond', []]]);
}

(async () => {
  testPureParts();
  const db = await createDatabase();
  const cards = createPlayerCards({ pool: db, profileUrl, formatPlaytime });
  await testCards(cards);
  await testSkins(db);
  await testSuggestions(cards);
  await testInteractions(db);
  await db.close();
  const source = fs.readFileSync(path.resolve(__dirname, '..', 'bot.js'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(source, /\.\.\.playerCardCommands\(\),\n\s+serverCardCommand\(\)/, 'the commands are registered');
  assert.match(source, /if \(await cardCommands\.handle\(interaction\)\) return;/);
  console.log('Player card tests passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
