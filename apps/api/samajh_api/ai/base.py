"""The provider interface every AI backend must satisfy.

Samajh talks to exactly one abstraction. Whether that is a local vision model,
a deterministic mock, or a provider that refuses to guess and routes everything
to a human, the rest of the application cannot tell the difference -- except
through ``health_check()``, which must always report honestly whether real AI
is in play.
"""

from __future__ import annotations

from typing import Literal, Protocol, runtime_checkable

from pydantic import BaseModel, Field

from samajh_api.ai.schemas import AIHealth, ExtractionResult


class QuestionContext(BaseModel):
    """What the model is told about the region it is being shown.

    Supplying the printed question is what keeps transcription honest: without
    it the model tends to "helpfully" solve the sum instead of reading it.
    """

    question_id: str
    printed_question: str
    region_type: str = Field(
        description="One of: answer, working, explanation, choice.",
    )
    expects_working: bool = False
    guidance: str | None = Field(
        default=None,
        description="Extra region-specific instruction appended to the prompt.",
    )


class ClassificationResult(BaseModel):
    """A category proposed for a case the deterministic rules could not settle."""

    category: str
    confidence: float = Field(ge=0.0, le=1.0)
    explanation: str
    abstained: bool = False


class LessonContext(BaseModel):
    """Everything the lesson generator needs about a confirmed class result."""

    topic: str
    main_misconception: str
    main_misconception_label_en: str
    main_misconception_share: float = Field(ge=0.0, le=1.0)
    total_students: int
    example_student_work: list[str] = Field(default_factory=list)
    secondary_misconceptions: list[str] = Field(default_factory=list)
    language: Literal["en", "ur"] = "ur"


class LessonSection(BaseModel):
    """One timed block of the five-minute remedial plan."""

    title_urdu: str
    duration_seconds: int = Field(ge=0, le=600)
    instructions_urdu: str


class RemedialLesson(BaseModel):
    """A structured five-minute Urdu reteach plan.

    Validated rather than free-text so the teacher-facing screen can lay it out
    reliably, and so a truncated generation is detected instead of displayed.
    """

    topic: str
    language: Literal["en", "ur"] = "ur"
    main_misconception: str
    learning_objective_urdu: str
    teacher_explanation_urdu: str
    board_example: str
    analogy_urdu: str
    questions_to_ask_urdu: list[str] = Field(min_length=2, max_length=2)
    final_check_question: str
    expected_answer: str
    sections: list[LessonSection] = Field(default_factory=list)

    # Set by the service layer, never by the model itself.
    is_fallback: bool = False

    @property
    def total_duration_seconds(self) -> int:
        return sum(section.duration_seconds for section in self.sections)


@runtime_checkable
class AIProvider(Protocol):
    """Contract implemented by ``OllamaAIProvider``, ``MockAIProvider`` etc."""

    name: str
    real_ai: bool

    async def extract_student_work(
        self,
        image_path: str,
        question_context: QuestionContext,
    ) -> ExtractionResult: ...

    async def classify_difficult_case(
        self,
        extraction: ExtractionResult,
        question_context: QuestionContext,
    ) -> ClassificationResult: ...

    async def generate_remedial_lesson(
        self,
        lesson_context: LessonContext,
    ) -> RemedialLesson: ...

    async def health_check(self) -> AIHealth: ...
