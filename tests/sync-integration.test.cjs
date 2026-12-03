'use strict';
// Evaluate only named app functions. All records, storage and HTTP responses are synthetic.
// A fetch stub is mandatory; nothing evaluates initialization or accesses a browser/network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Sync = require('../sync-queue.js');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const enhancements = fs.readFileSync(path.join(__dirname, '..', 'enhancements.js'), 'utf8');
const clone = value => JSON.parse(JSON.stringify(value));

function extractFunction(source, name, indent = '    ') {
  const start = new RegExp(`^${indent}(?:async )?function ${name}\\(`, 'm').exec(source);
  assert.ok(start, `Function ${name} must exist`);
  const tail = source.slice(start.index);
  const close = new RegExp(`^${indent}\\}`, 'm').exec(tail);
  assert.ok(close, `Function ${name} must have a standalone closing boundary`);
  const extracted = tail.slice(0, close.index + close[0].length);
  new vm.Script(extracted, { filename: `extracted-${name}.js` });
  return extracted;
}
function memoryStorage() {
  const values = new Map();
  return {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); }
  };
}
function workout(extra = {}) {
  return {
    id: 'synthetic-local-id', date: '2026-11-01', title: 'Synthetic session',
    exercises: [{ name: 'Synthetic press', sets: [{ weight: 60, reps: 8, type: 'normal' }] }],
    ...extra
  };
}
const body = (extra = {}) => ({ date: '2026-11-01', weight: 81.5, waist: 84, arm: 35, leg: 58, ...extra });
const noop = () => {};
function harness(options = {}) {
  const storage = options.storage || memoryStorage();
  let now = Date.parse('2026-11-02T12:00:00Z');
  class SyntheticDate extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  const context = vm.createContext({
    Date: SyntheticDate,
    allWorkouts: clone(options.workouts || []), bodyLog: clone(options.body || []),
    currentFilter: 'all', customDateStart: '', customDateEnd: '', currentLanguage: 'en',
    TrackerSync: Sync.create(storage), localStorage: storage, BODY_KEY: 'synthetic-body-log',
    window: {}, document: { getElementById() { return null; } },
    console: { warn: noop, error: noop }, alert: noop,
    GOOGLE_SHEETS_CSV_URL: 'https://synthetic.invalid/workouts.csv',
    syncBodySheet: async () => ({ ok: true }),
    fetch: options.fetch || (async () => { throw new Error('Network is forbidden in synthetic tests'); }),
    parseHevyRaw: text => clone((options.responses || {})[text] || []),
    parseBodyCsv: text => clone((options.responses || {})[text] || []),
    bodyCsvHeader: () => ['date', 'weight', 'waist', 'arm', 'leg'],
    TrackerDataTools: { diagnostics: options.diagnostics || (() => ({ validForSave: true })) },
    srText: (_sr, en) => en,
    saveState: noop, refreshViews: noop, renderBodyPanel: noop, updateKpis: noop,
    renderProgressionChart: noop, renderTonnageChart: noop, renderMuscleAnalytics: noop,
    handleWorkoutSearch: noop, refreshEnhancements: noop
  });
  context.window.TrackerSync = context.TrackerSync;
  const functions = ['todayISO', 'addDaysISO', 'getFilteredWorkouts', 'matchesWorkout', 'dedupeWorkouts',
    'preserveWorkoutMetadata', 'upsertParsedWorkouts', 'mergeSheetWorkouts', 'saveBodyLog',
    'mergeBodyRows', 'syncGoogleSheets', 'readBodyCsv'];
  vm.runInContext(functions.map(name => extractFunction(html, name)).join('\n') + '\n'
    + extractFunction(enhancements, 'recoverPendingEdits', ''), context);
  return { context, storage, queue: context.TrackerSync, setNow(value) { now = value; } };
}
function response(text) { return { ok: true, text: async () => text }; }
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test('a pending workout survives stale merges days later and remains visible in all-history filtering', () => {
  const h = harness(), w = workout(); h.queue.stage([w]); h.context.upsertParsedWorkouts([clone(w)]);
  const stale = workout(); stale.exercises[0].sets[0].weight = 30;
  h.setNow(Date.parse('2026-11-12T12:00:00Z'));
  assert.deepEqual(h.queue.acknowledge([stale]), []);
  assert.deepEqual(clone(h.context.mergeSheetWorkouts([stale])), { added: 0, updated: 0 });
  assert.equal(h.context.allWorkouts[0].exercises[0].sets[0].weight, 60);
  assert.equal(h.context.getFilteredWorkouts().length, 1);
  assert.ok(h.queue.find(w));
});

test('readback acknowledgement releases workout protection and subsequent remote edits are accepted', () => {
  const h = harness({ workouts: [workout()] }), w = workout(); h.queue.stage([w]);
  assert.deepEqual(h.queue.acknowledge([clone(w)]), [Sync.key(w)]);
  const remote = workout({ notes: 'Synthetic remote edit' }); remote.exercises[0].sets[0].weight = 70;
  assert.deepEqual(clone(h.context.mergeSheetWorkouts([remote])), { added: 0, updated: 1 });
  assert.deepEqual(clone(h.context.allWorkouts), [remote]);
  assert.deepEqual(Sync.create(h.storage).list(), []);
});

test('same-date/title reimport replaces rows and sets rather than appending duplicates', () => {
  const h = harness(), first = workout(), replacement = workout({ id: 'new-import-id' });
  replacement.exercises[0].sets = [{ weight: 65, reps: 6 }, { weight: 65, reps: 5 }];
  assert.deepEqual(clone(h.context.upsertParsedWorkouts([first])), { added: 1, updated: 0 });
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(clone(h.context.upsertParsedWorkouts([clone(replacement)])), { added: 0, updated: 1 });
    assert.equal(h.context.allWorkouts.length, 1);
    assert.equal(h.context.allWorkouts[0].exercises[0].sets.length, 2);
    assert.equal(h.context.allWorkouts[0].id, 'synthetic-local-id');
  }
});

test('reimport carries required metadata forward before queue staging without mutating its sources', () => {
  const previous = workout({ notes: 'Synthetic session note', durationMinutes: 45,
    startTime: '2026-11-01T16:00:00', endTime: '2026-11-01T16:45:00' });
  previous.exercises[0].notes = 'Controlled pause';
  Object.assign(previous.exercises[0].sets[0], { type: 'failure', rpe: 0, supersetId: '0' });
  const incoming = workout(); delete incoming.exercises[0].sets[0].type;
  const before = clone([previous, incoming]), h = harness({ workouts: [previous] });
  const preserved = h.context.preserveWorkoutMetadata(incoming, previous);
  const expected = clone(previous);
  // Hevy's absent type means a normal set; do not inherit a stale failure tag.
  expected.exercises[0].sets[0].type = 'normal';
  assert.deepEqual(clone(preserved), expected);
  assert.deepEqual([previous, incoming], before);
  h.queue.stage([preserved]); h.context.upsertParsedWorkouts([preserved]);
  assert.deepEqual(h.queue.find(previous).item, expected);
  const missing = workout();
  assert.deepEqual(h.queue.acknowledge([missing]), []);
  assert.ok(h.queue.find(previous));
});

test('metadata preservation never copies set metadata to a changed load/reps pair', () => {
  const previous = workout(); previous.exercises[0].sets[0].rpe = 9;
  const incoming = workout(); incoming.exercises[0].sets[0].weight = 70;
  const h = harness();
  const result = h.context.preserveWorkoutMetadata(incoming, previous);
  assert.equal(result.exercises[0].sets[0].rpe, undefined);
  assert.equal(result.exercises[0].sets[0].weight, 70);
});

test('filtering uses selected dates and does not mutate the master list order', () => {
  const h = harness({ workouts: [workout({ date: '2026-11-01' }), workout({ date: '2026-09-01' })] });
  const original = clone(h.context.allWorkouts);
  assert.deepEqual(clone(h.context.getFilteredWorkouts()).map(w => w.date), ['2026-09-01', '2026-11-01']);
  h.context.currentFilter = '30d';
  assert.deepEqual(clone(h.context.getFilteredWorkouts()).map(w => w.date), ['2026-11-01']);
  h.context.currentFilter = 'custom'; h.context.customDateStart = '2026-11-02'; h.context.customDateEnd = '2026-10-31';
  assert.equal(h.context.getFilteredWorkouts().length, 1);
  assert.deepEqual(clone(h.context.allWorkouts), original);
});

test('pending body data survives stale readback days later while unrelated dates merge', () => {
  const expected = body(), other = body({ date: '2026-10-31', weight: 80 });
  const h = harness({ body: [expected] }); h.queue.stage([expected], 'body');
  h.setNow(Date.parse('2026-11-12T12:00:00Z'));
  const stale = body({ weight: 75 });
  assert.deepEqual(h.queue.acknowledge([stale, other], 'body'), []);
  h.context.mergeBodyRows([stale, other]);
  assert.deepEqual(clone(h.context.bodyLog), [expected, other]);
  assert.deepEqual(JSON.parse(h.storage.getItem('synthetic-body-log')), [expected, other]);
});

test('matching body readback clears queue and later remote updates are allowed', async () => {
  const expected = body(), remote = body({ weight: 82 });
  const responses = { confirmation: [expected], remote: [remote] };
  let token = 'confirmation';
  const h = harness({ body: [expected], responses, fetch: async () => response(token) });
  h.queue.stage([expected], 'body');
  assert.deepEqual(clone(await h.context.readBodyCsv('https://synthetic.invalid/body.csv', { silent: true })), { ok: true, count: 1 });
  assert.equal(h.queue.find(expected, 'body'), null);
  token = 'remote'; await h.context.readBodyCsv('https://synthetic.invalid/body.csv', { silent: true });
  assert.deepEqual(clone(h.context.bodyLog), [remote]);
});

test('pending replay restores authoritative workouts and body entries after a new instance', () => {
  const storage = memoryStorage(), first = harness({ storage }), expected = workout(), measurement = body();
  first.queue.stageBatch([{ item: expected }, { item: measurement, kind: 'body' }]);
  const stale = workout(); stale.exercises[0].sets[0].weight = 20;
  const restarted = harness({ storage, workouts: [stale], body: [body({ weight: 70 })] });
  restarted.context.recoverPendingEdits();
  assert.deepEqual(clone(restarted.context.allWorkouts), [expected]);
  assert.deepEqual(clone(restarted.context.bodyLog), [measurement]);
  restarted.context.recoverPendingEdits();
  assert.equal(restarted.context.allWorkouts.length, 1); assert.equal(restarted.context.bodyLog.length, 1);
  restarted.context.allWorkouts[0].exercises[0].sets[0].weight = 999;
  assert.equal(restarted.queue.find(expected).item.exercises[0].sets[0].weight, 60);
});

test('rejected workout CSV must not acknowledge an otherwise matching queued row', async () => {
  const expected = workout();
  const h = harness({ workouts: [expected], responses: { invalid: [expected] },
    fetch: async () => response('invalid'), diagnostics: () => ({ validForSave: false }) });
  h.queue.stage([expected]);
  await h.context.syncGoogleSheets({ silent: true, workoutsOnly: true });
  assert.ok(h.queue.find(expected), 'Diagnostics rejected the whole readback; pending protection must remain');
});

test('an older workout response cannot overwrite a newer readback that just acknowledged local data', async () => {
  const expected = workout(), stale = workout(); stale.exercises[0].sets[0].weight = 30;
  const slow = deferred(), fast = deferred(); let calls = 0;
  const h = harness({ workouts: [expected], responses: { stale: [stale], latest: [expected] },
    fetch: () => ++calls === 1 ? slow.promise : fast.promise });
  h.queue.stage([expected]);
  const olderRequest = h.context.syncGoogleSheets({ silent: true, workoutsOnly: true });
  const newerRequest = h.context.syncGoogleSheets({ silent: true, workoutsOnly: true });
  assert.equal(calls, 2);
  fast.resolve(response('latest')); await newerRequest;
  assert.equal(h.queue.find(expected), null);
  slow.resolve(response('stale')); await olderRequest;
  assert.deepEqual(clone(h.context.allWorkouts), [expected], 'A late stale response must not regress the confirmed workout');
});

test('an older body response cannot overwrite a newer readback that just acknowledged local data', async () => {
  const expected = body(), stale = body({ weight: 70 });
  const slow = deferred(), fast = deferred(); let calls = 0;
  const h = harness({ body: [expected], responses: { stale: [stale], latest: [expected] },
    fetch: () => ++calls === 1 ? slow.promise : fast.promise });
  h.queue.stage([expected], 'body');
  const olderRequest = h.context.readBodyCsv('https://synthetic.invalid/body.csv', { silent: true });
  const newerRequest = h.context.readBodyCsv('https://synthetic.invalid/body.csv', { silent: true });
  assert.equal(calls, 2);
  fast.resolve(response('latest')); await newerRequest;
  assert.equal(h.queue.find(expected, 'body'), null);
  slow.resolve(response('stale')); await olderRequest;
  assert.deepEqual(clone(h.context.bodyLog), [expected], 'A late stale response must not regress the confirmed measurement');
});
