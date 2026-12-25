'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { AccountRegistry } = require('../site/accounts/account-registry');
const { ActiveAccountContext } = require('../site/accounts/active-account-context');
const { MinecraftBotRuntime } = require('../site/accounts/minecraft-bot-runtime');
const { BotManager } = require('../site/accounts/bot-manager');

class MemoryRepository {
  constructor(accounts=[]) { this.accounts=accounts.map(item=>({...item})); }
  async list(){return this.accounts.map(item=>({...item}));}
  async create(input){const account={id:input.id,sortOrder:this.accounts.length,isDefault:!this.accounts.length,...input};this.accounts.push(account);return {...account};}
  async update(id,changes){const account=this.accounts.find(item=>item.id===id);Object.assign(account,changes);return {...account};}
  async remove(id){const index=this.accounts.findIndex(item=>item.id===id);return index<0?null:this.accounts.splice(index,1)[0];}
}

const first={id:'00000000-0000-4000-8000-000000000001',username:'FirstBot',displayName:'First',host:'one.test',port:25565,authType:'microsoft',enabled:true,sortOrder:0,isDefault:true,reconnectBackoffMs:5000};
const second={id:'00000000-0000-4000-8000-000000000002',username:'SecondBot',displayName:'Second',host:'two.test',port:25566,authType:'microsoft',enabled:true,sortOrder:1,isDefault:false,reconnectBackoffMs:6000};

async function main(){
  const repository=new MemoryRepository([first]); const registry=new AccountRegistry(repository); await registry.load();
  await registry.add(second); assert.equal(registry.list().length,2,'second account is added');
  const context=new ActiveAccountContext(registry); assert.equal(context.current().id,first.id); context.select(second.id); assert.equal(context.current().id,second.id); await registry.remove(second.id); assert.equal(context.current().id,first.id,'deleted selection falls back to first account');

  await registry.add(second); const bots=[]; const factoryOptions=[];
  const manager=new BotManager({registry,startDelayMs:0,startJitterMs:0,runtimeFactory:account=>new MinecraftBotRuntime({account,authCacheRoot:path.join('data','auth-cache'),botFactory:options=>{factoryOptions.push(options);const bot=new EventEmitter();bot.pathfinder={};bot.quit=()=>{};bots.push(bot);return bot;}})});
  const [a,b]=await Promise.all([manager.start(first.id),manager.start(second.id)]); assert.equal(a.accountId,first.id);assert.equal(b.accountId,second.id);assert.equal(bots.length,2,'runtimes do not share Mineflayer instances');
  assert.equal(manager.getPrimaryContext()?.accountId,first.id,'primary context is resolved by account metadata');
  assert.equal(manager.getContext(second.id)?.accountId,second.id);
  assert.equal(manager.getBot(second.id),bots[1]);
  assert.equal(bots[1].listenerCount('whisper'),1,'every bot answers its own private messages');
  assert.notEqual(factoryOptions[0].profilesFolder,factoryOptions[1].profilesFolder,'auth-cache directories are isolated');
  const firstRuntime=manager.get(first.id); const secondRuntime=manager.get(second.id); assert.notEqual(firstRuntime.intervals,secondRuntime.intervals,'timer collections are isolated');
  const duplicate=await Promise.all([manager.start(first.id),manager.start(first.id)]); assert.equal(bots.length,2,'concurrent starts do not create duplicate runtimes'); assert.equal(duplicate[0].accountId,first.id);
  bots[1].username='RenamedSecondBot'; bots[1].emit('spawn'); assert.equal(secondRuntime.status,'connected','runtime accepts a renamed profile under the same immutable account ID'); assert.equal(secondRuntime.account.username,'RenamedSecondBot');
  let observedChat=null; secondRuntime.once('chat',event=>{observedChat=event;}); bots[1].emit('chat','LolRiTTeRBot','Player: 10 Days');
  assert.deepEqual(observedChat,{accountId:second.id,username:'LolRiTTeRBot',message:'Player: 10 Days'},'secondary runtimes expose player-info responses to the global observer');
  firstRuntime.assignTask('obsidian'); secondRuntime.assignTask('follow'); assert.equal(firstRuntime.task,'obsidian');assert.equal(secondRuntime.task,'follow');
  const managedSlots=[];
  managedSlots[5]={name:'diamond_helmet',displayName:'Diamond Helmet',count:1,slot:5,maxDurability:363,durabilityUsed:20};
  managedSlots[9]={name:'bread',displayName:'Bread',count:8,slot:9};
  managedSlots[45]={name:'totem_of_undying',displayName:'Totem of Undying',count:1,slot:45};
  bots[1].inventory={slots:managedSlots,items:()=>managedSlots.filter(Boolean)};
  bots[1].heldItem=managedSlots[9];
  const managedInventoryStatus=secondRuntime.getStatus();
  assert.equal(managedInventoryStatus.armor[0].slot,5,'managed runtime snapshots include equipment slots');
  assert.deepEqual(managedInventoryStatus.inventory.map(item=>item.slot),[9,45],'managed runtime snapshots keep main inventory and offhand slot numbers');
  assert.equal(managedInventoryStatus.heldItem.slot,9,'managed runtime snapshots include the held item');
  const firstBotBeforeSecondReconnect=bots[0];
  const oldSecondBot=bots[1];
  await manager.reconnect(second.id);
  assert.equal(bots.length,3,'reconnect creates exactly one replacement Mineflayer instance');
  assert.equal(oldSecondBot.eventNames().length,0,'reconnect removes every listener from the old bot');
  assert.equal(manager.getBot(first.id),firstBotBeforeSecondReconnect,'reconnecting Bot B does not replace Bot A');
  assert.equal(manager.getContext(second.id),secondRuntime,'reconnect preserves the account context and module instances');
  const paused=await manager.pause(second.id);
  assert.equal(paused.status,'paused');
  assert.equal(paused.connected,false,'paused accounts are disconnected from the Minecraft server');
  assert.equal(manager.getBot(second.id),null,'pause releases the Mineflayer instance');
  assert.equal(secondRuntime.reconnectTimer,null,'pause cannot schedule an automatic reconnect');
  const resumed=await manager.resume(second.id);
  assert.equal(resumed.status,'connecting','resume creates a fresh Minecraft connection');
  assert.equal(bots.length,4,'resume creates exactly one replacement bot');
  await manager.shutdown(); assert.equal(firstRuntime.status,'stopped');assert.equal(secondRuntime.status,'stopped');
  const publicStatus=firstRuntime.getStatus(); assert.equal(Object.hasOwn(publicStatus,'authCachePath'),true); assert.equal(publicStatus.authCachePath,undefined,'status never exposes auth-cache path');

  // Microsoft sign-in without entering the game
  {
    const flows=[]; let connections=0;
    const loader={...second,role:'pearl_loader',enabled:false};
    const signInManager=new BotManager({registry:{get:()=>loader},startDelayMs:0,runtimeFactory:account=>new MinecraftBotRuntime({
      account,botFactory:()=>{connections+=1;return new EventEmitter();},
      authflowFactory:options=>{
        const flow={options,msa:{polling:true}};
        flow.getMinecraftJavaToken=()=>new Promise((resolve,reject)=>{flow.resolve=resolve;flow.reject=reject;options.onMsaCode({user_code:`CODE${flows.length}`});});
        flows.push(flow); return flow;
      }
    })});
    const runtime=signInManager.ensureRuntime(second.id);
    const codes=[]; const signedIn=[];
    runtime.on('device-code',code=>codes.push(code.user_code)); runtime.on('signed-in',event=>signedIn.push(event.username));
    const tick=()=>new Promise(resolve=>setImmediate(resolve));
    await signInManager.signIn(second.id); await signInManager.signIn(second.id); await tick();
    assert.equal(flows.length,1,'a repeated request joins the sign-in in progress');
    assert.equal(codes.length,1,'the code reaches the administrator'); assert.equal(runtime.status,'authorizing'); assert.equal(runtime.signingIn,true);
    flows[0].resolve({profile:{name:'SecondBot'}}); await tick(); await tick();
    assert.deepEqual(signedIn,['SecondBot']); assert.equal(runtime.status,'stopped'); assert.equal(runtime.signingIn,false);

    void runtime.signIn(); await tick(); await runtime.stop();
    assert.equal(flows[1].msa.polling,false,'stop calls the sign-in off');
    assert.throws(()=>flows[1].options.onMsaCode({}),/cancelled/,'a cancelled sign-in asks for no new code');
    flows[1].reject(new Error('late')); await tick();
    assert.equal(runtime.status,'stopped','a cancelled sign-in leaves no error');

    void runtime.signIn(); await tick(); flows[2].reject(new Error('timed out')); await tick(); await tick();
    assert.equal(runtime.status,'error'); assert.match(runtime.lastError,/sign-in failed: timed out/);
    assert.equal(connections,0,'signing in never connects to the server'); assert.equal(runtime.reconnectTimer,null);
    await signInManager.shutdown();
  }

  let failedStarts=0;
  const retryRuntime=new MinecraftBotRuntime({account:second,reconnectBackoffMs:1000,botFactory:()=>{
    failedStarts += 1;
    throw new Error('temporary startup failure');
  }});
  await assert.rejects(retryRuntime.start(),/temporary startup failure/);
  assert.equal(retryRuntime.status,'connecting','a pre-Mineflayer startup failure enters the reconnect path');
  assert.ok(retryRuntime.reconnectTimer,'a pre-Mineflayer startup failure schedules a retry');
  assert.equal(failedStarts,1);
  await retryRuntime.stop();
  assert.equal(retryRuntime.reconnectTimer,null,'stopping cancels the startup retry');

  const safetyBot=new EventEmitter();
  safetyBot.pathfinder={};
  safetyBot.username='SecondBot'; safetyBot.food=12;
  safetyBot.entity={position:{distanceTo:position=>position.distance}};
  safetyBot.entities={enemy:{type:'player',username:'Enemy',position:{distance:8}}};
  safetyBot.inventory={items:()=>[{name:'raw_beef'},{name:'golden_carrot'}]};
  let equipped=null; let consumed=0; let quitReason=null;
  safetyBot.equip=async item=>{equipped=item.name;}; safetyBot.consume=async()=>{consumed+=1;};
  safetyBot.quit=reason=>{quitReason=reason; safetyBot.emit('end',reason);};
  const safetyRuntime=new MinecraftBotRuntime({account:second,reconnectBackoffMs:1000,dangerRadius:32,isWhitelisted:name=>name==='Friend',botFactory:()=>safetyBot});
  await safetyRuntime.start(); safetyBot.emit('spawn');
  await safetyRuntime.runAfkChecks();
  assert.match(quitReason,/Enemy/,'an unwhitelisted nearby player causes an immediate disconnect');
  assert.equal(safetyRuntime.reconnectTimer,null,'a security disconnect cannot reconnect into the threat');
  assert.equal(safetyRuntime.status,'stopped');

  const foodBot=new EventEmitter();
  foodBot.pathfinder={};
  foodBot.username='SecondBot'; foodBot.food=12; foodBot.entity={position:{distanceTo:()=>100}}; foodBot.entities={};
  foodBot.inventory={items:()=>[{name:'raw_beef'},{name:'bread'},{name:'golden_carrot'}]};
  foodBot.equip=async item=>{equipped=item.name;}; foodBot.consume=async()=>{consumed+=1;}; foodBot.quit=()=>{};
  const foodRuntime=new MinecraftBotRuntime({account:second,botFactory:()=>foodBot});
  await foodRuntime.start(); foodBot.emit('spawn'); consumed=0; equipped=null;
  await foodRuntime.runAfkChecks();
  assert.equal(equipped,'golden_carrot','auto-eat selects the best safe food instead of raw food');
  assert.equal(consumed,1);
  await foodRuntime.stop();

  const staggerStarts=[];
  const staggerManager=new BotManager({
    registry,
    startDelayMs:30,
    startJitterMs:0,
    runtimeFactory:account=>({
      accountId:account.id,isPrimary:Boolean(account.isDefault),bot:null,status:'stopped',
      async start(){return this.connectionGate(async()=>{this.status='connecting';staggerStarts.push(Date.now());return {accountId:this.accountId,status:this.status};});},
      async destroy(){this.status='stopped';},getStatus(){return {accountId:this.accountId,status:this.status};}
    })
  });
  await Promise.all([staggerManager.start(first.id),staggerManager.start(second.id)]);
  assert.ok(staggerStarts[1]-staggerStarts[0]>=25,'parallel starts are serialized with the configured handshake interval');
  await staggerManager.shutdown();

  // A primary connection noted while a queued slot is waiting (or sleeping its
  // jitter) must push that slot back by the full interval again.
  const externalGapManager=new BotManager({registry,startDelayMs:60,startJitterMs:20,random:()=>1,runtimeFactory:()=>null});
  externalGapManager.noteExternalConnectionStart();
  const slotStartedAt=externalGapManager.withConnectionSlot(async()=>Date.now());
  await new Promise(resolve=>setTimeout(resolve,70));
  const externalStartedAt=Date.now();
  externalGapManager.noteExternalConnectionStart(externalStartedAt);
  assert.ok(await slotStartedAt-externalStartedAt>=75,'a queued slot keeps the full interval plus jitter after an external primary start');

  // A priority slot (the Pearl Loader) goes ahead of queued reconnects and
  // skips their jitter, but still keeps the interval after the last start.
  const priorityManager=new BotManager({registry,startDelayMs:40,startJitterMs:200,random:()=>1,runtimeFactory:()=>null});
  const priorityOrder=[];
  const firstSlot=priorityManager.withConnectionSlot(async()=>priorityOrder.push('first'));
  const ordinarySlot=priorityManager.withConnectionSlot(async()=>priorityOrder.push('ordinary'));
  await new Promise(resolve=>setTimeout(resolve,10));
  let priorityWaitedMs=null;
  const priorityQueuedAt=Date.now();
  const prioritySlot=priorityManager.withConnectionSlot(async()=>{priorityOrder.push('priority');return Date.now();},{priority:true,onGranted:waitedMs=>{priorityWaitedMs=waitedMs;}});
  await firstSlot;
  const priorityStartedAt=await prioritySlot;
  await ordinarySlot;
  assert.deepEqual(priorityOrder,['priority','first','ordinary'],'the Pearl Loader is not left behind queued reconnects');
  assert.ok(priorityStartedAt-priorityQueuedAt<150,'the priority slot skips the start jitter');
  // Once something has started, the priority slot still keeps the interval
  const gapManager=new BotManager({registry,startDelayMs:60,startJitterMs:200,random:()=>1,runtimeFactory:()=>null});
  const gapStartedAt=Date.now();
  gapManager.noteExternalConnectionStart(gapStartedAt);
  const gapSlotAt=await gapManager.withConnectionSlot(async()=>Date.now(),{priority:true});
  assert.ok(gapSlotAt-gapStartedAt>=55&&gapSlotAt-gapStartedAt<200,'the priority slot keeps the interval but not the jitter');
  assert.ok(Number.isFinite(priorityWaitedMs)&&priorityWaitedMs>=0,'the granted slot reports how long it waited');

  // The primary account queues through the same slot once the manager exists.
  const primarySource=fs.readFileSync(path.join(__dirname,'..','bot.js'),'utf8');
  assert.match(primarySource,/function createBot\(\) \{[\s\S]*?if \(multiBotManager && !primaryConnectionSlotGranted\) \{[\s\S]*?multiBotManager\.withConnectionSlot\(/,'primary reconnects wait for the shared connection slot');

  const shutdownOrder=[];
  const shutdownManager=new BotManager({
    registry,
    startDelayMs:0,
    startJitterMs:0,
    runtimeFactory:account=>({
      accountId:account.id,isPrimary:Boolean(account.isDefault),bot:null,status:'stopped',
      async start(){this.status='connected';return this.getStatus();},
      async prepareForShutdown(){shutdownOrder.push(`prepare:${this.accountId}`);},
      async destroy(){shutdownOrder.push(`destroy:${this.accountId}`);this.status='stopped';},
      getStatus(){return {accountId:this.accountId,status:this.status};}
    })
  });
  await Promise.all([shutdownManager.start(first.id),shutdownManager.start(second.id)]);
  await shutdownManager.shutdown();
  const firstDestroy=shutdownOrder.findIndex(entry=>entry.startsWith('destroy:'));
  assert.equal(shutdownOrder.slice(0,firstDestroy).filter(entry=>entry.startsWith('prepare:')).length,2,
    'every managed farm is prepared before any managed bot is disconnected');

  const farmShutdownCalls=[];
  let shutdownFarmDesired=true;
  const shutdownBot=new EventEmitter();
  shutdownBot.username='ShutdownBot';shutdownBot.entity={};shutdownBot.quit=()=>{};
  const farmShutdownRuntime=new MinecraftBotRuntime({
    account:second,
    botFactory:()=>shutdownBot,
    moduleFactory:()=>({
      obsidianFarm:{
        attachBot(){},detachBot(){},dispose(){},
        getStatus:()=>({enabled:true,desiredEnabled:shutdownFarmDesired}),
        pauseForServerRestart(){farmShutdownCalls.push('farm-paused');},
        async setProtectionLeverState(powered,targetBot){farmShutdownCalls.push(`lever:${powered}`);assert.equal(targetBot,shutdownBot);return true;}
      },
      killAura:{attachBot(){},detachBot(){},dispose(){},setEnabled(){farmShutdownCalls.push('kill-aura-stopped');},getStatus:()=>({enabled:false})},
      follow:{attachBot(){},detachBot(){},dispose(){},stop(){farmShutdownCalls.push('follow-stopped');},getStatus:()=>({enabled:false})}
    })
  });
  await farmShutdownRuntime.start();
  const farmShutdownResult=await farmShutdownRuntime.prepareForShutdown();
  assert.deepEqual(farmShutdownResult,{accountId:second.id,farmStopped:true,leverProtected:true});
  assert.equal(shutdownFarmDesired,true,'a deploy preserves the managed farm resume intent');
  assert.ok(farmShutdownCalls.indexOf('farm-paused')<farmShutdownCalls.indexOf('lever:true'),
    'a managed Obsidian loop pauses before the protection lever is switched on');
  await farmShutdownRuntime.destroy();

  // Account creation and sequential starts must both work past the old caps,
  // including installations which still have the old environment settings.
  const manyAccounts=Array.from({length:9},(_,index)=>({
    ...second,id:`00000000-0000-4000-8000-${String(index+1).padStart(12,'0')}`,
    username:`Bot${index+1}`,displayName:`Bot ${index+1}`,sortOrder:index,isDefault:index===0
  }));
  const unlimitedRegistry=new AccountRegistry(new MemoryRepository(manyAccounts));
  await unlimitedRegistry.load();
  const serverSource=fs.readFileSync(path.join(__dirname,'..','site','server.js'),'utf8');
  const accountsHandlerSource=serverSource.slice(serverSource.indexOf('async function handleAccountsApi('),
    serverSource.indexOf('\nasync function loadLiveDashboardStats('));
  const newAccount={...second,id:'00000000-0000-4000-8000-000000000010',username:'Bot10',displayName:'Bot 10',enabled:false};
  const handleAccounts=vm.runInNewContext(`(${accountsHandlerSource})`,{
    process:{env:{MAX_BOT_ACCOUNTS:'1',MAX_CONCURRENT_BOTS:'1'}},
    getAccountRegistry:async()=>unlimitedRegistry,
    assertAdminUser:user=>assert.equal(user.role,'admin'),
    cleanAccountInput:input=>input,
    readJsonBody:async()=>newAccount,
    pickUniqueAccountColor:()=> '#abcdef',
    settlePearlKeyword:()=>{},
    recordSystemLog:async()=>{}
  });
  const created=await handleAccounts({method:'POST'},{role:'admin',username:'Admin'},new URL('http://localhost/api/accounts'));
  assert.equal(created.statusCode,201,'a tenth Minecraft account can be added despite legacy cap settings');
  assert.equal(unlimitedRegistry.list().length,10);
  const unlimitedManager=new BotManager({
    registry:unlimitedRegistry,startDelayMs:0,startJitterMs:0,
    runtimeFactory:account=>({
      accountId:account.id,isPrimary:Boolean(account.isDefault),status:'stopped',
      async start(){this.status='connected';return this.getStatus();},
      async destroy(){this.status='stopped';},
      getStatus(){return {accountId:this.accountId,status:this.status};}
    })
  });
  try {
    // Sequential starts catch the old cap; parallel starts could race past it.
    for (const account of unlimitedRegistry.list()) await unlimitedManager.start(account.id);
    assert.equal(unlimitedManager.runtimes.size,10,'every account can run simultaneously');
    assert.ok(unlimitedManager.statuses().every(status=>status.status==='connected'));
    await unlimitedManager.start(newAccount.id);
    assert.equal(unlimitedManager.runtimes.size,10,'repeated starts still reuse the existing runtime');
  } finally {
    await unlimitedManager.shutdown();
  }
  console.log('Multi-account tests passed.');
}

main().catch(error=>{console.error(error);process.exitCode=1;});
