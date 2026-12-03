/* WorkoutEditor: isolated presentation and drafts only; all persistence belongs to configured callbacks.
 * Public methods: configure, open, confirmDelete, showTrash, showPending, close.
 * validateWorkout(workout) is a pure optional diagnostic: {validForSave, errors, workout}.
 * Mutation callbacks must return {pending:true,message?} or {confirmed:true,message?}.
 * onDiscard may additionally return {discarded:true,message?}; it only discards local intent.
 * onRestore may return {undone:true,message?} (or discarded:true) for a purely local delete undo.
 */
(function (root, factory) {
  'use strict';
  const api = factory(root);
  if (root) root.WorkoutEditor = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : null, function (root) {
  'use strict';
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const object = o => o !== null && typeof o === 'object' && !Array.isArray(o);
  const value = v => v == null ? '' : String(v);
  const list = a => Array.isArray(a) ? a.filter(object) : [];
  function text(sr, en) {
    let lang;
    try { lang = typeof currentLanguage !== 'undefined' ? currentLanguage : root && root.currentLanguage; }
    catch (_) { lang = root && root.currentLanguage; }
    return lang === 'sr' || lang === 'sr-Latn' ? sr : en;
  }
  // Preserve unknown JSON-like metadata, including undefined and own __proto__ keys, without aliases.
  function clone(input, seen) {
    if (!input || typeof input !== 'object') return input;
    seen = seen || new Map();
    if (seen.has(input)) throw new TypeError(text('Podaci sadrže kružnu referencu.', 'Data contains a circular reference.'));
    const out = Array.isArray(input) ? new Array(input.length) : {};
    seen.set(input, out);
    Object.keys(input).forEach(k => Object.defineProperty(out, k, { value: clone(input[k], seen), writable: true, enumerable: true, configurable: true }));
    seen.delete(input);
    return out;
  }
  function validDate(s) {
    if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s) || s.slice(0, 4) === '0000') return false;
    const d = new Date(s + 'T00:00:00Z');
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }
  function timeStamp(raw, date) {
    const s = value(raw).trim();
    if (!s) return null;
    let day = date, clock = s, offset = '';
    const iso = s.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?)(Z|[+-]\d{2}:\d{2})?$/);
    const named = s.match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4}),?\s+(\d{2}:\d{2}(?::\d{2})?)$/);
    const monthFirst = s.match(/^([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4}),?\s+(.+)$/);
    const slash = s.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{4})[, ]+([0-9:]+)$/);
    if (iso) { day = iso[1]; clock = iso[2]; offset = iso[3] || ''; }
    else if (monthFirst) {
      const months = ['january','february','march','april','may','june','july','august','september','october','november','december'];
      const token = monthFirst[1].toLowerCase();
      const month = months.findIndex(m => m === token || m.slice(0, 3) === token) + 1;
      day = monthFirst[3] + '-' + String(month).padStart(2, '0') + '-' + monthFirst[2].padStart(2, '0'); clock = monthFirst[4];
    }
    else if (named) {
      const months = ['january','february','march','april','may','june','july','august','september','october','november','december'];
      const token = named[2].toLowerCase();
      const month = months.findIndex(m => m === token || m.slice(0, 3) === token) + 1;
      day = named[3] + '-' + String(month).padStart(2, '0') + '-' + named[1].padStart(2, '0'); clock = named[4];
    } else if (slash) { day = slash[3] + '-' + slash[2].padStart(2, '0') + '-' + slash[1].padStart(2, '0'); clock = slash[4]; }
    const twelve = clock.match(/^(\d{1,2}):([0-5]\d)(?::([0-5]\d))?\s*([ap])\.?m\.?$/i);
    if (twelve) {
      if (+twelve[1] < 1 || +twelve[1] > 12) return NaN;
      const hour = +twelve[1] % 12 + (twelve[4].toLowerCase() === 'p' ? 12 : 0);
      clock = String(hour).padStart(2, '0') + ':' + twelve[2] + (twelve[3] ? ':' + twelve[3] : '');
    }
    const m = clock.match(/^(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/);
    if (!validDate(day) || !m || +m[1] > 23 || +m[2] > 59 || +(m[3] || 0) > 59) return NaN;
    if (offset && offset !== 'Z' && (+offset.slice(1, 3) > 23 || +offset.slice(4, 6) > 59)) return NaN;
    const stamp = Date.parse(day + 'T' + clock + (offset || 'Z'));
    return Number.isFinite(stamp) ? stamp : NaN;
  }
  function validateWorkout(input) {
    const errors = [];
    const error = (path, sr, en) => errors.push({ path, message: text(sr, en) });
    let w;
    try { w = clone(input); } catch (e) { return { validForSave: false, errors: [{ path: '', message: e.message }], workout: null }; }
    if (!object(w)) return { validForSave: false, errors: [{ path: '', message: text('Trening nije ispravan.', 'Invalid workout.') }], workout: null };
    if (typeof w.title !== 'string' || !w.title.trim()) error('title', 'Unesi naslov treninga.', 'Enter a workout title.');
    else w.title = w.title.trim();
    if (!validDate(w.date)) error('date', 'Unesi stvaran datum u formatu GGGG-MM-DD.', 'Enter a real calendar date in YYYY-MM-DD format.');
    ['notes', 'startTime', 'endTime'].forEach(k => { if (w[k] !== undefined && typeof w[k] !== 'string') error(k, 'Ovo polje mora biti tekst.', 'This field must be text.'); });
    const start = timeStamp(w.startTime, w.date), end = timeStamp(w.endTime, w.date);
    if (Number.isNaN(start)) error('startTime', 'Početak: koristi HH:MM ili GGGG-MM-DDTHH:MM; proveri datum i vreme.', 'Start: use HH:MM or YYYY-MM-DDTHH:MM; check the date and time.');
    if (Number.isNaN(end)) error('endTime', 'Kraj: koristi HH:MM ili GGGG-MM-DDTHH:MM; proveri datum i vreme.', 'End: use HH:MM or YYYY-MM-DDTHH:MM; check the date and time.');
    if (Number.isFinite(start) && Number.isFinite(end) && end < start) error('endTime', 'Kraj ne može biti pre početka. Za ponoć unesi i datum sledećeg dana.', 'End cannot precede start. For an overnight workout, include the next day’s date.');
    if (!Array.isArray(w.exercises) || !w.exercises.length) error('exercises', 'Dodaj bar jednu vežbu sa serijom.', 'Add at least one exercise with a set.');
    list(w.exercises).forEach((e, ei) => {
      const ep = 'exercises.' + ei;
      if (typeof e.name !== 'string' || !e.name.trim()) error(ep + '.name', 'Unesi naziv vežbe.', 'Enter an exercise name.');
      else e.name = e.name.trim();
      if (e.notes !== undefined && typeof e.notes !== 'string') error(ep + '.notes', 'Napomena mora biti tekst.', 'Notes must be text.');
      if (!Array.isArray(e.sets) || !e.sets.length) error(ep + '.sets', 'Vežba mora imati bar jednu seriju.', 'Each exercise needs at least one set.');
      (Array.isArray(e.sets) ? Array.from(e.sets) : []).forEach((s, si) => {
        const sp = ep + '.sets.' + si;
        if (!object(s)) { error(sp, 'Serija nije ispravna.', 'Invalid set.'); return; }
        ['weight', 'reps', 'km', 'seconds', 'rpe'].forEach(k => {
          if (!own(s, k) || s[k] === undefined) return;
          if (s[k] === '' || (typeof s[k] === 'string' && !s[k].trim())) { delete s[k]; return; }
          const raw = s[k], grammar = typeof raw === 'number' || (typeof raw === 'string' && /^(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(raw.trim()));
          const n = grammar ? Number(typeof raw === 'string' ? raw.trim().replace(',', '.') : raw) : NaN;
          if (!Number.isFinite(n) || n < 0 || (k === 'reps' && !Number.isSafeInteger(n)) || (k === 'rpe' && n > 10)) {
            error(sp + '.' + k, k === 'reps' ? 'Ponavljanja: unesi nenegativan ceo broj.' : k === 'rpe' ? 'RPE mora biti broj od 0 do 10.' : 'Unesi konačan nenegativan broj.', k === 'reps' ? 'Reps must be a nonnegative safe integer.' : k === 'rpe' ? 'RPE must be a number from 0 to 10.' : 'Enter a finite nonnegative number.');
          } else s[k] = n;
        });
        if (!['weight', 'reps', 'km', 'seconds'].some(k => typeof s[k] === 'number' && s[k] > 0)) error(sp, 'Serija mora imati bar jednu korisnu metriku veću od nule (kg, ponavljanja, km ili sekunde).', 'Each set needs at least one useful metric above zero (kg, reps, km or seconds).');
        ['type', 'setType', 'notes'].forEach(k => { if (s[k] !== undefined && typeof s[k] !== 'string') error(sp + '.' + k, 'Ovo polje mora biti tekst.', 'This field must be text.'); });
        if (typeof s.type === 'string') {
          s.type = s.type.trim().toLowerCase();
          if (!['', 'normal', 'warmup', 'failure', 'dropset'].includes(s.type)) error(sp + '.type', 'Tip serije: normal, warmup, failure ili dropset.', 'Set type: normal, warmup, failure or dropset.');
        }
        if (s.supersetId !== undefined && !(typeof s.supersetId === 'string' || (typeof s.supersetId === 'number' && Number.isFinite(s.supersetId)))) error(sp + '.supersetId', 'Superset oznaka nije ispravna.', 'Invalid superset ID.');
      });
    });
    if (Array.isArray(w.exercises) && Array.from(w.exercises).some(e => !object(e))) error('exercises', 'Vežba nije ispravna.', 'Invalid exercise.');
    // Reuse host backup diagnostics where available, without network, storage or lossy serialization.
    const tools = root && root.TrackerDataTools;
    if (!errors.length && tools && typeof tools.validateBackup === 'function') {
      try {
        const checked = tools.validateBackup({ version: 1, date: '1970-01-01T00:00:00.000Z', data: { workouts: [w], bodyLog: [] } });
        if (!checked.valid) error('', 'Trening ne prolazi proveru rezervne kopije: ' + (checked.errors || []).join(' '), 'Workout failed backup validation: ' + (checked.errors || []).join(' '));
      } catch (_) { error('', 'Provera treninga nije uspela. Nacrt nije poslat.', 'Workout validation failed. The draft was not submitted.'); }
    }
    return { validForSave: errors.length === 0, errors, workout: w };
  }

  let config = {}, modal, panel, body, footer, notice, heading, draft, baseline, original;
  let mode = '', busy = false, generation = 0, returnFocus, savedOverflow, promptPanel, transition, lastField, dirtyFlag = false;
  const fields = new Map();
  function configure(options) {
    if (!object(options)) throw new TypeError('WorkoutEditor.configure requires callbacks.');
    ['getWorkouts','getDeleted','getEntries','onSave','onDelete','onRestore','onDiscard','onRetry','onSettings','status'].forEach(k => {
      if (own(options, k)) {
        if (typeof options[k] !== 'function') throw new TypeError('WorkoutEditor.' + k + ' must be a function.');
        config[k] = options[k];
      }
    });
    return api;
  }
  function node(tag, className, content) {
    const el = root.document.createElement(tag);
    if (className) el.className = className;
    if (content !== undefined) el.textContent = value(content);
    return el;
  }
  function button(label, action, name, kind) {
    const el = node('button', 'we-button' + (kind ? ' we-' + kind : ''), label);
    el.type = 'button';
    if (name) el.dataset.editorAction = name;
    el.addEventListener('click', action);
    return el;
  }
  const dirty = () => mode === 'edit' && dirtyFlag;
  function setNotice(message, kind) {
    notice.textContent = value(message);
    notice.dataset.kind = kind || 'info';
    notice.hidden = !message;
  }
  function ensure() {
    if (modal) return;
    if (!root || !root.document || !root.document.body) throw new Error('WorkoutEditor requires document.body.');
    modal = node('div', 'we-overlay'); modal.id = 'workout-editor-modal'; modal.hidden = true;
    modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('aria-labelledby', 'workout-editor-heading'); modal.tabIndex = -1;
    panel = node('section', 'we-panel'); panel.tabIndex = -1;
    const header = node('header', 'we-header');
    heading = node('h2'); heading.id = 'workout-editor-heading';
    const closeButton = button('×', close, 'close'); closeButton.id = 'workout-editor-close'; closeButton.setAttribute('aria-label', text('Zatvori', 'Close'));
    header.append(heading, closeButton);
    notice = node('p', 'we-notice'); notice.id = 'workout-editor-status'; notice.setAttribute('role', 'status'); notice.setAttribute('aria-live', 'polite'); notice.hidden = true;
    body = node('div', 'we-body'); body.id = 'workout-editor-body';
    footer = node('footer', 'we-footer'); footer.id = 'workout-editor-actions';
    panel.append(header, notice, body, footer); modal.append(panel); root.document.body.append(modal);
    modal.addEventListener('click', e => { if (e.target === modal) close(); });
    // Capture is intentional: the host's older detail modal must not consume editor Escape/Tab.
    root.document.addEventListener('keydown', e => {
      if (modal.hidden) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); if (promptPanel) cancelPrompt(); else close(); }
      if (e.key === 'Tab') {
        e.stopImmediatePropagation();
        const activePanel = promptPanel || panel;
        const ns = [...activePanel.querySelectorAll('button, input, textarea, select, a[href], [tabindex]')].filter(n => !n.disabled && !n.hidden && n.tabIndex >= 0 && n.getClientRects().length);
        const first = ns[0], last = ns[ns.length - 1], active = root.document.activeElement;
        if (!first) { e.preventDefault(); activePanel.focus(); }
        else if (e.shiftKey && (active === first || !ns.includes(active))) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && (active === last || !ns.includes(active))) { e.preventDefault(); first.focus(); }
      }
    }, true);
    root.document.addEventListener('focusin', e => {
      if (!modal.hidden && !(promptPanel || panel).contains(e.target)) (promptPanel || panel).focus();
    }, true);
    root.addEventListener('beforeunload', e => { if (dirty()) { e.preventDefault(); e.returnValue = ''; } });
  }
  function focus(el) { if (el && el.isConnected) { try { el.focus({ preventScroll: true }); } catch (_) { el.focus(); } } }
  function begin(title, nextMode) {
    ensure(); generation++;
    if (modal.hidden) { returnFocus = root.document.activeElement; savedOverflow = root.document.body.style.overflow; root.document.body.style.overflow = 'hidden'; }
    modal.hidden = false; mode = nextMode; draft = original = baseline = null; dirtyFlag = false;
    body.replaceChildren(); footer.replaceChildren(); fields.clear(); setNotice(''); heading.textContent = title;
    const closeButton = root.document.getElementById('workout-editor-close');
    if (closeButton) closeButton.setAttribute('aria-label', text('Zatvori', 'Close'));
    panel.hidden = false; modal.dataset.view = nextMode; focus(panel);
    return generation;
  }
  function closeNow() {
    if (!modal || modal.hidden) return true;
    generation++; dirtyFlag = false; mode = ''; draft = original = baseline = null;
    if (promptPanel) { promptPanel.remove(); promptPanel = null; transition = null; panel.hidden = false; }
    modal.hidden = true; root.document.body.style.overflow = savedOverflow || '';
    focus(returnFocus); returnFocus = null; return true;
  }
  function cancelPrompt() {
    if (!promptPanel) return;
    promptPanel.remove(); promptPanel = null; transition = null; panel.hidden = false; focus(lastField || panel);
  }
  function allowTransition(next) {
    if (busy) { setNotice(text('Zahtev je u toku. Sačekaj rezultat; zatvaranje ne otkazuje upis.', 'A request is in progress. Wait for its result; closing would not cancel a write.')); return false; }
    if (promptPanel) return false;
    if (!dirty()) return true;
    lastField = root.document.activeElement; transition = next;
    promptPanel = node('section', 'we-panel we-draft-confirm'); promptPanel.tabIndex = -1;
    promptPanel.setAttribute('role', 'alertdialog'); promptPanel.setAttribute('aria-modal', 'true'); promptPanel.setAttribute('aria-labelledby', 'workout-editor-draft-heading');
    const h = node('h2', '', text('Odbaciti nesačuvan nacrt?', 'Discard the unsaved draft?')); h.id = 'workout-editor-draft-heading';
    const p = node('p', '', text('Izmene ovog nacrta nisu poslate. Ako nastaviš, izgubićeš ih.', 'These draft changes have not been submitted. Continuing will lose them.'));
    const actions = node('div', 'we-actions');
    const keep = button(text('Nastavi uređivanje', 'Keep editing'), cancelPrompt, 'keep-draft');
    const discard = button(text('Odbaci nacrt', 'Discard draft'), () => {
      const nextAction = transition; dirtyFlag = false; cancelPrompt();
      Promise.resolve().then(nextAction).catch(showError);
    }, 'discard-draft', 'danger');
    actions.append(keep, discard); promptPanel.append(h, p, actions); modal.append(promptPanel); panel.hidden = true; focus(keep);
    return false;
  }
  function close() { return allowTransition(close) ? closeNow() : false; }
  function showError(error) {
    if (modal && !modal.hidden) setNotice(text('Nije potvrđeno: ', 'Not confirmed: ') + value(error && error.message || error || text('Nepoznata greška.', 'Unknown error.')), 'error');
  }
  async function call(name, arg) {
    if (typeof config[name] !== 'function') throw new Error(text('Ova radnja još nije povezana sa kontrolerom.', 'This action is not connected to the controller yet.'));
    return config[name](arg);
  }
  function setBusy(active) {
    busy = active; modal.setAttribute('aria-busy', String(active));
    if (active) {
      modal.querySelectorAll('button, input, textarea, select').forEach(el => { el.dataset.wasDisabled = String(el.disabled); el.disabled = true; });
      setNotice(text('Obrada zahteva… Potvrda servera još nije primljena.', 'Processing request… Server confirmation has not been received.'));
    } else modal.querySelectorAll('[data-was-disabled]').forEach(el => { el.disabled = el.dataset.wasDisabled === 'true'; delete el.dataset.wasDisabled; });
  }
  function resultText(result) {
    let prefix;
    if (result && result.confirmed === true && result.pending !== true) prefix = text('Server je potvrdio promenu u Google Sheets.', 'The server confirmed the change in Google Sheets.');
    else if (result && result.pending === true) prefix = text('Promena je sačuvana lokalno i čeka potvrdu servera. Google Sheets još nije potvrđen.', 'The change is saved locally and awaiting server confirmation. Google Sheets is not yet confirmed.');
    else prefix = mode === 'edit' ? text('Nema potvrde servera. Proveri promene na čekanju; nacrt ostaje otvoren.', 'No server confirmation was received. Check pending changes; the draft stays open.') : text('Nema potvrde servera. Proveri promene na čekanju.', 'No server confirmation was received. Check pending changes.');
    return prefix + (result && result.message ? ' ' + value(result.message) : '');
  }
  function confirmedOrPending(result) { return object(result) && (result.pending === true || result.confirmed === true); }
  async function mutate(name, payload, after) {
    if (busy) return;
    setBusy(true);
    let result;
    try {
      result = await call(name, payload === undefined ? undefined : clone(payload));
      if (result === false) throw new Error(text('Kontroler je odbio radnju. Ništa nije potvrđeno.', 'The controller rejected this action. Nothing is confirmed.'));
      if (result && (result.ok === false || result.error) && !result.pending && !result.confirmed) throw new Error(value(result.message || result.error));
      setBusy(false);
      if (after) await after(result);
      else if (confirmedOrPending(result)) {
        const label = original && (value(original.title) + ' · ' + value(original.date));
        begin(text('Rezultat promene', 'Change result'), 'result');
        if (label) body.append(node('p', 'we-identity', label));
        body.append(node('p', 'we-muted', text('Status objavljenog CSV-a može kasniti za potvrdom servera.', 'The published CSV may lag behind the server confirmation.')));
        footer.append(button(text('Promene na čekanju', 'Pending changes'), showPending, 'pending'), button(text('Korpa', 'Trash'), showTrash, 'trash'), button(text('Zatvori', 'Close'), close, 'done', 'primary'));
        setNotice(resultText(result), result.confirmed === true && !result.pending ? 'confirmed' : 'pending');
      } else setNotice(resultText(result), 'pending');
    } catch (e) { setBusy(false); showError(e); }
    return result;
  }
  function field(parent, label, path, initial, setter, options) {
    options = options || {};
    const wrap = node('label', 'we-field' + (options.wide ? ' we-wide' : ''));
    const id = 'we-' + path.replace(/\./g, '-');
    const caption = node('span', '', label), input = node(options.multiline ? 'textarea' : 'input');
    input.id = id; input.name = path; input.dataset.editorField = path;
    if (!options.multiline) input.type = options.type || 'text';
    if (options.numeric) { input.inputMode = options.integer ? 'numeric' : 'decimal'; input.autocomplete = 'off'; }
    if (options.placeholder) input.placeholder = options.placeholder;
    if (options.required) input.setAttribute('aria-required', 'true');
    if (options.multiline) input.rows = 2;
    input.value = value(initial);
    input.addEventListener('input', () => {
      setter(input.value); dirtyFlag = true; input.removeAttribute('aria-invalid');
      const error = wrap.querySelector('.we-field-error'); if (error) error.remove();
    });
    fields.set(path, input); wrap.append(caption, input); parent.append(wrap); return input;
  }
  function actionRow() { return node('div', 'we-actions'); }
  function renderExercises(container) {
    container.replaceChildren();
    [...fields.keys()].filter(k => k.startsWith('exercises.')).forEach(k => fields.delete(k));
    list(draft.exercises).forEach((exercise, ei) => {
      const ep = 'exercises.' + ei, card = node('section', 'we-exercise'); card.dataset.exerciseIndex = String(ei);
      const titleRow = node('div', 'we-section-heading');
      const removeExercise = button(text('Ukloni vežbu', 'Remove exercise'), () => { draft.exercises.splice(ei, 1); dirtyFlag = true; renderExercises(container); focus(fields.get('exercises.' + Math.min(ei, draft.exercises.length - 1) + '.name') || container.parentNode.querySelector('[data-editor-action="add-exercise"]')); }, 'remove-exercise', 'quiet-danger');
      removeExercise.setAttribute('aria-label', text('Ukloni vežbu ', 'Remove exercise ') + (ei + 1));
      titleRow.append(node('h3', '', text('Vežba ', 'Exercise ') + (ei + 1)), removeExercise); card.append(titleRow);
      const top = node('div', 'we-grid');
      field(top, text('Naziv vežbe', 'Exercise name'), ep + '.name', exercise.name, v => { exercise.name = v; }, { required: true, wide: true });
      field(top, text('Napomene za vežbu', 'Exercise notes'), ep + '.notes', exercise.notes, v => { exercise.notes = v; }, { multiline: true, wide: true }); card.append(top);
      list(exercise.sets).forEach((set, si) => {
        const sp = ep + '.sets.' + si, setCard = node('fieldset', 'we-set'); setCard.dataset.setIndex = String(si);
        setCard.append(node('legend', '', text('Serija ', 'Set ') + (si + 1)));
        const metrics = node('div', 'we-grid we-metrics');
        [['weight', text('Težina · kg', 'Weight · kg')], ['reps', text('Ponavljanja', 'Reps')], ['km', text('Rastojanje · km', 'Distance · km')], ['seconds', text('Trajanje · sekunde', 'Duration · seconds')], ['rpe', 'RPE · 0–10']].forEach(([key, label]) => field(metrics, label, sp + '.' + key, set[key], v => { set[key] = v; }, { numeric: true, integer: key === 'reps' }));
        field(metrics, text('Tip serije', 'Set type'), sp + '.type', set.type === undefined ? set.setType : set.type, v => { set.type = v; if (own(set, 'setType')) set.setType = v; }, { placeholder: 'normal / warmup / failure / dropset' });
        field(metrics, text('Superset oznaka', 'Superset ID'), sp + '.supersetId', set.supersetId, v => { set.supersetId = v; });
        const actions = actionRow(); const removeSet = button(text('Ukloni seriju', 'Remove set'), () => { exercise.sets.splice(si, 1); dirtyFlag = true; renderExercises(container); focus(container.querySelector('[data-exercise-index="' + ei + '"] [data-editor-action="add-set"]')); }, 'remove-set', 'quiet-danger');
        removeSet.setAttribute('aria-label', text('Ukloni seriju ', 'Remove set ') + (si + 1) + text(' iz vežbe ', ' from exercise ') + (ei + 1)); actions.append(removeSet); setCard.append(metrics, actions); card.append(setCard);
      });
      const add = button(text('Dodaj seriju', 'Add set'), () => { if (!Array.isArray(exercise.sets)) exercise.sets = []; exercise.sets.push({}); dirtyFlag = true; renderExercises(container); focus(fields.get(ep + '.sets.' + (exercise.sets.length - 1) + '.reps')); }, 'add-set');
      card.append(add); container.append(card);
    });
  }
  function showValidation(result) {
    body.querySelectorAll('.we-errors, .we-field-error').forEach(el => el.remove());
    fields.forEach(el => el.removeAttribute('aria-invalid'));
    const box = node('div', 'we-errors'); box.setAttribute('role', 'alert'); box.tabIndex = -1;
    box.append(node('p', '', text('Nacrt nije poslat. Ispravi sledeće:', 'The draft was not submitted. Fix the following:')));
    const ul = node('ul'); result.errors.forEach(error => {
      const target = fields.get(error.path), li = node('li');
      if (target) {
        target.setAttribute('aria-invalid', 'true'); const detail = node('span', 'we-field-error', error.message); detail.id = target.id + '-error'; target.setAttribute('aria-describedby', detail.id); target.parentNode.append(detail);
        li.append(button(error.message, () => focus(target), 'validation-error'));
      } else li.textContent = error.message;
      ul.append(li);
    }); box.append(ul); body.prepend(box); focus(fields.get(result.errors[0].path) || box);
    setNotice(text('Provera nije prošla. Ništa nije poslato.', 'Validation failed. Nothing was submitted.'), 'error');
  }
  function identity(w) { return value(w && (w.workoutId || w.id)); }
  function sameWorkout(entry, w) { return identity(w) ? value(entry.id || entry.workoutId) === identity(w) : false; }
  function statusText(s) {
    if (typeof s === 'string') return s;
    if (!object(s)) return text('Status servera nije poznat. Lokalni nacrt nije potvrda upisa.', 'Server status is unknown. A local draft is not a write confirmation.');
    if ((s.confirmed === true || s.state === 'confirmed') && s.pending !== true) return text('Potvrđeno na serveru.', 'Server confirmed.') + (s.message ? ' ' + value(s.message) : '');
    const state = s.state || (s.pending ? 'local' : '');
    const labels = { local: text('Samo lokalno · čeka slanje/potvrdu servera.', 'Local only · awaiting submission/server confirmation.'), sent: text('Poslato · potvrda servera još nije primljena.', 'Sent · server confirmation not yet received.'), conflict: text('Konflikt · ništa se ne prepisuje automatski.', 'Conflict · nothing is overwritten automatically.'), error: text('Greška · potvrda servera nije primljena.', 'Error · server confirmation not received.') };
    return (labels[state] || text('Nema potvrde servera.', 'No server confirmation.')) + (s.message ? ' ' + value(s.message) : '');
  }
  async function open(workout) {
    ensure(); if (!allowTransition(() => open(workout))) return false;
    const token = begin(text('Uredi trening', 'Edit workout'), 'loading');
    try {
      let w = workout;
      if (!object(w)) w = list(await call('getWorkouts')).find(x => identity(x) === value(workout) || value(x.id) === value(workout));
      if (token !== generation) return false;
      if (!object(w)) throw new Error(text('Trening nije pronađen.', 'Workout not found.'));
      original = clone(w); draft = clone(w); baseline = clone(w);
      if (!Array.isArray(draft.exercises)) draft.exercises = [];
      mode = 'edit'; modal.dataset.view = 'edit';
      const form = node('form', 'we-form'); form.id = 'workout-editor-form'; form.noValidate = true;
      const grid = node('div', 'we-grid');
      field(grid, text('Naslov treninga', 'Workout title'), 'title', draft.title, v => { draft.title = v; }, { wide: true, required: true });
      field(grid, text('Datum · GGGG-MM-DD', 'Date · YYYY-MM-DD'), 'date', draft.date, v => { draft.date = v; }, { required: true, placeholder: '2026-12-03' });
      field(grid, text('Početak', 'Start time'), 'startTime', draft.startTime, v => { draft.startTime = v; }, { placeholder: '18:00 / 2026-12-03T18:00' });
      field(grid, text('Kraj', 'End time'), 'endTime', draft.endTime, v => { draft.endTime = v; }, { placeholder: '19:00 / 2026-12-03T19:00' });
      field(grid, text('Napomene za trening', 'Workout notes'), 'notes', draft.notes, v => { draft.notes = v; }, { multiline: true, wide: true });
      form.append(grid, node('p', 'we-muted', text('Prazna metrika nije nula. Decimalni zarez je podržan; ponavljanja moraju biti ceo broj. Dozvoljeni tipovi: normal, warmup, failure, dropset.', 'A blank metric is not zero. Decimal commas are supported; reps must be an integer. Allowed types: normal, warmup, failure, dropset.')));
      const exercises = node('div'); exercises.id = 'workout-editor-exercises'; form.append(exercises); renderExercises(exercises);
      form.append(button(text('Dodaj vežbu', 'Add exercise'), () => { draft.exercises.push({ name: '', sets: [{}] }); dirtyFlag = true; renderExercises(exercises); focus(fields.get('exercises.' + (draft.exercises.length - 1) + '.name')); }, 'add-exercise'));
      const save = button(text('Sačuvaj izmene', 'Save changes'), () => form.requestSubmit(), 'save', 'primary'); save.id = 'workout-editor-save';
      save.disabled = true;
      form.addEventListener('submit', e => {
        e.preventDefault(); if (busy || save.disabled) return;
        const result = validateWorkout(draft); if (!result.validForSave) { showValidation(result); return; }
        const normalized = result.workout;
        if (normalized.startTime !== baseline.startTime || normalized.endTime !== baseline.endTime) {
          const start = timeStamp(normalized.startTime, normalized.date), end = timeStamp(normalized.endTime, normalized.date);
          if (Number.isFinite(start) && Number.isFinite(end)) normalized.durationMinutes = (end - start) / 60000;
          else delete normalized.durationMinutes;
        }
        mutate('onSave', normalized);
      });
      body.append(form); footer.append(button(text('Otkaži', 'Cancel'), close, 'cancel'), button(text('Promene na čekanju', 'Pending changes'), showPending, 'pending'), save);
      setNotice(text('Nacrt je samo u ovom prozoru. Izmene nisu poslate.', 'This draft exists only in this window. Changes have not been submitted.'));
      focus(fields.get('title'));
      const [status, entries] = await Promise.all([config.status ? config.status(clone(w)) : null, config.getEntries ? config.getEntries() : []]);
      if (token !== generation || mode !== 'edit') return false;
      const blocked = list(entries).find(e => sameWorkout(e, w) && e.state !== 'confirmed');
      setNotice(statusText(status || blocked));
      save.disabled = false;
      if (blocked || status && status.state === 'conflict') {
        save.disabled = true;
        setNotice(text('Ovaj trening ima nerešenu lokalnu promenu. Otvori promene na čekanju i eksplicitno je ponovi ili odbaci; uređivač neće prepisati niti prebazirati konflikt.', 'This workout has an unresolved local change. Open pending changes and explicitly retry or discard it; the editor will not overwrite or rebase a conflict.'), blocked && blocked.state === 'conflict' ? 'error' : 'pending');
      }
      return true;
    } catch (e) { if (token === generation) { const save = root.document.getElementById('workout-editor-save'); if (save) save.disabled = true; showError(e); } return false; }
  }
  function privacyNote() { return node('p', 'we-warning', text('Korpa omogućava oporavak; ovo nije trajno brisanje radi privatnosti. Istorijske verzije ostaju javno dostupne u objavljenoj tabeli/CSV-u.', 'Trash allows recovery; this is not permanent privacy erasure. Historical versions remain publicly accessible in the published sheet/CSV.')); }
  async function confirmDelete(workout) {
    ensure(); if (!allowTransition(() => confirmDelete(workout))) return false;
    begin(text('Premesti trening u korpu?', 'Move workout to trash?'), 'delete');
    try {
      if (!object(workout)) throw new Error(text('Trening nije pronađen.', 'Workout not found.'));
      original = clone(workout);
      const named = node('p', 'we-identity'); named.id = 'workout-editor-delete-identity'; named.append(node('strong', '', value(workout.title)), node('span', '', value(workout.date))); body.append(named);
      body.append(node('p', '', text('Potvrdi premeštanje upravo ovog treninga u oporavljivu korpu. Možeš ga vratiti kada postoji sačuvan prethodni sadržaj.', 'Confirm moving this exact workout to recoverable trash. It can be restored when its previous content is available.')), privacyNote());
      footer.append(button(text('Otkaži', 'Cancel'), close, 'cancel'), button(text('Premesti u korpu', 'Move to trash'), () => mutate('onDelete', original), 'confirm-delete', 'danger'));
      focus(footer.firstElementChild); return true;
    } catch (e) { showError(e); return false; }
  }
  function stateLabel(state) { return ({ local: text('Lokalno · nepotvrđeno', 'Local · unconfirmed'), sent: text('Poslato · čeka potvrdu', 'Sent · awaiting confirmation'), confirmed: text('Potvrđeno na serveru', 'Server confirmed'), conflict: text('Konflikt · blokirano', 'Conflict · blocked'), error: text('Greška · nepotvrđeno', 'Error · unconfirmed') })[state] || text('Status nije poznat', 'Status unknown'); }
  function recordWorkout(record) { return object(record.workout) ? record.workout : object(record.before) ? record.before : object(record.entry) && object(record.entry.before) ? record.entry.before : null; }
  function recordTitle(record) { const w = recordWorkout(record); return value(w && w.title || record.title || record.id || record.workoutId || text('Trening bez naslova', 'Untitled workout')); }
  function recordDate(record) { const w = recordWorkout(record); return value(w && w.date || record.date); }
  function listHeader(record) {
    const h = node('h3', '', recordTitle(record));
    const p = node('p', 'we-muted', recordDate(record) + ' · ' + stateLabel(record.state));
    return [h, p];
  }
  async function showTrash() {
    ensure(); if (!allowTransition(showTrash)) return false;
    const token = begin(text('Korpa · oporavak treninga', 'Trash · workout recovery'), 'trash');
    body.append(privacyNote());
    footer.append(button(text('Promene na čekanju', 'Pending changes'), showPending, 'pending'), button(text('Zatvori', 'Close'), close, 'done'));
    try {
      const records = list(await call('getDeleted')); if (token !== generation) return false;
      if (!records.length) body.append(node('p', 'we-empty', text('Korpa je prazna.', 'Trash is empty.')));
      records.forEach(record => {
        const card = node('article', 'we-record'); card.dataset.deletedId = value(record.id || record.workoutId);
        card.append(...listHeader(record)); const snapshot = recordWorkout(record);
        const conflict = record.state === 'conflict' || !!(record.entry && record.entry.state === 'conflict');
        const restore = button(record.state === 'local' || record.state === 'error' ? text('Poništi lokalno brisanje / vrati', 'Undo local deletion / restore') : text('Vrati trening', 'Restore workout'), () => {
          const payload = clone(record); if (!object(payload.workout) && snapshot) payload.workout = clone(snapshot);
          mutate('onRestore', payload, async result => {
            if (result && (result.undone === true || result.discarded === true) && !result.pending && !result.confirmed) {
              await showTrash(); setNotice(text('Lokalno brisanje je poništeno. Ovo nije potvrda upisa na server.', 'The local deletion was undone. This is not confirmation of a server write.') + (result.message ? ' ' + value(result.message) : ''), 'info');
            } else if (confirmedOrPending(result)) { await showTrash(); setNotice(resultText(result), result.confirmed && !result.pending ? 'confirmed' : 'pending'); }
            else setNotice(resultText(result), 'pending');
          });
        }, 'restore');
        restore.disabled = !snapshot || conflict;
        if (!snapshot) card.append(node('p', 'we-warning', text('Prethodni sadržaj nije dostupan. Vraćanje nije moguće bez sačuvanog snimka.', 'Previous content is unavailable. Restoration needs a saved snapshot.')));
        if (conflict) card.append(node('p', 'we-warning', text('Prvo razreši konflikt u promenama na čekanju. Nema automatskog prepisivanja.', 'Resolve the conflict in pending changes first. There is no automatic overwrite.')));
        card.append(restore); body.append(card);
      });
      focus(footer.firstElementChild); return true;
    } catch (e) { if (token === generation) showError(e); return false; }
  }
  function confirmDiscard(card, entry) {
    if (card.querySelector('.we-discard-confirm')) return;
    const box = node('div', 'we-discard-confirm'); box.setAttribute('role', 'group');
    box.append(node('p', '', text('Odbaciti lokalnu promenu za „', 'Discard the local change for “') + recordTitle(entry) + text('” od ', '” dated ') + recordDate(entry) + text('? To ne briše server ni javnu istoriju. Ako je zahtev već poslat, odbacivanje ga ne otkazuje.', '? This does not erase the server or public history. If the request was already sent, discarding does not cancel it.')));
    const actions = actionRow();
    actions.append(button(text('Zadrži promenu', 'Keep change'), () => { box.remove(); focus(card.querySelector('[data-editor-action="discard"]')); }, 'keep-entry'), button(text('Odbaci lokalnu promenu', 'Discard local change'), () => mutate('onDiscard', entry, async result => {
      if (result && result.ok === false) { setNotice(value(result.message || result.error), 'error'); return; }
      await showPending(); setNotice(text('Lokalna promena je odbačena. Ovo ne potvrđuje otkazivanje već poslatog zahteva niti brisanje servera.', 'The local change was discarded. This does not confirm cancellation of an already sent request or server erasure.') + (result && result.message ? ' ' + value(result.message) : ''), 'info');
    }), 'confirm-discard', 'danger'));
    box.append(actions); card.append(box); focus(actions.firstElementChild);
  }
  async function showSettings() {
    if (!allowTransition(showSettings)) return false;
    closeNow();
    try { await call('onSettings'); return true; }
    catch (e) {
      begin(text('Podešavanja veze', 'Connection settings'), 'settings-error');
      footer.append(button(text('Zatvori', 'Close'), close, 'done'));
      showError(e); return false;
    }
  }
  async function showPending() {
    ensure(); if (!allowTransition(showPending)) return false;
    const token = begin(text('Promene na čekanju i konflikti', 'Pending changes and conflicts'), 'pending');
    body.append(node('p', 'we-warning', text('Lokalno ili „poslato” nije potvrda servera. Ponovni pokušaj koristi isti sačuvani zahtev. Konflikt se nikada automatski ne prepisuje niti prebazira; odbacivanje uklanja samo lokalnu nameru.', 'Local or “sent” is not server confirmation. Retry uses the same saved request. Conflicts are never automatically overwritten or rebased; discard removes only local intent.')));
    const retry = button(text('Ponovi bez konflikata', 'Retry non-conflicting changes'), () => mutate('onRetry', undefined, async result => { await showPending(); setNotice(resultText(result), result && result.confirmed && !result.pending ? 'confirmed' : 'pending'); }), 'retry', 'primary'); retry.disabled = true;
    footer.append(retry, button(text('Korpa', 'Trash'), showTrash, 'trash'));
    if (config.onSettings) footer.append(button(text('Podešavanja veze', 'Connection settings'), showSettings, 'settings'));
    footer.append(button(text('Zatvori', 'Close'), close, 'done'));
    try {
      const entries = list(await call('getEntries')).filter(e => e.state !== 'confirmed'); if (token !== generation) return false;
      retry.disabled = !entries.some(e => ['local', 'sent', 'error'].includes(e.state));
      if (!entries.length) body.append(node('p', 'we-empty', text('Nema lokalnih promena na čekanju. Ovo samo po sebi nije potvrda najnovijeg stanja servera.', 'No local changes are pending. This alone is not confirmation of the latest server state.')));
      entries.forEach(entry => {
        const card = node('article', 'we-record'); card.dataset.entryId = value(entry.id); card.dataset.entryState = value(entry.state);
        card.append(...listHeader(entry));
        const operationLabel = ({ upsert: text('Izmena', 'Edit'), delete: text('Brisanje u korpu', 'Move to trash'), restore: text('Vraćanje', 'Restore') })[entry.op] || value(entry.op);
        card.append(node('p', 'we-muted', operationLabel + ' · ' + text('očekivana revizija ', 'expected revision ') + value(entry.expectedRevision)));
        if (entry.currentRevision !== undefined) card.append(node('p', 'we-muted', text('Revizija servera: ', 'Server revision: ') + value(entry.currentRevision)));
        if (entry.error) card.append(node('p', 'we-warning', object(entry.error) ? value(entry.error.message || entry.error.code) : value(entry.error)));
        if (entry.state === 'conflict') card.append(node('p', 'we-warning', text('Zahtev je blokiran zbog konflikta. Nema dugmeta „prepiši”. Sačuvani prethodni sadržaj ostaje dostupan kontroleru; proveri server pre novog uređivanja.', 'This request is blocked by a conflict. There is no “overwrite” action. Its saved before snapshot remains available to the controller; check the server before editing again.')));
        if (object(entry.before)) card.append(node('details', 'we-before'));
        const details = card.querySelector('.we-before');
        if (details) { details.append(node('summary', '', text('Sačuvani prethodni sadržaj', 'Saved before snapshot')), node('p', 'we-muted', value(entry.before.title) + ' · ' + value(entry.before.date) + ' · ' + list(entry.before.exercises).length + text(' vežbi', ' exercises'))); }
        const discard = button(text('Odbaci lokalnu promenu…', 'Discard local change…'), () => confirmDiscard(card, entry), 'discard', 'quiet-danger');
        discard.disabled = !['local', 'sent', 'error', 'conflict'].includes(entry.state); card.append(discard); body.append(card);
      });
      focus(footer.querySelector('button:not(:disabled)')); return true;
    } catch (e) { if (token === generation) showError(e); return false; }
  }
  const api = Object.freeze({ configure, open, confirmDelete, showTrash, showPending, close, validateWorkout });
  return api;
});
