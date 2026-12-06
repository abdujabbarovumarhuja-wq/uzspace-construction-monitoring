import { SatelliteMap } from "./map-engine.js";
import { CompareView } from "./compare-view.js";
import {
  buildFootprintLookup,
  formatFootprintSummary,
  getFootprintForSite,
} from "./footprint-utils.js";

const DEFAULT_DATA_BASE = "../handoff/map-data";
const DEFAULT_AI_FILENAME = "yerdelta_rf_pure_v1.geojson";
const DEFAULT_FOOTPRINT_FILENAME = "construction_site_footprints.geojson";
const EXAMPLE_SITE_BY_LAYER = {
  rule: "CHG-0078",
  ai: "RF-CHG-0001",
};
const CONSTRUCTION_CHANGE_TYPES = new Set(["building_footprint", "paved_surface", "road"]);
const CATEGORY_LABELS = {
  all: "All changes",
  construction: "Possible construction",
  vegetation_other: "Vegetation & other changes",
};
const TOP_DEFAULT_COUNT = 20;
const MAX_SEARCH_RENDER = 50;

const params = new URLSearchParams(window.location.search);
const dataBase = (params.get("data") || DEFAULT_DATA_BASE).replace(/\/+$/, "");
const aiGeojsonUrl = (params.get("ai") || `${dataBase}/${DEFAULT_AI_FILENAME}`).trim();
const footprintGeojsonUrl = (params.get("footprints") || `${dataBase}/${DEFAULT_FOOTPRINT_FILENAME}`).trim();

const VALIDATION_EXAMPLES = {
  "CHG-0078": {
    s2023: "Dark vegetated parcel bordering an existing built-up cluster (Aug 17, 2023).",
    s2025: "Bright cleared light-tan surface along the same edge (Aug 16, 2025).",
    whatChanged:
      "Vegetation was cleared and the surface brightened across 6,800 m² (0.68 ha) of changed area. Clearing or grading is visible; no building footprint is confirmed at 10 m.",
  },
  "CHG-0242": {
    s2023: "Dark green yard or vegetation patch inside a residential block (Aug 17, 2023).",
    s2025: "Bright pale surface patch in the same spot (Aug 16, 2025).",
    whatChanged:
      "Green cover was replaced by a bright reflective surface across 3,900 m² (0.39 ha) of changed area. Surface changed; an individual building outline cannot be confirmed at 10 m.",
  },
};

const els = {
  canvas: document.getElementById("map-canvas"),
  datasetBadge: document.getElementById("dataset-badge"),
  btnOutlines: document.getElementById("btn-outlines"),
  btnFit: document.getElementById("btn-fit"),
  btnExample: document.getElementById("btn-example"),
  btnZoomIn: document.getElementById("btn-zoom-in"),
  btnZoomOut: document.getElementById("btn-zoom-out"),
  btnZoomFit: document.getElementById("btn-zoom-fit"),
  dateButtons: [...document.querySelectorAll(".seg-btn[data-mode]")],
  compareUiRoot: document.getElementById("compare-ui-root"),
  btnLayerRule: document.getElementById("btn-layer-rule"),
  btnLayerAi: document.getElementById("btn-layer-ai"),
  layerButtons: [...document.querySelectorAll(".layer-btn[data-layer]")],
  layerCaption: document.getElementById("layer-caption"),
  layerNotice: document.getElementById("layer-notice"),
  layerNoticeText: document.getElementById("layer-notice-text"),
  btnDismissNotice: document.getElementById("btn-dismiss-notice"),
  btnCategoryAll: document.getElementById("btn-category-all"),
  btnCatConstruction: document.getElementById("btn-cat-construction"),
  btnCatVegetation: document.getElementById("btn-cat-vegetation"),
  countCatConstruction: document.getElementById("count-cat-construction"),
  countCatVegetation: document.getElementById("count-cat-vegetation"),
  categoryButtons: [...document.querySelectorAll("[data-category]")],
  scaleLine: document.getElementById("scale-line"),
  scaleLabel: document.getElementById("scale-label"),
  cursorCoords: document.getElementById("cursor-coords"),
  tooltip: document.getElementById("map-tooltip"),
  loadingOverlay: document.getElementById("loading-overlay"),
  loadingDetail: document.getElementById("loading-detail"),
  errorPanel: document.getElementById("error-panel"),
  errorMessage: document.getElementById("error-message"),
  errorList: document.getElementById("error-list"),
  searchLabel: document.getElementById("search-label"),
  searchInput: document.getElementById("site-search"),
  btnClearSearch: document.getElementById("btn-clear-search"),
  queueStatus: document.getElementById("queue-status"),
  panelScroll: document.getElementById("panel-scroll"),
  detailCard: document.getElementById("detail-card"),
  detailId: document.getElementById("detail-id"),
  detailValidationTag: document.getElementById("detail-validation-tag"),
  detailLayerNote: document.getElementById("detail-layer-note"),
  detailArea: document.getElementById("detail-area"),
  fpCard: document.getElementById("site-footprint-card"),
  fpStatusPill: document.getElementById("fp-status-pill"),
  fpDate1Label: document.getElementById("fp-date1-label"),
  fpDate1Val: document.getElementById("fp-date1-val"),
  fpDate2Label: document.getElementById("fp-date2-label"),
  fpDate2Val: document.getElementById("fp-date2-val"),
  fpDeltaVal: document.getElementById("fp-delta-val"),
  fpControls: document.getElementById("fp-controls"),
  btnFpToggle: document.getElementById("btn-fp-toggle"),
  fpMethodNote: document.getElementById("fp-method-note"),
  fpMetaLine: document.getElementById("fp-meta-line"),
  legendFp2023: document.getElementById("legend-fp-2023"),
  legendFp2025: document.getElementById("legend-fp-2025"),
  detailSignalBadge: document.getElementById("detail-signal-badge"),
  detailSignalWhy: document.getElementById("detail-signal-why"),
  detail2023: document.getElementById("detail-2023"),
  detail2025: document.getElementById("detail-2025"),
  detailWhatChanged: document.getElementById("detail-what-changed"),
  techDetails: document.getElementById("tech-details"),
  detailRank: document.getElementById("detail-rank"),
  detailType: document.getElementById("detail-type"),
  detailCoords: document.getElementById("detail-coords"),
  detailPeriod: document.getElementById("detail-period"),
  detailRfModelRow: document.getElementById("detail-rf-model-row"),
  detailRfModel: document.getElementById("detail-rf-model"),
  detailRfScoreRow: document.getElementById("detail-rf-score-row"),
  detailRfScore: document.getElementById("detail-rf-score"),
  detailReason: document.getElementById("detail-reason"),
  detailEvidence: document.getElementById("detail-evidence"),
  btnCloseDetail: document.getElementById("btn-close-detail"),
  btnCenterSite: document.getElementById("btn-center-site"),
  btnCompareSite: document.getElementById("btn-compare-site"),
  queueHeading: document.getElementById("queue-heading"),
  queueSubnote: document.getElementById("queue-subnote"),
  queueList: document.getElementById("queue-list"),
  emptyState: document.getElementById("empty-state"),
  emptyTitle: document.getElementById("empty-title"),
  emptyDesc: document.getElementById("empty-desc"),
  btnSuggest1: document.getElementById("btn-suggest-1"),
  btnSuggest2: document.getElementById("btn-suggest-2"),
  btnEmptyClearFilter: document.getElementById("btn-empty-clear-filter"),
  btnEmptyClear: document.getElementById("btn-empty-clear"),
  suggestButtons: [...document.querySelectorAll("[data-suggest]")],
};

let activeLayer = "rule";
let activeCategory = "all";
const layerCache = { rule: null, ai: null };
let aiLoadPromise = null;

let allSites = [];
let selectedSiteId = null;
let currentMode = "after";
let outlinesVisible = true;
let footprintsVisible = true;
let footprintLookup = new Map();
let imageryMeta = { period_1: "2023-08-17", period_2: "2025-08-16" };
let compareView = null;

const map = new SatelliteMap(els.canvas, {
  onSelect: (site) => {
    selectSite(site.id, { zoomToSite: false, scrollList: true });
  },
  onHover: ({ site, x, y, lonLat }) => {
    if (lonLat) {
      els.cursorCoords.textContent = `${lonLat.lat.toFixed(4)}°N, ${lonLat.lon.toFixed(4)}°E`;
      els.cursorCoords.hidden = false;
    } else {
      els.cursorCoords.hidden = true;
    }
    if (!site) {
      els.tooltip.hidden = true;
      return;
    }
    const p = site.props;
    els.tooltip.textContent = `${p.site_id} · #${p.priority_rank} · ${formatNumber(p.area_m2)} m²`;
    els.tooltip.style.left = `${Math.min(els.canvas.clientWidth - 210, x + 14)}px`;
    els.tooltip.style.top = `${Math.max(12, y - 34)}px`;
    els.tooltip.hidden = false;
  },
  onViewChange: ({ metersPerPixel }) => {
    updateScaleBar(metersPerPixel);
    if (compareView) compareView.syncView();
  },
});

compareView = new CompareView({
  map,
  mapStage: els.canvas.parentElement,
  mountEl: els.compareUiRoot,
});
map.attachCompareExtension(compareView);
window.__yerdeltaCompare = compareView;

function formatNumber(n) {
  return Number(n).toLocaleString("en-US");
}

function formatChangeType(raw) {
  return String(raw || "other").replace(/_/g, " ");
}

function parseDelta(evidenceNote, key) {
  const m = new RegExp(`${key}=([+-]?\\d+(?:\\.\\d+)?)`).exec(String(evidenceNote || ""));
  if (!m) return null;
  const val = Number(m[1]);
  return Number.isFinite(val) ? val : null;
}

function formatSigned(val, decimals = 3) {
  return `${val >= 0 ? "+" : ""}${val.toFixed(decimals)}`;
}

function classifySignalGroup(p) {
  const ct = String((p && p.change_type) || "other").toLowerCase();
  const isRf = Boolean(p && p.model_name);
  const dndvi = parseDelta(p && p.evidence_note, "dNDVI");

  if (CONSTRUCTION_CHANGE_TYPES.has(ct)) {
    if (ct === "paved_surface") {
      return {
        category: "construction",
        subKind: "paved_surface",
        tone: "construction",
        badgeText: "Estimated · paved / roof surface",
        queueLabel: "Estimated paved/roof surface",
        whyText:
          "Rule-based detector flagged a bright reflective surface shift over low-vegetation ground (change_type: paved_surface). Grouped under Possible construction (Estimated); requires officer review and does not confirm permit status.",
      };
    }
    if (ct === "road") {
      return {
        category: "construction",
        subKind: "road",
        tone: "construction",
        badgeText: "Estimated · linear road / corridor",
        queueLabel: "Estimated road corridor",
        whyText:
          "Rule-based detector flagged an elongated surface-change corridor near mapped roads (change_type: road). Grouped under Possible construction (Estimated); requires review and does not confirm construction legality.",
      };
    }
    return {
      category: "construction",
      subKind: "building_footprint",
      tone: "construction",
      badgeText: "Estimated · built footprint",
      queueLabel: "Estimated built footprint",
      whyText: isRf
        ? "Precomputed Random Forest neighborhood layer carries explicit model label building_footprint (Estimated); grouped under Possible construction. Score reflects 10 m optical surface change only, not confirmed building or permit status."
        : "Rule-based detector flagged a compact impervious/built-footprint pattern (change_type: building_footprint, Estimated); grouped under Possible construction. Requires visual/field review and does not establish permit status.",
    };
  }

  const hasVegDrop = dndvi !== null && dndvi <= -0.15;
  if (hasVegDrop) {
    const dndviStr = formatSigned(dndvi);
    const badgeText =
      ct === "earthworks" ? "Vegetation drop · Earthworks / clearing" : "Vegetation decline observed";
    const queueLabel =
      ct === "earthworks" ? "Vegetation drop · clearing / earthworks" : "Vegetation decline observed";
    return {
      category: "vegetation_other",
      subKind: "veg_drop",
      tone: "veg",
      badgeText,
      queueLabel,
      whyText: `Explicit vegetation drop observed (dNDVI ${dndviStr}) with label "${formatChangeType(ct)}" (no built-footprint classification). Kept in Vegetation & other changes; green cover loss does not prove a natural cause and earthworks is not upgraded to a building.`,
    };
  }

  const dndviNote = dndvi !== null ? ` (dNDVI ${formatSigned(dndvi)})` : "";
  return {
    category: "vegetation_other",
    subKind: "uncertain",
    tone: "uncertain",
    badgeText: "Surface change / Cause uncertain",
    queueLabel: "Surface change / Cause uncertain",
    whyText: `No built-footprint label (${formatChangeType(ct)}) and no strong vegetation-drop signal${dndviNote}. Kept in Vegetation & other changes as Surface change / Cause uncertain and reachable via All changes; requires visual review.`,
  };
}

function buildLayerBundle(rawLayer) {
  const constructionSites = [];
  const vegOtherSites = [];
  for (const site of rawLayer.sites) {
    site.signal = classifySignalGroup(site.props);
    if (site.signal.category === "construction") {
      constructionSites.push(site);
    } else {
      vegOtherSites.push(site);
    }
  }
  return {
    raw: rawLayer,
    views: {
      all: {
        sites: rawLayer.sites,
        siteById: rawLayer.siteById,
        overlayCanvas: rawLayer.overlayCanvas,
      },
      construction: {
        sites: constructionSites,
        siteById: new Map(constructionSites.map((s) => [s.id, s])),
        overlayCanvas: null,
      },
      vegetation_other: {
        sites: vegOtherSites,
        siteById: new Map(vegOtherSites.map((s) => [s.id, s])),
        overlayCanvas: null,
      },
    },
  };
}

function getActiveView() {
  const bundle = layerCache[activeLayer];
  if (!bundle) return null;
  const view = bundle.views[activeCategory] || bundle.views.all;
  if (!view.overlayCanvas) {
    view.overlayCanvas = map.buildOverlayForSites(view.sites);
  }
  return view;
}

function updateScaleBar(metersPerPixel) {
  const candidates = [50, 100, 200, 500, 1000, 2000, 5000, 10000];
  let bestMeters = 1000;
  for (const m of candidates) {
    const px = m / metersPerPixel;
    if (px >= 36 && px <= 115) {
      bestMeters = m;
      break;
    }
    if (px < 36) bestMeters = m;
  }
  const pxWidth = Math.max(24, Math.min(130, Math.round(bestMeters / metersPerPixel)));
  els.scaleLine.style.width = `${pxWidth}px`;
  els.scaleLabel.textContent = bestMeters >= 1000 ? `${bestMeters / 1000} km` : `${bestMeters} m`;
}

async function fetchJsonStrict(url) {
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`${url} (HTTP ${resp.status} ${resp.statusText || "Error"})`);
  }
  return resp.json();
}

function loadImageStrict(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`${url} (failed to load or decode image)`));
    img.src = url;
  });
}

function showMissingDataError(errors) {
  els.loadingOverlay.hidden = true;
  els.errorPanel.hidden = false;
  els.datasetBadge.textContent = "Data error";
  els.queueStatus.textContent = "Data files could not be loaded.";
  els.queueHeading.textContent = "Review queue unavailable";
  els.queueSubnote.textContent = "0 loaded";
  els.errorMessage.textContent = "One or more required map-data files are missing or unreadable:";
  els.errorList.replaceChildren();
  for (const errText of errors) {
    const li = document.createElement("li");
    li.textContent = errText;
    els.errorList.appendChild(li);
  }
}

function setDateMode(mode) {
  currentMode = mode;
  map.setMode(mode);
  for (const btn of els.dateButtons) {
    const active = btn.dataset.mode === mode;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", String(active));
  }
  compareView.setActive(mode === "compare");
}

function showLayerNotice(message, { isError = false } = {}) {
  els.layerNoticeText.textContent = message;
  els.layerNotice.classList.toggle("is-error", isError);
  els.layerNotice.hidden = false;
}

function hideLayerNotice() {
  els.layerNotice.hidden = true;
  els.layerNotice.classList.remove("is-error");
  els.layerNoticeText.textContent = "";
}

function validateAiGeojson(geojson, url) {
  if (!geojson || geojson.type !== "FeatureCollection" || !Array.isArray(geojson.features) || geojson.features.length === 0) {
    throw new Error(`${url} (invalid or empty GeoJSON FeatureCollection)`);
  }
  for (let i = 0; i < geojson.features.length; i++) {
    const feat = geojson.features[i];
    const geom = feat && feat.geometry;
    const p = feat && feat.properties;
    if (
      !geom ||
      (geom.type !== "Polygon" && geom.type !== "MultiPolygon") ||
      !Array.isArray(geom.coordinates) ||
      geom.coordinates.length === 0
    ) {
      throw new Error(`${url} (invalid polygon geometry at index ${i})`);
    }
    if (
      !p ||
      typeof p.site_id !== "string" ||
      !p.site_id.trim() ||
      !Number.isFinite(Number(p.area_m2)) ||
      !Number.isFinite(Number(p.lat)) ||
      !Number.isFinite(Number(p.lon)) ||
      !Number.isFinite(Number(p.priority_rank)) ||
      p.status !== "requires_review"
    ) {
      throw new Error(`${url} (invalid properties or status contract at index ${i})`);
    }
  }
}

function syncLayerButtons() {
  for (const btn of els.layerButtons) {
    const isActive = btn.dataset.layer === activeLayer;
    btn.classList.toggle("is-active", isActive);
    btn.setAttribute("aria-pressed", String(isActive));
  }
}

function syncCategoryButtons(bundle) {
  const totalCount = bundle.views.all.sites.length;
  const consCount = bundle.views.construction.sites.length;
  const vegCount = bundle.views.vegetation_other.sites.length;
  const isFiltered = activeCategory !== "all";

  els.countCatConstruction.textContent = `${formatNumber(consCount)} sites`;
  els.countCatVegetation.textContent = `${formatNumber(vegCount)} sites`;

  els.btnCategoryAll.textContent = isFiltered
    ? `Clear filter · All ${formatNumber(totalCount)}`
    : `All changes · ${formatNumber(totalCount)}`;
  els.btnCategoryAll.classList.toggle("is-active", !isFiltered);
  els.btnCategoryAll.classList.toggle("is-filter-active", isFiltered);
  els.btnCategoryAll.setAttribute("aria-pressed", String(!isFiltered));

  els.btnCatConstruction.classList.toggle("is-active", activeCategory === "construction");
  els.btnCatConstruction.setAttribute("aria-pressed", String(activeCategory === "construction"));

  els.btnCatVegetation.classList.toggle("is-active", activeCategory === "vegetation_other");
  els.btnCatVegetation.setAttribute("aria-pressed", String(activeCategory === "vegetation_other"));
}

function getSuggestionIds(sites, isAi) {
  const preferred = isAi ? ["RF-CHG-0001", "RF-CHG-0006", "RF-CHG-0010"] : ["CHG-0078", "CHG-0242"];
  const picked = [];
  for (const id of preferred) {
    if (sites.some((s) => s.id === id)) picked.push(id);
  }
  for (const s of sites) {
    if (picked.length >= 2) break;
    if (!picked.includes(s.id)) picked.push(s.id);
  }
  return picked;
}

function updateLayerChrome() {
  syncLayerButtons();
  const bundle = layerCache[activeLayer];
  if (bundle) syncCategoryButtons(bundle);

  const isAi = activeLayer === "ai";
  const countTxt = formatNumber(allSites.length);
  const totalTxt = bundle ? formatNumber(bundle.views.all.sites.length) : countTxt;
  const layerName = isAi ? "AI" : "Rule-based";
  const catLabel = CATEGORY_LABELS[activeCategory] || "All changes";

  els.layerCaption.hidden = !isAi;
  els.datasetBadge.textContent =
    activeCategory === "all" ? `${layerName} · ${countTxt}` : `${layerName} · ${countTxt} / ${totalTxt}`;
  els.searchLabel.textContent = `Search ${countTxt} ${layerName} sites in ${catLabel} by ID, rank, or type`;

  const suggestions = getSuggestionIds(allSites, isAi);
  const placeholderExample = suggestions[0] || (isAi ? "RF-CHG-0001" : "CHG-0242");
  els.searchInput.placeholder =
    activeCategory === "all"
      ? `Search ${isAi ? "AI" : "all"} sites (e.g. ${placeholderExample})`
      : `Search ${catLabel} (e.g. ${placeholderExample})`;
}

function syncFootprintLegend(summary) {
  const showLegend = Boolean(footprintsVisible && summary && summary.hasContours);
  els.legendFp2023.hidden = !(showLegend && summary.geom2023);
  els.legendFp2025.hidden = !(showLegend && summary.geom2025);
}

function renderSiteFootprintCard(site) {
  const record = site ? getFootprintForSite(footprintLookup, activeLayer, site.id) : null;
  const period1 = (site && site.props && site.props.period_1) || imageryMeta.period_1 || "2023-08-17";
  const period2 = (site && site.props && site.props.period_2) || imageryMeta.period_2 || "2025-08-16";
  const summary = formatFootprintSummary(record, { period1, period2 });

  els.fpStatusPill.textContent = summary.badgeText;
  els.fpStatusPill.className = `fp-pill is-${summary.tone}`;
  els.fpDate1Label.textContent = summary.date1;
  els.fpDate1Val.textContent = summary.val1Text;
  els.fpDate2Label.textContent = summary.date2;
  els.fpDate2Val.textContent = summary.val2Text;
  els.fpDeltaVal.textContent = summary.deltaText;
  els.fpMethodNote.textContent = summary.methodNote;

  if (summary.metaText) {
    els.fpMetaLine.textContent = summary.metaText;
    els.fpMetaLine.hidden = false;
  } else {
    els.fpMetaLine.textContent = "";
    els.fpMetaLine.hidden = true;
  }

  els.fpControls.hidden = !summary.hasContours;
  if (summary.hasContours) {
    els.btnFpToggle.textContent = footprintsVisible ? "Hide site contours" : "Show site contours";
    els.btnFpToggle.setAttribute("aria-pressed", String(footprintsVisible));
    map.setActiveFootprint({
      siteId: site.id,
      sourceLayer: activeLayer,
      geom2023: summary.geom2023,
      geom2025: summary.geom2025,
      area2023: summary.area2023,
      area2025: summary.area2025,
    });
  } else {
    map.setActiveFootprint(null);
  }
  syncFootprintLegend(summary);
  return summary;
}

function applyActiveView() {
  const view = getActiveView();
  if (!view) return;
  allSites = view.sites;
  map.setActiveFootprint(null);
  map.setActiveLayer(view);

  if (selectedSiteId && !view.siteById.has(selectedSiteId)) {
    clearSelection();
  } else if (selectedSiteId) {
    const stillHere = view.siteById.get(selectedSiteId);
    renderSiteFootprintCard(stillHere || null);
  } else {
    syncFootprintLegend(null);
  }

  updateLayerChrome();
  renderQueue();
}

function setCategory(targetCategory) {
  if (targetCategory !== "all" && targetCategory !== "construction" && targetCategory !== "vegetation_other") {
    return;
  }
  if (targetCategory === activeCategory) return;
  activeCategory = targetCategory;
  applyActiveView();
}

async function switchLayer(targetLayer) {
  if (targetLayer !== "rule" && targetLayer !== "ai") return;
  if (targetLayer === activeLayer) return;

  if (targetLayer === "ai" && !layerCache.ai) {
    els.btnLayerAi.disabled = true;
    showLayerNotice("Loading precomputed Random Forest polygons…", { isError: false });
    try {
      if (!aiLoadPromise) {
        aiLoadPromise = (async () => {
          const aiGeojson = await fetchJsonStrict(aiGeojsonUrl);
          validateAiGeojson(aiGeojson, aiGeojsonUrl);
          return buildLayerBundle(map.prepareLayer(aiGeojson));
        })();
      }
      layerCache.ai = await aiLoadPromise;
      els.btnLayerAi.textContent = `AI candidates · ${formatNumber(layerCache.ai.views.all.sites.length)}`;
      hideLayerNotice();
    } catch (err) {
      aiLoadPromise = null;
      syncLayerButtons();
      showLayerNotice(
        `AI candidates unavailable (${err.message}). Rule-based layer (${formatNumber(layerCache.rule.views.all.sites.length)} sites) remains active.`,
        { isError: true }
      );
      return;
    } finally {
      els.btnLayerAi.disabled = false;
    }
  } else if (targetLayer === "ai") {
    hideLayerNotice();
  }

  activeLayer = targetLayer;
  applyActiveView();
}

function buildHumanDescription(p, signal) {
  const preset = VALIDATION_EXAMPLES[p.site_id];
  if (preset) {
    return { ...preset, isValidationExample: true };
  }
  const areaTxt = `${formatNumber(p.area_m2)} m² (${(p.area_m2 / 10000).toFixed(2)} ha)`;
  const dndvi = parseDelta(p.evidence_note, "dNDVI");

  if (signal && signal.subKind === "veg_drop") {
    return {
      isValidationExample: false,
      s2023: "Vegetated or darker mixed ground cover (Aug 17, 2023).",
      s2025: "Brighter cleared or low-vegetation surface (Aug 16, 2025).",
      whatChanged: `Vegetation cover declined across ${areaTxt} of changed area (does not prove natural cause); surface changed and building is not confirmed at 10 m.`,
    };
  }

  if (signal && signal.category === "construction") {
    return {
      isValidationExample: false,
      s2023: dndvi !== null && dndvi <= -0.15
        ? "Vegetated or darker mixed ground cover (Aug 17, 2023)."
        : "Low-vegetation or mixed urban ground (Aug 17, 2023).",
      s2025: "Brighter reflective or structural surface shift (Aug 16, 2025).",
      whatChanged: `Optical surface shift consistent with ${formatChangeType(p.change_type)} pattern across ${areaTxt} (Estimated — building and permit status not confirmed at 10 m).`,
    };
  }

  return {
    isValidationExample: false,
    s2023: "Mixed or low-vegetation surface (Aug 17, 2023).",
    s2025: "Altered optical reflectance at the same location (Aug 16, 2025).",
    whatChanged: `Surface change observed across ${areaTxt} without a clear vegetation-drop or built-footprint signal (Cause uncertain at 10 m). Requires visual review.`,
  };
}

function summarizeQueueItem(site) {
  const p = site.props;
  const label = site.signal ? site.signal.queueLabel : "Surface change";
  if (p.model_name) {
    return `${label} · Precomputed RF candidate`;
  }
  const sectorMatch = /in ([^;]+?)(?:,\s*\d+ m from|\s*;)/.exec(String(p.priority_reason || ""));
  const locationText = sectorMatch ? sectorMatch[1] : "New Tashkent AOI";
  return `${label} · ${locationText}`;
}

function scrollButtonInsidePanel(btn) {
  // Never scroll the document window (prevents mobile jump off the map).
  if (window.innerWidth < 1024) return;
  const container = els.panelScroll;
  if (!container) return;
  const cRect = container.getBoundingClientRect();
  const bRect = btn.getBoundingClientRect();
  if (bRect.top < cRect.top + 8) {
    container.scrollTop += bRect.top - cRect.top - 8;
  } else if (bRect.bottom > cRect.bottom - 8) {
    container.scrollTop += bRect.bottom - cRect.bottom + 8;
  }
}

function selectSite(siteId, { zoomToSite = true, scrollList = false, openCompare = true } = {}) {
  const targetSite =
    (map.siteById && map.siteById.get(siteId)) || allSites.find((s) => s.id === siteId) || null;
  if (!targetSite) return;

  // Bind matching site footprint BEFORE focusSite so zoom fits full 2023+2025 extent if delineated
  renderSiteFootprintCard(targetSite);

  const site = zoomToSite
    ? map.focusSite(siteId)
    : openCompare || currentMode === "compare"
      ? map.centerOnSite(siteId)
      : targetSite;
  if (!site) return;
  if (!zoomToSite && !(openCompare || currentMode === "compare")) map.setSelected(site.id);
  selectedSiteId = site.id;
  compareView.onSiteChange(site.id);
  if (openCompare) {
    setDateMode("compare");
  }

  const p = site.props;
  const ha = (p.area_m2 / 10000).toFixed(2);
  const signal = site.signal || classifySignalGroup(p);
  const summary = buildHumanDescription(p, signal);
  const isRfSite = activeLayer === "ai" || Boolean(p.model_name);

  els.detailId.textContent = p.site_id;
  els.detailValidationTag.hidden = !summary.isValidationExample;
  els.detailLayerNote.hidden = !isRfSite;
  els.detailArea.textContent = `${formatNumber(p.area_m2)} m² (${ha} ha)`;
  els.detailSignalBadge.textContent = signal.badgeText;
  els.detailSignalBadge.className = `signal-pill is-${signal.tone}`;
  els.detailSignalWhy.textContent = signal.whyText;
  els.detail2023.textContent = summary.s2023;
  els.detail2025.textContent = summary.s2025;
  els.detailWhatChanged.textContent = summary.whatChanged;
  els.techDetails.open = false;

  els.detailRank.textContent = `#${p.priority_rank}`;
  els.detailType.textContent = `${formatChangeType(p.change_type)} · ${p.confidence}`;
  els.detailCoords.textContent = `${Number(p.lat).toFixed(5)}, ${Number(p.lon).toFixed(5)}`;
  const p1Span = document.createElement("span");
  p1Span.className = "date-nowrap";
  p1Span.textContent = `${p.period_1} →`;
  const p2Span = document.createElement("span");
  p2Span.className = "date-nowrap";
  p2Span.textContent = ` ${p.period_2}`;
  els.detailPeriod.replaceChildren(p1Span, p2Span);

  if (isRfSite && p.model_name) {
    els.detailRfModelRow.hidden = false;
    els.detailRfModel.textContent = p.model_version ? `${p.model_name} (${p.model_version})` : String(p.model_name);
    els.detailRfScoreRow.hidden = false;
    const meanTxt = Number.isFinite(Number(p.mean_prob)) ? Number(p.mean_prob).toFixed(3) : "—";
    const maxTxt = Number.isFinite(Number(p.max_prob)) ? Number(p.max_prob).toFixed(3) : "—";
    const thrTxt = p.threshold_used !== undefined ? String(p.threshold_used) : "—";
    els.detailRfScore.textContent = `mean ${meanTxt} · max ${maxTxt} · thr ${thrTxt} (surface-change score, not permit probability)`;
  } else {
    els.detailRfModelRow.hidden = true;
    els.detailRfScoreRow.hidden = true;
  }

  els.detailReason.textContent = p.priority_reason;
  els.detailEvidence.textContent = p.evidence_note;
  els.detailCard.hidden = false;

  for (const btn of els.queueList.querySelectorAll(".queue-item-btn")) {
    const isMatch = btn.dataset.siteId === site.id;
    btn.classList.toggle("is-selected", isMatch);
    if (isMatch) {
      btn.setAttribute("aria-current", "true");
      if (scrollList) scrollButtonInsidePanel(btn);
    } else {
      btn.removeAttribute("aria-current");
    }
  }
}

function clearSelection() {
  selectedSiteId = null;
  map.setActiveFootprint(null);
  map.setSelected(null);
  compareView.onSiteChange(null);
  els.detailCard.hidden = true;
  syncFootprintLegend(null);
  for (const btn of els.queueList.querySelectorAll(".queue-item-btn")) {
    btn.classList.remove("is-selected");
    btn.removeAttribute("aria-current");
  }
}

function matchesSiteQuery(s, qLower) {
  const p = s.props;
  return (
    p.site_id.toLowerCase().includes(qLower) ||
    String(p.priority_rank) === qLower ||
    `#${p.priority_rank}` === qLower ||
    String(p.change_type).toLowerCase().includes(qLower) ||
    String(p.priority_reason).toLowerCase().includes(qLower)
  );
}

function updateEmptySuggestions(isAi, query, totalInLayer) {
  const suggestions = getSuggestionIds(allSites, isAi);
  const hasFilter = activeCategory !== "all";
  const s1 = suggestions[0] || "";
  const s2 = suggestions[1] || "";

  els.btnSuggest1.hidden = !s1;
  if (s1) {
    els.btnSuggest1.dataset.suggest = s1;
    els.btnSuggest1.textContent = `Try ${s1}`;
  }
  els.btnSuggest2.hidden = !s2;
  if (s2) {
    els.btnSuggest2.dataset.suggest = s2;
    els.btnSuggest2.textContent = `Try ${s2}`;
  }
  els.btnEmptyClearFilter.hidden = !hasFilter;
  els.btnEmptyClear.hidden = !query;

  const catLabel = CATEGORY_LABELS[activeCategory] || "All changes";
  if (hasFilter && query && totalInLayer > 0) {
    els.emptyDesc.textContent = `${formatNumber(totalInLayer)} match${totalInLayer === 1 ? "" : "es"} found in All changes. Click Clear filter to view all sites in this layer, or clear search.`;
  } else if (hasFilter && s1) {
    els.emptyDesc.replaceChildren(
      `No matching sites inside "${catLabel}". Try a site in this tab (`,
      Object.assign(document.createElement("span"), { className: "mono", textContent: s1 }),
      "), or click Clear filter for All changes."
    );
  } else {
    els.emptyDesc.textContent = `No matching sites in ${catLabel}. Clear search or reset filter to see the full queue.`;
  }
}

function renderQueue() {
  const bundle = layerCache[activeLayer];
  if (!bundle) return;
  const query = els.searchInput.value.trim();
  const qLower = query.toLowerCase();
  els.btnClearSearch.hidden = query.length === 0;

  const isAi = activeLayer === "ai";
  const layerWord = isAi ? "AI" : "Rule-based";
  const catLabel = CATEGORY_LABELS[activeCategory] || "All changes";
  let displaySites;

  if (allSites.length === 0) {
    displaySites = [];
    els.queueHeading.textContent = catLabel;
    els.queueSubnote.textContent = "0 total";
    els.queueStatus.textContent = `0 ${layerWord} sites in ${catLabel}.`;
    els.emptyTitle.textContent = `No sites in "${catLabel}"`;
    updateEmptySuggestions(isAi, query, 0);
    els.emptyState.hidden = false;
  } else if (!query) {
    displaySites = allSites.slice(0, TOP_DEFAULT_COUNT);
    els.queueHeading.textContent = `Priority queue · Top ${displaySites.length}`;
    els.queueSubnote.textContent = `${formatNumber(allSites.length)} total`;
    els.queueStatus.textContent =
      activeCategory === "all"
        ? `Showing Top ${displaySites.length} of ${formatNumber(allSites.length)} ${layerWord} sites by priority rank.`
        : `Showing Top ${displaySites.length} of ${formatNumber(allSites.length)} ${layerWord} sites in ${catLabel} (original rank).`;
    els.emptyState.hidden = true;
  } else {
    const matches = allSites.filter((s) => matchesSiteQuery(s, qLower));
    displaySites = matches.slice(0, MAX_SEARCH_RENDER);
    els.queueHeading.textContent = "Search results";
    els.queueSubnote.textContent =
      matches.length > MAX_SEARCH_RENDER
        ? `Top ${MAX_SEARCH_RENDER} of ${formatNumber(matches.length)}`
        : `${formatNumber(matches.length)} match${matches.length === 1 ? "" : "es"}`;
    els.queueStatus.textContent =
      matches.length === 0
        ? `0 matches for "${query}" across ${formatNumber(allSites.length)} ${layerWord} sites (${catLabel}).`
        : `Found ${formatNumber(matches.length)} match${matches.length === 1 ? "" : "es"} for "${query}" across ${formatNumber(allSites.length)} ${layerWord} sites (${catLabel}).`;

    if (matches.length === 0) {
      const totalInLayer =
        activeCategory === "all"
          ? 0
          : bundle.views.all.sites.filter((s) => matchesSiteQuery(s, qLower)).length;
      els.emptyTitle.textContent = `No sites match "${query}"`;
      updateEmptySuggestions(isAi, query, totalInLayer);
      els.emptyState.hidden = false;
    } else {
      els.emptyState.hidden = true;
    }
  }

  const frag = document.createDocumentFragment();
  for (const site of displaySites) {
    const p = site.props;
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "queue-item-btn";
    btn.dataset.siteId = p.site_id;
    if (p.site_id === selectedSiteId) {
      btn.classList.add("is-selected");
      btn.setAttribute("aria-current", "true");
    }

    const top = document.createElement("div");
    top.className = "qi-top";

    const left = document.createElement("div");
    left.className = "qi-left";
    const idSpan = document.createElement("span");
    idSpan.className = "qi-id mono";
    idSpan.textContent = p.site_id;
    const rankSpan = document.createElement("span");
    rankSpan.className = "qi-rank mono";
    rankSpan.textContent = `#${p.priority_rank}`;
    left.append(idSpan, rankSpan);

    const right = document.createElement("div");
    right.className = "qi-right";
    const areaSpan = document.createElement("span");
    areaSpan.className = "qi-area mono";
    areaSpan.textContent = `${formatNumber(p.area_m2)} m²`;
    const dot = document.createElement("span");
    dot.className = "qi-dot";
    dot.setAttribute("aria-hidden", "true");
    right.append(areaSpan, dot);

    top.append(left, right);

    const reason = document.createElement("p");
    reason.className = "qi-reason";
    reason.textContent = summarizeQueueItem(site);

    btn.append(top, reason);
    btn.addEventListener("click", () => {
      selectSite(p.site_id, { zoomToSite: true, scrollList: false });
    });

    li.appendChild(btn);
    frag.appendChild(li);
  }
  els.queueList.replaceChildren(frag);
}

function wireControls() {
  els.btnExample.addEventListener("click", () => {
    const preferred = EXAMPLE_SITE_BY_LAYER[activeLayer];
    const target =
      (preferred && allSites.find((s) => s.id === preferred)) || allSites[0];
    if (target) {
      selectSite(target.id, { zoomToSite: true, scrollList: true, openCompare: true });
    }
  });

  for (const btn of els.layerButtons) {
    btn.addEventListener("click", () => {
      switchLayer(btn.dataset.layer);
    });
  }
  els.btnDismissNotice.addEventListener("click", hideLayerNotice);

  for (const btn of els.categoryButtons) {
    btn.addEventListener("click", () => {
      setCategory(btn.dataset.category);
    });
  }
  els.btnEmptyClearFilter.addEventListener("click", () => {
    setCategory("all");
  });

  els.btnOutlines.addEventListener("click", () => {
    outlinesVisible = !outlinesVisible;
    map.setOutlinesVisible(outlinesVisible);
    els.btnOutlines.textContent = outlinesVisible ? "Hide outlines" : "Show outlines";
    els.btnOutlines.setAttribute("aria-pressed", String(!outlinesVisible));
  });

  els.btnFpToggle.addEventListener("click", () => {
    footprintsVisible = !footprintsVisible;
    map.setFootprintVisible(footprintsVisible);
    els.btnFpToggle.textContent = footprintsVisible ? "Hide site contours" : "Show site contours";
    els.btnFpToggle.setAttribute("aria-pressed", String(footprintsVisible));
    const cur = selectedSiteId ? allSites.find((s) => s.id === selectedSiteId) : null;
    if (cur) renderSiteFootprintCard(cur);
    else syncFootprintLegend(null);
  });

  els.btnFit.addEventListener("click", () => map.fitAll());
  els.btnZoomIn.addEventListener("click", () => map.zoomBy(1.4));
  els.btnZoomOut.addEventListener("click", () => map.zoomBy(1 / 1.4));
  els.btnZoomFit.addEventListener("click", () => map.fitAll());

  for (const btn of els.dateButtons) {
    btn.addEventListener("click", () => setDateMode(btn.dataset.mode));
  }

  els.searchInput.addEventListener("input", () => renderQueue());
  els.searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && els.searchInput.value) {
      e.preventDefault();
      els.searchInput.value = "";
      renderQueue();
    } else if (e.key === "Enter") {
      const firstBtn = els.queueList.querySelector(".queue-item-btn");
      if (firstBtn) {
        selectSite(firstBtn.dataset.siteId, { zoomToSite: true, scrollList: false });
      }
    }
  });

  const resetSearch = () => {
    els.searchInput.value = "";
    renderQueue();
    els.searchInput.focus();
  };
  els.btnClearSearch.addEventListener("click", resetSearch);
  els.btnEmptyClear.addEventListener("click", resetSearch);

  for (const chip of els.suggestButtons) {
    chip.addEventListener("click", () => {
      const sid = chip.dataset.suggest;
      els.searchInput.value = sid;
      renderQueue();
      selectSite(sid, { zoomToSite: true, scrollList: false });
    });
  }

  els.btnCloseDetail.addEventListener("click", clearSelection);
  els.btnCenterSite.addEventListener("click", () => {
    if (selectedSiteId) map.focusSite(selectedSiteId);
  });
  els.btnCompareSite.addEventListener("click", () => {
    setDateMode(currentMode === "compare" ? "after" : "compare");
  });
}

async function init() {
  wireControls();
  const imageryUrl = `${dataBase}/imagery.json`;
  const geojsonUrl = `${dataBase}/review_queue.geojson`;

  let imagery;
  const failures = [];

  try {
    els.loadingDetail.textContent = `Fetching ${imageryUrl}`;
    imagery = await fetchJsonStrict(imageryUrl);
  } catch (err) {
    failures.push(err.message);
    showMissingDataError(failures);
    return;
  }

  const beforeUrl = `${dataBase}/${imagery.before}`;
  const afterUrl = `${dataBase}/${imagery.after}`;
  els.loadingDetail.textContent = "Fetching before.png, after.png & review_queue.geojson…";

  const results = await Promise.allSettled([
    loadImageStrict(beforeUrl),
    loadImageStrict(afterUrl),
    fetchJsonStrict(geojsonUrl),
  ]);

  for (const res of results) {
    if (res.status === "rejected") failures.push(res.reason.message);
  }
  if (failures.length > 0) {
    showMissingDataError(failures);
    return;
  }

  const [beforeImg, afterImg, geojson] = results.map((r) => r.value);
  if (!geojson || !Array.isArray(geojson.features)) {
    showMissingDataError([`${geojsonUrl} (invalid GeoJSON FeatureCollection)`]);
    return;
  }

  try {
    const fpResp = await fetch(footprintGeojsonUrl);
    if (fpResp.ok) {
      const fpGeojson = await fpResp.json();
      footprintLookup = buildFootprintLookup(fpGeojson);
    }
  } catch {
    footprintLookup = new Map();
  }

  imageryMeta = imagery;
  const rawRuleLayer = map.setData({ imagery, beforeImg, afterImg, geojson });
  layerCache.rule = buildLayerBundle(rawRuleLayer);
  compareView.setDates(imagery.period_1, imagery.period_2);
  els.btnLayerRule.textContent = `Rule-based · ${formatNumber(layerCache.rule.views.all.sites.length)}`;
  els.loadingOverlay.hidden = true;
  applyActiveView();
}

init();
