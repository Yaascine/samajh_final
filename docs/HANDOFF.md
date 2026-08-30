# Maintainer handoff

This guide is for the next person or coding agent continuing Samajh. Read the
root README first. The repository is a working local MVP, not a completed
classroom validation study.

## Start here

1. Follow **Easiest start: Demo Mode without a model** in `README.md`.
2. Run `./scripts/verify.sh` before editing anything.
3. Launch Demo Mode and walk through dashboard → session → review → radar →
   lesson → report.
4. Read `docs/TESTING.md` before touching camera thresholds.
5. Read `docs/DECISIONS.md` before adding cloud infrastructure or AI.

## Technology map

| Layer | Technology | Responsibility |
| --- | --- | --- |
| Web | Next.js 16, React 19, TypeScript | Pages, auth shell, scanner and queue UI |
| Scanner | Pure TypeScript + browser APIs | Detection, quality gates, state and IndexedDB sync |
| API | FastAPI and Pydantic | Protected REST API and orchestration |
| Data | SQLModel, SQLite, local folders | Accounts, sessions, results, events and images |
| Vision | OpenCV and Pillow | Perspective correction, QR/crop preparation |
| AI | Optional Ollama `qwen3-vl:8b` | Question-scoped handwriting transcription |
| Rules | Deterministic Python | Misconception classification and confidence |

## Key entry points

- `apps/web/app/layout.tsx`: global providers and authenticated application shell
- `apps/web/components/AppFrame.tsx`: teacher/admin navigation and role guard
- `apps/web/app/scan/Scanner.tsx`: browser scanning surface
- `apps/web/lib/useScanner.ts`: scanner orchestration
- `apps/web/lib/useQueueSync.ts`: durable capture synchronization
- `apps/api/samajh_api/main.py`: FastAPI entry point and protected router wiring
- `apps/api/samajh_api/routers/api.py`: teacher workflow endpoints
- `apps/api/samajh_api/routers/auth.py`: login/session endpoints
- `apps/api/samajh_api/routers/admin.py`: administrator endpoints
- `apps/api/samajh_api/services/processing.py`: ticket processing transaction
- `apps/api/samajh_api/ai/factory.py`: runtime provider selection
- `apps/api/samajh_api/models/entities.py`: persistent data model
- `packages/scanner-core/src/thresholds.ts`: calibrated scanner thresholds
- `packages/ticket-templates/grade5-fractions-unlike-v1.json`: print/crop geometry

## Request lifecycle

```text
camera frame
  → scanner-core quality decision
  → browser IndexedDB queue
  → Next.js /api proxy
  → authenticated FastAPI upload
  → corrected image + QR + evidence crops
  → Ollama transcription OR manual review
  → deterministic rules + confidence
  → SQLite result
  → teacher review
  → confirmed radar and lesson
```

Authentication is checked twice: Next middleware redirects obvious anonymous
page visits, while FastAPI authoritatively resolves the HTTP-only cookie,
account status, role and teacher ownership for protected requests.

## What requires no model

- The full synthetic Demo Mode
- Authentication and administrator workflows
- Printing, UI, queue and most image-pipeline tests
- Deterministic classification tests
- Fallback lessons
- All default CI checks

Use `SAMAJH_AI_PROVIDER=manual` when Ollama is unavailable. Do not use `mock`
for real uploads; it exists for deterministic tests and labelled demos.

Claude Code or another coding assistant can work on the source without Ollama.
It cannot validate real local handwriting extraction unless a compatible
vision runtime is installed or a new provider is deliberately implemented.

## Prioritized remaining work

### P0: physical printed-ticket acceptance

This is the release blocker.

1. Print the production template at 100% scale on A4 landscape.
2. Fill several tickets by hand.
3. Use a real phone over private LAN HTTPS.
4. Test single and 2–5 ticket batches in normal classroom light.
5. Record marker count, blur, brightness, clipping, QR contrast, fill ratio,
   duplicate distance, analysis time and FPS from `?debug=1`.
6. Add anonymized real-camera fixtures only with explicit permission.
7. Change a threshold only when measurements show the existing value is wrong.
8. Add a regression fixture/test for every threshold change.

Acceptance means all supported batch sizes capture reliably, bad frames are
rejected with useful instructions, duplicate tickets are not counted twice,
and no real work is lost after refresh or a brief disconnect.

### P0: handwriting accuracy study

1. Obtain permission for a labelled set of roughly 30 or more anonymous real
   tickets across multiple handwriting styles.
2. Define ground-truth transcription and misconception labels.
3. Report character/transcription error, category precision/recall,
   false-positive rate, abstention rate and latency.
4. Keep unreadable and uncertain samples in the denominator.
5. Tune prompts/rules only on a development split; report a held-out result.

One successful photograph already in the historical test notes is only a smoke
test and must not be converted into an accuracy claim.

### P1: signed native packaging and field operations

- The production source launcher, portable app-data paths, first-run setup,
  health/smoke checks, logs, safe stop, and backup/restore docs are complete.
- A signed `.dmg`, `.msi`, and distribution package are not provided.
- Keep the host awake during classroom sessions and verify private LAN HTTPS
  plus secure cookies on each target phone.
- Decide whether serialized processing time for a full class is acceptable;
  optimize only after measuring the actual target machine.

### P2: broader product scope

- Add more topics/templates only after the fraction workflow is validated.
- Improve accessibility with a keyboard/screen-reader pass.
- Add end-to-end browser coverage for critical teacher/admin journeys.
- Consider a packaged desktop experience after local operations are stable.

## If adding a cloud AI provider

This is an architecture and privacy change, not a configuration tweak.

1. Add an explicit provider in `apps/api/samajh_api/ai` behind the existing
   `AIProvider` interface.
2. Keep API keys server-side and gitignored.
3. Preserve one question-scoped image per request and strict schema parsing.
4. Preserve abstention after malformed, unavailable or low-confidence output.
5. Update the privacy page and obtain approval before any student image leaves
   the local network.
6. Add transport tests that never make paid calls in default CI.
7. Label the provider truthfully in health and lesson UI.

## Common tasks

| Goal | Command or location |
| --- | --- |
| Install/migrate | `./scripts/setup.sh` |
| Production launch | platform `Start-Samajh` file |
| Production stop | platform `Stop-Samajh` file |
| Development API + web | `./scripts/dev.sh` |
| Other production ports | `SAMAJH_WEB_PORT=3001 SAMAJH_API_PORT=8001 ./start-samajh.sh` |
| Create first admin | browser `/setup` (CLI fallback: `scripts/create_admin.py`) |
| Run everything | `./scripts/verify.sh` |
| Backend tests | `./.venv/bin/python -m pytest -q apps/api/tests` |
| Frontend/scanner tests | `pnpm test` |
| Typecheck | `pnpm -r typecheck` |
| Build | `pnpm build` |
| Create a migration | `cd apps/api && ../../.venv/bin/alembic revision -m "message"` |
| Apply migrations | `./.venv/bin/python scripts/migrate.py` |

## Definition of done

A change is done only when:

- relevant regression tests exist and pass,
- `./scripts/verify.sh` passes,
- database changes use an additive migration,
- English and Urdu/RTL behavior remain usable,
- no secrets, local databases, certificates or student images are tracked,
- mock/synthetic results stay visibly labelled, and
- the handoff states whether verification used fixtures, a browser, a physical
  phone, real printed paper and/or a real model.
