"""Rule-based Sentinel-2B change detector and review-queue builder (EPSG:32642 -> EPSG:4326)."""

from __future__ import annotations

import math
from collections import defaultdict
from pathlib import Path
from typing import Any

import geopandas as gpd
import numpy as np
import rasterio
from pyproj import Transformer
from rasterio.features import geometry_mask, shapes
from scipy.ndimage import find_objects, label
from shapely import make_valid
from shapely.geometry import GeometryCollection, MultiPolygon, Polygon, shape
from shapely.ops import transform as shapely_transform
from shapely.ops import unary_union
from shapely.strtree import STRtree

FORBIDDEN_TERMS = ("illegal", "unpermitted")


def safe_ratio(num: np.ndarray, den: np.ndarray) -> np.ndarray:
    out = np.zeros_like(num, dtype=np.float32)
    mask = np.abs(den) > 1e-6
    out[mask] = num[mask] / den[mask]
    return out


def compute_indices(arr_uint16: np.ndarray, scale: float = 10000.0) -> dict[str, np.ndarray]:
    ref = arr_uint16.astype(np.float32) / scale
    b02, b03, b04, b08, b11, b12 = ref[0], ref[1], ref[2], ref[3], ref[4], ref[5]
    ndvi = safe_ratio(b08 - b04, b08 + b04)
    ndbi = safe_ratio(b11 - b08, b11 + b08)
    bsi = safe_ratio((b11 + b04) - (b08 + b02), (b11 + b04) + (b08 + b02))
    mndwi = safe_ratio(b03 - b11, b03 + b11)
    bright_vis = (b02 + b03 + b04) / 3.0
    return {
        "b02": b02,
        "b03": b03,
        "b04": b04,
        "b08": b08,
        "b11": b11,
        "b12": b12,
        "ndvi": ndvi,
        "ndbi": ndbi,
        "bsi": bsi,
        "mndwi": mndwi,
        "bright_vis": bright_vis,
    }


def extract_polygonal(geom: Any) -> Polygon | MultiPolygon | None:
    if geom is None or geom.is_empty:
        return None
    if isinstance(geom, (Polygon, MultiPolygon)):
        return geom
    if isinstance(geom, GeometryCollection):
        polys = [g for g in geom.geoms if isinstance(g, (Polygon, MultiPolygon)) and not g.is_empty]
        if not polys:
            return None
        merged = unary_union(polys)
        return merged if isinstance(merged, (Polygon, MultiPolygon)) else None
    return None


def aoi_sector_label(x: float, y: float, bounds: tuple[float, float, float, float]) -> str:
    xmin, ymin, xmax, ymax = bounds
    fx = (x - xmin) / max(xmax - xmin, 1.0)
    fy = (y - ymin) / max(ymax - ymin, 1.0)
    ns = "northern" if fy >= 0.66 else ("southern" if fy <= 0.34 else "central")
    ew = "western" if fx <= 0.34 else ("eastern" if fx >= 0.66 else "mid")
    if ns == "central" and ew == "mid":
        return "central New Tashkent"
    if ew == "mid":
        return f"{ns} New Tashkent"
    return f"{ns}-{ew} New Tashkent"


def classify_change_type(
    b1_frac: float,
    b2_frac: float,
    b3_frac: float,
    area_m2: float,
    compactness: float,
    road_dist_m: float,
) -> str:
    if b2_frac >= 0.40 or area_m2 >= 25000.0:
        return "earthworks"
    if compactness < 0.22 and road_dist_m <= 60.0 and area_m2 >= 3000.0:
        return "road"
    if b3_frac >= 0.50:
        return "building_footprint" if area_m2 <= 12000.0 else "paved_surface"
    if b1_frac >= 0.50:
        return "building_footprint"
    return "other"


def classify_confidence(
    area_m2: float,
    mean_dndvi: float,
    mean_dbright: float,
    mean_dndbi: float,
    b2_frac: float,
    b3_frac: float,
) -> str:
    if (area_m2 >= 3000.0 and (mean_dbright >= 0.065 or mean_dndbi >= 0.17)) or (
        b2_frac + b3_frac >= 0.60 and mean_dbright >= 0.06
    ):
        return "high"
    if area_m2 >= 1500.0 and (abs(mean_dndvi) >= 0.20 or mean_dbright >= 0.05):
        return "medium"
    return "medium"


def format_road_phrase(road_dist_m: float, road_name: str | None, highway_cls: str | None) -> str:
    clean_name = None
    if road_name and str(road_name).strip() and str(road_name).strip().lower() not in {"none", "nan"}:
        clean_name = str(road_name).strip()
    cls_label = str(highway_cls).replace("_", " ") if highway_cls else "drivable road"
    if clean_name:
        return f"{round(road_dist_m)} m from {clean_name} ({cls_label})"
    return f"{round(road_dist_m)} m from mapped {cls_label}"


def run_detection(root_dir: Path, cfg: dict[str, Any]) -> tuple[gpd.GeoDataFrame, gpd.GeoDataFrame, dict[str, Any]]:
    """Run Sentinel-2 change detection and return (utm_gdf, wgs84_gdf, stats)."""
    inputs = cfg["inputs"]
    mask_cfg = cfg["masking"]
    rule_cfg = cfg["detection_rule"]

    aoi_gdf = gpd.read_file(root_dir / inputs["aoi"])
    assert str(aoi_gdf.crs) == cfg["crs_projected"]
    aoi_union = make_valid(unary_union(aoi_gdf.geometry))
    aoi_bounds = aoi_union.bounds

    roads_gdf = gpd.read_file(root_dir / inputs["osm_roads"])
    drivable_roads = roads_gdf[roads_gdf["is_drivable"] == True].copy()
    if drivable_roads.empty:
        drivable_roads = roads_gdf.copy()
    major_mask = drivable_roads["highway"].isin(["motorway", "trunk", "primary", "secondary", "tertiary"])
    major_roads = drivable_roads[major_mask].copy() if major_mask.any() else drivable_roads.copy()

    drivable_geoms = list(drivable_roads.geometry.values)
    drivable_names = list(drivable_roads["name"].values)
    drivable_classes = list(drivable_roads["highway"].values)
    drivable_tree = STRtree(drivable_geoms)
    major_tree = STRtree(list(major_roads.geometry.values))

    with rasterio.open(root_dir / inputs["s2_2023"]) as ds23, \
         rasterio.open(root_dir / inputs["s2_2025"]) as ds25, \
         rasterio.open(root_dir / inputs["scl_2023"]) as s23, \
         rasterio.open(root_dir / inputs["scl_2025"]) as s25:
        arr23 = ds23.read()
        arr25 = ds25.read()
        scl23 = s23.read(1)
        scl25 = s25.read(1)
        transform = ds23.transform
        height, width = ds23.height, ds23.width
        aoi_mask = ~geometry_mask(
            aoi_gdf.geometry,
            out_shape=(height, width),
            transform=transform,
            invert=False,
        )

    idx23 = compute_indices(arr23, scale=float(mask_cfg["reflectance_scale"]))
    idx25 = compute_indices(arr25, scale=float(mask_cfg["reflectance_scale"]))

    nodata_val = int(mask_cfg["nodata_s2"])
    invalid_scl = list(mask_cfg["invalid_scl_classes"])
    max_mndwi = float(mask_cfg["max_mndwi_land"])

    valid_bands = np.all(arr23 != nodata_val, axis=0) & np.all(arr25 != nodata_val, axis=0)
    valid_scl = (~np.isin(scl23, invalid_scl)) & (~np.isin(scl25, invalid_scl))
    non_water = (idx23["mndwi"] <= max_mndwi) & (idx25["mndwi"] <= max_mndwi)
    common_valid = aoi_mask & valid_bands & valid_scl & non_water

    dndvi = idx25["ndvi"] - idx23["ndvi"]
    dndbi = idx25["ndbi"] - idx23["ndbi"]
    dbsi = idx25["bsi"] - idx23["bsi"]
    dbright = idx25["bright_vis"] - idx23["bright_vis"]

    b1_p = rule_cfg["branch_1_veg_to_built"]
    b2_p = rule_cfg["branch_2_major_earthworks"]
    b3_p = rule_cfg["branch_3_bright_structure"]

    branch1 = (
        common_valid
        & (dndvi <= b1_p["max_dndvi"])
        & (dndbi >= b1_p["min_dndbi"])
        & (dbright >= b1_p["min_dbright_vis"])
        & (idx25["bsi"] <= b1_p["max_bsi_2025"])
        & (dbsi <= b1_p["max_dbsi"])
    )
    branch2 = (
        common_valid
        & (dndvi <= b2_p["max_dndvi"])
        & (dbright >= b2_p["min_dbright_vis"])
        & (idx25["bright_vis"] >= b2_p["min_bright_vis_2025"])
        & (idx25["b02"] >= b2_p["min_b02_2025"])
        & (dbsi <= b2_p["max_dbsi"])
    )
    branch3 = (
        common_valid
        & (dbright >= b3_p["min_dbright_vis"])
        & (idx25["bright_vis"] >= b3_p["min_bright_vis_2025"])
        & (idx25["b02"] >= b3_p["min_b02_2025"])
        & (dndbi <= b3_p["max_dndbi"])
        & (dbsi <= b3_p["max_dbsi"])
        & (dndvi <= b3_p["max_dndvi"])
    )

    change_mask = branch1 | branch2 | branch3
    struct8 = np.ones((3, 3), dtype=int)
    lbl, n_comp = label(change_mask, structure=struct8)
    counts = np.bincount(lbl.ravel())

    mmu_m2 = float(rule_cfg["mmu_m2"])
    min_px_pre_clip = max(1, int(math.floor(mmu_m2 / 100.0)))
    keep_ids = np.where(counts >= min_px_pre_clip)[0]
    keep_ids = keep_ids[keep_ids != 0]
    keep_set = set(int(i) for i in keep_ids)

    lbl_filtered = np.where(np.isin(lbl, keep_ids), lbl, 0).astype(np.int32)
    geom_parts: dict[int, list[Polygon | MultiPolygon]] = defaultdict(list)
    for geom_dict, val in shapes(lbl_filtered, mask=(lbl_filtered > 0), transform=transform):
        cid = int(val)
        if cid in keep_set:
            g = extract_polygonal(make_valid(shape(geom_dict)))
            if g is not None:
                geom_parts[cid].append(g)

    slices = find_objects(lbl)
    to_wgs84 = Transformer.from_crs(cfg["crs_projected"], cfg["crs_geographic"], always_xy=True)

    records: list[dict[str, Any]] = []
    for cid, parts in geom_parts.items():
        merged = extract_polygonal(make_valid(unary_union(parts)))
        if merged is None:
            continue
        clipped = extract_polygonal(make_valid(merged.intersection(aoi_union)))
        if clipped is None:
            continue
        area_m2 = float(clipped.area)
        if area_m2 < mmu_m2:
            continue

        sl = slices[cid - 1]
        comp_mask = lbl[sl] == cid
        n_px = int(np.sum(comp_mask))
        if n_px == 0:
            continue

        mean_dndvi = float(np.mean(dndvi[sl][comp_mask]))
        mean_dndbi = float(np.mean(dndbi[sl][comp_mask]))
        mean_dbright = float(np.mean(dbright[sl][comp_mask]))
        mean_dbsi = float(np.mean(dbsi[sl][comp_mask]))
        mean_ndvi23 = float(np.mean(idx23["ndvi"][sl][comp_mask]))
        mean_ndvi25 = float(np.mean(idx25["ndvi"][sl][comp_mask]))
        mean_bright25 = float(np.mean(idx25["bright_vis"][sl][comp_mask]))
        b1_frac = float(np.mean(branch1[sl][comp_mask]))
        b2_frac = float(np.mean(branch2[sl][comp_mask]))
        b3_frac = float(np.mean(branch3[sl][comp_mask]))

        perim = float(clipped.length)
        compactness = (4.0 * math.pi * area_m2 / (perim * perim)) if perim > 0 else 0.0

        rep_utm = clipped.representative_point()
        nearest_idx = int(drivable_tree.nearest(rep_utm))
        road_dist_m = float(clipped.distance(drivable_geoms[nearest_idx]))
        road_name = drivable_names[nearest_idx]
        road_cls = drivable_classes[nearest_idx]

        major_idx = int(major_tree.nearest(rep_utm))
        major_dist_m = float(clipped.distance(major_roads.geometry.iloc[major_idx]))

        # Deterministic composite priority score:
        # 1) Log scale of footprint area (45% weight)
        # 2) Spectral intensity combining brightness surge, impervious/NDBI rise, or veg drop (30% weight)
        # 3) Proximity to drivable / major corridor (15% weight)
        # 4) Green/agricultural buffer conversion bonus (10% weight)
        area_term = min(1.0, math.log10(max(area_m2, 1000.0) / 1000.0) / 2.2)
        spec_term = min(1.0, (max(0.0, mean_dbright) / 0.12) * 0.55 + (max(0.0, -mean_dndvi) / 0.40) * 0.30 + (max(0.0, mean_dndbi) / 0.25) * 0.15)
        road_term = max(0.0, 1.0 - min(road_dist_m, 600.0) / 600.0) * 0.6 + max(0.0, 1.0 - min(major_dist_m, 1500.0) / 1500.0) * 0.4
        green_bonus = 1.0 if (mean_ndvi23 >= 0.35 and mean_dndvi <= -0.20) else (0.5 if mean_ndvi23 >= 0.25 and mean_dndvi <= -0.18 else 0.0)
        priority_score = 0.45 * area_term + 0.30 * spec_term + 0.15 * road_term + 0.10 * green_bonus

        geom_wgs84 = extract_polygonal(make_valid(shapely_transform(to_wgs84.transform, clipped)))
        assert geom_wgs84 is not None and geom_wgs84.is_valid
        lon, lat = to_wgs84.transform(rep_utm.x, rep_utm.y)
        rep_wgs84 = shapely_transform(to_wgs84.transform, rep_utm)
        if not geom_wgs84.contains(rep_wgs84):
            rep_wgs84 = geom_wgs84.representative_point()
            lon, lat = float(rep_wgs84.x), float(rep_wgs84.y)

        change_type = classify_change_type(b1_frac, b2_frac, b3_frac, area_m2, compactness, road_dist_m)
        confidence = classify_confidence(area_m2, mean_dndvi, mean_dbright, mean_dndbi, b2_frac, b3_frac)
        sector = aoi_sector_label(rep_utm.x, rep_utm.y, aoi_bounds)
        road_phrase = format_road_phrase(road_dist_m, road_name, road_cls)

        records.append({
            "geometry_utm": clipped,
            "geometry_wgs84": geom_wgs84,
            "lat": round(float(lat), 6),
            "lon": round(float(lon), 6),
            "area_m2": round(area_m2, 1),
            "period_1": cfg["period_1"],
            "period_2": cfg["period_2"],
            "priority_score": round(priority_score, 6),
            "sector": sector,
            "road_phrase": road_phrase,
            "road_dist_m": round(road_dist_m, 1),
            "major_dist_m": round(major_dist_m, 1),
            "mean_dndvi": round(mean_dndvi, 3),
            "mean_dndbi": round(mean_dndbi, 3),
            "mean_dbright": round(mean_dbright, 3),
            "mean_dbsi": round(mean_dbsi, 3),
            "mean_ndvi23": round(mean_ndvi23, 3),
            "mean_ndvi25": round(mean_ndvi25, 3),
            "mean_bright25": round(mean_bright25, 3),
            "b1_frac": round(b1_frac, 2),
            "b2_frac": round(b2_frac, 2),
            "b3_frac": round(b3_frac, 2),
            "change_type": change_type,
            "confidence": confidence,
            "sensors_used": "S2",
            "status": "requires_review",
        })

    records.sort(key=lambda r: (-r["priority_score"], -r["area_m2"], -r["lat"], r["lon"]))
    for idx, rec in enumerate(records, start=1):
        rec["priority_rank"] = idx
        rec["site_id"] = f"CHG-{idx:04d}"

        if rec["b2_frac"] >= 0.40:
            traj = f"major grading/brightening from vegetated/mixed cover (NDVI {rec['mean_ndvi23']:.2f}->{rec['mean_ndvi25']:.2f}, dBright {rec['mean_dbright']:+.3f})"
        elif rec["b3_frac"] >= 0.50:
            traj = f"bright new roof/concrete surface over low-vegetation ground (BrightVis {rec['mean_bright25']:.2f}, dBright {rec['mean_dbright']:+.3f})"
        else:
            traj = f"vegetation loss with impervious/built shift (NDVI {rec['mean_ndvi23']:.2f}->{rec['mean_ndvi25']:.2f}, dNDBI {rec['mean_dndbi']:+.3f})"

        area_ha = rec["area_m2"] / 10000.0
        rec["priority_reason"] = (
            f"Rank #{idx} ({rec['site_id']}): {rec['area_m2']:,.0f} m2 ({area_ha:.2f} ha) {rec['change_type'].replace('_', ' ')} "
            f"in {rec['sector']}, {rec['road_phrase']}; {traj}."
        )
        rec["evidence_note"] = (
            f"Sentinel-2B 10m optical change (2023-08-17 to 2025-08-16): dNDVI={rec['mean_dndvi']:+.3f}, "
            f"dNDBI={rec['mean_dndbi']:+.3f}, dBrightVis={rec['mean_dbright']:+.3f}, dBSI={rec['mean_dbsi']:+.3f}. "
            f"Physical surface change only; requires officer/high-res verification to rule out earthworks/bare soil "
            f"and does not establish permit or legal status."
        )

        # Legal and content safety check
        joined = (rec["priority_reason"] + " " + rec["evidence_note"] + " " + rec["status"]).lower()
        for bad in FORBIDDEN_TERMS:
            assert bad not in joined, f"Forbidden term '{bad}' found in {rec['site_id']}"

    cols = [
        "site_id", "lat", "lon", "area_m2", "period_1", "period_2",
        "priority_rank", "priority_reason", "status", "evidence_note",
        "change_type", "confidence", "sensors_used", "priority_score",
        "road_dist_m", "major_dist_m", "mean_dndvi", "mean_dndbi", "mean_dbright", "mean_dbsi",
    ]
    utm_rows = [{k: r[k] for k in cols} | {"geometry": r["geometry_utm"]} for r in records]
    wgs_rows = [{k: r[k] for k in cols} | {"geometry": r["geometry_wgs84"]} for r in records]

    utm_gdf = gpd.GeoDataFrame(utm_rows, geometry="geometry", crs=cfg["crs_projected"])
    wgs_gdf = gpd.GeoDataFrame(wgs_rows, geometry="geometry", crs=cfg["crs_geographic"])

    # Invariant assertions
    assert len(utm_gdf) == len(wgs_gdf) > 0, "No candidates detected!"
    assert bool(utm_gdf.geometry.is_valid.all()), "Invalid UTM geometry found"
    assert bool(wgs_gdf.geometry.is_valid.all()), "Invalid WGS84 geometry found"
    assert bool((utm_gdf["area_m2"] >= mmu_m2).all()), "Site below MMU found"
    assert bool((utm_gdf["status"] == "requires_review").all()), "Non-requires_review status found"
    assert bool(utm_gdf.geometry.covered_by(aoi_union).all()), "Candidate extends outside AOI"

    stats = {
        "candidate_change_sites_count": int(len(utm_gdf)),
        "candidate_change_total_area_m2": round(float(utm_gdf["area_m2"].sum()), 1),
        "candidate_change_total_area_ha": round(float(utm_gdf["area_m2"].sum() / 10000.0), 2),
        "aoi_area_ha": round(float(aoi_union.area / 10000.0), 2),
        "common_valid_px": int(np.sum(common_valid)),
        "raw_components": int(n_comp),
    }
    return utm_gdf, wgs_gdf, stats
