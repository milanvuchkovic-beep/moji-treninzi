'use strict';
// Synthetic data only; no app storage, live data, network, or browser access.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const tools = require('../data-tools.js');
const { diagnostics, exportJSON, exportCSV, validateBackup, fingerprintWorkout, parseCSV } = tools;
const header = 'Date,Workout,Exercise,Set,Weight_kg,Reps,Distance_km,Duration_sec,Notes';
const share = (time = '16:40', sets = 'Set 1: 40 kg x 5') => `Test session\nWednesday, Dec 2, 2026 at ${time}\nBench\n${sets}`;
const workout = () => ({ id: 'local-only', date: '2026-12-02', title: 'Test session', exercises: [{ name: 'Bench', sets: [{ weight: 40, reps: 5 }] }] });
const plain = value => JSON.parse(JSON.stringify(value));
const issues = result => result.issues.map(i => i.code);

// Independent column-to-model mapping checks exported cell positions and types.
function decodeExport(csv) {
  const { records, errors } = parseCSV(csv);
  assert.deepEqual(errors, []);
  assert.equal(records[0].cells.length, 15);
  const map = new Map();
  for (const r of records.slice(1)) {
    const c = r.cells, k = c[0] + '\u0000' + c[1];
    if (!map.has(k)) {
      const w = { date: c[0], title: c[1], exercises: [] };
      for (const [index, field] of [[9,'notes'],[10,'startTime'],[11,'endTime']]) if (c[index] !== '') w[field] = c[index];
      map.set(k, w);
    }
    const w = map.get(k);
    let e = w.exercises.find(e => e.name === c[2]);
    if (!e) { e = { name: c[2], sets: [] }; if (c[8] !== '') e.notes = c[8]; w.exercises.push(e); }
    const s = {};
    for (const [index, field] of [[4,'weight'],[5,'reps'],[6,'km'],[7,'seconds'],[13,'rpe']]) if (c[index] !== '') s[field] = Number(c[index]);
    if (c[12]) s.type = c[12];
    if (c[14] !== '') s.supersetId = c[14];
    e.sets.push(s);
  }
  return [...map.values()];
}

test('browser global and CommonJS expose the same isolated API', () => {
  const sandbox = { window: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve('../data-tools.js'), 'utf8'), sandbox);
  assert.deepEqual(Object.keys(sandbox.window.TrackerDataTools).sort(), Object.keys(tools).sort());
  assert.equal(sandbox.window.TrackerDataTools.diagnostics('', []).validForSave, false);
});

test('quoted commas, escaped quotes, multiline notes and physical line numbers', () => {
  const raw = '\uFEFF' + header + '\r\n2026-12-02,"Test, session",Bench,1,40,5,,,"Slow ""pause""\r\nsecond line"\r\n2026-12-02,Test,Row,2,0,8,,,ok\r\n';
  const parsed = parseCSV(raw);
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.records.length, 3);
  assert.equal(parsed.records[1].cells[1], 'Test, session');
  assert.equal(parsed.records[1].cells[8], 'Slow "pause"\r\nsecond line');
  assert.equal(parsed.records[2].line, 4);
  const w = workout(); w.title = 'Test, session';
  const other = { date: '2026-12-02', title: 'Test', exercises: [{ name: 'Row', sets: [{ weight: 0, reps: 8 }] }] };
  assert.equal(diagnostics(raw, [w, other]).inputSets, 2);
  assert.equal(diagnostics(raw, [w, other]).validForSave, true);
});

test('multiline notes that look like Set lines are never counted as share sets', () => {
  const csv = header + '\n2026-12-02,Test session,Bench,1,40,5,,,"First\nSet 2: not a real set\nlast"';
  const d = diagnostics(csv, [workout()]);
  assert.equal(d.inputSets, 1); assert.equal(d.validForSave, true);
});

test('partial import never approves one parsed set out of six input sets', () => {
  const raw = share('16:40', Array.from({ length: 6 }, (_, i) => `Set ${i + 1}: 40 kg x 5`).join('\n'));
  const d = diagnostics(raw, [workout()]);
  assert.equal(d.inputSets, 6); assert.equal(d.parsedSets, 1);
  assert.equal(d.validForSave, false); assert.ok(issues(d).includes('SET_COUNT_MISMATCH'));
});

test('malformed share sets identify exact original line, not just missing total', () => {
  const d = diagnostics(share('16:40', 'Set 1: 40 kg x 5\nSet 2: broken\nSet 3:'), [workout()]);
  const bad = d.issues.filter(i => i.code === 'SHARE_SET');
  assert.deepEqual(bad.map(i => [i.line, i.source]), [[5,'Set 2: broken'],[6,'Set 3:']]);
  assert.equal(d.inputSets, 3); assert.equal(d.validForSave, false);
});

for (const time of ['00:00','9:05','23:59','4:40pm','04:40 p.m.','4:40 PM']) {
  test(`valid share clock ${time}`, () => assert.equal(diagnostics(share(time), [workout()]).validForSave, true));
}
for (const time of ['24:00','16:60','16:40pm','no time']) {
  test(`unsupported share clock ${time} is surfaced even if parser returns a workout`, () => {
    const d = diagnostics(share(time), [workout()]);
    assert.equal(d.validForSave, false); assert.ok(issues(d).includes('SHARE_DATE'));
  });
}

test('share cardio, zero-weight, duration-only and typed sets are recognized', () => {
  const w = workout(); w.exercises[0].sets = [{ km: .5, seconds: 106 }, { seconds: 90 }, { weight: 0, reps: 8, type: 'warmup' }];
  assert.equal(diagnostics(share('16:40', 'Set 1: 0.5 km - 1min 46s\nSet 2: 1min 30s\nSet 3: 0 kg x 8 [Warmup]'), [w]).validForSave, true);
});

test('unknown month names and impossible calendar dates never use a fabricated date', () => {
  for (const date of ['Decemberish 2, 2026', 'Feb 30, 2026', 'Blah 2, 2026']) {
    const raw = share().replace('Dec 2, 2026', date), d = diagnostics(raw, [workout()]);
    assert.equal(d.validForSave, false); assert.ok(issues(d).includes('SHARE_DATE'));
  }
});

test('empty files, unknown text and empty parsed results are unsafe', () => {
  for (const raw of ['', ' \r\n ', 'not an export', header]) assert.equal(diagnostics(raw, []).validForSave, false);
  assert.equal(diagnostics(share(), []).validForSave, false);
});

test('normalized nine-column and native Hevy schemas are recognized', () => {
  const normalized = header + '\n2026-12-02,Test session,Bench,1,40,5,,,';
  const native = 'title,start_time,end_time,description,exercise_title,superset_id,exercise_notes,set_index,set_type,weight_kg,reps,distance_meters,duration_seconds,rpe\nTest session,2 Dec 2026 16:40,,,Bench,,,0,normal,40,5,,,0';
  assert.equal(diagnostics(normalized, [workout()]).validForSave, true);
  assert.equal(diagnostics(native, [workout()]).validForSave, true);
  assert.equal(diagnostics(native.replace('2 Dec 2026 16:40', '2026-12-02T16:40:00'), [workout()]).validForSave, true);
});

test('invalid rows cannot be masked by the parser dropping them', () => {
  const raw = header + '\n2026-12-02,Test session,Bench,1,40,5,,,ok\n,Test session,Other,2,50,8,,,lost';
  const d = diagnostics(raw, [workout()]);
  assert.equal(d.inputSets, 2); assert.equal(d.validForSave, false);
  assert.ok(d.issues.some(i => i.code === 'DATE_INVALID' && i.line === 3));
});

test('equal grand totals cannot hide a completely unparsed workout/exercise row', () => {
  const raw = header + '\n2026-12-02,Test session,Bench,1,40,5,,,ok\n2026-12-02,Test session,Other,1,50,8,,,lost';
  const w = workout(); w.exercises[0].sets.push({ weight: 50, reps: 8 });
  const d = diagnostics(raw, [w]);
  assert.equal(d.inputSets, d.parsedSets); assert.equal(d.validForSave, false);
  assert.ok(d.issues.some(i => i.code === 'UNPARSED_ROW' && i.line === 3));
});

test('CSV widths, quotes, missing exercises and impossible dates are invalid', () => {
  const rows = [
    '2026-12-02,Test session,Bench,1,40,5,,',
    '2026-12-02,Test session,Bench,1,40,5,,,"unterminated',
    '2026-12-02,Test session,Bench,1,40,5,,,bad"quote',
    '2026-12-02,Test session,,1,40,5,,,',
    '2026-02-30,Test session,Bench,1,40,5,,,'
  ];
  for (const row of rows) assert.equal(diagnostics(header + '\n' + row, [workout()]).validForSave, false, row);
});

for (const [field, value] of [['weight',-1],['weight',Infinity],['weight','40oops'],['reps',-1],['reps',1.5],['km',-1],['seconds',-1],['rpe',11],['rpe',NaN]]) {
  test(`invalid parsed numeric ${field}=${String(value)} is rejected`, () => {
    const w = workout(); w.exercises[0].sets[0][field] = value;
    assert.equal(diagnostics(share(), [w]).validForSave, false);
    assert.equal(validateBackup({ version: 1, date: '2026-12-03T00:00:00Z', data: { workouts: [w], bodyLog: [] } }).valid, false);
  });
}

test('raw malformed numeric strings and negatives cannot be sanitized to zero', () => {
  for (const [col, value] of [[4,'-1'],[4,'12oops'],[4,'Infinity'],[5,'1.5'],[5,'-1'],[6,'-3'],[7,'-1']]) {
    const cells = ['2026-12-02','Test session','Bench','1','40','5','','','']; cells[col] = value;
    const d = diagnostics(header + '\n' + cells.join(','), [workout()]);
    assert.equal(d.validForSave, false); assert.ok(issues(d).includes('NUMBER_INVALID'));
  }
});

test('replacement counting is date+title based and never mutates inputs', () => {
  const w = workout(), existing = [workout(), { ...workout(), date: '2026-12-01' }];
  const before = JSON.stringify([w, existing]);
  const d = diagnostics(share(), [w], { existingWorkouts: existing });
  assert.equal(d.replacements, 1); assert.equal(d.validForSave, true);
  assert.ok(issues(d).includes('REPLACEMENTS')); assert.equal(JSON.stringify([w, existing]), before);
});

test('JSON roundtrip is versioned, lossless and returns detached restore data', () => {
  const w = workout(); w.notes = 'Session\nnotes'; w.exercises[0].notes = 'Slow "pause"';
  const body = [{ date: '2026-12-02', weight: 90.5, waist: '', arm: 0, leg: 60 }];
  const json = exportJSON([w], body), backup = JSON.parse(json);
  assert.equal(backup.version, 1); assert.ok(Number.isFinite(Date.parse(backup.date)));
  const restored = validateBackup(backup);
  assert.equal(restored.valid, true); assert.deepEqual(restored.workouts, [w]); assert.deepEqual(restored.bodyLog, body);
  restored.workouts[0].title = 'Changed'; assert.equal(backup.data.workouts[0].title, w.title);
});

test('15-column CSV roundtrip preserves zero values, metadata, quotes and multiline notes', () => {
  const w = workout(); delete w.id;
  Object.assign(w, { notes: 'Session\nwith, comma', startTime: '2026-12-02T16:40:00', endTime: '2026-12-02T17:35:00' });
  w.exercises[0].notes = 'Technique "pause" [Warmup]';
  w.exercises[0].sets = [{ weight: 0, reps: 5, km: 0, seconds: 0, type: 'warmup', rpe: 0, supersetId: '0' }];
  const csv = exportCSV([w]);
  assert.equal(parseCSV(csv).records[0].cells.join(','), header + ',Workout_notes,Start_time,End_time,Set_type,RPE,Superset_id');
  assert.deepEqual(decodeExport(csv), [w]);
  assert.equal((csv.match(/\[Warmup\]/g) || []).length, 1);
  assert.equal(diagnostics(csv, [w]).validForSave, true);
});

test('formula injection is apostrophe-escaped in every dangerous text field', () => {
  const w = workout(); w.title = '=SUM(1,2)'; w.notes = ' \t@payload';
  w.exercises[0].name = '+cmd'; w.exercises[0].notes = '-10+20';
  w.exercises[0].sets[0].supersetId = '\t=HYPERLINK("bad")';
  const before = JSON.stringify(w), row = parseCSV(exportCSV([w])).records[1].cells;
  for (const col of [1,2,8,9,14]) assert.equal(row[col][0], "'", `column ${col}`);
  assert.equal(row[4], '40'); assert.equal(JSON.stringify(w), before);
});

test('invalid backups expose errors and never return partial restore arrays', () => {
  const valid = JSON.parse(exportJSON([workout()], []));
  const cases = [null, [], {}, { ...valid, version: 2 }, { ...valid, date: 'nonsense' },
    { ...valid, data: { workouts: 'oops', bodyLog: [] } },
    { ...valid, data: { workouts: [], bodyLog: [{ date: '2026-02-30', weight: 90 }] } },
    { ...valid, data: { workouts: [], bodyLog: [{ date: '2026-12-02', weight: -1 }] } },
    { ...valid, data: { workouts: [], bodyLog: [{}] } }];
  for (const b of cases) {
    const before = JSON.stringify(b), result = validateBackup(b);
    assert.equal(result.valid, false); assert.ok(result.errors.length); assert.equal('workouts' in result, false);
    assert.equal(JSON.stringify(b), before);
  }
  assert.equal(validateBackup(JSON.parse(exportJSON([], []))).valid, true);
});

test('fingerprints ignore ids/freshness, preserve zero and include defined actual metadata', () => {
  const w = workout(), other = plain(w);
  other.id = 'different'; other.freshUntil = 12345; other.exercises[0].sets[0]._order = 77;
  assert.equal(fingerprintWorkout(w), fingerprintWorkout(other));
  other.exercises[0].sets[0].weight = 0;
  assert.notEqual(fingerprintWorkout(w), fingerprintWorkout(other));
  const a = workout(), b = workout(); b.notes = 'Actual note';
  assert.notEqual(fingerprintWorkout(a), fingerprintWorkout(b));
  b.notes = undefined; assert.equal(fingerprintWorkout(a), fingerprintWorkout(b));
  b.exercises[0].sets[0].type = 'normal'; assert.equal(fingerprintWorkout(a), fingerprintWorkout(b));
});

// Hevy can export zero reps on a timed set or an unsuccessful attempt.
test('explicit zero reps in native/normalized CSV is not silently treated as an invalid file', () => {
  const w = workout(); w.exercises[0].sets[0].reps = 0;
  const csv = exportCSV([w]);
  assert.equal(validateBackup(JSON.parse(exportJSON([w], []))).valid, true);
  assert.equal(diagnostics(csv, [w]).validForSave, true);
});
