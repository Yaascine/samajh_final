# Samajh (سمجھ)

## 1. Project overview

Samajh is a local-first classroom tool for finding Grade 5 fraction misconceptions from anonymous handwritten exit tickets. A teacher prints tickets, captures them with a laptop or phone, reviews uncertain readings, sees a class misconception radar, and opens a focused English or Urdu reteach lesson.

This release candidate is installable from the repository on macOS, Windows, and Linux. Runtime data lives in the user's application-data directory, not in Git. Real handwriting is transcribed by the local `qwen3-vl:8b` Ollama model; deterministic Python rules—not the model—classify misconceptions.

Physical printed-paper validation with a real phone remains explicitly **pending**. Do not turn the successful software and real-model tests into a classroom accuracy claim.

## 2. One-click quick start

Install the prerequisites once, download or extract the repository, then launch:

- **macOS:** double-click `Start-Samajh.command`.
- **Windows:** double-click `Start-Samajh.bat`.
- **Linux:** double-click/run `start-samajh.sh` (mark it executable if the archive removed permissions).

The first run creates the Python environment, installs locked dependencies, migrates SQLite, builds the production Next.js app, checks Ollama, and opens `/setup`. Create the first administrator in the browser—there is no shared or default password. Later launches reuse completed setup and start much faster.

Stop with the matching `Stop-Samajh` file or `Ctrl+C` in the launcher window. See [INSTALL.md](INSTALL.md) for prerequisites and OS details.

## 3. Exact prerequisites

- Python **3.11, 3.12, or 3.13** with `venv`
- Node.js **20.9+** (Node 22 LTS recommended)
- Corepack/pnpm (`corepack enable`)
- Git only when cloning rather than downloading an archive
- Optional for real handwriting: [Ollama](https://ollama.com/download) and about 6 GB free for `qwen3-vl:8b`

The launcher detects missing or unsupported tools and prints an actionable message. Ollama is optional for setup and Demo Mode; Python and Node are required because this repository is a source distribution, not a native binary bundle.

## 4. First-run behavior

On first launch Samajh:

1. creates `.venv` with a supported Python;
2. installs `apps/api/requirements.txt` and the frozen pnpm lockfile;
3. creates an untracked `.env` when absent;
4. creates/migrates the database in the platform app-data folder;
5. creates uploads, corrected images, evidence, logs, and runtime folders there;
6. builds and starts production FastAPI and Next.js servers;
7. checks Ollama and offers to pull `qwen3-vl:8b` in an interactive terminal;
8. opens the first-admin setup page.

An older `data/samajh.db` installation is copied safely to the new app-data location once; originals are left untouched. Dependency and source hashes prevent needless installs/builds on later launches.

## 5. Normal launch behavior

Normal launches run migrations, verify the build/setup hashes, start FastAPI on loopback, start the production web app, health-check both, and open the login page. They do not run dev servers, watchers, or hot reload. The launcher refuses to kill unrelated processes or take occupied ports.

Keep the launcher window open while using Samajh. Local processing is serialized by default so the 8B model remains usable on a 16 GB laptop. A ticket request has a bounded six-minute proxy/client window; failures stay retryable and are never converted into invented answers.

## 6. Data and logs

Default private storage:

| OS | Location |
| --- | --- |
| macOS | `~/Library/Application Support/Samajh` |
| Windows | `%LOCALAPPDATA%\Samajh` |
| Linux | `$XDG_DATA_HOME/samajh` or `~/.local/share/samajh` |

The folder contains `samajh.db`, local images/evidence, generated output, `logs/`, and launcher state. Override it with `SAMAJH_DATA_DIR` for portable/testing use. Back up and restore the entire folder while Samajh is stopped; SQLite and its evidence paths belong together.

Logs are `logs/api.log`, `logs/web.log`, and, when Samajh started it, `logs/ollama.log`. No student names are collected; ticket codes are anonymous.

## 7. Ollama/model behavior

With Ollama and `qwen3-vl:8b` available, each question-specific evidence crop is transcribed locally. Prompts forbid solving or correcting student work, strict JSON is parsed at the trust boundary, and deterministic rules classify the transcription.

If Ollama is missing, stopped, incompatible, or the model is absent:

- Samajh still starts;
- setup, accounts, printing, sessions, Demo Mode, review, reports, and fallback lessons remain usable;
- real uploads become review-safe instead of receiving fabricated classifications;
- health pages show the exact AI state and recovery action.

Install later with `ollama pull qwen3-vl:8b`, then restart or use the health retry action. Never expose Ollama to the internet.

## 8. First admin creation

The browser setup route creates exactly one initial administrator and signs it in with an HttpOnly cookie. Usernames are normalized, passwords require at least 12 characters, and Argon2id hashes are stored—never plaintext. A database sentinel plus the zero-account check prevents a second first-admin race. After setup, the endpoint permanently refuses further creation.

Administrators create teacher accounts under **Admin → Teachers**. Temporary teacher passwords must be changed at first login. The legacy `scripts/create_admin.py` command follows the same zero-account restriction for recovery/terminal installs.

## 9. Teacher workflow

1. Sign in and select English or Urdu/RTL.
2. Create/select a class and session.
3. Print anonymous tickets at **100% scale, A4 landscape**—do not use “fit to page.”
4. Capture one ticket or batches of two to five, or use the upload fallback.
5. Continue scanning while the durable IndexedDB queue uploads and processes earlier captures.
6. Resolve uncertain evidence in **Review**.
7. Inspect and confirm the evidence-backed class radar.
8. Generate/open the five-minute reteach lesson.
9. Open the report or export CSV.

Every radar conclusion links back to the relevant crop. Low-confidence results are excluded until a teacher decides them. See [docs/PRODUCT_WORKFLOW.md](docs/PRODUCT_WORKFLOW.md).

## 10. Phone scanning and upload fallback

Open a session and choose **Open phone scanner**. Samajh shows a session-specific QR code and same-LAN address. The desktop server listens on the LAN for the web UI, while FastAPI and Ollama remain loopback-only.

Camera APIs require a trusted secure context. A plain `http://192.168…` phone link can open the page but normally cannot start the camera. Configure a trusted private HTTPS URL with `SAMAJH_SCANNER_BASE_URL`; the system status page reports whether camera capture is ready. The same page always offers file/photo upload, which sends the selected image through the identical upload, correction, evidence, AI, rule, review, radar, lesson, and report pipeline.

Do not use a public tunnel with student work. The private-certificate procedure and physical acceptance checklist are in [docs/TESTING.md](docs/TESTING.md).

## 11. Demo mode

**Launch Demo Mode** creates clearly labelled synthetic Grade 5 fraction data so judges can exercise review, radar, lessons, and reports without Ollama or paper. Demo results are never presented as student captures or real AI output.

The admin-only reset removes only the exact fixture demo sessions/classes and `data/demo` artifacts after typing `RESET DEMO DATA`. It does not wipe accounts, ordinary sessions, or the whole application-data directory.

## 12. Admin workflow

Administrators can create/disable teachers, reset temporary passwords, inspect audit and processing events, retry failed jobs, review backend/frontend/database/storage/Ollama/model/scanner health, change persisted local runtime settings, and reset fixture demo data. Ordinary teacher routes are ownership-scoped; admin APIs require the administrator role.

## 13. Architecture

```text
Phone/laptop browser
  → Next.js production UI + durable IndexedDB queue
  → same-origin /api proxy
  → FastAPI on 127.0.0.1
  → SQLite + private local image/evidence folders
  → Ollama qwen3-vl:8b on 127.0.0.1 (optional)
  → deterministic rules + confidence/abstention
  → review → radar → lesson/report
```

FastAPI is the authorization and data boundary. Next middleware improves navigation but is not trusted for security. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/DECISIONS.md](docs/DECISIONS.md).

## 14. Verification

Run the model-free release gate:

```bash
./scripts/verify.sh
```

Run installed-service smoke checks while Samajh is open:

```bash
./.venv/bin/python scripts/smoke_test.py
```

Run the explicitly opt-in real model tests from `apps/api`:

```bash
SAMAJH_RUN_OLLAMA_INTEGRATION=1 \
SAMAJH_REAL_IMAGE_PATH=/path/to/authorized-handwritten-photo.jpg \
../../.venv/bin/python -m pytest -q -s tests/test_real_ollama_integration.py
```

The default suite never disguises a mock as a real model. Browser, responsive, accessibility, clean-install, production proxy, and physical phone procedures are documented in [docs/TESTING.md](docs/TESTING.md).

## 15. Troubleshooting

The launcher usually prints the recovery step directly. Common fixes:

- enable pnpm with `corepack enable`;
- install a supported Python with `venv` support;
- free ports 3000/8000 or set `SAMAJH_WEB_PORT`/`SAMAJH_API_PORT`;
- run `ollama pull qwen3-vl:8b` when the model is missing;
- use file/photo upload when a phone camera is blocked by plain LAN HTTP;
- inspect the app-data `logs/` directory if a service exits.

See [TROUBLESHOOTING.md](TROUBLESHOOTING.md) for exact commands and safe reset guidance.

## 16. Privacy and security

- no student names, cloud AI, analytics, trackers, or third-party scripts;
- images, evidence, accounts, audit records, and SQLite stay in private local app storage;
- anonymous QR payloads never identify a child;
- Argon2id password hashes and opaque HttpOnly, SameSite login cookies;
- authoritative server-side role and ownership checks;
- retained originals plus question-scoped crops for auditability;
- configurable 30-day image retention and explicit uncertainty abstention;
- `.env`, databases, images, logs, certificates, and local runtime state are gitignored.

A public tunnel changes the privacy boundary and is forbidden for student work. Hosted AI would require an explicit new adapter, privacy review, and consent—not merely an API key.

## 17. Known limits and physical validation status

- Only the Grade 5 unlike-denominator fraction template/topic is implemented.
- The real local model passed an authorized handwritten-photo smoke test and full three-crop production-fixture processing. One sample is not an accuracy rate.
- **Physical paper verification is pending:** a production ticket has not yet completed the documented print-at-100%, real-phone, private-HTTPS, classroom-light single/batch acceptance matrix.
- A multi-student labelled handwriting study is pending; no classroom CER/precision/recall claim is made.
- Camera access on a phone needs trusted HTTPS; file/photo upload is the supported fallback.
- Local inference is serialized and the laptop must remain awake.
- This is a cross-platform source installer/launcher, not a signed `.dmg`, `.msi`, or distro package.

For a four-minute presentation and honest claim wording, use [JUDGE_GUIDE.md](JUDGE_GUIDE.md).
