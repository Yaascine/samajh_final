# Architectural decisions

Each entry records a decision, the alternatives, and why the alternative lost.
Decisions are append-only; superseded entries are marked, not deleted.

---

## D-001 — The PRD's cloud stack is replaced by a local-first stack

**Status:** Accepted (Phase 0)

`samajh_prd.pdf` §5 specifies PostgreSQL via Supabase, Redis + Celery, TrOCR on
"a scalable GPU endpoint", and GPT-4o-mini or Claude 3 Haiku for classification
and lesson generation.

Every one of those is either a paid service or a hosted dependency, and the
build constraints for this MVP are explicit: zero paid APIs, zero paid cloud,
no additional model downloads, must run on one 16 GB MacBook Air.

**Decision.** The PRD's *product* requirements are authoritative. Its *stack*
section is treated as superseded:

| PRD §5 | Samajh MVP | Reason |
| --- | --- | --- |
| PostgreSQL / Supabase | SQLite + SQLModel | Single-machine deployment; no server to run |
| Redis + Celery | FastAPI `BackgroundTasks` + a DB-backed queue | One process; a broker adds ops burden with no throughput gain at 40 tickets |
| TrOCR on GPU endpoint | `qwen3-vl:8b` via local Ollama | Already installed; no download permitted; handles notation + layout in one pass |
| GPT-4o-mini / Claude 3 Haiku | Same local model + deterministic rules | Paid APIs are excluded; classification moves to auditable Python |
| TensorFlow Lite (frontend) | ~~OpenCV.js~~ → pure TypeScript, marker-based | **Superseded in Phase 4, see [D-012](#d-012--ticket-detection-is-marker-based-and-written-in-typescript-not-opencvjs).** OpenCV remains the backend's image pipeline |

**Consequences.** Throughput is bounded by one local model (~3.4 s per crop
measured). Horizontal scaling is out of scope. Nothing leaves the machine,
which strengthens the PRD's own privacy requirement.

---

## D-002 — Requirements taken from the PRD that the build brief did not restate

**Status:** Accepted (Phase 0)

The PRD carries obligations absent from the implementation brief. They are in
scope:

- Compress captures to **≤ 150 KB WebP** before upload (PRD §2).
- **Auto-delete images after 30 days** (PRD §3) — `SAMAJH_IMAGE_RETENTION_DAYS`.
- **CSV export for EMIS integration** (PRD §2).
- Teacher corrections are **logged as training signal**, "RLHF-lite" (PRD §2) —
  satisfied by the `TeacherOverride` history table.
- Reject bad captures with **actionable Urdu feedback**, e.g. «روشنی بڑھائیں» (PRD §2).
- Target **abstention rate 10–15%** (PRD §3). This is a calibration target for
  the confidence threshold, not merely an observed value.

---

## D-003 — `message.thinking` is treated as a legitimate JSON transport

**Status:** Accepted (Phase 1) — **verified on hardware**

The installed `qwen3-vl:8b` returns schema-valid JSON in `message.thinking`
while leaving `message.content` empty, even with `think: false` in the request.
Reproduced on this machine on every run: `content_len=0 thinking_len=161`.

**Rejected:** waiting for an Ollama fix, or switching models (not permitted).

**Decision.** The parser reads `content` first and falls back to `thinking`.
The fallback is not a degraded path — it succeeds on the first request with no
repair round-trip. Only the *validated object* ever escapes the parser; the
surrounding reasoning text is discarded at the boundary and never stored,
logged, or shown to a teacher.

---

## D-004 — JSON is located by a string-aware scanner, never by regex

**Status:** Accepted (Phase 1)

A regex cannot track brace nesting inside string literals. `{"a": "}"}` is
truncated by every naive `\{.*\}` variant, and a student writing a stray brace
is exactly the kind of input this system must survive.

**Decision.** `json_extract.py` runs a character scanner that tracks string and
escape state, yielding genuinely balanced candidates, outermost first, then
descending into nested objects. Candidate count is bounded (64) so a long
reasoning trace cannot cause unbounded validation work.

When several candidates validate, the **last** wins: reasoning traces
characteristically draft an object, notice an error, and restate a corrected
one. This is covered by
`test_last_valid_object_wins_in_draft_then_correct_trace`.

---

## D-005 — `readability` has no schema default

**Status:** Accepted (Phase 1)

Initially every `ExtractionResult` field had a default. A test asserting that
`[{"a": 1}]` must not parse revealed the consequence: *any* JSON object
validated as a successful extraction reporting `readability: unreadable`.

That is a silent-failure generator. Genuine parse failures would have been
indistinguishable from genuine illegibility, the single repair retry would
never have fired, and the confidence calculation would have been fed a
fabricated "the model looked and saw nothing".

**Decision.** `readability` is required. If the model does not state legibility,
the payload is not an extraction — it is noise that happens to be JSON, and the
pipeline abstains.

---

## D-006 — Classification is deterministic; the model only transcribes

**Status:** Accepted (Phase 1)

**Decision.** The vision model answers one question: *what is written here?*
Whether `1/2 + 1/4 = 2/6` is "added numerators and denominators" is decided by
Python rules over the parsed transcription.

**Why.** A rule that says "if `a/b + c/d = (a+c)/(b+d)` then
`ADDED_NUMERATORS_AND_DENOMINATORS`" is unit-testable, reviewable by a teacher
trainer, and identical on every run. A model's opinion is none of those things.
This is also what makes the < 5% false-positive target (PRD §3) approachable.

`classify_difficult_case()` exists to satisfy the provider protocol but
deliberately abstains: asking the model that produced an ambiguous reading to
adjudicate its own ambiguity launders uncertainty into false confidence.
Ambiguous cases go to the teacher.

---

## D-007 — Python 3.11, not the system 3.14

**Status:** Accepted (Phase 0)

The machine's default `python3` is 3.14.6. OpenCV and its numpy pin have
patchy wheel coverage there, and a source build on a hackathon clock is a poor
trade. `/opt/homebrew/bin/python3.11` is present and gets prebuilt wheels for
every dependency. Verified: `cv2 5.0.0`, `numpy 2.4.6`.

---

## D-008 — QR decoding uses OpenCV, not `pyzbar`

**Status:** Accepted (Phase 0)

`pyzbar` needs the `libzbar` system library via Homebrew, adding a setup step
that fails confusingly on a fresh machine. `cv2.QRCodeDetector` ships inside
the wheel already required for perspective correction. Reassess only if
detection rates on real photographs prove inadequate.

---

## D-009 — Tickets are printed from server-rendered HTML, not a PDF library

**Status:** Accepted (Phase 3)

**Rejected:** ReportLab / WeasyPrint / a client-side PDF builder.

**Decision.** `GET /templates/{id}/print` returns a self-contained HTML page.
The teacher presses Ctrl+P.

**Why.** The decisive argument is not "PDF libraries are heavy" — it is that
the print layout and the evidence crop rectangles must be generated from *one*
set of numbers. `printing.render_batch()` iterates `template.regions` and
positions each printed box at the same normalized coordinates the crop
pipeline will later cut from the scan. Moving a region in the JSON moves the
box on the paper. With a separate PDF layout, the two would be free to drift,
and the failure mode is silent: crops that capture the wrong part of the page
and hand a teacher someone else's working as evidence.

The page embeds its QR codes as base64 PNGs, so a saved copy still prints
correctly with no server and no network.

**Consequences.** Print fidelity depends on the browser honouring
`@page { size: A4 landscape }` and the teacher not selecting "fit to page";
the toolbar says so explicitly. Chrome, Safari and Firefox were the target.

---

## D-010 — Template geometry is validated, and validation is load-bearing

**Status:** Accepted (Phase 3)

`TicketTemplate` rejects a definition whose regions overlap each other, escape
the page, or collide with a corner marker or the QR code.

This is not defensive boilerplate. The first version of
`grade5-fractions-unlike-v1.json` written in this phase placed
`q3_explanation` at y=1252 with height 122 — bottom edge 1374, exactly where
the bottom-left corner marker sits. The validator refused to load it. Without
that check the template would have shipped, and every scan would have produced
a q3 evidence crop containing a printed black square, which the vision model
would have been asked to read as handwriting.

Region heights are also asserted in tests to be at least 15 mm on A5, because
a box a child cannot write three lines in is a template bug that only shows up
after 40 tickets have been printed and handed out.

---

## D-011 — Two A5 portrait tickets per A4 *landscape* sheet

**Status:** Accepted (Phase 3)

A4 portrait halved gives two A5 *landscape* pages; our ticket is A5 portrait.
Placing two A5 portrait tickets side by side requires the sheet to be A4
landscape (297 × 210 mm → two 148.5 × 210 mm halves). Any other arrangement
scales the page and breaks the root-2 ratio the normalized 1000 × 1414
coordinate space assumes — which would put every crop rectangle slightly off.

A batch with an odd ticket count still renders a full sheet with one blank
half, so the cut line falls in the same place on every page.

---

## D-012 — Ticket detection is marker-based and written in TypeScript, not OpenCV.js

**Status:** Accepted (Phase 4) — **supersedes the OpenCV.js row of [D-001](#d-001--the-prds-cloud-stack-is-replaced-by-a-local-first-stack)**

D-001 mapped the PRD's frontend TensorFlow Lite onto OpenCV.js. Phase 4 did not
use it. Two reasons, in order of weight:

**1. The ticket tells us where it is.** [D-009](#d-009) already established that
the printed layout and the crop rectangles come from one set of numbers. That
same file prints four solid corner squares at known normalized positions. A
generic largest-quadrilateral contour search — the thing OpenCV.js would have
been for — solves a harder problem than the one we have, and solves it worse: a
white A5 ticket on a light classroom desk has no reliable edge to find, while
the markers are always there and always in the same place. Detection therefore
looks for *four squares whose arrangement matches
`grade5-fractions-unlike-v1.json`*, which makes the scanner a third consumer of
the template alongside the print renderer and the crop pipeline.

**2. What is left is small enough not to justify the runtime.** Otsu, connected
components, a 4-point DLT homography and a Laplacian variance are about 700
lines of plain TypeScript. Against that, OpenCV.js is a ~9 MB WASM download
blocking first paint on a phone, on a classroom network, for a PWA whose entire
point is working offline.

**The decisive consequence is testability.** `packages/scanner-core` has no DOM
and no WASM, so `tests/render.ts` can draw a ticket *from the real template
definition* through an arbitrary homography and assert that detection recovers
the corners it was given — within 2.5 px, at a tilt, upside down, with a marker
covered, in a dim room. None of that needs a camera, and all of it runs in CI in
about two seconds. A WASM-backed pipeline would have pushed the same coverage
into manual testing with a phone and a printed sheet.

OpenCV stays where it was already earning its keep: on the **backend**, in
Python, where the authoritative perspective correction, QR decode and region
cropping happen at full resolution ([D-008](#d-008)). The browser's job is to
decide *when* to take the photograph, not to be the image pipeline.

**Cost.** Detection requires all four corner markers, so a ticket with one
corner folded or covered is refused rather than recovered from three. That is
reported as `PARTIAL_TICKET` — "show all four corner marks" — which is a fair
thing to ask of the person holding the paper.

---

## D-013 — The QR box is scored on structure, not on darkness

**Status:** Accepted (Phase 4)

The scanner needs to know which way up a ticket is, and whether the printed
code is legible at all. Both were first implemented as *ink coverage* inside the
QR rectangle: the code is roughly half black, and nothing else on the page is.

A test caught what that misses. Rendering a thumb over the QR box produced an
orientation confidence of **1.0** — the highest possible. A covering hand is
darker and flatter than a QR code, so "how much ink is here" ranked the one
frame the scanner must reject as its most confident reading.

**Decision.** Score the mean difference between *neighbouring* samples instead.
A QR code alternates at every step; a hand, a shadow, or a ruled box drawn
across the same area does not. Measured on rendered frames: **0.84** for a
printed code against **0.08** for the blank half of the page and **0.007** for a
covered one.

This yields two separate numbers, and they answer different questions.
`orientationConfidence` is the *margin* between the two candidate rotations —
which way up. `qrContrast` is the *absolute* score — whether the code can be
seen. Only the second gates capture, because a capture whose code the backend
cannot read arrives with nothing to attribute it to.

`QR_OBSCURED` is deliberately the lowest-priority message in
`feedback.ts`. A dim, smeared or steeply angled frame also produces an
unreadable code, and "uncover the code" is useless advice when the real problem
is the light. The message is reserved for the case where framing, exposure and
focus have all passed and the code still cannot be resolved — which does mean
something is on top of it.

---

## D-014 — Duplicate detection hashes the printed code, never the page

**Status:** Accepted (Phase 4)

Every ticket in a class is printed from the same template. A perceptual hash of
the whole page is therefore nearly identical for forty different children's
work, and a scanner deduplicating on it would refuse every ticket after the
first — silently, as an "already scanned" message.

**Decision.** The 64-bit difference hash is taken over the **QR rectangle
alone**, the one region guaranteed to differ between tickets because it encodes
the ticket id. Handwriting is excluded: it varies for reasons that have nothing
to do with identity, and two blank tickets are not the same ticket.

Two implementation details turned out to be load-bearing:

- **Cells are area-averaged, not point-sampled.** A QR code is the highest
  frequency thing on the page. Point sampling it on a 9×8 grid measures
  aliasing: the same ticket shifted five pixels hashed **21 bits** away, well
  past the duplicate threshold. Averaging each cell over its footprint measures
  module *density*, which is stable — the same shift now costs **3 bits**.
- **The hash is computed on the full-resolution capture**, by rescaling the
  homography solved at analysis resolution rather than re-solving it. At 480 px
  the printed code is not resolvable.

Measured separation on rendered tickets: same ticket moved or re-exposed, 0–5
bits; different codes, 12–23 bits. `duplicateHammingMax` is **8**, sitting in
that gap. It is deliberately biased toward the safe failure: a missed duplicate
is caught downstream by the removal gate and by the backend's per-session
unique constraint, whereas a false duplicate silently discards a child's work.

When `BarcodeDetector` is available the decoded ticket id takes precedence — an
exact answer beats a similarity score. It is absent in Safari, so it is treated
strictly as a bonus.

---

## D-015 — Compose evidence per question, never send a whole ticket

**Status:** Accepted (Phase 7)

Phase 6 deliberately stores the six template regions independently. Phase 7
keeps those source artifacts immutable and creates three lossless provider
images: work followed by answer for q1/q2, and choice followed by explanation
for q3. Crops stay at native normalized-template size and are separated only by
white space; no label text or pixels from another question are introduced.

This preserves the existing one-image provider contract while giving the model
all and only the evidence needed for one conclusion. Sending a whole corrected
page would add unrelated handwriting and invite the model to associate an
answer with the wrong question. Sending only the working region would silently
discard the dedicated answer box.

---

## D-016 — Ticket processing is explicit, synchronous and idempotent

**Status:** Accepted (Phase 7)

`POST /tickets/{ticket_id}/process` atomically claims a `RECEIVED` ticket,
processes q1→q2→q3 sequentially, and persists three results plus an append-only
stage trace. Terminal tickets return the stored results unchanged; a second
request while the ticket is `PROCESSING` receives a safe conflict response.

Synchronous execution keeps the API boundary observable while the browser's
durable queue owns background dispatch, reconnect retry and reconciliation. It
also makes the current cost explicit: the measured warm three-question run is
about 14.9 s, almost all Ollama latency. Concurrency remains configurable but
defaults to 1 to protect the 16 GB target laptop.
