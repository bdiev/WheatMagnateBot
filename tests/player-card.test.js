'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ButtonStyle, Client, MessageFlags, MessagePayload } = require('discord.js');
const { PGlite } = require('@electric-sql/pglite');
const { agoText, createPlayerCards, lastVisit, playerCardCommand, similarNames } = require('../discord/player-card');
const { keepCard } = require('../discord/cards');
const { createPlaytimeFeature } = require('../features/playtime');

const { formatPlaytime } = createPlaytimeFeature({ pool: null });
const uuid = '11111111-1111-4111-8111-111111111111';
const hour = 3_600_000;
const ago = ms => new Date(Date.now() - ms);

const content = message => message.components[0].components.flatMap(part => part.components?.map(item => item.content) || [part.content]).filter(Boolean).join('\n');
const buttons = message => message.components[0].components.at(-1).components || [];

function testPureParts() {
  const now = Date.now();
  assert.equal(agoText(now - 60_000, now), '1 minute ago');
  assert.equal(agoText(now - 5 * hour, now), '5 hours ago');
  assert.equal(agoText(now - 72 * hour, now), '3 days ago');
  assert.equal(agoText(now - 65 * 24 * hour, now), '2 months ago');
  assert.deepEqual(similarNames('OakRuner', ['Stranger', 'OakRunners', 'OakRunner']), ['OakRunner', 'OakRunners']);

  const joined = ms => ({ event_type: 'player_joined', occurred_at: ago(ms) });
  const left = ms => ({ event_type: 'player_left', occurred_at: ago(ms) });
  const events = [joined(1 * hour), left(5 * hour), joined(7 * hour)];
  assert.equal(lastVisit(events, { isOnline: true, onlineSince: ago(1 * hour) }).seconds, 7200, 'the visit before the running one');
  assert.equal(lastVisit(events, { isOnline: true, onlineSince: null }), null, 'an unknown start leaves the previous visit unknown');
  assert.equal(lastVisit([left(1 * hour), left(3 * hour)], { isOnline: false }).seconds, null, 'no length without a join');
  assert.equal(lastVisit([], { isOnline: false }), null);

  const command = playerCardCommand().toJSON();
  assert.equal(command.name, 'player');
  assert.equal(command.default_member_permissions, undefined, 'the command is open to everyone');
  assert.equal(command.options[0].autocomplete, true);
}

async function createDatabase() {
  const db = new PGlite();
  await db.exec(`
    CREATE TABLE player_activity (id SERIAL PRIMARY KEY, username VARCHAR(255) UNIQUE, player_uuid UUID, last_seen TIMESTAMP, last_online TIMESTAMP,
      online_since TIMESTAMPTZ, registration_at TIMESTAMPTZ, is_online BOOLEAN DEFAULT FALSE, last_ping_ms INTEGER, admin_notes TEXT,
      observed_message_count BIGINT, observed_message_count_at TIMESTAMPTZ);
    CREATE TABLE player_name_history (player_uuid UUID, username VARCHAR(32));
    CREATE TABLE whitelist (username VARCHAR(255), player_uuid UUID);
    CREATE TABLE player_playtime (username VARCHAR(255), player_uuid UUID, total_seconds BIGINT, tracking_since TIMESTAMPTZ);
    CREATE TABLE player_playtime_daily (identity_key TEXT, day DATE, seconds BIGINT);
    CREATE TABLE game_chat_messages (username VARCHAR(255), player_uuid UUID, message_count INTEGER, created_at TIMESTAMPTZ);
    CREATE TABLE player_session_events (id BIGSERIAL, username VARCHAR(255), event_type VARCHAR(32), occurred_at TIMESTAMPTZ);
    INSERT INTO player_activity (username, player_uuid, last_seen, online_since, registration_at, is_online, last_ping_ms, admin_notes, observed_message_count, observed_message_count_at)
      VALUES ('OakRunner', '${uuid}', NOW(), NOW() - INTERVAL '2 hours', '2021-03-12', TRUE, 64, 'secret note', 1000, NOW() - INTERVAL '1 day');
    INSERT INTO player_activity (username, last_seen, registration_at) VALUES
      ('Mira_Stone_', NOW() - INTERVAL '5 days', '2023-08-03'), ('DarkOak', NOW() - INTERVAL '3 days', NULL), ('bad name!', NOW(), NULL);
    INSERT INTO player_name_history VALUES ('${uuid}', 'OakRunner'), ('${uuid}', 'OldOak');
    INSERT INTO whitelist VALUES ('OakRunner', '${uuid}');
    INSERT INTO player_playtime VALUES ('OakRunner', '${uuid}', 356400, NULL), ('Mira_Stone_', NULL, 7200, NULL);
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
  const online = await cards.buildMessage('oakrunner');
  const onlineText = content(online);
  assert.match(onlineText, /^### OakRunner\n🟢 Online for \*\*2h 0m\*\*\n-# Whitelist · first joined <t:\d+:D>/);
  assert.match(onlineText, /Total \*\*4d 3h 0m\*\*\nLast 7 days \*\*3h 0m\*\*, today \*\*1h 0m\*\*/, 'seven days end with today');
  assert.match(onlineText, /Previous visit ended <t:\d+:f>, lasted \*\*3h 0m\*\*/, 'a visit under the old name counts');
  assert.match(onlineText, /1,005 messages · ping 64 ms/, 'messages older than the server total are not added to it');
  assert.doesNotMatch(JSON.stringify(online), /secret note/, 'admin notes stay out of the card');
  assert.deepEqual(buttons(online).map(button => button.label), ['Open profile', 'Refresh']);
  assert.equal(buttons(online)[0].style, ButtonStyle.Link);

  assert.match(content(await cards.buildMessage('OldOak')), /### OakRunner[\s\S]*searched as OldOak/, 'an old name finds the player');

  const offline = await cards.buildMessage('Mira_Stone_');
  assert.match(content(offline), /^### Mira\\_Stone\\_\n🔴 Offline, last seen <t:\d+:R>\n-# First joined/, 'underscores do not turn into markdown');
  assert.match(content(offline), /Last visit ended <t:\d+:f>, lasted \*\*2h 0m\*\*/);
  assert.match(content(offline), /-# 3 messages$/, 'no ping for a player out of the game');
  assert.notEqual(offline.components[0].accent_color, online.components[0].accent_color);

  const unknown = await cards.buildMessage('OakRuner');
  assert.match(content(unknown), /No player called OakRuner/);
  assert.deepEqual(buttons(unknown).map(button => button.custom_id), ['player_card:OakRunner']);
  assert.match(content(await cards.buildMessage('Nobody_Like')), /never seen this name on the server\.$/);
  assert.match(content(await cards.buildMessage("x'; DROP--")), /No player called/);

  const { body } = MessagePayload.create({ client: new Client({ intents: [] }) }, online).resolveBody();
  assert.equal(body.flags, MessageFlags.IsComponentsV2);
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
  const cards = createPlayerCards({ pool: db, profileUrl: name => `https://example.org/player/${name}`, formatPlaytime,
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
  assert.ok(content(refresh.calls[1][1]).endsWith(`-# Closes <t:${Math.floor(deadline / 1000)}:R>`), 'refreshing keeps the closing time');
  assert.equal(started.length, 1, 'and does not start the timer again');

  await cards.handle(make('button', { customId: 'player_card:DarkOak', message: { id: 'from before a restart', flags: MessageFlags.IsComponentsV2 } }));
  assert.equal(started.length, 2, 'a card that lost its timer gets a new one');

  const auto = make('auto');
  assert.equal(await cards.handle(auto), true);
  assert.equal(auto.calls[0][1][0].value, 'DarkOak');
  assert.equal(await cards.handle(make('command', { commandName: 'panel' })), false, 'other commands go on');
  assert.equal(await cards.handle(make('auto', { commandName: 'other' })), false);

  const error = console.error;
  console.error = () => {};
  const broken = createPlayerCards({ pool: { query: async () => { throw new Error('db secret'); } }, profileUrl: () => 'https://example.org', formatPlaytime });
  const failed = make('command');
  await broken.handle(failed);
  const failedAuto = make('auto');
  await broken.handle(failedAuto);
  console.error = error;
  assert.match(content(failed.calls.at(-1)[1]), /Could not load this player/);
  assert.doesNotMatch(JSON.stringify(failed.calls), /db secret/);
  assert.deepEqual(failedAuto.calls, [['respond', []]]);
}

(async () => {
  testPureParts();
  const db = await createDatabase();
  const cards = createPlayerCards({ pool: db, profileUrl: name => `https://example.org/player/${name}`, formatPlaytime });
  await testCards(cards);
  await testSuggestions(cards);
  await testInteractions(db);
  await db.close();
  const source = fs.readFileSync(path.resolve(__dirname, '..', 'bot.js'), 'utf8');
  assert.match(source, /playerCardCommand\(\)/, 'the command is registered');
  assert.match(source, /if \(await playerCards\.handle\(interaction\)\) return;/);
  console.log('Player card tests passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
