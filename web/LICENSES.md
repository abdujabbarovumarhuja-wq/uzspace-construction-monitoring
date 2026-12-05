# Licenses & Data Attribution (`web/`)

## 1. Software & Libraries
- **Runtime Dependencies:** None. The YerDelta web application uses vanilla HTML5, CSS3, ES2022 JavaScript modules, and the browser-native HTML5 2D Canvas API with zero third-party packages, zero CDN imports, and zero external fonts.
- **Application Code (`web/`):** Developed for UZSPACE Hackathon Challenge 2 (MIT / hackathon open submission).

## 2. Satellite Imagery Attribution
- **Source:** Copernicus Sentinel-2B Level-2A (`2023-08-17` vs `2025-08-16`), 10 m spatial resolution, clipped to the New Tashkent pilot boundary and reprojected to Web Mercator (`EPSG:3857`) for web display (`before.png`, `after.png`, `imagery.json`).
  - Period 1 Scene ID: `S2B_MSIL2A_20230817T061639_R034_T42TWL_20241023T145543`
  - Period 2 Scene ID: `S2B_MSIL2A_20250816T061629_R034_T42TWL_20250816T083133`
- **License:** Contains modified Copernicus Sentinel data [2023, 2025], processed via Microsoft Planetary Computer. Free and open under the **Copernicus Data Policy**.

## 3. Contextual Vector Attribution
- **Road Proximity Context:** OpenStreetMap contributors (`03_context/osm_roads.gpkg`), used exclusively during upstream pipeline prioritization (`priority_rank` / `priority_reason`), licensed under the **Open Database License (ODbL)**.

## 4. Operational Notice
`Satellite imagery flags changes for review; it does not establish permit status.`
