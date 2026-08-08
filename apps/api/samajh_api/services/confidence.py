"""Combined confidence: how much the whole pipeline trusts one conclusion.

The model's self-reported confidence is one input among many, and not the
strongest. A vision model will happily report 0.95 on a crop that is too dark
to read, because it is confident about what it *thinks* it saw. Image quality,
whether the rules actually recognised the work, and whether the answer is
consistent with the working are all better evidence.

The combination is multiplicative rather than an average. One bad factor
should sink the result -- an unreadable crop cannot be rescued by a confident
model and a clean rule match, and averaging would let it be.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from samajh_api.ai.schemas import ExtractionResult, Readability
from samajh_api.rules.engine import RuleMatch
from samajh_api.rules.fraction_parser import parse_step

# How much each factor can pull the result down, expressed as the floor it
# contributes when the signal is at its worst.
READABILITY_WEIGHT = {
    Readability.CLEAR: 1.0,
    Readability.PARTIAL: 0.72,
    Readability.UNREADABLE: 0.0,
}


@dataclass
class ConfidenceBreakdown:
    """The factors behind a combined score, kept for teacher-facing honesty."""

    combined: float
    factors: dict[str, float] = field(default_factory=dict)
    reasons: list[str] = field(default_factory=list)

    @property
    def primary_reason(self) -> str | None:
        """The single most useful thing to tell a teacher about the doubt."""
        return self.reasons[0] if self.reasons else None


def _quality_factor(quality: dict | None, reasons: list[str]) -> float:
    """Fold image-quality metrics into a single multiplier.

    Missing metrics are treated as neutral (1.0), not as good: absence of
    measurement is not evidence of quality, but penalising fixture data that
    never had a camera would be wrong too.
    """
    if not quality:
        return 1.0

    factor = 1.0

    blur = quality.get("blur_score")
    if isinstance(blur, (int, float)):
        # Variance of Laplacian: below ~100 is visibly soft for this use.
        if blur < 60:
            factor *= 0.5
            reasons.append("The image is too blurry to be certain.")
        elif blur < 100:
            factor *= 0.85
            reasons.append("The image is slightly soft.")

    brightness = quality.get("brightness_score")
    if isinstance(brightness, (int, float)):
        if brightness < 40:
            factor *= 0.6
            reasons.append("The image is too dark.")
        elif brightness > 225:
            factor *= 0.65
            reasons.append("The image is overexposed.")

    glare = quality.get("glare_score")
    if isinstance(glare, (int, float)) and glare > 0.25:
        factor *= 0.7
        reasons.append("Glare covers part of the writing.")

    if quality.get("crop_incomplete"):
        factor *= 0.55
        reasons.append("The working extends outside the cropped region.")

    return factor


def _consistency_factor(extraction: ExtractionResult, reasons: list[str]) -> float:
    """Penalise a transcription that disagrees with itself.

    If ``visible_work`` ends in ``= 3/4`` but ``final_answer`` says ``2/6``,
    one of them is a misreading and we do not know which.
    """
    work = extraction.visible_work
    answer = extraction.final_answer

    if not work or not answer or "=" not in work:
        return 1.0

    tail = work.rsplit("=", 1)[-1].strip()
    if not tail:
        return 1.0

    if tail.replace(" ", "") == answer.replace(" ", ""):
        return 1.0

    tail_step = parse_step(tail)
    answer_step = parse_step(answer)
    if tail_step and answer_step and tail_step.value == answer_step.value:
        return 1.0

    reasons.append("The final answer does not match the end of the visible working.")
    return 0.55


def calculate(
    extraction: ExtractionResult | None,
    rule_match: RuleMatch,
    *,
    quality: dict | None = None,
    template_confidence: float = 1.0,
    qr_confidence: float = 1.0,
    extraction_failed: bool = False,
    used_repair_retry: bool = False,
) -> ConfidenceBreakdown:
    """Blend every available signal into one score in ``[0, 1]``."""
    reasons: list[str] = []
    factors: dict[str, float] = {}

    if extraction_failed or extraction is None:
        return ConfidenceBreakdown(
            combined=0.0,
            factors={"extraction": 0.0},
            reasons=["The model output was malformed and could not be validated."],
        )

    # --- extraction quality --------------------------------------------
    readability = READABILITY_WEIGHT[extraction.readability]
    factors["readability"] = readability
    if extraction.readability is Readability.UNREADABLE:
        reasons.append("The handwriting could not be read.")
    elif extraction.readability is Readability.PARTIAL:
        reasons.append("Only part of the handwriting was legible.")

    # Each flagged character is a specific admission of doubt. Three or more
    # uncertain characters in a short fraction expression means the reading is
    # mostly guesswork.
    uncertain_count = len(extraction.uncertain_characters)
    uncertain = max(0.4, 1.0 - 0.2 * uncertain_count)
    factors["uncertain_characters"] = uncertain
    if uncertain_count:
        chars = ", ".join(extraction.uncertain_characters[:3])
        reasons.append(f"Uncertain character(s): {chars}.")

    # --- evidence strength ----------------------------------------------
    # `provider_confidence` answers "did I read this correctly?" and the rule
    # confidence answers "does that reading imply this category?". Both are
    # already conservative estimates, so multiplying them double-counts
    # caution: two strong-but-not-perfect signals (0.90 and 0.93) would
    # compound to 0.84 and abstain on an answer nothing is actually wrong
    # with. Weakest-link is the honest reading -- a conclusion is exactly as
    # good as the shakiest step in the chain, not worse.
    rule_strength = rule_match.confidence if rule_match.matched else 0.0
    if not rule_match.matched and rule_match.uncertainty_reason:
        reasons.append(rule_match.uncertainty_reason)

    factors["evidence"] = min(extraction.provider_confidence, rule_strength)

    # --- consistency ----------------------------------------------------
    factors["consistency"] = _consistency_factor(extraction, reasons)

    # --- pipeline provenance -------------------------------------------
    factors["template"] = template_confidence
    factors["qr"] = qr_confidence
    if template_confidence < 1.0:
        reasons.append("The ticket template could not be identified confidently.")
    if qr_confidence < 1.0:
        reasons.append("The QR code could not be read.")

    if used_repair_retry:
        # The model needed a second attempt to produce valid JSON. That is a
        # recovered failure, not a clean read.
        factors["repair_retry"] = 0.85
        reasons.append("The model needed a second attempt to answer correctly.")

    factors["image_quality"] = _quality_factor(quality, reasons)

    combined = 1.0
    for value in factors.values():
        combined *= value

    return ConfidenceBreakdown(
        combined=round(min(1.0, max(0.0, combined)), 4),
        factors=factors,
        reasons=reasons,
    )


def meets_threshold(score: float, threshold: float) -> bool:
    """Whether a score clears the abstention bar."""
    return score >= threshold
