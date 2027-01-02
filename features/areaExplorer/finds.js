'use strict';

/**
 * What the explorer finds on its way, as the OnFocus mod has it: signs, items
 * on the ground, bases, markers (End Portals, Shulker Boxes, banners...), named
 * pets and resting pearls. Ported from OnFocus' ExplorerFinds, ExplorerMarkers,
 * BaseClues, Banners and ItemDetails: keep the numbers the same.
 */

const BASE_SCORE = 10;
const BASE_RADIUS = 32;
const BASE_CONFIRM_MS = 10_000;
const STRUCTURE_REACH = 96;
const TRIAL_CHAMBER_REACH = 160;
const MARKER_SPACING = 122;
const PET_SPACING = 48;
const PEARL_BUNCH_RADIUS = 16;
const VILLAGE_PATHS = 24;
const VILLAGE_VILLAGERS = 3;
const TRIAL_CHAMBER_COPPER = 32;
const NAMED_CONTENTS = 12;
// Clues further from the bot than this many chunks are forgotten
const KEEP_CHUNKS = 48;

// label, points each, points at most, whether generated structures have them too
const CLUES = {
  ENDER_CHEST: ['ender chest', 10, 30], BEACON: ['beacon', 15, 30], ENCHANTING_TABLE: ['enchanting table', 6, 12],
  SHULKER_BOX: ['shulker box', 8, 40], VALUABLE_BLOCK: ['diamond/emerald/netherite block', 5, 20], CONCRETE: ['concrete', 0.5, 15],
  BED_AWAY: ['bed', 4, 16], OVERWORLD_BLOCK: ['overworld block', 0.2, 15], MAP_ART: ['map art', 4, 40],
  ARMOR_STAND: ['armor stand', 3, 15], END_CRYSTAL: ['end crystal', 5, 15], TAMED: ['tamed animal', 3, 15],
  NAMED_MOB: ['named mob', 3, 15], VILLAGER_AWAY: ['villager', 5, 20], STASIS_PEARL: ['stasis pearl', 8, 16],
  BANNER: ['player banner', 3, 12],
  DOUBLE_CHEST: ['double chest', 3, 30, true], BARREL: ['barrel', 1, 15, true], HOPPER: ['hopper', 1, 15, true],
  FURNACE: ['furnace', 1, 10, true], BREWING_STAND: ['brewing stand', 3, 9, true], ANVIL: ['anvil', 3, 9, true],
  BED: ['bed', 1, 4, true], REDSTONE: ['redstone part', 1, 15, true], LIGHT: ['glowstone/sea lantern', 0.5, 10, true],
  OBSIDIAN: ['obsidian', 0.1, 4, true], CRAFTING_TABLE: ['crafting table', 0.5, 3, true], FARMLAND: ['farmland', 0.05, 5, true],
  GLASS_PANE: ['glass pane', 0.2, 3, true], ITEM_FRAME: ['item frame', 2, 20, true], VILLAGER: ['villager', 0.25, 5, true]
};
const STRUCTURE_SIGNS = new Set(('bell spawner cobweb mossy_cobblestone purpur_block purpur_pillar reinforced_deepslate sculk_shrieker ' +
  'trial_spawner vault gilded_blackstone end_portal_frame prismarine_bricks dark_prismarine suspicious_sand suspicious_gravel ' +
  'crying_obsidian nether_brick_fence infested_stone_bricks').split(' '));
const TRIAL_SIGNS = new Set(['trial_spawner', 'vault']);
const NOT_CHAMBER_COPPER = /ore|raw_|torch|lantern|chest|statue|chain|bars|golem/;
const REDSTONE = new Set('repeater comparator piston sticky_piston observer dispenser dropper daylight_detector crafter'.split(' '));

const ITEMS = new RegExp('^(' + [
  'elytra', '(.+_)?shulker_box', 'shulker_shell', 'ender_chest', '(.+_)?bundle',
  'netherite_.+', 'diamond_(sword|pickaxe|axe|shovel|hoe|helmet|chestplate|leggings|boots|block)', 'ancient_debris',
  '(enchanted_)?golden_apple', 'totem_of_undying', 'nether_star', 'beacon', 'dragon_egg', 'dragon_head', 'trident', 'mace', 'heavy_core'
].join('|') + ')$');

const GENERATED_BANNERS = new Set([
  'magenta|triangle_top:black,triangle_bottom:black', 'gray|', 'black|', 'light_gray|flower:white', 'brown|',
  'white|rhombus:cyan,stripe_bottom:light_gray,stripe_center:gray,border:light_gray,stripe_middle:black,half_horizontal:light_gray,circle:light_gray,border:black'
]);

function blockClue(name, dimension) {
  const nether = dimension === 'the_nether';
  const overworld = !nether && dimension !== 'the_end';
  if (name === 'ender_chest') return 'ENDER_CHEST';
  if (name === 'beacon') return 'BEACON';
  if (name === 'enchanting_table') return 'ENCHANTING_TABLE';
  if (/^(diamond|emerald|netherite)_block$/.test(name)) return 'VALUABLE_BLOCK';
  if (name === 'barrel') return 'BARREL';
  if (name === 'hopper') return 'HOPPER';
  if (/^(furnace|blast_furnace|smoker)$/.test(name)) return 'FURNACE';
  if (name === 'brewing_stand') return 'BREWING_STAND';
  if (REDSTONE.has(name)) return 'REDSTONE';
  if (name === 'crafting_table') return 'CRAFTING_TABLE';
  if (name === 'farmland') return 'FARMLAND';
  if (name.endsWith('shulker_box')) return 'SHULKER_BOX';
  if (/^(chipped_|damaged_)?anvil$/.test(name)) return 'ANVIL';
  if (name.endsWith('_bed')) return overworld ? 'BED' : 'BED_AWAY';
  if (name.endsWith('_concrete')) return 'CONCRETE';
  if (overworld && /^(glowstone|sea_lantern|shroomlight)$/.test(name)) return 'LIGHT';
  if (overworld && name === 'obsidian') return 'OBSIDIAN';
  if (nether && /^(glass|cobblestone|stone|dirt|grass_block)$|glass$|glass_pane$|_planks$|_wool$/.test(name)) return 'OVERWORLD_BLOCK';
  if (name.endsWith('glass_pane')) return 'GLASS_PANE';
  return null;
}

function blockMarker(name, dimension) {
  if (name === 'end_portal_frame' || (name === 'end_portal' && dimension !== 'the_end')) return 'End Portal';
  if (name === 'end_gateway') return 'End Gateway';
  if (name.endsWith('shulker_box')) return 'Placed Shulker Box';
  return null;
}

const cleanName = text => String(text ?? '').replace(/§.?/g, '').replace(/\p{Co}/gu, '').replace(/\(\s*\)|\[\s*\]/g, '').replace(/\s+/g, ' ').trim();
const words = id => String(id).replace(/^minecraft:/, '').replace(/_/g, ' ');
const titled = text => text.replace(/(^| )[a-z]/g, letter => letter.toUpperCase());

/** NBT as plain values, with or without its types. */
function plain(tag) {
  if (Array.isArray(tag)) return tag.map(plain);
  if (!tag || typeof tag !== 'object') return tag;
  if (typeof tag.type === 'string' && 'value' in tag) {
    if (tag.type === 'list') return plain(tag.value?.value ?? []);
    return plain(tag.value);
  }
  return Object.fromEntries(Object.entries(tag).map(([key, value]) => [key, plain(value)]));
}

/** The text of a chat component: a string, JSON in a string, NBT or an object. */
function textOf(component) {
  let value = plain(component);
  if (typeof value === 'string' && /^\s*["{[]/.test(value)) { try { value = JSON.parse(value); } catch {} }
  const read = part => {
    if (part === null || part === undefined) return '';
    if (Array.isArray(part)) return part.map(read).join('');
    if (typeof part !== 'object') return String(part);
    return read(part.text ?? part[''] ?? part.translate ?? '') + read(part.extra ?? '');
  };
  return read(value).replace(/§.?/g, '');
}

function signSide(side) {
  const messages = plain(side)?.messages;
  return (Array.isArray(messages) ? messages : []).map(line => textOf(line).trim()).filter(Boolean).join('\n');
}

const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];

/** What is on an item or in it: "Sharpness V, Unbreaking III, 87%" or "Diamond ×12, Elytra ×1". */
function itemDetails(registry, item) {
  const component = name => (item.components || []).find(entry => entry.type === name)?.data;
  const on = [];
  for (const name of ['enchantments', 'stored_enchantments']) {
    for (const { id, level } of component(name)?.enchantments || []) {
      const enchantment = registry.enchantments?.[id];
      const title = titled(words(enchantment?.displayName || enchantment?.name || `enchantment ${id}`));
      on.push(enchantment?.maxLevel === 1 && level === 1 ? title : `${title} ${ROMAN[level] || level}`);
    }
  }
  const damage = Number(component('damage')) || 0;
  const max = registry.items[item.type]?.maxDurability;
  if (damage > 0 && max) on.push(`${Math.max(1, Math.round(100 * (max - damage) / max))}%`);

  const inside = new Map();
  for (const entry of [...(component('container')?.contents || []), ...(component('bundle_contents')?.contents || [])]) {
    const kind = registry.items[entry?.itemId];
    if (kind && entry.itemCount > 0) inside.set(kind.displayName, (inside.get(kind.displayName) || 0) + entry.itemCount);
  }
  const named = [...inside].slice(0, NAMED_CONTENTS).map(([name, count]) => `${name} ×${count}`);
  if (inside.size > NAMED_CONTENTS) named.push(`+${inside.size - NAMED_CONTENTS}`);
  if (!inside.size && item.name.endsWith('shulker_box')) named.push('empty');
  const contents = [...(component('container')?.contents || []), ...(component('bundle_contents')?.contents || [])]
    .map(entry => registry.items[entry?.itemId]?.name).filter(Boolean);
  return { text: [...on, ...named].join(', '), contents };
}

function bannerDesign(name, entity) {
  const base = name.replace(/_(wall_)?banner$/, '');
  const layers = (plain(entity)?.patterns || [])
    .map(layer => `${String(layer.pattern ?? 'pattern').replace(/^minecraft:/, '')}:${layer.color}`);
  if (GENERATED_BANNERS.has(`${base}|${layers.join(',')}`)) return null;
  const parts = layers.map(layer => layer.split(':').reverse().map(words).join(' '));
  return `${titled(words(base))} Banner: ${parts.join(', ') || 'plain'}`;
}

/**
 * emit(find) takes each find; baseInfo(x, z, spacing) resolves to { highest, near }:
 * the highest base number on the site and whether a base is that near already.
 */
function createFinds({ bot, dimension, emit, report = () => {}, baseInfo = async () => ({ highest: 0, near: false }), now = Date.now, seen = {} }) {
  const { registry } = bot;
  const wanted = new Map();
  const chunks = new Map();
  const candidates = new Map();
  const signs = new Set(seen.signs || []);
  const markers = seen.markers || [];
  const scoredEntities = new Set();
  const foundItems = new Set();
  const markedPets = new Set();
  const pearls = new Map();
  let numbering = false;
  const counts = { bases: 0, signs: 0, items: 0, ...(seen.counts || {}) };

  /** What a block state is to the explorer: null for nearly all of them. */
  function interest(state) {
    let kind = wanted.get(state);
    if (kind !== undefined) return kind;
    const block = registry.blocksByStateId[state];
    const name = block?.name || 'air';
    kind = {
      name,
      clue: blockClue(name, dimension),
      marker: blockMarker(name, dimension),
      banner: name.endsWith('banner'),
      path: name === 'dirt_path',
      copper: name.includes('copper') && !NOT_CHAMBER_COPPER.test(name),
      structure: STRUCTURE_SIGNS.has(name),
      trial: TRIAL_SIGNS.has(name)
    };
    if (name === 'chest' || name === 'trapped_chest') {
      const Block = require('prismarine-block')(registry);
      if (Block.fromStateId(state, 0).getProperties().type === 'left') kind.clue = 'DOUBLE_CHEST';
    }
    if (!Object.entries(kind).some(([key, value]) => key !== 'name' && value)) kind = null;
    wanted.set(state, kind);
    return kind;
  }

  function send(find) {
    emit({ count: 0, label: '', details: '', foundAt: now(), ...find, x: Math.floor(find.x), y: Math.floor(find.y), z: Math.floor(find.z) });
  }

  const within = (a, x, z, distance) => (a.x - x) ** 2 + (a.z - z) ** 2 <= distance * distance;

  function placeMarker(name, at, details = '', { spacing = MARKER_SPACING, label = '' } = {}) {
    if (markers.some(marker => marker.name === name && marker.label === label && within(marker, at.x, at.z, spacing))) return;
    markers.push({ name, label, x: at.x, z: at.z });
    if (markers.length > 2000) markers.splice(0, 500);
    send({ kind: 'MARKER', name, label, details, ...at });
  }

  function emptyChunk(cx, cz) {
    return { cx, cz, blocks: new Map(), entities: new Map(), structure: false, trial: false, paths: 0, copper: 0, at: [0, 0, 0, 0], entityAt: [0, 0, 0, 0] };
  }
  function addClue(chunk, into, sums, clue, x, y, z) {
    into.set(clue, (into.get(clue) || 0) + 1);
    const points = CLUES[clue][1];
    sums[0] += x * points; sums[1] += y * points; sums[2] += z * points; sums[3] += points;
  }

  function scanChunk(cx, cz, column) {
    scanSigns(cx, cz, column);
    const chunk = emptyChunk(cx, cz);
    const found = new Map();
    const sections = column.sections || [];
    for (let s = 0; s < sections.length; s += 1) {
      const data = sections[s]?.data;
      if (!data || sections[s].solidBlockCount === 0) continue;
      // The palette tells cheaply whether the section has any of it
      const palette = data.palette || (data.value !== undefined ? [data.value] : null);
      if (palette && !palette.some(interest)) continue;
      const baseY = (column.minY || 0) + s * 16;
      const kinds = palette?.map(interest);
      const bits = data.palette ? data.data : null;
      for (let i = 0; i < 4096; i += 1) {
        const kind = bits ? kinds[bits.get(i)] : interest(data.get(i));
        if (!kind) continue;
        const x = cx * 16 + (i & 15);
        const y = baseY + (i >> 8);
        const z = cz * 16 + ((i >> 4) & 15);
        if (kind.trial) chunk.structure = chunk.trial = true;
        else if (kind.structure) chunk.structure = true;
        if (kind.marker && !found.has(kind.marker)) found.set(kind.marker, { x, y, z });
        if (kind.banner) {
          const design = bannerDesign(kind.name, column.blockEntities?.[`${i & 15},${y},${(i >> 4) & 15}`]);
          if (!design) continue;
          if (!design.endsWith(': plain') && !found.has('Banner')) found.set('Banner', { x, y, z, design });
          addClue(chunk, chunk.blocks, chunk.at, 'BANNER', x, y, z);
        } else if (kind.clue) addClue(chunk, chunk.blocks, chunk.at, kind.clue, x, y, z);
        else if (kind.path) chunk.paths += 1;
        else if (kind.copper) chunk.copper += 1;
      }
    }
    for (const [name, { design = '', ...at }] of found) placeMarker(name, at, design);

    const key = `${cx},${cz}`;
    const old = chunks.get(key);
    if (old) { chunk.entities = old.entities; chunk.entityAt = old.entityAt; }
    if (chunk.blocks.size || chunk.entities.size || chunk.structure || chunk.paths || chunk.copper) {
      chunks.set(key, chunk);
      checkBase(cx, cz);
    } else chunks.delete(key);
  }

  function scanSigns(cx, cz, column) {
    for (const [key, entity] of Object.entries(column.blockEntities || {})) {
      if (!entity) continue;
      const tag = plain(entity);
      if (!tag?.front_text && !tag?.back_text && !tag?.Text1) continue;
      const [x, y, z] = key.split(',').map(Number);
      const at = { x: cx * 16 + x, y, z: cz * 16 + z };
      const id = `${at.x},${at.y},${at.z}`;
      if (signs.has(id)) continue;
      const front = tag.front_text ? signSide(tag.front_text) : [1, 2, 3, 4].map(n => textOf(tag[`Text${n}`]).trim()).filter(Boolean).join('\n');
      const back = signSide(tag.back_text);
      if (!front && !back) continue;
      // The world wrote it, in an igloo's basement
      if ([front, back].filter(Boolean).join('|') === '<----\n---->') continue;
      signs.add(id);
      counts.signs += 1;
      const block = registry.blocksByStateId[column.getBlockStateId({ x, y, z })];
      send({ kind: 'SIGN', name: block?.displayName || 'Sign', label: back, details: front, ...at });
    }
  }

  // ---------- Bases

  function around(cx, cz, blocks) {
    const r = (blocks + 15) >> 4;
    const reach2 = (blocks + 11) ** 2;
    const list = [];
    for (let x = cx - r; x <= cx + r; x += 1) {
      for (let z = cz - r; z <= cz + r; z += 1) {
        if (((x - cx) * 16) ** 2 + ((z - cz) * 16) ** 2 > reach2) continue;
        const chunk = chunks.get(`${x},${z}`);
        if (chunk) list.push(chunk);
      }
    }
    return list;
  }

  function nearby(cx, cz) {
    if (around(cx, cz, BASE_RADIUS + TRIAL_CHAMBER_REACH).some(chunk => chunk.trial)) return [0, ' (Trial Chamber nearby)'];
    let paths = 0;
    let villagers = 0;
    for (const chunk of around(cx, cz, BASE_RADIUS + STRUCTURE_REACH)) {
      if (chunk.structure) return [0.25, ' (village or structure nearby)'];
      paths += chunk.paths;
      villagers += chunk.entities.get('VILLAGER') || 0;
    }
    return paths >= VILLAGE_PATHS || villagers >= VILLAGE_VILLAGERS ? [0.25, ' (village or structure nearby)'] : [1, ''];
  }

  function score(cx, cz) {
    const all = new Map();
    const sums = [0, 0, 0, 0];
    let copper = 0;
    for (const chunk of around(cx, cz, BASE_RADIUS)) {
      copper += chunk.copper;
      for (const from of [chunk.blocks, chunk.entities]) for (const [clue, n] of from) all.set(clue, (all.get(clue) || 0) + n);
      for (let i = 0; i < 4; i += 1) sums[i] += chunk.at[i] + chunk.entityAt[i];
    }
    if (!sums[3] || copper >= TRIAL_CHAMBER_COPPER) return { total: 0 };
    const [factor, note] = nearby(cx, cz);
    let total = 0;
    const parts = [];
    for (const [clue, n] of all) {
      const [label, points, cap, structuresToo] = CLUES[clue];
      const value = Math.min(cap, points * n) * (structuresToo ? factor : 1);
      total += value;
      parts.push({ value, text: n > 1 ? `${label} ×${n}` : label });
    }
    parts.sort((a, b) => b.value - a.value);
    return {
      total, summary: parts.map(part => part.text).join(', ') + note,
      x: Math.floor(sums[0] / sums[3]), y: Math.floor(sums[1] / sums[3]), z: Math.floor(sums[2] / sums[3])
    };
  }

  function checkBase(cx, cz) {
    const key = `${cx},${cz}`;
    if (!candidates.has(key) && score(cx, cz).total >= BASE_SCORE) candidates.set(key, now());
  }

  /** A place has to keep scoring for a while, as the chunks around it come in, before it is a base. */
  async function confirmBases() {
    if (numbering) return;
    numbering = true;
    try {
      for (const [key, since] of [...candidates]) {
        if (now() - since < BASE_CONFIRM_MS) continue;
        const [cx, cz] = key.split(',').map(Number);
        const base = score(cx, cz);
        if (base.total >= BASE_SCORE && !markers.some(marker => marker.name === 'Base' && within(marker, base.x, base.z, MARKER_SPACING))) {
          // Not told (the database is away): looked at again later
          const { highest, near } = await baseInfo(base.x, base.z, MARKER_SPACING);
          markers.push({ name: 'Base', label: '', x: base.x, z: base.z });
          if (!near) {
            counts.bases += 1;
            const points = Math.round(base.total);
            const name = `Base #${highest + 1}`;
            send({ kind: 'BASE', name, details: `score ${points}: ${base.summary}`, x: base.x, y: base.y, z: base.z });
            report(`${name} at ${base.x} ${base.y} ${base.z}, score ${points}: ${base.summary}.`, base);
            // The number counts once it is on the site
            candidates.delete(key);
            break;
          }
        }
        candidates.delete(key);
      }
    } finally { numbering = false; }
  }

  // ---------- Entities

  function meta(entity, name) {
    const index = registry.entitiesByName[entity.name]?.metadataKeys?.indexOf(name) ?? -1;
    return index < 0 ? undefined : entity.metadata?.[index];
  }

  function entityClue(entity) {
    const overworld = dimension !== 'the_nether' && dimension !== 'the_end';
    const flags = Number(meta(entity, 'flags')) || 0;
    switch (entity.name) {
      case 'item_frame': case 'glow_item_frame':
        return registry.items[meta(entity, 'item')?.itemId]?.name === 'filled_map' ? 'MAP_ART' : 'ITEM_FRAME';
      case 'armor_stand': return 'ARMOR_STAND';
      case 'end_crystal': return dimension === 'the_end' ? null : 'END_CRYSTAL';
      case 'wolf': case 'cat': case 'parrot': if (flags & 4) return 'TAMED'; break;
      case 'horse': case 'donkey': case 'mule': case 'llama': if (flags & 2) return 'TAMED'; break;
      case 'villager': return overworld ? 'VILLAGER' : 'VILLAGER_AWAY';
      case 'ender_pearl': return inWater(entity) ? 'STASIS_PEARL' : null;
      case 'wither': case 'player': return null;
    }
    return registry.entitiesByName[entity.name]?.metadataKeys?.includes('mob_flags') && meta(entity, 'custom_name') ? 'NAMED_MOB' : null;
  }

  function inWater(entity) {
    try { return /water|bubble_column/.test(bot.blockAt(entity.position, false)?.name || ''); } catch { return false; }
  }

  /** Once a second: entities come in after their chunk. */
  function scanEntities() {
    const still = [];
    const restless = new Map();
    const changed = new Map();
    for (const entity of Object.values(bot.entities || {})) {
      if (!entity?.position || entity === bot.entity || !entity.name) continue;
      const id = entity.uuid || String(entity.id);
      const at = entity.position.floored();
      if (entity.name === 'item') { scanItem(entity, id, at); continue; }
      if (entity.name === 'cat' || entity.name === 'wolf') scanPet(entity, id, at);
      if (entity.name === 'ender_pearl' && !markedPets.has(id)) {
        const before = pearls.get(id);
        if (before && before.distanceTo(entity.position) <= 1) { markedPets.add(id); still.push({ at, water: inWater(entity) }); } else restless.set(id, entity.position.clone());
      }
      const clue = scoredEntities.has(id) ? null : entityClue(entity);
      if (!clue) continue;
      scoredEntities.add(id);
      const cx = at.x >> 4;
      const cz = at.z >> 4;
      const key = `${cx},${cz}`;
      if (!chunks.has(key)) chunks.set(key, emptyChunk(cx, cz));
      addClue(chunks.get(key), chunks.get(key).entities, chunks.get(key).entityAt, clue, at.x, at.y, at.z);
      changed.set(key, [cx, cz]);
    }
    pearls.clear();
    for (const [id, at] of restless) pearls.set(id, at);
    for (const [cx, cz] of changed.values()) checkBase(cx, cz);

    const bunches = [];
    for (const pearl of still) {
      const bunch = bunches.find(items => items[0].at.distanceTo(pearl.at) <= PEARL_BUNCH_RADIUS);
      if (bunch) bunch.push(pearl); else bunches.push([pearl]);
    }
    for (const bunch of bunches) {
      const { x, y, z } = bunch[0].at;
      placeMarker('Thrown Pearl', { x, y, z }, (bunch.length === 1 ? '1 pearl' : `${bunch.length} pearls`)
        + (bunch.some(pearl => pearl.water) ? ', in water - a stasis chamber' : '') + ', thrower unknown', { spacing: 2 * PEARL_BUNCH_RADIUS });
    }
  }

  function scanItem(entity, id, at) {
    if (foundItems.has(id)) return;
    let item = null;
    try { item = entity.getDroppedItem(); } catch {}
    if (!item) return; // its data is still on its way
    const { text, contents } = itemDetails(registry, item);
    foundItems.add(id);
    if (!ITEMS.test(item.name) && !contents.some(name => ITEMS.test(name))) return;
    counts.items += 1;
    const custom = (item.components || []).find(entry => entry.type === 'custom_name')?.data;
    send({ kind: 'ITEM', name: cleanName(item.displayName), count: item.count, label: custom ? cleanName(textOf(custom)) : '', details: text, x: at.x, y: at.y, z: at.z });
  }

  function scanPet(entity, id, at) {
    const custom = meta(entity, 'custom_name');
    if (!custom || markedPets.has(id)) return;
    markedPets.add(id);
    const name = cleanName(textOf(custom));
    if (!name) return;
    const flags = Number(meta(entity, 'flags')) || 0;
    const ownerId = meta(entity, 'owneruuid');
    const owner = Object.values(bot.players || {}).find(player => player.uuid && player.uuid === ownerId)?.username;
    const details = !(flags & 4) ? 'not tamed' : (owner ? `tamed by ${owner}` : 'tamed, owner unknown') + (flags & 1 ? ', sitting' : '');
    placeMarker(entity.name === 'cat' ? 'Named Cat' : 'Named Dog', { x: at.x, y: at.y, z: at.z }, details, { spacing: PET_SPACING, label: name });
  }

  /** Forgets what is far behind, so days of flying do not fill the memory. */
  function forget(cx, cz) {
    for (const [key, chunk] of chunks) if (Math.max(Math.abs(chunk.cx - cx), Math.abs(chunk.cz - cz)) > KEEP_CHUNKS && !candidates.size) chunks.delete(key);
    for (const set of [scoredEntities, foundItems, markedPets, signs]) if (set.size > 50_000) set.clear();
  }

  return {
    scanChunk, scanEntities, confirmBases, forget, counts,
    pendingBases: () => candidates.size,
    /** What a run carried on later must not find again. */
    memory: () => ({ counts, markers: markers.slice(-500) })
  };
}

module.exports = { createFinds, textOf, bannerDesign, itemDetails, ITEMS };
