---
type: guide
---

# Sync and Recovery

Keep the active vault (`obsivium/`) synchronized across Windows and Android with one sync mechanism (never run two sync tools on the same folder simultaneously), and always store dated offline backups outside the synced folder.

## Three Data Layers

1. **Layer 1 — Git / Release Infrastructure + 11 `.gitkeep` Placeholders**
   - Packaged in `obsivium.zip` (standalone vault release): `00 Home.md`, `99 System/` (`Dashboards/`, `Templates/`, `Views/`, `Reference/`, `Assets/`), `.obsidian/` configs, local plugins (`obsivium`, `ivium-dates`), CSS snippets, `.stignore`, `LICENSE`, and the 11 empty `.gitkeep` files that define the 8-folder skeleton. Root files outside `obsivium/` (`Start-Setup.bat`, `Setup-Windows.ps1`, `Backup-Vault.ps1`, `web-clipper-inbox.json`, and `scripts/`) are optional repository helpers.
   - Excluded from Git via `.gitignore`: all personal content inside `00 Inbox/`, `10 Daily/`, `20 Projects/`, `30 Areas/` (including `University/Terms`, `University/Courses`, and `University/Sessions`), `40 Knowledge/`, `50 Library/` (including `PDF Extracts/`), and `90 Attachments/` (including `PDFs/`) while keeping all 11 `.gitkeep` placeholders tracked, plus plugin caches/data (`plugins/*/data.json`, `plugins/*/cache/`), `workspace*.json`, `.trash/`, `.stfolder*`, `.stversions/`, `__pycache__/`, `.env`, `.env.*` (at any depth), and `*.tmp`.

2. **Layer 2 — Syncthing / Remotely Save User Content + `90 Attachments/PDFs/`**
   - Synced across devices: user notes in `00 Inbox/`, `10 Daily/`, `20 Projects/`, `30 Areas/`, `40 Knowledge/`, `50 Library/`, extracted notes in `50 Library/PDF Extracts/` (when generated), and attachments including `90 Attachments/PDFs/` (`90 Attachments/PDFs/` also serves as an opt-in batch OCR queue for `scripts/pdf_to_md.py`).
   - Excluded from Syncthing via `obsivium/.stignore` so device-specific layouts, secrets, and transient writes never collide or leak:

```text
/.obsidian/workspace*.json
/.obsidian/community-plugins.json
/.obsidian/plugins/obsivium/data.json
/.obsidian/plugins/smart-connections/data.json
/.obsidian/plugins/omnisearch/*.data
/.obsidian/plugins/omnisearch/cache/
/.obsidian/plugins/text-extractor/data.json
/.smart-env/
/.smart-connections/
.trash
.env
.env.*
*.tmp
(?d).DS_Store
(?d)Thumbs.db
(?d)desktop.ini
```

3. **Layer 3 — Volatile / Secret Exclusions & Dated Offline Backups**
   - Secrets (`.env`, `.env.*` at any depth), trash (`.trash`), and atomic write temporaries (`*.tmp`) are excluded from Git, Syncthing sync, and external backups.
   - Sync is not a backup: deletions and conflicts propagate across devices. Always keep dated `.zip` + `.sha256` archives outside `obsivium/` (for example, using the optional repository helper `.\Backup-Vault.ps1 -VaultPath "C:\Vaults\obsivium"` to write into `../OBSIVIUM-Backups/`).

## Windows & Android Sync Setup

### Option A: Syncthing & Syncthing-Fork (Local, Offline)

1. Keep the live Syncthing vault (`obsivium/`) **outside** the Git working tree and outside OneDrive/Google Drive real-time sync folders (for example, `C:\Vaults\obsivium\`). If using Desktop OCR, place sibling `scripts/` and `.env` next to the live vault directory, and pass an absolute `-VaultPath` to `Setup-Windows.ps1` and `Backup-Vault.ps1` (`.\Setup-Windows.ps1 -VaultPath "C:\Vaults\obsivium"`).
2. Install [Syncthing](https://syncthing.net/downloads/) on Windows and [Syncthing-Fork](https://github.com/researchxxl/syncthing-android) on Android.
3. Share `obsivium/` as **Send & Receive**, copy the patterns from `obsivium/.stignore` into **Ignore Patterns** on both devices, and enable **File Versioning** on each receiving device.
4. Preserve `obsivium/.stfolder` (the Syncthing folder marker) and never create files whose names differ only by letter case (Windows and Android filesystems differ on case sensitivity).
5. On Android, open `obsivium/` in Obsidian and enable **OBSIVIUM Quick Capture** and **OBSIVIUM Dates** in Community plugins.

### Option B: Remotely Save

1. Install **Remotely Save** on Windows and Android and point both devices to the same WebDAV, S3, Dropbox, or OneDrive path.
2. Wait for sync completion in the Obsidian status bar before editing the same note on another device.

## Offline Search & Selective PDF Extraction

- Install **Omnisearch** and **Text Extractor** from Obsidian Community plugins (or on Windows, run the optional repository helper `Start-Setup.bat`, or `.\Setup-Windows.ps1 -VaultPath "C:\Vaults\obsivium"` against an external live vault).
- Enable **PDFs**, **Images**, and **Documents** indexing in Omnisearch, and set OCR languages to `eng` + `fas` in Text Extractor.
- *(Optional repository helper)* `obsivium/90 Attachments/PDFs/` is an **opt-in batch OCR queue** for `scripts/pdf_to_md.py`. When sibling `scripts/` and `.env` sit alongside your live vault (`obsivium/`), run `Extract PDF Text` on Desktop (or `python scripts/pdf_to_md.py`) to save clean searchable Markdown for scanned or reversed (`pdf.js`) Persian/English PDFs into `obsivium/50 Library/PDF Extracts/`. All dashboard `.base` views exclude `type: pdf-extract` and `50 Library/PDF Extracts/`.

## Independent Backups & Recovery Drill

1. Copy `obsivium/` to an external backup archive (or run the optional repository helper `.\Backup-Vault.ps1 -VaultPath "C:\Vaults\obsivium"` from the repository root, which excludes `.stversions`, `.smart-env`, `.stfolder*`, `.trash`, `.env`, `.env.*`, and `*.tmp` recursively at any depth while preserving `.stignore` and `.gitkeep` files).
2. Store archives outside the vault (e.g., an external drive or encrypted cloud backup folder). Keep sensitive records encrypted with 7-Zip (`AES-256` + encrypted filenames) outside the general vault.
3. Periodically verify recovery: extract a dated backup archive (or `obsivium.zip` for a fresh vault) into a temporary folder, check its `.sha256` hash if present, and open the extracted `obsivium` folder in Obsidian via **Open folder as vault**.

[[00 Home|Home]]
