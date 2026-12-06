"""Build validated WGS84 GeoJSON construction-site footprint layer measured in EPSG:32642."""

from __future__ import annotations

import json
import pathlib
from typing import Any

import rasterio
from pyproj import Transformer
from shapely import make_valid
from shapely.geometry import Polygon, mapping
from shapely.ops import transform as shapely_transform

ROOT = pathlib.Path(__file__).resolve().parents[1]
REPO_ROOT = ROOT
PACK = REPO_ROOT / "UZSPACE_Antigravity_Input" / "uzspace_ch2_new_tashkent_pack"
OUT_GEOJSON = ROOT / "handoff" / "map-data" / "construction_site_footprints.geojson"

SCENE_2023 = "S2B_MSIL2A_20230817T061639_R034_T42TWL_20241023T145543"
SCENE_2025 = "S2B_MSIL2A_20250816T061629_R034_T42TWL_20250816T083133"


def build() -> None:
    s2_2023_path = PACK / "02_sentinel2" / "s2_20230817_10m_6band.tif"
    to_wgs = Transformer.from_crs("EPSG:32642", "EPSG:4326", always_xy=True).transform

    with rasterio.open(s2_2023_path) as ds23:
        tf = ds23.transform

        def px_poly(ring_cr: list[tuple[int, int]]) -> tuple[Polygon, Polygon, float, float]:
            pts = [rasterio.transform.xy(tf, r, c, offset="ul") for c, r in ring_cr]
            utm_geom = make_valid(Polygon(pts))
            assert utm_geom.is_valid and not utm_geom.is_empty
            raw_m2 = float(utm_geom.area)
            rounded_m2 = float(round(raw_m2, -2))
            wgs_geom = shapely_transform(to_wgs, utm_geom)
            return utm_geom, wgs_geom, raw_m2, rounded_m2

        # Manually visually digitized vertices from co-aligned 9x raw TIFF plate (10 m/px)
        chg0008_2023_cr = [
            (1170, 862),
            (1175, 858),
            (1184, 858),
            (1190, 861),
            (1191, 867),
            (1190, 872),
            (1186, 876),
            (1181, 878),
            (1173, 878),
            (1169, 875),
            (1168, 869),
            (1170, 862),
        ]
        chg0008_2025_cr = [
            (1183, 839),
            (1215, 855),
            (1208, 870),
            (1202, 873),
            (1217, 885),
            (1224, 896),
            (1222, 913),
            (1216, 926),
            (1199, 917),
            (1190, 920),
            (1180, 928),
            (1149, 914),
            (1156, 896),
            (1167, 874),
            (1168, 862),
            (1176, 853),
            (1183, 839),
        ]

        _, wgs_23, raw_23, rnd_23 = px_poly(chg0008_2023_cr)
        _, wgs_25, raw_25, rnd_25 = px_poly(chg0008_2025_cr)

    base_prov = (
        f"Co-aligned Sentinel-2B 10m TIFFs ({SCENE_2023} & {SCENE_2025}), "
        "RGB (B04/B03/B02) + FalseColor (B11/B08/B04), shared 2-98% stretch"
    )

    def make_feat(
        *,
        site_id: str,
        source_layer: str,
        obs_date: str,
        status: str,
        area_utm_m2: float | None,
        area_raw_utm_m2: float | None,
        geom_wgs: Any,
        indicators: list[str],
        uncertainty: str,
        null_reason: str | None,
        method_note: str,
        role: str,
    ) -> dict[str, Any]:
        return {
            "type": "Feature",
            "geometry": mapping(geom_wgs) if geom_wgs is not None else None,
            "properties": {
                "site_id": site_id,
                "source_layer": source_layer,
                "observation_date": obs_date,
                "assessment_status": status,
                "area_utm_m2": area_utm_m2,
                "area_raw_utm_m2": area_raw_utm_m2,
                "rounding_step_m2": 100,
                "measurement_crs": "EPSG:32642",
                "geometry_crs": "EPSG:4326",
                "selection_role": role,
                "provenance": f"{base_prov}; 0 SCL/NoData pixels in inspected window",
                "indicators": indicators,
                "uncertainty": uncertainty,
                "null_reason": null_reason,
                "method_note": method_note,
            },
        }

    chg0008_note = (
        "Visual trace on raw 10m Sentinel-2 RGB+SWIR (additional large clear example 1,308 m outside validation/dev, "
        "not one of the 32nd-position candidates). Independent of the 75,900 m2 pixel-change polygon; "
        "physical surface footprint only, does not establish permit status."
    )
    chg0216_note = (
        "Inspected clear 10m Sentinel-2 window (0 bad SCL/NoData pixels; #32 match in 'building' search): "
        "irrigated green crop fields on both dates with no construction-site features visible (0 m2). "
        "Physical check only; does not establish permit or legal status."
    )

    features = [
        make_feat(
            site_id="CHG-0008",
            source_layer="rule",
            obs_date="2023-08-17",
            status="delineated",
            area_utm_m2=rnd_23,
            area_raw_utm_m2=round(raw_23, 1),
            geom_wgs=wgs_23,
            indicators=["enclosed_excavation_pit", "graded_earthwork_berm", "peripheral_fencing"],
            uncertainty="Moderate (~+/-1 px / 10-15% edge uncertainty at 10 m)",
            null_reason=None,
            method_note=chg0008_note,
            role="additional_clear_example_outside_validation",
        ),
        make_feat(
            site_id="CHG-0008",
            source_layer="rule",
            obs_date="2025-08-16",
            status="delineated",
            area_utm_m2=rnd_25,
            area_raw_utm_m2=round(raw_25, 1),
            geom_wgs=wgs_25,
            indicators=[
                "multi_wing_buildings_north_block",
                "internal_access_roads",
                "concrete_foundation_pads",
                "active_staging_yard",
                "osm_highway_construction_context",
            ],
            uncertainty="Moderate (~+/-1 px / 10-15% boundary uncertainty at 10 m)",
            null_reason=None,
            method_note=chg0008_note,
            role="additional_clear_example_outside_validation",
        ),
        make_feat(
            site_id="CHG-0216",
            source_layer="rule",
            obs_date="2023-08-17",
            status="no_site_visible",
            area_utm_m2=0.0,
            area_raw_utm_m2=0.0,
            geom_wgs=None,
            indicators=["irrigated_crop_fields", "farm_track_boundaries"],
            uncertainty="Low uncertainty (cloud-free, SCL=4/5, no construction visible in window)",
            null_reason=None,
            method_note=chg0216_note,
            role="candidate_32_building_search_zero_observed",
        ),
        make_feat(
            site_id="CHG-0216",
            source_layer="rule",
            obs_date="2025-08-16",
            status="no_site_visible",
            area_utm_m2=0.0,
            area_raw_utm_m2=0.0,
            geom_wgs=None,
            indicators=["irrigated_crop_fields", "seasonal_vigor_change_only"],
            uncertainty="Low uncertainty (cloud-free, SCL=4/5, no construction visible in window)",
            null_reason=None,
            method_note=chg0216_note,
            role="candidate_32_building_search_zero_observed",
        ),
    ]

    unclear_specs = [
        (
            "CHG-0032",
            "rule",
            "candidate_rank_32_and_pos_1_possible_construction",
            "Rectangular pale earthwork/grading strip along field corridor without resolved buildings or foundation infrastructure at 10 m (0 OSM buildings in 400 m); bare soil alone is not counted as construction.",
        ),
        (
            "CHG-0146",
            "rule",
            "candidate_pos_32_possible_construction_array",
            "Uniform cleared bare soil lot bordering existing village houses with no resolvable excavation pit, internal roads, or foundation blocks at 10 m.",
        ),
        (
            "RF-CHG-0035",
            "ai",
            "candidate_pos_32_ai_possible_construction_array",
            "Dense pre-existing residential blocks on both dates; 10 m Sentinel-2 pixels do not resolve a distinct active construction compound boundary.",
        ),
    ]
    for sid, layer, role, reason in unclear_specs:
        for dt in ("2023-08-17", "2025-08-16"):
            features.append(
                make_feat(
                    site_id=sid,
                    source_layer=layer,
                    obs_date=dt,
                    status="boundary_unclear",
                    area_utm_m2=None,
                    area_raw_utm_m2=None,
                    geom_wgs=None,
                    indicators=["unresolvable_at_10m_or_bare_soil_only"],
                    uncertainty="High / unresolvable boundary at 10 m",
                    null_reason=reason,
                    method_note=f"Inspected on raw 10m TIFFs ({dt}): {reason} Physical check only; no legal claim.",
                    role=role,
                )
            )

    fc = {
        "type": "FeatureCollection",
        "crs": {"type": "name", "properties": {"name": "urn:ogc:def:crs:OGC:1.3:CRS84"}},
        "metadata": {
            "description": "Manual visual construction-site footprint estimates (EPSG:32642 area, WGS84 display geometry)",
            "coverage_note": "Checked pilot sites only; unmapped sites intentionally report Not assessed and never copy detector area_m2.",
            "pilot_clear_example": "CHG-0008 (rule)",
            "zero_observed_example": "CHG-0216 (rule)",
        },
        "features": features,
    }
    OUT_GEOJSON.parent.mkdir(parents=True, exist_ok=True)
    OUT_GEOJSON.write_text(json.dumps(fc, indent=2), encoding="utf-8")
    print(f"Wrote {len(features)} features -> {OUT_GEOJSON}")
    print(f"CHG-0008 areas (EPSG:32642 rounded 100 m2): 2023={rnd_23:,.0f} m2, 2025={rnd_25:,.0f} m2, delta={rnd_25-rnd_23:,.0f} m2")


if __name__ == "__main__":
    build()
