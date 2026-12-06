/**
 * Pure helper functions for manual/visual two-date construction-site area estimation.
 * Safe for both browser ES modules (web/app.js) and Node.js unit tests.
 */

export function roundAreaNoFalsePrecision(areaM2, step = 100) {
  if (typeof areaM2 !== "number" || !Number.isFinite(areaM2)) return null;
  if (areaM2 === 0) return 0;
  return Math.round(areaM2 / step) * step;
}

export function computeNetDelta(area2023, area2025) {
  if (typeof area2023 !== "number" || typeof area2025 !== "number") return null;
  if (!Number.isFinite(area2023) || !Number.isFinite(area2025)) return null;
  return area2025 - area2023;
}

export function formatAreaPair(areaM2, { approximate = true } = {}) {
  if (typeof areaM2 !== "number" || !Number.isFinite(areaM2)) return null;
  const rounded = roundAreaNoFalsePrecision(areaM2, 100);
  const ha = (rounded / 10000).toFixed(1);
  if (rounded === 0) return "0 m² (0.0 ha)";
  const prefix = approximate ? "~" : "";
  return `${prefix}${Math.round(rounded).toLocaleString("en-US")} m² (${ha} ha)`;
}

export function formatDeltaValue(deltaM2) {
  if (typeof deltaM2 !== "number" || !Number.isFinite(deltaM2)) return null;
  const rounded = roundAreaNoFalsePrecision(deltaM2, 100);
  if (rounded === 0) return "0 m² (0.0 ha)";
  const sign = rounded > 0 ? "+" : "−";
  const absM2 = Math.abs(Math.round(rounded));
  const absHa = (absM2 / 10000).toFixed(1);
  return `${sign}${absM2.toLocaleString("en-US")} m² (${sign}${absHa} ha)`;
}

export function makeSiteLayerKey(sourceLayer, siteId) {
  return `${String(sourceLayer || "").toLowerCase()}::${String(siteId || "").trim()}`;
}

function hasValidPolygonGeometry(geom) {
  if (!geom || !Array.isArray(geom.coordinates)) return false;
  if (geom.type === "Polygon") {
    return Array.isArray(geom.coordinates[0]) && geom.coordinates[0].length >= 4;
  }
  if (geom.type === "MultiPolygon") {
    return geom.coordinates.some((poly) => Array.isArray(poly) && Array.isArray(poly[0]) && poly[0].length >= 4);
  }
  return false;
}

export function isContourEligibleForDate(entry) {
  if (!entry) return false;
  if (typeof entry.areaM2 !== "number" || !Number.isFinite(entry.areaM2) || entry.areaM2 <= 0) {
    return false;
  }
  const status = String(entry.assessmentStatus || "").toLowerCase();
  if (status === "no_site_visible" || status === "boundary_unclear" || status === "unassessed") {
    return false;
  }
  return hasValidPolygonGeometry(entry.geometry);
}

export function resolveFootprintDateSlot(explicitSlot, mode) {
  if (explicitSlot === "before" || explicitSlot === "2023") return "before";
  if (explicitSlot === "after" || explicitSlot === "2025") return "after";
  if (explicitSlot === "none" || explicitSlot === null) return null;
  if (explicitSlot === undefined) {
    if (mode === "before") return "before";
    if (mode === "after") return "after";
    return null;
  }
  return null;
}

export function getFootprintRenderSpecForDate(activeFootprint, dateSlot) {
  if (!activeFootprint) return null;
  if (dateSlot === "before") {
    if (Array.isArray(activeFootprint.polys2023) && activeFootprint.polys2023.length > 0) {
      return {
        slot: "before",
        polygons: activeFootprint.polys2023,
        fillStyle: "rgba(56, 189, 248, 0.14)",
        strokeStyle: "#38bdf8",
        lineWidth: 2.5,
        lineDash: [7, 4],
      };
    }
    return null;
  }
  if (dateSlot === "after") {
    if (Array.isArray(activeFootprint.polys2025) && activeFootprint.polys2025.length > 0) {
      return {
        slot: "after",
        polygons: activeFootprint.polys2025,
        fillStyle: "rgba(244, 114, 182, 0.12)",
        strokeStyle: "#f472b6",
        lineWidth: 2.6,
        lineDash: [],
      };
    }
    return null;
  }
  return null;
}

export function buildFootprintLookup(geojson) {
  const byKey = new Map();
  if (!geojson || !Array.isArray(geojson.features)) return byKey;

  for (const feat of geojson.features) {
    const p = feat && feat.properties;
    if (!p || !p.site_id || !p.source_layer || !p.observation_date) continue;
    const key = makeSiteLayerKey(p.source_layer, p.site_id);
    let rec = byKey.get(key);
    if (!rec) {
      rec = {
        siteId: String(p.site_id).trim(),
        sourceLayer: String(p.source_layer).toLowerCase(),
        selectionRole: p.selection_role || null,
        provenance: p.provenance || "",
        methodNote: p.method_note || "",
        dates: {},
      };
      byKey.set(key, rec);
    }

    const rawArea = p.area_utm_m2;
    const numericArea =
      typeof rawArea === "number" && Number.isFinite(rawArea) ? roundAreaNoFalsePrecision(rawArea, 100) : null;

    rec.dates[String(p.observation_date)] = {
      observationDate: String(p.observation_date),
      assessmentStatus: String(p.assessment_status || "unassessed"),
      areaM2: numericArea,
      areaRawM2: typeof p.area_raw_utm_m2 === "number" ? p.area_raw_utm_m2 : null,
      geometry: feat.geometry || null,
      indicators: Array.isArray(p.indicators) ? p.indicators : [],
      uncertainty: p.uncertainty || "",
      nullReason: p.null_reason || null,
      methodNote: p.method_note || "",
      provenance: p.provenance || "",
    };
  }
  return byKey;
}

export function getFootprintForSite(lookup, sourceLayer, siteId) {
  if (!lookup || !sourceLayer || !siteId) return null;
  return lookup.get(makeSiteLayerKey(sourceLayer, siteId)) || null;
}

export function formatFootprintSummary(record, { period1 = "2023-08-17", period2 = "2025-08-16" } = {}) {
  if (!record) {
    return {
      assessed: false,
      statusCode: "unassessed",
      badgeText: "Not assessed · Unmapped",
      tone: "unassessed",
      date1: period1,
      date2: period2,
      val1Text: "Not assessed",
      val2Text: "Not assessed",
      deltaM2: null,
      deltaText: "— (Unmapped)",
      area2023: null,
      area2025: null,
      hasContours: false,
      geom2023: null,
      geom2025: null,
      methodNote:
        "Not assessed — manual two-date construction-site contours are added only for checked pilot examples (no automatic coverage of all sites; pixel Changed area above is never substituted).",
      metaText: "",
    };
  }

  const d1 = record.dates[period1] || Object.values(record.dates).find((d) => d.observationDate.startsWith("2023")) || null;
  const d2 = record.dates[period2] || Object.values(record.dates).find((d) => d.observationDate.startsWith("2025")) || null;
  const label1 = d1 ? d1.observationDate : period1;
  const label2 = d2 ? d2.observationDate : period2;
  const a1 = d1 ? d1.areaM2 : null;
  const a2 = d2 ? d2.areaM2 : null;
  const deltaM2 = computeNetDelta(a1, a2);

  const hasGeom1 = isContourEligibleForDate(d1);
  const hasGeom2 = isContourEligibleForDate(d2);
  const hasContours = hasGeom1 || hasGeom2;

  const isZeroBoth = a1 === 0 && a2 === 0;
  const isUnclear = a1 === null && a2 === null;

  let badgeText = "Checked · Incomplete";
  let tone = "unclear";
  let statusCode = "partial";

  if (deltaM2 !== null && !isZeroBoth) {
    badgeText = "Checked · 2 dates";
    tone = "assessed";
    statusCode = "delineated";
  } else if (isZeroBoth) {
    badgeText = "Checked · 0 m² visible";
    tone = "zero";
    statusCode = "no_site_visible";
  } else if (isUnclear) {
    badgeText = "Not assessed · Boundary unclear";
    tone = "unclear";
    statusCode = "boundary_unclear";
  }

  const fmtCell = (entry) => {
    if (!entry) return "Not assessed";
    if (entry.areaM2 === 0) return "0 m² (no site visible)";
    if (typeof entry.areaM2 === "number" && Number.isFinite(entry.areaM2)) {
      return formatAreaPair(entry.areaM2, { approximate: true });
    }
    return "Not estimated (boundary unclear)";
  };

  const reasonText = (d2 && d2.nullReason) || (d1 && d1.nullReason) || "";
  const methodNote =
    (d2 && d2.methodNote) ||
    (d1 && d1.methodNote) ||
    record.methodNote ||
    reasonText ||
    "Manual visual delineation on Sentinel-2 imagery; physical extent only.";

  const indList = (d2 && d2.indicators.length ? d2.indicators : d1 ? d1.indicators : [])
    .map((s) => s.replace(/_/g, " "))
    .join(", ");
  const uncParts = [
    d1 && d1.uncertainty ? `${label1}: ${d1.uncertainty}` : "",
    d2 && d2.uncertainty ? `${label2}: ${d2.uncertainty}` : "",
  ].filter(Boolean);

  return {
    assessed: true,
    statusCode,
    badgeText,
    tone,
    date1: label1,
    date2: label2,
    val1Text: fmtCell(d1),
    val2Text: fmtCell(d2),
    deltaM2,
    deltaText: deltaM2 !== null ? formatDeltaValue(deltaM2) : "— (Requires both dates)",
    area2023: a1,
    area2025: a2,
    hasContours,
    geom2023: hasGeom1 ? d1.geometry : null,
    geom2025: hasGeom2 ? d2.geometry : null,
    methodNote,
    metaText: [indList ? `Signs: ${indList}` : "", uncParts.join(" · ")].filter(Boolean).join(" | "),
  };
}
