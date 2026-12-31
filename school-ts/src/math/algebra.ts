import { Rational as R, checkInput as valid, zero, one } from "./exact.ts";

// Each monomial is a sorted string, e.g. yxx and xxy share one coefficient.
// No eval, floating point, sampling, or external grading API.
type Polynomial = Map<string, R>;
function put(p: Polynomial, term: string, amount: R) {
  const next = (p.get(term) ?? zero).add(amount);
  if (!next.n) {
    p.delete(term);
    return;
  }
  valid(term.length <= 8 && next.fits(160) && (p.has(term) || p.size < 64));
  p.set(term, next);
}
function add(a: Polynomial, b: Polynomial, sign = 1) {
  const p = new Map(a);
  for (const [t, c] of b) put(p, t, sign === 1 ? c : c.neg());
  return p;
}
function multiply(a: Polynomial, b: Polynomial) {
  valid(a.size * b.size <= 1024);
  const p: Polynomial = new Map();
  for (const [x, c] of a)
    for (const [y, d] of b) put(p, [...(x + y)].sort().join(""), c.mul(d));
  return p;
}
const digits = "⁰¹²³⁴⁵⁶⁷⁸⁹";
function tokenize(raw: unknown): string[] {
  valid(typeof raw === "string" && raw.length > 0 && raw.length <= 180);
  const s = raw
    .replace(/[−–—]/g, "-")
    .replace(/[A-Z]/g, (c) =>
      raw.includes(c.toLowerCase()) ? c : c.toLowerCase(),
    )
    .replace(/[×·]/g, "*")
    .replaceAll("÷", "/")
    .replaceAll("**", "^")
    .replace(
      /[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g,
      (m) => "^" + [...m].map((c) => digits.indexOf(c)).join(""),
    )
    .replace(/\^\{(\d+)\}/g, "^$1");
  const tokens: string[] = [];
  const pattern = /\s+|\d+(?:\.\d+)?|\.\d+|[a-z()+*/^=-]/y;
  while (pattern.lastIndex < s.length) {
    const match = pattern.exec(s);
    valid(match);
    if (!match[0].trim()) continue;
    valid(match[0].length <= 18 && tokens.length < 100);
    tokens.push(match[0]);
  }
  return tokens;
}
function parse(raw: unknown, vars: string[], equation: boolean) {
  const tokens = tokenize(raw);
  let i = 0,
    depth = 0;
  function take() {
    valid(i < tokens.length);
    return tokens[i++];
  }
  function power(): Polynomial {
    const minus = (tokens[i] === "+" || tokens[i] === "-") && take() === "-";
    const t = take();
    let p: Polynomial = new Map();
    if (t === "(") {
      valid(++depth <= 16);
      p = sum();
      valid(take() === ")");
      depth--;
    } else if (vars.includes(t)) {
      put(p, t, one);
    } else {
      valid(/^[\d.]/.test(t));
      put(p, "", R.parse(t));
    }
    if (tokens[i] === "^") {
      take();
      const exponent = take();
      valid(
        /^\d+$/.test(exponent) &&
          Number(exponent) <= 8 &&
          (Number(exponent) > 0 || p.size > 0),
      );
      const b = p;
      p = new Map([["", one]]);
      for (let j = 0; j < Number(exponent); j++) p = multiply(p, b);
    }
    return minus ? add(new Map(), p, -1) : p;
  }
  function product() {
    let p = power();
    while (["*", "/", "("].includes(tokens[i]) || vars.includes(tokens[i])) {
      const div = (tokens[i] === "*" || tokens[i] === "/") && take() === "/";
      let b = power();
      if (div) {
        const c = b.get("");
        valid(c && b.size === 1);
        b = new Map([["", one.div(c)]]);
      }
      p = multiply(p, b);
    }
    return p;
  }
  function sum() {
    let p = product();
    while (tokens[i] === "+" || tokens[i] === "-") {
      const sign = take() === "+" ? 1 : -1;
      p = add(p, product(), sign);
    }
    return p;
  }
  let p = sum();
  if (equation) {
    valid(take() === "=");
    p = add(p, sum(), -1);
  }
  valid(i === tokens.length);
  return p;
}

// Equation polynomials are univariate. Dense rows are ordered by ascending
// degree. Divide by a positive number to preserve Sturm sequence signs.
type Row = R[];
function trim(row: Row) {
  while (row.length && !row.at(-1)!.n) row.pop();
}
function normalize(row: Row) {
  trim(row);
  if (!row.length) return [];
  const lead = row.at(-1)!,
    scale = lead.n < 0n ? lead.neg() : lead;
  return row.map((n) => {
    const v = n.div(scale);
    valid(v.fits(4096));
    return v;
  });
}
function divide(a: Row, b: Row): [Row, Row] {
  valid(b.length);
  const residual = a.slice(),
    quotient: Row = Array(Math.max(0, a.length - b.length + 1)).fill(zero);
  while (residual.length >= b.length) {
    const shift = residual.length - b.length;
    const q = residual.at(-1)!.div(b.at(-1)!);
    quotient[shift] = q;
    b.forEach((v, i) => {
      residual[shift + i] = residual[shift + i].sub(q.mul(v));
    });
    trim(residual);
  }
  return [normalize(quotient), normalize(residual)];
}
function common(a: Row, b: Row) {
  while (b.length) [a, b] = [b, divide(a, b)[1]];
  return a;
}
function derivative(p: Row) {
  return p.slice(1).map((n, i) => n.scale(i + 1));
}
function squareFree(poly: Polynomial, v: string) {
  const size = 1 + Math.max(...[...poly.keys()].map((k) => k.length));
  const row = normalize(
    Array.from({ length: size }, (_, i) => poly.get(v.repeat(i)) ?? zero),
  );
  return divide(row, common(row, derivative(row)))[0];
}
function hasRealRoot(row: Row) {
  if (row.length <= 1) return false;
  if (row.length % 2 === 0) return true;
  // Differences of sign-change counts at negative and positive infinity.
  let prevLeft = 0,
    prevRight = 0,
    count = 0,
    d = derivative(row);
  while (row.length) {
    const right = row.at(-1)!.n > 0n ? 1 : -1,
      left = row.length % 2 ? right : -right;
    if (prevLeft && left !== prevLeft) count++;
    if (prevRight && right !== prevRight) count--;
    prevLeft = left;
    prevRight = right;
    if (!d.length) break;
    [row, d] = [d, divide(row, d)[1].map((v) => v.neg())];
  }
  return count > 0;
}
export function equivalent(
  config: { variables: string[]; mode: string },
  key: unknown,
  answer: unknown,
) {
  const { variables, mode } = config;
  const equation = mode === "equation";
  valid(
    (equation || mode === "expression") &&
      Array.isArray(variables) &&
      variables.length >= 1 &&
      variables.length <= (equation ? 1 : 4) &&
      variables.every((v) => typeof v === "string" && /^[a-z]$/.test(v)) &&
      new Set(variables).size === variables.length,
  );
  const a = parse(key, variables, equation),
    b = parse(answer, variables, equation);
  if (!equation || !a.size || !b.size)
    return a.size === b.size && [...a].every(([k, v]) => v.eq(b.get(k)));
  const p = squareFree(a, variables[0]),
    q = squareFree(b, variables[0]),
    both = common(p, q);
  return !hasRealRoot(divide(p, both)[0]) && !hasRealRoot(divide(q, both)[0]);
}
