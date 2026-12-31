"""Teacher and agent tools for previewing math and checking scoring examples."""

from fastapi import APIRouter, HTTPException
from pydantic import Field, model_validator

from .auth import Teacher
from .math_latex import latex_node
from .math_render import Widget, render_text, render_widget
from .models import AlgebraConfig, Layout, NumberConfig, Strict
from .scoring import score

router = APIRouter(tags=["Math authoring"])


class MathPreview(Strict):
    text: str | None = Field(
        None,
        min_length=1,
        max_length=8192,
        description=r"Prose with \(inline\) and \[display\] LaTeX.",
    )
    latex: str | None = Field(
        None,
        min_length=1,
        max_length=512,
        description="Single display equation without delimiters.",
    )
    widgets: list[Widget] = Field(default_factory=list, max_length=8)

    @model_validator(mode="after")
    def has_input(self):
        if not (self.text or self.latex or self.widgets):
            raise ValueError("Provide text, latex or widgets.")
        return self


class MathCheck(Strict):
    stem: str | None = Field(None, min_length=1, max_length=8192)
    config: AlgebraConfig | NumberConfig
    rubric: str = Field(min_length=1, max_length=180)
    answer: str = Field(min_length=1, max_length=180)


class MathCheckResult(Strict):
    correct: bool


@router.post("/math/preview", response_model_exclude_unset=True)
async def preview_math(cmd: MathPreview, a: Teacher) -> Layout:
    """Build an inert student-facing layout without publishing a question."""
    try:
        body = render_text(cmd.text) if cmd.text else []
        if cmd.latex:
            body.append(latex_node(cmd.latex, display=True))
        body.extend(render_widget(w) for w in cmd.widgets)
        return Layout(body=body)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None


@router.post("/math/check")
async def check_math(cmd: MathCheck, a: Teacher) -> MathCheckResult:
    """Test a supplied algebraic or numeric response against a supplied key.

    Use expression for exact polynomial equality, equation for equal solution
    sets in one real variable. Include the stem to test a labeled numeric answer like x=5.
    Unsupported syntax returns 422. No attempt is saved.
    """
    try:
        correct = score(
            "ShortAnswer", cmd.config.model_dump(), cmd.rubric, cmd.answer, stem=cmd.stem
        )
        return MathCheckResult(correct=correct)
    except (ValueError, ZeroDivisionError):
        raise HTTPException(422, "Use the supported math syntax and scoring limits.") from None
