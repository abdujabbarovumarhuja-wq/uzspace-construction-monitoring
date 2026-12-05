"""Stage 3: Export Web Mercator before/after PNGs, imagery.json, and verify georeferencing."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import geopandas as gpd
import numpy as np
import rasterio
from affine import Affine
from PIL import Image, ImageDraw
from pyproj import Transformer
from rasterio.enums import Resampling
from rasterio.features import geometry_mask
from rasterio.warp import calculate_default_transform, reproject

from pipeline.run_pipeline import GEOJSON_COLUMNS


def _reproject_rgb_to_3857(
    src_path: Path,
    dst_crs: str,
    dst_transform: Affine,
    dst_w: int,
    dst_h: int,
    nodata_val: float,
) -> tuple[np.ndarray, np.ndarray]:
    """Reproject B04, B03, B02 to EPSG:3857 on the shared grid. Returns (float_rgb, valid_mask)."""
    dst_rgb = np.full((3, dst_h, dst_w), np.nan, dtype=np.float32)
    with rasterio.open(src_path) as src:
        src_rgb = src.read([3, 2, 1]).astype(np.float32)
        src_rgb[src_rgb == nodata_val] = np.nan
        for idx in range(3):
            reproject(
                source=src_rgb[idx],
                destination=dst_rgb[idx],
                src_transform=src.transform,
                src_crs=src.crs,
                src_nodata=np.nan,
                dst_transform=dst_transform,
                dst_crs=dst_crs,
                dst_nodata=np.nan,
                resampling=Resampling.bilinear,
            )
    valid = np.all(np.isfinite(dst_rgb), axis=0)
    return dst_rgb / 10000.0, valid


def export_map_package(
    root_dir: Path,
    cfg: dict[str, Any],
    map_dir: Path,
    utm_gdf: gpd.GeoDataFrame,
) -> dict[str, Any]:
    map_dir.mkdir(parents=True, exist_ok=True)
    inputs = cfg["inputs"]
    map_cfg = cfg["map_export"]
    dst_crs = cfg["crs_web_mercator"]
    nodata_val = float(cfg["masking"]["nodata_s2"])

    with rasterio.open(root_dir / inputs["s2_2023"]) as ds23:
        raw_tf, raw_w, raw_h = calculate_default_transform(
            ds23.crs, dst_crs, ds23.width, ds23.height, *ds23.bounds
        )

    max_dim = int(map_cfg["max_dim_px"])
    if max(raw_w, raw_h) > max_dim:
        scale = max(raw_w, raw_h) / float(max_dim)
        dst_w = int(round(raw_w / scale))
        dst_h = int(round(raw_h / scale))
        dst_tf = Affine(
            raw_tf.a * (raw_w / float(dst_w)),
            0.0,
            raw_tf.c,
            0.0,
            raw_tf.e * (raw_h / float(dst_h)),
            raw_tf.f,
        )
    else:
        dst_w, dst_h, dst_tf = raw_w, raw_h, raw_tf

    aoi_3857 = gpd.read_file(root_dir / inputs["aoi"]).to_crs(dst_crs)
    aoi_mask_3857 = ~geometry_mask(
        aoi_3857.geometry,
        out_shape=(dst_h, dst_w),
        transform=dst_tf,
        invert=False,
    )

    rgb23, valid23 = _reproject_rgb_to_3857(
        root_dir / inputs["s2_2023"], dst_crs, dst_tf, dst_w, dst_h, nodata_val
    )
    rgb25, valid25 = _reproject_rgb_to_3857(
        root_dir / inputs["s2_2025"], dst_crs, dst_tf, dst_w, dst_h, nodata_val
    )

    shared_valid = aoi_mask_3857 & valid23 & valid25
    p_low, p_high = map_cfg["stretch_percentiles"]
    samples23 = rgb23[:, shared_valid]
    samples25 = rgb25[:, shared_valid]
    combined = np.concatenate([samples23, samples25], axis=1)
    lo = np.percentile(combined, p_low, axis=1).astype(np.float32)[:, None, None]
    hi = np.percentile(combined, p_high, axis=1).astype(np.float32)[:, None, None]

    def to_rgba(rgb: np.ndarray, valid_px: np.ndarray) -> Image.Image:
        norm = np.clip((rgb - lo) / np.maximum(hi - lo, 1e-5), 0.0, 1.0)
        norm = np.nan_to_num(norm, nan=0.0)
        u8 = (np.transpose(norm, (1, 2, 0)) * 255.0).round().astype(np.uint8)
        alpha = np.where(aoi_mask_3857 & valid_px, 255, 0).astype(np.uint8)
        rgba = np.dstack([u8, alpha])
        return Image.fromarray(rgba, mode="RGBA")

    im_before = to_rgba(rgb23, valid23)
    im_after = to_rgba(rgb25, valid25)
    before_path = map_dir / "before.png"
    after_path = map_dir / "after.png"
    im_before.save(before_path, optimize=True)
    im_after.save(after_path, optimize=True)

    # Exact outer raster corners in EPSG:3857 -> EPSG:4326 [[south, west], [north, east]]
    minx = dst_tf.c
    maxy = dst_tf.f
    maxx = dst_tf.c + dst_tf.a * dst_w
    miny = dst_tf.f + dst_tf.e * dst_h
    to_wgs = Transformer.from_crs(dst_crs, cfg["crs_geographic"], always_xy=True)
    west, south = to_wgs.transform(minx, miny)
    east, north = to_wgs.transform(maxx, maxy)

    imagery_meta = {
        "before": "before.png",
        "after": "after.png",
        "period_1": cfg["period_1"],
        "period_2": cfg["period_2"],
        "bounds": [
            [round(float(south), 8), round(float(west), 8)],
            [round(float(north), 8), round(float(east), 8)],
        ],
    }
    imagery_path = map_dir / "imagery.json"
    with open(imagery_path, "w", encoding="utf-8") as f:
        json.dump(imagery_meta, f, indent=2)

    # Georeferencing verification on top candidate CHG-0001
    top = utm_gdf.iloc[0]
    to_3857 = Transformer.from_crs(cfg["crs_projected"], dst_crs, always_xy=True)
    top_rep_utm = top.geometry.representative_point()
    top_mx, top_my = to_3857.transform(top_rep_utm.x, top_rep_utm.y)
    px_col_3857 = (top_mx - dst_tf.c) / dst_tf.a
    px_row_3857 = (top_my - dst_tf.f) / dst_tf.e

    # Check linear WGS84 interpolation via imagery.json bounds (how Leaflet ImageOverlay maps EPSG:3857 PNG?
    # Note: Leaflet L.imageOverlay stretches linearly in EPSG:3857 meters when bounds are lat/lon on a Web Mercator map!)
    # Verify both exact EPSG:3857 corner mapping and pixel alignment:
    px_col_json = (top["lon"] - west) / (east - west) * dst_w
    # In Web Mercator, y is linear in mercator_y, NOT linear in lat; check discrepancy across this 22 km span:
    px_row_json_linear_lat = (north - top["lat"]) / (north - south) * dst_h
    merc_y_s, merc_y_n = miny, maxy
    px_row_merc = (merc_y_n - top_my) / (merc_y_n - merc_y_s) * dst_h

    # Render alignment verification crop in handoff/preview/overlay_check.png
    _render_overlay_check(
        im_before, im_after, dst_tf, dst_w, dst_h, top, to_3857,
        root_dir / "handoff" / "preview" / "overlay_check.png",
    )

    return {
        "png_width": dst_w,
        "png_height": dst_h,
        "bounds_wgs84": imagery_meta["bounds"],
        "chg0001_px_3857": [round(px_col_3857, 2), round(px_row_3857, 2)],
        "chg0001_px_merc_from_bounds": [round(px_col_json, 2), round(px_row_merc, 2)],
        "chg0001_lon_diff_px": round(abs(px_col_3857 - px_col_json), 4),
        "chg0001_merc_y_diff_px": round(abs(px_row_3857 - px_row_merc), 4),
        "chg0001_linear_lat_offset_px": round(abs(px_row_3857 - px_row_json_linear_lat), 2),
    }


def _render_overlay_check(
    im_before: Image.Image,
    im_after: Image.Image,
    dst_tf: Affine,
    dst_w: int,
    dst_h: int,
    top_row: Any,
    to_3857: Transformer,
    out_png: Path,
) -> None:
    geom = top_row.geometry
    minx_u, miny_u, maxx_u, maxy_u = geom.bounds
    pad_m = 500.0
    x0_m, y1_m = to_3857.transform(minx_u - pad_m, maxy_u + pad_m)
    x1_m, y0_m = to_3857.transform(maxx_u + pad_m, miny_u - pad_m)

    c0 = max(0, int((x0_m - dst_tf.c) / dst_tf.a))
    c1 = min(dst_w, int(np.ceil((x1_m - dst_tf.c) / dst_tf.a)))
    r0 = max(0, int((y1_m - dst_tf.f) / dst_tf.e))
    r1 = min(dst_h, int(np.ceil((y0_m - dst_tf.f) / dst_tf.e)))

    crop_b = im_before.crop((c0, r0, c1, r1)).convert("RGB")
    crop_a = im_after.crop((c0, r0, c1, r1)).convert("RGB")
    scale = 4
    cw, ch = crop_b.size
    crop_b = crop_b.resize((cw * scale, ch * scale), Image.NEAREST)
    crop_a = crop_a.resize((cw * scale, ch * scale), Image.NEAREST)

    canvas = Image.new("RGB", (cw * scale * 2 + 12, ch * scale + 34), (16, 18, 22))
    canvas.paste(crop_b, (0, 34))
    canvas.paste(crop_a, (cw * scale + 12, 34))
    draw = ImageDraw.Draw(canvas)
    draw.text((8, 9), f"EPSG:3857 before.png + {top_row['site_id']}", fill=(255, 255, 255))
    draw.text((cw * scale + 20, 9), f"EPSG:3857 after.png + {top_row['site_id']} rep_pt", fill=(255, 255, 255))

    polys = list(geom.geoms) if geom.geom_type == "MultiPolygon" else [geom]
    for poly in polys:
        pts_l, pts_r = [], []
        for x, y in poly.exterior.coords:
            mx, my = to_3857.transform(x, y)
            px = ((mx - dst_tf.c) / dst_tf.a - c0) * scale
            py = ((my - dst_tf.f) / dst_tf.e - r0) * scale + 34
            pts_l.append((px, py))
            pts_r.append((px + cw * scale + 12, py))
        if len(pts_l) >= 2:
            draw.line(pts_l, fill=(0, 230, 255), width=2)
            draw.line(pts_r, fill=(0, 230, 255), width=2)

    rep_mx, rep_my = to_3857.transform(top_row.geometry.representative_point().x, top_row.geometry.representative_point().y)
    rpx = ((rep_mx - dst_tf.c) / dst_tf.a - c0) * scale
    rpy = ((rep_my - dst_tf.f) / dst_tf.e - r0) * scale + 34
    for ox in [0, cw * scale + 12]:
        draw.ellipse((ox + rpx - 4, rpy - 4, ox + rpx + 4, rpy + 4), fill=(255, 60, 60), outline=(255, 255, 255))

    out_png.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(out_png)
