'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Client, ComponentType, MessagePayload } = require('discord.js');
const { withClosing } = require('../discord/card-commands');
const { buildMentionKeywordsCard } = require('../discord/mention-keywords-card');

const build = extra => buildMentionKeywordsCard({ icon: ':bell:', keywords: ['00y_', '2kk4', 'bdiev'], ...extra });
const parts = message => message.components[0].components;
const content = message => parts(message).map(part => part.content).filter(Boolean).join('\n');
const controls = message => parts(message).flatMap(part => part.components || []);

const card = build();
assert.match(content(card), /^### :bell: Mention Keywords\nYou get a ping/);
assert.match(content(card), /\*\*3\*\* keywords\n`00y_` {2}`2kk4` {2}`bdiev`$/, 'the words stand side by side');
const [menu, add] = controls(card);
assert.equal(menu.max_values, 3, 'several can be removed at once');
assert.equal(add.custom_id, 'add_mention_keyword');

const empty = build({ keywords: [] });
assert.match(content(empty), /No keywords yet/);
assert.deepEqual(controls(empty).map(item => item.type), [ComponentType.Button], 'nothing to remove');

const colors = [card, build({ notice: 'Added `x`' }), build({ error: 'Could not add' })].map(message => message.components[0].accent_color);
assert.equal(new Set(colors).size, 3, 'a change and a failure stand out');
assert.match(content(build({ notice: 'Added `x`' })), /✅ Added `x`/);
assert.deepEqual(controls(build({ keywords: null, error: 'Could not load' })), []);

const many = Array.from({ length: 400 }, (_, index) => `a-rather-long-keyword-${index}`);
const full = withClosing(build({ keywords: [...many, 'with`tick', 'x'.repeat(150)] }), Date.now());
assert.ok(content(full).length < 4000, 'a long list still fits');
assert.match(content(full), /and \d+ more/);
assert.equal(controls(full)[0].options.length, 25);
assert.doesNotMatch(content(build({ keywords: ['a`b'] })), /`a`b`/);

const { body } = MessagePayload.create({ client: new Client({ intents: [] }) }, withClosing(card, 1_700_000_000_000)).resolveBody();
assert.equal(body.flags, 32768);
assert.match(body.components[0].components.at(-1).content, /Closes <t:1700000000:R>/);

const source = fs.readFileSync(path.resolve(__dirname, '..', 'bot.js'), 'utf8').replace(/\r\n/g, '\n');
for (const id of ['add_keyword_modal', 'remove_mention_keyword_select']) {
  assert.match(source, new RegExp(`customId === '${id}'\\) \\{\\n      await interaction\\.deferUpdate\\(\\);[\\s\\S]{0,700}showMentionKeywords\\(interaction`),
    `${id} changes the same message`);
}
console.log('Mention keywords card tests passed.');
