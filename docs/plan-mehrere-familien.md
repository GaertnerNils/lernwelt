# Plan: Lernwelt für mehrere Familien

Ziel: Andere Familien aus der Klasse können die Lernwelt übers Internet nutzen. Jede Familie hat ihren eigenen Elternbereich, ihre eigenen Kinder, Einstellungen und Medienzeit-Tickets und sieht nichts von den anderen.

Vorgehen in zwei Stufen:

1. **Stufe 1:** Familien und Anmeldung einbauen. Die App läuft weiter in Docker auf dem Unraid und wird über einen **Cloudflare Tunnel** freigegeben. Pilot mit 2–3 befreundeten Familien.
2. **Stufe 2 (optional):** Umzug auf **Cloudflare Workers + D1**, wenn es dauerhaft für die ganze Klasse laufen soll. Das ist kostenlos und unabhängig vom Unraid.

Die Anmeldung und die Trennung nach Familien (Schritte 1–5) braucht man in beiden Stufen. Deshalb kommen sie zuerst.

---

## Ausgangslage

Die App ist heute für **einen** Haushalt gebaut:

- `settings` ist eine globale Schlüssel-Wert-Tabelle: Eltern-PIN (`pinHash`), Minuten pro Stern, Tageslimit, Ticket-Größen, Boost (`boostUntil`, `boostScope`, `boostOnce`) usw.
- `day_limits` hat nur `day` als Schlüssel und gilt damit für alle.
- `children` hat keinen Bezug zu einem Haushalt. Alle anderen Tabellen hängen schon über `child_id` an einem Kind. Das ist gut, sie müssen nicht angefasst werden.
- Die Kinder-Routen (`/api/children/:id/...`, `/api/sessions/...`) sind **ohne Anmeldung** erreichbar. Wer eine ID kennt oder rät, kann Fortschritt lesen, Übungen beantworten und Tickets anfordern.
- Eltern-Login: eine PIN für alle. Die Tokens liegen nur im Speicher (`parentTokens` in `server/index.js`), nach einem Neustart muss man sich neu anmelden. Die Sperre nach Fehlversuchen ist ein globaler Zähler: Wer fünfmal falsch tippt, sperrt **alle** aus.
- Standard-PIN `1234`, wenn `PARENT_PIN` nicht gesetzt ist.

---

## Schritt 1: Familien im Datenmodell

Neue Tabelle:

```sql
CREATE TABLE families (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,              -- z. B. „Familie Muster“, nur für die Anzeige
  created_at TEXT NOT NULL
);
```

Änderungen:

- `children.family_id INTEGER NOT NULL REFERENCES families(id) ON DELETE CASCADE`
- `settings` bekommt `family_id` → Primärschlüssel `(family_id, key)`. `getSetting`, `setSetting` und `getPublicSettings` bekommen die Familie als Parameter. Einstellungen, die für den ganzen Server gelten (falls es welche gibt), bekommen eine eigene Tabelle `server_settings`.
- `day_limits` → Primärschlüssel `(family_id, day)`. Betroffen: `server/rewards.js` und die Routen in `server/index.js`.
- Boost-Einstellungen sind dann automatisch pro Familie, weil sie in `settings` liegen.

**Migration des bestehenden Haushalts:** Beim ersten Start mit der neuen Version wird Familie 1 angelegt. Alle vorhandenen Kinder, Einstellungen und Tageslimits wandern dorthin, die bisherige PIN bleibt als Eltern-PIN erhalten. Für dein Kind ändert sich nichts.

Am meisten Arbeit macht es, alle Stellen zu finden, die `getSetting`, `day_limits` oder `SELECT ... FROM children` ohne Filter benutzen. Vor allem betrifft das `server/index.js` (Elternbereich), `server/rewards.js`, `server/progress.js` und `server/lootbox.js`.

## Schritt 2: Anmeldung für Eltern

- Neue Tabelle `parents (id, family_id, email UNIQUE, password_hash, created_at)`. Mehrere Elternteile pro Familie sind damit möglich.
- Anmeldung mit E-Mail und Passwort. Das Hashen geht wie bisher mit scrypt (`hashPin`/`verifyPin` aus `server/util.js` lassen sich wiederverwenden).
- **Sitzungen in der Datenbank** statt in der `Map`: Tabelle `parent_sessions (token_hash, parent_id, expires_at)`. Dann übersteht eine Anmeldung Neustarts, und für Stufe 2 ist es ohnehin nötig.
- Die Eltern-PIN bleibt **zusätzlich** erhalten: Sie schützt den Elternbereich auf dem gemeinsamen Tablet vor dem Kind, so wie heute. E-Mail und Passwort braucht man nur beim ersten Einrichten eines Geräts und für die Verwaltung.
- **Keine offene Registrierung.** Neue Familien kommen nur mit einem Einladungscode rein (Tabelle `invites (code, created_at, used_by_family)`). So können sich keine Fremden anmelden.
- **Passwort vergessen:** Für den Anfang setzt der Betreiber es zurück (siehe Schritt 4). E-Mail-Versand kommt erst später, falls nötig.

## Schritt 3: Geräte koppeln, damit Kinder kein Passwort brauchen

- Im Elternbereich gibt es „Dieses Gerät für unsere Familie einrichten“. Ein angemeldeter Elternteil koppelt damit das aktuelle Gerät. Alternativ wird ein Kopplungscode angezeigt (6 Ziffern, 10 Minuten gültig), der auf einem anderen Gerät eingegeben wird.
- Das Gerät bekommt ein langlebiges Token: Tabelle `devices (id, family_id, token_hash, name, created_at, last_used_at)`. Gespeichert wird es als `HttpOnly`-Cookie mit `SameSite=Strict` und `Secure`.
- Im Elternbereich gibt es eine Liste der gekoppelten Geräte, und jedes lässt sich entfernen (z. B. bei verlorenem Handy).
- **Jede Kinder-Route prüft:** Gehört das Kind (bzw. die Session über ihr Kind) zur Familie des Geräts? Sonst kommt 404. Am besten ist eine zentrale Middleware oder eine Hilfsfunktion neben `childOr404`.
- Die Profilauswahl zeigt nur die Kinder der eigenen Familie. Aus Kindersicht bleibt alles wie heute.

## Schritt 4: Betreiber-Bereich (für dich)

Ein kleiner, eigener Bereich, geschützt über die Umgebungsvariable `ADMIN_PASSWORD`:

- Einladungscodes erzeugen
- Familien auflisten (Name, Anzahl Kinder, letzte Aktivität) und löschen
- Eltern-Passwort zurücksetzen
- **Keine** Einsicht in den Lernstand fremder Kinder. Das braucht der Betreiber nicht, und es ist datenschutzfreundlicher.

## Schritt 5: Absicherung fürs Internet

- Login, PIN und Kopplungscode werden **pro IP und Konto** begrenzt statt über den globalen Zähler (hinter dem Tunnel kommt die IP aus dem Header `CF-Connecting-IP`).
- Die Standard-PIN `1234` fällt weg: Beim Anlegen einer Familie muss eine PIN gesetzt werden.
- Sicherheits-Header: `Content-Security-Policy`, `X-Content-Type-Options`, `Referrer-Policy`.
- HTTPS übernimmt Cloudflare. Cookies werden nur über HTTPS gesendet.
- Das Body-Limit (100 kB) gibt es schon und es bleibt.
- Tests für die Trennung: Kind und Gerät aus Familie A dürfen nichts von Familie B lesen oder ändern. Das sollte für jede Route geprüft werden, das ist der wichtigste Test im ganzen Umbau.

## Schritt 6: Datenschutz

Sobald Daten fremder Kinder gespeichert werden, gilt die DSGVO, auch wenn das Angebot privat und kostenlos ist. Was man dafür braucht:

- **So wenig Daten wie möglich:** Von Kindern nur ein Vorname oder Spitzname, keine E-Mail, kein Geburtsdatum. Von Eltern nur die E-Mail.
- **Datenschutzerklärung** als eigene Seite: wer betreibt das, welche Daten werden gespeichert, wo (Cloudflare bzw. dein Server in Deutschland), wie lange, wie man sie löscht.
- **Zustimmung** bei der Registrierung (Häkchen mit Link zur Datenschutzerklärung).
- **Familie löschen** im Elternbereich: Löscht alles. Durch `ON DELETE CASCADE` ist das fast schon fertig.
- Optional: **Export** des Lernstands als JSON.
- Impressum und rechtliche Details vor dem Start mit der Klasse noch einmal prüfen. Wenn die Schule bzw. eine Lehrkraft die App offiziell einsetzt, gelten die Vorgaben der Schule.

## Schritt 7: Stufe 1 in Betrieb nehmen – Cloudflare Tunnel vom Unraid

- **Domain:** eine eigene Domain bei Cloudflare (ca. 5–10 € im Jahr). Nicht die Domain des Vereins.
- **cloudflared** als zweiten Container auf dem Unraid einrichten (gibt es fertig in den Community Apps). Den Tunnel im Cloudflare-Dashboard auf `http://lernwelt:8080` zeigen lassen. Am Router wird kein Port geöffnet.
- **Backups:** Die SQLite-Datei in `/mnt/user/appdata/lernwelt/data` regelmäßig sichern, z. B. mit dem Unraid-Plugin „Appdata Backup“. Mit fremden Daten ist das Pflicht.
- Pilot mit 2–3 Familien. Beobachten, was unklar ist, und erst danach der Klasse geben.
- Der bisherige Ablauf bleibt: Push auf `main` → GHCR-Image → Update auf dem Unraid.

---

## Stufe 2 (optional): Umzug auf Cloudflare Workers + D1

Kostenlos und unabhängig vom Unraid. Die kostenlose Stufe reicht für eine Klasse gut: 100.000 Anfragen pro Tag, D1 mit 5 GB und 5 Mio. gelesenen Zeilen pro Tag. Docker fällt dann weg.

Was sich am Code ändert:

| Heute | Mit Workers |
|---|---|
| `node:sqlite` (`DatabaseSync`), alle Abfragen synchron | D1, alle Abfragen **asynchron**. Etwa 70 `db.prepare`-Stellen, und alles darüber muss mit `async`/`await` arbeiten |
| `transaction(() => …)` | `db.batch([...])`. Transaktionen mit Logik dazwischen müssen umgeschrieben werden |
| Express | Hono (sehr ähnliche Routen-Syntax) |
| `addColumn` und Migrationen beim Start in `server/db.js` | SQL-Dateien unter `migrations/`, ausgeführt mit `wrangler d1 migrations apply` |
| Inhalte werden zur Laufzeit von der Platte gelesen (`server/content.js`, `fs.readdirSync`) | Beim Build in ein Modul gebündelt. Kleines Skript, das `content/` in eine JS/JSON-Datei schreibt |
| `public/` über `express.static` | Workers Static Assets |
| `localDay()` nutzt die Zeitzone des Containers (`TZ=Europe/Berlin`) | Workers laufen in UTC. `localDay()` muss mit `Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' })` rechnen, sonst springt „heute“ um Mitternacht falsch. Das gilt auch für `addDays` |
| `crypto.scryptSync` | Mit `nodejs_compat` prüfen, sonst PBKDF2 über WebCrypto (`crypto.subtle`). Bestehende Hashes beim nächsten Login umstellen |
| GitHub Action baut das Docker-Image | GitHub Action führt `wrangler deploy` aus |

**Daten mitnehmen:** Die SQLite-Datei vom Unraid mit `sqlite3 .dump` exportieren, das Schema angleichen und mit `wrangler d1 execute --file` importieren. Vorher einen Probelauf mit einer Kopie machen.

**Docker als Ausweichweg:** Wenn die Datenbankschicht hinter einer kleinen Schnittstelle steckt (z. B. `await db.all(sql, ...params)`), kann derselbe Code weiter mit SQLite in Docker laufen. Das ist sinnvoll, wenn man den Unraid-Betrieb behalten will.

---

## Offene Fragen

- Welche Domain soll es sein?
- Wer ist offiziell der Betreiber (für Datenschutzerklärung und Zustimmung)?
- Sollen Eltern untereinander etwas sehen, z. B. eine Klassen-Rangliste? Mein Vorschlag: erst einmal nicht. Das ist datenschutzfreundlicher und erzeugt keinen Druck.
- Sollen Familien eigene Inhalte (Vokabeln) anlegen können, oder bleiben die Inhalte für alle gleich und werden über GitHub gepflegt? Mein Vorschlag: für alle gleich, wie heute.

## Reihenfolge der Umsetzung

1. Familien im Datenmodell und Migration des bestehenden Haushalts (Schritt 1)
2. Eltern-Anmeldung, Sitzungen in der DB, Einladungscodes (Schritt 2)
3. Geräte koppeln und alle Kinder-Routen absichern, mit Tests zur Trennung (Schritt 3 + 5)
4. Betreiber-Bereich (Schritt 4)
5. Datenschutz-Seite, Zustimmung, Familie löschen (Schritt 6)
6. Tunnel einrichten, Pilot (Schritt 7)
7. Später, bei Bedarf: Stufe 2
