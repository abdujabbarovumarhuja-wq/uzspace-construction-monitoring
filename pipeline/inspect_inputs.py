"""Stage 1: Verify Sentinel-2 rasters, SCL masks, AOI, dev examples, and OSM context.

Strictly does NOT read or open validation_points.csv or validation_points.gpkg.
"""

from __future__ import annotations

import json
from pathlib import Path

import geopandas as gpd
import numpy as np
import rasterio
from rasterio.features import geometry_mask

ROOT = Path(__file__).resolve().parent.parent
PACK_DIR = ROOT / "UZSPACE_Antigravity_Input" / "uzspace_ch2_new_tashkent_pack"

RASTERS = {
    "s2_2023": PACK_DIR / "02_sentinel2" / "s2_20230817_10m_6band.tif",
    "s2_2025": PACK_DIR / "02_sentinel2" / "s2_20250816_10m_6band.tif",
    "scl_2023": PACK_DIR / "02_sentinel2" / "s2_20230817_scl.tif",
    "scl_2025": PACK_DIR / "02_sentinel2" / "s2_20250816_scl.tif",
}

VECTORS = {
    "aoi": PACK_DIR / "01_aoi" / "pilot_boundary.gpkg",
    "dev": PACK_DIR / "04_validation" / "dev_examples.gpkg",
    "osm_roads": PACK_DIR / "03_context" / "osm_roads.gpkg",
    "osm_buildings": PACK_DIR / "03_context" / "osm_buildings.gpkg",
}

INVALID_SCL_CORE = {0, 1, 3, 8, 9, 10, 11}


def phase_correlation_shift(img_a: np.ndarray, img_b: np.ndarray) -> tuple[float, float, float]:
    """Estimate (dy, dx) sub-pixel shift and peak correlation between two 2D float arrays."""
    a = img_a.astype(np.float64) - np.mean(img_a)
    b = img_b.astype(np.float64) - np.mean(img_b)
    fa = np.fft.fft2(a)
    fb = np.fft.fft2(b)
    cross_power = fa * np.conj(fb)
    denom = np.abs(cross_power)
    cross_power = np.where(denom > 1e-12, cross_power / denom, 0.0)
    corr = np.real(np.fft.ifft2(cross_power))
    peak_idx = np.unravel_index(np.argmax(corr), corr.shape)
    peak_val = float(corr[peak_idx])
    h, w = corr.shape
    dy = peak_idx[0] if peak_idx[0] <= h // 2 else peak_idx[0] - h
    dx = peak_idx[1] if peak_idx[1] <= w // 2 else peak_idx[1] - w
    return float(dy), float(dx), peak_val


def main() -> None:
    for name, path in {**RASTERS, **VECTORS}.items():
        if not path.exists():
            raise FileNotFoundError(f"Missing required input {name}: {path}")

    raster_meta = {}
    for name, path in RASTERS.items():
        with rasterio.open(path) as ds:
            raster_meta[name] = {
                "crs": str(ds.crs),
                "width": ds.width,
                "height": ds.height,
                "count": ds.count,
                "dtypes": list(ds.dtypes),
                "nodata": ds.nodata,
                "transform": tuple(ds.transform),
                "bounds": tuple(ds.bounds),
                "descriptions": list(ds.descriptions),
            }

    ref = raster_meta["s2_2023"]
    for name, meta in raster_meta.items():
        assert meta["crs"] == ref["crs"] == "EPSG:32642", f"CRS mismatch in {name}: {meta['crs']}"
        assert meta["width"] == ref["width"] and meta["height"] == ref["height"], f"Grid mismatch in {name}"
        assert meta["transform"] == ref["transform"], f"Transform mismatch in {name}"

    aoi_gdf = gpd.read_file(VECTORS["aoi"])
    assert str(aoi_gdf.crs) == "EPSG:32642", f"AOI CRS mismatch: {aoi_gdf.crs}"
    aoi_area_m2 = float(aoi_gdf.geometry.area.sum())
    aoi_area_ha = aoi_area_m2 / 10000.0
    aoi_area_km2 = aoi_area_m2 / 1e6

    dev_gdf = gpd.read_file(VECTORS["dev"])
    roads_gdf = gpd.read_file(VECTORS["osm_roads"])
    bld_gdf = gpd.read_file(VECTORS["osm_buildings"])

    with rasterio.open(RASTERS["s2_2023"]) as ds23, \
         rasterio.open(RASTERS["s2_2025"]) as ds25, \
         rasterio.open(RASTERS["scl_2023"]) as s23, \
         rasterio.open(RASTERS["scl_2025"]) as s25:
        arr23 = ds23.read()
        arr25 = ds25.read()
        scl23 = s23.read(1)
        scl25 = s25.read(1)
        nodata_s2 = ds23.nodata if ds23.nodata is not None else 65535
        aoi_mask = ~geometry_mask(
            aoi_gdf.geometry,
            out_shape=(ds23.height, ds23.width),
            transform=ds23.transform,
            invert=False,
        )

    dn_stats = {}
    for label, arr in [("s2_2023", arr23), ("s2_2025", arr25)]:
        band_stats = []
        for b_idx in range(arr.shape[0]):
            b_aoi = arr[b_idx][aoi_mask]
            nodata_cnt = int(np.sum(b_aoi == nodata_s2))
            valid = b_aoi[b_aoi != nodata_s2]
            zero_cnt = int(np.sum(valid == 0))
            over_10k_cnt = int(np.sum(valid > 10000))
            pcts = np.percentile(valid, [1, 50, 99]) if valid.size > 0 else [0, 0, 0]
            band_stats.append({
                "band": b_idx + 1,
                "desc": raster_meta[label]["descriptions"][b_idx],
                "min": int(valid.min()) if valid.size else None,
                "p1": float(pcts[0]),
                "p50": float(pcts[1]),
                "p99": float(pcts[2]),
                "max": int(valid.max()) if valid.size else None,
                "zero_cnt": zero_cnt,
                "over_10000_cnt": over_10k_cnt,
                "nodata_cnt_in_aoi": nodata_cnt,
            })
        dn_stats[label] = band_stats

    scl_counts = {}
    for label, scl in [("scl_2023", scl23), ("scl_2025", scl25)]:
        vals, cnts = np.unique(scl[aoi_mask], return_counts=True)
        scl_counts[label] = {int(v): int(c) for v, c in zip(vals, cnts)}

    valid23_bands = np.all(arr23 != nodata_s2, axis=0)
    valid25_bands = np.all(arr25 != nodata_s2, axis=0)
    valid23_scl = ~np.isin(scl23, list(INVALID_SCL_CORE))
    valid25_scl = ~np.isin(scl25, list(INVALID_SCL_CORE))

    aoi_total_px = int(np.sum(aoi_mask))
    common_valid_core = aoi_mask & valid23_bands & valid25_bands & valid23_scl & valid25_scl
    common_valid_excl_2_7 = common_valid_core & (~np.isin(scl23, [2, 7])) & (~np.isin(scl25, [2, 7]))

    # Co-registration check on central 1024x1024 window (B08 NIR and B04 Red)
    cy, cx = arr23.shape[1] // 2, arr23.shape[2] // 2
    r0, r1 = cy - 512, cy + 512
    c0, c1 = cx - 512, cx + 512
    b04_dy, b04_dx, b04_peak = phase_correlation_shift(arr23[2, r0:r1, c0:c1], arr25[2, r0:r1, c0:c1])
    b08_dy, b08_dx, b08_peak = phase_correlation_shift(arr23[3, r0:r1, c0:c1], arr25[3, r0:r1, c0:c1])

    summary = {
        "rasters": raster_meta,
        "aoi": {
            "crs": str(aoi_gdf.crs),
            "feature_count": len(aoi_gdf),
            "area_m2": round(aoi_area_m2, 2),
            "area_ha": round(aoi_area_ha, 2),
            "area_km2": round(aoi_area_km2, 4),
            "raster_pixels_in_aoi": aoi_total_px,
        },
        "context_and_dev": {
            "dev_count": len(dev_gdf),
            "dev_crs": str(dev_gdf.crs),
            "osm_roads_count": len(roads_gdf),
            "osm_roads_crs": str(roads_gdf.crs),
            "osm_buildings_count": len(bld_gdf),
            "osm_buildings_crs": str(bld_gdf.crs),
        },
        "dn_stats_in_aoi": dn_stats,
        "scl_counts_in_aoi": scl_counts,
        "valid_pixels": {
            "aoi_total_px": aoi_total_px,
            "common_valid_core_px": int(np.sum(common_valid_core)),
            "common_valid_core_pct": round(100.0 * np.sum(common_valid_core) / aoi_total_px, 4),
            "common_valid_excl_scl_2_7_px": int(np.sum(common_valid_excl_2_7)),
            "common_valid_excl_scl_2_7_pct": round(100.0 * np.sum(common_valid_excl_2_7) / aoi_total_px, 4),
        },
        "coregistration_central_1024x1024": {
            "B04_shift_dy_dx": [b04_dy, b04_dx],
            "B04_peak": round(b04_peak, 4),
            "B08_shift_dy_dx": [b08_dy, b08_dx],
            "B08_peak": round(b08_peak, 4),
        },
    }
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
