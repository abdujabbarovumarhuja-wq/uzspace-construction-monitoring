"""Stage 4: Frozen-config 26-point validation diagnostic and final outputs/ export."""

from __future__ import annotations

import csv
from pathlib import Path
from typing import Any

import geopandas as gpd
import numpy as np
import pandas as pd
import rasterio

from pipeline.detector import compute_indices
from pipeline.run_pipeline import write_clean_geojson


def _map_category(suggested_label: str, flagged: bool) -> str:
    if suggested_label == "uncertain":
        return "uncertain_cases"
    if suggested_label == "construction_change":
        return "supported_detections" if flagged else "missed_changes"
    if suggested_label == "unchanged":
        return "false_positives" if flagged else "correctly_unchanged"
    raise ValueError(f"Unexpected suggested_label: {suggested_label}")


def export_final_outputs_and_validate(
    root_dir: Path,
    cfg: dict[str, Any],
    utm_gdf: gpd.GeoDataFrame,
    wgs_gdf: gpd.GeoDataFrame,
    stats: dict[str, Any],
) -> dict[str, Any]:
    if not cfg.get("frozen_before_validation", False):
        raise RuntimeError("Config must have frozen_before_validation=true before reading validation points.")

    out_dir = root_dir / "outputs"
    out_dir.mkdir(parents=True, exist_ok=True)

    # 1. Export outputs/candidate_sites.gpkg (EPSG:32642) & outputs/review_queue.geojson (EPSG:4326)
    gpkg_path = out_dir / "candidate_sites.gpkg"
    if gpkg_path.exists():
        gpkg_path.unlink()
    utm_gdf.to_file(gpkg_path, driver="GPKG", layer="candidate_sites")

    geojson_path = out_dir / "review_queue.geojson"
    write_clean_geojson(wgs_gdf, geojson_path)

    # 2. Load and cross-check 26 validation points
    val_gpkg = gpd.read_file(root_dir / cfg["inputs"]["validation_gpkg"])
    val_csv = pd.read_csv(root_dir / cfg["inputs"]["validation_csv"])

    assert len(val_gpkg) == 26 and len(val_csv) == 26, (
        f"Expected 26 validation rows, got gpkg={len(val_gpkg)}, csv={len(val_csv)}"
    )
    assert str(val_gpkg.crs) == cfg["crs_projected"], f"Unexpected validation CRS: {val_gpkg.crs}"

    gpkg_pairs = dict(zip(val_gpkg["point_id"], val_gpkg["suggested_label"]))
    csv_pairs = dict(zip(val_csv["point_id"], val_csv["suggested_label"]))
    assert gpkg_pairs == csv_pairs, "Mismatch between validation_points.gpkg and validation_points.csv"

    # Extract pixel spectral deltas at the 26 validation points for diagnostic error notes only
    with rasterio.open(root_dir / cfg["inputs"]["s2_2023"]) as ds23, \
         rasterio.open(root_dir / cfg["inputs"]["s2_2025"]) as ds25:
        arr23 = ds23.read()
        arr25 = ds25.read()
        tf = ds23.transform
    idx23 = compute_indices(arr23, scale=float(cfg["masking"]["reflectance_scale"]))
    idx25 = compute_indices(arr25, scale=float(cfg["masking"]["reflectance_scale"]))

    match_dist_m = float(cfg["validation"]["match_distance_m"])
    site_geoms = list(utm_gdf.geometry.values)
    site_ids = list(utm_gdf["site_id"].values)
    site_areas = list(utm_gdf["area_m2"].values)

    val_rows = []
    diag_rows = []
    counts = {
        "supported_detections": 0,
        "false_positives": 0,
        "missed_changes": 0,
        "correctly_unchanged": 0,
        "uncertain_cases": 0,
    }

    for _, vrow in val_gpkg.sort_values("point_id").iterrows():
        pt = vrow.geometry
        dists = np.array([pt.distance(g) for g in site_geoms], dtype=np.float64)
        min_idx = int(np.argmin(dists))
        min_dist = float(dists[min_idx])
        flagged = min_dist <= match_dist_m
        model_output = "requires_review" if flagged else "not_flagged"
        s_label = str(vrow["suggested_label"])
        category = _map_category(s_label, flagged)
        counts[category] += 1

        val_rows.append({
            "point_id": vrow["point_id"],
            "suggested_label": s_label,
            "model_output": model_output,
            "category": category,
        })

        rr, cc = rasterio.transform.rowcol(tf, pt.x, pt.y)
        diag_rows.append({
            "point_id": vrow["point_id"],
            "stratum": vrow.get("stratum", ""),
            "suggested_label": s_label,
            "model_output": model_output,
            "category": category,
            "min_dist_m": round(min_dist, 2),
            "nearest_site_id": site_ids[min_idx],
            "nearest_site_area_m2": site_areas[min_idx],
            "patch_area_m2": vrow.get("patch_area_m2", ""),
            "dndvi": round(float(idx25["ndvi"][rr, cc] - idx23["ndvi"][rr, cc]), 3),
            "dndbi": round(float(idx25["ndbi"][rr, cc] - idx23["ndbi"][rr, cc]), 3),
            "dbright": round(float(idx25["bright_vis"][rr, cc] - idx23["bright_vis"][rr, cc]), 3),
            "dbsi": round(float(idx25["bsi"][rr, cc] - idx23["bsi"][rr, cc]), 3),
            "b02_25": round(float(idx25["b02"][rr, cc]), 3),
            "bright25": round(float(idx25["bright_vis"][rr, cc]), 3),
            "bsi_25": round(float(idx25["bsi"][rr, cc]), 3),
            "lon": vrow.get("lon", ""),
            "lat": vrow.get("lat", ""),
        })

    assert sum(counts.values()) == 26, f"Validation category sum != 26: {counts}"

    val_out_path = out_dir / "validation_results.csv"
    pd.DataFrame(val_rows).to_csv(val_out_path, index=False)

    diag_out_path = root_dir / "handoff" / "validation_diagnostics.csv"
    diag_out_path.parent.mkdir(parents=True, exist_ok=True)
    pd.DataFrame(diag_rows).to_csv(diag_out_path, index=False)

    # 3. Write outputs/summary_metrics.csv matching 05_templates/summary_metrics_template.csv
    summary_rows = [
        ("candidate_change_sites_count", stats["candidate_change_sites_count"], "count", "Minimum Mapping Unit >= 1000 m2 in EPSG:32642 (8-connected)"),
        ("candidate_change_total_area_m2", stats["candidate_change_total_area_m2"], "m2", "Computed in EPSG:32642 strictly inside pilot_boundary.gpkg"),
        ("candidate_change_total_area_ha", stats["candidate_change_total_area_ha"], "ha", "Total area divided by 10000"),
        ("diag_supported_detections", counts["supported_detections"], "count", "Reference=construction_change / Queue=requires_review (<=10 m)"),
        ("diag_false_positives", counts["false_positives"], "count", "Reference=unchanged / Queue=requires_review (<=10 m)"),
        ("diag_missed_changes", counts["missed_changes"], "count", "Reference=construction_change / Not flagged"),
        ("diag_correctly_unchanged", counts["correctly_unchanged"], "count", "Reference=unchanged / Not flagged"),
        ("diag_uncertain_cases", counts["uncertain_cases"], "count", "Reference=uncertain (all 6 points counted here per Challenge rules)"),
    ]
    summary_path = out_dir / "summary_metrics.csv"
    with open(summary_path, "w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        writer.writerow(["metric", "value", "unit", "notes"])
        writer.writerows(summary_rows)

    return {
        "counts": counts,
        "validation_total": sum(counts.values()),
        "outputs": [str(gpkg_path), str(geojson_path), str(val_out_path), str(summary_path)],
    }
