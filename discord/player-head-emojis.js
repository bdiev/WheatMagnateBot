'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { STATUS_EMOJIS } = require('./emojis');
const { preparePlayerHeadEmojiImage } = require('./player-head-image');
const { resolveMinecraftProfile } = require('../minecraft/profile-identity');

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
const PLAYER_HEAD_EMOJI_SEED = [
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
];

function normalizePlayerHeadUsername(username) {
  return String(username || '').trim().toLowerCase();
}

/**
 * Whitelisted players' heads as the bot's application emojis: created on demand,
 * kept in step with the players' skins and deleted with the whitelist entry.
 *
 * channelId         a channel of the guild that may still hold emojis from before application emojis
 * getDiscordClient  the Discord client, possibly not connected yet
 * getWhitelist      the current whitelist usernames
 * refreshWhitelist  reloads that whitelist from the database, if there is one
 */
function createPlayerHeadEmojis({ channelId, getDiscordClient, getWhitelist, refreshWhitelist }) {
  const PLAYER_HEAD_EMOJIS = new Map(PLAYER_HEAD_EMOJI_SEED);
  const PLAYER_HEAD_SKIN_HASHES = new Map();
  const pendingPlayerHeadEmojiImports = new Set();
  const failedPlayerHeadEmojiImports = new Set();
  const playerHeadEmojiOperationChains = new Map();
  let playerHeadEmojiSyncPromise = null;

  loadPlayerHeadEmojiCache();
  loadPlayerHeadSkinHashes();

  function getPlayerHeadEmoji(username) {
    const key = normalizePlayerHeadUsername(username);
    const isWhitelisted = getWhitelist().some(name => normalizePlayerHeadUsername(name) === key);
    if (!isWhitelisted) return STATUS_EMOJIS.players;

    const emoji = PLAYER_HEAD_EMOJIS.get(key);
    if (emoji) return emoji;

    queuePlayerHeadEmojiImport(username);
    return STATUS_EMOJIS.players;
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
    const isWhitelisted = getWhitelist().some(name => normalizePlayerHeadUsername(name) === key);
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
    if (!channelId || !getDiscordClient()?.isReady?.()) return null;
    const channel = await getDiscordClient().channels.fetch(channelId).catch(() => null);
    return channel?.guild || null;
  }

  async function getPlayerHeadApplicationEmojiManager() {
    if (!getDiscordClient()?.isReady?.()) return null;
    return getDiscordClient().application?.emojis || null;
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
    if (!getWhitelist().some(name => normalizePlayerHeadUsername(name) === key)) return null;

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
      await refreshWhitelist();
      const whitelistByKey = new Map(
        getWhitelist().map(username => [normalizePlayerHeadUsername(username), String(username).trim()])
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
      if (author?.id !== getDiscordClient().user.id) continue;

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

  // A re-added player must receive a fresh emoji even if a previous Discord
  // deletion was delayed or the new skin happens to have the same pixels.
  async function recreatePlayerHeadEmoji(username) {
    const key = normalizePlayerHeadUsername(username);
    failedPlayerHeadEmojiImports.delete(key);
    PLAYER_HEAD_SKIN_HASHES.delete(key);
    savePlayerHeadSkinHashes();
    return synchronizePlayerHeadEmoji(username, { forceRecreate: true });
  }

  return {
    deletePlayerHeadEmoji,
    formatPlayerHeadName,
    getPlayerHeadEmoji,
    migratePlayerHeadEmojisToApplication,
    reconcileWhitelistedPlayerHeadEmojis,
    recreatePlayerHeadEmoji,
    redrawRequestedPlayerHeadEmojis
  };
}

module.exports = { PLAYER_HEAD_SKIN_SYNC_INTERVAL_MS, createPlayerHeadEmojis, normalizePlayerHeadUsername };
