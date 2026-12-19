import { db } from './db.js';
import { reportable } from './session.js';
import { subjects } from './content.js';
import { nowIso } from './util.js';

/**
 * „Frage melden“: Nimmt das Spiel eine richtige Antwort nicht an oder ist eine Frage merkwürdig, meldet das Kind sie.
 * Gespeichert wird, was es gesehen und geantwortet hat – die Aufgabe kann sich bis zum Nachschauen ja ändern.
 * Sterne, Punkte und Lernstand bleiben davon unberührt.
 */
export function reportQuestion(sessionId, qid, note) {
  const r = reportable(sessionId, qid);
  const text = String(note ?? '').trim().slice(0, 300);
  // Dieselbe Frage nochmal gemeldet: kein zweiter Eintrag. Eine frühere Notiz geht durch ein leeres Feld nicht verloren.
  db.prepare(
    `INSERT INTO reports (child_id, session_id, qid, subject, unit_id, item_key, mode, question, given, expected, help, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (session_id, qid) DO UPDATE SET
       given = excluded.given, help = excluded.help, created_at = excluded.created_at, resolved_at = NULL,
       note = CASE WHEN excluded.note = '' THEN reports.note ELSE excluded.note END`
  ).run(
    r.childId, sessionId, qid, r.subject, r.unitId, r.key, r.mode,
    JSON.stringify(r.question), JSON.stringify(r.given), JSON.stringify(r.expected), r.help, text, nowIso()
  );
  return { ok: true };
}

/** Offene Meldungen für den Elternbereich, neueste zuerst. */
export function openReports() {
  return db
    .prepare(
      `SELECT r.*, c.name AS child_name, c.avatar FROM reports r JOIN children c ON c.id = r.child_id
       WHERE r.resolved_at IS NULL ORDER BY r.created_at DESC LIMIT 100`
    )
    .all()
    .map((r) => {
      const subject = subjects.get(r.subject);
      return {
        id: r.id,
        childName: r.child_name,
        avatar: r.avatar,
        subject: subject ? `${subject.meta.icon ?? ''} ${subject.meta.name}`.trim() : r.subject,
        unit: subject?.units.get(r.unit_id)?.title ?? r.unit_id,
        // Damit die Aufgabe in content/<fach>/ zu finden ist
        ref: r.item_key ?? `${r.subject}/${r.unit_id}`,
        mode: r.mode,
        question: JSON.parse(r.question),
        given: JSON.parse(r.given),
        expected: JSON.parse(r.expected),
        help: r.help,
        note: r.note,
        createdAt: r.created_at,
      };
    });
}

/** Angeschaut: verschwindet aus der Liste, bleibt aber in der Datenbank. */
export function resolveReport(id) {
  return db.prepare('UPDATE reports SET resolved_at = ? WHERE id = ? AND resolved_at IS NULL').run(nowIso(), id).changes > 0;
}
