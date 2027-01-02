'use strict';

class BotManager {
  constructor({ registry, runtimeFactory, startDelayMs = 10_000, startJitterMs = 3_000, random = Math.random, isPriorityAccount = () => false } = {}) {
    this.registry = registry;
    this.runtimeFactory = runtimeFactory;
    this.startDelayMs = Math.max(0, Number(startDelayMs) || 0);
    this.startJitterMs = Math.max(0, Number(startJitterMs) || 0);
    this.random = typeof random === 'function' ? random : Math.random;
    this.runtimes = new Map();
    this.contexts = new Map();
    this.startPromises = new Map();
    this.isPriorityAccount = typeof isPriorityAccount === 'function' ? isPriorityAccount : () => false;
    this.lastStartAt = 0;
    this.connectionSlots = [];
    this.drainingConnectionSlots = false;
    this.wakeConnectionSlots = null;
  }

  get(accountId) { return this.runtimes.get(accountId) || null; }
  getContext(accountId) { return this.contexts.get(accountId) || null; }
  getBot(accountId) { return this.getContext(accountId)?.bot || null; }
  getPrimaryContext() {
    return [...this.contexts.values()].find(context => context.isPrimary) || null;
  }
  getAllContexts() { return [...this.contexts.values()]; }
  registerContext(context) {
    if (!context?.accountId) throw new Error('BotManager context requires an account ID.');
    const existingPrimary = context.isPrimary && this.getPrimaryContext();
    if (existingPrimary && existingPrimary.accountId !== context.accountId) {
      throw new Error('Only one Minecraft account can be primary.');
    }
    this.contexts.set(context.accountId, context);
    return context;
  }
  statuses() { return this.registry.list().map(account => this.getContext(account.id)?.getStatus?.() || { accountId:account.id,status:'stopped',task:'idle',uptimeMs:0,lastError:null }); }

  // Connections go one at a time, startDelayMs (plus jitter) apart. A priority
  // slot (someone is waiting for that bot, e.g. the Pearl Loader) goes ahead
  // of queued reconnects and skips the jitter, but still keeps the gap.
  withConnectionSlot(connect, { priority = false, onGranted = null } = {}) {
    return new Promise((resolve, reject) => {
      const slot = {
        connect,
        priority: Boolean(priority),
        onGranted,
        resolve,
        reject,
        queuedAt: Date.now(),
        jitterMs: !priority && this.startJitterMs ? Math.floor(this.random() * (this.startJitterMs + 1)) : 0
      };
      const firstOrdinary = slot.priority ? this.connectionSlots.findIndex(queued => !queued.priority) : -1;
      if (firstOrdinary >= 0) this.connectionSlots.splice(firstOrdinary, 0, slot);
      else this.connectionSlots.push(slot);
      if (slot.priority) this.wakeConnectionSlots?.();
      void this.drainConnectionSlots();
    });
  }

  async drainConnectionSlots() {
    if (this.drainingConnectionSlots) return;
    this.drainingConnectionSlots = true;
    try {
      while (this.connectionSlots.length) {
        // Re-measured after every wait: a connection noted elsewhere
        // (noteExternalConnectionStart) pushes the start back, and a priority
        // slot that arrived meanwhile takes the head.
        const slot = this.connectionSlots[0];
        const readyAt = this.lastStartAt
          ? this.lastStartAt + this.startDelayMs + slot.jitterMs
          : slot.queuedAt + slot.jitterMs;
        const waitMs = readyAt - Date.now();
        if (waitMs > 0) {
          await new Promise(resolve => {
            const timer = setTimeout(resolve, waitMs);
            this.wakeConnectionSlots = () => { clearTimeout(timer); resolve(); };
          });
          this.wakeConnectionSlots = null;
          continue;
        }
        this.connectionSlots.shift();
        this.lastStartAt = Date.now();
        try { slot.onGranted?.(this.lastStartAt - slot.queuedAt); } catch {}
        await Promise.resolve().then(slot.connect).then(slot.resolve, slot.reject);
      }
    } finally {
      this.drainingConnectionSlots = false;
    }
  }

  noteExternalConnectionStart(startedAt = Date.now()) {
    this.lastStartAt = Math.max(this.lastStartAt, Number(startedAt) || Date.now());
  }

  ensureRuntime(accountId) {
    const account = this.registry.get(accountId);
    if (!account) throw Object.assign(new Error('Minecraft account not found.'), { statusCode: 404 });
    let runtime = this.runtimes.get(accountId);
    if (!runtime) {
      runtime = this.runtimeFactory(account);
      runtime.connectionGate = connect => this.withConnectionSlot(connect, {
        priority: Boolean(this.isPriorityAccount(account)),
        onGranted: waitedMs => runtime.emit?.('connection-slot', { waitedMs })
      });
      this.runtimes.set(accountId, runtime);
      this.registerContext(runtime);
    }
    return runtime;
  }

  async start(accountId) {
    if (this.startPromises.has(accountId)) return this.startPromises.get(accountId);
    const runtime = this.ensureRuntime(accountId);
    const promise = runtime.start().finally(() => this.startPromises.delete(accountId));
    this.startPromises.set(accountId, promise);
    return promise;
  }

  async stop(accountId) { const runtime=this.get(accountId); return runtime ? runtime.stop() : {accountId,status:'stopped',task:'idle'}; }
  async restart(accountId) { const runtime=this.get(accountId); return runtime ? runtime.restart() : this.start(accountId); }
  // New modules for the account (its role changed), without a connection
  async remake(accountId) {
    const runtime = this.get(accountId);
    if (runtime) await runtime.destroy();
    this.runtimes.delete(accountId);
    this.contexts.delete(accountId);
    return this.ensureRuntime(accountId);
  }
  async recreate(accountId) {
    await this.remake(accountId);
    return this.start(accountId);
  }
  connect(accountId) { return this.start(accountId); }
  disconnect(accountId) { return this.stop(accountId); }
  reconnect(accountId) { return this.restart(accountId); }
  async reauthorize(accountId) { const runtime=this.get(accountId); if(runtime) return runtime.reauthorize(); return this.start(accountId); }
  // Microsoft sign-in only, the account stays out of the game. Returns at once:
  // the code can wait for the user for many minutes.
  async signIn(accountId, { fresh = false } = {}) {
    const runtime = this.ensureRuntime(accountId);
    if (fresh) return runtime.reauthorize({ signInOnly:true });
    void runtime.signIn();
    return runtime.getStatus();
  }
  pause(accountId) { const runtime=this.get(accountId); if (!runtime) throw Object.assign(new Error('Account runtime is not running.'),{statusCode:409}); return runtime.pause(); }
  resume(accountId) { const runtime=this.get(accountId); if (!runtime) throw Object.assign(new Error('Account runtime is not running.'),{statusCode:409}); return runtime.resume(); }
  async remove(accountId, { force = false } = {}) { const runtime=this.get(accountId); if (runtime?.isCritical() && !force) throw Object.assign(new Error('Account has a critical operation in progress.'),{statusCode:409}); if(runtime) await runtime.destroy(); this.runtimes.delete(accountId); this.contexts.delete(accountId); return this.registry.remove(accountId); }
  async prepareForShutdown({ timeoutMs = 8_000 } = {}) {
    const protectRuntime = runtime => {
      if (typeof runtime.prepareForShutdown !== 'function') return Promise.resolve(null);
      let timer = null;
      return Promise.race([
        Promise.resolve(runtime.prepareForShutdown('Process shutdown')),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`Shutdown preparation timed out for ${runtime.accountId}.`)), timeoutMs);
          timer.unref?.();
        })
      ]).finally(() => clearTimeout(timer));
    };
    return Promise.allSettled([...this.runtimes.values()].map(protectRuntime));
  }
  async shutdown({ prepare = true, prepareTimeoutMs = 8_000 } = {}) {
    const runtimeIds = [...this.runtimes.keys()];
    if (prepare) await this.prepareForShutdown({ timeoutMs: prepareTimeoutMs });
    await Promise.allSettled([...this.runtimes.values()].map(runtime => runtime.destroy()));
    this.runtimes.clear();
    for (const id of runtimeIds) this.contexts.delete(id);
  }
}

module.exports = { BotManager };
