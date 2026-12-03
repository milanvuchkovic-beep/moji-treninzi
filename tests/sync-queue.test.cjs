'use strict';
// Synthetic records and in-memory storage only. No browser, live data, or network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Sync = require('../sync-queue.js');
const clone = value => JSON.parse(JSON.stringify(value));

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    failWrites: false,
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) {
      if (this.failWrites) throw Object.assign(new Error('Synthetic quota exceeded'), { name: 'QuotaExceededError' });
      values.set(key, String(value));
    }
  };
}
function workout() {
  return {
    id: 'synthetic-local-id', date: '2026-11-01', title: 'Synthetic strength session',
    notes: 'Session note', startTime: '2026-11-01T16:00:00', endTime: '2026-11-01T16:45:00',
    exercises: [
      { name: 'Synthetic press', notes: 'Controlled pause', sets: [
        { weight: 40, reps: 5, type: 'warmup', rpe: 0, supersetId: '0' },
        { weight: 60, reps: 8, type: 'normal', rpe: 8, supersetId: 'A' }
      ] },
      { name: 'Synthetic row', sets: [{ km: 0.5, seconds: 106, type: 'normal' }] }
    ]
  };
}
const body = () => ({ date: '2026-11-01', weight: 81.5, waist: 84, arm: 35, leg: 58 });

test('CommonJS exports comparators, key and isolated queue constructor', () => {
  for (const name of ['create', 'sameWorkout', 'sameBody', 'key']) assert.equal(typeof Sync[name], 'function');
  assert.equal(Sync.key(workout()), 'workout:2026-11-01||Synthetic strength session');
  assert.equal(Sync.key(body(), 'body'), 'body:2026-11-01');
});

test('workout and body staging survive a new queue instance with metadata intact', () => {
  const storage = memoryStorage(), queue = Sync.create(storage), w = workout(), b = body();
  queue.stage([w]); queue.stage([b], 'body');
  const reopened = Sync.create(storage);
  assert.deepEqual(reopened.list(), queue.list());
  assert.deepEqual(reopened.find(w).item, w);
  assert.deepEqual(reopened.find(b, 'body').item, b);
  assert.equal(reopened.find(w).state, 'local');
  assert.equal(reopened.find(w).attempts, 0);
  assert.ok(Number.isFinite(Date.parse(reopened.find(w).savedAt)));
});

test('mark sent/error records attempts but never acknowledges or changes queued data', () => {
  const storage = memoryStorage(), queue = Sync.create(storage), w = workout();
  queue.stage([w]);
  queue.mark([w], 'sent');
  assert.equal(queue.find(w).state, 'sent');
  assert.equal(queue.find(w).attempts, 1);
  assert.deepEqual(queue.find(w).item, w);
  queue.mark([w], 'error', 'workout', 'Synthetic failed submission');
  assert.equal(queue.find(w).state, 'error');
  assert.equal(queue.find(w).attempts, 2);
  assert.match(queue.find(w).error, /Synthetic failed/);
  assert.equal(Sync.create(storage).list().length, 1);
});

test('stale readback does not acknowledge a restaged same-key edit; exact latest readback does', () => {
  const storage = memoryStorage(), queue = Sync.create(storage), old = workout(), latest = workout();
  latest.exercises[0].sets[1].weight = 65;
  queue.stage([old]); queue.mark([old], 'sent'); queue.stage([latest]);
  assert.deepEqual(queue.acknowledge([old]), []);
  assert.deepEqual(queue.find(latest).item, latest);
  assert.equal(queue.list().length, 1);
  assert.deepEqual(queue.acknowledge([clone(latest)]), [Sync.key(latest)]);
  assert.deepEqual(Sync.create(storage).list(), []);
});

const workoutMismatches = [
  ['missing workout', () => null],
  ['different date', w => { w.date = '2026-10-31'; }],
  ['different title', w => { w.title = 'Other synthetic session'; }],
  ['exercise count', w => { w.exercises.pop(); }],
  ['exercise name', w => { w.exercises[0].name = 'Other synthetic press'; }],
  ['set count', w => { w.exercises[0].sets.pop(); }],
  ['reps', w => { w.exercises[0].sets[0].reps++; }],
  ['load', w => { w.exercises[0].sets[0].weight++; }],
  ['distance', w => { w.exercises[1].sets[0].km = 0.6; }],
  ['duration', w => { w.exercises[1].sets[0].seconds++; }],
  ['set type', w => { w.exercises[0].sets[0].type = 'normal'; }],
  ['required workout notes', w => { delete w.notes; }],
  ['required start time', w => { delete w.startTime; }],
  ['required end time', w => { delete w.endTime; }],
  ['required exercise notes', w => { delete w.exercises[0].notes; }],
  ['required RPE including zero', w => { delete w.exercises[0].sets[0].rpe; }],
  ['required superset id including zero', w => { delete w.exercises[0].sets[0].supersetId; }]
];
for (const [description, mutate] of workoutMismatches) {
  test(`mismatching ${description} remains pending after readback`, () => {
    const queue = Sync.create(memoryStorage()), expected = workout(), incoming = workout();
    queue.stage([expected]);
    const result = mutate(incoming);
    const rows = result === null ? [] : [incoming];
    assert.equal(Sync.sameWorkout(expected, rows[0]), false);
    assert.deepEqual(queue.acknowledge(rows), []);
    assert.deepEqual(queue.find(expected).item, expected);
  });
}

test('matching numeric strings, normal type defaults and annotation spacing acknowledge safely', () => {
  const expected = workout(), incoming = clone(expected);
  incoming.id = 'remote-id'; incoming.freshUntil = 1;
  incoming.exercises[0].notes = ' Controlled   pause [Warmup] ';
  incoming.exercises[0].sets[0].weight = '40'; incoming.exercises[0].sets[0].rpe = '0';
  delete incoming.exercises[0].sets[1].type;
  assert.equal(Sync.sameWorkout(expected, incoming), true);
  const queue = Sync.create(memoryStorage()); queue.stage([expected]);
  assert.deepEqual(queue.acknowledge([incoming]), [Sync.key(expected)]);
  assert.deepEqual(queue.list(), []);
});

test('body readback compares every supplied metric and only clears matching body entries', () => {
  const queue = Sync.create(memoryStorage()), w = workout(), expected = body();
  queue.stage([w]); queue.stage([expected], 'body');
  for (const field of ['weight', 'waist', 'arm', 'leg']) {
    const stale = body(); stale[field]++;
    assert.equal(Sync.sameBody(expected, stale), false);
    assert.deepEqual(queue.acknowledge([stale], 'body'), []);
  }
  assert.deepEqual(queue.acknowledge([expected]), []);
  assert.deepEqual(queue.acknowledge([clone(expected)], 'body'), [Sync.key(expected, 'body')]);
  assert.equal(queue.list().length, 1);
  assert.ok(queue.find(w));
});

test('stageBatch quota failure is atomic for replacements, additions and caller objects', () => {
  const storage = memoryStorage(), queue = Sync.create(storage), old = workout();
  queue.stage([old]); queue.mark([old], 'sent');
  const before = queue.list(), raw = storage.getItem(Sync.KEY);
  const replacement = workout(); replacement.exercises[0].sets[0].weight = 100;
  const batch = [{ item: replacement, kind: 'workout' }, { item: body(), kind: 'body' }];
  const batchBefore = clone(batch);
  storage.failWrites = true;
  assert.throws(() => queue.stageBatch(batch), { name: 'QuotaExceededError' });
  assert.deepEqual(queue.list(), before);
  assert.equal(storage.getItem(Sync.KEY), raw);
  assert.deepEqual(batch, batchBefore);
  storage.failWrites = false;
  assert.deepEqual(Sync.create(storage).list(), before);
});

test('a batch serialization failure does not persist or mutate earlier batch entries', () => {
  const storage = memoryStorage(), queue = Sync.create(storage), w = workout();
  queue.stage([w]); const before = queue.list(), raw = storage.getItem(Sync.KEY);
  const cyclic = body(); cyclic.self = cyclic;
  const replacement = workout(); replacement.exercises[0].sets[0].reps++;
  assert.throws(() => queue.stageBatch([{ item: replacement }, { item: cyclic, kind: 'body' }]), /circular/i);
  assert.deepEqual(queue.list(), before);
  assert.equal(storage.getItem(Sync.KEY), raw);
});

test('quota errors in mark or acknowledge keep the original queue in memory and storage', () => {
  const storage = memoryStorage(), queue = Sync.create(storage), w = workout(); queue.stage([w]);
  const before = queue.list(), raw = storage.getItem(Sync.KEY); storage.failWrites = true;
  assert.throws(() => queue.mark([w], 'sent'), /quota/i);
  assert.deepEqual(queue.list(), before);
  assert.throws(() => queue.acknowledge([w]), /quota/i);
  assert.deepEqual(queue.list(), before);
  assert.equal(storage.getItem(Sync.KEY), raw);
});

for (const raw of ['{broken JSON', '{}', 'null', '[null]', '[{"key":"missing-item"}]']) {
  test(`corrupt storage ${raw} is reported and never silently overwritten`, () => {
    const storage = memoryStorage({ [Sync.KEY]: raw }), queue = Sync.create(storage);
    assert.ok(queue.error());
    assert.throws(() => queue.stage([workout()]));
    assert.throws(() => queue.mark([], 'sent'));
    assert.deepEqual(queue.acknowledge([]), []);
    assert.equal(storage.getItem(Sync.KEY), raw);
  });
}

test('storage read denial is surfaced and cannot be replaced with an empty outbox', () => {
  let writes = 0;
  const queue = Sync.create({ getItem() { throw new Error('Synthetic storage read denied'); }, setItem() { writes++; } });
  assert.match(queue.error(), /read denied/);
  assert.throws(() => queue.stage([workout()]));
  assert.equal(writes, 0);
});

test('browser getter denial produces a visible queue error rather than crashing initialization', () => {
  const window = {};
  Object.defineProperty(window, 'localStorage', { get() { throw new Error('Synthetic privacy denial'); } });
  vm.runInNewContext(fs.readFileSync(require.resolve('../sync-queue.js'), 'utf8'), { window });
  assert.match(window.TrackerSync.error(), /privacy denial/);
  assert.throws(() => window.TrackerSync.stage([workout()]));
});

test('stage, list, find and stageBatch snapshots are deeply detached from queue state', () => {
  const queue = Sync.create(memoryStorage()), w = workout();
  const staged = queue.stage([w]);
  w.exercises[0].sets[0].weight = 999;
  staged[0].item.exercises[0].sets[0].reps = 999;
  staged.push({ key: 'fake' });
  const listed = queue.list(); listed[0].item.notes = 'Mutated list'; listed[0].state = 'error';
  const found = queue.find(workout()); found.item.exercises[0].sets.length = 0;
  const batched = queue.stageBatch([{ item: body(), kind: 'body' }]);
  batched[0].item.title = 'Mutated batch return'; batched[1].item.weight = 999;
  assert.deepEqual(queue.find(workout()).item, workout());
  assert.deepEqual(queue.find(body(), 'body').item, body());
  assert.equal(queue.find(workout()).state, 'local');
});

test('corrupt persisted entry without kind is rejected before it can replay body data as a workout', () => {
  const raw = JSON.stringify([{ key: Sync.key(body(), 'body'), item: body(), state: 'local' }]);
  const storage = memoryStorage({ [Sync.KEY]: raw }), queue = Sync.create(storage);
  assert.ok(queue.error(), 'An entry missing kind cannot be acknowledged and recovery treats it as a workout');
  assert.throws(() => queue.stage([workout()]));
  assert.equal(storage.getItem(Sync.KEY), raw);
});
