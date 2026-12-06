/**
 * Offline Web Mercator Canvas map engine for YerDelta · New Tashkent.
 * Exact projection parity with EPSG:3857 PNGs & imagery.json bounds.
 */

import { getFootprintRenderSpecForDate, resolveFootprintDateSlot } from "./footprint-utils.js";

const DEG_TO_RAD = Math.PI / 180;
const EARTH_RADIUS_M = 6378137;
const AOI_CENTER_LAT = 41.26;

function mercX(lon) {
  return lon * DEG_TO_RAD;
}

function mercY(lat) {
  const rad = Math.max(-85, Math.min(85, lat)) * DEG_TO_RAD;
  return Math.log(Math.tan(Math.PI / 4 + rad / 2));
}

function invMercX(mx) {
  return mx / DEG_TO_RAD;
}

function invMercY(my) {
  return (2 * Math.atan(Math.exp(my)) - Math.PI / 2) / DEG_TO_RAD;
}

function pointInRing(u, v, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const xi = ring[i];
    const yi = ring[i + 1];
    const xj = ring[j];
    const yj = ring[j + 1];
    const intersects = (yi > v) !== (yj > v) && u < ((xj - xi) * (v - yi)) / (yj - yi + 1e-18) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function distToSegmentSq(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) {
    const ux = px - x1;
    const uy = py - y1;
    return ux * ux + uy * uy;
  }
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  const rx = px - projX;
  const ry = py - projY;
  return rx * rx + ry * ry;
}

export class SatelliteMap {
  constructor(canvas, callbacks = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d", { alpha: false });
    this.onSelect = callbacks.onSelect || (() => {});
    this.onHover = callbacks.onHover || (() => {});
    this.onViewChange = callbacks.onViewChange || (() => {});

    this.beforeImg = null;
    this.afterImg = null;
    this.imgW = 2048;
    this.imgH = 1948;

    this.bounds = null;
    this.mxWest = 0;
    this.mxEast = 1;
    this.mySouth = 0;
    this.myNorth = 1;

    this.sites = [];
    this.siteById = new Map();
    this.overlayCanvas = null;
    this.outlinesVisible = true;
    this.footprintVisible = true;
    this.activeFootprint = null;
    this.selectedId = null;
    this.hoveredId = null;

    this.mode = "after"; // "before" | "after" | "compare"
    this.splitRatio = 0.5;
    this.compareExtension = null;

    this.centerU = 0.5;
    this.centerV = 0.5;
    this.zoom = 1.0;
    this.minZoom = 0.7;
    this.maxZoom = 42.0;

    this.cssWidth = 800;
    this.cssHeight = 600;
    this.dpr = window.devicePixelRatio || 1;
    this.rafPending = false;

    this._pointers = new Map();
    this._panStart = null;
    this._pinchStart = null;
    this._dragMoved = false;

    this._bindEvents();
    this._observeResize();
  }

  setData({ imagery, beforeImg, afterImg, geojson }) {
    this.beforeImg = beforeImg;
    this.afterImg = afterImg;
    this.imgW = beforeImg.naturalWidth || 2048;
    this.imgH = beforeImg.naturalHeight || 1948;

    const [[south, west], [north, east]] = imagery.bounds;
    this.bounds = imagery.bounds;
    this.mxWest = mercX(west);
    this.mxEast = mercX(east);
    this.mySouth = mercY(south);
    this.myNorth = mercY(north);

    const initialLayer = this.prepareLayer(geojson);
    this.setActiveLayer(initialLayer);
    this.fitAll();
    return initialLayer;
  }

  prepareLayer(geojson) {
    const sites = geojson.features.map((feat) => this._prepareFeature(feat));
    const siteById = new Map(sites.map((s) => [s.id, s]));
    const overlayCanvas = this._buildOverlayCacheForSites(sites);
    return { sites, siteById, overlayCanvas };
  }

  buildOverlayForSites(sites) {
    return this._buildOverlayCacheForSites(sites || []);
  }

  setActiveLayer(layerData) {
    this.sites = layerData ? layerData.sites : [];
    this.siteById = layerData ? layerData.siteById : new Map();
    this.overlayCanvas = layerData ? layerData.overlayCanvas : null;
    this.hoveredId = null;
    if (this.selectedId && !this.siteById.has(this.selectedId)) {
      this.selectedId = null;
    }
    this.canvas.classList.remove("is-hovering-site");
    this.requestRender();
    this._emitView();
  }

  _buildOverlayCacheForSites(sites) {
    const off = document.createElement("canvas");
    off.width = this.imgW;
    off.height = this.imgH;
    const octx = off.getContext("2d");
    octx.lineJoin = "round";
    octx.fillStyle = "rgba(245, 158, 11, 0.24)";
    octx.strokeStyle = "rgba(245, 158, 11, 0.88)";
    octx.lineWidth = 2.4;

    for (const site of sites) {
      octx.beginPath();
      this._traceSitePath(octx, site, 0, 0, this.imgW, this.imgH);
      octx.fill("evenodd");
      octx.stroke();
    }
    return off;
  }

  _projectGeometry(geom) {
    if (!geom || !geom.coordinates || !this.bounds) return [];
    const rawPolys =
      geom.type === "Polygon" ? [geom.coordinates] : geom.type === "MultiPolygon" ? geom.coordinates : [];
    const dxSpan = this.mxEast - this.mxWest;
    const dySpan = this.myNorth - this.mySouth;
    const polygons = [];
    let minU = Infinity;
    let minV = Infinity;
    let maxU = -Infinity;
    let maxV = -Infinity;

    for (const polyRings of rawPolys) {
      const rings = [];
      for (const ring of polyRings) {
        const flat = new Float32Array(ring.length * 2);
        for (let i = 0; i < ring.length; i++) {
          const u = (mercX(ring[i][0]) - this.mxWest) / dxSpan;
          const v = (this.myNorth - mercY(ring[i][1])) / dySpan;
          flat[i * 2] = u;
          flat[i * 2 + 1] = v;
          if (u < minU) minU = u;
          if (u > maxU) maxU = u;
          if (v < minV) minV = v;
          if (v > maxV) maxV = v;
        }
        rings.push(flat);
      }
      polygons.push(rings);
    }
    return { polygons, bbox: { minU, minV, maxU, maxV } };
  }

  _prepareFeature(feat) {
    const geom = feat.geometry;
    const projected = this._projectGeometry(geom);
    const polygons = projected.polygons || [];
    const bbox = projected.bbox || { minU: 0, minV: 0, maxU: 0, maxV: 0 };

    const p = feat.properties;
    const dxSpan = this.mxEast - this.mxWest;
    const dySpan = this.myNorth - this.mySouth;
    const repU = (mercX(p.lon) - this.mxWest) / dxSpan;
    const repV = (this.myNorth - mercY(p.lat)) / dySpan;

    return {
      feature: feat,
      props: p,
      id: p.site_id,
      polygons,
      bbox,
      repU,
      repV,
    };
  }

  attachCompareExtension(extension) {
    this.compareExtension = extension || null;
  }

  _baseScale() {
    if (!this.cssWidth || !this.cssHeight) return 1;
    const pad = 0.94;
    return Math.min((this.cssWidth * pad) / this.imgW, (this.cssHeight * pad) / this.imgH);
  }

  _scale() {
    return this._baseScale() * this.zoom;
  }

  uvToScreen(u, v) {
    const s = this._scale();
    return {
      x: this.cssWidth / 2 + (u - this.centerU) * this.imgW * s,
      y: this.cssHeight / 2 + (v - this.centerV) * this.imgH * s,
    };
  }

  screenToUv(x, y) {
    if (this.mode === "compare" && this.compareExtension) {
      return this.compareExtension.screenToUv(this, x, y);
    }
    const s = this._scale();
    return {
      u: this.centerU + (x - this.cssWidth / 2) / (this.imgW * s),
      v: this.centerV + (y - this.cssHeight / 2) / (this.imgH * s),
    };
  }

  screenToLonLat(x, y) {
    if (!this.bounds) return null;
    const { u, v } = this.screenToUv(x, y);
    if (u < 0 || u > 1 || v < 0 || v > 1) return null;
    const mx = this.mxWest + u * (this.mxEast - this.mxWest);
    const my = this.myNorth - v * (this.myNorth - this.mySouth);
    return { lon: invMercX(mx), lat: invMercY(my) };
  }

  metersPerPixel(scale = this._scale()) {
    if (!this.bounds) return 10;
    const widthMeters = (this.mxEast - this.mxWest) * EARTH_RADIUS_M * Math.cos(AOI_CENTER_LAT * DEG_TO_RAD);
    const pixelWidthOnScreen = this.imgW * scale;
    return widthMeters / Math.max(pixelWidthOnScreen, 1);
  }

  fitAll() {
    this.centerU = 0.5;
    this.centerV = 0.5;
    this.zoom = 1.0;
    this.requestRender();
    this._emitView();
  }

  focusSite(siteId) {
    const site = this.siteById.get(siteId) || this.sites.find((s) => s.id === siteId);
    if (!site) return null;
    this.selectedId = site.id;

    let { minU, minV, maxU, maxV } = site.bbox;
    if (this.activeFootprint && this.activeFootprint.siteId === site.id && this.activeFootprint.bbox) {
      const fb = this.activeFootprint.bbox;
      if (Number.isFinite(fb.minU)) {
        minU = Math.min(minU, fb.minU);
        minV = Math.min(minV, fb.minV);
        maxU = Math.max(maxU, fb.maxU);
        maxV = Math.max(maxV, fb.maxV);
      }
    }
    this.centerU = (minU + maxU) / 2;
    this.centerV = (minV + maxV) / 2;

    const spanU = Math.max(maxU - minU, 0.004);
    const spanV = Math.max(maxV - minV, 0.004);
    const base = this._baseScale();
    const hasWideFootprint =
      this.activeFootprint && this.activeFootprint.siteId === site.id && this.activeFootprint.bbox;
    const frac = hasWideFootprint ? 0.24 : 0.15;
    const targetScaleU = (this.cssWidth * frac) / (spanU * this.imgW);
    const targetScaleV = (this.cssHeight * frac) / (spanV * this.imgH);
    const desiredZoom = Math.min(targetScaleU, targetScaleV) / Math.max(base, 1e-6);
    this.zoom = Math.max(3.6, Math.min(9.5, desiredZoom));

    this.requestRender();
    this._emitView();
    return site;
  }

  setOutlinesVisible(visible) {
    this.outlinesVisible = Boolean(visible);
    this.requestRender();
  }

  setFootprintVisible(visible) {
    this.footprintVisible = Boolean(visible);
    this.requestRender();
  }

  setActiveFootprint(spec) {
    const allow23 =
      spec &&
      spec.geom2023 &&
      (spec.area2023 === undefined ||
        (typeof spec.area2023 === "number" && Number.isFinite(spec.area2023) && spec.area2023 > 0));
    const allow25 =
      spec &&
      spec.geom2025 &&
      (spec.area2025 === undefined ||
        (typeof spec.area2025 === "number" && Number.isFinite(spec.area2025) && spec.area2025 > 0));
    if (!spec || (!allow23 && !allow25)) {
      this.activeFootprint = null;
      this.requestRender();
      return;
    }
    const p23 = allow23 ? this._projectGeometry(spec.geom2023) : null;
    const p25 = allow25 ? this._projectGeometry(spec.geom2025) : null;
    const polys2023 = p23 && p23.polygons ? p23.polygons : [];
    const polys2025 = p25 && p25.polygons ? p25.polygons : [];
    if (!polys2023.length && !polys2025.length) {
      this.activeFootprint = null;
      this.requestRender();
      return;
    }
    let minU = Infinity;
    let minV = Infinity;
    let maxU = -Infinity;
    let maxV = -Infinity;
    for (const part of [p23, p25]) {
      if (part && part.polygons && part.polygons.length && Number.isFinite(part.bbox.minU)) {
        minU = Math.min(minU, part.bbox.minU);
        minV = Math.min(minV, part.bbox.minV);
        maxU = Math.max(maxU, part.bbox.maxU);
        maxV = Math.max(maxV, part.bbox.maxV);
      }
    }
    this.activeFootprint = {
      siteId: spec.siteId,
      sourceLayer: spec.sourceLayer,
      polys2023,
      polys2025,
      bbox: Number.isFinite(minU) ? { minU, minV, maxU, maxV } : null,
    };
    this.requestRender();
  }

  setSelected(siteId) {
    this.selectedId = siteId;
    this.requestRender();
  }

  centerOnSite(siteId) {
    const site = this.siteById.get(siteId) || this.sites.find((s) => s.id === siteId);
    if (!site) return null;
    this.selectedId = site.id;
    const { minU, minV, maxU, maxV } = site.bbox;
    this.centerU = (minU + maxU) / 2;
    this.centerV = (minV + maxV) / 2;
    this.requestRender();
    this._emitView();
    return site;
  }

  setMode(mode) {
    // Preserve exact zoom and centerU/centerV so switching dates never jumps.
    this.mode = mode;
    this.requestRender();
    this._emitView();
  }

  setSplitRatio(ratio) {
    this.splitRatio = Math.max(0.02, Math.min(0.98, ratio));
    this.requestRender();
  }

  zoomBy(factor, anchorX = null, anchorY = null) {
    const nextZoom = Math.max(this.minZoom, Math.min(this.maxZoom, this.zoom * factor));
    if (Math.abs(nextZoom - this.zoom) < 1e-5) return;

    if (anchorX === null || anchorY === null) {
      this.zoom = nextZoom;
      this._clampPan();
      this.requestRender();
      this._emitView();
      return;
    }

    const cmp = this.mode === "compare" ? this.compareExtension : null;
    const pane = cmp ? cmp.getPaneAt(this, anchorX, anchorY) : null;
    const paneFactor = pane ? pane.factor : 1;
    const cx = pane ? pane.cx : this.cssWidth / 2;
    const cy = pane ? pane.cy : this.cssHeight / 2;
    const prevS = pane ? pane.scale : this._scale();
    const beforeU = this.centerU + (anchorX - cx) / (this.imgW * prevS);
    const beforeV = this.centerV + (anchorY - cy) / (this.imgH * prevS);

    this.zoom = nextZoom;
    const nextS = this._baseScale() * this.zoom * paneFactor;
    this.centerU = beforeU - (anchorX - cx) / (this.imgW * nextS);
    this.centerV = beforeV - (anchorY - cy) / (this.imgH * nextS);
    this._clampPan();
    this.requestRender();
    this._emitView();
  }

  panByPixels(dx, dy) {
    const s = this._scale();
    this.centerU -= dx / (this.imgW * s);
    this.centerV -= dy / (this.imgH * s);
    this._clampPan();
    this.requestRender();
    this._emitView();
  }

  _clampPan() {
    this.centerU = Math.max(-0.15, Math.min(1.15, this.centerU));
    this.centerV = Math.max(-0.15, Math.min(1.15, this.centerV));
  }

  _emitView() {
    this.onViewChange({
      zoom: this.zoom,
      metersPerPixel: this.metersPerPixel(),
    });
  }

  hitTest(x, y) {
    if (!this.sites.length) return null;
    const cmp = this.mode === "compare" ? this.compareExtension : null;
    const pane = cmp ? cmp.getPaneAt(this, x, y) : null;
    const { u, v } = pane ? cmp.screenToUv(this, x, y) : this.screenToUv(x, y);
    const s = pane ? pane.scale : this._scale();
    const tolU = 9 / (this.imgW * s);
    const tolV = 9 / (this.imgH * s);

    // Check selected site first if clicked near it, otherwise iterate smallest-area/top-ranked matches
    const candidates = [];
    for (const site of this.sites) {
      const b = site.bbox;
      if (u >= b.minU - tolU && u <= b.maxU + tolU && v >= b.minV - tolV && v <= b.maxV + tolV) {
        candidates.push(site);
      }
    }
    if (!candidates.length) return null;

    // 1. Exact point-in-polygon match (smallest area wins if nested)
    candidates.sort((a, b) => a.props.area_m2 - b.props.area_m2);
    for (const site of candidates) {
      for (const rings of site.polygons) {
        if (pointInRing(u, v, rings[0])) {
          let inHole = false;
          for (let h = 1; h < rings.length; h++) {
            if (pointInRing(u, v, rings[h])) {
              inHole = true;
              break;
            }
          }
          if (!inHole) return site;
        }
      }
    }

    // 2. Fallback: edge proximity within 8 CSS px for small polygons at low zoom
    const tolPxSq = 64;
    let best = null;
    let bestDistSq = tolPxSq;
    for (const site of candidates) {
      for (const rings of site.polygons) {
        const outer = rings[0];
        for (let i = 0; i < outer.length - 2; i += 2) {
          const p1 = pane ? cmp.uvToScreenInPane(this, pane, outer[i], outer[i + 1]) : this.uvToScreen(outer[i], outer[i + 1]);
          const p2 = pane ? cmp.uvToScreenInPane(this, pane, outer[i + 2], outer[i + 3]) : this.uvToScreen(outer[i + 2], outer[i + 3]);
          const dSq = distToSegmentSq(x, y, p1.x, p1.y, p2.x, p2.y);
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            best = site;
          }
        }
      }
    }
    return best;
  }

  requestRender() {
    if (this.rafPending) return;
    this.rafPending = true;
    requestAnimationFrame(() => {
      this.rafPending = false;
      this.render();
    });
  }

  render() {
    const ctx = this.ctx;
    const cw = this.cssWidth;
    const ch = this.cssHeight;
    if (!cw || !ch) return;

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = "#0b111b";
    ctx.fillRect(0, 0, cw, ch);

    if (!this.beforeImg || !this.afterImg) return;

    if (this.mode === "compare" && this.compareExtension) {
      this.compareExtension.render(this, ctx);
      return;
    }

    const s = this._scale();
    const dw = this.imgW * s;
    const dh = this.imgH * s;
    const dx = cw / 2 - this.centerU * dw;
    const dy = ch / 2 - this.centerV * dh;

    ctx.imageSmoothingEnabled = this.zoom < 4.5;

    const tl = this.screenToUv(0, 0);
    const br = this.screenToUv(cw, ch);
    const view = {
      dx,
      dy,
      dw,
      dh,
      zoom: this.zoom,
      vMinU: tl.u,
      vMaxU: br.u,
      vMinV: tl.v,
      vMaxV: br.v,
    };

    if (this.mode === "before") {
      ctx.drawImage(this.beforeImg, dx, dy, dw, dh);
      this.drawOverlaysForView(ctx, { ...view, footprintDate: "before" });
    } else if (this.mode === "after") {
      ctx.drawImage(this.afterImg, dx, dy, dw, dh);
      this.drawOverlaysForView(ctx, { ...view, footprintDate: "after" });
    } else {
      const splitX = Math.max(0, Math.min(cw, Math.round(cw * this.splitRatio)));
      if (splitX > 0) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, splitX, ch);
        ctx.clip();
        ctx.drawImage(this.beforeImg, dx, dy, dw, dh);
        ctx.restore();
      }

      if (splitX < cw) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(splitX, 0, cw - splitX, ch);
        ctx.clip();
        ctx.drawImage(this.afterImg, dx, dy, dw, dh);
        ctx.restore();
      }

      this.drawCandidateOverlays(ctx, view);

      if (splitX > 0) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, splitX, ch);
        ctx.clip();
        this.drawFootprintContoursForDate(ctx, view, "before");
        ctx.restore();
      }

      if (splitX < cw) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(splitX, 0, cw - splitX, ch);
        ctx.clip();
        this.drawFootprintContoursForDate(ctx, view, "after");
        ctx.restore();
      }
    }
  }

  drawOverlaysForView(ctx, view) {
    this.drawCandidateOverlays(ctx, view);
    const slot = resolveFootprintDateSlot(view.footprintDate, this.mode);
    if (slot) {
      this.drawFootprintContoursForDate(ctx, view, slot);
    }
  }

  drawCandidateOverlays(ctx, { dx, dy, dw, dh, zoom, vMinU, vMaxU, vMinV, vMaxV }) {
    if (!this.outlinesVisible) return;
    // Draw non-selected polygons: blit cached offscreen overlay at overview/mid zoom,
    // or draw viewport-culled per-site vectors when zoomed in.
    let selectedSite = this.selectedId ? this.siteById.get(this.selectedId) || null : null;
    let hoveredSite =
      this.hoveredId && this.hoveredId !== this.selectedId
        ? this.siteById.get(this.hoveredId) || null
        : null;

    if (zoom < 3.5 && this.overlayCanvas) {
      ctx.drawImage(this.overlayCanvas, dx, dy, dw, dh);
    } else {
      ctx.lineJoin = "round";
      ctx.strokeStyle = "rgba(245, 158, 11, 0.92)";
      ctx.fillStyle = "rgba(245, 158, 11, 0.22)";
      ctx.lineWidth = zoom >= 6 ? 1.8 : 1.35;

      for (const site of this.sites) {
        if (site.id === this.selectedId || site.id === this.hoveredId) continue;
        const b = site.bbox;
        if (b.maxU < vMinU || b.minU > vMaxU || b.maxV < vMinV || b.minV > vMaxV) continue;
        ctx.beginPath();
        this._traceSitePath(ctx, site, dx, dy, dw, dh);
        ctx.fill("evenodd");
        ctx.stroke();
      }
    }

    // Draw hovered site highlight
    if (hoveredSite) {
      ctx.save();
      ctx.beginPath();
      this._traceSitePath(ctx, hoveredSite, dx, dy, dw, dh);
      ctx.fillStyle = "rgba(251, 191, 36, 0.36)";
      ctx.strokeStyle = "#fde68a";
      ctx.lineWidth = 2.2;
      ctx.fill("evenodd");
      ctx.stroke();
      ctx.restore();
    }

    // Draw selected site in bright Teal
    if (selectedSite) {
      ctx.save();
      ctx.beginPath();
      this._traceSitePath(ctx, selectedSite, dx, dy, dw, dh);
      ctx.fillStyle = "rgba(45, 212, 191, 0.28)";
      ctx.strokeStyle = "#2dd4bf";
      ctx.lineWidth = 2.6;
      ctx.fill("evenodd");
      ctx.stroke();

      // Subtle center marker at low zoom so selected small sites remain immediately visible
      if (zoom < 5.0) {
        const px = dx + selectedSite.repU * dw;
        const py = dy + selectedSite.repV * dh;
        ctx.beginPath();
        ctx.arc(px, py, 6, 0, Math.PI * 2);
        ctx.fillStyle = "#2dd4bf";
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = "#0b111b";
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  drawFootprintContoursForDate(ctx, { dx, dy, dw, dh }, footprintDate) {
    // Draw date-matched manual/visual site footprint contour ONLY for exact matching selected site
    const fp = this.activeFootprint;
    if (!this.footprintVisible || !fp || !this.selectedId || fp.siteId !== this.selectedId) return;
    const spec = getFootprintRenderSpecForDate(fp, footprintDate);
    if (!spec) return;

    ctx.save();
    ctx.beginPath();
    this._tracePolygonsPath(ctx, spec.polygons, dx, dy, dw, dh);
    ctx.fillStyle = spec.fillStyle;
    ctx.strokeStyle = spec.strokeStyle;
    ctx.lineWidth = spec.lineWidth;
    ctx.setLineDash(spec.lineDash);
    ctx.fill("evenodd");
    ctx.stroke();
    ctx.restore();
  }

  _tracePolygonsPath(ctx, polygons, dx, dy, dw, dh) {
    for (const rings of polygons) {
      for (const ring of rings) {
        if (ring.length < 4) continue;
        ctx.moveTo(dx + ring[0] * dw, dy + ring[1] * dh);
        for (let i = 2; i < ring.length; i += 2) {
          ctx.lineTo(dx + ring[i] * dw, dy + ring[i + 1] * dh);
        }
        ctx.closePath();
      }
    }
  }

  _traceSitePath(ctx, site, dx, dy, dw, dh) {
    this._tracePolygonsPath(ctx, site.polygons, dx, dy, dw, dh);
  }

  _observeResize() {
    const syncSize = () => {
      const rect = this.canvas.getBoundingClientRect();
      this.cssWidth = Math.max(1, Math.round(rect.width));
      this.cssHeight = Math.max(1, Math.round(rect.height));
      this.dpr = window.devicePixelRatio || 1;
      this.canvas.width = Math.round(this.cssWidth * this.dpr);
      this.canvas.height = Math.round(this.cssHeight * this.dpr);
      this.requestRender();
      this._emitView();
    };
    const ro = new ResizeObserver(syncSize);
    ro.observe(this.canvas);
    syncSize();
  }

  _bindEvents() {
    const c = this.canvas;

    c.addEventListener("pointerdown", (e) => {
      c.setPointerCapture(e.pointerId);
      this._pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this._dragMoved = false;

      const rect = c.getBoundingClientRect();
      const cmp = this.mode === "compare" ? this.compareExtension : null;

      if (this._pointers.size === 1) {
        const pane = cmp ? cmp.getPaneAt(this, e.clientX - rect.left, e.clientY - rect.top) : null;
        this._panStart = {
          x: e.clientX,
          y: e.clientY,
          centerU: this.centerU,
          centerV: this.centerV,
          scale: pane ? pane.scale : this._scale(),
        };
        this._pinchStart = null;
        c.classList.add("is-panning");
      } else if (this._pointers.size === 2) {
        const pts = [...this._pointers.values()];
        const midX = (pts[0].x + pts[1].x) / 2;
        const midY = (pts[0].y + pts[1].y) / 2;
        const pane = cmp ? cmp.getPaneAt(this, midX - rect.left, midY - rect.top) : null;
        this._pinchStart = {
          dist: Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y),
          zoom: this.zoom,
          midX,
          midY,
          factor: pane ? pane.factor : 1,
          cx: pane ? pane.cx : this.cssWidth / 2,
          cy: pane ? pane.cy : this.cssHeight / 2,
        };
        this._panStart = null;
      }
    });

    c.addEventListener("pointermove", (e) => {
      const rect = c.getBoundingClientRect();
      const localX = e.clientX - rect.left;
      const localY = e.clientY - rect.top;

      if (this._pointers.has(e.pointerId)) {
        this._pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

        if (this._pointers.size === 1 && this._panStart) {
          const dx = e.clientX - this._panStart.x;
          const dy = e.clientY - this._panStart.y;
          if (Math.hypot(dx, dy) > 4) this._dragMoved = true;
          const s = this._panStart.scale || this._scale();
          this.centerU = this._panStart.centerU - dx / (this.imgW * s);
          this.centerV = this._panStart.centerV - dy / (this.imgH * s);
          this._clampPan();
          this.requestRender();
          this._emitView();
          return;
        }

        if (this._pointers.size === 2 && this._pinchStart) {
          this._dragMoved = true;
          const pts = [...this._pointers.values()];
          const dist = Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
          const ratio = dist / Math.max(10, this._pinchStart.dist);
          const anchorX = this._pinchStart.midX - rect.left;
          const anchorY = this._pinchStart.midY - rect.top;
          const f = this._pinchStart.factor || 1;
          const cx = this._pinchStart.cx ?? this.cssWidth / 2;
          const cy = this._pinchStart.cy ?? this.cssHeight / 2;
          const prevS = this._baseScale() * this.zoom * f;
          const beforeU = this.centerU + (anchorX - cx) / (this.imgW * prevS);
          const beforeV = this.centerV + (anchorY - cy) / (this.imgH * prevS);
          this.zoom = Math.max(this.minZoom, Math.min(this.maxZoom, this._pinchStart.zoom * ratio));
          const s = this._baseScale() * this.zoom * f;
          this.centerU = beforeU - (anchorX - cx) / (this.imgW * s);
          this.centerV = beforeV - (anchorY - cy) / (this.imgH * s);
          this._clampPan();
          this.requestRender();
          this._emitView();
          return;
        }
      }

      const hit = this.hitTest(localX, localY);
      const nextHover = hit ? hit.id : null;
      if (nextHover !== this.hoveredId) {
        this.hoveredId = nextHover;
        c.classList.toggle("is-hovering-site", Boolean(hit));
        this.requestRender();
      }
      this.onHover({
        site: hit,
        x: localX,
        y: localY,
        lonLat: this.screenToLonLat(localX, localY),
      });
    });

    const endPointer = (e) => {
      const wasSingleClick = this._pointers.size === 1 && !this._dragMoved && e.type === "pointerup";
      this._pointers.delete(e.pointerId);
      if (c.hasPointerCapture(e.pointerId)) {
        c.releasePointerCapture(e.pointerId);
      }
      if (this._pointers.size === 0) {
        this._panStart = null;
        this._pinchStart = null;
        c.classList.remove("is-panning");
      }
      if (wasSingleClick) {
        const rect = c.getBoundingClientRect();
        const hit = this.hitTest(e.clientX - rect.left, e.clientY - rect.top);
        if (hit) {
          this.setSelected(hit.id);
          this.onSelect(hit);
        }
      }
    };

    c.addEventListener("pointerup", endPointer);
    c.addEventListener("pointercancel", endPointer);
    c.addEventListener("pointerleave", () => {
      if (this.hoveredId !== null) {
        this.hoveredId = null;
        c.classList.remove("is-hovering-site");
        this.requestRender();
      }
      this.onHover({ site: null, x: 0, y: 0, lonLat: null });
    });

    c.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const rect = c.getBoundingClientRect();
        const factor = e.deltaY < 0 ? 1.22 : 1 / 1.22;
        this.zoomBy(factor, e.clientX - rect.left, e.clientY - rect.top);
      },
      { passive: false }
    );

    c.addEventListener("keydown", (e) => {
      const step = 48;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        this.panByPixels(step, 0);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        this.panByPixels(-step, 0);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        this.panByPixels(0, step);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        this.panByPixels(0, -step);
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        this.zoomBy(1.3);
      } else if (e.key === "-" || e.key === "_") {
        e.preventDefault();
        this.zoomBy(1 / 1.3);
      } else if (e.key === "0") {
        e.preventDefault();
        this.fitAll();
      }
    });
  }
}
