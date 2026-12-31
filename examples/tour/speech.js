// Only the displayed prompt, alt text and choices are read. Never read an
// answer field, a key, hidden SVG content, or the surrounding account page.
const cardinal =
  "zero one two three four five six seven eight nine ten eleven twelve".split(
    " ",
  );
const ordinal =
  "whole first half third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth".split(
    " ",
  );
function fraction(top, bottom) {
  const n = Number(top),
    d = Number(bottom);
  if (/^\d+$/.test(top) && /^\d+$/.test(bottom) && d >= 2 && ordinal[d]) {
    const unit = n === 1 ? ordinal[d] : d === 2 ? "halves" : ordinal[d] + "s";
    return (cardinal[n] ?? top) + " " + unit;
  }
  return top + " over " + bottom;
}

// Adjacent MathML expressions are represented by a single object marker
// while inspecting the surrounding sentence. Never speak the marker.
// Prose is the default. Only mathematical subjects infer expressions from
// unmarked text. An explicit math layout has its own operator roles below.
const variable = /^(?:[a-zπθ]|[XYZ]|[a-z]{2})$/;
const heading =
  /\b(?:act|activity|answer|assignment|box|bus|case|chapter|chart|choice|class|day|diagram|example|exercise|fig\.?|figure|game|grade|graph|group|homework|investigation|item|lap|lesson|level|method|module|option|page|part|pattern|problem|question|quiz|room|round|row|rule|sample|section|set|shop|stage|station|step|strategy|table|task|team|test|topic|trial|unit|version|week|year)\s+(?:\d+[a-z]?|[([]\w+[)\]])$/i;
const segment =
  /(?:^|[=+−]|\b(?:[Ww]ork out|[Cc]alculate|[Ff]ind|[Ee]valuate|[Ss]implify))\s*[A-Z]{1,2}$/;
const functionWords = new Set(
  "am an as at be by do go he if in is it me my no of on or so to up us we".split(
    " ",
  ),
);
const unitPattern =
  /mm|cm|km|m|kg|mg|g|mL|L|mi|ft|in|yd|lbs?|oz|pt|sec|min|h|hr|miles?|inch(?:es)?|feet|hours?|minutes?|cups?|pints?|quarts?|gallons?|dozen|hundred|thousand|million|billion/;
const unit = new RegExp("^(?:" + unitPattern.source + ")$", "i");
function endsValue(text) {
  if (
    /(?:\d|\uFFFC|[°¢²³¹⁰⁴-⁹₀-₉%|_□]|\d['′!]|(?:^|\s)\?)$/u.test(text) ||
    unit.test(/[\d\uFFFC]\s*(\p{L}+)\.?$/u.exec(text)?.[1] || "") ||
    /\d\s*°[CF]$/.test(text) ||
    segment.test(text) ||
    /[([]\s*(?:\d+(?:\.\d+)?|[a-zπθ])\s*[)\]]$/u.test(text)
  )
    return true;
  // A short label following a number (such as 7 pm) is not an
  // algebra term unless it forms a recognized quantity above.
  if (/\d\s+\p{L}{1,2}$/u.test(text)) return false;
  const word = /\p{L}+$/u.exec(text)?.[0];
  return variable.test(word || "") && !functionWords.has(word);
}
function startsValue(text, allowSegment = false) {
  if (/^[([]\s*\p{L}{3,}/u.test(text)) return false;
  if (/^(?:[$£€]?\s*(?:\d|\.\d)|[([√?□_|\uFFFC])/u.test(text)) return true;
  const word = /^\p{L}+/u.exec(text)?.[0];
  return (
    (variable.test(word || "") ||
      (allowSegment && /^[A-Z]{1,2}$/.test(word || ""))) &&
    !functionWords.has(word) &&
    !/^[aAI]\s+\p{L}{2}/u.test(text)
  );
}
function money(left, right) {
  return (
    /(?:[$£€]\d[\d,.]*|\d¢)$/.test(left) &&
    /^(?:[$£€]\d|\d+(?:\.\d+)?¢)/.test(right)
  );
}
// Test the role of a dash before considering either neighbour as an
// operand. A label or a list can look like algebra one letter at a time.
function proseDash(before, after, spaced, tight) {
  if (
    /\bx$/i.test(before) &&
    /^y\s+(?:plane|grid|graph|ax[ie]s|table|chart|coordinates?|pairs?|plot|diagram)\b/i.test(
      after,
    )
  )
    return true;
  if (tight && /\ba$/i.test(before) && /^z\b/i.test(after)) return true;
  // A heading may introduce an equation. Its punctuation is outside it.
  if (spaced && heading.test(before))
    return !(/\bround \d+$/i.test(before) && /\bto\b/i.test(after));
  const list =
    /\b(parts?|questions?|problems?|exercises?|letters?|items?|points?|lines?|rows?|choices?|from|match|complete|do|answer|use)\s+(?:\d*[a-z]|\([a-z]\))$/i.exec(
      before,
    );
  if (
    list &&
    (tight || !/^(?:from|match|complete|do|answer|use)$/i.test(list[1])) &&
    /^(?:\d*[a-z]\b|\([a-z]\))(?!\s*[=+×÷<>≤≥])/i.test(after)
  )
    return true;
  if (!spaced || /[=+×÷<>≤≥]/.test(after.split(/[.!?]/)[0])) return false;
  if (!/^(?:[A-Z]{1,2}|[([](?:[a-zA-Z]|\d+)[)\]])$/.test(before)) return false;
  if (/^(?:[A-Z]{1,2}|[([][^)\]]+[)\]])[.?!]?$/.test(after)) return false;
  return !(/^[A-Z]{2}$/.test(before) && /^\d+(?:\.\d+)?[.?!]?$/.test(after));
}

function signWord(sign, left, right, opening, closing) {
  const before = left.trimEnd(),
    after = right.trimStart();
  const attached = right === after;
  const operand = after.replace(/^[-−]\s*/, "");
  const negative = sign === "-" || sign === "−";
  // A tight en dash joins endpoints of a range unless part of an equation.
  if (
    sign === "–" &&
    left === before &&
    attached &&
    !/[=+×÷<>≤≥]/.test(before.split(/[.!?]/).at(-1) + after.split(/[.!?]/)[0])
  )
    return sign;
  if (
    (sign === "-" || sign === "–") &&
    proseDash(
      before,
      after,
      !attached && before !== left,
      attached && before === left,
    )
  )
    return sign;
  if (
    sign === "*" &&
    ((/(?:^|\s)$/.test(left) && /^\w+\*(?!\w)/.test(right)) ||
      (/(?:^|\s)\*\w+$/.test(left) && /^(?:$|\s|[.!?])/.test(right)) ||
      (/[A-Z]$/.test(left) &&
        /^[A-Z]/.test(right) &&
        (/[A-Z]\*[A-Z]$/.test(left) || /^[A-Z]\*[A-Z]/.test(right))))
  )
    return sign;
  if (sign === "-" && attached && before === left) {
    const word = /^\p{L}+/u.exec(right)?.[0];
    if (/\d$/.test(left) && (unit.test(word || "") || functionWords.has(word)))
      return sign;
    if (/[-−]$/.test(left) && startsValue(after)) return " negative ";
    if (/^(?:[A-W]|[A-Z]{2})$/.test(left) && /^\d/.test(right)) return sign;
    if (
      (/\p{L}{2}$|\p{L}\.$/u.test(left) && !segment.test(left)) ||
      (/\d$/.test(left) && /^[A-ZmLg](?!\p{L})/u.test(right)) ||
      (/\d$/.test(left) && /^\p{L}-(?=[\p{L}\d])/u.test(right)) ||
      (/\d-[xX]$/.test(left) && /^\d/.test(right)) ||
      (/\b[a-z]$/.test(left) && /^th\b/.test(right)) ||
      (/[A-Z]$/.test(left) && /^[A-Z]-[A-Z]/.test(right))
    )
      return sign;
  }
  if (!after) return sign;
  const quantityName = /(?:\d|\uFFFC)\s+(?:\p{L}+\s+)?(\p{L}{3,})$/u.exec(
    before,
  );
  // Compare the immediate unit as well. In "18 grams first", the
  // adverb is not part of the measure.
  const measure = /(?:\d|\uFFFC)\s*(\p{L}+)$/u.exec(before)?.[1];
  const sameUnit =
    (measure &&
      (measure.length >= 3 || /^[JNWVs]$/.test(measure)) &&
      amount.test(measure) &&
      /^(?:\d+(?:\.\d+)?|\uFFFC)\s*(\p{L}+)/u.exec(operand)?.[1] === measure) ||
    (quantityName &&
      /^\d+\s+(?:\p{L}+\s+)?(\p{L}{3,})/u.exec(operand)?.[1] ===
        quantityName[1]);
  const binary = !opening && (closing || endsValue(before) || sameUnit);
  if (sign === "−") {
    // The true minus glyph also subtracts named quantities and expressions.
    if (
      binary ||
      (/\p{L}$/u.test(before) && (!attached || /[=+×÷]/.test(before)))
    )
      return " minus ";
    return " negative ";
  }
  if (!startsValue(operand, segment.test(before)) && !sameUnit) return sign;
  if (binary) return negative || sign === "–" ? " minus " : " times ";
  if (!negative || !attached) return sign;
  // In a sentence a hyphenated suffix is text. Unary variables are
  // meaningful at the start of an expression or following a math cue.
  if (
    /^\p{L}/u.test(after) &&
    before &&
    !/(?:[=(\[+×÷^|]|(?:solve|simplify|evaluate|find|plot|calculate))$/i.test(
      before,
    )
  )
    return sign;
  return " negative ";
}

// Outside math a hyphen normally belongs to the text. Only infer a sum
// in an equation or immediately after an arithmetic instruction. Separate
// sentences first so a nearby equation doesn't change a date or score.
const numberStart = /^[$£€]?(?:\d|\.\d)/;
// A direct request to calculate can be followed by more instructions.
// Verbs such as "add" can also introduce amounts in a lab procedure.
const calculationCue =
  /(?:\b(?:what is|what['’]s|how much is|work out|calculate|compute|subtract|simplify)(?:\s+the (?:sum|difference))?|\b(?:answer to|value of|result of|opposite of|half of|equal to|expression|dividing|multiplying|doubling))\s*:?\s*["“'‘]?/i;
const calculation = new RegExp(calculationCue.source + "$", "i");
const numberWord =
  /zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|twice|double|triple|half/;
const operandStart = new RegExp(
  "^(?:[\\d.([{$£€√|−-]|(?:" + numberWord.source + ")\\b)",
  "i",
);
const instruction =
  /(?:\b(?:find|evaluate|solve|estimate|add|multiply|divide|double|rewrite|explain|show|check|does|compare)|^\s*(?:is|can|write|draw|model|round|use|if|which is))(?:\s+the (?:sum|difference))?\s*:?$/i;
const wordOperator = /^(?:plus|minus|times|divided by|multiplied by)\s+\d/i;
// A trailing s alone doesn't make a counted noun ("45-18 was 27").
const notCounted = new Set(
  (
    "plus minus times is as this less across unless perhaps always " +
    "was has does goes gives makes means shows takes helps needs requires involves uses " +
    "leaves comes becomes belongs appears stays seems looks works tells represents describes " +
    "completes balances matches fits lies stands says reads starts ends adds " +
    "its his yours ours theirs yes thus afterwards yourselves ourselves themselves " +
    "regardless besides sometimes nevertheless nonetheless towards backwards forwards upwards downwards"
  ).split(" "),
);
const continuation =
  /^(?:$|[,;:(]|(?:and|in|as|by|with|using|to|on|when|if|then|is|be|equals?|greater|less|more|the same|you|we)\b)/i;
const scienceUnitPattern =
  /°[CF]|[JNWVAKs]|Pa|Hz|(?:milli|centi|kilo)?(?:grams?|met(?:er|re)s?|lit(?:er|re)s?)|seconds?|degrees?(?: (?:celsius|fahrenheit))?|dollars?|cents?|pounds?|ounces?|joules?|watts?|newtons?|volts?|amperes?|kelvins?|pascals?|hertz/;
const scienceUnit = new RegExp("^(?:" + scienceUnitPattern.source + ")$", "i");

// Include a unit within an expression only if a dash follows it. The
// unit after the last value is part of the following context instead.
const extraUnits =
  /yards?|days?|weeks?|months?|years?|tons?|tonnes?|calories|kilojoules?|kilocalories|amps?|ohms?|moles?|milliseconds?|points?|percent/;
const standardUnits = unitPattern.source + "|" + scienceUnitPattern.source;
const allUnits = standardUnits + "|" + extraUnits.source;
const compactUnit = new RegExp("^(?:" + standardUnits + ")(?![a-z])", "i");
const amount = new RegExp("^(?:" + allUnits + ")(?![a-z])", "i");
const countable =
  /\b(?:calculate|compute|simplify|(?:is|are|was|were|be) equal to)\s*:?\s*$/i;
// "The value of" names one result. "A dose is equal to" can name a range.
const singleResult =
  /\b(?:answer to|value of|result of|opposite of|expression|(?:that|which) is equal to|(?<!\b(?:is|are|was|were|be) )equal to)\s*:?\s*["“'‘]?$/i;
// Allow a unit or noun at the end of a sum, then a list separator.
// A new instruction ("then read pages") breaks the link to this sum.
const listGap =
  /^(?:(?:plus|minus|times|divided by|multiplied by)\s+[\d.,]*\d|(°?[a-z]+)(?:\/[a-z]+)?[²³]?(?: (?:celsius|fahrenheit))?)?\s*(?:[,;]|[,;]?\s*\b(?:and|or|than|to|(?:and\s+)?(?:then|also)))$/i;
// A calculation can contain whole operands between sums. Check each
// intervening word, so "6 and" continues it but "read pages 6 and" does not.
const calculationWord = new RegExp(
  "^(?:" +
    numberWord.source +
    "|" +
    allUnits +
    "|and|or|nor|than|to|from|by|with|as|plus|minus|times|over|not|but|then|also|finally|well|equals?|is|are|it|does|the|same|value|answer|result|of|a|fraction|percentage" +
    "|greater|less|more|fewer|bigger|smaller|larger|higher|lower|compared|together|instead|rather|divided|multiplied|added|subtracted|celsius|fahrenheit)$",
  "i",
);
const calculationLink =
  /(?:[,;:]|\b(?:and|or|nor|than|to|from|by|plus|minus|times|over|not|then|also|finally|equals|(?:instead|fraction|percentage) of|(?:compared|together) with|same (?:value )?as|as well as|twice|double|triple|half)|[\d%]\s*of|\bhalf of)$/i;
function continuesCalculation(gap, spaced) {
  if (!calculationLink.test(gap) && !(spaced && /\b(?:as|with)$/i.test(gap)))
    return false;
  // A separate range in the gap breaks the chain. Tokenize once, without
  // trying alternate decompositions of a long stretch of prose.
  for (const [word] of gap.matchAll(
    /°?[a-z]+|[^\d\s.,;:()[\]{}%$£€√^²³¹⁰⁴-⁹+×÷=/*·•|]/gi,
  ))
    if (!calculationWord.test(word)) return false;
  return true;
}
const numericRun = new RegExp(
  String.raw`(?:[\d\s.%()[\]{}$£€√^²³¹⁰⁴-⁹/*·•−–-]|,(?=\d)|(?<=\d\s?)x(?=\s?\d)|(?<=\d):(?=\d)|\|(?=\d)|(?<=\d)\||` +
    String.raw`(?<=[\d²³]\s?)(?:` +
    allUnits +
    ")(?:/(?:" +
    standardUnits +
    String.raw`))?(?=(?:[²³]|\^\d)?\s+[-–−]\s))+`,
  "gi",
);

function followsCalculation(text) {
  if (continuation.test(text)) return true;
  const name = /^(?:degrees? (?:celsius|fahrenheit)|°?[a-z]+)\b/i.exec(
    text,
  )?.[0];
  if (!name || !(unit.test(name) || scienceUnit.test(name))) return false;
  const tail = text.slice(name.length).trimStart();
  return continuation.test(tail) || /^of\b/i.test(tail);
}

// Inspect each numeric run separately. A cue can refer to a whole chain
// ("Work out 10-3-2 and explain") without turning ranges elsewhere in
// the same sentence into subtraction. Leave "Find 3 - 5 examples" literal.
function arithmeticHyphens(sentence, previous) {
  const signs = new Set();
  let lastSum = -1;
  // Advance through the cues once, retaining the most recent one that
  // introduces a number. A line break can separate a cue from its operands.
  let start =
    calculation.test(previous.text) && operandStart.test(sentence.trimStart())
      ? 0
      : -1;
  const cues = sentence.matchAll(new RegExp(calculationCue.source, "gi"));
  let cue = cues.next().value;
  for (const { 0: run, index } of sentence.matchAll(numericRun)) {
    if (!/[-–]/.test(run)) continue;
    while (cue && cue.index < index) {
      const next = cue.index + cue[0].length;
      if (operandStart.test(sentence.slice(next))) start = next;
      cue = cues.next().value;
    }
    const after = sentence.slice(index + run.length);
    const prefix = sentence.slice(0, index);
    const first = !prefix.trim();
    const before = first ? previous.text : prefix;
    const gap = lastSum < 0 ? "" : prefix.slice(lastSum).trim();
    const link = listGap.exec(gap);
    const spaced = /\s[-–]\s/.test(run);
    const plain = !/[a-wyz°/–]/i.test(run);
    const continues = followsCalculation(after);
    const noun = /^[a-z]{2,}s\b/i.exec(after)?.[0].toLowerCase();
    const counted =
      noun &&
      !notCounted.has(noun) &&
      !continues &&
      !(spaced ? amount : compactUnit).test(after);
    const range =
      counted &&
      !singleResult.test(before) &&
      (!spaced || countable.test(before));
    const anchor = Math.max(lastSum, start);
    const joined =
      link ||
      (first && previous.sum) ||
      (anchor >= 0 &&
        continuesCalculation(prefix.slice(anchor).trim(), spaced));
    // "45 - 18 apples and 9 - 4 apples" repeats the same quantity.
    const sameNoun = spaced && link?.[1]?.toLowerCase() === noun;
    if (
      (calculation.test(before) && !range) ||
      (joined && (!counted || sameNoun)) ||
      (spaced &&
        (wordOperator.test(after) ||
          (plain && /^(?:equals?|is)\s+[-−]?\d/i.test(after)))) ||
      (plain &&
        instruction.test(before) &&
        continues &&
        !/^°?[a-z]+\s+of\b/i.test(after))
    ) {
      // A leading sign starts a negative value. Only a sign between
      // operands is binary, as in "5 - -3".
      for (const sign of run.matchAll(/[-–]/g)) {
        const left = run
          .slice(0, sign.index)
          .replace(/\|\s+$/, "")
          .trimEnd();
        const right = run.slice(sign.index + 1);
        if (sign[0] === "–" && !(left.length < sign.index && /^\s/.test(right)))
          continue;
        if (
          /[^\s(\[{$£€√^/*·•|−–-]$/.test(left) &&
          /^\s*[-−]?[\d.([{$£€√|]/.test(right)
        ) {
          signs.add(index + sign.index);
          lastSum = index + run.length;
        }
      }
    }
  }
  // A line of sums can continue on the next line, as can its instruction.
  previous.sum =
    lastSum >= 0 &&
    /^(?:°?[a-z]+(?: [a-z]+)?)?[,;]?$/i.test(sentence.slice(lastSum).trim());
  previous.text = sentence.trim();
  return signs;
}
function proseSigns(text) {
  let previous = { text: "", sum: false };
  let end = 0;
  return text.replace(/(?:[^.?!\n]|\.(?!\s|$))+/g, (sentence, offset) => {
    if (!sentence.trim()) return sentence;
    // Sentence punctuation always ends a list, even across a line break.
    if (/\S/.test(text.slice(end, offset))) previous = { text: "", sum: false };
    end = offset + sentence.length;
    const equation = /[=+×÷]/.test(sentence);
    const hyphens = arithmeticHyphens(sentence, previous);
    return sentence.replace(/[-−–]/g, (sign, i) => {
      if (hyphens.has(i)) return " minus ";
      if (sign === "–") return sign;
      const left = sentence.slice(0, i),
        right = sentence.slice(i + 1);
      const before = left.trimEnd(),
        after = right.trimStart();
      const unary = /[([{|"'“‘]$/.test(left) ? "negative " : " negative ";
      if (money(before, after)) return " minus ";
      if (sign === "−") {
        if (!after) return sign; // A trailing charge, e.g. 2−
        if (
          !before.endsWith("|") &&
          (endsValue(before) ||
            /°[CF]$/.test(before) ||
            /[)\]]$/.test(before) ||
            (before !== left && after !== right && /\p{L}$/u.test(before)))
        )
          return " minus ";
        if (numberStart.test(after)) return unary;
      } else if (/\d%?$/.test(before) && numberStart.test(after) && equation) {
        return " minus ";
      }
      if (
        /(?:^|[\s([{=,^|+−×÷*/<>≤≥:~±"'“‘-])$/.test(left) &&
        numberStart.test(right)
      )
        return unary;
      return sign;
    });
  });
}

// Only matched bars around an operand denote absolute value. A bar between
// two values can instead be a separator, a condition or a divisibility sign.
function spokenSigns(text) {
  const stack = [],
    marks = new Set(),
    bars = [],
    pairs = new Map();
  for (const { 0: char, index: i } of text.matchAll(/[()[\]|]/g)) {
    if (char === "|") {
      const left = text.slice(0, i).trimEnd();
      if (
        bars.at(-1) === left.length - 1 ||
        !endsValue(left) ||
        (!bars.length && /[\d|]$/.test(text.slice(0, i)))
      ) {
        if (
          startsValue(
            text
              .slice(i + 1)
              .trimStart()
              .replace(/^[-−]/, ""),
          )
        )
          bars.push(i);
      } else if (bars.length) {
        pairs.set(bars.pop(), "open");
        pairs.set(i, "close");
      }
    } else if (char === "(" || char === "[") stack.push(i);
    else if (stack.length) {
      const start = stack.pop(),
        group = text.slice(start + 1, i);
      if (/[a-z]{2,}|[a-z]\./i.test(group)) continue;
      if (
        !/[\d\p{L})\]\uFFFC]/u.test(text[start - 1] || "") &&
        !/[+\-−=×*÷/√\uFFFC]|[\d\p{L}]\s*,\s*[\d\p{L}]/u.test(group)
      )
        continue;
      marks.add(start);
      marks.add(i);
    }
  }
  return text.replace(/[-−–*⋅()[\]|]/g, (ch, i) => {
    if (ch === "|")
      return !pairs.has(i)
        ? ch
        : pairs.get(i) === "open"
          ? " absolute value of "
          : " ";
    if (marks.has(i)) return " " + operators.get(ch) + " ";
    if (/[()[\]]/.test(ch)) return ch;
    const left = text.slice(0, i);
    return signWord(
      ch,
      left,
      text.slice(i + 1),
      pairs.get(left.trimEnd().length - 1) === "open",
      (/[)\]]$/.test(left.trimEnd()) && marks.has(left.trimEnd().length - 1)) ||
        pairs.get(left.trimEnd().length - 1) === "close",
    );
  });
}

function plain(text, previous, next, math = true) {
  const body =
    (previous?.matches?.("math,.equationScroll") ? "\uFFFC" : "") +
    text +
    (next?.matches?.("math,.equationScroll") ? "\uFFFC" : "");
  let reading = math ? spokenSigns(body) : proseSigns(body);
  if (math)
    reading = reading
      .replace(/(?<![\p{L}\d])(\d+(?:\.\d+)?)([a-rt-zπθ])\b/gu, "$1 $2")
      .replace(
        /⁻([⁰¹²³⁴⁵⁶⁷⁸⁹]+)/gu,
        (_, digits) =>
          " to the power of negative " +
          [...digits].map((d) => "⁰¹²³⁴⁵⁶⁷⁸⁹".indexOf(d)).join(""),
      );
  return reading
    .replace(/\uFFFC/g, "")
    .replace(/²/g, " squared ")
    .replace(/³/g, " cubed ")
    .replace(
      /\^\s*(negative\s+)?(\d+|[A-Za-zπθ]\b)/g,
      (_, negative, exponent) => power((negative || "") + exponent) + " ",
    )
    .replace(/\$(?=\d)/g, "$ ")
    .replace(/[+×÷=≤≥≠<>°√]/g, (sign) => " " + operators.get(sign) + " ")
    .replace(/\s+/g, " ")
    .trim();
}

// In prose the whole number precedes a math element. In MathML it may
// precede the fraction directly, sometimes with a spacing node between.
function mixedNumber(frac) {
  let current = frac;
  while (
    current.parentElement?.matches("math,mrow") &&
    !current.previousSibling
  )
    current = current.parentElement;
  let prev = current.previousSibling;
  while (prev && (prev.localName === "mspace" || !prev.textContent.trim()))
    prev = prev.previousSibling;
  return (
    (prev?.localName === "mn" && current.parentElement.matches("math,mrow")) ||
    (prev?.nodeType === Node.TEXT_NODE && /\b\d+\s+$/.test(prev.nodeValue))
  );
}
const power = (exponent) =>
  exponent === "2"
    ? " squared"
    : exponent === "3"
      ? " cubed"
      : " to the power of " + exponent;
const operators = new Map(
  Object.entries({
    "+": "plus",
    "−": "minus",
    "-": "minus",
    "×": "times",
    "*": "times",
    "°": "degrees",
    "·": "times",
    "÷": "divided by",
    "=": "equals",
    ">": "greater than",
    "<": "less than",
    "≤": "less than or equal to",
    "≥": "greater than or equal to",
    "(": "open parenthesis",
    ")": "close parenthesis",
    "[": "open bracket",
    "]": "close bracket",
    "≠": "does not equal",
    "√": "square root of",
    π: "pi",
    "%": "percent",
  }),
);
function tableSpeech(table, spoken) {
  const rows = Array.from(table.rows);
  const heads =
    rows[0]?.querySelector("th[scope=col]") || table.tHead
      ? Array.from(rows.shift().cells, spoken)
      : [];
  const body = rows.map(
    (row, i) =>
      "Row " +
      (i + 1) +
      ". " +
      Array.from(row.cells, (cell, j) =>
        [heads[j], spoken(cell)].filter(Boolean).join(" "),
      ).join(", "),
  );
  return ["Table", table.caption && spoken(table.caption), ...body]
    .filter(Boolean)
    .join(". ");
}
function readNode(el, math) {
  const spoken = (node) => readNode(node, math);
  if (el.nodeType === Node.TEXT_NODE) {
    // The authoring renderer can split prices into adjacent text nodes.
    // Read the complete run so both sides of an operator are available.
    if (el.previousSibling?.nodeType === Node.TEXT_NODE) return "";
    let value = el.nodeValue,
      next = el.nextSibling;
    while (next?.nodeType === Node.TEXT_NODE) {
      value += next.nodeValue;
      next = next.nextSibling;
    }
    return plain(value, el.previousSibling, next, math);
  }
  if (
    el.nodeType !== Node.ELEMENT_NODE ||
    el.matches(
      "button, input, textarea, select, .diagramScale, [aria-hidden=true]",
    )
  )
    return "";
  const child = (i) => spoken(el.children[i]);
  switch (el.localName) {
    case "img":
      return plain(el.alt, null, null, math);
    case "table":
      return tableSpeech(el, spoken);
    case "mfrac":
      return (mixedNumber(el) ? "and " : "") + fraction(child(0), child(1));
    case "msup":
      return (child(0) + power(child(1))).trim();
    case "msub":
      return child(0) + " subscript " + child(1);
    case "msubsup":
      return child(0) + " subscript " + child(1) + power(child(2));
    case "mroot":
      return child(1) + " root of " + child(0);
    case "msqrt":
      return "square root of " + Array.from(el.childNodes, spoken).join(" ");
    case "mo":
      if (el.textContent === "|") {
        if (el.getAttribute("form") === "prefix") return "absolute value of";
        if (el.getAttribute("form") === "postfix") return "";
        return "|";
      }
      if (
        el.getAttribute("form") === "prefix" &&
        /^(?:−|-)$/.test(el.textContent)
      )
        return "negative";
      return operators.get(el.textContent) ?? plain(el.textContent);
    case "mi":
      return operators.get(el.textContent) ?? plain(el.textContent);
    case "br":
      return ".";
  }
  return Array.from(el.childNodes, spoken)
    .filter(Boolean)
    .join(el.localName === "div" ? ". " : " ")
    .replace(/\s+([,?!]|\.(?!\d))/g, "$1")
    .trim();
}

const speaker =
  '<svg width="20" height="20" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9h4l5-4v14l-5-4H3zM16 8a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14"/></svg>';

export function reader(signal) {
  let active;
  function stop() {
    if (!active) return;
    const prior = active;
    active = null;
    prior.reset();
    window.speechSynthesis?.cancel();
  }
  signal?.addEventListener("abort", stop, { once: true });
  window.speechSynthesis?.getVoices(); // Prime the device's asynchronous voice list.
  function attach(form, math) {
    const spoken = (el) => readNode(el, math);
    const group = form.querySelector("fieldset");
    const message = document.createElement("p");
    message.className = "listenStatus small";
    message.setAttribute("role", "status");
    const unavailable = () => {
      message.textContent =
        "No local English voice is available on this device. Check the speech settings and try again.";
    };
    function control(label, text, compact = true) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "listen";
      function render(playing) {
        button.innerHTML = playing
          ? '<span aria-hidden="true">■</span>'
          : speaker;
        if (!compact)
          button.append(
            playing
              ? "Stop"
              : label === "question"
                ? "Listen"
                : "Listen to " + label,
          );
        const name = (playing ? "Stop reading " : "Listen to ") + label;
        button.setAttribute("aria-label", name);
        button.title = name;
      }
      render(false);
      button.onclick = () => {
        const toggle = active?.button === button;
        stop();
        if (toggle) return;
        message.textContent = "";
        const synth = window.speechSynthesis;
        const voice = synth
          ?.getVoices()
          .find(
            (v) => v.localService === true && /^en(?:[-_]|$)/i.test(v.lang),
          );
        if (!voice || !window.SpeechSynthesisUtterance) return unavailable();
        const session = { button, reset: () => render(false) };
        active = session;
        render(true);
        // Avoid long utterances that some device voices cut off.
        const parts = text.match(/.{1,180}(?:\s+|$)|.{1,180}/gu) || [];
        function next() {
          if (active !== session) return;
          if (!parts.length || !button.isConnected) {
            active = null;
            render(false);
            return;
          }
          const u = new SpeechSynthesisUtterance(parts.shift());
          u.voice = voice;
          u.lang = voice.lang;
          u.onend = next;
          u.onerror = () => {
            if (active === session) {
              active = null;
              render(false);
              unavailable();
            }
          };
          try {
            synth.speak(u);
          } catch {
            u.onerror();
          }
        }
        next();
      };
      return button;
    }
    const prompt =
      group.querySelector(".richQuestion") || group.querySelector("legend");
    const question = [
      spoken(prompt),
      group.querySelector(".helptext")?.textContent,
    ]
      .filter(Boolean)
      .join(". ")
      .replace(/([.?!])\. /g, "$1 ");
    const listen = control("question", question, false);
    if (prompt.localName === "legend") prompt.after(listen, message);
    else prompt.before(listen, message);
    group.querySelectorAll(".oq-answer").forEach((label) => {
      const letter = label.querySelector(".oq-letter").textContent;
      const row = document.createElement("div");
      row.className = "spokenChoice";
      label.before(row);
      row.append(
        label,
        control("choice " + letter, spoken(label.lastElementChild)),
      );
    });
    for (const [i, th] of group
      .querySelectorAll(".matchGrid th[scope]")
      .entries()) {
      th.append(
        control(
          "matching " + (th.scope === "row" ? "row " : "choice ") + (i + 1),
          spoken(th),
        ),
      );
    }
    const select = group.querySelector("select");
    if (select) {
      const list = document.createElement("div");
      list.className = "listenGroup";
      for (const [i, option] of Array.from(select.options).slice(1).entries())
        list.append(
          control(
            "choice " + (i + 1),
            plain(option.text, null, null, math),
            false,
          ),
        );
      for (const [i, target] of group
        .querySelectorAll("label.matching")
        .entries())
        target.after(control("matching row " + (i + 1), spoken(target), false));
      message.after(list);
    }
  }
  return { attach, stop };
}
