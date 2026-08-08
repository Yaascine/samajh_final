"""Anonymous ticket codes and their QR payloads.

A ticket code is the *only* identifier a student's paper carries. It must
therefore be:

* **meaningless** -- it encodes nothing about the child. No name, no roll
  number, no timestamp that could be joined against a register.
* **unambiguous in handwriting and on screen** -- a teacher reads these aloud
  and types them into a search box, so ``0/O`` and ``1/I/L`` are excluded.
* **collision-resistant enough for a school**, not for the internet. Six
  random characters from a 28-symbol alphabet is ~4.8e8 combinations; the
  birthday bound across a 40-ticket class is negligible, and the database
  enforces uniqueness per session anyway.
"""

from __future__ import annotations

import secrets

from pydantic import BaseModel, Field

# Crockford-style alphabet minus vowels (so no code spells a word) and minus
# characters that a Grade 5 teacher could misread on paper.
CODE_ALPHABET = "23456789BCDFGHJKMNPQRSTVWXYZ"
CODE_LENGTH = 6
CODE_PREFIX = "T"

#: Version of the payload written into the QR code. Bump when the shape
#: changes so an old printed ticket can still be decoded correctly.
QR_SCHEMA_VERSION = 1


class QRPayload(BaseModel):
    """Exactly what is encoded in the printed QR code.

    Deliberately three fields. Anything else -- class name, date, seat -- would
    put information about a child onto a piece of paper that then travels
    around a school and gets photographed.
    """

    schema_version: int = QR_SCHEMA_VERSION
    template_id: str
    ticket_id: str

    def to_compact_json(self) -> str:
        """Minimal JSON, so the QR stays low-density and scans from further."""
        return (
            '{"schema_version":%d,"template_id":"%s","ticket_id":"%s"}'
            % (self.schema_version, self.template_id, self.ticket_id)
        )


class PrintableTicket(BaseModel):
    """One ticket ready to be laid out on paper."""

    ticket_code: str
    qr_payload: QRPayload
    seat_number: str | None = None


class TicketBatch(BaseModel):
    """A print run."""

    template_id: str
    class_name: str | None = None
    grade: int = 5
    tickets: list[PrintableTicket] = Field(default_factory=list)

    @property
    def count(self) -> int:
        return len(self.tickets)

    @property
    def sheet_count(self) -> int:
        """A4 sheets needed at two A5 tickets per sheet."""
        return (self.count + 1) // 2


def generate_code(existing: set[str] | None = None) -> str:
    """Return one anonymous ticket code such as ``T-4KQ7BM``."""
    existing = existing or set()
    for _ in range(50):
        body = "".join(secrets.choice(CODE_ALPHABET) for _ in range(CODE_LENGTH))
        code = f"{CODE_PREFIX}-{body}"
        if code not in existing:
            return code
    raise RuntimeError("Could not generate a unique ticket code.")


def generate_batch(
    template_id: str,
    count: int,
    *,
    class_name: str | None = None,
    grade: int = 5,
    include_seat_numbers: bool = False,
    existing: set[str] | None = None,
) -> TicketBatch:
    """Generate ``count`` unique tickets for a template."""
    if count < 1:
        raise ValueError("A batch needs at least one ticket.")
    if count > 200:
        raise ValueError("A batch is limited to 200 tickets.")

    used = set(existing or set())
    tickets: list[PrintableTicket] = []

    for index in range(count):
        code = generate_code(used)
        used.add(code)
        tickets.append(
            PrintableTicket(
                ticket_code=code,
                qr_payload=QRPayload(template_id=template_id, ticket_id=code),
                # A seat number is the teacher's own hand-back mechanism. It is
                # printed as a blank box for her to fill, never pre-assigned to
                # a named child.
                seat_number=f"{index + 1:02d}" if include_seat_numbers else None,
            )
        )

    return TicketBatch(
        template_id=template_id,
        class_name=class_name,
        grade=grade,
        tickets=tickets,
    )


def parse_qr_payload(raw: str) -> QRPayload | None:
    """Decode a scanned QR string, returning ``None`` if it is not ours.

    A scanner will happily read any QR code that wanders into frame -- a
    product barcode, a poster on the classroom wall. Anything that does not
    validate as our payload is simply not a Samajh ticket.
    """
    import json

    try:
        data = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return None

    if not isinstance(data, dict):
        return None

    try:
        payload = QRPayload.model_validate(data)
    except Exception:
        return None

    if payload.schema_version != QR_SCHEMA_VERSION:
        # A future ticket version we do not understand. Better to route to
        # manual handling than to guess at its layout.
        return None
    return payload
