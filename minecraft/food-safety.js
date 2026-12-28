'use strict';

const LOW_FOOD = 12;
const SAFE_FOOD_PRIORITY = [
  'golden_carrot', 'cooked_beef', 'cooked_porkchop', 'cooked_mutton', 'cooked_chicken',
  'cooked_rabbit', 'bread', 'baked_potato', 'pumpkin_pie', 'rabbit_stew', 'mushroom_stew',
  'apple', 'carrot', 'melon_slice', 'cookie', 'dried_kelp'
];

function findSafeFood(bot) {
  const items = bot.inventory?.items?.() || [];
  for (const name of SAFE_FOOD_PRIORITY) {
    const item = items.find(item => item?.name === name);
    if (item) return item;
  }
  return null;
}

/** How many pieces of safe food the bot carries. */
function countSafeFood(bot) {
  return (bot.inventory?.items?.() || []).reduce((sum, item) => sum + (SAFE_FOOD_PRIORITY.includes(item?.name) ? item.count || 0 : 0), 0);
}

function hasRegeneration(bot) {
  const effects = bot.entity?.effects;
  if (!effects) return false;
  const id = bot.registry?.effectsByName?.Regeneration?.id;
  if (Number.isInteger(id)) return Boolean(effects[id]);
  return Object.values(effects).some(effect => /regeneration/i.test(String(effect?.name || '')));
}

function foodDisconnectReason(bot) {
  // Regeneration keeps the bot alive without food; the periodic food monitors
  // re-check once the effect ends.
  if (hasRegeneration(bot)) return null;
  if (bot.entity && Number.isFinite(bot.food) && bot.food <= LOW_FOOD && !findSafeFood(bot)) {
    return `Emergency exit: food level ${bot.food}/20 and no safe food in inventory.`;
  }
  return null;
}

function watchFoodDepletion(bot, check) {
  let previousFood = bot.food;
  bot.on?.('health', () => {
    const depleted = Number.isFinite(bot.food) && bot.food < previousFood;
    previousFood = bot.food;
    // The first health packet may precede the inventory contents.
    // Check an empty inventory on the monitor tick or once hunger falls.
    if (depleted) check(bot);
  });
}

module.exports = { countSafeFood, findSafeFood, hasRegeneration, foodDisconnectReason, watchFoodDepletion };
