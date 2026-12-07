// Höhlen-Abenteuer: von Raum zu Raum durch eine Höhle, mit Runden-Kämpfen. Wer angreift oder abwehrt, beantwortet
// eine Frage aus den Fächern, die das Kind selbst als „Ausrüstung“ mitgenommen hat.
//
// Regeln, die aus „Weniger Druck“ (README) folgen:
// - Kein Verlieren: Bei 0 Herzen ist das Kind erschöpft und wacht im Lager auf. Alle Beute bleibt.
// - Aussteigen geht immer: Der Spielstand liegt in der Datenbank, das Abenteuer wartet. Beenden behält die Beute.
// - Abwehren ist ein Angebot: Das Kind kann auch ausweichen (Glück) oder den Treffer einfach einstecken.
// - Eine richtige Antwort trifft immer, eine falsche verfehlt nur – sie schadet dem Kind nie selbst.
// - Keine Sterne: Beute sind Kristalle, Tränke, Herzen, XP und das Monsterbuch. Nur wer den Drachen besiegt,
//   bekommt einmal pro Woche eine echte Lootbox (Medienzeit).
// - Gefragt wird vor allem, was das Kind schon geübt hat (Box 1–4, fällige zuerst). Wie in der Blitzrunde
//   darf eine Antwort hier eine Box nur senken, nicht heben.
import { db } from './db.js';
import { subjects } from './content.js';
import { unitCandidates, vocabQuestion, exerciseQuestion, checkAnswer, isSkip } from './session.js';
import { archivedUnits, weekStart } from './progress.js';
import { recordAnswer } from './srs.js';
import { grantLootbox } from './lootbox.js';
import { shuffle, pick, randomId, nowIso, localDay } from './util.js';

const fail = (status, message) => Object.assign(new Error(message), { status });
const rnd = (min, max) => min + Math.floor(Math.random() * (max - min + 1));

// ---------------------------------------------------------------- Spielwerte

export const LENGTHS = { kurz: 4, mittel: 6, lang: 8 };
const START_HP = 10;
const MAX_HP_CAP = 16;
const MAX_POTIONS = 3;
const POTION_HEAL = 4;
const CAMP_HEAL = 5;
const XP_RIGHT = 10;
const XP_BOSS = 50;

/** Eigene Monster (keine aus bekannten Spielen). tier: ab wie tief sie vorkommen. */
export const ENEMIES = [
  { id: 'flatterer', name: 'Höhlenflatterer', der: 'Der', icon: '🦇', hp: 4, dmg: [1, 1], tier: 1 },
  { id: 'pilzling', name: 'Giftpilzling', der: 'Der', icon: '🍄', hp: 5, dmg: [1, 2], tier: 1 },
  { id: 'spinne', name: 'Kellerspinne', der: 'Die', icon: '🕷️', hp: 6, dmg: [1, 2], tier: 2 },
  { id: 'skorpion', name: 'Felsskorpion', der: 'Der', icon: '🦂', hp: 7, dmg: [2, 2], tier: 2 },
  { id: 'geist', name: 'Nebelgeist', der: 'Der', icon: '👻', hp: 8, dmg: [2, 3], tier: 3 },
  { id: 'waechter', name: 'Steinwächter', der: 'Der', icon: '🗿', hp: 9, dmg: [2, 3], tier: 3 },
];
export const BOSS = { id: 'drache', name: 'Kristalldrache', der: 'Der', icon: '🐲', hp: 12, dmg: [2, 3], tier: 4, boss: true };
const MONSTERS = [...ENEMIES, BOSS];

/** Die Fächer als Ausrüstung. Unbekannte Fächer (eigene Aufgaben) werden zum Zauberbuch. */
const WEAPONS = {
  english: { icon: '🗡️', name: 'Wortschwert' },
  mathe: { icon: '🏹', name: 'Zahlenbogen' },
  deutsch: { icon: '🪶', name: 'Federkiel' },
  geographie: { icon: '🧭', name: 'Kompass-Stab' },
  biologie: { icon: '🌿', name: 'Rankenpeitsche' },
  geschichte: { icon: '⏳', name: 'Zeitsanduhr' },
  musik: { icon: '🥁', name: 'Donnertrommel' },
  ethik: { icon: '🕯️', name: 'Lichtlaterne' },
};
export const weaponOf = (subjectId) => {
  const w = WEAPONS[subjectId] ?? { icon: '📖', name: 'Zauberbuch' };
  return { ...w, subject: subjectId, subjectName: subjects.get(subjectId)?.meta.name ?? subjectId };
};

// ---------------------------------------------------------------- Fragen

/** Item-Statistik eines Fachs: key -> { box, due } */
function subjectStats(childId, subjectId) {
  const rows = db.prepare('SELECT item_key, unit_id, box, due FROM item_stats WHERE child_id = ? AND subject = ?').all(childId, subjectId);
  return new Map(rows.map((r) => [r.item_key, r]));
}

/**
 * Alle Aufgaben, die für das Abenteuer in Frage kommen: aus Stationen, die das Kind schon gefahren ist (sonst aus
 * allen), ohne Hör-Aufgaben. Gewicht: schon gesehen und noch nicht ganz sicher (Box 1–4) am meisten, Fälliges dazu.
 */
function pool(childId, subjectId) {
  const subject = subjects.get(subjectId);
  if (!subject) return { subject: null, list: [], stats: new Map() };
  const archived = archivedUnits(childId);
  const stats = subjectStats(childId, subjectId);
  const practiced = new Set([...stats.values()].map((s) => s.unit_id));
  let units = [...subject.units.values()].filter((u) => !archived.has(`${subjectId}/${u.id}`));
  if (units.some((u) => practiced.has(u.id))) units = units.filter((u) => practiced.has(u.id));
  const list = units
    .flatMap((u) => unitCandidates(subjectId, u, 3))
    .filter((c) => c.kind === 'vocab' || (!c.data.sound && !c.data.audio && c.data.type !== 'column'));
  return { subject, list, stats };
}

function weight(stat, today) {
  if (!stat) return 0.6;
  const due = !stat.due || stat.due <= today;
  return (stat.box >= 1 && stat.box <= 4 ? 2.5 : 1.2) + (due ? 1.5 : 0);
}

/** Zufällige Reihenfolge, in der schwerere Gewichte eher vorn landen (Efraimidis–Spirakis). */
function weightedOrder(list, w) {
  return list.map((c, i) => ({ c, k: Math.random() ** (1 / w[i]) })).sort((x, y) => y.k - x.k).map((x) => x.c);
}

/** Baut aus einem Kandidaten eine Frage der gewünschten Art: 'choice' (antippen) oder 'input' (schreiben). */
function build(subject, subjectId, cand, want) {
  if (cand.kind === 'vocab') {
    const q = want === 'choice'
      ? vocabQuestion(subject, cand, null, false, true)
      // Box 2 und ohne Sprachausgabe: Dann wählt vocabQuestion das Schreiben, sofern das Wort dafür taugt.
      : vocabQuestion(subject, cand, { box: 2 }, false);
    return q.pub.type === want ? q : null;
  }
  const q = want === 'choice'
    ? exerciseQuestion(subjectId, cand, false, null, 'blitz')
    // recall-Aufgaben werden ab Box 2 zum Schreiben; Lücken-Aufgaben sind es ohnehin
    : exerciseQuestion(subjectId, cand, false, { box: 2 }, 'unit');
  return q.pub.type === want ? q : null;
}

/**
 * Sucht eine Frage aus den mitgenommenen Fächern. Erst die gewünschte Art aus irgendeinem Fach, sonst die andere:
 * Mathe hat zum Beispiel fast nur Aufgaben zum Schreiben, dann wird auch ein normaler Schlag geschrieben.
 * recent: zuletzt gestellte Aufgaben, die so bald nicht wiederkommen sollen.
 */
function nextQuestion(childId, st, want) {
  const today = localDay();
  const pools = new Map();
  for (const kind of want === 'input' ? ['input', 'choice'] : ['choice', 'input']) {
    for (const subjectId of shuffle(st.subjects)) {
      if (!pools.has(subjectId)) pools.set(subjectId, pool(childId, subjectId));
      const { subject, list, stats } = pools.get(subjectId);
      const fresh = list.filter((c) => !st.recent.includes(c.key));
      const cands = fresh.length >= 4 ? fresh : list;
      if (!cands.length) continue;
      const ordered = weightedOrder(cands, cands.map((c) => weight(stats.get(c.key), today)));
      for (const cand of ordered.slice(0, 400)) {
        const q = build(subject, subjectId, cand, kind);
        if (!q) continue;
        st.recent = [cand.key, ...st.recent].slice(0, 20);
        return {
          pub: { ...q.pub, subject: subjectId, weapon: weaponOf(subjectId) },
          expected: q.expected, strict: !!q.strict, exactCase: !!subject.meta.spelling, qtype: q.qtype,
          key: cand.key, subject: subjectId, unitId: cand.unit.id, explain: q.explain ?? null, typed: kind === 'input',
        };
      }
    }
  }
  throw fail(400, 'In deiner Ausrüstung sind gerade keine passenden Aufgaben. Nimm ein anderes Fach mit!');
}

const logAnswer = db.prepare(
  `INSERT INTO answers (session_id, child_id, subject, unit_id, item_key, qtype, correct, first_try, given, expected, created_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
);

/** Prüft die offene Frage. outcome: 'right' | 'half' (ein Buchstabe daneben) | 'wrong' | 'skip' */
function grade(run, st, given) {
  const q = st.pending;
  const text = String(given ?? '');
  const check = { pub: q.pub, expected: q.expected, strict: q.strict, exactCase: q.exactCase };
  const skipped = isSkip(check, text);
  const res = skipped ? { correct: false } : checkAnswer(check, text);
  const outcome = res.correct ? 'right' : skipped ? 'skip' : res.almost ? 'half' : 'wrong';
  const at = nowIso();
  logAnswer.run(`adv:${run.id}`, run.child_id, q.subject, q.unitId, q.key, q.qtype, res.correct ? 1 : 0, 1, text.slice(0, 200), q.expected[0] ?? '', at);
  if (!skipped) {
    recordAnswer({ childId: run.child_id, key: q.key, subject: q.subject, unitId: q.unitId, at, blitz: true, outcome: outcome === 'right' ? 'right' : outcome === 'half' ? 'half' : 'wrong' });
  }
  st.answered += 1;
  if (outcome === 'right') {
    st.correct += 1;
    st.xp += XP_RIGHT;
  } else if (outcome === 'half') {
    st.correct += 0.5;
    st.xp += XP_RIGHT / 2;
  }
  return { outcome, solution: q.expected[0] ?? null, note: res.note ?? null, explain: outcome === 'right' ? null : q.explain };
}

// ---------------------------------------------------------------- Räume

function pickEnemy(depth, not = null) {
  const maxTier = depth < 0.34 ? 1 : depth < 0.67 ? 2 : 3;
  const list = ENEMIES.filter((e) => e.tier <= maxTier && e.tier >= maxTier - 1 && e.id !== not);
  return pick(list).id;
}

/** Zwei Türen zur Wahl: immer ein Kampf, dazu ein zweiter Kampf, eine Truhe oder ein Lagerfeuer. Vor dem Ende: der Drache. */
function makeDoors(st) {
  if (st.room >= st.rooms) return [{ type: 'boss', enemy: BOSS.id }];
  const depth = (st.room + 1) / st.rooms;
  const a = { type: 'fight', enemy: pickEnemy(depth) };
  const r = Math.random();
  let b = r < 0.45 ? { type: 'fight', enemy: pickEnemy(depth, a.enemy) } : r < 0.75 ? { type: 'chest' } : { type: 'camp' };
  // Ein Lagerfeuer bei vollen Herzen wäre eine leere Tür
  if (b.type === 'camp' && st.hp >= st.maxHp - 1) b = { type: 'chest' };
  return shuffle([a, b]);
}

const monster = (id) => MONSTERS.find((m) => m.id === id);

function enterFight(st, enemyId) {
  const m = monster(enemyId);
  st.phase = 'fight';
  st.turn = 'player';
  st.enemy = { id: m.id, hp: m.hp, maxHp: m.hp };
  st.incoming = 0;
}

function rollChest(st) {
  const r = Math.random();
  if (r < 0.12 && st.maxHp < MAX_HP_CAP) {
    st.maxHp += 2;
    st.hp += 2;
    return { kind: 'heart', text: 'Ein Herzkristall! Du hast jetzt 2 Herzen mehr.' };
  }
  if (r < 0.55 && st.potions < MAX_POTIONS) {
    st.potions += 1;
    return { kind: 'potion', text: 'Ein Heiltrank! (+4 Herzen, wenn du ihn trinkst)' };
  }
  const n = rnd(4, 9);
  st.crystals += n;
  return { kind: 'crystals', amount: n, text: `${n} Kristalle!` };
}

// ---------------------------------------------------------------- Speichern und Anzeigen

function loadRun(childId) {
  const run = db.prepare('SELECT * FROM adventures WHERE child_id = ? AND finished_at IS NULL ORDER BY started_at DESC LIMIT 1').get(childId);
  if (!run) return null;
  return { run, st: JSON.parse(run.state) };
}

function save(run, st) {
  db.prepare('UPDATE adventures SET state = ?, answered = ?, correct = ?, crystals = ?, xp = ?, defeated = ? WHERE id = ?')
    .run(JSON.stringify(st), st.answered, st.correct, st.crystals, st.xp, JSON.stringify(st.defeated), run.id);
}

/** Beendet das Abenteuer. Die Beute bleibt immer. Den Drachen zu besiegen bringt einmal pro Woche eine Lootbox. */
function finish(run, st, outcome, adult) {
  st.phase = 'over';
  st.outcome = outcome;
  st.pending = null;
  if (outcome === 'boss' && !adult) {
    const box = grantLootbox(run.child_id, { source: 'adventure', subject: '', ref: weekStart(), note: 'Kristalldrache besiegt' });
    st.lootbox = !!box;
  }
  save(run, st);
  db.prepare('UPDATE adventures SET finished_at = ?, outcome = ? WHERE id = ?').run(nowIso(), outcome, run.id);
}

/** Was der Browser sehen darf – ohne Lösungen. */
function view(run, st) {
  const enemy = st.enemy ? { ...monster(st.enemy.id), hp: st.enemy.hp, maxHp: st.enemy.maxHp } : null;
  return {
    id: run.id,
    hp: st.hp, maxHp: st.maxHp, potions: st.potions, maxPotions: MAX_POTIONS, crystals: st.crystals, xp: st.xp,
    room: st.room, rooms: st.rooms, phase: st.phase, turn: st.turn, incoming: st.incoming,
    doors: st.phase === 'doors' ? st.doors.map((d) => ({ ...d, enemy: d.enemy ? monster(d.enemy) : null })) : null,
    enemy,
    question: st.pending ? { ...st.pending.pub, kind: st.pending.kind, power: st.pending.power } : null,
    weapons: st.subjects.map(weaponOf),
    answered: st.answered, correct: st.correct, defeated: st.defeated.map(monster),
    outcome: st.outcome ?? null, lootbox: !!st.lootbox, lastChest: st.lastChest ?? null,
  };
}

// ---------------------------------------------------------------- API

/** Startseite des Abenteuers: läuft eins? Und was hat das Kind bisher gesammelt (Monsterbuch, Kristalle)? */
export function adventureInfo(childId) {
  const active = loadRun(childId);
  const runs = db.prepare('SELECT outcome, crystals, defeated FROM adventures WHERE child_id = ? AND finished_at IS NOT NULL').all(childId);
  const counts = {};
  for (const r of runs) for (const id of JSON.parse(r.defeated)) counts[id] = (counts[id] ?? 0) + 1;
  if (active) for (const id of active.st.defeated) counts[id] = (counts[id] ?? 0) + 1;
  const subjectsAvailable = [...subjects.values()]
    .sort((a, b) => (a.meta.order ?? 0) - (b.meta.order ?? 0))
    .map((s) => ({ id: s.meta.id, name: s.meta.name, icon: s.meta.icon, weapon: weaponOf(s.meta.id) }));
  return {
    active: active ? view(active.run, active.st) : null,
    runs: runs.length,
    dragons: runs.filter((r) => r.outcome === 'boss').length,
    crystals: runs.reduce((s, r) => s + r.crystals, 0) + (active?.st.crystals ?? 0),
    bestiary: MONSTERS.map((m) => ({ ...m, count: counts[m.id] ?? 0 })),
    subjects: subjectsAvailable,
    lengths: LENGTHS,
  };
}

/** Für die Karte auf der Startseite: läuft gerade eins (und wo steht es)? */
export function adventureSummary(childId) {
  const active = loadRun(childId);
  return active ? { active: true, room: active.st.room, rooms: active.st.rooms, hp: active.st.hp, maxHp: active.st.maxHp } : { active: false };
}

export function startAdventure(child, { subjects: chosen, length }) {
  if (loadRun(child.id)) throw fail(409, 'Du hast schon ein Abenteuer angefangen.');
  const list = [...new Set((Array.isArray(chosen) ? chosen : []).map(String))].filter((s) => subjects.has(s));
  if (!list.length) throw fail(400, 'Welches Fach nimmst du mit? Such dir mindestens eins aus.');
  const rooms = LENGTHS[length] ?? LENGTHS.mittel;
  const st = {
    subjects: list, rooms, room: 0,
    hp: START_HP, maxHp: START_HP, potions: 1, crystals: 0, xp: 0, answered: 0, correct: 0,
    phase: 'doors', turn: null, enemy: null, incoming: 0, pending: null, recent: [], defeated: [],
  };
  // Gibt es in der Ausrüstung überhaupt Fragen? Lieber jetzt sagen als mitten im ersten Kampf.
  nextQuestion(child.id, st, 'choice');
  st.recent = [];
  st.doors = makeDoors(st);
  const run = { id: randomId(8), child_id: child.id };
  db.prepare('INSERT INTO adventures (id, child_id, subjects, rooms, state, started_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(run.id, child.id, JSON.stringify(list), rooms, JSON.stringify(st), nowIso());
  return { adventure: view(run, st), events: [] };
}

/**
 * Ein Zug. action:
 *  door {door}        – durch eine Tür gehen
 *  attack {power}     – angreifen: holt eine Frage (power = schreiben statt antippen, doppelter Schaden)
 *  block              – abwehren: holt eine Frage
 *  answer {answer}    – die offene Frage beantworten
 *  dodge              – ausweichen: 1 zu 3, dass es klappt (ohne Frage)
 *  take               – den Treffer einstecken (ohne Frage)
 *  potion             – Heiltrank trinken (im Kampf statt eines Angriffs)
 *  open | rest        – Truhe öffnen, am Lagerfeuer ausruhen
 *  leave              – Abenteuer beenden, Beute behalten
 */
export function act(child, body) {
  const loaded = loadRun(child.id);
  if (!loaded) throw fail(404, 'Gerade läuft kein Abenteuer.');
  const { run, st } = loaded;
  const action = String(body?.action ?? '');
  const events = [];
  const conflict = () => fail(409, 'Das geht gerade nicht.');
  const enemyM = () => monster(st.enemy.id);

  const enemyWindsUp = () => {
    st.turn = 'enemy';
    const [a, b] = enemyM().dmg;
    st.incoming = rnd(a, b);
  };
  const hurt = (dmg) => {
    st.hp = Math.max(0, st.hp - dmg);
    events.push({ t: 'hurt', dmg });
    st.incoming = 0;
    if (st.hp <= 0) {
      events.push({ t: 'ko' });
      finish(run, st, 'ko', !!child.adult);
      return true;
    }
    st.turn = 'player';
    return false;
  };
  const enemyDown = () => {
    const m = enemyM();
    st.defeated.push(m.id);
    const drop = m.boss ? 15 : m.tier * 2 + rnd(0, 2);
    st.crystals += drop;
    if (m.boss) st.xp += XP_BOSS;
    events.push({ t: 'win', enemy: m, crystals: drop, xp: m.boss ? XP_BOSS : 0 });
    st.enemy = null;
    st.turn = null;
    if (m.boss) return finish(run, st, 'boss', !!child.adult);
    st.phase = 'doors';
    st.doors = makeDoors(st);
  };

  switch (action) {
    case 'door': {
      if (st.phase !== 'doors') throw conflict();
      const door = st.doors[Number(body.door)];
      if (!door) throw fail(400, 'Diese Tür gibt es nicht.');
      st.room += 1;
      st.lastChest = null;
      if (door.type === 'fight' || door.type === 'boss') enterFight(st, door.enemy);
      else st.phase = door.type;
      events.push({ t: 'enter', type: door.type });
      break;
    }
    case 'attack':
    case 'block': {
      if (st.phase !== 'fight' || st.pending) throw conflict();
      if ((action === 'attack') !== (st.turn === 'player')) throw conflict();
      const power = action === 'attack' && !!body.power;
      const q = nextQuestion(child.id, st, power ? 'input' : 'choice');
      // Gibt es keine Schreib-Aufgabe, wird es ein normaler Schlag
      st.pending = { ...q, kind: action, power: power && q.typed };
      if (power && !q.typed) events.push({ t: 'info', text: 'Gerade gibt es nichts zum Schreiben – es wird ein normaler Schlag.' });
      break;
    }
    case 'answer': {
      if (!st.pending) throw conflict();
      const q = st.pending;
      const res = grade(run, st, body.answer);
      st.pending = null;
      events.push({ t: 'answer', ...res });
      if (q.kind === 'attack') {
        if (res.outcome === 'right' || res.outcome === 'half') {
          const crit = q.power && res.outcome === 'right';
          const dmg = crit ? rnd(4, 5) : 2 + (Math.random() < 0.3 ? 1 : 0);
          st.enemy.hp = Math.max(0, st.enemy.hp - dmg);
          events.push({ t: 'hit', dmg, crit });
          if (st.enemy.hp <= 0) {
            enemyDown();
            break;
          }
        } else events.push({ t: 'miss' });
        enemyWindsUp();
      } else {
        if (res.outcome === 'right') {
          events.push({ t: 'blocked' });
          st.incoming = 0;
          st.turn = 'player';
        } else {
          // Halb abgewehrt: Versuchen lohnt sich immer mehr als einstecken
          const dmg = Math.ceil(st.incoming / 2);
          events.push({ t: 'halfblock' });
          if (hurt(dmg)) break;
        }
      }
      break;
    }
    case 'dodge': {
      if (st.phase !== 'fight' || st.turn !== 'enemy' || st.pending) throw conflict();
      if (Math.random() < 1 / 3) {
        events.push({ t: 'dodged' });
        st.incoming = 0;
        st.turn = 'player';
      } else {
        events.push({ t: 'nododge' });
        hurt(st.incoming);
      }
      break;
    }
    case 'take': {
      if (st.phase !== 'fight' || st.turn !== 'enemy' || st.pending) throw conflict();
      hurt(st.incoming);
      break;
    }
    case 'potion': {
      if (st.potions <= 0 || st.hp >= st.maxHp || st.pending || st.phase === 'over') throw conflict();
      if (st.phase === 'fight' && st.turn !== 'player') throw conflict();
      const heal = Math.min(POTION_HEAL, st.maxHp - st.hp);
      st.potions -= 1;
      st.hp += heal;
      events.push({ t: 'heal', amount: heal });
      // Im Kampf kostet das Trinken den eigenen Zug
      if (st.phase === 'fight') enemyWindsUp();
      break;
    }
    case 'open': {
      if (st.phase !== 'chest') throw conflict();
      st.lastChest = rollChest(st);
      events.push({ t: 'chest', ...st.lastChest });
      st.phase = 'doors';
      st.doors = makeDoors(st);
      break;
    }
    case 'rest': {
      if (st.phase !== 'camp') throw conflict();
      const heal = Math.min(CAMP_HEAL, st.maxHp - st.hp);
      st.hp += heal;
      events.push({ t: 'heal', amount: heal, camp: true });
      st.phase = 'doors';
      st.doors = makeDoors(st);
      break;
    }
    case 'leave': {
      finish(run, st, 'left', !!child.adult);
      break;
    }
    default:
      throw fail(400, 'Unbekannter Zug.');
  }
  if (st.phase !== 'over') save(run, st);
  return { adventure: view(run, st), events };
}
