// Exploration and food (prototype). Like the rest of the game logic it only READS the map;
// ownership, food and points live here, in the game, so the world is never touched.
//
// Every civilization is in one of two modes, switched in fixed windows of 25 rounds:
//   exploit  its tiles produce food (see food.js), which is stored; nothing is explored
//   explore  no food is produced; stored food is converted to points (100 food = 1 point)
//            and the civilization buys tiles
// Every civilization ALWAYS receives 10 points per round. While exploiting they are banked;
// while exploring they are spent. Everyone starts in exploit mode. The player's civilization changes
// mode through a decision at rounds 25, 50, 75 ...; the others alternate 25 rounds exploit, 25 explore.
//
// Buying: the cheapest tile on the frontier (an unowned, explorable tile next to the territory),
// automatically, as long as the points can pay for it. Tiles are exclusive: the first civilization
// to buy a tile owns it. Exploring civilizations take turns buying ONE tile at a time, in an order
// shuffled every round, so a contested tile goes to a random one of them.
//
// Cost of a tile = (base cost of its terrain - 5 if it has a river + 5 if it is tropical rainforest)
//                  x 1.2 ^ (hex distance from that civilization's spawn tile), rounded to 3 decimals.
// Mountains and deep ocean cannot be explored yet. When two territories touch, an information
// event "have met" is reported (once per pair); everybody keeps expanding wherever frontier remains.

import { CROPS, LIVESTOCK } from './map.js';
import { hexDistance } from './spawn.js';
import { hashSeed } from './random.js';
import { FoodModel } from './food.js';

export const EXPLORE_DEFAULTS = {
  income: 10,                                  // points per civilization per round, always
  baseCost: { 2: 10, 3: 15, 1: 20, 5: 15 },    // terrain id -> cost: lowland, hills, shallow sea, lake
  riverDiscount: 5,
  rainforestSurcharge: 5,
  distanceFactor: 1.2,                         // +20% per tile of distance from the spawn tile
  foodPerPoint: 100,                           // 100 food convert into 1 exploration point
  windowRounds: 25,                            // modes can change every this many rounds
};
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
    this.civs = spawns.map(spawn => ({
      spawn, mode: 'exploit', points: 0, food: 0, frontier: new Map(), tiles: [],
      crops: new Set(), livestock: new Set(),  // discovered resources, kept forever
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

  // Cost for civilization c to explore a tile, or null if that tile cannot be explored yet.
  cost(c, tile) {
    const map = this.map, o = this.o, base = o.baseCost[map.terrain[tile]];
    if (base === undefined) return null;                                   // mountains, deep ocean
    let b = base;
    if (map.river[tile]) b -= o.riverDiscount;
    if (map.biome[tile] === RAINFOREST) b += o.rainforestSurcharge;
    return round3(Math.max(1, b) * Math.pow(o.distanceFactor, hexDistance(map, c.spawn, tile)));
  }

  claim(k, tile, round, events) {
    const c = this.civs[k], map = this.map, W = map.cols;
    this.owner[tile] = k + 1;
    c.frontier.delete(tile);
    c.tiles.push(tile);
    if (map.crop[tile]) c.crops.add(CROPS[map.crop[tile]].name);               // discovered for good
    if (map.livestock[tile]) c.livestock.add(LIVESTOCK[map.livestock[tile]].name);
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

  // Food per round of civilization k and how it is made up (cached until the territory changes).
  breakdown(k) {
    const c = this.civs[k];
    if (c.dirty || !c.cache) { c.cache = this.food.breakdown(c.tiles, c.crops, c.livestock); c.dirty = false; }
    return c.cache;
  }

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

  buyOne(k, round, events) {
    const best = this.cheapest(k), c = this.civs[k];
    if (!best || c.points < best.cost) return false;                       // nothing to buy, or not enough saved yet
    const tile = best.tiles[Math.floor(this.rand() * best.tiles.length)];  // ties: pick one at random
    c.points = round3(c.points - best.cost);
    this.claim(k, tile, round, events);
    return true;
  }

  // Play one round. Returns the events that happened (contacts).
  tick(round) {
    const events = [], o = this.o;
    // The computer-controlled civilizations follow the fixed pattern: 25 rounds exploit, 25 explore, ...
    const window = Math.floor((round - 1) / o.windowRounds);
    this.civs.forEach((c, k) => { if (k !== this.playerCiv) c.mode = window % 2 === 0 ? 'exploit' : 'explore'; });
    for (const c of this.civs) {
      c.points = round3(c.points + o.income);                              // always received
      if (c.mode === 'exploit') {
        c.food = round3(c.food + this.breakdown(this.civs.indexOf(c)).total);   // tiles produce, nothing is explored
      } else if (c.food > 0) {
        c.points = round3(c.points + c.food / o.foodPerPoint);             // stored food becomes points
        c.food = 0;
      }
    }
    const buyers = this.civs.map((c, k) => k).filter(k => this.civs[k].mode === 'explore');
    // A round in which nobody can afford anything uses no randomness.
    if (!buyers.some(k => { const best = this.cheapest(k); return best && this.civs[k].points >= best.cost; })) return events;
    for (let i = buyers.length - 1; i > 0; i--) {                          // shuffled turn order, new every round
      const j = Math.floor(this.rand() * (i + 1));
      [buyers[i], buyers[j]] = [buyers[j], buyers[i]];
    }
    let bought = true;
    while (bought) {
      bought = false;
      for (const k of buyers) if (this.buyOne(k, round, events)) bought = true;
    }
    return events;
  }

  // ---- helpers for headless runs and the debug view ----------------------------------------
  exhausted() { return this.civs.every((c, k) => !this.cheapest(k)); }     // no civilization has any tile left to explore
  allMet() { const n = this.civs.length; return this.contacts.size === (n * (n - 1)) / 2; }
  stats() { return this.civs.map(c => ({ tiles: c.tiles.length, points: c.points, food: c.food, mode: c.mode, frontier: c.frontier.size })); }
}
