#!/usr/bin/env python3
"""Mocked unit tests for scripts/pdf_to_md.py and dashboard view isolation."""

from __future__ import annotations

import base64
import contextlib
import io
import json
import os
import sys
import tempfile
import types as py_types
import unittest
import urllib.error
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
        client4 = _RecordingClient(lambda **_kw: "[[PAGE:1]]\nFresh extract")
        mods4 = _install_fake_modules({"resumable.pdf": 10}, fake_client=client4)
        code4, out4, err4 = self._run_main(
            [str(pdf_path), "--chunk-size", "10", "--force"],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods4,
        )
        self.assertEqual(code4, 0, msg=err4)
        self.assertEqual(len(client4.inline_calls), 1)
        self.assertIn("Fresh extract", dest.read_text(encoding="utf-8"))
        self.assertIn("OUTPUT:50 Library/PDF Extracts/resumable.md", out4.splitlines())

    def test_missing_page_markers_uses_fallback_heading(self) -> None:
        pdf_path = self.attachments / "no-markers.pdf"
        pdf_path.write_bytes(b"%PDF-1.4\n")

        client = _RecordingClient(lambda **_kw: "متن استخراج‌شده بدون نشانگر صفحه")
        mods = _install_fake_modules({"no-markers.pdf": 5}, fake_client=client)

        code, _out, err = self._run_main(
            [str(pdf_path), "--chunk-size", "6"],
            env={"GEMINI_API_KEY": "test-key"},
            modules=mods,
        )
        self.assertEqual(code, 0, msg=err)
        dest = self.output_dir / "no-markers.md"
        content = dest.read_text(encoding="utf-8")
        self.assertIn("## [[90 Attachments/PDFs/no-markers.pdf#page=1|صفحات 1 تا 5]]", content)
        self.assertIn("متن استخراج‌شده بدون نشانگر صفحه", content)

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
        out_a = self.output_dir / "Course A__notes [1].md"
        out_b = self.output_dir / "Course B__notes [1].md"
        self.assertTrue(out_a.is_file())
        self.assertTrue(out_b.is_file())
        self.assertIn("OUTPUT:50 Library/PDF Extracts/Course A__notes [1].md", out.splitlines())
        self.assertIn("OUTPUT:50 Library/PDF Extracts/Course B__notes [1].md", out.splitlines())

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

        # Verify key precedence: PDF_API_KEY > OPENAI_API_KEY > OPENROUTER_API_KEY > GEMINI_API_KEY
        self.assertEqual(
            pdf_to_md.resolve_api_key("openai", {
                "PDF_API_KEY": "p", "OPENAI_API_KEY": "o", "OPENROUTER_API_KEY": "r", "GEMINI_API_KEY": "g"
            }),
            "p",
        )
        self.assertEqual(
            pdf_to_md.resolve_api_key("openai", {"OPENAI_API_KEY": "o", "OPENROUTER_API_KEY": "r", "GEMINI_API_KEY": "g"}),
            "o",
        )
        self.assertEqual(
            pdf_to_md.resolve_api_key("openai", {"OPENROUTER_API_KEY": "r", "GEMINI_API_KEY": "g"}),
            "r",
        )
        self.assertEqual(pdf_to_md.resolve_api_key("openai", {"GEMINI_API_KEY": "g"}), "g")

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
                    "GEMINI_API_KEY": "fallback-key",
                    "GEMINI_MODEL": "gemini-from-env",
                    "PDF_API_MODEL": "pdf-api-model-wins",
                },
                modules=fake_mods,
            )

        self.assertEqual(code_ok, 0, msg=err_ok)
        self.assertEqual(len(seen), 1)
        self.assertEqual(seen[0]["url"], "https://proxy.example.ir/v1/chat/completions")
        self.assertEqual(seen[0]["timeout"], 180.0)
        self.assertEqual(seen[0]["headers"]["authorization"], "Bearer fallback-key")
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
        dest = self.output_dir / "جزوه ریاضی ۱ — فصل اول.md"

        # Seed a partial extract containing both block and inline related links
        dest.write_text(
            "---\n"
            "type: pdf-extract\n"
            'source_pdf: "[[90 Attachments/PDFs/جزوه ریاضی ۱ — فصل اول.pdf]]"\n'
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
            "## [[90 Attachments/PDFs/جزوه ریاضی ۱ — فصل اول.pdf#page=1|صفحه 1]]\n\nصفحه ۱\n",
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


if __name__ == "__main__":
    unittest.main()
