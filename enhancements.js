/* Integration helpers for the static GitHub Pages app. No secrets or automatic writes. */
'use strict';
let retryInProgress = false;
const BEFORE_IMPORT_KEY = 'milan-tracker-before-import-v1';
function srText(sr, en) { return currentLanguage === 'sr' ? sr : en; }
function refreshEnhancements() {
  const chartStatus = document.getElementById('chart-load-status');
  if (chartStatus) {
    chartStatus.hidden = typeof Chart !== 'undefined';
    chartStatus.textContent = srText('Grafikoni nisu dostupni jer biblioteka nije učitana. Pregled treninga, poređenja i unos i dalje rade.', 'Charts are unavailable because their library did not load. Workout details, comparisons and imports still work.');
  }
  const weight = latestBodyMetric('weight');
  setElemText('profile-tag', weight ? `197 cm · ${weight.value} kg · ${weight.date}` : srText('197 cm · težina nije zabeležena', '197 cm · no weight logged'));
  setElemText('t-body', srText('Mere', 'Measurements'));
  setElemText('records-summary', srText('Lični rekordi · cela istorija', 'Personal records · all history'));
  setElemText('period-label', srText('Period podataka', 'Data period'));
  setElemText('period-scope', srText('Zajednički period za sve preglede. Rekordi i detalji vežbe: cela istorija.', 'Common period for all views. Records and exercise details: all history.'));
  setElemText('exercise-details-btn', srText('Detalji i poređenje vežbe', 'Exercise details and comparison'));
  const search = document.getElementById('exercise-search');
  if (search) search.placeholder = srText('Pronađi vežbu…', 'Find an exercise…');
  const type = document.getElementById('history-type');
  if (type) {
    const texts = currentLanguage === 'sr' ? ['Svi tipovi', 'Snaga', 'Veslanje', 'Snaga + veslanje'] : ['All types', 'Strength', 'Rowing', 'Strength + rowing'];
    [...type.options].forEach((o, i) => { o.textContent = texts[i]; });
  }
  setElemText('backup-heading', srText('Izvoz i rezervna kopija', 'Export and backup'));
  setElemText('backup-help', srText('JSON sadrži treninge, mere, korpu, revizije i nepotvrđene izmene. CSV sadrži sve aktivne serije sa stabilnim ID-jevima. Adresa za upis i vlasnički ključ nisu uključeni.', 'JSON includes workouts, measurements, trash, revisions and pending edits. CSV includes all active sets with stable IDs. The write URL and owner key are not included.'));
  setElemText('export-json', srText('Preuzmi JSON kopiju', 'Download JSON backup'));
  setElemText('export-csv', srText('Izvezi CSV', 'Export CSV'));
  setElemText('export-previous', srText('Kopija pre poslednjeg uvoza', 'Backup before last import'));
  setElemText('restore-label', srText('Vrati JSON kopiju na ovaj uređaj (bez automatskog slanja u Sheets)', 'Restore JSON on this device (no automatic Sheets writes)'));
  setElemText('replacement-label', srText('Razumem da će označeni postojeći treninzi biti zamenjeni. Kopija prethodnog dnevnika ostaje dostupna u izvozu.', 'I understand that the listed existing workouts will be replaced. A copy of the previous log remains available in Export.'));
  renderOutboxStatus();
  if (typeof renderMutationStatus === 'function') renderMutationStatus();
  if (window.TrackerUI) TrackerUI.refresh();
}
function renderOutboxStatus() {
  const panel = document.getElementById('outbox-panel');
  if (!panel || !window.TrackerSync) return;
  const entries = TrackerSync.list();
  panel.hidden = !entries.length && !TrackerSync.error();
  const local = entries.filter(e => e.state === 'local').length;
  const sent = entries.filter(e => e.state === 'sent').length;
  const failed = entries.filter(e => e.state === 'error').length;
  setElemText('outbox-status', TrackerSync.error()
    ? srText('Red upisa se ne može pročitati. Izvezi rezervnu kopiju pre novih izmena.', 'Outbox cannot be read. Export a backup before making changes.')
    : srText(`Samo na uređaju: ${local} · Čeka potvrdu tabele: ${sent} · Greška slanja: ${failed}. Nepotvrđeni podaci se ne prepisuju starijom tabelom.`, `Only on this device: ${local} · Awaiting sheet confirmation: ${sent} · Submission error: ${failed}. Older sheet data cannot overwrite pending entries.`));
  const retry = document.getElementById('retry-pending');
  if (retry) {
    retry.textContent = srText('Proveri / pokušaj ponovo', 'Check / retry');
    retry.disabled = retryInProgress || !entries.length || Boolean(TrackerSync.error());
  }
}
function recoverPendingEdits() {
  if (!window.TrackerSync) return;
  TrackerSync.list().forEach(entry => {
    if (entry.kind === 'body') {
      bodyLog = bodyLog.filter(b => b.date !== entry.item.date);
      bodyLog.push(entry.item);
    } else {
      allWorkouts = allWorkouts.filter(w => w.date !== entry.item.date || w.title !== entry.item.title);
      allWorkouts.push(entry.item);
    }
  });
  allWorkouts.sort((a, b) => String(b.date).localeCompare(String(a.date)));
}
async function retryPendingWrites() {
  if (retryInProgress) return;
  retryInProgress = true; renderOutboxStatus();
  try {
    await syncGoogleSheets({ silent: true });
    if (typeof retryMutationWrites === 'function') await retryMutationWrites({ refresh: false });
    const entries = TrackerSync.list();
    if (!entries.length) return;
    const url = getAppendUrl();
    if (!url) { openHevyModal(); const setup = document.getElementById('sheet-append-setup'); if (setup) setup.open = true; return; }
    for (const kind of ['workout', 'body']) {
      const items = entries.filter(e => e.kind === kind).map(e => e.item);
      if (!items.length) continue;
      try {
        await postRowsToSheet(url, kind === 'body' ? items : workoutsToSheetRows(items), kind === 'body' ? 'body' : undefined);
        TrackerSync.mark(items, 'sent', kind);
      } catch (error) { TrackerSync.mark(items, 'error', kind, error.message); }
    }
    await syncGoogleSheets({ silent: true });
  } finally { retryInProgress = false; renderOutboxStatus(); }
}
function filterExerciseOptions(query) {
  const select = document.getElementById('exercise-chart-select');
  if (!select) return;
  const needle = String(query || '').trim().toLowerCase();
  [...select.options].forEach(o => { o.hidden = Boolean(needle) && !o.text.toLowerCase().includes(needle); });
  // Keep the actual selection unless it is outside the search results.
  const first = [...select.options].find(o => !o.hidden);
  if (first && select.selectedOptions[0] && select.selectedOptions[0].hidden) {
    select.value = first.value; rememberExerciseSelection(); renderProgressionChart();
  }
}
function rememberExerciseSelection() {
  const select = document.getElementById('exercise-chart-select');
  if (select && select.value) try { localStorage.setItem('milan-tracker-selected-exercise', select.value); } catch (_) { /* optional preference */ }
}
function importBackupSnapshot() {
  // One rotating recovery point. Failure stops the replacement before the outbox or log changes.
  localStorage.setItem(BEFORE_IMPORT_KEY, JSON.stringify({ ...JSON.parse(TrackerDataTools.exportJSON(allWorkouts, bodyLog)), pending: TrackerSync.list(), ...(typeof mutationBackupData === 'function' ? mutationBackupData() : {}), ...(TrackerSync.error() ? { outboxRecovery: readOutboxRecovery() } : {}) }));
}
function readOutboxRecovery() {
  try { return localStorage.getItem('milan-tracker-outbox-v1'); }
  catch (_) { return null; }
}
function downloadText(text, name, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
function backupStatus(message) { setElemText('backup-status', message); }
function downloadBackup() {
  const data = { ...JSON.parse(TrackerDataTools.exportJSON(allWorkouts, bodyLog)), pending: TrackerSync.list(), ...(typeof mutationBackupData === 'function' ? mutationBackupData() : {}), ...(TrackerSync.error() ? { outboxRecovery: readOutboxRecovery() } : {}) };
  downloadText(JSON.stringify(data, null, 2) + '\n', `moji-treninzi-${todayISO()}.json`, 'application/json');
  backupStatus(srText('JSON kopija je preuzeta. Sadrži celu lokalno učitanu bazu, ne samo izabrani period.', 'JSON backup downloaded. It includes the entire locally loaded log, not only the selected period.'));
}
function downloadWorkoutsCSV() {
  downloadText(window.TrackerProtocol ? TrackerProtocol.exportCSV(allWorkouts) : TrackerDataTools.exportCSV(allWorkouts), `moji-treninzi-${todayISO()}.csv`, 'text/csv;charset=utf-8');
  backupStatus(srText('CSV je preuzet. Za potpuno vraćanje mera i nepotvrđenih upisa koristi JSON.', 'CSV downloaded. Use JSON to fully restore measurements and pending entries.'));
}
function downloadBeforeImport() {
  let raw;
  try { raw = localStorage.getItem(BEFORE_IMPORT_KEY); }
  catch (_) { backupStatus(srText('Lokalna kopija nije dostupna: pregledač je blokirao skladište.', 'Local backup is unavailable: browser storage is blocked.')); return; }
  if (!raw) { backupStatus(srText('Još nema lokalne kopije pre uvoza na ovom uređaju.', 'No pre-import backup exists on this device yet.')); return; }
  downloadText(raw + '\n', `moji-treninzi-pre-uvoza-${todayISO()}.json`, 'application/json');
}
async function restoreBackupFile(input) {
  const file = input.files && input.files[0]; input.value = '';
  if (!file) return;
  try {
    if (file.size > 10 * 1024 * 1024) throw new Error(srText('Najviše 10 MB.', 'Maximum 10 MB.'));
    const data = JSON.parse(await file.text());
    const result = TrackerDataTools.validateBackup(data);
    if (!result.valid) throw new Error(result.errors.map(e => typeof e === 'string' ? e : e.message || e.code).join('; '));
    const protocolState = data.protocolState && typeof validateMutationRestore === 'function' ? validateMutationRestore(data.protocolState) : null;
    const workouts = protocolState || typeof prepareWorkoutImports !== 'function' ? result.workouts : prepareWorkoutImports(result.workouts);
    const measurements = result.bodyLog || [];
    if (!Array.isArray(workouts) || !workouts.length && !measurements.length && !protocolState) throw new Error(srText('Kopija nema treninge niti mere.', 'Backup contains no workouts or measurements.'));
    if (!confirm(srText(`Vrati ${workouts.length} treninga i ${measurements.length} mera u lokalni dnevnik? Novije potvrđene revizije i korpa se ne spuštaju na stariju verziju iz kopije. Nepotvrđene izmene ostaju u redu. Ništa se sada ne šalje u Sheets.`, `Restore ${workouts.length} workouts and ${measurements.length} measurements locally? Newer confirmed revisions and trash are not downgraded to an older backup. Pending edits stay queued. Nothing is sent to Sheets now.`))) return;
    importBackupSnapshot();
    const covered = protocolState ? new Set([...protocolState.records, ...protocolState.entries].map(item => item.id)) : new Set();
    const toQueue = workouts.filter(item => !protocolState || !covered.has(TrackerProtocol.stableId(item)));
    const previousQueue = TrackerSync.list();
    TrackerSync.stageBatch([...toQueue.map(item => ({ item, kind: 'workout' })), ...measurements.map(item => ({ item, kind: 'body' }))]);
    try { if (protocolState) getMutationStore().importState(protocolState); }
    catch (error) { if (typeof TrackerSync.replaceEntries === 'function') TrackerSync.replaceEntries(previousQueue); throw error; }
    upsertParsedWorkouts(workouts);
    if (typeof applyMutationOverlay === 'function') applyMutationOverlay();
    const byDate = new Map(bodyLog.map(row => [row.date, row])); measurements.forEach(row => byDate.set(row.date, row)); bodyLog = [...byDate.values()];
    await saveState(); saveBodyLog(); refreshViews(); renderBodyPanel();
    backupStatus(srText('Kopija je spojena lokalno; ništa nije poslato. Novije potvrđene revizije ostaju zaštićene. Nepotvrđene izmene šalju se tek kroz Proveri / pokušaj ponovo.', 'Backup merged locally; nothing was submitted. Newer confirmed revisions remain protected. Pending changes are sent only through Check / retry.'));
  } catch (error) { backupStatus(srText('Vraćanje nije uspelo: ', 'Restore failed: ') + error.message); }
}
