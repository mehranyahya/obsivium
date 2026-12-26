'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const REPO_ROOT = path.resolve(__dirname, '..');
const MAIN_JS_PATH = path.join(REPO_ROOT, 'obsivium', '.obsidian', 'plugins', 'obsivium', 'main.js');
const DATES_JS_PATH = path.join(REPO_ROOT, 'obsivium', '.obsidian', 'plugins', 'ivium-dates', 'main.js');
const TEMPLATES_DIR = path.join(REPO_ROOT, 'obsivium', '99 System', 'Templates');

function unquoteYamlScalar(raw) {
  const s = raw.trim();
  if (s === '' || s === 'null' || s === '~') return null;
  if (s === '[]') return [];
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (/^-?\d+$/.test(s)) return Number(s);
  if (s.startsWith('"') && s.endsWith('"')) {
    try {
      return JSON.parse(s);
    } catch {
      return s.slice(1, -1);
    }
  }
  if (s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  return s;
}

function mockParseYaml(yamlText) {
  if (!yamlText || !yamlText.trim()) return {};
  const lines = yamlText.split(/\r?\n/);
  const out = {};
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const m = line.match(/^([A-Za-z0-9_.-]+):(.*)$/);
    if (!m) continue;
    const key = m[1];
    const rest = m[2].trim();
    if (rest === '') {
      const items = [];
      let j = i + 1;
      while (j < lines.length && /^\s+-\s*/.test(lines[j])) {
        items.push(unquoteYamlScalar(lines[j].replace(/^\s+-\s*/, '')));
        j++;
      }
      if (items.length > 0) {
        out[key] = items;
        i = j - 1;
      } else {
        out[key] = null;
      }
    } else if (rest.startsWith('[') && rest.endsWith(']')) {
      const inner = rest.slice(1, -1).trim();
      out[key] = inner ? inner.split(',').map(part => unquoteYamlScalar(part)) : [];
    } else {
      out[key] = unquoteYamlScalar(rest);
    }
  }
  return out;
}

function mockStringifyYaml(obj) {
  const lines = [];
  for (const [key, value] of Object.entries(obj || {})) {
    if (value === undefined) continue;
    if (value === null) {
      lines.push(`${key}:`);
    } else if (Array.isArray(value)) {
      if (value.length === 0) {
        lines.push(`${key}: []`);
      } else {
        lines.push(`${key}:`);
        for (const item of value) {
          lines.push(`  - ${typeof item === 'string' ? JSON.stringify(item) : String(item)}`);
        }
      }
    } else if (typeof value === 'string') {
      lines.push(`${key}: ${value === '' || /[:\[\]{}#&*!|>'"@`]/.test(value) ? JSON.stringify(value) : value}`);
    } else {
      lines.push(`${key}: ${String(value)}`);
    }
  }
  return lines.join('\n') + '\n';
}

function mockGetFrontMatterInfo(text) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return { exists: false, frontmatter: '', contentStart: 0 };
  return {
    exists: true,
    frontmatter: match[1],
    contentStart: match[0].length,
  };
}

function createObsidianMock({
  isDesktopApp = true,
  notices = [],
  activeFile = null,
  initialFiles = {},
  pickedValue = null,
  promptedTitle = null,
  vaultBasePath = path.join(REPO_ROOT, 'obsivium'),
  alwaysUpdateLinks = true,
  exposeGetConfig = true,
} = {}) {
  class Plugin {
    constructor(app, manifest) {
      this.app = app;
      this.manifest = manifest;
      this._commands = [];
      this._events = [];
      this._processors = new Map();
      this._editorExtensions = [];
      this._postProcessors = [];
    }
    addCommand(cmd) {
      this._commands.push(cmd);
      return cmd;
    }
    addRibbonIcon() {}
    registerEvent(ref) {
      this._events.push(ref);
      return ref;
    }
    registerMarkdownCodeBlockProcessor(lang, handler) {
      this._processors.set(lang, handler);
    }
    registerEditorExtension(ext) {
      this._editorExtensions.push(ext);
    }
    registerMarkdownPostProcessor(handler) {
      this._postProcessors.push(handler);
    }
  }

  class Notice {
    constructor(message, timeout) {
      this.message = message;
      this.timeout = timeout;
      this.hidden = false;
      this.updates = [message];
      notices.push(this);
    }
    setMessage(msg) {
      this.message = msg;
      this.updates.push(msg);
    }
    hide() {
      this.hidden = true;
    }
  }

  class TFolder {
    constructor(folderPath) {
      this.path = folderPath || '/';
    }
  }

  class TFile {
    constructor(filePath) {
      this._setPath(filePath);
    }
    _setPath(filePath) {
      this.path = filePath;
      const parts = filePath.split('/');
      this.name = parts[parts.length - 1];
      const dot = this.name.lastIndexOf('.');
      this.extension = dot >= 0 ? this.name.slice(dot + 1) : '';
      this.basename = dot >= 0 ? this.name.slice(0, dot) : this.name;
      const parentPath = parts.slice(0, -1).join('/') || '/';
      this.parent = new TFolder(parentPath);
    }
  }

  const state = {
    activeFile,
    pickedValue,
    promptedTitle,
    titlePrompts: [],
    pickerPrompts: [],
    renameCalls: [],
    processFrontMatterCalls: [],
    files: new Map(),
    contents: new Map(),
    folders: new Set(['/', '00 Inbox', '10 Daily', '20 Projects', '30 Areas', '30 Areas/University', '30 Areas/University/Terms', '30 Areas/University/Courses', '30 Areas/University/Sessions', '40 Knowledge', '50 Library', '99 System', '99 System/Templates', '99 System/Views']),
    localStorage: new Map(),
  };

  for (const [p, content] of Object.entries(initialFiles)) {
    const f = new TFile(p);
    state.files.set(p, f);
    state.contents.set(p, content);
  }

  class SuggestModal {
    constructor(app) {
      this.app = app;
    }
    setPlaceholder(label) {
      this.placeholder = label;
    }
    open() {
      state.pickerPrompts.push({ placeholder: this.placeholder });
      setTimeout(() => {
        const chosen = typeof state.pickedValue === 'function'
          ? state.pickedValue(this.items.map(i => i.item), this.placeholder)
          : state.pickedValue;
        if (chosen !== null && chosen !== undefined) {
          this.onChooseSuggestion(typeof chosen === 'object' && 'value' in chosen ? chosen : { value: chosen, label: String(chosen) });
        } else {
          this.onClose();
        }
      }, 0);
    }
  }

  class Modal {
    constructor(app) {
      this.app = app;
      this.contentEl = {
        empty() {},
        createEl() {
          return { style: {}, addEventListener() {} };
        },
        createDiv() {
          return {
            style: {},
            createEl() {
              return { style: {}, addEventListener() {} };
            },
          };
        },
      };
    }
    open() {
      state.titlePrompts.push({
        title: this.modalTitle,
        placeholder: this.placeholder,
        initialValue: this.initialValue,
      });
      setTimeout(() => {
        const answer = typeof state.promptedTitle === 'function'
          ? state.promptedTitle(this.initialValue, this.modalTitle)
          : state.promptedTitle;
        if (answer) {
          this.settled = true;
          this.resolve(answer);
        } else {
          this.onClose();
        }
      }, 0);
    }
    close() {}
  }

  class MarkdownView {}

  const openedTabs = [];
  const workspaceHandlers = new Map();

  const workspace = {
    getActiveFile: () => state.activeFile,
    on: (name, cb) => {
      if (!workspaceHandlers.has(name)) workspaceHandlers.set(name, []);
      workspaceHandlers.get(name).push(cb);
      return { name, cb };
    },
    getLeavesOfType: () => [],
    getRightLeaf: () => null,
    getLeaf: arg => ({
      arg,
      openFile: async file => {
        openedTabs.push({ arg, file });
      },
    }),
    getMostRecentLeaf: () => ({
      openFile: async file => {
        openedTabs.push({ arg: 'recent', file });
      },
    }),
    onLayoutReady: () => {},
  };

  const vault = {
    configDir: '.obsidian',
    config: { alwaysUpdateLinks },
    getConfig: exposeGetConfig
      ? key => (key === 'alwaysUpdateLinks' ? alwaysUpdateLinks : undefined)
      : undefined,
    adapter: {
      getBasePath: () => vaultBasePath,
      exists: async p => state.files.has(p) || state.folders.has(p),
      read: async p => {
        if (!state.contents.has(p)) throw new Error(`Missing file: ${p}`);
        return state.contents.get(p);
      },
      readBinary: async p => {
        if (!state.contents.has(p)) throw new Error(`Missing file: ${p}`);
        const buf = Buffer.from(state.contents.get(p), 'utf8');
        return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      },
    },
    getFiles: () => Array.from(state.files.values()),
    getAbstractFileByPath: p => {
      if (state.files.has(p)) return state.files.get(p);
      if (state.folders.has(p)) return new TFolder(p);
      return null;
    },
    getMarkdownFiles: () => Array.from(state.files.values()).filter(f => f.extension === 'md'),
    read: async file => {
      if (!state.contents.has(file.path)) throw new Error(`Missing file: ${file.path}`);
      return state.contents.get(file.path);
    },
    create: async (p, content) => {
      if (state.files.has(p)) throw new Error(`Already exists: ${p}`);
      const f = new TFile(p);
      state.files.set(p, f);
      state.contents.set(p, content);
      return f;
    },
    process: async (file, fn) => {
      const current = state.contents.get(file.path) ?? '';
      const next = fn(current);
      state.contents.set(file.path, next);
      return next;
    },
    createFolder: async folderPath => {
      state.folders.add(folderPath);
    },
    on: () => ({}),
  };

  const fileManager = {
    processFrontMatter: async (file, fn) => {
      state.processFrontMatterCalls.push(file.path);
      const current = state.contents.get(file.path) ?? '';
      const info = mockGetFrontMatterInfo(current);
      const fm = info.exists ? mockParseYaml(info.frontmatter) : {};
      const body = info.exists ? current.slice(info.contentStart) : current;
      fn(fm);
      const next = `---\n${mockStringifyYaml(fm)}---\n${body}`;
      state.contents.set(file.path, next);
    },
    renameFile: async (file, newPath) => {
      const oldPath = file.path;
      state.renameCalls.push({ from: oldPath, to: newPath });
      const content = state.contents.get(oldPath);
      state.files.delete(oldPath);
      state.contents.delete(oldPath);
      file._setPath(newPath);
      state.files.set(newPath, file);
      state.contents.set(newPath, content);
    },
  };

  const metadataCache = {
    getFileCache: file => {
      if (!file || !state.contents.has(file.path)) return null;
      const info = mockGetFrontMatterInfo(state.contents.get(file.path));
      return info.exists ? { frontmatter: mockParseYaml(info.frontmatter) } : {};
    },
    getFirstLinkpathDest: (linkpath, _from) => {
      const clean = String(linkpath).replace(/\\/g, '/').replace(/\.md$/i, '');
      for (const f of state.files.values()) {
        if (f.path.replace(/\.md$/i, '') === clean || f.basename === clean) {
          return f;
        }
      }
      return null;
    },
  };

  const app = {
    workspace,
    vault,
    fileManager,
    metadataCache,
    loadLocalStorage: key => state.localStorage.get(key) ?? null,
    saveLocalStorage: (key, val) => state.localStorage.set(key, val),
  };

  return {
    obsidian: {
      Plugin,
      Notice,
      Platform: { isDesktopApp },
      SuggestModal,
      Modal,
      TFile,
      TFolder,
      MarkdownView,
      parseYaml: mockParseYaml,
      stringifyYaml: mockStringifyYaml,
      getFrontMatterInfo: mockGetFrontMatterInfo,
      normalizePath: p => String(p).replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\//, ''),
    },
    app,
    state,
    TFile,
    openedTabs,
    workspaceHandlers,
  };
}

function loadModuleWithMocks(modulePath, { obsidian, fsMock, childProcessMock }) {
  const loadedBuiltins = [];
  const originalLoad = Module._load;
  delete require.cache[require.resolve(modulePath)];

  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'obsidian') return obsidian;
    if (request === 'child_process') {
      loadedBuiltins.push(request);
      if (childProcessMock) return childProcessMock;
    }
    if (request === 'fs') {
      loadedBuiltins.push(request);
      if (fsMock) return fsMock;
    }
    if (request === 'path') {
      loadedBuiltins.push(request);
    }
    if (request === 'crypto') {
      loadedBuiltins.push(request);
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    const Exported = require(modulePath);
    return { Exported, loadedBuiltins };
  } finally {
    Module._load = originalLoad;
  }
}

function loadRealTemplates() {
  const files = {};
  for (const name of fs.readdirSync(TEMPLATES_DIR)) {
    if (!name.endsWith('.md')) continue;
    files[`99 System/Templates/${name}`] = fs.readFileSync(path.join(TEMPLATES_DIR, name), 'utf8');
  }
  return files;
}

function createFakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stdout.setEncoding = () => {};
  child.stderr = new EventEmitter();
  child.stderr.setEncoding = () => {};
  return child;
}

function createEditorMock(lines) {
  const buf = [...lines];
  let cursorFrom = { line: 0, ch: 0 };
  let cursorTo = { line: 0, ch: 0 };
  return {
    buf,
    setSelection(from, to) {
      cursorFrom = from;
      cursorTo = to;
    },
    getCursor(which) {
      return which === 'to' ? cursorTo : cursorFrom;
    },
    getLine(lineNo) {
      return buf[lineNo];
    },
    replaceRange(text, from, to) {
      assert.equal(from.line, to.line);
      const line = buf[from.line];
      buf[from.line] = line.slice(0, from.ch) + text + line.slice(to.ch);
    },
  };
}

test('zero top-level Node built-in require() calls in obsivium and ivium-dates main.js', () => {
  for (const jsPath of [MAIN_JS_PATH, DATES_JS_PATH]) {
    const source = fs.readFileSync(jsPath, 'utf8');
    const stripped = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    let depth = 0;
    const topLevelRequires = [];
    for (const line of stripped.split('\n')) {
      if (depth === 0) {
        for (const match of line.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
          topLevelRequires.push(match[1]);
        }
      }
      for (const ch of line) {
        if (ch === '{') depth++;
        else if (ch === '}') depth = Math.max(0, depth - 1);
      }
    }
    assert.deepEqual(topLevelRequires, ['obsidian'], `Unexpected top-level requires in ${jsPath}`);
  }
});

test('mobile safety: Platform.isDesktopApp = false for both obsivium and ivium-dates', async () => {
  const notices = [];
  const env = createObsidianMock({
    isDesktopApp: false,
    notices,
    initialFiles: loadRealTemplates(),
  });

  const { Exported: CapturePlugin, loadedBuiltins: captureBuiltins } = loadModuleWithMocks(
    MAIN_JS_PATH,
    { obsidian: env.obsidian },
  );
  const { Exported: DatesPlugin, loadedBuiltins: datesBuiltins } = loadModuleWithMocks(
    DATES_JS_PATH,
    { obsidian: env.obsidian },
  );

  const capture = new CapturePlugin(env.app, {});
  const dates = new DatesPlugin(env.app, {});
  capture.onload();
  await dates.onload();

  assert.deepEqual(captureBuiltins, []);
  assert.deepEqual(datesBuiltins, []);
  assert.equal(capture._commands.some(c => c.id === 'extract-pdf-md'), false);
  assert.equal(capture._commands.some(c => c.id === 'apply-triage-plan'), false);
  assert.equal(env.workspaceHandlers.has('file-menu'), false);

  const pdfFile = new env.TFile('90 Attachments/PDFs/lecture.pdf');
  const originalLoad = Module._load;
  const runtimeRequires = [];
  Module._load = function spy(request, parent, isMain) {
    runtimeRequires.push(request);
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    assert.equal(await capture.pickAndExtractPdf(), null);
    assert.equal(await capture.extractPdf(pdfFile), null);
    assert.equal(await capture.applyTriagePlan(), null);
  } finally {
    Module._load = originalLoad;
  }
  assert.deepEqual(runtimeRequires, []);
});

test('all command IDs preserved & added; ivium-create tokens render canonical English labels', () => {
  const env = createObsidianMock({ isDesktopApp: true, initialFiles: loadRealTemplates() });
  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const plugin = new CapturePlugin(env.app, {});
  plugin.onload();

  const commandMap = new Map(plugin._commands.map(c => [c.id, c.name]));
  const expectedCommands = {
    'stream-capture': 'Quick Capture',
    'create-note': 'New Knowledge',
    'create-topic': 'New Topic',
    'create-exercise': 'New Exercise',
    'create-source': 'New Source',
    'create-project': 'New Project',
    'create-area': 'New Area',
    'create-term': 'New Term',
    'create-course': 'New Course',
    'create-session': 'New Session',
    'expand-note': 'Expand Note',
    'resume-work': 'Resume Last Note',
    'show-properties': 'Show Properties',
    'extract-pdf-md': 'Extract PDF Text',
    'apply-triage-plan': 'Apply Triage Plan',
    'insert-rlm': 'Insert RLM',
  };
  for (const [id, name] of Object.entries(expectedCommands)) {
    assert.equal(commandMap.get(id), name);
  }

  const processor = plugin._processors.get('ivium-create');
  assert.ok(processor);
  const buttons = [];
  const el = {
    addClass() {},
    createEl(tag, opts) {
      assert.equal(tag, 'button');
      const btn = { text: opts.text, disabled: false, addEventListener() {} };
      buttons.push(btn);
      return btn;
    },
  };
  processor(
    'stream note knowledge topic exercise source project area term course session expand resume properties',
    el,
    { sourcePath: '00 Home.md' },
  );
  assert.deepEqual(
    buttons.map(b => b.text),
    [
      'Quick Capture',
      'New Knowledge',
      'New Knowledge',
      'New Topic',
      'New Exercise',
      'New Source',
      'New Project',
      'New Area',
      'New Term',
      'New Course',
      'New Session',
      'Expand Note',
      'Resume Last Note',
      'Show Properties',
    ],
  );
});

test('creates all 9 template-backed entity kinds from real templates with EX guard and collision numbering', async () => {
  const templates = loadRealTemplates();
  const env = createObsidianMock({ isDesktopApp: true, initialFiles: templates });
  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const plugin = new CapturePlugin(env.app, {});
  plugin.onload();

  const expectedDestinations = [
    ['knowledge', 'Binary Trees', '40 Knowledge/Binary Trees.md', 'knowledge'],
    ['topic', 'Algorithms Topic', '40 Knowledge/Algorithms Topic.md', 'topic'],
    ['exercise', 'Binary Search', '40 Knowledge/EX - Binary Search.md', 'exercise'],
    ['exercise', 'EX - Already Prefixed', '40 Knowledge/EX - Already Prefixed.md', 'exercise'],
    ['exercise', 'ex - Lower Prefixed', '40 Knowledge/ex - Lower Prefixed.md', 'exercise'],
    ['source', 'Clean Code', '50 Library/Clean Code.md', 'source'],
    ['project', 'Vault Migration', '20 Projects/Vault Migration.md', 'project'],
    ['area', 'University', '30 Areas/University.md', 'area'],
    ['term', 'T4', '30 Areas/University/Terms/T4.md', 'term'],
    ['course', 'T4 - AI', '30 Areas/University/Courses/T4 - AI.md', 'course'],
    ['session', 'T4 - AI - Session 01', '30 Areas/University/Sessions/T4 - AI - Session 01.md', 'session'],
  ];

  for (const [kind, title, expectedPath, expectedType] of expectedDestinations) {
    env.state.promptedTitle = title;
    env.state.pickedValue = kind === 'session' ? items => items[0] : null;
    const created = await plugin.request(kind, '00 Home.md');
    assert.ok(created, `Failed creating ${kind}`);
    assert.equal(created.path, expectedPath);
    const content = env.state.contents.get(expectedPath);
    const fm = mockParseYaml(mockGetFrontMatterInfo(content).frontmatter);
    assert.equal(fm.type, expectedType);
    assert.match(String(fm.date), /^\d{4}-\d{2}-\d{2}$/);
    assert.match(String(fm.date_shamsi), /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(content.includes(`# ${created.basename}`), true);
  }

  // Cancelling course picker for session aborts cleanly
  env.state.pickedValue = null;
  assert.equal(await plugin.request('session', '00 Home.md'), null);

  // Verify collision numbering produces "Name 2.md" and "Name 3.md"
  env.state.promptedTitle = 'Binary Trees';
  const dup2 = await plugin.request('knowledge', '00 Home.md');
  assert.equal(dup2.path, '40 Knowledge/Binary Trees 2.md');
  env.state.promptedTitle = 'Binary Trees';
  const dup3 = await plugin.request('knowledge', '00 Home.md');
  assert.equal(dup3.path, '40 Knowledge/Binary Trees 3.md');
});

test('context-aware creation: Course from Term, Project from Area, Knowledge/Exercise/Source from hosts, Session numbering', async () => {
  const initialFiles = {
    ...loadRealTemplates(),
    '30 Areas/University/Terms/T4.md': '---\ntype: term\nstatus: active\n---\n# T4\n',
    '30 Areas/Health.md': '---\ntype: area\nstatus: active\n---\n# Health\n',
    '30 Areas/University/Courses/T4 - AI.md': '---\ntype: course\nterm: "[[T4]]"\nstatus: active\n---\n# T4 - AI\n',
    '30 Areas/University/Sessions/S1.md': '---\ntype: session\ncourse: "[[T4 - AI]]"\nsession_no: 2\n---\n',
    '30 Areas/University/Sessions/S2.md': '---\ntype: session\ncourse: "[[30 Areas/University/Courses/T4 - AI|AI]]"\nsession_no: 4\n---\n',
    '30 Areas/University/Sessions/S3.md': '---\ntype: session\ncourse: "[[T4 - AI#Notes]]"\nsession_no: invalid-no\n---\n',
    '30 Areas/University/Sessions/S4.md': '---\ntype: session\ncourse: "[[T4 - AI]]"\nsession_no: -9\n---\n',
    '30 Areas/University/Sessions/Other.md': '---\ntype: session\ncourse: "[[Other Course]]"\nsession_no: 99\n---\n',
  };
  const env = createObsidianMock({ isDesktopApp: true, initialFiles });
  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const plugin = new CapturePlugin(env.app, {});
  plugin.onload();

  // 1) New Course from Term prefills "T4 - " and sets term: "[[30 Areas/University/Terms/T4]]"
  env.state.promptedTitle = initial => {
    assert.equal(initial, 'T4 - ');
    return `${initial}Algorithms`;
  };
  const course = await plugin.request('course', '30 Areas/University/Terms/T4.md');
  assert.equal(course.path, '30 Areas/University/Courses/T4 - Algorithms.md');
  const courseFm = mockParseYaml(mockGetFrontMatterInfo(env.state.contents.get(course.path)).frontmatter);
  assert.equal(courseFm.term, '[[30 Areas/University/Terms/T4]]');

  // 2) New Project from Area sets related: ["[[30 Areas/Health]]"]
  env.state.promptedTitle = 'Sleep Routine';
  const proj = await plugin.request('project', '30 Areas/Health.md');
  assert.equal(proj.path, '20 Projects/Sleep Routine.md');
  const projFm = mockParseYaml(mockGetFrontMatterInfo(env.state.contents.get(proj.path)).frontmatter);
  assert.deepEqual(projFm.related, ['[[30 Areas/Health]]']);

  // 3) New Session from Course computes max + 1 = 5 using normalized wikilinks
  env.state.promptedTitle = initial => {
    assert.equal(initial, 'T4 - AI - Session 05');
    return initial;
  };
  const session = await plugin.request('session', '30 Areas/University/Courses/T4 - AI.md');
  assert.equal(session.path, '30 Areas/University/Sessions/T4 - AI - Session 05.md');
  const sessionFm = mockParseYaml(mockGetFrontMatterInfo(env.state.contents.get(session.path)).frontmatter);
  assert.equal(sessionFm.course, '[[30 Areas/University/Courses/T4 - AI]]');
  assert.equal(sessionFm.session_no, 5);

  // 4) New Exercise from Course adds [[30 Areas/University/Courses/T4 - AI]] to related and sets status: todo
  env.state.promptedTitle = 'A-Star Search';
  const ex = await plugin.request('exercise', '30 Areas/University/Courses/T4 - AI.md');
  assert.equal(ex.path, '40 Knowledge/EX - A-Star Search.md');
  const exFm = mockParseYaml(mockGetFrontMatterInfo(env.state.contents.get(ex.path)).frontmatter);
  assert.equal(exFm.status, 'todo');
  assert.deepEqual(exFm.related, ['[[30 Areas/University/Courses/T4 - AI]]']);
});

test('Expand Note merges Web Clipper and frontmatter-less Inbox notes cleanly without duplicate --- or embeds', async () => {
  const initialFiles = {
    ...loadRealTemplates(),
    '00 Inbox/Clipped Article.md':
      '---\n' +
      'type: source\n' +
      'source_type: article\n' +
      'status: to-read\n' +
      'url: "https://example.com/post?a=1"\n' +
      'attachment: ""\n' +
      'date: 2026-12-10\n' +
      'date_shamsi: ""\n' +
      'aliases: []\n' +
      'related:\n  - "[[Existing Topic]]"\n' +
      '---\n\nClipped body paragraph.\n',
    '00 Inbox/Raw Idea.md': 'Just a raw paragraph with no frontmatter.\n',
    '00 Inbox/Greedy Algo.md': 'Solve greedy interval scheduling.\n',
    '40 Knowledge/EX - Greedy Algo.md': '---\ntype: exercise\n---\nExisting collision.\n',
  };
  const env = createObsidianMock({ isDesktopApp: true, initialFiles });
  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const plugin = new CapturePlugin(env.app, {});
  plugin.onload();

  // 1) Expand Web Clipper note to source
  env.state.pickedValue = 'source';
  const clipperFile = env.app.vault.getAbstractFileByPath('00 Inbox/Clipped Article.md');
  await plugin.expand(clipperFile);
  assert.equal(clipperFile.path, '50 Library/Clipped Article.md');
  const clippedContent = env.state.contents.get('50 Library/Clipped Article.md');
  assert.equal((clippedContent.match(/^---$/gm) || []).length, 2, 'Must have exactly one frontmatter block');
  const clippedFm = mockParseYaml(mockGetFrontMatterInfo(clippedContent).frontmatter);
  assert.equal(clippedFm.type, 'source');
  assert.equal(clippedFm.source_type, 'article');
  assert.equal(clippedFm.status, 'to-read');
  assert.equal(clippedFm.url, 'https://example.com/post?a=1');
  assert.equal(clippedFm.date, '2026-12-10');
  assert.equal(clippedFm.date_shamsi, '1405-09-19');
  assert.deepEqual(clippedFm.related, ['[[Existing Topic]]']);
  assert.ok(clippedContent.includes('Clipped body paragraph.'));
  assert.ok(clippedContent.includes('## Summary'));
  assert.ok(clippedContent.includes('## Key Notes'));

  // 2) Expand frontmatter-less note to project, then re-run expand to verify zero duplicate buttons/embeds
  env.state.pickedValue = 'project';
  const rawFile = env.app.vault.getAbstractFileByPath('00 Inbox/Raw Idea.md');
  await plugin.expand(rawFile);
  assert.equal(rawFile.path, '20 Projects/Raw Idea.md');
  let rawContent = env.state.contents.get('20 Projects/Raw Idea.md');
  assert.equal((rawContent.match(/^---$/gm) || []).length, 2);
  assert.equal((rawContent.match(/```ivium-create/g) || []).length, 1);
  assert.equal((rawContent.match(/Entity-Context\.base#Related Notes/g) || []).length, 1);

  await plugin.expand(rawFile);
  rawContent = env.state.contents.get('20 Projects/Raw Idea.md');
  assert.equal((rawContent.match(/```ivium-create/g) || []).length, 1);
  assert.equal((rawContent.match(/Entity-Context\.base#Related Notes/g) || []).length, 1);

  // 3) Expand into exercise applies EX - prefix and resolves destination collision ("EX - Greedy Algo 2.md")
  env.state.pickedValue = 'exercise';
  const exFile = env.app.vault.getAbstractFileByPath('00 Inbox/Greedy Algo.md');
  await plugin.expand(exFile);
  assert.equal(exFile.path, '40 Knowledge/EX - Greedy Algo 2.md');
  assert.ok(env.state.renameCalls.some(c => c.to === '40 Knowledge/EX - Greedy Algo 2.md'));
});

test('Expand Note concurrency lock releases on error and works across TFile rename', async () => {
  const env = createObsidianMock({ isDesktopApp: true, initialFiles: {} });
  const file = new env.TFile('00 Inbox/Broken.md');
  env.state.files.set(file.path, file);
  env.state.contents.set(file.path, '---\ntype: knowledge\n---\nBody\n');
  // Intentionally omit 01 Knowledge.md template so loadTemplate throws.

  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const plugin = new CapturePlugin(env.app, {});
  plugin.onload();

  env.state.pickedValue = 'knowledge';
  await assert.rejects(() => plugin.expand(file), /Template not found/);
  assert.equal(plugin.expandingFiles.has(file), false);

  // Lock prevents concurrent invocation on same TFile even if renamed mid-flight
  plugin.expandingFiles.add(file);
  file._setPath('40 Knowledge/Renamed.md');
  const blocked = await plugin.expand(file);
  assert.equal(blocked, null);
  plugin.expandingFiles.delete(file);
});

test('Insert RLM toggles \\u200F after stacked Markdown block prefixes on single line and selection', () => {
  const env = createObsidianMock({ isDesktopApp: true });
  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const plugin = new CapturePlugin(env.app, {});
  plugin.onload();

  const cases = [
    ['Hello world', '\u200FHello world'],
    ['- Bullet item', '- \u200FBullet item'],
    ['1. Numbered item', '1. \u200FNumbered item'],
    ['2) Paren numbered', '2) \u200FParen numbered'],
    ['- [ ] Task item', '- [ ] \u200FTask item'],
    ['- [x] Done item', '- [x] \u200FDone item'],
    ['## Section Heading', '## \u200FSection Heading'],
    ['> Blockquote text', '> \u200FBlockquote text'],
    ['> - [ ] [[Link]]', '> - [ ] \u200F[[Link]]'],
  ];

  const editor = createEditorMock(cases.map(([input]) => input));
  editor.setSelection({ line: 0, ch: 0 }, { line: cases.length - 1, ch: 5 });

  // First toggle inserts \u200F
  plugin.toggleRlm(editor);
  assert.deepEqual(editor.buf, cases.map(([, expected]) => expected));

  // Second toggle removes \u200F
  plugin.toggleRlm(editor);
  assert.deepEqual(editor.buf, cases.map(([input]) => input));

  // Trailing newline selection (to.ch === 0) does not touch the unhighlighted next line
  const ed2 = createEditorMock(['First', 'Second', 'Third']);
  ed2.setSelection({ line: 0, ch: 0 }, { line: 2, ch: 0 });
  plugin.toggleRlm(ed2);
  assert.deepEqual(ed2.buf, ['\u200FFirst', '\u200FSecond', 'Third']);
});

test('Jalali boundary dates match across obsivium and ivium-dates, and openDaily updates properties + aliases without overwriting body', async () => {
  const env = createObsidianMock({
    isDesktopApp: false,
    initialFiles: {
      ...loadRealTemplates(),
      '.obsidian/daily-notes.json': JSON.stringify({
        folder: '10 Daily',
        format: 'YYYY-MM-DD',
        template: '99 System/Templates/07 Daily',
      }),
    },
  });
  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const { Exported: DatesPlugin } = loadModuleWithMocks(DATES_JS_PATH, { obsidian: env.obsidian });

  const boundaries = [
    ['2025-03-20', '1403-12-30'],
    ['2025-03-21', '1404-01-01'],
    ['2026-03-20', '1404-12-29'],
    ['2026-03-21', '1405-01-01'],
    ['2026-12-10', '1405-09-19'],
  ];
  for (const [g, j] of boundaries) {
    assert.equal(CapturePlugin.gregorianToJalali(g), j, `obsivium mismatch for ${g}`);
    assert.equal(DatesPlugin.gregorianToJalali(g), j, `ivium-dates mismatch for ${g}`);
  }

  const dates = new DatesPlugin(env.app, {});
  await dates.onload();

  const today = DatesPlugin.localToday();
  const expectedShamsi = DatesPlugin.gregorianToJalali(today);

  // 1) Creates today's daily note from real 07 Daily.md template
  await dates.openDaily();
  const dailyPath = `10 Daily/${today}.md`;
  const created = env.state.contents.get(dailyPath);
  assert.ok(created);
  const fm1 = mockParseYaml(mockGetFrontMatterInfo(created).frontmatter);
  assert.equal(fm1.type, 'daily');
  assert.equal(fm1.date, today);
  assert.equal(fm1.date_shamsi, expectedShamsi);
  assert.deepEqual(fm1.aliases, [expectedShamsi]);
  assert.equal('related' in fm1, false);
  assert.ok(created.includes(`# ${today}`));
  assert.ok(created.includes('## Focus'));

  // 2) Add custom body & alias, then run openDaily again: preserves body and existing alias without duplicating date_shamsi
  env.state.contents.set(
    dailyPath,
    `---\ntype: daily\ndate: ${today}\ndate_shamsi: ""\naliases:\n  - "My Custom Day"\n---\n\n# ${today}\n\n## Focus\n\nKeep my precious notes!\n`,
  );
  await dates.openDaily();
  const updated = env.state.contents.get(dailyPath);
  assert.ok(updated.includes('Keep my precious notes!'));
  const fm2 = mockParseYaml(mockGetFrontMatterInfo(updated).frontmatter);
  assert.equal(fm2.date_shamsi, expectedShamsi);
  assert.deepEqual(fm2.aliases, ['My Custom Day', expectedShamsi]);

  await dates.openDaily();
  const fm3 = mockParseYaml(mockGetFrontMatterInfo(env.state.contents.get(dailyPath)).frontmatter);
  assert.deepEqual(fm3.aliases, ['My Custom Day', expectedShamsi]);
});

test('Extract PDF Text: TFile lock, PROGRESS/OUTPUT buffering, python -> py -3 fallback, and clean failure cleanup', async () => {
  const notices = [];
  const mdPath = '50 Library/PDF Extracts/lecture.md';
  const env = createObsidianMock({ isDesktopApp: true, notices });
  const pdfFile = new env.TFile('90 Attachments/PDFs/lecture.pdf');
  const mdFile = new env.TFile(mdPath);
  env.state.files.set(pdfFile.path, pdfFile);
  env.state.files.set(mdFile.path, mdFile);

  const spawns = [];
  let childRef = null;
  const childProcessMock = {
    spawn(command, args, options) {
      childRef = createFakeChild();
      spawns.push({ command, args, options });
      if (command === 'python' && spawns.length === 1) {
        return childRef;
      }
      process.nextTick(() => {
        if (command === 'python') {
          const err = new Error('ENOENT');
          err.code = 'ENOENT';
          childRef.emit('error', err);
          childRef.emit('close', null);
        } else {
          childRef.stdout.emit('data', `PROGRESS:2/2\nOUTPUT:${mdPath}\n`);
          childRef.emit('close', 0);
        }
      });
      return childRef;
    },
  };
  const fsMock = { existsSync: () => true };

  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const plugin = new CapturePlugin(env.app, {});
  plugin.onload();

  const originalLoad = Module._load;
  Module._load = function mocked(request, parent, isMain) {
    if (request === 'child_process') return childProcessMock;
    if (request === 'fs') return fsMock;
    return originalLoad.call(this, request, parent, isMain);
  };

  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  try {
    // Case 1: Concurrent lock keyed by TFile reference (survives rename) & chunked stdout
    const firstPromise = plugin.extractPdf(pdfFile);
    pdfFile._setPath('90 Attachments/PDFs/lecture-renamed.pdf');
    const secondResult = await plugin.extractPdf(pdfFile);
    assert.equal(secondResult, null);
    assert.equal(spawns.length, 1);

    childRef.stdout.emit('data', 'PROGR');
    childRef.stdout.emit('data', `ESS:1/2\nOUTPUT:${mdPath}\n`);
    childRef.emit('close', 0);

    assert.equal(await firstPromise, mdPath);
    assert.equal(plugin.activePdfExtractions.has(pdfFile), false);
    assert.equal(notices[0].hidden, true);
    assert.equal(env.openedTabs.length, 1);

    // Case 2: python -> py -3 fallback on win32
    const res2 = await plugin.extractPdf(pdfFile);
    assert.equal(res2, mdPath);
    assert.equal(spawns[2].command, 'py');
    assert.equal(spawns[2].args[0], '-3');
    assert.equal(plugin.activePdfExtractions.has(pdfFile), false);

    // Case 3: non-zero exit error releases TFile lock cleanly
    childProcessMock.spawn = () => {
      const child = createFakeChild();
      process.nextTick(() => {
        child.stderr.emit('data', 'Error: GEMINI_API_KEY is not set.\n');
        child.emit('close', 1);
      });
      return child;
    };
    const resErr = await plugin.extractPdf(pdfFile);
    assert.equal(resErr, null);
    assert.equal(plugin.activePdfExtractions.has(pdfFile), false);
    assert.match(notices[notices.length - 1].message, /GEMINI_API_KEY is not set/);
  } finally {
    Module._load = originalLoad;
    if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
  }
});

test('Persian ZWNJ and mixed Persian+English creation preserves characters, EX - prefix, and collision numbering', async () => {
  const env = createObsidianMock({
    isDesktopApp: true,
    initialFiles: loadRealTemplates(),
  });
  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const plugin = new CapturePlugin(env.app, {});
  plugin.onload();

  const zwnjTitle = 'شرایط مشتق\u200Cپذیری';
  const mixedTitle = 'تحلیل الگوریتم QuickSort';

  // 1) New Exercise with Persian ZWNJ title adds EX - prefix and preserves \u200C
  env.state.promptedTitle = zwnjTitle;
  const ex1 = await plugin.request('exercise', '00 Home.md');
  assert.ok(ex1);
  assert.equal(ex1.path, `40 Knowledge/EX - ${zwnjTitle}.md`);
  assert.equal(ex1.basename, `EX - ${zwnjTitle}`);
  assert.equal(ex1.basename.includes('\u200C'), true);
  const ex1Content = env.state.contents.get(ex1.path);
  const ex1Fm = mockParseYaml(mockGetFrontMatterInfo(ex1Content).frontmatter);
  assert.equal(ex1Fm.type, 'exercise');
  assert.equal(ex1Fm.status, 'todo');
  assert.equal(ex1Content.includes(`# EX - ${zwnjTitle}`), true);

  // 2) Duplicate New Exercise with same Persian ZWNJ title increments to "EX - <Title> 2.md"
  env.state.promptedTitle = zwnjTitle;
  const ex2 = await plugin.request('exercise', '00 Home.md');
  assert.ok(ex2);
  assert.equal(ex2.path, `40 Knowledge/EX - ${zwnjTitle} 2.md`);
  assert.equal(ex2.basename.includes('\u200C'), true);
  assert.equal(env.state.contents.get(ex2.path).includes(`# EX - ${zwnjTitle} 2`), true);

  // 3) Already-prefixed duplicate New Exercise does not double-prefix and increments to "EX - <Title> 3.md"
  env.state.promptedTitle = `EX - ${zwnjTitle}`;
  const ex3 = await plugin.request('exercise', '00 Home.md');
  assert.ok(ex3);
  assert.equal(ex3.path, `40 Knowledge/EX - ${zwnjTitle} 3.md`);

  // 4) Mixed Persian + English knowledge note preserves full title and collides cleanly
  env.state.promptedTitle = mixedTitle;
  const k1 = await plugin.request('knowledge', '00 Home.md');
  assert.ok(k1);
  assert.equal(k1.path, `40 Knowledge/${mixedTitle}.md`);
  const k1Content = env.state.contents.get(k1.path);
  const k1Fm = mockParseYaml(mockGetFrontMatterInfo(k1Content).frontmatter);
  assert.equal(k1Fm.type, 'knowledge');
  assert.equal(k1Content.includes(`# ${mixedTitle}`), true);

  env.state.promptedTitle = mixedTitle;
  const k2 = await plugin.request('knowledge', '00 Home.md');
  assert.ok(k2);
  assert.equal(k2.path, `40 Knowledge/${mixedTitle} 2.md`);
});

test('Expand Note handles Persian ZWNJ, mixed titles, collision numbering, and moves exclusively via app.fileManager.renameFile', async () => {
  const zwnjTitle = 'شرایط مشتق\u200Cپذیری';
  const mixedTitle = 'تحلیل الگوریتم QuickSort';
  const inboxZwnjPath = `00 Inbox/${zwnjTitle}.md`;
  const inboxMixedPath = `00 Inbox/${mixedTitle}.md`;
  const linkerPath = '40 Knowledge/حسابان پیشرفته.md';

  const env = createObsidianMock({
    isDesktopApp: true,
    initialFiles: {
      ...loadRealTemplates(),
      [inboxZwnjPath]:
        '---\n' +
        'type: knowledge\n' +
        'date: 2026-12-10\n' +
        'date_shamsi: ""\n' +
        'aliases: []\n' +
        'related: []\n' +
        '---\n\nتعریف مشتق چپ و راست با نیم\u200Cفاصله.\n',
      [inboxMixedPath]: 'مقایسه زمانی اجرای QuickSort در حالت میانگین.\n',
      [linkerPath]: `---\ntype: knowledge\n---\n\nSee [[${zwnjTitle}]] and [[00 Inbox/${zwnjTitle}|مشتق]].\n`,
    },
  });

  // Track vault mutations and simulate Obsidian's link-updating behavior inside fileManager.renameFile
  let expandCreateCalls = 0;
  let expandDeleteCalls = 0;
  let expandTrashCalls = 0;
  let expandVaultRenameCalls = 0;
  const renameFileSpies = [];

  const origCreate = env.app.vault.create;
  env.app.vault.create = async (...args) => {
    expandCreateCalls++;
    return origCreate(...args);
  };
  env.app.vault.delete = async () => {
    expandDeleteCalls++;
    throw new Error('Expand Note must not delete files');
  };
  env.app.vault.trash = async () => {
    expandTrashCalls++;
    throw new Error('Expand Note must not trash files');
  };
  env.app.vault.rename = async () => {
    expandVaultRenameCalls++;
    throw new Error('Expand Note must use app.fileManager.renameFile instead of vault.rename');
  };

  const origRenameFile = env.app.fileManager.renameFile;
  env.app.fileManager.renameFile = async (file, newPath) => {
    const oldPath = file.path;
    const oldBase = file.basename;
    renameFileSpies.push({ file, from: oldPath, to: newPath });
    await origRenameFile(file, newPath);
    const newBase = file.basename;
    // Simulate Obsidian updating incoming wikilinks when fileManager.renameFile runs
    for (const [p, text] of env.state.contents.entries()) {
      if (p === newPath || typeof text !== 'string') continue;
      const updated = text
        .replaceAll(`[[${oldPath.replace(/\.md$/i, '')}|`, `[[${newBase}|`)
        .replaceAll(`[[${oldPath.replace(/\.md$/i, '')}]]`, `[[${newBase}]]`)
        .replaceAll(`[[${oldBase}|`, `[[${newBase}|`)
        .replaceAll(`[[${oldBase}]]`, `[[${newBase}]]`);
      if (updated !== text) env.state.contents.set(p, updated);
    }
  };

  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const plugin = new CapturePlugin(env.app, {});
  plugin.onload();

  // 1) Expand Persian ZWNJ Inbox note to exercise -> moves via renameFile to EX - <Title>.md and preserves incoming wikilinks
  env.state.pickedValue = 'exercise';
  const zwnjFile = env.app.vault.getAbstractFileByPath(inboxZwnjPath);
  await plugin.expand(zwnjFile);

  const expectedExPath = `40 Knowledge/EX - ${zwnjTitle}.md`;
  assert.equal(zwnjFile.path, expectedExPath);
  assert.equal(zwnjFile.basename.includes('\u200C'), true);
  assert.equal(env.app.vault.getAbstractFileByPath(inboxZwnjPath), null);
  assert.equal(env.app.vault.getAbstractFileByPath(expectedExPath), zwnjFile);
  assert.equal(expandCreateCalls, 0);
  assert.equal(expandDeleteCalls, 0);
  assert.equal(expandTrashCalls, 0);
  assert.equal(expandVaultRenameCalls, 0);
  assert.equal(renameFileSpies.length, 1);
  assert.equal(renameFileSpies[0].file, zwnjFile);
  assert.equal(renameFileSpies[0].from, inboxZwnjPath);
  assert.equal(renameFileSpies[0].to, expectedExPath);

  const exContent = env.state.contents.get(expectedExPath);
  const exFm = mockParseYaml(mockGetFrontMatterInfo(exContent).frontmatter);
  assert.equal(exFm.type, 'exercise');
  assert.equal(exFm.status, 'todo');
  assert.equal(exFm.date_shamsi, '1405-09-19');
  assert.equal(exContent.includes('تعریف مشتق چپ و راست با نیم\u200Cفاصله.'), true);
  assert.equal(exContent.includes('## Problem'), true);

  const updatedLinker = env.state.contents.get(linkerPath);
  assert.equal(updatedLinker.includes(`[[EX - ${zwnjTitle}]]`), true);
  assert.equal(updatedLinker.includes(`[[EX - ${zwnjTitle}|مشتق]]`), true);

  // 2) Duplicate collision when expanding another Persian ZWNJ note to exercise -> EX - <Title> 2.md
  const dupInboxFile = new env.TFile(inboxZwnjPath);
  env.state.files.set(inboxZwnjPath, dupInboxFile);
  env.state.contents.set(inboxZwnjPath, 'تمرین دوم مشتق\u200Cپذیری.\n');
  env.state.pickedValue = 'exercise';
  await plugin.expand(dupInboxFile);

  const expectedDupPath = `40 Knowledge/EX - ${zwnjTitle} 2.md`;
  assert.equal(dupInboxFile.path, expectedDupPath);
  assert.equal(dupInboxFile.basename.includes('\u200C'), true);
  assert.equal(expandCreateCalls, 0);
  assert.equal(expandDeleteCalls, 0);
  assert.equal(renameFileSpies[1].file, dupInboxFile);
  assert.equal(renameFileSpies[1].to, expectedDupPath);

  // 3) Expand mixed Persian + English note to knowledge -> moves cleanly via renameFile
  env.state.pickedValue = 'knowledge';
  const mixedFile = env.app.vault.getAbstractFileByPath(inboxMixedPath);
  await plugin.expand(mixedFile);

  const expectedMixedPath = `40 Knowledge/${mixedTitle}.md`;
  assert.equal(mixedFile.path, expectedMixedPath);
  assert.equal(expandCreateCalls, 0);
  assert.equal(expandDeleteCalls, 0);
  assert.equal(renameFileSpies[2].file, mixedFile);
  assert.equal(renameFileSpies[2].from, inboxMixedPath);
  assert.equal(renameFileSpies[2].to, expectedMixedPath);
  const mixedContent = env.state.contents.get(expectedMixedPath);
  const mixedFm = mockParseYaml(mockGetFrontMatterInfo(mixedContent).frontmatter);
  assert.equal(mixedFm.type, 'knowledge');
  assert.equal(mixedContent.includes('مقایسه زمانی اجرای QuickSort در حالت میانگین.'), true);
  assert.equal(mixedContent.includes('## Summary'), true);
});

test('detectLineDirection handles Persian/English majority, wikilinks, HTML, inline code, URLs, tags, and explicit RLM/LRM', () => {
  const env = createObsidianMock({ isDesktopApp: false });
  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const { detectLineDirection } = CapturePlugin;

  assert.equal(detectLineDirection('این یک متن کاملاً فارسی است'), 'rtl');
  assert.equal(detectLineDirection('This is a purely English sentence'), 'ltr');

  // Long English un-aliased wikilink must not hijack short Persian prose
  assert.equal(detectLineDirection('- [[T4 - Computer Architecture]] جلسه اول'), 'rtl');
  // Aliased wikilink keeps visible Persian alias
  assert.equal(detectLineDirection('- [[T4 - Computer Architecture|معماری کامپیوتر]]'), 'rtl');
  // English after un-aliased wikilink stays LTR
  assert.equal(detectLineDirection('- [[T4 - Computer Architecture]] see chapter 3'), 'ltr');

  // Standalone wikilink fallback
  assert.equal(detectLineDirection('- [[T4 - Computer Architecture]]'), 'ltr');
  assert.equal(detectLineDirection('- [[شرایط مشتق\u200Cپذیری]]'), 'rtl');
  assert.equal(detectLineDirection('- [[40 Knowledge/شرایط مشتق\u200Cپذیری]]'), 'rtl');
  assert.equal(detectLineDirection('- [[30 Areas/University/Courses/T4 - Algorithms]]'), 'ltr');

  // HTML tags, inline code, comments, math, URLs, tags stripped cleanly
  assert.equal(detectLineDirection('<kbd>Ctrl+E</kbd> برای تغییر حالت'), 'rtl');
  assert.equal(detectLineDirection('- `processFrontMatter` برای ویرایش'), 'rtl');
  assert.equal(detectLineDirection('%% English comment ignored %% متن'), 'rtl');
  assert.equal(detectLineDirection('$alpha + beta$ مقدار'), 'rtl');
  assert.equal(detectLineDirection('لینک https://example.com/very/long/english/path #important'), 'rtl');
  assert.equal(detectLineDirection('`only_code` #tag https://example.com'), null);
  assert.equal(detectLineDirection('   '), null);

  // Mixed title: first strong RTL wins even when English is longer; LTR-first falls back to count
  assert.equal(detectLineDirection('تحلیل الگوریتم QuickSort'), 'rtl');
  assert.equal(detectLineDirection('الگوریتم QuickSort Implementation Guide'), 'rtl');
  assert.equal(detectLineDirection('QuickSort Implementation Guide الگوریتم'), 'ltr');
  assert.equal(
    detectLineDirection('در این سیستم از Bidirectional Text Resolution Algorithm استفاده می‌شود'),
    'rtl',
  );

  // Explicit RLM / LRM overrides take priority after stacked prefixes
  assert.equal(detectLineDirection('\u200FHello English world'), 'rtl');
  assert.equal(detectLineDirection('> - [ ] \u200FHello English world'), 'rtl');
  assert.equal(detectLineDirection('- \u200Eسلام دنیای فارسی'), 'ltr');
  assert.equal(detectLineDirection('## \u200Eعنوان فارسی'), 'ltr');
});

test('computeLineDirections skips frontmatter, nested/blockquote code fences, single/multi-line math, tables, callout headers, and HRs safely', () => {
  const env = createObsidianMock({ isDesktopApp: false });
  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const { computeLineDirections } = CapturePlugin;

  // 1) Valid YAML frontmatter + nested 4-backtick fence + blockquote fence + single/multi math + table + callout + HR
  const docLines = [
    '---',
    'type: knowledge',
    'title: فارسی',
    '---',
    'متن فارسی اول',
    '````markdown',
    '```js',
    'const سلام = "world";',
    '```',
    '````',
    'پس از بلاک کد چهاربکتیکی',
    '> ```python',
    '> x = "متن"',
    '> ```',
    '> ادامه نقل‌قول فارسی',
    "$$f'(a)=0$$",
    'بلافاصله بعد از ریاضی تک‌خطی',
    '$$',
    '\\text{فارسی} + x^2',
    '$$',
    'پس از ریاضی چندخطی',
    '| ستون یک | Column Two |',
    '> | جدول | Table |',
    '> [!note] عنوان یادداشت',
    '> بدنه فارسی کال‌اوت',
    '---',
    '***',
    '___',
    'Final English line',
  ];

  assert.deepEqual(computeLineDirections(docLines), [
    null, // ---
    null, // type: knowledge
    null, // title: فارسی
    null, // ---
    'rtl', // متن فارسی اول
    null, // ````markdown
    null, // ```js
    null, // const سلام = "world";
    null, // ```
    null, // ````
    'rtl', // پس از بلاک کد چهاربکتیکی
    null, // > ```python
    null, // > x = "متن"
    null, // > ```
    'rtl', // > ادامه نقل‌قول فارسی
    null, // $$f'(a)=0$$
    'rtl', // بلافاصله بعد از ریاضی تک‌خطی
    null, // $$
    null, // \text{فارسی} + x^2
    null, // $$
    'rtl', // پس از ریاضی چندخطی
    null, // | ستون یک | Column Two |
    null, // > | جدول | Table |
    null, // > [!note] عنوان یادداشت
    'rtl', // > بدنه فارسی کال‌اوت
    null, // ---
    null, // ***
    null, // ___
    'ltr', // Final English line
  ]);

  // 2) Unclosed --- on line 1 must NOT trap the rest of the document as frontmatter
  const unclosedFm = [
    '---',
    'این خط باید فارسی تشخیص داده شود',
    'English paragraph',
  ];
  assert.deepEqual(computeLineDirections(unclosedFm), [null, 'rtl', 'ltr']);

  // 3) YAML frontmatter closed with ... and tilde fence isolation
  const tildeAndDots = [
    '---',
    'type: note',
    '...',
    '~~~~',
    'متن داخل تیله',
    '~~~~',
    'خارج از تیله',
  ];
  assert.deepEqual(computeLineDirections(tildeAndDots), [
    null,
    null,
    null,
    null,
    null,
    null,
    'rtl',
  ]);
});

test('Live Preview ViewPlugin decorates visible lines once without duplicate ranges or selection-only rebuilds, and Reading View post-processor isolates prose vs links/skips', () => {
  class MockClassList {
    constructor(initial = []) {
      this._set = new Set(initial);
    }
    add(c) {
      this._set.add(c);
    }
    remove(c) {
      this._set.delete(c);
    }
    contains(c) {
      return this._set.has(c);
    }
  }

  function makeEl(tagName, { classes = [], attrs = {}, children = [], text = null } = {}) {
    const el = {
      nodeType: 1,
      tagName: tagName.toUpperCase(),
      classList: new MockClassList(classes),
      attrs: { ...attrs },
      childNodes: [],
      parentElement: null,
      parentNode: null,
      getAttribute(k) {
        return Object.hasOwn(this.attrs, k) ? this.attrs[k] : null;
      },
      setAttribute(k, v) {
        this.attrs[k] = String(v);
      },
      matches(selector) {
        return selector.split(',').some(part => {
          const s = part.trim();
          if (s.startsWith('.')) return this.classList.contains(s.slice(1));
          return this.tagName.toLowerCase() === s.toLowerCase();
        });
      },
      closest(selector) {
        for (let cur = this; cur; cur = cur.parentElement) {
          if (cur.matches(selector)) return cur;
        }
        return null;
      },
      querySelectorAll(selector) {
        const out = [];
        const walk = node => {
          for (const child of node.childNodes) {
            if (child.nodeType === 1) {
              if (child.matches(selector)) out.push(child);
              walk(child);
            }
          }
        };
        walk(this);
        return out;
      },
      get textContent() {
        return this.childNodes.map(c => (c.nodeType === 3 ? c.nodeValue : c.textContent)).join('');
      },
    };
    const items = text !== null ? [{ nodeType: 3, nodeValue: text }] : children;
    for (const child of items) {
      child.parentElement = el;
      child.parentNode = el;
      el.childNodes.push(child);
    }
    return el;
  }

  function makeText(value) {
    return { nodeType: 3, nodeValue: value, parentElement: null, parentNode: null };
  }

  // Mock CM6 ViewPlugin, Decoration, RangeSetBuilder
  function createMockDoc(lines) {
    const starts = [];
    let pos = 0;
    for (const line of lines) {
      starts.push({ from: pos, to: pos + line.length, text: line });
      pos += line.length + 1;
    }
    return {
      lines: lines.length,
      length: Math.max(0, pos - 1),
      line(n) {
        return { number: n, ...starts[n - 1] };
      },
      lineAt(p) {
        for (let i = 0; i < starts.length; i++) {
          if (p <= starts[i].to || i === starts.length - 1) {
            return { number: i + 1, ...starts[i] };
          }
        }
        return { number: 1, from: 0, to: 0, text: '' };
      },
    };
  }

  class MockRangeSetBuilder {
    constructor() {
      this.items = [];
    }
    add(from, to, val) {
      if (this.items.length > 0 && from <= this.items[this.items.length - 1].from) {
        throw new Error(`Duplicate or out-of-order range at ${from}`);
      }
      this.items.push({ from, to, val });
    }
    finish() {
      return this.items;
    }
  }
  const cmViewMock = {
    Decoration: {
      none: [],
      line: spec => spec,
    },
    ViewPlugin: {
      fromClass(PluginClass, opts) {
        return { PluginClass, opts };
      },
    },
  };
  const cmStateMock = {
    RangeSetBuilder: MockRangeSetBuilder,
  };

  const env = createObsidianMock({ isDesktopApp: false });
  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, {
    obsidian: env.obsidian,
  });
  const plugin = new CapturePlugin(env.app, {});
  const originalLoad = Module._load;
  Module._load = function patchedCmLoad(request, parent, isMain) {
    if (request === '@codemirror/view') return cmViewMock;
    if (request === '@codemirror/state') return cmStateMock;
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    plugin.onload();
  } finally {
    Module._load = originalLoad;
  }

  assert.equal(plugin._editorExtensions.length, 1);
  assert.equal(plugin._postProcessors.length, 1);

  // Test CM6 ViewPlugin with overlapping visibleRanges on line 4
  const docLines = ['---', 'type: knowledge', '---', 'متن فارسی', 'English line'];
  const doc = createMockDoc(docLines);
  // Range 1 ends inside line 4 ("متن فارسی"), Range 2 starts inside line 4 too
  const line4 = doc.line(4);
  const line5 = doc.line(5);
  const view = {
    state: { doc },
    visibleRanges: [
      { from: 0, to: line4.from + 2 },
      { from: line4.from + 4, to: line5.to },
    ],
  };
  const { PluginClass } = plugin._editorExtensions[0];
  const instance = new PluginClass(view);
  assert.deepEqual(
    instance.decorations.map(d => ({ from: d.from, attr: d.val.attributes })),
    [
      { from: line4.from, attr: { dir: 'rtl', class: 'ivium-bidi-rtl' } },
      { from: line5.from, attr: { dir: 'ltr', class: 'ivium-bidi-ltr' } },
    ],
  );

  // Selection-only update must NOT rebuild decorations
  const prevDecos = instance.decorations;
  view.visibleRanges = [{ from: 0, to: 0 }];
  instance.update({ docChanged: false, viewportChanged: false, view });
  assert.equal(instance.decorations, prevDecos);

  // Viewport change DOES rebuild decorations
  view.visibleRanges = [{ from: line5.from, to: line5.to }];
  instance.update({ docChanged: false, viewportChanged: true, view });
  assert.deepEqual(
    instance.decorations.map(d => ({ from: d.from, attr: d.val.attributes })),
    [{ from: line5.from, attr: { dir: 'ltr', class: 'ivium-bidi-ltr' } }],
  );

  // Test Reading View post-processor
  const postProcessor = plugin._postProcessors[0];
  const pUnaliased = makeEl('p', {
    children: [
      makeEl('a', {
        classes: ['internal-link'],
        attrs: { 'data-href': '30 Areas/University/Courses/T4 - Computer Architecture' },
        text: 'T4 - Computer Architecture',
      }),
      makeText(' جلسه اول'),
    ],
  });
  const pAliased = makeEl('p', {
    children: [
      makeEl('a', {
        classes: ['internal-link'],
        attrs: { 'data-href': 'T4 - Computer Architecture' },
        text: 'معماری کامپیوتر',
      }),
    ],
  });
  const pStandaloneEnLink = makeEl('p', {
    children: [
      makeEl('a', {
        classes: ['internal-link'],
        attrs: { 'data-href': 'T4 - Computer Architecture' },
        text: 'T4 - Computer Architecture',
      }),
    ],
  });
  const pWithCodeMathExtTag = makeEl('p', {
    children: [
      makeEl('code', { text: 'processFrontMatter' }),
      makeText(' '),
      makeEl('span', { classes: ['math'], text: 'alpha + beta + gamma' }),
      makeText(' '),
      makeEl('a', { classes: ['external-link'], text: 'https://example.com/english/path' }),
      makeText(' '),
      makeEl('a', { classes: ['tag'], text: '#important_english_tag' }),
      makeText(' متن'),
    ],
  });
  const liNested = makeEl('li', {
    children: [
      makeText('مورد فارسی'),
      makeEl('ul', {
        children: [makeEl('li', { text: 'English nested item' })],
      }),
    ],
  });
  const pInTable = makeEl('table', {
    children: [makeEl('tr', { children: [makeEl('td', { children: [makeEl('p', { text: 'فارسی در جدول' })] })] })],
  });
  const pInCalloutTitle = makeEl('div', {
    classes: ['callout-title'],
    children: [makeEl('p', { text: 'عنوان کال‌اوت' })],
  });
  const root = makeEl('div', {
    children: [
      pUnaliased,
      pAliased,
      pStandaloneEnLink,
      pWithCodeMathExtTag,
      makeEl('ul', { children: [liNested] }),
      pInTable,
      pInCalloutTitle,
    ],
  });

  postProcessor(root);

  assert.equal(pUnaliased.attrs.dir, 'rtl');
  assert.equal(pUnaliased.classList.contains('ivium-bidi-rtl'), true);
  assert.equal(pAliased.attrs.dir, 'rtl');
  assert.equal(pStandaloneEnLink.attrs.dir, 'ltr');
  assert.equal(pStandaloneEnLink.classList.contains('ivium-bidi-ltr'), true);
  assert.equal(pWithCodeMathExtTag.attrs.dir, 'rtl');
  assert.equal(pWithCodeMathExtTag.classList.contains('ivium-bidi-rtl'), true);
  assert.equal(liNested.attrs.dir, 'rtl');
  const innerLi = liNested.childNodes[1].childNodes[0];
  assert.equal(innerLi.attrs.dir, 'ltr');

  // Re-running on an element whose direction flipped swaps classes cleanly
  pUnaliased.childNodes = [makeText('Now English only')];
  postProcessor(pUnaliased);
  assert.equal(pUnaliased.attrs.dir, 'ltr');
  assert.equal(pUnaliased.classList.contains('ivium-bidi-ltr'), true);
  assert.equal(pUnaliased.classList.contains('ivium-bidi-rtl'), false);

  const skippedTableP = pInTable.childNodes[0].childNodes[0].childNodes[0];
  assert.equal(skippedTableP.attrs.dir, undefined);
  assert.equal(skippedTableP.classList.contains('ivium-bidi-rtl'), false);

  const skippedCalloutP = pInCalloutTitle.childNodes[0];
  assert.equal(skippedCalloutP.attrs.dir, undefined);
  assert.equal(skippedCalloutP.classList.contains('ivium-bidi-rtl'), false);
});

test('Expand Note blocks 00 Home.md and anything under 99 System/ with a Notice and zero edits', async () => {
  const notices = [];
  const homeText = fs.readFileSync(path.join(REPO_ROOT, 'obsivium', '00 Home.md'), 'utf8');
  const uniDashboardText = fs.readFileSync(
    path.join(REPO_ROOT, 'obsivium', '99 System', 'Dashboards', 'University.md'),
    'utf8',
  );
  const syncDocText = fs.readFileSync(
    path.join(REPO_ROOT, 'obsivium', '99 System', 'Reference', 'Sync and Recovery.md'),
    'utf8',
  );
  const initialFiles = {
    ...loadRealTemplates(),
    '00 Home.md': homeText,
    '99 System/Dashboards/University.md': uniDashboardText,
    '99 System/Reference/Sync and Recovery.md': syncDocText,
  };
  const env = createObsidianMock({ isDesktopApp: true, notices, initialFiles });
  let processCalls = 0;
  const origProcess = env.app.vault.process;
  env.app.vault.process = async (...args) => {
    processCalls++;
    return origProcess(...args);
  };

  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const plugin = new CapturePlugin(env.app, {});
  plugin.onload();

  env.state.pickedValue = 'knowledge';
  const protectedPaths = [
    '00 Home.md',
    '99 System/Dashboards/University.md',
    '99 System/Templates/01 Knowledge.md',
    '99 System/Reference/Sync and Recovery.md',
  ];

  for (const targetPath of protectedPaths) {
    const file = env.app.vault.getAbstractFileByPath(targetPath);
    const before = env.state.contents.get(targetPath);
    const prevNoticeCount = notices.length;

    const result = await plugin.expand(file);
    assert.equal(result, null, `Expected null when blocking ${targetPath}`);
    assert.equal(notices.length, prevNoticeCount + 1, `Expected Notice for ${targetPath}`);
    assert.equal(file.path, targetPath);
    assert.equal(env.state.contents.get(targetPath), before);
  }

  assert.equal(env.state.pickerPrompts.length, 0);
  assert.equal(env.state.processFrontMatterCalls.length, 0);
  assert.equal(env.state.renameCalls.length, 0);
  assert.equal(processCalls, 0);
  assert.equal(plugin.expandingFiles.size, 0);
});

test('Expand Note validates pre-existing status against target enum, resets invalid values, and strips status from non-status types', async () => {
  const initialFiles = {
    ...loadRealTemplates(),
    '00 Inbox/Clipped Project.md': '---\ntype: source\nstatus: to-read\ndate: 2026-12-10\n---\nBody\n',
    '00 Inbox/Bad Exercise.md': '---\ntype: project\nstatus: done\n---\nBody\n',
    '00 Inbox/Bad Source.md': '---\ntype: exercise\nstatus: solved\n---\nBody\n',
    '00 Inbox/Bad Area.md': '---\ntype: source\nstatus: bogus\n---\nBody\n',
    '00 Inbox/Bad Term.md': '---\nstatus: 123\n---\nBody\n',
    '00 Inbox/Bad Course.md': '---\nstatus: completed\n---\nBody\n',
    '20 Projects/Done Project.md': '---\ntype: project\nstatus: done\n---\nBody\n',
    '20 Projects/Archived Project.md': '---\ntype: project\nstatus: archived\n---\nBody\n',
    '30 Areas/Archived Area.md': '---\ntype: area\nstatus: archived\n---\nBody\n',
    '40 Knowledge/EX - Review.md': '---\ntype: exercise\nstatus: review\n---\nBody\n',
    '40 Knowledge/EX - Solved.md': '---\ntype: exercise\nstatus: solved\n---\nBody\n',
    '50 Library/Reading Book.md': '---\ntype: source\nstatus: reading\n---\nBody\n',
    '50 Library/Read Book.md': '---\ntype: source\nstatus: read\n---\nBody\n',
    '50 Library/Archived Book.md': '---\ntype: source\nstatus: archived\n---\nBody\n',
    '30 Areas/University/Terms/Done Term.md': '---\ntype: term\nstatus: done\n---\nBody\n',
    '30 Areas/University/Courses/Archived Course.md': '---\ntype: course\nstatus: archived\n---\nBody\n',
    '00 Inbox/Clipped Knowledge.md': '---\ntype: source\nstatus: to-read\n---\nBody\n',
    '00 Inbox/Clipped Topic.md': '---\ntype: project\nstatus: active\n---\nBody\n',
    '00 Inbox/Clipped Session.md': '---\ntype: course\nstatus: active\n---\nBody\n',
  };

  const env = createObsidianMock({ isDesktopApp: true, initialFiles });
  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const plugin = new CapturePlugin(env.app, {});
  plugin.onload();

  const readFm = p => mockParseYaml(mockGetFrontMatterInfo(env.state.contents.get(p)).frontmatter);

  const resetCases = [
    ['00 Inbox/Clipped Project.md', 'project', '20 Projects/Clipped Project.md', 'active'],
    ['00 Inbox/Bad Exercise.md', 'exercise', '40 Knowledge/EX - Bad Exercise.md', 'todo'],
    ['00 Inbox/Bad Source.md', 'source', '50 Library/Bad Source.md', 'to-read'],
    ['00 Inbox/Bad Area.md', 'area', '30 Areas/Bad Area.md', 'active'],
    ['00 Inbox/Bad Term.md', 'term', '30 Areas/University/Terms/Bad Term.md', 'active'],
    ['00 Inbox/Bad Course.md', 'course', '30 Areas/University/Courses/Bad Course.md', 'active'],
  ];
  for (const [srcPath, targetKind, destPath, expectedStatus] of resetCases) {
    env.state.pickedValue = targetKind;
    const file = env.app.vault.getAbstractFileByPath(srcPath);
    await plugin.expand(file);
    assert.equal(file.path, destPath);
    assert.equal(readFm(destPath).status, expectedStatus, `Expected reset status for ${destPath}`);
  }

  const preserveCases = [
    ['20 Projects/Done Project.md', 'done'],
    ['20 Projects/Archived Project.md', 'archived'],
    ['30 Areas/Archived Area.md', 'archived'],
    ['40 Knowledge/EX - Review.md', 'review'],
    ['40 Knowledge/EX - Solved.md', 'solved'],
    ['50 Library/Reading Book.md', 'reading'],
    ['50 Library/Read Book.md', 'read'],
    ['50 Library/Archived Book.md', 'archived'],
    ['30 Areas/University/Terms/Done Term.md', 'done'],
    ['30 Areas/University/Courses/Archived Course.md', 'archived'],
  ];
  for (const [notePath, expectedStatus] of preserveCases) {
    env.state.pickedValue = null;
    const file = env.app.vault.getAbstractFileByPath(notePath);
    await plugin.expand(file);
    assert.equal(readFm(notePath).status, expectedStatus, `Expected preserved status for ${notePath}`);
  }

  const stripCases = [
    ['00 Inbox/Clipped Knowledge.md', 'knowledge', '40 Knowledge/Clipped Knowledge.md'],
    ['00 Inbox/Clipped Topic.md', 'topic', '40 Knowledge/Clipped Topic.md'],
    ['00 Inbox/Clipped Session.md', 'session', '30 Areas/University/Sessions/Clipped Session.md'],
  ];
  for (const [srcPath, targetKind, destPath] of stripCases) {
    env.state.pickedValue = (_items, placeholder) =>
      placeholder && placeholder.toLowerCase().includes('course')
        ? _items.find(i => i.label === 'Archived Course')?.value
        : targetKind;
    const file = env.app.vault.getAbstractFileByPath(srcPath);
    await plugin.expand(file);
    assert.equal(file.path, destPath);
    assert.equal(Object.hasOwn(readFm(destPath), 'status'), false, `Expected status stripped for ${destPath}`);
  }
});

test('Desktop Extract PDF Text command and file-menu entry are gated on scripts/pdf_to_md.py in vault parent', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'obsivium-pdf-gate-'));
  const vaultDir = path.join(tmpRoot, 'obsivium');
  fs.mkdirSync(vaultDir, { recursive: true });

  try {
    // 1) Standalone desktop vault without scripts/pdf_to_md.py in parent
    const notices = [];
    const envMissing = createObsidianMock({ isDesktopApp: true, vaultBasePath: vaultDir, notices });
    const { Exported: Plugin1 } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: envMissing.obsidian });
    const pluginMissing = new Plugin1(envMissing.app, {});
    pluginMissing.onload();
    assert.equal(pluginMissing._commands.some(c => c.id === 'extract-pdf-md'), false);
    assert.equal(envMissing.workspaceHandlers.has('file-menu'), false);

    // 2) Missing/empty vault base path on desktop fails safe without throwing
    const envEmptyPath = createObsidianMock({ isDesktopApp: true, vaultBasePath: '' });
    const { Exported: Plugin2 } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: envEmptyPath.obsidian });
    const pluginEmptyPath = new Plugin2(envEmptyPath.app, {});
    pluginEmptyPath.onload();
    assert.equal(pluginEmptyPath._commands.some(c => c.id === 'extract-pdf-md'), false);
    assert.equal(envEmptyPath.workspaceHandlers.has('file-menu'), false);

    // 3) Desktop vault with scripts/pdf_to_md.py present in vault parent exposes both command and file-menu item
    fs.mkdirSync(path.join(tmpRoot, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(tmpRoot, 'scripts', 'pdf_to_md.py'), '#!/usr/bin/env python3\n', 'utf8');

    const envPresent = createObsidianMock({ isDesktopApp: true, vaultBasePath: vaultDir });
    const { Exported: Plugin3 } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: envPresent.obsidian });
    const pluginPresent = new Plugin3(envPresent.app, {});
    pluginPresent.onload();
    assert.equal(pluginPresent._commands.some(c => c.id === 'extract-pdf-md'), true);
    assert.equal(envPresent.workspaceHandlers.has('file-menu'), true);

    const addedItems = [];
    const menu = {
      addItem(fn) {
        const item = {
          title: '',
          icon: '',
          setTitle(t) { this.title = t; return this; },
          setIcon(i) { this.icon = i; return this; },
          onClick(cb) { this.cb = cb; return this; },
        };
        fn(item);
        addedItems.push(item);
      },
    };
    const [fileMenuHandler] = envPresent.workspaceHandlers.get('file-menu');
    fileMenuHandler(menu, new envPresent.TFile('40 Knowledge/Note.md'));
    assert.equal(addedItems.length, 0);
    fileMenuHandler(menu, new envPresent.TFile('90 Attachments/PDFs/Book.pdf'));
    assert.equal(addedItems.length, 1);
    assert.equal(addedItems[0].title, 'Extract PDF Text');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Unambiguous full-path auto-links, duplicate basename preservation, and unique-only legacy short link resolution', async () => {
  const initialFiles = {
    ...loadRealTemplates(),
    '20 Projects/Research.md': '---\ntype: project\nstatus: active\n---\n# Research\n',
    '40 Knowledge/Research.md': '---\ntype: topic\n---\n# Research\n',
    '40 Knowledge/UniqueTopic.md': '---\ntype: topic\n---\n# UniqueTopic\n',
    '40 Knowledge/Target.md': '---\ntype: knowledge\n---\n# Target\n',
  };
  const env = createObsidianMock({ isDesktopApp: true, initialFiles });
  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const plugin = new CapturePlugin(env.app, {});
  plugin.onload();

  // Ambiguous short link [[Research]] must NOT resolve when two files share basename
  assert.equal(plugin.resolveLinkFile('[[Research]]', '40 Knowledge/Target.md'), null);
  assert.equal(
    plugin.resolveLinkFile('[[20 Projects/Research]]', '40 Knowledge/Target.md')?.path,
    '20 Projects/Research.md',
  );
  assert.equal(
    plugin.resolveLinkFile('[[40 Knowledge/Research]]', '40 Knowledge/Target.md')?.path,
    '40 Knowledge/Research.md',
  );
  // Unique short link [[UniqueTopic]] resolves cleanly
  assert.equal(
    plugin.resolveLinkFile('[[UniqueTopic]]', '40 Knowledge/Target.md')?.path,
    '40 Knowledge/UniqueTopic.md',
  );

  const resolveFn = (entry, from) => plugin.resolveLinkFile(entry, from);
  // Both duplicate-basename paths must be kept in related
  const dedupedDup = CapturePlugin.appendRelatedUnique(
    ['[[20 Projects/Research]]'],
    ['[[40 Knowledge/Research]]', '[[20 Projects/Research|Proj]]'],
    resolveFn,
    '40 Knowledge/Target.md',
  );
  assert.deepEqual(dedupedDup, ['[[20 Projects/Research]]', '[[40 Knowledge/Research]]']);

  // Unique legacy short link deduplicates against full path
  const dedupedShort = CapturePlugin.appendRelatedUnique(
    ['[[UniqueTopic]]'],
    ['[[40 Knowledge/UniqueTopic]]'],
    resolveFn,
    '40 Knowledge/Target.md',
  );
  assert.deepEqual(dedupedShort, ['[[UniqueTopic]]']);

  // Ambiguous legacy short link does not block adding explicit full path
  const keepBoth = CapturePlugin.appendRelatedUnique(
    ['[[Research]]'],
    ['[[20 Projects/Research]]'],
    resolveFn,
    '40 Knowledge/Target.md',
  );
  assert.deepEqual(keepBoth, ['[[Research]]', '[[20 Projects/Research]]']);
});

test('7-step cross-platform filename sanitization: C#, C++, Persian ZWNJ, reserved device names + superscripts, and 180 UTF-8 byte cap', async () => {
  const env = createObsidianMock({ isDesktopApp: false, initialFiles: loadRealTemplates() });
  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const { safeTitle, utf8ByteLength } = CapturePlugin;

  assert.equal(safeTitle('C#'), 'C Sharp');
  assert.equal(safeTitle('Learn C# & C++'), 'Learn C Sharp & C++');
  assert.equal(safeTitle('شرایط مشتق\u200Cپذیری C++'), 'شرایط مشتق\u200Cپذیری C++');
  assert.equal(safeTitle('..a<>:"/\\|?*#^[]  b.. '), 'a b');
  assert.equal(safeTitle('   ...???   '), 'Untitled');

  for (const reserved of [
    'CON',
    'con',
    'CON.txt',
    'prn.log',
    'AUX',
    'NUL.md',
    'COM1',
    'COM9.txt',
    'LPT1',
    'lpt9.bak',
    'COM¹',
    'COM².txt',
    'COM³',
    'LPT¹',
    'LPT².md',
    'LPT³',
  ]) {
    assert.equal(safeTitle(reserved), `_${reserved}`, `Expected reserved guard on ${reserved}`);
  }
  assert.equal(safeTitle('Console'), 'Console');
  assert.equal(safeTitle('CON1'), 'CON1');
  assert.equal(safeTitle('COM0'), 'COM0');
  assert.equal(safeTitle('CON - Guide'), 'CON - Guide');

  // 180 UTF-8 byte cap across long Persian & emoji titles including EX - prefix and collision suffix
  const plugin = new CapturePlugin(env.app, {});
  plugin.onload();

  const longPersian = 'برنامه\u200Cنویسی '.repeat(30);
  const path1 = await plugin.uniqueNotePath('40 Knowledge', `EX - ${longPersian}`);
  const file1 = path1.split('/').pop();
  assert.ok(file1.startsWith('EX - '));
  assert.ok(file1.endsWith('.md'));
  assert.ok(utf8ByteLength(file1) <= 180, `Expected <= 180 bytes, got ${utf8ByteLength(file1)}`);
  // Ensure no broken surrogate halves
  assert.equal(Buffer.from(file1, 'utf8').toString('utf8'), file1);

  env.state.files.set(path1, new env.TFile(path1));
  const path2 = await plugin.uniqueNotePath('40 Knowledge', `EX - ${longPersian}`);
  const file2 = path2.split('/').pop();
  assert.ok(file2.endsWith(' 2.md'));
  assert.ok(utf8ByteLength(file2) <= 180, `Expected collision <= 180 bytes, got ${utf8ByteLength(file2)}`);

  const longEmoji = '😀'.repeat(60);
  const emojiPath = await plugin.uniqueNotePath('40 Knowledge', longEmoji);
  const emojiFile = emojiPath.split('/').pop();
  assert.ok(utf8ByteLength(emojiFile) <= 180);
  assert.equal(Buffer.from(emojiFile, 'utf8').toString('utf8'), emojiFile);
});

test('Markdown-only guard prevents vault.read on PDF/binary files and blocks remembering/resuming non-.md', async () => {
  const env = createObsidianMock({ isDesktopApp: true, initialFiles: loadRealTemplates() });
  const pdf = new env.TFile('90 Attachments/PDFs/book.pdf');
  const png = new env.TFile('90 Attachments/diagram.png');
  env.state.files.set(pdf.path, pdf);
  env.state.files.set(png.path, png);

  let readCalls = 0;
  const origRead = env.app.vault.read;
  env.app.vault.read = async f => {
    if (f.extension !== 'md') {
      readCalls++;
      throw new Error(`Must not vault.read non-md file: ${f.path}`);
    }
    return origRead(f);
  };

  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const plugin = new CapturePlugin(env.app, {});
  plugin.onload();

  plugin.remember(pdf);
  plugin.remember(png);
  assert.equal(plugin.lastPath(), null);

  // Even if LAST_PATH held a legacy non-.md path, resume() refuses to open it
  plugin.storeLastPath(pdf.path);
  assert.equal(await plugin.resume(), null);
  assert.deepEqual(await plugin.readProperties(pdf), {});
  assert.deepEqual(await plugin.readProperties(png), {});

  const ctx = await plugin.resolveHostContext('knowledge', pdf.path);
  assert.equal(ctx.host, null);
  assert.equal(readCalls, 0);
});

test('Insert RLM skips YAML frontmatter, fenced code, math blocks, HRs, and blank lines', () => {
  const env = createObsidianMock({ isDesktopApp: true });
  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const plugin = new CapturePlugin(env.app, {});
  plugin.onload();

  const lines = [
    '---',
    'type: knowledge',
    'title: سلام',
    '---',
    '',
    '   ',
    'پاراگراف اول',
    '```js',
    'const x = "سلام";',
    '```',
    '~~~',
    'tilde block line',
    '~~~',
    '$$',
    'x + y = 0',
    '$$',
    '$$a + b = c$$',
    '---',
    '***',
    '___',
    '- مورد فهرست',
  ];
  const editor = createEditorMock(lines);
  editor.setSelection({ line: 0, ch: 0 }, { line: lines.length - 1, ch: 5 });
  plugin.toggleRlm(editor);

  assert.deepEqual(editor.buf, [
    '---',
    'type: knowledge',
    'title: سلام',
    '---',
    '',
    '   ',
    '\u200Fپاراگراف اول',
    '```js',
    'const x = "سلام";',
    '```',
    '~~~',
    'tilde block line',
    '~~~',
    '$$',
    'x + y = 0',
    '$$',
    '$$a + b = c$$',
    '---',
    '***',
    '___',
    '- \u200Fمورد فهرست',
  ]);

  // Direct toggleRlmOnLine guard on blank, HR, fence, and math lines
  assert.equal(CapturePlugin.toggleRlmOnLine(''), '');
  assert.equal(CapturePlugin.toggleRlmOnLine('   '), '   ');
  assert.equal(CapturePlugin.toggleRlmOnLine('---'), '---');
  assert.equal(CapturePlugin.toggleRlmOnLine('***'), '***');
  assert.equal(CapturePlugin.toggleRlmOnLine('___'), '___');
  assert.equal(CapturePlugin.toggleRlmOnLine('```ts'), '```ts');
  assert.equal(CapturePlugin.toggleRlmOnLine('$$x$$'), '$$x$$');
});

test('Auto-BiDi performance on 20k lines and Live Preview vs Reading View link-text parity', () => {
  const env = createObsidianMock({ isDesktopApp: false });
  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const { detectLineDirection, computeLineDirections } = CapturePlugin;

  // 1) BiDi Editor vs Reading View link-text parity (first strong RTL wins; LTR-first falls back to counts)
  const mixedEnLink = 'بخوانید [Introduction to Computer Science](https://example.org/)';
  const ltrFirstEnLink = 'Read [Introduction to Computer Science](https://example.org/) بخوانید';
  const mixedFaLink = 'بخوانید [مقدمه علوم کامپیوتر](https://example.org/course)';
  const bareEnUrl = 'لینک https://example.org/very/long/english/path/here';
  assert.equal(detectLineDirection(mixedEnLink), 'rtl');
  assert.equal(detectLineDirection(ltrFirstEnLink), 'ltr');
  assert.equal(detectLineDirection(mixedFaLink), 'rtl');
  assert.equal(detectLineDirection(bareEnUrl), 'rtl');

  // Simulate Reading View DOM for those exact lines
  function makeMockNode(tagName, { classes = [], attrs = {}, children = [], text = null } = {}) {
    const clsSet = new Set(classes);
    const node = {
      nodeType: 1,
      tagName: tagName.toUpperCase(),
      attrs: { ...attrs },
      childNodes: [],
      parentElement: null,
      parentNode: null,
      classList: {
        add: c => clsSet.add(c),
        remove: c => clsSet.delete(c),
        contains: c => clsSet.has(c),
      },
      getAttribute: k => (Object.hasOwn(node.attrs, k) ? node.attrs[k] : null),
      setAttribute: (k, v) => { node.attrs[k] = String(v); },
      removeAttribute: k => { delete node.attrs[k]; },
      matches: sel => sel.split(',').some(s => {
        const t = s.trim();
        return t.startsWith('.') ? clsSet.has(t.slice(1)) : node.tagName.toLowerCase() === t.toLowerCase();
      }),
      closest: sel => {
        for (let c = node; c; c = c.parentElement) if (c.matches(sel)) return c;
        return null;
      },
      querySelectorAll: sel => {
        const out = [];
        const walk = cur => {
          for (const ch of cur.childNodes) {
            if (ch.nodeType === 1) {
              if (ch.matches(sel)) out.push(ch);
              walk(ch);
            }
          }
        };
        walk(node);
        return out;
      },
      get textContent() {
        return node.childNodes.map(c => (c.nodeType === 3 ? c.nodeValue : c.textContent)).join('');
      },
    };
    const kids = text !== null ? [{ nodeType: 3, nodeValue: text }] : children;
    for (const ch of kids) {
      ch.parentElement = node;
      ch.parentNode = node;
      node.childNodes.push(ch);
    }
    return node;
  }

  let capturedPostProcessor = null;
  const cmExt = [];
  const origRegPP = env.obsidian.Plugin.prototype.registerMarkdownPostProcessor;
  const plugin = new CapturePlugin(env.app, {});
  plugin.registerMarkdownPostProcessor = fn => { capturedPostProcessor = fn; };
  plugin.registerEditorExtension = ext => { cmExt.push(ext); };
  const originalLoad = Module._load;
  class MockRangeSetBuilder {
    constructor() { this.items = []; }
    add(from, to, val) { this.items.push({ from, to, val }); }
    finish() { return this.items; }
  }
  Module._load = function patched(req, parent, isMain) {
    if (req === '@codemirror/view') {
      return {
        Decoration: { none: [], line: spec => spec },
        ViewPlugin: { fromClass: (cls, opts) => ({ cls, opts }) },
      };
    }
    if (req === '@codemirror/state') return { RangeSetBuilder: MockRangeSetBuilder };
    return originalLoad.call(this, req, parent, isMain);
  };
  try {
    plugin.onload();
  } finally {
    Module._load = originalLoad;
  }
  assert.ok(capturedPostProcessor);

  const pEn = makeMockNode('p', {
    children: [
      { nodeType: 3, nodeValue: 'بخوانید ' },
      makeMockNode('a', {
        classes: ['external-link'],
        attrs: { href: 'https://example.org/' },
        text: 'Introduction to Computer Science',
      }),
    ],
  });
  const pLtrFirst = makeMockNode('p', {
    children: [
      { nodeType: 3, nodeValue: 'Read ' },
      makeMockNode('a', {
        classes: ['external-link'],
        attrs: { href: 'https://example.org/' },
        text: 'Introduction to Computer Science',
      }),
      { nodeType: 3, nodeValue: ' بخوانید' },
    ],
  });
  const pFa = makeMockNode('p', {
    children: [
      { nodeType: 3, nodeValue: 'بخوانید ' },
      makeMockNode('a', {
        classes: ['external-link'],
        attrs: { href: 'https://example.org/course' },
        text: 'مقدمه علوم کامپیوتر',
      }),
    ],
  });
  const pBare = makeMockNode('p', {
    children: [
      { nodeType: 3, nodeValue: 'لینک ' },
      makeMockNode('a', {
        classes: ['external-link'],
        attrs: { href: 'https://example.org/very/long/english/path/here' },
        text: 'https://example.org/very/long/english/path/here',
      }),
    ],
  });
  capturedPostProcessor(makeMockNode('div', { children: [pEn, pLtrFirst, pFa, pBare] }));
  assert.equal(pEn.attrs.dir, 'rtl');
  assert.equal(pLtrFirst.attrs.dir, 'ltr');
  assert.equal(pFa.attrs.dir, 'rtl');
  assert.equal(pBare.attrs.dir, 'rtl');

  // 2) 20k-line document: ViewPlugin buildDecorations visible-range parity and scoped computation
  const docLines = ['---', 'type: knowledge', '---'];
  for (let i = 0; i < 19990; i++) {
    docLines.push(i % 2 === 0 ? `خط شماره ${i}` : `Line number ${i}`);
  }
  docLines.push('```js', 'const درون = "code";', '```', 'پس از بلاک کد', 'Final English line');
  assert.ok(docLines.length > 19995);

  const visibleIdx = new Set([docLines.length - 3, docLines.length - 2, docLines.length - 1]);
  const fullDirs = computeLineDirections(docLines);
  const scopedDirs = computeLineDirections(docLines, visibleIdx);
  for (const idx of visibleIdx) {
    assert.equal(scopedDirs[idx], fullDirs[idx]);
  }
  assert.equal(scopedDirs[3], null);
  assert.equal(scopedDirs[docLines.length - 3], null);
  assert.equal(scopedDirs[docLines.length - 2], 'rtl');
  assert.equal(scopedDirs[docLines.length - 1], 'ltr');

  // Verify CM6 ViewPlugin executes buildDecorations cleanly on 20k lines
  const offsets20k = [];
  let pos20k = 0;
  for (const l of docLines) {
    offsets20k.push({ from: pos20k, to: pos20k + l.length, text: l });
    pos20k += l.length + 1;
  }
  const doc20k = {
    lines: docLines.length,
    length: pos20k - 1,
    line: n => ({ number: n, ...offsets20k[n - 1] }),
    lineAt: p => {
      let lo = 0;
      let hi = offsets20k.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (p <= offsets20k[mid].to) hi = mid;
        else lo = mid + 1;
      }
      return { number: lo + 1, ...offsets20k[lo] };
    },
  };
  const rtlLine = offsets20k[docLines.length - 2];
  const ltrLine = offsets20k[docLines.length - 1];
  const view20k = {
    state: { doc: doc20k },
    visibleRanges: [{ from: offsets20k[docLines.length - 3].from, to: ltrLine.to }],
  };
  const vpInst = new cmExt[0].cls(view20k);
  assert.deepEqual(
    vpInst.decorations.map(d => ({ from: d.from, dir: d.val.attributes.dir })),
    [
      { from: rtlLine.from, dir: 'rtl' },
      { from: ltrLine.from, dir: 'ltr' },
    ],
  );
});

test('Expand Note hard guards, stale MetadataCache defense, concurrent edit abort, outside-Inbox untyped moves, rename failure, dates, and list coercion', async () => {
  const notices = [];
  const initialFiles = {
    ...loadRealTemplates(),
    '10 Daily/2026-12-13.md': '---\ntype: daily\ndate: 2026-12-13\n---\n',
    '50 Library/PDF Extracts/doc.md': '---\ntype: pdf-extract\n---\n',
    '40 Knowledge/Guide.md': '---\ntype: guide\n---\n',
    '40 Knowledge/UnknownType.md': '---\ntype: custom_bogus\n---\n',
    '00 Inbox/StaleCache.md': '---\ntype: daily\ndate: 2026-12-13\n---\nBody\n',
    '00 Inbox/BadYaml.md': '---\n[broken: yaml\n',
    '00 Inbox/InvalidDate.md': '---\ntype: knowledge\ndate: 2026-02-30\n---\nBody\n',
    '00 Inbox/UnsupportedList.md': '---\ntype: knowledge\naliases:\n  - true\n---\nBody\n',
    '00 Inbox/PersianShamsiAndNumeric.md':
      '---\ntype: knowledge\ndate: 2026-03-21\ndate_shamsi: "۱۴۰۵/۰۱/۰۱"\naliases:\n  - 1405\n  - "Nowruz"\nrelated:\n  - 42\n---\nBody\n',
    '40 Knowledge/UntypedOutside.md': 'Loose outside-Inbox note without type.\n',
    '40 Knowledge/TypedOutside.md': '---\ntype: knowledge\ndate: 2026-12-10\n---\nExisting body.\n',
    '00 Inbox/ConcurrentChange.md': '---\ntype: knowledge\ndate: 2026-12-10\n---\nBody\n',
    '00 Inbox/RenameFail.md': '---\ntype: knowledge\ndate: 2026-12-10\n---\nBody\n',
  };
  const env = createObsidianMock({ isDesktopApp: true, notices, initialFiles });
  // Mock stale metadataCache lying that StaleCache.md has type: knowledge
  const origGetFileCache = env.app.metadataCache.getFileCache;
  env.app.metadataCache.getFileCache = f => {
    if (f?.path === '00 Inbox/StaleCache.md') {
      return { frontmatter: { type: 'knowledge' } };
    }
    return origGetFileCache(f);
  };
  // Allow aliases containing boolean/non-string in mockParseYaml for UnsupportedList.md
  const origYamlParse = env.obsidian.parseYaml;
  env.obsidian.parseYaml = txt => {
    const res = origYamlParse(txt);
    if (Array.isArray(res.aliases) && res.aliases.includes(true)) return res;
    return res;
  };
  // Inject PDF non-md file
  const pdfFile = new env.TFile('90 Attachments/PDFs/a.pdf');
  env.state.files.set(pdfFile.path, pdfFile);

  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const plugin = new CapturePlugin(env.app, {});
  plugin.onload();

  // Hard guards abort with zero edits/renames
  for (const blockedPath of [
    '90 Attachments/PDFs/a.pdf',
    '10 Daily/2026-12-13.md',
    '50 Library/PDF Extracts/doc.md',
    '40 Knowledge/Guide.md',
    '40 Knowledge/UnknownType.md',
    '00 Inbox/StaleCache.md',
    '00 Inbox/BadYaml.md',
    '00 Inbox/InvalidDate.md',
  ]) {
    const f = env.app.vault.getAbstractFileByPath(blockedPath);
    const before = env.state.contents.get(blockedPath);
    env.state.pickedValue = 'knowledge';
    assert.equal(await plugin.expand(f), null, `Expected hard guard block for ${blockedPath}`);
    assert.equal(env.state.contents.get(blockedPath), before);
    assert.equal(f.path, blockedPath);
  }

  // Unsupported list structure in aliases aborts cleanly
  const badListFile = env.app.vault.getAbstractFileByPath('00 Inbox/UnsupportedList.md');
  env.state.contents.set(badListFile.path, '---\ntype: knowledge\naliases:\n  - true\n---\nBody\n');
  assert.equal(await plugin.expand(badListFile), null);
  assert.equal(badListFile.path, '00 Inbox/UnsupportedList.md');

  // Persian/slash date_shamsi normalized to ASCII, numeric aliases/related coerced to strings
  env.state.pickedValue = 'knowledge';
  const normFile = env.app.vault.getAbstractFileByPath('00 Inbox/PersianShamsiAndNumeric.md');
  await plugin.expand(normFile);
  assert.equal(normFile.path, '40 Knowledge/PersianShamsiAndNumeric.md');
  const normFm = mockParseYaml(
    mockGetFrontMatterInfo(env.state.contents.get(normFile.path)).frontmatter,
  );
  assert.equal(normFm.date, '2026-03-21');
  assert.equal(normFm.date_shamsi, '1405-01-01');
  assert.deepEqual(normFm.aliases, ['1405', 'Nowruz']);
  assert.deepEqual(normFm.related, ['42']);

  // Outside-Inbox untyped file opens picker and moves to target folder
  env.state.pickedValue = 'source';
  const untypedOut = env.app.vault.getAbstractFileByPath('40 Knowledge/UntypedOutside.md');
  await plugin.expand(untypedOut);
  assert.equal(untypedOut.path, '50 Library/UntypedOutside.md');

  // Outside-Inbox valid typed file enriches in place without moving
  env.state.pickedValue = 'source';
  const typedOut = env.app.vault.getAbstractFileByPath('40 Knowledge/TypedOutside.md');
  await plugin.expand(typedOut);
  assert.equal(typedOut.path, '40 Knowledge/TypedOutside.md');
  assert.ok(env.state.contents.get('40 Knowledge/TypedOutside.md').includes('## Summary'));

  // Concurrent modification while picker is open aborts inside processFrontMatter with zero writes
  const concFile = env.app.vault.getAbstractFileByPath('00 Inbox/ConcurrentChange.md');
  env.state.pickedValue = () => {
    env.state.contents.set(concFile.path, '---\ntype: daily\ndate: 2026-12-10\n---\nBody\n');
    return 'knowledge';
  };
  await assert.rejects(() => plugin.expand(concFile), /concurrent/i);
  assert.equal(concFile.path, '00 Inbox/ConcurrentChange.md');

  // Explicit renameFile failure report
  const origRename = env.app.fileManager.renameFile;
  env.app.fileManager.renameFile = async () => {
    throw new Error('Disk locked');
  };
  env.state.pickedValue = 'knowledge';
  const renFail = env.app.vault.getAbstractFileByPath('00 Inbox/RenameFail.md');
  await assert.rejects(() => plugin.expand(renFail), /Disk locked/);
  assert.equal(notices.filter(n => n.message.includes('Disk locked')).length, 0);
  await plugin.run(() => plugin.expand(renFail));
  assert.equal(notices.filter(n => n.message.includes('Disk locked')).length, 1);
  env.app.fileManager.renameFile = origRename;
});

test('Session creation & Expand -> session concurrency queue, scoped scans, unique session_no preservation, canceled picker, and custom vs default titles', async () => {
  const initialFiles = {
    ...loadRealTemplates(),
    '40 Knowledge/Unrelated1.md': '---\ntype: knowledge\n---\n',
    '00 Inbox/Unrelated2.md': '---\ntype: knowledge\n---\n',
    '30 Areas/University/Courses/T4 - AI.md': '---\ntype: course\nstatus: active\n---\n# T4 - AI\n',
    '30 Areas/University/Sessions/Existing S1.md':
      '---\ntype: session\ncourse: "[[30 Areas/University/Courses/T4 - AI]]"\nsession_no: 2\n---\nBody\n',
    '00 Inbox/InboxSession.md': '---\ntype: source\n---\nSession notes.\n',
    '00 Inbox/CanceledSession.md': '---\ntype: source\n---\nStay put.\n',
  };
  const env = createObsidianMock({ isDesktopApp: true, initialFiles });
  const readPaths = [];
  const origRead = env.app.vault.read;
  env.app.vault.read = async f => {
    readPaths.push(f.path);
    return origRead(f);
  };

  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const plugin = new CapturePlugin(env.app, {});
  plugin.onload();

  // Verify pickCourse & nextSessionNumber scope scans strictly to Courses/ and Sessions/
  readPaths.length = 0;
  env.state.pickedValue = items => items[0];
  const pickedCourse = await plugin.pickCourse();
  assert.equal(pickedCourse.path, '30 Areas/University/Courses/T4 - AI.md');
  assert.equal(readPaths.some(p => p.startsWith('40 Knowledge/') || p.startsWith('00 Inbox/')), false);

  readPaths.length = 0;
  const nextNo = await plugin.nextSessionNumber(pickedCourse);
  assert.equal(nextNo, 3);
  assert.equal(
    readPaths.every(p => p.startsWith('30 Areas/University/Sessions/')),
    true,
  );

  // Concurrent New Session calls (default titles) serialize cleanly via creationQueue -> Session 03 and Session 04
  env.state.promptedTitle = initial => initial;
  const p1 = plugin.request('session', '30 Areas/University/Courses/T4 - AI.md');
  const p2 = plugin.request('session', '30 Areas/University/Courses/T4 - AI.md');
  const [s3, s4] = await Promise.all([p1, p2]);
  assert.equal(s3.path, '30 Areas/University/Sessions/T4 - AI - Session 03.md');
  assert.equal(s4.path, '30 Areas/University/Sessions/T4 - AI - Session 04.md');
  assert.equal(
    mockParseYaml(mockGetFrontMatterInfo(env.state.contents.get(s3.path)).frontmatter).session_no,
    3,
  );
  assert.equal(
    mockParseYaml(mockGetFrontMatterInfo(env.state.contents.get(s4.path)).frontmatter).session_no,
    4,
  );

  // Custom user title preserves custom title while still getting fresh session_no = 5
  env.state.promptedTitle = 'T4 - AI - Midterm Review';
  const sCustom = await plugin.request('session', '30 Areas/University/Courses/T4 - AI.md');
  assert.equal(sCustom.path, '30 Areas/University/Sessions/T4 - AI - Midterm Review.md');
  assert.equal(
    mockParseYaml(mockGetFrontMatterInfo(env.state.contents.get(sCustom.path)).frontmatter).session_no,
    5,
  );

  // Expand -> session assigns nextSessionNumber = 6 and full-path course link
  env.state.pickedValue = (items, placeholder) =>
    placeholder.toLowerCase().includes('course') ? items[0].value : 'session';
  const inboxSess = env.app.vault.getAbstractFileByPath('00 Inbox/InboxSession.md');
  await plugin.expand(inboxSess);
  assert.equal(inboxSess.path, '30 Areas/University/Sessions/InboxSession.md');
  const inboxSessFm = mockParseYaml(
    mockGetFrontMatterInfo(env.state.contents.get(inboxSess.path)).frontmatter,
  );
  assert.equal(inboxSessFm.course, '[[30 Areas/University/Courses/T4 - AI]]');
  assert.equal(inboxSessFm.session_no, 6);

  // Re-expanding Existing S1.md (already has valid course and unique session_no: 2) preserves session_no: 2
  const existingSess = env.app.vault.getAbstractFileByPath('30 Areas/University/Sessions/Existing S1.md');
  await plugin.expand(existingSess);
  const existingSessFm = mockParseYaml(
    mockGetFrontMatterInfo(env.state.contents.get(existingSess.path)).frontmatter,
  );
  assert.equal(existingSessFm.session_no, 2);

  // Canceling Course Picker on Expand -> session leaves file untouched
  const cancelSess = env.app.vault.getAbstractFileByPath('00 Inbox/CanceledSession.md');
  const beforeCancel = env.state.contents.get(cancelSess.path);
  env.state.pickedValue = (_items, placeholder) =>
    placeholder.toLowerCase().includes('course') ? null : 'session';
  assert.equal(await plugin.expand(cancelSess), null);
  assert.equal(cancelSess.path, '00 Inbox/CanceledSession.md');
  assert.equal(env.state.contents.get(cancelSess.path), beforeCancel);
});

test('University relation propagation: Session -> Exercise/Knowledge and Exercise -> Knowledge without transitive clutter', async () => {
  const initialFiles = {
    ...loadRealTemplates(),
    '30 Areas/University/Courses/T4 - AI.md': '---\ntype: course\nstatus: active\n---\n',
    '30 Areas/University/Sessions/T4 - AI - Session 01.md':
      '---\ntype: session\ncourse: "[[30 Areas/University/Courses/T4 - AI]]"\nsession_no: 1\n---\n',
    '40 Knowledge/Search Topic.md': '---\ntype: topic\n---\n',
    '40 Knowledge/Other Note.md': '---\ntype: knowledge\n---\n',
    '40 Knowledge/EX - BFS.md':
      '---\ntype: exercise\nstatus: todo\nrelated:\n  - "[[30 Areas/University/Courses/T4 - AI]]"\n  - "[[30 Areas/University/Sessions/T4 - AI - Session 01]]"\n  - "[[40 Knowledge/Search Topic]]"\n  - "[[40 Knowledge/Other Note]]"\n---\n',
  };
  const env = createObsidianMock({ isDesktopApp: true, initialFiles });
  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const plugin = new CapturePlugin(env.app, {});
  plugin.onload();

  const readRelated = p =>
    mockParseYaml(mockGetFrontMatterInfo(env.state.contents.get(p)).frontmatter).related;

  // 1) Session -> New Exercise: [Session, Course]
  env.state.promptedTitle = 'DFS Traversal';
  const ex = await plugin.request('exercise', '30 Areas/University/Sessions/T4 - AI - Session 01.md');
  assert.deepEqual(readRelated(ex.path), [
    '[[30 Areas/University/Sessions/T4 - AI - Session 01]]',
    '[[30 Areas/University/Courses/T4 - AI]]',
  ]);

  // 2) Session -> New Knowledge: [Session, Course]
  env.state.promptedTitle = 'Graph Search Notes';
  const kFromSess = await plugin.request(
    'knowledge',
    '30 Areas/University/Sessions/T4 - AI - Session 01.md',
  );
  assert.deepEqual(readRelated(kFromSess.path), [
    '[[30 Areas/University/Sessions/T4 - AI - Session 01]]',
    '[[30 Areas/University/Courses/T4 - AI]]',
  ]);

  // 3) Exercise -> New Knowledge: [Exercise, Course, Session] only (no Topic or Other Note)
  env.state.promptedTitle = 'BFS Proof';
  const kFromEx = await plugin.request('knowledge', '40 Knowledge/EX - BFS.md');
  assert.deepEqual(readRelated(kFromEx.path), [
    '[[40 Knowledge/EX - BFS]]',
    '[[30 Areas/University/Courses/T4 - AI]]',
    '[[30 Areas/University/Sessions/T4 - AI - Session 01]]',
  ]);
});

test('Quick Capture Inbox H1 -> filename on Expand ignores #tag, empty H1, Web Clips, and custom names', async () => {
  const initialFiles = {
    ...loadRealTemplates(),
    '00 Inbox/2026-12-13-101500.md': '---\ntype: knowledge\ndate: 2026-12-13\n---\n\n# Learn C# Basics\nBody.\n',
    '00 Inbox/2026-12-13-101500-1.md': '---\ntype: knowledge\ndate: 2026-12-13\n---\n#tagNotH1\nBody.\n',
    '00 Inbox/2026-12-13-101501.md': '---\ntype: knowledge\ndate: 2026-12-13\n---\n# ???\nBody.\n',
    '00 Inbox/2026-12-13-101502.md': '---\ntype: knowledge\ndate: 2026-12-13\n---\n# CON\nExercise body.\n',
    '00 Inbox/2026-12-13-101503.md': '---\ntype: knowledge\ndate: 2026-12-13\n---\n# \u200Fشرایط مشتق\u200Cپذیری\nBody.\n',
    '00 Inbox/Web Clip Title.md': '---\ntype: source\nsource_type: article\nstatus: to-read\n---\n# Different Body H1\nClip.\n',
    '00 Inbox/Custom Note.md': '# Another H1 Heading\nCustom.\n',
  };
  const env = createObsidianMock({ isDesktopApp: true, initialFiles });
  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const plugin = new CapturePlugin(env.app, {});
  plugin.onload();

  env.state.pickedValue = 'knowledge';
  const f1 = env.app.vault.getAbstractFileByPath('00 Inbox/2026-12-13-101500.md');
  await plugin.expand(f1);
  assert.equal(f1.path, '40 Knowledge/Learn C Sharp Basics.md');

  const fTag = env.app.vault.getAbstractFileByPath('00 Inbox/2026-12-13-101500-1.md');
  await plugin.expand(fTag);
  assert.equal(fTag.path, '40 Knowledge/2026-12-13-101500-1.md');

  const fEmpty = env.app.vault.getAbstractFileByPath('00 Inbox/2026-12-13-101501.md');
  await plugin.expand(fEmpty);
  assert.equal(fEmpty.path, '40 Knowledge/2026-12-13-101501.md');

  env.state.pickedValue = 'exercise';
  const fReserved = env.app.vault.getAbstractFileByPath('00 Inbox/2026-12-13-101502.md');
  await plugin.expand(fReserved);
  assert.equal(fReserved.path, '40 Knowledge/EX - _CON.md');

  env.state.pickedValue = 'knowledge';
  const fZwnj = env.app.vault.getAbstractFileByPath('00 Inbox/2026-12-13-101503.md');
  await plugin.expand(fZwnj);
  assert.equal(fZwnj.path, '40 Knowledge/شرایط مشتق\u200Cپذیری.md');
  assert.equal(fZwnj.basename.includes('\u200F'), false);

  // Web Clips & custom-named Inbox files must NEVER be renamed from body H1
  env.state.pickedValue = 'source';
  const fClip = env.app.vault.getAbstractFileByPath('00 Inbox/Web Clip Title.md');
  await plugin.expand(fClip);
  assert.equal(fClip.path, '50 Library/Web Clip Title.md');

  env.state.pickedValue = 'knowledge';
  const fCustom = env.app.vault.getAbstractFileByPath('00 Inbox/Custom Note.md');
  await plugin.expand(fCustom);
  assert.equal(fCustom.path, '40 Knowledge/Custom Note.md');
});

test('PDF page citation injection on New Knowledge from pdf-extract and silent skip rules', async () => {
  const extractPath = '50 Library/PDF Extracts/lecture.md';
  const extractContent =
    '---\n' +
    'type: pdf-extract\n' +
    'source_pdf: "[[90 Attachments/PDFs/lecture.pdf]]"\n' +
    '---\n' +
    '# lecture\n\n' +
    'Intro without heading.\n\n' +
    '## [[90 Attachments/PDFs/lecture.pdf#page=7|صفحه 7]]\n\n' +
    '### Subsection\n' +
    'Cursor line on page 7.\n\n' +
    '## [[90 Attachments/PDFs/lecture.pdf#page=8|صفحات 8 تا 10]]\n\n' +
    'Fallback range paragraph.\n\n' +
    '## [[90 Attachments/PDFs/other.pdf#page=12|صفحه 12]]\n\n' +
    'Mismatched PDF paragraph.\n';

  const initialFiles = {
    ...loadRealTemplates(),
    [extractPath]: extractContent,
  };
  const env = createObsidianMock({ isDesktopApp: true, initialFiles });
  const pdfFile = new env.TFile('90 Attachments/PDFs/lecture.pdf');
  const extractFile = env.app.vault.getAbstractFileByPath(extractPath);
  env.state.files.set(pdfFile.path, pdfFile);
  const extractLines = extractContent.split('\n');

  let viewMode = 'source';
  let cursorLine = extractLines.indexOf('Cursor line on page 7.');
  const activeView = new env.obsidian.MarkdownView();
  activeView.file = extractFile;
  activeView.getMode = () => viewMode;
  activeView.editor = {
    getCursor: () => ({ line: cursorLine, ch: 0 }),
    getLine: n => extractLines[n],
  };
  env.app.workspace.getActiveViewOfType = () => activeView;

  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const plugin = new CapturePlugin(env.app, {});
  plugin.onload();

  // 1) Valid cursor under single-page heading matching source_pdf -> injects Source under ## Notes
  env.state.promptedTitle = 'Page 7 Concept';
  const k1 = await plugin.request('knowledge', extractPath);
  const k1Content = env.state.contents.get(k1.path);
  assert.ok(
    k1Content.includes('## Notes\n\nSource: [[90 Attachments/PDFs/lecture.pdf#page=7|صفحه 7]]'),
    `Unexpected note body: ${k1Content}`,
  );

  // 2) Reading View -> silently skipped
  viewMode = 'preview';
  env.state.promptedTitle = 'Reading View Note';
  const k2 = await plugin.request('knowledge', extractPath);
  assert.equal(env.state.contents.get(k2.path).includes('Source: [['), false);

  // 3) No heading above cursor -> silently skipped
  viewMode = 'source';
  cursorLine = extractLines.indexOf('Intro without heading.');
  env.state.promptedTitle = 'Above Heading Note';
  const k3 = await plugin.request('knowledge', extractPath);
  assert.equal(env.state.contents.get(k3.path).includes('Source: [['), false);

  // 4) Multi-page fallback range -> silently skipped
  cursorLine = extractLines.indexOf('Fallback range paragraph.');
  env.state.promptedTitle = 'Multi Page Note';
  const k4 = await plugin.request('knowledge', extractPath);
  assert.equal(env.state.contents.get(k4.path).includes('Source: [['), false);

  // 5) Path mismatch -> silently skipped
  cursorLine = extractLines.indexOf('Mismatched PDF paragraph.');
  env.state.promptedTitle = 'Wrong PDF Note';
  const k5 = await plugin.request('knowledge', extractPath);
  assert.equal(env.state.contents.get(k5.path).includes('Source: [['), false);
});

test('Bilingual Course Picker search matches course aliases while displaying course basename', async () => {
  const faCourse = 'T4 - طراحی الگوریتم\u200Cها';
  const initialFiles = {
    ...loadRealTemplates(),
    [`30 Areas/University/Courses/${faCourse}.md`]:
      '---\ntype: course\nstatus: active\naliases:\n  - "Algorithms"\n  - "CS401"\n---\n',
    '30 Areas/University/Courses/T4 - Operating Systems.md':
      '---\ntype: course\nstatus: active\naliases: []\n---\n',
  };
  const env = createObsidianMock({ isDesktopApp: true, initialFiles });
  let capturedPickerItems = null;
  const OrigSuggest = env.obsidian.SuggestModal;
  env.obsidian.SuggestModal = class SpySuggest extends OrigSuggest {
    open() {
      capturedPickerItems = this.getSuggestions('cs401');
      assert.deepEqual(
        this.getSuggestions('algorithms').map(i => i.label),
        [faCourse],
      );
      assert.deepEqual(
        this.getSuggestions('الگوریتم').map(i => i.label),
        [faCourse],
      );
      super.open();
    }
  };

  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const plugin = new CapturePlugin(env.app, {});
  plugin.onload();

  env.state.pickedValue = items => items.find(i => i.label === faCourse)?.value;
  env.state.promptedTitle = initial => initial;
  const session = await plugin.request('session', '00 Home.md');
  assert.equal(capturedPickerItems.length, 1);
  assert.equal(capturedPickerItems[0].label, faCourse);
  assert.equal(session.path, `30 Areas/University/Sessions/${faCourse} - Session 01.md`);
});

test('ivium-dates Fill Dual Dates normalizes Persian/slash date_shamsi, adds canonical Jalali alias in Daily folder, coerces numeric aliases, and rejects invalid dates', async () => {
  const initialFiles = {
    '.obsidian/daily-notes.json': JSON.stringify({
      folder: '10 Daily',
      format: 'YYYY-MM-DD',
      template: '99 System/Templates/07 Daily',
    }),
    '10 Daily/2026-03-21.md':
      '---\ntype: daily\ndate: 2026-03-21\ndate_shamsi: "۱۴۰۵/۰۱/۰۱"\naliases:\n  - 1405\n  - "Norooz"\n---\n# 2026-03-21\n',
    '10 Daily/2026-03-22.md':
      '---\ntype: daily\ndate: 2026-03-20\ndate_shamsi: ""\n---\n',
    '40 Knowledge/Valid.md':
      '---\ntype: knowledge\ndate: 2026-03-21\ndate_shamsi: "۱۴۰۵/۰۱/۰۱"\naliases:\n  - 99\n---\n',
    '40 Knowledge/InvalidDate.md':
      '---\ntype: knowledge\ndate: 2026-02-30\ndate_shamsi: ""\n---\n',
  };
  const env = createObsidianMock({ isDesktopApp: false, initialFiles });
  const { Exported: DatesPlugin } = loadModuleWithMocks(DATES_JS_PATH, { obsidian: env.obsidian });
  const dates = new DatesPlugin(env.app, {});
  await dates.onload();

  const fillCmd = dates._commands.find(c => c.id === 'fill-dual-date');
  assert.ok(fillCmd);

  // 1) Daily note via Fill Dual Dates command normalizes Persian/slash date_shamsi, coerces numeric aliases, and adds canonical Jalali alias
  const dailyOk = env.app.vault.getAbstractFileByPath('10 Daily/2026-03-21.md');
  env.state.activeFile = dailyOk;
  await fillCmd.callback();
  const fmDaily = mockParseYaml(
    mockGetFrontMatterInfo(env.state.contents.get(dailyOk.path)).frontmatter,
  );
  assert.equal(fmDaily.date_shamsi, '1405-01-01');
  assert.deepEqual(fmDaily.aliases, ['1405', 'Norooz', '1405-01-01']);

  // Idempotent on re-run
  await dates.completeDate(dailyOk);
  const fmDaily2 = mockParseYaml(
    mockGetFrontMatterInfo(env.state.contents.get(dailyOk.path)).frontmatter,
  );
  assert.deepEqual(fmDaily2.aliases, ['1405', 'Norooz', '1405-01-01']);

  // 2) Daily note whose date disagrees with ISO filename rejects
  const dailyBad = env.app.vault.getAbstractFileByPath('10 Daily/2026-03-22.md');
  await assert.rejects(() => dates.completeDate(dailyBad), /does not match the daily note filename/i);

  // 3) Non-daily note normalizes date_shamsi & coerces numeric aliases WITHOUT adding date_shamsi to aliases
  const noteOk = env.app.vault.getAbstractFileByPath('40 Knowledge/Valid.md');
  await dates.completeDate(noteOk);
  const fmNote = mockParseYaml(
    mockGetFrontMatterInfo(env.state.contents.get(noteOk.path)).frontmatter,
  );
  assert.equal(fmNote.date_shamsi, '1405-01-01');
  assert.deepEqual(fmNote.aliases, ['99']);

  // 4) Non-daily note with invalid date rejects
  const noteBad = env.app.vault.getAbstractFileByPath('40 Knowledge/InvalidDate.md');
  await assert.rejects(() => dates.completeDate(noteBad), /valid YYYY-MM-DD/i);
});

test('Web Clipper noteNameFormat strips trailing lone UTF-16 high surrogate after slice:0,60 before safe_name', () => {
  const clipperPath = path.join(REPO_ROOT, 'web-clipper-inbox.json');
  const rawBytes = fs.readFileSync(clipperPath);
  const rawText = new TextDecoder('utf-8', { fatal: true }).decode(rawBytes);
  assert.equal(rawBytes[0] === 0xef && rawBytes[1] === 0xbb && rawBytes[2] === 0xbf, false);
  assert.equal(rawBytes.includes(0x0d), false);

  const parsed = JSON.parse(rawText);
  assert.equal(parsed.behavior, 'create');
  const format = parsed.noteNameFormat;
  assert.match(format, /\|slice:0,60\|replace:\([^)]+\)\|safe_name\}\}$/);

  // Simulate Knap filter pipeline from parsed.noteNameFormat
  const match = format.match(/^\{\{title\|(.+)\}\}$/);
  assert.ok(match);
  const stages = [];
  let cur = '';
  let inQuotes = false;
  let escaped = false;
  let parenDepth = 0;
  for (const ch of match[1]) {
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      cur += ch;
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
      cur += ch;
      continue;
    }
    if (!inQuotes) {
      if (ch === '(') parenDepth++;
      else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
      else if (ch === '|' && parenDepth === 0) {
        stages.push(cur);
        cur = '';
        continue;
      }
    }
    cur += ch;
  }
  if (cur) stages.push(cur);

  assert.equal(stages[2], 'slice:0,60');
  assert.ok(stages[3].startsWith('replace:('));
  assert.equal(stages[4], 'safe_name');

  const unescapeKnapArg = raw =>
    raw.replace(/\\(.)/g, (_, ch) => {
      if (ch === 'n') return '\n';
      if (ch === 'r') return '\r';
      if (ch === 't') return '\t';
      if (ch === '\\' || ch === '"' || ch === "'") return ch;
      return `\\${ch}`;
    });

  const parseReplacePairs = spec => {
    const inner = spec.slice('replace:('.length, -1);
    const pairs = [];
    let i = 0;
    const readQuoted = () => {
      assert.equal(inner[i], '"');
      i++;
      let out = '';
      while (i < inner.length) {
        if (inner[i] === '\\' && i + 1 < inner.length) {
          out += inner[i] + inner[i + 1];
          i += 2;
          continue;
        }
        if (inner[i] === '"') {
          i++;
          return unescapeKnapArg(out);
        }
        out += inner[i++];
      }
      throw new Error('Unterminated quoted string in replace filter');
    };
    while (i < inner.length) {
      const search = readQuoted();
      assert.equal(inner[i++], ':');
      const replacement = readQuoted();
      pairs.push([search, replacement]);
      if (inner[i] === ',') i++;
    }
    return pairs;
  };

  const runPipeline = inputTitle => {
    let val = inputTitle;
    for (const stage of stages) {
      if (stage === 'trim') {
        val = val.trim();
      } else if (stage.startsWith('slice:')) {
        const [start, end] = stage.slice('slice:'.length).split(',').map(Number);
        val = val.slice(start, end);
      } else if (stage.startsWith('replace:(')) {
        for (const [search, replacement] of parseReplacePairs(stage)) {
          const regexMatch = search.match(/^\/([\s\S]+)\/([gimsuy]*)$/);
          if (regexMatch) {
            val = val.replace(new RegExp(regexMatch[1], regexMatch[2]), replacement);
          } else {
            val = val.split(search).join(replacement);
          }
        }
      } else if (stage === 'safe_name') {
        val = val.replace(/[<>:"/\\|?*#^\[\]]/g, '').trim();
      }
    }
    return val;
  };

  const splitEmojiResult = runPipeline(`${'a'.repeat(59)}😀`);
  assert.equal(splitEmojiResult, 'a'.repeat(59));
  assert.doesNotThrow(() => encodeURIComponent(splitEmojiResult));

  const intactEmojiResult = runPipeline(`${'a'.repeat(58)}😀`);
  assert.equal(intactEmojiResult, `${'a'.repeat(58)}😀`);
  assert.doesNotThrow(() => encodeURIComponent(intactEmojiResult));

  assert.equal(runPipeline('  CON.md  '), '_CON.md');
  assert.equal(runPipeline('C# Basics'), 'C Sharp Basics');
});

test('Fill Dual Dates and Expand Note preserve valid ISO date-time timestamps while rejecting invalid ones', async () => {
  const initialFiles = {
    ...loadRealTemplates(),
    '.obsidian/daily-notes.json': JSON.stringify({
      folder: '10 Daily',
      format: 'YYYY-MM-DD',
      template: '99 System/Templates/07 Daily',
    }),
    '10 Daily/2026-03-21.md':
      '---\ntype: daily\ndate: 2026-03-21T14:37:00\ndate_shamsi: ""\naliases: []\n---\n# 2026-03-21\n',
    '10 Daily/2026-03-22.md':
      '---\ntype: daily\ndate: 2026-03-21T14:37:00\ndate_shamsi: ""\n---\n',
    '40 Knowledge/Timestamped.md':
      '---\ntype: knowledge\ndate: 2026-03-21T14:37:00\ndate_shamsi: ""\n---\nBody\n',
    '00 Inbox/ClippedTimestamp.md':
      '---\ntype: source\nsource_type: article\nstatus: to-read\ndate: 2026-03-21T14:37:00\ndate_shamsi: ""\n---\nBody\n',
    '40 Knowledge/BadTimestamp.md':
      '---\ntype: knowledge\ndate: 2026-03-21T25:00:00\ndate_shamsi: ""\n---\n',
  };
  const env = createObsidianMock({ isDesktopApp: true, initialFiles });
  const { Exported: DatesPlugin } = loadModuleWithMocks(DATES_JS_PATH, { obsidian: env.obsidian });
  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });

  const dates = new DatesPlugin(env.app, {});
  await dates.onload();
  const capture = new CapturePlugin(env.app, {});
  capture.onload();

  const readFm = p => mockParseYaml(mockGetFrontMatterInfo(env.state.contents.get(p)).frontmatter);

  // 1) Fill Dual Dates preserves timestamp on non-daily note
  const tsNote = env.app.vault.getAbstractFileByPath('40 Knowledge/Timestamped.md');
  await dates.completeDate(tsNote);
  assert.equal(readFm(tsNote.path).date, '2026-03-21T14:37:00');
  assert.equal(readFm(tsNote.path).date_shamsi, '1405-01-01');

  // Idempotent re-run performs zero additional processFrontMatter writes
  const callsBefore = env.state.processFrontMatterCalls.length;
  await dates.completeDate(tsNote);
  assert.equal(env.state.processFrontMatterCalls.length, callsBefore);
  assert.equal(readFm(tsNote.path).date, '2026-03-21T14:37:00');

  // 2) Fill Dual Dates preserves timestamp on Daily note while validating date portion against filename
  const dailyTs = env.app.vault.getAbstractFileByPath('10 Daily/2026-03-21.md');
  await dates.completeDate(dailyTs);
  assert.equal(readFm(dailyTs.path).date, '2026-03-21T14:37:00');
  assert.equal(readFm(dailyTs.path).date_shamsi, '1405-01-01');
  assert.deepEqual(readFm(dailyTs.path).aliases, ['1405-01-01']);

  const dailyBadTs = env.app.vault.getAbstractFileByPath('10 Daily/2026-03-22.md');
  await assert.rejects(() => dates.completeDate(dailyBadTs), /does not match the daily note filename/i);

  const badTs = env.app.vault.getAbstractFileByPath('40 Knowledge/BadTimestamp.md');
  await assert.rejects(() => dates.completeDate(badTs), /valid YYYY-MM-DD/i);

  // 3) Expand Note also preserves valid ISO timestamp while setting date_shamsi
  env.state.pickedValue = 'source';
  const clipTs = env.app.vault.getAbstractFileByPath('00 Inbox/ClippedTimestamp.md');
  await capture.expand(clipTs);
  assert.equal(clipTs.path, '50 Library/ClippedTimestamp.md');
  assert.equal(readFm(clipTs.path).date, '2026-03-21T14:37:00');
  assert.equal(readFm(clipTs.path).date_shamsi, '1405-01-01');

  // Invalid timestamp rejected by Expand Note
  assert.equal(await capture.expand(badTs), null);
});

test('toVaultWikilink, resolveLinkFile, and Session numbering distinguish AI.md vs AI.md.md and resolve relative & suffix course links', async () => {
  const initialFiles = {
    ...loadRealTemplates(),
    '30 Areas/University/Courses/AI.md': '---\ntype: course\nstatus: active\n---\n# AI\n',
    '30 Areas/University/Courses/AI.md.md': '---\ntype: course\nstatus: active\n---\n# AI.md\n',
    '30 Areas/University/Courses/T4 - Algorithms.md': '---\ntype: course\nstatus: active\n---\n# T4 - Algorithms\n',
    '30 Areas/University/Sessions/AI S1.md':
      '---\ntype: session\ncourse: "[[../Courses/AI]]"\nsession_no: 2\n---\n',
    '30 Areas/University/Sessions/AI S2.md':
      '---\ntype: session\ncourse: "[[Courses/AI]]"\nsession_no: 4\n---\n',
    '30 Areas/University/Sessions/AI-md S1.md':
      '---\ntype: session\ncourse: "[[30 Areas/University/Courses/AI.md.md]]"\nsession_no: 7\n---\n',
  };
  const env = createObsidianMock({ isDesktopApp: true, initialFiles });
  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const plugin = new CapturePlugin(env.app, {});
  plugin.onload();

  const aiFile = env.app.vault.getAbstractFileByPath('30 Areas/University/Courses/AI.md');
  const aiMdFile = env.app.vault.getAbstractFileByPath('30 Areas/University/Courses/AI.md.md');

  // 1) toVaultWikilink preserves trailing .md when basename ends in .md
  assert.equal(CapturePlugin.toVaultWikilink(aiFile), '[[30 Areas/University/Courses/AI]]');
  assert.equal(CapturePlugin.toVaultWikilink(aiMdFile), '[[30 Areas/University/Courses/AI.md.md]]');

  // 2) Link resolution distinguishes AI.md vs AI.md.md
  assert.equal(
    plugin.resolveLinkFile('[[30 Areas/University/Courses/AI.md]]', '30 Areas/University/Sessions/AI S1.md')?.path,
    '30 Areas/University/Courses/AI.md',
  );
  assert.equal(
    plugin.resolveLinkFile('[[30 Areas/University/Courses/AI.md.md]]', '30 Areas/University/Sessions/AI S1.md')?.path,
    '30 Areas/University/Courses/AI.md.md',
  );
  assert.equal(
    plugin.resolveLinkFile('[[AI.md]]', '30 Areas/University/Sessions/AI S1.md')?.path,
    '30 Areas/University/Courses/AI.md',
  );
  assert.equal(
    plugin.resolveLinkFile('[[AI.md.md]]', '30 Areas/University/Sessions/AI S1.md')?.path,
    '30 Areas/University/Courses/AI.md.md',
  );

  // 3) Relative (../Courses/AI) and unique suffix (Courses/AI) course resolution
  assert.equal(
    plugin.resolveLinkFile('[[../Courses/AI]]', '30 Areas/University/Sessions/AI S1.md')?.path,
    '30 Areas/University/Courses/AI.md',
  );
  assert.equal(
    plugin.resolveLinkFile('[[../Courses/AI.md.md]]', '30 Areas/University/Sessions/AI S1.md')?.path,
    '30 Areas/University/Courses/AI.md.md',
  );
  assert.equal(
    plugin.resolveLinkFile('[[Courses/AI]]', '30 Areas/University/Sessions/AI S2.md')?.path,
    '30 Areas/University/Courses/AI.md',
  );
  assert.equal(
    plugin.resolveLinkFile('[[Courses/AI.md.md]]', '30 Areas/University/Sessions/AI S2.md')?.path,
    '30 Areas/University/Courses/AI.md.md',
  );
  // Escaping vault root fails safely
  assert.equal(
    plugin.resolveLinkFile('[[../../../../../Courses/AI]]', '30 Areas/University/Sessions/AI S1.md'),
    null,
  );

  // 4) Session numbering keeps AI.md and AI.md.md separate and counts relative/suffix links
  assert.equal(await plugin.nextSessionNumber(aiFile), 5);
  assert.equal(await plugin.nextSessionNumber(aiMdFile), 8);

  // Creating a session from AI.md.md writes [[30 Areas/University/Courses/AI.md.md]] and session_no: 8
  env.state.promptedTitle = initial => initial;
  const createdMdSess = await plugin.request('session', aiMdFile.path);
  const createdMdFm = mockParseYaml(
    mockGetFrontMatterInfo(env.state.contents.get(createdMdSess.path)).frontmatter,
  );
  assert.equal(createdMdFm.course, '[[30 Areas/University/Courses/AI.md.md]]');
  assert.equal(createdMdFm.session_no, 8);

  // 5) Strict ambiguity rejection when multiple files match suffix [[Courses/AI]]
  const dupCourse = new env.TFile('Archive/Courses/AI.md');
  env.state.files.set(dupCourse.path, dupCourse);
  env.state.contents.set(dupCourse.path, '---\ntype: course\nstatus: archived\n---\n');
  assert.equal(
    plugin.resolveLinkFile('[[Courses/AI]]', '30 Areas/University/Sessions/AI S2.md'),
    null,
  );
  // Explicit source-relative link still resolves unambiguously
  assert.equal(
    plugin.resolveLinkFile('[[../Courses/AI]]', '30 Areas/University/Sessions/AI S1.md')?.path,
    '30 Areas/University/Courses/AI.md',
  );
});

test('Authoritative Session numbering aborts on sibling read/parse failure without stale MetadataCache fallback', async () => {
  const initialFiles = {
    ...loadRealTemplates(),
    '30 Areas/University/Courses/T4 - AI.md': '---\ntype: course\nstatus: active\n---\n',
    '30 Areas/University/Sessions/S1.md':
      '---\ntype: session\ncourse: "[[30 Areas/University/Courses/T4 - AI]]"\nsession_no: 5\n---\n',
    '30 Areas/University/Sessions/Unreadable.md':
      '---\ntype: session\ncourse: "[[30 Areas/University/Courses/T4 - AI]]"\nsession_no: 9\n---\n',
  };
  const env = createObsidianMock({ isDesktopApp: true, initialFiles });
  const courseFile = env.app.vault.getAbstractFileByPath('30 Areas/University/Courses/T4 - AI.md');
  const origRead = env.app.vault.read;
  let failUnreadable = true;
  env.app.vault.read = async f => {
    if (failUnreadable && f.path === '30 Areas/University/Sessions/Unreadable.md') {
      throw new Error('EIO: file locked by sync');
    }
    return origRead(f);
  };

  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const plugin = new CapturePlugin(env.app, {});
  plugin.onload();

  // Even though metadataCache has Unreadable.md cached, nextSessionNumber & hasOtherSessionWithNumber must abort
  await assert.rejects(() => plugin.nextSessionNumber(courseFile), /could not read/i);
  await assert.rejects(() => plugin.hasOtherSessionWithNumber(courseFile, 5), /could not read/i);

  // Unclosed/invalid YAML in a sibling Session file must also abort
  failUnreadable = false;
  env.state.contents.set(
    '30 Areas/University/Sessions/Unreadable.md',
    '---\ntype: session\ncourse: "[[30 Areas/University/Courses/T4 - AI]]"\n',
  );
  await assert.rejects(() => plugin.nextSessionNumber(courseFile), /could not parse frontmatter/i);
  await assert.rejects(() => plugin.hasOtherSessionWithNumber(courseFile, 5), /could not parse frontmatter/i);
});

test('Expand Note rejects multi-course Session, catches concurrent session_no mismatch, revalidates protected path & type, and rolls back failed untyped rename conditionally', async () => {
  const notices = [];
  const initialFiles = {
    ...loadRealTemplates(),
    '30 Areas/University/Courses/T4 - AI.md': '---\ntype: course\nstatus: active\n---\n',
    '30 Areas/University/Courses/T4 - Algos.md': '---\ntype: course\nstatus: active\n---\n',
    '30 Areas/University/Sessions/MultiCourse.md':
      '---\ntype: session\ncourse:\n  - "[[30 Areas/University/Courses/T4 - AI]]"\n  - "[[30 Areas/University/Courses/T4 - Algos]]"\nsession_no: 1\n---\nBody\n',
    '30 Areas/University/Sessions/DupSameCourse.md':
      '---\ntype: session\ncourse:\n  - "[[T4 - AI]]"\n  - "[[30 Areas/University/Courses/T4 - AI]]"\nsession_no: 2\n---\nBody\n',
    '30 Areas/University/Sessions/RaceSessNo.md':
      '---\ntype: session\ncourse: "[[30 Areas/University/Courses/T4 - AI]]"\nsession_no: 3\n---\nBody\n',
    '00 Inbox/MoveToSystemDuringProcess.md': '---\ntype: knowledge\n---\nBody\n',
    '00 Inbox/MoveToDailyDuringProcess.md': '---\ntype: knowledge\n---\nBody\n',
    '00 Inbox/GuideDuringProcess.md': '---\ntype: knowledge\n---\nBody\n',
    '00 Inbox/MoveBeforeRename.md': '---\ntype: knowledge\n---\nBody\n',
    '00 Inbox/GuideBeforeRename.md': '---\ntype: knowledge\n---\nBody\n',
    '40 Knowledge/LooseUntyped.md': 'Original untyped note content.\n',
    '00 Inbox/UntypedEditedDuringRename.md': 'Original inbox note.\n',
  };
  const env = createObsidianMock({ isDesktopApp: true, notices, initialFiles });
  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const plugin = new CapturePlugin(env.app, {});
  plugin.onload();

  // 1) Multi-course Session rejected before any write
  const multiFile = env.app.vault.getAbstractFileByPath('30 Areas/University/Sessions/MultiCourse.md');
  const multiBefore = env.state.contents.get(multiFile.path);
  const pfmBefore = env.state.processFrontMatterCalls.length;
  await assert.rejects(() => plugin.expand(multiFile), /multiple distinct valid course links/i);
  assert.equal(env.state.contents.get(multiFile.path), multiBefore);
  assert.equal(env.state.processFrontMatterCalls.length, pfmBefore);

  // Duplicate links pointing to the SAME valid course still succeed
  const dupSameFile = env.app.vault.getAbstractFileByPath('30 Areas/University/Sessions/DupSameCourse.md');
  await plugin.expand(dupSameFile);
  const dupSameFm = mockParseYaml(
    mockGetFrontMatterInfo(env.state.contents.get(dupSameFile.path)).frontmatter,
  );
  assert.equal(dupSameFm.course, '[[30 Areas/University/Courses/T4 - AI]]');
  assert.equal(dupSameFm.session_no, 2);

  // 2) Concurrent session_no mismatch inside processFrontMatter throws
  const raceSess = env.app.vault.getAbstractFileByPath('30 Areas/University/Sessions/RaceSessNo.md');
  const origPFM = env.app.fileManager.processFrontMatter;
  env.app.fileManager.processFrontMatter = async (f, fn) => {
    if (f.path === '30 Areas/University/Sessions/RaceSessNo.md') {
      const cur = env.state.contents.get(f.path);
      env.state.contents.set(f.path, cur.replace('session_no: 3', 'session_no: 99'));
    }
    return origPFM(f, fn);
  };
  await assert.rejects(() => plugin.expand(raceSess), /session number changed concurrently/i);
  assert.ok(env.state.contents.get(raceSess.path).includes('session_no: 99'));
  env.app.fileManager.processFrontMatter = origPFM;

  // 3) Protected path & live type revalidation inside vault.process()
  const origProcess = env.app.vault.process;
  env.state.pickedValue = 'knowledge';

  const moveSysProc = env.app.vault.getAbstractFileByPath('00 Inbox/MoveToSystemDuringProcess.md');
  env.app.vault.process = async (f, fn) => {
    if (f.path === '00 Inbox/MoveToSystemDuringProcess.md') {
      f._setPath('99 System/Sneaky.md');
      env.state.files.set(f.path, f);
      env.state.contents.set(f.path, env.state.contents.get('00 Inbox/MoveToSystemDuringProcess.md'));
    }
    return origProcess(f, fn);
  };
  await assert.rejects(() => plugin.expand(moveSysProc), /moved or became protected concurrently/i);
  assert.equal(env.state.renameCalls.length, 0);

  const moveDailyProc = env.app.vault.getAbstractFileByPath('00 Inbox/MoveToDailyDuringProcess.md');
  env.app.vault.process = async (f, fn) => {
    if (f.path === '00 Inbox/MoveToDailyDuringProcess.md') {
      f._setPath('10 Daily/2026-12-14.md');
      env.state.files.set(f.path, f);
      env.state.contents.set(f.path, env.state.contents.get('00 Inbox/MoveToDailyDuringProcess.md'));
    }
    return origProcess(f, fn);
  };
  await assert.rejects(() => plugin.expand(moveDailyProc), /moved or became protected concurrently/i);
  assert.equal(env.state.renameCalls.length, 0);

  const guideProc = env.app.vault.getAbstractFileByPath('00 Inbox/GuideDuringProcess.md');
  env.app.vault.process = async (f, fn) => {
    if (f.path === '00 Inbox/GuideDuringProcess.md') {
      env.state.contents.set(f.path, '---\ntype: guide\ndate: 2026-12-14\n---\nBody\n');
    }
    return origProcess(f, fn);
  };
  await assert.rejects(() => plugin.expand(guideProc), /protected type/i);
  assert.equal(env.state.renameCalls.length, 0);
  env.app.vault.process = origProcess;

  // 4) Protected path & live type revalidation immediately before renameFile()
  const origUnique = plugin.uniqueNotePath.bind(plugin);
  const renameCountBeforePreRename = env.state.renameCalls.length;

  const moveBeforeRename = env.app.vault.getAbstractFileByPath('00 Inbox/MoveBeforeRename.md');
  plugin.uniqueNotePath = async (...args) => {
    const res = await origUnique(...args);
    if (args[2] === '00 Inbox/MoveBeforeRename.md') {
      const content = env.state.contents.get(moveBeforeRename.path);
      moveBeforeRename._setPath('99 System/MovedLate.md');
      env.state.files.set(moveBeforeRename.path, moveBeforeRename);
      env.state.contents.set(moveBeforeRename.path, content);
    }
    return res;
  };
  await assert.rejects(() => plugin.expand(moveBeforeRename), /moved or became protected concurrently/i);
  assert.equal(env.state.renameCalls.length, renameCountBeforePreRename);

  const guideBeforeRename = env.app.vault.getAbstractFileByPath('00 Inbox/GuideBeforeRename.md');
  plugin.uniqueNotePath = async (...args) => {
    const res = await origUnique(...args);
    if (args[2] === '00 Inbox/GuideBeforeRename.md') {
      env.state.contents.set(
        guideBeforeRename.path,
        '---\ntype: guide\ndate: 2026-12-14\n---\nBody\n',
      );
    }
    return res;
  };
  await assert.rejects(() => plugin.expand(guideBeforeRename), /protected type/i);
  assert.equal(env.state.renameCalls.length, renameCountBeforePreRename);
  plugin.uniqueNotePath = origUnique;

  // 5) Failed-rename rollback on untyped note restores original content so retry moves cleanly
  const origRename = env.app.fileManager.renameFile;
  env.app.fileManager.renameFile = async () => {
    throw new Error('Disk locked');
  };
  env.state.pickedValue = 'source';
  const looseUntyped = env.app.vault.getAbstractFileByPath('40 Knowledge/LooseUntyped.md');
  await assert.rejects(() => plugin.expand(looseUntyped), /Disk locked/);
  assert.equal(looseUntyped.path, '40 Knowledge/LooseUntyped.md');
  assert.equal(env.state.contents.get('40 Knowledge/LooseUntyped.md'), 'Original untyped note content.\n');

  // Retrying after lock clears moves the untyped note cleanly to 50 Library/
  env.app.fileManager.renameFile = origRename;
  await plugin.expand(looseUntyped);
  assert.equal(looseUntyped.path, '50 Library/LooseUntyped.md');

  // 6) Failed-rename rollback skips restore if an intervening edit occurred after vault.process
  const editedDuringRename = env.app.vault.getAbstractFileByPath('00 Inbox/UntypedEditedDuringRename.md');
  env.app.fileManager.renameFile = async f => {
    env.state.contents.set(f.path, `${env.state.contents.get(f.path)}\nUser intervening edit!\n`);
    throw new Error('Disk locked');
  };
  env.state.pickedValue = 'knowledge';
  await assert.rejects(() => plugin.expand(editedDuringRename), /changed concurrently/i);
  assert.equal(
    env.state.contents.get('00 Inbox/UntypedEditedDuringRename.md').includes('User intervening edit!'),
    true,
  );
  env.app.fileManager.renameFile = origRename;
});

test('Live Auto-BiDi: bilingual glossary cohesion, stripNonProseTokens, analyzeLineDirection, viewport tail scan, nested lists, blockquotes, and cssclasses opt-out/opt-in', () => {
  const env = createObsidianMock({ isDesktopApp: false });
  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const {
    stripNonProseTokens,
    analyzeLineDirection,
    detectLineDirection,
    computeLineDirections,
    applyReadingAutoBidi,
  } = CapturePlugin;

  // 1) stripNonProseTokens cleans formatting noise, escaped task prefixes, double-backtick code, URLs, tags, punctuation, and emojis
  const noisy = '> - \\[ \\] **RUN** : ~~old~~ `inline` ``nested `code` `` https://example.org/path #exam 🔥 *ریشهٔ ترکیبی*؟';
  const cleaned = stripNonProseTokens(noisy);
  assert.equal(cleaned.includes('inline'), false);
  assert.equal(cleaned.includes('nested'), false);
  assert.equal(cleaned.includes('https'), false);
  assert.equal(cleaned.includes('exam'), false);
  assert.equal(cleaned.includes('**'), false);
  assert.equal(cleaned.includes('~~'), false);
  assert.equal(cleaned.includes('🔥'), false);
  assert.equal(cleaned.includes('؟'), false);
  assert.equal(cleaned.includes('RUN'), true);
  assert.equal(cleaned.includes('ریشهٔ'), true);
  assert.equal(cleaned.includes('ترکیبی'), true);

  // Neutral punctuation/digits/emojis alone -> null
  assert.equal(detectLineDirection('🔥 ۱۲۳ ۴۵۶ ،؛؟ — ***'), null);
  assert.equal(detectLineDirection('Hello؟'), 'ltr');

  // 2) analyzeLineDirection metadata structure
  const vanMeta = analyzeLineDirection('- [ ] **VAN** : to honour — *ریشه ترکیبی*');
  assert.equal(vanMeta.isListItem, true);
  assert.equal(vanMeta.explicitDir, null);
  assert.equal(vanMeta.rtlCount, 10);
  assert.equal(vanMeta.ltrCount, 11);
  assert.equal(vanMeta.baseDir, 'ltr');

  const runMeta = analyzeLineDirection('- [ ] **RUN** : bright — *ریشه ترکیبی*');
  assert.equal(runMeta.isListItem, true);
  assert.equal(runMeta.explicitDir, null);
  assert.equal(runMeta.rtlCount, 10);
  assert.equal(runMeta.ltrCount, 9);
  assert.equal(runMeta.baseDir, 'rtl');

  const lrmMeta = analyzeLineDirection('- [ ] \u200Eسلام دنیا');
  assert.equal(lrmMeta.isListItem, true);
  assert.equal(lrmMeta.explicitDir, 'ltr');
  assert.equal(lrmMeta.baseDir, 'ltr');
  assert.ok(lrmMeta.rtlCount > 0);

  const rlmMeta = analyzeLineDirection('- [ ] \u200FHello world');
  assert.equal(rlmMeta.isListItem, true);
  assert.equal(rlmMeta.explicitDir, 'rtl');
  assert.equal(rlmMeta.baseDir, 'rtl');
  assert.ok(rlmMeta.ltrCount > 0);

  // 3) Bilingual glossary list cohesion: ALL 10 entries resolve to 'rtl' with zero ping-pong
  const glossaryLines = [
    '- [ ] **RUN** : bright — *ریشه ترکیبی*',
    '- [ ] **SAR** : head or chief — *ریشه ترکیبی*',
    '- [ ] **SEM** : sign or mark — *ریشه ترکیبی*',
    '- [ ] **SRI** : light and glory — *ریشه ترکیبی*',
    '- [ ] **SUR** : to shine brightly — *ریشه ترکیبی*',
    '- [ ] **TAV** : power and strength — *ریشه ترکیبی*',
    '- [ ] **VAH** : good and noble — *ریشه ترکیبی*',
    '- [ ] **VAN** : to honour — *ریشه ترکیبی*',
    '- [ ] **HONER** : craft and skill — *ریشه ترکیبی*',
    '- [ ] **CHISA** : wise counsel — *ریشه ترکیبی*',
  ];
  assert.deepEqual(computeLineDirections(glossaryLines), new Array(10).fill('rtl'));

  // Same cohesion works with escaped checkboxes and optional single blank lines between items
  const looseGlossary = [
    '- \\[ \\] **RUN** : bright — *ریشه ترکیبی*',
    '',
    '- \\[x\\] **VAN** : to honour — *ریشه ترکیبی*',
    '',
    '- [ ] **HONER** : craft and skill — *ریشه ترکیبی*',
  ];
  assert.deepEqual(computeLineDirections(looseGlossary), ['rtl', null, 'rtl', null, 'rtl']);

  // Pure English item inside an RTL-dominant list stays 'ltr', and explicit LRM/RLM overrides ALWAYS win
  const mixedListWithOverrides = [
    '- [ ] **RUN** : bright — *ریشه ترکیبی*',
    '- [ ] **VAN** : to honour — *ریشه ترکیبی*',
    '- [ ] Pure English note with no Persian',
    '- [ ] \u200E**SUR** : override to LTR — *ریشه ترکیبی*',
    '',
    '',
    '- First pure English item',
    '- Second pure English item',
    '- Third pure English item',
    '- \u200FExplicit RTL override inside English list',
  ];
  assert.deepEqual(computeLineDirections(mixedListWithOverrides), [
    'rtl',
    'rtl',
    'ltr',
    'ltr',
    null,
    null,
    'ltr',
    'ltr',
    'ltr',
    'rtl',
  ]);

  // 4) Strict block boundaries: frontmatter, fences, math, headings, HR, tables, callouts, and non-indented paragraphs
  const boundedDoc = [
    '---',
    'type: knowledge',
    '---',
    '- آیتم اول فارسی',
    '- آیتم دوم فارسی',
    '## بخش جدید',
    '- [ ] **VAN** : to honour — *ریشه ترکیبی*',
    '---',
    '```markdown',
    '- فارسی داخل کد',
    '```',
    '$$',
    '- فارسی داخل ریاضی',
    '$$',
    'پاراگراف عادی فارسی',
    '- [ ] **HONER** : craft and skill — *ریشه ترکیبی*',
    '- Pure English sibling',
  ];
  assert.deepEqual(computeLineDirections(boundedDoc), [
    null,
    null,
    null,
    'rtl',
    'rtl',
    'rtl',
    'ltr', // isolated after heading -> VAN standalone is LTR
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    'rtl',
    'ltr', // isolated after normal paragraph -> HONER standalone is LTR
    'ltr',
  ]);

  // 5) Long Persian sentence containing long English technical phrase -> 'rtl'
  const mixedSentence = 'در این سیستم از Bidirectional Text Resolution Algorithm استفاده می‌شود';
  assert.equal(detectLineDirection(mixedSentence), 'rtl');

  // 6) CM6 ViewPlugin: viewport-boundary list cohesion + cssclasses (.ivium-ltr / .ivium-rtl) + live mode toggle
  function makeMockDoc(lines) {
    const entries = [];
    let pos = 0;
    for (const text of lines) {
      entries.push({ from: pos, to: pos + text.length, text });
      pos += text.length + 1;
    }
    return {
      lines: lines.length,
      length: Math.max(0, pos - 1),
      line: n => ({ number: n, ...entries[n - 1] }),
      lineAt: p => {
        for (let i = 0; i < entries.length; i++) {
          if (p <= entries[i].to || i === entries.length - 1) {
            return { number: i + 1, ...entries[i] };
          }
        }
        return { number: 1, from: 0, to: 0, text: '' };
      },
    };
  }
  class MockRangeSetBuilder {
    constructor() { this.items = []; }
    add(from, to, val) { this.items.push({ from, to, val }); }
    finish() { return this.items; }
  }
  function makeMockDomNode(tagName, { classes = [], attrs = {}, children = [], text = null } = {}) {
    const clsSet = new Set(classes);
    const node = {
      nodeType: 1,
      tagName: tagName.toUpperCase(),
      attrs: { ...attrs },
      childNodes: [],
      parentElement: null,
      parentNode: null,
      classList: {
        add: c => clsSet.add(c),
        remove: c => clsSet.delete(c),
        contains: c => clsSet.has(c),
      },
      getAttribute: k => (Object.hasOwn(node.attrs, k) ? node.attrs[k] : null),
      setAttribute: (k, v) => { node.attrs[k] = String(v); },
      removeAttribute: k => { delete node.attrs[k]; },
      matches: sel => sel.split(',').some(s => {
        const t = s.trim();
        return t.startsWith('.') ? clsSet.has(t.slice(1)) : node.tagName.toLowerCase() === t.toLowerCase();
      }),
      closest: sel => {
        for (let cur = node; cur; cur = cur.parentElement) {
          if (cur.matches(sel)) return cur;
        }
        return null;
      },
      querySelectorAll: sel => {
        const out = [];
        const walk = cur => {
          for (const ch of cur.childNodes) {
            if (ch.nodeType === 1) {
              if (ch.matches(sel)) out.push(ch);
              walk(ch);
            }
          }
        };
        walk(node);
        return out;
      },
      get textContent() {
        return node.childNodes.map(c => (c.nodeType === 3 ? c.nodeValue : c.textContent)).join('');
      },
    };
    const kids = text !== null ? [{ nodeType: 3, nodeValue: text }] : children;
    for (const ch of kids) {
      ch.parentElement = node;
      ch.parentNode = node;
      node.childNodes.push(ch);
    }
    return node;
  }

  const plugin = new CapturePlugin(env.app, {});
  const originalLoad = Module._load;
  Module._load = function patched(req, parent, isMain) {
    if (req === '@codemirror/view') {
      return {
        Decoration: { none: [], line: spec => spec },
        ViewPlugin: { fromClass: (cls, opts) => ({ cls, opts }) },
      };
    }
    if (req === '@codemirror/state') return { RangeSetBuilder: MockRangeSetBuilder };
    return originalLoad.call(this, req, parent, isMain);
  };
  try {
    plugin.onload();
  } finally {
    Module._load = originalLoad;
  }
  const ViewPluginClass = plugin._editorExtensions[0].cls;

  // Viewport ends on line 4 of a 10-line list: first 4 lines look LTR-majority if truncated,
  // but lines 5..10 make the full list RTL-dominant!
  const boundaryLines = [
    '- [ ] **VAN** : to honour — *ریشه ترکیبی*',
    '- [ ] **HONER** : craft and skill — *ریشه ترکیبی*',
    '- [ ] Pure English one',
    '- [ ] Pure English two',
    '',
    '- مورد فارسی پنجم',
    '  ادامهٔ تورفته‌ی مورد پنجم',
    '- مورد فارسی ششم',
    '- مورد فارسی هفتم',
    '- مورد فارسی هشتم',
    '- مورد فارسی نهم',
    '- مورد فارسی دهم',
  ];
  const boundaryDoc = makeMockDoc(boundaryLines);
  const boundaryView = {
    state: { doc: boundaryDoc },
    visibleRanges: [{ from: boundaryDoc.line(1).from, to: boundaryDoc.line(4).to }],
    dom: makeMockDomNode('div', { classes: ['cm-editor'] }),
  };
  const boundaryVp = new ViewPluginClass(boundaryView);
  assert.deepEqual(
    boundaryVp.decorations.map(d => d.val.attributes.dir),
    ['rtl', 'rtl', 'ltr', 'ltr'],
  );

  // Live Preview .ivium-ltr returns empty decorations even on Persian lines + RLM prefix
  const cssModeLines = [
    '---',
    'type: knowledge',
    '---',
    'Pure English line',
    '\u200ELRM English line',
    '\u200FRLM English line',
    'متن فارسی',
    '```js',
    'const x = 1;',
    '```',
    '$$',
    'x^2 + 1',
    '$$',
    '---',
    '| Col | ستون |',
    '> [!note] Callout',
    '- List item English',
  ];
  const cssModeDoc = makeMockDoc(cssModeLines);
  const modeRoot = makeMockDomNode('div', { classes: ['ivium-ltr'] });
  const modeChild = makeMockDomNode('div', { classes: ['cm-editor'] });
  modeChild.parentElement = modeRoot;
  modeRoot.childNodes.push(modeChild);
  const modeView = {
    state: { doc: cssModeDoc },
    visibleRanges: [{ from: 0, to: cssModeDoc.length }],
    dom: modeChild,
  };
  const modeVp = new ViewPluginClass(modeView);
  assert.deepEqual(modeVp.decorations, []);

  // Switching cssclasses from .ivium-ltr to .ivium-rtl rebuilds and forces non-technical lines to 'rtl' while respecting LRM
  modeRoot.classList.remove('ivium-ltr');
  modeRoot.classList.add('ivium-rtl');
  modeVp.update({ docChanged: false, viewportChanged: false, view: modeView });
  const byLine = new Map(modeVp.decorations.map(d => [cssModeDoc.lineAt(d.from).number, d.val.attributes.dir]));
  assert.equal(byLine.get(1), undefined); // frontmatter ---
  assert.equal(byLine.get(2), undefined); // frontmatter key
  assert.equal(byLine.get(3), undefined); // frontmatter ---
  assert.equal(byLine.get(4), 'rtl');     // Pure English line forced rtl
  assert.equal(byLine.get(5), 'ltr');     // Explicit LRM respected
  assert.equal(byLine.get(6), 'rtl');     // Explicit RLM
  assert.equal(byLine.get(7), 'rtl');     // Persian
  assert.equal(byLine.get(8), undefined); // fence open
  assert.equal(byLine.get(9), undefined); // code line
  assert.equal(byLine.get(10), undefined);// fence close
  assert.equal(byLine.get(11), undefined);// math open
  assert.equal(byLine.get(12), undefined);// math body
  assert.equal(byLine.get(13), undefined);// math close
  assert.equal(byLine.get(14), undefined);// HR
  assert.equal(byLine.get(15), undefined);// table
  assert.equal(byLine.get(16), undefined);// callout header
  assert.equal(byLine.get(17), 'rtl');    // English list item forced rtl

  // 7) Reading View: <ul>/<ol>/<blockquote> containers, nested sublist independence, loose list <p>, overrides, and .ivium-ltr/.ivium-rtl
  const glossaryUl = makeMockDomNode('ul', {
    children: [
      makeMockDomNode('li', { text: 'RUN : bright — ریشه ترکیبی' }),
      makeMockDomNode('li', { text: 'VAN : to honour — ریشه ترکیبی' }),
      makeMockDomNode('li', { text: 'Pure English item' }),
      makeMockDomNode('li', { text: '\u200EHONER : craft and skill — ریشه ترکیبی' }),
    ],
  });
  const looseVanP = makeMockDomNode('p', { text: 'VAN : to honour — ریشه ترکیبی' });
  const looseOl = makeMockDomNode('ol', {
    children: [
      makeMockDomNode('li', { children: [makeMockDomNode('p', { text: 'RUN : bright — ریشه ترکیبی' })] }),
      makeMockDomNode('li', { children: [looseVanP] }),
    ],
  });
  // English outer <ul> containing Persian nested <ul>: inner list must NOT pollute outer list vote!
  const innerFaUl = makeMockDomNode('ul', {
    children: [
      makeMockDomNode('li', { text: 'مورد اول فارسی' }),
      makeMockDomNode('li', { text: 'مورد دوم فارسی' }),
      makeMockDomNode('li', { text: 'مورد سوم فارسی' }),
    ],
  });
  const outerEnLiWithFaSub = makeMockDomNode('li', {
    children: [{ nodeType: 3, nodeValue: 'English parent item' }, innerFaUl],
  });
  const outerEnUl = makeMockDomNode('ul', {
    children: [
      outerEnLiWithFaSub,
      makeMockDomNode('li', { text: 'Second English sibling' }),
      makeMockDomNode('li', { text: '\u200FExplicit RTL inside LTR list' }),
    ],
  });
  // Persian outer <ul> containing English nested <ul>
  const innerEnUl = makeMockDomNode('ul', {
    children: [
      makeMockDomNode('li', { text: 'Nested English 1' }),
      makeMockDomNode('li', { text: 'Nested English 2' }),
    ],
  });
  const outerFaUl = makeMockDomNode('ul', {
    children: [
      makeMockDomNode('li', {
        children: [{ nodeType: 3, nodeValue: 'والد فارسی' }, innerEnUl],
      }),
    ],
  });
  // Blockquotes (including nested English quote inside Persian quote)
  const innerEnBq = makeMockDomNode('blockquote', {
    children: [makeMockDomNode('p', { text: 'Nested English quote' })],
  });
  const outerFaBq = makeMockDomNode('blockquote', {
    children: [makeMockDomNode('p', { text: mixedSentence }), innerEnBq],
  });
  const pureEnBq = makeMockDomNode('blockquote', {
    children: [makeMockDomNode('p', { text: 'Pure English blockquote' })],
  });
  const readingRoot = makeMockDomNode('div', {
    children: [glossaryUl, looseOl, outerEnUl, outerFaUl, outerFaBq, pureEnBq],
  });
  applyReadingAutoBidi(readingRoot);

  assert.equal(glossaryUl.attrs.dir, 'rtl');
  assert.equal(glossaryUl.classList.contains('ivium-bidi-rtl'), true);
  assert.equal(glossaryUl.classList.contains('ivium-bidi-ltr'), false);
  assert.deepEqual(glossaryUl.childNodes.map(li => li.attrs.dir), ['rtl', 'rtl', 'ltr', 'ltr']);

  assert.equal(looseOl.attrs.dir, 'rtl');
  assert.equal(looseVanP.attrs.dir, 'rtl');

  assert.equal(outerEnUl.attrs.dir, 'ltr');
  assert.equal(outerEnUl.classList.contains('ivium-bidi-ltr'), true);
  assert.equal(outerEnLiWithFaSub.attrs.dir, 'ltr');
  assert.equal(outerEnUl.childNodes[2].attrs.dir, 'rtl'); // explicit RLM
  assert.equal(innerFaUl.attrs.dir, 'rtl');
  assert.deepEqual(innerFaUl.childNodes.map(li => li.attrs.dir), ['rtl', 'rtl', 'rtl']);

  assert.equal(outerFaUl.attrs.dir, 'rtl');
  assert.equal(innerEnUl.attrs.dir, 'ltr');
  assert.deepEqual(innerEnUl.childNodes.map(li => li.attrs.dir), ['ltr', 'ltr']);

  assert.equal(outerFaBq.attrs.dir, 'rtl');
  assert.equal(outerFaBq.classList.contains('ivium-bidi-rtl'), true);
  assert.equal(innerEnBq.attrs.dir, 'ltr');
  assert.equal(pureEnBq.attrs.dir, 'ltr');

  // Reading View .ivium-ltr clears injected directions and does not re-inject dir="rtl"
  const ltrContainer = makeMockDomNode('div', { classes: ['ivium-ltr'], children: [readingRoot] });
  readingRoot.parentElement = ltrContainer;
  applyReadingAutoBidi(readingRoot);
  assert.equal(glossaryUl.attrs.dir, undefined);
  assert.equal(glossaryUl.classList.contains('ivium-bidi-rtl'), false);
  assert.equal(outerFaBq.attrs.dir, undefined);

  // Reading View .ivium-rtl forces English containers/prose to 'rtl', respects LRM, and skips technical nodes
  const rtlP = makeMockDomNode('p', { text: 'English paragraph' });
  const rtlLrmP = makeMockDomNode('p', { text: '\u200ELRM English paragraph' });
  const rtlCode = makeMockDomNode('pre', { children: [makeMockDomNode('code', { text: 'const a = 1;' })] });
  const rtlTableP = makeMockDomNode('table', { children: [makeMockDomNode('p', { text: 'Cell' })] });
  const rtlEnOl = makeMockDomNode('ol', {
    children: [makeMockDomNode('li', { text: 'English item' })],
  });
  const rtlContainer = makeMockDomNode('div', {
    classes: ['ivium-rtl'],
    children: [rtlP, rtlLrmP, rtlCode, rtlTableP, rtlEnOl],
  });
  applyReadingAutoBidi(rtlContainer);
  assert.equal(rtlP.attrs.dir, 'rtl');
  assert.equal(rtlLrmP.attrs.dir, 'ltr');
  assert.equal(rtlCode.attrs.dir, undefined);
  assert.equal(rtlTableP.childNodes[0].attrs.dir, undefined);
  assert.equal(rtlEnOl.attrs.dir, 'rtl');
  assert.equal(rtlEnOl.childNodes[0].attrs.dir, 'rtl');

  // 8) CSS sanity check: ivium-rtl.css has balanced braces and contains expected selectors
  const cssPath = path.join(REPO_ROOT, 'obsivium', '.obsidian', 'snippets', 'ivium-rtl.css');
  const css = fs.readFileSync(cssPath, 'utf8');
  let braceDepth = 0;
  for (const ch of css) {
    if (ch === '{') braceDepth++;
    else if (ch === '}') braceDepth--;
    assert.ok(braceDepth >= 0, 'Unmatched closing brace in ivium-rtl.css');
  }
  assert.equal(braceDepth, 0, 'Unclosed brace in ivium-rtl.css');
  assert.ok(css.includes('.HyperMD-list-line.ivium-bidi-rtl'));
  assert.ok(css.includes('.HyperMD-quote.ivium-bidi-rtl'));
  assert.ok(css.includes(':is(ul, ol).ivium-bidi-rtl'));
  assert.ok(css.includes('blockquote.ivium-bidi-rtl'));
  assert.ok(css.includes('.ivium-rtl'));
  assert.ok(css.includes('.ivium-ltr'));
  assert.ok(css.includes('@media (max-width: 600px)'));
});

function sha256Hex(text) {
  return crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
}

function makeTriageTempEnv() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'obsivium-triage-'));
  const vaultDir = path.join(tmpRoot, 'obsivium');
  const triageDir = path.join(tmpRoot, '_triage');
  fs.mkdirSync(vaultDir, { recursive: true });
  fs.mkdirSync(triageDir, { recursive: true });
  return {
    tmpRoot,
    vaultDir,
    triageDir,
    planPath: path.join(triageDir, 'triage_plan.json'),
    cleanup: () => fs.rmSync(tmpRoot, { recursive: true, force: true }),
  };
}

test('Apply Triage Plan: BOM JSON, CRLF raw-byte SHA-256, ZWNJ sanitization, move/move_link/defer, frontmatter merge, untouched body/H1, and report/archive', async () => {
  const tmp = makeTriageTempEnv();
  try {
    const moveBody = '# C# و الگوریتم‌های مرتب‌سازی\r\n\r\nمتن بدنه با نیم‌فاصله و CRLF.\r\nسطر دوم.\r\n';
    const moveContent =
      '---\r\n' +
      'type: knowledge\r\n' +
      'date: 2026-12-01\r\n' +
      'date_shamsi: "1405-09-10"\r\n' +
      'triage_status: deferred\r\n' +
      'related: "[[Topic A]]"\r\n' +
      'tags: "#exam"\r\n' +
      'aliases: "Old Alias"\r\n' +
      '---\r\n' +
      moveBody;

    const moveLinkBody = '# Linked Note\r\n\r\nBody stays exact.\r\n';
    const moveLinkContent =
      '---\r\n' +
      'type: source\r\n' +
      'date: ""\r\n' +
      'date_shamsi:\r\n' +
      'related:\r\n' +
      '  - "[[40 Knowledge/Topic A]]"\r\n' +
      'tags:\r\n' +
      '  - idea\r\n' +
      'aliases:\r\n' +
      '  - "Keep Me"\r\n' +
      '---\r\n' +
      moveLinkBody;

    const deferBody = '# Needs Clarification\r\n\r\nKeep in inbox.\r\n';
    const deferContent =
      '---\r\n' +
      'type: knowledge\r\n' +
      'date: 2026-12-05\r\n' +
      'date_shamsi: "1405-09-14"\r\n' +
      'aliases: []\r\n' +
      'related: []\r\n' +
      '---\r\n' +
      deferBody;

    const crlfMismatchContent = '---\r\ntype: knowledge\r\n---\r\n# CRLF Note\r\n\r\nLine.\r\n';
    const lfOnlyHash = sha256Hex(crlfMismatchContent.replace(/\r\n/g, '\n'));

    const reservedContent = '---\r\ntype: knowledge\r\n---\r\n# CON\r\n\r\nReserved name.\r\n';

    const initialFiles = {
      '40 Knowledge/Topic A.md': '---\ntype: topic\n---\n# Topic A\n',
      '00 Inbox/move-note.md': moveContent,
      '00 Inbox/link-note.md': moveLinkContent,
      '00 Inbox/defer-note.md': deferContent,
      '00 Inbox/mismatch-note.md': crlfMismatchContent,
      '00 Inbox/reserved-note.md': reservedContent,
    };

    const notices = [];
    const env = createObsidianMock({
      isDesktopApp: true,
      vaultBasePath: tmp.vaultDir,
      notices,
      alwaysUpdateLinks: true,
      initialFiles,
    });
    const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
    const plugin = new CapturePlugin(env.app, {});
    plugin.onload();

    const plan = {
      version: 1,
      operations: [
        {
          id: 'op-move',
          action: 'move',
          source: '00 Inbox\\move-note.md',
          target: '40 Knowledge\\C#: الگوریتم‌های مرتب‌سازی.md',
          source_sha256: sha256Hex(moveContent).toUpperCase(),
          frontmatter: {
            date: '2099-01-01',
            date_shamsi: '1477-10-12',
            related: ['[[40 Knowledge/Topic A]]', '[[Topic B]]'],
            tags: ['exam', '#important'],
            aliases: ['old alias', 'جست‌وجو'],
          },
        },
        {
          id: 'op-move-link',
          action: 'move_link',
          source: '00 Inbox/link-note.md',
          target: '50 Library/Linked Note.md',
          source_sha256: sha256Hex(moveLinkContent),
          frontmatter: {
            date: '2026-12-23',
            date_shamsi: '1405-10-02',
            related: ['[[Topic C]]'],
            tags: ['IDEA'],
            aliases: ['Keep Me', 'New Alias'],
          },
        },
        {
          id: 'op-defer',
          action: 'defer',
          source: '00 Inbox/defer-note.md',
          source_sha256: sha256Hex(deferContent),
          frontmatter: {
            tags: ['question'],
          },
        },
        {
          id: 'op-crlf-mismatch',
          action: 'move',
          source: '00 Inbox/mismatch-note.md',
          target: '40 Knowledge/Should Not Move.md',
          source_sha256: lfOnlyHash,
        },
        {
          id: 'op-reserved',
          action: 'move',
          source: '00 Inbox/reserved-note.md',
          target: '40 Knowledge/CON.md',
          source_sha256: sha256Hex(reservedContent),
        },
      ],
    };

    // Write plan with UTF-8 BOM prefix
    fs.writeFileSync(tmp.planPath, '\uFEFF' + JSON.stringify(plan, null, 2), 'utf8');

    const report = await plugin.applyTriagePlan();
    assert.ok(report);
    assert.equal(report.plan_archived, true);
    assert.deepEqual(report.summary, { total: 5, applied: 4, skipped: 1, failed: 0 });
    assert.equal(notices.at(-1).message, 'Applied: 4 | Skipped: 1 | Failed: 0');

    // 1) move: sanitized filename preserves ZWNJ and converts C# -> C Sharp; body & # H1 untouched
    const movedPath = '40 Knowledge/C Sharp الگوریتم‌های مرتب‌سازی.md';
    assert.equal(env.app.vault.getAbstractFileByPath('00 Inbox/move-note.md'), null);
    assert.ok(env.app.vault.getAbstractFileByPath(movedPath));
    const movedRaw = env.state.contents.get(movedPath);
    const movedInfo = mockGetFrontMatterInfo(movedRaw);
    const movedFm = mockParseYaml(movedInfo.frontmatter);
    assert.equal(movedRaw.slice(movedInfo.contentStart), moveBody);
    assert.equal(movedFm.date, '2026-12-01');
    assert.equal(movedFm.date_shamsi, '1405-09-10');
    assert.equal(Object.hasOwn(movedFm, 'triage_status'), false);
    assert.deepEqual(movedFm.related, ['[[Topic A]]', '[[Topic B]]']);
    assert.deepEqual(movedFm.tags, ['exam', 'important']);
    assert.deepEqual(movedFm.aliases, ['Old Alias', 'جست‌وجو']);

    // 2) move_link: empty date/date_shamsi populated; lists coerced/merged/deduped; body untouched
    const linkedPath = '50 Library/Linked Note.md';
    assert.equal(env.app.vault.getAbstractFileByPath('00 Inbox/link-note.md'), null);
    assert.ok(env.app.vault.getAbstractFileByPath(linkedPath));
    const linkedRaw = env.state.contents.get(linkedPath);
    const linkedInfo = mockGetFrontMatterInfo(linkedRaw);
    const linkedFm = mockParseYaml(linkedInfo.frontmatter);
    assert.equal(linkedRaw.slice(linkedInfo.contentStart), moveLinkBody);
    assert.equal(linkedFm.date, '2026-12-23');
    assert.equal(linkedFm.date_shamsi, '1405-10-02');
    assert.deepEqual(linkedFm.related, ['[[40 Knowledge/Topic A]]', '[[Topic C]]']);
    assert.deepEqual(linkedFm.tags, ['idea']);
    assert.deepEqual(linkedFm.aliases, ['Keep Me', 'New Alias']);

    // 3) defer: stays in 00 Inbox/, sets triage_status: deferred, body untouched
    assert.ok(env.app.vault.getAbstractFileByPath('00 Inbox/defer-note.md'));
    const deferRaw = env.state.contents.get('00 Inbox/defer-note.md');
    const deferInfo = mockGetFrontMatterInfo(deferRaw);
    const deferFm = mockParseYaml(deferInfo.frontmatter);
    assert.equal(deferRaw.slice(deferInfo.contentStart), deferBody);
    assert.equal(deferFm.triage_status, 'deferred');
    assert.deepEqual(deferFm.tags, ['question']);

    // 4) CRLF raw-byte mismatch skipped cleanly (LF-only hash rejected)
    assert.ok(env.app.vault.getAbstractFileByPath('00 Inbox/mismatch-note.md'));
    assert.equal(env.app.vault.getAbstractFileByPath('40 Knowledge/Should Not Move.md'), null);
    const byId = new Map(report.operations.map(o => [o.id, o]));
    assert.equal(byId.get('op-crlf-mismatch').status, 'skipped');
    assert.equal(byId.get('op-crlf-mismatch').reason, 'sha256_mismatch');

    // 5) Windows reserved name CON sanitized to _CON
    assert.ok(env.app.vault.getAbstractFileByPath('40 Knowledge/_CON.md'));
    assert.equal(byId.get('op-reserved').target, '40 Knowledge/_CON.md');
    assert.equal(byId.get('op-reserved').status, 'applied');

    // Plan archived & report written as UTF-8 with NO BOM
    assert.equal(fs.existsSync(tmp.planPath), false);
    const triageEntries = fs.readdirSync(tmp.triageDir);
    const archivedFiles = triageEntries.filter(n => /^triage_plan_applied_\d{8}-\d{6}\.json$/.test(n));
    const reportFiles = triageEntries.filter(n => /^triage_report_\d{8}-\d{6}\.json$/.test(n));
    assert.equal(archivedFiles.length, 1);
    assert.equal(reportFiles.length, 1);
    const reportBytes = fs.readFileSync(path.join(tmp.triageDir, reportFiles[0]));
    assert.equal(
      reportBytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])),
      false,
      'Audit report must not include UTF-8 BOM',
    );
    const diskReport = JSON.parse(reportBytes.toString('utf8'));
    assert.equal(diskReport.plan_archived, true);
    assert.equal(diskReport.operations.length, 5);
    for (const opResult of diskReport.operations) {
      for (const key of ['id', 'action', 'source', 'target', 'status', 'reason']) {
        assert.equal(Object.hasOwn(opResult, key), true, `Missing report key ${key}`);
      }
    }
  } finally {
    tmp.cleanup();
  }
});

test('Apply Triage Plan: hard rejections keep plan unarchived (applied === 0) and never create folders, delete, or overwrite', async () => {
  const tmp = makeTriageTempEnv();
  try {
    const sample = '---\ntype: knowledge\n---\n# Sample\n\nBody.\n';
    const sampleHash = sha256Hex(sample);
    const existingTarget = '---\ntype: knowledge\n---\n# Existing\n\nOriginal.\n';

    const initialFiles = {
      '00 Inbox/valid.md': sample,
      '40 Knowledge/Outside.md': sample,
      '40 Knowledge/Existing.md': existingTarget,
      '00 Home.md': '# Home\n',
      '99 System/Ref.md': '# Ref\n',
      '.obsidian/app.md': '# Obs\n',
      '.stfolder/marker.md': '# ST\n',
      '.git/HEAD.md': '# Git\n',
      '.trash/old.md': '# Trash\n',
    };

    const notices = [];
    const env = createObsidianMock({
      isDesktopApp: true,
      vaultBasePath: tmp.vaultDir,
      notices,
      alwaysUpdateLinks: true,
      initialFiles,
    });
    const createdFolders = [];
    env.app.vault.createFolder = async p => {
      createdFolders.push(p);
      env.state.folders.add(p);
    };

    const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
    const plugin = new CapturePlugin(env.app, {});
    plugin.onload();

    const plan = {
      version: 1,
      operations: [
        { id: 'r-delete', action: 'delete', source: '00 Inbox/valid.md', source_sha256: sampleHash },
        { id: 'r-merge', action: 'merge', source: '00 Inbox/valid.md', target: '40 Knowledge/Existing.md', source_sha256: sampleHash },
        { id: 'r-unknown', action: 'copy', source: '00 Inbox/valid.md', target: '40 Knowledge/Copy.md', source_sha256: sampleHash },
        { id: 'r-src-outside', action: 'move', source: '40 Knowledge/Outside.md', target: '50 Library/Outside.md', source_sha256: sampleHash },
        { id: 'r-tgt-inbox', action: 'move', source: '00 Inbox/valid.md', target: '00 inbox/Still In Inbox.md', source_sha256: sampleHash },
        { id: 'r-src-trav', action: 'move', source: '00 Inbox/../40 Knowledge/Outside.md', target: '50 Library/X.md', source_sha256: sampleHash },
        { id: 'r-tgt-trav', action: 'move', source: '00 Inbox/valid.md', target: '40 Knowledge/../00 Inbox/Esc.md', source_sha256: sampleHash },
        { id: 'r-abs-posix', action: 'move', source: '00 Inbox/valid.md', target: '/etc/evil.md', source_sha256: sampleHash },
        { id: 'r-drive', action: 'move', source: '00 Inbox/valid.md', target: 'C:/temp/evil.md', source_sha256: sampleHash },
        { id: 'r-non-md', action: 'move', source: '00 Inbox/valid.md', target: '40 Knowledge/note.txt', source_sha256: sampleHash },
        { id: 'r-prot-home-src', action: 'defer', source: '00 Home.md', source_sha256: sha256Hex('# Home\n') },
        { id: 'r-prot-sys-src', action: 'defer', source: '99 System/Ref.md', source_sha256: sha256Hex('# Ref\n') },
        { id: 'r-prot-obs-src', action: 'defer', source: '.obsidian/app.md', source_sha256: sha256Hex('# Obs\n') },
        { id: 'r-prot-st-src', action: 'defer', source: '.stfolder/marker.md', source_sha256: sha256Hex('# ST\n') },
        { id: 'r-prot-git-src', action: 'defer', source: '.git/HEAD.md', source_sha256: sha256Hex('# Git\n') },
        { id: 'r-prot-trash-src', action: 'defer', source: '.trash/old.md', source_sha256: sha256Hex('# Trash\n') },
        { id: 'r-prot-home-tgt', action: 'move', source: '00 Inbox/valid.md', target: '00 Home.md', source_sha256: sampleHash },
        { id: 'r-prot-sys-tgt', action: 'move', source: '00 Inbox/valid.md', target: '99 System/New.md', source_sha256: sampleHash },
        { id: 'r-prot-obs-tgt', action: 'move', source: '00 Inbox/valid.md', target: '.obsidian/New.md', source_sha256: sampleHash },
        { id: 'r-prot-st-tgt', action: 'move', source: '00 Inbox/valid.md', target: '.stfolder/New.md', source_sha256: sampleHash },
        { id: 'r-prot-git-tgt', action: 'move', source: '00 Inbox/valid.md', target: '.git/New.md', source_sha256: sampleHash },
        { id: 'r-prot-trash-tgt', action: 'move', source: '00 Inbox/valid.md', target: '.trash/New.md', source_sha256: sampleHash },
        { id: 'r-missing-dir', action: 'move', source: '00 Inbox/valid.md', target: '40 Knowledge/Subdir/Note.md', source_sha256: sampleHash },
        { id: 'r-collision', action: 'move', source: '00 Inbox/valid.md', target: '40 Knowledge/existing.md', source_sha256: sampleHash },
        { id: 'r-bad-sha', action: 'defer', source: '00 Inbox/valid.md', source_sha256: 'not-a-sha' },
      ],
    };
    fs.writeFileSync(tmp.planPath, JSON.stringify(plan, null, 2), 'utf8');

    const report = await plugin.applyTriagePlan();
    assert.ok(report);
    assert.equal(report.plan_archived, false);
    assert.deepEqual(report.summary, {
      total: plan.operations.length,
      applied: 0,
      skipped: plan.operations.length,
      failed: 0,
    });
    assert.equal(notices.at(-1).message, `Applied: 0 | Skipped: ${plan.operations.length} | Failed: 0`);

    // Plan stays in place when applied === 0; no archive file created
    assert.equal(fs.existsSync(tmp.planPath), true);
    const triageEntries = fs.readdirSync(tmp.triageDir);
    assert.equal(triageEntries.some(n => n.startsWith('triage_plan_applied_')), false);
    assert.equal(triageEntries.filter(n => n.startsWith('triage_report_')).length, 1);

    // Zero folders created, zero files moved/deleted/overwritten
    assert.deepEqual(createdFolders, []);
    assert.equal(env.state.renameCalls.length, 0);
    assert.equal(env.state.processFrontMatterCalls.length, 0);
    assert.equal(env.state.contents.get('00 Inbox/valid.md'), sample);
    assert.equal(env.state.contents.get('40 Knowledge/Existing.md'), existingTarget);

    const byId = new Map(report.operations.map(o => [o.id, o]));
    assert.equal(byId.get('r-delete').reason, 'unsupported_action');
    assert.equal(byId.get('r-merge').reason, 'unsupported_action');
    assert.equal(byId.get('r-unknown').reason, 'unsupported_action');
    assert.equal(byId.get('r-src-outside').reason, 'source_outside_inbox');
    assert.equal(byId.get('r-tgt-inbox').reason, 'target_inside_inbox');
    assert.equal(byId.get('r-src-trav').reason, 'path_traversal');
    assert.equal(byId.get('r-tgt-trav').reason, 'path_traversal');
    assert.equal(byId.get('r-abs-posix').reason, 'invalid_path');
    assert.equal(byId.get('r-drive').reason, 'invalid_path');
    assert.equal(byId.get('r-non-md').reason, 'not_markdown');
    for (const id of [
      'r-prot-home-src', 'r-prot-sys-src', 'r-prot-obs-src', 'r-prot-st-src', 'r-prot-git-src', 'r-prot-trash-src',
      'r-prot-home-tgt', 'r-prot-sys-tgt', 'r-prot-obs-tgt', 'r-prot-st-tgt', 'r-prot-git-tgt', 'r-prot-trash-tgt',
    ]) {
      assert.equal(byId.get(id).reason, 'protected_path', `Expected protected_path for ${id}`);
    }
    assert.equal(byId.get('r-missing-dir').reason, 'missing_target_folder');
    assert.equal(byId.get('r-collision').reason, 'target_exists');
    assert.equal(byId.get('r-bad-sha').reason, 'invalid_sha256');
  } finally {
    tmp.cleanup();
  }
});

test('Apply Triage Plan: global aborts, mutex lock, and failed_after_frontmatter', async () => {
  const tmp = makeTriageTempEnv();
  try {
    const noteContent = '---\ntype: knowledge\n---\n# Move Fail\n\nBody.\n';
    const noteHash = sha256Hex(noteContent);
    const validPlan = {
      version: 1,
      operations: [
        {
          id: 'op-1',
          action: 'move',
          source: '00 Inbox/fail.md',
          target: '40 Knowledge/Fail.md',
          source_sha256: noteHash,
          frontmatter: { aliases: ['Patched'] },
        },
      ],
    };
    fs.writeFileSync(tmp.planPath, JSON.stringify(validPlan), 'utf8');

    // 1) alwaysUpdateLinks === false via vault.getConfig aborts without archiving or writing report
    const notices1 = [];
    const envGetConfigFalse = createObsidianMock({
      isDesktopApp: true,
      vaultBasePath: tmp.vaultDir,
      notices: notices1,
      alwaysUpdateLinks: false,
      exposeGetConfig: true,
      initialFiles: { '00 Inbox/fail.md': noteContent },
    });
    const { Exported: Plugin1 } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: envGetConfigFalse.obsidian });
    const plugin1 = new Plugin1(envGetConfigFalse.app, {});
    plugin1.onload();
    assert.equal(await plugin1.applyTriagePlan(), null);
    assert.match(notices1.at(-1).message, /alwaysUpdateLinks/);
    assert.equal(fs.existsSync(tmp.planPath), true);
    assert.equal(fs.readdirSync(tmp.triageDir).some(n => n.startsWith('triage_report_')), false);

    // 2) alwaysUpdateLinks === false via vault.config fallback also aborts cleanly
    const notices2 = [];
    const envConfigFalse = createObsidianMock({
      isDesktopApp: true,
      vaultBasePath: tmp.vaultDir,
      notices: notices2,
      alwaysUpdateLinks: false,
      exposeGetConfig: false,
      initialFiles: { '00 Inbox/fail.md': noteContent },
    });
    const { Exported: Plugin2 } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: envConfigFalse.obsidian });
    const plugin2 = new Plugin2(envConfigFalse.app, {});
    plugin2.onload();
    assert.equal(await plugin2.applyTriagePlan(), null);
    assert.match(notices2.at(-1).message, /alwaysUpdateLinks/);
    assert.equal(fs.existsSync(tmp.planPath), true);

    // 3) Invalid JSON, bad version, and empty operations abort without archiving
    const notices3 = [];
    const env3 = createObsidianMock({
      isDesktopApp: true,
      vaultBasePath: tmp.vaultDir,
      notices: notices3,
      alwaysUpdateLinks: true,
      initialFiles: { '00 Inbox/fail.md': noteContent },
    });
    const { Exported: Plugin3 } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env3.obsidian });
    const plugin3 = new Plugin3(env3.app, {});
    plugin3.onload();

    fs.writeFileSync(tmp.planPath, '{bad json', 'utf8');
    assert.equal(await plugin3.applyTriagePlan(), null);
    assert.match(notices3.at(-1).message, /Invalid JSON/);

    fs.writeFileSync(tmp.planPath, JSON.stringify({ version: 2, operations: validPlan.operations }), 'utf8');
    assert.equal(await plugin3.applyTriagePlan(), null);
    assert.match(notices3.at(-1).message, /version/);

    fs.writeFileSync(tmp.planPath, JSON.stringify({ version: 1, operations: [] }), 'utf8');
    assert.equal(await plugin3.applyTriagePlan(), null);
    assert.match(notices3.at(-1).message, /no operations/);
    assert.equal(fs.readdirSync(tmp.triageDir).some(n => n.startsWith('triage_report_')), false);

    // 4) Mutex lock blocks overlapping runs
    fs.writeFileSync(tmp.planPath, JSON.stringify(validPlan), 'utf8');
    plugin3.applyingTriagePlan = true;
    assert.equal(await plugin3.applyTriagePlan(), null);
    assert.match(notices3.at(-1).message, /already being applied/);
    plugin3.applyingTriagePlan = false;

    // 5) renameFile throwing AFTER processFrontMatter records failed_after_frontmatter and leaves plan unarchived
    env3.app.fileManager.renameFile = async () => {
      throw new Error('disk locked');
    };
    const report = await plugin3.applyTriagePlan();
    assert.ok(report);
    assert.equal(report.plan_archived, false);
    assert.deepEqual(report.summary, { total: 1, applied: 0, skipped: 0, failed: 1 });
    assert.equal(report.operations[0].status, 'failed_after_frontmatter');
    assert.equal(report.operations[0].reason, 'disk locked');
    assert.equal(env3.state.processFrontMatterCalls.length, 1);
    assert.equal(fs.existsSync(tmp.planPath), true);
    assert.equal(plugin3.applyingTriagePlan, false);
    assert.equal(notices3.at(-1).message, 'Applied: 0 | Skipped: 0 | Failed: 1');
  } finally {
    tmp.cleanup();
  }
});

test('Apply Triage Plan: rejects combining Arabic/Persian diacritics (U+064B-U+0654) in target basename while allowing ZWNJ (U+200C)', async () => {
  const tmp = makeTriageTempEnv();
  try {
    const body = '# Sample\n\nBody.\n';
    const noteContent = `---\ntype: knowledge\n---\n${body}`;
    const noteHash = sha256Hex(noteContent);

    const initialFiles = {
      '00 Inbox/hamza.md': noteContent,
      '00 Inbox/fatha.md': noteContent,
      '00 Inbox/hamza-link.md': noteContent,
      '00 Inbox/zwnj-ok.md': noteContent,
    };

    const notices = [];
    const env = createObsidianMock({
      isDesktopApp: true,
      vaultBasePath: tmp.vaultDir,
      notices,
      alwaysUpdateLinks: true,
      initialFiles,
    });
    const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
    const plugin = new CapturePlugin(env.app, {});
    plugin.onload();

    const plan = {
      version: 1,
      operations: [
        {
          id: 'd-hamza',
          action: 'move',
          source: '00 Inbox/hamza.md',
          target: '40 Knowledge/مسئله\u0654 تست.md',
          source_sha256: noteHash,
        },
        {
          id: 'd-fatha',
          action: 'move',
          source: '00 Inbox/fatha.md',
          target: '40 Knowledge/ک\u064Eلمه.md',
          source_sha256: noteHash,
        },
        {
          id: 'd-hamza-link',
          action: 'move_link',
          source: '00 Inbox/hamza-link.md',
          target: '50 Library/خانه\u0654 هوشمند.md',
          source_sha256: noteHash,
        },
        {
          id: 'd-zwnj-ok',
          action: 'move',
          source: '00 Inbox/zwnj-ok.md',
          target: '40 Knowledge/یادگیری\u200Cعمیق.md',
          source_sha256: noteHash,
        },
      ],
    };
    fs.writeFileSync(tmp.planPath, JSON.stringify(plan, null, 2), 'utf8');

    const report = await plugin.applyTriagePlan();
    assert.ok(report);
    assert.equal(report.plan_archived, true);
    assert.deepEqual(report.summary, { total: 4, applied: 1, skipped: 3, failed: 0 });
    assert.equal(env.state.renameCalls.length, 1);
    assert.equal(env.state.processFrontMatterCalls.length, 1);

    const byId = new Map(report.operations.map(o => [o.id, o]));
    for (const id of ['d-hamza', 'd-fatha', 'd-hamza-link']) {
      assert.equal(byId.get(id).status, 'skipped');
      assert.equal(byId.get(id).reason, 'invalid_target_name');
    }
    assert.ok(env.app.vault.getAbstractFileByPath('00 Inbox/hamza.md'));
    assert.ok(env.app.vault.getAbstractFileByPath('00 Inbox/fatha.md'));
    assert.ok(env.app.vault.getAbstractFileByPath('00 Inbox/hamza-link.md'));

    assert.equal(byId.get('d-zwnj-ok').status, 'applied');
    assert.equal(byId.get('d-zwnj-ok').reason, 'ok');
    assert.equal(env.app.vault.getAbstractFileByPath('00 Inbox/zwnj-ok.md'), null);
    assert.ok(env.app.vault.getAbstractFileByPath('40 Knowledge/یادگیری\u200Cعمیق.md'));
    assert.equal(env.state.contents.get('40 Knowledge/یادگیری\u200Cعمیق.md'), noteContent);
  } finally {
    tmp.cleanup();
  }
});

test('Apply Triage Plan: fail-closed alwaysUpdateLinks === undefined, protected folders & vault root, schema checks, tag # stripping, folder/related diacritics, requested_target, source_busy, TOCTOU recheck, and wx EEXIST retry', async () => {
  const tmp = makeTriageTempEnv();
  try {
    const baseNote = '---\ntype: knowledge\n---\n# Base\n\nBody.\n';
    const baseHash = sha256Hex(baseNote);
    const projectNote = '---\ntype: project\nstatus: active\n---\n# Proj\n\nBody.\n';
    const projectHash = sha256Hex(projectNote);
    const taggedNote = '---\ntype: knowledge\ntags:\n  - "#existing"\n  - "###"\n---\n# Tagged\n\nBody.\n';
    const taggedHash = sha256Hex(taggedNote);

    // 1) alwaysUpdateLinks === undefined aborts fail-closed (both getConfig and config fallback)
    const undefinedPlan = {
      version: 1,
      operations: [
        { id: 'u-1', action: 'defer', source: '00 Inbox/base.md', source_sha256: baseHash },
      ],
    };
    fs.writeFileSync(tmp.planPath, JSON.stringify(undefinedPlan), 'utf8');
    for (const exposeGetConfig of [true, false]) {
      const noticesU = [];
      const envU = createObsidianMock({
        isDesktopApp: true,
        vaultBasePath: tmp.vaultDir,
        notices: noticesU,
        exposeGetConfig,
        initialFiles: { '00 Inbox/base.md': baseNote },
      });
      if (exposeGetConfig) {
        envU.app.vault.getConfig = () => undefined;
      }
      delete envU.app.vault.config.alwaysUpdateLinks;
      const { Exported: PluginU } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: envU.obsidian });
      const pluginU = new PluginU(envU.app, {});
      pluginU.onload();
      assert.equal(await pluginU.applyTriagePlan(), null);
      assert.match(noticesU.at(-1).message, /alwaysUpdateLinks/);
      assert.equal(fs.existsSync(tmp.planPath), true);
      assert.equal(fs.readdirSync(tmp.triageDir).some(n => n.startsWith('triage_report_')), false);
    }

    // 2) Comprehensive per-op validation & protections
    const initialFiles = {
      '00 Inbox/base.md': baseNote,
      '00 Inbox/proj.md': projectNote,
      '00 Inbox/tagged.md': taggedNote,
      '00 Inbox/busy.md': baseNote,
      '00 Inbox/toctou.md': baseNote,
      '00 Inbox/csharp.md': baseNote,
      '00 Inbox/defer-ok.md': baseNote,
      '00 Inbox/zwnj-rel.md': baseNote,
      '10 Daily/2026-12-14.md': '# Daily\n',
      '50 Library/PDF Extracts/doc.md': '# Extract\n',
      '90 Attachments/note.md': '# Att\n',
      '.stversions/old.md': '# Old\n',
    };
    const notices = [];
    const env = createObsidianMock({
      isDesktopApp: true,
      vaultBasePath: tmp.vaultDir,
      notices,
      alwaysUpdateLinks: true,
      initialFiles,
    });
    env.state.folders.add('40 Knowledge/ک\u064Eلاس');
    env.state.folders.add('50 Library/PDF Extracts');
    env.state.folders.add('90 Attachments');
    env.state.folders.add('.stversions');

    const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
    const plugin = new CapturePlugin(env.app, {});
    plugin.onload();

    // Mark busy.md as actively expanding
    const busyFile = env.app.vault.getAbstractFileByPath('00 Inbox/busy.md');
    plugin.expandingFiles.add(busyFile);

    // Simulate TOCTOU mtime change on toctou.md during second read
    const toctouFile = env.app.vault.getAbstractFileByPath('00 Inbox/toctou.md');
    toctouFile.stat = { mtime: 100 };
    const origReadBinary = env.app.vault.adapter.readBinary;
    let toctouReads = 0;
    env.app.vault.adapter.readBinary = async p => {
      const res = await origReadBinary(p);
      if (p === '00 Inbox/toctou.md') {
        toctouReads++;
        if (toctouReads === 1) toctouFile.stat.mtime = 200;
      }
      return res;
    };

    const plan = {
      version: 1,
      operations: [
        // Protected folders & vault root
        { id: 'p-root', action: 'move', source: '00 Inbox/base.md', target: 'RootNote.md', source_sha256: baseHash },
        { id: 'p-daily-tgt', action: 'move', source: '00 Inbox/base.md', target: '10 Daily/2026-12-20.md', source_sha256: baseHash },
        { id: 'p-pdf-tgt', action: 'move', source: '00 Inbox/base.md', target: '50 Library/PDF Extracts/New.md', source_sha256: baseHash },
        { id: 'p-att-tgt', action: 'move', source: '00 Inbox/base.md', target: '90 Attachments/New.md', source_sha256: baseHash },
        { id: 'p-stv-tgt', action: 'move', source: '00 Inbox/base.md', target: '.stversions/New.md', source_sha256: baseHash },
        { id: 'p-daily-src', action: 'defer', source: '10 Daily/2026-12-14.md', source_sha256: sha256Hex('# Daily\n') },
        { id: 'p-pdf-src', action: 'defer', source: '50 Library/PDF Extracts/doc.md', source_sha256: sha256Hex('# Extract\n') },
        { id: 'p-att-src', action: 'defer', source: '90 Attachments/note.md', source_sha256: sha256Hex('# Att\n') },
        { id: 'p-stv-src', action: 'defer', source: '.stversions/old.md', source_sha256: sha256Hex('# Old\n') },

        // Schema rejections
        { id: 'fm-daily', action: 'defer', source: '00 Inbox/base.md', source_sha256: baseHash, frontmatter: { type: 'daily' } },
        { id: 'fm-pdf', action: 'defer', source: '00 Inbox/base.md', source_sha256: baseHash, frontmatter: { type: 'pdf-extract' } },
        { id: 'fm-hub', action: 'defer', source: '00 Inbox/base.md', source_sha256: baseHash, frontmatter: { type: 'hub' } },
        { id: 'fm-guide', action: 'defer', source: '00 Inbox/base.md', source_sha256: baseHash, frontmatter: { type: 'guide' } },
        { id: 'fm-unknown', action: 'defer', source: '00 Inbox/base.md', source_sha256: baseHash, frontmatter: { type: 'unknown' } },
        { id: 'fm-bad-status-newtype', action: 'defer', source: '00 Inbox/base.md', source_sha256: baseHash, frontmatter: { type: 'exercise', status: 'active' } },
        { id: 'fm-bad-status-existing', action: 'defer', source: '00 Inbox/proj.md', source_sha256: projectHash, frontmatter: { status: 'solved' } },
        { id: 'fm-bad-source-type', action: 'defer', source: '00 Inbox/base.md', source_sha256: baseHash, frontmatter: { source_type: 'blog' } },
        { id: 'fm-bad-date-cal', action: 'defer', source: '00 Inbox/base.md', source_sha256: baseHash, frontmatter: { date: '2026-02-30' } },
        { id: 'fm-bad-date-fmt', action: 'defer', source: '00 Inbox/base.md', source_sha256: baseHash, frontmatter: { date: '2026/12/14' } },
        { id: 'fm-bad-shamsi-31', action: 'defer', source: '00 Inbox/base.md', source_sha256: baseHash, frontmatter: { date_shamsi: '1405-07-31' } },
        { id: 'fm-bad-shamsi-m13', action: 'defer', source: '00 Inbox/base.md', source_sha256: baseHash, frontmatter: { date_shamsi: '1405-13-01' } },

        // Diacritics in target folder and related
        { id: 'd-folder', action: 'move', source: '00 Inbox/base.md', target: '40 Knowledge/ک\u064Eلاس/Note.md', source_sha256: baseHash },
        { id: 'd-related', action: 'defer', source: '00 Inbox/base.md', source_sha256: baseHash, frontmatter: { related: ['[[یادگیری\u064E عمیق]]'] } },

        // Concurrency & TOCTOU skips
        { id: 'c-busy', action: 'defer', source: '00 Inbox/busy.md', source_sha256: baseHash },
        { id: 'c-toctou', action: 'defer', source: '00 Inbox/toctou.md', source_sha256: baseHash },

        // Valid operations
        { id: 'ok-defer', action: 'defer', source: '00 Inbox/defer-ok.md', source_sha256: baseHash, frontmatter: { tags: ['#idea'] } },
        { id: 'ok-tags', action: 'defer', source: '00 Inbox/tagged.md', source_sha256: taggedHash, frontmatter: { tags: ['##exam', '###', '  ', '#Existing'] } },
        { id: 'ok-zwnj-rel', action: 'defer', source: '00 Inbox/zwnj-rel.md', source_sha256: baseHash, frontmatter: { related: ['[[یادگیری\u200Cعمیق]]'], date_shamsi: '1405-06-31' } },
        { id: 'ok-csharp', action: 'move', source: '00 Inbox/csharp.md', target: '40 Knowledge/C# Basics.md', source_sha256: baseHash },
      ],
    };
    fs.writeFileSync(tmp.planPath, JSON.stringify(plan, null, 2), 'utf8');

    // Mock fs.writeFileSync to fail once with EEXIST for wx retry verification
    const realFs = require('node:fs');
    const writeAttempts = [];
    const fsSpy = {
      ...realFs,
      writeFileSync(filePath, data, opts) {
        writeAttempts.push({ filePath, flag: opts?.flag });
        if (writeAttempts.length === 1) {
          const err = new Error('exists');
          err.code = 'EEXIST';
          throw err;
        }
        return realFs.writeFileSync(filePath, data, opts);
      },
    };
    const origLoad = Module._load;
    Module._load = function mocked(request, parent, isMain) {
      if (request === 'fs') return fsSpy;
      return origLoad.call(this, request, parent, isMain);
    };
    let report;
    try {
      report = await plugin.applyTriagePlan();
    } finally {
      Module._load = origLoad;
    }

    assert.ok(report);
    const byId = new Map(report.operations.map(o => [o.id, o]));

    for (const id of [
      'p-root', 'p-daily-tgt', 'p-pdf-tgt', 'p-att-tgt', 'p-stv-tgt',
      'p-daily-src', 'p-pdf-src', 'p-att-src', 'p-stv-src',
    ]) {
      assert.equal(byId.get(id).status, 'skipped', id);
      assert.equal(byId.get(id).reason, 'protected_path', id);
    }
    for (const id of [
      'fm-daily', 'fm-pdf', 'fm-hub', 'fm-guide', 'fm-unknown',
      'fm-bad-status-newtype', 'fm-bad-status-existing', 'fm-bad-source-type',
      'fm-bad-date-cal', 'fm-bad-date-fmt', 'fm-bad-shamsi-31', 'fm-bad-shamsi-m13',
      'd-related',
    ]) {
      assert.equal(byId.get(id).status, 'skipped', id);
      assert.equal(byId.get(id).reason, 'invalid_frontmatter', id);
    }
    assert.equal(byId.get('d-folder').reason, 'invalid_target_name');
    assert.equal(byId.get('c-busy').reason, 'source_busy');
    assert.equal(byId.get('c-toctou').reason, 'sha256_mismatch');

    // Valid ops
    assert.equal(byId.get('ok-defer').status, 'applied');
    assert.equal(byId.get('ok-tags').status, 'applied');
    const taggedFm = mockParseYaml(mockGetFrontMatterInfo(env.state.contents.get('00 Inbox/tagged.md')).frontmatter);
    assert.deepEqual(taggedFm.tags, ['existing', 'exam']);
    assert.equal(byId.get('ok-zwnj-rel').status, 'applied');
    assert.equal(byId.get('ok-csharp').status, 'applied');
    assert.equal(byId.get('ok-csharp').target, '40 Knowledge/C Sharp Basics.md');
    assert.equal(byId.get('ok-csharp').requested_target, '40 Knowledge/C# Basics.md');
    assert.equal(Object.hasOwn(byId.get('ok-defer'), 'requested_target'), false);

    // Atomic wx write retried on EEXIST and wrote "-2.json"
    assert.equal(writeAttempts.length, 2);
    assert.equal(writeAttempts[0].flag, 'wx');
    assert.equal(writeAttempts[1].flag, 'wx');
    assert.match(path.basename(writeAttempts[1].filePath), /^triage_report_\d{8}-\d{6}-2\.json$/);
    assert.equal(fs.existsSync(writeAttempts[1].filePath), true);
  } finally {
    tmp.cleanup();
  }
});

test('Markdown link parsing in wikilinkTarget() and extractPdfCitationFromActiveEditor() plus ReDoS guard', () => {
  const extractPath = '50 Library/PDF Extracts/lecture.md';
  const extractContent =
    '---\n' +
    'type: pdf-extract\n' +
    'source_pdf: "[lecture](<90 Attachments/PDFs/lecture.pdf>)"\n' +
    '---\n' +
    '# lecture\n\n' +
    '## [PDF](90%20Attachments/PDFs/lecture.pdf#page=3)\n\n' +
    'Body under md pdf link.\n\n' +
    '## [Web](https://example.com/lecture.pdf#page=3)\n\n' +
    'Body under external link.\n\n' +
    '## [[' + '\\a'.repeat(40) + '\n\n' +
    'Body under malformed heading.\n';

  const env = createObsidianMock({
    isDesktopApp: true,
    initialFiles: { [extractPath]: extractContent },
  });
  const pdfFile = new env.TFile('90 Attachments/PDFs/lecture.pdf');
  const extractFile = env.app.vault.getAbstractFileByPath(extractPath);
  env.state.files.set(pdfFile.path, pdfFile);
  const extractLines = extractContent.split('\n');

  let cursorLine = extractLines.indexOf('Body under md pdf link.');
  const activeView = new env.obsidian.MarkdownView();
  activeView.file = extractFile;
  activeView.getMode = () => 'source';
  activeView.editor = {
    getCursor: () => ({ line: cursorLine, ch: 0 }),
    getLine: n => extractLines[n],
  };
  env.app.workspace.getActiveViewOfType = () => activeView;

  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const { wikilinkTarget } = CapturePlugin;

  // wikilinkTarget(): wikilinks and Markdown links
  assert.equal(wikilinkTarget('[[40 Knowledge/Topic A|Alias]]'), '40 Knowledge/Topic A');
  assert.equal(wikilinkTarget('[[AI.md]]'), 'AI.md');
  assert.equal(wikilinkTarget('[Label](60%20University/Course.md)'), '60 University/Course');
  assert.equal(wikilinkTarget('[Label](<60 University/Course.md#Heading?a=1>)'), '60 University/Course');
  assert.equal(wikilinkTarget('[Bad](https://example.com/page.md)'), '');
  assert.equal(wikilinkTarget('[Bad](http://example.com/page.md)'), '');
  assert.equal(wikilinkTarget('[Bad](' + 'mailto:' + 'user' + String.fromCharCode(64) + 'example.com' + ')'), '');
  assert.equal(wikilinkTarget('[Malformed](path%E0%A4%A.md)'), 'path%E0%A4%A');
  assert.equal(wikilinkTarget('[A](one.md) text [B](two.md)'), '');

  const plugin = new CapturePlugin(env.app, {});
  plugin.onload();
  const hostProps = { source_pdf: '[lecture](<90 Attachments/PDFs/lecture.pdf>)' };

  assert.equal(
    plugin.extractPdfCitationFromActiveEditor(extractFile, hostProps),
    '[PDF](90%20Attachments/PDFs/lecture.pdf#page=3)',
  );

  // External URL heading ignored
  cursorLine = extractLines.indexOf('Body under external link.');
  assert.equal(plugin.extractPdfCitationFromActiveEditor(extractFile, hostProps), '');

  // ReDoS guard finishes well under 50ms
  cursorLine = extractLines.indexOf('Body under malformed heading.');
  const t0 = performance.now();
  assert.equal(plugin.extractPdfCitationFromActiveEditor(extractFile, hostProps), '');
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 50, `Expected < 50ms, got ${elapsed.toFixed(2)}ms`);
});

test('onunload() clears pending timers, kills active child process, hides progress notice, and blocks post-unload callbacks', async () => {
  const notices = [];
  const env = createObsidianMock({ isDesktopApp: true, notices });
  const pdfFile = new env.TFile('90 Attachments/PDFs/lecture.pdf');
  const mdPath = '50 Library/PDF Extracts/lecture.md';
  env.state.files.set(pdfFile.path, pdfFile);
  env.state.files.set(mdPath, new env.TFile(mdPath));

  let killed = false;
  let spawnedChild = null;
  const childProcessMock = {
    spawn() {
      spawnedChild = createFakeChild();
      spawnedChild.kill = () => {
        killed = true;
      };
      return spawnedChild;
    },
  };
  const fsMock = { existsSync: () => true };

  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const plugin = new CapturePlugin(env.app, {});
  plugin.onload();

  // Track a pending timer to verify clearTimeout on unload
  let timerFired = false;
  const pendingPromise = plugin.delay(5000).then(() => {
    timerFired = true;
  });

  const origLoad = Module._load;
  Module._load = function mocked(request, parent, isMain) {
    if (request === 'child_process') return childProcessMock;
    if (request === 'fs') return fsMock;
    return origLoad.call(this, request, parent, isMain);
  };
  let extractPromise;
  try {
    extractPromise = plugin.extractPdf(pdfFile);
    assert.ok(spawnedChild);
    assert.equal(notices.length, 1);

    plugin.onunload();
    assert.equal(plugin._unloaded, true);
    assert.equal(killed, true);
    assert.equal(notices[0].hidden, true);
    assert.equal(plugin._pendingTimers.size, 0);

    await pendingPromise;
    assert.equal(timerFired, true);

    // Emit completion after unload -> no new Notice and no tab opened
    spawnedChild.stdout.emit('data', `OUTPUT:${mdPath}\n`);
    spawnedChild.emit('close', 0);
    assert.equal(await extractPromise, null);
    assert.equal(notices.length, 1);
    assert.equal(env.openedTabs.length, 0);

    // Direct openExtractedNote() call after unload aborts immediately
    assert.equal(await plugin.openExtractedNote(mdPath), null);
    assert.equal(env.openedTabs.length, 0);
  } finally {
    Module._load = origLoad;
  }
});

test('local timezone isoDateValue() across obsivium and ivium-dates, Windows exit 9009 fallback, HR --- guard, expand notices, and case-insensitive ivium-create', async () => {
  const notices = [];
  const initialFiles = {
    ...loadRealTemplates(),
    '40 Knowledge/UpToDate.md': '',
  };
  const env = createObsidianMock({ isDesktopApp: true, notices, initialFiles });
  const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
  const { Exported: DatesPlugin } = loadModuleWithMocks(DATES_JS_PATH, { obsidian: env.obsidian });

  // 1) Local timezone isoDateValue() on both plugins
  const earlyLocal = new Date(2026, 11, 14, 0, 30, 0);
  assert.equal(CapturePlugin.isoDateValue(earlyLocal), '2026-12-14');
  assert.equal(DatesPlugin.isoDateValue(earlyLocal), '2026-12-14');

  // 2) Windows exit code 9009 and Store alias stderr trigger py -3 fallback
  const plugin = new CapturePlugin(env.app, {});
  plugin.onload();
  const origPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  try {
    const calls = [];
    const mockCp = {
      spawn(cmd, args) {
        calls.push({ cmd, args });
        const child = createFakeChild();
        process.nextTick(() => {
          if (cmd === 'python') {
            child.emit('close', 9009);
          } else {
            child.emit('close', 0);
          }
        });
        return child;
      },
    };
    const res9009 = await plugin.spawnPdfExtractor(mockCp, '.', 'pdf_to_md.py', 'a.pdf', () => {});
    assert.equal(res9009.code, 0);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].cmd, 'python');
    assert.equal(calls[1].cmd, 'py');
    assert.deepEqual(calls[1].args.slice(0, 1), ['-3']);

    const aliasCalls = [];
    const mockAliasCp = {
      spawn(cmd, args) {
        aliasCalls.push({ cmd, args });
        const child = createFakeChild();
        process.nextTick(() => {
          if (cmd === 'python') {
            child.stderr.emit('data', 'Python was not found; run without arguments to install from the Microsoft Store.\n');
            child.emit('close', 1);
          } else {
            child.emit('close', 0);
          }
        });
        return child;
      },
    };
    const resAlias = await plugin.spawnPdfExtractor(mockAliasCp, '.', 'pdf_to_md.py', 'a.pdf', () => {});
    assert.equal(resAlias.code, 0);
    assert.equal(aliasCalls.length, 2);
    assert.equal(aliasCalls[1].cmd, 'py');
  } finally {
    if (origPlatform) Object.defineProperty(process, 'platform', origPlatform);
  }

  // 3) Leading --- HR without key: line is NOT skipped as frontmatter
  const hrDoc = ['---', 'متن فارسی اول', '---', 'English line'];
  assert.deepEqual(CapturePlugin.computeLineDirections(hrDoc), [null, 'rtl', null, 'ltr']);
  const hrEditor = createEditorMock(hrDoc);
  const skipped = plugin.collectRlmSkippedLines(hrEditor, hrDoc.length - 1);
  assert.equal(skipped.has(1), false);
  assert.equal(skipped.has(3), false);

  // 4) expand() reports "already up to date" when unchanged, "missing template sections" when appended, and single Notice on rename failure
  const tmpl = env.state.contents.get('99 System/Templates/01 Knowledge.md');
  const parsedTmpl = plugin.parseTemplateText(tmpl);
  const fullBody = parsedTmpl.body.replaceAll('{{title}}', 'UpToDate');
  const upToDateFile = env.app.vault.getAbstractFileByPath('40 Knowledge/UpToDate.md');
  env.state.contents.set(upToDateFile.path, `---\ntype: knowledge\ndate: 2026-12-14\ndate_shamsi: "1405-09-23"\naliases: []\nrelated: []\n---\n${fullBody}`);

  notices.length = 0;
  await plugin.expand(upToDateFile);
  assert.equal(notices.at(-1).message, 'Note expanded (already up to date).');

  // Remove body so expand appends missing sections
  env.state.contents.set(upToDateFile.path, '---\ntype: knowledge\ndate: 2026-12-14\ndate_shamsi: "1405-09-23"\naliases: []\nrelated: []\n---\nOnly a note.\n');
  notices.length = 0;
  await plugin.expand(upToDateFile);
  assert.equal(notices.at(-1).message, 'Note expanded with missing template sections.');

  // Single Notice on rename failure via plugin.run(() => plugin.expand(...))
  const failMoveFile = new env.TFile('00 Inbox/RenameFail.md');
  env.state.files.set(failMoveFile.path, failMoveFile);
  env.state.contents.set(failMoveFile.path, 'Body.\n');
  env.state.pickedValue = 'knowledge';
  const origRename = env.app.fileManager.renameFile;
  env.app.fileManager.renameFile = async () => {
    throw new Error('Rename denied');
  };
  notices.length = 0;
  await plugin.run(() => plugin.expand(failMoveFile));
  assert.equal(notices.length, 1);
  assert.match(notices[0].message, /Rename denied/);
  env.app.fileManager.renameFile = origRename;

  // 5) Case-insensitive ivium-create tokens (Stream, Expand)
  const processor = plugin._processors.get('ivium-create');
  const buttons = [];
  const el = {
    addClass() {},
    createEl(_tag, opts) {
      const btn = { text: opts.text, disabled: false, addEventListener() {} };
      buttons.push(btn);
      return btn;
    },
  };
  processor('Stream Expand RESUME Properties', el, { sourcePath: '00 Home.md' });
  assert.deepEqual(
    buttons.map(b => b.text),
    ['Quick Capture', 'Expand Note', 'Resume Last Note', 'Show Properties'],
  );
});

test('Final freeze plugin guards: F04/C01, F05/C02, C03, C04, D04, F10, F11, and messy defer regression', async () => {
  const tmp = makeTriageTempEnv();
  try {
    const projectActive = '---\ntype: project\nstatus: active\n---\n# Proj\n\nBody.\n';
    const knowledgePlain = '---\ntype: knowledge\n---\n# Know\n\nBody.\n';
    const datedNote = '---\ntype: knowledge\ndate: 2026-12-20\ndate_shamsi: "1405-09-29"\n---\n# Dated\n';
    const onlyGregorian = '---\ntype: knowledge\ndate: 2026-12-20\n---\n# OnlyGreg\n';
    const onlyShamsi = '---\ntype: knowledge\ndate_shamsi: "1405-09-29"\n---\n# OnlyShamsi\n';
    const mismatchedDates = '---\ntype: knowledge\ndate: 2026-12-20\ndate_shamsi: "1405-09-28"\n---\n# Mismatched\n';
    const messyInbox =
      '---\ntype: project\nstatus: bogus\ndate: "not-a-date"\ndate_shamsi: "1405-13-40"\n---\n# Messy\n';
    const invalidInheritedExercise = '---\ntype: exercise\nstatus: active\n---\n# BadEx\n';

    const initialFiles = {
      ...loadRealTemplates(),
      '00 Inbox/proj-active.md': projectActive,
      '00 Inbox/know.md': knowledgePlain,
      '00 Inbox/dated.md': datedNote,
      '00 Inbox/only-greg.md': onlyGregorian,
      '00 Inbox/only-shamsi.md': onlyShamsi,
      '00 Inbox/mismatched.md': mismatchedDates,
      '00 Inbox/messy.md': messyInbox,
      '00 Inbox/bad-ex.md': invalidInheritedExercise,
    };

    const notices = [];
    const env = createObsidianMock({
      isDesktopApp: true,
      vaultBasePath: tmp.vaultDir,
      notices,
      alwaysUpdateLinks: true,
      initialFiles,
    });
    const { Exported: CapturePlugin } = loadModuleWithMocks(MAIN_JS_PATH, { obsidian: env.obsidian });
    const plugin = new CapturePlugin(env.app, {});
    plugin.onload();

    const plan = {
      version: 1,
      operations: [
        // F04/C01: changing project (status: active) -> exercise without valid exercise status MUST fail; status on typeless/knowledge rejected
        {
          id: 'c01-inherited-status-mismatch',
          action: 'move',
          source: '00 Inbox/proj-active.md',
          target: '40 Knowledge/EX - Proj.md',
          source_sha256: sha256Hex(projectActive),
          frontmatter: { type: 'exercise' },
        },
        {
          id: 'c01-move-inherited-invalid',
          action: 'move',
          source: '00 Inbox/bad-ex.md',
          target: '40 Knowledge/EX - BadEx.md',
          source_sha256: sha256Hex(invalidInheritedExercise),
        },
        {
          id: 'c01-status-on-knowledge',
          action: 'defer',
          source: '00 Inbox/know.md',
          source_sha256: sha256Hex(knowledgePlain),
          frontmatter: { status: 'active' },
        },

        // F05/C02: non-array or non-string list items rejected strictly
        {
          id: 'c02-related-object',
          action: 'defer',
          source: '00 Inbox/know.md',
          source_sha256: sha256Hex(knowledgePlain),
          frontmatter: { related: [{ link: 'X' }] },
        },
        {
          id: 'c02-aliases-num',
          action: 'defer',
          source: '00 Inbox/know.md',
          source_sha256: sha256Hex(knowledgePlain),
          frontmatter: { aliases: [123] },
        },
        {
          id: 'c02-tags-null',
          action: 'defer',
          source: '00 Inbox/know.md',
          source_sha256: sha256Hex(knowledgePlain),
          frontmatter: { tags: [null] },
        },
        {
          id: 'c02-related-scalar',
          action: 'defer',
          source: '00 Inbox/know.md',
          source_sha256: sha256Hex(knowledgePlain),
          frontmatter: { related: '[[Scalar]]' },
        },
        {
          id: 'c02-tags-scalar',
          action: 'defer',
          source: '00 Inbox/know.md',
          source_sha256: sha256Hex(knowledgePlain),
          frontmatter: { tags: 'idea' },
        },
        {
          id: 'c02-aliases-scalar',
          action: 'defer',
          source: '00 Inbox/know.md',
          source_sha256: sha256Hex(knowledgePlain),
          frontmatter: { aliases: 'Alias' },
        },

        // C03: Gregorian <-> Jalali mismatch rejected
        {
          id: 'c03-patch-pair-mismatch',
          action: 'defer',
          source: '00 Inbox/know.md',
          source_sha256: sha256Hex(knowledgePlain),
          frontmatter: { date: '2026-12-20', date_shamsi: '1405-09-28' },
        },
        {
          id: 'c03-existing-greg-mismatch',
          action: 'defer',
          source: '00 Inbox/only-greg.md',
          source_sha256: sha256Hex(onlyGregorian),
          frontmatter: { date_shamsi: '1405-09-30' },
        },
        {
          id: 'c03-existing-shamsi-mismatch',
          action: 'defer',
          source: '00 Inbox/only-shamsi.md',
          source_sha256: sha256Hex(onlyShamsi),
          frontmatter: { date: '2026-12-21' },
        },
        {
          id: 'c03-move-existing-mismatch',
          action: 'move',
          source: '00 Inbox/mismatched.md',
          target: '40 Knowledge/Mismatched.md',
          source_sha256: sha256Hex(mismatchedDates),
          frontmatter: { type: 'knowledge' },
        },

        // C04: strict triage_status validation
        {
          id: 'c04-non-defer-action',
          action: 'move',
          source: '00 Inbox/know.md',
          target: '40 Knowledge/Know.md',
          source_sha256: sha256Hex(knowledgePlain),
          frontmatter: { triage_status: 'deferred' },
        },
        {
          id: 'c04-move-link-action',
          action: 'move_link',
          source: '00 Inbox/know.md',
          target: '40 Knowledge/KnowLink.md',
          source_sha256: sha256Hex(knowledgePlain),
          frontmatter: { triage_status: 'deferred' },
        },
        {
          id: 'c04-bad-string',
          action: 'defer',
          source: '00 Inbox/know.md',
          source_sha256: sha256Hex(knowledgePlain),
          frontmatter: { triage_status: 'done' },
        },
        {
          id: 'c04-non-string',
          action: 'defer',
          source: '00 Inbox/know.md',
          source_sha256: sha256Hex(knowledgePlain),
          frontmatter: { triage_status: 42 },
        },

        // D04: explicit frontmatter: null (and primitives/arrays) rejected
        {
          id: 'd04-null-frontmatter',
          action: 'defer',
          source: '00 Inbox/know.md',
          source_sha256: sha256Hex(knowledgePlain),
          frontmatter: null,
        },
        {
          id: 'd04-array-frontmatter',
          action: 'defer',
          source: '00 Inbox/know.md',
          source_sha256: sha256Hex(knowledgePlain),
          frontmatter: [],
        },
        {
          id: 'd04-string-frontmatter',
          action: 'defer',
          source: '00 Inbox/know.md',
          source_sha256: sha256Hex(knowledgePlain),
          frontmatter: 'invalid',
        },

        // Valid regression: defer on messy inbox note with invalid legacy status/dates succeeds when only triage_status: deferred is patched
        {
          id: 'ok-defer-messy',
          action: 'defer',
          source: '00 Inbox/messy.md',
          source_sha256: sha256Hex(messyInbox),
          frontmatter: { triage_status: 'deferred' },
        },
        // Valid: move changing project -> exercise WITH explicit valid exercise status
        {
          id: 'ok-c01-valid-status',
          action: 'move',
          source: '00 Inbox/proj-active.md',
          target: '40 Knowledge/EX - Proj Valid.md',
          source_sha256: sha256Hex(projectActive),
          frontmatter: { type: 'exercise', status: 'todo' },
        },
        // Valid: matching Gregorian <-> Jalali date pair on move
        {
          id: 'ok-c03-valid-dates',
          action: 'move',
          source: '00 Inbox/dated.md',
          target: '40 Knowledge/Dated Valid.md',
          source_sha256: sha256Hex(datedNote),
          frontmatter: { type: 'knowledge', date: '2026-12-20', date_shamsi: '1405-09-29' },
        },
      ],
    };

    fs.writeFileSync(tmp.planPath, JSON.stringify(plan, null, 2), 'utf8');
    const report = await plugin.applyTriagePlan();
    assert.ok(report);
    const byId = new Map(report.operations.map(o => [o.id, o]));

    for (const id of [
      'c01-inherited-status-mismatch',
      'c01-move-inherited-invalid',
      'c01-status-on-knowledge',
      'c02-related-object',
      'c02-aliases-num',
      'c02-tags-null',
      'c02-related-scalar',
      'c02-tags-scalar',
      'c02-aliases-scalar',
      'c03-patch-pair-mismatch',
      'c03-existing-greg-mismatch',
      'c03-existing-shamsi-mismatch',
      'c03-move-existing-mismatch',
      'c04-non-defer-action',
      'c04-move-link-action',
      'c04-bad-string',
      'c04-non-string',
      'd04-null-frontmatter',
      'd04-array-frontmatter',
      'd04-string-frontmatter',
    ]) {
      assert.equal(byId.get(id).status, 'skipped', id);
      assert.equal(byId.get(id).reason, 'invalid_frontmatter', id);
    }

    assert.equal(byId.get('ok-defer-messy').status, 'applied');
    assert.equal(byId.get('ok-defer-messy').reason, 'deferred');
    const messyFm = mockParseYaml(mockGetFrontMatterInfo(env.state.contents.get('00 Inbox/messy.md')).frontmatter);
    assert.equal(messyFm.triage_status, 'deferred');

    assert.equal(byId.get('ok-c01-valid-status').status, 'applied');
    assert.equal(byId.get('ok-c03-valid-dates').status, 'applied');

    // Direct validateTriageFrontmatter(null) also rejects explicit null
    assert.deepEqual(plugin.validateTriageFrontmatter(null, {}, 'defer'), {
      ok: false,
      reason: 'invalid_frontmatter',
    });

    // F10: Insert RLM skips callout headers (both direct toggleRlmOnLine and editor toggleRlm)
    for (const header of ['> [!note] Title', '> [!WARNING]+ هشدار', '  > > [!tip]- نکته']) {
      assert.equal(CapturePlugin.toggleRlmOnLine(header), header);
    }
    const calloutEditor = createEditorMock([
      '> [!note] عنوان یادداشت',
      '> بدنه فارسی بعد از هدر',
    ]);
    calloutEditor.setSelection({ line: 0, ch: 0 }, { line: 1, ch: 10 });
    plugin.toggleRlm(calloutEditor);
    assert.equal(calloutEditor.buf[0], '> [!note] عنوان یادداشت');
    assert.equal(calloutEditor.buf[1], '> \u200Fبدنه فارسی بعد از هدر');

    // F11: Template title substitution and pdfCitation insertion treat $&, $', $1 literally
    const dollarTitle = "Price $& $' $1";
    const createdDollar = await plugin.createNote('knowledge', dollarTitle, {
      host: null,
      hostProps: {},
      courseFile: null,
      pdfCitation: "[[90 Attachments/PDFs/Book $& $' $1.pdf#page=2|صفحه 2]]",
      hostRelatedLinks: [],
    });
    const createdBody = env.state.contents.get(createdDollar.path);
    assert.ok(createdBody.includes(`# ${dollarTitle}`), `Expected literal title, got: ${createdBody}`);
    assert.ok(
      createdBody.includes("Source: [[90 Attachments/PDFs/Book $& $' $1.pdf#page=2|صفحه 2]]"),
      `Expected literal pdfCitation, got: ${createdBody}`,
    );
    const mergedDollar = plugin.mergeTemplateBody('', '# {{title}}\n\n## Notes\n', dollarTitle);
    assert.equal(typeof mergedDollar, 'string');
    assert.equal(
      plugin.mergeTemplateBody('', '# {{title}}\n\n## {{title}}\n', dollarTitle).includes(`## ${dollarTitle}`),
      true,
    );
  } finally {
    tmp.cleanup();
  }
});
