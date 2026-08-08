"""Deterministic Urdu remedial plans, used when no model is available.

These are written by hand, not generated. When Ollama is down mid-demo or
mid-lesson, the teacher still gets something usable -- but it is always
flagged ``is_fallback=True`` and the UI labels it as a prepared plan rather
than letting it pass as model output.

Durations total 300 seconds exactly.
"""

from __future__ import annotations

from samajh_api.ai.base import LessonContext, LessonSection, RemedialLesson
from samajh_api.domain.categories import Category

TOPIC_UR = "مختلف مخرج والی کسور کا جمع"


def _sections(explain: str, practice: str) -> list[LessonSection]:
    """The same five-minute shape for every plan: explain, model, check."""
    return [
        LessonSection(
            title_urdu="تعارف اور غلطی کی نشاندہی",
            duration_seconds=60,
            instructions_urdu=explain,
        ),
        LessonSection(
            title_urdu="بورڈ پر مثال",
            duration_seconds=120,
            instructions_urdu=practice,
        ),
        LessonSection(
            title_urdu="طلبہ سے سوالات",
            duration_seconds=90,
            instructions_urdu=(
                "دو سوال پوچھیں اور طلبہ کے جواب سنیں۔ جو طلبہ اب بھی مخرج جمع "
                "کر رہے ہوں، ان کے ساتھ دوبارہ ایک مثال حل کریں۔"
            ),
        ),
        LessonSection(
            title_urdu="آخری جانچ",
            duration_seconds=30,
            instructions_urdu=(
                "آخری سوال بورڈ پر لکھیں۔ طلبہ اپنی کاپی میں جواب لکھیں اور "
                "آپ چند کاپیاں دیکھ لیں۔"
            ),
        ),
    ]


_PLANS: dict[Category, RemedialLesson] = {
    Category.ADDED_NUMERATORS_AND_DENOMINATORS: RemedialLesson(
        topic=TOPIC_UR,
        main_misconception=Category.ADDED_NUMERATORS_AND_DENOMINATORS.value,
        learning_objective_urdu=(
            "طلبہ سمجھیں گے کہ مخرج حصے کی جسامت بتاتا ہے، اس لیے غیر مساوی "
            "حصوں کو براہِ راست جمع نہیں کیا جا سکتا۔"
        ),
        teacher_explanation_urdu=(
            "مخرج یہ بتاتا ہے کہ پوری چیز کتنے برابر حصوں میں تقسیم ہوئی ہے۔ "
            "جب ہم 1/2 اور 1/4 جمع کرتے ہیں تو حصوں کی جسامت مختلف ہے۔ پہلے "
            "دونوں کو ایک ہی جسامت کے حصوں میں بدلنا ضروری ہے۔ مخرج کو جمع "
            "کرنا غلط ہے کیونکہ اس سے حصے کی جسامت بدل جاتی ہے۔"
        ),
        board_example="1/2 + 1/4 = 2/4 + 1/4 = 3/4",
        analogy_urdu=(
            "ایک روٹی کو دو برابر ٹکڑوں میں کاٹیں اور دوسری روٹی کو چار "
            "برابر ٹکڑوں میں۔ آدھی روٹی اور چوتھائی روٹی کو ملانے کے لیے "
            "پہلے آدھی روٹی کو دو چوتھائیوں میں کاٹنا ہو گا۔ تب ہی ہم گن "
            "سکتے ہیں: دو چوتھائی اور ایک چوتھائی، یعنی تین چوتھائی۔"
        ),
        questions_to_ask_urdu=[
            "اگر ہم 1/2 اور 1/4 کو جمع کر کے 2/6 لکھیں تو کیا جواب آدھے سے "
            "بڑا ہوا یا چھوٹا؟ کیا یہ درست ہو سکتا ہے؟",
            "1/2 کو چوتھائیوں میں لکھیں تو کتنی چوتھائیاں بنیں گی؟",
        ],
        final_check_question="1/3 + 1/6 = ?",
        expected_answer="1/2 (یعنی 2/6 + 1/6 = 3/6)",
        sections=_sections(
            explain=(
                "بورڈ پر لکھیں: 1/2 + 1/4 = 2/6۔ طلبہ سے پوچھیں کہ کیا یہ جواب "
                "آدھے سے بڑا ہے یا چھوٹا؟ 2/6 آدھے سے چھوٹا ہے، حالانکہ ہم نے "
                "آدھے میں کچھ اور جمع کیا تھا۔ یہی اس غلطی کی پہچان ہے۔"
            ),
            practice=(
                "روٹی یا کاغذ کے ٹکڑوں سے دکھائیں کہ 1/2 برابر ہے 2/4 کے۔ "
                "پھر بورڈ پر مکمل حل لکھیں: 1/2 + 1/4 = 2/4 + 1/4 = 3/4۔ "
                "زور دیں کہ مخرج ایک جیسا کرنے کے بعد صرف شمار کنندہ جمع ہوتا ہے۔"
            ),
        ),
        is_fallback=True,
    ),
    Category.CHANGED_DENOMINATOR_NOT_NUMERATOR: RemedialLesson(
        topic=TOPIC_UR,
        main_misconception=Category.CHANGED_DENOMINATOR_NOT_NUMERATOR.value,
        learning_objective_urdu=(
            "طلبہ سمجھیں گے کہ کسر کی قیمت برقرار رکھنے کے لیے شمار کنندہ اور "
            "مخرج دونوں کو ایک ہی عدد سے ضرب دینا ضروری ہے۔"
        ),
        teacher_explanation_urdu=(
            "جب ہم مخرج بدلتے ہیں تو کسر کی قیمت وہی رہنی چاہیے۔ 1/2 کو "
            "چوتھائیوں میں بدلنے کے لیے مخرج کو 2 سے ضرب دی، تو شمار کنندہ کو "
            "بھی 2 سے ضرب دینی ہو گی۔ صرف مخرج بدلنے سے کسر چھوٹی ہو جاتی ہے۔"
        ),
        board_example="1/2 = (1×2)/(2×2) = 2/4",
        analogy_urdu=(
            "اگر آپ روٹی کے ہر ٹکڑے کو دو حصوں میں کاٹیں تو ٹکڑوں کی تعداد "
            "بھی دگنی ہو جاتی ہے۔ کاٹنے سے روٹی کم نہیں ہوتی، صرف ٹکڑے "
            "چھوٹے اور زیادہ ہو جاتے ہیں۔"
        ),
        questions_to_ask_urdu=[
            "1/2 اور 1/4 میں سے کون سا بڑا ہے؟ تو کیا 1/2 کو 1/4 لکھنا درست ہے؟",
            "اگر مخرج کو 2 سے ضرب دیں تو شمار کنندہ کے ساتھ کیا کرنا ہو گا؟",
        ],
        final_check_question="1/3 کو نویں حصوں میں لکھیں: 1/3 = ?/9",
        expected_answer="3/9",
        sections=_sections(
            explain=(
                "بورڈ پر لکھیں: 1/2 = 1/4۔ طلبہ سے پوچھیں کیا یہ درست ہے؟ "
                "دکھائیں کہ آدھا اور چوتھائی برابر نہیں ہو سکتے۔"
            ),
            practice=(
                "بورڈ پر لکھیں: 1/2 = (1×2)/(2×2) = 2/4۔ کاغذ کے دو برابر "
                "ٹکڑوں پر دکھائیں کہ 1/2 اور 2/4 ایک ہی جگہ گھیرتے ہیں۔"
            ),
        ),
        is_fallback=True,
    ),
    Category.INCORRECT_COMMON_DENOMINATOR: RemedialLesson(
        topic=TOPIC_UR,
        main_misconception=Category.INCORRECT_COMMON_DENOMINATOR.value,
        learning_objective_urdu=(
            "طلبہ ایسا مشترک مخرج تلاش کرنا سیکھیں گے جس پر دونوں مخرج پورے "
            "تقسیم ہوں۔"
        ),
        teacher_explanation_urdu=(
            "مشترک مخرج وہ عدد ہے جس پر دونوں مخرج پورے پورے تقسیم ہو جائیں۔ "
            "2 اور 4 کے لیے 4 درست ہے کیونکہ 2 اور 4 دونوں 4 پر تقسیم ہوتے "
            "ہیں۔ 6 درست نہیں کیونکہ 4، 6 پر پورا تقسیم نہیں ہوتا۔"
        ),
        board_example="2 کے پہاڑے: 2, 4, 6, 8 — 4 کے پہاڑے: 4, 8 — مشترک: 4",
        analogy_urdu=(
            "جیسے دو دوست الگ الگ لمبائی کے قدم اٹھاتے ہیں، مشترک مخرج وہ "
            "جگہ ہے جہاں دونوں کے قدم ایک ساتھ پہنچتے ہیں۔"
        ),
        questions_to_ask_urdu=[
            "2 کے پہاڑے بولیں۔ اب 4 کے پہاڑے بولیں۔ کون سا عدد دونوں میں آیا؟",
            "کیا 6 پر 4 پورا تقسیم ہوتا ہے؟",
        ],
        final_check_question="1/3 اور 1/4 کے لیے مشترک مخرج کیا ہو گا؟",
        expected_answer="12",
        sections=_sections(
            explain=(
                "بورڈ پر 2 اور 4 کے پہاڑے لکھیں اور مشترک عدد پر دائرہ لگائیں۔"
            ),
            practice=(
                "بورڈ پر مکمل حل لکھیں: 1/2 + 1/4 = 2/4 + 1/4 = 3/4۔ "
                "ہر قدم پر پوچھیں کہ مخرج کیوں 4 چنا گیا۔"
            ),
        ),
        is_fallback=True,
    ),
    Category.CORRECT_METHOD_ARITHMETIC_ERROR: RemedialLesson(
        topic=TOPIC_UR,
        main_misconception=Category.CORRECT_METHOD_ARITHMETIC_ERROR.value,
        learning_objective_urdu=(
            "طلبہ اپنے درست طریقے کو برقرار رکھتے ہوئے آخری جمع کی جانچ کرنا "
            "سیکھیں گے۔"
        ),
        teacher_explanation_urdu=(
            "ان طلبہ کا طریقہ درست ہے — انہوں نے مخرج ٹھیک کیا۔ غلطی صرف "
            "آخری جمع میں ہوئی۔ تصور دوبارہ نہ پڑھائیں؛ صرف جواب جانچنے کی "
            "عادت ڈالیں۔"
        ),
        board_example="1/2 + 1/4 = 2/4 + 1/4 = 3/4 (نہ کہ 4/4)",
        analogy_urdu=(
            "جیسے صحیح راستے پر چلتے ہوئے آخری موڑ پر جلدی میں غلط مڑ جانا۔ "
            "راستہ ٹھیک تھا، بس آخر میں دھیان کی ضرورت تھی۔"
        ),
        questions_to_ask_urdu=[
            "2/4 اور 1/4 جمع کریں تو کتنی چوتھائیاں بنیں؟",
            "کیا جواب 1 سے بڑا ہو سکتا ہے جب ہم آدھے میں چوتھائی جمع کریں؟",
        ],
        final_check_question="2/5 + 1/5 = ?",
        expected_answer="3/5",
        sections=_sections(
            explain=(
                "طلبہ کی تعریف کریں کہ مخرج درست کیا۔ پھر صرف آخری جمع پر "
                "توجہ دلائیں۔"
            ),
            practice=(
                "بورڈ پر 2/4 + 1/4 لکھیں اور انگلیوں پر چوتھائیاں گنیں: "
                "دو اور ایک، تین چوتھائیاں۔"
            ),
        ),
        is_fallback=True,
    ),
}


def fallback_lesson(context: LessonContext) -> RemedialLesson:
    """Return a prepared plan for the given misconception.

    Falls back to the component-addition plan for any category without its own
    written plan: it is the dominant misconception in this topic, so it is the
    least-wrong default. The result is still flagged as a fallback.
    """
    if context.language == "en":
        return _english_fallback(context)

    try:
        category = Category(context.main_misconception)
    except ValueError:
        category = Category.ADDED_NUMERATORS_AND_DENOMINATORS

    plan = _PLANS.get(category) or _PLANS[Category.ADDED_NUMERATORS_AND_DENOMINATORS]
    return plan.model_copy(deep=True)


def _english_fallback(context: LessonContext) -> RemedialLesson:
    """Deterministic English companion to the hand-written Urdu plans."""
    label = context.main_misconception_label_en
    return RemedialLesson(
        language="en",
        topic=context.topic,
        main_misconception=context.main_misconception,
        learning_objective_urdu=(
            "Students will explain why unlike fractions need equal-sized parts "
            "before their numerators can be combined."
        ),
        teacher_explanation_urdu=(
            f"The confirmed class evidence points to: {label}. A denominator names "
            "the size of each part. Convert both fractions to equal-sized parts "
            "first, then add only the numerators."
        ),
        board_example="1/2 + 1/4 = 2/4 + 1/4 = 3/4",
        analogy_urdu=(
            "Compare half a roti with one quarter of a roti. Cut the half into two "
            "quarters; now the pieces have the same size and can be counted."
        ),
        questions_to_ask_urdu=[
            "Why can we not count halves and quarters as if they are the same size?",
            "How many quarters are equal to one half?",
        ],
        final_check_question="1/3 + 1/6 = ?",
        expected_answer="1/2, because 1/3 = 2/6 and 2/6 + 1/6 = 3/6",
        sections=[
            LessonSection(
                title_urdu="Identify the error",
                duration_seconds=60,
                instructions_urdu="Show the common error and ask whether the answer is reasonable.",
            ),
            LessonSection(
                title_urdu="Explain and model",
                duration_seconds=120,
                instructions_urdu="Use the roti analogy and solve the board example step by step.",
            ),
            LessonSection(
                title_urdu="Ask two questions",
                duration_seconds=90,
                instructions_urdu="Ask both questions and listen for equal-sized-parts reasoning.",
            ),
            LessonSection(
                title_urdu="Final check",
                duration_seconds=30,
                instructions_urdu="Students answer independently; inspect several responses.",
            ),
        ],
        is_fallback=True,
    )


def has_written_plan(category: Category) -> bool:
    """Whether a hand-written plan exists for this category."""
    return category in _PLANS
