<p align="center"><img src="assets/optimum-watt-logo-ow.svg" width="320" alt="Optimum Watt"></p>

# Optimum Watt – Energie intelligent steuern

Eine generische PV-Überschusssteuerung für Home Assistant. Statt fester
Heizstufen legst du beliebige Geräte (z. B. Relais eines Shelly 4PM) direkt
im mitgelieferten Dashboard-Interface an, priorisierst sie per Reihenfolge
und stellst Leistungsbedarf sowie Ein-/Ausschaltverzögerung pro Gerät ein.

<p align="center">
  <img src="assets/screenshot-overview.png" width="300" alt="Übersicht im neuen Design: Geräte als Schaltplan">
  <img src="assets/screenshot-device.png" width="300" alt="Einstellungen eines Geräts im neuen Design">
</p>
<p align="center"><sub>Das neue Design, einschaltbar in den Einstellungen (siehe <a href="#neues-design">Neues Design</a>)</sub></p>

## Wie es funktioniert

Nach der Einrichtung hinterlegst du nur einen Sensor, der die aktuelle
**Netz-Einspeiseleistung** liefert. Alles Weitere passiert im Interface, das
du über die Seitenleiste öffnest oder als Karte in ein Dashboard einbaust.

Die Bezeichnungen hier sind die des Standard-Designs. Wo etwas im neuen Design
anders heißt, steht es [weiter unten](#neues-design).

- Du legst ein **Gerät** an: Name, zu schaltende Entität (`switch`,
  `input_boolean`, `light` oder `fan`) und
  **Leistungsbedarf in Watt** – dieser Wert ist zugleich die
  Einschaltschwelle.
- Beispiel: Gerät B braucht 200 W, Gerät A braucht 500 W. Sobald über
  200 W eingespeist werden, schaltet B ein. Bleibt der Überschuss weiter
  hoch genug (Gerät B zieht die 200 W ja bereits ab), schaltet danach A
  ein, sobald zusätzlich 500 W Überschuss anstehen.
- Jedes Gerät zählt seine eigene Ein- bzw. Ausschaltverzögerung für sich,
  unabhängig von den anderen – reicht der Überschuss von Anfang an für
  mehrere Geräte auf einmal, laufen also auch mehrere Verzögerungen
  gleichzeitig. Geschaltet wird aber immer nur ein Gerät nach dem anderen,
  mit einer einstellbaren Mindestpause dazwischen (**Zeit zwischen
  Schaltungen**, Standard 10 s, unter „Einstellungen"). So kommt zwischen
  zwei Schaltvorgängen ein frischer Messwert vom Sensor rein, und ein
  Gerät, dessen Verzögerung zwar abgelaufen ist, das sich durch die vorige
  Schaltung aber schon erledigt hat, wird nicht mehr unnötig geschaltet.
  Meldet der Sensor seltener, wartet das nächste Einschalten auf den neuen
  Messwert (höchstens 2 Minuten).
- Unter „Einstellungen" lassen sich die **Verzögerungen** von **Parallel**
  (Standard, wie eben beschrieben) auf **Nacheinander** umstellen. Dann
  beginnt die Verzögerung eines Geräts erst, wenn der Überschuss auch nach
  Abzug der Geräte reicht, die vor ihm an der Reihe sind.
- **Priorität** ergibt sich aus der Reihenfolge der Geräteliste (mit den
  Pfeiltasten verschiebbar, im neuen Design auch durch Ziehen): Das oberste
  Gerät schaltet zuerst ein und zuletzt wieder ab (LIFO – wie ein
  Wasserstand, der auf- und abfüllt). Fällt der Überschuss komplett weg,
  schaltet Optimum Watt die aktiven Geräte also von unten nach oben ab,
  ebenfalls einzeln im Abstand der „Zeit zwischen Schaltungen".
- Pro Gerät stellst du ein, **wie lange** der Überschuss anstehen muss,
  bevor zugeschaltet wird (Einschaltverzögerung), und wie lange er
  **weg** sein muss, bevor wieder abgeschaltet wird (Ausschaltverzögerung)
  – Standard jeweils 5 Minuten. Ein einzelner kurzer Ausreißer (z. B. ein
  Speicher/Akku, der beim Nachregeln kurz ins Plus pendelt) unterbricht
  eine schon laufende Verzögerung nicht sofort – erst wenn der Ausreißer
  30 Sekunden anhält, zählt er als echte Änderung.
- Eine Hysterese (Standard 0 W, unter „Erweitert") verhindert, dass ein
  Gerät bei schwankendem Überschuss knapp an der Schwelle flattert.
- Optional lassen sich zusätzlich ein **PV-Produktions-** und ein
  **Speicherleistungs-Sensor** hinterlegen. Damit kann die Einschaltschwelle
  eines Geräts statt auf den Überschuss auch auf die **rohe PV-Produktion**
  bezogen werden (z. B. „ab 50 W Produktion einschalten", unabhängig vom
  Hausverbrauch) oder auf den **Überschuss vor Speicherladung** (Produktion
  minus Hausverbrauch, noch bevor der Akku lädt – so lässt sich ein Gerät
  gegenüber der Batterieladung priorisieren). Die Option findet sich pro
  Gerät im Formularfeld „Einschaltschwelle bezieht sich auf".
- Optional lässt sich zusätzlich ein **Speicher-Ladestand-Sensor (SoC)**
  hinterlegen. Damit kannst du pro Gerät einen **Mindest-Speicher-Ladestand
  (%) für Einschaltung** festlegen: Das Gerät springt dann nur an, wenn der
  Speicher mindestens so weit geladen ist – zusätzlich zur normalen
  Einschaltschwelle. Beispiel: Basis „Überschuss vor Speicherladung" +
  Mindest-Ladestand 80 % schaltet das Gerät nur ein, wenn genug produziert
  wird, um zu laden, UND der Speicher schon mindestens 80 % voll ist – so
  bekommt die Batterieladung bis dahin Vorrang. Die Ausnahme: Wird bereits
  tatsächlich ins Netz eingespeist und deckt das allein schon die
  Einschaltschwelle des Geräts (z. B. weil die PV-Produktion die maximale
  Laderate des Speichers übersteigt), greift das Ladestand-Limit nicht –
  das Gerät nimmt dann ja nichts von der Speicherladung weg.
- Jedes Gerät lässt sich jederzeit manuell auf **An** oder **Aus**
  erzwingen, unabhängig von der Automatik. Ein globaler Automatik-Schalter
  schaltet die gesamte Kaskade ein/aus.
- Über **⏱** läuft ein Gerät sofort **für eine bestimmte Zeit** (z. B. 2 h),
  auch ohne Überschuss und auch während einer Schaltzeit. Danach geht es von
  selbst zurück auf **Auto**; ist die globale Automatik aus, wird es
  ausgeschaltet. Ein Klick auf Auto, An oder Aus beendet die Zeit vorher.
- Optional (unter „Erweitert") eine **Mindestlaufzeit pro Tag** mit
  Uhrzeit: Hat ein Gerät bis zu dieser Uhrzeit die eingestellte Laufzeit
  noch nicht erreicht, schaltet Optimum Watt es rechtzeitig davor auch **ohne
  Überschuss** ein, bis das Tagesziel erfüllt ist. Beispiel: Poolpumpe,
  2 h Mindestlaufzeit, Deadline 19:00 – hat sie um 17:00 erst 30 Minuten
  gelaufen, schaltet sie spätestens um 17:30 zwangsweise ein, damit die
  restlichen 1,5 h bis 19:00 noch reinpassen. Der Zähler setzt sich um
  Mitternacht zurück; die Karte zeigt den Fortschritt an der Geräte-Zeile.
  Das gilt nur für Geräte auf **Auto**: Hast du ein Gerät von Hand auf
  **Aus** gestellt, startet es auch für die Mindestlaufzeit nicht.
- Optional (unter „Erweitert") eine **Mindestlaufzeit pro Aktivierung**:
  Ist ein Gerät einmal eingeschaltet, bleibt es mindestens diese Zeit an –
  auch wenn der Überschuss vorher wegfällt. Nützlich für Geräte, die nicht
  ständig kurz an- und wieder ausgeschaltet werden sollen (z. B. eine Pumpe).
- Unten in der Karte (im neuen Design über das Regler-Symbol oben rechts) gibt
  es ein ausklappbares **Einstellungen**-Feld mit
  einem **Sensor-Timeout** (Minuten, leer = aus): Kommt vom Einspeise-Sensor
  so lange kein neuer Wert (ausgefallen oder auf einem alten Wert
  eingefroren), schaltet Optimum Watt sicherheitshalber alle aktiven Geräte
  (außer „Regelung aus") nacheinander im Abstand „Zeit zwischen Schaltungen"
  ab – unabhängig vom Automatik-Schalter. Solange das der Fall ist, zeigt die
  Karte oben eine rote Meldung an. Bei den optionalen Sensoren (Produktion,
  Speicher, SoC) zählt nur ein echter Ausfall, weil ihr Wert auch im
  Normalbetrieb lange gleich bleiben kann. Wähle den Timeout deutlich länger
  als den Abstand, in dem dein Einspeise-Sensor meldet.
- Im selben **Einstellungen**-Feld: **Max. Netz-Ladung des Speichers**
  (W, Standard 100). Lädt der Speicher mehr als diesen Wert aus dem Netz,
  ist die entsprechende Leistung kein Überschuss – Geräte mit Basis
  „Überschuss vor Speicherladung" schalten dann ab (`0` = aus, jede
  Speicherladung zählt als Überschuss). Netzbezug, den die von Optimum Watt
  eingeschalteten Geräte selbst verursachen, zählt dabei nicht mit.
- Ebenfalls dort: **Max. Entladung des Speichers** (W, Standard 100). Gibt
  der Speicher mehr als diesen Wert ab, zählt das wie fehlender Überschuss:
  Geräte mit Basis „Überschuss (Netzeinspeisung)" schalten nach ihrer
  Ausschaltverzögerung ab, statt abends aus dem Speicher weiterzulaufen
  (`0` = aus, Entladung wird ignoriert). Wirkt nur mit eingetragenem
  Speicherleistungs-Sensor, der Laden als positiven Wert liefert (sonst
  „umkehren" aktivieren). Geräte mit Basis „PV-Produktion", Pflichtlauf und
  von Hand oder auf Zeit eingeschaltete Geräte sind nicht betroffen.

Alle Änderungen (Gerät hinzufügen/bearbeiten/löschen/verschieben) wirken
sofort – kein Neustart, kein YAML.

Die Integration bringt ihr Marken-Icon selbst mit (`custom_components/optimum_watt/brand/`)
und wird ab Home Assistant 2026.3.0 automatisch mit eigenem Icon statt eines
Platzhalters angezeigt – ganz ohne separate Einreichung.

## Installation

Ab Home Assistant 2026.11 ist HACS als **Marketplace** fest eingebaut:

1. Einstellungen → Marketplace → **Über Link hinzufügen**.
2. `https://github.com/Jetiman/Optimum-Watt` als GitHub-Link eintragen, Typ
   **Integration**. Dafür muss ein GitHub-Konto verbunden sein.
3. „Optimum Watt" öffnen, **Installieren** und Home Assistant neu starten.
4. Einstellungen → Geräte & Dienste → Integration hinzufügen → „Optimum Watt".

Bis Home Assistant 2026.10 (mindestens 2024.8) geht es über HACS: Menü (⋮) →
*Benutzerdefinierte Repositories*, dieselbe URL mit Typ **Integration**
hinzufügen, „Optimum Watt" herunterladen und weiter mit dem Neustart.

### Beta-Builds testen

Aus dem `optimum-watt`-Branch entsteht bei jeder Änderung an der Integration
eine neue Beta mit fortlaufender Nummer (`v<version>-beta.<nummer>`). Unter
[Releases](https://github.com/Jetiman/Optimum-Watt/releases) steht immer nur
die neueste, ältere Betas werden gelöscht.

1. Im Marketplace „Optimum Watt" öffnen → Menü (⋮) → **Vorabversionen
   einschließen**. In HACS schaltest du dafür die Entität „Pre-release" des
   Repositorys ein.
2. Die neueste Beta installieren und Home Assistant neu starten.

Die Versionsnummer in der Beta ist die der letzten stabilen Version, auf der
sie aufbaut: `v0.6.1-beta.…` kann also neuer sein als `v0.6.1`.

Zurück auf stabil: **Vorabversionen ausschließen**, dann über **Andere Version
installieren** die letzte reguläre Version wählen.

## Einrichtung

Im Config-Flow wählst du:

1. **Sensor Einspeiseleistung** (Pflicht) – ein `sensor`-Entity mit der
   aktuellen Netzleistung (positiv = Einspeisung). Sensoren in kW werden
   automatisch in Watt umgerechnet, auch die folgenden. Zeigt dein Sensor
   Einspeisung als negativen Wert an, aktiviere „Sensor zeigt Einspeisung
   als negativen Wert an".
2. **Sensor PV-Produktion** (optional) – aktuelle Erzeugungsleistung der
   Anlage in Watt. Nur nötig, wenn ein Gerät seine Einschaltschwelle direkt
   an der Produktion statt am Überschuss messen soll.
3. **Sensor Speicherleistung** (optional) – Lade-/Entladeleistung des
   Akkus in Watt. Nötig für die Schwellenbasis „Überschuss vor
   Speicherladung" und für die Grenzen „Max. Entladung" und „Max.
   Netz-Ladung des Speichers". Zeigt dein Sensor Laden als negativen Wert
   an, aktiviere „Sensor zeigt Laden als negativen Wert an".
4. **Sensor Speicher-Ladestand / SoC** (optional) – Ladestand des Akkus in
   Prozent. Nur nötig, wenn ein Gerät zusätzlich einen Mindest-Speicher-
   Ladestand für die Einschaltung voraussetzen soll.

Das war's – Geräte fügst du danach im Interface hinzu. Die optionalen
Sensoren lassen sich jederzeit nachträglich über die Integrationsoptionen
ergänzen.

## Oberfläche

Nach der Einrichtung erscheint automatisch ein **„Optimum Watt"-Eintrag in der
linken Seitenleiste** (Icon ⚡) – ein Klick öffnet das Interface direkt,
ganzflächig, ohne dass du dafür ein eigenes Dashboard anlegen musst.

### Standard-Design

<p align="center">
  <img src="assets/screenshot-classic.png" width="340" alt="Geräteliste im Standard-Design">
</p>

Es zeigt:

- den aktuellen Überschuss und einen Automatik-Umschalter,
- eine Geräteliste mit Status, Restzeit bis zur nächsten Schaltung oder dem
  Grund, warum ein Gerät noch wartet (z. B. „wartet: 400 W fehlen"),
  Auf/Ab-Pfeilen zum Priorisieren, den Buttons Auto / An / Aus / Regelung aus /
  ⏱ sowie Bearbeiten (✎) und Löschen,
- „+ Gerät hinzufügen" mit Formular,
- ganz unten die ausklappbaren **Einstellungen**.

### Neues Design

Für Handy und Desktop gibt es ein neues Design. Du schaltest es unter
**Einstellungen** mit „Neues Design ausprobieren" ein; es gilt dann für die
Seite und beide Karten. Zurück geht es über das Regler-Symbol oben rechts →
„Neues Design".

- Die Geräte hängen wie in einem Schaltplan untereinander. Ein Tipp auf das
  Schaltersymbol schaltet ein Gerät von Hand, **Auto** am Gerät gibt es wieder
  an die Automatik zurück.
- Ein Tipp auf das Gerät öffnet alle seine Einstellungen und „Jetzt an für"
  (höchstens 24 Stunden).
- Die Reihenfolge änderst du durch Ziehen (am Handy erst gedrückt halten).
- Änderungen werden sofort gespeichert, einen Speichern-Knopf gibt es nicht.

Einige Einstellungen heißen dort anders:

| Standard-Design | Neues Design |
|---|---|
| Regelung aus | Nicht regeln |
| ⏱ | Jetzt an für |
| Leistungsbedarf | Leistung |
| Ein-/Ausschaltverzögerung | Einschalten nach / Ausschalten nach |
| Einschaltschwelle bezieht sich auf | Einschalten, wenn |
| Mindest-Speicher-Ladestand | Einschalten, wenn → Speicher mindestens |
| Hysterese | Einschalten, wenn → Spielraum |
| Mindestlaufzeit / Tag, … bis Uhrzeit | Mindestlaufzeit → Am Tag, Fertig bis |
| Mindestlaufzeit / Aktivierung | Mindestlaufzeit → Am Stück |
| Zusätzliche Sensoren | Zusatzsensoren |

### Zusätzliche Sensoren und Schaltzeiten

Pro Gerät lassen sich optional **zusätzliche Sensoren** hinterlegen (z. B.
Temperatur oder aktuelle Leistung). Sie werden nur als Info neben dem
Gerät angezeigt und haben keinen Einfluss auf die Regelung.

Ebenfalls pro Gerät: **Schaltzeiten** – wiederkehrende Zeitfenster (Von/Bis,
Wochentage) mit fester Aktion **Auto / An / Aus / Regelung aus**. Solange
ein Fenster aktiv ist, überschreibt es den gewählten Modus des Geräts
(z. B. „Mo–Fr 22:00–06:00 → Aus"). Fenster über Mitternacht sind erlaubt.

## Dashboard-Karte

Wer die Geräteliste zusätzlich in ein bestehendes Dashboard einbetten
möchte: Die Integration liefert dafür auch eine eigene Lovelace-Karte mit,
die automatisch als Frontend-Ressource registriert wird. Füge sie zu einem
Dashboard hinzu:

```yaml
type: custom:optimum-watt-card
```

Mehr braucht es nicht – die Karte findet deine Optimum-Watt-Instanz
automatisch. Optional lässt sich ein Titel setzen oder (bei mehreren
Instanzen) die passende explizit auswählen:

```yaml
type: custom:optimum-watt-card
title: PV-Überschuss
entry_id: 01H...   # zu finden in der URL unter Einstellungen → Geräte & Dienste → Optimum Watt
```

### Schnellsteuerung-Karte

Für den Alltag gibt es zusätzlich eine kompakte Karte ohne Bearbeiten und
Löschen: pro Gerät eine Zeile mit Status, oben ein Umschalter für die globale
Automatik. Im Standard-Design hat jede Zeile die Buttons **Auto / An / Aus / ⏱**;
im neuen Design schaltet ein Tipp auf das Schaltersymbol, ein Tipp auf das
Gerät öffnet Auto / An / Aus und „Jetzt an für".

Mit `show_power` erscheint am Gerät der aktuelle Verbrauch – er kommt aus dem
ersten **zusätzlichen Sensor** des Geräts, der in W oder kW misst. Alle Optionen
lassen sich auch im Karten-Editor einstellen.

```yaml
type: custom:optimum-watt-control-card
title: Geräte            # optional
show_disabled: false     # true blendet zusätzlich „Regelung aus" ein
show_auto_switch: true   # false blendet den Automatik-Umschalter aus
show_surplus: false      # true zeigt den aktuellen Überschuss in der Kopfzeile
show_power: false        # true zeigt den aktuellen Verbrauch am Gerät
show_controls: true      # false = nur Anzeige, ohne Buttons (Automatik-Umschalter nicht klickbar)
entry_id: 01H...         # optional, nur bei mehreren Instanzen
```

<p align="center">
  <img src="assets/screenshot-control.png" width="340" alt="Schnellsteuerung im neuen Design">
</p>

## Erzeugte Entitäten

Pro Instanz wird ein Gerät „Optimum Watt" mit vier zusätzlichen
Entitäten für Dashboards/Automatisierungen angelegt:

| Entität | Domain | Beschreibung |
|---|---|---|
| Automatik | `switch` | Schaltet die gesamte Kaskadensteuerung ein/aus |
| Überschuss | `sensor` | Aktuelle Einspeiseleistung (normalisiert, W) |
| Geregelte Geräte | `sensor` | Anzahl Geräte im Modus Auto (unabhängig davon, ob sie gerade an oder aus sind) |
| Störung | `binary_sensor` | An, wenn ein Sensor ausfällt oder ein Schalter nicht erreichbar ist (nach 2 Minuten). Das Attribut `probleme` nennt die Ursache |

Die einzelnen Geräte selbst (Name, Priorität, Status, Schwellen) sind
bewusst **keine** eigenen HA-Entitäten, sondern eine dynamische Liste, die
über die Karte bzw. die WebSocket-API/Services verwaltet wird – so lassen
sich Geräte live hinzufügen, ohne dass die Integration neu geladen werden
muss.

## Automatisierung / Services

Für Skripte und Automatisierungen stehen folgende Services bereit
(Parameter siehe Dienste-Übersicht in Home Assistant):

- `optimum_watt.add_device`
- `optimum_watt.remove_device`
- `optimum_watt.set_device_mode` (`auto` / `on` / `off` / `disabled`)
- `optimum_watt.turn_on_for` (Gerät für `minutes` Minuten einschalten)
- `optimum_watt.set_auto_mode`

Beispiel: Nachricht aufs Handy bei einer Störung (Entitäten anpassen):

```yaml
triggers:
  - trigger: state
    entity_id: binary_sensor.optimum_watt_storung
    to: "on"
actions:
  - action: notify.mobile_app_handy
    data:
      title: Optimum Watt
      message: "{{ state_attr('binary_sensor.optimum_watt_storung', 'probleme') | join(', ') }}"
```

Als `device_id` kannst du den **Namen** des Geräts angeben (wenn er nur einmal
vorkommt) oder seine ID. Die ID steht unten im Formular
„Bearbeiten", im neuen Design unter „Name und Schalter".

## Beispiel: Shelly 4PM

Ein Shelly 4PM stellt vier Relais als eigene `switch`-Entitäten bereit
(`switch.<gerät>_kanal_1` … `_4`). Jedes davon kann als eigenes Gerät im
Interface angelegt werden. Die vom Shelly gemessene Gesamtleistung eignet
sich – falls kein separater Netzzähler vorhanden ist – ebenfalls als
„Sensor Einspeiseleistung", sofern er die Netzeinspeisung (nicht nur den
Verbrauch der geschalteten Geräte) abbildet.

## Entwicklung

```sh
python3 -m venv .venv && .venv/bin/pip install -r requirements_test.txt
.venv/bin/python -m pytest
```
