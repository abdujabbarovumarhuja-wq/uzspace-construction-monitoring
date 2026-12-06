/**
 * Standalone dual-view differential zoom comparison module for YerDelta.
 * Left pane: 2023 (before) · Right pane: 2025 (after).
 * Shared geographic center & selected polygon; slider differentially zooms one pane
 * around the shared center while keeping the other pane at base scale.
 */

export const BALANCE_MIN = -100;
export const BALANCE_MAX = 100;
export const MAX_ZOOM_BOOST = 3.0;

const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const SCALE_CANDIDATES_M = [10, 20, 25, 50, 100, 200, 500, 1000, 2000, 5000, 10000];

export function clampBalance(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(BALANCE_MIN, Math.min(BALANCE_MAX, Math.round(n)));
}

export function computeCompareFactors(balance) {
  const b = clampBalance(balance);
  if (b < 0) {
    return {
      balance: b,
      leftFactor: 1,
      rightFactor: Math.pow(MAX_ZOOM_BOOST, Math.abs(b) / 100),
    };
  }
  if (b > 0) {
    return {
      balance: b,
      leftFactor: Math.pow(MAX_ZOOM_BOOST, b / 100),
      rightFactor: 1,
    };
  }
  return { balance: 0, leftFactor: 1, rightFactor: 1 };
}

export function formatImageryDate(isoDate, fallback = "") {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || "").trim());
  if (!match) return fallback;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return fallback;
  return `${MONTHS_SHORT[month - 1]} ${day}, ${year}`;
}

export function computeScaleBarSpec(metersPerPixel, minPx = 22, maxPx = 68) {
  const safeMpp = Math.max(metersPerPixel || 1, 1e-4);
  let bestMeters = SCALE_CANDIDATES_M[SCALE_CANDIDATES_M.length - 1];
  for (const meters of SCALE_CANDIDATES_M) {
    const px = meters / safeMpp;
    if (px >= minPx && px <= maxPx) {
      bestMeters = meters;
      break;
    }
    if (px < minPx) {
      bestMeters = meters;
    }
  }
  const pxWidth = Math.max(18, Math.min(maxPx + 8, Math.round(bestMeters / safeMpp)));
  const label = bestMeters >= 1000 ? `${bestMeters / 1000} km` : `${bestMeters} m`;
  return { meters: bestMeters, pxWidth, label };
}

function createPaneBadge(side, prefixText, defaultDateText) {
  const badge = document.createElement("div");
  badge.className = `compare-pane-badge compare-pane-badge-${side}`;
  badge.dataset.pane = side;

  const dateRow = document.createElement("div");
  dateRow.className = "compare-badge-top";

  const dateEl = document.createElement("span");
  dateEl.className = "compare-badge-date";
  const prefixEl = document.createElement("span");
  prefixEl.className = "compare-date-prefix";
  prefixEl.textContent = prefixText;
  const dateValueEl = document.createElement("span");
  dateValueEl.className = "compare-date-value";
  dateValueEl.textContent = defaultDateText;
  dateEl.append(prefixEl, dateValueEl);

  const factorEl = document.createElement("span");
  factorEl.className = "compare-factor-pill mono";
  factorEl.textContent = "1.0×";

  dateRow.append(dateEl, factorEl);

  const scaleRow = document.createElement("div");
  scaleRow.className = "compare-badge-scale";

  const barWrap = document.createElement("span");
  barWrap.className = "compare-scale-item";
  const barEl = document.createElement("span");
  barEl.className = "compare-scale-line";
  barEl.setAttribute("aria-hidden", "true");
  const distEl = document.createElement("span");
  distEl.className = "compare-scale-label mono";
  distEl.textContent = "—";
  barWrap.append(barEl, distEl);

  const mppEl = document.createElement("span");
  mppEl.className = "compare-mpp mono";
  mppEl.textContent = "— m/px";

  scaleRow.append(barWrap, mppEl);
  badge.append(dateRow, scaleRow);

  return { badge, dateValueEl, factorEl, barEl, distEl, mppEl };
}

export class CompareView {
  constructor({ map, mapStage, mountEl }) {
    this.map = map;
    this.mapStage = mapStage;
    this.mountEl = mountEl;

    this.active = false;
    this.balance = 0;
    this.leftFactor = 1;
    this.rightFactor = 1;
    this.lastSiteId = null;

    this.leftDateLabel = "Aug 17, 2023";
    this.rightDateLabel = "Aug 16, 2025";

    this._buildDom();
    this._bindEvents();
    this.setBalance(0);
    this.setActive(false);
  }

  _buildDom() {
    this.mountEl.replaceChildren();

    this.dividerEl = document.createElement("div");
    this.dividerEl.className = "compare-center-divider";
    this.dividerEl.setAttribute("aria-hidden", "true");

    this.leftUi = createPaneBadge("left", "Before · ", this.leftDateLabel);
    this.rightUi = createPaneBadge("right", "After · ", this.rightDateLabel);

    this.dockEl = document.createElement("div");
    this.dockEl.className = "compare-dock";
    this.dockEl.setAttribute("role", "region");
    this.dockEl.setAttribute("aria-label", "Dual-view zoom comparison controls");

    const topRow = document.createElement("div");
    topRow.className = "compare-dock-top";

    this.statusEl = document.createElement("span");
    this.statusEl.className = "compare-status mono";
    this.statusEl.setAttribute("aria-live", "polite");
    this.statusEl.textContent = "Same scale · 1:1";

    this.resetBtn = document.createElement("button");
    this.resetBtn.type = "button";
    this.resetBtn.id = "btn-compare-reset";
    this.resetBtn.className = "compare-reset-btn";
    this.resetBtn.textContent = "Same scale";
    this.resetBtn.setAttribute("aria-label", "Same scale — reset comparison");
    this.resetBtn.title = "Reset comparison to same scale (1:1)";

    topRow.append(this.statusEl, this.resetBtn);

    const sliderRow = document.createElement("div");
    sliderRow.className = "compare-slider-row";

    const leftHint = document.createElement("span");
    leftHint.className = "compare-end-label compare-end-left mono";
    leftHint.textContent = "2025 +";
    leftHint.title = "Move left to zoom 2025 imagery";

    const trackWrap = document.createElement("div");
    trackWrap.className = "compare-track-wrap";

    const centerTick = document.createElement("span");
    centerTick.className = "compare-center-tick";
    centerTick.setAttribute("aria-hidden", "true");

    this.sliderEl = document.createElement("input");
    this.sliderEl.id = "compare-zoom-slider";
    this.sliderEl.className = "compare-zoom-slider";
    this.sliderEl.type = "range";
    this.sliderEl.min = String(BALANCE_MIN);
    this.sliderEl.max = String(BALANCE_MAX);
    this.sliderEl.step = "1";
    this.sliderEl.value = "0";
    this.sliderEl.setAttribute(
      "aria-label",
      "Differential imagery zoom balance: center is same scale, left zooms 2025, right zooms 2023"
    );

    trackWrap.append(centerTick, this.sliderEl);

    const rightHint = document.createElement("span");
    rightHint.className = "compare-end-label compare-end-right mono";
    rightHint.textContent = "2023 +";
    rightHint.title = "Move right to zoom 2023 imagery";

    sliderRow.append(leftHint, trackWrap, rightHint);
    this.dockEl.append(topRow, sliderRow);

    this.mountEl.append(
      this.dividerEl,
      this.leftUi.badge,
      this.rightUi.badge,
      this.dockEl
    );
  }

  _bindEvents() {
    // Stop propagation so pointer/touch interactions in the dock never pan the underlying map.
    const stopMapDrag = (e) => {
      e.stopPropagation();
    };
    this.dockEl.addEventListener("pointerdown", stopMapDrag);
    this.dockEl.addEventListener("touchstart", stopMapDrag, { passive: true });
    this.dockEl.addEventListener("wheel", (e) => e.stopPropagation(), { passive: true });

    this.sliderEl.addEventListener("input", () => {
      this.setBalance(Number(this.sliderEl.value));
    });

    this.sliderEl.addEventListener("dblclick", () => {
      this.resetComparison();
    });

    this.sliderEl.addEventListener("keydown", (e) => {
      let handled = false;
      let next = this.balance;
      if (e.key === "ArrowLeft" && e.shiftKey) {
        next = this.balance - 10;
        handled = true;
      } else if (e.key === "ArrowRight" && e.shiftKey) {
        next = this.balance + 10;
        handled = true;
      } else if (e.key === "PageDown") {
        next = this.balance - 20;
        handled = true;
      } else if (e.key === "PageUp") {
        next = this.balance + 20;
        handled = true;
      } else if (e.key === "0" || e.key === "r" || e.key === "R") {
        next = 0;
        handled = true;
      }
      if (handled) {
        e.preventDefault();
        e.stopPropagation();
        this.setBalance(next);
      }
    });

    this.resetBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.resetComparison();
    });
  }

  setDates(period1, period2) {
    this.leftDateLabel = formatImageryDate(period1, this.leftDateLabel);
    this.rightDateLabel = formatImageryDate(period2, this.rightDateLabel);
    this.leftUi.dateValueEl.textContent = this.leftDateLabel;
    this.rightUi.dateValueEl.textContent = this.rightDateLabel;
  }

  setActive(active) {
    this.active = Boolean(active);
    this.mountEl.hidden = !this.active;
    if (this.mapStage) {
      this.mapStage.classList.toggle("is-compare-mode", this.active);
    }
    if (this.active) {
      this.syncView();
    }
  }

  setBalance(value) {
    const { balance, leftFactor, rightFactor } = computeCompareFactors(value);
    this.balance = balance;
    this.leftFactor = leftFactor;
    this.rightFactor = rightFactor;

    this.sliderEl.value = String(balance);
    this._updateDockStatus();
    this.syncView();

    if (this.active) {
      this.map.requestRender();
    }
  }

  resetComparison() {
    this.setBalance(0);
  }

  onSiteChange(siteId) {
    if (!siteId) {
      this.lastSiteId = null;
      return;
    }
    if (siteId !== this.lastSiteId) {
      this.lastSiteId = siteId;
      this.resetComparison();
    } else if (this.active) {
      this.syncView();
    }
  }

  getPanes(map = this.map) {
    const cw = Math.max(1, map.cssWidth || 1);
    const ch = Math.max(1, map.cssHeight || 1);
    const splitX = Math.floor(cw / 2);
    const rightW = Math.max(1, cw - splitX);
    const baseScale = map._baseScale();

    const leftScale = baseScale * map.zoom * this.leftFactor;
    const rightScale = baseScale * map.zoom * this.rightFactor;

    return {
      splitX,
      left: {
        id: "left",
        x: 0,
        y: 0,
        w: splitX,
        h: ch,
        cx: splitX / 2,
        cy: ch / 2,
        factor: this.leftFactor,
        zoom: map.zoom * this.leftFactor,
        scale: leftScale,
      },
      right: {
        id: "right",
        x: splitX,
        y: 0,
        w: rightW,
        h: ch,
        cx: splitX + rightW / 2,
        cy: ch / 2,
        factor: this.rightFactor,
        zoom: map.zoom * this.rightFactor,
        scale: rightScale,
      },
    };
  }

  getPaneAt(map, x, _y) {
    const panes = this.getPanes(map);
    return x < panes.splitX ? panes.left : panes.right;
  }

  screenToUv(map, x, y) {
    const pane = this.getPaneAt(map, x, y);
    return {
      u: map.centerU + (x - pane.cx) / (map.imgW * pane.scale),
      v: map.centerV + (y - pane.cy) / (map.imgH * pane.scale),
    };
  }

  uvToScreenInPane(map, pane, u, v) {
    return {
      x: pane.cx + (u - map.centerU) * map.imgW * pane.scale,
      y: pane.cy + (v - map.centerV) * map.imgH * pane.scale,
    };
  }

  render(map, ctx) {
    const panes = this.getPanes(map);
    const list = [panes.left, panes.right];

    for (const pane of list) {
      const img = pane.id === "left" ? map.beforeImg : map.afterImg;
      const dw = map.imgW * pane.scale;
      const dh = map.imgH * pane.scale;
      const dx = pane.cx - map.centerU * dw;
      const dy = pane.cy - map.centerV * dh;

      ctx.save();
      ctx.beginPath();
      ctx.rect(pane.x, pane.y, pane.w, pane.h);
      ctx.clip();

      ctx.imageSmoothingEnabled = pane.zoom < 4.5;
      ctx.drawImage(img, dx, dy, dw, dh);

      const vMinU = map.centerU + (pane.x - pane.cx) / dw;
      const vMaxU = map.centerU + (pane.x + pane.w - pane.cx) / dw;
      const vMinV = map.centerV + (pane.y - pane.cy) / dh;
      const vMaxV = map.centerV + (pane.y + pane.h - pane.cy) / dh;

      const footprintDate = pane.id === "left" ? "before" : "after";
      map.drawOverlaysForView(ctx, {
        dx,
        dy,
        dw,
        dh,
        zoom: pane.zoom,
        vMinU,
        vMaxU,
        vMinV,
        vMaxV,
        footprintDate,
      });

      ctx.restore();
    }
  }

  _updateDockStatus() {
    const isShifted = this.balance !== 0;
    this.resetBtn.classList.toggle("is-shifted", isShifted);

    if (this.balance < 0) {
      const f = this.rightFactor.toFixed(1);
      this.statusEl.textContent = `2025 zoomed ${f}×`;
      this.sliderEl.setAttribute("aria-valuetext", `2025 right view zoomed ${f} times, 2023 left view at 1.0 times`);
    } else if (this.balance > 0) {
      const f = this.leftFactor.toFixed(1);
      this.statusEl.textContent = `2023 zoomed ${f}×`;
      this.sliderEl.setAttribute("aria-valuetext", `2023 left view zoomed ${f} times, 2025 right view at 1.0 times`);
    } else {
      this.statusEl.textContent = "Same scale · 1:1";
      this.sliderEl.setAttribute("aria-valuetext", "Same scale, both 2023 and 2025 at 1.0 times");
    }
  }

  syncView() {
    if (!this.map) return;
    const panes = this.getPanes(this.map);
    const isCompact = (this.map.cssWidth || window.innerWidth) < 620 || window.innerWidth < 1024;
    const minPx = isCompact ? 16 : 22;
    const maxPx = isCompact ? 44 : 68;

    this._applyPaneBadge(this.leftUi, panes.left, minPx, maxPx);
    this._applyPaneBadge(this.rightUi, panes.right, minPx, maxPx);
  }

  _applyPaneBadge(ui, pane, minPx, maxPx) {
    const mpp = this.map.metersPerPixel(pane.scale);
    const spec = computeScaleBarSpec(mpp, minPx, maxPx);
    const isMagnified = pane.factor > 1.005;

    ui.badge.classList.toggle("is-magnified", isMagnified);
    ui.badge.dataset.paneFactor = pane.factor.toFixed(3);
    ui.badge.dataset.paneMpp = mpp.toFixed(3);

    ui.factorEl.textContent = `${pane.factor.toFixed(1)}×`;
    ui.barEl.style.width = `${spec.pxWidth}px`;
    ui.distEl.textContent = spec.label;
    ui.mppEl.textContent = mpp >= 10 ? `${Math.round(mpp)} m/px` : `${mpp.toFixed(1)} m/px`;
  }

  getSelectedScreenBBoxes() {
    const site = this.map.selectedId ? this.map.siteById.get(this.map.selectedId) : null;
    if (!site) return null;
    const panes = this.getPanes(this.map);
    const projectBox = (pane) => {
      const tl = this.uvToScreenInPane(this.map, pane, site.bbox.minU, site.bbox.minV);
      const br = this.uvToScreenInPane(this.map, pane, site.bbox.maxU, site.bbox.maxV);
      const rep = this.uvToScreenInPane(this.map, pane, site.repU, site.repV);
      const center = this.uvToScreenInPane(
        this.map,
        pane,
        (site.bbox.minU + site.bbox.maxU) / 2,
        (site.bbox.minV + site.bbox.maxV) / 2
      );
      return {
        minX: tl.x,
        minY: tl.y,
        maxX: br.x,
        maxY: br.y,
        width: br.x - tl.x,
        height: br.y - tl.y,
        centerX: center.x,
        centerY: center.y,
        repX: rep.x,
        repY: rep.y,
      };
    };
    return {
      siteId: site.id,
      left: projectBox(panes.left),
      right: projectBox(panes.right),
    };
  }

  getState() {
    const panes = this.getPanes(this.map);
    return {
      active: this.active,
      balance: this.balance,
      centerU: this.map.centerU,
      centerV: this.map.centerV,
      baseZoom: this.map.zoom,
      selectedId: this.map.selectedId,
      left: {
        ...panes.left,
        mpp: this.map.metersPerPixel(panes.left.scale),
      },
      right: {
        ...panes.right,
        mpp: this.map.metersPerPixel(panes.right.scale),
      },
      selectedScreenBBoxes: this.getSelectedScreenBBoxes(),
    };
  }
}
