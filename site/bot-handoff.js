'use strict';

// A person playing as one of the bots, from the OnFocus mod (Bot Handoff). The mod tells the site
// which profile it logged in with when it connects, reminds it while it plays and says when it
// leaves. A bot's profile is taken offline meanwhile, so it doesn't log back in and kick the person,
// and whether it was enabled is kept: after the person leaves, or once the reminders stop, it comes
// back only if it was.

const HANDOFF_TIMEOUT_MS = 3 * 60_000;
const HANDOFF_SWEEP_MS = 30_000;
const ACTIONS = new Set(['begin', 'heartbeat', 'status', 'end']);

function cleanUsername(value) {
  const username = String(value || '').trim();
  return /^[A-Za-z0-9_]{1,16}$/.test(username) ? username : '';
}

function cleanUuid(value) {
  const uuid = String(value || '').trim().toLowerCase();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(uuid) ? uuid : null;
}

function createBotHandoffService({
  pool, authenticate, readJsonBody, sendJson, sendError, enforceRateLimit,
  setAccountEnabled, queueAccountCommand, recordSystemLog = async () => {},
  timeoutMs = HANDOFF_TIMEOUT_MS
}) {
  async function findAccount(username) {
    const { rows } = await pool.query(
      `SELECT id, username, display_name, enabled, role FROM bot_accounts
       WHERE deleted_at IS NULL AND LOWER(username) = LOWER($1)
       ORDER BY is_default DESC, sort_order LIMIT 1`,
      [username]
    );
    return rows[0] || null;
  }

  const label = account => account.display_name || account.username;

  /** The person is in (or still in): the bot is stopped the first time, its state kept. */
  async function begin(account, { uuid, server, tokenId, tokenName }) {
    const { rows } = await pool.query(
      `INSERT INTO bot_account_handoffs (account_id, was_enabled, player_uuid, server, token_id)
       VALUES ($1::uuid, $2, $3, $4, $5)
       ON CONFLICT (account_id) DO UPDATE SET last_seen_at = NOW()
       RETURNING was_enabled, (xmax = 0) AS inserted`,
      [account.id, Boolean(account.enabled), uuid, server, tokenId]
    );
    const handoff = rows[0];
    if (handoff.inserted) {
      if (account.enabled) {
        await setAccountEnabled(account.id, false);
        const queued = await queueAccountCommand(account.id, 'account_stop');
        const commandId = queued?.command?.id;
        if (commandId != null) {
          await pool.query('UPDATE bot_account_handoffs SET stop_command_id = $2 WHERE account_id = $1::uuid', [account.id, commandId]);
        }
      }
      await recordSystemLog({
        level: 'audit', category: 'accounts', actor: tokenName || 'OnFocus',
        message: `${label(account)} is being played from OnFocus; ${account.enabled ? 'the bot stepped out' : 'the bot was offline'}.`,
        details: { accountId: account.id, server, wasEnabled: Boolean(account.enabled) }
      });
    }
    return { account: label(account), wasOnline: handoff.was_enabled, started: handoff.inserted, ready: await ready(account.id) };
  }

  /**
   * Whether the bot is out of the game, so the player can log in without it coming back: it was
   * offline anyway, or the command that took it offline has been carried out (or failed for good).
   */
  async function ready(accountId) {
    const { rows } = await pool.query(
      `SELECT h.was_enabled, h.stop_command_id, c.status FROM bot_account_handoffs h
       LEFT JOIN bot_commands c ON c.id = h.stop_command_id
       WHERE h.account_id = $1::uuid`,
      [accountId]
    );
    const row = rows[0];
    if (!row || !row.was_enabled || row.stop_command_id == null || row.status == null) return true;
    return row.status === 'done' || row.status === 'failed';
  }

  /** The person left (or went silent): the bot comes back if it was enabled before. */
  async function release(accountId, reason, actor = 'OnFocus') {
    const { rows } = await pool.query(
      `DELETE FROM bot_account_handoffs h USING bot_accounts a
       WHERE h.account_id = $1::uuid AND a.id = h.account_id
       RETURNING h.was_enabled, a.username, a.display_name, a.enabled, a.role, a.deleted_at`,
      [accountId]
    );
    const row = rows[0];
    if (!row) return { released: false, restarted: false };
    const restart = row.was_enabled && !row.deleted_at && !row.enabled && row.role !== 'pearl_loader';
    if (restart) {
      await setAccountEnabled(accountId, true);
      await queueAccountCommand(accountId, 'account_start');
    }
    await recordSystemLog({
      level: 'audit', category: 'accounts', actor,
      message: `${label(row)} is no longer played from OnFocus (${reason}); ${restart ? 'the bot is coming back online' : 'the bot stays offline'}.`,
      details: { accountId, reason, restarted: restart }
    });
    return { released: true, restarted: restart, account: label(row) };
  }

  /** An administrator started or stopped the bot by hand: that wins, nothing is given back later. */
  async function forget(accountId) {
    await pool.query('DELETE FROM bot_account_handoffs WHERE account_id = $1::uuid', [accountId]);
  }

  /** Gives back the bots whose players stopped checking in. */
  async function expireStale() {
    const { rows } = await pool.query(
      `SELECT account_id FROM bot_account_handoffs WHERE last_seen_at < NOW() - ($1::int * INTERVAL '1 millisecond')`,
      [Math.max(1_000, Number(timeoutMs) || HANDOFF_TIMEOUT_MS)]
    );
    const released = [];
    for (const row of rows) released.push(await release(row.account_id, 'the mod stopped checking in', 'site'));
    return released;
  }

  /** {@code POST /api/mod/bot-handoff}: {action: begin | heartbeat | status | end, username, uuid?, server?}, with a mod token. */
  async function handleRequest(req, res) {
    if (req.method !== 'POST') return sendError(res, 405, 'Use POST.');
    const token = await authenticate(req);
    if (!token) return sendError(res, 401, 'A valid mod token is required.');
    if (!enforceRateLimit(req, res, 'bot_handoff', `token:${token.id}`, { limit: 240, windowMs: 60_000 })) return;
    const body = await readJsonBody(req, 4 * 1024);
    const action = String(body.action || '');
    const username = cleanUsername(body.username);
    if (!ACTIONS.has(action) || !username) return sendError(res, 400, 'action and username are required.');
    const account = await findAccount(username);
    if (!account) return sendJson(res, 200, { account: null });
    if (action === 'end') return sendJson(res, 200, await release(account.id, 'the player left'));
    // Asked again and again while the mod holds the connection: only reads
    if (action === 'status') return sendJson(res, 200, { account: label(account), ready: await ready(account.id) });
    const server = String(body.server || '').trim().slice(0, 128) || null;
    sendJson(res, 200, await begin(account, { uuid: cleanUuid(body.uuid), server, tokenId: token.id, tokenName: token.name }));
  }

  return { handleRequest, expireStale, release, forget, begin };
}

module.exports = { HANDOFF_SWEEP_MS, HANDOFF_TIMEOUT_MS, cleanUsername, createBotHandoffService };
