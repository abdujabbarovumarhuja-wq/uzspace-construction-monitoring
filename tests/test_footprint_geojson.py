"""Validate construction_site_footprints.geojson WGS84 geometry, EPSG:32642 area, and non-validation distance."""

from __future__ import annotations

import json
import pathlib
import unittest

import geopandas as gpd
from shapely.geometry import shape

ISO_ROOT = pathlib.Path(__file__).resolve().parents[1]
REPO_ROOT = ISO_ROOT
PACK = REPO_ROOT / "UZSPACE_Antigravity_Input" / "uzspace_ch2_new_tashkent_pack"
FP_PATH = ISO_ROOT / "handoff" / "map-data" / "construction_site_footprints.geojson"


class TestFootprintGeoJSON(unittest.TestCase):
    def test_wgs84_and_utm_area_consistency(self) -> None:
        raw_txt = FP_PATH.read_text(encoding="utf-8")
        self.assertNotIn("illegal", raw_txt.lower())
        self.assertNotIn("unpermitted", raw_txt.lower())

        fc = json.loads(raw_txt)
        self.assertEqual(fc["type"], "FeatureCollection")
        feats = fc["features"]
        self.assertEqual(len(feats), 10)

        gdf_wgs = gpd.read_file(FP_PATH)
        self.assertEqual(str(gdf_wgs.crs), "EPSG:4326")
        gdf_utm = gdf_wgs.to_crs("EPSG:32642")

        for idx, row in gdf_utm.iterrows():
            status = row["assessment_status"]
            if row.geometry is not None and not row.geometry.is_empty:
                self.assertTrue(row.geometry.is_valid)
                measured = round(float(row.geometry.area), -2)
                self.assertAlmostEqual(float(row["area_utm_m2"]), measured, delta=100.0)
                self.assertEqual(status, "delineated")
            elif status == "no_site_visible":
                self.assertEqual(float(row["area_utm_m2"]), 0.0)
            else:
                self.assertEqual(status, "boundary_unclear")
                self.assertIsNone(feats[idx]["properties"]["area_utm_m2"])

    @unittest.skipUnless(PACK.exists(), "Local organizer validation pack not present")
    def test_chg0008_outside_validation_and_dev(self) -> None:
        val_pts = list(gpd.read_file(PACK / "04_validation" / "validation_points.gpkg").geometry)
        dev_pts = list(gpd.read_file(PACK / "04_validation" / "dev_examples.gpkg").geometry)
        protected = val_pts + dev_pts

        gdf_utm = gpd.read_file(FP_PATH).to_crs("EPSG:32642")
        chg8 = gdf_utm[gdf_utm["site_id"] == "CHG-0008"]
        self.assertEqual(len(chg8), 2)
        for _, row in chg8.iterrows():
            min_dist = min(row.geometry.distance(pt) for pt in protected)
            self.assertGreater(min_dist, 1000.0)


if __name__ == "__main__":
    unittest.main()
