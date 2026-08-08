"""Non-model providers: deterministic demo data, and honest refusal.

Neither of these ever pretends to be real AI. ``health_check()`` reports
``real_ai=False`` for both, and the UI is required to show a "Demo data" label
whenever that flag is false. A demo that silently substitutes canned results
for a broken model is a demo that lies.
"""

from __future__ import annotations

from pathlib import Path

from samajh_api.ai.base import (
    ClassificationResult,
    LessonContext,
    QuestionContext,
    RemedialLesson,
)
from samajh_api.ai.fallback_lesson import fallback_lesson
from samajh_api.ai.schemas import AIHealth, ExtractionResult

# Fixtures are keyed by question first, then by the keyword embedded in the
# crop filename. Question-scoping is not optional: q1 asks 1/2 + 1/4 and q2
# asks 2/3 + 1/6, so a single shared "correct" transcription would be judged
# against the wrong mathematics and score as an arithmetic error on q2.
#
# Reproducibility is the point -- a demo that varies run to run cannot be
# rehearsed -- so there is no randomness anywhere in this table.

_BLANK = {
    "visible_work": None,
    "final_answer": None,
    "normalized_steps": [],
    "readability": "unreadable",
    "provider_confidence": 0.0,
}

_UNREADABLE = {
    "visible_work": None,
    "final_answer": None,
    "normalized_steps": [],
    "readability": "unreadable",
    "uncertain_characters": ["?", "?"],
    "provider_confidence": 0.15,
}

DEMO_TRANSCRIPTIONS: dict[str, dict[str, dict]] = {
    # q1: 1/2 + 1/4 = ?  (correct answer 3/4)
    "q1": {
        "correct": {
            "visible_work": "1/2 + 1/4 = 2/4 + 1/4 = 3/4",
            "final_answer": "3/4",
            "normalized_steps": ["1/2 + 1/4", "2/4 + 1/4", "3/4"],
            "readability": "clear",
            "provider_confidence": 0.95,
        },
        "component": {
            "visible_work": "1/2 + 1/4 = 2/6",
            "final_answer": "2/6",
            "normalized_steps": ["1/2 + 1/4", "2/6"],
            "readability": "clear",
            "provider_confidence": 0.95,
        },
        "badcommon": {
            "visible_work": "1/2 + 1/4 = 1/6 + 1/6 = 2/6",
            "final_answer": "2/6",
            "normalized_steps": ["1/2 + 1/4", "1/6 + 1/6", "2/6"],
            "readability": "clear",
            "provider_confidence": 0.92,
        },
        "arithmetic": {
            "visible_work": "1/2 + 1/4 = 2/4 + 1/4 = 4/4",
            "final_answer": "4/4",
            "normalized_steps": ["1/2 + 1/4", "2/4 + 1/4", "4/4"],
            "readability": "clear",
            "provider_confidence": 0.9,
        },
        "uncertain": {
            # Legible enough to transcribe, too doubtful to conclude from.
            # This is what drives the review queue in the demo.
            "visible_work": "1/2 + 1/4 = 2/9",
            "final_answer": "2/9",
            "normalized_steps": ["1/2 + 1/4", "2/9"],
            "readability": "partial",
            "uncertain_characters": ["9"],
            "provider_confidence": 0.55,
        },
        "blank": _BLANK,
        "unreadable": _UNREADABLE,
    },
    # q2: 2/3 + 1/6 = ?  (correct answer 5/6)
    "q2": {
        "correct": {
            "visible_work": "2/3 + 1/6 = 4/6 + 1/6 = 5/6",
            "final_answer": "5/6",
            "normalized_steps": ["2/3 + 1/6", "4/6 + 1/6", "5/6"],
            "readability": "clear",
            "provider_confidence": 0.95,
        },
        "component": {
            "visible_work": "2/3 + 1/6 = 3/9",
            "final_answer": "3/9",
            "normalized_steps": ["2/3 + 1/6", "3/9"],
            "readability": "clear",
            "provider_confidence": 0.94,
        },
        "badcommon": {
            "visible_work": "2/3 + 1/6 = 2/9 + 1/9 = 3/9",
            "final_answer": "3/9",
            "normalized_steps": ["2/3 + 1/6", "2/9 + 1/9", "3/9"],
            "readability": "clear",
            "provider_confidence": 0.9,
        },
        "arithmetic": {
            "visible_work": "2/3 + 1/6 = 4/6 + 1/6 = 6/6",
            "final_answer": "6/6",
            "normalized_steps": ["2/3 + 1/6", "4/6 + 1/6", "6/6"],
            "readability": "clear",
            "provider_confidence": 0.9,
        },
        "uncertain": {
            "visible_work": "2/3 + 1/6 = 5/8",
            "final_answer": "5/8",
            "normalized_steps": ["2/3 + 1/6", "5/8"],
            "readability": "partial",
            "uncertain_characters": ["8"],
            "provider_confidence": 0.5,
        },
        "blank": _BLANK,
        "unreadable": _UNREADABLE,
    },
    # q3: judgement. Ali claims 1/3 + 1/4 = 2/7; the correct response is "No".
    "q3": {
        "correct": {
            "visible_work": "Ali is wrong. You must make the parts equal first.",
            "final_answer": "No",
            "normalized_steps": [],
            "readability": "clear",
            "provider_confidence": 0.9,
        },
        "component": {
            "visible_work": "Ali is right because 1+1=2 and 3+4=7.",
            "final_answer": "Yes",
            "normalized_steps": [],
            "readability": "clear",
            "provider_confidence": 0.9,
        },
        "uncertain": {
            "visible_work": "Ali is ...",
            "final_answer": "Y?s",
            "normalized_steps": [],
            "readability": "partial",
            "uncertain_characters": ["e"],
            "provider_confidence": 0.4,
        },
        "blank": _BLANK,
        "unreadable": _UNREADABLE,
    },
}

_DEFAULT_QUESTION = "q1"
_DEFAULT_KEYWORD = "component"


class MockAIProvider:
    """Deterministic fixture responses. Never presented as real AI."""

    name = "mock"
    real_ai = False

    def __init__(self, transcriptions: dict[str, dict[str, dict]] | None = None) -> None:
        self.transcriptions = transcriptions or DEMO_TRANSCRIPTIONS

    def _lookup(self, image_path: str, question_id: str) -> dict:
        """Choose a fixture by question, then by keyword in the crop filename."""
        table = self.transcriptions.get(question_id) or self.transcriptions.get(
            _DEFAULT_QUESTION, {}
        )
        stem = Path(image_path).stem.lower()

        # Longest keyword first so "badcommon" is not shadowed by a substring.
        for keyword in sorted(table, key=len, reverse=True):
            if keyword in stem:
                return table[keyword]

        return table.get(_DEFAULT_KEYWORD) or next(iter(table.values()))

    async def extract_student_work(
        self,
        image_path: str,
        question_context: QuestionContext,
    ) -> ExtractionResult:
        return ExtractionResult.model_validate(
            self._lookup(image_path, question_context.question_id)
        )

    async def classify_difficult_case(
        self,
        extraction: ExtractionResult,
        question_context: QuestionContext,
    ) -> ClassificationResult:
        return ClassificationResult(
            category="NEEDS_TEACHER_REVIEW",
            confidence=0.0,
            explanation="Mock provider does not classify.",
            abstained=True,
        )

    async def generate_remedial_lesson(
        self, lesson_context: LessonContext
    ) -> RemedialLesson:
        return fallback_lesson(lesson_context)

    async def health_check(self) -> AIHealth:
        return AIHealth(
            provider=self.name,
            available=True,
            model="fixtures",
            real_ai=False,
            message="Demo data. No AI model is being used.",
        )


class ManualReviewProvider:
    """Refuses to transcribe; routes everything to a human.

    This is the correct provider when Ollama is unavailable during a real
    lesson. The teacher keeps a working queue and reads the tickets herself,
    rather than being handed invented results.
    """

    name = "manual"
    real_ai = False

    async def extract_student_work(
        self,
        image_path: str,
        question_context: QuestionContext,
    ) -> ExtractionResult:
        return ExtractionResult.model_validate(
            {
                "visible_work": None,
                "final_answer": None,
                "normalized_steps": [],
                "readability": "unreadable",
                "provider_confidence": 0.0,
            }
        )

    async def classify_difficult_case(
        self,
        extraction: ExtractionResult,
        question_context: QuestionContext,
    ) -> ClassificationResult:
        return ClassificationResult(
            category="NEEDS_TEACHER_REVIEW",
            confidence=0.0,
            explanation="Manual review mode: every ticket goes to the teacher.",
            abstained=True,
        )

    async def generate_remedial_lesson(
        self, lesson_context: LessonContext
    ) -> RemedialLesson:
        return fallback_lesson(lesson_context)

    async def health_check(self) -> AIHealth:
        return AIHealth(
            provider=self.name,
            available=True,
            model="none",
            real_ai=False,
            message="Manual review mode. Every ticket is sent to the teacher.",
        )
