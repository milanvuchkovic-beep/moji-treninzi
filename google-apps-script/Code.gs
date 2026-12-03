/**
 * Jednokratno, u Google nalogu koji poseduje tabelu.
 * Ne deli se tabela sa nikim drugim: skripta se izvršava kao vlasnik.
 *
 * 1. Otvori tabelu koju sajt već čita (File → Share → Publish to web, CSV).
 * 2. Extensions → Apps Script. Obriši prazan fajl i nalepi ovaj kod.
 * 3. Deploy → New deployment → Type: Web app.
 *    Execute as: Me
 *    Who has access: Anyone
 * 4. Kopiraj Web app URL koji se završava na /exec.
 * 5. Na sajtu otvori "Ubaci Hevy tekst", otvori "Jednokratno: adresa za upis"
 *    i nalepi tu adresu. Ostaje u ovom pregledaču.
 *
 * Svaki sledeći nalepak ide POST-om ovde. Isti datum + naziv treninga
 * zamenjuje stare redove, pa ponovni uvoz ne duplira serije.
 *
 * Telesna mera (težina, struk, ruka, noga) ide u tab "Mera" u istoj tabeli.
 * Posle izmene koda: Deploy → Manage deployments → olovka → New version.
 * Zatim File → Share → Publish to web, izaberi tab Mera, CSV, i nalepi tu
 * adresu na sajtu u polje ispod /exec adrese.
 */
var HEADER = ['Date', 'Workout', 'Exercise', 'Set', 'Weight_kg', 'Reps', 'Distance_km', 'Duration_sec', 'Notes', 'Workout_notes', 'Start_time', 'End_time', 'Set_type', 'RPE', 'Superset_id'];
var BODY_HEADER = ['Date', 'Weight_kg', 'Waist_cm', 'Arm_cm', 'Leg_cm'];
var BODY_SHEET = 'Mera';

function doGet() {
  return ContentService
    .createTextOutput(JSON.stringify({ ok: true, service: 'hevy-sheet-append' }))
    .setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var body = readBody_(e);
    var rows = Array.isArray(body.rows) ? body.rows : [];
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var written = 0;
    if (body.kind === 'body') {
      written = upsertBody_(bodySheet_(ss), rows);
    } else {
      var sheet = ss.getSheets()[0];
      ensureHeader_(sheet);
      written = replaceWorkouts_(sheet, rows);
    }
    return ContentService
      .createTextOutput(JSON.stringify({ ok: true, written: written }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService
      .createTextOutput(JSON.stringify({ ok: false, error: String(err && err.message || err) }))
      .setMimeType(ContentService.MimeType.JSON);
  } finally {
    lock.releaseLock();
  }
}

function readBody_(e) {
  var raw = '';
  if (e && e.parameter && e.parameter.payload) raw = e.parameter.payload;
  else if (e && e.postData && e.postData.contents) raw = e.postData.contents;
  if (!raw) return {};
  return JSON.parse(raw);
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
  var clean = rows.map(function(row, index) {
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
  sheet.getRange(start, 1, matrix.length, HEADER.length).setValues(matrix);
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

function upsertBody_(sheet, rows) {
  var clean = [];
  var byDate = {};
  rows.forEach(function(row) {
    if (!row || !row.date) return;
    var point = {
      date: String(row.date).slice(0, 10),
      weight: metricNumber_(row.weight),
      waist: metricNumber_(row.waist),
      arm: metricNumber_(row.arm),
      leg: metricNumber_(row.leg)
    };
    if (point.weight === '' && point.waist === '' && point.arm === '' && point.leg === '') return;
    byDate[point.date] = point;
  });
  Object.keys(byDate).forEach(function(date) { clean.push(byDate[date]); });
  if (!clean.length) return 0;
  var tz = sheet.getParent().getSpreadsheetTimeZone();
  var values = sheet.getDataRange().getValues();
  var keys = {};
  clean.forEach(function(row) { keys[row.date] = true; });
  for (var i = values.length - 1; i >= 1; i--) {
    if (keys[cellDate_(values[i][0], tz)]) sheet.deleteRow(i + 1);
  }
  var matrix = clean.map(function(row) {
    return [row.date, row.weight, row.waist, row.arm, row.leg];
  });
  var start = sheet.getLastRow() + 1;
  sheet.getRange(start, 1, matrix.length, BODY_HEADER.length).setValues(matrix);
  return matrix.length;
}

function metricNumber_(value) {
  if (value === undefined || value === null || value === '') return '';
  var number = Number(value);
  return isNaN(number) ? '' : number;
}

function cellDate_(value, tz) {
  if (Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, tz || Session.getScriptTimeZone(), 'yyyy-MM-dd');
  }
  var match = String(value || '').trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : String(value || '').trim();
}
