'use strict';

const { blocksCard, text } = require('./cards');

const CARD_TTL_MS = 2 * 60_000;
const ERROR_COLOR = 0xe5534b;

/** The card with the time it goes away at; Discord counts it down by itself. */
function withClosing(message, closesAt) {
  const [card] = message.components;
  return {
    ...message,
    // A redrawn card must drop the picture it had before
    attachments: [],
    components: [{ ...card, components: [...card.components, text(`-# Closes <t:${Math.floor(closesAt / 1000)}:R>`)] }]
  };
}

/**
 * Slash commands that answer with a card for everyone in the channel. The card goes
 * away like the other answers in the status channel: startTemporary(interaction, ttlMs)
 * removes it later, temporaryDeadline(messageId) tells when.
 *
 * views  [{ command, build(value), suggest(typed) }]: value is the option "name", or what
 *        follows "<command>_card:" in the id of a button, which redraws the card.
 */
function createCardCommands({ views, startTemporary = async () => {}, temporaryDeadline = () => null }) {
  const prefixOf = view => `${view.command}_card:`;

  /** Takes the interactions of these commands; false when it is something else. */
  async function handle(interaction) {
    const named = views.find(view => view.command === interaction.commandName);
    if (interaction.isAutocomplete?.()) {
      if (!named?.suggest) return false;
      const choices = await named.suggest(interaction.options.getFocused()).catch(error => {
        console.error(`[Discord] /${named.command} could not suggest names:`, error.message);
        return [];
      });
      // Discord drops suggestions that come too late; the next key asks again
      await interaction.respond(choices).catch(() => {});
      return true;
    }
    const isButton = Boolean(interaction.isButton?.());
    const view = isButton ? views.find(item => interaction.customId.startsWith(prefixOf(item)))
      : interaction.isChatInputCommand?.() ? named : null;
    if (!view) return false;
    // Refreshing does not keep the card longer. A card from before a restart has
    // lost its timer and gets a new one.
    let closesAt = isButton ? temporaryDeadline(interaction.message?.id) : null;
    const show = async message => {
      const isNew = !closesAt;
      closesAt ??= Date.now() + CARD_TTL_MS;
      await interaction.editReply(withClosing(message, closesAt));
      if (isNew) await startTemporary(interaction, CARD_TTL_MS);
    };
    try {
      if (isButton) await interaction.deferUpdate();
      else await interaction.deferReply();
      await show(await view.build(isButton
        ? interaction.customId.slice(prefixOf(view).length)
        : interaction.options.getString('name')));
    } catch (error) {
      console.error(`[Discord] /${view.command} failed:`, error.message);
      await show(blocksCard({ blocks: ['Could not load this. Try again in a minute.'], color: ERROR_COLOR })).catch(() => {});
    }
    return true;
  }

  return { handle };
}

module.exports = { CARD_TTL_MS, createCardCommands, withClosing };
