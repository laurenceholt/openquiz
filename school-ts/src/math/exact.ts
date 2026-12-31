/** Exact rationals shared by numeric grading, polynomial grading and scales. */
export function checkInput(
  condition: unknown,
  detail = "Use the supported math syntax and scoring limits.",
): asserts condition {
  if (!condition)
    throw Object.assign(new Error(detail), { status: 422, detail });
}
const abs = (n: bigint) => (n < 0n ? -n : n);
export class Rational {
  readonly n: bigint;
  readonly d: bigint;
  constructor(num: bigint | number, den: bigint | number = 1n) {
    let n = BigInt(num),
      d = BigInt(den);
    checkInput(d !== 0n);
    if (d < 0n) {
      n = -n;
      d = -d;
    }
    let a = abs(n),
      b = d;
    while (b !== 0n) [a, b] = [b, a % b];
    this.n = n / a;
    this.d = d / a;
  }
  static parse(s: string): Rational {
    if (s.includes("/")) {
      const [n, d] = s.split("/");
      return new Rational(BigInt(n), BigInt(d));
    }
    const at = s.indexOf(".");
    return new Rational(
      BigInt(s.replace(".", "")),
      at === -1 ? 1n : 10n ** BigInt(s.length - at - 1),
    );
  }
  add(b: Rational) {
    return new Rational(this.n * b.d + b.n * this.d, this.d * b.d);
  }
  neg() {
    return new Rational(-this.n, this.d);
  }
  sub(b: Rational) {
    return this.add(b.neg());
  }
  mul(b: Rational) {
    return new Rational(this.n * b.n, this.d * b.d);
  }
  scale(b: number) {
    return new Rational(this.n * BigInt(b), this.d);
  }
  div(b: Rational) {
    return new Rational(this.n * b.d, this.d * b.n);
  }
  eq(b: Rational | undefined) {
    return this.n === b?.n && this.d === b?.d;
  }
  fits(bits: number) {
    return (
      Math.max(abs(this.n).toString(2).length, this.d.toString(2).length) <=
      bits
    );
  }
  valueOf() {
    return Number(this.n) / Number(this.d);
  }
  toString() {
    return this.d === 1n ? String(this.n) : this.n + "/" + String(this.d);
  }
}
export const zero = new Rational(0),
  one = new Rational(1);
const fractions: Record<string, string> = {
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
};
export function numberAnswer(
  raw: unknown,
  forms: string[],
  unit = "",
): Rational {
  checkInput(
    typeof raw === "string" && raw.length <= 8192 && Array.isArray(forms),
  );
  let v = raw
    .trim()
    .replace(/[−–—]/g, "-")
    .replace(/^([+-])\s+/, "$1");
  const u = unit.trim();
  if (/^(\$|dollars?|usd)$/i.test(u) && /^\$/.test(v))
    v = v.slice(1).trimStart();
  else if (/^(%|percent)$/i.test(u) && v.endsWith("%"))
    v = v.slice(0, -1).trimEnd();
  else if (/^[a-zA-Z°]/.test(u) && v.endsWith(u))
    v = v.slice(0, -u.length).trimEnd();
  if (/^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(v)) v = v.replaceAll(",", "");
  const glyph = fractions[v.slice(-1)];
  if (glyph) v = v.slice(0, -1).trimEnd().replace(/(\d)$/, "$1 ") + glyph;
  if (forms.includes("integer") && /^[+-]?\d+\.0+$/.test(v))
    v = v.split(".")[0];
  checkInput(v.length <= 64);
  if (
    (forms.includes("integer") && /^[+-]?\d+$/.test(v)) ||
    (forms.includes("decimal") && /^[+-]?\d*\.\d+$/.test(v)) ||
    (forms.includes("fraction") && /^[+-]?\d+\/\d+$/.test(v))
  )
    return Rational.parse(v);
  const m = /^(-?)(\d+) (\d+)\/(\d+)$/.exec(v);
  checkInput(forms.includes("mixed") && m && BigInt(m[3]) < BigInt(m[4]));
  return new Rational(BigInt(m[2]))
    .add(new Rational(BigInt(m[3]), BigInt(m[4])))
    .scale(m[1] ? -1 : 1);
}
