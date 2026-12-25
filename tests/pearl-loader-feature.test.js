'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const { CHAMBER_SCAN_MAX_AGE_MS, createPearlLoaderFeature, GoalLookAtTrapdoor, hasEnderPearlNear, isReadyConfirmation, PEARL_RELOAD_REMINDERS, pickPearlReloadReminder, pickReadyPrompt, playerErrorMessage, READY_PROMPTS, READY_TIMEOUT_MS, trapdoorInteraction, waitText } = require('../features/pearlLoader');
const { createModulesForBot } = require('../site/accounts/module-registry');
const { MinecraftBotRuntime } = require('../site/accounts/minecraft-bot-runtime');

const loaderAccount = {
  id:'00000000-0000-4000-8000-000000000002',
  username:'PearlBot',displayName:'Pearl Bot',role:'pearl_loader',isDefault:false
};

const READY_PROMPT = '<ready prompt>';

// Ready prompts are picked at random, so tests compare them by placeholder.
function withReadyPrompt(messages) {
  return messages.map(message => {
    const prompt = READY_PROMPTS.find(candidate => message.endsWith(` ${candidate}`));
    return prompt ? message.slice(0, -prompt.length) + READY_PROMPT : message;
  });
}

// The busiest loader as the top level shows it, without the per-loader list
function topStatus(feature) {
  const { loaders, ...status } = feature.getStatus();
  assert.ok(Array.isArray(loaders), 'the status lists every loader');
  return status;
}

function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

async function testCompleteCycle() {
  let open = true;
  const movementsSeen = [];
  const chats = [];
  const eventOrder = [];
  const interactionPackets = [];
  const taskStates = [];
  let hatchVisible = true;
  const bot = {
    username:'PearlBot',
    entity:{ position:new Vec3(9,64,-20),eyeHeight:1.62 },
    entities:{
      pearl:{type:'projectile',name:'ender_pearl',displayName:'Thrown Ender Pearl',position:new Vec3(10.5,64.5,-19.5)}
    },
    world:{
      raycast() {
        return { position:hatchVisible ? new Vec3(10,64,-20) : new Vec3(9,64,-20) };
      }
    },
    pathfinder:{
      setMovements(movements) { movementsSeen.push(movements); },
      async goto(goal) { this.goal = goal; eventOrder.push('arrived'); }
    },
    async waitForChunksToLoad() {},
    blockAt(position) {
      assert.deepEqual({x:position.x,y:position.y,z:position.z},{x:10,y:64,z:-20});
      return { name:'oak_trapdoor',position:new Vec3(10,64,-20),getProperties:() => ({ open,facing:'west',half:'bottom' }) };
    },
    canSeeBlock() { return true; },
    async lookAt(target, force) {
      assert.equal(force,true,'the loader turns at once instead of easing towards the trapdoor');
      eventOrder.push(`look:${target.x},${target.y},${target.z}`);
    },
    async waitForTicks(ticks) { eventOrder.push(`ticks:${ticks}`); },
    supportFeature(name) { return name === 'blockPlaceHasInsideBlock'; },
    _client:{
      write(name, packet) {
        interactionPackets.push({name,packet});
        eventOrder.push('click');
        open = !open;
      }
    },
    swingArm() {},
    async activateBlock() { throw new Error('the production interaction must not re-aim at the empty block centre'); },
    chat(message) { chats.push(message); eventOrder.push(`chat:${message}`); }
  };
  const runtime = new EventEmitter();
  runtime.bot = bot;
  runtime.assignTask = task => taskStates.push(task);
  let stopped = 0;
  const logs = [];
  let feature = null;
  runtime.stop = async reason => {
    stopped += 1;
    runtime.stopReason = reason;
    runtime.bot = null;
    assert.equal(feature.recordRuntimeEvent(loaderAccount.id,'info','2kk4: stopped (idle).',{ status:'stopped' }),true,
      'the stop status of the loader joins the request summary');
  };
  let recreated = 0;
  const manager = {
    async start(id) { assert.equal(id,loaderAccount.id); },
    async recreate(id) {
      assert.equal(id,loaderAccount.id);
      recreated += 1;
      assert.equal(feature.recordRuntimeEvent(loaderAccount.id,'info','2kk4: connecting (idle).',{ status:'connecting' }),true,
        'runtime status changes during a request join its summary instead of becoming separate logs');
    },
    get:() => runtime
  };
  let registryLoads = 0;
  const primaryReplies = [];
  const recordedRequests = [];
  const recordedScans = [];
  feature = createPearlLoaderFeature({
    log:(level,message,details) => logs.push({ level,message,details }),
    pool:{ query:async (sql,params) => {
      if (/INSERT INTO pearl_loader_requests/.test(sql)) recordedRequests.push(params);
      if (/INSERT INTO pearl_chamber_scans/.test(sql)) recordedScans.push(params);
      return {rows:[{username:'bdiev_',pearl_hatch_x:10,pearl_hatch_y:64,pearl_hatch_z:-20}]};
    } },
    getRegistry:() => ({load:async () => { registryLoads += 1; },list:() => [loaderAccount]}),
    getManager:() => manager,
    sendPrimaryWhisper:async (username,message) => primaryReplies.push({username,message}),
    movementsFactory:() => ({}),
    visibilityPollMs:5,
    navigationSettleMs:1,
    interactionSettleMs:1,
    readyTimeoutMs:1_000,
    visibilityTimeoutMs:1_000,
    newPearlSettleMs:25
  });

  assert.equal(await feature.handlePrimaryWhisper('bdiev_','  LOAD  '),true);
  assert.equal(registryLoads,1,'each Load request refreshes bot roles from the database');
  assert.equal(recreated,1,'an existing stopped runtime is recreated from the refreshed account settings');
  assert.equal(feature.getStatus().stage,'awaiting_yes');
  assert.deepEqual(withReadyPrompt(chats),[`/w bdiev_ ${READY_PROMPT}`]);
  assert.deepEqual(withReadyPrompt(eventOrder.slice(0,3)),[
    'arrived',
    `chat:/w bdiev_ ${READY_PROMPT}`,
    'look:10.8125,64.5,-19.5'
  ],'the loader must arrive, send the prompt, and then aim at the actual trapdoor slab');
  assert.deepEqual(
    bot.pathfinder.goal.goals.map(goal => goal.constructor.name),
    ['GoalNear','GoalLookAtTrapdoor'],
    'navigation must require both proximity and a visible trapdoor face'
  );
  assert.equal(bot.pathfinder.goal.isEnd(new Vec3(9,64,-20)),true,'an adjacent visible position is valid');
  hatchVisible = false;
  assert.equal(bot.pathfinder.goal.isEnd(new Vec3(9,64,-20)),false,'an adjacent position behind a wall is invalid');
  hatchVisible = true;
  assert.equal(bot.pathfinder.goal.isEnd(new Vec3(8,64,-20)),true,
    'the loader may stop two blocks away when the trapdoor remains visible');
  assert.equal(bot.pathfinder.goal.isEnd(new Vec3(7,64,-20)),false,
    'the loader must not stop beyond the configured 2.5-block range');
  assert.equal(movementsSeen[0].canDig,false,'pathfinder must never dig blocks');
  assert.equal(movementsSeen[0].allow1by1towers,false);
  assert.equal(await feature.handleLoaderWhisper(loaderAccount.id,'SomeoneElse','Yes'),false);

  bot.entities.player={type:'player',username:'bdiev_',position:new Vec3(13,64,-20)};
  assert.equal(await feature.handleLoaderWhisper(loaderAccount.id,'bdiev_','YES'),true);
  assert.equal(open,false,'Yes closes an open trapdoor immediately');
  assert.deepEqual(eventOrder.slice(3,7),[
    'ticks:2',
    'look:10.8125,64.5,-19.5',
    'ticks:2',
    'click'
  ],'Yes rechecks the aim, lets the rotation reach the server, then sends exactly one trapdoor click');
  assert.equal(interactionPackets.length,1);
  assert.equal(interactionPackets[0].packet.sequence,1,'modern interaction packets use a fresh sequence number');
  assert.equal(chats.length,2,'the Loader sends the ready prompt and one reload reminder');
  assert.equal(withReadyPrompt(chats)[0],`/w bdiev_ ${READY_PROMPT}`);
  assert.ok(PEARL_RELOAD_REMINDERS.some(message => chats[1] === `/w bdiev_ ${message}`),'the Loader reminds the visible player to throw a replacement pearl');
  assert.ok(chats.every(message => message.startsWith('/w bdiev_ ')),'Pearl Loader must never write feature messages to public chat');
  await delay(50);
  assert.equal(open,true,'the trapdoor opens after the configured delay once the player is visible');
  assert.equal(feature.getStatus().stage,'awaiting_new_pearl','after the teleport the loader stays for the new pearl');
  assert.equal(stopped,0);
  assert.deepEqual(bot.pathfinder.goal.goals.map(goal => goal.constructor.name),['GoalInvert','GoalNear'],
    'while waiting the loader steps a few blocks back from the hatch');
  assert.equal(bot.pathfinder.goal.isEnd(new Vec3(10,64,-20)),false,'it does not wait right at the hatch');
  assert.equal(bot.pathfinder.goal.isEnd(new Vec3(14,64,-20)),true,'four blocks off is a good place to wait');
  assert.equal(bot.pathfinder.goal.isEnd(new Vec3(30,64,-20)),false,'it stays close enough to see the chamber');
  assert.equal(eventOrder.at(-1),'look:10.5,64.5,-19.5','it keeps looking at the chamber');
  // A pearl flying past and gone again does not count
  bot.entities.passing={name:'ender_pearl',position:new Vec3(11,65,-20)};
  await delay(10);
  delete bot.entities.passing;
  await delay(30);
  assert.equal(stopped,0,'a pearl that did not stay in the chamber is not the new pearl');
  bot.entities.fresh={name:'ender_pearl',position:new Vec3(10.5,64.5,-19.5)};
  await delay(60);
  assert.deepEqual(topStatus(feature),{active:false});
  await delay(0);
  const savedScans = recordedScans.map(params => params[3]).at(-1);
  assert.deepEqual(savedScans,[true],'the chamber is remembered as set again once the new pearl settled');
  assert.deepEqual(taskStates,['pearl_loader','idle']);
  assert.equal(stopped,1,'the Loader must disconnect after completing the request');
  assert.equal(runtime.stopReason,'Pearl Loader request complete');
  assert.deepEqual(primaryReplies,[{username:'bdiev_',message:'Pearl Loader is on its way to your pearl.'}],
    'the player hears at once that the loader is coming, without a guess at the wait');
  assert.equal(logs.length,1,'a whole Pearl Loader request writes exactly one system log');
  assert.equal(logs[0].level,'info');
  assert.equal(logs[0].message,'Pearl Loader completed the hatch cycle for bdiev_.');
  assert.equal(logs[0].details.outcome,'completed');
  assert.deepEqual(logs[0].details.hatch,{ x:10,y:64,z:-20 });
  assert.ok(Number.isFinite(logs[0].details.durationMs));
  await delay(0);
  assert.equal(recordedRequests.length,1,'each finished request is counted for the Control center');
  assert.deepEqual(recordedRequests[0].slice(0,3),['bdiev_',loaderAccount.id,'completed']);
  const timeline = logs[0].details.timeline.map(entry => entry.message);
  assert.equal(timeline[0],'Load requested; connecting the loader.');
  assert.ok(timeline.includes('2kk4: connecting (idle).'));
  assert.ok(timeline.includes('Aimed at the trapdoor; waiting for the player to confirm.'));
  assert.ok(timeline.includes('Player confirmed; closing the trapdoor.'));
  assert.equal(timeline.at(-1),'2kk4: stopped (idle).','the summary is written after the loader disconnects');
  assert.equal(feature.recordRuntimeEvent(loaderAccount.id,'info','2kk4: connecting (idle).'),false,
    'runtime events outside a request are logged by the caller as usual');
  feature.dispose();
}

function testTrapdoorInteractionFaces() {
  const position = new Vec3(10,64,-20);
  const cases = [
    ['north',new Vec3(10,64,-21),new Vec3(0,0,-1),new Vec3(0.5,0.5,13 / 16)],
    ['south',new Vec3(10,64,-19),new Vec3(0,0,1),new Vec3(0.5,0.5,3 / 16)],
    ['west',new Vec3(9,64,-20),new Vec3(-1,0,0),new Vec3(13 / 16,0.5,0.5)],
    ['east',new Vec3(11,64,-20),new Vec3(1,0,0),new Vec3(3 / 16,0.5,0.5)]
  ];
  for (const [facing,botPosition,direction,cursor] of cases) {
    const block = {position,getProperties:() => ({open:true,facing,half:'bottom'})};
    const interaction = trapdoorInteraction(block,{entity:{position:botPosition,eyeHeight:1.62}});
    assert.deepEqual(interaction.direction,direction,`${facing} trapdoor uses its visible vertical face`);
    assert.deepEqual(interaction.cursor,cursor,`${facing} trapdoor click lands on its 3/16 slab`);
  }

  const closed = trapdoorInteraction({position,getProperties:() => ({open:false,facing:'north',half:'bottom'})},null);
  assert.deepEqual(closed.direction,new Vec3(0,1,0));
  assert.deepEqual(closed.cursor,new Vec3(0.5,3 / 16,0.5),'a closed bottom trapdoor is clicked on its top surface');
}

function testNavigationUsesRealTrapdoorShape() {
  const block = {
    name:'oak_trapdoor',
    position:new Vec3(10,64,-20),
    getProperties:() => ({open:true,facing:'west',half:'bottom'})
  };
  const fullBlockCentre = block.position.offset(0.5,0.5,0.5);
  const world = {
    raycast(start,direction,distance) {
      const target = start.plus(direction.scaled(distance - 0.01));
      // The containing block's centre is visible, while the real thin slab is
      // behind an obstruction. The old GoalLookAtBlock accepted this spot.
      return {position:target.distanceTo(fullBlockCentre) < 0.1 ? block.position : new Vec3(9,64,-20)};
    }
  };
  const goal = new GoalLookAtTrapdoor(block,world,{reach:4.5});
  assert.equal(goal.isEnd(new Vec3(9,64,-20)),false,
    'navigation must not stop where only the empty centre of an open trapdoor block is visible');
}

async function testDelayedTrapdoorUpdate() {
  let open = true;
  let activations = 0;
  const bot = {
    entity:{position:new Vec3(9,64,-20),eyeHeight:1.62},
    entities:{pearl:{name:'ender_pearl',position:new Vec3(10.5,64.5,-19.5)}},
    world:{},
    pathfinder:{setMovements() {},async goto() {}},
    async waitForChunksToLoad() {},
    blockAt:() => ({name:'oak_trapdoor',position:new Vec3(10,64,-20),getProperties:() => ({open,facing:'west',half:'bottom'})}),
    canSeeBlock:() => true,
    async lookAt() {},
    async activateBlock() {
      activations += 1;
      setTimeout(() => { open = false; }, 30);
    },
    chat() {}
  };
  const runtime = new EventEmitter();
  runtime.bot = bot;
  runtime.assignTask = () => {};
  runtime.stop = async () => { runtime.bot = null; };
  const feature = createPearlLoaderFeature({
    pool:{query:async () => ({rows:[{username:'bdiev_',pearl_hatch_x:10,pearl_hatch_y:64,pearl_hatch_z:-20}]})},
    getRegistry:() => ({load:async () => {},list:() => [loaderAccount]}),
    getManager:() => ({get:() => runtime,recreate:async () => {}}),
    movementsFactory:() => ({}),
    navigationSettleMs:1,
    interactionSettleMs:5,
    interactionTimeoutMs:100,
    readyTimeoutMs:1_000
  });

  await feature.handlePrimaryWhisper('bdiev_','Load');
  assert.equal(await feature.handleLoaderWhisper(loaderAccount.id,'bdiev_','Yep'),true);
  assert.equal(feature.getStatus().stage,'waiting_visibility','a delayed block update must not fail the request');
  assert.equal(open,false);
  assert.equal(activations,1,'confirmation polling must not toggle the trapdoor twice');
  feature.dispose();
}

async function testRejectedTrapdoorInteractionRetries() {
  let open = true;
  let activations = 0;
  const packets = [];
  const bot = {
    entity:{position:new Vec3(9,64,-20),eyeHeight:1.62},
    entities:{pearl:{name:'ender_pearl',position:new Vec3(10.5,64.5,-19.5)}},
    world:{},
    pathfinder:{setMovements() {},async goto() {}},
    async waitForChunksToLoad() {},
    blockAt:() => ({name:'oak_trapdoor',position:new Vec3(10,64,-20),getProperties:() => ({open,facing:'south',half:'bottom'})}),
    canSeeBlock:() => true,
    async lookAt() {},
    supportFeature:name => name === 'blockPlaceHasInsideBlock',
    _client:{write(name,packet) {
      packets.push({name,packet});
      activations += 1;
      if (activations === 2) open = false;
    }},
    swingArm() {},
    async activateBlock() { throw new Error('raw interaction packet expected'); },
    chat() {}
  };
  const runtime = new EventEmitter();
  runtime.bot = bot;
  runtime.assignTask = () => {};
  runtime.stop = async () => { runtime.bot = null; };
  const feature = createPearlLoaderFeature({
    pool:{query:async () => ({rows:[{username:'bdiev_',pearl_hatch_x:10,pearl_hatch_y:64,pearl_hatch_z:-20}]})},
    getRegistry:() => ({load:async () => {},list:() => [loaderAccount]}),
    getManager:() => ({get:() => runtime,recreate:async () => {}}),
    movementsFactory:() => ({}),
    navigationSettleMs:1,
    interactionSettleMs:2,
    interactionTimeoutMs:5,
    readyTimeoutMs:1_000
  });

  await feature.handlePrimaryWhisper('bdiev_','Load');
  assert.equal(await feature.handleLoaderWhisper(loaderAccount.id,'bdiev_','ya'),true);
  assert.equal(open,false,'a rejected first click must be retried and close the trapdoor');
  assert.equal(activations,2);
  assert.deepEqual(packets.map(item => item.packet.sequence),[1,2],
    'retries must not reuse a server-rejected modern interaction sequence');
  assert.equal(feature.getStatus().stage,'waiting_visibility');
  feature.dispose();
}

async function testNavigationTimeout() {
  let pathStops = 0;
  let goalClears = 0;
  let runtimeStops = 0;
  const chats = [];
  const replies = [];
  const bot = {
    entity:{position:new Vec3(0,64,0),eyeHeight:1.62},
    entities:{},
    pathfinder:{
      setMovements() {},
      setGoal(goal) { assert.equal(goal,null); goalClears += 1; },
      goto:() => new Promise(() => {}),
      stop:() => { pathStops += 1; }
    },
    async waitForChunksToLoad() {},
    blockAt:() => ({name:'oak_trapdoor',position:new Vec3(10,64,-20),getProperties:() => ({open:true,facing:'west',half:'bottom'})}),
    clearControlStates() {},
    chat:message => chats.push(message)
  };
  const runtime = new EventEmitter();
  runtime.bot = bot;
  runtime.assignTask = () => {};
  runtime.stop = async () => { runtimeStops += 1; runtime.bot = null; };
  const feature = createPearlLoaderFeature({
    pool:{query:async () => ({rows:[{username:'Blocked',pearl_hatch_x:3404517,pearl_hatch_y:44,pearl_hatch_z:674964}]})},
    getRegistry:() => ({load:async () => {},list:() => [loaderAccount]}),
    getManager:() => ({get:() => runtime,recreate:async () => {}}),
    sendPrimaryWhisper:async (username,message) => replies.push({username,message}),
    movementsFactory:() => ({}),
    navigationTimeoutMs:10,
    navigationAttempts:2,
    navigationSettleMs:1
  });

  await feature.handlePrimaryWhisper('Blocked','Load');
  assert.equal(goalClears,2,'a stuck path is synchronously cleared after every bounded attempt');
  assert.equal(pathStops,0,'an asynchronous stop must not leak into the following retry');
  assert.equal(runtimeStops,1,'the loader disconnects instead of remaining AFK after navigation failure');
  assert.deepEqual(chats,[],'the ready prompt is never sent before reaching the hatch');
  assert.equal(replies.at(-1).message,
    'Pearl Loader could not reach your pearl chamber. Your pearl was not touched. Ask an administrator to check the way to it.');
  assert.doesNotMatch(replies.at(-1).message,/3404517|674964/,'navigation errors must not expose hatch coordinates');
  assert.deepEqual(topStatus(feature),{active:false});
}

async function testFalseNavigationSuccessIsRejected() {
  let gotos = 0;
  let pathStops = 0;
  const replies = [];
  const block = {name:'oak_trapdoor',position:new Vec3(10,64,-20),getProperties:() => ({open:true,facing:'west',half:'bottom'})};
  const bot = {
    entity:{position:new Vec3(0,64,0),eyeHeight:1.62},
    entities:{},
    world:{raycast:() => ({position:block.position})},
    pathfinder:{
      setMovements() {},
      async goto() { gotos += 1; },
      stop() { pathStops += 1; }
    },
    async waitForChunksToLoad() {},
    blockAt:() => block,
    clearControlStates() {}
  };
  const runtime = new EventEmitter();
  runtime.bot = bot;
  runtime.assignTask = () => {};
  runtime.stop = async () => { runtime.bot = null; };
  const feature = createPearlLoaderFeature({
    pool:{query:async () => ({rows:[{username:'StillFarAway',pearl_hatch_x:10,pearl_hatch_y:64,pearl_hatch_z:-20}]})},
    getRegistry:() => ({load:async () => {},list:() => [loaderAccount]}),
    getManager:() => ({get:() => runtime,recreate:async () => {}}),
    sendPrimaryWhisper:async (username,message) => replies.push({username,message}),
    movementsFactory:() => ({}),
    navigationAttempts:2,
    navigationSettleMs:1
  });

  await feature.handlePrimaryWhisper('StillFarAway','Load');
  assert.equal(gotos,2,'a false successful goto must be retried');
  assert.equal(pathStops,2);
  assert.match(replies.at(-1).message,/could not reach your pearl chamber/);
  assert.deepEqual(topStatus(feature),{active:false});
}

async function testTrapdoorRaycastBoundaryMissDoesNotBlockClick() {
  let open = true;
  let clicks = 0;
  const chats = [];
  const blockPosition = new Vec3(10,64,-20);
  const obstructionPosition = new Vec3(9,64,-20);
  const bot = {
    entity:{position:new Vec3(8,64,-20),eyeHeight:1.62},
    entities:{pearl:{name:'ender_pearl',position:new Vec3(10.5,64.5,-19.5)}},
    world:{raycast:() => ({position:obstructionPosition})},
    pathfinder:{setMovements() {},async goto() {}},
    async waitForChunksToLoad() {},
    blockAt:() => ({
      name:'oak_trapdoor',position:blockPosition,
      getProperties:() => ({open,facing:'west',half:'bottom'})
    }),
    canSeeBlock:() => true,
    async lookAt() {},
    supportFeature:name => name === 'blockPlaceHasInsideBlock',
    _client:{write() { clicks += 1; open = false; }},
    swingArm() {},
    chat:message => chats.push(message)
  };
  const runtime = new EventEmitter();
  runtime.bot = bot;
  runtime.assignTask = () => {};
  runtime.stop = async () => { runtime.bot = null; };
  const feature = createPearlLoaderFeature({
    pool:{query:async () => ({rows:[{username:'bdiev_',pearl_hatch_x:10,pearl_hatch_y:64,pearl_hatch_z:-20}]})},
    getRegistry:() => ({load:async () => {},list:() => [loaderAccount]}),
    getManager:() => ({get:() => runtime,recreate:async () => {}}),
    movementsFactory:() => ({}),
    navigationSettleMs:1,
    interactionSettleMs:1,
    interactionTimeoutMs:5,
    readyTimeoutMs:1_000
  });

  await feature.handlePrimaryWhisper('bdiev_','Load');
  assert.equal(feature.getStatus().stage,'awaiting_yes',
    'a visible hatch within 2.5 blocks must survive a precise raycast boundary miss');
  assert.deepEqual(withReadyPrompt(chats),[`/w bdiev_ ${READY_PROMPT}`]);
  assert.equal(await feature.handleLoaderWhisper(loaderAccount.id,'bdiev_','Yea!'),true);
  assert.equal(clicks,1,'the local boundary miss must not prevent the server-authoritative click');
  assert.equal(open,false);
  feature.dispose();
}

async function testMissingEnderPearl() {
  const chats = [];
  const bot = {
    entity:{position:new Vec3(9,64,-20),eyeHeight:1.62},
    entities:{},
    world:{raycast:() => ({position:new Vec3(10,64,-20)})},
    pathfinder:{setMovements() {},async goto() {}},
    async waitForChunksToLoad() {},
    blockAt:() => ({name:'oak_trapdoor',position:new Vec3(10,64,-20),getProperties:() => ({open:true})}),
    canSeeBlock:() => true,
    chat:message => chats.push(message)
  };
  const runtime = new EventEmitter();
  runtime.bot = bot;
  runtime.assignTask = () => {};
  let stopped = 0;
  runtime.stop = async reason => { stopped += 1; runtime.stopReason = reason; runtime.bot = null; };
  const feature = createPearlLoaderFeature({
    pool:{query:async () => ({rows:[{username:'bdiev_',pearl_hatch_x:10,pearl_hatch_y:64,pearl_hatch_z:-20}]})},
    getRegistry:() => ({load:async () => {},list:() => [loaderAccount]}),
    getManager:() => ({get:() => runtime,recreate:async () => {}}),
    movementsFactory:() => ({}),
    pearlRecheckMs:1,
    whisperFlushMs:1
  });

  await feature.handlePrimaryWhisper('bdiev_','Load');
  assert.deepEqual(chats,['/w bdiev_ Your ender pearl is not set.']);
  assert.deepEqual(topStatus(feature),{active:false});
  assert.equal(stopped,1,'the Loader disconnects when no pearl is installed');
  assert.equal(runtime.stopReason,'Pearl Loader ender pearl is not set');
}

async function testPearlCheck() {
  for (const pearlSet of [true,false]) {
    const chats = [];
    let clicked = 0;
    const bot = {
      entity:{position:new Vec3(9,64,-20),eyeHeight:1.62},
      entities:pearlSet ? {pearl:{name:'ender_pearl',position:new Vec3(10.5,64.5,-19.5)}} : {},
      world:{raycast:() => ({position:new Vec3(10,64,-20)})},
      pathfinder:{setMovements() {},async goto() {}},
      async waitForChunksToLoad() {},
      blockAt:() => ({name:'oak_trapdoor',position:new Vec3(10,64,-20),getProperties:() => ({open:true})}),
      canSeeBlock:() => true,
      supportFeature:() => true,
      _client:{write() { clicked += 1; }},
      chat:message => chats.push(message)
    };
    const runtime = new EventEmitter();
    runtime.bot = bot;
    runtime.assignTask = () => {};
    runtime.stop = async reason => { runtime.stopReason = reason; runtime.bot = null; };
    const logs = [];
    const recorded = [];
    const feature = createPearlLoaderFeature({
      log:(level,message,details) => logs.push({level,message,details}),
      pool:{query:async sql => {
        if (/INSERT INTO pearl_loader_requests/.test(sql)) recorded.push(sql);
        return {rows:[{username:'bdiev_',pearl_hatch_x:10,pearl_hatch_y:64,pearl_hatch_z:-20}]};
      }},
      getRegistry:() => ({load:async () => {},list:() => [loaderAccount]}),
      getManager:() => ({get:() => runtime,recreate:async () => {}}),
      movementsFactory:() => ({}),
      pearlRecheckMs:1
    });

    assert.equal(await feature.handlePrimaryWhisper('bdiev_',' Check '),true);
    assert.deepEqual(chats,[pearlSet
      ? '/w bdiev_ Your ender pearl is set. Whisper "load" when you need it.'
      : '/w bdiev_ Your ender pearl is not set.']);
    assert.equal(clicked,0,'a check never touches the trapdoor');
    assert.deepEqual(topStatus(feature),{active:false});
    assert.equal(runtime.stopReason,'Pearl Loader check complete');
    assert.equal(logs.length,1);
    assert.equal(logs[0].details.pearlSet,pearlSet);
    await delay(0);
    assert.deepEqual(recorded,[],'a check is not counted as a load');
    feature.dispose();
  }
}

// The pearl shows up only after the loader has looked once, and the server
// drops the first whisper: the loader looks again, and resends until echoed.
async function testPearlCheckRecheckAndWhisperEcho() {
  const chats = [];
  let looks = 0;
  const bot = new EventEmitter();
  Object.assign(bot, {
    entity:{position:new Vec3(9,64,-20),eyeHeight:1.62},
    world:{raycast:() => ({position:new Vec3(10,64,-20)})},
    pathfinder:{setMovements() {},async goto() {}},
    async waitForChunksToLoad() {},
    blockAt:() => ({name:'oak_trapdoor',position:new Vec3(10,64,-20),getProperties:() => ({open:true})}),
    canSeeBlock:() => true,
    chat(message) {
      chats.push(message);
      if (chats.length > 1) setImmediate(() => bot.emit('messagestr',`To bdiev_: ${message.replace('/w bdiev_ ','')}`));
    }
  });
  Object.defineProperty(bot,'entities',{get() {
    looks += 1;
    return looks > 2 ? {pearl:{name:'ender_pearl',position:new Vec3(10.5,64.5,-19.5)}} : {};
  }});
  const runtime = new EventEmitter();
  runtime.bot = bot;
  runtime.assignTask = () => {};
  const order = [];
  runtime.stop = async () => { order.push('stop'); runtime.bot = null; };
  const logs = [];
  const feature = createPearlLoaderFeature({
    log:(level,message,details) => logs.push({level,message,details}),
    pool:{query:async () => ({rows:[{username:'bdiev_',pearl_hatch_x:10,pearl_hatch_y:64,pearl_hatch_z:-20}]})},
    getRegistry:() => ({load:async () => {},list:() => [loaderAccount]}),
    getManager:() => ({get:() => runtime,recreate:async () => {}}),
    movementsFactory:() => ({}),
    pearlRecheckMs:1,
    whisperEchoTimeoutMs:20,
    whisperFlushMs:1
  });

  await feature.handlePrimaryWhisper('bdiev_','pearl');
  assert.equal(looks,4,'the loader looks again before saying the pearl is not set, and scans the chambers before leaving');
  assert.deepEqual(chats,Array(2).fill('/w bdiev_ Your ender pearl is set. Whisper "load" when you need it.'),
    'a whisper the server did not echo is sent once more');
  assert.equal(order.at(-1),'stop','the loader leaves only after the whisper went out');
  assert.equal(logs[0].details.pearlSet,true);
  const timeline = logs[0].details.timeline.map(entry => entry.message);
  assert.ok(timeline.includes('No ender pearl seen yet; looking again.'));
  assert.ok(timeline.includes('The server did not echo the whisper.'));
  feature.dispose();
}

// The server is unreachable on the first try (EHOSTUNREACH): the runtime
// reconnects by itself, and the request goes on instead of failing.
async function testConnectionRetry() {
  const chats = [];
  const bot = {
    entity:{position:new Vec3(9,64,-20),eyeHeight:1.62},
    entities:{pearl:{name:'ender_pearl',position:new Vec3(10.5,64.5,-19.5)}},
    world:{raycast:() => ({position:new Vec3(10,64,-20)})},
    pathfinder:{setMovements() {},async goto() {}},
    async waitForChunksToLoad() {},
    blockAt:() => ({name:'oak_trapdoor',position:new Vec3(10,64,-20),getProperties:() => ({open:true})}),
    canSeeBlock:() => true,
    chat:message => chats.push(message)
  };
  const runtime = new EventEmitter();
  runtime.status = 'connecting';
  runtime.assignTask = () => {};
  runtime.stop = async reason => { runtime.stopReason = reason; runtime.bot = null; runtime.status = 'stopped'; };
  const logs = [];
  const feature = createPearlLoaderFeature({
    log:(level,message,details) => logs.push({level,message,details}),
    pool:{query:async () => ({rows:[{username:'bdiev_',pearl_hatch_x:10,pearl_hatch_y:64,pearl_hatch_z:-20}]})},
    getRegistry:() => ({load:async () => {},list:() => [loaderAccount]}),
    getManager:() => ({get:() => runtime,recreate:async () => {}}),
    movementsFactory:() => ({}),
    whisperFlushMs:1
  });

  const request = feature.handlePrimaryWhisper('bdiev_','check');
  await delay(5);
  runtime.emit('status',{status:'error'});
  runtime.emit('end','socketClosed');
  await delay(5);
  assert.equal(feature.getStatus().stage,'connecting','a failed attempt does not end the request');
  runtime.bot = bot;
  runtime.status = 'connected';
  runtime.emit('status',{status:'connected'});
  await request;
  assert.deepEqual(chats,['/w bdiev_ Your ender pearl is set. Whisper "load" when you need it.']);
  assert.equal(runtime.stopReason,'Pearl Loader check complete');
  assert.equal(logs[0].details.pearlSet,true);
  assert.ok(logs[0].details.timeline.some(entry => entry.message === 'Connection attempt failed; the loader tries again.'));
  feature.dispose();
}

async function testReadyConfirmationTimeout() {
  assert.equal(READY_TIMEOUT_MS, 120_000, 'the default Yes timeout must be two minutes');
  const chats = [];
  const taskStates = [];
  const bot = {
    entity:{position:new Vec3(9,64,-20),eyeHeight:1.62},
    entities:{pearl:{name:'ender_pearl',position:new Vec3(10.5,64.5,-19.5)}},
    world:{raycast:() => ({position:new Vec3(10,64,-20)})},
    pathfinder:{setMovements() {},async goto() {}},
    async waitForChunksToLoad() {},
    blockAt:() => ({name:'oak_trapdoor',position:new Vec3(10,64,-20),getProperties:() => ({open:true,facing:'west',half:'bottom'})}),
    canSeeBlock:() => true,
    async lookAt() {},
    chat:message => chats.push(message)
  };
  const runtime = new EventEmitter();
  runtime.bot = bot;
  runtime.assignTask = task => taskStates.push(task);
  runtime.stop = async reason => { runtime.stopReason = reason; runtime.bot = null; };
  const feature = createPearlLoaderFeature({
    pool:{query:async () => ({rows:[{username:'bdiev_',pearl_hatch_x:10,pearl_hatch_y:64,pearl_hatch_z:-20}]})},
    getRegistry:() => ({load:async () => {},list:() => [loaderAccount]}),
    getManager:() => ({get:() => runtime,recreate:async () => {}}),
    movementsFactory:() => ({}),
    navigationSettleMs:1,
    readyTimeoutMs:10
  });

  await feature.handlePrimaryWhisper('bdiev_','Load');
  await delay(30);
  assert.deepEqual(withReadyPrompt(chats),[
    `/w bdiev_ ${READY_PROMPT}`,
    '/w bdiev_ I did not receive an answer, so I am leaving.'
  ]);
  assert.deepEqual(topStatus(feature),{active:false});
  assert.deepEqual(taskStates,['pearl_loader','idle']);
  assert.equal(runtime.stopReason,'Pearl Loader request ended');
}

async function testReadyReminder() {
  async function run(answer) {
    const chats = [];
    const bot = {
      entity:{position:new Vec3(9,64,-20),eyeHeight:1.62},
      entities:{pearl:{name:'ender_pearl',position:new Vec3(10.5,64.5,-19.5)}},
      world:{raycast:() => ({position:new Vec3(10,64,-20)})},
      pathfinder:{setMovements() {},async goto() {}},
      async waitForChunksToLoad() {},
      // Already closed: confirming clicks nothing
      blockAt:() => ({name:'oak_trapdoor',position:new Vec3(10,64,-20),getProperties:() => ({open:false,facing:'west',half:'bottom'})}),
      canSeeBlock:() => true,
      async lookAt() {},
      chat:message => chats.push(message)
    };
    const runtime = new EventEmitter();
    runtime.bot = bot;
    runtime.assignTask = () => {};
    runtime.stop = async () => { runtime.bot = null; };
    const feature = createPearlLoaderFeature({
      pool:{query:async () => ({rows:[{username:'bdiev_',pearl_hatch_x:10,pearl_hatch_y:64,pearl_hatch_z:-20}]})},
      getRegistry:() => ({load:async () => {},list:() => [loaderAccount]}),
      getManager:() => ({get:() => runtime,recreate:async () => {}}),
      movementsFactory:() => ({}),
      navigationSettleMs:1,
      readyTimeoutMs:200,
      readyReminderMs:100
    });
    await feature.handlePrimaryWhisper('bdiev_','Load');
    if (answer) await feature.handleLoaderWhisper(loaderAccount.id,'bdiev_',answer);
    await delay(300);
    feature.dispose();
    return withReadyPrompt(chats);
  }
  const [silent, confirmed, cancelled] = await Promise.all([run(null), run('yes'), run('cancel')]);
  assert.equal(silent.length,3);
  assert.match(silent[1],/Still waiting for you! Reply "\/r yes"/,'a silent player is asked once more');
  assert.match(silent[2],/I did not receive an answer/,'and then the loader leaves');
  assert.ok(!confirmed.some(line => /Still waiting/.test(line)),'no reminder after the answer');
  assert.ok(!cancelled.some(line => /Still waiting/.test(line)),'no reminder after cancelling');
}

function testPlayerErrorMessages() {
  const vandora = { ...loaderAccount,pearlKeyword:'vandora' };
  const say = (message, stage) => playerErrorMessage(new Error(message),vandora,stage);
  assert.match(say('its Microsoft sign-in is not finished yet.','lookup'),/not signed in yet/);
  assert.match(say('Pearl Loader did not join the server in time.','connecting'),/could not stay connected.*not touched/);
  assert.match(say('Pearl Loader could not approach the trapdoor after 2 attempts: The configured Pearl Loader block is not a trapdoor.','navigating'),
    /no trapdoor at your saved pearl hatch coordinates at "vandora"/,'the cause wins over the failed walk');
  const pulling = say('Pearl Loader disconnected: socketClosed','waiting_visibility');
  assert.match(pulling,/whisper "check vandora"/);
  assert.doesNotMatch(pulling,/not touched/,'after "yes" the pearl may be gone');
  assert.match(say('Something odd: {"code":42}','lookup'),/ran into a problem/);
  assert.doesNotMatch(say('Something odd: {"code":42}','lookup'),/42/,'unknown errors do not leak to the player');
  assert.equal(waitText(41_000),'about 40 seconds');
  assert.equal(waitText(1_000),'about 5 seconds');
  assert.equal(waitText(118_000),'about 2 minutes');
}

// The usual wait is worked out by a real Postgres from the recorded requests
async function testUsualWait() {
  const db = new PGlite();
  const migrations = path.join(__dirname,'../database/migrations');
  for (const file of ['062_pearl_loader_requests.sql','082_pearl_loader_cancelled.sql','104_pearl_loader_ready_time.sql']) {
    await db.exec(fs.readFileSync(path.join(migrations,file),'utf8'));
  }
  const addRequest = (accountId, readyMs) => db.query(
    "INSERT INTO pearl_loader_requests (username,account_id,outcome,ready_ms) VALUES ('x',$1,'completed',$2)",[accountId,readyMs]);
  await addRequest(loaderAccount.id,20_000);
  await addRequest(loaderAccount.id,40_000);
  await addRequest(loaderAccount.id,null);
  await addRequest('00000000-0000-4000-8000-000000000009',500_000);
  const replies = [];
  const bot = {
    entity:{position:new Vec3(9,64,-20),eyeHeight:1.62},
    entities:{pearl:{name:'ender_pearl',position:new Vec3(10.5,64.5,-19.5)}},
    world:{raycast:() => ({position:new Vec3(10,64,-20)})},
    pathfinder:{setMovements() {},async goto() {}},
    async waitForChunksToLoad() {},
    blockAt:() => ({name:'oak_trapdoor',position:new Vec3(10,64,-20),getProperties:() => ({open:true,facing:'west',half:'bottom'})}),
    canSeeBlock:() => true,
    async lookAt() {},
    chat() {}
  };
  const runtime = new EventEmitter();
  runtime.assignTask = () => {};
  runtime.stop = async () => { runtime.bot = null; };
  const feature = createPearlLoaderFeature({
    pool:{query:async (sql,params) => /pearl_loader_requests/.test(sql) ? db.query(sql,params)
      : {rows:[{username:'bdiev_',pearl_hatch_x:10,pearl_hatch_y:64,pearl_hatch_z:-20}]}},
    getRegistry:() => ({load:async () => {},list:() => [loaderAccount]}),
    getManager:() => ({get:() => runtime,recreate:async () => { runtime.bot = bot; }}),
    sendPrimaryWhisper:async (username,message) => replies.push(message),
    movementsFactory:() => ({}),
    navigationSettleMs:1
  });
  await feature.handlePrimaryWhisper('bdiev_','load');
  assert.equal(replies.at(-1),'Pearl Loader is on its way to your pearl.','two timed requests are too few');
  await feature.handlePrimaryWhisper('bdiev_','cancel');
  await delay(50);
  const saved = await db.query("SELECT ready_ms FROM pearl_loader_requests WHERE outcome='cancelled'");
  assert.equal(saved.rows.length,1);
  assert.ok(Number.isInteger(saved.rows[0].ready_ms),'the time to get ready is recorded');
  await db.query("DELETE FROM pearl_loader_requests WHERE outcome='cancelled'");
  await addRequest(loaderAccount.id,60_000);
  await feature.handlePrimaryWhisper('bdiev_','load');
  assert.equal(replies.at(-1),'Pearl Loader is on its way to your pearl, usually about 40 seconds.',
    'the median of this loader only');
  feature.dispose();
  await db.close();
}

async function testQueue() {
  const replies = [];
  const chats = [];
  let releaseNavigation = null;
  const bot = {
    entity:{position:new Vec3(9,64,-20),eyeHeight:1.62},
    entities:{},
    world:{raycast:() => ({position:new Vec3(10,64,-20)})},
    pathfinder:{setMovements() {},goto:() => new Promise(resolve => { releaseNavigation = resolve; })},
    async waitForChunksToLoad() {},
    blockAt:() => ({name:'oak_trapdoor',position:new Vec3(10,64,-20),getProperties:() => ({open:true})}),
    canSeeBlock:() => true,
    chat:message => chats.push(message)
  };
  const runtime = new EventEmitter();
  runtime.assignTask = () => {};
  const stops = [];
  runtime.stop = async reason => { stops.push(reason); runtime.bot = null; };
  const logs = [];
  const recorded = [];
  let recreates = 0;
  const feature = createPearlLoaderFeature({
    log:(level,message,details) => logs.push({level,message,details}),
    pool:{query:async (sql,params) => {
      if (/INSERT INTO pearl_loader_requests/.test(sql)) { recorded.push(params[2]); return {rows:[]}; }
      return {rows:[{username:params[0],pearl_hatch_x:10,pearl_hatch_y:64,pearl_hatch_z:-20}]};
    }},
    getRegistry:() => ({load:async () => {},list:() => [loaderAccount]}),
    getManager:() => ({get:() => runtime,recreate:async () => { recreates += 1; runtime.bot = bot; }}),
    sendPrimaryWhisper:async (username,message) => replies.push({username,message}),
    movementsFactory:() => ({}),
    navigationSettleMs:1,
    queueTimeoutMs:40,
    pearlRecheckAttempts:1,
    whisperFlushMs:1
  });

  const first = feature.handlePrimaryWhisper('Alice','load');
  await delay(5);
  assert.equal(feature.getStatus().stage,'navigating');
  await feature.handlePrimaryWhisper('Bob','load');
  await feature.handlePrimaryWhisper('Carol','load');
  assert.match(replies.find(r => r.username === 'Bob').message,/busy with Alice\. You are #1 in the queue; your place is held for 1 minute/);
  assert.match(replies.find(r => r.username === 'Carol').message,/#2 in the queue/);
  await feature.handlePrimaryWhisper('Carol','load');
  assert.match(replies.at(-1).message,/You are #2 in the Pearl Loader queue/,'asking again tells the position');
  assert.deepEqual(feature.getStatus().queue.map(entry => [entry.username,entry.position]),[['Bob',1],['Carol',2]]);

  assert.equal(await feature.handlePrimaryWhisper('Bob','cancel'),true);
  assert.equal(replies.at(-1).message,'You left the Pearl Loader queue.');
  assert.deepEqual(feature.getStatus().queue.map(entry => [entry.username,entry.position]),[['Carol',1]],'the rest move up');
  assert.equal(await feature.handlePrimaryWhisper('Dave','cancel'),false,'a cancel from someone not waiting is an ordinary whisper');

  // Alice's run ends (no pearl): Carol is served next
  releaseNavigation();
  await first;
  await delay(5);
  assert.equal(feature.getStatus().username,'Carol');
  assert.ok(replies.some(r => r.username === 'Carol' && /Your turn/.test(r.message)));
  assert.deepEqual(stops,[],'with a player waiting the loader stays in game');
  assert.equal(recreates,1,'the next player is served without reconnecting');
  assert.ok(logs.at(-1).details.timeline.some(entry => entry.message === 'Staying in game for the next player in the queue.'));

  // Carol calls her own request off while the loader walks; Erin's place expires meanwhile
  await feature.handlePrimaryWhisper('Erin','load');
  assert.equal(await feature.handlePrimaryWhisper('Carol','cancel'),true);
  assert.equal(replies.at(-1).message,'Your Pearl Loader request is cancelled.');
  assert.deepEqual(stops,[],'Erin is waiting, so the loader stays in game after the cancel');
  await delay(5);
  assert.equal(feature.getStatus().username,'Erin','the next one is served after a cancel');
  assert.equal(recreates,1);
  assert.ok(recorded.includes('cancelled'));

  await feature.handlePrimaryWhisper('Frank','load');
  await delay(60);
  assert.equal(feature.getStatus().queue,undefined,'an expired place leaves the queue');
  assert.match(replies.filter(r => r.username === 'Frank').at(-1).message,/expired/);
  feature.dispose();
}

function testEnderPearlRadius() {
  const hatch = {x:10,y:64,z:-20};
  const center = new Vec3(10.5,64.5,-19.5);
  assert.equal(hasEnderPearlNear({entities:{pearl:{name:'ender_pearl',position:center.offset(2,0,0)}}},hatch),true,
    'a thrown pearl exactly two blocks away is accepted');
  assert.equal(hasEnderPearlNear({entities:{pearl:{name:'ender_pearl',position:center.offset(2.01,0,0)}}},hatch),false,
    'a thrown pearl outside the two-block radius is rejected');
  assert.equal(hasEnderPearlNear({entities:{item:{name:'item',displayName:'Ender Pearl',position:center}}},hatch),false,
    'a dropped pearl item is not mistaken for a thrown pearl');
}

async function testMissingCoordinates() {
  const replies = [];
  const feature = createPearlLoaderFeature({
    pool:{query:async () => ({rows:[{username:'NoHatch',pearl_hatch_x:null,pearl_hatch_y:null,pearl_hatch_z:null}]})},
    getRegistry:() => ({list:() => [loaderAccount]}),
    getManager:() => ({start:async () => { throw new Error('must not start'); }}),
    sendPrimaryWhisper:async (username,message) => replies.push({username,message})
  });
  assert.equal(await feature.handlePrimaryWhisper('NoHatch','load'),true);
  assert.match(replies[0].message,/coordinates are not configured/i);
  assert.equal(await feature.handlePrimaryWhisper('NoHatch','loader'),false);
}

function testRestrictedRuntimeModules() {
  const modules = createModulesForBot({accountId:loaderAccount.id,account:loaderAccount});
  assert.throws(() => modules.obsidianFarm.configure(1,2,3),/disabled for the Pearl Loader/);
  assert.doesNotThrow(() => modules.obsidianFarm.configureRuntime({}),
    'runtime wiring must remain available without enabling Obsidian Farm');
  assert.throws(() => modules.killAura.setEnabled(true),/disabled for the Pearl Loader/);
  assert.throws(() => modules.follow.start('Player'),/disabled for the Pearl Loader/);
  assert.equal(modules.killAura.getStatus().enabled,false);
}

function testYesConfirmationWords() {
  for (const word of ['yes','YES','Yea','ya','Yep','yep!','yes.','Yeah','yup','Yesss!!','ok','OK :)','okay','k','sure','Sure thing',
    'of course','ready','Ready!','im ready',"I'm ready",'go','GO GO','lets go',"Let's go!",'do it','yes, please','+','++',
    'Да','ага','ок','го','давай','Погнали!','готов']) {
    assert.ok(isReadyConfirmation(word),`"${word}" confirms the Pearl Loader`);
  }
  for (const word of ['no','nope','not yet','wait','later','yes but wait','nah','нет','стоп','','   ','-','?']) {
    assert.ok(!isReadyConfirmation(word),`"${word}" does not confirm the Pearl Loader`);
  }
}

function testReadyPrompts() {
  assert.ok(READY_PROMPTS.length >= 10,'the Loader has a varied set of ready prompts');
  assert.equal(new Set(READY_PROMPTS).size,READY_PROMPTS.length,'ready prompts are unique');
  for (const message of READY_PROMPTS) {
    assert.ok(/^[ -~]+$/.test(message),`prompt is plain ASCII: ${message}`);
    assert.ok(`/w ${'x'.repeat(16)} ${message}`.length <= 256,`prompt fits a chat message: ${message}`);
    const suggested = message.match(/"\/r ([^"]+)"/);
    assert.ok(suggested,`prompt tells the player what to reply: ${message}`);
    assert.ok(isReadyConfirmation(suggested[1]),`the suggested reply is accepted: ${message}`);
  }
  let previous = pickReadyPrompt(() => 0);
  for (let i = 0; i < 50; i++) {
    const next = pickReadyPrompt(() => 0);
    assert.notEqual(next,previous,'the same ready prompt is never sent twice in a row');
    previous = next;
  }
}

function testPearlReloadReminders() {
  assert.ok(PEARL_RELOAD_REMINDERS.length >= 10,'the Loader has a varied set of reload reminders');
  assert.equal(new Set(PEARL_RELOAD_REMINDERS).size,PEARL_RELOAD_REMINDERS.length,'reload reminders are unique');
  for (const message of PEARL_RELOAD_REMINDERS) {
    assert.ok(/^[ -~]+$/.test(message),`reminder is plain ASCII: ${message}`);
    assert.ok(`/w ${'x'.repeat(16)} ${message}`.length <= 256,`reminder fits a chat message: ${message}`);
  }
  let previous = pickPearlReloadReminder(() => 0);
  for (let i = 0; i < 50; i++) {
    const next = pickPearlReloadReminder(() => 0);
    assert.notEqual(next,previous,'the same reminder is never sent twice in a row');
    previous = next;
  }
}

async function testLoaderRuntimeWhispers() {
  const bot = new EventEmitter();
  bot.pathfinder = {};
  bot.quit = () => {};
  const runtime = new MinecraftBotRuntime({account:loaderAccount,botFactory:() => bot});
  await runtime.start();
  let whisper = null;
  runtime.once('whisper', event => { whisper = event; });
  bot.emit('whisper','bdiev_','Yes');
  assert.deepEqual(whisper,{accountId:loaderAccount.id,username:'bdiev_',message:'Yes'});
  await runtime.destroy();
}

// A small in-memory stand-in for the tables the chamber scan uses
function scanPool(players) {
  const scans = new Map();
  return {
    scans,
    async query(sql, params = []) {
      if (/INSERT INTO pearl_chamber_scans/.test(sql)) {
        const [xs, ys, zs, present, found, blocks, checkedAt] = params;
        xs.forEach((x, index) => {
          const key = `${x} ${ys[index]} ${zs[index]}`;
          const old = scans.get(key);
          scans.set(key, {
            pearl_present:present[index], hatch_found:found[index], block_name:blocks[index], checked_at:checkedAt,
            empty_reminded_at:present[index] || !found[index] ? null : old?.empty_reminded_at ?? null
          });
        });
        return { rows:[] };
      }
      if (/UPDATE pearl_chamber_scans SET empty_reminded_at=NOW/.test(sql)) {
        const row = scans.get(params.join(' '));
        if (!row || row.pearl_present || !row.hatch_found || row.empty_reminded_at) return { rows:[] };
        row.empty_reminded_at = new Date().toISOString();
        return { rows:[{ checked_at:row.checked_at }] };
      }
      if (/UPDATE pearl_chamber_scans SET empty_reminded_at=NULL/.test(sql)) {
        const row = scans.get(params.join(' '));
        if (row) row.empty_reminded_at = null;
        return { rows:[] };
      }
      if (/FROM pearl_chamber_scans/.test(sql)) {
        const row = scans.get(params.join(' '));
        return { rows:row ? [row] : [] };
      }
      if (/SELECT pearl_hatches,pearl_hatch_x/.test(sql)) return { rows:players };
      if (/FROM player_activity pa/.test(sql)) {
        return { rows:players.filter(player => player.username.toLowerCase() === String(params[0]).toLowerCase()) };
      }
      return { rows:[] };
    }
  };
}

// The loader looks at every chamber it can see while in game, and "pearl" is
// then answered by the primary without sending the loader out again.
async function testChamberScanAnswersPearl() {
  const players = [
    { username:'bdiev_', pearl_hatch_x:10, pearl_hatch_y:64, pearl_hatch_z:-20 },
    { username:'Alice', pearl_hatch_x:14, pearl_hatch_y:64, pearl_hatch_z:-20 },
    { username:'Bob', pearl_hatch_x:18, pearl_hatch_y:64, pearl_hatch_z:-20 },
    { username:'FarAway', pearl_hatch_x:500, pearl_hatch_y:64, pearl_hatch_z:-20 }
  ];
  const pool = scanPool(players);
  const bot = {
    entity:{position:new Vec3(9,64,-20),eyeHeight:1.62},
    entities:{
      own:{name:'ender_pearl',position:new Vec3(10.5,64.5,-19.5)},
      alice:{name:'ender_pearl',position:new Vec3(14.5,64.5,-19.5)}
    },
    world:{raycast:() => ({position:new Vec3(10,64,-20)})},
    pathfinder:{setMovements() {},async goto() {}},
    async waitForChunksToLoad() {},
    blockAt:position => position.x === 500 ? null
      : ({name:'oak_trapdoor',position,getProperties:() => ({open:true})}),
    canSeeBlock:() => true,
    chat() {}
  };
  const runtime = new EventEmitter();
  runtime.bot = bot;
  runtime.assignTask = () => {};
  let starts = 0;
  runtime.stop = async () => { runtime.bot = null; };
  const replies = [];
  const logs = [];
  const feature = createPearlLoaderFeature({
    pool,
    log:(level,message,details) => logs.push({level,message,details}),
    getRegistry:() => ({load:async () => {},list:() => [loaderAccount]}),
    getManager:() => ({get:() => runtime,recreate:async () => { starts += 1; runtime.bot = bot; }}),
    sendPrimaryWhisper:async (username,message) => replies.push({username,message}),
    movementsFactory:() => ({}),
    whisperFlushMs:1
  });

  await feature.handlePrimaryWhisper('bdiev_','check');
  assert.equal(starts,1);
  assert.deepEqual([...pool.scans.entries()].map(([key,row]) => [key,row.pearl_present]).sort(),[
    ['10 64 -20',true],['14 64 -20',true],['18 64 -20',false]
  ],'every chamber in view is remembered, an unloaded one far away is left out');
  assert.ok(logs[0].details.timeline.some(entry => entry.message === 'Scanned the pearl chambers in view.' &&
    entry.missing === 1));

  await feature.handlePrimaryWhisper('Bob','pearl');
  await feature.handlePrimaryWhisper('alice','PEARL');
  assert.equal(starts,1,'"pearl" is answered from the scan; the loader does not connect');
  assert.deepEqual(replies.filter(reply => !/on its way/.test(reply.message)),[
    {username:'Bob',message:'Your ender pearl is not set (checked less than a minute ago). Whisper "check" to have it looked at now.'},
    {username:'alice',message:'Your ender pearl is set (checked less than a minute ago). Whisper "load" when you need it.'}
  ]);
  assert.equal(logs.at(-1).details.fromScan,true);

  await feature.handlePrimaryWhisper('FarAway','pearl');
  assert.equal(starts,2,'a chamber never scanned is looked at by the loader');

  // An old scan no longer answers
  pool.scans.set('18 64 -20',{pearl_present:false,checked_at:new Date(Date.now() - CHAMBER_SCAN_MAX_AGE_MS - 1000).toISOString()});
  await feature.handlePrimaryWhisper('Bob','pearl');
  assert.equal(starts,3,'a stale scan sends the loader out again');
  feature.dispose();
}

// Any bot in game keeps the chambers checked: a wrong hatch is flagged, and a
// player whose chamber is empty hears about it once when joining.
async function testBackgroundScanAndEmptyReminder() {
  const players = [
    { username:'Alice', pearl_hatch_x:10, pearl_hatch_y:64, pearl_hatch_z:-20 },
    { username:'Bob', pearl_hatch_x:14, pearl_hatch_y:64, pearl_hatch_z:-20 },
    { username:'Wrong', pearl_hatch_x:12, pearl_hatch_y:70, pearl_hatch_z:-20 },
    { username:'Unloaded', pearl_hatch_x:900, pearl_hatch_y:64, pearl_hatch_z:0 }
  ];
  const pool = scanPool(players);
  const entities = { alice:{name:'ender_pearl',position:new Vec3(10.5,64.5,-19.5)} };
  const blockAt = position => position.x === 900 ? null
    : position.y === 70 ? {name:'stone',position}
    : {name:'spruce_trapdoor',position,getProperties:() => ({open:true})};
  const primary = { entity:{position:new Vec3(12,64,-20)}, entities, blockAt };
  const farBot = { entity:{position:new Vec3(300,64,0)}, entities:{}, blockAt };
  const whispers = [];
  let whisperFails = false;
  const logs = [];
  const feature = createPearlLoaderFeature({
    pool,
    log:(level,message,details) => logs.push({level,message,details}),
    getRegistry:() => ({load:async () => {},list:() => [loaderAccount]}),
    getManager:() => ({get:() => null}),
    sendPrimaryWhisper:async (username,message) => {
      if (whisperFails) throw new Error('WheatMagnate is not connected.');
      whispers.push({username,message});
    }
  });

  await feature.scanWithBots([primary,farBot,null]);
  const status = key => { const row = pool.scans.get(key); return row && [row.pearl_present,row.hatch_found,row.block_name]; };
  assert.deepEqual(status('10 64 -20'),[true,true,'spruce_trapdoor']);
  assert.deepEqual(status('14 64 -20'),[false,true,'spruce_trapdoor']);
  assert.deepEqual(status('12 70 -20'),[false,false,'stone'],'a loaded block that is not a trapdoor flags the coordinates');
  assert.equal(pool.scans.has('900 64 0'),false,'a chamber no bot has loaded is left unknown');

  await feature.handlePrimaryWhisper('Wrong','pearl');
  assert.match(whispers.at(-1).message,/no trapdoor at your saved pearl hatch coordinates/);

  assert.equal(await feature.remindEmptyChamber('Alice'),false,'a set chamber needs no reminder');
  assert.equal(await feature.remindEmptyChamber('Wrong'),false,'a wrong hatch is not reported as empty');
  whisperFails = true;
  await assert.rejects(feature.remindEmptyChamber('Bob'));
  whisperFails = false;
  assert.equal(await feature.remindEmptyChamber('Bob'),true,'a reminder that could not be sent is tried again');
  assert.match(whispers.at(-1).message,/^Your pearl chamber is empty \(checked less than a minute ago\)\./);
  assert.equal(await feature.remindEmptyChamber('Bob'),false,'the reminder is sent only once');
  await feature.scanWithBots([primary]);
  assert.equal(await feature.remindEmptyChamber('Bob'),false,'still empty on the next scan: no second reminder');
  entities.bob = {name:'ender_pearl',position:new Vec3(14.5,64.5,-19.5)};
  await feature.scanWithBots([primary]);
  delete entities.bob;
  await feature.scanWithBots([primary]);
  assert.equal(await feature.remindEmptyChamber('Bob'),true,'once a pearl was seen, a new empty chamber is reminded again');
  feature.dispose();
}

// A loader kept in game for the queue leaves if nobody takes it in time
async function testWarmLoaderTimeout() {
  const bot = {
    entity:{position:new Vec3(9,64,-20),eyeHeight:1.62},
    entities:{},
    world:{raycast:() => ({position:new Vec3(10,64,-20)})},
    pathfinder:{setMovements() {},async goto() {}},
    async waitForChunksToLoad() {},
    blockAt:() => ({name:'oak_trapdoor',position:new Vec3(10,64,-20),getProperties:() => ({open:true})}),
    canSeeBlock:() => true,
    chat() {}
  };
  const runtime = new EventEmitter();
  runtime.assignTask = () => {};
  const stops = [];
  runtime.stop = async reason => { stops.push(reason); runtime.bot = null; };
  const players = [
    { username:'Alice', pearl_hatch_x:10, pearl_hatch_y:64, pearl_hatch_z:-20 },
    { username:'Ghost', pearl_hatch_x:12, pearl_hatch_y:64, pearl_hatch_z:-20 }
  ];
  const feature = createPearlLoaderFeature({
    pool:scanPool(players),
    getRegistry:() => ({load:async () => {},list:() => [loaderAccount]}),
    getManager:() => ({get:() => runtime,recreate:async () => { runtime.bot = bot; }}),
    sendPrimaryWhisper:async () => {},
    movementsFactory:() => ({}),
    pearlRecheckAttempts:1,
    whisperFlushMs:1,
    queueTimeoutMs:1_000,
    warmLoaderTimeoutMs:30
  });
  const first = feature.handlePrimaryWhisper('Alice','check');
  await feature.handlePrimaryWhisper('Ghost','load');
  // Ghost's hatch is removed while Ghost waits, so nobody uses the loader that stayed in game
  players.pop();
  await first;
  await delay(10);
  assert.deepEqual(stops,[],'the loader first stays for the queued player');
  await delay(50);
  assert.deepEqual(stops,['Pearl Loader queue is empty'],'unclaimed, it leaves after the timeout');
  feature.dispose();
}

// Several bases: each loader has its own word, its own chambers and its own
// queue, and they work at the same time
async function testSeveralBases() {
  const base = { id:'00000000-0000-4000-8000-0000000000b1', username:'BaseBot', displayName:'Base Bot', role:'pearl_loader', isDefault:false, pearlKeyword:'Base' };
  const farm = { id:'00000000-0000-4000-8000-0000000000f1', username:'FarmBot', displayName:'Farm Bot', role:'pearl_loader', isDefault:false, pearlKeyword:'farm' };
  const primary = { id:'00000000-0000-4000-8000-000000000001', username:'Main', role:'general', isDefault:true };
  const hatchOf = { [base.id]:new Vec3(10,64,-20), [farm.id]:new Vec3(30,64,-20) };
  const players = [
    { username:'bdiev_', pearl_hatches:{ [base.id]:{ x:10,y:64,z:-20 }, [farm.id]:{ x:30,y:64,z:-20 } } },
    { username:'Alice', pearl_hatches:{ [base.id]:{ x:12,y:64,z:-20 } } }
  ];
  function makeRuntime(accountId) {
    const runtime = new EventEmitter();
    runtime.assignTask = () => {};
    runtime.stop = async () => { runtime.bot = null; };
    runtime.connect = () => {
      const hatch = hatchOf[accountId];
      runtime.bot = {
        entity:{ position:hatch.offset(-1,0,0),eyeHeight:1.62 },
        entities:{
          a:{ name:'ender_pearl',position:new Vec3(10.5,64.5,-19.5) },
          b:{ name:'ender_pearl',position:new Vec3(12.5,64.5,-19.5) },
          c:{ name:'ender_pearl',position:new Vec3(30.5,64.5,-19.5) }
        },
        world:{},
        pathfinder:{
          setMovements() {},
          async goto(goal) {
            const near = goal.goals[0];
            runtime.bot.entity.position = new Vec3(near.x - 1, near.y, near.z);
          }
        },
        async waitForChunksToLoad() {},
        blockAt:position => ({ name:'oak_trapdoor',position,getProperties:() => ({ open:true,facing:'west',half:'bottom' }) }),
        canSeeBlock:() => true,
        async lookAt() {},
        chat() {}
      };
    };
    return runtime;
  }
  const runtimes = { [base.id]:makeRuntime(base.id), [farm.id]:makeRuntime(farm.id) };
  const started = [];
  const replies = [];
  const feature = createPearlLoaderFeature({
    pool:scanPool(players),
    getRegistry:() => ({ load:async () => {},list:() => [primary, base, farm] }),
    getManager:() => ({
      get:id => runtimes[id],
      recreate:async id => { started.push(id); runtimes[id].connect(); }
    }),
    sendPrimaryWhisper:async (username,message) => replies.push({ username,message }),
    movementsFactory:() => ({}),
    readyTimeoutMs:1_000
  });

  assert.equal(await feature.handlePrimaryWhisper('bdiev_','hello'),false,'an ordinary whisper is not a base word');
  assert.equal(await feature.handlePrimaryWhisper('bdiev_','check this'),false,'"check" with a word that is not a base goes on as a whisper');
  assert.equal(await feature.handlePrimaryWhisper('bdiev_','load'),true);
  assert.equal(replies.at(-1).message,
    'You have pearl chambers at several bases: "base", "farm". Whisper "base" for the base you need.',
    'with chambers at two bases "load" asks which one');
  assert.equal(await feature.handlePrimaryWhisper('bdiev_','load nope'),true);
  assert.equal(replies.at(-1).message,'There is no Pearl Loader called "nope". Bases: "base", "farm".');
  assert.equal(await feature.handlePrimaryWhisper('Alice','farm'),true);
  assert.equal(replies.at(-1).message,'Pearl hatch coordinates at "farm" are not configured. Ask an administrator to add them to your player card.',
    'a base where the player has no chamber is answered at once');
  assert.deepEqual(started,[],'nothing connects for an unclear request');

  assert.equal(await feature.handlePrimaryWhisper('bdiev_','FARM'),true,'the base word alone loads at that base');
  assert.equal(await feature.handlePrimaryWhisper('Alice','load'),true,'with one chamber "load" needs no word');
  assert.deepEqual(started,[farm.id, base.id],'each request goes to the loader of its base');
  const status = feature.getStatus();
  const byAccount = Object.fromEntries(status.loaders.map(item => [item.accountId, item]));
  assert.equal(byAccount[farm.id].username,'bdiev_');
  assert.equal(byAccount[farm.id].stage,'awaiting_yes');
  assert.equal(byAccount[base.id].username,'Alice','the other base serves another player at the same time');
  assert.equal(byAccount[base.id].stage,'awaiting_yes');

  assert.equal(await feature.handlePrimaryWhisper('bdiev_','load base'),true);
  assert.match(replies.at(-1).message,/^Pearl Loader "base" is busy with Alice\. You are #1 in the queue;/,
    'a busy base queues the player under its own name');
  assert.equal(await feature.handlePrimaryWhisper('bdiev_','cancel farm'),true);
  assert.equal(replies.at(-1).message,'Your Pearl Loader "farm" request is cancelled.');
  assert.equal(feature.getStatus().loaders.find(item => item.accountId === farm.id).active,false);
  assert.equal(feature.getStatus().loaders.find(item => item.accountId === base.id).queue.length,1,
    'cancelling at one base leaves the place at the other');
  assert.equal(await feature.handlePrimaryWhisper('bdiev_','cancel'),true,'"cancel" alone calls off the rest');
  assert.equal(replies.at(-1).message,'You left the Pearl Loader "base" queue.');
  feature.dispose();
}

(async () => {
  testTrapdoorInteractionFaces();
  testNavigationUsesRealTrapdoorShape();
  await testCompleteCycle();
  await testDelayedTrapdoorUpdate();
  await testRejectedTrapdoorInteractionRetries();
  await testNavigationTimeout();
  await testFalseNavigationSuccessIsRejected();
  await testTrapdoorRaycastBoundaryMissDoesNotBlockClick();
  await testMissingEnderPearl();
  await testPearlCheck();
  await testPearlCheckRecheckAndWhisperEcho();
  await testConnectionRetry();
  await testReadyConfirmationTimeout();
  await testReadyReminder();
  testPlayerErrorMessages();
  await testUsualWait();
  await testQueue();
  testEnderPearlRadius();
  await testMissingCoordinates();
  testRestrictedRuntimeModules();
  testYesConfirmationWords();
  testReadyPrompts();
  testPearlReloadReminders();
  await testLoaderRuntimeWhispers();
  await testChamberScanAnswersPearl();
  await testBackgroundScanAndEmptyReminder();
  await testWarmLoaderTimeout();
  await testSeveralBases();
  console.log('Pearl Loader feature tests passed.');
})().catch(error => { console.error(error); process.exitCode=1; });
