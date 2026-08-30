# Testing

## Running

```bash
cd apps/api && ../../.venv/bin/python -m pytest -q     # backend
cd ../.. && pnpm --filter @samajh/scanner-core test    # scanner + queue
pnpm -r typecheck && pnpm build
./.venv/bin/python scripts/poc_ollama.py               # live model smoke test
```

`poc_ollama.py --image /path/to/authorized-image` exits non-zero on extraction
failure, so it doubles as a pre-demo check without embedding a developer path.

Real-model integrations are opt-in and never silently substitute fixtures:

```bash
cd apps/api
SAMAJH_RUN_OLLAMA_INTEGRATION=1 \
  ../../.venv/bin/python -m pytest -q -s tests/test_real_ollama_integration.py
```

The first case reads an explicitly supplied handwritten photograph. The second
uploads a production ticket fixture, composes all three question-specific evidence images,
calls the real local model three times, persists results/events, and prints the
five latency measurements.

## Backend AI integration

`test_phase7_processing.py` uses an explicitly labelled scripted provider over
the real upload pipeline. It covers a successful three-question ticket,
the exact source-region composition, deterministic rule matches, confidence
abstention, original/current category preservation, unreadable work, missing
crops, timeout, Ollama unavailable, model missing, malformed output refusal,
rule/transcription disagreement, idempotent reprocessing, active duplicate
requests, safe internal errors, event order and latency persistence.

`test_ollama_provider.py` remains the transport boundary for JSON in
`message.content`, fallback JSON in `message.thinking`, malformed-first then
valid repair, exactly one repair attempt, and refusal after two malformed
responses.

## Historical model-parser baseline

**60 backend tests, all passing.**

`test_json_extract.py` — 41 tests over the response parser:

| Area | Cases |
| --- | --- |
| Transport | JSON in `content`; JSON in `thinking` with empty / whitespace / absent content; malformed content + valid thinking; both malformed; content preferred when both valid; non-string fields |
| Text shapes | Markdown fences; prose padding; draft-then-corrected traces; braces inside strings; escaped quotes; `{"result": {...}}` wrappers; truncated objects; trailing commas (repaired, but preserved inside strings); bounded candidate scanning |
| Schema | Missing optionals; invalid enum rejected; enum case folding; confidence normalisation (`0.85`, `85`, `"85%"`); confidence > 100 rejected; null lists; bare string as list; `"null"`/`"n/a"` treated as absent; extra fields ignored |

`test_ollama_provider.py` — 19 tests over the HTTP boundary: exactly-one repair
retry, image resent on repair, refusal to fabricate after retry fails, thinking
text never echoed into the repair prompt, request contract (`stream:false`,
`think:false`, `temperature:0`, `keep_alive`, one image, enum in `format`),
prompt forbids solving, timeouts, HTTP 500, missing image, filesystem paths
absent from error text, health states (available / down / model missing / no
vision capability), lesson parsing and 300-second total.

### Verified against real hardware — real handwritten photograph

The initial model validation used a genuine phone photograph of handwritten work,
**not** a rendered-font fixture:

The original validation used a local `1200 × 1600` RGB JPEG phone photograph
of real handwritten work. The image is intentionally not committed because
handwriting samples require explicit permission before publication.

The photograph is deliberately unhelpful: fractions written in **stacked
notation** (numerator over a horizontal bar, not inline `1/2`), a partly-erased
smudge under the `2` denominator, uneven lighting, a shadow across the page,
and cluttered desk background including an upside-down pink form.

| Check | Result |
| --- | --- |
| `qwen3-vl:8b` reachable, vision-capable | Yes — Ollama 0.32.5 |
| JSON arrives in `thinking`, not `content` | **Reproduced on all 4 runs** (`content_len=0 thinking_len=178`) |
| `visible_work` | `"1/2 + 1/4 = 2/6"` — correct |
| `final_answer` | `"2/6"` — correct |
| `readability` | `clear` |
| `provider_confidence` | `0.95` |
| Stacked fractions read correctly | Yes — vertical notation resolved to `1/2`, `1/4`, `2/6` |
| Model does not "helpfully" correct the error | Yes — returned `2/6`, not `3/4` |
| Cold latency (model unloaded via `ollama stop`) | **33.7 s** |
| Warm latency | **4.61 / 4.34 / 4.40 s** |
| Determinism at `temperature: 0` | **Byte-identical across 3 warm runs** |

Reproduce with:

```bash
ollama stop qwen3-vl:8b     # forces a true cold measurement
./.venv/bin/python scripts/poc_ollama.py \
  --image /path/to/your/anonymous-ticket.jpeg --debug
```

The synthetic renderer (`scripts/make_test_crop.py`) is retained only for
offline/CI wiring checks where no photograph is available. It is not used for
validation.

## Explicitly NOT yet verified

Stating this plainly matters more than a green badge:

- **Handwriting accuracy as a rate.** One photograph read correctly is one
  sample, not a character error rate. The PRD's < 3% CER target needs a
  labelled set of ~30 real tickets across several students' handwriting.
- **Physical printed-ticket acceptance.** The full single/batch scanner and
  queue are covered by rendered fixtures, but there is not yet a real phone
  photograph of a filled printed production ticket under classroom light.
  An LCD is not a valid substitute.

No reliability claim is made for anything in this list.

## Scanner fixture matrix (Phases 4–5)

Synthetic and real-camera fixtures are kept in separate directories and
reported separately; a synthetic pass never counts as a camera pass.

Rendered fixtures now cover single ticket, cut-off ticket, 2 / 3 / 4 / 5
tickets, 6 tickets (rejected), geometric overlap, dark, overexposed, blurry,
glare, extreme angle, duplicate, empty desk, batch scene stability and
independent perspective correction. They are generated from the production
template JSON, not calibrated from a laptop display.

Printed-paper acceptance with a physical phone is still required for both
single and batch modes. A laptop LCD is explicitly invalid for detector
calibration because moiré disrupts marker-fill measurements.

## Queue verification

The queue suite covers the full local lifecycle, multipart transport contract,
refresh recovery, reconnect retry, bounded exponential backoff, manual upload
retry, manual AI retry, one-at-a-time processing, concurrent uploads, retained
blobs after failure, server-state reconciliation, duplicate/idempotent upload
receipts and terminal-only purge. Backend tests assert a repeated
`client_capture_id` returns the original ticket row without duplicating
artifacts or events.

## Frontend verification status

The scanner-core Vitest suite now covers scanner state transitions, stability
reset, capture debounce, QR/hash duplicate rejection, paper removal, manual
fallback, IndexedDB persistence, reconnect/backoff, AI retry, reconciliation,
single-AI concurrency and batch scenes from two through six tickets. The
production build typechecks all teacher routes. A browser smoke pass covers
the dashboard, deterministic demo session, evidence images, correction options,
English/Urdu direction, health/privacy pages and the 390 × 844 responsive
breakpoint. Physical camera behavior remains a phone-on-paper acceptance gate.

The repeatable Chrome judge flow runs against an already-open production
launcher instance and includes Axe checks plus desktop/mobile screenshots:

```bash
E2E_BASE_URL=http://127.0.0.1:3000 \
E2E_ADMIN_USERNAME=your-local-admin \
E2E_ADMIN_PASSWORD=your-local-password \
pnpm test:e2e
```

It creates an isolated teacher account, verifies forced temporary-password
change, launches the labelled Demo Mode, exercises the session workspace at
1280 px and 390 × 844, and fails on serious/critical Axe findings. Artifacts
are local and gitignored.

## Phase-completion rule

A change is complete only when its tests run and pass, type checks pass,
`docs/HANDOFF.md` and relevant documentation remain accurate, and known
limitations are written down rather than omitted.

---

## Testing the scanner on a physical phone

The camera is only available in a secure context. `localhost` counts; a phone
pointed at `http://192.168.x.x:3000` does not, and no amount of answering the
permission prompt changes that — every browser refuses `getUserMedia` outright.
So a phone test needs real HTTPS.

Next's own `--experimental-https` does **not** solve this. It asks mkcert for a
certificate covering `localhost 127.0.0.1 ::1 0.0.0.0` — no LAN address — so
`https://192.168.1.20:3000` fails hostname validation on the phone. It also
needs a sudo password to install its CA, and falls back to plain http when it
cannot get one, which is easy to miss in the log.

### Route A — Cloudflare quick tunnel (demo/blank UI tests only)

```bash
brew install cloudflared
./scripts/phone_test.sh
```

The script builds a production bundle (`next build`), serves it with `next
start`, opens a tunnel, and prints a QR code for `/scan?debug=1`. Point the
phone's camera at the QR, open the link, allow the camera. TLS is terminated
with a publicly trusted certificate, so the phone needs no profile installed
and nothing trusted.

Phone tests use the **production** server on purpose. `next dev` injects the
`/_next/webpack-hmr` WebSocket and compiles chunks on demand; through a tunnel
those HMR sockets fail with 502 and on-demand chunks can hang, leaving a page
that is visually server-rendered but never hydrates — the Start Camera button
presses but nothing happens because the click handler was never attached.
`next start` serves prebuilt, hashed assets with no HMR socket, so hydration
is reliable. Add `?debug=1` to expose authorized scanner diagnostics; debug
controls and hydration details stay hidden from the normal teacher surface.

**Never use this route for student work.** The scanner now uploads through the
same-origin Next proxy, so an image would cross the public tunnel. Use Route A
only with blank tickets or clearly labelled Demo Mode data. Use Route B for any
real classroom capture.

### Route B — mkcert on the LAN

Keeps every byte on the local network. Costs a one-time trust step per phone.

```bash
brew install mkcert
mkcert -install                                    # prompts for your password
mkcert 192.168.1.20 localhost 127.0.0.1            # use your own LAN address
```

Serve with the generated pair:

```bash
pnpm --filter @samajh/web exec next dev -H 0.0.0.0 -p 3000 \
  --experimental-https-key ./192.168.1.20+2-key.pem \
  --experimental-https-cert ./192.168.1.20+2.pem
```

Then trust the root CA on the phone. `mkcert -CAROOT` prints its location;
transfer `rootCA.pem` to the device (AirDrop, or serve it over the LAN).

- **iOS:** install the profile, then — this step is separate and easy to miss —
  Settings → General → About → Certificate Trust Settings → enable full trust
  for the mkcert root. Safari blocks the camera until this is done.
- **Android:** Settings → Security → Encryption & credentials → Install a
  certificate → CA certificate.

### Printing a ticket to scan

The scanner detects the four printed corner markers, so it needs a real
printout — a ticket on a screen reflects and rarely passes the glare gate.

```bash
cd apps/api && ../../.venv/bin/uvicorn samajh_api.main:app --port 8000
```

Open `http://localhost:8000/templates/grade5-fractions-unlike-v1/print?count=4`
and print at **100% scale, A4 landscape** — "fit to page" rescales the sheet
and moves every crop rectangle.

### What to record while testing

`?debug=1` shows each measured value beside the threshold judging it. Every
number in `packages/scanner-core/src/thresholds.ts` was calibrated against
rendered frames, not photographs, so the point of this session is to find which
of them real paper disagrees with. Worth writing down per attempt:

| Reading | Why it matters |
| --- | --- |
| `analysis` ms and `fps` | Phone CPU, not the Mac's. The budget is 180 ms. |
| `markers` | Below 4 means the blob filters reject real printed squares. |
| `laplacian` on a sharp ticket | Most suspect threshold; the synthetic ticket carries no handwriting. |
| `luma` / `clipped` under classroom light | Calibrated on synthetic paper at 238. |
| `qr` contrast | Never measured against a real printed QR. |
| `fill` at a comfortable distance | Decides whether 0.28 is the right "move closer" point. |
| `dup dist` on a second scan of one ticket | Should be well under 8. |

Change thresholds only where a measurement contradicts them. A threshold that
real paper agrees with should stay where it is.
