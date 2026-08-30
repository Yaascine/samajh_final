# Samajh judge guide

## Fast launch

1. Double-click the platform `Start-Samajh` file.
2. Wait for **Samajh is ready** and the browser.
3. On a fresh install create the first admin; otherwise sign in with the prepared judge account.
4. Open **Launch Demo Mode** for the guaranteed no-model path.

Keep the launcher window open. Use the matching stop file afterward.

## Four-minute route

1. **Problem:** anonymous handwritten exit tickets should reveal class misconceptions, not merely scores.
2. **Session/print:** show the anonymous ticket, corner markers/QR, three unlike-denominator questions, and no name field.
3. **Capture:** show automatic single/batch scanner, durable queue, and photo upload fallback. If using a phone, explain that trusted private HTTPS is required for camera access.
4. **Review:** open an uncertain crop, compare transcription with evidence, and override it; the original machine verdict remains in history.
5. **Radar:** show that only confirmed evidence enters percentages and that the radar updates after review.
6. **Reteach/report:** open the English/Urdu five-minute lesson, report, and CSV.
7. **Operations:** open Admin System to show API/frontend/DB/storage/Ollama/model/scanner status and the private local data location.

## Real-AI option

When Admin System shows Ollama and `qwen3-vl:8b` ready, upload a production ticket photo from the session page. Processing runs one question crop at a time and may take tens of seconds. The model transcribes only; Python rules classify. A low-confidence or unclear result goes to Review instead of being guessed.

If Ollama is unavailable, say so plainly and use Demo Mode. The product is designed to stay demonstrable and review-safe without AI.

## Honest claims

Safe claims:

- complete local software workflow from first admin through reports;
- production FastAPI/Next launch with portable private data and safe stop;
- real `qwen3-vl:8b` used in explicit integration tests;
- one authorized real handwritten sample read correctly;
- synthetic production-layout fixtures exercise correction/cropping/single and batch logic;
- uncertain outputs abstain and require teacher review.

Do **not** claim:

- classroom handwriting accuracy or a character-error rate;
- passed real printed-paper phone capture;
- validated classroom lighting/batch reliability;
- signed native desktop installers.

Physical paper validation is currently **pending** and is documented as the next acceptance gate in `docs/TESTING.md`.

## Failure fallbacks

- **Ollama down/model missing:** Demo Mode, manual review, fallback lesson.
- **Phone camera blocked:** use session photo/file upload through the same pipeline.
- **Network interruption:** capture remains in IndexedDB and retry/reconcile controls stay available.
- **Occupied port:** launcher refuses it; restart with explicit alternate web/API ports.
- **Unexpected stop:** inspect app-data logs and run `scripts/smoke_test.py`.
