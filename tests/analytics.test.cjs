'use strict';
// Synthetic fixtures only. No real workout data, browser, network, or libraries.
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const A = require('../analytics.js');
const exercise = (name, sets, extra = {}) => ({ name, sets, ...extra });
const workout = (exercises, extra = {}) => ({ date: '2026-01-02', exercises, ...extra });
const lift = (sets, name = 'Bench Press (Barbell)') => exercise(name, sets);
const row = (seconds, notes = 'Rest 2 minutes', extra = {}) => workout([
  exercise('Rowing Machine', seconds.map(sec => ({ km: 0.5, seconds: sec })), { notes })
], extra);
const deepFreeze = value => {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
};

test('exports the same small API in CommonJS and a plain browser global', () => {
  const context = vm.createContext({ window: {} });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'analytics.js'), 'utf8'), context);
  assert.deepEqual(Object.keys(context.window.WorkoutAnalytics), Object.keys(A));
  assert.equal(context.window.WorkoutAnalytics.sessionSummary(workout([])).allSets, 0);
  assert.equal(Object.isFrozen(A), true);
});

test('warmup exclusion is type-based, case/whitespace tolerant; failure/drop sets work', () => {
  for (const type of ['warmup', ' WarmUp ']) assert.equal(A.isWorkingSet({ type }), false);
  for (const type of [undefined, 'normal', 'failure', 'dropset']) assert.equal(A.isWorkingSet({ type }), true);
  assert.equal(A.isWorkingSet(null), false);
  assert.equal(A.isWorkingSet({ notes: '[Warmup]' }), true); // Parser owns note->type conversion.
});

test('session counts all sets but only working sets contribute volume and reps', () => {
  const result = A.sessionSummary(workout([lift([
    { weight: 200, reps: 10, type: 'warmup' },
    { weight: 20.25, reps: 8 }, { weight: 17.5, reps: 4, type: 'dropset' }
  ])]));
  assert.deepEqual([result.allSets, result.warmupSets, result.workingSets], [3, 1, 2]);
  assert.equal(result.strengthVolume, 232);
  assert.equal(result.totalReps, 12);
  assert.equal(result.maxWeight, 20.25);
  assert.equal(result.repsAtMaxWeight, 8);
  assert.equal(result.volumeComplete, true);
});

test('no dumbbell doubling, rounding, or title-derived multipliers', () => {
  const result = A.sessionSummary(workout([lift([{ weight: 12.345, reps: 7 }], 'Dumbbell Press')], { title: 'Double all weights' }));
  assert.equal(result.strengthVolume, 12.345 * 7);
});

test('missing, invalid and explicit zero measurements are distinct', () => {
  const absent = A.sessionSummary(workout([lift([{ reps: 5 }])]));
  assert.equal(absent.strengthVolume, null);
  assert.equal(absent.unknownVolumeSets, 1);
  assert.equal(absent.volumeComplete, false);
  const zero = A.sessionSummary(workout([lift([{ weight: 0, reps: 5 }])]));
  assert.equal(zero.strengthVolume, 0);
  assert.equal(zero.maxWeight, 0);
  const partial = A.sessionSummary(workout([lift([{ weight: 10, reps: 5 }, { weight: '', reps: 4 }])]));
  assert.equal(partial.strengthVolume, 50);
  assert.equal(partial.volumeSets, 1);
  assert.equal(partial.unknownVolumeSets, 1);
  assert.equal(partial.volumeComplete, false);
  assert.equal(A.sessionSummary(null).strengthVolume, null);
});

test('finite numeric strings are accepted; NaN, infinity, negatives, booleans are not', () => {
  const valid = A.sessionSummary(workout([lift([{ weight: '20.5', reps: '4' }])]));
  assert.equal(valid.strengthVolume, 82);
  for (const weight of [NaN, Infinity, -10, true, false, {}, 'bad', 'Infinity', '  ']) {
    const result = A.sessionSummary(workout([lift([{ weight, reps: 5 }])]));
    assert.equal(result.strengthVolume, null);
    assert.equal(result.maxWeight, null);
  }
  const overflow = A.sessionSummary(workout([lift([{ weight: 1e308, reps: 1e308 }])]));
  assert.equal(overflow.strengthVolume, null);
  assert.equal(overflow.volumeComplete, false);
  const sumOverflow = A.sessionSummary(workout([lift([{ weight: 1e308, reps: 1 }, { weight: 1e308, reps: 1 }])]));
  assert.equal(sumOverflow.strengthVolume, null);
  assert.equal(sumOverflow.volumeComplete, false);
});

test('unassisted pull-ups use dated bodyweight only for unweighted or explicit added loads', () => {
  const dates = [];
  const bw = date => { dates.push(date); return 80; };
  const summary = sets => A.sessionSummary(workout([lift(sets, 'Pull Up (Neutral Grip)')]), bw);
  assert.equal(summary([{ reps: 5 }]).strengthVolume, 400);
  assert.equal(summary([{ weight: 0, reps: 5 }]).strengthVolume, 400);
  assert.equal(summary([{ weight: 10, reps: 5 }]).strengthVolume, 50); // Unknown convention: exact record.
  assert.equal(summary([{ addedWeight: 10, reps: 5 }]).strengthVolume, 450);
  assert.equal(summary([{ weight: 10, weightConvention: 'added', reps: 5 }]).strengthVolume, 450);
  assert.equal(summary([{ weight: 90, weightConvention: 'total', reps: 5 }]).strengthVolume, 450);
  assert.equal(summary([{ weight: 0, weightConvention: 'total', reps: 5 }]).strengthVolume, 0);
  assert.ok(dates.every(date => date === '2026-01-02'));
});

test('pull-up unknown bodyweight/added load is not invented, nor is assistance inverted', () => {
  const pull = sets => workout([lift(sets, 'Pull Up')]);
  assert.equal(A.sessionSummary(pull([{ reps: 5 }])).strengthVolume, null);
  for (const bw of [undefined, null, 0, Infinity, -80, '']) {
    assert.equal(A.sessionSummary(pull([{ reps: 5 }]), () => bw).strengthVolume, null);
  }
  assert.equal(A.sessionSummary(pull([{ addedWeight: -5, reps: 5 }]), () => 80).strengthVolume, null);
  const assisted = workout([lift([{ weight: 25, reps: 6 }], 'Pull Up (Assisted)')]);
  assert.equal(A.sessionSummary(assisted, () => 80).strengthVolume, 150);
});

test('exercise comparison keeps reps AT max load rather than unrelated max reps', () => {
  const current = lift([{ weight: 60, reps: 6 }, { weight: 40, reps: 15 }]);
  const previous = lift([{ weight: 60, reps: 5 }, { weight: 40, reps: 10 }]);
  const result = A.compareExercise(current, previous);
  assert.equal(result.current.repsAtMaxWeight, 6);
  assert.deepEqual(result.delta, { maxWeight: 0, repsAtMaxWeight: 1, totalReps: 6, strengthVolume: 260 });
});

test('higher weight and lower reps remain separate descriptive metrics, not a strength claim', () => {
  const result = A.compareWorkouts(workout([lift([{ weight: 65, reps: 4 }])]), workout([lift([{ weight: 60, reps: 8 }])]));
  assert.equal(result.exercises[0].delta.maxWeight, 5);
  assert.equal(result.exercises[0].delta.repsAtMaxWeight, null);
  assert.equal(result.exercises[0].delta.totalReps, -4);
  assert.equal(result.exercises[0].delta.strengthVolume, -220);
  assert.equal('strengthIncreased' in result, false);
  assert.equal('overallStrength' in result, false);
});

test('exact exercise matching and missing exercises do not become zero baselines', () => {
  const a = lift([{ weight: 20, reps: 5 }], 'Bench');
  const b = lift([{ weight: 20, reps: 5 }], 'bench');
  assert.equal(A.compareExercise(a, b).comparable, false);
  assert.equal(A.compareExercise(a, b).reason, 'exercise-name-mismatch');
  const missing = A.compareExercise(a, null);
  assert.equal(missing.reason, 'missing-exercise');
  assert.equal(missing.delta.strengthVolume, null);
  assert.equal(A.compareWorkouts(workout([a]), workout([b])).exercises.length, 2);
});

test('partial volume or reps cannot generate misleading comparable deltas', () => {
  const partial = lift([{ weight: 10, reps: 5 }, { reps: 3 }]);
  assert.equal(A.compareExercise(partial, lift([{ weight: 10, reps: 3 }])).delta.strengthVolume, null);
  const missingReps = lift([{ weight: 10 }]);
  assert.equal(A.compareExercise(missingReps, lift([{ weight: 10, reps: 3 }])).delta.totalReps, null);
});

test('duplicate same-name exercise blocks merge and bodyweight receives each session date', () => {
  const current = workout([lift([{ reps: 2 }], 'Pull Up'), lift([{ reps: 3 }], 'Pull Up')]);
  const previous = workout([lift([{ reps: 5 }], 'Pull Up')], { date: '2026-01-01' });
  const result = A.compareWorkouts(current, previous, { bodyweightOn: date => date === '2026-01-02' ? 80 : 79 });
  assert.equal(result.exercises.length, 1);
  assert.equal(result.exercises[0].current.strengthVolume, 400);
  assert.equal(result.exercises[0].delta.strengthVolume, 5);
});

test('only actual 500m intervals count, positive seconds, no warmups', () => {
  const w = workout([exercise('Concept2 RowErg', [
    { km: 0.5, seconds: 100 }, { km: 0.499, seconds: 101 }, { km: 0.501, seconds: 102 },
    { km: 0.498999, seconds: 103 }, { km: 0.501001, seconds: 104 },
    { km: 0.45, seconds: 100 }, { km: 0.55, seconds: 100 }, { seconds: 100 },
    { km: 0.5, seconds: 0 }, { km: 0.5, seconds: Infinity },
    { km: 0.5, seconds: 90, type: 'warmup' }
  ]), lift([{ km: 0.5, seconds: 100 }])], { title: '4x500m 2min rest' });
  assert.deepEqual(A.rowingIntervals(w).map(i => i.seconds), [100]);
  assert.equal(A.rowingIntervals(w)[0].restNotes, null);
});

test('rowing session totals exclude warmups and pace only uses complete distance/time pairs', () => {
  const w = workout([exercise('Rowing Machine', [
    { km: 1, seconds: 240, type: 'warmup' }, { km: 0.5, seconds: 100 },
    { km: 0.5, seconds: 110 }, { km: 1 }, { seconds: 30 }
  ])]);
  const result = A.sessionSummary(w);
  assert.equal(result.strengthVolume, null);
  assert.deepEqual(result.rowing, { sets: 4, distanceKm: 2, totalSeconds: 240,
    avg500Seconds: 105, intervalCount: 2, avgIntervalSeconds: 105, best500Seconds: 100 });
});

test('rowing comparison: equal count and explicitly matching rest, positive delta is faster', () => {
  const result = A.rowingComparison(row([100, 102], ' Rest   2 minutes '), row([104, 106], 'rest 2 MINUTES'));
  assert.equal(result.comparable, true);
  assert.equal(result.reason, null);
  assert.deepEqual(result.current, { count: 2, avgSeconds: 101 });
  assert.deepEqual(result.previous, { count: 2, avgSeconds: 105 });
  assert.equal(result.deltaSeconds, 4);
  assert.equal(A.rowingComparison(row([108, 110]), row([104, 106])).deltaSeconds, -4);
});

test('rowing rejects missing/changed rest, changed count, absent or inexact intervals', () => {
  assert.equal(A.rowingComparison(row([100], ''), row([105], '')).reason, 'missing-rest-protocol');
  assert.equal(A.rowingComparison(row([100], ''), row([105])).reason, 'missing-rest-protocol');
  const changed = A.rowingComparison(row([100], 'Rest 1 minute'), row([105], 'Rest 2 minutes'));
  assert.equal(changed.reason, 'rest-protocol-mismatch');
  assert.equal(changed.deltaSeconds, null);
  assert.equal(A.rowingComparison(row([100, 101]), row([105])).reason, 'interval-count-mismatch');
  assert.equal(A.rowingComparison(null, row([105])).reason, 'missing-intervals');
  const inexact = workout([exercise('Rowing Machine', [{ km: 0.52, seconds: 100 }], { notes: 'Rest 2 minutes' })]);
  assert.equal(A.rowingComparison(inexact, row([105])).comparable, false);
  assert.equal(A.rowingComparison(row([100], '', { title: 'Rest 2 minutes' }), row([105], '', { title: 'Rest 2 minutes' })).comparable, false);
});

test('explicit restNotes and set-specific rest notes are honored conservatively', () => {
  const a = row([100], '');
  a.exercises[0].restNotes = '120 seconds';
  const b = row([105], '');
  b.exercises[0].restNotes = '120 seconds';
  assert.equal(A.rowingComparison(a, b).comparable, true);
  a.exercises[0].sets[0].notes = 'Rest 30 seconds';
  assert.equal(A.rowingComparison(a, b).reason, 'rest-protocol-mismatch');
});

test('exercise history is exact-name, ascending, merges duplicates and does not mutate', () => {
  const rows = deepFreeze([
    workout([lift([{ weight: 30, reps: 5 }])], { date: '2026-01-03', id: 'new' }),
    workout([lift([{ weight: 20, reps: 5 }]), lift([{ weight: 20, reps: 2 }])], { date: '2026-01-01', id: 'old' }),
    workout([lift([{ weight: 50, reps: 5 }], 'bench press (barbell)')])
  ]);
  const result = A.exerciseHistory(rows, 'Bench Press (Barbell)');
  assert.deepEqual(result.map(item => item.workoutId), ['old', 'new']);
  assert.equal(result[0].summary.strengthVolume, 140);
  assert.equal(rows[0].id, 'new');
});

test('muscle summaries use caller mapping, prefiltered periods, only working sets', () => {
  const map = name => name === 'Bench' ? 'Chest' : name === 'Pull Up' ? 'Back' : null;
  const selected = [workout([
    lift([{ weight: 100, reps: 10, type: 'warmup' }, { weight: 20, reps: 5 }], 'Bench'),
    lift([{ reps: 4 }], 'Pull Up'), lift([{ seconds: 30 }], 'Plank'),
    lift([{ weight: 20, reps: 5, type: 'warmup' }], 'Warmups only')
  ])];
  const result = A.muscleSummary(selected, map, { bodyweightOn: () => 80 });
  assert.deepEqual(result.map(g => g.muscle), ['Chest', 'Back', 'Other']);
  assert.equal(result[0].workingSets, 1);
  assert.equal(result[0].strengthVolume, 100);
  assert.equal(result[1].strengthVolume, 320);
  assert.equal(result[2].strengthVolume, null);
  assert.deepEqual(A.muscleSummary([], map), []);
  assert.equal(A.muscleSummary(selected)[0].muscle, 'Other');
});

test('muscle period comparison is descriptive and missing groups stay null', () => {
  const map = name => name;
  const result = A.compareMuscles(
    [workout([lift([{ weight: 20, reps: 6 }], 'Chest'), lift([{ weight: 10, reps: 5 }], 'Arms')])],
    [workout([lift([{ weight: 20, reps: 5 }], 'Chest')])], map);
  assert.deepEqual(result[0].delta, { workingSets: 0, totalReps: 1, strengthVolume: 20 });
  assert.equal(result[1].previous, null);
  assert.equal(result[1].delta.strengthVolume, null);
});

test('all public helpers tolerate empty inputs and never mutate frozen workouts', () => {
  assert.deepEqual(A.rowingIntervals(undefined), []);
  assert.deepEqual(A.exerciseHistory(undefined, 'Bench'), []);
  assert.deepEqual(A.muscleSummary(undefined), []);
  assert.deepEqual(A.compareMuscles(undefined, undefined), []);
  assert.equal(A.compareExercise(null, null).delta.maxWeight, null);
  const w = deepFreeze(row([100, 110]));
  A.sessionSummary(w);
  A.compareWorkouts(w, w);
  A.rowingIntervals(w);
  A.rowingComparison(w, w);
  A.exerciseHistory([w], 'Rowing Machine');
  A.muscleSummary([w], () => 'Cardio');
  A.compareMuscles([w], [w], () => 'Cardio');
});

test('explicit Unassisted label is not confused with Assisted', () => {
  const w = workout([lift([{ reps: 5 }], 'Pull Up (Unassisted)')]);
  assert.equal(A.sessionSummary(w, () => 80).strengthVolume, 400);
});

test('interval indices refer to original arrays and huge finite times average safely', () => {
  const w = workout([exercise('Rowing Machine', [null, { km: 0.5, seconds: 100 }])]);
  assert.equal(A.rowingIntervals(w)[0].setIndex, 1);
  const result = A.rowingComparison(row([1e308, 1e308]), row([1e308, 1e308]));
  assert.equal(result.current.avgSeconds, 1e308);
  assert.equal(result.deltaSeconds, 0);
});
