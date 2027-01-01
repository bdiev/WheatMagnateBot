'use strict';

const { resolveOfficialMinecraftSkin } = require('../site/minecraft-avatar');

const MAX_KNOWN = 500;

/**
 * Addresses of player heads that change with the skin. Discord keeps a picture
 * for as long as its address stays the same, so an address with only the name in
 * it goes on showing the old skin.
 *
 * headUrl(name) answers at once and looks the skin up in the background: for
 * messages that are edited regularly. headUrl.load(player) waits for the skin,
 * though not for long: for cards that are sent once.
 */
function createHeadUrl({ resolveSkin = resolveOfficialMinecraftSkin, now = Date.now, ttlMs = 5 * 60_000, retryMs = 60_000, waitMs = 3_000 } = {}) {
  const known = new Map();

  function look({ username, uuid = null }) {
    const key = String(uuid || username).toLowerCase();
    const entry = known.get(key) || { hash: null, nextAt: 0, pending: null };
    // The one asked for last goes to the end, the oldest is dropped
    known.delete(key);
    known.set(key, entry);
    if (known.size > MAX_KNOWN) known.delete(known.keys().next().value);
    if (!entry.pending && now() >= entry.nextAt) {
      entry.nextAt = now() + retryMs;
      entry.pending = resolveSkin({ username, uuid, signal: AbortSignal.timeout(8_000) }).then(({ textureHash }) => {
        entry.hash = textureHash;
        entry.nextAt = now() + ttlMs;
      }).catch(() => { /* Mojang is out of reach: the last known skin stays */ }).finally(() => { entry.pending = null; });
    }
    return entry;
  }

  const address = (entry, { username, uuid }) => entry.hash
    ? `https://mc-heads.net/avatar/${entry.hash}/128.png`
    : `https://minotar.net/helm/${encodeURIComponent(uuid || username)}/128.png`;

  const headUrl = username => address(look({ username }), { username });
  headUrl.load = async player => {
    const entry = look(player);
    if (entry.pending) {
      let timer;
      await Promise.race([entry.pending, new Promise(resolve => { timer = setTimeout(resolve, waitMs); })]);
      clearTimeout(timer);
    }
    return address(entry, player);
  };
  return headUrl;
}

module.exports = { createHeadUrl };
