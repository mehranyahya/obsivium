'use strict';

const { Plugin, Notice, Platform, SuggestModal, Modal, TFile, MarkdownView, parseYaml, normalizePath } = require('obsidian');

const LAST_PATH = 'obsivium.lastPath.v1';
const INBOX = '00 Inbox';
const DAILY_FOLDER = '10 Daily';
const PDF_EXTRACTS_FOLDER = '50 Library/PDF Extracts';
const SESSIONS_FOLDER = '30 Areas/University/Sessions';
const DASHBOARDS = [
  '00 Home.md',
  '99 System/Dashboards/University.md',
  '99 System/Dashboards/Projects.md',
  '99 System/Dashboards/Knowledge.md',
  '99 System/Dashboards/Library.md',
];
const FRONTMATTER = /^---\r?\n(?:([\s\S]*?)\r?\n)?---(?:\r?\n|$)/;
const RLM = '\u200F';
const LRM = '\u200E';
const RLM_PREFIX_RE = /^(\s*(?:(?:>\s*)+)?(?:(?:#{1,6}\s+)|(?:(?:[-*+]|\d+[.)])\s+(?:(?:\[[ xX]\]|\\\[[ xX]\\\])\s+)?))?)/;
const LIST_ITEM_RE = /^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+/;
const TABLE_LINE_RE = /^\s*(?:>\s*)*\|/;
const CALLOUT_HEADER_RE = /^\s*(?:>\s*)+\[![^\]]+\]/;
const EXERCISE_PREFIX_RE = /^EX\s*-\s*/i;
const QUICK_CAPTURE_BASENAME_RE = /^\d{4}-\d{2}-\d{2}-\d{6}(?:-\d+)?$/;
const RESERVED_WIN_NAME_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9\u00B9\u00B2\u00B3]|LPT[1-9\u00B9\u00B2\u00B3])(?:\s*(?:\.|$))/i;
const MAX_FILENAME_BYTES = 180;
const PROTECTED_TYPES = new Set(['daily', 'pdf-extract', 'hub', 'guide']);
const HR_LINE_RE = /^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})\s*$/;
const FENCE_LINE_RE = /^\s*(?:>\s*)*(`{3,}|~{3,})/;
const MATH_LINE_RE = /^\s*(?:>\s*)*\$\$/;
const isMarkdownFile = file => file instanceof TFile && file.extension === 'md';
const RTL_CHAR_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/g;
const LTR_CHAR_RE = /[A-Za-z]/g;
const STRONG_CHAR_RE = /([\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF])|([A-Za-z])/;
const READING_TARGET_SELECTOR = 'p, h1, h2, h3, h4, h5, h6, li';
const READING_LIST_SELECTOR = 'ul, ol';
const READING_QUOTE_SELECTOR = 'blockquote';
const READING_SKIP_SELECTOR =
  '.bases-view, .bases-table, .metadata-container, .ivium-capture-buttons, pre, code, .math, mjx-container, .callout-title, table';
const MAX_LIST_TAIL_SCAN = 500;
const TRIAGE_ALLOWED_ACTIONS = new Set(['move', 'move_link', 'defer']);
const TRIAGE_PROTECTED_PREFIXES = [
  '10 daily/',
  '50 library/pdf extracts/',
  '90 attachments/',
  '99 system/',
  '.obsidian/',
  '.stfolder/',
  '.stversions/',
  '.git/',
  '.trash/',
];
const TRIAGE_LIST_FIELDS = new Set(['related', 'tags', 'aliases']);
const TRIAGE_PRESERVED_DATE_FIELDS = new Set(['date', 'date_shamsi']);
const TRIAGE_UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const TRIAGE_SHA256_RE = /^[0-9a-fA-F]{64}$/;
const TRIAGE_COMBINING_DIACRITIC_RE = /[\u064B-\u0654]/;
const TRIAGE_SOURCE_TYPES = new Set(['article', 'book', 'video', 'paper', 'doc', 'podcast', 'tool']);
const FRONTMATTER_KEY_LINE_RE = /^\s*[^\s#:][^:]*:(?:\s|$)/;

const K = {
  knowledge: {
    label: 'New Knowledge',
    commandId: 'create-note',
    template: '99 System/Templates/01 Knowledge.md',
    folder: '40 Knowledge',
    type: 'knowledge',
  },
  topic: {
    label: 'New Topic',
    commandId: 'create-topic',
    template: '99 System/Templates/02 Topic.md',
    folder: '40 Knowledge',
    type: 'topic',
  },
  exercise: {
    label: 'New Exercise',
    commandId: 'create-exercise',
    template: '99 System/Templates/03 Exercise.md',
    folder: '40 Knowledge',
    type: 'exercise',
  },
  source: {
    label: 'New Source',
    commandId: 'create-source',
    template: '99 System/Templates/04 Source.md',
    folder: '50 Library',
    type: 'source',
  },
  project: {
    label: 'New Project',
    commandId: 'create-project',
    template: '99 System/Templates/05 Project.md',
    folder: '20 Projects',
    type: 'project',
  },
  area: {
    label: 'New Area',
    commandId: 'create-area',
    template: '99 System/Templates/06 Area.md',
    folder: '30 Areas',
    type: 'area',
  },
  term: {
    label: 'New Term',
    commandId: 'create-term',
    template: '99 System/Templates/08 Term.md',
    folder: '30 Areas/University/Terms',
    type: 'term',
  },
  course: {
    label: 'New Course',
    commandId: 'create-course',
    template: '99 System/Templates/09 Course.md',
    folder: '30 Areas/University/Courses',
    type: 'course',
  },
  session: {
    label: 'New Session',
    commandId: 'create-session',
    template: '99 System/Templates/10 Session.md',
    folder: SESSIONS_FOLDER,
    type: 'session',
  },
};

const KIND_ALIASES = { note: 'knowledge' };

const TRIAGE_ALLOWED_TYPES = new Set(Object.keys(K).filter(k => k !== 'daily'));

const STATUS_ENUMS = {
  project: ['active', 'done', 'archived'],
  area: ['active', 'done', 'archived'],
  term: ['active', 'done', 'archived'],
  course: ['active', 'done', 'archived'],
  exercise: ['todo', 'review', 'solved'],
  source: ['to-read', 'reading', 'read', 'archived'],
};

const ACTION_LABELS = {
  stream: 'Quick Capture',
  expand: 'Expand Note',
  resume: 'Resume Last Note',
  properties: 'Show Properties',
};

const pad2 = value => String(value).padStart(2, '0');
const pad4 = value => String(value).padStart(4, '0');
const localDate = (now = new Date()) =>
  `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;

function resolveKind(token) {
  if (typeof token !== 'string') return null;
  const normalized = token.trim().toLowerCase();
  const mapped = KIND_ALIASES[normalized] || normalized;
  return Object.hasOwn(K, mapped) ? mapped : null;
}

function validISO(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  if (y < 1000) return false;
  const check = new Date(Date.UTC(y, m - 1, d, 12));
  return check.getUTCFullYear() === y && check.getUTCMonth() === m - 1 && check.getUTCDate() === d;
}

function validShamsiDate(value) {
  if (typeof value !== 'string') return false;
  const m = value.match(/^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/);
  if (!m) return false;
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month >= 7 && day === 31) return false;
  return true;
}

function gregorianToJalali(value) {
  if (typeof value !== 'string' || !validISO(value)) return '';
  const [gy, gm, gd] = value.split('-').map(Number);
  const gdm = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  const gy2 = gm > 2 ? gy + 1 : gy;
  let days =
    355666 +
    365 * gy +
    Math.floor((gy2 + 3) / 4) -
    Math.floor((gy2 + 99) / 100) +
    Math.floor((gy2 + 399) / 400) +
    gd +
    gdm[gm - 1];
  let jy = -1595 + 33 * Math.floor(days / 12053);
  days %= 12053;
  jy += 4 * Math.floor(days / 1461);
  days %= 1461;
  if (days > 365) {
    jy += Math.floor((days - 1) / 365);
    days = (days - 1) % 365;
  }
  const jm = days < 186 ? 1 + Math.floor(days / 31) : 7 + Math.floor((days - 186) / 30);
  const jd = 1 + (days < 186 ? days % 31 : (days - 186) % 30);
  return `${pad4(jy)}-${pad2(jm)}-${pad2(jd)}`;
}

const ISO_DATE_TIME_RE =
  /^(\d{4}-\d{2}-\d{2})(?:[Tt](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:[Zz]|([+-])(\d{2}):?(\d{2}))?)?$/;

function validISOTimestamp(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  const match = trimmed.match(ISO_DATE_TIME_RE);
  if (!match || !validISO(match[1]) || match[2] === undefined) return false;
  const hh = Number(match[2]);
  const mm = Number(match[3]);
  const ss = match[4] === undefined ? 0 : Number(match[4]);
  if (hh > 23 || mm > 59 || ss > 59) return false;
  if (match[6] !== undefined) {
    const oh = Number(match[6]);
    const om = Number(match[7]);
    if (oh > 23 || om > 59) return false;
  }
  return true;
}

function isoDateValue(value) {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? localDate(value) : '';
  }
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (validISO(trimmed)) return trimmed;
  if (validISOTimestamp(trimmed)) return trimmed.slice(0, 10);
  return '';
}

function preservedDateValue(raw, normalizedIso) {
  if (raw instanceof Date && Number.isFinite(raw.getTime())) {
    if (
      raw.toISOString().slice(0, 10) === normalizedIso &&
      (raw.getUTCHours() || raw.getUTCMinutes() || raw.getUTCSeconds() || raw.getUTCMilliseconds())
    ) {
      return raw;
    }
    return normalizedIso;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (validISOTimestamp(trimmed) && trimmed.slice(0, 10) === normalizedIso) {
      return trimmed;
    }
  }
  return normalizedIso;
}

function digits(value) {
  return String(value).replace(/[۰-۹٠-٩]/g, digit =>
    String('۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩'.indexOf(digit) % 10),
  );
}

function searchKey(value) {
  const variants = { ي: 'ی', ى: 'ی', ك: 'ک', ة: 'ه' };
  return digits(String(value).normalize('NFKC'))
    .replace(/[يىكة]/g, letter => variants[letter])
    .replace(/[\s\u200c\u200d]+/g, ' ')
    .trim()
    .toLowerCase();
}

function utf8ByteLength(str) {
  let bytes = 0;
  for (const ch of String(str || '')) {
    const cp = ch.codePointAt(0);
    if (cp <= 0x7f) bytes += 1;
    else if (cp <= 0x7ff) bytes += 2;
    else if (cp <= 0xffff) bytes += 3;
    else bytes += 4;
  }
  return bytes;
}

function truncateUtf8Bytes(str, maxBytes) {
  if (maxBytes <= 0) return '';
  let bytes = 0;
  let out = '';
  for (const ch of String(str || '')) {
    const cp = ch.codePointAt(0);
    const chBytes = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
    if (bytes + chBytes > maxBytes) break;
    out += ch;
    bytes += chBytes;
  }
  return out;
}

function sanitizeTitleCore(value) {
  let cleaned = String(value || '')
    .replace(/C#/g, 'C Sharp')
    .replace(/[\u200E\u200F]/g, '')
    .replace(/[<>:"/\\|?*#^\[\]\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (!cleaned || !cleaned.replace(/\u200C/g, '').trim()) return '';
  if (RESERVED_WIN_NAME_RE.test(cleaned)) {
    cleaned = `_${cleaned}`;
  }
  return cleaned;
}

function fitFilenameStem(rawStem, suffix = '', maxBytes = MAX_FILENAME_BYTES, guardReserved = true) {
  const budget = Math.max(1, maxBytes - utf8ByteLength('.md') - utf8ByteLength(suffix));
  let stem = String(rawStem || '').replace(/^[.\s]+|[.\s]+$/g, '');
  stem = truncateUtf8Bytes(stem, budget).replace(/[.\s]+$/g, '');
  if (!stem || !stem.replace(/\u200C/g, '').trim()) {
    stem = truncateUtf8Bytes('Untitled', budget);
  }
  if (guardReserved && RESERVED_WIN_NAME_RE.test(stem)) {
    stem = truncateUtf8Bytes(`_${stem}`, budget).replace(/[.\s]+$/g, '');
  }
  return stem;
}

function safeTitle(value) {
  const core = sanitizeTitleCore(value);
  return fitFilenameStem(core || 'Untitled', '', MAX_FILENAME_BYTES, true);
}

function toVaultWikilink(file) {
  const cleanPath = normalizePath(file.path);
  const stem = cleanPath.replace(/\.md$/i, '');
  const base = typeof file.basename === 'string' ? file.basename : stem.split('/').pop() || '';
  return /\.md$/i.test(base) ? `[[${cleanPath}]]` : `[[${stem}]]`;
}

function resolveRelativePath(rawTarget, fromPath = '') {
  const cleanTarget = String(rawTarget || '').replace(/\\/g, '/').trim();
  if (!cleanTarget) return null;
  const cleanFrom = normalizePath(fromPath || '');
  const baseParts = cleanFrom && cleanFrom.includes('/') ? cleanFrom.split('/').slice(0, -1) : [];
  const stack = cleanTarget.startsWith('/') ? [] : [...baseParts];
  for (const part of cleanTarget.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length === 0) return null;
      stack.pop();
      continue;
    }
    stack.push(part);
  }
  return stack.length ? normalizePath(stack.join('/')) : null;
}

function unescapeWikilinkPath(value) {
  return String(value || '')
    .replace(/\\([\[\]|#^])/g, '$1')
    .replace(/\\/g, '/')
    .trim();
}

function safeDecodeURIComponent(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function stripLinkFragmentAndQuery(raw) {
  let out = String(raw || '');
  const hashIdx = out.indexOf('#');
  if (hashIdx >= 0) out = out.slice(0, hashIdx);
  const queryIdx = out.indexOf('?');
  if (queryIdx >= 0) out = out.slice(0, queryIdx);
  return out;
}

function parseMarkdownLinkDestination(rawInner) {
  const trimmed = String(rawInner || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('<')) {
    const closeIdx = trimmed.indexOf('>');
    if (closeIdx < 0) return '';
    return trimmed.slice(1, closeIdx).trim();
  }
  const titleMatch = trimmed.match(/^([^\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?$/);
  if (titleMatch) return titleMatch[1].trim();
  return trimmed.split(/\s+/)[0].trim();
}

function parseMarkdownLink(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(')')) return null;
  let labelEnd = -1;
  let escaped = false;
  for (let i = 1; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === ']') {
      labelEnd = i;
      break;
    }
  }
  if (labelEnd < 0 || trimmed[labelEnd + 1] !== '(') return null;
  const label = trimmed.slice(1, labelEnd);
  const destStart = labelEnd + 2;
  const inner = trimmed.slice(destStart, -1);
  if (inner.trimStart().startsWith('<')) {
    const trimmedInner = inner.trimStart();
    let angleEnd = -1;
    let esc = false;
    for (let i = 1; i < trimmedInner.length; i++) {
      const ch = trimmedInner[i];
      if (esc) {
        esc = false;
        continue;
      }
      if (ch === '\\') {
        esc = true;
        continue;
      }
      if (ch === '>') {
        angleEnd = i;
        break;
      }
    }
    if (angleEnd < 0) return null;
    const afterAngle = trimmedInner.slice(angleEnd + 1).trim();
    if (afterAngle && !/^(?:"[^"]*"|'[^']*')$/.test(afterAngle)) return null;
    return { label, dest: trimmedInner.slice(1, angleEnd).trim() };
  }
  let depth = 1;
  escaped = false;
  for (let i = destStart; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0 && i !== trimmed.length - 1) return null;
    }
  }
  if (depth !== 0) return null;
  const dest = parseMarkdownLinkDestination(inner);
  return dest ? { label, dest } : null;
}

function isExternalLinkScheme(dest) {
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(dest);
}

function wikilinkTarget(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (trimmed.startsWith('[[') && trimmed.endsWith(']]')) {
    let inner = trimmed.slice(2, -2).trim();
    const pipeIdx = inner.indexOf('|');
    if (pipeIdx >= 0) inner = inner.slice(0, pipeIdx);
    const hashIdx = inner.indexOf('#');
    if (hashIdx >= 0) inner = inner.slice(0, hashIdx);
    return inner.trim();
  }
  const mdLink = parseMarkdownLink(trimmed);
  if (!mdLink || !mdLink.dest) return '';
  if (isExternalLinkScheme(mdLink.dest) || mdLink.dest.startsWith('#')) return '';
  const withoutMeta = stripLinkFragmentAndQuery(mdLink.dest);
  const decoded = safeDecodeURIComponent(withoutMeta).trim();
  if (!decoded) return '';
  return decoded.replace(/\.md$/i, '').trim();
}

function normalizeLinkCompare(target) {
  const clean = target.replace(/\\/g, '/').replace(/\.md$/i, '').trim();
  const parts = clean.split('/');
  return {
    full: clean.toLowerCase(),
    basename: (parts[parts.length - 1] || '').toLowerCase(),
  };
}

function normalizeStringList(value, fieldName = 'property', { strict = false } = {}) {
  if (value === undefined || value === null) return [];
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? [trimmed] : [];
  }
  if (typeof value === 'number') {
    if (Number.isFinite(value)) return [String(value)];
    if (strict) throw new Error(`Property "${fieldName}" has an unsupported structure.`);
    return [];
  }
  if (!Array.isArray(value)) {
    if (strict) throw new Error(`Property "${fieldName}" has an unsupported structure.`);
    return [];
  }
  const result = [];
  for (const item of value) {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed) result.push(trimmed);
    } else if (typeof item === 'number' && Number.isFinite(item)) {
      result.push(String(item));
    } else if (strict) {
      throw new Error(`Property "${fieldName}" has an unsupported structure.`);
    }
  }
  return result;
}

function toStringList(value) {
  return normalizeStringList(value, 'list', { strict: false });
}

function appendRelatedUnique(existing, additions, resolveFn = null, fromPath = '') {
  const result = toStringList(existing);
  const keyFor = entry => {
    if (typeof resolveFn === 'function') {
      const resolved = resolveFn(entry, fromPath);
      if (resolved instanceof TFile) {
        return `path:${normalizePath(resolved.path).toLowerCase()}`;
      }
    }
    const target = wikilinkTarget(entry);
    return target ? `link:${normalizeLinkCompare(target).full}` : `raw:${entry.toLowerCase()}`;
  };
  const seen = new Set(result.map(keyFor));
  for (const raw of additions) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const trimmed = raw.trim();
    const key = keyFor(trimmed);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

function mergeListUnique(existing, additions, keyFn = item => item.toLowerCase()) {
  const result = toStringList(existing);
  const seen = new Set(result.map(keyFn));
  for (const item of toStringList(additions)) {
    const key = keyFn(item);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

function validateTriageMdPath(rawPath) {
  if (typeof rawPath !== 'string') return { ok: false, reason: 'invalid_path' };
  const replaced = rawPath.replace(/\\/g, '/').trim();
  if (!replaced) return { ok: false, reason: 'invalid_path' };
  if (/[\u0000-\u001f\u007f]/.test(replaced)) return { ok: false, reason: 'invalid_path' };
  if (replaced.startsWith('/') || /^[A-Za-z]:/.test(replaced)) {
    return { ok: false, reason: 'invalid_path' };
  }
  const segments = replaced.split('/');
  if (segments.some(seg => seg === '..')) return { ok: false, reason: 'path_traversal' };
  if (segments.some(seg => seg === '.' || seg === '')) return { ok: false, reason: 'invalid_path' };
  const normalized = segments.join('/');
  if (!normalized.toLowerCase().endsWith('.md')) return { ok: false, reason: 'not_markdown' };
  const fileName = segments[segments.length - 1];
  const stem = fileName.slice(0, -3);
  if (!stem) return { ok: false, reason: 'invalid_path' };
  return {
    ok: true,
    path: normalized,
    folder: segments.slice(0, -1).join('/'),
    stem,
  };
}

function isTriageProtectedPath(normalizedPath) {
  const lower = String(normalizedPath || '').toLowerCase();
  if (lower === '00 home.md') return true;
  return TRIAGE_PROTECTED_PREFIXES.some(
    prefix => lower.startsWith(prefix) || lower === prefix.slice(0, -1),
  );
}

function formatTriageTimestamp(now = new Date()) {
  return `${pad4(now.getFullYear())}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}-${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
}

function uniqueSiblingFilePath(fs, path, dir, prefix, ext) {
  const primary = path.join(dir, `${prefix}${ext}`);
  if (!fs.existsSync(primary)) return primary;
  for (let n = 2; Number.isSafeInteger(n); n++) {
    const candidate = path.join(dir, `${prefix}-${n}${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
  throw new Error('Could not find a unique triage output filename.');
}

function cloneDefault(val) {
  if (Array.isArray(val)) return [...val];
  if (val && typeof val === 'object') return { ...val };
  return val;
}

function isEmptyProp(val) {
  if (val === undefined || val === null) return true;
  if (typeof val === 'string') return val.trim() === '';
  if (Array.isArray(val)) return val.length === 0;
  return false;
}

function isSystemOrDashboard(file) {
  if (!(file instanceof TFile)) return true;
  const path = normalizePath(file.path);
  return path.startsWith('99 System/') || DASHBOARDS.includes(path);
}

function normalizeStatus(fm, kind, templateProps) {
  const allowed = STATUS_ENUMS[kind];
  if (!allowed) {
    delete fm.status;
    return;
  }
  const current = typeof fm.status === 'string' ? fm.status.trim() : '';
  if (allowed.includes(current)) {
    fm.status = current;
    return;
  }
  const fallback = typeof templateProps?.status === 'string' ? templateProps.status.trim() : '';
  fm.status = allowed.includes(fallback) ? fallback : allowed[0];
}

function setNoticeMessage(notice, message) {
  if (notice && typeof notice.setMessage === 'function') {
    notice.setMessage(message);
  }
}

function toggleRlmOnLine(line) {
  if (typeof line !== 'string' || !line.trim()) return line;
  if (
    HR_LINE_RE.test(line) ||
    FENCE_LINE_RE.test(line) ||
    MATH_LINE_RE.test(line) ||
    CALLOUT_HEADER_RE.test(line)
  ) {
    return line;
  }
  const match = line.match(RLM_PREFIX_RE);
  const offset = match ? match[1].length : 0;
  if (line.charAt(offset) === RLM) {
    return line.slice(0, offset) + line.slice(offset + 1);
  }
  return line.slice(0, offset) + RLM + line.slice(offset);
}

function stripNonProseTokens(text, { includeUnaliasedWikilinks = false } = {}) {
  let cleaned = String(text || '')
    .replace(/%%[^%]*%%/g, ' ')
    .replace(/(`+)[^\n]*?\1/g, ' ')
    .replace(/\$[^$\n]+\$/g, ' ')
    .replace(/<\/?[A-Za-z][^>]*>/g, ' ')
    .replace(RLM_PREFIX_RE, '')
    .replace(/\\\[[ xX]\\\]/g, ' ')
    .replace(/^\s*\[[ xX]\]\s+/, '');

  cleaned = cleaned.replace(/\[\[[^\]|]+\|([^\]]+)\]\]/g, '$1');
  cleaned = includeUnaliasedWikilinks
    ? cleaned.replace(/\[\[(?:[^\]|]*\/)?([^\]|/]+)\]\]/g, '$1')
    : cleaned.replace(/\[\[[^\]|]+\]\]/g, ' ');

  return cleaned
    .replace(/\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, '$1')
    .replace(/(?:https?|obsidian):\/\/\S+/gi, ' ')
    .replace(/(^|\s)#[A-Za-z0-9_/-]+/g, '$1')
    .replace(/\*\*|__|~~|==|\*/g, '')
    .replace(/[^\p{L}\p{M}\s\u200C\u200D]/gu, ' ');
}

function countMatches(text, regex) {
  const matches = text.match(regex);
  return matches ? matches.length : 0;
}

function isRtlDominantStats(rtlItems, ltrItems, mixedOrRtlItems) {
  const totalDirectionalItems = rtlItems + ltrItems;
  return (
    (rtlItems >= ltrItems && rtlItems > 0) ||
    (mixedOrRtlItems > totalDirectionalItems / 2 && mixedOrRtlItems >= 2)
  );
}

function parseQuotePrefix(line) {
  const match = String(line || '').match(/^(\s*(?:>\s*)*)/);
  const prefix = match ? match[1] : '';
  const depth = prefix ? (prefix.match(/>/g) || []).length : 0;
  const rest = String(line || '').slice(prefix.length);
  const leadingIndent = depth === 0 ? prefix : (prefix.match(/>(\s*)$/)?.[1] ?? '');
  return { depth, leadingIndent, rest };
}

function isListBoundaryLine(line) {
  return (
    HR_LINE_RE.test(line) ||
    FENCE_LINE_RE.test(line) ||
    MATH_LINE_RE.test(line) ||
    TABLE_LINE_RE.test(line) ||
    CALLOUT_HEADER_RE.test(line)
  );
}

function analyzeLineDirection(rawText) {
  if (typeof rawText !== 'string' || !rawText) {
    return { baseDir: null, explicitDir: null, rtlCount: 0, ltrCount: 0, isListItem: false };
  }
  const isListItem = LIST_ITEM_RE.test(rawText);
  const stripped = rawText.replace(RLM_PREFIX_RE, '');
  let explicitDir = null;
  if (stripped.startsWith(RLM)) explicitDir = 'rtl';
  else if (stripped.startsWith(LRM)) explicitDir = 'ltr';

  let cleaned = stripNonProseTokens(stripped, { includeUnaliasedWikilinks: false });
  let rtlCount = countMatches(cleaned, RTL_CHAR_RE);
  let ltrCount = countMatches(cleaned, LTR_CHAR_RE);

  if (rtlCount === 0 && ltrCount === 0) {
    cleaned = stripNonProseTokens(stripped, { includeUnaliasedWikilinks: true });
    rtlCount = countMatches(cleaned, RTL_CHAR_RE);
    ltrCount = countMatches(cleaned, LTR_CHAR_RE);
  }

  let baseDir = null;
  if (explicitDir) {
    baseDir = explicitDir;
  } else if (rtlCount > 0 && ltrCount === 0) {
    baseDir = 'rtl';
  } else if (ltrCount > 0 && rtlCount === 0) {
    baseDir = 'ltr';
  } else if (rtlCount > 0 && ltrCount > 0) {
    const firstStrong = cleaned.match(STRONG_CHAR_RE);
    if (firstStrong && firstStrong[1]) {
      baseDir = 'rtl';
    } else {
      baseDir = rtlCount >= ltrCount ? 'rtl' : 'ltr';
    }
  }

  return { baseDir, explicitDir, rtlCount, ltrCount, isListItem };
}

function detectLineDirection(rawText) {
  return analyzeLineDirection(rawText).baseDir;
}

function computeLineDirections(lines, targetIndices = null, options = null) {
  if (!Array.isArray(lines) || lines.length === 0) return [];
  const forceRtl = Boolean(options?.forceRtl);
  const out = new Array(lines.length).fill(null);
  let start = 0;

  if (typeof lines[0] === 'string' && /^---\s*$/.test(lines[0])) {
    let hasKeyLine = false;
    for (let j = 1; j < lines.length; j++) {
      if (typeof lines[j] === 'string' && /^(?:---|\.\.\.)\s*$/.test(lines[j])) {
        if (hasKeyLine) start = j + 1;
        break;
      }
      if (typeof lines[j] === 'string' && FRONTMATTER_KEY_LINE_RE.test(lines[j])) {
        hasKeyLine = true;
      }
    }
  }

  let fenceChar = '';
  let fenceLen = 0;
  let inMath = false;
  let activeList = null;

  const flushList = () => {
    if (!activeList) return;
    const block = activeList;
    activeList = null;
    if (block.items.length === 0) return;
    if (targetIndices && !block.intersectsTarget) return;

    if (forceRtl) {
      for (const idx of block.items) {
        if (targetIndices && !targetIndices.has(idx)) continue;
        const meta = analyzeLineDirection(lines[idx]);
        out[idx] = meta.explicitDir === 'ltr' ? 'ltr' : 'rtl';
      }
      return;
    }

    const metas = new Array(block.items.length);
    let rtlItems = 0;
    let ltrItems = 0;
    let mixedOrRtlItems = 0;
    for (let k = 0; k < block.items.length; k++) {
      const meta = analyzeLineDirection(lines[block.items[k]]);
      metas[k] = meta;
      if (meta.baseDir === 'rtl') rtlItems++;
      else if (meta.baseDir === 'ltr') ltrItems++;
      if (meta.rtlCount > 0) mixedOrRtlItems++;
    }
    const isRtlDominant = isRtlDominantStats(rtlItems, ltrItems, mixedOrRtlItems);
    for (let k = 0; k < block.items.length; k++) {
      const idx = block.items[k];
      if (targetIndices && !targetIndices.has(idx)) continue;
      const meta = metas[k];
      if (meta.explicitDir) {
        out[idx] = meta.explicitDir;
      } else if (isRtlDominant && meta.rtlCount > 0) {
        out[idx] = 'rtl';
      } else {
        out[idx] = meta.baseDir;
      }
    }
  };

  for (let i = start; i < lines.length; i++) {
    const line = typeof lines[i] === 'string' ? lines[i] : '';

    if (fenceChar) {
      const closeMatch = line.match(/^\s*(?:>\s*)*(`{3,}|~{3,})\s*$/);
      if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
        fenceChar = '';
        fenceLen = 0;
      }
      continue;
    }

    if (inMath) {
      const mathMatch = line.match(MATH_LINE_RE);
      if (mathMatch) {
        if (!line.slice(mathMatch[0].length).includes('$$')) {
          inMath = false;
        }
      } else if (line.includes('$$')) {
        inMath = false;
      }
      continue;
    }

    const fenceOpen = line.match(FENCE_LINE_RE);
    if (fenceOpen) {
      const char = fenceOpen[1][0];
      if (char !== '`' || !line.slice(fenceOpen[0].length).includes('`')) {
        flushList();
        fenceChar = char;
        fenceLen = fenceOpen[1].length;
        continue;
      }
    }

    const mathOpen = line.match(MATH_LINE_RE);
    if (mathOpen) {
      flushList();
      if (!line.slice(mathOpen[0].length).includes('$$')) {
        inMath = true;
      }
      continue;
    }

    if (
      TABLE_LINE_RE.test(line) ||
      CALLOUT_HEADER_RE.test(line) ||
      HR_LINE_RE.test(line)
    ) {
      flushList();
      continue;
    }

    const { depth, leadingIndent, rest } = parseQuotePrefix(line);
    if (rest.trim() === '') {
      if (activeList) {
        if (depth !== activeList.depth) {
          flushList();
        } else {
          activeList.blanks++;
          if (activeList.blanks > 1) flushList();
        }
      }
      continue;
    }

    if (LIST_ITEM_RE.test(line)) {
      if (activeList && activeList.depth === depth) {
        activeList.blanks = 0;
        activeList.minIndent = Math.min(activeList.minIndent, leadingIndent.length);
      } else {
        flushList();
        activeList = {
          depth,
          minIndent: leadingIndent.length,
          items: [],
          blanks: 0,
          intersectsTarget: false,
        };
      }
      activeList.items.push(i);
      if (!targetIndices || targetIndices.has(i)) {
        activeList.intersectsTarget = true;
      }
      continue;
    }

    const isHeading = leadingIndent.length <= 3 && /^#{1,6}\s+/.test(rest);
    if (isHeading) {
      flushList();
    } else if (activeList) {
      if (depth === activeList.depth && leadingIndent.length > activeList.minIndent) {
        activeList.blanks = 0;
      } else {
        flushList();
      }
    }

    if (!targetIndices || targetIndices.has(i)) {
      const meta = analyzeLineDirection(line);
      out[i] = forceRtl ? (meta.explicitDir === 'ltr' ? 'ltr' : 'rtl') : meta.baseDir;
    }
  }

  flushList();
  return out;
}

function extendScanEndForActiveList(doc, maxVisibleLine) {
  const totalLines = typeof doc.lines === 'number' ? doc.lines : maxVisibleLine;
  const scanCap = Math.min(totalLines, maxVisibleLine + MAX_LIST_TAIL_SCAN);
  if (maxVisibleLine >= scanCap) return maxVisibleLine;

  const backCap = Math.max(1, maxVisibleLine - MAX_LIST_TAIL_SCAN);
  const lastText = doc.line(maxVisibleLine).text;
  if (isListBoundaryLine(lastText)) return maxVisibleLine;

  const lastParsed = parseQuotePrefix(lastText);
  let activeDepth = lastParsed.depth;
  let activeMinIndent = 0;
  let inListTail = false;
  let blanks = 0;

  if (LIST_ITEM_RE.test(lastText)) {
    inListTail = true;
    activeMinIndent = lastParsed.leadingIndent.length;
  } else {
    const startBlank = lastParsed.rest.trim() === '';
    if (startBlank || lastParsed.leadingIndent.length > 0) {
      let seenBlank = startBlank ? 1 : 0;
      for (let lineNo = maxVisibleLine - 1; lineNo >= backCap; lineNo--) {
        const prevText = doc.line(lineNo).text;
        if (isListBoundaryLine(prevText)) break;
        const prevParsed = parseQuotePrefix(prevText);
        if (prevParsed.depth !== activeDepth) break;
        if (prevParsed.rest.trim() === '') {
          seenBlank++;
          if (seenBlank > 1) break;
          continue;
        }
        if (LIST_ITEM_RE.test(prevText)) {
          inListTail = true;
          activeMinIndent = prevParsed.leadingIndent.length;
          blanks = seenBlank;
          break;
        }
        if (prevParsed.leadingIndent.length === 0) break;
        if (/^#{1,6}\s+/.test(prevParsed.rest) && prevParsed.leadingIndent.length <= 3) break;
        seenBlank = 0;
      }
    }
  }

  if (!inListTail) return maxVisibleLine;

  let scanEndLine = maxVisibleLine;
  for (let lineNo = maxVisibleLine + 1; lineNo <= scanCap; lineNo++) {
    const text = doc.line(lineNo).text;
    if (isListBoundaryLine(text)) break;
    const parsed = parseQuotePrefix(text);
    if (parsed.depth !== activeDepth) break;
    if (parsed.rest.trim() === '') {
      blanks++;
      if (blanks > 1) break;
      scanEndLine = lineNo;
      continue;
    }
    blanks = 0;
    if (LIST_ITEM_RE.test(text)) {
      activeMinIndent = Math.min(activeMinIndent, parsed.leadingIndent.length);
      scanEndLine = lineNo;
      continue;
    }
    if (
      parsed.leadingIndent.length > activeMinIndent &&
      !(parsed.leadingIndent.length <= 3 && /^#{1,6}\s+/.test(parsed.rest))
    ) {
      scanEndLine = lineNo;
      continue;
    }
    break;
  }

  return scanEndLine;
}

function matchesSkipNode(node) {
  if (!node || node.nodeType !== 1) return false;
  if (typeof node.matches === 'function') {
    return node.matches(READING_SKIP_SELECTOR);
  }
  const tag = String(node.tagName || '').toLowerCase();
  if (tag === 'pre' || tag === 'code' || tag === 'mjx-container' || tag === 'table') return true;
  const cls = node.classList;
  if (!cls) return false;
  return (
    cls.contains('bases-view') ||
    cls.contains('bases-table') ||
    cls.contains('metadata-container') ||
    cls.contains('ivium-capture-buttons') ||
    cls.contains('math') ||
    cls.contains('callout-title')
  );
}

function isInsideReadingSkip(node) {
  if (!node) return false;
  if (typeof node.closest === 'function') {
    return Boolean(node.closest(READING_SKIP_SELECTOR));
  }
  for (let cur = node; cur; cur = cur.parentElement || cur.parentNode) {
    if (matchesSkipNode(cur)) return true;
  }
  return false;
}

function isAliasedInternalLink(el) {
  const dataHref = (el.getAttribute?.('data-href') ?? el.dataset?.href ?? '').trim();
  if (!dataHref) return false;
  const text = (el.textContent || '').trim();
  if (!text) return false;
  const cleanHref = dataHref.replace(/\\/g, '/').replace(/\.md(?=#|$)/i, '');
  const noHash = cleanHref.split('#')[0];
  const noHashBase = (noHash.split('/').pop() || '').trim();
  const fullBase = (cleanHref.split('/').pop() || '').trim();
  const candidates = new Set([
    dataHref,
    cleanHref,
    noHash,
    noHashBase,
    fullBase,
    cleanHref.replace('#', ' > '),
    fullBase.replace('#', ' > '),
  ]);
  if (cleanHref.startsWith('#')) {
    candidates.add(cleanHref.slice(1));
    candidates.add(`> ${cleanHref.slice(1)}`);
  }
  return !candidates.has(text);
}

function hasAncestorClass(node, className) {
  if (!node) return false;
  if (typeof node.closest === 'function') {
    if (node.closest(`.${className}`)) return true;
  }
  for (let cur = node; cur; cur = cur.parentElement || cur.parentNode) {
    if (cur.classList?.contains?.(className)) return true;
  }
  return false;
}

function setNodeBidiDir(node, dir) {
  if (!node) return;
  if (dir === 'rtl') {
    node.setAttribute?.('dir', 'rtl');
    node.classList?.add('ivium-bidi-rtl');
    node.classList?.remove('ivium-bidi-ltr');
  } else if (dir === 'ltr') {
    node.setAttribute?.('dir', 'ltr');
    node.classList?.add('ivium-bidi-ltr');
    node.classList?.remove('ivium-bidi-rtl');
  } else {
    node.removeAttribute?.('dir');
    node.classList?.remove('ivium-bidi-rtl');
    node.classList?.remove('ivium-bidi-ltr');
  }
}

function getDirectChildrenByTag(parent, tagName) {
  const out = [];
  const target = tagName.toLowerCase();
  const children = parent?.childNodes;
  if (!children) return out;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child && child.nodeType === 1 && String(child.tagName || '').toLowerCase() === target) {
      out.push(child);
    }
  }
  return out;
}

function querySelfAndDescendants(root, selector) {
  const out = [];
  if (!root) return out;
  if (typeof root.matches === 'function' && root.matches(selector)) {
    out.push(root);
  }
  if (typeof root.querySelectorAll === 'function') {
    for (const node of root.querySelectorAll(selector)) {
      out.push(node);
    }
  }
  return out;
}

function collectReadingText(root, includeUnaliasedInternalLinks, { skipBlockquote = false } = {}) {
  const parts = [];
  const visit = node => {
    if (!node) return;
    if (node.nodeType === 3) {
      if (node.nodeValue) parts.push(node.nodeValue);
      return;
    }
    if (node.nodeType !== 1) return;
    if (node !== root) {
      const tag = String(node.tagName || '').toLowerCase();
      if (
        tag === 'ul' ||
        tag === 'ol' ||
        tag === 'pre' ||
        tag === 'code' ||
        tag === 'mjx-container' ||
        (skipBlockquote && tag === 'blockquote')
      ) {
        return;
      }
      if (node.classList?.contains('math')) return;
      if (tag === 'a') {
        if (node.classList?.contains('tag')) return;
        if (
          node.classList?.contains('internal-link') &&
          !includeUnaliasedInternalLinks &&
          !isAliasedInternalLink(node)
        ) {
          return;
        }
      }
    }
    const children = node.childNodes;
    if (!children) return;
    for (let i = 0; i < children.length; i++) {
      visit(children[i]);
    }
  };
  visit(root);
  return parts.join('');
}

function analyzeReadingNode(node, options = undefined) {
  let meta = analyzeLineDirection(collectReadingText(node, false, options));
  if (!meta.baseDir && !meta.explicitDir) {
    meta = analyzeLineDirection(collectReadingText(node, true, options));
  }
  return meta;
}

function collectBlockquoteItemMetas(blockquoteEl) {
  const metas = [];
  const children = blockquoteEl?.childNodes;
  if (children) {
    let inlineBuf = '';
    const flushInline = () => {
      if (inlineBuf.trim()) {
        const meta = analyzeLineDirection(inlineBuf);
        if (meta.baseDir || meta.explicitDir) metas.push(meta);
      }
      inlineBuf = '';
    };
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (!child) continue;
      if (child.nodeType === 3) {
        inlineBuf += child.nodeValue || '';
        continue;
      }
      if (child.nodeType !== 1) continue;
      const tag = String(child.tagName || '').toLowerCase();
      if (tag === 'blockquote' || tag === 'pre' || tag === 'code' || tag === 'mjx-container') {
        flushInline();
        continue;
      }
      if (child.classList?.contains?.('math') || matchesSkipNode(child)) {
        flushInline();
        continue;
      }
      if (tag === 'p' || /^h[1-6]$/.test(tag)) {
        flushInline();
        const meta = analyzeReadingNode(child, { skipBlockquote: true });
        if (meta.baseDir || meta.explicitDir) metas.push(meta);
        continue;
      }
      if (tag === 'ul' || tag === 'ol') {
        flushInline();
        for (const li of getDirectChildrenByTag(child, 'li')) {
          const meta = analyzeReadingNode(li, { skipBlockquote: true });
          if (meta.baseDir || meta.explicitDir) metas.push(meta);
        }
        continue;
      }
      inlineBuf += collectReadingText(child, false, { skipBlockquote: true });
    }
    flushInline();
  }
  if (metas.length === 0) {
    const fallback = analyzeReadingNode(blockquoteEl, { skipBlockquote: true });
    if (fallback.baseDir || fallback.explicitDir) metas.push(fallback);
  }
  return metas;
}

function applyReadingAutoBidi(el) {
  if (!el) return;
  const listNodes = querySelfAndDescendants(el, READING_LIST_SELECTOR);
  const quoteNodes = querySelfAndDescendants(el, READING_QUOTE_SELECTOR);
  const targetNodes = querySelfAndDescendants(el, READING_TARGET_SELECTOR);

  if (hasAncestorClass(el, 'ivium-ltr')) {
    for (const node of [...listNodes, ...quoteNodes, ...targetNodes]) {
      if (isInsideReadingSkip(node)) continue;
      setNodeBidiDir(node, null);
    }
    return;
  }

  const forceRtl = hasAncestorClass(el, 'ivium-rtl');
  const handledLis = new Set();
  const rtlPromotedLis = new Set();

  for (const listEl of listNodes) {
    if (isInsideReadingSkip(listEl)) continue;
    const directLis = getDirectChildrenByTag(listEl, 'li');
    if (directLis.length === 0) {
      setNodeBidiDir(listEl, forceRtl ? 'rtl' : null);
      continue;
    }
    const metas = new Array(directLis.length);
    let rtlItems = 0;
    let ltrItems = 0;
    let mixedOrRtlItems = 0;
    let explicitLtrItems = 0;
    for (let i = 0; i < directLis.length; i++) {
      const meta = analyzeReadingNode(directLis[i]);
      metas[i] = meta;
      if (meta.baseDir === 'rtl') rtlItems++;
      else if (meta.baseDir === 'ltr') ltrItems++;
      if (meta.rtlCount > 0) mixedOrRtlItems++;
      if (meta.explicitDir === 'ltr') explicitLtrItems++;
    }

    if (forceRtl) {
      setNodeBidiDir(listEl, explicitLtrItems === directLis.length ? 'ltr' : 'rtl');
      for (let i = 0; i < directLis.length; i++) {
        const li = directLis[i];
        const meta = metas[i];
        setNodeBidiDir(li, meta.explicitDir === 'ltr' ? 'ltr' : 'rtl');
        handledLis.add(li);
      }
      continue;
    }

    const isRtlDominant = isRtlDominantStats(rtlItems, ltrItems, mixedOrRtlItems);
    if (isRtlDominant) {
      setNodeBidiDir(listEl, 'rtl');
    } else if (ltrItems > 0) {
      setNodeBidiDir(listEl, 'ltr');
    } else {
      setNodeBidiDir(listEl, null);
    }

    for (let i = 0; i < directLis.length; i++) {
      const li = directLis[i];
      const meta = metas[i];
      if (meta.explicitDir) {
        setNodeBidiDir(li, meta.explicitDir);
      } else if (isRtlDominant && meta.rtlCount > 0) {
        setNodeBidiDir(li, 'rtl');
        rtlPromotedLis.add(li);
      } else {
        setNodeBidiDir(li, meta.baseDir);
      }
      handledLis.add(li);
    }
  }

  for (const bq of quoteNodes) {
    if (isInsideReadingSkip(bq)) continue;
    const metas = collectBlockquoteItemMetas(bq);
    let rtlItems = 0;
    let ltrItems = 0;
    let mixedOrRtlItems = 0;
    let explicitLtrItems = 0;
    for (const meta of metas) {
      if (meta.baseDir === 'rtl') rtlItems++;
      else if (meta.baseDir === 'ltr') ltrItems++;
      if (meta.rtlCount > 0) mixedOrRtlItems++;
      if (meta.explicitDir === 'ltr') explicitLtrItems++;
    }
    if (forceRtl) {
      setNodeBidiDir(bq, metas.length > 0 && explicitLtrItems === metas.length ? 'ltr' : 'rtl');
    } else if (isRtlDominantStats(rtlItems, ltrItems, mixedOrRtlItems)) {
      setNodeBidiDir(bq, 'rtl');
    } else if (ltrItems > 0) {
      setNodeBidiDir(bq, 'ltr');
    } else {
      setNodeBidiDir(bq, null);
    }
  }

  for (const node of targetNodes) {
    if (isInsideReadingSkip(node)) continue;
    if (handledLis.has(node)) continue;
    const meta = analyzeReadingNode(node);
    if (forceRtl) {
      if (meta.explicitDir === 'ltr') setNodeBidiDir(node, 'ltr');
      else if (meta.baseDir || meta.explicitDir || String(node.textContent || '').trim()) {
        setNodeBidiDir(node, 'rtl');
      } else {
        setNodeBidiDir(node, null);
      }
      continue;
    }
    if (meta.explicitDir) {
      setNodeBidiDir(node, meta.explicitDir);
      continue;
    }
    const parent = node.parentElement || node.parentNode;
    if (
      String(node.tagName || '').toLowerCase() === 'p' &&
      parent &&
      rtlPromotedLis.has(parent) &&
      meta.rtlCount > 0
    ) {
      setNodeBidiDir(node, 'rtl');
      continue;
    }
    setNodeBidiDir(node, meta.baseDir);
  }
}

function createAutoBidiEditorExtension() {
  try {
    const { ViewPlugin, Decoration } = require('@codemirror/view');
    const { RangeSetBuilder } = require('@codemirror/state');
    if (!ViewPlugin || !Decoration || !RangeSetBuilder) return null;

    const rtlLineDeco = Decoration.line({
      attributes: { dir: 'rtl', class: 'ivium-bidi-rtl' },
    });
    const ltrLineDeco = Decoration.line({
      attributes: { dir: 'ltr', class: 'ivium-bidi-ltr' },
    });

    const getModeFlags = view => {
      const dom = view?.dom;
      const forceLtr = hasAncestorClass(dom, 'ivium-ltr');
      const forceRtl = !forceLtr && hasAncestorClass(dom, 'ivium-rtl');
      return { forceLtr, forceRtl };
    };

    const buildDecorations = (view, flags = getModeFlags(view)) => {
      if (flags.forceLtr) return Decoration.none;
      const visibleRanges = view?.visibleRanges || [];
      const doc = view?.state?.doc;
      if (!doc || !visibleRanges.length) return Decoration.none;

      const visibleLines = new Set();
      let maxVisibleLine = 0;
      for (const range of visibleRanges) {
        const startLine = doc.lineAt(range.from).number;
        const endLine = doc.lineAt(range.to).number;
        if (endLine > maxVisibleLine) maxVisibleLine = endLine;
        for (let lineNo = startLine; lineNo <= endLine; lineNo++) {
          visibleLines.add(lineNo - 1);
        }
      }
      if (maxVisibleLine === 0 || visibleLines.size === 0) return Decoration.none;

      const scanEndLine = extendScanEndForActiveList(doc, maxVisibleLine);
      const lines = new Array(scanEndLine);
      for (let lineNo = 1; lineNo <= scanEndLine; lineNo++) {
        lines[lineNo - 1] = doc.line(lineNo).text;
      }
      const directions = computeLineDirections(
        lines,
        visibleLines,
        flags.forceRtl ? { forceRtl: true } : null,
      );

      const builder = new RangeSetBuilder();
      const sortedVisibleLines = Array.from(visibleLines).sort((a, b) => a - b);
      for (const idx of sortedVisibleLines) {
        const dir = directions[idx];
        if (!dir) continue;
        const line = doc.line(idx + 1);
        builder.add(line.from, line.from, dir === 'rtl' ? rtlLineDeco : ltrLineDeco);
      }
      return builder.finish();
    };

    return ViewPlugin.fromClass(
      class {
        constructor(view) {
          const flags = getModeFlags(view);
          this.forceLtr = flags.forceLtr;
          this.forceRtl = flags.forceRtl;
          this.decorations = buildDecorations(view, flags);
        }

        update(update) {
          const flags = getModeFlags(update.view);
          const modeChanged = flags.forceLtr !== this.forceLtr || flags.forceRtl !== this.forceRtl;
          if (update.docChanged || update.viewportChanged || modeChanged) {
            this.forceLtr = flags.forceLtr;
            this.forceRtl = flags.forceRtl;
            this.decorations = buildDecorations(update.view, flags);
          }
        }
      },
      {
        decorations: instance => instance.decorations,
      },
    );
  } catch {
    return null;
  }
}

class Picker extends SuggestModal {
  constructor(app, items, label) {
    super(app);
    this.items = items.map(item => ({ item, key: searchKey(item.searchText ?? item.label) }));
    this.setPlaceholder(label);
    this.settled = false;
    this.result = new Promise(resolve => {
      this.resolve = resolve;
    });
  }

  getSuggestions(query) {
    const key = searchKey(query);
    return this.items.filter(entry => entry.key.includes(key)).map(entry => entry.item);
  }

  renderSuggestion(item, el) {
    el.setText(item.label);
  }

  onChooseSuggestion(item) {
    this.settled = true;
    this.resolve(item.value);
  }

  onClose() {
    setTimeout(() => {
      if (!this.settled) {
        this.settled = true;
        this.resolve(null);
      }
    }, 0);
  }
}

class TitleModal extends Modal {
  constructor(app, { title, placeholder = 'Note title...', initialValue = '' }) {
    super(app);
    this.modalTitle = title;
    this.placeholder = placeholder;
    this.initialValue = initialValue;
    this.settled = false;
    this.result = new Promise(resolve => {
      this.resolve = resolve;
    });
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl('h3', { text: this.modalTitle });

    const input = contentEl.createEl('input', {
      type: 'text',
      value: this.initialValue,
      placeholder: this.placeholder,
    });
    input.style.width = '100%';
    input.style.marginBottom = '12px';

    const actions = contentEl.createDiv();
    actions.style.display = 'flex';
    actions.style.justifyContent = 'flex-end';
    actions.style.gap = '8px';

    const cancelBtn = actions.createEl('button', { text: 'Cancel' });
    const createBtn = actions.createEl('button', { text: 'Create', cls: 'mod-cta' });

    const submit = () => {
      if (!sanitizeTitleCore(input.value)) {
        new Notice('Please enter a valid note title.');
        input.focus();
        return;
      }
      const cleaned = safeTitle(input.value);
      this.settled = true;
      this.resolve(cleaned);
      this.close();
    };

    const cancel = () => {
      this.settled = true;
      this.resolve(null);
      this.close();
    };

    createBtn.addEventListener('click', submit);
    cancelBtn.addEventListener('click', cancel);
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        submit();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        cancel();
      }
    });

    input.focus();
    const len = input.value.length;
    input.setSelectionRange?.(len, len);
  }

  onClose() {
    this.contentEl.empty();
    if (!this.settled) {
      this.settled = true;
      this.resolve(null);
    }
  }
}

module.exports = class Capture extends Plugin {
  onload() {
    this._unloaded = false;
    this._pendingTimers = new Set();
    this._timerResolvers = new Map();
    this._activeChildren = new Set();
    this._activeNotices = new Set();
    this.creationQueue = Promise.resolve();
    this.dashboardUpdates = new Set();
    this.expandingFiles = new Set();
    this.activePdfExtractions = new Set();
    this.applyingTriagePlan = false;

    const { workspace, vault } = this.app;
    const activePath = () => workspace.getActiveFile()?.path;

    for (const [kind, spec] of Object.entries(K)) {
      this.addCommand({
        id: spec.commandId,
        name: spec.label,
        callback: () => this.request(kind, activePath()),
        hotkeys: kind === 'exercise' ? [{ modifiers: ['Mod', 'Alt'], key: 'e' }] : [],
      });
    }

    const stream = () => this.streamCapture();
    const commands = [
      ['stream-capture', ACTION_LABELS.stream, stream],
      ['expand-note', ACTION_LABELS.expand, () => this.expand(workspace.getActiveFile())],
      ['resume-work', ACTION_LABELS.resume, () => this.resume()],
      ['show-properties', ACTION_LABELS.properties, () => this.properties(activePath())],
    ];
    for (const [id, name, action] of commands) {
      this.addCommand({ id, name, callback: () => this.run(action) });
    }

    this.addCommand({
      id: 'insert-rlm',
      name: 'Insert RLM',
      editorCallback: editor => this.toggleRlm(editor),
    });

    const bidiExtension = createAutoBidiEditorExtension();
    if (bidiExtension) {
      this.registerEditorExtension?.(bidiExtension);
    }
    this.registerMarkdownPostProcessor?.(el => applyReadingAutoBidi(el));

    this.addRibbonIcon('zap', 'OBSIVIUM — Quick Capture', () => this.run(stream));

    const preview = file => this.previewDashboards(file).catch(() => {});
    this.registerEvent(
      workspace.on('file-open', file => {
        this.remember(file);
        preview(file);
      }),
    );
    this.registerEvent(
      workspace.on('active-leaf-change', leaf => {
        if (leaf?.view?.file) preview(leaf.view.file);
      }),
    );
    workspace.onLayoutReady?.(() => preview());
    this.registerEvent(vault.on('rename', (file, oldPath) => this.renameLastPath(file, oldPath)));

    if (Platform?.isDesktopApp) {
      this.addCommand({
        id: 'apply-triage-plan',
        name: 'Apply Triage Plan',
        callback: () => {
          void this.run(() => this.applyTriagePlan());
        },
      });
    }

    if (this.hasStandalonePdfExtractor()) {
      this.addCommand({
        id: 'extract-pdf-md',
        name: 'Extract PDF Text',
        callback: () => {
          void this.run(() => this.pickAndExtractPdf());
        },
      });
      this.registerEvent(
        workspace.on('file-menu', (menu, file) => {
          if (!(file instanceof TFile) || file.extension?.toLowerCase() !== 'pdf') return;
          menu.addItem(item => {
            item
              .setTitle('Extract PDF Text')
              .setIcon('file-text')
              .onClick(() => {
                void this.run(() => this.extractPdf(file));
              });
          });
        }),
      );
    }

    this.registerMarkdownCodeBlockProcessor('ivium-create', (source, el, ctx) => {
      const actions = {
        expand: () => this.expand(vault.getAbstractFileByPath(ctx.sourcePath)),
        resume: () => this.resume(),
        properties: () => this.properties(ctx.sourcePath),
        stream,
      };
      el.addClass('ivium-capture-buttons');
      for (const token of source.trim().split(/\s+/)) {
        if (!token) continue;
        const key = token.toLowerCase();
        const kind = resolveKind(token);
        if (!kind && !Object.hasOwn(actions, key)) continue;
        const text = kind ? K[kind].label : ACTION_LABELS[key];
        const button = el.createEl('button', { text });
        button.addEventListener('click', async () => {
          button.disabled = true;
          try {
            await this.run(kind ? () => this.request(kind, ctx.sourcePath) : actions[key]);
          } finally {
            button.disabled = false;
          }
        });
      }
    });
  }

  delay(ms) {
    if (this._unloaded) return Promise.resolve();
    return new Promise(resolve => {
      const finish = () => {
        this._pendingTimers?.delete(id);
        this._timerResolvers?.delete(id);
        resolve();
      };
      const id = setTimeout(finish, ms);
      this._pendingTimers?.add(id);
      this._timerResolvers?.set(id, finish);
    });
  }

  onunload() {
    this._unloaded = true;
    if (this._pendingTimers) {
      for (const id of this._pendingTimers) {
        clearTimeout(id);
        this._timerResolvers?.get(id)?.();
      }
      this._pendingTimers.clear();
    }
    this._timerResolvers?.clear();
    if (this._activeChildren) {
      for (const child of this._activeChildren) {
        try {
          child?.kill?.();
        } catch {
          // ignore kill errors during unload
        }
      }
      this._activeChildren.clear();
    }
    if (this._activeNotices) {
      for (const notice of this._activeNotices) {
        try {
          notice?.hide?.();
        } catch {
          // ignore hide errors during unload
        }
      }
      this._activeNotices.clear();
    }
  }

  async run(action) {
    try {
      return await action();
    } catch (error) {
      if (!this._unloaded) new Notice(error?.message || String(error));
      return null;
    }
  }

  collectRlmSkippedLines(editor, maxLine) {
    const skipped = new Set();
    const total = typeof editor.lineCount === 'function' ? editor.lineCount() : null;
    const lineAt = n => {
      if (n < 0 || (total !== null && n >= total)) return undefined;
      return editor.getLine(n);
    };

    let start = 0;
    const first = lineAt(0);
    if (typeof first === 'string' && /^---\s*$/.test(first)) {
      let hasKeyLine = false;
      for (let j = 1; ; j++) {
        const line = lineAt(j);
        if (typeof line !== 'string') break;
        if (/^(?:---|\.\.\.)\s*$/.test(line)) {
          if (hasKeyLine) {
            for (let k = 0; k <= j; k++) skipped.add(k);
            start = j + 1;
          }
          break;
        }
        if (FRONTMATTER_KEY_LINE_RE.test(line)) {
          hasKeyLine = true;
        }
      }
    }

    let fenceChar = '';
    let fenceLen = 0;
    let inMath = false;

    for (let i = start; i <= maxLine; i++) {
      const line = lineAt(i);
      if (typeof line !== 'string') break;

      if (fenceChar) {
        skipped.add(i);
        const closeMatch = line.match(/^\s*(?:>\s*)*(`{3,}|~{3,})\s*$/);
        if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
          fenceChar = '';
          fenceLen = 0;
        }
        continue;
      }

      if (inMath) {
        skipped.add(i);
        const mathMatch = line.match(MATH_LINE_RE);
        if (mathMatch) {
          if (!line.slice(mathMatch[0].length).includes('$$')) {
            inMath = false;
          }
        } else if (line.includes('$$')) {
          inMath = false;
        }
        continue;
      }

      const fenceOpen = line.match(FENCE_LINE_RE);
      if (fenceOpen) {
        const char = fenceOpen[1][0];
        if (char !== '`' || !line.slice(fenceOpen[0].length).includes('`')) {
          skipped.add(i);
          fenceChar = char;
          fenceLen = fenceOpen[1].length;
          continue;
        }
      }

      const mathOpen = line.match(MATH_LINE_RE);
      if (mathOpen) {
        skipped.add(i);
        if (!line.slice(mathOpen[0].length).includes('$$')) {
          inMath = true;
        }
        continue;
      }

      if (!line.trim() || HR_LINE_RE.test(line) || CALLOUT_HEADER_RE.test(line)) {
        skipped.add(i);
      }
    }

    return skipped;
  }

  toggleRlm(editor) {
    if (!editor) return false;
    const from = editor.getCursor('from');
    const to = editor.getCursor('to');
    let endLine = to.line;
    if (to.line > from.line && to.ch === 0) {
      endLine = to.line - 1;
    }
    const skipped = this.collectRlmSkippedLines(editor, endLine);
    for (let lineNo = from.line; lineNo <= endLine; lineNo++) {
      if (skipped.has(lineNo)) continue;
      const line = editor.getLine(lineNo);
      const updated = toggleRlmOnLine(line);
      if (updated !== line) {
        if (typeof editor.replaceRange === 'function') {
          editor.replaceRange(updated, { line: lineNo, ch: 0 }, { line: lineNo, ch: line.length });
        } else if (typeof editor.setLine === 'function') {
          editor.setLine(lineNo, updated);
        }
      }
    }
    return true;
  }

  mainLeaf() {
    const { workspace } = this.app;
    return workspace.getMostRecentLeaf?.() || workspace.getLeaf(false);
  }

  async previewDashboards(file) {
    if (file && !DASHBOARDS.includes(file.path)) return;
    for (const leaf of this.app.workspace.getLeavesOfType?.('markdown') || []) {
      const path = leaf.view?.file?.path;
      if (
        !(leaf.view instanceof MarkdownView) ||
        !DASHBOARDS.includes(path) ||
        (file && file.path !== path) ||
        this.dashboardUpdates.has(leaf)
      ) {
        continue;
      }
      const state = leaf.getViewState?.();
      if (!state || state.state?.mode === 'preview') continue;
      this.dashboardUpdates.add(leaf);
      try {
        await leaf.setViewState({ ...state, state: { ...state.state, mode: 'preview' } });
      } finally {
        this.dashboardUpdates.delete(leaf);
      }
    }
  }

  lastPath() {
    try {
      return this.app.loadLocalStorage?.(LAST_PATH);
    } catch {
      return null;
    }
  }

  remember(file) {
    if (
      !isMarkdownFile(file) ||
      isSystemOrDashboard(file) ||
      file.path.startsWith(`${INBOX}/`) ||
      this.lastPath() === file.path
    ) {
      return;
    }
    const fm = this.fm(file);
    if (fm.type === 'hub' || fm.capture_kind === 'inbox') return;
    this.storeLastPath(file.path);
  }

  storeLastPath(path) {
    try {
      this.app.saveLocalStorage?.(LAST_PATH, path);
    } catch {
      new Notice('Could not save last note location.');
    }
  }

  renameLastPath(file, oldPath) {
    if (file instanceof TFile && !isMarkdownFile(file)) return;
    const path = this.lastPath();
    if (path === oldPath) {
      this.storeLastPath(file.path);
    } else if (typeof path === 'string' && path.startsWith(oldPath + '/')) {
      this.storeLastPath(file.path + path.slice(oldPath.length));
    }
  }

  async resume() {
    const path = this.lastPath();
    const file = path && this.app.vault.getAbstractFileByPath(path);
    if (!isMarkdownFile(file)) {
      new Notice('No recent work note is recorded yet; open a note first.');
      return null;
    }
    await this.mainLeaf().openFile(file, { state: { mode: 'source' } });
    return file;
  }

  async properties(path) {
    const { vault, workspace } = this.app;
    const file = path && vault.getAbstractFileByPath(path);
    if (!isMarkdownFile(file)) throw new Error('Open a Markdown note first.');
    if (workspace.getActiveFile()?.path !== file.path) await this.mainLeaf().openFile(file);
    const leaf = workspace.getLeavesOfType('file-properties')[0] || workspace.getRightLeaf(false);
    if (!leaf) throw new Error('Right sidebar is unavailable; open Properties manually.');
    await leaf.setViewState({ type: 'file-properties', active: true });
    await workspace.revealLeaf(leaf);
    if (leaf.view?.getViewType() !== 'file-properties') {
      new Notice('Enable the core Properties view plugin in Obsidian settings.');
    }
  }

  fm(file) {
    return isMarkdownFile(file) ? this.app.metadataCache.getFileCache(file)?.frontmatter || {} : {};
  }

  async readProperties(file, { strict = false } = {}) {
    if (!isMarkdownFile(file)) return {};
    let text;
    try {
      text = await this.app.vault.read(file);
    } catch (error) {
      if (strict) {
        throw new Error(
          `Could not read "${file.path}" reliably: ${error?.message || String(error)}`,
        );
      }
      return this.app.metadataCache.getFileCache(file)?.frontmatter || {};
    }
    if (strict) {
      const parsed = this.parseExpandNoteContent(text);
      if (!parsed.ok) {
        throw new Error(`Could not parse frontmatter in "${file.path}": ${parsed.error}`);
      }
      return parsed.props;
    }
    try {
      const header = text.replace(/^\uFEFF/, '').match(FRONTMATTER);
      return header ? parseYaml(header[1] || '') || {} : {};
    } catch {
      return this.app.metadataCache.getFileCache(file)?.frontmatter || {};
    }
  }

  resolveVaultFile(linkText, fromPath = '') {
    const clean = unescapeWikilinkPath(linkText);
    if (!clean) return null;
    const direct = this.app.metadataCache?.getFirstLinkpathDest?.(clean, fromPath);
    if (direct instanceof TFile) return direct;
    const byPath = this.app.vault.getAbstractFileByPath(normalizePath(clean));
    return byPath instanceof TFile ? byPath : null;
  }

  resolveLinkFile(value, fromPath = '') {
    const target = wikilinkTarget(value);
    if (!target) return null;
    const raw = unescapeWikilinkPath(target);
    if (!raw || raw === '.' || raw === '..' || raw.endsWith('/')) return null;
    const isExplicitRelative =
      raw === '.' || raw === '..' || raw.startsWith('./') || raw.startsWith('../');
    const mdFiles = this.app.vault.getMarkdownFiles();

    const matchExactVaultPath = vaultRel => {
      const clean = normalizePath(vaultRel);
      if (!clean) return null;
      const candidate = clean.toLowerCase().endsWith('.md') ? clean : `${clean}.md`;
      const byPath = this.app.vault.getAbstractFileByPath(candidate);
      if (isMarkdownFile(byPath)) return byPath;
      const lowerNoExt = clean.replace(/\.md$/i, '').toLowerCase();
      const matches = mdFiles.filter(
        f => normalizePath(f.path).replace(/\.md$/i, '').toLowerCase() === lowerNoExt,
      );
      return matches.length === 1 ? matches[0] : null;
    };

    if (isExplicitRelative) {
      const resolvedRel = resolveRelativePath(raw, fromPath);
      return resolvedRel ? matchExactVaultPath(resolvedRel) : null;
    }

    const clean = resolveRelativePath(raw, '');
    if (!clean) return null;
    const noExt = clean.replace(/\.md$/i, '');

    if (noExt.includes('/')) {
      const exact = matchExactVaultPath(clean);
      if (exact) return exact;
      const lowerNoExt = noExt.toLowerCase();
      const suffixMatches = mdFiles.filter(f => {
        const fNoExt = normalizePath(f.path).replace(/\.md$/i, '').toLowerCase();
        return fNoExt === lowerNoExt || fNoExt.endsWith(`/${lowerNoExt}`);
      });
      return suffixMatches.length === 1 ? suffixMatches[0] : null;
    }

    const baseLower = noExt.toLowerCase();
    const matches = mdFiles.filter(f => f.basename.toLowerCase() === baseLower);
    return matches.length === 1 ? matches[0] : null;
  }

  linksMatchCourse(linkValue, courseFile, fromPath = '') {
    if (typeof linkValue !== 'string' || !linkValue.trim()) return false;
    const resolved = this.resolveLinkFile(linkValue, fromPath);
    if (resolved instanceof TFile) {
      return resolved.path === courseFile.path;
    }
    const rawTarget = wikilinkTarget(linkValue);
    if (!rawTarget) return false;
    const norm = normalizeLinkCompare(unescapeWikilinkPath(rawTarget));
    const courseNoExt = normalizePath(courseFile.path).replace(/\.md$/i, '').toLowerCase();
    return norm.full === courseNoExt;
  }

  parsePositiveSessionNo(rawValue) {
    const num =
      typeof rawValue === 'string'
        ? Number(digits(rawValue).trim())
        : rawValue;
    return typeof num === 'number' && Number.isInteger(num) && num > 0 ? num : null;
  }

  async collectCourseSessionNumbers(courseFile, excludePath = '') {
    if (!isMarkdownFile(courseFile)) return [];
    const numbers = [];
    for (const file of this.app.vault.getMarkdownFiles()) {
      if (!file.path.startsWith(`${SESSIONS_FOLDER}/`)) continue;
      if (excludePath && file.path === excludePath) continue;
      const props = await this.readProperties(file, { strict: true });
      if (props.type !== 'session') continue;
      const courses = toStringList(props.course);
      if (!courses.some(entry => this.linksMatchCourse(entry, courseFile, file.path))) continue;
      const num = this.parsePositiveSessionNo(props.session_no);
      if (num !== null) numbers.push(num);
    }
    return numbers;
  }

  async nextSessionNumber(courseFile, excludePath = '') {
    if (!isMarkdownFile(courseFile)) return 1;
    const numbers = await this.collectCourseSessionNumbers(courseFile, excludePath);
    return numbers.reduce((maxNo, num) => Math.max(maxNo, num), 0) + 1;
  }

  async hasOtherSessionWithNumber(courseFile, targetNo, excludePath = '') {
    if (!isMarkdownFile(courseFile) || targetNo === null) return false;
    const numbers = await this.collectCourseSessionNumbers(courseFile, excludePath);
    return numbers.includes(targetNo);
  }

  async choose(items, label) {
    const picker = new Picker(this.app, items, label);
    picker.open();
    return picker.result;
  }

  async promptTitle(options) {
    const modal = new TitleModal(this.app, options);
    modal.open();
    return modal.result;
  }

  parseTemplateText(text) {
    const clean = text.replace(/^\uFEFF/, '');
    const header = clean.match(FRONTMATTER);
    if (!header) return { props: {}, body: clean };
    const parsed = parseYaml(header[1]);
    if (parsed != null && (typeof parsed !== 'object' || Array.isArray(parsed))) {
      throw new Error('Template frontmatter is invalid.');
    }
    return {
      props: parsed || {},
      body: clean.slice(header[0].length),
    };
  }

  async loadTemplate(kind) {
    const spec = K[kind];
    if (!spec) throw new Error(`Unknown entity kind: ${kind}`);
    const file = this.app.vault.getAbstractFileByPath(spec.template);
    if (!(file instanceof TFile)) {
      throw new Error(`Template not found: ${spec.template}`);
    }
    return this.parseTemplateText(await this.app.vault.read(file));
  }

  async pathExists(path) {
    const { vault } = this.app;
    return Boolean(vault.getAbstractFileByPath(path) || (await vault.adapter?.exists?.(path)));
  }

  async ensureFolder(folder) {
    if (!folder) return;
    const { vault } = this.app;
    let path = '';
    for (const part of normalizePath(folder).split('/')) {
      path = path ? `${path}/${part}` : part;
      if (vault.getAbstractFileByPath(path)) continue;
      try {
        await vault.createFolder(path);
      } catch (error) {
        if (!(await this.pathExists(path))) throw error;
      }
    }
  }

  async uniqueNotePath(folder, baseTitle, currentPath = '', { sanitize = true } = {}) {
    const cleanFolder = folder ? normalizePath(folder) : '';
    const baseStem = sanitize ? safeTitle(baseTitle) : String(baseTitle || '').trim() || 'Untitled';
    const guardReserved = sanitize || RESERVED_WIN_NAME_RE.test(baseStem);
    for (let n = 1; Number.isSafeInteger(n); n++) {
      const suffix = n === 1 ? '' : ` ${n}`;
      const stem = fitFilenameStem(baseStem, suffix, MAX_FILENAME_BYTES, guardReserved);
      const name = `${stem}${suffix}.md`;
      const target = normalizePath(cleanFolder ? `${cleanFolder}/${name}` : name);
      if (target === currentPath) return target;
      if (!(await this.pathExists(target))) return target;
    }
    throw new Error('Could not find a unique filename at destination.');
  }

  enqueueCreation(fn) {
    const pending = this.creationQueue.then(fn);
    this.creationQueue = pending.catch(() => {});
    return pending;
  }

  async listCourses() {
    const courses = [];
    const coursePrefix = `${K.course.folder}/`;
    for (const f of this.app.vault.getMarkdownFiles()) {
      if (!f.path.startsWith(coursePrefix)) continue;
      const p = await this.readProperties(f);
      if (p.type === 'course') {
        courses.push({ file: f, props: p });
      }
    }
    courses.sort((a, b) => a.file.basename.localeCompare(b.file.basename, 'en'));
    return courses;
  }

  async pickCourse() {
    const courses = await this.listCourses();
    if (!courses.length) {
      new Notice('No courses found in 30 Areas/University/Courses; create a course first.');
      return null;
    }
    const items = courses.map(({ file, props }) => {
      const aliases = toStringList(props.aliases);
      return {
        value: file,
        label: file.basename,
        searchText: [file.basename, ...aliases].join(' '),
      };
    });
    const chosen = await this.choose(items, 'Select a course for this session');
    return isMarkdownFile(chosen) ? chosen : null;
  }

  async resolveCourseFromProperty(rawCourse, fromPath = '', { rejectMultiple = false } = {}) {
    const coursePrefix = `${K.course.folder}/`;
    const found = new Map();
    for (const entry of toStringList(rawCourse)) {
      const target = this.resolveLinkFile(entry, fromPath);
      if (!isMarkdownFile(target) || !target.path.startsWith(coursePrefix)) continue;
      const props = await this.readProperties(target, { strict: rejectMultiple });
      if (props.type === 'course') {
        if (!found.has(target.path)) found.set(target.path, target);
        if (!rejectMultiple) return target;
      }
    }
    if (rejectMultiple && found.size > 1) {
      throw new Error(
        'Session contains multiple distinct valid course links; keep only one course link before expanding.',
      );
    }
    return found.values().next().value || null;
  }

  async validateCourseFile(courseFile) {
    if (!isMarkdownFile(courseFile) || !courseFile.path.startsWith(`${K.course.folder}/`)) {
      throw new Error('Selected course is invalid.');
    }
    if (!(await this.pathExists(courseFile.path))) {
      throw new Error(`Course not found: ${courseFile.path}`);
    }
    const props = await this.readProperties(courseFile, { strict: true });
    if (props.type !== 'course') {
      throw new Error(`Note is no longer a course: ${courseFile.path}`);
    }
    return courseFile;
  }

  extractPdfCitationFromActiveEditor(host, hostProps) {
    const { workspace } = this.app;
    let view = workspace.getActiveViewOfType?.(MarkdownView);
    if (!(view instanceof MarkdownView) || view.file?.path !== host.path) {
      view = null;
      for (const leaf of workspace.getLeavesOfType?.('markdown') || []) {
        if (leaf?.view instanceof MarkdownView && leaf.view.file?.path === host.path) {
          view = leaf.view;
          break;
        }
      }
    }
    if (!view) return '';
    if (typeof view.getMode === 'function' && view.getMode() !== 'source') return '';
    if (view.getState?.()?.mode === 'preview') return '';
    const editor = view.editor;
    if (!editor || typeof editor.getCursor !== 'function' || typeof editor.getLine !== 'function') {
      return '';
    }

    const cursor = editor.getCursor();
    const cursorLine = cursor?.line;
    if (typeof cursorLine !== 'number' || cursorLine < 0) return '';

    const sourcePdfRaw = typeof hostProps?.source_pdf === 'string' ? hostProps.source_pdf.trim() : '';
    let expectedPdfTarget = '';
    if (sourcePdfRaw.startsWith('[[') && sourcePdfRaw.endsWith(']]')) {
      const sourceInner = sourcePdfRaw.slice(2, -2).trim();
      const extractTargetBeforeMeta = rawInner => {
        let escaped = false;
        for (let i = 0; i < rawInner.length; i++) {
          const ch = rawInner[i];
          if (escaped) {
            escaped = false;
            continue;
          }
          if (ch === '\\') {
            escaped = true;
            continue;
          }
          if (ch === '|' || ch === '#') return rawInner.slice(0, i);
        }
        return rawInner;
      };
      expectedPdfTarget = unescapeWikilinkPath(extractTargetBeforeMeta(sourceInner));
    } else {
      const sourceMdLink = parseMarkdownLink(sourcePdfRaw);
      if (sourceMdLink && sourceMdLink.dest && !isExternalLinkScheme(sourceMdLink.dest)) {
        expectedPdfTarget = unescapeWikilinkPath(
          safeDecodeURIComponent(stripLinkFragmentAndQuery(sourceMdLink.dest)),
        );
      }
    }
    if (!expectedPdfTarget) return '';
    const expectedPdfFile = this.resolveVaultFile(expectedPdfTarget, host.path);

    const isRangeLabel = label =>
      /(?:صفحات|pages?|pp\.?)\s*[\d۰-۹٠-٩]+\s*(?:تا|-|–|—|to)\s*[\d۰-۹٠-٩]+/i.test(label) ||
      /^\s*[\d۰-۹٠-٩]+\s*[-–—]\s*[\d۰-۹٠-٩]+\s*$/.test(label);

    const matchesExpectedPdf = headingPdfPath => {
      if (!headingPdfPath) return false;
      const headingPdfFile = this.resolveVaultFile(headingPdfPath, host.path);
      const exactMatch = headingPdfPath.toLowerCase() === expectedPdfTarget.toLowerCase();
      const resolvedMatch = Boolean(
        headingPdfFile && expectedPdfFile && headingPdfFile.path === expectedPdfFile.path,
      );
      return exactMatch || resolvedMatch;
    };

    for (let lineNo = cursorLine; lineNo >= 0; lineNo--) {
      const line = editor.getLine(lineNo);
      if (typeof line !== 'string') continue;
      if (!/^##\s/.test(line)) continue;

      const headingMatch = line.match(/^##\s+\[\[(((?:\\.|[^\]\\])+))\]\]\s*$/);
      if (headingMatch) {
        const inner = headingMatch[1];

        const pipeMatch = inner.match(/^((?:\\.|[^|\\])*)\|([\s\S]*)$/);
        if (!pipeMatch) return '';
        const linkPart = pipeMatch[1];
        const label = pipeMatch[2];

        const pageMatch = linkPart.match(/^([\s\S]*)#page=(\d+)$/);
        if (!pageMatch) return '';
        if (pageMatch[1].endsWith('\\')) return '';

        if (isRangeLabel(label)) return '';

        const headingPdfPath = unescapeWikilinkPath(pageMatch[1]);
        if (!matchesExpectedPdf(headingPdfPath)) return '';

        return `[[${inner}]]`;
      }

      const headingRest = line.replace(/^##\s+/, '').trim();
      const mdHeading = parseMarkdownLink(headingRest);
      if (!mdHeading || !mdHeading.dest || isExternalLinkScheme(mdHeading.dest)) return '';
      const mdPageMatch = mdHeading.dest.match(/^([\s\S]*)#page=(\d+)$/);
      if (!mdPageMatch) return '';
      if (mdPageMatch[1].endsWith('\\')) return '';
      if (isRangeLabel(mdHeading.label)) return '';

      const mdPdfPath = unescapeWikilinkPath(
        safeDecodeURIComponent(stripLinkFragmentAndQuery(mdPageMatch[1])),
      );
      if (!matchesExpectedPdf(mdPdfPath)) return '';

      return headingRest;
    }
    return '';
  }

  async resolveHostContext(kind, sourcePath) {
    const { vault } = this.app;
    let host = sourcePath ? vault.getAbstractFileByPath(sourcePath) : null;
    if (!isMarkdownFile(host) || isSystemOrDashboard(host) || host.path.startsWith(`${INBOX}/`)) {
      host = null;
    }
    let hostProps = host ? await this.readProperties(host) : {};
    if (hostProps.type === 'hub') {
      host = null;
      hostProps = {};
    }

    let courseFile = null;
    if (kind === 'session') {
      if (host && hostProps.type === 'course' && host.path.startsWith(`${K.course.folder}/`)) {
        courseFile = host;
      } else {
        courseFile = await this.pickCourse();
        if (!courseFile) return null;
      }
    }

    let pdfCitation = '';
    if (kind === 'knowledge' && host && hostProps.type === 'pdf-extract') {
      pdfCitation = this.extractPdfCitationFromActiveEditor(host, hostProps);
    }

    const hostRelatedLinks = [];
    if (host && kind !== 'session' && kind !== 'course') {
      const hostType = hostProps.type;
      if (kind === 'project' && hostType === 'area') {
        hostRelatedLinks.push(toVaultWikilink(host));
      } else if (['knowledge', 'exercise', 'source'].includes(kind)) {
        if (['course', 'project', 'area', 'topic'].includes(hostType)) {
          hostRelatedLinks.push(toVaultWikilink(host));
        } else if (hostType === 'session' && ['knowledge', 'exercise'].includes(kind)) {
          hostRelatedLinks.push(toVaultWikilink(host));
          const sessionCourse = await this.resolveCourseFromProperty(hostProps.course, host.path);
          if (sessionCourse) {
            hostRelatedLinks.push(toVaultWikilink(sessionCourse));
          }
        } else if (hostType === 'exercise' && kind === 'knowledge') {
          hostRelatedLinks.push(toVaultWikilink(host));
          const coursesToAdd = [];
          const sessionsToAdd = [];
          for (const entry of toStringList(hostProps.related)) {
            const target = this.resolveLinkFile(entry, host.path);
            if (!isMarkdownFile(target)) continue;
            const targetProps = await this.readProperties(target);
            if (targetProps.type === 'course') {
              coursesToAdd.push(toVaultWikilink(target));
            } else if (targetProps.type === 'session') {
              sessionsToAdd.push(toVaultWikilink(target));
            }
          }
          hostRelatedLinks.push(...coursesToAdd, ...sessionsToAdd);
        }
      }
    }

    return { host, hostProps, courseFile, pdfCitation, hostRelatedLinks };
  }

  async openForWriting(file, line = -1) {
    try {
      const leaf = this.mainLeaf();
      await leaf.openFile(file, { state: { mode: 'source' } });
      if (line >= 0 && leaf.view instanceof MarkdownView && leaf.view.file?.path === file.path) {
        leaf.view.editor.setCursor({ line, ch: 0 });
        leaf.view.editor.focus();
      }
    } catch {
      new Notice(`Note saved: ${file.path}`);
    }
    this.remember(file);
    return file;
  }

  async request(rawKind, sourcePath) {
    const kind = resolveKind(rawKind);
    if (!kind) {
      new Notice(`Unknown entity kind: ${rawKind}`);
      return null;
    }
    try {
      const ctx = await this.resolveHostContext(kind, sourcePath);
      if (!ctx) return null;

      let initialValue = '';
      let defaultSessionTitle = '';
      if (kind === 'course' && ctx.host && ctx.hostProps.type === 'term') {
        initialValue = `${ctx.host.basename} - `;
      } else if (kind === 'session') {
        const suggestedNo = await this.nextSessionNumber(ctx.courseFile);
        defaultSessionTitle = `${ctx.courseFile.basename} - Session ${pad2(suggestedNo)}`;
        initialValue = defaultSessionTitle;
      }

      const enteredTitle = await this.promptTitle({
        title: K[kind].label,
        placeholder: `${K[kind].label} title...`,
        initialValue,
      });
      if (!enteredTitle) return null;

      const isDefaultSessionTitle =
        kind === 'session' && enteredTitle === safeTitle(defaultSessionTitle);

      return await this.enqueueCreation(async () => {
        let sessionNo = 1;
        let finalTitle =
          kind === 'exercise' && !EXERCISE_PREFIX_RE.test(enteredTitle)
            ? `EX - ${enteredTitle}`
            : enteredTitle;

        if (kind === 'session') {
          await this.validateCourseFile(ctx.courseFile);
          sessionNo = await this.nextSessionNumber(ctx.courseFile);
          if (isDefaultSessionTitle) {
            finalTitle = safeTitle(`${ctx.courseFile.basename} - Session ${pad2(sessionNo)}`);
          }
        }

        return this.createNote(kind, finalTitle, { ...ctx, sessionNo });
      });
    } catch (error) {
      new Notice(`Creation failed: ${error?.message || String(error)}`);
      return null;
    }
  }

  async createNote(kind, title, ctx) {
    const spec = K[kind];
    const { props: templateProps, body: templateBody } = await this.loadTemplate(kind);
    const today = localDate();
    const shamsi = gregorianToJalali(today);

    await this.ensureFolder(spec.folder);
    const targetPath = await this.uniqueNotePath(spec.folder, title);
    const basename = targetPath.split('/').pop().replace(/\.md$/i, '');
    let cleanBody = templateBody.replaceAll('{{title}}', () => basename).replace(/^\r?\n/, '');
    if (kind === 'knowledge' && ctx.pdfCitation) {
      if (/^## Notes\b[^\r\n]*$/m.test(cleanBody)) {
        cleanBody = cleanBody.replace(
          /^(## Notes\b[^\r\n]*)/m,
          match => `${match}\n\nSource: ${ctx.pdfCitation}\n`,
        );
      } else {
        cleanBody = cleanBody.replace(/\s+$/, '') + `\n\n## Notes\n\nSource: ${ctx.pdfCitation}\n`;
      }
    }

    const file = await this.app.vault.create(targetPath, cleanBody);
    const resolveFn = (entry, fromPath) => this.resolveLinkFile(entry, fromPath);

    await this.app.fileManager.processFrontMatter(file, fm => {
      for (const [key, val] of Object.entries(templateProps)) {
        fm[key] = cloneDefault(val);
      }
      fm.type = spec.type;
      fm.date = today;
      fm.date_shamsi = shamsi;
      if (!Array.isArray(fm.aliases)) fm.aliases = toStringList(fm.aliases);
      if (!Array.isArray(fm.related)) fm.related = toStringList(fm.related);

      normalizeStatus(fm, kind, templateProps);
      if (kind === 'course' && ctx.host && ctx.hostProps.type === 'term') {
        fm.term = toVaultWikilink(ctx.host);
      }
      if (kind === 'session') {
        if (ctx.courseFile) fm.course = toVaultWikilink(ctx.courseFile);
        fm.session_no = ctx.sessionNo;
      }
      if (Array.isArray(ctx.hostRelatedLinks) && ctx.hostRelatedLinks.length > 0) {
        fm.related = appendRelatedUnique(fm.related, ctx.hostRelatedLinks, resolveFn, file.path);
      }
    });

    const content = await this.app.vault.read(file);
    const lines = content.split('\n');
    const firstHeading = lines.findIndex(line => line.startsWith('## '));
    return this.openForWriting(file, firstHeading >= 0 ? firstHeading + 1 : -1);
  }

  mergeTemplateBody(existingBody, templateBody, title) {
    const filledTemplate = templateBody.replaceAll('{{title}}', () => title).trim();
    if (!filledTemplate) return existingBody;

    const existingButtonBlocks = new Set(
      (existingBody.match(/```ivium-create\r?\n[\s\S]*?```/g) || []).map(block =>
        block.replace(/\s+/g, ' ').trim(),
      ),
    );
    const existingEmbeds = new Set(existingBody.match(/!\[\[[^\]]+\]\]/g) || []);
    const existingHeadings = new Set(
      (existingBody.match(/^## .+$/gm) || []).map(h => h.slice(3).trim().toLowerCase()),
    );

    const bodyWithoutH1 = filledTemplate.replace(/^\s*# [^\r\n]*(?:\r?\n)?/, '').trim();
    const partsToAppend = [];

    for (const block of bodyWithoutH1.match(/```ivium-create\r?\n[\s\S]*?```/g) || []) {
      const normalized = block.replace(/\s+/g, ' ').trim();
      if (!existingButtonBlocks.has(normalized)) {
        existingButtonBlocks.add(normalized);
        partsToAppend.push(block.trim());
      }
    }

    const bodyWithoutButtons = bodyWithoutH1
      .replace(/```ivium-create\r?\n[\s\S]*?```/g, '')
      .trim();

    if (bodyWithoutButtons) {
      for (let section of bodyWithoutButtons.split(/(?=^## )/m)) {
        section = section.trim();
        if (!section) continue;
        const headingMatch = section.match(/^## ([^\r\n]+)(?:\r?\n([\s\S]*))?$/);
        if (headingMatch) {
          const headingText = headingMatch[1].trim();
          const sectionBody = (headingMatch[2] || '').trim();
          if (existingHeadings.has(headingText.toLowerCase())) {
            const missingEmbeds = (sectionBody.match(/!\[\[99 System\/Views\/[^\]]+\]\]/g) || [])
              .filter(embed => !existingEmbeds.has(embed));
            for (const embed of missingEmbeds) {
              existingEmbeds.add(embed);
              partsToAppend.push(embed);
            }
          } else {
            existingHeadings.add(headingText.toLowerCase());
            const filteredSection = section.replace(/!\[\[[^\]]+\]\]/g, embed => {
              if (existingEmbeds.has(embed)) return '';
              existingEmbeds.add(embed);
              return embed;
            });
            const cleaned = filteredSection.replace(/\n{3,}/g, '\n\n').trim();
            if (cleaned) partsToAppend.push(cleaned);
          }
        } else {
          const missingEmbeds = (section.match(/!\[\[99 System\/Views\/[^\]]+\]\]/g) || [])
            .filter(embed => !existingEmbeds.has(embed));
          for (const embed of missingEmbeds) {
            existingEmbeds.add(embed);
            partsToAppend.push(embed);
          }
        }
      }
    }

    if (!partsToAppend.length) return existingBody;
    const base = existingBody.replace(/\s+$/, '');
    if (!base) return partsToAppend.join('\n\n') + '\n';
    return `${base}\n\n${partsToAppend.join('\n\n')}\n`;
  }

  isProtectedExpandPath(path) {
    const clean = normalizePath(path || '');
    return (
      clean === '00 Home.md' ||
      clean.startsWith('99 System/') ||
      clean.startsWith(`${DAILY_FOLDER}/`) ||
      clean.startsWith(`${PDF_EXTRACTS_FOLDER}/`)
    );
  }

  parseExpandNoteContent(text) {
    const clean = String(text || '').replace(/^\uFEFF/, '');
    if (/^---[ \t]*(?:\r?\n|$)/.test(clean)) {
      const header = clean.match(FRONTMATTER);
      if (!header) {
        return { ok: false, error: 'Note frontmatter YAML is invalid or unclosed.' };
      }
      let parsed;
      try {
        parsed = parseYaml(header[1] || '');
      } catch {
        return { ok: false, error: 'Note frontmatter YAML is invalid.' };
      }
      if (parsed != null && (typeof parsed !== 'object' || Array.isArray(parsed))) {
        return { ok: false, error: 'Note frontmatter YAML must be a key-value mapping.' };
      }
      return {
        ok: true,
        props: parsed || {},
        body: clean.slice(header[0].length),
      };
    }
    return { ok: true, props: {}, body: clean };
  }

  validateExpandDate(rawDate) {
    if (
      rawDate === undefined ||
      rawDate === null ||
      (typeof rawDate === 'string' && rawDate.trim() === '')
    ) {
      return { ok: true, missing: true, iso: '', rawValue: '' };
    }
    const iso = isoDateValue(rawDate);
    if (!iso) {
      return { ok: false, error: 'Invalid "date" property; expected YYYY-MM-DD.' };
    }
    return { ok: true, missing: false, iso, rawValue: preservedDateValue(rawDate, iso) };
  }

  assertExpandTargetUnchanged(file, snapshotPath, parsedProps, expectedType) {
    if (
      !isMarkdownFile(file) ||
      file.path !== snapshotPath ||
      this.isProtectedExpandPath(file.path) ||
      isSystemOrDashboard(file)
    ) {
      throw new Error('Note was moved or became protected concurrently; please run Expand Note again.');
    }
    const liveRawType = parsedProps?.type;
    let liveTypeNorm = '';
    if (liveRawType !== undefined && liveRawType !== null && String(liveRawType).trim() !== '') {
      if (typeof liveRawType !== 'string') {
        throw new Error('Note was modified concurrently (invalid type).');
      }
      liveTypeNorm = liveRawType.trim().toLowerCase();
      if (PROTECTED_TYPES.has(liveTypeNorm)) {
        throw new Error('Note was modified concurrently to a protected type.');
      }
      if (!resolveKind(liveTypeNorm)) {
        throw new Error('Note was modified concurrently (unknown type).');
      }
    }
    if (liveTypeNorm !== expectedType) {
      throw new Error('Note type changed concurrently; please run Expand Note again.');
    }
  }

  extractH1Stem(body) {
    for (const line of String(body || '').split(/\r?\n/)) {
      if (!line.trim()) continue;
      const match = line.match(/^#\s+(.+)$/);
      if (!match) return '';
      return sanitizeTitleCore(match[1]);
    }
    return '';
  }

  async expand(file) {
    if (!isMarkdownFile(file)) {
      new Notice('Open a Markdown note first.');
      return null;
    }
    if (this.isProtectedExpandPath(file.path) || isSystemOrDashboard(file)) {
      new Notice('Home, daily, extracted PDF, and system files cannot be expanded.');
      return null;
    }
    if (this.expandingFiles.has(file)) {
      new Notice('This note is already being expanded.');
      return null;
    }
    this.expandingFiles.add(file);
    try {
      const snapshotPath = file.path;
      const inInbox = snapshotPath.startsWith(`${INBOX}/`);
      const liveText = await this.app.vault.read(file);
      const parsed = this.parseExpandNoteContent(liveText);
      if (!parsed.ok) {
        new Notice(parsed.error);
        return null;
      }

      const rawType = parsed.props.type;
      let snapshotTypeNorm = '';
      if (rawType !== undefined && rawType !== null && String(rawType).trim() !== '') {
        if (typeof rawType !== 'string') {
          new Notice('Note has an unsupported type.');
          return null;
        }
        snapshotTypeNorm = rawType.trim().toLowerCase();
        if (PROTECTED_TYPES.has(snapshotTypeNorm)) {
          new Notice(`Notes of type "${snapshotTypeNorm}" cannot be expanded.`);
          return null;
        }
        if (!resolveKind(snapshotTypeNorm)) {
          new Notice(`Unknown note type "${rawType.trim()}".`);
          return null;
        }
      }

      const snapshotDateCheck = this.validateExpandDate(parsed.props.date);
      if (!snapshotDateCheck.ok) {
        new Notice(snapshotDateCheck.error);
        return null;
      }

      try {
        normalizeStringList(parsed.props.aliases, 'aliases', { strict: true });
        normalizeStringList(parsed.props.related, 'related', { strict: true });
      } catch (listErr) {
        new Notice(listErr.message);
        return null;
      }

      const existingKind = resolveKind(snapshotTypeNorm);
      const hadValidType = Boolean(existingKind);
      let kind = existingKind;

      if (inInbox || !kind) {
        const choices = Object.entries(K).map(([value, spec]) => ({
          value,
          label: `${spec.label.replace(/^New /, '')} — ${spec.folder}`,
        }));
        kind = await this.choose(choices, 'Choose target note type');
        if (!kind) return null;
      }

      let courseFile = null;
      let snapshotCourseKey = '';
      if (kind === 'session') {
        courseFile = await this.resolveCourseFromProperty(parsed.props.course, snapshotPath, {
          rejectMultiple: true,
        });
        if (courseFile) {
          snapshotCourseKey = courseFile.path;
        } else {
          courseFile = await this.pickCourse();
          if (!courseFile) return null;
        }
      }

      const spec = K[kind];
      const { props: templateProps, body: templateBody } = await this.loadTemplate(kind);

      const executeExpand = async () => {
        if (
          file.path !== snapshotPath ||
          this.isProtectedExpandPath(file.path) ||
          isSystemOrDashboard(file)
        ) {
          throw new Error('Note was moved or became protected concurrently; please run Expand Note again.');
        }

        const preWriteText = await this.app.vault.read(file);
        const preWriteParsed = this.parseExpandNoteContent(preWriteText);
        if (!preWriteParsed.ok) {
          throw new Error(preWriteParsed.error);
        }

        let sessionNo = 1;
        let existingNo = null;
        if (kind === 'session') {
          await this.validateCourseFile(courseFile);
          const preCourse = await this.resolveCourseFromProperty(preWriteParsed.props.course, file.path, {
            rejectMultiple: true,
          });
          if (snapshotCourseKey) {
            if (!preCourse || preCourse.path !== snapshotCourseKey) {
              throw new Error('Course property changed concurrently; please run Expand Note again.');
            }
          } else if (preCourse && preCourse.path !== courseFile.path) {
            throw new Error('Course property changed concurrently; please run Expand Note again.');
          }

          existingNo = this.parsePositiveSessionNo(preWriteParsed.props.session_no);
          if (preCourse && preCourse.path === courseFile.path && existingNo !== null) {
            const taken = await this.hasOtherSessionWithNumber(courseFile, existingNo, file.path);
            sessionNo = taken ? await this.nextSessionNumber(courseFile, file.path) : existingNo;
          } else {
            sessionNo = await this.nextSessionNumber(courseFile, file.path);
          }
        }

        const isQuickCapture = inInbox && QUICK_CAPTURE_BASENAME_RE.test(file.basename);
        const h1Derived = isQuickCapture ? this.extractH1Stem(preWriteParsed.body) : '';
        const derivedFromH1 = Boolean(h1Derived);
        let targetBasename = h1Derived || file.basename;
        if (kind === 'exercise' && !EXERCISE_PREFIX_RE.test(targetBasename)) {
          targetBasename = `EX - ${targetBasename}`;
        }

        const today = localDate();
        await this.app.fileManager.processFrontMatter(file, fm => {
          this.assertExpandTargetUnchanged(file, snapshotPath, fm, snapshotTypeNorm);

          const fmDateCheck = this.validateExpandDate(fm.date);
          if (!fmDateCheck.ok) {
            throw new Error(fmDateCheck.error);
          }
          if (
            fmDateCheck.missing !== snapshotDateCheck.missing ||
            fmDateCheck.iso !== snapshotDateCheck.iso ||
            fmDateCheck.rawValue !== snapshotDateCheck.rawValue
          ) {
            throw new Error('Note date changed concurrently; please run Expand Note again.');
          }

          const cleanAliases = normalizeStringList(fm.aliases, 'aliases', { strict: true });
          const cleanRelated = normalizeStringList(fm.related, 'related', { strict: true });

          if (kind === 'session') {
            const fmCourseRaw = toStringList(fm.course);
            const preCourseRaw = toStringList(preWriteParsed.props.course);
            if (
              fmCourseRaw.length !== preCourseRaw.length ||
              fmCourseRaw.some((val, idx) => val !== preCourseRaw[idx])
            ) {
              throw new Error('Course property changed concurrently; please run Expand Note again.');
            }
            const normalizeSessionNoToken = val => {
              if (val === undefined || val === null) return '';
              if (typeof val === 'string') return val.trim();
              return val;
            };
            const liveSessionNoRaw = normalizeSessionNoToken(fm.session_no);
            const preSessionNoRaw = normalizeSessionNoToken(preWriteParsed.props.session_no);
            const liveSessionNo = this.parsePositiveSessionNo(fm.session_no);
            if (liveSessionNo !== existingNo || liveSessionNoRaw !== preSessionNoRaw) {
              throw new Error('Session number changed concurrently; please run Expand Note again.');
            }
          }

          const effectiveDate = fmDateCheck.iso || today;
          const computedShamsi = gregorianToJalali(effectiveDate);

          for (const [key, defVal] of Object.entries(templateProps)) {
            if (isEmptyProp(fm[key])) {
              fm[key] = cloneDefault(defVal);
            }
          }

          fm.type = spec.type;
          fm.date = fmDateCheck.rawValue || today;
          if (fm.date_shamsi !== computedShamsi) {
            fm.date_shamsi = computedShamsi;
          }
          if (Object.hasOwn(templateProps, 'aliases') || !isEmptyProp(fm.aliases)) {
            fm.aliases = cleanAliases;
          }
          if (Object.hasOwn(templateProps, 'related') || !isEmptyProp(fm.related)) {
            fm.related = cleanRelated;
          }
          if (kind === 'session') {
            fm.course = toVaultWikilink(courseFile);
            fm.session_no = sessionNo;
          }
          normalizeStatus(fm, kind, templateProps);
        });

        let expectedMutatedText = '';
        let bodyChanged = false;
        await this.app.vault.process(file, text => {
          const liveParsed = this.parseExpandNoteContent(text);
          if (!liveParsed.ok) {
            throw new Error(liveParsed.error);
          }
          this.assertExpandTargetUnchanged(file, snapshotPath, liveParsed.props, spec.type);
          const clean = text.replace(/^\uFEFF/, '');
          const headerMatch = clean.match(FRONTMATTER);
          const header = headerMatch ? headerMatch[0] : '';
          const body = headerMatch ? clean.slice(header.length) : clean;
          const mergedBody = this.mergeTemplateBody(body, templateBody, targetBasename);
          bodyChanged = mergedBody !== body;
          expectedMutatedText = header + mergedBody;
          return expectedMutatedText;
        });

        const preFolderProps = await this.readProperties(file, { strict: true });
        this.assertExpandTargetUnchanged(file, snapshotPath, preFolderProps, spec.type);

        const shouldMoveToKindFolder = inInbox || !hadValidType;
        const destFolder = shouldMoveToKindFolder
          ? spec.folder
          : file.parent?.path === '/'
            ? ''
            : file.parent?.path || '';
        if (destFolder) await this.ensureFolder(destFolder);

        const needsRenameCheck =
          shouldMoveToKindFolder ||
          derivedFromH1 ||
          targetBasename !== file.basename ||
          utf8ByteLength(`${file.basename}.md`) > MAX_FILENAME_BYTES;

        let finalPath = file.path;
        if (needsRenameCheck) {
          finalPath = await this.uniqueNotePath(destFolder, targetBasename, file.path, {
            sanitize: derivedFromH1,
          });
        }

        const preRenameProps = await this.readProperties(file, { strict: true });
        this.assertExpandTargetUnchanged(file, snapshotPath, preRenameProps, spec.type);

        if (finalPath !== file.path) {
          try {
            await this.app.fileManager.renameFile(file, finalPath);
          } catch (renameErr) {
            let msg = `Expanded note updated, but moving file to ${finalPath} failed: ${renameErr?.message || String(renameErr)}`;
            if (!hadValidType) {
              try {
                let restored = false;
                let skippedForEdit = false;
                await this.app.vault.process(file, currentText => {
                  if (
                    !isMarkdownFile(file) ||
                    file.path !== snapshotPath ||
                    this.isProtectedExpandPath(file.path) ||
                    isSystemOrDashboard(file) ||
                    currentText !== expectedMutatedText
                  ) {
                    skippedForEdit = true;
                    return currentText;
                  }
                  restored = true;
                  return preWriteText;
                });
                if (restored) {
                  msg = `Moving file to ${finalPath} failed (${renameErr?.message || String(renameErr)}); restored original note content.`;
                } else if (skippedForEdit) {
                  msg = `Expanded note updated, but moving file to ${finalPath} failed (${renameErr?.message || String(renameErr)}); kept modified content because the note changed concurrently.`;
                }
              } catch (rollbackErr) {
                msg = `Expanded note updated, but moving file to ${finalPath} failed (${renameErr?.message || String(renameErr)}); rollback also failed: ${rollbackErr?.message || String(rollbackErr)}`;
              }
            }
            throw new Error(msg);
          }
          new Notice(`Expanded and moved to ${finalPath}.`);
        } else {
          new Notice(
            bodyChanged
              ? 'Note expanded with missing template sections.'
              : 'Note expanded (already up to date).',
          );
        }
        return file;
      };

      return kind === 'session'
        ? await this.enqueueCreation(executeExpand)
        : await executeExpand();
    } finally {
      this.expandingFiles.delete(file);
    }
  }

  resolvePdfScriptPath() {
    if (!Platform?.isDesktopApp) return '';
    try {
      const adapter = this.app?.vault?.adapter;
      const vaultBasePath = typeof adapter?.getBasePath === 'function' ? adapter.getBasePath() : '';
      if (!vaultBasePath) return '';
      const fs = require('fs');
      const path = require('path');
      const resolvedVault = path.resolve(vaultBasePath);
      const repoRoot = path.dirname(resolvedVault);
      const scriptPath = path.join(repoRoot, 'scripts', 'pdf_to_md.py');
      return fs.existsSync(scriptPath) ? scriptPath : '';
    } catch {
      return '';
    }
  }

  hasStandalonePdfExtractor() {
    return Boolean(this.resolvePdfScriptPath());
  }

  desktopNode() {
    if (!Platform?.isDesktopApp) {
      throw new Error('PDF extraction is only supported on Obsidian Desktop.');
    }
    return {
      childProcess: require('child_process'),
      fs: require('fs'),
      path: require('path'),
    };
  }

  desktopTriageNode() {
    if (!Platform?.isDesktopApp) {
      throw new Error('Applying triage plans is only supported on Obsidian Desktop.');
    }
    return {
      fs: require('fs'),
      path: require('path'),
      crypto: require('crypto'),
    };
  }

  validateTriageFrontmatter(patch, existingProps = {}, action = '') {
    const isMove = action === 'move' || action === 'move_link';
    if (patch !== undefined) {
      if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
        return { ok: false, reason: 'invalid_frontmatter' };
      }
    }
    const p = patch || {};
    const hasType = Object.hasOwn(p, 'type') && p.type !== undefined;
    if (hasType && (typeof p.type !== 'string' || !TRIAGE_ALLOWED_TYPES.has(p.type))) {
      return { ok: false, reason: 'invalid_frontmatter' };
    }
    const hasStatus = Object.hasOwn(p, 'status') && p.status !== undefined;
    const effectiveType = hasType
      ? p.type
      : typeof existingProps?.type === 'string'
        ? existingProps.type.trim().toLowerCase()
        : '';
    const allowedStatuses = Object.hasOwn(STATUS_ENUMS, effectiveType)
      ? STATUS_ENUMS[effectiveType]
      : null;
    if (hasStatus) {
      if (!allowedStatuses || typeof p.status !== 'string' || !allowedStatuses.includes(p.status)) {
        return { ok: false, reason: 'invalid_frontmatter' };
      }
    }
    if (isMove || hasType || hasStatus) {
      const effectiveStatus = hasStatus ? p.status : existingProps?.status;
      if (
        allowedStatuses &&
        !isEmptyProp(effectiveStatus) &&
        (typeof effectiveStatus !== 'string' || !allowedStatuses.includes(effectiveStatus))
      ) {
        return { ok: false, reason: 'invalid_frontmatter' };
      }
    }
    if (Object.hasOwn(p, 'triage_status')) {
      if (action !== 'defer' || p.triage_status !== 'deferred') {
        return { ok: false, reason: 'invalid_frontmatter' };
      }
    }
    if (Object.hasOwn(p, 'source_type') && p.source_type !== undefined) {
      if (typeof p.source_type !== 'string' || !TRIAGE_SOURCE_TYPES.has(p.source_type)) {
        return { ok: false, reason: 'invalid_frontmatter' };
      }
    }
    const hasDate = Object.hasOwn(p, 'date') && p.date !== undefined;
    if (hasDate && !validISO(p.date)) {
      return { ok: false, reason: 'invalid_frontmatter' };
    }
    const hasShamsi = Object.hasOwn(p, 'date_shamsi') && p.date_shamsi !== undefined;
    if (hasShamsi && !validShamsiDate(p.date_shamsi)) {
      return { ok: false, reason: 'invalid_frontmatter' };
    }
    if (hasDate && hasShamsi && gregorianToJalali(p.date) !== p.date_shamsi) {
      return { ok: false, reason: 'invalid_frontmatter' };
    }
    if (isMove || hasDate || hasShamsi) {
      const rawExistingDate = !isEmptyProp(existingProps?.date) ? existingProps.date : null;
      const rawExistingShamsi = !isEmptyProp(existingProps?.date_shamsi)
        ? existingProps.date_shamsi
        : null;
      const effDate = rawExistingDate !== null ? isoDateValue(rawExistingDate) : hasDate ? p.date : '';
      const effShamsi =
        rawExistingShamsi !== null
          ? typeof rawExistingShamsi === 'string'
            ? rawExistingShamsi.trim()
            : ''
          : hasShamsi
            ? p.date_shamsi
            : '';
      if (
        effDate &&
        effShamsi &&
        (!validShamsiDate(effShamsi) || gregorianToJalali(effDate) !== effShamsi)
      ) {
        return { ok: false, reason: 'invalid_frontmatter' };
      }
    }
    for (const listKey of ['related', 'aliases', 'tags']) {
      if (Object.hasOwn(p, listKey) && p[listKey] !== undefined) {
        if (!Array.isArray(p[listKey]) || p[listKey].some(item => typeof item !== 'string')) {
          return { ok: false, reason: 'invalid_frontmatter' };
        }
      }
    }
    if (Object.hasOwn(p, 'related') && p.related !== undefined) {
      if (p.related.some(item => TRIAGE_COMBINING_DIACRITIC_RE.test(item))) {
        return { ok: false, reason: 'invalid_frontmatter' };
      }
    }
    return { ok: true };
  }

  applyTriageFrontmatter(fm, patch, action, sourcePath) {
    const resolveFn = (entry, fromPath) => this.resolveLinkFile(entry, fromPath);
    if (patch && typeof patch === 'object') {
      for (const [key, value] of Object.entries(patch)) {
        if (TRIAGE_UNSAFE_KEYS.has(key) || value === undefined) continue;
        if (TRIAGE_PRESERVED_DATE_FIELDS.has(key)) {
          if (isEmptyProp(fm[key]) && !isEmptyProp(value)) {
            fm[key] = cloneDefault(value);
          }
          continue;
        }
        if (TRIAGE_LIST_FIELDS.has(key)) {
          if (key === 'related') {
            fm.related = appendRelatedUnique(fm.related, toStringList(value), resolveFn, sourcePath);
          } else if (key === 'tags') {
            const stripTag = item => item.replace(/^#+/, '').trim();
            const existingTags = toStringList(fm.tags).map(stripTag).filter(Boolean);
            const addedTags = toStringList(value).map(stripTag).filter(Boolean);
            fm.tags = mergeListUnique(existingTags, addedTags, item => item.toLowerCase());
          } else {
            fm.aliases = mergeListUnique(fm.aliases, value);
          }
          continue;
        }
        fm[key] = cloneDefault(value);
      }
    }
    if (action === 'defer') {
      fm.triage_status = 'deferred';
    } else if ((action === 'move' || action === 'move_link') && fm.triage_status === 'deferred') {
      delete fm.triage_status;
    }
  }

  async applyTriagePlan() {
    if (!Platform?.isDesktopApp) return null;
    if (this.applyingTriagePlan) {
      new Notice('A triage plan is already being applied.');
      return null;
    }
    this.applyingTriagePlan = true;
    try {
      const alwaysUpdateLinks =
        this.app?.vault?.getConfig?.('alwaysUpdateLinks') ??
        this.app?.vault?.config?.alwaysUpdateLinks;
      if (alwaysUpdateLinks !== true) {
        new Notice(
          'Enable "Automatically update internal links" (alwaysUpdateLinks) before applying a triage plan.',
        );
        return null;
      }

      const adapter = this.app?.vault?.adapter;
      const vaultBasePath = typeof adapter?.getBasePath === 'function' ? adapter.getBasePath() : '';
      if (!vaultBasePath) {
        new Notice('Vault disk path is unavailable.');
        return null;
      }

      const { fs, path, crypto } = this.desktopTriageNode();
      const resolvedVault = path.resolve(vaultBasePath);
      const triageDir = path.join(path.dirname(resolvedVault), '_triage');
      const planPath = path.join(triageDir, 'triage_plan.json');

      if (!fs.existsSync(planPath)) {
        new Notice('Triage plan not found at ../_triage/triage_plan.json.');
        return null;
      }

      let planText;
      try {
        planText = fs.readFileSync(planPath, 'utf8');
      } catch (readErr) {
        new Notice(`Could not read triage plan: ${readErr?.message || String(readErr)}`);
        return null;
      }

      let plan;
      try {
        plan = JSON.parse(planText.replace(/^\uFEFF/, ''));
      } catch {
        new Notice('Invalid JSON in ../_triage/triage_plan.json.');
        return null;
      }

      if (!plan || typeof plan !== 'object' || Array.isArray(plan) || plan.version !== 1) {
        new Notice('Unsupported triage plan version; expected version 1.');
        return null;
      }
      if (!Array.isArray(plan.operations) || plan.operations.length === 0) {
        new Notice('Triage plan contains no operations.');
        return null;
      }
      if (typeof adapter?.readBinary !== 'function') {
        new Notice('Vault binary reader (readBinary) is unavailable.');
        return null;
      }

      const { vault, fileManager } = this.app;
      const results = [];
      let applied = 0;
      let skipped = 0;
      let failed = 0;

      const record = (entry, status, reason) => {
        if (status === 'applied') applied++;
        else if (status === 'skipped') skipped++;
        else failed++;
        results.push({ ...entry, status, reason });
      };

      for (const op of plan.operations) {
        const isObj = Boolean(op && typeof op === 'object' && !Array.isArray(op));
        const entry = {
          id: isObj && op.id !== undefined ? op.id : null,
          action: isObj && typeof op.action === 'string' ? op.action.trim() : '',
          source: isObj && typeof op.source === 'string' ? op.source : null,
          target: isObj && typeof op.target === 'string' ? op.target : null,
        };

        if (!isObj) {
          record(entry, 'skipped', 'invalid_operation');
          continue;
        }
        if (!TRIAGE_ALLOWED_ACTIONS.has(entry.action)) {
          record(entry, 'skipped', 'unsupported_action');
          continue;
        }

        const sourceCheck = validateTriageMdPath(op.source);
        if (!sourceCheck.ok) {
          record(entry, 'skipped', sourceCheck.reason);
          continue;
        }
        entry.source = sourceCheck.path;

        if (isTriageProtectedPath(sourceCheck.path)) {
          record(entry, 'skipped', 'protected_path');
          continue;
        }
        if (!sourceCheck.path.toLowerCase().startsWith('00 inbox/')) {
          record(entry, 'skipped', 'source_outside_inbox');
          continue;
        }

        const sourceFile = vault.getAbstractFileByPath(sourceCheck.path);
        if (!isMarkdownFile(sourceFile)) {
          record(entry, 'skipped', 'source_not_found');
          continue;
        }
        if (this.expandingFiles.has(sourceFile)) {
          record(entry, 'skipped', 'source_busy');
          continue;
        }
        this.expandingFiles.add(sourceFile);

        try {
          const isMove = entry.action === 'move' || entry.action === 'move_link';
          let sanitizedTargetPath = null;

          if (isMove) {
            const targetCheck = validateTriageMdPath(op.target);
            if (!targetCheck.ok) {
              record(entry, 'skipped', targetCheck.reason);
              continue;
            }
            entry.target = targetCheck.path;

            if (targetCheck.folder === '' || isTriageProtectedPath(targetCheck.path)) {
              record(entry, 'skipped', 'protected_path');
              continue;
            }
            if (targetCheck.path.toLowerCase().startsWith('00 inbox/')) {
              record(entry, 'skipped', 'target_inside_inbox');
              continue;
            }
            if (
              !sanitizeTitleCore(targetCheck.stem) ||
              TRIAGE_COMBINING_DIACRITIC_RE.test(targetCheck.stem) ||
              TRIAGE_COMBINING_DIACRITIC_RE.test(targetCheck.folder)
            ) {
              record(entry, 'skipped', 'invalid_target_name');
              continue;
            }

            const sanitizedStem = safeTitle(targetCheck.stem);
            sanitizedTargetPath = targetCheck.folder
              ? `${targetCheck.folder}/${sanitizedStem}.md`
              : `${sanitizedStem}.md`;
            if (sanitizedStem !== targetCheck.stem) {
              entry.requested_target = targetCheck.path;
            }
            entry.target = sanitizedTargetPath;

            if (isTriageProtectedPath(sanitizedTargetPath)) {
              record(entry, 'skipped', 'protected_path');
              continue;
            }
            if (sanitizedTargetPath.toLowerCase().startsWith('00 inbox/')) {
              record(entry, 'skipped', 'target_inside_inbox');
              continue;
            }

            if (targetCheck.folder) {
              const parentFolder = vault.getAbstractFileByPath(targetCheck.folder);
              if (!parentFolder || parentFolder instanceof TFile) {
                record(entry, 'skipped', 'missing_target_folder');
                continue;
              }
            }

            const allFiles =
              typeof vault.getFiles === 'function'
                ? vault.getFiles()
                : (vault.getAllLoadedFiles?.() || []).filter(file => file instanceof TFile);
            const targetLower = sanitizedTargetPath.toLowerCase();
            const hasCaseInsensitiveCollision = allFiles.some(
              file => normalizePath(file.path).toLowerCase() === targetLower,
            );
            if (hasCaseInsensitiveCollision || (await adapter.exists?.(sanitizedTargetPath))) {
              record(entry, 'skipped', 'target_exists');
              continue;
            }
          }

          const expectedSha = typeof op.source_sha256 === 'string' ? op.source_sha256.trim() : '';
          if (!TRIAGE_SHA256_RE.test(expectedSha)) {
            record(entry, 'skipped', 'invalid_sha256');
            continue;
          }

          const initialMtime = sourceFile.stat?.mtime;
          let actualSha;
          let sourceBuf;
          try {
            const rawBytes = await adapter.readBinary(sourceFile.path);
            sourceBuf = ArrayBuffer.isView(rawBytes)
              ? Buffer.from(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength)
              : Buffer.from(rawBytes);
            actualSha = crypto.createHash('sha256').update(sourceBuf).digest('hex');
          } catch (readBinErr) {
            record(entry, 'failed', `read_binary_failed: ${readBinErr?.message || String(readBinErr)}`);
            continue;
          }

          if (actualSha.toLowerCase() !== expectedSha.toLowerCase()) {
            record(entry, 'skipped', 'sha256_mismatch');
            continue;
          }

          const parsedExisting = this.parseExpandNoteContent(sourceBuf.toString('utf8'));
          const existingProps = parsedExisting.ok ? parsedExisting.props : {};
          const hasExplicitFrontmatter = Object.hasOwn(op, 'frontmatter');
          if (
            hasExplicitFrontmatter &&
            (op.frontmatter === null || typeof op.frontmatter !== 'object' || Array.isArray(op.frontmatter))
          ) {
            record(entry, 'skipped', 'invalid_frontmatter');
            continue;
          }
          const hasFrontmatterPatch = hasExplicitFrontmatter;
          const fmCheck = this.validateTriageFrontmatter(
            hasExplicitFrontmatter ? op.frontmatter : undefined,
            existingProps,
            entry.action,
          );
          if (!fmCheck.ok) {
            record(entry, 'skipped', fmCheck.reason);
            continue;
          }

          if (
            sourceFile.path !== sourceCheck.path ||
            (typeof initialMtime === 'number' && sourceFile.stat?.mtime !== initialMtime)
          ) {
            record(entry, 'skipped', 'sha256_mismatch');
            continue;
          }
          try {
            const recheckBytes = await adapter.readBinary(sourceCheck.path);
            const recheckBuf = ArrayBuffer.isView(recheckBytes)
              ? Buffer.from(recheckBytes.buffer, recheckBytes.byteOffset, recheckBytes.byteLength)
              : Buffer.from(recheckBytes);
            const recheckSha = crypto.createHash('sha256').update(recheckBuf).digest('hex');
            if (recheckSha.toLowerCase() !== expectedSha.toLowerCase()) {
              record(entry, 'skipped', 'sha256_mismatch');
              continue;
            }
          } catch (recheckErr) {
            record(entry, 'failed', `read_binary_failed: ${recheckErr?.message || String(recheckErr)}`);
            continue;
          }

          try {
            await fileManager.processFrontMatter(sourceFile, fm => {
              this.applyTriageFrontmatter(
                fm,
                hasFrontmatterPatch ? op.frontmatter : null,
                entry.action,
                sourceCheck.path,
              );
            });
          } catch (fmErr) {
            record(entry, 'failed', fmErr?.message || String(fmErr));
            continue;
          }

          if (isMove) {
            try {
              await fileManager.renameFile(sourceFile, sanitizedTargetPath);
            } catch (renameErr) {
              record(entry, 'failed_after_frontmatter', renameErr?.message || String(renameErr));
              continue;
            }

            const targetAfter = vault.getAbstractFileByPath(sanitizedTargetPath);
            const oldAfter = vault.getAbstractFileByPath(sourceCheck.path);
            if (!(targetAfter instanceof TFile)) {
              record(entry, 'failed_after_frontmatter', 'verify_target_missing');
              continue;
            }
            if (oldAfter) {
              record(entry, 'failed_after_frontmatter', 'verify_source_still_exists');
              continue;
            }
            record(entry, 'applied', 'ok');
          } else {
            const deferredAfter = vault.getAbstractFileByPath(sourceCheck.path);
            if (!(deferredAfter instanceof TFile)) {
              record(entry, 'failed_after_frontmatter', 'verify_source_missing');
              continue;
            }
            record(entry, 'applied', 'deferred');
          }
        } finally {
          this.expandingFiles.delete(sourceFile);
        }
      }

      const now = new Date();
      const stamp = formatTriageTimestamp(now);
      let planArchived = false;
      if (applied > 0) {
        const archivePath = uniqueSiblingFilePath(
          fs,
          path,
          triageDir,
          `triage_plan_applied_${stamp}`,
          '.json',
        );
        try {
          fs.renameSync(planPath, archivePath);
          planArchived = true;
        } catch (archiveErr) {
          new Notice(
            `Applied triage operations, but archiving triage_plan.json failed: ${archiveErr?.message || String(archiveErr)}`,
          );
        }
      }

      const report = {
        version: 1,
        timestamp: now.toISOString(),
        plan_version: plan.version,
        plan_archived: planArchived,
        summary: {
          total: plan.operations.length,
          applied,
          skipped,
          failed,
        },
        operations: results,
      };

      const reportPayload = JSON.stringify(report, null, 2) + '\n';
      const MAX_REPORT_RETRIES = 100;
      let reportWritten = false;
      let lastWriteErr = null;
      for (let attempt = 1; attempt <= MAX_REPORT_RETRIES; attempt++) {
        const candidateName =
          attempt === 1
            ? `triage_report_${stamp}.json`
            : `triage_report_${stamp}-${attempt}.json`;
        const reportPath = path.join(triageDir, candidateName);
        try {
          fs.writeFileSync(reportPath, reportPayload, { encoding: 'utf8', flag: 'wx' });
          reportWritten = true;
          break;
        } catch (writeErr) {
          lastWriteErr = writeErr;
          if (writeErr?.code === 'EEXIST') continue;
          break;
        }
      }
      if (!reportWritten) {
        new Notice(`Failed to write triage report: ${lastWriteErr?.message || String(lastWriteErr)}`);
      }

      new Notice(`Applied: ${applied} | Skipped: ${skipped} | Failed: ${failed}`);
      return report;
    } finally {
      this.applyingTriagePlan = false;
    }
  }

  async pickAndExtractPdf() {
    if (!Platform?.isDesktopApp) return null;
    const { workspace, vault } = this.app;
    const active = workspace.getActiveFile?.();
    if (active instanceof TFile && active.extension?.toLowerCase() === 'pdf') {
      return this.extractPdf(active);
    }
    const allFiles =
      typeof vault.getFiles === 'function'
        ? vault.getFiles()
        : (vault.getAllLoadedFiles?.() || []).filter(file => file instanceof TFile);
    const pdfs = allFiles
      .filter(file => file instanceof TFile && file.extension?.toLowerCase() === 'pdf')
      .sort((a, b) => a.path.localeCompare(b.path, 'en'));
    if (!pdfs.length) {
      new Notice('No PDF files found in this vault.');
      return null;
    }
    const chosen = await this.choose(
      pdfs.map(file => ({ value: file, label: file.path })),
      'Select a PDF file to extract',
    );
    if (!(chosen instanceof TFile)) return null;
    return this.extractPdf(chosen);
  }

  async openExtractedNote(vaultPath) {
    if (this._unloaded || !vaultPath) return null;
    const { vault, workspace } = this.app;
    const targetPath = normalizePath(vaultPath);
    let target = vault.getAbstractFileByPath(targetPath);
    if (!(target instanceof TFile) && typeof vault.adapter?.exists === 'function') {
      for (let attempt = 0; attempt < 6; attempt++) {
        if (this._unloaded) return null;
        if (!(await vault.adapter.exists(targetPath))) break;
        await this.delay(150);
        if (this._unloaded) return null;
        target = vault.getAbstractFileByPath(targetPath);
        if (target instanceof TFile) break;
      }
    }
    if (this._unloaded || !(target instanceof TFile)) return null;
    const leaf = workspace.getLeaf?.('tab') || workspace.getLeaf?.(true) || this.mainLeaf();
    await leaf?.openFile?.(target);
    return target;
  }

  spawnPdfAttempt(childProcess, command, args, options, onStdoutLine) {
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = childProcess.spawn(command, args, options);
      } catch (error) {
        reject(error);
        return;
      }
      this._activeChildren?.add(child);
      if (this._unloaded) {
        try {
          child?.kill?.();
        } catch {
          // ignore kill errors during unload
        }
      }
      let settled = false;
      let stdoutBuffer = '';
      let stderrBuffer = '';

      const flushStdout = (chunk, isFinal) => {
        if (chunk) stdoutBuffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        const lines = stdoutBuffer.split(/\r?\n/);
        stdoutBuffer = isFinal ? '' : lines.pop() ?? '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed && !this._unloaded) onStdoutLine(trimmed);
        }
      };

      child.stdout?.setEncoding?.('utf8');
      child.stderr?.setEncoding?.('utf8');
      child.stdout?.on('data', data => flushStdout(data, false));
      child.stderr?.on('data', data => {
        stderrBuffer += typeof data === 'string' ? data : data.toString('utf8');
      });
      child.on('error', error => {
        this._activeChildren?.delete(child);
        if (settled) return;
        settled = true;
        reject(error);
      });
      child.on('close', code => {
        this._activeChildren?.delete(child);
        if (settled) return;
        settled = true;
        flushStdout('', true);
        resolve({ code, stderr: stderrBuffer });
      });
    });
  }

  async spawnPdfExtractor(childProcess, repoRoot, scriptPath, pdfAbsPath, onStdoutLine) {
    const baseEnv = typeof process !== 'undefined' && process.env ? process.env : {};
    const options = {
      cwd: repoRoot,
      shell: false,
      windowsHide: true,
      env: { ...baseEnv, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
    };
    const scriptArgs = [scriptPath, pdfAbsPath];
    const isWindows = typeof process !== 'undefined' && process.platform === 'win32';
    const isStoreAliasResult = res => {
      if (!res || res.code === 0) return false;
      if (res.code === 9009) return true;
      const stderr = String(res.stderr || '');
      return /was not found; run without arguments to install from the Microsoft Store|App execution aliases/i.test(
        stderr,
      );
    };
    let result;
    try {
      result = await this.spawnPdfAttempt(childProcess, 'python', scriptArgs, options, onStdoutLine);
    } catch (error) {
      if (isWindows && !this._unloaded && error?.code === 'ENOENT') {
        return this.spawnPdfAttempt(childProcess, 'py', ['-3', ...scriptArgs], options, onStdoutLine);
      }
      throw error;
    }
    if (isWindows && !this._unloaded && isStoreAliasResult(result)) {
      return this.spawnPdfAttempt(childProcess, 'py', ['-3', ...scriptArgs], options, onStdoutLine);
    }
    return result;
  }

  async extractPdf(file) {
    if (!Platform?.isDesktopApp) return null;
    if (!(file instanceof TFile) || file.extension?.toLowerCase() !== 'pdf') {
      new Notice('Only PDF files can be extracted.');
      return null;
    }

    const { childProcess, fs, path } = this.desktopNode();
    const adapter = this.app?.vault?.adapter;
    const vaultBasePath = typeof adapter?.getBasePath === 'function' ? adapter.getBasePath() : '';
    if (!vaultBasePath) {
      new Notice('Vault disk path is unavailable.');
      return null;
    }

    const resolvedVault = path.resolve(vaultBasePath);
    const repoRoot = path.dirname(resolvedVault);
    const scriptPath = path.join(repoRoot, 'scripts', 'pdf_to_md.py');
    if (!fs.existsSync(scriptPath)) {
      new Notice('Extractor script scripts/pdf_to_md.py was not found in the repository root.');
      return null;
    }

    this.activePdfExtractions ||= new Set();
    if (this.activePdfExtractions.has(file)) {
      new Notice(`PDF extraction for "${file.name}" is already in progress.`);
      return null;
    }
    this.activePdfExtractions.add(file);

    const pdfAbsPath = path.join(resolvedVault, ...file.path.split('/'));
    const progressNotice = new Notice(`Starting PDF extraction: ${file.name}...`, 0);
    this._activeNotices?.add(progressNotice);
    let outputPath = '';

    try {
      const result = await this.spawnPdfExtractor(
        childProcess,
        repoRoot,
        scriptPath,
        pdfAbsPath,
        line => {
          if (this._unloaded) return;
          const progressMatch = line.match(/^PROGRESS:(\d+)\/(\d+)$/);
          if (progressMatch) {
            setNoticeMessage(
              progressNotice,
              `Extracting ${file.name}: page ${progressMatch[1]} of ${progressMatch[2]}...`,
            );
            return;
          }
          if (line.startsWith('OUTPUT:')) {
            outputPath = line.slice('OUTPUT:'.length).trim();
          }
        },
      );

      if (this._unloaded) return null;

      if (result.code === 0) {
        new Notice(
          outputPath
            ? `PDF extraction completed for "${file.name}": ${outputPath}`
            : `PDF extraction completed for "${file.name}".`,
        );
        await this.openExtractedNote(outputPath);
        return outputPath || true;
      }

      const reason =
        result.stderr
          .split(/\r?\n/)
          .map(line => line.trim())
          .filter(Boolean)
          .slice(-1)[0] || `Exit code ${result.code}`;
      new Notice(`PDF extraction failed for "${file.name}": ${reason}`, 10000);
      return null;
    } catch (error) {
      if (this._unloaded) return null;
      const msg =
        error?.code === 'ENOENT'
          ? 'Python (python or py) was not found; install Python first.'
          : error?.message || String(error);
      new Notice(`PDF extraction failed for "${file.name}": ${msg}`, 10000);
      return null;
    } finally {
      this._activeNotices?.delete(progressNotice);
      progressNotice.hide?.();
      this.activePdfExtractions.delete(file);
    }
  }

  async streamCapture() {
    const { vault } = this.app;
    const now = new Date();
    const today = localDate(now);
    const shamsi = gregorianToJalali(today);
    const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(pad2).join('');
    const stem = `${INBOX}/${today}-${time}`;
    await this.ensureFolder(INBOX);
    for (let suffix = 0; ; suffix++) {
      const path = suffix ? `${stem}-${suffix}.md` : `${stem}.md`;
      if (await this.pathExists(path)) continue;
      let file;
      try {
        file = await vault.create(path, '\n');
      } catch (error) {
        if (!(await this.pathExists(path))) throw error;
        continue;
      }
      await this.app.fileManager.processFrontMatter(file, fm => {
        fm.type = 'knowledge';
        fm.date = today;
        fm.date_shamsi = shamsi;
        fm.aliases = [];
        fm.related = [];
      });
      const text = await vault.read(file);
      return this.openForWriting(file, text.split('\n').length - 1);
    }
  }
};

module.exports.K = K;
module.exports.resolveKind = resolveKind;
module.exports.gregorianToJalali = gregorianToJalali;
module.exports.toggleRlmOnLine = toggleRlmOnLine;
module.exports.stripNonProseTokens = stripNonProseTokens;
module.exports.analyzeLineDirection = analyzeLineDirection;
module.exports.detectLineDirection = detectLineDirection;
module.exports.computeLineDirections = computeLineDirections;
module.exports.applyReadingAutoBidi = applyReadingAutoBidi;
module.exports.safeTitle = safeTitle;
module.exports.utf8ByteLength = utf8ByteLength;
module.exports.toVaultWikilink = toVaultWikilink;
module.exports.appendRelatedUnique = appendRelatedUnique;
module.exports.isoDateValue = isoDateValue;
module.exports.wikilinkTarget = wikilinkTarget;
