'use strict';

const { MessageFlags } = require('discord.js');

// Discord component types
const ACTION_ROW = 1;
const SECTION = 9;
const TEXT = 10;
const THUMBNAIL = 11;
const GALLERY = 12;
const SEPARATOR = 14;
const CONTAINER = 17;
// Discord allows 4000 characters in the whole message; the rest is for the closing time
const MAX_TEXT_LENGTH = 3950;
// The bright colours of the old embeds, as the cards have them
const EMBED_COLORS = Object.freeze({ 65280: 0x57c84d, 16711680: 0xe5534b, 16776960: 0xf0b232, 3447003: 0x5cb3ff });

const text = content => ({ type: TEXT, content });
const separator = () => ({ type: SEPARATOR });
const plain = component => component?.toJSON?.() ?? component;

function clip(value, limit) {
  const whole = String(value ?? '').trim();
  if (whole.length <= limit) return whole;
  const room = whole.slice(0, limit - 2);
  const lineBreak = room.lastIndexOf('\n');
  return `${(lineBreak > room.length / 2 ? room.slice(0, lineBreak) : room).trimEnd()}\n…`;
}

/** Text with a picture or a button at its right side. */
const section = (content, accessory) => ({ type: SECTION, components: [text(content)], accessory: plain(accessory) });
const thumbnail = (url, description) => ({ type: THUMBNAIL, media: { url }, description });
/** Pictures across the whole card: [{ url, description }]. */
const gallery = items => ({ type: GALLERY, items: items.map(({ url, description }) => ({ media: { url }, description })) });

/** A message made of one card. It stays a card for good: Discord never turns one back into an embed. */
function cardMessage(components, color) {
  return {
    flags: MessageFlags.IsComponentsV2,
    // The message may have been an embed before; it must have none to become a card
    embeds: [],
    allowedMentions: { parse: [] },
    components: [{ type: CONTAINER, accent_color: color, components: components.map(plain) }]
  };
}

/** Blocks of text and the rows of buttons, parted by lines. */
function blocksCard({ blocks, rows = [], color }) {
  let room = MAX_TEXT_LENGTH;
  const texts = blocks.filter(Boolean).map(block => {
    const content = room > 2 ? clip(block, room) : '';
    room -= content.length;
    return content;
  }).filter(Boolean);
  return cardMessage([
    ...texts.flatMap((content, index) => index ? [separator(), text(content)] : [text(content)]),
    ...(rows.length ? [...(texts.length ? [separator()] : []), ...rows] : [])
  ], color);
}

/** Fields as blocks of text: inline ones that follow each other share a block. */
function fieldBlocks(fields = []) {
  const blocks = [];
  fields.forEach((field, index) => {
    const content = `**${field.name}**\n${field.value}`;
    if (field.inline && fields[index - 1]?.inline) blocks[blocks.length - 1] += `\n\n${content}`;
    else blocks.push(content);
  });
  return blocks;
}

/** What was written for an embed message, as a card. A card is returned as it is. */
function toCard(payload) {
  if (typeof payload === 'string') return blocksCard({ blocks: [payload] });
  if (isCard(payload)) return payload;
  const embed = plain(payload.embeds?.[0]) || {};
  const updated = embed.footer && embed.timestamp ? ` · <t:${Math.floor(new Date(embed.timestamp) / 1000)}:R>` : '';
  return blocksCard({
    blocks: [
      [payload.content, embed.title && `### ${embed.title}`, embed.description].filter(Boolean).join('\n'),
      ...fieldBlocks(embed.fields),
      embed.footer && `-# ${embed.footer.text}${updated}`
    ],
    rows: payload.components || [],
    color: EMBED_COLORS[embed.color] ?? embed.color
  });
}

function isCard(message) {
  const flags = message?.flags;
  return Boolean(Number(flags?.bitfield ?? flags ?? 0) & MessageFlags.IsComponentsV2);
}

/** Edits a message, keeping a card a card. */
function redraw(message, payload) {
  return message.edit(isCard(message) ? toCard(payload) : payload);
}

/**
 * Controls on a card redraw that card with payloads written for embeds. This makes the
 * interaction turn them into cards; a reply of its own is left as it is.
 */
function keepCard(interaction) {
  if (!isCard(interaction.message)) return;
  let ownReply = false;
  for (const name of ['reply', 'deferReply']) {
    const original = interaction[name]?.bind(interaction);
    if (original) interaction[name] = (...args) => { ownReply = true; return original(...args); };
  }
  for (const name of ['update', 'editReply']) {
    const original = interaction[name]?.bind(interaction);
    if (original) interaction[name] = payload => original(name === 'editReply' && ownReply ? payload : toCard(payload));
  }
}

/** Finds a button or a menu at any depth: a card holds its rows inside a container. */
function hasComponent(message, ...customIds) {
  const holds = parts => (parts || []).some(part =>
    customIds.includes(part.customId ?? part.custom_id ?? part.data?.custom_id) || holds(part.components) || holds(part.accessory && [part.accessory]));
  return holds(message?.components);
}

module.exports = {
  ACTION_ROW, blocksCard, cardMessage, gallery, hasComponent, isCard, keepCard, redraw, section, separator, text, thumbnail, toCard
};
