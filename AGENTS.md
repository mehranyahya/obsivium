# OBSIVIUM Vault Contract

These rules apply when opening `OBSIVIUM/` in an AI coding assistant. All vault content lives strictly inside `obsivium/`. Work in **read-only** mode for Q&A, search, and synthesis; create, edit, or move files only when explicitly instructed by the user.

## 1. Closed 8-Folder Map

Zero new folders or nested subfolders may be created beyond this map (`50 Library/PDF Extracts/` is created on demand solely by `scripts/pdf_to_md.py`; there is no `60 Archive/` folder):

- `obsivium/00 Inbox/` — unprocessed captures and web clips
- `obsivium/10 Daily/` — daily logs (`YYYY-MM-DD.md`)
- `obsivium/20 Projects/` — bounded outcome projects (flat)
- `obsivium/30 Areas/` — ongoing areas (`30 Areas/University/{Terms,Courses,Sessions}/` are the only allowed subfolders)
- `obsivium/40 Knowledge/` — `knowledge`, `topic`, and `exercise` notes (100% flat)
- `obsivium/50 Library/` — `source` notes (100% flat; `50 Library/PDF Extracts/` reserved for OCR output)
- `obsivium/90 Attachments/` — non-PDF attachments (`90 Attachments/PDFs/` for PDFs)
- `obsivium/99 System/` — `{Assets,Dashboards,Reference,Templates,Views}/`

## 2. Naming Conventions

- **Infrastructure (100% English):** folders, dashboards, templates, `.base` views, UI commands, and schema keys/enums must remain strictly English.
- **User note title bodies (Path A — free-language):** English is preferred, while Persian (preserving ZWNJ / نیم‌فاصله) and mixed Persian+English titles are allowed without forced translation; use `aliases` for bilingual lookup, abbreviations, or course codes.
- **Structural naming conventions (mandatory regardless of language):**
  - **Courses** (`30 Areas/University/Courses/`): `T<N> - <Title>.md` (e.g., `T4 - Algorithms.md` or `T4 - طراحی الگوریتم‌ها.md`).
  - **Exercises** (`40 Knowledge/`): `EX - <Title>.md` (e.g., `EX - Binary Search.md` or `EX - شرایط مشتق‌پذیری.md`; never double-prefix `EX - EX - `).
  - **Daily** (`10 Daily/`): `YYYY-MM-DD.md` (with `date_shamsi` added to `aliases`).
- **Area vs. Topic collision ban:** never create an `Area` and a `Topic` with the same name.

## 3. Closed 10-Entity Schema + `pdf-extract`

- Allowed `type` values: `knowledge`, `topic`, `exercise`, `source`, `project`, `area`, `daily`, `term`, `course`, `session` (plus `pdf-extract` for OCR output and `hub`/`guide` for system pages).
- Closed `status` enums:
  - `project`, `area`, `term`, `course`: `active` | `done` | `archived`
  - `exercise`: `todo` | `review` | `solved`
  - `source`: `to-read` | `reading` | `read` | `archived`
  - `pdf-extract`: `partial` | `complete`
- Closed `source_type` enum (`source` notes): `article` | `book` | `video` | `paper` | `doc` | `podcast` | `tool`.
- Type invariants:
  - `aliases` and `related` MUST ALWAYS be YAML lists (`[]`), never scalar strings (`daily` omits `related`).
  - `date` MUST be ISO `YYYY-MM-DD` (or YAML `null` in templates, never `""`).
  - `date_shamsi` MUST be ASCII zero-padded `"YYYY-MM-DD"` (or `""` before expansion).
- **Subject classification & tags:**
  - Classify subjects strictly via `Topic` notes linked in `related` (no topic tags).
  - Reserve tags exclusively for orthogonal attributes (`#idea`, `#mistake`, `#exam`, `#important`, `#question`) and never duplicate `status` values.

## 4. Single Source of Truth

- Read frontmatter keys, headings, `ivium-create` button blocks, and embed links directly from `obsivium/99 System/Templates/01 Knowledge.md` through `10 Session.md`.
- NEVER place inline ```` ```base ```` codeblocks inside notes or templates; embed only views from `obsivium/99 System/Views/Entity-Context.base` or `University-Context.base`.

## 5. Operational Red Lines

- NEVER modify `obsivium/.obsidian/` or `obsivium/99 System/Views/` unless the user explicitly asks.
- NEVER delete files in `obsivium/90 Attachments/`.
- NEVER touch `.stfolder`, `.stignore`, or `.stversions/` anywhere in the workspace.
- NEVER edit a note that is actively open or being edited in Obsidian on another device; warn the user about a possible Syncthing conflict and wait until sync finishes.
- For `00 Inbox/` triage: search `obsivium/` (excluding protected paths) for an existing exact `url` before filing a web clip, present diffs first, and apply writes only after user confirmation.
