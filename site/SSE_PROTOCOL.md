# WheatMagnateBot SSE protocol

## Connection

The dashboard opens `GET /api/events` using the browser `EventSource` API. Authentication uses the existing `wm_session` HttpOnly cookie. The endpoint returns `401` without an approved session and `429` when the per-user connection limit is reached.

Successful responses use `Content-Type: text/event-stream`, disable proxy buffering, and begin with:

```text
retry: 3000
event: connected
data: {"ok":true}
```

The server sends an SSE comment heartbeat every 25 seconds by default:

```text
: heartbeat 1784450000000
```

Heartbeat comments do not trigger frontend events. Closed and aborted HTTP requests are removed immediately. One shared heartbeat timer serves every client.

## Events

| Event | Payload | Audience | Frontend action |
| --- | --- | --- | --- |
| `bot_status_updated` | `{ "observedAt": ISODate }` | Approved users | Refresh bot statistics |
| `player_joined` | `{ "username": string }` | Approved users | Refresh player/server state |
| `player_left` | `{ "username": string }` | Approved users | Refresh player/server state |
| `player_info_updated` | `{ "updatedAt": ISODate }` | Approved users | Refresh player statistics and any open player profile |
| `chat_message` | `{ "id": string, "createdAt": ISODate }` | Approved users | Refresh public chat |
| `whisper_message` | `{ "id", "playerUsername", "direction", "createdAt" }` | Only the matching site user | Refresh private-message state |
| `farm_status_updated` | `{ "updatedAt": ISODate }` | Approved users | Refresh obsidian farm statistics |
| `notification_created` | `{ "id": string }` | Administrators only | Refresh unread count and notification page |
| `admin_control_updated` | `{ "source", "updatedAt" }` | Administrators and operators | Refresh admin controls/logs |
| `navigation_settings_updated` | `{ "updatedAt": ISODate }` | Only the matching site user | Synchronize navigation visibility and order |
| `account_settings_updated` | `{ "timezone": string }` | Only the matching site user | Apply the account timezone and refresh displayed dates/charts |

Payloads are deliberately small. The browser obtains authorized state through the existing JSON endpoints after receiving an event. Administrative events are denied by the SSE hub even if a publisher omits an explicit role filter. Whisper, navigation-settings, and account-settings events are routed by the session username.

## Reconnection and consistency

The browser uses native `EventSource` reconnection with a three-second server retry hint. Live dashboard cards are refreshed every second in both connected and fallback modes. While disconnected it displays a small reconnecting indicator and enables fallback polling every 15 seconds, with chat polling every 2 seconds. After reconnection it performs exactly one full synchronization, then keeps a 60-second consistency poll for graphs and missed events. While SSE is connected, a lightweight `/api/chat/version` marker is checked every 750 ms; the full chat endpoint is requested only when its latest message ID changes. This prevents a silent SSE stream from freezing chat without restoring the old heavy polling loop.

`EventSource` has no replay buffer in this implementation. The post-reconnect full synchronization is the recovery mechanism for events missed while offline.

## Configuration

```env
SSE_MAX_CONNECTIONS_PER_USER=3
SSE_HEARTBEAT_MS=25000
SSE_DATABASE_POLL_MS=250
```

Limits apply per site process and authenticated user ID. Database changes are detected every 250 ms by default using one shared marker query and broadcast through the single shared hub.

## Area Explorer live telemetry

`area_explorer_updated` includes `liveStatus` after a status upload: the authorized run snapshot with X/Y/Z, Minecraft yaw in degrees and the database timestamp. The mod sends a live snapshot once per second independently of its find batches. The browser applies it directly instead of querying the summary or map points per position update. `added` and `tokenRevoked` still trigger a normal section refresh. If live SSE data is absent for 2.5 seconds, the visible Area Explorer polls the lightweight `GET /api/area-explorer/live` endpoint once per second, with at most one request in flight. The map keeps a local three-second fading trail; offline runs, scope changes, large jumps and long gaps break it.

## Area Explorer run log

The mod sends run log events (`events` in the ingest body, at most 200 per request, each with its own id so a resend is not stored twice) as soon as they happen: run started or carried on, paused and resumed, cleanup passes, progress, done, disconnects with the reason shown on the disconnect screen, failed reconnect attempts, back on the server with the time spent offline, totem pops, and every warning or error the module shows in chat. `area_explorer_updated` then carries `events` - the new ones in the public shape - and the page adds them to the Run Log directly; an update with only events triggers no section refresh. `GET /api/area-explorer/events` lists them newest first, filtered by `server`, `filter=problems|connection` and paged back with `before=<occurredAt ISO>|<id>`. Events older than 90 days are pruned.

## Area Explorer flown ground

While an area run is going the mod adds the ground it has flown over to its status: a grid of square cells of whole chunks over the run's area (`coverage`: `version`, `cell` chunks a side, `minCX`, `minCZ`, `cols`, `rows`, `bits` as base64 - bit i, row by row, is bit i % 8 of byte i / 8), at most every 5 s when it changes and every 30 s anyway, otherwise only `coverageVersion`. The site keeps the last grid per mod and clears it once the run ends (phase `IDLE` or no area). Live statuses carry only `coverageVersion`; the page fetches `GET /api/area-explorer/coverage?token=<id>` when it changes and draws the grid as one stretched image over the run's area.
