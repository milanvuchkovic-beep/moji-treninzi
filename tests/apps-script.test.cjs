'use strict';
// Regression checks using synthetic data only; no live Sheets or network calls.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const sourcePath = require('node:path').join(__dirname, '..', 'google-apps-script', 'Code.gs');
const source = fs.readFileSync(sourcePath, 'utf8');
const LEGACY = ['Date', 'Workout', 'Exercise', 'Set', 'Weight_kg', 'Reps', 'Distance_km', 'Duration_sec', 'Notes'];
const HEADER = [...LEGACY, 'Workout_notes', 'Start_time', 'End_time', 'Set_type', 'RPE', 'Superset_id'];
const plain = value => JSON.parse(JSON.stringify(value));

class MockSheet {
  constructor(rows = [], { columns = 26, maxRows = 1000, name = 'Workouts' } = {}) {
    this.rows = rows.map(row => row.slice());
    this.maxColumns = columns;
    this.maxRows = Math.max(maxRows, rows.length);
    this.name = name;
    this.operations = [];
    this.failWrite = false;
  }
  getLastRow() { return this.rows.length; }
  getMaxColumns() { return this.maxColumns; }
  getMaxRows() { return this.maxRows; }
  getParent() { return { getSpreadsheetTimeZone: () => 'Europe/Belgrade' }; }
  appendRow(row) {
    this.operations.push(['appendRow']);
    this.rows.push(row.slice());
    return this;
  }
  insertRowBefore(index) {
    this.operations.push(['insertRowBefore', index]);
    this.rows.splice(index - 1, 0, []);
    this.maxRows++;
  }
  insertColumnsAfter(index, count) {
    assert.equal(index, this.maxColumns);
    this.operations.push(['insertColumnsAfter', index, count]);
    this.maxColumns += count;
  }
  insertRowsAfter(index, count) {
    assert.equal(index, this.maxRows);
    this.operations.push(['insertRowsAfter', index, count]);
    this.maxRows += count;
  }
  deleteRow(index) { this.deleteRows(index, 1); }
  deleteRows(index, count) {
    this.operations.push(['deleteRows', index, count]);
    this.rows.splice(index - 1, count);
    this.maxRows -= count;
  }
  getRange(row, column, height, width) {
    assert.ok(row > 0 && column > 0 && height > 0 && width > 0);
    assert.ok(row + height - 1 <= this.maxRows, 'range must fit row capacity');
    assert.ok(column + width - 1 <= this.maxColumns, 'range must fit column capacity');
    return {
      getValues: () => Array.from({ length: height }, (_, r) =>
        Array.from({ length: width }, (_, c) => this.rows[row - 1 + r]?.[column - 1 + c] ?? '')),
      setValues: matrix => {
        assert.equal(matrix.length, height);
        matrix.forEach(line => {
          assert.equal(line.length, width);
          line.forEach(cell => assert.notEqual(cell, undefined, 'no undefined Sheet cells'));
        });
        this.operations.push(['setValues', row, column, height, width]);
        if (this.failWrite) throw new Error('Simulated Sheets write failure');
        matrix.forEach((line, r) => {
          while (this.rows.length < row + r) this.rows.push([]);
          line.forEach((value, c) => { this.rows[row - 1 + r][column - 1 + c] = value; });
        });
        return this;
      }
    };
  }
  getDataRange() {
    const width = Math.max(1, ...this.rows.map(row => row.length));
    return this.getRange(1, 1, Math.max(1, this.rows.length), width);
  }
}

let activeSpreadsheet;
const lockEvents = [];
const context = vm.createContext({
  SpreadsheetApp: { getActiveSpreadsheet: () => activeSpreadsheet },
  LockService: { getScriptLock: () => ({
    waitLock: timeout => lockEvents.push(['wait', timeout]),
    releaseLock: () => lockEvents.push(['release'])
  }) },
  ContentService: {
    MimeType: { JSON: 'application/json' },
    createTextOutput: text => ({ text, setMimeType() { return this; } })
  },
  Session: { getScriptTimeZone: () => 'Europe/Belgrade' },
  Utilities: { formatDate: (date, timezone, format) => {
    assert.equal(format, 'yyyy-MM-dd');
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(date);
    const part = kind => parts.find(value => value.type === kind).value;
    return `${part('year')}-${part('month')}-${part('day')}`;
  } }
});
vm.runInContext(source, context, { filename: sourcePath });
const workoutRow = overrides => ({
  date: '2026-12-02', workout: 'Evening workout', exercise: 'Bench Press',
  set: 1, weight: 40, reps: 10, distance: '', duration: '', notes: '', ...overrides
});
const rowCells = (row, extras = []) => [
  row.date, row.workout, row.exercise, row.set, row.weight, row.reps,
  row.distance, row.duration, row.notes, ...extras
];
// Legacy helper regression coverage only. These helpers are deliberately unreachable
// from doPost: protocol-server.test.cjs covers the authenticated HTTP surface.
function importHelper(sheet, rows, extras = {}, form = false) {
  const payload = JSON.stringify({ rows, ...extras });
  try {
    const body = context.readBody_(form ? { parameter: { payload } } : { postData: { contents: payload } });
    context.normalizeWorkoutRows_(body.rows); // Whole-batch validation before header/capacity writes.
    context.ensureHeader_(sheet);
    return { ok: true, written: context.replaceWorkouts_(sheet, body.rows) };
  } catch (error) { return { ok: false, error: error.message }; }
}
let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS ${name}`);
}

test('exact first nine columns plus the six requested columns', () => {
  assert.deepEqual(plain(context.HEADER), HEADER);
});

test('legacy nine-column header upgrades row 1 in place and expands a narrow sheet', () => {
  const data = rowCells(workoutRow());
  const sheet = new MockSheet([LEGACY, data], { columns: 9 });
  context.ensureHeader_(sheet);
  assert.deepEqual(sheet.rows, [HEADER, data]);
  assert.equal(sheet.getLastRow(), 2);
  assert.equal(sheet.maxColumns, 15);
  assert.equal(sheet.operations.some(operation => operation[0] === 'insertRowBefore'), false);
  const count = sheet.operations.length;
  context.ensureHeader_(sheet);
  assert.equal(sheet.operations.length, count, 'an exact fifteen-column header is a no-op');
});

test('empty sheet receives the full header; headerless data remains intact', () => {
  const empty = new MockSheet();
  context.ensureHeader_(empty);
  assert.deepEqual(plain(empty.rows), [HEADER]);
  const cells = rowCells(workoutRow());
  const headerless = new MockSheet([cells]);
  context.ensureHeader_(headerless);
  assert.deepEqual(plain(headerless.rows), [HEADER, cells]);
});

test('rich rows retain all six fields, every supported set type, and numeric zero', () => {
  const sheet = new MockSheet([HEADER]);
  const rows = ['normal', 'warmup', 'failure', 'dropset'].map((setType, index) => workoutRow({
    set: index + 1, weight: 0, reps: 0, distance: 0, duration: 0,
    workoutNotes: 'Workout notes\nsecond line', startTime: '2026-12-02T18:00:00',
    endTime: '2026-12-02T19:00:00', setType, rpe: 0, supersetId: 0
  }));
  assert.deepEqual(importHelper(sheet, rows), { ok: true, written: 4 });
  rows.forEach((row, index) => {
    assert.deepEqual(plain(sheet.rows[index + 1]), rowCells(row, [
      row.workoutNotes, row.startTime, row.endTime, row.setType, 0, 0
    ]));
  });
});

test('legacy helper parses nine-column mobile form data and writes fifteen cells', () => {
  const sheet = new MockSheet([LEGACY]);
  const row = workoutRow({ notes: '[Warmup]', weight: '0', reps: '12' });
  assert.deepEqual(importHelper(sheet, [row], {}, true), { ok: true, written: 1 });
  assert.deepEqual(plain(sheet.rows), [HEADER, rowCells({ ...row, weight: 0, reps: 12 }, ['', '', '', 'warmup', '', ''])]);
});

test('legacy thirteen-set share reimport preserves workout and matching set metadata, without duplicates', () => {
  const incoming = Array.from({ length: 13 }, (_, index) => workoutRow({
    exercise: index < 7 ? 'Bench Press' : 'Row', set: index < 7 ? index + 1 : index - 6,
    weight: 40 + index, reps: 10 - (index % 3)
  }));
  const rich = incoming.map((row, index) => rowCells(row, [
    index === 1 ? 'Complete workout description' : '',
    index === 2 ? '2026-12-02T18:00:00' : '',
    index === 3 ? '2026-12-02T19:10:00' : '',
    ['warmup', 'normal', 'failure', 'dropset'][index % 4], index === 0 ? 0 : 7.5, index === 0 ? 0 : 2
  ]));
  rich[0][8] = 'Keep these exercise notes';
  const unrelated = rowCells(workoutRow({ date: '2026-12-01', workout: 'Unrelated workout' }), ['Untouched', '', '', 'normal', 6, 3]);
  const sheet = new MockSheet([HEADER, ...rich.slice(0, 5), unrelated, ...rich.slice(5)], { maxRows: 15 });
  assert.deepEqual(importHelper(sheet, incoming), { ok: true, written: 13 });
  assert.equal(sheet.rows.length, 15);
  assert.deepEqual(plain(sheet.rows[1]), unrelated);
  const imported = sheet.rows.slice(2);
  imported.forEach((row, index) => {
    assert.equal(row.length, 15);
    assert.deepEqual(plain(row.slice(9, 12)), [
      'Complete workout description', '2026-12-02T18:00:00', '2026-12-02T19:10:00'
    ]);
    assert.deepEqual(plain(row.slice(12)), rich[index].slice(12));
  });
  assert.equal(imported[0][8], 'Keep these exercise notes');
  assert.ok(sheet.operations.some(operation => operation[0] === 'insertRowsAfter'));
  assert.equal(sheet.operations.filter(operation => operation[0] === 'deleteRows').length, 2);
  assert.deepEqual(importHelper(sheet, incoming), { ok: true, written: 13 });
  assert.equal(sheet.rows.length, 15, 'reimport is idempotent');
});

test('missing metadata inherits, while explicit values including zero override previous metadata', () => {
  const old = rowCells(workoutRow(), ['Original description', 'Old start', 'Old end', 'warmup', 9, 4]);
  const sheet = new MockSheet([HEADER, old]);
  const row = workoutRow({ workoutNotes: '', startTime: null, endTime: 'New end', setType: 'normal', rpe: 0, supersetId: 0 });
  assert.deepEqual(importHelper(sheet, [row]), { ok: true, written: 1 });
  assert.deepEqual(plain(sheet.rows[1].slice(9)), ['Original description', 'Old start', 'New end', 'normal', 0, 0]);
});

test('a new exercise does not inherit another exercise\'s RPE or superset', () => {
  const old = rowCells(workoutRow(), ['Workout metadata', 'Start', 'End', 'failure', 9, 3]);
  const sheet = new MockSheet([HEADER, old]);
  assert.deepEqual(importHelper(sheet, [workoutRow({ exercise: 'Squat' })]), { ok: true, written: 1 });
  assert.deepEqual(plain(sheet.rows[1].slice(9)), ['Workout metadata', 'Start', 'End', 'normal', '', '']);
});

test('Date-valued existing sheet rows use the spreadsheet timezone when matching a reimport', () => {
  const old = rowCells(workoutRow(), ['Keep', 'Start', 'End', 'dropset', 0, 0]);
  old[0] = new Date('2026-12-01T23:30:00Z');
  const sheet = new MockSheet([HEADER, old]);
  assert.deepEqual(importHelper(sheet, [workoutRow()]), { ok: true, written: 1 });
  assert.equal(sheet.rows.length, 2);
  assert.equal(sheet.rows[1][9], 'Keep');
});

test('duplicate exercise/set identities preserve metadata by occurrence', () => {
  const row = workoutRow();
  const first = rowCells(row, ['', '', '', 'warmup', 2, 0]);
  const second = rowCells(row, ['', '', '', 'failure', 9, 3]);
  const sheet = new MockSheet([HEADER, first, second]);
  assert.deepEqual(importHelper(sheet, [row, row]), { ok: true, written: 2 });
  assert.deepEqual(plain(sheet.rows.slice(1).map(cells => cells.slice(12))), [first.slice(12), second.slice(12)]);
});

test('invalid dates, identity fields, numeric fields, and metadata reject the entire batch before deletion', () => {
  const invalid = [
    null, {}, workoutRow({ date: '2026-02-30' }), workoutRow({ date: '2026-2-02' }),
    workoutRow({ date: '2026-13-01' }), workoutRow({ workout: '  ' }), workoutRow({ exercise: '' }),
    workoutRow({ workout: {} }), workoutRow({ notes: {} }), workoutRow({ setType: 'invalid' }),
    workoutRow({ supersetId: false })
  ];
  for (const field of ['set', 'weight', 'reps', 'distance', 'duration', 'rpe']) {
    invalid.push(workoutRow({ [field]: 'not numeric' }));
    invalid.push(workoutRow({ [field]: 'Infinity' }));
    invalid.push(workoutRow({ [field]: true }));
  }
  invalid.forEach(row => {
    const original = [HEADER, rowCells(workoutRow(), ['Keep', 'Start', 'End', 'normal', 8, 0])];
    const sheet = new MockSheet(original);
    const response = importHelper(sheet, [workoutRow({ weight: 50 }), row]);
    assert.equal(response.ok, false);
    assert.deepEqual(plain(sheet.rows), original);
    assert.equal(sheet.operations.length, 0, 'no sheet mutations for an invalid batch with an exact header');
  });
});

test('simulated Sheets write failure leaves original workout rows intact', () => {
  const original = [HEADER, rowCells(workoutRow(), ['Keep', 'Start', 'End', 'warmup', 0, 0])];
  const sheet = new MockSheet(original);
  sheet.failWrite = true;
  const response = importHelper(sheet, [workoutRow({ weight: 100 })]);
  assert.equal(response.ok, false);
  assert.match(response.error, /Simulated Sheets write failure/);
  assert.deepEqual(plain(sheet.rows), original);
  assert.equal(sheet.operations.some(operation => operation[0] === 'deleteRows'), false);
});

test('empty import does not replace or delete any workout', () => {
  const original = [HEADER, rowCells(workoutRow())];
  const sheet = new MockSheet(original);
  assert.deepEqual(importHelper(sheet, []), { ok: true, written: 0 });
  assert.deepEqual(plain(sheet.rows), original);
  assert.equal(sheet.operations.length, 0);
});

test('7,340-row CSV batch expands capacity and reimports with one grouped deletion', () => {
  const sheet = new MockSheet([LEGACY], { maxRows: 10, columns: 9 });
  const rows = Array.from({ length: 7340 }, (_, index) => workoutRow({
    workout: `Workout ${Math.floor(index / 12)}`, set: index % 12 + 1,
    workoutNotes: 'Full CSV', setType: 'normal', rpe: 0, supersetId: 0
  }));
  assert.deepEqual(importHelper(sheet, rows), { ok: true, written: 7340 });
  assert.equal(sheet.rows.length, 7341);
  assert.ok(sheet.rows.every(row => row.length === 15));
  sheet.operations = [];
  assert.deepEqual(importHelper(sheet, rows), { ok: true, written: 7340 });
  assert.equal(sheet.rows.length, 7341);
  assert.deepEqual(sheet.operations.filter(operation => operation[0] === 'deleteRows'), [['deleteRows', 2, 7340]]);
});

test('Mera still creates its original five-column header and upserts body measurements', () => {
  const workouts = new MockSheet([LEGACY]);
  const body = new MockSheet([], { name: 'Mera' });
  let created = false;
  activeSpreadsheet = {
    getSheets: () => [workouts],
    getSheetByName: name => name === 'Mera' && created ? body : null,
    insertSheet: name => { assert.equal(name, 'Mera'); created = true; return body; }
  };
  const payload = { kind: 'body', rows: [{ date: '2026-12-02', weight: '80.5', waist: 90, arm: 35, leg: 55 }] };
  assert.equal(context.upsertBody_(context.bodySheet_(activeSpreadsheet), payload.rows), 1);
  assert.deepEqual(plain(body.rows), [
    ['Date', 'Weight_kg', 'Waist_cm', 'Arm_cm', 'Leg_cm'], ['2026-12-02', 80.5, 90, 35, 55]
  ]);
  payload.rows[0].weight = 81;
  assert.equal(context.upsertBody_(context.bodySheet_(activeSpreadsheet), payload.rows), 1);
  assert.equal(body.rows.length, 2);
  assert.equal(body.rows[1][1], 81);
  assert.deepEqual(workouts.rows, [LEGACY], 'body writes never upgrade or touch the workout sheet');
});

test('legacy HTTP workout/body payloads fail closed without acquiring a write lock', () => {
  const before = lockEvents.length;
  for (const kind of [undefined, 'body', 'unknown']) {
    const sheet = new MockSheet([HEADER]);
    activeSpreadsheet = { getSheets: () => { throw new Error('must not access Sheets'); } };
    const response = JSON.parse(context.doPost({ parameter: { payload: JSON.stringify({ kind, rows: [workoutRow()] }) } }).text);
    assert.equal(response.ok, false);
    assert.equal(response.protocol, 2);
    assert.equal(response.code, 'BAD_REQUEST');
    assert.equal(sheet.operations.length, 0);
  }
  assert.equal(lockEvents.length, before);
});

console.log(`\n${passed} tests passed; no external services were called.`);
