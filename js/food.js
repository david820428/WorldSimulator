// Food production model. Pure arithmetic on data the map already holds; it never changes the map.
//
//   food of a tile = baseline of its zone x terrain multipliers x resource total of its zone
//
// Zone baselines (food per round): the eight biomes, coastal sea (shallow sea next to land) = 5,
// lake = 5, shallow sea away from land = 0. Terrain multipliers stack by multiplication:
// river x1.5, hills x0.5, mountains x0.25, and x2 on a volcano tile or any tile next to one
// (once, however many volcanoes are near). The homeland (spawn) tile ignores all of this and makes a
// fixed amount. Resources a civilization has discovered are ADDED:
//   resource total of a zone = 1 + sum over discovered resources of (bonus - 1)
// A resource only helps tiles of the zone it is listed for. A discovered resource is kept forever.

import { BIOMES, CROPS, LIVESTOCK } from './map.js';

export const FOOD_BASE = { 1: 30, 2: 20, 3: 5, 4: 40, 5: 50, 6: 5, 7: 10, 8: 0 };   // biome id -> baseline
export const COASTAL = 20, LAKE = 21, OPEN_SEA = 22;                                // extra zone ids
export const ZONE_BASE = { ...FOOD_BASE, [COASTAL]: 5, [LAKE]: 5, [OPEN_SEA]: 0 };
export const ZONE_NAME = { ...Object.fromEntries(BIOMES.slice(1).map(b => [b.id, b.name])),
                           [COASTAL]: 'Coastal sea', [LAKE]: 'Lake', [OPEN_SEA]: 'Open shallow sea' };
export const FOOD_TERRAIN = { river: 1.5, hills: 0.5, volcano: 2.0, mountains: 0.25 };

// Crop bonus per zone (biome id -> crop name -> multiplier)
export const CROP_BONUS = {
  1: { Rice: 5, Yam: 5, Corn: 3, Taro: 3, Banana: 3 },                       // tropical rainforest
  2: { Corn: 5, Cassava: 3, Sorghum: 5, Peanut: 3, Chickpea: 3 },            // savannah
  3: { Cassava: 5, Chickpea: 5, Sesame: 3 },                                 // tropical desert
  4: { Rice: 3, Potato: 3, Rye: 5, Oat: 3, Wheat: 3 },                       // temperate forest
  5: { Wheat: 5, Barley: 5, Soybean: 5, Potato: 3, Canola: 3 },              // grassland
  6: { Lentils: 5, Barley: 3, Olive: 5 },                                    // temperate desert
  7: { Rye: 3, Potato: 5, Oat: 5 },                                          // boreal forest
};
export const LIVESTOCK_BONUS = 3;     // each animal: x3 for the zone it belongs to (see LIVESTOCK in map.js)

const FLAG = { river: 1, hills: 2, volcano: 4, mountains: 8 };
const LAND = new Set([2, 3, 4]);

export class FoodModel {
  constructor(map) {
    const N = map.size, W = map.cols;
    this.zone = new Uint8Array(N);                 // zone id of every tile
    this.base = new Float32Array(N);               // baseline of that zone
    this.mult = new Float32Array(N);               // product of the terrain multipliers
    this.flags = new Uint8Array(N);                // which terrain multipliers apply (for the breakdown)
    const nbrs = (i) => map.neighbors(i % W, (i / W) | 0).map(([c, r]) => r * W + c);
    for (let i = 0; i < N; i++) {
      const t = map.terrain[i];
      let zone, flags = 0, mult = 1;
      if (LAND.has(t)) zone = map.biome[i];
      else if (t === 5) zone = LAKE;
      else if (t === 1) zone = nbrs(i).some(j => LAND.has(map.terrain[j])) ? COASTAL : OPEN_SEA;
      else zone = OPEN_SEA;                        // deep ocean: cannot be explored yet, gives nothing
      if (map.river[i]) { flags |= FLAG.river; mult *= FOOD_TERRAIN.river; }
      if (t === 3) { flags |= FLAG.hills; mult *= FOOD_TERRAIN.hills; }
      if (t === 4) { flags |= FLAG.mountains; mult *= FOOD_TERRAIN.mountains; }
      if (map.feature[i] === 1 || nbrs(i).some(j => map.feature[j] === 1)) { flags |= FLAG.volcano; mult *= FOOD_TERRAIN.volcano; }
      this.zone[i] = zone; this.base[i] = ZONE_BASE[zone] ?? 0; this.mult[i] = mult; this.flags[i] = flags;
    }
  }

  // Resource total for a zone, plus the list of resources that contribute.
  resourceTotal(zone, crops, livestock) {
    const items = [];
    for (const name of crops) { const b = (CROP_BONUS[zone] || {})[name]; if (b) items.push({ name, kind: 'crop', bonus: b }); }
    for (const name of livestock) {
      const animal = LIVESTOCK.find(a => a.name === name);
      if (animal && animal.biome === zone) items.push({ name, kind: 'livestock', bonus: LIVESTOCK_BONUS });
    }
    items.sort((a, b) => b.bonus - a.bonus || a.name.localeCompare(b.name));
    return { total: 1 + items.reduce((s, x) => s + (x.bonus - 1), 0), items };
  }

  // Food per round for a set of tiles, with the numbers behind it. The homeland tile (if given) makes a
  // fixed `homelandFood`, whatever its terrain, zone or resources.
  breakdown(tiles, crops, livestock, homeland = -1, homelandFood = 0) {
    const by = new Map();
    let home = null;
    for (const i of tiles) {
      if (i === homeland) {
        home = { zone: 'homeland', name: 'Homeland (fixed)', tiles: 1, baseline: homelandFood, terrainSum: homelandFood,
                 river: 0, hills: 0, volcano: 0, mountains: 0, resources: [], resourceTotal: 1, output: homelandFood };
        continue;
      }
      const z = this.zone[i];
      let r = by.get(z);
      if (!r) { r = { zone: z, name: ZONE_NAME[z], tiles: 0, baseline: ZONE_BASE[z] ?? 0, terrainSum: 0, river: 0, hills: 0, volcano: 0, mountains: 0 }; by.set(z, r); }
      r.tiles++;
      r.terrainSum += this.base[i] * this.mult[i];
      for (const k of Object.keys(FLAG)) if (this.flags[i] & FLAG[k]) r[k]++;
    }
    const zones = [...by.values()].map(r => {
      const res = this.resourceTotal(r.zone, crops, livestock);
      return { ...r, resources: res.items, resourceTotal: res.total, output: r.terrainSum * res.total };
    }).sort((a, b) => b.output - a.output || b.tiles - a.tiles);
    if (home) zones.unshift(home);
    return { total: zones.reduce((s, z) => s + z.output, 0), zones };
  }
}
