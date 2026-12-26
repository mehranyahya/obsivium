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
const BS = String.fromCharCode(92);
const DRIVE_PATH_RE = /[A-Za-z]:[/\\]/g;
const USERS_PATH_RE = /users[/\\]/i;
const LIVE_VAULT_RE = new RegExp(`live[/\\\\]obs${LOCAL_TOKEN_WORD}`, 'i');
const STANDALONE_LOCAL_TOKEN_RE = new RegExp(`(?<!obs)${LOCAL_TOKEN_WORD}(?![-A-Za-z0-9])`, 'i');
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const SECRET_PATTERNS = [
  ['google_api_key', new RegExp('AI' + 'za[0-9A-Za-z_-]{35}')],
  ['sk_api_key', new RegExp('(?<![A-Za-z0-9_])' + 'sk' + '-[0-9A-Za-z_-]{20,}')],
  ['github_pat', new RegExp('gh' + 'p_[0-9A-Za-z]{36}')],
  ['github_fine_grained_pat', new RegExp('github' + '_pat_[0-9A-Za-z_]{20,}')],
  ['aws_access_key', new RegExp('AK' + 'IA[0-9A-Z]{16}')],
];
const UNC_PATH_RE = new RegExp(
  `(?:${BS.repeat(4)}(?!${BS.repeat(2)})[A-Za-z0-9._-]{2,}${BS.repeat(2)}[A-Za-z0-9._$-]+|${BS.repeat(8)}[A-Za-z0-9._-]{2,}${BS.repeat(4)}[A-Za-z0-9._$-]+)`,
);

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
  if (/^[A-Za-z]:\\(?:r\\n(?![A-Za-z0-9_])|n(?![A-Za-z0-9_])|\(|")/.test(after)) return 'url_or_escape';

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

function isWindowsStorePythonStub(result) {
  if (result.error && result.error.code === 'ENOENT') return true;
  if (result.status === 9009) return true;
  const output = `${result.stderr || ''}${result.stdout || ''}`;
  return result.status !== 0 && /Microsoft Store|WindowsApps\\python/i.test(output);
}

function runPythonUnitTests() {
  const pyArgs = ['-B', '-m', 'unittest', 'scripts/test_pdf_to_md.py'];
  const pyEnv = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' };
  let runner = 'python';
  let result = spawnSync('python', pyArgs, {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: pyEnv,
  });

  if (process.platform === 'win32' && isWindowsStorePythonStub(result)) {
    runner = 'py -3';
    result = spawnSync('py', ['-3', ...pyArgs], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env: pyEnv,
    });
  } else if (process.platform !== 'win32' && result.error && result.error.code === 'ENOENT') {
    runner = 'python3';
    result = spawnSync('python3', pyArgs, {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env: pyEnv,
    });
  }

  const combined = `${result.stdout || ''}${result.stderr || ''}`;
  const ranMatch = combined.match(/Ran (\d+) tests? in /);
  const total = ranMatch ? Number(ranMatch[1]) : '?';
  const failMatch = combined.match(/failures=(\d+)/);
  const errMatch = combined.match(/errors=(\d+)/);
  const failures = failMatch ? Number(failMatch[1]) : 0;
  const errors = errMatch ? Number(errMatch[1]) : 0;
  const hasOk = /^OK(?:\s|\(|$)/m.test(combined);

  if (result.error || result.status !== 0 || !hasOk) {
    process.stderr.write(combined);
    const reason = result.error ? result.error.code || result.error.message : `code ${result.status}`;
    console.error(`[FAIL] Python unit tests (${runner}) exited with ${reason}`);
    return { ok: false, summary: 'failed' };
  }

  console.log(`[PASS] Python unit tests (${runner}): ${total}/${total} passed (fail=${failures}, errors=${errors}, exit=0)`);
  return { ok: true, summary: `${total}/${total}` };
}

function findLineAtOffset(buf, offset) {
  let lineNo = 1;
  const limit = Math.min(offset, buf.length);
  for (let i = 0; i < limit; i++) {
    if (buf[i] === 0x0a) lineNo++;
  }
  return lineNo;
}

function hasStrictCrlf(buf) {
  let crlfCount = 0;
  let lineNo = 1;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0x0d) {
      if (i + 1 >= buf.length || buf[i + 1] !== 0x0a) {
        return { ok: false, reason: 'bare_cr', line: lineNo };
      }
      crlfCount++;
      lineNo++;
      i++;
    } else if (buf[i] === 0x0a) {
      return { ok: false, reason: 'bare_lf', line: lineNo };
    }
  }
  if (crlfCount === 0) {
    return { ok: false, reason: 'missing_crlf', line: 0 };
  }
  return { ok: true, crlfCount };
}

function redactSecrets(text) {
  let out = String(text);
  for (const [, re] of SECRET_PATTERNS) {
    const globalRe = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
    out = out.replace(globalRe, '[REDACTED]');
  }
  return out;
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
  let batCrlfVerified = false;

  for (const relPath of files) {
    const fullPath = path.join(REPO_ROOT, relPath);
    if (!fs.existsSync(fullPath)) {
      findings.push({
        file: relPath,
        line: 0,
        kind: 'missing_tracked_file',
        text: 'Tracked file from git ls-files is missing on disk',
      });
      continue;
    }

    const ext = path.extname(relPath).toLowerCase();
    if (BINARY_EXTENSIONS.has(ext)) continue;

    const stat = fs.statSync(fullPath);
    if (!stat.isFile()) continue;

    scanned++;
    const buf = fs.readFileSync(fullPath);
    if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
      findings.push({ file: relPath, line: 0, kind: 'utf8_bom', text: 'File starts with UTF-8 BOM (EF BB BF)' });
    }

    if (ext === '.bat') {
      if (relPath === 'Start-Setup.bat') {
        const crlfCheck = hasStrictCrlf(buf);
        if (crlfCheck.ok) {
          batCrlfVerified = true;
        } else {
          findings.push({
            file: relPath,
            line: crlfCheck.line,
            kind: `bat_${crlfCheck.reason}`,
            text: `Expected strict CRLF line endings in Start-Setup.bat (${crlfCheck.reason})`,
          });
        }
      }
    } else if (buf.includes(0x0d)) {
      findings.push({
        file: relPath,
        line: findLineAtOffset(buf, buf.indexOf(0x0d)),
        kind: 'cr_line_ending',
        text: 'File contains CR (\\r) byte(s); expected LF only',
      });
    }

    const content = buf.toString('utf8');
    const lines = content.split(/\r?\n/);

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const lineNo = i + 1;

      if (line.includes('\uFFFD')) {
        findings.push({ file: relPath, line: lineNo, kind: 'replacement_char', text: truncate(redactSecrets(line)) });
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
          findings.push({ file: relPath, line: lineNo, kind: `drive_path(${m[0]})`, text: truncate(redactSecrets(line)) });
        }
      }

      if (USERS_PATH_RE.test(line)) {
        findings.push({ file: relPath, line: lineNo, kind: 'users_path', text: truncate(redactSecrets(line)) });
      }
      if (LIVE_VAULT_RE.test(line)) {
        findings.push({ file: relPath, line: lineNo, kind: 'live_vault_path', text: truncate(redactSecrets(line)) });
      }
      if (STANDALONE_LOCAL_TOKEN_RE.test(line)) {
        const allowFn = STANDALONE_TOKEN_ALLOWLIST.get(relPath);
        if (allowFn && allowFn(line)) {
          baselineAllowed++;
        } else {
          findings.push({ file: relPath, line: lineNo, kind: 'standalone_local_token', text: truncate(redactSecrets(line)) });
        }
      }

      for (const [kind, re] of SECRET_PATTERNS) {
        if (re.test(line)) {
          findings.push({ file: relPath, line: lineNo, kind: `secret(${kind})`, text: truncate(redactSecrets(line)) });
        }
      }

      if (UNC_PATH_RE.test(line)) {
        findings.push({ file: relPath, line: lineNo, kind: 'unc_path', text: truncate(redactSecrets(line)) });
      }

      EMAIL_RE.lastIndex = 0;
      while ((m = EMAIL_RE.exec(line)) !== null) {
        const allowFn = EMAIL_ALLOWLIST.get(relPath);
        if (allowFn && allowFn(line)) {
          baselineAllowed++;
        } else {
          findings.push({ file: relPath, line: lineNo, kind: `email(${m[0]})`, text: truncate(redactSecrets(line)) });
        }
      }
    }
  }

  return { scanned, findings, baselineAllowed, fixtureAllowed, batCrlfVerified };
}

function truncate(text, max = 160) {
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

function main() {
  const testResult = runUnitTests();
  const pyTestResult = runPythonUnitTests();
  const files = listTrackedFiles();
  const { scanned, findings, baselineAllowed, fixtureAllowed, batCrlfVerified } = scanFiles(files);

  if (findings.length === 0) {
    console.log(
      `[PASS] Leak/encoding/EOL scan: 0 unexpected hits across ${scanned} tracked text files (baseline-allowlisted: ${baselineAllowed}, test-fixture: ${fixtureAllowed}, Start-Setup.bat CRLF: ${batCrlfVerified ? 'verified' : 'missing'})`,
    );
  } else {
    console.error(`[FAIL] Leak/encoding/EOL scan: ${findings.length} unexpected hit(s) across ${scanned} tracked text files:`);
    for (const f of findings) {
      console.error(`  ${f.file}:${f.line} [${f.kind}] ${f.text}`);
    }
  }

  if (!testResult.ok || !pyTestResult.ok || findings.length > 0) {
    process.exit(1);
  }
  process.exit(0);
}

if (require.main === module) {
  main();
}

module.exports = {
  scanFiles,
  classifyDriveMatch,
  hasStrictCrlf,
  redactSecrets,
  SECRET_PATTERNS,
};
