# YerDelta · New Tashkent — Satellite Change Review (UZSPACE Challenge 2)

A reproducible Sentinel-2 optical change-detection pipeline and interactive browser review workspace for the New Tashkent pilot area (`2023-08-17` → `2025-08-16`).

> **Operational & Legal Notice:** Satellite optical imagery detects **physical surface change only**. Every candidate polygon carries `status = "requires_review"`. Neither the rule-based detector nor any optional demonstration view establishes legal compliance, cadastral ownership, or permit status.

---

## Key Verified Deliverables (`outputs/`)

All four official Stage 1 deliverables are frozen in [`outputs/`](outputs/) and verified against Challenge 2 schema, geometry, CRS, and guardrail checks:

| Deliverable | Format / CRS | Contents |
| :--- | :--- | :--- |
| [`outputs/summary_metrics.csv`](outputs/summary_metrics.csv) | CSV | `3,350` candidate sites, `12,176,200.0 m²` (`1,217.62 ha`), and 26-point diagnostic breakdown |
| [`outputs/validation_results.csv`](outputs/validation_results.csv) | CSV | Point-by-point evaluation across `VAL-01`..`VAL-26` |
| [`outputs/candidate_sites.gpkg`](outputs/candidate_sites.gpkg) | GeoPackage (`EPSG:32642`) | Polygons (`area_m2 >= 1000`), spectral deltas, road distance metrics, and review priority scores |
| [`outputs/review_queue.geojson`](outputs/review_queue.geojson) | GeoJSON (`EPSG:4326`) | Same `3,350` ranked polygons with interior representative `(lat, lon)` points |

### Summary Results

| Metric | Value | Notes |
| :--- | :--- | :--- |
| Candidate change sites (`MMU >= 1,000 m²`, 8-connected) | **`3,350`** | `2,394` `building_footprint`, `779` `earthworks`, `162` `road`, `11` `paved_surface`, `4` `other` |
| Total candidate area (`EPSG:32642`) | **`12,176,200.0 m²`** (`1,217.62 ha`) | Strictly contained within `pilot_boundary.gpkg` |
| Validation: `diag_supported_detections` | **`2`** | Reference `construction_change` matched within `<= 10 m` |
| Validation: `diag_false_positives` | **`0`** | Reference `unchanged` falsely flagged (`0 / 10`) |
| Validation: `diag_missed_changes` | **`8`** | Reference `construction_change` not flagged by frozen baseline |
| Validation: `diag_correctly_unchanged` | **`10`** | Reference `unchanged` correctly left unflagged (`10 / 10`) |
| Validation: `diag_uncertain_cases` | **`6`** | Reference `uncertain` points (`VAL-21`..`VAL-26`), all counted here per challenge rules |

---

## Methodology & Honest Limitations

### Rule-Based Spectral Pipeline (`pipeline/`)
Thresholds in [`pipeline/config.json`](pipeline/config.json) were calibrated strictly on the 8 development examples (`DEV-01`..`DEV-08`) before freezing (`frozen_before_validation: true`) and before evaluating the 26 validation points (`VAL-01`..`VAL-26`):

1. **Cloud / Shadow / Water Masking ([`pipeline/detector.py`](pipeline/detector.py)):** Filters invalid Sentinel-2 SCL classes (`[0, 1, 3, 6, 8, 9, 10, 11]`), `nodata = 65535`, and water pixels (`MNDWI > 0.15`).
2. **Three-Branch Change Rule (`A_bsi_guard`):**
   - `branch_1_veg_to_built`: vegetation loss (`dNDVI <= -0.22`) paired with built-up increase (`dNDBI >= 0.14`), visible brightening (`dBright_vis >= 0.030`), and bounded bare-soil index (`bsi_2025 <= 0.12`, `dBSI <= 0.24`) to reject seasonal harvest clearing.
   - `branch_2_major_earthworks`: large vegetation loss (`dNDVI <= -0.20`) with strong visible brightening (`dBright_vis >= 0.080`, `bright_vis_2025 >= 0.195`, `B02_2025 >= 0.130`) and `dBSI <= 0.16`.
   - `branch_3_bright_structure`: non-vegetated bright structure emergence (`dBright_vis >= 0.050`, `bright_vis_2025 >= 0.190`, `B02_2025 >= 0.145`, `dNDBI <= -0.06`, `dBSI <= -0.02`, `dNDVI <= 0.02`).
3. **Component Extraction & Prioritization:** 8-connected components filtered to `area_m2 >= 1,000 m²` in `EPSG:32642`, typed heuristics (`building_footprint`, `earthworks`, `road`, `paved_surface`, `other`), and ranked using area, spectral change strength, and OpenStreetMap road proximity context.

### Metric Limitations
- **Conservative recall vs. precision trade-off:** The frozen BSI-guarded rule achieves **`0` false positives on unchanged validation points (`10 / 10` specificity)** and suppresses seasonal crop-harvest bare soil across the AOI (from `17.16%` to `2.31%` of pixels on dev analysis), but only captures **`2 / 10` (`supported_detections = 2`, `missed_changes = 8`)** of labeled construction changes in validation.
- **10 m spatial resolution & `1,000 m²` MMU:** Single detached buildings or narrow additions below `10` contiguous pixels (`1,000 m²`) and low-contrast dark roofs at `10 m` Sentinel-2 resolution are frequently missed by global optical thresholds.
- **Bitemporal snapshot limitation:** Comparing two August composites (`2023-08-17` vs `2025-08-16`) detects net surface difference only; it cannot determine exact start dates, construction stages, or whether work began before/after any permit issue date.
- **Uncertain cases:** All `6` reference points labeled `uncertain` (`VAL-21`..`VAL-26`) remain unverified ambiguities at 10 m resolution and are isolated under `diag_uncertain_cases` per challenge guidelines.

---

## Interactive Review Web UI (`web/` & `web/demo/`)

Zero-dependency vanilla HTML/CSS/ES-module web workspace with no external CDNs, tracking, or runtime network calls:

- **Primary Review Map ([`web/index.html`](web/index.html)):**
  - Dual-date HTML5 Canvas renderer (`Before · 2023-08-17`, `After · 2025-08-16`, and synchronized **Compare** swipe slider).
  - Precomputed zoom-level polygon caching for smooth pan/zoom across `3,350` sites.
  - Signal-category tabs (`All changes`, `Possible construction`: `2,567`, `Vegetation & other changes`: `783`), instant site ID/rank/type search, and site detail cards with plain-language `2023` / `2025` / `What changed?` summaries and spectral indices.
  - **Two-Date Construction-Site Area Estimate & Date-Bound Contours ([`web/footprint-utils.js`](web/footprint-utils.js)):** Keeps detector **`Changed area`** strictly separate from **`Construction site area (imagery estimate)`**. Verified manual/visual contours in [`handoff/map-data/construction_site_footprints.geojson`](handoff/map-data/construction_site_footprints.geojson) (EPSG:32642 areas rounded to `100 m²`, WGS84 vectors) bind strictly to matching date imagery and compare-pane clip regions (`2023-08-17` cyan dashed contour renders only on `Before` / left compare pane; `2025-08-16` rose solid contour renders only on `After` / right compare pane; `Hide/Show site contours` toggle; unassessed sites display `Not assessed · Unmapped` with zero `area_m2` substitution, and the app runs cleanly if the GeoJSON is absent).
    - Assessed clear example (`CHG-0008`, `1,308 m` outside validation/dev): `~37,800 m² (3.8 ha)` (`2023-08-17`) → `~407,300 m² (40.7 ha)` (`2025-08-16`), net change `+369,500 m² (+37.0 ha)`.
    - Assessed zero example (`CHG-0216`): `0 m²` / `0 m²` (`0` net change in inspected clear agricultural window).
    - Inspected ambiguous `null` examples (`CHG-0032`, `CHG-0146`, `RF-CHG-0035`): `Not assessed · Boundary unclear` (bare soil/grading or dense urban blocks unresolved at `10 m`).
  - **Optional Experimental Random Forest Switch (`AI candidates`):** Activates only when an optional precomputed GeoJSON (`handoff/map-data/yerdelta_rf_pure_v1.geojson`) is supplied locally; otherwise displays a non-blocking notice and leaves `Rule-based · 3,350` active.
- **Static AI Imagery Gallery ([`web/demo/index.html`](web/demo/index.html)):**
  - Side-by-side comparison viewer (`Original · 10 m`, `Bicubic`, and `ESA OpenSR`) with an accessible full-screen lightbox (`Escape`, backdrop click, focus restoration). Uses graceful `image unavailable` placeholders when derived PNG crops are omitted locally.
  - Prominently tagged **`AI-ENHANCED PREVIEW · NOT USED FOR DETECTION`**.
- **Synthetic Permit Check Demo ([`web/demo/permits.html`](web/demo/permits.html)):**
  - Demonstrates 2D polygon intersection (`>= 80%` overlap threshold) and date-window logic via [`web/demo/match.js`](web/demo/match.js) against illustrative rectangles in [`web/demo/demo_data.js`](web/demo/demo_data.js).
  - Prominently labeled **`SYNTHETIC PERMIT RECORDS · DEMO ONLY`** — all non-matching/expired outcomes stay strictly review-only (`No matching demo permit · Requires review`).

---

## ESA OpenSR & Random Forest Provenance (No Model Weights Committed)

- **ESA OpenSR LDSR-S2 Reference (No Binary Included):** No model checkpoint, live inference backend, or pre-rendered OpenSR PNG tiles are committed in this repository. Official upstream metadata for reproducing optional visualization previews locally:
  - **Upstream Repository & Config:** `https://github.com/ESAOpenSR/opensr-model` (`opensr_model/configs/config_10m.yaml`, `ckpt_version: "opensr-ldsrs2_v1_0_0.ckpt"`)
  - **Official Hugging Face Model Repo:** `https://huggingface.co/simon-donike/RS-SR-LTDF` (commit `511900900f6b94e0315d47f21f2a9d988d9d238d`, MIT License)
  - **Checkpoint URL:** `https://huggingface.co/simon-donike/RS-SR-LTDF/resolve/main/opensr-ldsrs2_v1_0_0.ckpt` (`1,130,715,795` bytes / ~1.05 GiB)
  - **Verified LFS SHA-256:** `e2621e3912eb7c14867c3d20c9029607ba941be8e166dc09621860fcac27dc3a`
  - **Scope Guardrail:** Synthetic super-resolution previews are illustrative visualizations only and are never used for detection or legal/permit status.
- **Experimental Random Forest Extension (No Weights Included):** `RF_10m_Spectral_Neighborhood.joblib` weights and `yerdelta_rf_pure_v1.geojson` are intentionally omitted because public redistribution clearance, origin documentation, and serialized format compatibility for public release are not finalized. They remain a separate local experiment outside the frozen Challenge 2 baseline deliverables in `outputs/`.

---

## Published vs. Intentionally Omitted Assets

| Asset / Path | Status in Public Repo | Rationale & Local Handling |
| :--- | :--- | :--- |
| `pipeline/*.py`, `pipeline/config.json`, `pipeline/requirements.txt` | **Included** | Original reproducible pipeline code |
| `web/*.html`, `web/*.css`, `web/*.js`, `web/demo/*.html`, `web/demo/*.js`, `web/LICENSES.md` | **Included** | Original UI source code (zero external URLs or secrets) |
| `outputs/{summary_metrics.csv,validation_results.csv,review_queue.geojson,candidate_sites.gpkg}` | **Included** | Required Stage 1 official deliverables |
| `handoff/map-data/construction_site_footprints.geojson`, `scripts/build_footprint_layer.py` | **Included** | Manual vector contours authored on Copernicus Sentinel-2B L2A with OSM ODbL context (regenerable locally from raw pack via `--mode map` + `build_footprint_layer.py`; UI also runs without it) |
| `tests/` (`*.py`, `*.js`, `*.mjs`), `handoff/DATA_ATTRIBUTION.md`, `README.md`, `.gitignore` | **Included** | Offline unit/schema/JS/contour tests and provenance docs |
| `UZSPACE_Antigravity_Input/` (raw Sentinel-2 TIFFs, SCL, GPKGs, PDF/DOCX) | **Omitted** | Challenge rule: never commit raw organizer data pack |
| `handoff/map-data/{before.png,after.png,imagery.json,review_queue.geojson}` | **Omitted** | ~19.4 MB derived GeoTIFF PNGs from the local challenge pack; regenerate locally via `--mode map` |
| `handoff/map-data/yerdelta_rf_pure_v1.geojson` & `*.joblib` / `*.ckpt` weights | **Omitted** | Experimental offline RF output & model binaries (no weights or unconfirmed redistribution artifacts committed) |
| `web/demo/imagery/*.png`, `web/demo/images/*.png` | **Omitted** | Derived Sentinel-2 TIFF crops and ESA OpenSR renders without audited third-party redistribution rights |
| `.serena/`, `.venv/`, `review/`, `work/`, `release/`, `handoff/preview/`, internal docs, `*.zip`, `.env*` | **Omitted** | Local environments, dev/review scratch notes, screenshots, and archives |

---

## Local Setup, Reproduction & Verification

### 1. Install Dependencies
```bash
python -m venv .venv
# Windows PowerShell: .venv\Scripts\Activate.ps1
# macOS/Linux:        source .venv/bin/activate
pip install -r pipeline/requirements.txt
```
*(Optional for JavaScript & contour tests: Node.js 18+.)*

### 2. Run Offline Tests & Verify Frozen `outputs/` (No Organizer Data Needed)
```bash
python -m unittest discover -s tests -v
python -m pipeline.verify_outputs
node tests/test_permit_demo.js
node tests/test_footprint_math.mjs
node tests/test_compare_contours.mjs
```
`pipeline.verify_outputs` validates all four frozen `outputs/` files (`EPSG:32642` / `EPSG:4326`, `3,350` sites, `MMU >= 1,000 m²`, interior representative points, `status == "requires_review"`, Top-20 unique explanations, `26` validation rows, and forbidden-term guardrails) cleanly without requiring proprietary inputs.

### 3. Generate Web Map Imagery & Run the Full Site Locally
1. Obtain the official Challenge 2 data pack (`uzspace_ch2_new_tashkent_pack`) and place it under:
   `UZSPACE_Antigravity_Input/uzspace_ch2_new_tashkent_pack/` (path configured in [`pipeline/config.json`](pipeline/config.json), already `.gitignore`d).
2. Optional Stage 0–1 checks & dev calibration:
   ```bash
   python -m pipeline.inspect_inputs
   python -m pipeline.calibrate_dev
   ```
3. Generate `handoff/map-data/` (`before.png`, `after.png`, `imagery.json`, `review_queue.geojson`) without modifying frozen `outputs/`:
   ```bash
   python -m pipeline.run_pipeline --mode map
   python scripts/build_footprint_layer.py
   python -m pipeline.verify_outputs --require-aoi --require-map-data
   ```
   *(To re-run the entire pipeline including regenerating `outputs/`, pass `--mode full`.)*
4. Launch a local static HTTP server from the repository root (browsers block ES modules over `file://`):
   ```bash
   python -m http.server 8080 --bind 127.0.0.1
   ```
   Open `http://127.0.0.1:8080/web/` in your browser (`AI Imagery`: `/web/demo/index.html`, `Permit Check`: `/web/demo/permits.html`).

---

## Data Provenance, Licenses & AI Disclosure

- **Satellite Imagery:** Contains modified **Copernicus Sentinel-2B Level-2A** data (`2023-08-17` scene `S2B_MSIL2A_20230817T061639_R034_T42TWL_20241023T145543`; `2025-08-16` scene `S2B_MSIL2A_20250816T061629_R034_T42TWL_20250816T083133`), processed via Microsoft Planetary Computer. Free and open under the Copernicus Data Policy. See [`handoff/DATA_ATTRIBUTION.md`](handoff/DATA_ATTRIBUTION.md) and [`web/LICENSES.md`](web/LICENSES.md).
- **Contextual Road Vectors:** Derived road-distance prioritization attributes (`road_dist_m`, `major_dist_m`, `priority_reason`) use **OpenStreetMap contributors** vector data (`osm_roads.gpkg`), licensed under the **Open Database License (ODbL)**.
- **AI Tooling & Synthetic Demo Disclosure:** AI coding assistants were used to help develop and test the pipeline and web interface. `web/demo/permits.html` uses an explicitly labeled synthetic permit register for UI/workflow demonstration only.
