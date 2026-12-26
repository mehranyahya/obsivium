#!/usr/bin/env python3
"""Convert Persian/English PDFs into chunked, resumable Obsidian Markdown via Gemini or OpenAI-compatible APIs."""

from __future__ import annotations

import argparse
import base64
import datetime as dt
import errno
import hashlib
import http.client
import io
import json
import math
import os
import re
import socket
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Callable, Iterable, Mapping

REPO_ROOT = Path(__file__).resolve().parent.parent
VAULT_ROOT = REPO_ROOT / "obsivium"
DEFAULT_INPUT_DIR = VAULT_ROOT / "90 Attachments" / "PDFs"
DEFAULT_OUTPUT_DIR = VAULT_ROOT / "50 Library" / "PDF Extracts"
DEFAULT_MODEL = "gemini-2.5-flash"
DEFAULT_OPENROUTER_MODEL = "google/gemini-2.5-flash"
DEFAULT_CHUNK_SIZE = 6
DEFAULT_TIMEOUT_SECONDS = 180.0
INLINE_CHUNK_MAX_BYTES = 15 * 1024 * 1024
MAX_RETRIES = 3
RETRY_BASE_DELAY_SECONDS = 2.0
FILE_POLL_INTERVAL_SECONDS = 2.0
FILE_POLL_TIMEOUT_SECONDS = 300.0
OPENAI_USER_AGENT = "OBSIVIUM-PDF/1.2"
OPENROUTER_REFERER = "https://github.com/obsivium"
OPENROUTER_TITLE = "OBSIVIUM"
VALID_PROVIDERS = ("auto", "gemini", "openai")
IGNORED_DIR_NAMES = {".git", ".obsidian", ".stfolder", ".stversions", ".trash"}

_DIGIT_TRANSLATION = str.maketrans("۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "01234567890123456789")
_STANDALONE_PAGE_MARKER_RE = re.compile(
    r"^[ \t]*(?:#{1,6}[ \t]*)?(?:\*\*[ \t]*\[\[\s*PAGE\s*:\s*([0-9۰-۹٠-٩]+)\s*\]\][ \t]*\*\*|\[\[\s*PAGE\s*:\s*([0-9۰-۹٠-٩]+)\s*\]\])[ \t]*$",
    re.IGNORECASE,
)
_PAGE_HEADING_RE = re.compile(r"^##[ \t]+\[\[(.+?)#page=(\d+)\|([^\]]+)\]\]$")
_FENCE_LINE_RE = re.compile(r"^[ \t]*(`{3,}|~{3,})(.*)$")
_FENCE_CLOSE_RE = re.compile(r"^[ \t]*(`{3,}|~{3,})[ \t]*$")
_FALLBACK_RANGE_LABEL_RE = re.compile(r"(?:صفحات|pages?|pp\.?)", re.IGNORECASE)
_FRONTMATTER_RE = re.compile(r"^---\n(.*?)\n---(?:\n|$)(.*)$", re.DOTALL)
_EMPTY_FRONTMATTER_RE = re.compile(r"^---\n---(?:\n|$)(.*)$", re.DOTALL)
_RESERVED_WIN_NAME_RE = re.compile(
    r"^(?:CON|PRN|AUX|NUL|COM[1-9\u00B9\u00B2\u00B3]|LPT[1-9\u00B9\u00B2\u00B3])(?:\s*(?:\.|$))",
    re.IGNORECASE,
)
_MAX_FILENAME_BYTES = 180
_MANAGED_FRONTMATTER_KEYS = {
    "type",
    "source_pdf",
    "source_sha256",
    "source_path_sha256",
    "total_pages",
    "extracted_pages",
    "status",
    "model",
    "date",
    "date_shamsi",
}
_DEFAULT_URLOPEN = urllib.request.urlopen
_LIST_USER_KEYS = ("related", "aliases", "tags")
_TRANSIENT_ERRNOS = {
    errno.ECONNRESET,
    errno.ETIMEDOUT,
    errno.ECONNABORTED,
    errno.ENETRESET,
    errno.ECONNREFUSED,
}
_TRANSIENT_CLASS_MARKERS = (
    "Timeout",
    "ConnectionReset",
    "RemoteDisconnected",
    "ConnectError",
    "ReadError",
    "WriteError",
    "TransportError",
    "ServiceUnavailable",
    "TooManyRequests",
    "InternalServerError",
    "DeadlineExceeded",
    "ResourceExhausted",
)
_TRANSIENT_MSG_RE = re.compile(
    r"(?:\b429\b|\b5\d{2}\b|too many requests|rate limit|resource_exhausted|"
    r"service unavailable|deadline exceeded|timed out|\btimeout\b|"
    r"connection reset|connection aborted|temporarily unavailable|"
    r"bad gateway|gateway timeout)",
    re.IGNORECASE,
)


def configure_stdio() -> None:
    """Configure UTF-8 stdout/stderr on Windows without breaking StringIO in tests."""
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if callable(reconfigure):
            try:
                reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass


def emit_status(line: str) -> None:
    """Print a machine-readable status line to stdout and flush immediately."""
    print(line, flush=True)


def emit_error(message: str) -> None:
    """Print a concise single-line actionable error message to stderr."""
    single_line = " ".join(str(message).splitlines()).strip()
    print(single_line, file=sys.stderr, flush=True)


def _parse_dotenv_value(raw_value: str) -> str:
    """Parse a .env value, preserving '#' inside quotes and stripping unquoted inline comments."""
    trimmed_left = raw_value.lstrip()
    if trimmed_left and trimmed_left[0] in {"'", '"'}:
        quote = trimmed_left[0]
        end_idx = trimmed_left.find(quote, 1)
        if end_idx != -1:
            trailing = trimmed_left[end_idx + 1 :].strip()
            if not trailing or trailing.startswith("#"):
                return trimmed_left[1:end_idx]
        return trimmed_left.rstrip()
    return re.split(r"\s+#", raw_value, maxsplit=1)[0].strip()


def load_dotenv_if_present(paths: Iterable[Path] | None = None) -> None:
    """Populate missing environment variables from .env files without external packages."""
    env_paths = (REPO_ROOT / ".env",) if paths is None else paths
    for env_path in env_paths:
        if not env_path.is_file():
            continue
        try:
            content = env_path.read_text(encoding="utf-8-sig")
        except OSError:
            continue
        for raw_line in content.splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#"):
                continue
            if line.startswith("export "):
                line = line[len("export "):].strip()
            if "=" not in line:
                continue
            key, raw_value = line.split("=", 1)
            key = key.strip()
            value = _parse_dotenv_value(raw_value)
            if key and key not in os.environ:
                os.environ[key] = value


def discover_pdfs(target: Path) -> list[Path]:
    """Return a sorted list of PDF paths from a single PDF file or a directory tree."""
    if not target.exists():
        raise FileNotFoundError(f"Input path does not exist: {target}")
    if target.is_file():
        if target.suffix.lower() != ".pdf":
            raise ValueError(f"Input file is not a PDF: {target}")
        return [target]
    if not target.is_dir():
        raise ValueError(f"Unsupported input path: {target}")

    pdfs: list[Path] = []
    for path in sorted(target.rglob("*")):
        if not path.is_file() or path.suffix.lower() != ".pdf":
            continue
        if any(part in IGNORED_DIR_NAMES for part in path.relative_to(target).parts):
            continue
        pdfs.append(path)
    return pdfs


def _utf8_truncate(text: str, max_bytes: int) -> str:
    """Truncate text to at most max_bytes UTF-8 bytes without splitting code points."""
    if max_bytes <= 0:
        return ""
    total = 0
    chars: list[str] = []
    for ch in text:
        ch_len = len(ch.encode("utf-8"))
        if total + ch_len > max_bytes:
            break
        chars.append(ch)
        total += ch_len
    return "".join(chars)


def _sanitize_title_core(segment: str) -> str:
    """Apply steps 1-4 and 6 of the 7-step cross-platform filename sanitization contract."""
    cleaned = re.sub(r"C#", "C Sharp", str(segment or ""))
    cleaned = re.sub(r"[\u200E\u200F]", "", cleaned)
    cleaned = re.sub(r'[<>:"/\\|?*#^\[\]\x00-\x1f\x7f]', " ", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned)
    cleaned = re.sub(r"^[.\s]+|[.\s]+$", "", cleaned)
    if not cleaned or not cleaned.replace("\u200C", "").strip():
        return ""
    if _RESERVED_WIN_NAME_RE.match(cleaned):
        cleaned = f"_{cleaned}"
    return cleaned


def _fit_filename_stem(
    raw_stem: str,
    suffix: str = "",
    max_bytes: int = _MAX_FILENAME_BYTES,
    guard_reserved: bool = True,
) -> str:
    """Enforce reserved-name guard and strict UTF-8 byte cap including suffix and .md."""
    budget = max(1, max_bytes - len(b".md") - len(suffix.encode("utf-8")))
    stem = re.sub(r"^[.\s]+|[.\s]+$", "", str(raw_stem or ""))
    stem = re.sub(r"[.\s]+$", "", _utf8_truncate(stem, budget))
    if not stem or not stem.replace("\u200C", "").strip():
        stem = _utf8_truncate("Untitled", budget)
    if guard_reserved and _RESERVED_WIN_NAME_RE.match(stem):
        stem = re.sub(r"[.\s]+$", "", _utf8_truncate(f"_{stem}", budget))
    return stem


def _sanitize_filename_segment(segment: str) -> str:
    """Sanitize a filename stem using the full 7-step cross-platform contract."""
    core = _sanitize_title_core(segment)
    return _fit_filename_stem(core or "Untitled", suffix="", max_bytes=_MAX_FILENAME_BYTES, guard_reserved=True)


def compute_bytes_sha256(data: bytes) -> str:
    """Compute lowercase SHA-256 hex digest of an in-memory byte snapshot."""
    return hashlib.sha256(data).hexdigest()


def compute_file_sha256(path: Path) -> str:
    """Compute lowercase SHA-256 hex digest of a file."""
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(65536)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def is_external_pdf(pdf_path: Path, vault_root: Path | None = None) -> bool:
    """Return True when the resolved PDF path resides outside the Obsidian vault."""
    resolved_vault = (VAULT_ROOT if vault_root is None else vault_root).resolve()
    resolved_pdf = pdf_path.resolve()
    return not resolved_pdf.is_relative_to(resolved_vault)


def compute_external_path_sha256(pdf_path: Path) -> str:
    """Compute a stable SHA-256 identifier for a normalized resolved external PDF path."""
    resolved_str = os.path.normcase(str(pdf_path.resolve())).replace("\\", "/")
    return hashlib.sha256(resolved_str.encode("utf-8")).hexdigest()


def vault_relative_pdf_path(pdf_path: Path, vault_root: Path | None = None) -> str:
    """Return a forward-slash vault-relative PDF path, or filename if outside the vault."""
    resolved_vault = (VAULT_ROOT if vault_root is None else vault_root).resolve()
    resolved_pdf = pdf_path.resolve()
    if resolved_pdf.is_relative_to(resolved_vault):
        return resolved_pdf.relative_to(resolved_vault).as_posix()
    return pdf_path.name


def output_report_path(md_path: Path, vault_root: Path | None = None) -> str:
    """Return a forward-slash vault-relative Markdown path for OUTPUT: status lines."""
    resolved_vault = (VAULT_ROOT if vault_root is None else vault_root).resolve()
    resolved_md = md_path.resolve()
    if resolved_md.is_relative_to(resolved_vault):
        return resolved_md.relative_to(resolved_vault).as_posix()
    return resolved_md.as_posix()


def escape_wikilink_path(path_str: str) -> str:
    """Normalize separators and escape characters that break Obsidian wikilinks."""
    normalized = path_str.replace("\\", "/").replace("\r", " ").replace("\n", " ").strip()
    return (
        normalized.replace("[", r"\[")
        .replace("]", r"\]")
        .replace("|", r"\|")
        .replace("#", r"\#")
        .replace("^", r"\^")
    )


def source_wikilink(pdf_path: Path, vault_root: Path | None = None) -> str:
    """Build an Obsidian wikilink back to the source PDF."""
    rel = escape_wikilink_path(vault_relative_pdf_path(pdf_path, vault_root))
    return f"[[{rel}]]"


def page_deeplink_heading(escaped_pdf_path: str, page_num: int) -> str:
    """Format a level-2 page heading with an Obsidian PDF page deep-link."""
    return f"## [[{escaped_pdf_path}#page={page_num}|صفحه {page_num}]]"


def fallback_deeplink_heading(escaped_pdf_path: str, start_page: int, end_page: int) -> str:
    """Format a fallback chunk heading when Gemini omits [[PAGE:N]] markers."""
    label = f"صفحه {start_page}" if start_page == end_page else f"صفحات {start_page} تا {end_page}"
    return f"## [[{escaped_pdf_path}#page={start_page}|{label}]]"


def strip_outer_markdown_fence(text: str) -> str:
    """Normalize newlines and strip an accidental outer ```markdown fence if present."""
    normalized = text.replace("\r\n", "\n").replace("\r", "\n").strip()
    lines = normalized.split("\n")
    if (
        len(lines) >= 2
        and re.match(r"^```(?:markdown|md)?\s*$", lines[0], re.IGNORECASE)
        and re.match(r"^```\s*$", lines[-1])
    ):
        return "\n".join(lines[1:-1]).strip()
    return normalized


class InvalidFrontmatterError(RuntimeError):
    """Raised when Markdown YAML frontmatter is syntactically invalid or unsupported."""


class ChunkValidationError(RuntimeError):
    """Non-transient error raised when an extracted chunk fails truncation or page coverage checks."""


class RemoteCleanupError(RuntimeError):
    """Non-transient error raised when deleting a remote Gemini uploaded file fails."""


def _canonical_body(text: str) -> str:
    """Normalize line endings and outer blank separator lines for exact body equality checks."""
    return text.replace("\r\n", "\n").replace("\r", "\n").strip("\n")


def _canonical_text(text: str) -> str:
    """Normalize line endings and strip optional UTF-8 BOM for exact whole-file checks."""
    normalized = text.replace("\r\n", "\n").replace("\r", "\n")
    if normalized.startswith("\ufeff"):
        normalized = normalized[1:]
    return normalized


def _strip_yaml_comment(
    line: str,
    *,
    allow_block_list_prefix: bool = False,
    in_flow: bool = False,
) -> str:
    """Strip an unquoted trailing # comment from a single YAML line without opening quotes mid-word."""
    idx = 0
    n = len(line)
    if not in_flow and allow_block_list_prefix:
        ws_end = 0
        while ws_end < n and line[ws_end].isspace():
            ws_end += 1
        if ws_end < n and line[ws_end] == "-" and (ws_end + 1 == n or line[ws_end + 1].isspace()):
            idx = ws_end + 1
            while idx < n and line[idx].isspace():
                idx += 1

    in_quote: str | None = None
    escaped = False
    flow_depth = 1 if in_flow else 0
    at_token_start = True
    pending_colon = False
    while idx < n:
        ch = line[idx]
        if escaped:
            escaped = False
            idx += 1
            continue
        if in_quote is not None:
            if ch == "\\" and in_quote == '"':
                escaped = True
                idx += 1
                continue
            if in_quote == "'" and ch == "'" and idx + 1 < n and line[idx + 1] == "'":
                idx += 2
                continue
            if ch == in_quote:
                in_quote = None
            idx += 1
            continue
        if ch == "#" and (idx == 0 or line[idx - 1].isspace()):
            return line[:idx].rstrip()
        if ch in ('"', "'"):
            if at_token_start:
                in_quote = ch
            at_token_start = False
            pending_colon = False
            idx += 1
            continue
        if ch in ("[", "{"):
            flow_depth += 1
            at_token_start = True
            pending_colon = False
        elif ch in ("]", "}"):
            if flow_depth > 0:
                flow_depth -= 1
            at_token_start = False
            pending_colon = False
        elif flow_depth > 0:
            if ch == ",":
                at_token_start = True
                pending_colon = False
            elif ch == ":":
                pending_colon = True
                at_token_start = False
            elif ch.isspace():
                if pending_colon:
                    at_token_start = True
                    pending_colon = False
            else:
                at_token_start = False
                pending_colon = False
        elif not ch.isspace():
            at_token_start = False
        idx += 1
    return line


def _scan_flow_delta(
    text: str,
    start_stack: list[str] | None = None,
    *,
    allow_block_list_prefix: bool = False,
) -> list[str]:
    """Update YAML flow bracket stack ('[' / '{') across a line, rejecting unclosed quotes or mismatches."""
    stack = list(start_stack) if start_stack is not None else []
    idx = 0
    n = len(text)
    if not stack and allow_block_list_prefix:
        ws_end = 0
        while ws_end < n and text[ws_end].isspace():
            ws_end += 1
        if ws_end < n and text[ws_end] == "-" and (ws_end + 1 == n or text[ws_end + 1].isspace()):
            idx = ws_end + 1
            while idx < n and text[idx].isspace():
                idx += 1

    in_quote: str | None = None
    escaped = False
    at_token_start = True
    pending_colon = False
    while idx < n:
        ch = text[idx]
        if escaped:
            escaped = False
            idx += 1
            continue
        if in_quote is not None:
            if ch == "\\" and in_quote == '"':
                escaped = True
                idx += 1
                continue
            if in_quote == "'" and ch == "'" and idx + 1 < n and text[idx + 1] == "'":
                idx += 2
                continue
            if ch == in_quote:
                in_quote = None
            idx += 1
            continue
        if ch == "#" and (idx == 0 or text[idx - 1].isspace()):
            break
        if ch in ('"', "'"):
            if at_token_start:
                in_quote = ch
            at_token_start = False
            pending_colon = False
            idx += 1
            continue
        if ch in ("[", "{"):
            stack.append(ch)
            at_token_start = True
            pending_colon = False
        elif ch == "]":
            if not stack or stack[-1] != "[":
                raise InvalidFrontmatterError("Unexpected or mismatched ']' in YAML frontmatter.")
            stack.pop()
            at_token_start = False
            pending_colon = False
        elif ch == "}":
            if not stack or stack[-1] != "{":
                raise InvalidFrontmatterError("Unexpected or mismatched '}' in YAML frontmatter.")
            stack.pop()
            at_token_start = False
            pending_colon = False
        elif stack:
            if ch == ",":
                at_token_start = True
                pending_colon = False
            elif ch == ":":
                pending_colon = True
                at_token_start = False
            elif ch.isspace():
                if pending_colon:
                    at_token_start = True
                    pending_colon = False
            else:
                at_token_start = False
                pending_colon = False
        elif not ch.isspace():
            at_token_start = False
        idx += 1
    if in_quote is not None:
        raise InvalidFrontmatterError("Unclosed quoted string in YAML frontmatter.")
    return stack


def _validate_flow_mapping(flow_text: str) -> None:
    """Validate basic syntax of a YAML flow mapping '{k: v, ...}'."""
    cleaned = flow_text.strip()
    if not cleaned.startswith("{") or not cleaned.endswith("}"):
        raise InvalidFrontmatterError(f"Invalid YAML flow mapping: {flow_text!r}")
    inner = cleaned[1:-1].strip()
    if not inner:
        return
    entries: list[str] = []
    buf: list[str] = []
    in_quote: str | None = None
    escaped = False
    nested_stack: list[str] = []
    at_token_start = True
    pending_colon = False
    idx = 0
    n = len(inner)
    while idx < n:
        ch = inner[idx]
        if escaped:
            buf.append(ch)
            escaped = False
            idx += 1
            continue
        if in_quote is not None:
            if ch == "\\" and in_quote == '"':
                buf.append(ch)
                escaped = True
                idx += 1
                continue
            if in_quote == "'" and ch == "'" and idx + 1 < n and inner[idx + 1] == "'":
                buf.append("''")
                idx += 2
                continue
            if ch == in_quote:
                in_quote = None
            buf.append(ch)
            idx += 1
            continue
        if ch in ('"', "'"):
            if at_token_start:
                in_quote = ch
            at_token_start = False
            pending_colon = False
            buf.append(ch)
            idx += 1
            continue
        if ch in ("[", "{"):
            nested_stack.append(ch)
            at_token_start = True
            pending_colon = False
        elif ch == "]":
            if not nested_stack or nested_stack[-1] != "[":
                raise InvalidFrontmatterError(f"Malformed YAML flow mapping: {flow_text!r}")
            nested_stack.pop()
            at_token_start = False
            pending_colon = False
        elif ch == "}":
            if not nested_stack or nested_stack[-1] != "{":
                raise InvalidFrontmatterError(f"Malformed YAML flow mapping: {flow_text!r}")
            nested_stack.pop()
            at_token_start = False
            pending_colon = False
        elif ch == "," and not nested_stack:
            entries.append("".join(buf).strip())
            buf = []
            at_token_start = True
            pending_colon = False
            idx += 1
            continue
        elif ch == ",":
            at_token_start = True
            pending_colon = False
        elif ch == ":":
            pending_colon = True
            at_token_start = False
        elif ch.isspace():
            if pending_colon:
                at_token_start = True
                pending_colon = False
        else:
            at_token_start = False
            pending_colon = False
        buf.append(ch)
        idx += 1
    if in_quote is not None or nested_stack:
        raise InvalidFrontmatterError(f"Malformed YAML flow mapping: {flow_text!r}")
    entries.append("".join(buf).strip())
    for idx_e, entry in enumerate(entries):
        if not entry:
            if idx_e == len(entries) - 1:
                continue
            raise InvalidFrontmatterError(f"Empty entry in YAML flow mapping: {flow_text!r}")
        # Check for unquoted ':' separating key and value
        has_colon = False
        q: str | None = None
        esc = False
        key_at_start = True
        key_buf: list[str] = []
        k_idx = 0
        k_len = len(entry)
        while k_idx < k_len:
            c = entry[k_idx]
            if esc:
                key_buf.append(c)
                esc = False
                k_idx += 1
                continue
            if q is not None:
                if c == "\\" and q == '"':
                    key_buf.append(c)
                    esc = True
                    k_idx += 1
                    continue
                if q == "'" and c == "'" and k_idx + 1 < k_len and entry[k_idx + 1] == "'":
                    key_buf.append("''")
                    k_idx += 2
                    continue
                if c == q:
                    q = None
                key_buf.append(c)
                k_idx += 1
                continue
            if c in ('"', "'"):
                if key_at_start:
                    q = c
                key_at_start = False
                key_buf.append(c)
                k_idx += 1
                continue
            if c == ":":
                has_colon = True
                break
            if not c.isspace():
                key_at_start = False
            key_buf.append(c)
            k_idx += 1
        if not has_colon or not "".join(key_buf).strip():
            raise InvalidFrontmatterError(f"Malformed entry in YAML flow mapping: {entry!r}")


def _unquote_yaml_scalar(raw_val: str) -> str:
    """Unquote a YAML scalar value, rejecting unclosed quotes."""
    val = _strip_yaml_comment(raw_val).strip()
    if not val or val in {"null", "~"}:
        return ""
    if val[0] == '"':
        if len(val) < 2 or val[-1] != '"':
            raise InvalidFrontmatterError(f"Unclosed double-quoted YAML scalar: {raw_val!r}")
        try:
            return str(json.loads(val))
        except json.JSONDecodeError as exc:
            raise InvalidFrontmatterError(f"Invalid double-quoted YAML scalar: {raw_val!r}") from exc
    if val[0] == "'":
        if len(val) < 2 or val[-1] != "'":
            raise InvalidFrontmatterError(f"Unclosed single-quoted YAML scalar: {raw_val!r}")
        return val[1:-1].replace("''", "'")
    return val


def _parse_flow_list(flow_text: str) -> list[str]:
    """Parse a single- or multi-line YAML flow list '[a, b]' without corrupting brackets."""
    cleaned = flow_text.strip()
    if not cleaned.startswith("[") or not cleaned.endswith("]"):
        raise InvalidFrontmatterError(f"Invalid YAML flow list: {flow_text!r}")
    inner = cleaned[1:-1].strip()
    if not inner:
        return []

    items: list[str] = []
    buf: list[str] = []
    in_quote: str | None = None
    escaped = False
    at_token_start = True
    pending_colon = False
    idx = 0
    n = len(inner)
    while idx < n:
        ch = inner[idx]
        if escaped:
            buf.append(ch)
            escaped = False
            idx += 1
            continue
        if in_quote is not None:
            if ch == "\\" and in_quote == '"':
                buf.append(ch)
                escaped = True
                idx += 1
                continue
            if in_quote == "'" and ch == "'" and idx + 1 < n and inner[idx + 1] == "'":
                buf.append("''")
                idx += 2
                continue
            if ch == in_quote:
                in_quote = None
            buf.append(ch)
            idx += 1
            continue
        if ch in ('"', "'"):
            if at_token_start:
                in_quote = ch
            at_token_start = False
            pending_colon = False
            buf.append(ch)
            idx += 1
            continue
        if ch == ",":
            token_raw = "".join(buf).strip()
            if token_raw:
                token = _unquote_yaml_scalar(token_raw).strip()
                if token:
                    items.append(token)
            buf = []
            at_token_start = True
            pending_colon = False
            idx += 1
            continue
        if ch in ("[", "{"):
            at_token_start = True
            pending_colon = False
        elif ch == ":":
            pending_colon = True
            at_token_start = False
        elif ch.isspace():
            if pending_colon:
                at_token_start = True
                pending_colon = False
        else:
            at_token_start = False
            pending_colon = False
        buf.append(ch)
        idx += 1

    if in_quote is not None:
        raise InvalidFrontmatterError("Unclosed quote inside YAML flow list.")
    trailing_raw = "".join(buf).strip()
    if trailing_raw:
        token = _unquote_yaml_scalar(trailing_raw).strip()
        if token:
            items.append(token)
    return items


def _parse_yaml_list_block(raw_lines: list[str]) -> list[str]:
    """Parse a YAML list key block (flow, multi-line flow, or block '- item') into list[str]."""
    if not raw_lines:
        return []
    first_raw = raw_lines[0].split(":", 1)[1]
    first_val = _strip_yaml_comment(first_raw).strip()

    if first_val.startswith("{"):
        raise InvalidFrontmatterError("Expected YAML list, found flow mapping.")

    if first_val.startswith("["):
        flow_parts = [first_val]
        for sub in raw_lines[1:]:
            sub_clean = _strip_yaml_comment(sub, in_flow=True).strip()
            if sub_clean:
                flow_parts.append(sub_clean)
        return _parse_flow_list(" ".join(flow_parts))

    if first_val in {"null", "~"}:
        if any(_strip_yaml_comment(s, allow_block_list_prefix=True).strip() for s in raw_lines[1:]):
            raise InvalidFrontmatterError("Unexpected lines after null YAML list.")
        return []

    if first_val:
        if any(_strip_yaml_comment(s, allow_block_list_prefix=True).strip() for s in raw_lines[1:]):
            raise InvalidFrontmatterError(f"Unsupported multi-line YAML value after {first_val!r}.")
        scalar = _unquote_yaml_scalar(first_val).strip()
        return [scalar] if scalar else []

    # Check if continuation is a multi-line flow list starting on the next line
    non_empty_subs = [
        _strip_yaml_comment(s, allow_block_list_prefix=True).strip()
        for s in raw_lines[1:]
        if _strip_yaml_comment(s, allow_block_list_prefix=True).strip()
    ]
    if not non_empty_subs:
        return []
    if non_empty_subs[0].startswith("{"):
        raise InvalidFrontmatterError("Expected YAML list, found flow mapping.")
    if non_empty_subs[0].startswith("["):
        return _parse_flow_list(" ".join(non_empty_subs))

    items: list[str] = []
    for sub_clean in non_empty_subs:
        if sub_clean == "-":
            continue
        if not sub_clean.startswith("- "):
            raise InvalidFrontmatterError(f"Expected YAML list item '- ...', found {sub_clean!r}")
        item_val = _unquote_yaml_scalar(sub_clean[2:]).strip()
        if item_val:
            items.append(item_val)
    return items


def parse_frontmatter_document(
    text: str,
    *,
    strict: bool = True,
) -> tuple[dict[str, str], list[tuple[str, list[str]]], dict[str, list[str]], str]:
    """Parse YAML frontmatter strictly, preserving user-owned keys and multi-line lists."""
    normalized = text.replace("\r\n", "\n").replace("\r", "\n")
    if normalized.startswith("\ufeff"):
        normalized = normalized[1:]

    if not (normalized == "---" or normalized.startswith("---\n")):
        return {}, [], {}, normalized

    empty_match = _EMPTY_FRONTMATTER_RE.match(normalized)
    if empty_match:
        return {}, [], {}, empty_match.group(1)

    match = _FRONTMATTER_RE.match(normalized)
    if not match:
        if strict:
            raise InvalidFrontmatterError("Unclosed YAML frontmatter.")
        return {}, [], {}, normalized

    blocks: list[tuple[str, list[str]]] = []
    current_key: str | None = None
    current_lines: list[str] = []
    flow_stack: list[str] = []
    seen_keys: set[str] = set()

    for raw_line in match.group(1).splitlines():
        if "\t" in raw_line[: len(raw_line) - len(raw_line.lstrip())]:
            raise InvalidFrontmatterError("Tab indentation is invalid in YAML frontmatter.")
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("#"):
            if current_key is not None:
                current_lines.append(raw_line)
            continue

        indent = len(raw_line) - len(raw_line.lstrip(" "))
        if flow_stack:
            if current_key is None:
                raise InvalidFrontmatterError("Unexpected YAML continuation before key.")
            current_lines.append(raw_line)
            flow_stack = _scan_flow_delta(raw_line, flow_stack)
            continue

        if indent == 0:
            if stripped.startswith("- "):
                raise InvalidFrontmatterError("YAML frontmatter root must be a mapping, not a list.")
            if ":" not in raw_line:
                raise InvalidFrontmatterError(f"Invalid YAML frontmatter line: {raw_line!r}")
            key_part, val_part = raw_line.split(":", 1)
            key = key_part.strip()
            if not key or any(c in key for c in "[]{}#"):
                raise InvalidFrontmatterError(f"Invalid YAML frontmatter key: {key_part!r}")
            if key in seen_keys:
                raise InvalidFrontmatterError(f"Duplicate top-level YAML key: {key!r}")
            if current_key is not None:
                blocks.append((current_key, current_lines))
            current_key = key
            current_lines = [raw_line]
            seen_keys.add(key)
            flow_stack = _scan_flow_delta(val_part)
        else:
            if current_key is None:
                raise InvalidFrontmatterError("Unexpected indentation before first YAML key.")
            current_lines.append(raw_line)
            flow_stack = _scan_flow_delta(raw_line, flow_stack, allow_block_list_prefix=True)

    if flow_stack:
        raise InvalidFrontmatterError(f"Unclosed {flow_stack[-1]!r} in YAML frontmatter.")
    if current_key is not None:
        blocks.append((current_key, current_lines))

    meta: dict[str, str] = {}
    user_blocks: list[tuple[str, list[str]]] = []
    user_lists: dict[str, list[str]] = {}
    for key, raw_lines in blocks:
        val_part = raw_lines[0].split(":", 1)[1]
        cleaned_first_val = _strip_yaml_comment(val_part).strip()
        if key in _LIST_USER_KEYS:
            parsed_list = _parse_yaml_list_block(raw_lines)
            user_lists[key] = parsed_list
            user_blocks.append((key, raw_lines))
            meta[key] = ""
        elif key in _MANAGED_FRONTMATTER_KEYS:
            if any(_strip_yaml_comment(s, allow_block_list_prefix=True).strip() for s in raw_lines[1:]):
                raise InvalidFrontmatterError(f"Unexpected multi-line structure for key {key!r}.")
            if cleaned_first_val.startswith(("{", "[")):
                raise InvalidFrontmatterError(f"Expected scalar value for key {key!r}.")
            meta[key] = _unquote_yaml_scalar(val_part)
        else:
            # Preserve arbitrary user-owned keys losslessly; still validate flow mappings/scalars
            in_flow_cont = cleaned_first_val.startswith(("{", "["))
            sub_clean = [
                _strip_yaml_comment(s, allow_block_list_prefix=not in_flow_cont, in_flow=in_flow_cont).strip()
                for s in raw_lines[1:]
                if _strip_yaml_comment(s, allow_block_list_prefix=not in_flow_cont, in_flow=in_flow_cont).strip()
            ]
            if cleaned_first_val.startswith("{"):
                flow_text = " ".join([cleaned_first_val, *sub_clean])
                _validate_flow_mapping(flow_text)
            elif not sub_clean:
                meta[key] = _unquote_yaml_scalar(val_part)
            elif sub_clean[0].startswith("{"):
                _validate_flow_mapping(" ".join(sub_clean))
            user_blocks.append((key, raw_lines))

    return meta, user_blocks, user_lists, match.group(2)


def parse_frontmatter(text: str) -> tuple[dict[str, str], str]:
    """Parse YAML frontmatter key/value pairs and return (metadata, body)."""
    meta, _user_blocks, _user_lists, body = parse_frontmatter_document(text, strict=False)
    return meta, body


def parse_frontmatter_related(text: str) -> list[str]:
    """Extract existing related list entries from YAML frontmatter without external YAML libs."""
    _meta, _user_blocks, user_lists, _body = parse_frontmatter_document(text, strict=False)
    return list(user_lists.get("related", []))


def read_existing_extract(md_path: Path) -> tuple[dict[str, str], str]:
    """Read an existing Markdown extract's frontmatter and body."""
    content = md_path.read_text(encoding="utf-8-sig")
    return parse_frontmatter(content)


def read_existing_extract_full(
    md_path: Path,
) -> tuple[dict[str, str], list[str], str, list[tuple[str, list[str]]], dict[str, list[str]]]:
    """Read strict frontmatter metadata, user blocks, user lists, and body from an existing extract."""
    content = md_path.read_text(encoding="utf-8-sig")
    meta, user_blocks, user_lists, body = parse_frontmatter_document(content, strict=True)
    return meta, list(user_lists.get("related", [])), body, user_blocks, user_lists


def _unescape_wikilink_inner(inner: str) -> str:
    return re.sub(r"\\([\[\]|#^])", r"\1", inner).replace("\\", "/").strip()


def _source_wikilink_matches(existing_source: str, expected_source: str) -> bool:
    s1 = existing_source.strip()
    s2 = expected_source.strip()
    if s1 == s2:
        return True
    if not (s1.startswith("[[") and s1.endswith("]]") and s2.startswith("[[") and s2.endswith("]]")):
        return False
    return _unescape_wikilink_inner(s1[2:-2]) == _unescape_wikilink_inner(s2[2:-2])


def verify_target_ownership(
    dest: Path,
    expected_source: str,
    expected_external_path_sha256: str | None = None,
) -> tuple[dict[str, str], list[tuple[str, list[str]]], dict[str, list[str]], str]:
    """Verify an existing destination file is a valid pdf-extract owned by expected_source."""
    content = dest.read_text(encoding="utf-8-sig")
    meta, user_blocks, user_lists, body = parse_frontmatter_document(content, strict=True)
    note_type = meta.get("type", "").strip()
    source_pdf = meta.get("source_pdf", "").strip()
    existing_ext_sha = meta.get("source_path_sha256", "").strip().lower()
    if note_type != "pdf-extract" or not source_pdf or not _source_wikilink_matches(source_pdf, expected_source):
        raise RuntimeError(
            f"Target file {dest} is not a pdf-extract owned by {expected_source}; refusing to overwrite."
        )
    if expected_external_path_sha256 is not None:
        if not existing_ext_sha or existing_ext_sha != expected_external_path_sha256.lower():
            raise RuntimeError(
                f"Target file {dest} is not owned by external source {expected_source} (source_path_sha256 mismatch); refusing to overwrite."
            )
    elif existing_ext_sha:
        raise RuntimeError(
            f"Target file {dest} belongs to an external PDF (unexpected source_path_sha256); refusing to overwrite."
        )
    return meta, user_blocks, user_lists, body


def find_existing_extract_for_pdf(
    output_dir: Path,
    expected_source: str,
    expected_external_path_sha256: str | None = None,
    reserved_paths: set[str] | None = None,
) -> Path | None:
    """Scan output_dir for an existing extract matching source_pdf (and source_path_sha256 if external)."""
    if not output_dir.is_dir():
        return None
    matches: list[Path] = []
    for cand in sorted(output_dir.glob("*.md")):
        if not cand.is_file():
            continue
        try:
            content = cand.read_text(encoding="utf-8-sig")
            meta, _blocks, _lists, _body = parse_frontmatter_document(content, strict=True)
        except (OSError, InvalidFrontmatterError):
            continue
        if meta.get("type", "").strip() != "pdf-extract":
            continue
        source_pdf = meta.get("source_pdf", "").strip()
        if not source_pdf or not _source_wikilink_matches(source_pdf, expected_source):
            continue
        cand_ext_sha = meta.get("source_path_sha256", "").strip().lower()
        if expected_external_path_sha256 is not None:
            if cand_ext_sha != expected_external_path_sha256.lower():
                continue
        elif cand_ext_sha:
            continue
        matches.append(cand)

    if len(matches) > 1:
        listed = ", ".join(str(p) for p in matches)
        raise RuntimeError(f"Multiple existing extracts match {expected_source}: {listed}")
    if len(matches) == 1:
        matched = matches[0]
        if reserved_paths is not None:
            key = os.path.normcase(str(matched.resolve()))
            if key in reserved_paths:
                raise RuntimeError(f"Duplicate source collision on existing extract {matched}.")
            reserved_paths.add(key)
        return matched
    return None


def output_path_for(
    pdf_path: Path,
    input_target: Path,
    output_dir: Path,
    default_input_dir: Path | None = None,
    vault_root: Path | None = None,
    reserved_paths: set[str] | None = None,
) -> Path:
    """Compute a collision-safe destination .md path with 7-step sanitization and batch reservation."""
    resolved_pdf = pdf_path.resolve()
    resolved_input = input_target.resolve()
    resolved_default_in = (DEFAULT_INPUT_DIR if default_input_dir is None else default_input_dir).resolve()
    resolved_vault = (VAULT_ROOT if vault_root is None else vault_root).resolve()

    if resolved_pdf.is_relative_to(resolved_default_in) and (
        not input_target.is_dir()
        or resolved_input.is_relative_to(resolved_default_in)
        or resolved_default_in.is_relative_to(resolved_input)
    ):
        rel = resolved_pdf.relative_to(resolved_default_in)
    elif input_target.is_dir() and resolved_pdf.is_relative_to(resolved_input):
        rel = resolved_pdf.relative_to(resolved_input)
    elif resolved_pdf.is_relative_to(resolved_vault):
        rel = resolved_pdf.relative_to(resolved_vault)
    else:
        rel = Path(pdf_path.name)

    clean_stem = _sanitize_title_core(pdf_path.stem) or "Untitled"
    parent_parts = rel.parts[:-1]
    if not parent_parts:
        base_stem = clean_stem
    else:
        slug_parts = [_sanitize_title_core(part) or "folder" for part in parent_parts]
        folder_slug = "__".join(slug_parts)
        base_stem = f"{folder_slug}__{clean_stem}"

    expected_source = source_wikilink(pdf_path, resolved_vault)
    expected_ext_sha = (
        compute_external_path_sha256(pdf_path) if is_external_pdf(pdf_path, resolved_vault) else None
    )
    unique_key = (
        resolved_pdf.relative_to(resolved_vault).as_posix()
        if resolved_pdf.is_relative_to(resolved_vault)
        else os.path.normcase(str(resolved_pdf)).replace("\\", "/")
    )
    short_hash = hashlib.sha256(unique_key.encode("utf-8")).hexdigest()[:8]

    def _norm_key(p: Path) -> str:
        return os.path.normcase(str(p.resolve()))

    def _is_available_or_owned(cand: Path) -> bool:
        key = _norm_key(cand)
        if reserved_paths is not None and key in reserved_paths:
            return False
        if not cand.exists():
            return True
        try:
            existing_meta, _ = read_existing_extract(cand)
        except (OSError, InvalidFrontmatterError):
            # Unreadable or invalid frontmatter at exact base stem -> return base cand so ownership guard refuses cleanly.
            return cand == base_candidate
        existing_type = existing_meta.get("type", "").strip()
        existing_source = existing_meta.get("source_pdf", "").strip()
        if existing_type != "pdf-extract" or not existing_source:
            # Unrelated note (e.g., type: source) -> keep base cand so ownership check refuses without overwriting.
            return cand == base_candidate
        if not _source_wikilink_matches(existing_source, expected_source):
            return False
        existing_ext_sha = existing_meta.get("source_path_sha256", "").strip().lower()
        if expected_ext_sha is not None:
            return existing_ext_sha == expected_ext_sha.lower()
        return not existing_ext_sha

    fitted_base = _fit_filename_stem(base_stem, suffix="", max_bytes=_MAX_FILENAME_BYTES, guard_reserved=True)
    base_candidate = output_dir / f"{fitted_base}.md"
    if _is_available_or_owned(base_candidate):
        if reserved_paths is not None:
            reserved_paths.add(_norm_key(base_candidate))
        return base_candidate

    for attempt in range(1, 10000):
        disambig_suffix = f"__{short_hash}" if attempt == 1 else f"__{short_hash}_{attempt}"
        fitted_stem = _fit_filename_stem(
            base_stem,
            suffix=disambig_suffix,
            max_bytes=_MAX_FILENAME_BYTES,
            guard_reserved=True,
        )
        candidate = output_dir / f"{fitted_stem}{disambig_suffix}.md"
        if _is_available_or_owned(candidate):
            if reserved_paths is not None:
                reserved_paths.add(_norm_key(candidate))
            return candidate

    raise RuntimeError(f"Could not allocate unique destination path for {pdf_path}")


def build_chunk_prompt(start_page: int, end_page: int, total_pages: int) -> str:
    """Build a strict verbatim transcription prompt with absolute [[PAGE:N]] markers."""
    page_count = end_page - start_page + 1
    return f"""\
Transcribe EVERY page in this {page_count}-page PDF chunk verbatim into clean GitHub-Flavored Markdown for Obsidian.
These pages correspond strictly to absolute page numbers {start_page} through {end_page} (out of {total_pages} total pages in the source PDF).

Strict requirements:
1. Prefix EVERY page in order with an exact standalone marker line `[[PAGE:<absolute_page_number>]]`, starting with `[[PAGE:{start_page}]]` for the first page of this chunk and ending with `[[PAGE:{end_page}]]` for the last page of this chunk.
2. Transcribe ALL text verbatim. Do NOT summarize, paraphrase, skip pages, or omit content.
3. Preserve the original language(s) accurately (Persian, English, or mixed RTL/LTR). Repair reversed or visually reordered RTL Persian/Arabic text (common in pdf.js exports) and perform accurate OCR on scanned pages.
4. Use clean Persian typography with proper half-spaces (نیم‌فاصله, e.g., می‌دانم, کتاب‌ها, برنامه‌نویسی) and standard Persian letters (ی, ک).
5. Preserve section headings (`###` or deeper inside pages; reserve `##` for page boundaries), bullet/numbered lists, Markdown tables, code blocks with language fences, and mathematical formulas using LaTeX (`$...$` / `$$...$$`).
6. Output ONLY the Markdown content with no outer ```markdown wrapper and no commentary.\
"""


def _parse_marker_page_number(raw_digits: str) -> int:
    return int(raw_digits.translate(_DIGIT_TRANSLATION))


def _update_fence_state(line: str, fence_char: str, fence_len: int) -> tuple[bool, str, int]:
    """Return (is_fence_line, next_fence_char, next_fence_len) for a single Markdown line."""
    if fence_char:
        close_match = _FENCE_CLOSE_RE.match(line)
        if close_match and close_match.group(1)[0] == fence_char and len(close_match.group(1)) >= fence_len:
            return True, "", 0
        return True, fence_char, fence_len

    open_match = _FENCE_LINE_RE.match(line)
    if open_match:
        marker = open_match.group(1)
        rest = open_match.group(2)
        if not (marker.startswith("`") and "`" in rest):
            return True, marker[0], len(marker)
    return False, "", 0


def format_chunk_markdown(
    raw_text: str,
    escaped_pdf_path: str,
    start_page: int,
    end_page: int,
) -> str:
    """Validate strict standalone page-marker coverage outside code fences and replace with Obsidian headings."""
    cleaned = strip_outer_markdown_fence(raw_text)
    lines = cleaned.split("\n")
    marker_hits: list[tuple[int, int]] = []
    fence_char = ""
    fence_len = 0

    for idx, line in enumerate(lines):
        is_fence, fence_char, fence_len = _update_fence_state(line, fence_char, fence_len)
        if is_fence:
            continue
        m = _STANDALONE_PAGE_MARKER_RE.match(line)
        if m:
            raw_num = m.group(1) or m.group(2)
            marker_hits.append((idx, _parse_marker_page_number(raw_num)))

    expected = list(range(start_page, end_page + 1))
    if not marker_hits:
        raise ChunkValidationError(
            f"Missing page markers for pages {start_page}-{end_page}; expected markers {expected}."
        )

    found_nums = [num for _, num in marker_hits]
    chunk_len = end_page - start_page + 1
    # If the model numbered chunk pages 1..k instead of start_page..end_page, shift to absolute pages.
    use_offset = start_page > 1 and all(1 <= num <= chunk_len for num in found_nums)
    normalized_nums = [num + (start_page - 1) if use_offset else num for num in found_nums]

    if len(set(normalized_nums)) != len(normalized_nums):
        raise ChunkValidationError(
            f"Duplicate page markers in chunk {start_page}-{end_page}: {normalized_nums}."
        )
    if normalized_nums != expected:
        raise ChunkValidationError(
            f"Incomplete or out-of-order page markers for pages {start_page}-{end_page}: "
            f"got {normalized_nums}, expected {expected}."
        )

    out_lines = list(lines)
    for line_idx, raw_num in marker_hits:
        page_num = raw_num + (start_page - 1) if use_offset else raw_num
        heading = page_deeplink_heading(escaped_pdf_path, page_num)
        out_lines[line_idx] = f"\n{heading}\n"

    replaced = "\n".join(out_lines)
    replaced = re.sub(r"\n{3,}", "\n\n", replaced).strip()
    return replaced


def extract_persisted_page_numbers(body: str, escaped_pdf_path: str) -> list[int]:
    """Extract ordered persisted page numbers from standalone level-2 page headings outside code fences."""
    expected_inner = _unescape_wikilink_inner(escaped_pdf_path)
    pages: list[int] = []
    fence_char = ""
    fence_len = 0
    for line in body.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        is_fence, fence_char, fence_len = _update_fence_state(line, fence_char, fence_len)
        if is_fence:
            continue
        m = _PAGE_HEADING_RE.match(line.strip())
        if not m:
            continue
        if _unescape_wikilink_inner(m.group(1)) != expected_inner:
            continue
        if _FALLBACK_RANGE_LABEL_RE.search(m.group(3)):
            continue
        pages.append(int(m.group(2)))
    return pages


def validate_persisted_page_coverage(body: str, escaped_pdf_path: str, extracted_pages: int) -> None:
    """Verify persisted body contains exact ordered headings covering 1..extracted_pages before resuming."""
    found = extract_persisted_page_numbers(body, escaped_pdf_path)
    expected = list(range(1, extracted_pages + 1))
    if found != expected:
        raise RuntimeError(
            f"Persisted extract body page coverage mismatch: found pages {found}, expected {expected}; "
            "pass --force to re-extract."
        )


def gregorian_to_jalali(date_str: str) -> str:
    """Convert a YYYY-MM-DD Gregorian date string to ASCII zero-padded Jalali YYYY-MM-DD."""
    parsed = dt.date.fromisoformat(date_str)
    gy, gm, gd = parsed.year, parsed.month, parsed.day
    gdm = (0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334)
    gy2 = gy + 1 if gm > 2 else gy
    days = (
        355666
        + (365 * gy)
        + ((gy2 + 3) // 4)
        - ((gy2 + 99) // 100)
        + ((gy2 + 399) // 400)
        + gd
        + gdm[gm - 1]
    )
    jy = -1595 + (33 * (days // 12053))
    days %= 12053
    jy += 4 * (days // 1461)
    days %= 1461
    if days > 365:
        jy += (days - 1) // 365
        days = (days - 1) % 365
    if days < 186:
        jm = 1 + (days // 31)
        jd = 1 + (days % 31)
    else:
        jm = 7 + ((days - 186) // 30)
        jd = 1 + ((days - 186) % 30)
    return f"{jy:04d}-{jm:02d}-{jd:02d}"


def atomic_create_new_text(dest: Path, content: str) -> None:
    """Atomically publish a brand-new UTF-8 LF file without ever overwriting an existing file."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(
        dir=str(dest.parent),
        prefix=".ocr-",
        suffix=".tmp",
    )
    tmp_path = Path(tmp_name)
    fh_opened = False
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
            fh_opened = True
            fh.write(content)
            fh.flush()
            os.fsync(fh.fileno())
        try:
            os.link(tmp_path, dest)
        except FileExistsError:
            raise
        except OSError as exc:
            unsupported = exc.errno in {
                errno.EPERM,
                errno.ENOTSUP,
                errno.EOPNOTSUPP,
                errno.EXDEV,
                getattr(errno, "ENOSYS", -1),
            } or getattr(exc, "winerror", None) in {1, 50}
            if not unsupported:
                raise
            excl_fd = os.open(
                str(dest),
                os.O_WRONLY | os.O_CREAT | os.O_EXCL,
                0o600,
            )
            excl_opened = False
            try:
                with os.fdopen(excl_fd, "w", encoding="utf-8", newline="\n") as excl_fh:
                    excl_opened = True
                    excl_fh.write(content)
                    excl_fh.flush()
                    os.fsync(excl_fh.fileno())
            except BaseException:
                if not excl_opened:
                    try:
                        os.close(excl_fd)
                    except OSError:
                        pass
                raise
    except BaseException:
        if not fh_opened:
            try:
                os.close(fd)
            except OSError:
                pass
        raise
    finally:
        try:
            if tmp_path.exists():
                tmp_path.unlink()
        except OSError:
            pass


def atomic_write_text(dest: Path, content: str) -> None:
    """Atomically write UTF-8 LF text via an adjacent .ocr-*.tmp file and os.replace(), cleaning up on failure."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(
        dir=str(dest.parent),
        prefix=".ocr-",
        suffix=".tmp",
    )
    tmp_path = Path(tmp_name)
    fh_opened = False
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
            fh_opened = True
            fh.write(content)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_path, dest)
    except BaseException:
        if not fh_opened:
            try:
                os.close(fd)
            except OSError:
                pass
        try:
            if tmp_path.exists():
                tmp_path.unlink()
        except OSError:
            pass
        raise


def _format_yaml_list_lines(key: str, items: list[str]) -> list[str]:
    clean_items = [str(item).strip() for item in items if str(item).strip()]
    if not clean_items:
        return [f"{key}: []"]
    out = [f"{key}:"]
    for item in clean_items:
        out.append(f"  - {json.dumps(item, ensure_ascii=False)}")
    return out


def render_document(
    pdf_path: Path,
    body_with_header: str,
    model: str,
    total_pages: int,
    extracted_pages: int,
    status: str,
    vault_root: Path | None = None,
    date_str: str | None = None,
    related: list[str] | None = None,
    source_sha256: str | None = None,
    user_frontmatter_blocks: list[tuple[str, list[str]]] | None = None,
    user_lists: Mapping[str, list[str]] | None = None,
    source_path_sha256: str | None = None,
) -> str:
    """Assemble YAML frontmatter and Markdown body with LF line endings, preserving user metadata."""
    wikilink = source_wikilink(pdf_path, vault_root)
    sha256_val = source_sha256 if source_sha256 is not None else compute_file_sha256(pdf_path)
    if source_path_sha256 is not None:
        ext_path_sha = source_path_sha256
    elif is_external_pdf(pdf_path, vault_root):
        ext_path_sha = compute_external_path_sha256(pdf_path)
    else:
        ext_path_sha = ""
    today = date_str or dt.date.today().isoformat()
    shamsi = gregorian_to_jalali(today)
    clean_related = [str(item).strip() for item in (related or []) if str(item).strip()]
    list_map = dict(user_lists or {})
    if related is not None or "related" not in list_map:
        list_map["related"] = clean_related

    lines = [
        "---",
        "type: pdf-extract",
        f"source_pdf: {json.dumps(wikilink, ensure_ascii=False)}",
        f"source_sha256: {json.dumps(sha256_val, ensure_ascii=False)}",
    ]
    if ext_path_sha:
        lines.append(f"source_path_sha256: {json.dumps(ext_path_sha, ensure_ascii=False)}")
    lines.extend(
        [
            f"total_pages: {total_pages}",
            f"extracted_pages: {extracted_pages}",
            f"status: {status}",
            f"model: {json.dumps(model, ensure_ascii=False)}",
            f"date: {today}",
            f"date_shamsi: {json.dumps(shamsi, ensure_ascii=False)}",
        ]
    )

    wrote_related = False
    for key, raw_lines in user_frontmatter_blocks or []:
        if key in _MANAGED_FRONTMATTER_KEYS:
            continue
        if key in _LIST_USER_KEYS:
            lines.extend(_format_yaml_list_lines(key, list_map.get(key, [])))
            if key == "related":
                wrote_related = True
        else:
            lines.extend(raw_lines)

    if not wrote_related:
        lines.extend(_format_yaml_list_lines("related", list_map.get("related", [])))

    lines.append("---")
    frontmatter = "\n".join(lines)
    clean_body = body_with_header.replace("\r\n", "\n").replace("\r", "\n").strip()
    return f"{frontmatter}\n\n{clean_body}\n"


def file_state_name(uploaded_file: object) -> str:
    """Extract the uppercase state name from a Gemini File object."""
    state = getattr(uploaded_file, "state", None)
    return str(getattr(state, "name", state) or "").upper()


def _extract_http_status(exc: BaseException) -> int | None:
    """Inspect common SDK/HTTP status attributes without coupling to one client library."""
    for attr in ("status_code", "code", "status"):
        val = getattr(exc, attr, None)
        if isinstance(val, int):
            return val
    resp = getattr(exc, "response", None)
    if resp is not None:
        val = getattr(resp, "status_code", None)
        if isinstance(val, int):
            return val
    return None


class OpenAIResponseError(RuntimeError):
    """Non-transient error from an OpenAI-compatible provider or chunk guard."""


class OpenAIHTTPError(RuntimeError):
    """HTTP error from an OpenAI-compatible endpoint carrying status and provider message."""

    def __init__(self, status_code: int, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code


class _TrackExplicitAction(argparse.Action):
    """Record whether an option with a non-None default was explicitly supplied on the CLI."""

    def __call__(
        self,
        parser: argparse.ArgumentParser,
        namespace: argparse.Namespace,
        values: Any,
        option_string: str | None = None,
    ) -> None:
        setattr(namespace, self.dest, values)
        setattr(namespace, f"_{self.dest}_explicit", True)


def is_openrouter_host(url: str | None) -> bool:
    """Return True only when the URL uses http/https and targets openrouter.ai."""
    if not url:
        return False
    parsed = urllib.parse.urlparse(url.strip())
    if parsed.scheme.lower() not in {"http", "https"}:
        return False
    host = (parsed.hostname or "").lower().rstrip(".")
    return host == "openrouter.ai" or host.endswith(".openrouter.ai")


def is_openai_host(url: str | None) -> bool:
    """Return True only when the URL uses http/https and targets api.openai.com."""
    if not url:
        return False
    parsed = urllib.parse.urlparse(url.strip())
    if parsed.scheme.lower() not in {"http", "https"}:
        return False
    host = (parsed.hostname or "").lower().rstrip(".")
    return host == "api.openai.com"


_LOOPBACK_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})


def _redact_url(url: str) -> str:
    """Strip userinfo, query, and fragment from a URL before emitting it in error messages."""
    cleaned = str(url).strip()
    try:
        parsed = urllib.parse.urlsplit(cleaned)
    except ValueError:
        return "[invalid URL redacted]"
    netloc = parsed.netloc
    if "@" in netloc:
        netloc = netloc.rsplit("@", 1)[1]
    path = parsed.path
    if not netloc and "@" in path:
        slash_idx = path.find("/")
        at_idx = path.rfind("@", 0, slash_idx if slash_idx != -1 else len(path))
        if at_idx != -1:
            path = path[at_idx + 1 :]
    sanitized = urllib.parse.urlunsplit((parsed.scheme, netloc, path, "", ""))
    if parsed.query or parsed.fragment:
        return f"{sanitized} [query/fragment redacted]"
    return sanitized


def _validate_endpoint_scheme(parsed: urllib.parse.SplitResult, raw_url: str, label: str) -> None:
    """Require https:// except for strict loopback http:// endpoints."""
    scheme = parsed.scheme.lower()
    if scheme not in {"http", "https"} or not parsed.netloc or not parsed.hostname:
        raise ValueError(f"Invalid {label}: {_redact_url(raw_url)!r}")
    if scheme == "http":
        host = parsed.hostname.lower().rstrip(".")
        if host not in _LOOPBACK_HOSTS:
            raise ValueError(
                f"Insecure http:// {label} is not allowed for non-loopback host {parsed.hostname!r}; use https://."
            )


def normalize_openai_chat_url(base_url: str) -> str:
    """Validate an OpenAI-compatible base URL and normalize it to end with /chat/completions."""
    cleaned = base_url.strip()
    if not cleaned:
        return ""
    parsed = urllib.parse.urlsplit(cleaned)
    _validate_endpoint_scheme(parsed, base_url, "OpenAI-compatible base URL")
    if parsed.query or parsed.fragment:
        raise ValueError(
            f"OpenAI-compatible base URL must not include query string or fragment: {_redact_url(base_url)!r}"
        )
    path = parsed.path.rstrip("/")
    if not path.endswith("/chat/completions"):
        path = f"{path}/chat/completions"
    return urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, path, "", ""))


def resolve_provider(args: argparse.Namespace, env: Mapping[str, str] | None = None) -> str:
    """Resolve backend provider ('gemini' or 'openai') from CLI flags and env vars."""
    env_map = os.environ if env is None else env
    cli_explicit = getattr(args, "_provider_explicit", False) or getattr(args, "provider", "auto") != "auto"
    if cli_explicit:
        requested = str(args.provider).strip().lower()
    else:
        requested = env_map.get("PDF_API_PROVIDER", "").strip().lower() or "auto"

    if requested not in VALID_PROVIDERS:
        raise ValueError(
            f"Unsupported PDF_API_PROVIDER={requested!r} (expected one of: {', '.join(VALID_PROVIDERS)})."
        )

    if requested != "auto":
        return requested

    cli_base_url = (getattr(args, "base_url", None) or "").strip()
    pdf_api_base_url = env_map.get("PDF_API_BASE_URL", "").strip()
    openai_base_url = env_map.get("OPENAI_BASE_URL", "").strip()
    if cli_base_url or pdf_api_base_url or openai_base_url:
        return "openai"
    return "gemini"


def resolve_openai_base_url(args: argparse.Namespace, env: Mapping[str, str] | None = None) -> str:
    """Resolve OpenAI-compatible base URL in precedence order."""
    env_map = os.environ if env is None else env
    return (
        (getattr(args, "base_url", None) or "").strip()
        or env_map.get("PDF_API_BASE_URL", "").strip()
        or env_map.get("OPENAI_BASE_URL", "").strip()
    )


def resolve_gemini_base_url(args: argparse.Namespace, env: Mapping[str, str] | None = None) -> str:
    """Resolve and validate Gemini base URL from explicit --base-url or GEMINI_BASE_URL."""
    env_map = os.environ if env is None else env
    raw = (
        (getattr(args, "base_url", None) or "").strip()
        or env_map.get("GEMINI_BASE_URL", "").strip()
    )
    if not raw:
        return ""
    parsed = urllib.parse.urlsplit(raw)
    _validate_endpoint_scheme(parsed, raw, "Gemini base URL")
    if parsed.query or parsed.fragment:
        raise ValueError(
            f"Gemini base URL must not include query string or fragment: {_redact_url(raw)!r}"
        )
    return raw


def resolve_model(
    args: argparse.Namespace,
    target_url: str = "",
    env: Mapping[str, str] | None = None,
    provider: str | None = None,
) -> str:
    """Resolve model ID from CLI flags, env vars, and target host defaults."""
    env_map = os.environ if env is None else env
    resolved_provider = (
        resolve_provider(args, env=env_map)
        if provider is None or provider.strip().lower() == "auto"
        else provider.strip().lower()
    )
    default_model = DEFAULT_OPENROUTER_MODEL if is_openrouter_host(target_url) else DEFAULT_MODEL
    cli_model = (getattr(args, "model", None) or "").strip()
    if cli_model:
        return cli_model
    pdf_api_model = env_map.get("PDF_API_MODEL", "").strip()
    if pdf_api_model:
        return pdf_api_model
    if resolved_provider == "gemini":
        gemini_model = env_map.get("GEMINI_MODEL", "").strip()
        if gemini_model:
            return gemini_model
    return default_model


def required_api_key_env_var(provider: str, target_url: str = "") -> str:
    """Return the exact environment variable required for the selected backend without fallback."""
    if provider == "gemini":
        return "GEMINI_API_KEY"
    if provider == "openrouter" or is_openrouter_host(target_url):
        return "OPENROUTER_API_KEY"
    if is_openai_host(target_url):
        return "OPENAI_API_KEY"
    return "PDF_API_KEY"


def resolve_api_key(
    provider: str,
    env: Mapping[str, str] | None = None,
    target_url: str = "",
) -> str:
    """Resolve API key strictly for the selected backend provider (no cross-provider fallback)."""
    env_map = os.environ if env is None else env
    env_var = required_api_key_env_var(provider, target_url)
    return env_map.get(env_var, "").strip()


def is_transient_error(exc: BaseException) -> bool:
    """Return True for 429, 5xx, timeouts, and transient socket/URL errors."""
    if isinstance(exc, (OpenAIResponseError, ChunkValidationError, InvalidFrontmatterError, RemoteCleanupError)):
        return False

    status = _extract_http_status(exc)
    if status is not None:
        return status == 429 or 500 <= status < 600

    if isinstance(exc, urllib.error.URLError):
        reason = getattr(exc, "reason", None)
        if isinstance(reason, ValueError):
            return False
        if isinstance(reason, BaseException):
            return is_transient_error(reason) or isinstance(reason, OSError)
        return True

    if isinstance(exc, (TimeoutError, ConnectionError, http.client.HTTPException, socket.gaierror)):
        return True
    if isinstance(exc, OSError) and getattr(exc, "errno", None) in _TRANSIENT_ERRNOS:
        return True

    for cls in type(exc).__mro__:
        if any(marker in cls.__name__ for marker in _TRANSIENT_CLASS_MARKERS):
            return True

    return bool(_TRANSIENT_MSG_RE.search(str(exc)))


def _safe_external_temp_parent(vault_root: Path | None = None) -> str | None:
    """Ensure temporary files for large chunks are never created inside the Obsidian vault."""
    resolved_vault = (VAULT_ROOT if vault_root is None else vault_root).resolve()
    resolved_temp = Path(tempfile.gettempdir()).resolve()
    if resolved_temp.is_relative_to(resolved_vault):
        fallback_parent = resolved_vault.parent
        if fallback_parent.is_relative_to(resolved_vault) or not fallback_parent.is_dir():
            raise RuntimeError("System temporary directory resolves inside the Obsidian vault.")
        return str(fallback_parent)
    return None


def build_chunk_bytes(
    reader: Any,
    start_page: int,
    end_page: int,
    pdf_writer_cls: Any,
) -> bytes:
    """Slice 1-indexed inclusive [start_page, end_page] from reader into an in-memory PDF."""
    writer = pdf_writer_cls()
    for page_index in range(start_page - 1, end_page):
        writer.add_page(reader.pages[page_index])
    buffer = io.BytesIO()
    writer.write(buffer)
    return buffer.getvalue()


def _send_inline_chunk(
    client: Any,
    types_mod: Any,
    prompt: str,
    chunk_bytes: bytes,
    model: str,
) -> Any:
    part = types_mod.Part.from_bytes(data=chunk_bytes, mime_type="application/pdf")
    return client.models.generate_content(
        model=model,
        contents=[prompt, part],
    )


def _delete_remote_file(
    client: Any,
    remote_name: str,
    retry_delay: float | None = None,
    sleep_fn: Callable[[float], None] | None = None,
) -> None:
    """Delete a remote Gemini file, retrying once on transient failure and surfacing persistent errors."""
    delay = RETRY_BASE_DELAY_SECONDS if retry_delay is None else retry_delay
    sleep = time.sleep if sleep_fn is None else sleep_fn
    for attempt in range(2):
        try:
            client.files.delete(name=remote_name)
            return
        except Exception as exc:
            if attempt == 0 and is_transient_error(exc):
                sleep(delay)
                continue
            raise RemoteCleanupError(
                f"Failed to delete remote Gemini file {remote_name}: {exc}"
            ) from exc


def _send_uploaded_chunk(
    client: Any,
    types_mod: Any,
    prompt: str,
    chunk_bytes: bytes,
    pdf_name: str,
    start_page: int,
    end_page: int,
    model: str,
    vault_root: Path | None = None,
    poll_interval: float | None = None,
    poll_timeout: float | None = None,
    sleep_fn: Callable[[float], None] | None = None,
    retry_base_delay: float | None = None,
) -> Any:
    interval = FILE_POLL_INTERVAL_SECONDS if poll_interval is None else poll_interval
    timeout = FILE_POLL_TIMEOUT_SECONDS if poll_timeout is None else poll_timeout
    sleep = time.sleep if sleep_fn is None else sleep_fn
    temp_parent = _safe_external_temp_parent(vault_root)
    with tempfile.TemporaryDirectory(dir=temp_parent) as tmp_dir:
        chunk_path = Path(tmp_dir) / f"chunk_{start_page}_{end_page}.pdf"
        chunk_path.write_bytes(chunk_bytes)
        uploaded = None
        primary_exc: BaseException | None = None
        try:
            with chunk_path.open("rb") as fh:
                uploaded = client.files.upload(
                    file=fh,
                    config=types_mod.UploadFileConfig(
                        mime_type="application/pdf",
                        display_name=f"{Path(pdf_name).stem}_p{start_page}-{end_page}.pdf",
                    ),
                )

            deadline = time.monotonic() + timeout
            while True:
                state = file_state_name(uploaded)
                if state == "ACTIVE":
                    break
                if state in {"FAILED", "CANCELLED"}:
                    raise RuntimeError(
                        f"Gemini file processing failed ({state}) for {pdf_name} pages {start_page}-{end_page}"
                    )
                if time.monotonic() >= deadline:
                    raise TimeoutError(
                        f"Timed out waiting for Gemini file ACTIVE state for {pdf_name} pages {start_page}-{end_page}"
                    )
                sleep(interval)
                uploaded = client.files.get(name=uploaded.name)

            return client.models.generate_content(
                model=model,
                contents=[prompt, uploaded],
            )
        except BaseException as exc:
            primary_exc = exc
            raise
        finally:
            if uploaded is not None and getattr(uploaded, "name", None):
                try:
                    _delete_remote_file(
                        client,
                        uploaded.name,
                        retry_delay=retry_base_delay,
                        sleep_fn=sleep_fn,
                    )
                except RemoteCleanupError as cleanup_exc:
                    if primary_exc is not None:
                        raise RemoteCleanupError(f"{primary_exc}; {cleanup_exc}") from cleanup_exc
                    raise


def _run_with_retries(
    operation: Callable[[], Any],
    max_retries: int | None = None,
    retry_base_delay: float | None = None,
    sleep_fn: Callable[[float], None] | None = None,
) -> Any:
    """Run operation with exponential-backoff retries on transient errors only."""
    retries = MAX_RETRIES if max_retries is None else max_retries
    base_delay = RETRY_BASE_DELAY_SECONDS if retry_base_delay is None else retry_base_delay
    sleep = time.sleep if sleep_fn is None else sleep_fn
    last_exc: BaseException | None = None

    for attempt in range(retries + 1):
        try:
            return operation()
        except Exception as exc:
            last_exc = exc
            if attempt >= retries or not is_transient_error(exc):
                raise
            sleep(base_delay * (2 ** attempt))

    assert last_exc is not None
    raise last_exc


def _truncate_single_line(text: str, max_len: int = 240) -> str:
    collapsed = " ".join(text.split())
    if len(collapsed) <= max_len:
        return collapsed
    return collapsed[: max_len - 3].rstrip() + "..."


def _extract_error_message_from_data(data: Any) -> str:
    if not isinstance(data, dict):
        return ""
    err = data.get("error")
    if isinstance(err, dict):
        for key in ("message", "error", "detail"):
            val = err.get(key)
            if isinstance(val, str) and val.strip():
                return _truncate_single_line(val)
    elif isinstance(err, str) and err.strip():
        return _truncate_single_line(err)

    for key in ("message", "detail"):
        val = data.get(key)
        if isinstance(val, str) and val.strip():
            return _truncate_single_line(val)
        if isinstance(val, list) and val:
            parts = [
                item["msg"].strip()
                for item in val
                if isinstance(item, dict) and isinstance(item.get("msg"), str) and item["msg"].strip()
            ]
            if parts:
                return _truncate_single_line("; ".join(parts))
    return ""


def _extract_http_error_detail(exc: urllib.error.HTTPError) -> str:
    raw_bytes = b""
    try:
        raw_bytes = exc.read() or b""
    except Exception:
        raw_bytes = b""
    finally:
        try:
            exc.close()
        except Exception:
            pass

    decoded = raw_bytes.decode("utf-8", errors="replace").strip() if raw_bytes else ""
    if decoded:
        try:
            parsed = json.loads(decoded)
        except json.JSONDecodeError:
            parsed = None
        if parsed is not None:
            extracted = _extract_error_message_from_data(parsed)
            if extracted:
                return extracted
        return _truncate_single_line(decoded)

    reason = str(getattr(exc, "reason", "") or "").strip()
    return _truncate_single_line(reason) if reason else "Request failed"


def parse_openai_response_text(raw_body: str, pdf_name: str, start_page: int, end_page: int) -> str:
    """Extract Markdown text from an OpenAI Chat Completions JSON response."""
    try:
        data = json.loads(raw_body)
    except json.JSONDecodeError as exc:
        snippet = _truncate_single_line(raw_body) or str(exc)
        raise OpenAIResponseError(
            f"Invalid JSON response from provider for {pdf_name} pages {start_page}-{end_page}: {snippet}"
        ) from exc

    if not isinstance(data, dict):
        raise OpenAIResponseError(
            f"Unexpected response type ({type(data).__name__}) for {pdf_name} pages {start_page}-{end_page}"
        )

    choices = data.get("choices")
    if not isinstance(choices, list) or not choices:
        provider_err = _extract_error_message_from_data(data)
        if provider_err:
            raise OpenAIResponseError(
                f"Provider error for {pdf_name} pages {start_page}-{end_page}: {provider_err}"
            )
        raise OpenAIResponseError(
            f"Provider returned no choices for {pdf_name} pages {start_page}-{end_page}"
        )

    first = choices[0]
    if isinstance(first, dict):
        finish_reason = first.get("finish_reason")
        if isinstance(finish_reason, str) and finish_reason.strip().lower() == "length":
            raise OpenAIResponseError(
                f"Provider response truncated (finish_reason=length) for {pdf_name} "
                f"pages {start_page}-{end_page}; use a smaller --chunk-size."
            )
    message = first.get("message") if isinstance(first, dict) else None
    content = message.get("content") if isinstance(message, dict) else None

    text = ""
    if isinstance(content, str):
        text = content
    elif isinstance(content, list):
        blocks: list[str] = []
        for item in content:
            if isinstance(item, dict) and item.get("type") == "text":
                block_text = item.get("text")
                if isinstance(block_text, str) and block_text:
                    blocks.append(block_text)
        text = "\n".join(blocks)

    if not text.strip():
        raise OpenAIResponseError(
            f"Provider returned empty text for {pdf_name} pages {start_page}-{end_page}"
        )
    return text


def _url_origin(url: str) -> tuple[str, str, int]:
    """Return normalized (scheme, hostname, port) origin tuple for a URL."""
    parsed = urllib.parse.urlsplit(url)
    scheme = parsed.scheme.lower()
    host = (parsed.hostname or "").lower().rstrip(".")
    port = parsed.port
    if port is None:
        port = 443 if scheme == "https" else (80 if scheme == "http" else -1)
    return scheme, host, port


def _request_has_credentials(req: urllib.request.Request) -> bool:
    for header_name, _val in req.header_items():
        if header_name.lower() in {"authorization", "x-goog-api-key"}:
            return True
    return False


class _SameOriginAuthRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Reject any cross-origin HTTP 301/302/303/307/308 redirect when credentials are attached."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if code in (301, 302, 303, 307, 308) and _request_has_credentials(req):
            if _url_origin(req.full_url) != _url_origin(newurl):
                try:
                    fp.close()
                except Exception:
                    pass
                raise urllib.error.HTTPError(
                    req.full_url,
                    code,
                    f"Blocked cross-origin redirect from {_redact_url(req.full_url)} to {_redact_url(newurl)}",
                    headers,
                    io.BytesIO(b""),
                )
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def build_authenticated_request(
    url: str,
    data: bytes | None = None,
    headers: Mapping[str, str] | None = None,
    credential_headers: Mapping[str, str] | None = None,
    method: str = "POST",
) -> urllib.request.Request:
    """Build a urllib Request placing credentials strictly into unredirected headers."""
    req = urllib.request.Request(
        url=url,
        data=data,
        headers=dict(headers or {}),
        method=method,
    )
    for k, v in (credential_headers or {}).items():
        req.add_unredirected_header(k, v)
    return req


def extract_chunk_with_openai(
    endpoint_url: str,
    api_key: str,
    pdf_path: Path,
    chunk_bytes: bytes,
    start_page: int,
    end_page: int,
    total_pages: int,
    model: str,
    timeout: float = DEFAULT_TIMEOUT_SECONDS,
    inline_max_bytes: int | None = None,
    max_retries: int | None = None,
    retry_base_delay: float | None = None,
    sleep_fn: Callable[[float], None] | None = None,
    urlopen_fn: Callable[..., Any] | None = None,
) -> str:
    """Send an inline PDF chunk to an OpenAI-compatible Chat Completions gateway."""
    limit_bytes = INLINE_CHUNK_MAX_BYTES if inline_max_bytes is None else inline_max_bytes
    if len(chunk_bytes) > limit_bytes:
        chunk_mb = len(chunk_bytes) / (1024 * 1024)
        limit_mb = limit_bytes / (1024 * 1024)
        raise OpenAIResponseError(
            f"PDF chunk ({pdf_path.name} pages {start_page}-{end_page}) is {chunk_mb:.1f} MB, "
            f"exceeding the {limit_mb:.0f} MB inline limit for OpenAI-compatible gateways; "
            "use a smaller --chunk-size."
        )

    prompt = build_chunk_prompt(start_page, end_page, total_pages)
    chunk_filename = f"{_sanitize_filename_segment(pdf_path.stem)}_p{start_page}-{end_page}.pdf"
    b64_data = base64.b64encode(chunk_bytes).decode("ascii")
    payload = {
        "model": model,
        "messages": [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": prompt},
                    {
                        "type": "file",
                        "file": {
                            "filename": chunk_filename,
                            "file_data": f"data:application/pdf;base64,{b64_data}",
                        },
                    },
                ],
            }
        ],
    }
    body_bytes = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "User-Agent": OPENAI_USER_AGENT,
    }
    if is_openrouter_host(endpoint_url):
        headers["HTTP-Referer"] = OPENROUTER_REFERER
        headers["X-Title"] = OPENROUTER_TITLE
    credential_headers = {"Authorization": f"Bearer {api_key}"}

    if urlopen_fn is not None:
        opener = urlopen_fn
    elif urllib.request.urlopen is not _DEFAULT_URLOPEN:
        opener = urllib.request.urlopen
    else:
        opener = urllib.request.build_opener(_SameOriginAuthRedirectHandler()).open

    def _call() -> str:
        req = build_authenticated_request(
            url=endpoint_url,
            data=body_bytes,
            headers=headers,
            credential_headers=credential_headers,
            method="POST",
        )
        try:
            resp = opener(req, timeout=timeout)
            if hasattr(resp, "__enter__") and hasattr(resp, "__exit__"):
                with resp as stream:
                    raw_body = stream.read().decode("utf-8", errors="replace")
            else:
                try:
                    raw_body = resp.read().decode("utf-8", errors="replace")
                finally:
                    close_fn = getattr(resp, "close", None)
                    if callable(close_fn):
                        close_fn()
        except urllib.error.HTTPError as exc:
            detail = _extract_http_error_detail(exc)
            raise OpenAIHTTPError(exc.code, f"HTTP {exc.code}: {detail}") from exc
        return parse_openai_response_text(raw_body, pdf_path.name, start_page, end_page)

    return _run_with_retries(
        _call,
        max_retries=max_retries,
        retry_base_delay=retry_base_delay,
        sleep_fn=sleep_fn,
    )


def extract_chunk_with_gemini(
    client: Any,
    types_mod: Any,
    pdf_path: Path,
    chunk_bytes: bytes,
    start_page: int,
    end_page: int,
    total_pages: int,
    model: str,
    vault_root: Path | None = None,
    inline_max_bytes: int | None = None,
    max_retries: int | None = None,
    retry_base_delay: float | None = None,
    poll_interval: float | None = None,
    poll_timeout: float | None = None,
    sleep_fn: Callable[[float], None] | None = None,
) -> str:
    """Send a PDF chunk inline (<=15MB) or via Files API (>15MB) with transient retries."""
    limit_bytes = INLINE_CHUNK_MAX_BYTES if inline_max_bytes is None else inline_max_bytes
    prompt = build_chunk_prompt(start_page, end_page, total_pages)

    def _call() -> str:
        if len(chunk_bytes) <= limit_bytes:
            response = _send_inline_chunk(client, types_mod, prompt, chunk_bytes, model)
        else:
            response = _send_uploaded_chunk(
                client=client,
                types_mod=types_mod,
                prompt=prompt,
                chunk_bytes=chunk_bytes,
                pdf_name=pdf_path.name,
                start_page=start_page,
                end_page=end_page,
                model=model,
                vault_root=vault_root,
                poll_interval=poll_interval,
                poll_timeout=poll_timeout,
                sleep_fn=sleep_fn,
                retry_base_delay=retry_base_delay,
            )

        candidates = getattr(response, "candidates", None) or []
        for cand in candidates:
            raw_reason = getattr(cand, "finish_reason", None)
            reason_name = str(getattr(raw_reason, "name", raw_reason) or "").strip().upper()
            if reason_name == "MAX_TOKENS" or reason_name.endswith(".MAX_TOKENS"):
                raise ChunkValidationError(
                    f"Gemini response truncated (MAX_TOKENS) for {pdf_path.name} "
                    f"pages {start_page}-{end_page}; use a smaller --chunk-size."
                )

        text = getattr(response, "text", None) or ""
        if not text.strip():
            raise RuntimeError(
                f"Gemini returned empty text for {pdf_path.name} pages {start_page}-{end_page}"
            )
        return text

    return _run_with_retries(
        _call,
        max_retries=max_retries,
        retry_base_delay=retry_base_delay,
        sleep_fn=sleep_fn,
    )


class _NamedBytesIO(io.BytesIO):
    """In-memory bytes stream preserving .name for PDF reader compatibility."""

    def __init__(self, data: bytes, name: str) -> None:
        super().__init__(data)
        self.name = name


def _read_pdf_page_count_from_bytes(pdf_bytes: bytes, pdf_path: Path, pdf_reader_cls: Any) -> int:
    """Open a PDF byte snapshot (decrypting empty password if needed) and return its positive page count."""
    stream = _NamedBytesIO(pdf_bytes, str(pdf_path))
    reader = pdf_reader_cls(stream)
    if getattr(reader, "is_encrypted", False):
        try:
            if not reader.decrypt(""):
                raise RuntimeError(f"PDF is password-protected: {pdf_path.name}")
        except RuntimeError:
            raise
        except Exception as exc:
            raise RuntimeError(f"Failed to decrypt PDF {pdf_path.name}: {exc}") from exc
    total_pages = len(reader.pages)
    if total_pages <= 0:
        raise RuntimeError(f"PDF has 0 pages: {pdf_path.name}")
    return total_pages


def _read_pdf_page_count(pdf_path: Path, pdf_reader_cls: Any) -> int:
    """Open a PDF (decrypting empty password if needed) and return its positive page count."""
    return _read_pdf_page_count_from_bytes(pdf_path.read_bytes(), pdf_path, pdf_reader_cls)


def process_pdf(
    pdf_path: Path,
    dest: Path,
    start_from_page: int,
    existing_body: str,
    client: Any,
    types_mod: Any,
    pdf_reader_cls: Any,
    pdf_writer_cls: Any,
    model: str,
    chunk_size: int,
    vault_root: Path | None = None,
    inline_max_bytes: int | None = None,
    max_retries: int | None = None,
    retry_base_delay: float | None = None,
    poll_interval: float | None = None,
    poll_timeout: float | None = None,
    sleep_fn: Callable[[float], None] | None = None,
    chunk_extractor: Callable[[bytes, int, int, int], str] | None = None,
    existing_related: list[str] | None = None,
    source_sha256: str | None = None,
    user_frontmatter_blocks: list[tuple[str, list[str]]] | None = None,
    user_lists: Mapping[str, list[str]] | None = None,
    force_replace: bool = False,
    existed_at_preflight: bool | None = None,
    expected_initial_content: str | None = None,
    source_bytes: bytes | None = None,
    resuming_partial: bool = False,
) -> None:
    """Extract remaining chunks of a PDF and update the target Markdown file atomically after every chunk."""
    resolved_vault = VAULT_ROOT if vault_root is None else vault_root
    escaped_pdf = escape_wikilink_path(vault_relative_pdf_path(pdf_path, resolved_vault))
    wikilink = f"[[{escaped_pdf}]]"
    external_path_sha = (
        compute_external_path_sha256(pdf_path) if is_external_pdf(pdf_path, resolved_vault) else None
    )

    snapshot_bytes = source_bytes if source_bytes is not None else pdf_path.read_bytes()
    snapshot_sha256 = compute_bytes_sha256(snapshot_bytes)
    if source_sha256 is not None and snapshot_sha256 != source_sha256:
        raise RuntimeError(
            f"Source PDF {pdf_path} changed on disk before extraction started; aborting."
        )
    pdf_sha256 = snapshot_sha256

    def _verify_source_snapshot() -> None:
        if not pdf_path.is_file():
            raise RuntimeError(f"Source PDF {pdf_path} disappeared during extraction; aborting.")
        if compute_file_sha256(pdf_path) != pdf_sha256:
            raise RuntimeError(
                f"Source PDF {pdf_path} was modified or replaced on disk mid-run; aborting."
            )

    header = f"# {pdf_path.stem}\n\nSource PDF: {wikilink}"

    stripped_existing = existing_body.replace("\r\n", "\n").replace("\r", "\n").strip()
    if stripped_existing and not force_replace:
        accumulated_body = (
            stripped_existing if stripped_existing.startswith("# ") else f"{header}\n\n{stripped_existing}"
        )
    else:
        accumulated_body = header

    cur_blocks = list(user_frontmatter_blocks or [])
    cur_lists = dict(user_lists or {})
    cur_related = list(existing_related or cur_lists.get("related", []))
    initial_disk_body = _canonical_body(existing_body)
    dest_existed_initially = dest.exists() if existed_at_preflight is None else existed_at_preflight
    expect_existing = bool(resuming_partial)
    expected_disk_body = initial_disk_body
    staged_force = bool(force_replace and dest_existed_initially)
    staging_path: Path | None = None

    if dest_existed_initially:
        if not dest.is_file():
            raise RuntimeError(
                f"Target extract {dest} existed at preflight but disappeared before extraction; aborting."
            )
        verify_target_ownership(dest, wikilink, external_path_sha)
        live_initial = _canonical_text(dest.read_text(encoding="utf-8-sig"))
        if expected_initial_content is None:
            expected_initial_content = live_initial
        elif force_replace and live_initial != expected_initial_content:
            raise RuntimeError(
                f"Target extract {dest} changed externally on disk; aborting --force without overwriting."
            )

    if staged_force:
        dest.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp_name = tempfile.mkstemp(dir=str(dest.parent), prefix=".ocr-", suffix=".tmp")
        os.close(fd)
        staging_path = Path(tmp_name)

    def _refresh_from_disk_before_commit(expected_body: str) -> tuple[list[tuple[str, list[str]]], dict[str, list[str]], list[str]]:
        if not dest.is_file():
            raise RuntimeError(
                f"Target extract {dest} was deleted externally during extraction; aborting."
            )
        disk_meta, disk_blocks, disk_lists, disk_body = verify_target_ownership(
            dest,
            wikilink,
            external_path_sha,
        )
        disk_sha = disk_meta.get("source_sha256", "").strip().lower()
        if disk_sha != pdf_sha256:
            raise RuntimeError(
                f"Target extract source_sha256 changed externally on disk ({dest}); aborting."
            )
        if _canonical_body(disk_body) != expected_body:
            raise RuntimeError(
                f"Target extract body changed externally on disk ({dest}); aborting without overwriting."
            )
        return disk_blocks, disk_lists, list(disk_lists.get("related", []))

    def _verify_force_target_unchanged() -> None:
        if not dest.is_file():
            raise RuntimeError(
                f"Target extract {dest} was deleted externally during extraction; aborting."
            )
        verify_target_ownership(dest, wikilink, external_path_sha)
        assert expected_initial_content is not None
        if _canonical_text(dest.read_text(encoding="utf-8-sig")) != expected_initial_content:
            raise RuntimeError(
                f"Target extract changed externally on disk ({dest}); aborting --force without overwriting."
            )

    try:
        snapshot_stream = _NamedBytesIO(snapshot_bytes, str(pdf_path))
        reader = pdf_reader_cls(snapshot_stream)
        if getattr(reader, "is_encrypted", False):
            try:
                if not reader.decrypt(""):
                    raise RuntimeError(f"PDF is password-protected: {pdf_path.name}")
            except RuntimeError:
                raise
            except Exception as exc:
                raise RuntimeError(f"Failed to decrypt PDF {pdf_path.name}: {exc}") from exc

        total_pages = len(reader.pages)
        if total_pages <= 0:
            raise RuntimeError(f"PDF has 0 pages: {pdf_path.name}")

        if resuming_partial:
            _verify_source_snapshot()
            cur_blocks, cur_lists, cur_related = _refresh_from_disk_before_commit(expected_disk_body)

        if start_from_page > total_pages:
            _verify_source_snapshot()
            if expect_existing:
                cur_blocks, cur_lists, cur_related = _refresh_from_disk_before_commit(expected_disk_body)
            elif dest_existed_initially:
                _verify_force_target_unchanged()
            elif dest.exists():
                raise RuntimeError(f"Target extract {dest} appeared concurrently; aborting.")
            doc = render_document(
                pdf_path=pdf_path,
                body_with_header=accumulated_body,
                model=model,
                total_pages=total_pages,
                extracted_pages=total_pages,
                status="complete",
                vault_root=resolved_vault,
                related=cur_related,
                source_sha256=pdf_sha256,
                user_frontmatter_blocks=cur_blocks,
                user_lists=cur_lists,
                source_path_sha256=external_path_sha or "",
            )
            if expect_existing or dest_existed_initially:
                atomic_write_text(dest, doc)
            else:
                try:
                    atomic_create_new_text(dest, doc)
                except FileExistsError as exc:
                    raise RuntimeError(
                        f"Target extract {dest} was created externally during extraction; aborting."
                    ) from exc
            emit_status(f"OUTPUT:{output_report_path(dest, resolved_vault)}")
            return

        for chunk_start in range(start_from_page, total_pages + 1, chunk_size):
            _verify_source_snapshot()
            chunk_end = min(chunk_start + chunk_size - 1, total_pages)
            chunk_bytes = build_chunk_bytes(reader, chunk_start, chunk_end, pdf_writer_cls)
            if chunk_extractor is not None:
                raw_chunk_md = chunk_extractor(chunk_bytes, chunk_start, chunk_end, total_pages)
            else:
                raw_chunk_md = extract_chunk_with_gemini(
                    client=client,
                    types_mod=types_mod,
                    pdf_path=pdf_path,
                    chunk_bytes=chunk_bytes,
                    start_page=chunk_start,
                    end_page=chunk_end,
                    total_pages=total_pages,
                    model=model,
                    vault_root=resolved_vault,
                    inline_max_bytes=inline_max_bytes,
                    max_retries=max_retries,
                    retry_base_delay=retry_base_delay,
                    poll_interval=poll_interval,
                    poll_timeout=poll_timeout,
                    sleep_fn=sleep_fn,
                )
            chunk_md = format_chunk_markdown(raw_chunk_md, escaped_pdf, chunk_start, chunk_end)
            accumulated_body = f"{accumulated_body}\n\n{chunk_md}"
            status = "complete" if chunk_end >= total_pages else "partial"

            if staged_force:
                assert staging_path is not None
                if chunk_end >= total_pages:
                    _verify_source_snapshot()
                    _verify_force_target_unchanged()
                doc = render_document(
                    pdf_path=pdf_path,
                    body_with_header=accumulated_body,
                    model=model,
                    total_pages=total_pages,
                    extracted_pages=chunk_end,
                    status=status,
                    vault_root=resolved_vault,
                    related=cur_related,
                    source_sha256=pdf_sha256,
                    user_frontmatter_blocks=cur_blocks,
                    user_lists=cur_lists,
                    source_path_sha256=external_path_sha or "",
                )
                atomic_write_text(staging_path, doc)
                if chunk_end >= total_pages:
                    _verify_source_snapshot()
                    _verify_force_target_unchanged()
                    os.replace(staging_path, dest)
                    staging_path = None
            else:
                _verify_source_snapshot()
                if expect_existing:
                    cur_blocks, cur_lists, cur_related = _refresh_from_disk_before_commit(expected_disk_body)
                elif dest.exists():
                    raise RuntimeError(
                        f"Target extract {dest} was created externally during extraction; aborting."
                    )
                doc = render_document(
                    pdf_path=pdf_path,
                    body_with_header=accumulated_body,
                    model=model,
                    total_pages=total_pages,
                    extracted_pages=chunk_end,
                    status=status,
                    vault_root=resolved_vault,
                    related=cur_related,
                    source_sha256=pdf_sha256,
                    user_frontmatter_blocks=cur_blocks,
                    user_lists=cur_lists,
                    source_path_sha256=external_path_sha or "",
                )
                if expect_existing:
                    atomic_write_text(dest, doc)
                else:
                    try:
                        atomic_create_new_text(dest, doc)
                    except FileExistsError as exc:
                        raise RuntimeError(
                            f"Target extract {dest} was created externally during extraction; aborting."
                        ) from exc
                expect_existing = True
                expected_disk_body = _canonical_body(accumulated_body)

            emit_status(f"PROGRESS:{chunk_end}/{total_pages}")

        emit_status(f"OUTPUT:{output_report_path(dest, resolved_vault)}")
    finally:
        if staging_path is not None and staging_path.exists():
            try:
                staging_path.unlink()
            except OSError:
                pass


def _parse_non_negative_int(value: str | None) -> int | None:
    if value is None:
        return None
    try:
        parsed = int(value.strip())
    except ValueError:
        return None
    return parsed if parsed >= 0 else None


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Extract clean Persian/English Markdown from PDFs via Gemini or OpenAI-compatible gateways.",
    )
    parser.add_argument(
        "input_path",
        nargs="?",
        default=str(DEFAULT_INPUT_DIR),
        help="Path to a single PDF file or a directory of PDFs (default: obsivium/90 Attachments/PDFs/).",
    )
    parser.add_argument(
        "-o",
        "--output-dir",
        default=str(DEFAULT_OUTPUT_DIR),
        help="Destination folder for extracted .md files (default: obsivium/50 Library/PDF Extracts/).",
    )
    parser.add_argument(
        "-m",
        "--model",
        default=None,
        help=(
            f"Model ID (defaults to PDF_API_MODEL, GEMINI_MODEL for Gemini, "
            f"{DEFAULT_OPENROUTER_MODEL} on openrouter.ai, or {DEFAULT_MODEL})."
        ),
    )
    parser.add_argument(
        "--provider",
        choices=VALID_PROVIDERS,
        default="auto",
        action=_TrackExplicitAction,
        help="API backend provider: auto (default), gemini, or openai.",
    )
    parser.add_argument(
        "--base-url",
        default=None,
        help="Optional API base URL override (OpenAI-compatible endpoint or Gemini proxy with --provider gemini).",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=DEFAULT_TIMEOUT_SECONDS,
        help=f"HTTP request timeout in seconds for OpenAI-compatible requests (default: {int(DEFAULT_TIMEOUT_SECONDS)}).",
    )
    parser.add_argument(
        "-c",
        "--chunk-size",
        type=int,
        default=DEFAULT_CHUNK_SIZE,
        help=f"Number of pages per API request chunk (default: {DEFAULT_CHUNK_SIZE}).",
    )
    parser.add_argument(
        "-f",
        "--force",
        action="store_true",
        help="Re-extract from page 1 and overwrite existing extracted .md files.",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    configure_stdio()
    load_dotenv_if_present()
    args = parse_args(argv)

    if args.chunk_size < 1:
        emit_error("Error: --chunk-size must be a positive integer (>= 1).")
        return 1

    if not math.isfinite(args.timeout) or args.timeout <= 0:
        emit_error("Error: --timeout must be a positive number of seconds (> 0).")
        return 1

    try:
        provider = resolve_provider(args)
    except ValueError as exc:
        emit_error(f"Error: {exc}")
        return 1

    if provider == "openai":
        raw_openai_base = resolve_openai_base_url(args)
        try:
            endpoint_url = normalize_openai_chat_url(raw_openai_base) if raw_openai_base else ""
        except ValueError as exc:
            emit_error(f"Error: {exc}")
            return 1
        gemini_base_url = ""
        model = resolve_model(args, target_url=endpoint_url, provider=provider)
    else:
        endpoint_url = ""
        try:
            gemini_base_url = resolve_gemini_base_url(args)
        except ValueError as exc:
            emit_error(f"Error: {exc}")
            return 1
        model = resolve_model(args, target_url=gemini_base_url, provider=provider)

    input_target = Path(args.input_path)
    output_dir = Path(args.output_dir)

    try:
        pdfs = discover_pdfs(input_target)
    except (FileNotFoundError, ValueError) as exc:
        emit_error(f"Error: {exc}")
        return 1

    if not pdfs:
        print(f"No PDF files found in {input_target}", flush=True)
        return 0

    try:
        from pypdf import PdfReader, PdfWriter
    except ImportError:
        emit_error(
            "Error: pypdf is not installed. Run: pip install -r scripts/requirements.txt"
        )
        return 1

    work_items: list[
        tuple[
            Path,
            Path,
            int,
            str,
            list[str],
            str,
            list[tuple[str, list[str]]],
            dict[str, list[str]],
            bool,
            bool,
            str | None,
            bool,
        ]
    ] = []
    reserved_paths: set[str] = set()
    skipped = 0
    failed = 0

    for pdf_path in pdfs:
        expected_source = source_wikilink(pdf_path)
        escaped_pdf = escape_wikilink_path(vault_relative_pdf_path(pdf_path))
        external_path_sha = (
            compute_external_path_sha256(pdf_path) if is_external_pdf(pdf_path) else None
        )
        try:
            pdf_bytes = pdf_path.read_bytes()
            pdf_sha256 = compute_bytes_sha256(pdf_bytes)
            actual_total_pages = _read_pdf_page_count_from_bytes(pdf_bytes, pdf_path, PdfReader)
        except Exception as exc:
            emit_error(f"Error reading source PDF {pdf_path}: {exc}")
            failed += 1
            continue

        try:
            legacy_dest = find_existing_extract_for_pdf(
                output_dir,
                expected_source,
                expected_external_path_sha256=external_path_sha,
                reserved_paths=reserved_paths,
            )
        except (OSError, RuntimeError, InvalidFrontmatterError) as exc:
            emit_error(f"Error scanning existing extracts for {pdf_path}: {exc}")
            failed += 1
            continue

        if legacy_dest is not None:
            dest = legacy_dest
        else:
            dest = output_path_for(
                pdf_path,
                input_target,
                output_dir,
                reserved_paths=reserved_paths,
            )

        if dest.exists():
            try:
                initial_disk_content = _canonical_text(dest.read_text(encoding="utf-8-sig"))
                meta, user_blocks, user_lists, existing_body = verify_target_ownership(
                    dest,
                    expected_source,
                    external_path_sha,
                )
            except (OSError, RuntimeError, InvalidFrontmatterError) as exc:
                emit_error(f"Error validating target extract {dest}: {exc}")
                failed += 1
                continue

            existing_related = list(user_lists.get("related", []))
            if args.force:
                work_items.append(
                    (
                        pdf_path,
                        dest,
                        1,
                        existing_body,
                        existing_related,
                        pdf_sha256,
                        user_blocks,
                        user_lists,
                        True,
                        True,
                        initial_disk_content,
                        False,
                    )
                )
                continue

            existing_sha = meta.get("source_sha256", "").strip().lower()
            if not existing_sha:
                emit_error(
                    f"Error: existing extract {dest} is missing 'source_sha256'; pass --force to re-extract."
                )
                failed += 1
                continue
            if existing_sha != pdf_sha256:
                emit_error(
                    f"Error: source PDF changed (source_sha256 mismatch) for {dest}; pass --force to re-extract."
                )
                failed += 1
                continue

            existing_total = _parse_non_negative_int(meta.get("total_pages"))
            if existing_total is None or existing_total != actual_total_pages:
                emit_error(
                    f"Error: source PDF page count changed for {dest} "
                    f"({existing_total} != {actual_total_pages}); pass --force to re-extract."
                )
                failed += 1
                continue

            status = meta.get("status", "").strip().lower()
            if status == "complete":
                print(f"[skip] {dest} (already complete; pass --force to overwrite)", flush=True)
                emit_status(f"OUTPUT:{output_report_path(dest)}")
                skipped += 1
                continue

            if not status:
                emit_error(
                    f"Error: existing extract {dest} is missing 'status'; pass --force to overwrite."
                )
                failed += 1
                continue

            if status == "partial":
                extracted_pages = _parse_non_negative_int(meta.get("extracted_pages"))
                if extracted_pages is None or extracted_pages > actual_total_pages:
                    emit_error(
                        f"Error: invalid 'extracted_pages' in partial extract {dest}; pass --force to re-extract."
                    )
                    failed += 1
                    continue
                try:
                    validate_persisted_page_coverage(existing_body, escaped_pdf, extracted_pages)
                except RuntimeError as exc:
                    emit_error(f"Error validating partial extract {dest}: {exc}")
                    failed += 1
                    continue
                work_items.append(
                    (
                        pdf_path,
                        dest,
                        extracted_pages + 1,
                        existing_body,
                        existing_related,
                        pdf_sha256,
                        user_blocks,
                        user_lists,
                        False,
                        True,
                        initial_disk_content,
                        True,
                    )
                )
                continue

            emit_error(
                f"Error: existing file {dest} has unsupported status {status!r}; pass --force to overwrite."
            )
            failed += 1
            continue

        work_items.append((pdf_path, dest, 1, "", [], pdf_sha256, [], {}, bool(args.force), False, None, False))

    if not work_items:
        print(f"Done: 0 extracted, {skipped} skipped, {failed} failed.", flush=True)
        return 1 if failed else 0

    if provider == "openai" and not endpoint_url:
        emit_error(
            "Error: OpenAI-compatible base URL is not set. Pass --base-url or set PDF_API_BASE_URL or OPENAI_BASE_URL."
        )
        return 1

    target_url = endpoint_url if provider == "openai" else gemini_base_url
    api_key = resolve_api_key(provider, target_url=target_url)
    if not api_key:
        req_var = required_api_key_env_var(provider, target_url)
        if provider == "gemini":
            emit_error(
                f"Error: {req_var} is not set. Export {req_var} or place it in .env at the repository root."
            )
        else:
            emit_error(
                f"Error: {req_var} is not set for the selected OpenAI-compatible endpoint."
            )
        return 1

    client: Any = None
    types: Any = None
    if provider == "gemini":
        try:
            from google import genai
            from google.genai import types
        except ImportError:
            emit_error(
                "Error: google-genai is not installed. Run: pip install -r scripts/requirements.txt"
            )
            return 1

        if gemini_base_url:
            http_options = (
                types.HttpOptions(base_url=gemini_base_url)
                if hasattr(types, "HttpOptions")
                else {"base_url": gemini_base_url}
            )
            client = genai.Client(api_key=api_key, http_options=http_options)
        else:
            client = genai.Client(api_key=api_key)

    extracted = 0

    for (
        pdf_path,
        dest,
        start_page,
        existing_body,
        existing_related,
        pdf_sha256,
        user_blocks,
        user_lists,
        force_replace,
        existed_at_preflight,
        initial_disk_content,
        resuming_partial,
    ) in work_items:
        action = "resume" if resuming_partial or start_page > 1 else "extract"
        print(
            f"[{action}] {pdf_path} -> {dest} (from page {start_page}, provider: {provider}, model: {model}, chunk_size: {args.chunk_size})",
            flush=True,
        )
        def _extract_chunk(
            chunk_bytes: bytes,
            chunk_start: int,
            chunk_end: int,
            total_pages: int,
            current_pdf: Path = pdf_path,
        ) -> str:
            if provider == "openai":
                return extract_chunk_with_openai(
                    endpoint_url=endpoint_url,
                    api_key=api_key,
                    pdf_path=current_pdf,
                    chunk_bytes=chunk_bytes,
                    start_page=chunk_start,
                    end_page=chunk_end,
                    total_pages=total_pages,
                    model=model,
                    timeout=args.timeout,
                )
            return extract_chunk_with_gemini(
                client=client,
                types_mod=types,
                pdf_path=current_pdf,
                chunk_bytes=chunk_bytes,
                start_page=chunk_start,
                end_page=chunk_end,
                total_pages=total_pages,
                model=model,
            )

        try:
            process_pdf(
                pdf_path=pdf_path,
                dest=dest,
                start_from_page=start_page,
                existing_body=existing_body,
                client=client,
                types_mod=types,
                pdf_reader_cls=PdfReader,
                pdf_writer_cls=PdfWriter,
                model=model,
                chunk_size=args.chunk_size,
                chunk_extractor=_extract_chunk,
                existing_related=existing_related,
                source_sha256=pdf_sha256,
                user_frontmatter_blocks=user_blocks,
                user_lists=user_lists,
                force_replace=force_replace,
                existed_at_preflight=existed_at_preflight,
                expected_initial_content=initial_disk_content,
                resuming_partial=resuming_partial,
            )
            extracted += 1
        except Exception as exc:
            status_code = _extract_http_status(exc)
            detail = f"[HTTP {status_code}] {exc}" if status_code is not None and str(status_code) not in str(exc) else str(exc)
            emit_error(f"Error processing {pdf_path}: {detail}")
            failed += 1

    print(f"Done: {extracted} extracted, {skipped} skipped, {failed} failed.", flush=True)
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
