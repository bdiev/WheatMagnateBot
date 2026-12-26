'use strict';

// Custom Discord emojis the bot writes into its messages and buttons.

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
// Icons of the sections and buttons on the cards
const CARD_EMOJIS = {
  names: '<:Book_Yellow:1519760007107969114>',
  messages: '<:Book_Orange:1519760006029902044>',
  capes: '<:Elytra:1519963167302746162>',
  ignored: '<:Blindness:1519569073862738000>',
  refresh: '<:Slow_Falling:1519760003316060160>',
  child: '<:Nether_Star:1519569072809836584>'
};
const NETHER_STAR_EMOJI = '<:Nether_Star:1519569072809836584>';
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

module.exports = {
  STATUS_EMOJIS,
  STATUS_BUTTON_EMOJIS,
  UI_BUTTON_EMOJIS,
  CARD_EMOJIS,
  NETHER_STAR_EMOJI,
  BOT_CHAT_STATUS_EMOJI_FALLBACK,
  FARM_EMOJIS,
  FOOD_EMOJIS,
  ITEM_EMOJIS
};
