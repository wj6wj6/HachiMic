import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from studio import reading, renders, service
from studio.settings import StudioError


class ReadingChecks(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "readings.json"
        self.readings = reading.Readings(self.path)

    def save(self, *pairs, simplify=True):
        return self.readings.save(dict(simplify=simplify, items=[{"from": a, "to": b} for a, b in pairs]))

    def test_traditional_script_becomes_simplified_with_same_length(self):
        for text, expected in {
            "請問這班列車為什麼還沒發車？": "请问这班列车为什么还没发车？",
            "後來於是徵求，氣溫35度，AI 語音": "后来于是征求，气温35度，AI 语音",
            "他看著著名的著作，睡著了": "他看着著名的著作，睡着了",
            "乾淨的乾坤，憑藉，聲名狼藉": "干净的乾坤，凭借，声名狼藉",
            "儺戲與茈胡": "傩戏与茈胡",
        }.items():
            self.assertEqual(reading.simplify(text), expected)
            self.assertEqual(len(text), len(expected))

    def test_simplified_script_is_unchanged(self):
        for text in ("他著有《三体》，显著的名著。", "明天上午九点，列车将从三号站台出发。", "Hello, 41 秒！"):
            self.assertEqual(reading.simplify(text), text)

    def test_entries_match_either_script_and_longest_first(self):
        self.save(("宿", "速"), ("宿儺", "素挪"), ("茈", "紫"))
        for text in ("宿儺看茈，新宿", "宿傩看茈，新宿"):
            self.assertEqual(self.readings.spoken(text), "素挪看紫，新速")

    def test_replacements_are_not_replaced_again(self):
        self.save(("甲", "乙"), ("乙", "丙"))
        self.assertEqual(self.readings.spoken("甲乙"), "乙丙")

    def test_original_script_is_kept_when_conversion_is_off(self):
        self.save(("茈", "紫"), simplify=False)
        self.assertEqual(self.readings.spoken("無限的茈"), "無限的紫")

    def test_entries_survive_restart_and_bad_input_changes_nothing(self):
        self.save(("茈", "紫"))
        for pairs in ((("茈", ""),), (("", "紫"),), (("宿儺", "a"), ("宿傩", "b")), (("字" * 21, "a"),),
                      (("a\nb", "c"),), tuple((str(n), "a") for n in range(201))):
            with self.assertRaises(StudioError):
                self.save(*pairs)
        self.assertEqual(self.readings.spoken("茈"), "紫")
        self.assertEqual(reading.Readings(self.path).listing(), self.readings.listing())
        with patch("studio.reading.save_json", side_effect=OSError), self.assertRaises(StudioError):
            self.save(("茈", "子"))
        self.assertEqual(self.readings.spoken("茈"), "紫")

    def test_unreadable_file_is_kept(self):
        self.path.write_text("{", encoding="utf-8")
        with self.assertRaises(StudioError):
            reading.Readings(self.path)
        self.assertEqual(self.path.read_text(encoding="utf-8"), "{")

    def test_job_keeps_the_written_text(self):
        self.save(("茈", "紫"))
        with patch("studio.renders.Readings", return_value=self.readings), patch("studio.renders.threading.Thread"):
            worker = renders.Renders("model", Mock(), Mock(), Mock())
        job = worker.submit(dict(voice="kimi", text="無限的茈"))
        self.assertEqual((job.text, job.spoken), ("無限的茈", "无限的紫"))
        app = service.Studio.__new__(service.Studio)
        app.renders = worker
        self.assertEqual(app.act("readings", {}), self.readings.listing())
        app.act("readings", dict(simplify=False, items=[]))
        self.assertEqual(json.loads(self.path.read_text(encoding="utf-8")), dict(simplify=False, items=[]))


if __name__ == "__main__":
    unittest.main()
