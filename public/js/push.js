// Benachrichtigungen bei neuen Tickets: meldet dieses Gerät an und ab (Gegenstück: server/push.js, Anzeige: sw.js).
// papi: Aufruf des Elternbereichs, denn nur dort lassen sich Geräte anmelden.

const registration = () => navigator.serviceWorker.getRegistration('/');

async function subscription() {
  return (await (await registration())?.pushManager.getSubscription()) ?? null;
}

const post = (papi, path, body) => papi(`/push/${path}`, { method: 'POST', body });

/** 'on' | 'off' | 'denied' | 'insecure' | 'unsupported' | 'error' */
export async function pushState(papi) {
  if (!window.isSecureContext) return 'insecure';
  if (!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  try {
    const sub = await subscription();
    if (!sub || Notification.permission !== 'granted') return 'off';
    return (await post(papi, 'status', { endpoint: sub.endpoint })).subscribed ? 'on' : 'off';
  } catch {
    return 'error'; // eine abgelaufene Anmeldung bemerkt schon die Übersicht
  }
}

export async function enablePush(papi) {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return permission === 'denied' ? 'denied' : 'off';
  const { publicKey } = await post(papi, 'status', {});
  await navigator.serviceWorker.register('/sw.js');
  const { pushManager } = await navigator.serviceWorker.ready;
  // Eine alte Anmeldung kann zu einem anderen Schlüssel gehören (z. B. nach einer neuen Datenbank)
  await (await pushManager.getSubscription())?.unsubscribe();
  let sub;
  try {
    sub = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
  } catch {
    throw new Error('Der Push-Dienst des Browsers hat das Gerät nicht angemeldet. Hat es gerade Internet?');
  }
  await post(papi, 'subscribe', sub.toJSON());
  return 'on';
}

export async function disablePush(papi) {
  const sub = await subscription();
  if (sub) {
    await post(papi, 'unsubscribe', { endpoint: sub.endpoint });
    await sub.unsubscribe();
  }
  return 'off';
}

export async function testPush(papi) {
  const sub = await subscription();
  await post(papi, 'test', { endpoint: sub?.endpoint });
  return 'on';
}

/** Wer die offenen Tickets vor sich hat, braucht die Meldung dazu nicht mehr. */
export async function clearTicketNotifications() {
  try {
    for (const n of (await (await registration())?.getNotifications({ tag: 'tickets' })) ?? []) n.close();
  } catch { /* egal */ }
}
