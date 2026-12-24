/* OBSIVIUM Dates — optional, on-demand, local-only.
 * Zero Node imports, timers, or external dependencies; mobile-safe.
 * Dates are stored in plain note frontmatter properties.
 */
'use strict';

const { Plugin, TFile, TFolder, Notice, parseYaml, getFrontMatterInfo } = require('obsidian');

const DAILY_FOLDER = '10 Daily';
const DAILY_TEMPLATE = '99 System/Templates/07 Daily.md';

function vaultPath(value, allowEmpty = false) {
  if (typeof value !== 'string') throw new Error('Daily notes path setting must be a string.');
  const path = value.trim().replaceAll('\\', '/');
  if (!path && allowEmpty) return '';
  if (
    !path ||
    path.startsWith('/') ||
    /[<>:"|?*\u0000-\u001f]/.test(path) ||
    path.split('/').some(part => !part || part === '.' || part === '..')
  ) {
    throw new Error('Daily notes path must be a valid relative path inside the vault.');
  }
  return path;
}

function validISO(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  if (y < 1000) return false;
  const check = new Date(Date.UTC(y, m - 1, d, 12));
  return check.getUTCFullYear() === y && check.getUTCMonth() === m - 1 && check.getUTCDate() === d;
}

function localToday(now = new Date()) {
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('-');
}

function gregorianToJalali(iso) {
  if (!validISO(iso)) throw new Error('Gregorian date must be valid YYYY-MM-DD.');
  const [gy, gm, gd] = iso.split('-').map(Number);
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
  return `${String(jy).padStart(4, '0')}-${String(jm).padStart(2, '0')}-${String(jd).padStart(2, '0')}`;
}

function datePair(iso) {
  return { gregorian: iso, persian: gregorianToJalali(iso) };
}

function frontmatter(text) {
  const info = getFrontMatterInfo(text);
  if (!info.exists) return {};
  const result = parseYaml(info.frontmatter) || {};
  if (typeof result !== 'object' || Array.isArray(result)) {
    throw new Error('Note frontmatter is invalid.');
  }
  return result;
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
    return Number.isFinite(value.getTime()) ? localToday(value) : '';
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

function isDailyNote(file, dailyFolder = DAILY_FOLDER) {
  const folder = file?.parent?.path === '/' ? '' : file?.parent?.path;
  return folder === dailyFolder && validISO(file?.basename);
}

function noteDate(file, fm, dailyFolder = DAILY_FOLDER) {
  const folder = file?.parent?.path === '/' ? '' : file?.parent?.path;
  const daily = isDailyNote(file, dailyFolder);
  const raw = fm?.date;
  const missing = raw === undefined || raw === null || (typeof raw === 'string' && !raw.trim());
  const value = isoDateValue(raw);
  if (daily) {
    if (!missing && value !== file.basename) {
      throw new Error('Frontmatter date does not match the daily note filename.');
    }
    return file.basename;
  }
  const inInbox =
    file?.path?.startsWith('00 Inbox/') || folder === '00 Inbox' || folder?.startsWith('00 Inbox/');
  if (missing && inInbox) return localToday();
  if (!validISO(value)) throw new Error('Set "date" to a valid YYYY-MM-DD value first.');
  return value;
}

function samePersianDate(value, expected) {
  const raw =
    value instanceof Date && Number.isFinite(value.getTime())
      ? value.toISOString().slice(0, 10)
      : value;
  if (typeof raw !== 'string') return false;
  const ascii = raw
    .trim()
    .replace(/[۰-۹٠-٩]/g, c => String(c.charCodeAt(0) - (c >= '۰' ? 1776 : 1632)));
  return ascii.replaceAll('/', '-') === expected;
}

function fillDates(fm, iso) {
  const dates = datePair(iso);
  if (
    fm.date_shamsi !== undefined &&
    fm.date_shamsi !== null &&
    fm.date_shamsi !== '' &&
    !samePersianDate(fm.date_shamsi, dates.persian)
  ) {
    throw new Error('Existing date_shamsi differs from date; keeping existing value untouched.');
  }
  if (!fm.date) fm.date = dates.gregorian;
  if (fm.date_shamsi !== dates.persian) fm.date_shamsi = dates.persian;
}

function normalizeAliases(aliases) {
  if (aliases === undefined || aliases === null) return [];
  if (typeof aliases === 'string') {
    const trimmed = aliases.trim();
    return trimmed ? [trimmed] : [];
  }
  if (typeof aliases === 'number') {
    if (Number.isFinite(aliases)) return [String(aliases)];
    throw new Error('Property "aliases" has an unsupported structure.');
  }
  if (!Array.isArray(aliases)) {
    throw new Error('Property "aliases" has an unsupported structure.');
  }
  const list = [];
  for (const item of aliases) {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed) list.push(trimmed);
    } else if (typeof item === 'number' && Number.isFinite(item)) {
      list.push(String(item));
    } else {
      throw new Error('Property "aliases" has an unsupported structure.');
    }
  }
  return list;
}

function appendUniqueAlias(aliases, value) {
  const list = normalizeAliases(aliases);
  if (value && !list.includes(value)) {
    list.push(value);
  }
  return list;
}

class IVIUMDates extends Plugin {
  async onload() {
    this.running = false;
    this.addCommand({
      id: 'open-dual-daily',
      name: "Open Today's Daily Note",
      callback: () => this.run(() => this.openDaily()),
    });
    this.addCommand({
      id: 'fill-dual-date',
      name: 'Fill Dual Dates in Active Note',
      callback: () =>
        this.run(async () => {
          const file = this.app.workspace.getActiveFile();
          if (!(file instanceof TFile) || file.extension !== 'md') {
            throw new Error('Open a Markdown note first.');
          }
          await this.completeDate(file);
          new Notice('Both Gregorian and Jalali dates are set in note properties.');
        }),
    });
    this.addRibbonIcon('calendar-days', "OBSIVIUM — Today's Daily Note", () =>
      this.run(() => this.openDaily()),
    );
  }

  async run(action) {
    if (this.running) return;
    this.running = true;
    try {
      await action();
    } catch (error) {
      new Notice(`OBSIVIUM: ${error.message}`, 7000);
    } finally {
      this.running = false;
    }
  }

  async completeDate(file, { replaceMismatched = true, addShamsiAlias = false } = {}) {
    const settings = await this.dailySettings();
    const original = frontmatter(await this.app.vault.read(file));
    const iso = noteDate(file, original, settings.folder);
    const dates = datePair(iso);
    const shouldAddAlias = addShamsiAlias || isDailyNote(file, settings.folder);
    const targetAliases = appendUniqueAlias(original.aliases, shouldAddAlias ? dates.persian : null);
    const aliasesNeedUpdate =
      shouldAddAlias
        ? !Array.isArray(original.aliases) ||
          original.aliases.length !== targetAliases.length ||
          original.aliases.some((item, idx) => item !== targetAliases[idx])
        : original.aliases !== undefined &&
          original.aliases !== null &&
          (!Array.isArray(original.aliases) ||
            original.aliases.length !== targetAliases.length ||
            original.aliases.some((item, idx) => item !== targetAliases[idx]));
    const targetDate = preservedDateValue(original.date, dates.gregorian);
    if (
      original.date === targetDate &&
      original.date_shamsi === dates.persian &&
      !aliasesNeedUpdate
    ) {
      return;
    }
    await this.app.fileManager.processFrontMatter(file, fm => {
      const current = noteDate(file, fm, settings.folder);
      if (current !== iso) throw new Error('Date changed concurrently; please run again.');
      const nextDate = preservedDateValue(fm.date, current);
      if (fm.date !== nextDate) fm.date = nextDate;
      if (!replaceMismatched) {
        fillDates(fm, current);
      } else if (fm.date_shamsi !== dates.persian) {
        fm.date_shamsi = dates.persian;
      }
      const nextAliases = appendUniqueAlias(fm.aliases, shouldAddAlias ? dates.persian : null);
      if (shouldAddAlias || (fm.aliases !== undefined && fm.aliases !== null)) {
        fm.aliases = nextAliases;
      }
    });
  }

  async dailySettings() {
    const vault = this.app.vault;
    const settingsPath = `${vaultPath(vault.configDir)}/daily-notes.json`;
    if (!(await vault.adapter.exists(settingsPath))) {
      return { folder: DAILY_FOLDER, template: DAILY_TEMPLATE, format: 'YYYY-MM-DD' };
    }
    let settings;
    try {
      settings = JSON.parse(await vault.adapter.read(settingsPath));
    } catch {
      throw new Error('Could not read Daily notes configuration.');
    }
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
      throw new Error('Daily notes configuration is invalid.');
    }
    const folder = vaultPath(settings.folder ?? '', true);
    let template = vaultPath(settings.template ?? '', true);
    if (template && !template.endsWith('.md')) template += '.md';
    return { folder, template, format: settings.format || 'YYYY-MM-DD' };
  }

  async openDaily() {
    const settings = await this.dailySettings();
    if (settings.format !== 'YYYY-MM-DD') {
      throw new Error('Daily notes filename format must be YYYY-MM-DD.');
    }
    const day = localToday();
    const path = settings.folder ? `${settings.folder}/${day}.md` : `${day}.md`;
    let file = this.app.vault.getAbstractFileByPath(path);
    if (!file) {
      const template =
        settings.template && this.app.vault.getAbstractFileByPath(settings.template);
      if (!(template instanceof TFile)) {
        throw new Error('Configured Daily notes template was not found.');
      }
      let text = await this.app.vault.read(template);
      text = text.replaceAll('{{title}}', day).replaceAll('{{date:YYYY-MM-DD}}', day);
      if (/\{\{.+?\}\}/.test(text)) {
        throw new Error('Daily template contains unsupported variables.');
      }
      const fm = frontmatter(text);
      const fmDate = isoDateValue(fm.date);
      if (fm.type !== 'daily' || (fm.date !== null && fm.date !== undefined && fm.date !== '' && fmDate !== day)) {
        throw new Error('Daily template frontmatter is invalid.');
      }

      let part = '';
      for (const segment of settings.folder ? settings.folder.split('/') : []) {
        part = part ? `${part}/${segment}` : segment;
        let folder = this.app.vault.getAbstractFileByPath(part);
        if (!folder) {
          try {
            await this.app.vault.createFolder(part);
          } catch (error) {
            folder = this.app.vault.getAbstractFileByPath(part);
            if (!(folder instanceof TFolder)) throw error;
          }
          folder = this.app.vault.getAbstractFileByPath(part);
        }
        if (!(folder instanceof TFolder)) {
          throw new Error('Daily folder path points to a file instead of a directory.');
        }
      }

      file = this.app.vault.getAbstractFileByPath(path);
      if (!file) {
        try {
          file = await this.app.vault.create(path, text);
        } catch (error) {
          file = this.app.vault.getAbstractFileByPath(path);
          if (!file) throw error;
        }
      }
    }
    if (!(file instanceof TFile)) {
      throw new Error('Daily note target path is not a file.');
    }
    await this.completeDate(file, { replaceMismatched: false, addShamsiAlias: true });
    await this.app.workspace.getLeaf(false).openFile(file);
  }
}

IVIUMDates.datePair = datePair;
IVIUMDates.gregorianToJalali = gregorianToJalali;
IVIUMDates.validISO = validISO;
IVIUMDates.localToday = localToday;
IVIUMDates.isoDateValue = isoDateValue;
IVIUMDates.noteDate = noteDate;
IVIUMDates.samePersianDate = samePersianDate;
IVIUMDates.fillDates = fillDates;
IVIUMDates.vaultPath = vaultPath;
IVIUMDates.isDailyNote = isDailyNote;
IVIUMDates.appendUniqueAlias = appendUniqueAlias;
module.exports = IVIUMDates;
