# Entladung des Speichers zählt wie Netzbezug

**Entscheidung:** Bei Geräten mit Basis „Überschuss" wird die Entladung des
Speichers oberhalb von „Max. Entladung" (Standard 100 W) vom Überschuss
abgezogen. Fehlt der Messwert des Speichers, wird nichts abgezogen.

**Alternativen:** Entladung ignorieren (bis v0.5.0, weiterhin mit 0 möglich);
Geräte bei Entladung hart sperren wie bei der Netz-Ladung.

**Grund:** Der Speicher gleicht den Netzbezug auf 0 W aus. Ein laufendes
Gerät sah deshalb nie einen Mangel und lief abends aus dem Speicher weiter.
Abziehen statt sperren, damit Hysterese, Verzögerung und Reihenfolge wie bei
Netzbezug gelten und nur so viele Geräte ausgehen wie nötig. Die 100 W
Spielraum fangen das Nachregeln des Speichers ab.
