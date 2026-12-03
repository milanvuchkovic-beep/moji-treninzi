/* Revision protocol and durable mutation protection. No DOM, transport, or credentials. */
(function (root, factory) {
  'use strict';
  const tools = typeof module === 'object' && module.exports ? require('./data-tools.js') : root && root.TrackerDataTools;
  const api = factory(tools);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.TrackerProtocol = api;
})(typeof window !== 'undefined' ? window : null, function (tools) {
  'use strict';
  const KEY = 'milan-tracker-mutations-v1';
  const HEADER = 'Date,Workout,Exercise,Set,Weight_kg,Reps,Distance_km,Duration_sec,Notes,Workout_notes,Start_time,End_time,Set_type,RPE,Superset_id';
  const PROTOCOL_HEADER = HEADER + ',Workout_id,Revision,Deleted,Updated_at,Operation_id,Set_count,Operation_hash';
  const IMPORT_HEADER = HEADER + ',Workout_id,Revision';
  // Only this parser can supply readback evidence. Public receipt-shaped objects
  // are not evidence of the rows or historical payload they claim to describe.
  const snapshotProofs = new WeakMap();
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const object = o => o !== null && typeof o === 'object' && !Array.isArray(o);
  const text = s => typeof s === 'string' && s.trim().length > 0;
  const integer = n => Number.isSafeInteger(n) && n >= 0;
  const copy = o => JSON.parse(JSON.stringify(o));
  const fail = message => { throw new TypeError(message); };
  function stableId(workout) {
    if (!object(workout)) return fail('A workout is required.');
    if (text(workout.workoutId)) return workout.workoutId;
    if (!text(workout.date) || !text(workout.title)) return fail('Workout date and title are required for legacy identity.');
    return 'legacy:' + workout.date + ':' + encodeURIComponent(workout.title);
  }
  function revision(workout) { return workout && integer(workout.revision) ? workout.revision : 0; }
  function validDate(s) {
    if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    const d = new Date(s + 'T00:00:00Z');
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }
  function keys(value, allowed, label) {
    if (!object(value) || Object.keys(value).some(k => !allowed.includes(k))) fail('Invalid ' + label + ' fields.');
  }
  // Reject data JSON would silently alter, including undefined, nonfinite numbers and cycles.
  function jsonValue(value, seen) {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
    if (typeof value === 'number' && Number.isFinite(value)) return;
    if (typeof value !== 'object') return fail('State must contain JSON-safe values.');
    seen = seen || new Set();
    if (seen.has(value)) fail('State must not contain cycles.');
    if (!Array.isArray(value) && !object(value)) fail('Invalid JSON object.');
    if (Object.prototype.toString.call(value) !== (Array.isArray(value) ? '[object Array]' : '[object Object]')) fail('Invalid JSON object.');
    seen.add(value);
    if (Array.isArray(value)) for (let i = 0; i < value.length; i++) if (!own(value, i)) fail('State must not contain sparse arrays.');
    Object.keys(value).forEach(k => { if (['__proto__', 'constructor', 'prototype'].includes(k)) fail('Unsafe state field.'); jsonValue(value[k], seen); });
    seen.delete(value);
  }
  // Phase 2 cache freshness and undefined optional UI fields are not protocol
  // data. Normalize only at external workout boundaries, never on state load.
  function externalWorkout(workout) {
    const seen = new Set();
    function clean(value, top) {
      if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
      if (typeof value === 'number' && Number.isFinite(value)) return value;
      if (typeof value !== 'object') return fail('Workouts must contain JSON-safe values.');
      if (seen.has(value)) fail('Workouts must not contain cycles.');
      const array = Array.isArray(value);
      if (Object.prototype.toString.call(value) !== (array ? '[object Array]' : '[object Object]')) fail('Invalid JSON object.');
      seen.add(value);
      const result = array ? [] : {};
      if (array) for (let i = 0; i < value.length; i++) if (!own(value, i)) fail('Workouts must not contain sparse arrays.');
      Object.keys(value).forEach(k => {
        if (['__proto__', 'constructor', 'prototype'].includes(k)) fail('Unsafe state field.');
        if (value[k] === undefined && !array) return;
        const cleaned = clean(value[k], false);
        if (!(top && k === 'freshUntil')) result[k] = cleaned;
      });
      seen.delete(value);
      return result;
    }
    return clean(workout, true);
  }
  function setCount(w) { return w.exercises.reduce((n, e) => n + e.sets.length, 0); }
  function validateWorkout(w) {
    jsonValue(w);
    keys(w, ['id', 'workoutId', 'revision', 'date', 'title', 'exercises', 'notes', 'startTime', 'endTime', 'durationMinutes'], 'workout');
    if (!validDate(w.date) || !text(w.title) || !Array.isArray(w.exercises) || !w.exercises.length) fail('Invalid workout date, title or exercises.');
    if (own(w, 'id') && !text(w.id) || own(w, 'workoutId') && !text(w.workoutId) || own(w, 'revision') && !integer(w.revision)) fail('Invalid workout identity or revision.');
    w.exercises.forEach(e => {
      keys(e, ['name', 'notes', 'sets'], 'exercise');
      if (!text(e.name) || !Array.isArray(e.sets) || !e.sets.length) fail('Exercises require a name and sets.');
      e.sets.forEach(s => keys(s, ['weight', 'reps', 'km', 'seconds', 'type', 'rpe', 'supersetId', 'notes'], 'set'));
    });
    if (!tools || typeof tools.validateBackup !== 'function') fail('TrackerDataTools is required.');
    const checked = tools.validateBackup({ version: 1, date: '2000-01-01T00:00:00Z', data: { workouts: [w], bodyLog: [] } });
    if (!checked.valid) fail(checked.errors.join('\n'));
    return w;
  }
  function normalizedWorkout(w, id, rev) {
    w = externalWorkout(w);
    validateWorkout(w);
    if (own(w, 'workoutId') && w.workoutId !== id) fail('Workout ID does not match operation.');
    return Object.assign(copy(w), { id, workoutId: id, revision: rev });
  }
  // Lossless quoting for internal parsing, not spreadsheet-formula escaping.
  const csvCell = v => /[",\r\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v);
  const csv15 = rows => HEADER + '\r\n' + rows.map(r => r.slice(0, 15).map(csvCell).join(',')).join('\r\n') + (rows.length ? '\r\n' : '');
  function rowPayload(rows) {
    // The app serializer writes "normal" for an absent/blank type; its parser
    // omits that default. No other text or payload cell is interchangeable.
    return JSON.stringify(rows.map(row => row.slice(0, 15).map((v, i) => i === 12 && v === 'normal' ? '' : [3, 4, 5, 6, 7, 13].includes(i) && v !== '' ? String(Number(v)) : String(v))));
  }
  function workoutPayload(w) {
    const value = (o, k) => own(o, k) ? o[k] : '';
    return rowPayload(w.exercises.flatMap(e => e.sets.map((s, index) => [w.date, w.title, e.name, index + 1,
      value(s, 'weight'), value(s, 'reps'), value(s, 'km'), value(s, 'seconds'), value(e, 'notes'), value(w, 'notes'),
      value(w, 'startTime'), value(w, 'endTime'), value(s, 'type'), value(s, 'rpe'), value(s, 'supersetId')])));
  }
  function comparableCSV(w) {
    const normalized = copy(w);
    normalized.exercises.forEach(e => e.sets.forEach(s => { if (s.type === 'normal') delete s.type; }));
    return tools.exportCSV([normalized]);
  }
  function parseActive(rows, id, rev, parseHevyRaw) {
    const raw = csv15(rows), workouts = parseHevyRaw(raw);
    if (!Array.isArray(workouts) || workouts.length !== 1) fail('Each workout revision must parse as exactly one workout.');
    const w = externalWorkout(workouts[0]);
    validateWorkout(w);
    if (setCount(w) !== rows.length) fail('Incomplete workout revision: parsed set count does not match rows.');
    const diagnostics = tools.diagnostics(raw, [w]);
    if (!diagnostics.validForSave) fail(diagnostics.errors.join('\n'));
    return normalizedWorkout(w, id || stableId(w), rev);
  }
  function parseSnapshot(csv, parseHevyRaw) {
    if (!tools || typeof tools.parseCSV !== 'function') fail('TrackerDataTools is required.');
    if (typeof parseHevyRaw !== 'function') fail('A workout parser is required.');
    const parsed = tools.parseCSV(csv);
    if (parsed.errors.length) fail(parsed.errors.map(e => 'Line ' + e.line + ': ' + e.message).join('\n'));
    if (!parsed.records.length) fail('CSV header is missing.');
    const header = parsed.records[0].cells.map(s => s.trim().toLowerCase().replace(/\s+/g, '_'));
    const canonical = PROTOCOL_HEADER.toLowerCase().split(',');
    const protocol = header.length === 22 ? 2 : 1;
    if (!(header.length >= 9 && header.length <= 15 || header.length === 22) || header.some((h, i) => h !== canonical[i])) fail('Invalid workout CSV header.');
    const versions = new Map(), legacyRows = new Map(), operations = new Map();
    function addVersion(id, rev, deleted, count, metadata, row) {
      if (!versions.has(id)) versions.set(id, new Map());
      const group = versions.get(id);
      let v = group.get(rev);
      if (!v) { v = { id, revision: rev, deleted, count, metadata, rows: [] }; group.set(rev, v); }
      if (v.deleted !== deleted || v.count !== count || JSON.stringify(v.metadata) !== JSON.stringify(metadata)) fail('Inconsistent revision metadata.');
      v.rows.push(row);
    }
    parsed.records.slice(1).forEach(record => {
      if (record.cells.length !== header.length) fail('Line ' + record.line + ': CSV column count mismatch.');
      const row = record.cells.slice();
      while (row.length < 15) row.push('');
      const id = protocol === 2 ? row[15] : '';
      if (!id) {
        if (protocol === 2 && !(row[16] === '' || row[16] === '0') || protocol === 2 && !(row[17] === '' || /^false$/i.test(row[17])) || protocol === 2 && row.slice(18).some(s => s !== '')) fail('Legacy rows cannot carry revision metadata without an ID.');
        const key = JSON.stringify([row[0], row[1]]);
        if (!legacyRows.has(key)) legacyRows.set(key, []);
        legacyRows.get(key).push(row.slice(0, 15));
        return;
      }
      if (!text(id) || id !== id.trim()) fail('Invalid workout ID.');
      const number = (s, label) => { if (!/^\d+$/.test(s) || !integer(Number(s))) fail('Invalid ' + label + '.'); return Number(s); };
      const rev = number(row[16], 'revision'), count = number(row[20], 'Set_count');
      if (!/^(?:true|false)$/i.test(row[17])) fail('Invalid Deleted metadata.');
      const deleted = /^true$/i.test(row[17]);
      if (!text(row[18]) || !Number.isFinite(Date.parse(row[18])) || !text(row[19]) || !text(row[21])) fail('Missing or invalid revision metadata.');
      if (!validDate(row[0]) || !text(row[1])) fail('Revision requires an ISO date and title.');
      if (deleted ? count !== 0 || row[2] !== '' || row.slice(3, 9).some(s => s !== '') || row.slice(12, 15).some(s => s !== '') : count < 1 || !text(row[2])) fail('Invalid revision set count or tombstone payload.');
      const operationKey = JSON.stringify([id, rev]);
      if (operations.has(row[19]) && operations.get(row[19]) !== operationKey) fail('Operation ID reused across revisions.');
      operations.set(row[19], operationKey);
      // Session fields as well as all seven metadata cells must agree across a revision.
      addVersion(id, rev, deleted, count, [row[0], row[1], row[9], row[10], row[11], ...row.slice(15)], row.slice(0, 15));
    });
    const mergedLegacy = new Map();
    legacyRows.forEach(rows => {
      const w = parseActive(rows, null, 0, parseHevyRaw), id = stableId(w);
      if (!mergedLegacy.has(id)) mergedLegacy.set(id, []);
      mergedLegacy.get(id).push(...rows);
    });
    mergedLegacy.forEach((rows, id) => {
      if (versions.has(id) && versions.get(id).has(0)) fail('Duplicate legacy revision.');
      addVersion(id, 0, false, rows.length, [], rows);
      // addVersion takes one row; legacy groups already contain all rows.
      versions.get(id).get(0).rows = rows;
    });
    const workouts = [], tombstones = [], activeRows = [], receipts = [], proofs = [];
    versions.forEach(group => {
      const ordered = Array.from(group.values()).sort((a, b) => a.revision - b.revision);
      let lastActive = null;
      ordered.forEach(v => {
        if (v.deleted) {
          if (v.rows.length !== 1 || v.count !== 0) fail('Incomplete tombstone revision.');
        } else {
          if (v.rows.length !== v.count) fail('Incomplete workout revision: Set_count does not match rows.');
          v.workout = parseActive(v.rows, v.id, v.revision, parseHevyRaw);
          lastActive = v.workout;
        }
        if (v.metadata.length) {
          const result = { opId: v.metadata[9], id: v.id, revision: v.revision, deleted: v.deleted, setCount: v.count };
          receipts.push(result);
          proofs.push({ result: copy(result), workout: v.deleted ? null : copy(v.workout), payload: rowPayload(v.rows), date: v.rows[0][0], title: v.rows[0][1] });
        }
        v.lastActive = lastActive;
      });
      const latest = ordered[ordered.length - 1];
      if (latest.deleted) tombstones.push({ workoutId: latest.id, revision: latest.revision, date: latest.rows[0][0], title: latest.rows[0][1], workout: latest.lastActive ? copy(latest.lastActive) : null });
      else { workouts.push(latest.workout); activeRows.push(...latest.rows); }
    });
    const snapshot = { workouts, tombstones, operations: receipts, validationCsv: csv15(activeRows), protocol };
    snapshotProofs.set(snapshot, { signature: JSON.stringify(snapshot), operations: proofs });
    return snapshot;
  }
  // Escape ID formulas, and double an existing leading apostrophe so IDs round
  // trip without confusing an original apostrophe with our safety prefix.
  const exportId = id => /^(?:'|\s*[=+\-@])/.test(id) ? "'" + id : id;
  const importId = id => /^'(?:'|\s*[=+\-@])/.test(id) ? id.slice(1) : id;
  function exportCSV(workouts) {
    if (!Array.isArray(workouts)) fail('Workouts must be an array.');
    const rows = [], ids = new Set();
    workouts.forEach(input => {
      const cleaned = externalWorkout(input), id = stableId(cleaned);
      if (id !== id.trim() || ids.has(id)) fail('Invalid or duplicate workout ID.');
      ids.add(id);
      const w = normalizedWorkout(cleaned, id, revision(cleaned));
      // Existing helper owns safe text/formula escaping for the original cells.
      const parsed = tools.parseCSV(tools.exportCSV([w]));
      if (parsed.errors.length || parsed.records.length !== setCount(w) + 1) fail('Incomplete CSV export.');
      parsed.records.slice(1).forEach(record => {
        if (record.cells.length !== 15) fail('Invalid CSV export column count.');
        rows.push(record.cells.concat([exportId(id), String(w.revision)]));
      });
    });
    return IMPORT_HEADER + '\r\n' + rows.map(row => row.map(csvCell).join(',')).join('\r\n') + (rows.length ? '\r\n' : '');
  }
  function parseImportCSV(raw, parseHevyRaw) {
    if (typeof parseHevyRaw !== 'function') fail('A workout parser is required.');
    const parsed = tools.parseCSV(raw);
    if (parsed.errors.length) fail(parsed.errors.map(e => 'Line ' + e.line + ': ' + e.message).join('\n'));
    if (!parsed.records.length) fail('CSV header is missing.');
    const header = parsed.records[0].cells.map(s => s.trim().toLowerCase().replace(/\s+/g, '_'));
    if (header.length !== 17 || header.some((h, i) => h !== IMPORT_HEADER.toLowerCase().split(',')[i])) fail('Invalid portable workout CSV header.');
    const groups = new Map(), activeRows = [];
    parsed.records.slice(1).forEach(record => {
      const row = record.cells;
      if (row.length !== 17) fail('Line ' + record.line + ': CSV column count mismatch.');
      const id = importId(row[15]);
      if (!text(id) || id !== id.trim()) fail('Invalid workout ID.');
      if (!/^\d+$/.test(row[16]) || !integer(Number(row[16]))) fail('Invalid revision.');
      const rev = Number(row[16]), metadata = JSON.stringify([row[0], row[1], row[9], row[10], row[11]]);
      if (!groups.has(id)) groups.set(id, { id, revision: rev, metadata, rows: [] });
      const group = groups.get(id);
      if (group.revision !== rev || group.metadata !== metadata) fail('Inconsistent portable workout revision or metadata.');
      group.rows.push(row.slice(0, 15));
      activeRows.push(row.slice(0, 15));
    });
    const workouts = Array.from(groups.values(), group => parseActive(group.rows, group.id, group.revision, parseHevyRaw));
    return { workouts, validationCsv: csv15(activeRows) };
  }
  function validateRecord(r) {
    keys(r, ['id', 'revision', 'deleted', 'workout', 'date', 'title'], 'remote record');
    if (!text(r.id) || !integer(r.revision) || typeof r.deleted !== 'boolean' || !validDate(r.date) || !text(r.title)) fail('Invalid remote record.');
    if (r.deleted && r.revision === 0) fail('A tombstone must follow an active revision.');
    if (r.workout !== null) {
      validateWorkout(r.workout);
      if (r.workout.workoutId !== r.id || r.workout.id !== r.id || !integer(r.workout.revision) || (r.deleted ? r.workout.revision >= r.revision : r.workout.revision !== r.revision)) fail('Invalid remote workout revision.');
      if (!r.deleted && (r.date !== r.workout.date || r.title !== r.workout.title)) fail('Inconsistent remote workout.');
    } else if (!r.deleted) fail('Active record is missing its workout.');
  }
  function validateEntry(e) {
    keys(e, ['id', 'opId', 'op', 'expectedRevision', 'workout', 'before', 'state', 'revision', 'error', 'currentRevision', 'currentDeleted', 'conflicts'], 'mutation');
    if (!text(e.id) || !text(e.opId) || !['upsert', 'delete', 'restore'].includes(e.op) || !integer(e.expectedRevision) || e.expectedRevision === Number.MAX_SAFE_INTEGER || !['local', 'sent', 'confirmed', 'conflict', 'error'].includes(e.state)) fail('Invalid mutation.');
    ['workout', 'before'].forEach(k => {
      if (!own(e, k)) fail('Mutation snapshots are required.');
      if (e[k] !== null) {
        validateWorkout(e[k]);
        if (e[k].workoutId !== e.id || e[k].id !== e.id || !integer(e[k].revision) || e[k].revision > e.expectedRevision) fail('Invalid mutation snapshot identity or revision.');
      }
    });
    if (e.op !== 'delete' && !e.workout || e.op === 'delete' && !e.before && !e.workout) fail('Mutation is missing its workout snapshot.');
    if (e.workout && e.workout.revision !== e.expectedRevision) fail('Draft revision must equal expectedRevision.');
    if (e.state === 'confirmed' ? e.revision !== e.expectedRevision + 1 : own(e, 'revision')) fail('Invalid confirmed revision.');
    if (own(e, 'error') && typeof e.error !== 'string' || own(e, 'currentRevision') && !integer(e.currentRevision) || own(e, 'currentDeleted') && typeof e.currentDeleted !== 'boolean') fail('Invalid mutation status metadata.');
    if (own(e, 'currentRevision') !== own(e, 'currentDeleted')) fail('Incomplete conflict metadata.');
    if (e.state === 'confirmed' && ['error', 'currentRevision', 'currentDeleted', 'conflicts'].some(k => own(e, k))) fail('Confirmed mutations cannot retain pending error metadata.');
    if (own(e, 'conflicts')) {
      if (!Array.isArray(e.conflicts) || e.conflicts.length !== 1) fail('Invalid mutation conflicts.');
      e.conflicts.forEach(c => {
        keys(c, ['id', 'currentRevision', 'deleted'], 'conflict');
        if (c.id !== e.id || !integer(c.currentRevision) || typeof c.deleted !== 'boolean' || c.currentRevision !== e.currentRevision || c.deleted !== e.currentDeleted) fail('Invalid mutation conflict.');
      });
    }
  }
  function validateState(value) {
    jsonValue(value);
    keys(value, ['version', 'entries', 'records'], 'mutation state');
    if (value.version !== 1 || !Array.isArray(value.entries) || !Array.isArray(value.records)) fail('Invalid mutation state schema.');
    const ids = new Set(), opIds = new Set(), records = new Map();
    value.records.forEach(r => { validateRecord(r); if (records.has(r.id)) fail('Duplicate remote record.'); records.set(r.id, r); });
    value.entries.forEach(e => {
      validateEntry(e);
      if (ids.has(e.id) || opIds.has(e.opId)) fail('Duplicate mutation identity.');
      ids.add(e.id); opIds.add(e.opId);
      if (e.state === 'confirmed') {
        const r = records.get(e.id);
        if (!r || r.revision < e.revision || r.revision === e.revision && r.deleted !== (e.op === 'delete')) fail('Confirmed mutation has no durable revision floor.');
      }
    });
    return value;
  }
  function activeRecord(w) { return { id: stableId(w), revision: revision(w), deleted: false, workout: copy(w), date: w.date, title: w.title }; }
  function tombstoneRecord(t) {
    if (!object(t) || !text(t.workoutId) || !integer(t.revision)) fail('Invalid tombstone.');
    const w = t.workout === undefined || t.workout === null ? null : normalizedWorkout(t.workout, t.workoutId, revision(t.workout));
    const r = { id: t.workoutId, revision: t.revision, deleted: true, workout: w, date: t.date, title: t.title };
    validateRecord(r);
    return r;
  }
  // Keep the last active payload for undo, even when a later tombstone omits it.
  function mergeRecord(records, incoming) {
    const index = records.findIndex(r => r.id === incoming.id), previous = index < 0 ? null : records[index];
    if (previous && previous.revision > incoming.revision) return;
    if (previous && previous.revision === incoming.revision) {
      if (previous.deleted !== incoming.deleted) fail('Inconsistent data for an existing revision.');
      if (previous.deleted && incoming.workout && (!previous.workout || incoming.workout.revision > previous.workout.revision)) records[index].workout = copy(incoming.workout);
      return;
    }
    incoming = copy(incoming);
    if (incoming.deleted && previous && previous.workout && (!incoming.workout || previous.workout.revision > incoming.workout.revision)) incoming.workout = copy(previous.workout);
    if (index < 0) records.push(incoming); else records[index] = incoming;
  }
  function create(storage) {
    let state = { version: 1, entries: [], records: [] }, loadError = '';
    try {
      if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') fail('Persistent storage is unavailable.');
      const raw = storage.getItem(KEY);
      if (raw !== null && raw !== undefined) state = copy(validateState(JSON.parse(raw)));
    } catch (error) { loadError = String(error.message || error); }
    function writable() { if (loadError) throw new Error('Mutation storage is blocked: ' + loadError); }
    function persist(next) {
      writable(); validateState(next);
      try { storage.setItem(KEY, JSON.stringify(next)); }
      catch (error) { loadError = String(error.message || error); throw error; }
      state = next; // Persist BEFORE changing any in-memory state or caller-visible data.
    }
    const list = () => copy(state.entries);
    function stage(op) {
      writable();
      keys(op, ['id', 'opId', 'op', 'expectedRevision', 'workout', 'before'], 'operation');
      if (!text(op.id) || !text(op.opId) || !integer(op.expectedRevision) || op.expectedRevision === Number.MAX_SAFE_INTEGER || !['upsert', 'delete', 'restore'].includes(op.op)) fail('Invalid operation.');
      const previous = state.entries.find(e => e.id === op.id), remote = state.records.find(r => r.id === op.id);
      if (previous && previous.state !== 'confirmed') fail('This workout already has an unconfirmed operation; retry or discard it first.');
      if (state.entries.some(e => e.opId === op.opId)) fail('Operation ID has already been used.');
      if (remote && op.expectedRevision !== remote.revision) fail('Operation expectedRevision must match the latest known revision.');
      if (remote && (op.op === 'restore' ? !remote.deleted : remote.deleted)) fail('Operation does not match the latest known deletion state.');
      const before = op.before == null ? (remote && remote.workout ? copy(remote.workout) : null) : normalizedWorkout(op.before, op.id, revision(op.before));
      const workout = op.workout == null ? null : normalizedWorkout(op.workout, op.id, op.expectedRevision);
      const entry = { id: op.id, opId: op.opId, op: op.op, expectedRevision: op.expectedRevision, workout, before, state: 'local' };
      validateEntry(entry);
      const next = copy(state);
      next.entries = next.entries.filter(e => e.id !== op.id);
      next.entries.push(entry);
      if (!remote && before && (op.op === 'restore' || before.revision === op.expectedRevision)) {
        mergeRecord(next.records, { id: op.id, revision: op.expectedRevision, deleted: op.op === 'restore', workout: before, date: before.date, title: before.title });
      }
      persist(next);
      return copy(entry);
    }
    function mark(opIds, status, detail) {
      writable();
      if (!Array.isArray(opIds) || !opIds.every(text)) fail('mark requires operation IDs.');
      if (status === 'confirmed') {
        const results = Array.isArray(detail) ? detail : [detail];
        if (results.some(r => !object(r) || !opIds.includes(r.opId))) fail('Confirmation results must match the requested operation IDs.');
        return confirm(results);
      }
      if (!['local', 'sent', 'conflict', 'error'].includes(status)) fail('Invalid mutation state.');
      const next = copy(state); let changed = false;
      next.entries.forEach(e => {
        if (!opIds.includes(e.opId) || e.state === 'confirmed') return;
        e.state = status;
        if (detail !== undefined) {
          if (typeof detail === 'string') e.error = detail.slice(0, 1000);
          else if (object(detail)) {
            e.error = String(detail.error || detail.message || detail.code || '').slice(0, 1000);
            const conflict = Array.isArray(detail.conflicts) ? detail.conflicts.find(c => c.id === e.id) : detail;
            if (conflict && own(conflict, 'currentRevision')) {
              if (!integer(conflict.currentRevision) || typeof conflict.deleted !== 'boolean') fail('Invalid conflict metadata.');
              e.currentRevision = conflict.currentRevision; e.currentDeleted = conflict.deleted;
              e.conflicts = [{ id: e.id, currentRevision: conflict.currentRevision, deleted: conflict.deleted }];
            }
          } else fail('Invalid mutation error.');
        } else if (status !== 'conflict') delete e.error;
        changed = true;
      });
      if (changed) persist(next);
      return list();
    }
    function confirm(results) {
      writable();
      if (!Array.isArray(results)) fail('Confirmation results must be an array.');
      const next = copy(state), seen = new Set(); let changed = false;
      results.forEach(result => {
        keys(result, ['opId', 'id', 'revision', 'deleted', 'setCount'], 'confirmation result');
        if (!text(result.opId) || !text(result.id) || !integer(result.revision) || typeof result.deleted !== 'boolean' || !integer(result.setCount) || seen.has(result.opId)) fail('Invalid or duplicate confirmation result.');
        seen.add(result.opId);
        const e = next.entries.find(item => item.opId === result.opId);
        if (!e) return; // A receipt for another queue never acknowledges this one.
        if (result.id !== e.id || result.revision !== e.expectedRevision + 1 || result.deleted !== (e.op === 'delete') || result.setCount !== (e.op === 'delete' ? 0 : setCount(e.workout))) fail('Confirmation does not match the staged operation.');
        const w = e.op === 'delete' ? (e.before || e.workout) : normalizedWorkout(e.workout, e.id, result.revision);
        mergeRecord(next.records, { id: e.id, revision: result.revision, deleted: result.deleted, workout: copy(w), date: w.date, title: w.title });
        e.state = 'confirmed'; e.revision = result.revision;
        delete e.error; delete e.currentRevision; delete e.currentDeleted; delete e.conflicts;
        changed = true;
      });
      if (changed) persist(next);
      return list();
    }
    function observe(snapshot) {
      writable();
      if (!object(snapshot) || !Array.isArray(snapshot.workouts) || !Array.isArray(snapshot.tombstones)) fail('A complete snapshot is required.');
      const proof = snapshotProofs.get(snapshot);
      const verified = proof && proof.signature === JSON.stringify(snapshot) ? proof.operations : [];
      const incoming = [], ids = new Set();
      snapshot.workouts.forEach(w => {
        const id = stableId(w), r = activeRecord(normalizedWorkout(w, id, revision(w)));
        incoming.push(r);
      });
      snapshot.tombstones.forEach(t => incoming.push(tombstoneRecord(t)));
      incoming.forEach(r => { validateRecord(r); if (ids.has(r.id)) fail('Snapshot contains a duplicate workout ID.'); ids.add(r.id); });
      const next = copy(state);
      incoming.forEach(r => mergeRecord(next.records, r));
      next.entries.forEach(e => {
        const r = next.records.find(item => item.id === e.id);
        if (e.state !== 'confirmed' && verified.some(v => {
          const result = v.result;
          if (result.opId !== e.opId || result.id !== e.id || result.revision !== e.expectedRevision + 1 || result.deleted !== (e.op === 'delete') || result.setCount !== (e.op === 'delete' ? 0 : setCount(e.workout))) return false;
          if (e.op === 'delete') {
            const marker = e.before || e.workout;
            return marker.date === v.date && marker.title === v.title;
          }
          return workoutPayload(e.workout) === v.payload && comparableCSV(e.workout) === comparableCSV(v.workout);
        })) {
          // Incoming records already carry the highest revision. Historical own
          // operations acknowledge the draft but never roll that floor back.
          e.state = 'confirmed'; e.revision = e.expectedRevision + 1;
          delete e.error; delete e.currentRevision; delete e.currentDeleted; delete e.conflicts;
        }
        if (e.state !== 'confirmed' && r && r.revision > e.expectedRevision) {
          e.state = 'conflict'; e.currentRevision = r.revision; e.currentDeleted = r.deleted;
          e.error = 'A newer remote revision exists. The local draft has been preserved.';
          e.conflicts = [{ id: e.id, currentRevision: r.revision, deleted: r.deleted }];
        }
      });
      if (JSON.stringify(next) !== JSON.stringify(state)) persist(next);
      return list();
    }
    function overlay(workouts) {
      if (!Array.isArray(workouts)) fail('Workouts must be an array.');
      const merged = new Map();
      workouts.forEach(w => {
        const id = stableId(w), normalized = normalizedWorkout(w, id, revision(w)), old = merged.get(id);
        if (!old || revision(old) < normalized.revision) merged.set(id, normalized);
      });
      state.records.forEach(r => {
        const old = merged.get(r.id);
        if (!old || r.revision >= revision(old)) {
          if (r.deleted) merged.delete(r.id); else merged.set(r.id, copy(r.workout));
        }
      });
      state.entries.forEach(e => {
        if (e.state === 'confirmed') return; // Its durable record already supplies the revision floor.
        if (e.op === 'delete') merged.delete(e.id);
        else merged.set(e.id, copy(e.workout)); // Never silently replace a draft, including a conflicted one.
      });
      return copy(Array.from(merged.values()));
    }
    function deleted() {
      const trash = new Map();
      state.records.filter(r => r.deleted).forEach(r => {
        const e = state.entries.find(e => e.id === r.id && e.state === 'confirmed' && e.revision === r.revision && e.op === 'delete');
        const item = { id: r.id, revision: r.revision, workout: copy(r.workout), state: e ? 'confirmed' : 'remote' };
        if (e) item.entry = copy(e);
        trash.set(r.id, item);
      });
      state.entries.filter(e => e.state !== 'confirmed').forEach(e => {
        if (e.op !== 'delete') { trash.delete(e.id); return; }
        const r = state.records.find(r => r.id === e.id);
        const w = e.before || e.workout || r && r.workout || null;
        trash.set(e.id, { id: e.id, revision: r ? r.revision : e.expectedRevision, workout: copy(w), state: e.state, entry: copy(e) });
      });
      return copy(Array.from(trash.values()));
    }
    function discard(id) {
      writable();
      if (!text(id)) fail('A workout ID is required.');
      const entry = state.entries.find(e => e.id === id);
      if (!entry) return list();
      if (!['local', 'error', 'conflict'].includes(entry.state)) fail('Only local, error or conflict operations can be discarded.');
      const next = copy(state);
      next.entries = next.entries.filter(e => e.id !== id);
      persist(next);
      return list();
    }
    function importState(value) {
      writable();
      // Validate the original backup, including confirmed floors, before considering
      // any merge. A pending backup operation is never upgraded into an acknowledgement.
      const incoming = copy(validateState(value)), next = copy(state);
      function canonical(value) {
        if (Array.isArray(value)) return value.map(canonical);
        if (!object(value)) return value;
        const result = {};
        Object.keys(value).sort().forEach(k => { result[k] = canonical(value[k]); });
        return result;
      }
      const signature = e => JSON.stringify(canonical({ id: e.id, opId: e.opId, op: e.op, expectedRevision: e.expectedRevision, workout: e.workout, before: e.before }));
      incoming.records.forEach(r => mergeRecord(next.records, r));
      incoming.entries.forEach(e => {
        const reused = next.entries.find(item => item.opId === e.opId);
        if (reused && signature(reused) !== signature(e)) fail('Backup reuses an operation ID with changed content.');
        const index = next.entries.findIndex(item => item.id === e.id), existing = index < 0 ? null : next.entries[index];
        if (!existing) { next.entries.push(copy(e)); return; }
        if (existing.opId === e.opId) {
          // Keep a current pending status, or a current acknowledgement. Only an
          // originally confirmed, strictly validated backup may supply a receipt state.
          if (existing.state !== 'confirmed' && e.state === 'confirmed') next.entries[index] = copy(e);
          return;
        }
        if (existing.state !== 'confirmed') fail('Backup conflicts with an existing pending operation; explicitly resolve or discard it first.');
        if (e.state === 'confirmed') {
          if (e.revision === existing.revision) fail('Backup contains a different operation for an existing confirmed revision.');
          if (e.revision > existing.revision) next.entries[index] = copy(e);
        } else {
          if (e.expectedRevision < existing.revision) fail('An older backup operation cannot replace a newer confirmed operation.');
          next.entries[index] = copy(e);
        }
      });
      next.entries.forEach(e => {
        const r = next.records.find(item => item.id === e.id);
        if (e.state !== 'confirmed' && r && r.revision > e.expectedRevision) {
          e.state = 'conflict'; e.currentRevision = r.revision; e.currentDeleted = r.deleted;
          e.error = 'A newer remote revision exists. The local draft has been preserved.';
          e.conflicts = [{ id: e.id, currentRevision: r.revision, deleted: r.deleted }];
        }
      });
      persist(next); // One atomic write; no queue send and no mutation on rejection.
      return list();
    }
    return Object.freeze({ list, error: () => loadError, stage, mark, confirm, observe, overlay, deleted, discard, importState, exportState: () => copy(validateState(state)) });
  }
  return Object.freeze({ KEY, HEADER, PROTOCOL_HEADER, IMPORT_HEADER, stableId, identity: stableId, revision, parseSnapshot, parseImportCSV, create, validateState: value => copy(validateState(value)), exportCSV });
});
