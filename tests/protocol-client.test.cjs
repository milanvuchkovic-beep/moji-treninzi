'use strict';
// Synthetic fixtures only. No network, user data, or live spreadsheet writes.
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const P = require('../tracker-protocol.js');
const D = require('../data-tools.js');
const plain = x => JSON.parse(JSON.stringify(x));
const cell = v => /[",\r\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v);
const csv = (rows, header = P.PROTOCOL_HEADER) => header + '\r\n' + rows.map(r => r.map(cell).join(',')).join('\r\n') + '\r\n';
const rawRow = (opts = {}) => {
  const r = [opts.date || '2026-12-02', opts.title || 'Synthetic workout', opts.exercise === undefined ? 'Press' : opts.exercise, '1', '40', '5', '', '', '', '', '', '', '', '', ''];
  if (opts.deleted) for (let i = 2; i < 15; i++) r[i] = '';
  return r;
};
const protocolRow = (opts = {}) => rawRow(opts).concat([opts.id || 'synthetic-id', String(opts.rev === undefined ? 1 : opts.rev), opts.deleted ? 'true' : 'false', '2026-12-02T12:00:00.000Z', opts.opId || 'operation-' + (opts.rev === undefined ? 1 : opts.rev) + '-' + (opts.id || 'synthetic-id'), String(opts.count === undefined ? (opts.deleted ? 0 : 1) : opts.count), opts.hash || 'a'.repeat(64)]);
// Deliberately merges by date+title, like the existing Hevy callback. The module
// must invoke it independently for each stable ID and revision.
function parseSynthetic(raw) {
  const rows = D.parseCSV(raw).records.slice(1).map(r => r.cells), grouped = new Map();
  rows.forEach(r => {
    if (!r[2]) return;
    const key = JSON.stringify([r[0], r[1]]);
    if (!grouped.has(key)) grouped.set(key, { id: 'old-ui-id', date: r[0], title: r[1], exercises: [] });
    const w = grouped.get(key);
    if (r[9]) w.notes = r[9];
    if (r[10]) w.startTime = r[10];
    if (r[11]) w.endTime = r[11];
    let e = w.exercises.find(e => e.name === r[2]);
    if (!e) { e = { name: r[2], sets: [] }; w.exercises.push(e); }
    if (r[8]) e.notes = r[8];
    const s = {};
    [['weight', 4], ['reps', 5], ['km', 6], ['seconds', 7], ['rpe', 13]].forEach(([k, i]) => { if (r[i] !== '') s[k] = Number(r[i]); });
    if (r[12]) s.type = r[12];
    if (r[14]) s.supersetId = r[14];
    e.sets.push(s);
  });
  return [...grouped.values()];
}
const parse = rows => P.parseSnapshot(csv(rows), parseSynthetic);
function workout(id = 'synthetic-id', rev = 0, title = 'Synthetic workout', date = '2026-12-02') {
  return { id, workoutId: id, revision: rev, date, title, exercises: [{ name: 'Press', sets: [{ weight: 40, reps: 5 }] }] };
}
function memory(initial) {
  const values = new Map(initial === undefined ? [] : [[P.KEY, initial]]);
  return { values, writes: 0, deny: false, getItem(k) { return values.has(k) ? values.get(k) : null; }, setItem(k, v) { if (this.deny) throw new Error('Storage denied'); this.writes++; values.set(k, v); } };
}
const snapshot = (workouts = [], tombstones = []) => ({ workouts, tombstones });
const tomb = (id = 'synthetic-id', rev = 1, w = workout(id)) => ({ workoutId: id, revision: rev, date: w ? w.date : '2026-12-02', title: w ? w.title : 'Synthetic workout', workout: w });
let serial = 0;
function operation(w = workout(), op = 'upsert', overrides = {}) {
  return { id: w.workoutId, opId: 'synthetic-op-' + (++serial), op, expectedRevision: w.revision, workout: op === 'delete' ? null : plain(w), before: plain(w), ...overrides };
}
function receipt(e, overrides = {}) {
  return { opId: e.opId, id: e.id, revision: e.expectedRevision + 1, deleted: e.op === 'delete', setCount: e.op === 'delete' ? 0 : e.workout.exercises.reduce((n, e) => n + e.sets.length, 0), ...overrides };
}

// Evaluate only inert parser/serializer declarations, never application startup,
// browser/controller code, transport or backend writes. All rows are synthetic.
function appReadback(entry, alterRows = () => {}) {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const context = vm.createContext({});
  function block(start, end) {
    const a = html.indexOf(start), b = html.indexOf(end, a);
    assert.ok(a >= 0 && b > a, 'Parser/serializer declaration boundaries exist');
    return html.slice(a, b);
  }
  vm.runInContext(block('    function todayISO() {', '    function addDaysISO(')
    + block('    function parseNum(value) {', '    function refreshViews() {')
    + block('    function workoutsToSheetRows(workouts) {', '    function readStoredAppendUrl() {'), context);
  const wire = plain(context.workoutsToSheetRows([entry.workout]));
  const metadata = protocolRow({ id: entry.id, rev: entry.expectedRevision + 1, opId: entry.opId, count: wire.length }).slice(15);
  const rows = wire.map(r => [r.date, r.workout, r.exercise, r.set, r.weight, r.reps, r.distance, r.duration,
    r.notes, r.workoutNotes, r.startTime, r.endTime, r.setType, r.rpe, r.supersetId, ...metadata]);
  alterRows(rows);
  return { rows, snapshot: P.parseSnapshot(csv(rows), raw => plain(context.parseHevyRaw(raw))) };
}

test('CommonJS exports and browser namespace load without DOM, storage or network', () => {
  assert.equal(P.KEY, 'milan-tracker-mutations-v1');
  const context = vm.createContext({ window: { TrackerDataTools: D } });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'tracker-protocol.js'), 'utf8'), context);
  assert.equal(typeof context.window.TrackerProtocol.create, 'function');
  assert.equal(context.window.TrackerProtocol.stableId({ date: '2026-12-02', title: 'A&B / C' }), 'legacy:2026-12-02:A%26B%20%2F%20C');
});

test('stable identity uses workoutId, not UI id, title or date; revision is safe', () => {
  assert.equal(P.identity(workout('stable', 3, 'Renamed', '2026-12-03')), 'stable');
  assert.equal(P.stableId({ id: 'old-ui', date: '2026-12-02', title: 'A:B' }), 'legacy:2026-12-02:A%3AB');
  for (const value of [-1, 1.2, Infinity, NaN, '3', Number.MAX_SAFE_INTEGER + 1, undefined]) assert.equal(P.revision({ revision: value }), 0);
  assert.equal(P.revision({ revision: 9 }), 9);
});

test('legacy15 keeps sets and deterministic identity; legacy9 is also supported', () => {
  const rows = [rawRow(), rawRow({ exercise: 'Row' })];
  const result = P.parseSnapshot(csv(rows, P.HEADER), parseSynthetic);
  assert.equal(result.protocol, 1);
  assert.equal(result.workouts.length, 1);
  assert.equal(result.workouts[0].revision, 0);
  assert.equal(result.workouts[0].id, 'legacy:2026-12-02:Synthetic%20workout');
  assert.equal(result.workouts[0].exercises.length, 2);
  assert.equal(D.parseCSV(result.validationCsv).records.length, 3);
  assert.equal(P.parseSnapshot(csv([rows[0].slice(0, 9)], P.HEADER.split(',').slice(0, 9).join(',')), parseSynthetic).workouts.length, 1);
});

test('22-column sheet accepts untouched legacy rows with blank appended metadata', () => {
  const result = parse([rawRow().concat(Array(7).fill(''))]);
  assert.equal(result.protocol, 2);
  assert.equal(result.workouts[0].revision, 0);
});

test('newer revision wins regardless of row order and validationCsv contains latest only', () => {
  const result = parse([protocolRow({ rev: 3, title: 'Renamed', date: '2026-12-03' }), protocolRow({ rev: 1 })]);
  assert.equal(result.workouts.length, 1);
  assert.equal(result.workouts[0].title, 'Renamed');
  assert.equal(result.workouts[0].revision, 3);
  assert.equal(result.workouts[0].id, 'synthetic-id');
  assert.equal(D.parseCSV(result.validationCsv).records.length, 2);
  assert.ok(!result.validationCsv.includes('Synthetic workout'));
});

test('same title/date with different IDs never merges into a single workout', () => {
  const result = parse([protocolRow({ id: 'a' }), protocolRow({ id: 'b' })]);
  assert.deepEqual(result.workouts.map(w => w.workoutId), ['a', 'b']);
  assert.equal(result.workouts[0].exercises[0].sets.length, 1);
  assert.equal(result.workouts[1].exercises[0].sets.length, 1);
});

test('an upgraded legacy ID supersedes revision0 without leaving an old renamed copy', () => {
  const id = 'legacy:2026-12-02:Synthetic%20workout';
  const result = parse([rawRow().concat(Array(7).fill('')), protocolRow({ id, rev: 1, title: 'New title', date: '2026-12-03' })]);
  assert.equal(result.workouts.length, 1);
  assert.equal(result.workouts[0].title, 'New title');
  assert.equal(result.workouts[0].workoutId, id);
});

test('tombstones retain the latest prior active workout for fresh-device undo', () => {
  const result = parse([protocolRow({ rev: 5, deleted: true }), protocolRow({ rev: 1 }), protocolRow({ rev: 4, title: 'Last active' }), protocolRow({ rev: 2, deleted: true })]);
  assert.equal(result.workouts.length, 0);
  assert.equal(result.tombstones[0].revision, 5);
  assert.equal(result.tombstones[0].workout.revision, 4);
  assert.equal(result.tombstones[0].workout.title, 'Last active');
  assert.equal(D.parseCSV(result.validationCsv).records.length, 1);
  const store = P.create(memory());
  store.observe(result);
  assert.equal(store.deleted()[0].workout.title, 'Last active');
});

test('tombstone-only and header-only snapshots are accepted without invoking a parser', () => {
  const never = () => { throw new Error('Should not parse a tombstone'); };
  const deleted = P.parseSnapshot(csv([protocolRow({ deleted: true })]), never);
  assert.equal(deleted.tombstones[0].workout, null);
  assert.equal(deleted.workouts.length, 0);
  assert.equal(P.parseSnapshot(P.PROTOCOL_HEADER + '\n', never).workouts.length, 0);
});

test('restore revision becomes active after a tombstone', () => {
  const result = parse([protocolRow({ rev: 1 }), protocolRow({ rev: 2, deleted: true }), protocolRow({ rev: 3, title: 'Restored' })]);
  assert.equal(result.tombstones.length, 0);
  assert.equal(result.workouts[0].title, 'Restored');
});

test('CSV multiline and quoted cells survive lossless internal serialization', () => {
  const r = protocolRow(); r[8] = 'line one\nline "two", note'; r[9] = 'Workout, note';
  const [w] = parse([r]).workouts;
  assert.equal(w.exercises[0].notes, r[8]);
  assert.equal(w.notes, r[9]);
});

for (const [label, mutate] of [
  ['missing revision', r => { r[16] = ''; }],
  ['fractional revision', r => { r[16] = '1.5'; }],
  ['unsafe revision', r => { r[16] = '9007199254740992'; }],
  ['invalid deleted flag', r => { r[17] = 'yes'; }],
  ['missing timestamp', r => { r[18] = ''; }],
  ['invalid timestamp', r => { r[18] = 'not-a-date'; }],
  ['missing opId', r => { r[19] = ''; }],
  ['missing hash', r => { r[21] = ''; }],
  ['incomplete Set_count', r => { r[20] = '2'; }],
  ['negative Set_count', r => { r[20] = '-1'; }],
  ['empty active exercise', r => { r[2] = ''; }],
  ['invalid calendar date', r => { r[0] = '2026-02-30'; }],
  ['bad measurement', r => { r[4] = 'oops'; }],
  ['metadata without ID', r => { r[15] = ''; }]
]) test('parser rejects ' + label, () => {
  const r = protocolRow(); mutate(r);
  assert.throws(() => parse([r]));
});

test('parser rejects partial or inconsistent historical versions, not only latest', () => {
  assert.throws(() => parse([protocolRow({ rev: 1, count: 2 }), protocolRow({ rev: 2 })]), /Set_count/);
  const a = protocolRow({ count: 2 }), b = protocolRow({ count: 2 }); b[21] = 'different';
  assert.throws(() => parse([a, b]), /Inconsistent/);
  b[21] = a[21]; b[1] = 'Other title';
  assert.throws(() => parse([a, b]), /Inconsistent/);
  assert.throws(() => parse([protocolRow({ id: 'a', opId: 'same' }), protocolRow({ id: 'b', opId: 'same' })]), /Operation ID/);
});

test('parser rejects duplicate tombstones and nonempty delete payloads', () => {
  assert.throws(() => parse([protocolRow({ deleted: true }), protocolRow({ deleted: true })]), /tombstone/);
  const r = protocolRow({ deleted: true }); r[4] = '40';
  assert.throws(() => parse([r]), /tombstone/);
});

test('parser rejects malformed CSV, wrong headers and missing columns', () => {
  assert.throws(() => P.parseSnapshot('', parseSynthetic), /header/);
  assert.throws(() => P.parseSnapshot('Wrong,Header\n', parseSynthetic), /header/);
  assert.throws(() => P.parseSnapshot(P.HEADER + '\n"unterminated', parseSynthetic), /quoted/);
  assert.throws(() => P.parseSnapshot(csv([rawRow().slice(0, 14)], P.HEADER), parseSynthetic), /column count/);
  assert.throws(() => P.parseSnapshot(csv([rawRow()], P.HEADER), () => []), /exactly one/);
});

test('stage persists first, returns detached clones, and survives reload', () => {
  const storage = memory(), store = P.create(storage), w = workout();
  const e = store.stage(operation(w));
  assert.equal(storage.writes, 1);
  assert.equal(JSON.parse(storage.getItem(P.KEY)).entries[0].opId, e.opId);
  w.title = 'Caller changed'; e.workout.title = 'Return value changed';
  const listed = store.list(); listed[0].before.title = 'List changed';
  assert.equal(store.overlay([])[0].title, 'Synthetic workout');
  assert.equal(P.create(storage).overlay([])[0].title, 'Synthetic workout');
  assert.equal(store.list()[0].before.title, 'Synthetic workout');
});

test('pending edits survive arbitrarily stale reads, remote absence and reload', () => {
  const storage = memory(), store = P.create(storage), original = workout('a', 4), draft = workout('a', 4, 'Local rename', '2026-12-03');
  store.observe(snapshot([original]));
  store.stage(operation(draft, 'upsert', { before: original }));
  for (let i = 0; i < 10; i++) store.observe(snapshot(i % 2 ? [workout('a', 1)] : []));
  assert.equal(P.create(storage).overlay([workout('a', 0)])[0].title, 'Local rename');
  assert.equal(store.list()[0].state, 'local');
});

test('pending delete hides stale/new remote records indefinitely and retains undo sets', () => {
  const storage = memory(), store = P.create(storage), w = workout('a', 2);
  const e = store.stage(operation(w, 'delete'));
  store.mark([e.opId], 'sent');
  store.observe(snapshot([workout('a', 9, 'Remote edit')]));
  assert.deepEqual(store.overlay([workout('a', 1)]), []);
  assert.equal(store.deleted()[0].state, 'conflict');
  assert.equal(store.deleted()[0].workout.title, w.title);
  assert.equal(P.create(storage).deleted()[0].entry.opId, e.opId);
});

test('same-ID unconfirmed operations are rejected rather than replacing a draft', () => {
  const store = P.create(memory()), e = store.stage(operation());
  for (const status of ['local', 'sent', 'error', 'conflict']) {
    store.mark([e.opId], status, 'retry');
    assert.throws(() => store.stage(operation(workout('synthetic-id', 0, 'Overwrite'))), /unconfirmed/);
    assert.equal(store.list()[0].opId, e.opId);
  }
});

test('new remote revision updates conflict metadata but never silently replaces draft', () => {
  const storage = memory(), store = P.create(storage);
  store.observe(snapshot([workout('a', 2)]));
  const e = store.stage(operation(workout('a', 2, 'Draft')));
  store.observe(snapshot([workout('a', 5, 'Remote')]));
  const pending = store.list()[0];
  assert.equal(pending.state, 'conflict');
  assert.equal(pending.currentRevision, 5);
  assert.deepEqual(pending.conflicts, [{ id: 'a', currentRevision: 5, deleted: false }]);
  assert.equal(store.overlay([])[0].title, 'Draft');
  assert.equal(P.create(storage).overlay([])[0].title, 'Draft');
  assert.equal(store.list()[0].opId, e.opId);
});

test('mark accepts string errors and structured per-ID conflict results', () => {
  const store = P.create(memory()), a = store.stage(operation(workout('a'))), b = store.stage(operation(workout('b')));
  store.mark([a.opId], 'error', 'Timeout is not a confirmed failure');
  assert.match(store.list()[0].error, /Timeout/);
  store.mark([a.opId, b.opId], 'conflict', { error: 'CONFLICT', conflicts: [{ id: 'a', currentRevision: 4, deleted: true }, { id: 'b', currentRevision: 3, deleted: false }] });
  assert.deepEqual(store.list().map(e => e.conflicts[0]), [{ id: 'a', currentRevision: 4, deleted: true }, { id: 'b', currentRevision: 3, deleted: false }]);
});

test('mark refuses invalid conflict metadata atomically', () => {
  const storage = memory(), store = P.create(storage), e = store.stage(operation());
  const before = storage.getItem(P.KEY);
  assert.throws(() => store.mark([e.opId], 'conflict', { currentRevision: -1, deleted: false }));
  assert.equal(storage.getItem(P.KEY), before);
  assert.equal(store.list()[0].state, 'local');
});

test('confirmation requires exact opId, ID, expected+1, deleted flag and set count', () => {
  const storage = memory(), store = P.create(storage), e = store.stage(operation());
  store.confirm([receipt(e, { opId: 'different-operation' })]);
  assert.equal(store.list()[0].state, 'local');
  for (const wrong of [{ id: 'wrong' }, { revision: 9 }, { revision: 0 }, { deleted: true }, { setCount: 2 }]) {
    const before = storage.getItem(P.KEY);
    assert.throws(() => store.confirm([receipt(e, wrong)]), /does not match/);
    assert.equal(storage.getItem(P.KEY), before);
  }
  store.confirm([receipt(e)]);
  assert.equal(store.list()[0].state, 'confirmed');
  assert.equal(store.list()[0].revision, 1);
  assert.equal(store.overlay([])[0].revision, 1);
});

test('confirmation is batch-atomic and duplicate receipt entries are rejected', () => {
  const storage = memory(), store = P.create(storage), a = store.stage(operation(workout('a'))), b = store.stage(operation(workout('b')));
  assert.throws(() => store.confirm([receipt(a), receipt(b, { setCount: 100 })]));
  assert.ok(store.list().every(e => e.state === 'local'));
  assert.throws(() => store.confirm([receipt(a), receipt(a)]), /duplicate/);
  assert.ok(store.list().every(e => e.state === 'local'));
});

test('confirmed rename/date change cannot leave an old cache copy or be undone by stale CSV', () => {
  const storage = memory(), store = P.create(storage), original = workout('a', 0), renamed = workout('a', 0, 'Renamed', '2026-12-03');
  store.observe(snapshot([original]));
  const e = store.stage(operation(renamed, 'upsert', { before: original }));
  store.confirm([receipt(e)]);
  store.observe(snapshot([original]));
  const result = P.create(storage).overlay([original]);
  assert.equal(result.length, 1);
  assert.equal(result[0].title, 'Renamed');
  assert.equal(result[0].date, '2026-12-03');
  assert.equal(result[0].revision, 1);
  assert.throws(() => store.discard('a'), /Only local/);
});

test('legacy rename keeps stable legacy ID while changing date/title and removing old UI key', () => {
  const storage = memory(), store = P.create(storage), old = { date: '2026-12-02', title: 'Original', id: 'old-ui', exercises: [{ name: 'Press', sets: [{ reps: 5 }] }] };
  const id = P.stableId(old), draft = { ...plain(old), title: 'New title', date: '2026-12-03' };
  const e = store.stage({ id, opId: 'legacy-rename', op: 'upsert', expectedRevision: 0, workout: draft, before: old });
  store.confirm([receipt(e)]);
  assert.equal(store.overlay([old]).length, 1);
  assert.equal(store.overlay([old])[0].id, id);
  assert.equal(store.overlay([old])[0].title, 'New title');
});

test('confirmed deletion remains hidden across stale reads and reload', () => {
  const storage = memory(), store = P.create(storage), w = workout('a', 2), e = store.stage(operation(w, 'delete'));
  store.confirm([receipt(e)]);
  store.observe(snapshot([workout('a', 1)]));
  store.observe(snapshot([]));
  assert.deepEqual(P.create(storage).overlay([w]), []);
  const deleted = P.create(storage).deleted()[0];
  assert.equal(deleted.revision, 3);
  assert.equal(deleted.state, 'confirmed');
  assert.equal(deleted.workout.revision, 2);
});

test('newer observed remote active revision dominates an older confirmed snapshot', () => {
  const storage = memory(), store = P.create(storage), e = store.stage(operation(workout('a')));
  store.confirm([receipt(e)]);
  store.observe(snapshot([workout('a', 5, 'Newer device edit')]));
  store.observe(snapshot([workout('a', 0)]));
  assert.equal(P.create(storage).overlay([workout('a', 1)])[0].title, 'Newer device edit');
  assert.equal(store.list()[0].revision, 1);
});

test('newer tombstone dominates older confirmed active snapshot', () => {
  const storage = memory(), store = P.create(storage), e = store.stage(operation(workout('a')));
  store.confirm([receipt(e)]);
  store.observe(snapshot([], [tomb('a', 4, workout('a', 3, 'Most recent active'))]));
  assert.deepEqual(P.create(storage).overlay([workout('a', 1)]), []);
  assert.equal(store.deleted()[0].workout.title, 'Most recent active');
});

test('late receipt for an old operation never rolls back a newer observed record', () => {
  const store = P.create(memory()), e = store.stage(operation(workout('a')));
  store.observe(snapshot([workout('a', 8, 'Latest remote')]));
  store.confirm([receipt(e)]);
  assert.equal(store.overlay([])[0].revision, 8);
  assert.equal(store.overlay([])[0].title, 'Latest remote');
  assert.equal(store.list()[0].state, 'confirmed');
});

test('newer remote restoration supersedes an old confirmed tombstone', () => {
  const store = P.create(memory()), e = store.stage(operation(workout('a'), 'delete'));
  store.confirm([receipt(e)]);
  store.observe(snapshot([workout('a', 2, 'Remote restored')]));
  assert.equal(store.overlay([])[0].title, 'Remote restored');
  assert.deepEqual(store.deleted(), []);
});

test('confirmed entries cannot be marked sent/error/conflict or discarded', () => {
  const storage = memory(), store = P.create(storage), e = store.stage(operation());
  store.confirm([receipt(e)]);
  for (const status of ['local', 'sent', 'error', 'conflict']) store.mark([e.opId], status, 'stale');
  assert.equal(store.list()[0].state, 'confirmed');
  assert.equal(store.list()[0].error, undefined);
  assert.throws(() => store.discard(e.id));
  assert.equal(P.create(storage).overlay([])[0].revision, 1);
});

test('confirmed operation replacement must be based on the highest known revision', () => {
  const store = P.create(memory()), e = store.stage(operation(workout('a')));
  store.confirm([receipt(e)]);
  store.observe(snapshot([workout('a', 4, 'Remote latest')]));
  assert.throws(() => store.stage(operation(workout('a', 1))), /latest known/);
  const next = store.stage(operation(workout('a', 4, 'Next draft')));
  assert.equal(store.list().length, 1);
  assert.equal(next.expectedRevision, 4);
});

test('observe durably caches all workouts, and absence never deletes non-mutated records', () => {
  const storage = memory(), store = P.create(storage);
  store.observe(snapshot([workout('a', 4), workout('b', 0)]));
  store.observe(snapshot([workout('a', 2, 'Stale')]));
  store.observe(snapshot([]));
  assert.deepEqual(P.create(storage).overlay([]).map(w => [w.workoutId, w.revision]), [['a', 4], ['b', 0]]);
});

test('observed tombstone can recover prior active workout from durable cache', () => {
  const storage = memory(), store = P.create(storage);
  store.observe(snapshot([workout('a', 5, 'Undo this')]));
  store.observe(snapshot([], [tomb('a', 6, null)]));
  store.observe(snapshot([], [tomb('a', 7, workout('a', 2, 'Older undo'))]));
  assert.equal(P.create(storage).deleted()[0].workout.revision, 5);
  assert.equal(store.deleted()[0].workout.title, 'Undo this');
});

test('restore uses tombstone expected revision and protects pending/confirmed restore', () => {
  const storage = memory(), store = P.create(storage), prior = workout('a', 2, 'Previous active');
  store.observe(snapshot([], [tomb('a', 3, prior)]));
  const e = store.stage(operation(prior, 'restore', { expectedRevision: 3 }));
  assert.deepEqual(store.deleted(), []);
  assert.equal(store.overlay([])[0].title, prior.title);
  store.confirm([receipt(e)]);
  store.observe(snapshot([], [tomb('a', 3, prior)]));
  assert.equal(P.create(storage).overlay([])[0].revision, 4);
  assert.deepEqual(store.deleted(), []);
});

test('known tombstone cannot be upserted/deleted; known active cannot be restored', () => {
  const store = P.create(memory());
  store.observe(snapshot([workout('a', 2)], [tomb('b', 2, workout('b', 1))]));
  assert.throws(() => store.stage(operation(workout('a', 2), 'restore')), /deletion state/);
  assert.throws(() => store.stage(operation(workout('b', 2), 'upsert')), /deletion state/);
  assert.throws(() => store.stage(operation(workout('b', 2), 'delete')), /deletion state/);
});

test('discard pending/error/conflict preserves observed latest and does not rebase the draft', () => {
  const storage = memory(), store = P.create(storage);
  store.observe(snapshot([workout('a', 2)]));
  const e = store.stage(operation(workout('a', 2, 'Draft')));
  store.observe(snapshot([workout('a', 5, 'Remote wins after explicit discard')]));
  assert.equal(store.list()[0].expectedRevision, 2);
  store.discard('a');
  assert.equal(store.list().length, 0);
  assert.equal(P.create(storage).overlay([])[0].title, 'Remote wins after explicit discard');
  assert.equal(e.workout.title, 'Draft');
});

test('sent uncertain operation cannot be discarded by the pure module', () => {
  const store = P.create(memory()), e = store.stage(operation());
  store.mark([e.opId], 'sent');
  assert.throws(() => store.discard(e.id), /Only local/);
});

test('storage write denial leaves staged, marked, confirmed, observed and discarded data unchanged', () => {
  for (const action of ['stage', 'mark', 'confirm', 'observe', 'discard']) {
    const storage = memory(), store = P.create(storage);
    const e = action === 'stage' ? null : store.stage(operation());
    const before = store.exportState(), raw = storage.getItem(P.KEY);
    storage.deny = true;
    assert.throws(() => {
      if (action === 'stage') store.stage(operation());
      if (action === 'mark') store.mark([e.opId], 'sent');
      if (action === 'confirm') store.confirm([receipt(e)]);
      if (action === 'observe') store.observe(snapshot([workout('other')]));
      if (action === 'discard') store.discard(e.id);
    }, /Storage denied/);
    assert.deepEqual(store.exportState(), before, action);
    assert.equal(storage.getItem(P.KEY), raw, action);
    assert.match(store.error(), /Storage denied/);
    assert.throws(() => store.stage(operation(workout('new'))), /blocked/);
  }
});

test('unavailable/read-denied storage blocks staging without touching raw data', () => {
  for (const storage of [null, {}, { getItem() { throw new Error('Read denied'); }, setItem() { throw new Error('Must not write'); } }]) {
    const store = P.create(storage);
    assert.ok(store.error());
    assert.throws(() => store.stage(operation()), /blocked/);
  }
});

for (const bad of ['', 'not-json', 'null', '[]', '{}', '{"version":2,"entries":[],"records":[]}', '{"version":1,"entries":[],"records":[],"writeKey":"secret"}']) {
  test('corrupt persisted state fails closed: ' + JSON.stringify(bad), () => {
    const storage = memory(bad), store = P.create(storage);
    assert.ok(store.error());
    assert.throws(() => store.stage(operation()), /blocked/);
    assert.equal(storage.getItem(P.KEY), bad);
    assert.equal(storage.writes, 0);
  });
}

test('strict reload validation rejects invalid nested data, identities, statuses and missing floors', () => {
  const base = P.create(memory());
  const e = base.stage(operation()); base.confirm([receipt(e)]);
  const original = base.exportState();
  const cases = [
    s => { s.entries[0].expectedRevision = -1; },
    s => { s.entries[0].state = 'unknown'; },
    s => { s.entries[0].revision = 100; },
    s => { s.entries[0].workout.exercises[0].sets[0].weight = -1; },
    s => { s.entries[0].workout.workoutId = 'other'; },
    s => { s.entries[0].before.revision = 5; },
    s => { s.entries[0].writeKey = 'must never export'; },
    s => { s.records = []; },
    s => { s.records[0].workout.revision = 99; },
    s => { s.records.push(plain(s.records[0])); },
    s => { s.entries.push(plain(s.entries[0])); },
    s => { s.entries[0].error = {}; },
    s => { s.entries[0].conflicts = [{ id: 'other', currentRevision: 3, deleted: false }]; }
  ];
  for (const alter of cases) {
    const damaged = plain(original); alter(damaged);
    const raw = JSON.stringify(damaged), storage = memory(raw), reloaded = P.create(storage);
    assert.ok(reloaded.error(), alter.toString());
    assert.throws(() => reloaded.stage(operation()), /blocked/);
    assert.equal(storage.getItem(P.KEY), raw);
  }
});

test('stage rejects unsafe or invalid draft models and credentials instead of silently dropping fields', () => {
  const store = P.create(memory());
  const operations = [
    operation(workout(), 'upsert', { expectedRevision: -1 }),
    operation(workout(), 'upsert', { opId: '' }),
    operation(workout(), 'upsert', { writeKey: 'secret' }),
    operation(workout(), 'upsert', { workout: { ...workout(), revision: Infinity } }),
    operation(workout(), 'upsert', { workout: { ...workout(), notes: NaN } }),
    operation(workout(), 'upsert', { workout: { ...workout(), date: '2026-02-30' } }),
    operation(workout(), 'upsert', { workout: { ...workout(), workoutId: 'different' } })
  ];
  for (const op of operations) assert.throws(() => store.stage(op));
  assert.deepEqual(store.list(), []);
});

test('observation validation is atomic and rejects duplicate IDs and invalid revisions', () => {
  const storage = memory(), store = P.create(storage);
  assert.throws(() => store.observe(snapshot([workout('a'), workout('a')])));
  assert.throws(() => store.observe(snapshot([workout('a'), workout('b', -1)])));
  assert.throws(() => store.observe(snapshot([workout('a')], [tomb('a')])));
  assert.equal(storage.writes, 0);
  assert.deepEqual(store.overlay([]), []);
});

test('exportState is detached, JSON-safe and reloadable, and cannot contain credentials', () => {
  const storage = memory(), store = P.create(storage), e = store.stage(operation());
  store.mark([e.opId], 'error', 'Offline');
  store.observe(snapshot([workout('other', 3)]));
  const exported = store.exportState();
  assert.deepEqual(P.create(memory(JSON.stringify(exported))).exportState(), exported);
  exported.entries[0].workout.title = 'Changed export';
  assert.notEqual(store.list()[0].workout.title, 'Changed export');
  assert.ok(!JSON.stringify(store.exportState()).includes('writeKey'));
});

test('formula-safe export delegates to existing CSV helper without affecting parse quoting', () => {
  const w = workout('safe', 0, '=SUM(1,2)'); w.exercises[0].name = '+Press';
  const rows = D.parseCSV(P.exportCSV([w])).records;
  assert.equal(rows[1].cells[1], "'=SUM(1,2)");
  assert.equal(rows[1].cells[2], "'+Press");
});


test('importState preserves pending IDs and before snapshots with a single durable write', () => {
  const source = P.create(memory()), e = source.stage(operation(workout('a', 2, 'Backup draft')));
  source.mark([e.opId], 'sent');
  const storage = memory(), target = P.create(storage), backup = source.exportState();
  target.importState(backup);
  assert.equal(storage.writes, 1);
  assert.equal(target.list()[0].opId, e.opId);
  assert.equal(target.list()[0].expectedRevision, 2);
  assert.equal(target.list()[0].state, 'sent');
  assert.equal(target.list()[0].revision, undefined);
  assert.equal(P.create(storage).overlay([])[0].title, 'Backup draft');
  backup.entries[0].workout.title = 'Mutated caller backup';
  assert.equal(target.overlay([])[0].title, 'Backup draft');
});

test('importState validates complete original state before persistence, including confirmed floors', () => {
  const source = P.create(memory()), e = source.stage(operation()); source.confirm([receipt(e)]);
  const storage = memory(), target = P.create(storage);
  for (const alter of [s => { s.records = []; }, s => { s.writeKey = 'secret'; }, s => { s.entries[0].revision = 900; }, s => { s.records[0].workout.token = 'secret'; }]) {
    const invalid = source.exportState(); alter(invalid);
    assert.throws(() => target.importState(invalid));
    assert.equal(storage.writes, 0);
    assert.deepEqual(target.list(), []);
  }
});

test('importing an older confirmed backup cannot override newer observed active or deleted records', () => {
  const source = P.create(memory()), a = source.stage(operation(workout('a'))), b = source.stage(operation(workout('b')));
  source.confirm([receipt(a), receipt(b)]);
  const storage = memory(), target = P.create(storage);
  target.observe(snapshot([workout('a', 9, 'Current device')], [tomb('b', 8, workout('b', 7, 'Latest deleted'))]));
  const writes = storage.writes;
  target.importState(source.exportState());
  assert.equal(storage.writes, writes + 1);
  assert.equal(target.overlay([]).length, 1);
  assert.equal(target.overlay([])[0].title, 'Current device');
  assert.equal(target.deleted()[0].revision, 8);
  assert.equal(P.create(storage).deleted()[0].workout.title, 'Latest deleted');
});

test('importing pending drafts over newer observed records preserves draft as explicit conflict', () => {
  const source = P.create(memory()), e = source.stage(operation(workout('a', 2, 'Backup draft')));
  const target = P.create(memory()); target.observe(snapshot([workout('a', 9, 'New remote')]));
  target.importState(source.exportState());
  assert.equal(target.list()[0].opId, e.opId);
  assert.equal(target.list()[0].state, 'conflict');
  assert.equal(target.list()[0].expectedRevision, 2);
  assert.equal(target.list()[0].currentRevision, 9);
  assert.equal(target.overlay([])[0].title, 'Backup draft');
  target.discard('a');
  assert.equal(target.overlay([])[0].title, 'New remote');
});

test('same-ID different pending backup operations reject atomically without losing either draft', () => {
  const source = P.create(memory()); source.stage(operation(workout('a', 2, 'Imported pending')));
  source.observe(snapshot([workout('other', 20)]));
  const storage = memory(), target = P.create(storage), local = target.stage(operation(workout('a', 2, 'Existing pending')));
  const before = target.exportState(), raw = storage.getItem(P.KEY), writes = storage.writes;
  assert.throws(() => target.importState(source.exportState()), /existing pending/);
  assert.deepEqual(target.exportState(), before);
  assert.equal(storage.getItem(P.KEY), raw);
  assert.equal(storage.writes, writes);
  assert.equal(target.list()[0].opId, local.opId);
});

test('same operation in backup cannot reuse an opId with altered immutable content', () => {
  const source = P.create(memory()); source.stage(operation(workout('a', 2, 'Original pending')));
  const backup = source.exportState(), storage = memory(), target = P.create(storage);
  target.importState(backup);
  backup.entries[0].workout.title = 'Changed under the same opId';
  const before = target.exportState();
  assert.throws(() => target.importState(backup), /changed content/);
  assert.deepEqual(target.exportState(), before);
});

test('older imported confirmed operation does not replace a newer confirmed entry', () => {
  const source = P.create(memory()), old = source.stage(operation(workout('a'))); source.confirm([receipt(old)]);
  const storage = memory(), target = P.create(storage), current = target.stage(operation(workout('a', 5, 'New confirmed'))); target.confirm([receipt(current)]);
  target.importState(source.exportState());
  assert.equal(target.list()[0].opId, current.opId);
  assert.equal(target.list()[0].revision, 6);
  assert.equal(target.overlay([])[0].title, 'New confirmed');
});

test('older pending backup operation cannot replace a newer confirmed entry', () => {
  const source = P.create(memory()); source.stage(operation(workout('a', 1, 'Old pending')));
  const storage = memory(), target = P.create(storage), current = target.stage(operation(workout('a', 5, 'Current confirmed'))); target.confirm([receipt(current)]);
  const before = target.exportState();
  assert.throws(() => target.importState(source.exportState()), /older backup operation/i);
  assert.deepEqual(target.exportState(), before);
});

test('later pending backup operation may follow a prior confirmed operation without auto acknowledgement', () => {
  const source = P.create(memory()); source.stage(operation(workout('a', 3, 'Next pending')));
  const target = P.create(memory()), old = target.stage(operation(workout('a', 2))); target.confirm([receipt(old)]);
  target.importState(source.exportState());
  assert.equal(target.list()[0].state, 'local');
  assert.equal(target.list()[0].expectedRevision, 3);
  assert.equal(target.list()[0].revision, undefined);
  assert.equal(target.overlay([])[0].title, 'Next pending');
});

test('same pending imported operation never downgrades a current confirmed acknowledgement', () => {
  const source = P.create(memory()), e = source.stage(operation(workout('a'))), pendingBackup = source.exportState();
  source.confirm([receipt(e)]);
  source.importState(pendingBackup);
  assert.equal(source.list()[0].state, 'confirmed');
  assert.equal(source.list()[0].revision, 1);
});

test('validated original confirmed backup can acknowledge the identical pending operation only', () => {
  const source = P.create(memory()), e = source.stage(operation(workout('a'))), target = P.create(memory());
  target.importState(source.exportState());
  source.confirm([receipt(e)]);
  target.importState(source.exportState());
  assert.equal(target.list()[0].state, 'confirmed');
  assert.equal(target.overlay([])[0].revision, 1);
});

test('backup import storage denial leaves all records and entries unchanged', () => {
  const source = P.create(memory()); source.stage(operation(workout('imported')));
  const storage = memory(), target = P.create(storage); target.observe(snapshot([workout('existing', 7)]));
  const before = target.exportState(); storage.deny = true;
  assert.throws(() => target.importState(source.exportState()), /Storage denied/);
  assert.deepEqual(target.exportState(), before);
});

test('public state validator returns detached validated state and rejects credentials', () => {
  const store = P.create(memory()); store.stage(operation());
  const original = store.exportState(), checked = P.validateState(original);
  checked.entries[0].workout.title = 'Changed validation result';
  assert.notEqual(original.entries[0].workout.title, checked.entries[0].workout.title);
  original.entries[0].writeKey = 'secret';
  assert.throws(() => P.validateState(original));
});

test('phase2 cache and optional undefined UI metadata normalize only at workout input boundaries', () => {
  const storage = memory(), store = P.create(storage), old = workout();
  delete old.workoutId; delete old.revision;
  old.id = 'phase2-ui-id'; old.freshUntil = 1893456000000;
  old.notes = undefined; old.startTime = undefined; old.endTime = undefined; old.durationMinutes = undefined;
  old.exercises[0].notes = undefined;
  old.exercises[0].sets[0].type = undefined;
  const unchanged = Object.keys(old), id = P.stableId(old);
  const overlaid = store.overlay([old]);
  assert.equal(overlaid[0].workoutId, id);
  assert.equal(overlaid[0].revision, 0);
  assert.ok(!Object.hasOwn(overlaid[0], 'freshUntil'));
  assert.ok(!Object.hasOwn(overlaid[0], 'notes'));
  assert.ok(!Object.hasOwn(overlaid[0].exercises[0].sets[0], 'type'));
  assert.deepEqual(Object.keys(old), unchanged);
  const draft = { ...old, title: 'Migrated edit' };
  const e = store.stage({ id, opId: 'migrate-phase2', op: 'upsert', expectedRevision: 0, workout: draft, before: old });
  assert.ok(!Object.hasOwn(e.before, 'freshUntil'));
  assert.equal(P.create(storage).overlay([old])[0].title, 'Migrated edit');
  assert.equal(JSON.stringify(store.exportState()).includes('freshUntil'), false);
  assert.equal(P.parseSnapshot(csv([rawRow()], P.HEADER), raw => parseSynthetic(raw).map(w => ({ ...w, freshUntil: 123, notes: undefined }))).workouts.length, 1);
  const observed = P.create(memory()); observed.observe(snapshot([old]));
  assert.equal(observed.overlay([])[0].workoutId, id);
});

test('external normalization does not hide nonfinite values, cycles, unknown fields or unsafe arrays', () => {
  const store = P.create(memory());
  const cyclic = workout(); cyclic.notes = cyclic;
  const sparse = workout(); sparse.exercises[0].sets = Array(1);
  const undefinedSet = workout(); undefinedSet.exercises[0].sets = [undefined];
  for (const bad of [cyclic, sparse, undefinedSet, { ...workout(), freshUntil: Infinity }, { ...workout(), freshUntil: cyclic }, { ...workout(), writeKey: 'secret' }, { ...workout(), notes: NaN }]) {
    assert.throws(() => store.overlay([bad]));
    assert.throws(() => store.stage(operation(workout(), 'upsert', { workout: bad })));
  }
  assert.deepEqual(store.list(), []);
});

test('persisted and backup state remain strict despite external cache normalization', () => {
  const source = P.create(memory()); source.stage(operation());
  for (const alter of [w => { w.freshUntil = 123; }, w => { w.notes = undefined; }, w => { w.notes = Infinity; }, w => { w.notes = w; }]) {
    const state = source.exportState(); alter(state.entries[0].workout);
    assert.throws(() => P.validateState(state));
    assert.throws(() => P.create(memory()).importState(state));
  }
  const damaged = source.exportState(); damaged.entries[0].workout.freshUntil = 123;
  assert.match(P.create(memory(JSON.stringify(damaged))).error(), /workout/);
});

test('snapshot exposes minimal validated historical operation receipts without inventing legacy receipts', () => {
  const parsed = parse([protocolRow({ rev: 3, deleted: true }), protocolRow({ rev: 1 }), protocolRow({ rev: 2 })]);
  assert.deepEqual(parsed.operations, [1, 2, 3].map(rev => ({ opId: 'operation-' + rev + '-synthetic-id', id: 'synthetic-id', revision: rev, deleted: rev === 3, setCount: rev === 3 ? 0 : 1 })));
  assert.deepEqual(P.parseSnapshot(csv([rawRow()], P.HEADER), parseSynthetic).operations, []);
});

test('own exact CSV readback acknowledges a sent write after receipt cache loss and reload', () => {
  const storage = memory(), store = P.create(storage), e = store.stage(operation());
  store.mark([e.opId], 'sent');
  const reloaded = P.create(storage), readback = parse([protocolRow({ opId: e.opId })]);
  const writes = storage.writes;
  reloaded.observe(readback);
  assert.equal(storage.writes, writes + 1);
  assert.equal(reloaded.list()[0].state, 'confirmed');
  assert.equal(reloaded.list()[0].revision, 1);
  assert.equal(P.create(storage).overlay([])[0].revision, 1);
});

for (const type of [undefined, '', 'normal']) test('actual-source default set type acknowledges lost-receipt CSV: ' + String(type), () => {
  const storage = memory(), store = P.create(storage), w = workout('synthetic-id', 3, 'Lost receipt write', '2026-12-03');
  w.notes = 'Synthetic session note'; w.startTime = '2026-12-03T15:00:00'; w.endTime = '2026-12-03T15:45:00';
  w.exercises[0].sets[0] = { weight: 40, reps: 13, rpe: 8 };
  if (type !== undefined) w.exercises[0].sets[0].type = type;
  const e = store.stage(operation(w)), before = plain(e.workout);
  store.mark([e.opId], 'error', 'Synthetic receipt cache loss');
  const readback = appReadback(e);
  assert.equal(readback.rows[0][12], 'normal');
  assert.deepEqual(readback.rows[0].slice(6, 9), ['', '', '']);
  assert.ok(!Object.hasOwn(readback.snapshot.workouts[0].exercises[0].sets[0], 'type'));
  assert.equal(readback.snapshot.workouts[0].durationMinutes, 45);
  const reloaded = P.create(storage), writes = storage.writes;
  reloaded.observe(readback.snapshot);
  assert.equal(storage.writes, writes + 1);
  assert.equal(reloaded.list()[0].state, 'confirmed');
  assert.equal(reloaded.list()[0].revision, 4);
  assert.equal(reloaded.list()[0].error, undefined);
  assert.deepEqual(reloaded.list()[0].workout, before, 'Comparison must not rewrite the immutable staged payload');
  assert.equal(P.create(storage).overlay([])[0].revision, 4);
});

test('actual-source default fields do not mask mismatched raw payload or operation metadata', () => {
  for (const [label, alter] of [
    ['reps', r => { r[0][5] = 6; }],
    ['set type', r => { r[0][12] = 'warmup'; }],
    ['exercise notes', r => { r[0][8] = 'Changed synthetic note'; }],
    ['RPE', r => { r[0][13] = 9; }],
    ['superset', r => { r[0][14] = 'A'; }],
    ['opId', r => { r[0][19] = 'another-synthetic-operation'; }],
    ['revision', r => { r[0][16] = '2'; }]
  ]) {
    const storage = memory(), store = P.create(storage), e = store.stage(operation());
    store.mark([e.opId], 'error', 'Synthetic receipt cache loss');
    store.observe(appReadback(e, alter).snapshot);
    assert.equal(store.list()[0].state, 'conflict', label);
    assert.equal(store.list()[0].revision, undefined, label);
    assert.deepEqual(store.list()[0].workout, e.workout, label);
    assert.equal(P.create(storage).list()[0].state, 'conflict', label);
  }
});

test('default-type equivalence never permits copied, forged or modified snapshot provenance', () => {
  for (const mode of ['copied', 'forged', 'modified-equivalent-default', 'modified-operation']) {
    const store = P.create(memory()), e = store.stage(operation());
    let readback = appReadback(e).snapshot;
    if (mode === 'copied') readback = plain(readback);
    if (mode === 'forged') readback = { ...snapshot(readback.workouts), operations: [receipt(e)] };
    if (mode === 'modified-equivalent-default') readback.workouts[0].exercises[0].sets[0].type = 'normal';
    if (mode === 'modified-operation') readback.operations[0].setCount = 2;
    store.observe(readback);
    assert.equal(store.list()[0].state, 'conflict', mode);
    assert.equal(store.list()[0].revision, undefined, mode);
  }
});

test('identical CSV content from a different opId remains a conflict', () => {
  const store = P.create(memory()), e = store.stage(operation());
  store.observe(parse([protocolRow({ opId: 'other-device-operation' })]));
  assert.equal(store.list()[0].state, 'conflict');
  assert.equal(store.list()[0].opId, e.opId);
  assert.equal(store.list()[0].currentRevision, 1);
});

for (const [label, rows] of [
  ['revision', e => [protocolRow({ opId: e.opId, rev: 2 })]],
  ['deleted flag', e => [protocolRow({ opId: e.opId, deleted: true })]],
  ['set count', e => [protocolRow({ opId: e.opId, count: 2 }), (() => { const r = protocolRow({ opId: e.opId, count: 2 }); r[3] = '2'; return r; })()]],
  ['title', e => [protocolRow({ opId: e.opId, title: 'Changed remotely' })]],
  ['date', e => [protocolRow({ opId: e.opId, date: '2026-12-03' })]],
  ['weight', e => { const r = protocolRow({ opId: e.opId }); r[4] = '41'; return [r]; }],
  ['workout notes', e => { const r = protocolRow({ opId: e.opId }); r[9] = 'Changed notes'; return [r]; }],
  ['exercise notes', e => { const r = protocolRow({ opId: e.opId }); r[8] = 'Changed notes'; return [r]; }],
  ['start time', e => { const r = protocolRow({ opId: e.opId }); r[10] = '10:00'; return [r]; }],
  ['set type', e => { const r = protocolRow({ opId: e.opId }); r[12] = 'warmup'; return [r]; }],
  ['RPE', e => { const r = protocolRow({ opId: e.opId }); r[13] = '8'; return [r]; }],
  ['superset', e => { const r = protocolRow({ opId: e.opId }); r[14] = 'A'; return [r]; }]
]) test('same opId readback with mismatched ' + label + ' does not acknowledge', () => {
  const store = P.create(memory()), e = store.stage(operation());
  store.observe(parse(rows(e)));
  assert.equal(store.list()[0].state, 'conflict');
  assert.equal(store.list()[0].workout.title, 'Synthetic workout');
});

test('delete readback requires its exact opId and stable date/title marker, never absence alone', () => {
  for (const mode of ['own', 'different', 'wrong-title', 'wrong-date', 'absent']) {
    const store = P.create(memory()), e = store.stage(operation(workout(), 'delete'));
    const rows = mode === 'absent' ? [] : [protocolRow({ deleted: true, opId: mode === 'different' ? 'other-delete' : e.opId, title: mode === 'wrong-title' ? 'Wrong marker' : undefined, date: mode === 'wrong-date' ? '2026-12-03' : undefined })];
    store.observe(parse(rows));
    assert.equal(store.list()[0].state, mode === 'own' ? 'confirmed' : mode === 'absent' ? 'local' : 'conflict', mode);
    assert.deepEqual(store.overlay([]), []);
  }
});

test('historical own operation acknowledges only its original payload and never rolls back a later revision', () => {
  for (const match of [true, false]) {
    const storage = memory(), store = P.create(storage), e = store.stage(operation());
    const original = protocolRow({ opId: e.opId });
    if (!match) original[4] = '999';
    store.observe(parse([protocolRow({ rev: 4, title: 'Later remote payload' }), original]));
    assert.equal(store.list()[0].state, match ? 'confirmed' : 'conflict');
    if (!match) store.discard(e.id);
    assert.equal(P.create(storage).overlay([])[0].revision, 4);
    assert.equal(store.overlay([])[0].title, 'Later remote payload');
  }
});

test('fake, copied or modified receipt-shaped snapshot metadata cannot auto-acknowledge', () => {
  for (const mode of ['fake', 'copied', 'modified']) {
    const store = P.create(memory()), e = store.stage(operation());
    let readback = parse([protocolRow({ opId: e.opId })]);
    if (mode === 'fake') readback = { ...snapshot([workout('synthetic-id', 1)]), operations: [receipt(e)] };
    if (mode === 'copied') readback = plain(readback);
    if (mode === 'modified') readback.operations[0].setCount = 2;
    store.observe(readback);
    assert.equal(store.list()[0].state, 'conflict', mode);
  }
});

test('readback compares every validated raw payload row even if the supplied parser loses row notes', () => {
  const store = P.create(memory()), w = workout();
  w.exercises[0].sets.push({ weight: 40, reps: 5 });
  const e = store.stage(operation(w));
  const first = protocolRow({ opId: e.opId, count: 2 }), second = protocolRow({ opId: e.opId, count: 2 });
  first[8] = 'A changed note that a lossy parser drops'; second[3] = '2';
  const result = P.parseSnapshot(csv([first, second]), raw => {
    const parsed = parseSynthetic(raw); delete parsed[0].exercises[0].notes; return parsed;
  });
  store.observe(result);
  assert.equal(store.list()[0].state, 'conflict');
});

test('equivalent numeric spellings in validated raw rows can acknowledge an own write', () => {
  const store = P.create(memory()), e = store.stage(operation()), r = protocolRow({ opId: e.opId });
  r[3] = '01'; r[4] = '40.00'; r[5] = '5.0';
  store.observe(parse([r]));
  assert.equal(store.list()[0].state, 'confirmed');
});

test('portable active CSV has exactly 17 columns, retains stable IDs/revisions, and isolates same-title IDs', () => {
  const a = workout('stable-a', 3), b = workout('stable-b', 8);
  a.exercises[0].sets.push({ weight: 45, reps: 4 });
  a.notes = 'Workout, note\nsecond line'; a.startTime = '09:00'; a.endTime = '10:00';
  a.exercises[0].notes = 'A "quoted" exercise note';
  a.exercises[0].sets[0] = { weight: 40, reps: 5, type: 'warmup', rpe: 7, supersetId: 'A' };
  const raw = P.exportCSV([a, b]), rows = D.parseCSV(raw).records;
  assert.equal(rows[0].cells.join(','), P.IMPORT_HEADER);
  assert.equal(P.IMPORT_HEADER, P.HEADER + ',Workout_id,Revision');
  assert.ok(rows.every(r => r.cells.length === 17));
  assert.deepEqual(rows.slice(1).map(r => r.cells.slice(15)), [['stable-a', '3'], ['stable-a', '3'], ['stable-b', '8']]);
  assert.ok(!raw.includes('Operation_id'));
  const imported = P.parseImportCSV(raw, parseSynthetic);
  assert.deepEqual(imported.workouts, [a, b]);
  assert.equal(D.parseCSV(imported.validationCsv).records.length, 4);
  assert.ok(D.parseCSV(imported.validationCsv).records.every(r => r.cells.length === 15));
  assert.throws(() => P.parseSnapshot(raw, parseSynthetic), /header/);
});

test('portable CSV export keeps existing formula-safe text escaping and makes unsafe IDs reversible', () => {
  for (const id of ['=SUM(1,2)', '+id', '-id', '@id', "'=id", "'ordinary", 'id,"quoted"\nline']) {
    const w = workout(id, 7, '=SUM(1,2)'); w.exercises[0].name = '+Press';
    const raw = P.exportCSV([w]), row = D.parseCSV(raw).records[1].cells;
    assert.equal(row[1], "'=SUM(1,2)");
    assert.equal(row[2], "'+Press");
    assert.ok(!/^[=+\-@]/.test(row[15]));
    const imported = P.parseImportCSV(raw, parseSynthetic);
    assert.equal(imported.workouts[0].workoutId, id);
    assert.equal(imported.workouts[0].revision, 7);
  }
});

test('portable CSV migration derives legacy IDs and strips only optional external cache metadata', () => {
  const old = workout(); delete old.workoutId; delete old.revision;
  old.id = 'old-ui'; old.freshUntil = 12345; old.notes = undefined;
  const result = P.parseImportCSV(P.exportCSV([old]), parseSynthetic);
  assert.equal(result.workouts[0].workoutId, P.stableId(old));
  assert.equal(result.workouts[0].revision, 0);
  assert.equal(result.workouts[0].id, P.stableId(old));
  assert.ok(!Object.hasOwn(result.workouts[0], 'freshUntil'));
});

test('portable CSV accepts a header-only file without parsing workouts', () => {
  const raw = P.exportCSV([]);
  const imported = P.parseImportCSV(raw, () => { throw new Error('No active rows'); });
  assert.deepEqual(imported.workouts, []);
  assert.equal(imported.validationCsv, P.HEADER + '\r\n');
});

test('portable CSV requires exactly canonical 17 headers, never legacy or invented server receipts', () => {
  const row = rawRow().concat(['a', '1']);
  for (const raw of ['', csv([rawRow()], P.HEADER), csv([protocolRow()]), csv([row], P.IMPORT_HEADER.replace('Revision', 'Wrong')), P.IMPORT_HEADER + ',Extra\n', P.IMPORT_HEADER + '\n"unterminated']) {
    assert.throws(() => P.parseImportCSV(raw, parseSynthetic));
  }
  assert.throws(() => P.parseImportCSV(csv([row], P.IMPORT_HEADER)));
});

for (const [label, mutate] of [
  ['missing ID', r => { r[15] = ''; }],
  ['whitespace ID', r => { r[15] = ' a '; }],
  ['missing revision', r => { r[16] = ''; }],
  ['negative revision', r => { r[16] = '-1'; }],
  ['fractional revision', r => { r[16] = '1.5'; }],
  ['nonfinite revision', r => { r[16] = 'Infinity'; }],
  ['unsafe revision', r => { r[16] = '9007199254740992'; }],
  ['invalid date', r => { r[0] = '2026-02-30'; }],
  ['invalid measurement', r => { r[4] = 'no'; }],
  ['nonfinite measurement', r => { r[4] = 'Infinity'; }],
  ['empty exercise', r => { r[2] = ''; }],
  ['missing column', r => { r.pop(); }],
  ['extra column', r => { r.push('fake-operation'); }]
]) test('portable import validates every row: ' + label, () => {
  const good = rawRow().concat(['valid-first', '2']), bad = rawRow().concat(['bad-second', '4']); mutate(bad);
  assert.throws(() => P.parseImportCSV(csv([good, bad], P.IMPORT_HEADER), parseSynthetic));
});

test('portable import rejects mixed revisions/session metadata for one ID before merging parser output', () => {
  const a = rawRow().concat(['a', '2']);
  for (const index of [0, 1, 9, 10, 11, 16]) {
    const b = a.slice(); b[3] = '2';
    b[index] = index === 0 ? '2026-12-03' : index === 16 ? '3' : index === 10 || index === 11 ? '10:00' : 'Different';
    assert.throws(() => P.parseImportCSV(csv([a, b], P.IMPORT_HEADER), parseSynthetic), /Inconsistent/);
  }
  assert.throws(() => P.parseImportCSV(csv([a], P.IMPORT_HEADER), () => []), /exactly one/);
  assert.throws(() => P.parseImportCSV(csv([a], P.IMPORT_HEADER), () => [workout('a'), workout('b')]), /exactly one/);
});

test('portable export rejects duplicate IDs, invalid revisions and nonfinite/cyclic data', () => {
  const cycle = workout(); cycle.notes = cycle;
  for (const workouts of [[workout('a'), workout('a')], [{ ...workout(), revision: -1 }], [{ ...workout(), revision: NaN }], [{ ...workout(), notes: Infinity }], [cycle]]) {
    assert.throws(() => P.exportCSV(workouts));
  }
});

test('own restore readback acknowledges the tombstone-based expected revision', () => {
  const store = P.create(memory()), prior = workout('synthetic-id', 2);
  store.observe(snapshot([], [tomb('synthetic-id', 3, prior)]));
  const e = store.stage(operation(prior, 'restore', { expectedRevision: 3 }));
  store.observe(parse([protocolRow({ rev: 4, opId: e.opId })]));
  assert.equal(store.list()[0].state, 'confirmed');
  assert.equal(store.overlay([])[0].revision, 4);
  assert.deepEqual(store.deleted(), []);
});

test('historical own deletion acknowledges without overwriting a later remote restoration', () => {
  const store = P.create(memory()), e = store.stage(operation(workout(), 'delete'));
  store.observe(parse([protocolRow({ deleted: true, opId: e.opId }), protocolRow({ rev: 5, title: 'Later restored' })]));
  assert.equal(store.list()[0].state, 'confirmed');
  assert.equal(store.list()[0].revision, 1);
  assert.equal(store.overlay([])[0].revision, 5);
  assert.equal(store.overlay([])[0].title, 'Later restored');
  assert.deepEqual(store.deleted(), []);
});

test('rich own readback preserves all supported workout and set payload fields', () => {
  const store = P.create(memory()), w = workout();
  w.notes = 'Workout notes'; w.startTime = '09:00'; w.endTime = '10:00';
  w.exercises[0].notes = 'Exercise notes';
  w.exercises[0].sets[0] = { weight: 40, reps: 5, km: 0.2, seconds: 60, type: 'warmup', rpe: 8, supersetId: 'A' };
  w.exercises[0].sets.push({ weight: 45, reps: 4, type: 'normal' });
  const e = store.stage(operation(w)), metadata = protocolRow({ opId: e.opId, count: 2 }).slice(15);
  const rows = D.parseCSV(D.exportCSV([w])).records.slice(1).map(r => r.cells.concat(metadata));
  store.observe(parse(rows));
  assert.equal(store.list()[0].state, 'confirmed');
  assert.deepEqual(store.overlay([])[0], { ...w, revision: 1 });
});

test('synthetic legacy compatibility at public baseline scale keeps 376 workouts and 7340 sets', () => {
  // This is a generated size/regression fixture, not a fetched public dataset.
  const rows = [];
  for (let i = 0; i < 376; i++) {
    const count = Math.floor(7340 / 376) + (i < 7340 % 376 ? 1 : 0);
    for (let j = 0; j < count; j++) {
      const row = rawRow({ title: 'Synthetic baseline ' + i }); row[3] = String(j + 1); rows.push(row);
    }
  }
  for (const header of [P.HEADER, P.PROTOCOL_HEADER]) {
    const result = P.parseSnapshot(csv(header === P.HEADER ? rows : rows.map(r => r.concat(Array(7).fill(''))), header), parseSynthetic);
    assert.equal(result.workouts.length, 376);
    assert.equal(result.workouts.reduce((n, w) => n + w.exercises.reduce((sum, e) => sum + e.sets.length, 0), 0), 7340);
    assert.deepEqual(result.operations, []);
  }
});

function typedTransportWorkout(type) {
  const w = workout('synthetic-id', 3, 'Typed zero transport', '2026-12-03');
  w.notes = 'Session, "steady" effort';
  w.startTime = '2026-12-03T15:00:00'; w.endTime = '2026-12-03T15:45:00';
  w.exercises[0].notes = 'Technique, "controlled" descent';
  w.exercises[0].sets = [
    { weight: 40, reps: 0, km: 0, seconds: 0, type, rpe: 0, supersetId: '0' },
    { weight: 0, reps: 8, km: 0, seconds: 0, type: 'normal', rpe: 8, supersetId: 'A' },
    { reps: 5, type, rpe: 7.5, supersetId: 'A' }
  ];
  return w;
}

for (const type of ['warmup', 'failure', 'dropset']) test('actual-source ' + type + ' and zero metrics acknowledge exact own CSV after error/reload', () => {
  const storage = memory(), store = P.create(storage), w = typedTransportWorkout(type);
  const e = store.stage(operation(w)), before = plain(e.workout);
  store.mark([e.opId], 'error', 'Synthetic receipt cache loss');
  const readback = appReadback(e);
  assert.deepEqual(readback.rows.map(r => r[8]), w.exercises[0].sets.map(() => w.exercises[0].notes));
  assert.deepEqual(readback.rows.map(r => r[12]), [type, 'normal', type]);
  assert.deepEqual(readback.rows.map(r => r.slice(4, 8)), [[40, 0, 0, 0], [0, 8, 0, 0], ['', 5, '', '']]);
  assert.equal(readback.snapshot.workouts[0].workoutId, e.id);
  assert.equal(readback.snapshot.workouts[0].revision, 4);
  assert.equal(readback.snapshot.workouts[0].notes, w.notes);
  assert.equal(readback.snapshot.workouts[0].exercises[0].notes, w.exercises[0].notes);
  assert.deepEqual(readback.snapshot.workouts[0].exercises[0].sets, [
    w.exercises[0].sets[0], { weight: 0, reps: 8, km: 0, seconds: 0, rpe: 8, supersetId: 'A' }, w.exercises[0].sets[2]
  ]);
  const reloaded = P.create(storage), writes = storage.writes;
  assert.equal(reloaded.list()[0].state, 'error');
  reloaded.observe(readback.snapshot); // Original parser snapshot: never copy/forge its proof.
  assert.equal(storage.writes, writes + 1);
  assert.equal(reloaded.list()[0].state, 'confirmed');
  assert.equal(reloaded.list()[0].revision, 4);
  assert.equal(reloaded.list()[0].error, undefined);
  assert.deepEqual(reloaded.list()[0].workout, before, 'The immutable staged payload must remain exact');
  assert.equal(P.create(storage).overlay([])[0].revision, 4);
});

test('actual-source typed zero metrics still reject changed raw content after error/reload', () => {
  for (const [label, alter] of [
    ['omitted zero reps', rows => { rows[0][5] = ''; }],
    ['omitted zero distance', rows => { rows[0][6] = ''; }],
    ['omitted zero duration', rows => { rows[0][7] = ''; }],
    ['changed zero distance', rows => { rows[0][6] = 0.1; }],
    ['changed set type', rows => { rows[0][12] = 'failure'; }],
    ['legacy-looking notes suffix', rows => { rows[0][8] += ' [Warmup]'; }],
    ['changed exercise notes', rows => { rows.forEach(r => { r[8] = 'Changed technique'; }); }],
    ['changed workout notes', rows => { rows.forEach(r => { r[9] = 'Changed session'; }); }],
    ['changed RPE', rows => { rows[0][13] = 1; }],
    ['changed superset', rows => { rows[0][14] = 'B'; }]
  ]) {
    const storage = memory(), store = P.create(storage), e = store.stage(operation(typedTransportWorkout('warmup')));
    const before = plain(e.workout);
    store.mark([e.opId], 'error', 'Synthetic receipt cache loss');
    const reloaded = P.create(storage), readback = appReadback(e, alter);
    reloaded.observe(readback.snapshot);
    assert.equal(reloaded.list()[0].state, 'conflict', label);
    assert.equal(reloaded.list()[0].revision, undefined, label);
    assert.deepEqual(reloaded.list()[0].workout, before, label);
    assert.equal(P.create(storage).list()[0].state, 'conflict', label);
  }
});

test('actual-source zero-preserving parser still rejects invalid raw measurements through diagnostics', () => {
  for (const column of [5, 6, 7]) for (const value of ['oops', '-1', 'Infinity']) {
    const store = P.create(memory()), e = store.stage(operation(typedTransportWorkout('warmup')));
    assert.throws(() => appReadback(e, rows => { rows[0][column] = value; }), undefined, `column ${column}: ${value}`);
    assert.equal(store.list()[0].state, 'local');
  }
});
