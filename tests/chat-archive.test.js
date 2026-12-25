'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const botSource = fs.readFileSync(path.join(root, 'bot.js'), 'utf8');
const minecraftChatSource = fs.readFileSync(path.join(root, 'minecraft-chat-component.js'), 'utf8');
const chatNormalizationSource = fs.readFileSync(path.join(root, 'site', 'chat-message-normalization.js'), 'utf8');
const serverSource = fs.readFileSync(path.join(root, 'site', 'server.js'), 'utf8');
const appSource = fs.readFileSync(path.join(root, 'site', 'public', 'app.js'), 'utf8');
const stylesSource = fs.readFileSync(path.join(root, 'site', 'public', 'styles.css'), 'utf8');
const indexSource = fs.readFileSync(path.join(root, 'site', 'public', 'index.html'), 'utf8');
const serviceWorkerSource = fs.readFileSync(path.join(root, 'site', 'public', 'sw.js'), 'utf8');
const floodStatsMigration = fs.readFileSync(path.join(root, 'database', 'migrations', '031_flood_message_statistics.sql'), 'utf8');
const siteFloodStatsMigration = fs.readFileSync(path.join(root, 'site', 'migrations', '031_flood_message_statistics.sql'), 'utf8');
const floodNoticeMigration = fs.readFileSync(path.join(root, 'database', 'migrations', '032_restore_flood_notices.sql'), 'utf8');
const siteFloodNoticeMigration = fs.readFileSync(path.join(root, 'site', 'migrations', '032_restore_flood_notices.sql'), 'utf8');
const serverFloodCleanupMigration = fs.readFileSync(path.join(root, 'database', 'migrations', '033_hide_server_flood_summaries.sql'), 'utf8');
const siteServerFloodCleanupMigration = fs.readFileSync(path.join(root, 'site', 'migrations', '033_hide_server_flood_summaries.sql'), 'utf8');
const suppressedArchiveMigration = fs.readFileSync(path.join(root, 'database', 'migrations', '056_archive_suppressed_flood_messages.sql'), 'utf8');
const siteSuppressedArchiveMigration = fs.readFileSync(path.join(root, 'site', 'migrations', '056_archive_suppressed_flood_messages.sql'), 'utf8');

assert.equal(floodStatsMigration, siteFloodStatsMigration,
  'the bot and site must install identical flood-statistics metadata');
assert.match(floodStatsMigration, /message_count = SUBSTRING[\s\S]*is_visible = FALSE[\s\S]*Skipped \[0-9\]\+/,
  'legacy flood summaries must be hidden while retaining their full suppressed-message count');
assert.equal(floodNoticeMigration, siteFloodNoticeMigration,
  'the bot and site must install identical flood-notice restoration metadata');
assert.match(floodNoticeMigration, /SET is_visible = TRUE[\s\S]*Skipped \[0-9\]\+/,
  'previously hidden flood summaries must be restored as visible site notices');
assert.equal(serverFloodCleanupMigration, siteServerFloodCleanupMigration,
  'the bot and site must install identical server-summary cleanup metadata');
assert.match(serverFloodCleanupMigration, /SET is_visible = FALSE[\s\S]*LOWER\(username\) IN \('server', 'console'\)[\s\S]*Skipped \[0-9\]\+/,
  'legacy SERVER flood summaries must be hidden from the site archive');
assert.equal(suppressedArchiveMigration, siteSuppressedArchiveMigration,
  'the bot and site must install identical suppressed-message archive metadata');
assert.match(suppressedArchiveMigration, /CHECK \(message_count >= 0\)/,
  'flood notices must support zero statistical weight after individual messages are archived');

assert.doesNotMatch(
  botSource,
  /DELETE FROM game_chat_messages WHERE created_at < NOW\(\) - INTERVAL '30 days'/,
  'recorded game chat must not be deleted by the old 30-day retention rule'
);
assert.match(
  botSource,
  /const wmMatch = message\.match\([\s\S]*?if \(wmMatch\) \{\s*\/\/[\s\S]*?await scheduleGameChatForward\(username, message, source, \{ waitForDelivery: true \}\);\s*await handleWmCommand/,
  '!wm commands must be delivered through the deduplicating forwarder before their response'
);
assert.match(
  botSource,
  /async function handleWmCommand[\s\S]*?const message = `> \$\{prefix\}\$\{chunks\[index\]\}`;[\s\S]*?sendMinecraftChat\(message\);/,
  '!wm public responses must start with > so Minecraft renders them as green chat'
);
assert.match(
  botSource,
  /function consumeOutboundSelfEcho[\s\S]*?const greenChatKey = `> \$\{normalized\}`;[\s\S]*?recentOutboundChat\.get\(greenChatKey\)[\s\S]*?matchedKey = greenChatKey;/,
  'self-echo suppression must match GreenChat responses after Minecraft strips their leading > marker'
);
assert.match(serverSource, /beforeMessageId/, 'player chat history must support stable pagination');
assert.match(serverSource, /const beforeId = !aroundId[\s\S]*url\.searchParams\.get\('before'\)/,
  'the full chat archive must accept an older-message cursor');
assert.match(serverSource, /const pageLimit = aroundId \? limit : limit \+ 1/,
  'chat pages must fetch one extra row to report whether older history exists');
assert.match(serverSource, /\(\$3::bigint IS NULL OR id < \$3::bigint\)/,
  'search pagination must continue before the exact message ID');
assert.match(serverSource, /if \(beforeId\)[\s\S]*messages: \[\.\.\.page\.messages, \.\.\.activity\][\s\S]*hasMore: page\.hasMore[\s\S]*nextBeforeId: page\.nextBeforeId/,
  'older archive pages must avoid recalculating dashboard analytics');
assert.match(serverSource, /WHERE is_visible = TRUE[\s\S]*?AND id <= \$2::bigint/, 'chat API must load visible messages before the exact message ID');
assert.match(serverSource, /WHERE is_visible = TRUE[\s\S]*?AND id > \$2::bigint/, 'chat API must load visible messages after the exact message ID');
assert.match(serverSource, /POSITION\(LOWER\(\$2\) IN LOWER\(message\)\) > 0/, 'chat search must query the full stored message table');
assert.match(serverSource, /LOWER\(TRIM\(admin_tag\.value\)\) = 'bot'/,
  'chat API must classify the case-insensitive Minecraft Players Bot tag');
assert.match(
  serverSource,
  /SELECT messages\.username, SUM\(messages\.message_count\)::bigint AS count[\s\S]*?NOT EXISTS \([\s\S]*?UNNEST\(COALESCE\(tagged_player\.admin_tags, '\{\}'::text\[\]\)\)[\s\S]*?LOWER\(TRIM\(admin_tag\.value\)\) = 'bot'[\s\S]*?GROUP BY messages\.username/,
  'Top chatters must exclude players carrying the case-insensitive Bot tag'
);
assert.match(serverSource, /isBot: Boolean\(row\.is_bot\)/,
  'chat API must expose the bot classification to the dashboard');
assert.match(serverSource, /INTERVAL '\$\{NEW_PLAYER_WINDOW_DAYS\} days'[\s\S]*isNewPlayer: Boolean\(row\.is_new_player\)/,
  'chat API must expose the two-week new-player classification to the dashboard');
assert.match(appSource, /chat-message-bot[\s\S]*chat-bot-badge/,
  'bot chat messages must render with a dedicated class and badge');
assert.match(appSource, /const isNewPlayer = Boolean\(message\.isNewPlayer\);[\s\S]*\$\{isNewPlayer \? ' chat-message-new-player' : ''\}/,
  'new players must be marked on regular and activity chat rows');
assert.match(stylesSource, /\.chat-message\.chat-message-bot:not\(\.chat-activity\)[\s\S]*--bot-accent/,
  'bot chat messages must have a distinct visual treatment');
assert.match(botSource, /resolvePlayerChatTags\(username\)[\s\S]*formatChatPlayerName\(username, playerStatus\)/,
  'Discord bridge messages must append the status marks to the player name');
assert.match(botSource, /if \(allowMentions && !isBridgeMessage && !isBotPlayer\)/,
  'Minecraft bots must never trigger mention keywords');
assert.match(botSource, /if \(isSystemMessage\) \{\s*await channel\.send\(buildServerChatMessage\(message\)\);\s*return true;[\s\S]*matchMentionKeywords\(/,
  'server notices must be sent before mention keywords are looked up');
assert.doesNotMatch(botSource, /Automated player/,
  'tagged bot messages must not add an Automated player caption');
assert.match(botSource, /if \(isSummary\) \{\s*return await publishFloodSummary\(channel, \{ username, summaryCount, summaryReasons \}\);/,
  'flood summaries must go through the compact, edit-in-place summary publisher');
assert.doesNotMatch(botSource, /Flood protection activated/,
  'the old large flood-summary title must not remain');
assert.doesNotMatch(botSource, /Discord bridge flood protection/,
  'the old verbose flood footer must not remain');
assert.doesNotMatch(
  botSource.match(/async function sendGameChatMessageToDiscord[\s\S]*?\n\}/)?.[0] || '',
  /recordGameChatMessage/,
  'website chat must not archive a message before shared AntiFlood accepts it'
);
assert.match(
  botSource,
  /async function deliverGameChatMessageToDiscord[\s\S]*recordGameChatMessage\(username, message, \{[\s\S]*messageCount: isSummary \? 0 : 1,[\s\S]*visible: true[\s\S]*!DISCORD_CHAT_CHANNEL_ID[\s\S]*return true;/,
  'flood summaries must remain visible without double-counting individually archived messages'
);
assert.match(
  botSource,
  /onSuppressed: \(\{ username, message, reason, isSummary \}\) => \{[\s\S]*if \(isSummary\) return;[\s\S]*const isFlood = reason === 'duplicate-message';[\s\S]*recordGameChatMessage\(username, message, \{ visible: !isFlood \}\)/,
  'every suppressed player message stays archived; only repeated messages are hidden as flood, a Discord delivery jam keeps them visible'
);
assert.match(
  fs.readFileSync(path.join(__dirname, '..', 'discord', 'chat-forward-queue.js'), 'utf8'),
  /reason: 'stale',\s*isSummary: Boolean\(item\.isSummary\)/,
  'a late flood summary must be told apart from a late chat line'
);
assert.match(
  botSource,
  /const isIgnoredPlayer = !isSelfMessage[\s\S]*setTimeout\(async \(\) => \{[\s\S]*if \(isIgnoredPlayer[\s\S]*?\) \{[\s\S]*recordGameChatMessage\(safeUsername, cleanMessage, \{ visible: false \}\);[\s\S]*return;[\s\S]*sendGameChatMessageToDiscord/,
  'ignored player messages must be archived as hidden rows without entering the Discord delivery queue'
);
assert.match(botSource, /const isSystemMessage = isMinecraftSystemUsername\(username\);[\s\S]*if \(isSummary && isSystemMessage\) return true;[\s\S]*recordGameChatMessage/,
  'server flood summaries must be rejected before database and Discord delivery');
assert.match(serverSource, /SUM\(messages\.message_count\)::bigint AS count/,
  'Top Chatters must weigh rows by their message count');
const playerProfileSource = serverSource.match(/async function getPlayerProfile[\s\S]*?const ADMIN_PLAYER_EDITABLE_FIELDS/)?.[0] || '';
assert.ok(
  playerProfileSource.includes("AND message !~ '^Skipped [0-9]+ (message|messages) due to chat flooding\\\\.$'"),
  'player history must exclude synthetic flood notices'
);
const playerHistoryQuery = playerProfileSource.match(/SELECT id, message, created_at, is_visible[\s\S]*?LIMIT \$4/)?.[0] || '';
assert.match(playerHistoryQuery, /AND \(\$\{publicOnly \? 'is_visible = TRUE' : 'TRUE'\}\)/,
  'only the public player page may hide archived messages that are hidden from public chat');
assert.doesNotMatch(
  playerHistoryQuery.replace(/\$\{publicOnly \? 'is_visible = TRUE' : 'TRUE'\}/g, ''),
  /is_visible = TRUE/,
  'player history must include hidden messages from ignored players'
);
assert.match(
  serverSource,
  /SELECT id, message, created_at, is_visible[\s\S]*isVisible: Boolean\(row\.is_visible\)/,
  'player history must tell the UI which archived messages are hidden from public chat'
);
assert.match(
  appSource,
  /message\.isVisible === false \? ' is-hidden'[\s\S]*Hidden from public chat[\s\S]*chat-hidden-badge">Hidden/,
  'hidden ignored-player messages must remain readable in profiles without linking to public chat context'
);
assert.match(serverSource, /type: isFloodProtectionNotice\(row\.message\)[\s\S]*\? 'flood'[\s\S]*isMinecraftSystemUsername\(row\.username\) \? 'server' : 'chat'/,
  'the chat API must classify flood and server rows as system notices');
assert.match(appSource, /const isFloodNotice = message\.type === 'flood'[\s\S]*const isServerNotice = message\.type === 'server'[\s\S]*chat-notice-/,
  'the dashboard must render flood and server rows without player message controls');
assert.match(stylesSource, /\.chat-message\.chat-notice-flood[\s\S]*--notice-accent/,
  'flood notices must have a distinct visual treatment');
assert.match(botSource, /isMinecraftSystemUsername\(username\)[\s\S]*scheduleGameChatForward\('SERVER', message, source\)/,
  'SERVER chat events must leave the player-message branch before player processing');
assert.match(botSource, /bypassFloodProtection: isMinecraftSystemUsername\(safeUsername\)/,
  'server messages must bypass player flood limits in the shared forward queue');
assert.match(serverSource, /if \(isMinecraftSystemUsername\(username\)\)[\s\S]*Player not found/,
  'system senders must not resolve to virtual player profiles');
assert.match(serverSource, /LOWER\(username\) NOT IN \('server', 'console'\)/,
  'server announcements must not contribute to player chat statistics');
assert.match(serverSource, /WHERE is_visible = TRUE[\s\S]*AND NOT \([\s\S]*LOWER\(username\) IN \('server', 'console'\)[\s\S]*Skipped \[0-9\]\+/,
  'the chat API must defensively exclude legacy SERVER flood summaries');
assert.match(
  botSource,
  /const playerInfoRefresh = await preparePlayerInfoRefresh\(payload, cleanMessage\);[\s\S]*const commandSender = playerInfoRefresh[\s\S]*?bot\.username \|\| 'WheatMagnate'[\s\S]*?isCommand \? commandSender/,
  'profile metric refresh commands must be displayed and archived as Minecraft bot messages'
);
assert.match(
  botSource,
  /async function reconcileObservedJoinDate[\s\S]*?SELECT \$1::text, \$2::uuid, \$3::timestamptz[\s\S]*?LOWER\(\$1::text\)/,
  'observed join-date reconciliation must explicitly type PostgreSQL parameters'
);
assert.match(
  botSource,
  /async function reconcileObservedLastSeen[\s\S]*ensureMinecraftProfileIdentity\(safeUsername, \{ source:'!seen import' \}\)[\s\S]*INSERT INTO player_activity \(username,player_uuid,last_seen,is_online\)[\s\S]*WHERE player_activity\.last_seen IS NULL/,
  'observed !seen responses must attach a resolved UUID while preserving the non-overwriting Last Seen import'
);
assert.match(
  serverSource,
  /function displayGameChatMessage[\s\S]*normalizeGreenChatMessage\(value\)[\s\S]*message: displayGameChatMessage\(row\.message\)/,
  'site chat responses must use the shared safe GreenChat prefix normalizer'
);
assert.match(minecraftChatSource, /require\('\.\/site\/chat-message-normalization'\)/, 'the bot and website must share one GreenChat normalizer');
assert.match(chatNormalizationSource, /function normalizeGreenChatMessage[\s\S]*replace\(\/\^>\\s\+\//, 'GreenChat normalization must require whitespace after its marker');
assert.doesNotMatch(chatNormalizationSource, /replace\(\/\^>\\s\*\//, 'message content such as >_< must retain its leading angle bracket');
assert.match(serverSource, /date_trunc\('day', MIN\(created_at\)\)/, 'daily chat statistics must begin at the first archived message');
assert.match(serverSource, /date_trunc\('month', created_at\)/, 'monthly chat statistics must cover the archive');
assert.match(appSource, /data-player-chat-more/, 'player profile must expose older archived messages');
assert.match(appSource, /data-chat-message-id/, 'player messages must link back to their chat context');
assert.match(appSource, /function linkifyChatMessage[\s\S]*new URL[\s\S]*parsed\.protocol !== 'http:'[\s\S]*rel="noopener noreferrer"/, 'game-chat links must be protocol-checked and safely opened in a new tab');
assert.match(appSource, /chatText\.innerHTML = linkifyChatMessage\(text\)/, 'the main game-chat feed must render safe clickable links');
assert.match(appSource, /player-profile-message[\s\S]*linkifyChatMessage\(message\.message\)/, 'player chat history must render the same safe clickable links');
assert.match(appSource, /handlePlayerProfileClick[\s\S]*closest\('\.chat-link'\)[\s\S]*handleChatReplyClick[\s\S]*closest\('\.chat-link'\)/, 'clicking a chat link must not trigger profile-history or reply actions');
assert.match(stylesSource, /\.chat-link\s*\{[^}]*text-decoration:\s*underline;/s, 'clickable chat links must remain visually recognizable');
assert.match(appSource, /chatContextMessageId/, 'live refreshes must preserve historical context viewing');
assert.match(appSource, /searchGameChat/, 'the chat UI must expose archive search');
assert.match(appSource, /function loadOlderChatMessages\([\s\S]*before: String\(beforeId\)[\s\S]*if \(expectedQuery\) params\.set\('q', expectedQuery\)/,
  'scroll pagination must work for both the live archive and search results');
assert.match(appSource, /if \(keepsPlace\) restoreChatRows\(list, readRows, previousScrollTop\);\r?\n  requestAnimationFrame/,
  'the reading position must be restored before another update can run, not in the next frame');
assert.match(appSource, /fetchJson\(`\/api\/chat\?\$\{params\}`\);\r?\n    await chatScrollSettled\(\);/,
  'older messages must wait until the scrolling has stopped');
assert.match(appSource, /list\.scrollTop <= Math\.max\(120, list\.clientHeight \* 2\)[\s\S]*loadOlderChatMessages\(\)/,
  'scrolling near the top must request the next archive page');
assert.match(appSource, /function renderLiveChat\([\s\S]*mode: state\.chatInitialized \? 'mergeLatest' : 'replace'/,
  'live refreshes must retain already loaded historical pages');
assert.match(appSource, /setChatArchiveSearchOpen/, 'archive search must use a compact expandable control');
assert.match(appSource, /updateChatDateIndicator/, 'the chat must show the date of the currently visible messages');
assert.match(appSource, /state\.charts\.chatMonthly/, 'the month chart must use archive-wide monthly statistics');
assert.match(appSource, /<time class="chat-time"[\s\S]*?<div class="chat-text">\$\{linkifyChatMessage\(message\.message\)\}<\/div>/,
  'player profile messages must render their text in the shared chat text block');
assert.match(stylesSource, /\.chat-text\s*\{[^}]*min-width:\s*0;[^}]*overflow-wrap:\s*anywhere;/s,
  'long player messages must wrap without overlapping their timestamp');
assert.match(stylesSource, /Mobile composition for the permanent chat archive and player history/,
  'chat archive and player history must have a dedicated mobile composition');
assert.match(stylesSource, /\.chat-message\s*\{[^}]*grid-template-columns:\s*30px minmax\(0, 1fr\) max-content;/s,
  'mobile chat messages must keep avatar, readable message body, reply action, and time in stable columns');
assert.match(appSource, /isContinuation[\s\S]*chat-message-continuation[\s\S]*isContinuation \? '' : playerIdentity/s,
  'consecutive messages from one player must render as a group with one avatar and username');
assert.match(appSource, /function playerHeadUrl\([\s\S]*\/api\/minecraft-avatar\?username=\$\{safeUsername\}/,
  'chat avatars must use the cached fallback avatar endpoint');
assert.match(appSource, /playerIdentity\(username, 28, \{ uuid: message\.playerUuid \}\)/,
  'chat avatars must use the recorded player UUID when available');
assert.match(serverSource, /playerUuid: row\.player_uuid \|\| null/,
  'chat API must expose the recorded player UUID for stable skin resolution');
assert.match(fs.readFileSync(path.join(root, 'site', 'minecraft-avatar.js'), 'utf8'), /const cacheKey = `v\d+:\$\{identity\}:\$\{textureHash \|\| 'unknown'\}`/,
  'avatar cache must not reuse an image after the player skin texture changes');
assert.match(appSource, /function chatMessageUsernameKey\(message\) \{\s*if \(message\.type === 'activity' \|\| message\.type === 'flood' \|\| message\.type === 'server'\) return null;[\s\S]*?function chatContinuationKey[\s\S]*?chatMessageUsernameKey\(previous\)/,
  'join, leave, flood, and server notices must end the current player message group');
assert.match(stylesSource, /\.chat-message\.chat-activity\s*\{[^}]*grid-template-columns:\s*minmax\(0, max-content\) max-content;/s,
  'mobile join and leave events must use their own compact status-row layout');
assert.match(appSource, /chat-activity-\$\{activityKind\}/,
  'join and leave events must expose distinct visual states');
assert.match(appSource, /const player = event\.target\.closest\('\[data-player\]'\);[\s\S]*if \(player\) \{[\s\S]*state\.chatPlayerTap[\s\S]*return;/,
  'tapping a player avatar must not first activate the message reply action');
assert.match(appSource, /function handleChatPlayerPointerEnd\(event\)[\s\S]*openPlayerProfile\(tap\.username\)/,
  'a mobile avatar tap must open the player profile directly on pointerup');
assert.match(appSource, /Math\.hypot\(event\.clientX - tap\.startX, event\.clientY - tap\.startY\) > 10/,
  'scrolling from an avatar must not be mistaken for a profile tap');
assert.match(appSource, /chatPlayerClickSuppression[\s\S]*player\.closest\('#chatList'\)/,
  'the synthetic click following a mobile avatar tap must not open the profile twice');
assert.match(appSource, /const step = total > 48 \? 6 : total > 24 \? 3 : total > 12 \? 2 : 1/,
  'chart timestamps must use a readable label interval for shorter mobile series');
assert.match(appSource, /if \(lastIndex - index < step\) return '';/,
  'the final chart timestamp must not overlap the preceding interval label');
assert.match(appSource, /fitWidth: range !== 'hours'[\s\S]*axisLabel: item => tpsAxisLabel\(item, range, span\.milliseconds\)/,
  'hourly TPS must scroll while broader ranges fit into one responsive overview');
assert.match(appSource, /function compactLineSeries[\s\S]*minValue: Math\.min[\s\S]*maxValue: Math\.max/,
  'dense TPS history must preserve low and high values while reducing draw work');
assert.match(appSource, /function chartAxisLabelFitsViewport[\s\S]*stickyAxisClearance = 64[\s\S]*visibleRight - edgeClearance/,
  'chart labels hidden behind the sticky axis or viewport edge must not be drawn');
assert.match(appSource, /player-profile-message[\s\S]*chat-message-head[\s\S]*chat-message-name/,
  'player profile history must use the same message header as game chat');
assert.match(
  appSource,
  /function formatFullDateTime\(value\)[\s\S]*year: 'numeric'[\s\S]*timeZone: state\.accountTimezone[\s\S]*formatPlayerProfileChatTimestamp\(message\.createdAt\)/,
  'Recent Chat must show each message date and time in the selected account timezone'
);
assert.match(stylesSource, /Profile history mirrors the live chat HUD[\s\S]*player-profile-message:hover,[\s\S]*player-profile-message:focus-visible/,
  'player profile messages must share the chat hover treatment');
assert.match(appSource, /updateChatDateIndicator\(\{ show: true \}\)/,
  'the date indicator must be revealed by chat scrolling');
assert.match(stylesSource, /\.chat-date-indicator\.visible\s*\{[^}]*opacity:\s*1;/s,
  'the date indicator must fade into view while scrolling');
assert.match(stylesSource, /\.chat-panel\.chat-search-open > \.panel-head > div:first-child\s*\{[^}]*opacity:\s*0;/s,
  'the chat heading must fade away while archive search expands');
assert.ok(Number(indexSource.match(/styles\.css\?v=(\d+)/)?.[1]) >= 246, 'the updated mobile layout must use a fresh stylesheet URL');
assert.ok(Number(indexSource.match(/app\.js\?v=(\d+)/)?.[1]) >= 255, 'the updated dashboard behavior must use a fresh script URL');
assert.ok(Number(serviceWorkerSource.match(/CACHE_VERSION = '(\d+)'/)?.[1]) >= 272, 'the app shell cache must be replaced after dashboard behavior changes');
assert.match(serviceWorkerSource, /fallbackPath[\s\S]*?'\/request\.html'/, 'resource requests must have their own navigation fallback');
assert.match(stylesSource, /\.chat-message\s*\{[^}]*flex:\s*0 0 auto;/s,
  'chat cards must retain their natural height inside the scrolling flex list');
assert.doesNotMatch(serviceWorkerSource, /return cached \|\| fresh/, 'UI assets must not prefer stale cached responses');
assert.match(
  botSource,
  /function resolvePublicChatEnvelope\([\s\S]*if \(jsonMessage\)[\s\S]*parseRawPublicChatLine\(candidate\)[\s\S]*if \(parsed\?\.username && parsed\?\.message\) return parsed;[\s\S]*return fallback;/,
  'the rendered Minecraft chat envelope must determine the sender when it is available'
);
assert.doesNotMatch(
  botSource,
  /COMMAND_RESPONSE_|recentCommandBotResponses|rawChatTraceUntil|armSeenCommandResponseCapture|rememberCommandBotResponse|isTruncatedCommandBotResponse/i,
  'chat handling must not contain command-bot-specific attribution or tracing workarounds'
);
assert.match(
  botSource,
  /const handleMinecraftPlayerChat = async[\s\S]*(?:bot\.|\b)on\('chat', handleMinecraftPlayerChat\)/,
  'standard chat and component-only GreenChat must share one player-message handler'
);
assert.match(
  botSource,
  /analyzeMinecraftChatComponent\(message,[\s\S]*componentChat\.isGreenChat[\s\S]*handleMinecraftPlayerChat\([\s\S]*source: 'mineflayer-message-greenchat'/,
  'GreenChat must be recovered from structured message components and enter the shared pipeline'
);
assert.match(
  botSource,
  /handledGreenChatComponents\.has\(jsonMessage\)[\s\S]*handledGreenChatComponents\.mark\(message\)[\s\S]*handledGreenChatComponents\.has\(originalMessage\)/,
  'chat and messagestr echoes of a classified GreenChat must be rejected by exact ChatMessage identity'
);
assert.doesNotMatch(
  botSource,
  /recentGreenComponentMessages|greenComponentMessageKey|rememberGreenComponentMessage|consumeGreenComponentMessage/,
  'GreenChat event exclusion must not rely on text keys or timeout windows'
);
assert.match(
  botSource,
  /duplicate && duplicate\.source !== source && nowTs - duplicate\.timestamp < 1_500/,
  'chat and message events for the same player message must collapse before Discord delivery'
);
const discordCommandBranch = botSource.match(
  /if \(gameText\.startsWith\('\/'\) \|\| gameText\.startsWith\('!'\)\) \{[\s\S]*?\n\s*\} else \{/
)?.[0] || '';
assert.match(
  discordCommandBranch,
  /recordGameChatMessage\(username, gameText\)/,
  'Discord-to-Minecraft commands must still be written to the chat archive'
);
assert.doesNotMatch(
  discordCommandBranch,
  /sendGameChatMessageToDiscord/,
  'Discord-to-Minecraft commands must not create a second Discord bridge message before confirmation'
);
assert.match(
  botSource,
  /isKnownOnlinePlayer[\s\S]*isSignedPlayerChat[\s\S]*if \(!isKnownOnlinePlayer && !isSignedPlayerChat\) \{\s*return false;/,
  'player-shaped system text must require a signed chat position or a currently known player'
);
assert.doesNotMatch(botSource, /\[MC CHAT DEBUG\]/, 'temporary Minecraft chat diagnostics must be removed');
assert.doesNotMatch(botSource, /\[MC->DISCORD TRACE\]/, 'temporary Discord bridge traces must be removed');
assert.doesNotMatch(botSource, /\[MC->DISCORD SEND\]/, 'temporary final Discord send traces must be removed');
assert.match(
  botSource,
  /isPrivateMinecraftChatComponent\(message,[\s\S]*handledPrivateChatComponents\.mark\(message\);[\s\S]*return;/,
  'structured whispers must be rejected before component GreenChat classification'
);
assert.match(
  botSource,
  /handledPrivateChatComponents\.has\(originalMessage\)[\s\S]*isPrivateMinecraftChatLine\(message\)[\s\S]*forwardRawPublicChatText/,
  'messagestr whisper echoes must be rejected before the public text parser'
);
assert.match(
  botSource,
  /isPrivateMinecraftChatLine\(`\$\{safeUsername\} > \$\{cleanMessage\}`\)[\s\S]*Suppressed private-message-shaped public envelope/,
  'malformed whisper envelopes must be rejected at the final public forwarding boundary'
);

console.log('Chat archive tests passed.');
