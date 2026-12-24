'use strict';

const { MessageFlags } = require('discord.js');

function neutralizeDiscordInviteLinks(message) {
  return String(message || '')
    .replace(/\b(discord\.gg|discord(?:app)?\.com\/invite)\//gi, match =>
      match.replace(/\./g, '[.]')
    );
}

function restoreDiscordInviteLinks(message) {
  return String(message || '').replace(
    /\bdiscord(?:\[\.\]|\/\[\.[\/]?\])gg\//gi,
    'discord.gg/'
  );
}

function flattenMarkdownLinks(message) {
  // Minecraft chat components may already display an invite as discord[.]gg.
  // Accept a short nested bracket group in the label so it does not leave a
  // broken "[label](url)" construct in the Discord embed.
  const markdownLink = /\[((?:\\.|[^\[\]\r\n]|\[[^\]\r\n]{0,32}\]){1,300})\]\((https?:\/\/[^\s)<>]{1,500})\)/gi;
  return String(message || '').replace(markdownLink, (match, label, url) => {
    const cleanLabel = String(label || '').trim();
    const cleanUrl = String(url || '').trim();
    if (!cleanLabel || !cleanUrl) return match;
    if (cleanLabel === cleanUrl || /^https?:\/\/\S+$/i.test(cleanLabel)) return cleanUrl;
    return `${cleanLabel} (${cleanUrl})`;
  });
}

function makeLinksSafe(message, allowDiscordInvites) {
  const flattened = flattenMarkdownLinks(message);
  return allowDiscordInvites
    ? restoreDiscordInviteLinks(flattened)
    : neutralizeDiscordInviteLinks(flattened);
}

function escapeMarkdown(value) {
  return value
    .replace(/([*_`~|>\\])/g, '\\$1')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
}

const wholeWord = words => `\\b(?:${words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`;

// Splits a line into parts and tells which of them are keywords. Links are
// kept whole: formatting inside one would break it.
function splitByKeywords(text, keywords) {
  if (!keywords.length) return [{ text, isKeyword: false }];
  const longestFirst = [...keywords].sort((left, right) => right.length - left.length);
  const pattern = new RegExp(`https?://\\S+|(${wholeWord(longestFirst)})`, 'gi');
  const parts = [];
  let end = 0;
  for (const match of text.matchAll(pattern)) {
    if (!match[1]) continue;
    parts.push({ text: text.slice(end, match.index), isKeyword: false }, { text: match[1], isKeyword: true });
    end = match.index + match[1].length;
  }
  parts.push({ text: text.slice(end), isKeyword: false });
  return parts.filter(part => part.text);
}

function formatDiscordBridgeMessage(message, { allowDiscordInvites = false, keywords = [] } = {}) {
  return splitByKeywords(makeLinksSafe(message, allowDiscordInvites), keywords)
    .map(part => part.isKeyword ? `**${escapeMarkdown(part.text)}**` : escapeMarkdown(part.text))
    .join('');
}

// Who asked to be mentioned for this line, and the words that caused it.
function matchMentionKeywords(message, mentionKeywords) {
  const lowerMessage = String(message || '').toLowerCase();
  const userIds = new Set();
  const keywords = new Set();
  for (const { discord_id: userId, keyword } of mentionKeywords) {
    const normalized = String(keyword || '').toLowerCase().trim();
    if (!normalized || !new RegExp(wholeWord([normalized])).test(lowerMessage)) continue;
    userIds.add(userId);
    keywords.add(normalized);
  }
  return { userIds: [...userIds], keywords: [...keywords] };
}

// The parser drops the leading `>` of a green line, so its source tells too.
const GREEN_CHAT_SOURCE = 'mineflayer-message-greenchat';
const ANSI_GREEN = '\u001b[0;32m';
const ANSI_BOLD_GREEN = '\u001b[1;32m';
const ANSI_RESET = '\u001b[0m';

// The body of a player's line. Green text is drawn green in a code block,
// unless it has a link: links in a code block cannot be clicked.
function formatPlayerChatBody(message, { allowDiscordInvites = false, keywords = [], source } = {}) {
  const line = String(message || '');
  const isGreen = source === GREEN_CHAT_SOURCE || line.startsWith('>');
  if (!isGreen || /https?:\/\//i.test(line)) {
    return formatDiscordBridgeMessage(line, { allowDiscordInvites, keywords });
  }
  const body = splitByKeywords(makeLinksSafe(line.replace(/^>\s*/, ''), allowDiscordInvites), keywords)
    .map(part => part.isKeyword ? `${ANSI_BOLD_GREEN}${part.text}${ANSI_GREEN}` : part.text)
    .join('')
    .replace(/`/g, 'ˋ');
  return `\`\`\`ansi\n${ANSI_GREEN}> ${body}${ANSI_RESET}\n\`\`\``;
}

// Status marks after a player's name.
function formatChatPlayerName(username, { isBot = false, isWhitelisted = false, isNewPlayer = false } = {}) {
  return [username, isBot && '🤖', isWhitelisted && '⭐', isNewPlayer && '🌱'].filter(Boolean).join(' ');
}

// A plain small line instead of an embed. It never pings and shows no link preview.
function smallChatLine(content) {
  return {
    content,
    flags: MessageFlags.SuppressEmbeds,
    allowedMentions: { parse: [] }
  };
}

const IMPORTANT_SERVER_MESSAGE = /\b(?:restart(?:s|ing)?|reboot(?:s|ing)?|shut(?:s|ting)? ?down|maintenance)\b/i;
const MAX_SERVER_LINE_LENGTH = 1800;

// Server announcements are small grey text; a restart notice keeps full size.
function buildServerChatMessage(message) {
  const lines = formatDiscordBridgeMessage(message)
    .slice(0, MAX_SERVER_LINE_LENGTH)
    .replace(/\\+$/, '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  if (IMPORTANT_SERVER_MESSAGE.test(message)) return smallChatLine(`📢 **${lines.join(' ')}**`);
  return smallChatLine(lines.map((line, index) => `-# ${index ? '' : '📢 '}${line}`).join('\n'));
}

// Embed edge colours by player status, so a bot or a newcomer stands out in
// the chat channel at a glance.
const CHAT_PLAYER_COLOR = 0x3498DB;
const CHAT_WHITELISTED_COLOR = 0x2ECC71;
const CHAT_NEW_PLAYER_COLOR = 0xF1C40F;
const CHAT_BOT_COLOR = 0x9B59B6;

function getChatPlayerColor({ isBot = false, isWhitelisted = false, isNewPlayer = false } = {}) {
  if (isBot) return CHAT_BOT_COLOR;
  if (isWhitelisted) return CHAT_WHITELISTED_COLOR;
  if (isNewPlayer) return CHAT_NEW_PLAYER_COLOR;
  return CHAT_PLAYER_COLOR;
}

// Discord blurple marks lines that came from Discord rather than from a player.
const CHAT_FROM_DISCORD_COLOR = 0x5865F2;

// Status channel note about a line sent with the Say button, laid out like
// the relayed player messages: sender in the author line, the plain text as
// the body. Commands keep a code span since they run as the bot itself.
function buildDiscordToGameEmbed({ senderName, senderIconUrl, text, isCommand = false, botName, botIconUrl }) {
  const body = String(text || '');
  const footerText = isCommand
    ? `Command run as ${botName || 'the bot'}`
    : `Sent to game chat${botName ? ` via ${botName}` : ''}`;
  return {
    author: {
      name: `${senderName} • Discord`,
      ...(senderIconUrl ? { icon_url: senderIconUrl } : {})
    },
    description: isCommand
      ? `\`${body.replace(/`/g, 'ˋ')}\``
      : formatDiscordBridgeMessage(body),
    color: CHAT_FROM_DISCORD_COLOR,
    footer: {
      text: footerText,
      ...(botIconUrl ? { icon_url: botIconUrl } : {})
    },
    timestamp: new Date()
  };
}

module.exports = {
  buildServerChatMessage,
  escapeMarkdown,
  formatChatPlayerName,
  formatPlayerChatBody,
  GREEN_CHAT_SOURCE,
  matchMentionKeywords,
  smallChatLine,
  CHAT_BOT_COLOR,
  CHAT_FROM_DISCORD_COLOR,
  buildDiscordToGameEmbed,
  CHAT_NEW_PLAYER_COLOR,
  CHAT_PLAYER_COLOR,
  CHAT_WHITELISTED_COLOR,
  getChatPlayerColor,
  flattenMarkdownLinks,
  formatDiscordBridgeMessage,
  neutralizeDiscordInviteLinks,
  restoreDiscordInviteLinks
};
