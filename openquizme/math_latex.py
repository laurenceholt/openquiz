"""Small, non-expanding LaTeX grammar for K–12 math display.

No TeX runtime, commands that load files, raw markup, macros or external URLs.
Only the player's MathML vocabulary is produced. Display and scoring are separate.
"""

import re

_GREEK = dict(
    zip(
        [
            "alpha",
            "beta",
            "gamma",
            "delta",
            "epsilon",
            "varepsilon",
            "zeta",
            "eta",
            "theta",
            "iota",
            "kappa",
            "lambda",
            "mu",
            "nu",
            "xi",
            "pi",
            "rho",
            "sigma",
            "tau",
            "phi",
            "varphi",
            "chi",
            "psi",
            "omega",
            "Delta",
            "Sigma",
            "Omega",
        ],
        "αβγδϵεζηθικλμνξπρστϕφχψωΔΣΩ",
        strict=True,
    )
)
_SYMBOLS = {
    "times": "×",
    "cdot": "·",
    "div": "÷",
    "pm": "±",
    "mp": "∓",
    "le": "≤",
    "leq": "≤",
    "ge": "≥",
    "geq": "≥",
    "ne": "≠",
    "neq": "≠",
    "approx": "≈",
    "sim": "∼",
    "equiv": "≡",
    "cong": "≅",
    "infty": "∞",
    "circ": "°",
    "degree": "°",
    "angle": "∠",
    "triangle": "△",
    "perp": "⊥",
    "parallel": "∥",
    "to": "→",
    "rightarrow": "→",
    "leftrightarrow": "↔",
    "in": "∈",
    "notin": "∉",
    "cup": "∪",
    "cap": "∩",
    "ldots": "…",
    "cdots": "⋯",
    "%": "%",
    "$": "$",
    "{": "{",
    "}": "}",
    "|": "‖",
    "colon": ":",
}
_SPACE = {",": "0.17em", ";": "0.28em", ":": "0.22em", " ": "0.33em", "quad": "1em", "qquad": "2em"}
OPS = set("+-−/*=.,:!?|()[]<>%°'′″×÷·≤≥≠≈±∠△∞→")
FUNCTIONS = {
    "sin",
    "cos",
    "tan",
    "log",
    "ln",
    "sec",
    "csc",
    "cot",
    "arcsin",
    "arccos",
    "arctan",
    "max",
    "min",
}
# Match the browser's numberAt while spaces and delimiters are still available.
_NUMBER = re.compile(r"[0-9]+(?:\.[0-9]+)?|\.[0-9]+")
_GROUPED = re.compile(r"[0-9]{1,3}(?:(?:,|\{,\})[0-9]{3})+(?:\.[0-9]+)?(?![0-9])")


def _number_at(source: str, index: int):
    if grouped := _GROUPED.match(source, index):
        before = source[:index].rstrip()
        after = source[grouped.end() :].lstrip()
        if (
            "{,}" in grouped.group()
            or ",0" in grouped.group()
            or re.search(r"(?:[×÷*=]|\\(?:cdot|times|div)|[^\s([,]\s*[+−-])$", before)
            or re.match(r"[×÷+−*=-]|\\(?:cdot|times|div)\b", after)
            or (
                not before.endswith(("(", "[", ",", "\\{"))
                and not after.startswith((")", "]", ",", "\\}"))
            )
        ):
            return grouped
    return _NUMBER.match(source, index)


_COMMAND = re.compile(r"[A-Za-z]+|.")
_TEXT = re.compile(r"\{([^{}\\]{1,120})\}")


def _stack_numbers(nodes):
    """Stack simple numeric fractions. Leave chained division and powers intact."""
    i = 0
    while i < len(nodes):
        if (
            i + 2 < len(nodes)
            and nodes[i][0] == nodes[i + 2][0] == "mn"
            and nodes[i + 1] == ["mo", {}, "/"]
            and (not i or (nodes[i - 1][0] == "mo" and nodes[i - 1][2] not in ("/", "÷")))
            and (
                i + 3 == len(nodes)
                or (nodes[i + 3][0] == "mo" and nodes[i + 3][2] not in ("/", "÷"))
            )
        ):
            yield ["mfrac", {}, nodes[i], nodes[i + 2]]
            i += 3
        else:
            yield nodes[i]
            i += 1


class Latex:
    def __init__(self, raw):
        if not raw.strip() or len(raw) > 512:
            raise ValueError("Use 1–512 characters per math expression.")
        self.source = raw
        self.i = 0
        self.depth = 0

    def peek(self):
        while self.i < len(self.source) and self.source[self.i].isspace():
            self.i += 1
        return self.source[self.i : self.i + 1]

    def take(self):
        char = self.peek()
        if not char:
            raise ValueError("Missing LaTeX argument.")
        self.i += 1
        return char

    def row(self, stop=""):
        children = []
        left = 0
        while (char := self.peek()) != stop:
            if not char:
                raise ValueError("Unclosed LaTeX group.")
            if self.source.startswith(r"\left", self.i) and not self.source.startswith(
                r"\leftrightarrow", self.i
            ):
                self.i += 5
                if self.peek() not in ("(", "[", "|", "\\"):
                    raise ValueError("Missing left delimiter.")
                left += 1
            elif self.source.startswith(r"\right", self.i) and not self.source.startswith(
                r"\rightarrow", self.i
            ):
                self.i += 6
                if not left or self.peek() not in (")", "]", "|", "\\"):
                    raise ValueError("Missing paired right delimiter.")
                left -= 1
            base = self.atom()
            scripts = {}
            while self.peek() in ("^", "_"):
                token = self.take()
                if token in scripts:
                    raise ValueError("Duplicate subscript or superscript.")
                scripts[token] = self.atom(single=True)
            if len(scripts) == 2:
                base = ["msubsup", {}, base, scripts["_"], scripts["^"]]
            elif scripts:
                base = ["msup" if "^" in scripts else "msub", {}, base, *scripts.values()]
            children.append(base)
        if left or not children:
            raise ValueError("Incomplete LaTeX group.")
        if stop:
            self.i += 1
        children = list(_stack_numbers(children))
        return children[0] if len(children) == 1 else ["mrow", {}, *children]

    def atom(self, single=False):
        self.depth += 1
        if self.depth > 16:
            raise ValueError("Math nesting exceeds 16 levels.")
        try:
            c = self.take()
            if c == "{":
                return self.row("}")
            if c == "\\":
                return self.command()
            if not single and (m := _number_at(self.source, self.i - 1)):
                self.i = m.end()
                return ["mn", {}, m.group().replace("{,}", ",")]
            if c in "0123456789":
                return ["mn", {}, c]
            if c.isalpha():
                return ["mi", {}, c]
            if c in OPS:
                return ["mo", {}, {"-": "−", "*": "×"}.get(c, c)]
            raise ValueError("Unsupported math character or missing argument.")
        finally:
            self.depth -= 1

    def command(self):
        match = _COMMAND.match(self.source, self.i)
        if not match:
            raise ValueError("Incomplete LaTeX command.")
        key = match.group()
        self.i = match.end()
        if key in _GREEK:
            return ["mi", {}, _GREEK[key]]
        if key in _SYMBOLS:
            return ["mo", {}, _SYMBOLS[key]]
        if key in _SPACE:
            return ["mspace", {"width": _SPACE[key]}]
        if key in FUNCTIONS:
            return ["mi", {"mathvariant": "normal"}, key]
        if key in ("frac", "tfrac", "dfrac"):
            fraction = ["mfrac", {}, self.atom(single=True), self.atom(single=True)]
            if key != "frac":
                return ["mstyle", {"displaystyle": "true" if key == "dfrac" else "false"}, fraction]
            return fraction
        if key == "sqrt":
            if self.peek() == "[":
                self.i += 1
                index = self.row("]")
                return ["mroot", {}, self.atom(single=True), index]
            return ["msqrt", {}, self.atom(single=True)]
        if key in ("overline", "bar", "vec", "widehat", "hat"):
            accent = {"vec": "→", "widehat": "^", "hat": "^"}.get(key, "¯")
            return ["mover", {"accent": "true"}, self.atom(single=True), ["mo", {}, accent]]
        if key in ("text", "mathrm", "operatorname"):
            self.peek()
            match = _TEXT.match(self.source, self.i)
            if not match:
                raise ValueError("Use plain text inside text commands.")
            self.i = match.end()
            return ["mtext", {}, match[1]]
        raise ValueError("Unsupported LaTeX command. Use the documented math subset.")


def latex_node(raw: str, display=False):
    if not isinstance(raw, str) or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", raw):
        raise ValueError("Invalid math text.")
    return ["math", {"display": "block"} if display else {}, Latex(raw).row()]


_OPEN = re.compile(r"\\\(|\\\[|\\\$|\$\$|\$")
_END = {r"\(": r"\)", r"\[": r"\]", "$": "$", "$$": "$$"}
_FRACTION = re.compile(r"(?<![\w./])(\d{1,9})/(\d{1,9})(?![\w/]|\.\d)")


def _prose(text, stack_fractions):
    if not stack_fractions:
        if text:
            yield text
        return
    # Plain-text fractions appear vertically, including the fraction in a mixed number.
    pos = 0
    for m in _FRACTION.finditer(text):
        if m.start() > pos:
            yield text[pos : m.start()]
        yield ["math", {}, ["mfrac", {}, ["mn", {}, m[1]], ["mn", {}, m[2]]]]
        pos = m.end()
    if pos < len(text):
        yield text[pos:]


def parse_text(text: str, stack_fractions: bool = True) -> list[str | list]:
    r"""Use \( ... \) and \[ ... \] for unambiguous math within prose."""
    if not isinstance(text, str) or not text.strip() or len(text) > 8192 or "\x00" in text:
        raise ValueError("Use 1–8192 characters per text block.")
    result = []
    pos = 0
    while m := _OPEN.search(text, pos):
        result.extend(_prose(text[pos : m.start()], stack_fractions))
        mark = m.group()
        start = m.end()
        if mark == r"\$":
            result.append("$")
            pos = start
            continue
        closing = _END[mark]
        end = text.find(closing, start)
        if mark == "$" and (
            end < 0
            or text[start : start + 1].isspace()
            or text[end - 1 : end].isspace()
            or (text[start : start + 1].isdigit() and text[end + 1 : end + 2].isdigit())
        ):
            # Dollar prices in "A costs $4 and B costs $7" are ordinary text.
            result.append("$")
            pos = start
            continue
        if end < 0:
            raise ValueError("Unclosed LaTeX delimiter.")
        result.append(latex_node(text[start:end], mark in ("$$", r"\[")))
        pos = end + len(closing)
    result.extend(_prose(text[pos:], stack_fractions))
    return result
