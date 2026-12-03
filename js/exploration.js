// Exploration and food (prototype). Like the rest of the game logic it only READS the map;
// ownership and food live here, in the game, so the world is never touched. Food is the only
// currency: it is what tiles produce, what is stored, and what new tiles cost.
//
// Every civilization is in one of two modes, switched in fixed windows of 25 rounds:
//   exploit  tiles produce their full food; nothing is explored
//   explore  tiles produce only 20% of that (the homeland included), and food pays for new tiles
// Everyone starts in exploit mode with no food. The player's civilization changes mode through a
// decision at rounds 25, 50, 75 ...; the others alternate 25 rounds exploit, 25 rounds explore.
//
// Each round, in this order:
//   1. production    every civilization adds its food for the current mode
//   2. trimming      food above the storage capacity is wasted
//   3. buying        exploring civilizations buy tiles
// Storage capacity = 50,000 + 100,000 for each strategic resource kind the civilization has found
// that its era allows (era 1: flint, clay, limestone, granite). Nobody can leave era 1 yet.
// A tile that costs more than the capacity can never be bought; that is the wall a later tech tree breaks.
//
// Buying: the cheapest tile on the frontier (an unowned, explorable tile next to the territory),
// automatically, while the stored food can pay for it. Tiles are exclusive: the first civilization to
// buy a tile owns it. Exploring civilizations take turns buying ONE tile at a time, in an order
// shuffled every round, so a contested tile goes to a random one of them.
//
// Cost of a tile = (base cost of its terrain - 500 if it has a river + 500 if it is tropical rainforest)
//                  x 1.2 ^ (hex distance from that civilization's spawn tile), rounded to 3 decimals.
// Mountains and deep ocean cannot be explored yet. When two territories touch, an information
// event "have met" is reported (once per pair); everybody keeps expanding wherever frontier remains.

import { CROPS, LIVESTOCK, GEO_RESOURCES } from './map.js';
import { hexDistance } from './spawn.js';
import { hashSeed } from './random.js';
import { FoodModel } from './food.js';

export const EXPLORE_DEFAULTS = {
  baseCost: { 2: 1000, 3: 1500, 1: 2000, 5: 1500 },   // food, by terrain id: lowland, hills, shallow sea, lake
  riverDiscount: 500,
  rainforestSurcharge: 500,
  distanceFactor: 1.2,                         // +20% per tile of distance from the spawn tile
  homelandFood: 1000,                          // fixed food per round of the spawn tile
  exploreRate: 0.2,                            // share of food produced while exploring
  baseCapacity: 50000,                         // storage every civilization has
  capacityPerKind: 100000,                     // extra storage per strategic resource kind found (and allowed by era)
  windowRounds: 25,                            // modes can change every this many rounds
  era: 1,                                      // everybody stays in era 1 for now
};

// Which era each strategic resource belongs to (a civilization can use it once it reaches that era).
export const STRATEGIC_ERA = { Flint: 1, Clay: 1, Limestone: 1, Granite: 1,
                               Copper: 2, Iron: 2, Silver: 2, Gold: 2,
                               Niter: 3, Coal: 3, Oil: 3, Gas: 3 };
const RAINFOREST = 1;                          // biome id
const round3 = (x) => Math.round(x * 1000) / 1000;

export class Exploration {
  // spawns: the starting tile of each civilization. seed: any string, for this system's own random stream.
  constructor(map, spawns, seed = '', opts = {}) {
    this.map = map;
    this.o = { ...EXPLORE_DEFAULTS, ...opts, baseCost: { ...EXPLORE_DEFAULTS.baseCost, ...(opts.baseCost || {}) } };
    this.rngState = hashSeed(`${seed}:explore`);
    this.food = new FoodModel(map);
    this.owner = new Uint8Array(map.size);     // 0 = nobody, otherwise civilization number (1-based)
    this.version = 0;                          // goes up whenever ownership changes (the screen redraws on it)
    this.contacts = new Map();                 // "a-b" -> round when civilizations a and b first touched
    this.playerCiv = -1;                       // the civilization the player controls (-1: all follow the fixed pattern)
    this.reportStuck = false;                  // developer option: announce civilizations that can no longer afford any tile
    this.civs = spawns.map(spawn => ({
      spawn, mode: 'exploit', food: 0, era: this.o.era, stuck: false, frontier: new Map(), tiles: [],
      crops: new Set(), livestock: new Set(), strategic: new Set(),   // discovered resources, kept forever
      dirty: true, cache: null,                // food breakdown, recomputed only when territory or resources change
    }));
    this.civs.forEach((c, k) => this.claim(k, c.spawn, 0, []));    // each civilization starts on its spawn tile
  }

  rand() {                                     // mulberry32 on the saved state
    this.rngState = (this.rngState + 0x6D2B79F5) | 0;
    let t = Math.imul(this.rngState ^ (this.rngState >>> 15), 1 | this.rngState);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  setPlayer(k) { this.playerCiv = k; }
  setMode(k, mode) { this.civs[k].mode = mode; this.version++; }

  // Cost in food for civilization c to explore a tile, or null if that tile cannot be explored yet.
  cost(c, tile) {
    const map = this.map, o = this.o, base = o.baseCost[map.terrain[tile]];
    if (base === undefined) return null;                                   // mountains, deep ocean
    let b = base;
    if (map.river[tile]) b -= o.riverDiscount;
    if (map.biome[tile] === RAINFOREST) b += o.rainforestSurcharge;
    return round3(Math.max(100, b) * Math.pow(o.distanceFactor, hexDistance(map, c.spawn, tile)));
  }

  claim(k, tile, round, events) {
    const c = this.civs[k], map = this.map, W = map.cols;
    this.owner[tile] = k + 1;
    c.frontier.delete(tile);
    c.tiles.push(tile);
    if (map.crop[tile]) c.crops.add(CROPS[map.crop[tile]].name);               // discovered for good
    if (map.livestock[tile]) c.livestock.add(LIVESTOCK[map.livestock[tile]].name);
    if (map.geo[tile]) c.strategic.add(GEO_RESOURCES[map.geo[tile]].name);
    c.dirty = true;
    this.version++;
    for (const [nc, nr] of map.neighbors(tile % W, (tile / W) | 0)) {
      const n = nr * W + nc, o = this.owner[n];
      if (o === 0) {
        if (!c.frontier.has(n)) { const cost = this.cost(c, n); if (cost !== null) c.frontier.set(n, cost); }
      } else if (o !== k + 1) {                                            // our border now touches another civilization
        const a = Math.min(k, o - 1), b = Math.max(k, o - 1), key = `${a}-${b}`;
        if (!this.contacts.has(key)) {
          this.contacts.set(key, round);
          events.push({ type: 'info', round, text: `Civilization ${a + 1} and civilization ${b + 1} have met.` });
        }
      }
    }
  }

  // Full food per round of civilization k and how it is made up (cached until the territory changes).
  breakdown(k) {
    const c = this.civs[k];
    if (c.dirty || !c.cache) { c.cache = this.food.breakdown(c.tiles, c.crops, c.livestock, c.spawn, this.o.homelandFood); c.dirty = false; }
    return c.cache;
  }

  // Food actually produced per round right now: the full amount when exploiting, 20% of it when exploring.
  rate(k) { return this.breakdown(k).total * (this.civs[k].mode === 'explore' ? this.o.exploreRate : 1); }

  // Storage capacity, and which discovered strategic kinds count towards it or are waiting for a later era.
  capacityInfo(k) {
    const c = this.civs[k], counted = [], waiting = [];
    for (const name of c.strategic) (STRATEGIC_ERA[name] <= c.era ? counted : waiting).push(name);
    counted.sort(); waiting.sort();
    return { era: c.era, counted, waiting, capacity: this.o.baseCapacity + this.o.capacityPerKind * counted.length };
  }
  capacity(k) { return this.capacityInfo(k).capacity; }

  // The cheapest frontier cost of civilization k and every frontier tile at that cost, or null if it has none.
  cheapest(k) {
    const c = this.civs[k];
    let best = Infinity, tiles = [];
    for (const [tile, cost] of c.frontier) {
      if (this.owner[tile] !== 0) { c.frontier.delete(tile); continue; }  // someone else bought it meanwhile
      if (cost < best) { best = cost; tiles = [tile]; } else if (cost === best) tiles.push(tile);
    }
    return tiles.length ? { cost: best, tiles } : null;
  }
  nextCost(k) { const best = this.cheapest(k); return best ? best.cost : null; }

  buyOne(k, round, events) {
    const best = this.cheapest(k), c = this.civs[k];
    if (!best || c.food < best.cost) return false;                         // nothing to buy, or not enough stored yet
    const tile = best.tiles[Math.floor(this.rand() * best.tiles.length)];  // ties: pick one at random
    c.food = round3(c.food - best.cost);
    this.claim(k, tile, round, events);
    return true;
  }

  // Play one round. Returns the events that happened (contacts, and "stuck" notices if enabled).
  tick(round) {
    const events = [], o = this.o;
    // The computer-controlled civilizations follow the fixed pattern: 25 rounds exploit, 25 explore, ...
    const window = Math.floor((round - 1) / o.windowRounds);
    this.civs.forEach((c, k) => { if (k !== this.playerCiv) c.mode = window % 2 === 0 ? 'exploit' : 'explore'; });

    // 1. production, 2. trimming: whatever does not fit in storage is wasted
    this.civs.forEach((c, k) => { c.food = Math.min(round3(c.food + this.rate(k)), this.capacity(k)); });

    // 3. buying: exploring civilizations buy one tile at a time in turn until nobody can
    const buyers = this.civs.map((c, k) => k).filter(k => this.civs[k].mode === 'explore');
    // A round in which nobody can afford anything uses no randomness.
    if (buyers.some(k => { const best = this.cheapest(k); return best && this.civs[k].food >= best.cost; })) {
      for (let i = buyers.length - 1; i > 0; i--) {                        // shuffled turn order, new every round
        const j = Math.floor(this.rand() * (i + 1));
        [buyers[i], buyers[j]] = [buyers[j], buyers[i]];
      }
      let bought = true;
      while (bought) {
        bought = false;
        for (const k of buyers) if (this.buyOne(k, round, events)) bought = true;
      }
    }
    this.checkStuck(round, events);
    return events;
  }

  // A civilization is stuck when even its cheapest frontier tile costs more than it can ever store.
  checkStuck(round, events) {
    this.civs.forEach((c, k) => {
      const best = this.cheapest(k), stuck = !!best && best.cost > this.capacity(k);
      if (stuck && !c.stuck && this.reportStuck) {
        events.push({ type: 'info', round, text: `Civilization ${k + 1} is stuck: its cheapest tile costs ${Math.round(best.cost).toLocaleString()} food, more than its storage capacity of ${this.capacity(k).toLocaleString()}.` });
      }
      c.stuck = stuck;
    });
  }

  // ---- helpers for headless runs and the debug view ----------------------------------------
  exhausted() { return this.civs.every((c, k) => !this.cheapest(k)); }     // no civilization has any tile left to explore
  allMet() { const n = this.civs.length; return this.contacts.size === (n * (n - 1)) / 2; }
  stats() { return this.civs.map((c, k) => ({ tiles: c.tiles.length, food: c.food, capacity: this.capacity(k), mode: c.mode, frontier: c.frontier.size, stuck: c.stuck })); }
}
