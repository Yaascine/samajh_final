# Installing Samajh

Samajh ships as a source-based local application with one-click platform launchers. Keep the whole extracted repository folder together.

## Prerequisites

Install Python 3.11–3.13, Node.js 20.9+ (22 LTS recommended), and enable pnpm:

```bash
corepack enable
```

Ollama is optional for Demo Mode but required for real handwriting. Install it from [ollama.com/download](https://ollama.com/download); the interactive launcher offers to download `qwen3-vl:8b` when missing.

## macOS

1. Install Node 22 LTS and Python 3.13 (Homebrew: `brew install node@22 python@3.13`).
2. In Terminal run `corepack enable`.
3. Double-click `Start-Samajh.command`.
4. If Gatekeeper blocks an unsigned script, Control-click it, choose **Open**, and confirm; or run `./Start-Samajh.command` in Terminal.
5. Create the first administrator on the page that opens.

Stop with `Stop-Samajh.command`. Data is under `~/Library/Application Support/Samajh`.

## Windows 10/11

1. Install 64-bit Python 3.13 from python.org and select **Add Python to PATH**.
2. Install Node.js 22 LTS.
3. Open PowerShell once and run `corepack enable`.
4. Double-click `Start-Samajh.bat` from the extracted folder.
5. Create the first administrator on the page that opens.

Native Windows is supported; WSL is not required. Stop with `Stop-Samajh.bat`. Data is under `%LOCALAPPDATA%\Samajh`.

## Linux

Install Python with `venv`, Node 20.9+, and Corepack using the distribution packages or NodeSource. On Debian/Ubuntu, ensure `python3-venv` is installed. Then:

```bash
chmod +x start-samajh.sh stop-samajh.sh
corepack enable
./start-samajh.sh
```

Data is under `$XDG_DATA_HOME/samajh` or `~/.local/share/samajh`.

## First run and subsequent runs

The first run may take several minutes because it creates `.venv`, installs locked Python/JavaScript dependencies, migrates SQLite, and builds production assets. A model download is much larger and can take longer. Later runs compare hashes, skip unchanged installs/builds, apply migrations, and usually become ready quickly.

Use `./scripts/setup.sh` for setup without starting services. The production launcher never starts a dev server.

## Portable/test installation

Set `SAMAJH_DATA_DIR` before launch to place all database, image, log, and runtime data in a chosen folder:

```bash
SAMAJH_DATA_DIR=/path/to/private/samajh-data ./start-samajh.sh
```

Back up or move that complete folder only while Samajh is stopped. Do not put real student data in a synced/public repository.

## Ports

Defaults are web `3000`, API `8000`, and Ollama `11434`. Choose alternate Samajh ports when needed:

```bash
SAMAJH_WEB_PORT=3001 SAMAJH_API_PORT=8001 ./start-samajh.sh
```

The launcher refuses an unrelated occupant rather than terminating it.
