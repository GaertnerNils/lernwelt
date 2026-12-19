import { h, md, toast, askPanel, OP_SIGN } from './ui.js';
import { api } from './api.js';

const short = (t, n = 70) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

/** Die Aufgabe in einer Zeile. */
function label(q, res) {
  if (q.type === 'column') return q.rows.join(` ${OP_SIGN[q.op]} `);
  return q.text ?? res.reveal ?? q.audio ?? q.hint ?? q.prompt;
}

function answerText(q, answer) {
  if (q.type === 'match') return `${answer.mistakes} ${answer.mistakes === 1 ? 'Fehlgriff' : 'Fehlgriffe'}`;
  if (Array.isArray(answer)) return answer.join(q.type === 'multi' ? ' · ' : ' ');
  return String(answer).trim();
}

/**
 * Merkt sich die beantworteten Aufgaben einer Fahrt, damit das Kind eine davon melden kann („Frage melden“).
 * Vorgeschlagen wird die zuletzt beantwortete, jede andere lässt sich auswählen. Was genau gespeichert wird,
 * weiß der Server selbst (reports.js) – von hier kommen nur die Nummer der Aufgabe und ein Satz dazu.
 */
export function questionLog(sessionId) {
  const entries = new Map();

  async function open() {
    const list = [...entries.values()].reverse();
    if (!list.length) return;
    let entry = list[0];
    const preview = h('.report-preview');
    const paint = () => preview.replaceChildren(
      ...(label(entry.q, entry.res) === entry.q.prompt ? [] : [h('p.muted.small', entry.q.prompt)]),
      h('p.report-q', { html: md(label(entry.q, entry.res)) }),
      h('p', 'Deine Antwort: ', h('strong', entry.answer), entry.res.correct ? ' ✔' : ''),
      ...(entry.res.solution && !entry.res.correct ? [h('p', 'Lösung im Spiel: ', h('strong', { html: md(entry.res.solution) }))] : []));
    const select = list.length > 1
      ? h('select.input', { id: 'report-q', onchange: () => { entry = list[Number(select.value)]; paint(); } },
          // Mit Antwort: Bei Karten heißen oft mehrere Fragen gleich („Wie heißt das markierte Land?“).
          list.map((e, i) => h('option', { value: i }, `${e.reported ? '🚩 ' : ''}${short(label(e.q, e.res).replace(/\*\*/g, ''))} – ${short(e.answer, 30)}`)))
      : null;
    const note = h('textarea.input', { id: 'report-note', rows: 2, maxlength: 300, placeholder: 'z. B. Meine Antwort stimmt doch auch.' });
    paint();
    const sure = await askPanel('🚩 Stimmt mit dieser Frage etwas nicht?', [
      select ? h('.field', h('label', { for: 'report-q' }, 'Welche Frage?'), select) : null,
      preview,
      h('.field', h('label', { for: 'report-note' }, 'Was war komisch? (nur wenn du magst)'), note),
      h('p.muted.small', 'Wir schauen sie uns später an. Deine Punkte bleiben, wie sie sind.'),
    ], { ok: 'Melden' });
    if (!sure) return;
    try {
      await api(`/sessions/${sessionId}/report`, { method: 'POST', body: { qid: entry.q.id, note: note.value } });
      entry.reported = true;
      toast('Danke! Die Frage ist gemeldet.');
    } catch (err) { toast(err.message); }
  }

  return {
    get empty() { return !entries.size; },
    add(q, answer, res) {
      const reported = entries.get(q.id)?.reported ?? false;
      // Neu einsortieren: Die zuletzt beantwortete Aufgabe steht immer hinten.
      entries.delete(q.id);
      entries.set(q.id, { q, res, answer: answerText(q, answer), reported });
    },
    button: (text) => h('button.report-btn', { type: 'button', onclick: open }, `🚩 ${text}`),
  };
}
