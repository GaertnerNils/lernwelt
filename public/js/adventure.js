import { h, md, gapText, sfx, mapFigure, confetti, ask, dialogOpen } from './ui.js';
import { api } from './api.js';

/**
 * Höhlen-Abenteuer: Räume, Türen, Runden-Kämpfe. Die Regeln stehen in server/adventure.js – hier wird nur gezeichnet.
 * Wer die Seite verlässt, pausiert nur: Der Stand liegt auf dem Server und wartet.
 */

const PREF_KEY = 'lw.adventure';
const loadPrefs = () => { try { return JSON.parse(localStorage.getItem(PREF_KEY)) ?? {}; } catch { return {}; } };
const savePrefs = (p) => { try { localStorage.setItem(PREF_KEY, JSON.stringify(p)); } catch { /* egal */ } };

const LENGTH_LABEL = { kurz: 'Kurz', mittel: 'Mittel', lang: 'Lang' };

/** Startseite des Abenteuers: Ausrüstung wählen, Tiefe wählen, Monsterbuch. Läuft schon eins, geht es dort weiter. */
export async function adventurePage(root, { childId, header, homeHash, onAgain }) {
  const info = await api(`/children/${childId}/adventure`);
  if (info.active) return runAdventure(root, { childId, adventure: info.active, homeHash, onAgain });

  const prefs = loadPrefs();
  const known = new Set(info.subjects.map((s) => s.id));
  const chosen = new Set((prefs.subjects ?? info.subjects.map((s) => s.id)).filter((s) => known.has(s)));
  let length = LENGTH_LABEL[prefs.length] ? prefs.length : 'mittel';

  const startBtn = h('button.btn.big.adv-go', { type: 'button', onclick: start }, '⚔️ Abenteuer starten');
  const msg = h('p.adv-msg', { role: 'status' });
  const refresh = () => {
    startBtn.disabled = !chosen.size;
    msg.textContent = chosen.size ? '' : 'Such dir mindestens ein Fach aus.';
  };

  const chips = info.subjects.map((s) => {
    const btn = h('button.adv-chip', {
      type: 'button', 'aria-pressed': String(chosen.has(s.id)),
      onclick: () => {
        chosen.has(s.id) ? chosen.delete(s.id) : chosen.add(s.id);
        btn.setAttribute('aria-pressed', String(chosen.has(s.id)));
        refresh();
      },
    }, h('span.adv-chip-icon', { 'aria-hidden': 'true' }, s.weapon.icon), h('span', h('strong', s.weapon.name), h('small', s.name)));
    return btn;
  });

  const lengthBtns = Object.entries(info.lengths).map(([key, rooms]) => {
    const btn = h('button.adv-chip', {
      type: 'button', 'aria-pressed': String(key === length),
      onclick: () => {
        length = key;
        lengthBtns.forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
      },
    }, h('span', h('strong', LENGTH_LABEL[key]), h('small', `${rooms} Räume + Drache`)));
    return btn;
  });

  async function start() {
    if (!chosen.size) return refresh();
    savePrefs({ subjects: [...chosen], length });
    startBtn.disabled = true;
    try {
      const res = await api(`/children/${childId}/adventure`, { method: 'POST', body: { subjects: [...chosen], length } });
      document.querySelectorAll('.dock').forEach((el) => el.remove());
      runAdventure(root, { childId, adventure: res.adventure, homeHash, onAgain, intro: true });
    } catch (err) {
      msg.textContent = err.message;
      startBtn.disabled = false;
    }
  }

  root.replaceChildren(
    header,
    h('a.back', { href: homeHash }, '← Zur Übersicht'),
    h('header.sign.adv-sign',
      h('span.icon', { 'aria-hidden': 'true' }, '⚔️'),
      h('div', h('h1', 'Höhlen-Abenteuer'), h('p', 'Kämpfst du dich mit deinem Wissen bis zum Kristalldrachen durch?'))),
    h('section.panel',
      h('h2', '🎒 Was nimmst du mit?'),
      h('p.muted.small', 'Jedes Fach ist eine Waffe. Die Fragen im Kampf kommen nur aus dem, was du mitnimmst.'),
      h('.adv-chips', chips)),
    h('section.panel',
      h('h2', '🗺️ Wie tief gehst du?'),
      h('.adv-chips', lengthBtns)),
    h('section.panel.adv-rules',
      h('h2', '📜 So geht’s'),
      h('ul',
        h('li', 'Du wählst jedes Mal eine von zwei Türen: Kampf, Truhe oder Lagerfeuer.'),
        h('li', h('strong', '⚔️ Schlag:'), ' Antwort antippen. Richtig = Treffer.'),
        h('li', h('strong', '💥 Kraftschlag:'), ' Antwort schreiben. Richtig = doppelter Schaden.'),
        h('li', h('strong', '🛡️ Abwehren:'), ' Wenn ein Monster angreift, kannst du eine Frage beantworten – oder ausweichen und auf Glück hoffen.'),
        h('li', 'Falsch ist nicht schlimm: Dein Schlag geht nur daneben.'),
        h('li', 'Keine Herzen mehr? Dann wachst du im Lager auf. Deine Beute behältst du immer.'),
        h('li', 'Du kannst jederzeit aufhören. Dein Abenteuer wartet auf dich.'))),
    bestiaryPanel(info));
  document.body.append(h('.dock', h('.dock-inner', msg, startBtn)));
  refresh();
}

function bestiaryPanel(info) {
  return h('section.panel',
    h('h2', '📖 Monsterbuch'),
    h('.adv-bestiary', info.bestiary.map((m) =>
      h('.adv-beast', { class: m.count ? 'seen' : '' },
        h('span.adv-beast-icon', { 'aria-hidden': 'true' }, m.count ? m.icon : '❔'),
        h('strong', m.count ? m.name : '???'),
        h('small', m.count ? `${m.count}× besiegt` : m.boss ? 'Der Endgegner' : 'Noch nicht getroffen')))),
    h('p.adv-stats',
      h('span', `💎 ${info.crystals} Kristalle gesammelt`),
      h('span', `🐲 ${info.dragons}× Drache besiegt`),
      h('span', `🗺️ ${info.runs} Abenteuer`)));
}

/** Startseiten-Karte: lädt zum Abenteuer ein oder zeigt, wo das angefangene steht. */
export function adventureCard(childId, summary) {
  const s = summary ?? { active: false };
  return h('a.werkstatt-card.adv-card', { href: `#/kid/${childId}/abenteuer` },
    h('span.w-icon', { 'aria-hidden': 'true' }, '⚔️'),
    h('p', h('strong', 'Höhlen-Abenteuer: '),
      s.active ? `Dein Abenteuer wartet auf dich – Raum ${s.room} von ${s.rooms}, ${s.hp} ❤️.` : 'Kämpfst du dich mit deinem Wissen durch eine Höhle voller Monster?'),
    h('span.sc-go', { 'aria-hidden': 'true' }, '›'));
}

// ================================================================ Das Abenteuer selbst

function runAdventure(root, { childId, adventure, homeHash, onAgain, intro = false }) {
  const keys = new AbortController();
  let a = adventure;
  let busy = false;
  let onEnter = null;
  // Was zuletzt passiert ist, Zug für Zug (neuester Zug zuerst, innerhalb eines Zugs der Reihe nach)
  let log = [[intro ? 'Du steigst in die Höhle hinab. Es ist dunkel und feucht …' : 'Weiter geht’s – dein Abenteuer hat auf dich gewartet.']];

  const stage = h('.adv-stage');
  const top = h('.adv-top');
  const wrap = h('section.adv', top, stage);
  root.replaceChildren(wrap);
  window.scrollTo(0, 0);

  document.addEventListener('keydown', (e) => {
    if (dialogOpen()) return;
    if (e.key === 'Enter' && onEnter) {
      e.preventDefault();
      onEnter();
    } else if (/^[1-4]$/.test(e.key) && !e.target.matches('input')) {
      stage.querySelectorAll('.options .opt, .adv-actions .adv-act')[Number(e.key) - 1]?.click();
    }
  }, { signal: keys.signal });
  // Weggehen ist nur Pause – der Stand liegt auf dem Server.
  window.addEventListener('hashchange', () => keys.abort(), { signal: keys.signal });

  const home = () => { keys.abort(); location.hash = homeHash; };

  async function act(body) {
    if (busy) return null;
    busy = true;
    try {
      return await api(`/children/${childId}/adventure/act`, { method: 'POST', body });
    } catch (err) {
      log = [[err.message], ...log].slice(0, 2);
      draw();
      return null;
    } finally {
      busy = false;
    }
  }

  async function step(body) {
    const res = await act(body);
    if (!res) return;
    apply(res);
  }

  function apply(res) {
    a = res.adventure;
    const lines = describe(res.events, a);
    if (lines.length) log = [lines, ...log].slice(0, 2);
    for (const e of res.events) {
      if (e.t === 'hit' || e.t === 'win' || e.t === 'blocked' || e.t === 'dodged' || e.t === 'chest') sfx.right();
      if (e.t === 'hurt') sfx.wrong();
      if (e.t === 'heal') sfx.stamp();
    }
    draw(res.events);
  }

  // ---------------------------------------------------------------- Zeichnen

  function draw(events = []) {
    onEnter = null;
    top.replaceChildren(
      h('button.icon-btn', { type: 'button', title: 'Pause – zurück zur Übersicht', 'aria-label': 'Pause', onclick: home }, '⏸'),
      h('span.adv-room', a.phase === 'over' ? 'Ende' : a.room > a.rooms ? '🐲 Drachenhöhle' : a.room ? `Raum ${a.room}/${a.rooms}` : 'Eingang'),
      hearts(a, events.some((e) => e.t === 'hurt')),
      h('span.adv-pill', { title: 'Heiltränke' }, `🧪 ${a.potions}`),
      h('span.adv-pill', { title: 'Kristalle' }, `💎 ${a.crystals}`));
    if (a.phase === 'over') return drawOver();
    const scene = a.phase === 'fight' ? fightScene(events) : a.phase === 'doors' ? doorScene() : a.phase === 'chest' ? chestScene() : campScene();
    stage.replaceChildren(...[
      scene,
      h('ul.adv-log', { 'aria-live': 'polite' }, log.flatMap((turn, i) => turn.map((l) => h('li', { class: i ? 'old' : '' }, l)))),
      a.question ? null : h('p.adv-foot', h('button.btn.ghost.small', { type: 'button', onclick: leave }, '🏕️ Abenteuer beenden (Beute behalten)')),
    ].filter(Boolean));
    stage.querySelector('input')?.focus();
  }

  function doorScene() {
    const label = (d) =>
      d.type === 'boss' ? [d.enemy.icon, d.enemy.name, 'Der Endgegner!']
      : d.type === 'fight' ? [d.enemy.icon, d.enemy.name, 'Kampf']
      : d.type === 'chest' ? ['🎁', 'Truhe', 'Was wohl drin ist?']
      : ['🔥', 'Lagerfeuer', 'Ausruhen: bis zu +5 ❤️'];
    return h('.adv-scene',
      h('h2', a.doors[0].type === 'boss' ? 'Vor dir liegt die Drachenhöhle.' : 'Welche Tür nimmst du?'),
      h('.adv-doors', a.doors.map((d, i) => {
        const [icon, name, sub] = label(d);
        return h('button.adv-door', { type: 'button', class: d.type, onclick: () => step({ action: 'door', door: i }) },
          h('span.adv-door-icon', { 'aria-hidden': 'true' }, icon), h('strong', name), h('small', sub));
      })),
      potionButton());
  }

  function potionButton() {
    if (!a.potions || a.hp >= a.maxHp) return null;
    return h('p.adv-center', h('button.btn.ghost', { type: 'button', onclick: () => step({ action: 'potion' }) }, '🧪 Heiltrank trinken (+4 ❤️)'));
  }

  function chestScene() {
    return h('.adv-scene.adv-center',
      h('.adv-big', { 'aria-hidden': 'true' }, '🎁'),
      h('h2', 'Eine alte Truhe!'),
      h('button.btn.big.adv-go', { type: 'button', onclick: () => step({ action: 'open' }) }, 'Truhe öffnen'));
  }

  function campScene() {
    return h('.adv-scene.adv-center',
      h('.adv-big', { 'aria-hidden': 'true' }, '🔥'),
      h('h2', 'Ein warmes Lagerfeuer.'),
      h('button.btn.big.adv-go', { type: 'button', onclick: () => step({ action: 'rest' }) }, 'Ausruhen (+5 ❤️)'));
  }

  function fightScene(events) {
    const e = a.enemy;
    const hit = events.some((x) => x.t === 'hit');
    const enemy = h('.adv-enemy', { class: [hit ? 'hit' : '', a.turn === 'enemy' && !a.question ? 'windup' : '', e.boss ? 'boss' : ''].join(' ') },
      h('.adv-enemy-icon', { 'aria-hidden': 'true' }, e.icon),
      h('strong', e.name),
      h('.adv-hpbar', { role: 'img', 'aria-label': `${e.hp} von ${e.maxHp} Lebenspunkten` }, h('span', { style: { width: `${(e.hp / e.maxHp) * 100}%` } })),
      h('small', `${e.hp}/${e.maxHp}`));
    let actions;
    if (a.question) actions = questionCard(a.question);
    else if (a.turn === 'player') {
      actions = h('.adv-actions',
        h('p.adv-ask', 'Du bist dran. Was machst du?'),
        actBtn('⚔️', 'Schlag', 'Antwort antippen · 2–3 Schaden', () => step({ action: 'attack', power: false })),
        actBtn('💥', 'Kraftschlag', 'Antwort schreiben · 4–5 Schaden', () => step({ action: 'attack', power: true })),
        a.potions && a.hp < a.maxHp ? actBtn('🧪', 'Heiltrank', '+4 ❤️, dafür greifst du nicht an', () => step({ action: 'potion' })) : null);
    } else {
      actions = h('.adv-actions',
        h('p.adv-ask', `${e.der} ${e.name} holt aus! 💥 ${a.incoming}`),
        actBtn('🛡️', 'Abwehren', 'Frage beantworten · richtig = kein Schaden', () => step({ action: 'block' })),
        actBtn('🍀', 'Ausweichen', 'Ohne Frage · klappt 1 von 3 Mal', () => step({ action: 'dodge' })),
        actBtn('💤', 'Einstecken', `Ohne Frage · −${a.incoming} ❤️`, () => step({ action: 'take' })));
    }
    return h('.adv-scene', enemy, actions);
  }

  function actBtn(icon, name, sub, onclick) {
    return h('button.adv-act', { type: 'button', onclick }, h('span.adv-act-icon', { 'aria-hidden': 'true' }, icon), h('span', h('strong', name), h('small', sub)));
  }

  // ---------------------------------------------------------------- Fragen

  function questionCard(q) {
    const tag = q.kind === 'block' ? '🛡️ Abwehr' : q.power ? '💥 Kraftschlag' : '⚔️ Schlag';
    return h('article.qcard.adv-q',
      h('.prompt', h('span.adv-weapon', `${q.weapon.icon} ${q.weapon.name} · ${tag}`), h('span', q.prompt)),
      q.text ? h('.qtext', { html: gapText(q.text) }) : null,
      q.textDe ? h('p.qde', `🇩🇪 ${q.textDe}`) : null,
      q.hint ? h('p.muted', q.hint) : null,
      q.map ? mapFigure(q.map.src, { mark: q.map.mark }) : null,
      h('.answer-area', q.type === 'input' ? inputArea(q) : choiceArea(q)));
  }

  function choiceArea(q) {
    return h('.options', (q.options ?? []).map((opt) =>
      h('button.opt', { type: 'button', 'data-value': opt, html: md(opt), onclick: (e) => answer(opt, e.currentTarget) })));
  }

  function inputArea(q) {
    const input = h('input.type-in', {
      type: 'text', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false',
      inputmode: q.numeric ? 'numeric' : null, enterkeyhint: 'done', placeholder: q.placeholder ?? '', 'aria-label': 'Deine Antwort',
    });
    const check = () => {
      if (!input.value.trim()) return input.focus();
      answer(input.value, input);
    };
    onEnter = check;
    return h('.blitz-input', input, h('button.btn.line', { type: 'button', onclick: check }, 'OK'));
  }

  async function answer(value, el) {
    if (busy) return;
    stage.querySelectorAll('.opt, .type-in, .blitz-input .btn').forEach((b) => { b.disabled = true; });
    const res = await act({ action: 'answer', answer: value });
    if (!res) return;
    const r = res.events.find((e) => e.t === 'answer');
    const ok = r?.outcome === 'right';
    el?.classList.add(ok ? 'right' : r?.outcome === 'half' ? 'almost' : 'wrong');
    if (ok) sfx.right();
    else {
      sfx.wrong();
      stage.querySelectorAll('.opt').forEach((b) => { if (b.dataset.value === r?.solution) b.classList.add('right'); });
      if (el?.matches('input') && r?.solution) el.closest('.answer-area')?.append(h('p.blitz-solution', { html: `Richtig: ${md(r.solution)}` }));
    }
    setTimeout(() => apply(res), ok ? 450 : 1600);
  }

  async function leave() {
    if (!(await ask('Abenteuer beenden?', { text: 'Deine Beute behältst du. Du kannst auch einfach auf ⏸ tippen – dann wartet das Abenteuer auf dich.', ok: 'Ja, beenden', cancel: 'Weiterspielen' }))) return;
    step({ action: 'leave' });
  }

  // ---------------------------------------------------------------- Ende

  function drawOver() {
    const boss = a.outcome === 'boss';
    if (boss) {
      sfx.fanfare();
      setTimeout(() => confetti(), 300);
    }
    const title = boss ? 'Der Kristalldrache ist besiegt!' : a.outcome === 'ko' ? 'Puh – du bist erschöpft.' : 'Zurück im Lager.';
    const sub = boss ? 'Du hast die ganze Höhle geschafft. 🏆'
      : a.outcome === 'ko' ? 'Du wachst am Lagerfeuer auf. Deine ganze Beute hast du dabei.'
        : 'Deine Beute hast du dabei.';
    const icons = a.defeated.map((m) => m.icon).join(' ');
    stage.replaceChildren(h('.adv-scene.adv-center.adv-over',
      h('.adv-big', { 'aria-hidden': 'true' }, boss ? '🏆' : a.outcome === 'ko' ? '🏕️' : '🎒'),
      h('h2', title),
      h('p', sub),
      h('ul.adv-loot',
        h('li', `💎 ${a.crystals} Kristalle`),
        h('li', `✨ +${a.xp} XP`),
        h('li', `🗺️ ${a.room} ${a.room === 1 ? 'Raum' : 'Räume'} erkundet`),
        h('li', `✔️ ${String(a.correct).replace('.5', '½')} von ${a.answered} Fragen richtig`),
        a.defeated.length ? h('li', `⚔️ Besiegt: ${icons}`) : null),
      a.lootbox ? h('p.adv-lootbox', '🎁 Dafür gibt es die Lootbox der Woche! Du findest sie bei deinen Lootboxen.') : null,
      h('.actions',
        h('button.btn.big.adv-go', { type: 'button', onclick: () => { keys.abort(); onAgain(); } }, '⚔️ Neues Abenteuer'),
        h('button.btn.ghost.big', { type: 'button', onclick: home }, 'Zur Übersicht'))));
  }

  draw();
}

function hearts(a, hurt) {
  const full = Math.max(0, a.hp);
  return h('span.adv-hearts', { class: hurt ? 'hurt' : '', role: 'img', 'aria-label': `${a.hp} von ${a.maxHp} Herzen` },
    '❤️'.repeat(full), h('span.adv-empty', '🤍'.repeat(Math.max(0, a.maxHp - full))));
}

/** Was in diesem Zug passiert ist, als kurze Sätze (neueste zuletzt). */
function describe(events, a) {
  const out = [];
  for (const e of events) {
    switch (e.t) {
      case 'enter':
        if (e.type === 'fight' || e.type === 'boss') out.push(`${a.enemy.der} ${a.enemy.name} versperrt dir den Weg!`);
        else if (e.type === 'chest') out.push('Du findest eine Truhe.');
        else out.push('Hier brennt ein Lagerfeuer.');
        break;
      case 'answer':
        if (e.outcome === 'right') out.push(e.note ? `Richtig! ${e.note}` : 'Richtig!');
        else if (e.outcome === 'half') out.push(`Fast! Richtig wäre: ${plain(e.solution)}`);
        else out.push(`Richtig wäre: ${plain(e.solution)}`);
        break;
      case 'hit': out.push(e.crit ? `💥 Kraftschlag! −${e.dmg}` : `⚔️ Treffer! −${e.dmg}`); break;
      case 'miss': out.push('Dein Schlag geht daneben.'); break;
      case 'blocked': out.push('🛡️ Abgewehrt!'); break;
      case 'halfblock': out.push('🛡️ Halb abgewehrt.'); break;
      case 'dodged': out.push('🍀 Ausgewichen!'); break;
      case 'nododge': out.push('Knapp nicht ausgewichen.'); break;
      case 'hurt': out.push(`Autsch! −${e.dmg} ❤️`); break;
      case 'heal': out.push(e.camp ? `Du ruhst dich aus. +${e.amount} ❤️` : `Der Trank wirkt. +${e.amount} ❤️`); break;
      case 'win': out.push(`${e.enemy.icon} ${e.enemy.name} ist besiegt! +${e.crystals} 💎${e.xp ? ` · +${e.xp} XP` : ''}`); break;
      case 'chest': out.push(`🎁 ${e.text}`); break;
      case 'info': out.push(e.text); break;
      case 'ko': out.push('Dir wird schwindelig …'); break;
    }
  }
  return out;
}

const plain = (s) => String(s ?? '').replace(/\*\*/g, '');
