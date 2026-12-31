// QTI 3 interchange for one plain-text, automatically scored interaction.
// Reject unsupported markup or response-processing rules before publication.
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { renderText } from "./math/latex.ts";

const NS = "http://www.imsglobal.org/xsd/imsqtiasi_v3p0";
const TEMPLATE =
  "https://purl.imsglobal.org/spec/qti/v3p0/rptemplates/match_correct";
const XSI = "http://www.w3.org/2001/XMLSchema-instance";
const RESPONSE = "RESPONSE";
const maxSize = 256_000;
const invalidChars =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/u;
function check(
  condition: unknown,
  message = "Unsupported QTI 3 item. Use one plain-text interaction and match_correct.",
): asserts condition {
  if (!condition) throw new Error(message);
}
function identifier(s: string) {
  check(
    typeof s === "string" &&
      /^[a-zA-Z_][a-zA-Z0-9_.-]{0,63}$/.test(s) &&
      !["__proto__", "constructor", "prototype"].includes(s),
    "Use distinct XML identifiers for choices and rows.",
  );
  return s;
}
function plainText(s: string) {
  check(
    s &&
      !invalidChars.test(s) &&
      renderText(s)
        .filter((x) => typeof x === "string")
        .join("") === s,
    "QTI supports plain text only. Use native JSON for math notation and rich content.",
  );
  return s;
}
const entities: Record<string, string> = {
  lt: "<",
  gt: ">",
  amp: "&",
  quot: '"',
  apos: "'",
};
function decode(s: string) {
  // DTDs and entity declarations are forbidden. Decode built-ins and numeric
  // character references once, preserving literal escaped reference text.
  const result = s.replace(
    /&(?:(lt|gt|amp|quot|apos|#x[\da-fA-F]+|#\d+);)?/g,
    (_, key: string) => {
      check(key, "Malformed XML.");
      if (key[0] !== "#") return entities[key];
      const n =
        key[1] === "x"
          ? Number.parseInt(key.slice(2), 16)
          : Number(key.slice(1));
      check(n <= 0x10ffff, "Malformed XML.");
      return String.fromCodePoint(n);
    },
  );
  check(!invalidChars.test(result), "Malformed XML.");
  return result;
}

type Element = {
  name: string;
  attrs: Record<string, string>;
  children: Element[];
  text: string;
};
function element(raw: any, marks: Record<string, string> = {}): Element {
  const tag = Object.keys(raw).find((k) => k !== ":@");
  check(tag && Array.isArray(raw[tag]));
  const attrs: Record<string, string> = Object.create(null);
  const namespaces = { ...marks };
  for (const [name, attr] of Object.entries(raw[":@"] ?? {})) {
    const key = name.slice(2);
    check(typeof attr === "string" && name.startsWith("@_"));
    if (key === "xmlns" || key.startsWith("xmlns:")) {
      const prefix = key === "xmlns" ? "" : key.slice(6);
      check(
        !["__proto__", "constructor", "prototype", "xml", "xmlns"].includes(
          prefix,
        ),
      );
      namespaces[prefix] = decode(attr);
    }
  }
  for (const [name, attr] of Object.entries(raw[":@"] ?? {})) {
    let key = name.slice(2);
    if (key === "xmlns" || key.startsWith("xmlns:")) continue;
    if (
      key.endsWith(":schemaLocation") &&
      namespaces[key.split(":")[0]] === XSI
    )
      key = "schemaLocation";
    else check(key !== "schemaLocation");
    check(!Object.hasOwn(attrs, key));
    attrs[key] = decode(String(attr));
  }
  const parts = tag.split(":");
  check(
    parts.length <= 2 && namespaces[parts.length === 1 ? "" : parts[0]] === NS,
  );
  const children: Element[] = [];
  let text = "";
  for (const child of raw[tag]) {
    if (Object.hasOwn(child, "#text")) {
      const s = decode(child["#text"]);
      if (children.length) check(!s.trim());
      else text += s;
    } else children.push(element(child, namespaces));
  }
  return { name: parts.at(-1)!, attrs, children, text };
}
function unpack(
  node: Element,
  name: string,
  allowed: string[] = [],
  prose = false,
) {
  check(
    node?.name === name &&
      Object.keys(node.attrs).every((k) => allowed.includes(k)) &&
      (prose || !node.text.trim()),
  );
  return node.attrs;
}
function plain(node: Element, name: string, allowed: string[] = []) {
  unpack(node, name, allowed, true);
  if (node.children.length) {
    check(node.children.length === 1 && !node.text.trim());
    node = node.children[0];
    unpack(node, "p", [], true);
    check(node.children.length === 0);
  }
  return plainText(node.text);
}
function options(nodes: Element[], limit?: string) {
  const values: Record<string, string> = Object.create(null);
  check(nodes.length > 0 && nodes.length <= 100);
  for (const node of nodes) {
    const label =
      limit === undefined
        ? plain(node, "qti-simple-choice", ["identifier"])
        : plain(node, "qti-simple-associable-choice", [
            "identifier",
            "match-max",
          ]);
    if (limit !== undefined) check(node.attrs["match-max"] === limit);
    const key = identifier(node.attrs.identifier);
    check(!Object.hasOwn(values, key));
    values[key] = label;
  }
  return values;
}
function interaction(
  body: Element,
  base: string,
  cardinality: string,
  values: string[],
) {
  unpack(body, "qti-item-body");
  check(body.children.length === 1 || body.children.length === 2);
  const control = body.children.at(-1)!;
  if (base === "integer") {
    check(
      body.children.length === 1 &&
        cardinality === "single" &&
        values.length === 1,
    );
    unpack(control, "p", [], true);
    check(control.children.length === 1);
    const input = control.children[0];
    const attrs = unpack(input, "qti-text-entry-interaction", [
      "response-identifier",
    ]);
    check(
      attrs["response-identifier"] === RESPONSE &&
        !input.children.length &&
        /^[+-]?[0-9]+$/.test(values[0]),
    );
    return {
      stem: plainText(control.text.trimEnd()),
      itemType: "ShortAnswer",
      config: { input: "number", unit: "", forms: ["integer"] },
      rubric: values[0],
    };
  }
  const choice = base === "identifier";
  check(choice || base === "directedPair");
  const suffix = choice ? "choices" : "associations";
  const min = "min-" + suffix,
    max = "max-" + suffix;
  const attrs = unpack(
    control,
    choice ? "qti-choice-interaction" : "qti-match-interaction",
    [min, max, "response-identifier", "shuffle"],
  );
  check(
    attrs["response-identifier"] === RESPONSE &&
      (attrs.shuffle ?? "false") === "false" &&
      control.children.length,
  );
  const inside = body.children.length === 1;
  const stem = inside
    ? plain(control.children[0], "qti-prompt")
    : plain(body.children[0], "p");
  const groups = control.children.slice(inside ? 1 : 0);
  const lo = attrs[min] ?? "0",
    hi = attrs[max] ?? "1";
  check(/^\d{1,4}$/.test(lo) && /^\d{1,4}$/.test(hi));
  if (choice) {
    const opts = options(groups);
    const top = Number(hi) || Object.keys(opts).length;
    const lower = Math.max(1, Number(lo));
    check(
      cardinality === (top === 1 ? "single" : "multiple") &&
        top <= Object.keys(opts).length,
    );
    check(
      values.length >= lower &&
        values.length <= top &&
        new Set(values).size === values.length &&
        values.every((v) => Object.hasOwn(opts, v)),
    );
    return {
      stem,
      itemType: top === 1 ? "MultipleChoice" : "MultipleResponse",
      config: { min: lower, max: top, options: opts },
      rubric: values,
    };
  }
  check(
    cardinality === "multiple" &&
      groups.length === 2 &&
      groups[1].children.length,
  );
  for (const group of groups) unpack(group, "qti-simple-match-set");
  const targets = options(groups[0].children, "1");
  const n = Object.keys(targets).length;
  check([0, n].includes(Number(hi)) && [0, n].includes(Number(lo)));
  const limit = groups[1].children[0].attrs["match-max"];
  check(["0", "1", String(n)].includes(limit));
  const opts = options(groups[1].children, limit);
  check(!Object.keys(targets).some((k) => Object.hasOwn(opts, k)));
  const pairs = values.map((s) => s.split(/\s+/));
  check(
    pairs.length === n &&
      pairs.every(
        (p) =>
          p.length === 2 &&
          Object.hasOwn(targets, p[0]) &&
          Object.hasOwn(opts, p[1]),
      ),
  );
  check(
    new Set(pairs.map((p) => p[0])).size === n &&
      (limit !== "1" || new Set(pairs.map((p) => p[1])).size === n),
  );
  return {
    stem,
    itemType: "Matching",
    config: {
      targets,
      options: opts,
      capacityPerTarget: 1,
      reuse: limit !== "1",
    },
    rubric: Object.fromEntries(pairs),
  };
}

export function readQti(xml: string) {
  check(
    typeof xml === "string" &&
      xml.length > 0 &&
      xml.length <= maxSize &&
      !xml.includes("<!") &&
      !invalidChars.test(xml),
  );
  check(!xml.replace(/^<\?xml /, "").includes("<?"));
  const parser = new XMLParser({
    ignoreDeclaration: true,
    ignoreAttributes: false,
    preserveOrder: true,
    trimValues: false,
    parseTagValue: false,
    parseAttributeValue: false,
    processEntities: false,
    maxNestedTags: 16,
  });
  let parsed: any[];
  try {
    check(XMLValidator.validate(xml) === true);
    parsed = parser.parse(xml);
  } catch {
    throw new Error("Malformed XML.");
  }
  check(parsed.length === 1);
  const root = element(parsed[0]);
  const attrs = unpack(root, "qti-assessment-item", [
    "title",
    "identifier",
    "time-dependent",
    "adaptive",
    "xml:lang",
    "schemaLocation",
  ]);
  check(
    root.children.length === 4 &&
      attrs.identifier &&
      attrs.title &&
      attrs["time-dependent"] === "false" &&
      attrs.adaptive === "false",
  );
  const [response, outcome, body, processing] = root.children;
  const a = unpack(response, "qti-response-declaration", [
    "base-type",
    "cardinality",
    "identifier",
  ]);
  check(a.identifier === RESPONSE && response.children.length === 1);
  const correct = response.children[0];
  unpack(correct, "qti-correct-response");
  check(correct.children.length >= 1 && correct.children.length <= 100);
  const values = correct.children.map((entry) => {
    unpack(entry, "qti-value", [], true);
    check(!entry.children.length && entry.text.trim());
    return entry.text.trim();
  });
  const o = unpack(outcome, "qti-outcome-declaration", [
    "identifier",
    "base-type",
    "cardinality",
  ]);
  check(
    !outcome.children.length &&
      o.identifier === "SCORE" &&
      o["base-type"] === "float" &&
      o.cardinality === "single",
  );
  unpack(processing, "qti-response-processing", ["template"]);
  check(!processing.children.length && processing.attrs.template === TEMPLATE);
  return interaction(body, a["base-type"], a.cardinality, values);
}

function escaped(s: string) {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}
function tag(
  name: string,
  attrs: Record<string, string | number> = {},
  body?: string,
) {
  const start =
    "<" +
    name +
    Object.entries(attrs)
      .map(([key, value]) => " " + key + '="' + escaped(String(value)) + '"')
      .join("");
  return body === undefined
    ? start + " />"
    : start + ">" + body + "</" + name + ">";
}
export function writeQti(itemId: string, source: any): string {
  check(!source.passageId, "Use native JSON for shared passages.");
  check(!source.widgets?.length, "Use native JSON for questions with widgets.");
  const { config: cfg, rubric: key, itemType: kind } = source;
  const matching = kind === "Matching",
    integer = kind === "ShortAnswer";
  check(
    matching ||
      integer ||
      kind === "MultipleChoice" ||
      kind === "MultipleResponse",
  );
  let base: string, values: string[];
  if (integer) {
    check(
      cfg.input === "number" &&
        cfg.forms.length === 1 &&
        cfg.forms[0] === "integer" &&
        !cfg.unit,
      "Only unitless integer text entry can be scored equivalently by this QTI profile.",
    );
    base = "integer";
    values = [key.trim().replaceAll("−", "-")];
    check(/^[+-]?[0-9]+$/.test(values[0]));
  } else if (matching) {
    check(
      !cfg.rowHeading &&
        !Object.keys(cfg.targets).some((k) => Object.hasOwn(cfg.options, k)),
      "QTI matching requires distinct row and choice IDs and no custom row heading.",
    );
    base = "directedPair";
    values = cfg.targetOrder.map(
      (k: string) => identifier(k) + " " + identifier(key[k]),
    );
  } else {
    base = "identifier";
    values = key.map(identifier);
  }
  const answer = tag(
    "qti-response-declaration",
    {
      identifier: RESPONSE,
      cardinality:
        matching || kind === "MultipleResponse" ? "multiple" : "single",
      "base-type": base,
    },
    tag(
      "qti-correct-response",
      {},
      values.map((v) => tag("qti-value", {}, escaped(v))).join(""),
    ),
  );
  const score = tag("qti-outcome-declaration", {
    identifier: "SCORE",
    "base-type": "float",
    cardinality: "single",
  });
  const attrs = { "response-identifier": RESPONSE };
  const stem = escaped(plainText(source.stem));
  let body: string;
  if (integer)
    body = tag("p", {}, stem + " " + tag("qti-text-entry-interaction", attrs));
  else {
    const prompt = tag("qti-prompt", {}, stem);
    if (matching) {
      const n = Object.keys(cfg.targets).length;
      const group = (name: string, order: string, limit: string) =>
        tag(
          "qti-simple-match-set",
          {},
          cfg[order]
            .map((id: string) =>
              tag(
                "qti-simple-associable-choice",
                { identifier: identifier(id), "match-max": limit },
                escaped(plainText(cfg[name][id])),
              ),
            )
            .join(""),
        );
      body = tag(
        "qti-match-interaction",
        {
          ...attrs,
          shuffle: "false",
          "min-associations": n,
          "max-associations": n,
        },
        prompt +
          group("targets", "targetOrder", "1") +
          group("options", "order", cfg.reuse ? "0" : "1"),
      );
    } else {
      body = tag(
        "qti-choice-interaction",
        {
          ...attrs,
          shuffle: "false",
          "min-choices": cfg.min,
          "max-choices": cfg.max,
        },
        prompt +
          cfg.order
            .map((id: string) =>
              tag(
                "qti-simple-choice",
                { identifier: identifier(id) },
                escaped(plainText(cfg.options[id])),
              ),
            )
            .join(""),
      );
    }
  }
  const xml = tag(
    "qti-assessment-item",
    {
      xmlns: NS,
      identifier: "oq_" + itemId,
      title: "Question " + itemId,
      adaptive: "false",
      "time-dependent": "false",
    },
    answer +
      score +
      tag("qti-item-body", {}, body) +
      tag("qti-response-processing", { template: TEMPLATE }),
  );
  check(xml.length <= maxSize, "Use native JSON for large questions.");
  return xml;
}
