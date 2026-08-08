"""Loading and validating versioned ticket templates.

A template is the contract between three things that must never disagree:
the printed paper, the crop rectangles used to cut evidence out of a scan, and
the question definitions the rule engine works from. All three are generated
from the JSON in ``packages/ticket-templates``, and the validation below exists
to catch a template edit that would break that alignment -- a region nudged
off the page, or two answer boxes overlapping so a crop captures a neighbour's
working.

Coordinates are in a normalized space (1000 x 1414, the root-2 page ratio).
Nothing here knows about millimetres or pixels; the print layer converts to
percentages and the crop layer converts to scan pixels.
"""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

from pydantic import BaseModel, ConfigDict, Field, model_validator

TEMPLATE_DIR = (
    Path(__file__).resolve().parents[4] / "packages" / "ticket-templates"
)


class Rect(BaseModel):
    """An axis-aligned rectangle in normalized template space."""

    model_config = ConfigDict(extra="ignore")

    x: float = Field(ge=0)
    y: float = Field(ge=0)
    width: float = Field(gt=0)
    height: float = Field(gt=0)

    @property
    def right(self) -> float:
        return self.x + self.width

    @property
    def bottom(self) -> float:
        return self.y + self.height

    def overlaps(self, other: "Rect") -> bool:
        return not (
            self.right <= other.x
            or other.right <= self.x
            or self.bottom <= other.y
            or other.bottom <= self.y
        )

    def to_percent(self, page_width: float, page_height: float) -> dict[str, float]:
        """CSS-ready percentages, so print and crop share one set of numbers."""
        return {
            "left": self.x / page_width * 100,
            "top": self.y / page_height * 100,
            "width": self.width / page_width * 100,
            "height": self.height / page_height * 100,
        }

    def to_pixels(self, image_width: int, image_height: int) -> tuple[int, int, int, int]:
        """Convert to ``(left, top, right, bottom)`` in a scan of known size."""
        scale_x = image_width / 1000.0
        scale_y = image_height / 1414.0
        return (
            int(round(self.x * scale_x)),
            int(round(self.y * scale_y)),
            int(round(self.right * scale_x)),
            int(round(self.bottom * scale_y)),
        )


class Choice(BaseModel):
    value: str
    label_en: str
    label_ur: str | None = None


class Region(Rect):
    """A crop rectangle that becomes one piece of evidence."""

    id: str
    question_id: str
    type: str = Field(description="working | answer | choice | explanation")
    label_en: str
    label_ur: str | None = None
    prefix_en: str | None = None
    choices: list[Choice] = Field(default_factory=list)


class Marker(Rect):
    id: str


class Label(Rect):
    id: str
    text_en: str
    text_ur: str | None = None
    style: str = "body"


class SeatBox(Rect):
    id: str = "seat_number"
    label_en: str = "Seat no."
    label_ur: str | None = None
    optional: bool = True


class Border(Rect):
    stroke: float = 6


class PageSpec(BaseModel):
    size: str = "A5"
    width_mm: float = 148
    height_mm: float = 210
    per_a4_sheet: int = 2


class TicketTemplate(BaseModel):
    """A complete, validated ticket definition."""

    model_config = ConfigDict(extra="ignore")

    template_id: str
    schema_version: int
    topic_id: str
    title_en: str
    title_ur: str | None = None
    page: PageSpec = Field(default_factory=PageSpec)
    normalized_width: float = 1000
    normalized_height: float = 1414
    border: Border
    corner_markers: list[Marker]
    qr: Rect
    labels: list[Label] = Field(default_factory=list)
    seat_box: SeatBox | None = None
    regions: list[Region]

    @model_validator(mode="after")
    def _validate_geometry(self) -> "TicketTemplate":
        """Reject a template whose geometry would produce misleading crops."""
        if len(self.corner_markers) != 4:
            raise ValueError("A template needs exactly four corner markers.")

        marker_ids = {m.id for m in self.corner_markers}
        if marker_ids != {"tl", "tr", "bl", "br"}:
            raise ValueError("Corner markers must be tl, tr, bl and br.")

        seen: set[str] = set()
        for region in self.regions:
            if region.id in seen:
                raise ValueError(f"Duplicate region id: {region.id}")
            seen.add(region.id)

            if (
                region.right > self.normalized_width
                or region.bottom > self.normalized_height
            ):
                raise ValueError(
                    f"Region {region.id} extends beyond the page. A crop taken "
                    "from it would be truncated without warning."
                )

        # Overlapping regions are the dangerous case: a crop would contain part
        # of a neighbouring answer, and the model would transcribe both.
        for i, first in enumerate(self.regions):
            for second in self.regions[i + 1 :]:
                if first.overlaps(second):
                    raise ValueError(
                        f"Regions {first.id} and {second.id} overlap; evidence "
                        "crops would capture each other's content."
                    )

        # A crop that includes a corner marker or the QR code wastes model
        # attention on printed furniture.
        for region in self.regions:
            if region.overlaps(self.qr):
                raise ValueError(f"Region {region.id} overlaps the QR code.")
            for marker in self.corner_markers:
                if region.overlaps(marker):
                    raise ValueError(
                        f"Region {region.id} overlaps corner marker {marker.id}."
                    )

        return self

    def region(self, region_id: str) -> Region:
        for region in self.regions:
            if region.id == region_id:
                return region
        raise KeyError(f"Unknown region: {region_id}")

    def regions_for_question(self, question_id: str) -> list[Region]:
        return [r for r in self.regions if r.question_id == question_id]

    @property
    def question_ids(self) -> list[str]:
        seen: list[str] = []
        for region in self.regions:
            if region.question_id not in seen:
                seen.append(region.question_id)
        return seen


def load_template(template_id: str, directory: Path | None = None) -> TicketTemplate:
    """Read and validate one template by id."""
    root = directory or TEMPLATE_DIR
    path = root / f"{template_id}.json"
    if not path.is_file():
        raise KeyError(f"Unknown template: {template_id}")

    payload = json.loads(path.read_text(encoding="utf-8"))
    template = TicketTemplate.model_validate(payload)

    if template.template_id != template_id:
        raise ValueError(
            f"Template file {path.name} declares id {template.template_id!r}."
        )
    return template


@lru_cache
def get_template(template_id: str) -> TicketTemplate:
    """Memoised template lookup for request handling."""
    return load_template(template_id)


def available_templates(directory: Path | None = None) -> list[str]:
    root = directory or TEMPLATE_DIR
    if not root.is_dir():
        return []
    available: list[str] = []
    for path in root.glob("*.json"):
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        # The package manifest lives beside the versioned definitions. Only a
        # document whose declared id matches its filename is discoverable as a
        # ticket template.
        if isinstance(payload, dict) and payload.get("template_id") == path.stem:
            available.append(path.stem)
    return sorted(available)
