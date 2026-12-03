/* TrackerUI: presentation; edit actions delegate to the protected mutation controller.
 * Uses the app's lexical globals as well as window globals. Analytics is intentionally
 * optional: these small summaries make no assumptions about WorkoutAnalytics' API.
 * Call TrackerUI.init() after inserting the documented target containers.
 */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const text = (sr, en) => (typeof currentLanguage !== 'undefined' ? currentLanguage : window.currentLanguage) === 'sr' ? sr : en;
  const data = () => { const a = typeof allWorkouts !== 'undefined' ? allWorkouts : window.allWorkouts; return Array.isArray(a) ? a.filter(w => w && typeof w === 'object') : []; };
  const arr = a => Array.isArray(a) ? a.filter(x => x && typeof x === 'object') : [];
  const exercises = w => arr(w.exercises);
  const sets = e => arr(e.sets);
  const num = n => Number.isFinite(Number(n)) ? Number(n) : 0;
  const fmt = n => num(n).toLocaleString(text('sr-Latn', 'en-GB'), { maximumFractionDigits: 1 });
  const norm = s => String(s || '').trim().toLocaleLowerCase().replace(/\s+/g, ' ');
  const warm = s => /^(warm[ -]?up|w|zagrev|zagrij)/i.test(String(s.type || s.setType || ''));
  const working = s => window.WorkoutAnalytics ? WorkoutAnalytics.isWorkingSet(s) : !warm(s);
  const meters = s => num(s.km) > 0 ? num(s.km) * 1000 : num(s.meters);
  const rowingName = e => /rowing|rowerg|concept\s*2|vesla/i.test(String(e.name || ''));
  const rowSet = (e, s) => rowingName(e) && meters(s) > 0 && num(s.seconds) > 0;
  const order = ws => ws.slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(b.startTime || '').localeCompare(String(a.startTime || '')));
  const title = w => String(w.title || text('Trening bez naslova', 'Untitled workout'));
  const date = value => {
    const s = String(value || ''); const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? s + 'T12:00:00' : s);
    return Number.isNaN(d.getTime()) ? s || '—' : d.toLocaleDateString(text('sr-Latn', 'en-GB'), { day: 'numeric', month: 'short', year: 'numeric' });
  };
  const pace = seconds => {
    if (!(seconds > 0)) return '—';
    if (typeof formatPace === 'function') return String(formatPace(seconds));
    const t = Math.round(seconds * 10); return Math.floor(t / 600) + ':' + String(Math.floor(t % 600 / 10)).padStart(2, '0') + '.' + t % 10;
  };
  function classify(w) {
    let strength = false, row = false;
    exercises(w).forEach(e => sets(e).forEach(s => {
      if (rowSet(e, s)) row = true;
      if (num(s.reps) > 0 && !rowSet(e, s)) strength = true;
    }));
    return strength && row ? 'mixed' : row ? 'rowing' : strength ? 'strength' : 'other';
  }
  const typeLabel = type => ({ strength: text('Snaga', 'Strength'), rowing: text('Veslanje', 'Rowing'), mixed: text('Mešovito', 'Mixed'), other: text('Ostalo / bez metrika', 'Other / no metrics') })[type];
  function summary(ws) {
    let volume = 0, rowMeters = 0, rowSeconds = 0, measured = 0;
    ws.forEach(w => exercises(w).forEach(e => sets(e).filter(working).forEach(s => {
      // Only explicitly recorded positive external loads. No guessed bodyweight.
      if (num(s.weight) > 0 && num(s.reps) > 0) { volume += num(s.weight) * num(s.reps); measured++; }
      if (rowSet(e, s)) { rowMeters += meters(s); rowSeconds += num(s.seconds); }
    })));
    return { volume, measured, pace: rowMeters ? rowSeconds / rowMeters * 500 : 0 };
  }
  const actions = new Map(); let nextAction = 0, initialized = false, returnFocus = null;
  const history = { source: null, query: '', type: 'all', limit: 20 };
  let favoriteNames = [];
  try { const a = JSON.parse(localStorage.getItem('tracker-favorites-v1') || '[]'); if (Array.isArray(a)) favoriteNames = [...new Set(a.filter(n => typeof n === 'string'))].slice(0, 50); } catch (_) { /* storage unavailable */ }
  function button(action, value, label, extra) {
    const id = ++nextAction; actions.set(id, { action, value });
    return '<button type="button" class="tracker-button" data-tracker-action="' + id + '"' + (extra || '') + '>' + esc(label) + '</button>';
  }
  function paint(id, content) {
    const el = $(id); if (!el) return;
    el.querySelectorAll('[data-tracker-action]').forEach(n => actions.delete(Number(n.dataset.trackerAction)));
    el.innerHTML = content;
  }
  const empty = message => '<p class="tracker-empty" role="status">' + esc(message) + '</p>';
  function periodWorkouts() {
    if (typeof getFilteredWorkouts === 'function') { try { return order(arr(getFilteredWorkouts())); } catch (_) { /* fallback below */ } }
    const all = order(data());
    if ((typeof currentFilter !== 'undefined' ? currentFilter : window.currentFilter) === 'all') return all;
    const end = new Date(); end.setHours(23, 59, 59, 999); const start = new Date(end); start.setDate(start.getDate() - 30); start.setHours(0, 0, 0, 0);
    return all.filter(w => { const d = new Date(String(w.date || '') + 'T12:00:00'); return d >= start && d <= end; });
  }
  function card(w) {
    const es = exercises(w), s = summary([w]);
    let pending = null;
    try { if (window.TrackerSync && typeof window.TrackerSync.find === 'function') pending = window.TrackerSync.find(w); } catch (_) { /* optional integration */ }
    const editStatus = typeof mutationStatus === 'function' ? mutationStatus(w) : '';
    return '<article class="tracker-card"><div class="tracker-meta">' + esc(date(w.date)) + ' · ' + esc(typeLabel(classify(w))) +
      (num(w.durationMinutes) > 0 ? ' · ' + esc(fmt(w.durationMinutes)) + ' min' : '') + '</div><h3>' + esc(title(w)) + '</h3>' +
      (editStatus || pending ? '<span class="tracker-sync">' + esc(editStatus || (pending.state === 'local' ? text('Na ovom uređaju', 'On this device') : text('Čeka potvrdu tabele', 'Awaiting Sheets confirmation'))) + '</span>' : '') +
      '<p class="tracker-muted">' + esc(es.length ? es.map(e => String(e.name || text('Vežba', 'Exercise')) + ' · ' + sets(e).length + ' ' + text('serija', 'sets')).join(' / ') : text('Nema zabeleženih vežbi.', 'No exercises recorded.')) + '</p>' +
      (s.measured ? '<p class="tracker-muted">' + esc(text('Zabeleženi radni obim: ', 'Recorded working volume: ') + fmt(s.volume) + ' kg × ' + text('pon.', 'reps')) + '</p>' : '') +
      '<div class="tracker-actions">' + button('workout', w, text('Detalji', 'Details')) + button('compare', w, text('Uporedi', 'Compare')) + '</div></article>';
  }
  function renderFocus() {
    if (!$('exercise-focus')) return;
    const names = [...new Set(data().flatMap(w => exercises(w).map(e => String(e.name || '')).filter(Boolean)))].sort((a, b) => a.localeCompare(b));
    const preferred = ['Incline Bench Press (Dumbbell)', 'Dumbbell Row', 'Pull Up', 'Rowing Machine', 'Pullover (Dumbbell)', 'Bench Press (Barbell)', ...order(data()).slice(0, 5).flatMap(w => exercises(w).map(e => e.name)), ...names];
    const chosen = [...new Set([...favoriteNames.filter(n => names.includes(n)), ...preferred.filter(n => names.includes(n) && !/warm.?up|stretch|mobility/i.test(n))])].slice(0, 6);
    paint('exercise-focus', '<h3>' + esc(text('Vežbe u fokusu', 'Exercise focus')) + '</h3><p class="tracker-muted">' + esc(text('Cela istorija. Izaberi vežbu za prethodne serije. Omiljene ostaju na ovom uređaju.', 'All-time history. Select an exercise to inspect past sets. Favorites stay on this device.')) + '</p><div class="tracker-actions">' + chosen.map(n => button('exercise', n, n + (favoriteNames.includes(n) ? text(' (omiljena)', ' (favorite)') : ''))).join('') + '</div>' + (!chosen.length ? empty(text('Vežbe će se pojaviti kada učitaš treninge.', 'Exercises will appear when workouts are loaded.')) : ''));
  }
  function renderHome() {
    const ws = periodWorkouts(), s = summary(ws);
    const metrics = [
      [text('Treninzi u periodu', 'Workouts in period'), String(ws.length)],
      [text('Poslednji u periodu', 'Latest in period'), ws.length ? date(ws[0].date) : '—'],
      [text('Radni obim · kg × pon.', 'Working volume · kg × reps'), s.measured ? fmt(s.volume) : '—'],
      [text('Sve deonice · prosek /500 m', 'All rowing pieces · average /500 m'), pace(s.pace)]
    ];
    paint('home-summary', '<div class="tracker-stats">' + metrics.map(m => '<div class="tracker-stat"><span>' + esc(m[0]) + '</span><strong>' + esc(m[1]) + '</strong></div>').join('') + '</div><p class="tracker-muted tracker-footnote">' + esc(text('Izabrani period. Obim: samo uneto opterećenje × ponavljanja, bez označenih zagrevanja i procene telesne mase. Veslanje: sve preostale deonice, prosek ponderisan rastojanjem.', 'Selected period. Volume: recorded load × reps only, excluding marked warm-ups and inferred bodyweight. Rowing: all remaining pieces, distance-weighted average.')) + '</p>');
    paint('latest-workout', '<h3>' + esc(text('Poslednji trening', 'Latest workout')) + '</h3>' + (ws.length ? card(ws[0]) : empty(data().length ? text('Nema treninga u ovom periodu. Promeni raspon datuma.', 'No workouts in this period. Change the date range.') : text('Dnevnik je prazan. Učitaj ili sinhronizuj treninge da započneš.', 'Your log is empty. Load or sync workouts to get started.'))));
    renderFocus();
  }
  function renderHistory(workouts, options) {
    const o = options || {};
    // The global date filter is authoritative, including parent calls with allWorkouts.
    history.source = typeof getFilteredWorkouts === 'function' ? periodWorkouts() : Array.isArray(workouts) ? arr(workouts) : data();
    if (o.query !== undefined) history.query = String(o.query || '');
    const requestedType = o.type !== undefined ? o.type : $('history-type') ? $('history-type').value : history.type;
    history.type = ['all', 'strength', 'rowing', 'mixed', 'other'].includes(requestedType) ? requestedType : 'all';
    history.limit = o.limit !== undefined ? Math.max(1, Math.floor(num(o.limit)) || 20) : 20;
    const q = norm(history.query);
    const found = order(history.source).filter(w => (history.type === 'all' || classify(w) === history.type) && (!q || norm([w.title, w.date, w.notes, ...exercises(w).flatMap(e => [e.name, e.notes])].join(' ')).includes(q)));
    let month = '', html = '';
    found.slice(0, history.limit).forEach(w => {
      const key = String(w.date || '').slice(0, 7);
      if (key !== month || !html) {
        month = key; const d = new Date(key + '-15T12:00:00');
        html += '<h3 class="tracker-month">' + esc(Number.isNaN(d.getTime()) ? text('Bez datuma', 'Undated') : d.toLocaleDateString(text('sr-Latn', 'en-GB'), { month: 'long', year: 'numeric' })) + '</h3>';
      }
      html += card(w);
    });
    paint('workout-feed', html || empty(data().length ? text('Nema rezultata. Izmeni pretragu ili tip treninga.', 'No matches. Change the search or workout type.') : text('Nema učitanih treninga. Sinhronizuj dnevnik ili uvezi podatke.', 'No workouts loaded. Sync your log or import data.')));
    if ($('history-count')) { $('history-count').textContent = text('Prikazano ', 'Showing ') + Math.min(history.limit, found.length) + ' / ' + found.length; $('history-count').setAttribute('aria-live', 'polite'); }
    if ($('history-load-more')) { $('history-load-more').hidden = history.limit >= found.length; $('history-load-more').disabled = history.limit >= found.length; }
    return found.length;
  }
  const loadMoreHistory = () => renderHistory(history.source || data(), { query: history.query, type: history.type, limit: history.limit + 20 });
  function setHistoryQuery(query) {
    if ($('workout-search-input')) $('workout-search-input').value = String(query || '');
    return renderHistory(history.source || data(), { query, type: $('history-type') ? $('history-type').value : history.type });
  }
  function setTable(e) {
    const ss = sets(e);
    if (!ss.length) return empty(text('Nema zabeleženih serija.', 'No sets recorded.'));
    return '<table class="tracker-sets"><caption class="tracker-sr-only">' + esc(e.name || text('Serije vežbe', 'Exercise sets')) + '</caption><thead><tr><th scope="col">' + esc(text('Serija', 'Set')) + '</th><th scope="col">' + esc(text('Zabeležene metrike', 'Recorded metrics')) + '</th></tr></thead><tbody>' + ss.map((s, i) => {
      const parts = [];
      if (s.weight !== undefined && s.weight !== null && s.weight !== '') parts.push(fmt(s.weight) + ' kg');
      if (num(s.reps) > 0) parts.push(fmt(s.reps) + ' ' + text('pon.', 'reps'));
      if (meters(s) > 0) parts.push(fmt(meters(s)) + ' m');
      if (num(s.seconds) > 0) parts.push(typeof formatDuration === 'function' ? formatDuration(num(s.seconds)) : fmt(s.seconds) + ' s');
      if (s.rpe !== undefined && s.rpe !== null && s.rpe !== '') parts.push('RPE ' + fmt(s.rpe));
      if (s.supersetId !== undefined && s.supersetId !== null && s.supersetId !== '') parts.push(text('Superset ', 'Superset ') + String(s.supersetId));
      if (rowSet(e, s)) parts.push(pace(num(s.seconds) / meters(s) * 500) + ' /500 m');
      const label = warm(s) ? text('Zagrevanje', 'Warm-up') : ({ failure: text('Do otkaza', 'Failure'), dropset: text('Opadajuća', 'Drop set'), normal: '' }[norm(s.type)] || String(s.type || ''));
      return '<tr><th scope="row">' + (i + 1) + (label ? '<span class="tracker-badge">' + esc(label) + '</span>' : '') + '</th><td>' + esc(parts.join(' · ') || '—') + (s.notes ? '<small>' + esc(s.notes) + '</small>' : '') + '</td></tr>';
    }).join('') + '</tbody></table>';
  }
  function exerciseSection(e) {
    return '<section class="tracker-exercise"><h3>' + button('exercise', String(e.name || ''), e.name || text('Vežba bez naziva', 'Unnamed exercise')) + '</h3>' + (e.notes ? '<p class="tracker-muted">' + esc(e.notes) + '</p>' : '') + setTable(e) + '</section>';
  }
  function resolveWorkout(id) { return id && typeof id === 'object' ? id : data().find(w => String(w.id) === String(id)); }
  function openDetail(heading, content) {
    const modal = $('workout-detail-modal'); if (!modal) return false;
    if (modal.hidden || modal.getAttribute('aria-hidden') !== 'false') returnFocus = document.activeElement;
    if ($('workout-detail-title')) $('workout-detail-title').textContent = heading;
    paint('workout-detail-body', content);
    modal.hidden = false; modal.setAttribute('aria-hidden', 'false'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-labelledby', 'workout-detail-title');
    modal.classList.add('tracker-dialog-open'); modal.style.display = modal.tagName === 'DIALOG' ? 'block' : 'flex';
    if (modal.tagName === 'DIALOG' && !modal.open) { if (typeof modal.showModal === 'function') modal.showModal(); else modal.setAttribute('open', ''); }
    modal.tabIndex = -1;
    const focus = modal.querySelector('[data-tracker-close], .modal-close, button[aria-label], button');
    (focus || modal).focus(); return true;
  }
  function closeDetail() {
    const modal = $('workout-detail-modal'); if (!modal) return;
    if (modal.tagName === 'DIALOG' && typeof modal.close === 'function' && modal.open) modal.close();
    modal.removeAttribute('open'); modal.hidden = true; modal.style.display = 'none'; modal.setAttribute('aria-hidden', 'true'); modal.classList.remove('tracker-dialog-open');
    if (returnFocus && returnFocus.isConnected) returnFocus.focus(); returnFocus = null;
  }
  function showWorkout(workoutId) {
    const w = resolveWorkout(workoutId);
    if (!w) return openDetail(text('Trening', 'Workout'), empty(text('Trening nije pronađen. Osveži dnevnik.', 'Workout not found. Refresh the log.')));
    const editStatus = typeof mutationStatus === 'function' ? mutationStatus(w) : '';
    return openDetail(title(w), '<p class="tracker-meta">' + esc(date(w.date) + ' · ' + typeLabel(classify(w))) + '</p>' + (editStatus ? '<p class="tracker-note">' + esc(editStatus) + '</p>' : '') + (w.notes ? '<p class="tracker-muted">' + esc(w.notes) + '</p>' : '') + '<div class="tracker-actions">' + button('compare', w, text('Uporedi sa prethodnim', 'Compare with previous')) + (window.WorkoutEditor ? button('edit', w, text('Uredi trening', 'Edit workout')) + button('delete', w, text('U korpu', 'Move to trash')) : '') + '</div>' + (exercises(w).map(exerciseSection).join('') || empty(text('Nema zabeleženih vežbi.', 'No exercises recorded.'))));
  }
  const earlier = (p, w) => String(p.date || '') < String(w.date || '') || (p.date === w.date && p.startTime && w.startTime && String(p.startTime) < String(w.startTime));
  function matchExercise(w, name) {
    const es = exercises(w).filter(e => norm(e.name) === norm(name));
    return es.length ? { name: es[0].name, notes: es.map(e => e.notes).filter(Boolean).join(' · '), sets: es.flatMap(sets) } : null;
  }
  function restSignature(w, e, intervals) {
    const present = v => v !== undefined && v !== null && v !== '';
    const restText = n => /rest|break|pause|recover|pauz|odmor|oporav/.test(norm(n));
    const global = [w.restNote, w.restSeconds, e.restNote, e.restSeconds];
    const notes = [w.notes, e.notes].map(norm);
    const globalKnown = global.some(present) || notes.some(restText);
    const eachKnown = intervals.length && intervals.every(s => present(s.restNote) || present(s.restSeconds) || restText(s.notes));
    if (!globalKnown && !eachKnown) return null;
    // Preserve missing fields and interval positions; one annotated rest cannot
    // stand in for an unrecorded rest on another interval.
    return JSON.stringify({ rest: global.map(v => present(v) ? norm(v) : null), notes,
      intervals: intervals.map(s => [present(s.restNote) ? norm(s.restNote) : null, present(s.restSeconds) ? norm(s.restSeconds) : null, norm(s.notes)]) });
  }
  function rowingComparison(w, e, p, pe) {
    // Exactly 500 m, not the old 450–550 m approximation. Missing rest is unknown.
    const actual = ex => sets(ex).filter(s => working(s) && rowSet(ex, s) && Math.abs(meters(s) - 500) < 0.01);
    const a = actual(e), b = actual(pe), ar = restSignature(w, e, a), br = restSignature(p, pe, b);
    if (!a.length || a.length !== b.length || ar === null || ar !== br) return '<p class="tracker-note">' + esc(text('Nije direktno uporedivo: potreban je isti broj stvarnih 500 m serija i isti eksplicitni podaci o odmoru. Nepoznat odmor nije jednak odmor.', 'Not directly comparable: requires matching counts of actual 500 m sets and identical explicit rest information. Unknown rest is not equal rest.')) + '</p>';
    const avg = ss => ss.reduce((sum, s) => sum + num(s.seconds), 0) / ss.length;
    const delta = avg(a) - avg(b);
    return '<p class="tracker-note">' + esc(a.length + ' × 500 m · ' + pace(avg(a)) + ' / ' + pace(avg(b)) + ' · ' + text('razlika sada − ranije: ', 'change now − previous: ') + (delta > 0 ? '+' : '') + fmt(delta) + ' s/500 m. ' + text('Samo ove serije; jednaki podaci o odmoru nisu potvrda identičnih uslova.', 'These intervals only; equal rest annotations do not guarantee identical conditions.')) + '</p>';
  }
  function compareWorkout(workoutId) {
    const w = resolveWorkout(workoutId); if (!w) return showWorkout(workoutId);
    const past = order(data().filter(p => p !== w && earlier(p, w)));
    const same = past.find(p => norm(p.title) === norm(w.title));
    let html = '<p class="tracker-note">' + esc(text('Cela istorija: prvo prethodni trening istog naslova; inače prethodna pojava svake vežbe. Ukupan obim različitih treninga se ne poredi. Isti naziv ne garantuje istu opremu ili način beleženja.', 'All-time history: uses the previous workout with the same title, otherwise each exercise’s previous occurrence. No overall volume comparison across different workouts. Matching names do not guarantee the same equipment or logging convention.')) + '</p>';
    const names = [...new Set(exercises(w).map(e => String(e.name || '')))];
    names.forEach(name => {
      const e = matchExercise(w, name);
      const p = same && matchExercise(same, name) ? same : past.find(candidate => matchExercise(candidate, name));
      const pe = p && matchExercise(p, name);
      html += '<section class="tracker-exercise"><h3>' + esc(name || text('Vežba', 'Exercise')) + '</h3>';
      if (!p) { html += empty(text('Nema ranijih serija za ovu vežbu.', 'No earlier sets for this exercise.')) + setTable(e) + '</section>'; return; }
      html += '<p class="tracker-muted">' + esc((p === same ? text('Isti naslov: ', 'Same title: ') : text('Prethodna pojava vežbe: ', 'Previous exercise occurrence: ')) + title(p)) + '</p>';
      if (rowingName(e)) html += rowingComparison(w, e, p, pe);
      else {
        html += '<p class="tracker-muted">' + esc(text('Serije su prikazane bez tvrdnje o ukupnom napretku; proveri opterećenje, ponavljanja i napomene.', 'Sets shown without an overall progress claim; check load, repetitions and notes.')) + '</p>';
        if (window.WorkoutAnalytics) {
          const comparison = WorkoutAnalytics.compareExercise(e, pe);
          const delta = comparison.delta;
          const changes = [];
          if (delta.maxWeight !== null) changes.push(text('Najveća kilaža: ', 'Max load: ') + (delta.maxWeight > 0 ? '+' : '') + fmt(delta.maxWeight) + ' kg');
          if (delta.repsAtMaxWeight !== null) changes.push(text('Ponavljanja na istoj najvećoj kilaži: ', 'Reps at the same max load: ') + (delta.repsAtMaxWeight > 0 ? '+' : '') + fmt(delta.repsAtMaxWeight));
          if (delta.strengthVolume !== null) changes.push(text('Zabeleženi radni obim: ', 'Recorded working volume: ') + (delta.strengthVolume > 0 ? '+' : '') + fmt(delta.strengthVolume) + ' kg × ' + text('pon.', 'reps'));
          if (changes.length) html += '<p class="tracker-note">' + esc(changes.join(' · ')) + '</p>';
        }
      }
      html += '<div class="tracker-pair"><div><h4>' + esc(text('Sada · ', 'Current · ') + date(w.date)) + '</h4>' + (e.notes ? '<p class="tracker-muted">' + esc(e.notes) + '</p>' : '') + setTable(e) + '</div><div><h4>' + esc(text('Ranije · ', 'Previous · ') + date(p.date)) + '</h4>' + (pe.notes ? '<p class="tracker-muted">' + esc(pe.notes) + '</p>' : '') + setTable(pe) + '</div></div></section>';
    });
    return openDetail(text('Poređenje · ', 'Comparison · ') + title(w), html + (!names.length ? empty(text('Nema vežbi za poređenje.', 'No exercises to compare.')) : ''));
  }
  function toggleFavorite(name) {
    const n = String(name || '').trim(); if (!n) return false;
    favoriteNames = favoriteNames.includes(n) ? favoriteNames.filter(x => x !== n) : [...favoriteNames, n].slice(-50);
    try { localStorage.setItem('tracker-favorites-v1', JSON.stringify(favoriteNames)); } catch (_) { /* session-only favorites */ }
    renderFocus();
    const modal = $('workout-detail-modal');
    if (modal) modal.querySelectorAll('[data-tracker-action]').forEach(el => { const a = actions.get(Number(el.dataset.trackerAction)); if (a && a.action === 'favorite' && a.value === n) { el.textContent = favoriteNames.includes(n) ? text('Ukloni iz omiljenih', 'Remove favorite') : text('Dodaj u omiljene', 'Add favorite'); el.setAttribute('aria-pressed', String(favoriteNames.includes(n))); } });
    return favoriteNames.includes(n);
  }
  function openExercise(name) {
    const n = String(name || '');
    if (typeof populateExerciseSelect === 'function') populateExerciseSelect(n);
    if (typeof renderProgressionChart === 'function') renderProgressionChart();
    const entries = order(data()).map(w => ({ w, e: matchExercise(w, n) })).filter(x => x.e);
    let html = '<p class="tracker-meta">' + esc(text('Cela istorija · nije ograničeno izabranim periodom', 'All-time history · not limited by the selected period')) + '</p><div class="tracker-actions">' + button('favorite', n, favoriteNames.includes(n) ? text('Ukloni iz omiljenih', 'Remove favorite') : text('Dodaj u omiljene', 'Add favorite'), ' aria-pressed="' + favoriteNames.includes(n) + '"') + '</div>';
    if (window.WorkoutAnalytics && entries.length) {
      const observed = WorkoutAnalytics.exerciseHistory(data(), n);
      const best = observed.filter(x => x.summary.maxWeight !== null).sort((a, b) => b.summary.maxWeight - a.summary.maxWeight || b.summary.repsAtMaxWeight - a.summary.repsAtMaxWeight)[0];
      if (best) html += '<p class="tracker-note">' + esc(text('Najveća zabeležena radna kilaža: ', 'Highest recorded working load: ') + fmt(best.summary.maxWeight) + ' kg × ' + fmt(best.summary.repsAtMaxWeight) + ' · ' + date(best.date) + '. ' + text('Nije procena 1RM; kilaža je uvezena vrednost.', 'Not an estimated 1RM; load is the imported value.')) + '</p>';
    }
    html += entries.slice(0, 2).map((x, i) => '<section class="tracker-exercise"><h3>' + esc((i ? text('Prethodno · ', 'Previous · ') : text('Poslednje · ', 'Latest · ')) + date(x.w.date)) + '</h3>' + (x.e.notes ? '<p class="tracker-muted">' + esc(x.e.notes) + '</p>' : '') + setTable(x.e) + '</section>').join('');
    html += '<h3>' + esc(text('Istorija · poslednjih 12 treninga', 'History · latest 12 workouts')) + '</h3><p class="tracker-muted">' + esc(text('Zabeležene serije, bez pretpostavke da su uslovi isti. Grafikon u analizi prati izabranu vežbu.', 'Recorded sets, without assuming matching conditions. The analysis chart follows the selected exercise.')) + '</p>';
    html += entries.length ? '<ol class="tracker-trend">' + entries.slice(0, 12).map(x => '<li>' + button('workout', x.w, date(x.w.date) + ' · ' + title(x.w)) + '<span>' + esc(sets(x.e).filter(working).length + ' ' + text('radnih serija', 'working sets')) + '</span></li>').join('') + '</ol>' : empty(text('Ova vežba još nema zabeležene serije.', 'No sets recorded for this exercise yet.'));
    return openDetail(n || text('Vežba', 'Exercise'), html);
  }
  function refresh() { renderHome(); renderHistory(data(), { query: history.query, type: history.type, limit: history.limit }); }
  function init() {
    if (!initialized) {
      initialized = true;
      document.addEventListener('click', event => {
        const target = event.target.closest && event.target.closest('[data-tracker-action]');
        if (target) {
          const a = actions.get(Number(target.dataset.trackerAction));
          if (a && (a.action === 'edit' || a.action === 'delete') && window.WorkoutEditor) {
            closeDetail();
            const result = a.action === 'edit' ? WorkoutEditor.open(a.value) : WorkoutEditor.confirmDelete(a.value);
            if (result && result.catch) result.catch(error => alert(String(error.message || error)));
          } else if (a) ({ workout: showWorkout, compare: compareWorkout, exercise: openExercise, favorite: toggleFavorite })[a.action](a.value);
        }
        const m = $('workout-detail-modal'); if (m && event.target === m && m.tagName !== 'DIALOG') closeDetail();
      });
      document.addEventListener('input', event => { if (event.target.id === 'workout-search-input') setHistoryQuery(event.target.value); });
      document.addEventListener('change', event => { if (event.target.id === 'history-type') renderHistory(history.source || data(), { query: history.query, type: event.target.value }); });
      document.addEventListener('keydown', event => {
        const m = $('workout-detail-modal'); if (!m || m.hidden || m.getAttribute('aria-hidden') !== 'false') return;
        if (event.key === 'Escape') { event.preventDefault(); closeDetail(); }
        if (event.key === 'Tab') {
          const nodes = [...m.querySelectorAll('button, [href], input, select, textarea, [tabindex]')].filter(n => !n.disabled && n.tabIndex >= 0 && !n.hidden && n.getClientRects().length);
          if (!nodes.length) { event.preventDefault(); m.focus(); return; }
          const first = nodes[0], last = nodes[nodes.length - 1];
          if (event.shiftKey && (document.activeElement === first || !nodes.includes(document.activeElement))) { event.preventDefault(); last.focus(); }
          else if (!event.shiftKey && (document.activeElement === last || !nodes.includes(document.activeElement))) { event.preventDefault(); first.focus(); }
        }
      });
    }
    history.query = $('workout-search-input') ? $('workout-search-input').value : history.query;
    history.type = $('history-type') ? $('history-type').value : history.type;
    refresh();
  }
  window.TrackerUI = { renderHome, renderHistory, loadMoreHistory, setHistoryQuery, showWorkout, compareWorkout, openExercise, closeDetail, refresh, init, toggleFavorite };
}());
