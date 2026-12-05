"""Verification tests for frozen official deliverables, map-data checks, and repo safety."""

from __future__ import annotations

import json
import re
import shutil
import tempfile
import unittest
from pathlib import Path

import geopandas as gpd
from PIL import Image

from pipeline.verify_outputs import verify, verify_map_data

ROOT = Path(__file__).resolve().parent.parent


class TestOutputsAndRepo(unittest.TestCase):
    def test_official_outputs_verify_cleanly_offline(self) -> None:
        summary = verify(ROOT, require_aoi=False, require_map_data=False)
        self.assertTrue(summary["verified"])
        self.assertEqual(summary["candidate_sites"], 3350)
        self.assertAlmostEqual(float(summary["total_area_m2"]), 12176200.0, delta=0.5)
        self.assertAlmostEqual(float(summary["total_area_ha"]), 1217.62, delta=0.05)
        self.assertEqual(summary["validation_total"], 26)
        self.assertEqual(
            summary["validation_categories"],
            {
                "correctly_unchanged": 10,
                "missed_changes": 8,
                "uncertain_cases": 6,
                "supported_detections": 2,
            },
        )

    def test_verify_map_data_allows_optional_layers_and_rejects_missing(self) -> None:
        out_gj = gpd.read_file(ROOT / "outputs" / "review_queue.geojson")
        with tempfile.TemporaryDirectory() as td:
            map_dir = Path(td)
            Image.new("RGBA", (8, 8), (0, 0, 0, 255)).save(map_dir / "before.png")
            Image.new("RGBA", (8, 8), (255, 255, 255, 255)).save(map_dir / "after.png")
            (map_dir / "imagery.json").write_text(
                json.dumps(
                    {
                        "before": "before.png",
                        "after": "after.png",
                        "period_1": "2023-08-17",
                        "period_2": "2025-08-16",
                        "bounds": [[41.16, 69.34], [41.36, 69.62]],
                    }
                ),
                encoding="utf-8",
            )
            shutil.copy2(ROOT / "outputs" / "review_queue.geojson", map_dir / "review_queue.geojson")
            (map_dir / "yerdelta_rf_pure_v1.geojson").write_text("{}", encoding="utf-8")

            info = verify_map_data(map_dir, out_gj)
            self.assertTrue(info["map_data_verified"])
            self.assertEqual(info["optional_map_files"], ["yerdelta_rf_pure_v1.geojson"])

            (map_dir / "before.png").unlink()
            with self.assertRaises(AssertionError):
                verify_map_data(map_dir, out_gj)

    def test_web_has_no_external_urls_and_preserves_banners(self) -> None:
        web_dir = ROOT / "web"
        for p in web_dir.rglob("*"):
            if not p.is_file() or p.suffix.lower() not in {".html", ".css", ".js"}:
                continue
            txt = p.read_text(encoding="utf-8")
            self.assertIsNone(
                re.search(r"https?://", txt, re.IGNORECASE),
                f"External URL found in {p}",
            )

        permits_html = (web_dir / "demo" / "permits.html").read_text(encoding="utf-8")
        self.assertIn("SYNTHETIC PERMIT RECORDS", permits_html)
        self.assertIn("DEMO ONLY", permits_html)
        self.assertIn("No matching demo permit", permits_html)
        self.assertIn("Requires review", permits_html)

        demo_data_js = (web_dir / "demo" / "demo_data.js").read_text(encoding="utf-8")
        self.assertIn('"synthetic_registry":true', demo_data_js)

        imagery_html = (web_dir / "demo" / "index.html").read_text(encoding="utf-8")
        self.assertIn("AI-ENHANCED PREVIEW", imagery_html)
        self.assertIn("NOT USED FOR DETECTION", imagery_html)


if __name__ == "__main__":
    unittest.main()
