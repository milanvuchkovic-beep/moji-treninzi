/* Durable local outbox. A submitted form is NOT proof of a Google Sheets write. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else {
    let storage;
    try { storage = root.localStorage; }
    catch (error) { storage = { getItem() { throw error; }, setItem() { throw error; } }; }
    root.TrackerSync = api.create(storage);
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  const KEY = 'milan-tracker-outbox-v1';
  const copy = value => JSON.parse(JSON.stringify(value));
  const text = value => String(value || '').trim().replace(/\s+/g, ' ');
  const notes = value => text(value).replace(/\[(?:warmup|normal|failure|dropset|drop|rest.?pause)\]/gi, '').trim();
  const num = value => value === undefined || value === null || value === '' ? 0 : Number(value);
  const key = (item, kind) => kind === 'body' ? `body:${item.date}` : `workout:${item.date}||${item.title}`;
  function sameWorkout(expected, incoming) {
    if (!incoming || expected.date !== incoming.date || expected.title !== incoming.title) return false;
    const a = expected.exercises || [], b = incoming.exercises || [];
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i].name !== b[i].name || (a[i].sets || []).length !== (b[i].sets || []).length) return false;
      if (notes(a[i].notes) && notes(a[i].notes) !== notes(b[i].notes)) return false;
      for (let j = 0; j < a[i].sets.length; j++) {
        const x = a[i].sets[j], y = b[i].sets[j];
        for (const f of ['weight', 'reps', 'km', 'seconds']) if (num(x[f]) !== num(y[f])) return false;
        if (text(x.type || 'normal').toLowerCase() !== text(y.type || 'normal').toLowerCase()) return false;
        for (const f of ['rpe', 'supersetId']) if (x[f] !== undefined && x[f] !== '' && String(x[f]) !== String(y[f])) return false;
      }
    }
    for (const f of ['notes', 'startTime', 'endTime']) if (text(expected[f]) && text(expected[f]) !== text(incoming[f])) return false;
    return true;
  }
  function sameBody(expected, incoming) {
    return incoming && expected.date === incoming.date && ['weight', 'waist', 'arm', 'leg'].every(f =>
      expected[f] === '' || expected[f] == null || num(expected[f]) === num(incoming[f]));
  }
  function create(storage) {
    let entries = [];
    let loadError = null;
    const validEntry = e => e && e.item && typeof e.item.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.item.date)
      && ['workout', 'body'].includes(e.kind) && e.key === key(e.item, e.kind)
      && (e.kind === 'body' || typeof e.item.title === 'string' && e.item.title.trim()
        && Array.isArray(e.item.exercises) && e.item.exercises.length
        && e.item.exercises.every(ex => ex && typeof ex.name === 'string' && Array.isArray(ex.sets)));
    try {
      const raw = storage.getItem(KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed) || !parsed.every(validEntry)) throw new Error('Invalid outbox');
        entries = parsed;
      }
    } catch (error) { loadError = error; }
    function persist(next) {
      if (loadError) throw new Error('Lokalni red upisa nije moguće pročitati. Izvezi podatke pre novih izmena.');
      storage.setItem(KEY, JSON.stringify(next)); // Throw BEFORE mutating in-memory state on quota/privacy errors.
      entries = next;
    }
    function stageBatch(batch) {
      const next = copy(entries);
      batch.forEach(({ item, kind = 'workout' }) => {
        const id = key(item, kind), index = next.findIndex(e => e.key === id);
        const entry = { key: id, kind, item: copy(item), state: 'local', savedAt: new Date().toISOString(), attempts: 0 };
        if (index < 0) next.push(entry); else next[index] = entry;
      });
      persist(next);
      return copy(next);
    }
    function stage(items, kind = 'workout') {
      return stageBatch(items.map(item => ({ item, kind })));
    }
    function mark(items, state, kind = 'workout', error = '') {
      const ids = new Set(items.map(item => key(item, kind)));
      persist(entries.map(e => ids.has(e.key) ? { ...e, state, attempts: (e.attempts || 0) + 1, error: String(error).slice(0, 250), lastAttempt: new Date().toISOString() } : e));
    }
    function acknowledge(incoming, kind = 'workout') {
      const confirmed = [];
      const next = entries.filter(entry => {
        if (entry.kind !== kind) return true;
        const match = incoming.find(item => key(item, kind) === entry.key);
        if (!(kind === 'body' ? sameBody(entry.item, match) : sameWorkout(entry.item, match))) return true;
        confirmed.push(entry.key);
        return false;
      });
      if (confirmed.length) persist(next);
      return confirmed;
    }
    return {
      stage, stageBatch, mark, acknowledge,
      list: () => copy(entries),
      find: (item, kind = 'workout') => copy(entries.find(e => e.key === key(item, kind)) || null),
      error: () => loadError ? String(loadError.message) : '',
      key, sameWorkout
    };
  }
  return { create, sameWorkout, sameBody, key, KEY };
});
