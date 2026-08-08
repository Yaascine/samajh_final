"""Prompt construction for the local vision model.

Two rules govern every prompt here:

1. The model transcribes; it never grades. Classification belongs to the
   deterministic rule engine, which is auditable and testable in a way a
   language model is not.
2. The model is never invited to tidy up a student's mistake. "Read what is
   written" and "write the correct answer" produce very different transcripts
   of ``1/2 + 1/4 = 2/6``, and only the first one is evidence.
"""

from __future__ import annotations

from samajh_api.ai.base import LessonContext, QuestionContext

EXTRACTION_SYSTEM_PROMPT = (
    "You are a careful transcription assistant for a Pakistani primary-school "
    "teacher. You read cropped photographs of handwritten Grade 5 mathematics "
    "work and report exactly what is written. You never solve, correct, "
    "complete or improve a student's work. You reply only with one JSON object."
)


def build_extraction_prompt(context: QuestionContext) -> str:
    """Compose the user-turn instruction for one evidence crop."""
    lines = [
        "You are reading one cropped region from a Grade 5 handwritten",
        "fraction exit ticket.",
        "",
        "Printed question:",
        context.printed_question.strip(),
        "",
        "Transcribe only what is visibly written by the student.",
        "Do not solve the question for the student.",
        "Do not correct the student's work.",
        "Do not invent missing symbols.",
        "When a character is uncertain, include it in uncertain_characters.",
        "The final_answer is the expression after the final equals sign.",
    ]

    if context.expects_working:
        lines.append(
            "Record each visible working step as a separate entry in "
            "normalized_steps, in the order written."
        )
    else:
        lines.append(
            "If no working is shown, leave normalized_steps empty rather than "
            "reconstructing it."
        )

    lines += [
        "Write fractions as numerator/denominator, for example 3/4.",
        "If the region is empty, set visible_work and final_answer to null "
        "and readability to unreadable.",
        "If the handwriting cannot be read with confidence, set readability "
        "to unreadable rather than guessing.",
    ]

    if context.guidance:
        lines += ["", context.guidance.strip()]

    lines += ["", "Return only the required JSON object."]
    return "\n".join(lines)


REPAIR_PROMPT = (
    "Your previous reply was not a single valid JSON object matching the "
    "required schema. Reply again with only the JSON object, no explanation, "
    "no Markdown fences, and no additional text. Do not change what you read "
    "in the image."
)


LESSON_SYSTEM_PROMPT = (
    "You are an experienced Pakistani primary-school mathematics teacher "
    "trainer. You write short, practical, classroom-ready remedial plans for "
    "Grade 5 teachers in the requested language. You reply only with one JSON object."
)


def build_lesson_prompt(context: LessonContext) -> str:
    """Compose the instruction for a five-minute reteach plan."""
    share_percent = round(context.main_misconception_share * 100)

    lines = [
        f"Write a five-minute remedial lesson plan in {'Urdu' if context.language == 'ur' else 'English'} for a Grade 5",
        "mathematics class in Pakistan.",
        "",
        f"Topic: {context.topic}",
        f"Main misconception: {context.main_misconception_label_en}",
        f"Affected students: {share_percent}% of {context.total_students}.",
    ]

    if context.secondary_misconceptions:
        lines.append(
            "Other misconceptions seen: "
            + ", ".join(context.secondary_misconceptions)
        )

    if context.example_student_work:
        lines += [
            "",
            "Actual student work observed in this class:",
            *(f"  - {work}" for work in context.example_student_work[:5]),
        ]

    lines += [
        "",
        "The plan must contain exactly:",
        "  1. one short explanation of the concept,",
        "  2. one visual or real-world analogy familiar in Pakistan,",
        "  3. one worked board example,",
        "  4. two questions to ask the students,",
        "  5. one final check question with its expected answer.",
        "",
        "Set language to the requested two-letter code. Write every text field,",
        "including fields whose legacy name ends in *_urdu, in the requested language.",
        "Keep board_example as",
        "mathematical notation, for example 1/2 + 1/4 = 2/4 + 1/4 = 3/4.",
        "The sections must total approximately 300 seconds.",
        "Be concise and practical. Do not write an essay.",
        "",
        "Return only the required JSON object.",
    ]
    return "\n".join(lines)
