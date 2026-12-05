"""Stage 2: Calibrate explainable spectral change rules on 8 dev_examples ONLY.

Strictly never opens validation_points.csv or validation_points.gpkg.
"""

from __future__ import annotations

from pathlib import Path

import geopandas as gpd
import numpy as np
import rasterio
from rasterio.features import geometry_mask
from scipy.ndimage import label

ROOT = Path(__file__).resolve().parent.parent
PACK_DIR = ROOT / "UZSPACE_Antigravity_Input" / "uzspace_ch2_new_tashkent_pack"

S2_2023_PATH = PACK_DIR / "02_sentinel2" / "s2_20230817_10m_6band.tif"
S2_2025_PATH = PACK_DIR / "02_sentinel2" / "s2_20250816_10m_6band.tif"
SCL_2023_PATH = PACK_DIR / "02_sentinel2" / "s2_20230817_scl.tif"
SCL_2025_PATH = PACK_DIR / "02_sentinel2" / "s2_20250816_scl.tif"
AOI_PATH = PACK_DIR / "01_aoi" / "pilot_boundary.gpkg"
DEV_PATH = PACK_DIR / "04_validation" / "dev_examples.gpkg"


def safe_ratio(num: np.ndarray, den: np.ndarray) -> np.ndarray:
    out = np.zeros_like(num, dtype=np.float32)
    mask = np.abs(den) > 1e-6
    out[mask] = num[mask] / den[mask]
    return out


def compute_indices(arr_uint16: np.ndarray) -> dict[str, np.ndarray]:
    ref = arr_uint16.astype(np.float32) / 10000.0
    b02, b03, b04, b08, b11, b12 = ref[0], ref[1], ref[2], ref[3], ref[4], ref[5]
    ndvi = safe_ratio(b08 - b04, b08 + b04)
    ndbi = safe_ratio(b11 - b08, b11 + b08)
    bsi = safe_ratio((b11 + b04) - (b08 + b02), (b11 + b04) + (b08 + b02))
    mndwi = safe_ratio(b03 - b11, b03 + b11)
    bright_vis = (b02 + b03 + b04) / 3.0
    bright_all = (b02 + b03 + b04 + b08 + b11 + b12) / 6.0
    return {
        "b02": b02, "b03": b03, "b04": b04, "b08": b08, "b11": b11, "b12": b12,
        "ndvi": ndvi, "ndbi": ndbi, "bsi": bsi, "mndwi": mndwi,
        "bright_vis": bright_vis, "bright_all": bright_all,
    }


def main() -> None:
    aoi_gdf = gpd.read_file(AOI_PATH)
    dev_gdf = gpd.read_file(DEV_PATH)

    with rasterio.open(S2_2023_PATH) as ds23, \
         rasterio.open(S2_2025_PATH) as ds25, \
         rasterio.open(SCL_2023_PATH) as s23, \
         rasterio.open(SCL_2025_PATH) as s25:
        arr23 = ds23.read()
        arr25 = ds25.read()
        scl23 = s23.read(1)
        scl25 = s25.read(1)
        transform = ds23.transform
        nodata_val = int(ds23.nodata if ds23.nodata is not None else 65535)
        aoi_mask = ~geometry_mask(
            aoi_gdf.geometry,
            out_shape=(ds23.height, ds23.width),
            transform=transform,
            invert=False,
        )

    idx23 = compute_indices(arr23)
    idx25 = compute_indices(arr25)

    valid_bands = np.all(arr23 != nodata_val, axis=0) & np.all(arr25 != nodata_val, axis=0)
    # Invalid SCL: 0=NoData, 1=Saturated, 3=CloudShadow, 8=CloudMed, 9=CloudHigh, 10=ThinCirrus, 11=SnowIce
    # Plus water SCL=6 or MNDWI > 0.15 in either date
    invalid_scl = np.isin(scl23, [0, 1, 3, 6, 8, 9, 10, 11]) | np.isin(scl25, [0, 1, 3, 6, 8, 9, 10, 11])
    water_mask = (idx23["mndwi"] > 0.15) | (idx25["mndwi"] > 0.15)
    common_valid = aoi_mask & valid_bands & (~invalid_scl) & (~water_mask)

    dndvi = idx25["ndvi"] - idx23["ndvi"]
    dndbi = idx25["ndbi"] - idx23["ndbi"]
    dbsi = idx25["bsi"] - idx23["bsi"]
    dbright_vis = idx25["bright_vis"] - idx23["bright_vis"]
    dbright_all = idx25["bright_all"] - idx23["bright_all"]

    print("=== DEV POINTS PIXEL & 3x3 NEIGHBORHOOD DIAGNOSTICS ===")
    for _, row in dev_gdf.iterrows():
        x, y = row.geometry.x, row.geometry.y
        r, c = rasterio.transform.rowcol(transform, x, y)
        r0, r1 = max(0, r - 1), min(arr23.shape[1], r + 2)
        c0, c1 = max(0, c - 1), min(arr23.shape[2], c + 2)
        print(
            f"{row['point_id']} ({row['label']} | {row['stratum']} | patch_area={row['patch_area_m2']}): "
            f"rc=({r},{c}) scl=({scl23[r,c]}->{scl25[r,c]}) "
            f"NDVI=({idx23['ndvi'][r,c]:.3f}->{idx25['ndvi'][r,c]:.3f}, d={dndvi[r,c]:.3f}, min3x3={dndvi[r0:r1,c0:c1].min():.3f}) | "
            f"NDBI=({idx23['ndbi'][r,c]:.3f}->{idx25['ndbi'][r,c]:.3f}, d={dndbi[r,c]:.3f}, max3x3={dndbi[r0:r1,c0:c1].max():.3f}) | "
            f"BSI=({idx23['bsi'][r,c]:.3f}->{idx25['bsi'][r,c]:.3f}, d={dbsi[r,c]:.3f}, max3x3={dbsi[r0:r1,c0:c1].max():.3f}) | "
            f"BrightVis=({idx23['bright_vis'][r,c]:.3f}->{idx25['bright_vis'][r,c]:.3f}, d={dbright_vis[r,c]:.3f}, max3x3={dbright_vis[r0:r1,c0:c1].max():.3f}) | "
            f"BrightAll=({idx23['bright_all'][r,c]:.3f}->{idx25['bright_all'][r,c]:.3f}, d={dbright_all[r,c]:.3f})"
        )

    # Test several transparent rule candidates on DEV and inspect full-AOI behavior
    rules = {
        "R1_ndvi_ndbi_bright_no_bsi": (
            common_valid
            & (
                (
                    (dndvi <= -0.18)
                    & (idx25["ndvi"] <= 0.35)
                    & ((dndbi >= 0.08) | (dbright_vis >= 0.045))
                    & (idx25["bright_vis"] >= 0.12)
                )
                | (
                    (dbright_vis >= 0.045)
                    & (idx25["bright_vis"] >= 0.16)
                    & (dndvi <= 0.05)
                    & (idx25["ndvi"] <= 0.25)
                )
            )
        ),
        "R2_stricter_crop_filter_no_bsi": (
            common_valid
            & (
                (
                    (dndvi <= -0.20)
                    & (idx25["ndvi"] <= 0.30)
                    & ((dndbi >= 0.10) | (dbright_vis >= 0.060))
                    & (idx25["bright_vis"] >= 0.13)
                )
                | (
                    (dbright_vis >= 0.045)
                    & (idx25["bright_vis"] >= 0.17)
                    & (dndvi <= 0.05)
                    & (idx25["ndvi"] <= 0.22)
                )
            )
        ),
        "R3_with_bsi_guard": (
            common_valid
            & (
                (
                    (dndvi <= -0.20)
                    & (idx25["ndvi"] <= 0.30)
                    & ((dndbi >= 0.10) | ((dbright_vis >= 0.055) & (dbsi <= 0.22)))
                    & (idx25["bright_vis"] >= 0.13)
                )
                | (
                    (dbright_vis >= 0.045)
                    & (idx25["bright_vis"] >= 0.17)
                    & (dndvi <= 0.05)
                    & (idx25["ndvi"] <= 0.22)
                )
            )
        ),
        "R4_moderate_plus_scl2_7_kept": (
            common_valid
            & (
                (
                    (dndvi <= -0.18)
                    & (idx25["ndvi"] <= 0.28)
                    & ((dndbi >= 0.09) | (dbright_vis >= 0.055))
                    & (idx25["bright_vis"] >= 0.14)
                )
                | (
                    (dbright_vis >= 0.042)
                    & (idx25["bright_vis"] >= 0.165)
                    & (dndvi <= 0.05)
                    & (idx25["ndvi"] <= 0.22)
                )
            )
        ),
    }

    struct8 = np.ones((3, 3), dtype=int)
    print("\n=== RULE COMPARISON ON DEV & FULL AOI (MMU >= 10 pixels = 1000 m2, 8-connected) ===")
    for name, mask in rules.items():
        lbl, n_comp = label(mask, structure=struct8)
        counts = np.bincount(lbl.ravel())
        keep_ids = np.where(counts >= 10)[0]
        keep_ids = keep_ids[keep_ids != 0]
        keep_mask = np.isin(lbl, keep_ids)
        total_px = int(np.sum(keep_mask))
        aoi_pct = 100.0 * total_px / np.sum(aoi_mask)
        max_comp_ha = (counts[keep_ids].max() * 100.0 / 10000.0) if len(keep_ids) else 0.0

        dev_hits = {}
        for _, row in dev_gdf.iterrows():
            r, c = rasterio.transform.rowcol(transform, row.geometry.x, row.geometry.y)
            r0, r1 = max(0, r - 1), min(arr23.shape[1], r + 2)
            c0, c1 = max(0, c - 1), min(arr23.shape[2], c + 2)
            # Check center pixel or 1-pixel (10 m) neighborhood
            hit = bool(np.any(keep_mask[r0:r1, c0:c1]))
            dev_hits[row["point_id"]] = hit
        print(
            f"{name}: sites={len(keep_ids)}, total_area={total_px*100/10000:.2f} ha ({aoi_pct:.2f}% AOI), "
            f"max_site={max_comp_ha:.2f} ha | dev_hits={dev_hits}"
        )


if __name__ == "__main__":
    main()
