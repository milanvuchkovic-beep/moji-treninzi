'use strict';
// Synthetic VM only: no network, real credentials, Apps Script deployment or live Sheets.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const sourcePath = path.join(__dirname, '..', 'google-apps-script', 'Code.gs');
const source = fs.readFileSync(sourcePath, 'utf8');
const HEADER = ['Date', 'Workout', 'Exercise', 'Set', 'Weight_kg', 'Reps', 'Distance_km', 'Duration_sec', 'Notes', 'Workout_notes', 'Start_time', 'End_time', 'Set_type', 'RPE', 'Superset_id'];
const PROTOCOL_HEADER = [...HEADER, 'Workout_id', 'Revision', 'Deleted', 'Updated_at', 'Operation_id', 'Set_count', 'Operation_hash'];
const BODY_HEADER = ['Date', 'Weight_kg', 'Waist_cm', 'Arm_cm', 'Leg_cm'];
const KEY = 'synthetic-owner-key-not-a-real-credential';
const HASH_PROPERTY = 'TRACKER_WRITE_KEY_HASH';
const plain = value => JSON.parse(JSON.stringify(value));
const digest = text => crypto.createHash('sha256').update(text).digest('hex');
const uuid = () => crypto.randomUUID();
const row = extra => ({ date: '2026-12-02', workout: 'Workout', exercise: 'Bench', set: 1, weight: 40, reps: 10,
  distance: '', duration: '', notes: '', workoutNotes: '', startTime: '', endTime: '', setType: 'normal', rpe: '', supersetId: '', ...extra });
const cells = value => ['date', 'workout', 'exercise', 'set', 'weight', 'reps', 'distance', 'duration', 'notes', 'workoutNotes', 'startTime', 'endTime', 'setType', 'rpe', 'supersetId'].map(key => value[key] ?? '');
const operation = extra => ({ opId: uuid(), id: uuid(), op: 'upsert', expectedRevision: 0, rows: [row()], ...extra });

class Sheet {
  constructor(rows = [], { name = 'Sheet1', columns = 22, capacity = 20 } = {}) {
    this.rows = rows.map(value => value.slice()); this.name = name;
    this.columns = columns; this.capacity = Math.max(capacity, rows.length);
    this.events = []; this.failWrite = false; this.hidden = false;
  }
  getLastRow() { return this.rows.length; }
  getMaxRows() { return this.capacity; }
  getMaxColumns() { return this.columns; }
  getParent() { return { getSpreadsheetTimeZone: () => 'Europe/Belgrade' }; }
  getName() { return this.name; }
  getSheetId() { return this.name === 'Sheet1' ? 0 : 55; }
  insertColumnsAfter(index, count) { assert.equal(index, this.columns); this.events.push(['growColumns', count]); this.columns += count; }
  insertRowsAfter(index, count) { assert.equal(index, this.capacity); assert.ok(count > 0); this.events.push(['growRows', count]); this.capacity += count; }
  insertRowBefore(index) { this.events.push(['insertRowBefore', index]); this.rows.splice(index - 1, 0, []); this.capacity++; }
  appendRow(value) { assert.ok(value.length <= this.columns); this.events.push(['appendRow']); this.rows.push(Array.from(value)); }
  deleteRow(index) { this.deleteRows(index, 1); }
  deleteRows(index, count) { this.events.push(['deleteRows', index, count]); this.rows.splice(index - 1, count); this.capacity -= count; }
  getRange(r, c, height, width) {
    assert.ok(r > 0 && c > 0 && height > 0 && width > 0);
    assert.ok(r + height - 1 <= this.capacity, 'row capacity allocated before write');
    assert.ok(c + width - 1 <= this.columns, 'column capacity allocated before access');
    return {
      getValues: () => Array.from({ length: height }, (_, y) => Array.from({ length: width }, (_, x) => this.rows[r - 1 + y]?.[c - 1 + x] ?? '')),
      setValues: matrix => {
        assert.equal(matrix.length, height);
        matrix.forEach(line => { assert.equal(line.length, width); line.forEach(value => assert.notEqual(value, undefined)); });
        this.events.push(['setValues', r, c, height, width]);
        if (this.failWrite) throw new Error('synthetic failure containing private data: ' + KEY);
        this.lastWrite = plain(matrix);
        matrix.forEach((line, y) => {
          while (this.rows.length < r + y) this.rows.push([]);
          line.forEach((value, x) => {
            this.rows[r - 1 + y][c - 1 + x] = this.literalReadMode === 'strip' && typeof value === 'string' && value.startsWith("'") ? value.slice(1) : value;
          });
        });
      }
    };
  }
  getDataRange() { return this.getRange(1, 1, Math.max(1, this.rows.length), Math.max(1, ...this.rows.map(line => line.length))); }
  copyTo(ss) {
    this.events.push(['copyTo']); ss.events.push(['copy', this.name]);
    const copy = new Sheet(this.rows, { columns: this.columns, capacity: this.capacity, name: 'Copy of ' + this.name });
    ss.sheets.push(copy); return copy;
  }
  setName(name) { this.name = name; this.events.push(['setName', name]); return this; }
  hideSheet() { this.hidden = true; this.events.push(['hideSheet']); return this; }
}

function env({ rows = [PROTOCOL_HEADER], configured = true, sheetOptions = {}, bodyRows, owner = 'owner@example.invalid' } = {}) {
  const sheet = new Sheet(rows, sheetOptions);
  const properties = new Map(configured ? [[HASH_PROPERTY, digest(KEY)]] : []);
  const cache = new Map(), cacheWrites = [], lockEvents = [], logs = [];
  const ss = {
    sheets: [sheet], events: [],
    getSheets() { return this.sheets; },
    getSheetByName(name) { return this.sheets.find(value => value.name === name) || null; },
    insertSheet(name) { this.events.push(['insertSheet', name]); const value = new Sheet([], { name }); this.sheets.push(value); return value; },
    getOwner: () => ({ getEmail: () => owner })
  };
  if (bodyRows) ss.sheets.push(new Sheet(bodyRows, { name: 'Mera', columns: 5 }));
  let reads = 0, onLock = null, cacheFail = false, lockFail = false;
  const context = vm.createContext({
    SpreadsheetApp: { getActiveSpreadsheet: () => { reads++; return ss; } },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: key => properties.get(key) ?? null,
      setProperty: (key, value) => { assert.equal(typeof value, 'string'); properties.set(key, value); }
    }) },
    CacheService: { getScriptCache: () => ({
      get: key => cache.get(key) ?? null,
      put: (key, value, ttl) => {
        if (cacheFail) throw new Error('cache unavailable');
        assert.ok(value.length <= 25000, 'each receipt cache value is <=25000 characters');
        assert.ok(Buffer.byteLength(value) < 100 * 1024, 'each receipt fits the Google key limit');
        assert.equal(ttl, 21600); cacheWrites.push([key, value]); cache.set(key, value);
      }
    }) },
    LockService: { getScriptLock: () => ({
      waitLock: timeout => { assert.equal(timeout, 15000); lockEvents.push('wait'); if (lockFail) throw new Error('lock timeout'); if (onLock) onLock(); },
      releaseLock: () => lockEvents.push('release')
    }) },
    ContentService: {
      MimeType: { JSON: 'application/json', JAVASCRIPT: 'application/javascript' },
      createTextOutput: text => ({ text, setMimeType(type) { this.type = type; return this; } })
    },
    Session: { getScriptTimeZone: () => 'Europe/Belgrade', getActiveUser: () => ({ getEmail: () => 'owner@example.invalid' }),
      getEffectiveUser: () => ({ getEmail: () => 'owner@example.invalid' }) },
    Logger: { log: message => logs.push(message) },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' }, getUuid: uuid,
      computeDigest: (algorithm, text, charset) => { assert.equal(algorithm, 'sha256'); assert.equal(charset, 'utf8'); return [...crypto.createHash('sha256').update(text).digest()].map(n => n > 127 ? n - 256 : n); },
      formatDate: (date, timeZone, format) => {
        assert.equal(format, 'yyyy-MM-dd');
        const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
        const get = type => parts.find(part => part.type === type).value;
        return `${get('year')}-${get('month')}-${get('day')}`;
      }
    }
  });
  vm.runInContext(source, context, { filename: sourcePath });
  const post = (operations, extra = {}, form = true) => {
    const body = { protocol: 2, kind: 'mutations', requestId: uuid(), writeKey: KEY, operations, ...extra };
    const payload = JSON.stringify(body);
    const result = context.doPost(form ? { parameter: { payload } } : { postData: { contents: payload } });
    return JSON.parse(result.text);
  };
  const get = params => JSON.parse(context.doGet({ parameter: params }).text);
  return { sheet, ss, context, properties, cache, cacheWrites, lockEvents, logs, post, get,
    reads: () => reads, onLock: fn => { onLock = fn; }, failCache: () => { cacheFail = true; }, failLock: () => { lockFail = true; } };
}
let passed = 0;
function test(name, fn) { fn(); passed++; console.log('PASS ' + name); }
function unchanged(e, snapshot, eventCount) { assert.deepEqual(plain(e.sheet.rows), snapshot); assert.equal(e.sheet.events.length, eventCount); }
function successful(response) { assert.equal(response.ok, true, JSON.stringify(response)); return response.results[0]; }

// Public GET never opens the spreadsheet or returns application rows/credentials.
test('schema preserves the original 15 columns and appends exactly seven protocol fields', () => {
  const e = env(); assert.deepEqual(plain(e.context.HEADER), HEADER); assert.deepEqual(plain(e.context.PROTOCOL_HEADER), PROTOCOL_HEADER);
});
test('read-only capability probe works with and without configured hash', () => {
  for (const configured of [true, false]) {
    const e = env({ configured });
    assert.deepEqual(e.get({ action: 'capabilities' }), { ok: true, protocol: 2, writeAuthRequired: true,
      writeConfigured: configured, features: ['revisions', 'trash', 'restore', 'receipts'] });
    assert.equal(e.reads(), 0); assert.equal(e.lockEvents.length, 0); assert.equal(e.cacheWrites.length, 0);
  }
});
test('JSONP strictly limits callback names and never reflects arbitrary JavaScript', () => {
  const e = env();
  for (const callback of ['alert(1)', '__mt_', 'foo', '__mt_x.y', '__mt_' + 'a'.repeat(81), '__mt_a\nalert(1)']) {
    const output = e.context.doGet({ parameter: { action: 'capabilities', callback } });
    assert.equal(output.type, 'application/json'); assert.equal(JSON.parse(output.text).code, 'BAD_CALLBACK');
  }
  const output = e.context.doGet({ parameter: { action: 'capabilities', callback: '__mt_test_123' } });
  assert.equal(output.type, 'application/javascript'); assert.ok(output.text.startsWith('__mt_test_123({')); assert.ok(output.text.endsWith(');'));
});
test('missing receipt ID is harmless pending, not a write route or an exception', () => {
  const e = env(); assert.deepEqual(e.get({ action: 'result' }), { ok: null, pending: true, protocol: 2, requestId: '' });
  assert.equal(e.reads(), 0); assert.equal(e.sheet.events.length, 0); assert.equal(e.cacheWrites.length, 0);
});
test('unknown GET actions cannot invoke setup, rotate, mutations or body writes', () => {
  const e = env();
  for (const action of ['setupTracker', 'rotateTrackerWriteKey', 'mutations', 'body', undefined]) assert.equal(e.get({ action }).ok, false);
  assert.equal(e.reads(), 0); assert.equal(e.sheet.events.length, 0);
});
test('missing/corrupt owner hash fails closed before Spreadsheet, cache or lock access', () => {
  for (const hash of [null, KEY, 'f'.repeat(63), 'Z'.repeat(64)]) {
    const e = env({ configured: false }); if (hash) e.properties.set(HASH_PROPERTY, hash);
    assert.equal(e.post([operation()]).code, 'AUTH_NOT_CONFIGURED');
    assert.equal(e.reads(), 0); assert.equal(e.lockEvents.length, 0); assert.equal(e.cacheWrites.length, 0);
  }
});
test('missing, invalid and wrong key cannot write workouts or body data', () => {
  for (const kind of ['mutations', 'body']) for (const writeKey of [undefined, '', null, {}, 'wrong', KEY + 'x']) {
    const e = env();
    const response = e.post([operation()], { kind, writeKey, rows: [{ date: '2026-12-02', weight: 80 }] });
    assert.equal(response.code, 'UNAUTHORIZED'); assert.equal(e.reads(), 0); assert.equal(e.lockEvents.length, 0); assert.equal(e.cacheWrites.length, 0);
    assert.ok(!JSON.stringify(response).includes(KEY));
  }
});
test('old kinds/rows and malformed envelopes have no legacy write bypass', () => {
  for (const payload of [{ rows: [row()] }, { kind: 'body', rows: [] }, { protocol: 1, kind: 'mutations', operations: [] },
    { protocol: 2, kind: 'unknown', writeKey: KEY, requestId: uuid() }, { protocol: 2, kind: 'mutations', writeKey: KEY, requestId: 'short' }, null, []]) {
    const e = env();
    assert.equal(JSON.parse(e.context.doPost({ parameter: { payload: JSON.stringify(payload) } }).text).ok, false);
    assert.equal(e.reads(), 0); assert.equal(e.lockEvents.length, 0);
  }
});
test('invalid JSON returns a safe error without touching Sheets', () => {
  const e = env(); const result = JSON.parse(e.context.doPost({ postData: { contents: '{' } }).text);
  assert.equal(result.code, 'BAD_REQUEST'); assert.equal(e.reads(), 0);
});
test('writes require manually prepared Sheet1, never implicitly upgrade a legacy header', () => {
  const e = env({ rows: [HEADER], sheetOptions: { columns: 15 } });
  assert.equal(e.post([operation()]).code, 'SETUP_REQUIRED'); assert.equal(e.sheet.events.length, 0);
  e.sheet.name = 'Wrong sheet'; assert.equal(e.post([operation()]).code, 'SETUP_REQUIRED');
});
test('auth is checked again after acquiring the lock to respect key rotation', () => {
  const e = env(); e.onLock(() => e.properties.set(HASH_PROPERTY, digest('rotated')));
  assert.equal(e.post([operation()]).code, 'UNAUTHORIZED'); assert.equal(e.reads(), 0);
  assert.deepEqual(e.lockEvents, ['wait', 'release']);
});
test('new workout is appended once with full metadata, zeros, hash and minimal receipt', () => {
  const e = env(); const requestId = uuid(); const op = operation({ rows: [row({ weight: 0, reps: 0, rpe: 0, supersetId: 0, notes: 'private row text' })] });
  const response = e.post([op], { requestId }, false); const result = successful(response);
  assert.deepEqual(result, { opId: op.opId, id: op.id, revision: 1, deleted: false, setCount: 1 });
  assert.deepEqual(plain(e.sheet.rows[1].slice(0, 15)), cells(op.rows[0]));
  assert.equal(e.sheet.rows[1][21].length, 64); assert.equal(e.sheet.rows[1][19], op.opId);
  const receipt = e.get({ action: 'result', requestId }); assert.deepEqual(receipt, response);
  assert.ok(!JSON.stringify(receipt).includes('private row text')); assert.ok(!JSON.stringify(receipt).includes(KEY));
  assert.deepEqual(e.lockEvents, ['wait', 'release']);
});
test('rename/date change keeps stable ID and old rows untouched', () => {
  const old = row(); const id = 'legacy:2026-12-02:Workout';
  const e = env({ rows: [PROTOCOL_HEADER, cells(old)] });
  const op = operation({ id, rows: [row({ workout: 'Renamed', date: '2026-12-03' })] });
  assert.equal(successful(e.post([op])).revision, 1);
  assert.deepEqual(plain(e.sheet.rows[1]), cells(old)); assert.equal(e.sheet.rows[2][15], id); assert.equal(e.sheet.rows[2][1], 'Renamed');
  assert.equal(e.sheet.events.some(event => event[0] === 'deleteRows'), false);
});
test('safe UUID/new IDs and canonical legacy IDs are accepted; formula/control/malformed IDs are rejected', () => {
  for (const id of [uuid(), 'workout_new-123', 'legacy:2026-12-02:' + encodeURIComponent('Title + = & ž')]) {
    const e = env(); assert.equal(e.post([operation({ id })]).ok, true);
  }
  for (const id of ['=IMPORTXML(1)', '+bad', '-bad', '@bad', 'a/b', 'a b', 'a\nb', 'a'.repeat(129),
    'legacy:2026-02-30:Title', 'legacy:2026-12-02:Bad%ZZ', 'legacy:2026-12-02:Bad Title', 'legacy:2026-12-02:%0A', 'legacy:2026-12-02:']) {
    const e = env(); assert.equal(e.post([operation({ id })]).code, 'VALIDATION', id); assert.equal(e.reads(), 0);
  }
});
test('formula-like text is literal in every text field and numeric values remain actual numbers', () => {
  for (const prefix of ['=', '+', '-', '@', '  =', "'"]) {
    const e = env(); const text = prefix + 'untrusted content';
    const op = operation({ rows: [row({ workout: text, exercise: text, notes: text, workoutNotes: text,
      startTime: text, endTime: text, supersetId: text, weight: -3, reps: 0, rpe: 0 })] });
    successful(e.post([op])); const written = e.sheet.lastWrite[0];
    for (const column of [1, 2, 8, 9, 10, 11, 14]) assert.equal(written[column], "'" + ([1, 2].includes(column) ? text.trim() : text));
    assert.equal(written[4], -3); assert.equal(written[5], 0); assert.equal(written[13], 0);
    e.cache.clear(); const before = plain(e.sheet.rows), count = e.sheet.events.length;
    successful(e.post([op])); unchanged(e, before, count);
  }
});
test('literal hashes and retries also work when Sheets readback removes the escape apostrophe', () => {
  const e = env(); e.sheet.literalReadMode = 'strip';
  const op = operation({ rows: [row({ workout: '=Title', exercise: '+Exercise', notes: "'=literal quote", supersetId: '@group' })] });
  successful(e.post([op])); assert.equal(e.sheet.rows[1][1], '=Title'); assert.equal(e.sheet.rows[1][8], "'=literal quote");
  e.cache.clear(); const count = e.sheet.events.length; successful(e.post([op])); assert.equal(e.sheet.events.length, count);
  successful(e.post([operation({ id: op.id, expectedRevision: 1, op: 'delete', rows: undefined })]));
  successful(e.post([operation({ id: op.id, expectedRevision: 2, op: 'restore', rows: op.rows })]));
});
test('Date-valued legacy rows retain spreadsheet-timezone deterministic IDs', () => {
  const old = cells(row()); old[0] = new Date('2026-12-01T23:30:00Z');
  const e = env({ rows: [PROTOCOL_HEADER, old] });
  assert.equal(successful(e.post([operation({ id: 'legacy:2026-12-02:Workout' })])).revision, 1);
});
test('stale expectedRevision rejects an entire batch with exact current conflict metadata', () => {
  const e = env(); const first = operation(); successful(e.post([first]));
  const before = plain(e.sheet.rows), count = e.sheet.events.length;
  const response = e.post([operation(), operation({ id: first.id, expectedRevision: 0 })]);
  assert.equal(response.code, 'CONFLICT'); assert.deepEqual(response.conflicts, [{ id: first.id, currentRevision: 1, deleted: false }]);
  unchanged(e, before, count);
});
test('future, unknown delete and unknown restore revisions are rejected without writes', () => {
  const e = env();
  for (const op of [operation({ expectedRevision: 4 }), operation({ op: 'delete', rows: undefined }), operation({ op: 'restore' })]) {
    assert.equal(e.post([op]).code, 'CONFLICT'); assert.equal(e.sheet.events.length, 0);
  }
});
test('delete appends one tombstone; only explicit exact-revision restore revives it', () => {
  const e = env(); const initial = operation(); successful(e.post([initial]));
  const removed = operation({ id: initial.id, op: 'delete', expectedRevision: 1, rows: undefined });
  assert.deepEqual(successful(e.post([removed])), { opId: removed.opId, id: initial.id, revision: 2, deleted: true, setCount: 0 });
  assert.equal(e.sheet.rows.length, 3); assert.equal(e.sheet.rows[2][2], ''); assert.equal(e.sheet.rows[2][20], 0);
  const before = plain(e.sheet.rows), count = e.sheet.events.length;
  for (const op of [operation({ id: initial.id, expectedRevision: 2 }), operation({ id: initial.id, op: 'restore', expectedRevision: 1 }),
    operation({ id: initial.id, op: 'delete', expectedRevision: 2, rows: undefined })]) assert.equal(e.post([op]).code, 'CONFLICT');
  unchanged(e, before, count);
  const restored = operation({ id: initial.id, op: 'restore', expectedRevision: 2, rows: [row({ notes: 'restored' })] });
  assert.equal(successful(e.post([restored])).revision, 3); assert.equal(e.sheet.rows.length, 4);
  assert.equal(e.sheet.events.some(event => event[0] === 'deleteRows'), false);
  assert.equal(e.post([operation({ id: initial.id, op: 'restore', expectedRevision: 3 })]).code, 'CONFLICT');
});
test('all operations and every row are validated before any capacity/header/data mutation', () => {
  const invalid = [null, {}, row({ date: '2026-02-30' }), row({ workout: ' ' }), row({ exercise: '' }), row({ notes: {} }),
    row({ setType: 'bad' }), row({ supersetId: false })];
  for (const field of ['set', 'weight', 'reps', 'distance', 'duration', 'rpe']) for (const value of ['bad', 'Infinity', true]) invalid.push(row({ [field]: value }));
  for (const bad of invalid) {
    const e = env({ sheetOptions: { capacity: 1 } });
    assert.equal(e.post([operation(), operation({ rows: [row(), bad] })]).code, 'VALIDATION');
    assert.equal(e.sheet.events.length, 0); assert.equal(e.reads(), 0);
  }
});
test('malformed op identities, duplicate IDs/opIds, mixed workout rows and illegal deletes are rejected', () => {
  const a = operation();
  const cases = [[operation({ opId: 'short' })], [operation({ id: '' })], [operation({ op: 'replace' })], [operation({ expectedRevision: '0' })],
    [operation({ expectedRevision: -1 })], [operation({ rows: [] })], [operation({ rows: [row(), row({ workout: 'Other' })] })],
    [operation({ op: 'delete', rows: [] })], [a, { ...operation(), id: a.id }], [a, { ...operation(), opId: a.opId }], []];
  for (const ops of cases) { const e = env(); assert.equal(e.post(ops).code, 'VALIDATION'); assert.equal(e.sheet.events.length, 0); }
});
test('numeric string normalization and omitted normal type have canonical retry hashes', () => {
  const e = env(); const op = operation({ rows: [row({ weight: '40', reps: '10', setType: undefined })] });
  successful(e.post([op])); const before = e.sheet.rows.length;
  const retry = { ...op, rows: [row()] }; successful(e.post([retry])); assert.equal(e.sheet.rows.length, before);
});
test('lost acknowledgement and complete cache eviction retry never append duplicates', () => {
  const e = env(); const op = operation(); const first = e.post([op]); e.cache.clear();
  assert.equal(e.get({ action: 'result', requestId: first.requestId }).pending, true);
  const before = plain(e.sheet.rows), count = e.sheet.events.length;
  const second = e.post([op], { requestId: uuid() }); assert.deepEqual(second.results, first.results); unchanged(e, before, count);
});
test('idempotence checks old historical versions after later edits/delete/restore', () => {
  const e = env(); const original = operation(); const ack = e.post([original]);
  successful(e.post([operation({ id: original.id, expectedRevision: 1, rows: [row({ workout: 'Next' })] })]));
  successful(e.post([operation({ id: original.id, expectedRevision: 2, op: 'delete', rows: undefined })]));
  successful(e.post([operation({ id: original.id, expectedRevision: 3, op: 'restore' })]));
  e.cache.clear(); const count = e.sheet.events.length, before = plain(e.sheet.rows);
  assert.deepEqual(e.post([original]).results, ack.results); unchanged(e, before, count);
});
test('changed rows/id/op/expectedRevision with an immutable opId are always rejected', () => {
  const e = env(); const op = operation(); successful(e.post([op]));
  for (const change of [{ rows: [row({ weight: 41 })] }, { id: uuid() }, { expectedRevision: 1 }, { op: 'delete', rows: undefined }]) {
    e.cache.clear(); const before = plain(e.sheet.rows), count = e.sheet.events.length;
    assert.equal(e.post([{ ...op, ...change }]).code, 'OP_ID_REUSED'); unchanged(e, before, count);
  }
});
test('mixed historical retries plus new operations append only the genuinely new rows once', () => {
  const e = env(); const first = operation(); successful(e.post([first])); e.sheet.events = [];
  const fresh = operation({ rows: [row(), row({ set: 2 })] });
  const response = e.post([first, fresh]); assert.equal(response.ok, true); assert.equal(response.results.length, 2);
  assert.deepEqual(e.sheet.events.filter(event => event[0] === 'setValues'), [['setValues', 3, 1, 2, 22]]);
});
test('incomplete, tampered and inconsistent persisted revisions fail closed before new writes', () => {
  const alterations = [
    e => e.sheet.rows.pop(),
    e => { e.sheet.rows[1][4] = 999; },
    e => { e.sheet.rows[1][20] = 3; },
    e => { e.sheet.rows[1][21] = 'a'.repeat(64); },
    e => { e.sheet.rows[1][16] = 2; },
    e => { e.sheet.rows[1][19] = 'bad'; },
    e => { e.sheet.rows[1][17] = 'not-bool'; },
    e => { e.sheet.rows[1][18] = ''; }
  ];
  for (const alter of alterations) {
    const e = env(); successful(e.post([operation({ rows: [row(), row({ set: 2 })] })])); alter(e);
    const before = plain(e.sheet.rows), count = e.sheet.events.length;
    assert.equal(e.post([operation()]).code, 'DATA_INTEGRITY'); unchanged(e, before, count);
  }
});
test('Sheets write failure retains all original workout history and exposes no private error details', () => {
  const e = env(); const first = operation(); successful(e.post([first]));
  const before = plain(e.sheet.rows); e.sheet.failWrite = true;
  const response = e.post([operation({ id: first.id, expectedRevision: 1 })]);
  assert.equal(response.code, 'SERVER_ERROR'); assert.ok(!JSON.stringify(response).includes(KEY)); assert.ok(!JSON.stringify(response).includes('synthetic failure'));
  assert.deepEqual(plain(e.sheet.rows), before); assert.deepEqual(e.lockEvents.slice(-2), ['wait', 'release']);
});
test('lock acquisition failure does not release an unacquired lock or write anything', () => {
  const e = env(); e.failLock(); assert.equal(e.post([operation()]).code, 'SERVER_ERROR');
  assert.deepEqual(e.lockEvents, ['wait']); assert.equal(e.reads(), 0); assert.equal(e.sheet.events.length, 0);
});
test('cache failure is not reported as a failed durable write; retry still uses operation history', () => {
  const e = env(); e.failCache(); const op = operation(); successful(e.post([op])); successful(e.post([op])); assert.equal(e.sheet.rows.length, 2);
});
test('receipt chunks fit limits; missing/corrupt chunks remain pending rather than false success', () => {
  const e = env(); const ops = Array.from({ length: 380 }, () => operation()); const response = e.post(ops);
  assert.equal(response.ok, true); const prefix = 'mt2:receipt:' + response.requestId + ':';
  const manifest = JSON.parse(e.cache.get(prefix + 'm')); assert.ok(manifest.count > 1);
  assert.deepEqual(e.get({ action: 'result', requestId: response.requestId }), response);
  const saved = e.cache.get(prefix + '0'); e.cache.delete(prefix + '0');
  assert.equal(e.get({ action: 'result', requestId: response.requestId }).pending, true);
  e.cache.set(prefix + '0', saved + 'x'); assert.equal(e.get({ action: 'result', requestId: response.requestId }).pending, true);
  const output = e.context.doGet({ parameter: { action: 'result', requestId: uuid(), callback: '__mt_receipt' } });
  assert.ok(output.text.startsWith('__mt_receipt({"ok":null,"pending":true,'));
});
test('public conflict receipts include only safe errors and IDs/revision/deleted metadata', () => {
  const e = env(); const original = operation({ rows: [row({ notes: 'secret exercise notes' })] }); successful(e.post([original]));
  const response = e.post([operation({ id: original.id })]);
  assert.deepEqual(e.get({ action: 'result', requestId: response.requestId }), response);
  for (const [, value] of e.cacheWrites) { assert.ok(!value.includes(KEY)); assert.ok(!value.includes('secret exercise notes')); }
});
test('7,340-set protocol batch grows capacity and uses one append; cache-loss retry is write-free', () => {
  const e = env({ sheetOptions: { capacity: 2 } });
  const ops = Array.from({ length: 612 }, (_, i) => operation({ rows: Array.from({ length: i === 611 ? 8 : 12 }, (_, set) => row({ workout: 'Workout ' + i, set: set + 1, rpe: 0, supersetId: 0 })) }));
  const response = e.post(ops); assert.equal(response.ok, true); assert.equal(e.sheet.rows.length, 7341);
  assert.ok(e.sheet.rows.every(line => line.length === 22));
  assert.deepEqual(e.sheet.events.filter(event => event[0] === 'setValues'), [['setValues', 2, 1, 7340, 22]]);
  e.cache.clear(); const count = e.sheet.events.length; assert.equal(e.post(ops).ok, true); assert.equal(e.sheet.events.length, count);
});

// Body remains a five-column date upsert, but validates everything and writes before deleting.
test('authenticated body writes create original Mera header, preserve Sheet1 and emit private-free receipt', () => {
  const e = env(); const before = plain(e.sheet.rows);
  const response = e.post(undefined, { kind: 'body', rows: [{ date: '2026-12-02', weight: '80.5', waist: 90, arm: 35, leg: 55 }] });
  assert.equal(response.ok, true); assert.equal(response.written, 1); assert.deepEqual(plain(e.ss.getSheetByName('Mera').rows), [BODY_HEADER, ['2026-12-02', 80.5, 90, 35, 55]]);
  unchanged(e, before, 0); const receipt = e.get({ action: 'result', requestId: response.requestId });
  assert.deepEqual(receipt, { ok: true, protocol: 2, requestId: response.requestId, results: [] });
  assert.ok(!JSON.stringify(receipt).includes('80.5'));
});
test('body validates every row before any sheet creation/header/capacity/deletion', () => {
  for (const invalid of [null, {}, { date: '2026-02-30', weight: 80 }, { date: '2026-12-02', weight: 'Infinity' },
    { date: '2026-12-02', weight: true }, { date: '2026-12-02', weight: -1 }, { date: '2026-12-02' }]) {
    const e = env(); const response = e.post(undefined, { kind: 'body', rows: [{ date: '2026-12-02', weight: 80 }, invalid] });
    assert.equal(response.code, 'VALIDATION'); assert.equal(e.ss.getSheetByName('Mera'), null); assert.equal(e.ss.events.length, 0); assert.equal(e.reads(), 0);
  }
});
test('failed body replacement writes never delete prior data', () => {
  const original = [BODY_HEADER, ['2026-12-02', 80, '', '', '']]; const e = env({ bodyRows: original });
  const body = e.ss.getSheetByName('Mera'); body.failWrite = true;
  const response = e.post(undefined, { kind: 'body', rows: [{ date: '2026-12-02', weight: 81 }] });
  assert.equal(response.ok, false); assert.deepEqual(plain(body.rows), original); assert.equal(body.events.some(event => event[0] === 'deleteRows'), false);
});
test('body replacement writes first, then groups old row deletions in reverse order', () => {
  const e = env({ bodyRows: [BODY_HEADER, ['2026-12-01', 70], ['2026-12-01', 71], ['2026-11-30', 69], ['2026-12-02', 80], ['2026-12-02', 81]] });
  const body = e.ss.getSheetByName('Mera');
  assert.equal(e.post(undefined, { kind: 'body', rows: [{ date: '2026-12-01', weight: 72 }, { date: '2026-12-02', weight: 82 }] }).ok, true);
  assert.deepEqual(body.events, [['setValues', 7, 1, 2, 5], ['deleteRows', 5, 2], ['deleteRows', 2, 2]]);
  assert.equal(body.rows.length, 4); assert.equal(body.rows[1][0], '2026-11-30');
});
test('empty body batch is harmless and does not create Mera', () => {
  const e = env(); assert.equal(e.post(undefined, { kind: 'body', rows: [] }).written, 0); assert.equal(e.ss.getSheetByName('Mera'), null);
});
test('existing empty/narrow Mera gets its original header before valid data', () => {
  const e = env({ bodyRows: [] }); const body = e.ss.getSheetByName('Mera'); body.columns = 2;
  assert.equal(e.post(undefined, { kind: 'body', rows: [{ date: '2026-12-02', weight: 0 }] }).ok, true);
  assert.deepEqual(plain(body.rows), [BODY_HEADER, ['2026-12-02', 0, '', '', '']]);
});
test('7,340 body points grow capacity and preserve data on reimport', () => {
  const e = env({ bodyRows: [BODY_HEADER] }); const body = e.ss.getSheetByName('Mera');
  const rows = Array.from({ length: 7340 }, (_, i) => ({ date: new Date(Date.UTC(2000, 0, 1 + i)).toISOString().slice(0, 10), weight: 70 + i / 10000 }));
  assert.equal(e.post(undefined, { kind: 'body', rows }).written, 7340); assert.equal(body.rows.length, 7341);
  body.events = []; assert.equal(e.post(undefined, { kind: 'body', rows }).written, 7340); assert.equal(body.rows.length, 7341);
  const write = body.events.findIndex(event => event[0] === 'setValues'), deletion = body.events.findIndex(event => event[0] === 'deleteRows');
  assert.ok(write >= 0 && deletion > write); assert.deepEqual(body.events[deletion], ['deleteRows', 2, 7340]);
});

// Setup/rotation are invoked ONLY here against VM mocks, never against Google data.
test('owner setup backs up and hides before header changes, preserves data/gid, and stores hash only', () => {
  const old = cells(row()); const e = env({ configured: false, rows: [HEADER, old], sheetOptions: { columns: 15 } });
  assert.equal(e.context.setupTracker().ok, true);
  assert.deepEqual(plain(e.sheet.rows), [PROTOCOL_HEADER, old]); assert.equal(e.sheet.getSheetId(), 0);
  const backup = e.ss.sheets.find(sheet => sheet !== e.sheet); assert.ok(backup.hidden); assert.deepEqual(plain(backup.rows), [HEADER, old]);
  assert.equal(e.sheet.events[0][0], 'copyTo');
  const loggedKey = e.logs[0].split(': ').at(-1); assert.match(loggedKey, /^[a-f0-9]{64}$/); assert.equal(e.properties.get(HASH_PROPERTY), digest(loggedKey));
  for (const value of e.properties.values()) assert.notEqual(value, loggedKey);
  const before = plain(e.sheet.rows), count = e.sheet.events.length, originalHash = e.properties.get(HASH_PROPERTY);
  e.context.setupTracker(); unchanged(e, before, count); assert.equal(e.ss.sheets.length, 2); assert.equal(e.logs.length, 1); assert.equal(e.properties.get(HASH_PROPERTY), originalHash);
});
test('backup failure prevents header changes and key generation', () => {
  const e = env({ configured: false, rows: [HEADER] }); e.sheet.copyTo = () => { throw new Error('synthetic backup failure'); };
  assert.throws(() => e.context.setupTracker(), /backup failure/); assert.deepEqual(plain(e.sheet.rows), [HEADER]); assert.equal(e.properties.has(HASH_PROPERTY), false); assert.equal(e.logs.length, 0);
});
test('setup and rotation refuse non-owners; neither helper is callable through GET/POST dispatch', () => {
  const e = env({ configured: false, rows: [HEADER], owner: 'someone-else@example.invalid' });
  assert.throws(() => e.context.setupTracker(), /spreadsheet owner/); assert.throws(() => e.context.rotateTrackerWriteKey(), /spreadsheet owner/);
  assert.equal(e.sheet.events.length, 0); assert.equal(e.properties.size, 0);
});
test('explicit owner rotation stores only fresh hash and immediately revokes the prior key', () => {
  const e = env(); assert.equal(e.context.rotateTrackerWriteKey().ok, true); assert.equal(e.logs.length, 1);
  const key = e.logs[0].split(': ').at(-1); assert.equal(e.properties.get(HASH_PROPERTY), digest(key)); assert.notEqual(key, KEY);
  assert.equal(e.post([operation()]).code, 'UNAUTHORIZED'); assert.equal(e.post([operation()], { writeKey: key }).ok, true);
});
test('setup refuses unknown header without backup or mutation', () => {
  const e = env({ configured: false, rows: [['Unrecognized', 'schema']] });
  assert.throws(() => e.context.setupTracker(), /Unrecognized header/); assert.equal(e.sheet.events.length, 0); assert.equal(e.logs.length, 0);
});

console.log(`\n${passed} protocol server tests passed; no external services were called.`);
