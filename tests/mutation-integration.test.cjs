'use strict';
// Controller-only synthetic tests. No DOM initialization, real storage or network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '..', 'mutation-integration.js'), 'utf8');
const clone = value => JSON.parse(JSON.stringify(value));
function harness(options = {}) {
  const entries = clone(options.entries || []), labels = {}, calls = { sync: 0, send: 0, settings: 0 };
  const panel = { hidden: true };
  const store = { list: () => clone(entries), deleted: () => [], error: () => options.storageError || null,
    observe() { if (options.observeError) throw new Error(options.observeError); } };
  const context = vm.createContext({
    window: {}, document: { getElementById: id => id === 'mutation-panel' ? panel : null },
    srText: (_sr, en) => en, setElemText: (id, value) => { labels[id] = value; },
    TrackerRemote: { hasKey: () => options.key !== false },
    getAppendUrl: () => options.url === false ? '' : 'https://synthetic.invalid/exec',
    syncGoogleSheets: async () => { calls.sync++; if (options.readbackConfirm) entries.forEach(e => { e.state = 'confirmed'; }); },
    storeFixture: store
  });
  vm.runInContext(source + '\nmutationStore = storeFixture;', context);
  context.openWriteSettings = () => { calls.settings++; };
  context.sendMutationEntries = async sent => {
    calls.send++;
    if (options.sendError) throw new Error(options.sendError);
    sent.forEach(item => { entries.find(e => e.opId === item.opId).state = 'confirmed'; });
    return { confirmed: true, message: 'Synthetic server confirmed.' };
  };
  return { context, entries, labels, calls, panel };
}
const local = () => ({ id: 'synthetic:1', opId: 'synthetic-op', state: 'local' });
const conflict = () => ({ id: 'synthetic:2', opId: 'synthetic-conflict', state: 'conflict' });

test('retry returns actual confirmation instead of undefined', async () => {
  const h = harness({ entries: [local()] });
  const result = await h.context.retryMutationWrites();
  assert.equal(result.confirmed, true); assert.equal(result.pending, undefined);
  assert.equal(h.calls.send, 1); assert.equal(h.calls.sync, 2);
  assert.equal(h.entries[0].state, 'confirmed');
});
test('readback can confirm pending write without posting it again', async () => {
  const h = harness({ entries: [local()], readbackConfirm: true });
  const result = await h.context.retryMutationWrites();
  assert.equal(result.confirmed, true); assert.equal(h.calls.send, 0);
  assert.equal(h.calls.sync, 1);
});
for (const option of [{ key: false }, { url: false }]) {
  test('missing settings returns local status and never opens a competing modal: ' + JSON.stringify(option), async () => {
    const h = harness({ entries: [local()], ...option });
    const result = await h.context.retryMutationWrites();
    assert.equal(result.pending, true); assert.equal(result.confirmed, undefined);
    assert.equal(h.calls.settings, 0); assert.equal(h.calls.send, 0);
    assert.match(h.labels['mutation-status'], /Write settings/);
    assert.equal(h.panel.hidden, false);
  });
}
test('retry preserves preflight error notice through final status rendering', async () => {
  const h = harness({ entries: [local()], sendError: 'Synthetic unsupported protocol' });
  const result = await h.context.retryMutationWrites();
  assert.equal(result.pending, true); assert.equal(result.message, 'Synthetic unsupported protocol');
  assert.match(h.labels['mutation-status'], /Synthetic unsupported protocol/);
  assert.equal(h.entries[0].state, 'local');
});
test('conflicts are not sent and are not reported as confirmed', async () => {
  const h = harness({ entries: [conflict()] });
  const result = await h.context.retryMutationWrites();
  assert.equal(result.pending, true); assert.equal(result.confirmed, undefined);
  assert.equal(h.calls.send, 0); assert.equal(h.entries[0].state, 'conflict');
});
test('successful partial retry does not claim conflicting drafts were confirmed', async () => {
  const h = harness({ entries: [local(), conflict()] });
  const result = await h.context.retryMutationWrites();
  assert.equal(result.pending, true); assert.equal(result.confirmed, undefined);
  assert.equal(h.entries[0].state, 'confirmed'); assert.equal(h.entries[1].state, 'conflict');
});
test('busy retry returns a pending result without a second request', async () => {
  const h = harness({ entries: [local()] });
  vm.runInContext('mutationBusy = true;', h.context);
  assert.equal((await h.context.retryMutationWrites()).pending, true);
  assert.equal(h.calls.send, 0); assert.equal(h.calls.sync, 0);
});
test('broken journal blocks retry without sending anything', async () => {
  const h = harness({ entries: [local()], storageError: 'Synthetic quota denied' });
  const result = await h.context.retryMutationWrites({ refresh: false });
  assert.equal(result.pending, true); assert.equal(h.calls.send, 0);
  assert.match(result.message, /Synthetic quota denied/);
});
test('storage-denied observe returns read-only result without pretending to acknowledge', () => {
  const h = harness({ storageError: 'Synthetic storage denied', observeError: 'Synthetic storage denied' });
  assert.equal(h.context.observeWorkoutSnapshot({ workouts: [], tombstones: [] }), false);
  assert.equal(vm.runInContext('lastPublishedSnapshot', h.context), null);
});
test('malformed snapshot error is not silently treated as a storage failure', () => {
  const h = harness({ observeError: 'Synthetic invalid snapshot' });
  assert.throws(() => h.context.observeWorkoutSnapshot({}), /Synthetic invalid snapshot/);
});
