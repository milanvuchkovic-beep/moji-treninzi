/* WorkoutAnalytics: pure helpers for {date, exercises:[{name, notes?, sets:[]}]}.
 * Sets use {type?, weight?, reps?, km?, seconds?}. No input is mutated.
 * Missing/invalid numbers stay null, never silently become zero. Numeric strings
 * are accepted; nonfinite, negative and boolean measurements are not.
 * Volume is kg * reps, never doubled for dumbbells or inferred from titles.
 * Unassisted pull-ups: absent/zero weight uses bodyweightOn(date). Positive
 * weight is used EXACTLY as recorded, since its convention is unknown. To add
 * load to bodyweight explicitly use addedWeight or weightConvention:'added'.
 * weightConvention:'total' preserves even explicit zero; assistance is not inferred.
 * Volume may be partial: inspect volumeSets, unknownVolumeSets, volumeComplete.
 * No estimate of 1RM or claim of overall strength improvement is produced.
 */
(function (factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.WorkoutAnalytics = api;
}(function () {
  'use strict';
  const list = value => Array.isArray(value) ? value.filter(x => x && typeof x === 'object') : [];
  const number = value => {
    if (typeof value !== 'number' && typeof value !== 'string') return null;
    if (typeof value === 'string' && !value.trim()) return null;
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  const finite = n => Number.isFinite(n) ? n : null;
  const sum = values => values.length ? finite(values.reduce((a, b) => a + b, 0)) : null;
  const average = values => values.length ? finite(values.reduce((mean, n, i) => mean + (n - mean) / (i + 1), 0)) : null;
  const difference = (a, b) => a === null || b === null ? null : finite(a - b);
  const has = (object, key) => object[key] !== undefined && object[key] !== null && object[key] !== '';
  const isWorkingSet = set => !!set && typeof set === 'object' && String(set.type || '').trim().toLowerCase() !== 'warmup';
  const isRowing = name => /rowing|rowerg|concept\s*2|vesla/i.test(String(name || ''));
  const isPull = name => !/\bassisted\b/i.test(name || '') && /^(?:(?:weighted|neutral grip|ring)\s+)?(?:pull[ -]?up|chin[ -]?up)(?:\s*\([^)]*\))?$/i.test(String(name || '').trim());
  function load(exercise, set, date, bodyweightOn) {
    const recorded = number(set.weight);
    if (!isPull(exercise.name)) return recorded;
    if (set.weightConvention === 'total') return recorded;
    const explicitAdded = has(set, 'addedWeight') || set.weightConvention === 'added';
    if (!explicitAdded && has(set, 'weight') && recorded !== 0) return recorded;
    const own = typeof bodyweightOn === 'function' ? number(bodyweightOn(date)) : null;
    if (own === null || own <= 0) return null;
    const added = explicitAdded ? number(has(set, 'addedWeight') ? set.addedWeight : set.weight) : 0;
    return added === null ? null : finite(own + added);
  }
  const entries = workout => list(workout && workout.exercises).flatMap(exercise =>
    list(exercise.sets).map(set => ({ exercise, set, date: workout.date })));

  // Internal/common strength shape: counts, totalReps, maxWeight,
  // repsAtMaxWeight (best reps AT that weight), strengthVolume and coverage.
  function summarize(rows, bodyweightOn) {
    const working = rows.filter(row => isWorkingSet(row.set));
    const reps = [], volumes = [], pairs = [];
    let unknownVolumeSets = 0, unknownRepsSets = 0;
    working.forEach(({ exercise, set, date }) => {
      const rep = number(set.reps), weight = load(exercise, set, date, bodyweightOn);
      const strength = has(set, 'reps') || has(set, 'weight') || has(set, 'addedWeight');
      if (rep !== null) reps.push(rep);
      else if (strength) unknownRepsSets++;
      if (strength) {
        const volume = rep === null || weight === null ? null : finite(rep * weight);
        if (volume === null) unknownVolumeSets++; else volumes.push(volume);
      }
      if (weight !== null && rep !== null && rep > 0) pairs.push({ weight, reps: rep });
    });
    const maxWeight = pairs.length ? pairs.reduce((max, p) => Math.max(max, p.weight), 0) : null;
    const repsAtMaxWeight = maxWeight === null ? null : pairs.filter(p => p.weight === maxWeight).reduce((max, p) => Math.max(max, p.reps), 0);
    const strengthVolume = sum(volumes);
    return { allSets: rows.length, warmupSets: rows.length - working.length, workingSets: working.length,
      totalReps: sum(reps), repsComplete: unknownRepsSets === 0, maxWeight, repsAtMaxWeight,
      strengthVolume, volumeSets: volumes.length, unknownVolumeSets,
      volumeComplete: unknownVolumeSets === 0 && (volumes.length === 0 || strengthVolume !== null) };
  }
  function restNotes(workout, exercise, set) {
    const notes = [];
    [workout, exercise, set].forEach(source => {
      if (typeof source.restNotes === 'string' && source.restNotes.trim()) notes.push(source.restNotes);
      if (typeof source.notes === 'string') source.notes.split(/[\n;]|\s*·\s*/).forEach(note => {
        if (/\brest\b|\bbreaks?\b|\bpauses?\b|odmor|pauz/i.test(note)) notes.push(note);
      });
    });
    return notes.length ? notes.map(note => note.trim().toLowerCase().replace(/\s+/g, ' ')).join(' | ') : null;
  }

  // [{exercise, setIndex (zero-based in original exercise), km, seconds, restNotes}]
  // Only explicit 500m (floating point tolerance only) with positive duration; no title/duration inference.
  function rowingIntervals(workout) {
    const intervals = [];
    list(workout && workout.exercises).filter(ex => isRowing(ex.name)).forEach(exercise => {
      (Array.isArray(exercise.sets) ? exercise.sets : []).forEach((set, setIndex) => {
        if (!set || typeof set !== 'object') return;
        const km = number(set.km), seconds = number(set.seconds);
        if (isWorkingSet(set) && km !== null && Math.abs(km * 1000 - 500) <= 0.001 && seconds > 0) {
          intervals.push({ exercise: exercise.name, setIndex, km, seconds, restNotes: restNotes(workout, exercise, set) });
        }
      });
    });
    return intervals;
  }
  // {sets, distanceKm, totalSeconds, avg500Seconds, intervalCount,
  //  avgIntervalSeconds, best500Seconds}; pace uses only fully paired sets.
  function rowingSummary(workout) {
    const rows = entries(workout).filter(row => isWorkingSet(row.set) && isRowing(row.exercise.name));
    const distances = [], durations = [], pairedDistances = [], pairedSeconds = [];
    rows.forEach(({ set }) => {
      const km = number(set.km), sec = number(set.seconds);
      if (km !== null) distances.push(km);
      if (sec !== null) durations.push(sec);
      if (km > 0 && sec > 0) { pairedDistances.push(km); pairedSeconds.push(sec); }
    });
    const distance = sum(pairedDistances), seconds = sum(pairedSeconds);
    const intervals = rowingIntervals(workout).map(interval => interval.seconds);
    return { sets: rows.length, distanceKm: sum(distances), totalSeconds: sum(durations),
      avg500Seconds: distance > 0 && seconds !== null ? finite(seconds / distance * 0.5) : null,
      intervalCount: intervals.length, avgIntervalSeconds: average(intervals),
      best500Seconds: intervals.length ? intervals.reduce((best, sec) => Math.min(best, sec), Infinity) : null };
  }
  // sessionSummary(workout, bodyweightOn?) -> common strength shape + {rowing}.
  function sessionSummary(workout, bodyweightOn) {
    return { ...summarize(entries(workout), bodyweightOn), rowing: rowingSummary(workout) };
  }
  // {comparable, reason, current:{count,avgSeconds}, previous:{count,avgSeconds},
  //  deltaSeconds}; deltaSeconds = previous-current, POSITIVE means faster.
  function rowingComparison(current, previous) {
    const a = rowingIntervals(current), b = rowingIntervals(previous);
    let reason = null;
    if (!a.length || !b.length) reason = 'missing-intervals';
    else if (a.length !== b.length) reason = 'interval-count-mismatch';
    else if (a.concat(b).some(interval => !interval.restNotes)) reason = 'missing-rest-protocol';
    else if (a.some((interval, i) => interval.restNotes !== b[i].restNotes)) reason = 'rest-protocol-mismatch';
    const now = { count: a.length, avgSeconds: average(a.map(i => i.seconds)) };
    const before = { count: b.length, avgSeconds: average(b.map(i => i.seconds)) };
    return { comparable: !reason, reason, current: now, previous: before,
      deltaSeconds: reason ? null : difference(before.avgSeconds, now.avgSeconds) };
  }
  // compareExercise(exercise|null, exercise|null, {bodyweightOn?,currentDate?,previousDate?})
  // -> {name, comparable, reason, current, previous, delta}. Exact names only.
  // Reps-at-max delta exists ONLY at the same load; volume/reps need full coverage.
  function compareExercise(current, previous, opts = {}) {
    const a = current ? summarize(entries({ date: opts.currentDate, exercises: [current] }), opts.bodyweightOn) : null;
    const b = previous ? summarize(entries({ date: opts.previousDate, exercises: [previous] }), opts.bodyweightOn) : null;
    const reason = !current || !previous ? 'missing-exercise' : current.name !== previous.name ? 'exercise-name-mismatch' : null;
    const comparable = !reason;
    return { name: current ? current.name : previous ? previous.name : null, comparable, reason, current: a, previous: b,
      delta: { maxWeight: comparable ? difference(a.maxWeight, b.maxWeight) : null,
        repsAtMaxWeight: comparable && a.maxWeight !== null && a.maxWeight === b.maxWeight ? difference(a.repsAtMaxWeight, b.repsAtMaxWeight) : null,
        totalReps: comparable && a.repsComplete && b.repsComplete ? difference(a.totalReps, b.totalReps) : null,
        strengthVolume: comparable && a.volumeComplete && b.volumeComplete ? difference(a.strengthVolume, b.strengthVolume) : null } };
  }
  function byName(workout) {
    const map = new Map();
    list(workout && workout.exercises).forEach(ex => {
      if (typeof ex.name !== 'string' || !ex.name) return;
      if (!map.has(ex.name)) map.set(ex.name, { name: ex.name, sets: [] });
      map.get(ex.name).sets.push(...list(ex.sets));
    });
    return map;
  }
  // {current:session|null, previous:session|null, exercises:[comparison], rowing}
  // Exercise deltas are descriptive; there is deliberately no overall strength flag.
  function compareWorkouts(current, previous, opts = {}) {
    const a = byName(current), b = byName(previous);
    const names = Array.from(new Set([...a.keys(), ...b.keys()]));
    return { current: current ? sessionSummary(current, opts.bodyweightOn) : null,
      previous: previous ? sessionSummary(previous, opts.bodyweightOn) : null,
      exercises: names.map(name => compareExercise(a.get(name), b.get(name), { ...opts,
        currentDate: current && current.date, previousDate: previous && previous.date })),
      rowing: rowingComparison(current, previous) };
  }
  // [{date, workoutId, title, summary}], ascending ISO dates; missing dates last.
  function exerciseHistory(workouts, name, opts = {}) {
    return list(workouts).filter(w => byName(w).has(name)).map(w => ({
      date: w.date || null, workoutId: w.id || null, title: w.title || null,
      summary: summarize(entries({ date: w.date, exercises: [byName(w).get(name)] }), opts.bodyweightOn)
    })).sort((a, b) => String(a.date || '\uffff').localeCompare(String(b.date || '\uffff')));
  }
  // muscleSummary(ALREADY-FILTERED workouts, mapMuscle(name, exercise, workout), opts?)
  // -> [{muscle, ...common strength shape}]. One group per exercise; unmapped=Other.
  // No hidden period filter or guessed muscle mapping; warmup never contributes.
  function muscleSummary(workouts, mapMuscle, opts = {}) {
    const groups = new Map();
    list(workouts).forEach(workout => entries(workout).filter(row => isWorkingSet(row.set)).forEach(row => {
      const mapped = typeof mapMuscle === 'function' ? mapMuscle(row.exercise.name, row.exercise, workout) : null;
      const group = typeof mapped === 'string' && mapped.trim() ? mapped.trim() : 'Other';
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push(row);
    }));
    return Array.from(groups, ([muscle, rows]) => ({ muscle, ...summarize(rows, opts.bodyweightOn) }));
  }
  // compareMuscles(currentPeriod, previousPeriod, mapMuscle, opts?) ->
  // [{muscle,current|null,previous|null,delta:{workingSets,totalReps,strengthVolume}}].
  // Periods are caller-filtered; absent group != measured zero.
  function compareMuscles(current, previous, mapMuscle, opts = {}) {
    const a = new Map(muscleSummary(current, mapMuscle, opts).map(g => [g.muscle, g]));
    const b = new Map(muscleSummary(previous, mapMuscle, opts).map(g => [g.muscle, g]));
    return Array.from(new Set([...a.keys(), ...b.keys()]), muscle => {
      const now = a.get(muscle) || null, before = b.get(muscle) || null;
      return { muscle, current: now, previous: before, delta: {
        workingSets: now && before ? difference(now.workingSets, before.workingSets) : null,
        totalReps: now && before && now.repsComplete && before.repsComplete ? difference(now.totalReps, before.totalReps) : null,
        strengthVolume: now && before && now.volumeComplete && before.volumeComplete ? difference(now.strengthVolume, before.strengthVolume) : null } };
    });
  }
  return Object.freeze({ isWorkingSet, sessionSummary, compareExercise, compareWorkouts,
    rowingIntervals, rowingComparison, exerciseHistory, muscleSummary, compareMuscles });
}));
