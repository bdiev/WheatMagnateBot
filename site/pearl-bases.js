'use strict';

// Several Pearl Loaders, one per base. Shared by the site and the bot.

// The word a player whispers to call one base's Pearl Loader: one word of
// letters, digits, "_" or "-", compared without case. The command words
// themselves cannot be a base word.
const PEARL_KEYWORD_PATTERN = /^[\p{L}\p{N}_-]{1,32}$/u;
const PEARL_COMMAND_WORDS = Object.freeze(['load', 'check', 'pearl', 'cancel']);

function normalizePearlKeyword(value) {
  const keyword = String(value ?? '').trim().toLowerCase();
  return keyword || null;
}

// An error message, or null when the word can be a base word (or is empty)
function pearlKeywordProblem(value) {
  const keyword = normalizePearlKeyword(value);
  if (!keyword) return null;
  if (!PEARL_KEYWORD_PATTERN.test(keyword)) return 'The Pearl Loader word must be one word of up to 32 letters, digits, "_" or "-".';
  if (PEARL_COMMAND_WORDS.includes(keyword)) return `"${keyword}" is a Pearl Loader command and cannot be a base word.`;
  return null;
}

function readPearlHatch(value) {
  if (!value || typeof value !== 'object') return null;
  const axes = ['x', 'y', 'z'].map(axis => value[axis]);
  if (axes.some(axis => axis == null || axis === '')) return null;
  const [x, y, z] = axes.map(Number);
  return [x, y, z].every(Number.isSafeInteger) ? { x, y, z } : null;
}

function savedPearlHatchObject(row) {
  const saved = row?.pearl_hatches;
  return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
}

// A player's chamber at each base, by loader account id. player_activity
// keeps them in pearl_hatches as { accountId: {x,y,z} }; coordinates saved
// before there were several loaders (pearl_hatch_x/y/z) belong to the loader
// while it is the only one.
function playerPearlHatches(row, loaderIds) {
  const saved = savedPearlHatchObject(row);
  const hatches = new Map();
  for (const id of loaderIds) {
    const hatch = readPearlHatch(saved[id]);
    if (hatch) hatches.set(id, hatch);
  }
  const legacy = readPearlHatch({ x:row?.pearl_hatch_x, y:row?.pearl_hatch_y, z:row?.pearl_hatch_z });
  if (legacy && !Object.keys(saved).length && loaderIds.length === 1) hatches.set(loaderIds[0], legacy);
  return hatches;
}

module.exports = {
  PEARL_COMMAND_WORDS,
  PEARL_KEYWORD_PATTERN,
  normalizePearlKeyword,
  pearlKeywordProblem,
  playerPearlHatches,
  readPearlHatch,
  savedPearlHatchObject
};
