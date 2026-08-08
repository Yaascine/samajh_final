"""Topic and question definitions for the shipped exit-ticket template.

The printed text, the mathematics behind it, and the crop-region identifiers
are declared together in one place. Scattering "1/2 + 1/4" across prompts,
rules and UI copy is how a template edit silently desynchronises them.
"""

from __future__ import annotations

from dataclasses import dataclass
from fractions import Fraction

from samajh_api.ai.base import QuestionContext
from samajh_api.rules.engine import QuestionSpec

TEMPLATE_ID = "grade5-fractions-unlike-v1"
TOPIC_ID = "grade5-fractions-unlike"
TOPIC_LABEL_EN = "Adding fractions with unlike denominators"
TOPIC_LABEL_UR = "مختلف مخرج والی کسور کا جمع"


@dataclass(frozen=True)
class QuestionDefinition:
    """One printed question plus everything derived from it."""

    spec: QuestionSpec
    #: Ordered crop regions that carry the evidence for this question.
    evidence_region_ids: tuple[str, ...]
    region_type: str
    guidance: str | None = None
    #: For judgement questions ("is this person correct?"), the answer the
    #: printed example claims. Comparing it to ``spec.correct_answer`` is what
    #: tells the rules whether the right response is Yes or No.
    claimed_answer: Fraction | None = None

    @property
    def is_judgement(self) -> bool:
        return self.claimed_answer is not None

    @property
    def question_id(self) -> str:
        return self.spec.question_id

    @property
    def evidence_region_id(self) -> str:
        """Primary region retained for the Phase 2/3 reference-data contract."""
        return self.evidence_region_ids[0]

    def to_context(self) -> QuestionContext:
        """The context handed to the AI provider for this question's crop."""
        return QuestionContext(
            question_id=self.spec.question_id,
            printed_question=self.spec.printed_question,
            region_type=self.region_type,
            expects_working=self.spec.expects_working,
            guidance=self.guidance,
        )


QUESTIONS: tuple[QuestionDefinition, ...] = (
    QuestionDefinition(
        spec=QuestionSpec(
            question_id="q1",
            printed_question="1/2 + 1/4 = ?",
            operands=(Fraction(1, 2), Fraction(1, 4)),
            expects_working=True,
        ),
        evidence_region_ids=("q1_work", "q1_answer"),
        region_type="working",
    ),
    QuestionDefinition(
        spec=QuestionSpec(
            question_id="q2",
            printed_question="2/3 + 1/6 = ?",
            operands=(Fraction(2, 3), Fraction(1, 6)),
            expects_working=True,
        ),
        evidence_region_ids=("q2_work", "q2_answer"),
        region_type="working",
    ),
    QuestionDefinition(
        spec=QuestionSpec(
            question_id="q3",
            printed_question=(
                "Ali says: 1/3 + 1/4 = 2/7. Is Ali correct? Explain your answer."
            ),
            # The student is judging someone else's arithmetic, so the operands
            # are Ali's, and the rules never expect the student to produce this
            # sum themselves.
            operands=(Fraction(1, 3), Fraction(1, 4)),
            expects_working=False,
        ),
        evidence_region_ids=("q3_choice", "q3_explanation"),
        region_type="explanation",
        # Ali claims 2/7; the true sum is 7/12, so the correct response is No.
        claimed_answer=Fraction(2, 7),
        guidance=(
            "This region contains a Yes/No choice and a written explanation in "
            "English or Urdu. Transcribe the choice and the explanation text. "
            "Do not judge whether the explanation is correct."
        ),
    ),
)

QUESTIONS_BY_ID: dict[str, QuestionDefinition] = {q.question_id: q for q in QUESTIONS}


def question(question_id: str) -> QuestionDefinition:
    return QUESTIONS_BY_ID[question_id]


def question_ids() -> list[str]:
    return [q.question_id for q in QUESTIONS]
