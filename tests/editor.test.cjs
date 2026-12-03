'use strict';
// Synthetic DOM and validation only: no browser, storage, network or real workout data.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const Editor = require('../workout-editor.js');
const Data = require('../data-tools.js');
const source = fs.readFileSync(path.join(__dirname, '..', 'workout-editor.js'), 'utf8');
const fixture = () => ({ id: 'ui-id', workoutId: 'stable-id', revision: 4, title: 'Synthetic workout', date: '2026-12-03', metadata: { untouched: ['a', 7] }, exercises: [{ name: 'Synthetic press', notes: 'Keep me', machineId: 'machine-1', sets: [{ id: 'set-1', weight: 40, reps: 8, extra: { untouched: true } }] }] });
const deepCopy = x => JSON.parse(JSON.stringify(x));
function freeze(x) { if (x && typeof x === 'object') { Object.freeze(x); Object.values(x).forEach(freeze); } return x; }
class Element {
  constructor(tag, doc) { this.tagName = tag.toUpperCase(); this.ownerDocument = doc; this.children = []; this.parentNode = null; this.attributes = {}; this.dataset = {}; this.style = {}; this.listeners = {}; this.hidden = false; this.disabled = false; this.tabIndex = /^(BUTTON|INPUT|TEXTAREA|SELECT|SUMMARY)$/.test(this.tagName) ? 0 : -1; this._text = ''; this.value = ''; this.id = ''; this.className = ''; }
  get isConnected() { return this === this.ownerDocument.body || !!this.parentNode && this.parentNode.isConnected; }
  set textContent(s) { this._text = String(s); this.children.forEach(c => { c.parentNode = null; }); this.children = []; }
  get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
  set innerHTML(_) { throw new Error('Unsafe innerHTML use'); }
  append(...nodes) { for (let n of nodes) { if (typeof n === 'string') { const text = new Element('span', this.ownerDocument); text.textContent = n; n = text; } n.remove(); n.parentNode = this; this.children.push(n); } }
  prepend(...nodes) { nodes.reverse().forEach(n => { n.remove(); n.parentNode = this; this.children.unshift(n); }); }
  remove() { if (this.parentNode) { this.parentNode.children = this.parentNode.children.filter(c => c !== this); this.parentNode = null; } }
  replaceChildren(...nodes) { this.children.forEach(c => { c.parentNode = null; }); this.children = []; this._text = ''; this.append(...nodes); }
  get firstElementChild() { return this.children[0] || null; }
  setAttribute(k, v) { this.attributes[k] = String(v); if (k === 'id') this.id = String(v); }
  getAttribute(k) { return this.attributes[k] === undefined ? null : this.attributes[k]; }
  removeAttribute(k) { delete this.attributes[k]; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  dispatch(type, props = {}) { const e = { target: this, preventDefault() { this.defaultPrevented = true; }, stopImmediatePropagation() { this.stopped = true; }, ...props }; for (const fn of this.listeners[type] || []) { fn(e); if (e.stopped) break; } return e; }
  click() { if (!this.disabled) return this.dispatch('click'); }
  focus() { this.ownerDocument.activeElement = this; this.ownerDocument.dispatch('focusin', { target: this }); }
  getClientRects() { let p = this; while (p) { if (p.hidden) return []; p = p.parentNode; } return [{}]; }
  contains(target) { return this === target || this.children.some(c => c.contains(target)); }
  querySelectorAll(query) {
    const results = [], variants = query.split(',').map(s => s.trim());
    const visit = n => { for (const child of n.children) { if (variants.some(q => matches(child, q))) results.push(child); visit(child); } }; visit(this); return results;
  }
  querySelector(q) { return this.querySelectorAll(q)[0] || null; }
  requestSubmit() { this.dispatch('submit'); }
}
function simpleMatch(el, query) {
  if (query.endsWith(':not(:disabled)')) { if (el.disabled) return false; query = query.slice(0, -':not(:disabled)'.length); }
  const attrMatches = [...query.matchAll(/\[([^=\]]+)(?:="([^"]*)")?\]/g)];
  query = query.replace(/\[[^\]]+\]/g, '');
  for (const m of attrMatches) {
    const key = m[1], expected = m[2];
    const actual = key.startsWith('data-') ? el.dataset[key.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] : key === 'tabindex' ? String(el.tabIndex) : el.getAttribute(key);
    if (expected === undefined ? actual === undefined || actual === null : actual !== expected) return false;
  }
  if (query.startsWith('#')) return el.id === query.slice(1);
  if (query.startsWith('.')) return el.className.split(/\s+/).includes(query.slice(1));
  return !query || query === '*' || el.tagName.toLowerCase() === query.toLowerCase();
}
function matches(el, query) {
  const bits = query.split(/\s+/); if (!simpleMatch(el, bits.pop())) return false;
  let p = el.parentNode;
  while (bits.length) { const bit = bits.pop(); while (p && !simpleMatch(p, bit)) p = p.parentNode; if (!p) return false; p = p.parentNode; }
  return true;
}
class Document {
  constructor() { this.listeners = {}; this.body = new Element('body', this); this.activeElement = this.body; }
  createElement(tag) { return new Element(tag, this); }
  getElementById(id) { return this.body.id === id ? this.body : this.body.querySelector('#' + id); }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  dispatch(type, props = {}) { return Element.prototype.dispatch.call(this, type, props); }
}
function harness(overrides = {}, lang = 'en') {
  const document = new Document(), window = { document, currentLanguage: lang, TrackerDataTools: Data, addEventListener() {} };
  const context = vm.createContext({ window, console, Date, Map, Number, Object, Array, String, Promise, TypeError, Error });
  vm.runInContext(source, context);
  const calls = [], w = freeze(fixture());
  window.WorkoutEditor.configure({ getWorkouts: async () => [w], getDeleted: async () => [], getEntries: async () => [], status: async () => ({ confirmed: true }), onSave: async payload => { calls.push(['save', payload]); return { pending: true }; }, onDelete: async payload => { calls.push(['delete', payload]); return { confirmed: true }; }, onRestore: async payload => { calls.push(['restore', payload]); return { pending: true }; }, onDiscard: async payload => { calls.push(['discard', payload]); }, onRetry: async () => { calls.push(['retry']); return { pending: true }; }, ...overrides });
  const find = selector => document.body.querySelector(selector);
  const input = (path, val) => { const field = find('[data-editor-field="' + path + '"]'); assert.ok(field, 'field exists: ' + path); field.value = val; field.dispatch('input'); return field; };
  return { api: window.WorkoutEditor, document, window, w, calls, find, input };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test('pure validator preserves IDs and nested unknown metadata without input mutation', () => {
  const w = fixture(); w.exercises[0].sets[0].weight = '40,5'; const before = deepCopy(w); freeze(w);
  const result = Editor.validateWorkout(w); assert.equal(result.validForSave, true); assert.deepEqual(w, before);
  assert.equal(result.workout.exercises[0].sets[0].weight, 40.5);
  assert.equal(result.workout.workoutId, 'stable-id'); assert.equal(result.workout.id, 'ui-id'); assert.equal(result.workout.revision, 4);
  assert.deepEqual(result.workout.metadata, w.metadata); assert.notEqual(result.workout.metadata, w.metadata);
  assert.deepEqual(result.workout.exercises[0].sets[0].extra, { untouched: true });
});
test('strict finite/nonnegative numeric grammar, safe integer reps and bounded RPE', () => {
  for (const [key, bad] of [['weight', '-1'], ['km', 'Infinity'], ['seconds', '1e3'], ['weight', '0x10'], ['weight', true], ['weight', null], ['weight', 'NaN'], ['reps', '3.2'], ['reps', '9007199254740992'], ['rpe', '10.1'], ['seconds', Infinity]]) {
    const w = fixture(); w.exercises[0].sets[0][key] = bad; const result = Editor.validateWorkout(w);
    assert.equal(result.validForSave, false, key + ': ' + bad); assert.ok(result.errors.some(e => e.path.endsWith('.' + key)));
  }
  const w = fixture(); Object.assign(w.exercises[0].sets[0], { weight: 0, reps: '12', seconds: '1,5', rpe: '9.5' });
  assert.equal(Editor.validateWorkout(w).validForSave, true);
});
test('strict real calendar dates and nonempty useful sets', () => {
  for (const bad of ['2026-02-29', '2026-04-31', '2026-13-01', '2026-2-01', '0000-01-01', 'not a date']) { const w = fixture(); w.date = bad; assert.equal(Editor.validateWorkout(w).validForSave, false, bad); }
  const leap = fixture(); leap.date = '2024-02-29'; assert.equal(Editor.validateWorkout(leap).validForSave, true);
  for (const sets of [[], [{}], [{ weight: '', reps: '' }], [{ weight: 0, reps: 0, km: 0, seconds: 0 }], [{ rpe: 8 }]]) { const w = fixture(); w.exercises[0].sets = sets; assert.equal(Editor.validateWorkout(w).validForSave, false); }
  const w = fixture(); w.exercises[0].sets = [{ weight: 0, reps: 1 }]; assert.equal(Editor.validateWorkout(w).validForSave, true);
});
test('time validation handles clocks, timestamp calendars, imported dates and explicit overnight dates', () => {
  for (const [start, end] of [['18:00', '19:00'], ['2026-12-03T23:40', '2026-12-04T00:10'], ['3 Dec 2026, 18:00', '3 December 2026, 19:00'], ['03/12/2026 18:00', '03/12/2026 19:00'], ['2026-12-03T18:00:01.500Z', '2026-12-03T19:00:01Z']]) {
    const w = fixture(); w.startTime = start; w.endTime = end; assert.equal(Editor.validateWorkout(w).validForSave, true, start);
  }
  for (const [start, end] of [['25:00', '26:00'], ['18:60', '19:00'], ['19:00', '18:00'], ['2026-02-30T18:00', '2026-03-01T18:00'], ['2026-12-03T18:00+24:00', '19:00'], ['3 Nope 2026, 18:00', '19:00']]) {
    const w = fixture(); w.startTime = start; w.endTime = end; assert.equal(Editor.validateWorkout(w).validForSave, false, start);
  }
});
test('unsafe own metadata keys are copied as data, not prototype mutations', () => {
  const w = fixture(); Object.defineProperty(w, '__proto__', { value: { injected: 'no' }, enumerable: true });
  const result = Editor.validateWorkout(w); assert.equal(result.validForSave, true); assert.equal(result.workout.injected, undefined); assert.deepEqual(Object.getOwnPropertyDescriptor(result.workout, '__proto__').value, { injected: 'no' });
});
test('safe DOM, preserved model and pending versus confirmed outcome wording', async () => {
  const h = harness(); const w = deepCopy(h.w); w.title = '<img src=x onerror=alert(1)>'; await h.api.open(freeze(w));
  assert.equal(h.find('[data-editor-field="title"]').value, w.title); assert.equal(h.find('img'), null);
  h.input('title', 'Renamed'); h.input('exercises.0.sets.0.rpe', '8,5'); h.find('[data-editor-action="save"]').click(); await settle();
  assert.equal(h.calls.length, 1); const saved = h.calls[0][1]; assert.equal(saved.workoutId, 'stable-id'); assert.equal(saved.id, 'ui-id'); assert.equal(saved.revision, 4); assert.equal(saved.title, 'Renamed'); assert.equal(saved.exercises[0].sets[0].rpe, 8.5); assert.equal(h.w.title, 'Synthetic workout'); assert.ok(saved.metadata.untouched);
  assert.match(h.find('#workout-editor-status').textContent, /saved locally.*awaiting server confirmation/i); assert.doesNotMatch(h.find('#workout-editor-status').textContent, /server confirmed/i);
  const d = harness(); await d.api.confirmDelete(d.w); assert.match(d.find('#workout-editor-delete-identity').textContent, /Synthetic workout2026-12-03/); assert.match(d.find('#workout-editor-body').textContent, /not permanent privacy erasure/); assert.match(d.find('#workout-editor-body').textContent, /Historical versions remain publicly/);
  d.find('[data-editor-action="confirm-delete"]').click(); await settle(); assert.match(d.find('#workout-editor-status').textContent, /server confirmed/i);
});
test('dirty close requires explicit discard; Escape and Tab stay inside the editor', async () => {
  const h = harness(); const outside = h.document.createElement('button'); h.document.body.append(outside); outside.focus(); await h.api.open(h.w);
  h.input('title', 'Draft'); assert.equal(h.api.close(), false); assert.ok(h.find('[data-editor-action="keep-draft"]')); h.find('[data-editor-action="keep-draft"]').click(); assert.equal(h.find('#workout-editor-modal').hidden, false); assert.equal(h.find('[data-editor-field="title"]').value, 'Draft');
  const last = h.find('[data-editor-action="save"]'); last.focus(); const tab = h.document.dispatch('keydown', { key: 'Tab' }); assert.equal(tab.defaultPrevented, true); assert.equal(h.document.activeElement, h.find('#workout-editor-close'));
  const escape = h.document.dispatch('keydown', { key: 'Escape' }); assert.equal(escape.stopped, true); assert.ok(h.find('[data-editor-action="discard-draft"]'));
  h.find('[data-editor-action="discard-draft"]').click(); await settle(); assert.equal(h.find('#workout-editor-modal').hidden, true); assert.equal(h.document.activeElement, outside); assert.equal(h.calls.length, 0);
});
test('invalid set never calls controller; add/remove exercises and sets remain isolated', async () => {
  const h = harness(); await h.api.open(h.w); h.input('exercises.0.sets.0.reps', '1.5'); h.find('[data-editor-action="save"]').click(); await settle(); assert.equal(h.calls.length, 0); assert.equal(h.find('[data-editor-field="exercises.0.sets.0.reps"]').getAttribute('aria-invalid'), 'true');
  h.input('exercises.0.sets.0.reps', '10'); h.find('[data-editor-action="add-set"]').click(); assert.ok(h.find('[data-editor-field="exercises.0.sets.1.reps"]'));
  h.find('[data-editor-action="add-exercise"]').click(); assert.ok(h.find('[data-editor-field="exercises.1.name"]')); assert.equal(h.w.exercises.length, 1); assert.equal(h.w.exercises[0].sets.length, 1);
  h.find('[data-exercise-index="1"] [data-editor-action="remove-exercise"]').click(); assert.equal(h.find('[data-editor-field="exercises.1.name"]'), null);
  h.find('[data-editor-action="remove-set"]').click(); assert.equal(h.find('[data-editor-field="exercises.0.sets.1.reps"]'), null);
});
test('pending checks are fail closed before async status resolves', async () => {
  let resolve; const status = new Promise(r => { resolve = r; });
  const h = harness({ status: () => status }); const opening = h.api.open(h.w); assert.equal(h.find('[data-editor-action="save"]').disabled, true);
  resolve({ confirmed: true }); await opening; assert.equal(h.find('[data-editor-action="save"]').disabled, false);
  const conflict = { id: 'stable-id', state: 'conflict', expectedRevision: 4, op: 'upsert', before: fixture(), workout: fixture() };
  const c = harness({ getEntries: async () => [conflict] }); await c.api.open(c.w); assert.equal(c.find('[data-editor-action="save"]').disabled, true); await c.api.showPending(); assert.equal(c.find('[data-editor-action="retry"]').disabled, true); assert.match(c.find('#workout-editor-body').textContent, /no “overwrite”/); assert.equal(c.calls.length, 0);
});
test('unknown outcomes retain dirty draft and callback errors never claim success', async () => {
  const h = harness({ onSave: async () => undefined }); await h.api.open(h.w); h.input('title', 'Draft'); h.find('[data-editor-action="save"]').click(); await settle(); assert.match(h.find('#workout-editor-status').textContent, /No server confirmation/); assert.equal(h.find('#workout-editor-modal').dataset.view, 'edit'); assert.equal(h.api.close(), false);
  const fail = harness({ onSave: async () => { throw new Error('<unsafe server error>'); } }); await fail.api.open(fail.w); fail.input('title', 'Other'); fail.find('[data-editor-action="save"]').click(); await settle(); assert.match(fail.find('#workout-editor-status').textContent, /Not confirmed: <unsafe server error>/); assert.equal(fail.find('unsafe'), null); assert.equal(fail.api.close(), false);
});
test('trash restores with available before snapshot, and disables missing snapshots/conflicts', async () => {
  const records = [{ id: 'stable-id', revision: 5, state: 'confirmed', before: fixture() }, { id: 'missing', state: 'confirmed' }, { id: 'conflict', state: 'conflict', workout: fixture() }];
  const h = harness({ getDeleted: async () => records }); await h.api.showTrash(); const restores = h.document.body.querySelectorAll('[data-editor-action="restore"]'); assert.equal(restores[0].disabled, false); assert.equal(restores[1].disabled, true); assert.equal(restores[2].disabled, true);
  restores[0].click(); await settle(); assert.equal(h.calls[0][0], 'restore'); assert.equal(h.calls[0][1].workout.title, 'Synthetic workout'); assert.equal(records[0].workout, undefined); assert.match(h.find('#workout-editor-status').textContent, /awaiting server confirmation/);
});
test('discard is explicit, names exact draft, and never invokes retry/overwrite', async () => {
  let entries = [{ id: 'stable-id', op: 'upsert', expectedRevision: 4, state: 'conflict', workout: fixture(), before: fixture() }], discarded;
  const h = harness({ getEntries: async () => entries, onDiscard: async e => { discarded = e; entries = []; return { discarded: true }; } }); await h.api.showPending(); h.find('[data-editor-action="discard"]').click(); assert.equal(discarded, undefined); assert.match(h.find('.we-discard-confirm').textContent, /Synthetic workout.*2026-12-03/); h.find('[data-editor-action="confirm-discard"]').click(); await settle(); assert.equal(discarded.id, 'stable-id'); assert.equal(h.calls.length, 0); assert.match(h.find('#workout-editor-status').textContent, /local change was discarded/);
});
test('Serbian Latin localization uses lexical currentLanguage safely', async () => {
  const h = harness({}, 'sr'); await h.api.confirmDelete(h.w); assert.match(h.find('#workout-editor-heading').textContent, /Premesti trening u korpu/); assert.match(h.find('#workout-editor-body').textContent, /Istorijske verzije ostaju javno/);
});
test('stale asynchronous ID lookup cannot replace a newer view', async () => {
  let resolve; const h = harness({ getWorkouts: () => new Promise(r => { resolve = r; }) }); const opening = h.api.open('ui-id'); await h.api.showTrash(); resolve([fixture()]); assert.equal(await opening, false); assert.equal(h.find('#workout-editor-modal').dataset.view, 'trash'); assert.equal(h.find('#workout-editor-form'), null);
});

test('all requested fields are editable and computed duration follows changed times', async () => {
  const h = harness(); await h.api.open(h.w);
  h.input('date', '2026-12-04'); h.input('notes', '<workout notes>'); h.input('startTime', '18:15'); h.input('endTime', '19:00'); h.input('exercises.0.name', 'Renamed exercise'); h.input('exercises.0.notes', 'Exercise notes');
  h.input('exercises.0.sets.0.weight', '0'); h.input('exercises.0.sets.0.reps', '12'); h.input('exercises.0.sets.0.km', '0,5'); h.input('exercises.0.sets.0.seconds', '95.5'); h.input('exercises.0.sets.0.rpe', '8'); h.input('exercises.0.sets.0.type', 'warmup'); h.input('exercises.0.sets.0.supersetId', 'A');
  h.find('[data-editor-action="save"]').click(); await settle(); const w = h.calls[0][1], s = w.exercises[0].sets[0];
  assert.equal(w.date, '2026-12-04'); assert.equal(w.notes, '<workout notes>'); assert.equal(w.durationMinutes, 45); assert.equal(w.exercises[0].name, 'Renamed exercise'); assert.equal(w.exercises[0].notes, 'Exercise notes'); assert.equal(s.weight, 0); assert.equal(s.reps, 12); assert.equal(s.km, .5); assert.equal(s.seconds, 95.5); assert.equal(s.rpe, 8); assert.equal(s.type, 'warmup'); assert.equal(s.supersetId, 'A'); assert.equal(s.id, 'set-1');
});
test('in-flight mutation cannot be double submitted or silently closed', async () => {
  let resolve; let saves = 0; const h = harness({ onSave: () => { saves++; return new Promise(r => { resolve = r; }); } }); await h.api.open(h.w); h.input('title', 'Busy draft'); h.find('[data-editor-action="save"]').click(); h.find('[data-editor-action="save"]').click(); assert.equal(saves, 1); assert.equal(h.api.close(), false); assert.equal(h.find('#workout-editor-modal').hidden, false); resolve({ confirmed: true }); await settle(); assert.match(h.find('#workout-editor-status').textContent, /server confirmed/); assert.equal(h.api.close(), true);
});
test('controller false return never becomes a successful local discard', async () => {
  const h = harness({ getEntries: async () => [{ id: 'stable-id', state: 'local', op: 'upsert', workout: fixture() }], onDiscard: async () => false }); await h.api.showPending(); h.find('[data-editor-action="discard"]').click(); h.find('[data-editor-action="confirm-discard"]').click(); await settle(); assert.match(h.find('#workout-editor-status').textContent, /controller rejected/); assert.doesNotMatch(h.find('#workout-editor-status').textContent, /was discarded/);
});
test('sparse arrays cannot silently lose invalid exercises or sets during clone', () => {
  const w = fixture(); w.exercises.length = 2; assert.equal(Editor.validateWorkout(w).validForSave, false);
  const s = fixture(); s.exercises[0].sets.length = 2; assert.equal(Editor.validateWorkout(s).validForSave, false);
});
test('settings callback receives focus only after the editor is closed; failures remain visible', async () => {
  let closed; const h = harness({ onSettings: async () => { closed = h.find('#workout-editor-modal').hidden; throw new Error('Settings unavailable'); } }); await h.api.showPending(); h.find('[data-editor-action="settings"]').click(); await settle(); assert.equal(closed, true); assert.equal(h.find('#workout-editor-modal').hidden, false); assert.match(h.find('#workout-editor-status').textContent, /Settings unavailable/);
});
test('source has no network/storage/global-workout mutation escape hatch', () => {
  assert.doesNotMatch(source, /localStorage|sessionStorage|fetch\s*\(|XMLHttpRequest|allWorkouts|innerHTML\s*=|eval\s*\(/);
});

test('purely local delete undo is not mislabeled pending or server confirmed', async () => {
  let records = [{ id: 'stable-id', state: 'local', entry: { before: fixture() } }]; const h = harness({ getDeleted: async () => records, onRestore: async () => { records = []; return { undone: true }; } }); await h.api.showTrash(); h.find('[data-editor-action="restore"]').click(); await settle(); assert.match(h.find('#workout-editor-status').textContent, /local deletion was undone/); assert.match(h.find('#workout-editor-status').textContent, /not confirmation of a server write/); assert.equal(h.find('#workout-editor-status').dataset.kind, 'info'); assert.equal(h.find('[data-editor-action="restore"]'), null);
});

test('existing Hevy month-first AM/PM timestamps can be edited without retyping times', () => {
  const w = fixture(); w.date = '2026-12-02'; w.startTime = 'Dec 2, 2026, 4:40 PM'; w.endTime = 'Dec 2, 2026, 5:35 PM';
  assert.equal(Editor.validateWorkout(w).validForSave, true);
  w.startTime = 'Dec 2, 2026, 13:40 PM'; assert.equal(Editor.validateWorkout(w).validForSave, false);
  w.startTime = 'Feb 30, 2026, 4:40 PM'; assert.equal(Editor.validateWorkout(w).validForSave, false);
});
test('editor rejects unsupported server set types before a draft is submitted', () => {
  const w = fixture(); w.exercises[0].sets[0].type = 'unknown type';
  assert.equal(Editor.validateWorkout(w).validForSave, false);
});

test('editor normalizes accepted set types without mutating the original draft', () => {
  const w = fixture(); w.exercises[0].sets[0].type = '  WARMUP  ';
  const checked = Editor.validateWorkout(w);
  assert.equal(checked.validForSave, true);
  assert.equal(checked.workout.exercises[0].sets[0].type, 'warmup');
  assert.equal(w.exercises[0].sets[0].type, '  WARMUP  ');
});
