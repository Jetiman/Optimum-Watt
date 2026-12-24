# Vor dem nächsten Einschalten auf einen neuen Messwert warten

**Entscheidung:** Nach einem Einschalten wartet das nächste Gerät, bis die
Sensoren seiner Schwellenbasis neu gemeldet haben, höchstens 120 s. Die Basis
„PV-Produktion" wartet nicht.

**Alternativen:** Nur die feste Pause „Zeit zwischen Schaltungen"; die
Leistung des Geräts rechnerisch abziehen; unbegrenzt warten.

**Grund:** Ein langsamer Zähler zeigt sonst noch den Überschuss, den das vorige
Gerät schon verbraucht. Die Obergrenze ist nötig, weil manche Sensoren bei
gleichem Wert nichts melden. Beim Ausschalten wird nicht gewartet.
