// Benachrichtigungen aufs Handy der Eltern (Web Push): Löst ein Kind ein Ticket, meldet sich die installierte App,
// auch wenn sie gerade zu ist. Jedes Gerät wird im Elternbereich einzeln angemeldet.
//
// Der Server schickt die Nachricht an den Push-Dienst des Browsers (bei Chrome: Google), der sie ans Gerät weitergibt.
// Er braucht dafür Internet, muss aber selbst nicht von außen erreichbar sein. Der Inhalt ist Ende-zu-Ende
// verschlüsselt, der Push-Dienst kann ihn nicht lesen.

import { generateVAPIDKeys, sendNotification } from 'web-push';
import { db, getSetting, setSetting } from './db.js';
import { nowIso } from './util.js';

const TTL_SEC = 12 * 60 * 60; // so lange hebt der Push-Dienst die Nachricht auf, wenn das Handy aus ist

// Das Schlüsselpaar weist diesen Server beim Push-Dienst aus. Es muss gleich bleiben, sonst gelten die Anmeldungen nicht mehr.
if (!getSetting('pushKeys')) setSetting('pushKeys', JSON.stringify(generateVAPIDKeys()));
const { publicKey, privateKey } = JSON.parse(getSetting('pushKeys'));
// Der Standard verlangt eine Kontaktadresse. Hier steht absichtlich keine echte.
const vapidDetails = { subject: 'mailto:noreply@example.com', publicKey, privateKey };

const fail = (status, message) => Object.assign(new Error(message), { status, expose: true });
const find = (endpoint) => db.prepare('SELECT * FROM push_subscriptions WHERE endpoint = ?').get(String(endpoint ?? ''));

export function pushStatus(endpoint) {
  return { publicKey, subscribed: !!find(endpoint) };
}

export function subscribePush(sub) {
  const endpoint = String(sub?.endpoint ?? '');
  const { p256dh, auth } = sub?.keys ?? {};
  const isKey = (k, bytes) => typeof k === 'string' && Buffer.from(k, 'base64url').length === bytes;
  if (!URL.canParse(endpoint) || new URL(endpoint).protocol !== 'https:' || !isKey(p256dh, 65) || !isKey(auth, 16)) {
    throw fail(400, 'Die Anmeldung des Geräts ist unvollständig.');
  }
  db.prepare('INSERT OR REPLACE INTO push_subscriptions (endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?)').run(endpoint, p256dh, auth, nowIso());
  return { subscribed: true };
}

export function unsubscribePush(endpoint) {
  db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(String(endpoint ?? ''));
  return { subscribed: false };
}

async function send(row, message) {
  try {
    await sendNotification(
      { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } },
      JSON.stringify(message),
      { vapidDetails, TTL: TTL_SEC, urgency: 'high', timeout: 10_000 }
    );
  } catch (err) {
    // 404/410: Das Gerät hat sich abgemeldet (App deinstalliert, Benachrichtigungen aus)
    if (err.statusCode === 404 || err.statusCode === 410) {
      unsubscribePush(row.endpoint);
      throw fail(410, 'Dieses Gerät ist beim Push-Dienst nicht mehr angemeldet. Bitte noch einmal einschalten.');
    }
    console.warn(`[Push] Nicht zugestellt: ${err.statusCode ?? err.code ?? err.message}`);
    throw fail(502, `Der Push-Dienst hat die Nachricht nicht angenommen (${err.statusCode ?? err.code ?? err.message}). Hat der Server Internet?`);
  }
}

export async function sendTestPush(endpoint) {
  const row = find(endpoint);
  if (!row) throw fail(404, 'Dieses Gerät ist nicht angemeldet. Bitte noch einmal einschalten.');
  await send(row, { title: '🔔 Das klappt!', body: 'So meldet sich die Lernwelt, wenn ein neues Ticket wartet.', tag: 'test' });
}

/** Meldet ein neues Ticket an alle angemeldeten Geräte. Wirft nie: Das Ticket gilt auch, wenn der Push-Dienst nicht antwortet. */
export async function notifyTicket(child, { minutes, stars, target }) {
  try {
    const rows = db.prepare('SELECT * FROM push_subscriptions').all();
    if (!rows.length) return;
    const pending = db.prepare("SELECT COUNT(*) AS n FROM redemptions WHERE status = 'pending'").get().n;
    const message = {
      title: `🎟️ ${child.name}: ${minutes} ${minutes === 1 ? 'Minute' : 'Minuten'} ${target === 'pc' ? 'am PC' : 'Medienzeit'}`,
      body: `Neues Ticket für ${stars} ${stars === 1 ? 'Stern' : 'Sterne'}.${pending > 1 ? ` Insgesamt warten ${pending} Tickets.` : ''}`,
      tag: 'tickets',
    };
    await Promise.allSettled(rows.map((row) => send(row, message)));
  } catch (err) {
    console.error('[Push]', err);
  }
}
