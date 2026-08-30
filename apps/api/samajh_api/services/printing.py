"""Render a ticket batch as printable HTML.

Printable HTML rather than a PDF library: the teacher already has a browser,
`Ctrl+P` already produces correct A4 output, and adding a PDF toolchain buys
nothing for a page made of boxes and text.

The important property is that **every box on the paper is positioned from the
same normalized coordinates the crop pipeline uses**. The layout is generated
by iterating `template.regions`, so a region moved in the JSON moves the
printed box too. They cannot drift apart, which is the failure that would
silently produce evidence crops of the wrong part of the page.

Two A5 portrait tickets sit side by side on one A4 landscape sheet -- the only
arrangement that preserves the root-2 ratio without scaling.
"""

from __future__ import annotations

import base64
import html
from io import BytesIO

import cv2
import numpy as np
import qrcode

from samajh_api.domain.templates import Rect, TicketTemplate
from samajh_api.services.tickets_batch import PrintableTicket, TicketBatch

# A4 landscape, halved across the long edge.
SHEET_WIDTH_MM = 297
SHEET_HEIGHT_MM = 210
TICKET_WIDTH_MM = SHEET_WIDTH_MM / 2


def qr_data_uri(payload_json: str) -> str:
    """Render a QR code as an embedded PNG data URI.

    Embedded rather than served: a printed page must not depend on a running
    server, and a teacher who saves the HTML to print later still gets codes.
    """
    image = None
    # QR mask choice changes the black/white pattern without changing the
    # payload. OpenCV has rare pattern-specific decode failures, so validate
    # each clean code with the same decoder used by the image pipeline and
    # select the first readable mask. A bad code is never silently printed.
    detector = cv2.QRCodeDetector()
    for mask_pattern in range(8):
        code = qrcode.QRCode(
            version=None,
            error_correction=qrcode.constants.ERROR_CORRECT_M,
            box_size=8,
            # ISO/IEC 18004 specifies a four-module quiet zone.
            border=4,
            mask_pattern=mask_pattern,
        )
        code.add_data(payload_json)
        code.make(fit=True)
        candidate = code.make_image(fill_color="black", back_color="white")
        rgb = np.asarray(candidate.convert("RGB"))
        decoded, _, _ = detector.detectAndDecode(cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR))
        if decoded == payload_json:
            image = candidate
            break
    if image is None:
        raise RuntimeError("Could not render a QR code readable by the Samajh detector.")

    buffer = BytesIO()
    image.save(buffer, format="PNG")
    encoded = base64.b64encode(buffer.getvalue()).decode("ascii")
    return f"data:image/png;base64,{encoded}"


def qr_png(value: str) -> bytes:
    """Render an arbitrary local scanner URL as PNG bytes."""
    code = qrcode.QRCode(
        error_correction=qrcode.constants.ERROR_CORRECT_M,
        box_size=8,
        border=4,
    )
    code.add_data(value)
    code.make(fit=True)
    image = code.make_image(fill_color="black", back_color="white")
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def _style(rect: Rect, template: TicketTemplate) -> str:
    """Absolute position in percentages of the ticket box."""
    pct = rect.to_percent(template.normalized_width, template.normalized_height)
    return (
        f"left:{pct['left']:.4f}%;top:{pct['top']:.4f}%;"
        f"width:{pct['width']:.4f}%;height:{pct['height']:.4f}%"
    )


def _label_text(label, class_name: str | None, grade: int, ticket_code: str) -> str:
    text = label.text_en or ""
    text = (
        text.replace("{class_name}", class_name or "____________")
        .replace("{grade}", str(grade))
        .replace("{ticket_code}", ticket_code)
    )
    return html.escape(text)


def render_ticket(
    template: TicketTemplate,
    ticket: PrintableTicket,
    class_name: str | None,
    grade: int,
) -> str:
    """Render one A5 ticket as positioned HTML."""
    parts: list[str] = []

    parts.append(
        f'<div class="border" style="{_style(template.border, template)}"></div>'
    )

    # High-contrast corner markers give the scanner four unambiguous points
    # even when the page edge is lost against a light desk.
    for marker in template.corner_markers:
        parts.append(
            f'<div class="marker" style="{_style(marker, template)}"></div>'
        )

    parts.append(
        f'<img class="qr" alt="" src="{qr_data_uri(ticket.qr_payload.to_compact_json())}"'
        f' style="{_style(template.qr, template)}">'
    )

    for label in template.labels:
        text = _label_text(label, class_name, grade, ticket.ticket_code)
        urdu = ""
        if label.text_ur:
            urdu = f'<span class="ur" dir="rtl">{html.escape(label.text_ur)}</span>'
        parts.append(
            f'<div class="label {label.style}" style="{_style(label, template)}">'
            f"<span>{text}</span>{urdu}</div>"
        )

    if template.seat_box is not None:
        box = template.seat_box
        urdu = (
            f'<span class="seat-label ur" dir="rtl">{html.escape(box.label_ur)}</span>'
            if box.label_ur
            else ""
        )
        parts.append(
            f'<div class="seat" style="{_style(box, template)}">'
            f'<span class="seat-label">{html.escape(box.label_en)}</span>{urdu}'
            f'<span class="seat-value">{html.escape(ticket.seat_number or "")}</span>'
            "</div>"
        )

    # Answer areas, generated from the crop regions themselves.
    for region in template.regions:
        classes = f"region region-{region.type}"
        inner = ""

        if region.type == "choice":
            boxes = "".join(
                f'<span class="choice"><span class="tick"></span>'
                f"{html.escape(c.label_en)}</span>"
                for c in region.choices
            )
            inner = f'<span class="choices">{boxes}</span>'
        elif region.prefix_en:
            inner = f'<span class="prefix">{html.escape(region.prefix_en)}</span>'

        parts.append(
            f'<div class="{classes}" data-region="{region.id}"'
            f' style="{_style(region, template)}">{inner}</div>'
        )

    return f'<div class="ticket">{"".join(parts)}</div>'


CSS = """
*{box-sizing:border-box;margin:0;padding:0}
@page{size:A4 landscape;margin:0}
html,body{background:#f4f4f2}
body{font-family:-apple-system,"Segoe UI",system-ui,sans-serif;color:#14161a}

.toolbar{padding:16px 20px;background:#fff;border-bottom:1px solid #d8d8d4;
  display:flex;gap:16px;align-items:center;flex-wrap:wrap}
.toolbar h1{font-size:16px;font-weight:600}
.toolbar p{font-size:13px;color:#5c6068}
.toolbar button{margin-left:auto;padding:10px 18px;font-size:14px;font-weight:600;
  border:0;border-radius:8px;background:#14161a;color:#fff;cursor:pointer}

.sheet{position:relative;width:297mm;height:210mm;background:#fff;
  margin:16px auto;display:flex;box-shadow:0 1px 4px rgba(0,0,0,.15)}
.ticket{position:relative;width:148.5mm;height:210mm;overflow:hidden}
/* Cut guide between the two tickets. */
.sheet::after{content:"";position:absolute;left:50%;top:0;bottom:0;
  border-left:1px dashed #b9b9b4}

.border{position:absolute;border:1.6mm solid #14161a;border-radius:1mm}
.marker{position:absolute;background:#14161a}
.qr{position:absolute;object-fit:contain;image-rendering:pixelated}

.label{position:absolute;display:flex;align-items:center;gap:8px;
  line-height:1.15;white-space:nowrap}
.label .ur{font-size:.9em;color:#41454c}
.title{font-size:5.2mm;font-weight:700}
.subtitle{font-size:3.6mm;color:#31353c}
.meta{font-size:3.4mm;color:#31353c}
.code{font-size:3.8mm;font-weight:700;letter-spacing:.06em;font-family:
  ui-monospace,SFMono-Regular,Menlo,monospace}
.notice{font-size:3.1mm;color:#6b7078;font-style:italic}
.question{font-size:4.6mm;font-weight:600}
.hint{font-size:3.1mm;color:#6b7078}

.region{position:absolute;border:0.45mm solid #9aa0a8;border-radius:1.2mm;
  background:#fff}
/* A faint rule helps a child write straight without boxing them in. */
.region-working{background-image:repeating-linear-gradient(
  transparent,transparent 7.6mm,#e8e9ea 7.6mm,#e8e9ea 7.9mm)}
.region-explanation{background-image:repeating-linear-gradient(
  transparent,transparent 7.6mm,#e8e9ea 7.6mm,#e8e9ea 7.9mm)}
.region-answer{border-width:0.7mm;border-color:#14161a;display:flex;
  align-items:center;padding-left:3mm}
.region-answer .prefix{font-size:3.6mm;font-weight:600;color:#41454c}
.region-choice{border:0;display:flex;align-items:center}
.choices{display:flex;gap:10mm;align-items:center}
.choice{display:flex;align-items:center;gap:2.2mm;font-size:4mm;font-weight:600}
.tick{display:inline-block;width:6.5mm;height:6.5mm;border:0.6mm solid #14161a;
  border-radius:1mm}

.seat{position:absolute;border:0.45mm dashed #9aa0a8;border-radius:1.2mm;
  display:flex;flex-direction:column;align-items:center;justify-content:center;
  gap:0.4mm;padding:1mm 0}
.seat-label{font-size:2.5mm;color:#6b7078;line-height:1.1}
.seat-value{font-size:4.4mm;font-weight:700;min-height:5mm}

@media print{
  html,body{background:#fff}
  .toolbar{display:none}
  .sheet{margin:0;box-shadow:none;page-break-after:always;break-after:page}
  .sheet:last-child{page-break-after:auto;break-after:auto}
}
"""


def render_batch(template: TicketTemplate, batch: TicketBatch) -> str:
    """Render a whole batch as one printable HTML document."""
    sheets: list[str] = []
    tickets = list(batch.tickets)

    for index in range(0, len(tickets), 2):
        pair = tickets[index : index + 2]
        rendered = [
            render_ticket(template, ticket, batch.class_name, batch.grade)
            for ticket in pair
        ]
        # A lone ticket still gets a full sheet, with the second half blank so
        # the cut line stays in the same place on every page.
        if len(rendered) == 1:
            rendered.append('<div class="ticket"></div>')
        sheets.append(f'<div class="sheet">{"".join(rendered)}</div>')

    title = html.escape(template.title_en)
    class_line = html.escape(batch.class_name or "unassigned")

    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{title} — {batch.count} tickets</title>
<style>{CSS}</style>
</head>
<body>
<div class="toolbar">
  <div>
    <h1>{title} — {batch.count} tickets</h1>
    <p>Class {class_line} · {batch.sheet_count} A4 sheet(s) ·
       print at 100% scale, no "fit to page" · cut along the dashed line</p>
  </div>
  <button onclick="window.print()">Print</button>
</div>
{"".join(sheets)}
</body>
</html>"""
