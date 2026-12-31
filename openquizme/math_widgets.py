"""Open Quiz diagrams. Geometry is generated locally from bounded data, never code."""

import math
import re
from fractions import Fraction
from html import escape
from itertools import pairwise

from .math_render import (
    AreaModel,
    BarChart,
    BoxPlot,
    CoordinatePlane,
    DotPlot,
    FractionModel,
    Histogram,
    NumberLine,
    Table,
    VerticalLine,
    render_text,
)

INK = "#202832"
GRID = "#bdc5cb"
SHADE = "#b1c4d1"


def _n(raw):
    try:
        n = Fraction(str(raw))
    except (ZeroDivisionError, ValueError) as e:
        raise ValueError("Use a valid number or fraction.") from e
    if abs(n) > 100000 or (n and abs(n) < Fraction(1, 100000)):
        raise ValueError("Number outside the diagram range.")
    return n


def _ticks(minimum, maximum, step, limit):
    lo, hi, inc = map(_n, (minimum, maximum, step))
    if inc <= 0 or hi <= lo:
        raise ValueError("Use an increasing axis and positive step.")
    count = (hi - lo) / inc
    if count.denominator != 1 or count > limit:
        raise ValueError(f"Use at most {limit} equal steps ending exactly at the maximum.")
    return [lo + inc * i for i in range(int(count) + 1)]


def _name(n, fractions=False):
    if n.denominator == 1 or fractions:
        label = str(n)
    else:
        s = f"{float(n):.6f}".rstrip("0").rstrip(".")
        label = s if Fraction(s) == n else str(n)
    if len(label) > 8:
        raise ValueError("Use shorter scale labels.")
    return label.replace("-", "−")


def _safe(label):
    if re.search(r"[\x00-\x1f]", label):
        raise ValueError("Control characters cannot appear in diagram labels.")
    return escape(label)


class SVG:
    def __init__(self, width, height):
        self.width = width
        self.height = height
        self.elements = []

    def line(self, x1, y1, x2, y2, weight=1.5, color=INK, dashed=False):
        dash = ' stroke-dasharray="6 4"' if dashed else ""
        self.elements.append(
            f'<line x1="{float(x1):.2f}" y1="{float(y1):.2f}" x2="{float(x2):.2f}" '
            f'y2="{float(y2):.2f}" stroke="{color}" stroke-width="{weight}"{dash}/>'
        )

    def text(self, x, y, label, size=15, anchor="middle", italic=False):
        style = ' font-family="Georgia, serif" font-style="italic"' if italic else ""
        self.elements.append(
            f'<text x="{float(x):.2f}" y="{float(y):.2f}" text-anchor="{anchor}" '
            f'font-size="{size}" fill="{INK}"{style}>{_safe(str(label))}</text>'
        )

    def mark(self, x, y, open_dot=False, radius=4):
        self.elements.append(
            f'<circle cx="{float(x):.2f}" cy="{float(y):.2f}" r="{radius}" '
            f'stroke="{INK}" stroke-width="1.6" fill="{"white" if open_dot else INK}"/>'
        )

    def arrow(self, x, y, dx, dy):
        angle = math.atan2(dy, dx)
        for offset in (-0.45, 0.45):
            self.line(x, y, x - 8 * math.cos(angle + offset), y - 8 * math.sin(angle + offset), 1.9)

    def rect(self, x, y, w, h, filled=False):
        self.elements.append(
            f'<rect x="{float(x):.2f}" y="{float(y):.2f}" width="{float(w):.2f}" height="{float(h):.2f}" '
            f'fill="{SHADE if filled else "white"}" stroke="{INK}" stroke-width="1.4"/>'
        )

    def tick_label(self, x, y, label):
        if "/" not in label:
            self.text(x, y + 5, label)
            return
        numerator, denominator = label.split("/")
        if numerator.startswith("−"):
            numerator = numerator[1:]
            self.text(x - 4 * max(len(numerator), len(denominator)) - 4, y + 5, "−")
            x += 6
        half = 4 * max(len(numerator), len(denominator)) + 1
        self.text(x, y - 4, numerator, 13)
        self.line(x - half, y, x + half, y, 1.25)
        self.text(x, y + 14, denominator, 13)

    def node(self, alt):
        source = (
            f'<svg xmlns="http://www.w3.org/2000/svg" width="{self.width}" height="{self.height}" '
            f'viewBox="0 0 {self.width} {self.height}" font-family="Arial, sans-serif">'
            + "".join(self.elements)
            + "</svg>"
        )
        return ["img", {"alt": alt, "width": self.width}, source]


def _table(w, stack_fractions):
    if any(len(row) != len(w.headers) for row in w.rows):
        raise ValueError("Each row must match the table header count.")

    def cell(value, scope=None):
        text = (
            str(value)
            if isinstance(value, str)
            else str(int(value) if value.is_integer() else value)
        )
        return [
            "th" if scope else "td",
            {"scope": scope} if scope else {},
            *render_text(text, stack_fractions),
        ]

    table = ["table", {}]
    if w.caption:
        table.append(["caption", {}, *render_text(w.caption, stack_fractions)])
    table.append(["thead", {}, ["tr", {}, *(cell(t, "col") for t in w.headers)]])
    rows = [
        [
            "tr",
            {},
            *(cell(t, "row" if w.rowHeaders and i == 0 else None) for i, t in enumerate(row)),
        ]
        for row in w.rows
    ]
    table.append(["tbody", {}, *rows])
    return ["div", {"scroll": True}, table]


def _number_line(w):
    ticks = _ticks(w.minimum, w.maximum, w.step, 24)
    as_fractions = w.fractions or "/" in str(w.step)
    hidden = {_n(t) for t in w.hideLabels}
    points = {_n(m.value): m for m in w.points}
    if len(points) != len(w.points) or not (set(points) | hidden) <= set(ticks):
        raise ValueError("Points and hidden labels must use distinct, existing tick positions.")
    labels = [
        _name(t, as_fractions) if i % w.labelEvery == 0 and t not in hidden else ""
        for i, t in enumerate(ticks)
    ]
    # Leave enough room around each label, including both sides of end points.
    mark_width = max([len(m.label or "") * 10 for m in w.points] + [0])
    max_width = max([len(v) * 9 for v in labels] + [mark_width, 35])
    margin = max(40, max_width // 2 + 6)
    space = max(18, math.ceil((max_width + 8) / w.labelEvery), mark_width + 8)
    width = max(410, margin * 2 + (len(ticks) - 1) * space)
    if width > 810:
        raise ValueError("The scale is too dense. Use shorter point labels or increase labelEvery.")
    step = (width - 2 * margin) / (len(ticks) - 1)
    svg = SVG(width, 112)
    y = 46
    svg.line(12, y, width - 12, y, 1.8)
    if w.arrows:
        svg.arrow(12, y, -1, 0)
        svg.arrow(width - 12, y, 1, 0)
    descriptions = []
    for i, t in enumerate(ticks):
        x = margin + i * step
        svg.line(x, y - 9, x, y + 9, 1.7)
        if labels[i]:
            svg.tick_label(x, 81, labels[i])
        desc = labels[i] or "unlabeled"
        if t in points:
            mark = points[t]
            svg.mark(x, y, mark.open)
            if mark.label:
                svg.text(x, 22, mark.label, 16)
            desc += " with " + ("open" if mark.open else "filled") + " point " + (mark.label or "")
        descriptions.append(desc)
    return svg.node(
        w.alt or "Number line. Equally spaced ticks from left to right: " + ", ".join(descriptions)
    )


def _segment(line, xlo, xhi, ylo, yhi):
    if isinstance(line, VerticalLine):
        x = _n(line.x)
        if not xlo <= x <= xhi:
            raise ValueError("The line is outside the coordinate window.")
        return [(x, Fraction(ylo)), (x, Fraction(yhi))]
    m, b = _n(line.slope), _n(line.intercept)
    left, right = Fraction(xlo), Fraction(xhi)
    if m:
        a, z = sorted(((ylo - b) / m, (yhi - b) / m))
        left, right = max(left, a), min(right, z)
    elif not ylo <= b <= yhi:
        raise ValueError("The line is outside the coordinate window.")
    if left >= right:
        raise ValueError("The line must cross the plot.")
    return [(left, m * left + b), (right, m * right + b)]


def _place_text(svg, positions, label, size, occupied, segments):
    # Keep text off the axes, plotted lines, point markers and previously placed
    # labels. Gridlines are background.
    half = len(label) * (5 if size == 15 else 4)
    h = size // 2 + 2
    for u, v in positions:
        bounds = (u - half - 1, v - h, u + half + 1, v + h)
        left, top, right, bottom = bounds
        if left < 2 or right > svg.width - 2 or top < 2 or bottom > svg.height - 2:
            continue
        if any(left < r and l < right and top < b and t < bottom for l, t, r, b in occupied):
            continue
        # Project each box onto the normal of the segment, after testing its bounds.
        if any(
            min(a, c) < right
            and max(a, c) > left
            and min(b, d) < bottom
            and max(b, d) > top
            and abs((u - a) * (d - b) - (v - b) * (c - a))
            <= (half + 2) * abs(d - b) + (h + 1) * abs(c - a)
            for (a, b), (c, d) in segments
        ):
            continue
        svg.text(u, v + size // 3, label, size)
        occupied.append(bounds)
        return True
    return False


def _plane(w):
    xs = _ticks(w.xMin, w.xMax, w.step, 16)
    ys = _ticks(w.yMin, w.yMax, w.step, 16)
    if 0 not in xs or 0 not in ys or min(len(xs), len(ys)) < 3:
        raise ValueError("Use at least two intervals on each axis, with ticks at zero.")
    if (w.connect and len(w.points) < 2) or (w.close and (not w.connect or len(w.points) < 3)):
        raise ValueError("Connect two or more points or close a polygon of at least three.")
    cell = min(65, max(32, 420 // max(len(xs) - 1, len(ys) - 1)))
    x0, y0 = 52, 42
    x1, y1 = x0 + cell * (len(xs) - 1), y0 + cell * (len(ys) - 1)
    svg = SVG(x1 + 44, y1 + 44)

    def xy(x, y):
        return x0 + float(x - w.xMin) * cell / w.step, y1 - float(y - w.yMin) * cell / w.step

    ox, oy = xy(0, 0)
    for x in xs:
        xx = xy(x, 0)[0]
        svg.line(xx, y0, xx, y1, 1, GRID)
    for y in ys:
        yy = xy(0, y)[1]
        svg.line(x0, yy, x1, yy, 1, GRID)
    svg.line(x0 - 14, oy, x1 + 14, oy, 1.7)
    svg.line(ox, y0 - 14, ox, y1 + 14, 1.7)
    svg.arrow(x0 - 14, oy, -1, 0)
    svg.arrow(x1 + 14, oy, 1, 0)
    svg.arrow(ox, y0 - 14, 0, -1)
    svg.arrow(ox, y1 + 14, 0, 1)
    svg.text(x1 + 26, oy + 5, "x", 17, italic=True)
    svg.text(ox + 2, y0 - 24, "y", 17, italic=True)
    occupied = [
        (x1 + 18, oy - 10, x1 + 38, oy + 10),
        (ox - 8, 1, ox + 9, 27),
    ]
    segments = [((x0 - 14, oy), (x1 + 14, oy)), ((ox, y0 - 14), (ox, y1 + 14))]
    for x in xs:
        if x:
            xx = xy(x, 0)[0]
            svg.line(xx, oy - 3, xx, oy + 3, 1.2)
    for y in ys:
        if y:
            yy = xy(0, y)[1]
            svg.line(ox - 3, yy, ox + 3, yy, 1.2)
    desc = [
        f"Coordinate plane. x from {w.xMin} to {w.xMax}, y from {w.yMin} to {w.yMax}, step {w.step}."
    ]
    for line in w.lines:
        a, b = _segment(line, w.xMin, w.xMax, w.yMin, w.yMax)
        (x, y), (u, v) = xy(*a), xy(*b)
        if math.hypot(x - u, y - v) < 24:
            raise ValueError("Too little of the line is visible to show its arrows.")
        segments.append(((x, y), (u, v)))
        svg.line(x, y, u, v, 2.3, "#101820", line.dashed)
        svg.arrow(x, y, x - u, y - v)
        svg.arrow(u, v, u - x, v - y)
        desc.append(
            ("Dashed" if line.dashed else "Solid")
            + f" line extends through ({a[0]}, {a[1]}) and ({b[0]}, {b[1]})."
        )
    coords = []
    for p in w.points:
        a, b = _n(p.x), _n(p.y)
        if not (w.xMin <= a <= w.xMax and w.yMin <= b <= w.yMax):
            raise ValueError("Point outside the coordinate plane.")
        coords.append(xy(a, b))
        desc.append(("Open" if p.open else "Filled") + f" point {p.label or ''} at ({a}, {b}).")
    if w.connect:
        for a, b in zip(coords, coords[1:] + (coords[:1] if w.close else []), strict=False):
            segments.append((a, b))
            svg.line(*a, *b, 2)
        desc.append("Connected in order" + (" as a closed polygon." if w.close else "."))
    occupied.extend((x - 5, y - 5, x + 5, y + 5) for x, y in coords)
    # Shift a scale label away from a crossing line, keeping it near its tick.
    # If no position is legible, retain the tick without overprinting a number.
    zero = [(ox + dx, oy + dy) for dy in (13, -13) for dx in (-11, 11)]
    _place_text(svg, zero, "0", 13, occupied, segments)
    for x in xs:
        if x:
            xx = xy(x, 0)[0]
            shift = min(cell / 3, len(_name(x)) * 4 + 4)
            positions = [(xx + dx, oy + dy) for dx in (0, shift, -shift) for dy in (14, -14)]
            _place_text(svg, positions, _name(x), 13, occupied, segments)
    for y in ys:
        if y:
            yy = xy(0, y)[1]
            shift = len(_name(y)) * 4 + 6
            positions = [(ox + dx, yy + dy) for dy in (0, -11, 11) for dx in (-shift, shift)]
            _place_text(svg, positions, _name(y), 13, occupied, segments)
    for p, (x, y) in zip(w.points, coords, strict=True):
        svg.mark(x, y, p.open)
        if p.label:
            if len(p.label) > 4:
                raise ValueError("Use a maximum of four characters for a point label.")
            space = len(p.label) * 5 + 9
            anchors = [(1, -1), (-1, -1), (1, 1), (-1, 1), (0, -1), (0, 1), (1, 0), (-1, 0)]
            positions = [(x + dx * space, y + dy * 17) for dx, dy in anchors]
            if not _place_text(svg, positions, p.label, 15, occupied, segments):
                raise ValueError("Point labels overlap. Use a shorter label or less crowded plot.")
    return svg.node(w.alt or " ".join(desc))


def _bars(w):
    inc = _n(w.step)
    histogram = isinstance(w, Histogram)
    if histogram:
        vals = list(map(_n, w.counts))
        start, span = _n(w.minimum), _n(w.binWidth)
        edges = _ticks(start, start + span * len(vals), span, 12)
        labels = [_name(t, "/" in str(w.binWidth)) for t in edges]
        name = "Histogram"
    else:
        vals = list(map(_n, w.values))
        labels = w.labels
        name = "Bar chart"
        if len(labels) != len(vals) or len(set(labels)) != len(labels):
            raise ValueError("Use one unique label per bar.")
    if min(vals) < 0 or inc <= 0:
        raise ValueError("Use nonnegative values and a positive step.")
    high = _n(w.maximum) if w.maximum is not None else max(1, math.ceil(max(vals) / inc)) * inc
    ticks = _ticks(0, high, inc, 12)
    if max(vals) > high:
        raise ValueError("Bar value exceeds the vertical scale.")
    gap = max(48, max(map(len, labels)) * 10 + 12)
    right = gap // 2 if histogram else 15
    width = max(420, 88 + right + len(vals) * gap)
    if width > 820:
        raise ValueError("Use shorter labels for this chart.")
    svg = SVG(width, 373 if histogram and w.xLabel else 343)
    x0, x1 = 88, width - right
    y0, y1 = 50, 287
    desc = [
        f"{w.title or name}. Vertical axis {w.yLabel or ''} from 0 to {high} in steps of {inc}."
    ]
    if w.title:
        if 10 * len(w.title) > width - 12:
            raise ValueError("Use a shorter title.")
        svg.text(width / 2, 23, w.title, 17)
    if w.yLabel:
        svg.elements.append(
            f'<text transform="translate(18 170) rotate(-90)" text-anchor="middle" fill="{INK}" font-size="15">{_safe(w.yLabel)}</text>'
        )
    for t in ticks:
        y = y1 - (y1 - y0) * float(t / high)
        svg.line(x0, y, x1, y, 1, GRID)
        label = _name(t, "/" in str(w.step))
        if len(label) > 6:
            raise ValueError("Use shorter scale labels.")
        if "/" in label:
            if len(ticks) > 8:
                raise ValueError("Use at most seven intervals for a fractional vertical scale.")
            svg.tick_label(x0 - 28, y, label)
        else:
            svg.text(x0 - 8, y + 5, label, 14, "end")
    sx = (x1 - x0) / len(vals)
    if histogram:
        if w.xLabel:
            svg.text(width / 2, y1 + 68, w.xLabel)
            desc.append(f"Horizontal axis: {w.xLabel}.")
        for i, label in enumerate(labels):
            x = x0 + i * sx
            svg.line(x, y1, x, y1 + 5)
            svg.tick_label(x, y1 + 26, label)
    for i, val in enumerate(vals):
        x = x0 + (i + 0.5) * sx
        height = (y1 - y0) * float(val / high)
        bar_width = sx if histogram else sx * 0.56
        if height:
            if height < 2:
                raise ValueError("Use a shorter vertical scale to show the smallest value.")
            svg.rect(x - bar_width / 2, y1 - height, bar_width, height, True)
        if histogram:
            desc.append(f"{labels[i]} to {labels[i + 1]}: {val}.")
        else:
            svg.text(x, y1 + 22, labels[i], 14)
            desc.append(f"{labels[i]}: {val}.")
    svg.line(x0, y0, x0, y1)
    svg.line(x0, y1, x1, y1)
    return svg.node(w.alt or " ".join(desc))


def _area(w):
    if w.shaded > w.rows * w.columns:
        raise ValueError("Shaded cells exceed the area.")
    cell = min(62, 460 // w.columns, 350 // w.rows)
    svg = SVG(w.columns * cell + 16, w.rows * cell + 16)
    for r in range(w.rows):
        for c in range(w.columns):
            svg.rect(8 + c * cell, 8 + r * cell, cell, cell, r * w.columns + c < w.shaded)
    return svg.node(
        w.alt or f"A grid with {w.rows} rows and {w.columns} columns, {w.shaded} cells shaded."
    )


def _fractions(w):
    if w.shaded > w.parts * w.wholes:
        raise ValueError("More parts shaded than the number of available parts.")
    circle = w.shape == "circle"
    if circle:
        cols = w.wholes if w.wholes < 4 else 2
        svg = SVG(cols * 146, math.ceil(w.wholes / cols) * 146)
    else:
        svg = SVG(380, w.wholes * 66)
    for whole in range(w.wholes):
        shaded = w.shaded - whole * w.parts
        if circle:
            x, y = 73 + (whole % cols) * 146, 73 + (whole // cols) * 146
            # Start at twelve o'clock and shade clockwise. The denominator of
            # two or more keeps each arc at or below half of a full turn.
            for i in range(w.parts):
                a, b = i * math.tau / w.parts, (i + 1) * math.tau / w.parts
                x1, y1 = x + 62 * math.sin(a), y - 62 * math.cos(a)
                x2, y2 = x + 62 * math.sin(b), y - 62 * math.cos(b)
                color = SHADE if i < shaded else "white"
                svg.elements.append(
                    f'<path d="M {x} {y} L {x1:.3f} {y1:.3f} A 62 62 0 0 1 {x2:.3f} {y2:.3f} Z" '
                    f'fill="{color}" stroke="{INK}" stroke-width="1.5"/>'
                )
        else:
            part_width = 360 / w.parts
            for i in range(w.parts):
                svg.rect(10 + i * part_width, 10 + whole * 66, part_width, 46, i < shaded)
    shape = w.shape + ("s" if w.wholes != 1 else "")
    return svg.node(
        w.alt
        or f"{w.wholes} {shape}, each divided into {w.parts} equal parts. {w.shaded} parts shaded in total."
    )


def _plot_axis(w, ticks, y):
    names = [_name(t, "/" in str(w.step)) for t in ticks]
    unit = max(35, max(map(len, names)) * 9 + 6)
    width = max(400, 94 + (len(ticks) - 1) * unit)
    if width > 820:
        raise ValueError("Use shorter plot labels.")
    unit = (width - 94) / (len(ticks) - 1)
    svg = SVG(width, y + 82)
    svg.line(17, y, width - 17, y)
    for i, label in enumerate(names):
        x = 47 + i * unit
        svg.line(x, y - 5, x, y + 5)
        svg.tick_label(x, y + 26, label)
    if w.label:
        svg.text(width / 2, y + 65, w.label)
    return svg, unit


def _dots(w):
    lo, step = _n(w.minimum), _n(w.step)
    ticks = _ticks(lo, lo + step * (len(w.counts) - 1), step, 15)
    axis = 30 + max(w.counts) * 14
    svg, unit = _plot_axis(w, ticks, axis)
    desc = []
    for i, (value, count) in enumerate(zip(ticks, w.counts, strict=True)):
        x = 47 + i * unit
        for n in range(count):
            svg.mark(x, axis - 14 - 14 * n)
        desc.append(f"{value}: {count} dots")
    return svg.node(w.alt or f"{w.label or 'Dot plot'}. " + ", ".join(desc))


def _box(w):
    ticks = _ticks(w.minimum, w.maximum, w.step, 20)
    data = list(map(_n, (w.low, w.q1, w.median, w.q3, w.high)))
    if data != sorted(data) or data[0] < ticks[0] or data[-1] > ticks[-1]:
        raise ValueError("Use ordered five-number summaries within the plot range.")
    svg, unit = _plot_axis(w, ticks, 104)
    xs = [47 + float((v - ticks[0]) / _n(w.step)) * unit for v in data]
    if any(0 < b - a < 5 for a, b in pairwise(xs)):
        raise ValueError("Summary values are too close to distinguish. Adjust the scale.")
    lo, q1, median, q3, hi = xs
    svg.line(lo, 49, q1, 49, 1.7)
    svg.line(q3, 49, hi, 49, 1.7)
    for x in (lo, hi):
        svg.line(x, 34, x, 64, 1.7)
    if q3 > q1:
        svg.rect(q1, 22, q3 - q1, 54, True)
    svg.line(median, 22, median, 76, 2.5)
    return svg.node(
        w.alt
        or f"{w.label or 'Box plot'}. Whiskers at {data[0]} and {data[4]}. "
        f"Box from {data[1]} to {data[3]}, with a line at {data[2]}."
    )


def draw(w, stack_fractions=True):
    if isinstance(w, Table):
        return _table(w, stack_fractions)
    return {
        NumberLine: _number_line,
        CoordinatePlane: _plane,
        BarChart: _bars,
        Histogram: _bars,
        AreaModel: _area,
        FractionModel: _fractions,
        DotPlot: _dots,
        BoxPlot: _box,
    }[type(w)](w)
