"""Score supported automatic response types. Invalid inputs never consume attempts."""

import re
import unicodedata
from fractions import Fraction

from .math_algebra import equivalent

_FRACTIONS = {
    "¼": "1/4",
    "½": "1/2",
    "¾": "3/4",
    "⅐": "1/7",
    "⅑": "1/9",
    "⅒": "1/10",
    "⅓": "1/3",
    "⅔": "2/3",
    "⅕": "1/5",
    "⅖": "2/5",
    "⅗": "3/5",
    "⅘": "4/5",
    "⅙": "1/6",
    "⅚": "5/6",
    "⅛": "1/8",
    "⅜": "3/8",
    "⅝": "5/8",
    "⅞": "7/8",
}


def number(raw, forms, unit=""):
    v = re.sub(r"^([+-])\s+", r"\1", re.sub("[−–—]", "-", raw.strip()))
    u = unit.strip()
    if u.lower() in ("$", "dollar", "dollars", "usd") and v.startswith("$"):
        v = v[1:].lstrip()
    elif u.lower() in ("%", "percent") and v.endswith("%"):
        v = v[:-1].rstrip()
    elif re.match("[a-zA-Z°]", u) and v.endswith(u):
        v = v[: -len(u)].rstrip()
    if re.fullmatch(r"[+-]?[0-9]{1,3}(,[0-9]{3})+(\.[0-9]+)?", v):
        v = v.replace(",", "")
    if glyph := _FRACTIONS.get(v[-1:]):
        v = re.sub(r"([0-9])$", r"\1 ", v[:-1].rstrip()) + glyph
    if "integer" in forms and re.fullmatch(r"[+-]?[0-9]+\.0+", v):
        v = v.split(".")[0]
    if len(v) > 64:
        raise ValueError()
    for name, pattern in [
        ("integer", r"[+-]?[0-9]+"),
        ("decimal", r"[+-]?[0-9]*\.[0-9]+"),
        ("fraction", r"[+-]?[0-9]+/[0-9]+"),
    ]:
        if name in forms and re.fullmatch(pattern, v):
            return Fraction(v)
    m = re.fullmatch(r"(-?)([0-9]+) ([0-9]+)/([0-9]+)", v)
    if "mixed" not in forms or not m or int(m[3]) >= int(m[4]):
        raise ValueError()
    return (-1 if m[1] else 1) * (int(m[2]) + Fraction(int(m[3]), int(m[4])))


def normalized_text(raw, config):
    if not isinstance(raw, str) or len(raw) > 256:
        raise ValueError()
    text = " ".join(raw.lower().split()).translate(str.maketrans("‘’“”", "''\"\""))
    if not config.get("exactAccents", True):
        text = "".join(
            c
            for c in unicodedata.normalize("NFD", text)
            if not unicodedata.category(c).startswith("M")
        )
    if not text.strip():
        raise ValueError()
    return unicodedata.normalize("NFC", text)


def numeric_entry(raw, stem):
    label = re.match(r"\s*([a-zA-Z])\s*=", raw)
    if not stem or not label:
        return raw
    text = re.sub(r"\\[a-zA-Z]+", " ", stem)
    text = re.sub(
        r"\ba\s+(?!(?:and|or|is|in|if|when|plus|minus|times)\b)(?=[a-z]{2})",
        " ",
        text,
        flags=re.IGNORECASE,
    )
    if re.search(r"\b[a-z]{2,3}\s*=|[0-9][a-z]{2,3}\b|[0-9]\s+x\s+[0-9]", text, re.IGNORECASE):
        raise ValueError()
    names = set(re.findall(r"(?<![a-z])[a-z](?![a-z])", text.lower()))
    if names != {label[1].lower()}:
        raise ValueError()
    return raw[label.end() :]


def score(kind, config, key, answer, *, stem=None):
    if kind in ("MultipleResponse", "MultipleChoice"):
        if not isinstance(answer, list) or not config["min"] <= len(answer) <= config["max"]:
            raise ValueError()
        if len(set(answer)) != len(answer) or any(v not in config["options"] for v in answer):
            raise ValueError()
        return set(answer) == set(key)
    if kind == "ShortAnswer":
        if config.get("input") == "text":
            if not isinstance(key, list) or not 1 <= len(key) <= 100:
                raise ValueError()
            accepted = [normalized_text(s, config) for s in key]
            raw = normalized_text(answer, config)
            return raw in accepted
        if config.get("input") == "algebra":
            return equivalent(config, key, answer)
        if not isinstance(answer, str):
            raise ValueError()
        return number(
            numeric_entry(answer, stem), config["forms"], config.get("unit", "")
        ) == number(key, ("integer", "decimal", "mixed", "fraction"))
    if kind == "Matching":
        if not isinstance(answer, dict) or answer.keys() != config["targets"].keys():
            raise ValueError()
        if any(v not in config["options"] for v in answer.values()):
            raise ValueError()
        if not config["reuse"] and len(set(answer.values())) != len(answer):
            raise ValueError()
        return answer == key
    raise ValueError("Unsupported interaction")
