#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf',
  '.woff', '.woff2', '.ttf', '.otf', '.eot', '.zip', '.mp3', '.mp4',
]);

const LOCAL_TOKEN_WORD = 'iv' + 'ium';
const DRIVE_PATH_RE = /[A-Za-z]:[/\\]/g;
const USERS_PATH_RE = /users[/\\]/i;
const LIVE_VAULT_RE = new RegExp(`live[/\\\\]obs${LOCAL_TOKEN_WORD}`, 'i');
const STANDALONE_LOCAL_TOKEN_RE = new RegExp(`(?<!obs)${LOCAL_TOKEN_WORD}(?![-\\w])`, 'i');
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

const ALLOWED_TEST_FIXTURE_FILE = 'scripts/test_obsivium_plugin.cjs';
const ALLOWED_TEST_FIXTURE_TOKEN = `${String.fromCharCode(67)}:/temp/evil.md`;
const DOC_PLACEHOLDER_PREFIX = `${String.fromCharCode(67)}:\\Vaults\\`;

// Narrow, file-scoped baseline allowlist for pre-existing public non-leak items.
const DOC_PLACEHOLDER_FILES = new Set([
  'obsivium/99 System/Reference/Sync and Recovery.md',
  'scripts/README.md',
]);
const STANDALONE_TOKEN_ALLOWLIST = new Map([
  ['obsivium/.obsidian/snippets/ivium-calm.css', line => line.includes('4.4.3 Atelier')],
  ['obsivium/.obsidian/snippets/ivium-font.css', line => line.includes('Vazirmatn')],
]);
const EMAIL_ALLOWLIST = new Map([
  [
    'obsivium/99 System/Assets/Fonts/AUTHORS.txt',
    line => line.includes('Saber Rastikerdar') && line.includes('gmail.com'),
  ],
]);

function classifyDriveMatch(relPath, line, matchIndex) {
  const httpsStart = Math.max(0, matchIndex - 4);
  if (line.slice(httpsStart, httpsStart + 8) === 'https://') return 'url_or_escape';

  const httpStart = Math.max(0, matchIndex - 3);
  if (line.slice(httpStart, httpStart + 7) === 'http://') return 'url_or_escape';

  const ftpStart = Math.max(0, matchIndex - 2);
  if (line.slice(ftpStart, ftpStart + 6) === 'ftp://') return 'url_or_escape';

  const after = line.slice(matchIndex);
  if (/^[A-Za-z]:\\(?:r\\n|n|\(|")/.test(after)) return 'url_or_escape';

  if (relPath === ALLOWED_TEST_FIXTURE_FILE && line.includes(ALLOWED_TEST_FIXTURE_TOKEN)) {
    const tokenPos = line.indexOf(ALLOWED_TEST_FIXTURE_TOKEN);
    if (matchIndex === tokenPos) return 'test_fixture';
  }

  if (DOC_PLACEHOLDER_FILES.has(relPath) && after.startsWith(DOC_PLACEHOLDER_PREFIX)) {
    return 'baseline_allowlist';
  }

  return null;
}

function runUnitTests() {
  const testScript = path.join(REPO_ROOT, 'scripts', 'test_obsivium_plugin.cjs');
  const result = spawnSync(process.execPath, [testScript], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  const combined = `${result.stdout || ''}${result.stderr || ''}`;
  const passMatch = combined.match(/ℹ pass (\d+)/);
  const failMatch = combined.match(/ℹ fail (\d+)/);
  const totalMatch = combined.match(/ℹ tests (\d+)/);
  if (result.status !== 0) {
    process.stderr.write(combined);
    console.error(`[FAIL] Unit tests exited with code ${result.status}`);
    return { ok: false, summary: 'failed' };
  }
  const passed = passMatch ? Number(passMatch[1]) : '?';
  const total = totalMatch ? Number(totalMatch[1]) : '?';
  const failed = failMatch ? Number(failMatch[1]) : '?';
  console.log(`[PASS] Unit tests: ${passed}/${total} passed (fail=${failed}, exit=0)`);
  return { ok: true, summary: `${passed}/${total}` };
}

function listTrackedFiles() {
  const result = spawnSync('git', ['-c', 'core.quotepath=false', 'ls-files', '-z'], {
    cwd: REPO_ROOT,
    encoding: 'buffer',
  });
  if (result.status !== 0) {
    throw new Error(`git ls-files failed with exit code ${result.status}: ${result.stderr.toString('utf8')}`);
  }
  return result.stdout
    .toString('utf8')
    .split('\0')
    .filter(Boolean);
}

function scanFiles(files) {
  const findings = [];
  let scanned = 0;
  let baselineAllowed = 0;
  let fixtureAllowed = 0;

  for (const relPath of files) {
    const ext = path.extname(relPath).toLowerCase();
    if (BINARY_EXTENSIONS.has(ext)) continue;

    const fullPath = path.join(REPO_ROOT, relPath);
    if (!fs.existsSync(fullPath)) continue;
    const stat = fs.statSync(fullPath);
    if (!stat.isFile()) continue;

    scanned++;
    const buf = fs.readFileSync(fullPath);
    if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
      findings.push({ file: relPath, line: 0, kind: 'utf8_bom', text: 'File starts with UTF-8 BOM (EF BB BF)' });
    }

    const content = buf.toString('utf8');
    const lines = content.split(/\r?\n/);

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const lineNo = i + 1;

      if (line.includes('\uFFFD')) {
        findings.push({ file: relPath, line: lineNo, kind: 'replacement_char', text: truncate(line) });
      }

      DRIVE_PATH_RE.lastIndex = 0;
      let m;
      while ((m = DRIVE_PATH_RE.exec(line)) !== null) {
        const cls = classifyDriveMatch(relPath, line, m.index);
        if (cls === 'test_fixture') {
          fixtureAllowed++;
        } else if (cls === 'baseline_allowlist') {
          baselineAllowed++;
        } else if (cls !== 'url_or_escape') {
          findings.push({ file: relPath, line: lineNo, kind: `drive_path(${m[0]})`, text: truncate(line) });
        }
      }

      if (USERS_PATH_RE.test(line)) {
        findings.push({ file: relPath, line: lineNo, kind: 'users_path', text: truncate(line) });
      }
      if (LIVE_VAULT_RE.test(line)) {
        findings.push({ file: relPath, line: lineNo, kind: 'live_vault_path', text: truncate(line) });
      }
      if (STANDALONE_LOCAL_TOKEN_RE.test(line)) {
        const allowFn = STANDALONE_TOKEN_ALLOWLIST.get(relPath);
        if (allowFn && allowFn(line)) {
          baselineAllowed++;
        } else {
          findings.push({ file: relPath, line: lineNo, kind: 'standalone_local_token', text: truncate(line) });
        }
      }

      EMAIL_RE.lastIndex = 0;
      while ((m = EMAIL_RE.exec(line)) !== null) {
        const allowFn = EMAIL_ALLOWLIST.get(relPath);
        if (allowFn && allowFn(line)) {
          baselineAllowed++;
        } else {
          findings.push({ file: relPath, line: lineNo, kind: `email(${m[0]})`, text: truncate(line) });
        }
      }
    }
  }

  return { scanned, findings, baselineAllowed, fixtureAllowed };
}

function truncate(text, max = 160) {
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

function main() {
  const testResult = runUnitTests();
  const files = listTrackedFiles();
  const { scanned, findings, baselineAllowed, fixtureAllowed } = scanFiles(files);

  if (findings.length === 0) {
    console.log(
      `[PASS] Leak/encoding scan: 0 unexpected hits across ${scanned} tracked text files (baseline-allowlisted: ${baselineAllowed}, test-fixture: ${fixtureAllowed})`,
    );
  } else {
    console.error(`[FAIL] Leak/encoding scan: ${findings.length} unexpected hit(s) across ${scanned} tracked text files:`);
    for (const f of findings) {
      console.error(`  ${f.file}:${f.line} [${f.kind}] ${f.text}`);
    }
  }

  if (!testResult.ok || findings.length > 0) {
    process.exit(1);
  }
  process.exit(0);
}

main();
