/**
 * Protocol 2 — copy this ONE file into the spreadsheet's bound Apps Script.
 * Keep Sheet1 (gid 0), Mera and their published CSV addresses unchanged.
 * Run setupTracker() manually as owner BEFORE deploying a new web-app version.
 * It backs up Sheet1 before changing its header and logs a NEW key only once.
 * Execute web app as owner; public GET is read-only. Send writeKey ONLY in POST.
 * Never run setup/rotation against real data from development or test tools.
 * Historical workout rows remain public in the published CSV, including trash.
 */
var HEADER = ['Date', 'Workout', 'Exercise', 'Set', 'Weight_kg', 'Reps', 'Distance_km', 'Duration_sec', 'Notes', 'Workout_notes', 'Start_time', 'End_time', 'Set_type', 'RPE', 'Superset_id'];
var PROTOCOL_HEADER = HEADER.concat(['Workout_id', 'Revision', 'Deleted', 'Updated_at', 'Operation_id', 'Set_count', 'Operation_hash']);
var BODY_HEADER = ['Date', 'Weight_kg', 'Waist_cm', 'Arm_cm', 'Leg_cm'];
var BODY_SHEET = 'Mera';
var TRACKER_KEY_HASH_PROPERTY = 'TRACKER_WRITE_KEY_HASH';
var RECEIPT_CHUNK_SIZE = 25000;
var RECEIPT_TTL = 21600;

function trackerError_(code, message, conflicts) {
  var err = new Error(message);
  err.trackerCode = code;
  if (conflicts) err.conflicts = conflicts;
  return err;
}

function token_(value) {
  // UUID, hexadecimal 128+ bits, or URL-safe random 128+ bit encodings.
  return typeof value === 'string' && /^(?:[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}|[A-Za-z0-9_-]{22,128})$/.test(value);
}

function sha256_(value) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, value, Utilities.Charset.UTF_8)
    .map(function(b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join('');
}

function configuredHash_() {
  var hash = PropertiesService.getScriptProperties().getProperty(TRACKER_KEY_HASH_PROPERTY);
  return typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash) ? hash : '';
}

function authenticate_(body) {
  var expected = configuredHash_();
  if (!expected) throw trackerError_('AUTH_NOT_CONFIGURED', 'Owner setup is required before writing.');
  if (typeof body.writeKey !== 'string' || !body.writeKey || body.writeKey.length > 1024) {
    throw trackerError_('UNAUTHORIZED', 'Write authorization failed.');
  }
  var actual = sha256_(body.writeKey);
  var difference = 0;
  for (var i = 0; i < expected.length; i++) difference |= expected.charCodeAt(i) ^ actual.charCodeAt(i);
  if (difference) throw trackerError_('UNAUTHORIZED', 'Write authorization failed.');
}

function output_(value, callback) {
  var text = JSON.stringify(value);
  var result = ContentService.createTextOutput(callback ? callback + '(' + text + ');' : text);
  return result.setMimeType(callback ? ContentService.MimeType.JAVASCRIPT : ContentService.MimeType.JSON);
}

function doGet(e) {
  var params = e && e.parameter || {};
  var callback = params.callback;
  if (callback !== undefined && (typeof callback !== 'string' || !/^__mt_[A-Za-z0-9_]{1,80}$/.test(callback))) {
    return output_({ ok: false, protocol: 2, code: 'BAD_CALLBACK', error: 'Invalid callback.' });
  }
  if (params.action === 'capabilities') {
    return output_({ ok: true, protocol: 2, writeAuthRequired: true, writeConfigured: !!configuredHash_(),
      features: ['revisions', 'trash', 'restore', 'receipts'] }, callback);
  }
  if (params.action === 'result') {
    if (!params.requestId) return output_({ ok: null, pending: true, protocol: 2, requestId: '' }, callback);
    if (!token_(params.requestId)) return output_({ ok: false, protocol: 2, code: 'BAD_REQUEST', error: 'Invalid request ID.' }, callback);
    return output_(readReceipt_(params.requestId) || { ok: null, pending: true, protocol: 2, requestId: params.requestId }, callback);
  }
  return output_({ ok: false, protocol: 2, code: 'BAD_REQUEST', error: 'Unknown read-only action.' }, callback);
}

function readBody_(e) {
  var raw = e && e.parameter && e.parameter.payload;
  if (!raw && e && e.postData) raw = e.postData.contents;
  if (typeof raw !== 'string' || !raw || raw.length > 12000000) throw trackerError_('BAD_REQUEST', 'Invalid payload.');
  try { return JSON.parse(raw); }
  catch (_) { throw trackerError_('BAD_REQUEST', 'Payload must be valid JSON.'); }
}

function doPost(e) {
  var body, requestId, lock, acquired = false, authenticated = false, response;
  try {
    body = readBody_(e);
    if (!body || typeof body !== 'object' || Array.isArray(body) || body.protocol !== 2 ||
        (body.kind !== 'mutations' && body.kind !== 'body') || !token_(body.requestId)) {
      throw trackerError_('BAD_REQUEST', 'An authenticated protocol-2 payload is required.');
    }
    requestId = body.requestId;
    // No Spreadsheet access, lock or cache writes before successful authentication.
    authenticate_(body);
    authenticated = true;
    var input;
    try { input = body.kind === 'mutations' ? normalizeOperations_(body.operations) : normalizeBodyRows_(body.rows); }
    catch (validation) {
      if (validation.trackerCode) throw validation;
      throw trackerError_('VALIDATION', 'Invalid row data.');
    }
    lock = LockService.getScriptLock();
    lock.waitLock(15000);
    acquired = true;
    // A rotation while waiting must not authorize an obsolete key.
    authenticate_(body);
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    if (body.kind === 'mutations') response = mutateWorkouts_(ss, input, requestId);
    else {
      // Validate before even creating a sheet or touching its header.
      var written = input.length ? upsertBody_(bodySheet_(ss), body.rows) : 0;
      response = { ok: true, protocol: 2, requestId: requestId, written: written, results: [] };
    }
  } catch (err) {
    response = { ok: false, protocol: 2, code: err.trackerCode || 'SERVER_ERROR',
      error: err.trackerCode ? err.message : 'Storage operation failed; check receipt or retry the same operation.' };
    if (requestId) response.requestId = requestId;
    if (err.conflicts) response.conflicts = err.conflicts;
  } finally {
    if (acquired) lock.releaseLock();
  }
  // Receipts are public: only the whitelisted acknowledgement is cached, never input/key/rows.
  if (authenticated && requestId) saveReceipt_(requestId, response);
  return output_(response);
}

function receiptValue_(value) {
  var safe = { ok: value.ok, protocol: 2, requestId: value.requestId };
  if (value.ok) safe.results = (value.results || []).map(function(result) {
    return { opId: result.opId, id: result.id, revision: result.revision, deleted: result.deleted, setCount: result.setCount };
  });
  else {
    safe.code = value.code;
    safe.error = value.error;
    if (value.conflicts) safe.conflicts = value.conflicts.map(function(c) {
      return { id: c.id, currentRevision: c.currentRevision, deleted: c.deleted };
    });
  }
  return safe;
}

function saveReceipt_(requestId, response) {
  try {
    var cache = CacheService.getScriptCache();
    var text = JSON.stringify(receiptValue_(response));
    var prefix = 'mt2:receipt:' + requestId + ':';
    var count = Math.ceil(text.length / RECEIPT_CHUNK_SIZE);
    for (var i = 0; i < count; i++) cache.put(prefix + i, text.slice(i * RECEIPT_CHUNK_SIZE, (i + 1) * RECEIPT_CHUNK_SIZE), RECEIPT_TTL);
    cache.put(prefix + 'm', JSON.stringify({ count: count, hash: sha256_(text) }), RECEIPT_TTL);
  } catch (_) { /* Cache loss never changes the durable mutation result. */ }
}

function readReceipt_(requestId) {
  try {
    var cache = CacheService.getScriptCache();
    var prefix = 'mt2:receipt:' + requestId + ':';
    var manifest = JSON.parse(cache.get(prefix + 'm') || 'null');
    if (!manifest || !Number.isSafeInteger(manifest.count) || manifest.count < 1 || manifest.count > 2000) return null;
    var text = '';
    for (var i = 0; i < manifest.count; i++) {
      var part = cache.get(prefix + i);
      if (typeof part !== 'string') return null;
      text += part;
    }
    if (sha256_(text) !== manifest.hash) return null;
    var receipt = JSON.parse(text);
    return receipt.protocol === 2 && receipt.requestId === requestId ? receiptValue_(receipt) : null;
  } catch (_) { return null; }
}

function normalizeOperations_(operations) {
  if (!Array.isArray(operations) || !operations.length || operations.length > 10000) {
    throw trackerError_('VALIDATION', 'Operations must be a nonempty array.');
  }
  var ids = Object.create(null), opIds = Object.create(null);
  return operations.map(function(operation) {
    if (!operation || typeof operation !== 'object' || Array.isArray(operation) || !token_(operation.opId) ||
        !safeWorkoutId_(operation.id) ||
        !/^(upsert|delete|restore)$/.test(operation.op) || !Number.isSafeInteger(operation.expectedRevision) || operation.expectedRevision < 0) {
      throw trackerError_('VALIDATION', 'Invalid operation identity, type or revision.');
    }
    if (ids[operation.id] || opIds[operation.opId]) throw trackerError_('VALIDATION', 'Duplicate workout or operation ID in batch.');
    ids[operation.id] = opIds[operation.opId] = true;
    var rows = [];
    if (operation.op === 'delete') {
      if (operation.rows !== undefined) throw trackerError_('VALIDATION', 'Delete must not contain rows.');
    } else {
      rows = normalizeWorkoutRows_(operation.rows);
      if (!rows.length) throw trackerError_('VALIDATION', 'A workout must contain at least one set.');
      rows.forEach(function(row) {
        if (row[0] !== rows[0][0] || row[1] !== rows[0][1]) throw trackerError_('VALIDATION', 'All sets must belong to one date and title.');
        if (!row[12]) {
          var marker = row[8].match(/\[(normal|warmup|failure|dropset)\]/i);
          row[12] = marker ? marker[1].toLowerCase() : 'normal';
        }
      });
    }
    var clean = { op: operation.op, id: operation.id, expectedRevision: operation.expectedRevision, rows: rows };
    return { opId: operation.opId, id: clean.id, op: clean.op, expectedRevision: clean.expectedRevision,
      rows: rows, hash: operationHash_(clean) };
  });
}

function protocolSheet_(ss) {
  var sheet = ss.getSheetByName('Sheet1');
  if (!sheet || sheet.getMaxColumns() < PROTOCOL_HEADER.length || sheet.getLastRow() < 1) {
    throw trackerError_('SETUP_REQUIRED', 'Run owner setup before protocol-2 writes.');
  }
  var header = sheet.getRange(1, 1, 1, PROTOCOL_HEADER.length).getValues()[0];
  if (!PROTOCOL_HEADER.every(function(name, i) { return header[i] === name; })) {
    throw trackerError_('SETUP_REQUIRED', 'Run owner setup before protocol-2 writes.');
  }
  return sheet;
}

function legacyWorkoutId_(date, title) { return 'legacy:' + date + ':' + encodeURIComponent(title); }

function safeWorkoutId_(id) {
  if (typeof id !== 'string' || id.length > 1024) return false;
  if (/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id)) return true;
  var legacy = /^legacy:(\d{4}-\d{2}-\d{2}):(.+)$/.exec(id);
  if (!legacy || !validDate_(legacy[1])) return false;
  try {
    var title = decodeURIComponent(legacy[2]);
    return !!title.trim() && !/[\u0000-\u001f\u007f]/.test(title) && encodeURIComponent(title) === legacy[2];
  } catch (_) { return false; }
}

function literalCell_(value) {
  // Apostrophe forces a literal Sheet cell. Never convert/escape numeric values.
  // Escape existing leading apostrophes too, preserving the owner's original text.
  return typeof value === 'string' && /^(?:\s*[=+@-]|')/.test(value) ? "'" + value : value;
}

function literalRows_(rows) { return rows.map(function(row) { return row.map(literalCell_); }); }

function operationHash_(operation) {
  // Canonical normalized input uses the same unambiguous literal representation as storage.
  return sha256_(JSON.stringify({ op: operation.op, id: operation.id,
    expectedRevision: operation.expectedRevision, rows: literalRows_(operation.rows) }));
}

function historicalState_(sheet) {
  var values = sheet.getDataRange().getValues();
  var tz = sheet.getParent().getSpreadsheetTimeZone();
  var groups = Object.create(null), byId = Object.create(null), operations = Object.create(null);
  function corrupt() { throw trackerError_('DATA_INTEGRITY', 'Incomplete or inconsistent workout revision; owner review is required.'); }
  for (var i = 1; i < values.length; i++) {
    var cells = values[i];
    if (cells.every(function(cell) { return missingWorkoutValue_(cell); })) continue;
    var date = cellDate_(cells[0], tz), title = String(cells[1] || '').trim();
    var id = cells[15], revision, deleted, setCount, operationId, hash;
    if (missingWorkoutValue_(id)) {
      if (cells.slice(16, 22).some(function(cell) { return !missingWorkoutValue_(cell); })) corrupt();
      id = legacyWorkoutId_(date, title); revision = 0; deleted = false;
    } else {
      revision = cells[16]; deleted = cells[17]; operationId = cells[19]; setCount = cells[20]; hash = cells[21];
      if (!safeWorkoutId_(id) || !Number.isSafeInteger(revision) || revision < 1 ||
          (deleted !== true && deleted !== false && deleted !== 'true' && deleted !== 'false') ||
          !Number.isSafeInteger(setCount) || setCount < 0 || !token_(operationId) ||
          typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash) || !cells[18]) corrupt();
      deleted = deleted === true || deleted === 'true';
    }
    var key = JSON.stringify([id, revision]);
    var group = groups[key];
    if (!group) {
      group = groups[key] = { id: id, revision: revision, deleted: deleted, setCount: setCount,
        opId: operationId, hash: hash, date: date, title: title, updatedAt: String(cells[18] || ''), rows: [] };
      (byId[id] || (byId[id] = [])).push(group);
    }
    if (group.deleted !== deleted || group.setCount !== setCount || group.opId !== operationId || group.hash !== hash ||
        group.date !== date || group.title !== title || group.updatedAt !== String(cells[18] || '')) corrupt();
    var first15 = [];
    for (var col = 0; col < HEADER.length; col++) first15.push(missingWorkoutValue_(cells[col]) ? '' : cells[col]);
    first15[0] = date;
    group.rows.push(first15);
  }
  var current = Object.create(null);
  Object.keys(byId).forEach(function(id) {
    var versions = byId[id].sort(function(a, b) { return a.revision - b.revision; });
    var previous = null;
    versions.forEach(function(group) {
      if (group.revision) {
        if (group.revision !== (previous ? previous.revision + 1 : 1) ||
            (group.deleted ? group.setCount !== 0 || group.rows.length !== 1 || group.rows[0][2] !== '' || !previous || previous.deleted :
              group.setCount < 1 || group.rows.length !== group.setCount)) corrupt();
        if (operations[group.opId]) corrupt();
        // Hashes bind complete row contents as well as metadata, catching partial/corrupt revisions.
        var op = group.deleted ? 'delete' : previous && previous.deleted ? 'restore' : 'upsert';
        var hashed = { op: op, id: id, expectedRevision: group.revision - 1, rows: group.deleted ? [] : group.rows };
        if (operationHash_(hashed) !== group.hash) {
          // Some adapters preserve Sheet's literal apostrophe in getValues; accept
          // that representation only if the COMPLETE immutable stored hash agrees.
          if (sha256_(JSON.stringify(hashed)) !== group.hash) corrupt();
          group.rows = group.rows.map(function(row) { return row.map(function(cell) {
            return typeof cell === 'string' && cell.charAt(0) === "'" && /^(?:\s*[=+@-]|')/.test(cell.slice(1)) ? cell.slice(1) : cell;
          }); });
          group.title = group.rows[0][1];
        }
        operations[group.opId] = { hash: group.hash, result: { opId: group.opId, id: id,
          revision: group.revision, deleted: group.deleted, setCount: group.setCount } };
      }
      previous = group;
    });
    current[id] = previous;
  });
  return { current: current, operations: operations };
}

function mutateWorkouts_(ss, operations, requestId) {
  var sheet = protocolSheet_(ss);
  var state = historicalState_(sheet);
  var conflicts = [], results = [], matrix = [], timestamp = new Date().toISOString();
  operations.forEach(function(operation) {
    var already = state.operations[operation.opId];
    if (already) {
      if (already.hash !== operation.hash) throw trackerError_('OP_ID_REUSED', 'Operation ID was already used for different content.');
      results.push(already.result);
      return;
    }
    var current = state.current[operation.id];
    var revision = current ? current.revision : 0;
    if (operation.expectedRevision !== revision ||
        (operation.op === 'upsert' && current && current.deleted) ||
        (operation.op === 'delete' && (!current || current.deleted)) ||
        (operation.op === 'restore' && (!current || !current.deleted))) {
      conflicts.push({ id: operation.id, currentRevision: revision, deleted: !!(current && current.deleted) });
      return;
    }
    var deleted = operation.op === 'delete';
    var result = { opId: operation.opId, id: operation.id, revision: revision + 1, deleted: deleted,
      setCount: deleted ? 0 : operation.rows.length };
    results.push(result);
    var rows = operation.rows;
    if (deleted) {
      var tombstone = Array(HEADER.length).fill('');
      tombstone[0] = current.date; tombstone[1] = current.title;
      rows = [tombstone];
    }
    rows.forEach(function(row) {
      matrix.push(row.concat([operation.id, result.revision, deleted, timestamp, operation.opId, result.setCount, operation.hash]));
    });
  });
  if (conflicts.length) throw trackerError_('CONFLICT', 'Workout changed; refresh and resolve without overwriting.', conflicts);
  if (matrix.length) {
    var start = sheet.getLastRow() + 1;
    growRows_(sheet, start + matrix.length - 1);
    // Every new version in this batch is appended in ONE write; history is never deleted.
    sheet.getRange(start, 1, matrix.length, PROTOCOL_HEADER.length).setValues(literalRows_(matrix));
  }
  return { ok: true, protocol: 2, requestId: requestId, results: results };
}

function growRows_(sheet, required) {
  if (required > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), required - sheet.getMaxRows());
}

function validDate_(date) {
  var parsed = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(date + 'T00:00:00Z') : null;
  return !!parsed && !isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

function normalizeBodyRows_(rows) {
  if (!Array.isArray(rows)) throw trackerError_('VALIDATION', 'Body rows must be an array.');
  var byDate = Object.create(null);
  rows.forEach(function(row) {
    if (!row || typeof row !== 'object' || Array.isArray(row) || !validDate_(row.date)) {
      throw trackerError_('VALIDATION', 'Body date must be valid YYYY-MM-DD.');
    }
    var cells = [row.date];
    ['weight', 'waist', 'arm', 'leg'].forEach(function(field) {
      var number = workoutNumber_(row[field], 'Body metric');
      if (number !== '' && number < 0) throw trackerError_('VALIDATION', 'Body metrics cannot be negative.');
      cells.push(number);
    });
    if (cells.slice(1).every(function(cell) { return cell === ''; })) throw trackerError_('VALIDATION', 'A body row needs at least one metric.');
    byDate[row.date] = cells;
  });
  return Object.keys(byDate).map(function(date) { return byDate[date]; });
}

function upsertBody_(sheet, rows) {
  var matrix = normalizeBodyRows_(rows);
  if (!matrix.length) return 0;
  var tz = sheet.getParent().getSpreadsheetTimeZone();
  var values = sheet.getDataRange().getValues(), keys = Object.create(null), replaced = [];
  matrix.forEach(function(row) { keys[row[0]] = true; });
  for (var i = 1; i < values.length; i++) if (keys[cellDate_(values[i][0], tz)]) replaced.push(i + 1);
  // Do not erase any original row if validation, allocation or setValues fails.
  if (sheet.getMaxColumns() < BODY_HEADER.length) sheet.insertColumnsAfter(sheet.getMaxColumns(), BODY_HEADER.length - sheet.getMaxColumns());
  var start = sheet.getLastRow() + 1;
  growRows_(sheet, start + matrix.length - 1);
  sheet.getRange(start, 1, matrix.length, BODY_HEADER.length).setValues(matrix);
  for (var r = replaced.length - 1; r >= 0; r--) {
    var end = replaced[r], first = end;
    while (r > 0 && replaced[r - 1] === first - 1) first = replaced[--r];
    sheet.deleteRows(first, end - first + 1);
  }
  return matrix.length;
}

function ownerOnly_() {
  var active = Session.getActiveUser().getEmail();
  var effective = Session.getEffectiveUser().getEmail();
  var owner = SpreadsheetApp.getActiveSpreadsheet().getOwner();
  if (!active || !effective || active !== effective || !owner || owner.getEmail() !== active) {
    throw new Error('Run this helper manually as the spreadsheet owner in Apps Script editor.');
  }
}

function newOwnerKey_() { return Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''); }

function setupTracker() {
  ownerOnly_();
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet(), sheet = ss.getSheetByName('Sheet1');
    if (!sheet) throw new Error('Sheet1 is required; do not replace its published gid.');
    var first = sheet.getLastRow() ? sheet.getRange(1, 1, 1, Math.min(sheet.getMaxColumns(), PROTOCOL_HEADER.length)).getValues()[0] : [];
    var complete = PROTOCOL_HEADER.every(function(name, i) { return first[i] === name; });
    if (!complete) {
      if (first.length && !HEADER.slice(0, 9).every(function(name, i) {
        return String(first[i] || '').trim().toLowerCase() === name.toLowerCase();
      })) throw new Error('Unrecognized header; owner review required before setup.');
      // Backup happens BEFORE capacity/header changes. Existing data rows are never rewritten.
      var backupName = '_tracker_backup_' + new Date().getTime() + '_' + Utilities.getUuid().slice(0, 8);
      sheet.copyTo(ss).setName(backupName).hideSheet();
      PropertiesService.getScriptProperties().setProperty('TRACKER_BACKUP_SHEET', backupName);
      if (sheet.getMaxColumns() < PROTOCOL_HEADER.length) sheet.insertColumnsAfter(sheet.getMaxColumns(), PROTOCOL_HEADER.length - sheet.getMaxColumns());
      growRows_(sheet, 1);
      sheet.getRange(1, 1, 1, PROTOCOL_HEADER.length).setValues([PROTOCOL_HEADER]);
    }
    var properties = PropertiesService.getScriptProperties();
    if (!configuredHash_()) {
      // A malformed existing property requires explicit rotation, never silent key replacement.
      if (properties.getProperty(TRACKER_KEY_HASH_PROPERTY)) throw new Error('Invalid key configuration; use explicit owner rotation.');
      var key = newOwnerKey_();
      properties.setProperty(TRACKER_KEY_HASH_PROPERTY, sha256_(key));
      Logger.log('Private owner write key (save securely; never put in URL/repository): ' + key);
    }
    return { ok: true, protocol: 2, writeConfigured: true };
  } finally { lock.releaseLock(); }
}

function rotateTrackerWriteKey() {
  ownerOnly_();
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var key = newOwnerKey_();
    PropertiesService.getScriptProperties().setProperty(TRACKER_KEY_HASH_PROPERTY, sha256_(key));
    Logger.log('Private rotated owner write key (save securely; old key revoked): ' + key);
    return { ok: true, protocol: 2, writeConfigured: true };
  } finally { lock.releaseLock(); }
}

// Legacy regression helpers below are NOT reachable through HTTP write dispatch.
function normalizeWorkoutRows_(rows) {
  if (!Array.isArray(rows)) throw trackerError_('BAD_REQUEST', 'Rows must be an array.');
  return rows.map(function(row, index) {
    var label = 'Row ' + (index + 1) + ': ';
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(label + 'invalid row');
    var date = workoutText_(row.date, label + 'Date').trim();
    var workout = workoutText_(row.workout, label + 'Workout').trim();
    var exercise = workoutText_(row.exercise, label + 'Exercise').trim();
    var parsed = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(date + 'T00:00:00Z') : null;
    if (!parsed || isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
      throw new Error(label + 'Date must be a valid YYYY-MM-DD');
    }
    if (!workout || !exercise) throw new Error(label + 'Workout and Exercise are required');
    var type = workoutText_(row.setType, label + 'Set_type').trim().toLowerCase();
    if (type && !/^(normal|warmup|failure|dropset)$/.test(type)) throw new Error(label + 'invalid Set_type');
    var superset = missingWorkoutValue_(row.supersetId) ? '' : row.supersetId;
    if (typeof superset === 'number') superset = workoutNumber_(superset, label + 'Superset_id');
    else superset = workoutText_(superset, label + 'Superset_id');
    return [date, workout, exercise,
      workoutNumber_(row.set, label + 'Set'),
      workoutNumber_(row.weight, label + 'Weight_kg'),
      workoutNumber_(row.reps, label + 'Reps'),
      workoutNumber_(row.distance, label + 'Distance_km'),
      workoutNumber_(row.duration, label + 'Duration_sec'),
      workoutText_(row.notes, label + 'Notes'),
      workoutText_(row.workoutNotes, label + 'Workout_notes'),
      workoutText_(row.startTime, label + 'Start_time'),
      workoutText_(row.endTime, label + 'End_time'), type,
      workoutNumber_(row.rpe, label + 'RPE'), superset];
  });
}

function ensureHeader_(sheet) {
  if (sheet.getMaxColumns() < HEADER.length) {
    sheet.insertColumnsAfter(sheet.getMaxColumns(), HEADER.length - sheet.getMaxColumns());
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADER);
    return;
  }
  var first = sheet.getRange(1, 1, 1, HEADER.length).getValues()[0];
  if (HEADER.every(function(name, i) { return first[i] === name; })) return;
  var legacy = HEADER.slice(0, 9).every(function(name, i) {
    return String(first[i] || '').trim().toLowerCase() === name.toLowerCase();
  });
  // Upgrade the legacy header in place, never turning it into a workout row.
  if (!legacy) sheet.insertRowBefore(1);
  sheet.getRange(1, 1, 1, HEADER.length).setValues([HEADER]);
}

function replaceWorkouts_(sheet, rows) {
  // Reject the whole batch rather than replacing a workout with a partial import.
  var clean = normalizeWorkoutRows_(rows);
  if (!clean.length) return 0;
  var keys = Object.create(null);
  clean.forEach(function(row) {
    keys[workoutKey_(row[0], row[1])] = true;
  });
  var tz = sheet.getParent().getSpreadsheetTimeZone();
  var values = sheet.getDataRange().getValues();
  var previous = Object.create(null);
  var replacedRows = [];
  for (var i = 1; i < values.length; i++) {
    var old = values[i];
    var key = workoutKey_(cellDate_(old[0], tz), String(old[1] || '').trim());
    if (!keys[key]) continue;
    replacedRows.push(i + 1);
    var saved = previous[key] || (previous[key] = { metadata: [], sets: Object.create(null) });
    for (var col = 9; col <= 11; col++) {
      if (missingWorkoutValue_(saved.metadata[col]) && !missingWorkoutValue_(old[col])) saved.metadata[col] = old[col];
    }
    var setKey = workoutSetKey_(old);
    (saved.sets[setKey] || (saved.sets[setKey] = [])).push(old);
  }
  var matrix = clean.map(function(row) {
    var saved = previous[workoutKey_(row[0], row[1])];
    var matches = saved && saved.sets[workoutSetKey_(row)];
    var old = matches && matches.length ? matches.shift() : [];
    for (var col = 9; col <= 11; col++) {
      if (missingWorkoutValue_(row[col]) && saved && !missingWorkoutValue_(saved.metadata[col])) row[col] = saved.metadata[col];
    }
    // Set metadata belongs to the matching exercise + set, not to the whole workout.
    if (missingWorkoutValue_(row[8]) && !missingWorkoutValue_(old[8])) row[8] = old[8];
    if (missingWorkoutValue_(row[12])) {
      var marker = String(row[8]).match(/\[(normal|warmup|failure|dropset)\]/i);
      row[12] = marker ? marker[1].toLowerCase() : (old[12] || 'normal');
    }
    for (var col = 13; col <= 14; col++) {
      if (missingWorkoutValue_(row[col]) && !missingWorkoutValue_(old[col])) row[col] = old[col];
    }
    return row;
  });
  // Build and write the complete matrix first: a failed write must not erase old rows.
  var start = sheet.getLastRow() + 1;
  var requiredRows = start + matrix.length - 1;
  if (requiredRows > sheet.getMaxRows()) {
    sheet.insertRowsAfter(sheet.getMaxRows(), requiredRows - sheet.getMaxRows());
  }
  sheet.getRange(start, 1, matrix.length, HEADER.length).setValues(literalRows_(matrix));
  for (var i = replacedRows.length - 1; i >= 0; i--) {
    var end = replacedRows[i];
    var first = end;
    while (i > 0 && replacedRows[i - 1] === first - 1) first = replacedRows[--i];
    sheet.deleteRows(first, end - first + 1);
  }
  return matrix.length;
}

function missingWorkoutValue_(value) {
  return value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
}

function workoutText_(value, label) {
  if (missingWorkoutValue_(value)) return '';
  if (typeof value !== 'string') throw new Error(label + ' must be text');
  return value;
}

function workoutNumber_(value, label) {
  if (missingWorkoutValue_(value)) return '';
  if ((typeof value !== 'number' && typeof value !== 'string') || !isFinite(Number(value))) {
    throw new Error(label + ' must be a finite number');
  }
  return Number(value);
}

function workoutKey_(date, workout) {
  return JSON.stringify([date, workout]);
}

function workoutSetKey_(row) {
  var set = missingWorkoutValue_(row[3]) ? '' : String(Number(row[3]));
  return JSON.stringify([String(row[2] || '').trim(), set]);
}

function bodySheet_(ss) {
  var sheet = ss.getSheetByName(BODY_SHEET);
  if (!sheet) sheet = ss.insertSheet(BODY_SHEET);
  if (sheet.getMaxColumns() < BODY_HEADER.length) sheet.insertColumnsAfter(sheet.getMaxColumns(), BODY_HEADER.length - sheet.getMaxColumns());
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(BODY_HEADER);
    return sheet;
  }
  var first = sheet.getRange(1, 1, 1, BODY_HEADER.length).getValues()[0];
  var same = BODY_HEADER.every(function(name, i) {
    return String(first[i] || '').trim().toLowerCase() === name.toLowerCase();
  });
  if (!same) {
    sheet.insertRowBefore(1);
    sheet.getRange(1, 1, 1, BODY_HEADER.length).setValues([BODY_HEADER]);
  }
  return sheet;
}

function cellDate_(value, tz) {
  if (Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, tz || Session.getScriptTimeZone(), 'yyyy-MM-dd');
  }
  var match = String(value || '').trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : String(value || '').trim();
}
