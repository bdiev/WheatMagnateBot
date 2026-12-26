# WheatMagnateBot

## Multiple Minecraft accounts

Minecraft accounts are stored as safe metadata in PostgreSQL (`bot_accounts`) and are identified by an immutable UUID. The original environment-based account is migrated automatically to the default account, so existing installations continue to start without manual changes.

Each additional account has an independent `MinecraftBotRuntime`, Mineflayer instance, reconnect state, task state, timers, and local authentication directory at `data/auth-cache/<account-id>/`. Microsoft passwords and tokens are never stored in PostgreSQL or returned by the API. The dashboard account switcher stores only the selected UUID in local storage.

The runtime layout is:

```text
AccountRepository -> AccountRegistry -> BotManager
                                          |
                 +------------------------+------------------------+
                 |                        |                        |
        MinecraftBotRuntime A    MinecraftBotRuntime B    legacy default runtime
                 |                        |                        |
           auth-cache/A             auth-cache/B         existing bot/farm features
```

Resource controls:

There is no application limit on stored Minecraft accounts or simultaneously running bots.

- `BOT_START_DELAY_MS` (default `10000`) is the minimum interval between Minecraft login handshakes. Set `15000`–`30000` for stricter server/proxy rate limits.
- `BOT_START_JITTER_MS` (default `3000`) adds random delay so reconnects cannot form a synchronized wave.
- `MINECRAFT_KEEP_ALIVE_TIMEOUT_MS` (default `60000`, minimum `30000`) controls how long a missing server keep-alive is tolerated before reconnecting.

The primary account connects first. Secondary starts and reconnects pass through a serialized connection queue, so two managed accounts never initiate a login handshake simultaneously. If a server enforces a hard concurrent-account limit per public IP rather than a login-rate limit, staggering cannot bypass that policy; use fewer simultaneous accounts or server-approved distinct proxies/IPs.
- `LIVE_DASHBOARD_CACHE_MS` (default `1000`) coalesces dashboard reads.

Account management endpoints are under `/api/accounts`. Reads require an authenticated site user; account creation, editing, deletion and runtime actions require an administrator. Deleting an account preserves statistics and its auth cache unless an operator removes that directory separately.

Minecraft bot with Discord integration, PostgreSQL-backed stats, and a local web dashboard.

## Features

- Minecraft bot powered by Mineflayer.
- Discord chat bridge for Minecraft messages. A message written in the Discord chat channel is replaced by a card once it was sent to the game, or stays with ❌ when it was not; the bot needs the Manage Messages and Add Reactions permissions for this.
- Discord commands open to everyone, each answered with a card for the whole channel that goes away after two minutes, like the other answers in the status channel. `/player`: online or last seen, total playtime and the place by it, 7-day and today's playtime, the previous visit, messages and ping. `/skins`: a picture of the latest eight skins and capes with the days they were seen. `/names`: former names. Buttons switch one card between these three. `/server`: players and TPS now and a chart of both by hour over the last 24 hours. Player names are suggested while typing, and the cards hold nothing beyond the public profile on the site (no notes, tags or coordinates).
- Local web dashboard with chat, bot stats, server stats, obsidian farm stats, player profiles, and admin tools.
- Player activity tracking: online status, last seen, playtime, chat stats, and nearby sightings.
- Any bot can watch the server: one bot at a time (the primary while it is in game, otherwise the first other bot in game in account order, never the Pearl Loader) collects player joins and leaves, playtime, ping, TPS and public chat and feeds the Discord status. The primary takes the watch back about 5 seconds after it rejoins. A handover keeps players' sessions open; they are closed only when no bot is left in game.
- Every bot answers its own private messages: they reach the site (in that account's dialogs) and Discord (labelled with the bot they were sent to), `Load`/`Check`/`Pearl`/`Cancel` work through any bot, and replies from Discord go out from the bot the player last wrote to. The Pearl Loader account has no dialogs.
- Safety scanner: disconnects when a nearby player is not whitelisted.
- Bot inventory viewer with armor, offhand, held item, durability, tooltips, and item drop action.
- Obsidian farm analytics with efficiency, downtime, supply forecasts, confidence explanations, anomalies, goals, period comparisons, graph annotations, CSV export, and scheduled Discord reports.
- PostgreSQL storage for stats, whitelist data, chat logs, playtime, and farm history.
- Optional Discord controls for pausing, farming, following players, whitelist/admin actions, and child AI controls.
- **Pearl Loader** accounts, one per base: each has its own word set in its account settings (two loaders cannot share one, and `load`/`check`/`pearl`/`cancel` cannot be a word), and each player can have a stasis chamber at every base (one set of hatch coordinates per loader in the player card). A player whispers the base word to the primary bot (`/w Bot base`) to load there; `load`, `check` and `pearl` alone work for a player with a chamber at one base only, otherwise they name it (`check base`), and `cancel` alone calls off everything the player asked for (`cancel base` only that base). The loaders work at the same time, each with its own queue. A loader can answer case-insensitive `Load` whispers to the primary bot, connect on demand, walk to within 2.5 blocks of the requesting player's configured trapdoor, confirm with `Ready?`, close it after `Yes`, remind the player to throw a new ender pearl when they enter view, reopen the hatch two seconds later, then step 3-6 blocks back from the hatch and wait (up to 3 minutes, or until the player whispers it `cancel`) for the player to throw a new ender pearl into the chamber so it is remembered as set, and disconnect. The player is told at once that the loader is on its way, with the usual wait once at least three requests were timed, is reminded 30 seconds before the 2-minute confirmation runs out, and hears about failures in plain words (the technical error stays in the system log). A `Check` whisper sends it to the trapdoor only to look: it answers whether the ender pearl is set and disconnects without touching the hatch. Each time the loader is in game it also looks at every configured stasis chamber within 32 blocks (a few seconds after joining and again before leaving) and remembers which ones hold a pearl; a `Pearl` whisper is then answered by the primary from that scan (with how long ago it was checked) without connecting the loader, and only falls back to a `Check` when the chamber has not been seen in the last 24 hours. After a load the chamber is remembered as set only if the new pearl was seen settled in it. Every bot in game also checks the chambers it has loaded once a minute, so a saved hatch whose block is not a trapdoor is flagged right away. The admin-only **Pearl Loader** page shows a status line per loader with what it is doing right now (step by step, for which player) and its queue, then totals (loads, today, 30-day success rate, average load time), the latest requests and a row for every chamber at every base (pearl set, empty, no trapdoor, not checked) with filters; chamber coordinates are never shown there. The player card shows the chamber state under each base's hatch coordinates. A player whose chamber was last seen empty is told once by the primary when they join (again only after a pearl was seen in it). While other players wait in the queue the loader stays in game and goes straight to the next hatch instead of reconnecting; if nobody takes it within 30 seconds it leaves. Pearl Loader runtimes do not auto-start and cannot mine, fight, follow, or execute manual modules.
- Local Growing Child learning with bounded conversation context, expiring sourced memories, repetition protection and generation-quality scoring.
- Unified notification center for disconnects, kicks, safety alerts, farm supplies/stalls, food, TPS, database health, reconnect loops and failed commands.
- Notification delivery to Discord, the dashboard and the system log, with rule-based severity, thresholds, cooldowns, deduplication and recovery events.

## Run

```powershell
npm install
npm start
```

## Dashboard

```powershell
cd site
npm install
npm start
```

Default site URL: `http://localhost:3080`.

## Config

Create `.env` in the project root.

Main variables:

```env
DISCORD_BOT_TOKEN=
DISCORD_CHANNEL_ID=
DISCORD_CHAT_CHANNEL_ID=
DISCORD_CHAT_QUEUE_MAX_SIZE=20
DISCORD_CHAT_MESSAGE_MAX_AGE_MS=15000
DISCORD_CHAT_DUPLICATE_WINDOW_MS=10000
DATABASE_URL=
PERSIST_BOT_CONSOLE_LOGS=false
VERBOSE_LOG_RETENTION_DAYS=7
SYSTEM_LOG_RETENTION_DAYS=90
LOG_RETENTION_BATCH_SIZE=10000
LOG_RETENTION_INTERVAL_MINUTES=60
MINECRAFT_USERNAME=
MINECRAFT_AUTH=microsoft
SITE_PORT=3080
SITE_ADMIN_USERNAME=
SITE_ADMIN_PASSWORD=
ADMIN_BOOTSTRAP_TOKEN=
SITE_TRUST_PROXY=false
SITE_ALLOWED_ORIGINS=http://localhost:3080
VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
VAPID_SUBJECT=mailto:admin@example.com
SSE_MAX_CONNECTIONS_PER_USER=3
OBSIDIAN_ANALYTICS_TIMEZONE=Europe/Vilnius
OBSIDIAN_DAILY_REPORT_ENABLED=true
OBSIDIAN_DAILY_REPORT_HOUR=9
GEMINI_ENABLED=false
GEMINI_API_KEY=
```

Discord notification delivery always uses a direct message to `DISCORD_OWNER_ID` and never posts alerts beside the server-status message. Notification rules are managed by an administrator on the **Notifications** dashboard page. Database schema changes in `database/migrations/` are applied automatically by the bot and site at startup. Connection lifecycle notifications are suppressed during the scheduled daily restart window (08:59–09:30 in `Europe/Kyiv`), and intentional process shutdowns do not create disconnect alerts.

The shared Minecraft chat pipeline sends messages sequentially and keeps only a bounded, short-lived queue. Distinct player messages are not rate-limited, while repeated copies of the same normalized message are suppressed for 10 seconds by default. The website archive/live feed and Discord receive the same accepted player messages. Messages from ignored players are stored as hidden rows, remain visible in that player's profile, and contribute to Chat Messages, Top Chatters, and aggregate statistics, but never appear in the website chat or Discord bridge. The website loads the permanent archive in cursor-based pages while scrolling upward, including paginated full-archive search by message text or sender. Suppressed copies stay out of visible chat history, while one system notice reports the flood and every suppressed message is still counted in player Chat Messages, Top Chatters, and aggregate chat statistics. Server announcements render as system notices, do not contribute to player profiles or chat statistics; identical server announcements within the duplicate window collapse silently to one row. Queue limits and timing can be adjusted with the `DISCORD_CHAT_*` variables in `.env.example`.

Missing player PT, message-count, join-date, and last-seen values are refreshed on an irregular 2–5 hour schedule. Each check selects one random connected Minecraft account, shuffles the required `!pt`, `!msgs`, `!jd`, and `!seen` commands, and waits a random 12–45 seconds between them. The chosen next-run timestamp is stored in PostgreSQL before commands execute, so reconnects and redeploys resume the existing randomized schedule instead of drawing a fresh startup delay or repeating an interrupted batch. Startup and command timing ranges can be adjusted with the `PLAYER_INFO_CHECK_*` variables in `.env.example`.

When a player is observed for the first time, one random connected account starts a staged information check after 10–15 seconds. It randomly sends one of `!pt`, `!msgs`, or `!jd`; if the result is below 10 minutes of playtime, 5 messages, or 10 minutes of account age respectively, the check stops. Otherwise the same process checks the remaining values after random 12–45 second pauses. Timing can be adjusted with the `PLAYER_INFO_FIRST_JOIN_*` variables in `.env.example`.

Browser push is optional and disabled by default. Generate a persistent VAPID pair with `npx web-push generate-vapid-keys`, store both keys in the deployment environment, and never commit the private key. Users enable permission explicitly from **Settings**, then configure each device's severity, event types, resolved events, and quiet hours. Operational delivery remains admin-only to match the notification center's access policy; `whisper_message` push is routed personally to the site user assigned to the dialog. The existing daily scheduler can also deliver `daily_obsidian_report` once per local calendar day. The complete behavior and privacy model are documented in [`site/PUSH_NOTIFICATIONS.md`](site/PUSH_NOTIFICATIONS.md).

### Dashboard security and initial administrator

There is no username-based administrator account. For the first deployment, use exactly one bootstrap method:

- Set both `SITE_ADMIN_USERNAME` and `SITE_ADMIN_PASSWORD` (minimum 12 characters). The account is created once at startup only when no approved administrator exists.
- Or set a strong random `ADMIN_BOOTSTRAP_TOKEN`, open the dashboard, choose **Bootstrap administrator**, and enter the desired username, password, and token. A successful bootstrap is recorded in PostgreSQL and the token cannot be reused.

Remove bootstrap secrets from the deployment environment after the administrator exists. Existing administrators are preserved during migration, and the dashboard prevents removing the final approved administrator.

Set `SITE_ALLOWED_ORIGINS` to the comma-separated public origins that may submit state-changing requests, for example `https://dashboard.example.com` (origins only, without paths). The default shown above is for local HTTP development. Coolify's exact `COOLIFY_URL` is included automatically, preventing its external HTTPS origin from being confused with the internal HTTP connection. For Coolify, also set `SITE_TRUST_PROXY=true`; more generally, enable it only when the application is directly behind a trusted reverse proxy that overwrites `X-Forwarded-For`, `X-Forwarded-Host`, and `X-Forwarded-Proto`. This enables correct client-IP accounting and `Secure` session cookies for proxy-terminated HTTPS. Never expose the Node port directly while this option is enabled.

The dashboard uses `HttpOnly`, `SameSite=Lax` session cookies, per-session CSRF tokens, strict Origin/Host checks, bounded in-memory rate limits, authenticated SSE, restrictive response headers, and traversal-safe static file resolution. Rate-limit state is process-local, so multi-instance deployments should add a shared limiter at the reverse proxy.

## Notes

- Player-profile Chat Messages combines the last accepted `!messages` total with archived messages recorded after that observation, including hidden messages and flood-summary counts. Refreshing the server total replaces its timestamp as well, so earlier archive history is not added twice. Existing profiles recover their timestamp from matching archived replies where available, then from observation state, or start local counting at migration time if neither exists.
- Node.js `22.13.0+` is expected.
- Keep `data/` persistent for Minecraft auth/cache.
- The web dashboard reads the same root `.env`.
- Admin-only dashboard controls are hidden from non-admin users.
- Active notification problems remain deduplicated by event and resource key. Repeated observations increment the occurrence count, while channel delivery follows the configured cooldown. Recovery creates a separate resolved notification.
- Dashboard updates use authenticated Server-Sent Events with a slow polling fallback. The event protocol is documented in [`site/SSE_PROTOCOL.md`](site/SSE_PROTOCOL.md).
- Opening a private Minecraft dialog on the site claims it for that site user. Any pending Discord `New whisper from Minecraft` claim prompt is deleted, and replies remain routed to the site while the dialog claim TTL is active.
- High-volume `bot_console` and `obsidian_click` system logs are kept for seven days by default; ordinary system logs are kept for 90 days. Packet-level Obsidian Farm tracing and console-to-database mirroring are disabled by default.
- System log tables use a 2% autovacuum threshold plus 500 dead rows (including TOAST) to reuse space after retention deletes. Existing installations receive this through migration `086_system_logs_autovacuum.sql`; both bot and site initialization also configure newly created tables. This does not shrink past table/index bloat: an operator can reclaim that space with a one-time `VACUUM (FULL, ANALYZE) site_system_logs` during a maintenance window, with enough free disk space and a short lock timeout. This preserves retained logs but temporarily blocks access to this table; do not run it automatically at startup or during routine retention.
- Growing Child stores its learning database locally, preserves it across schema upgrades, and exposes memory/state controls only to administrators. Its learning and privacy model is documented in [`features/growingChild/README.md`](features/growingChild/README.md).

## Obsidian farm analytics

On the primary account, administrators can switch the complete Obsidian dashboard between **Personal** and **All Bots**. The aggregate scope combines totals, daily/hourly charts, supplies, pickaxe efficiency, per-account downtime, forecasts, and period comparisons on the server. Primary-account history remains in the legacy farm tables; account-scoped history for managed bots is collected after migration `026_obsidian_account_statistics.sql` is deployed.

Analytics combines `obsidian_farm_daily`, `obsidian_farm_hourly`, TPS samples, mined totals, retired-pickaxe statistics, supply snapshots, and recorded farm annotations. The default timezone is `Europe/Vilnius`; each site account can change its synchronized timezone in **Settings → Account**. That timezone controls displayed dates and charts, push quiet hours, and—for administrators—the daily Obsidian report schedule. The report is sent once per local calendar day in a direct message to `DISCORD_OWNER_ID`; it is never posted to a server channel. Settings changes and production goals are written to the audit/system log.

Forecasts deliberately remain unavailable while confidence is `insufficient` (fewer than six completed hourly observations). Pickaxe exhaustion uses remaining durability and historical blocks per retired pickaxe. Food exhaustion needs at least six hours of supply-history coverage and ignores increases caused by refills. These are operational estimates, not guarantees. CSV data is available from `/api/obsidian/export.csv` to every authenticated dashboard user.
