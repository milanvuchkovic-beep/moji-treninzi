/* Pure data helpers: no storage, DOM, network, or changes to input objects. */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.TrackerDataTools = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';
  const HEADER = 'Date,Workout,Exercise,Set,Weight_kg,Reps,Distance_km,Duration_sec,Notes,Workout_notes,Start_time,End_time,Set_type,RPE,Superset_id';
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const object = o => o !== null && typeof o === 'object' && !Array.isArray(o);
  const text = s => typeof s === 'string' && s.trim().length > 0;
  const present = v => v !== undefined && v !== null && v !== '';
  const key = w => JSON.stringify([w.date, w.title]);
  const clone = o => JSON.parse(JSON.stringify(o));
  function validDate(s) {
    if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    const d = new Date(s + 'T00:00:00Z');
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }
  function sourceDate(s) {
    s = String(s || '').trim();
    if (/^\d{4}-\d{2}-\d{2}(?:$|[T\s])/.test(s)) return validDate(s.slice(0, 10)) ? s.slice(0, 10) : null;
    if (/^\d{5}(?:\.\d+)?$/.test(s)) return new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(s)) * 86400000).toISOString().slice(0, 10);
    const m = s.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})(?:$|\s)/);
    if (m) {
      let day = +m[1], month = +m[2];
      if (month > 12 && day <= 12) [day, month] = [month, day];
      const iso = `${m[3]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      return validDate(iso) ? iso : null;
    }
    let named = s.match(/^(?:[A-Za-z]+,\s+)?([A-Za-z]+)\s+(\d{1,2}),\s+(\d{4})(?:$|[,\s])/);
    const dayFirst = s.match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})(?:$|[,\s])/);
    if (!named && dayFirst) named = [dayFirst[0], dayFirst[2], dayFirst[1], dayFirst[3]];
    if (!named) return null;
    const months = ['jan|january','feb|february','mar|march','apr|april','may','jun|june','jul|july','aug|august','sep|sept|september','oct|october','nov|november','dec|december'];
    const month = months.findIndex(names => names.split('|').includes(named[1].toLowerCase())) + 1;
    const iso = `${named[3]}-${String(month).padStart(2, '0')}-${named[2].padStart(2, '0')}`;
    return month > 0 && validDate(iso) ? iso : null;
  }
  // RFC-style comma-separated records; line means the physical starting line, even with multiline cells.
  function parseCSV(raw) {
    const records = [], errors = [];
    let cells = [], cell = '', quoted = false, closed = false, line = 1, start = 1, startAt = 0;
    raw = String(raw == null ? '' : raw).replace(/^\uFEFF/, '');
    function finish(end) {
      cells.push(cell);
      const source = raw.slice(startAt, end);
      if (source.trim()) records.push({ cells, line: start, raw: source });
      cells = []; cell = ''; closed = false;
    }
    for (let i = 0; i < raw.length; i++) {
      const c = raw[i];
      if (quoted) {
        if (c === '"' && raw[i + 1] === '"') { cell += '"'; i++; }
        else if (c === '"') { quoted = false; closed = true; }
        else { cell += c; if (c === '\n' || (c === '\r' && raw[i + 1] !== '\n')) line++; }
      } else if (c === ',') { cells.push(cell); cell = ''; closed = false; }
      else if (c === '\r' || c === '\n') {
        finish(i); if (c === '\r' && raw[i + 1] === '\n') i++;
        line++; start = line; startAt = i + 1;
      } else if (c === '"' && !cell && !closed) quoted = true;
      else {
        if (c === '"' || (closed && !/[ \t]/.test(c))) errors.push({ code: 'CSV_QUOTE', line, message: 'Malformed CSV quoting.' });
        if (!closed || !/[ \t]/.test(c)) cell += c;
      }
    }
    if (quoted) errors.push({ code: 'CSV_QUOTE', line: start, message: 'Unclosed quoted CSV field.' });
    finish(raw.length);
    return { records, errors };
  }
  const aliases = {
    date: ['date','workout_date'], title: ['workout','title','workout_title','session','workout_name'],
    start: ['start_time','start','starttime'], exercise: ['exercise','exercise_title','exercise_name','movement'],
    weight: ['weight_kg','weight','kg'], reps: ['reps','rep','repetitions'],
    km: ['distance_km','distance','km','distance_m','distance_meters'],
    seconds: ['duration_sec','duration_seconds','duration','seconds','time_sec'], rpe: ['rpe']
  };
  function numeric(v, field, allowClock) {
    if (allowClock && /^\d+:\d{2}(?::\d{2})?(?:\.\d+)?$/.test(v)) {
      const parts = v.split(':').map(Number);
      return parts.slice(1).every(n => n < 60);
    }
    if (typeof v === 'string') {
      if (!/^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(v.trim())) return false;
      v = Number(v.trim().replace(',', '.'));
    }
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 &&
      (field !== 'reps' || Number.isInteger(v)) && (field !== 'rpe' || v <= 10);
  }
  function checkWorkouts(workouts, issue) {
    let sets = 0;
    if (!Array.isArray(workouts)) { issue('WORKOUTS_TYPE', 'Workouts must be an array.'); return 0; }
    workouts.forEach((w, wi) => {
      const at = `Workout ${wi + 1}`;
      if (!object(w)) { issue('WORKOUT_INVALID', `${at} must be an object.`); return; }
      if (!validDate(w.date)) issue('DATE_INVALID', `${at}: missing or invalid date.`);
      if (!text(w.title)) issue('TITLE_EMPTY', `${at}: missing workout title.`);
      ['notes','startTime','endTime'].forEach(f => { if (own(w, f) && w[f] !== undefined && typeof w[f] !== 'string') issue('TEXT_INVALID', `${at}: ${f} must be text.`); });
      if (own(w, 'durationMinutes') && w.durationMinutes !== undefined && !numeric(w.durationMinutes, 'seconds')) issue('NUMBER_INVALID', `${at}: invalid durationMinutes.`);
      if (!Array.isArray(w.exercises) || !w.exercises.length) { issue('EXERCISES_EMPTY', `${at}: no exercises.`); return; }
      w.exercises.forEach((e, ei) => {
        const where = `${at}, exercise ${ei + 1}`;
        if (!object(e) || !text(e.name) || !Array.isArray(e.sets) || !e.sets.length) { issue('EXERCISE_INVALID', `${where}: name and nonempty sets are required.`); return; }
        if (own(e, 'notes') && e.notes !== undefined && typeof e.notes !== 'string') issue('TEXT_INVALID', `${where}: notes must be text.`);
        e.sets.forEach((s, si) => {
          sets++;
          if (!object(s)) { issue('SET_INVALID', `${where}, set ${si + 1}: invalid set.`); return; }
          if (!['weight','reps','km','seconds'].some(f => own(s, f))) issue('SET_EMPTY', `${where}, set ${si + 1}: no measurements.`);
          ['weight','reps','km','seconds','rpe'].forEach(f => {
            if (own(s, f) && !numeric(s[f], f)) issue('NUMBER_INVALID', `${where}, set ${si + 1}: invalid ${f}.`);
          });
          ['type','notes'].forEach(f => { if (own(s, f) && typeof s[f] !== 'string') issue('TEXT_INVALID', `${where}, set ${si + 1}: invalid ${f}.`); });
          if (own(s, 'supersetId') && !(typeof s.supersetId === 'string' || (typeof s.supersetId === 'number' && Number.isFinite(s.supersetId)))) issue('SET_INVALID', `${where}, set ${si + 1}: invalid supersetId.`);
        });
      });
    });
    return sets;
  }
  function shareSet(body) {
    body = body.replace(/\s*\[[^\]]+\]\s*$/, '').trim();
    const n = '(?:\\d+(?:[.,]\\d+)?|[.,]\\d+)';
    let m = body.match(new RegExp(`^(${n})\\s*kg\\s*[x×]\\s*(${n})$`, 'i'));
    if (m) return numeric(m[1], 'weight') && numeric(m[2], 'reps');
    m = body.match(new RegExp(`^(${n})\\s*reps?$`, 'i'));
    if (m) return numeric(m[1], 'reps');
    const duration = '(?:(?:\\d+\\s*h\\s*)?(?:\\d+\\s*min\\s*)?(?:\\d+\\s*s\\s*)?)';
    m = body.match(new RegExp(`^(?:(${n})\\s*km\\s*[-–—]\\s*)?(${duration})$`, 'i'));
    return !!m && /\d/.test(m[2]) && (!m[1] || numeric(m[1], 'km'));
  }
  function diagnostics(raw, parsedWorkouts, options) {
    options = options || {};
    const errors = [], warnings = [], issues = [];
    const issue = (code, message, line, source, warning) => {
      const formatted = (line ? `Line ${line}: ` : '') + message;
      (warning ? warnings : errors).push(formatted);
      issues.push({ code, message: formatted, line: line || null, source: source === undefined ? null : source, severity: warning ? 'warning' : 'error' });
    };
    raw = String(raw == null ? '' : raw).replace(/^\uFEFF/, '');
    const parsedSets = checkWorkouts(parsedWorkouts, issue);
    let inputSets = 0;
    const csv = parseCSV(raw), first = csv.records[0];
    const names = first ? first.cells.map(c => c.trim().toLowerCase().replace(/\s+/g, '_')) : [];
    const idx = {};
    Object.keys(aliases).forEach(k => { idx[k] = names.findIndex(n => aliases[k].includes(n)); });
    const looksCsv = idx.exercise >= 0 || (idx.title >= 0 && (idx.date >= 0 || idx.start >= 0));
    if (!raw.trim()) issue('EMPTY_INPUT', 'The file or pasted text is empty.');
    else if (looksCsv) {
      csv.errors.forEach(e => issue(e.code, e.message, e.line));
      if (idx.exercise < 0 || (idx.date < 0 && idx.start < 0)) issue('CSV_HEADER', 'CSV needs exercise and date/start_time columns.', first.line);
      const groups = new Map();
      const groupKey = (date, title, name) => JSON.stringify([date, title, name]);
      const clean = s => s.replace(/\s*\n\s*/g, ' · ').replace(/[ \t]+/g, ' ').trim();
      (Array.isArray(parsedWorkouts) ? parsedWorkouts : []).filter(object).forEach(w => {
        (Array.isArray(w.exercises) ? w.exercises : []).filter(object).forEach(e => {
          const k = groupKey(w.date, w.title, e.name);
          groups.set(k, (groups.get(k) || 0) + (Array.isArray(e.sets) ? e.sets.length : 0));
        });
      });
      csv.records.slice(1).forEach(r => {
        inputSets++;
        const get = k => idx[k] >= 0 ? (r.cells[idx[k]] || '').trim() : '';
        if (r.cells.length !== names.length) issue('CSV_COLUMNS', `Expected ${names.length} columns; found ${r.cells.length}.`, r.line, r.raw);
        if (!sourceDate(get('date') || get('start'))) issue('DATE_INVALID', 'Missing or invalid workout date.', r.line, r.raw);
        if (!get('exercise')) issue('EXERCISE_EMPTY', 'Missing exercise name.', r.line, r.raw);
        const group = groupKey(sourceDate(get('date') || get('start')), clean(get('title')) || 'Workout', clean(get('exercise')));
        const remaining = groups.get(group) || 0;
        if (remaining < 1) issue('UNPARSED_ROW', 'This workout/exercise has more input rows than parsed sets; review this row.', r.line, r.raw);
        else groups.set(group, remaining - 1);
        if (!['weight','reps','km','seconds'].some(k => get(k))) issue('SET_EMPTY', 'Row has no set measurements.', r.line, r.raw);
        ['weight','reps','km','seconds','rpe'].forEach(k => {
          if (get(k) && !numeric(get(k), k, k === 'seconds')) issue('NUMBER_INVALID', `Invalid ${k}: ${get(k)}.`, r.line, r.raw);
        });
      });
    } else {
      let hasDate = false;
      const lines = raw.split(/\r\n|\n|\r/);
      lines.forEach((source, i) => {
        const s = source.trim();
        if (/\bat\s+\d|^[A-Za-z]+,?\s+[A-Za-z]*\s*\d{1,2},\s*\d{4}|^\d{4}-\d{2}-\d{2}/i.test(s)) {
          hasDate = /^(?:[A-Za-z]+,\s+)?[A-Za-z]+\s+\d{1,2},\s+\d{4}\s+at\s+(?:(?:0?[1-9]|1[0-2]):[0-5]\d\s*[ap]\.?m\.?|(?:[01]?\d|2[0-3]):[0-5]\d)$/i.test(s) && sourceDate(s);
          if (!hasDate) issue('SHARE_DATE', 'Unsupported share date/time; use a valid 12-hour or 24-hour time.', i + 1, source);
        }
        if (/^(workout|trening)\s*:/i.test(s)) {
          const d = s.match(/\d{4}-\d{2}-\d{2}|\d{1,2}[./]\d{1,2}[./]\d{4}/);
          hasDate = !!d && sourceDate(d[0]);
          if (!hasDate) issue('SHARE_DATE', 'Missing or invalid workout date.', i + 1, source);
        }
        const set = s.match(/^Set\s+(\d+)\s*:(.*)$/i);
        if (set) {
          inputSets++;
          if (!hasDate) issue('SHARE_DATE_MISSING', 'Set has no supported workout date above it.', i + 1, source);
          if (+set[1] < 1 || !shareSet(set[2].trim())) issue('SHARE_SET', 'Malformed or unsupported set; nothing on this line may be silently discarded.', i + 1, source);
        } else if (/^Set\b/i.test(s)) issue('SHARE_SET', 'Malformed set line; expected “Set n: …”.', i + 1, source);
      });
      if (!inputSets) issue('UNSUPPORTED_INPUT', 'No supported CSV rows or Hevy set lines were found.');
    }
    if (!inputSets) issue('NO_SETS', 'No input sets were found.');
    if (inputSets !== parsedSets) issue('SET_COUNT_MISMATCH', `Input contains ${inputSets} sets/rows, but only ${parsedSets} sets were parsed. Nothing has been saved.`);
    if (!Array.isArray(parsedWorkouts) || !parsedWorkouts.length || !parsedSets) issue('NO_WORKOUTS', 'No complete workouts were parsed.');
    const existing = new Set((Array.isArray(options.existingWorkouts) ? options.existingWorkouts : []).filter(object).map(key));
    const seen = new Set(); let replacements = 0;
    (Array.isArray(parsedWorkouts) ? parsedWorkouts : []).filter(object).forEach(w => {
      const k = key(w);
      if (seen.has(k)) issue('DUPLICATE_WORKOUT', `Repeated workout: ${w.title} (${w.date}); review before replacing.`, null, undefined, true);
      else if (existing.has(k)) replacements++;
      seen.add(k);
    });
    if (replacements) issue('REPLACEMENTS', `${replacements} existing workout(s) with the same date and title would be replaced, not appended.`, null, undefined, true);
    return { errors, warnings, issues, inputSets, parsedSets, workouts: Array.isArray(parsedWorkouts) ? parsedWorkouts.length : 0, replacements, validForSave: errors.length === 0 };
  }
  function validateBackup(value) {
    const errors = [], fail = (code, message) => errors.push(`${code}: ${message}`);
    if (!object(value) || value.version !== 1 || !object(value.data) || !text(value.date) || !Number.isFinite(Date.parse(value.date))) fail('BACKUP_FORMAT', 'Expected version 1, an export date, and a data object.');
    if (!errors.length) {
      checkWorkouts(value.data.workouts, fail);
      if (!Array.isArray(value.data.bodyLog)) fail('BODY_LOG_TYPE', 'bodyLog must be an array.');
      else value.data.bodyLog.forEach((row, i) => {
        if (!object(row) || !validDate(row.date)) { fail('BODY_DATE', `Measurement ${i + 1} has an invalid date.`); return; }
        const fields = ['weight','waist','arm','leg'];
        if (!fields.some(k => present(row[k]))) fail('BODY_EMPTY', `Measurement ${i + 1} has no values.`);
        fields.forEach(k => { if (present(row[k]) && !numeric(row[k], k)) fail('BODY_NUMBER', `Measurement ${i + 1}: invalid ${k}.`); });
      });
    }
    if (errors.length) return { valid: false, errors };
    try { return { valid: true, errors: [], workouts: clone(value.data.workouts), bodyLog: clone(value.data.bodyLog) }; }
    catch (_) { return { valid: false, errors: ['BACKUP_FORMAT: Backup must contain JSON-serializable data.'] }; }
  }
  function exportJSON(workouts, bodyLog) {
    const backup = { version: 1, date: new Date().toISOString(), data: { workouts, bodyLog } };
    const checked = validateBackup(backup);
    if (!checked.valid) throw new TypeError(checked.errors.join('\n'));
    return JSON.stringify({ version: 1, date: backup.date, data: { workouts: checked.workouts, bodyLog: checked.bodyLog } }, null, 2);
  }
  function exportCSV(workouts) {
    const errors = []; checkWorkouts(workouts, (_, m) => errors.push(m));
    if (errors.length) throw new TypeError(errors.join('\n'));
    const rows = [HEADER];
    const cell = value => {
      if (value === undefined || value === null) return '';
      let s = String(value);
      if (typeof value === 'string' && (/^[\t\r\n]/.test(s) || /^\s*[=+@-]/.test(s))) s = "'" + s;
      return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    workouts.forEach(w => w.exercises.forEach(e => e.sets.forEach((s, i) => {
      rows.push([w.date,w.title,e.name,i + 1,s.weight,s.reps,s.km,s.seconds,e.notes,w.notes,w.startTime,w.endTime,s.type,s.rpe,s.supersetId].map(cell).join(','));
    })));
    return rows.join('\r\n') + '\r\n';
  }
  function fingerprintWorkout(w) {
    function pick(o, fields) {
      const result = {};
      fields.forEach(k => { if (own(o, k) && o[k] !== undefined && !(k === 'type' && o[k] === 'normal')) result[k] = o[k]; });
      return result;
    }
    const result = pick(w, ['date','title','notes','startTime','endTime','durationMinutes']);
    result.exercises = (w.exercises || []).map(e => Object.assign(pick(e, ['name','notes']), {
      sets: (e.sets || []).map(s => pick(s, ['weight','reps','km','seconds','type','rpe','supersetId','notes']))
    }));
    return JSON.stringify(result);
  }
  return Object.freeze({ diagnostics, exportJSON, exportCSV, validateBackup, fingerprintWorkout, parseCSV });
});
