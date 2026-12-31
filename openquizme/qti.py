"""A deliberately narrow QTI 3 item profile. Reject unsupported features before publishing."""

import re
from xml.etree import ElementTree as ET

from .math_render import render_text

URI = "http://www.imsglobal.org/xsd/imsqtiasi_v3p0"
TEMPLATE = "https://purl.imsglobal.org/spec/qti/v3p0/rptemplates/match_correct"
PREFIX = "{" + URI + "}"
META = "{http://www.w3.org/2001/XMLSchema-instance}schemaLocation"
RESPONSE = "RESPONSE"


def require(
    condition, message="Unsupported QTI 3 item. Use one plain-text interaction and match_correct."
):
    if not condition:
        raise ValueError(message)


def identifier(s):
    require(
        re.fullmatch(r"[a-zA-Z_][a-zA-Z0-9_.-]{0,63}", s),
        "Use distinct XML identifiers for choices and rows.",
    )
    return s


def text(s):
    require(
        s
        and not re.search(r"[\x00-\x08\x0b-\x1f\ufffe\uffff]", s)
        and "".join(piece for piece in render_text(s) if isinstance(piece, str)) == s,
        "QTI supports plain text only. Use native JSON for math notation and rich content.",
    )
    return s


def unpack(node, name, allowed=(), *, prose=False):
    require(node.tag == PREFIX + name and not node.attrib.keys() - set(allowed))
    require(not (node.tail or "").strip())
    if not prose:
        require(not (node.text or "").strip())
    return node.attrib


def plain(node, name, allowed=()):
    unpack(node, name, allowed, prose=True)
    if len(node):
        require(len(node) == 1 and not (node.text or "").strip())
        node = node[0]
        unpack(node, "p", prose=True)
        require(not len(node))
    return text(node.text)


def options(nodes, limit=None):
    result = {}
    for node in nodes:
        if limit is None:
            label = plain(node, "qti-simple-choice", ["identifier"])
        else:
            label = plain(node, "qti-simple-associable-choice", ["identifier", "match-max"])
            require(node.get("match-max") == limit)
        key = identifier(node.get("identifier", ""))
        require(key not in result)
        result[key] = label
    require(result)
    return result


def interaction(body, base, cardinality, values):
    unpack(body, "qti-item-body")
    require(1 <= len(body) <= 2)
    control = body[-1]
    if base == "integer":
        require(len(body) == 1 and cardinality == "single" and len(values) == 1)
        unpack(control, "p", prose=True)
        require(len(control) == 1)
        attrs = unpack(control[0], "qti-text-entry-interaction", ["response-identifier"])
        require(attrs.get("response-identifier") == RESPONSE and not len(control[0]))
        require(re.fullmatch(r"[+-]?[0-9]+", values[0]))
        return (
            text(control.text.rstrip() if control.text else ""),
            "ShortAnswer",
            {"input": "number", "unit": "", "forms": ["integer"]},
            values[0],
        )

    choice = base == "identifier"
    require(choice or base == "directedPair")
    suffix = "choices" if choice else "associations"
    minimum, maximum = "min-" + suffix, "max-" + suffix
    attrs = unpack(
        control,
        "qti-choice-interaction" if choice else "qti-match-interaction",
        [minimum, maximum, "response-identifier", "shuffle"],
    )
    require(
        attrs.get("response-identifier") == RESPONSE and attrs.get("shuffle", "false") == "false"
    )
    require(len(control))
    if len(body) == 2:
        prompt = plain(body[0], "p")
        groups = list(control)
    else:
        prompt = plain(control[0], "qti-prompt")
        groups = control[1:]
    lo, hi = attrs.get(minimum, "0"), attrs.get(maximum, "1")
    require(
        lo.isascii()
        and lo.isdigit()
        and hi.isascii()
        and hi.isdigit()
        and max(len(lo), len(hi)) <= 4
    )
    if choice:
        opts = options(groups)
        top = int(hi) or len(opts)
        require(cardinality == ("single" if top == 1 else "multiple"))
        return (
            prompt,
            "MultipleChoice" if top == 1 else "MultipleResponse",
            {"min": max(int(lo), 1), "max": top, "options": opts},
            values,
        )

    require(cardinality == "multiple" and len(groups) == 2 and len(groups[1]))
    for group in groups:
        unpack(group, "qti-simple-match-set")
    targets = options(groups[0], "1")
    n = len(targets)
    require(int(hi) in (0, n) and int(lo) in (0, n))
    limit = groups[1][0].get("match-max", "")
    require(limit in {"0", "1", str(n)})
    opts = options(groups[1], limit)
    require(not targets.keys() & opts.keys())
    pairs = [v.split() for v in values]
    require(len(pairs) == n and all(len(pair) == 2 for pair in pairs))
    return (
        prompt,
        "Matching",
        {"targets": targets, "options": opts, "capacityPerTarget": 1, "reuse": limit != "1"},
        dict(pairs),
    )


def read_qti(xml):
    # An in-memory Unicode string, no DTD, processing instructions, references to
    # external files or entity declarations. Only known QTI names and attributes.
    require(0 < len(xml) <= 256_000 and "<!" not in xml and "\x00" not in xml)
    require("<?" not in xml.removeprefix("<?xml "))
    try:
        root = ET.fromstring(xml)
    except ET.ParseError as exc:
        raise ValueError("Malformed XML.") from exc
    attrs = unpack(
        root,
        "qti-assessment-item",
        [
            "title",
            "identifier",
            "time-dependent",
            "adaptive",
            "{http://www.w3.org/XML/1998/namespace}lang",
            META,
        ],
    )
    require(
        len(root) == 4
        and attrs.get("identifier")
        and attrs.get("title")
        and attrs.get("time-dependent") == "false"
        and attrs.get("adaptive") == "false"
    )
    response, outcome, body, scoring = root
    attrs = unpack(response, "qti-response-declaration", ["base-type", "cardinality", "identifier"])
    require(attrs.get("identifier") == RESPONSE and len(response) == 1)
    unpack(response[0], "qti-correct-response")
    values = []
    for entry in response[0]:
        unpack(entry, "qti-value", prose=True)
        require(not len(entry) and entry.text)
        values.append(entry.text.strip())
    require(0 < len(values) <= 100)
    attrs2 = unpack(outcome, "qti-outcome-declaration", ["identifier", "base-type", "cardinality"])
    require(
        not len(outcome)
        and attrs2 == {"identifier": "SCORE", "base-type": "float", "cardinality": "single"}
    )
    unpack(scoring, "qti-response-processing", ["template"])
    require(not len(scoring) and scoring.get("template") == TEMPLATE)
    stem, kind, cfg, key = interaction(
        body, attrs.get("base-type"), attrs.get("cardinality"), values
    )
    return {"stem": stem, "itemType": kind, "config": cfg, "rubric": key}


def write_qti(item_id, source):
    require(not source.get("passageId"), "Use native JSON for shared passages.")
    require(not source.get("widgets"), "Use native JSON for questions with widgets.")
    cfg, key, kind = source["config"], source["rubric"], source["itemType"]
    require(kind != "WrittenResponse", "Use native JSON for teacher-marked writing.")
    matching, number = kind == "Matching", kind == "ShortAnswer"
    if number:
        require(
            cfg["input"] == "number" and cfg["forms"] == ["integer"] and not cfg["unit"],
            "Only unitless integer text entry can be scored equivalently by this QTI profile.",
        )
        base, values = "integer", [key.strip().replace("−", "-")]
    elif matching:
        require(
            not cfg.get("rowHeading") and not cfg["targets"].keys() & cfg["options"].keys(),
            "QTI matching requires distinct row and choice IDs and no custom row heading.",
        )
        base, values = "directedPair", [row + " " + key[row] for row in cfg["targetOrder"]]
    else:
        base, values = "identifier", key
    count = "multiple" if matching or kind == "MultipleResponse" else "single"
    root = ET.Element(
        "qti-assessment-item",
        {
            "xmlns": URI,
            "identifier": "oq_" + str(item_id),
            "title": "Question " + str(item_id),
            "adaptive": "false",
            "time-dependent": "false",
        },
    )
    sub = ET.SubElement
    declaration = sub(
        root,
        "qti-response-declaration",
        {"identifier": RESPONSE, "cardinality": count, "base-type": base},
    )
    correct = sub(declaration, "qti-correct-response")
    for val in values:
        sub(correct, "qti-value").text = val
    sub(
        root,
        "qti-outcome-declaration",
        {"identifier": "SCORE", "base-type": "float", "cardinality": "single"},
    )
    body = sub(root, "qti-item-body")
    attrs = {"response-identifier": RESPONSE}
    if number:
        line = sub(body, "p")
        line.text = text(source["stem"]) + " "
        sub(line, "qti-text-entry-interaction", attrs)
    else:
        attrs["shuffle"] = "false"
        if matching:
            n = len(cfg["targets"])
            attrs.update({"min-associations": str(n), "max-associations": str(n)})
            control = sub(body, "qti-match-interaction", attrs)
        else:
            attrs.update({"min-choices": str(cfg["min"]), "max-choices": str(cfg["max"])})
            control = sub(body, "qti-choice-interaction", attrs)
        sub(control, "qti-prompt").text = text(source["stem"])
        if matching:
            for group, order, limit in (
                ("targets", "targetOrder", "1"),
                ("options", "order", "0" if cfg["reuse"] else "1"),
            ):
                block = sub(control, "qti-simple-match-set")
                for k in cfg[order]:
                    sub(
                        block,
                        "qti-simple-associable-choice",
                        {"identifier": identifier(k), "match-max": limit},
                    ).text = text(cfg[group][k])
        else:
            for k in cfg["order"]:
                sub(control, "qti-simple-choice", {"identifier": identifier(k)}).text = text(
                    cfg["options"][k]
                )
    sub(root, "qti-response-processing", template=TEMPLATE)
    xml = ET.tostring(root, encoding="unicode")
    require(len(xml) <= 256_000, "Use native JSON for large questions.")
    return xml
