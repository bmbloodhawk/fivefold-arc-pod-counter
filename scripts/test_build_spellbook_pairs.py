"""Synthetic checks only. Run with python -B scripts/test_build_spellbook_pairs.py."""

import gzip
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch


spec = importlib.util.spec_from_file_location("spellbook", Path(__file__).with_name("build-spellbook-pairs.py"))
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)


def variant(labels=("Infinite green mana",), start=1):
    uses = [{"quantity": 1, "mustBeCommander": False, "usedFace": None,
             "card": {"id": start + i, "name": name, "faces": 1, "spoiler": False, "imageUri": "private"}}
            for i, name in enumerate(("Zulu", "A\u030Angstrom, \"the First\""))]
    return {"id": f"{start}-{start+1}", "status": "OK", "uses": uses, "requires": [],
            "spoiler": False, "legalities": {"commander": True}, "description": "private",
            "prices": {"example": 99}, "produces": [{"feature": {"name": s}} for s in labels]}


def bulk(rows):
    return json.dumps({"timestamp": "2026-12-22T10:24:13.971163+00:00", "version": "7.7.3",
                       "variants": rows, "aliases": [{"id": "99-101", "variant": None}]})


class SpellbookTests(unittest.TestCase):
    def test_stream_boundaries_and_projection(self):
        with patch.object(tool, "CHUNK", 7):
            data, total, eligible = tool.convert(io.StringIO(bulk([variant()])))
        self.assertEqual((total, eligible), (1, 1))
        self.assertEqual(data, {"version": 1, "asOf": "2026-12-22",
                                "pairs": [["Zulu", '\u00c5ngstrom, "the First"', "1-2", "loop"]]})

    def test_classification_is_conservative(self):
        for label, expected in [
            ("Win the game", "win"), ("Each opponent loses the game", "win"),
            ("Win the game at the beginning of your next upkeep", "other"),
            ("Target opponent loses the game", "other"), ("Each opponent with 20 or more life loses the game", "other"),
            ("Infinite draw triggers", "loop"), ("Near-infinite draw triggers", "other"),
            ("Infinitely large creature", "other"), ("Lock", "other"),
        ]:
            with self.subTest(label=label):
                pair = tool.extract(variant([label]))
                self.assertEqual(tool.PRIORITY[pair[1][0]], expected)

    def test_deterministic_pair_priority_and_ties(self):
        rows = [variant(["Other"]), variant(["Infinite mana"], 3),
                variant(["Win the game", "Infinite mana"], 7), variant(["Win the game"], 5)]
        rows[3]["uses"].reverse()
        for subset, expected in [(rows[:2], ["3-4", "loop"]), (rows, ["5-6", "win"])]:
            for ordered in (subset, subset[::-1]):
                data, total, eligible = tool.convert(io.StringIO(bulk(ordered)))
                self.assertEqual(total, eligible)
                self.assertEqual(len(data["pairs"]), 1)
                self.assertEqual(data["pairs"][0][2:], expected)

    def test_reject_unsupported_or_ambiguous_records(self):
        for fields in [{"status": "DRAFT"}, {"requires": [{}]}, {"legalities": {"commander": 1}},
                       {"spoiler": True}, {"uses": []}, {"uses": variant()["uses"] * 2}, {"id": "2-1"},
                       {"id": "1-2--5"}, {"produces": []}, {"produces": [{}]}]:
            self.assertIsNone(tool.extract({**variant(), **fields}))
        for fields in [{"quantity": True}, {"quantity": 2}, {"quantity": 1.0}, {"usedFace": 1},
                       {"mustBeCommander": True}, {"mustBeCommander": 0}]:
            row = variant()
            row["uses"][1].update(fields)
            self.assertIsNone(tool.extract(row))
        for fields in [{"id": 1}, {"id": True}, {"faces": 2}, {"spoiler": True}]:
            row = variant()
            row["uses"][1]["card"].update(fields)
            self.assertIsNone(tool.extract(row))
        for field in ["quantity", "mustBeCommander", "usedFace"]:
            row = variant()
            del row["uses"][0][field]
            self.assertIsNone(tool.extract(row))

    def test_name_and_unicode_boundaries(self):
        for name in ["", "Zulu", "zulu", " Hidden", "Hidden\n", "A\u202eB", "A\ud800B",
                     "A // B", "<bad>", "=bad", "A" * 241, "A" + "\U0001f0cf" * 120]:
            row = variant()
            row["uses"][1]["card"]["name"] = name
            self.assertIsNone(tool.extract(row))
        row = variant()
        row["uses"][1]["card"]["name"] = "A" + "\U0001f0cf" * 119
        self.assertIsNotNone(tool.extract(row))

    def test_invalid_documents_never_create_output(self):
        valid = bulk([variant()])
        cases = [valid[:-1], valid + "{}", bulk([]), valid.replace("7.7.3", "8.0.0"),
                 valid.replace("2026-12-22", "2026-02-30"), valid.replace('"status":', '"status": "OK", "status":'),
                 valid.replace('"aliases":', '"aliases": [], "aliases":'), valid.replace("99}", "NaN}")]
        with tempfile.TemporaryDirectory() as folder:
            source, output = Path(folder) / "fixture.gz", Path(folder) / "output.json"
            for index, value in enumerate(cases):
                with self.subTest(index=index):
                    source.write_bytes(gzip.compress(value.encode()))
                    with self.assertRaises(ValueError):
                        tool.build(source, output)
                    self.assertFalse(output.exists())
            source.write_bytes(gzip.compress(valid.encode())[:-3])
            with self.assertRaises(EOFError):
                tool.build(source, output)
            self.assertFalse(output.exists())
        with patch.object(tool, "MAX_RECORD", 80):
            with self.assertRaises(ValueError):
                tool.convert(io.StringIO(valid))

    def test_exclusive_output(self):
        with tempfile.TemporaryDirectory() as folder:
            source, output = Path(folder) / "fixture.gz", Path(folder) / "output.json"
            source.write_bytes(gzip.compress(bulk([variant()]).encode()))
            tool.build(source, output)
            original = output.read_bytes()
            self.assertEqual(json.loads(original)["pairs"][0][2:], ["1-2", "loop"])
            with self.assertRaises(FileExistsError):
                tool.build(source, output)
            self.assertEqual(original, output.read_bytes())


if __name__ == "__main__":
    unittest.main()
