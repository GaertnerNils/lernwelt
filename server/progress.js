// Spiel-Fortschritt: Ränge (XP), Tage-Serie mit Serienschutz, Tagesfahrplan, Endbahnhöfe, Blitz-Rekorde,
// Abstellgleis und Archiv. Alles wird aus den gespeicherten Übungen berechnet – nur der Tagesfahrplan
// und die Eltern-Einstellungen pro Station (unit_state) haben eigene Tabellen.
import { db, getPublicSettings, getSetting } from './db.js';
import { subjects } from './content.js';
import { localDay, addDays, nowIso } from './util.js';
import { practiceItems } from './srs.js';
import { themeOf, cap } from '../public/js/themes.js';

// ---------------------------------------------------------------- Ränge

/** XP ab denen die Ränge gelten. Namen und Symbole kommen aus dem Thema (public/js/themes.js). */
const RANK_XP = [0, 300, 1000, 2000, 3500, 5500, 8000, 12000, 17000];
export const ranksFor = (theme) => themeOf(theme).ranks.map((r, i) => ({ min: RANK_XP[i], ...r }));

/** Worte und Ränge des Themas, das dieses Kind gewählt hat. */
export const worldOf = (childId) => themeOf(db.prepare('SELECT theme FROM children WHERE id = ?').get(childId)?.theme);
export const XP = { answer: 10, stamp: 50, exam: 100 };

export function xpOf(childId) {
  const answers = db.prepare('SELECT COALESCE(SUM(correct), 0) AS n FROM sessions WHERE child_id = ?').get(childId).n;
  const stamps = db.prepare('SELECT COUNT(*) AS n FROM daily_plans WHERE child_id = ? AND completed_at IS NOT NULL').get(childId).n;
  // Abenteuer: XP für richtige Antworten und den besiegten Drachen (siehe adventure.js)
  const adventure = db.prepare('SELECT COALESCE(SUM(xp), 0) AS n FROM adventures WHERE child_id = ?').get(childId).n;
  return answers * XP.answer + stamps * XP.stamp + examsPassed(childId) * XP.exam + adventure;
}

export function rankInfo(xp, theme) {
  const RANKS = ranksFor(theme);
  let i = 0;
  while (i + 1 < RANKS.length && xp >= RANKS[i + 1].min) i++;
  const next = RANKS[i + 1] ?? null;
  return { level: i + 1, ...RANKS[i], xp, next: next ? { name: next.name, min: next.min, train: next.train } : null };
}

export const unlockedTrains = (xp, theme) => ranksFor(theme).filter((r) => xp >= r.min).map((r) => r.train);

// ---------------------------------------------------------------- Tage-Serie (für Abzeichen und den Elternbereich) und Wochenkarte

const dayGap = (a, b) => Math.round((new Date(`${a}T12:00:00`) - new Date(`${b}T12:00:00`)) / 86400000);

/** Ein Tag zählt für die Serie, wenn an ihm so viele Sterne aus Fahrten verdient wurden (ohne Boni, Tageslimit egal). */
export const STREAK_MIN_STARS = 3;

/** Sterne einer Fahrt ohne Boni (gespeichert in ride_stars; ältere Fahrten wie sessionStars() in rewards.js). Blitzrunden und das Abstellgleis bringen keine. */
const RIDE_STARS_SQL = "COALESCE(ride_stars, CASE WHEN mode = 'blitz' OR parked = 1 THEN 0 WHEN run_today <= 1 THEN rating * 2 WHEN run_today = 2 THEN rating ELSE 1 END)";

/** Sterne aus Fahrten an einem Tag (für die Serie). */
export function rideStarsOn(childId, day = localDay()) {
  return db.prepare(`SELECT COALESCE(SUM(${RIDE_STARS_SQL}), 0) AS n FROM sessions WHERE child_id = ? AND day = ?`).get(childId, day).n;
}

// ---------------------------------------------------------------- Wochenkarte

/** Ab so vielen Tagen in einer Woche gibt es die Lootbox der Woche. */
export const WEEK_LOOTBOX_DAYS = 5;

/** Montag der Woche, in der der Tag liegt. */
export function weekStart(day = localDay()) {
  const dow = (new Date(`${day}T12:00:00`).getDay() + 6) % 7;
  return addDays(day, -dow);
}

/**
 * Bonus für den n-ten Tag auf der Wochenkarte. Die Tage müssen nicht hintereinander liegen – ein ausgelassener Tag
 * kostet nur seinen eigenen Bonus. 1. Tag nichts, 2.–4. Tag je 5 Minuten, ab dem 5. Tag je 10 Minuten, am 5. Tag eine Lootbox.
 */
export function weekBonus(n) {
  return { day: n, minutes: n >= 5 ? 10 : n >= 2 ? 5 : 0, lootbox: n === WEEK_LOOTBOX_DAYS };
}

/** Die Wochenkarte von Montag bis Sonntag: Welche Tage zählen (mindestens STREAK_MIN_STARS Sterne aus Fahrten)? */
export function weekInfo(childId, today = localDay()) {
  const start = weekStart(today);
  const counted = new Set(
    db.prepare(`SELECT day FROM sessions WHERE child_id = ? AND day BETWEEN ? AND ? GROUP BY day HAVING SUM(${RIDE_STARS_SQL}) >= ?`)
      .all(childId, start, addDays(start, 6), STREAK_MIN_STARS).map((r) => r.day)
  );
  const days = Array.from({ length: 7 }, (_, i) => {
    const iso = addDays(start, i);
    return { iso, counted: counted.has(iso), today: iso === today, future: iso > today };
  });
  const count = counted.size;
  const countedToday = counted.has(today);
  // Tage, die in dieser Woche noch dazukommen können (heute eingeschlossen, falls er noch nicht zählt)
  const open = days.filter((d) => d.future || (d.today && !d.counted)).length;
  const isSunday = days[6].today;
  return {
    start,
    days,
    count,
    countedToday,
    starsToday: rideStarsOn(childId, today),
    minStars: STREAK_MIN_STARS,
    lootboxDays: WEEK_LOOTBOX_DAYS,
    lootboxReachable: count < WEEK_LOOTBOX_DAYS && count + open >= WEEK_LOOTBOX_DAYS,
    // Was der nächste Tag auf der Karte bringt: heute, falls er noch nicht zählt, sonst morgen (sonntags beginnt morgen eine neue Karte)
    next: countedToday && isSunday ? weekBonus(1) : weekBonus(count + 1),
    nextIsNewWeek: countedToday && isSunday,
  };
}

/**
 * Tage am Stück mit mindestens STREAK_MIN_STARS Sternen aus Fahrten. Einmal pro Woche darf ein einzelner Tag fehlen,
 * ohne dass die Serie reißt (der Tag zählt dann nicht mit, rettet aber die Serie).
 */
export function streakInfo(childId) {
  const days = new Set(
    db.prepare(`SELECT day FROM sessions WHERE child_id = ? GROUP BY day HAVING SUM(${RIDE_STARS_SQL}) >= ? ORDER BY day DESC LIMIT 400`)
      .all(childId, STREAK_MIN_STARS).map((r) => r.day)
  );
  const today = localDay();
  let expected = days.has(today) ? today : addDays(today, -1);
  let n = 0;
  const shields = [];
  for (;;) {
    if (days.has(expected)) {
      n++;
      expected = addDays(expected, -1);
      continue;
    }
    const prev = addDays(expected, -1);
    const last = shields[shields.length - 1];
    if (days.has(prev) && (!last || dayGap(last, expected) >= 7)) {
      shields.push(expected);
      expected = prev;
      continue;
    }
    break;
  }
  const lastShield = n > 0 ? shields[0] ?? null : null;
  return {
    days: n,
    shieldUsedOn: lastShield,
    shieldReady: !lastShield || dayGap(today, lastShield) >= 7,
    practicedToday: days.has(today),
    starsToday: rideStarsOn(childId, today),
    minStars: STREAK_MIN_STARS,
  };
}

export const streak = (childId) => streakInfo(childId).days;

// ---------------------------------------------------------------- Abstellgleis und Archiv

/**
 * Eine Station, die an so vielen Tagen mit 3 Sternen geschafft wurde, kommt aufs Abstellgleis und bringt keine
 * Sterne mehr (0 = nie). Die Eltern können sie für ein paar Fahrten zurückholen (unit_state.extra_rides).
 */
export const retireAfter = () => getPublicSettings().retireAfter;

/**
 * Fahrten mit 3 Sternen fürs Abstellgleis: Pro Tag zählt eine – fünfmal hintereinander am selben Nachmittag zeigt
 * nur das Kurzzeitgedächtnis, fünf verschiedene Tage zeigen, dass die Station sitzt. Fahrten vor der Umstellung
 * (Einstellung retireDaysSince) zählen weiter einzeln, damit kein Stand zurückgeht. Braucht den Zeitpunkt als Parameter.
 */
const PERFECT_SQL = 'COUNT(DISTINCT CASE WHEN rating = 3 THEN (CASE WHEN finished_at < ? THEN id ELSE day END) END)';
/** Hat heute schon eine Fahrt mit 3 Sternen gezählt? Braucht Tag und Zeitpunkt als Parameter. */
const PERFECT_TODAY_SQL = 'COALESCE(MAX(rating = 3 AND day = ? AND finished_at >= ?), 0)';
const retireSince = () => getSetting('retireDaysSince') ?? '';

/** Sterne gibt es erst, wenn mindestens die Hälfte richtig war (halbe Punkte zählen mit) – mit Raten kommt man da kaum hin. */
export const ENOUGH_RIGHT_SQL = 'correct * 2 >= total';
export const enoughRight = (correct, total) => correct * 2 >= total;

/**
 * Was bringt die nächste Fahrt auf einer Station (bzw. zu einem Endbahnhof) heute, nach so vielen Fahrten mit Sternen?
 * 'full' · 'half' (2. Fahrt) · 'none' (ab der 3. Fahrt, am nächsten Tag wieder). Siehe sessionStars in rewards.js.
 */
export const nextRideStars = (starRunsToday) => (starRunsToday <= 0 ? 'full' : starRunsToday === 1 ? 'half' : 'none');

/** Wie viele Fahrten auf dieser Station (mode 'unit') bzw. zu diesem Endbahnhof (mode 'exam', unitId = Linie) heute schon Sterne bringen durften. */
export function starRunsToday(childId, mode, subjectId, unitId, day = localDay()) {
  return db
    .prepare(`SELECT COUNT(*) AS n FROM sessions WHERE child_id = ? AND day = ? AND mode = ? AND subject = ? AND unit_id = ? AND ${ENOUGH_RIGHT_SQL}`)
    .get(childId, day, mode, subjectId, unitId).n;
}

/** SQL-Bedingung: die Station der Zeile (subject, unit_id) ist für das Kind nicht archiviert. */
export const notArchivedSql = (t) =>
  `NOT EXISTS (SELECT 1 FROM unit_state us WHERE us.child_id = ${t}.child_id AND us.subject = ${t}.subject AND us.unit_id = ${t}.unit_id AND us.archived = 1)`;

export function archivedUnits(childId) {
  return new Set(
    db.prepare("SELECT subject || '/' || unit_id AS k FROM unit_state WHERE child_id = ? AND archived = 1").all(childId).map((r) => r.k)
  );
}

/**
 * Stand einer Station vor der nächsten Fahrt: Tage mit 3 Sternen (perfect), ob heute schon einer gezählt hat,
 * Abstellgleis, Extra-Fahrten, archiviert.
 */
export function stationState(childId, subjectId, unitId) {
  const since = retireSince();
  const r = db
    .prepare(
      `SELECT ${PERFECT_SQL} AS perfect, ${PERFECT_TODAY_SQL} AS perfectToday
       FROM sessions WHERE child_id = ? AND subject = ? AND unit_id = ? AND mode = 'unit'`
    )
    .get(since, localDay(), since, childId, subjectId, unitId);
  const s = db.prepare('SELECT archived, extra_rides FROM unit_state WHERE child_id = ? AND subject = ? AND unit_id = ?').get(childId, subjectId, unitId);
  const limit = retireAfter();
  const retired = limit > 0 && r.perfect >= limit;
  const extraRides = s?.extra_rides ?? 0;
  return {
    perfect: r.perfect, perfectToday: !!r.perfectToday, limit, retired, extraRides, parked: retired && extraRides === 0, archived: !!s?.archived,
  };
}

/** Eltern: Station archivieren bzw. zurückholen, oder vom Abstellgleis für `extraRides` Fahrten zurückholen. */
export function setStationState(childId, subjectId, unitId, { archived, extraRides }) {
  db.prepare('INSERT OR IGNORE INTO unit_state (child_id, subject, unit_id) VALUES (?, ?, ?)').run(childId, subjectId, unitId);
  if (archived != null) db.prepare('UPDATE unit_state SET archived = ? WHERE child_id = ? AND subject = ? AND unit_id = ?').run(archived ? 1 : 0, childId, subjectId, unitId);
  if (extraRides != null) db.prepare('UPDATE unit_state SET extra_rides = ? WHERE child_id = ? AND subject = ? AND unit_id = ?').run(extraRides, childId, subjectId, unitId);
}

/** Eine Extra-Fahrt auf einer zurückgeholten Station ist verbraucht. */
export function useExtraRide(childId, subjectId, unitId) {
  db.prepare('UPDATE unit_state SET extra_rides = extra_rides - 1 WHERE child_id = ? AND subject = ? AND unit_id = ? AND extra_rides > 0')
    .run(childId, subjectId, unitId);
}

// ---------------------------------------------------------------- Stationen und Linien

/**
 * Pro Einheit: beste Bewertung (1–3), Durchgänge (insgesamt, heute), Tage mit 3 Sternen (perfect, siehe PERFECT_SQL)
 * und der Stand von Abstellgleis und Archiv. Einheiten ohne Fahrten und ohne Eltern-Einstellung fehlen.
 */
export function unitProgress(childId) {
  const today = localDay();
  const since = retireSince();
  const rows = db
    .prepare(
      `SELECT subject, unit_id, MAX(rating) AS best, COUNT(*) AS runs, ${PERFECT_SQL} AS perfect,
              ${PERFECT_TODAY_SQL} AS perfectToday, SUM(day = ?) AS today, SUM(day = ? AND ${ENOUGH_RIGHT_SQL}) AS starRuns,
              ROUND(AVG(correct * 100.0 / total)) AS avg, MAX(finished_at) AS last
       FROM sessions WHERE child_id = ? AND mode = 'unit' GROUP BY subject, unit_id`
    )
    .all(since, today, since, today, today, childId);
  const states = db.prepare('SELECT subject, unit_id, archived, extra_rides FROM unit_state WHERE child_id = ?').all(childId);
  const out = {};
  const entry = (sid, uid) =>
    ((out[sid] ??= {})[uid] ??= { best: 0, runs: 0, perfect: 0, perfectToday: false, today: 0, nextStars: 'full', avg: null, last: null });
  for (const r of rows) {
    Object.assign(entry(r.subject, r.unit_id), {
      best: r.best, runs: r.runs, perfect: r.perfect, perfectToday: !!r.perfectToday, today: r.today, avg: r.avg, last: r.last,
      // Was die nächste Fahrt hier heute bringt – die Karte und die Station zeigen es vorher an
      nextStars: nextRideStars(r.starRuns),
    });
  }
  const stateOf = new Map(states.map((s) => [`${s.subject}/${s.unit_id}`, s]));
  for (const s of states) entry(s.subject, s.unit_id);
  const limit = retireAfter();
  for (const [sid, units] of Object.entries(out)) {
    for (const [uid, p] of Object.entries(units)) {
      const s = stateOf.get(`${sid}/${uid}`);
      p.archived = !!s?.archived;
      p.extraRides = s?.extra_rides ?? 0;
      p.retired = limit > 0 && p.perfect >= limit;
      p.parked = p.retired && p.extraRides === 0;
    }
  }
  return out;
}

/**
 * Wohin als Nächstes? Eine Station, die heute noch nicht gefahren wurde – am liebsten eine ohne 3 Sterne.
 * Gesucht wird erst weiter hinten auf derselben Linie, dann ab deren Anfang, dann auf den anderen Linien des Fachs
 * und zuletzt in den anderen Fächern. Archivierte Stationen und das Abstellgleis zählen nicht.
 */
export function nextStation(childId, subjectId, fromUnitId = null) {
  const subject = subjects.get(subjectId);
  if (!subject) return null;
  const progress = unitProgress(childId);
  const usable = (sid, units) =>
    units.filter((u) => u.id !== fromUnitId || sid !== subjectId).filter((u) => {
      const p = progress[sid]?.[u.id];
      return !p?.archived && !p?.parked && !p?.today;
    });
  const pick = (sid, units) => {
    const open = usable(sid, units);
    const u = open.find((x) => (progress[sid]?.[x.id]?.best ?? 0) < 3) ?? open[0];
    return u ? { subject: sid, subjectName: subjects.get(sid).meta.name, unit: u.id, title: u.title, icon: u.icon ?? '•' } : null;
  };

  const all = [...subject.units.values()];
  const from = subject.units.get(fromUnitId);
  const fromLine = from ? from.line ?? 'main' : null;
  const sameLine = all.filter((u) => (u.line ?? 'main') === fromLine);
  const i = sameLine.indexOf(from);
  const order = [...sameLine.slice(i + 1), ...sameLine.slice(0, Math.max(i, 0)), ...all.filter((u) => (u.line ?? 'main') !== fromLine)];
  const hit = pick(subjectId, order);
  if (hit) return hit;
  for (const meta of orderedSubjects()) {
    const other = meta.id !== subjectId && pick(meta.id, [...subjects.get(meta.id).units.values()]);
    if (other) return other;
  }
  return null;
}

/** Eine Endbahnhof-Prüfung gilt ab 80 % als bestanden. */
export const PASSED_SQL = 'correct * 5 >= total * 4';

export function examsPassed(childId) {
  return db
    .prepare(`SELECT COUNT(DISTINCT subject || '/' || unit_id) AS n FROM sessions WHERE child_id = ? AND mode = 'exam' AND ${PASSED_SQL}`)
    .get(childId).n;
}

export function lineUnits(subjectId, lineId) {
  return [...(subjects.get(subjectId)?.units.values() ?? [])].filter((u) => (u.line ?? 'main') === lineId);
}

/** Pro Fach und Linie: ist der Endbahnhof freigeschaltet (alle Stationen mind. 2 Sterne), bestanden, Bestwert? */
export function lineStatus(childId) {
  const progress = unitProgress(childId);
  const exams = db
    .prepare(
      `SELECT subject, unit_id AS line, MAX(ROUND(correct * 100.0 / total)) AS best, MAX(${PASSED_SQL}) AS passed,
              SUM(day = ? AND ${ENOUGH_RIGHT_SQL}) AS starRuns
       FROM sessions WHERE child_id = ? AND mode = 'exam' GROUP BY subject, unit_id`
    )
    .all(localDay(), childId);
  const out = {};
  for (const [sid, { meta }] of subjects) {
    out[sid] = {};
    for (const line of meta.lines ?? [{ id: 'main' }]) {
      const units = lineUnits(sid, line.id).filter((u) => !progress[sid]?.[u.id]?.archived);
      if (!units.length) continue;
      const e = exams.find((x) => x.subject === sid && x.line === line.id);
      out[sid][line.id] = {
        unlocked: units.every((u) => (progress[sid]?.[u.id]?.best ?? 0) >= 2),
        passed: !!e?.passed,
        best: e?.best ?? null,
        nextStars: nextRideStars(e?.starRuns ?? 0),
      };
    }
    // Frühere Linien (nach einer Neuaufteilung): nur, wenn der Endbahnhof dort schon bestanden war
    for (const line of meta.formerLines ?? []) {
      const e = exams.find((x) => x.subject === sid && x.line === line.id);
      if (e?.passed) out[sid][line.id] = { unlocked: false, passed: true, best: e.best, former: true };
    }
  }
  return out;
}

// ---------------------------------------------------------------- Blitzrunde

export function blitzTopics(subjectId) {
  return subjects.get(subjectId)?.meta.blitz ?? [];
}

export function blitzRecords(childId, subjectId, topicId) {
  const q = `SELECT correct AS score, total, day FROM sessions WHERE child_id = ? AND mode = 'blitz' AND subject = ? AND unit_id = ?`;
  const runs = db.prepare(`${q} ORDER BY finished_at DESC LIMIT 12`).all(childId, subjectId, topicId).reverse();
  const best = db.prepare(`SELECT COALESCE(MAX(correct), 0) AS b FROM sessions WHERE child_id = ? AND mode = 'blitz' AND subject = ? AND unit_id = ?`)
    .get(childId, subjectId, topicId).b;
  const family = db
    .prepare(
      `SELECT c.id, c.name, c.avatar, c.skin, c.adult, MAX(s.correct) AS best
       FROM sessions s JOIN children c ON c.id = s.child_id
       WHERE s.mode = 'blitz' AND s.subject = ? AND s.unit_id = ?
       GROUP BY c.id ORDER BY best DESC`
    )
    .all(subjectId, topicId);
  return { best, runs, family };
}

export function blitzBests(childId) {
  const rows = db
    .prepare("SELECT subject, unit_id, MAX(correct) AS best FROM sessions WHERE child_id = ? AND mode = 'blitz' GROUP BY subject, unit_id")
    .all(childId);
  return Object.fromEntries(rows.map((r) => [`${r.subject}/${r.unit_id}`, r.best]));
}

// ---------------------------------------------------------------- Tagesfahrplan

function seeded(seed) {
  let s = (Math.abs(seed) % 2147483646) + 1;
  return () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
}

const orderedSubjects = () => [...subjects.values()].sort((a, b) => (a.meta.order ?? 0) - (b.meta.order ?? 0)).map((s) => s.meta);

function createMissions(childId, day) {
  const archived = archivedUnits(childId);
  const open = (sid) => [...(subjects.get(sid)?.units.keys() ?? [])].filter((uid) => !archived.has(`${sid}/${uid}`));
  // Fächer, in denen alles archiviert ist, kommen im Fahrplan nicht vor.
  const list = orderedSubjects().filter((m) => open(m.id).length);
  if (!list.length) return [];
  const dayNum = Math.round(Date.parse(`${day}T12:00:00Z`) / 86400000);
  const rnd = seeded(dayNum * 31 + childId * 7);
  const first = list[(dayNum + childId) % list.length];
  const second = list[(dayNum + childId + 1) % list.length];

  const played = new Set(
    db.prepare("SELECT DISTINCT subject || '/' || unit_id AS k FROM sessions WHERE child_id = ? AND mode = 'unit'").all(childId).map((r) => r.k)
  );
  const hasNew = list.some((m) => open(m.id).some((uid) => !played.has(`${m.id}/${uid}`)));
  const hasReview = !!db
    .prepare(`SELECT 1 FROM item_stats WHERE child_id = ? AND wrong > 0 AND box < 3 AND ${notArchivedSql('item_stats')} LIMIT 1`)
    .get(childId);
  // Fällige Wiederholung: im Fach mit den meisten fälligen Aufgaben
  const dueBy = {};
  for (const it of practiceItems(childId, 'due')) dueBy[it.subject] = (dueBy[it.subject] ?? 0) + 1;
  const dueSubject = Object.entries(dueBy).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const hasBlitz = list.some((m) => m.blitz?.length);

  const pool = [{ type: 'perfect' }, { type: 'combo' }];
  if (hasReview) pool.push({ type: 'review' });
  if (hasNew) pool.push({ type: 'new' });
  if (hasBlitz) pool.push({ type: 'blitz' });
  if (second.id !== first.id) pool.push({ type: 'subject', subject: second.id });
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  // Wiederholen hält das Gelernte frisch – ist etwas fällig, steht es immer im Fahrplan.
  const due = dueSubject ? [{ type: 'due', subject: dueSubject }] : [];
  return [{ type: 'subject', subject: first.id }, ...due, ...pool].slice(0, 3);
}

function describe(m, W) {
  switch (m.type) {
    case 'subject': {
      const meta = subjects.get(m.subject)?.meta;
      return { icon: meta?.icon ?? '🚉', label: `${cap(W.station.ein('nom'))} in ${meta?.name ?? m.subject}` };
    }
    case 'review': return { icon: '🔧', label: 'Ein Fehler-Training' };
    case 'due': return { icon: '🔁', label: 'Die Wiederholung von heute' };
    case 'new': return { icon: '🆕', label: `${cap(W.station.ein('nom'))}, bei ${W.station.pron === 'die' ? 'der' : 'dem'} du noch nie warst` };
    case 'perfect': return { icon: '⭐', label: `Hol 3 Sterne bei ${W.ride.ein('dat')}` };
    case 'blitz': return { icon: '⚡', label: 'Eine Blitzrunde' };
    case 'combo': return { icon: '🔥', label: '5 richtige Antworten hintereinander' };
    default: return { icon: '🚉', label: m.type };
  }
}

function missionDone(childId, day, m) {
  const has = (where, ...args) => !!db.prepare(`SELECT 1 FROM sessions WHERE child_id = ? AND day = ? AND ${where} LIMIT 1`).get(childId, day, ...args);
  switch (m.type) {
    case 'subject': return has("subject = ? AND mode IN ('unit', 'exam')", m.subject);
    case 'review': return has("mode = 'review'");
    // Auch erledigt, wenn heute nichts mehr fällig ist (z. B. weil die Aufgaben schon auf den Stationen dran waren)
    case 'due': return has("mode = 'due'") || !practiceItems(childId, 'due', null, 20).length;
    case 'perfect': return has("mode IN ('unit', 'review', 'due', 'exam') AND rating = 3");
    case 'blitz': return has("mode = 'blitz'");
    case 'combo': return has('best_combo >= 5');
    case 'new':
      return has(
        `mode = 'unit' AND NOT EXISTS (SELECT 1 FROM sessions p WHERE p.child_id = sessions.child_id AND p.mode = 'unit'
           AND p.subject = sessions.subject AND p.unit_id = sessions.unit_id AND p.day < sessions.day)`
      );
    default: return false;
  }
}

/** Holt (oder erstellt) den heutigen Fahrplan. Sind alle drei Aufgaben erledigt, gibt es einen Stempel. */
export function dailyPlan(childId) {
  const day = localDay();
  let row = db.prepare('SELECT * FROM daily_plans WHERE child_id = ? AND day = ?').get(childId, day);
  if (!row) {
    db.prepare('INSERT OR IGNORE INTO daily_plans (child_id, day, missions) VALUES (?, ?, ?)')
      .run(childId, day, JSON.stringify(createMissions(childId, day)));
    row = db.prepare('SELECT * FROM daily_plans WHERE child_id = ? AND day = ?').get(childId, day);
  }
  const missions = JSON.parse(row.missions).map((m) => ({ ...m, ...describe(m, worldOf(childId)), done: missionDone(childId, day, m) }));
  const done = missions.length > 0 && missions.every((m) => m.done);
  let justCompleted = false;
  if (done && !row.completed_at) {
    db.prepare('UPDATE daily_plans SET completed_at = ? WHERE child_id = ? AND day = ?').run(nowIso(), childId, day);
    justCompleted = true;
  }
  return { day, missions, done, justCompleted, stamps: stampCount(childId) };
}

export function stampCount(childId) {
  return db.prepare('SELECT COUNT(*) AS n FROM daily_plans WHERE child_id = ? AND completed_at IS NOT NULL').get(childId).n;
}

/** Stempel der letzten Wochen fürs Stempelheft. */
export function stampDays(childId, limit = 60) {
  return db
    .prepare('SELECT day FROM daily_plans WHERE child_id = ? AND completed_at IS NOT NULL ORDER BY day DESC LIMIT ?')
    .all(childId, limit)
    .map((r) => r.day);
}
