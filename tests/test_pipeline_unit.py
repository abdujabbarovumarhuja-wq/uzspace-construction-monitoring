"""Offline unit tests for Sentinel-2 spectral indices, rules, and validation helpers."""

from __future__ import annotations

import json
import unittest
from pathlib import Path

import numpy as np
from shapely.geometry import GeometryCollection, LineString, Polygon

from pipeline.detector import (
    aoi_sector_label,
    classify_change_type,
    compute_indices,
    extract_polygonal,
    safe_ratio,
)
from pipeline.validate import _map_category

ROOT = Path(__file__).resolve().parent.parent


class TestPipelineHelpers(unittest.TestCase):
    def test_safe_ratio_handles_zero_denominator(self) -> None:
        num = np.array([1.0, 2.0, -3.0], dtype=np.float32)
        den = np.array([2.0, 0.0, 1e-9], dtype=np.float32)
        res = safe_ratio(num, den)
        self.assertEqual(res.dtype, np.float32)
        self.assertAlmostEqual(float(res[0]), 0.5, places=6)
        self.assertEqual(float(res[1]), 0.0)
        self.assertEqual(float(res[2]), 0.0)

    def test_compute_indices_expected_values(self) -> None:
        # Bands: [B02, B03, B04, B08, B11, B12] scaled by 10000.0
        cube = np.zeros((6, 2, 2), dtype=np.uint16)
        # Pixel (0,0): B02=1000, B03=1000, B04=1000, B08=3000, B11=1000, B12=1000
        cube[:, 0, 0] = [1000, 1000, 1000, 3000, 1000, 1000]
        # Pixel (0,1): uniform zero reflectance
        cube[:, 0, 1] = 0
        idx = compute_indices(cube, scale=10000.0)

        self.assertAlmostEqual(float(idx["ndvi"][0, 0]), (0.3 - 0.1) / (0.3 + 0.1), places=5)
        self.assertAlmostEqual(float(idx["ndbi"][0, 0]), (0.1 - 0.3) / (0.1 + 0.3), places=5)
        self.assertAlmostEqual(float(idx["mndwi"][0, 0]), 0.0, places=5)
        self.assertAlmostEqual(float(idx["bright_vis"][0, 0]), 0.1, places=5)
        self.assertEqual(float(idx["ndvi"][0, 1]), 0.0)

    def test_classify_change_type(self) -> None:
        self.assertEqual(classify_change_type(0.1, 0.45, 0.1, 5000.0, 0.6, 50.0), "earthworks")
        self.assertEqual(classify_change_type(0.1, 0.1, 0.1, 30000.0, 0.6, 50.0), "earthworks")
        self.assertEqual(classify_change_type(0.1, 0.1, 0.1, 4000.0, 0.18, 25.0), "road")
        self.assertEqual(classify_change_type(0.1, 0.1, 0.6, 5000.0, 0.5, 50.0), "building_footprint")
        self.assertEqual(classify_change_type(0.1, 0.1, 0.6, 15000.0, 0.5, 50.0), "paved_surface")
        self.assertEqual(classify_change_type(0.6, 0.1, 0.1, 2000.0, 0.7, 50.0), "building_footprint")
        self.assertEqual(classify_change_type(0.2, 0.2, 0.2, 2000.0, 0.7, 150.0), "other")

    def test_extract_polygonal_filters_non_polygonal(self) -> None:
        poly = Polygon([(0, 0), (1, 0), (1, 1), (0, 1)])
        line = LineString([(0, 0), (2, 2)])
        gc = GeometryCollection([poly, line])
        res = extract_polygonal(gc)
        self.assertIsNotNone(res)
        self.assertAlmostEqual(res.area, 1.0, places=6)
        self.assertIsNone(extract_polygonal(line))
        self.assertIsNone(extract_polygonal(None))

    def test_aoi_sector_label(self) -> None:
        bounds = (0.0, 0.0, 100.0, 100.0)
        self.assertEqual(aoi_sector_label(50.0, 50.0, bounds), "central New Tashkent")
        self.assertEqual(aoi_sector_label(10.0, 90.0, bounds), "northern-western New Tashkent")
        self.assertEqual(aoi_sector_label(50.0, 10.0, bounds), "southern New Tashkent")

    def test_validation_category_mapping(self) -> None:
        self.assertEqual(_map_category("uncertain", False), "uncertain_cases")
        self.assertEqual(_map_category("uncertain", True), "uncertain_cases")
        self.assertEqual(_map_category("construction_change", True), "supported_detections")
        self.assertEqual(_map_category("construction_change", False), "missed_changes")
        self.assertEqual(_map_category("unchanged", True), "false_positives")
        self.assertEqual(_map_category("unchanged", False), "correctly_unchanged")
        with self.assertRaises(ValueError):
            _map_category("unknown_label", False)

    def test_frozen_config_parameters(self) -> None:
        cfg = json.loads((ROOT / "pipeline" / "config.json").read_text(encoding="utf-8"))
        self.assertTrue(cfg["frozen_before_validation"])
        self.assertEqual(cfg["crs_projected"], "EPSG:32642")
        self.assertEqual(cfg["crs_geographic"], "EPSG:4326")
        self.assertEqual(cfg["detection_rule"]["mmu_m2"], 1000.0)
        self.assertEqual(cfg["detection_rule"]["connectivity"], 8)


if __name__ == "__main__":
    unittest.main()
