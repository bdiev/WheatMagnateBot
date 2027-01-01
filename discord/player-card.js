'use strict';

const { ButtonBuilder, ButtonStyle, InteractionContextType, SlashCommandBuilder, escapeMarkdown } = require('discord.js');
const { ACTION_ROW, blocksCard, cardMessage, gallery, section, separator, text, thumbnail } = require('./cards');
const { CARD_EMOJIS, STATUS_EMOJIS } = require('./emojis');
const { loadTexture, renderSkinSheet } = require('./skin-image');
const { loadNameMcCapeTexture } = require('../site/namemc-capes');
const { whitelistMatchSql } = require('../database/whitelist-identity');

const COLORS = Object.freeze({ online: 0x57c84d, offline: 0xe5534b, unknown: 0xf0b232, names: 0x5cb3ff });
const PLAYER_NAME = /^[A-Za-z0-9_]{1,16}$/;
const MAX_CHOICES = 25;
const MAX_SIMILAR = 3;
const MAX_SKINS = 8;
const MAX_CAPES = 8;
const MAX_NAMES = 25;
const SKINS_FILE = 'skins.png';

const playerCommand = (name, description) => new SlashCommandBuilder()
  .setName(name)
  .setDescription(description)
  .setContexts(InteractionContextType.Guild, InteractionContextType.BotDM)
  .addStringOption(option => option
    .setName('name')
    .setDescription('Minecraft username')
    .setRequired(true)
    .setMinLength(1)
    .setMaxLength(16)
    .setAutocomplete(true));

const playerCardCommands = () => [
  playerCommand('player', 'Show a player: playtime, last visit and whether they are online'),
  playerCommand('skins', 'Show the latest skins and capes of a player'),
  playerCommand('names', 'Show the names a player has had')
];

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

const playerHead = player => thumbnail(player.headUrl || `https://minotar.net/helm/${encodeURIComponent(player.uuid || player.username)}/128.png`, player.username);

const linkButton = (label, url) => new ButtonBuilder().setLabel(label).setStyle(ButtonStyle.Link).setURL(url).toJSON();
const cardButton = (label, command, username, emoji) => {
  const button = new ButtonBuilder().setCustomId(`${command}_card:${username}`).setLabel(label).setStyle(ButtonStyle.Secondary);
  return (emoji ? button.setEmoji(emoji) : button).toJSON();
};
const TABS = Object.freeze({
  player: ['Player', STATUS_EMOJIS.playtime], skins: ['Skins', STATUS_EMOJIS.players], names: ['Names', CARD_EMOJIS.names]
});

/** The foot of a card: the other cards of this player, which take its place, then the rest. */
const playerRow = (command, player, profileUrl, ...more) => ({
  type: ACTION_ROW,
  components: [
    ...Object.entries(TABS).filter(([tab]) => tab !== command).map(([tab, [label, emoji]]) => cardButton(label, tab, player.username, emoji)),
    ...(command === 'player' ? [cardButton('Refresh', command, player.username, CARD_EMOJIS.refresh)] : []),
    linkButton('Open profile', profileUrl(player.username)),
    ...more
  ]
});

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
  const visit = player.visit && `**${STATUS_EMOJIS.nearby} ${player.isOnline ? 'Previous' : 'Last'} visit**\nEnded ${stamp(player.visit.endedAt, 'f')}` +
    (player.visit.seconds == null ? '' : ` · lasted **${formatPlaytime(player.visit.seconds)}**`);
  const extra = [
    `${CARD_EMOJIS.messages} ${Number(player.messages).toLocaleString('en-US')} messages`,
    player.isOnline && player.ping != null && `${STATUS_EMOJIS.serverPing} ping ${player.ping} ms`
  ].filter(Boolean).join(' · ');
  return cardMessage([
    section([
      `### ${escapeMarkdown(player.username)}`,
      status,
      about && `-# ${about[0].toUpperCase()}${about.slice(1)}`
    ].filter(Boolean).join('\n'), playerHead(player)),
    separator(),
    text(`**${STATUS_EMOJIS.playtime} Playtime**\nTotal **${formatPlaytime(player.totalSeconds)}**${player.rank ? ` · #${player.rank.toLocaleString('en-US')} by playtime` : ''}\n` +
      `7 days **${formatPlaytime(player.weekSeconds)}** · today **${formatPlaytime(player.todaySeconds)}**\n-# Days are counted in UTC`),
    separator(),
    text([visit, `-# ${extra}`].filter(Boolean).join('\n')),
    separator(),
    playerRow('player', player, profileUrl)
  ], player.isOnline ? COLORS.online : COLORS.offline);
}

function buildUnknownPlayerCard(typed, similar, command) {
  return blocksCard({
    blocks: [`### ${STATUS_EMOJIS.seen} No player called ${escapeMarkdown(typed)}\nI have never seen this name on the server.${similar.length ? ' Did you mean one of these?' : ''}`],
    rows: similar.length ? [{
      type: ACTION_ROW,
      components: similar.map(name => cardButton(name, command, name))
    }] : [],
    color: COLORS.unknown
  });
}

const seenSpan = ({ first_seen: first, last_seen: last }) => {
  const [from, to] = [stamp(first, 'd'), stamp(last, 'd')];
  return new Date(first).toDateString() === new Date(last).toDateString() ? from : `${from} to ${to}`;
};

const playerHeading = player => `### ${escapeMarkdown(player.username)}`;

/** How long a name lasted: "12 days", "5 months", "1 year 4 months"; null within a day. */
function lengthText(from, to) {
  const days = Math.floor((new Date(to).getTime() - new Date(from).getTime()) / 86_400_000);
  const count = (value, unit) => value ? `${value} ${unit}${value === 1 ? '' : 's'}` : '';
  if (days < 1) return null;
  if (days < 60) return count(days, 'day');
  const months = Math.floor(days / 30.44);
  return [count(Math.floor(months / 12), 'year'), count(months % 12, 'month')].filter(Boolean).join(' ');
}

/** names: newest first. Only what the bot saw is known, not the day of the change itself. */
function buildNamesCard(player, names, { profileUrl }) {
  const isCurrent = entry => entry.username.toLowerCase() === player.username.toLowerCase();
  const current = names.find(isCurrent);
  const former = names.filter(entry => !isCurrent(entry));
  // Counted from the oldest, so a name keeps its number when a new one comes
  const line = (entry, index, dates) => `\`${former.length + 1 - index}\` **${escapeMarkdown(entry.username)}**\n-# ${dates}`;
  const formerDates = entry => {
    const length = lengthText(entry.first_seen, entry.last_seen);
    return length ? `${stamp(entry.first_seen, 'D')} → ${stamp(entry.last_seen, 'D')} · ${length}` : stamp(entry.first_seen, 'D');
  };
  const lasts = current && lengthText(current.first_seen, Date.now());
  return cardMessage([
    section([
      playerHeading(player),
      former.length ? `${CARD_EMOJIS.names} **${former.length + 1}** names seen on the server` : 'No other names were seen on the server',
      !former.length && current && `-# Known since ${stamp(current.first_seen, 'D')}`
    ].filter(Boolean).join('\n'), playerHead(player)),
    ...(former.length ? [
      separator(),
      text(line(player, 0, ['Now', current && `since ${stamp(current.first_seen, 'D')}`, lasts].filter(Boolean).join(' · '))),
      separator(),
      text(former.map((entry, index) => line(entry, index + 1, formerDates(entry))).join('\n')),
      separator(),
      text('-# Dates are when a name was seen here, not when it was changed')
    ] : []),
    playerRow('names', player, profileUrl, ...(player.uuid ? [linkButton('NameMC', `https://namemc.com/profile/${player.uuid}`)] : []))
  ], COLORS.names);
}

async function buildSkinsCard(player, { skins, capes }, { profileUrl, renderSheet }) {
  const list = (title, items, label) => items.length && [`**${title}**`, ...items.map((item, index) =>
    [`${index + 1}.`, label(item) && `${escapeMarkdown(label(item))} ·`, seenSpan(item)].filter(Boolean).join(' '))].join('\n');
  const texts = [
    list(`${STATUS_EMOJIS.players} Skins`, skins, () => null),
    list(`${CARD_EMOJIS.capes} Capes`, capes, cape => cape.cape_name)
  ].filter(Boolean);
  if (!texts.length) {
    return cardMessage([section(`${playerHeading(player)}\nNo skins of this player are saved yet.`, playerHead(player)), playerRow('skins', player, profileUrl)], COLORS.names);
  }
  const attachment = await renderSheet({
    skins: skins.map(skin => ({ hash: skin.texture_hash, url: skin.texture_url, model: skin.model })),
    capes: capes.map(cape => ({ hash: cape.cape_hash, url: cape.cape_url, source: cape.cape_source }))
  });
  return {
    ...cardMessage([
      section(`${playerHeading(player)}\n-# The latest first, with the days they were seen`, playerHead(player)),
      gallery([{ url: `attachment://${SKINS_FILE}`, description: `Skins${capes.length ? ' and capes' : ''} of ${player.username}` }]),
      ...texts.flatMap((content, index) => index ? [separator(), text(content)] : [text(content)]),
      separator(),
      playerRow('skins', player, profileUrl)
    ], COLORS.names),
    files: [{ attachment, name: SKINS_FILE }]
  };
}

/** /player, /skins and /names: open to everyone, so they show only what the public profile on the site does. */
function createPlayerCards({ pool, profileUrl, formatPlaytime, renderSheet, loadHeadUrl = async () => null }) {
  const loadCape = hash => loadNameMcCapeTexture(pool, hash);
  renderSheet ??= sheet => renderSkinSheet(sheet, { load: item => loadTexture(item, { loadCape }) });

  async function suggest(typed) {
    const query = String(typed || '').trim();
    if (!pool) return [];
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
    const totalSeconds = Number(playtime.rows[0].total_seconds);
    const ahead = totalSeconds > 0 ? await pool.query(`
      SELECT COUNT(*)::int AS players FROM (
        SELECT COALESCE(player_uuid::text, LOWER(username)) AS identity_key
        FROM player_playtime
        WHERE NOT (player_uuid IS NOT DISTINCT FROM $1::uuid AND $1::uuid IS NOT NULL)
          AND NOT (player_uuid IS NULL AND LOWER(username) = ANY($2::text[]))
        GROUP BY 1
        HAVING SUM(total_seconds + CASE WHEN tracking_since IS NULL THEN 0
          ELSE GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - tracking_since)))::BIGINT) END) > $3::bigint
      ) longer
    `, [uuid, names, totalSeconds]) : null;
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
      totalSeconds,
      rank: ahead ? ahead.rows[0].players + 1 : null,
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

  async function loadIdentity(name) {
    const result = await pool.query(`
      SELECT pa.username, pa.player_uuid AS uuid FROM player_activity pa
      WHERE LOWER(pa.username) = LOWER($1)
         OR EXISTS (SELECT 1 FROM player_name_history pnh WHERE pnh.player_uuid = pa.player_uuid AND LOWER(pnh.username) = LOWER($1))
      ORDER BY CASE WHEN LOWER(pa.username) = LOWER($1) THEN 0 ELSE 1 END, pa.is_online DESC,
               COALESCE(pa.last_seen, pa.last_online) DESC NULLS LAST, pa.id DESC
      LIMIT 1
    `, [name]);
    return result.rows[0] || null;
  }

  async function buildNames(player) {
    const names = player.uuid ? await pool.query(`
      SELECT username, first_seen, last_seen FROM player_name_history
      WHERE player_uuid = $1::uuid ORDER BY last_seen DESC, first_seen DESC LIMIT ${MAX_NAMES}
    `, [player.uuid]) : { rows: [] };
    return buildNamesCard(player, names.rows, { profileUrl });
  }

  async function buildSkins(player) {
    const [skins, capes] = player.uuid ? await Promise.all([
      pool.query(`
        SELECT texture_hash, texture_url, model, first_seen, last_seen FROM player_skin_history
        WHERE player_uuid = $1::uuid ORDER BY last_seen DESC, id DESC LIMIT ${MAX_SKINS}
      `, [player.uuid]),
      pool.query(`
        SELECT cape_hash, cape_url, cape_name, cape_source, first_seen, last_seen FROM player_cape_history
        WHERE player_uuid = $1::uuid ORDER BY last_seen DESC, id DESC LIMIT ${MAX_CAPES}
      `, [player.uuid])
    ]) : [{ rows: [] }, { rows: [] }];
    return buildSkinsCard(player, { skins: skins.rows, capes: capes.rows }, { profileUrl, renderSheet });
  }

  const view = (command, load, show) => ({
    command,
    suggest,
    async build(typed) {
      const name = String(typed || '').trim();
      if (!PLAYER_NAME.test(name)) return buildUnknownPlayerCard(name || '?', [], command);
      if (!pool) throw new Error('Database not configured.');
      const player = await load(name);
      if (!player) return buildUnknownPlayerCard(name, await findSimilar(name), command);
      return show({ ...player, headUrl: await loadHeadUrl(player) });
    }
  });

  return {
    suggest,
    views: [
      view('player', loadPlayer, player => buildPlayerCard(player, { profileUrl, formatPlaytime })),
      view('skins', loadIdentity, buildSkins),
      view('names', loadIdentity, buildNames)
    ]
  };
}

module.exports = { agoText, buildPlayerCard, createPlayerCards, lastVisit, lengthText, playerCardCommands, similarNames };
