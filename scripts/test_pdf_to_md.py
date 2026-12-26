#!/usr/bin/env python3
"""Mocked unit tests for scripts/pdf_to_md.py and dashboard view isolation."""

from __future__ import annotations

import base64
import contextlib
import errno
import http.server
import io
import json
import os
import sys
import tempfile
import threading
import types as py_types
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest import mock

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import pdf_to_md  # noqa: E402


class _FakePage:
    def __init__(self, index: int, payload: bytes = b"page") -> None:
        self.index = index
        self.payload = payload


class _FakeAPIError(Exception):
    def __init__(self, status_code: int, message: str = "API error") -> None:
        super().__init__(message)
        self.status_code = status_code


_TEST_ENV_VARS = {
    "GEMINI_API_KEY",
    "GEMINI_MODEL",
    "GEMINI_BASE_URL",
    "PDF_API_PROVIDER",
    "PDF_API_BASE_URL",
    "OPENAI_BASE_URL",
    "PDF_API_MODEL",
    "PDF_API_KEY",
    "OPENAI_API_KEY",
    "OPENROUTER_API_KEY",
}


class _FakeHTTPResponse:
    def __init__(self, payload: dict) -> None:
        self._raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")

    def read(self) -> bytes:
        return self._raw

    def close(self) -> None:
        return None

    def __enter__(self) -> "_FakeHTTPResponse":
        return self

    def __exit__(self, *_args) -> bool:
        self.close()
        return False


def _install_fake_modules(
    page_counts: dict[str, int],
    chunk_payload_factory=None,
    fake_client=None,
    client_factory=None,
):
    """Build fake google.genai + pypdf modules for isolated stdlib unit testing."""

    class FakePdfReader:
        is_encrypted = False

        def __init__(self, stream) -> None:
            name = Path(getattr(stream, "name", "")).name
            count = page_counts.get(name, 1)
            self.pages = [_FakePage(i + 1) for i in range(count)]

        def decrypt(self, _password: str) -> int:
            return 1

    class FakePdfWriter:
        def __init__(self) -> None:
            self._pages: list[_FakePage] = []

        def add_page(self, page: _FakePage) -> None:
            self._pages.append(page)

        def write(self, buffer: io.BytesIO) -> None:
            if chunk_payload_factory is not None:
                data = chunk_payload_factory(self._pages)
            else:
                indices = ",".join(str(p.index) for p in self._pages)
                data = f"%PDF-FAKE pages={indices}".encode("utf-8")
            buffer.write(data)

    pypdf_mod = py_types.ModuleType("pypdf")
    pypdf_mod.PdfReader = FakePdfReader
    pypdf_mod.PdfWriter = FakePdfWriter

    class FakePart:
        def __init__(self, data: bytes, mime_type: str) -> None:
            self.data = data
            self.mime_type = mime_type

        @classmethod
        def from_bytes(cls, *, data: bytes, mime_type: str) -> "FakePart":
            return cls(data=data, mime_type=mime_type)

    class FakeUploadFileConfig:
        def __init__(self, *, mime_type: str, display_name: str) -> None:
            self.mime_type = mime_type
            self.display_name = display_name

    class FakeHttpOptions:
        def __init__(self, *, base_url: str | None = None, **_kwargs) -> None:
            self.base_url = base_url

    genai_types_mod = py_types.ModuleType("google.genai.types")
    genai_types_mod.Part = FakePart
    genai_types_mod.UploadFileConfig = FakeUploadFileConfig
    genai_types_mod.HttpOptions = FakeHttpOptions

    genai_mod = py_types.ModuleType("google.genai")
    genai_mod.types = genai_types_mod
    genai_mod.Client = client_factory if client_factory is not None else (lambda api_key: fake_client)

    google_mod = py_types.ModuleType("google")
    google_mod.genai = genai_mod

    return {
        "pypdf": pypdf_mod,
        "google": google_mod,
        "google.genai": genai_mod,
        "google.genai.types": genai_types_mod,
    }


class _RecordingClient:
    def __init__(self, handler) -> None:
        self.handler = handler
        self.inline_calls: list[dict] = []
        self.upload_calls: list[dict] = []
        self.deleted_files: list[str] = []
        self.models = self
        self.files = self
        self._poll_sequence: list[str] = []
        self._uploaded_counter = 0

    def set_poll_states(self, states: list[str]) -> None:
        self._poll_sequence = list(states)

    def upload(self, *, file, config):
        data = file.read()
        self._uploaded_counter += 1
        remote_name = f"files/chunk-{self._uploaded_counter}"
        temp_file_path = getattr(file, "name", "")
        self.upload_calls.append(
            {
                "size": len(data),
                "display_name": config.display_name,
                "temp_file_path": temp_file_path,
                "remote_name": remote_name,
            }
        )
        initial_state = self._poll_sequence.pop(0) if self._poll_sequence else "ACTIVE"
        return py_types.SimpleNamespace(name=remote_name, state=py_types.SimpleNamespace(name=initial_state))

    def get(self, *, name: str):
        next_state = self._poll_sequence.pop(0) if self._poll_sequence else "ACTIVE"
        return py_types.SimpleNamespace(name=name, state=py_types.SimpleNamespace(name=next_state))

    def delete(self, *, name: str):
        self.deleted_files.append(name)

    def generate_content(self, *, model: str, contents: list):
        prompt, media = contents
        is_inline = hasattr(media, "data")
        if is_inline:
            self.inline_calls.append({"model": model, "prompt": prompt, "size": len(media.data), "data": media.data})
        text = self.handler(model=model, prompt=prompt, media=media, is_inline=is_inline)
        return py_types.SimpleNamespace(text=text)


_REAL_DEFAULT_INPUT_DIR = pdf_to_md.DEFAULT_INPUT_DIR
_REAL_DEFAULT_OUTPUT_DIR = pdf_to_md.DEFAULT_OUTPUT_DIR


class PdfToMdTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.vault = self.root / "obsivium"
        self.attachments = self.vault / "90 Attachments" / "PDFs"
        self.output_dir = self.vault / "50 Library" / "PDF Extracts"
        self.attachments.mkdir(parents=True, exist_ok=True)
        self.output_dir.mkdir(parents=True, exist_ok=True)

        self._patches = [
            mock.patch.object(pdf_to_md, "REPO_ROOT", self.root),
            mock.patch.object(pdf_to_md, "VAULT_ROOT", self.vault),
            mock.patch.object(pdf_to_md, "DEFAULT_INPUT_DIR", self.attachments),
            mock.patch.object(pdf_to_md, "DEFAULT_OUTPUT_DIR", self.output_dir),
            mock.patch.object(pdf_to_md.time, "sleep", lambda _s: None),
        ]
        for p in self._patches:
            p.start()

    def tearDown(self) -> None:
        for p in reversed(self._patches):
            p.stop()
        self._tmp.cleanup()

    def _run_main(self, argv: list[str], env: dict[str, str] | None = None, modules: dict | None = None):
        stdout = io.StringIO()
        stderr = io.StringIO()
        clean_env = {k: v for k, v in os.environ.items() if k not in _TEST_ENV_VARS}
        if env:
            clean_env.update(env)
        with mock.patch.dict(os.environ, clean_env, clear=True):
            with mock.patch.object(Path, "cwd", return_value=self.root):
                ctx_mods = mock.patch.dict(sys.modules, modules or {})
                with ctx_mods, contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                    code = pdf_to_md.main(argv)
        return code, stdout.getvalue(), stderr.getvalue()

    def test_missing_gemini_api_key_returns_nonzero_single_line_stderr(self) -> None:
        pdf_path = self.attachments / "sample.pdf"
        pdf_path.write_bytes(b"%PDF-1.4\n")
        fake_mods = _install_fake_modules({"sample.pdf": 2})

        code, _out, err = self._run_main([str(pdf_path)], env={}, modules=fake_mods)
        self.assertNotEqual(code, 0)
        lines = [line for line in err.splitlines() if line.strip()]
        self.assertEqual(len(lines), 1)
        self.assertIn("GEMINI_API_KEY", lines[0])

    def test_multi_chunk_splitting_progress_output_and_persian_deeplinks(self) -> None:
        nested_dir = self.attachments / "ترم ۴"
        nested_dir.mkdir(parents=True, exist_ok=True)
        pdf_path = nested_dir / "جزوه ریاضی ۱.pdf"
        pdf_path.write_bytes(b"%PDF-1.4\n")

        seen_pages: list[str] = []

        def handle(model, prompt, media, is_inline):
            self.assertEqual(model, "gemini-2.5-flash")
            self.assertTrue(is_inline)
            chunk_text = media.data.decode("utf-8")
            seen_pages.append(chunk_text)
            pages = [int(p) for p in chunk_text.split("pages=")[1].split(",")]
            return "\n\n".join(f"[[PAGE:{p}]]\nمحتوای صفحه {p} می‌دانم." for p in pages)

        client = _RecordingClient(handle)
        fake_mods = _install_fake_modules({"جزوه ریاضی ۱.pdf": 14}, fake_client=client)

        code, out, err = self._run_main(
            [str(pdf_path), "--chunk-size", "6"],
            env={"GEMINI_API_KEY": "test-key"},
            modules=fake_mods,
        )
        self.assertEqual(code, 0, msg=err)
        self.assertEqual(seen_pages, [
            "%PDF-FAKE pages=1,2,3,4,5,6",
            "%PDF-FAKE pages=7,8,9,10,11,12",
            "%PDF-FAKE pages=13,14",
        ])

        out_lines = out.splitlines()
        self.assertIn("PROGRESS:6/14", out_lines)
        self.assertIn("PROGRESS:12/14", out_lines)
        self.assertIn("PROGRESS:14/14", out_lines)
        self.assertIn("OUTPUT:50 Library/PDF Extracts/ترم ۴__جزوه ریاضی ۱.md", out_lines)

        dest = self.output_dir / "ترم ۴__جزوه ریاضی ۱.md"
        self.assertTrue(dest.is_file())
        raw_bytes = dest.read_bytes()
        self.assertNotIn(b"\r\n", raw_bytes)
        self.assertFalse(raw_bytes.startswith(b"\xef\xbb\xbf"))

        meta, body = pdf_to_md.read_existing_extract(dest)
        self.assertEqual(meta["type"], "pdf-extract")
        self.assertEqual(meta["source_pdf"], "[[90 Attachments/PDFs/ترم ۴/جزوه ریاضی ۱.pdf]]")
        self.assertEqual(meta["total_pages"], "14")
        self.assertEqual(meta["extracted_pages"], "14")
        self.assertEqual(meta["status"], "complete")
        self.assertEqual(meta["model"], "gemini-2.5-flash")
        self.assertRegex(meta["date"], r"^\d{4}-\d{2}-\d{2}$")
        self.assertEqual(meta["date_shamsi"], pdf_to_md.gregorian_to_jalali(meta["date"]))
        self.assertEqual(pdf_to_md.parse_frontmatter_related(dest.read_text(encoding="utf-8")), [])
        self.assertIn("## [[90 Attachments/PDFs/ترم ۴/جزوه ریاضی ۱.pdf#page=1|صفحه 1]]", body)
        self.assertIn("## [[90 Attachments/PDFs/ترم ۴/جزوه ریاضی ۱.pdf#page=14|صفحه 14]]", body)

    def test_inline_vs_large_chunk_files_api_fallback_and_cleanup(self) -> None:
        pdf_path = self.attachments / "heavy.pdf"
        pdf_path.write_bytes(b"%PDF-1.4\n")

        large_size = pdf_to_md.INLINE_CHUNK_MAX_BYTES + 128

        def payload_factory(pages):
            if pages[0].index == 1:
                return b"small-inline-pdf"
            return b"X" * large_size

        def handle(model, prompt, media, is_inline):
            if is_inline:
                return "[[PAGE:1]]\nInline page 1\n\n[[PAGE:2]]\nInline page 2"
            return "[[PAGE:3]]\nLarge page 3"

        client = _RecordingClient(handle)
        client.set_poll_states(["PROCESSING", "PROCESSING", "ACTIVE"])
        fake_mods = _install_fake_modules(
            {"heavy.pdf": 3},
            chunk_payload_factory=payload_factory,
            fake_client=client,
        )

        code, out, err = self._run_main(
            [str(pdf_path), "--chunk-size", "2"],
            env={"GEMINI_API_KEY": "test-key"},
            modules=fake_mods,
        )
        self.assertEqual(code, 0, msg=err)
        self.assertEqual(len(client.inline_calls), 1)
        self.assertEqual(len(client.upload_calls), 1)
        self.assertEqual(client.upload_calls[0]["size"], large_size)
        # Ensure temp chunk directory was strictly outside the vault.
        uploaded_temp = Path(client.upload_calls[0]["temp_file_path"]).resolve()
        self.assertFalse(uploaded_temp.is_relative_to(self.vault.resolve()))
        self.assertFalse(uploaded_temp.exists())
        # Ensure remote file was deleted in finally.
        self.assertEqual(client.deleted_files, [client.upload_calls[0]["remote_name"]])
        self.assertIn("PROGRESS:2/3", out.splitlines())
        self.assertIn("PROGRESS:3/3", out.splitlines())

    def test_deterministic_resume_from_frontmatter_and_skip_complete(self) -> None:
        pdf_path = self.attachments / "resumable.pdf"
        pdf_path.write_bytes(b"%PDF-1.4\n")

        # Run 1: fail fatally on chunk 2 (403 is non-transient) after writing chunk 1 as partial.
        def fail_on_chunk_2(model, prompt, media, is_inline):
            text = media.data.decode("utf-8")
            if "pages=7," in text:
                raise _FakeAPIError(403, "Permission denied")
            return "\n\n".join(f"[[PAGE:{p}]]\nPage {p}" for p in range(1, 7))

        client1 = _RecordingClient(fail_on_chunk_2)
        mods1 = _install_fake_modules({"resumable.pdf": 10}, fake_client=client1)
        code1, out1, err1 = self._run_main(
            [str(pdf_path), "--chunk-size", "6"],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods1,
        )
        self.assertEqual(code1, 1)
        self.assertIn("PROGRESS:6/10", out1.splitlines())
        self.assertNotIn("OUTPUT:", out1)
        self.assertIn("403", err1)

        dest = self.output_dir / "resumable.md"
        meta1, body1 = pdf_to_md.read_existing_extract(dest)
        self.assertEqual(meta1["status"], "partial")
        self.assertEqual(meta1["extracted_pages"], "6")
        self.assertEqual(meta1["total_pages"], "10")

        # Tamper body with misleading page marker to prove resume uses frontmatter, not body regex.
        tampered = dest.read_text(encoding="utf-8") + "\n[[PAGE:99]]\n"
        dest.write_text(tampered, encoding="utf-8", newline="\n")

        # Run 2: resume from extracted_pages + 1 = 7.
        resumed_chunks: list[str] = []

        def succeed_from_7(model, prompt, media, is_inline):
            resumed_chunks.append(media.data.decode("utf-8"))
            return "\n\n".join(f"[[PAGE:{p}]]\nPage {p}" for p in range(7, 11))

        client2 = _RecordingClient(succeed_from_7)
        mods2 = _install_fake_modules({"resumable.pdf": 10}, fake_client=client2)
        code2, out2, err2 = self._run_main(
            [str(pdf_path), "--chunk-size", "6"],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods2,
        )
        self.assertEqual(code2, 0, msg=err2)
        self.assertEqual(resumed_chunks, ["%PDF-FAKE pages=7,8,9,10"])
        self.assertEqual(
            [l for l in out2.splitlines() if l.startswith(("PROGRESS:", "OUTPUT:"))],
            ["PROGRESS:10/10", "OUTPUT:50 Library/PDF Extracts/resumable.md"],
        )
        meta2, body2 = pdf_to_md.read_existing_extract(dest)
        self.assertEqual(meta2["status"], "complete")
        self.assertEqual(meta2["extracted_pages"], "10")
        self.assertEqual(body2.count("# resumable"), 1)
        self.assertIn("## [[90 Attachments/PDFs/resumable.pdf#page=1|صفحه 1]]", body2)
        self.assertIn("## [[90 Attachments/PDFs/resumable.pdf#page=10|صفحه 10]]", body2)

        # Run 3: complete file is skipped without calling Gemini, while still emitting OUTPUT.
        called = False

        def should_not_run(**_kwargs):
            nonlocal called
            called = True
            return ""

        client3 = _RecordingClient(should_not_run)
        mods3 = _install_fake_modules({"resumable.pdf": 10}, fake_client=client3)
        code3, out3, err3 = self._run_main(
            [str(pdf_path), "--chunk-size", "6"],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods3,
        )
        self.assertEqual(code3, 0, msg=err3)
        self.assertFalse(called)
        self.assertIn("OUTPUT:50 Library/PDF Extracts/resumable.md", out3.splitlines())

        # Run 4: --force overwrites complete extract from page 1.
        client4 = _RecordingClient(
            lambda **_kw: "\n".join(f"[[PAGE:{p}]]\nFresh extract {p}" for p in range(1, 11))
        )
        mods4 = _install_fake_modules({"resumable.pdf": 10}, fake_client=client4)
        code4, out4, err4 = self._run_main(
            [str(pdf_path), "--chunk-size", "10", "--force"],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods4,
        )
        self.assertEqual(code4, 0, msg=err4)
        self.assertEqual(len(client4.inline_calls), 1)
        self.assertIn("Fresh extract 1", dest.read_text(encoding="utf-8"))
        self.assertIn("OUTPUT:50 Library/PDF Extracts/resumable.md", out4.splitlines())

    def test_missing_page_markers_rejected_without_fallback(self) -> None:
        pdf_path = self.attachments / "no-markers.pdf"
        pdf_path.write_bytes(b"%PDF-1.4\n")

        client = _RecordingClient(lambda **_kw: "متن استخراج‌شده بدون نشانگر صفحه")
        mods = _install_fake_modules({"no-markers.pdf": 5}, fake_client=client)

        code, _out, err = self._run_main(
            [str(pdf_path), "--chunk-size", "6"],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods,
        )
        self.assertNotEqual(code, 0)
        self.assertIn("page marker", err.lower())
        dest = self.output_dir / "no-markers.md"
        self.assertFalse(dest.exists())

    def test_nested_basename_collisions_and_special_wikilink_escaping(self) -> None:
        dir_a = self.attachments / "Course A"
        dir_b = self.attachments / "Course B"
        dir_a.mkdir(parents=True, exist_ok=True)
        dir_b.mkdir(parents=True, exist_ok=True)
        pdf_a = dir_a / "notes [1].pdf"
        pdf_b = dir_b / "notes [1].pdf"
        pdf_a.write_bytes(b"%PDF-1.4\n")
        pdf_b.write_bytes(b"%PDF-1.4\n")

        client = _RecordingClient(lambda **_kw: "[[PAGE:1]]\nContent")
        mods = _install_fake_modules({"notes [1].pdf": 1}, fake_client=client)

        code, out, err = self._run_main(
            [str(self.attachments)],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods,
        )
        self.assertEqual(code, 0, msg=err)
        out_a = self.output_dir / "Course A__notes 1.md"
        out_b = self.output_dir / "Course B__notes 1.md"
        self.assertTrue(out_a.is_file())
        self.assertTrue(out_b.is_file())
        self.assertIn("OUTPUT:50 Library/PDF Extracts/Course A__notes 1.md", out.splitlines())
        self.assertIn("OUTPUT:50 Library/PDF Extracts/Course B__notes 1.md", out.splitlines())

        text_a = out_a.read_text(encoding="utf-8")
        self.assertIn(r"## [[90 Attachments/PDFs/Course A/notes \[1\].pdf#page=1|صفحه 1]]", text_a)

    def test_transient_retry_backoff_and_model_priority(self) -> None:
        pdf_path = self.attachments / "retry.pdf"
        pdf_path.write_bytes(b"%PDF-1.4\n")
        (self.root / ".env").write_text("GEMINI_API_KEY=from-dotenv\nGEMINI_MODEL=gemini-from-dotenv\n", encoding="utf-8")

        attempts = 0
        sleep_delays: list[float] = []

        def flaky(model, prompt, media, is_inline):
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                raise _FakeAPIError(429, "Too Many Requests")
            if attempts == 2:
                raise TimeoutError("timed out")
            if attempts == 3:
                raise ConnectionResetError("reset by peer")
            self.assertEqual(model, "gemini-cli-override")
            return "[[PAGE:1]]\nRecovered"

        client = _RecordingClient(flaky)
        mods = _install_fake_modules({"retry.pdf": 1}, fake_client=client)

        with mock.patch.object(pdf_to_md.time, "sleep", side_effect=lambda d: sleep_delays.append(d)):
            code, _out, err = self._run_main(
                [str(pdf_path), "--model", "gemini-cli-override"],
                env={"GEMINI_MODEL": "gemini-from-env"},
                modules=mods,
            )
        self.assertEqual(code, 0, msg=err)
        self.assertEqual(attempts, 4)
        self.assertEqual(sleep_delays, [2.0, 4.0, 8.0])

    def test_large_chunk_deletes_remote_file_on_generation_error(self) -> None:
        pdf_path = self.attachments / "boom.pdf"
        pdf_path.write_bytes(b"%PDF-1.4\n")
        large_size = pdf_to_md.INLINE_CHUNK_MAX_BYTES + 64

        client = _RecordingClient(lambda **_kw: (_ for _ in ()).throw(_FakeAPIError(400, "Bad PDF")))
        fake_mods = _install_fake_modules(
            {"boom.pdf": 1},
            chunk_payload_factory=lambda _pages: b"Z" * large_size,
            fake_client=client,
        )

        code, _out, err = self._run_main(
            [str(pdf_path)],
            env={"GEMINI_API_KEY": "test-key"},
            modules=fake_mods,
        )
        self.assertEqual(code, 1)
        self.assertIn("400", err)
        self.assertEqual(len(client.upload_calls), 1)
        self.assertEqual(client.deleted_files, [client.upload_calls[0]["remote_name"]])

    def test_custom_output_dir_and_env_model_fallback_and_invalid_chunk_size(self) -> None:
        pdf_path = self.attachments / "custom.pdf"
        pdf_path.write_bytes(b"%PDF-1.4\n")
        custom_out = self.vault / "50 Library" / "Custom Extracts"

        used_models: list[str] = []

        def handle(model, prompt, media, is_inline):
            used_models.append(model)
            return "[[PAGE:1]]\nOK"

        client = _RecordingClient(handle)
        fake_mods = _install_fake_modules({"custom.pdf": 1}, fake_client=client)

        code, out, err = self._run_main(
            [str(pdf_path), "--output-dir", str(custom_out)],
            env={"GEMINI_API_KEY": "test-key", "GEMINI_MODEL": "gemini-2.5-pro"},
            modules=fake_mods,
        )
        self.assertEqual(code, 0, msg=err)
        self.assertEqual(used_models, ["gemini-2.5-pro"])
        self.assertTrue((custom_out / "custom.md").is_file())
        self.assertIn("OUTPUT:50 Library/Custom Extracts/custom.md", out.splitlines())

        bad_code, _bad_out, bad_err = self._run_main(
            [str(pdf_path), "--chunk-size", "0"],
            env={"GEMINI_API_KEY": "test-key"},
            modules=fake_mods,
        )
        self.assertNotEqual(bad_code, 0)
        self.assertEqual(len([l for l in bad_err.splitlines() if l.strip()]), 1)

    def test_dashboard_views_isolate_pdf_extracts_and_preserve_lf(self) -> None:
        views_dir = REPO_ROOT / "obsivium" / "99 System" / "Views"
        expected_bases = [
            "Home.base",
            "University.base",
            "Projects.base",
            "Knowledge.base",
            "Library.base",
            "Entity-Context.base",
            "University-Context.base",
        ]
        found_bases = sorted(p.name for p in views_dir.glob("*.base"))
        self.assertEqual(found_bases, sorted(expected_bases))

        for name in expected_bases:
            base_file = views_dir / name
            text = base_file.read_text(encoding="utf-8")
            self.assertIn('note.type != "pdf-extract"', text, msg=f"Missing pdf-extract guard in {name}")
            raw = base_file.read_bytes()
            self.assertNotIn(b"\r\n", raw, msg=f"CRLF detected in {base_file}")
            self.assertFalse(raw.startswith(b"\xef\xbb\xbf"), msg=f"BOM detected in {base_file}")

        library_text = (views_dir / "Library.base").read_text(encoding="utf-8")
        entity_ctx_text = (views_dir / "Entity-Context.base").read_text(encoding="utf-8")
        self.assertIn('!file.inFolder("50 Library/PDF Extracts")', library_text)
        self.assertIn('!file.inFolder("50 Library/PDF Extracts")', entity_ctx_text)

    def test_auto_provider_selection_and_cli_env_precedence(self) -> None:
        cases = [
            ([], {}, "gemini"),
            ([], {"GEMINI_BASE_URL": "https://gemini-proxy.example.com"}, "gemini"),
            ([], {"PDF_API_BASE_URL": "https://proxy.example.com/v1"}, "openai"),
            ([], {"OPENAI_BASE_URL": "https://api.openai.com/v1"}, "openai"),
            (["--base-url", "https://cli.example.com/v1"], {"GEMINI_BASE_URL": "https://g.example.com"}, "openai"),
            (["--provider", "gemini"], {"PDF_API_BASE_URL": "https://proxy.example.com/v1"}, "gemini"),
            ([], {"PDF_API_PROVIDER": "gemini", "OPENAI_BASE_URL": "https://api.openai.com/v1"}, "gemini"),
            (
                ["--provider", "auto"],
                {"PDF_API_PROVIDER": "gemini", "PDF_API_BASE_URL": "https://openrouter.ai/api/v1"},
                "openai",
            ),
        ]
        for argv, env_map, expected in cases:
            with self.subTest(argv=argv, env=env_map):
                args = pdf_to_md.parse_args(argv)
                self.assertEqual(pdf_to_md.resolve_provider(args, env=env_map), expected)

        pdf_path = self.attachments / "bad-provider.pdf"
        pdf_path.write_bytes(b"%PDF-1.4\n")
        code, _out, err = self._run_main([str(pdf_path)], env={"PDF_API_PROVIDER": "anthropic"})
        self.assertNotEqual(code, 0)
        self.assertEqual(len([l for l in err.splitlines() if l.strip()]), 1)
        self.assertIn("PDF_API_PROVIDER", err)

    def test_openai_openrouter_payload_headers_url_timeout_and_no_google_genai(self) -> None:
        pdf_path = self.attachments / "lecture.pdf"
        pdf_path.write_bytes(b"%PDF-1.4\n")

        captured_calls: list[dict] = []

        def fake_urlopen(req, timeout=None):
            headers = {k.lower(): v for k, v in req.header_items()}
            body = json.loads(req.data.decode("utf-8"))
            captured_calls.append({"url": req.full_url, "headers": headers, "body": body, "timeout": timeout})
            if len(captured_calls) == 1:
                return _FakeHTTPResponse({"choices": [{"message": {"content": "[[PAGE:1]]\nصفحه اول"}}]})
            return _FakeHTTPResponse(
                {
                    "choices": [
                        {
                            "message": {
                                "content": [
                                    {"type": "text", "text": "[[PAGE:2]]\nصفحه دوم"},
                                    {"type": "reasoning", "text": "ignored"},
                                ]
                            }
                        }
                    ]
                }
            )

        fake_mods = _install_fake_modules({"lecture.pdf": 2})
        # Explicitly block google and google.genai imports to prove OpenAI mode needs neither.
        fake_mods["google"] = None
        fake_mods["google.genai"] = None
        fake_mods["google.genai.types"] = None

        with mock.patch.object(pdf_to_md.urllib.request, "urlopen", side_effect=fake_urlopen):
            code, out, err = self._run_main(
                [str(pdf_path), "--chunk-size", "1", "--timeout", "42.5"],
                env={
                    "PDF_API_BASE_URL": "https://openrouter.ai/api/v1/",
                    "OPENROUTER_API_KEY": "or-secret-key",
                },
                modules=fake_mods,
            )

        self.assertEqual(code, 0, msg=err)
        self.assertEqual(len(captured_calls), 2)

        first = captured_calls[0]
        self.assertEqual(first["url"], "https://openrouter.ai/api/v1/chat/completions")
        self.assertEqual(first["timeout"], 42.5)
        self.assertEqual(first["headers"]["authorization"], "Bearer or-secret-key")
        self.assertEqual(first["headers"]["content-type"], "application/json")
        self.assertEqual(first["headers"]["accept"], "application/json")
        self.assertEqual(first["headers"]["user-agent"], "OBSIVIUM-PDF/1.2")
        self.assertEqual(first["headers"]["http-referer"], "https://github.com/obsivium")
        self.assertEqual(first["headers"]["x-title"], "OBSIVIUM")

        self.assertEqual(first["body"]["model"], "google/gemini-2.5-flash")
        content = first["body"]["messages"][0]["content"]
        self.assertEqual(content[0]["type"], "text")
        self.assertIn("[[PAGE:1]]", content[0]["text"])
        self.assertEqual(content[1]["type"], "file")
        self.assertEqual(content[1]["file"]["filename"], "lecture_p1-1.pdf")
        file_data = content[1]["file"]["file_data"]
        self.assertTrue(file_data.startswith("data:application/pdf;base64,"))
        decoded_chunk = base64.b64decode(file_data.split(",", 1)[1])
        self.assertEqual(decoded_chunk, b"%PDF-FAKE pages=1")

        out_lines = out.splitlines()
        self.assertIn("PROGRESS:1/2", out_lines)
        self.assertIn("PROGRESS:2/2", out_lines)
        self.assertIn("OUTPUT:50 Library/PDF Extracts/lecture.md", out_lines)

        dest = self.output_dir / "lecture.md"
        raw_bytes = dest.read_bytes()
        self.assertNotIn(b"\r\n", raw_bytes)
        self.assertFalse(raw_bytes.startswith(b"\xef\xbb\xbf"))
        meta, md_body = pdf_to_md.read_existing_extract(dest)
        self.assertEqual(meta["type"], "pdf-extract")
        self.assertEqual(meta["model"], "google/gemini-2.5-flash")
        self.assertEqual(meta["status"], "complete")
        self.assertIn("## [[90 Attachments/PDFs/lecture.pdf#page=1|صفحه 1]]", md_body)
        self.assertIn("## [[90 Attachments/PDFs/lecture.pdf#page=2|صفحه 2]]", md_body)
        self.assertNotIn("ignored", md_body)

    def test_openai_generic_proxy_url_normalization_headers_key_and_model_priority(self) -> None:
        self.assertEqual(
            pdf_to_md.normalize_openai_chat_url("https://proxy.example.ir/v1/chat/completions/"),
            "https://proxy.example.ir/v1/chat/completions",
        )
        self.assertEqual(
            pdf_to_md.normalize_openai_chat_url("https://proxy.example.ir/v1///"),
            "https://proxy.example.ir/v1/chat/completions",
        )

        # Verify strict per-provider API key isolation (no cross-provider fallback)
        self.assertEqual(
            pdf_to_md.resolve_api_key(
                "openai",
                {"PDF_API_KEY": "p", "OPENAI_API_KEY": "o", "OPENROUTER_API_KEY": "r", "GEMINI_API_KEY": "g"},
                "https://proxy.example.ir/v1/chat/completions",
            ),
            "p",
        )
        self.assertEqual(
            pdf_to_md.resolve_api_key(
                "openai",
                {"OPENAI_API_KEY": "o", "OPENROUTER_API_KEY": "r", "GEMINI_API_KEY": "g"},
                "https://proxy.example.ir/v1/chat/completions",
            ),
            "",
        )
        self.assertEqual(
            pdf_to_md.resolve_api_key(
                "openai",
                {"PDF_API_KEY": "p", "OPENAI_API_KEY": "o", "OPENROUTER_API_KEY": "r", "GEMINI_API_KEY": "g"},
                "https://api.openai.com/v1/chat/completions",
            ),
            "o",
        )
        self.assertEqual(
            pdf_to_md.resolve_api_key(
                "openrouter",
                {"PDF_API_KEY": "p", "OPENAI_API_KEY": "o", "OPENROUTER_API_KEY": "r", "GEMINI_API_KEY": "g"},
            ),
            "r",
        )
        self.assertEqual(
            pdf_to_md.resolve_api_key(
                "gemini",
                {"PDF_API_KEY": "p", "OPENAI_API_KEY": "o", "OPENROUTER_API_KEY": "r", "GEMINI_API_KEY": "g"},
            ),
            "g",
        )

        pdf_path = self.attachments / "proxy.pdf"
        pdf_path.write_bytes(b"%PDF-1.4\n")
        fake_mods = _install_fake_modules({"proxy.pdf": 1})
        fake_mods["google"] = None
        fake_mods["google.genai"] = None

        # Fail fast when missing base URL or API key.
        code_no_url, _o, err_no_url = self._run_main(
            [str(pdf_path), "--provider", "openai"],
            env={"PDF_API_KEY": "k"},
            modules=fake_mods,
        )
        self.assertNotEqual(code_no_url, 0)
        self.assertEqual(len([l for l in err_no_url.splitlines() if l.strip()]), 1)

        code_no_key, _o, err_no_key = self._run_main(
            [str(pdf_path)],
            env={"OPENAI_BASE_URL": "https://proxy.example.ir/v1"},
            modules=fake_mods,
        )
        self.assertNotEqual(code_no_key, 0)
        self.assertEqual(len([l for l in err_no_key.splitlines() if l.strip()]), 1)

        seen: list[dict] = []

        def fake_urlopen(req, timeout=None):
            seen.append(
                {
                    "url": req.full_url,
                    "headers": {k.lower(): v for k, v in req.header_items()},
                    "body": json.loads(req.data.decode("utf-8")),
                    "timeout": timeout,
                }
            )
            return _FakeHTTPResponse({"choices": [{"message": {"content": "[[PAGE:1]]\nمتن تست"}}]})

        with mock.patch.object(pdf_to_md.urllib.request, "urlopen", side_effect=fake_urlopen):
            code_ok, _out_ok, err_ok = self._run_main(
                [str(pdf_path)],
                env={
                    "OPENAI_BASE_URL": "https://proxy.example.ir/v1/chat/completions",
                    "PDF_API_KEY": "gateway-key",
                    "GEMINI_MODEL": "gemini-from-env",
                    "PDF_API_MODEL": "pdf-api-model-wins",
                },
                modules=fake_mods,
            )

        self.assertEqual(code_ok, 0, msg=err_ok)
        self.assertEqual(len(seen), 1)
        self.assertEqual(seen[0]["url"], "https://proxy.example.ir/v1/chat/completions")
        self.assertEqual(seen[0]["timeout"], 180.0)
        self.assertEqual(seen[0]["headers"]["authorization"], "Bearer gateway-key")
        self.assertEqual(seen[0]["headers"]["user-agent"], "OBSIVIUM-PDF/1.2")
        self.assertNotIn("http-referer", seen[0]["headers"])
        self.assertNotIn("x-title", seen[0]["headers"])
        self.assertEqual(seen[0]["body"]["model"], "pdf-api-model-wins")

    def test_openai_chunk_size_guard_over_15mb_fails_cleanly_without_network(self) -> None:
        pdf_path = self.attachments / "oversized.pdf"
        pdf_path.write_bytes(b"%PDF-1.4\n")
        oversized = pdf_to_md.INLINE_CHUNK_MAX_BYTES + 256
        fake_mods = _install_fake_modules(
            {"oversized.pdf": 2},
            chunk_payload_factory=lambda _pages: b"A" * oversized,
        )
        fake_mods["google"] = None
        fake_mods["google.genai"] = None

        urlopen_called = False

        def unexpected_urlopen(*_args, **_kwargs):
            nonlocal urlopen_called
            urlopen_called = True
            raise AssertionError("urlopen must not be called for chunks > 15 MB")

        with mock.patch.object(pdf_to_md.urllib.request, "urlopen", side_effect=unexpected_urlopen):
            code, _out, err = self._run_main(
                [str(pdf_path)],
                env={"PDF_API_BASE_URL": "https://proxy.example.ir/v1", "PDF_API_KEY": "k"},
                modules=fake_mods,
            )

        self.assertEqual(code, 1)
        self.assertFalse(urlopen_called)
        lines = [l for l in err.splitlines() if l.strip()]
        self.assertEqual(len(lines), 1)
        self.assertIn("--chunk-size", lines[0])

    def test_openai_http_error_extraction_immediate_fail_vs_retries_and_empty_content(self) -> None:
        pdf_path = self.attachments / "errors.pdf"
        pdf_path.write_bytes(b"%PDF-1.4\n")
        fake_mods = _install_fake_modules({"errors.pdf": 1})
        fake_mods["google"] = None
        fake_mods["google.genai"] = None

        # 1) 403 JSON error fails immediately (no retries) and extracts error.message.
        calls_403 = 0
        sleeps_403: list[float] = []

        def raise_403(req, timeout=None):
            nonlocal calls_403
            calls_403 += 1
            body = json.dumps({"error": {"message": "Insufficient credits on gateway"}}).encode("utf-8")
            raise urllib.error.HTTPError(req.full_url, 403, "Forbidden", {}, io.BytesIO(body))

        with (
            mock.patch.object(pdf_to_md.urllib.request, "urlopen", side_effect=raise_403),
            mock.patch.object(pdf_to_md.time, "sleep", side_effect=lambda d: sleeps_403.append(d)),
        ):
            code, _out, err = self._run_main(
                [str(pdf_path)],
                env={"PDF_API_BASE_URL": "https://openrouter.ai/api/v1", "OPENROUTER_API_KEY": "k"},
                modules=fake_mods,
            )

        self.assertEqual(code, 1)
        self.assertEqual(calls_403, 1)
        self.assertEqual(sleeps_403, [])
        err_lines = [l for l in err.splitlines() if l.strip()]
        self.assertEqual(len(err_lines), 1)
        self.assertIn("403", err_lines[0])
        self.assertIn("Insufficient credits on gateway", err_lines[0])

        # 2) Empty content fails immediately without retrying.
        calls_empty = 0

        def return_empty(_req, timeout=None):
            nonlocal calls_empty
            calls_empty += 1
            return _FakeHTTPResponse({"choices": [{"message": {"content": [{"type": "text", "text": "   "}]}}]})

        with mock.patch.object(pdf_to_md.urllib.request, "urlopen", side_effect=return_empty):
            code_e, _out_e, err_e = self._run_main(
                [str(pdf_path)],
                env={"PDF_API_BASE_URL": "https://proxy.example.ir/v1", "PDF_API_KEY": "k"},
                modules=fake_mods,
            )
        self.assertEqual(code_e, 1)
        self.assertEqual(calls_empty, 1)
        self.assertIn("empty text", err_e.lower())

        # 3) Transient 429, 502, and URLError(TimeoutError) retry up to 3 times with backoff [2, 4, 8].
        attempts = 0
        sleeps_retry: list[float] = []

        def flaky_gateway(req, timeout=None):
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                raise urllib.error.HTTPError(
                    req.full_url,
                    429,
                    "Too Many Requests",
                    {},
                    io.BytesIO(b'{"error":{"message":"Rate limit hit"}}'),
                )
            if attempts == 2:
                raise urllib.error.HTTPError(
                    req.full_url,
                    502,
                    "Bad Gateway",
                    {},
                    io.BytesIO(b"Upstream 502 error"),
                )
            if attempts == 3:
                raise urllib.error.URLError(TimeoutError("read timed out"))
            return _FakeHTTPResponse({"choices": [{"message": {"content": "[[PAGE:1]]\nRecovered OpenAI"}}]})

        with (
            mock.patch.object(pdf_to_md.urllib.request, "urlopen", side_effect=flaky_gateway),
            mock.patch.object(pdf_to_md.time, "sleep", side_effect=lambda d: sleeps_retry.append(d)),
        ):
            code_r, _out_r, err_r = self._run_main(
                [str(pdf_path)],
                env={"PDF_API_BASE_URL": "https://proxy.example.ir/v1", "PDF_API_KEY": "k"},
                modules=fake_mods,
            )

        self.assertEqual(code_r, 0, msg=err_r)
        self.assertEqual(attempts, 4)
        self.assertEqual(sleeps_retry, [2.0, 4.0, 8.0])

        # 4) Exhausted 429 retries preserve extracted provider error message.
        def always_429(req, timeout=None):
            raise urllib.error.HTTPError(
                req.full_url,
                429,
                "Too Many Requests",
                {},
                io.BytesIO(b'{"error":{"message":"Daily quota exhausted"}}'),
            )

        with mock.patch.object(pdf_to_md.urllib.request, "urlopen", side_effect=always_429):
            code_x, _out_x, err_x = self._run_main(
                [str(pdf_path), "--force"],
                env={"PDF_API_BASE_URL": "https://proxy.example.ir/v1", "PDF_API_KEY": "k"},
                modules=fake_mods,
            )
        self.assertEqual(code_x, 1)
        self.assertIn("429", err_x)
        self.assertIn("Daily quota exhausted", err_x)

    def test_gemini_base_url_forwarded_via_http_options(self) -> None:
        pdf_path = self.attachments / "gemini-proxy.pdf"
        pdf_path.write_bytes(b"%PDF-1.4\n")

        client_inits: list[dict] = []
        recording_client = _RecordingClient(lambda **_kw: "[[PAGE:1]]\nمتن از پراکسی جمینای")

        def fake_client_factory(*, api_key: str, http_options=None):
            client_inits.append({"api_key": api_key, "http_options": http_options})
            return recording_client

        fake_mods = _install_fake_modules({"gemini-proxy.pdf": 1}, client_factory=fake_client_factory)

        # Case 1: GEMINI_BASE_URL in auto mode stays on gemini and forwards http_options.
        code1, out1, err1 = self._run_main(
            [str(pdf_path)],
            env={"GEMINI_API_KEY": "g-key", "GEMINI_BASE_URL": "https://gemini-gw.example.ir"},
            modules=fake_mods,
        )
        self.assertEqual(code1, 0, msg=err1)
        self.assertEqual(len(client_inits), 1)
        self.assertEqual(client_inits[0]["api_key"], "g-key")
        self.assertEqual(client_inits[0]["http_options"].base_url, "https://gemini-gw.example.ir")
        self.assertIn("OUTPUT:50 Library/PDF Extracts/gemini-proxy.md", out1.splitlines())

        # Case 2: --provider gemini --base-url overrides GEMINI_BASE_URL.
        code2, _out2, err2 = self._run_main(
            [str(pdf_path), "--force", "--provider", "gemini", "--base-url", "https://cli-gemini.example.ir"],
            env={"GEMINI_API_KEY": "g-key-2", "GEMINI_BASE_URL": "https://ignored.example.ir"},
            modules=fake_mods,
        )
        self.assertEqual(code2, 0, msg=err2)
        self.assertEqual(len(client_inits), 2)
        self.assertEqual(client_inits[1]["api_key"], "g-key-2")
        self.assertEqual(client_inits[1]["http_options"].base_url, "https://cli-gemini.example.ir")

    def test_v120_default_paths_jalali_boundaries_and_openrouter_host_hardening(self) -> None:
        self.assertEqual(
            _REAL_DEFAULT_INPUT_DIR,
            REPO_ROOT / "obsivium" / "90 Attachments" / "PDFs",
        )
        self.assertEqual(
            _REAL_DEFAULT_OUTPUT_DIR,
            REPO_ROOT / "obsivium" / "50 Library" / "PDF Extracts",
        )

        # Strict is_openrouter_host checks
        self.assertTrue(pdf_to_md.is_openrouter_host("https://openrouter.ai/api/v1"))
        self.assertTrue(pdf_to_md.is_openrouter_host("https://api.openrouter.ai/v1"))
        self.assertTrue(pdf_to_md.is_openrouter_host("http://openrouter.ai/api/v1"))
        self.assertFalse(pdf_to_md.is_openrouter_host("https://openrouter.ai.evil.com/api/v1"))
        self.assertFalse(pdf_to_md.is_openrouter_host("https://evil.com/?q=openrouter.ai"))
        self.assertFalse(pdf_to_md.is_openrouter_host("https://evil.com/openrouter.ai"))
        self.assertFalse(pdf_to_md.is_openrouter_host("ftp://openrouter.ai/api/v1"))
        self.assertFalse(pdf_to_md.is_openrouter_host("openrouter.ai/api/v1"))
        self.assertFalse(pdf_to_md.is_openrouter_host(None))
        self.assertFalse(pdf_to_md.is_openrouter_host(""))

        # Exact Jalali boundary dates matching ivium-dates & obsivium plugins (0-day drift)
        boundaries = [
            ("2025-03-20", "1403-12-30"),
            ("2025-03-21", "1404-01-01"),
            ("2026-03-20", "1404-12-29"),
            ("2026-03-21", "1405-01-01"),
            ("2026-12-10", "1405-09-19"),
        ]
        for g, j in boundaries:
            self.assertEqual(pdf_to_md.gregorian_to_jalali(g), j)

    def test_resume_preserves_related_links_and_atomic_write_cleans_orphan_tmp(self) -> None:
        pdf_path = self.attachments / "جزوه ریاضی ۱ — فصل اول.pdf"
        pdf_path.write_bytes(b"%PDF-1.4\n")
        pdf_sha = pdf_to_md.compute_file_sha256(pdf_path)
        dest = self.output_dir / "جزوه ریاضی ۱ — فصل اول.md"

        # Seed a partial extract containing both block and inline related links
        dest.write_text(
            "---\n"
            "type: pdf-extract\n"
            'source_pdf: "[[90 Attachments/PDFs/جزوه ریاضی ۱ — فصل اول.pdf]]"\n'
            f'source_sha256: "{pdf_sha}"\n'
            "total_pages: 4\n"
            "extracted_pages: 2\n"
            "status: partial\n"
            'model: "gemini-2.5-flash"\n'
            "date: 2026-12-10\n"
            'date_shamsi: "1405-09-19"\n'
            "related:\n"
            '  - "[[T4 - Calculus]]"\n'
            '  - "[[T4 - Calculus - Session 01]]"\n'
            "---\n\n"
            "# جزوه ریاضی ۱ — فصل اول\n\n"
            "Source PDF: [[90 Attachments/PDFs/جزوه ریاضی ۱ — فصل اول.pdf]]\n\n"
            "## [[90 Attachments/PDFs/جزوه ریاضی ۱ — فصل اول.pdf#page=1|صفحه 1]]\n\nصفحه ۱\n\n"
            "## [[90 Attachments/PDFs/جزوه ریاضی ۱ — فصل اول.pdf#page=2|صفحه 2]]\n\nصفحه ۲\n",
            encoding="utf-8",
            newline="\n",
        )

        client = _RecordingClient(lambda **_kw: "[[PAGE:3]]\nصفحه ۳\n\n[[PAGE:4]]\nصفحه ۴")
        mods = _install_fake_modules({"جزوه ریاضی ۱ — فصل اول.pdf": 4}, fake_client=client)
        code, out, err = self._run_main(
            [str(pdf_path), "--chunk-size", "2"],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods,
        )
        self.assertEqual(code, 0, msg=err)
        self.assertIn("OUTPUT:50 Library/PDF Extracts/جزوه ریاضی ۱ — فصل اول.md", out.splitlines())

        final_text = dest.read_text(encoding="utf-8")
        self.assertEqual(
            pdf_to_md.parse_frontmatter_related(final_text),
            ["[[T4 - Calculus]]", "[[T4 - Calculus - Session 01]]"],
        )
        _final_meta, _final_blocks, _final_lists, final_body = pdf_to_md.parse_frontmatter_document(
            final_text,
            strict=True,
        )
        self.assertEqual(
            pdf_to_md.extract_persisted_page_numbers(
                final_body,
                pdf_to_md.escape_wikilink_path("90 Attachments/PDFs/جزوه ریاضی ۱ — فصل اول.pdf"),
            ),
            [1, 2, 3, 4],
        )
        self.assertNotIn(b"\r\n", dest.read_bytes())
        self.assertFalse(dest.read_bytes().startswith(b"\xef\xbb\xbf"))
        self.assertEqual(list(self.output_dir.glob("*.tmp")), [])

        # Also verify inline list parsing for related
        inline_rel = pdf_to_md.parse_frontmatter_related('---\nrelated: ["[[Topic A]]", "[[Source B]]"]\n---\n')
        self.assertEqual(inline_rel, ["[[Topic A]]", "[[Source B]]"])

        # Simulate os.replace failure and verify orphan .tmp file is unlinked cleanly
        fail_dest = self.output_dir / "atomic-fail.md"
        with mock.patch.object(pdf_to_md.os, "replace", side_effect=OSError("simulated lock")):
            with self.assertRaises(OSError):
                pdf_to_md.atomic_write_text(fail_dest, "hello\n")
        self.assertFalse(fail_dest.exists())
        self.assertEqual(list(self.output_dir.glob("*.tmp")), [])

    def test_part3_filename_sanitization_7_step_parity_and_temp_prefix(self) -> None:
        self.assertEqual(pdf_to_md._sanitize_filename_segment("C# Intro & Design"), "C Sharp Intro & Design")
        self.assertEqual(pdf_to_md._sanitize_filename_segment("C++ Pointers"), "C++ Pointers")
        self.assertEqual(
            pdf_to_md._sanitize_filename_segment("برنامه‌نویسی\u200Cسی"),
            "برنامه‌نویسی\u200Cسی",
        )
        for reserved, expected in (
            ("con", "_con"),
            ("PRN.notes", "_PRN.notes"),
            ("AUX   ", "_AUX"),
            ("com¹.guide", "_com¹.guide"),
            ("LPT².1", "_LPT².1"),
            ("COM³", "_COM³"),
        ):
            self.assertEqual(pdf_to_md._sanitize_filename_segment(reserved), expected)
        self.assertEqual(pdf_to_md._sanitize_filename_segment("#^[|]"), "Untitled")
        self.assertEqual(pdf_to_md._sanitize_filename_segment("... \u200E\u200F ..."), "Untitled")

        long_persian = "برنامه‌نویسی\u200Cسی " * 30 + "فصل"
        capped = pdf_to_md._sanitize_filename_segment(long_persian)
        filename_bytes = f"{capped}.md".encode("utf-8")
        self.assertLessEqual(len(filename_bytes), 180)
        self.assertTrue(filename_bytes.decode("utf-8").endswith(".md"))
        self.assertFalse(capped.endswith((".", " ")))

        seen_prefixes: list[str] = []
        orig_mkstemp = pdf_to_md.tempfile.mkstemp

        def spy_mkstemp(*args, **kwargs):
            seen_prefixes.append(str(kwargs.get("prefix", "")))
            return orig_mkstemp(*args, **kwargs)

        with mock.patch.object(pdf_to_md.tempfile, "mkstemp", side_effect=spy_mkstemp):
            pdf_to_md.atomic_write_text(self.output_dir / "temp-prefix-check.md", "ok\n")
        self.assertEqual(seen_prefixes, [".ocr-"])

    def test_part3_batch_collision_reservation_and_no_source_rename(self) -> None:
        pdf_hash = self.attachments / "C#.pdf"
        pdf_word = self.attachments / "C Sharp.pdf"
        pdf_b1 = self.attachments / "Notes [1].pdf"
        pdf_b2 = self.attachments / "Notes #1.pdf"
        for p in (pdf_hash, pdf_word, pdf_b1, pdf_b2):
            p.write_bytes(b"%PDF-1.4\n")

        client = _RecordingClient(lambda **_kw: "[[PAGE:1]]\nExtract")
        mods = _install_fake_modules(
            {
                "C#.pdf": 1,
                "C Sharp.pdf": 1,
                "Notes [1].pdf": 1,
                "Notes #1.pdf": 1,
            },
            fake_client=client,
        )
        code, _out, err = self._run_main(
            [str(self.attachments)],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods,
        )
        self.assertEqual(code, 0, msg=err)

        # Source PDFs are never renamed
        for p in (pdf_hash, pdf_word, pdf_b1, pdf_b2):
            self.assertTrue(p.is_file())

        md_files = sorted(self.output_dir.glob("*.md"))
        self.assertEqual(len(md_files), 4)
        sources = {
            pdf_to_md.parse_frontmatter(md.read_text(encoding="utf-8"))[0]["source_pdf"]
            for md in md_files
        }
        self.assertEqual(
            sources,
            {
                r"[[90 Attachments/PDFs/C\#.pdf]]",
                "[[90 Attachments/PDFs/C Sharp.pdf]]",
                r"[[90 Attachments/PDFs/Notes \[1\].pdf]]",
                r"[[90 Attachments/PDFs/Notes \#1.pdf]]",
            },
        )

    def test_part3_multiline_yaml_and_arbitrary_user_metadata_preservation(self) -> None:
        pdf_path = self.attachments / "yaml-preserve.pdf"
        pdf_path.write_bytes(b"%PDF-1.4\n")
        pdf_sha = pdf_to_md.compute_file_sha256(pdf_path)
        dest = self.output_dir / "yaml-preserve.md"

        dest.write_text(
            "---\n"
            "type: pdf-extract\n"
            'source_pdf: "[[90 Attachments/PDFs/yaml-preserve.pdf]]"\n'
            f'source_sha256: "{pdf_sha}"\n'
            "total_pages: 2\n"
            "extracted_pages: 1\n"
            "status: partial\n"
            'model: "gemini-2.5-flash"\n'
            "date: 2026-12-10\n"
            'date_shamsi: "1405-09-19"\n'
            "aliases:\n"
            "  [\n"
            '  "جزوه",\n'
            '  "Handout 1"\n'
            "  ]\n"
            "tags: [\n"
            '  "exam",\n'
            '  "important"\n'
            "]\n"
            "related:\n"
            '  - "[[T4 - Physics]]"\n'
            "rating: 5\n"
            "custom_note: keep me verbatim\n"
            "---\n\n"
            "# yaml-preserve\n\n"
            "Source PDF: [[90 Attachments/PDFs/yaml-preserve.pdf]]\n\n"
            "## [[90 Attachments/PDFs/yaml-preserve.pdf#page=1|صفحه 1]]\n\nصفحه ۱\n",
            encoding="utf-8",
            newline="\n",
        )

        client = _RecordingClient(lambda **_kw: "[[PAGE:2]]\nصفحه ۲")
        mods = _install_fake_modules({"yaml-preserve.pdf": 2}, fake_client=client)
        code, _out, err = self._run_main(
            [str(pdf_path), "--chunk-size", "1"],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods,
        )
        self.assertEqual(code, 0, msg=err)

        final_text = dest.read_text(encoding="utf-8")
        meta, _blocks, lists, _body = pdf_to_md.parse_frontmatter_document(final_text, strict=True)
        self.assertEqual(lists["aliases"], ["جزوه", "Handout 1"])
        self.assertEqual(lists["tags"], ["exam", "important"])
        self.assertEqual(lists["related"], ["[[T4 - Physics]]"])
        self.assertNotIn('["["]', final_text)
        self.assertEqual(meta["rating"], "5")
        self.assertEqual(meta["custom_note"], "keep me verbatim")

        # Invalid YAML structures raise InvalidFrontmatterError
        for bad_doc in (
            "---\ntype: pdf-extract\n",
            "---\n\ttags: [exam]\n---\n",
            "---\ntags: [\n  'exam'\n---\n",
            '---\ntitle: "unclosed\n---\n',
        ):
            with self.assertRaises(pdf_to_md.InvalidFrontmatterError):
                pdf_to_md.parse_frontmatter_document(bad_doc, strict=True)

    def test_part3_concurrent_frontmatter_edit_preserved_vs_body_edit_aborted(self) -> None:
        # Case A: external frontmatter edit between chunks is preserved
        pdf_a = self.attachments / "live-fm.pdf"
        pdf_a.write_bytes(b"%PDF-1.4\n")
        dest_a = self.output_dir / "live-fm.md"
        seen_a = [0]

        def handler_a(**_kw):
            seen_a[0] += 1
            if seen_a[0] == 1:
                return "[[PAGE:1]]\nPage 1 text"
            text_now = dest_a.read_text(encoding="utf-8")
            updated = text_now.replace(
                "related: []",
                'related:\n  - "[[Added During Run]]"\naliases:\n  - "New Alias"',
            )
            dest_a.write_text(updated, encoding="utf-8", newline="\n")
            return "[[PAGE:2]]\nPage 2 text"

        client_a = _RecordingClient(handler_a)
        mods_a = _install_fake_modules({"live-fm.pdf": 2}, fake_client=client_a)
        code_a, _out_a, err_a = self._run_main(
            [str(pdf_a), "--chunk-size", "1"],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods_a,
        )
        self.assertEqual(code_a, 0, msg=err_a)
        final_a = dest_a.read_text(encoding="utf-8")
        _meta_a, _blocks_a, lists_a, _body_a = pdf_to_md.parse_frontmatter_document(final_a, strict=True)
        self.assertEqual(lists_a["related"], ["[[Added During Run]]"])
        self.assertEqual(lists_a["aliases"], ["New Alias"])
        self.assertIn("Page 1 text", final_a)
        self.assertIn("Page 2 text", final_a)

        # Case B: external body edit between chunks aborts cleanly without overwriting user edit
        pdf_b = self.attachments / "live-body.pdf"
        pdf_b.write_bytes(b"%PDF-1.4\n")
        dest_b = self.output_dir / "live-body.md"
        seen_b = [0]

        def handler_b(**_kw):
            seen_b[0] += 1
            if seen_b[0] == 1:
                return "[[PAGE:1]]\nPage 1 text"
            dest_b.write_text(
                dest_b.read_text(encoding="utf-8") + "\nUSER EDITED BODY\n",
                encoding="utf-8",
                newline="\n",
            )
            return "[[PAGE:2]]\nPage 2 text"

        client_b = _RecordingClient(handler_b)
        mods_b = _install_fake_modules({"live-body.pdf": 2}, fake_client=client_b)
        code_b, _out_b, err_b = self._run_main(
            [str(pdf_b), "--chunk-size", "1"],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods_b,
        )
        self.assertNotEqual(code_b, 0)
        self.assertIn("changed externally", err_b)
        preserved_b = dest_b.read_text(encoding="utf-8")
        self.assertIn("USER EDITED BODY", preserved_b)
        self.assertNotIn("Page 2 text", preserved_b)

        # Case C: external deletion between chunks aborts cleanly
        pdf_c = self.attachments / "live-delete.pdf"
        pdf_c.write_bytes(b"%PDF-1.4\n")
        dest_c = self.output_dir / "live-delete.md"
        seen_c = [0]

        def handler_c(**_kw):
            seen_c[0] += 1
            if seen_c[0] == 1:
                return "[[PAGE:1]]\nPage 1 text"
            dest_c.unlink()
            return "[[PAGE:2]]\nPage 2 text"

        client_c = _RecordingClient(handler_c)
        mods_c = _install_fake_modules({"live-delete.pdf": 2}, fake_client=client_c)
        code_c, _out_c, err_c = self._run_main(
            [str(pdf_c), "--chunk-size", "1"],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods_c,
        )
        self.assertNotEqual(code_c, 0)
        self.assertIn("deleted externally", err_c)
        self.assertFalse(dest_c.exists())

    def test_part3_force_ownership_guard_clean_replace_and_midrun_preservation(self) -> None:
        # Non-pdf-extract note must never be overwritten even with --force
        unrelated_pdf = self.attachments / "unrelated.pdf"
        unrelated_pdf.write_bytes(b"%PDF-1.4\n")
        unrelated_dest = self.output_dir / "unrelated.md"
        unrelated_orig = "---\ntype: source\nsource_type: book\ntags: []\n---\n\n# My Source Note\n"
        unrelated_dest.write_text(unrelated_orig, encoding="utf-8", newline="\n")

        client1 = _RecordingClient(lambda **_kw: "[[PAGE:1]]\nShould not write")
        mods1 = _install_fake_modules({"unrelated.pdf": 1}, fake_client=client1)
        code1, _out1, err1 = self._run_main(
            [str(unrelated_pdf), "--force"],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods1,
        )
        self.assertNotEqual(code1, 0)
        self.assertIn("not a pdf-extract owned by", err1)
        self.assertEqual(unrelated_dest.read_text(encoding="utf-8"), unrelated_orig)
        self.assertEqual(len(client1.inline_calls), 0)

        # pdf-extract owned by another PDF is never overwritten; verify_target_ownership refuses it
        # and batch extraction allocates a disambiguated path leaving the other owner's file intact.
        other_pdf = self.attachments / "other-owner.pdf"
        other_pdf.write_bytes(b"%PDF-1.4\n")
        other_dest = self.output_dir / "other-owner.md"
        other_orig = (
            "---\n"
            "type: pdf-extract\n"
            'source_pdf: "[[90 Attachments/PDFs/someone-else.pdf]]"\n'
            "---\n\n# Someone Else\n"
        )
        other_dest.write_text(other_orig, encoding="utf-8", newline="\n")
        with self.assertRaisesRegex(RuntimeError, "not a pdf-extract owned by"):
            pdf_to_md.verify_target_ownership(other_dest, "[[90 Attachments/PDFs/other-owner.pdf]]")

        mods2 = _install_fake_modules({"other-owner.pdf": 1}, fake_client=client1)
        code2, _out2, err2 = self._run_main(
            [str(other_pdf), "--force"],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods2,
        )
        self.assertEqual(code2, 0, msg=err2)
        self.assertEqual(other_dest.read_text(encoding="utf-8"), other_orig)

        # Existing complete extract is preserved verbatim if --force fails mid-run, then cleanly replaced on retry
        complete_pdf = self.attachments / "complete-doc.pdf"
        complete_pdf.write_bytes(b"%PDF-1.4\n")
        complete_sha = pdf_to_md.compute_file_sha256(complete_pdf)
        complete_dest = self.output_dir / "complete-doc.md"
        prior_doc = (
            "---\n"
            "type: pdf-extract\n"
            'source_pdf: "[[90 Attachments/PDFs/complete-doc.pdf]]"\n'
            f'source_sha256: "{complete_sha}"\n'
            "total_pages: 2\n"
            "extracted_pages: 2\n"
            "status: complete\n"
            'model: "gemini-2.5-flash"\n'
            "date: 2026-12-10\n"
            'date_shamsi: "1405-09-19"\n'
            "related: []\n"
            "---\n\n"
            "# complete-doc\n\n"
            "Source PDF: [[90 Attachments/PDFs/complete-doc.pdf]]\n\n"
            "## [[90 Attachments/PDFs/complete-doc.pdf#page=1|صفحه 1]]\n\nOLD COMPLETE PAGE 1\n"
        )
        complete_dest.write_text(prior_doc, encoding="utf-8", newline="\n")

        call_num = [0]

        def fail_chunk2(**_kw):
            call_num[0] += 1
            if call_num[0] == 1:
                return "[[PAGE:1]]\nNEW PARTIAL PAGE 1"
            raise ValueError("HTTP 400 simulated terminal failure")

        client_fail = _RecordingClient(fail_chunk2)
        mods_fail = _install_fake_modules({"complete-doc.pdf": 2}, fake_client=client_fail)
        code_f, _out_f, _err_f = self._run_main(
            [str(complete_pdf), "--chunk-size", "1", "--force"],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods_fail,
        )
        self.assertNotEqual(code_f, 0)
        self.assertEqual(complete_dest.read_text(encoding="utf-8"), prior_doc)
        self.assertEqual(list(self.output_dir.glob("*.tmp")), [])

        ok_num = [0]

        def ok_two_chunks(**_kw):
            ok_num[0] += 1
            return f"[[PAGE:{ok_num[0]}]]\nFRESH PAGE {ok_num[0]}"

        client_ok = _RecordingClient(ok_two_chunks)
        mods_ok = _install_fake_modules({"complete-doc.pdf": 2}, fake_client=client_ok)
        code_ok, _out_ok, err_ok = self._run_main(
            [str(complete_pdf), "--chunk-size", "1", "--force"],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods_ok,
        )
        self.assertEqual(code_ok, 0, msg=err_ok)
        final_doc = complete_dest.read_text(encoding="utf-8")
        self.assertIn("FRESH PAGE 1", final_doc)
        self.assertIn("FRESH PAGE 2", final_doc)
        self.assertNotIn("OLD COMPLETE PAGE 1", final_doc)
        self.assertEqual(list(self.output_dir.glob("*.tmp")), [])

    def test_part3_source_sha256_total_pages_and_legacy_missing_sha(self) -> None:
        pdf_path = self.attachments / "sha-check.pdf"
        pdf_path.write_bytes(b"%PDF-1.4\nv1")
        dest = self.output_dir / "sha-check.md"

        client1 = _RecordingClient(lambda **_kw: "[[PAGE:1]]\nV1 P1\n[[PAGE:2]]\nV1 P2")
        mods1 = _install_fake_modules({"sha-check.pdf": 2}, fake_client=client1)
        code1, _out1, err1 = self._run_main(
            [str(pdf_path)],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods1,
        )
        self.assertEqual(code1, 0, msg=err1)
        meta1, _ = pdf_to_md.read_existing_extract(dest)
        self.assertEqual(meta1["source_sha256"], pdf_to_md.compute_file_sha256(pdf_path))

        # Mutate PDF bytes with same page count -> refuses without --force
        pdf_path.write_bytes(b"%PDF-1.4\nv2-modified")
        client2 = _RecordingClient(lambda **_kw: "[[PAGE:1]]\nV2 P1\n[[PAGE:2]]\nV2 P2")
        mods2 = _install_fake_modules({"sha-check.pdf": 2}, fake_client=client2)
        code2, _out2, err2 = self._run_main(
            [str(pdf_path)],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods2,
        )
        self.assertNotEqual(code2, 0)
        self.assertIn("source_sha256 mismatch", err2)
        self.assertEqual(len(client2.inline_calls), 0)

        # --force refreshes source_sha256 and content
        code3, _out3, err3 = self._run_main(
            [str(pdf_path), "--force"],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods2,
        )
        self.assertEqual(code3, 0, msg=err3)
        meta3, _ = pdf_to_md.read_existing_extract(dest)
        self.assertEqual(meta3["source_sha256"], pdf_to_md.compute_file_sha256(pdf_path))

        # total_pages mismatch rejects resume/skip without --force
        dest.write_text(
            dest.read_text(encoding="utf-8").replace("total_pages: 2", "total_pages: 5"),
            encoding="utf-8",
            newline="\n",
        )
        code4, _out4, err4 = self._run_main(
            [str(pdf_path)],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods2,
        )
        self.assertNotEqual(code4, 0)
        self.assertIn("page count changed", err4)

        # Legacy partial extract missing source_sha256 is refused unless --force is passed
        legacy_pdf = self.attachments / "legacy.pdf"
        legacy_pdf.write_bytes(b"%PDF-1.4\nlegacy")
        legacy_dest = self.output_dir / "legacy.md"
        legacy_dest.write_text(
            "---\n"
            "type: pdf-extract\n"
            'source_pdf: "[[90 Attachments/PDFs/legacy.pdf]]"\n'
            "total_pages: 3\n"
            "extracted_pages: 1\n"
            "status: partial\n"
            "related: []\n"
            "---\n\n# legacy\n",
            encoding="utf-8",
            newline="\n",
        )
        mods3 = _install_fake_modules({"legacy.pdf": 3}, fake_client=client2)
        code5, _out5, err5 = self._run_main(
            [str(legacy_pdf)],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods3,
        )
        self.assertNotEqual(code5, 0)
        self.assertIn("source_sha256", err5)

    def test_part3_truncation_length_max_tokens_and_page_marker_validation(self) -> None:
        # OpenAI finish_reason == "length" rejected cleanly
        raw_truncated = json.dumps(
            {"choices": [{"finish_reason": "length", "message": {"content": "[[PAGE:1]]\ncut off"}}]}
        )
        with self.assertRaisesRegex(pdf_to_md.OpenAIResponseError, "finish_reason=length"):
            pdf_to_md.parse_openai_response_text(raw_truncated, "book.pdf", 1, 2)

        # Gemini finish_reason == MAX_TOKENS rejected cleanly via _run_main
        class TruncatedGeminiClient(_RecordingClient):
            def generate_content(self, *, model: str, contents: list):
                return py_types.SimpleNamespace(
                    text="[[PAGE:1]]\npartial output",
                    candidates=[
                        py_types.SimpleNamespace(
                            finish_reason=py_types.SimpleNamespace(name="MAX_TOKENS")
                        )
                    ],
                )

        trunc_pdf = self.attachments / "truncated.pdf"
        trunc_pdf.write_bytes(b"%PDF-1.4\n")
        mods_t = _install_fake_modules({"truncated.pdf": 1}, fake_client=TruncatedGeminiClient(lambda **_kw: ""))
        code_t, _out_t, err_t = self._run_main(
            [str(trunc_pdf)],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods_t,
        )
        self.assertNotEqual(code_t, 0)
        self.assertIn("MAX_TOKENS", err_t)
        self.assertFalse((self.output_dir / "truncated.md").exists())

        # Missing, duplicate, and out-of-order page markers rejected cleanly
        for bad_output in (
            "[[PAGE:1]]\nOnly page 1",
            "[[PAGE:1]]\nFirst\n[[PAGE:1]]\nDuplicate",
            "[[PAGE:2]]\nOut of order\n[[PAGE:1]]\nFirst",
        ):
            with self.assertRaises(pdf_to_md.ChunkValidationError):
                pdf_to_md.format_chunk_markdown(bad_output, "90 Attachments/PDFs/a.pdf", 1, 2)

        # Whitespace-tolerant + Persian-digit markers & 1..k relative offset on chunk 3..4 succeed
        formatted = pdf_to_md.format_chunk_markdown(
            "## **[[ page : ۱ ]]**\nمتن سه\n\n[[  Page : ۲  ]]\nمتن چهار",
            "90 Attachments/PDFs/a.pdf",
            3,
            4,
        )
        self.assertIn("## [[90 Attachments/PDFs/a.pdf#page=3|صفحه 3]]", formatted)
        self.assertIn("## [[90 Attachments/PDFs/a.pdf#page=4|صفحه 4]]", formatted)

    def test_part3_strict_api_key_isolation(self) -> None:
        pdf_path = self.attachments / "keys.pdf"
        pdf_path.write_bytes(b"%PDF-1.4\n")
        fake_mods = _install_fake_modules({"keys.pdf": 1}, fake_client=_RecordingClient(lambda **_kw: ""))

        # OpenRouter ignores OPENAI_API_KEY when OPENROUTER_API_KEY is missing
        with mock.patch.object(pdf_to_md.urllib.request, "urlopen") as urlopen_mock:
            code_or_fail, _out, err_or_fail = self._run_main(
                [str(pdf_path), "--provider", "openai", "--base-url", "https://openrouter.ai/api/v1"],
                env={"OPENAI_API_KEY": "sk-openai-only", "PDF_API_KEY": "sk-pdf-only"},
                modules=fake_mods,
            )
        self.assertNotEqual(code_or_fail, 0)
        self.assertIn("OPENROUTER_API_KEY", err_or_fail)
        urlopen_mock.assert_not_called()

        # OpenRouter uses OPENROUTER_API_KEY even when OPENAI_API_KEY is also set
        seen_auth: list[str] = []

        def fake_urlopen(req, timeout=0):
            hdrs = {k.lower(): v for k, v in req.header_items()}
            seen_auth.append(hdrs["authorization"])
            return _FakeHTTPResponse(
                {"choices": [{"finish_reason": "stop", "message": {"content": "[[PAGE:1]]\nOK"}}]}
            )

        with mock.patch.object(pdf_to_md.urllib.request, "urlopen", side_effect=fake_urlopen):
            code_or_ok, _out, err_or_ok = self._run_main(
                [str(pdf_path), "--base-url", "https://openrouter.ai/api/v1"],
                env={"OPENAI_API_KEY": "sk-openai", "OPENROUTER_API_KEY": "sk-openrouter"},
                modules=fake_mods,
            )
        self.assertEqual(code_or_ok, 0, msg=err_or_ok)
        self.assertEqual(seen_auth, ["Bearer sk-openrouter"])

        # Clean extract from OpenRouter test so subsequent key checks don't hit [skip]
        (self.output_dir / "keys.md").unlink()

        # api.openai.com requires OPENAI_API_KEY strictly (ignores OPENROUTER_API_KEY / PDF_API_KEY)
        code_oa_fail, _out, err_oa_fail = self._run_main(
            [str(pdf_path), "--base-url", "https://api.openai.com/v1"],
            env={"OPENROUTER_API_KEY": "sk-or", "PDF_API_KEY": "sk-pdf"},
            modules=fake_mods,
        )
        self.assertNotEqual(code_oa_fail, 0)
        self.assertIn("OPENAI_API_KEY", err_oa_fail)

        # Custom gateway requires PDF_API_KEY strictly (ignores OPENAI_API_KEY / GEMINI_API_KEY)
        code_gw_fail, _out, err_gw_fail = self._run_main(
            [str(pdf_path), "--base-url", "https://gateway.example.ir/v1"],
            env={"OPENAI_API_KEY": "sk-openai", "GEMINI_API_KEY": "sk-gem"},
            modules=fake_mods,
        )
        self.assertNotEqual(code_gw_fail, 0)
        self.assertIn("PDF_API_KEY", err_gw_fail)

        # Gemini requires GEMINI_API_KEY strictly
        code_gem_fail, _out, err_gem_fail = self._run_main(
            [str(pdf_path), "--provider", "gemini"],
            env={"OPENAI_API_KEY": "sk-openai", "PDF_API_KEY": "sk-pdf"},
            modules=fake_mods,
        )
        self.assertNotEqual(code_gem_fail, 0)
        self.assertIn("GEMINI_API_KEY", err_gem_fail)

    def test_cross_origin_redirect_blocking_and_unredirected_credentials(self) -> None:
        req = pdf_to_md.build_authenticated_request(
            "https://api.example.com/v1/chat/completions",
            data=b"{}",
            headers={"Content-Type": "application/json"},
            credential_headers={"Authorization": "Bearer sec", "x-goog-api-key": "goog-sec"},
        )
        self.assertNotIn("Authorization", req.headers)
        self.assertNotIn("x-goog-api-key", req.headers)
        self.assertNotIn("X-goog-api-key", req.headers)
        self.assertEqual(req.get_header("Authorization"), "Bearer sec")
        self.assertEqual(req.get_header("X-goog-api-key"), "goog-sec")
        self.assertEqual(req.unredirected_hdrs["Authorization"], "Bearer sec")
        self.assertEqual(req.unredirected_hdrs["X-goog-api-key"], "goog-sec")

        received_target_headers: list[dict[str, str]] = []
        redirect_status_holder = [302]

        class TargetHandler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                received_target_headers.append({k.lower(): v for k, v in self.headers.items()})
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(b'{"choices":[{"message":{"content":"[[PAGE:1]]\\nTarget"}}]}')

            def do_POST(self):
                self.do_GET()

            def log_message(self, *_args):
                return

        class RedirectHandler(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0") or 0)
                if length:
                    self.rfile.read(length)
                self.send_response(redirect_status_holder[0])
                self.send_header("Location", f"http://127.0.0.1:{target_port}/leak")
                self.end_headers()

            def do_GET(self):
                self.do_POST()

            def log_message(self, *_args):
                return

        target_server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), TargetHandler)
        target_port = target_server.server_address[1]
        redirect_server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), RedirectHandler)
        redirect_port = redirect_server.server_address[1]
        t_target = threading.Thread(target=target_server.serve_forever, daemon=True)
        t_redirect = threading.Thread(target=redirect_server.serve_forever, daemon=True)
        t_target.start()
        t_redirect.start()
        try:
            pdf_path = self.attachments / "redir.pdf"
            pdf_path.write_bytes(b"%PDF-1.4\n")
            for status in (301, 302, 303, 307, 308):
                redirect_status_holder[0] = status
                # 1) Direct opener test for both Authorization and x-goog-api-key across 301/302/303/307/308
                opener = urllib.request.build_opener(pdf_to_md._SameOriginAuthRedirectHandler())
                for cred_hdr in (
                    {"Authorization": "Bearer secret-token"},
                    {"x-goog-api-key": "goog-secret-token"},
                ):
                    r = pdf_to_md.build_authenticated_request(
                        f"http://127.0.0.1:{redirect_port}/v1/chat/completions",
                        data=b"{}",
                        credential_headers=cred_hdr,
                        method="GET" if status in (307, 308) else "POST",
                    )
                    with self.assertRaises(urllib.error.HTTPError) as ctx:
                        opener.open(r, timeout=5)
                    self.assertEqual(ctx.exception.code, status)
                    self.assertIn("cross-origin", str(ctx.exception.reason).lower())
                    ctx.exception.close()

            # 2) extract_chunk_with_openai blocks cross-origin 302 redirect and never hits target host
            redirect_status_holder[0] = 302
            with self.assertRaises(pdf_to_md.OpenAIHTTPError) as oai_ctx:
                pdf_to_md.extract_chunk_with_openai(
                    endpoint_url=f"http://127.0.0.1:{redirect_port}/v1/chat/completions",
                    api_key="super-secret-key",
                    pdf_path=pdf_path,
                    chunk_bytes=b"%PDF-FAKE",
                    start_page=1,
                    end_page=1,
                    total_pages=1,
                    model="m",
                    max_retries=0,
                )
            self.assertEqual(oai_ctx.exception.status_code, 302)
            self.assertIn("cross-origin", str(oai_ctx.exception).lower())
            self.assertEqual(received_target_headers, [])

            # 3) Same-origin redirect strips unredirected credentials on redirected hop
            same_origin_hops: list[dict[str, str]] = []

            class SameOriginHandler(http.server.BaseHTTPRequestHandler):
                def do_POST(self):
                    length = int(self.headers.get("Content-Length", "0") or 0)
                    if length:
                        self.rfile.read(length)
                    self.send_response(302)
                    self.send_header("Location", "/final")
                    self.end_headers()

                def do_GET(self):
                    same_origin_hops.append({k.lower(): v for k, v in self.headers.items()})
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.end_headers()
                    self.wfile.write(b'{"choices":[{"message":{"content":"[[PAGE:1]]\\nSameOriginOK"}}]}')

                def log_message(self, *_args):
                    return

            same_server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), SameOriginHandler)
            same_port = same_server.server_address[1]
            t_same = threading.Thread(target=same_server.serve_forever, daemon=True)
            t_same.start()
            try:
                txt = pdf_to_md.extract_chunk_with_openai(
                    endpoint_url=f"http://127.0.0.1:{same_port}/v1/chat/completions",
                    api_key="same-origin-secret",
                    pdf_path=pdf_path,
                    chunk_bytes=b"%PDF-FAKE",
                    start_page=1,
                    end_page=1,
                    total_pages=1,
                    model="m",
                    max_retries=0,
                )
                self.assertIn("SameOriginOK", txt)
                self.assertEqual(len(same_origin_hops), 1)
                self.assertNotIn("authorization", same_origin_hops[0])
            finally:
                same_server.shutdown()
                same_server.server_close()
        finally:
            redirect_server.shutdown()
            redirect_server.server_close()
            target_server.shutdown()
            target_server.server_close()

    def test_strict_frontmatter_rejects_duplicate_keys_and_malformed_flow_structures(self) -> None:
        dup_doc = (
            "---\n"
            "type: source\n"
            "type: pdf-extract\n"
            'source_pdf: "[[90 Attachments/PDFs/a.pdf]]"\n'
            "---\n\nBody\n"
        )
        unclosed_map = "---\ntype: pdf-extract\nextra: {invalid: yaml\n---\n"
        malformed_map = "---\ntype: pdf-extract\nextra: {invalid}\n---\n"
        unclosed_seq = "---\ntype: pdf-extract\ntags: [a, b\n---\n"
        mismatched = "---\ntype: pdf-extract\nextra: {a: [1}\n---\n"

        for bad in (dup_doc, unclosed_map, malformed_map, unclosed_seq, mismatched):
            with self.assertRaises(pdf_to_md.InvalidFrontmatterError):
                pdf_to_md.parse_frontmatter_document(bad, strict=True)

        bad_dest = self.output_dir / "dup-type.md"
        bad_dest.write_text(dup_doc, encoding="utf-8", newline="\n")
        with self.assertRaises(pdf_to_md.InvalidFrontmatterError):
            pdf_to_md.verify_target_ownership(bad_dest, "[[90 Attachments/PDFs/a.pdf]]")

        pdf_path = self.attachments / "dup-type.pdf"
        pdf_path.write_bytes(b"%PDF-1.4\n")
        mods = _install_fake_modules({"dup-type.pdf": 1}, fake_client=_RecordingClient(lambda **_kw: ""))
        code, _out, err = self._run_main(
            [str(pdf_path), "--force"],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods,
        )
        self.assertNotEqual(code, 0)
        self.assertIn("Duplicate top-level YAML key", err)
        self.assertEqual(bad_dest.read_text(encoding="utf-8"), dup_doc)

    def test_standalone_page_markers_ignore_inline_code_and_fenced_blocks(self) -> None:
        # Inline code span [[PAGE:2]] and prose mention must NOT be recognized as page 2
        with self.assertRaises(pdf_to_md.ChunkValidationError):
            pdf_to_md.format_chunk_markdown(
                "[[PAGE:1]]\nUse `[[PAGE:2]]` inline or mention [[PAGE:2]] in prose.",
                "90 Attachments/PDFs/a.pdf",
                1,
                2,
            )

        # Markers inside ``` and ~~~ code fences must NOT match, while real standalone marker outside DOES match
        raw = (
            "[[PAGE:1]]\n"
            "Example backtick fence:\n"
            "```markdown\n"
            "[[PAGE:2]]\n"
            "```\n"
            "Example tilde fence:\n"
            "~~~\n"
            "[[PAGE:2]]\n"
            "~~~\n"
            "[[PAGE:2]]\n"
            "Real page two content."
        )
        formatted = pdf_to_md.format_chunk_markdown(raw, "90 Attachments/PDFs/a.pdf", 1, 2)
        self.assertEqual(formatted.count("## [[90 Attachments/PDFs/a.pdf#page=2|صفحه 2]]"), 1)
        self.assertIn("```markdown\n[[PAGE:2]]\n```", formatted)
        self.assertIn("~~~\n[[PAGE:2]]\n~~~", formatted)

    def test_resume_rejects_missing_or_out_of_order_persisted_pages(self) -> None:
        pdf_path = self.attachments / "gap-resume.pdf"
        pdf_path.write_bytes(b"%PDF-1.4\n")
        sha = pdf_to_md.compute_file_sha256(pdf_path)
        dest = self.output_dir / "gap-resume.md"

        bad_bodies = [
            # Missing page 2 (only 1 and 3)
            "## [[90 Attachments/PDFs/gap-resume.pdf#page=1|صفحه 1]]\n\nP1\n\n## [[90 Attachments/PDFs/gap-resume.pdf#page=3|صفحه 3]]\n\nP3\n",
            # Out of order (2 then 1)
            "## [[90 Attachments/PDFs/gap-resume.pdf#page=2|صفحه 2]]\n\nP2\n\n## [[90 Attachments/PDFs/gap-resume.pdf#page=1|صفحه 1]]\n\nP1\n",
            # Page 2 inside fenced code block only
            "## [[90 Attachments/PDFs/gap-resume.pdf#page=1|صفحه 1]]\n\n```md\n## [[90 Attachments/PDFs/gap-resume.pdf#page=2|صفحه 2]]\n```\n",
        ]
        called = False

        def handle(**_kw):
            nonlocal called
            called = True
            return "[[PAGE:3]]\nP3"

        mods = _install_fake_modules({"gap-resume.pdf": 4}, fake_client=_RecordingClient(handle))
        for body_snippet in bad_bodies:
            dest.write_text(
                "---\n"
                "type: pdf-extract\n"
                'source_pdf: "[[90 Attachments/PDFs/gap-resume.pdf]]"\n'
                f'source_sha256: "{sha}"\n'
                "total_pages: 4\n"
                "extracted_pages: 2\n"
                "status: partial\n"
                "related: []\n"
                "---\n\n"
                "# gap-resume\n\n"
                f"{body_snippet}",
                encoding="utf-8",
                newline="\n",
            )
            code, _out, err = self._run_main(
                [str(pdf_path)],
                env={"GEMINI_API_KEY": "test-key"},
                modules=mods,
            )
            self.assertNotEqual(code, 0)
            self.assertIn("page coverage mismatch", err.lower())
            self.assertFalse(called)

    def test_external_pdf_source_path_sha256_isolation_and_legacy_extract_detection(self) -> None:
        ext1_dir = self.root / "external_one"
        ext2_dir = self.root / "external_two"
        ext1_dir.mkdir(parents=True, exist_ok=True)
        ext2_dir.mkdir(parents=True, exist_ok=True)
        ext1_pdf = ext1_dir / "Book.pdf"
        ext2_pdf = ext2_dir / "Book.pdf"
        ext1_pdf.write_bytes(b"%PDF-1.4\next1")
        ext2_pdf.write_bytes(b"%PDF-1.4\next2")

        client1 = _RecordingClient(lambda **_kw: "[[PAGE:1]]\nExternal One")
        mods = _install_fake_modules({"Book.pdf": 1}, fake_client=client1)
        code1, _out1, err1 = self._run_main(
            [str(ext1_pdf)],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods,
        )
        self.assertEqual(code1, 0, msg=err1)
        out1_path = self.output_dir / "Book.md"
        self.assertTrue(out1_path.is_file())
        meta1, _ = pdf_to_md.read_existing_extract(out1_path)
        self.assertEqual(meta1["source_path_sha256"], pdf_to_md.compute_external_path_sha256(ext1_pdf))

        # Second external Book.pdf with --force must NOT overwrite ext1's Book.md
        client2 = _RecordingClient(lambda **_kw: "[[PAGE:1]]\nExternal Two")
        mods2 = _install_fake_modules({"Book.pdf": 1}, fake_client=client2)
        code2, _out2, err2 = self._run_main(
            [str(ext2_pdf), "--force"],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods2,
        )
        self.assertEqual(code2, 0, msg=err2)
        self.assertIn("External One", out1_path.read_text(encoding="utf-8"))
        md_files = sorted(self.output_dir.glob("Book*.md"))
        self.assertEqual(len(md_files), 2)
        ext2_out = [p for p in md_files if p != out1_path][0]
        meta2, _ = pdf_to_md.read_existing_extract(ext2_out)
        self.assertEqual(meta2["source_path_sha256"], pdf_to_md.compute_external_path_sha256(ext2_pdf))
        self.assertIn("External Two", ext2_out.read_text(encoding="utf-8"))

        # Legacy pre-sanitizer extracts (C#.md, Notes [1].md) detected instead of creating duplicates
        c_pdf = self.attachments / "C#.pdf"
        n_pdf = self.attachments / "Notes [1].pdf"
        c_pdf.write_bytes(b"%PDF-1.4\ncsharp")
        n_pdf.write_bytes(b"%PDF-1.4\nnotes")
        legacy_c = self.output_dir / "C#.md"
        legacy_n = self.output_dir / "Notes [1].md"
        legacy_c.write_text(
            "---\n"
            "type: pdf-extract\n"
            f'source_pdf: {json.dumps(pdf_to_md.source_wikilink(c_pdf), ensure_ascii=False)}\n'
            f'source_sha256: "{pdf_to_md.compute_file_sha256(c_pdf)}"\n'
            "total_pages: 1\n"
            "extracted_pages: 1\n"
            "status: complete\n"
            "related: []\n"
            "---\n\n# C#\n\n## [[90 Attachments/PDFs/C\\#.pdf#page=1|صفحه 1]]\n\nLegacy C#\n",
            encoding="utf-8",
            newline="\n",
        )
        legacy_n.write_text(
            "---\n"
            "type: pdf-extract\n"
            'source_pdf: "[[90 Attachments/PDFs/Notes [1].pdf]]"\n'
            f'source_sha256: "{pdf_to_md.compute_file_sha256(n_pdf)}"\n'
            "total_pages: 1\n"
            "extracted_pages: 1\n"
            "status: complete\n"
            "related: []\n"
            "---\n\n# Notes [1]\n\n## [[90 Attachments/PDFs/Notes [1].pdf#page=1|صفحه 1]]\n\nLegacy Notes\n",
            encoding="utf-8",
            newline="\n",
        )

        called_legacy = False

        def should_not_call(**_kw):
            nonlocal called_legacy
            called_legacy = True
            return ""

        mods_leg = _install_fake_modules(
            {"C#.pdf": 1, "Notes [1].pdf": 1},
            fake_client=_RecordingClient(should_not_call),
        )
        code_c, out_c, err_c = self._run_main([str(c_pdf)], env={"GEMINI_API_KEY": "k"}, modules=mods_leg)
        code_n, out_n, err_n = self._run_main([str(n_pdf)], env={"GEMINI_API_KEY": "k"}, modules=mods_leg)
        self.assertEqual(code_c, 0, msg=err_c)
        self.assertEqual(code_n, 0, msg=err_n)
        self.assertFalse(called_legacy)
        self.assertFalse((self.output_dir / "C Sharp.md").exists())
        self.assertFalse((self.output_dir / "Notes 1.md").exists())
        self.assertIn("OUTPUT:50 Library/PDF Extracts/C#.md", out_c.splitlines())
        self.assertIn("OUTPUT:50 Library/PDF Extracts/Notes [1].md", out_n.splitlines())

    def test_single_snapshot_aborts_on_midbatch_queued_pdf_replacement(self) -> None:
        batch_dir = self.attachments / "batch"
        batch_dir.mkdir(parents=True, exist_ok=True)
        pdf_a = batch_dir / "01_first.pdf"
        pdf_b = batch_dir / "02_second.pdf"
        pdf_a.write_bytes(b"%PDF-1.4\nfirst")
        pdf_b.write_bytes(b"%PDF-1.4\nsecond-v1")

        calls: list[str] = []

        def handle(prompt, media, **_kw):
            data_str = media.data.decode("utf-8")
            calls.append(data_str)
            # Mutate queued pdf_b while pdf_a is being extracted
            pdf_b.write_bytes(b"%PDF-1.4\nsecond-v2-REPLACED")
            return "[[PAGE:1]]\nFirst page"

        mods = _install_fake_modules(
            {"01_first.pdf": 1, "02_second.pdf": 1},
            fake_client=_RecordingClient(handle),
        )
        code, _out, err = self._run_main(
            [str(batch_dir)],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods,
        )
        self.assertNotEqual(code, 0)
        self.assertIn("changed on disk", err.lower())
        self.assertEqual(len(calls), 1)
        self.assertTrue((self.output_dir / "batch__01_first.md").is_file())
        self.assertFalse((self.output_dir / "batch__02_second.md").exists())

        # Mid-extraction single-PDF replacement between chunk 1 and chunk 2 aborts without mixing pages
        mid_pdf = self.attachments / "mid-swap.pdf"
        mid_pdf.write_bytes(b"%PDF-1.4\nmid-v1")
        mid_calls: list[str] = []

        def swap_during_chunk1(media, **_kw):
            mid_calls.append(media.data.decode("utf-8"))
            mid_pdf.write_bytes(b"%PDF-1.4\nmid-v2-REPLACED")
            return "[[PAGE:1]]\nChunk 1 from v1"

        mods_mid = _install_fake_modules({"mid-swap.pdf": 2}, fake_client=_RecordingClient(swap_during_chunk1))
        code_mid, _out_mid, err_mid = self._run_main(
            [str(mid_pdf), "--chunk-size", "1"],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods_mid,
        )
        self.assertNotEqual(code_mid, 0)
        self.assertIn("mid-run", err_mid.lower())
        self.assertEqual(len(mid_calls), 1)

    def test_atomic_no_overwrite_new_dest_and_force_deleted_or_edited_guards(self) -> None:
        # 1) Brand-new destination concurrently created before publish -> atomic_create_new_text aborts without overwriting
        pdf_new = self.attachments / "concurrent-new.pdf"
        pdf_new.write_bytes(b"%PDF-1.4\nnew")
        dest_new = self.output_dir / "concurrent-new.md"

        def inject_user_note_during_api(**_kw):
            dest_new.write_text("USER CREATED CONCURRENT NOTE\n", encoding="utf-8", newline="\n")
            return "[[PAGE:1]]\nExtracted"

        mods_new = _install_fake_modules(
            {"concurrent-new.pdf": 1},
            fake_client=_RecordingClient(inject_user_note_during_api),
        )
        code_new, _out_new, err_new = self._run_main(
            [str(pdf_new)],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods_new,
        )
        self.assertNotEqual(code_new, 0)
        self.assertIn("created externally", err_new.lower())
        self.assertEqual(dest_new.read_text(encoding="utf-8"), "USER CREATED CONCURRENT NOTE\n")

        # Also test atomic_create_new_text O_CREAT | O_EXCL fallback when os.link is unsupported
        fallback_dest = self.output_dir / "excl-fallback.md"
        with mock.patch.object(pdf_to_md.os, "link", side_effect=OSError(errno.ENOTSUP, "no link")):
            pdf_to_md.atomic_create_new_text(fallback_dest, "Created via O_EXCL\n")
            self.assertEqual(fallback_dest.read_text(encoding="utf-8"), "Created via O_EXCL\n")
            with self.assertRaises(FileExistsError):
                pdf_to_md.atomic_create_new_text(fallback_dest, "Must not overwrite\n")
            self.assertEqual(fallback_dest.read_text(encoding="utf-8"), "Created via O_EXCL\n")

        # 2) Pre-existing target deleted mid-run under --force must NOT be resurrected
        pdf_del = self.attachments / "force-deleted.pdf"
        pdf_del.write_bytes(b"%PDF-1.4\nfdel")
        dest_del = self.output_dir / "force-deleted.md"
        dest_del.write_text(
            "---\n"
            "type: pdf-extract\n"
            'source_pdf: "[[90 Attachments/PDFs/force-deleted.pdf]]"\n'
            f'source_sha256: "{pdf_to_md.compute_file_sha256(pdf_del)}"\n'
            "total_pages: 1\n"
            "extracted_pages: 1\n"
            "status: complete\n"
            "related: []\n"
            "---\n\n# force-deleted\n",
            encoding="utf-8",
            newline="\n",
        )

        def delete_target_during_force(**_kw):
            dest_del.unlink()
            return "[[PAGE:1]]\nShould not resurrect"

        mods_del = _install_fake_modules(
            {"force-deleted.pdf": 1},
            fake_client=_RecordingClient(delete_target_during_force),
        )
        code_del, _out_del, err_del = self._run_main(
            [str(pdf_del), "--force"],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods_del,
        )
        self.assertNotEqual(code_del, 0)
        self.assertIn("deleted externally", err_del.lower())
        self.assertFalse(dest_del.exists())

        # 3) Concurrent metadata edit under --force aborts instead of silently overwriting
        pdf_meta = self.attachments / "force-meta-edit.pdf"
        pdf_meta.write_bytes(b"%PDF-1.4\nfmeta")
        dest_meta = self.output_dir / "force-meta-edit.md"
        dest_meta.write_text(
            "---\n"
            "type: pdf-extract\n"
            'source_pdf: "[[90 Attachments/PDFs/force-meta-edit.pdf]]"\n'
            f'source_sha256: "{pdf_to_md.compute_file_sha256(pdf_meta)}"\n'
            "total_pages: 1\n"
            "extracted_pages: 1\n"
            "status: complete\n"
            "related: []\n"
            "---\n\n# force-meta-edit\n",
            encoding="utf-8",
            newline="\n",
        )

        def edit_meta_during_force(**_kw):
            dest_meta.write_text(
                dest_meta.read_text(encoding="utf-8").replace("related: []", 'related:\n  - "[[Concurrent]]"'),
                encoding="utf-8",
                newline="\n",
            )
            return "[[PAGE:1]]\nShould abort"

        mods_meta = _install_fake_modules(
            {"force-meta-edit.pdf": 1},
            fake_client=_RecordingClient(edit_meta_during_force),
        )
        code_meta, _out_meta, err_meta = self._run_main(
            [str(pdf_meta), "--force"],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods_meta,
        )
        self.assertNotEqual(code_meta, 0)
        self.assertIn("changed externally", err_meta.lower())
        self.assertIn("[[Concurrent]]", dest_meta.read_text(encoding="utf-8"))

    def test_remote_gemini_delete_retry_and_nonzero_failure_surfacing(self) -> None:
        pdf_path = self.attachments / "remote-del.pdf"
        pdf_path.write_bytes(b"%PDF-1.4\n")
        large_size = pdf_to_md.INLINE_CHUNK_MAX_BYTES + 64

        class FlakyDeleteClient(_RecordingClient):
            def __init__(self, delete_outcomes: list[Exception | None]) -> None:
                super().__init__(lambda **_kw: "[[PAGE:1]]\nLarge page 1")
                self._delete_outcomes = list(delete_outcomes)
                self.delete_attempts = 0

            def delete(self, *, name: str):
                self.delete_attempts += 1
                outcome = self._delete_outcomes.pop(0) if self._delete_outcomes else None
                if outcome is not None:
                    raise outcome
                self.deleted_files.append(name)

        # 1) Transient 503 on first delete retries once and succeeds with exit 0
        c_ok = FlakyDeleteClient([_FakeAPIError(503, "Service Unavailable"), None])
        mods_ok = _install_fake_modules(
            {"remote-del.pdf": 1},
            chunk_payload_factory=lambda _pages: b"Z" * large_size,
            fake_client=c_ok,
        )
        code_ok, _out_ok, err_ok = self._run_main(
            [str(pdf_path)],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods_ok,
        )
        self.assertEqual(code_ok, 0, msg=err_ok)
        self.assertEqual(c_ok.delete_attempts, 2)
        self.assertEqual(len(c_ok.deleted_files), 1)
        (self.output_dir / "remote-del.md").unlink()

        # 2) Non-transient 403 delete failure does NOT retry, surfaces error, returns exit 1
        c_403 = FlakyDeleteClient([_FakeAPIError(403, "Permission denied on files.delete")])
        mods_403 = _install_fake_modules(
            {"remote-del.pdf": 1},
            chunk_payload_factory=lambda _pages: b"Z" * large_size,
            fake_client=c_403,
        )
        code_403, out_403, err_403 = self._run_main(
            [str(pdf_path)],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods_403,
        )
        self.assertNotEqual(code_403, 0)
        self.assertEqual(c_403.delete_attempts, 1)
        self.assertEqual(len(c_403.upload_calls), 1)
        self.assertIn("Failed to delete remote Gemini file", err_403)
        self.assertNotIn("OUTPUT:", out_403)

        # 3) Persistent transient 503 delete failure retries once then fails WITHOUT re-uploading chunk
        c_503 = FlakyDeleteClient(
            [_FakeAPIError(503, "Service Unavailable"), _FakeAPIError(503, "Still down")]
        )
        mods_503 = _install_fake_modules(
            {"remote-del.pdf": 1},
            chunk_payload_factory=lambda _pages: b"Z" * large_size,
            fake_client=c_503,
        )
        code_503, _out_503, err_503 = self._run_main(
            [str(pdf_path)],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods_503,
        )
        self.assertNotEqual(code_503, 0)
        self.assertEqual(c_503.delete_attempts, 2)
        self.assertEqual(len(c_503.upload_calls), 1)
        self.assertIn("Failed to delete remote Gemini file", err_503)

    def test_resolve_model_isolates_gemini_model_by_provider(self) -> None:
        env_gemini_only = {"GEMINI_MODEL": "gemini-only-model"}
        empty_args = pdf_to_md.parse_args([])

        self.assertEqual(
            pdf_to_md.resolve_model(
                empty_args,
                target_url="https://openrouter.ai/api/v1/chat/completions",
                env=env_gemini_only,
                provider="openai",
            ),
            pdf_to_md.DEFAULT_OPENROUTER_MODEL,
        )
        self.assertEqual(
            pdf_to_md.resolve_model(
                empty_args,
                target_url="https://api.openai.com/v1/chat/completions",
                env=env_gemini_only,
                provider="openai",
            ),
            pdf_to_md.DEFAULT_MODEL,
        )
        self.assertEqual(
            pdf_to_md.resolve_model(
                empty_args,
                target_url="https://openrouter.ai/api/v1/chat/completions",
                env={"OPENAI_BASE_URL": "https://openrouter.ai/api/v1", "GEMINI_MODEL": "gemini-only-model"},
            ),
            pdf_to_md.DEFAULT_OPENROUTER_MODEL,
        )
        self.assertEqual(
            pdf_to_md.resolve_model(
                empty_args,
                target_url="https://openrouter.ai/api/v1/chat/completions",
                env={"PDF_API_MODEL": "explicit-openai-model", "GEMINI_MODEL": "gemini-only-model"},
                provider="openai",
            ),
            "explicit-openai-model",
        )
        self.assertEqual(
            pdf_to_md.resolve_model(empty_args, env=env_gemini_only, provider="gemini"),
            "gemini-only-model",
        )
        self.assertEqual(
            pdf_to_md.resolve_model(empty_args, env=env_gemini_only),
            "gemini-only-model",
        )

    def test_endpoint_urls_reject_non_loopback_http_and_query_or_fragment(self) -> None:
        non_loopback = (
            "http://api.openai.com/v1",
            "http://openrouter.ai/api/v1",
            "http://example.com/v1",
            "http://localhost.evil.com/v1",
            "http://127.0.0.1.evil.com/v1",
        )
        for bad_url in non_loopback:
            with self.subTest(bad_url=bad_url):
                with self.assertRaises(ValueError):
                    pdf_to_md.normalize_openai_chat_url(bad_url)
                with self.assertRaises(ValueError):
                    pdf_to_md.resolve_gemini_base_url(
                        pdf_to_md.parse_args(["--provider", "gemini", "--base-url", bad_url]),
                        env={},
                    )
                with self.assertRaises(ValueError):
                    pdf_to_md.resolve_gemini_base_url(
                        pdf_to_md.parse_args([]),
                        env={"GEMINI_BASE_URL": bad_url},
                    )

        loopback_cases = (
            ("http://127.0.0.1:8080/v1", "http://127.0.0.1:8080/v1/chat/completions"),
            ("http://localhost:8080/v1/", "http://localhost:8080/v1/chat/completions"),
            ("http://[::1]:8080/v1", "http://[::1]:8080/v1/chat/completions"),
        )
        for raw_url, expected in loopback_cases:
            with self.subTest(loopback_url=raw_url):
                self.assertEqual(pdf_to_md.normalize_openai_chat_url(raw_url), expected)
                self.assertEqual(
                    pdf_to_md.resolve_gemini_base_url(
                        pdf_to_md.parse_args(["--provider", "gemini", "--base-url", raw_url]),
                        env={},
                    ),
                    raw_url,
                )

        for bad_qf in (
            "https://proxy.example.ir/v1?foo=bar",
            "https://proxy.example.ir/v1/chat/completions?foo=bar",
            "https://proxy.example.ir/v1#frag",
            "https://proxy.example.ir/v1/?foo=bar#frag",
        ):
            with self.subTest(bad_qf=bad_qf):
                with self.assertRaises(ValueError):
                    pdf_to_md.normalize_openai_chat_url(bad_qf)

        normalize_cases = (
            ("https://proxy.example.ir/v1", "https://proxy.example.ir/v1/chat/completions"),
            ("https://proxy.example.ir/v1/", "https://proxy.example.ir/v1/chat/completions"),
            (
                "https://proxy.example.ir/v1/chat/completions/",
                "https://proxy.example.ir/v1/chat/completions",
            ),
            ("https://proxy.example.ir", "https://proxy.example.ir/chat/completions"),
            ("https://proxy.example.ir/", "https://proxy.example.ir/chat/completions"),
        )
        for raw_url, expected in normalize_cases:
            with self.subTest(normalize_url=raw_url):
                self.assertEqual(pdf_to_md.normalize_openai_chat_url(raw_url), expected)

        pdf_path = self.attachments / "insecure-endpoint.pdf"
        pdf_path.write_bytes(b"%PDF-1.4\n")
        for argv in (
            [str(pdf_path), "--provider", "gemini", "--base-url", "http://example.com/v1"],
            [str(pdf_path), "--provider", "openai", "--base-url", "http://api.openai.com/v1"],
        ):
            with self.subTest(argv=argv):
                code, _out, err = self._run_main(argv, env={"GEMINI_API_KEY": "k", "OPENAI_API_KEY": "k"})
                self.assertNotEqual(code, 0)
                self.assertEqual(len([l for l in err.splitlines() if l.strip()]), 1)
                self.assertIn("http://", err)

    def test_discover_pdfs_ignores_only_nested_ignored_dirs(self) -> None:
        target = self.root / ".trash" / "docs"
        keep_top = target / "keep.pdf"
        keep_sub = target / "sub" / "nested.pdf"
        skip_trash = target / ".trash" / "skip1.pdf"
        skip_obsidian = target / ".obsidian" / "skip2.pdf"
        for pdf in (keep_top, keep_sub, skip_trash, skip_obsidian):
            pdf.parent.mkdir(parents=True, exist_ok=True)
            pdf.write_bytes(b"%PDF-1.4\n")

        self.assertEqual(pdf_to_md.discover_pdfs(target), sorted([keep_top, keep_sub]))
        self.assertEqual(pdf_to_md.discover_pdfs(keep_top), [keep_top])
        self.assertEqual(pdf_to_md.discover_pdfs(skip_trash), [skip_trash])

    def test_load_dotenv_comments_empty_env_and_repo_root_scope(self) -> None:
        (self.root / ".env").write_text(
            "\n".join(
                [
                    "PLAIN=value # inline comment",
                    "TABBED=tabval\t# tab comment",
                    "NO_SPACE=foo#bar",
                    'DOUBLE_Q="keep # inside"',
                    "SINGLE_Q='also # inside' # trailing comment",
                    "EMPTY_COMMENT= # comment only",
                    "KEEP_EMPTY=should-not-overwrite",
                ]
            )
            + "\n",
            encoding="utf-8",
        )
        other_cwd = self.root / "unrelated-cwd"
        other_cwd.mkdir(parents=True, exist_ok=True)
        (other_cwd / ".env").write_text("CWD_ONLY=leaked\n", encoding="utf-8")

        with mock.patch.dict(os.environ, {"KEEP_EMPTY": ""}, clear=True):
            with mock.patch.object(Path, "cwd", return_value=other_cwd):
                pdf_to_md.load_dotenv_if_present()
            self.assertEqual(os.environ["PLAIN"], "value")
            self.assertEqual(os.environ["TABBED"], "tabval")
            self.assertEqual(os.environ["NO_SPACE"], "foo#bar")
            self.assertEqual(os.environ["DOUBLE_Q"], "keep # inside")
            self.assertEqual(os.environ["SINGLE_Q"], "also # inside")
            self.assertEqual(os.environ["EMPTY_COMMENT"], "")
            self.assertEqual(os.environ["KEEP_EMPTY"], "")
            self.assertNotIn("CWD_ONLY", os.environ)

    def test_validate_flow_mapping_valid_and_malformed(self) -> None:
        valid_cases = (
            "{}",
            "{ }",
            "{a: 1}",
            '{a: 1, b: "x:y", c: [1, 2], d: {nested: \'v,w\'}}',
            "{a: 1,}",
        )
        for valid in valid_cases:
            with self.subTest(valid=valid):
                pdf_to_md._validate_flow_mapping(valid)

        malformed_cases = (
            "[]",
            "{a: 1",
            "{invalid}",
            "{: 1}",
            "{a: 1, , b: 2}",
            '{a: "unclosed}',
            "{a: [1}}",
            "{a: [1}",
        )
        for malformed in malformed_cases:
            with self.subTest(malformed=malformed):
                with self.assertRaises(pdf_to_md.InvalidFrontmatterError):
                    pdf_to_md._validate_flow_mapping(malformed)

    def test_existing_extract_with_missing_or_empty_status_requires_force(self) -> None:
        for case_name, status_line in (("missing", ""), ("empty", 'status: ""\n')):
            with self.subTest(case=case_name):
                pdf_path = self.attachments / f"status-{case_name}.pdf"
                pdf_path.write_bytes(f"%PDF-1.4\n{case_name}".encode("utf-8"))
                dest = self.output_dir / f"status-{case_name}.md"
                original = (
                    "---\n"
                    "type: pdf-extract\n"
                    f'source_pdf: "[[90 Attachments/PDFs/status-{case_name}.pdf]]"\n'
                    f'source_sha256: "{pdf_to_md.compute_file_sha256(pdf_path)}"\n'
                    "total_pages: 1\n"
                    "extracted_pages: 1\n"
                    f"{status_line}"
                    "related: []\n"
                    "---\n\n# Existing\n"
                )
                dest.write_text(original, encoding="utf-8", newline="\n")
                mods = _install_fake_modules(
                    {pdf_path.name: 1},
                    fake_client=_RecordingClient(lambda **_kw: "[[PAGE:1]]\nShould not run"),
                )
                code, out, err = self._run_main(
                    [str(pdf_path)],
                    env={"GEMINI_API_KEY": "test-key"},
                    modules=mods,
                )
                self.assertNotEqual(code, 0)
                self.assertNotIn("OUTPUT:", out)
                self.assertEqual(len([l for l in err.splitlines() if l.strip()]), 1)
                self.assertIn("status", err.lower())
                self.assertIn("--force", err)
                self.assertEqual(dest.read_text(encoding="utf-8"), original)

    def test_unquoted_yaml_apostrophe_and_colon_preserved_under_force(self) -> None:
        pdf_path = self.attachments / "obrien.pdf"
        pdf_path.write_bytes(b"%PDF-1.4\nobrien")
        dest = self.output_dir / "obrien.md"
        original = (
            "---\n"
            "type: pdf-extract\n"
            'source_pdf: "[[90 Attachments/PDFs/obrien.pdf]]"\n'
            f'source_sha256: "{pdf_to_md.compute_file_sha256(pdf_path)}"\n'
            "total_pages: 1\n"
            "extracted_pages: 1\n"
            "status: complete\n"
            "author: O'Brien\n"
            "title: Part 1: O'Brien\n"
            "tags: [O'Brien, 'a, b', 'O''Brien']\n"
            "meta: {author: O'Brien, title: 'Part 1: O''Brien'}\n"
            "related: []\n"
            "---\n\n# obrien\n"
        )
        dest.write_text(original, encoding="utf-8", newline="\n")

        meta, _blocks, user_lists, _body = pdf_to_md.parse_frontmatter_document(original, strict=True)
        self.assertEqual(meta["author"], "O'Brien")
        self.assertEqual(meta["title"], "Part 1: O'Brien")
        self.assertEqual(user_lists["tags"], ["O'Brien", "a, b", "O'Brien"])

        # Unclosed quoted scalars and mid-flow unclosed quotes still fail strictly
        for bad in (
            "---\ntype: pdf-extract\nauthor: 'O'Brien\n---\n",
            '---\ntype: pdf-extract\ntitle: "unclosed\n---\n',
            "---\ntype: pdf-extract\ntags: [O'Brien, 'unclosed]\n---\n",
            "---\ntype: pdf-extract\nmeta: {a: O'Brien, b: 'unclosed}\n---\n",
        ):
            with self.subTest(bad=bad):
                with self.assertRaises(pdf_to_md.InvalidFrontmatterError):
                    pdf_to_md.parse_frontmatter_document(bad, strict=True)

        mods = _install_fake_modules(
            {"obrien.pdf": 1},
            fake_client=_RecordingClient(lambda **_kw: "[[PAGE:1]]\nFresh O'Brien extract"),
        )
        code, out, err = self._run_main(
            [str(pdf_path), "--force"],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods,
        )
        self.assertEqual(code, 0, msg=err)
        self.assertIn("OUTPUT:50 Library/PDF Extracts/obrien.md", out.splitlines())
        updated_text = dest.read_text(encoding="utf-8")
        self.assertIn("author: O'Brien", updated_text)
        self.assertIn("title: Part 1: O'Brien", updated_text)
        self.assertIn("Fresh O'Brien extract", updated_text)

    def test_resume_partial_extract_with_zero_extracted_pages(self) -> None:
        pdf_path = self.attachments / "zero-partial.pdf"
        pdf_path.write_bytes(b"%PDF-1.4\nzero")
        dest = self.output_dir / "zero-partial.md"
        dest.write_text(
            "---\n"
            "type: pdf-extract\n"
            'source_pdf: "[[90 Attachments/PDFs/zero-partial.pdf]]"\n'
            f'source_sha256: "{pdf_to_md.compute_file_sha256(pdf_path)}"\n'
            "total_pages: 2\n"
            "extracted_pages: 0\n"
            "status: partial\n"
            "related:\n"
            '  - "[[Keep Link]]"\n'
            "---\n\n# zero-partial\n\nSource PDF: [[90 Attachments/PDFs/zero-partial.pdf]]\n",
            encoding="utf-8",
            newline="\n",
        )
        mods = _install_fake_modules(
            {"zero-partial.pdf": 2},
            fake_client=_RecordingClient(
                lambda **_kw: "[[PAGE:1]]\nPage one\n\n[[PAGE:2]]\nPage two"
            ),
        )
        code, out, err = self._run_main(
            [str(pdf_path), "--chunk-size", "2"],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods,
        )
        self.assertEqual(code, 0, msg=err)
        self.assertIn("PROGRESS:2/2", out.splitlines())
        self.assertIn("OUTPUT:50 Library/PDF Extracts/zero-partial.md", out.splitlines())
        meta, related, body, _blocks, _lists = pdf_to_md.read_existing_extract_full(dest)
        self.assertEqual(meta["status"], "complete")
        self.assertEqual(meta["extracted_pages"], "2")
        self.assertEqual(related, ["[[Keep Link]]"])
        self.assertIn("Page one", body)
        self.assertIn("Page two", body)

    def test_url_redaction_and_gemini_query_fragment_rejection(self) -> None:
        secret_query = "tok_secret_query_value_999"
        secret_frag = "frag_secret_value_888"
        secret_user = "usr_secret_777"
        secret_pass = "pwd_secret_666"

        self.assertEqual(
            pdf_to_md._redact_url(
                f"https://{secret_user}:{secret_pass}@proxy.example.ir:8443/v1?api_key={secret_query}#{secret_frag}"
            ),
            "https://proxy.example.ir:8443/v1 [query/fragment redacted]",
        )
        self.assertEqual(
            pdf_to_md._redact_url(f"ftp://{secret_user}:{secret_pass}@bad.example.ir/v1?k={secret_query}"),
            "ftp://bad.example.ir/v1 [query/fragment redacted]",
        )
        self.assertEqual(
            pdf_to_md._redact_url("https://proxy.example.ir/v1"),
            "https://proxy.example.ir/v1",
        )
        self.assertEqual(pdf_to_md._redact_url("https://[invalid"), "[invalid URL redacted]")

        pdf_path = self.attachments / "url-redact.pdf"
        pdf_path.write_bytes(b"%PDF-1.4\nurl")
        cases = (
            ("openai", f"https://{secret_user}:{secret_pass}@proxy.example.ir/v1?key={secret_query}"),
            ("openai", f"https://proxy.example.ir/v1#{secret_frag}"),
            ("gemini", f"https://{secret_user}:{secret_pass}@gemini.example.ir/v1?key={secret_query}"),
            ("gemini", f"https://gemini.example.ir/v1#{secret_frag}"),
            ("gemini", f"ftp://{secret_user}:{secret_pass}@gemini.example.ir/v1?key={secret_query}"),
        )
        for prov, bad_url in cases:
            with self.subTest(provider=prov, bad_url=bad_url):
                code, _out, err = self._run_main(
                    [str(pdf_path), "--provider", prov, "--base-url", bad_url],
                    env={"GEMINI_API_KEY": "k", "PDF_API_KEY": "k"},
                )
                self.assertNotEqual(code, 0)
                self.assertEqual(len([l for l in err.splitlines() if l.strip()]), 1)
                for secret in (secret_query, secret_frag, secret_user, secret_pass):
                    self.assertNotIn(secret, err)
                self.assertIn("redacted", err)

        with self.assertRaises(ValueError) as ctx:
            pdf_to_md.resolve_gemini_base_url(
                pdf_to_md.parse_args([]),
                env={"GEMINI_BASE_URL": f"https://gemini.example.ir/v1?key={secret_query}#{secret_frag}"},
            )
        self.assertNotIn(secret_query, str(ctx.exception))
        self.assertNotIn(secret_frag, str(ctx.exception))
        self.assertIn("[query/fragment redacted]", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
