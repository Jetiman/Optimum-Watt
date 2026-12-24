# Netz-Ladung des Speichers: eigene Geräte herausrechnen

**Entscheidung:** Bei der Prüfung „Speicher lädt aus dem Netz" wird die
eingestellte Leistung der laufenden Geräte (außer „Regelung aus") vom
Netzbezug abgezogen.

**Alternativen:** Netzbezug unverändert vergleichen (bis v0.4.9).

**Grund:** Lädt der Speicher mit fester Leistung, verursacht ein Gerät mit
Vorrang selbst Netzbezug und schaltete sich dadurch wieder ab. Grenze: Es
zählt die eingestellte, nicht die gemessene Leistung.
