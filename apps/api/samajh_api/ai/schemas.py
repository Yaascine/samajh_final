"""Pydantic contracts for everything the AI provider is allowed to return.

These models are the trust boundary. Anything the vision model emits must
survive validation here before it can influence a teacher-facing conclusion.
Validators normalise obvious formatting variation (case, percent-scaled
confidence, ``null`` in place of an empty list) but never invent content: a
missing ``final_answer`` stays missing so the pipeline can abstain.
"""

from __future__ import annotations

from enum import Enum
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, PrivateAttr, field_validator


class Readability(str, Enum):
    """How legible the student's handwriting was in this crop."""

    CLEAR = "clear"
    PARTIAL = "partial"
    UNREADABLE = "unreadable"


def _blank_to_none(value: Any) -> Any:
    """Treat empty / placeholder strings as absent rather than as an answer."""
    if isinstance(value, str):
        stripped = value.strip()
        if stripped == "" or stripped.lower() in {"null", "none", "n/a"}:
            return None
        return stripped
    return value


class ExtractionResult(BaseModel):
    """Transcription of one cropped evidence region.

    This is deliberately a *transcription* contract, not a grading contract.
    The model is asked what it can see, never whether the student is right --
    classification is the rule engine's job (see ``samajh_api.rules``).
    """

    model_config = ConfigDict(extra="ignore")

    visible_work: str | None = Field(
        default=None,
        description="Everything legibly written in the crop, as written.",
    )
    final_answer: str | None = Field(
        default=None,
        description="The expression after the final equals sign, if present.",
    )
    normalized_steps: list[str] = Field(
        default_factory=list,
        description="Each visible working step as a separate string.",
    )
    # Deliberately has no default. If the model never states legibility, the
    # payload is not an extraction -- it is noise that happens to be JSON.
    # Defaulting here would let an unrelated object validate as a confident
    # "unreadable" result, hiding the failure and suppressing the repair retry.
    readability: Readability = Field(
        description="Legibility of the handwriting in this crop.",
    )
    uncertain_characters: list[str] = Field(
        default_factory=list,
        description="Characters the model could not read with confidence.",
    )
    provider_confidence: float = Field(
        default=0.0,
        ge=0.0,
        le=1.0,
        description="The model's own confidence in this transcription.",
    )

    # Transport provenance is assigned by the provider after validation.  It
    # is deliberately private so it can influence confidence/audit metadata
    # without becoming part of the model-controlled JSON contract.
    _used_repair_retry: bool = PrivateAttr(default=False)
    _response_source: str = PrivateAttr(default="none")

    _normalise_text = field_validator("visible_work", "final_answer", mode="before")(
        _blank_to_none
    )

    @field_validator("normalized_steps", "uncertain_characters", mode="before")
    @classmethod
    def _coerce_string_list(cls, value: Any) -> Any:
        """Accept ``null`` or a bare string where a list of strings is required."""
        if value is None:
            return []
        if isinstance(value, str):
            return [value] if value.strip() else []
        if isinstance(value, list):
            return [str(item).strip() for item in value if str(item).strip()]
        return value

    @field_validator("readability", mode="before")
    @classmethod
    def _normalise_readability(cls, value: Any) -> Any:
        """Fold case and whitespace variation onto the enum.

        An unrecognised value is passed through untouched so validation fails
        loudly -- we would rather abstain than silently map an unknown label
        onto ``clear``.
        """
        if isinstance(value, str):
            return value.strip().lower().replace("-", "_").replace(" ", "_")
        return value

    @field_validator("provider_confidence", mode="before")
    @classmethod
    def _normalise_confidence(cls, value: Any) -> Any:
        """Rescale a percentage-style confidence onto the 0..1 range.

        Models frequently answer ``85`` when asked for a 0..1 confidence.
        Reading that as "clamped to 1.0" would overstate certainty, which is
        exactly the failure mode this product must avoid.
        """
        if value is None:
            return 0.0
        if isinstance(value, str):
            cleaned = value.strip().rstrip("%")
            try:
                value = float(cleaned)
            except ValueError:
                return value
        if isinstance(value, (int, float)):
            numeric = float(value)
            if 1.0 < numeric <= 100.0:
                return numeric / 100.0
            return numeric
        return value

    def has_usable_transcription(self) -> bool:
        """True when there is something a rule engine could actually parse."""
        return self.readability is not Readability.UNREADABLE and bool(
            self.visible_work or self.final_answer
        )


# JSON Schema handed to Ollama's `format` parameter to constrain decoding.
# Kept as an explicit literal rather than generated from the model: Ollama's
# structured-output support does not accept every construct Pydantic emits
# (notably `$defs` indirection for enums), and a constrained decoder failing
# open is worse than a slightly duplicated schema.
EXTRACTION_JSON_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "visible_work": {"type": ["string", "null"]},
        "final_answer": {"type": ["string", "null"]},
        "normalized_steps": {"type": "array", "items": {"type": "string"}},
        "readability": {"type": "string", "enum": ["clear", "partial", "unreadable"]},
        "uncertain_characters": {"type": "array", "items": {"type": "string"}},
        "provider_confidence": {"type": "number"},
    },
    "required": [
        "visible_work",
        "final_answer",
        "normalized_steps",
        "readability",
        "uncertain_characters",
        "provider_confidence",
    ],
}


class AIHealth(BaseModel):
    """Result of probing the configured provider, surfaced at ``/health/ai``."""

    provider: str
    available: bool
    model: str
    real_ai: bool
    message: str
    last_latency_ms: int | None = None
    last_error: str | None = None
