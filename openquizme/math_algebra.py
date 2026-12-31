"""Deterministic algebra for short answers over the real numbers.

Expressions are compared as exact multivariate polynomials. Equations are
compared by their real solution sets, including repeated and irrational roots.
There is no Python expression evaluation, external service or random sampling.
"""

import re
from fractions import Fraction
from itertools import pairwise

# Each monomial is the sorted string of its variables, so xyx becomes xxy.
Poly = dict[str, Fraction]
ONE = {"": Fraction(1)}
MAX_CHARS = 180
MAX_DEGREE = 8
MAX_TERMS = 64
MAX_BITS = 160
_SUPERSCRIPTS = "⁰¹²³⁴⁵⁶⁷⁸⁹"
_TOKEN = re.compile(r"\d+(?:\.\d+)?|\.\d+|[a-z()+*/^=-]", re.ASCII)
_TOO_LARGE = "This expression is too complex for the exact scoring limits."


def _put(out: Poly, term: str, amount: Fraction):
    new = out.get(term, 0) + amount
    if not new:
        out.pop(term, None)
        return
    if (
        len(term) > MAX_DEGREE
        or max(new.numerator.bit_length(), new.denominator.bit_length()) > MAX_BITS
        or (term not in out and len(out) >= MAX_TERMS)
    ):
        raise ValueError(_TOO_LARGE)
    out[term] = new


def _add(a: Poly, b: Poly, sign=1) -> Poly:
    out = a.copy()
    for term, value in b.items():
        _put(out, term, sign * value)
    return out


def _multiply(a: Poly, b: Poly) -> Poly:
    if len(a) * len(b) > 1024:
        raise ValueError(_TOO_LARGE)
    out = {}
    for x, c in a.items():
        for y, d in b.items():
            _put(out, "".join(sorted(x + y)), c * d)
    return out


def _tokens(raw):
    if not isinstance(raw, str) or not 0 < len(raw) <= MAX_CHARS:
        raise ValueError("Use a nonempty answer of at most 180 characters.")
    source = (
        re.sub(
            "[A-Z]",
            lambda m: m[0] if m[0].lower() in raw else m[0].lower(),
            re.sub("[−–—]", "-", raw),
        )
        .replace("×", "*")
        .replace("·", "*")
        .replace("÷", "/")
        .replace("**", "^")
    )
    source = re.sub(
        "[" + _SUPERSCRIPTS + "]+",
        lambda m: "^" + m[0].translate(str.maketrans(_SUPERSCRIPTS, "0123456789")),
        source,
    )
    source = re.sub(r"\^\{([0-9]+)\}", r"^\1", source)
    pos = 0
    out = []
    while pos < len(source):
        if source[pos].isspace():
            pos += 1
            continue
        m = _TOKEN.match(source, pos)
        if not m:
            raise ValueError("Use numbers, declared variables, parentheses, +, -, *, / and ^.")
        out.append(m[0])
        if len(out) > 100 or len(m[0]) > 18:
            raise ValueError(_TOO_LARGE)
        pos = m.end()
    return out


class _Parser:
    def __init__(self, raw, variables):
        self.variables = variables
        self.tokens = _tokens(raw)
        self.index = 0
        self.depth = 0

    def peek(self):
        return self.tokens[self.index] if self.index < len(self.tokens) else ""

    def take(self):
        value = self.peek()
        if not value:
            raise ValueError("Incomplete expression.")
        self.index += 1
        return value

    def value(self):
        poly = self.product()
        while self.peek() in ("+", "-"):
            sign = 1 if self.take() == "+" else -1
            poly = _add(poly, self.product(), sign)
        return poly

    def product(self):
        poly = self.power()
        while self.peek() in ("*", "/", "(") or self.peek() in self.variables:
            op = self.take() if self.peek() in ("*", "/") else "*"
            factor = self.power()
            if op == "/":
                if not factor or set(factor) != {""}:
                    raise ValueError("Only division by a nonzero constant is supported.")
                factor = {"": 1 / factor[""]}
            poly = _multiply(poly, factor)
        return poly

    def power(self):
        negative = False
        if self.peek() in ("+", "-"):
            negative = self.take() == "-"
        token = self.take()
        if token == "(":
            self.depth += 1
            if self.depth > 16:
                raise ValueError(_TOO_LARGE)
            poly = self.value()
            if self.take() != ")":
                raise ValueError("Unmatched parentheses.")
            self.depth -= 1
        elif token in self.variables:
            poly = {token: Fraction(1)}
        elif token[0] in "0123456789.":
            poly = {}
            _put(poly, "", Fraction(token))
        else:
            raise ValueError("Expected a number, declared variable or parenthesized expression.")
        if self.peek() == "^":
            self.take()
            exponent = self.take()
            if not exponent.isdigit() or int(exponent) > MAX_DEGREE:
                raise ValueError("Use integer powers from 0 to 8.")
            if not int(exponent) and not poly:
                raise ValueError("Zero to the zero power is undefined.")
            factor, poly = poly, ONE
            for _ in range(int(exponent)):
                poly = _multiply(poly, factor)
        return _add({}, poly, -1) if negative else poly

    def parse(self, equation):
        value = self.value()
        if equation:
            if self.take() != "=":
                raise ValueError("An equation needs exactly one equals sign.")
            value = _add(value, self.value(), -1)
        if self.peek():
            raise ValueError("Unexpected trailing symbols.")
        return value


# Dense coefficients in ascending degree for the univariate equation case.
# Positive normalization maintains signs in the Sturm sequence.
def _normalize(row):
    while row and not row[-1]:
        row.pop()
    if not row:
        return []
    scale = abs(row[-1])
    normalized = [v / scale for v in row]
    if any(max(x.numerator.bit_length(), x.denominator.bit_length()) > 4096 for x in normalized):
        raise ValueError(_TOO_LARGE)
    return normalized


def _divide(a, b):
    """Polynomial division. The second argument is nonzero."""
    residual = a.copy()
    quotient = [Fraction(0)] * max(0, len(a) - len(b) + 1)
    while len(residual) >= len(b):
        shift = len(residual) - len(b)
        quotient[shift] = q = residual[-1] / b[-1]
        for i, value in enumerate(b):
            residual[shift + i] -= q * value
        while residual and not residual[-1]:
            residual.pop()
    return _normalize(quotient), _normalize(residual)


def _gcd(a, b):
    while b:
        a, b = b, _divide(a, b)[1]
    return a


def _square_free(poly):
    if not poly:
        return []
    var = max(poly, key=len)[:1]
    row = _normalize([poly.get(var * i, Fraction(0)) for i in range(max(map(len, poly)) + 1)])
    derivative = [i * row[i] for i in range(1, len(row))]
    return _divide(row, _gcd(row, derivative))[0]


def _has_real_root(row):
    """Sturm sign changes at −∞ and +∞ for a square-free polynomial."""
    if len(row) == 1:
        return False
    if len(row) % 2 == 0:
        return True  # odd degree
    derivative = [i * row[i] for i in range(1, len(row))]
    signs = []
    while row:
        leading = 1 if row[-1] > 0 else -1
        signs.append((leading * (-1) ** (len(row) - 1), leading))
        if not derivative:
            break
        row, derivative = derivative, [-v for v in _divide(row, derivative)[1]]
    changes = [sum(a[i] != b[i] for a, b in pairwise(signs)) for i in (0, 1)]
    return changes[0] > changes[1]


def equivalent(config, key, answer):
    """Raise ValueError for unsupported inputs, including invalid keys."""
    variables = config.get("variables")
    mode = config.get("mode")
    if (
        mode not in ("expression", "equation")
        or not isinstance(variables, list)
        or not 1 <= len(variables) <= 4
        or not all(isinstance(v, str) and re.fullmatch(r"[a-z]", v) for v in variables)
        or len(set(variables)) != len(variables)
        or (mode == "equation" and len(variables) != 1)
    ):
        raise ValueError("Invalid algebra scoring configuration.")
    equation = mode == "equation"
    a, b = (_Parser(raw, variables).parse(equation) for raw in (key, answer))
    if not equation or not a or not b:
        # A zero polynomial on either side represents an identity in equation mode.
        return a == b
    p, q = _square_free(a), _square_free(b)
    both = _gcd(p, q)
    # Extra factors with no real zeros cannot affect the solution set.
    return not (_has_real_root(_divide(p, both)[0]) or _has_real_root(_divide(q, both)[0]))
