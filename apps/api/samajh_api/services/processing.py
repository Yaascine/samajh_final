"""Turning one ticket into evidence-backed conclusions.

All of the ordering that matters lives here so routes stay thin:

    transcribe -> classify deterministically -> score confidence -> persist

Every failure mode converges on the same destination: a stored result marked
``NEEDS_TEACHER_REVIEW`` with a reason a teacher can read. A provider timeout,
malformed JSON, an unparseable transcription and a low-confidence read are all
different causes, but none of them may produce a guess.
"""

from __future__ import annotations

import time
from dataclasses import dataclass
from datetime import datetime, timezone

from sqlalchemy import update
from sqlmodel import Session, select

from samajh_api.ai.base import AIProvider
from samajh_api.ai.ollama_provider import ProviderError
from samajh_api.ai.schemas import AIHealth, ExtractionResult, Readability
from samajh_api.core.config import Settings
from samajh_api.domain import topics
from samajh_api.domain.categories import UNRESOLVED, Category
from samajh_api.models.entities import (
    ProcessingEvent,
    ProcessingStatus,
    QuestionResult,
    ResultStatus,
    Ticket,
)
from samajh_api.rules.engine import RuleMatch, classify, classify_judgement
from samajh_api.services import confidence as confidence_service
from samajh_api.services.evidence import (
    EvidencePreparationError,
    PreparedEvidence,
    prepare_question_evidence,
)


class TicketProcessingError(RuntimeError):
    """Safe service error returned by the explicit processing endpoint."""

    def __init__(self, code: str, safe_message: str, *, http_status: int = 409):
        super().__init__(safe_message)
        self.code = code
        self.safe_message = safe_message
        self.http_status = http_status


@dataclass
class ProcessingMetrics:
    queue_wait_ms: float
    image_preparation_ms: float = 0.0
    ollama_latency_ms: float = 0.0
    rule_engine_latency_ms: float = 0.0
    total_ticket_ms: float = 0.0

    def as_dict(self) -> dict[str, float]:
        return {
            "queue_wait_ms": round(self.queue_wait_ms, 3),
            "image_preparation_ms": round(self.image_preparation_ms, 3),
            "ollama_latency_ms": round(self.ollama_latency_ms, 3),
            "rule_engine_latency_ms": round(self.rule_engine_latency_ms, 3),
            "total_ticket_ms": round(self.total_ticket_ms, 3),
        }


def _record_event(
    db: Session,
    ticket_id: int | None,
    stage: str,
    status: str,
    message: str | None = None,
    metadata: dict | None = None,
) -> None:
    """Append to the processing trace."""
    db.add(
        ProcessingEvent(
            ticket_id=ticket_id,
            stage=stage,
            status=status,
            message=message,
            metadata_json=metadata or {},
        )
    )


async def process_question(
    db: Session,
    provider: AIProvider,
    ticket: Ticket,
    definition: topics.QuestionDefinition,
    *,
    threshold: float,
    evidence_crop_path: str | None = None,
    quality: dict | None = None,
) -> QuestionResult:
    """Transcribe, classify and score one question on one ticket."""
    extraction: ExtractionResult | None = None
    extraction_failed = False
    failure_note: str | None = None

    if evidence_crop_path:
        try:
            extraction = await provider.extract_student_work(
                evidence_crop_path, definition.to_context()
            )
        except ProviderError as exc:
            # The provider already retried once internally. A second failure
            # is a genuine "we do not know", not something to paper over.
            extraction_failed = True
            failure_note = str(exc)
            _record_event(
                db,
                ticket.id,
                "extract",
                "failed",
                failure_note,
                {"question_id": definition.question_id},
            )
    else:
        extraction_failed = True
        failure_note = "No evidence crop was available for this question."

    if extraction is not None:
        wrote_nothing = not (extraction.visible_work or extraction.final_answer)
        # Illegible: nothing transcribed, but the model flagged characters it
        # could not read -- something *was* written.
        unreadable = extraction.readability is Readability.UNREADABLE and bool(
            extraction.visible_work
            or extraction.final_answer
            or extraction.uncertain_characters
        )
        # Blank: nothing transcribed and nothing flagged as doubtful.
        blank = wrote_nothing and not extraction.uncertain_characters

        if definition.is_judgement:
            rule_match = classify_judgement(
                definition.spec,
                extraction.final_answer,
                extraction.visible_work,
                claimed_answer=definition.claimed_answer,
                is_blank=blank,
                is_unreadable=unreadable,
            )
        else:
            rule_match = classify(
                definition.spec,
                extraction.visible_work,
                extraction.final_answer,
                is_unreadable=unreadable,
                is_blank=blank,
            )
    else:
        rule_match = classify(definition.spec, None, None, is_unreadable=True)

    breakdown = confidence_service.calculate(
        extraction,
        rule_match,
        quality=quality,
        extraction_failed=extraction_failed,
        used_repair_retry=bool(extraction and extraction._used_repair_retry),
    )

    category = rule_match.category
    uncertainty = rule_match.uncertainty_reason or breakdown.primary_reason

    # BLANK and UNREADABLE are conclusions in their own right -- the system is
    # certain the region was empty or illegible -- so they are not subject to
    # the confidence threshold. Everything else is.
    is_definitive_nonanswer = category in (Category.BLANK, Category.UNREADABLE)

    if extraction_failed:
        category = Category.NEEDS_TEACHER_REVIEW
        uncertainty = failure_note or "Extraction failed."
    elif not is_definitive_nonanswer and not confidence_service.meets_threshold(
        breakdown.combined, threshold
    ):
        category = Category.NEEDS_TEACHER_REVIEW
        uncertainty = uncertainty or (
            f"Combined confidence {breakdown.combined:.2f} is below the "
            f"{threshold:.2f} threshold."
        )

    status = (
        ResultStatus.NEEDS_REVIEW if category in UNRESOLVED else ResultStatus.CONFIRMED
    )

    result = QuestionResult(
        ticket_id=ticket.id,
        question_id=definition.question_id,
        evidence_crop_path=evidence_crop_path,
        visible_work=extraction.visible_work if extraction else None,
        final_answer=extraction.final_answer if extraction else None,
        normalized_steps_json=list(extraction.normalized_steps) if extraction else [],
        readability=extraction.readability.value if extraction else "unreadable",
        original_category=category,
        current_category=category,
        provider_confidence=extraction.provider_confidence if extraction else 0.0,
        combined_confidence=breakdown.combined,
        uncertainty_reason=uncertainty,
        rule_id=rule_match.rule_id,
        status=status,
    )
    db.add(result)
    _record_event(
        db,
        ticket.id,
        "classify",
        "ok",
        rule_match.explanation,
        {
            "question_id": definition.question_id,
            "category": category.value,
            "combined_confidence": breakdown.combined,
        },
    )
    return result


async def process_ticket(
    db: Session,
    provider: AIProvider,
    ticket: Ticket,
    *,
    threshold: float,
    evidence_paths: dict[str, str] | None = None,
    quality: dict | None = None,
) -> list[QuestionResult]:
    """Process every question on a ticket, sequentially.

    Sequential by design: concurrent 8B vision requests on 16 GB of unified
    memory swap rather than parallelise. See ``SAMAJH_AI_MAX_CONCURRENCY``.
    """
    ticket.processing_status = ProcessingStatus.PROCESSING
    db.add(ticket)
    db.commit()

    evidence_paths = evidence_paths or {}
    results: list[QuestionResult] = []

    for definition in topics.QUESTIONS:
        results.append(
            await process_question(
                db,
                provider,
                ticket,
                definition,
                threshold=threshold,
                evidence_crop_path=evidence_paths.get(definition.question_id),
                quality=quality,
            )
        )

    # A ticket needing review is not a failed ticket. It is a processed ticket
    # with an honest verdict, and the distinction matters on the dashboard.
    ticket.processing_status = (
        ProcessingStatus.NEEDS_REVIEW
        if any(r.status is ResultStatus.NEEDS_REVIEW for r in results)
        else ProcessingStatus.PROCESSED
    )
    db.add(ticket)
    db.commit()
    for result in results:
        db.refresh(result)
    return results


def _ordered_results(db: Session, ticket_id: int) -> list[QuestionResult]:
    rows = db.exec(
        select(QuestionResult).where(QuestionResult.ticket_id == ticket_id)
    ).all()
    by_question = {row.question_id: row for row in rows}
    return [
        by_question[q.question_id]
        for q in topics.QUESTIONS
        if q.question_id in by_question
    ]


def _queue_wait_ms(ticket: Ticket) -> float:
    created = ticket.created_at
    if created.tzinfo is None:
        created = created.replace(tzinfo=timezone.utc)
    return max(0.0, (datetime.now(timezone.utc) - created).total_seconds() * 1000)


def _classify_extraction(
    definition: topics.QuestionDefinition,
    extraction: ExtractionResult,
) -> RuleMatch:
    wrote_nothing = not (extraction.visible_work or extraction.final_answer)
    blank = wrote_nothing and not extraction.uncertain_characters
    unreadable = extraction.readability is Readability.UNREADABLE and not blank

    if definition.is_judgement:
        return classify_judgement(
            definition.spec,
            extraction.final_answer,
            extraction.visible_work,
            claimed_answer=definition.claimed_answer,
            is_blank=blank,
            is_unreadable=unreadable,
        )
    return classify(
        definition.spec,
        extraction.visible_work,
        extraction.final_answer,
        is_unreadable=unreadable,
        is_blank=blank,
    )


def _make_result(
    ticket: Ticket,
    definition: topics.QuestionDefinition,
    *,
    threshold: float,
    evidence_crop_path: str | None,
    extraction: ExtractionResult | None,
    quality: dict | None,
    failure_code: str | None = None,
    failure_note: str | None = None,
) -> tuple[
    QuestionResult,
    RuleMatch,
    confidence_service.ConfidenceBreakdown,
    float,
    str | None,
]:
    rule_started = time.perf_counter()
    if extraction is None:
        rule_match = classify(definition.spec, None, None, is_unreadable=True)
    else:
        rule_match = _classify_extraction(definition, extraction)
    rule_latency_ms = (time.perf_counter() - rule_started) * 1000

    breakdown = confidence_service.calculate(
        extraction,
        rule_match,
        quality=quality,
        extraction_failed=extraction is None,
        used_repair_retry=bool(extraction and extraction._used_repair_retry),
    )

    category = rule_match.category
    uncertainty = rule_match.uncertainty_reason or breakdown.primary_reason
    outcome_code = failure_code
    is_definitive_nonanswer = category in (Category.BLANK, Category.UNREADABLE)

    if extraction is None:
        category = Category.NEEDS_TEACHER_REVIEW
        uncertainty = failure_note or "Extraction failed."
    elif breakdown.factors.get("consistency", 1.0) < 1.0:
        # The provider is a transcriber, not a classifier.  A disagreement
        # here means its final_answer conflicts with its own visible_work, so
        # the deterministic conclusion cannot safely be shown.
        category = Category.NEEDS_TEACHER_REVIEW
        outcome_code = "rule_model_disagreement"
        uncertainty = (
            "The transcribed final answer conflicts with the visible working."
        )
    elif not is_definitive_nonanswer and not confidence_service.meets_threshold(
        breakdown.combined, threshold
    ):
        category = Category.NEEDS_TEACHER_REVIEW
        outcome_code = outcome_code or "low_confidence"
        uncertainty = uncertainty or (
            f"Combined confidence {breakdown.combined:.2f} is below the "
            f"{threshold:.2f} threshold."
        )

    result = QuestionResult(
        ticket_id=ticket.id,
        question_id=definition.question_id,
        evidence_crop_path=evidence_crop_path,
        visible_work=extraction.visible_work if extraction else None,
        final_answer=extraction.final_answer if extraction else None,
        normalized_steps_json=list(extraction.normalized_steps) if extraction else [],
        readability=extraction.readability.value if extraction else "unreadable",
        original_category=category,
        current_category=category,
        provider_confidence=extraction.provider_confidence if extraction else 0.0,
        combined_confidence=breakdown.combined,
        uncertainty_reason=uncertainty,
        rule_id=rule_match.rule_id if extraction else None,
        status=(
            ResultStatus.NEEDS_REVIEW
            if category in UNRESOLVED
            else ResultStatus.CONFIRMED
        ),
    )
    return result, rule_match, breakdown, rule_latency_ms, outcome_code


def _health_failure(health: AIHealth) -> tuple[str, str] | None:
    if health.available:
        return None
    if health.last_error == "model_not_installed":
        return "model_missing", health.message
    if health.last_error == "no_vision_capability":
        return "model_incompatible", health.message
    return "ollama_unavailable", health.message


def _claim_received_ticket(db: Session, ticket: Ticket) -> bool:
    """Atomically move RECEIVED -> PROCESSING so duplicate requests cannot race."""
    if ticket.id is None:
        raise TicketProcessingError("ticket_not_found", "Ticket not found.", http_status=404)

    existing = _ordered_results(db, ticket.id)
    if ticket.processing_status in (
        ProcessingStatus.PROCESSED,
        ProcessingStatus.NEEDS_REVIEW,
    ):
        if len(existing) == len(topics.QUESTIONS):
            return False
        raise TicketProcessingError(
            "incomplete_processing_state",
            "The stored processing result is incomplete.",
            http_status=409,
        )
    if ticket.processing_status is ProcessingStatus.PROCESSING:
        raise TicketProcessingError(
            "ticket_already_processing",
            "This ticket is already being processed.",
            http_status=409,
        )
    if ticket.processing_status is not ProcessingStatus.RECEIVED:
        raise TicketProcessingError(
            "ticket_not_processable",
            f"A ticket in {ticket.processing_status.value} state cannot be processed.",
            http_status=409,
        )
    if existing:
        raise TicketProcessingError(
            "incomplete_processing_state",
            "This ticket already has a partial processing result.",
            http_status=409,
        )

    claim = db.exec(
        update(Ticket)
        .where(Ticket.id == ticket.id)
        .where(Ticket.processing_status == ProcessingStatus.RECEIVED)
        .values(processing_status=ProcessingStatus.PROCESSING)
    )
    db.commit()
    if claim.rowcount != 1:
        db.refresh(ticket)
        existing = _ordered_results(db, ticket.id)
        if ticket.processing_status in (
            ProcessingStatus.PROCESSED,
            ProcessingStatus.NEEDS_REVIEW,
        ) and len(existing) == len(topics.QUESTIONS):
            return False
        raise TicketProcessingError(
            "ticket_already_processing",
            "This ticket is already being processed.",
            http_status=409,
        )
    db.refresh(ticket)
    return True


async def _run_received_ticket(
    db: Session,
    provider: AIProvider,
    ticket: Ticket,
    settings: Settings,
    metrics: ProcessingMetrics,
    started: float,
) -> list[QuestionResult]:
    _record_event(
        db,
        ticket.id,
        "phase7_started",
        "ok",
        metadata={
            "provider": provider.name,
            "model": getattr(provider, "model", None),
            "queue_wait_ms": round(metrics.queue_wait_ms, 3),
            "max_concurrency": settings.samajh_ai_max_concurrency,
        },
    )
    db.commit()

    health_started = time.perf_counter()
    health = await provider.health_check()
    health_latency_ms = (time.perf_counter() - health_started) * 1000
    provider_blocker = _health_failure(health)
    _record_event(
        db,
        ticket.id,
        "provider_health",
        "failed" if provider_blocker else "ok",
        provider_blocker[1] if provider_blocker else health.message,
        {
            "provider": health.provider,
            "model": health.model,
            "real_ai": health.real_ai,
            "failure_code": provider_blocker[0] if provider_blocker else None,
            "latency_ms": round(health_latency_ms, 3),
        },
    )
    db.commit()

    results: list[QuestionResult] = []
    for definition in topics.QUESTIONS:
        prepared: PreparedEvidence | None = None
        failure_code: str | None = None
        failure_note: str | None = None

        preparation_started = time.perf_counter()
        try:
            prepared = prepare_question_evidence(ticket, definition, settings)
        except EvidencePreparationError as exc:
            failure_code = exc.code
            failure_note = exc.safe_message
        preparation_ms = (time.perf_counter() - preparation_started) * 1000
        metrics.image_preparation_ms += preparation_ms
        _record_event(
            db,
            ticket.id,
            "evidence_preparation",
            "ok" if prepared else "failed",
            failure_note,
            {
                "question_id": definition.question_id,
                "region_ids": list(definition.evidence_region_ids),
                "width": prepared.width if prepared else None,
                "height": prepared.height if prepared else None,
                "byte_count": prepared.byte_count if prepared else None,
                "failure_code": failure_code,
                "latency_ms": round(preparation_ms, 3),
            },
        )

        extraction: ExtractionResult | None = None
        extraction_ms = 0.0
        if prepared is None:
            _record_event(
                db,
                ticket.id,
                "ollama_extraction",
                "skipped",
                failure_note,
                {
                    "question_id": definition.question_id,
                    "failure_code": failure_code,
                    "latency_ms": 0.0,
                },
            )
        elif provider_blocker is not None:
            failure_code, failure_note = provider_blocker
            _record_event(
                db,
                ticket.id,
                "ollama_extraction",
                "skipped",
                failure_note,
                {
                    "question_id": definition.question_id,
                    "failure_code": failure_code,
                    "latency_ms": 0.0,
                },
            )
        else:
            extraction_started = time.perf_counter()
            try:
                extraction = await provider.extract_student_work(
                    str(prepared.path), definition.to_context()
                )
            except ProviderError as exc:
                failure_code = getattr(exc, "code", "provider_error")
                failure_note = getattr(exc, "safe_message", str(exc))
                if failure_code in {
                    "ollama_unavailable",
                    "ollama_timeout",
                    "model_missing",
                }:
                    provider_blocker = (failure_code, failure_note)
            extraction_ms = (time.perf_counter() - extraction_started) * 1000
            metrics.ollama_latency_ms += extraction_ms
            _record_event(
                db,
                ticket.id,
                "ollama_extraction",
                "ok" if extraction else "failed",
                failure_note,
                {
                    "question_id": definition.question_id,
                    "failure_code": failure_code,
                    "attempts": (
                        2
                        if (
                            (extraction and extraction._used_repair_retry)
                            or failure_code == "malformed_json"
                        )
                        else 1
                    ),
                    "response_source": (
                        extraction._response_source if extraction else "none"
                    ),
                    "latency_ms": round(extraction_ms, 3),
                },
            )

        result, rule_match, breakdown, rule_ms, outcome_code = _make_result(
            ticket,
            definition,
            threshold=settings.samajh_confidence_threshold,
            evidence_crop_path=str(prepared.path) if prepared else None,
            extraction=extraction,
            quality=ticket.quality_metadata_json or None,
            failure_code=failure_code,
            failure_note=failure_note,
        )
        metrics.rule_engine_latency_ms += rule_ms
        _record_event(
            db,
            ticket.id,
            "deterministic_rules",
            "ok" if extraction else "skipped",
            rule_match.explanation if extraction else failure_note,
            {
                "question_id": definition.question_id,
                "rule_id": rule_match.rule_id if extraction else None,
                "rule_category": rule_match.category.value if extraction else None,
                "matched": rule_match.matched if extraction else False,
                "latency_ms": round(rule_ms, 3),
            },
        )
        _record_event(
            db,
            ticket.id,
            "confidence",
            "needs_review" if result.status is ResultStatus.NEEDS_REVIEW else "ok",
            result.uncertainty_reason,
            {
                "question_id": definition.question_id,
                "combined_confidence": breakdown.combined,
                "factors": breakdown.factors,
                "outcome_code": outcome_code,
            },
        )
        db.add(result)
        _record_event(
            db,
            ticket.id,
            "result_persistence",
            "ok",
            metadata={
                "question_id": definition.question_id,
                "original_category": result.original_category.value,
                "current_category": result.current_category.value,
                "status": result.status.value,
            },
        )
        db.commit()
        db.refresh(result)
        results.append(result)

    ticket.processing_status = (
        ProcessingStatus.NEEDS_REVIEW
        if any(result.status is ResultStatus.NEEDS_REVIEW for result in results)
        else ProcessingStatus.PROCESSED
    )
    metrics.total_ticket_ms = (time.perf_counter() - started) * 1000
    db.add(ticket)
    _record_event(
        db,
        ticket.id,
        "phase7_complete",
        "needs_review"
        if ticket.processing_status is ProcessingStatus.NEEDS_REVIEW
        else "ok",
        metadata={
            "result_count": len(results),
            "ticket_status": ticket.processing_status.value,
            "latency": metrics.as_dict(),
        },
    )
    db.commit()
    for result in results:
        db.refresh(result)
    return results


async def process_received_ticket(
    db: Session,
    provider: AIProvider,
    ticket: Ticket,
    settings: Settings,
) -> list[QuestionResult]:
    """Synchronously process one Phase 6 ticket, idempotently.

    No retry scheduling happens here.  Expected AI/evidence failures become
    persisted review results; an unexpected implementation failure marks the
    ticket FAILED and returns only a safe error to the caller.
    """
    if ticket.id is None:
        raise TicketProcessingError("ticket_not_found", "Ticket not found.", http_status=404)

    existing = _ordered_results(db, ticket.id)
    if ticket.processing_status in (
        ProcessingStatus.PROCESSED,
        ProcessingStatus.NEEDS_REVIEW,
    ) and len(existing) == len(topics.QUESTIONS):
        return existing

    metrics = ProcessingMetrics(queue_wait_ms=_queue_wait_ms(ticket))
    started = time.perf_counter()
    claimed = _claim_received_ticket(db, ticket)
    # Another defensive idempotency check for callers holding a stale object.
    existing = _ordered_results(db, ticket.id)
    if not claimed:
        return existing
    if existing:
        raise TicketProcessingError(
            "incomplete_processing_state",
            "This ticket already has a partial processing result.",
            http_status=409,
        )

    try:
        return await _run_received_ticket(
            db, provider, ticket, settings, metrics, started
        )
    except TicketProcessingError:
        raise
    except Exception as exc:
        db.rollback()
        failed = db.get(Ticket, ticket.id)
        if failed is not None:
            failed.processing_status = ProcessingStatus.FAILED
            db.add(failed)
            _record_event(
                db,
                failed.id,
                "phase7_complete",
                "failed",
                "Processing stopped because of an unexpected internal error.",
                {
                    "failure_code": "processing_failed",
                    "error_type": type(exc).__name__,
                },
            )
            db.commit()
        raise TicketProcessingError(
            "processing_failed",
            "Ticket processing failed safely. No conclusion was fabricated.",
            http_status=500,
        ) from exc


def review_queue(db: Session, session_id: int) -> list[QuestionResult]:
    """Unresolved results for a session, hardest-to-read first.

    Ordering by ascending confidence puts the results the system understood
    least at the top, which is where a teacher's limited attention is worth
    the most.
    """
    ticket_ids = [
        t.id
        for t in db.exec(select(Ticket).where(Ticket.session_id == session_id)).all()
        if t.id is not None
    ]
    if not ticket_ids:
        return []

    results = db.exec(
        select(QuestionResult)
        .where(QuestionResult.ticket_id.in_(ticket_ids))
        .where(QuestionResult.status == ResultStatus.NEEDS_REVIEW)
    ).all()
    return sorted(results, key=lambda r: (r.combined_confidence, r.id or 0))
