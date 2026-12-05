"""Stage 5: Comprehensive verification of all pipeline outputs and optional local map-data artifacts."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import geopandas as gpd
import pandas as pd
from PIL import Image
from shapely import make_valid
from shapely.geometry import Point
from shapely.ops import unary_union

ROOT = Path(__file__).resolve().parent.parent
FORBIDDEN = ("illegal", "unpermitted")
REQUIRED_MAP_DATA = {"after.png", "before.png", "imagery.json", "review_queue.geojson"}


def verify_map_data(map_dir: Path, out_gj: gpd.GeoDataFrame) -> dict[str, object]:
    """Validate handoff/map-data required files while allowing extra optional layers."""
    if not map_dir.is_dir():
        raise AssertionError(f"Missing map-data directory: {map_dir}")
    present = {f.name for f in map_dir.iterdir() if f.is_file()}
    missing = sorted(REQUIRED_MAP_DATA - present)
    assert not missing, f"Missing required map-data files: {missing}"
    extra = sorted(present - REQUIRED_MAP_DATA)

    map_gj = gpd.read_file(map_dir / "review_queue.geojson")
    assert str(map_gj.crs) == "EPSG:4326", f"Map GeoJSON CRS={map_gj.crs}"
    assert len(map_gj) == len(out_gj), "Map GeoJSON site count mismatch"
    assert list(map_gj["site_id"]) == list(out_gj["site_id"]), "Map GeoJSON site_id order mismatch"

    map_txt = (map_dir / "review_queue.geojson").read_text(encoding="utf-8").lower()
    for bad in FORBIDDEN:
        assert bad not in map_txt, f"Forbidden term '{bad}' found in {map_dir / 'review_queue.geojson'}"

    with Image.open(map_dir / "before.png") as ib, Image.open(map_dir / "after.png") as ia:
        assert ib.size == ia.size and ib.mode == "RGBA" and ia.mode == "RGBA"
        png_size = list(ib.size)
    with open(map_dir / "imagery.json", encoding="utf-8") as f:
        ij = json.load(f)
    assert set(ij.keys()) == {"before", "after", "period_1", "period_2", "bounds"}
    (s, w), (n, e) = ij["bounds"]
    assert 41.0 < s < n < 42.0 and 69.0 < w < e < 70.0

    return {
        "map_data_verified": True,
        "png_size": png_size,
        "imagery_bounds": ij["bounds"],
        "optional_map_files": extra,
    }


def verify(
    root: Path = ROOT,
    *,
    require_aoi: bool = False,
    require_map_data: bool = False,
) -> dict[str, object]:
    with open(root / "pipeline" / "config.json", encoding="utf-8") as f:
        cfg = json.load(f)
    assert cfg.get("frozen_before_validation") is True, "Config must be frozen"

    gpkg = gpd.read_file(root / "outputs" / "candidate_sites.gpkg")
    out_gj = gpd.read_file(root / "outputs" / "review_queue.geojson")
    summary_df = pd.read_csv(root / "outputs" / "summary_metrics.csv")
    val_df = pd.read_csv(root / "outputs" / "validation_results.csv")

    summary = dict(zip(summary_df["metric"], summary_df["value"]))

    # 1. CRS & Counts & ID parity
    assert str(gpkg.crs) == "EPSG:32642", f"GPKG CRS={gpkg.crs}"
    assert str(out_gj.crs) == "EPSG:4326", f"GeoJSON CRS={out_gj.crs}"

    n_sites = len(gpkg)
    assert n_sites == len(out_gj) == int(summary["candidate_change_sites_count"]), "Site count mismatch"
    assert list(gpkg["site_id"]) == list(out_gj["site_id"]), "site_id mismatch/order"
    assert len(set(gpkg["site_id"])) == n_sites, "Duplicate site_id"

    # 2. Area & MMU & Geometry validity & Optional/Local AOI containment
    assert bool(gpkg.geometry.is_valid.all()), "Invalid GPKG geometry"
    assert bool(out_gj.geometry.is_valid.all()), "Invalid GeoJSON geometry"
    assert bool((gpkg["area_m2"] >= float(cfg["detection_rule"]["mmu_m2"])).all()), "Polygon below MMU"

    aoi_path = root / cfg["inputs"]["aoi"]
    aoi_checked = False
    if aoi_path.exists():
        aoi = gpd.read_file(aoi_path)
        aoi_union = make_valid(unary_union(aoi.geometry))
        assert bool(gpkg.geometry.covered_by(aoi_union).all()), "Polygon outside AOI"
        aoi_checked = True
    elif require_aoi:
        raise FileNotFoundError(f"Required local organizer AOI file not found: {aoi_path}")

    total_m2 = round(float(gpkg["area_m2"].sum()), 1)
    total_ha = round(total_m2 / 10000.0, 2)
    assert abs(total_m2 - float(summary["candidate_change_total_area_m2"])) < 1.0, "Total m2 mismatch"
    assert abs(total_ha - float(summary["candidate_change_total_area_ha"])) < 0.05, "Total ha mismatch"

    # 3. WGS84 coords & representative point strictly inside polygon
    assert bool(((out_gj["lon"] > 69.0) & (out_gj["lon"] < 70.0)).all()), "Unexpected lon range"
    assert bool(((out_gj["lat"] > 41.0) & (out_gj["lat"] < 42.0)).all()), "Unexpected lat range"
    for row in out_gj.itertuples():
        pt = Point(row.lon, row.lat)
        assert row.geometry.buffer(1e-7).contains(pt), f"Representative point outside geometry for {row.site_id}"

    # 4. Legal guardrails & Top-20 unique priority_reason
    assert bool((gpkg["status"] == "requires_review").all())
    assert bool((out_gj["status"] == "requires_review").all())
    top_n = min(20, n_sites)
    top_reasons = list(out_gj["priority_reason"].iloc[:top_n])
    assert len(set(top_reasons)) == top_n and all(bool(str(r).strip()) for r in top_reasons), "Top-20 reasons not unique"

    for p in [
        root / "outputs" / "summary_metrics.csv",
        root / "outputs" / "validation_results.csv",
        root / "outputs" / "review_queue.geojson",
    ]:
        txt = p.read_text(encoding="utf-8").lower()
        for bad in FORBIDDEN:
            assert bad not in txt, f"Forbidden term '{bad}' found in {p}"

    # 5. Validation results check
    assert list(val_df.columns) == ["point_id", "suggested_label", "model_output", "category"]
    assert len(val_df) == 26
    cat_counts = val_df["category"].value_counts().to_dict()
    assert sum(cat_counts.values()) == 26
    assert int(summary["diag_supported_detections"]) == cat_counts.get("supported_detections", 0)
    assert int(summary["diag_false_positives"]) == cat_counts.get("false_positives", 0)
    assert int(summary["diag_missed_changes"]) == cat_counts.get("missed_changes", 0)
    assert int(summary["diag_correctly_unchanged"]) == cat_counts.get("correctly_unchanged", 0)
    assert int(summary["diag_uncertain_cases"]) == cat_counts.get("uncertain_cases", 0)
    uncertain_rows = val_df[val_df["suggested_label"] == "uncertain"]
    assert bool((uncertain_rows["category"] == "uncertain_cases").all()), "Uncertain rule violated"

    # 6. Optional local map-data check (allows extra optional layers like experimental RF GeoJSON)
    map_dir = root / "handoff" / "map-data"
    has_required_map_data = map_dir.is_dir() and REQUIRED_MAP_DATA.issubset({f.name for f in map_dir.iterdir() if f.is_file()})
    if require_map_data or has_required_map_data:
        map_info = verify_map_data(map_dir, out_gj)
    else:
        map_info = {
            "map_data_verified": False,
            "map_data_note": "Skipped (generated locally via python -m pipeline.run_pipeline --mode map; pass --require-map-data to enforce).",
        }

    return {
        "verified": True,
        "aoi_containment_checked": aoi_checked,
        "candidate_sites": n_sites,
        "total_area_m2": total_m2,
        "total_area_ha": total_ha,
        "validation_total": len(val_df),
        "validation_categories": cat_counts,
        **map_info,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Verify official Challenge 2 outputs and optional local map-data assets.")
    parser.add_argument("--require-aoi", action="store_true", help="Fail if local organizer pilot_boundary.gpkg is absent.")
    parser.add_argument("--require-map-data", action="store_true", help="Fail if generated handoff/map-data/ assets are absent.")
    args = parser.parse_args()
    result = verify(ROOT, require_aoi=args.require_aoi, require_map_data=args.require_map_data)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
