/* Unit tests for web/footprint-utils.js: positive, zero, negative, and null delta + layer isolation. */
'use strict';

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildFootprintLookup,
  computeNetDelta,
  formatDeltaValue,
  formatFootprintSummary,
  getFootprintForSite,
  getFootprintRenderSpecForDate,
  isContourEligibleForDate,
  resolveFootprintDateSlot,
  roundAreaNoFalsePrecision,
} from '../web/footprint-utils.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const geojson = JSON.parse(
  fs.readFileSync(path.join(root, 'handoff', 'map-data', 'construction_site_footprints.geojson'), 'utf8'),
);

// 1. Calculation, rounding, null / zero / negative delta unit tests
assert.equal(roundAreaNoFalsePrecision(37850.4, 100), 37900);
assert.equal(roundAreaNoFalsePrecision(0, 100), 0);
assert.equal(roundAreaNoFalsePrecision(null, 100), null);

assert.equal(computeNetDelta(37800, 407300), 369500);
assert.equal(formatDeltaValue(369500), '+369,500 m² (+37.0 ha)');

assert.equal(computeNetDelta(0, 0), 0);
assert.equal(formatDeltaValue(0), '0 m² (0.0 ha)');

assert.equal(computeNetDelta(50000, 32000), -18000);
assert.equal(formatDeltaValue(-18000), '−18,000 m² (−1.8 ha)');

// Never coerce null/NaN to 0 or compute partial delta
assert.equal(computeNetDelta(null, 407300), null);
assert.equal(computeNetDelta(37800, null), null);
assert.equal(computeNetDelta(null, null), null);
assert.equal(computeNetDelta(undefined, 1000), null);
assert.equal(computeNetDelta(NaN, 1000), null);
assert.equal(formatDeltaValue(null), null);

// Partial single-date record test (one date assessed, second null -> delta must remain null)
const syntheticPartial = {
  siteId: 'TEST-PARTIAL',
  sourceLayer: 'rule',
  dates: {
    '2023-08-17': { observationDate: '2023-08-17', areaM2: 12000, geometry: null, indicators: [] },
    '2025-08-16': { observationDate: '2025-08-16', areaM2: null, geometry: null, indicators: [], nullReason: 'Cloud obstruction' },
  },
};
const partialSummary = formatFootprintSummary(syntheticPartial);
assert.equal(partialSummary.deltaM2, null);
assert.equal(partialSummary.deltaText, '— (Requires both dates)');
assert.equal(partialSummary.val1Text, '~12,000 m² (1.2 ha)');
assert.equal(partialSummary.val2Text, 'Not estimated (boundary unclear)');

// Shrinking negative-delta record test
const syntheticNegative = {
  siteId: 'TEST-NEG',
  sourceLayer: 'rule',
  dates: {
    '2023-08-17': { observationDate: '2023-08-17', areaM2: 50000, geometry: null, indicators: [] },
    '2025-08-16': { observationDate: '2025-08-16', areaM2: 32000, geometry: null, indicators: [] },
  },
};
const negSummary = formatFootprintSummary(syntheticNegative);
assert.equal(negSummary.deltaM2, -18000);
assert.equal(negSummary.deltaText, '−18,000 m² (−1.8 ha)');

// 2. Validate actual generated GeoJSON lookup & cross-layer key isolation
const lookup = buildFootprintLookup(geojson);
assert.equal(getFootprintForSite(lookup, 'ai', 'CHG-0008'), null, 'Rule record must not leak into AI layer');
assert.equal(getFootprintForSite(lookup, 'rule', 'RF-CHG-0035'), null, 'AI record must not leak into Rule layer');

const chg8Summary = formatFootprintSummary(getFootprintForSite(lookup, 'rule', 'CHG-0008'));
assert.equal(chg8Summary.statusCode, 'delineated');
assert.equal(chg8Summary.hasContours, true);
assert.equal(chg8Summary.deltaM2, 369500);
assert.equal(chg8Summary.val1Text, '~37,800 m² (3.8 ha)');
assert.equal(chg8Summary.val2Text, '~407,300 m² (40.7 ha)');

const chg216Summary = formatFootprintSummary(getFootprintForSite(lookup, 'rule', 'CHG-0216'));
assert.equal(chg216Summary.statusCode, 'no_site_visible');
assert.equal(chg216Summary.deltaM2, 0);
assert.equal(chg216Summary.hasContours, false);

const chg32Summary = formatFootprintSummary(getFootprintForSite(lookup, 'rule', 'CHG-0032'));
assert.equal(chg32Summary.statusCode, 'boundary_unclear');
assert.equal(chg32Summary.deltaM2, null);

const unassessed = formatFootprintSummary(null);
assert.equal(unassessed.statusCode, 'unassessed');
assert.equal(unassessed.deltaM2, null);
assert.equal(unassessed.val1Text, 'Not assessed');
assert.equal(unassessed.val2Text, 'Not assessed');
assert.equal(unassessed.hasContours, false);

// 3. Date-eligibility & strict contour date-binding checks
const samplePoly = {
  type: 'Polygon',
  coordinates: [[[69.48, 41.28], [69.481, 41.28], [69.481, 41.281], [69.48, 41.28]]],
};

assert.equal(
  isContourEligibleForDate({ areaM2: 37800, assessmentStatus: 'delineated', geometry: samplePoly }),
  true,
);
assert.equal(
  isContourEligibleForDate({ areaM2: 0, assessmentStatus: 'no_site_visible', geometry: samplePoly }),
  false,
  'Zero-area record must never expose a contour even if a polygon object exists',
);
assert.equal(
  isContourEligibleForDate({ areaM2: 0, assessmentStatus: 'delineated', geometry: samplePoly }),
  false,
  'Zero-area record must not render a contour',
);
assert.equal(
  isContourEligibleForDate({ areaM2: null, assessmentStatus: 'boundary_unclear', geometry: samplePoly }),
  false,
  'Boundary-unclear / null-area record must never expose a contour',
);
assert.equal(
  isContourEligibleForDate({ areaM2: 12000, assessmentStatus: 'delineated', geometry: { type: 'Polygon', coordinates: [[]] } }),
  false,
  'Empty polygon geometry must be rejected',
);

const syntheticOnly2023 = {
  siteId: 'TEST-2023-ONLY',
  sourceLayer: 'rule',
  dates: {
    '2023-08-17': { observationDate: '2023-08-17', assessmentStatus: 'delineated', areaM2: 15000, geometry: samplePoly, indicators: [] },
    '2025-08-16': { observationDate: '2025-08-16', assessmentStatus: 'no_site_visible', areaM2: 0, geometry: null, indicators: [] },
  },
};
const only2023Summary = formatFootprintSummary(syntheticOnly2023);
assert.ok(only2023Summary.geom2023, '2023 contour should exist when 2023 is delineated');
assert.equal(only2023Summary.geom2025, null, '2025 must stay null when 2025 area is 0 (no cross-date copy)');
assert.equal(only2023Summary.hasContours, true);

const syntheticOnly2025 = {
  siteId: 'TEST-2025-ONLY',
  sourceLayer: 'rule',
  dates: {
    '2023-08-17': { observationDate: '2023-08-17', assessmentStatus: 'boundary_unclear', areaM2: null, geometry: null, indicators: [] },
    '2025-08-16': { observationDate: '2025-08-16', assessmentStatus: 'delineated', areaM2: 24000, geometry: samplePoly, indicators: [] },
  },
};
const only2025Summary = formatFootprintSummary(syntheticOnly2025);
assert.equal(only2025Summary.geom2023, null, '2023 must stay null when boundary is unclear (no cross-date copy)');
assert.ok(only2025Summary.geom2025, '2025 contour should exist when 2025 is delineated');

assert.equal(resolveFootprintDateSlot(undefined, 'before'), 'before');
assert.equal(resolveFootprintDateSlot(undefined, 'after'), 'after');
assert.equal(resolveFootprintDateSlot(undefined, 'compare'), null, 'Compare without explicit date slot must not draw both contours');
assert.equal(resolveFootprintDateSlot('before', 'compare'), 'before');
assert.equal(resolveFootprintDateSlot('after', 'compare'), 'after');

const fpOnly23 = { polys2023: [[new Float32Array([0, 0, 1, 0, 1, 1, 0, 0])]], polys2025: [] };
assert.ok(getFootprintRenderSpecForDate(fpOnly23, 'before'));
assert.equal(getFootprintRenderSpecForDate(fpOnly23, 'after'), null, 'After must not borrow 2023 contour');

const fpOnly25 = { polys2023: [], polys2025: [[new Float32Array([0, 0, 1, 0, 1, 1, 0, 0])]] };
assert.equal(getFootprintRenderSpecForDate(fpOnly25, 'before'), null, 'Before must not borrow 2025 contour');
assert.ok(getFootprintRenderSpecForDate(fpOnly25, 'after'));

console.log('PASS: footprint-utils positive, zero, negative, null/partial, date-eligibility, and layer-isolation tests passed.');
