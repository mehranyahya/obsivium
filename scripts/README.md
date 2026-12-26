# Selective PDF to Markdown Extractor (`scripts/pdf_to_md.py`)

Optional desktop helper for converting Persian, English, or scanned PDFs into chunked, resumable, searchable Obsidian Markdown notes using either the **Gemini API** (`google-genai`) or an **OpenAI-compatible gateway** (such as OpenRouter, OpenAI, or custom proxies).

`obsivium/90 Attachments/PDFs/` acts as an **opt-in batch OCR queue** when running `scripts/pdf_to_md.py` without an explicit file path — store only PDFs you want batch-extracted there, or pass a single PDF file path. Extracted notes are written to `obsivium/50 Library/PDF Extracts/` (created on demand when you run extraction) while keeping source PDFs in `obsivium/90 Attachments/PDFs/` untouched. All 7 `obsivium/99 System/Views/*.base` dashboards explicitly exclude `note.type != "pdf-extract"`, and `Library.base` plus `Entity-Context.base` (`Related Sources` view) additionally exclude `!file.inFolder("50 Library/PDF Extracts")` (the other 5 use folder scoping), so extracted files stay searchable in Obsidian Search (`Ctrl+Shift+F`) and Omnisearch (`Ctrl+Alt+F`) without cluttering reading queues.

Keep your live Syncthing vault (`obsivium/`) **outside** the Git working tree (for example `C:\Vaults\obsivium\`). If you use Desktop OCR (`obsivium:extract-pdf-md`), place sibling `scripts/` and `.env` next to that live vault directory (e.g., `C:\Vaults\scripts\` and `C:\Vaults\.env`), and pass the live vault's absolute `-VaultPath` to `Setup-Windows.ps1` and `Backup-Vault.ps1`.

## Features

- Dual backend support: **Native Gemini** (`google-genai`) and **OpenAI-compatible** HTTP APIs (standard library `urllib.request`, zero extra HTTP dependencies). Non-loopback `http://` base URLs are rejected for both backends (`https://` required except strict loopback `localhost`, `127.0.0.1`, or `::1`). Query strings and fragments are rejected on both OpenAI-compatible and Gemini base URLs, with userinfo, query strings, and fragments redacted from validation error messages. `_SameOriginAuthRedirectHandler` blocks cross-origin credential redirects on the **OpenAI-compatible `urllib` transport only** (not native `google-genai`).
- In-memory page chunking via `pypdf` (`--chunk-size`, default `6` pages). Large Gemini chunks (`> 15 MB`) stage temporarily in the external OS temp directory (never inside `obsivium/`), poll until `ACTIVE`, and delete the remote upload in `finally`.
- Exponential backoff retries (`MAX_RETRIES = 3`: up to 3 retries / 4 total attempts) on transient `429`, `5xx`, timeout, and socket errors; immediate fail-fast on non-transient `4xx` errors.
- Pure-Python Gregorian-to-Jalali conversion (`date_shamsi` in ASCII zero-padded `YYYY-MM-DD`, matching `ivium-dates`).
- Atomic UTF-8 LF writes: existing extracts update atomically via an adjacent `.ocr-*.tmp` file and `os.replace()`, while brand-new files publish atomically via hard link (`os.link`) or fall back to direct exclusive no-overwrite creation (`O_CREAT | O_EXCL`, mode `0o600` on POSIX) when hard links are unsupported — with automatic orphan `.tmp` cleanup on failure (compatible with Syncthing `*.tmp` ignore rules).
- Machine-readable `PROGRESS:<extracted>/<total>` and `OUTPUT:<vault-relative-md-path>` lines consumed by the `obsivium` Obsidian plugin.

## Installation

Requires **Python 3.9+**.

```bash
pip install -r scripts/requirements.txt
```

Dependencies (`scripts/requirements.txt`):

- `google-genai>=1.0.0` (loaded only when using the `gemini` provider)
- `pypdf>=4.0.0`

## Configuration (`.env` / Environment)

Place environment variables in your shell or in `REPO_ROOT / ".env"` strictly (the directory containing `scripts/` — `.env` is loaded only from `REPO_ROOT / ".env"`, never from the current working directory or inside `obsivium/`). `.env` and `.env.*` at any depth are excluded by `.gitignore`, `obsivium/.stignore`, and `Backup-Vault.ps1`. Unquoted inline ` #` comments are stripped (`#` inside single/double quotes is preserved), and existing environment variables — including intentionally empty values — are preserved without overwriting.

### 1. Native Gemini API

```env
GEMINI_API_KEY=YOUR_GEMINI_API_KEY
# Optional proxy:
# GEMINI_BASE_URL=https://your-gemini-proxy.example.com
GEMINI_MODEL=gemini-2.5-flash
```

### 2. OpenRouter

```env
PDF_API_BASE_URL=https://openrouter.ai/api/v1
OPENROUTER_API_KEY=YOUR_OPENROUTER_API_KEY
PDF_API_MODEL=google/gemini-2.5-flash
```

### 3. Official OpenAI API

```env
PDF_API_BASE_URL=https://api.openai.com/v1
OPENAI_API_KEY=YOUR_OPENAI_API_KEY
PDF_API_MODEL=gpt-4.1-mini
```

### 4. Custom OpenAI-Compatible Gateway

```env
PDF_API_BASE_URL=https://api.example.com/v1
PDF_API_KEY=YOUR_GATEWAY_API_KEY
PDF_API_MODEL=gemini-2.5-flash
```

Resolution order:
- **Provider:** `--provider` > `PDF_API_PROVIDER` > `auto` (`openai` when `--base-url` / `PDF_API_BASE_URL` / `OPENAI_BASE_URL` is set, otherwise `gemini`).
- **Model:** `--model` > `PDF_API_MODEL` > `GEMINI_MODEL` (**Gemini-only** — ignored when provider is `openai`) > (`google/gemini-2.5-flash` when host is strictly `openrouter.ai` or `*.openrouter.ai` over `http`/`https`, otherwise `gemini-2.5-flash`).
- **Strict per-provider API key (no cross-provider fallback):**
  - Native Gemini (`gemini`): `GEMINI_API_KEY` only.
  - OpenRouter (`openrouter.ai` / `*.openrouter.ai`): `OPENROUTER_API_KEY` only.
  - OpenAI (`api.openai.com`): `OPENAI_API_KEY` only.
  - Custom OpenAI-compatible gateways (any other OpenAI-compatible `--base-url` / `PDF_API_BASE_URL` / `OPENAI_BASE_URL`): `PDF_API_KEY` only.

## CLI Usage

```bash
python scripts/pdf_to_md.py [input_path] [options]
```

- `input_path`: Path to a PDF file or directory (default: `obsivium/90 Attachments/PDFs/`).
- `-o`, `--output-dir`: Destination folder for extracted `.md` notes (default: `obsivium/50 Library/PDF Extracts/`).
- `-m`, `--model`: Model ID override.
- `--provider`: `auto` (default), `gemini`, or `openai`.
- `--base-url`: Base URL override.
- `--timeout`: Request timeout in seconds for OpenAI-compatible APIs (default: `180`).
- `-c`, `--chunk-size`: Pages per API request (default: `6`).
- `-f`, `--force`: Re-extract from page 1 and overwrite existing extracts.

### Examples

Extract all PDFs in `obsivium/90 Attachments/PDFs/`:

```bash
python scripts/pdf_to_md.py
```

Extract a single lecture PDF with OpenRouter:

```bash
python scripts/pdf_to_md.py "obsivium/90 Attachments/PDFs/lecture-01.pdf" --provider openai --base-url "https://openrouter.ai/api/v1" --model "google/gemini-2.5-flash"
```

## Frontmatter Schema & Resumability

Each extracted Markdown file stores:

```yaml
---
type: pdf-extract
source_pdf: "[[90 Attachments/PDFs/lecture-01.pdf]]"
source_sha256: "<64-char lowercase hex sha256>"
# source_path_sha256: "<64-char hex sha256>"  # written only for PDFs outside obsivium/
total_pages: 14
extracted_pages: 14
status: complete
model: "gemini-2.5-flash"
date: 2026-12-10
date_shamsi: "1405-09-19"
related: []
---
```

- When `status` is `complete` (unless `--force` is passed), extraction is skipped and `OUTPUT:<path>` is emitted.
- When `status` is `partial`, extraction resumes at `extracted_pages + 1` and preserves existing `related`, `aliases`, `tags`, and custom frontmatter keys.
- When `status` is missing/empty (or unsupported), extraction fails with an error requiring `--force` to overwrite.
- When `--force` is passed, extraction restarts from page 1 in a staged `.ocr-*.tmp` file (replacing the target only on full completion) while preserving existing `aliases`, `tags`, `related`, and custom non-managed frontmatter keys.
