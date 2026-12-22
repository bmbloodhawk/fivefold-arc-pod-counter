"""Build a local two-card index from Commander Spellbook (https://commanderspellbook.com/).

Input is a downloaded bulk variants JSON gzip. A pair is a lookup hint only:
prerequisites, mana, zones and timing can still prevent it from working.
"""

import argparse
from collections import Counter
from datetime import datetime
import gzip
import json
from pathlib import Path
import re
from time import perf_counter
from unicodedata import normalize


CHUNK = 128 * 1024
MAX_RECORD = 1024 * 1024  # decoded characters, including unneeded source metadata
MAX_PAIRS = 50_000
PRIORITY = ("win", "loop", "other")


def unique_object(items):
    result = dict(items)
    if len(result) != len(items):
        raise ValueError("Duplicate JSON key")
    return result


def reject_constant(_):
    raise ValueError("Invalid JSON constant")


class Reader:
    """Read the envelope and one variants/aliases object at a time."""

    def __init__(self, stream):
        self.stream = stream
        self.buffer = ""
        self.pos = 0
        self.decoder = json.JSONDecoder(object_pairs_hook=unique_object, parse_constant=reject_constant)

    def more(self):
        chunk = self.stream.read(CHUNK)
        self.buffer = self.buffer[self.pos:] + chunk
        self.pos = 0
        return bool(chunk)

    def peek(self):
        while True:
            while self.pos < len(self.buffer) and self.buffer[self.pos] in " \t\r\n":
                self.pos += 1
            if self.pos < len(self.buffer):
                return self.buffer[self.pos]
            if not self.more():
                return ""

    def take(self, char):
        if self.peek() != char:
            raise ValueError("Invalid bulk JSON structure")
        self.pos += 1

    def value(self, start):
        if self.peek() != start:
            raise ValueError("Unexpected bulk JSON value")
        while True:
            try:
                value, end = self.decoder.raw_decode(self.buffer, self.pos)
            except json.JSONDecodeError:
                if len(self.buffer) - self.pos >= MAX_RECORD or not self.more():
                    raise ValueError("Malformed, oversized or incomplete record") from None
                continue
            if end - self.pos > MAX_RECORD:
                raise ValueError("Oversized record")
            self.pos = end
            return value

    def array(self):
        self.take("[")
        if self.peek() != "]":
            while True:
                yield self.value("{")
                if self.peek() == "]":
                    break
                self.take(",")
        self.take("]")


def card_use(use):
    if not isinstance(use, dict) or use.get("mustBeCommander") is not False or use.get("usedFace", False) is not None:
        return None
    card = use.get("card")
    if not isinstance(card, dict) or card.get("spoiler") is not False:
        return None
    if any(type(n) is not int or n != 1 for n in (use.get("quantity"), card.get("faces"))):
        return None
    key, name = card.get("id"), card.get("name")
    if type(key) is not int or not 0 < key < 10**12 or not isinstance(name, str):
        return None
    name = normalize("NFC", name)
    if (not name or not name.isprintable() or name != name.strip() or len(name.encode("utf-16-le")) > 480
            or "<" in name or ">" in name
            or not any(c.isalpha() for c in name) or "//" in name or name[0] in "=+-@"):
        return None
    return key, name


def extract(variant):
    legal = variant.get("legalities")
    uses = variant.get("uses")
    if (variant.get("status") != "OK" or variant.get("spoiler") is not False
            or not isinstance(legal, dict) or legal.get("commander") is not True
            or variant.get("requires") != [] or not isinstance(uses, list) or len(uses) != 2):
        return None
    first, second = map(card_use, uses)
    if not first or not second or first[0] == second[0] or first[1].casefold() == second[1].casefold():
        return None
    # Template-free variant IDs are the two numeric card IDs in ascending order.
    variant_id = variant.get("id")
    if variant_id != "-".join(map(str, sorted((first[0], second[0])))):
        return None
    produces = variant.get("produces")
    if not isinstance(produces, list) or not produces:
        return None
    result = "other"
    for product in produces:
        feature = product.get("feature") if isinstance(product, dict) else None
        label = feature.get("name") if isinstance(feature, dict) else None
        if not isinstance(label, str) or not label or not label.isprintable() or label != label.strip():
            return None
        if label in ("Win the game", "Each opponent loses the game"):
            result = "win"
        elif label.startswith("Infinite ") and result == "other":
            result = "loop"
    names = tuple(sorted((first[1], second[1])))
    return names, (PRIORITY.index(result), variant_id)


def convert(stream):
    reader = Reader(stream)
    reader.take("{")
    fields, best = {}, {}
    total = eligible = 0
    while True:
        key = reader.value('"')
        reader.take(":")
        if key in fields or key not in {"version", "timestamp", "variants", "aliases"}:
            raise ValueError("Unexpected or duplicate bulk field")
        if key in {"version", "timestamp"}:
            fields[key] = reader.value('"')
        else:
            fields[key] = True
            for row in reader.array():
                if key == "aliases":
                    continue
                total += 1
                pair = extract(row)
                if pair:
                    eligible += 1
                    names, choice = pair
                    if names not in best or choice < best[names]:
                        best[names] = choice
                    if len(best) > MAX_PAIRS:
                        raise ValueError("Too many pairs")
        if reader.peek() == "}":
            break
        reader.take(",")
    reader.take("}")
    if reader.peek() or not best or not re.fullmatch(r"7\.[0-9]+\.[0-9]+", fields.get("version", "")):
        raise ValueError("Empty, trailing or unsupported bulk data")
    timestamp = datetime.fromisoformat(fields.get("timestamp", "").replace("Z", "+00:00"))
    if timestamp.tzinfo is None:
        raise ValueError("Missing snapshot timezone")
    pairs = [[*names, key, PRIORITY[rank]] for names, (rank, key) in sorted(best.items())]
    return {"version": 1, "asOf": timestamp.date().isoformat(), "pairs": pairs}, total, eligible


def build(source, destination):
    if destination.exists():
        raise FileExistsError("Output already exists")
    with gzip.open(source, "rt", encoding="utf-8") as stream:
        data, total, eligible = convert(stream)
    # Validate the entire document and gzip trailer before creating any file.
    with destination.open("x", encoding="utf-8", newline="\n") as output:
        json.dump(data, output, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
        output.write("\n")
    return data, total, eligible


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    start = perf_counter()
    try:
        data, total, eligible = build(args.input, args.output)
    except (ValueError, OSError, EOFError, RecursionError) as error:
        parser.error(str(error))
    counts = Counter(row[-1] for row in data["pairs"])
    print(f"{data['asOf']}  variants={total} eligible={eligible} pairs={len(data['pairs'])} "
          + " ".join(f"{key}={counts[key]}" for key in PRIORITY)
          + f" elapsed={perf_counter() - start:.2f}s")


if __name__ == "__main__":
    main()
