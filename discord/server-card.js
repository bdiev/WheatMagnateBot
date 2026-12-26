'use strict';

const { ButtonBuilder, ButtonStyle, InteractionContextType, SlashCommandBuilder } = require('discord.js');
const { ACTION_ROW, cardMessage, gallery, separator, text } = require('./cards');
const { CARD_EMOJIS, STATUS_EMOJIS } = require('./emojis');
const { createCanvas } = require('./pixel-canvas');
const { COLORS: STATUS_COLORS, serverStatusBlocks } = require('./server-status-card');

const HOURS = 24;
const FILE_NAME = 'server-24h.png';
const COLORS = Object.freeze({
  background: [30, 31, 34], grid: [63, 65, 71], label: [181, 186, 193], players: [87, 200, 77],
  good: [92, 179, 255], slow: [240, 178, 50], bad: [229, 83, 75]
});

const serverCardCommand = () => new SlashCommandBuilder()
  .setName('server')
  .setDescription('Show the server now and its players and TPS over the last 24 hours')
  .setContexts(InteractionContextType.Guild, InteractionContextType.BotDM);

const tpsColor = tps => tps >= 18 ? COLORS.good : tps >= 12 ? COLORS.slow : COLORS.bad;

/** The top of the scale: a round number a little above the highest value. */
function scaleTop(highest) {
  const step = highest <= 20 ? 10 : highest <= 100 ? 20 : 50;
  return Math.max(step, Math.ceil(highest / step) * step);
}

/** hours: [{ players, tps }] from the oldest to the running one, null where nothing was seen. */
function renderServerChart(hours) {
  const left = 64;
  const slot = 26;
  const right = left + hours.length * slot;
  const canvas = createCanvas(right + 20, 372, COLORS.background);
  const panel = (top, height, highest, key, colorOf) => {
    for (const part of [0, 0.5, 1]) {
      const y = top + height * (1 - part);
      canvas.rect(left, y, right - left, 1, COLORS.grid);
      canvas.text(String(Math.round(highest * part)), left - 12, y - 7, COLORS.label, { align: 1 });
    }
    hours.forEach((hour, index) => {
      if (hour[key] == null) return;
      const bar = Math.max(2, Math.min(1, hour[key] / highest) * height);
      canvas.rect(left + index * slot + 4, top + height - bar, slot - 8, bar, colorOf(hour[key]));
    });
  };
  panel(20, 170, scaleTop(Math.max(0, ...hours.map(hour => hour.players ?? 0))), 'players', () => COLORS.players);
  panel(226, 100, 20, 'tps', tpsColor);
  for (const [index, label] of [[0, '-24h'], [6, '-18h'], [12, '-12h'], [18, '-6h']]) {
    canvas.text(label, left + index * slot + 4, 344, COLORS.label);
  }
  canvas.text('now', right - 4, 344, COLORS.label, { align: 1 });
  return canvas.png();
}

const stamp = (value, style) => `<t:${Math.floor(new Date(value).getTime() / 1000)}:${style}>`;

/** /server: getStatus() is the view behind the status message. */
function createServerCard({ pool, getStatus }) {
  async function loadDay() {
    const [hours, tps] = await Promise.all([
      pool.query(`
        WITH slots AS (
          SELECT generate_series(date_trunc('hour', NOW()) - INTERVAL '${HOURS - 1} hours', date_trunc('hour', NOW()), INTERVAL '1 hour') AS bucket
        ), samples AS (
          SELECT date_trunc('hour', sampled_at) AS bucket, AVG(tps) AS tps
          FROM bot_tps_samples
          WHERE sampled_at >= date_trunc('hour', NOW()) - INTERVAL '${HOURS - 1} hours'
          GROUP BY 1
        )
        SELECT slots.bucket, online.player_sum::float8 / NULLIF(online.sample_count, 0) AS players, samples.tps::float8 AS tps,
               online.player_sum::float8 AS player_sum, online.sample_count::float8 AS sample_count
        FROM slots
        LEFT JOIN server_online_hourly online USING (bucket)
        LEFT JOIN samples USING (bucket)
        ORDER BY slots.bucket
      `),
      pool.query(`
        SELECT AVG(tps)::float8 AS average, MIN(tps)::float8 AS lowest,
               (ARRAY_AGG(sampled_at ORDER BY tps, sampled_at DESC))[1] AS lowest_at
        FROM bot_tps_samples
        WHERE sampled_at >= date_trunc('hour', NOW()) - INTERVAL '${HOURS - 1} hours'
      `)
    ]);
    return { hours: hours.rows, tps: tps.rows[0] || {} };
  }

  async function build() {
    if (!pool) throw new Error('Database not configured.');
    const { hours, tps } = await loadDay();
    const status = getStatus();
    const seen = hours.filter(hour => hour.players != null);
    const sum = key => seen.reduce((total, hour) => total + hour[key], 0);
    const busiest = seen.reduce((best, hour) => !best || hour.players > best.players ? hour : best, null);
    const lines = [
      busiest && `${STATUS_EMOJIS.players} Players: **${Math.round(sum('player_sum') / sum('sample_count'))}** on average, ` +
        `busiest hour ${stamp(busiest.bucket, 't')} with about **${Math.round(busiest.players)}**`,
      tps.average != null && `${STATUS_EMOJIS.tps} TPS: **${tps.average.toFixed(1)}** on average, lowest **${tps.lowest.toFixed(1)}** at ${stamp(tps.lowest_at, 't')}`
    ].filter(Boolean);
    const hasChart = lines.length > 0;
    return {
      ...cardMessage([
        text(serverStatusBlocks(status)[0]),
        separator(),
        text([`**${STATUS_EMOJIS.playtime} Last 24 hours**`, ...(hasChart ? lines : ['Nothing was recorded.'])].join('\n')),
        ...(hasChart ? [
          gallery([{ url: `attachment://${FILE_NAME}`, description: 'Players and TPS by hour over the last 24 hours' }]),
          text('-# Top: players · bottom: TPS · averages by hour, a gap means no bot was watching')
        ] : []),
        { type: ACTION_ROW, components: [new ButtonBuilder().setCustomId('server_card:').setLabel('Refresh').setEmoji(CARD_EMOJIS.refresh).setStyle(ButtonStyle.Secondary).toJSON()] }
      ], status.server ? STATUS_COLORS.online : STATUS_COLORS.offline),
      files: hasChart ? [{ attachment: await renderServerChart(hours), name: FILE_NAME }] : []
    };
  }

  return { command: 'server', build };
}

module.exports = { createServerCard, renderServerChart, scaleTop, serverCardCommand };
