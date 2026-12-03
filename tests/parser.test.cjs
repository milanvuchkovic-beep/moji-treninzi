'use strict';
// Synthetic fixtures only. No user workout data or network calls.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const ctx = vm.createContext({});
function block(start, end) {
  const a = html.indexOf(start), b = html.indexOf(end, a);
  assert.ok(a >= 0 && b > a);
  return html.slice(a, b);
}
vm.runInContext(block('    function todayISO() {', '    function addDaysISO(')
  + block('    function parseNum(value) {', '    function refreshViews() {')
  + block('    function workoutsToSheetRows(workouts) {', '    function readStoredAppendUrl() {'), ctx);
const plain = value => JSON.parse(JSON.stringify(value));
const parse = text => plain(ctx.parseHevyRaw(text));
const sample = time => `Test session\nWednesday, Dec 2, 2026 at ${time}\n\nRowing Machine\n"Two minutes rest"\nSet 1: 0.5 km - 1min 46s\n\nBench Press (Barbell)\nSet 1: 40 kg x 5 [Warmup]\nSet 2: 60 kg x 8\n\nPull Up\nSet 1: 7 reps\n`;

for (const time of ['00:00', '9:05', '16:40', '23:59', '4:40pm', '04:40 p.m.', '4:40 PM']) {
  test(`share import supports ${time}`, () => {
    const workouts = parse(sample(time));
    assert.equal(workouts.length, 1);
    assert.equal(workouts[0].date, '2026-12-02');
    assert.equal(plain(ctx.workoutsToSheetRows(workouts)).length, 4);
  });
}

test('12-hour and 24-hour imports are equivalent', () => assert.deepEqual(parse(sample('16:40')), parse(sample('4:40pm'))));
test('invalid clock ranges are rejected', () => {
  for (const time of ['24:00', '16:60', '16:40pm']) assert.equal(ctx.isHevyDateLine(`Dec 2, 2026 at ${time}`), false);
});
test('CRLF, Hevy footer and links do not affect import', () => {
  assert.deepEqual(parse(sample('16:40').replace(/\n/g, '\r\n') + '\r\n@hevyapp\r\nhttps://hevy.com/example'), parse(sample('16:40')));
});
test('workout source is Sheets and no history is embedded', () => {
  assert.ok(!html.includes('SEED_WORKOUTS'));
  assert.match(html, /let allWorkouts = \[\];/);
  assert.match(html, /pub\?gid=0&single=true&output=csv/);
  assert.match(html, /type="file" accept="\.csv,text\/csv"/);
});
test('legacy nine-column Sheets CSV still imports', () => {
  const workouts = parse('Date,Workout,Exercise,Set,Weight_kg,Reps,Distance_km,Duration_sec,Notes\n2026-12-02,Test,Bench Press,1,40,5,,, [Warmup]\n');
  assert.equal(workouts.length, 1);
  assert.equal(workouts[0].exercises[0].sets[0].type, 'warmup');
});
test('all15 columns preserve workout and set metadata, including zero', () => {
  const csv = 'Date,Workout,Exercise,Set,Weight_kg,Reps,Distance_km,Duration_sec,Notes,Workout_notes,Start_time,End_time,Set_type,RPE,Superset_id\n'
    + '2026-12-02,Test,Bench Press,1,40,5,,,"Technique [Warmup]",Session note,2026-12-02T16:40:00,2026-12-02T17:35:00,warmup,0,0\n';
  const [w] = parse(csv);
  assert.equal(w.durationMinutes, 55);
  assert.equal(w.notes, 'Session note');
  assert.equal(w.startTime, '2026-12-02T16:40:00');
  assert.deepEqual(w.exercises[0].sets, [{ weight: 40, reps: 5, type: 'warmup', rpe: 0, supersetId: '0' }]);
  const [row] = plain(ctx.workoutsToSheetRows([w]));
  assert.equal(row.workoutNotes, 'Session note');
  assert.equal(row.endTime, '2026-12-02T17:35:00');
  assert.equal(row.setType, 'warmup');
  assert.equal(row.rpe, 0);
  assert.equal(row.supersetId, '0');
});
test('explicit kilometres are never treated as metres', () => {
  const [w] = parse('Date,Workout,Exercise,Set,Distance_km,Duration_sec\n2026-12-02,Test,Cycling,1,42,3600\n');
  assert.equal(w.exercises[0].sets[0].km, 42);
});
test('inline application JavaScript is syntactically valid', () => {
  for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) if (match[1].trim()) new vm.Script(match[1]);
});

const transportHeader = 'Date,Workout,Exercise,Set,Weight_kg,Reps,Distance_km,Duration_sec,Notes,Workout_notes,Start_time,End_time,Set_type,RPE,Superset_id';
function transportCSV(rows) {
  const cell = value => /[",\r\n]/.test(String(value)) ? '"' + String(value).replace(/"/g, '""') + '"' : String(value);
  return transportHeader + '\n' + rows.map(r => [r.date, r.workout, r.exercise, r.set, r.weight, r.reps, r.distance, r.duration,
    r.notes, r.workoutNotes, r.startTime, r.endTime, r.setType, r.rpe, r.supersetId].map(cell).join(',')).join('\n') + '\n';
}

for (const type of ['warmup', 'failure', 'dropset']) {
  for (const exerciseNotes of ['', 'Technique, "controlled" descent']) {
    test(`actual serializer/parser keeps ${type} only in Set_type with ${exerciseNotes ? 'exercise notes' : 'blank notes'}`, () => {
      const w = { id: 'w-2026-12-03-transport', date: '2026-12-03', title: 'Transport', notes: 'Session, "steady" effort',
        startTime: '2026-12-03T15:00:00', endTime: '2026-12-03T15:45:00',
        exercises: [{ name: 'Press', ...(exerciseNotes ? { notes: exerciseNotes } : {}),
          sets: [{ weight: 40, reps: 5, type, rpe: 0, supersetId: '0' }, { weight: 45, reps: 4, type, rpe: 8, supersetId: 'A' }] }] };
      const original = plain(w), rows = plain(ctx.workoutsToSheetRows([w]));
      assert.deepEqual(rows.map(r => r.notes), [exerciseNotes, exerciseNotes]);
      assert.deepEqual(rows.map(r => r.setType), [type, type]);
      assert.equal(rows[0].rpe, 0);
      assert.equal(rows[0].supersetId, '0');
      assert.deepEqual(parse(transportCSV(rows)), [{ ...w, durationMinutes: 45 }]);
      assert.deepEqual(w, original, 'Serialization must not mutate the workout');
    });
  }
}

test('actual serializer/parser distinguishes explicit zero measurements from absent fields', () => {
  const sets = [
    { weight: 40, reps: 0, km: 0, seconds: 0 },
    { weight: 0, reps: 8, km: 0, seconds: 0 },
    { weight: 40, reps: 5 },
    { reps: 5 }
  ];
  const w = { id: 'w-2026-12-03-zero-metrics', date: '2026-12-03', title: 'Zero metrics', exercises: [{ name: 'Press', sets }] };
  const rows = plain(ctx.workoutsToSheetRows([w]));
  assert.deepEqual(rows.map(r => [r.weight, r.reps, r.distance, r.duration]), [
    [40, 0, 0, 0], [0, 8, 0, 0], [40, 5, '', ''], ['', 5, '', '']
  ]);
  assert.deepEqual(parse(transportCSV(rows)), [w]);
});

test('CSV nonblank zero spellings and clock zero preserve existing measurement rounding', () => {
  const [w] = parse(transportHeader + '\n'
    + '2026-12-03,Zero spellings,Press,1,40,0.0,0.000,0:00,,,,,,,\n'
    + '2026-12-03,Zero spellings,Press,2,40.126,5,0.1236,60.26,,,,,,,\n');
  assert.deepEqual(w.exercises[0].sets, [
    { weight: 40, reps: 0, km: 0, seconds: 0 },
    { weight: 40.13, reps: 5, km: 0.124, seconds: 60.3 }
  ]);
});
