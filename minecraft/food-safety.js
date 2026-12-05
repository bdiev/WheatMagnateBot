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

function foodDisconnectReason(bot) {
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

module.exports = { findSafeFood, foodDisconnectReason, watchFoodDepletion };
