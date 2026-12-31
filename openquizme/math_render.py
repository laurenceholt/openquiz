"""Agent-facing representation specifications, rendered to inert player nodes."""

import re
from typing import Annotated, Literal

from pydantic import AfterValidator, Field, TypeAdapter

from .math_png import MAX_ENCODED, canonical_png, natural_width
from .models import Strict

# Allow small exact fractions on axes without rounding their positions.
Scalar = (
    Annotated[float, Field(strict=True, allow_inf_nan=False, ge=-100000, le=100000)]
    | Annotated[str, Field(max_length=16, pattern=r"^-?\d{1,6}(?:/\d{1,5}|\.\d{1,6})?$")]
)
Label = Annotated[str, Field(max_length=12, pattern=r"^[^\x00-\x1f]+$")]
Cell = (
    Annotated[str, Field(max_length=160)]
    | Annotated[float, Field(strict=True, allow_inf_nan=False)]
)


class Table(Strict):
    kind: Literal["table"]
    headers: list[Cell] = Field(min_length=1, max_length=10)
    rows: list[Annotated[list[Cell], Field(min_length=1, max_length=10)]] = Field(
        min_length=1, max_length=20
    )
    caption: str | None = Field(None, max_length=120)
    rowHeaders: bool = False


class Figure(Strict):
    alt: str | None = Field(None, min_length=1, max_length=720, pattern=r"^[^\x00-\x1f]+$")


class Mark(Strict):
    value: Scalar
    label: Label | None = None
    open: bool = False


class NumberLine(Figure):
    kind: Literal["numberLine"]
    minimum: Scalar = 0
    maximum: Scalar = 10
    step: Scalar = 1
    labelEvery: int = Field(1, ge=1, le=24)
    points: list[Mark] = Field(default_factory=list, max_length=10)
    arrows: bool = True
    fractions: bool = False
    hideLabels: list[Scalar] = Field(default_factory=list, max_length=25)


class Point(Strict):
    x: Scalar
    y: Scalar
    label: Label | None = None
    open: bool = False


class Line(Strict):
    slope: Scalar
    intercept: Scalar
    dashed: bool = False


class VerticalLine(Strict):
    x: Scalar
    dashed: bool = False


class CoordinatePlane(Figure):
    kind: Literal["coordinatePlane"]
    xMin: int = Field(-5, ge=-99, le=0)
    xMax: int = Field(5, ge=1, le=99)
    yMin: int = Field(-5, ge=-99, le=0)
    yMax: int = Field(5, ge=1, le=99)
    step: int = Field(1, ge=1, le=50)
    points: list[Point] = Field(default_factory=list, max_length=20)
    lines: list[Line | VerticalLine] = Field(default_factory=list, max_length=4)
    connect: bool = False
    close: bool = False


class BarChart(Figure):
    kind: Literal["barChart"]
    labels: list[Label] = Field(min_length=1, max_length=9)
    values: list[Scalar] = Field(min_length=1, max_length=9)
    step: Scalar = 1
    maximum: Scalar | None = None
    yLabel: str | None = Field(None, max_length=20)
    title: str | None = Field(None, max_length=42)


class Histogram(Figure):
    """Contiguous, equal-width intervals, labeled at the bin boundaries."""

    kind: Literal["histogram"]
    minimum: Scalar
    binWidth: Scalar
    counts: list[Annotated[int, Field(ge=0, le=100000)]] = Field(min_length=2, max_length=12)
    step: int = Field(1, ge=1, le=100000, description="The frequency-axis step.")
    maximum: int | None = Field(None, ge=1, le=100000, description="The frequency-axis maximum.")
    xLabel: str | None = Field(None, max_length=36)
    yLabel: str | None = Field("Frequency", max_length=20)
    title: str | None = Field(None, max_length=42)


class AreaModel(Figure):
    kind: Literal["areaModel"]
    rows: int = Field(ge=1, le=12)
    columns: int = Field(ge=1, le=12)
    shaded: int = Field(ge=0, le=144)


class FractionModel(Figure):
    """Identical wholes divided into equal parts, shaded in reading order."""

    kind: Literal["fractionModel"]
    shape: Literal["circle", "strip"]
    parts: int = Field(ge=2, le=12, description="Equal parts per whole.")
    wholes: int = Field(1, ge=1, le=4)
    shaded: int = Field(ge=0, le=48, description="Shaded parts across all wholes.")


class DotPlot(Figure):
    kind: Literal["dotPlot"]
    minimum: Scalar
    step: Scalar = 1
    counts: list[Annotated[int, Field(ge=0, le=15)]] = Field(min_length=2, max_length=16)
    label: str | None = Field(None, max_length=36)


class BoxPlot(Figure):
    """Five-number summary on an explicit scale, without a separate outlier rule."""

    kind: Literal["boxPlot"]
    minimum: Scalar = Field(description="Leftmost tick.")
    maximum: Scalar = Field(description="Rightmost tick.")
    step: Scalar = 1
    low: Scalar
    q1: Scalar
    median: Scalar
    q3: Scalar
    high: Scalar
    label: str | None = Field(None, max_length=36)


class ImageWidget(Strict):
    """An embedded static image, with no externally referenced files or URLs."""

    kind: Literal["image"]
    alt: str = Field(
        min_length=1, max_length=720, pattern=r"^[^\x00-\x1f]*[^\s\x00-\x1f][^\x00-\x1f]*$"
    )
    pngBase64: Annotated[
        str,
        Field(
            max_length=MAX_ENCODED,
            description="Standard base64 of a static PNG, no data URL prefix. Maximum 64 KiB, 1600 pixels per edge and 1,048,576 pixels. Metadata is removed.",
        ),
        AfterValidator(canonical_png),
    ]
    width: int = Field(
        640, strict=True, ge=1, le=820, description="Maximum display width in CSS pixels."
    )


Widget = Annotated[
    Table
    | NumberLine
    | CoordinatePlane
    | BarChart
    | Histogram
    | AreaModel
    | FractionModel
    | DotPlot
    | BoxPlot
    | ImageWidget,
    Field(discriminator="kind"),
]
_WIDGET = TypeAdapter(Widget)


def is_math_subject(subject: str | None) -> bool:
    """Match the school/browser policy in examples/tour/latex.js."""
    return not subject or bool(
        re.search(
            r"(?:^|[\W\d_])(?:maths?|mathematics|(?:pre[- _]?)?algebra|geometry|"
            r"statistics|stats|(?:pre[- _]?)?calc(?:ulus)?|trig(?:onometry)?|arithmetic|"
            r"probability|numeracy|fractions|decimals|number[- _]+sense|"
            r"quantitative[- _]+reasoning)(?![^\W\d_])",
            subject.strip(),
            re.IGNORECASE,
        )
    )


def render_text(text: str, stack_fractions: bool = True) -> list[str | list]:
    """Format prose and explicitly delimited mathematics, preserving literal text."""
    from .math_latex import parse_text

    return parse_text(text, stack_fractions)


def render_widget(widget: Widget | dict, stack_fractions: bool = True) -> list:
    """Return one native Layout node. Reject ambiguous or out-of-bounds figures."""
    from .math_widgets import draw

    checked = _WIDGET.validate_python(widget)
    if isinstance(checked, ImageWidget):
        width = min(checked.width, natural_width(checked.pngBase64))
        return ["png", {"alt": checked.alt, "width": width}, checked.pngBase64]
    return draw(checked, stack_fractions)
