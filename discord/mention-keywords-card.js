'use strict';

const { ButtonBuilder, ButtonStyle, StringSelectMenuBuilder } = require('discord.js');
const { ACTION_ROW, cardMessage, separator, text } = require('./cards');

const COLORS = Object.freeze({ calm: 0x5cb3ff, changed: 0x57c84d, failed: 0xe5534b });
// Discord allows no more in one menu
const MAX_OPTIONS = 25;
const MAX_KEYWORD_LENGTH = 50;
const MAX_LISTED_LENGTH = 3000;

/** A word on a grey plate; a backtick inside would end the plate early. */
const plate = word => `\`${String(word).replace(/`/g, 'ˋ')}\``;

/** The words side by side, as many as a card holds. */
function keywordPlates(keywords) {
  const plates = [];
  let length = 0;
  for (const keyword of keywords) {
    const next = plate(keyword);
    if (length + next.length > MAX_LISTED_LENGTH) return `${plates.join('  ')}\n-# and ${keywords.length - plates.length} more`;
    plates.push(next);
    length += next.length + 2;
  }
  return plates.join('  ');
}

/** notice: what has just changed; error: what went wrong. keywords is null when they could not be loaded. */
function buildMentionKeywordsCard({ keywords, icon, notice = '', error = '' }) {
  const row = component => ({ type: ACTION_ROW, components: [component.toJSON()] });
  const parts = [text(`### ${icon} Mention Keywords\nYou get a ping when someone writes one of these words in the game chat`)];
  if (notice || error) parts.push(text(error ? `❌ ${error}` : `✅ ${notice}`));
  if (keywords) {
    parts.push(separator(), text(keywords.length
      ? `**${keywords.length}** ${keywords.length === 1 ? 'keyword' : 'keywords'}\n${keywordPlates(keywords)}`
      : 'No keywords yet. Add your nickname to start with.'), separator());
    const removable = keywords.filter(keyword => keyword.length <= 100).slice(0, MAX_OPTIONS);
    if (removable.length) {
      parts.push(row(new StringSelectMenuBuilder()
        .setCustomId('remove_mention_keyword_select')
        .setPlaceholder('Remove keywords…')
        .setMinValues(1)
        .setMaxValues(removable.length)
        .addOptions(removable.map(keyword => ({ label: keyword, value: keyword })))));
    }
    parts.push(row(new ButtonBuilder().setCustomId('add_mention_keyword').setLabel('Add keyword').setStyle(ButtonStyle.Success)));
  }
  return cardMessage(parts, error ? COLORS.failed : notice ? COLORS.changed : COLORS.calm);
}

module.exports = { MAX_KEYWORD_LENGTH, buildMentionKeywordsCard, plate };
