'use strict';
// Synthetic recovery tests. No browser, network, user history, or live Sheets writes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const D = require('../data-tools.js');
const source = fs.readFileSync(path.join(__dirname, '..', 'enhancements.js'), 'utf8');
const workout = () => ({ date: '2026-12-01', title: 'Synthetic recovery', exercises: [{ name: 'Synthetic press', sets: [{ weight: 40, reps: 8 }] }] });
function harness({ denied = false, rawOutbox = null, accept = true } = {}) {
  const downloads = [], statuses = [], staged = [], stored = new Map();
  const ctx = vm.createContext({
    currentLanguage: 'en', allWorkouts: [workout()], bodyLog: [],
    TrackerDataTools: D,
    TrackerSync: { list: () => [], error: () => denied || rawOutbox ? 'Unavailable' : '', stageBatch: batch => staged.push(batch) },
    localStorage: { getItem: key => { if (denied) throw new Error('Denied'); return key === 'milan-tracker-outbox-v1' ? rawOutbox : stored.get(key) || null; }, setItem: (key, value) => { if (denied) throw new Error('Denied'); stored.set(key, value); } },
    todayISO: () => '2026-12-03', setElemText: (_id, message) => statuses.push(message), confirm: () => accept,
    upsertParsedWorkouts: () => {}, saveState: async () => {}, saveBodyLog: () => {}, refreshViews: () => {}, renderBodyPanel: () => {}
  });
  vm.runInContext(source, ctx);
  ctx.downloadText = (text, name, type) => downloads.push({ text, name, type });
  return { ctx, downloads, statuses, staged, stored };
}
test('JSON download remains possible when localStorage is denied', () => {
  const h = harness({ denied: true });
  h.ctx.downloadBackup();
  assert.equal(h.downloads.length, 1);
  const backup = JSON.parse(h.downloads[0].text);
  assert.equal(D.validateBackup(backup).valid, true);
  assert.equal(backup.data.workouts.length, 1);
  assert.equal(backup.outboxRecovery, null);
  assert.equal(h.staged.length, 0);
});
test('JSON preserves a corrupt outbox as inert recovery text, never as executable state', () => {
  const raw = '{corrupt synthetic outbox';
  const h = harness({ rawOutbox: raw }); h.ctx.downloadBackup();
  const backup = JSON.parse(h.downloads[0].text);
  assert.equal(backup.outboxRecovery, raw);
  assert.equal(D.validateBackup(backup).valid, true);
  assert.equal(h.staged.length, 0);
});
test('blocked pre-import storage shows a useful status without an unhandled error', () => {
  const h = harness({ denied: true }); h.ctx.downloadBeforeImport();
  assert.equal(h.downloads.length, 0);
  assert.match(h.statuses.at(-1), /storage is blocked/);
});
test('optional undefined metadata survives validated JSON export without invented values', () => {
  const w = workout(); w.notes = undefined; w.durationMinutes = undefined; w.exercises[0].notes = undefined;
  const backup = JSON.parse(D.exportJSON([w], []));
  assert.equal(D.validateBackup(backup).valid, true);
  assert.equal(Object.hasOwn(backup.data.workouts[0], 'durationMinutes'), false);
});
test('a measurement-only backup can be restored locally with one atomic stage and no submission', async () => {
  const h = harness(); h.ctx.allWorkouts = [];
  const backup = D.exportJSON([], [{ date: '2026-12-02', weight: 80, waist: '', arm: '', leg: '' }]);
  await h.ctx.restoreBackupFile({ value: 'fixture', files: [{ size: backup.length, text: async () => backup }] });
  assert.equal(h.staged.length, 1);
  assert.equal(h.staged[0].length, 1);
  assert.equal(h.staged[0][0].kind, 'body');
  assert.equal(h.ctx.bodyLog[0].weight, 80);
  assert.equal(h.stored.size, 1);
  assert.match(h.statuses.at(-1), /nothing was submitted/);
});
test('cancelled or invalid JSON cannot stage data or create a replacement snapshot', async () => {
  for (const [accept, contents] of [[false, D.exportJSON([workout()], [])], [true, '{broken']]) {
    const h = harness({ accept });
    await h.ctx.restoreBackupFile({ value: 'fixture', files: [{ size: contents.length, text: async () => contents }] });
    assert.equal(h.staged.length, 0);
    assert.equal(h.stored.size, 0);
    assert.equal(h.ctx.allWorkouts.length, 1);
  }
});
