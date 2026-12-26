# OBSIVIUM

**An English-first, smart-BiDi Obsidian vault for coursework, projects, knowledge, and reading — offline-ready on Windows and Android.** All notes stay plain Markdown inside `obsivium/`, with dual Gregorian/Jalali dates, Obsidian Bases dashboards, `PDF++` / `NotebookLM` / selective OCR workflows, and zero external API requirements for daily note-taking.

[Latest Release](https://github.com/mehranyahya/obsivium/releases/latest) · [Vault Home](obsivium/00%20Home.md) · [Persian Manual](obsivium/99%20System/Reference/Obsivium%20Manual.md) · [Sync & Recovery Guide](obsivium/99%20System/Reference/Sync%20and%20Recovery.md)

## Vault Architecture

### 8-Folder Skeleton

- `obsivium/00 Inbox/` — Quick Capture notes and Obsidian Web Clipper imports
- `obsivium/10 Daily/` — Dual-dated daily logs (`YYYY-MM-DD.md`)
- `obsivium/20 Projects/` — Bounded outcome projects (`active`, `done`, `archived`)
- `obsivium/30 Areas/` — Long-term areas + `University/{Terms,Courses,Sessions}/`
- `obsivium/40 Knowledge/` — Flat store of `knowledge`, `topic`, and `exercise` (`EX - `) notes
- `obsivium/50 Library/` — Flat store of `source` notes (`50 Library/PDF Extracts/` created on demand by OCR)
- `obsivium/90 Attachments/` — Attachments and source PDFs (`90 Attachments/PDFs/`)
- `obsivium/99 System/` — `Dashboards/`, `Templates/`, `Views/` (`.base`), `Reference/`, and `Assets/`

### 10 Note Entities & 7 Obsidian Bases

- **Templates (`99 System/Templates/`):** `01 Knowledge`, `02 Topic`, `03 Exercise`, `04 Source`, `05 Project`, `06 Area`, `07 Daily`, `08 Term`, `09 Course`, `10 Session`.
- **Dashboards & Views (`99 System/Dashboards/` & `Views/*.base`):** `Home.base`, `University.base`, `Projects.base`, `Knowledge.base`, `Library.base`, `Entity-Context.base`, and `University-Context.base`.
- **Smart BiDi Prose + Hard LTR Isolation (`ivium-rtl.css`):** English-first UI (`rightToLeft: false`) with automatic `unicode-bidi: plaintext` on prose lines/blocks, list-block cohesion for RTL-dominant mixed lists, per-note `cssclasses: [ivium-rtl]` opt-in (`cssclasses: [ivium-ltr]` opt-out), and strict LTR isolation on code blocks, inline code, frontmatter, math, callout titles, metadata properties, and Bases tables.

## Getting Started on Windows

1. Download and extract `obsivium.zip` from the [Latest Release](https://github.com/mehranyahya/obsivium/releases/latest). Keep your live Syncthing vault **outside** the Git working tree (for example, `<VaultPath>`).
2. In [Obsidian](https://obsidian.md/download), choose **Open folder as vault** and select the extracted `obsivium` folder, then click **Trust author and enable plugins**. Start at [00 Home.md](obsivium/00%20Home.md) and see the built-in Persian user guide at [Obsivium Manual.md](obsivium/99%20System/Reference/Obsivium%20Manual.md).
3. *(Optional repository helper)* From a repository checkout, run [Start-Setup.bat](Start-Setup.bat) (targets only the in-repo `obsivium/` folder) or, for any external live vault, run [Setup-Windows.ps1](Setup-Windows.ps1) with an absolute `-VaultPath` (`powershell.exe -NoProfile -ExecutionPolicy Bypass -File ".\Setup-Windows.ps1" -VaultPath "<VaultPath>"`; `-ExecutionPolicy Bypass` is intended for trusted local scripts) to install **Omnisearch** and **Text Extractor** and copy `obsivium/.stignore` to the clipboard for Android Syncthing setup.
4. *(Optional repository helper)* Import [web-clipper-inbox.json](web-clipper-inbox.json) into [Obsidian Web Clipper](https://obsidian.md/clipper) so web pages save straight to `00 Inbox/`.

## Daily Workflows

| Workflow | Shortcut / Action |
| --- | --- |
| Quick Capture | `Ctrl+Shift+Space` (or mobile pull-down action) runs **Quick Capture** (`obsivium:stream-capture`), creating an Inbox note with `date` & `date_shamsi` |
| Expand Inbox Note | `Ctrl+Alt+X` (or mobile toolbar button) runs **Expand Note** (`obsivium:expand-note`) to choose a target entity, merge template properties/sections, and move cleanly |
| New Exercise | `Ctrl+Alt+E` (default hotkey in `obsivium/main.js`) runs **New Exercise** (`obsivium:create-exercise`), creating `40 Knowledge/EX - <Title>.md` with `status: todo` and auto-linking host `Session`/`Course` |
| Daily Note | `Ctrl+Alt+D` runs **Open Today's Daily Note** (`ivium-dates:open-dual-daily`), creating `10 Daily/YYYY-MM-DD.md` with `date_shamsi` in properties and `aliases` |
| Course & Session | Use `New Course` inside a `term` (`T4` → pre-fills `T4 - `, e.g. `T4 - Algorithms`; `T<N>` is a naming convention, and the plugin copies the actual term basename verbatim) and `New Session` inside a `course` (`T4 - Algorithms - Session 01`, auto-incrementing `session_no`) |
| Insert RLM | Run **Insert RLM** (`obsivium:insert-rlm`) to toggle `\u200F` after Markdown prefixes (`>`, `#`–`######`, `-`, `*`, `+`, `1.`/`1)`, `- [ ]`, `- \[ \]`) on the current line or selection |
| Apply Triage Plan | Desktop-only **`Obsivium: Apply Triage Plan`** (`obsivium:apply-triage-plan`) executes `../_triage/triage_plan.json` (`version: 1`; allowed actions: `move`, `move_link`, `defer`) after fail-closed `alwaysUpdateLinks !== true`, raw-byte `source_sha256`, `source_busy`, Inbox-only source, protected-path/traversal/collision, strict frontmatter, and existing-target-folder guards; logs `requested_target` when `safeTitle` rewrites a stem, merges frontmatter without touching body/`# H1`, writes a UTF-8 (no BOM) audit report to `../_triage/triage_report_<YYYYMMDD-HHMMSS>.json` (`-2`/`-3` on collision), and archives `triage_plan.json` to `triage_plan_applied_<YYYYMMDD-HHMMSS>.json` (`-2`/`-3` on collision) only when `applied > 0` |
| Other Plugin Commands | `obsivium:create-*` (`create-note`, `create-topic`, `create-source`, `create-project`, `create-area`, `create-term`, `create-course`, `create-session`), `obsivium:resume-work`, `obsivium:show-properties`, and `ivium-dates:fill-dual-date` — see the full command reference in [Obsivium Manual.md](obsivium/99%20System/Reference/Obsivium%20Manual.md) |
| Search & Move | `Ctrl+O` (Quick Switcher), `Ctrl+Shift+F` (Search), `Ctrl+Alt+F` (Omnisearch — requires installing and enabling **Omnisearch** separately; its executable files are not bundled in `obsivium.zip`), `Ctrl+M` (Move file) |

### Hybrid Inbox Triage (4-Phase)

[TRIAGE_SPEC.md](./TRIAGE_SPEC.md) (v3) defines a **4-phase hybrid** workflow pairing read-only AI discovery with safe, Desktop-only execution via **`Obsivium: Apply Triage Plan`** (`obsivium:apply-triage-plan`, matching `manifest.json` `"name": "Obsivium"`). `99 System/` remains the single source of truth for folders and YAML schemas, and all plan/report files live outside the vault in `../_triage/`.

1. **Phase 1 — Read-Only Discovery (max 10 active notes, `HARD STOP` approval gate):** Run a local AI agent in **read-only** mode (`obsidian version` / `obsidian files` or PowerShell fallback) with prompt-injection and privacy guards (`Skipped (Private)`), loading the optional pre-read ignore list (`../_triage/triage_ignore.txt`; missing = `0` ignored, matched files never opened, read, hashed, named, or planned), computing exact raw-byte `source_sha256` digests (CRLF-safe), and deriving missing `date`/`date_shamsi` programmatically (local `LastWriteTime` only when both are missing; existing frontmatter date when only one is missing; via `[System.Globalization.PersianCalendar]` or equivalent, never manually). **HARD STOP** after presenting the approval table — do NOT write `../_triage/triage_plan.json` before explicit user approval.
2. **Phase 2 — Plan Generation (only after explicit user approval):** Write `../_triage/triage_plan.json` (`version: 1`; strictly `move`, `move_link`, `defer`; zero ignored files from `triage_ignore.txt`; existing non-empty dates never overwritten; `tags` without leading `#`; no combining diacritics `U+064B–U+0654` in `target` stem/folder or `related`; Persian ZWNJ `U+200C` preserved; `Merge Candidate` notes stay human-only).
3. **Phase 3 — Safe Execution:** Run **`Obsivium: Apply Triage Plan`** (`obsivium:apply-triage-plan`) on Obsidian Desktop with `alwaysUpdateLinks` enabled (`alwaysUpdateLinks !== true` aborts globally). It enforces `source_busy`, expanded protected paths (`00 Home.md`, `10 Daily/`, `50 Library/PDF Extracts/`, `90 Attachments/`, `99 System/`, `.obsidian/`, `.stfolder/`, `.stversions/`, `.git/`, `.trash/`, and vault root `""`), strict frontmatter validation (`TRIAGE_ALLOWED_TYPES`, closed `status`/`source_type` enums, strict `date`/`date_shamsi`, and `U+064B–U+0654` rejection in `related` as `invalid_frontmatter`), raw-byte SHA-256 rechecks, diacritics in `target` stem/folder (`invalid_target_name`), existing target folders, and case-insensitive collisions; logs `requested_target` when `safeTitle` rewrites a stem, merges frontmatter (stripping leading `#` from `tags`) without touching body/`# H1`, writes a UTF-8 (no BOM) report to `../_triage/triage_report_<YYYYMMDD-HHMMSS>.json` (`summary.failed` counts both `failed` and `failed_after_frontmatter`), and archives the plan to `triage_plan_applied_<YYYYMMDD-HHMMSS>.json` only when `applied > 0` (`-2`/`-3` suffixes on collision).
4. **Phase 4 — Verify & Review:** Inspect the latest `triage_report_*.json`, run `obsidian unresolved` to verify internal links, and merge any human-only `Merge Candidate` notes manually with **Note Composer**.

## PDFs, NotebookLM & Selective OCR

1. `obsivium/90 Attachments/PDFs/` acts as an **opt-in batch OCR queue** when running [scripts/pdf_to_md.py](scripts/pdf_to_md.py) without a file path argument — store PDFs there selectively if you want batch extraction, or pass an explicit single PDF path.
2. Use **PDF++** (if installed) for page links/annotations, or upload heavy textbooks to **NotebookLM** for Q&A while linking key notes back to `50 Library/`.
3. *(Optional repository helper)* For scanned or reversed-text (`pdf.js`) Persian/English PDFs that need clean searchable local text (requires **Python 3.9+**), keep your live vault folder named `obsivium/` alongside sibling `scripts/` and `.env` under a shared parent directory (`scripts/pdf_to_md.py` hardcodes the sibling `obsivium/` directory name — renaming the live vault folder causes default outputs to miss your vault and create a new `obsivium/` directory), run `pip install -r scripts/requirements.txt` from that shared parent directory, and reload Obsidian after adding [scripts/pdf_to_md.py](scripts/pdf_to_md.py) so **Extract PDF Text** (`obsivium:extract-pdf-md`) registers on plugin load; or run [scripts/pdf_to_md.py](scripts/pdf_to_md.py) directly ([CLI guide](scripts/README.md)). Existing extracts update atomically via `.ocr-*.tmp` + `os.replace()`, while new files publish atomically via hard link (`os.link`) or fall back to direct exclusive no-overwrite creation (`O_CREAT | O_EXCL`) when hard links are unsupported, saving into `obsivium/50 Library/PDF Extracts/` and staying excluded from dashboard `.base` views.

## Sync & Backups

- Keep your live Syncthing vault (`obsivium/`) **outside** the Git working tree (with sibling `scripts/` and `.env` if using Desktop OCR), and sync it between Windows and Android with **Syncthing / Syncthing-Fork** or **Remotely Save**; see [Sync and Recovery.md](obsivium/99%20System/Reference/Sync%20and%20Recovery.md).
- `.gitignore`, `obsivium/.stignore`, and [Backup-Vault.ps1](Backup-Vault.ps1) exclude `.env`, `.env.*` (at any depth), and `.trash` (and `.gitignore` keeps personal notes/attachments out of Git while tracking the 11 `.gitkeep` files).
- *(Optional repository helper)* Create dated external backups anytime from PowerShell using [Backup-Vault.ps1](Backup-Vault.ps1) in the repository root, passing an absolute `-VaultPath` and `-BackupDir` (`-ExecutionPolicy Bypass` is intended for trusted local scripts):
  ```powershell
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File ".\Backup-Vault.ps1" -VaultPath "<VaultPath>" -BackupDir "<BackupDir>"
  ```
- For AI assistant collaboration in the repository root, see [AGENTS.md](AGENTS.md).
