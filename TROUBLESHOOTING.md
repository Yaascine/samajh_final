# Troubleshooting Samajh

## The launcher closes or reports a missing tool

Run the start file from Terminal/PowerShell so the message remains visible. Verify:

```bash
python3 --version
node --version
corepack pnpm --version
```

Python must be 3.11–3.13 and Node 20.9+. Run `corepack enable` if pnpm is missing. On Debian/Ubuntu install `python3-venv`.

## Python 3.14 is installed

Install Python 3.13 alongside it. The launcher searches 3.13, 3.12, and 3.11 and preserves an unsupported existing `.venv` as `.venv.unsupported-<timestamp>` rather than deleting it.

## Port 3000 or 8000 is occupied

Stop the other program or choose explicit ports:

```bash
SAMAJH_WEB_PORT=3001 SAMAJH_API_PORT=8001 ./start-samajh.sh
```

On Windows set the same variables in PowerShell before running the batch file. Samajh will not blindly kill another service.

## Ollama or the model is unavailable

Samajh remains usable in Demo/review-safe mode. Start Ollama and install the exact model:

```bash
ollama serve
ollama pull qwen3-vl:8b
```

Then restart Samajh or retry health checks. Do not expose port 11434 publicly.

## AI processing appears slow

Three local vision requests run sequentially by design. The first request after model load is slower. Keep the laptop awake and leave the launcher open. The UI/proxy has a bounded six-minute request window; after a true failure, use **Retry AI processing**. Do not submit the same paper repeatedly while its status is `processing`.

## Phone page opens but camera does not

That is expected on plain `http://192.168…`: mobile browsers require trusted HTTPS for camera access. Configure a private-LAN certificate and `SAMAJH_SCANNER_BASE_URL`, or use the file/photo upload control on the same session page. Upload follows the same backend pipeline. Never use a public tunnel for student work.

## First-admin setup is unavailable

Setup is intentionally one-time. If any account already exists, sign in with it. For a forgotten admin password, use a logged-in administrator's reset flow. Do not delete the database merely to recreate a password.

## A service stops unexpectedly

Open the app-data `logs/` directory:

- `api.log` — migrations/runtime/backend errors
- `web.log` — Next production/proxy errors
- `ollama.log` — only when Samajh started Ollama

Run the smoke check while services are open:

```bash
./.venv/bin/python scripts/smoke_test.py
```

Database/storage failure is a core readiness error. Ollama failure is reported separately and does not make Demo Mode unavailable.

## Safe stop, backup, and reset

Use the platform `Stop-Samajh` file. It reads the launcher instance ID and process command lines and stops only Samajh-owned processes.

For backup, stop Samajh and copy the complete platform app-data folder. To restore, stop Samajh and replace that complete folder with the backup. Admin **Reset demo data** removes only exact labelled fixtures. There is intentionally no one-click wipe of accounts or ordinary sessions.

## Clean reinstall of dependencies

Dependency state is separate from classroom data. Stop Samajh, preserve the app-data folder, then move the repository `.venv` and `node_modules` aside and relaunch. Do not delete the app-data folder unless you explicitly intend to erase local records and images.
