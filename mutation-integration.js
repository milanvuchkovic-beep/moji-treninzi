/* Existing app integration. Startup only reads; every write follows an explicit user action. */
'use strict';
let mutationStore = null;
let mutationBusy = false;
let lastPublishedSnapshot = null;
let mutationNotice = '';
const mutationCopy = value => JSON.parse(JSON.stringify(value));
function getMutationStore() {
  if (mutationStore) return mutationStore;
  if (!window.TrackerProtocol) return null;
  let storage;
  try { storage = localStorage; }
  catch (error) { storage = { getItem() { throw error; }, setItem() { throw error; } }; }
  mutationStore = TrackerProtocol.create(storage);
  window.TrackerMutations = mutationStore;
  return mutationStore;
}
function stableWorkoutId(workout) { return TrackerProtocol.stableId(workout); }
function applyMutationOverlay() {
  const store = getMutationStore();
  if (store) {
    const merged = store.overlay(allWorkouts);
    const entries = store.list(), deleted = new Set(store.deleted().map(item => item.id));
    // Legacy imports already have their own durable queue. Observed records must
    // not silently replace those drafts before they enter the protocol-2 journal.
    if (window.TrackerSync) TrackerSync.list().filter(entry => entry.kind === 'workout').forEach(pending => {
      const id = stableWorkoutId(pending.item), operation = entries.find(entry => entry.id === id);
      if (deleted.has(id) || operation && operation.state !== 'confirmed') return;
      const item = mutationCopy(pending.item); delete item.freshUntil;
      if (operation && sameMutationContent(operation.workout, item)) item.revision = operation.revision;
      const index = merged.findIndex(workout => stableWorkoutId(workout) === id);
      if (index < 0) merged.push(item); else merged[index] = item;
    });
    allWorkouts = merged.sort((a, b) => String(b.date).localeCompare(String(a.date)));
  }
}
function prepareWorkoutImports(workouts) {
  const store = getMutationStore();
  const deleted = store ? store.deleted() : [];
  return workouts.map(workout => {
    const matches = allWorkouts.filter(old => workout.workoutId ? stableWorkoutId(old) === workout.workoutId : old.date === workout.date && old.title === workout.title);
    if (matches.length > 1) throw new Error(srText('Više treninga ima isti datum i naziv. Koristi CSV izvoz sa ID-jevima ili uredi pojedinačni trening.', 'Multiple workouts have this date and title. Use an ID-preserving CSV export or edit the individual workout.'));
    const prior = matches[0];
    const id = workout.workoutId || (prior ? stableWorkoutId(prior) : stableWorkoutId(workout));
    if (deleted.some(item => item.id === id || item.workoutId === id)) throw new Error(srText('Trening je u korpi. Vrati ga iz Korpe umesto ponovnog uvoza.', 'This workout is in the trash. Restore it from Trash instead of importing it again.'));
    const result = preserveWorkoutMetadata(workout, prior);
    return { ...result, workoutId: id, revision: prior ? TrackerProtocol.revision(prior) : TrackerProtocol.revision(workout) };
  });
}
function readWorkoutImport(raw) {
  const first = String(raw || '').split(/\r?\n/, 1)[0];
  if (window.TrackerProtocol && /(?:^|,)\s*"?Workout_id"?\s*(?:,|$)/i.test(first)) {
    const columns = TrackerDataTools.parseCSV(raw).records[0].cells.length;
    const snapshot = columns === 17 ? TrackerProtocol.parseImportCSV(raw, parseHevyRaw) : TrackerProtocol.parseSnapshot(raw, parseHevyRaw);
    return { workouts: snapshot.workouts, source: snapshot.validationCsv };
  }
  return { workouts: parseHevyRaw(raw), source: raw };
}
function observeWorkoutSnapshot(snapshot) {
  const store = getMutationStore();
  if (!store) return;
  try { store.observe(snapshot); } // Persistent floors precede any acknowledgement.
  catch (error) {
    if (!store.error()) throw error;
    // Storage-denied browsers can still read public data, but cannot acknowledge,
    // edit or replace a previously cached draft whose journal is unavailable.
    return false;
  }
  lastPublishedSnapshot = snapshot;
  return true;
}
function mutationMessage(error) { return error && error.message ? error.message : String(error); }
function sameMutationContent(a, b) { return TrackerDataTools.fingerprintWorkout(a) === TrackerDataTools.fingerprintWorkout(b); }
function currentMutation(id) { return getMutationStore().list().find(entry => entry.id === id); }
function mutationStatus(workout) {
  const store = getMutationStore(); if (!store) return '';
  if (store.error()) return srText('Red izmena nije dostupan — izvezi kopiju.', 'Mutation queue is unavailable — export a backup.');
  const entry = store.list().find(item => item.id === stableWorkoutId(workout));
  if (!entry) return '';
  if (entry.state === 'confirmed') return srText('Serverski potvrđeno · revizija ', 'Server confirmed · revision ') + TrackerProtocol.revision(workout);
  if (entry.state === 'conflict') return srText('Konflikt: tabela je promenjena na drugom uređaju.', 'Conflict: the sheet changed on another device.');
  return entry.state === 'local' ? srText('Izmena je samo na ovom uređaju.', 'Edit is only on this device.') : srText('Izmena čeka potvrdu servera.', 'Edit awaits server confirmation.');
}
function renderMutationStatus() {
  const store = getMutationStore(); if (!store) return;
  const entries = store.list().filter(entry => entry.state !== 'confirmed');
  const panel = document.getElementById('mutation-panel');
  if (panel) panel.hidden = !entries.length && !store.error() && !mutationNotice;
  const conflicts = entries.filter(entry => entry.state === 'conflict').length;
  setElemText('mutation-status', (store.error() ? srText('Lokalno čuvanje revizija nije dostupno; pregled je samo za čitanje. Izvezi kopiju. ', 'Revision storage is unavailable; this view is read-only. Export a backup. ') + store.error() : '') || (mutationNotice ? mutationNotice + ' ' : entries.find(entry => entry.error) ? entries.find(entry => entry.error).error + ' ' : '') + srText(`Lokalne izmene / korpa: ${entries.length} · Konflikti: ${conflicts}. Nema automatskog slanja pri otvaranju.`, `Pending edits / trash: ${entries.length} · Conflicts: ${conflicts}. No automatic writes on startup.`));
  setElemText('mutation-review', srText('Pregled izmena', 'Review edits'));
  setElemText('mutation-retry', mutationBusy ? srText('Proveravam…', 'Checking…') : srText('Proveri / pošalji izmene', 'Check / submit edits'));
  const retry = document.getElementById('mutation-retry'); if (retry) retry.disabled = mutationBusy || !entries.some(entry => entry.state !== 'conflict') || Boolean(store.error());
  setElemText('trash-button', srText('Korpa', 'Trash') + ` (${store.deleted().length})`);
  setElemText('write-settings-button', srText('Podešavanja upisa', 'Write settings'));
  setElemText('owner-key-label', srText('Vlasnički ključ za upis', 'Owner write key'));
  setElemText('remember-owner-label', srText('Zapamti ključ na ovom uređaju (samo ako je tvoj)', 'Remember key on this device (only if it is yours)'));
  setElemText('save-owner-key', srText('Sačuvaj ključ', 'Save key'));
  setElemText('forget-owner-key', srText('Ukloni ključ', 'Forget key'));
  setElemText('check-write-protocol', srText('Proveri verziju skripte', 'Check script version'));
  setElemText('owner-key-help', srText('Pregled ostaje javan. Upis zahteva novu skriptu i vlasnički ključ iz setupTracker execution log-a. Ključ se ne izvozi. Bez opcije pamćenja važi samo u ovoj sesiji pregledača.', 'Reading remains public. Writes require the new script and the owner key from the setupTracker execution log. The key is never exported. Without Remember it lasts only for this browser session.'));
  setElemText('write-setup-guide', srText('Detaljno uputstvo', 'Detailed setup guide'));
  setElemText('sheet-append-help', srText('U tabeli otvori Extensions → Apps Script i nalepi novi Code.gs. Jednom pokreni setupTracker, sačuvaj vlasnički ključ iz Execution log-a, pa Deploy → Manage deployments → New version. Zadrži /exec adresu. Detaljno uputstvo je u repozitorijumu.', 'In the sheet open Extensions → Apps Script and paste the new Code.gs. Run setupTracker once, save the owner key from the Execution log, then Deploy → Manage deployments → New version. Keep the /exec URL. Detailed instructions are in the repository.'));
}
function openWriteSettings() {
  if (window.WorkoutEditor) WorkoutEditor.close();
  if (window.TrackerUI) TrackerUI.closeDetail();
  openHevyModal();
  const setup = document.getElementById('sheet-append-setup'); if (setup) setup.open = true;
  const input = document.getElementById('owner-write-key'); if (input) input.focus();
}
function writeSetupStatus(message) { setElemText('write-setup-status', message); }
function saveOwnerKey() {
  try {
    const url = rememberAppendUrl(false);
    if (!url) throw new Error(srText('Najpre nalepi važeću /exec adresu.', 'First paste a valid /exec URL.'));
    const input = document.getElementById('owner-write-key');
    TrackerRemote.setKey(url, input.value, document.getElementById('remember-owner-key').checked);
    input.value = '';
    writeSetupStatus(srText('Ključ je sačuvan. Nije poslat nijedan trening. Proveri verziju skripte, pa namerno pošalji izmene.', 'Key saved. No workout was submitted. Check the script version, then explicitly submit pending edits.'));
  } catch (error) { writeSetupStatus(mutationMessage(error)); }
}
function forgetOwnerKey() {
  try { TrackerRemote.forgetKey(); document.getElementById('owner-write-key').value = ''; writeSetupStatus(srText('Ključ je uklonjen sa ovog uređaja. Dnevnik i nepotvrđene izmene ostaju.', 'Key removed from this device. The log and pending edits remain.')); }
  catch (error) { writeSetupStatus(mutationMessage(error)); }
}
async function checkWriteProtocol() {
  writeSetupStatus(srText('Proveravam skriptu bez upisa…', 'Checking the script without writing…'));
  try {
    const url = rememberAppendUrl(false); if (!url) throw new Error(srText('Unesi /exec adresu.', 'Enter the /exec URL.'));
    const caps = await TrackerRemote.capabilities(url, true);
    writeSetupStatus(caps.writeConfigured ? srText('Protokol 2 je dostupan; upis je zaštićen vlasničkim ključem. Ova provera nije slala podatke niti proveravala sam ključ.', 'Protocol 2 is available; writes require the owner key. This check did not submit data or verify the key itself.') : srText('Nova skripta je dostupna, ali setupTracker još nije podešen. Upis ostaje blokiran.', 'New script is available, but setupTracker is not configured. Writes remain blocked.'));
  } catch (error) { writeSetupStatus(mutationMessage(error)); }
}
async function sendMutationEntries(entries, url) {
  if (!entries.length) return { confirmed: true };
  const store = getMutationStore();
  const operations = entries.map(entry => ({ opId: entry.opId, id: entry.id, op: entry.op, expectedRevision: entry.expectedRevision,
    ...(entry.op === 'delete' ? {} : { rows: workoutsToSheetRows([entry.workout]) }) }));
  // Capability check is mandatory. Never route destructive actions through a legacy server.
  const caps = await TrackerRemote.capabilities(url);
  if (!caps.writeConfigured || !TrackerRemote.hasKey(url)) throw new Error(srText('Podesi novu skriptu i vlasnički ključ u Podešavanjima upisa. Izmene ostaju lokalno.', 'Configure the new script and owner key in Write settings. Edits remain local.'));
  store.mark(entries.map(entry => entry.opId), 'sent'); renderMutationStatus();
  try {
    const receipt = await TrackerRemote.send(url, { kind: 'mutations', operations });
    if (!Array.isArray(receipt.results) || receipt.results.length !== operations.length || operations.some(op => !receipt.results.some(result => result.id === op.id && result.opId === op.opId))) throw new Error(srText('Potvrda ne odgovara poslatim izmenama. Lokalni podaci su zadržani.', 'Receipt does not match the submitted edits. Local data was kept.'));
    store.confirm(receipt.results);
    applyMutationOverlay(); await saveState(); refreshViews();
    return { confirmed: true, message: srText('Server je potvrdio izmenu. Drugi uređaji je vide nakon osvežavanja objavljenog CSV-a.', 'The server confirmed this change. Other devices see it when the published CSV refreshes.') };
  } catch (error) {
    store.mark(entries.map(entry => entry.opId), error.code === 'CONFLICT' ? 'conflict' : 'error', { error: mutationMessage(error), conflicts: error.receipt && error.receipt.conflicts || [] });
    renderMutationStatus(); throw error;
  }
}
async function stageWorkoutMutation(op, workout, before) {
  const store = getMutationStore();
  if (mutationBusy) throw new Error(srText('Sačekaj završetak trenutnog zahteva.', 'Wait for the current request to finish.'));
  if (store.error() || TrackerSync.error()) throw new Error(store.error() || TrackerSync.error());
  if (before && TrackerSync.find(before)) throw new Error(srText('Ovaj trening još ima nepotvrđen uvoz. Najpre proveri prethodni upis ili izvezi kopiju.', 'This workout still has an unconfirmed import. First verify that write or export a backup.'));
  const id = stableWorkoutId(workout || before);
  importBackupSnapshot(); // Failure stops the edit/delete BEFORE the journal or UI changes.
  store.stage({ opId: TrackerRemote.nonce(), id, op, expectedRevision: TrackerProtocol.revision(workout || before), workout: mutationCopy(workout || before), before: before ? mutationCopy(before) : null });
  applyMutationOverlay(); await saveState(); refreshViews();
  const url = getAppendUrl();
  if (!url || !TrackerRemote.hasKey(url)) return { pending: true, message: srText('Sačuvano samo na ovom uređaju. Za ostale uređaje podesi novu skriptu i ključ, pa izaberi „Proveri / pošalji izmene”.', 'Saved only on this device. For other devices configure the new script and key, then choose Check / submit edits.') };
  mutationBusy = true; renderMutationStatus();
  try { return await sendMutationEntries([currentMutation(id)], url); }
  catch (error) { return { pending: true, message: srText('Lokalna izmena je sačuvana. ', 'The local edit is saved. ') + mutationMessage(error) }; }
  finally { mutationBusy = false; renderMutationStatus(); }
}
async function saveEditedWorkout(workout) {
  const before = allWorkouts.find(item => stableWorkoutId(item) === stableWorkoutId(workout));
  if (!before) throw new Error(srText('Trening više nije u dnevniku. Ponovo ga otvori.', 'Workout is no longer in the log. Open it again.'));
  const checked = TrackerDataTools.validateBackup({ version: 1, date: new Date().toISOString(), data: { workouts: [workout], bodyLog: [] } });
  if (!checked.valid) throw new Error(checked.errors.map(error => typeof error === 'string' ? error : error.message).join('; '));
  return stageWorkoutMutation('upsert', workout, before);
}
async function deleteWorkout(workout) { return stageWorkoutMutation('delete', workout, workout); }
async function restoreDeletedWorkout(deleted) {
  const store = getMutationStore(), id = deleted.id || deleted.workoutId;
  const entry = currentMutation(id);
  if (entry && entry.op === 'delete' && entry.state === 'local') {
    store.discard(id); allWorkouts.push(mutationCopy(entry.before || entry.workout)); applyMutationOverlay(); await saveState(); refreshViews();
    return { undone: true, message: srText('Lokalno brisanje je poništeno; ništa nije bilo poslato serveru.', 'Local deletion undone; nothing had been submitted to the server.') };
  }
  if (entry && entry.state !== 'confirmed') throw new Error(srText('Najpre proveri ishod prethodnog brisanja. Dok je ishod nepoznat, vraćanje nije bezbedno.', 'First verify the previous deletion. Restore is unsafe while its outcome is unknown.'));
  const source = deleted.workout || entry && (entry.before || entry.workout);
  if (!source) throw new Error(srText('Nema sačuvanih serija za vraćanje. Koristi JSON kopiju.', 'No saved sets are available to restore. Use a JSON backup.'));
  const workout = { ...mutationCopy(source), workoutId: id, revision: deleted.revision };
  return stageWorkoutMutation('restore', workout, null);
}
async function discardWorkoutMutation(entry) {
  const store = getMutationStore(), current = currentMutation(entry.id);
  if (!current || current.state === 'confirmed') throw new Error(srText('Potvrđena izmena se vraća novom izmenom, ne odbacivanjem.', 'A confirmed change requires an explicit new change, not discard.'));
  const published = lastPublishedSnapshot && [...lastPublishedSnapshot.workouts, ...lastPublishedSnapshot.tombstones].find(item => (item.workoutId || item.id) === entry.id);
  const conflict = (current.conflicts || []).find(item => item.id === entry.id);
  if (current.state !== 'local' && (!published || TrackerProtocol.revision(published) < (conflict ? conflict.currentRevision : current.expectedRevision + 1))) {
    await syncGoogleSheets({ silent: true });
    throw new Error(srText('Prvo sačekaj svežu potvrdu tabele. Lokalni nacrt još nije odbačen.', 'First wait for a fresh sheet snapshot. The local draft has not been discarded.'));
  }
  store.discard(entry.id);
  if (window.TrackerSync && typeof TrackerSync.remove === 'function') TrackerSync.remove([entry.workout], 'workout');
  allWorkouts = allWorkouts.filter(workout => stableWorkoutId(workout) !== entry.id);
  if (current.state === 'local' && current.before) allWorkouts.push(mutationCopy(current.before));
  applyMutationOverlay(); await saveState(); refreshViews();
  return { discarded: true, message: srText('Lokalni nacrt je odbačen. Serverski podaci nisu menjani.', 'Local draft discarded. Server data was not changed.') };
}
async function retryMutationWrites(options = {}) {
  if (mutationBusy) return { pending: true, message: srText('Provera je već u toku.', 'A check is already in progress.') };
  mutationBusy = true; mutationNotice = ''; renderMutationStatus();
  try {
    if (options.refresh !== false) await syncGoogleSheets({ silent: true });
    const store = getMutationStore();
    if (store.error()) throw new Error(store.error());
    const pending = store.list().filter(entry => entry.state !== 'confirmed');
    const entries = pending.filter(entry => entry.state !== 'conflict');
    if (!entries.length) return pending.length ? { pending: true, message: srText('Preostali nacrti imaju konflikt. Pregledaj ih; nisu poslati.', 'The remaining drafts have conflicts. Review them; they were not submitted.') } : { confirmed: true, message: srText('Nema nepotvrđenih izmena.', 'There are no unconfirmed edits.') };
    const url = getAppendUrl();
    if (!url || !TrackerRemote.hasKey(url)) {
      mutationNotice = srText('Izmene ostaju lokalno. Otvori Podešavanja upisa i unesi novu skriptu i vlasnički ključ.', 'Edits remain local. Open Write settings and configure the new script and owner key.');
      return { pending: true, message: mutationNotice };
    }
    const result = await sendMutationEntries(entries, url);
    await syncGoogleSheets({ silent: true });
    return pending.length > entries.length ? { pending: true, message: srText('Poslate izmene su potvrđene; konfliktni nacrti su sačuvani i nisu poslati.', 'Submitted edits were confirmed; conflicting drafts were preserved and not sent.') } : result;
  } catch (error) {
    mutationNotice = mutationMessage(error);
    return { pending: true, message: mutationNotice };
  }
  finally { mutationBusy = false; renderMutationStatus(); }
}
async function postProtectedRows(url, rows, kind) {
  if (kind === 'body') return TrackerRemote.send(url, { kind: 'body', rows });
  const store = getMutationStore(); if (store.error()) throw new Error(store.error());
  const grouped = new Map();
  rows.forEach(row => {
    const id = row.workoutId || stableWorkoutId({ date: row.date, title: row.workout });
    if (!grouped.has(id)) grouped.set(id, []); grouped.get(id).push(row);
  });
  const entries = [];
  for (const [id] of grouped) {
    const workout = allWorkouts.find(item => stableWorkoutId(item) === id);
    if (!workout) throw new Error(srText('Nedostaje lokalna verzija treninga; proveri korpu i ponovi uvoz.', 'Local workout snapshot is missing; import again.'));
    let entry = currentMutation(id);
    if (entry && entry.op === 'upsert' && sameMutationContent(entry.workout, workout)) {
      if (entry.state === 'confirmed') continue;
      if (entry.state === 'conflict') throw new Error(srText('Postoji konflikt; pregledaj izmene pre ponovnog slanja.', 'There is a conflict; review edits before retrying.'));
    } else {
      if (entry && entry.state !== 'confirmed') throw new Error(srText('Trening već ima drugu nepotvrđenu izmenu.', 'This workout already has another unconfirmed edit.'));
      store.stage({ id, opId: TrackerRemote.nonce(), op: 'upsert', expectedRevision: TrackerProtocol.revision(workout), workout: mutationCopy(workout), before: entry && entry.workout || null });
      entry = currentMutation(id);
    }
    entries.push(entry);
  }
  return sendMutationEntries(entries, url);
}
function initWorkoutMutations() {
  const store = getMutationStore(); if (!store) return;
  applyMutationOverlay();
  WorkoutEditor.configure({ getWorkouts: () => allWorkouts, getDeleted: () => store.deleted(), getEntries: () => store.list(),
    onSave: saveEditedWorkout, onDelete: deleteWorkout, onRestore: restoreDeletedWorkout, onDiscard: discardWorkoutMutation,
    onRetry: retryMutationWrites, onSettings: openWriteSettings, status: mutationStatus });
  renderMutationStatus();
}

function mutationBackupData() {
  const store = getMutationStore(); if (!store) return {};
  let recovery = null;
  if (store.error()) try { recovery = localStorage.getItem(TrackerProtocol.KEY); } catch (_) { /* raw copy unavailable */ }
  return { protocolState: store.exportState(), ...(store.error() ? { mutationRecovery: recovery } : {}) };
}
function validateMutationRestore(value) {
  const validated = TrackerProtocol.validateState(value);
  const current = getMutationStore().exportState();
  let raw = JSON.stringify(current);
  const scratch = TrackerProtocol.create({ getItem: () => raw, setItem: (_key, next) => { raw = next; } });
  scratch.importState(validated); // No changes to the real store during preflight.
  return validated;
}
