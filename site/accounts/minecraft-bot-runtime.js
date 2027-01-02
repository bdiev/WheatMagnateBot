'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { BotContext } = require('./bot-context');
const { createModulesForBot } = require('./module-registry');
const { disconnectReasonText } = require('../../minecraft-chat-component');
const { findSafeFood, foodDisconnectReason, watchFoodDepletion } = require('../../minecraft/food-safety');
const {
  getServerRestartDateParts,
  isRestartPreparationWindow,
  isPostRestartStartupWindow
} = require('../../features/obsidianFarm/restart-schedule');
const {
  MAX_FARM_PING_MS,
  botPingMs,
  createFarmPingMonitor
} = require('../../features/obsidianFarm/ping-protection');

const TASKS = new Set(['obsidian','observe','follow','kill_aura','stone_miner','trader','mapartist','area_explorer','pearl_loader','chat','idle','paused']);
const STABLE_CONNECTION_RESET_MS = 60_000;

// The same Microsoft flow and cache files as minecraft-protocol, so a later
// connection finds these tokens and asks for no code.
function createMicrosoftAuthflow({ username, profilesFolder, onMsaCode }) {
  const { Authflow, Titles } = require('prismarine-auth');
  return new Authflow(username, profilesFolder, {
    authTitle: Titles.MinecraftNintendoSwitch, deviceType: 'Nintendo', flow: 'live'
  }, onMsaCode);
}

function compactInventoryItem(item) {
  if (!item) return null;
  const maxDurability = Number(item.maxDurability);
  const durabilityUsed = Number(item.durabilityUsed);
  return {
    name:item.name,displayName:item.displayName || item.name,count:item.count,slot:item.slot,
    maxDurability:maxDurability>0?maxDurability:null,
    durabilityUsed:Number.isFinite(durabilityUsed)?durabilityUsed:null,
    remainingPercent:maxDurability>0&&Number.isFinite(durabilityUsed)
      ?Math.max(0,Math.min(100,((maxDurability-durabilityUsed)/maxDurability)*100))
      :null
  };
}

class MinecraftBotRuntime extends BotContext {
  constructor({ account, botFactory, moduleFactory = createModulesForBot, moduleOptions = {}, killAuraFactory = null, authflowFactory = createMicrosoftAuthflow, authCacheRoot = path.join('data', 'auth-cache'), authCacheStore = null, reconnectBackoffMs, obsidianResumeRetryMs = 5000, isWhitelisted = () => false, dangerRadius = 32, now = () => new Date() } = {}) {
    super({ account });
    if (!account?.id) throw new Error('Runtime requires an account.');
    if (typeof botFactory !== 'function') throw new Error('Runtime requires a Mineflayer factory.');
    this.botFactory = botFactory;
    this.authflowFactory = authflowFactory;
    this.pendingSignIn = null;
    this.authCacheRoot = path.resolve(authCacheRoot);
    this.authCachePath = path.resolve(this.authCacheRoot, account.id);
    this.authCacheStore = authCacheStore;
    this.reconnectBackoffMs = reconnectBackoffMs || account.reconnectBackoffMs || 5000;
    this.isWhitelisted = isWhitelisted;
    this.dangerRadius = Math.max(1,Number(dangerRadius) || 32);
    this.status = 'stopped';
    this.task = 'idle';
    this.startedAt = null;
    // When this connection's player came into the world; null while not in game
    this.spawnedAt = null;
    this.reconnectTimer = null;
    this.intervals = new Set();
    this.destroyed = false;
    this.startPromise = null;
    this.intentionalStop = false;
    this.eatingBot = null;
    this.lastThreat = null;
    this.securityDisconnectPending = false;
    this.lastMonitorStatusAt = 0;
    this.nearbySnapshot = [];
    this.reconnectAttempts = 0;
    this.obsidianResumeRetryMs = Math.max(25, Number(obsidianResumeRetryMs) || 5000);
    this.obsidianResumePromise = null;
    this.obsidianStartPromise = null;
    this.obsidianStartGeneration = 0;
    this.nextObsidianResumeAt = 0;
    this.safetyLockout = false;
    this.lastEatErrorAt = 0;
    this.now = typeof now === 'function' ? now : () => new Date();
    this.restartProtectionDateKey = null;
    this.restartProtectionPromise = null;
    // Kyiv date of a spawn inside the post-restart startup window. Such a
    // connection already sees the restarted server, so failed farm resumes
    // keep retrying instead of waiting for the restart window to end.
    this.postRestartSpawnDateKey = null;
    this.farmPausedForHighPing = false;
    this.farmPingMonitor = createFarmPingMonitor();
    this.connectionGate = connect => connect();
    const resolvedModuleOptions = { ...moduleOptions };
    if (typeof killAuraFactory === 'function') resolvedModuleOptions.killAuraFactory = killAuraFactory;
    this.modules = moduleFactory(this, resolvedModuleOptions);
    // Compatibility aliases for existing callers while ownership now lives in
    // context.modules and every value is account-local.
    this.obsidianFarm = this.modules.obsidianFarm;
    this.killAura = this.modules.killAura;
    this.follow = this.modules.follow;
    this.stoneMiner = this.modules.stoneMiner;
    this.trader = this.modules.trader;
    // Only an account with the Mapartist role has it
    this.mapartist = this.modules.mapartist;
    // Only an account with the Area Explorer role has it
    this.areaExplorer = this.modules.areaExplorer;
  }

  canResumeFarmAt(dateParts) {
    return !isRestartPreparationWindow(dateParts) || this.postRestartSpawnDateKey === dateParts.dateKey;
  }

  clearRuntimeIntervals() { for (const timer of this.intervals) clearInterval(timer); this.intervals.clear(); }
  scheduleReconnect(delay = this.reconnectBackoffMs) {
    if (this.destroyed || this.intentionalStop || this.safetyLockout || this.reconnectTimer) return;
    this.status = 'connecting';
    this.setLifecycle('reconnecting');
    this.emit('status',this.getStatus());
    const requestedDelay = Math.max(1000,Number(delay) || this.reconnectBackoffMs);
    const reconnectDelay = requestedDelay >= 30000 ? requestedDelay : Math.min(60000,requestedDelay*(2**Math.min(this.reconnectAttempts,4)));
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.destroyed && !this.intentionalStop && !this.bot) this.start().catch(error => {
        this.lastError = error?.message || String(error);
        this.status = 'error';
        this.emit('status',this.getStatus());
        this.scheduleReconnect();
      });
    },reconnectDelay+Math.floor(Math.random()*750));
  }

  // Off the server now, and back after the delay
  leaveFor(delayMs, reason = 'Leaving for a while') {
    const bot = this.bot;
    if (!bot || this.destroyed || this.intentionalStop) return;
    this.reconnectDelayOnce = Math.max(30_000, Number(delayMs) || 0);
    this.lastError = reason;
    try { bot.quit?.(reason); } catch { bot.end?.(reason); }
  }

  // The modules that move the bot would drop a flying explorer out of the sky
  assertNotExploring() {
    if (this.areaExplorer?.isBusy?.()) throw new Error('Stop the Area Explorer first: the bot is on a flight.');
  }

  nearbyPlayers() {
    const bot = this.bot;
    if (!bot?.entity?.position) return [];
    return Object.values(bot.entities || {}).filter(entity => entity?.type === 'player' && entity.username && entity.username !== bot.username && entity.position)
      .map(entity => ({
        username:entity.username,
        uuid:entity.uuid || bot.players?.[entity.username]?.uuid || null,
        distance:Number(this.bot.entity.position.distanceTo(entity.position).toFixed(1))
      }))
      .sort((a,b) => a.distance-b.distance);
  }

  startAfkMonitors() {
    this.clearRuntimeIntervals();
    const timer = setInterval(() => this.runAfkChecks().catch(error => this.emit('monitor-error',error)),1500);
    this.intervals.add(timer);
  }

  protectFromHunger(bot) {
    if (this.bot !== bot || this.intentionalStop || this.safetyLockout) return false;
    const reason = foodDisconnectReason(bot);
    if (!reason) return false;
    this.lastError = reason;
    this.stop(reason, { finalTask: 'idle' }).catch(error => this.emit('monitor-error', error));
    return true;
  }

  protectFarmForScheduledRestart(bot = this.bot, date = this.now()) {
    const farmStatus = this.obsidianFarm?.getStatus?.();
    const dateParts = getServerRestartDateParts(date);
    if (
      bot !== this.bot ||
      !bot?.entity ||
      !farmStatus?.desiredEnabled ||
      !isRestartPreparationWindow(dateParts) ||
      this.restartProtectionDateKey === dateParts.dateKey
    ) return Promise.resolve(false);

    // Mark the date before starting world interactions so overlapping monitor
    // ticks cannot queue the lever action more than once.
    this.restartProtectionDateKey = dateParts.dateKey;
    this.obsidianFarm.pauseForServerRestart?.();
    this.emit('status', this.getStatus());

    const attempt = Promise.resolve()
      .then(() => this.obsidianFarm.setProtectionLeverState(true, bot))
      .then(() => {
        if (this.bot === bot) {
          this.emit('status', this.getStatus());
          this.emit('restart-protection', { accountId:this.account.id,dateKey:dateParts.dateKey,protected:true });
        }
        return true;
      })
      .catch(error => {
        if (this.bot === bot) {
          this.lastError = `Scheduled restart protection failed: ${error?.message || String(error)}`;
          this.emit('status', this.getStatus());
          this.emit('restart-protection', { accountId:this.account.id,dateKey:dateParts.dateKey,protected:false,error:this.lastError });
        }
        return false;
      })
      .finally(() => {
        if (this.restartProtectionPromise === attempt) this.restartProtectionPromise = null;
      });
    this.restartProtectionPromise = attempt;
    return attempt;
  }

  async runAfkChecks() {
    const bot = this.bot;
    if (!bot?.entity) return;
    this.nearbySnapshot = this.nearbyPlayers();
    if (Date.now()-this.lastMonitorStatusAt >= 5000) {
      this.lastMonitorStatusAt = Date.now();
      this.emit('status',this.getStatus());
    }
    const threat = this.nearbySnapshot.find(player => player.distance <= this.dangerRadius && !this.isWhitelisted(player.username, player.uuid));
    // An explorer flying past somebody stays away for a while and goes on with its run
    if (threat && this.areaExplorer?.escape?.(`${threat.username} is ${threat.distance} blocks away.`)) return;
    if (threat) {
      this.lastThreat = {...threat,detectedAt:new Date().toISOString()};
      this.lastError = `Non-whitelisted player nearby: ${threat.username} (${threat.distance} blocks)`;
      this.securityDisconnectPending = true;
      // Do not repeatedly reconnect into the same player. A deliberate Start or
      // Restart from the control panel clears this lockout.
      this.safetyLockout = true;
      this.status = 'stopped';
      this.clearRuntimeIntervals();
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
      this.emit('security-disconnect',{accountId:this.account.id,...this.lastThreat});
      this.emit('status',this.getStatus());
      try { bot.quit?.(`Non-whitelisted player nearby: ${threat.username}`); } catch { bot.end?.('Safety disconnect'); }
      return;
    }
    if (this.protectFromHunger(bot)) return;
    const ping = botPingMs(bot);
    const farmBeforePingCheck = this.obsidianFarm?.getStatus?.() || {};
    if (!farmBeforePingCheck.desiredEnabled) {
      this.farmPausedForHighPing = false;
      this.farmPingMonitor.reset();
    } else {
      const pingState = this.farmPingMonitor.observe(ping);
      if (pingState.tooHigh) {
        if (pingState.pauseConfirmed && farmBeforePingCheck.enabled) this.obsidianFarm.pauseForHighPing?.();
        if (pingState.pauseConfirmed && !this.farmPausedForHighPing) {
          this.farmPausedForHighPing = true;
          this.lastError = `Obsidian Farm paused: ping ${Math.round(ping)} ms stayed above ${MAX_FARM_PING_MS} ms for ${Math.round(pingState.highForMs / 1000)}s.`;
          this.emit('status', this.getStatus());
        }
        return;
      }
      if (this.farmPausedForHighPing) {
        if (!pingState.recoveryConfirmed) return;
        const recoveryDateParts = getServerRestartDateParts(this.now());
        if (!this.canResumeFarmAt(recoveryDateParts)) return;
        this.farmPausedForHighPing = false;
        if (/Obsidian Farm paused: ping/i.test(this.lastError || '')) this.lastError = null;
        this.nextObsidianResumeAt = 0;
        this.emit('status', this.getStatus());
        this.retryDesiredObsidian(bot);
        return;
      }
    }
    const restartNow = this.now();
    const restartDateParts = getServerRestartDateParts(restartNow);
    await this.protectFarmForScheduledRestart(bot, restartNow);
    if (bot !== this.bot) return;
    const farmStatus = this.obsidianFarm?.getStatus?.();
    if (
      farmStatus?.desiredEnabled &&
      !farmStatus.enabled &&
      this.task !== 'paused' &&
      this.canResumeFarmAt(restartDateParts) &&
      Date.now() >= this.nextObsidianResumeAt
    ) {
      this.retryDesiredObsidian(bot);
    }
    if (!Number.isFinite(bot.food) || bot.food >= 18 || this.eatingBot === bot) return;
    const food = findSafeFood(bot);
    if (!food || typeof bot.equip !== 'function' || typeof bot.consume !== 'function') return;
    this.eatingBot = bot;
    try {
      await bot.equip(food,'hand');
      // The connection or hunger level may have changed while equip was pending.
      if (this.bot !== bot || !bot.entity || bot.food >= 20) return;
      await bot.consume();
    } catch (error) {
      if (this.bot !== bot) return;
      // Consumption failures are normally transient (movement, lag, inventory
      // update). Surface them without taking the whole AFK monitor down.
      this.lastError = `Auto-eat failed: ${error?.message || String(error)}`;
      if (Date.now()-this.lastEatErrorAt >= 10000) {
        this.lastEatErrorAt = Date.now();
        this.emit('monitor-error',error);
        this.emit('status',this.getStatus());
      }
    }
    finally {
      if (this.eatingBot === bot) this.eatingBot = null;
    }
  }

  retryDesiredObsidian(bot = this.bot) {
    if (this.obsidianResumePromise) return this.obsidianResumePromise;
    const farmStatus = this.obsidianFarm?.getStatus?.();
    if (
      bot !== this.bot ||
      !bot?.entity ||
      !farmStatus?.desiredEnabled ||
      farmStatus.enabled ||
      this.task === 'paused'
    ) return Promise.resolve(farmStatus || null);

    this.nextObsidianResumeAt = Date.now() + this.obsidianResumeRetryMs;
    const attempt = Promise.resolve()
      .then(() => this.obsidianFarm.onSpawn(bot))
      .then(status => {
        if (this.bot !== bot || !bot.entity) return status;
        const current = this.obsidianFarm.getStatus();
        if (!current.desiredEnabled) return current;
        if (!current.enabled) throw new Error('Obsidian Farm cannot resume: farm loop is not enabled.');
        this.task = 'obsidian';
        this.status = 'connected';
        this.lastError = null;
        this.nextObsidianResumeAt = 0;
        this.emit('status', this.getStatus());
        return current;
      })
      .catch(error => {
        if (this.bot === bot && bot.entity && this.obsidianFarm?.getStatus?.().desiredEnabled) {
          this.lastError = error?.message || String(error);
          this.status = 'connected';
          this.nextObsidianResumeAt = Date.now() + this.obsidianResumeRetryMs;
          this.emit('status', this.getStatus());
        }
        return null;
      })
      .finally(() => {
        if (this.obsidianResumePromise === attempt) this.obsidianResumePromise = null;
      });
    this.obsidianResumePromise = attempt;
    return attempt;
  }

  async start() {
    if (this.destroyed) throw new Error('Runtime has been destroyed.');
    if (this.startPromise) return this.startPromise;
    if (this.bot) return this.getStatus();
    // start() is an explicit operator action unless invoked by the reconnect
    // timer, which never runs while safetyLockout is set.
    this.safetyLockout = false;
    this.intentionalStop = false;
    this.nearbySnapshot = [];
    this.farmPausedForHighPing = false;
    this.farmPingMonitor.reset();
    this.status = 'connecting';
    this.setLifecycle(this.lifecycle === 'offline' ? 'reconnecting' : 'connecting');
    this.emit('status', this.getStatus());
    this.startPromise = this.connectionGate(async () => {
      await this.authCacheStore?.hydrate(this.account.id,this.authCachePath);
      return this.botFactory({
      username: this.account.username,
      host: this.account.host,
      port: this.account.port,
      version: this.account.minecraftVersion || false,
      auth: this.account.authType,
      profilesFolder: this.authCachePath,
      onMsaCode: code => this.emit('device-code', { accountId: this.account.id, ...code })
      });
    }).then(bot => {
      this.attachBot(bot);
      watchFoodDepletion(bot, current => this.protectFromHunger(current));
      this.startedAt = new Date();
      this.status = 'connecting';
      bot.once?.('spawn', async () => {
        const actualUsername = String(bot.username || '');
        if (actualUsername && actualUsername.toLowerCase() !== String(this.account.username).toLowerCase()) {
          const previousUsername = this.account.username;
          this.account.username = actualUsername;
          this.emit('profile-resolved', { accountId:this.account.id,previousUsername,username:actualUsername });
          if (this.status === 'error') return;
        }
        this.lastError = null;
        if (this.bot === bot) this.spawnedAt = Date.now();
        const restartDateParts = getServerRestartDateParts(this.now());
        this.postRestartSpawnDateKey = isPostRestartStartupWindow(restartDateParts)
          ? restartDateParts.dateKey
          : null;
        if (
          this.obsidianFarm?.getStatus?.().desiredEnabled &&
          isPostRestartStartupWindow(restartDateParts)
        ) {
          this.restartProtectionDateKey = restartDateParts.dateKey;
        }
        this.status = this.task === 'paused' ? 'paused' : 'connected';
        this.setLifecycle('online');
        if (this.bot !== bot) return;
        this.killAura?.attachBot(bot);
        try {
          await this.notifySpawn();
        } catch (error) {
          if (this.bot === bot) {
            this.lastError = error?.message || String(error);
            this.nextObsidianResumeAt = Date.now() + this.obsidianResumeRetryMs;
            this.emit('module-error', error);
          }
        }
        // A reconnect/stop may replace this Mineflayer instance while an
        // asynchronous module onSpawn hook is running. Never let the stale
        // spawn handler alter task state or create monitor intervals.
        if (this.bot !== bot) return;
        if (this.task !== 'paused') {
          this.task = this.obsidianFarm?.getStatus?.().enabled
            ? 'obsidian'
            : this.killAura?.getStatus?.().enabled
              ? 'kill_aura'
              : this.follow?.getStatus?.().enabled ? 'follow' : this.stoneMiner?.getStatus?.().enabled ? 'stone_miner' : this.trader?.getStatus?.().enabled ? 'trader' : this.mapartist?.getStatus?.().enabled ? 'mapartist' : this.areaExplorer?.getStatus?.().enabled ? 'area_explorer' : 'idle';
        }
        this.emit('status', this.getStatus());
        this.startAfkMonitors();
        if (this.authCacheStore) setTimeout(() => this.authCacheStore.persist(this.account.id,this.authCachePath).catch(error => this.emit('auth-cache-error',error)),1000);
      });
      bot.on?.('error', error => { this.lastError = error?.message || String(error); this.status = 'error'; this.emit('status', this.getStatus()); });
      bot.on?.('chat', (username, message) => {
        this.emit('chat', { accountId:this.account.id,username,message });
      });
      bot.on?.('playerJoined', player => {
        this.emit('player-joined', {
          accountId:this.account.id,
          username:player?.username || null,
          uuid:player?.uuid || null
        });
      });
      // Every bot answers its own private messages
      bot.on?.('whisper',(username,message) => this.emit('whisper',{accountId:this.account.id,username,message}));
      // The server's own words; the end of the connection that follows only says it closed
      let kicked = '';
      bot.on?.('kicked', reason => { kicked = disconnectReasonText(reason, bot.registry?.language); });
      bot.once?.('end', closed => {
        const reason = kicked || closed;
        const securityDisconnect = this.securityDisconnectPending;
        this.securityDisconnectPending = false;
        const connectedForMs = this.startedAt ? Math.max(0, Date.now()-this.startedAt.getTime()) : 0;
        if (connectedForMs >= STABLE_CONNECTION_RESET_MS) this.reconnectAttempts = 0;
        this.detachBot(bot);
        this.spawnedAt = null;
        this.nearbySnapshot = [];
        this.clearRuntimeIntervals();
        bot.removeAllListeners?.();
        if (!this.destroyed && !this.intentionalStop && !securityDisconnect && !this.safetyLockout) {
          this.lastError = `Disconnected: ${String(reason || 'Connection closed')}`;
          this.status = 'connecting';
          this.setLifecycle('reconnecting');
          const delay = this.reconnectDelayOnce || this.reconnectBackoffMs;
          this.reconnectDelayOnce = 0;
          this.scheduleReconnect(delay);
        } else {
          this.status = 'stopped';
          this.setLifecycle('offline');
        }
        this.emit('status',this.getStatus());
        this.emit('end', reason);
      });
      return this.getStatus();
    }).catch(error => {
      this.lastError = error?.message || String(error);
      this.status = 'error';
      this.emit('status', this.getStatus());
      // A connection can fail before Mineflayer returns a bot instance (for
      // example while restoring the Microsoft auth cache). In that case no
      // `end` event will arrive to schedule the normal reconnect path.
      this.scheduleReconnect();
      throw error;
    }).finally(() => { this.startPromise = null; });
    return this.startPromise;
  }

  get signingIn() { return Boolean(this.pendingSignIn); }

  // Microsoft sign-in without entering the game. It lasts until the code is
  // entered or expires; stop() calls it off.
  signIn() {
    if (this.destroyed) return Promise.reject(new Error('Runtime has been destroyed.'));
    if (this.pendingSignIn) return this.pendingSignIn.promise;
    if (this.account.authType !== 'microsoft' || this.bot || this.startPromise) return Promise.resolve(this.getStatus());
    const attempt = { cancelled:false, authflow:null, promise:null };
    this.pendingSignIn = attempt;
    attempt.promise = this.runSignIn(attempt).finally(() => {
      if (this.pendingSignIn === attempt) this.pendingSignIn = null;
    });
    return attempt.promise;
  }

  async runSignIn(attempt) {
    const username = this.account.username;
    try {
      await this.authCacheStore?.hydrate(this.account.id,this.authCachePath);
      if (attempt.cancelled) return this.getStatus();
      attempt.authflow = this.authflowFactory({
        username,
        profilesFolder:this.authCachePath,
        onMsaCode:code => {
          // Thrown into the flow: a cancelled sign-in must not wait for a new code
          if (attempt.cancelled) throw new Error('Microsoft sign-in was cancelled.');
          this.status = 'authorizing';
          this.emit('device-code', { accountId:this.account.id, ...code });
        }
      });
      const { profile } = await attempt.authflow.getMinecraftJavaToken({ fetchProfile:true });
      if (attempt.cancelled) return this.getStatus();
      if (!profile?.name) throw new Error('this Microsoft account has no Minecraft profile');
      await this.authCacheStore?.persist(this.account.id,this.authCachePath);
      if (attempt.cancelled) return this.getStatus();
      this.lastError = null;
      this.status = 'stopped';
      this.emit('signed-in', { accountId:this.account.id, username:profile.name, expectedUsername:username });
    } catch (error) {
      if (attempt.cancelled) return this.getStatus();
      this.lastError = `Microsoft sign-in failed: ${error?.message || String(error)}`;
      this.status = 'error';
    }
    this.emit('status', this.getStatus());
    return this.getStatus();
  }

  cancelSignIn() {
    const attempt = this.pendingSignIn;
    if (!attempt) return;
    attempt.cancelled = true;
    this.pendingSignIn = null;
    if (attempt.authflow?.msa) attempt.authflow.msa.polling = false;
  }

  async stop(reason = 'Account stopped', { finalStatus = 'stopped', finalTask = this.task } = {}) {
    this.cancelSignIn();
    this.setLifecycle('disconnecting');
    this.intentionalStop = true;
    this.safetyLockout = false;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.reconnectAttempts = 0;
    this.clearRuntimeIntervals();
    const bot = this.bot;
    this.detachBot(bot);
    this.spawnedAt = null;
    this.bot = null;
    this.nearbySnapshot = [];
    this.status = finalStatus;
    this.task = finalTask;
    if (bot) {
      bot.removeAllListeners?.();
      try { bot.quit?.(reason); } catch { bot.end?.(reason); }
    }
    this.setLifecycle('offline');
    this.emit('status', this.getStatus());
    if (this.authCacheStore) await this.authCacheStore.persist(this.account.id,this.authCachePath).catch(error => this.emit('auth-cache-error',error));
    return this.getStatus();
  }

  async prepareForShutdown(reason = 'Process shutdown') {
    const bot = this.bot;
    const farmStatus = this.obsidianFarm?.getStatus?.() || {};
    const shouldProtectFarm = Boolean(bot?.entity && (farmStatus.enabled || farmStatus.desiredEnabled));

    this.clearRuntimeIntervals();
    this.killAura?.setEnabled?.(false);
    this.follow?.stop?.();
    // Only the loop: an enabled Stone Miner starts again after the restart
    this.stoneMiner?.detachBot?.();
    this.trader?.detachBot?.();
    this.mapartist?.detachBot?.();
    // Its run is saved and goes on in the next process
    this.areaExplorer?.detachBot?.();
    // Stop only the physical loop. Keep desiredEnabled intact so the
    // replacement process can reopen the protection lever and resume the farm
    // after its Minecraft connection and chunks are ready.
    this.obsidianFarm?.pauseForServerRestart?.();
    this.task = 'idle';
    this.emit('status', this.getStatus());

    let leverProtected = null;
    if (shouldProtectFarm) {
      try {
        leverProtected = Boolean(await this.obsidianFarm.setProtectionLeverState(true, bot));
      } catch (error) {
        leverProtected = false;
        this.lastError = `${reason}: could not protect Obsidian Farm lever: ${error?.message || String(error)}`;
        this.emit('status', this.getStatus());
      }
    }
    return { accountId: this.account.id, farmStopped: Boolean(farmStatus.enabled), leverProtected };
  }

  async restart() { await this.stop('Account restarting'); return this.start(); }
  // signInOnly: a new code without entering the game (Pearl Loader)
  async reauthorize({ signInOnly = false } = {}) {
    await this.stop('Account reauthorization requested');
    const expectedParent = `${this.authCacheRoot}${path.sep}`;
    if (!this.authCachePath.startsWith(expectedParent) || path.basename(this.authCachePath) !== this.account.id) {
      throw new Error('Unsafe account auth-cache path.');
    }
    await fs.promises.rm(this.authCachePath, { recursive:true, force:true });
    await this.authCacheStore?.remove(this.account.id);
    this.lastError = null;
    if (signInOnly) {
      void this.signIn();
      return this.getStatus();
    }
    return this.start();
  }
  async pause() {
    return this.stop('Account paused', { finalStatus:'paused', finalTask:'paused' });
  }
  async resume() {
    this.task = 'idle';
    if (!this.bot) return this.start();
    this.status = this.bot ? 'connected' : 'stopped';
    this.killAura?.attachBot(this.bot);
    if (this.bot?.entity) {
      try {
        await this.notifySpawn();
      } catch (error) {
        this.lastError = error?.message || String(error);
        this.emit('module-error', error);
      }
    }
    this.task = this.killAura?.getStatus?.().enabled
      ? 'kill_aura'
      : this.obsidianFarm?.getStatus?.().enabled
        ? 'obsidian'
        : this.follow?.getStatus?.().enabled ? 'follow' : this.stoneMiner?.getStatus?.().enabled ? 'stone_miner' : this.trader?.getStatus?.().enabled ? 'trader' : this.mapartist?.getStatus?.().enabled ? 'mapartist' : this.areaExplorer?.getStatus?.().enabled ? 'area_explorer' : 'idle';
    const status = this.getStatus();
    this.emit('status', status);
    return status;
  }
  assignTask(task) { if (!TASKS.has(task)) throw new Error('Unsupported account task.'); this.task = task; return this.getStatus(); }
  setKillAuraTargets(targets) {
    if (!this.killAura) throw new Error('Kill Aura is unavailable for this runtime.');
    return this.killAura.setTargets(targets);
  }
  setKillAuraAttackRange(value) {
    if (!this.killAura) throw new Error('Kill Aura is unavailable for this runtime.');
    const status = this.killAura.setAttackRange(value);
    this.emit('status', this.getStatus());
    return status;
  }
  setKillAuraCriticalsEnabled(enabled) {
    if (!this.killAura) throw new Error('Kill Aura is unavailable for this runtime.');
    const status = this.killAura.setCriticalsEnabled(enabled);
    this.emit('status', this.getStatus());
    return status;
  }
  setKillAuraEnabled(enabled) {
    if (!this.killAura) throw new Error('Kill Aura is unavailable for this runtime.');
    if (enabled) {
      this.assertNotExploring();
      this.obsidianFarm?.suspend?.();
      this.follow?.stop?.();
      this.stoneMiner?.stop?.();
      this.trader?.stop?.({ flush:false });
      this.mapartist?.stop?.();
    }
    const status = this.killAura.setEnabled(enabled, this.bot);
    this.task = status.enabled ? 'kill_aura' : 'idle';
    this.status = this.bot ? 'connected' : 'stopped';
    this.emit('status', this.getStatus());
    return status;
  }
  cancelTask() { return this.assignTask('idle'); }
  configureObsidian(x, y, z, options) {
    this.obsidianFarm.configure(x, y, z, options);
    return this.obsidianFarm.getStatus();
  }
  setObsidianEnabled(enabled) {
    if (!enabled) return this.stopObsidianFarm();
    this.assertNotExploring();
    // A repeated Start while the lever and barrel are being prepared joins the
    // running attempt instead of walking the bot through the same steps twice.
    if (this.obsidianStartPromise) return this.obsidianStartPromise;
    const attempt = this.startObsidianFarm().finally(() => {
      if (this.obsidianStartPromise === attempt) {
        this.obsidianStartPromise = null;
        this.emit('status', this.getStatus());
      }
    });
    this.obsidianStartPromise = attempt;
    this.emit('status', this.getStatus());
    return attempt;
  }
  async startObsidianFarm() {
    let leverDisabled = false;
    const startingBot = this.bot;
    const generation = this.obsidianStartGeneration;
    const assertStillStarting = step => {
      if (generation !== this.obsidianStartGeneration) {
        throw Object.assign(new Error('Obsidian Farm start was cancelled.'), { cancelled:true });
      }
      if (this.bot !== startingBot || !startingBot?.entity) {
        throw new Error(`Obsidian Farm cannot start: Minecraft connection changed during ${step} preparation.`);
      }
    };
    try {
      const preflight = this.obsidianFarm.validateStart();
      if (preflight?.accountId && preflight.accountId !== this.account.id) {
        throw new Error('Obsidian Farm module belongs to another account.');
      }
      await this.obsidianFarm.setProtectionLeverState(false, startingBot);
      leverDisabled = true;
      assertStillStarting('lever');
      await this.obsidianFarm.prepareStart(startingBot);
      assertStillStarting('barrel');
      this.killAura?.setEnabled(false);
      this.follow?.stop?.();
      this.stoneMiner?.stop?.();
      this.trader?.stop?.({ flush:false });
      this.mapartist?.stop?.();
      const farmStatus = this.obsidianFarm.start();
      if (!farmStatus?.enabled) throw new Error('Obsidian Farm cannot start: farm loop is not enabled.');
      this.task = 'obsidian';
      this.lastError = null;
      this.nextObsidianResumeAt = 0;
    } catch (error) {
      // A Stop during preparation protects the lever itself.
      if (leverDisabled && !error?.cancelled) {
        await Promise.resolve()
          .then(() => this.obsidianFarm.setProtectionLeverState(true, startingBot))
          .catch(() => {});
      }
      if (!error?.cancelled) this.lastError = error?.message || String(error);
      this.status = this.bot?.entity ? 'connected' : 'stopped';
      this.emit('status', this.getStatus());
      throw error;
    }
    this.status = this.bot?.entity ? 'connected' : 'stopped';
    this.emit('status', this.getStatus());
    return this.obsidianFarm.getStatus();
  }
  async stopObsidianFarm() {
    // Cancels a Start that is still preparing the lever or barrel.
    this.obsidianStartGeneration += 1;
    this.obsidianFarm.suspend();
    this.nextObsidianResumeAt = 0;
    this.task = this.killAura?.getStatus?.().enabled
      ? 'kill_aura'
      : this.follow?.getStatus?.().enabled ? 'follow' : this.stoneMiner?.getStatus?.().enabled ? 'stone_miner' : this.trader?.getStatus?.().enabled ? 'trader' : this.mapartist?.getStatus?.().enabled ? 'mapartist' : this.areaExplorer?.getStatus?.().enabled ? 'area_explorer' : 'idle';
    this.status = this.bot?.entity ? 'connected' : 'stopped';
    this.lastError = null;
    // The farm loop and reconnect intent are already disabled. Publish that
    // before a queued barrel/lever interaction delays physical protection.
    this.emit('status', this.getStatus());
    const leverProtected = await Promise.resolve()
      .then(() => this.obsidianFarm.setProtectionLeverState(true))
      .then(() => true)
      .catch(error => {
        this.lastError = error?.message || String(error);
        return false;
      });
    this.status = this.bot?.entity ? 'connected' : 'stopped';
    this.emit('status', this.getStatus());
    return { ...this.obsidianFarm.getStatus(), leverProtected };
  }
  startFollowing(username, options) {
    this.assertNotExploring();
    this.obsidianFarm?.suspend?.();
    this.killAura?.setEnabled(false);
    this.stoneMiner?.stop?.();
    this.trader?.stop?.({ flush:false });
    this.mapartist?.stop?.();
    const result = this.follow.start(username, options);
    this.task = 'follow';
    this.emit('status', this.getStatus());
    return result;
  }
  stopFollowing() {
    this.follow.stop();
    if (this.task === 'follow') this.task = 'idle';
    this.emit('status', this.getStatus());
    return this.follow.getStatus();
  }
  // Learning, starting and stopping the generator miner. Starting it takes
  // the bot off the other tasks, as they would all move it
  setStoneMinerLearning(enabled) {
    if (!this.stoneMiner) throw new Error('Stone Miner is unavailable for this runtime.');
    if (enabled) {
      this.assertNotExploring();
      this.obsidianFarm?.suspend?.();
      this.killAura?.setEnabled(false);
      this.follow?.stop?.();
      this.trader?.stop?.({ flush:false });
      this.mapartist?.stop?.();
    }
    const status = this.stoneMiner.setLearning(enabled);
    if (this.task === 'stone_miner') this.task = 'idle';
    this.emit('status', this.getStatus());
    return status;
  }
  startStoneMiner() {
    if (!this.stoneMiner) throw new Error('Stone Miner is unavailable for this runtime.');
    this.assertNotExploring();
    if (this.obsidianFarm?.getStatus?.().desiredEnabled) {
      throw new Error('Stop the Obsidian Farm before starting the Stone Miner.');
    }
    this.killAura?.setEnabled(false);
    this.follow?.stop?.();
    this.mapartist?.stop?.();
    this.trader?.stop?.({ flush:false });
    const status = this.stoneMiner.start();
    this.task = 'stone_miner';
    this.emit('status', this.getStatus());
    return status;
  }
  stopStoneMiner() {
    if (!this.stoneMiner) throw new Error('Stone Miner is unavailable for this runtime.');
    const status = this.stoneMiner.stop();
    if (this.task === 'stone_miner') this.task = 'idle';
    this.emit('status', this.getStatus());
    return status;
  }
  // Drop: the tasks that move or turn the bot hold still while the stack is
  // thrown to the nearest player, then carry on as before
  async dropItem(payload, tossToNearestPlayer, findItem) {
    const bot = this.bot;
    if (!bot?.entity) throw new Error('Account is not connected.');
    const item = findItem(bot, payload);
    const farmWasEnabled = Boolean(this.obsidianFarm?.getStatus?.().enabled);
    const followStatus = this.follow?.getStatus?.() || {};
    const followTarget = followStatus.enabled ? followStatus.targetUsername : null;
    let minerWasRunning = false;
    let mapartistWasRunning = false;
    let targetUsername = null;
    try {
      // Stops the farm loop but keeps its Start intent, so it resumes after
      if (farmWasEnabled) await this.obsidianFarm.pauseForServerRestart?.();
      if (followTarget) this.follow.stop();
      minerWasRunning = Boolean(await this.stoneMiner?.pause?.());
      mapartistWasRunning = Boolean(await this.mapartist?.pause?.());
      await new Promise(resolve => setTimeout(resolve, 350));
      targetUsername = await tossToNearestPlayer(bot, item);
    } finally {
      if (this.bot === bot && bot.entity) {
        if (minerWasRunning) this.stoneMiner.resume();
        if (mapartistWasRunning) this.mapartist.resume();
        if (followTarget) {
          try { this.follow.start(followTarget); } catch {}
        }
        if (farmWasEnabled) this.retryDesiredObsidian(bot).catch(() => {});
      }
    }
    return { item: item.name, count: item.count, targetUsername };
  }
  clearStoneMinerBlocks() {
    if (!this.stoneMiner) throw new Error('Stone Miner is unavailable for this runtime.');
    const status = this.stoneMiner.clearBlocks();
    this.emit('status', this.getStatus());
    return status;
  }
  // The Trader stands still and takes the bot off every task that would move it
  prepareForTrader() {
    if (!this.trader) throw new Error('Trader is unavailable for this runtime.');
    this.assertNotExploring();
    if (this.obsidianFarm?.getStatus?.().desiredEnabled) {
      throw new Error('Stop the Obsidian Farm before using the Trader.');
    }
    this.killAura?.setEnabled(false);
    this.follow?.stop?.();
    this.stoneMiner?.stop?.();
    this.mapartist?.stop?.();
  }
  async scanTrader() {
    this.prepareForTrader();
    const status = await this.trader.scan();
    this.emit('status', this.getStatus());
    return status;
  }
  configureTrader(settings) {
    if (!this.trader) throw new Error('Trader is unavailable for this runtime.');
    const status = this.trader.configure(settings);
    this.emit('status', this.getStatus());
    return status;
  }
  startTrader() {
    this.prepareForTrader();
    const status = this.trader.start();
    this.task = 'trader';
    this.emit('status', this.getStatus());
    return status;
  }
  stopTrader() {
    if (!this.trader) throw new Error('Trader is unavailable for this runtime.');
    const status = this.trader.stop();
    if (this.task === 'trader') this.task = 'idle';
    this.emit('status', this.getStatus());
    return status;
  }
  requireMapartist() {
    if (!this.mapartist) throw new Error('Give this account the Mapartist role first.');
    return this.mapartist;
  }
  // Changes the setup, the schematic or the progress of the Mapartist
  updateMapartist(change) {
    const status = change(this.requireMapartist());
    this.emit('status', this.getStatus());
    return status;
  }
  startMapartist() {
    this.requireMapartist();
    if (this.obsidianFarm?.getStatus?.().desiredEnabled) {
      throw new Error('Stop the Obsidian Farm before starting the Mapartist.');
    }
    const status = this.mapartist.start();
    this.killAura?.setEnabled(false);
    this.follow?.stop?.();
    this.stoneMiner?.stop?.();
    this.trader?.stop?.({ flush:false });
    this.task = 'mapartist';
    this.emit('status', this.getStatus());
    return status;
  }
  stopMapartist() {
    const status = this.requireMapartist().stop();
    if (this.task === 'mapartist') this.task = 'idle';
    this.emit('status', this.getStatus());
    return status;
  }
  // Pause, resume, stop and the like of the explorer's run; it starts by a command from the site's map
  controlAreaExplorer(action, payload) {
    if (!this.areaExplorer) throw new Error('Give this account the Area Explorer role first.');
    const status = this.areaExplorer.control(action, payload);
    this.emit('status', this.getStatus());
    return status;
  }
  // A run begins: nothing else may move the bot
  prepareForExploring() {
    if (this.obsidianFarm?.getStatus?.().desiredEnabled) throw new Error('Stop the Obsidian Farm before exploring.');
    this.killAura?.setEnabled(false);
    this.follow?.stop?.();
    this.stoneMiner?.stop?.();
    this.trader?.stop?.({ flush:false });
  }
  isCritical() { return Boolean(this.criticalOperation); }
  getStatus() {
    const obsidianStatus = this.obsidianFarm?.getStatus?.() || null;
    const obsidian = obsidianStatus && { ...obsidianStatus, starting:Boolean(this.obsidianStartPromise) };
    const inventorySlots = this.bot?.inventory?.slots;
    const items = Array.isArray(inventorySlots)
      ? inventorySlots.filter(item => item && Number(item.slot) >= 9 && Number(item.slot) <= 45)
      : (this.bot?.inventory?.items?.() || []);
    const armor = Array.isArray(inventorySlots)
      ? inventorySlots.slice(5,9).filter(Boolean).map(compactInventoryItem)
      : [];
    return {
      accountId:this.account.id,username:this.bot?.username || this.account.username,server:`${this.account.host}:${this.account.port}`,
      isPrimary:this.isPrimary,lifecycle:this.lifecycle,
      connected:Boolean(this.bot?.entity),status:this.status,task:this.task,lastError:this.lastError,startedAt:this.startedAt,
      uptimeMs:this.startedAt ? Date.now()-this.startedAt.getTime() : 0,health:this.bot?.health ?? null,food:this.bot?.food ?? null,
      ping:this.bot?.player?.ping ?? null,dimension:this.bot?.game?.dimension || null,gameMode:this.bot?.game?.gameMode || null,
      playerCount:this.bot?.entity ? Object.keys(this.bot?.players || {}).length : null,
      xpLevel:this.bot?.experience?.level ?? null,inventory:items.map(compactInventoryItem),armor,armorCount:armor.length,
      heldItem:compactInventoryItem(this.bot?.heldItem),
      // A private scan goes round somebody's base
      position:this.bot?.entity?.position && !this.areaExplorer?.getStatus?.().private ? {
        x:this.bot.entity.position.x,y:this.bot.entity.position.y,z:this.bot.entity.position.z
      } : null,
      nearbyPlayers:this.nearbySnapshot,lastThreat:this.lastThreat,
      farmPausedForHighPing:this.farmPausedForHighPing,
      modules:{
        obsidianFarm:obsidian,
        killAura:this.killAura?.getStatus?.() || null,
        follow:this.follow?.getStatus?.() || null,
        stoneMiner:this.stoneMiner?.getStatus?.() || null,
        trader:this.trader?.getStatus?.() || null,
        mapartist:this.mapartist?.getStatus?.() || null,
        areaExplorer:this.areaExplorer?.getStatus?.() || null
      },
      stoneMiner:this.stoneMiner?.getStatus?.() || null,
      trader:this.trader?.getStatus?.() || null,
      obsidian,
      killAura:this.killAura?.getStatus?.() || null,
      followTarget:this.follow?.getStatus?.().targetUsername || null,
      authCachePath:undefined
    };
  }
  async destroy() {
    this.destroyed = true;
    this.killAura?.setEnabled(false);
    await this.stop('Account removed');
    await this.disposeModules();
    this.setLifecycle('disposed');
    this.removeAllListeners();
  }
}

module.exports = { MinecraftBotRuntime, TASKS };
