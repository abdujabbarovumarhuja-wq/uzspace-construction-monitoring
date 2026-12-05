# Imagery & Context Data Attribution (`handoff/map-data/`)

## Satellite Imagery Provenance (Copernicus Sentinel-2B L2A)
- **Period 1 (`before.png`):** `2023-08-17` — Scene ID `S2B_MSIL2A_20230817T061639_R034_T42TWL_20241023T145543` (`2023-08-17T06:16:39.024000Z`, Relative Orbit `R034`, Tile `42TWL`, 100% cloud-free in AOI).
- **Period 2 (`after.png`):** `2025-08-16` — Scene ID `S2B_MSIL2A_20250816T061629_R034_T42TWL_20250816T083133` (`2025-08-16T06:16:29.024000Z`, Relative Orbit `R034`, Tile `42TWL`, 100% cloud-free in AOI).
- **Processing Notes:** Both PNGs are derived from true-color bands (`B04, B03, B02`) reprojected to Web Mercator (`EPSG:3857`) on an identical grid using bilinear resampling and a single shared 2nd–98th percentile radiometric stretch across both dates within the New Tashkent AOI.
- **License / Terms of Use:** Contains modified Copernicus Sentinel data [2023, 2025], processed via Microsoft Planetary Computer. Free and open under the Copernicus Data Policy.

## Contextual Vector Layers (Prioritization Context Only)
- **OpenStreetMap Roads:** OpenStreetMap contributors, licensed under the Open Database License (ODbL). Used strictly for road-proximity prioritization (`is_drivable` / major road distance). Never treated as evidence of permit status.

## Operational & Legal Guardrail
- Every flagged feature in `review_queue.geojson` carries `status = "requires_review"`.
- Detected 10 m optical surface changes indicate physical land-surface change only and **do not** establish whether construction is permitted or unpermitted.

## Precomputed Optional Layers & Omitted Derived Binary Assets
- **Derived Web Map Assets (`handoff/map-data/`):** `before.png`, `after.png`, `imagery.json`, and `review_queue.geojson` are intentionally omitted from the public Git history because `before.png`/`after.png` are generated directly from the local challenge GeoTIFF pack (`UZSPACE_Antigravity_Input/`). Regenerate them locally at any time after downloading the challenge pack via `python -m pipeline.run_pipeline --mode map`.
- **Optional Experimental Random Forest Layer (`handoff/map-data/yerdelta_rf_pure_v1.geojson`):** Not included in this repository (experimental offline layer without an audited public redistribution release or in-repo training script). If placed locally in `handoff/map-data/`, the `AI candidates` button in `web/` loads it lazily; otherwise `Rule-based · 3,350` operates standalone and displays a non-blocking notice on click.
- **Optional AI Imagery Demo PNGs (`web/demo/imagery/*.png`, `web/demo/images/*.png`):** Omitted from the public repository because they consist of local Sentinel-2 GeoTIFF crops and ESA OpenSR renders without audited third-party redistribution clearance. The `web/demo/index.html` and `web/demo/permits.html` pages preserve full code, attribution, and synthetic permit demonstration mechanics with graceful placeholders when PNG crops are absent.
