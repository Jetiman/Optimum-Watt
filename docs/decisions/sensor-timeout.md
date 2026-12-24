# Sensor-Timeout: eingefrorene Werte nur beim Einspeise-Sensor erkennen

**Entscheidung:** Beim Einspeise-Sensor zählt der Zeitpunkt der letzten
Meldung (`last_reported`), auch wenn der Wert gleich bleibt. Bei Produktion,
Speicherleistung und SoC gilt ein gültiger Wert immer als frisch.

**Alternativen:** Für alle Sensoren `last_reported` prüfen, oder wie bis
v0.4.9 nur auf „nicht verfügbar" reagieren.

**Grund:** Manche Integrationen (z. B. MQTT) schreiben nichts, solange der
Wert gleich bleibt. 0 W Produktion in der Nacht oder 100 % SoC würden sonst
eine falsche Abschaltung auslösen. Die Netzleistung steht praktisch nie still.
