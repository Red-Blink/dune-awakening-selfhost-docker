# Webhook-Benachrichtigungen

**Status:** Aktuell | **Zuletzt aktualisiert:** Dezember 2026

> English version: [README.md](README.md)

Die Console kann eine Nachricht an Discord oder an einen beliebigen HTTPS-Endpunkt senden, wenn:

| Ereignis | Wann es gesendet wird |
|---|---|
| **Server-Neustart** | Ein Neustart ist abgeschlossen, egal ob manuell in der Console oder automatisch gestartet: geplanter Neustart, Neustart nach einem Game-Update, Wiederherstellung hängender Server, CLI oder Skript. Fehlgeschlagene Neustarts werden ebenfalls gemeldet. |
| **Karte gestartet / gestoppt** | Eine dynamische Karteninstanz (Landsraad, Dungeon, Story, Deep Desert, Social Hub …) wurde gestartet, konnte nicht starten oder wurde gestoppt, meist durch den Autoscaler. Standardmäßig aus. |
| **Game-Update verfügbar** | Die Steam-Prüfung findet einen neueren Dune: Awakening-Server-Build als den installierten. |
| **Console-Update verfügbar** | Auf GitHub ist eine neuere Dune-Docker-Version veröffentlicht. |
| **Tagesbericht** | Einmal am Tag zur gewählten Uhrzeit: Kartenstarts, Neustarts, Fehler und die am häufigsten gestarteten Karten der letzten 24 Stunden. Standardmäßig aus. |

Webhooks werden unter **Settings → Notifications** eingerichtet. Dafür ist weder eine Änderung an der `.env` noch ein Neustart nötig.

## Schnellstart mit Discord

1. In Discord **Servereinstellungen → Integrationen → Webhooks → Neuer Webhook** öffnen.
2. Den Kanal für die Nachrichten wählen und **Webhook-URL kopieren** klicken.
3. In der Console **Settings → Notifications** öffnen und **Add Webhook** klicken.
4. Den Typ **Discord** lassen und die URL in **Webhook URL** einfügen.
5. Unter **Events** die gewünschten Ereignisse einschalten, mit den Filtern eingrenzen und **Save Webhooks** klicken.
6. **Send Test** klicken. Im Kanal erscheint die Nachricht "Webhook test".

Es lassen sich bis zu 5 Webhooks anlegen, zum Beispiel ein Kanal für Neustarts und ein anderer für Updates.

### Discord-Details

- **Mention role (ID, optional):** Die Console kann eine Discord-Rolle anpingen. Die ID der Rolle in Discord kopieren (**Servereinstellungen → Rollen**, Rechtsklick auf die Rolle, **Rollen-ID kopieren**; der Entwicklermodus muss aktiv sein) und **On failures** (fehlgeschlagene Neustarts und Karten, die nicht starten) oder **Always** wählen. Nur diese Rolle wird angepingt; `@everyone` und `@here` in einem Kartennamen oder Grund pingen nie. Bei **Never** (Standard) wird nie gepingt. Sonst pingt eine Testnachricht die Rolle immer, damit man es prüfen kann.
- Nachrichten sind Discord-Karten ("Components V2") mit farbigem Akzentbalken: grün für einen erfolgreichen Neustart, rot für einen Fehler, gold für Updates und laufende Neustarts, türkis für laufende Karten, grau für gestoppte. Neustarts der Battlegroup, Updates und der Tagesbericht haben ein Banner; Karten zeigen ihr eigenes Bild, oder das Logo, wenn es keines gibt. Zeiten erscheinen in der Sprache und Ortszeit des jeweiligen Lesers, zum Beispiel "vor 2 Minuten". Als Absender erscheint "Dune Docker" mit dem Logo als Avatar. Discord lädt alle Bilder aus dem öffentlichen GitHub-Repository.
- **Karten teilen sich eine Nachricht.** Karten, die innerhalb von zehn Minuten starten, kommen in dieselbe Nachricht, höchstens sechs. Stoppt eine davon, wird die Nachricht aktualisiert, die ihren Start gemeldet hat, statt eine neue zu senden. Stopps von Karten, die keine Nachricht gemeldet hat, werden eigenständig gesendet. Eine Karte, die nicht starten konnte, bekommt immer eine eigene Nachricht.
- **Ein Neustart der Battlegroup ist eine einzige Nachricht**, die von Phase zu Phase aktualisiert wird (Stoppen, Dienste, Karten, Abschluss) und am Ende das Ergebnis zeigt. Die Console prüft alle 15 Sekunden, sehr kurze Phasen können deshalb fehlen. Webhooks mit **Only failed restarts** bekommen keine Fortschrittsnachricht.
- **Discord benachrichtigt nicht über aktualisierte Nachrichten.** Ein fehlgeschlagener Neustart wird deshalb zusätzlich als neue Nachricht gesendet, die auch die Rolle anpingen kann. Löscht jemand eine Nachricht in Discord, beginnt das nächste Ereignis eine neue.
- **Forum- und Medienkanäle** brauchen einen Thread: `?thread_id=<Thread-ID>` an die Webhook-URL anhängen. Ohne lehnt Discord die Nachricht ab (HTTP 400), und die Console zeigt den Fehler unter dem Webhook.
- Die Console sendet mit `wait=true`, damit Discord bestätigt, dass die Nachricht wirklich gespeichert wurde. Eine Nachricht, die Discord ablehnt, erscheint als Fehler statt als "zugestellt".
- **Console-Update**-Nachrichten haben einen Button **View release**, der das Release auf GitHub öffnet. Das ist ein Discord-Link-Button. Update-Nachrichten zeigen den Versionssprung, zum Beispiel `v1.4.69 ➜ v1.4.70`.
- Kartenlayout und Button brauchen den Parameter `with_components=true`, den die Console selbst anhängt. In einem Kanal angelegte Webhooks können diese Karten und Link-Buttons senden, aber keine interaktiven Buttons.

## Einstellungen

| Feld | Bedeutung |
|---|---|
| **Name** | Deine Bezeichnung für den Webhook, angezeigt in der Console und in Log-Zeilen. |
| **Type** | **Discord** sendet eine Discord-Karte (siehe [Discord-Details](#discord-details)). **Generic JSON** sendet den unten beschriebenen JSON-Body. |
| **Webhook URL** | HTTPS ist erforderlich. Verwende für Discord den Host `discord.com` mit dem Pfad `/api/webhooks/{id}/{token}`. Pfade mit Versionsnummer wie `/api/v10/` sind ebenfalls zulässig. Nach dem Speichern wird die URL nie wieder angezeigt. Feld leer lassen, um die gespeicherte URL zu behalten, oder eine neue eintragen, um sie zu ersetzen. |
| **Signing secret (optional)** | Nur für Generic JSON. Signiert jede Nachricht, damit der Empfänger sie prüfen kann; siehe [Nachrichten prüfen](#nachrichten-prüfen-signaturschlüssel). Wird nach dem Speichern nie wieder angezeigt. |
| **Enabled** | Schaltet den Webhook ab, ohne ihn zu löschen. |
| **Server restarts** | **Server restart** schaltet das Ereignis ein. **Scope**: Battlegroup, Maps (einzelne Karten und Sietches) und/oder Services (Standard: nur Battlegroup). **Trigger**: Manual (Console, CLI) und/oder Automatic (Zeitplan, Spiel-Update, Wiederherstellung). **Only failed restarts** meldet erfolgreiche Neustarts nicht. |
| **Map instances** | **Map started** und **Map stopped** schalten die Ereignisse ein (standardmäßig aus). **Map types**: welche Kartenarten (siehe [Karteninstanzen](#karteninstanzen)). **Trigger**: Manual und/oder Automatic (Autoscaler, Always On, Deep Desert). |
| **Updates** | **Game update available** und **Console update available**. |
| **Daily Report** | **Daily Report** schaltet das Ereignis ein. **Time** und **Timezone**: wann er gesendet wird. Voreingestellt ist die Zeitzone deines Browsers; die Sommerzeit wird berücksichtigt. |
| **Mention role** / **Mention the role** | Nur Discord, siehe [Discord-Details](#discord-details). |
| **Update check interval (minutes)** | Wie oft die Console für Webhooks nach Game- und Console-Updates sucht (30 bis 1440, Standard 60). |

Unter jedem Webhook zeigt die Console, ob die letzte Nachricht zugestellt wurde, und wenn nicht, den HTTP-Status oder Fehler. Diese Anzeige liegt nur im Speicher und wird bei einem Neustart der Console zurückgesetzt.

## Wann Nachrichten ausgelöst werden

### Server-Neustarts

Jeder Neustart wird bereits im Restart-Journal festgehalten (`runtime/generated/restart-history.jsonl`, in der Console als Restart History sichtbar). Die Console liest alle 15 Sekunden neue Einträge und sendet pro Eintrag eine Nachricht. Das deckt Neustarts aus der Console, durch den Neustart-Zeitplan, durch ein Game-Update, durch die automatische Wiederherstellung und von der Kommandozeile ab.

Das Feld **Trigger** in jeder Nachricht sagt, was den Neustart ausgelöst hat:

| Trigger | Herkunft |
|---|---|
| Manual (Console) | Von einem Admin in der Console gestartet. |
| Automatic (scheduled restart) | Der Neustart-Zeitplan. |
| Game update | Der Neustart, der ein Game-Update einspielt, egal ob aus der Console, über die CLI oder durch automatische Updates gestartet. |
| Automatic (recovery) | Automatische Wiederherstellung hängender Game-Server. |
| Runtime (CLI or script) | Ein Game-Farm-Neustart von der Kommandozeile oder aus einem Skript. |

Hinweise:

- Beim ersten Einrichten werden ältere Journal-Einträge **nicht** gesendet. Gemeldet werden nur Neustarts, die ab dann abgeschlossen werden.
- Ist die Console selbst nicht erreichbar, während ein Neustart endet (zum Beispiel bei einem Console-Update), wird die Nachricht gesendet, sobald sie wieder läuft. Neue Neustarts werden in der Warteschlange des Webhooks gespeichert, bevor etwas gesendet wird; stoppt die Console mitten im Senden, geht also nichts verloren. Im ungünstigsten Fall wird die eine Nachricht, die gerade unterwegs war, doppelt gesendet.
- Jede Nachricht geht an den Webhook so, wie er in diesem Moment eingestellt ist. Wird ein Webhook deaktiviert, entfernt oder für Neustarts abbestellt, während noch Nachrichten gesendet werden, werden die restlichen nicht mehr gesendet.
- Jeder Webhook erhält seine Nachrichten in der Reihenfolge, in der die Neustarts endeten.
- Kann eine Nachricht wegen eines **vorübergehenden** Problems nicht zugestellt werden (keine Antwort, Zeitüberschreitung, HTTP `408`, `429` oder `5xx`), wartet sie in einer Warteschlange dieses Webhooks und wird einmal pro Minute erneut versucht, weiterhin in der richtigen Reihenfolge, bis sie durchgeht. Pro Webhook werden bis zu 20 Nachrichten aufbewahrt; darüber hinaus fallen die ältesten weg. Die Warteschlange wird verworfen, wenn der Webhook deaktiviert, entfernt oder nicht mehr für Neustarts abonniert ist, und wenn sich seine URL oder sein Typ ändert: Wartende Nachrichten waren für das alte Ziel gedacht und werden nicht umgeleitet.
- Jede **andere** Antwort, etwa `400`, `401`, `403` oder `404` (zum Beispiel weil der Discord-Webhook gelöscht wurde), behebt sich nicht von selbst. Diese Nachricht wird verworfen, der Fehler unter dem Webhook angezeigt und protokolliert, und spätere Neustarts werden normal gesendet.

### Karteninstanzen

Dynamische Karteninstanzen (Landsraad-Aktivitäten, Dungeons, Story-Instanzen, Deep Desert, Social Hubs und mehr) werden bei Bedarf gestartet und gestoppt, meist vom Autoscaler. Jeder Start, jeder fehlgeschlagene Start und jeder Stopp wird von `spawn-server.sh` und `despawn-server.sh` in `runtime/generated/map-instance-history.jsonl` geschrieben. Die Console folgt diesem Journal genauso wie dem Neustart-Journal (alle 15 Sekunden, ohne ältere Einträge nachzuholen, mit Wiederholung und Warteschlange wie bei Neustarts).

| Nachricht | Wann |
|---|---|
| **Map started** | Der Server-Container der Karte wurde gestartet. |
| **Map failed to start** | Der Start schlug fehl, nachdem der Container angelegt wurde (gehört zum Ereignis **Map started**, rot, zählt bei Rollen-Erwähnungen als Fehler). |
| **Map stopped** | Der Server-Container der Karte wurde entfernt. Als Grund steht **Idle shutdown** (keine Spieler), **Forced stop** oder **Stopped**. |

Das Feld **Trigger** sagt, wer es ausgelöst hat: **Automatic (autoscaler)**, **Automatic (Always On)** (Map-Modi), **Automatic (Deep Desert)**, **Manual (Console)** oder **Runtime (CLI or script)**. Neustarts der dauerhaft laufenden Server Hagga Basin und Overland sind Server-Neustarts, keine Karteninstanz-Ereignisse.

Kartentypen für den Filter **Map types**:

| Typ | Karten |
|---|---|
| Landsraad | Die beiden Landsraad-Aktivitäten (Ruins of Tsimpo, Wind Pass) |
| Dungeon | Dungeons und Ecolabs (The Old Quarry, Wreck of Hephaestus, Radiation Lab …) |
| Story | Story- und DLC-Instanzen |
| Deep Desert | Deep Desert |
| Polar Sink | Polar Sink |
| Social Hub | Arrakeen, Harko Village |
| Overland | Weitere Overland-Instanzen |
| Event | Saisonale Events |
| Other | Alles andere, zum Beispiel Karten aus einem neuen Spiel-Update |

### Updates

Die Console nutzt dieselben Update-Prüfungen wie die Seite **Updates**. Hat diese Seite kürzlich geprüft, wird das zwischengespeicherte Ergebnis verwendet; sonst läuft die Prüfung live (SteamCMD für das Spiel, GitHub für die Console). Die erste Prüfung läuft etwa zwei Minuten nach dem Start der Console, danach einmal pro **Update check interval**. Wird ein geändertes Intervall gespeichert oder ein Update-Ereignis eingeschaltet, läuft die nächste Prüfung sofort.

Jede neue Version wird pro Webhook einmal gemeldet:

- Ein Webhook, der hinzukommt, während schon ein Update aussteht, bekommt es bei der nächsten Prüfung trotzdem.
- Schlägt eine Zustellung fehl, wird sie bei der nächsten Prüfung (einmal pro **Update check interval**) wiederholt, bis sie klappt. Das gilt auch für dauerhafte Fehler wie `404`: Update-Nachrichten blockieren nichts, und sobald der Webhook unter derselben URL repariert ist, kommt das ausstehende Update bei der nächsten Prüfung an.
- Eine Version gilt erst als gemeldet, wenn sie das aktuelle Ziel des Webhooks erreicht hat. Ändert sich die URL, während eine Update-Nachricht gesendet wird, bekommt die neue URL sie trotzdem.
- Ändert sich bei einem Webhook die URL oder der Typ, gilt er als neues Ziel: Ein ausstehendes Update wird sofort dorthin gesendet.
- Ist das Update installiert und meldet die Prüfung "kein Update", wird der Vermerk gelöscht, sodass die nächste neue Version wieder gemeldet wird.

Update-Nachrichten sagen nur, dass ein Update **verfügbar** ist. Installieren und den anschließenden Neustart erledigst weiterhin du oder die automatischen Updates. Dieser Neustart erscheint dann als eigene Nachricht **Server-Neustart** mit dem Trigger **Game update**.

### Tagesbericht

Der Bericht entsteht aus dem Neustart-Journal und dem Karten-Journal. Er umfasst die 24 Stunden vor der gewählten Uhrzeit und den ganzen Server: Die Filter des Webhooks für Kartentyp, Scope und Trigger gelten hier nicht. **Failures** zählt fehlgeschlagene Neustarts und Karten, die nicht starten konnten; **restarts** zählt die erfolgreichen, auch die einzelner Karten und Dienste.

- Den Bericht einzuschalten oder seine Uhrzeit zu ändern sendet nie sofort einen. Der erste Bericht kommt beim nächsten Erreichen dieser Uhrzeit.
- Ist die Console zu dieser Zeit aus oder der Webhook nicht erreichbar, wird der Bericht noch innerhalb einer Stunde gesendet. Danach entfällt er bis zum nächsten Tag.

## Format für Generic JSON

Webhooks vom Typ **Generic JSON** erhalten einen `POST` mit `content-type: application/json`:

```json
{
  "source": "dune-docker",
  "id": "serverRestart:runtime-4242-2026-11-28T04:00:00Z",
  "event": "serverRestart",
  "title": "Server restarted",
  "message": "Battlegroup: Scheduled restart",
  "timestamp": "2026-11-28T04:00:00Z",
  "sentAt": "2026-11-28T04:00:12Z",
  "fields": {
    "Trigger": "Automatic (scheduled restart)",
    "Scope": "Battlegroup",
    "Result": "Succeeded",
    "Duration": "3m 0s"
  },
  "data": {
    "id": "runtime-4242-2026-11-28T04:00:00Z",
    "startedAt": "2026-11-28T03:57:00Z",
    "finishedAt": "2026-11-28T04:00:00Z",
    "durationSeconds": 180,
    "scope": "battlegroup",
    "target": "Battlegroup",
    "map": "",
    "partitionId": "",
    "source": "Scheduled",
    "reason": "Scheduled restart",
    "result": "Succeeded"
  },
  "footer": "Dune Docker v1.4.69"
}
```

| `event` | `fields` | `data` |
|---|---|---|
| `serverRestart` | Trigger, Scope, Result, Duration | Der Eintrag aus der Restart History, wie oben. |
| `mapStarted`, `mapStopped` | Map type, Trigger, Reason | `id`, `at`, `action` (`started`, `start-failed`, `stopped`), `map`, `mapName`, `category`, `partitionId`, `label`, `source`, `reason` |
| `gameUpdate` | Installed build, New build | `installed`, `latest` |
| `consoleUpdate` | Installed version, New version | `installed`, `latest`, `releaseUrl` |
| `dailyReport` | Map starts, Restarts, Failures | `from`, `to`, `mapsStarted`, `restarts`, `failures`, `topMaps` (`name`, `count`; höchstens drei) |
| `test` | keine | `{}` |

- `id` kennzeichnet das Ereignis und bleibt bei einem erneuten Zustellversuch gleich; ein Empfänger kann damit Doppelte erkennen: `serverRestart:<Neustart-ID>`, `mapStarted:<Eintrags-ID>`, `mapStopped:<Eintrags-ID>`, `gameUpdate:<Build>`, `consoleUpdate:<Version>`, `dailyReport:<Zeitpunkt>`, `test:<zufällig>`.
- `timestamp` ist der Zeitpunkt des Ereignisses (bei einem Neustart: sein Ende). `sentAt` wird bei jedem Zustellversuch neu gesetzt; eine wiederholte Neustart-Nachricht kann Stunden jünger sein als ihr `timestamp`.

Eine Antwort mit `2xx` gilt als zugestellt. Weiterleitungen werden nicht verfolgt. Die Anfrage bricht nach 10 Sekunden ab. Bei HTTP `429` wartet die Console die Zeit aus `Retry-After` ab (höchstens 30 Sekunden; 2 Sekunden, wenn der Header fehlt) und versucht es noch einmal.

Titel und Feldnamen sind auf Englisch, wie die restliche Console.

## Nachrichten prüfen (Signaturschlüssel)

Ein **Generic JSON**-Webhook kann einen optionalen **Signing secret** haben (16 bis 256 Zeichen). Er wird genau so verwendet, wie er eingegeben wurde, und darf nicht mit Leerzeichen beginnen oder enden; die Console lehnt so einen Wert ab, statt ihn zu kürzen, damit die Kopie beim Empfänger immer passt. Die Console schickt dann bei jeder Nachricht diesen Header mit:

```
X-DuneDocker-Signature: sha256=<Hex-HMAC-SHA256 über den unveränderten Request-Body, mit dem Schlüssel>
```

Der Empfänger berechnet denselben HMAC über den **unveränderten** Body (vor dem Parsen des JSON) und vergleicht ihn in konstanter Zeit. Um alte, wiederholt eingespielte Nachrichten abzulehnen, sollte er zusätzlich prüfen, ob `sentAt` im Body aktuell ist (es ist von der Signatur abgedeckt). `timestamp` eignet sich dafür nicht: Eine wiederholte Neustart-Nachricht behält den Zeitpunkt, an dem der Neustart endete. Um doppelt zugestellte Nachrichten zu erkennen, die verarbeiteten `id`s merken. Beispiel in Node.js:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

function isGenuine(rawBody, header, secret) {
  const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`);
  const received = Buffer.from(String(header || ""));
  return received.length === expected.length && timingSafeEqual(received, expected);
}
```

Wie die URL wird auch der Schlüssel nach dem Speichern nie wieder angezeigt. Feld leer lassen, um ihn zu behalten, oder **Remove signing secret** anhaken, um nicht mehr zu signieren. Discord-Webhooks haben nie einen Schlüssel, weil Discord eigene Header ignoriert: Wird ein Generic-Webhook auf Discord umgestellt, wird sein Schlüssel entfernt, und beim Zurückstellen braucht er einen neuen.

## Sicherheit und Daten

- Webhook-Einstellungen lassen sich nur mit den Berechtigungen `settings:read` und `settings:write` lesen und ändern. API-Keys haben darauf keinen Zugriff.
- Eine Webhook-URL enthält ihre eigene Zugangsberechtigung (bei Discord das Token am Ende). Sie wird mit Dateirechten `0600` in `runtime/generated/webhook-settings.json` gespeichert und nie an den Browser zurückgegeben. Die Console zeigt nur einen kurzen Hinweis wie `discord.com/…abcd`. Signaturschlüssel werden genauso gespeichert und ebenfalls nie zurückgegeben.
- Nur öffentliche HTTPS-Ziele sind zulässig. Bei jeder Zustellung prüft die Console die DNS-Adressen für die Verbindung und lehnt das Ziel ab, sobald eine Adresse nicht öffentlich ist.
- In Discord-Nachrichten sind Erwähnungen abgeschaltet, ein Map-Name oder Neustartgrund kann also nie `@everyone` anpingen.
- Der Zustellstand, einschließlich Neustart-Nachrichten, die auf einen erneuten Versuch warten, liegt in `runtime/generated/webhook-state.json`. Beide Dateien sind Teil der System-Backups. Nach einer Wiederherstellung übernimmt die Console die wiederhergestellten Einstellungen innerhalb von 15 Sekunden.
- Speichern und Test-Versand werden im Audit-Log der Console vermerkt (`settings.webhooks-updated`, `settings.webhook-test`), ohne die URLs.

## API

| Methode und Pfad | Berechtigung | Zweck |
|---|---|---|
| `GET /api/settings/webhooks` | `settings:read` | Einstellungen, Grenzen und letzte Zustellung pro Webhook. URLs und Signaturschlüssel sind nie enthalten (stattdessen `hasUrl`, `urlHint`, `hasSigningSecret`). |
| `POST /api/settings/webhooks` | `settings:write` | Ersetzt alle Webhooks. Body: `{ "updateCheckMinutes": 60, "webhooks": [{ "id"?, "name", "type", "url"?, "signingSecret"?, "enabled", "events", "restartScopes", "restartTriggers", "restartFailuresOnly", "mapCategories", "mapTriggers", "discordMentionRoleId", "discordMentionOn" }] }`. `url` oder `signingSecret` bei einer bestehenden `id` weglassen, um den gespeicherten Wert zu behalten; `"signingSecret": ""` entfernt den Schlüssel. Weitere Felder: `restartScopes` (`battlegroup`, `map`, `service`), `restartTriggers` / `mapTriggers` (`manual`, `automatic`), `restartFailuresOnly`, `mapCategories` (`landsraad`, `dungeon`, `story`, `deepDesert`, `polarSink`, `socialHub`, `overland`, `event`, `other`), `discordMentionRoleId`, `discordMentionOn` (`never`, `failures`, `always`); `events` (`serverRestart`, `mapStarted`, `mapStopped`, `gameUpdate`, `consoleUpdate`). Ein fehlender Filter behält seinen Standard; Einstellungen mit dem älteren Schalter `includeMapRestarts` gelten als alle Bereiche (an) bzw. nur Battlegroup (aus). |
| `POST /api/settings/webhooks/test` | `settings:write` | Sendet eine Testnachricht an einen gespeicherten Webhook. Body: `{ "id": "<webhook id>" }`. |

## Fehlersuche

| Symptom | Was prüfen |
|---|---|
| "Discord webhook URL must look like …" | Die URL in Discord erneut über **Webhook-URL kopieren** holen. Sie muss `/api/webhooks/<id>/<token>` enthalten. |
| Letzte Zustellung zeigt HTTP 401 oder 404 | Der Discord-Webhook wurde gelöscht oder sein Token zurückgesetzt. Neustart-Nachrichten mit dieser Antwort werden verworfen; ausstehende Update-Nachrichten werden bei jeder Prüfung erneut versucht. Einen neuen Webhook anlegen und die neue URL eintragen; ausstehende Updates gehen dann sofort dorthin. |
| Letzte Zustellung zeigt HTTP 400 bei einem Discord-Webhook | Meist ein Forum- oder Medienkanal ohne Thread. `?thread_id=<Thread-ID>` an die URL anhängen. |
| Letzte Zustellung zeigt HTTP 429 | Discord hat den Webhook gedrosselt. Die Nachrichten gehen von selbst weiter; einen Webhook möglichst nicht mit vielen Tools teilen. |
| Generischer Empfänger lehnt die Signatur ab | Den HMAC über den unveränderten Body berechnen, genau wie empfangen, nicht über neu serialisiertes JSON, und den kompletten Header-Wert samt Präfix `sha256=` vergleichen. |
| Keine Neustart-Nachrichten | Prüfen, ob der Webhook **Enabled** ist und **Server restart** angehakt hat. Map- oder Dienst-Neustarts brauchen **Maps** oder **Services** unter **Scope**. Neustarts, die vor dem Einrichten endeten, werden nicht gesendet. |
| Keine Update-Nachrichten | Die erste Prüfung abwarten (etwa zwei Minuten nach dem Start der Console, danach pro Intervall). Die Seite Updates prüfen: Schlägt dort die Prüfung fehl, kann keine Update-Nachricht gesendet werden. Im Console-Log steht dann `Webhook gameUpdate check failed` oder `Webhook consoleUpdate check failed` mit dem Grund. |
| Nachrichten in der falschen Sprache | Nachrichten sind auf Englisch, wie die restliche Console. |
