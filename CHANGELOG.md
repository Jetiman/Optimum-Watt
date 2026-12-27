# Changelog

Die Release-Beschreibung auf GitHub wird automatisch aus dem jeweiligen
Abschnitt hier erzeugt (siehe `.github/workflows/release.yml`).

## v0.6.2 – Geräteliste im neuen Design aufgeräumt

### Geändert
- Im neuen Design ist der Knopf „Auto“ in der Geräteliste weg. Zurück auf
  Automatik geht es mit einem Tipp auf das Gerät.
- Die Leistung steht am Handy jetzt auch bei Geräten, die von Hand
  geschaltet sind.

## v0.6.1 – Startfehler behoben, neues Design zum Ausprobieren

### Neu
- Neues Design für die Seite und beide Karten, kompakt und für Handy und
  Rechner gemacht. Einschalten unter „Einstellungen“ → „Neues Design
  ausprobieren“. Das bisherige bleibt Standard, zurück geht es jederzeit
  in den Einstellungen des neuen Designs.
- Im neuen Design lassen sich Geräte durch Ziehen umsortieren, am Handy
  nach kurzem Gedrückthalten.

### Geändert
- Der Rahmen um die Seite in der Seitenleiste ist weg, die Geräte haben
  dadurch mehr Platz.

### Behoben
- Nach dem Update von v0.4.9 oder älter startete Optimum Watt unter Home
  Assistant 2026.12 nicht, der Eintrag in der Seitenleiste fehlte. Geräte
  und Einstellungen sind dabei nicht verloren gegangen.
- Die Mindestlaufzeit steht nur noch beim Gerät, solange sie gilt, also
  nicht bei Geräten, die von Hand ausgeschaltet sind.

## v0.6.0 – „Jetzt an für“, Störungsmeldung und Grenze für den Speicher

### Neu
- „Jetzt für X Stunden an“: Über ⏱ läuft ein Gerät für eine gewählte Zeit
  und geht danach von selbst zurück auf Auto. Auch als Service
  optimum_watt.turn_on_for.
- Einstellung „Max. Entladung des Speichers“ (Standard 100 W): Geräte mit
  Basis „Überschuss“ laufen nicht mehr aus dem Speicher weiter.
- Entität „Störung“ meldet ausgefallene Sensoren und nicht erreichbare
  Schalter, z. B. für eine Nachricht aufs Handy.
- Die große Karte zeigt bei jedem Gerät die Laufzeit von heute.

### Geändert
- Mit eingetragenem Speicherleistungs-Sensor gilt die Entlade-Grenze von
  100 W sofort nach dem Update. Wer das bisherige Verhalten will, stellt
  0 ein.
- Services akzeptieren den Gerätenamen statt der Geräte-ID; die ID steht
  jetzt im Formular „Bearbeiten“.

### Behoben
- Leistungssensoren in kW werden in Watt umgerechnet. Wer Gerätewerte
  deshalb in kW eingetragen hat, muss sie auf Watt umstellen.

## v0.5.0 – Wartegrund in den Karten, zuverlässigere Regelung

### Neu
- Beide Karten zeigen bei wartenden Geräten den Grund an, z. B. „wartet:
  400 W fehlen“ oder „wartet: Speicher erst ab 80 % (jetzt 62 %)“.

### Geändert
- Der Sensor-Timeout erkennt jetzt auch einen Einspeise-Sensor, der auf
  einem alten Wert eingefroren ist. Den Timeout deutlich länger wählen als
  den Meldeabstand des Sensors.
- Vor dem nächsten Einschalten wird auf einen neuen Messwert gewartet
  (höchstens 2 Minuten), damit bei langsamen Zählern nicht zwei Geräte auf
  denselben Überschuss einschalten.
- Der Service add_device bietet auch input_boolean, light und fan an und
  lehnt 0 W Leistungsbedarf ab.

### Behoben
- Ein nicht erreichbarer Schalter blockiert die anderen Geräte und die
  Sicherheitsabschaltung nicht mehr.
- Einschalt-Verzögerungen laufen bei ausgeschalteter Automatik, während
  einer Schaltzeit oder bei Sensorausfall nicht mehr im Hintergrund weiter;
  das Gerät schaltet danach nicht mehr sofort ein.
- Die Laufzeit des Tages bleibt nach einem Neustart erhalten, der
  Pflichtlauf startet dadurch nicht mehr doppelt.
- Eine ausgeschaltete Automatik gilt ab dem ersten Moment nach dem
  Neustart.
- Die Mindestlaufzeit pro Aktivierung beginnt um Mitternacht nicht mehr von
  vorn.
- Karten zeigen nach dem Neuladen der Integration oder einem Neustart
  wieder aktuelle Werte.
- Leere Felder für Leistungsbedarf und Verzögerungen werden nicht mehr als
  0 gespeichert, eine geleerte Hysterese wird übernommen und Fehler beim
  Speichern werden angezeigt.
- Ein Gerät mit Basis „Überschuss vor Speicherladung“ schaltet sich nicht
  mehr selbst ab, wenn der Speicher mit fester Leistung lädt.

## v0.4.9 – Überschuss in der Schnellsteuerung

### Neu
- **Neue Option `show_surplus` für die Schnellsteuerung-Karte:** blendet
  den aktuellen Überschuss in der Kopfzeile ein (auch im visuellen Editor
  schaltbar).

## v0.4.8 – Schnellsteuerung-Karte

### Neu
- **Neue kompakte Dashboard-Karte `custom:optimum-watt-control-card`.**
  Zeigt pro Gerät Status, Restzeit bis zur nächsten Schaltung und die
  Buttons Auto / An / Aus, dazu einen Umschalter für die globale
  Automatik. Optional lässt sich „Regelung aus" einblenden
  (`show_disabled`). Bearbeiten, Löschen und Sortieren bleiben der großen
  Karte vorbehalten.
- **Neue Option `show_power` für die Schnellsteuerung-Karte:** zeigt hinter
  dem Gerätenamen den aktuellen Verbrauch an, gelesen aus dem ersten
  zusätzlichen Sensor des Geräts mit Einheit W oder kW.
- **Neue Option `show_controls` (Standard an):** mit `false` zeigt die
  Schnellsteuerung-Karte nur an – ohne Auto/An/Aus-Buttons, der
  Automatik-Umschalter ist dann nicht klickbar. Auch im visuellen Editor
  einstellbar.

## v0.4.7 – Parallele Verzögerungen (einstellbar), statt fest nacheinander

### Geändert
- **Mehrere Geräte zählen ihre Ausschaltverzögerung jetzt immer gleichzeitig
  herunter, nicht mehr erst eines nach dem anderen.** Bisher ging die
  Abschaltprüfung davon aus, dass ein niedriger priorisiertes Gerät erst
  wirklich abgeschaltet hat, bevor ein höher priorisiertes überhaupt einen
  eigenen Timer bekam – sichtbar z. B. als „nur ein Gerät zeigt einen
  Countdown, obwohl mehrere zu viel ziehen". Jetzt bewertet jedes Gerät
  seine eigene Schwelle unabhängig von den anderen, läuft sein Timer also
  parallel mit. Geschaltet wird am Ende trotzdem weiterhin nur ein Gerät
  nach dem anderen (LIFO von unten nach oben) – mit einer Pause dazwischen,
  damit zwischen zwei Schaltungen ein frischer Messwert reinkommt. Hat sich
  die Lage dadurch schon erledigt, bricht ein wartendes Gerät seinen Timer
  wieder ab, statt unnötig mit abzuschalten. Die Einschaltseite kannte
  dieses Parallel-Verhalten bereits, läuft jetzt aber nach demselben,
  einfacheren Prinzip.
- **Die Pause zwischen zwei Schaltvorgängen ist jetzt einstellbar** (bisher
  fest 10 Sekunden) – neues Feld **„Zeit zwischen Schaltungen"** unter
  „Einstellungen".
- **Neu: Unter „Einstellungen" lässt sich zwischen „Parallel" (Standard,
  s. o.) und „Nacheinander" (das bisherige, klassische Verhalten) wählen.**
  Im Modus „Nacheinander" bekommt ein Gerät seine eigene Verzögerung erst,
  sobald die höher- (beim Einschalten) bzw. niedriger priorisierten (beim
  Ausschalten) Geräte bereits mit eingerechnet sind – es laufen also nie
  mehr Verzögerungen gleichzeitig, als der Überschuss gerade für alle
  zusammen hergibt.

## v0.4.6 – Kein falscher „schaltet ein"-Countdown mehr nach externem Ausschalten

### Behoben
- **Ein ausgeschaltetes Gerät zeigte „schaltet in … ein" bzw. dauerhaft
  „schaltet in 0 s ein", obwohl gar nichts anstand.** Wurde ein Relais
  von außen geschaltet (Boiler-Thermostat, Shelly, Taster, andere
  Automatisierung), während für das Gerät gerade ein Abschalt-Timer lief,
  blieb dieser Timer bestehen. Die Karte zeigte ihn dann als
  Einschalt-Countdown an und zählte ihn bis 0 s herunter. Jetzt werden
  alle laufenden Timer gelöscht, sobald ein Gerät von außen ein- oder
  ausgeschaltet wird. Außerdem zeigt die Karte bei einem ausgeschalteten
  Gerät nur noch den Einschalt-Timer und bei einem laufenden nur noch den
  Abschalt-Timer.

## v0.4.5 – Laufende Geräte schalten nicht mehr ständig ein und aus

### Behoben
- **Ein laufendes Gerät bekam einen Abschalt-Timer, obwohl es sich selbst
  trug, und schaltete dadurch endlos aus und wieder ein.** Bei der Basis
  „Überschuss" (und „Überschuss vor Speicherladung") war der Verbrauch des
  Geräts im gemessenen Überschuss schon abgezogen, die Abschaltschwelle
  wurde aber trotzdem mit der vollen Leistung des Geräts verglichen. Mit
  Hysterese 0 W lief deshalb bei jedem Überschuss unterhalb der
  Geräteleistung ein Abschalt-Timer: Gerät aus, Überschuss steigt wieder,
  Gerät an – im Wechsel. Sichtbar war das z. B. als „Warmwasser 2 ist an,
  Warmwasser 1 wartet noch" oder als alle Geräte aus, obwohl genug
  Überschuss da war. Jetzt wird die eigene Leistung des Geräts wieder
  hinzugerechnet: Es schaltet nur noch ab, wenn es ohne sich selbst nicht
  mehr gedeckt wäre. Die Basis „Produktion" ist nicht betroffen.

## v0.4.4 – „Schalter nicht erreichbar" bleibt nicht mehr kleben

### Behoben
- **Ein Gerät blieb rot mit „⚠ Schalter nicht erreichbar" markiert, obwohl
  der Schalter längst wieder da war.** War die Schalter-Entität einmal
  kurz nicht verfügbar (Relais-Neustart, WLAN-Aussetzer), wurde die
  Markierung nur beim nächsten *aktiven* Schaltbefehl zurückgesetzt.
  Geräte, die Optimum Watt gerade nur hält (z. B. Pool-Pumpe im
  Pflichtlauf), bekamen nie einen solchen Befehl – die Warnung blieb
  dauerhaft stehen. Jetzt wird bei jedem Zyklus geprüft, ob die Entität
  wieder erreichbar ist, und die Markierung entsprechend gesetzt.

## v0.4.3 – Regelung kann nicht mehr hängenbleiben

### Behoben
- **Ein zäher Schalter konnte die ganze Regelung dauerhaft einfrieren.**
  Der Schaltbefehl lief bisher „blocking" – er wartete, bis das Gerät
  wirklich reagiert. Ein wackeliges Relais (z. B. ein Shelly, der gerade
  neu startet) konnte dieses Warten unbegrenzt hängen lassen, ohne
  Fehlermeldung. Dann standen **alle** Geräte still, mit „schaltet in 0 s
  ein" o. Ä. Jetzt wird nur noch der Befehl abgeschickt; ob er gewirkt
  hat, prüft der nächste Zyklus. Ein nicht erreichbares Gerät wird als
  „Schalter nicht erreichbar" markiert, der Rest läuft weiter.
- Der Abbrechen-Button hat wieder einen sichtbaren Hintergrund.

### Neu
- Reagiert die Regelung länger als ~45 s nicht, zeigt die Karte oben
  eine Warnung mit Hinweis zum Neuladen.
- **Diagnose-Download** (Integrationseinstellungen → ⋯) mit dem internen
  Timer-Zustand pro Gerät – hilft beim Einkreisen solcher Fälle.

## v0.4.2 – Aufgeräumtes Geräte-Formular

### Geändert
- Das „Gerät anlegen / bearbeiten"-Formular ist in **Abschnitte**
  gegliedert (Grunddaten, Schwelle & Regelung) und die langen
  Erklärtexte stecken jetzt hinter einem **ⓘ zum Aufklappen** statt
  dauerhaft sichtbar zu sein.
- **Zusätzliche Sensoren**, **Schaltzeiten** und **Erweitert** sind
  eigene einklappbare Abschnitte mit Anzahl-Badge; sie öffnen sich beim
  Bearbeiten automatisch, wenn schon Einträge vorhanden sind.
- **Mindest-Speicher-Ladestand** ist unter „Erweitert" gewandert.
- Pflichtfelder mit `*` markiert, etwas mehr Luft, größere Eingabefelder.

### Behoben
- „Mindest-Speicher-Ladestand" ließ sich über 100 % hinaus eintragen –
  wird jetzt auf 0–100 % begrenzt.

## v0.4.1 – Nicht nur `switch`-Entitäten

### Behoben
- Beim Anlegen eines Geräts ließ sich nur eine `switch.*`-Entität wählen.
  Jetzt sind auch **`input_boolean`, `light` und `fan`** möglich –
  geschaltet wird generisch über `homeassistant.turn_on` / `turn_off`,
  das an die jeweilige Entität weiterreicht. Praktisch z. B. für einen
  `input_boolean` zum Testen.

## v0.4.0 – Schaltzeiten pro Gerät

### Neu
- **Schaltzeiten.** Pro Gerät lassen sich beliebig viele wiederkehrende
  Zeitfenster anlegen (im „Gerät bearbeiten"-Formular → „Schaltzeiten" →
  „+ Schaltzeit"). Ein Fenster hat Von-/Bis-Uhrzeit, aktive Wochentage
  und eine feste Aktion: **Auto**, **An**, **Aus** oder **Regelung aus**.
  Solange ein Fenster aktiv ist, überschreibt seine Aktion den normal
  gewählten Modus des Geräts – z. B. „Mo–Fr 22:00–06:00 → Aus" oder
  „Sa–So ganztags → Auto". Fenster über Mitternacht (22:00–06:00) sind
  erlaubt; überlappen sich zwei, gewinnt das zuletzt angelegte.
- In der Karte steht bei einem Gerät, dessen Modus gerade von einer
  Schaltzeit bestimmt wird, „⏱ Schaltzeit".
- Auch als Feld `schedules` im Service `optimum_watt.add_device` (Liste
  von `{start, end, days, action}`; `days` = 0–6, Montag = 0).

## v0.3.2 – Hängender Schalter-Aufruf blockiert nicht mehr alles

### Behoben
- **Ein zäh antwortendes Gerät konnte die komplette Regelung dauerhaft
  einfrieren.** Reagierte ein Schalter (z. B. ein WLAN-Relais nach einem
  kurzen Netzwerk-Aussetzer) auf `switch.turn_on`/`turn_off` nicht mit
  Erfolg oder Fehler, sondern gar nicht, wartete Optimum Watt endlos
  darauf – ohne Fehlermeldung im Log, denn nichts ist fehlgeschlagen, es
  hing nur fest. Alle Geräte blieben dabei auf ihrem letzten Stand
  eingefroren, z. B. dauerhaft „schaltet in 0 s ein".
  Schaltbefehle haben jetzt ein Zeitlimit (10 s); danach wird das Gerät
  als „Schalter nicht erreichbar" markiert und die Regelung läuft für
  alle anderen Geräte normal weiter.
- Ein bereits hängender Zustand lässt sich auch ohne Update beheben:
  Einstellungen → Geräte & Dienste → Optimum Watt → „Neu laden".

## v0.3.1 – Netz-Ladung des Speichers zählt nicht als Überschuss

### Behoben
- **Basis „Überschuss vor Speicherladung" blieb an, wenn der Speicher aus
  dem Netz lädt.** Lud die Batterie z. B. mit 6 kW, davon 5,9 kW aus dem
  Netz, wurde das als Überschuss gewertet und die Geräte liefen weiter –
  auf bezahltem Netzstrom. Jetzt wird der aus dem Netz stammende Anteil
  der Speicherladung abgezogen.

### Neu
- Einstellung **„Max. Netz-Ladung des Speichers (W)"** (Standard 100).
  Lädt der Speicher mehr als diesen Wert aus dem Netz, schalten Geräte
  mit Basis „Überschuss vor Speicherladung" ab. `0` = aus (altes
  Verhalten: jede Speicherladung zählt als Überschuss).
- In der Karte steht bei den betroffenen Geräten dann „⏸ Speicher lädt
  aus Netz".

## v0.3.0 – Info-Sensoren & Kartenverbesserungen

### Neu
- **Info-Sensoren pro Gerät.** Im „Gerät bearbeiten"-Formular lassen sich
  unter *Zusätzliche Sensoren* beliebig viele Entitäten hinterlegen –
  z. B. eine Temperatur oder die aktuelle Leistung. Sie werden als reiner
  Wert neben dem Gerät in der Karte angezeigt und haben **keinen**
  Einfluss auf die Regelung. Auch als Feld `info_entities` im Service
  `optimum_watt.add_device`.

### Behoben
- **Ein hängender Schalter legte die ganze Regelung lahm.** Ließ sich
  `switch.turn_on`/`turn_off` für ein Gerät nicht ausführen (Entität
  umbenannt, gelöscht oder Relais offline), brach das die komplette
  Auswertung pro Zyklus ab – *alle* Geräte froren auf ihrem letzten
  Status ein und zeigten dauerhaft „schaltet in 0 s ein". Der Fehler wird
  jetzt abgefangen: das betroffene Gerät wird rot mit „⚠ Schalter nicht
  erreichbar" markiert, alle anderen laufen normal weiter.

### Karte
- **Version & Build** unten im aufklappbaren *Einstellungen*-Feld. Der
  Build-Hash ändert sich bei jeder Code-Änderung – so lässt sich prüfen,
  ob der laufende Stand wirklich der aktuelle ist.
- Größere Logo-Marke oben links.
- Mehr Abstand zwischen Home-Assistant-Toolbar und Karte in der
  Seitenleisten-Ansicht.

### Intern
- Beta-Builds erscheinen als hochzählende Pre-Releases
  `vX.Y.Z-beta.N`; die jeweils vorherige Beta wird sofort gelöscht. So
  erkennt HACS ein Update und die Releases-Liste bleibt aufgeräumt.

## v0.2.0 – Umbenennung zu Optimum Watt

Erste Version unter dem neuen Namen (vorher „Wattix").

**Breaking Change:** Die Integrations-Domain wechselt von `wattix` zu
`optimum_watt`. Bestehende Installationen müssen die Integration einmal
entfernen und neu einrichten; Entitäten heißen danach `optimum_watt.*`,
Services `optimum_watt.*`, die Karte ist `custom:optimum-watt-card`.

Enthalten sind außerdem die Arbeiten aus dem bisherigen Test-Zweig:
Schwellenbasis pro Gerät (PV-Produktion bzw. Überschuss vor
Speicherladung), Speicher-SoC-Gate pro Gerät, Sensor-Timeout-
Sicherheitsabschaltung und das neue OW-Logo.
