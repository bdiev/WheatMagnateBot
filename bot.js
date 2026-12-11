require('dotenv').config();
const fs = require('fs');
const path = require('path');
const crypto = require('node:crypto');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, StringSelectMenuBuilder, StringSelectMenuOptionBuilder, ChannelType, PermissionsBitField, MessageFlags, InteractionContextType, SlashCommandBuilder, ActivityType } = require('discord.js');
const { pathfinder } = require('mineflayer-pathfinder');
const { createDiscordClient, saveStatusMessageId, loadStatusMessageId } = require('./discord');
const {
  DEFAULT_PLAYTIME_LOOKUP_CHANNEL_ID,
  DEFAULT_PLAYTIME_LOOKUP_BOT_NAME,
  createDiscordPlaytimeImport,
  isDiscordApplicationMessage,
  isTrustedPlaytimeBot
} = require('./discord/playtime-import');
const { summarizeAggregateObsidianRows, getTpsIndicator } = require('./discord/aggregate-obsidian-status');
const {
  SERVER_STATUS_HIDDEN_TAG_KEYS,
  createServerStatusHiddenIndex,
  isServerStatusIdentityHidden
} = require('./discord/server-status-visibility');
const { DiscordChatForwardQueue, positiveInteger } = require('./discord/chat-forward-queue');
const { buildDiscordToGameEmbed, formatDiscordBridgeMessage, getChatPlayerColor } = require('./discord/chat-message-format');
const { createFloodSummaryPublisher } = require('./discord/flood-summary');
const { playerProfileUrl } = require('./discord/player-profile-link');
const { createChatAvatarLoader, createSquareAvatarLoader } = require('./discord/chat-avatar');
const loadChatAvatar = createChatAvatarLoader();
const loadSquareAvatar = createSquareAvatarLoader();
const { NEW_PLAYER_WINDOW_DAYS } = require('./site/player-new-status');
const { createPlayerSkinHistoryService } = require('./site/player-skin-history');
const { preparePlayerHeadEmojiImage } = require('./discord/player-head-image');
const { createMinecraftBot } = require('./minecraft');
const { findSafeFood, foodDisconnectReason, watchFoodDepletion } = require('./minecraft/food-safety');
const { dashedMinecraftUuid,resolveMinecraftProfile } = require('./minecraft/profile-identity');
const {
  MAX_FARM_PING_MS,
  FARM_HIGH_PING_GRACE_MS,
  FARM_PING_RECOVERY_MS,
  botPingMs,
  createFarmPingMonitor
} = require('./features/obsidianFarm/ping-protection');
const { moveInventorySlot } = require('./minecraft/inventory-slot-move');
const { parseTpsText, looksLikePlayerLine, createTpsTracker } = require('./minecraft/tps-tracker');
const {
  createDatabasePool,
  logDatabaseStatus,
  createMentionKeywordRepository,
  createPlayerActivityRepository,
  createWhitelistRepository,
  createAdminSettingsRepository,
  createSystemLogRepository
} = require('./database');
const { createPlaytimeFeature } = require('./features/playtime');
const { createPlayerPingFeature } = require('./features/playerPing');
const { createPlayerInfoObservation } = require('./features/playerInfoObservation');
const { createPlayerInfoObservationStore } = require('./features/playerInfoObservationStore');
const { createPlayerInfoFirstJoinCheck } = require('./features/playerInfoFirstJoinCheck');
const {
  createPlayerInfoBackfill,
  listReadyCommandSenders,
  pickRandomCommandSender
} = require('./features/playerInfoBackfill');
const { createWhisperFeature, isWhisperClaimEmbed } = require('./features/whisper');
const { createPearlLoaderFeature, PEARL_LOADER_ROLE } = require('./features/pearlLoader');
const { chooseObserver } = require('./features/serverObserver');
const { createFollowFeature } = require('./features/follow');
const { createStoneMiner } = require('./features/stoneMiner');
const { createTrader } = require('./features/trader');
const { createLogSwitches } = require('./features/logSwitches');
const { createKillAuraFeature } = require('./features/killAura');
const { isValidKillAuraRange, normalizeKillAuraRange } = require('./features/killAura/range');
const farm = require('./features/obsidianFarm');
const { createProtectionLeverController } = require('./features/obsidianFarm/protection-lever');
const {
  getServerRestartDateParts: getKyivDateParts,
  isRestartPreparationWindow,
  isPostRestartStartupWindow,
  isScheduledRestartConnectionEvent
} = require('./features/obsidianFarm/restart-schedule');
const { GrowingChildAI } = require('./features/growingChild');
const { sanitizePublicPhrase } = require('./features/growingChild/safety');
const { runMigrations } = require('./database/migrations');
const { createIgnoredUsersRepository } = require('./database/ignored-users');
const { isIgnoredIdentity, normalizeIgnoredUuid } = require('./database/ignored-identity');
const { normalizeWhitelistUuid, whitelistMatchSql, isWhitelistedIdentity } = require('./database/whitelist-identity');
const {
  loadManagedFarmStates,
  recordManagedObsidianMined,
  recordManagedPickaxeRetired,
  saveManagedObsidianSupplies,
  syncManagedFarmState
} = require('./database/obsidian-account-stats');
const { NotificationService } = require('./notifications');
const {
  DAILY_OBSIDIAN_REPORT_QUERY,
  buildDailyObsidianReport,
  claimDailyReportDate,
  getDailyReportChannels,
  getDailyReportSlot
} = require('./obsidian-daily-report');
const { buildPlayerMilestonePush, buildPlayerMilestones } = require('./site/player-milestones');
const { WebPushService } = require('./site/web-push');
const { GameTimePushMonitor } = require('./features/gameTimePush');
const {
  analyzeMinecraftChatComponent,
  chatComponentToString,
  createChatComponentEventGuard,
  isPrivateMinecraftChatComponent,
  isPrivateMinecraftChatText
} = require('./minecraft-chat-component');
const { AccountRepository } = require('./site/accounts/account-repository');
const { AccountRegistry } = require('./site/accounts/account-registry');
const { MinecraftBotRuntime } = require('./site/accounts/minecraft-bot-runtime');
const { BotManager } = require('./site/accounts/bot-manager');
const { BotContext } = require('./site/accounts/bot-context');
const { ensureAccountColumns } = require('./site/accounts/account-schema');
const { assertModuleAvailable } = require('./site/accounts/module-policy');
const { AuthCacheStore } = require('./site/accounts/auth-cache-store');
const { normalizeKillAuraTargets } = require('./site/kill-aura-catalog');

// Base64 utils for Node.js (btoa/atob polyfill)
const b64encode = (str) => Buffer.from(String(str), 'utf8').toString('base64');
const b64decode = (str) => Buffer.from(String(str), 'base64').toString('utf8');

const DISCORD_BOT_TOKEN = process.env.DISCORD_BOT_TOKEN;
const DISCORD_CHANNEL_ID = process.env.DISCORD_CHANNEL_ID;
const DISCORD_CHAT_CHANNEL_ID = process.env.DISCORD_CHAT_CHANNEL_ID;
const DISCORD_DM_CATEGORY_ID = process.env.DISCORD_DM_CATEGORY_ID;
const DISCORD_OWNER_ID = process.env.DISCORD_OWNER_ID || '623303738991443968';
const PLAYTIME_LOOKUP_DISCORD_CHANNEL_ID = String(
  process.env.PLAYTIME_LOOKUP_DISCORD_CHANNEL_ID || DEFAULT_PLAYTIME_LOOKUP_CHANNEL_ID
).trim();
const PLAYTIME_LOOKUP_DISCORD_BOT_ID = String(process.env.PLAYTIME_LOOKUP_DISCORD_BOT_ID || '').trim();
const PLAYTIME_LOOKUP_DISCORD_BOT_NAME = String(
  process.env.PLAYTIME_LOOKUP_DISCORD_BOT_NAME || DEFAULT_PLAYTIME_LOOKUP_BOT_NAME
).trim();
const DISCORD_CHAT_QUEUE_MAX_SIZE = positiveInteger(process.env.DISCORD_CHAT_QUEUE_MAX_SIZE, 20);
const DISCORD_CHAT_MESSAGE_MAX_AGE_MS = positiveInteger(process.env.DISCORD_CHAT_MESSAGE_MAX_AGE_MS, 15_000);
const DISCORD_CHAT_DUPLICATE_WINDOW_MS = positiveInteger(process.env.DISCORD_CHAT_DUPLICATE_WINDOW_MS, 10_000, { min: 0 });
const DISCORD_CHAT_FLOOD_SUMMARY_DELAY_MS = positiveInteger(process.env.DISCORD_CHAT_FLOOD_SUMMARY_DELAY_MS, 5_000);
const DISCORD_CHAT_FLOOD_SUMMARY_EDIT_WINDOW_MS = positiveInteger(process.env.DISCORD_CHAT_FLOOD_SUMMARY_EDIT_WINDOW_MS, 60_000, { min: 0 });
const DISCORD_CHAT_FLOOD_MIN_DUPLICATE_SUMMARY = positiveInteger(process.env.DISCORD_CHAT_FLOOD_MIN_DUPLICATE_SUMMARY, 3);
const DISCORD_CHAT_MIN_SEND_INTERVAL_MS = positiveInteger(process.env.DISCORD_CHAT_MIN_SEND_INTERVAL_MS, 250, { min: 0 });
const IGNORED_CHAT_USERNAMES = process.env.IGNORED_CHAT_USERNAMES ? process.env.IGNORED_CHAT_USERNAMES.split(',').map(u => u.trim().toLowerCase()) : [];
const GEMINI_API_KEY = String(process.env.GEMINI_API_KEY || '').trim();
function parseGeminiModelList(...values) {
  return values
    .flatMap(value => String(value || '').split(','))
    .map(model => model.trim())
    .filter(Boolean)
    .filter((model, index, models) => models.indexOf(model) === index);
}

const GEMINI_MODELS = parseGeminiModelList(
  process.env.GEMINI_MODELS,
  process.env.GEMINI_MODEL,
  process.env.GEMINI_FALLBACK_MODEL,
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-3.1-flash-lite',
  'gemini-3.5-flash'
);
const GEMINI_MODEL = GEMINI_MODELS[0] || 'gemini-2.5-flash-lite';
const WM_COMMAND_COOLDOWN_MS = 20_000;
const WM_MAX_QUESTION_LENGTH = 300;
const WM_MAX_RESPONSE_LENGTH = 900;
const WM_MAX_OUTPUT_TOKENS = 300;
const WM_CHAT_CHUNK_LENGTH = 190;
const MINECRAFT_PRIVATE_MESSAGE_LENGTH = 180;
const RECONNECT_INTERVAL_MS = 15_000;
const MINECRAFT_CONNECT_TIMEOUT_MS = 20_000;
const MINECRAFT_KEEP_ALIVE_TIMEOUT_MS = positiveInteger(
  process.env.MINECRAFT_KEEP_ALIVE_TIMEOUT_MS,
  60_000,
  { min: 30_000 }
);
const SHUTDOWN_FARM_SETTLE_MS = 3_000;
const MINECRAFT_PROFILES_FOLDER = path.resolve(process.env.MINECRAFT_PROFILES_FOLDER || path.join('data', 'auth-cache'));
const DEFAULT_ACCOUNT_ID = '00000000-0000-4000-8000-000000000001';
const COMMAND_WORKER_ID = `legacy:${process.pid}:${require('node:crypto').randomUUID()}`;
const BOT_COMMAND_EXECUTION_TIMEOUT_MS = 40_000;
let botCommandWorkerRunning = false;
// Leases last 45 s, so expired ones only need to be released every few
// seconds; the claim query itself still runs on every one-second tick.
const COMMAND_LEASE_RECOVERY_INTERVAL_MS = 15_000;
const commandLeaseRecoveryAt = new Map();
function commandLeaseRecoveryDue(scope) {
  const now = Date.now();
  if (now - (commandLeaseRecoveryAt.get(scope) || 0) < COMMAND_LEASE_RECOVERY_INTERVAL_MS) return false;
  commandLeaseRecoveryAt.set(scope, now);
  return true;
}
const configuredBotStartDelayMs = Number(process.env.BOT_START_DELAY_MS);
const configuredBotStartJitterMs = Number(process.env.BOT_START_JITTER_MS);
const BOT_START_DELAY_MS = Number.isFinite(configuredBotStartDelayMs) && configuredBotStartDelayMs >= 0
  ? configuredBotStartDelayMs
  : 10_000;
const BOT_START_JITTER_MS = Number.isFinite(configuredBotStartJitterMs) && configuredBotStartJitterMs >= 0
  ? configuredBotStartJitterMs
  : 3_000;
let multiAccountRegistry = null;
let multiBotManager = null;
let pearlLoaderFeature = null;
let pearlChamberScanInterval = null;
const PEARL_CHAMBER_SCAN_INTERVAL_MS = 60_000;
// A player who just joined is still loading in; the empty-chamber reminder waits
const PEARL_EMPTY_REMINDER_DELAY_MS = 10_000;
let discordActiveAccountId = DEFAULT_ACCOUNT_ID;
const BOT_PUBLIC_CHAT_STATUS_FILE = path.resolve('data', 'bot_public_chat_status.json');
const BOT_CHAT_STATUS_EMOJIS_FILE = path.resolve('data', 'bot_chat_status_emojis.json');
const PLAYER_HEAD_EMOJIS_FILE = path.resolve('data', 'player_head_emojis.json');
const PLAYER_HEAD_SKIN_HASHES_FILE = path.resolve('data', 'player_head_skin_hashes.json');
const PLAYER_HEAD_EMOJI_REDRAWS_FILE = path.resolve('data', 'player_head_emoji_redraws.json');
// Players in a row whose heads couldn't be fetched from any source before a synchronization
// run gives up until the next one
const PLAYER_HEAD_SYNC_MAX_CONSECUTIVE_FAILURES = 5;
const PLAYER_HEAD_SKIN_SYNC_INTERVAL_MS = Math.max(
  5 * 60_000,
  Number(process.env.PLAYER_HEAD_SKIN_SYNC_INTERVAL_MS) || 30 * 60_000
);
const REQUESTED_PLAYER_HEAD_EMOJI_REDRAWS = Object.freeze([
  { username: 'ObbyMagnate', version: 2, imageSize: 360 }
]);
const OBSIDIAN_STATS_MESSAGES_FILE = path.resolve('data', 'obsidian_stats_messages.json');
const OBSIDIAN_FARM_DEBUG_LOG_FILE = path.resolve('obsidian_farm_debug.log');
const OBSIDIAN_STATS_UPDATE_INTERVAL_MS = 30_000;
// Unchanged statistics are still re-sent this often, so the footer time
// shows the panel is alive.
const OBSIDIAN_STATS_MAX_SKIP_MS = 5 * 60_000;
const OBSIDIAN_STATS_WATCHDOG_INTERVAL_MS = 5 * 60_000;
const DISCORD_ATTACHMENT_SAFE_LIMIT_BYTES = 24 * 1024 * 1024;

console.log(
  `[Gemini] ${GEMINI_API_KEY ? 'Configured' : 'Disabled: GEMINI_API_KEY is missing'}; ` +
  `models=${GEMINI_MODELS.join(', ')}; fetch=${typeof fetch}`
);
const STATUS_EMOJIS = {
  axolotlBucket: '<:Axolotl_Bucket:1519794666860449812>',
  connected: '<:Confirm:1519301205346619392>',
  serverPing: '<:Server_Ping_5:1519367779155968080>',
  serverPinging: '<:Server_Pinging_3:1521526226055987300>',
  serverUnreachable: '<:Server_Unreachable:1519385218824278066>',
  update: '<:Update:1519384987139575990>',
  map: '<:Map:1519384986330071050>',
  players: '<:Player_Head:1519301212367884348>',
  nearby: '<:Compass_03:1519302276651548692>',
  tps: '<:Repeater:1519301215282794526>',
  food: '<:Food_Full:1519301206457978920>',
  health: '<:Heart_Full:1519301207493968082>',
  whitelist: '<:Writable_Book:1519301216675430541>',
  obsidian: '<:Obsidian:1519367777691898079>',
  pause: '<:Map_X:1519305980263796767>',
  resume: '<:Confirm:1519301205346619392>',
  seen: '<:Spyglass:1519309308855189626>',
  playtime: '<:Clock:1519301203966824491>',
  mentions: '<:Bell:1519301202754535424>',
  drop: '<:pink_bundle:1519309307596767373>',
  chatSettings: '<:Crafting_Table:1519309305558601900>'
};
const STATUS_BUTTON_EMOJIS = {
  pause: { name: 'Map_X', id: '1519305980263796767' },
  resume: { name: 'Confirm', id: '1519301205346619392' },
  players: { name: 'Player_Head', id: '1519301212367884348' },
  seen: { name: 'Spyglass', id: '1519309308855189626' },
  playtime: { name: 'Clock', id: '1519301203966824491' },
  mentions: { name: 'Bell', id: '1519301202754535424' },
  drop: { name: 'pink_bundle', id: '1519309307596767373' },
  whitelist: { name: 'Writable_Book', id: '1519301216675430541' },
  chatSettings: { name: 'Crafting_Table', id: '1519309305558601900' },
  obsidian: { name: 'Obsidian', id: '1519367777691898079' }
};
const UI_BUTTON_EMOJIS = {
  arrowRightCurved: { name: 'Arrow_Right_Curved', id: '1519567352432300154' },
  arrowLeftCurved: { name: 'Arrow_Left_Curved', id: '1519567351442440343' },
  jellieCatBaby: { name: 'Jellie_Cat_Baby', id: '1519567349035040939' },
  commandBlock: { name: 'Command_Block', id: '1519567348259094560' },
  redstone: { name: 'Redstone', id: '1519569071442493561' },
  blindness: { name: 'Blindness', id: '1519569073862738000' },
  shears: { name: 'Shears', id: '1519760020659634309' },
  cat: { name: 'Cat', id: '1519760017614573809' },
  beacon: { name: 'Beacon', id: '1519760012715491460' },
  enchantingTable: { name: 'Enchanting_Table', id: '1519760011495084192' },
  witherSkeletonSkull: { name: 'Wither_Skeleton_Skull', id: '1519760008382910606' },
  haste: { name: 'Haste', id: '1519760002267742380' },
  slowFalling: { name: 'Slow_Falling', id: '1519760003316060160' },
  bookBlack: { name: 'Book_Black', id: '1519760004943577239' },
  bookOrange: { name: 'Book_Orange', id: '1519760006029902044' },
  bookYellow: { name: 'Book_Yellow', id: '1519760007107969114' }
};
const NETHER_STAR_EMOJI = '<:Nether_Star:1519569072809836584>';
const ADMIN_PANEL_BOT_NAME = 'WheatMagnate';
const BOT_CHAT_STATUS_EMOJI_FALLBACK = [
  '<:End_Crystal:1519954272282873877>',
  '<:Bee_Angry:1519954270865326132>',
  '<:Allay:1519954269665624064>',
  '<:Calico_Cat_Baby:1519954268172456057>',
  '<:Parrot_Gray:1519954266620559481>',
  '<:Turtle:1519954265706070147>',
  '<:Axolotl_Bucket:1519794666860449812>',
  '<:Red_Mushroom:1519760022471577742>',
  '<:Red_Tulip:1519760019430572202>',
  '<:Rabbit_Salt_Pepper:1519760016175923251>',
  '<:Creeper_Head:1519760015097987102>',
  '<:Cat:1519760017614573809>',
  '<:Carved_Pumpkin:1519760013902614752>',
  '<:Wither_Skeleton_Skull:1519760008382910606>',
  '<:Jellie_Cat_Baby:1519567349035040939>',
  '<:Elytra:1519963167302746162>'
];
const BOT_CHAT_STATUS_EMOJIS = loadBotChatStatusEmojis();
const FARM_EMOJIS = {
  waterBucket: '<:Water_Bucket:1519367780804071608>',
  obsidian: '<:Obsidian:1519367777691898079>',
  lavaBucket: '<:Lava_Bucket:1519367776488259715>',
  diamondPickaxe: '<:Diamond_Pickaxe:1519367775024447498>',
  netheritePickaxe: '<:Netherite_Pickaxe:1519301211000541224>',
  cauldron: '<:Cauldron:1519367773539668038>',
  bucket: '<:Bucket:1519367771777929326>',
  barrel: '<:Barrel:1519371578666913963>',
  chest: '<:Chest:1519371577131798649>',
  lever: '<:Lever:1519371575604940830>',
  shulkerClosed: '<:Shulker_Closed:1519371574296318162>'
};
const FOOD_EMOJIS = {
  golden_carrot: '<:Golden_Carrot:1519367418953207829>',
  golden_apple: '<:Golden_Apple:1519367417980260412>',
  cooked_porkchop: '<:Cooked_Porkchop:1519367415283322950>',
  cooked_beef: '<:Cooked_Beef:1519367413903261777>',
  steak: '<:Cooked_Beef:1519367413903261777>',
  carrot: '<:Carrot:1519367413026783263>',
  bread: '<:Bread:1519367410904469664>',
  baked_potato: '<:Baked_Potato:1519367409658495146>',
  apple: '<:Apple:1519367408073314365>'
};
const ITEM_EMOJIS = {
  ...FOOD_EMOJIS,
  red_mushroom: '<:Red_Mushroom:1519760022471577742>',
  shears: '<:Shears:1519760020659634309>',
  red_tulip: '<:Red_Tulip:1519760019430572202>',
  cat_spawn_egg: '<:Cat:1519760017614573809>',
  rabbit: '<:Rabbit_Salt_Pepper:1519760016175923251>',
  cooked_rabbit: '<:Rabbit_Salt_Pepper:1519760016175923251>',
  rabbit_stew: '<:Rabbit_Salt_Pepper:1519760016175923251>',
  creeper_head: '<:Creeper_Head:1519760015097987102>',
  carved_pumpkin: '<:Carved_Pumpkin:1519760013902614752>',
  pumpkin: '<:Carved_Pumpkin:1519760013902614752>',
  beacon: '<:Beacon:1519760012715491460>',
  enchanting_table: '<:Enchanting_Table:1519760011495084192>',
  wither_skeleton_skull: '<:Wither_Skeleton_Skull:1519760008382910606>',
  book: '<:Book_Yellow:1519760007107969114>',
  writable_book: '<:Book_Orange:1519760006029902044>',
  written_book: '<:Book_Orange:1519760006029902044>',
  enchanted_book: '<:Book_Black:1519760004943577239>',
  knowledge_book: '<:Book_Black:1519760004943577239>',
  water_bucket: FARM_EMOJIS.waterBucket,
  lava_bucket: FARM_EMOJIS.lavaBucket,
  bucket: FARM_EMOJIS.bucket,
  obsidian: FARM_EMOJIS.obsidian,
  diamond_pickaxe: FARM_EMOJIS.diamondPickaxe,
  netherite_pickaxe: FARM_EMOJIS.netheritePickaxe,
  cauldron: FARM_EMOJIS.cauldron,
  barrel: FARM_EMOJIS.barrel,
  chest: FARM_EMOJIS.chest,
  trapped_chest: FARM_EMOJIS.chest,
  lever: FARM_EMOJIS.lever,
  shulker_box: FARM_EMOJIS.shulkerClosed,
  totem_of_undying: '<:Totem_Of_Undying:1519380252583923932>',
  firework_rocket: '<:Firework_Rocket:1519380253649408046>'
};
const PLAYER_HEAD_EMOJIS = new Map([
  ['callmecason', '<:CallMeCason:1534665595826471032>'],
  ['wheatmagnate', '<:WheatMagnate:1519314847073046568>'],
  ['wheatemperor', '<:wheatemperor:1519314845151789197>'],
  ['vendell', '<:Vendell:1519314843545501726>'],
  ['twistedinsane', '<:TWISTEDINSANE:1519314842467696820><:ender_dragon_spawn_egg:1522245100351127723>'],
  ['tckrtxa', '<:tckrtxa:1519314840982782092>'],
  ['robo_hbr', '<:Robo_HBr:1519314839586078790>'],
  ['recreational_pot', '<:Recreational_Pot:1519314837996568697>'],
  ['piff_chiefington', '<:Piff_chiefington:1519314837107245156>'],
  ['ninjaoversurge', '<:NinjaOverSurge:1519314835781849168>'],
  ['namy_mcnameface', '<:Namy_McNameface:1519314834414633030>'],
  ['mrautofish', '<:MrAutoFish:1519314833152147596>'],
  ['me_is_gt', '<:ME_IS_GT:1519314831943929907>'],
  ['lontony', '<:Lontony:1519314830899679303>'],
  ['llednev', '<:lledneV:1519314829586862152>'],
  ['karatecheese', '<:KarateCheese:1519314825170124830>'],
  ['john200410', '<:John200410:1520294986137075833>'],
  ['kittr', '<:kittr:1519314827019944046>'],
  ['liketinos2341', '<:liketinos2341:1519314828001542356>'],
  ['itzrubyy', '<:ItzRubyy:1519314823790461000>'],
  ['hugoash', '<:HugoAsh:1519314822569656451>'],
  ['h4ywire', '<:H4YWiRE:1519571949947195565>'],
  ['gibsinnep', '<:GIBSINNEP:1519314821370216551>'],
  ['funkygamer26', '<:FunkyGamer26:1519314820401205410>'],
  ['deireide', '<:Deireide:1519314819034120292>'],
  ['chief_piffington', '<:chief_piffington:1519314816236261516>'],
  ['christianfemboy', '<:ChristianFemboy:1519314817771638834>'],
  ['catsfish', '<:CatsFish:1519314815011782666>'],
  ['c03packetplayer', '<:C03PacketPlayer:1520293801342537888>'],
  ['bulbax', '<:bulbax:1519314813686255726>'],
  ['bulbalt', '<:bulbalt:1519314812192952451>'],
  ['bublax', '<:bublax:1519314811513733160>'],
  ['blubax', '<:blubax:1519314810481676338>'],
  ['blabux', '<:blabux:1519314809479368876>'],
  ['beetroot_bot', '<:Beetroot_Bot:1519314808455958628>'],
  ['bdiev_', '<:bdiev_:1519314806992142457>'],
  ['balbux', '<:balbux:1519314805729525843>'],
  ['alphaneon', '<:AlphaNeon:1534365906766004314>'],
  ['9pus', '<:9pus:1519314804224036874>'],
  ['7pus', '<:7pus:1519314802772545688>'],
  ['1amfero1', '<:1Amfero1:1519314801287762101>'],
  ['0x003a47d4', '<:0x003A47D4:1519314799647916162>']
]);
const PLAYER_HEAD_SKIN_HASHES = new Map();
const pendingPlayerHeadEmojiImports = new Set();
const failedPlayerHeadEmojiImports = new Set();
const playerHeadEmojiOperationChains = new Map();
let playerHeadEmojiSyncPromise = null;

loadPlayerHeadEmojiCache();
loadPlayerHeadSkinHashes();

function getPlayerHeadEmoji(username) {
  const key = normalizePlayerHeadUsername(username);
  const isWhitelisted = ignoredUsernames.some(name => normalizePlayerHeadUsername(name) === key);
  if (!isWhitelisted) return STATUS_EMOJIS.players;

  const emoji = PLAYER_HEAD_EMOJIS.get(key);
  if (emoji) return emoji;

  queuePlayerHeadEmojiImport(username);
  return STATUS_EMOJIS.players;
}

function normalizePlayerHeadUsername(username) {
  return String(username || '').trim().toLowerCase();
}

function getDiscordEmojiNameForPlayer(username) {
  const cleaned = String(username || 'player')
    .trim()
    .replace(/[^A-Za-z0-9_]/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  if (cleaned.length >= 2) return cleaned;
  return `p_${cleaned || 'head'}`.slice(0, 32);
}

function loadPlayerHeadEmojiCache() {
  try {
    if (!fs.existsSync(PLAYER_HEAD_EMOJIS_FILE)) return;
    const parsed = JSON.parse(fs.readFileSync(PLAYER_HEAD_EMOJIS_FILE, 'utf8'));
    const entries = Array.isArray(parsed) ? parsed : Object.entries(parsed || {});
    // Once a cache exists it is authoritative. This preserves removals across
    // restarts instead of restoring deleted legacy entries from the seed map.
    PLAYER_HEAD_EMOJIS.clear();
    for (const [username, emoji] of entries) {
      const key = normalizePlayerHeadUsername(username);
      const value = String(emoji || '').trim();
      if (
        key &&
        /^<a?:[A-Za-z0-9_]+:\d+>$/.test(value)
      ) {
        PLAYER_HEAD_EMOJIS.set(key, value);
      }
    }
  } catch (err) {
    console.error('[PlayerHeads] Failed to load emoji cache:', err.message);
  }
}

function loadPlayerHeadSkinHashes() {
  try {
    if (!fs.existsSync(PLAYER_HEAD_SKIN_HASHES_FILE)) return;
    const parsed = JSON.parse(fs.readFileSync(PLAYER_HEAD_SKIN_HASHES_FILE, 'utf8'));
    for (const [username, hash] of Object.entries(parsed || {})) {
      const key = normalizePlayerHeadUsername(username);
      const value = String(hash || '').trim().toLowerCase();
      if (key && /^[0-9a-f]{64}$/.test(value)) PLAYER_HEAD_SKIN_HASHES.set(key, value);
    }
  } catch (err) {
    console.error('[PlayerHeads] Failed to load skin hash cache:', err.message);
  }
}

function savePlayerHeadSkinHashes() {
  try {
    fs.mkdirSync(path.dirname(PLAYER_HEAD_SKIN_HASHES_FILE), { recursive: true });
    const sorted = [...PLAYER_HEAD_SKIN_HASHES.entries()]
      .sort(([a], [b]) => a.localeCompare(b));
    fs.writeFileSync(PLAYER_HEAD_SKIN_HASHES_FILE, JSON.stringify(Object.fromEntries(sorted), null, 2));
  } catch (err) {
    console.error('[PlayerHeads] Failed to save skin hash cache:', err.message);
  }
}

function savePlayerHeadEmojiCache() {
  try {
    fs.mkdirSync(path.dirname(PLAYER_HEAD_EMOJIS_FILE), { recursive: true });
    const sorted = [...PLAYER_HEAD_EMOJIS.entries()]
      .sort(([a], [b]) => a.localeCompare(b));
    fs.writeFileSync(PLAYER_HEAD_EMOJIS_FILE, JSON.stringify(Object.fromEntries(sorted), null, 2));
  } catch (err) {
    console.error('[PlayerHeads] Failed to save emoji cache:', err.message);
  }
}

function queuePlayerHeadEmojiImport(username) {
  const safeUsername = String(username || '').trim();
  if (!/^[A-Za-z0-9_]{1,16}$/.test(safeUsername)) return;

  const key = normalizePlayerHeadUsername(safeUsername);
  const isWhitelisted = ignoredUsernames.some(name => normalizePlayerHeadUsername(name) === key);
  if (
    !key ||
    !isWhitelisted ||
    pendingPlayerHeadEmojiImports.has(key) ||
    failedPlayerHeadEmojiImports.has(key) ||
    PLAYER_HEAD_EMOJIS.has(key)
  ) return;

  pendingPlayerHeadEmojiImports.add(key);
  synchronizePlayerHeadEmoji(safeUsername)
    .catch(err => {
      failedPlayerHeadEmojiImports.add(key);
      console.warn(`[PlayerHeads] Skipping ${safeUsername} after failed import:`, err.message);
    })
    .finally(() => pendingPlayerHeadEmojiImports.delete(key));
}

async function getPlayerHeadEmojiGuild() {
  if (!DISCORD_CHANNEL_ID || !discordClient?.isReady?.()) return null;
  const channel = await discordClient.channels.fetch(DISCORD_CHANNEL_ID).catch(() => null);
  return channel?.guild || null;
}

async function getPlayerHeadApplicationEmojiManager() {
  if (!discordClient?.isReady?.()) return null;
  return discordClient.application?.emojis || null;
}

function parsePlayerHeadEmojiReference(username, value) {
  const expectedName = getDiscordEmojiNameForPlayer(username).toLowerCase();
  const matches = String(value || '').matchAll(/<a?:([A-Za-z0-9_]+):(\d+)>/g);
  for (const match of matches) {
    if (match[1].toLowerCase() === expectedName) {
      return { name: match[1], id: match[2] };
    }
  }
  return null;
}

async function fetchPlayerHeadImageBuffer(imageUrl, source) {
  const response = await fetch(imageUrl, {
    headers: {
      'User-Agent': 'WheatMagnateBot/1.0 (+https://namemc.com/)'
    },
    signal: AbortSignal.timeout(15_000)
  });
  if (!response.ok) {
    return { error: new Error(`${source} returned HTTP ${response.status}`), status: response.status };
  }

  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('image/')) {
    throw new Error(`${source} returned ${contentType || 'non-image content'}`);
  }

  const imageBuffer = Buffer.from(await response.arrayBuffer());
  if (imageBuffer.length === 0) throw new Error(`${source} returned an empty image`);
  if (imageBuffer.length > 256 * 1024) throw new Error(`${source} image is too large for an emoji`);

  return { imageBuffer };
}

const minecraftProfileIdentityRequests = new Map();

async function ensureMinecraftProfileIdentity(username, { source = 'player creation' } = {}) {
  const safeUsername = String(username || '').trim();
  if (!/^[A-Za-z0-9_]{1,16}$/.test(safeUsername) || !pool) return null;

  const key = safeUsername.toLowerCase();
  if (minecraftProfileIdentityRequests.has(key)) {
    return minecraftProfileIdentityRequests.get(key);
  }

  const request = (async () => {
    try {
      const existing = await pool.query(`
        SELECT activity.username,activity.player_uuid
        FROM player_activity activity
        WHERE activity.player_uuid IS NOT NULL
          AND (
            LOWER(activity.username)=LOWER($1)
            OR EXISTS (
              SELECT 1 FROM player_name_history history
              WHERE history.player_uuid=activity.player_uuid
                AND LOWER(history.username)=LOWER($1)
            )
          )
        LIMIT 1
      `, [safeUsername]);
      if (existing.rows[0]?.player_uuid) {
        return {
          username:existing.rows[0].username,
          uuid:String(existing.rows[0].player_uuid).toLowerCase()
        };
      }

      const onlineUuid = getOnlinePlayerUuid(safeUsername);
      const profile = onlineUuid
        ? { id:onlineUuid,name:safeUsername }
        : await resolveMinecraftProfile(safeUsername);
      const uuid = dashedMinecraftUuid(profile?.id);
      if (!uuid) return null;

      const canonicalUsername = profile?.name || safeUsername;
      await updatePlayerActivity(canonicalUsername, Boolean(onlineUuid), {
        recordEvent:false,
        uuid
      });
      return { username:canonicalUsername,uuid };
    } catch (error) {
      console.warn(`[PlayerProfiles] ${source}: could not resolve ${safeUsername}: ${error.message}`);
      return null;
    }
  })();

  minecraftProfileIdentityRequests.set(key, request);
  try {
    return await request;
  } finally {
    minecraftProfileIdentityRequests.delete(key);
  }
}

function schedulePlayerSkinHistoryRefresh(player, source = 'minecraft join') {
  const username = String(player?.username || '').trim();
  const playerUuid = dashedMinecraftUuid(player?.uuid);
  if (!username || !playerUuid) return false;
  playerSkinHistory.refreshOnce({ username,player_uuid:playerUuid }).catch(error => {
    console.warn(`[PlayerSkinHistory] ${source}: could not refresh ${username}: ${error.message}`);
  });
  return true;
}

async function backfillExistingPlayerProfiles() {
  if (!pool || backfillExistingPlayerProfiles.running) return;
  backfillExistingPlayerProfiles.running = true;
  try {
  const result = await pool.query(`
    SELECT DISTINCT ON (LOWER(username)) username
    FROM (
      SELECT username FROM player_activity WHERE player_uuid IS NULL
      UNION ALL
      SELECT w.username FROM whitelist w
      WHERE w.player_uuid IS NULL
        AND NOT EXISTS (SELECT 1 FROM player_activity pa WHERE LOWER(pa.username)=LOWER(w.username) AND pa.player_uuid IS NOT NULL)
      UNION ALL
      SELECT pt.username FROM player_playtime pt
      WHERE NOT EXISTS (SELECT 1 FROM player_activity pa WHERE LOWER(pa.username)=LOWER(pt.username) AND pa.player_uuid IS NOT NULL)
    ) candidates
    WHERE username ~ '^[A-Za-z0-9_]{1,16}$'
    ORDER BY LOWER(username), username
  `);
  if (!result.rowCount) return;

  const stats = { updated: 0, notFound: 0, errors: 0, rateLimited: 0 };
  for (const row of result.rows) {
    try {
      let profile = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          profile = await resolveMinecraftProfile(row.username);
          break;
        } catch (err) {
          if (!/HTTP 429/.test(err.message) || attempt === 2) throw err;
          stats.rateLimited += 1;
          await new Promise(resolve => setTimeout(resolve, 30_000 * (attempt + 1)));
        }
      }
      const uuid = dashedMinecraftUuid(profile?.id);
      if (uuid) {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          await client.query(`INSERT INTO player_name_history(player_uuid,username,first_seen,last_seen)
            VALUES($1::uuid,$2,NOW(),NOW()) ON CONFLICT(player_uuid,(LOWER(username)))
            DO UPDATE SET username=EXCLUDED.username,last_seen=NOW()`, [uuid, row.username]);
          await client.query(`INSERT INTO player_name_history(player_uuid,username,first_seen,last_seen)
            VALUES($1::uuid,$2,NOW(),NOW()) ON CONFLICT(player_uuid,(LOWER(username)))
            DO UPDATE SET username=EXCLUDED.username,last_seen=NOW()`, [uuid, profile.name]);
          const attached = await client.query(`UPDATE player_activity SET player_uuid=$1::uuid,username=$2
            WHERE LOWER(username)=LOWER($3) AND player_uuid IS NULL`, [uuid, profile.name, row.username]);
          if (!attached.rowCount) {
            await client.query(`INSERT INTO player_activity(username,player_uuid,registration_at,is_online)
              VALUES($1,$2::uuid,NOW(),FALSE) ON CONFLICT(LOWER(username))
              DO UPDATE SET player_uuid=COALESCE(player_activity.player_uuid,EXCLUDED.player_uuid)`, [profile.name, uuid]);
          }
          await client.query('COMMIT');
          const isObservedOnline = getOnlinePlayerUsernames().some(username =>
            username.toLowerCase() === String(profile.name || '').toLowerCase()
          );
          await updatePlayerActivity(profile.name, isObservedOnline, { recordEvent: false, uuid });
          stats.updated += 1;
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          throw err;
        } finally {
          client.release();
        }
      } else stats.notFound += 1;
    } catch (err) {
      stats.errors += 1;
      console.warn(`[PlayerProfiles] Could not resolve ${row.username}: ${err.message}`);
    }
    await new Promise(resolve => setTimeout(resolve, 750));
  }
  console.log(
    `[PlayerProfiles] Backfill complete: ${stats.updated} updated, ${stats.notFound} not found, ` +
    `${stats.errors} errors, ${stats.rateLimited} rate-limit retries (${result.rowCount} candidates).`
  );
  } finally {
    backfillExistingPlayerProfiles.running = false;
  }
}

// A source that can't be reached (network error, timeout) or refuses (HTTP errors such as
// NameMC's 429) gives its result as an error, so the next source is tried instead of the
// whole head failing.
async function tryPlayerHeadSource(imageUrl, source) {
  try {
    return await fetchPlayerHeadImageBuffer(imageUrl, source);
  } catch (error) {
    const reason = error?.cause?.code || error?.cause?.message || error?.message || String(error);
    return { error: new Error(`${source}: ${reason}`) };
  }
}

async function fetchPlayerHeadImage(username) {
  const namemcUrl = `https://render.namemc.com/skin/2d/face.png?skin=${encodeURIComponent(username)}&scale=8`;
  const namemcResult = await tryPlayerHeadSource(namemcUrl, 'NameMC');
  if (namemcResult.imageBuffer) return namemcResult;

  // NameMC failed for any reason: by name first, then by UUID if Mojang can resolve it
  const sources = [
    [`https://minotar.net/helm/${encodeURIComponent(username)}/64`, 'minotar.net'],
    [`https://mc-heads.net/avatar/${encodeURIComponent(username)}/64`, 'mc-heads.net']
  ];
  const errors = [namemcResult.error];
  for (const [url, source] of sources) {
    const result = await tryPlayerHeadSource(url, source);
    if (result.imageBuffer) return result;
    errors.push(result.error);
  }

  const profile = await resolveMinecraftProfile(username).catch(() => null);
  if (profile?.id) {
    for (const [url, source] of [
      [`https://minotar.net/helm/${profile.id}/64`, 'minotar.net'],
      [`https://mc-heads.net/avatar/${profile.id}/64`, 'mc-heads.net']
    ]) {
      const result = await tryPlayerHeadSource(url, source);
      if (result.imageBuffer) return result;
      errors.push(result.error);
    }
  }

  return { error: new Error(errors.filter(Boolean).map(error => error.message).join('; ') || 'No player head image was returned') };
}

function hashPlayerHeadImage(imageBuffer) {
  return crypto.createHash('sha256').update(imageBuffer).digest('hex');
}

function runPlayerHeadEmojiOperation(username, operation) {
  const key = normalizePlayerHeadUsername(username);
  const previous = playerHeadEmojiOperationChains.get(key) || Promise.resolve();
  const current = previous.catch(() => {}).then(operation);
  playerHeadEmojiOperationChains.set(key, current);
  current.finally(() => {
    if (playerHeadEmojiOperationChains.get(key) === current) playerHeadEmojiOperationChains.delete(key);
  }).catch(() => {});
  return current;
}

async function synchronizePlayerHeadEmoji(username, options = {}) {
  return runPlayerHeadEmojiOperation(
    username,
    () => synchronizePlayerHeadEmojiUnlocked(username, options)
  );
}

async function synchronizePlayerHeadEmojiUnlocked(username, { forceRecreate = false, applicationEmojis = null } = {}) {
  const safeUsername = String(username || '').trim();
  if (!/^[A-Za-z0-9_]{1,16}$/.test(safeUsername)) return null;

  const key = normalizePlayerHeadUsername(safeUsername);
  if (!ignoredUsernames.some(name => normalizePlayerHeadUsername(name) === key)) return null;

  const emojiManager = await getPlayerHeadApplicationEmojiManager();
  if (!emojiManager) return null;

  const emojiName = getDiscordEmojiNameForPlayer(safeUsername);
  const emojis = applicationEmojis || await emojiManager.fetch();
  let existing = emojis.find(emoji => emoji.name?.toLowerCase() === emojiName.toLowerCase());
  const cachedReference = parsePlayerHeadEmojiReference(safeUsername, PLAYER_HEAD_EMOJIS.get(key));
  if (!existing && cachedReference) existing = emojis.get?.(cachedReference.id) || null;

  const { imageBuffer, error } = await fetchPlayerHeadImage(safeUsername);
  if (!imageBuffer) throw error || new Error('No player head image was returned');
  const preparedImage = await preparePlayerHeadEmojiImage(imageBuffer);
  if (preparedImage.length > 256 * 1024) throw new Error('Prepared player head image is too large for an emoji');
  const skinHash = hashPlayerHeadImage(preparedImage);

  if (existing && !forceRecreate && PLAYER_HEAD_SKIN_HASHES.get(key) === skinHash) {
    const emojiText = `<:${existing.name}:${existing.id}>`;
    if (PLAYER_HEAD_EMOJIS.get(key) !== emojiText) {
      PLAYER_HEAD_EMOJIS.set(key, emojiText);
      savePlayerHeadEmojiCache();
    }
    return { emojiText, changed: false, skinHash };
  }

  const temporarySuffix = '_skin';
  const temporaryName = `${emojiName.slice(0, 32 - temporarySuffix.length)}${temporarySuffix}`;
  const staleTemporary = emojis.find(emoji => emoji.name?.toLowerCase() === temporaryName.toLowerCase());
  if (staleTemporary && staleTemporary.id !== existing?.id) await staleTemporary.delete().catch(() => {});

  let replacement = null;
  let oldEmojiDeleted = false;
  try {
    replacement = await emojiManager.create({
      attachment: preparedImage,
      name: existing ? temporaryName : emojiName
    });
    if (existing) {
      await existing.delete();
      oldEmojiDeleted = true;
      replacement = await replacement.setName(emojiName);
    }

    const emojiText = `<:${replacement.name}:${replacement.id}>`;
    PLAYER_HEAD_EMOJIS.set(key, emojiText);
    PLAYER_HEAD_SKIN_HASHES.set(key, skinHash);
    failedPlayerHeadEmojiImports.delete(key);
    savePlayerHeadEmojiCache();
    savePlayerHeadSkinHashes();
    console.log(`[PlayerHeads] ${existing ? 'Refreshed' : 'Created'} ${safeUsername} as application emoji ${emojiText}`);
    return { emojiText, changed: true, skinHash };
  } catch (err) {
    if (replacement && !oldEmojiDeleted) await replacement.delete().catch(() => {});
    throw err;
  }
}

async function deletePlayerHeadEmoji(username) {
  return runPlayerHeadEmojiOperation(username, () => deletePlayerHeadEmojiUnlocked(username));
}

async function deletePlayerHeadEmojiUnlocked(username) {
  const safeUsername = String(username || '').trim();
  const key = normalizePlayerHeadUsername(safeUsername);
  if (!key) return true;

  const emojiManager = await getPlayerHeadApplicationEmojiManager();
  if (!emojiManager) return false;

  const emojiName = getDiscordEmojiNameForPlayer(safeUsername);
  const removableNames = new Set([
    emojiName,
    `${emojiName.slice(0, 32 - '_skin'.length)}_skin`,
    `${emojiName.slice(0, 32 - '_redraw'.length)}_redraw`
  ].map(name => name.toLowerCase()));
  const cachedReference = parsePlayerHeadEmojiReference(safeUsername, PLAYER_HEAD_EMOJIS.get(key));
  const applicationEmojis = await emojiManager.fetch();
  const applicationMatches = applicationEmojis.filter(emoji =>
    removableNames.has(emoji.name?.toLowerCase()) || emoji.id === cachedReference?.id
  );
  for (const emoji of applicationMatches.values()) await emoji.delete();

  if (cachedReference && !applicationEmojis.has(cachedReference.id)) {
    const guild = await getPlayerHeadEmojiGuild();
    if (guild) {
      const guildEmojis = await guild.emojis.fetch();
      const guildEmoji = guildEmojis.get(cachedReference.id);
      if (guildEmoji) await guildEmoji.delete(`Removed ${safeUsername} from whitelist`);
    }
  }

  PLAYER_HEAD_EMOJIS.delete(key);
  PLAYER_HEAD_SKIN_HASHES.delete(key);
  pendingPlayerHeadEmojiImports.delete(key);
  failedPlayerHeadEmojiImports.delete(key);
  savePlayerHeadEmojiCache();
  savePlayerHeadSkinHashes();
  console.log(`[PlayerHeads] Deleted the Discord emoji for ${safeUsername}`);
  return true;
}

async function reconcileWhitelistedPlayerHeadEmojis() {
  if (playerHeadEmojiSyncPromise) return playerHeadEmojiSyncPromise;

  playerHeadEmojiSyncPromise = (async () => {
    // Pick up renames of whitelisted players observed since the last load.
    if (pool) {
      const entries = await loadWhitelistFromDB();
      if (entries.length) setWhitelistMemory(entries);
    }
    const whitelistByKey = new Map(
      ignoredUsernames.map(username => [normalizePlayerHeadUsername(username), String(username).trim()])
    );

    for (const [key] of [...PLAYER_HEAD_EMOJIS]) {
      if (whitelistByKey.has(key)) continue;
      try {
        await deletePlayerHeadEmoji(key);
      } catch (err) {
        console.warn(`[PlayerHeads] Could not delete non-whitelist emoji ${key}:`, err.message);
      }
    }

    const emojiManager = await getPlayerHeadApplicationEmojiManager();
    if (!emojiManager) return;
    let applicationEmojis = await emojiManager.fetch();
    // One summary line per run instead of a line per player: when the skin services are
    // down every player fails the same way
    const failures = new Map();
    let consecutiveFailures = 0;
    let skipped = 0;
    const players = [...whitelistByKey.values()];
    for (let index = 0; index < players.length; index += 1) {
      const username = players[index];
      try {
        const result = await synchronizePlayerHeadEmoji(username, { applicationEmojis });
        consecutiveFailures = 0;
        if (result?.changed) applicationEmojis = await emojiManager.fetch();
      } catch (err) {
        consecutiveFailures += 1;
        const reason = String(err?.message || err).slice(0, 300);
        if (!failures.has(reason)) failures.set(reason, []);
        failures.get(reason).push(username);
        // Every source unreachable for several players in a row: the rest would fail too
        if (consecutiveFailures >= PLAYER_HEAD_SYNC_MAX_CONSECUTIVE_FAILURES) {
          skipped = players.length - index - 1;
          break;
        }
      }
    }
    for (const [reason, usernames] of failures) {
      const shown = usernames.slice(0, 5).join(', ');
      const more = usernames.length > 5 ? ` and ${usernames.length - 5} more` : '';
      console.warn(`[PlayerHeads] Could not synchronize ${usernames.length} player(s) (${shown}${more}): ${reason}`);
    }
    if (skipped) {
      console.warn(`[PlayerHeads] Skin services look unreachable; skipped the remaining ${skipped} player(s) until the next synchronization.`);
    }
  })().finally(() => {
    playerHeadEmojiSyncPromise = null;
  });

  return playerHeadEmojiSyncPromise;
}

function loadPlayerHeadEmojiRedrawState() {
  try {
    if (!fs.existsSync(PLAYER_HEAD_EMOJI_REDRAWS_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(PLAYER_HEAD_EMOJI_REDRAWS_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (error) {
    console.warn('[PlayerHeads] Could not load redraw state:', error.message);
    return {};
  }
}

function savePlayerHeadEmojiRedrawState(state) {
  fs.mkdirSync(path.dirname(PLAYER_HEAD_EMOJI_REDRAWS_FILE), { recursive: true });
  fs.writeFileSync(PLAYER_HEAD_EMOJI_REDRAWS_FILE, JSON.stringify(state, null, 2));
}

async function redrawRequestedPlayerHeadEmojis() {
  const emojiManager = await getPlayerHeadApplicationEmojiManager();
  if (!emojiManager) return;

  const redrawState = loadPlayerHeadEmojiRedrawState();
  for (const request of REQUESTED_PLAYER_HEAD_EMOJI_REDRAWS) {
    const username = String(request.username || '').trim();
    const key = normalizePlayerHeadUsername(username);
    if (!key || Number(redrawState[key]) >= request.version) continue;

    const emojiName = getDiscordEmojiNameForPlayer(username);
    const temporarySuffix = '_redraw';
    const temporaryName = `${emojiName.slice(0, 32 - temporarySuffix.length)}${temporarySuffix}`;
    let temporaryEmoji = null;
    let oldEmojiDeleted = false;

    try {
      const applicationEmojis = await emojiManager.fetch();
      const existing = applicationEmojis.find(emoji =>
        emoji.name?.toLowerCase() === emojiName.toLowerCase()
      );
      const staleTemporary = applicationEmojis.find(emoji =>
        emoji.name?.toLowerCase() === temporaryName.toLowerCase()
      );
      if (staleTemporary) await staleTemporary.delete();

      const { imageBuffer, error } = await fetchPlayerHeadImage(username);
      if (!imageBuffer) throw error || new Error('No player head image was returned');
      const preparedImage = await preparePlayerHeadEmojiImage(imageBuffer, { imageSize: request.imageSize });
      if (preparedImage.length > 256 * 1024) throw new Error('Prepared player head image is too large for an emoji');

      temporaryEmoji = await emojiManager.create({
        attachment: preparedImage,
        name: temporaryName
      });
      if (existing) {
        await existing.delete();
        oldEmojiDeleted = true;
      }

      const redrawnEmoji = await temporaryEmoji.setName(emojiName);
      const emojiText = `<:${redrawnEmoji.name}:${redrawnEmoji.id}>`;
      PLAYER_HEAD_EMOJIS.set(key, emojiText);
      savePlayerHeadEmojiCache();
      redrawState[key] = request.version;
      savePlayerHeadEmojiRedrawState(redrawState);
      console.log(`[PlayerHeads] Redrew ${username} as application emoji ${emojiText}`);
    } catch (error) {
      if (temporaryEmoji && !oldEmojiDeleted) {
        await temporaryEmoji.delete().catch(() => {});
      }
      console.warn(`[PlayerHeads] Could not redraw ${username}:`, error.message);
    }
  }
}

async function migratePlayerHeadEmojisToApplication() {
  const guild = await getPlayerHeadEmojiGuild();
  const emojiManager = await getPlayerHeadApplicationEmojiManager();
  if (!guild || !emojiManager) return;

  const [guildEmojis, applicationEmojis] = await Promise.all([
    guild.emojis.fetch(),
    emojiManager.fetch()
  ]);
  const applicationEmojisByName = new Map(
    applicationEmojis.map(emoji => [emoji.name?.toLowerCase(), emoji])
  );
  let migrated = 0;
  let cacheChanged = false;

  for (const [username, emojiText] of PLAYER_HEAD_EMOJIS) {
    const legacyReference = parsePlayerHeadEmojiReference(username, emojiText);
    if (!legacyReference) continue;

    const guildEmoji = guildEmojis.get(legacyReference.id);
    if (!guildEmoji) continue;

    let author = guildEmoji.author;
    if (!author) author = await guildEmoji.fetchAuthor().catch(() => null);
    if (author?.id !== discordClient.user.id) continue;

    try {
      const emojiName = getDiscordEmojiNameForPlayer(username);
      let applicationEmoji = applicationEmojisByName.get(emojiName.toLowerCase());
      if (!applicationEmoji) {
        const imageUrl = guildEmoji.imageURL({ extension: 'png', size: 64 });
        const { imageBuffer, error } = await fetchPlayerHeadImageBuffer(imageUrl, 'Discord CDN');
        if (!imageBuffer) throw error || new Error(`Could not download legacy emoji ${guildEmoji.id}`);
        const preparedImage = await preparePlayerHeadEmojiImage(imageBuffer);
        if (preparedImage.length > 256 * 1024) throw new Error('Prepared player head image is too large for an emoji');

        applicationEmoji = await emojiManager.create({
          attachment: preparedImage,
          name: emojiName
        });
        applicationEmojisByName.set(emojiName.toLowerCase(), applicationEmoji);
      }

      // Keep the old reference in the cache if deletion fails so the cleanup can
      // be retried on the next startup instead of losing track of the guild emoji.
      await guildEmoji.delete(`Moved Minecraft head ${username} to the bot application emoji list`);

      const applicationEmojiText = `<:${applicationEmoji.name}:${applicationEmoji.id}>`;
      PLAYER_HEAD_EMOJIS.set(normalizePlayerHeadUsername(username), applicationEmojiText);
      cacheChanged = true;
      migrated += 1;
      console.log(`[PlayerHeads] Migrated ${username} to application emoji ${applicationEmojiText}`);
    } catch (err) {
      console.warn(`[PlayerHeads] Could not migrate legacy guild emoji ${guildEmoji.name}:`, err.message);
    }
  }

  if (cacheChanged) savePlayerHeadEmojiCache();
  console.log(`[PlayerHeads] Application emoji migration complete: ${migrated} guild emoji(s) moved.`);
}

function formatPlayerHeadName(username, style = 'code') {
  const safeUsername = String(username || 'Unknown');
  const label = style === 'bold'
    ? `**${safeUsername}**`
    : `\`${safeUsername}\``;
  return `${getPlayerHeadEmoji(safeUsername)}\u00A0${label}`;
}

function createDeleteDMRow() {
  return new ActionRowBuilder().addComponents(
    createDeleteDMButton()
  );
}

function createDeleteDMButton() {
  return new ButtonBuilder()
    .setCustomId('delete_dm_message')
    .setLabel('Delete')
    .setEmoji(FARM_EMOJIS.lavaBucket)
    .setStyle(ButtonStyle.Danger);
}

function createGrowingChildControls() {
  const enabled = growingChild?.getStatus().enabled ?? false;
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('growing_child_toggle')
      .setLabel(enabled ? 'Disable' : 'Enable')
      .setEmoji(UI_BUTTON_EMOJIS.redstone)
      .setStyle(enabled ? ButtonStyle.Danger : ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId('growing_child_say')
      .setLabel('Say something')
      .setEmoji(UI_BUTTON_EMOJIS.cat)
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId('growing_child_status')
      .setLabel('Status')
      .setEmoji(UI_BUTTON_EMOJIS.bookYellow)
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId('growing_child_reset')
      .setLabel('Reset to level 0')
      .setEmoji(UI_BUTTON_EMOJIS.witherSkeletonSkull)
      .setStyle(ButtonStyle.Danger),
    createDeleteDMButton()
  );
}

function createGrowingChildResetConfirmation() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('growing_child_reset_confirm')
      .setLabel('Delete all learning')
      .setEmoji(FARM_EMOJIS.lavaBucket)
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId('growing_child_reset_cancel')
      .setLabel('Cancel')
      .setStyle(ButtonStyle.Secondary)
  );
}

async function ensureDMDeleteButton(message) {
  if (
    !message ||
    message.author?.id !== discordClient.user?.id ||
    !message.channel?.isDMBased?.()
  ) {
    return;
  }
  if (growingChildPlainMessageIds.has(message.id)) return;

  const hasDeleteButton = message.components?.some(row =>
    row.components?.some(component => component.customId === 'delete_dm_message')
  );
  if (hasDeleteButton || (message.components?.length || 0) >= 5) return;

  await message.edit({
    components: [
      ...(message.components || []).map(row => row.toJSON()),
      createDeleteDMRow()
    ]
  });
}

// Database connection
let pool = createDatabasePool();
const playerSkinHistory = createPlayerSkinHistoryService({ pool,forceCapeRefresh:true });
const SERVER_STATUS_HIDDEN_REFRESH_MS = 5_000;
let serverStatusHiddenIndex = createServerStatusHiddenIndex();
let serverStatusHiddenRefreshedAt = 0;
let serverStatusHiddenRefresh = null;
let authCacheStore = new AuthCacheStore({ pool });
let suppressDefaultAuthCachePersist = false;
logDatabaseStatus(pool);
// Clear persisted "connected" flags as soon as this process can reach the
// database. The previous process may have been terminated before its Mineflayer
// clients emitted `end`, so its last heartbeat must not survive a redeploy.
const runtimeBootResetPromise = resetAccountRuntimeStatusesForBoot().catch(error => {
  console.warn('[Accounts] Early runtime status reset will be retried after database initialization:', error.message);
});
const {
  getMentionKeywords,
  addMentionKeyword,
  removeMentionKeyword,
  getUserMentionKeywords
} = createMentionKeywordRepository(pool);
const {
  updatePlayerActivity,
  getWhitelistActivity,
  searchNonWhitelistActivity
} = createPlayerActivityRepository({
  pool,
  ignoredFallback: IGNORED_CHAT_USERNAMES,
  getBot: () => bot
});
const {
  loadAdminSettings,
  saveAdminSetting,
  saveAdminSettings
} = createAdminSettingsRepository(pool);
const {
  ensureSystemLogTable,
  recordSystemLog: writeSystemLog
} = createSystemLogRepository(pool);
// Log lines are switched on and off by their leading tag from the admin page
let logTagsSaveTimer = null;
const logSwitches = createLogSwitches({
  onTagsChanged: () => {
    if (logTagsSaveTimer) return;
    logTagsSaveTimer = setTimeout(() => {
      logTagsSaveTimer = null;
      saveAdminSetting('logTags', logSwitches.listTags()).catch(() => {});
    }, 5000);
    logTagsSaveTimer.unref?.();
  }
});
function recordSystemLog(entry = {}) {
  if (!logSwitches.allows(entry.message, entry.level || 'info')) return Promise.resolve(false);
  return writeSystemLog(entry);
}
const webPushService = new WebPushService({ pool });
const gameTimePushMonitor = new GameTimePushMonitor({
  getTargets: () => webPushService.listGameTimeTargets(),
  onTrigger: event => webPushService.deliverGameTime(event).then(result => {
    if (result.sent || result.failed || result.removed) {
      console.log(`[Game Time Push] ${event.gameTimeMinute} on day ${event.gameDay}: sent=${result.sent}, failed=${result.failed}, removed=${result.removed}.`);
    }
  }),
  onError: error => console.error('[Game Time Push]', error?.message || error)
});
const notificationService = new NotificationService({
  pool,
  systemLogger: entry => recordSystemLog(entry),
  pushSender: (notification, context) => webPushService.deliver(notification, context),
  discordSender: async notification => {
    if (notification.event_type === 'unauthorized_player_nearby' && notification.status === 'active') {
      const sent = await sendDiscordSafetyAlertDM({
        playerName: notification.metadata?.playerName || 'Unknown',
        distance: notification.metadata?.distance ?? 0,
        serverAction: 'Bot left the server and auto-reconnect was disabled.'
      });
      if (!sent) throw new Error('Discord safety notification was not delivered.');
      return;
    }
    const colors = { info: 3447003, warning: 16776960, critical: 16711680 };
    const sent = await sendOwnerDM(notification.title, notification.message, colors[notification.severity] || 3447003);
    if (!sent) throw new Error('Discord notification was not delivered.');
  }
});
if (pool) {
  pool.on('error', err => {
    notificationService.report('database_unavailable', {
      key: 'postgresql', title: 'Database unavailable', message: err.message,
      metadata: { error: err.message }
    }).catch(() => sendOwnerDM('Database unavailable', err.message, 16711680));
  });
}
const originalConsoleLog = console.log.bind(console);
const originalConsoleError = console.error.bind(console);
// Console output already belongs to the container log. Database mirroring is
// opt-in because it duplicates every line in two PostgreSQL tables.
const persistBotConsoleLogs = String(process.env.PERSIST_BOT_CONSOLE_LOGS || '').toLowerCase() === 'true';

function stringifyConsoleArg(value) {
  if (value instanceof Error) return value.stack || value.message;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function captureBotConsoleLog(level, args) {
  if (!persistBotConsoleLogs) return;
  const message = args.map(stringifyConsoleArg).join(' ').trim();
  if (!message || message.startsWith('[SystemLog]')) return;
  recordSystemLog({
    level,
    category: 'bot_console',
    message
  }).catch(() => {});
}

console.log = (...args) => {
  if (typeof args[0] === 'string' && !logSwitches.allows(args[0], 'info')) return;
  originalConsoleLog(...args);
  captureBotConsoleLog('info', args);
};

console.error = (...args) => {
  originalConsoleError(...args);
  captureBotConsoleLog('error', args);
};

// Discord bot client
const discordClient = createDiscordClient();
const gameChatDiscordForwardQueue = new DiscordChatForwardQueue({
  maxQueueSize: DISCORD_CHAT_QUEUE_MAX_SIZE,
  maxAgeMs: DISCORD_CHAT_MESSAGE_MAX_AGE_MS,
  duplicateWindowMs: DISCORD_CHAT_DUPLICATE_WINDOW_MS,
  summaryDelayMs: DISCORD_CHAT_FLOOD_SUMMARY_DELAY_MS,
  minDuplicateSummaryCount: DISCORD_CHAT_FLOOD_MIN_DUPLICATE_SUMMARY,
  minSendIntervalMs: DISCORD_CHAT_MIN_SEND_INTERVAL_MS,
  send: deliverGameChatMessageToDiscord,
  // Only a repeated message is flood: it stays out of the public site feed
  // and lives on, hidden, in the player's profile. Everything else the queue
  // drops (full queue, waited too long) is a Discord delivery jam, not the
  // player's doing: Discord skips it, the site shows it like any message.
  onSuppressed: ({ username, message, reason, isSummary }) => {
    // A late flood summary is requeued by the queue, not a chat line
    if (isSummary) return;
    const isFlood = reason === 'duplicate-message';
    // Server lines were never archived as hidden duplicates
    if (isFlood && isMinecraftSystemUsername(username)) return;
    recordGameChatMessage(username, message, { visible: !isFlood }).catch(error => {
      console.error('[Discord Chat Queue] Failed to archive suppressed message:', error?.message || error);
    });
  },
  onError: error => console.error('[Discord Chat Queue]', error?.message || error)
});
const publishFloodSummary = createFloodSummaryPublisher({ editWindowMs: DISCORD_CHAT_FLOOD_SUMMARY_EDIT_WINDOW_MS, loadAvatar: loadChatAvatar });

let loadedSession = null;
if (process.env.MINECRAFT_SESSION) {
  try {
    loadedSession = JSON.parse(process.env.MINECRAFT_SESSION);
    console.log('[Bot] Loaded session from env.');
  } catch (err) {
    console.error('[Bot] Failed to parse session from env:', err.message);
  }
}

let lastCommandUser = null;
let statusMessage = null;
let adminPanelMessage = null;
let adminPanelView = 'main';
let statusUpdateInterval = null;
let adminPanelUpdateInterval = null;
let siteGameChatOutboxInterval = null;
let playerHeadSkinSyncInterval = null;
let isUpdatingStatus = false; // Prevent concurrent updates
let lastPresenceText = null;
let lastPresenceUpdateAt = 0;
const obsidianStatsUpdaters = new Map(); // channelId -> { messageId, timer, supplies, updating }
let latestObsidianStatsSupplies = null;
let obsidianStatsWatchdogInterval = null;
let channelCleanerInterval = null;
const tpsTracker = createTpsTracker();
const TPS_CHAT_REQUEST_INTERVAL_MS = 60_000;
const TPS_CHAT_RESPONSE_WINDOW_MS = 5_000;
const TPS_CHAT_MAX_UNANSWERED = 3;
let tpsChatResponseDeadline = 0;
let lastTpsChatRequestAt = 0;
let unansweredTpsChatRequests = 0;
let lastTpsStatusDisplay = null;
let lastTpsSampleAt = 0;
let tpsSampleInterval = null;
const DAILY_TPS_CACHE_MS = 5 * 60_000;
let dailyTpsAveragesCache = null;
// Content of the last admin panel edit, so the 10-second refresh can skip
// edits that would not change anything.
let adminPanelLastSignature = null;
let adminPanelLastEditAt = 0;
const ADMIN_PANEL_MAX_SKIP_MS = 60_000;
const nearbyPlayerSightingWriteAt = new Map();
let mineflayerStarted = false;
let startTime = Date.now();
let obsidianStats = {
  sessionMined: 0,
  totalMined: 0,
  retiredPickaxes: 0,
  retiredPickaxeBlocks: 0,
  desiredEnabled: false,
  sessionStartedAt: null
};
let aggregateObsidianStatus = null;
let aggregateObsidianStatusRefresh = null;
let aggregateObsidianStatusRefreshedAt = 0;
let growingChild = null;
let growingChildSnapshotTimer = null;
const followFeature = createFollowFeature();
const stoneMiner = createStoneMiner({
  stateFile: path.join('data', 'bots', DEFAULT_ACCOUNT_ID, 'stone-miner.json'),
  log: message => console.log(message),
  onChange: () => writeBotStatusSnapshot().catch(() => {}),
  ...stoneMinerStatsHooks(DEFAULT_ACCOUNT_ID, 'WheatMagnate')
});
const trader = createTrader({
  stateFile: path.join('data', 'bots', DEFAULT_ACCOUNT_ID, 'trader.json'),
  // Its only voice: the system log, never the game chat
  log: (message, level = 'info') => {
    if (!logSwitches.allows(message, level)) return;
    originalConsoleLog(message);
    recordSystemLog({ level, category: 'trader', message, accountId: DEFAULT_ACCOUNT_ID }).catch(() => {});
  },
  onChange: () => writeBotStatusSnapshot().catch(() => {})
});
const killAura = createKillAuraFeature({
  isProtectedPlayer: isKillAuraProtectedPlayer,
  onKill: ({ mobName }) => recordKillAuraKill(DEFAULT_ACCOUNT_ID, mobName)
    .catch(error => console.error('[Kill Aura] Failed to persist kill:', error.message)),
  onStatus: () => writeBotStatusSnapshot().catch(() => {})
});
let obsidianStatsWriteQueue = Promise.resolve();
let whisperConversations = new Map(); // username -> messageId
let whisperChannels = new Map(); // key: `${ownerId}:${mcUsername}` -> channelId
let pendingWhisperClaims = new Map(); // key: mcUsernameLower -> { messageId, username, messages, total, recipient }
let whisperCleanupTimers = new Map(); // channelId -> timeout handle
let whisperDialogHeaders = new Map(); // channelId -> messageId of the pinned dialog header
let whisperDeleteTimestamps = new Map(); // channelId -> timestamp when channel will be deleted
let customDialogTTL = new Map(); // channelId -> custom TTL in ms (user-configured)
const temporaryInteractionMessages = new Map(); // messageId -> { interval, timeout, deadline }
const growingChildPlainMessageIds = new Set();
let recentWhispers = new Map(); // key: `WHISPER:username:message` -> timestamp, to mark whispers and suppress chat forwarding
let pendingChatTimers = new Map(); // normalized message key -> Set<timeout handle>
let pendingChatDeliveryWaiters = new Map(); // normalized message key -> { delivered, resolvers }
let outboundWhispers = new Map(); // key: `OUTBOUND:targetUsername:message` -> timestamp, to suppress public echo of our own whispers
let siteWhisperTargets = new Map(); // lowercase username -> { timestamp, siteUsername }, suppress Discord whisper fallback for site dialogs
class DeferredBotCommandError extends Error {
  constructor(message, payloadPatch = {}) {
    super(message);
    this.name = 'DeferredBotCommandError';
    this.payloadPatch = payloadPatch;
  }
}
let recentlyForwardedGameChat = new Map(); // normalized message key -> { source, timestamp }
const handledGreenChatComponents = createChatComponentEventGuard(); // exact ChatMessage objects classified by message
const handledPrivateChatComponents = createChatComponentEventGuard(); // exact private ChatMessage objects rejected by message
let tpsTabInterval = null;
let playtimeSyncInterval = null;
let playerActivitySyncInterval = null;
let playerActivitySyncRunning = false;
let lastObservedOnlinePlayerKeys = null;
// Each online write is a full identity transaction (~8 queries). The site's
// presence lease lasts 30 s, so refreshing every player every second only
// burned CPU; joins, UUID changes and new snapshots are still written at once.
const PLAYER_ACTIVITY_HEARTBEAT_MS = 10_000;
const playerActivityHeartbeats = new Map(); // lowercase username -> { at, uuid }
let playerActivityJoinEventsReady = false;
// Kept separately from the in-memory player snapshot. Initial playerJoined
// packets populate that snapshot before it is complete, so it cannot prove
// that persisted presence from a previous process has been reconciled.
let playerActivityReconciliationPending = true;
let botStatusSnapshotInterval = null;
// The snapshot is checked every second but written only when it changed, plus a
// heartbeat: every write makes the site push a refresh to each open tab.
const BOT_STATUS_SNAPSHOT_HEARTBEAT_MS = 15_000;
// The site treats a runtime row older than 15 s as offline, so the account row
// gets its own, shorter heartbeat. Writing it does not refresh open tabs.
const BOT_RUNTIME_STATE_HEARTBEAT_MS = 5_000;
let lastBotStatusSnapshotKey = null;
let lastBotStatusSnapshotWriteAt = 0;
let lastBotRuntimeStateWriteAt = 0;
let wheatMagnatePlaytimeDisplay = 'N/A';
let wheatMagnatePlaytimeCacheAt = 0;
const DANGER_RADIUS_OPTIONS = [100, 200, 300, 500, 1000];
const MESSAGE_COOLDOWN_OPTIONS = [0, 5000, 10_000, 20_000, 60_000];
const runtimeSettings = {
  dangerRadius: Number(process.env.DANGER_RADIUS_BLOCKS) || 300,
  whitelistMode: String(process.env.WHITELIST_MODE || 'true').toLowerCase() !== 'false',
  autoEat: String(process.env.AUTO_EAT || 'true').toLowerCase() !== 'false',
  geminiEnabled: String(process.env.GEMINI_ENABLED || 'true').toLowerCase() !== 'false',
  childPublicSpeech: String(process.env.CHILD_PUBLIC_SPEECH || 'true').toLowerCase() !== 'false',
  messageCooldownMs: Number(process.env.WM_COMMAND_COOLDOWN_MS) || WM_COMMAND_COOLDOWN_MS,
  mutedLogTags: []
};

function normalizeRuntimeSettings(settings = runtimeSettings) {
  const dangerRadius = Number(settings.dangerRadius);
  settings.dangerRadius = DANGER_RADIUS_OPTIONS.includes(dangerRadius)
    ? dangerRadius
    : DANGER_RADIUS_OPTIONS.includes(Number(process.env.DANGER_RADIUS_BLOCKS))
      ? Number(process.env.DANGER_RADIUS_BLOCKS)
      : 300;

  const messageCooldownMs = Number(settings.messageCooldownMs);
  settings.messageCooldownMs = MESSAGE_COOLDOWN_OPTIONS.includes(messageCooldownMs)
    ? messageCooldownMs
    : MESSAGE_COOLDOWN_OPTIONS.includes(Number(process.env.WM_COMMAND_COOLDOWN_MS))
      ? Number(process.env.WM_COMMAND_COOLDOWN_MS)
      : WM_COMMAND_COOLDOWN_MS;

  settings.whitelistMode = Boolean(settings.whitelistMode);
  settings.autoEat = Boolean(settings.autoEat);
  settings.geminiEnabled = Boolean(settings.geminiEnabled);
  settings.childPublicSpeech = Boolean(settings.childPublicSpeech);
  settings.mutedLogTags = Array.isArray(settings.mutedLogTags)
    ? settings.mutedLogTags.filter(tag => typeof tag === 'string' && tag.trim()).slice(0, 80)
    : [];
  return settings;
}

async function loadRuntimeSettingsFromDB() {
  const loaded = await loadAdminSettings(runtimeSettings);
  logSwitches.loadTags(loaded.logTags);
  delete loaded.logTags;
  Object.assign(runtimeSettings, normalizeRuntimeSettings(loaded));
  logSwitches.loadMuted(runtimeSettings.mutedLogTags);
}

async function persistRuntimeSetting(key) {
  if (!Object.prototype.hasOwnProperty.call(runtimeSettings, key)) return false;
  return saveAdminSetting(key, runtimeSettings[key]);
}
const geminiModelBackoffUntil = new Map(); // model -> unix ms
let lastBotPublicChatPhrase = null;
let lastBotPublicChatEmoji = null;
let lastBotPublicChatAt = null;
let botChatStatusEmojiQueue = [];
loadLastBotPublicChatStatus();
const excludedMessageIds = [];
const pendingAuthLinks = [];
const pendingOwnerDMs = [];
const growingChildFeedDmUsers = new Set();
const sentAuthCodes = new Set();
const authMessageIds = new Map(); // messageId -> DM channelId
const wmCommandCooldowns = new Map(); // lowercase username -> last request timestamp
const wmRequestsInFlight = new Set(); // lowercase username
const recentOutboundChat = new Map(); // normalized message -> timestamps awaiting self-echo suppression
const WHISPER_TTL_MS = 10 * 60 * 1000; // 10 minutes
const WHISPER_MARK_TTL_MS = 3000; // how long to remember whisper markers for suppression
const PENDING_CHAT_DELAY_MS = 1500; // delay chat sends to detect whispers first
const OUTBOUND_WHISPER_TTL_MS = 5000; // suppression window for our own /msg echoes
const SITE_WHISPER_TTL_MS = 10 * 60 * 1000; // site dialogs stay site-only while active
const DEFAULT_SITE_WHISPER_USERNAME = process.env.DEFAULT_SITE_WHISPER_USERNAME || 'bdiev_';
const WHISPER_CHANNELS_FILE = 'whisper_channels.json';
const WHISPER_OUTBOX_FILE = 'whisper_outbox.json';

// Debug logging (disabled by default). Enable by setting DEBUG_LOGS=true
const DEBUG_LOGS = String(process.env.DEBUG_LOGS || '').toLowerCase() === 'true';
function debugLog(...args) {
  if (DEBUG_LOGS) console.log(...args);
}

function formatCountdown(ms) {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
}

function getTemporaryMessageFooter(messageId) {
  const state = temporaryInteractionMessages.get(messageId);
  if (!state) return null;
  return { text: `Closes in ${formatCountdown(state.deadline - Date.now())}` };
}

// Keeps the "Closes in" countdown on a temporary reply that was just re-rendered.
function withTemporaryFooter(payload, messageId) {
  const countdown = getTemporaryMessageFooter(messageId);
  const embed = payload.embeds?.[0];
  if (!countdown || !embed) return payload;
  embed.footer = { text: embed.footer?.text ? `${embed.footer.text} • ${countdown.text}` : countdown.text };
  return payload;
}

function stopTemporaryInteractionMessage(messageId) {
  const state = temporaryInteractionMessages.get(messageId);
  if (!state) return;
  clearInterval(state.interval);
  clearTimeout(state.timeout);
  temporaryInteractionMessages.delete(messageId);
}

async function startTemporaryInteractionMessage(interaction, ttlMs = 2 * 60 * 1000) {
  let message;
  try {
    message = await interaction.fetchReply();
  } catch (_) {
    return;
  }

  const existing = temporaryInteractionMessages.get(message.id);
  if (existing) {
    clearInterval(existing.interval);
    clearTimeout(existing.timeout);
  }

  const deadline = Date.now() + ttlMs;

  const updateCountdown = async () => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return;
    try {
      const current = await interaction.fetchReply();
      if (!current.embeds?.length) return;
      const embeds = current.embeds.map((embed, index) => {
        const data = embed.toJSON();
        if (index === 0) {
          // Re-read the footer each tick: paged views change it between ticks.
          const baseFooter = String(data.footer?.text || '').replace(/(?:^| • )Closes in .*$/, '');
          const prefix = baseFooter ? `${baseFooter} • ` : '';
          data.footer = { text: `${prefix}Closes in ${formatCountdown(remaining)}` };
        }
        return data;
      });
      await interaction.editReply({ embeds });
    } catch (_) {}
  };

  await updateCountdown();
  const interval = setInterval(updateCountdown, 10_000);
  const timeout = setTimeout(async () => {
    clearInterval(interval);
    temporaryInteractionMessages.delete(message.id);
    try {
      await interaction.deleteReply();
    } catch (_) {
      try {
        await interaction.editReply({ content: '_ _', embeds: [], components: [] });
      } catch (_) {}
    }
  }, ttlMs);

  temporaryInteractionMessages.set(message.id, { interval, timeout, deadline });
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Discord users may only whisper the player they picked. A leading
// "/msg <player>" or "/r" typed out of habit is dropped, and whatever is left
// is always sent as whisper text, never as a command of its own.
function buildPlayerWhisperCommands(username, rawText) {
  const name = String(username || '');
  if (!/^[A-Za-z0-9_]{1,16}$/.test(name)) return [];
  const habitPrefix = new RegExp(`^/(?:(?:msg|tell|w|whisper)\\s+${escapeRegExp(name)}|r)(?:\\s+|$)`, 'i');
  const maxTextLength = 256 - `/msg ${name} `.length;
  return String(rawText || '')
    .split('\n')
    .map(line => line.trim().replace(habitPrefix, '').trim().slice(0, maxTextLength))
    .filter(Boolean)
    .map(text => ({ text, command: `/msg ${name} ${text}` }));
}

function isGameCommandText(text) {
  return /^[/!]/.test(String(text || '').trim());
}

// Which bot each player last whispered: replies from Discord go out from it
const whisperReplyAccounts = new Map();

// The bot a reply to this player goes out from: the one the player last
// whispered while it is in game, else WheatMagnate, else the server observer
function whisperSenderFor(username) {
  const accountId = whisperReplyAccounts.get(String(username || '').toLowerCase());
  const runtimeBot = accountId && accountId !== DEFAULT_ACCOUNT_ID ? multiBotManager?.get(accountId)?.bot : null;
  if (runtimeBot?.entity) return runtimeBot;
  if (bot?.entity) return bot;
  return observerBot?.entity ? observerBot : null;
}

// How a Discord user appears on their replies in a dialog channel
function discordWhisperSender(member, user) {
  return {
    name: member?.displayName || user?.globalName || user?.username || 'You',
    iconUrl: (member || user)?.displayAvatarURL?.({ size: 64, extension: 'png', forceStatic: true }) || null
  };
}

function markOutboundWhisper(username, text) {
  const normalized = String(text || '')
    .replace(/§[0-9a-fk-or]/gi, '')
    .replace(/[\u0000-\u0008\u000B-\u000C\u000E-\u001F\u007F]/g, '')
    .trim();
  if (normalized) outboundWhispers.set(`OUTBOUND:${username.toLowerCase()}:${normalized}`, Date.now());
}

const {
  loadWhisperChannels,
  setWhisperChannelMapping,
  getDialogOwnerId,
  postIncomingDialogMessage,
  postOutgoingDialogMessage,
  setDialogTtl,
  refreshPlayerDialogs,
  loadQueuedWhispers,
  queueOfflineWhisper,
  deliverQueuedWhispersSoon,
  cancelQueuedWhisper,
  keepDialog,
  resolveDialogOwnerId,
  restoreDialogTimers,
  removeWhisperChannelMappings,
  cancelWhisperCleanup,
  sendWhisperClaimPrompt,
  removeWhisperClaimPrompt,
  markWhisperClaimed,
  getOrCreateWhisperChannel
} = createWhisperFeature({
  discordClient,
  discordChannelId: DISCORD_CHANNEL_ID,
  discordDmCategoryId: DISCORD_DM_CATEGORY_ID,
  whisperChannelsFile: WHISPER_CHANNELS_FILE,
  defaultTtlMs: WHISPER_TTL_MS,
  state: {
    whisperChannels,
    pendingWhisperClaims,
    whisperCleanupTimers,
    whisperDialogHeaders,
    whisperDeleteTimestamps,
    customDialogTTL
  },
  emojis: {
    farm: FARM_EMOJIS,
    ui: UI_BUTTON_EMOJIS
  },
  loadAvatar: loadChatAvatar,
  loadSenderAvatar: loadSquareAvatar,
  profileUrl: playerProfileUrl,
  formatMessage: text => formatDiscordBridgeMessage(text),
  getPlayerColor: async username => {
    const tags = await resolvePlayerChatTags(username);
    return getChatPlayerColor({ isBot: tags.isBot, isWhitelisted: isWhitelistedPlayer(username), isNewPlayer: tags.isNewPlayer });
  },
  describeDialog: username => ({
    online: isMinecraftPlayerOnline(username),
    replyFrom: whisperSenderFor(username)?.username || null
  }),
  outboxFile: WHISPER_OUTBOX_FILE,
  sendWhisper: async (username, texts) => {
    const sender = whisperSenderFor(username);
    if (!sender || !isMinecraftPlayerOnline(username)) return null;
    const whispers = buildPlayerWhisperCommands(username, texts.join('\n'));
    for (const [index, whisper] of whispers.entries()) {
      if (!sendMinecraftChat(whisper.command, { bot: sender })) return index === 0 ? null : sender.username;
      markOutboundWhisper(username, whisper.text);
      await new Promise(resolve => setTimeout(resolve, 400));
    }
    return sender.username;
  },
  debugLog
});

loadWhisperChannels();
loadQueuedWhispers();

// Ensure we reuse a single persistent Server Status message.
async function ensureStatusMessage() {
  if (!DISCORD_CHANNEL_ID || !discordClient || !discordClient.isReady()) return;
  try {
    const channel = await discordClient.channels.fetch(DISCORD_CHANNEL_ID);
    if (!channel || !channel.isTextBased()) return;

    // Try saved ID first
    const savedId = loadStatusMessageId();
    if (savedId && !statusMessage) {
      try {
        const existing = await channel.messages.fetch(savedId);
        statusMessage = existing;
        if (!excludedMessageIds.includes(statusMessage.id)) excludedMessageIds.push(statusMessage.id);
        return;
      } catch (e) {
        // Saved ID invalid, continue to scan
      }
    }

    // If still not set, scan recent messages for the dynamic Server Status title.
    if (!statusMessage) {
      try {
        const recent = await channel.messages.fetch({ limit: 50 });
        const found = [...recent.values()].find(m =>
          String(m.embeds[0]?.title || '').endsWith('Server Status')
        );
        if (found) {
          statusMessage = found;
          saveStatusMessageId(found.id);
          if (!excludedMessageIds.includes(found.id)) excludedMessageIds.push(found.id);
        }
      } catch {}
    }

    // If still not found, create a new one
    if (!statusMessage) {
      await refreshWheatMagnatePlaytimeDisplay();
      await refreshAggregateObsidianStatus({ force: true });
      await refreshServerStatusHiddenPlayers({ force: true });
      statusMessage = await channel.send({
        embeds: [{
          title: getServerStatusTitle(),
          description: `${getStatusDescription()}\n\n${getLastBotPublicChatStatusLine()}`,
          color: bot?.entity ? 65280 : 16711680,
          timestamp: new Date(),
          footer: getServerStatusFooter()
        }],
        components: createStatusButtons()
      });
      saveStatusMessageId(statusMessage.id);
      if (!excludedMessageIds.includes(statusMessage.id)) excludedMessageIds.push(statusMessage.id);
      // Try to pin for persistence across file resets
      try { await statusMessage.pin(); } catch {}
    }
  } catch (e) {
    console.error('[Discord] ensureStatusMessage failed:', e.message);
  }
}

const config = {
  host: 'oldfag.org',
  username: process.env.MINECRAFT_USERNAME || 'WheatMagnate',
  auth: process.env.MINECRAFT_AUTH || 'microsoft',
  version: false, // Auto-detect version
  closeTimeout: MINECRAFT_CONNECT_TIMEOUT_MS,
  // minecraft-protocol defaults to 30 seconds. A temporarily overloaded
  // server/proxy can miss that window even though the connection recovers.
  checkTimeoutInterval: MINECRAFT_KEEP_ALIVE_TIMEOUT_MS,
  profilesFolder: path.join(MINECRAFT_PROFILES_FOLDER,DEFAULT_ACCOUNT_ID),
  session: loadedSession
};

// Explicit, stable owner for the legacy primary pipeline. The primary bot is
// identified by account metadata, never by array order or the selected UI tab.
const primaryBotContext = new BotContext({
  account: {
    id: DEFAULT_ACCOUNT_ID,
    username: config.username,
    displayName: 'WheatMagnate',
    isDefault: true
  }
});
primaryBotContext.modules = {
  obsidianFarm: farm,
  killAura,
  follow: followFeature,
  stoneMiner,
  trader,
  growingChild: { primaryOnly: true, get instance() { return growingChild; } },
  whisper: { primaryOnly: true },
  globalObservers: {
    primaryOnly: true,
    chatCollection: true,
    greenChat: true,
    discordBridge: true,
    playerObservation: true,
    globalPlaytime: true
  }
};
primaryBotContext.getStatus = () => ({
  accountId: DEFAULT_ACCOUNT_ID,
  username: bot?.username || config.username,
  isPrimary: true,
  lifecycle: primaryBotContext.lifecycle,
  connected: Boolean(bot?.entity),
  status: bot?.entity ? 'connected' : primaryBotContext.lifecycle,
  task: farm.getStatus().enabled ? 'obsidian' : killAura.getStatus().enabled ? 'kill_aura' : followFeature.getStatus().enabled ? 'follow' : 'idle',
  modules: {
    obsidianFarm: farm.getStatus(),
    killAura: killAura.getStatus(),
    follow: followFeature.getStatus(),
    stoneMiner: stoneMiner.getStatus(),
    trader: trader.getStatus()
  }
});

function attachPrimaryBot(createdBot, lifecycle = 'connecting') {
  primaryBotContext.bot = createdBot || null;
  primaryBotContext.username = createdBot?.username || config.username;
  primaryBotContext.setLifecycle(lifecycle);
}

function detachPrimaryBot(lifecycle = 'offline') {
  primaryBotContext.bot = null;
  primaryBotContext.setLifecycle(lifecycle);
}

async function waitBeforeStartingSecondaryAccounts() {
  const deadline = Date.now() + MINECRAFT_CONNECT_TIMEOUT_MS + 5_000;
  while (bot && !bot.entity && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  const jitterMs = BOT_START_JITTER_MS ? Math.floor(Math.random() * (BOT_START_JITTER_MS + 1)) : 0;
  const delayMs = BOT_START_DELAY_MS + jitterMs;
  if (delayMs) {
    console.log(`[Accounts] Waiting ${delayMs}ms before starting secondary Minecraft accounts.`);
    await new Promise(resolve => setTimeout(resolve, delayMs));
  }
}

async function clearLegacyAuthCacheForReauthorization() {
  const root = path.resolve(MINECRAFT_PROFILES_FOLDER);
  const target = path.resolve(config.profilesFolder);
  if (!target.startsWith(`${root}${path.sep}`) || path.basename(target) !== DEFAULT_ACCOUNT_ID) throw new Error('Unsafe default auth-cache path.');
  await fs.promises.rm(target,{recursive:true,force:true});
  await authCacheStore.remove(DEFAULT_ACCOUNT_ID);
}

async function prepareDefaultAccountAuthCache() {
  const root = path.resolve(MINECRAFT_PROFILES_FOLDER);
  const target = path.resolve(config.profilesFolder);
  const migrationMarker = path.join(root,'.default-cache-migrated');
  const targetEntries = await fs.promises.readdir(target).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error));
  const migrationDone = await fs.promises.access(migrationMarker).then(() => true).catch(() => false);
  if (!targetEntries.length && !migrationDone) {
    const legacyEntries = await fs.promises.readdir(root,{withFileTypes:true}).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error));
    await fs.promises.mkdir(target,{recursive:true});
    for (const entry of legacyEntries) {
      if (entry.name === DEFAULT_ACCOUNT_ID || entry.name === path.basename(migrationMarker) || (entry.isDirectory() && /^[0-9a-f-]{36}$/i.test(entry.name))) continue;
      await fs.promises.cp(path.join(root,entry.name),path.join(target,entry.name),{recursive:true,errorOnExist:false});
    }
    await fs.promises.writeFile(migrationMarker,new Date().toISOString(),{mode:0o600});
  }
  await authCacheStore.hydrate(DEFAULT_ACCOUNT_ID,target);
}


function loadWhitelist() {
  try {
    const data = fs.readFileSync('whitelist.txt', 'utf8');
    return data
      .split('\n')
      .map(l => l.trim())
      .filter(l => l && !l.startsWith('#'));
  } catch (err) {
    sendDiscordNotification('Error loading whitelist: ' + err.message, 16711680);
    console.log('Error loading whitelist:', err.message);
    return [];
  }
}

function buildSecurityAlertComponents(playerName) {
  const safePlayerName = String(playerName || '').trim();
  if (!safePlayerName) return [];

  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`security_add_whitelist_${b64encode(safePlayerName)}`)
        .setLabel('Add to whitelist')
        .setEmoji(UI_BUTTON_EMOJIS.bookYellow)
        .setStyle(ButtonStyle.Success)
    )
  ];
}

async function whitelistAlertPlayerAndReconnect(playerName, requestedBy) {
  const result = await addUsernameToWhitelist(playerName, requestedBy);
  if (!(await isDefaultAccountEnabled())) return { ...result, reconnectMode: 'disabled' };

  shouldReconnect = true;
  reconnectTimestamp = 0;
  reconnectTimeRemaining = 0;

  const reconnectMode = bot ? 'scheduled' : 'immediate';
  if (reconnectMode === 'immediate') {
    createBot();
  } else {
    updateStatusMessage().catch(() => {});
  }

  return { ...result, reconnectMode };
}

// Current names of whitelisted players, for display and player-head emojis.
// Membership checks go through isWhitelistedPlayer, which matches by UUID.
const ignoredUsernames = loadWhitelist();
let whitelistEntries = ignoredUsernames.map(username => ({ username, uuid: null }));

function setWhitelistMemory(entries) {
  whitelistEntries = (entries || [])
    .map(entry => typeof entry === 'string'
      ? { username: entry.trim(), uuid: null }
      : { username: String(entry?.username || '').trim(), uuid: normalizeWhitelistUuid(entry?.uuid) })
    .filter(entry => entry.username);
  ignoredUsernames.length = 0;
  ignoredUsernames.push(...whitelistEntries.map(entry => entry.username));
}

function isWhitelistedPlayer(username, uuid = getOnlinePlayerUuid(username)) {
  return isWhitelistedIdentity(whitelistEntries, username, uuid);
}

// Kill Aura must never hit the whitelist or any account this process runs,
// even when the account itself is not whitelisted.
function isKillAuraProtectedPlayer(username, uuid = null) {
  const nameKey = String(username || '').trim().toLowerCase();
  if (!nameKey) return true;
  if (isWhitelistedPlayer(username, uuid || getOnlinePlayerUuid(username))) return true;
  return isOwnBotUsername(username);
}

//Resolves who a name belongs to right now: the player online under it, then
// Mojang, then the last player observed under it. Name history is not used, as
// a former owner of the name is exactly who must not be whitelisted.
async function resolveWhitelistIdentity(username) {
  const onlineUuid = getOnlinePlayerUuid(username);
  if (onlineUuid) {
    await updatePlayerActivity(username, true, { recordEvent:false, uuid:onlineUuid }).catch(() => {});
    return { username, uuid:onlineUuid };
  }
  try {
    const profile = await resolveMinecraftProfile(username);
    const uuid = dashedMinecraftUuid(profile?.id);
    if (uuid) {
      const canonicalUsername = profile?.name || username;
      await updatePlayerActivity(canonicalUsername, false, { recordEvent:false, uuid }).catch(err => {
        console.warn(`[Whitelist] Could not record the profile of ${canonicalUsername}:`, err.message);
      });
      return { username:canonicalUsername, uuid };
    }
  } catch (err) {
    console.warn(`[Whitelist] Mojang lookup failed for ${username}:`, err.message);
  }
  if (!pool) return null;
  const observed = await pool.query(`
    SELECT username, player_uuid FROM player_activity
    WHERE LOWER(username) = LOWER($1) AND player_uuid IS NOT NULL
    LIMIT 1
  `, [username]);
  const row = observed.rows[0];
  return row ? { username:row.username, uuid:row.player_uuid } : null;
}

const {
  loadWhitelistFromDB,
  migrateWhitelistToDB,
  addUsernameToWhitelist: addUsernameToWhitelistRepository,
  removeUsernameFromWhitelistDB
} = createWhitelistRepository({
  pool,
  loadWhitelistFile: loadWhitelist,
  appendWhitelistFile: username => fs.appendFileSync('whitelist.txt', `${username}\n`),
  updateWhitelistMemory: setWhitelistMemory,
  resolvePlayerIdentity: resolveWhitelistIdentity
});

async function addUsernameToWhitelist(targetUsername, addedBy = 'system') {
  const result = await addUsernameToWhitelistRepository(targetUsername, addedBy);
  if (result.changed) {
    const headUsername = result.username || targetUsername;
    const key = normalizePlayerHeadUsername(headUsername);
    // A re-added player must receive a fresh emoji even if a previous Discord
    // deletion was delayed or the new skin happens to have the same pixels.
    failedPlayerHeadEmojiImports.delete(key);
    PLAYER_HEAD_SKIN_HASHES.delete(key);
    savePlayerHeadSkinHashes();
    try {
      await synchronizePlayerHeadEmoji(headUsername, { forceRecreate: true });
    } catch (err) {
      console.warn(`[PlayerHeads] Whitelist add succeeded, but the emoji for ${headUsername} will be retried:`, err.message);
    }
  }
  updateStatusMessage().catch(() => {});
  return result;
}

async function removeUsernameFromWhitelist(targetUsername) {
  const safeUsername = String(targetUsername || '').trim();
  if (!safeUsername) throw new Error('Username is required.');

  let changed = false;
  if (pool) {
    changed = (await removeUsernameFromWhitelistDB(safeUsername)).changed;
  }

  const fileWhitelist = loadWhitelist();
  const newFileWhitelist = fileWhitelist.filter(
    username => normalizePlayerHeadUsername(username) !== normalizePlayerHeadUsername(safeUsername)
  );
  if (newFileWhitelist.length !== fileWhitelist.length) {
    fs.writeFileSync('whitelist.txt', newFileWhitelist.join('\n') + (newFileWhitelist.length ? '\n' : ''));
    changed = true;
  }

  setWhitelistMemory(pool ? await loadWhitelistFromDB() : newFileWhitelist);
  const newWhitelist = [...ignoredUsernames];

  try {
    await deletePlayerHeadEmoji(safeUsername);
  } catch (err) {
    // Keep the cached reference so the periodic reconciliation can retry the
    // Discord deletion, while the non-whitelist guard stops displaying it.
    console.warn(`[PlayerHeads] Whitelist removal succeeded, but emoji deletion for ${safeUsername} will be retried:`, err.message);
  }
  updateStatusMessage().catch(() => {});
  return { username: safeUsername, whitelist: newWhitelist, changed };
}

let ignoredChatUsernames = IGNORED_CHAT_USERNAMES; // Display names only.
let ignoredChatEntries = IGNORED_CHAT_USERNAMES.map(username => ({ username, uuid: null }));
const { loadIgnoredChatUsernames, addIgnoredPlayer, removeIgnoredPlayer } = createIgnoredUsersRepository({
  pool,
  fallback: IGNORED_CHAT_USERNAMES,
  resolveIdentity: resolveWhitelistIdentity,
  updateMemory: entries => { ignoredChatEntries = entries; }
});

function isIgnoredChatPlayer(username, uuid = getOnlinePlayerUuid(username)) {
  const normalizedUuid = normalizeIgnoredUuid(uuid);
  const ignored = isIgnoredIdentity(ignoredChatEntries, username, normalizedUuid);
  if (ignored && normalizedUuid) {
    const legacy = ignoredChatEntries.find(entry => !entry.uuid &&
      entry.username.toLowerCase() === String(username).toLowerCase());
    if (legacy) {
      legacy.uuid = normalizedUuid;
      if (pool) pool.query(`UPDATE ignored_users SET player_uuid=$2::uuid
        WHERE player_uuid IS NULL AND LOWER(username)=LOWER($1)
          AND NOT EXISTS (SELECT 1 FROM ignored_users WHERE player_uuid=$2::uuid)`,
      [username, normalizedUuid]).catch(err => console.error('[Ignore] Failed to bind UUID:', err.message));
    }
  }
  return ignored;
}

async function loadKillAuraStateForAccount(accountId) {
  if (!pool) return { desiredEnabled: false, selectedMobs: [], attackRange: 3, criticalsEnabled: false };
  const result = await pool.query(`
    INSERT INTO kill_aura_state(account_id)
    VALUES($1::uuid)
    ON CONFLICT(account_id) DO UPDATE SET account_id=EXCLUDED.account_id
    RETURNING desired_enabled, selected_mobs, attack_range, criticals_enabled
  `, [accountId]);
  const row = result.rows[0] || {};
  return {
    desiredEnabled: Boolean(row.desired_enabled),
    selectedMobs: normalizeKillAuraTargets(row.selected_mobs),
    attackRange: normalizeKillAuraRange(row.attack_range),
    criticalsEnabled: Boolean(row.criticals_enabled)
  };
}

async function persistKillAuraState(accountId, { desiredEnabled, selectedMobs, attackRange = null, criticalsEnabled = null }) {
  if (!pool) return;
  const normalizedRange = attackRange == null ? null : normalizeKillAuraRange(attackRange);
  await pool.query(`
    INSERT INTO kill_aura_state(account_id,desired_enabled,selected_mobs,attack_range,criticals_enabled,updated_at)
    VALUES($1::uuid,$2,$3::text[],COALESCE($4::numeric,3.0),COALESCE($5::boolean,FALSE),NOW())
    ON CONFLICT(account_id) DO UPDATE SET
      desired_enabled=EXCLUDED.desired_enabled,
      selected_mobs=EXCLUDED.selected_mobs,
      attack_range=COALESCE($4::numeric,kill_aura_state.attack_range),
      criticals_enabled=COALESCE($5::boolean,kill_aura_state.criticals_enabled),
      updated_at=NOW()
  `, [accountId, Boolean(desiredEnabled), normalizeKillAuraTargets(selectedMobs), normalizedRange, criticalsEnabled]);
}

async function recordKillAuraKill(accountId, mobName) {
  const normalized = normalizeKillAuraTargets([mobName])[0];
  if (!pool || !normalized) return;
  await pool.query(`
    WITH total AS (
      INSERT INTO kill_aura_kills(account_id,mob_name,kills,updated_at)
      VALUES($1::uuid,$2,1,NOW())
      ON CONFLICT(account_id,mob_name) DO UPDATE SET
        kills=kill_aura_kills.kills+1,
        updated_at=NOW()
      RETURNING account_id
    )
    INSERT INTO kill_aura_hourly_kills(account_id,mob_name,bucket,kills,updated_at)
    SELECT account_id,$2,date_trunc('hour',NOW()),1,NOW() FROM total
    ON CONFLICT(account_id,mob_name,bucket) DO UPDATE SET
      kills=kill_aura_hourly_kills.kills+1,
      updated_at=NOW()
  `, [accountId, normalized]);
}

// Stone Miner blocks are counted in memory and written every few seconds:
// a generator can give several blocks a second
const pendingStoneMinerBlocks = new Map();
let stoneMinerFlushTimer = null;

function recordStoneMinerBlock(accountId) {
  if (!pool) return;
  pendingStoneMinerBlocks.set(accountId, (pendingStoneMinerBlocks.get(accountId) || 0) + 1);
  if (!stoneMinerFlushTimer) {
    stoneMinerFlushTimer = setTimeout(() => {
      stoneMinerFlushTimer = null;
      flushStoneMinerBlocks().catch(error => console.error('[Stone Miner] Failed to persist mined blocks:', error.message));
    }, 5_000);
  }
}

async function flushStoneMinerBlocks() {
  const entries = [...pendingStoneMinerBlocks.entries()];
  pendingStoneMinerBlocks.clear();
  for (const [accountId, blocks] of entries) {
    try {
      await pool.query(`
        INSERT INTO stone_miner_hourly_blocks(account_id,bucket,blocks,updated_at)
        VALUES($1::uuid,date_trunc('hour',NOW()),$2,NOW())
        ON CONFLICT(account_id,bucket) DO UPDATE SET
          blocks=stone_miner_hourly_blocks.blocks+EXCLUDED.blocks,
          updated_at=NOW()
      `, [accountId, blocks]);
    } catch (error) {
      // Kept for the next write rather than lost
      pendingStoneMinerBlocks.set(accountId, (pendingStoneMinerBlocks.get(accountId) || 0) + blocks);
      throw error;
    }
  }
}

async function recordStoneMinerPickaxe(accountId, { name, blocksMined, countInAverage }) {
  if (!pool) return;
  await pool.query(`
    INSERT INTO stone_miner_retired_pickaxes(account_id,item_name,blocks_mined,count_in_average)
    VALUES($1::uuid,$2,$3,$4)
  `, [accountId, String(name || 'pickaxe'), Math.max(0, Number(blocksMined) || 0), Boolean(countInAverage)]);
}

function stoneMinerStatsHooks(accountId, label) {
  return {
    onMined: () => recordStoneMinerBlock(accountId),
    onPickaxeRetired: pickaxe => recordStoneMinerPickaxe(accountId, pickaxe)
      .catch(error => console.error(`[Stone Miner] Failed to persist a retired pickaxe for ${label}:`, error.message))
  };
}

// Initialize DB table and load ignored users
async function initDatabase() {
  if (!pool) {
    console.log('[DB] ❌ Database pool not available, skipping initialization.');
    await reportNotification('database_unavailable', {
      key: 'postgresql', title: 'Database unavailable',
      message: 'DATABASE_URL is not configured.'
    });
    return;
  }

  try {
    await runMigrations(pool);
    await prepareDefaultAccountAuthCache();
    const legacyAccountResult = await pool.query(`SELECT username,display_name,host,port,minecraft_version,auth_type
      FROM bot_accounts WHERE id=$1::uuid AND deleted_at IS NULL`, [DEFAULT_ACCOUNT_ID]);
    const legacyAccount = legacyAccountResult.rows[0];
    if (!legacyAccount || legacyAccount.username === 'legacy') {
      await pool.query(`UPDATE bot_accounts SET username=$2,display_name=$2,host=$3,port=$4,auth_type=$5,minecraft_version=$6,updated_at=NOW() WHERE id=$1::uuid`, [
        DEFAULT_ACCOUNT_ID,config.username,config.host,Number(config.port || 25565),config.auth,config.version || null
      ]);
    } else {
      config.username = legacyAccount.username;
      config.host = legacyAccount.host;
      config.port = Number(legacyAccount.port || 25565);
      config.auth = legacyAccount.auth_type;
      config.version = legacyAccount.minecraft_version || false;
      console.log(`[Accounts] Legacy runtime bound to ${legacyAccount.display_name} (${legacyAccount.username}, ${legacyAccount.host}:${config.port}).`);
    }
    const defaultKillAuraState = await loadKillAuraStateForAccount(DEFAULT_ACCOUNT_ID);
    killAura.setTargets(defaultKillAuraState.selectedMobs);
    killAura.setAttackRange(defaultKillAuraState.attackRange);
    killAura.setCriticalsEnabled(defaultKillAuraState.criticalsEnabled);
    if (defaultKillAuraState.desiredEnabled && defaultKillAuraState.selectedMobs.length) {
      killAura.setEnabled(true);
    }
    await pool.query(`INSERT INTO obsidian_farm_analytics_settings(id,timezone,daily_report_enabled,daily_report_hour)
      VALUES(1,$1,$2,$3) ON CONFLICT(id) DO NOTHING`, [
      process.env.OBSIDIAN_ANALYTICS_TIMEZONE || 'Europe/Vilnius',
      process.env.OBSIDIAN_DAILY_REPORT_ENABLED !== 'false',
      Math.max(0, Math.min(23, Number(process.env.OBSIDIAN_DAILY_REPORT_HOUR ?? 9)))
    ]);
    console.log('[DB] 🔧 Initializing database tables...');
    await pool.query(`
      CREATE TABLE IF NOT EXISTS ignored_users (
        id SERIAL PRIMARY KEY,
        username VARCHAR(255) NOT NULL,
        player_uuid UUID,
        added_by VARCHAR(255),
        added_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS ignored_users_player_uuid_unique_idx ON ignored_users (player_uuid) WHERE player_uuid IS NOT NULL');
    await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS ignored_users_legacy_username_lower_idx ON ignored_users (LOWER(username)) WHERE player_uuid IS NULL');
    await pool.query(`
      CREATE TABLE IF NOT EXISTS whitelist (
        id SERIAL PRIMARY KEY,
        username VARCHAR(255) NOT NULL,
        player_uuid UUID,
        added_by VARCHAR(255),
        added_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS player_activity (
        id SERIAL PRIMARY KEY,
        username VARCHAR(255) UNIQUE NOT NULL,
        last_seen TIMESTAMP,
        last_online TIMESTAMP,
        online_since TIMESTAMPTZ,
        presence_observed_at TIMESTAMPTZ,
        registration_at TIMESTAMPTZ,
        is_online BOOLEAN DEFAULT FALSE,
        admin_notes TEXT,
        admin_tags TEXT[] NOT NULL DEFAULT '{}'::text[],
        pearl_hatch_x INTEGER,
        pearl_hatch_y INTEGER,
        pearl_hatch_z INTEGER
      )
    `);
    await pool.query('ALTER TABLE player_activity ALTER COLUMN last_seen DROP DEFAULT');
    await pool.query('ALTER TABLE player_activity ALTER COLUMN last_online DROP DEFAULT');
    await pool.query('ALTER TABLE player_activity ADD COLUMN IF NOT EXISTS registration_at TIMESTAMPTZ');
    await pool.query('ALTER TABLE player_activity ADD COLUMN IF NOT EXISTS presence_observed_at TIMESTAMPTZ');
    await pool.query('ALTER TABLE player_activity ADD COLUMN IF NOT EXISTS observed_message_count BIGINT CHECK (observed_message_count >= 0)');
    await pool.query('ALTER TABLE player_activity ADD COLUMN IF NOT EXISTS observed_message_count_at TIMESTAMPTZ');
    await pool.query('ALTER TABLE player_activity ADD COLUMN IF NOT EXISTS admin_notes TEXT');
    await pool.query("ALTER TABLE player_activity ADD COLUMN IF NOT EXISTS admin_tags TEXT[] NOT NULL DEFAULT '{}'::text[]");
    await pool.query('ALTER TABLE player_activity ADD COLUMN IF NOT EXISTS pearl_hatch_x INTEGER');
    await pool.query('ALTER TABLE player_activity ADD COLUMN IF NOT EXISTS pearl_hatch_y INTEGER');
    await pool.query('ALTER TABLE player_activity ADD COLUMN IF NOT EXISTS pearl_hatch_z INTEGER');
    await pool.query(`ALTER TABLE player_activity ADD COLUMN IF NOT EXISTS pearl_hatches JSONB NOT NULL DEFAULT '{}'::jsonb`);
    await pool.query(`
      UPDATE player_activity
      SET registration_at = COALESCE(last_online, last_seen, NOW())
      WHERE registration_at IS NULL
    `);
    await pool.query(`
      WITH ranked AS (
        SELECT
          id,
          LOWER(username) AS username_key,
          ROW_NUMBER() OVER (
            PARTITION BY LOWER(username)
            ORDER BY is_online DESC, COALESCE(last_seen, last_online, registration_at) DESC NULLS LAST, id DESC
          ) AS rn,
          MAX(last_seen) OVER (PARTITION BY LOWER(username)) AS merged_last_seen,
          MAX(last_online) OVER (PARTITION BY LOWER(username)) AS merged_last_online,
          MIN(registration_at) OVER (PARTITION BY LOWER(username)) AS merged_registration_at,
          BOOL_OR(is_online) OVER (PARTITION BY LOWER(username)) AS merged_is_online
        FROM player_activity
      ),
      updated AS (
        UPDATE player_activity pa
        SET last_seen = ranked.merged_last_seen,
            last_online = ranked.merged_last_online,
            registration_at = ranked.merged_registration_at,
            is_online = ranked.merged_is_online
        FROM ranked
        WHERE pa.id = ranked.id
          AND ranked.rn = 1
        RETURNING pa.id
      )
      DELETE FROM player_activity pa
      USING ranked
      WHERE pa.id = ranked.id
        AND ranked.rn > 1
    `);
    await pool.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS player_activity_username_lower_unique_idx
      ON player_activity (LOWER(username))
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS player_playtime (
        username VARCHAR(255) PRIMARY KEY,
        player_uuid UUID,
        total_seconds BIGINT NOT NULL DEFAULT 0 CHECK (total_seconds >= 0),
        tracking_since TIMESTAMPTZ,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    // Whitelist entries are keyed by player UUID (see migration 061); names are
    // unique only among entries that are not bound to a UUID yet.
    await pool.query('ALTER TABLE whitelist ADD COLUMN IF NOT EXISTS player_uuid UUID');
    await pool.query('ALTER TABLE whitelist DROP CONSTRAINT IF EXISTS whitelist_username_key');
    await pool.query('DROP INDEX IF EXISTS whitelist_username_lower_idx');
    await pool.query(`
      DELETE FROM whitelist newer
      USING whitelist older
      WHERE newer.player_uuid IS NULL
        AND older.player_uuid IS NULL
        AND LOWER(newer.username) = LOWER(older.username)
        AND newer.id > older.id
    `);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS whitelist_player_uuid_unique_idx
      ON whitelist (player_uuid) WHERE player_uuid IS NOT NULL`);
    await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS whitelist_legacy_username_lower_idx
      ON whitelist (LOWER(username)) WHERE player_uuid IS NULL`);
    await pool.query(`
      CREATE TEMP TABLE deduplicated_player_playtime ON COMMIT DROP AS
      SELECT
        COALESCE(pa.username, MIN(pt.username)) AS username,
        pt.player_uuid,
        SUM(pt.total_seconds)::BIGINT AS total_seconds,
        MIN(pt.tracking_since) FILTER (WHERE pt.tracking_since IS NOT NULL) AS tracking_since,
        MAX(pt.updated_at) AS updated_at
      FROM player_playtime pt
      LEFT JOIN player_activity pa ON pa.player_uuid = pt.player_uuid
      GROUP BY COALESCE(pt.player_uuid::text, LOWER(pt.username)), pt.player_uuid, pa.username;
      TRUNCATE player_playtime;
      INSERT INTO player_playtime (username, player_uuid, total_seconds, tracking_since, updated_at)
      SELECT username, player_uuid, total_seconds, tracking_since, updated_at
      FROM deduplicated_player_playtime;
    `);
    await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS player_playtime_username_lower_idx ON player_playtime (LOWER(username))');
    // A previous process may have stopped without a final flush. Never count
    // offline time after a crash as playtime.
    await pool.query('UPDATE player_playtime SET tracking_since = NULL WHERE tracking_since IS NOT NULL');
    await pool.query(`
      CREATE TABLE IF NOT EXISTS mention_keywords (
        id SERIAL PRIMARY KEY,
        discord_id VARCHAR(255) NOT NULL,
        keyword VARCHAR(255) NOT NULL,
        added_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(discord_id, keyword)
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS obsidian_farm_state (
        id SMALLINT PRIMARY KEY CHECK (id = 1),
        session_mined BIGINT NOT NULL DEFAULT 0 CHECK (session_mined >= 0),
        total_mined BIGINT NOT NULL DEFAULT 0 CHECK (total_mined >= 0),
        desired_enabled BOOLEAN NOT NULL DEFAULT FALSE,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await pool.query(`
      ALTER TABLE obsidian_farm_state
      ADD COLUMN IF NOT EXISTS session_started_at TIMESTAMPTZ
    `);
    await pool.query(`
      ALTER TABLE obsidian_farm_state
      ADD COLUMN IF NOT EXISTS retired_pickaxes BIGINT NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS retired_pickaxe_blocks BIGINT NOT NULL DEFAULT 0
    `);
    await pool.query(`
      ALTER TABLE obsidian_farm_state
      ADD COLUMN IF NOT EXISTS target_x INTEGER,
      ADD COLUMN IF NOT EXISTS target_y INTEGER,
      ADD COLUMN IF NOT EXISTS target_z INTEGER,
      ADD COLUMN IF NOT EXISTS target_radius INTEGER
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS obsidian_farm_daily (
        farm_date DATE PRIMARY KEY,
        mined BIGINT NOT NULL DEFAULT 0 CHECK (mined >= 0),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS obsidian_farm_hourly (
        bucket TIMESTAMPTZ PRIMARY KEY,
        mined BIGINT NOT NULL DEFAULT 0 CHECK (mined >= 0),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS obsidian_farm_supply_snapshot (
        id SMALLINT PRIMARY KEY CHECK (id = 1),
        supplies JSONB NOT NULL,
        observed_at TIMESTAMPTZ,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS admin_settings (
        key TEXT PRIMARY KEY,
        value JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS bot_tps_samples (
        id BIGSERIAL PRIMARY KEY,
        sampled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        tps NUMERIC(5,2) NOT NULL CHECK (tps >= 0)
      )
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS bot_tps_samples_sampled_at_idx
      ON bot_tps_samples (sampled_at DESC)
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS game_chat_messages (
        id BIGSERIAL PRIMARY KEY,
        username VARCHAR(255) NOT NULL,
        player_uuid UUID,
        message TEXT NOT NULL,
        message_count INTEGER NOT NULL DEFAULT 1,
        is_visible BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS game_chat_messages_created_at_idx
      ON game_chat_messages (created_at DESC)
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS site_game_chat_outbox (
        id BIGSERIAL PRIMARY KEY,
        sender_username VARCHAR(64) NOT NULL,
        message TEXT NOT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'pending',
        error TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        sent_at TIMESTAMPTZ
      )
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS site_game_chat_outbox_status_created_idx
      ON site_game_chat_outbox (status, created_at)
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS site_whisper_messages (
        id BIGSERIAL PRIMARY KEY,
        account_id UUID NOT NULL DEFAULT '00000000-0000-4000-8000-000000000001'::uuid,
        player_username VARCHAR(255) NOT NULL,
        direction VARCHAR(16) NOT NULL CHECK (direction IN ('incoming', 'outgoing')),
        site_username VARCHAR(64),
        message TEXT NOT NULL,
        delivery_status VARCHAR(16) NOT NULL DEFAULT 'delivered'
          CHECK (delivery_status IN ('sent', 'delivered')),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await pool.query(`
      ALTER TABLE site_whisper_messages
      ADD COLUMN IF NOT EXISTS delivery_status VARCHAR(16) NOT NULL DEFAULT 'delivered'
    `);
    await pool.query(`ALTER TABLE site_whisper_messages ADD COLUMN IF NOT EXISTS account_id UUID NOT NULL DEFAULT '00000000-0000-4000-8000-000000000001'::uuid`);
    await pool.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1
          FROM pg_constraint
          WHERE conname = 'site_whisper_messages_delivery_status_check'
        ) THEN
          ALTER TABLE site_whisper_messages
          ADD CONSTRAINT site_whisper_messages_delivery_status_check
          CHECK (delivery_status IN ('sent', 'delivered'));
        END IF;
      END $$;
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS site_whisper_messages_player_created_idx
      ON site_whisper_messages (LOWER(player_username), created_at DESC)
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS site_whisper_messages_site_player_created_idx
      ON site_whisper_messages (LOWER(site_username), LOWER(player_username), created_at DESC)
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS bot_commands (
        id BIGSERIAL PRIMARY KEY,
        source VARCHAR(32) NOT NULL,
        requested_by VARCHAR(255),
        command_type VARCHAR(64) NOT NULL,
        payload JSONB NOT NULL DEFAULT '{}'::jsonb,
        status VARCHAR(20) NOT NULL DEFAULT 'pending',
        result JSONB,
        error TEXT,
        account_id UUID NOT NULL DEFAULT '00000000-0000-4000-8000-000000000001' REFERENCES bot_accounts(id),
        locked_by VARCHAR(128),
        lease_expires_at TIMESTAMPTZ,
        attempt_count INTEGER NOT NULL DEFAULT 0,
        idempotency_key VARCHAR(128),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        started_at TIMESTAMPTZ,
        finished_at TIMESTAMPTZ
      )
    `);
    await pool.query(`ALTER TABLE bot_commands ADD COLUMN IF NOT EXISTS account_id UUID NOT NULL DEFAULT '00000000-0000-4000-8000-000000000001' REFERENCES bot_accounts(id)`);
    await pool.query(`ALTER TABLE bot_commands ADD COLUMN IF NOT EXISTS locked_by VARCHAR(128), ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS attempt_count INTEGER NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128)`);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS bot_commands_status_created_idx
      ON bot_commands (status, created_at)
    `);
    await ensureSystemLogTable();
    await recordSystemLog({
      level: 'info',
      category: 'bot',
      message: 'Bot database initialized.'
    });
    await pool.query(`
      CREATE TABLE IF NOT EXISTS nearby_player_sightings (
        username VARCHAR(255) PRIMARY KEY,
        last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        distance INTEGER NOT NULL CHECK (distance >= 0)
      )
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS nearby_player_sightings_last_seen_idx
      ON nearby_player_sightings (last_seen DESC)
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS bot_status_snapshots (
        id SMALLINT PRIMARY KEY CHECK (id = 1),
        status JSONB NOT NULL,
        observed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await pool.query(`
      INSERT INTO obsidian_farm_state (id)
      VALUES (1)
      ON CONFLICT (id) DO NOTHING
    `);
    const farmStateResult = await pool.query(`
      SELECT session_mined, total_mined, retired_pickaxes, retired_pickaxe_blocks,
             desired_enabled, session_started_at, target_x, target_y, target_z, target_radius
      FROM obsidian_farm_state
      WHERE id = 1
    `);
    if (farmStateResult.rows[0]) {
      obsidianStats = {
        sessionMined: Number(farmStateResult.rows[0].session_mined) || 0,
        totalMined: Number(farmStateResult.rows[0].total_mined) || 0,
        retiredPickaxes: Number(farmStateResult.rows[0].retired_pickaxes) || 0,
        retiredPickaxeBlocks: Number(farmStateResult.rows[0].retired_pickaxe_blocks) || 0,
        desiredEnabled: Boolean(farmStateResult.rows[0].desired_enabled),
        sessionStartedAt: farmStateResult.rows[0].session_started_at
          ? new Date(farmStateResult.rows[0].session_started_at)
          : null
      };
      const rawTargetX = farmStateResult.rows[0].target_x;
      const rawTargetY = farmStateResult.rows[0].target_y;
      const rawTargetZ = farmStateResult.rows[0].target_z;
      const targetX = Number(rawTargetX);
      const targetY = Number(rawTargetY);
      const targetZ = Number(rawTargetZ);
      const targetRadius = Number(farmStateResult.rows[0].target_radius);
      if (
        rawTargetX != null &&
        rawTargetY != null &&
        rawTargetZ != null &&
        Number.isFinite(targetX) &&
        Number.isFinite(targetY) &&
        Number.isFinite(targetZ)
      ) {
        farm.configure(targetX, targetY, targetZ, { maxCauldronDist: targetRadius });
        console.log(`[DB] Loaded obsidian target: (${targetX}, ${targetY}, ${targetZ}), radius ${farm.getStatus().config?.maxCauldronDist || 5}.`);
      }
    }
    console.log('[DB] Tables initialized successfully.');
    await ensureAccountColumns(pool);

    backfillExistingPlayerProfiles().catch(err => {
      console.warn('[PlayerProfiles] Background profile update failed:', err.message);
    });
    const playerProfileBackfillTimer = setInterval(() => {
      backfillExistingPlayerProfiles().catch(err => {
        console.warn('[PlayerProfiles] Scheduled profile update failed:', err.message);
      });
    }, 6 * 60 * 60 * 1000);
    playerProfileBackfillTimer.unref?.();

    console.log('[DB] 📖 Loading ignored users from database...');
    ignoredChatUsernames = await loadIgnoredChatUsernames();
    console.log(`[DB] 📖 Loaded ${ignoredChatUsernames.length} ignored users.`);

    // Load whitelist from DB into memory (if available)
    console.log('[DB] 📖 Loading whitelist from database...');
    const wl = await loadWhitelistFromDB();
    await reportNotification('database_unavailable', {
      key: 'postgresql', resolved: true, title: 'Database connection restored',
      message: 'PostgreSQL is available again.'
    });
    if (Array.isArray(wl) && wl.length > 0) {
      setWhitelistMemory(wl);
      console.log(`[DB] 📖 Loaded ${wl.length} whitelist entries.`);
    } else {
      console.log('[DB] 📖 No whitelist entries found in database.');
    }
  } catch (err) {
    console.error('[DB] ❌ Failed to initialize database:', err.message);
    notificationService.report('database_unavailable', {
      key: 'postgresql', title: 'Database unavailable', message: err.message,
      metadata: { error: err.message }
    }).catch(() => sendOwnerDM('Database unavailable', err.message, 16711680));
  }
}

let discordLoginRetryTimer = null;
let discordLoginInProgress = false;

function formatGrowingChildStatus(status) {
  const topWords = status.topWords.length > 0
    ? status.topWords.map(entry => `${entry.word} (${entry.times_seen})`).join(', ')
    : 'none yet';
  const topics = status.topTopics.length > 0
    ? status.topTopics.map(entry => entry.topic).join(', ')
    : 'none yet';
  return [
    `State: **${status.enabled ? 'Enabled' : 'Disabled'}**`,
    `Level: **${status.level}**`,
    `Known words: **${status.knownWords}**`,
    `Experience: **${status.xp} XP**`,
    `Messages studied: **${status.messages}**`,
    `Emotion: **${status.emotion}**`,
    `Frequent words: ${topWords}`,
    `Topics: ${topics}`
  ].join('\n');
}

function escapeCsvValue(value) {
  const text = String(value ?? '');
  return `"${text.replaceAll('"', '""')}"`;
}

const EXCEL_CSV_DELIMITER = ';';

function buildGrowingChildVocabularyCsv() {
  const rows = growingChild?.getAllWords() || [];
  const header = ['word', 'times_seen', 'first_seen', 'last_seen', 'learned_at_level'];
  const lines = [
    header.map(escapeCsvValue).join(EXCEL_CSV_DELIMITER),
    ...rows.map(row => [
      row.word,
      row.times_seen,
      row.first_seen,
      row.last_seen,
      row.learned_at_level
    ].map(escapeCsvValue).join(EXCEL_CSV_DELIMITER))
  ];
  return {
    count: rows.length,
    buffer: Buffer.from(`\uFEFF${lines.join('\r\n')}`, 'utf8')
  };
}

async function sendGrowingChildVocabularyDM() {
  if (!DISCORD_OWNER_ID || !discordClient?.isReady()) return false;
  const owner = await discordClient.users.fetch(DISCORD_OWNER_ID);
  if (!owner) return false;
  const vocabulary = buildGrowingChildVocabularyCsv();
  const date = new Date().toISOString().slice(0, 10);
  await owner.send({
    content: `Growing Child vocabulary: **${vocabulary.count}** words.`,
    files: [{
      attachment: vocabulary.buffer,
      name: `growing-child-vocabulary-${date}.csv`
    }]
  });
  return true;
}

async function sendGrowingChildOwnerDM(payload) {
  if (!DISCORD_OWNER_ID || !discordClient?.isReady()) return;
  const owner = await discordClient.users.fetch(DISCORD_OWNER_ID);
  if (!owner) return;
  const sent = await owner.send(payload.phrase);
  growingChildPlainMessageIds.add(sent.id);
  setTimeout(() => growingChildPlainMessageIds.delete(sent.id), 60_000).unref?.();
}

async function sendGrowingChildChannelMessage(channelId, payload) {
  const channel = await discordClient.channels.fetch(channelId);
  if (!channel?.isTextBased()) return;
  await channel.send({
    embeds: [{
      title: `${NETHER_STAR_EMOJI} Growing Child AI`,
      description: payload.phrase,
      color: 10181046,
      footer: { text: `Level ${payload.level} · ${payload.emotion}` },
      timestamp: new Date()
    }]
  });
}

async function sendGrowingChildMinecraftMessage(payload) {
  if (!bot?.entity || typeof bot.chat !== 'function') return false;
  const safePhrase = sanitizePublicPhrase(payload.phrase);
  if (!safePhrase) {
    console.log('[GrowingChild] Minecraft message blocked by coordinate safety filter.');
    return false;
  }
  const sent = sendMinecraftChat(safePhrase, { trackStatus: true });
  if (!sent) return false;

  await sendGameChatMessageToDiscord(bot.username, safePhrase, {
    allowMentions: false,
    source: 'growing-child-outbound'
  });
  return true;
}

function buildGrowingChildStatusEmbed(status, note = null) {
  return {
    title: `${NETHER_STAR_EMOJI} Growing Child AI · Status`,
    description: `${note ? `${note}\n\n` : ''}${formatGrowingChildStatus(status)}`,
    color: status.enabled ? 65280 : 8421504,
    timestamp: new Date()
  };
}

async function sendGrowingChildStatusDM(note = null) {
  if (!growingChild || !DISCORD_OWNER_ID || !discordClient?.isReady()) return;
  const owner = await discordClient.users.fetch(DISCORD_OWNER_ID);
  if (!owner) return;
  const status = growingChild.getStatus();
  await owner.send({
    embeds: [{
      title: `${NETHER_STAR_EMOJI} Growing Child AI · Status`,
      description: `${note ? `${note}\n\n` : ''}${formatGrowingChildStatus(status)}`,
      color: 10181046,
      timestamp: new Date()
    }],
    components: [createGrowingChildControls()]
  });
}

async function sendGrowingChildResetPrompt() {
  if (!DISCORD_OWNER_ID || !discordClient?.isReady()) return;
  const owner = await discordClient.users.fetch(DISCORD_OWNER_ID);
  if (!owner) return;
  await owner.send({
    embeds: [{
      title: 'Reset Growing Child AI?',
      description: 'This permanently deletes its vocabulary, experience, topics, members, channels and emotional state.',
      color: 16711680,
      timestamp: new Date()
    }],
    components: [createGrowingChildResetConfirmation()]
  });
}

function splitGrowingChildFeedText(text, { maxLines = 500, maxLineLength = 500 } = {}) {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line && !/^```/.test(line))
    .slice(0, maxLines)
    .map(line => line.slice(0, maxLineLength));
}

async function readGrowingChildFeedAttachments(message) {
  const texts = [];
  const warnings = [];
  for (const attachment of message.attachments?.values?.() || []) {
    const name = String(attachment.name || 'attachment');
    const contentType = String(attachment.contentType || '');
    const isText =
      contentType.startsWith('text/') ||
      /\.(txt|md|text|log)$/i.test(name);
    if (!isText) continue;
    if (attachment.size && attachment.size > 256 * 1024) {
      warnings.push(`Skipped ${name}: file is larger than 256 KB.`);
      continue;
    }
    try {
      const response = await fetch(attachment.url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      texts.push(await response.text());
    } catch (err) {
      warnings.push(`Skipped ${name}: ${err.message}.`);
    }
  }
  return { text: texts.join('\n'), warnings };
}

function formatGrowingChildFeedSummary(summary) {
  return [
    `Fed lines: **${summary.learned}/${summary.total}**`,
    `New words: **${summary.newWords}**`,
    `Known words: **${summary.knownWords}**`,
    `Messages studied: **${summary.messages}**`,
    summary.truncated ? 'Note: only the first 500 non-empty lines were processed.' : null
  ].filter(Boolean).join('\n');
}

async function feedGrowingChildTextFromDM(message, text) {
  if (!growingChild) initializeGrowingChild();
  const allLines = String(text || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line && !/^```/.test(line));
  const lines = splitGrowingChildFeedText(text);
  if (lines.length === 0) {
    await message.reply('Send text after `!feed`, paste lines while feed mode is active, or attach a `.txt` file.');
    return null;
  }

  let learned = 0;
  let newWords = 0;
  let latestStatus = growingChild.getStatus();
  for (const line of lines) {
    const result = growingChild.learn({
      source: 'owner_dm',
      authorId: message.author.id,
      authorName: message.author.username,
      channelId: 'owner_dm_feed',
      channelName: 'Owner DM feed',
      text: line,
      addressed: false,
      trainingOnly: true
    });
    if (!result) continue;
    learned++;
    newWords += Number(result.newWords || 0);
    latestStatus = result;
  }

  const summary = {
    total: lines.length,
    learned,
    newWords,
    knownWords: latestStatus.knownWords,
    messages: latestStatus.messages,
    truncated: allLines.length > lines.length
  };
  await message.reply(formatGrowingChildFeedSummary(summary));
  console.log(`[GrowingChild Feed] ${message.author.tag} fed ${learned}/${lines.length} lines, ${newWords} new words.`);
  return summary;
}

async function handleGrowingChildFeedDM(message) {
  const content = message.content.trim();
  const lower = content.toLowerCase();
  const isFeedCommand = lower === '!feed' || lower.startsWith('!feed ');
  const isInFeedMode = growingChildFeedDmUsers.has(message.author.id);
  if (!isFeedCommand && !isInFeedMode) return false;

  if (isFeedCommand) {
    const arg = content.slice('!feed'.length).trim();
    const argLower = arg.toLowerCase();
    if (!arg || argLower === 'start' || argLower === 'on') {
      growingChildFeedDmUsers.add(message.author.id);
      await message.reply('Feed mode enabled. Paste text or attach `.txt` files here. Use `!feed stop` to finish.');
      return true;
    }
    if (['stop', 'off', 'end', 'done'].includes(argLower)) {
      growingChildFeedDmUsers.delete(message.author.id);
      await message.reply('Feed mode disabled.');
      return true;
    }
    if (argLower === 'help') {
      await message.reply('Use `!feed` to enable feed mode, `!feed stop` to disable it, or `!feed <text>` to feed one pasted block immediately.');
      return true;
    }

    const attachments = await readGrowingChildFeedAttachments(message);
    await feedGrowingChildTextFromDM(message, `${arg}\n${attachments.text}`.trim());
    if (attachments.warnings.length > 0) await message.reply(attachments.warnings.join('\n'));
    return true;
  }

  const attachments = await readGrowingChildFeedAttachments(message);
  await feedGrowingChildTextFromDM(message, `${content}\n${attachments.text}`.trim());
  if (attachments.warnings.length > 0) await message.reply(attachments.warnings.join('\n'));
  return true;
}

function scheduleGrowingChildSnapshot(snapshot = null) {
  if (!pool) return;
  if (growingChildSnapshotTimer) clearTimeout(growingChildSnapshotTimer);
  growingChildSnapshotTimer = setTimeout(async () => {
    growingChildSnapshotTimer = null;
    try {
      const payload = snapshot || growingChild?.getAdminSnapshot() || {};
      await pool.query(`INSERT INTO growing_child_admin_snapshot(id,snapshot,updated_at)
        VALUES(1,$1::jsonb,NOW()) ON CONFLICT(id) DO UPDATE SET snapshot=EXCLUDED.snapshot,updated_at=NOW()`, [JSON.stringify(payload)]);
    } catch (err) {
      console.error('[GrowingChild] Failed to publish admin snapshot:', err.message);
    }
  }, 500);
  growingChildSnapshotTimer.unref?.();
}

function initializeGrowingChild() {
  if (growingChild) return growingChild;
  growingChild = new GrowingChildAI({
    sendOwnerDM: sendGrowingChildOwnerDM,
    sendChannelMessage: sendGrowingChildChannelMessage,
    sendMinecraftMessage: sendGrowingChildMinecraftMessage,
    generateWithAI: GEMINI_API_KEY ? generateGrowingChildPhrase : null,
    allowedDiscordChannelId: DISCORD_CHAT_CHANNEL_ID,
    isExternalAIEnabled: () => Boolean(GEMINI_API_KEY && runtimeSettings.geminiEnabled),
    onStateChanged: scheduleGrowingChildSnapshot
  });
  growingChild.setMinecraftPublicSpeechEnabled(runtimeSettings.childPublicSpeech);
  growingChild.start();
  console.log('[GrowingChild] Learning system started.');
  return growingChild;
}

async function generateGrowingChildPhrase({
  reason,
  emotion,
  contextWords,
  selectedWords,
  learnedWords,
  grammarWords,
  candidateCount = 5,
  contextMessages = [],
  memories = [],
  playerStyle = null,
  responseExamples = []
}) {
  if (!GEMINI_API_KEY || !runtimeSettings.geminiEnabled) return null;

  const replyInstruction = reason === 'reaction' && contextWords.length > 0
    ? `Reply naturally to a Minecraft message whose known context is: ${contextWords.join(', ')}.`
    : 'Write a casual standalone Minecraft chat message.';
  const selectedWordLine = selectedWords.length > 0
    ? `Try to include at least ${Math.min(2, selectedWords.length)} of these learned topic words: ${selectedWords.join(', ')}.`
    : 'Use at least one specific learned topic word.';
  const learnedLanguageIsReliable = playerStyle &&
    Number(playerStyle.languageConfidence || 0) >= 0.35 &&
    playerStyle.language &&
    !/(?:unknown|undetermined)/i.test(playerStyle.language);
  const preferredLanguage = learnedLanguageIsReliable ? playerStyle.language : 'English';
  const responseWordRange = playerStyle?.responseLength === 'short'
    ? '3 to 6'
    : playerStyle?.responseLength === 'detailed' ? '7 to 12' : '4 to 9';
  const prompt = [
    replyInstruction,
    `Mood: ${emotion}.`,
    `Write ${candidateCount} different coherent ${preferredLanguage} sentences of ${responseWordRange} words.`,
    'Put each sentence on its own line. No numbering, bullets, quotes, labels, or explanations.',
    selectedWordLine,
    'Prefer a direct, natural reply that clearly responds to the latest message.',
    'You may use any words from the learned vocabulary plus basic grammar words.',
    'Do not return empty generic phrases such as "what is this", "what is that", or "I do not know".',
    'Do not force unrelated words together or produce nonsense.',
    'Do not copy or closely paraphrase a message you have seen.',
    'Do not preserve the order of the topic words. Use them as ingredients, not as a quote.',
    'Every sentence must feel complete, with a clear small thought.',
    'Do not add names, numbers, coordinates, commands, quotes, labels, emojis, or explanations.',
    contextMessages.length
      ? `Recent conversation (oldest to newest):\n${contextMessages.map(item => `${item.role}: ${item.content}`).join('\n')}`
      : '',
    memories.length
      ? `Relevant memory:\n${memories.map(item => `${item.kind}/${item.fact_key}: ${item.fact_value} (confidence ${item.confidence})`).join('\n')}`
      : '',
    playerStyle
      ? `Player communication profile: use a ${playerStyle.tone} tone and ${playerStyle.responseLength} response length; reply language ${preferredLanguage} (detected ${playerStyle.language}, confidence ${Math.round(Number(playerStyle.languageConfidence || 0) * 100)}%); evidence quality ${playerStyle.learningStatus}; observed signals: ${(playerStyle.signals || []).join(', ') || 'none'}.${playerStyle.adminNotes ? ` Administrator note: ${playerStyle.adminNotes}` : ''}`
      : '',
    responseExamples.length
      ? `Administrator-approved examples for similar messages. Follow their intent and style without copying unrelated details:\n${responseExamples.map(item => `Player: ${item.trigger_text}\nBot: ${item.response_text}`).join('\n')}`
      : '',
    'Basic grammar words:',
    grammarWords.join(', '),
    'Topic words:',
    selectedWords.join(', '),
    'Learned vocabulary:',
    learnedWords.join(', ')
  ].join('\n');

  return askGemini(prompt, {
    systemInstruction:
      'You write short, natural Minecraft chat sentences under strict vocabulary constraints. Return only plain text candidate sentences, one per line.',
    temperature: 0.45,
    maxOutputTokens: 180,
    maxResponseLength: 500
  });
}

function loginDiscord() {
  if (!DISCORD_BOT_TOKEN || discordClient.isReady() || discordLoginInProgress) return;

  discordLoginInProgress = true;
  console.log('[Discord] Attempting to login with token...');
  discordClient.login(DISCORD_BOT_TOKEN)
    .then(() => {
      console.log('[Discord] Login promise resolved');
    })
    .catch(err => {
      console.error('[Discord] Login failed:', err.message);
      console.error('[Discord] Full error:', err);

      if (!discordLoginRetryTimer) {
        console.log('[Discord] Retrying login in 15 seconds...');
        discordLoginRetryTimer = setTimeout(() => {
          discordLoginRetryTimer = null;
          loginDiscord();
        }, 15_000);
      }
    })
    .finally(() => {
      discordLoginInProgress = false;
    });
}

if (DISCORD_BOT_TOKEN) {
  loginDiscord();

  // Debug event removed to reduce log noise

  discordClient.on('warn', message => {
    console.log(`[Discord WARN] ${message}`);
  });

  discordClient.on('error', error => {
    console.error('[Discord ERROR]', error);
  });

  // Add a Delete button to every message the bot sends in a direct message.
  discordClient.on('messageCreate', message => {
    if (
      message.author?.id !== discordClient.user?.id ||
      !message.channel?.isDMBased?.()
    ) {
      return;
    }

    setTimeout(async () => {
      try {
        const current = await message.channel.messages.fetch(message.id);
        await ensureDMDeleteButton(current);
      } catch (err) {
        if (err.code !== 10008) {
          console.error('[Discord] Failed to add DM delete button:', err.message);
        }
      }
    }, 750);
  });

  // Update to shard-level events for discord.js v14
  discordClient.on('shardDisconnect', (event, shardId) => {
    console.log(`[Discord SHARD DISCONNECT] shard ${shardId}`, event);
  });

  discordClient.on('shardReconnecting', (shardId) => {
    console.log(`[Discord SHARD RECONNECTING] Attempting to reconnect shard ${shardId}...`);
  });

  discordClient.on('invalidated', () => {
    console.log('[Discord INVALIDATED] Session invalidated, need to reconnect');
  });

  // FIX: correct event name
  discordClient.on('ready', async () => {
    if (discordLoginRetryTimer) {
      clearTimeout(discordLoginRetryTimer);
      discordLoginRetryTimer = null;
    }
    console.log(`[Discord] Bot logged in as ${discordClient.user.tag}`);
    console.log(`[Discord] Bot ID: ${discordClient.user.id}`);
    console.log(`[Discord] Guilds: ${discordClient.guilds.cache.size}`);
    restoreDialogTimers().catch(err => console.error('[Whisper] Failed to restore dialog timers:', err.message));
    await recordSystemLog({
      level: 'info',
      category: 'discord',
      message: `Discord bot ready as ${discordClient.user.tag}.`,
      details: { guilds: discordClient.guilds.cache.size }
    });

    try {
      updateDiscordPresence({ force: true });
      console.log('[Discord] Presence update started');
    } catch (presenceErr) {
      console.error('[Discord] Failed to set presence:', presenceErr.message);
    }

    // Check if we can see the configured channel
    try {
      const channel = await discordClient.channels.fetch(DISCORD_CHANNEL_ID);
      console.log(`[Discord] Channel found: ${channel.name} (${channel.id})`);
      console.log(`[Discord] Channel type: ${channel.type}`);
      console.log(`[Discord] Bot permissions in channel: ${channel.permissionsFor(discordClient.user).toArray().join(', ')}`);
    } catch (channelErr) {
      console.error('[Discord] ❌ Failed to fetch channel:', channelErr.message);
      console.error('[Discord] This means the bot cannot see the configured channel!');
    }

    try {
      await migratePlayerHeadEmojisToApplication();
      await redrawRequestedPlayerHeadEmojis();
    } catch (err) {
      console.error('[PlayerHeads] Failed to migrate guild emojis to the application:', err.message);
    }

    await initDatabase();
    startObsidianDailyReportScheduler();
    await loadRuntimeSettingsFromDB();
    await saveAdminSettings(runtimeSettings);
    await runtimeBootResetPromise;
    await resetAccountRuntimeStatusesForBoot();
    try {
      await registerApplicationCommands();
    } catch (err) {
      console.error('[Discord] Failed to register application commands:', err.message);
      console.error('[Discord] Command registration details:', err.rawError || err);
    }
    await migrateWhitelistToDB();
    // Reload whitelist after migration
    const wl = await loadWhitelistFromDB();
    if (Array.isArray(wl)) {
      setWhitelistMemory(wl);
    }
    reconcileWhitelistedPlayerHeadEmojis().catch(err => {
      console.error('[PlayerHeads] Initial skin synchronization failed:', err.message);
    });
    if (!playerHeadSkinSyncInterval) {
      playerHeadSkinSyncInterval = setInterval(() => {
        reconcileWhitelistedPlayerHeadEmojis().catch(err => {
          console.error('[PlayerHeads] Periodic skin synchronization failed:', err.message);
        });
      }, PLAYER_HEAD_SKIN_SYNC_INTERVAL_MS);
      playerHeadSkinSyncInterval.unref?.();
      console.log(`[PlayerHeads] Skin synchronization interval started (${Math.round(PLAYER_HEAD_SKIN_SYNC_INTERVAL_MS / 60_000)} minutes)`);
    }
    initializeGrowingChild();
    if (!mineflayerStarted) {
      mineflayerStarted = true;
      const defaultAccountState = await pool.query(
        'SELECT enabled FROM bot_accounts WHERE id=$1::uuid AND deleted_at IS NULL',
        [DEFAULT_ACCOUNT_ID]
      );
      const defaultAccountEnabled = defaultAccountState.rows[0]?.enabled !== false;
      shouldReconnect = defaultAccountEnabled;
      if (defaultAccountEnabled) createBot();
      else console.log('[Accounts] Default Minecraft profile is stopped; automatic startup skipped.');
    }
    await startBotStatusSnapshotWriter();
    await waitBeforeStartingSecondaryAccounts();
    await initializeMultiAccountManager();
    await playerInfoBackfill.start();

    console.log('[Discord] Bot is ready and waiting for interactions...');

    // Load or create the persistent status message even when Minecraft is
    // offline and never reaches the spawn event.
    await ensureStatusMessage();
    await updateStatusMessage();
    await ensureAdminPanelDM();
    await updateAdminPanel();
    await restoreObsidianStatsUpdaters();
    ensureObsidianStatsWatchdog();

    // Start global status update interval (updates every 3 seconds)
    if (!statusUpdateInterval) {
      statusUpdateInterval = setInterval(updateStatusMessage, 3000);
      console.log('[Discord] Status update interval started');
    }
    if (!adminPanelUpdateInterval) {
      adminPanelUpdateInterval = setInterval(() => {
        updateAdminPanel({ force: false }).catch(() => {});
      }, 10_000);
      console.log('[Discord] Admin panel update interval started');
    }
    // TPS history must not depend on the admin panel being open on its main
    // view, or the 7-day averages get gaps.
    if (!tpsSampleInterval) {
      tpsSampleInterval = setInterval(() => {
        recordTpsSample().catch(() => {});
      }, 60_000);
    }
    if (!siteGameChatOutboxInterval) {
      siteGameChatOutboxInterval = setInterval(() => {
        processBotCommands().catch(err => {
          console.error('[Command Bus] Worker failed:', err.message);
          recordSystemLog({
            level: 'error',
            category: 'command_bus',
            message: 'Command bus worker failed.',
            details: { error: err.message }
          }).catch(() => {});
        });
        processManagedAccountCommands().catch(err => {
          console.error('[Command Bus] Managed account worker failed:', err.message);
        });
        processSiteGameChatOutbox().catch(err => {
          console.error('[Site Chat] Outbox worker failed:', err.message);
        });
      }, 1000);
      console.log('[Command Bus] Worker started');
      await recordSystemLog({
        level: 'info',
        category: 'command_bus',
        message: 'Command bus worker started.'
      });
    }

    // Flush any pending auth links captured before client was ready
    if (pendingAuthLinks.length > 0) {
      const links = pendingAuthLinks.splice(0);
      for (const url of links) {
        try { await sendAuthLinkToDiscord(url); } catch {}
      }
    }

    if (pendingOwnerDMs.length > 0) {
      const messages = pendingOwnerDMs.splice(0);
      for (const message of messages) {
        await sendOwnerDM(message.title, message.description, message.color);
      }
    }

    // Start channel cleaner
    if (!channelCleanerInterval) {
      channelCleanerInterval = setInterval(async () => {
        try {
          const channel = await discordClient.channels.fetch(DISCORD_CHANNEL_ID);
          if (channel && channel.isTextBased()) {
            const messages = await channel.messages.fetch({ limit: 100 });
            const twoWeeksAgo = Date.now() - 14 * 24 * 60 * 60 * 1000;
            const messagesToDelete = messages.filter(msg => {
              if (msg.id === statusMessage?.id) return false;
              if (excludedMessageIds.includes(msg.id)) return false;
              // Interactive panels have their own exact two-minute lifetime.
              // The periodic channel cleaner must not delete them early.
              if (temporaryInteractionMessages.has(msg.id)) return false;
              if (msg.createdTimestamp < twoWeeksAgo) return false; // cannot bulk delete older than 14 days
              const desc = msg.embeds[0]?.description || '';
              const lowerDesc = desc.toLowerCase();
              if (isWhisperClaimEmbed(msg.embeds[0])) return false; // keep pending /msg claim cards
              // Don't delete death-related messages
              if (lowerDesc.includes('died') || lowerDesc.includes('death') || lowerDesc.includes('perished') || lowerDesc.includes('💀') || desc.includes(':skull:')) return false;
              // Don't delete whisper messages and conversations
              if (desc.includes('💬') || lowerDesc.includes('whispered') || desc.includes('⬅️') || desc.includes('➡️') || (msg.embeds[0]?.title && msg.embeds[0].title.startsWith('Conversation with'))) return false;
              return true;
            });
            if (messagesToDelete.size > 0) {
              await channel.bulkDelete(messagesToDelete);
              console.log(`[Discord] Cleaned ${messagesToDelete.size} messages from channel.`);
            }
          }
        } catch (e) {
          console.error('[Discord] Failed to clean channel:', e.message);
        }
      }, 2 * 60 * 1000); // Every 2 minutes
    }
  });
} else {
  // No Discord, start Mineflayer directly
  mineflayerStarted = true;
  initDatabase()
    .then(async () => {
      await loadRuntimeSettingsFromDB();
      const defaultAccountState = await pool.query(
        'SELECT enabled FROM bot_accounts WHERE id=$1::uuid AND deleted_at IS NULL',
        [DEFAULT_ACCOUNT_ID]
      );
      const defaultAccountEnabled = defaultAccountState.rows[0]?.enabled !== false;
      shouldReconnect = defaultAccountEnabled;
      if (defaultAccountEnabled) createBot();
      else console.log('[Accounts] Default Minecraft profile is stopped; automatic startup skipped.');
      await waitBeforeStartingSecondaryAccounts();
      await initializeMultiAccountManager();
      await playerInfoBackfill.start();
    })
    .catch(err => {
      console.error('[DB] Initialization without Discord failed:', err.message);
      // Without a database there is no "Account enabled" checkbox, so keep the
      // legacy always-on startup. With one, never connect unread.
      if (pool) {
        console.log('[Accounts] Default Minecraft profile state is unknown; automatic startup skipped.');
        return;
      }
      shouldReconnect = true;
      createBot();
    });
}


// Function to get nearby players
function getNearbyPlayers() {
  if (!bot || !bot.entity) return [];
  const nearby = [];
  for (const entity of Object.values(bot.entities)) {
    if (!entity || entity.type !== 'player') continue;
    if (!entity.username || entity.username === bot.username) continue;
    if (!entity.position || !bot.entity.position) continue;
    const distance = bot.entity.position.distanceTo(entity.position);
    if (distance <= 300) {
      nearby.push({ username: entity.username, distance: Math.round(distance) });
    }
  }
  return nearby.sort((a, b) => a.distance - b.distance);
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function getNearestPlayerEntity(maxDistance = 300, sourceBot = bot) {
  if (!sourceBot?.entity) return null;
  return Object.values(sourceBot.entities || {})
    .filter(entity =>
      entity &&
      entity.type === 'player' &&
      entity.username &&
      entity.username !== sourceBot.username &&
      entity.position
    )
    .map(entity => ({
      entity,
      distance: sourceBot.entity.position.distanceTo(entity.position)
    }))
    .filter(entry => entry.distance <= maxDistance)
    .sort((a, b) => a.distance - b.distance)[0]?.entity || null;
}

async function lookAtNearestPlayerForDrop(sourceBot = bot) {
  const nearest = getNearestPlayerEntity(300, sourceBot);
  if (!nearest) throw new Error('No nearby player visible to drop the item to.');
  const lookPosition = typeof nearest.position.offset === 'function'
    ? nearest.position.offset(0, 1.4, 0)
    : nearest.position;
  await sourceBot.lookAt(lookPosition, true);
  return nearest.username;
}

// Turns to the nearest player and throws the stack; no open container window
// may be left, or the server ignores the throw
async function tossStackToNearestPlayer(sourceBot, item) {
  try { if (sourceBot.currentWindow) sourceBot.closeWindow(sourceBot.currentWindow); } catch {}
  try { sourceBot.stopDigging?.(); } catch {}
  const targetUsername = await lookAtNearestPlayerForDrop(sourceBot);
  await sleep(250);
  if (typeof sourceBot.tossStack === 'function') {
    await sourceBot.tossStack(item);
  } else {
    await sourceBot.toss(item.type, item.metadata || null, item.count);
  }
  await sleep(1_250);
  return targetUsername;
}

function findInventoryItemForDrop(sourceBot, payload) {
  const slot = Number(payload.slot);
  const name = String(payload.name || '').trim();
  const allSlots = (sourceBot.inventory?.slots || []).filter(Boolean);
  const item = payload.slot != null && Number.isFinite(slot)
    ? allSlots.find(entry => entry.slot === slot)
    : allSlots.find(entry => name && entry.name === name);
  if (!item) throw new Error('Item not found in inventory.');
  return item;
}

async function dropItemToNearestPlayer(item) {
  const farmWasEnabled = farm.getStatus().enabled;
  const farmWasDesired = obsidianStats.desiredEnabled;
  const followStatus = followFeature.getStatus();
  const followTarget = followStatus.enabled ? followStatus.targetUsername : null;
  let minerWasRunning = false;
  let targetUsername = null;

  try {
    // Wait for an in-flight farm cycle to reach a safe boundary so it cannot
    // re-equip items or turn the bot while the stack is being dropped.
    await farm.suspend();
    if (followStatus.enabled) followFeature.stop();
    // The Stone Miner digs, turns the bot and holds the hopper open
    minerWasRunning = await stoneMiner.pause();
    await sleep(350);

    targetUsername = await tossStackToNearestPlayer(bot, item);
  } finally {
    if (minerWasRunning) stoneMiner.resume();
    if (bot?.entity) {
      if (followTarget) {
        followFeature.start(bot, followTarget);
      } else if (farmWasEnabled || farmWasDesired) {
        // Resume through the normal path (protection lever OFF check and
        // supply preflight), and never while the farm is paused for high ping
        // or inside the scheduled-restart preparation window.
        const { hour, minute } = getKyivDateParts();
        if (
          obsidianStats.desiredEnabled &&
          !primaryFarmPausedForHighPing &&
          !isRestartPreparationWindow({ hour, minute })
        ) {
          ensureObsidianFarmRunning(bot).catch(err => {
            console.error('[Obsidian] Farm resume after item drop failed:', err.message);
          });
        }
      }
    }
  }

  return targetUsername;
}



// -------------- SERVER OBSERVER --------------
// One bot at a time watches the server for everyone: player joins and leaves,
// playtime, ping, TPS, public chat and the Discord status. It is WheatMagnate
// while it is in game, otherwise the first other bot in game in account order
// (never the Pearl Loader). Handing the watch over keeps the players' sessions
// open; they are closed only when no bot is left in game.
let observerBot = null;
let observerAccountId = null;
let detachObserverListeners = null;
let primarySpawnedAt = null;

function primaryUsernameKey() {
  return String(bot?.username || config.username || '').toLowerCase();
}

function observerCandidates(goneBot = null) {
  const candidates = [];
  if (bot?.entity && bot !== goneBot && primarySpawnedAt) {
    candidates.push({ accountId: DEFAULT_ACCOUNT_ID, bot, isPrimary: true, spawnedAt: primarySpawnedAt });
  }
  for (const account of multiAccountRegistry?.list?.() || []) {
    if (account.isDefault || account.role === PEARL_LOADER_ROLE) continue;
    const runtime = multiBotManager?.get(account.id);
    const runtimeBot = runtime?.bot;
    if (!runtimeBot?.entity || runtimeBot === goneBot || !runtime.spawnedAt) continue;
    candidates.push({ accountId: account.id, bot: runtimeBot, isPrimary: false, spawnedAt: runtime.spawnedAt });
  }
  return candidates;
}

function startObserverIntervals() {
  if (!playerActivitySyncInterval) {
    playerActivitySyncInterval = setInterval(() => {
      if (!playerActivityJoinEventsReady) return;
      syncPlayerActivityOnlineState().catch(err => {
        console.error('[PlayerActivity] Sync interval failed:', err.message);
      });
    }, 1000);
  }
  if (!playtimeSyncInterval) {
    playtimeSyncInterval = setInterval(() => {
      syncWhitelistPlaytime().catch(err => console.error('[Playtime] Sync interval failed:', err.message));
    }, 30_000);
  }
  // TPS: TAB header/footer first, /tps reply as fallback, world-age measurement otherwise
  if (!tpsTabInterval) tpsTabInterval = setInterval(pollServerTps, 10000);
  playerPing.start();
  playerPing.sample().catch(err => console.error('[PlayerPing] Initial sample failed:', err.message));
}

function stopObserverIntervals() {
  clearInterval(playerActivitySyncInterval);
  playerActivitySyncInterval = null;
  clearInterval(playtimeSyncInterval);
  playtimeSyncInterval = null;
  clearInterval(tpsTabInterval);
  tpsTabInterval = null;
  playerPing.stop();
}

// No bot is left in game: every player seen online is closed at this moment.
// Without it the session history keeps them "online" until their next event,
// which inflated unique-player periods and online history.
function closeObservedPlayerSessions() {
  const observedOnline = lastObservedOnlinePlayerKeys;
  lastObservedOnlinePlayerKeys = null;
  playerActivityJoinEventsReady = false;
  if (observedOnline?.size) {
    Promise.all([...observedOnline.values()].map(username =>
      updatePlayerActivity(username, false, { recordEvent: true })
    ))
      .catch(err => console.error('[PlayerActivity] Disconnect offline flush failed:', err.message));
  }
  if (!multiAccountShuttingDown) {
    syncWhitelistPlaytime([], { allowEmptySnapshot: true })
      .catch(err => console.error('[Playtime] Disconnect flush failed:', err.message));
  }
}

// gone: a bot whose connection has just ended but may still look in game
function refreshObserver({ gone = null } = {}) {
  const next = chooseObserver({
    candidates: observerCandidates(gone),
    currentBot: observerBot === gone ? null : observerBot,
    now: Date.now()
  });
  const nextBot = next?.bot || null;
  if (nextBot === observerBot) return;

  const previousBot = observerBot;
  detachObserverListeners?.();
  detachObserverListeners = null;
  observerBot = nextBot;
  observerAccountId = next?.accountId || null;
  // TPS and game time are measured from one connection's world clock
  resetTpsTracking();
  gameTimePushMonitor.reset();

  if (!nextBot) {
    stopObserverIntervals();
    closeObservedPlayerSessions();
    recordSystemLog({ level: 'warn', category: 'minecraft', message: 'No bot is in game to watch the server.' }).catch(() => {});
    updateStatusMessage().catch(() => {});
    return;
  }

  detachObserverListeners = attachObserverListeners(nextBot);
  recordSystemLog({
    level: 'info',
    category: 'minecraft',
    message: `${nextBot.username} watches the server.`,
    details: { accountId: observerAccountId, previous: previousBot?.username || null }
  }).catch(() => {});

  if (previousBot) {
    // The new observer has been in game for a while, so its player list is
    // complete: the sessions go on, and the next sync only applies the joins
    // and leaves that happened during the handover
    playerActivityJoinEventsReady = true;
    syncPlayerActivityOnlineState()
      .then(() => syncWhitelistPlaytime())
      .catch(err => console.error('[PlayerActivity] Sync after observer handover failed:', err.message));
  } else {
    // A fresh view of the server: startup playerJoined packets are incremental,
    // so the first authoritative sync waits for the list to settle and also
    // repairs rows left online by a dead process
    playerActivityJoinEventsReady = false;
    playerActivityReconciliationPending = true;
    setTimeout(async () => {
      // A short-lived connection may end before this delayed callback. Never
      // let its stale startup task authorize or reconcile a replacement bot.
      if (observerBot !== nextBot || !nextBot.entity) return;
      try {
        playerActivityJoinEventsReady = true;
        await syncPlayerActivityOnlineState();
        await syncWhitelistPlaytime();
      } catch (err) {
        console.error('[PlayerActivity] Initial sync after spawn failed:', err.message);
      }
    }, 3000);
  }
  startObserverIntervals();
  updateStatusMessage().catch(() => {});
}

// Picks up settling bots (the primary taking the watch back) and connections
// that ended without an event reaching here
setInterval(() => {
  try {
    refreshObserver();
  } catch (err) {
    console.error('[Observer] Refresh failed:', err.message);
  }
}, 1000).unref?.();

function getOnlineWhitelistUsernames() {
  if (!observerBot || !observerBot.players) return [];
  const usernames = Object.values(observerBot.players)
    .map(player => player.username)
    .filter(username => username && isWhitelistedPlayer(username));
  if (
    observerBot.username &&
    observerBot.entity &&
    isWhitelistedPlayer(observerBot.username, observerBot.player?.uuid || null) &&
    !usernames.some(username => username.toLowerCase() === observerBot.username.toLowerCase())
  ) {
    usernames.push(observerBot.username);
  }
  return usernames;
}

function addObservedOnlineUsername(usernames, rawUsername) {
  const username = String(rawUsername || '').trim();
  if (!/^[A-Za-z0-9_]{1,32}$/.test(username)) return;
  const key = username.toLowerCase();
  if (!usernames.has(key)) {
    usernames.set(key, username);
  }
}

function getOnlinePlayerUsernames() {
  if (!observerBot) return [];
  const usernames = new Map();

  for (const player of Object.values(observerBot.players || {})) {
    addObservedOnlineUsername(usernames, player?.username);
  }

  for (const player of Object.values(observerBot.tablist?.players || {})) {
    addObservedOnlineUsername(usernames, player?.username);
    addObservedOnlineUsername(usernames, player?.profile?.name);
  }

  return [...usernames.values()];
}

function getOnlinePlayerUuid(username) {
  const usernameKey = String(username || '').toLowerCase();
  if (!usernameKey || !observerBot) return null;

  const player = Object.values(observerBot.players || {}).find(candidate =>
    String(candidate?.username || '').toLowerCase() === usernameKey
  );
  if (player?.uuid) return dashedMinecraftUuid(player.uuid);

  const tablistEntry = Object.entries(observerBot.tablist?.players || {}).find(([, candidate]) =>
    [candidate?.username, candidate?.profile?.name].some(name =>
      String(name || '').toLowerCase() === usernameKey
    )
  );
  if (!tablistEntry) return null;
  const [tablistKey, tablistPlayer] = tablistEntry;
  return dashedMinecraftUuid(
    tablistPlayer?.uuid || tablistPlayer?.profile?.id || tablistKey
  );
}

function getOnlinePlayerUsernameByUuid(value) {
  const uuid = dashedMinecraftUuid(value);
  if (!uuid || !observerBot) return null;
  const compactUuid = uuid.replace(/-/g, '');
  const directPlayer = Object.values(observerBot.players || {}).find(candidate =>
    dashedMinecraftUuid(candidate?.uuid)?.replace(/-/g, '') === compactUuid
  );
  if (directPlayer?.username) return directPlayer.username;

  const tablistEntry = Object.entries(observerBot.tablist?.players || {}).find(([key, candidate]) =>
    [candidate?.uuid, candidate?.profile?.id, key].some(candidateUuid =>
      dashedMinecraftUuid(candidateUuid)?.replace(/-/g, '') === compactUuid
    )
  );
  return tablistEntry?.[1]?.username || tablistEntry?.[1]?.profile?.name || null;
}

async function syncPlayerActivityOnlineState() {
  if (!pool || !observerBot || playerActivitySyncRunning) return;

  playerActivitySyncRunning = true;
  try {
    const observerUsername = String(observerBot.username || '').toLowerCase();
    // WheatMagnate is never counted as a player; the other bots always are,
    // whichever bot watches, so handing the watch over logs no false joins
    const botUsername = primaryUsernameKey();
    const observedUsernames = getOnlinePlayerUsernames();
    const hasAnyObservedPlayers = observedUsernames.length > 0;
    const hasObservedSelf = observerUsername && observedUsernames.some(username => username.toLowerCase() === observerUsername);
    if (!hasAnyObservedPlayers && lastObservedOnlinePlayerKeys) {
      console.warn('[PlayerActivity] Skipping offline sync because Mineflayer returned an empty player snapshot.');
      return;
    }

    const onlineUsernames = observedUsernames
      .filter(username => username.toLowerCase() !== botUsername);
    const onlineByKey = new Map(onlineUsernames.map(username => [username.toLowerCase(), username]));
    const onlineKeys = new Set(onlineByKey.keys());
    // Joins and leaves keep arriving while the writes below are awaited. Judge
    // departures against the players observed when this sync started, and
    // re-check the live list before writing one, so a stale snapshot never
    // logs a false leave over a fresh join.
    const syncBot = observerBot;
    const previouslyObserved = lastObservedOnlinePlayerKeys ? new Map(lastObservedOnlinePlayerKeys) : null;
    const liveOnlineKeys = () => new Set(getOnlinePlayerUsernames().map(username => username.toLowerCase()));

    const heartbeatAt = Date.now();
    for (const key of playerActivityHeartbeats.keys()) {
      if (!onlineKeys.has(key)) playerActivityHeartbeats.delete(key);
    }
    const dueUsernames = onlineUsernames.filter(username => {
      const key = username.toLowerCase();
      const previous = playerActivityHeartbeats.get(key);
      return !previous
        || !previouslyObserved?.has(key)
        || previous.uuid !== (getOnlinePlayerUuid(username) || null)
        || heartbeatAt - previous.at >= PLAYER_ACTIVITY_HEARTBEAT_MS;
    });
    const activityUpdates = await Promise.all(dueUsernames.map(async username => {
      const uuid = getOnlinePlayerUuid(username) || null;
      const result = await updatePlayerActivity(username, true, { recordEvent: false, uuid });
      if (result) playerActivityHeartbeats.set(username.toLowerCase(), { at: heartbeatAt, uuid });
      return { username, result };
    }));
    const updatedKeys = new Set(dueUsernames.map(username => username.toLowerCase()));
    for (const username of onlineUsernames) {
      if (!updatedKeys.has(username.toLowerCase())) playerInfoFirstJoinCheck?.playerJoined(username);
    }
    activityUpdates.forEach(({ username, result }) => {
      if (result?.created) playerInfoFirstJoinCheck?.enqueue(username);
      playerInfoFirstJoinCheck?.playerJoined(username);
    });
    // The connection ended or was replaced meanwhile; its end handler owns
    // the offline flush and the next connection builds its own snapshot.
    if (observerBot !== syncBot) return;

    if (previouslyObserved) {
      // Iterate keys, not [key, value] entries: entries never matched, so a
      // missed playerLeft (or a stale online write racing it) was never healed.
      const stillOnline = liveOnlineKeys();
      const leftUsernames = [...previouslyObserved.keys()]
        .filter(key => !onlineKeys.has(key) && !stillOnline.has(key))
        .map(key => previouslyObserved.get(key))
        .filter(Boolean);
      await Promise.all(leftUsernames.map(async username => {
        await updatePlayerActivity(username, false, { recordEvent: true });
        playerInfoFirstJoinCheck?.playerLeft(username);
      }));
    }

    // Only a settled post-spawn snapshot may invalidate persisted presence.
    // Startup playerJoined packets are incremental and used to set
    // lastObservedOnlinePlayerKeys, which previously skipped this repair.
    if (playerActivityReconciliationPending && playerActivityJoinEventsReady && hasObservedSelf) {
      playerActivityReconciliationPending = !(await reconcileStaleOnlinePlayers(new Set([...onlineKeys, ...liveOnlineKeys()])));
    }

    if (onlineUsernames.length > 0 || hasObservedSelf || lastObservedOnlinePlayerKeys) {
      lastObservedOnlinePlayerKeys = onlineByKey;
    }
  } catch (err) {
    console.error('[PlayerActivity] Failed to synchronize online state:', err.message);
  } finally {
    playerActivitySyncRunning = false;
  }
}

// Corrects player_activity rows left is_online=TRUE by an ungraceful restart
// (crash/OOM/force-kill) that never reached the bot 'end' handler's offline
// flush. Only runs once, on the first successful sync after process start.
async function reconcileStaleOnlinePlayers(onlineKeys) {
  if (!pool) return false;
  try {
    const staleResult = await pool.query(
      'SELECT username FROM player_activity WHERE is_online = TRUE'
    );
    const staleUsernames = staleResult.rows
      .map(row => row.username)
      .filter(username => username && !onlineKeys.has(username.toLowerCase()));
    if (!staleUsernames.length) return true;
    console.warn(`[PlayerActivity] Clearing ${staleUsernames.length} stale online record(s) left by an ungraceful restart:`, staleUsernames.join(', '));
    const results = await Promise.all(staleUsernames.map(async username => {
      const result = await updatePlayerActivity(username, false, { recordEvent: true });
      playerInfoFirstJoinCheck?.playerLeft(username);
      return result;
    }));
    return results.every(result => result?.isOnline === false);
  } catch (err) {
    console.error('[PlayerActivity] Failed to reconcile stale online records:', err.message);
    return false;
  }
}

const {
  syncWhitelistPlaytime,
  getWhitelistPlaytime,
  searchNonWhitelistPlaytime,
  parsePlaytime,
  formatPlaytime,
  buildPlaytimeComponents,
  buildWhitelistPlaytimeMessage,
  normalizePlaytimePeriod,
  setPlayerPlaytime
} = createPlaytimeFeature({
  pool,
  ensurePlayerIdentity: username => ensureMinecraftProfileIdentity(username, { source:'playtime update' }),
  getOnlinePlayerUsernames,
  getPlayerHeadEmoji,
  statusEmojis: STATUS_EMOJIS,
  uiButtonEmojis: { ...UI_BUTTON_EMOJIS, search: STATUS_BUTTON_EMOJIS.seen }
});

function getOnlinePlayerPings() {
  if (!observerBot) return [];
  const players = Object.values(observerBot.players || {}).map(player => ({
    username: player?.username,
    uuid: dashedMinecraftUuid(player?.uuid),
    ping: player?.ping
  }));
  for (const [key, player] of Object.entries(observerBot.tablist?.players || {})) {
    players.push({
      username: player?.username || player?.profile?.name,
      uuid: dashedMinecraftUuid(player?.uuid || player?.profile?.id || key),
      ping: player?.ping
    });
  }
  return players;
}

const playerPing = createPlayerPingFeature({
  pool,
  getPlayers: getOnlinePlayerPings,
  getBotUsername: () => observerBot?.username || null
});

const discordPlayerInfoFetchTimers = new Map();

function clearDiscordPlayerInfoFetch(metric, username) {
  const key = `${metric}:${String(username || '').toLowerCase()}`;
  const timers = discordPlayerInfoFetchTimers.get(key) || [];
  timers.forEach(timer => clearTimeout(timer));
  discordPlayerInfoFetchTimers.delete(key);
}

function scheduleDiscordPlayerInfoFetch({ metric,username,channel,requestedAt }) {
  const key = `${metric}:${String(username || '').toLowerCase()}`;
  clearDiscordPlayerInfoFetch(metric, username);
  if (!channel?.messages?.fetch) {
    console.warn(`[PlayerInfo] Cannot fetch Discord responses for ${username}: channel history is unavailable.`);
    return;
  }

  const timers = [1_500, 4_000, 8_000, 15_000].map((delay, index, delays) => {
    const timer = setTimeout(async () => {
      if (!discordPlaytimeImport.pending.has(key)) {
        clearDiscordPlayerInfoFetch(metric, username);
        return;
      }
      try {
        const recent = await channel.messages.fetch({ limit:25 });
        const candidates = [...recent.values()]
          .filter(candidate => isDiscordApplicationMessage(candidate))
          .filter(candidate => isTrustedPlaytimeBot(candidate, {
            botId:PLAYTIME_LOOKUP_DISCORD_BOT_ID,
            botName:PLAYTIME_LOOKUP_DISCORD_BOT_NAME
          }))
          .filter(candidate => !Number.isFinite(Number(candidate.createdTimestamp)) || Number(candidate.createdTimestamp) >= Number(requestedAt || 0) - 1_000)
          .sort((first, second) => Number(first.createdTimestamp || 0) - Number(second.createdTimestamp || 0));
        for (const candidate of candidates) {
          if (await discordPlaytimeImport.handle(candidate)) break;
        }
        if (!discordPlaytimeImport.pending.has(key)) clearDiscordPlayerInfoFetch(metric, username);
        else if (index === delays.length - 1) {
          console.warn(`[PlayerInfo] No readable Discord ${metric} response found for ${username} after REST retries.`);
          clearDiscordPlayerInfoFetch(metric, username);
        }
      } catch (error) {
        console.error(`[PlayerInfo] Could not fetch Discord channel history for ${username}:`, error?.message || error);
        if (index === delays.length - 1) clearDiscordPlayerInfoFetch(metric, username);
      }
    }, delay);
    timer.unref?.();
    return timer;
  });
  discordPlayerInfoFetchTimers.set(key, timers);
}

async function markPlayerInfoLookupUnavailable(username, { reason = 'user_not_found' } = {}) {
  if (!pool) return { error:'Database not configured' };
  const safeUsername = String(username || '').trim();
  const safeReason = reason === 'join_date_null' ? 'join_date_null' : 'user_not_found';
  if (!/^[A-Za-z0-9_]{1,32}$/.test(safeUsername)) return { error:'Invalid Minecraft username.' };
  const result = await pool.query(`
    INSERT INTO player_info_lookup_exclusions
      (username_key,username,reason,source,updated_at)
    VALUES (LOWER($1),$1,$2,'discord',NOW())
    ON CONFLICT (username_key)
    DO UPDATE SET username=EXCLUDED.username,
                  reason=EXCLUDED.reason,
                  source=EXCLUDED.source,
                  updated_at=NOW()
    RETURNING username
  `, [safeUsername,safeReason]);
  return { username:result.rows[0]?.username || safeUsername };
}

const discordPlaytimeImport = createDiscordPlaytimeImport({
  channelId: PLAYTIME_LOOKUP_DISCORD_CHANNEL_ID,
  botId: PLAYTIME_LOOKUP_DISCORD_BOT_ID,
  botName: PLAYTIME_LOOKUP_DISCORD_BOT_NAME,
  parsePlaytime,
  saveMetric: async (metric, username, observedValue) => {
    if (metric === 'playtime') return reconcileObservedPlaytime(username, observedValue);
    if (metric === 'joinDate') return reconcileObservedJoinDate(username, observedValue);
    if (metric === 'lastSeen') return reconcileObservedLastSeen(username, observedValue);
    if (metric === 'messages') return reconcileObservedMessages(username, observedValue);
    return { error:`Unsupported player information metric: ${metric}` };
  },
  saveUnavailable:markPlayerInfoLookupUnavailable,
  onDiagnostic: async event => {
    if (event.stage === 'pending') {
      console.log(`[PlayerInfo] Waiting for Discord ${event.metric} response for ${event.username}.`);
      if (event.metric === 'playtime' || event.metric === 'joinDate' || event.metric === 'messages') {
        try {
          await playerInfoObservationStore.requestRefresh(event.metric, event.username);
        } catch (error) {
          console.error(`[PlayerInfo] Could not prepare ${event.metric} refresh for ${event.username}:`, error?.message || error);
        }
      }
      scheduleDiscordPlayerInfoFetch(event);
      return;
    }
    if (event.stage === 'untrusted') {
      console.warn(
        `[PlayerInfo] Ignored Discord application response ${event.messageId || '(no id)'} from ${event.authorName || '(unknown)'}; authorId=${event.authorId || '-'}, applicationId=${event.applicationId || '-'}, pending=${event.pendingCount || 0}.`
      );
      return;
    }
    const candidates = Array.isArray(event.responses)
      ? event.responses.map(candidate => `${candidate.metric}:${candidate.username}`).join(',')
      : '';
    console.warn(
      `[PlayerInfo] Trusted Discord response ${event.messageId || '(no id)'} was ${event.stage}; parsed=${event.responseCount || 0}, candidates=${candidates || '-'}, pending=${event.pendingCount || 0}.`
    );
  },
  onImported: async result => {
    clearDiscordPlayerInfoFetch(result.metric, result.requestedUsername);
    const displayValue = result.metric === 'playtime'
      ? formatPlaytime(result.observedValue)
      : result.observedValue instanceof Date ? result.observedValue.toISOString() : String(result.observedValue);
    console.log(
      `[PlayerInfo] Imported ${result.metric} for ${result.username} from ${PLAYTIME_LOOKUP_DISCORD_BOT_NAME} in Discord: ${displayValue}.`
    );
    await recordSystemLog({
      level:'info',
      category:'admin_data',
      actor:result.requestedBy,
      message:`Imported ${result.metric} for ${result.username} from the Discord lookup channel.`,
      details:{
        metric:result.metric,
        username:result.username,
        requestedUsername:result.requestedUsername,
        observedValue:result.observedValue,
        discordChannelId:PLAYTIME_LOOKUP_DISCORD_CHANNEL_ID,
        sourceBot:PLAYTIME_LOOKUP_DISCORD_BOT_NAME,
        sourceMessageId:result.sourceMessageId
      }
    });
  },
  onUnavailable: async result => {
    for (const metric of ['playtime', 'joinDate', 'lastSeen', 'messages']) {
      clearDiscordPlayerInfoFetch(metric, result.username);
    }
    const reasonText = result.reason === 'join_date_null'
      ? 'Discord returned a null join date'
      : 'Discord user not found';
    console.log(`[PlayerInfo] Removed ${result.username} from missing lookups: ${reasonText}.`);
    await recordSystemLog({
      level:'info',
      category:'admin_data',
      actor:result.requestedBy,
      message:`Removed ${result.username} from missing lookups: ${reasonText}.`,
      details:{
        username:result.username,
        requestedMetric:result.metric,
        reason:result.reason || 'user_not_found',
        discordChannelId:PLAYTIME_LOOKUP_DISCORD_CHANNEL_ID,
        sourceBot:PLAYTIME_LOOKUP_DISCORD_BOT_NAME,
        sourceMessageId:result.sourceMessageId
      }
    });
  }
});

async function refreshWheatMagnatePlaytimeDisplay({ force = false } = {}) {
  const now = Date.now();
  if (!force && now - wheatMagnatePlaytimeCacheAt < 30_000) {
    return wheatMagnatePlaytimeDisplay;
  }

  wheatMagnatePlaytimeCacheAt = now;
  try {
    const playtimeData = await getWhitelistPlaytime();
    if (playtimeData.error) return wheatMagnatePlaytimeDisplay;
    const player = (playtimeData.players || []).find(row =>
      String(row.username || '').toLowerCase() === ADMIN_PANEL_BOT_NAME.toLowerCase()
    );
    if (player) {
      wheatMagnatePlaytimeDisplay = formatPlaytime(player.total_seconds);
    }
  } catch (_) {}

  return wheatMagnatePlaytimeDisplay;
}

function getWheatMagnateStatusLine() {
  return `${getPlayerHeadEmoji(ADMIN_PANEL_BOT_NAME)} **${ADMIN_PANEL_BOT_NAME}** Playtime: **${wheatMagnatePlaytimeDisplay}**`;
}

async function getEffectivePlayerPlaytime(username) {
  if (!pool) return { error: 'Database not configured' };

  const safeUsername = String(username || '').replace(/[^A-Za-z0-9_]/g, '').trim().slice(0, 32);
  if (!safeUsername) return { error: 'Username is required' };

  try {
    const result = await pool.query(`
      WITH identity AS (
        SELECT pa.username, pa.player_uuid
        FROM player_activity pa
        WHERE pa.player_uuid IS NOT NULL
          AND (
            LOWER(pa.username) = LOWER($1)
            OR EXISTS (
              SELECT 1 FROM player_name_history pnh
              WHERE pnh.player_uuid = pa.player_uuid
                AND LOWER(pnh.username) = LOWER($1)
            )
          )
        LIMIT 1
      )
      SELECT COALESCE(identity.username, pt.username) AS username,
             COALESCE(pt.total_seconds, 0) +
               CASE WHEN pt.tracking_since IS NULL THEN 0
                    ELSE GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - tracking_since)))::BIGINT)
               END AS effective_seconds
      FROM player_playtime pt
      LEFT JOIN identity ON TRUE
      WHERE (identity.player_uuid IS NOT NULL AND pt.player_uuid = identity.player_uuid)
         OR (identity.player_uuid IS NULL AND LOWER(pt.username) = LOWER($1))
      LIMIT 1
    `, [safeUsername]);
    const row = result.rows[0];
    return {
      username: row?.username || safeUsername,
      totalSeconds: Number(row?.effective_seconds || 0)
    };
  } catch (err) {
    return { error: err.message };
  }
}

const playerInfoObservationStore = createPlayerInfoObservationStore({ pool });

async function reconcileObservedPlaytime(targetUsername, observedSeconds) {
  if (!pool || !targetUsername || !Number.isFinite(observedSeconds)) return;

  const safeUsername = String(targetUsername || '').replace(/[^A-Za-z0-9_]/g, '').trim().slice(0, 32);
  const safeSeconds = Math.max(0, Math.floor(observedSeconds));
  if (!safeUsername) return;

  try {
    await ensureMinecraftProfileIdentity(safeUsername, { source:'!pt import' });
    const result = await playerInfoObservationStore.withPermission(
      'playtime',
      safeUsername,
      async (client, identity) => {
        const current = await client.query(`
          SELECT pt.username,
                 COALESCE(pt.total_seconds, 0) +
                   CASE WHEN pt.tracking_since IS NULL THEN 0
                        ELSE GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - tracking_since)))::BIGINT)
                   END AS effective_seconds
          FROM player_playtime pt
          WHERE ($2::uuid IS NOT NULL AND pt.player_uuid = $2::uuid)
             OR ($2::uuid IS NULL AND LOWER(pt.username) = LOWER($1))
          LIMIT 1
        `, [identity.username, identity.playerUuid]);
        const currentSeconds = Number(current.rows[0]?.effective_seconds || 0);
        // Minute-rounded replies may match an existing timer closely, but a
        // first observation (including zero) still needs a persisted PT row.
        if (current.rows.length > 0 && Math.abs(currentSeconds - safeSeconds) < 60) {
          return { username: current.rows[0]?.username || identity.username, currentSeconds, unchanged: true };
        }

        const updated = await client.query(`
          WITH updated_by_uuid AS (
            UPDATE player_playtime pt
            SET username = $1,
                total_seconds = $2,
                tracking_since = CASE WHEN pt.tracking_since IS NULL THEN NULL ELSE NOW() END,
                updated_at = NOW()
            WHERE $3::uuid IS NOT NULL AND pt.player_uuid = $3::uuid
            RETURNING username
          ), inserted AS (
            INSERT INTO player_playtime (username, player_uuid, total_seconds)
            SELECT $1, $3::uuid, $2
            WHERE NOT EXISTS (SELECT 1 FROM updated_by_uuid)
            ON CONFLICT (LOWER(username))
            DO UPDATE SET username = EXCLUDED.username,
                          player_uuid = COALESCE(EXCLUDED.player_uuid, player_playtime.player_uuid),
                          total_seconds = EXCLUDED.total_seconds,
                          tracking_since = CASE WHEN player_playtime.tracking_since IS NULL THEN NULL ELSE NOW() END,
                          updated_at = NOW()
            RETURNING username
          )
          SELECT username FROM updated_by_uuid
          UNION ALL
          SELECT username FROM inserted
        `, [identity.username, safeSeconds, identity.playerUuid]);
        return { username: updated.rows[0]?.username || identity.username, currentSeconds, unchanged: false };
      }
    );
    if (!result.allowed || result.value?.unchanged) {
      return {
        username:result.value?.username || result.username || safeUsername,
        unchanged:true
      };
    }
    console.log(
      `[Playtime] ${result.reason === 'site-refresh' ? 'Refreshed' : 'Initially imported'} ${result.value.username} from observed !pt: ${formatPlaytime(result.value.currentSeconds)} -> ${formatPlaytime(safeSeconds)}`
    );
    return { username:result.value.username,unchanged:false };
  } catch (err) {
    console.error('[Playtime] Failed to reconcile observed !pt:', err.message);
    return { error:err.message };
  }
}

async function reconcileObservedJoinDate(targetUsername, observedDate) {
  if (!pool || !targetUsername || !(observedDate instanceof Date) || !Number.isFinite(observedDate.getTime())) {
    return { error:'Invalid observed join date.' };
  }

  const safeUsername = String(targetUsername || '').replace(/[^A-Za-z0-9_]/g, '').trim().slice(0, 32);
  if (!safeUsername) return { error:'Invalid Minecraft username.' };

  try {
    await ensureMinecraftProfileIdentity(safeUsername, { source:'!jd import' });
    const result = await playerInfoObservationStore.withPermission(
      'joinDate',
      safeUsername,
      async (client, identity) => {
        const updated = await client.query(`
          WITH updated_by_uuid AS (
            UPDATE player_activity activity
            SET registration_at = $3::timestamptz
            WHERE $2::uuid IS NOT NULL
              AND activity.player_uuid = $2::uuid
              AND (
                activity.registration_at IS NULL
                OR (activity.registration_at AT TIME ZONE 'UTC')::date
                   IS DISTINCT FROM ($3::timestamptz AT TIME ZONE 'UTC')::date
              )
            RETURNING username
          ), inserted AS (
            INSERT INTO player_activity (username, player_uuid, registration_at)
            SELECT $1::text, $2::uuid, $3::timestamptz
            WHERE NOT EXISTS (
              SELECT 1 FROM player_activity activity
              WHERE ($2::uuid IS NOT NULL AND activity.player_uuid = $2::uuid)
                 OR ($2::uuid IS NULL AND LOWER(activity.username) = LOWER($1::text))
            )
            ON CONFLICT (LOWER(username))
            DO UPDATE SET player_uuid = COALESCE(EXCLUDED.player_uuid, player_activity.player_uuid),
                          registration_at = EXCLUDED.registration_at
            WHERE player_activity.registration_at IS NULL
               OR (player_activity.registration_at AT TIME ZONE 'UTC')::date
                  IS DISTINCT FROM (EXCLUDED.registration_at AT TIME ZONE 'UTC')::date
            RETURNING username
          ), updated_by_name AS (
            UPDATE player_activity activity
            SET registration_at = $3::timestamptz
            WHERE $2::uuid IS NULL
              AND LOWER(activity.username) = LOWER($1::text)
              AND (
                activity.registration_at IS NULL
                OR (activity.registration_at AT TIME ZONE 'UTC')::date
                   IS DISTINCT FROM ($3::timestamptz AT TIME ZONE 'UTC')::date
              )
            RETURNING username
          )
          SELECT username FROM updated_by_uuid
          UNION ALL SELECT username FROM inserted
          UNION ALL SELECT username FROM updated_by_name
        `, [identity.username, identity.playerUuid, observedDate]);
        return {
          username: updated.rows[0]?.username || identity.username,
          unchanged: updated.rowCount === 0
        };
      }
    );
    if (result.allowed && !result.value?.unchanged) {
      console.log(`[JoinDate] ${result.reason === 'site-refresh' ? 'Refreshed' : 'Initially imported'} ${result.value?.username || result.username} from observed !jd: ${observedDate.toISOString()}`);
    }
    return {
      username:result.value?.username || result.username || safeUsername,
      unchanged:!result.allowed || Boolean(result.value?.unchanged)
    };
  } catch (err) {
    console.error('[JoinDate] Failed to reconcile observed !jd:', err.message);
    throw err;
  }
}

async function reconcileObservedMessages(targetUsername, observedCount, { observedAt = null, source = '!messages' } = {}) {
  if (!pool || !targetUsername || !Number.isSafeInteger(observedCount) || observedCount < 0) {
    return { error:'Invalid observed message count.' };
  }

  const safeUsername = String(targetUsername || '').replace(/[^A-Za-z0-9_]/g, '').trim().slice(0, 32);
  if (!safeUsername) return { error:'Invalid Minecraft username.' };
  const safeObservedAt = observedAt == null ? null : new Date(observedAt);
  if (safeObservedAt && !Number.isFinite(safeObservedAt.getTime())) {
    return { error:'Invalid message observation time.' };
  }

  try {
    await ensureMinecraftProfileIdentity(safeUsername, { source:'!messages import' });
    const result = await playerInfoObservationStore.withPermission(
      'messages',
      safeUsername,
      async (client, identity) => client.query(`
        WITH updated_by_uuid AS (
          UPDATE player_activity activity
          SET observed_message_count = $3::bigint,
              observed_message_count_at = COALESCE($4::timestamptz, NOW())
          WHERE $2::uuid IS NOT NULL
            AND activity.player_uuid = $2::uuid
          RETURNING username
        ), inserted AS (
          INSERT INTO player_activity (username, player_uuid, observed_message_count, observed_message_count_at)
          SELECT $1::text, $2::uuid, $3::bigint, COALESCE($4::timestamptz, NOW())
          WHERE NOT EXISTS (SELECT 1 FROM updated_by_uuid)
            AND NOT EXISTS (
              SELECT 1 FROM player_activity activity
              WHERE LOWER(activity.username) = LOWER($1::text)
            )
          ON CONFLICT (LOWER(username))
          DO UPDATE SET player_uuid = COALESCE(EXCLUDED.player_uuid, player_activity.player_uuid),
                        observed_message_count = EXCLUDED.observed_message_count,
                        observed_message_count_at = EXCLUDED.observed_message_count_at
          RETURNING username
        ), updated_by_name AS (
          UPDATE player_activity activity
          SET observed_message_count = $3::bigint,
              observed_message_count_at = COALESCE($4::timestamptz, NOW())
          WHERE LOWER(activity.username) = LOWER($1::text)
            AND NOT EXISTS (SELECT 1 FROM updated_by_uuid)
          RETURNING username
        )
        SELECT username FROM updated_by_uuid
        UNION ALL SELECT username FROM inserted
        UNION ALL SELECT username FROM updated_by_name
      `, [identity.username, identity.playerUuid, observedCount, safeObservedAt])
    );
    if (result.allowed) {
      console.log(`[Messages] ${result.reason === 'site-refresh' ? 'Refreshed' : 'Initially imported'} ${result.username} from ${source}: ${observedCount}`);
    }
    return { username:result.username || safeUsername,unchanged:!result.allowed };
  } catch (err) {
    console.error('[Messages] Failed to reconcile observed !messages:', err.message);
    throw err;
  }
}

async function reconcileObservedLastSeen(targetUsername, observedDate) {
  if (!pool || !targetUsername || !(observedDate instanceof Date) || !Number.isFinite(observedDate.getTime())) {
    return { error:'Invalid observed last-seen date.' };
  }

  const safeUsername = String(targetUsername || '').replace(/[^A-Za-z0-9_]/g, '').trim().slice(0, 32);
  if (!safeUsername) return { error:'Invalid Minecraft username.' };

  try {
    await ensureMinecraftProfileIdentity(safeUsername, { source:'!seen import' });

    const result = await pool.query(`
      WITH identity AS (
        SELECT activity.username,activity.player_uuid
        FROM player_activity activity
        WHERE LOWER(activity.username)=LOWER($1)
           OR (
             activity.player_uuid IS NOT NULL
             AND EXISTS (
               SELECT 1 FROM player_name_history history
               WHERE history.player_uuid=activity.player_uuid
                 AND LOWER(history.username)=LOWER($1)
             )
           )
        ORDER BY (LOWER(activity.username)=LOWER($1)) DESC,
                 activity.is_online DESC,
                 activity.id DESC
        LIMIT 1
      ), target AS (
        SELECT COALESCE(identity.username,$1::text) AS username,
               identity.player_uuid
        FROM (SELECT 1) seed
        LEFT JOIN identity ON TRUE
      )
      INSERT INTO player_activity (username,player_uuid,last_seen,is_online)
      SELECT target.username,target.player_uuid,$2::timestamptz,FALSE
      FROM target
      ON CONFLICT (LOWER(username))
      DO UPDATE SET player_uuid=COALESCE(player_activity.player_uuid,EXCLUDED.player_uuid),
                    last_seen=EXCLUDED.last_seen,
                    registration_at=CASE
                      WHEN player_activity.registration_at > EXCLUDED.last_seen
                       AND NOT EXISTS (
                         SELECT 1 FROM player_info_observation_state observation
                         WHERE observation.metric='joinDate'
                           AND observation.imported=TRUE
                           AND (
                             observation.identity_key='name:' || LOWER(player_activity.username)
                             OR (
                               player_activity.player_uuid IS NOT NULL
                               AND observation.identity_key='uuid:' || LOWER(player_activity.player_uuid::text)
                             )
                           )
                       )
                      THEN NULL
                      ELSE player_activity.registration_at
                    END
      WHERE player_activity.last_seen IS NULL
      RETURNING username,last_seen
    `, [safeUsername, observedDate]);
    if (result.rowCount > 0) {
      console.log(`[LastSeen] Initially imported ${result.rows[0].username} from observed !seen: ${observedDate.toISOString()}`);
    }
    return { username:result.rows[0]?.username || safeUsername,unchanged:result.rowCount === 0 };
  } catch (err) {
    console.error('[LastSeen] Failed to reconcile observed !seen:', err.message);
    throw err;
  }
}

let observedPlayerInfoWriteQueue = Promise.resolve();
let playerInfoFirstJoinCheck = null;

function enqueueObservedPlayerInfoWrite(task) {
  const run = observedPlayerInfoWriteQueue.then(task, task);
  observedPlayerInfoWriteQueue = run.catch(() => {});
  return run;
}

const playerInfoObservation = createPlayerInfoObservation({
  parsePlaytime,
  onResult: result => playerInfoFirstJoinCheck?.observe(result),
  isSourceOnline: source => {
    const sourceKey = String(source || '').toLowerCase();
    return getReadyPlayerInfoCommandSenders().some(context =>
      Object.values(context.bot?.players || {}).some(player =>
        String(player?.username || '').toLowerCase() === sourceKey
      )
    );
  },
  onPlaytime: (targetUsername, observedSeconds) => {
    enqueueObservedPlayerInfoWrite(
      () => reconcileObservedPlaytime(targetUsername, observedSeconds)
    ).catch(() => {});
  },
  onMessages: (targetUsername, observedCount) => {
    enqueueObservedPlayerInfoWrite(
      () => reconcileObservedMessages(targetUsername, observedCount)
    ).catch(() => {});
  },
  onJoinDate: (targetUsername, observedDate) => {
    enqueueObservedPlayerInfoWrite(
      () => reconcileObservedJoinDate(targetUsername, observedDate)
    ).catch(() => {});
  },
  onLastSeen: (targetUsername, observedDate) => {
    enqueueObservedPlayerInfoWrite(
      () => reconcileObservedLastSeen(targetUsername, observedDate)
    ).catch(() => {});
  }
});

function getReadyPlayerInfoCommandSenders() {
  const contexts = multiBotManager?.getAllContexts?.() || [primaryBotContext];
  return listReadyCommandSenders(contexts.filter(context => context.account?.role !== PEARL_LOADER_ROLE));
}

async function loadPlayerInfoBackfillNextRunAt() {
  if (!pool) return null;
  const result = await pool.query(
    'SELECT next_run_at FROM player_info_backfill_schedule WHERE id = 1'
  );
  const nextRunAt = result.rows[0]?.next_run_at;
  const timestamp = nextRunAt instanceof Date ? nextRunAt.getTime() : Date.parse(nextRunAt);
  return Number.isFinite(timestamp) ? timestamp : null;
}

async function savePlayerInfoBackfillNextRunAt(timestamp) {
  if (!pool) return;
  const nextRunAt = new Date(Number(timestamp));
  if (!Number.isFinite(nextRunAt.getTime())) throw new Error('Invalid next player-info run time.');
  await pool.query(`
    INSERT INTO player_info_backfill_schedule(id,next_run_at,updated_at)
    VALUES(1,$1,NOW())
    ON CONFLICT(id) DO UPDATE SET
      next_run_at=EXCLUDED.next_run_at,
      updated_at=NOW()
  `, [nextRunAt]);
}

function sendPlayerInfoBackfillCommand(command, selectedSender) {
  let sender = listReadyCommandSenders([selectedSender])[0] || null;
  if (!sender) sender = pickRandomCommandSender(getReadyPlayerInfoCommandSenders());
  if (!sender) return false;

  const senderBot = sender.bot;
  const senderUsername = senderBot.username || sender.username || sender.account?.username || 'Minecraft';
  if (sender.isPrimary) {
    if (!sendMinecraftChat(command)) return false;
  } else {
    senderBot.chat(command);
    // The primary listener may observe this account's public echo shortly
    // afterwards. Mark the manually mirrored line so it is not archived twice.
    recentlyForwardedGameChat.set(
      `CHAT:${String(senderUsername).toLowerCase()}:${cleanMinecraftChatMessage(command)}`,
      { source: 'player-info-backfill', timestamp: Date.now() }
    );
  }

  sendGameChatMessageToDiscord(senderUsername, command, {
    allowMentions: false,
    source: 'player-info-backfill'
  }).catch(error => {
    console.error('[PlayerInfo] Failed to mirror automatic command:', error.message);
  });
  console.log(`[PlayerInfo] ${senderUsername} sent ${command}.`);
  return true;
}

playerInfoFirstJoinCheck = createPlayerInfoFirstJoinCheck({
  initialDelayMinMs: process.env.PLAYER_INFO_FIRST_JOIN_INITIAL_DELAY_MIN_MS,
  initialDelayMaxMs: process.env.PLAYER_INFO_FIRST_JOIN_INITIAL_DELAY_MAX_MS,
  commandDelayMinMs: process.env.PLAYER_INFO_FIRST_JOIN_COMMAND_DELAY_MIN_MS,
  commandDelayMaxMs: process.env.PLAYER_INFO_FIRST_JOIN_COMMAND_DELAY_MAX_MS,
  globalCommandDelayMs: process.env.PLAYER_INFO_FIRST_JOIN_GLOBAL_COMMAND_DELAY_MS,
  responseTimeoutMs: process.env.PLAYER_INFO_FIRST_JOIN_RESPONSE_TIMEOUT_MS,
  isReady: () => getReadyPlayerInfoCommandSenders().length > 0,
  selectSender: () => pickRandomCommandSender(getReadyPlayerInfoCommandSenders()),
  prepareLookup: async ({ metric, username }) => {
    await playerInfoObservationStore.requestRefresh(metric, username);
    return playerInfoObservation.requestLookup(metric, username, 'first-join');
  },
  onBelowThreshold: ({ metric, targetUsername, firstObservedAt }) => {
    // A brand-new account (young join date) or one with almost no playtime
    // before this visit has no meaningful chat history elsewhere: start its
    // message count at zero from the first join and let our own archive count
    // it, instead of leaving a missing value that queues a !messages lookup.
    if (metric !== 'joinDate' && metric !== 'playtime') return;
    enqueueObservedPlayerInfoWrite(
      () => reconcileObservedMessages(targetUsername, 0, {
        observedAt: firstObservedAt,
        source: 'new-account archive baseline'
      })
    ).catch(() => {});
  },
  sendCommand: (command, _item, sender) => sendPlayerInfoBackfillCommand(command, sender)
});

const playerInfoBackfill = createPlayerInfoBackfill({
  pool,
  minIntervalMs: process.env.PLAYER_INFO_CHECK_MIN_INTERVAL_MS,
  maxIntervalMs: process.env.PLAYER_INFO_CHECK_MAX_INTERVAL_MS,
  initialDelayMinMs: process.env.PLAYER_INFO_CHECK_INITIAL_DELAY_MIN_MS,
  initialDelayMaxMs: process.env.PLAYER_INFO_CHECK_INITIAL_DELAY_MAX_MS,
  commandDelayMinMs: process.env.PLAYER_INFO_CHECK_COMMAND_DELAY_MIN_MS,
  commandDelayMaxMs: process.env.PLAYER_INFO_CHECK_COMMAND_DELAY_MAX_MS,
  loadNextRunAt: loadPlayerInfoBackfillNextRunAt,
  saveNextRunAt: savePlayerInfoBackfillNextRunAt,
  isReady: () => getReadyPlayerInfoCommandSenders().length > 0,
  selectSender: () => pickRandomCommandSender(getReadyPlayerInfoCommandSenders()),
  prepareLookup: async ({ metric, username }) => {
    if (metric !== 'lastSeen') {
      await playerInfoObservationStore.requestRefresh(metric, username);
    }
    return playerInfoObservation.requestLookup(metric, username, 'automatic');
  },
  sendCommand: (command, _item, sender) => sendPlayerInfoBackfillCommand(command, sender)
});

async function beginObsidianFarmSession() {
  // Do not reset the session while writes from the previous run are pending.
  await obsidianStatsWriteQueue;
  obsidianStats.sessionMined = 0;
  obsidianStats.desiredEnabled = true;
  obsidianStats.sessionStartedAt = new Date();
  if (!pool) return;

  try {
    const result = await pool.query(`
      UPDATE obsidian_farm_state
      SET session_mined = 0,
          desired_enabled = TRUE,
          session_started_at = NOW(),
          updated_at = NOW()
      WHERE id = 1
      RETURNING session_mined, total_mined, desired_enabled, session_started_at
    `);
    if (result.rows[0]) {
      obsidianStats = {
        sessionMined: Number(result.rows[0].session_mined) || 0,
        totalMined: Number(result.rows[0].total_mined) || 0,
        retiredPickaxes: obsidianStats.retiredPickaxes,
        retiredPickaxeBlocks: obsidianStats.retiredPickaxeBlocks,
        desiredEnabled: Boolean(result.rows[0].desired_enabled),
        sessionStartedAt: new Date(result.rows[0].session_started_at)
      };
    }
  } catch (err) {
    console.error('[DB] Failed to start obsidian farm session:', err.message);
  }
}

async function setObsidianFarmDesiredEnabled(enabled) {
  obsidianStats.desiredEnabled = Boolean(enabled);
  if (!pool) return;
  try {
    await pool.query(`
      UPDATE obsidian_farm_state
      SET desired_enabled = $1,
          updated_at = NOW()
      WHERE id = 1
    `, [Boolean(enabled)]);
  } catch (err) {
    console.error('[DB] Failed to update obsidian farm desired state:', err.message);
  }
}

async function persistObsidianFarmCoordinates(config = farm.getStatus().config) {
  if (!pool || !config) return;
  await pool.query(`
    UPDATE obsidian_farm_state
    SET target_x = $1,
        target_y = $2,
        target_z = $3,
        target_radius = $4,
        updated_at = NOW()
    WHERE id = 1
  `, [config.x, config.y, config.z, config.maxCauldronDist]);
  await recordFarmAnnotation('settings_changed', 'Farm settings changed', {
    x: config.x, y: config.y, z: config.z, radius: config.maxCauldronDist
  }).catch(() => {});
}

async function clearObsidianFarmCoordinates() {
  if (!pool) return;
  await pool.query(`
    UPDATE obsidian_farm_state
    SET target_x = NULL,
        target_y = NULL,
        target_z = NULL,
        target_radius = NULL,
        updated_at = NOW()
    WHERE id = 1
  `);
}

async function startConfiguredObsidianFarm({ waitForStartMs = 5_000 } = {}) {
  const config = farm.getStatus().config;
  if (!config) throw new Error('Farm coordinates are not configured.');
  if (!bot?.entity) {
    // Keep the operator's intent while Mineflayer reconnects. The spawn
    // handler observes desiredEnabled and resumes the configured farm as soon
    // as the bot is online again.
    await beginObsidianFarmSession();
    return {
      started: false,
      queued: true,
      config
    };
  }

  // Persist the requested state before any Mineflayer interaction. Opening a
  // barrel can wait indefinitely when the server drops the window-open packet;
  // command-bus work must not be held open by that preparation.
  await beginObsidianFarmSession();
  const startingBot = bot;
  ensureObsidianFarmRunning(startingBot, { freshSession: true }).catch(err => {
    console.error('[Obsidian] Manual farm start retry loop failed:', err.message);
  });

  // Give an immediately available lever a chance to start the loop while still
  // acknowledging the site command well inside its command-bus lease.
  const startupDeadline = Date.now() + waitForStartMs;
  while (
    Date.now() < startupDeadline &&
    bot === startingBot &&
    obsidianStats.desiredEnabled &&
    !farm.getStatus().enabled
  ) {
    await new Promise(resolve => setTimeout(resolve, 250));
  }

  return {
    started: farm.getStatus().enabled,
    queued: !farm.getStatus().enabled,
    config: farm.getStatus().config
  };
}

function protectLeverAfterControlStop() {
  setProtectionLeverState(true)
    .catch(err => { console.error('[Obsidian] Protection lever after stop failed:', err.message); return false; })
    .then(protectedState => {
      if (protectedState) return;
      recordSystemLog({
        level: 'warn',
        category: 'obsidian',
        message: 'Obsidian Farm stopped, but the protection lever could not be switched ON.',
        details: { source: 'admin_control' }
      }).catch(() => {});
    });
}

async function toggleObsidianFarmFromControl(requestedEnabled = null) {
  const farmStatus = farm.getStatus();
  const currentlyEnabled = farmStatus.enabled || obsidianStats.desiredEnabled;
  const nextEnabled = typeof requestedEnabled === 'boolean'
    ? requestedEnabled
    : !currentlyEnabled;
  if (!nextEnabled) {
    farm.suspend();
    // Disable auto-resume first so a slow lever response cannot restart the
    // farm while the stop command is still being processed.
    await setObsidianFarmDesiredEnabled(false);
    // The lever waits for the current cycle to reach a safe boundary (a whole
    // obsidian break), so acknowledge the stop now and protect in background.
    protectLeverAfterControlStop();
    await withTimeout(writeBotStatusSnapshot(), 5_000, 'Bot status snapshot timed out').catch(() => {});
    recordFarmAnnotation('pause', 'Farm paused', { source: 'admin_control' }).catch(() => {});
    return {
      enabled: false,
      leverProtection: 'pending',
      sessionMined: obsidianStats.sessionMined
    };
  }

  if (currentlyEnabled) {
    return {
      enabled: true,
      started: farmStatus.enabled,
      queued: !farmStatus.enabled,
      config: farmStatus.config
    };
  }

  if (killAura.getStatus().enabled) {
    killAura.setEnabled(false);
    await persistKillAuraState(DEFAULT_ACCOUNT_ID, {
      desiredEnabled: false,
      selectedMobs: killAura.getStatus().targets
    });
  }
  stoneMiner.stop();
  trader.stop({ flush: false });
  // The start keeps retrying in background; the site only needs the new intent.
  const result = await startConfiguredObsidianFarm({ waitForStartMs: 0 });
  await withTimeout(writeBotStatusSnapshot(), 5_000, 'Bot status snapshot timed out').catch(() => {});
  recordFarmAnnotation('resume', 'Farm resumed', { source: 'admin_control' }).catch(() => {});
  return {
    enabled: true,
    started: result.started,
    queued: result.queued,
    config: result.config
  };
}

function buildObsidianStartEmbed(started, config) {
  return {
    description: started
      ? `${STATUS_EMOJIS.connected} Obsidian farm started at \`(${config.x}, ${config.y}, ${config.z})\`.`
      : `⏳ Obsidian farm start is queued for \`(${config.x}, ${config.y}, ${config.z})\`. The bot will keep checking the ${FARM_EMOJIS.lever} protection lever and start automatically as soon as it is OFF.`,
    color: started ? 65280 : 16776960,
    timestamp: new Date()
  };
}

async function persistObsidianMined() {
  if (!pool) {
    return;
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const result = await client.query(`
      UPDATE obsidian_farm_state
      SET session_mined = session_mined + 1,
          total_mined = total_mined + 1,
          updated_at = NOW()
      WHERE id = 1
      RETURNING session_mined, total_mined, desired_enabled, session_started_at
    `);
    await client.query(`
      INSERT INTO obsidian_farm_daily (farm_date, mined)
      VALUES ((NOW() AT TIME ZONE COALESCE((SELECT timezone FROM obsidian_farm_analytics_settings WHERE id=1), 'Europe/Vilnius'))::date, 1)
      ON CONFLICT (farm_date)
      DO UPDATE SET mined = obsidian_farm_daily.mined + 1,
                    updated_at = NOW()
    `);
    await client.query(`
      INSERT INTO obsidian_farm_hourly (bucket, mined)
      VALUES (date_trunc('hour', NOW()), 1)
      ON CONFLICT (bucket)
      DO UPDATE SET mined = obsidian_farm_hourly.mined + 1,
                    updated_at = NOW()
    `);
    if (result.rows[0]) {
      await client.query(`UPDATE obsidian_farm_goals SET baseline_mined=$1,updated_at=NOW() WHERE baseline_mined IS NULL`, [result.rows[0].total_mined]);
      const reached = await client.query(`UPDATE obsidian_farm_goals SET active=FALSE,reached_at=NOW(),updated_at=NOW()
        WHERE active=TRUE AND reached_at IS NULL AND ($1 - baseline_mined) >= target_total RETURNING id,name,target_total,baseline_mined`, [result.rows[0].total_mined]);
      for (const goal of reached.rows) {
        await client.query(`INSERT INTO obsidian_farm_annotations(event_type,title,details) VALUES('goal_reached',$1,$2::jsonb)`,
          [`Goal reached: ${goal.name}`, JSON.stringify({ goalId: goal.id, targetTotal: String(goal.target_total) })]);
      }
    }
    await client.query('COMMIT');
    if (result.rows[0]) {
      obsidianStats.desiredEnabled = Boolean(result.rows[0].desired_enabled);
      obsidianStats.sessionStartedAt = result.rows[0].session_started_at
        ? new Date(result.rows[0].session_started_at)
        : obsidianStats.sessionStartedAt;
    }
  } catch (err) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    console.error('[DB] Failed to persist obsidian mined count:', err.message);
  } finally {
    if (client) client.release();
  }
}

function recordObsidianMined() {
  // Update displayed counters immediately and serialize persistence in the
  // background so PostgreSQL latency never delays the next farming cycle.
  obsidianStats.sessionMined++;
  obsidianStats.totalMined++;
  obsidianStatsWriteQueue = obsidianStatsWriteQueue
    .then(() => persistObsidianMined())
    .catch(err => {
      console.error('[DB] Obsidian stats queue failed:', err.message);
    });
}

function recordPickaxeRetired({ name = 'pickaxe', blocksMined = 0, countInAverage = false, remainingPercent = null, maxDurability = null }) {
  const completedBlocks = Math.max(0, Number(blocksMined) || 0);
  const durabilityUsed = Number(maxDurability) > 0 && Number.isFinite(Number(remainingPercent))
    ? Number(maxDurability) * Math.max(0, 100 - Number(remainingPercent)) / 100 : null;
  recordFarmAnnotation('pickaxe_changed', 'Pickaxe changed', { name, blocksMined: completedBlocks, remainingPercent, durabilityUsed }).catch(() => {});
  if (pool) pool.query(`INSERT INTO obsidian_farm_tool_usage(tool_name,blocks_mined,durability_used,remaining_percent) VALUES($1,$2,$3,$4)`,
    [name, completedBlocks, durabilityUsed, remainingPercent]).catch(err => console.error('[DB] Failed to persist pickaxe usage:', err.message));
  if (!countInAverage) return;
  obsidianStats.retiredPickaxes++;
  obsidianStats.retiredPickaxeBlocks += completedBlocks;
  if (!pool) return;

  obsidianStatsWriteQueue = obsidianStatsWriteQueue
    .then(() => pool.query(`
      UPDATE obsidian_farm_state
      SET retired_pickaxes = retired_pickaxes + 1,
          retired_pickaxe_blocks = retired_pickaxe_blocks + $1,
          updated_at = NOW()
      WHERE id = 1
    `, [completedBlocks]))
    .catch(err => {
      console.error('[DB] Failed to persist retired pickaxe statistics:', err.message);
    });
}

const OBSIDIAN_DAILY_STATS_CACHE_MS = 60_000;
let obsidianDailyStatsCache = null;

async function getObsidianDailyStats(days = 7) {
  if (!pool) return [];
  // Every open statistics panel refreshes on its own timer; share one query.
  if (obsidianDailyStatsCache && obsidianDailyStatsCache.days === days
    && Date.now() - obsidianDailyStatsCache.loadedAt < OBSIDIAN_DAILY_STATS_CACHE_MS) {
    return obsidianDailyStatsCache.rows;
  }
  try {
    const result = await pool.query(`
      WITH dates AS (
        SELECT generate_series(
          (NOW() AT TIME ZONE 'Europe/Kyiv')::date - ($1::int - 1),
          (NOW() AT TIME ZONE 'Europe/Kyiv')::date,
          INTERVAL '1 day'
        )::date AS farm_date
      )
      SELECT TO_CHAR(dates.farm_date, 'YYYY-MM-DD') AS farm_date,
             COALESCE(stats.mined, 0)::BIGINT AS mined
      FROM dates
      LEFT JOIN obsidian_farm_daily stats USING (farm_date)
      ORDER BY dates.farm_date DESC
    `, [days]);
    const rows = result.rows.map(row => ({
      date: row.farm_date,
      mined: Number(row.mined) || 0
    }));
    obsidianDailyStatsCache = { days, rows, loadedAt: Date.now() };
    return rows;
  } catch (err) {
    console.error('[DB] Failed to load daily obsidian statistics:', err.message);
    return [];
  }
}

function formatCompactCount(value) {
  const count = Math.max(0, Number(value) || 0);
  if (count < 1000) return String(Math.floor(count));
  if (count < 1_000_000) {
    const thousands = count / 1000;
    return `${thousands >= 10 ? Math.floor(thousands) : Math.floor(thousands * 10) / 10}k`;
  }
  const millions = count / 1_000_000;
  return `${millions >= 10 ? Math.floor(millions) : Math.floor(millions * 10) / 10}M`;
}

function formatFullCount(value) {
  const count = Math.max(0, Math.floor(Number(value) || 0));
  return count.toLocaleString('en-US');
}

function formatDurationShort(milliseconds) {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m ${seconds}s`;
}

function formatFoodSupply(food = {}) {
  const entries = Object.entries(food);
  return entries.length > 0
    ? entries.map(([name, count]) => {
        const emoji = FOOD_EMOJIS[name];
        return emoji
          ? `${emoji} x${count}`
          : `${name.replaceAll('_', ' ')} x${count}`;
      }).join(', ')
    : 'None';
}

function formatPickaxeSupply(pickaxes = []) {
  if (pickaxes.length === 0) return 'None';
  const groups = new Map();
  for (const pickaxe of pickaxes) {
    const key = `${pickaxe.name}:${pickaxe.usable ? 'usable' : 'low'}`;
    const group = groups.get(key) || {
      name: pickaxe.name,
      usable: pickaxe.usable,
      count: 0,
      min: 100,
      max: 0
    };
    group.count++;
    group.min = Math.min(group.min, pickaxe.remainingPercent);
    group.max = Math.max(group.max, pickaxe.remainingPercent);
    groups.set(key, group);
  }

  return [...groups.values()].map(group => {
    const durability = Math.abs(group.max - group.min) < 0.05
      ? `${group.max.toFixed(1)}%`
      : `${group.min.toFixed(1)}-${group.max.toFixed(1)}%`;
    const emoji = group.name === 'diamond_pickaxe'
      ? FARM_EMOJIS.diamondPickaxe
      : FARM_EMOJIS.netheritePickaxe;
    return `${emoji} x${group.count} (${durability})`;
  }).join('\n');
}

function getItemEmoji(name) {
  if (ITEM_EMOJIS[name]) return ITEM_EMOJIS[name];
  if (String(name).endsWith('_shulker_box')) return FARM_EMOJIS.shulkerClosed;
  return null;
}

function formatAllItems(items = [], maxLength = 1000) {
  if (!Array.isArray(items) || items.length === 0) return 'Empty';

  const groups = new Map();
  for (const item of items) {
    const hasDurability = Number.isFinite(item.remainingPercent);
    const durabilityKey = hasDurability ? Number(item.remainingPercent).toFixed(1) : '';
    const lowKey = item.usable === false ? 'low' : '';
    const key = `${item.name}:${durabilityKey}:${lowKey}`;
    const group = groups.get(key) || {
      name: item.name,
      count: 0,
      remainingPercent: hasDurability ? Number(item.remainingPercent) : null,
      usable: item.usable
    };
    group.count += Number(item.count) || 0;
    groups.set(key, group);
  }

  const lines = [...groups.values()].map(group => {
    const emoji = getItemEmoji(group.name);
    const label = emoji || group.name.replaceAll('_', ' ');
    const durability = group.remainingPercent == null
      ? ''
      : ` (${group.remainingPercent.toFixed(1)}%)`;
    return `${label} x${group.count}${durability}`;
  });

  const visible = [];
  let length = 0;
  for (const line of lines) {
    const addedLength = line.length + (visible.length > 0 ? 1 : 0);
    if (length + addedLength > maxLength - 30) {
      visible.push(`…and ${lines.length - visible.length} more`);
      break;
    }
    visible.push(line);
    length += addedLength;
  }
  return visible.join('\n');
}

async function buildObsidianStatsEmbed(cachedSupplies = null) {
  const effectiveSupplies = cachedSupplies || latestObsidianStatsSupplies;
  const [farmStatus, dailyStats] = await Promise.all([
    farm.getDetailedStatus(bot, {
      inspectBarrel: false,
      barrel: effectiveSupplies?.barrel || null,
      barrelError: effectiveSupplies?.barrelError || null
    }),
    getObsidianDailyStats(7)
  ]);
  await rememberObsidianSuppliesForSite(farmStatus.supplies);
  const sessionStartedAt = obsidianStats.sessionStartedAt
    ? new Date(obsidianStats.sessionStartedAt)
    : null;
  const sessionMs = sessionStartedAt ? Date.now() - sessionStartedAt.getTime() : 0;
  const sessionHours = sessionMs / 3_600_000;
  const perHour = sessionHours > 0 ? obsidianStats.sessionMined / sessionHours : 0;
  const perMinute = perHour / 60;
  const blocksPerPickaxe = obsidianStats.retiredPickaxes > 0
    ? obsidianStats.retiredPickaxeBlocks / obsidianStats.retiredPickaxes
    : null;
  const inventory = farmStatus.supplies?.inventory;
  const barrel = farmStatus.supplies?.barrel;
  const barrelObservedAt = effectiveSupplies?.observedAt
    ? new Date(effectiveSupplies.observedAt)
    : null;
  const barrelObservedText = barrelObservedAt && !Number.isNaN(barrelObservedAt.getTime())
    ? `Last opened: <t:${Math.floor(barrelObservedAt.getTime() / 1000)}:R>\n`
    : '';
  const barrelDisplay = barrel
    ? `${barrelObservedText}${formatAllItems(barrel.allItems)}`
    : `Unavailable - ${farmStatus.supplies?.barrelError || 'not found'}`;
  const dailyDisplay = dailyStats.length > 0
    ? dailyStats.map(entry => {
        const [year, month, day] = String(entry.date).split('-');
        const label = `${day}.${month}.${year}`;
        return `\`${label}\` — **${formatCompactCount(entry.mined)}**`;
      }).join('\n')
    : 'No daily data yet';
  const compactDailyDisplay = dailyStats.length > 0
    ? dailyStats.map(entry => {
        const [, month, day] = String(entry.date).split('-');
        return `\`${day}.${month}\` **${formatCompactCount(entry.mined)}**`;
      }).join(' | ')
    : dailyDisplay;

  return {
    title: `${FARM_EMOJIS.obsidian} Obsidian Farm Statistics`,
    color: farmStatus.enabled ? 65280 : 16776960,
    fields: [
      {
        name: `${FARM_EMOJIS.obsidian} Blocks mined`,
        value: `Session: **${formatCompactCount(obsidianStats.sessionMined)}**\nAll time: **${formatCompactCount(obsidianStats.totalMined)}**`,
        inline: true
      },
      {
        name: `${STATUS_EMOJIS.playtime} Session`,
        value: `Started: ${sessionStartedAt ? `<t:${Math.floor(sessionStartedAt.getTime() / 1000)}:R>` : '**Not started**'}\nRate:**${perMinute.toFixed(1)}/min** (${formatCompactCount(Math.round(perHour))}/h)\nPickaxe avg: **${blocksPerPickaxe == null ? 'No data' : `${formatCompactCount(Math.round(blocksPerPickaxe))} blocks`}**`,
        inline: true
      },
      {
        name: `${STATUS_EMOJIS.playtime} Last 7 days`,
        value: compactDailyDisplay,
        inline: false
      },
      {
        name: `${STATUS_EMOJIS.serverPing} Status`,
        value: `Running **${farmStatus.enabled ? 'Yes' : 'No'}** | Auto-resume **${obsidianStats.desiredEnabled ? 'Yes' : 'No'}** | ${FARM_EMOJIS.lavaBucket} Phase **${farmStatus.phase}** | Radius **${farmStatus.config?.maxCauldronDist || 5} blocks**`,
        inline: false
      },
      {
        name: `${FARM_EMOJIS.chest} Inventory`,
        value: formatAllItems(inventory?.allItems),
        inline: false
      },
      {
        name: `${FARM_EMOJIS.barrel} Barrel`,
        value: barrelDisplay,
        inline: false
      }
    ],
    footer: {
      text: 'Stats auto-update; barrel snapshot updates when the bot opens it'
    },
    timestamp: new Date()
  };
}

async function buildDetailedObsidianStatsEmbed(cachedSupplies = null) {
  const farmStatus = await farm.getDetailedStatus(bot, cachedSupplies
    ? {
        inspectBarrel: false,
        barrel: cachedSupplies.barrel || null,
        barrelError: cachedSupplies.barrelError || null
      }
    : {});
  await rememberObsidianSuppliesForSite(farmStatus.supplies);
  const config = farmStatus.config;
  const sessionStartedAt = obsidianStats.sessionStartedAt
    ? new Date(obsidianStats.sessionStartedAt)
    : null;
  const sessionMs = sessionStartedAt ? Date.now() - sessionStartedAt.getTime() : 0;
  const sessionHours = sessionMs / 3_600_000;
  const perHour = sessionHours > 0 ? obsidianStats.sessionMined / sessionHours : 0;
  const inventory = farmStatus.supplies?.inventory;
  const barrel = farmStatus.supplies?.barrel;
  const botPosition = bot?.entity?.position
    ? `${bot.entity.position.x.toFixed(1)}, ${bot.entity.position.y.toFixed(1)}, ${bot.entity.position.z.toFixed(1)}`
    : 'Offline';

  return {
    title: `${FARM_EMOJIS.obsidian} Detailed Obsidian Farm Statistics`,
    color: farmStatus.enabled ? 65280 : 16776960,
    fields: [
      {
        name: `${STATUS_EMOJIS.serverPing} Runtime`,
        value: [
          `Connected: **${farmStatus.connected ? 'Yes' : 'No'}**`,
          `Running: **${farmStatus.enabled ? 'Yes' : 'No'}**`,
          `Auto-resume: **${obsidianStats.desiredEnabled ? 'Yes' : 'No'}**`,
          `Phase: **${farmStatus.phase}**`,
          `Completed cycles: **${farmStatus.cyclesCompleted}**`
        ].join('\n'),
        inline: true
      },
      {
        name: `${FARM_EMOJIS.cauldron} Configuration`,
        value: config
          ? [
              `${FARM_EMOJIS.obsidian} Target: \`${config.x}, ${config.y}, ${config.z}\``,
              `${FARM_EMOJIS.cauldron} Cauldron radius: **${config.maxCauldronDist || 5} blocks**`,
              `Bot position: \`${botPosition}\``
            ].join('\n')
          : 'Not configured',
        inline: true
      },
      {
        name: `${FARM_EMOJIS.obsidian} Session totals`,
        value: [
          `Started: ${sessionStartedAt ? `<t:${Math.floor(sessionStartedAt.getTime() / 1000)}:R>` : '**Not started**'}`,
          `Mined:**${obsidianStats.sessionMined.toLocaleString('en-US')}**`,
          `Rate: **${Math.round(perHour).toLocaleString('en-US')}/h**`,
          `All time: **${obsidianStats.totalMined.toLocaleString('en-US')}**`
        ].join('\n'),
        inline: false
      },
      {
        name: `${FARM_EMOJIS.diamondPickaxe} Pickaxe history`,
        value: [
          `Retired pickaxes: **${obsidianStats.retiredPickaxes}**`,
          `Blocks on retired pickaxes: **${obsidianStats.retiredPickaxeBlocks.toLocaleString('en-US')}**`,
          `Average: **${obsidianStats.retiredPickaxes > 0
            ? Math.round(obsidianStats.retiredPickaxeBlocks / obsidianStats.retiredPickaxes).toLocaleString('en-US')
            : 'No data'}**`
        ].join('\n'),
        inline: false
      },
      {
        name: `${FARM_EMOJIS.chest} Bot inventory`,
        value: formatAllItems(inventory?.allItems),
        inline: false
      },
      {
        name: `${FARM_EMOJIS.barrel} Supply barrel`,
        value: barrel
          ? [
              `Position: \`${barrel.position || 'Unknown'}\``,
              `Distance: **${Number(barrel.distance || 0).toFixed(2)} blocks**`,
              formatAllItems(barrel.allItems, 900)
            ].join('\n')
          : `Unavailable — ${farmStatus.supplies?.barrelError || 'not found'}`,
        inline: false
      },
      {
        name: 'Last retry/error',
        value: farmStatus.lastErrorMessage
          ? `\`${String(farmStatus.lastErrorMessage).slice(0, 950)}\``
          : 'None',
        inline: false
      }
    ],
    footer: {
      text: cachedSupplies
        ? 'Stats auto-update; barrel snapshot updates when the bot opens it'
        : 'Fresh barrel and inventory inspection'
    },
    timestamp: new Date()
  };
}

function createObsidianStatsComponents(view = 'summary') {
  const farmRunning = farm.getStatus().enabled || obsidianStats.desiredEnabled;
  const farmConfig = farm.getStatus().config;
  const cauldronRadius = farmConfig?.maxCauldronDist || 5;
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('ofstats_toggle_farm')
        .setLabel(farmRunning ? 'Stop farm' : 'Start farm')
        .setEmoji(farmRunning ? STATUS_BUTTON_EMOJIS.pause : STATUS_BUTTON_EMOJIS.resume)
        .setStyle(farmRunning ? ButtonStyle.Danger : ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId('ofstats_radius_toggle')
        .setLabel(`Radius: ${cauldronRadius}`)
        .setEmoji(FARM_EMOJIS.cauldron)
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(!farmConfig),
      new ButtonBuilder()
        .setCustomId(view === 'detailed' ? 'ofstats_summary' : 'ofstats_detailed')
        .setLabel(view === 'detailed' ? 'Summary' : 'Detailed')
        .setEmoji(UI_BUTTON_EMOJIS.beacon)
        .setStyle(ButtonStyle.Secondary)
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('ofstats_reset_coordinates')
        .setLabel('Reset coordinates')
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId('ofstats_logs_menu')
        .setLabel('Logs')
        .setEmoji(UI_BUTTON_EMOJIS.commandBlock)
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId('admin_panel_back')
        .setLabel('Back')
        .setEmoji(UI_BUTTON_EMOJIS.arrowLeftCurved)
        .setStyle(ButtonStyle.Secondary)
    )
  ];
}

function createObsidianLogsComponents() {
  const loggingEnabled = farm.getDebugLoggingEnabled?.() !== false;
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('ofstats_toggle_debug_logging')
        .setLabel(loggingEnabled ? 'Disable logging' : 'Enable logging')
        .setEmoji(loggingEnabled ? STATUS_BUTTON_EMOJIS.pause : STATUS_BUTTON_EMOJIS.resume)
        .setStyle(loggingEnabled ? ButtonStyle.Danger : ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId('ofstats_download_debug_log')
        .setLabel('Download logs')
        .setEmoji(UI_BUTTON_EMOJIS.commandBlock)
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId('ofstats_logs_back')
        .setLabel('Back')
        .setEmoji(UI_BUTTON_EMOJIS.arrowLeftCurved)
        .setStyle(ButtonStyle.Secondary)
    )
  ];
}

function buildObsidianLogsEmbed() {
  const loggingEnabled = farm.getDebugLoggingEnabled?.() !== false;
  const currentLogFile = farm.getDebugLogFile?.() || OBSIDIAN_FARM_DEBUG_LOG_FILE;
  return {
    title: `${FARM_EMOJIS.obsidian} Obsidian Farm Logs`,
    color: loggingEnabled ? 65280 : 16776960,
    description: [
      `Debug logging: **${loggingEnabled ? 'Enabled' : 'Disabled'}**`,
      `Today's file: \`${currentLogFile}\``,
      'Retention: **7 daily files**'
    ].join('\n'),
    footer: { text: "Download sends today's log file or its latest tail if it is too large" },
    timestamp: new Date()
  };
}

async function readFileTail(filePath, maxBytes) {
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const stat = await handle.stat();
    const length = Math.min(stat.size, maxBytes);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, stat.size - length);
    return {
      buffer,
      originalSize: stat.size,
      truncated: stat.size > length
    };
  } finally {
    await handle.close();
  }
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`;
  return `${(value / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

async function sendObsidianDebugLog(interaction) {
  const currentLogFile = farm.getDebugLogFile?.() || OBSIDIAN_FARM_DEBUG_LOG_FILE;
  let stat;
  try {
    stat = await fs.promises.stat(currentLogFile);
  } catch (err) {
    if (err.code === 'ENOENT') {
      await interaction.editReply({
        content:
          'Obsidian farm debug log has not been created yet.\n' +
          `Expected path inside the bot container: \`${currentLogFile}\``
      });
      return;
    }
    throw err;
  }

  if (!stat.isFile()) {
    await interaction.editReply({
      content: `Debug log path exists but is not a file: \`${currentLogFile}\``
    });
    return;
  }

  const date = new Date().toISOString().replace(/[:.]/g, '-');
  if (stat.size <= DISCORD_ATTACHMENT_SAFE_LIMIT_BYTES) {
    await interaction.editReply({
      content: `Obsidian farm debug log (${formatBytes(stat.size)}).`,
      files: [{
        attachment: currentLogFile,
        name: `obsidian_farm_debug_${date}.log`
      }]
    });
    return;
  }

  const tail = await readFileTail(
    currentLogFile,
    DISCORD_ATTACHMENT_SAFE_LIMIT_BYTES - 1024
  );
  const notice = Buffer.from(
    `Log was too large for Discord (${formatBytes(tail.originalSize)}). ` +
    `This file contains the latest ${formatBytes(tail.buffer.length)}.\n\n`,
    'utf8'
  );
  await interaction.editReply({
    content:
      `Obsidian farm debug log is too large for one Discord attachment ` +
      `(${formatBytes(tail.originalSize)}). Sending the latest entries instead.`,
    files: [{
      attachment: Buffer.concat([notice, tail.buffer]),
      name: `obsidian_farm_debug_tail_${date}.log`
    }]
  });
}

function saveObsidianStatsUpdaters() {
  try {
    fs.mkdirSync(path.dirname(OBSIDIAN_STATS_MESSAGES_FILE), { recursive: true });
    const entries = [...obsidianStatsUpdaters.entries()].map(([channelId, updater]) => ({
      channelId,
      messageId: updater.messageId,
      supplies: updater.supplies || null,
      view: updater.view || 'summary',
      updatedAt: new Date().toISOString()
    }));
    fs.writeFileSync(OBSIDIAN_STATS_MESSAGES_FILE, JSON.stringify({
      latestSupplies: latestObsidianStatsSupplies || null,
      messages: entries
    }, null, 2));
  } catch (err) {
    console.error('[Obsidian Stats] Failed to save updater state:', err.message);
  }
}

function loadObsidianStatsUpdaterRecords() {
  try {
    const raw = fs.readFileSync(OBSIDIAN_STATS_MESSAGES_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    latestObsidianStatsSupplies = parsed?.latestSupplies || latestObsidianStatsSupplies;
    return (Array.isArray(parsed) ? parsed : parsed?.messages || [])
      .filter(record => record?.channelId && record?.messageId);
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.error('[Obsidian Stats] Failed to load updater state:', err.message);
    }
    return [];
  }
}

function stopObsidianStatsUpdater(channelId) {
  const updater = obsidianStatsUpdaters.get(channelId);
  if (!updater) return;
  if (updater.timer) clearTimeout(updater.timer);
  obsidianStatsUpdaters.delete(channelId);
  saveObsidianStatsUpdaters();
}

function stopAdminPanelObsidianStatsUpdater() {
  if (!adminPanelMessage?.channelId || !adminPanelMessage?.id) return;
  const updater = obsidianStatsUpdaters.get(adminPanelMessage.channelId);
  if (updater?.messageId === adminPanelMessage.id) {
    stopObsidianStatsUpdater(adminPanelMessage.channelId);
  }
}

function mergeObsidianSupplies(previous, next) {
  if (!next) return previous;
  const nextHasBarrelItems = Array.isArray(next.barrel?.allItems);
  return {
    inventory: next.inventory || previous?.inventory || null,
    barrel: nextHasBarrelItems ? next.barrel : previous?.barrel || next.barrel || null,
    barrelError: nextHasBarrelItems
      ? null
      : next.barrelError || previous?.barrelError || null,
    observedAt: next.observedAt || previous?.observedAt || null
  };
}

function withObsidianStatsTimeout(promise, timeoutMs = 20_000) {
  let timeout;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timeout = setTimeout(
        () => reject(new Error(`Obsidian statistics update timed out after ${timeoutMs}ms`)),
        timeoutMs
      );
    })
  ]).finally(() => clearTimeout(timeout));
}

function withTimeout(promise, timeoutMs, message = `Operation timed out after ${timeoutMs}ms`) {
  let timeout;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error(message)), timeoutMs);
    })
  ]).finally(() => clearTimeout(timeout));
}

async function buildObsidianStatsUpdaterEmbed(updater) {
  return updater.view === 'detailed'
    ? buildDetailedObsidianStatsEmbed(updater.supplies || latestObsidianStatsSupplies)
    : buildObsidianStatsEmbed(updater.supplies);
}

async function updateObsidianStatsUpdater(channelId, updater) {
  if (updater.updating || obsidianStatsUpdaters.get(channelId) !== updater) return;
  // The logs view shares this message; redrawing statistics would replace it.
  if (updater.view === 'logs') return;
  updater.updating = true;
  try {
    await withObsidianStatsTimeout((async () => {
      const embed = await buildObsidianStatsUpdaterEmbed(updater);
      const components = createObsidianStatsComponents(updater.view);
      const signature = JSON.stringify([
        { ...embed, timestamp: undefined },
        components.map(row => row.toJSON())
      ]);
      if (signature === updater.lastSignature
        && Date.now() - (updater.lastEditAt || 0) < OBSIDIAN_STATS_MAX_SKIP_MS) {
        return;
      }
      const channel = await discordClient.channels.fetch(channelId);
      if (!channel?.messages) throw new Error('Statistics channel is unavailable');
      const message = await channel.messages.fetch(updater.messageId);
      await message.edit({ embeds: [embed], components });
      updater.lastSignature = signature;
      updater.lastEditAt = Date.now();
    })());
    updater.consecutiveFailures = 0;
  } catch (err) {
    updater.consecutiveFailures = (updater.consecutiveFailures || 0) + 1;
    if (err.code === 10008) {
      stopObsidianStatsUpdater(channelId);
      return;
    }
    if ((err.code === 50001 || err.code === 50013) && updater.consecutiveFailures >= 20) {
      stopObsidianStatsUpdater(channelId);
      return;
    }
    console.error(
      `[Obsidian Stats] Update failed (${updater.consecutiveFailures}), retrying later:`,
      err.message
    );
  } finally {
    updater.updating = false;
    if (updater.pendingRefresh && obsidianStatsUpdaters.get(channelId) === updater) {
      updater.pendingRefresh = false;
      updater.immediateRefresh = true;
      if (!updater.inScheduledTick) {
        updater.immediateRefresh = false;
        scheduleObsidianStatsUpdater(channelId, updater, 0);
      }
    }
  }
}

function scheduleObsidianStatsUpdater(channelId, updater, delayMs = OBSIDIAN_STATS_UPDATE_INTERVAL_MS) {
  if (obsidianStatsUpdaters.get(channelId) !== updater) return;
  if (updater.timer) clearTimeout(updater.timer);
  updater.timer = setTimeout(async () => {
    if (obsidianStatsUpdaters.get(channelId) !== updater) return;
    updater.inScheduledTick = true;
    try {
      await updateObsidianStatsUpdater(channelId, updater);
    } catch (err) {
      console.error('[Obsidian Stats] Scheduled update crashed:', err.message);
    } finally {
      updater.inScheduledTick = false;
      if (obsidianStatsUpdaters.get(channelId) === updater) {
        const nextDelay = updater.immediateRefresh ? 0 : OBSIDIAN_STATS_UPDATE_INTERVAL_MS;
        updater.immediateRefresh = false;
        scheduleObsidianStatsUpdater(channelId, updater, nextDelay);
      }
    }
  }, delayMs);
  updater.timer.unref?.();
}

async function refreshObsidianStatsUpdaters() {
  await Promise.all([...obsidianStatsUpdaters.entries()].map(
    ([channelId, updater]) => updateObsidianStatsUpdater(channelId, updater)
  ));
}

async function updateObsidianStatsSupplies(supplies) {
  latestObsidianStatsSupplies = mergeObsidianSupplies(latestObsidianStatsSupplies, supplies);
  await saveObsidianSupplySnapshot(latestObsidianStatsSupplies);
  await Promise.all([...obsidianStatsUpdaters.entries()].map(async ([channelId, updater]) => {
    updater.supplies = mergeObsidianSupplies(updater.supplies, latestObsidianStatsSupplies);
    if (updater.updating) {
      updater.pendingRefresh = true;
      return;
    }
    await updateObsidianStatsUpdater(channelId, updater);
  }));
  saveObsidianStatsUpdaters();
}

async function rememberObsidianSuppliesForSite(supplies) {
  if (!supplies) return;
  latestObsidianStatsSupplies = mergeObsidianSupplies(latestObsidianStatsSupplies, supplies);
  await saveObsidianSupplySnapshot(latestObsidianStatsSupplies);
}

async function refreshObsidianSupplySnapshotForSite() {
  if (!bot?.entity) return;
  try {
    const farmStatus = await farm.getDetailedStatus(bot, {
      inspectBarrel: false,
      barrel: latestObsidianStatsSupplies?.barrel || null,
      barrelError: latestObsidianStatsSupplies?.barrelError || null
    });
    await rememberObsidianSuppliesForSite(farmStatus.supplies);
  } catch (err) {
    console.error('[Obsidian Stats] Failed to refresh site supply snapshot:', err.message);
  }
}

// The site refresh runs every 2 s, and each write bumps updated_at, which
// makes every open browser reload the farm panel. Unchanged supplies only
// need an occasional keep-alive write.
const OBSIDIAN_SUPPLY_SNAPSHOT_KEEPALIVE_MS = 60_000;
let lastSavedObsidianSupplySnapshot = { json: null, at: 0 };

async function saveObsidianSupplySnapshot(supplies) {
  if (!pool || !supplies) return;
  const suppliesJson = JSON.stringify(supplies);
  if (suppliesJson === lastSavedObsidianSupplySnapshot.json
    && Date.now() - lastSavedObsidianSupplySnapshot.at < OBSIDIAN_SUPPLY_SNAPSHOT_KEEPALIVE_MS) return;
  try {
    await pool.query(`
      INSERT INTO obsidian_farm_supply_snapshot (id, supplies, observed_at, updated_at)
      VALUES (1, $1::jsonb, $2, NOW())
      ON CONFLICT (id)
      DO UPDATE SET supplies = EXCLUDED.supplies,
                    observed_at = COALESCE(EXCLUDED.observed_at, obsidian_farm_supply_snapshot.observed_at),
                    updated_at = NOW()
    `, [
      suppliesJson,
      supplies.observedAt ? new Date(supplies.observedAt) : null
    ]);
    await pool.query(`
      INSERT INTO obsidian_farm_supply_history (supplies, observed_at)
      SELECT $1::jsonb, $2::timestamptz
      WHERE $2::timestamptz IS NOT NULL
        AND NOT EXISTS (
        SELECT 1 FROM obsidian_farm_supply_history
        WHERE observed_at = $2::timestamptz
      )
    `, [suppliesJson, supplies.observedAt ? new Date(supplies.observedAt) : null]);
    lastSavedObsidianSupplySnapshot = { json: suppliesJson, at: Date.now() };
  } catch (err) {
    console.error('[DB] Failed to save obsidian supply snapshot:', err.message);
  }
}

function startObsidianSupplySnapshotWriter() {
  if (obsidianSupplySnapshotInterval) {
    clearInterval(obsidianSupplySnapshotInterval);
  }

  refreshObsidianSupplySnapshotForSite().catch(() => {});
  obsidianSupplySnapshotInterval = setInterval(() => {
    refreshObsidianSupplySnapshotForSite().catch(() => {});
  }, 2_000);
  obsidianSupplySnapshotInterval.unref?.();
}

function startObsidianStatsUpdater(message, supplies, { view = 'summary' } = {}) {
  const channelId = message.channelId;
  stopObsidianStatsUpdater(channelId);

  const updater = {
    messageId: message.id,
    supplies,
    view,
    updating: false,
    timer: null,
    consecutiveFailures: 0,
    pendingRefresh: false,
    immediateRefresh: false,
    inScheduledTick: false
  };

  obsidianStatsUpdaters.set(channelId, updater);
  saveObsidianStatsUpdaters();
  scheduleObsidianStatsUpdater(channelId, updater);
}

async function openObsidianStatsPanel(interaction, { updateMessage = false, deferredUpdate = false } = {}) {
  const existingUpdater = obsidianStatsUpdaters.get(interaction.channelId);
  const supplies = existingUpdater?.supplies || latestObsidianStatsSupplies || {
    barrel: null,
    barrelError: 'Waiting for bot to open the supply barrel'
  };
  const payload = {
    embeds: [await buildObsidianStatsEmbed(supplies)],
    components: createObsidianStatsComponents()
  };

  if (updateMessage) {
    if (deferredUpdate) {
      await interaction.message.edit(payload);
    } else {
      await interaction.update(payload);
    }
  } else {
    await interaction.editReply(payload);
  }

  const statsMessage = updateMessage
    ? interaction.message
    : await interaction.fetchReply();
  if (adminPanelMessage?.id === statsMessage.id) {
    adminPanelView = 'obsidian';
  }
  startObsidianStatsUpdater(statsMessage, supplies);
}

async function restoreObsidianStatsUpdaters() {
  const records = loadObsidianStatsUpdaterRecords();
  if (records.length === 0) return;

  for (const record of records) {
    try {
      if (
        adminPanelMessage?.id === record.messageId &&
        adminPanelMessage?.channelId === record.channelId
      ) {
        continue;
      }
      const channel = await discordClient.channels.fetch(record.channelId);
      if (!channel?.messages) throw new Error('Statistics channel is unavailable');
      const message = await channel.messages.fetch(record.messageId);
      startObsidianStatsUpdater(message, record.supplies || {
        barrel: null,
        barrelError: 'Waiting for bot to open the supply barrel'
      }, { view: record.view || 'summary' });
      const updater = obsidianStatsUpdaters.get(record.channelId);
      if (updater) {
        await updateObsidianStatsUpdater(record.channelId, updater);
      }
    } catch (err) {
      console.error('[Obsidian Stats] Could not restore updater:', err.message);
      stopObsidianStatsUpdater(record.channelId);
    }
  }
  saveObsidianStatsUpdaters();
}

function ensureObsidianStatsWatchdog() {
  if (obsidianStatsWatchdogInterval) return;

  obsidianStatsWatchdogInterval = setInterval(async () => {
    try {
      for (const [channelId, updater] of obsidianStatsUpdaters.entries()) {
        if (!updater.timer || updater.timer._destroyed) {
          scheduleObsidianStatsUpdater(channelId, updater, 0);
        }
      }
      await restoreObsidianStatsUpdaters();
    } catch (err) {
      console.error('[Obsidian Stats] Watchdog failed:', err.message);
    }
  }, OBSIDIAN_STATS_WATCHDOG_INTERVAL_MS);
  obsidianStatsWatchdogInterval.unref?.();
}

async function registerApplicationCommands() {
  if (!discordClient.application) return;
  const contexts = [InteractionContextType.Guild, InteractionContextType.BotDM];
  const builders = [
    new SlashCommandBuilder()
      .setName('ofstats')
      .setDescription('Show detailed obsidian farm statistics')
      .setContexts(...contexts),
    new SlashCommandBuilder()
      .setName('clear')
      .setDescription('Clear messages in the current dialog')
      .setContexts(...contexts),
    new SlashCommandBuilder()
      .setName('panel')
      .setDescription('Open or refresh the owner admin panel in DM')
      .setContexts(...contexts),
    new SlashCommandBuilder()
      .setName('child')
      .setDescription('Control Growing Child AI')
      .setContexts(...contexts)
      .addSubcommand(command => command
        .setName('say')
        .setDescription('Ask the child to say a phrase'))
      .addSubcommand(command => command
        .setName('status')
        .setDescription('Show learning progress'))
      .addSubcommand(command => command
        .setName('vocabulary')
        .setDescription('Export the complete learned vocabulary as CSV'))
      .addSubcommand(command => command
        .setName('reset')
        .setDescription('Reset all learning after confirmation')),
    new SlashCommandBuilder()
      .setName('playtime')
      .setDescription('Set a Minecraft player playtime value')
      .setContexts(...contexts)
      .addStringOption(option => option
        .setName('player')
        .setDescription('Minecraft username')
        .setRequired(true)
        .setMinLength(1)
        .setMaxLength(16))
      .addStringOption(option => option
        .setName('time')
        .setDescription('Example: 192d 23h 32m')
        .setRequired(true)
        .setMaxLength(100))
  ];
  const globalDefinitions = builders.map(builder => builder.toJSON());
  const registeredGlobal = await discordClient.application.commands.set(globalDefinitions);
  console.log(
    `[Discord] Registered global commands: ${[...registeredGlobal.values()].map(command => `/${command.name}`).join(', ')}`
  );

  // Guild commands update immediately while global commands remain available in bot DMs.
  const guildDefinitions = globalDefinitions.map(definition => {
    const copy = { ...definition };
    delete copy.contexts;
    delete copy.integration_types;
    return copy;
  });
  for (const guild of discordClient.guilds.cache.values()) {
    const registeredGuild = await guild.commands.set(guildDefinitions);
    console.log(
      `[Discord] Registered commands in ${guild.name}: ${[...registeredGuild.values()].map(command => `/${command.name}`).join(', ')}`
    );
  }
}

async function clearCurrentDialog(channel, excludedIds = new Set()) {
  if (!channel?.isTextBased?.() || !channel.messages) return 0;

  let deleted = 0;
  let before;
  for (let page = 0; page < 10; page++) {
    const messages = await channel.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    if (messages.size === 0) break;
    before = messages.last().id;

    const deletable = messages.filter(message => {
      if (excludedIds.has(message.id)) return false;
      if (!message.deletable) return false;
      if (channel.isDMBased?.()) return message.author.id === discordClient.user.id;
      return true;
    });

    for (const message of deletable.values()) {
      try {
        await message.delete();
        deleted++;
      } catch (_) {}
    }

    if (messages.size < 100) break;
  }

  return deleted;
}

farm.configureRuntime({
  onMined: recordObsidianMined,
  onPickaxeRetired: recordPickaxeRetired,
  onSuppliesChanged: updateObsidianStatsSupplies,
  onFatalStop: async (err) => {
    // Clear the resume intent first: the watchdog would otherwise restart the
    // farm while the lever is still being switched ON.
    await setObsidianFarmDesiredEnabled(false);
    await setProtectionLeverState(true).catch(() => false);
    updateStatusMessage().catch(() => {});
    await sendOwnerDM(
      'Obsidian farm stopped',
      `Reason: ${err.message}\nSession: ${formatCompactCount(obsidianStats.sessionMined)}\nAll time: ${formatCompactCount(obsidianStats.totalMined)}`,
      16711680
    );
  }
});

function resolvePublicChatEnvelope(username, message, jsonMessage) {
  const fallback = {
    username,
    message: cleanMinecraftChatMessage(message)
  };

  // Prefer the rendered public-chat envelope when Mineflayer provides it.
  if (jsonMessage) {
    const candidates = [
      typeof jsonMessage.toString === 'function' ? jsonMessage.toString() : '',
      chatComponentToString(jsonMessage)
    ];
    for (const candidate of candidates) {
      const parsed = parseRawPublicChatLine(candidate);
      if (parsed?.username && parsed?.message) return parsed;
    }
  }
  return fallback;
}

function normalizeStatusReason(reason) {
  return String(reason || '').replace(/\s+/g, ' ').trim();
}

function setDisconnectReason(reason) {
  const cleanReason = normalizeStatusReason(reason);
  lastDisconnectReason = cleanReason || null;
  if (cleanReason) lastOfflineReason = cleanReason;
}

function buildDisconnectReason(reason, fallback = 'Connection lost') {
  const cleanReason = normalizeStatusReason(reason);

  if (!cleanReason) return fallback;
  if (cleanReason === 'Restart command') {
    return lastCommandUser ? `Restart requested by ${lastCommandUser}` : 'Restart requested';
  }
  if (cleanReason === 'Pause until resume') {
    return lastCommandUser ? `Paused by ${lastCommandUser}` : 'Paused until resume';
  }

  const pauseMatch = cleanReason.match(/^Pause(?:d)?\s+(\d+)m$/i);
  if (pauseMatch) {
    return lastCommandUser ? `Paused for ${pauseMatch[1]}m by ${lastCommandUser}` : `Paused for ${pauseMatch[1]}m`;
  }

  if (cleanReason === 'socketClosed') {
    return fallback;
  }

  return cleanReason;
}

var bot;
// Off until startup has read the site's "Account enabled" checkbox, so an
// early error path cannot connect a stopped primary account.
let shouldReconnect = false;
let primaryEnabledCheckPending = false;
let primaryEnabledChecked = false;
let reconnectTimeRemaining = 0;
let reconnectTimestamp = 0;
let lastDisconnectReason = null;
let lastOfflineReason = null;
let reconnectCountdownInterval = null;
let reconnectTimer = null;
// Primary reconnects queue behind managed-account handshakes (see createBot).
let primaryConnectionQueued = false;
let primaryConnectionSlotGranted = false;
let resumeTimer = null;
let securityDisconnectTriggered = false;

let foodMonitorInterval = null;
let playerScannerInterval = null;
let restartProtectionInterval = null;
let obsidianFarmWatchdogInterval = null;
let primaryFarmPausedForHighPing = false;
let obsidianSupplySnapshotInterval = null;
let obsidianDailyReportInterval = null;
let restartProtectionDateKey = null;
const primaryProtectionLever = createProtectionLeverController({
  log: message => console.log(`[Obsidian] ${message}`),
  // Match managed farms: resolve the visible lever face dynamically so the
  // primary farm also works after rotating or mirroring the build.
  preciseInteraction: true
});
let obsidianFarmResumeBot = null;
const reconnectAttemptTimes = [];

// A redeploy starts the new process before the old one stops, and the new
// bot's login drops the old one, which reported a disconnect and a kick just
// before being shut down. These reports wait a minute: they are dropped when
// the process is shutting down by then, a disconnect is dropped when the bot
// is already back, and a kick it recovered from is only reported, not kept open
const CONNECTION_LOSS_GRACE_MS = 60_000;
let lastPrimarySpawnAt = 0;

function reportConnectionLoss(eventType, details) {
  const lostAt = Date.now();
  const timer = setTimeout(() => {
    if (multiAccountShuttingDown) return;
    const back = lastPrimarySpawnAt > lostAt;
    if (back && eventType === 'bot_disconnected') return;
    reportNotification(eventType, back ? { ...details, transient: true } : details);
  }, CONNECTION_LOSS_GRACE_MS);
  timer.unref?.();
}

function reportNotification(eventType, details = {}) {
  if (isScheduledRestartConnectionEvent(eventType)) {
    console.log(`[Notification] ${eventType} suppressed during the scheduled server restart window.`);
    return Promise.resolve({ skipped: true, reason: 'scheduled_server_restart' });
  }
  return notificationService.report(eventType, details).catch(err => {
    console.error(`[Notification] ${eventType} failed:`, err.message);
  });
}

async function recordFarmAnnotation(eventType, title, details = {}) {
  if (!pool) return;
  await pool.query(`INSERT INTO obsidian_farm_annotations(event_type,title,details) VALUES($1,$2,$3::jsonb)`, [eventType, title, JSON.stringify(details)]);
}

function farmNotification(event) {
  if (!event || typeof event !== 'object' || !event.eventType) return;
  reportNotification(event.eventType, {
    key: event.key || 'obsidian-farm', title: event.title, message: event.message,
    metadata: event.metadata, resolved: Boolean(event.resolved), transient: Boolean(event.transient)
  }).then(result => {
    if (event.eventType !== 'farm_stalled' || !result?.notification) return;
    // Annotations describe real alert transitions, not every failed/recovered
    // cycle. NotificationService applies the configured threshold and dedupe.
    const becameStalled = !event.resolved && !result.deduplicated && !result.skipped;
    const becameResolved = Boolean(event.resolved && result.resolved);
    if (!becameStalled && !becameResolved) return;
    recordFarmAnnotation(
      becameResolved ? 'farm_resumed' : 'farm_stalled',
      becameResolved ? 'Farm resumed' : 'Farm stalled',
      event.metadata || {}
    ).catch(() => {});
  });
}

function clearReconnectTimer() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  reconnectTimestamp = 0;
}

function clearResumeTimer() {
  if (resumeTimer) {
    clearTimeout(resumeTimer);
    resumeTimer = null;
  }
}

function scheduleReconnect(delayMs, logMessage) {
  clearReconnectTimer();
  reconnectTimestamp = Date.now() + delayMs;
  if (logMessage) console.log(logMessage);
  const now = Date.now();
  reconnectAttemptTimes.push(now);
  while (reconnectAttemptTimes.length && reconnectAttemptTimes[0] < now - 300_000) reconnectAttemptTimes.shift();
  reportNotification('repeated_reconnects', {
    key: 'minecraft', title: 'Repeated reconnect attempts',
    message: `${reconnectAttemptTimes.length} reconnect attempts were scheduled within 5 minutes.`,
    metadata: { attempts: reconnectAttemptTimes.length, windowSeconds: 300 }
  });

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    reconnectTimestamp = 0;
    if (!shouldReconnect || bot) return;
    createBot();
  }, delayMs);
}

function scheduleResume(delayMs, logMessage) {
  clearReconnectTimer();
  clearResumeTimer();
  reconnectTimestamp = Date.now() + delayMs;
  if (logMessage) console.log(logMessage);

  resumeTimer = setTimeout(() => {
    resumeTimer = null;
    reconnectTimestamp = 0;
    shouldReconnect = true;
    if (!bot) createBot();
  }, delayMs);
}

function resumeBot() {
  shouldReconnect = true;
  clearReconnectTimer();
  clearResumeTimer();
  if (!bot) createBot();
  recordFarmAnnotation('resume', 'Bot resumed', { source: lastCommandUser || 'system' }).catch(() => {});
}

function safelyCloseMinecraftBot(targetBot, reason = 'Connection closed') {
  if (!targetBot) return;
  try {
    if (typeof targetBot.quit === 'function' && targetBot.entity) {
      targetBot.quit(reason);
      return;
    }
    if (typeof targetBot.end === 'function') {
      targetBot.end(reason);
      return;
    }
    targetBot._client?.end?.(reason);
  } catch (err) {
    console.log(`[Bot] Failed to close connection cleanly: ${err.message}`);
    try { targetBot._client?.socket?.destroy?.(); } catch (_) {}
  }
}

function pauseMinecraftConnection(reason) {
  const currentBot = bot;
  bot = null;
  detachPrimaryBot('offline');
  clearIntervals();
  followFeature.stop();
  farm.suspend();
  killAura.detachBot();
  stoneMiner.detachBot();
  trader.detachBot();
  safelyCloseMinecraftBot(currentBot, reason);
  updateStatusMessage().catch(() => {});
  recordFarmAnnotation('pause', 'Bot paused', { reason }).catch(() => {});
}

function disconnectForNonWhitelistedPlayer(entity, distance) {
  if (securityDisconnectTriggered) return;
  securityDisconnectTriggered = true;

  const playerName = entity?.username || 'Unknown';
  const roundedDistance = Math.round(Number(distance) || 0);
  const reason = `Enemy detected: ${playerName}`;
  const currentBot = bot;
  recordFarmAnnotation('player_detected', 'Unauthorized player detected', { playerName, distance: roundedDistance }).catch(() => {});

  console.log(`[Bot] ${reason} (${roundedDistance} blocks). Disconnecting with auto-reconnect disabled.`);
  reportNotification('unauthorized_player_nearby', {
    key: 'minecraft',
    title: 'Unauthorized player nearby',
    message: `${playerName} was detected ${roundedDistance} blocks from the bot.`,
    metadata: { playerName, distance: roundedDistance }
  });
  shouldReconnect = false;
  clearReconnectTimer();
  clearResumeTimer();
  followFeature.stop();
  farm.suspend();
  killAura.detachBot();
  stoneMiner.detachBot();
  trader.detachBot();
  setDisconnectReason(`${reason} (${roundedDistance} blocks)`);

  if (currentBot) {
    bot = null;
    detachPrimaryBot('offline');
    clearIntervals();
    safelyCloseMinecraftBot(currentBot, reason);
  }

  writeBotStatusSnapshot().catch(() => {});
  updateStatusMessage().catch(() => {});
}

async function setProtectionLeverState(powered) {
  // Share the farm's world-interaction lock so a lever click never interleaves
  // with a cycle that is still pouring lava, opening the barrel or mining.
  return farm.runExclusive(() => primaryProtectionLever.setState(bot, powered));
}

async function ensureObsidianFarmRunning(createdBot, { freshSession = false } = {}) {
  if (obsidianFarmResumeBot === createdBot) return;
  if (!farm.getStatus().config) {
    console.log('[Obsidian] Auto-resume skipped: farm coordinates are not configured.');
    return;
  }
  obsidianFarmResumeBot = createdBot;
  let attempts = 0;
  let warningSent = false;

  try {
    // The spawn event fires before nearby chunks are necessarily synchronized.
    // Do not open the supply barrel here: a missing window-open packet would
    // hold the farm's shared interaction queue and prevent its first cycle.
    try {
      await withTimeout(
        createdBot.waitForChunksToLoad(),
        15_000,
        'Chunk readiness timed out'
      );
    } catch (err) {
      console.log(`[Obsidian] Chunk readiness wait ended early: ${err.message}`);
    }

    if (
      bot !== createdBot ||
      !createdBot?.entity ||
      !obsidianStats.desiredEnabled
    ) {
      return;
    }

    await new Promise(resolve => setTimeout(resolve, 1_000));

    while (
      bot === createdBot &&
      createdBot?.entity &&
      obsidianStats.desiredEnabled &&
      !farm.getStatus().enabled
    ) {
      attempts++;
      let leverReady = false;
      try {
        leverReady = await setProtectionLeverState(false);
      } catch (err) {
        console.error(`[Obsidian] Lever recheck attempt ${attempts} failed:`, err.message);
      }

      if (
        bot !== createdBot ||
        !createdBot?.entity ||
        !obsidianStats.desiredEnabled
      ) {
        return;
      }

      if (leverReady) {
        try {
          await farm.prepareStart(createdBot);
        } catch (err) {
          console.error(`[Obsidian] Supply barrel preparation attempt ${attempts} failed:`, err.message);
          await new Promise(resolve => setTimeout(resolve, attempts < 3 ? 2_000 : 5_000));
          continue;
        }
        if (freshSession) {
          farm.start(createdBot, farmNotification);
        } else {
          farm.resume(createdBot, farmNotification);
        }
        await new Promise(resolve => setTimeout(resolve, 250));
        const startedStatus = farm.getStatus();
        if (startedStatus.enabled) {
          console.log(
            `[Obsidian] Farm started (lever check attempt ${attempts}); phase=${startedStatus.phase}.`
          );
          updateStatusMessage().catch(() => {});
          refreshObsidianStatsUpdaters().catch(() => {});
          return;
        }
        console.log(
          `[Obsidian] Farm start did not remain active after attempt ${attempts}; ` +
          `phase=${startedStatus.phase}, lastError=${startedStatus.lastErrorMessage || 'none'}.`
        );
      }

      if (!warningSent && attempts >= 3) {
        warningSent = true;
        await sendOwnerDM(
          'Obsidian farm start delayed',
          'The protection lever could not yet be confirmed OFF. The bot will keep checking and will start the farm automatically.',
          16776960
        ).catch(err => {
          console.error('[Obsidian] Could not send delayed-resume warning:', err.message);
        });
      }

      await new Promise(resolve => setTimeout(resolve, attempts < 3 ? 2_000 : 5_000));
    }
  } finally {
    if (obsidianFarmResumeBot === createdBot) {
      obsidianFarmResumeBot = null;
    }
  }
}

function startRestartProtectionMonitor() {
  if (restartProtectionInterval) clearInterval(restartProtectionInterval);
  restartProtectionInterval = setInterval(async () => {
    if (!bot?.entity || !obsidianStats.desiredEnabled) return;
    const { dateKey, hour, minute } = getKyivDateParts();
    const inPreparationWindow = isRestartPreparationWindow({ hour, minute });
    if (!inPreparationWindow || restartProtectionDateKey === dateKey) return;

    restartProtectionDateKey = dateKey;
    farm.suspend();
    const protectedState = await setProtectionLeverState(true);
    if (!protectedState) {
      await sendOwnerDM(
        'Obsidian farm protection warning',
        'The bot could not switch the protection lever ON before the scheduled server restart.',
        16711680
      );
    }
  }, 5000);
}

function startObsidianFarmWatchdog() {
  if (obsidianFarmWatchdogInterval) clearInterval(obsidianFarmWatchdogInterval);
  let recovering = false;
  const pingMonitor = createFarmPingMonitor();

  obsidianFarmWatchdogInterval = setInterval(async () => {
    if (recovering || !bot?.entity) return;

    const ping = botPingMs(bot);
    const farmStatus = farm.getStatus();
    if (!obsidianStats.desiredEnabled) {
      primaryFarmPausedForHighPing = false;
      pingMonitor.reset();
      return;
    }

    const pingState = pingMonitor.observe(ping);
    if (pingState.tooHigh) {
      if (pingState.pauseConfirmed && farmStatus.enabled) farm.suspend();
      if (pingState.pauseConfirmed && !primaryFarmPausedForHighPing) {
        primaryFarmPausedForHighPing = true;
        console.warn(`[Obsidian] Farm paused because ping stayed above the limit for ${Math.round(pingState.highForMs / 1000)}s: ${Math.round(ping)} ms (limit ${MAX_FARM_PING_MS} ms).`);
        recordSystemLog({
          level: 'warn', category: 'obsidian',
          message: 'Obsidian Farm paused because Minecraft ping stayed too high.',
          details: {
            ping: Math.round(ping),
            maximumPing: MAX_FARM_PING_MS,
            highPingDurationMs: pingState.highForMs,
            requiredDurationMs: FARM_HIGH_PING_GRACE_MS
          }
        }).catch(() => {});
        updateStatusMessage().catch(() => {});
      }
      return;
    }

    if (primaryFarmPausedForHighPing && !pingState.recoveryConfirmed) return;
    if (primaryFarmPausedForHighPing) {
      primaryFarmPausedForHighPing = false;
      console.log(`[Obsidian] Ping remained normal for ${Math.round(pingState.normalForMs / 1000)}s (${Math.round(ping)} ms); resuming farm.`);
      recordSystemLog({
        level: 'info', category: 'obsidian',
        message: 'Minecraft ping returned to normal; resuming Obsidian Farm.',
        details: {
          ping: Math.round(ping),
          maximumPing: MAX_FARM_PING_MS,
          normalPingDurationMs: pingState.normalForMs,
          requiredDurationMs: FARM_PING_RECOVERY_MS
        }
      }).catch(() => {});
    }

    if (!obsidianStats.desiredEnabled || farmStatus.enabled || !farmStatus.config) return;

    const { hour, minute } = getKyivDateParts();
    const inRestartWindow = isRestartPreparationWindow({ hour, minute });
    if (inRestartWindow) return;

    recovering = true;
    console.log('[Obsidian] Watchdog detected desired farm is idle; attempting recovery.');
    try {
      await ensureObsidianFarmRunning(bot);
      const status = farm.getStatus();
      console.log(
        `[Obsidian] Watchdog recovery result: enabled=${status.enabled}, phase=${status.phase}.`
      );
      await updateStatusMessage();
      await refreshObsidianStatsUpdaters();
    } catch (err) {
      console.error('[Obsidian] Watchdog recovery failed:', err.message);
    } finally {
      recovering = false;
    }
  }, 2_000);
}

function normalizeOutboundChat(message) {
  return String(message || '')
    .replace(/\u00a7[0-9a-fk-or]/gi, '')
    .replace(/[\u0000-\u0008\u000B-\u000C\u000E-\u001F\u007F]/g, '')
    .trim();
}

function normalizeOutboundEchoComparable(message) {
  return normalizeOutboundChat(message)
    .replace(/[^\x20-\x7E]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function loadBotChatStatusEmojis() {
  try {
    const raw = fs.readFileSync(BOT_CHAT_STATUS_EMOJIS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    const emojis = Array.isArray(parsed) ? parsed : parsed?.emojis;
    if (Array.isArray(emojis)) {
      const cleaned = emojis
        .map(emoji => String(emoji || '').trim())
        .filter(Boolean);
      if (cleaned.length > 0) return [...new Set(cleaned)];
    }
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.error('[Bot] Failed to load bot chat status emojis:', err.message);
    }
  }

  return BOT_CHAT_STATUS_EMOJI_FALLBACK;
}

function shuffleBotStatusEmojis(emojis) {
  const shuffled = [...emojis];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

function refillBotStatusEmojiQueue() {
  botChatStatusEmojiQueue = shuffleBotStatusEmojis(BOT_CHAT_STATUS_EMOJIS);
  if (
    lastBotPublicChatEmoji &&
    botChatStatusEmojiQueue.length > 1 &&
    botChatStatusEmojiQueue[0] === lastBotPublicChatEmoji
  ) {
    const swapIndex = botChatStatusEmojiQueue.findIndex(emoji => emoji !== lastBotPublicChatEmoji);
    [botChatStatusEmojiQueue[0], botChatStatusEmojiQueue[swapIndex]] =
      [botChatStatusEmojiQueue[swapIndex], botChatStatusEmojiQueue[0]];
  }
}

function messageHasAnyComponentCustomId(message, customIds) {
  const wanted = new Set(customIds);
  return message.components?.some(row =>
    row.components?.some(component => wanted.has(component.customId))
  );
}

function isExistingAdminPanelMessage(message) {
  if (message.author?.id !== discordClient.user?.id) return false;
  const title = String(message.embeds?.[0]?.title || '');
  if (title.startsWith('Admin Panel')) return true;

  return messageHasAnyComponentCustomId(message, [
    'pause_resume_button',
    'drop_button',
    'chat_setting_button',
    'obsidian_farm_button',
    'admin_child_status',
    'admin_panel_back',
    'ofstats_toggle_farm',
    'ofstats_detailed',
    'ofstats_summary',
    'ofstats_radius_toggle',
    'ofstats_reset_coordinates',
    'ofstats_logs_menu',
    'ofstats_logs_back',
    'ofstats_toggle_debug_logging',
    'ofstats_download_debug_log'
  ]);
}

async function ensureAdminPanelDM() {
  if (!DISCORD_OWNER_ID || !discordClient || !discordClient.isReady()) return;
  try {
    const owner = await discordClient.users.fetch(DISCORD_OWNER_ID);
    if (!owner) return;
    const dm = await owner.createDM();
    const savedId = loadStatusMessageId('admin_panel_message_id.txt');

    if (savedId && !adminPanelMessage) {
      try {
        adminPanelMessage = await dm.messages.fetch(savedId);
        return;
      } catch (_) {}
    }

    if (!adminPanelMessage) {
      try {
        const recent = await dm.messages.fetch({ limit: 50 });
        const found = [...recent.values()].find(isExistingAdminPanelMessage);
        if (found) {
          adminPanelMessage = found;
          saveStatusMessageId(found.id, 'admin_panel_message_id.txt');
          return;
        }
      } catch (_) {}
    }

    if (!adminPanelMessage) {
      adminPanelMessage = await dm.send({
        embeds: [await buildAdminPanelEmbed()],
        components: createAdminPanelButtons()
      });
      saveStatusMessageId(adminPanelMessage.id, 'admin_panel_message_id.txt');
    }
  } catch (e) {
    console.error('[Discord] ensureAdminPanelDM failed:', e.message);
  }
}

// Interaction handlers call this right after another view replaced the
// message, so only the periodic refresh may skip an unchanged edit.
async function updateAdminPanel({ force = true } = {}) {
  if (!DISCORD_OWNER_ID || !discordClient || !discordClient.isReady()) return;
  if (adminPanelView !== 'main') {
    adminPanelLastSignature = null;
    return;
  }
  if (!adminPanelMessage) {
    await ensureAdminPanelDM();
    if (!adminPanelMessage) return;
  }

  try {
    const embed = await buildAdminPanelEmbed();
    const components = createAdminPanelButtons();
    const signature = JSON.stringify([
      { ...embed, timestamp: undefined },
      components.map(row => row.toJSON())
    ]);
    if (!force
      && signature === adminPanelLastSignature
      && Date.now() - adminPanelLastEditAt < ADMIN_PANEL_MAX_SKIP_MS) {
      return;
    }
    await adminPanelMessage.edit({ embeds: [embed], components });
    adminPanelLastSignature = signature;
    adminPanelLastEditAt = Date.now();
  } catch (e) {
    adminPanelLastSignature = null;
    if (e.code === 10008 || e.message.includes('Unknown Message')) {
      adminPanelMessage = null;
      await ensureAdminPanelDM();
    } else {
      console.error('[Discord] Failed to update admin panel:', e.message);
    }
  }
}

function pickNextBotStatusEmoji() {
  botChatStatusEmojiQueue = botChatStatusEmojiQueue
    .filter(emoji => BOT_CHAT_STATUS_EMOJIS.includes(emoji));

  if (botChatStatusEmojiQueue.length === 0) refillBotStatusEmojiQueue();

  return botChatStatusEmojiQueue.shift() || STATUS_EMOJIS.axolotlBucket;
}

function loadLastBotPublicChatStatus() {
  try {
    const raw = fs.readFileSync(BOT_PUBLIC_CHAT_STATUS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      lastBotPublicChatPhrase = typeof parsed.phrase === 'string' && parsed.phrase.trim()
        ? parsed.phrase.slice(0, 180)
        : null;
      lastBotPublicChatEmoji = typeof parsed.emoji === 'string' && parsed.emoji.trim()
        ? parsed.emoji
        : null;
      const saidAt = Date.parse(parsed.saidAt || '');
      lastBotPublicChatAt = Number.isFinite(saidAt) ? saidAt : null;
      if (Array.isArray(parsed.emojiQueue)) {
        botChatStatusEmojiQueue = [...new Set(parsed.emojiQueue
          .map(emoji => String(emoji || '').trim())
          .filter(emoji => BOT_CHAT_STATUS_EMOJIS.includes(emoji)))];
      }
    }
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.error('[Bot] Failed to load last public chat status:', err.message);
    }
  }
}

function saveLastBotPublicChatStatus() {
  try {
    fs.mkdirSync(path.dirname(BOT_PUBLIC_CHAT_STATUS_FILE), { recursive: true });
    fs.writeFileSync(BOT_PUBLIC_CHAT_STATUS_FILE, JSON.stringify({
      phrase: lastBotPublicChatPhrase,
      emoji: lastBotPublicChatEmoji,
      saidAt: lastBotPublicChatAt ? new Date(lastBotPublicChatAt).toISOString() : null,
      emojiQueue: botChatStatusEmojiQueue,
      updatedAt: new Date().toISOString()
    }, null, 2));
  } catch (err) {
    console.error('[Bot] Failed to save last public chat status:', err.message);
  }
}

function rememberBotPublicChatPhrase(message) {
  const phrase = normalizeOutboundChat(message);
  if (!phrase || phrase.startsWith('/') || phrase.startsWith('!')) return;
  lastBotPublicChatPhrase = phrase.slice(0, 180);
  lastBotPublicChatEmoji = pickNextBotStatusEmoji();
  lastBotPublicChatAt = Date.now();
  saveLastBotPublicChatStatus();
  updateStatusMessage().catch(() => {});
}

// Sends as WheatMagnate, or as options.bot
function sendMinecraftChat(message, options = {}) {
  const sender = options.bot || bot;
  if (!sender || typeof sender.chat !== 'function') return false;
  const normalized = normalizeOutboundChat(message);
  const cutoff = Date.now() - 10_000;
  for (const [key, timestamps] of recentOutboundChat.entries()) {
    const fresh = timestamps.filter(timestamp => timestamp >= cutoff);
    if (fresh.length > 0) recentOutboundChat.set(key, fresh);
    else recentOutboundChat.delete(key);
  }
  if (normalized) {
    const timestamps = recentOutboundChat.get(normalized) || [];
    timestamps.push(Date.now());
    recentOutboundChat.set(normalized, timestamps);
  }
  sender.chat(message);
  if (options.trackStatus) rememberBotPublicChatPhrase(message);
  return true;
}

// Replies to what the server observer saw (public chat commands, /tps) come
// from the observer, which is WheatMagnate while it is in game
function sendServerChat(message, options = {}) {
  return sendMinecraftChat(message, { ...options, bot: observerBot || bot });
}

function splitMinecraftMessage(text, maxLength = MINECRAFT_PRIVATE_MESSAGE_LENGTH) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  const chunks = [];
  let current = '';

  for (const word of words) {
    if (word.length > maxLength) {
      if (current) {
        chunks.push(current);
        current = '';
      }
      for (let i = 0; i < word.length; i += maxLength) {
        chunks.push(word.slice(i, i + maxLength));
      }
      continue;
    }

    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length > maxLength) {
      chunks.push(current);
      current = word;
    } else {
      current = candidate;
    }
  }

  if (current) chunks.push(current);
  return chunks;
}

function truncateTextForChat(text, maxLength) {
  const cleanText = String(text || '').trim();
  if (!Number.isFinite(maxLength) || maxLength <= 0 || cleanText.length <= maxLength) {
    return cleanText;
  }

  const suffix = '... [truncated]';
  const limit = Math.max(0, maxLength - suffix.length);
  const clipped = cleanText.slice(0, limit).replace(/\s+\S*$/, '').trim();
  return `${clipped || cleanText.slice(0, limit).trim()}${suffix}`;
}

async function sendPrivateMinecraftMessage(username, text) {
  const cleanText = String(text || '')
    .replace(/\u00a7[0-9a-fk-or]/gi, '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim();

  for (const chunk of splitMinecraftMessage(cleanText)) {
    if (!(observerBot || bot)?.entity) return;
    sendServerChat(`/msg ${username} ${chunk}`);
    outboundWhispers.set(`OUTBOUND:${String(username).toLowerCase()}:${cleanMinecraftChatMessage(chunk)}`, Date.now());
    await new Promise(resolve => setTimeout(resolve, 400));
  }
}

async function sendGameChatMessageToDiscord(username, message, { allowMentions = true, source = 'unspecified' } = {}) {
  const cleanMessage = String(message || '')
    .replace(/\u00a7[0-9a-fk-or]/gi, '')
    .replace(/[\u0000-\u0008\u000B-\u000C\u000E-\u001F\u007F]/g, '')
    .trim();

  if (!cleanMessage || cleanMessage.startsWith('/msg ')) {
    return false;
  }

  const safeUsername = String(username || bot?.username || 'Minecraft');
  return gameChatDiscordForwardQueue.enqueue({
    username: safeUsername,
    message: cleanMessage,
    allowMentions,
    source,
    bypassFloodProtection: isMinecraftSystemUsername(safeUsername)
  });
}

async function resolvePlayerChatTags(username) {
  if (!pool) return { isBot: false, isNewPlayer: false };

  const safeUsername = String(username || '').trim();
  if (!safeUsername) return { isBot: false, isNewPlayer: false };
  const onlinePlayer = Object.values(bot?.players || {}).find(player =>
    String(player?.username || '').toLowerCase() === safeUsername.toLowerCase()
  );
  const playerUuid = dashedMinecraftUuid(onlinePlayer?.uuid);

  try {
    const result = await pool.query(`
      WITH matching_players AS (
        SELECT player.registration_at, player.admin_tags
        FROM player_activity player
        WHERE ($1::uuid IS NOT NULL AND player.player_uuid = $1::uuid)
           OR ($1::uuid IS NULL AND LOWER(player.username) = LOWER($2))
      )
      SELECT
        EXISTS (
          SELECT 1
          FROM matching_players player
          WHERE EXISTS (
            SELECT 1
            FROM UNNEST(COALESCE(player.admin_tags, '{}'::text[])) AS admin_tag(value)
            WHERE LOWER(TRIM(admin_tag.value)) = 'bot'
          )
        ) AS is_bot,
        COALESCE((
          SELECT MIN(player.registration_at) > NOW() - INTERVAL '${NEW_PLAYER_WINDOW_DAYS} days'
             AND MIN(player.registration_at) <= NOW()
          FROM matching_players player
        ), FALSE) AS is_new_player
    `, [playerUuid, safeUsername]);
    return {
      isBot: Boolean(result.rows[0]?.is_bot),
      isNewPlayer: Boolean(result.rows[0]?.is_new_player)
    };
  } catch (error) {
    console.error('[Discord Chat] Failed to resolve player tags:', error.message);
    return { isBot: false, isNewPlayer: false };
  }
}

async function deliverGameChatMessageToDiscord({
  username,
  message,
  allowMentions = true,
  createdAt = Date.now(),
  isSummary = false,
  summaryCount = 0,
  summaryReasons = null
}) {
  const isSystemMessage = isMinecraftSystemUsername(username);
  // Server announcements bypass player anti-flood. A stale or legacy queue
  // item must therefore never persist or deliver a server flood summary.
  if (isSummary && isSystemMessage) return true;

  try {
    // Suppressed messages are archived individually by onSuppressed. Keep the
    // summary as a visible operational notice without counting it as another
    // player message.
    await recordGameChatMessage(username, message, {
      messageCount: isSummary ? 0 : 1,
      visible: true
    });

    if (!DISCORD_CHAT_CHANNEL_ID || !discordClient || !discordClient.isReady()) {
      return true;
    }

    const playerTags = !isSummary && !isSystemMessage
      ? await resolvePlayerChatTags(username)
      : { isBot: false, isNewPlayer: false };
    const isBotPlayer = playerTags.isBot;
    const isNewPlayer = playerTags.isNewPlayer;
    const channel = await discordClient.channels.fetch(DISCORD_CHAT_CHANNEL_ID);
    if (!channel?.isTextBased?.()) return false;
    if (isSummary) {
      return await publishFloodSummary(channel, {
        username, createdAt, summaryCount, summaryReasons,
        attachFiles: !channel.guild || Boolean(channel.permissionsFor(discordClient.user)?.has(PermissionsBitField.Flags.AttachFiles))
      });
    }

    const avatar = !isSystemMessage
      ? await loadChatAvatar(username, {
          attachFiles: !channel.guild || Boolean(channel.permissionsFor(discordClient.user)?.has(PermissionsBitField.Flags.AttachFiles))
        })
      : {};
    const displayMessage = formatDiscordBridgeMessage(message, { allowDiscordInvites: isBotPlayer });

    const sendOptions = {
      embeds: [isSystemMessage
        ? {
            title: 'Server message',
            description: displayMessage,
            color: 8421504,
            timestamp: new Date(createdAt)
          }
        : {
            // Compact layout: a small head beside the name. The embed
            // timestamp is rendered by Discord in each viewer's own time zone.
            author: {
              name: [username, isBotPlayer ? 'BOT' : '', isNewPlayer ? 'New Player' : '']
                .filter(Boolean)
                .join(' • '),
              url: playerProfileUrl(username),
              ...(avatar.thumbnail?.url ? { icon_url: avatar.thumbnail.url } : {})
            },
            description: displayMessage,
            color: getChatPlayerColor({ isBot: isBotPlayer, isWhitelisted: isWhitelistedPlayer(username), isNewPlayer }),
            timestamp: new Date(createdAt)
          }]
    };

    if (avatar.files) sendOptions.files = avatar.files;

    const isBridgeMessage = /^\[[^\]]+\]\s/.test(message);
    // Messages from Minecraft accounts carrying the admin `Bot` tag remain
    // visible in Discord, but automated chat must never trigger user keyword
    // mentions (for example messages relayed by moooomoooo).
    if (allowMentions && !isBridgeMessage && !isBotPlayer && !isSystemMessage) {
      const lowerMessage = message.toLowerCase();
      const usersToMention = new Set();
      const mentionKeywords = await getMentionKeywords();
      for (const { discord_id, keyword } of mentionKeywords) {
        const normalizedKeyword = keyword.toLowerCase().trim();
        if (!normalizedKeyword) continue;

        const regex = new RegExp(`\\b${escapeRegExp(normalizedKeyword)}\\b`);
        if (regex.test(lowerMessage)) {
          usersToMention.add(discord_id);
        }
      }
      if (usersToMention.size > 0) {
        sendOptions.content = Array.from(usersToMention).map(id => `<@${id}>`).join(' ');
      }
    }

    await channel.send(sendOptions);
    return true;
  } catch (e) {
    console.error('[Discord Chat] Failed to send game chat message:', e.message);
    return false;
  }
}

async function recordGameChatMessage(username, message, { messageCount = 1, visible = true } = {}) {
  if (!pool) return;

  const safeUsername = String(username || 'Minecraft').trim().slice(0, 255);
  const cleanMessage = String(message || '')
    .replace(/\u00a7[0-9a-fk-or]/gi, '')
    .replace(/[\u0000-\u0008\u000B-\u000C\u000E-\u001F\u007F]/g, '')
    .trim();

  if (!safeUsername || !cleanMessage || cleanMessage.startsWith('/msg ')) return;
  const parsedMessageCount = Number.parseInt(messageCount, 10);
  const safeMessageCount = Number.isFinite(parsedMessageCount)
    ? Math.max(0, parsedMessageCount)
    : 1;

  try {
    const onlinePlayer = Object.values(bot?.players || {}).find(player =>
      String(player?.username || '').toLowerCase() === safeUsername.toLowerCase()
    );
    const playerUuid = dashedMinecraftUuid(onlinePlayer?.uuid);
    await pool.query(
      'INSERT INTO game_chat_messages (username, player_uuid, message, message_count, is_visible) VALUES ($1, $2::uuid, $3, $4, $5)',
      [safeUsername, playerUuid, cleanMessage, safeMessageCount, Boolean(visible)]
    );
  } catch (err) {
    console.error('[DB] Failed to record game chat message:', err.message);
  }
}

async function recordSiteWhisperMessage(username, direction, message, siteUsername = null, accountId = DEFAULT_ACCOUNT_ID) {
  if (!pool) return;

  const safeUsername = String(username || '').replace(/[^A-Za-z0-9_]/g, '').trim().slice(0, 32);
  const safeDirection = direction === 'outgoing' ? 'outgoing' : 'incoming';
  const safeSiteUsername = siteUsername
    ? String(siteUsername).replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 64)
    : null;
  const cleanMessage = String(message || '')
    .replace(/\u00a7[0-9a-fk-or]/gi, '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[\u0000-\u0008\u000B-\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);

  if (!safeUsername || !cleanMessage) return;

  try {
    const inserted = await pool.query(
      `INSERT INTO site_whisper_messages (account_id,player_username,direction,site_username,message,delivery_status)
       VALUES ($5::uuid,$1,$2,$3,$4,'delivered') RETURNING id`,
      [safeUsername, safeDirection, safeSiteUsername, cleanMessage,accountId]
    );
    if (safeDirection === 'incoming' && safeSiteUsername && inserted.rows[0]?.id) {
      const pushResult = await webPushService.deliverWhisper({
        id: inserted.rows[0].id, recipientUsername: safeSiteUsername,
        sender: safeUsername, message: cleanMessage, accountId
      }).catch(err => {
        console.error('[Push] Failed to deliver whisper notification:', err.message);
        return null;
      });
      if (pushResult?.failed) {
        console.error(`[Push] ${pushResult.failed} whisper notification delivery attempt(s) failed.`);
      }
    }
    await pool.query("DELETE FROM site_whisper_messages WHERE created_at < NOW() - INTERVAL '30 days'");
  } catch (err) {
    console.error('[DB] Failed to record site whisper message:', err.message);
  }
}

async function processSiteGameChatOutbox() {
  if (!pool || !bot || typeof bot.chat !== 'function') return;

  let items = [];
  try {
    const result = await pool.query(`
      WITH next_items AS (
        SELECT id
        FROM site_game_chat_outbox
        WHERE status = 'pending'
        ORDER BY created_at ASC
        LIMIT 5
        FOR UPDATE SKIP LOCKED
      )
      UPDATE site_game_chat_outbox outbox
      SET status = 'processing',
          error = NULL
      FROM next_items
      WHERE outbox.id = next_items.id
      RETURNING outbox.id, outbox.sender_username, outbox.message
    `);
    items = result.rows;
  } catch (err) {
    console.error('[Site Chat] Failed to load queued messages:', err.message);
    return;
  }

  for (const item of items) {
    const sender = String(item.sender_username || 'site')
      .replace(/[\[\]\r\n]/g, '')
      .trim()
      .slice(0, 32) || 'site';
    const cleanMessage = String(item.message || '')
      .replace(/\u00a7[0-9a-fk-or]/gi, '')
      .replace(/[\u0000-\u0008\u000B-\u000C\u000E-\u001F\u007F]/g, '')
      .trim()
      .slice(0, 240);
    const outgoing = `[${sender}] ${cleanMessage}`;

    try {
      if (!cleanMessage) throw new Error('Queued message is empty.');
      const sent = sendMinecraftChat(outgoing);
      if (!sent) throw new Error('Minecraft bot is not ready.');
      await sendGameChatMessageToDiscord(bot.username || 'WheatMagnate', outgoing, {
        allowMentions: false,
        source: 'site-chat-outbox'
      });
      await pool.query(`
        UPDATE site_game_chat_outbox
        SET status = 'sent',
            sent_at = NOW(),
            error = NULL
        WHERE id = $1
      `, [item.id]);
      console.log(`[Site Chat] Sent "${outgoing}" from site user ${sender}`);
    } catch (err) {
      await pool.query(`
        UPDATE site_game_chat_outbox
        SET status = 'failed',
            error = $2
        WHERE id = $1
      `, [item.id, err.message]);
      console.error('[Site Chat] Failed to send queued message:', err.message);
    }
  }
}

function sanitizeBridgeSender(value) {
  return String(value || 'site')
    .replace(/[\[\]\r\n]/g, '')
    .trim()
    .slice(0, 32) || 'site';
}

function sanitizeSiteChatMessage(value) {
  return String(value || '')
    .replace(/\u00a7[0-9a-fk-or]/gi, '')
    .replace(/[\u0000-\u0008\u000B-\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, 240);
}

async function preparePlayerInfoRefresh(payload, cleanMessage) {
  const refresh = payload?.playerInfoRefresh;
  if (!refresh) return null;
  const metric = refresh.metric === 'playtime'
    ? 'playtime'
    : refresh.metric === 'messages' ? 'messages'
    : refresh.metric === 'joinDate' ? 'joinDate' : refresh.metric === 'lastSeen' ? 'lastSeen' : '';
  const username = String(refresh.username || '').replace(/[^A-Za-z0-9_]/g, '').trim().slice(0, 32);
  const expectedCommand = metric === 'playtime'
    ? `!pt ${username}`
    : metric === 'messages' ? `!messages ${username}`
    : metric === 'joinDate' ? `!jd ${username}` : metric === 'lastSeen' ? `!seen ${username}` : '';
  if (!metric || !username || cleanMessage.toLowerCase() !== expectedCommand.toLowerCase()) {
    throw new Error('Invalid player information refresh command.');
  }

  if (metric !== 'lastSeen') await playerInfoObservationStore.requestRefresh(metric, username);
  if (!playerInfoObservation.requestSiteRefresh(metric, username)) {
    throw new Error('Could not prepare the player information refresh.');
  }
  return { metric, username };
}

function isMinecraftPlayerOnline(username) {
  const target = String(username || '').toLowerCase();
  if (!target || !observerBot?.players) return false;
  return Object.values(observerBot.players).some(player =>
    String(player?.username || '').toLowerCase() === target
  );
}

async function scheduleQueuedSiteWhispersForPlayer(username) {
  if (!pool) return;
  const safeUsername = String(username || '').replace(/[^A-Za-z0-9_]/g, '').trim().slice(0, 32);
  if (!safeUsername) return;

  try {
    const result = await pool.query(`
      UPDATE bot_commands
      SET payload = payload
          || jsonb_build_object(
            'offlineUntilJoin', false,
            'deferredUntil', to_jsonb(NOW() + INTERVAL '5 seconds')
          )
      WHERE status = 'pending'
        AND command_type = 'site_whisper'
        AND LOWER(payload->>'username') = LOWER($1)
        AND payload->>'offlineUntilJoin' = 'true'
    `, [safeUsername]);
    if (result.rowCount > 0) {
      console.log(`[Site Whisper] Scheduled ${result.rowCount} queued message(s) for ${safeUsername} in 5 seconds.`);
    }
  } catch (err) {
    console.error('[Site Whisper] Failed to schedule queued whispers:', err.message);
  }
}

async function scheduleQueuedSiteWhispersForOnlinePlayers() {
  if (!bot?.players) return;
  const usernames = [...new Set(Object.values(bot.players)
    .map(player => String(player?.username || '').trim())
    .filter(username => username && username.toLowerCase() !== String(bot.username || '').toLowerCase()))];

  for (const username of usernames) {
    await scheduleQueuedSiteWhispersForPlayer(username);
  }
}

async function executeBotCommand(command) {
  const type = String(command.command_type || '').toLowerCase();
  const payload = command.payload || {};
  const requestedBy = sanitizeBridgeSender(command.requested_by || command.source);

  // The existing process is the compatibility runtime for the migrated default
  // account. Dedicated runtimes consume commands for additional account IDs.
  if (command.account_id && command.account_id !== DEFAULT_ACCOUNT_ID) {
    throw new Error('The requested account runtime is not active in this worker.');
  }
  if (type === 'account_start' || type === 'account_resume') {
    if (type === 'account_start' && pool) {
      await pool.query('UPDATE bot_accounts SET enabled=TRUE,updated_at=NOW() WHERE id=$1::uuid AND deleted_at IS NULL',[DEFAULT_ACCOUNT_ID]);
    }
    if (type === 'account_resume') await assertDefaultAccountEnabled();
    shouldReconnect = true; clearResumeTimer(); clearReconnectTimer(); setDisconnectReason(null); if (!bot) createBot();
    return { message: 'Account start requested.', accountId: DEFAULT_ACCOUNT_ID };
  }
  if (type === 'account_stop' || type === 'account_pause') {
    if (type === 'account_stop' && pool) {
      await pool.query('UPDATE bot_accounts SET enabled=FALSE,updated_at=NOW() WHERE id=$1::uuid AND deleted_at IS NULL',[DEFAULT_ACCOUNT_ID]);
    }
    const reason = type === 'account_pause' ? 'Account paused' : 'Account stopped';
    shouldReconnect = false;
    clearReconnectTimer();
    clearResumeTimer();
    setDisconnectReason(reason);
    pauseMinecraftConnection(reason);
    return { message: type === 'account_pause' ? 'Account paused.' : 'Account stopped.', accountId: DEFAULT_ACCOUNT_ID };
  }
  if (type === 'account_restart' || type === 'account_reauthorize') {
    await assertDefaultAccountEnabled();
    if (pool) {
      const refreshed = await pool.query('SELECT username,host,port,minecraft_version,auth_type FROM bot_accounts WHERE id=$1::uuid AND deleted_at IS NULL',[DEFAULT_ACCOUNT_ID]).catch(() => ({rows:[]}));
      const account = refreshed.rows[0];
      if (account) {
        config.username = account.username;
        config.host = account.host;
        config.port = Number(account.port || 25565);
        config.version = account.minecraft_version || false;
        config.auth = account.auth_type;
      }
    }
    clearReconnectTimer();
    if (type === 'account_reauthorize') {
      shouldReconnect = false;
      suppressDefaultAuthCachePersist = true;
      try {
        if (bot) bot.quit('Account reauthorization requested');
        for (let attempt=0; bot && attempt<50; attempt++) await new Promise(resolve => setTimeout(resolve,100));
        await clearLegacyAuthCacheForReauthorization();
      } finally {
        suppressDefaultAuthCachePersist = false;
      }
      shouldReconnect = true;
      if (!bot) createBot();
    } else {
      shouldReconnect = true;
      if (bot) bot.quit('Account restart requested'); else createBot();
    }
    return { message: type === 'account_reauthorize' ? 'Account reauthorization requested.' : 'Account restart requested.', accountId: DEFAULT_ACCOUNT_ID };
  }

  if (type === 'chat') {
    if (!bot || typeof bot.chat !== 'function') throw new Error('Minecraft bot is not ready.');
    const cleanMessage = sanitizeSiteChatMessage(payload.message);
    if (!cleanMessage) throw new Error('Queued message is empty.');
    const playerInfoRefresh = await preparePlayerInfoRefresh(payload, cleanMessage);
    const isCommand = cleanMessage.startsWith('/') || cleanMessage.startsWith('!');
    const outgoing = isCommand ? cleanMessage : `[${requestedBy}] ${cleanMessage}`;
    const sent = sendMinecraftChat(outgoing);
    if (!sent) throw new Error('Minecraft bot is not ready.');
    // Profile refresh buttons are bot-owned maintenance actions. Keep the
    // requesting site user in the command audit trail, but attribute the chat
    // line and its archived copy to the Minecraft bot.
    const commandSender = playerInfoRefresh
      ? (bot.username || 'WheatMagnate')
      : requestedBy;
    const sentToDiscord = await sendGameChatMessageToDiscord(
      isCommand ? commandSender : (bot.username || 'WheatMagnate'),
      isCommand ? cleanMessage : outgoing,
      { allowMentions: false, source: 'site-command-chat' }
    );
    if (!sentToDiscord && DISCORD_CHAT_CHANNEL_ID && discordClient?.isReady?.()) {
      console.warn(`[Site Chat] Sent "${outgoing}" to Minecraft but failed to mirror it to Discord.`);
    }
    return { message: outgoing };
  }

  if (type === 'site_whisper_claim') {
    const username = String(payload.username || '').replace(/[^A-Za-z0-9_]/g, '').trim().slice(0, 32);
    if (!username) throw new Error('Whisper target is required.');
    siteWhisperTargets.set(username.toLowerCase(), { timestamp: Date.now(), siteUsername: requestedBy || null });
    await removeWhisperClaimPrompt(username);
    return { username, claimed: true };
  }

  if (type === 'site_whisper') {
    if (!bot || typeof bot.chat !== 'function') throw new Error('Minecraft bot is not ready.');
    const username = String(payload.username || '')
      .replace(/[^A-Za-z0-9_]/g, '')
      .trim()
      .slice(0, 32);
    const cleanMessage = sanitizeSiteChatMessage(payload.message);
    const commandAlias = String(payload.commandAlias || '').toLowerCase() === 'w' ? 'w' : 'msg';
    if (!username) throw new Error('Whisper target is required.');
    if (!cleanMessage) throw new Error('Queued whisper is empty.');
    if (!isMinecraftPlayerOnline(username)) {
      throw new DeferredBotCommandError(`Whisper target ${username} is offline; waiting for join.`, {
        offlineUntilJoin: true,
        deferredUntil: null
      });
    }

    siteWhisperTargets.set(username.toLowerCase(), {
      timestamp: Date.now(),
      siteUsername: requestedBy || null
    });
    whisperReplyAccounts.set(username.toLowerCase(), DEFAULT_ACCOUNT_ID);
    await removeWhisperClaimPrompt(username);
    let sentChunks = 0;
    for (const chunk of splitMinecraftMessage(cleanMessage)) {
      if (!bot?.entity) throw new Error('Minecraft bot is not ready.');
      const sent = sendMinecraftChat(`/${commandAlias} ${username} ${chunk}`);
      if (!sent) throw new Error('Minecraft bot is not ready.');
      outboundWhispers.set(`OUTBOUND:${username.toLowerCase()}:${cleanMinecraftChatMessage(chunk)}`, Date.now());
      sentChunks += 1;
      await new Promise(resolve => setTimeout(resolve, 400));
    }

    const messageId = String(payload.messageId || '').replace(/[^\d]/g, '');
    if (messageId && pool) {
      await pool.query(`
        UPDATE site_whisper_messages
        SET delivery_status = 'delivered'
        WHERE id = $1
          AND direction = 'outgoing'
      `, [messageId]);
    }

    const resourceRequestId = String(payload.resourceRequestId || '').replace(/[^\d]/g, '');
    if (resourceRequestId && pool) {
      await pool.query(`
        UPDATE resource_requests
        SET status=CASE WHEN status='ready' THEN 'notified' ELSE status END,
            notified_at=COALESCE(notified_at,NOW()),
            updated_at=NOW()
        WHERE id=$1
      `, [resourceRequestId]).catch(error => {
        console.error(`[Resource Requests] Failed to mark request #${resourceRequestId} as notified:`, error.message);
      });
    }

    return { username, chunks: sentChunks };
  }

  if (type === 'pause') {
    shouldReconnect = false;
    const minutes = Number(payload.minutes);
    lastCommandUser = `${requestedBy} via ${command.source || 'command bus'}`;
    if (Number.isFinite(minutes) && minutes > 0) {
      const safeMinutes = Math.min(1440, Math.floor(minutes));
      setDisconnectReason(`Paused for ${safeMinutes}m by ${requestedBy}`);
      if (bot) bot.quit(`Paused ${safeMinutes}m`);
      scheduleResume(safeMinutes * 60_000, `[Command Bus] Resume scheduled in ${safeMinutes}m`);
      return { message: `Paused for ${safeMinutes} minutes.` };
    }

    clearReconnectTimer();
    clearResumeTimer();
    setDisconnectReason(`Paused by ${requestedBy}`);
    if (bot) bot.quit('Pause until resume');
    return { message: 'Paused until resume.' };
  }

  if (type === 'resume') {
    await assertDefaultAccountEnabled();
    shouldReconnect = true;
    clearResumeTimer();
    clearReconnectTimer();
    setDisconnectReason(null);
    if (!bot) createBot();
    return { message: 'Resume requested.' };
  }

  if (type === 'restart') {
    await assertDefaultAccountEnabled();
    shouldReconnect = true;
    clearResumeTimer();
    clearReconnectTimer();
    lastCommandUser = `${requestedBy} via ${command.source || 'command bus'}`;
    setDisconnectReason(`Restart requested by ${requestedBy}`);
    if (bot) {
      bot.quit('Restart command');
    } else {
      createBot();
    }
    return { message: 'Restart requested.' };
  }

  if (type === 'set_whitelist_mode') {
    runtimeSettings.whitelistMode = Boolean(payload.enabled);
    await persistRuntimeSetting('whitelistMode');
    return { whitelistMode: runtimeSettings.whitelistMode };
  }

  if (type === 'set_danger_radius') {
    const value = Number(payload.value);
    if (!DANGER_RADIUS_OPTIONS.includes(value)) throw new Error('Invalid danger radius.');
    runtimeSettings.dangerRadius = value;
    await persistRuntimeSetting('dangerRadius');
    return { dangerRadius: value };
  }

  if (type === 'set_message_cooldown') {
    const value = Number(payload.value);
    if (!MESSAGE_COOLDOWN_OPTIONS.includes(value)) throw new Error('Invalid message cooldown.');
    runtimeSettings.messageCooldownMs = value;
    await persistRuntimeSetting('messageCooldownMs');
    return { messageCooldownMs: value };
  }

  if (type === 'kill_aura_targets') {
    const targets = normalizeKillAuraTargets(payload.targets);
    const status = killAura.setTargets(targets);
    if (!targets.length && status.enabled) killAura.setEnabled(false);
    const nextStatus = killAura.getStatus();
    await persistKillAuraState(DEFAULT_ACCOUNT_ID, {
      desiredEnabled: nextStatus.enabled,
      selectedMobs: nextStatus.targets
    });
    await writeBotStatusSnapshot().catch(() => {});
    return nextStatus;
  }

  if (type === 'kill_aura_range') {
    if (!isValidKillAuraRange(payload.value)) throw new Error('Kill Aura range must be between 0.5 and 3.0 blocks in 0.1 increments.');
    const status = killAura.setAttackRange(payload.value);
    await persistKillAuraState(DEFAULT_ACCOUNT_ID, {
      desiredEnabled: status.enabled,
      selectedMobs: status.targets,
      attackRange: status.attackRange
    });
    await writeBotStatusSnapshot().catch(() => {});
    return status;
  }

  if (type === 'kill_aura_criticals_toggle') {
    const current = killAura.getStatus();
    const enabled = typeof payload.enabled === 'boolean' ? payload.enabled : !current.criticalsEnabled;
    const status = killAura.setCriticalsEnabled(enabled);
    await persistKillAuraState(DEFAULT_ACCOUNT_ID, {
      desiredEnabled: status.enabled,
      selectedMobs: status.targets,
      criticalsEnabled: status.criticalsEnabled
    });
    await writeBotStatusSnapshot().catch(() => {});
    return status;
  }

  if (type === 'kill_aura_toggle') {
    if (Array.isArray(payload.targets)) {
      killAura.setTargets(normalizeKillAuraTargets(payload.targets));
    }
    const current = killAura.getStatus();
    const enabled = typeof payload.enabled === 'boolean' ? payload.enabled : !current.enabled;
    if (enabled) {
      farm.suspend();
      await setObsidianFarmDesiredEnabled(false);
      followFeature.stop();
      stoneMiner.stop();
      trader.stop({ flush: false });
    }
    const status = killAura.setEnabled(enabled, bot);
    await persistKillAuraState(DEFAULT_ACCOUNT_ID, {
      desiredEnabled: status.enabled,
      selectedMobs: status.targets
    });
    await writeBotStatusSnapshot().catch(() => {});
    return status;
  }

  if (type === 'follow') {
    if (!bot?.entity) throw new Error('Minecraft bot is offline.');
    const username = String(payload.username || '').trim();
    if (!username) throw new Error('Username is required.');
    if (killAura.getStatus().enabled) {
      killAura.setEnabled(false);
      await persistKillAuraState(DEFAULT_ACCOUNT_ID, {
        desiredEnabled: false,
        selectedMobs: killAura.getStatus().targets
      });
    }
    farm.suspend();
    stoneMiner.stop();
    trader.stop({ flush: false });
    followFeature.start(bot, username);
    return { targetUsername: followFeature.getStatus().targetUsername };
  }

  if (type === 'follow_stop') {
    followFeature.stop();
    return { message: 'Follow stopped.' };
  }

  if (type === 'drop_item') {
    if (!bot?.entity) throw new Error('Minecraft bot is offline.');
    const item = findInventoryItemForDrop(bot, payload);

    const targetUsername = await dropItemToNearestPlayer(item);
    await writeBotStatusSnapshot().catch(() => {});
    return { item: item.name, count: item.count, targetUsername };
  }

  if (type === 'inventory_move') {
    const result = await moveInventorySlot(bot, payload);
    await writeBotStatusSnapshot().catch(() => {});
    return result;
  }

  if (type === 'whitelist_add') {
    const username = String(payload.username || '').trim();
    if (!username) throw new Error('Username is required.');
    const { changed } = await addUsernameToWhitelist(username, requestedBy);
    return { username, changed };
  }

  if (type === 'whitelist_remove') {
    const username = String(payload.username || '').trim();
    if (!username) throw new Error('Username is required.');
    const result = await removeUsernameFromWhitelist(username);
    return { username, changed: result.changed };
  }

  if (type === 'ignore_chat') {
    const username = String(payload.username || '').trim();
    if (!username) throw new Error('Username is required.');
    if (!pool) throw new Error('Database not configured.');
    await addIgnoredPlayer(username, requestedBy);
    ignoredChatUsernames = await loadIgnoredChatUsernames();
    return { username };
  }

  if (type === 'unignore_chat') {
    const username = String(payload.username || '').trim();
    if (!username) throw new Error('Username is required.');
    if (!pool) throw new Error('Database not configured.');
    await removeIgnoredPlayer(username);
    ignoredChatUsernames = await loadIgnoredChatUsernames();
    return { username };
  }

  if (type === 'stone_miner_learn') {
    const enabled = typeof payload.enabled === 'boolean' ? payload.enabled : !stoneMiner.getStatus().learning;
    if (enabled) {
      if (!bot?.entity) throw new Error('Minecraft bot is offline.');
      if (farm.getStatus().enabled || obsidianStats.desiredEnabled) {
        throw new Error('Stop the Obsidian Farm before teaching the Stone Miner.');
      }
      trader.stop({ flush: false });
      followFeature.stop();
      if (killAura.getStatus().enabled) {
        killAura.setEnabled(false);
        await persistKillAuraState(DEFAULT_ACCOUNT_ID, {
          desiredEnabled: false,
          selectedMobs: killAura.getStatus().targets
        });
      }
    }
    const status = stoneMiner.setLearning(enabled);
    await writeBotStatusSnapshot().catch(() => {});
    return status;
  }

  if (type === 'stone_miner_toggle') {
    const enabled = typeof payload.enabled === 'boolean' ? payload.enabled : !stoneMiner.getStatus().enabled;
    if (enabled) {
      if (farm.getStatus().enabled || obsidianStats.desiredEnabled) {
        throw new Error('Stop the Obsidian Farm before starting the Stone Miner.');
      }
      trader.stop({ flush: false });
      followFeature.stop();
      if (killAura.getStatus().enabled) {
        killAura.setEnabled(false);
        await persistKillAuraState(DEFAULT_ACCOUNT_ID, {
          desiredEnabled: false,
          selectedMobs: killAura.getStatus().targets
        });
      }
    }
    const status = enabled ? stoneMiner.start() : stoneMiner.stop();
    await writeBotStatusSnapshot().catch(() => {});
    return status;
  }

  if (type === 'trader_scan' || type === 'trader_toggle') {
    const enabled = type === 'trader_scan' || (typeof payload.enabled === 'boolean' ? payload.enabled : !trader.getStatus().enabled);
    if (enabled) {
      if (farm.getStatus().enabled || obsidianStats.desiredEnabled) {
        throw new Error('Stop the Obsidian Farm before using the Trader.');
      }
      followFeature.stop();
      stoneMiner.stop();
      if (killAura.getStatus().enabled) {
        killAura.setEnabled(false);
        await persistKillAuraState(DEFAULT_ACCOUNT_ID, {
          desiredEnabled: false,
          selectedMobs: killAura.getStatus().targets
        });
      }
    }
    const status = type === 'trader_scan' ? await trader.scan() : enabled ? trader.start() : trader.stop();
    await writeBotStatusSnapshot().catch(() => {});
    return status;
  }

  if (type === 'trader_configure') {
    const status = trader.configure(payload);
    await writeBotStatusSnapshot().catch(() => {});
    return status;
  }

  if (type === 'stone_miner_clear') {
    const status = stoneMiner.clearBlocks();
    await writeBotStatusSnapshot().catch(() => {});
    return status;
  }

  if (type === 'obsidian_toggle') {
    return toggleObsidianFarmFromControl(
      typeof payload.enabled === 'boolean' ? payload.enabled : null
    );
  }

  if (type === 'obsidian_radius_toggle') {
    const nextRadius = farm.cycleCauldronRadius();
    if (!nextRadius) throw new Error('Configure obsidian farm coordinates before changing the radius.');
    await persistObsidianFarmCoordinates();
    await writeBotStatusSnapshot().catch(() => {});
    return { radius: nextRadius };
  }

  if (type === 'obsidian_reset_coordinates') {
    farm.suspend();
    await setProtectionLeverState(true).catch(() => false);
    await setObsidianFarmDesiredEnabled(false);
    await clearObsidianFarmCoordinates();
    farm.resetConfig();
    await writeBotStatusSnapshot().catch(() => {});
    return { message: 'Farm coordinates were reset.' };
  }

  if (type === 'obsidian_set_coordinates') {
    const x = Number(payload.x);
    const y = Number(payload.y);
    const z = Number(payload.z);
    const radius = Number(payload.radius);
    if (![x, y, z].every(Number.isFinite)) {
      throw new Error('X, Y and Z coordinates must be numbers.');
    }
    const options = Number.isFinite(radius) ? { maxCauldronDist: radius } : {};
    farm.configure(x, y, z, options);
    await persistObsidianFarmCoordinates();
    await writeBotStatusSnapshot().catch(() => {});
    return { config: farm.getStatus().config };
  }

  if (type === 'child_toggle') {
    if (!growingChild) initializeGrowingChild();
    const status = growingChild.toggleEnabled();
    return { enabled: status.enabled };
  }

  if (type === 'child_say') {
    if (!bot?.entity || typeof bot.chat !== 'function') throw new Error('Minecraft bot is offline.');
    if (!growingChild) initializeGrowingChild();
    const payload = await growingChild?.speak('button', [], 'minecraft');
    if (!payload) throw new Error('Growing Child AI is disabled or has nothing to say.');
    return { phrase: payload.phrase || null };
  }

  if (type === 'log_toggle') {
    const tag = String(payload.tag || '').trim();
    if (!tag) throw new Error('Choose a log to switch.');
    const muted = !logSwitches.isMuted(tag);
    runtimeSettings.mutedLogTags = logSwitches.setMuted(tag, typeof payload.enabled === 'boolean' ? !payload.enabled : muted);
    await persistRuntimeSetting('mutedLogTags');
    await saveAdminSetting('logTags', logSwitches.listTags());
    return { tag, enabled: !logSwitches.isMuted(tag), mutedLogTags: runtimeSettings.mutedLogTags };
  }

  if (type === 'gemini_toggle') {
    runtimeSettings.geminiEnabled = !runtimeSettings.geminiEnabled;
    await persistRuntimeSetting('geminiEnabled');
    return { geminiEnabled: runtimeSettings.geminiEnabled };
  }

  if (type === 'child_public_toggle') {
    runtimeSettings.childPublicSpeech = !runtimeSettings.childPublicSpeech;
    growingChild?.setMinecraftPublicSpeechEnabled(runtimeSettings.childPublicSpeech);
    await persistRuntimeSetting('childPublicSpeech');
    return { childPublicSpeech: runtimeSettings.childPublicSpeech };
  }

  if (['child_memory_delete','child_memory_correct','child_forget_user','child_style_update','child_example_add','child_example_update','child_example_delete','child_export_state','child_import_state'].includes(type)) {
    if (!growingChild) initializeGrowingChild();
    if (type === 'child_memory_delete') return { deleted: growingChild.deleteMemory(Number(payload.memoryId ?? payload.id)) };
    if (type === 'child_memory_correct') {
      const ttlDays = Math.max(1, Math.min(3650, Number(payload.ttlDays) || growingChild.config.memoryDefaultTtlDays));
      const requestedConfidence = Number(payload.confidence);
      return { memoryId: growingChild.correctMemory(Number(payload.memoryId ?? payload.id), {
        factValue: String(payload.factValue || ''),
        confidence: Number.isFinite(requestedConfidence) ? Math.max(0, Math.min(1, requestedConfidence)) : 0.8,
        expiresAt: new Date(Date.now() + ttlDays * 86_400_000).toISOString(),
        sourceRef: command.requested_by || null
      }) };
    }
    if (type === 'child_forget_user') return { deleted: growingChild.forgetUser(String(payload.source || 'minecraft'), String(payload.subjectId || '')) };
    if (type === 'child_style_update') return { profile: growingChild.updatePlayerStyle(
      String(payload.source || 'minecraft'),
      String(payload.subjectId || ''),
      { tone: String(payload.tone || 'auto'), responseLength: String(payload.responseLength || 'auto'), notes: String(payload.notes || '') }
    ) };
    if (type === 'child_example_add') return { exampleId: growingChild.addResponseExample({
      subjectSource: payload.subjectId ? String(payload.source || 'minecraft') : null,
      subjectId: payload.subjectId ? String(payload.subjectId) : null,
      triggerText: String(payload.triggerText || ''),
      responseText: String(payload.responseText || ''),
      createdBy: command.requested_by || null
    }) };
    if (type === 'child_example_update') return { exampleId: growingChild.updateResponseExample(
      Number(payload.exampleId ?? payload.id),
      { triggerText: payload.triggerText, responseText: payload.responseText, active: payload.active }
    ) };
    if (type === 'child_example_delete') return { deleted: growingChild.deleteResponseExample(Number(payload.exampleId ?? payload.id)) };
    if (type === 'child_export_state') return { state: growingChild.exportState() };
    if (type === 'child_import_state') return { stats: growingChild.importState(payload.state) };
  }

  throw new Error(`Unsupported command type: ${type}`);
}

async function persistManagedRuntimeStatus(status) {
  if (!pool || !status?.accountId) return;
  await pool.query(`INSERT INTO bot_account_runtime_state(account_id,status,current_task,last_error,started_at,updated_at,status_payload)
    VALUES($1::uuid,$2,$3,$4,$5,NOW(),$6) ON CONFLICT(account_id) DO UPDATE SET
    status=EXCLUDED.status,current_task=EXCLUDED.current_task,last_error=EXCLUDED.last_error,
    started_at=EXCLUDED.started_at,updated_at=NOW(),status_payload=EXCLUDED.status_payload`,
  [status.accountId,status.status,status.task,status.lastError,status.startedAt,status]);
}

async function resetAccountRuntimeStatusesForBoot() {
  if (!pool) return;
  await pool.query(`
    INSERT INTO bot_account_runtime_state(
      account_id,status,current_task,desired_enabled,last_error,started_at,updated_at,status_payload
    )
    SELECT
      account.id,
      CASE WHEN account.enabled THEN 'connecting' ELSE 'stopped' END,
      'idle',
      account.enabled,
      NULL,
      NULL,
      NOW(),
      jsonb_build_object(
        'accountId',account.id,
        'username',account.username,
        'isPrimary',account.is_default,
        'connected',false,
        'lifecycle',CASE WHEN account.enabled THEN 'connecting' ELSE 'offline' END,
        'status',CASE WHEN account.enabled THEN 'connecting' ELSE 'stopped' END,
        'task','idle',
        'health',NULL,
        'food',NULL,
        'ping',NULL,
        'nearbyPlayers','[]'::jsonb,
        'observedAt',NOW()
      )
    FROM bot_accounts account
    WHERE account.deleted_at IS NULL
    ON CONFLICT(account_id) DO UPDATE SET
      status=EXCLUDED.status,
      current_task='idle',
      desired_enabled=EXCLUDED.desired_enabled,
      last_error=NULL,
      started_at=NULL,
      updated_at=NOW(),
      status_payload=EXCLUDED.status_payload
  `);
}

async function initializeMultiAccountManager() {
  if (!pool || multiBotManager) return;
  multiAccountRegistry = new AccountRegistry(new AccountRepository(pool));
  const accounts = await multiAccountRegistry.load();
  const [killAuraStatesResult, managedFarmStates] = await Promise.all([
    pool.query('SELECT account_id,desired_enabled,selected_mobs,attack_range,criticals_enabled FROM kill_aura_state'),
    loadManagedFarmStates(pool)
  ]);
  const killAuraStates = new Map(killAuraStatesResult.rows.map(row => [
    row.account_id,
    {
      desiredEnabled: Boolean(row.desired_enabled),
      selectedMobs: normalizeKillAuraTargets(row.selected_mobs),
      attackRange: normalizeKillAuraRange(row.attack_range),
      criticalsEnabled: Boolean(row.criticals_enabled)
    }
  ]));
  multiBotManager = new BotManager({
    registry: multiAccountRegistry,
    startDelayMs: BOT_START_DELAY_MS,
    startJitterMs: BOT_START_JITTER_MS,
    // A player is waiting for the Pearl Loader; farm reconnects can wait
    isPriorityAccount: account => account.role === PEARL_LOADER_ROLE,
    runtimeFactory: account => {
      let lastLoggedRuntimeState = null;
      let runtime = null;
      let managedFarmWriteQueue = Promise.resolve();
      const enqueueManagedFarmWrite = (label, operation) => {
        managedFarmWriteQueue = managedFarmWriteQueue
          .then(operation)
          .catch(error => console.error(`[Obsidian Stats] ${label} failed for ${account.displayName}:`, error.message));
        return managedFarmWriteQueue;
      };
      runtime = new MinecraftBotRuntime({
        account,
        authCacheRoot: MINECRAFT_PROFILES_FOLDER,
        authCacheStore,
        isWhitelisted: (username, uuid = null) =>
          isWhitelistedIdentity(whitelistEntries, username, uuid) ||
          (account.role === PEARL_LOADER_ROLE && pearlLoaderFeature?.isExpectedPlayer(account.id, username)),
        dangerRadius: runtimeSettings.dangerRadius,
        moduleOptions: {
          obsidianState: managedFarmStates.get(account.id) || null,
          notify: payload => reportNotification(payload.eventType || 'farm_stalled', {
            ...payload,
            title: `${account.displayName} — ${payload.title || 'Obsidian Farm'}`,
            metadata: { ...(payload.metadata || {}), accountId: account.id, username: account.username }
          }),
          systemLogger: entry => recordSystemLog({
            ...entry,
            accountId: account.id
          }),
          stoneMinerHooks: stoneMinerStatsHooks(account.id, account.displayName)
        },
        killAuraFactory: () => createKillAuraFeature({
          attackRange: killAuraStates.get(account.id)?.attackRange,
          criticalsEnabled: killAuraStates.get(account.id)?.criticalsEnabled,
          isProtectedPlayer: isKillAuraProtectedPlayer,
          onKill: ({ mobName }) => recordKillAuraKill(account.id, mobName)
            .catch(error => console.error(`[Kill Aura] Failed to persist kill for ${account.displayName}:`, error.message)),
          onStatus: () => {
            if (runtime) runtime.emit('status', runtime.getStatus());
          }
        }),
        botFactory: options => {
          return createMinecraftBot({
            ...options,
            closeTimeout: MINECRAFT_CONNECT_TIMEOUT_MS,
            checkTimeoutInterval: MINECRAFT_KEEP_ALIVE_TIMEOUT_MS
          });
        }
      });
      // Shutdown waits for this queue after the runtime has published its
      // paused physical loop while preserving desired_enabled=true for resume.
      runtime.flushFarmPersistence = () => managedFarmWriteQueue;
      runtime.obsidianFarm.configureRuntime({
        onMined: () => enqueueManagedFarmWrite('Mining persistence', () => recordManagedObsidianMined(pool, account.id)),
        onPickaxeRetired: details => enqueueManagedFarmWrite('Pickaxe persistence', () => recordManagedPickaxeRetired(pool, account.id, details)),
        onSuppliesChanged: supplies => enqueueManagedFarmWrite('Supply persistence', () => saveManagedObsidianSupplies(pool, account.id, supplies)),
        onFatalStop: error => {
          enqueueManagedFarmWrite('Farm state persistence', () => syncManagedFarmState(pool, account.id, { desiredEnabled: false }));
          return reportNotification('farm_stalled', {
            title: `${account.displayName} — Obsidian Farm stopped`,
            message: error?.message || 'The farm stopped unexpectedly.',
            metadata: { accountId: account.id, username: account.username }
          });
        }
      });
      const savedKillAura = killAuraStates.get(account.id) || { desiredEnabled: false, selectedMobs: [], attackRange: 3, criticalsEnabled: false };
      runtime.setKillAuraTargets(savedKillAura.selectedMobs);
      runtime.setKillAuraAttackRange(savedKillAura.attackRange);
      runtime.setKillAuraCriticalsEnabled(savedKillAura.criticalsEnabled);
      if (account.role !== PEARL_LOADER_ROLE && savedKillAura.desiredEnabled && savedKillAura.selectedMobs.length) {
        runtime.setKillAuraEnabled(true);
      }
      runtime.on('connection-slot', ({ waitedMs }) => {
        if (waitedMs < 1000) return;
        pearlLoaderFeature?.recordRuntimeEvent(account.id, 'info',
          `${account.displayName}: waited ${(waitedMs / 1000).toFixed(1)} s for a connection slot.`, { waitedMs });
      });
      let wasConnected = false;
      runtime.on('status', status => {
        refreshObserver();
        // Shown on the site as "last in game"
        const connected = status.status === 'connected';
        if (connected && !wasConnected) {
          multiAccountRegistry?.repository?.markConnected?.(account.id)
            .catch(error => console.error(`[Accounts] Could not record the connection of ${account.id}:`, error.message));
        }
        wasConnected = connected;
        persistManagedRuntimeStatus(status).catch(error => console.error(`[Accounts] Status persistence failed for ${account.id}:`, error.message));
        enqueueManagedFarmWrite('Farm state persistence', () => syncManagedFarmState(
          pool,
          account.id,
          status.modules?.obsidianFarm || status.obsidian || {}
        ));
        const signature = `${status.status}:${status.task}:${status.lastError || ''}`;
        if (signature === lastLoggedRuntimeState) return;
        lastLoggedRuntimeState = signature;
        const level = status.status === 'error' ? 'error' : status.lastError ? 'warn' : 'info';
        const message = `${account.displayName}: ${status.status} (${status.task}).`;
        const details = { status: status.status, task: status.task, error: status.lastError || null };
        // A Pearl Loader request writes one summary log that already carries these.
        if (pearlLoaderFeature?.recordRuntimeEvent(account.id, level, message, details)) return;
        recordSystemLog({
          level,
          category: 'minecraft_runtime',
          message,
          details,
          accountId: account.id
        }).catch(() => {});
      });
      runtime.on('security-disconnect', threat => recordSystemLog({
        level: 'warn',
        category: 'security',
        message: `${account.displayName}: disconnected after detecting non-whitelisted player ${threat.username}.`,
        details: { username: threat.username, distance: threat.distance, detectedAt: threat.detectedAt },
        accountId: account.id
      }).catch(() => {}));
      runtime.on('auth-cache-error', error => console.error(`[Accounts] Auth-cache persistence failed for ${account.id}:`,error.message));
      runtime.on('monitor-error', error => console.error(`[Accounts] AFK monitor failed for ${account.id}:`,error.message));
      runtime.on('chat', event => {
        // The observer's chat already goes through attachObserverListeners
        if (runtime.bot && runtime.bot === observerBot) return;
        playerInfoObservation.observe(event.username, event.message);
      });
      runtime.on('player-joined', player => {
        if (String(player.username || '').toLowerCase() !== String(account.username || '').toLowerCase()) {
          schedulePlayerSkinHistoryRefresh(player,`${account.displayName} join`);
        }
      });
      runtime.on('whisper', async whisper => {
        if (account.role === PEARL_LOADER_ROLE && await pearlLoaderFeature?.handleLoaderWhisper(account.id, whisper.username, whisper.message)) return;
        await handleAccountWhisper(runtime.account || account, runtime, whisper)
          .catch(error => console.error(`[Accounts] Whisper handling failed for ${account.id}:`, error.message));
      });
      runtime.on('profile-resolved', async profile => {
        try {
          const duplicate = multiAccountRegistry.list().find(item => item.id !== profile.accountId && item.username.toLowerCase() === profile.username.toLowerCase());
          if (duplicate) {
            runtime.lastError = `Minecraft profile ${profile.username} is already assigned to ${duplicate.displayName}.`;
            runtime.status = 'error';
            await runtime.stop('Duplicate Minecraft profile');
            await persistManagedRuntimeStatus({...runtime.getStatus(),status:'error',lastError:runtime.lastError});
            return;
          }
          await multiAccountRegistry.update(profile.accountId,{username:profile.username});
          console.log(`[Accounts] ${account.displayName}: Minecraft username updated from ${profile.previousUsername} to ${profile.username}.`);
        } catch (error) {
          console.error(`[Accounts] Failed to persist resolved profile for ${profile.accountId}:`,error.message);
        }
      });
      runtime.on('device-code', code => {
        const verificationUri = code.verification_uri || code.verificationUri || 'https://microsoft.com/link';
        const userCode = code.user_code || code.userCode || null;
        pool.query(`INSERT INTO bot_account_runtime_state(account_id,status,current_task,updated_at,status_payload) VALUES($1::uuid,'authorizing','idle',NOW(),$2::jsonb)
          ON CONFLICT(account_id) DO UPDATE SET status='authorizing',updated_at=NOW(),status_payload=bot_account_runtime_state.status_payload||EXCLUDED.status_payload`, [account.id,JSON.stringify({authState:'waiting',deviceCode:userCode,verificationUri})]).catch(()=>{});
        sendOwnerDM('Microsoft Login', `Account: **${account.username}**\nAccount ID: \`${account.id}\`\n\nOpen ${verificationUri} and enter code **${userCode || 'shown in the server log'}**.`, 16776960);
      });
      runtime.on('end', reason => {
        refreshObserver();
        const normalizedReason = normalizeStatusReason(reason) || 'Connection closed';
        persistManagedRuntimeStatus(runtime.getStatus()).catch(() => {});
        if (pearlLoaderFeature?.recordRuntimeEvent(account.id, 'warn', `${account.displayName}: Minecraft connection ended.`, { reason: normalizedReason })) return;
        recordSystemLog({
          level: 'warn',
          category: 'minecraft_runtime',
          message: `${account.displayName}: Minecraft connection ended.`,
          details: { reason: normalizedReason },
          accountId: account.id
        }).catch(() => {});
      });
      return runtime;
    }
  });
  pearlLoaderFeature = createPearlLoaderFeature({
    pool,
    getRegistry: () => multiAccountRegistry,
    getManager: () => multiBotManager,
    sendPrimaryWhisper: async (username, message) => {
      const safeUsername = String(username || '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 16);
      const safeMessage = String(message || '').replace(/[\r\n]+/g, ' ').trim();
      if (!safeUsername || !safeMessage || !sendMinecraftChat(`/w ${safeUsername} ${safeMessage}`)) throw new Error('WheatMagnate is not connected.');
    },
    log: (level, message, details) => recordSystemLog({ level,category:'pearl_loader',message,details }).catch(() => {})
  });
  // Every bot in game near the stasis chambers looks at them once a minute:
  // which hold a pearl, and which saved coordinates have no trapdoor
  if (!pearlChamberScanInterval) {
    pearlChamberScanInterval = setInterval(() => {
      const bots = multiBotManager?.getAllContexts?.().map(context => context?.bot) || [];
      void pearlLoaderFeature?.scanWithBots([bot, ...bots]);
    }, PEARL_CHAMBER_SCAN_INTERVAL_MS);
    pearlChamberScanInterval.unref?.();
  }
  multiBotManager.registerContext(primaryBotContext);
  for (const account of accounts.filter(item => item.enabled && !item.isDefault)
    .filter(item => item.role !== PEARL_LOADER_ROLE)) {
    await multiBotManager.start(account.id).catch(error => console.error(`[Accounts] Could not start ${account.displayName}:`, error.message));
  }
}

// A private message to one of the other bots gets the same handling as one to
// WheatMagnate (commands, the site, Discord) and is answered from that bot
async function handleAccountWhisper(account, runtime, { username, message }) {
  const receiver = runtime?.bot;
  const safeUsername = String(username || '').trim();
  if (!safeUsername || safeUsername.toLowerCase() === String(receiver?.username || account.username || '').toLowerCase()) return;
  const usernameKey = safeUsername.toLowerCase();
  const cleanedWhisper = cleanMinecraftChatMessage(String(message || '')
    .replace(/§[0-9a-fk-or]/gi, '')
    .replace(/[\u0000-\u0008\u000B-\u000C\u000E-\u001F\u007F]/g, '')
    .trim());
  const siteKey = `${account.id}:${usernameKey}`;
  if (isIgnoredChatPlayer(safeUsername)) {
    siteWhisperTargets.delete(siteKey);
    return;
  }

  const reply = text => {
    if (!receiver?.entity || !sendMinecraftChat(`/w ${safeUsername} ${String(text || '').replace(/[\r\n]+/g, ' ').trim()}`, { bot: receiver })) {
      throw new Error(`${account.displayName || account.username} is not in game.`);
    }
  };
  // The Pearl Loader account only comes in for a request; it takes no commands
  if (account.role !== PEARL_LOADER_ROLE &&
      await pearlLoaderFeature?.handlePrimaryWhisper(safeUsername, cleanedWhisper, { reply })) return;

  // The observer may also have read the line as public chat
  recentWhispers.set(`WHISPER:${safeUsername}:${cleanedWhisper}`, Date.now());
  recentWhispers.set(`WHISPER:${usernameKey}:${cleanedWhisper}`, Date.now());
  cancelPendingGameChat(safeUsername, cleanedWhisper);
  whisperReplyAccounts.set(usernameKey, account.id);

  const siteState = siteWhisperTargets.get(siteKey);
  const siteTimestamp = typeof siteState === 'object' ? siteState?.timestamp : siteState;
  const hasActiveSiteDialog = Boolean(siteTimestamp) && Date.now() - siteTimestamp <= SITE_WHISPER_TTL_MS;
  if (siteState && !hasActiveSiteDialog) siteWhisperTargets.delete(siteKey);
  const siteUsername = typeof siteState === 'object' && siteState.siteUsername
    ? siteState.siteUsername
    : DEFAULT_SITE_WHISPER_USERNAME;
  recordSiteWhisperMessage(safeUsername, 'incoming', cleanedWhisper, siteUsername, account.id)
    .catch(error => console.error(`[Accounts] Whisper persistence failed for ${account.id}:`, error.message));

  if (hasActiveSiteDialog) {
    siteWhisperTargets.set(siteKey, { timestamp: Date.now(), siteUsername });
    return;
  }
  await sendWhisperToDiscord(safeUsername, cleanedWhisper, { recipient: receiver?.username || account.username });
}

async function executeManagedAccountCommand(command) {
  await multiAccountRegistry?.load();
  const runtime = multiBotManager?.get(command.account_id);
  const refreshedAccount = multiAccountRegistry?.get(command.account_id);
  if (runtime && refreshedAccount) runtime.account = refreshedAccount;
  const type = String(command.command_type || '');
  const payload = command.payload || {};
  if (refreshedAccount?.role === PEARL_LOADER_ROLE &&
      ['account_start','account_restart','account_reauthorize','account_resume'].includes(type)) {
    throw new Error('Pearl Loader can start only for a player Load request.');
  }
  // Only Start may connect an account whose "Account enabled" is off.
  if (refreshedAccount && !refreshedAccount.enabled &&
      ['account_restart','account_reauthorize','account_resume','resume'].includes(type)) {
    throw new Error(DISABLED_ACCOUNT_MESSAGE);
  }
  if (type === 'account_start') {
    await multiAccountRegistry.update(command.account_id, { enabled:true });
    return multiBotManager.start(command.account_id);
  }
  if (type === 'account_stop') {
    await multiAccountRegistry.update(command.account_id, { enabled:false });
    return multiBotManager.stop(command.account_id);
  }
  if (type === 'account_remove') return multiBotManager.remove(command.account_id, { force: true });
  if (type === 'account_restart') return multiBotManager.recreate(command.account_id);
  if (type === 'account_reauthorize') return multiBotManager.reauthorize(command.account_id);
  if (type === 'account_pause') return multiBotManager.pause(command.account_id);
  if (type === 'account_resume') return multiBotManager.resume(command.account_id);
  if (!runtime) throw new Error('Account runtime is not active.');
  if (runtime.account?.role === PEARL_LOADER_ROLE) {
    throw new Error('Manual modules and commands are disabled for the Pearl Loader account.');
  }
  if (type.startsWith('child_') || type.startsWith('gemini_') || type.startsWith('site_whisper')) {
    assertModuleAvailable(runtime.account, type.startsWith('site_whisper') ? 'whisper' : 'growingChild');
  }
  if (type === 'pause') return runtime.pause();
  if (type === 'resume') return runtime.resume();
  if (type === 'site_whisper_claim') {
    const username = String(payload.username || '').replace(/[^A-Za-z0-9_]/g, '').trim().slice(0, 32);
    if (!username) throw new Error('Whisper target is required.');
    siteWhisperTargets.set(`${command.account_id}:${username.toLowerCase()}`, {
      timestamp: Date.now(),
      siteUsername: sanitizeBridgeSender(command.requested_by || command.source) || null
    });
    await removeWhisperClaimPrompt(username);
    return { username, claimed: true };
  }
  if (type === 'site_whisper') {
    const receiver = runtime.bot;
    if (!receiver?.entity) throw new Error('Account is not connected.');
    const username = String(payload.username || '').replace(/[^A-Za-z0-9_]/g, '').trim().slice(0, 32);
    const cleanMessage = sanitizeSiteChatMessage(payload.message);
    const commandAlias = String(payload.commandAlias || '').toLowerCase() === 'w' ? 'w' : 'msg';
    if (!username) throw new Error('Whisper target is required.');
    if (!cleanMessage) throw new Error('Queued whisper is empty.');
    if (!isMinecraftPlayerOnline(username)) {
      throw new DeferredBotCommandError(`Whisper target ${username} is offline; waiting for join.`, {
        offlineUntilJoin: true,
        deferredUntil: null
      });
    }
    siteWhisperTargets.set(`${command.account_id}:${username.toLowerCase()}`, {
      timestamp: Date.now(),
      siteUsername: sanitizeBridgeSender(command.requested_by || command.source) || null
    });
    whisperReplyAccounts.set(username.toLowerCase(), command.account_id);
    await removeWhisperClaimPrompt(username);
    let sentChunks = 0;
    for (const chunk of splitMinecraftMessage(cleanMessage)) {
      if (!receiver.entity || !sendMinecraftChat(`/${commandAlias} ${username} ${chunk}`, { bot: receiver })) {
        throw new Error('Account is not connected.');
      }
      outboundWhispers.set(`OUTBOUND:${username.toLowerCase()}:${cleanMinecraftChatMessage(chunk)}`, Date.now());
      sentChunks += 1;
      await new Promise(resolve => setTimeout(resolve, 400));
    }
    const messageId = String(payload.messageId || '').replace(/[^\d]/g, '');
    if (messageId && pool) {
      await pool.query(`
        UPDATE site_whisper_messages
        SET delivery_status = 'delivered'
        WHERE id = $1
          AND direction = 'outgoing'
      `, [messageId]);
    }
    return { username, chunks: sentChunks };
  }
  if (type === 'chat') {
    if (!runtime.bot?.chat) throw new Error('Account is not connected.');
    const cleanMessage = sanitizeSiteChatMessage(payload.message);
    if (!cleanMessage) throw new Error('Queued message is empty.');
    await preparePlayerInfoRefresh(payload, cleanMessage);
    runtime.bot.chat(cleanMessage);
    return { sent: true };
  }
  if (type === 'inventory_move') {
    const result = await moveInventorySlot(runtime.bot, payload);
    await persistManagedRuntimeStatus(runtime.getStatus());
    return result;
  }
  if (type === 'drop_item') {
    const result = await runtime.dropItem(payload, tossStackToNearestPlayer, findInventoryItemForDrop);
    await persistManagedRuntimeStatus(runtime.getStatus());
    return result;
  }
  if (type === 'obsidian_set_coordinates') {
    const x = Number(payload.x);
    const y = Number(payload.y);
    const z = Number(payload.z);
    if (![x, y, z].every(Number.isFinite)) throw new Error('Valid Obsidian Farm coordinates are required.');
    const status = runtime.configureObsidian(x, y, z, { maxCauldronDist: payload.maxCauldronDist ?? payload.radius });
    await syncManagedFarmState(pool, command.account_id, status);
    return status;
  }
  if (type === 'obsidian_radius_toggle') {
    const status = {
      maxCauldronDist: runtime.obsidianFarm.cycleCauldronRadius(),
      ...runtime.obsidianFarm.getStatus()
    };
    await syncManagedFarmState(pool, command.account_id, status);
    return status;
  }
  if (type === 'obsidian_reset_coordinates') {
    await runtime.setObsidianEnabled(false);
    runtime.obsidianFarm.resetConfig();
    const status = runtime.obsidianFarm.getStatus();
    await syncManagedFarmState(pool, command.account_id, status);
    return status;
  }
  if (type === 'obsidian_toggle') {
    const current = runtime.obsidianFarm.getStatus();
    const enabled = typeof payload.enabled === 'boolean'
      ? payload.enabled
      : !(current.enabled || current.desiredEnabled || runtime.obsidianStartPromise || runtime.task === 'obsidian');
    const operation = runtime.setObsidianEnabled(enabled);
    if (!enabled) {
      // setObsidianEnabled(false) suspends synchronously before protecting the
      // lever. Persist that intent now so both control-state and analytics
      // endpoints stop reporting the farm while the interaction finishes.
      await Promise.all([
        syncManagedFarmState(pool, command.account_id, runtime.obsidianFarm.getStatus()),
        persistManagedRuntimeStatus(runtime.getStatus())
      ]);
      // The lever waits for the current cycle's safe boundary; acknowledge the
      // stop now and record the protection outcome when it arrives.
      operation
        .then(result => {
          persistManagedRuntimeStatus(runtime.getStatus()).catch(() => {});
          if (result?.leverProtected) return;
          recordSystemLog({
            level: 'warn',
            category: 'obsidian',
            message: 'Obsidian Farm stopped, but the protection lever could not be switched ON.',
            details: { accountId: command.account_id, error: runtime.lastError || null, source: 'admin_control' }
          }).catch(() => {});
        })
        .catch(error => console.error(`[Accounts] Farm stop failed for ${command.account_id}:`, error.message));
      return { ...runtime.obsidianFarm.getStatus(), leverProtection: 'pending' };
    }
    // Walking to the lever and opening the barrel can outlast both the site's
    // wait and the command lease, and managed commands run one at a time. Give
    // a quick start (or an immediate preflight error) a few seconds, then
    // acknowledge and let the start finish in background.
    let ackTimer = null;
    const outcome = await Promise.race([
      operation.then(status => ({ status }), error => ({ error })),
      new Promise(resolve => { ackTimer = setTimeout(resolve, 5_000, null); })
    ]);
    clearTimeout(ackTimer);
    if (outcome) {
      await persistManagedRuntimeStatus(runtime.getStatus()).catch(() => {});
      if (outcome.error) throw outcome.error;
      return outcome.status;
    }
    operation
      .then(() => persistManagedRuntimeStatus(runtime.getStatus()).catch(() => {}))
      .catch(error => {
        persistManagedRuntimeStatus(runtime.getStatus()).catch(() => {});
        if (error?.cancelled) return;
        console.error(`[Accounts] Farm start failed for ${command.account_id}:`, error.message);
        recordSystemLog({
          level: 'warn',
          category: 'obsidian',
          message: `Obsidian Farm could not start: ${error.message}`,
          details: { accountId: command.account_id, source: 'admin_control' }
        }).catch(() => {});
      });
    return { ...runtime.getStatus().obsidian, queued: true };
  }
  if (type === 'kill_aura_targets') {
    const targets = normalizeKillAuraTargets(payload.targets);
    const status = runtime.setKillAuraTargets(targets);
    if (!targets.length && status.enabled) runtime.setKillAuraEnabled(false);
    await persistKillAuraState(command.account_id, {
      desiredEnabled: targets.length ? runtime.killAura.getStatus().enabled : false,
      selectedMobs: targets
    });
    return runtime.killAura.getStatus();
  }
  if (type === 'kill_aura_range') {
    if (!isValidKillAuraRange(payload.value)) throw new Error('Kill Aura range must be between 0.5 and 3.0 blocks in 0.1 increments.');
    const status = runtime.setKillAuraAttackRange(payload.value);
    await persistKillAuraState(command.account_id, {
      desiredEnabled: status.enabled,
      selectedMobs: status.targets,
      attackRange: status.attackRange
    });
    return status;
  }
  if (type === 'kill_aura_criticals_toggle') {
    const current = runtime.killAura.getStatus();
    const enabled = typeof payload.enabled === 'boolean' ? payload.enabled : !current.criticalsEnabled;
    const status = runtime.setKillAuraCriticalsEnabled(enabled);
    await persistKillAuraState(command.account_id, {
      desiredEnabled: status.enabled,
      selectedMobs: status.targets,
      criticalsEnabled: status.criticalsEnabled
    });
    return status;
  }
  if (type === 'kill_aura_toggle') {
    if (Array.isArray(payload.targets)) {
      runtime.setKillAuraTargets(normalizeKillAuraTargets(payload.targets));
    }
    const current = runtime.killAura?.getStatus?.();
    const enabled = typeof payload.enabled === 'boolean' ? payload.enabled : !current?.enabled;
    const status = runtime.setKillAuraEnabled(enabled);
    await persistKillAuraState(command.account_id, {
      desiredEnabled: status.enabled,
      selectedMobs: status.targets
    });
    return status;
  }
  if (type === 'stone_miner_learn' || type === 'stone_miner_toggle') {
    const current = runtime.stoneMiner?.getStatus?.() || {};
    const key = type === 'stone_miner_learn' ? 'learning' : 'enabled';
    const enabled = typeof payload.enabled === 'boolean' ? payload.enabled : !current[key];
    if (enabled && runtime.killAura?.getStatus?.().enabled) {
      const auraStatus = runtime.setKillAuraEnabled(false);
      await persistKillAuraState(command.account_id, { desiredEnabled: false, selectedMobs: auraStatus.targets });
    }
    if (type === 'stone_miner_learn') {
      if (enabled && runtime.obsidianFarm?.getStatus?.().desiredEnabled) {
        throw new Error('Stop the Obsidian Farm before teaching the Stone Miner.');
      }
      const status = runtime.setStoneMinerLearning(enabled);
      await persistManagedRuntimeStatus(runtime.getStatus()).catch(() => {});
      return status;
    }
    const status = enabled ? runtime.startStoneMiner() : runtime.stopStoneMiner();
    await persistManagedRuntimeStatus(runtime.getStatus()).catch(() => {});
    return status;
  }
  if (type === 'trader_scan' || type === 'trader_toggle') {
    const enabled = type === 'trader_scan' || (typeof payload.enabled === 'boolean' ? payload.enabled : !runtime.trader?.getStatus?.().enabled);
    if (enabled && runtime.killAura?.getStatus?.().enabled) {
      const auraStatus = runtime.setKillAuraEnabled(false);
      await persistKillAuraState(command.account_id, { desiredEnabled: false, selectedMobs: auraStatus.targets });
    }
    const status = type === 'trader_scan' ? await runtime.scanTrader() : enabled ? runtime.startTrader() : runtime.stopTrader();
    await persistManagedRuntimeStatus(runtime.getStatus()).catch(() => {});
    return status;
  }
  if (type === 'trader_configure') {
    const status = runtime.configureTrader(payload);
    await persistManagedRuntimeStatus(runtime.getStatus()).catch(() => {});
    return status;
  }
  if (type === 'stone_miner_clear') {
    const status = runtime.clearStoneMinerBlocks();
    await persistManagedRuntimeStatus(runtime.getStatus()).catch(() => {});
    return status;
  }
  if (['follow','follow_stop'].includes(type)) {
    if (type !== 'follow_stop' && runtime.killAura?.getStatus?.().enabled) {
      const auraStatus = runtime.setKillAuraEnabled(false);
      await persistKillAuraState(command.account_id, {
        desiredEnabled: false,
        selectedMobs: auraStatus.targets
      });
    }
    if (type === 'follow_stop') return runtime.stopFollowing();
    const username = String(payload.username || '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 16);
    if (!username) throw new Error('Follow target is required.');
    return runtime.startFollowing(username, { distance: payload.distance });
  }
  throw new Error(`Command ${type} is not supported by managed runtimes yet.`);
}

async function processManagedAccountCommands() {
  if (!pool || !multiBotManager) return;
  if (commandLeaseRecoveryDue('managed')) {
    await pool.query(`UPDATE bot_commands SET status='pending',locked_by=NULL,lease_expires_at=NULL,started_at=NULL
      WHERE account_id<>$1::uuid AND status='processing' AND lease_expires_at<NOW()`, [DEFAULT_ACCOUNT_ID]);
  }
  const claimed = await pool.query(`WITH next AS (
      SELECT id FROM bot_commands WHERE account_id<>$1::uuid AND status='pending'
        AND (command_type <> 'site_whisper' OR COALESCE(payload->>'offlineUntilJoin','false') <> 'true')
        AND (command_type <> 'site_whisper' OR payload->>'deferredUntil' IS NULL OR (payload->>'deferredUntil')::timestamptz <= NOW())
        ORDER BY created_at LIMIT 10 FOR UPDATE SKIP LOCKED
    ) UPDATE bot_commands c SET status='processing',started_at=NOW(),locked_by=$2,lease_expires_at=NOW()+INTERVAL '45 seconds',attempt_count=c.attempt_count+1
    FROM next WHERE c.id=next.id RETURNING c.*`, [DEFAULT_ACCOUNT_ID, COMMAND_WORKER_ID]);
  for (const command of claimed.rows) {
    try {
      const result = await executeManagedAccountCommand(command);
      await pool.query(`UPDATE bot_commands SET status='done',result=$2,error=NULL,finished_at=NOW(),locked_by=NULL,lease_expires_at=NULL WHERE id=$1`, [command.id, result || {}]);
    } catch (error) {
      if (error instanceof DeferredBotCommandError) {
        await pool.query(`UPDATE bot_commands SET status='pending',payload=payload||$2::jsonb,result=jsonb_build_object('deferred',true,'reason',$3::text),error=NULL,started_at=NULL,locked_by=NULL,lease_expires_at=NULL WHERE id=$1`,
          [command.id, JSON.stringify(error.payloadPatch || {}), error.message]);
        continue;
      }
      await pool.query(`UPDATE bot_commands SET status='failed',error=$2,finished_at=NOW(),locked_by=NULL,lease_expires_at=NULL WHERE id=$1`, [command.id, error.message]);
    }
  }
}

async function processBotCommands() {
  if (botCommandWorkerRunning) return;
  botCommandWorkerRunning = true;
  try {
    await processBotCommandsOnce();
  } finally {
    botCommandWorkerRunning = false;
  }
}

async function processBotCommandsOnce() {
  if (!pool) return;

  let commands = [];
  try {
    const includeChat = Boolean(bot && typeof bot.chat === 'function');
    if (commandLeaseRecoveryDue('default')) {
      await pool.query(`UPDATE bot_commands SET status='pending',locked_by=NULL,lease_expires_at=NULL,started_at=NULL
        WHERE account_id=$1::uuid AND status='processing' AND lease_expires_at<NOW()`, [DEFAULT_ACCOUNT_ID]);
    }
    const result = await pool.query(`
      WITH next_commands AS (
        SELECT id
        FROM bot_commands
        WHERE status = 'pending'
          AND account_id = $2::uuid
          AND ($1::boolean OR command_type <> 'chat')
          AND ($1::boolean OR command_type <> 'site_whisper')
          AND (
            command_type <> 'site_whisper'
            OR COALESCE(payload->>'offlineUntilJoin', 'false') <> 'true'
          )
          AND (
            command_type <> 'site_whisper'
            OR payload->>'deferredUntil' IS NULL
            OR (payload->>'deferredUntil')::timestamptz <= NOW()
          )
        ORDER BY created_at ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      UPDATE bot_commands commands
      SET status = 'processing',
          started_at = NOW(),
          locked_by = $3,
          lease_expires_at = NOW()+INTERVAL '45 seconds',
          attempt_count = commands.attempt_count+1,
          error = NULL
      FROM next_commands
      WHERE commands.id = next_commands.id
      RETURNING commands.id, commands.source, commands.requested_by, commands.command_type, commands.payload,commands.account_id
    `, [includeChat,DEFAULT_ACCOUNT_ID,COMMAND_WORKER_ID]);
    commands = result.rows;
  } catch (err) {
    console.error('[Command Bus] Failed to load commands:', err.message);
    return;
  }

  for (const command of commands) {
    try {
      const result = await withTimeout(
        executeBotCommand(command),
        BOT_COMMAND_EXECUTION_TIMEOUT_MS,
        `Bot command ${command.command_type} timed out after ${BOT_COMMAND_EXECUTION_TIMEOUT_MS / 1000}s`
      );
      await pool.query(`
        UPDATE bot_commands
        SET status = 'done',
            result = $2,
            error = NULL,
            finished_at = NOW(),
            locked_by = NULL,
            lease_expires_at = NULL
        WHERE id = $1
      `, [command.id, result || {}]);
      // The command result is authoritative; a slow status snapshot must not
      // leave an already executed command displayed as processing.
      withTimeout(writeBotStatusSnapshot(), 5_000, 'Bot status snapshot timed out').catch(() => {});
      console.log(`[Command Bus] Completed ${command.command_type} #${command.id}`);
      await recordSystemLog({
        level: 'audit',
        category: 'command_bus',
        actor: command.requested_by,
        message: `Completed bot command ${command.command_type} #${command.id}.`,
        details: { commandId: String(command.id), source: command.source, result: command.command_type === 'child_export_state' ? { exported: true, version: result?.state?.version } : (result || {}) }
      });
    } catch (err) {
      if (err instanceof DeferredBotCommandError) {
        await pool.query(`
          UPDATE bot_commands
          SET status = 'pending',
              payload = payload || $2::jsonb,
              result = jsonb_build_object('deferred', true, 'reason', $3::text),
              error = NULL,
              started_at = NULL,
              locked_by = NULL,
              lease_expires_at = NULL
          WHERE id = $1
        `, [command.id, JSON.stringify(err.payloadPatch || {}), err.message]);
        console.log(`[Command Bus] Deferred ${command.command_type} #${command.id}: ${err.message}`);
        await recordSystemLog({
          level: 'info',
          category: 'command_bus',
          actor: command.requested_by,
          message: `Deferred bot command ${command.command_type} #${command.id}.`,
          details: { commandId: String(command.id), reason: err.message, payloadPatch: err.payloadPatch || {} }
        });
        continue;
      }
      await pool.query(`
        UPDATE bot_commands
        SET status = 'failed',
            error = $2,
            finished_at = NOW(),
            locked_by = NULL,
            lease_expires_at = NULL
        WHERE id = $1
      `, [command.id, err.message]);
      console.error(`[Command Bus] Failed ${command.command_type} #${command.id}:`, err.message);
      await recordSystemLog({
        level: 'error',
        category: 'command_bus',
        actor: command.requested_by,
        message: `Failed bot command ${command.command_type} #${command.id}.`,
        details: { commandId: String(command.id), error: err.message }
      });
      await reportNotification('command_failed', {
        key: `${command.command_type}:${command.id}`,
        transient: true,
        title: 'Bot command failed',
        message: `${command.command_type} #${command.id}: ${err.message}`,
        metadata: { commandId: String(command.id), commandType: command.command_type, source: command.source }
      });
    }
  }
}

function cleanMinecraftChatMessage(message) {
  return String(message || '')
    .replace(/(?:\u00a7|\u00c2\u00a7)[0-9a-fk-or]/gi, '')
    .replace(/[\u0000-\u0008\u000B-\u000C\u000E-\u001F\u007F]/g, '')
    .trim();
}

function isMinecraftSystemUsername(username) {
  return /^(?:server|console)$/i.test(String(username || '').trim());
}

function isPrivateMinecraftChatLine(text) {
  return isPrivateMinecraftChatText(cleanMinecraftChatMessage(text), {
    recipientUsernames: observerBot?.username ? [observerBot.username] : []
  });
}

function cancelPendingGameChat(username, message) {
  const key = `CHAT:${String(username || '').toLowerCase()}:${cleanMinecraftChatMessage(message)}`;
  const timers = pendingChatTimers.get(key);
  if (!timers) return false;
  for (const timer of timers) clearTimeout(timer);
  pendingChatTimers.delete(key);
  settlePendingGameChatDelivery(key, false);
  return true;
}

function waitForPendingGameChatDelivery(key) {
  if (!pendingChatTimers.has(key)) return Promise.resolve(true);
  return new Promise(resolve => {
    const state = pendingChatDeliveryWaiters.get(key) || { delivered: false, resolvers: new Set() };
    state.resolvers.add(resolve);
    pendingChatDeliveryWaiters.set(key, state);
  });
}

function settlePendingGameChatDelivery(key, delivered) {
  const state = pendingChatDeliveryWaiters.get(key);
  if (!state) return;
  state.delivered ||= Boolean(delivered);
  if (pendingChatTimers.has(key)) return;
  pendingChatDeliveryWaiters.delete(key);
  for (const resolve of state.resolvers) resolve(state.delivered);
}

function scheduleGameChatForward(username, message, source = 'chat', { waitForDelivery = false, senderUuid = null } = {}) {
  const cleanMessage = cleanMinecraftChatMessage(message);
  if (!cleanMessage || cleanMessage.startsWith('/msg ')) return false;

  const safeUsername = String(username || '').trim();
  if (!safeUsername) return false;
  if (isPrivateMinecraftChatLine(`${safeUsername} > ${cleanMessage}`)) {
    debugLog(`[Chat] Suppressed private-message-shaped public envelope from ${safeUsername}.`);
    return false;
  }

  const nowTs = Date.now();
  // What the observer or WheatMagnate sent itself is already mirrored where it was sent from
  const isSelfMessage = [observerBot?.username, bot?.username]
    .some(name => name && safeUsername.toLowerCase() === name.toLowerCase());
  const pendingKey = `CHAT:${safeUsername.toLowerCase()}:${cleanMessage}`;
  for (const [key, state] of recentlyForwardedGameChat.entries()) {
    if (nowTs - state.timestamp > 2_000) recentlyForwardedGameChat.delete(key);
  }
  const duplicate = recentlyForwardedGameChat.get(pendingKey);
  if (duplicate && duplicate.source !== source && nowTs - duplicate.timestamp < 1_500) {
    return waitForDelivery ? waitForPendingGameChatDelivery(pendingKey) : false;
  }
  if (isSelfMessage && consumeOutboundSelfEcho(cleanMessage)) {
    recentlyForwardedGameChat.set(pendingKey, { source, timestamp: nowTs });
    return false;
  }

  const isIgnoredPlayer = !isSelfMessage && isIgnoredChatPlayer(safeUsername, senderUuid || getOnlinePlayerUuid(safeUsername));

  const whisperKey = `WHISPER:${safeUsername}:${cleanMessage}`;
  const whisperLowerKey = `WHISPER:${safeUsername.toLowerCase()}:${cleanMessage}`;
  if (recentWhispers.has(whisperKey) || recentWhispers.has(whisperLowerKey)) {
    debugLog(`[Chat] Suppressed whisper from ${safeUsername}: "${cleanMessage}"`);
    return false;
  }

  const outboundKey = `OUTBOUND:${safeUsername.toLowerCase()}:${cleanMessage}`;
  for (const [ok, ts] of outboundWhispers.entries()) {
    if (nowTs - ts > OUTBOUND_WHISPER_TTL_MS) outboundWhispers.delete(ok);
  }
  if (outboundWhispers.has(outboundKey)) {
    debugLog(`[Chat] Suppressed outbound echo to ${safeUsername}: "${cleanMessage}"`);
    return false;
  }

  recentlyForwardedGameChat.set(pendingKey, { source, timestamp: nowTs });
  const timer = setTimeout(async () => {
    let delivered = false;
    try {
      if (recentWhispers.has(whisperKey) || recentWhispers.has(whisperLowerKey)) {
        debugLog(`[Chat] Suppressed whisper (late mark) from ${safeUsername}: "${cleanMessage}"`);
        return;
      }
      if (outboundWhispers.has(outboundKey)) {
        debugLog(`[Chat] Suppressed outbound echo (late) to ${safeUsername}: "${cleanMessage}"`);
        return;
      }
      recentlyForwardedGameChat.set(pendingKey, { source, timestamp: Date.now() });
      if (isIgnoredPlayer || (!isSelfMessage && isIgnoredChatPlayer(safeUsername, senderUuid || getOnlinePlayerUuid(safeUsername)))) {
        await recordGameChatMessage(safeUsername, cleanMessage, { visible: false });
        delivered = true;
        return;
      }
      const sent = await sendGameChatMessageToDiscord(safeUsername, cleanMessage, { source });
      delivered = sent;
      if (!sent && DISCORD_CHAT_CHANNEL_ID && discordClient?.isReady?.()) {
        console.warn(`[Chat] Forwarded ${safeUsername} to site DB but failed to mirror to Discord.`);
      }
    } catch (e) {
      console.error(`[Chat] Failed to forward ${safeUsername}:`, e.message);
    } finally {
      const timers = pendingChatTimers.get(pendingKey);
      timers?.delete(timer);
      if (timers?.size === 0) pendingChatTimers.delete(pendingKey);
      settlePendingGameChatDelivery(pendingKey, delivered);
    }
  }, PENDING_CHAT_DELAY_MS);

  const timers = pendingChatTimers.get(pendingKey) || new Set();
  timers.add(timer);
  pendingChatTimers.set(pendingKey, timers);
  return waitForDelivery ? waitForPendingGameChatDelivery(pendingKey) : true;
}

function parseRawPublicChatLine(text) {
  if (isPrivateMinecraftChatLine(text)) return null;
  const clean = cleanMinecraftChatMessage(text);

  const angleMatch = clean.match(/^<([A-Za-z0-9_]{1,32})>\s+([\s\S]+)$/);
  if (angleMatch) {
    return {
      username: angleMatch[1],
      message: angleMatch[2].trim()
    };
  }

  const prefixedAngleMatch = clean.match(/(?:^|[\s.])<([A-Za-z0-9_]{1,32})>\s*([>›»][\s\S]*)$/);
  if (prefixedAngleMatch) {
    return {
      username: prefixedAngleMatch[1],
      message: prefixedAngleMatch[2].trim()
    };
  }

  const plainLeadingGreaterMatch = clean.match(/^([A-Za-z0-9_]{1,32})\s+([>›»][\s\S]*)$/);
  if (plainLeadingGreaterMatch) {
    return {
      username: plainLeadingGreaterMatch[1],
      message: plainLeadingGreaterMatch[2].trim()
    };
  }

  const prefixedPlainLeadingGreaterMatch = clean.match(/(?:^|[\s.])([A-Za-z0-9_]{1,32})\s+([>›»][\s\S]*)$/);
  if (prefixedPlainLeadingGreaterMatch) {
    return {
      username: prefixedPlainLeadingGreaterMatch[1],
      message: prefixedPlainLeadingGreaterMatch[2].trim()
    };
  }

  const match = clean.match(/^(?:\[([A-Za-z0-9_]{1,32})\]|([A-Za-z0-9_]{1,32}))\s*(?:>|:)\s+([\s\S]+)$/);
  if (!match) return null;
  return {
    username: match[1] || match[2],
    message: match[3].trim()
  };
}

function forwardRawPublicChatText(text, source = 'raw', position = '') {
  const rawChat = parseRawPublicChatLine(text);
  if (!rawChat) return false;
  if (String(position || '') === 'game_info') return false;
  if (isMinecraftSystemUsername(rawChat.username)) {
    return scheduleGameChatForward('SERVER', rawChat.message, source);
  }
  const rawUsernameKey = String(rawChat.username || '').toLowerCase();
  const isKnownOnlinePlayer = getOnlinePlayerUsernames().some(username =>
    String(username || '').toLowerCase() === rawUsernameKey
  );
  const isSignedPlayerChat = String(position || '') === 'chat';
  if (!isKnownOnlinePlayer && !isSignedPlayerChat) {
    return false;
  }
  return scheduleGameChatForward(rawChat.username, rawChat.message, source);
}

async function requestGeminiModel(model, question, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  let response;
  try {
    response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': GEMINI_API_KEY
        },
        signal: controller.signal,
        body: JSON.stringify({
          system_instruction: {
            parts: [{
              text: options.systemInstruction ||
                'Answer in English. Be concise and direct. Use plain text only, no Markdown. Give at most 2 short sentences.'
            }]
          },
          contents: [{
            role: 'user',
            parts: [{ text: question }]
          }],
          generationConfig: {
            temperature: options.temperature ?? 0.4,
            maxOutputTokens: options.maxOutputTokens ?? 120
          }
        })
      }
    );
  } finally {
    clearTimeout(timeout);
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(data?.error?.message || `Gemini request failed with HTTP ${response.status}`);
    err.status = response.status;
    err.geminiCode = data?.error?.status || null;
    err.model = model;
    throw err;
  }

  const answer = data?.candidates?.[0]?.content?.parts
    ?.map(part => part.text || '')
    .join('\n')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(line => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!answer) {
    throw new Error('Gemini returned no answer');
  }
  return truncateTextForChat(answer, options.maxResponseLength ?? WM_MAX_RESPONSE_LENGTH);
}

function getGeminiRetryDelayMs(err) {
  const message = String(err?.message || '');
  const match = message.match(/retry in\s+([\d.]+)\s*(ms|s|sec|seconds?)/i);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  return match[2].toLowerCase() === 'ms' ? value : value * 1000;
}

function markGeminiModelBackoff(model, err) {
  let delayMs = null;
  if (err?.status === 429) {
    delayMs = getGeminiRetryDelayMs(err) ?? 60_000;
  } else if (err?.status === 404 || err?.status === 400 || err?.status === 403) {
    delayMs = 30 * 60_000;
  }
  if (!delayMs) return;
  const until = Date.now() + Math.min(delayMs + 1_000, 30 * 60_000);
  geminiModelBackoffUntil.set(model, until);
  console.log(`[Gemini] Backing off ${model} for ${Math.ceil((until - Date.now()) / 1000)}s.`);
}

async function askGemini(question, options = {}) {
  if (!GEMINI_API_KEY) {
    throw new Error('Gemini API key is not configured');
  }

  const configuredModels = options.models?.length
    ? [...new Set(options.models.filter(Boolean))]
    : GEMINI_MODELS;
  const now = Date.now();
  const models = configuredModels.filter(model => (geminiModelBackoffUntil.get(model) || 0) <= now);
  if (models.length === 0) {
    throw new Error('All Gemini models are temporarily rate-limited or unavailable');
  }
  let lastError = null;

  for (const model of models) {
    const attempts = options.attemptsPerModel ?? 2;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const answer = await requestGeminiModel(model, question, options);
        if (model !== models[0]) {
          console.log(`[Gemini] Used alternate model ${model}.`);
        }
        return answer;
      } catch (err) {
        lastError = err;
        const quotaOrAccess =
          err?.status === 400 ||
          err?.status === 403 ||
          err?.status === 404 ||
          err?.status === 429 ||
          /quota|rate|limit|not found|not supported|permission/i.test(String(err?.message || ''));
        const retryable =
          err?.status === 500 ||
          err?.status === 503 ||
          err?.name === 'AbortError' ||
          /network|fetch failed|ECONNRESET|ETIMEDOUT/i.test(String(err?.message || ''));
        console.log(
          `[Gemini] ${model} attempt ${attempt}/${attempts} failed: ` +
          `${err?.status || err?.name || 'error'} ${err.message}`
        );
        if (quotaOrAccess) {
          markGeminiModelBackoff(model, err);
          break;
        }
        if (!retryable || attempt === attempts) break;
        await new Promise(resolve => setTimeout(resolve, attempt * 1_500));
      }
    }
  }

  throw lastError || new Error('All Gemini models failed');
}

function classifyGeminiError(err) {
  const message = String(err?.message || '');
  const status = Number(err?.status) || 0;
  if (err?.name === 'AbortError') return 'TIMEOUT';
  if (status === 400) return 'BAD_REQUEST';
  if (status === 401 || status === 403) return 'AUTH';
  if (status === 404) return 'MODEL';
  if (status === 429) return 'QUOTA';
  if (status >= 500) return 'GEMINI_DOWN';
  if (/fetch is not defined/i.test(message)) return 'NODE_VERSION';
  if (/ENOTFOUND|ECONNRESET|ETIMEDOUT|network|fetch failed/i.test(message)) return 'NETWORK';
  return 'UNKNOWN';
}

async function handleWmCommand(username, question) {
  const usernameKey = username.toLowerCase();
  if (!isWhitelistedPlayer(username)) {
    await sendPrivateMinecraftMessage(username, 'NONONO MrFish!!! This command available only to whitelisted players.');
    return;
  }

  if (!GEMINI_API_KEY) {
    await sendPrivateMinecraftMessage(username, 'Gemini API is not configured.');
    return;
  }
  if (!runtimeSettings.geminiEnabled) {
    await sendPrivateMinecraftMessage(username, 'Gemini is disabled in the admin panel.');
    return;
  }

  const cleanQuestion = String(question || '').trim();
  if (!cleanQuestion) {
    await sendPrivateMinecraftMessage(username, 'Usage: !wm <question>');
    return;
  }
  if (cleanQuestion.length > WM_MAX_QUESTION_LENGTH) {
    await sendPrivateMinecraftMessage(username, `Keep the question under ${WM_MAX_QUESTION_LENGTH} characters.`);
    return;
  }
  if (wmRequestsInFlight.has(usernameKey)) {
    await sendPrivateMinecraftMessage(username, 'Your previous question is still being processed.');
    return;
  }

  const lastRequestAt = wmCommandCooldowns.get(usernameKey) || 0;
  const cooldownRemaining = runtimeSettings.messageCooldownMs - (Date.now() - lastRequestAt);
  if (cooldownRemaining > 0) {
    await sendPrivateMinecraftMessage(
      username,
      `Please wait ${Math.ceil(cooldownRemaining / 1000)} seconds before asking again.`
    );
    return;
  }

  wmCommandCooldowns.set(usernameKey, Date.now());
  wmRequestsInFlight.add(usernameKey);
  try {
    const answer = await askGemini(cleanQuestion, {
      maxOutputTokens: WM_MAX_OUTPUT_TOKENS,
      maxResponseLength: WM_MAX_RESPONSE_LENGTH
    });
    const chunks = splitMinecraftMessage(answer.replace(/[\r\n]+/g, ' '), WM_CHAT_CHUNK_LENGTH);
    for (let index = 0; index < chunks.length; index++) {
      if (!observerBot?.entity) return;
      const prefix = chunks.length > 1 ? `[${index + 1}/${chunks.length}] ` : '';
      const message = `> ${prefix}${chunks[index]}`;
      sendServerChat(message);
      await sendGameChatMessageToDiscord(observerBot.username, message, {
        allowMentions: false,
        source: 'wm-command-response'
      });
      await new Promise(resolve => setTimeout(resolve, 400));
    }
  } catch (err) {
    const errorCode = classifyGeminiError(err);
    const diagnostic = [
      `Player: ${username}`,
      `Model: ${err?.model || GEMINI_MODEL}`,
      `Code: ${errorCode}`,
      `HTTP: ${err?.status || 'none'}`,
      `Gemini status: ${err?.geminiCode || 'none'}`,
      `Reason: ${String(err?.message || err).slice(0, 1000)}`
    ].join('\n');
    console.error(`[Gemini] Request failed\n${diagnostic}`);
    sendOwnerDM('Gemini command failed', diagnostic, 16711680).catch(() => {});
    await sendPrivateMinecraftMessage(
      username,
      `Request failed (${errorCode}). Please try again later.`
    );
  } finally {
    wmRequestsInFlight.delete(usernameKey);
  }
}

function extractMinecraftUsernameFromDiscordMessage(message) {
  if (!message) return null;

  for (const embed of message.embeds?.values?.() || message.embeds || []) {
    const authorName = embed.author?.name?.trim();
    const authorUrl = embed.author?.url || '';
    const urlMatch = authorUrl.match(/namemc\.com\/profile\/([A-Za-z0-9_]{1,16})/i);

    if (urlMatch) return urlMatch[1];
    if (/^[A-Za-z0-9_]{1,16}$/.test(authorName)) return authorName;
  }

  return null;
}

async function getReplyMinecraftUsername(message) {
  const reference = message.reference;
  if (!reference?.messageId) return null;

  try {
    const channel = reference.channelId && reference.channelId !== message.channel.id
      ? await discordClient.channels.fetch(reference.channelId)
      : message.channel;

    if (!channel?.isTextBased?.()) return null;

    const repliedMessage = await channel.messages.fetch(reference.messageId);
    return extractMinecraftUsernameFromDiscordMessage(repliedMessage);
  } catch (e) {
    debugLog('[Chat] Failed to fetch replied message:', e.message);
    return null;
  }
}

function consumeOutboundSelfEcho(message) {
  const normalized = normalizeOutboundChat(message);
  const cutoff = Date.now() - 10_000;

  for (const [key, timestamps] of recentOutboundChat.entries()) {
    const fresh = timestamps.filter(timestamp => timestamp >= cutoff);
    if (fresh.length > 0) recentOutboundChat.set(key, fresh);
    else recentOutboundChat.delete(key);
  }

  let matchedKey = normalized;
  let timestamps = recentOutboundChat.get(matchedKey);

  // GreenChat uses a leading `>` to color an outbound line, but the parsed
  // player-chat component may expose the echoed message without that marker.
  // Match the stripped echo to the original line so an explicitly mirrored
  // !wm response is not archived and sent to Discord a second time.
  if ((!timestamps || timestamps.length === 0) && normalized && !normalized.startsWith('>')) {
    const greenChatKey = `> ${normalized}`;
    const greenChatTimestamps = recentOutboundChat.get(greenChatKey);
    if (greenChatTimestamps?.length) {
      matchedKey = greenChatKey;
      timestamps = greenChatTimestamps;
    }
  }

  // Some servers corrupt unsupported characters (notably emoji) in the echoed
  // chat event. Fall back to the stable ASCII portion so that echo is still
  // consumed instead of being mirrored back to Discord as a second message.
  if (!timestamps || timestamps.length === 0) {
    const comparable = normalizeOutboundEchoComparable(normalized);
    if (comparable) {
      for (const [key, pendingTimestamps] of recentOutboundChat.entries()) {
        if (pendingTimestamps.length > 0 && normalizeOutboundEchoComparable(key) === comparable) {
          matchedKey = key;
          timestamps = pendingTimestamps;
          break;
        }
      }
    }
  }

  if (!timestamps || timestamps.length === 0) return false;
  timestamps.shift();
  if (timestamps.length === 0) recentOutboundChat.delete(matchedKey);
  return true;
}


// Helper function to send messages to Discord
async function sendDiscordNotification(message, color = 3447003) {
  return sendOwnerDM('WheatMagnate notification', message, color);
}

async function sendDiscordOwnerNotification(message, color = 3447003) {
  if (!DISCORD_OWNER_ID || !discordClient?.isReady?.()) {
    console.log('[Discord] Bot not ready or no owner configured. Daily report skipped.');
    return false;
  }
  try {
    const owner = await discordClient.users.fetch(DISCORD_OWNER_ID);
    if (!owner) return false;
    await owner.send({
      embeds: [{
        description: message,
        color,
        timestamp: new Date()
      }]
    });
    return true;
  } catch (err) {
    console.error('[Discord Bot] Failed to DM daily report:', err.message);
    return false;
  }
}

async function sendScheduledPlayerMilestones(slot) {
  const claimed = await pool.query(`UPDATE obsidian_farm_analytics_settings
    SET last_player_milestone_push_date=$1::date,updated_at=NOW()
    WHERE id=1 AND last_player_milestone_push_date IS DISTINCT FROM $1::date
    RETURNING id`, [slot.dateKey]);
  if (!claimed.rowCount) return;

  try {
    const result = await pool.query(`
      SELECT w.username, activity.registration_at
      FROM whitelist w
      JOIN LATERAL (
        SELECT candidate.registration_at
        FROM player_activity candidate
        WHERE candidate.registration_at IS NOT NULL
          AND ${whitelistMatchSql('w', 'candidate.username', 'candidate.player_uuid')}
        ORDER BY candidate.registration_at ASC, candidate.id
        LIMIT 1
      ) activity ON TRUE
    `);
    const milestoneDate = new Date(`${slot.dateKey}T00:00:00.000Z`);
    const milestones = buildPlayerMilestones(result.rows, { daysAhead: 0, limit: 100, now: milestoneDate });
    const notification = buildPlayerMilestonePush(milestones, slot.dateKey);
    if (!notification) return;

    const delivery = await webPushService.deliverPlayerMilestones(notification).catch(error => ({
      sent: 0,
      failed: 1,
      error: error.message
    }));
    if (!delivery.sent && (delivery.failed || delivery.error)) {
      await pool.query(`UPDATE obsidian_farm_analytics_settings
        SET last_player_milestone_push_date=NULL
        WHERE id=1 AND last_player_milestone_push_date=$1::date`, [slot.dateKey]);
      console.error('[Player Milestones] Push delivery failed:', delivery.error || `${delivery.failed || 0} subscription(s) failed`);
    }
  } catch (error) {
    await pool.query(`UPDATE obsidian_farm_analytics_settings
      SET last_player_milestone_push_date=NULL
      WHERE id=1 AND last_player_milestone_push_date=$1::date`, [slot.dateKey]).catch(() => {});
    throw error;
  }
}

async function sendScheduledObsidianReport() {
  if (!pool) return;
  const settingsResult = await pool.query(`SELECT timezone,daily_report_enabled,daily_report_hour,last_daily_report_date,last_daily_push_date FROM obsidian_farm_analytics_settings WHERE id=1`);
  const settings = settingsResult.rows[0] || {
    timezone: process.env.OBSIDIAN_ANALYTICS_TIMEZONE || 'Europe/Vilnius',
    daily_report_enabled: process.env.OBSIDIAN_DAILY_REPORT_ENABLED !== 'false',
    daily_report_hour: process.env.OBSIDIAN_DAILY_REPORT_HOUR == null ? 9 : Number(process.env.OBSIDIAN_DAILY_REPORT_HOUR),
    last_daily_report_date: null
  };
  const slot = getDailyReportSlot(settings);
  if (!slot.due) return;
  await sendScheduledPlayerMilestones(slot).catch(error => console.error('[Player Milestones]', error.message));
  const channels = getDailyReportChannels(settings);
  const result = await pool.query(DAILY_OBSIDIAN_REPORT_QUERY);
  const row = result.rows[0];
  const report = buildDailyObsidianReport(row, slot);
  const sameDate = value => value && new Date(value).toISOString().slice(0,10) === slot.dateKey;
  if (channels.discord && !sameDate(settings.last_daily_report_date) && DISCORD_OWNER_ID && discordClient?.isReady?.() && await claimDailyReportDate(pool,slot.dateKey)) {
    const delivered = await sendDiscordOwnerNotification(report.discordMessage,3447003).catch(error => { console.error('[Obsidian Report] Discord delivery failed:',error.message); return false; });
    if (!delivered) await pool.query('UPDATE obsidian_farm_analytics_settings SET last_daily_report_date=NULL WHERE id=1 AND last_daily_report_date=$1::date',[slot.dateKey]);
  }
  if (channels.push && !sameDate(settings.last_daily_push_date)) {
    const claimed = await pool.query(`UPDATE obsidian_farm_analytics_settings SET last_daily_push_date=$1::date,updated_at=NOW()
      WHERE id=1 AND last_daily_push_date IS DISTINCT FROM $1::date RETURNING id`,[slot.dateKey]);
    if (claimed.rowCount) {
      const delivery = await webPushService.deliver(report.notification).catch(error => ({sent:0,failed:1,error:error.message}));
      if (!delivery.sent) {
        await pool.query('UPDATE obsidian_farm_analytics_settings SET last_daily_push_date=NULL WHERE id=1 AND last_daily_push_date=$1::date',[slot.dateKey]);
        if (delivery.failed || delivery.error) console.error('[Obsidian Report] Push delivery failed:',delivery.error || `${delivery.failed} subscription(s) failed`);
      }
    }
  }
}

function startObsidianDailyReportScheduler() {
  if (obsidianDailyReportInterval) clearInterval(obsidianDailyReportInterval);
  sendScheduledObsidianReport().catch(err => console.error('[Obsidian Report]', err.message));
  obsidianDailyReportInterval = setInterval(() => sendScheduledObsidianReport().catch(err => console.error('[Obsidian Report]', err.message)), 60_000);
  obsidianDailyReportInterval.unref?.();
}

async function sendDiscordSafetyAlertDM({ playerName, distance, serverAction = 'Bot is leaving the server.' }) {
  if (!DISCORD_OWNER_ID || !discordClient || !discordClient.isReady()) {
    console.log('[Discord] Bot not ready or no owner configured. Skipped safety DM.');
    return false;
  }
  try {
    const owner = await discordClient.users.fetch(DISCORD_OWNER_ID);
    if (owner) {
      await owner.send({
        embeds: [{
          title: '🚨 Security Alert',
          description: [
            `A non-whitelisted player was detected near the bot.`,
            '',
            `**Player:** ${playerName}`,
            `**Distance:** ${distance} blocks`,
            `**Action:** ${serverAction}`
          ].join('\n'),
          color: 16711680,
          footer: { text: 'WheatMagnate Security System' },
          timestamp: new Date()
        }],
        components: [...buildSecurityAlertComponents(playerName), createDeleteDMRow()]
      });
      return true;
    }
  } catch (e) {
    console.error('[Discord Bot] Failed to send safety DM:', e.message);
  }
  return false;
}

function clampSelectPage(page, items) {
  const totalPages = Math.max(1, Math.ceil((items?.length || 0) / 25));
  const numericPage = Number.isFinite(page) ? page : 0;
  return Math.min(Math.max(0, numericPage), totalPages - 1);
}

function buildPagedSelectRow(items, customIdBase, placeholder, page = 0, disabledLabel = 'Nothing available') {
  const safePage = clampSelectPage(page, items);
  const pageItems = items.slice(safePage * 25, safePage * 25 + 25);

  const menu = new StringSelectMenuBuilder()
    .setCustomId(`${customIdBase}_${safePage}`)
    .setPlaceholder(placeholder);

  if (pageItems.length === 0) {
    menu
      .setDisabled(true)
      .addOptions(
        new StringSelectMenuOptionBuilder()
          .setLabel(disabledLabel)
          .setValue(`${customIdBase}_empty`)
      );
  } else {
    menu.addOptions(
      pageItems.map(username =>
        new StringSelectMenuOptionBuilder().setLabel(username).setValue(b64encode(username))
      )
    );
  }

  return new ActionRowBuilder().addComponents(menu);
}

function buildWhitelistPagerRow(target, currentPage, totalPages, addPage, deletePage) {
  if (totalPages <= 1) return null;

  const prevAddPage = target === 'add' ? currentPage - 1 : addPage;
  const nextAddPage = target === 'add' ? currentPage + 1 : addPage;
  const prevDeletePage = target === 'delete' ? currentPage - 1 : deletePage;
  const nextDeletePage = target === 'delete' ? currentPage + 1 : deletePage;

  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`whitelist_page_${prevAddPage}_${prevDeletePage}`)
      .setLabel('Previous')
      .setEmoji(UI_BUTTON_EMOJIS.arrowLeftCurved)
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(currentPage <= 0),
    new ButtonBuilder()
      .setCustomId(`whitelist_page_info_${target}_${currentPage}`)
      .setLabel(`${target === 'add' ? 'Add list' : 'Whitelist'} ${currentPage + 1}/${totalPages}`)
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(true),
    new ButtonBuilder()
      .setCustomId(`whitelist_page_${nextAddPage}_${nextDeletePage}`)
      .setLabel('Next')
      .setEmoji(UI_BUTTON_EMOJIS.arrowRightCurved)
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(currentPage >= totalPages - 1)
  );
}

function formatPageList(items, page, emptyText) {
  const safePage = clampSelectPage(page, items);
  const pageItems = items.slice(safePage * 25, safePage * 25 + 25);
  if (pageItems.length === 0) return emptyText;
  return pageItems.map(username => `• ${username}`).join('\n');
}

async function getWhitelistEntriesForUI() {
  if (pool) {
    try {
      const entries = await loadWhitelistFromDB();
      if (entries.length) setWhitelistMemory(entries);
      return entries.map(entry => entry.username).sort((a, b) => a.localeCompare(b));
    } catch (dbErr) {
      console.error('[DB] Failed to fetch whitelist for UI, falling back to file:', dbErr.message);
    }
  }
  return loadWhitelist();
}

function getWhitelistAddCandidates() {
  return getSortedOnlinePlayerNamesExceptBot().filter(username => !isWhitelistedPlayer(username));
}

function buildWhitelistManagementView(entries, addCandidates, notice = '', color = 3447003, addPage = 0, deletePage = 0) {
  const safeAddPage = clampSelectPage(addPage, addCandidates);
  const safeDeletePage = clampSelectPage(deletePage, entries);
  const addTotalPages = Math.max(1, Math.ceil(addCandidates.length / 25));
  const deleteTotalPages = Math.max(1, Math.ceil(entries.length / 25));

  const components = [
    buildPagedSelectRow(addCandidates, 'add_whitelist_select', 'Add to Whitelist (online)', safeAddPage, 'No online players available'),
    buildPagedSelectRow(entries, 'delete_whitelist_select', 'Delete from Whitelist', safeDeletePage, 'Whitelist is empty')
  ];

  const addPagerRow = buildWhitelistPagerRow('add', safeAddPage, addTotalPages, safeAddPage, safeDeletePage);
  const deletePagerRow = buildWhitelistPagerRow('delete', safeDeletePage, deleteTotalPages, safeAddPage, safeDeletePage);
  if (addPagerRow) components.push(addPagerRow);
  if (deletePagerRow) components.push(deletePagerRow);
  components.push(...createAdminBackComponents());

  const description = [
    notice || null,
    `Total whitelist: **${entries.length}**`,
    `Add candidates online: **${addCandidates.length}**`,
    '',
    `**Online players page ${safeAddPage + 1}/${addTotalPages}:**`,
    formatPageList(addCandidates, safeAddPage, '_No online players available._'),
    '',
    `**Whitelist page ${safeDeletePage + 1}/${deleteTotalPages}:**`,
    formatPageList(entries, safeDeletePage, '_Whitelist is empty._'),
    (addTotalPages > 1 || deleteTotalPages > 1) ? '\n_Use the buttons below to browse all pages._' : null
  ].filter(part => part !== null).join('\n');

  return {
    embeds: [{
      title: 'Whitelist Management',
      description,
      color,
      timestamp: new Date()
    }],
    components
  };
}

// Safely edit an interaction's reply, falling back if the original is unknown/deleted
async function safeEditInteraction(interaction, payload) {
  try {
    await interaction.editReply(payload);
  } catch (e) {
    const msg = (e && e.message) ? e.message : '';
    const isUnknownMessage = e?.code === 10008 || e?.status === 404 || msg.includes('Unknown Message');
    if (!isUnknownMessage) throw e;
    try {
      if (interaction.deferred || interaction.replied) {
        await interaction.followUp({ ...payload, flags: MessageFlags.Ephemeral });
      } else {
        await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
      }
    } catch (_) {
      // Final fallback: swallow error to avoid crashing
    }
  }
}

// A whisper goes to the dialog channels opened for this player, or to a claim
// card in the main channel when nobody has one
// recipient: the bot the player wrote to, WheatMagnate when not given
async function sendWhisperToDiscord(username, message, { recipient = null } = {}) {
  if (!DISCORD_CHANNEL_ID || !discordClient || !discordClient.isReady()) {
    console.log('[Discord] Bot not ready for whisper.');
    return;
  }

  const body = message;
  const receiver = recipient || bot?.username || null;

  // Fan out to all private channels tied to this MC username
  const targets = [];
  for (const [key, channelId] of whisperChannels.entries()) {
    const [ownerId, targetUser] = key.split(':');
    if (targetUser === username.toLowerCase()) {
      targets.push({ ownerId, channelId });
    }
  }

  if (targets.length === 0) {
    console.log(`[Whisper] No private channel for ${username}, skipping.`);
    await sendWhisperClaimPrompt(username, body, receiver);
    return;
  }

  for (const target of targets) {
    try {
      const statusChannel = await discordClient.channels.fetch(DISCORD_CHANNEL_ID);
      const guild = statusChannel.guild;
      const channel = await guild.channels.fetch(target.channelId);
      if (!channel || !channel.isTextBased()) {
        whisperChannels.delete(`${target.ownerId}:${username.toLowerCase()}`);
        continue;
      }

      await postIncomingDialogMessage(channel, { username, recipient: receiver, text: body });
    } catch (e) {
      console.error('[Whisper] Failed to deliver whisper:', e.message);
    }
  }
}

// Function to get server status description
const canonicalPlayerNames = new Map([
  ['bdiev', 'bdiev_']
]);

async function refreshServerStatusHiddenPlayers({ force = false } = {}) {
  if (!pool) return serverStatusHiddenIndex;
  if (!force && Date.now() - serverStatusHiddenRefreshedAt < SERVER_STATUS_HIDDEN_REFRESH_MS) {
    return serverStatusHiddenIndex;
  }
  if (serverStatusHiddenRefresh) return serverStatusHiddenRefresh;

  serverStatusHiddenRefreshedAt = Date.now();
  serverStatusHiddenRefresh = pool.query(`
    SELECT
      tagged_player.username,
      tagged_player.player_uuid::text AS player_uuid,
      tagged_player.admin_tags,
      COALESCE((
        SELECT ARRAY_AGG(history.username ORDER BY history.last_seen DESC)
        FROM player_name_history history
        WHERE history.player_uuid = tagged_player.player_uuid
      ), '{}'::text[]) AS aliases
    FROM player_activity tagged_player
    WHERE EXISTS (
      SELECT 1
      FROM UNNEST(COALESCE(tagged_player.admin_tags, '{}'::text[])) AS admin_tag(value)
      WHERE LOWER(TRIM(admin_tag.value)) = ANY($1::text[])
    )
  `, [SERVER_STATUS_HIDDEN_TAG_KEYS]).then(result => {
    serverStatusHiddenIndex = createServerStatusHiddenIndex(result.rows);
    return serverStatusHiddenIndex;
  }).catch(error => {
    console.error('[Server Status] Failed to refresh hidden player tags:', error.message);
    return serverStatusHiddenIndex;
  }).finally(() => {
    serverStatusHiddenRefresh = null;
  });

  return serverStatusHiddenRefresh;
}

function isServerStatusPlayerHidden(username) {
  const normalizedUsername = String(username || '').trim().toLowerCase();
  const onlinePlayer = Object.values(observerBot?.players || {}).find(player =>
    String(player?.username || '').trim().toLowerCase() === normalizedUsername
  );
  return isServerStatusIdentityHidden(serverStatusHiddenIndex, {
    username,
    uuid: onlinePlayer?.uuid
  });
}

function getVisibleServerStatusOnlinePlayers() {
  return Object.values(observerBot?.players || {})
    .filter(player => player?.username && !isServerStatusPlayerHidden(player.username))
    .map(player => player.username);
}

function getVisibleServerStatusNearbyPlayers() {
  return getNearbyPlayers().filter(player => !isServerStatusPlayerHidden(player.username));
}

function getCanonicalWhitelistUsername(username) {
  const normalized = String(username || '').toLowerCase().replace(/_+$/, '');
  if (!normalized) return null;

  const uuid = getOnlinePlayerUuid(username);
  if (uuid && whitelistEntries.some(entry => entry.uuid === uuid)) {
    return canonicalPlayerNames.get(normalized) || String(username);
  }
  const whitelistMatches = whitelistEntries
    .filter(entry => !(entry.uuid && uuid))
    .map(entry => entry.username)
    .filter(name => name.toLowerCase().replace(/_+$/, '') === normalized);
  if (whitelistMatches.length === 0) return null;

  return canonicalPlayerNames.get(normalized) ||
    whitelistMatches.sort((a, b) => b.length - a.length)[0];
}

function getCurrentTpsDisplay() {
  const tps = getCurrentTpsNumber();
  return tps === null ? 'Calculating...' : tps.toFixed(1);
}

function getCurrentTpsNumber() {
  if (!observerBot || !observerBot.entity) return null;
  return tpsTracker.getTps();
}

function resetTpsTracking() {
  tpsTracker.reset();
  tpsChatResponseDeadline = 0;
  lastTpsChatRequestAt = 0;
  unansweredTpsChatRequests = 0;
  lastTpsStatusDisplay = null;
}

function reportCurrentTps(tps) {
  recordTpsSample().catch(() => {});
  reportNotification('low_tps', {
    key: 'minecraft', title: 'Low server TPS',
    message: `Server TPS is ${tps.toFixed(1)}.`, metadata: { tps }
  });
}

function refreshTpsStatusIfChanged() {
  const display = getCurrentTpsDisplay();
  if (display === lastTpsStatusDisplay) return;
  lastTpsStatusDisplay = display;
  if (statusMessage) updateStatusMessage();
}

function pollServerTps() {
  if (!observerBot || !observerBot.entity) return;
  let text = '';
  if (observerBot.tablist?.header) text += chatComponentToString(observerBot.tablist.header) + ' ';
  if (observerBot.tablist?.footer) text += chatComponentToString(observerBot.tablist.footer);
  const tabTps = tpsTracker.setReported(parseTpsText(text), 'tab');
  if (tabTps !== null) {
    reportCurrentTps(tabTps);
  } else if (!tpsTracker.hasFreshReported()) {
    const measured = tpsTracker.getMeasuredTps();
    if (measured !== null) reportCurrentTps(measured);
    requestTpsViaChat();
  }
  refreshTpsStatusIfChanged();
}

// /tps is only a fallback: rate-limited, and abandoned for the session when the
// server never answers in a recognizable format.
function requestTpsViaChat() {
  const now = Date.now();
  if (unansweredTpsChatRequests >= TPS_CHAT_MAX_UNANSWERED) return;
  if (now - lastTpsChatRequestAt < TPS_CHAT_REQUEST_INTERVAL_MS) return;
  if (tpsChatResponseDeadline > 0) {
    tpsChatResponseDeadline = 0;
    unansweredTpsChatRequests += 1;
    if (unansweredTpsChatRequests >= TPS_CHAT_MAX_UNANSWERED) {
      console.log('[TPS] /tps is not answered in a known format; using world-age measurement only.');
      return;
    }
  }
  if (!sendServerChat('/tps')) return;
  lastTpsChatRequestAt = now;
  tpsChatResponseDeadline = now + TPS_CHAT_RESPONSE_WINDOW_MS;
}

// Chat is only trusted for TPS right after our own /tps and never for player lines.
function handleTpsChatResponse(text) {
  if (!tpsChatResponseDeadline || Date.now() > tpsChatResponseDeadline) return;
  if (looksLikePlayerLine(text)) return;
  const tps = tpsTracker.setReported(parseTpsText(text), 'chat');
  if (tps === null) return;
  tpsChatResponseDeadline = 0;
  unansweredTpsChatRequests = 0;
  reportCurrentTps(tps);
  refreshTpsStatusIfChanged();
}

function getBotPingDisplay() {
  const ping = observerBot?.player?.ping ?? observerBot?.players?.[observerBot.username]?.ping;
  return Number.isFinite(ping) ? `${Math.round(ping)} ms` : 'N/A';
}

async function recordTpsSample(force = false) {
  if (!pool || !observerBot || !observerBot.entity) return;
  const tps = getCurrentTpsNumber();
  if (!Number.isFinite(tps)) return;
  const now = Date.now();
  if (!force && now - lastTpsSampleAt < 60_000) return;
  lastTpsSampleAt = now;

  try {
    await pool.query(
      'INSERT INTO bot_tps_samples (tps) VALUES ($1)',
      [Math.max(0, Math.min(20, Number(tps.toFixed(2))))]
    );
  } catch (err) {
    console.error('[DB] Failed to record TPS sample:', err.message);
  }
}

async function getDailyTpsAverages(days = 7) {
  if (!pool) return [];
  // Daily averages drift slowly, so the admin panel's 10-second refresh reuses
  // one result for a few minutes instead of re-aggregating a week of samples.
  if (dailyTpsAveragesCache && dailyTpsAveragesCache.days === days
    && Date.now() - dailyTpsAveragesCache.loadedAt < DAILY_TPS_CACHE_MS) {
    return dailyTpsAveragesCache.rows;
  }
  try {
    // Integer offsets let PostgreSQL estimate the number of days from $1,
    // avoiding an inflated join cost and unnecessary JIT compilation.
    const result = await pool.query(`
      WITH bounds AS (
        SELECT (NOW() AT TIME ZONE 'Europe/Kyiv')::date AS today
      ), dates AS (
        SELECT today - day_offset AS sample_date
        FROM bounds CROSS JOIN generate_series(0, $1::int - 1) AS day_offset
      )
      SELECT TO_CHAR(dates.sample_date, 'DD.MM') AS label,
             ROUND(AVG(samples.tps)::numeric, 1) AS avg_tps
      FROM dates
      LEFT JOIN bot_tps_samples samples
        ON samples.sampled_at >= (dates.sample_date::timestamp AT TIME ZONE 'Europe/Kyiv')
       AND samples.sampled_at < ((dates.sample_date + 1)::timestamp AT TIME ZONE 'Europe/Kyiv')
      GROUP BY dates.sample_date
      ORDER BY dates.sample_date DESC
    `, [days]);
    const rows = result.rows.map(row => ({
      label: row.label,
      avgTps: row.avg_tps == null ? null : Number(row.avg_tps)
    }));
    dailyTpsAveragesCache = { days, rows, loadedAt: Date.now() };
    return rows;
  } catch (err) {
    console.error('[DB] Failed to load TPS averages:', err.message);
    return [];
  }
}

async function recordNearbyPlayerSighting(username, distance) {
  if (!pool || !username) return;
  const key = String(username).toLowerCase();
  const now = Date.now();
  // Historical sightings stay rate-limited; current distances are delivered
  // through the one-second bot snapshot instead of flooding the event log.
  if (now - (nearbyPlayerSightingWriteAt.get(key) || 0) < 60_000) return;
  nearbyPlayerSightingWriteAt.set(key, now);

  try {
    await pool.query(`
      INSERT INTO nearby_player_sightings (username, last_seen, distance)
      VALUES ($1, NOW(), $2)
      ON CONFLICT (username)
      DO UPDATE SET last_seen = NOW(),
                    distance = EXCLUDED.distance
    `, [username, Math.max(0, Math.round(Number(distance) || 0))]);
  } catch (err) {
    console.error('[DB] Failed to record nearby player sighting:', err.message);
  }
}

// Dialog headers in Discord show whether the player is online and which bot
// replies, so they follow joins and leaves
function refreshDialogsOnPresenceChange(username) {
  if (whisperChannels.size === 0) return;
  refreshPlayerDialogs(isOwnBotUsername(username) ? null : username)
    .catch(err => debugLog('[Whisper] Dialog header refresh failed:', err.message));
}

function isOwnBotUsername(username) {
  const nameKey = String(username || '').trim().toLowerCase();
  if (!nameKey) return false;
  if (nameKey === String(bot?.username || '').toLowerCase()) return true;
  return (multiAccountRegistry?.list() || [])
    .some(account => String(account.username || '').trim().toLowerCase() === nameKey);
}

async function getRecentNearbyPlayerSightings(limit = 5) {
  if (!pool) return [];
  try {
    // Our own farm accounts stand next to the bot all day; skip them (and
    // players hidden from Server Status) so real visitors stay in the list.
    const ownUsernames = [
      bot?.username,
      ...(multiAccountRegistry?.list() || []).map(account => account.username)
    ].filter(Boolean).map(name => String(name).trim().toLowerCase());
    const result = await pool.query(`
      SELECT username,
             distance,
             EXTRACT(EPOCH FROM last_seen)::BIGINT AS last_seen_unix
      FROM nearby_player_sightings
      WHERE LOWER(username) <> ALL($2::text[])
      ORDER BY last_seen DESC
      LIMIT $1
    `, [limit * 4, ownUsernames]);
    return result.rows
      .filter(row => !isOwnBotUsername(row.username) && !isServerStatusPlayerHidden(row.username))
      .slice(0, limit)
      .map(row => ({
        username: row.username,
        distance: Number(row.distance) || 0,
        lastSeenUnix: Number(row.last_seen_unix) || 0
      }));
  } catch (err) {
    console.error('[DB] Failed to load nearby player sightings:', err.message);
    return [];
  }
}

function getDiscordPresenceText() {
  if (!observerBot?.entity) {
    return shouldReconnect ? 'Reconnecting to oldfag.org' : 'Paused on oldfag.org';
  }

  const playerCount = Object.keys(observerBot.players || {}).length;
  return `${playerCount} players · ${getCurrentTpsDisplay()} TPS · oldfag.org`;
}

function updateDiscordPresence({ force = false } = {}) {
  if (!discordClient?.user) return;

  const presenceText = getDiscordPresenceText();
  const now = Date.now();
  if (!force && presenceText === lastPresenceText) return;
  if (!force && now - lastPresenceUpdateAt < 15_000) return;

  discordClient.user.setPresence({
    status: 'online',
    activities: [{
      name: presenceText,
      type: ActivityType.Playing
    }]
  });
  lastPresenceText = presenceText;
  lastPresenceUpdateAt = now;
}

function escapeStatusDescriptionText(value) {
  return String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/([`*_~|>])/g, '\\$1')
    .replace(/@/g, '@\u200b');
}

function escapeStatusInlineCodeText(value) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\\/g, '\\\\')
    .replace(/`/g, '\\`')
    .replace(/@/g, '@\u200b');
}

function getLastBotPublicChatStatusLine() {
  const phrase = lastBotPublicChatPhrase
    ? escapeStatusInlineCodeText(lastBotPublicChatPhrase)
    : 'No bot chat yet';
  const said = lastBotPublicChatAt ? ` <t:${Math.floor(lastBotPublicChatAt / 1000)}:R>` : '';
  return `${lastBotPublicChatEmoji || STATUS_EMOJIS.axolotlBucket} Last chat${said}: \`${phrase}\``;
}

function formatStatusSpan(milliseconds) {
  const totalMinutes = Math.max(0, Math.floor(milliseconds / 60_000));
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

function formatObsidianRate(value) {
  const rate = Math.max(0, Math.round(Number(value) || 0));
  if (rate >= 1000 && rate < 10_000) return `${(rate / 1000).toFixed(1)}k`;
  return formatCompactCount(rate);
}

function formatObsidianFarmLine(entry) {
  const name = `${getPlayerHeadEmoji(entry.username || entry.name)} ${escapeStatusDescriptionText(entry.name)}`;
  if (entry.state === 'mining') {
    return `${name} · **${entry.rateReady ? `${formatObsidianRate(entry.ratePerHour)}/h` : '...'}**`;
  }
  const icon = entry.state === 'recovering' ? STATUS_EMOJIS.update : STATUS_EMOJIS.pause;
  return `${name} · ${icon} ${escapeStatusDescriptionText(entry.reason)}`;
}

function getObsidianStatusLines() {
  const localFarm = farm.getStatus();
  const status = aggregateObsidianStatus || summarizeAggregateObsidianRows([{
    username: bot?.username || ADMIN_PANEL_BOT_NAME,
    sessionMined: obsidianStats.sessionMined,
    totalMined: obsidianStats.totalMined,
    desiredEnabled: obsidianStats.desiredEnabled,
    accountEnabled: shouldReconnect,
    sessionStartedAt: obsidianStats.sessionStartedAt,
    isMining: Boolean(bot?.entity && localFarm.enabled)
  }]);
  const perHour = Math.round(status.ratePerHour);
  const perMonth = perHour * 24 * 30;

  const counts = [`${status.miningCount} mining`];
  if (status.recoveringCount > 0) counts.push(`${status.recoveringCount} recovering`);
  if (status.stoppedCount > 0) counts.push(`${status.stoppedCount} stopped`);
  const sessionSpan = status.sessionStartedAt
    ? ` (${formatStatusSpan(Date.now() - status.sessionStartedAt)})`
    : '';
  const lines = [
    `**Obsidian Farm** · ${counts.join(' · ')}`,
    `${FARM_EMOJIS.netheritePickaxe} Session **${formatFullCount(status.sessionMined)}**${sessionSpan} · All time **${formatFullCount(status.totalMined)}**`
  ];
  if (status.miningCount > 0 && !status.rateReady) {
    lines.push(`${FARM_EMOJIS.diamondPickaxe} Rate **Calculating...**`);
  } else {
    const now = status.recentRateReady
      ? `**${formatObsidianRate(status.recentRatePerHour)}/h** now · `
      : '';
    lines.push(`${FARM_EMOJIS.diamondPickaxe} ${now}**${formatObsidianRate(perHour)}/h** avg · **~${formatCompactCount(perMonth)}** per 30d`);
  }
  const order = { mining: 0, recovering: 1, stopped: 2 };
  lines.push(...[...(status.farms || [])]
    .sort((left, right) => order[left.state] - order[right.state])
    .map(formatObsidianFarmLine));
  return lines;
}

async function refreshAggregateObsidianStatus({ force = false } = {}) {
  if (!pool) return aggregateObsidianStatus;
  if (!force && aggregateObsidianStatus && Date.now() - aggregateObsidianStatusRefreshedAt < 2_000) return aggregateObsidianStatus;
  if (aggregateObsidianStatusRefresh) return aggregateObsidianStatusRefresh;
  aggregateObsidianStatusRefresh = pool.query(`
    WITH recent_window AS (
      SELECT date_trunc('hour', NOW()) - INTERVAL '1 hour' AS started_at
    ),
    farm_states AS (
      SELECT account.id AS account_id,account.username,account.display_name,account.sort_order,account.is_default,
             account.enabled AS account_enabled,
             (account.deleted_at IS NOT NULL) AS account_archived,
             farm.session_mined,farm.total_mined,farm.desired_enabled,farm.session_started_at,farm.updated_at,
             (SELECT COALESCE(SUM(hourly.mined),0) FROM obsidian_farm_hourly hourly, recent_window
              WHERE hourly.bucket>=recent_window.started_at) AS recent_mined
      FROM bot_accounts account
      JOIN obsidian_farm_state farm ON farm.id=1
      WHERE account.is_default=TRUE
      UNION ALL
      SELECT account.id,account.username,account.display_name,account.sort_order,account.is_default,
             account.enabled,(account.deleted_at IS NOT NULL),
             farm.session_mined,farm.total_mined,farm.desired_enabled,farm.session_started_at,farm.updated_at,
             (SELECT COALESCE(SUM(hourly.mined),0) FROM obsidian_account_farm_hourly hourly, recent_window
              WHERE hourly.account_id=account.id AND hourly.bucket>=recent_window.started_at)
      FROM obsidian_account_farm_state farm
      JOIN bot_accounts account ON account.id=farm.account_id
      WHERE account.is_default=FALSE
        AND account.role IS DISTINCT FROM 'pearl_loader'
    )
    SELECT farm_states.*,
           runtime.status AS runtime_status,
           runtime.last_error AS runtime_last_error,
           EXTRACT(EPOCH FROM NOW() - recent_window.started_at) * 1000 AS recent_window_ms,
           COALESCE(
             runtime.status='connected'
             AND runtime.current_task='obsidian'
             AND runtime.updated_at>=NOW()-INTERVAL '15 seconds'
             AND runtime.status_payload->>'connected'='true',
             FALSE
           ) AS is_mining
    FROM farm_states
    CROSS JOIN recent_window
    LEFT JOIN bot_account_runtime_state runtime ON runtime.account_id=farm_states.account_id
    ORDER BY farm_states.is_default DESC,farm_states.sort_order NULLS LAST,farm_states.username
  `).then(result => {
    aggregateObsidianStatus = summarizeAggregateObsidianRows(result.rows);
    aggregateObsidianStatusRefreshedAt = Date.now();
    return aggregateObsidianStatus;
  }).catch(error => {
    console.error('[Obsidian Status] Failed to refresh aggregate farm status:', error.message);
    return aggregateObsidianStatus;
  }).finally(() => {
    aggregateObsidianStatusRefresh = null;
  });
  return aggregateObsidianStatusRefresh;
}

function getStatusDescription() {
  const primaryInGame = Boolean(bot?.entity);
  // WheatMagnate's own line while it is out of the game
  const primaryOfflineLines = () => shouldReconnect
    ? [`${STATUS_EMOJIS.update} Primary bot is trying to reconnect.`, getWheatMagnateStatusLine()]
    : [lastDisconnectReason ? `${STATUS_EMOJIS.pause} ${lastDisconnectReason}` : `${STATUS_EMOJIS.pause} Bot paused`, getWheatMagnateStatusLine()];

  if (!observerBot?.entity) {
    return [
      ...primaryOfflineLines(),
      '',
      ...getObsidianStatusLines()
    ].join('\n');
  }

  const playerCount = Object.keys(observerBot.players || {}).length;
  const onlinePlayers = getVisibleServerStatusOnlinePlayers();
  const whitelistOnline = [...new Set(onlinePlayers
    .filter(username => username.toLowerCase() !== String(bot?.username || '').toLowerCase())
    .map(getCanonicalWhitelistUsername)
    .filter(Boolean))];
  const nearbyPlayers = getVisibleServerStatusNearbyPlayers();
  const avgTps = getCurrentTpsDisplay();

  const nearbyNames = nearbyPlayers
    .map(player => getCanonicalWhitelistUsername(player.username) || player.username)
    .map(username => formatPlayerHeadName(username));
  const whitelistOnlineNames = whitelistOnline.map(username => formatPlayerHeadName(username));
  const botUptime = formatDurationShort(Math.max(0, Date.now() - startTime));
  const tpsIndicator = getTpsIndicator(getCurrentTpsNumber());

  return [
    '**Server**',
    `${STATUS_EMOJIS.players} Players: **${playerCount}** · ${STATUS_EMOJIS.tps} TPS: **${avgTps}**${tpsIndicator ? ` ${tpsIndicator}` : ''} · ${STATUS_EMOJIS.serverPing} Ping: **${getBotPingDisplay()}**`,
    ...(primaryInGame ? formatStatusPlayerList(`${STATUS_EMOJIS.nearby} Nearby`, nearbyNames) : []),
    ...formatStatusPlayerList(`${STATUS_EMOJIS.whitelist} Whitelist online`, whitelistOnlineNames),
    ...(primaryInGame ? [] : [`-# Watched by ${escapeStatusDescriptionText(observerBot.username)}`]),
    '',
    '**Bot**',
    ...(primaryInGame
      ? [
          `${getPlayerHeadEmoji(ADMIN_PANEL_BOT_NAME)} **${bot.username}** · ${STATUS_EMOJIS.playtime} Uptime: **${botUptime}** · Playtime: **${wheatMagnatePlaytimeDisplay}**`,
          ...getBotVitalsStatusLines()
        ]
      : primaryOfflineLines()),
    '',
    ...getObsidianStatusLines()
  ].join('\n');
}

// Discord wraps right after a custom emoji image even across a no-break
// space, so each player gets a line of its own to keep the head beside the name.
function formatStatusPlayerList(label, entries, maxVisible = 10) {
  if (entries.length === 0) return [`-# ${label}: None`];
  const visible = entries.slice(0, maxVisible).map(entry => ` ${entry}`);
  const remaining = entries.length - maxVisible;
  if (remaining > 0) visible.push(` +${remaining} more`);
  return [`${label} · **${entries.length}**`, ...visible];
}

// Full health and food carry no information, so the line only appears once
// either value drops.
function getBotVitalsStatusLines() {
  const health = Math.round(bot.health * 2) / 2;
  const food = Math.round(bot.food * 2) / 2;
  if (health >= 20 && food >= 20) return [];
  const healthText = health <= 10 ? `**${health}/20** ⚠️` : `**${health}/20**`;
  const foodText = food <= 10 ? `**${food}/20** ⚠️` : `**${food}/20**`;
  return [`${STATUS_EMOJIS.health} Health: ${healthText} · ${STATUS_EMOJIS.food} Food: ${foodText}`];
}

function getServerStatusFooter() {
  return { text: `${config.host} · Last updated` };
}

function getServerStatusTitle() {
  return bot?.entity
    ? `${STATUS_EMOJIS.connected} Server Status`
    : `${STATUS_EMOJIS.serverUnreachable} Server Status`;
}

function formatCompactInlineList(entries, maxVisible = 8) {
  if (!entries || entries.length === 0) return 'None';
  const visible = entries.slice(0, maxVisible);
  const remaining = entries.length - visible.length;
  return remaining > 0
    ? `${visible.join(', ')} +${remaining} more`
    : visible.join(', ');
}

function formatInlineCodeUsernameList(usernames) {
  return usernames
    .map(username => `\`${String(username || 'Unknown').replace(/`/g, '\\`')}\``)
    .join(', ');
}

function chunkInlineCodeUsernameList(usernames, maxLength = 1000) {
  const chunks = [];
  let chunk = '';

  for (const username of usernames) {
    const entry = `\`${String(username || 'Unknown').replace(/`/g, '\\`')}\``;
    const nextChunk = chunk ? `${chunk}, ${entry}` : entry;
    if (nextChunk.length > maxLength && chunk) {
      chunks.push(chunk);
      chunk = entry;
    } else {
      chunk = nextChunk;
    }
  }

  if (chunk) chunks.push(chunk);
  return chunks.length > 0 ? chunks : [formatInlineCodeUsernameList(usernames)];
}

function buildRosterFields(title, entries, { empty = 'None online', inlineCodeList = false } = {}) {
  // Entries are ready-made lines unless they are plain names for an inline-code list.
  const lines = entries && entries.length > 0
    ? (inlineCodeList ? chunkInlineCodeUsernameList(entries) : entries)
    : [empty];
  const fields = [];
  let value = '';

  for (const line of lines) {
    const nextValue = value ? `${value}\n${line}` : line;
    if (nextValue.length > 1000 && value) {
      fields.push({ name: fields.length === 0 ? title : `${title} continued`, value, inline: false });
      value = line;
    } else {
      value = nextValue;
    }
  }

  fields.push({ name: fields.length === 0 ? title : `${title} continued`, value, inline: false });
  return fields;
}

function getPlayerPingMs(username) {
  const ping = observerBot?.players?.[username]?.ping;
  return Number.isFinite(ping) && ping > 0 ? Math.round(ping) : null;
}

function toDiscordRelativeTime(value) {
  const ms = value ? new Date(value).getTime() : NaN;
  return Number.isFinite(ms) ? `<t:${Math.floor(ms / 1000)}:R>` : null;
}

async function getOnlineSinceByUsername(usernames) {
  const result = new Map();
  if (!pool || usernames.length === 0) return result;
  try {
    const { rows } = await pool.query(`
      SELECT LOWER(username) AS username_key, online_since
      FROM player_activity
      WHERE is_online = TRUE
        AND online_since IS NOT NULL
        AND LOWER(username) = ANY($1::text[])
    `, [usernames.map(username => username.toLowerCase())]);
    for (const row of rows) result.set(row.username_key, row.online_since);
  } catch (err) {
    console.error('[Discord] Failed to load online-since times:', err.message);
  }
  return result;
}

async function buildOnlinePlayersMessage() {
  const allOnlinePlayers = [...new Set(Object.values(observerBot?.players || {})
    .map(player => player.username)
    .filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  const whitelistOnline = allOnlinePlayers.filter(username => isWhitelistedPlayer(username));
  const otherPlayers = allOnlinePlayers.filter(username => !isWhitelistedPlayer(username));
  const whitelistCount = whitelistOnline.length;
  const otherCount = otherPlayers.length;
  const totalCount = allOnlinePlayers.length;
  const onlineSince = await getOnlineSinceByUsername(whitelistOnline);
  const summary = totalCount > 0
    ? `${STATUS_EMOJIS.players} **${totalCount} online**  |  ${STATUS_EMOJIS.whitelist} **${whitelistCount} whitelist**  |  ${STATUS_EMOJIS.nearby} **${otherCount} others**`
    : `${STATUS_EMOJIS.players} No players online right now.`;
  const whitelistLines = whitelistOnline.map(username => {
    const ping = getPlayerPingMs(username);
    const since = toDiscordRelativeTime(onlineSince.get(username.toLowerCase()));
    return [
      formatPlayerHeadName(username, 'bold'),
      ping == null ? null : `${ping} ms`,
      since ? `joined ${since}` : null
    ].filter(Boolean).join(' · ');
  });
  const otherEntries = otherPlayers.map(username => {
    const ping = getPlayerPingMs(username);
    return ping == null ? username : `${username} ${ping}ms`;
  });
  const fields = [
    ...buildRosterFields(`${STATUS_EMOJIS.whitelist} Whitelist (${whitelistCount})`, whitelistLines, {
      empty: 'No whitelist players online.'
    }),
    ...buildRosterFields(`${STATUS_EMOJIS.players} Others (${otherCount})`, otherEntries, {
      empty: 'No other players online.',
      inlineCodeList: true
    })
  ];

  const options = whitelistOnline.slice(0, 25).map(username =>
    new StringSelectMenuOptionBuilder()
      .setLabel(username)
      .setValue(b64encode(username))
  );
  const components = [];
  if (options.length > 0) {
    components.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId('message_select')
          .setPlaceholder('Message a whitelist player')
          .addOptions(options)
      )
    );
  }
  components.push(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('playerlist_refresh')
        .setLabel('Refresh')
        .setEmoji(UI_BUTTON_EMOJIS.slowFalling)
        .setStyle(ButtonStyle.Secondary)
    )
  );

  return {
    embeds: [{
      title: `${STATUS_EMOJIS.players} Online Players`,
      description: summary,
      fields,
      color: totalCount > 0 ? 3447003 : 10066329,
      timestamp: new Date(),
      footer: options.length > 0
        ? { text: 'Use the menu below to send a private Minecraft message.' }
        : { text: 'Whitelist players will appear in the message menu when online.' }
    }],
    components
  };
}

function buildAdminServerStatusValue() {
  if (!bot || !bot.entity) {
    return getStatusDescription();
  }

  const playerCount = Object.keys(bot.players || {}).length;
  const onlinePlayers = getVisibleServerStatusOnlinePlayers();
  const whitelistOnline = [...new Set(onlinePlayers
    .filter(username => username.toLowerCase() !== bot.username.toLowerCase())
    .map(getCanonicalWhitelistUsername)
    .filter(Boolean))];
  const nearbyPlayers = getVisibleServerStatusNearbyPlayers();
  const nearbyNameEntries = nearbyPlayers
    .map(player => getCanonicalWhitelistUsername(player.username) || player.username)
    .map(username => formatPlayerHeadName(username));
  const nearbyNames = formatCompactInlineList(nearbyNameEntries);
  const whitelistOnlineDisplay = formatCompactInlineList(
    whitelistOnline.map(u => formatPlayerHeadName(u))
  );
  return [
    `${getPlayerHeadEmoji(ADMIN_PANEL_BOT_NAME)} **${bot.username}** · Uptime: **${formatDurationShort(Math.max(0, Date.now() - startTime))}** · Playtime: **${wheatMagnatePlaytimeDisplay}**`,
    `${STATUS_EMOJIS.players} Players: **${playerCount}** · ${STATUS_EMOJIS.tps} TPS: **${getCurrentTpsDisplay()}** · ${STATUS_EMOJIS.serverPing} Ping: **${getBotPingDisplay()}**`,
    `${STATUS_EMOJIS.health} Health: **${Math.round(bot.health * 2) / 2}/20** · ${STATUS_EMOJIS.food} Food: **${Math.round(bot.food * 2) / 2}/20**`,
    `${STATUS_EMOJIS.nearby} Nearby: ${nearbyNames}`,
    `${STATUS_EMOJIS.whitelist} Whitelist online: ${whitelistOnlineDisplay}`,
    `${STATUS_EMOJIS.nearby} Following: ${followFeature.getStatus().targetUsername || 'None'}`,
    '',
    ...getObsidianStatusLines()
  ].join('\n');
}

function createServerStatusButtons() {
  return [
    new ActionRowBuilder()
      .addComponents(
        new ButtonBuilder()
          .setCustomId('seen_button')
          .setLabel('Seen')
          .setEmoji(STATUS_BUTTON_EMOJIS.seen)
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId('playtime_button')
          .setLabel('Playtime')
          .setEmoji(STATUS_BUTTON_EMOJIS.playtime)
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId('playerlist_button')
          .setLabel('Players')
          .setEmoji(STATUS_BUTTON_EMOJIS.players)
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId('mentions_button')
          .setLabel('Mentions')
          .setEmoji(STATUS_BUTTON_EMOJIS.mentions)
          .setStyle(ButtonStyle.Secondary)
      )
  ];
}

function createAdminPanelButtons() {
  const isPaused = !shouldReconnect;
  const components = [];
  const accounts = multiAccountRegistry?.list() || [];
  if (accounts.length > 1) {
    components.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId('admin_account_select').setPlaceholder('Select Minecraft account').addOptions(
        accounts.slice(0,25).map(account => new StringSelectMenuOptionBuilder().setLabel(account.displayName).setDescription(`${account.username} · ${account.host}`).setValue(account.id).setDefault(account.id === discordActiveAccountId))
      )
    ));
  }
  components.push(
    new ActionRowBuilder()
      .addComponents(
        new ButtonBuilder()
          .setCustomId('pause_resume_button')
          .setLabel(isPaused ? 'Resume' : 'Pause')
          .setEmoji(isPaused ? STATUS_BUTTON_EMOJIS.resume : STATUS_BUTTON_EMOJIS.pause)
          .setStyle(isPaused ? ButtonStyle.Success : ButtonStyle.Danger)
      ),
    new ActionRowBuilder()
      .addComponents(
        new ButtonBuilder()
          .setCustomId('drop_button')
          .setLabel('Drop')
          .setEmoji(STATUS_BUTTON_EMOJIS.drop)
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId('chat_setting_button')
          .setLabel('Chat')
          .setEmoji(STATUS_BUTTON_EMOJIS.chatSettings)
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId('obsidian_farm_button')
          .setLabel('Obsidian')
          .setEmoji(STATUS_BUTTON_EMOJIS.obsidian)
          .setStyle((farm.getStatus().enabled || obsidianStats.desiredEnabled) ? ButtonStyle.Success : ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId('follow_button')
          .setLabel('Follow')
          .setEmoji(STATUS_BUTTON_EMOJIS.players)
          .setStyle(followFeature.getStatus().enabled ? ButtonStyle.Success : ButtonStyle.Secondary)
      ),
    new ActionRowBuilder()
      .addComponents(
        new ButtonBuilder()
          .setCustomId('admin_child_status')
          .setLabel('Child')
          .setEmoji(UI_BUTTON_EMOJIS.bookYellow)
          .setStyle(growingChild?.getStatus().enabled ? ButtonStyle.Success : ButtonStyle.Danger)
      )
  );
  return components.slice(0,5);
}

function createAdminSettingsSelects() {
  const dangerSelect = new StringSelectMenuBuilder()
    .setCustomId('admin_danger_radius_select')
    .setPlaceholder(`Danger radius: ${runtimeSettings.dangerRadius} blocks`)
    .addOptions(DANGER_RADIUS_OPTIONS.map(value =>
      new StringSelectMenuOptionBuilder()
        .setLabel(`${value} blocks`)
        .setValue(String(value))
        .setDefault(value === runtimeSettings.dangerRadius)
    ));
  const cooldownSelect = new StringSelectMenuBuilder()
    .setCustomId('admin_message_cooldown_select')
    .setPlaceholder(`Message cooldown: ${Math.round(runtimeSettings.messageCooldownMs / 1000)}s`)
    .addOptions(MESSAGE_COOLDOWN_OPTIONS.map(value =>
      new StringSelectMenuOptionBuilder()
        .setLabel(value === 0 ? 'No cooldown' : `${Math.round(value / 1000)} seconds`)
        .setValue(String(value))
        .setDefault(value === runtimeSettings.messageCooldownMs)
    ));
  return [
    new ActionRowBuilder().addComponents(dangerSelect),
    new ActionRowBuilder().addComponents(cooldownSelect)
  ];
}

function getSortedOnlinePlayerNamesExceptBot() {
  const selfKey = String(observerBot?.username || '').toLowerCase();
  return Object.values(observerBot?.players || {})
    .map(player => player?.username)
    .filter(username => username && username.toLowerCase() !== selfKey)
    .sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));
}

function buildChatSettingsPayload(notice = '') {
  const allOnlinePlayers = getSortedOnlinePlayerNamesExceptBot();
  const playersToIgnore = allOnlinePlayers.filter(username => !isIgnoredChatPlayer(username));
  const playersToUnignore = allOnlinePlayers
    .filter(username => isIgnoredChatPlayer(username))
    .sort((a, b) => a.localeCompare(b));

  const ignoreOptions = playersToIgnore.map(username => {
    return new StringSelectMenuOptionBuilder()
      .setLabel(username)
      .setValue(b64encode(username));
  });
  const unignoreOptions = playersToUnignore.map(username => {
    return new StringSelectMenuOptionBuilder()
      .setLabel(username)
      .setValue(b64encode(username));
  });

  const components = [
    ...createChatSettingsHeaderComponents(),
    ...createAdminSettingsSelects()
  ];
  if (ignoreOptions.length > 0) {
    components.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId('ignore_select')
        .setPlaceholder('Select player to ignore')
        .addOptions(ignoreOptions.slice(0, 25))
    ));
  }
  if (unignoreOptions.length > 0) {
    components.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId('unignore_select')
        .setPlaceholder('Select player to unignore')
        .addOptions(unignoreOptions.slice(0, 25))
    ));
  }

  return {
    embeds: [{
      title: 'Chat Settings',
      description: [
        ...(notice ? [notice, ''] : []),
        `Whitelist mode: **${runtimeSettings.whitelistMode ? 'On' : 'Off'}**`,
        `Danger radius: **${runtimeSettings.dangerRadius} blocks**`,
        `Message cooldown: **${Math.round(runtimeSettings.messageCooldownMs / 1000)}s**`,
        `Ignored chat users: **${ignoredChatUsernames.length}**`,
        bot
          ? (playersToIgnore.length > 25
            ? `Manage ignored online players below (first 25 of ${playersToIgnore.length}, A–Z).`
            : 'Manage ignored online players below.')
          : 'Minecraft bot is offline. Online ignore menus are unavailable.'
      ].join('\n'),
      color: 3447003,
      timestamp: new Date()
    }],
    components
  };
}

function buildFollowManagementPayload(message = '', color = 3447003) {
  const status = followFeature.getStatus();
  const nearby = getNearbyPlayers();
  const options = nearby
    .filter(player => player.username)
    .slice(0, 25)
    .map(player =>
      new StringSelectMenuOptionBuilder()
        .setLabel(player.username)
        .setDescription(`${player.distance} blocks away`)
        .setValue(b64encode(player.username))
    );

  const components = [];
  if (options.length > 0) {
    components.push(
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId('follow_select')
          .setPlaceholder('Choose a nearby player to follow')
          .addOptions(options)
      )
    );
  }

  if (status.enabled) {
    components.push(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId('follow_stop')
          .setLabel('Stop following')
          .setEmoji(STATUS_BUTTON_EMOJIS.pause)
          .setStyle(ButtonStyle.Danger)
      )
    );
  }

  components.push(...createAdminBackComponents());

  return {
    embeds: [{
      title: 'Follow',
      description: [
        message || (bot?.entity ? 'Select a nearby player. The bot will only walk; block breaking is disabled.' : 'Bot is offline.'),
        `Current target: **${status.targetUsername || 'None'}**`,
        options.length > 0 ? `Nearby players: **${nearby.length}**` : 'No nearby players visible.'
      ].join('\n'),
      color,
      timestamp: new Date()
    }],
    components
  };
}

async function buildMentionKeywordsPayload(discordUserId, notice = '') {
  const result = await getUserMentionKeywords(discordUserId);
  if (!result.success) {
    return {
      embeds: [{
        title: '❌ Error',
        description: `Failed to load keywords: ${result.error}`,
        color: 16711680,
        timestamp: new Date()
      }],
      components: []
    };
  }

  const keywords = result.keywords || [];
  const description = keywords.length > 0
    ? `**Your current mention keywords:**\n${keywords.map(k => `• \`${k}\``).join('\n')}\n\nYou will be mentioned in Discord when these words appear in game chat.`
    : 'You have no mention keywords set.\n\nAdd keywords to get mentioned when they appear in game chat.';
  const components = [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('add_mention_keyword')
        .setLabel('➕ Add Keyword')
        .setStyle(ButtonStyle.Success)
    )
  ];
  if (keywords.length > 0) {
    components.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId('remove_mention_keyword_select')
        .setPlaceholder('Select keyword to remove')
        .addOptions(keywords.slice(0, 25).map(keyword =>
          new StringSelectMenuOptionBuilder().setLabel(keyword).setValue(keyword)
        ))
    ));
  }

  return {
    embeds: [{
      title: `${STATUS_EMOJIS.mentions} Mention Keywords`,
      description: notice ? `${notice}\n\n${description}` : description,
      color: notice ? 65280 : 3447003,
      timestamp: new Date()
    }],
    components
  };
}

function createSeenActivityComponents({ showBack = false } = {}) {
  const buttons = showBack
    ? [
        new ButtonBuilder()
          .setCustomId('seen_back')
          .setLabel('Back to whitelist')
          .setEmoji(STATUS_BUTTON_EMOJIS.seen)
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId('seen_non_whitelist_search')
          .setLabel('Search again')
          .setStyle(ButtonStyle.Secondary)
      ]
    : [
        new ButtonBuilder()
          .setCustomId('seen_non_whitelist_search')
          .setLabel('Search non-whitelist')
          .setEmoji(STATUS_BUTTON_EMOJIS.seen)
          .setStyle(ButtonStyle.Secondary)
      ];
  buttons.push(
    new ButtonBuilder()
      .setCustomId('seen_remove')
      .setLabel('Remove')
      .setStyle(ButtonStyle.Danger)
  );
  return [new ActionRowBuilder().addComponents(...buttons)];
}

function joinLinesWithinLimit(lines, limit = 4000) {
  const kept = [];
  let length = 0;
  for (const line of lines) {
    if (length + line.length + 1 > limit - 40) {
      kept.push(`...and ${lines.length - kept.length} more`);
      break;
    }
    kept.push(line);
    length += line.length + 1;
  }
  return kept.join('\n');
}

// Relative times are Discord timestamps, so the client keeps them current and
// the message never has to be edited just to tick the clock.
async function buildSeenActivityMessage() {
  const title = `${STATUS_EMOJIS.seen} Whitelist Activity`;
  const activityData = await getWhitelistActivity();
  if (activityData.error) {
    return {
      embeds: [{ title, description: `❌ Error: ${activityData.error}`, color: 16711680, timestamp: new Date() }],
      components: createSeenActivityComponents()
    };
  }

  const players = activityData.players || [];
  const onlineLines = [];
  const offlineLines = [];
  for (const player of players) {
    const name = formatPlayerHeadName(player.username, 'bold');
    if (player.is_online) {
      const since = toDiscordRelativeTime(player.online_since);
      onlineLines.push(since ? `${name} · joined ${since}` : `${name} · online`);
    } else {
      offlineLines.push(`${name} · ${toDiscordRelativeTime(player.last_seen) || 'never seen'}`);
    }
  }
  const lines = [
    ...(onlineLines.length ? [`**Online (${onlineLines.length})**`, ...onlineLines] : []),
    ...(onlineLines.length && offlineLines.length ? [''] : []),
    ...(offlineLines.length ? [`**Offline (${offlineLines.length})**`, ...offlineLines] : [])
  ];

  return {
    embeds: [{
      title: `${title} · ${players.length} players`,
      description: lines.length ? joinLinesWithinLimit(lines) : 'No whitelist players found.',
      color: 3447003,
      timestamp: new Date()
    }],
    components: createSeenActivityComponents()
  };
}

function buildNonWhitelistSeenSearchEmbed(query, result) {
  const players = result.players || [];
  const description = result.error
    ? result.error
    : players.length === 0
      ? `No non-whitelist players found for \`${query}\`.`
      : players
          .map(player => {
            const status = player.is_online ? 'Online' : (toDiscordRelativeTime(player.last_seen) || 'Never seen');
            return `${formatPlayerHeadName(player.username, 'bold')} - ${status}`;
          })
          .join('\n');

  return {
    title: `${STATUS_EMOJIS.seen} Non-whitelist Search: ${query}`,
    description,
    color: result.error ? 16711680 : 3447003,
    timestamp: new Date(),
    footer: players.length >= 25 ? { text: 'Showing first 25 matches. Type more letters to narrow it down.' } : undefined
  };
}

function buildNonWhitelistPlaytimeSearchEmbed(query, result) {
  const players = result.players || [];
  const description = result.error
    ? result.error
    : players.length === 0
      ? `No non-whitelist playtime found for \`${query}\`.`
      : players
          .map(player => `${formatPlayerHeadName(player.username, 'bold')} - \`${formatPlaytime(player.total_seconds)}\``)
          .join('\n');

  return {
    title: `${STATUS_EMOJIS.playtime} Non-whitelist Playtime: ${query}`,
    description,
    color: result.error ? 16711680 : 3447003,
    timestamp: new Date(),
    footer: players.length >= 25 ? { text: 'Showing first 25 matches. Type more letters to narrow it down.' } : undefined
  };
}

function formatDailyTpsAverages(rows) {
  if (!rows || rows.length === 0) return 'No TPS samples yet.';
  return rows
    .map(row => `\`${row.label}\` ${row.avgTps == null ? 'N/A' : row.avgTps.toFixed(1)}`)
    .join(' | ');
}

function formatNearbySightings(rows) {
  if (!rows || rows.length === 0) return 'No recent nearby players.';
  return rows
    .map(row => `${formatPlayerHeadName(row.username, 'bold')} - ${row.distance} blocks - <t:${row.lastSeenUnix}:R>`)
    .join('\n');
}

function getAdminPanelObsidianState() {
  const farmStatus = farm.getStatus();
  if (primaryFarmPausedForHighPing) return `${STATUS_EMOJIS.pause} Paused: high ping`;
  if (farmStatus.enabled) {
    const sessionHours = obsidianStats.sessionStartedAt
      ? (Date.now() - new Date(obsidianStats.sessionStartedAt).getTime()) / 3_600_000
      : 0;
    // Under ~5 minutes the hourly rate is mostly noise.
    const rate = sessionHours >= 1 / 12
      ? ` · **${formatObsidianRate(obsidianStats.sessionMined / sessionHours)}/h**`
      : '';
    return `Mining${rate}`;
  }
  if (obsidianStats.desiredEnabled) {
    const reason = farmStatus.lastErrorMessage
      ? `: ${escapeStatusDescriptionText(String(farmStatus.lastErrorMessage).slice(0, 80))}`
      : '';
    return `${STATUS_EMOJIS.update} Recovering${reason}`;
  }
  return `${STATUS_EMOJIS.pause} Stopped`;
}

function getAdminPanelStatusSnapshot() {
  if (!bot || !bot.entity) {
    return null;
  }

  const playerCount = Object.keys(bot.players || {}).length;
  const onlinePlayers = getVisibleServerStatusOnlinePlayers();
  const whitelistOnline = [...new Set(onlinePlayers
    .filter(username => username.toLowerCase() !== bot.username.toLowerCase())
    .map(getCanonicalWhitelistUsername)
    .filter(Boolean))];
  const nearbyPlayers = getVisibleServerStatusNearbyPlayers();
  const nearbyNameEntries = nearbyPlayers
    .map(player => getCanonicalWhitelistUsername(player.username) || player.username)
    .map(username => formatPlayerHeadName(username));
  const whitelistOnlineEntries = whitelistOnline.map(username => formatPlayerHeadName(username));

  return {
    playerCount,
    nearbyNames: formatCompactInlineList(nearbyNameEntries, 5),
    whitelistOnline: formatCompactInlineList(whitelistOnlineEntries, 5),
    tps: getCurrentTpsDisplay(),
    food: `${Math.round(bot.food * 2) / 2}/20`,
    health: `${Math.round(bot.health * 2) / 2}/20`,
    followTarget: followFeature.getStatus().targetUsername || 'None',
    obsidianMined: `**${formatCompactCount(obsidianStats.sessionMined)}** session · **${formatCompactCount(obsidianStats.totalMined)}** total`,
    obsidianState: getAdminPanelObsidianState()
  };
}

function compactInventoryItem(item) {
  const maxDurability = Number(item.maxDurability);
  const durabilityUsed = Number(item.durabilityUsed);
  const remainingPercent = maxDurability > 0 && Number.isFinite(durabilityUsed)
    ? Math.max(0, Math.min(100, ((maxDurability - durabilityUsed) / maxDurability) * 100))
    : null;

  return {
    name: item.name,
    displayName: item.displayName || item.name,
    count: item.count,
    slot: item.slot,
    remainingPercent,
    maxDurability: maxDurability > 0 ? maxDurability : null,
    durabilityUsed: Number.isFinite(durabilityUsed) ? durabilityUsed : null
  };
}

function compactInventoryItems(items = []) {
  return items
    .map(compactInventoryItem);
}

function getCompactBotInventorySlots() {
  return (bot.inventory?.slots || [])
    .filter(item => item && Number(item.slot) >= 9 && Number(item.slot) <= 45)
    .map(compactInventoryItem);
}

function getBotStatusSnapshot() {
  const connected = Boolean(bot?.entity);
  const position = connected && bot.entity.position
    ? {
        x: Math.round(bot.entity.position.x * 10) / 10,
        y: Math.round(bot.entity.position.y * 10) / 10,
        z: Math.round(bot.entity.position.z * 10) / 10
      }
    : null;
  const armorItems = connected
    ? (bot.inventory?.slots || [])
        .slice(5, 9)
        .filter(Boolean)
        .map(compactInventoryItem)
    : [];
  const inventoryItems = connected ? getCompactBotInventorySlots() : [];

  return {
    connected,
    status: connected ? 'online' : shouldReconnect ? 'reconnecting' : 'paused',
    username: bot?.username || ADMIN_PANEL_BOT_NAME,
    server: 'play.oldfag.org',
    uptimeMs: connected ? Math.max(0, Date.now() - startTime) : 0,
    reconnectInMs: !connected && reconnectTimestamp ? Math.max(0, reconnectTimestamp - Date.now()) : null,
    lastDisconnectReason,
    lastOfflineReason,
    health: connected && bot.health != null ? Math.round(bot.health * 2) / 2 : null,
    food: connected && bot.food != null ? Math.round(bot.food * 2) / 2 : null,
    armor: armorItems,
    armorCount: armorItems.length,
    ping: connected ? (bot.player?.ping ?? null) : null,
    gameMode: connected ? (bot.game?.gameMode || null) : null,
    dimension: connected ? (bot.game?.dimension || null) : null,
    playerCount: connected ? Object.keys(bot.players || {}).length : null,
    position,
    heldItem: connected && bot.heldItem
      ? compactInventoryItem(bot.heldItem)
      : null,
    inventory: inventoryItems,
    inventorySlotsUsed: inventoryItems.length,
    nearbyPlayers: connected ? getNearbyPlayers() : [],
    xpLevel: connected ? (bot.experience?.level ?? null) : null,
    followTarget: followFeature.getStatus().targetUsername || null,
    obsidian: {
      enabled: farm.getStatus().enabled,
      desiredEnabled: obsidianStats.desiredEnabled,
      config: farm.getStatus().config,
      phase: farm.getStatus().phase,
      lastErrorMessage: farm.getStatus().lastErrorMessage,
      highPingPaused: primaryFarmPausedForHighPing
    },
    killAura: killAura.getStatus(),
    stoneMiner: stoneMiner.getStatus(),
    trader: trader.getStatus(),
    pearlLoader: pearlLoaderFeature?.getStatus() || null,
    child: {
      enabled: growingChild?.getStatus().enabled ?? false,
      geminiEnabled: runtimeSettings.geminiEnabled,
      publicSpeech: runtimeSettings.childPublicSpeech
    },
    observedAt: new Date().toISOString()
  };
}

// What the snapshot says, without the fields that tick on their own every second.
function botStatusSnapshotKey(snapshot) {
  const { uptimeMs, reconnectInMs, ping, observedAt, ...rest } = snapshot;
  return JSON.stringify({ ...rest, reconnecting: reconnectInMs != null });
}

async function writeBotStatusSnapshot({ force = false } = {}) {
  if (!pool) return;
  const snapshot = getBotStatusSnapshot();
  const key = botStatusSnapshotKey(snapshot);
  const now = Date.now();
  const snapshotDue = force || key !== lastBotStatusSnapshotKey
    || now - lastBotStatusSnapshotWriteAt >= BOT_STATUS_SNAPSHOT_HEARTBEAT_MS;
  if (!snapshotDue && now - lastBotRuntimeStateWriteAt < BOT_RUNTIME_STATE_HEARTBEAT_MS) return;
  try {
    if (snapshotDue) await pool.query(`
      INSERT INTO bot_status_snapshots (id, status, observed_at)
      VALUES (1, $1, NOW())
      ON CONFLICT (id)
      DO UPDATE SET status = EXCLUDED.status, observed_at = EXCLUDED.observed_at
    `, [snapshot]);
    await pool.query(`INSERT INTO bot_account_runtime_state(account_id,status,current_task,desired_enabled,last_error,started_at,updated_at,status_payload)
      VALUES($1::uuid,$2,$3,$4,NULL,$5,NOW(),$6) ON CONFLICT(account_id) DO UPDATE SET
      status=EXCLUDED.status,current_task=EXCLUDED.current_task,desired_enabled=EXCLUDED.desired_enabled,
      started_at=EXCLUDED.started_at,updated_at=NOW(),status_payload=EXCLUDED.status_payload`, [
      DEFAULT_ACCOUNT_ID,
      bot?.entity ? 'connected' : (shouldReconnect ? 'connecting' : 'stopped'),
      killAura.getStatus().active
        ? 'kill_aura'
        : farm.getStatus()?.enabled
          ? 'obsidian'
          : (followFeature.getStatus()?.active ? 'follow' : 'idle'),
      shouldReconnect,
      bot?.entity ? new Date(startTime) : null,
      snapshot
    ]);
    lastBotRuntimeStateWriteAt = Date.now();
    if (snapshotDue) {
      lastBotStatusSnapshotKey = key;
      lastBotStatusSnapshotWriteAt = lastBotRuntimeStateWriteAt;
    }
  } catch (err) {
    console.error('[Bot Status] Failed to write snapshot:', err.message);
  }
}

async function startBotStatusSnapshotWriter() {
  if (botStatusSnapshotInterval) clearInterval(botStatusSnapshotInterval);
  await writeBotStatusSnapshot({ force: true });
  botStatusSnapshotInterval = setInterval(() => {
    writeBotStatusSnapshot().catch(() => {});
  }, 1_000);
}

// A Discord timestamp ticks on its own, so the panel text stays unchanged
// between refreshes and unchanged edits can be skipped.
function formatAdminPanelConnectedSince() {
  return `<t:${Math.floor(startTime / 1000)}:R>`;
}

const EMBED_FIELD_VALUE_LIMIT = 1024;

function clipEmbedFieldValue(value) {
  const text = String(value ?? '') || '​';
  if (text.length <= EMBED_FIELD_VALUE_LIMIT) return text;
  const room = EMBED_FIELD_VALUE_LIMIT - 2;
  const lineBreak = text.lastIndexOf('\n', room);
  return `${text.slice(0, lineBreak > room / 2 ? lineBreak : room).trimEnd()}\n…`;
}

async function buildAdminPanelEmbed() {
  await refreshWheatMagnatePlaytimeDisplay();
  await refreshServerStatusHiddenPlayers();
  const [dailyTps, nearbySightings] = await Promise.all([
    getDailyTpsAverages(7),
    getRecentNearbyPlayerSightings(5)
  ]);
  const status = getAdminPanelStatusSnapshot();
  const fields = status
    ? [
        {
          name: 'Overview',
          value: [
            getWheatMagnateStatusLine(),
            `${STATUS_EMOJIS.players} Online: **${status.playerCount}**`,
            `${STATUS_EMOJIS.tps} TPS: **${status.tps}**`,
            `${STATUS_EMOJIS.serverPinging} Ping: **${getBotPingDisplay()}**`,
            `${STATUS_EMOJIS.playtime} Connected: ${formatAdminPanelConnectedSince()}`
          ].join('\n'),
          inline: false
        },
        {
          name: 'Bot',
          value: [
            `${STATUS_EMOJIS.health} Health: **${status.health}**`,
            `${STATUS_EMOJIS.food} Food: **${status.food}**`,
            `${STATUS_EMOJIS.nearby} Following: **${status.followTarget}**`,
            `${FARM_EMOJIS.netheritePickaxe} Obsidian: ${status.obsidianMined}`,
            `${FARM_EMOJIS.diamondPickaxe} Farm: ${status.obsidianState}`
          ].join('\n'),
          inline: true
        },
        {
          name: 'Players',
          value: [
            `${STATUS_EMOJIS.nearby} Nearby: ${status.nearbyNames}`,
            `${STATUS_EMOJIS.whitelist} Whitelist: ${status.whitelistOnline}`
          ].join('\n'),
          inline: true
        },
        {
          name: '7-Day TPS',
          value: formatDailyTpsAverages(dailyTps),
          inline: false
        },
        {
          name: 'Recent Nearby',
          value: formatNearbySightings(nearbySightings),
          inline: false
        }
      ]
    : [
        {
          name: 'Overview',
          value: buildAdminServerStatusValue(),
          inline: false
        },
        {
          name: 'Connection',
          value: [
            `${STATUS_EMOJIS.serverPing} Bot **${ADMIN_PANEL_BOT_NAME}** connected to **play.oldfag.org**`,
            `${STATUS_EMOJIS.serverPinging} Ping: **${getBotPingDisplay()}**`,
            `${STATUS_EMOJIS.playtime} Connected: ${formatAdminPanelConnectedSince()}`
          ].join('\n'),
          inline: false
        },
        {
          name: '7-Day TPS',
          value: formatDailyTpsAverages(dailyTps),
          inline: false
        },
        {
          name: 'Recent Nearby',
          value: formatNearbySightings(nearbySightings),
          inline: false
        }
      ];

  return {
    title: `Admin Panel · ${multiAccountRegistry?.get(discordActiveAccountId)?.displayName || ADMIN_PANEL_BOT_NAME}`,
    // Discord refuses the whole embed if one field passes 1024 characters (the offline
    // status description can), so a long value is cut at a line break
    fields: fields.map(field => ({ ...field, value: clipEmbedFieldValue(field.value) })),
    color: bot?.entity ? 3447003 : shouldReconnect ? 16776960 : 8421504,
    timestamp: new Date()
  };
}

function createChatSettingsHeaderComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('whitelist_button')
        .setLabel('Manage whitelist')
        .setEmoji(STATUS_BUTTON_EMOJIS.whitelist)
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId('admin_whitelist_mode')
        .setLabel('Whitelist mode')
        .setEmoji(STATUS_BUTTON_EMOJIS.whitelist)
        .setStyle(runtimeSettings.whitelistMode ? ButtonStyle.Success : ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId('admin_panel_back')
        .setLabel('Back')
        .setEmoji(UI_BUTTON_EMOJIS.arrowLeftCurved)
        .setStyle(ButtonStyle.Secondary)
    )
  ];
}

function createAdminBackComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('admin_panel_back')
        .setLabel('Back')
        .setEmoji(UI_BUTTON_EMOJIS.arrowLeftCurved)
        .setStyle(ButtonStyle.Secondary)
    )
  ];
}

function createChildAdminComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('growing_child_toggle')
        .setLabel(growingChild?.getStatus().enabled ? 'Disable child' : 'Enable child')
        .setEmoji(UI_BUTTON_EMOJIS.redstone)
        .setStyle(growingChild?.getStatus().enabled ? ButtonStyle.Danger : ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId('growing_child_say')
        .setLabel('Say')
        .setEmoji(UI_BUTTON_EMOJIS.cat)
        .setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId('admin_gemini_toggle')
        .setLabel('Gemini')
        .setEmoji(UI_BUTTON_EMOJIS.enchantingTable)
        .setStyle(runtimeSettings.geminiEnabled ? ButtonStyle.Success : ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId('admin_child_public_toggle')
        .setLabel('Public chat')
        .setEmoji(UI_BUTTON_EMOJIS.cat)
        .setStyle(runtimeSettings.childPublicSpeech ? ButtonStyle.Success : ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId('growing_child_reset')
        .setLabel('Reset')
        .setEmoji(UI_BUTTON_EMOJIS.witherSkeletonSkull)
        .setStyle(ButtonStyle.Danger)
    ),
    ...createAdminBackComponents()
  ];
}

function buildAdminChildPayload() {
  return {
    embeds: [buildGrowingChildStatusEmbed(
      growingChild.getStatus(),
      `Gemini: ${runtimeSettings.geminiEnabled ? 'On' : 'Off'} · Public chat: ${runtimeSettings.childPublicSpeech ? 'On' : 'Off'}`
    )],
    components: createChildAdminComponents()
  };
}

function createStatusButtons() {
  return createServerStatusButtons();
}

function isAdminPanelCustomId(customId = '') {
  return customId === 'pause_resume_button' ||
    customId === 'drop_button' ||
    customId === 'whitelist_button' ||
    customId === 'chat_setting_button' ||
    customId === 'obsidian_farm_button' ||
    customId === 'follow_button' ||
    customId === 'follow_stop' ||
    customId === 'admin_panel_back' ||
    customId === 'admin_whitelist_mode' ||
    customId === 'admin_gemini_toggle' ||
    customId === 'admin_child_public_toggle' ||
    customId === 'admin_child_status' ||
    customId.startsWith('whitelist_page_');
}

function isAdminPanelSelectCustomId(customId = '') {
  return customId === 'admin_account_select' ||
    customId === 'admin_danger_radius_select' ||
    customId === 'admin_message_cooldown_select' ||
    customId === 'follow_select';
}

// Function to update server status message
async function updateStatusMessage() {
  if (!statusMessage) {
    await ensureStatusMessage();
    if (!statusMessage) return;
  }
  
  // Prevent concurrent updates
  if (isUpdatingStatus) return;
  isUpdatingStatus = true;
  
  try {
    try {
      updateDiscordPresence();
    } catch (presenceErr) {
      console.error('[Discord] Failed to update presence:', presenceErr.message);
    }
    await refreshWheatMagnatePlaytimeDisplay();
    await refreshAggregateObsidianStatus();
    await refreshServerStatusHiddenPlayers();

    // Allow status updates even if bot is not connected to show offline state
    const description = `${getStatusDescription()}\n\n${getLastBotPublicChatStatusLine()}`;

    await statusMessage.edit({
      embeds: [{
        title: getServerStatusTitle(),
        description,
        color: bot?.entity ? 65280 : 16711680,
        timestamp: new Date(),
        footer: getServerStatusFooter()
      }],
      components: createStatusButtons()
    });
  } catch (e) {
    // Handle specific Discord API errors
    if (e.code === 10008 || e.message.includes('Unknown Message')) {
      console.error('[Discord] Status message was deleted, recreating...');
      statusMessage = null;
      try {
        await ensureStatusMessage();
      } catch (err) {
        console.error('[Discord] Failed to recreate status message:', err.message);
      }
    } else if (e.code === 50013) {
      console.error('[Discord] Missing permissions to edit status message');
    } else if (e.status === 429) {
      // Rate limited - will retry on next interval
    } else {
      console.error('[Discord] Failed to update status:', e.message);
    }
  } finally {
    isUpdatingStatus = false;
  }
}

// The site's "Account enabled" checkbox. Without a database there is no
// checkbox, so the primary account keeps its legacy always-on behaviour.
async function isDefaultAccountEnabled() {
  if (!pool) return true;
  const result = await pool.query('SELECT enabled FROM bot_accounts WHERE id=$1::uuid AND deleted_at IS NULL', [DEFAULT_ACCOUNT_ID]);
  return result.rows[0]?.enabled !== false;
}

const DISABLED_ACCOUNT_MESSAGE = 'Account enabled is off on the site; turn it on (Start) to connect.';

function refuseDisabledDefaultAccountConnection() {
  shouldReconnect = false;
  clearReconnectTimer();
  clearResumeTimer();
  setDisconnectReason('Account disabled on the site');
  console.log('[Bot] Connection attempt skipped: the primary account is disabled on the site.');
  updateStatusMessage().catch(() => {});
}

async function assertDefaultAccountEnabled() {
  if (!(await isDefaultAccountEnabled())) throw new Error(DISABLED_ACCOUNT_MESSAGE);
}

function createBot() {
  clearReconnectTimer();

  // Stop is authoritative. A late timer, event handler, or startup continuation
  // must never recreate the primary connection after reconnect was disabled.
  if (!shouldReconnect) {
    console.log('[Bot] Connection attempt skipped: the primary account is stopped.');
    return;
  }

  // Never replace a live/connecting instance. Late events from the old instance
  // could otherwise clear the new global reference and leave an orphaned socket.
  if (bot) {
    console.log('[Bot] Connection attempt skipped: a bot instance already exists.');
    return;
  }

  // The site's "Account enabled" checkbox is authoritative for every path
  // (startup, reconnect timers, resume/restart commands, Discord buttons).
  // Re-read it before each connection; a granted slot was already checked.
  if (pool && !primaryEnabledChecked && !primaryConnectionSlotGranted) {
    if (primaryEnabledCheckPending) return;
    primaryEnabledCheckPending = true;
    isDefaultAccountEnabled().then(enabled => {
      primaryEnabledCheckPending = false;
      if (!enabled) {
        refuseDisabledDefaultAccountConnection();
        return;
      }
      primaryEnabledChecked = true;
      try {
        createBot();
      } finally {
        primaryEnabledChecked = false;
      }
    }, error => {
      primaryEnabledCheckPending = false;
      console.error('[Bot] Could not read the primary account state:', error?.message || error);
      if (shouldReconnect && !bot) scheduleReconnect(30_000, '[Bot] Retrying the primary account state check in 30s.');
    });
    return;
  }

  // Once managed accounts exist, the primary account waits for the same
  // connection slot so no two accounts start a handshake within
  // BOT_START_DELAY_MS of each other (servers silently drop bursts, which
  // surfaces as connect ETIMEDOUT). Before the manager exists (first boot)
  // the primary connects immediately and secondaries wait for it instead.
  if (multiBotManager && !primaryConnectionSlotGranted) {
    if (primaryConnectionQueued) return;
    primaryConnectionQueued = true;
    reconnectTimestamp = 0;
    multiBotManager.withConnectionSlot(() => {
      primaryConnectionQueued = false;
      primaryConnectionSlotGranted = true;
      try {
        createBot();
      } finally {
        primaryConnectionSlotGranted = false;
      }
    }).catch(error => {
      primaryConnectionQueued = false;
      console.error('[Bot] Queued primary connection failed:', error?.message || error);
    });
    return;
  }

  recordSystemLog({
    level: 'info',
    category: 'minecraft',
    message: 'Starting Minecraft connection.'
  }).catch(() => {});
  multiBotManager?.noteExternalConnectionStart();
  try {
    bot = createMinecraftBot(config);
    attachPrimaryBot(bot, 'connecting');
  } catch (err) {
    bot = null;
    detachPrimaryBot('offline');
    console.log(`[x] Failed to create Minecraft connection: ${err.message}`);
    recordSystemLog({
      level: 'error',
      category: 'minecraft',
      message: 'Failed to create Minecraft connection.',
      details: { error: err.message }
    }).catch(() => {});
    if (shouldReconnect) scheduleReconnect(RECONNECT_INTERVAL_MS);
    return;
  }
  const createdBot = bot;
  let fireEmergencyTriggered = false;
  let connectionFinalized = false;
  let reachedLogin = false;
  let lastConnectionError = null;
  const connectionWatchdog = setTimeout(() => {
    if (connectionFinalized || createdBot.entity) return;
    console.log('[x] Minecraft connection attempt timed out before spawn.');
    recordSystemLog({
      level: 'warn',
      category: 'minecraft',
      message: 'Minecraft connection attempt timed out before spawn.'
    }).catch(() => {});
    finalizeConnectionLoss('Connection attempt timed out');
  }, MINECRAFT_CONNECT_TIMEOUT_MS + 5_000);
  bot.loadPlugin(pathfinder);

  function finalizeConnectionLoss(reason) {
    if (connectionFinalized) return;
    connectionFinalized = true;
    clearTimeout(connectionWatchdog);
    if (bot !== createdBot) return;

    clearIntervals();
    followFeature.stop();
    farm.suspend();
    killAura.detachBot();
    stoneMiner.detachBot();
    trader.detachBot();
    bot = null;
    detachPrimaryBot(shouldReconnect ? 'reconnecting' : 'offline');
    safelyCloseMinecraftBot(createdBot, reason);
    setDisconnectReason(buildDisconnectReason(reason, 'Connection lost'));
    const normalizedReason = normalizeStatusReason(reason);
    const intentionalProcessShutdown = multiAccountShuttingDown || normalizedReason === 'Process shutdown';
    if (!intentionalProcessShutdown) {
      reportConnectionLoss('bot_disconnected', {
        key: 'minecraft', title: 'Bot disconnected',
        message: buildDisconnectReason(reason, 'Connection lost'),
        metadata: { reason: normalizedReason || null }
      });
    } else {
      console.log('[Notification] bot_disconnected suppressed for intentional process shutdown.');
    }

    if (shouldReconnect) {
      scheduleReconnect(
        RECONNECT_INTERVAL_MS,
        `[!] Connection failed. Trying again in ${RECONNECT_INTERVAL_MS / 1000} seconds...`
      );
    } else if (!resumeTimer) {
      clearReconnectTimer();
    }
    updateStatusMessage().catch(() => {});
  }

  function emergencyExitOnFire() {
    if (fireEmergencyTriggered || bot !== createdBot) return;
    fireEmergencyTriggered = true;
    shouldReconnect = false;
    followFeature.stop();
    farm.suspend();
    killAura.setEnabled(false);
    obsidianStats.desiredEnabled = false;
    setDisconnectReason('Emergency exit: bot caught fire');
    try { createdBot.quit('Emergency exit: on fire'); } catch (_) {}
    setObsidianFarmDesiredEnabled(false).catch(() => {});
    persistKillAuraState(DEFAULT_ACCOUNT_ID, {
      desiredEnabled: false,
      selectedMobs: killAura.getStatus().targets
    }).catch(() => {});
    sendOwnerDM(
      'Emergency fire exit',
      'The bot detected that it was on fire and disconnected immediately. Auto-reconnect and farm auto-resume were disabled.',
      16711680
    ).catch(() => {});
  }

  function checkBotFireState(entity = createdBot.entity) {
    if (!entity || entity.id !== createdBot.entity?.id) return;
    const sharedFlags = Number(entity.metadata?.[0]) || 0;
    if ((sharedFlags & 0x01) !== 0) emergencyExitOnFire();
  }

  bot.on('entityUpdate', checkBotFireState);
  watchFoodDepletion(createdBot, protectPrimaryFromHunger);

  bot.on('login', async () => {
    reachedLogin = true;
    if (bot && bot.username) {
      console.log(`[+] Logged in as ${bot.username}`);
    }
    await recordSystemLog({
      level: 'info',
      category: 'minecraft',
      message: `Minecraft login as ${bot?.username || 'unknown'}.`
    });
    securityDisconnectTriggered = false;
    startTime = Date.now();
    lastCommandUser = null; // Reset after use
    lastDisconnectReason = null;
  });

  bot.on('spawn', async () => {
    attachPrimaryBot(createdBot, 'online');
    if (bot === createdBot && bot.username && bot.username.toLowerCase() !== String(config.username).toLowerCase()) {
      const previousUsername = config.username;
      const duplicate = pool
        ? await pool.query(`SELECT id,display_name FROM bot_accounts WHERE id<>$1::uuid AND deleted_at IS NULL AND LOWER(username)=LOWER($2) LIMIT 1`,[DEFAULT_ACCOUNT_ID,bot.username]).catch(()=>({rows:[]}))
        : { rows:[] };
      if (duplicate?.rows[0]) {
        shouldReconnect = false;
        const reason = `Minecraft profile ${bot.username} is already assigned to ${duplicate.rows[0].display_name}.`;
        setDisconnectReason(reason);
        finalizeConnectionLoss(reason);
        return;
      }
      config.username = bot.username;
      if(pool) await pool.query(`UPDATE bot_accounts SET username=$2,updated_at=NOW() WHERE id=$1::uuid`,[DEFAULT_ACCOUNT_ID,bot.username]).catch(()=>{});
      await recordSystemLog({level:'audit',category:'accounts',message:`Minecraft username updated from ${previousUsername} to ${bot.username}.`,details:{accountId:DEFAULT_ACCOUNT_ID,previousUsername,username:bot.username}}).catch(()=>{});
    }
    if (bot !== createdBot) return;
    clearTimeout(connectionWatchdog);
    console.log('[Bot] Spawned.');
    setTimeout(() => {
      if (!suppressDefaultAuthCachePersist) authCacheStore.persist(DEFAULT_ACCOUNT_ID,config.profilesFolder).catch(error => console.error('[Accounts] Default auth-cache persistence failed:',error.message));
    },1000);
    reconnectAttemptTimes.length = 0;
    const firstSpawnOfProcess = !lastPrimarySpawnAt;
    lastPrimarySpawnAt = Date.now();
    recordFarmAnnotation('bot_reconnected', 'Bot reconnected').catch(() => {});
    // One message for the recovery: "Connection restored" already says the
    // bot is back, so a separate "Bot reconnected" is sent only when the
    // disconnect alert is turned off, and never for the start of a process
    reportNotification('bot_disconnected', {
      key: 'minecraft', resolved: true, title: 'Bot connection restored',
      message: 'The Minecraft bot connected and spawned successfully.'
    }).then(result => {
      if (result?.reason !== 'disabled' || firstSpawnOfProcess) return;
      reportNotification('bot_reconnected', {
        key: 'minecraft', transient: true, systemLog: false, title: 'Bot reconnected',
        message: 'The Minecraft bot connected and spawned successfully.'
      });
    });
    reportNotification('bot_kicked', { key: 'minecraft', resolved: true, silent: true });
    reportNotification('unauthorized_player_nearby', {
      key: 'minecraft', resolved: true, title: 'Safety alert cleared',
      message: 'The bot reconnected after the nearby-player alert was handled.'
    });
    reportNotification('repeated_reconnects', {
      key: 'minecraft', resolved: true, title: 'Reconnect loop resolved',
      message: 'The bot connected successfully.'
    });
    await recordSystemLog({
      level: 'info',
      category: 'minecraft',
      message: 'Minecraft bot spawned.'
    });
    if (bot !== createdBot) return;
    reconnectTimestamp = 0; // Reset reconnect countdown when bot spawns
    clearIntervals();
    startFoodMonitor();
    startNearbyPlayerScanner();
    startRestartProtectionMonitor();
    startObsidianFarmWatchdog();
    startObsidianSupplySnapshotWriter();
    killAura.attachBot(createdBot);
    stoneMiner.attachBot(createdBot);
    if (!obsidianStats.desiredEnabled) stoneMiner.onSpawn(createdBot);
    trader.attachBot(createdBot);
    if (!obsidianStats.desiredEnabled) trader.onSpawn(createdBot);
    primarySpawnedAt = Date.now();
    refreshObserver();
    scheduleQueuedSiteWhispersForOnlinePlayers().catch(err => {
      console.error('[Site Whisper] Failed to schedule queued whispers after spawn:', err.message);
    });

    if (obsidianStats.desiredEnabled) {
      const { dateKey, hour, minute } = getKyivDateParts();
      if (isPostRestartStartupWindow({ hour, minute })) restartProtectionDateKey = dateKey;
      await new Promise(resolve => setTimeout(resolve, 1000));
      ensureObsidianFarmRunning(createdBot).catch(err => {
        console.error('[Obsidian] Farm resume retry loop failed:', err.message);
      });
    }


    // Reuse or create single persistent status message after spawn
    if (DISCORD_CHANNEL_ID && discordClient && discordClient.isReady()) {
      setTimeout(async () => {
        await ensureStatusMessage();
        if (statusMessage) {
          try {
            await updateStatusMessage();
          } catch (e) {
            console.error('[Discord] Failed to refresh status message after spawn:', e.message);
          }
        }
      }, 2000);
    }
  });

  bot.on('physicsTick', checkBotFireState);


  bot.on('end', (reason) => {
    if (!suppressDefaultAuthCachePersist) authCacheStore.persist(DEFAULT_ACCOUNT_ID,config.profilesFolder).catch(error => console.error('[Accounts] Default auth-cache persistence failed:',error.message));
    recordFarmAnnotation('bot_disconnected', 'Bot disconnected', { reason: normalizeStatusReason(reason) }).catch(() => {});
    const reasonStr = chatComponentToString(reason);
    const disconnectReason = reasonStr === 'keepAliveError' && lastConnectionError
      ? `Keep-alive timeout: ${lastConnectionError}`
      : reasonStr;
    recordSystemLog({
      level: 'warn',
      category: 'minecraft',
      message: 'Minecraft bot disconnected.',
      details: { reason: disconnectReason || null }
    }).catch(() => {});
    if (primarySpawnedAt) {
      primarySpawnedAt = null;
      refreshObserver({ gone: createdBot });
    }
    const now = new Date();
    const kyivTime = new Date(now.toLocaleString('en-US', { timeZone: 'Europe/Kyiv' }));
    const hour = kyivTime.getHours();
    const minute = kyivTime.getMinutes();
    const isRestartTime = hour === 9 && minute >= 0 && minute <= 30;

    const fallback = isRestartTime ? 'Server restart/reload in progress' : 'Connection lost';
    finalizeConnectionLoss(disconnectReason && disconnectReason !== 'socketClosed' ? disconnectReason : fallback);
  });

  bot.on('error', (err) => {
    lastConnectionError = err.message || String(err);
    console.log(`[x] Error: ${err.message}`);
    recordSystemLog({
      level: 'error',
      category: 'minecraft',
      message: 'Minecraft bot error.',
      details: { error: err.message }
    }).catch(() => {});
    if (!reachedLogin || !createdBot.entity) {
      finalizeConnectionLoss(err.message || 'Connection error');
    }
  });

  bot.on('kicked', (reason) => {
    recordFarmAnnotation('bot_disconnected', 'Bot kicked', { reason: normalizeStatusReason(reason), kicked: true }).catch(() => {});
    const reasonText = chatComponentToString(reason);
    console.log(`[!] Kicked: ${reasonText}`);
    reportConnectionLoss('bot_kicked', {
      key: 'minecraft', title: 'Bot was kicked',
      message: reasonText || 'The Minecraft server kicked the bot.',
      metadata: { reason: reasonText || null }
    });
    recordSystemLog({
      level: 'warn',
      category: 'minecraft',
      message: 'Minecraft bot was kicked.',
      details: { reason: reasonText || null }
    }).catch(() => {});
    if (reasonText && reasonText.trim() !== '') {
      setDisconnectReason(reasonText);
    }
    
    // Keep reconnecting after generic kicks so persistent jobs can resume.
    if (reasonText === 'You have been disconnected from the server.') {
      console.log('[!] Generic kick detected. Reconnect remains enabled.');
    }
  });

  bot.on('death', () => {
    console.log('[Bot] Died.');
    recordSystemLog({
      level: 'warn',
      category: 'minecraft',
      message: 'Minecraft bot died.'
    }).catch(() => {});
    sendDiscordNotification('Bot died. :skull:', 16711680);
  });

  // Player joins and leaves and public chat go to the server observer
  // (attachObserverListeners); WheatMagnate's own whispers stay here
  bot.on('whisper', async (username, message, translate, jsonMsg, matches) => {
    debugLog(`[Whisper] ⭐ EVENT FIRED for ${username}: "${message}"`);

    let cleanedWhisper = message
      .replace(/§[0-9a-fk-or]/gi, '')
      .replace(/[\u0000-\u0008\u000B-\u000C\u000E-\u001F\u007F]/g, '')
      .trim();
    cleanedWhisper = cleanMinecraftChatMessage(cleanedWhisper);

    debugLog(`[Whisper] Cleaned: "${cleanedWhisper}"`);

    const whisperUsernameKey = String(username || '').toLowerCase();
    if (isIgnoredChatPlayer(username)) {
      siteWhisperTargets.delete(whisperUsernameKey);
      debugLog(`[Whisper] Suppressed private message from ignored player ${username}.`);
      return;
    }

    if (await pearlLoaderFeature?.handlePrimaryWhisper(username, cleanedWhisper)) return;
    whisperReplyAccounts.set(whisperUsernameKey, DEFAULT_ACCOUNT_ID);

    const whisperKey = `WHISPER:${username}:${cleanedWhisper}`;
    recentWhispers.set(whisperKey, Date.now());
    recentWhispers.set(`WHISPER:${String(username).toLowerCase()}:${cleanedWhisper}`, Date.now());
    debugLog(`[Whisper] MARKED whisper key: ${whisperKey}`);

    // Cancel any pending public chat send for this message
    const pendingKey = `CHAT:${String(username).toLowerCase()}:${cleanedWhisper}`;
    if (cancelPendingGameChat(username, cleanedWhisper)) {
      debugLog(`[Whisper] 🛑 Canceled pending chat forward for: ${pendingKey}`);
    }

    // Cleanup old whisper marks
    for (const [k, ts] of recentWhispers.entries()) {
      if (k.startsWith('WHISPER:') && Date.now() - ts > WHISPER_MARK_TTL_MS) {
        recentWhispers.delete(k);
      }
    }

    const siteWhisperKey = whisperUsernameKey;
    for (const [target, state] of siteWhisperTargets.entries()) {
      const timestamp = typeof state === 'object' ? state.timestamp : state;
      if (Date.now() - timestamp > SITE_WHISPER_TTL_MS) siteWhisperTargets.delete(target);
    }
    const siteWhisperState = siteWhisperTargets.get(siteWhisperKey);
    const hasActiveSiteDialog = siteWhisperTargets.has(siteWhisperKey);
    const siteUsername = typeof siteWhisperState === 'object' && siteWhisperState.siteUsername
      ? siteWhisperState.siteUsername
      : DEFAULT_SITE_WHISPER_USERNAME;
    recordSiteWhisperMessage(username, 'incoming', cleanedWhisper, siteUsername).catch(() => {});

    debugLog(`[Whisper] Calling sendWhisperToDiscord...`);
    if (hasActiveSiteDialog) {
      removeWhisperClaimPrompt(username).catch(() => {});
      siteWhisperTargets.set(siteWhisperKey, {
        timestamp: Date.now(),
        siteUsername
      });
      debugLog(`[Whisper] Routed ${username} reply to site dialog only.`);
      return;
    }
    sendWhisperToDiscord(username, cleanedWhisper);
  });


}


// Listeners of the server observer: they go on whichever bot watches the
// server (see refreshObserver) and come off it when the watch moves on.
function attachObserverListeners(target) {
  const listeners = [];
  const on = (event, handler) => {
    target.on(event, handler);
    listeners.push([event, handler]);
  };

  on('time', () => {
    if (observerBot !== target) return;
    tpsTracker.observeWorldAge(target.time?.age);
    gameTimePushMonitor.observe(target.time?.time, {
      daylightCycle: target.time?.doDaylightCycle !== false
    });
  });

  // Track player joins and leaves
  on('playerJoined', async (player) => {
    if (player.username && observerBot === target) {
      refreshDialogsOnPresenceChange(player.username);
      deliverQueuedWhispersSoon(player.username);
    }
    if (player.username && player.username.toLowerCase() !== primaryUsernameKey()) {
      if (!lastObservedOnlinePlayerKeys) lastObservedOnlinePlayerKeys = new Map();
      lastObservedOnlinePlayerKeys.set(player.username.toLowerCase(), player.username);
      const activityResult = await updatePlayerActivity(player.username, true, {
        recordEvent: playerActivityJoinEventsReady,
        resetSession: !playerActivityJoinEventsReady,
        uuid: player.uuid
      });
      if (activityResult?.created) playerInfoFirstJoinCheck?.enqueue(player.username);
      playerInfoFirstJoinCheck?.playerJoined(player.username);
      // A real join (not the startup player list) seen by the observer
      if (playerActivityJoinEventsReady && observerBot === target) {
        const joinedUsername = player.username;
        setTimeout(() => {
          pearlLoaderFeature?.remindEmptyChamber(joinedUsername)
            .catch(error => console.error(`[PearlLoader] Empty-chamber reminder for ${joinedUsername} failed:`, error.message));
        }, PEARL_EMPTY_REMINDER_DELAY_MS).unref?.();
      }
      schedulePlayerSkinHistoryRefresh(player);
      await scheduleQueuedSiteWhispersForPlayer(player.username);
    }
    // The awaits above can outlive this connection. A snapshot taken after the
    // disconnect flush would restart timers and count the offline gap as PT.
    if (player.username && observerBot === target) {
      const onlineUsernames = getOnlinePlayerUsernames();
      if (!onlineUsernames.some(username => username.toLowerCase() === player.username.toLowerCase())) {
        onlineUsernames.push(player.username);
      }
      await syncWhitelistPlaytime(onlineUsernames);
    }
  });

  on('playerLeft', async (player) => {
    if (player.username && observerBot === target) refreshDialogsOnPresenceChange(player.username);
    if (player.username && player.username.toLowerCase() !== primaryUsernameKey()) {
      lastObservedOnlinePlayerKeys?.delete(player.username.toLowerCase());
      await updatePlayerActivity(player.username, false, { uuid: player.uuid });
      playerInfoFirstJoinCheck?.playerLeft(player.username);
    }
    if (player.username && observerBot === target) {
      const onlineUsernames = getOnlinePlayerUsernames().filter(
        username => username.toLowerCase() !== player.username.toLowerCase()
      );
      await syncWhitelistPlaytime(onlineUsernames);
    }
  });

  // ------- CHAT COMMANDS -------
  const handleMinecraftPlayerChat = async (username, message, translate, jsonMessage, context = {}) => {
    const source = context?.source || 'mineflayer-chat';
    if (jsonMessage && (
      handledGreenChatComponents.has(jsonMessage) ||
      handledPrivateChatComponents.has(jsonMessage) ||
      isPrivateMinecraftChatComponent(jsonMessage, {
        recipientUsernames: target.username ? [target.username] : []
      })
    )) {
      handledPrivateChatComponents.mark(jsonMessage);
      return false;
    }
    if (isPrivateMinecraftChatLine(`${username} > ${message}`)) {
      return false;
    }
    const observedUsername = username;
    const observedMessage = message;
    if (!context?.trustedEnvelope) {
      ({ username, message } = resolvePublicChatEnvelope(username, message, jsonMessage));
    }
    if (isMinecraftSystemUsername(username)) {
      scheduleGameChatForward('SERVER', message, source);
      return;
    }
    playerInfoFirstJoinCheck?.observePlayerMessage(username);
    playerInfoObservation.observe(observedUsername, observedMessage);

    const wmMatch = message.match(/^!wm(?:\s+([\s\S]*))?$/i);
    if (wmMatch) {
      // Minecraft exposes the same line through chat, message, and messagestr.
      // Route commands through the shared forwarder so the raw events cannot
      // persist and mirror a second copy of the command.
      await scheduleGameChatForward(username, message, source, { waitForDelivery: true });
      await handleWmCommand(username, wmMatch[1] || '');
      return;
    }

    if (username.toLowerCase() === 'theonlyslash' && /^!(?:pt|playtime)$/i.test(message.trim())) {
      const playtime = await getEffectivePlayerPlaytime(username);
      if (playtime.error) {
        sendServerChat(`Playtime unavailable for ${username}: ${playtime.error}`);
      } else {
        sendServerChat(`${username}: ${formatPlaytime(playtime.totalSeconds)}`);
      }
      return;
    }

    if (
      username.toLowerCase() !== String(target.username || '').toLowerCase() &&
      !message.startsWith('!') &&
      !message.startsWith('/')
    ) {
      growingChild?.learn({
        source: 'minecraft',
        authorId: username.toLowerCase(),
        authorName: username,
        channelId: 'minecraft_public_chat',
        channelName: 'Minecraft public chat',
        text: message,
        addressed: /\b(?:wheatmagnate|magnate|child|ребенок|ребёнок)\b/iu.test(message) ||
          /(?:^|\s)бот(?:\s|$|[?!.,])/iu.test(message)
      });
    }

    // Handle commands from bdiev_
    if (username === 'bdiev_') {
      if (message === '!restart') {
        console.log(`[Command] restart by ${username}`);
        lastCommandUser = `${username} (in-game)`;
        setDisconnectReason(`Restart requested by ${lastCommandUser}`);
        bot?.quit('Restart command');
        return;
      }

      if (message === '!pause') {
        console.log('[Command] pause 10m');
        lastCommandUser = `${username} (in-game)`;
        shouldReconnect = false;
        clearReconnectTimer();
        setDisconnectReason(`Paused for 10m by ${lastCommandUser}`);
        bot?.quit('Pause 10m');
        scheduleResume(10 * 60 * 1000, '[Bot] Paused for 10 minutes.');
        return;
      }

      const pauseMatch = message.match(/^!pause\s+(\d+)$/);
      if (pauseMatch) {
        const minutes = parseInt(pauseMatch[1]);
        if (minutes > 0) {
          console.log(`[Command] pause ${minutes}m`);
          lastCommandUser = `${username} (in-game)`;
          shouldReconnect = false;
          clearReconnectTimer();
          clearResumeTimer();
          setDisconnectReason(`Paused for ${minutes}m by ${lastCommandUser}`);
          bot?.quit(`Paused ${minutes}m`);
          scheduleResume(minutes * 60 * 1000, `[Bot] Paused for ${minutes} minutes.`);
        }
        return;
      }

      const allowMatch = message.match(/^!allow\s+(\w+)$/);
      if (allowMatch) {
        const targetUsername = allowMatch[1];
        (async () => {
          try {
            if (!pool) {
              console.log('[DB] ❌ Database operation attempted but pool not available');
              sendDiscordNotification('Database not configured.', 16711680);
              return;
            }
            await addUsernameToWhitelist(targetUsername, username);
            console.log(`[Command] Added ${targetUsername} to whitelist by ${username}`);
            sendDiscordNotification(`${STATUS_EMOJIS.connected} Added ${targetUsername} to whitelist. Requested by ${username} (in-game)`, 65280);
          } catch (err) {
            console.error('[Command] Allow error:', err.message);
            sendDiscordNotification(`Failed to add ${targetUsername} to whitelist: \`${err.message}\``, 16711680);
          }
        })();
        return;
      }

      const ignoreMatch = message.match(/^!ignore\s+(\w+)$/);
      if (ignoreMatch) {
        const targetUsername = ignoreMatch[1];
        if (!pool) {
          console.log('[DB] ❌ Database operation attempted but pool not available');
          sendDiscordNotification('Database not configured.', 16711680);
          return;
        }
        (async () => {
          try {
            await addIgnoredPlayer(targetUsername, username);
            // Reload ignored
            ignoredChatUsernames = await loadIgnoredChatUsernames();
            console.log(`[Command] Added ${targetUsername} to ignore list by ${username}`);
            sendDiscordNotification(`${STATUS_EMOJIS.connected} Added ${targetUsername} to ignore list. Requested by ${username} (in-game)`, 65280);
          } catch (err) {
            console.error('[Command] Ignore error:', err.message);
            sendDiscordNotification(`Failed to add ${targetUsername} to ignore list: \`${err.message}\``, 16711680);
          }
        })();
        return;
      }

      const unignoreMatch = message.match(/^!unignore\s+(\w+)$/);
      if (unignoreMatch) {
        const targetUsername = unignoreMatch[1];
        if (!pool) {
          console.log('[DB] ❌ Database operation attempted but pool not available');
          sendDiscordNotification('Database not configured.', 16711680);
          return;
        }
        (async () => {
          try {
            const result = await removeIgnoredPlayer(targetUsername);
            if (result.rowCount > 0) {
              // Reload ignored
              ignoredChatUsernames = await loadIgnoredChatUsernames();
              console.log(`[Command] Removed ${targetUsername} from ignore list by ${username}`);
              sendDiscordNotification(`${STATUS_EMOJIS.connected} Removed ${targetUsername} from ignore list. Requested by ${username} (in-game)`, 65280);
            } else {
              sendDiscordNotification(`${targetUsername} is not in ignore list.`, 16776960);
            }
          } catch (err) {
            console.error('[Command] Unignore error:', err.message);
            sendDiscordNotification(`Failed to remove ${targetUsername} from ignore list: \`${err.message}\``, 16711680);
          }
        })();
        return;
      }
    }

    // Do NOT infer deaths from chat messages. We only notify on the bot's own death
    // via the dedicated bot death event handler.

    scheduleGameChatForward(username, message, source, { senderUuid: context?.senderUuid });
  };

  on('chat', handleMinecraftPlayerChat);

  on('message', (message, position, senderUuid) => {
    const text = chatComponentToString(message);
    if (isPrivateMinecraftChatComponent(message, {
      recipientUsernames: target.username ? [target.username] : []
    })) {
      handledPrivateChatComponents.mark(message);
      return;
    }

    const componentChat = analyzeMinecraftChatComponent(message, {
          knownUsernames: getOnlinePlayerUsernames(),
          senderUsername: getOnlinePlayerUsernameByUuid(senderUuid),
          position
    });
    const hasPlayerSender = Boolean(senderUuid) && !/^0{8}-?0{4}-?0{4}-?0{4}-?0{12}$/.test(String(senderUuid));
    if (!componentChat.isGreenChat && !hasPlayerSender) handleTpsChatResponse(text);
    if (componentChat.isGreenChat) {
      handledGreenChatComponents.mark(message);
      if (componentChat.isPlayerChat) {
        handleMinecraftPlayerChat(
          componentChat.username,
          componentChat.message,
          message?.translate,
          null,
          { source: 'mineflayer-message-greenchat', trustedEnvelope: true, senderUuid }
        ).catch(error => console.error('[Chat] Failed to process GreenChat:', error.message));
      }
      // Never pass an unmatched green component to the permissive text parser:
      // green announcements and plugin labels are not player messages.
      return;
    }

    forwardRawPublicChatText(text, 'mineflayer-message-legacy', position);
  });

  on('messagestr', (message, position, originalMessage) => {
    if (originalMessage && (
      handledGreenChatComponents.has(originalMessage) ||
      handledPrivateChatComponents.has(originalMessage) ||
      isPrivateMinecraftChatComponent(originalMessage, {
        recipientUsernames: target.username ? [target.username] : []
      })
    )) {
      return;
    }
    if (isPrivateMinecraftChatLine(message)) return;
    forwardRawPublicChatText(message, 'mineflayer-messagestr-legacy', position);
  });

  return () => {
    for (const [event, handler] of listeners) target.removeListener?.(event, handler);
  };
}

// -------------- INTERVALS MANAGEMENT --------------
function clearIntervals() {
  if (foodMonitorInterval) {
    clearInterval(foodMonitorInterval);
    foodMonitorInterval = null;
  }
  if (playerScannerInterval) {
    clearInterval(playerScannerInterval);
    playerScannerInterval = null;
  }
  if (restartProtectionInterval) {
    clearInterval(restartProtectionInterval);
    restartProtectionInterval = null;
  }
  if (obsidianFarmWatchdogInterval) {
    clearInterval(obsidianFarmWatchdogInterval);
    obsidianFarmWatchdogInterval = null;
  }
  if (obsidianSupplySnapshotInterval) {
    clearInterval(obsidianSupplySnapshotInterval);
    obsidianSupplySnapshotInterval = null;
  }
  // Note: statusUpdateInterval is NOT cleared here as it's a global Discord interval
  // that should persist across bot reconnections
}

// -------------- FOOD MONITOR --------------
function protectPrimaryFromHunger(currentBot) {
  if (bot !== currentBot) return false;
  const reason = foodDisconnectReason(currentBot);
  if (!reason) return false;
  shouldReconnect = false;
  clearReconnectTimer();
  clearResumeTimer();
  setDisconnectReason(reason);
  pauseMinecraftConnection(reason);
  reportNotification('low_food', {
    key: 'inventory', title: 'Emergency food exit', message: reason,
    metadata: { food: currentBot.food, inventoryFood: Boolean(findSafeFood(currentBot)) }
  });
  return true;
}

function startFoodMonitor() {
  let lastFoodNotificationAt = 0;
  let lastFoodSignature = null;
  foodMonitorInterval = setInterval(async () => {
    const currentBot = bot;
    if (!currentBot || !Number.isFinite(currentBot.food) || protectPrimaryFromHunger(currentBot)) return;
    if (!runtimeSettings.autoEat) return;

    const foodItem = findSafeFood(currentBot);
    const hasFood = Boolean(foodItem);
    const foodSignature = `${bot.food}:${hasFood}`;
    const shouldEvaluateNotification = foodSignature !== lastFoodSignature || Date.now() - lastFoodNotificationAt >= 30_000;
    if (shouldEvaluateNotification) {
      lastFoodSignature = foodSignature;
      lastFoodNotificationAt = Date.now();
    }

    if (!hasFood) {
      if (shouldEvaluateNotification) reportNotification('low_food', {
        key: 'inventory', title: 'Low food', message: 'No food is available in the bot inventory.',
        metadata: { food: bot.food, inventoryFood: false }
      });
      return;
    }

    if (shouldEvaluateNotification) reportNotification('low_food', {
      key: 'inventory', title: 'Low food', message: `Current food level is ${bot.food}.`,
      metadata: { food: bot.food, inventoryFood: true }
    });

    if (currentBot.food < 18 && !currentBot._isEating) {
      currentBot._isEating = true;
      try {
        await eatFood(currentBot, foodItem);
      } finally {
        currentBot._isEating = false;
      }
    }
  }, 1000);
}

async function eatFood(currentBot, foodItem) {
  try {
    console.log(`[Bot] Eating ${foodItem.name} (food: ${currentBot.food})`);
    await currentBot.equip(foodItem, 'hand');
    if (bot !== currentBot || currentBot.food >= 20) return;
    await currentBot.consume();
    console.log('[Bot] Ate.');
  } catch (err) {
    if (bot !== currentBot) return;
    console.error('[Bot] Eat error:', err.message);
    sendDiscordNotification(`Eating ${foodItem.name} failed: \`${err.message}\``, 16711680);
  }
}

// -------------- PLAYER SCANNER  --------------
function startNearbyPlayerScanner() {
  playerScannerInterval = setInterval(() => {
    if (!bot || !bot.entity) return;

    for (const entity of Object.values(bot.entities)) {
      if (!entity || entity.type !== 'player') continue;
      if (!entity.username || entity.username === bot.username) continue;
      if (!entity.position || !bot.entity.position) continue;
      const distance = bot.entity.position.distanceTo(entity.position);
      if (distance <= runtimeSettings.dangerRadius) {
        recordNearbyPlayerSighting(entity.username, distance).catch(() => {});
      }
      if (!runtimeSettings.whitelistMode) continue;
      if (isWhitelistedPlayer(entity.username, entity.uuid || getOnlinePlayerUuid(entity.username))) continue; // Ignore whitelisted players
      // Non-whitelisted player
      if (distance <= runtimeSettings.dangerRadius) {
        disconnectForNonWhitelistedPlayer(entity, distance);
        return; // Stop scanning after disconnect
      }
    }
  }, 1000);
}


if (String(process.env.DISABLE_BOT).toLowerCase() === 'true') {
  console.log(`Bot disabled by env. DISABLE_BOT=${process.env.DISABLE_BOT}`);
  recordSystemLog({
    level: 'warn',
    category: 'bot',
    message: `Bot disabled by env. DISABLE_BOT=${process.env.DISABLE_BOT}`
  }).catch(() => {});
  process.exit(0);
}

// Handle uncaught exceptions to prevent crashes
process.on('uncaughtException', (err) => {
  console.log('Uncaught Exception:', err);
  recordSystemLog({
    level: 'error',
    category: 'bot',
    message: 'Uncaught exception.',
    details: { error: err.message, stack: err.stack }
  }).catch(() => {});
  sendDiscordNotification(`Uncaught exception: \`${err.message}\``, 16711680);
  if (bot) {
    try { bot.quit(); } catch {}
  }
  if (shouldReconnect) {
    setTimeout(() => {
      if (!bot && shouldReconnect) createBot();
    }, 5000);
  }
});

process.on('unhandledRejection', (reason) => {
  console.log('Unhandled Rejection:', reason);
  recordSystemLog({
    level: 'error',
    category: 'bot',
    message: 'Unhandled rejection.',
    details: { reason: reason?.message || String(reason), stack: reason?.stack || null }
  }).catch(() => {});
  sendDiscordNotification(`Unhandled rejection: \`${reason}\``, 16711680);
});

// Discord bot commands
if (DISCORD_BOT_TOKEN && DISCORD_CHANNEL_ID) {
  discordClient.on('interactionCreate', async (interaction) => {
    // Interaction logs reduced to minimize noise

    // A button handler is about to redraw this message, so the auto-updater
    // must not assume the message still shows its last edit.
    if (interaction.message?.id) {
      const statsUpdater = obsidianStatsUpdaters.get(interaction.channelId);
      if (statsUpdater?.messageId === interaction.message.id) statsUpdater.lastSignature = null;
      if (adminPanelMessage?.id === interaction.message.id) adminPanelLastSignature = null;
    }

    if (interaction.isChatInputCommand() && interaction.commandName === 'panel') {
      if (interaction.user.id !== DISCORD_OWNER_ID) {
        await interaction.reply({
          content: 'Only the owner can open the admin panel.',
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      await ensureAdminPanelDM();
      adminPanelView = 'main';
      stopAdminPanelObsidianStatsUpdater();
      await updateAdminPanel();
      const reply = { content: 'Admin panel sent to DM.' };
      if (interaction.guildId) reply.flags = MessageFlags.Ephemeral;
      await interaction.reply(reply);
      if (!interaction.guildId) {
        setTimeout(() => interaction.deleteReply().catch(() => {}), 2000);
      }
      return;
    }

    if (interaction.isChatInputCommand() && interaction.commandName === 'child') {
      if (interaction.user.id !== DISCORD_OWNER_ID) {
        await interaction.reply({
          content: 'Only the owner can control Growing Child AI.',
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      const action = interaction.options.getSubcommand();
      const childEnabled = growingChild?.getStatus().enabled;
      const minecraftAvailable = Boolean(bot?.entity && typeof bot.chat === 'function');
      const replyOptions = {
        content: action === 'say' && !childEnabled
          ? 'Growing Child AI is disabled. Use `/child status` and press Enable.'
          : action === 'say' && !minecraftAvailable
            ? 'Minecraft bot is offline, so the phrase was not sent.'
          : 'Done.'
      };
      if (interaction.guildId) replyOptions.flags = MessageFlags.Ephemeral;
      await interaction.reply(replyOptions);

      if (action === 'status') {
        await sendGrowingChildStatusDM();
      } else if (action === 'vocabulary') {
        await sendGrowingChildVocabularyDM();
      } else if (action === 'reset') {
        await sendGrowingChildResetPrompt();
      } else if (minecraftAvailable) {
        await growingChild?.speak('slash command');
      }

      if (!interaction.guildId) {
        setTimeout(() => interaction.deleteReply().catch(() => {}), 1000);
      }
      return;
    }

    if (interaction.isChatInputCommand() && interaction.commandName === 'playtime') {
      if (interaction.user.id !== DISCORD_OWNER_ID) {
        await interaction.reply({
          content: 'Only the owner can update playtime.',
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      const username = interaction.options.getString('player', true).trim();
      const duration = interaction.options.getString('time', true).trim();
      const totalSeconds = parsePlaytime(duration);
      if (totalSeconds === null) {
        const reply = { content: 'Invalid time. Use `192d 23h 32m` or `192 Days, 23 Hours, 32 Minutes`.' };
        if (interaction.guildId) reply.flags = MessageFlags.Ephemeral;
        await interaction.reply(reply);
        return;
      }

      const result = await setPlayerPlaytime(username, totalSeconds);
      const reply = {
        content: result.error
          ? `Failed to update playtime: ${result.error}`
          : `Updated **${result.username}** playtime to **${formatPlaytime(totalSeconds)}**.`
      };
      if (interaction.guildId) reply.flags = MessageFlags.Ephemeral;
      await interaction.reply(reply);
      return;
    }

    if (interaction.isButton() && interaction.customId.startsWith('growing_child_')) {
      if (interaction.user.id !== DISCORD_OWNER_ID) {
        await interaction.reply({
          content: 'Only the owner can control Growing Child AI.',
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      if (interaction.customId === 'growing_child_say') {
        await interaction.deferUpdate();
        const payload = await growingChild?.speak('button');
        if (!payload) {
          const status = growingChild?.getStatus();
          const minecraftAvailable = Boolean(bot?.entity && typeof bot.chat === 'function');
          const content = !status?.enabled
            ? 'Growing Child AI is disabled.'
            : !minecraftAvailable
              ? 'Minecraft bot is offline, so the phrase was not sent.'
              : 'Growing Child AI could not form a new non-repeating phrase from what it has learned yet.';
          if (adminPanelView === 'child') {
            await interaction.editReply(buildAdminChildPayload());
            return;
          }
          await interaction.followUp({
            content,
            flags: MessageFlags.Ephemeral
          });
        }
        return;
      }
      if (interaction.customId === 'growing_child_toggle') {
        const status = growingChild.toggleEnabled();
        if (adminPanelView === 'child') {
          await interaction.update(buildAdminChildPayload());
          return;
        }
        await interaction.update({
          embeds: [{
            title: 'Growing Child AI · Status',
            description: formatGrowingChildStatus(status),
            color: status.enabled ? 65280 : 8421504,
            timestamp: new Date()
          }],
          components: [createGrowingChildControls()]
        });
        return;
      }
      if (interaction.customId === 'growing_child_status') {
        const status = growingChild.getStatus();
        if (adminPanelView === 'child') {
          await interaction.update(buildAdminChildPayload());
          return;
        }
        await interaction.update({
          embeds: [buildGrowingChildStatusEmbed(status)],
          components: [createGrowingChildControls()]
        });
        return;
      }
      if (interaction.customId === 'growing_child_reset') {
        await interaction.update({
          embeds: [{
            title: 'Reset Growing Child AI?',
            description: 'This permanently deletes its vocabulary, experience, topics, members, channels and emotional state.',
            color: 16711680,
            timestamp: new Date()
          }],
          components: [createGrowingChildResetConfirmation()]
        });
        return;
      }
      if (interaction.customId === 'growing_child_reset_cancel') {
        if (adminPanelView === 'child') {
          await interaction.update(buildAdminChildPayload());
          return;
        }
        await interaction.update({
          embeds: [{
            title: 'Growing Child AI',
            description: 'Reset cancelled.',
            color: 10181046,
            timestamp: new Date()
          }],
          components: [createGrowingChildControls()]
        });
        return;
      }
      if (interaction.customId === 'growing_child_reset_confirm') {
        const status = growingChild.reset();
        if (adminPanelView === 'child') {
          await interaction.update(buildAdminChildPayload());
          return;
        }
        await interaction.update({
          embeds: [{
            title: 'Growing Child AI · Reset complete',
            description: `Level **0** · Known words **${status.knownWords}** · Experience **${status.xp} XP**`,
            color: 65280,
            timestamp: new Date()
          }],
          components: [createGrowingChildControls()]
        });
        return;
      }
    }

    if (interaction.isChatInputCommand() && interaction.commandName === 'ofstats') {
      if (interaction.user.id !== DISCORD_OWNER_ID) {
        const reply = { content: 'Only the owner can view obsidian farm statistics.' };
        if (interaction.guildId) reply.flags = MessageFlags.Ephemeral;
        await interaction.reply(reply);
        return;
      }
      if (interaction.guildId) {
        await interaction.reply({
          content: 'Use `/ofstats` in the bot DM to view private farm statistics.',
          flags: MessageFlags.Ephemeral
        });
        return;
      }
      await interaction.deferReply();
      await openObsidianStatsPanel(interaction);
      return;
    }

    if (interaction.isButton() && interaction.customId === 'delete_dm_message') {
      if (interaction.user.id !== DISCORD_OWNER_ID) {
        await interaction.reply({
          content: 'Only the owner can delete this message.',
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      await interaction.deferUpdate();
      const updater = obsidianStatsUpdaters.get(interaction.channelId);
      if (updater?.messageId === interaction.message.id) {
        stopObsidianStatsUpdater(interaction.channelId);
      }
      const temporary = temporaryInteractionMessages.get(interaction.message.id);
      if (temporary) {
        clearInterval(temporary.interval);
        clearTimeout(temporary.timeout);
        temporaryInteractionMessages.delete(interaction.message.id);
      }
      await interaction.message.delete().catch(err => {
        if (err.code !== 10008) throw err;
      });
      return;
    }

    if (interaction.isButton() && interaction.customId === 'ofstats_refresh') {
      if (interaction.user.id !== DISCORD_OWNER_ID) {
        await interaction.reply({
          content: 'Only the owner can inspect obsidian farm statistics.',
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      await interaction.deferUpdate();
      const supplies = await farm.inspectSupplies(bot);
      const updater = obsidianStatsUpdaters.get(interaction.channelId);
      if (updater && updater.messageId === interaction.message.id) {
        updater.supplies = mergeObsidianSupplies(updater.supplies, supplies);
        updater.view = 'summary';
        saveObsidianStatsUpdaters();
      } else {
        startObsidianStatsUpdater(interaction.message, supplies);
      }
      const activeUpdater = obsidianStatsUpdaters.get(interaction.channelId);
      await interaction.message.edit({
        embeds: [await buildObsidianStatsEmbed(activeUpdater?.supplies || supplies)],
        components: createObsidianStatsComponents()
      });
      return;
    }

    if (interaction.isButton() && interaction.customId === 'ofstats_logs_menu') {
      if (interaction.user.id !== DISCORD_OWNER_ID) {
        await interaction.reply({
          content: 'Only the owner can view obsidian farm logs.',
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      const logsUpdater = obsidianStatsUpdaters.get(interaction.channelId);
      if (logsUpdater && logsUpdater.messageId === interaction.message.id) {
        logsUpdater.view = 'logs';
        saveObsidianStatsUpdaters();
      }
      await interaction.update({
        embeds: [buildObsidianLogsEmbed()],
        components: createObsidianLogsComponents()
      });
      return;
    }

    if (interaction.isButton() && interaction.customId === 'ofstats_logs_back') {
      if (interaction.user.id !== DISCORD_OWNER_ID) {
        await interaction.reply({
          content: 'Only the owner can view obsidian farm statistics.',
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      const updater = obsidianStatsUpdaters.get(interaction.channelId);
      if (updater && updater.messageId === interaction.message.id) {
        updater.view = 'summary';
        saveObsidianStatsUpdaters();
      }
      await interaction.update({
        embeds: [await buildObsidianStatsEmbed(updater?.supplies || null)],
        components: createObsidianStatsComponents()
      });
      return;
    }

    if (interaction.isButton() && interaction.customId === 'ofstats_toggle_debug_logging') {
      if (interaction.user.id !== DISCORD_OWNER_ID) {
        await interaction.reply({
          content: 'Only the owner can change obsidian farm logging.',
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      const nextEnabled = !(farm.getDebugLoggingEnabled?.() !== false);
      farm.setDebugLoggingEnabled?.(nextEnabled);
      await interaction.update({
        embeds: [buildObsidianLogsEmbed()],
        components: createObsidianLogsComponents()
      });
      return;
    }

    if (interaction.isButton() && interaction.customId === 'ofstats_download_debug_log') {
      if (interaction.user.id !== DISCORD_OWNER_ID) {
        await interaction.reply({
          content: 'Only the owner can download the obsidian farm debug log.',
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      if (interaction.guildId) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      } else {
        await interaction.deferReply();
      }
      await sendObsidianDebugLog(interaction);
      return;
    }

    if (interaction.isButton() && interaction.customId === 'ofstats_radius_toggle') {
      if (interaction.user.id !== DISCORD_OWNER_ID) {
        await interaction.reply({
          content: 'Only the owner can change the obsidian farm radius.',
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      await interaction.deferUpdate();
      const nextRadius = farm.cycleCauldronRadius();
      if (!nextRadius) {
        await interaction.followUp({
          content: 'Configure obsidian farm coordinates before changing the radius.',
          flags: MessageFlags.Ephemeral
        }).catch(() => {});
        return;
      }

      await persistObsidianFarmCoordinates().catch(err => {
        console.error('[DB] Failed to persist obsidian farm radius:', err.message);
      });
      const updater = obsidianStatsUpdaters.get(interaction.channelId);
      if (updater && updater.messageId === interaction.message.id) {
        updater.view = 'summary';
        saveObsidianStatsUpdaters();
      }
      await interaction.message.edit({
        embeds: [await buildObsidianStatsEmbed(updater?.supplies || null)],
        components: createObsidianStatsComponents()
      }).catch(() => {});
      return;
    }

    if (interaction.isButton() && interaction.customId === 'ofstats_toggle_farm') {
      if (interaction.user.id !== DISCORD_OWNER_ID) {
        await interaction.reply({
          content: 'Only the owner can control the obsidian farm.',
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      const farmStatus = farm.getStatus();
      if (farmStatus.enabled || obsidianStats.desiredEnabled) {
        await interaction.deferUpdate();
        farm.suspend();
        const leverProtected = await setProtectionLeverState(true).catch(() => false);
        await setObsidianFarmDesiredEnabled(false);
        await interaction.followUp({
          embeds: [{
            description: `Obsidian farm stopped. Session mined: **${formatCompactCount(obsidianStats.sessionMined)}**${leverProtected ? '' : `\nWarning: ${FARM_EMOJIS.lever} protection lever could not be switched ON.`}`,
            color: 16711680,
            timestamp: new Date()
          }],
          flags: MessageFlags.Ephemeral
        }).catch(() => {});
      } else if (farmStatus.config) {
        await interaction.deferUpdate();
        try {
          const result = await startConfiguredObsidianFarm();
          await interaction.followUp({
            embeds: [buildObsidianStartEmbed(result.started, result.config)],
            flags: MessageFlags.Ephemeral
          }).catch(() => {});
        } catch (err) {
          await setObsidianFarmDesiredEnabled(false);
          await interaction.followUp({
            embeds: [{
              description: `Failed to start obsidian farm: ${err.message}`,
              color: 16711680,
              timestamp: new Date()
            }],
            flags: MessageFlags.Ephemeral
          }).catch(() => {});
        }
      } else {
        const modal = new ModalBuilder()
          .setCustomId('obsidian_farm_modal')
          .setTitle('Obsidian Farm Target');

        const xInput = new TextInputBuilder()
          .setCustomId('farm_x')
          .setLabel('Target X')
          .setPlaceholder('X')
          .setStyle(TextInputStyle.Short)
          .setRequired(true);
        const yInput = new TextInputBuilder()
          .setCustomId('farm_y')
          .setLabel('Target Y')
          .setPlaceholder('Y')
          .setStyle(TextInputStyle.Short)
          .setRequired(true);
        const zInput = new TextInputBuilder()
          .setCustomId('farm_z')
          .setLabel('Target Z')
          .setPlaceholder('Z')
          .setStyle(TextInputStyle.Short)
          .setRequired(true);

        modal.addComponents(
          new ActionRowBuilder().addComponents(xInput),
          new ActionRowBuilder().addComponents(yInput),
          new ActionRowBuilder().addComponents(zInput)
        );
        await interaction.showModal(modal);
        return;
      }

      const updater = obsidianStatsUpdaters.get(interaction.channelId);
      if (updater && updater.messageId === interaction.message.id) {
        updater.supplies = updater.supplies || {
          barrel: null,
          barrelError: 'Waiting for bot to open the supply barrel'
        };
        updater.view = 'summary';
        saveObsidianStatsUpdaters();
      }
      await interaction.message.edit({
        embeds: [await buildObsidianStatsEmbed(updater?.supplies || null)],
        components: createObsidianStatsComponents()
      }).catch(() => {});
      updateAdminPanel().catch(() => {});
      return;
    }

    if (interaction.isButton() && interaction.customId === 'ofstats_summary') {
      if (interaction.user.id !== DISCORD_OWNER_ID) {
        await interaction.reply({
          content: 'Only the owner can view obsidian farm statistics.',
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      await interaction.deferUpdate();
      const updater = obsidianStatsUpdaters.get(interaction.channelId);
      if (updater && updater.messageId === interaction.message.id) {
        updater.view = 'summary';
        saveObsidianStatsUpdaters();
      }
      await interaction.message.edit({
        embeds: [await buildObsidianStatsEmbed(updater?.supplies || null)],
        components: createObsidianStatsComponents('summary')
      });
      return;
    }

    if (interaction.isButton() && interaction.customId === 'ofstats_detailed') {
      if (interaction.user.id !== DISCORD_OWNER_ID) {
        await interaction.reply({
          content: 'Only the owner can view detailed obsidian farm statistics.',
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      await interaction.deferUpdate();
      const updater = obsidianStatsUpdaters.get(interaction.channelId);
      if (updater && updater.messageId === interaction.message.id) {
        updater.view = 'detailed';
        saveObsidianStatsUpdaters();
      }
      await interaction.message.edit({
        embeds: [await buildDetailedObsidianStatsEmbed()],
        components: createObsidianStatsComponents('detailed')
      });
      return;
    }

    if (interaction.isButton() && interaction.customId === 'ofstats_reset_coordinates') {
      if (interaction.user.id !== DISCORD_OWNER_ID) {
        await interaction.reply({
          content: 'Only the owner can reset farm coordinates.',
          flags: MessageFlags.Ephemeral
        });
        return;
      }
      const resetReply = {
        embeds: [{
          title: 'Reset Obsidian Farm coordinates?',
          description: 'The farm will stop and the Obsidian button will ask for new coordinates next time.',
          color: 16711680,
          timestamp: new Date()
        }],
        components: [new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId('ofstats_reset_coordinates_confirm')
            .setLabel('Reset coordinates')
            .setStyle(ButtonStyle.Danger),
          new ButtonBuilder()
            .setCustomId('ofstats_reset_coordinates_cancel')
            .setLabel('Cancel')
            .setStyle(ButtonStyle.Secondary)
        )]
      };
      if (interaction.guildId) resetReply.flags = MessageFlags.Ephemeral;
      await interaction.reply(resetReply);
      return;
    }

    if (interaction.isButton() && interaction.customId === 'ofstats_reset_coordinates_cancel') {
      await interaction.update({
        embeds: [{
          description: 'Coordinate reset cancelled.',
          color: 8421504,
          timestamp: new Date()
        }],
        components: []
      });
      return;
    }

    if (interaction.isButton() && interaction.customId === 'ofstats_reset_coordinates_confirm') {
      if (interaction.user.id !== DISCORD_OWNER_ID) return;
      farm.suspend();
      await setProtectionLeverState(true).catch(() => false);
      await setObsidianFarmDesiredEnabled(false);
      await clearObsidianFarmCoordinates();
      farm.resetConfig();
      await interaction.update({
        embeds: [{
          description: `${STATUS_EMOJIS.connected} Farm coordinates were reset. The next Obsidian start will ask for X, Y and Z.`,
          color: 65280,
          timestamp: new Date()
        }],
        components: []
      });
      return;
    }

    if (interaction.isChatInputCommand() && interaction.commandName === 'clear') {
      if (interaction.user.id !== DISCORD_OWNER_ID) {
        const reply = { content: 'Only the owner can clear dialogs.' };
        if (interaction.guildId) reply.flags = MessageFlags.Ephemeral;
        await interaction.reply(reply);
        return;
      }

      await interaction.deferReply(interaction.guildId ? { flags: MessageFlags.Ephemeral } : {});
      const deferredReply = await interaction.fetchReply();
      stopObsidianStatsUpdater(interaction.channelId);
      const excludedIds = new Set([
        deferredReply.id,
        statusMessage?.id,
        ...excludedMessageIds
      ].filter(Boolean));
      const deleted = await clearCurrentDialog(interaction.channel, excludedIds);
      await interaction.editReply(`Deleted ${deleted} message${deleted === 1 ? '' : 's'}.`);
      if (!interaction.guildId) {
        setTimeout(() => interaction.deleteReply().catch(() => {}), 2000);
      }
      return;
    }

    if (interaction.channelId !== DISCORD_CHANNEL_ID) {
      // Allow dialog buttons and select menus in their own channels
      if (!(interaction.isButton() && (interaction.customId?.startsWith('delete_dialog_') || interaction.customId?.startsWith('keep_dialog_') || interaction.customId?.startsWith('cancel_queued_whisper_') || interaction.customId?.startsWith('set_ttl_') || interaction.customId?.startsWith('claim_whisper_'))) && 
          !(interaction.isButton() && isAdminPanelCustomId(interaction.customId) && interaction.user.id === DISCORD_OWNER_ID) &&
          !(interaction.isStringSelectMenu() && isAdminPanelSelectCustomId(interaction.customId) && interaction.user.id === DISCORD_OWNER_ID) &&
          !(interaction.isStringSelectMenu() && (interaction.customId?.startsWith('add_whitelist_select') || interaction.customId?.startsWith('delete_whitelist_select')) && interaction.user.id === DISCORD_OWNER_ID) &&
          !(interaction.isStringSelectMenu() && ['drop_select', 'ignore_select', 'unignore_select'].includes(interaction.customId) && interaction.user.id === DISCORD_OWNER_ID) &&
          !(interaction.isStringSelectMenu() && interaction.customId?.startsWith('set_ttl_select_'))) {
        return;
      }
    }

    if (interaction.isStringSelectMenu() && isAdminPanelSelectCustomId(interaction.customId)) {
      if (interaction.user.id !== DISCORD_OWNER_ID) {
        await interaction.reply({
          content: 'Only the owner can use admin controls.',
          flags: MessageFlags.Ephemeral
        });
        return;
      }

      await interaction.deferUpdate();
      if (interaction.customId === 'admin_account_select') {
        const accountId = interaction.values[0];
        if (!multiAccountRegistry?.get(accountId)) {
          await interaction.editReply({ content:'Minecraft account no longer exists.',components:[] });
          return;
        }
        discordActiveAccountId = accountId;
        await updateAdminPanel();
        return;
      }
      if (interaction.customId === 'follow_select') {
        const selectedUsername = b64decode(interaction.values[0]);
        try {
          if (discordActiveAccountId !== DEFAULT_ACCOUNT_ID) {
            const runtime = multiBotManager?.get(discordActiveAccountId);
            if (!runtime) throw new Error('Selected account is not running.');
            runtime.assignTask('follow');
            await interaction.editReply({content:`Selected **${multiAccountRegistry.get(discordActiveAccountId).displayName}** for follow task (${selectedUsername}).`,components:createAdminPanelButtons()});
            return;
          }
          farm.suspend();
          await setObsidianFarmDesiredEnabled(false);
          followFeature.start(bot, selectedUsername);
          adminPanelView = 'follow';
          await interaction.editReply(buildFollowManagementPayload(`Following **${selectedUsername}**.`, 65280));
          updateAdminPanel().catch(() => {});
        } catch (err) {
          await interaction.editReply(buildFollowManagementPayload(`Failed to follow **${selectedUsername}**: ${err.message}`, 16711680));
        }
        return;
      }
      if (interaction.customId === 'admin_danger_radius_select') {
        const value = Number(interaction.values[0]);
        if (DANGER_RADIUS_OPTIONS.includes(value)) {
          runtimeSettings.dangerRadius = value;
          await persistRuntimeSetting('dangerRadius');
        }
      }
      if (interaction.customId === 'admin_message_cooldown_select') {
        const value = Number(interaction.values[0]);
        if (MESSAGE_COOLDOWN_OPTIONS.includes(value)) {
          runtimeSettings.messageCooldownMs = value;
          await persistRuntimeSetting('messageCooldownMs');
        }
      }
      if (adminPanelView === 'chat') {
        await interaction.editReply(buildChatSettingsPayload());
      } else {
        await updateAdminPanel();
      }
      return;
    }


    if (interaction.isButton()) {
      if (discordActiveAccountId !== DEFAULT_ACCOUNT_ID && ['pause_resume_button','obsidian_farm_button'].includes(interaction.customId)) {
        await interaction.deferUpdate();
        const runtime = multiBotManager?.get(discordActiveAccountId);
        if (!runtime) {
          await interaction.editReply({content:'Selected account runtime is not running.',components:createAdminPanelButtons()});
          return;
        }
        if (interaction.customId === 'pause_resume_button') runtime.status === 'paused' ? runtime.resume() : runtime.pause();
        else runtime.assignTask(runtime.task === 'obsidian' ? 'idle' : 'obsidian');
        await persistManagedRuntimeStatus(runtime.getStatus());
        await updateAdminPanel();
        return;
      }
        if (isAdminPanelCustomId(interaction.customId) && interaction.user.id !== DISCORD_OWNER_ID) {
          await interaction.reply({
            content: 'Only the owner can use admin controls.',
            flags: MessageFlags.Ephemeral
          });
          return;
        }
        if (interaction.customId === 'admin_panel_back') {
          adminPanelView = 'main';
          stopAdminPanelObsidianStatsUpdater();
          await interaction.update({
            embeds: [await buildAdminPanelEmbed()],
            components: createAdminPanelButtons()
          });
          updateAdminPanel().catch(() => {});
          return;
        }
        if (interaction.customId === 'admin_whitelist_mode') {
          await interaction.deferUpdate();
          runtimeSettings.whitelistMode = !runtimeSettings.whitelistMode;
          await persistRuntimeSetting('whitelistMode');
          if (adminPanelView === 'chat') {
            await interaction.editReply(buildChatSettingsPayload());
          } else {
            await updateAdminPanel();
          }
          return;
        }
        if (interaction.customId === 'admin_gemini_toggle') {
          await interaction.deferUpdate();
          runtimeSettings.geminiEnabled = !runtimeSettings.geminiEnabled;
          await persistRuntimeSetting('geminiEnabled');
          if (adminPanelView === 'child') {
            await interaction.editReply(buildAdminChildPayload());
          } else {
            await updateAdminPanel();
          }
          return;
        }
        if (interaction.customId === 'admin_child_public_toggle') {
          await interaction.deferUpdate();
          runtimeSettings.childPublicSpeech = !runtimeSettings.childPublicSpeech;
          growingChild?.setMinecraftPublicSpeechEnabled(runtimeSettings.childPublicSpeech);
          await persistRuntimeSetting('childPublicSpeech');
          if (adminPanelView === 'child') {
            await interaction.editReply(buildAdminChildPayload());
          } else {
            await updateAdminPanel();
          }
          return;
        }
        if (interaction.customId === 'admin_child_status') {
          adminPanelView = 'child';
          await interaction.update(buildAdminChildPayload());
          return;
          await interaction.update({
            embeds: [buildGrowingChildStatusEmbed(
              growingChild.getStatus(),
              `Gemini: ${runtimeSettings.geminiEnabled ? 'On' : 'Off'} · Public chat: ${runtimeSettings.childPublicSpeech ? 'On' : 'Off'}`
            )],
            components: createChildAdminComponents()
          });
          return;
        }
        if (interaction.customId === 'follow_button') {
          adminPanelView = 'follow';
          await interaction.update(buildFollowManagementPayload());
          return;
        }
        if (interaction.customId === 'follow_stop') {
          await interaction.deferUpdate();
          followFeature.stop();
          if (adminPanelView === 'follow') {
            await interaction.editReply(buildFollowManagementPayload('Follow stopped.', 3447003));
          } else {
            await updateAdminPanel();
          }
          return;
        }
        if (interaction.customId.startsWith('claim_whisper_')) {
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });
          const mcUsername = interaction.customId.replace('claim_whisper_', '');
          const pending = pendingWhisperClaims.get(mcUsername);
          if (!pending) {
            await interaction.editReply({ content: 'Dialog already claimed or expired.', components: [] });
            return;
          }

          const whisperChannel = await getOrCreateWhisperChannel(interaction.user.id, interaction.user.tag, mcUsername);
          if (!whisperChannel) {
            await interaction.editReply({ content: 'Failed to create a private channel. Check DISCORD_DM_CATEGORY_ID and permissions.', components: [] });
            return;
          }

          setWhisperChannelMapping(interaction.user.id, mcUsername, whisperChannel.id);
          pendingWhisperClaims.delete(mcUsername);

          // The dialog opens with what the player wrote while it waited
          const displayUsername = pending.username || mcUsername;
          const waiting = pending.messages?.length ? pending.messages : [{ text: pending.lastMessage, at: Date.now(), recipient: pending.recipient }];
          for (const item of waiting) {
            try {
              await postIncomingDialogMessage(whisperChannel, {
                username: displayUsername, recipient: item.recipient || null, text: item.text, at: item.at
              });
            } catch (e) {
              console.error('[Whisper] Failed to deliver claimed whisper copy:', e.message);
            }
          }

          await markWhisperClaimed(pending, { mcUsername: displayUsername, claimedBy: interaction.user.toString(), channel: whisperChannel });

          await interaction.editReply({ content: `Channel created: ${whisperChannel}`, components: [] });
          setTimeout(() => interaction.deleteReply().catch(() => {}), 10_000);
          return;
        }
        if (interaction.customId.startsWith('security_add_whitelist_')) {
          if (interaction.user.id !== DISCORD_OWNER_ID) {
            await interaction.reply({
              content: 'Only the owner can whitelist players from security alerts.',
              flags: MessageFlags.Ephemeral
            });
            return;
          }

          await interaction.deferReply({ flags: MessageFlags.Ephemeral });
          const encodedUsername = interaction.customId.replace('security_add_whitelist_', '');
          const selectedUsername = b64decode(encodedUsername);

          try {
            const { changed, reconnectMode } = await whitelistAlertPlayerAndReconnect(selectedUsername, interaction.user.tag);

            await interaction.message.delete().catch(async () => {
              await interaction.message.edit({ components: [] }).catch(() => {});
            });

            await interaction.editReply({
              content: changed
                ? (reconnectMode === 'disabled'
                    ? `${STATUS_EMOJIS.connected} ${selectedUsername} added to whitelist. Alert removed; the account is disabled on the site, so the bot stays offline.`
                    : reconnectMode === 'immediate'
                    ? `${STATUS_EMOJIS.connected} ${selectedUsername} added to whitelist. Alert removed, bot is reconnecting now.`
                    : `${STATUS_EMOJIS.connected} ${selectedUsername} added to whitelist. Alert removed, bot will reconnect automatically.`)
                : `ℹ️ ${selectedUsername} is already in whitelist. Alert removed.`
            });
            setTimeout(() => interaction.deleteReply().catch(() => {}), 10_000);
          } catch (err) {
            console.error('[Security Alert] Failed to whitelist player:', err.message);
            await interaction.editReply({
              content: `❌ Failed to add ${selectedUsername} to whitelist: ${err.message}`
            });
          }
          return;
        }
      if (interaction.customId.startsWith('cancel_queued_whisper_')) {
        await interaction.deferUpdate();
        const result = await cancelQueuedWhisper(interaction.customId.replace('cancel_queued_whisper_', ''), interaction.user.id);
        if (result !== 'cancelled') {
          await interaction.followUp({
            content: result === 'forbidden' ? 'Only the author can cancel this reply.' : 'This reply was already sent or cancelled.',
            flags: MessageFlags.Ephemeral
          }).catch(() => {});
        }
        return;
      }
      if (interaction.customId.startsWith('keep_dialog_')) {
        const channelId = interaction.customId.replace('keep_dialog_', '');
        const ownerId = await resolveDialogOwnerId(channelId);
        if (!ownerId || interaction.user.id !== ownerId) {
          await interaction.reply({ content: 'Only the dialog owner can keep this dialog.', flags: MessageFlags.Ephemeral });
          return;
        }
        await interaction.deferUpdate();
        const dialogChannel = interaction.channel || await discordClient.channels.fetch(channelId).catch(() => null);
        if (dialogChannel) await keepDialog(dialogChannel);
        return;
      }
      if (interaction.customId.startsWith('delete_dialog_')) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const channelId = interaction.customId.replace('delete_dialog_', '');
        const ownerId = await resolveDialogOwnerId(channelId);

        if (!ownerId) {
          await safeEditInteraction(interaction, { content: 'Cannot delete: dialog owner not found.', components: [] });
          return;
        }

        if (interaction.user.id !== ownerId) {
          await safeEditInteraction(interaction, { content: 'Only the dialog owner can delete this channel.', components: [] });
          return;
        }

        try {
          removeWhisperChannelMappings(channelId);
          cancelWhisperCleanup(channelId);

          const channel = await discordClient.channels.fetch(channelId);
          if (channel && channel.deletable) {
            await channel.delete('Dialog deleted by owner');
            await safeEditInteraction(interaction, { content: 'Dialog channel deleted.', components: [] });
          } else {
            await safeEditInteraction(interaction, { content: 'Cannot delete this channel (missing permission).', components: [] });
          }
        } catch (e) {
          await safeEditInteraction(interaction, { content: `Failed to delete dialog: ${e.message}`, components: [] });
        }
        return;
      }
      if (interaction.customId.startsWith('set_ttl_')) {
        const channelId = interaction.customId.replace('set_ttl_', '');
        const ownerId = await resolveDialogOwnerId(channelId);

        if (!ownerId) {
          await interaction.reply({ content: 'Cannot set auto-delete time: dialog owner not found.', flags: MessageFlags.Ephemeral });
          return;
        }

        if (interaction.user.id !== ownerId) {
          await interaction.reply({ content: 'Only the dialog owner can change auto-delete time.', flags: MessageFlags.Ephemeral });
          return;
        }

        const selectMenu = new StringSelectMenuBuilder()
          .setCustomId(`set_ttl_select_${channelId}`)
          .setPlaceholder('Select auto-delete time')
          .addOptions(
            new StringSelectMenuOptionBuilder()
              .setLabel('5 minutes')
              .setValue('5')
              .setEmoji('⏰'),
            new StringSelectMenuOptionBuilder()
              .setLabel('15 minutes')
              .setValue('15')
              .setEmoji(STATUS_BUTTON_EMOJIS.playtime),
            new StringSelectMenuOptionBuilder()
              .setLabel('30 minutes')
              .setValue('30')
              .setEmoji('⏲️'),
            new StringSelectMenuOptionBuilder()
              .setLabel('1 hour')
              .setValue('60')
              .setEmoji('🕐')
          );

        await interaction.reply({
          content: 'Delete this dialog after how long without messages?',
          components: [new ActionRowBuilder().addComponents(selectMenu)],
          flags: MessageFlags.Ephemeral
        });
        return;
      }
      if (interaction.customId.startsWith('whitelist_page_')) {
        if (interaction.customId.startsWith('whitelist_page_info_')) return;
        await interaction.deferUpdate();

        const match = interaction.customId.match(/^whitelist_page_(\d+)_(\d+)$/);
        if (!match) return;

        const addPage = Number.parseInt(match[1], 10);
        const deletePage = Number.parseInt(match[2], 10);
        const entries = await getWhitelistEntriesForUI();
        const addCandidates = getWhitelistAddCandidates();

        await interaction.editReply(
          buildWhitelistManagementView(entries, addCandidates, '', 3447003, addPage, deletePage)
        );
        return;
      }
      if (interaction.customId === 'pause_resume_button') {
        await interaction.deferUpdate(); // Defer update to avoid timeout
        lastCommandUser = interaction.user.tag;
        if (shouldReconnect) {
          // Pause an active connection or an in-progress reconnect attempt.
          console.log(`[Button] pause by ${interaction.user.tag}`);
          shouldReconnect = false;
          clearReconnectTimer();
          clearResumeTimer();
          setDisconnectReason(`Paused by ${lastCommandUser}`);
          pauseMinecraftConnection('Pause until resume');
        } else {
          // Currently paused, resume it
          console.log(`[Button] resume by ${interaction.user.tag}`);
          setDisconnectReason(null);
          resumeBot();
          // Status will be updated automatically when bot spawns
        }
        updateAdminPanel().catch(() => {});
      } else if (interaction.customId === 'say_button') {
        const modal = new ModalBuilder()
          .setCustomId('say_modal')
          .setTitle('Send Message to Minecraft');

        const messageInput = new TextInputBuilder()
          .setCustomId('message_input')
          .setLabel('Message')
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true);

        const actionRow = new ActionRowBuilder().addComponents(messageInput);
        modal.addComponents(actionRow);

        await interaction.showModal(modal);
      } else if (interaction.customId === 'playerlist_button') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        if (!bot) {
          await interaction.editReply({
            embeds: [{
              title: `${STATUS_EMOJIS.serverUnreachable} Online Players`,
              description: 'Bot is offline. Player roster is unavailable until the Minecraft connection returns.',
              color: 16711680,
              timestamp: new Date()
            }]
          });
          
          await startTemporaryInteractionMessage(interaction);
          return;
        }
        await interaction.editReply(await buildOnlinePlayersMessage());
        await startTemporaryInteractionMessage(interaction);
        return;
      } else if (interaction.customId === 'playerlist_refresh') {
        await interaction.deferUpdate();
        if (!bot) return;
        await interaction.editReply(withTemporaryFooter(await buildOnlinePlayersMessage(), interaction.message.id));
        return;
      } else if (interaction.customId === 'playtime_button') {
        await interaction.deferReply();
        await interaction.editReply(await buildWhitelistPlaytimeMessage());
        await startTemporaryInteractionMessage(interaction);
      } else if (interaction.customId.startsWith('playtime_period_') || interaction.customId.startsWith('playtime_page_')) {
        const [, kind, period, page] = interaction.customId.split('_');
        await interaction.deferUpdate();
        await interaction.editReply(withTemporaryFooter(await buildWhitelistPlaytimeMessage({
          period: normalizePlaytimePeriod(period),
          page: kind === 'page' ? Number(page) : 0
        }), interaction.message.id));
      } else if (interaction.customId === 'playtime_non_whitelist_search') {
        const modal = new ModalBuilder()
          .setCustomId('playtime_non_whitelist_search_modal')
          .setTitle('Search non-whitelist playtime');

        const usernameInput = new TextInputBuilder()
          .setCustomId('playtime_search_query')
          .setLabel('Nickname contains')
          .setPlaceholder('Type at least 2 characters')
          .setStyle(TextInputStyle.Short)
          .setRequired(true);

        modal.addComponents(new ActionRowBuilder().addComponents(usernameInput));
        await interaction.showModal(modal);
      } else if (interaction.customId === 'whitelist_button') {
        // Restrict Whitelist to owner/admin only
        if (interaction.user.id !== DISCORD_OWNER_ID) {
          try {
            await interaction.reply({
              embeds: [{
                description: '❌ You do not have permission to manage the Whitelist.',
                color: 16711680,
                timestamp: new Date()
              }],
              flags: MessageFlags.Ephemeral
            });
            await startTemporaryInteractionMessage(interaction);
          } catch {}
          return;
        }
        // Show two dropdowns: Add (online players not in whitelist) and Delete (whitelisted players)
        adminPanelView = 'whitelist';
        try {
          const entries = await getWhitelistEntriesForUI();
          const addCandidates = getWhitelistAddCandidates();

          await interaction.update(
            buildWhitelistManagementView(entries, addCandidates, '', 3447003, 0, 0)
          );
          //
        } catch (e) {
          console.error('[Discord] Whitelist button handler failed:', e.message);
          await interaction.update({
            embeds: [{
              description: `Failed to load whitelist: ${e.message}`,
              color: 16711680,
              timestamp: new Date()
            }],
            components: createAdminBackComponents()
          });
        }
      } else if (interaction.customId === 'drop_button') {
        // Restrict Drop to owner/admin only
        if (interaction.user.id !== DISCORD_OWNER_ID) {
          try {
            await interaction.reply({
              embeds: [{
                description: '❌ You do not have permission to use Drop.',
                color: 16711680,
                timestamp: new Date()
              }],
              flags: MessageFlags.Ephemeral
            });
            await startTemporaryInteractionMessage(interaction);
          } catch {}
          return;
        }
        adminPanelView = 'drop';
        if (!bot?.entity) {
          await interaction.update({
            embeds: [{
              title: 'Drop Item',
              description: 'Bot is offline.',
              color: 16711680,
              timestamp: new Date()
            }],
            components: createAdminBackComponents()
          });
          return;
        }
        const inventory = bot.inventory.items();
        if (inventory.length === 0) {
          await interaction.update({
            embeds: [{
              title: 'Drop Item',
              description: 'Inventory is empty.',
              color: 3447003,
              timestamp: new Date()
            }],
            components: createAdminBackComponents()
          });
          return;
        }
        const options = inventory.map(item => {
          const name = item.displayName || item.name;
          const count = item.count;
          const value = `${item.slot}_${item.type}_${item.metadata || 0}`;
          const option = new StringSelectMenuOptionBuilder()
            .setLabel(`${name} x${count}`)
            .setValue(b64encode(value));
          const emoji = getItemEmoji(item.name);
          if (emoji) option.setEmoji(emoji);
          return option;
        });
        const selectMenu = new StringSelectMenuBuilder()
          .setCustomId('drop_select')
          .setPlaceholder('Select item to drop')
          .addOptions(options.slice(0, 25)); // Discord limit 25 options
        const row = new ActionRowBuilder().addComponents(selectMenu);
        await interaction.update({
          embeds: [{
            title: 'Drop Item',
            description: inventory.length > 25
              ? `Select an item from inventory to drop.\nShowing the first **25** of **${inventory.length}** stacks.`
              : 'Select an item from inventory to drop.',
            color: 3447003,
            timestamp: new Date()
          }],
          components: [row, ...createAdminBackComponents()]
        });
      } else if (interaction.customId === 'wn_button') {
        await interaction.deferReply();
        if (!bot || !bot.entity) {
          await interaction.editReply({
            embeds: [{
              description: 'Bot is offline.',
              color: 16711680,
              timestamp: new Date()
            }]
          });
          return;
        }
        const nearby = getNearbyPlayers();
        if (nearby.length === 0) {
          await interaction.editReply({
            embeds: [{
              description: 'No one nearby.',
              color: 3447003,
              timestamp: new Date()
            }]
          });
        } else {
          await interaction.editReply({
            embeds: [{
              title: `Nearby players (${nearby.length})`,
              description: nearby.map(p => `👤 **${p.username}** - ${p.distance} blocks`).join('\n'),
              color: 3447003,
              timestamp: new Date()
            }]
          });
        }
      } else if (interaction.customId === 'chat_setting_button') {
        // Restrict Chat Settings to owner only
        if (interaction.user.id !== DISCORD_OWNER_ID) {
          try {
            await interaction.reply({
              embeds: [{
                description: '❌ You do not have permission to manage Chat Settings.',
                color: 16711680,
                timestamp: new Date()
              }],
              flags: MessageFlags.Ephemeral
            });
            
            await startTemporaryInteractionMessage(interaction);
          } catch (err) {
            console.error('[Discord] Error sending permission denied message:', err.message);
          }
          return;
        }
        
        adminPanelView = 'chat';
        await interaction.update(buildChatSettingsPayload());
      } else if (interaction.customId === 'seen_button') {
        await interaction.deferReply();
        await interaction.editReply(await buildSeenActivityMessage());
        await startTemporaryInteractionMessage(interaction);
      } else if (interaction.customId === 'seen_back') {
        await interaction.deferUpdate();
        await interaction.editReply(withTemporaryFooter(await buildSeenActivityMessage(), interaction.message.id));
      } else if (interaction.customId === 'seen_remove') {
        stopTemporaryInteractionMessage(interaction.message.id);
        await interaction.deferUpdate();
        await interaction.message.delete().catch(err => {
          console.error('[Discord] Failed to delete Seen message:', err.message);
        });
      } else if (interaction.customId === 'mentions_button') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        
        await interaction.editReply(await buildMentionKeywordsPayload(interaction.user.id));
        await startTemporaryInteractionMessage(interaction);
      } else if (interaction.customId.startsWith('reply_')) {
        const parts = interaction.customId.split('_');
        const encodedUsername = parts[1];
        const username = b64decode(encodedUsername);
        const modal = new ModalBuilder()
          .setCustomId(`reply_modal_${encodedUsername}`)
          .setTitle(`Reply to ${username}`);

        const messageInput = new TextInputBuilder()
          .setCustomId('reply_message')
          .setLabel('Message')
          .setPlaceholder(`Whisper to ${username}`)
          .setStyle(TextInputStyle.Paragraph)
          .setMaxLength(1000)
          .setRequired(true);

        const actionRow = new ActionRowBuilder().addComponents(messageInput);
        modal.addComponents(actionRow);

        await interaction.showModal(modal);
      } else if (interaction.customId === 'seen_non_whitelist_search') {
        const modal = new ModalBuilder()
          .setCustomId('seen_non_whitelist_search_modal')
          .setTitle('Search non-whitelist seen');

        const usernameInput = new TextInputBuilder()
          .setCustomId('seen_search_query')
          .setLabel('Nickname contains')
          .setPlaceholder('Type at least 2 characters')
          .setStyle(TextInputStyle.Short)
          .setRequired(true);

        modal.addComponents(new ActionRowBuilder().addComponents(usernameInput));
        await interaction.showModal(modal);
      } else if (interaction.customId.startsWith('remove_')) {
        const messageId = interaction.customId.split('_')[1];
        try {
          const message = await interaction.channel.messages.fetch(messageId);
          await message.delete();
          // If it was an auth message, untrack and drop exclusion
          if (authMessageIds.has(messageId)) {
            authMessageIds.delete(messageId);
            const idx = excludedMessageIds.indexOf(messageId);
            if (idx !== -1) excludedMessageIds.splice(idx, 1);
          }
          // Remove from conversations map
          for (const [username, msgId] of whisperConversations) {
            if (msgId === messageId) {
              whisperConversations.delete(username);
              break;
            }
          }
          await interaction.deferUpdate();
        } catch (e) {
          console.error('[Discord] Failed to delete message:', e.message);
          await interaction.reply({ content: 'Failed to delete message.', ephemeral: true });
        }
      } else if (interaction.customId === 'add_mention_keyword') {
        const modal = new ModalBuilder()
          .setCustomId('add_keyword_modal')
          .setTitle('Add Mention Keyword');

        const keywordInput = new TextInputBuilder()
          .setCustomId('keyword_input')
          .setLabel('Keyword')
          .setPlaceholder('e.g., bdiev, bdiev_ or whatever you want')
          .setStyle(TextInputStyle.Short)
          .setRequired(true);

        const actionRow = new ActionRowBuilder().addComponents(keywordInput);
        modal.addComponents(actionRow);

        await interaction.showModal(modal);
      } else if (interaction.customId === 'obsidian_farm_button') {
        if (interaction.user.id !== DISCORD_OWNER_ID) {
          await interaction.reply({
            content: 'Only the owner can view obsidian farm controls.',
            flags: MessageFlags.Ephemeral
          });
          return;
        }
        await interaction.deferUpdate();
        await openObsidianStatsPanel(interaction, { updateMessage: true, deferredUpdate: true });
        return;
      }
    } else if (interaction.isModalSubmit() && interaction.customId === 'playtime_non_whitelist_search_modal') {
      const query = interaction.fields.getTextInputValue('playtime_search_query').trim();
      try {
        await interaction.deferUpdate();
        const result = await searchNonWhitelistPlaytime(query, 25);
        const payload = withTemporaryFooter({
          embeds: [buildNonWhitelistPlaytimeSearchEmbed(query, result)],
          components: buildPlaytimeComponents({ showBack: true })
        }, interaction.message?.id);
        if (interaction.message) await interaction.message.edit(payload);
        else await interaction.editReply(payload);
      } catch (err) {
        const errorPayload = {
          embeds: [{
            title: `${STATUS_EMOJIS.playtime} Non-whitelist Playtime`,
            description: `Search failed: ${err.message}`,
            color: 16711680,
            timestamp: new Date()
          }],
          components: buildPlaytimeComponents({ showBack: true })
        };
        if (interaction.message && interaction.deferred) {
          await interaction.message.edit(errorPayload).catch(() => {});
        } else if (!interaction.replied && !interaction.deferred) {
          await interaction.reply({ ...errorPayload, flags: MessageFlags.Ephemeral }).catch(() => {});
        }
      }
    } else if (interaction.isModalSubmit() && interaction.customId === 'seen_non_whitelist_search_modal') {
      const query = interaction.fields.getTextInputValue('seen_search_query').trim();
      try {
        await interaction.deferUpdate();
        const result = await searchNonWhitelistActivity(query, 25);
        const payload = withTemporaryFooter({
          embeds: [buildNonWhitelistSeenSearchEmbed(query, result)],
          components: createSeenActivityComponents({ showBack: true })
        }, interaction.message?.id);
        if (interaction.message) {
          await interaction.message.edit(payload);
        }
      } catch (err) {
        const errorPayload = {
          embeds: [{
            title: `${STATUS_EMOJIS.seen} Non-whitelist Search`,
            description: `Search failed: ${err.message}`,
            color: 16711680,
            timestamp: new Date()
          }],
          components: createSeenActivityComponents({ showBack: true })
        };
        if (interaction.message && interaction.deferred) {
          await interaction.message.edit(errorPayload).catch(() => {});
        } else if (!interaction.replied && !interaction.deferred) {
          await interaction.reply({
            ...errorPayload,
            flags: MessageFlags.Ephemeral
          }).catch(() => {});
        }
      }
    } else if (interaction.isModalSubmit() && interaction.customId === 'add_keyword_modal') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      
      const keyword = interaction.fields.getTextInputValue('keyword_input').trim().toLowerCase();
      
      if (!keyword) {
        await interaction.editReply('❌ Keyword cannot be empty.');
        return;
      }

      const result = await addMentionKeyword(interaction.user.id, keyword);
      
      if (result.success) {
        await interaction.editReply({
          embeds: [{
            title: `${STATUS_EMOJIS.connected} Keyword Added`,
            description: `You will now be mentioned when someone says "\`${keyword}\`" in game chat.`,
            color: 65280,
            timestamp: new Date()
          }]
        });
        setTimeout(async () => {
          try {
            await interaction.deleteReply();
          } catch (e) {
            try {
              await interaction.editReply({
                embeds: [{
                  description: `${STATUS_EMOJIS.connected} Keyword added (hidden).`,
                  color: 65280,
                  timestamp: new Date()
                }]
              });
            } catch {}
          }
        }, 2 * 60 * 1000);
      } else {
        await interaction.editReply(`❌ Failed to add keyword: ${result.error}`);
      }
    } else if (interaction.isModalSubmit() && interaction.customId === 'say_modal') {
      // FIX: ephemeral flags
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const message = interaction.fields.getTextInputValue('message_input');
      if (message && bot) {
        const sentToGame = sendMinecraftChat(message);
        if (sentToGame && !message.trim().startsWith('/') && !message.trim().startsWith('!')) {
          recordGameChatMessage(bot.username || 'WheatMagnate', message).catch(() => {});
        }
        console.log(`[Modal] Say "${message}" by ${interaction.user.tag}`);
        
        // Delete ephemeral reply after bot sends message
        setTimeout(async () => {
          try {
            await interaction.deleteReply();
          } catch (e) {
            // Silent error
          }
        }, 500);
        
        // Send feedback message to status channel showing what bot sent
        try {
          const statusChannel = await discordClient.channels.fetch(DISCORD_CHANNEL_ID);
          if (statusChannel && statusChannel.isTextBased()) {
            await statusChannel.send({
              embeds: [buildDiscordToGameEmbed({
                senderName: interaction.user.username,
                senderIconUrl: interaction.user.displayAvatarURL({ size: 64 }),
                text: message,
                isCommand: isGameCommandText(message),
                botName: bot.username,
                botIconUrl: discordClient.user?.displayAvatarURL({ size: 64 })
              })],
              allowedMentions: { parse: [] }
            });
          }
        } catch (e) {
          console.error('[Say] Failed to send feedback:', e.message);
        }
      } else {
        setTimeout(() => interaction.deleteReply().catch(() => {}), 1000);
      }
    } else if (interaction.isModalSubmit() && interaction.customId.startsWith('reply_modal_')) {
      // FIX: ephemeral flags
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const encodedUsername = interaction.customId.split('_')[2];
      const username = b64decode(encodedUsername);
      const whispers = buildPlayerWhisperCommands(username, interaction.fields.getTextInputValue('reply_message'));
      const replySender = whisperSenderFor(username);
      if (whispers.length > 0 && replySender) {
        for (const whisper of whispers) {
          sendMinecraftChat(whisper.command, { bot: replySender });
          // Mark outbound whisper to suppress any unexpected public echo
          markOutboundWhisper(username, whisper.text);
        }
        console.log(`[Reply] Whispered ${username} (${whispers.length} line(s)) by ${interaction.user.tag}`);

        // Update the conversation message
        const now = new Date();
        const timeStr = now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
        const displayMessage = whispers.map(whisper => whisper.text).join('\n');
        const replyEntry = `[${timeStr}] ➡️ ${replySender.username}: ${displayMessage}`;

        if (whisperConversations.has(username)) {
          // Update existing conversation
          const messageId = whisperConversations.get(username);
          try {
            const channel = await discordClient.channels.fetch(DISCORD_CHANNEL_ID);
            const existingMessage = await channel.messages.fetch(messageId);
            const currentDesc = existingMessage.embeds[0]?.description || '';
            let updatedDesc = currentDesc + '\n\n' + replyEntry;
            if (updatedDesc.length > 4096) {
              // Truncate to fit within Discord embed limit
              updatedDesc = updatedDesc.substring(updatedDesc.length - 4096 + 100);
              updatedDesc = '...(truncated)\n\n' + updatedDesc.split('\n\n').slice(1).join('\n\n');
            }
            console.log(`[Discord] Updating conversation for ${username}, desc length: ${updatedDesc.length}`);
            await existingMessage.edit({
              embeds: [{
                title: `Conversation with ${username}`,
                description: updatedDesc,
                color: 3447003,
                timestamp: existingMessage.embeds[0]?.timestamp || now
              }],
              components: existingMessage.components
            });
            console.log('[Discord] Conversation updated successfully');
          } catch (e) {
            console.error('[Discord] Failed to update conversation:', e.message);
          }
        } else {
          // Create new conversation
          try {
            const channel = await discordClient.channels.fetch(DISCORD_CHANNEL_ID);
            const sentMessage = await channel.send({
              embeds: [{
                title: `Conversation with ${username}`,
                description: replyEntry,
                color: 3447003,
                timestamp: now
              }]
            });
            whisperConversations.set(username, sentMessage.id);
            await sentMessage.edit({
              embeds: [{
                title: `Conversation with ${username}`,
                description: replyEntry,
                color: 3447003,
                timestamp: now
              }],
              components: [
                new ActionRowBuilder()
                  .addComponents(
                    new ButtonBuilder()
                      .setCustomId(`reply_${b64encode(username)}_${sentMessage.id}`)
                      .setLabel('Reply')
                      .setStyle(ButtonStyle.Primary),
                    new ButtonBuilder()
                      .setCustomId(`remove_${sentMessage.id}`)
                      .setLabel('Remove')
                      .setStyle(ButtonStyle.Danger)
                  )
              ]
            });
            console.log(`[Discord] Created new conversation for ${username}`);
          } catch (e) {
            console.error('[Discord] Failed to create conversation:', e.message);
          }
        }
      }
      setTimeout(() => interaction.deleteReply().catch(() => {}), 1000);
    } else if (interaction.isModalSubmit() && interaction.customId.startsWith('message_modal_')) {
      const encodedUsername = interaction.customId.split('_')[2];
      const selectedUsername = b64decode(encodedUsername);
      const whispers = buildPlayerWhisperCommands(selectedUsername, interaction.fields.getTextInputValue('message_text'));
      const messageSender = whisperSenderFor(selectedUsername);
      if (whispers.length === 0) {
        await interaction.reply({ content: 'Message is empty.', flags: MessageFlags.Ephemeral });
        setTimeout(() => interaction.deleteReply().catch(() => {}), 5000);
      } else if (!messageSender || !isMinecraftPlayerOnline(selectedUsername)) {
        // The player (or every bot) is offline: the message waits in the dialog
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const whisperChannel = await getOrCreateWhisperChannel(interaction.user.id, interaction.user.tag, selectedUsername);
        if (!whisperChannel) {
          await interaction.editReply({ content: 'Message not sent: the player is offline and your dialog channel could not be created. Check DISCORD_DM_CATEGORY_ID.' });
          return;
        }
        await queueOfflineWhisper(whisperChannel, {
          username: selectedUsername,
          ownerId: interaction.user.id,
          sender: discordWhisperSender(interaction.member, interaction.user),
          texts: whispers.map(whisper => whisper.text),
          reason: messageSender ? 'offline' : 'no_bot'
        });
        await interaction.editReply({
          content: `${selectedUsername} is offline. The message waits in ${whisperChannel} and is sent when they join.`
        });
        setTimeout(() => interaction.deleteReply().catch(() => {}), 8000);
      } else {
        for (const whisper of whispers) {
          sendMinecraftChat(whisper.command, { bot: messageSender });
          // Mark outbound whisper(s) to suppress any unexpected public echoes
          markOutboundWhisper(selectedUsername, whisper.text);
        }
        console.log(`[Message] Whispered ${selectedUsername} (${whispers.length} line(s)) by ${interaction.user.tag}`);
        const displayMessage = whispers.map(whisper => whisper.text).join('\n');

        // Ensure private channel per user+target
        const whisperChannel = await getOrCreateWhisperChannel(interaction.user.id, interaction.user.tag, selectedUsername);
        if (!whisperChannel) {
          await interaction.reply({ content: 'Message sent in-game, but failed to create/find your private dialog channel. Check DISCORD_DM_CATEGORY_ID.', flags: MessageFlags.Ephemeral });
          return;
        }

        await interaction.reply({ content: 'Message sent.', flags: MessageFlags.Ephemeral });
        setTimeout(() => interaction.deleteReply().catch(() => {}), 1000);

        // Write conversation entry in the private channel with styling and auto-delete
        try {
          await postOutgoingDialogMessage(whisperChannel, {
            username: selectedUsername,
            sender: discordWhisperSender(interaction.member, interaction.user),
            text: displayMessage,
            via: messageSender.username
          });
          // Track channel for inbound replies routing
          setWhisperChannelMapping(interaction.user.id, selectedUsername, whisperChannel.id);
        } catch (e) {
          console.error('[Whisper] Failed to write to dialog channel:', e.message);
        }
      }
    } else if (interaction.isStringSelectMenu() && interaction.customId.startsWith('set_ttl_select_')) {
      await interaction.deferUpdate();
      const channelId = interaction.customId.replace('set_ttl_select_', '');
      const minutes = parseInt(interaction.values[0], 10);

      // The new idle length starts counting now; the header shows it
      const ttlMs = minutes * 60 * 1000;
      const dialogChannel = await discordClient.channels.fetch(channelId).catch(() => null);
      if (dialogChannel) await setDialogTtl(dialogChannel, ttlMs);

      await interaction.editReply({ 
        content: `${STATUS_EMOJIS.connected} Auto-delete time set to ${minutes >= 60 ? `${minutes / 60} hour${minutes !== 60 ? 's' : ''}` : `${minutes} minute${minutes !== 1 ? 's' : ''}`} of inactivity.`,
        components: []
      });
      setTimeout(() => interaction.deleteReply().catch(() => {}), 5000);
    } else if (interaction.isStringSelectMenu() && interaction.customId === 'message_select') {
      const encodedUsername = interaction.values[0];
      const selectedUsername = b64decode(encodedUsername);
      const modal = new ModalBuilder()
        .setCustomId(`message_modal_${encodedUsername}`)
        .setTitle(`Message to ${selectedUsername}`);

      const messageInput = new TextInputBuilder()
        .setCustomId('message_text')
        .setLabel('Message')
        .setPlaceholder(`Whisper to ${selectedUsername}`)
        .setStyle(TextInputStyle.Paragraph)
        .setMaxLength(1000)
        .setRequired(true);

      const actionRow = new ActionRowBuilder().addComponents(messageInput);
      modal.addComponents(actionRow);

      await interaction.showModal(modal);
    } else if (interaction.isStringSelectMenu() && interaction.customId === 'drop_select') {
      await interaction.deferUpdate();
      const encodedValue = interaction.values[0];
      const selectedValue = b64decode(encodedValue);
      const [slot, type, metadata] = selectedValue.split('_').map((v, i) => i === 2 ? parseInt(v) : v);
      const inventory = bot.inventory.items();
      const item = inventory.find(i => i.slot == slot && i.type == type && (i.metadata || 0) == metadata);
      if (!item) {
        await interaction.editReply({
          embeds: [{
            description: 'Item not found.',
            color: 16711680,
            timestamp: new Date()
          }],
          components: createAdminBackComponents()
        });
        return;
      }
      try {
        const targetUsername = await dropItemToNearestPlayer(item);
        console.log(`[Drop] Dropped ${item.count} x ${item.displayName || item.name} toward ${targetUsername || 'nearest player'} by ${interaction.user.tag}`);
        await interaction.editReply({
          embeds: [{
            title: 'Item Dropped',
            description: `Dropped ${item.count} x ${item.displayName || item.name}${targetUsername ? ` to ${targetUsername}` : ''}`,
            color: 65280,
            timestamp: new Date()
          }],
          components: createAdminBackComponents()
        });
      } catch (err) {
        console.error('[Drop] Error:', err.message);
        await interaction.editReply({
          embeds: [{
            description: `Failed to drop item: ${err.message}`,
            color: 16711680,
            timestamp: new Date()
          }],
          components: createAdminBackComponents()
        });
      }
    } else if (interaction.isStringSelectMenu() && interaction.customId === 'remove_mention_keyword_select') {
      await interaction.deferUpdate();
      
      const keyword = interaction.values[0];
      const result = await removeMentionKeyword(interaction.user.id, keyword);
      
      if (result.success && result.removed) {
        await interaction.editReply(withTemporaryFooter(
          await buildMentionKeywordsPayload(interaction.user.id, `${STATUS_EMOJIS.connected} Removed keyword "\`${keyword}\`"`),
          interaction.message.id
        ));
      } else {
        await interaction.editReply({
          embeds: [{
            title: '❌ Error',
            description: result.error || 'Failed to remove keyword',
            color: 16711680,
            timestamp: new Date()
          }]
        });
      }
    } else if (interaction.isStringSelectMenu() && interaction.customId === 'ignore_select') {
      await interaction.deferUpdate();
      const encodedUsername = interaction.values[0];
      const selectedUsername = b64decode(encodedUsername);
      if (!pool) {
        await interaction.editReply({
          embeds: [{
            description: 'Database not configured.',
            color: 16711680,
            timestamp: new Date()
          }],
          components: createAdminBackComponents()
        });
        return;
      }
      try {
        await addIgnoredPlayer(selectedUsername, interaction.user.tag);
        ignoredChatUsernames = await loadIgnoredChatUsernames();
        console.log(`[Ignore] Added ${selectedUsername} to ignore list by ${interaction.user.tag}`);
        await interaction.editReply(buildChatSettingsPayload(`${STATUS_EMOJIS.connected} Ignoring **${selectedUsername}** in chat.`));
      } catch (err) {
        console.error('[Ignore] Error:', err.message);
        await interaction.editReply({
          embeds: [{
            description: `Failed to add ${selectedUsername} to ignore list: ${err.message}`,
            color: 16711680,
            timestamp: new Date()
          }],
          components: createAdminBackComponents()
        });
      }
    } else if (interaction.isStringSelectMenu() && interaction.customId === 'unignore_select') {
      await interaction.deferUpdate();
      const encodedUsername = interaction.values[0];
      const selectedUsername = b64decode(encodedUsername);
      if (!pool) {
        await interaction.editReply({
          embeds: [{
            description: 'Database not configured.',
            color: 16711680,
            timestamp: new Date()
          }],
          components: createAdminBackComponents()
        });
        return;
      }
      try {
        const result = await removeIgnoredPlayer(selectedUsername);
        if (result.rowCount > 0) {
          ignoredChatUsernames = await loadIgnoredChatUsernames();
          console.log(`[Unignore] Removed ${selectedUsername} from ignore list by ${interaction.user.tag}`);
          await interaction.editReply(buildChatSettingsPayload(`${STATUS_EMOJIS.connected} No longer ignoring **${selectedUsername}**.`));
        } else {
          await interaction.editReply(buildChatSettingsPayload(`**${selectedUsername}** is not in the ignore list.`));
        }
      } catch (err) {
        console.error('[Unignore] Error:', err.message);
        await interaction.editReply({
          embeds: [{
            description: `Failed to remove ${selectedUsername} from ignore list: ${err.message}`,
            color: 16711680,
            timestamp: new Date()
          }],
          components: createAdminBackComponents()
        });
      }
    } else if (interaction.isStringSelectMenu() && interaction.customId.startsWith('delete_whitelist_select')) {

      try {
        await interaction.deferUpdate();
        

        const encodedUsername = interaction.values[0];
        const selectedUsername = b64decode(encodedUsername);
        

        try {
          const { whitelist, changed } = await removeUsernameFromWhitelist(selectedUsername);
          if (!changed) {
            await interaction.editReply({
              embeds: [{
                description: `${selectedUsername} is not in whitelist.`,
                color: 16776960,
                timestamp: new Date()
              }],
              components: createAdminBackComponents()
            });
            return;
          }

          // Update the message
          const addCandidates = getWhitelistAddCandidates();

          await interaction.editReply(
            buildWhitelistManagementView(whitelist, addCandidates, `${STATUS_EMOJIS.connected} Removed ${selectedUsername} from whitelist.`, 65280)
          );

        } catch (err) {
          console.error('[Whitelist Delete] Error:', err.message);

          try {
            await interaction.editReply({
              embeds: [{
                description: `Failed to remove ${selectedUsername} from whitelist: ${err.message}`,
                color: 16711680,
                timestamp: new Date()
              }],
              components: createAdminBackComponents()
            });
            
          } catch (finalErr) {
            console.error('Failed to send error reply:', finalErr.message);
            try {
              await interaction.followUp({
                content: `❌ Whitelist removal error: ${finalErr.message}`,
                flags: MessageFlags.Ephemeral
              });
              
            } catch (followUpErr) {
              console.error('All reply methods failed:', followUpErr.message);
            }
          }
        }
      } catch (outerErr) {
        console.error('Whitelist delete outer error:', outerErr.message);
        try {
          await interaction.reply({
            content: `❌ Critical whitelist error: ${outerErr.message}`,
              flags: MessageFlags.Ephemeral
          });
        } catch (replyErr) {
          console.error('Failed to send outer error reply:', replyErr.message);
        }
      }
    } else if (interaction.isModalSubmit() && interaction.customId === 'obsidian_farm_modal') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      if (interaction.user.id !== DISCORD_OWNER_ID) {
        await interaction.editReply({ embeds: [{ description: '❌ Only the owner can configure the obsidian farm.', color: 16711680, timestamp: new Date() }] });
        return;
      }
      const rawX = interaction.fields.getTextInputValue('farm_x').trim();
      const rawY = interaction.fields.getTextInputValue('farm_y').trim();
      const rawZ = interaction.fields.getTextInputValue('farm_z').trim();
      const x = Number(rawX), y = Number(rawY), z = Number(rawZ);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        await interaction.editReply({ embeds: [{ description: '❌ Invalid coordinates — X, Y and Z must be numbers.', color: 16711680, timestamp: new Date() }] });
        return;
      }
      farm.configure(x, y, z);
      try {
        await persistObsidianFarmCoordinates();
        const result = await startConfiguredObsidianFarm();
        await interaction.editReply({
          embeds: [buildObsidianStartEmbed(result.started, result.config)]
        });
      } catch (err) {
        await interaction.editReply({
          embeds: [{
            description: `❌ Obsidian farm could not start: ${err.message}`,
            color: 16711680,
            timestamp: new Date()
          }]
        });
        return;
      }
      await startTemporaryInteractionMessage(interaction);
    } else if (interaction.isStringSelectMenu() && interaction.customId.startsWith('add_whitelist_select')) {
      await interaction.deferUpdate();
      const encodedUsername = interaction.values[0];
      const selectedUsername = b64decode(encodedUsername);
      try {
        const { whitelist, changed } = await addUsernameToWhitelist(selectedUsername, interaction.user.tag);

        const addCandidates = getWhitelistAddCandidates();

        await interaction.editReply(
          buildWhitelistManagementView(
            whitelist,
            addCandidates,
            changed ? `${STATUS_EMOJIS.connected} Added ${selectedUsername} to whitelist.` : `${selectedUsername} is already in whitelist.`,
            changed ? 65280 : 16776960
          )
        );

      } catch (err) {
        console.error('[Whitelist Add] Error:', err.message);
        await interaction.editReply({
          embeds: [{
            description: `Failed to add ${selectedUsername}: ${err.message}`,
            color: 16711680,
            timestamp: new Date()
          }],
          components: createAdminBackComponents()
        });
      }
    }
  });

  discordClient.on('messageCreate', async message => {
    try {
      if (await discordPlaytimeImport.handle(message)) return;
    } catch (error) {
      console.error('[PlayerInfo] Discord lookup import failed:', error?.message || error);
      return;
    }
    if (message.author.bot) return;

    const trimmedContent = message.content.trim();
    if (
      message.guild &&
      message.channel.id === DISCORD_CHAT_CHANNEL_ID &&
      trimmedContent &&
      !trimmedContent.startsWith('!') &&
      !trimmedContent.startsWith('/')
    ) {
      growingChild?.learn({
        source: 'discord',
        authorId: message.author.id,
        authorName: message.member?.displayName || message.author.username,
        channelId: message.channel.id,
        channelName: message.channel.name || 'Discord channel',
        text: trimmedContent,
        addressed:
          Boolean(discordClient.user && message.mentions.users.has(discordClient.user.id)) ||
          /\b(?:wheatmagnate|magnate|child|бот|ребенок|ребёнок)\b/iu.test(trimmedContent)
      });
    }

    if (!message.guild) {
      if (message.author.id !== DISCORD_OWNER_ID) return;
      if (await handleGrowingChildFeedDM(message)) return;
      return;
    }

    // Dialog channel relay: convert plain text to /msg for the mapped Minecraft player
    for (const [key, channelId] of whisperChannels.entries()) {
      if (channelId === message.channel.id) {
        const [ownerId, mcUsername] = key.split(':');
        if (message.author.id !== ownerId) return; // Only channel owner can send

        // Each line becomes its own /msg; a leading /msg <user> typed by hand is dropped.
        const whispers = buildPlayerWhisperCommands(mcUsername, message.content);
        if (whispers.length === 0) return;

        // Lines go out now only while the player is seen online; the rest waits
        // in the dialog, greyed out, and is sent when they join
        const relaySender = whisperSenderFor(mcUsername);
        const playerOnline = isMinecraftPlayerOnline(mcUsername);
        const sentWhispers = [];
        if (relaySender && playerOnline) {
          for (const whisper of whispers) {
            if (!sendMinecraftChat(whisper.command, { bot: relaySender })) {
              console.error('[Whisper Relay] Failed to send message: no bot is in game.');
              break;
            }
            console.log(`[Whisper Relay] Sent to ${mcUsername}: ${whisper.text} (by ${message.author.tag})`);
            sentWhispers.push(whisper);
            // Mark outbound whisper to suppress any unexpected public echo
            markOutboundWhisper(mcUsername, whisper.text);
          }
        }
        const unsentWhispers = whispers.slice(sentWhispers.length);
        const sender = discordWhisperSender(message.member, message.author);

        try {
          if (sentWhispers.length > 0) {
            await postOutgoingDialogMessage(message.channel, {
              username: mcUsername,
              sender,
              text: sentWhispers.map(whisper => whisper.text).join('\n'),
              via: relaySender.username
            });
          }
          if (unsentWhispers.length > 0) {
            await queueOfflineWhisper(message.channel, {
              username: mcUsername,
              ownerId,
              sender,
              texts: unsentWhispers.map(whisper => whisper.text),
              reason: relaySender ? 'offline' : 'no_bot'
            });
            console.log(`[Whisper Relay] Queued ${unsentWhispers.length} line(s) for ${mcUsername} until they are online.`);
          }
        } catch (e) {
          console.error('[Whisper] Failed to mirror outbound message:', e.message);
          await message.reply({ content: 'Failed to show this message in the dialog; it was kept here.' }).catch(() => {});
          return;
        }

        // Always delete the original Discord message to keep channel clean
        try { 
          await message.delete(); 
        } catch (e) {
          console.error('[Whisper] Failed to delete original message:', e.message);
        }
        return;
      }
    }

    // Handle chat channel messages
    if (message.channel.id === DISCORD_CHAT_CHANNEL_ID) {
      if (!bot) return;
      const text = message.content.trim();
      if (text) {
        let username = message.author.username;
        // Escape @ symbols with zero-width space to prevent mentions
        username = username.replace(/@/g, '@\u200B');
        // Raw / and ! lines run as the bot itself, so only the owner may send them.
        if (isGameCommandText(text) && message.author.id !== DISCORD_OWNER_ID) {
          console.warn(`[Chat] Blocked game command "${text}" from ${message.author.tag}`);
          await message.delete().catch(() => {});
          const notice = await message.channel.send({
            embeds: [{
              description: `❌ <@${message.author.id}>, only the owner can send game commands (\`/\` or \`!\`) from Discord. Your message was not sent.`,
              color: 16711680
            }],
            allowedMentions: { users: [message.author.id] }
          }).catch(() => null);
          if (notice) setTimeout(() => notice.delete().catch(() => {}), 15_000);
          return;
        }
        const replyUsername = await getReplyMinecraftUsername(message);
        const gameText = replyUsername && !isGameCommandText(text)
          ? `${replyUsername} ${text}`
          : text;
        // Don't add username prefix for commands (starting with / or !)
        if (gameText.startsWith('/') || gameText.startsWith('!')) {
          const sentToGame = sendMinecraftChat(gameText);
          if (sentToGame) {
            recordGameChatMessage(username, gameText).catch(() => {});
          }
          console.log(`[Chat] Sent "${gameText}" by ${message.author.tag}`);
        } else {
          // Send without zero-width space so Minecraft chat is clean
          const sentToGame = sendMinecraftChat(`[${username}] ${gameText}`);
          if (sentToGame) {
            recordGameChatMessage(bot.username || 'WheatMagnate', `[${username}] ${gameText}`).catch(() => {});
          }
          console.log(`[Chat] Sent "[${username}] ${gameText}" by ${message.author.tag}`);
        }
        
        // Delete original message and send confirmation
        try {
          await message.delete();
        } catch (e) {
          console.error('[Chat] Failed to delete message:', e.message);
        }
        
        // Send confirmation showing what was sent to game
        try {
          await message.channel.send({
            embeds: [buildDiscordToGameEmbed({
              senderName: message.author.username,
              senderIconUrl: message.author.displayAvatarURL({ size: 64 }),
              text: gameText,
              isCommand: isGameCommandText(gameText),
              botName: bot?.username,
              botIconUrl: discordClient.user?.displayAvatarURL({ size: 64 })
            })],
            allowedMentions: { parse: [] }
          });
        } catch (e) {
          console.error('[Chat] Failed to send confirmation:', e.message);
        }
      }
      return;
    }

    if (message.channel.id !== DISCORD_CHANNEL_ID) return;

    if (message.content === '!wn') {
      if (!bot || !bot.entity) {
        await message.reply({
          embeds: [{
            description: 'Bot is offline.',
            color: 16711680,
            timestamp: new Date()
          }]
        });
        return;
      }
      const nearby = getNearbyPlayers();
      if (nearby.length === 0) {
        await message.reply({
          embeds: [{
            description: 'No one nearby.',
            color: 3447003,
            timestamp: new Date()
          }]
        });
      } else {
        await message.reply({
          embeds: [{
            title: `Nearby players (${nearby.length})`,
            description: nearby.map(p => `👤 **${p.username}** - ${p.distance} blocks`).join('\n'),
            color: 3447003,
            timestamp: new Date()
          }]
        });
      }
    }

    if (message.content === '!restart') {
      if (!(await isDefaultAccountEnabled())) {
        await message.reply(DISABLED_ACCOUNT_MESSAGE);
        return;
      }
      console.log(`[Command] restart by ${message.author.tag} via Discord`);
      lastCommandUser = message.author.tag;
      setDisconnectReason(`Restart requested by ${lastCommandUser}`);
      if (!bot) {
        shouldReconnect = true;
        createBot();
        await message.reply('Bot is offline. Started a new connection attempt.');
        return;
      }
      if (statusMessage) {
        statusMessage.edit({
          embeds: [{
            title: getServerStatusTitle(),
            description: `${STATUS_EMOJIS.update} Restarting... Requested by ${lastCommandUser}`,
            color: 16776960,
            timestamp: new Date()
          }],
          components: createStatusButtons()
        }).catch(console.error);
      }
      pauseMinecraftConnection('Restart command');
      shouldReconnect = true;
      createBot();
    }

    if (message.content === '!pause') {
      console.log(`[Command] pause until resume by ${message.author.tag} via Discord`);
      lastCommandUser = message.author.tag;
      shouldReconnect = false;
      clearReconnectTimer();
      clearResumeTimer();
      setDisconnectReason(`Paused by ${lastCommandUser}`);
      pauseMinecraftConnection('Pause until resume');
    }

    const pauseMatch = message.content.match(/^!pause\s+(\d+)$/);
    if (pauseMatch) {
      const minutes = parseInt(pauseMatch[1]);
      if (minutes > 0) {
        console.log(`[Command] pause ${minutes}m by ${message.author.tag} via Discord`);
        sendDiscordNotification(`Command: !pause ${minutes} by \`${message.author.tag}\` via Discord`, 16776960);
        shouldReconnect = false;
        clearReconnectTimer();
        setDisconnectReason(`Paused for ${minutes}m by ${message.author.tag}`);
        pauseMinecraftConnection(`Paused ${minutes}m`);
        scheduleResume(minutes * 60 * 1000, `[Bot] Paused for ${minutes} minutes.`);
        await message.reply(`Bot paused for ${minutes} minutes.`);
      }
    }

    if (message.content === '!resume') {
      if (!(await isDefaultAccountEnabled())) {
        await message.reply(DISABLED_ACCOUNT_MESSAGE);
        return;
      }
      setDisconnectReason(null);
      if (shouldReconnect) {
        await message.reply({
          embeds: [{
            description: 'Bot is already active or resuming.',
            color: 3447003,
            timestamp: new Date()
          }]
        });
        return;
      }
      console.log(`[Command] resume by ${message.author.tag} via Discord`);
      lastCommandUser = message.author.tag;
      await updateStatusMessage();
      resumeBot();
    }

    // Whitelist management via command
    const wlAddMatch = message.content.match(/^!whitelist\s+add\s+(\w+)$/i);
    if (wlAddMatch) {
      const targetUsername = wlAddMatch[1];
      try {
        const { changed, source } = await addUsernameToWhitelist(targetUsername, message.author.tag);

        await message.reply({
          embeds: [{
            title: 'Whitelist',
            description: changed ? `${STATUS_EMOJIS.connected} Added ${targetUsername} to whitelist (${source}).` : `No changes for ${targetUsername}.`,
            color: changed ? 65280 : 16776960,
            timestamp: new Date()
          }]
        });
      } catch (err) {
        console.error('[Whitelist Add Cmd] Error:', err.message);
        await message.reply({
          embeds: [{
            description: `Failed to add ${targetUsername}: ${err.message}`,
            color: 16711680,
            timestamp: new Date()
          }]
        });
      }
    }

    const allowMatch = message.content.match(/^!allow\s+(\w+)$/);
    if (allowMatch) {
      const targetUsername = allowMatch[1];
      try {
        if (!pool) {
          console.log('[DB] ❌ Database operation attempted but pool not available');
          await message.reply('Database not configured.');
          return;
        }
        await addUsernameToWhitelist(targetUsername, message.author.tag);
        console.log(`[Command] Added ${targetUsername} to whitelist by ${message.author.tag} via Discord`);
        sendDiscordNotification(`Command: !allow ${targetUsername} by \`${message.author.tag}\` via Discord`, 65280);
        await message.reply(`${targetUsername} added to whitelist.`);
      } catch (err) {
        console.error('[Command] Allow error:', err.message);
        sendDiscordNotification(`Failed to add ${targetUsername} to whitelist: \`${err.message}\``, 16711680);
        await message.reply(`Error adding ${targetUsername} to whitelist: ${err.message}`);
      }
    }

    const ignoreMatch = message.content.match(/^!ignore\s+(\w+)$/);
    if (ignoreMatch) {
      const targetUsername = ignoreMatch[1];
      if (!pool) {
        console.log('[DB] ❌ Database operation attempted but pool not available');
        await message.reply('Database not configured.');
        return;
      }
      try {
        await addIgnoredPlayer(targetUsername, message.author.tag);
        // Reload ignored
        ignoredChatUsernames = await loadIgnoredChatUsernames();
        console.log(`[Command] Added ${targetUsername} to ignore list by ${message.author.tag}`);
        await message.reply(`${STATUS_EMOJIS.connected} Added ${targetUsername} to ignore list.`);
      } catch (err) {
        console.error('[Command] Ignore error:', err.message);
        await message.reply(`Failed to add ${targetUsername} to ignore list: ${err.message}`);
      }
    }

    const unignoreMatch = message.content.match(/^!unignore\s+(\w+)$/);
    if (unignoreMatch) {
      const targetUsername = unignoreMatch[1];
      if (!pool) {
        console.log('[DB] ❌ Database operation attempted but pool not available');
        await message.reply('Database not configured.');
        return;
      }
      try {
        const result = await removeIgnoredPlayer(targetUsername);
        if (result.rowCount > 0) {
          // Reload ignored
          ignoredChatUsernames = await loadIgnoredChatUsernames();
          console.log(`[Command] Removed ${targetUsername} from ignore list by ${message.author.tag}`);
          await message.reply(`${STATUS_EMOJIS.connected} Removed ${targetUsername} from ignore list.`);
        } else {
          await message.reply(`${targetUsername} is not in ignore list.`);
        }
      } catch (err) {
        console.error('[Command] Unignore error:', err.message);
        await message.reply(`Failed to remove ${targetUsername} from ignore list: ${err.message}`);
      }
    }

    if (message.content.startsWith('!say ')) {
      if (!bot) {
        await message.reply('Bot is offline.');
        return;
      }
      const text = message.content.slice(5).trim();
      if (text) {
        const sentToGame = sendMinecraftChat(text);
        if (sentToGame && !text.startsWith('/') && !text.startsWith('!')) {
          recordGameChatMessage(bot.username || 'WheatMagnate', text).catch(() => {});
        }
        console.log(`[Command] Say "${text}" by ${message.author.tag} via Discord`);
        await message.reply({
          embeds: [{
            title: 'Message Sent to Minecraft',
            description: `Sent to Minecraft chat: "${text}"`,
            color: 65280,
            timestamp: new Date()
          }]
        });
      } else {
        await message.reply('Usage: !say <message>');
      }
    }

    // Debug command to get your Discord ID
    if (message.content === '!myid') {
      await message.reply(`Your Discord ID: ${message.author.id}\nMention test: <@${message.author.id}>`);
    }

    // Mention keywords management commands
    if (message.content.startsWith('!addkeyword ')) {
      const keyword = message.content.slice(12).trim().toLowerCase();
      if (!keyword) {
        await message.reply('Usage: !addkeyword <keyword>\nExample: !addkeyword ninja');
        return;
      }
      const result = await addMentionKeyword(message.author.id, keyword);
      if (result.success) {
        await message.reply({
          embeds: [{
            title: `${STATUS_EMOJIS.connected} Keyword Added`,
            description: `You will now be mentioned when someone says "${keyword}" in game chat.`,
            color: 65280,
            timestamp: new Date()
          }]
        });
      } else {
        await message.reply(`❌ Failed to add keyword: ${result.error}`);
      }
    }

    if (message.content.startsWith('!removekeyword ')) {
      const keyword = message.content.slice(15).trim().toLowerCase();
      if (!keyword) {
        await message.reply('Usage: !removekeyword <keyword>');
        return;
      }
      const result = await removeMentionKeyword(message.author.id, keyword);
      if (result.success) {
        if (result.removed) {
          await message.reply({
            embeds: [{
              title: `${STATUS_EMOJIS.connected} Keyword Removed`,
              description: `You will no longer be mentioned for "${keyword}".`,
              color: 65280,
              timestamp: new Date()
            }]
          });
        } else {
          await message.reply(`Keyword "${keyword}" was not in your list.`);
        }
      } else {
        await message.reply(`❌ Failed to remove keyword: ${result.error}`);
      }
    }

    if (message.content === '!keywords' || message.content === '!listkeywords') {
      const result = await getUserMentionKeywords(message.author.id);
      if (result.success) {
        if (result.keywords.length > 0) {
          await message.reply({
            embeds: [{
              title: `${STATUS_EMOJIS.whitelist} Your Mention Keywords`,
              description: `You will be mentioned when these words appear in game chat:\n\n${result.keywords.map(k => `• ${k}`).join('\n')}\n\nUse \`!addkeyword <word>\` to add more\nUse \`!removekeyword <word>\` to remove`,
              color: 3447003,
              timestamp: new Date()
            }]
          });
        } else {
          await message.reply({
            embeds: [{
              title: `${STATUS_EMOJIS.whitelist} Your Mention Keywords`,
              description: 'You have no keywords set.\n\nUse `!addkeyword <word>` to add keywords that will trigger a mention when said in game chat.\n\nExample: `!addkeyword ninja`',
              color: 16776960,
              timestamp: new Date()
            }]
          });
        }
      } else {
        await message.reply(`❌ Failed to get keywords: ${result.error}`);
      }
    }
  });

  // Some Discord applications publish a placeholder and then edit it with
  // the final Components V2/embed response. Observe edits as well as creates.
  discordClient.on('messageUpdate', async (_previousMessage, message) => {
    try {
      await discordPlaytimeImport.handle(message);
    } catch (error) {
      console.error('[PlayerInfo] Updated Discord lookup import failed:', error?.message || error);
    }
  });
}

// Send Microsoft auth link only to the configured owner's Discord DM.
async function sendOwnerDM(title, description, color = 16711680) {
  if (!DISCORD_OWNER_ID) return false;
  if (!discordClient?.isReady()) {
    pendingOwnerDMs.push({ title, description, color });
    return true;
  }
  try {
    const owner = await discordClient.users.fetch(DISCORD_OWNER_ID);
    if (!owner) return false;
    await owner.send({
      embeds: [{
        title,
        description,
        color,
        timestamp: new Date()
      }],
      components: [createDeleteDMRow()]
    });
    return true;
  } catch (err) {
    console.error('[Discord] Failed to DM owner:', err.message);
    return false;
  }
}

async function sendAuthLinkToDiscord(url) {
  if (!DISCORD_OWNER_ID || !discordClient) return;
  try {
    if (!discordClient.isReady()) {
      pendingAuthLinks.push(url);
      return;
    }
    const owner = await discordClient.users.fetch(DISCORD_OWNER_ID);
    if (owner) {
      const sentMessage = await owner.send({
        embeds: [{
          title: 'Microsoft Login',
          description: url,
          color: 16776960,
          timestamp: new Date()
        }],
        components: [createDeleteDMRow()]
      });
      authMessageIds.set(sentMessage.id, sentMessage.channelId);
    }
  } catch (e) {
    console.error('Failed to send auth link to Discord:', e.message);
  }
}

// Delete or neutralize previously sent Microsoft Login messages after successful sign-in
async function cleanupAuthMessages() {
  if (!discordClient || !discordClient.isReady()) return;
  if (authMessageIds.size === 0) return;
  try {
    for (const [id, channelId] of Array.from(authMessageIds.entries())) {
      try {
        const channel = await discordClient.channels.fetch(channelId);
        if (!channel || !channel.isTextBased()) continue;
        const msg = await channel.messages.fetch(id);
        // Remove buttons first to prevent further clicks
        try { await msg.edit({ components: [] }); } catch {}
        // Then delete the message
        await msg.delete();
      } catch {}
      authMessageIds.delete(id);
    }
  } catch (e) {
    console.error('[Discord] cleanupAuthMessages failed:', e.message);
  }
}

// Hook stdout/stderr to capture Microsoft login links (otc code)
(function hookStdStreamsForAuthLinks() {
  const AUTH_LINK_REGEX = /https?:\/\/(?:www\.)?microsoft\.com\/link\?otc=([A-Z0-9]{8})/i;
  const AUTH_CODE_REGEX = /use\s+the\s+code\s+([A-Z0-9]{8})/i;
  const MSA_SIGNED_REGEX = /\[msa\]\s+Signed in with Microsoft/i;
  const BASE_URL = 'https://microsoft.com/link?otc=';

  function intercept(chunk) {
    try {
      const str = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      let m = str.match(AUTH_LINK_REGEX);
      if (m) {
        const code = m[1].toUpperCase();
        if (!sentAuthCodes.has(code)) {
          sentAuthCodes.add(code);
          sendAuthLinkToDiscord(BASE_URL + code);
        }
        return;
      }
      m = str.match(AUTH_CODE_REGEX);
      if (m) {
        const code = m[1].toUpperCase();
        if (!sentAuthCodes.has(code)) {
          sentAuthCodes.add(code);
          sendAuthLinkToDiscord(BASE_URL + code);
        }
        return;
      }
      // When Coolify logs indicate Microsoft sign-in success, cleanup auth messages
      if (MSA_SIGNED_REGEX.test(str)) {
        cleanupAuthMessages();
      }
    } catch {}
  }

  const origStdoutWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = function(chunk, encoding, cb) {
    intercept(chunk);
    return origStdoutWrite(chunk, encoding, cb);
  };

  const origStderrWrite = process.stderr.write.bind(process.stderr);
  process.stderr.write = function(chunk, encoding, cb) {
    intercept(chunk);
    return origStderrWrite(chunk, encoding, cb);
  };
})();

let multiAccountShuttingDown = false;
async function preparePrimaryBotForShutdown() {
  const currentBot = bot;
  const farmStatus = farm.getStatus();
  const resumeAfterRedeploy = Boolean(farmStatus.enabled || obsidianStats.desiredEnabled);
  const shouldProtectFarm = Boolean(currentBot?.entity && resumeAfterRedeploy);

  clearIntervals();
  followFeature.stop();
  stoneMiner.detachBot();
  trader.detachBot();
  clearTimeout(stoneMinerFlushTimer);
  stoneMinerFlushTimer = null;
  await flushStoneMinerBlocks().catch(() => {});
  // Let an in-flight cycle reach a safe boundary before the lever click below.
  const farmIdle = farm.suspend();

  // The loop is physically paused for the old process, but its durable intent
  // remains enabled. Serialize it behind final mining writes so the new
  // process reliably resumes only after connecting and protecting startup.
  if (resumeAfterRedeploy) obsidianStats.desiredEnabled = true;
  const persistResumeIntent = resumeAfterRedeploy
    ? obsidianStatsWriteQueue.then(() => setObsidianFarmDesiredEnabled(true))
    : Promise.resolve();

  let leverProtected = null;
  if (shouldProtectFarm) {
    try {
      await farmIdle;
      leverProtected = Boolean(await primaryProtectionLever.setState(currentBot, true));
      if (!leverProtected) {
        console.error(`[Shutdown] Primary Obsidian Farm protection was not confirmed: ${primaryProtectionLever.getLastFailure?.() || 'unknown reason'}.`);
      }
    } catch (error) {
      leverProtected = false;
      console.error(`[Shutdown] Primary Obsidian Farm protection failed: ${error?.message || String(error)}`);
    }
  }
  await persistResumeIntent;
  console.log(`[Shutdown] Primary Obsidian Farm: wasRunning=${Boolean(farmStatus.enabled)}, protected=${leverProtected}, resumeAfterRedeploy=${resumeAfterRedeploy}.`);
  return { accountId: DEFAULT_ACCOUNT_ID, farmStopped: Boolean(farmStatus.enabled), leverProtected, resumeAfterRedeploy };
}

async function shutdownAllAccounts(signal) {
  if (multiAccountShuttingDown) return;
  multiAccountShuttingDown = true;
  console.log(`[Shutdown] ${signal}: stopping Minecraft account runtimes.`);
  shouldReconnect = false;
  playerInfoBackfill.stop();
  playerInfoFirstJoinCheck?.stop();
  clearReconnectTimer();
  clearResumeTimer();

  // PT persistence and physical farm protection use independent resources and
  // run together, keeping the graceful path inside a typical deploy deadline.
  const preparationResults = await Promise.allSettled([
    withTimeout(preparePrimaryBotForShutdown(), 8_000, 'Primary Obsidian Farm shutdown preparation timed out'),
    multiBotManager
      ? withTimeout(multiBotManager.prepareForShutdown({ timeoutMs: 7_500 }), 8_000, 'Managed Obsidian Farm shutdown preparation timed out')
      : Promise.resolve([]),
    withTimeout(
      syncWhitelistPlaytime([], { allowEmptySnapshot: true, final: true }),
      5_000,
      'Final playtime flush timed out'
    )
  ]);
  for (const [index, result] of preparationResults.entries()) {
    if (result.status !== 'rejected') continue;
    const label = index === 2 ? 'Final playtime flush' : 'Farm preparation';
    console.error(`[Shutdown] ${label}:`, result.reason?.message || result.reason);
  }

  const managedPreparation = preparationResults[1];
  let protectedFarmCount = preparationResults[0]?.status === 'fulfilled' && preparationResults[0].value?.leverProtected
    ? 1
    : 0;
  if (managedPreparation?.status === 'fulfilled') {
    for (const result of managedPreparation.value) {
      if (result.status === 'rejected') {
        console.error('[Shutdown] Managed Obsidian Farm protection failed:', result.reason?.message || result.reason);
        continue;
      }
      if (!result.value) continue;
      if (result.value.leverProtected) protectedFarmCount++;
      const log = result.value.leverProtected === false ? console.error : console.log;
      log(`[Shutdown] Managed Obsidian Farm ${result.value.accountId}: wasRunning=${result.value.farmStopped}, protected=${result.value.leverProtected}.`);
    }
  }

  const managedPersistence = multiBotManager
    ? multiBotManager.getAllContexts()
      .filter(context => !context.isPrimary && typeof context.flushFarmPersistence === 'function')
      .map(context => context.flushFarmPersistence())
    : [];
  const managedPersistencePromise = withTimeout(
    Promise.allSettled(managedPersistence),
    2_000,
    'Managed farm resume intent persistence timed out'
  ).catch(error => console.error('[Shutdown] Managed farm resume intent persistence:', error.message));

  const farmSettlePromise = protectedFarmCount > 0
    ? sleep(SHUTDOWN_FARM_SETTLE_MS).then(() => {
        console.log(`[Shutdown] Protection levers remained engaged for ${SHUTDOWN_FARM_SETTLE_MS / 1000} seconds before disconnect.`);
      })
    : Promise.resolve();
  await Promise.all([managedPersistencePromise, farmSettlePromise]);

  if (bot) safelyCloseMinecraftBot(bot, 'Process shutdown');
  await multiBotManager?.shutdown({ prepare: false }).catch(error => console.error('[Shutdown] Managed runtimes:', error.message));
  await resetAccountRuntimeStatusesForShutdown().catch(error => console.error('[Shutdown] Runtime status reset:', error.message));
  discordClient?.destroy?.();
  await (pool?.end?.() || Promise.resolve()).catch(() => {});
  process.exit(0);
}

async function resetAccountRuntimeStatusesForShutdown() {
  if (!pool) return;
  await pool.query(`
    UPDATE bot_account_runtime_state runtime
    SET status='stopped',current_task='idle',last_error=NULL,started_at=NULL,updated_at=NOW(),
        status_payload=COALESCE(runtime.status_payload,'{}'::jsonb) || jsonb_build_object(
          'connected',false,'lifecycle','offline','status','stopped','task','idle',
          'health',NULL,'food',NULL,'ping',NULL,'nearbyPlayers','[]'::jsonb,'observedAt',NOW()
        )
    FROM bot_accounts account
    WHERE runtime.account_id=account.id AND account.deleted_at IS NULL
  `);
}
// Keep the listeners installed while graceful shutdown is in progress. A
// repeated signal must not restore Node's default immediate-exit behaviour and
// interrupt a lever action halfway through.
process.on('SIGINT', () => shutdownAllAccounts('SIGINT'));
process.on('SIGTERM', () => shutdownAllAccounts('SIGTERM'));
