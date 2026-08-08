# Samajh — architecture

Samajh answers one question for a Grade 5 mathematics teacher in Pakistan:

> What did this classroom misunderstand, what evidence supports that, and what
> should I reteach before moving on?

It is not a grader and not a replacement for the teacher. Every conclusion it
draws must be traceable to a photograph of a student's own handwriting, and it
must abstain rather than guess.

## Shape of the system

```
Phone camera (browser)                     MacBook (localhost)
┌──────────────────────────────┐          ┌────────────────────────────────┐
│ Next.js PWA                  │          │ FastAPI                        │
│  • scanner state machine     │  HTTPS   │  • upload validation           │
│  • OpenCV.js quad detection  │ ───────► │  • perspective correction      │
│  • quality gates (blur/glare)│  WebP    │  • QR decode → template        │
│  • auto-capture, no shutter  │  ≤150 KB │  • region cropping → evidence  │
│  • IndexedDB offline queue   │ ◄─────── │  • rule engine + confidence    │
│  • radar / evidence / review │  JSON    │  • SQLite                      │
└──────────────────────────────┘          └───────────────┬────────────────┘
                                                          │ HTTP, localhost
                                                  ┌───────▼────────┐
                                                  │ Ollama          │
                                                  │ qwen3-vl:8b     │
                                                  └─────────────────┘
```

Nothing leaves the laptop. There is no cloud tier, no broker, no external AI
service. See [D-001](DECISIONS.md) for why this departs from the PRD's stack.

## Product and trust boundary

The public Next.js routes are `/`, `/login`, and `/privacy`. Every teacher and
administrator route is checked at the Next proxy for a session-cookie
presence, then checked authoritatively by FastAPI. The browser never stores an
auth token in localStorage.

Authentication is deliberately local and conventional:

1. Passwords are hashed with Argon2id parameters supplied by `argon2-cffi`.
2. Login creates 48 bytes of random URL-safe entropy. Only its SHA-256 digest
   is stored in `login_session`.
3. The opaque value is returned in an HTTP-only, SameSite=Lax cookie. Secure
   cookies are enabled through `SAMAJH_SECURE_COOKIES` on trusted HTTPS.
4. FastAPI resolves expiry and account status for every protected request.
5. ID-based session, ticket, result, and teacher routes enforce teacher
   ownership. Administrator APIs use a separate role dependency.
6. Login, logout, account creation, disabling, password reset, job retry, and
   system changes write `audit_event` rows without credentials or tokens.

The authenticated web shell provides a desktop sidebar and mobile bottom
navigation. It owns identity, language and direction, API/Ollama state, and
logout. The scanner remains a full-viewport capture surface, but is entered
from the session workflow and requires a classroom session selection.

## Layers

### 1. Capture (browser)

An explicit state machine drives capture, not a web of React effects:

```
IDLE → REQUESTING_PERMISSION → INITIALIZING_CAMERA → SEARCHING
     → PAPERS_DETECTED → CHECKING_QUALITY → HOLD_STEADY → CAPTURING
     → PROCESSING_CAPTURE → CAPTURED → WAITING_FOR_REMOVAL → COOLDOWN → SEARCHING
```

Analysis runs on downscaled frames every 150–250 ms. A full-resolution frame is
pulled only at the moment of capture. Quality gates (blur, brightness, glare,
completeness, perspective, size, stability) all live in `packages/scanner-core`
as pure functions so they are unit-testable without a camera.

Capture is automatic. The teacher shows a paper, holds it still for ~800 ms,
and it is taken. A manual shutter exists only as an accessibility fallback.

### 2. Offline queue (browser)

Captures are written to IndexedDB **before** any upload is attempted. The queue
survives refresh, retries on reconnect, and never silently discards an image:

```
CAPTURED_LOCALLY → PENDING_UPLOAD → UPLOADING → RECEIVED
                                  → UPLOAD_FAILED (bounded backoff + manual retry)
RECEIVED → PROCESSING → PROCESSED | NEEDS_REVIEW | PROCESSING_FAILED
```

The browser uses same-origin `/api` requests, proxied by Next.js to the local
FastAPI process, so an HTTPS phone scanner never downgrades to mixed-content
HTTP. A stable client capture id makes multipart replay idempotent. Status
polling reconciles refreshes and lost responses; local AI concurrency remains
one by default while uploads may overlap.

### 3. Image pipeline (backend)

Per ticket: validate → store original → detect page → perspective-correct →
normalise rotation → decode QR → resolve template → resize to template
dimensions → crop configured regions → save evidence crops → record quality
metadata.

Crop rectangles live in versioned template definitions
(`packages/ticket-templates`), never inline in application code.

### 4. Extraction (AI)

One question-scoped evidence image per request. The pipeline stores six source
crops and composes only `q1_work + q1_answer`, `q2_work + q2_answer`, or
`q3_choice + q3_explanation` into a neutral lossless PNG. No pixels from a
different question are sent. The model is asked *only* to transcribe. It is
explicitly instructed not to solve, correct, or complete the student's work,
because a "helpful" model silently repairs the very mistake we are hunting.

The response parser is the trust boundary. It handles the observed
`content`-empty / `thinking`-populated shape, Markdown fences, surrounding
prose, and draft-then-corrected traces. Failure raises rather than returning a
plausible fabrication.

Processing is explicitly started with
`POST /tickets/{ticket_id}/process` and runs synchronously. An atomic
`RECEIVED → PROCESSING` claim prevents two requests from producing duplicate
results; completed tickets return their existing three results idempotently.
The browser's durable queue dispatches this work in the background, retries
after reconnect, and reconciles server state after refresh or lost responses.

### 5. Classification (deterministic)

Python rules over the parsed transcription decide the category. See
[D-006](DECISIONS.md). The rule engine returns a stable `rule_id` so a
conclusion can be explained months later.

### 6. Confidence and abstention

Combined confidence blends image quality, template/QR confidence, extraction
readability, uncertain-character count, parse validity, rule match strength,
and work↔answer consistency. Below `SAMAJH_CONFIDENCE_THRESHOLD` (0.85) the
result becomes `NEEDS_TEACHER_REVIEW` and is excluded from radar percentages
until a human rules on it.

### 7. Teacher review and radar

The radar aggregates only *confirmed* results. Every bar opens onto the
individual tickets behind it, and every ticket shows its evidence crop next to
the extracted text. Overrides are recorded in `TeacherOverride` — both to keep
an audit trail and to satisfy the PRD's "corrections fed back as training
signal".

### 8. Administration

The local administrator can create and disable teacher accounts, reset
passwords, inspect recent processing events, retry failed ticket jobs, and
change persisted Ollama model, queue concurrency, and image-retention values.
Health and summary endpoints derive their counts from SQLite and local disk;
the UI does not invent operational statistics.

## Repository layout

```
apps/
  web/                 Next.js App Router PWA
  api/                 FastAPI service
    samajh_api/
      ai/              provider adapters, prompts, response parsing
      pipeline/        image processing stages
      rules/           deterministic fraction rule engine
      models/          SQLModel entities
      routers/         HTTP endpoints
      core/            config
    tests/
packages/
  contracts/           types shared between web and api
  scanner-core/        camera state machine + quality metrics (pure TS)
  ticket-templates/    versioned ticket definitions + crop regions
  shared-config/       thresholds, lint/ts config
data/                  SQLite db, uploads, corrected, evidence, batches, demo
docs/                  this directory
scripts/               setup, seed, health, proof-of-concept CLIs
```

## Privacy

No student names anywhere — in the database, the QR payload, or the UI.
Identity is an anonymous ticket code plus an optional seat number. Images stay
on local disk and are purged after `SAMAJH_IMAGE_RETENTION_DAYS` (30). No
analytics, no third-party scripts, no external AI calls.

## Performance envelope (measured, Phases 1 and 7)

| Quantity | Value |
| --- | --- |
| Cold first request (model load) | ~21.3 s |
| Warm request per evidence crop | ~3.4 s |
| Determinism at `temperature: 0` | byte-identical across 3 runs |
| Three-question manifest run (warm, 2026-08-06) | **14.881 s total** |
| Image preparation | **15.299 ms** |
| Ollama time (three requests) | **14.775 s** |
| Deterministic rules | **2.401 ms** |

A 3-question ticket currently costs roughly 15 s of warm model time. Concurrency
stays at 1 by default (`SAMAJH_AI_MAX_CONCURRENCY`); parallel 8B vision
requests on 16 GB unified memory swap rather than parallelise. `keep_alive` of
10 m keeps the model resident across a scanning session so only the first
ticket of a session pays the load cost.
