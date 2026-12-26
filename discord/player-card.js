'use strict';

const { ButtonBuilder, ButtonStyle, InteractionContextType, SlashCommandBuilder, escapeMarkdown } = require('discord.js');
const { ACTION_ROW, blocksCard, cardMessage, section, separator, text, thumbnail } = require('./cards');
const { whitelistMatchSql } = require('../database/whitelist-identity');

const COMMAND = 'player';
const BUTTON_PREFIX = 'player_card:';
const COLORS = Object.freeze({ online: 0x57c84d, offline: 0xe5534b, unknown: 0xf0b232 });
const PLAYER_NAME = /^[A-Za-z0-9_]{1,16}$/;
const MAX_CHOICES = 25;
const MAX_SIMILAR = 3;
const CARD_TTL_MS = 2 * 60_000;

const playerCardCommand = () => new SlashCommandBuilder()
  .setName(COMMAND)
  .setDescription('Show a player: playtime, last visit and whether they are online')
  .setContexts(InteractionContextType.Guild, InteractionContextType.BotDM)
  .addStringOption(option => option
    .setName('name')
    .setDescription('Minecraft username')
    .setRequired(true)
    .setMinLength(1)
    .setMaxLength(16)
    .setAutocomplete(true));

// Discord shows these in the time zone of whoever looks at the card
const stamp = (value, style) => `<t:${Math.floor(new Date(value).getTime() / 1000)}:${style}>`;

/** Plain words for the name suggestions, where Discord draws no timestamps. */
function agoText(value, now = Date.now()) {
  const minutes = Math.max(0, Math.floor((now - new Date(value).getTime()) / 60_000));
  const [count, unit] = minutes < 60 ? [minutes, 'minute']
    : minutes < 48 * 60 ? [Math.floor(minutes / 60), 'hour']
      : minutes < 60 * 24 * 60 ? [Math.floor(minutes / 1440), 'day']
        : [Math.floor(minutes / 43_200), 'month'];
  return `${count} ${unit}${count === 1 ? '' : 's'} ago`;
}

function editDistance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}

/** Names a typo or two away from what was typed, the closest first. */
function similarNames(typed, names) {
  const wanted = typed.toLowerCase();
  const allowed = wanted.length <= 4 ? 1 : 2;
  return names
    .map(name => ({ name, distance: editDistance(wanted, name.toLowerCase()) }))
    .filter(item => item.distance <= allowed)
    .sort((a, b) => a.distance - b.distance)
    .slice(0, MAX_SIMILAR)
    .map(item => item.name);
}

/**
 * The visit before this one, or the last one of a player who is out of the game.
 * events: newest first. While the start of the running visit is not known, neither
 * is where the previous one ended.
 */
function lastVisit(events, { isOnline, onlineSince }) {
  if (isOnline && !onlineSince) return null;
  const limit = isOnline ? new Date(onlineSince).getTime() : Infinity;
  const at = event => new Date(event.occurred_at).getTime();
  const end = events.findIndex(event => event.event_type === 'player_left' && at(event) <= limit);
  if (end < 0) return null;
  const start = events[end + 1];
  return { endedAt: events[end].occurred_at, seconds: start?.event_type === 'player_joined' ? Math.floor((at(events[end]) - at(start)) / 1000) : null };
}

/** player: what loadPlayer returns. */
function buildPlayerCard(player, { profileUrl, formatPlaytime }) {
  const status = player.isOnline
    ? `🟢 Online${player.onlineSince ? ` for **${formatPlaytime((Date.now() - new Date(player.onlineSince).getTime()) / 1000)}**` : ''}`
    : `🔴 Offline${player.lastSeen ? `, last seen ${stamp(player.lastSeen, 'R')}` : ''}`;
  const about = [
    player.isWhitelisted && 'Whitelist',
    player.registrationAt && `first joined ${stamp(player.registrationAt, 'D')}`,
    player.searchedAs && `searched as ${escapeMarkdown(player.searchedAs)}`
  ].filter(Boolean).join(' · ');
  const visit = player.visit && `${player.isOnline ? 'Previous' : 'Last'} visit ended ${stamp(player.visit.endedAt, 'f')}` +
    (player.visit.seconds == null ? '' : `, lasted **${formatPlaytime(player.visit.seconds)}**`);
  const extra = [
    `${Number(player.messages).toLocaleString('en-US')} messages`,
    player.isOnline && player.ping != null && `ping ${player.ping} ms`
  ].filter(Boolean).join(' · ');
  return cardMessage([
    section([
      `### ${escapeMarkdown(player.username)}`,
      status,
      about && `-# ${about[0].toUpperCase()}${about.slice(1)}`
    ].filter(Boolean).join('\n'), thumbnail(`https://minotar.net/helm/${encodeURIComponent(player.uuid || player.username)}/128.png`, player.username)),
    separator(),
    text(`**Playtime**\nTotal **${formatPlaytime(player.totalSeconds)}**\n` +
      `Last 7 days **${formatPlaytime(player.weekSeconds)}**, today **${formatPlaytime(player.todaySeconds)}**\n-# Days are counted in UTC`),
    separator(),
    text([visit, `-# ${extra}`].filter(Boolean).join('\n')),
    separator(),
    {
      type: ACTION_ROW,
      components: [
        new ButtonBuilder().setLabel('Open profile').setStyle(ButtonStyle.Link).setURL(profileUrl(player.username)).toJSON(),
        new ButtonBuilder().setCustomId(`${BUTTON_PREFIX}${player.username}`).setLabel('Refresh').setStyle(ButtonStyle.Secondary).toJSON()
      ]
    }
  ], player.isOnline ? COLORS.online : COLORS.offline);
}

function buildUnknownPlayerCard(typed, similar) {
  return blocksCard({
    blocks: [`### No player called ${escapeMarkdown(typed)}\nI have never seen this name on the server.${similar.length ? ' Did you mean one of these?' : ''}`],
    rows: similar.length ? [{
      type: ACTION_ROW,
      components: similar.map(name => new ButtonBuilder().setCustomId(`${BUTTON_PREFIX}${name}`).setLabel(name).setStyle(ButtonStyle.Secondary).toJSON())
    }] : [],
    color: COLORS.unknown
  });
}

/** The card with the time it goes away at; Discord counts it down by itself. */
function withClosing(message, closesAt) {
  const [card] = message.components;
  return { ...message, components: [{ ...card, components: [...card.components, text(`-# Closes ${stamp(closesAt, 'R')}`)] }] };
}

/**
 * /player: open to everyone, so it shows only what the public profile on the site does.
 * The answer goes away like the others in the status channel:
 * startTemporary(interaction, ttlMs) removes it later, temporaryDeadline(messageId) tells when.
 */
function createPlayerCards({ pool, profileUrl, formatPlaytime, startTemporary = async () => {}, temporaryDeadline = () => null }) {
  async function suggest(typed) {
    const query = String(typed || '').trim();
    if (query && !PLAYER_NAME.test(query)) return [];
    const result = await pool.query(`
      SELECT username, is_online, last_seen FROM (
        SELECT DISTINCT ON (LOWER(username)) username, is_online, COALESCE(last_seen, last_online) AS last_seen
        FROM player_activity
        WHERE $1::text = '' OR STRPOS(LOWER(username), LOWER($1::text)) > 0
        ORDER BY LOWER(username), is_online DESC, COALESCE(last_seen, last_online) DESC NULLS LAST
      ) names
      ORDER BY (LOWER(username) = LOWER($1::text)) DESC, (STRPOS(LOWER(username), LOWER($1::text)) = 1) DESC,
               is_online DESC NULLS LAST, last_seen DESC NULLS LAST
      LIMIT ${MAX_CHOICES}
    `, [query]);
    return result.rows.filter(row => PLAYER_NAME.test(row.username)).map(row => ({
      name: [row.username, row.is_online ? 'online' : row.last_seen && agoText(row.last_seen)].filter(Boolean).join(' · '),
      value: row.username
    }));
  }

  async function loadPlayer(name) {
    const found = await pool.query(`
      SELECT pa.username, pa.player_uuid, pa.last_seen, pa.last_online, pa.online_since, pa.registration_at,
             COALESCE(pa.is_online, FALSE) AS is_online, pa.last_ping_ms,
             pa.observed_message_count, pa.observed_message_count_at,
             EXISTS (SELECT 1 FROM whitelist w WHERE ${whitelistMatchSql('w', 'pa.username', 'pa.player_uuid')}) AS is_whitelisted,
             ARRAY(SELECT LOWER(pnh.username) FROM player_name_history pnh WHERE pnh.player_uuid = pa.player_uuid) AS aliases
      FROM player_activity pa
      WHERE LOWER(pa.username) = LOWER($1)
         OR EXISTS (
           SELECT 1 FROM player_name_history pnh
           WHERE pnh.player_uuid = pa.player_uuid AND LOWER(pnh.username) = LOWER($1)
         )
      ORDER BY CASE WHEN LOWER(pa.username) = LOWER($1) THEN 0 ELSE 1 END, pa.is_online DESC,
               COALESCE(pa.last_seen, pa.last_online) DESC NULLS LAST, pa.id DESC
      LIMIT 1
    `, [name]);
    const row = found.rows[0];
    if (!row) return null;
    const uuid = row.player_uuid || null;
    const names = [...new Set([row.username.toLowerCase(), ...(row.aliases || [])])];
    const [playtime, messages, events] = await Promise.all([
      pool.query(`
        WITH own AS (
          SELECT COALESCE(player_uuid::text, LOWER(username)) AS identity_key, total_seconds,
                 CASE WHEN tracking_since IS NULL THEN 0
                      ELSE GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - tracking_since)))::BIGINT) END AS live_seconds
          FROM player_playtime
          WHERE ($1::uuid IS NOT NULL AND player_uuid = $1::uuid)
             OR (player_uuid IS NULL AND LOWER(username) = ANY($2::text[]))
        ), daily AS (
          SELECT SUM(seconds) AS week_seconds,
                 SUM(seconds) FILTER (WHERE day = (NOW() AT TIME ZONE 'UTC')::date) AS today_seconds
          FROM player_playtime_daily
          WHERE identity_key IN (SELECT identity_key FROM own) AND day > (NOW() AT TIME ZONE 'UTC')::date - 7
        )
        SELECT COALESCE((SELECT SUM(total_seconds + live_seconds) FROM own), 0)::bigint AS total_seconds,
               (COALESCE(daily.week_seconds, 0) + COALESCE((SELECT SUM(live_seconds) FROM own), 0))::bigint AS week_seconds,
               (COALESCE(daily.today_seconds, 0) + COALESCE((SELECT SUM(live_seconds) FROM own), 0))::bigint AS today_seconds
        FROM daily
      `, [uuid, names]),
      // Counted as on the site: the server's own total, then what was archived after it
      pool.query(`
        SELECT COALESCE(SUM(message_count), 0)::bigint AS archived
        FROM game_chat_messages
        WHERE (($1::uuid IS NOT NULL AND player_uuid = $1::uuid) OR (player_uuid IS NULL AND LOWER(username) = ANY($2::text[])))
          AND ($3::bigint IS NULL OR created_at > $4::timestamptz)
      `, [uuid, names, row.observed_message_count, row.observed_message_count_at]),
      pool.query(`
        SELECT event_type, occurred_at FROM player_session_events
        WHERE LOWER(username) = ANY($1::text[]) AND event_type IN ('player_joined', 'player_left')
        ORDER BY occurred_at DESC, id DESC
        LIMIT 20
      `, [names])
    ]);
    const isOnline = Boolean(row.is_online);
    return {
      username: row.username,
      uuid,
      searchedAs: row.username.toLowerCase() === name.toLowerCase() ? null : name,
      isOnline,
      isWhitelisted: Boolean(row.is_whitelisted),
      onlineSince: row.online_since,
      lastSeen: row.last_seen || row.last_online,
      registrationAt: row.registration_at,
      ping: row.last_ping_ms,
      totalSeconds: Number(playtime.rows[0].total_seconds),
      weekSeconds: Number(playtime.rows[0].week_seconds),
      todaySeconds: Number(playtime.rows[0].today_seconds),
      messages: Number(row.observed_message_count || 0) + Number(messages.rows[0].archived),
      visit: lastVisit(events.rows, { isOnline, onlineSince: row.online_since })
    };
  }

  async function findSimilar(name) {
    const result = await pool.query(`
      SELECT username FROM player_activity
      WHERE LENGTH(username) BETWEEN $1::int - 2 AND $1::int + 2
        AND (LOWER(LEFT(username, 2)) = LOWER(LEFT($2::text, 2)) OR LOWER(RIGHT(username, 3)) = LOWER(RIGHT($2::text, 3)))
      ORDER BY COALESCE(last_seen, last_online) DESC NULLS LAST
      LIMIT 2000
    `, [name.length, name]);
    return similarNames(name, [...new Set(result.rows.map(row => row.username).filter(username => PLAYER_NAME.test(username)))]);
  }

  async function buildMessage(typed) {
    const name = String(typed || '').trim();
    if (!PLAYER_NAME.test(name)) return buildUnknownPlayerCard(name || '?', []);
    const player = await loadPlayer(name);
    return player ? buildPlayerCard(player, { profileUrl, formatPlaytime }) : buildUnknownPlayerCard(name, await findSimilar(name));
  }

  /** Takes the interactions of /player; false when it is something else. */
  async function handle(interaction) {
    if (interaction.isAutocomplete?.() && interaction.commandName === COMMAND) {
      const choices = pool ? await suggest(interaction.options.getFocused()).catch(error => {
        console.error('[Player Card] Could not suggest names:', error.message);
        return [];
      }) : [];
      // Discord drops suggestions that come too late; the next key asks again
      await interaction.respond(choices).catch(() => {});
      return true;
    }
    const isCommand = interaction.isChatInputCommand?.() && interaction.commandName === COMMAND;
    const isButton = interaction.isButton?.() && interaction.customId.startsWith(BUTTON_PREFIX);
    if (!isCommand && !isButton) return false;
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
      if (!pool) throw new Error('Database not configured.');
      await show(await buildMessage(isButton
        ? interaction.customId.slice(BUTTON_PREFIX.length)
        : interaction.options.getString('name', true)));
    } catch (error) {
      console.error('[Player Card] Could not show the player:', error.message);
      await show(blocksCard({ blocks: ['Could not load this player. Try again in a minute.'], color: COLORS.offline })).catch(() => {});
    }
    return true;
  }

  return { handle, suggest, buildMessage };
}

module.exports = { agoText, buildPlayerCard, createPlayerCards, lastVisit, playerCardCommand, similarNames };
