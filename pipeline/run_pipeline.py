"""Single-command CLI for the UZSPACE Challenge 2 New Tashkent Sentinel-2 pipeline."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import geopandas as gpd
import numpy as np
import rasterio
from PIL import Image, ImageDraw
from rasterio.windows import Window

from pipeline.detector import run_detection

ROOT = Path(__file__).resolve().parent.parent

GEOJSON_COLUMNS = [
    "site_id",
    "lat",
    "lon",
    "area_m2",
    "period_1",
    "period_2",
    "priority_rank",
    "priority_reason",
    "status",
    "evidence_note",
    "change_type",
    "confidence",
    "sensors_used",
    "geometry",
]


def write_clean_geojson(wgs_gdf: gpd.GeoDataFrame, out_path: Path) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    clean_gdf = wgs_gdf[GEOJSON_COLUMNS].copy()
    if out_path.exists():
        out_path.unlink()
    clean_gdf.to_file(out_path, driver="GeoJSON")


def render_top_site_preview(root_dir: Path, cfg: dict, utm_gdf: gpd.GeoDataFrame, out_png: Path) -> None:
    """Render side-by-side 2023 vs 2025 true-color RGB crop around CHG-0001."""
    top_row = utm_gdf.iloc[0]
    geom = top_row.geometry
    minx, miny, maxx, maxy = geom.bounds
    pad_m = 450.0

    with rasterio.open(root_dir / cfg["inputs"]["s2_2023"]) as ds23, \
         rasterio.open(root_dir / cfg["inputs"]["s2_2025"]) as ds25:
        tf = ds23.transform
        r_min, c_min = rasterio.transform.rowcol(tf, minx - pad_m, maxy + pad_m)
        r_max, c_max = rasterio.transform.rowcol(tf, maxx + pad_m, miny - pad_m)
        r0 = max(0, min(r_min, r_max))
        r1 = min(ds23.height, max(r_min, r_max))
        c0 = max(0, min(c_min, c_max))
        c1 = min(ds23.width, max(c_min, c_max))
        win = Window(c0, r0, c1 - c0, r1 - r0)
        b23 = ds23.read([3, 2, 1], window=win).astype(np.float32) / 10000.0
        b25 = ds25.read([3, 2, 1], window=win).astype(np.float32) / 10000.0
        win_tf = ds23.window_transform(win)

    both = np.concatenate([b23.reshape(3, -1), b25.reshape(3, -1)], axis=1)
    p2 = np.percentile(both, 2, axis=1)[:, None, None]
    p98 = np.percentile(both, 98, axis=1)[:, None, None]

    def stretch(arr: np.ndarray) -> np.ndarray:
        norm = np.clip((arr - p2) / np.maximum(p98 - p2, 1e-5), 0.0, 1.0)
        return (np.transpose(norm, (1, 2, 0)) * 255.0).astype(np.uint8)

    rgb23 = stretch(b23)
    rgb25 = stretch(b25)
    scale = 4
    h, w = rgb23.shape[:2]
    im23 = Image.fromarray(rgb23).resize((w * scale, h * scale), Image.NEAREST)
    im25 = Image.fromarray(rgb25).resize((w * scale, h * scale), Image.NEAREST)

    canvas = Image.new("RGB", (w * scale * 2 + 12, h * scale + 36), (18, 20, 24))
    canvas.paste(im23, (0, 36))
    canvas.paste(im25, (w * scale + 12, 36))
    draw = ImageDraw.Draw(canvas)
    draw.text((8, 10), f"{top_row['site_id']} | 2023-08-17 | area={top_row['area_m2']:,.0f} m2", fill=(255, 255, 255))
    draw.text((w * scale + 20, 10), f"{top_row['site_id']} | 2025-08-16 | status={top_row['status']}", fill=(255, 255, 255))

    polys = list(geom.geoms) if geom.geom_type == "MultiPolygon" else [geom]
    for poly in polys:
        pts_left = []
        pts_right = []
        for x, y in poly.exterior.coords:
            rr, cc = rasterio.transform.rowcol(win_tf, x, y)
            px_x = cc * scale
            px_y = rr * scale + 36
            pts_left.append((px_x, px_y))
            pts_right.append((px_x + w * scale + 12, px_y))
        if len(pts_left) >= 2:
            draw.line(pts_left, fill=(255, 210, 0), width=2)
            draw.line(pts_right, fill=(255, 210, 0), width=2)

    out_png.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(out_png)


def main() -> None:
    parser = argparse.ArgumentParser(description="UZSPACE Challenge 2 Change Detection CLI")
    parser.add_argument("--mode", choices=["preview", "map", "full"], default="full")
    parser.add_argument("--config", type=Path, default=Path("pipeline/config.json"))
    args = parser.parse_args()

    cfg_path = args.config if args.config.is_absolute() else (ROOT / args.config)
    with open(cfg_path, encoding="utf-8") as f:
        cfg = json.load(f)

    utm_gdf, wgs_gdf, stats = run_detection(ROOT, cfg)
    print(json.dumps({"stage": "detection", **stats}, indent=2))

    if args.mode == "preview":
        preview_geojson = ROOT / "handoff" / "preview" / "review_queue.geojson"
        write_clean_geojson(wgs_gdf, preview_geojson)
        render_top_site_preview(ROOT, cfg, utm_gdf, ROOT / "handoff" / "preview" / "top_site_check.png")
        top = utm_gdf.iloc[0]
        print(
            f"Preview saved: {preview_geojson} | sites={len(wgs_gdf)} | "
            f"top={top['site_id']} area_m2={top['area_m2']} lat={top['lat']} lon={top['lon']}"
        )
        return

    if args.mode in ("map", "full"):
        from pipeline.map_export import export_map_package

        map_dir = ROOT / "handoff" / "map-data"
        write_clean_geojson(wgs_gdf, map_dir / "review_queue.geojson")
        map_info = export_map_package(ROOT, cfg, map_dir, utm_gdf)
        print(json.dumps({"stage": "map_export", **map_info}, indent=2))

    if args.mode == "full":
        if not cfg.get("frozen_before_validation", False):
            raise RuntimeError("Refusing validation export: config frozen_before_validation must be true.")
        from pipeline.validate import export_final_outputs_and_validate

        val_summary = export_final_outputs_and_validate(ROOT, cfg, utm_gdf, wgs_gdf, stats)
        print(json.dumps({"stage": "validation_and_outputs", **val_summary}, indent=2))


if __name__ == "__main__":
    main()
