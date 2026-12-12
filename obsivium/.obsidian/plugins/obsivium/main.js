'use strict';

const { Plugin, Notice, Platform, SuggestModal, Modal, TFile, MarkdownView, parseYaml, normalizePath } = require('obsidian');

const LAST_PATH = 'obsivium.lastPath.v1';
const INBOX = '00 Inbox';
const SESSIONS_FOLDER = '30 Areas/University/Sessions';
const DASHBOARDS = [
  '00 Home.md',
  '99 System/Dashboards/University.md',
  '99 System/Dashboards/Projects.md',
  '99 System/Dashboards/Knowledge.md',
  '99 System/Dashboards/Library.md',
];
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const RLM = '\u200F';
const LRM = '\u200E';
const RLM_PREFIX_RE = /^(\s*(?:(?:>\s*)+)?(?:(?:#{1,6}\s+)|(?:(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?))?)/;
const EXERCISE_PREFIX_RE = /^EX\s*-\s*/i;
const RTL_CHAR_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/g;
const LTR_CHAR_RE = /[A-Za-z]/g;
const READING_TARGET_SELECTOR = 'p, h1, h2, h3, h4, h5, h6, li';
const READING_SKIP_SELECTOR =
  '.bases-view, .bases-table, .metadata-container, .ivium-capture-buttons, pre, code, .math, mjx-container, .callout-title, table';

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

function isoDateValue(value) {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString().slice(0, 10) : '';
  }
  if (typeof value !== 'string') return '';
  const match = value.trim().match(/^(\d{4}-\d{2}-\d{2})(?:T.*)?$/);
  return match && validISO(match[1]) ? match[1] : '';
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

function safeTitle(value) {
  return String(value || '')
    .replace(/[\\/:*?"<>|\[\]#^\r\n]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
    .slice(0, 120);
}

function wikilinkTarget(value) {
  if (typeof value !== 'string') return '';
  let inner = value.trim();
  if (inner.startsWith('[[') && inner.endsWith(']]')) {
    inner = inner.slice(2, -2).trim();
  } else {
    return '';
  }
  const pipeIdx = inner.indexOf('|');
  if (pipeIdx >= 0) inner = inner.slice(0, pipeIdx);
  const hashIdx = inner.indexOf('#');
  if (hashIdx >= 0) inner = inner.slice(0, hashIdx);
  return inner.trim();
}

function normalizeLinkCompare(target) {
  const clean = target.replace(/\\/g, '/').replace(/\.md$/i, '').trim();
  const parts = clean.split('/');
  return {
    full: clean.toLowerCase(),
    basename: (parts[parts.length - 1] || '').toLowerCase(),
  };
}

function toStringList(value) {
  if (Array.isArray(value)) {
    return value.filter(item => typeof item === 'string' && item.trim() !== '').map(item => item.trim());
  }
  if (typeof value === 'string' && value.trim() !== '') {
    return [value.trim()];
  }
  return [];
}

function appendRelatedUnique(existing, additions) {
  const result = toStringList(existing);
  const seen = new Set(
    result.map(entry => {
      const target = wikilinkTarget(entry);
      return target ? `link:${normalizeLinkCompare(target).full}` : `raw:${entry.toLowerCase()}`;
    }),
  );
  const seenBasenames = new Set(
    result.map(entry => wikilinkTarget(entry)).filter(Boolean).map(t => normalizeLinkCompare(t).basename),
  );
  for (const raw of additions) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const trimmed = raw.trim();
    const target = wikilinkTarget(trimmed);
    const key = target ? `link:${normalizeLinkCompare(target).full}` : `raw:${trimmed.toLowerCase()}`;
    const base = target ? normalizeLinkCompare(target).basename : '';
    if (seen.has(key) || (base && seenBasenames.has(base))) continue;
    seen.add(key);
    if (base) seenBasenames.add(base);
    result.push(trimmed);
  }
  return result;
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
  const match = line.match(RLM_PREFIX_RE);
  const offset = match ? match[1].length : 0;
  if (line.charAt(offset) === RLM) {
    return line.slice(0, offset) + line.slice(offset + 1);
  }
  return line.slice(0, offset) + RLM + line.slice(offset);
}

function stripNonProseTokens(text) {
  return text
    .replace(/%%[^%]*%%/g, '')
    .replace(/`[^`]*`/g, '')
    .replace(/\$[^$\n]+\$/g, '')
    .replace(/<\/?[A-Za-z][^>]*>/g, '');
}

function countMatches(text, regex) {
  const matches = text.match(regex);
  return matches ? matches.length : 0;
}

function detectLineDirection(rawText) {
  if (typeof rawText !== 'string' || !rawText) return null;
  const stripped = rawText.replace(RLM_PREFIX_RE, '');
  if (stripped.startsWith(RLM)) return 'rtl';
  if (stripped.startsWith(LRM)) return 'ltr';

  const primary = stripNonProseTokens(stripped)
    .replace(/\[\[[^\]|]+\|([^\]]+)\]\]/g, '$1')
    .replace(/\[\[[^\]|]+\]\]/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/(^|\s)#[A-Za-z0-9_/-]+/g, '$1');

  let rtlCount = countMatches(primary, RTL_CHAR_RE);
  let ltrCount = countMatches(primary, LTR_CHAR_RE);

  if (rtlCount === 0 && ltrCount === 0) {
    const fallback = stripNonProseTokens(stripped)
      .replace(/\[\[[^\]|]+\|([^\]]+)\]\]/g, '$1')
      .replace(/\[\[(?:[^\]|]*\/)?([^\]|/]+)\]\]/g, '$1')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/https?:\/\/\S+/g, '')
      .replace(/(^|\s)#[A-Za-z0-9_/-]+/g, '$1');
    rtlCount = countMatches(fallback, RTL_CHAR_RE);
    ltrCount = countMatches(fallback, LTR_CHAR_RE);
  }

  if (rtlCount > 0 && rtlCount >= ltrCount) return 'rtl';
  if (ltrCount > 0) return 'ltr';
  return null;
}

function computeLineDirections(lines) {
  if (!Array.isArray(lines) || lines.length === 0) return [];
  const out = new Array(lines.length).fill(null);
  let start = 0;

  if (typeof lines[0] === 'string' && /^---\s*$/.test(lines[0])) {
    for (let j = 1; j < lines.length; j++) {
      if (typeof lines[j] === 'string' && /^(?:---|\.\.\.)\s*$/.test(lines[j])) {
        start = j + 1;
        break;
      }
    }
  }

  let fenceChar = '';
  let fenceLen = 0;
  let inMath = false;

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
      const mathMatch = line.match(/^\s*(?:>\s*)*\$\$/);
      if (mathMatch) {
        if (!line.slice(mathMatch[0].length).includes('$$')) {
          inMath = false;
        }
      } else if (line.includes('$$')) {
        inMath = false;
      }
      continue;
    }

    const fenceOpen = line.match(/^\s*(?:>\s*)*(`{3,}|~{3,})/);
    if (fenceOpen) {
      const char = fenceOpen[1][0];
      if (char !== '`' || !line.slice(fenceOpen[0].length).includes('`')) {
        fenceChar = char;
        fenceLen = fenceOpen[1].length;
        continue;
      }
    }

    const mathOpen = line.match(/^\s*(?:>\s*)*\$\$/);
    if (mathOpen) {
      if (!line.slice(mathOpen[0].length).includes('$$')) {
        inMath = true;
      }
      continue;
    }

    if (
      /^\s*(?:>\s*)*\|/.test(line) ||
      /^\s*(?:>\s*)+\[![^\]]+\]/.test(line) ||
      /^\s*(?:---|\*\*\*|___)\s*$/.test(line)
    ) {
      continue;
    }

    out[i] = detectLineDirection(line);
  }

  return out;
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

function collectReadingText(root, includeUnaliasedInternalLinks) {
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
      if (tag === 'ul' || tag === 'ol' || tag === 'pre' || tag === 'code' || tag === 'mjx-container') {
        return;
      }
      if (node.classList?.contains('math')) return;
      if (tag === 'a') {
        if (node.classList?.contains('external-link') || node.classList?.contains('tag')) return;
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

function applyReadingAutoBidi(el) {
  if (!el) return;
  const targets = [];
  if (typeof el.matches === 'function' && el.matches(READING_TARGET_SELECTOR)) {
    targets.push(el);
  }
  if (typeof el.querySelectorAll === 'function') {
    for (const node of el.querySelectorAll(READING_TARGET_SELECTOR)) {
      targets.push(node);
    }
  }
  for (const node of targets) {
    if (isInsideReadingSkip(node)) continue;
    let dir = detectLineDirection(collectReadingText(node, false));
    if (!dir) {
      dir = detectLineDirection(collectReadingText(node, true));
    }
    if (dir === 'rtl') {
      node.setAttribute?.('dir', 'rtl');
      node.classList?.add('ivium-bidi-rtl');
      node.classList?.remove('ivium-bidi-ltr');
    } else if (dir === 'ltr') {
      node.setAttribute?.('dir', 'ltr');
      node.classList?.add('ivium-bidi-ltr');
      node.classList?.remove('ivium-bidi-rtl');
    } else {
      node.classList?.remove('ivium-bidi-rtl');
      node.classList?.remove('ivium-bidi-ltr');
    }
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

    const buildDecorations = view => {
      const visibleRanges = view?.visibleRanges || [];
      const doc = view?.state?.doc;
      if (!doc || !visibleRanges.length) return Decoration.none;

      let maxVisibleLine = 0;
      for (const range of visibleRanges) {
        const endLine = doc.lineAt(range.to).number;
        if (endLine > maxVisibleLine) maxVisibleLine = endLine;
      }
      if (maxVisibleLine === 0) return Decoration.none;

      const lines = new Array(maxVisibleLine);
      for (let lineNo = 1; lineNo <= maxVisibleLine; lineNo++) {
        lines[lineNo - 1] = doc.line(lineNo).text;
      }
      const directions = computeLineDirections(lines);

      const builder = new RangeSetBuilder();
      let lastDecoratedLine = 0;
      for (const range of visibleRanges) {
        const startLine = doc.lineAt(range.from).number;
        const endLine = doc.lineAt(range.to).number;
        for (let lineNo = Math.max(startLine, lastDecoratedLine + 1); lineNo <= endLine; lineNo++) {
          lastDecoratedLine = lineNo;
          const dir = directions[lineNo - 1];
          if (!dir) continue;
          const line = doc.line(lineNo);
          builder.add(line.from, line.from, dir === 'rtl' ? rtlLineDeco : ltrLineDeco);
        }
      }
      return builder.finish();
    };

    return ViewPlugin.fromClass(
      class {
        constructor(view) {
          this.decorations = buildDecorations(view);
        }

        update(update) {
          if (update.docChanged || update.viewportChanged) {
            this.decorations = buildDecorations(update.view);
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
    this.items = items.map(item => ({ item, key: searchKey(item.label) }));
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
      const cleaned = safeTitle(input.value);
      if (!cleaned) {
        new Notice('Please enter a valid note title.');
        input.focus();
        return;
      }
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
    this.creationQueue = Promise.resolve();
    this.dashboardUpdates = new Set();
    this.expandingFiles = new Set();
    this.activePdfExtractions = new Set();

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
        const kind = resolveKind(token);
        if (!kind && !Object.hasOwn(actions, token)) continue;
        const text = kind ? K[kind].label : ACTION_LABELS[token];
        const button = el.createEl('button', { text });
        button.addEventListener('click', async () => {
          button.disabled = true;
          try {
            await this.run(kind ? () => this.request(kind, ctx.sourcePath) : actions[token]);
          } finally {
            button.disabled = false;
          }
        });
      }
    });
  }

  async run(action) {
    try {
      return await action();
    } catch (error) {
      new Notice(error?.message || String(error));
      return null;
    }
  }

  toggleRlm(editor) {
    if (!editor) return false;
    const from = editor.getCursor('from');
    const to = editor.getCursor('to');
    let endLine = to.line;
    if (to.line > from.line && to.ch === 0) {
      endLine = to.line - 1;
    }
    for (let lineNo = from.line; lineNo <= endLine; lineNo++) {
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
      !(file instanceof TFile) ||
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
    if (!(file instanceof TFile)) {
      new Notice('No recent work note is recorded yet; open a note first.');
      return null;
    }
    await this.mainLeaf().openFile(file, { state: { mode: 'source' } });
    return file;
  }

  async properties(path) {
    const { vault, workspace } = this.app;
    const file = path && vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw new Error('Open a note first.');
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
    return file ? this.app.metadataCache.getFileCache(file)?.frontmatter || {} : {};
  }

  async readProperties(file) {
    if (!(file instanceof TFile)) return {};
    const indexed = this.app.metadataCache.getFileCache(file);
    if (indexed?.frontmatter) return indexed.frontmatter;
    try {
      const header = (await this.app.vault.read(file)).match(FRONTMATTER);
      return header ? parseYaml(header[1]) || {} : {};
    } catch {
      return {};
    }
  }

  resolveLinkFile(value, fromPath = '') {
    const target = wikilinkTarget(value);
    if (!target) return null;
    const direct = this.app.metadataCache?.getFirstLinkpathDest?.(target, fromPath);
    if (direct instanceof TFile) return direct;
    const normalized = target.replace(/\\/g, '/');
    const candidate = normalized.endsWith('.md') ? normalized : `${normalized}.md`;
    const byPath = this.app.vault.getAbstractFileByPath(candidate);
    if (byPath instanceof TFile) return byPath;
    const baseLower = normalizeLinkCompare(target).basename;
    return (
      this.app.vault
        .getMarkdownFiles()
        .find(f => f.basename.toLowerCase() === baseLower) || null
    );
  }

  linksMatchCourse(linkValue, courseFile, fromPath = '') {
    if (typeof linkValue !== 'string' || !linkValue.trim()) return false;
    const resolved = this.resolveLinkFile(linkValue, fromPath);
    if (resolved instanceof TFile) {
      return resolved.path === courseFile.path;
    }
    const rawTarget = wikilinkTarget(linkValue);
    if (!rawTarget) return false;
    const norm = normalizeLinkCompare(rawTarget);
    const courseNoExt = courseFile.path.replace(/\.md$/i, '').toLowerCase();
    return norm.full === courseNoExt || norm.basename === courseFile.basename.toLowerCase();
  }

  async nextSessionNumber(courseFile) {
    if (!(courseFile instanceof TFile)) return 1;
    let maxNo = 0;
    for (const file of this.app.vault.getMarkdownFiles()) {
      if (!file.path.startsWith(`${SESSIONS_FOLDER}/`)) continue;
      const props = await this.readProperties(file);
      if (props.type !== 'session') continue;
      const courses = toStringList(props.course);
      if (!courses.some(entry => this.linksMatchCourse(entry, courseFile, file.path))) continue;
      const num = typeof props.session_no === 'string' ? Number(digits(props.session_no).trim()) : props.session_no;
      if (typeof num === 'number' && Number.isFinite(num) && num > 0) {
        maxNo = Math.max(maxNo, Math.floor(num));
      }
    }
    return maxNo + 1;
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

  async uniqueNotePath(folder, baseTitle, currentPath = '') {
    const cleanFolder = folder ? normalizePath(folder) : '';
    const cleanTitle = safeTitle(baseTitle) || 'Untitled';
    for (let n = 1; Number.isSafeInteger(n); n++) {
      const name = n === 1 ? `${cleanTitle}.md` : `${cleanTitle} ${n}.md`;
      const target = normalizePath(cleanFolder ? `${cleanFolder}/${name}` : name);
      if (target === currentPath) return target;
      if (!(await this.pathExists(target))) return target;
    }
    throw new Error('Could not find a unique filename at destination.');
  }

  async resolveHostContext(kind, sourcePath) {
    const { vault } = this.app;
    let host = sourcePath ? vault.getAbstractFileByPath(sourcePath) : null;
    if (!(host instanceof TFile) || isSystemOrDashboard(host) || host.path.startsWith(`${INBOX}/`)) {
      host = null;
    }
    let hostProps = host ? await this.readProperties(host) : {};
    if (hostProps.type === 'hub') {
      host = null;
      hostProps = {};
    }

    let courseFile = null;
    if (kind === 'session') {
      if (host && hostProps.type === 'course') {
        courseFile = host;
      } else {
        const courses = [];
        for (const f of vault.getMarkdownFiles()) {
          if (isSystemOrDashboard(f) || f.path.startsWith(`${INBOX}/`)) continue;
          const p = await this.readProperties(f);
          if (p.type === 'course') courses.push(f);
        }
        courses.sort((a, b) => a.basename.localeCompare(b.basename, 'en'));
        if (courses.length > 0) {
          courseFile = await this.choose(
            courses.map(c => ({ value: c, label: c.basename })),
            'Select a course for this session',
          );
          if (!courseFile) return null;
        }
      }
    }

    return { host, hostProps, courseFile };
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
      let sessionNo = 1;
      if (kind === 'course' && ctx.host && ctx.hostProps.type === 'term') {
        initialValue = `${ctx.host.basename} - `;
      } else if (kind === 'session') {
        if (ctx.courseFile) {
          sessionNo = await this.nextSessionNumber(ctx.courseFile);
          initialValue = `${ctx.courseFile.basename} - Session ${pad2(sessionNo)}`;
        } else {
          initialValue = 'Session 01';
        }
      }

      const enteredTitle = await this.promptTitle({
        title: K[kind].label,
        placeholder: `${K[kind].label} title...`,
        initialValue,
      });
      if (!enteredTitle) return null;

      const finalTitle =
        kind === 'exercise' && !EXERCISE_PREFIX_RE.test(enteredTitle)
          ? `EX - ${enteredTitle}`
          : enteredTitle;

      const pending = this.creationQueue.then(() =>
        this.createNote(kind, finalTitle, { ...ctx, sessionNo }),
      );
      this.creationQueue = pending.catch(() => {});
      return await pending;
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
    const cleanBody = templateBody.replaceAll('{{title}}', basename).replace(/^\r?\n/, '');

    const file = await this.app.vault.create(targetPath, cleanBody);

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
        fm.term = `[[${ctx.host.basename}]]`;
      }
      if (kind === 'project' && ctx.host && ctx.hostProps.type === 'area') {
        fm.related = appendRelatedUnique(fm.related, [`[[${ctx.host.basename}]]`]);
      }
      if (kind === 'session') {
        if (ctx.courseFile) fm.course = `[[${ctx.courseFile.basename}]]`;
        fm.session_no = ctx.sessionNo;
      }
      if (
        ['knowledge', 'exercise', 'source'].includes(kind) &&
        ctx.host &&
        ['course', 'project', 'area', 'topic'].includes(ctx.hostProps.type)
      ) {
        fm.related = appendRelatedUnique(fm.related, [`[[${ctx.host.basename}]]`]);
      }
    });

    const content = await this.app.vault.read(file);
    const lines = content.split('\n');
    const firstHeading = lines.findIndex(line => line.startsWith('## '));
    return this.openForWriting(file, firstHeading >= 0 ? firstHeading + 1 : -1);
  }

  mergeTemplateBody(existingBody, templateBody, title) {
    const filledTemplate = templateBody.replaceAll('{{title}}', title).trim();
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

  async expand(file) {
    if (!(file instanceof TFile) || file.extension !== 'md') {
      throw new Error('Open a Markdown note first.');
    }
    if (isSystemOrDashboard(file)) {
      new Notice('Home and system files cannot be expanded.');
      return null;
    }
    if (this.expandingFiles.has(file)) {
      new Notice('This note is already being expanded.');
      return null;
    }
    this.expandingFiles.add(file);
    try {
      const inInbox = file.path.startsWith(`${INBOX}/`);
      const currentProps = await this.readProperties(file);
      let kind = resolveKind(currentProps.type);

      if (inInbox || !kind) {
        const choices = Object.entries(K).map(([value, spec]) => ({
          value,
          label: `${spec.label.replace(/^New /, '')} — ${spec.folder}`,
        }));
        kind = await this.choose(choices, 'Choose target note type');
        if (!kind) return null;
      }

      const spec = K[kind];
      const { props: templateProps, body: templateBody } = await this.loadTemplate(kind);
      const today = localDate();

      await this.app.fileManager.processFrontMatter(file, fm => {
        const existingDate = isoDateValue(fm.date);
        const effectiveDate = existingDate || today;
        const computedShamsi = gregorianToJalali(effectiveDate);

        for (const [key, defVal] of Object.entries(templateProps)) {
          if (isEmptyProp(fm[key])) {
            fm[key] = cloneDefault(defVal);
          }
        }

        fm.type = spec.type;
        fm.date = effectiveDate;
        if (isEmptyProp(fm.date_shamsi)) {
          fm.date_shamsi = computedShamsi;
        }
        if (Object.hasOwn(templateProps, 'aliases') || !isEmptyProp(fm.aliases)) {
          fm.aliases = toStringList(fm.aliases);
        }
        if (Object.hasOwn(templateProps, 'related') || !isEmptyProp(fm.related)) {
          fm.related = toStringList(fm.related);
        }
        normalizeStatus(fm, kind, templateProps);
      });

      await this.app.vault.process(file, text => {
        const clean = text.replace(/^\uFEFF/, '');
        const headerMatch = clean.match(FRONTMATTER);
        const header = headerMatch ? headerMatch[0] : '';
        const body = headerMatch ? clean.slice(header.length) : clean;
        const mergedBody = this.mergeTemplateBody(body, templateBody, file.basename);
        return header + mergedBody;
      });

      let targetBasename = file.basename;
      if (kind === 'exercise' && !EXERCISE_PREFIX_RE.test(targetBasename)) {
        targetBasename = `EX - ${targetBasename}`;
      }
      const destFolder = inInbox
        ? spec.folder
        : file.parent?.path === '/'
          ? ''
          : file.parent?.path || '';
      if (destFolder) await this.ensureFolder(destFolder);

      const desiredPath = normalizePath(
        destFolder ? `${destFolder}/${targetBasename}.md` : `${targetBasename}.md`,
      );
      if (desiredPath !== file.path) {
        const finalPath = await this.uniqueNotePath(destFolder, targetBasename, file.path);
        await this.app.fileManager.renameFile(file, finalPath);
        new Notice(`Expanded and moved to ${finalPath}.`);
      } else {
        new Notice('Note expanded with missing template sections.');
      }
      return file;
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
    if (!vaultPath) return null;
    const { vault, workspace } = this.app;
    const targetPath = normalizePath(vaultPath);
    let target = vault.getAbstractFileByPath(targetPath);
    if (!(target instanceof TFile) && typeof vault.adapter?.exists === 'function') {
      for (let attempt = 0; attempt < 6; attempt++) {
        if (!(await vault.adapter.exists(targetPath))) break;
        await new Promise(resolve => setTimeout(resolve, 150));
        target = vault.getAbstractFileByPath(targetPath);
        if (target instanceof TFile) break;
      }
    }
    if (!(target instanceof TFile)) return null;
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
      let settled = false;
      let stdoutBuffer = '';
      let stderrBuffer = '';

      const flushStdout = (chunk, isFinal) => {
        if (chunk) stdoutBuffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        const lines = stdoutBuffer.split(/\r?\n/);
        stdoutBuffer = isFinal ? '' : lines.pop() ?? '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed) onStdoutLine(trimmed);
        }
      };

      child.stdout?.setEncoding?.('utf8');
      child.stderr?.setEncoding?.('utf8');
      child.stdout?.on('data', data => flushStdout(data, false));
      child.stderr?.on('data', data => {
        stderrBuffer += typeof data === 'string' ? data : data.toString('utf8');
      });
      child.on('error', error => {
        if (settled) return;
        settled = true;
        reject(error);
      });
      child.on('close', code => {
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
    try {
      return await this.spawnPdfAttempt(childProcess, 'python', scriptArgs, options, onStdoutLine);
    } catch (error) {
      const isWindows = typeof process !== 'undefined' && process.platform === 'win32';
      if (isWindows && error?.code === 'ENOENT') {
        return this.spawnPdfAttempt(childProcess, 'py', ['-3', ...scriptArgs], options, onStdoutLine);
      }
      throw error;
    }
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
    let outputPath = '';

    try {
      const result = await this.spawnPdfExtractor(
        childProcess,
        repoRoot,
        scriptPath,
        pdfAbsPath,
        line => {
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
      const msg =
        error?.code === 'ENOENT'
          ? 'Python (python or py) was not found; install Python first.'
          : error?.message || String(error);
      new Notice(`PDF extraction failed for "${file.name}": ${msg}`, 10000);
      return null;
    } finally {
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
module.exports.detectLineDirection = detectLineDirection;
module.exports.computeLineDirections = computeLineDirections;
