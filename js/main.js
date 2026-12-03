import { WorldMap, TERRAIN, FEATURES, BIOMES, CROPS, LIVESTOCK, GEO_RESOURCES } from './map.js';
import { Renderer, CIV_COLORS } from './renderer.js';
import { generateWorld } from './worldgen.js';
import { Game, ROUND_MS } from './game.js';
import { placeCivilizations, CIV_COUNT } from './spawn.js';

const canvas = document.getElementById('map');
const info = document.getElementById('tile-info');
// World sizes as [columns, rows]. The numbers stay here; the page only shows Small / Medium / Large.
const SIZES = { small: [64, 40], medium: [80, 50], large: [96, 60] };
let sizeKey = 'medium';
let map = new WorldMap(...SIZES[sizeKey]);
let view = new Renderer(canvas, map);
const statsEl = document.getElementById('stats');
const chosenSize = () => document.querySelector('input[name="size"]:checked').value;

// A different size means a new map and a new renderer (both are built for one fixed size).
function useSize(key) {
  if (key === sizeKey) return;
  sizeKey = key;
  map = new WorldMap(...SIZES[key]);
  view = new Renderer(canvas, map);
}

// ---- hover ----
const biomeText = (i) => map.biome[i] ? ` · ${BIOMES[map.biome[i]].name}` : '';
const geoText = (i) => map.geo[i] ? ` · Deposit: ${GEO_RESOURCES[map.geo[i]].name}` : '';
const livestockText = (i) => map.livestock[i] ? ` · Livestock: ${LIVESTOCK[map.livestock[i]].name}` : '';
const cropText = (i) => map.crop[i] ? ` · Crop: ${CROPS[map.crop[i]].name}` : '';
const ownerText = (i) => (game.explore && game.explore.owner[i]) ? ` · Explored by civilization ${game.explore.owner[i]}` : '';
const civText = (i) => { const k = game.civs.indexOf(i); return k >= 0 ? ` · Start of civilization ${k + 1}` : ''; };
const riverText = (i) => map.river[i] ? ' · River' : '';
const rainText = (i) => TERRAIN[map.terrain[i]].land ? ` · ${Math.round(map.precipitation[i])} mm` : '';
function setHover(px, py) {
  const t = view.pickTile(px, py);
  const same = t && view.hover && t.c === view.hover.c && t.row === view.hover.row;
  if (!same) { view.hover = t; view.dirty = true; }
  info.textContent = t
    ? `Tile ${t.col}, ${t.row} · ${TERRAIN[map.terrain[map.index(t.col, t.row)]].name} · ${map.temperature[map.index(t.col, t.row)].toFixed(0)}°C${rainText(map.index(t.col, t.row))}${biomeText(map.index(t.col, t.row))}${riverText(map.index(t.col, t.row))}${cropText(map.index(t.col, t.row))}${livestockText(map.index(t.col, t.row))}${geoText(map.index(t.col, t.row))}${civText(map.index(t.col, t.row))}${ownerText(map.index(t.col, t.row))} · ${map.plates[map.plate[map.index(t.col, t.row)]]?.name ?? ''}${map.feature[map.index(t.col, t.row)] ? ' · ' + FEATURES[map.feature[map.index(t.col, t.row)]].name : ''}`
    : 'Hover over a tile';
}

// ---- pointer: drag to scroll, two fingers to pinch ----
const pointers = new Map();
let pinchDist = 0;

canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
  canvas.classList.add('dragging');
  if (pointers.size === 2) pinchDist = currentPinch();
  setHover(e.offsetX, e.offsetY);
});

canvas.addEventListener('pointermove', (e) => {
  const p = pointers.get(e.pointerId);
  if (!p) { setHover(e.offsetX, e.offsetY); return; }
  if (pointers.size === 1) {
    view.pan(e.offsetX - p.x, e.offsetY - p.y);
  }
  p.x = e.offsetX; p.y = e.offsetY;
  if (pointers.size === 2) {
    const d = currentPinch(), [a, b] = [...pointers.values()];
    if (pinchDist) view.zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, d / pinchDist);
    pinchDist = d;
  }
});

function endPointer(e) {
  pointers.delete(e.pointerId);
  pinchDist = 0;
  if (!pointers.size) canvas.classList.remove('dragging');
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('pointerleave', () => { if (!pointers.size) { view.hover = null; view.dirty = true; info.textContent = 'Hover over a tile'; } });

function currentPinch() {
  const [a, b] = [...pointers.values()];
  return Math.hypot(a.x - b.x, a.y - b.y);
}

// ---- wheel: zoom toward cursor (trackpad pinch also arrives here) ----
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  view.zoomAt(e.offsetX, e.offsetY, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)));
}, { passive: false });

// ---- keyboard: arrows/WASD scroll, +/- zoom, 0 reset ----
const keys = new Set();
window.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'w', 'a', 's', 'd'].includes(k)) {
    keys.add(k); e.preventDefault();
  } else if (k === '+' || k === '=') view.zoomAt(view.viewW / 2, view.viewH / 2, 1.2);
  else if (k === '-' || k === '_') view.zoomAt(view.viewW / 2, view.viewH / 2, 1 / 1.2);
  else if (k === '0') view.reset();
});
window.addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));
window.addEventListener('blur', () => keys.clear());

// ---- buttons ----
const center = () => [view.viewW / 2, view.viewH / 2];
document.getElementById('zoom-in').onclick = () => view.zoomAt(...center(), 1.3);
document.getElementById('zoom-out').onclick = () => view.zoomAt(...center(), 1 / 1.3);
document.getElementById('reset').onclick = () => view.reset();

window.addEventListener('resize', () => view.resize());

// ---- game: clock, speed banner, event log (separate from the world; it never changes the map) ----
let game = new Game('earth', 0);
let worldSeed = 'earth';
const gEl = {
  pause: document.getElementById('g-pause'), play: document.getElementById('g-play'),
  speeds: [...document.querySelectorAll('[data-speed]')], round: document.getElementById('g-round'),
  status: document.getElementById('g-status'), meter: document.getElementById('g-meter'),
  mode: document.getElementById('g-mode'), decision: document.getElementById('g-decision'),
  list: document.getElementById('g-log-list'),
  foodToggle: document.getElementById('g-food-toggle'), foodSummary: document.getElementById('g-food-summary'),
  foodBody: document.getElementById('g-food-body'),
};
const STATUS_TEXT = { start: 'Press Play to begin', player: 'Paused', event: 'Paused for an event - press Play',
                      decision: 'Waiting for your decision', decided: 'Decision made - press Play to continue',
                      tab: 'Paused - the tab was hidden' };
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

gEl.pause.onclick = () => game.pause('player');
gEl.play.onclick = () => game.play(1);
gEl.speeds.forEach(b => { b.onclick = () => game.play(Number(b.dataset.speed)); });
gEl.mode.onchange = () => game.setMode(Number(gEl.mode.value));
gEl.decision.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('button[data-i]');
  if (b) game.choose(Number(b.dataset.i));
});
document.addEventListener('visibilitychange', () => { if (document.hidden) game.pause('tab'); });   // hidden tab = pause
window.addEventListener('keydown', (e) => {
  if (e.key !== ' ' || /^(BUTTON|INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName || '')) return;
  e.preventDefault();
  if (game.playing) game.pause('player'); else game.play();
});

let drawnVersion = -1, seenExplore = -1;
function updateGameUI() {
  if (game.explore && game.explore.version !== seenExplore) { seenExplore = game.explore.version; view.dirty = true; }   // territory changed: redraw
  renderFood();
  gEl.round.textContent = `Round ${game.round}`;
  const waiting = game.status === 'decision';
  gEl.status.textContent = game.status === 'running' ? `Running \u00d7${game.speed}` : STATUS_TEXT[game.status];
  gEl.status.classList.toggle('alert', waiting || game.status === 'event');
  gEl.meter.style.width = (game.running ? (game.progress / ROUND_MS) * 100 : 0) + '%';
  gEl.pause.setAttribute('aria-pressed', String(!game.playing));
  gEl.play.setAttribute('aria-pressed', String(game.running && game.speed === 1));
  gEl.speeds.forEach(b => b.setAttribute('aria-pressed', String(game.running && game.speed === Number(b.dataset.speed))));
  [gEl.play, ...gEl.speeds].forEach(b => { b.disabled = waiting; });      // locked until the decision is made
  if (game.version === drawnVersion) return;
  drawnVersion = game.version;
  gEl.list.innerHTML = game.entries.slice().reverse().slice(0, 80)
    .map(e => `<li class="log-${e.kind}"><b>R${e.round}</b>${esc(e.text)}</li>`).join('');
  const ev = game.pending;
  gEl.decision.hidden = !ev;
  if (ev) {
    gEl.decision.innerHTML = `<h3>${esc(ev.title)}</h3><p>${esc(ev.text)}</p><div class="opts">` +
      ev.options.map((o, i) => `<button data-i="${i}">${esc(o.label)}</button>`).join('') +
      `</div><p class="note">The game waits until you choose, then press Play to continue.</p>`;
  }
}

// ---- food box: how much food each civilization makes and how that is calculated ----
const MODE_TEXT = { exploit: 'Exploiting', explore: 'Exploring' };
let foodOpen = false, foodKey = '', openCivs = new Set();
const devMode = document.getElementById('dev-mode');     // developer mode: extra debugging details
const whole = (n) => Math.round(n).toLocaleString();
const tenth = (n) => (Math.round(n * 10) / 10).toLocaleString();

devMode.onchange = () => { if (game.explore) game.explore.reportStuck = devMode.checked; foodKey = ''; };
gEl.foodToggle.onclick = () => {
  foodOpen = !foodOpen;
  gEl.foodToggle.setAttribute('aria-expanded', String(foodOpen));
  gEl.foodBody.hidden = !foodOpen;
  foodKey = '';                                           // draw straight away
};
gEl.foodBody.addEventListener('toggle', (e) => {          // remember which civilizations are opened
  const d = e.target;
  if (d && d.dataset && d.dataset.k !== undefined) { if (d.open) openCivs.add(Number(d.dataset.k)); else openCivs.delete(Number(d.dataset.k)); }
}, true);

function foodHtml() {
  const ex = game.explore, dev = devMode.checked;
  let html = `<p class="food-note">Food of a tile = baseline x terrain multipliers x resource total (bonuses add up: 1 + the sum of (bonus - 1)). ` +
    `The homeland tile makes a fixed 1,000. Exploiting: tiles produce food. Exploring: only 20% is produced, and food pays for new tiles. ` +
    `Storage holds 50,000 plus 100,000 for each strategic resource found (era 1: flint, clay, limestone, granite); food above that is wasted.</p>`;
  ex.civs.forEach((c, k) => {
    const b = ex.breakdown(k), info = ex.capacityInfo(k), rate = ex.rate(k), you = k === game.playerCiv;
    const mods = { river: 0, hills: 0, mountains: 0, volcano: 0 };
    for (const z of b.zones) for (const m of Object.keys(mods)) mods[m] += z[m];
    const exploring = c.mode === 'explore';
    html += `<details data-k="${k}"${openCivs.has(k) ? ' open' : ''}><summary>` +
      `<i class="chip" style="background:${CIV_COLORS[k % CIV_COLORS.length]}"></i><b>Civilization ${k + 1}${you ? ' (you)' : ''}</b>` +
      `<em class="m-${c.mode}">${MODE_TEXT[c.mode]}</em><span>${whole(rate)} / round</span></summary><div class="civ-body">` +
      `<p>Stored food <b>${whole(c.food)}</b> / <b>${whole(info.capacity)}</b> &middot; era <b>${info.era}</b> &middot; tiles <b>${c.tiles.length}</b></p>` +
      `<p class="cap">Capacity: 50,000 base` + (info.counted.length ? ` + 100,000 &times; ${info.counted.length} (${info.counted.map(esc).join(', ')})` : ' (no strategic resource found yet)') +
      (info.waiting.length ? `. Found but not usable yet: ${info.waiting.map(esc).join(', ')}` : '') + `.</p>` +
      `<p class="cap">Production now: <b>${whole(rate)}</b> / round` + (exploring ? ` (20% of ${whole(b.total)} while exploring)` : '') + `</p>` +
      `<table><tr><th>Zone</th><th>Tiles</th><th>Tile food</th><th>Resources</th><th>Food</th></tr>` +
      b.zones.map(z => `<tr><td>${esc(z.name)} <small>${z.zone === 'homeland' ? 'fixed' : 'base ' + z.baseline}</small></td><td>${z.tiles}</td><td>${tenth(z.terrainSum)}</td>` +
        `<td>&times;${z.resourceTotal}</td><td>${whole(z.output)}</td></tr>`).join('') + `</table>`;
    for (const z of b.zones) {
      if (z.resources.length) html += `<p class="res">${esc(z.name)}: ${z.resources.map(r => `${esc(r.name)} &times;${r.bonus}`).join(', ')}` +
        ` &rarr; 1 + ${z.resources.map(r => r.bonus - 1).join(' + ')} = ${z.resourceTotal}</p>`;
    }
    const terr = [['river', '1.5'], ['hills', '0.5'], ['mountains', '0.25'], ['volcano', '2']].filter(([m]) => mods[m])
      .map(([m, x]) => `${m} &times;${x} on ${mods[m]} tile${mods[m] === 1 ? '' : 's'}`);
    html += `<p class="terr">Terrain: ${terr.length ? terr.join(', ') : 'no multipliers yet'}.</p>`;
    if (dev) {                                              // developer only: why a civilization may have stopped growing
      const next = ex.nextCost(k);
      html += `<p class="dev">Developer: ` + (next === null ? 'no tile left to explore.'
        : `next tile costs ${whole(next)} food` + (next > info.capacity ? ' &mdash; STUCK, above the storage capacity.' : '.')) + `</p>`;
    }
    html += `</div></details>`;
  });
  return html;
}

function renderFood() {
  const ex = game.explore;
  if (!ex) return;
  const key = `${game.round}|${ex.version}|${game.entries.length}|${foodOpen}|${devMode.checked}`;
  if (key === foodKey) return;
  foodKey = key;
  const p = game.playerCiv;
  gEl.foodSummary.textContent = p >= 0
    ? `you: ${whole(ex.rate(p))} / round, ${MODE_TEXT[ex.civs[p].mode].toLowerCase()} \u00b7 ${whole(ex.civs[p].food)} / ${whole(ex.capacity(p))}` : '';
  if (!foodOpen) return;
  const scroll = gEl.foodBody.scrollTop;                  // keep the reading position while the numbers refresh
  gEl.foodBody.innerHTML = foodHtml();
  gEl.foodBody.scrollTop = scroll;
}

// A new world means a new game; ask first if one is running.
function newWorld(seed) {
  if (game.round > 0 && !window.confirm('Start a new world? Your current game will be lost.')) {
    document.querySelector(`input[name="size"][value="${sizeKey}"]`).checked = true;   // undo a size change
    seedInput.value = worldSeed;
    return;
  }
  generate(seed);
}

// ---- world generation UI ----
const seedInput = document.getElementById('seed');
const report = document.getElementById('report');
let meta = null, mode = 'art';
const softEdges = document.getElementById('soft-edges');

// Colour ramps for the data views: [value, colour] stops
const TEMP_STOPS = [[-30, '#4b3a9c'], [-15, '#3f78d4'], [0, '#8fd3ee'], [10, '#a9d98c'], [20, '#f2e07a'], [27, '#e8643c'], [30, '#d9442f']];
const RAIN_STOPS = [[0, '#c9a66b'], [250, '#e6d08a'], [500, '#cfe08a'], [1000, '#7cc47a'], [1500, '#3fa58a'], [2000, '#2a7fa6'], [2500, '#2a4f9c']];
const LEGENDS = {
  temp: { stops: TEMP_STOPS, min: -30, max: 30, labels: ['−30°C', '30°C'] },
  rain: { stops: RAIN_STOPS, min: 0, max: 2500, labels: ['0 mm', '2500+ mm'] },
};
const hex = (h) => [1, 3, 5].map(k => parseInt(h.slice(k, k + 2), 16));
function rampColor(stops, v) {
  if (v <= stops[0][0]) return stops[0][1];
  for (let k = 1; k < stops.length; k++) {
    const [v1, c1] = stops[k];
    if (v <= v1) {
      const [v0, c0] = stops[k - 1], f = (v - v0) / (v1 - v0), a = hex(c0), b = hex(c1);
      return `rgb(${a.map((x, j) => Math.round(x + (b[j] - x) * f)).join(',')})`;
    }
  }
  return stops[stops.length - 1][1];
}
function showLegend() {
  const L = LEGENDS[mode], el = document.getElementById('legend');
  el.hidden = !L;
  if (!L) return;
  el.querySelector('.ramp').style.background = 'linear-gradient(to right,' +
    L.stops.map(([v, c]) => `${c} ${((v - L.min) / (L.max - L.min) * 100).toFixed(1)}%`).join(',') + ')';
  el.children[0].textContent = L.labels[0];
  el.children[2].textContent = L.labels[1];
}

const hue = (id) => (id * 137.5) % 360;           // golden-angle hues: neighbours differ

function paint() {
  // 'Illustrated' view: the graphic layer draws straight from the map data, no colour list needed
  view.artStyle = mode === 'art' ? (softEdges.checked ? 'organic' : 'hard') : 'none';
  if (mode === 'art') { showLegend(); view.dirty = true; return; }
  const cols = view.colors;
  for (let i = 0; i < map.size; i++) {
    if (mode === 'land') { cols[i] = TERRAIN[map.terrain[i]].color; continue; }
    if (mode === 'temp') { cols[i] = rampColor(TEMP_STOPS, map.temperature[i]); continue; }
    if (mode === 'biome') {
      cols[i] = map.biome[i] ? BIOMES[map.biome[i]].color : TERRAIN[map.terrain[i]].color;
      continue;
    }
    if (mode === 'rain') {
      cols[i] = TERRAIN[map.terrain[i]].land ? rampColor(RAIN_STOPS, map.precipitation[i]) : '#1d3140';
      continue;
    }
    const p = map.plates[map.plate[i]], land = TERRAIN[map.terrain[i]].land;
    cols[i] = p.type === 'continental'
      ? `hsl(${hue(p.id)} 60% ${land ? 58 : 34}%)`
      : `hsl(${hue(p.id)} 22% ${land ? 50 : 24}%)`;
  }
  showLegend();
  view.dirty = true;
}

function renderReport() {
  const conts = map.plates.filter(p => p.type === 'continental');
  const rows = conts.map(p => {
    const sw = `<i style="background:hsl(${hue(p.id)} 60% 58%)"></i>`;
    return `<li>${sw}${p.name}, ${p.orientation}, ${meta.landByPlate[p.id]} land tiles</li>`;
  }).join('');
  const legend = [4, 3, 2, 5, 1, 0].map(id =>
    `<li><i style="background:${TERRAIN[id].color}"></i>${TERRAIN[id].name}, ${meta.elevation[id]} tiles${
      id === 4 ? ' (impassable)' : id === 0 ? ' (not navigable yet)' : ''}</li>`).join('');
  const tempLine = `<p>Temperature ranges from ${meta.temperature.min.toFixed(0)}°C (polar mountains) to ${meta.temperature.max.toFixed(0)}°C (equator).</p>`;
  const pr = meta.precipitation;
  const rainLine = `<p>Land rainfall: ${Math.round(pr.min)} to ${Math.round(pr.max)} mm a year, average ${Math.round(pr.mean)} mm.</p>`;
  const biomeList = BIOMES.slice(1).map(b =>
    `<li><i style="background:${b.color}"></i>${b.name}, ${meta.biomes[b.id]} tiles</li>`).join('');
  const rv = meta.rivers;
  const riverLine = `<p>${rv.count} rivers (${rv.tiles} tiles) on ${rv.perContinent.length} continents: ${rv.perContinent.map(c => c.count).join(', ')} each.</p>`;
  const cr = meta.crops;
  const cropLine = `<p>${cr.placed} of ${cr.total} crops placed, per continent: ${cr.perContinent.map(c => c.count).join(', ')}.` +
    (cr.missing.length ? ` Not placed (no such biome on a continent): ${cr.missing.join(', ')}.` : '') + '</p>';
  const lv = meta.livestock;
  const livestockLine = `<p>${lv.placed} of ${lv.total} livestock placed, per continent: ${lv.perContinent.map(c => c.count).join(', ')}.` +
    (lv.missing.length ? ` Not placed (no such biome on a continent): ${lv.missing.join(', ')}.` : '') + '</p>';
  const ge = meta.geology;
  const geoLine = `<p>${ge.placed} of ${ge.total} deposits placed, per continent: ${ge.perContinent.map(c => c.count).join(', ')} (${ge.perContinent.map(c => c.kinds).join(', ')} kinds).` +
    (ge.short.length ? ` Fewer than planned: ${ge.short.join(', ')}.` : '') + '</p>';
  const civLine = `<p class="${game.civs.length < game.civWanted ? 'warn' : ''}">${game.civs.length} of ${game.civWanted} civilizations are placed.</p>`;
  const rl = meta.relief;
  const reliefLine = `<p>Extra relief: ${rl.mountainRanges} mountain ranges, ${rl.hillRanges} hill ranges, ${rl.basins} basins, ${rl.lakes} lakes, ${rl.islands} islands.</p>`;
  const v = meta.volcanoes;
  const nb = v.filter(x => x.kind === 'boundary').length, nh = v.length - nb, ni = v.filter(x => x.island).length;
  const volcanoLine = `<p>${v.length} volcanoes: ${nb} along plate borders, ${nh} mid-plate hotspot${nh === 1 ? '' : 's'}` +
    (ni ? `; ${ni} born at sea as ${ni === 1 ? 'an island' : 'islands'}` : '') + '.</p>';
  const big = meta.landmasses.filter(n => n >= 30).length;
  const small = meta.landmasses.length - big;
  const fused = meta.fused.map(g => g.map(id => map.plates[id].name.slice(-1)).join(' + '));
  report.innerHTML =
    `<p>Land ${meta.landPct.toFixed(1)}%, ocean ${(100 - meta.landPct).toFixed(1)}%.
     ${big} main landmasses${small ? `, ${small} small islands` : ''}.</p>
     <ul>${legend}</ul>
     ${reliefLine}
     ${volcanoLine}
     ${riverLine}
     ${cropLine}
     ${livestockLine}
     ${geoLine}
     ${civLine}
     ${tempLine}
     ${rainLine}
     <ul>${biomeList}</ul>
     <ul>${rows}</ul>` +
    (fused.length ? `<p>Collided and fused: ${fused.join('; ')}.</p>` : '');
}

function generate(seed) {
  seed = String(seed).trim() || 'earth';
  seedInput.value = seed;
  worldSeed = seed;
  useSize(chosenSize());                                // the size is applied whenever a world is generated
  meta = generateWorld(map, seed);
  view.art.rebuild();                                   // forget the old world's drawn shapes
  // The size goes in the link too (medium is the default), because a seed makes a different world per size
  history.replaceState(null, '', '#' + encodeURIComponent(seed) + (sizeKey === 'medium' ? '' : '&size=' + sizeKey));
  statsEl.textContent = `${sizeKey[0].toUpperCase() + sizeKey.slice(1)} world, wraps east–west`;
  game = new Game(`${seed}:${sizeKey}`, Math.floor(Math.random() * 4294967296), Number(gEl.mode.value));   // fresh game, paused
  drawnVersion = -1;
  // Where the civilizations start: chosen once per game from the finished world, which is left untouched
  game.setSpawn(placeCivilizations(map, CIV_COUNT[sizeKey], () => game.rand()));
  game.startExploration(map);                            // exploration starts from the spawn tiles (read-only on the map)
  view.civs = game.civs;
  view.owner = game.explore.owner;
  game.explore.reportStuck = devMode.checked;            // developer mode also announces stuck civilizations
  view.playerCiv = game.playerCiv;
  openCivs = new Set([game.playerCiv]);                  // your civilization starts opened in the food box
  foodKey = '';
  seenExplore = -1;
  paint(); renderReport();
}

document.getElementById('seed-form').addEventListener('submit', (e) => { e.preventDefault(); newWorld(seedInput.value); });
document.getElementById('dice').onclick = () => newWorld(Math.random().toString(36).slice(2, 8));
softEdges.onchange = paint;
for (const b of document.querySelectorAll('[data-mode]')) {
  b.onclick = () => {
    mode = b.dataset.mode;
    document.querySelectorAll('[data-mode]').forEach(x => x.setAttribute('aria-pressed', x === b));
    paint();
  };
}
const SIZE_IN_LINK = /&size=(small|medium|large)$/;
const linkHash = location.hash.slice(1), linkSize = linkHash.match(SIZE_IN_LINK);
if (linkSize) document.querySelector(`input[name="size"][value="${linkSize[1]}"]`).checked = true;
generate(decodeURIComponent(linkHash.replace(SIZE_IN_LINK, '')) || 'earth');

// ---- main loop: redraw only when something changed ----
let last = performance.now();
function frame(now) {
  const elapsed = now - last;
  const dt = Math.min(0.05, elapsed / 1000);
  last = now;
  game.advance(Math.min(elapsed, 250));                      // the game clock (never more than 250 ms per frame)
  updateGameUI();
  if (keys.size) {
    const speed = 700 * dt;                                    // screen px per frame
    let dx = 0, dy = 0;
    if (keys.has('arrowleft') || keys.has('a')) dx += speed;
    if (keys.has('arrowright') || keys.has('d')) dx -= speed;
    if (keys.has('arrowup') || keys.has('w')) dy += speed;
    if (keys.has('arrowdown') || keys.has('s')) dy -= speed;
    view.pan(dx, dy);
  }
  if (view.dirty) view.draw();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
