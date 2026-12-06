/* Canvas rendering & clip-isolation tests for date-bound site contours in Before, After, and Compare modes. */
'use strict';

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const COLOR_2023 = '#38bdf8';
const COLOR_2025 = '#f472b6';
const COLOR_SELECTED = '#2dd4bf';

function intersectRects(a, b) {
  if (!a) return { ...b };
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  return { x: x1, y: y1, w: Math.max(0, x2 - x1), h: Math.max(0, y2 - y1) };
}

function createRecordingContext(owner) {
  const ops = [];
  const stack = [];
  let state = {
    strokeStyle: '#000000',
    fillStyle: '#000000',
    lineWidth: 1,
    lineJoin: 'miter',
    lineDash: [],
    imageSmoothingEnabled: true,
    clipRect: null,
  };
  let lastRect = null;
  let pathPoints = [];

  const ctx = {
    owner,
    ops,
    get strokeStyle() { return state.strokeStyle; },
    set strokeStyle(v) { state.strokeStyle = v; },
    get fillStyle() { return state.fillStyle; },
    set fillStyle(v) { state.fillStyle = v; },
    get lineWidth() { return state.lineWidth; },
    set lineWidth(v) { state.lineWidth = v; },
    get lineJoin() { return state.lineJoin; },
    set lineJoin(v) { state.lineJoin = v; },
    get imageSmoothingEnabled() { return state.imageSmoothingEnabled; },
    set imageSmoothingEnabled(v) { state.imageSmoothingEnabled = v; },

    setTransform() {},
    setLineDash(arr) { state.lineDash = Array.isArray(arr) ? [...arr] : []; },
    getLineDash() { return [...state.lineDash]; },
    save() {
      stack.push({
        ...state,
        lineDash: [...state.lineDash],
        clipRect: state.clipRect ? { ...state.clipRect } : null,
      });
    },
    restore() {
      if (stack.length) state = stack.pop();
    },
    beginPath() {
      lastRect = null;
      pathPoints = [];
    },
    rect(x, y, w, h) {
      lastRect = { x, y, w, h };
    },
    clip() {
      if (lastRect) {
        state.clipRect = intersectRects(state.clipRect, lastRect);
      }
    },
    moveTo(x, y) { pathPoints.push({ x, y }); },
    lineTo(x, y) { pathPoints.push({ x, y }); },
    arc(x, y) { pathPoints.push({ x, y }); },
    closePath() {},
    fillRect(x, y, w, h) {
      ops.push({ type: 'fillRect', x, y, w, h, fillStyle: state.fillStyle });
    },
    drawImage(img, dx, dy, dw, dh) {
      ops.push({
        type: 'drawImage',
        imgId: img && img.id ? img.id : 'overlay',
        dx,
        dy,
        dw,
        dh,
        clipRect: state.clipRect ? { ...state.clipRect } : null,
      });
    },
    fill(rule = 'nonzero') {
      ops.push({
        type: 'fill',
        rule,
        fillStyle: state.fillStyle,
        clipRect: state.clipRect ? { ...state.clipRect } : null,
        pointCount: pathPoints.length,
      });
    },
    stroke() {
      ops.push({
        type: 'stroke',
        strokeStyle: state.strokeStyle,
        lineWidth: state.lineWidth,
        lineDash: [...state.lineDash],
        clipRect: state.clipRect ? { ...state.clipRect } : null,
        pointCount: pathPoints.length,
      });
    },
    clearOps() {
      ops.length = 0;
    },
  };
  return ctx;
}

function makeMockElement(tagName = 'div', size = { width: 1280, height: 720 }) {
  const classes = new Set();
  const attrs = new Map();
  const listeners = new Map();
  let ctx = null;
  const el = {
    tagName: tagName.toUpperCase(),
    id: '',
    className: '',
    hidden: false,
    disabled: false,
    value: '',
    textContent: '',
    title: '',
    type: '',
    min: '',
    max: '',
    step: '',
    width: size.width,
    height: size.height,
    style: {},
    dataset: {},
    children: [],
    classList: {
      add(...names) { names.forEach((n) => classes.add(n)); },
      remove(...names) { names.forEach((n) => classes.delete(n)); },
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) { classes.delete(name); return false; }
          classes.add(name); return true;
        }
        if (force) classes.add(name); else classes.delete(name);
        return Boolean(force);
      },
      contains(name) { return classes.has(name); },
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k) ?? null; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(evt) {
      for (const fn of listeners.get(evt.type) || []) fn(evt);
    },
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = [...nodes]; },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: size.width, height: size.height, right: size.width, bottom: size.height };
    },
    setPointerCapture() {},
    releasePointerCapture() {},
    hasPointerCapture() { return false; },
    getContext() {
      if (!ctx) ctx = createRecordingContext(el);
      return ctx;
    },
    _setViewportSize(w, h) {
      size.width = w;
      size.height = h;
    },
  };
  return el;
}

// Install minimal DOM/Canvas/ResizeObserver environment before importing browser modules
const resizeObservers = [];
globalThis.window = {
  devicePixelRatio: 1,
  innerWidth: 1280,
};
globalThis.document = {
  createElement(tag) {
    return makeMockElement(tag, { width: 2048, height: 1948 });
  },
};
globalThis.ResizeObserver = class {
  constructor(cb) {
    this.cb = cb;
    resizeObservers.push(this);
  }
  observe() {}
  disconnect() {}
  trigger() { this.cb(); }
};
globalThis.requestAnimationFrame = () => 1;

const { SatelliteMap } = await import('../web/map-engine.js');
const { CompareView } = await import('../web/compare-view.js');
const { buildFootprintLookup, formatFootprintSummary, getFootprintForSite } = await import('../web/footprint-utils.js');

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const imageryPath = path.join(root, 'handoff', 'map-data', 'imagery.json');
const imagery = fs.existsSync(imageryPath)
  ? JSON.parse(fs.readFileSync(imageryPath, 'utf8'))
  : {
      before: 'before.png',
      after: 'after.png',
      period_1: '2023-08-17',
      period_2: '2025-08-16',
      bounds: [[41.15883271, 69.3388641], [41.36119391, 69.6219328]],
    };
const footprintsGeojson = JSON.parse(
  fs.readFileSync(path.join(root, 'handoff', 'map-data', 'construction_site_footprints.geojson'), 'utf8'),
);
const lookup = buildFootprintLookup(footprintsGeojson);

const syntheticQueue = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [[[69.4792, 41.2804], [69.4832, 41.2804], [69.4832, 41.2836], [69.4792, 41.2836], [69.4792, 41.2804]]],
      },
      properties: {
        site_id: 'CHG-0008',
        priority_rank: 8,
        area_m2: 75900,
        lat: 41.282,
        lon: 69.481,
        change_type: 'earthworks',
        confidence: 'high',
        period_1: '2023-08-17',
        period_2: '2025-08-16',
        status: 'requires_review',
      },
    },
    {
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [[[69.45, 41.25], [69.452, 41.25], [69.452, 41.252], [69.45, 41.252], [69.45, 41.25]]],
      },
      properties: {
        site_id: 'CHG-0078',
        priority_rank: 78,
        area_m2: 6800,
        lat: 41.251,
        lon: 69.451,
        change_type: 'earthworks',
        confidence: 'high',
        period_1: '2023-08-17',
        period_2: '2025-08-16',
        status: 'requires_review',
      },
    },
    {
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [[[69.46, 41.26], [69.461, 41.26], [69.461, 41.261], [69.46, 41.261], [69.46, 41.26]]],
      },
      properties: {
        site_id: 'CHG-0216',
        priority_rank: 216,
        area_m2: 2400,
        lat: 41.2605,
        lon: 69.4605,
        change_type: 'other',
        confidence: 'medium',
        period_1: '2023-08-17',
        period_2: '2025-08-16',
        status: 'requires_review',
      },
    },
    {
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [[[69.47, 41.27], [69.471, 41.27], [69.471, 41.271], [69.47, 41.271], [69.47, 41.27]]],
      },
      properties: {
        site_id: 'CHG-0032',
        priority_rank: 32,
        area_m2: 3200,
        lat: 41.2705,
        lon: 69.4705,
        change_type: 'earthworks',
        confidence: 'medium',
        period_1: '2023-08-17',
        period_2: '2025-08-16',
        status: 'requires_review',
      },
    },
  ],
};

function createHarness(width = 1280, height = 720) {
  globalThis.window.innerWidth = width;
  const canvas = makeMockElement('canvas', { width, height });
  const mapStage = makeMockElement('section', { width, height });
  const mountEl = makeMockElement('div', { width, height });
  const map = new SatelliteMap(canvas);
  const compareView = new CompareView({ map, mapStage, mountEl });
  map.attachCompareExtension(compareView);

  const beforeImg = { id: 'beforeImg', naturalWidth: 2048, naturalHeight: 1948 };
  const afterImg = { id: 'afterImg', naturalWidth: 2048, naturalHeight: 1948 };
  map.setData({ imagery, beforeImg, afterImg, geojson: syntheticQueue });

  const selectWithFootprint = (siteId) => {
    const rec = getFootprintForSite(lookup, 'rule', siteId);
    const summary = formatFootprintSummary(rec);
    if (summary.hasContours) {
      map.setActiveFootprint({
        siteId,
        sourceLayer: 'rule',
        geom2023: summary.geom2023,
        geom2025: summary.geom2025,
        area2023: summary.area2023,
        area2025: summary.area2025,
      });
    } else {
      map.setActiveFootprint(null);
    }
    map.focusSite(siteId);
    compareView.onSiteChange(siteId);
    return summary;
  };

  const renderAndCollect = () => {
    const ctx = map.ctx;
    ctx.clearOps();
    map.render();
    return [...ctx.ops];
  };

  return { canvas, map, compareView, selectWithFootprint, renderAndCollect };
}

function strokesByColor(ops, color) {
  return ops.filter((op) => op.type === 'stroke' && op.strokeStyle === color);
}

function imagesById(ops, imgId) {
  return ops.filter((op) => op.type === 'drawImage' && op.imgId === imgId);
}

// 1. CHG-0008 in Before / After / Dual-View Compare across desktop (1280x720) and mobile (390x844)
for (const [label, vw, vh] of [['desktop', 1280, 720], ['mobile', 390, 844]]) {
  const h = createHarness(vw, vh);
  h.selectWithFootprint('CHG-0008');

  // Before (2023-08-17): cyan dashed only
  h.map.setMode('before');
  h.compareView.setActive(false);
  let ops = h.renderAndCollect();
  assert.equal(imagesById(ops, 'beforeImg').length, 1, `${label} Before draws beforeImg`);
  assert.equal(imagesById(ops, 'afterImg').length, 0);
  const before23 = strokesByColor(ops, COLOR_2023);
  assert.equal(before23.length, 1, `${label} Before draws 2023 cyan contour`);
  assert.deepEqual(before23[0].lineDash, [7, 4], `${label} Before uses dashed cyan`);
  assert.equal(strokesByColor(ops, COLOR_2025).length, 0, `${label} Before must not draw 2025 rose contour`);
  assert.equal(strokesByColor(ops, COLOR_SELECTED).length, 1, `${label} Before keeps selected candidate`);

  // After (2025-08-16): rose solid only
  h.map.setMode('after');
  ops = h.renderAndCollect();
  assert.equal(imagesById(ops, 'afterImg').length, 1, `${label} After draws afterImg`);
  assert.equal(imagesById(ops, 'beforeImg').length, 0);
  assert.equal(strokesByColor(ops, COLOR_2023).length, 0, `${label} After must not draw 2023 cyan contour`);
  const after25 = strokesByColor(ops, COLOR_2025);
  assert.equal(after25.length, 1, `${label} After draws 2025 rose contour`);
  assert.deepEqual(after25[0].lineDash, [], `${label} After uses solid rose`);
  assert.equal(strokesByColor(ops, COLOR_SELECTED).length, 1, `${label} After keeps selected candidate`);

  // Compare (CompareView): slider 10% (-80), 50% (0), 90% (+80) + pan + zoom + resize
  h.map.setMode('compare');
  h.compareView.setActive(true);
  for (const balance of [-80, 0, 80]) {
    h.compareView.setBalance(balance);
    h.map.panByPixels(27, -19);
    h.map.zoomBy(1.15);
    ops = h.renderAndCollect();

    const beforeImgs = imagesById(ops, 'beforeImg');
    const afterImgs = imagesById(ops, 'afterImg');
    assert.equal(beforeImgs.length, 1);
    assert.equal(afterImgs.length, 1);

    const s23 = strokesByColor(ops, COLOR_2023);
    const s25 = strokesByColor(ops, COLOR_2025);
    assert.equal(s23.length, 1, `${label} Compare balance=${balance} draws exactly 1 cyan contour`);
    assert.equal(s25.length, 1, `${label} Compare balance=${balance} draws exactly 1 rose contour`);
    assert.deepEqual(s23[0].clipRect, beforeImgs[0].clipRect, `${label} Compare 2023 clip matches beforeImg clip`);
    assert.deepEqual(s25[0].clipRect, afterImgs[0].clipRect, `${label} Compare 2025 clip matches afterImg clip`);
    assert.notDeepEqual(s23[0].clipRect, s25[0].clipRect);
    assert.equal(strokesByColor(ops, COLOR_SELECTED).length, 2, `${label} Compare keeps shared selected candidate in both panes`);
  }

  // Resize from desktop/mobile to another dimension and verify clip updates cleanly
  const newW = vw === 1280 ? 960 : 412;
  const newH = vh === 720 ? 640 : 780;
  globalThis.window.innerWidth = newW;
  h.canvas._setViewportSize(newW, newH);
  resizeObservers[resizeObservers.length - 1].trigger();
  ops = h.renderAndCollect();
  const expectedSplitX = Math.floor(newW / 2);
  assert.deepEqual(strokesByColor(ops, COLOR_2023)[0].clipRect, { x: 0, y: 0, w: expectedSplitX, h: newH });
  assert.deepEqual(strokesByColor(ops, COLOR_2025)[0].clipRect, { x: expectedSplitX, y: 0, w: newW - expectedSplitX, h: newH });
}

// 2. Built-in wipe/curtain Compare fallback (without compareExtension) at 10%, 50%, 90% + pan + zoom + resize
for (const [label, vw, vh] of [['desktop-wipe', 1280, 720], ['mobile-wipe', 390, 844]]) {
  const h = createHarness(vw, vh);
  h.map.attachCompareExtension(null);
  h.selectWithFootprint('CHG-0008');
  h.map.setMode('compare');

  for (const ratio of [0.1, 0.5, 0.9]) {
    h.map.setSplitRatio(ratio);
    h.map.panByPixels(-15, 11);
    h.map.zoomBy(1.1);
    const ops = h.renderAndCollect();
    const beforeImgs = imagesById(ops, 'beforeImg');
    const afterImgs = imagesById(ops, 'afterImg');
    const s23 = strokesByColor(ops, COLOR_2023);
    const s25 = strokesByColor(ops, COLOR_2025);
    assert.equal(s23.length, 1, `${label} ratio=${ratio} draws 2023 contour`);
    assert.equal(s25.length, 1, `${label} ratio=${ratio} draws 2025 contour`);
    assert.deepEqual(s23[0].clipRect, beforeImgs[0].clipRect, `${label} ratio=${ratio} 2023 clip matches beforeImg clip`);
    assert.deepEqual(s25[0].clipRect, afterImgs[0].clipRect, `${label} ratio=${ratio} 2025 clip matches afterImg clip`);
    assert.equal(strokesByColor(ops, COLOR_SELECTED).length, 1, `${label} ratio=${ratio} keeps shared selected candidate`);
  }
}

// 3. Hide/Show site contours preserves candidate layer and toggles date-bound contours cleanly
{
  const h = createHarness(1280, 720);
  h.selectWithFootprint('CHG-0008');
  h.map.setMode('compare');
  h.compareView.setActive(true);

  h.map.setFootprintVisible(false);
  let ops = h.renderAndCollect();
  assert.equal(strokesByColor(ops, COLOR_2023).length, 0, 'Hidden contours must suppress 2023 contour');
  assert.equal(strokesByColor(ops, COLOR_2025).length, 0, 'Hidden contours must suppress 2025 contour');
  assert.equal(strokesByColor(ops, COLOR_SELECTED).length, 2, 'Hidden contours must preserve selected candidate');

  h.map.setFootprintVisible(true);
  ops = h.renderAndCollect();
  assert.equal(strokesByColor(ops, COLOR_2023).length, 1);
  assert.equal(strokesByColor(ops, COLOR_2025).length, 1);
}

// 4. Unmapped (CHG-0078), 0-area (CHG-0216), and boundary-unclear (CHG-0032) sites draw zero site contours
{
  const h = createHarness(1280, 720);
  for (const sid of ['CHG-0078', 'CHG-0216', 'CHG-0032']) {
    const summary = h.selectWithFootprint(sid);
    assert.equal(summary.hasContours, false, `${sid} should report hasContours=false`);
    for (const mode of ['before', 'after', 'compare']) {
      h.map.setMode(mode);
      h.compareView.setActive(mode === 'compare');
      const ops = h.renderAndCollect();
      assert.equal(strokesByColor(ops, COLOR_2023).length, 0, `${sid} (${mode}) must draw 0 cyan contours`);
      assert.equal(strokesByColor(ops, COLOR_2025).length, 0, `${sid} (${mode}) must draw 0 rose contours`);
    }
  }
}

// 5. Partial single-date contour must NEVER leak onto the other date in Before, After, or Compare
{
  const h = createHarness(1280, 720);
  const poly = footprintsGeojson.features[0].geometry;
  h.map.focusSite('CHG-0008');

  // Only 2023 known, 2025 is 0 m2
  h.map.setActiveFootprint({
    siteId: 'CHG-0008',
    sourceLayer: 'rule',
    geom2023: poly,
    geom2025: poly, // even if mistakenly passed, area2025=0 must block it
    area2023: 37800,
    area2025: 0,
  });
  h.map.setMode('before');
  assert.equal(strokesByColor(h.renderAndCollect(), COLOR_2023).length, 1);
  assert.equal(strokesByColor(h.renderAndCollect(), COLOR_2025).length, 0);

  h.map.setMode('after');
  assert.equal(strokesByColor(h.renderAndCollect(), COLOR_2023).length, 0);
  assert.equal(strokesByColor(h.renderAndCollect(), COLOR_2025).length, 0);

  h.map.setMode('compare');
  h.compareView.setActive(true);
  const opsOnly23 = h.renderAndCollect();
  assert.equal(strokesByColor(opsOnly23, COLOR_2023).length, 1);
  assert.equal(strokesByColor(opsOnly23, COLOR_2025).length, 0);

  // Only 2025 known, 2023 is null
  h.map.setActiveFootprint({
    siteId: 'CHG-0008',
    sourceLayer: 'rule',
    geom2023: poly,
    geom2025: poly,
    area2023: null,
    area2025: 407300,
  });
  h.map.setMode('before');
  h.compareView.setActive(false);
  assert.equal(strokesByColor(h.renderAndCollect(), COLOR_2023).length, 0);
  assert.equal(strokesByColor(h.renderAndCollect(), COLOR_2025).length, 0);

  h.map.setMode('after');
  assert.equal(strokesByColor(h.renderAndCollect(), COLOR_2023).length, 0);
  assert.equal(strokesByColor(h.renderAndCollect(), COLOR_2025).length, 1);

  h.map.setMode('compare');
  h.compareView.setActive(true);
  const opsOnly25 = h.renderAndCollect();
  assert.equal(strokesByColor(opsOnly25, COLOR_2023).length, 0);
  assert.equal(strokesByColor(opsOnly25, COLOR_2025).length, 1);
}

console.log('PASS: date-bound contour rendering, clip parity, Hide/Show, zero/unmapped, and desktop/mobile compare tests passed.');
