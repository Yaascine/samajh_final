# Samajh project instructions

## Purpose

Samajh is a local-first Grade 5 fraction misconception radar. It scans
anonymous handwritten exit tickets, keeps uncertain work for teacher review,
and produces evidence-backed English or Urdu reteach material. It is not a
grader. Never fabricate a transcription, classification, health state, or
classroom statistic.

## Stack

- Next.js 16, React 19 and TypeScript in `apps/web`
- FastAPI, SQLModel and SQLite in `apps/api`
- Pure scanner and offline-queue logic in `packages/scanner-core`
- Versioned print/crop geometry in `packages/ticket-templates`
- Optional local Ollama `qwen3-vl:8b`; Demo Mode works without it

## Essential commands

```bash
./scripts/setup.sh                    # install and migrate
./scripts/dev.sh                      # API + web development servers
./scripts/verify.sh                   # complete model-free verification
./.venv/bin/python scripts/migrate.py # database migrations
```

Run a focused backend test with `.venv/bin/python -m pytest -q PATH`. Run a
focused TypeScript test with `pnpm --filter @samajh/scanner-core test -- FILE`.

## Architecture rules

- Preserve the local-first boundary. The browser talks to same-origin `/api`,
  FastAPI talks to SQLite/local files, and only FastAPI talks to Ollama.
- Never put auth tokens in localStorage. FastAPI is the authority for roles,
  expiry and teacher ownership.
- Never add student names to tickets, QR payloads, models, logs or UI.
- Every conclusion must link to evidence. Below-threshold results go to review.
- Model failures must abstain; mock/demo providers must stay visibly labelled.
- Keep ticket geometry in `packages/ticket-templates`, not application code.
- Keep scanner decisions pure and tested in `packages/scanner-core`.
- Use additive Alembic migrations. Never delete or replace a user's SQLite
  database during migration.

## Code conventions

- Python modules/functions use snake_case; models/classes use PascalCase.
- React components use PascalCase; hooks and utilities use camelCase.
- API request/response shapes belong in `routers/schemas.py` or shared types.
- Convert internal failures to safe user messages; do not return paths or
  tracebacks.
- Match existing bilingual behavior and verify both LTR and RTL layouts.
- Add regression tests with every behavior change.

## Where to work

| Task | Start here |
| --- | --- |
| Page or navigation | `apps/web/app`, `apps/web/components/AppFrame.tsx` |
| Camera behavior | `apps/web/lib/useScanner.ts`, `packages/scanner-core` |
| API endpoint | `apps/api/samajh_api/routers` |
| Authentication | `apps/api/samajh_api/services/auth.py` |
| Image pipeline | `apps/api/samajh_api/pipeline/images.py` |
| AI provider | `apps/api/samajh_api/ai` |
| Misconception rules | `apps/api/samajh_api/rules` |
| Database model/migration | `models/entities.py`, `apps/api/alembic/versions` |

## Current priorities

Read `docs/HANDOFF.md` before changing code. The highest-value unfinished work
is physical printed-ticket phone acceptance, followed by a labelled
multi-student accuracy corpus. Green synthetic tests do not complete either
gate. Do not tune scanner thresholds from a laptop display.

Before handing off a change, run `./scripts/verify.sh`, update relevant docs,
and state separately what was tested with fixtures, a browser, a phone, and a
real model.
