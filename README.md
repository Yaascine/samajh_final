# Samajh (سمجھ)

Samajh is a local-first classroom tool for finding Grade 5 fraction
misconceptions from anonymous handwritten exit tickets. A teacher prints the
tickets, scans them with a phone, reviews uncertain transcriptions, sees a
class misconception radar, and opens a focused English or Urdu reteach lesson.

The application is a working, tested MVP. Its deterministic Demo Mode works
without any AI model. Real handwriting processing currently uses a local
Ollama vision model and still needs physical classroom validation before it
should be trusted with real student work.

## What is implemented

- Secure local teacher and administrator accounts
- Argon2 password hashes and opaque HTTP-only session cookies
- Desktop and mobile English/Urdu interface with RTL support
- Printable anonymous Grade 5 fraction tickets
- Single-ticket and 2–5 ticket camera scanning
- Browser-side IndexedDB upload queue with reconnect and retry behavior
- Local image correction, QR decoding, evidence cropping and retention
- Local Ollama transcription with deterministic misconception rules
- Confidence-based abstention and teacher review
- Class radar, evidence views, corrections, lessons, reports and CSV export
- Administrator user management, health, job retry and system settings
- Clearly labelled synthetic Demo Mode that does not require Ollama

## Project status

| Area | Status |
| --- | --- |
| Public, teacher and administrator UI | Implemented |
| Authentication and authorization | Implemented and tested |
| Demo Mode without an AI model | Implemented and tested |
| Offline browser queue | Implemented and tested |
| Local Ollama integration | Implemented; one real handwriting smoke test passed |
| Real printed-ticket camera acceptance | **Not completed** |
| Multi-student handwriting accuracy study | **Not completed** |
| Packaged production installer/service | **Not completed** |

Do not describe the scanner or handwriting recognition as classroom-reliable
until the two physical validation gates above have passed. See
[Maintainer handoff](docs/HANDOFF.md) for the prioritized remaining work.

## How the system works

```text
Phone or laptop browser
        │
        │ same-origin HTTP/HTTPS
        ▼
Next.js web application
        │
        │ /api proxy
        ▼
FastAPI ─────► SQLite and local image folders
        │
        └────► Ollama qwen3-vl:8b (optional for Demo Mode)
```

1. Next.js provides the interface and camera scanner.
2. Captures are saved in IndexedDB before upload, so a refresh or brief network
   interruption does not silently discard them.
3. FastAPI validates and straightens each image, decodes the ticket QR, and
   creates question-specific evidence crops.
4. With Ollama enabled, the vision model transcribes one question crop at a
   time. It is instructed not to solve or correct the student's mathematics.
5. Deterministic Python rules classify the transcription. Low-confidence work
   is held for teacher review and excluded from radar percentages.
6. SQLite stores accounts, sessions, tickets, results, corrections and audit
   events. Student names are never collected.

## Easiest start: Demo Mode without a model

This is the recommended first path for a new collaborator. It exercises login,
sessions, review, radar, lessons and reports with clearly labelled synthetic
data. Ollama is not required.

### 1. Install prerequisites

- [Git](https://git-scm.com/downloads)
- [Node.js 22 or newer](https://nodejs.org/)
- Python 3.11 or newer
- `pnpm` 11, enabled with `corepack enable`

Windows users should use [WSL 2 with Ubuntu](https://learn.microsoft.com/windows/wsl/install).
Run every command below inside the Ubuntu terminal and clone the project into
the Linux home directory, not `/mnt/c`, for faster installs.

### 2. Clone and set up

```bash
git clone https://github.com/Yaascine/samajh.git
cd samajh
corepack enable
./scripts/setup.sh
```

The setup script:

- creates `.venv`,
- installs Python and pnpm dependencies,
- creates a local `.env` from `.env.example`, and
- migrates a new local SQLite database.

It does not download an AI model or create a default password.

### 3. Select no-model mode

Open `.env` in a text editor and change:

```dotenv
SAMAJH_AI_PROVIDER=manual
```

`manual` is the honest no-model mode: real uploads are sent for teacher review
instead of receiving invented transcriptions. The labelled Demo Mode still
contains deterministic synthetic results.

### 4. Create the first administrator

```bash
./.venv/bin/python scripts/create_admin.py --username admin
```

Enter a password of at least 12 characters twice. No characters appear while
typing the password; that is normal.

### 5. Start Samajh

```bash
./scripts/dev.sh
```

Open [http://localhost:3000/login](http://localhost:3000/login), sign in as the
administrator, open **Teachers**, and create a teacher account. Sign out, sign
in as that teacher, and choose **Launch Demo Mode** on the dashboard.

If port 3000 is already occupied:

```bash
WEB_PORT=3001 ./scripts/dev.sh
```

Press `Ctrl+C` in the terminal to stop both the web and API processes.

## Optional: enable real local handwriting AI

Claude, ChatGPT or Claude Code can help modify this repository, but they are
not automatically the runtime vision model used by Samajh. The implemented
runtime integration is Ollama.

1. Install [Ollama](https://ollama.com/download).
2. Download the model (about 6 GB):

   ```bash
   ollama pull qwen3-vl:8b
   ```

3. Change `.env` to:

   ```dotenv
   SAMAJH_AI_PROVIDER=ollama
   OLLAMA_MODEL=qwen3-vl:8b
   ```

4. Start Ollama if it is not already running:

   ```bash
   ollama serve
   ```

5. Start Samajh with `./scripts/dev.sh`.

The first model request may take 30–40 seconds. Warm processing is roughly
15 seconds for a three-question ticket on the original 16 GB Apple Silicon
test machine. AI concurrency intentionally defaults to one.

To use a hosted model such as Anthropic Claude instead, a maintainer must add a
new provider adapter and make an explicit privacy decision. Do not send student
images to a cloud service merely by inserting an API key.

## Everyday workflow

1. Administrator creates teacher accounts.
2. Teacher creates a class and session.
3. Teacher prints tickets at **100% scale, A4 landscape**. Do not use “fit to
   page.”
4. Students complete anonymous tickets.
5. Teacher opens the session scanner on a phone and captures single tickets or
   batches of two to five.
6. The browser queue uploads each capture and starts processing.
7. Teacher resolves anything in **Review**.
8. Confirmed results appear in the radar.
9. Teacher opens the generated or fallback lesson and exports the report.

## Phone camera setup

Browsers allow camera access only from a secure context. `localhost` works on
the laptop, but a phone cannot use the camera at plain
`http://192.168.x.x:3000`.

For real student work, create and trust a private LAN certificate with
`mkcert`; keep FastAPI bound to `127.0.0.1`. Full instructions are in
[Testing: physical phone setup](docs/TESTING.md#testing-the-scanner-on-a-physical-phone).

`scripts/phone_test.sh` creates a public Cloudflare test URL. Use it only with
blank paper or synthetic Demo Mode data. Images sent through that URL leave
the local network.

## Configuration

Copy `.env.example` to `.env` and edit local values. Important settings:

| Variable | Purpose | Default |
| --- | --- | --- |
| `SAMAJH_AI_PROVIDER` | `ollama`, `manual`, or labelled test-only `mock` | `ollama` |
| `OLLAMA_MODEL` | Local Ollama vision model | `qwen3-vl:8b` |
| `SAMAJH_AI_MAX_CONCURRENCY` | Simultaneous model requests | `1` |
| `SAMAJH_CONFIDENCE_THRESHOLD` | Below this, require teacher review | `0.85` |
| `SAMAJH_IMAGE_RETENTION_DAYS` | Local image retention | `30` |
| `SAMAJH_SESSION_HOURS` | Login session lifetime | `12` |
| `SAMAJH_SECURE_COOKIES` | Require HTTPS for login cookies | `false` locally |

Never commit `.env`, local databases, certificates, student captures or API
keys. They are excluded by `.gitignore`.

## Verification

Run the complete local verification suite:

```bash
./scripts/verify.sh
```

This runs:

- 245 FastAPI/Python tests (two real-Ollama tests remain opt-in),
- 207 scanner and route-protection tests,
- TypeScript type checking,
- Python byte-compilation,
- the production Next.js build, and
- a migration against a new temporary SQLite database.

The explicit real-model test never substitutes mock data:

```bash
cd apps/api
SAMAJH_RUN_OLLAMA_INTEGRATION=1 ../../.venv/bin/python -m pytest -q -s \
  tests/test_real_ollama_integration.py
```

GitHub Actions runs the model-free test, typecheck, build and migration gates
for every push and pull request.

## Repository map

```text
apps/web/                 Next.js UI, authentication shell and camera scanner
apps/api/                 FastAPI, SQLite models, image pipeline and AI provider
packages/scanner-core/    Pure TypeScript scanner/queue state and algorithms
packages/ticket-templates/Versioned printable ticket layouts and crop regions
scripts/                  Setup, start, migration, demo and verification tools
docs/                     Architecture, decisions, testing and maintainer handoff
data/                     Local runtime data; sensitive contents are gitignored
```

Useful starting documents:

- [Maintainer handoff](docs/HANDOFF.md): remaining work and code entry points
- [Architecture](docs/ARCHITECTURE.md): trust boundaries and data flow
- [Testing](docs/TESTING.md): scanner fixtures and physical acceptance protocol
- [Decisions](docs/DECISIONS.md): why the implementation differs from the PRD
- [Product workflow](docs/PRODUCT_WORKFLOW.md): intended teacher experience
- [CLAUDE.md](CLAUDE.md): focused instructions for Claude Code or another agent

The original product brief is retained as `samajh_prd.pdf` for requirements
context. Where it conflicts with implemented local-first decisions, follow
`docs/DECISIONS.md` and the current source.

## Continuing with Claude or another coding agent

Open the cloned repository in the coding agent and begin with this prompt:

```text
Read README.md, CLAUDE.md, and docs/HANDOFF.md completely. Run
./scripts/verify.sh before changing code. Summarize the architecture and the
P0 acceptance gaps, then propose one bounded task. Do not claim physical phone,
real-paper, or real-model validation unless you actually perform it.
```

`CLAUDE.md` contains the source boundaries, conventions, safety rules and code
entry points. `docs/HANDOFF.md` contains the ordered remaining work. Ask the
agent to complete one item at a time, add regression tests, and rerun
`./scripts/verify.sh` before committing.

Because the repository is public, another person can always fork it and send a
pull request. To let a friend push branches directly, the repository owner must
also add that person's GitHub username under **Settings → Collaborators**.

## Troubleshooting

### `pnpm: command not found`

Install Node.js 22 or newer, then run:

```bash
corepack enable
corepack prepare pnpm@11.20.0 --activate
```

### Python cannot create `.venv`

On Ubuntu/WSL, install the venv package and retry:

```bash
sudo apt update
sudo apt install python3 python3-venv python3-pip
./scripts/setup.sh
```

### Port 3000 or 8000 is already in use

Choose different ports; the launcher keeps the proxy configuration aligned:

```bash
WEB_PORT=3001 API_PORT=8001 ./scripts/dev.sh
```

### The dashboard says Ollama is unavailable

That is expected in no-model mode. Set `SAMAJH_AI_PROVIDER=manual` in `.env`
and use Demo Mode, or install Ollama and the configured model.

### Login is impossible after a new setup

A default password is intentionally never created. Run:

```bash
./.venv/bin/python scripts/create_admin.py --username admin
```

Then create teacher accounts from the administrator interface.

### The phone camera does not open

Plain LAN HTTP is not a secure browser context. Follow the private `mkcert`
procedure in `docs/TESTING.md`; granting camera permission cannot override an
invalid or missing HTTPS certificate.

## Privacy and safety

- No student names are stored.
- Student images remain on the local machine in the supported architecture.
- The QR identifies an anonymous ticket, not a child.
- Images are configured for 30-day retention.
- Uncertain AI output is withheld from the radar until reviewed.
- Demo and mock results are visibly labelled and must never be presented as
  real student analysis.
- Ollama should never be exposed directly to the internet.

## Known limits

- Only the Grade 5 unlike-denominator fraction template is implemented.
- Real printed single and batch tickets have not passed the documented phone
  acceptance test under classroom lighting.
- One real handwriting image was transcribed correctly; this is not an
  accuracy rate. A labelled multi-student corpus is still required.
- Processing is local and serialized. The laptop must remain awake while the
  web app, API and model are in use.
- There is no packaged desktop installer or automatic operating-system service.

These limits are the intended next work, not hidden defects. Start with the
ordered checklist in [docs/HANDOFF.md](docs/HANDOFF.md).
