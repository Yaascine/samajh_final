"""The stable vocabulary of misconceptions Samajh can report.

Machine IDs are permanent. They appear in the database, in CSV exports handed
to EMIS, and in teacher override history, so renaming one silently rewrites
history. Labels and explanations may be edited freely; identifiers may not.

Every category carries an Urdu label because the teacher-facing surface must
work in Urdu, and a category with no Urdu name is a category the intended user
cannot read.
"""

from __future__ import annotations

from enum import Enum

from pydantic import BaseModel


class Category(str, Enum):
    """Outcome assigned to one question on one ticket."""

    CORRECT = "CORRECT"
    ADDED_NUMERATORS_AND_DENOMINATORS = "ADDED_NUMERATORS_AND_DENOMINATORS"
    CHANGED_DENOMINATOR_NOT_NUMERATOR = "CHANGED_DENOMINATOR_NOT_NUMERATOR"
    INCORRECT_COMMON_DENOMINATOR = "INCORRECT_COMMON_DENOMINATOR"
    CORRECT_METHOD_ARITHMETIC_ERROR = "CORRECT_METHOD_ARITHMETIC_ERROR"
    CORRECT_ANSWER_NO_VISIBLE_WORK = "CORRECT_ANSWER_NO_VISIBLE_WORK"
    BLANK = "BLANK"
    UNREADABLE = "UNREADABLE"
    NEEDS_TEACHER_REVIEW = "NEEDS_TEACHER_REVIEW"


class CategoryInfo(BaseModel):
    """Everything the UI and the lesson generator need about a category."""

    id: Category
    label_en: str
    label_ur: str
    explanation_en: str
    remedial_focus_en: str
    example: str | None = None
    # True when this outcome represents a genuine conceptual error, as opposed
    # to a correct answer or a state of not-knowing (blank/unreadable/review).
    is_misconception: bool = False
    # True when the outcome reflects the *system's* uncertainty rather than
    # anything about the student. These never enter radar percentages.
    is_unresolved: bool = False


CATEGORIES: dict[Category, CategoryInfo] = {
    Category.CORRECT: CategoryInfo(
        id=Category.CORRECT,
        label_en="Correct",
        label_ur="درست",
        explanation_en=(
            "The student converted to a common denominator and added correctly, "
            "showing their working."
        ),
        remedial_focus_en="No reteaching needed. Consider an extension task.",
        example="1/2 + 1/4 = 2/4 + 1/4 = 3/4",
        is_misconception=False,
    ),
    Category.ADDED_NUMERATORS_AND_DENOMINATORS: CategoryInfo(
        id=Category.ADDED_NUMERATORS_AND_DENOMINATORS,
        label_en="Added numerators and denominators",
        label_ur="شمار کنندہ اور مخرج دونوں جمع کر دیے",
        explanation_en=(
            "The student treated the fraction as two separate numbers and added "
            "top-to-top and bottom-to-bottom. This is the most common "
            "misconception in this topic."
        ),
        remedial_focus_en=(
            "The denominator names the size of the pieces, not a quantity. "
            "Pieces of different sizes cannot be added until they are made "
            "equal."
        ),
        example="1/2 + 1/4 = 2/6",
        is_misconception=True,
    ),
    Category.CHANGED_DENOMINATOR_NOT_NUMERATOR: CategoryInfo(
        id=Category.CHANGED_DENOMINATOR_NOT_NUMERATOR,
        label_en="Changed the denominator but not the numerator",
        label_ur="مخرج بدلا مگر شمار کنندہ نہیں",
        explanation_en=(
            "The student found a common denominator but did not scale the "
            "numerator by the same factor, so the fraction's value changed."
        ),
        remedial_focus_en=(
            "Multiplying top and bottom by the same number keeps the value the "
            "same. Show 1/2 and 2/4 as the same shaded area."
        ),
        example="1/2 + 1/4 = 1/4 + 1/4 = 2/4",
        is_misconception=True,
    ),
    Category.INCORRECT_COMMON_DENOMINATOR: CategoryInfo(
        id=Category.INCORRECT_COMMON_DENOMINATOR,
        label_en="Used an incorrect common denominator",
        label_ur="غلط مشترک مخرج استعمال کیا",
        explanation_en=(
            "The student attempted to find a common denominator but chose one "
            "that is not a common multiple of both denominators."
        ),
        remedial_focus_en=(
            "Practise finding a number both denominators divide into. Listing "
            "multiples of each is enough at this level."
        ),
        example="1/2 + 1/4 = 1/6 + 1/6",
        is_misconception=True,
    ),
    Category.CORRECT_METHOD_ARITHMETIC_ERROR: CategoryInfo(
        id=Category.CORRECT_METHOD_ARITHMETIC_ERROR,
        label_en="Correct method, arithmetic slip",
        label_ur="طریقہ درست، حساب میں غلطی",
        explanation_en=(
            "The student converted to a common denominator correctly, then made "
            "a computation or simplification mistake. The concept is understood."
        ),
        remedial_focus_en=(
            "Not a conceptual gap. Encourage checking the final addition; do not "
            "reteach the method."
        ),
        example="1/2 + 1/4 = 2/4 + 1/4 = 4/4",
        is_misconception=True,
    ),
    Category.CORRECT_ANSWER_NO_VISIBLE_WORK: CategoryInfo(
        id=Category.CORRECT_ANSWER_NO_VISIBLE_WORK,
        label_en="Correct answer, no working shown",
        label_ur="جواب درست، کام نہیں دکھایا",
        explanation_en=(
            "The final answer is right but no working is visible, so it is not "
            "possible to tell whether the method is understood."
        ),
        remedial_focus_en=(
            "Ask this student to explain their method aloud before assuming "
            "mastery."
        ),
        example="1/2 + 1/4 = 3/4",
        is_misconception=False,
    ),
    Category.BLANK: CategoryInfo(
        id=Category.BLANK,
        label_en="Left blank",
        label_ur="خالی چھوڑا",
        explanation_en="The student wrote nothing in this region.",
        remedial_focus_en=(
            "A blank may mean confusion or may mean time ran out. Ask before "
            "assuming."
        ),
        is_misconception=False,
    ),
    Category.UNREADABLE: CategoryInfo(
        id=Category.UNREADABLE,
        label_en="Could not be read",
        label_ur="پڑھا نہیں جا سکا",
        explanation_en=(
            "Something is written but neither the system nor a reviewer could "
            "read it with confidence."
        ),
        remedial_focus_en="Read this ticket on paper.",
        is_misconception=False,
        is_unresolved=True,
    ),
    Category.NEEDS_TEACHER_REVIEW: CategoryInfo(
        id=Category.NEEDS_TEACHER_REVIEW,
        label_en="Needs teacher review",
        label_ur="استاد کی جانچ درکار",
        explanation_en=(
            "The system was not confident enough to categorise this answer and "
            "has deliberately abstained rather than guessing."
        ),
        remedial_focus_en="Open the evidence and decide.",
        is_misconception=False,
        is_unresolved=True,
    ),
}


def info(category: Category) -> CategoryInfo:
    """Look up the display metadata for a category."""
    return CATEGORIES[category]


#: Categories that must never be counted in radar percentages, because they
#: describe the system's uncertainty rather than a student's understanding.
UNRESOLVED = frozenset(c for c, i in CATEGORIES.items() if i.is_unresolved)

#: Categories that represent a genuine conceptual error worth reteaching.
MISCONCEPTIONS = frozenset(c for c, i in CATEGORIES.items() if i.is_misconception)
