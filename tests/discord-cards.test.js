'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ActionRowBuilder, ButtonBuilder, Client, ComponentType, MessagePayload, StringSelectMenuBuilder } = require('discord.js');
const { blocksCard, hasComponent, isCard, keepCard, redraw, toCard } = require('../discord/cards');
const { buildAdminPanelMessage } = require('../discord/admin-panel-card');

const client = new Client({ intents: [] });
const sent = payload => MessagePayload.create({ client }, payload).resolveBody().body;
const row = id => new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(id).setLabel(id).setStyle(2));
const inside = message => message.components[0].components;

// A view written for an embed becomes a card
const view = {
  content: 'Note',
  embeds: [{ title: 'Follow', description: 'Nobody', color: 255, fields: [{ name: 'A', value: '1' }, { name: 'B', value: '2' }], footer: { text: 'Auto' }, timestamp: new Date(1_700_000_000_000) }],
  components: [row('admin_panel_back')]
};
const card = toCard(view);
assert.deepEqual(inside(card).filter(part => part.type === ComponentType.TextDisplay).map(part => part.content),
  ['Note\n### Follow\nNobody', '**A**\n1', '**B**\n2', '-# Auto · <t:1700000000:R>']);
const body = sent(card);
assert.equal(body.flags, 32768);
assert.deepEqual([body.content, body.embeds], [undefined, []], 'a card may hold neither content nor embeds');
assert.equal(body.components[0].accent_color, 255);
assert.equal(toCard(card), card, 'a card stays as it is');
const paired = inside(toCard({ embeds: [{ color: 65280, fields: [{ name: 'A', value: '1', inline: true }, { name: 'B', value: '2', inline: true }, { name: 'C', value: '3' }] }] }));
assert.deepEqual(paired.map(part => part.content).filter(Boolean), ['**A**\n1\n\n**B**\n2', '**C**\n3'], 'inline fields share a block');
assert.equal(toCard({ embeds: [{ description: 'x', color: 65280 }] }).components[0].accent_color, 0x57c84d, 'embed colours become those of the cards');
assert.deepEqual(inside(toCard('Hello')).map(part => part.content), ['Hello']);

// Discord refuses more than 4000 characters of text in a message
const long = toCard({ embeds: [{ description: 'x'.repeat(3000), fields: Array.from({ length: 5 }, (_, i) => ({ name: `F${i}`, value: 'line\n'.repeat(190) })) }] });
const length = inside(long).reduce((sum, part) => sum + (part.content?.length || 0), 0);
assert.ok(length <= 3950 && length > 3500, 'the closing time still fits under the 4000 Discord allows');
assert.equal(inside(blocksCard({ blocks: ['x'.repeat(4000), 'lost'] })).length, 1);

// Buttons are found inside the card too
assert.equal(hasComponent(card, 'admin_panel_back'), true);
assert.equal(hasComponent({ components: [row('a').toJSON()] }, 'b', 'a'), true);
assert.equal(hasComponent(card, 'other'), false);

(async () => {
  const cardMessage = { flags: { bitfield: 32768 }, edit: async payload => payload };
  assert.equal(isCard(cardMessage), true);
  assert.equal(isCard(await redraw(cardMessage, view)), true);
  assert.equal(await redraw({ flags: { bitfield: 0 }, edit: async payload => payload }, view), view, 'other messages keep their embeds');

  const interaction = message => ({ message, update: async p => p, editReply: async p => p, reply: async p => p, deferReply: async p => p });
  const onCard = interaction(cardMessage);
  keepCard(onCard);
  assert.equal(isCard(await onCard.update(view)), true);
  assert.equal(isCard(await onCard.editReply(view)), true, 'after deferUpdate the reply is the card itself');
  await onCard.deferReply();
  assert.equal(await onCard.editReply(view), view, 'a reply of its own is not the card');
  const onEmbed = interaction({ flags: { bitfield: 0 } });
  keepCard(onEmbed);
  assert.equal(await onEmbed.update(view), view);
  const command = interaction(undefined);
  keepCard(command);
  assert.equal(await command.editReply(view), view);

  // Admin panel
  const bot = { name: 'WheatMagnate', headUrl: 'https://example.org/h.png', inGame: true, uptime: '4h 48m', health: 20, food: 20, nearby: [], notice: 'Paused' };
  const features = ['obsidian_farm_button', 'follow_button', 'admin_child_status', 'chat_setting_button']
    .map(buttonId => ({ name: buttonId, state: 'On', buttonId, buttonLabel: 'Open' }));
  const accountRow = new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('admin_account_select').addOptions({ label: 'A', value: 'a' }));
  const panel = buildAdminPanelMessage({ bot, features, paused: false, accountRow });
  const [header] = inside(panel);
  assert.equal(header.components[0].content, '### WheatMagnate\n🟢 In game for 4h 48m\n-# Nobody nearby');
  for (const id of [...features.map(item => item.buttonId), 'drop_button', 'pause_resume_button', 'admin_account_select']) assert.equal(hasComponent(panel, id), true, id);
  assert.equal(sent(panel).components[0].components[2].accessory.custom_id, 'obsidian_farm_button');

  const uneasy = buildAdminPanelMessage({ bot: { ...bot, health: 8, nearby: ['Foe, 41 blocks'] }, features, paused: false });
  assert.match(inside(uneasy)[0].components[0].content, /⚠️ <:Heart_Full:\d+> Health \*\*8\/20\*\* · <:Food_Full:\d+> food \*\*20\/20\*\*\n⚠️ Nearby: Foe, 41 blocks$/);
  const paused = buildAdminPanelMessage({ bot: { ...bot, inGame: false }, features, paused: true, notice: 'Selected' });
  assert.match(JSON.stringify(paused), /⏸️ Paused.*Selected.*Resume bot/);

  const source = fs.readFileSync(path.resolve(__dirname, '..', 'bot.js'), 'utf8');
  assert.doesNotMatch(source, /adminPanelMessage\.edit\(\{|interaction\.message\.edit\(\{\s*embeds: \[await build(Detailed)?Obsidian/,
    'a card can never be edited back into an embed');
  assert.match(source, /on\('interactionCreate', async \(interaction\) => \{[\s\S]{0,120}keepCard\(interaction\)/);
  assert.match(source, /editReply\(withClosing\(toCard\(payload\), deadline \?\? /, 'lists are cards that show when they close');
  assert.doesNotMatch(source, /editReply\(await build(OnlinePlayers|SeenActivity|WhitelistPlaytime)Message/, 'and are never sent as embeds');
  console.log('Discord cards tests passed.');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
