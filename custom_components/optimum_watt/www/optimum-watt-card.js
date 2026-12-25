/**
 * Optimum Watt Lovelace card.
 *
 * Plain Web Component, no build step, no external dependencies. Talks to
 * the integration's websocket API (optimum_watt/*) to list, add,
 * edit, reorder and delete devices, and receives live state pushes via a
 * subscription — the card itself carries no device configuration.
 */

const STATUS_LABELS = {
  manual_on: "Manuell an",
  manual_off: "Manuell aus",
  auto_on: "An (Automatik)",
  auto_off: "Aus (Automatik)",
  disabled: "Regelung aus",
  catchup: "Pflichtlauf (Mindestlaufzeit)",
  boost: "An auf Zeit",
};

// What a device's threshold is measured against - keep in sync with
// THRESHOLD_BASIS_* in const.py. `needs` names the state flag that must be
// true (has_pv_production_entity / has_storage_entity) for the option to be
// usable; null means it's always available.
const THRESHOLD_BASIS_OPTIONS = [
  {
    value: "surplus",
    label: "Überschuss (Netzeinspeisung)",
    hint: "Schaltet ein, sobald genug Leistung ins Netz eingespeist wird.",
    needs: null,
  },
  {
    value: "production",
    label: "PV-Produktion",
    hint: "Schaltet ein, sobald die Anlage genug produziert – unabhängig vom Hausverbrauch.",
    needs: "has_pv_production_entity",
  },
  {
    value: "surplus_pre_storage",
    label: "Überschuss vor Speicherladung",
    hint: "Schaltet ein, sobald mehr produziert als verbraucht wird – noch bevor der Speicher lädt.",
    needs: "has_storage_entity",
  },
];

// The integration registers this file under a new ?v=<hash> URL on every
// reload, so a browser can end up running an older copy and this one in the
// same page. Defining an element twice throws and would abort the rest of
// this file, so every define / card registration is idempotent.
function defineOnce(name, cls) {
  if (!customElements.get(name)) customElements.define(name, cls);
}

window.customCards = window.customCards || [];
function pushCard(def) {
  if (!window.customCards.some((c) => c.type === def.type)) window.customCards.push(def);
}

function fmtMinutes(seconds) {
  if (seconds === null || seconds === undefined) return "–";
  return Math.round(seconds / 60).toString();
}

function fmtPower(watts) {
  if (watts === null || watts === undefined || Number.isNaN(watts)) return "–";
  if (Math.abs(watts) >= 1000) return `${(watts / 1000).toFixed(2)} kW`;
  return `${Math.round(watts)} W`;
}

function fmtSeconds(sec) {
  if (sec === null || sec === undefined) return null;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return m > 0 ? `${m}:${String(s).padStart(2, "0")} min` : `${s} s`;
}

function fmtRuntime(seconds) {
  const min = Math.floor((seconds || 0) / 60);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}

function escapeHtml(str) {
  return String(str ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[c]));
}

// Why a device in auto mode is still off - see Device.wait_reason.
function waitReasonText(reason) {
  switch (reason?.code) {
    case "power":
      return `wartet: ${fmtPower(reason.missing_w)} fehlen`;
    case "soc": {
      const need = `Speicher erst ab ${Math.round(reason.required)} %`;
      // Round down, so 79.6 % doesn't read as "80 % of 80 %".
      return reason.soc === null || reason.soc === undefined
        ? `wartet: ${need} (Ladestand unbekannt)`
        : `wartet: ${need} (jetzt ${Math.floor(reason.soc)} %)`;
    }
    case "grid_charging":
      return "⏸ Speicher lädt aus Netz";
    case "no_reading":
      return "wartet: kein Messwert vom Sensor";
    case "stagger":
      return "gleich dran: Pause zwischen Schaltungen";
    case "new_reading":
      return "gleich dran: wartet auf neuen Messwert";
    case "auto_off":
      return "Automatik ist ausgeschaltet";
    default:
      return "";
  }
}

// "On for X hours": offered durations in minutes.
const BOOST_CHOICES = [[30, "30 min"], [60, "1 h"], [120, "2 h"], [240, "4 h"], [480, "8 h"]];

function boostEndText(device) {
  const end = new Date(device.boost_until);
  const time = end.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  return `bis ${end.toDateString() === new Date().toDateString() ? "" : "morgen "}${time} Uhr`;
}

// The duration buttons shown below a device after tapping its timer button.
// They live in card state (`_boostMenuId`) because rows are rebuilt on every
// push, which would close a native dropdown again.
function boostMenu(card, device, send) {
  const row = document.createElement("div");
  row.className = "ow-boost";
  row.style.cssText = "flex-basis:100%;display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:4px;";
  const label = document.createElement("span");
  label.textContent = "Jetzt an für";
  label.style.cssText = "font-size:0.8em;margin-right:4px;";
  row.appendChild(label);
  const start = (minutes) => {
    card._boostMenuId = null;
    // Optimistic update; the next pushed state confirms it.
    device.mode = "auto";
    device.status = "boost";
    device.boost_until = new Date(Date.now() + minutes * 60000).toISOString();
    device.remaining_seconds = null;
    device.wait_reason = null;
    card._render();
    send({ type: "optimum_watt/boost_device", device_id: device.id, minutes });
  };
  const custom = () => {
    const raw = window.prompt("Wie viele Stunden soll das Gerät an bleiben? (höchstens 24)", "3");
    if (raw === null) return;
    const minutes = Math.round(Number(raw.trim().replace(",", ".")) * 60);
    if (!(minutes >= 1 && minutes <= 1440)) {
      window.alert("Bitte eine Zahl zwischen 0,1 und 24 eingeben.");
      return;
    }
    start(minutes);
  };
  [...BOOST_CHOICES, [null, "andere …"]].forEach(([minutes, text]) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = text;
    btn.addEventListener("click", () => (minutes === null ? custom() : start(minutes)));
    row.appendChild(btn);
  });
  return row;
}

// What the device does next: the reason it's waiting, else its countdown.
function nextStepText(device) {
  if (device.boost_until) return boostEndText(device);
  const reason = waitReasonText(device.wait_reason);
  if (reason) return reason;
  const t = fmtSeconds(device.remaining_seconds);
  return t ? `schaltet in ${t} ${device.active ? "ab" : "ein"}` : "";
}

// Live state subscription shared by both cards. A failed attempt (e.g. the
// integration is still starting) is retried on a later hass update, at most
// every few seconds. `_subGen` identifies the current attempt, so one that
// completes after the card was removed again cancels itself.
//
// The integration pushes at least every 10 s. If nothing arrives for much
// longer, the subscription is dead (e.g. Home Assistant restarted and the
// automatic re-subscribe came before the integration was ready) - renew it.
const SUBSCRIBE_RETRY_MS = 5000;
const SUBSCRIPTION_SILENT_MS = 45000;

async function subscribeCard(card, onNoEntry) {
  if (!card._hass || Date.now() < (card._retryAt || 0)) return;
  if (card._subscribed) {
    if (Date.now() - card._lastStateAt < SUBSCRIPTION_SILENT_MS) return;
    unsubscribeCard(card);
  }
  card._subscribed = true;
  card._lastStateAt = Date.now();
  const gen = (card._subGen = (card._subGen || 0) + 1);
  const outdated = () => card._subGen !== gen;
  try {
    if (!card._entryId) {
      let entryId = card._config.entry_id;
      if (!entryId) {
        const entries = await card._hass.callWS({ type: "config_entries/get" });
        entryId = entries.find((e) => e.domain === "optimum_watt")?.entry_id;
      }
      if (outdated()) return;
      card._entryId = entryId;
    }
    if (!card._entryId) throw new Error("no entry");
    const unsubscribe = await card._hass.connection.subscribeMessage(
      (state) => {
        if (outdated()) return;
        card._lastStateAt = Date.now();
        card._latestState = state;
        card._render();
      },
      { type: "optimum_watt/subscribe", entry_id: card._entryId }
    );
    if (outdated()) unsubscribe();
    else card._unsubscribe = unsubscribe;
  } catch (err) {
    if (outdated()) return;
    card._subscribed = false;
    card._retryAt = Date.now() + SUBSCRIBE_RETRY_MS;
    if (!card._entryId) onNoEntry();
  }
}

function unsubscribeCard(card) {
  card._subGen = (card._subGen || 0) + 1;
  card._subscribed = false;
  card._retryAt = 0;
  if (card._unsubscribe) {
    // Rejects if the connection or the subscription is already gone.
    Promise.resolve(card._unsubscribe()).catch(() => {});
    card._unsubscribe = null;
  }
}

// -- New design -------------------------------------------------------------
//
// Switched on with the `new_design` setting. Both cards then hand their
// rendering over to a ModernView, which draws into its own shadow root so
// that neither the classic styles nor a dashboard theme get in the way.

const OW_ICONS = {
  back: '<path d="M15 5l-7 7 7 7"/>',
  next: '<path d="M9 5l7 7-7 7"/>',
  up: '<path d="M6 14l6-6 6 6"/>',
  down: '<path d="M6 10l6 6 6-6"/>',
  minus: '<path d="M5 12h14"/>',
  plus: '<path d="M5 12h14M12 5v14"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  check: '<path d="M5 12l5 5 9-10"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  undo: '<path d="M9 4L4 9l5 5M4 9h10a5.500 5.500 0 0 1 0 11h-3"/>',
  gear: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.600 5.600L7 7M17 17l1.400 1.400M5.600 18.400L7 17M17 7l1.400-1.400"/>',
  battery: '<rect x="3" y="7" width="16" height="10" rx="2"/><path d="M22 11v2M7 10v4M11 10v4"/>',
  grid: '<path d="M8 21L11 3h2l3 18M6 8h12M5 13h14"/>',
};

function owIcon(name, size = 24) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${OW_ICONS[name]}</svg>`;
}

const deNumber = (n, digits = 2) => n.toLocaleString("de-DE", { maximumFractionDigits: digits });

function powerText(watts) {
  if (watts === null || watts === undefined || Number.isNaN(watts)) return "–";
  return Math.abs(watts) >= 1000 ? `${(watts / 1000).toFixed(2).replace(".", ",")} kW` : `${Math.round(watts)} W`;
}

function minutesText(min) {
  if (min < 60) return `${deNumber(min)} min`;
  const rest = Math.round(min % 60);
  return `${Math.floor(min / 60)} h${rest ? ` ${rest} min` : ""}`;
}

const MODE_LABELS = [["auto", "Auto"], ["on", "An"], ["off", "Aus"], ["disabled", "Nicht regeln"]];
const modeLabel = (mode) => MODE_LABELS.find(([m]) => m === mode)?.[1] ?? mode;
const DAY_SHORT = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];
const DAY_LONG = ["Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"];

function daysText(days) {
  const d = [...days].sort((a, b) => a - b);
  if (d.length === 7) return "jeden Tag";
  if (d.length > 2 && d[d.length - 1] - d[0] === d.length - 1) return `${DAY_SHORT[d[0]]} bis ${DAY_SHORT[d[d.length - 1]]}`;
  return d.map((i) => DAY_SHORT[i]).join(", ");
}

const BASIS_CHOICES = [
  { value: "surplus", name: "Überschuss", help: "Genug Strom geht ins Netz.", needs: null },
  { value: "surplus_pre_storage", name: "Überschuss vor dem Speicher", help: "Genug Strom ist übrig, noch bevor der Speicher lädt.", needs: "has_storage_entity" },
  { value: "production", name: "PV-Produktion", help: "Die Anlage liefert genug, egal was das Haus braucht.", needs: "has_pv_production_entity" },
];

// Values changed with − / + or by typing. `factor` converts the shown unit
// to the stored one, `presets` are the stops of − / +, `zeroOff` shows 0 as
// "Aus".
const powerStep = (v) => (v < 100 ? 10 : v < 1000 ? 50 : 100);
const DEVICE_FIELDS = {
  power_w: { name: "Leistung", help: "So viel muss übrig sein", unit: "W", min: 1, max: 100000, step: powerStep },
  on_delay_s: { name: "Einschalten nach", help: "So lange muss es reichen", unit: "min", factor: 60, max: 1440, step: () => 1 },
  off_delay_s: { name: "Ausschalten nach", help: "So lange darf es fehlen", unit: "min", factor: 60, max: 1440, step: () => 1 },
  min_soc_percent: { name: "Speicher mindestens", help: "Geht schon genug ins Netz, zählt das nicht", unit: "%", max: 100, step: () => 5, zeroOff: true },
  hysteresis_w: { name: "Spielraum", help: "So viel darf fehlen, bevor das Ausschalten beginnt", unit: "W", max: 100000, step: powerStep, zeroOff: true },
  min_runtime_s: { name: "Am Tag", help: "So lange soll es jeden Tag laufen", unit: "min", factor: 60, max: 1440, step: () => 15, zeroOff: true },
  min_on_duration_s: { name: "Am Stück", help: "So lange bleibt es an, auch wenn die Sonne weg ist", unit: "min", factor: 60, max: 1440, step: () => 5, zeroOff: true },
};
const SETTING_FIELDS = {
  cascade_stagger_s: { name: "Zeit zwischen Schaltungen", help: "Pause zwischen zwei Geräten", unit: "s", min: 1, max: 3600, presets: [1, 5, 10, 15, 20, 30, 45, 60, 120] },
  sensor_timeout_s: { name: "Sensor-Timeout", help: "Meldet der Einspeise-Sensor so lange nichts, geht alles aus", unit: "min", factor: 60, max: 1440, presets: [0, 5, 10, 15, 30, 60, 120], zeroOff: true },
  max_discharge_w: { name: "Max. Entladung", help: "Mehr dürfen Geräte nicht aus dem Speicher ziehen", unit: "W", max: 100000, presets: [0, 50, 100, 200, 300, 500, 1000, 2000], zeroOff: true, needs: "has_storage_entity" },
  max_grid_charge_w: { name: "Max. Netz-Ladung", help: "Lädt der Speicher mit mehr aus dem Netz, zählt das nicht als Überschuss", unit: "W", max: 100000, presets: [0, 50, 100, 200, 300, 500, 1000, 2000], zeroOff: true, needs: "has_storage_entity" },
};

function fieldText(field, stored) {
  const value = stored / (field.factor || 1);
  if (field.zeroOff && !value) return "Aus";
  if (field.unit === "min") return minutesText(value);
  return `${deNumber(value)} ${field.unit}`;
}

function steppedValue(field, stored, dir) {
  const factor = field.factor || 1;
  const min = field.min || 0;
  const value = stored / factor;
  let next;
  if (field.presets) {
    next = dir > 0 ? field.presets.find((p) => p > value) : [...field.presets].reverse().find((p) => p < value);
    if (next === undefined) next = value;
  } else {
    const step = field.step(dir > 0 ? value : value - 0.001);
    next = dir > 0 ? (Math.floor(value / step + 1e-6) + 1) * step : (Math.ceil(value / step - 1e-6) - 1) * step;
  }
  return Math.round(Math.min(field.max, Math.max(min, next)) * factor);
}

// One short line on what a device is doing, and how to draw its switch.
function deviceStatus(device, autoMode) {
  const counting = autoMode && device.remaining_seconds !== null && device.remaining_seconds !== undefined;
  const countdown = counting ? `geht in ${fmtSeconds(device.remaining_seconds)} ${device.active ? "aus" : "an"}` : "";
  const soon = counting && !device.active;
  let text;
  if (device.switch_unreachable) return { text: "Schalter nicht erreichbar", soon: false, bad: true };
  if (device.boost_until) text = `an ${boostEndText(device)}`;
  else if (device.schedule_active && device.mode_effective !== "auto") {
    text = { on: "Schaltzeit: an", off: "Schaltzeit: aus", disabled: "Schaltzeit: nicht geregelt" }[device.mode_effective];
  } else if (!device.schedule_active && device.mode === "disabled") text = "nicht geregelt";
  else if (!device.schedule_active && device.mode === "on") text = "von Hand an";
  else if (!device.schedule_active && device.mode === "off") text = "von Hand aus";
  else if (!autoMode) text = device.active ? "läuft, Automatik ist aus" : "Automatik ist aus";
  else if (device.active) text = countdown || (device.catchup_active ? "läuft für die Mindestlaufzeit" : "läuft");
  else {
    const r = device.wait_reason;
    text =
      {
        power: () => `${powerText(r.missing_w)} fehlen`,
        soc: () => `wartet auf Speicher: ${r.soc === null || r.soc === undefined ? "–" : Math.floor(r.soc)} von ${Math.round(r.required)} %`,
        grid_charging: () => "Speicher lädt aus dem Netz",
        no_reading: () => "kein Messwert vom Sensor",
        stagger: () => "gleich dran",
        new_reading: () => "gleich dran",
      }[r?.code]?.() || countdown || "aus";
  }
  return { text, soon, bad: false };
}

// The entity picker is loaded lazily by Home Assistant; asking for the
// editor of a built-in card pulls it in.
let entityPickerLoading = null;
function loadEntityPicker() {
  if (customElements.get("ha-entity-picker")) return Promise.resolve();
  entityPickerLoading ??= (async () => {
    const helpers = await window.loadCardHelpers?.();
    const card = await helpers?.createCardElement({ type: "entities", entities: [] });
    await card?.constructor?.getConfigElement?.();
  })().catch(() => {});
  return entityPickerLoading;
}

const MODERN_CSS = `
:host { display: block; }
[hidden] { display: none !important; }
.ow { --page: #F2F4F6; --card: #fff; --ink: #1B1F23; --soft: #5A636C; --off: #89939C; --act: #0A6EAA; --tint: #DCEBF5; --lit: #FFE2A0; --lit-soft: #5A5340; --live: #B87300; --dead: #B4BDC5; --red: #B3261E; --red-bg: #FBE9E7; --k: 0.8; color: var(--ink); font-family: var(--ha-font-family-body, Roboto, system-ui, sans-serif); font-size: 14px; line-height: 1.3; -webkit-text-size-adjust: 100%; }
.ow.dark { --page: #111417; --card: #1D2226; --ink: #ECEFF1; --soft: #A5AFB8; --off: #5E6972; --act: #6DBBEA; --tint: #22384A; --lit: #4B3A12; --lit-soft: #CFC29A; --live: #FFC64D; --dead: #48535C; --red: #FFB4AB; --red-bg: #40211E; color-scheme: dark; }
.ow *, .ow { box-sizing: border-box; }
h1, p { margin: 0; }
h1 { font-weight: 500; }
button { font: inherit; color: inherit; cursor: pointer; border: 0; background: transparent; padding: 0; -webkit-tap-highlight-color: transparent; touch-action: manipulation; }
button:disabled { opacity: 0.35; cursor: default; }
:focus-visible { outline: 3px solid var(--act); outline-offset: 2px; }
svg { flex: none; display: block; }
.app { background: var(--page); border-radius: 20px; display: flex; flex-direction: column; }
/* On a dashboard its background shows through, whatever it looks like. */
.app:not(.panel) { background: none; --card: rgba(255, 255, 255, 0.8); --dead: #8D979F; }
.app.dark:not(.panel) { --card: rgba(29, 34, 38, 0.65); --dead: #7D8992; }
.app:not(.panel) .main { padding: 0 4px 4px; }
.app:not(.panel) [aria-pressed="true"], .app:not(.panel) .big.go { color: #fff; }
.app.dark:not(.panel) [aria-pressed="true"], .app.dark:not(.panel) .big.go { color: #1D2226; }
.app.panel { border-radius: 0; min-height: 100vh; min-height: 100dvh; }
.main { container-type: inline-size; flex: 1; width: 100%; max-width: 680px; margin: 0 auto; padding: 0 16px 16px; }
.head { display: flex; align-items: center; gap: 4px; min-height: 52px; padding: 4px 0; }
.head h1 { flex: 1; min-width: 0; font-size: 20px; line-height: 1.2; overflow-wrap: break-word; }
.head .side { font-size: 13px; color: var(--soft); margin-right: 8px; white-space: nowrap; }
.compact .head { flex-wrap: wrap; }
.compact .head h1 { font-size: 17px; min-width: min-content; max-width: 100%; }
.icon { width: 44px; height: 44px; display: grid; place-items: center; flex: none; }
.head .icon:first-child { margin-left: -12px; }
.switch { display: flex; align-items: center; gap: 8px; min-height: 44px; font-size: 14px; flex: none; }
.knob { position: relative; width: 44px; height: 26px; border-radius: 13px; background: var(--off); flex: none; }
.knob::after { content: ""; position: absolute; top: 3px; left: 3px; width: 20px; height: 20px; border-radius: 50%; background: #fff; }
.switch[aria-checked="true"] .knob { background: var(--act); }
.switch[aria-checked="true"] .knob::after { left: 21px; }
.alert { padding: 10px 14px; margin-bottom: 8px; border-radius: 12px; background: var(--red-bg); color: var(--red); font-size: 14px; line-height: 1.4; }
.values { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 8px; padding: 9px 8px; border-radius: 14px; background: var(--card); }
.values div { display: flex; flex-direction: column; align-items: center; text-align: center; font-size: 13px; }
.values svg { width: 20px; height: 20px; }
.values b { font-size: 17px; font-weight: 500; line-height: 1.3; }
.wire { height: 8px; width: calc(4px * var(--k)); margin-left: calc(18px * var(--k)); background: var(--live); }
.wire.start { border-radius: 2px 2px 0 0; }
.row { display: flex; align-items: center; min-height: 66px; position: relative; padding: 4px 0; }
.row::before { content: ""; position: absolute; left: calc(18px * var(--k)); top: 0; bottom: -1px; width: calc(4px * var(--k)); background: var(--live); }
.row.last::before { bottom: calc(50% + 13px * var(--k)); }
.lever { width: calc(104px * var(--k)); height: 56px; flex: none; display: grid; place-items: center; position: relative; }
.lever svg { width: calc(104px * var(--k)); height: calc(60px * var(--k)); }
.add { padding-top: 8px; }
.row ~ .add { padding-left: calc(104px * var(--k)); }
.tile { flex: 1; min-width: 0; min-height: 58px; display: flex; align-items: center; border-radius: 14px; background: var(--card); }
.tile.on { background: var(--lit); }
.tile.bad { background: var(--red-bg); }
.info { flex: 1; min-width: 0; min-height: 58px; display: flex; align-items: center; gap: 8px; padding: 6px 12px; text-align: left; font-size: 13px; border-radius: 14px; }
.info > span:first-child { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.info b { display: block; font-size: 16px; font-weight: 500; line-height: 1.25; }
.info .extra { display: block; color: var(--soft); }
.tile.on .extra { color: var(--lit-soft); }
.tile.bad .state { color: var(--red); }
.info .watt { font-size: 14px; font-weight: 500; white-space: nowrap; }
.info .watt.spare { display: none; }
.undo { width: 50px; height: 46px; margin-right: 6px; border-radius: 11px; font-weight: 500; font-size: 13px; line-height: 1.2; background: var(--tint); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; flex: none; }
.time { font-size: 17px; }
.reading { font-size: 15px; font-weight: 500; white-space: nowrap; }
.sortable .row { user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
.sorting .row > * { transition: transform 0.15s ease-out; }
.sorting .row.held { z-index: 1; }
.sorting .row.held > * { transition: none; }
.sorting .row.held.settle > * { transition: transform 0.15s ease-out; }
.sorting .row.held .tile { box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35); }
.sorting, .sorting * { cursor: grabbing !important; }
.dense { display: none; }
.note { font-size: 13px; line-height: 1.4; color: var(--soft); }
.big { width: 100%; min-height: 46px; border-radius: 14px; font-size: 15px; font-weight: 500; display: flex; align-items: center; justify-content: center; gap: 8px; }
.big.soft { background: var(--tint); }
.big.go { background: var(--act); color: var(--card); }
.big.del { background: var(--red-bg); color: var(--red); }
.group { background: var(--card); border-radius: 14px; padding: 12px 14px; display: flex; flex-direction: column; gap: 14px; margin-bottom: 8px; }
.field { display: flex; align-items: center; gap: 12px; }
.label { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; overflow-wrap: anywhere; }
p.name, .name { font-size: 15px; font-weight: 500; line-height: 1.25; }
.help { font-size: 13px; line-height: 1.35; color: var(--soft); }
.text { font-size: 14px; line-height: 1.4; color: var(--soft); }
.stepper { display: flex; align-items: center; gap: 2px; flex: none; }
.stepper button { border-radius: 24px; }
.stepper .icon { width: 40px; height: 40px; background: var(--tint); border-radius: 50%; }
.stepper .icon svg { width: 20px; height: 20px; }
.stepper .value { min-width: 70px; min-height: 44px; padding: 0 4px; font-size: 16px; font-weight: 600; white-space: nowrap; font-variant-numeric: tabular-nums; }
.stepper label { width: 78px; display: flex; align-items: center; justify-content: center; gap: 4px; font-weight: 600; }
.stepper input { width: 54px; height: 40px; border: 0; border-radius: 10px; background: var(--page); color: inherit; font: inherit; font-size: 16px; text-align: center; padding: 0; appearance: textfield; -moz-appearance: textfield; }
.stepper input::-webkit-inner-spin-button { display: none; }
.seg { display: grid; gap: 8px; grid-template-columns: repeat(4, minmax(0, 1fr)); }
.seg.two { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.seg.three { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.seg.days { grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 5px; }
.pick { min-height: 44px; padding: 0 6px; border-radius: 12px; background: var(--page); font-weight: 500; line-height: 1.15; }
.days .pick { padding: 0; border-radius: 10px; }
.pick[aria-pressed="true"] { background: var(--act); color: var(--card); }
.more { border-top: 1px solid var(--dead); display: flex; flex-direction: column; }
.more button { min-height: 54px; display: flex; align-items: center; gap: 12px; text-align: left; border-bottom: 1px solid var(--page); }
.options { display: flex; flex-direction: column; gap: 8px; }
.option { min-height: 56px; display: flex; align-items: center; gap: 12px; text-align: left; padding: 6px 14px; border-radius: 12px; background: var(--page); }
.option[aria-checked="true"] { background: var(--tint); }
.option .tick { color: var(--act); visibility: hidden; }
.option[aria-checked="true"] .tick { visibility: visible; }
.input { display: block; width: 100%; height: 46px; border: 0; border-radius: 12px; background: var(--page); color: var(--ink); font: inherit; font-size: 16px; padding: 0 14px; }
.input::placeholder { color: var(--soft); opacity: 1; }
.stack { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.line { height: 1px; background: var(--dead); }
code { user-select: all; -webkit-user-select: all; font: inherit; }
dialog { position: fixed; inset: auto 0 0 0; width: 100%; max-width: 560px; max-height: calc(100vh - 40px); max-height: calc(100dvh - 40px); margin: 0 auto; padding: 0; border: 0; border-radius: 20px 20px 0 0; background: var(--card); overflow: hidden; }
dialog[open] { display: flex; }
dialog::backdrop { background: rgba(10, 16, 22, 0.55); }
.sheet { flex: 1; min-width: 0; overflow-y: auto; overscroll-behavior: contain; padding: 12px 16px calc(14px + env(safe-area-inset-bottom, 0px)); display: flex; flex-direction: column; gap: 12px; }
.sheet > * { flex: none; }
.sheet .head { min-height: 0; padding: 0; }
.sheet .head h1 { font-size: 18px; }
.sheet .head p { font-size: 13px; color: var(--soft); margin-top: 2px; }
.sheet .head .icon:last-child { margin-right: -8px; }
.toast { padding: 10px 14px; border-radius: 12px; background: var(--red-bg); color: var(--red); font-size: 14px; margin: 0 16px 12px; position: sticky; bottom: 12px; z-index: 1; }
.sheet .toast { margin: 0; bottom: 0; }
/* Room enough: readings and values in one line. */
@container (min-width: 480px) {
  .values div { flex-direction: row; justify-content: center; gap: 8px; }
}
@container (min-width: 600px) {
  .info > span:first-child { display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: 16px; align-items: center; }
  .info b, .info .state { grid-column: 1; }
  .info .extra { grid-column: 2; grid-row: 1 / span 2; max-width: 260px; text-align: right; }
  .info .watt, .info .watt.spare { display: block; min-width: 68px; text-align: right; }
}
/* With a mouse nothing has to be as big as a finger. */
@media (hover: hover) and (pointer: fine) {
  .ow { --k: 0.7; font-size: 14px; }
  .dense { display: inline; }
  .touch { display: none; }
  .icon, .stepper .icon { width: 36px; height: 36px; }
  .icon svg { width: 20px; height: 20px; }
  .app { border-radius: 14px; }
  .head { min-height: 48px; padding: 6px 0; }
  .head h1 { font-size: 20px; }
  .head .icon:first-child { margin-left: -8px; }
  .compact .head h1 { font-size: 17px; }
  .head .side { font-size: 13px; }
  .switch { min-height: 36px; font-size: 14px; }
  .knob { width: 40px; height: 24px; border-radius: 12px; }
  .knob::after { top: 3px; left: 3px; width: 18px; height: 18px; }
  .switch[aria-checked="true"] .knob::after { left: 19px; }
  .alert, .toast { padding: 8px 12px; border-radius: 10px; font-size: 13px; }
  .values { padding: 9px 8px; border-radius: 12px; }
  .values div { font-size: 13px; }
  .values b { font-size: 16px; }
  .values svg { width: 18px; height: 18px; }
  .wire { height: 6px; }
  .row { min-height: 54px; padding: 3px 0; }
  .lever { height: 46px; }
  .tile, .info { min-height: 48px; border-radius: 12px; }
  .info { padding: 5px 12px; font-size: 13px; }
  .info b { font-size: 15px; }
  .info .watt { font-size: 14px; }
  .undo { flex-direction: row; gap: 5px; width: auto; height: 32px; padding: 0 10px; margin-right: 8px; border-radius: 9px; font-size: 13px; }
  .undo svg { width: 16px; height: 16px; }
  .sortable .tile .info { cursor: grab; }
  .add { padding-top: 6px; }
  .note, .help, .text { font-size: 13px; }
  .big { min-height: 40px; border-radius: 12px; font-size: 14px; }
  .big svg { width: 18px; height: 18px; }
  .group { padding: 12px 14px; gap: 12px; border-radius: 12px; margin-bottom: 8px; }
  p.name, .name { font-size: 15px; }
  .stepper .value { min-width: 74px; min-height: 36px; font-size: 15px; }
  .stepper label { width: 74px; }
  .stepper input { width: 52px; height: 34px; border-radius: 8px; font-size: 15px; }
  .pick { min-height: 36px; border-radius: 10px; }
  .days .pick { border-radius: 8px; }
  .more button { min-height: 50px; }
  .option { min-height: 50px; padding: 6px 12px; border-radius: 10px; }
  .input { height: 40px; padding: 0 12px; border-radius: 10px; font-size: 15px; }
  .time { font-size: 16px; }
  .reading { font-size: 15px; }
  dialog { max-width: 460px; }
  .sheet { gap: 12px; padding: 14px 16px 16px; }
  .sheet .head h1 { font-size: 18px; }
  .sheet .head p { font-size: 13px; }
}
@media (min-width: 700px) { dialog { inset: 0; margin: auto; height: fit-content; border-radius: 20px; } }
@media (prefers-reduced-motion: no-preference) {
  dialog[open] { animation: ow-in 0.18s ease-out; }
  @keyframes ow-in { from { transform: translateY(24px); opacity: 0; } }
}
@media (prefers-reduced-motion: reduce) { .sorting .row > *, .sorting .row.held.settle > * { transition: none; } }
`;

const DESIGN_HINT_KEY = "optimum_watt_new_design";
const SAVE_DELAY_MS = 600;

// The last known design, so a page load doesn't flash the other one first.
function designHint() {
  try {
    return localStorage.getItem(DESIGN_HINT_KEY) === "1";
  } catch (err) {
    return false;
  }
}

function rememberDesign(modern) {
  try {
    localStorage.setItem(DESIGN_HINT_KEY, modern ? "1" : "0");
  } catch (err) {
    // Private mode: only the first moment of a page load looks different.
  }
}

/**
 * Show the design chosen in the settings on a card. Returns whether it's the
 * new one, in which case the classic rendering has nothing left to do.
 */
function applyDesign(card, modern, classicEl, compact) {
  if (modern && !card._modern) {
    card._modern = new ModernView(card, compact);
    card.appendChild(card._modern.el);
  } else if (!modern && card._modern) {
    card._modern.close();
    card._modern.el.remove();
    card._modern = null;
  }
  classicEl.style.display = modern ? "none" : "";
  card._onDesign?.(modern);
  card._modern?.update();
  return modern;
}

class ModernView {
  constructor(host, compact) {
    this._host = host;
    this._compact = compact;
    this._tab = "devices";
    this._sheet = null; // {id, page}: the open device and its sub-page
    this._pending = {}; // unsaved changes: {settings | device id: {key: value}}
    this._typing = null; // field currently edited as a number
    this._error = "";
    this._pressedUntil = 0;
    this.el = document.createElement("div");
    const root = (this._root = this.el.attachShadow({ mode: "open" }));
    root.innerHTML = `<style>${MODERN_CSS}</style>
      <div class="ow app"><div class="main"></div><div class="toast" role="alert" hidden></div></div>
      <dialog class="ow"><div class="sheet"></div></dialog>`;
    this._app = root.querySelector(".app");
    this._app.classList.toggle("compact", compact);
    this._app.classList.toggle("sortable", !compact);
    this._main = root.querySelector(".main");
    this._toast = root.querySelector(".toast");
    this._dialog = root.querySelector("dialog");
    this._sheetEl = root.querySelector(".sheet");
    root.addEventListener("click", (e) => this._onClick(e));
    root.addEventListener("change", (e) => this._onChange(e));
    root.addEventListener("input", (e) => this._onInput(e));
    root.addEventListener("pointerdown", (e) => this._onPress(e));
    // While a device is dragged the page must not scroll along, and holding
    // it must not open the browser's menu.
    this._main.addEventListener("touchmove", (e) => this._drag?.held && e.preventDefault(), { passive: false });
    this._main.addEventListener("contextmenu", (e) => this._drag?.touch && e.preventDefault());
    root.addEventListener("focusout", (e) => {
      if (e.target.dataset?.number) this._commitNumber(e.target);
      // Catch up on what was held back while typing. Not right away: the
      // field still has the focus while it is losing it.
      setTimeout(() => this.update());
    });
    root.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.target.localName !== "input") return;
      if (e.target.dataset.hours) this._on_boostcustom();
      e.target.blur();
    });
    this._dialog.addEventListener("close", () => this._closed());
  }

  // -- Data ---------------------------------------------------------------

  get _state() {
    return this._host._latestState;
  }

  get _hass() {
    return this._host._hass;
  }

  /** All devices, with changes that are still being saved applied. */
  get _devices() {
    return (this._state?.devices || []).map((d) => ({ ...d, ...this._pending[d.id] }));
  }

  get _device() {
    return this._devices.find((d) => d.id === this._sheet?.id);
  }

  get _settings() {
    return { ...this._state, ...this._pending.settings };
  }

  async _send(payload) {
    try {
      const state = await this._hass.connection.sendMessagePromise({ entry_id: this._host._entryId, ...payload });
      if (state?.devices) this._host._latestState = state;
      return true;
    } catch (err) {
      this._showError(
        err?.code === "unauthorized"
          ? "Das dürfen nur Administratoren ändern."
          : `Das hat nicht geklappt: ${err?.message || "keine Verbindung"}`
      );
      return false;
    }
  }

  /** Show a change right away and take it back if it is refused. */
  async _apply(change, payload) {
    const before = structuredClone(this._state);
    change(this._state);
    this.update();
    if (!(await this._send(payload))) this._host._latestState = before;
    this.update();
  }

  /** Remember a changed value and save it once the user pauses. */
  _change(scope, fields) {
    this._pending[scope] = { ...this._pending[scope], ...fields };
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => this._save(), SAVE_DELAY_MS);
    this.update();
  }

  async _save() {
    clearTimeout(this._saveTimer);
    const jobs = Object.entries(this._pending).map(async ([scope, fields]) => {
      await this._send(
        scope === "settings"
          ? { type: "optimum_watt/set_settings", ...fields }
          : { type: "optimum_watt/update_device", device_id: scope, ...fields }
      );
      // Saved or rejected: from here on the reported state counts again,
      // except for values changed once more in the meantime.
      const now = this._pending[scope];
      for (const key of Object.keys(fields)) if (now && now[key] === fields[key]) delete now[key];
      if (now && !Object.keys(now).length) delete this._pending[scope];
    });
    await Promise.all(jobs);
    this.update();
  }

  _showError(text) {
    this._error = text;
    clearTimeout(this._errorTimer);
    this._errorTimer = setTimeout(() => {
      this._error = "";
      this.update();
    }, 6000);
    this.update();
  }

  /** Shown instead of the devices, e.g. when there is no instance. */
  showMessage(text) {
    this._message = text;
    this.update();
  }

  close() {
    this._save();
    if (this._dialog.open) this._dialog.close();
  }

  // -- Rendering ----------------------------------------------------------

  update() {
    if (Date.now() < this._pressedUntil || this._drag?.held) {
      this._updateLater = true;
      return;
    }
    const dark = !!this._hass?.themes?.darkMode;
    this._app.classList.toggle("dark", dark);
    this._dialog.classList.toggle("dark", dark);
    this._app.classList.toggle("panel", !!this._host._openMenu);
    const inSheet = this._dialog.open;
    this._toast.hidden = !this._error || inSheet;
    this._toast.textContent = this._error;
    // Never replace a field the user is typing in.
    if (!this._isTyping(this._main)) this._setHtml(this._main, this._mainHtml());
    if (inSheet) this._updateSheet();
  }

  _isTyping(container) {
    const active = this._root.activeElement;
    return !!active && container.contains(active) && (active.localName === "input" || active.localName === "ha-entity-picker");
  }

  /** Replace the content if it changed, keeping focus on the same control. */
  _setHtml(el, html) {
    if (el._html === html) return false;
    const active = this._root.activeElement;
    const focusKey = active && el.contains(active) ? active.dataset.k : null;
    el.innerHTML = html;
    el._html = html;
    if (focusKey) el.querySelector(`[data-k="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
    return true;
  }

  /** A button; `action` runs _on_<action> with the button's data. */
  _button(action, content, { cls = "", data = {}, attrs = "" } = {}) {
    const key = [action, ...Object.values(data)].join(":");
    const extra = Object.entries(data).map(([k, v]) => ` data-${k}="${escapeHtml(v)}"`).join("");
    return `<button type="button" class="${cls}" data-a="${action}" data-k="${escapeHtml(key)}"${extra} ${attrs}>${content}</button>`;
  }

  _iconButton(action, icon, label, options = {}) {
    return this._button(action, owIcon(icon, options.size), {
      ...options,
      cls: "icon",
      attrs: `aria-label="${escapeHtml(label)}" ${options.attrs || ""}`,
    });
  }

  _stepper(scope, key, fields, stored) {
    const field = fields[key];
    const factor = field.factor || 1;
    const label = escapeHtml(field.name);
    const data = { scope, key };
    const typing = this._typing === `${scope}:${key}`;
    return `<div class="stepper">
      ${this._iconButton("step", "minus", `${field.name} verringern`, { data: { ...data, dir: -1 }, attrs: stored <= (field.min || 0) * factor ? "disabled" : "" })}
      ${typing
        ? `<label><input type="number" inputmode="decimal" step="any" min="${field.min || 0}" max="${field.max}" value="${stored / factor}" data-number="1" data-scope="${escapeHtml(scope)}" data-key="${key}" aria-label="${label}">${field.unit}</label>`
        : this._button("type", fieldText(field, stored), { cls: "value", data, attrs: `aria-label="${label}: ${fieldText(field, stored)}. Zahl eingeben"` })}
      ${this._iconButton("step", "plus", `${field.name} erhöhen`, { data: { ...data, dir: 1 }, attrs: stored >= field.max * factor ? "disabled" : "" })}
    </div>`;
  }

  _fieldRow(scope, key, fields, stored, help) {
    return `<div class="field"><div class="label"><span class="name">${fields[key].name}</span><span class="help">${help || fields[key].help}</span></div>${this._stepper(scope, key, fields, stored)}</div>`;
  }

  _deviceField(device, key, help) {
    return this._fieldRow(device.id, key, DEVICE_FIELDS, device[key] || 0, help);
  }

  _choices(action, choices, selected, cls = "") {
    return `<div class="seg ${cls}">${choices
      .map(([value, label, long]) =>
        this._button(action, label, {
          cls: "pick",
          data: { value },
          attrs: `${selected === undefined ? "" : `aria-pressed="${[].concat(selected).includes(value)}"`} ${long ? `aria-label="${long}"` : ""}`,
        })
      )
      .join("")}</div>`;
  }

  _switch(action, on, label, attrs = "") {
    return this._button(action, `<span class="knob"></span>${label ? `<span>${label}</span>` : ""}`, {
      cls: "switch",
      attrs: `role="switch" aria-checked="${!!on}" ${attrs}`,
    });
  }

  _mainHtml() {
    const state = this._state;
    const config = this._host._config || {};
    const menu = this._host._openMenu ? this._iconButton("menu", "menu", "Menü") : "";
    if (!state) {
      return `<div class="head">${menu}<h1>${escapeHtml(config.title ?? "Optimum Watt")}</h1></div><p class="text">${escapeHtml(this._message || "Verbinde …")}</p>`;
    }
    if (this._tab === "settings") return `<div class="head">${this._iconButton("tab", "back", "Zurück zu den Geräten", { data: { tab: "devices" } })}<h1>Einstellungen</h1></div>${this._settingsHtml()}`;

    const controls = !this._compact || config.show_controls !== false;
    const showAuto = !this._compact || config.show_auto_switch !== false;
    const side = this._compact && config.show_surplus ? `<span class="side">${this._surplusText(state).join(" ")}</span>` : "";
    const auto = showAuto
      ? this._switch("auto", state.auto_mode, state.auto_mode ? "Auto" : "Aus", `aria-label="Automatik" ${controls ? "" : "disabled"}`)
      : "";
    const devices = this._devices;
    return `<div class="head">${menu}<h1>${escapeHtml(config.title ?? "Optimum Watt")}</h1>${side}${auto}${this._compact ? "" : this._iconButton("tab", "gear", "Einstellungen", { data: { tab: "settings" } })}</div>
      ${this._alertHtml(state)}
      ${this._compact ? "" : this._valuesHtml(state)}
      ${devices.length ? `<div class="wire ${this._compact ? "start" : ""}"></div>` : ""}
      ${devices.map((d, i) => this._rowHtml(d, i === devices.length - 1, controls)).join("")}
      ${devices.length ? "" : '<p class="text" style="padding: 16px 4px">Noch keine Geräte. Lege dein erstes Gerät an.</p>'}
      ${this._compact ? "" : `<div class="add">${this._button("add", `${owIcon("plus")}Gerät hinzufügen`, { cls: "big soft" })}</div>
      ${devices.length > 1 ? '<p class="note" style="margin: 12px 4px 0">Wer weiter oben hängt, kommt zuerst dran. <span class="touch">Zum Umsortieren ein Gerät gedrückt halten und ziehen.</span><span class="dense">Zum Umsortieren ein Gerät mit der Maus ziehen.</span></p>' : ""}`}`;
  }

  _surplusText(state) {
    const w = state.surplus_w;
    if (w === null || w === undefined) return ["–", "kein Messwert"];
    return [powerText(Math.abs(w)), w <= -1 ? "aus dem Netz" : "übrig"];
  }

  _alertHtml(state) {
    let text = "";
    if (state.sensor_stale) {
      text = `Seit über ${minutesText(state.sensor_timeout_s / 60)} kommt kein neuer Wert von einem Leistungs-Sensor. Zur Sicherheit gehen die Geräte nacheinander aus.`;
    } else if (state.evaluate_age_s > 45) {
      text = `Die Regelung reagiert seit ${Math.round(state.evaluate_age_s)} s nicht mehr. Hält das an, lade Optimum Watt unter „Geräte & Dienste“ neu.`;
    }
    return text ? `<p class="alert" role="alert">${escapeHtml(text)}</p>` : "";
  }

  _valuesHtml(state) {
    const item = (icon, color, value, label) => `<div><span style="color: var(--${color})">${owIcon(icon)}</span><b>${value}</b>${label}</div>`;
    const items = [];
    if (state.has_pv_production_entity) items.push(item("sun", "live", powerText(state.production_w), "Sonne"));
    if (state.has_storage_entity || state.has_storage_soc_entity) {
      const w = state.storage_w;
      const doing = w > 20 ? "lädt" : w < -20 ? "entlädt" : "";
      const soc = state.storage_soc;
      const power = w === null || w === undefined ? "–" : powerText(Math.abs(w));
      if (state.has_storage_soc_entity) {
        items.push(item("battery", "act", soc === null || soc === undefined ? "–" : `${Math.floor(soc)} %`, doing ? `${doing} ${power}` : "Speicher"));
      } else items.push(item("battery", "act", power, `Speicher ${doing}`));
    }
    items.push(item("grid", "ink", ...this._surplusText(state)));
    return `<div class="values">${items.join("")}</div>`;
  }

  _readingText(entityId, reading) {
    const stateObj = this._hass.states[entityId];
    const raw = stateObj ? stateObj.state : reading?.state;
    if (raw === undefined || raw === null || raw === "unavailable" || raw === "unknown") return "–";
    if (stateObj && this._hass.formatEntityState) return this._hass.formatEntityState(stateObj);
    const unit = stateObj ? stateObj.attributes.unit_of_measurement : reading?.unit;
    return `${raw}${unit ? ` ${unit}` : ""}`;
  }

  _rowHtml(device, last, controls) {
    const { text, soon, bad } = deviceStatus(device, this._state.auto_mode);
    const on = device.active;
    const wire = on ? "var(--live)" : "var(--dead)";
    const lever = `<svg viewBox="0 0 104 60" fill="none" stroke-width="4" stroke-linecap="round" aria-hidden="true">
      <path d="M20 15Q20 30 35 30H46" stroke="var(--live)"/><path d="M78 30H104" stroke="${wire}"/>
      <path d="${on ? "M46 30H78" : "M46 30L74 8"}" stroke="${on || soon ? "var(--live)" : "var(--dead)"}" ${soon ? 'stroke-dasharray="3 8"' : ""}/>
      <circle cx="46" cy="30" r="6" fill="var(--live)"/><circle cx="78" cy="30" r="6" fill="${wire}"/></svg>`;
    const byHand = !!device.boost_until || device.mode === "on" || device.mode === "off";
    // A schedule outranks the mode, and "Nicht regeln" means hands off: in
    // both cases a tap on the switch explains instead of doing nothing.
    const locked = !device.boost_until && (device.schedule_active || device.mode === "disabled");
    const extra = (device.info_readings || []).map((r) => this._readingText(r.entity_id, r));
    // Only while it counts: a device that is off by hand isn't made to run.
    if (device.min_runtime_s && !this._compact && this._state.auto_mode && device.mode_effective === "auto") {
      const ran = `heute ${minutesText(Math.floor(device.runtime_today_s / 60))} von ${minutesText(device.min_runtime_s / 60)}`;
      extra.push(ran.replace(/ /g, "\u00a0"));
    }
    let watt = this._compact ? "" : powerText(device.power_w);
    if (this._compact && this._host._config?.show_power) {
      const reading = (device.info_readings || []).find((r) => ["W", "kW"].includes(r.unit) && Number.isFinite(parseFloat(r.state)));
      if (reading) watt = this._readingText(reading.entity_id, reading);
    }
    const info = `<span><b>${escapeHtml(device.name)}</b><span class="state">${escapeHtml(text)}</span>${
      extra.length && !this._compact ? `<span class="extra">${escapeHtml(extra.join(", "))}</span>` : ""
    }</span>${watt ? `<span class="watt ${byHand && controls ? "spare" : ""}">${escapeHtml(watt)}</span>` : ""}`;
    const data = { id: device.id };
    return `<div class="row ${last ? "last" : ""}">
      ${controls
        ? this._button(locked ? "open" : "toggle", lever, { cls: "lever", data: { ...data, part: "lever" }, attrs: `aria-pressed="${on}" aria-label="${escapeHtml(device.name)} ${locked ? "öffnen" : on ? "ausschalten" : "einschalten"}"` })
        : `<span class="lever">${lever}</span>`}
      <div class="tile ${bad ? "bad" : on ? "on" : ""}">
        ${controls ? this._button("open", info, { cls: "info", data }) : `<div class="info">${info}</div>`}
        ${byHand && controls ? this._button("release", `${owIcon("undo", 20)}Auto`, { cls: "undo", data, attrs: `aria-label="${escapeHtml(device.name)} zurück auf Automatik"` }) : ""}
      </div></div>`;
  }

  _settingsHtml() {
    const s = this._settings;
    const mode = s.cascade_mode === "sequential" ? "sequential" : "parallel";
    const version = [s.version && `v${s.version}`, s.build && `build ${s.build}`].filter(Boolean).join(" · ");
    return `<div class="group"><span class="name">Verzögerungen</span>
        ${this._choices("cascade", [["parallel", "Parallel"], ["sequential", "Nacheinander"]], mode, "two")}
        <p class="help">${mode === "parallel" ? "Mehrere Geräte können gleichzeitig warten. Geschaltet wird trotzdem eins nach dem anderen." : "Ein Gerät wartet erst, wenn die davor eingerechnet sind."}</p></div>
      <div class="group">${Object.keys(SETTING_FIELDS)
        .filter((key) => !SETTING_FIELDS[key].needs || s[SETTING_FIELDS[key].needs])
        .map((key) => this._fieldRow("settings", key, SETTING_FIELDS, s[key] || 0))
        .join("")}</div>
      <div class="group"><div class="field"><div class="label"><span class="name">Neues Design</span><span class="help">Ausschalten bringt das bisherige Aussehen zurück</span></div>${this._switch("design", true, "", 'aria-label="Neues Design"')}</div></div>
      <p class="note" style="padding: 0 4px">${version ? `Optimum Watt ${escapeHtml(version)}` : ""}</p>`;
  }

  // -- Sheet: one device and its sub-pages ----------------------------------

  _openSheet(id, page = "main") {
    this._sheet = { id, page };
    this._typing = null;
    this._confirmDelete = false;
    this._customBoost = false;
    this._sheetEl._html = null;
    if (!this._dialog.open) this._dialog.showModal();
    this._updateSheet();
    this._sheetEl.scrollTop = 0;
  }

  _closed() {
    this._sheet = null;
    this._typing = null;
    this._save();
  }

  _updateSheet() {
    const { page } = this._sheet;
    const device = this._device;
    if (page !== "new" && !device) {
      // Deleted elsewhere in the meantime.
      this._dialog.close();
      return;
    }
    const toast = this._error ? `<p class="toast" role="alert">${escapeHtml(this._error)}</p>` : "";
    if (this._isTyping(this._sheetEl)) return;
    const html = this[`_page_${page}`](device);
    const changed = this._setHtml(this._sheetEl, html + toast);
    if (changed) this._mountPickers(device);
    else this._sheetEl.querySelectorAll("ha-entity-picker").forEach((p) => (p.hass = this._hass));
  }

  _sheetHead(title, sub, backTo) {
    return `<div class="head">${backTo ? this._iconButton("page", "back", "Zurück", { data: { page: backTo } }) : ""}
      <div style="flex: 1; min-width: 0"><h1>${escapeHtml(title)}</h1><p>${sub}</p></div>
      ${this._iconButton("close", "close", "Schließen")}</div>`;
  }

  _page_main(device) {
    const status = deviceStatus(device, this._state.auto_mode).text;
    const ran = Math.floor((device.runtime_today_s || 0) / 60);
    const sub = `${status[0].toUpperCase()}${status.slice(1)}, heute ${ran ? minutesText(ran) : "noch nicht gelaufen"}`;
    const mode = device.boost_until ? null : device.mode;
    const showDisabled = !this._compact || this._host._config?.show_disabled;
    const modes = MODE_LABELS.filter(([m]) => m !== "disabled" || showDisabled);
    const boost = [...BOOST_CHOICES, ["custom", "Andere"]];
    const head = `${this._sheetHead(device.name, escapeHtml(sub))}
      ${this._choices("mode", modes, mode, modes.length === 3 ? "three" : "")}
      ${device.schedule_active && !device.boost_until ? `<p class="text">Gerade gilt eine Schaltzeit. Deine Auswahl wirkt erst danach, „Jetzt an für“ sofort.</p>` : ""}
      <p class="name">Jetzt an für</p>
      ${this._choices("boost", boost, undefined, "three")}
      ${this._customBoost ? `<div class="field"><label class="label"><span class="name">Stunden</span><span class="help">Höchstens 24</span></label><input class="input" style="width: 110px" type="number" inputmode="decimal" step="any" min="0.1" max="24" value="${Number.isFinite(this._hours) ? this._hours : ""}" data-hours="1" aria-label="Stunden">${this._button("boostcustom", "Start", { cls: "pick", attrs: 'aria-pressed="true" style="width: 90px"' })}</div>` : ""}`;
    if (this._compact) return head;

    const ids = this._devices.map((d) => d.id);
    const place = ids.indexOf(device.id);
    const basis = BASIS_CHOICES.find((b) => b.value === device.threshold_basis) || BASIS_CHOICES[0];
    const names = (device.info_entities || []).map((id) => this._entityName(id));
    const more = [
      ["when", "Einschalten, wenn", basis.name + (device.min_soc_percent ? `, Speicher ab ${Math.round(device.min_soc_percent)} %` : "")],
      ["runtime", "Mindestlaufzeit", [
        device.min_runtime_s ? `${minutesText(device.min_runtime_s / 60)} am Tag bis ${device.min_runtime_deadline} Uhr` : "",
        device.min_on_duration_s ? `${minutesText(device.min_on_duration_s / 60)} am Stück` : "",
      ].filter(Boolean).join(", ") || "Aus"],
      ["schedules", "Schaltzeiten", (device.schedules || []).map((s) => `${s.start} bis ${s.end} ${modeLabel(s.action)}`).join(", ") || "Keine"],
      ["sensors", "Zusatzsensoren", names.join(", ") || "Keine"],
      ["name", "Name und Schalter", device.entity_id],
    ];
    return `${head}
      ${this._deviceField(device, "power_w", device.threshold_basis === "production" ? "So viel muss die Anlage liefern" : "")}
      ${this._deviceField(device, "on_delay_s")}
      ${this._deviceField(device, "off_delay_s")}
      <div class="field"><div class="label"><span class="name">Vorrang</span><span class="help">Platz ${place + 1} von ${ids.length}</span></div><div class="stepper">
        ${this._iconButton("move", "up", "Weiter nach vorn", { data: { dir: -1 }, attrs: place === 0 ? "disabled" : "" })}
        ${this._iconButton("move", "down", "Weiter nach hinten", { data: { dir: 1 }, attrs: place === ids.length - 1 ? "disabled" : "" })}</div></div>
      <div class="more">${more
        .map(([page, name, value]) =>
          this._button("page", `<span class="label"><span class="name">${name}</span><span class="help">${escapeHtml(value)}</span></span>${owIcon("next", 20)}`, { data: { page } })
        )
        .join("")}</div>`;
  }

  _page_when(device) {
    const options = BASIS_CHOICES.map((b) => {
      const on = device.threshold_basis === b.value;
      const missing = b.needs && !this._state[b.needs];
      return this._button(
        "basis",
        `<span class="label"><span class="name">${b.name}</span><span class="help">${missing ? "Dafür fehlt noch der passende Sensor in den Integrationseinstellungen." : b.help}</span></span><span class="tick">${owIcon("check")}</span>`,
        { cls: "option", data: { value: b.value }, attrs: `role="radio" aria-checked="${on}" ${missing && !on ? "disabled" : ""}` }
      );
    });
    const socHelp = this._state.has_storage_soc_entity ? "" : "Dafür fehlt noch der Ladestand-Sensor in den Integrationseinstellungen.";
    return `${this._sheetHead("Einschalten, wenn", escapeHtml(device.name), "main")}
      <div class="options" role="radiogroup" aria-label="Einschalten, wenn">${options.join("")}</div>
      ${this._deviceField(device, "min_soc_percent", socHelp)}
      ${this._deviceField(device, "hysteresis_w")}`;
  }

  _page_runtime(device) {
    return `${this._sheetHead("Mindestlaufzeit", escapeHtml(device.name), "main")}
      ${this._deviceField(device, "min_runtime_s")}
      ${device.min_runtime_s ? `<label class="stack"><span class="name">Fertig bis</span><input class="input" type="time" value="${escapeHtml(device.min_runtime_deadline || "18:00")}" data-deadline="1"></label>
      <p class="text">Reicht die Sonne bis dahin nicht, geht das Gerät rechtzeitig von selbst an, notfalls mit Strom aus dem Netz.</p>` : ""}
      <div class="line"></div>
      ${this._deviceField(device, "min_on_duration_s")}`;
  }

  _page_schedules(device) {
    const list = (device.schedules || []).map((s, i) =>
      this._button("schedule", `<span class="label"><span class="name time">${s.start} bis ${s.end} Uhr</span><span class="help">${daysText(s.days)}</span></span><span style="font-weight: 500">${modeLabel(s.action)}</span>${owIcon("next", 20)}`, { cls: "option", data: { index: i } })
    );
    return `${this._sheetHead("Schaltzeiten", escapeHtml(device.name), "main")}
      <p class="text">In diesen Zeiten gilt die feste Aktion statt der eingestellten Betriebsart.${list.length > 1 ? " Überschneiden sich zwei, zählt die untere." : ""}</p>
      ${list.length ? `<div class="options">${list.join("")}</div>` : '<p class="name">Noch keine Schaltzeit.</p>'}
      ${this._button("schedule", `${owIcon("plus")}Schaltzeit hinzufügen`, { cls: "big soft", data: { index: -1 } })}`;
  }

  _page_schedule(device) {
    const s = this._schedule;
    return `${this._sheetHead("Schaltzeit", escapeHtml(device.name), "schedules")}
      <div class="pair"><label class="stack"><span class="name">Von</span><input class="input" type="time" value="${s.start}" data-time="start"></label>
      <label class="stack"><span class="name">Bis</span><input class="input" type="time" value="${s.end}" data-time="end"></label></div>
      <p class="name">Tage</p>
      ${this._choices("day", DAY_SHORT.map((d, i) => [i, d, DAY_LONG[i]]), s.days, "days")}
      <p class="name">In dieser Zeit ist das Gerät</p>
      ${this._choices("action", MODE_LABELS, s.action)}
      ${this._button("scheduledone", "Fertig", { cls: "big go" })}
      ${this._scheduleIndex >= 0 ? this._button("scheduledelete", "Schaltzeit löschen", { cls: "big del" }) : ""}`;
  }

  _entityName(entityId) {
    return this._hass.states[entityId]?.attributes.friendly_name || entityId;
  }

  _page_sensors(device) {
    const list = (device.info_entities || []).map((id, i) =>
      `<div class="option" style="padding-right: 4px"><span class="label"><span class="name">${escapeHtml(this._entityName(id))}</span><span class="help">${escapeHtml(id)}</span></span><span class="reading">${escapeHtml(this._readingText(id))}</span>${this._iconButton("sensorremove", "close", `${this._entityName(id)} entfernen`, { size: 20, data: { index: i } })}</div>`
    );
    return `${this._sheetHead("Zusatzsensoren", escapeHtml(device.name), "main")}
      <p class="text">Die Werte stehen in der Übersicht beim Gerät. Auf das Schalten haben sie keinen Einfluss.</p>
      ${list.length ? `<div class="options">${list.join("")}</div>` : ""}
      <p class="name">Sensor hinzufügen</p><div data-picker="sensor"></div>`;
  }

  _page_name(device) {
    return `${this._sheetHead("Name und Schalter", `Geräte-ID <code>${escapeHtml(device.id)}</code>`, "main")}
      <label class="stack"><span class="name">Name</span><input class="input" type="text" value="${escapeHtml(device.name)}" data-name="1"></label>
      <div class="stack"><span class="name">Dieser Schalter wird geschaltet</span><div data-picker="switch"></div></div>
      ${this._button("remove", this._confirmDelete ? "Wirklich löschen?" : "Gerät löschen", { cls: "big del" })}`;
  }

  _page_new() {
    const d = this._draft;
    return `${this._sheetHead("Neues Gerät", "Alles Weitere stellst du danach ein")}
      <label class="stack"><span class="name">Name</span><input class="input" type="text" value="${escapeHtml(d.name)}" placeholder="z. B. Boiler" data-name="1"></label>
      <div class="stack"><span class="name">Dieser Schalter wird geschaltet</span><div data-picker="switch"></div></div>
      ${this._fieldRow("draft", "power_w", DEVICE_FIELDS, d.power_w)}
      ${this._button("create", "Gerät anlegen", { cls: "big go", attrs: this._draftReady() ? "" : "disabled" })}`;
  }

  _draftReady() {
    return !!this._draft.name.trim() && this._draft.entity_id.includes(".") && this._draft.power_w > 0;
  }

  _mountPickers(device) {
    this._sheetEl.querySelectorAll("[data-picker]").forEach((slot) => {
      const forSwitch = slot.dataset.picker === "switch";
      const domains = forSwitch ? ["switch", "input_boolean", "light", "fan"] : null;
      const value = !forSwitch ? "" : this._sheet.page === "new" ? this._draft.entity_id : device.entity_id;
      const picked = (entityId) => this._picked(forSwitch, entityId);
      if (customElements.get("ha-entity-picker")) {
        const picker = document.createElement("ha-entity-picker");
        picker.hass = this._hass;
        picker.value = value;
        if (domains) picker.includeDomains = domains;
        picker.allowCustomEntity = true;
        picker.addEventListener("value-changed", (e) => {
          e.stopPropagation();
          picked(e.detail.value || "");
        });
        slot.appendChild(picker);
        return;
      }
      const input = document.createElement("input");
      input.className = "input";
      input.placeholder = forSwitch ? "switch.beispiel" : "sensor.beispiel";
      input.value = value;
      input.setAttribute("list", "ow-entities");
      input.setAttribute("aria-label", forSwitch ? "Schalter" : "Sensor");
      input.addEventListener("change", () => picked(input.value.trim()));
      const list = document.createElement("datalist");
      list.id = "ow-entities";
      Object.keys(this._hass.states)
        .filter((id) => (domains ? domains.includes(id.split(".")[0]) : /^(sensor|number|binary_sensor|climate)\./.test(id)))
        .forEach((id) => list.appendChild(new Option(id, id)));
      slot.append(input, list);
      const page = this._sheet.page;
      loadEntityPicker().then(() => {
        if (!customElements.get("ha-entity-picker") || this._sheet?.page !== page || this._isTyping(this._sheetEl)) return;
        this._sheetEl._html = null;
        this._updateSheet();
      });
    });
  }

  _picked(forSwitch, entityId) {
    if (this._sheet?.page === "new") {
      this._draft.entity_id = entityId;
      this._refreshCreate();
    } else if (!entityId.includes(".")) {
      return;
    } else if (forSwitch) {
      if (entityId !== this._device.entity_id) this._change(this._sheet.id, { entity_id: entityId });
    } else {
      const list = this._device.info_entities || [];
      if (list.includes(entityId)) return;
      // Give the picker's focus up first, so the page may be redrawn.
      this._root.activeElement?.blur();
      this._sheetEl._html = null;
      this._change(this._sheet.id, { info_entities: [...list, entityId] });
    }
  }

  _refreshCreate() {
    const button = this._sheetEl.querySelector('[data-a="create"]');
    if (button) button.disabled = !this._draftReady();
  }

  // -- Events ---------------------------------------------------------------

  /** Redrawing between press and release would swallow the click. */
  _onPress(e) {
    this._pressedOn = e.target;
    this._pressedUntil = Date.now() + 1500;
    const release = () => {
      window.removeEventListener("pointerup", release, true);
      window.removeEventListener("pointercancel", release, true);
      setTimeout(() => {
        this._pressedUntil = 0;
        if (this._updateLater) this.update();
        this._updateLater = false;
      }, 30);
    };
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", release, true);
    const row = e.button === 0 && !this._drag && !this._compact && e.target.closest?.(".info")?.closest(".row");
    if (row && this._devices.length > 1) this._prepareDrag(e, row);
  }

  // -- Sorting by dragging: right away with a mouse, after holding with a finger

  _prepareDrag(e, row) {
    const drag = (this._drag = { row, touch: e.pointerType !== "mouse", pointer: e.pointerId, x: e.clientX, y: e.clientY, startY: e.clientY });
    const move = (ev) => {
      if (ev.pointerId !== drag.pointer) return;
      const distance = Math.hypot(ev.clientX - drag.x, ev.clientY - drag.startY);
      drag.y = ev.clientY;
      if (drag.held) this._moveDrag();
      else if (drag.touch && distance > 10) stop(); // scrolling
      else if (!drag.touch && distance > 5) this._startDrag();
    };
    const stop = () => {
      clearTimeout(drag.timer);
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", cancel, true);
      if (!drag.held) this._drag = null;
    };
    const up = (ev) => {
      if (ev.pointerId !== drag.pointer) return;
      stop();
      if (drag.held) this._endDrag(drag.to);
    };
    const cancel = (ev) => {
      if (ev.pointerId !== drag.pointer) return;
      stop();
      if (drag.held) this._endDrag(drag.from);
    };
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", cancel, true);
    if (drag.touch) drag.timer = setTimeout(() => this._startDrag(), 350);
  }

  _startDrag() {
    const drag = this._drag;
    if (!drag.row.isConnected) return; // redrawn in the meantime
    drag.held = true;
    drag.rows = [...this._main.querySelectorAll(".row")];
    drag.boxes = drag.rows.map((row) => row.getBoundingClientRect());
    drag.from = drag.to = drag.rows.indexOf(drag.row);
    drag.top = this._main.getBoundingClientRect().top;
    drag.scroller = this._scroller();
    drag.row.classList.add("held");
    this._main.classList.add("sorting");
    if (drag.touch) navigator.vibrate?.(15);
    const scroll = () => {
      if (this._drag !== drag || drag.done) return;
      const edge = drag.y < 80 ? drag.y - 80 : drag.y > window.innerHeight - 100 ? drag.y - window.innerHeight + 100 : 0;
      if (edge) {
        drag.scroller.scrollTop += edge / 8;
        this._moveDrag();
      }
      requestAnimationFrame(scroll);
    };
    requestAnimationFrame(scroll);
    this._moveDrag();
  }

  _scroller() {
    for (let el = this.el; el; el = el.assignedSlot || el.parentElement || el.getRootNode().host) {
      if (el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY)) return el;
    }
    return document.scrollingElement;
  }

  _shiftRow(row, y) {
    for (const el of row.children) el.style.transform = y ? `translateY(${y}px)` : "";
  }

  _moveDrag() {
    const { boxes, rows, from, row, y, startY, top } = this._drag;
    const box = boxes[from];
    // How far the page has scrolled since the start counts as well.
    const scrolled = top - this._main.getBoundingClientRect().top;
    const min = boxes[0].top - box.top;
    const max = boxes[boxes.length - 1].bottom - box.bottom;
    const shift = Math.min(max, Math.max(min, y - startY + scrolled));
    // A neighbour makes room once the dragged edge has passed its middle.
    const passed = (b, i) => (i < from ? box.top : box.bottom) + shift > b.top + b.height / 2;
    const to = (this._drag.to = boxes.filter((b, i) => i !== from && passed(b, i)).length);
    rows.forEach((other, i) => {
      if (i === from) return;
      this._shiftRow(other, i > from && i <= to ? -box.height : i < from && i >= to ? box.height : 0);
    });
    this._shiftRow(row, shift);
  }

  _endDrag(to) {
    const drag = this._drag;
    const { boxes, rows, row, from } = drag;
    drag.done = true;
    this._ignoreClickUntil = Date.now() + 100;
    // Let it slide into its place, then draw the new order.
    const passed = boxes.slice(Math.min(from, to), Math.max(from, to) + 1).reduce((sum, b) => sum + b.height, 0) - boxes[from].height;
    row.classList.add("settle");
    this._shiftRow(row, to > from ? passed : -passed);
    setTimeout(() => {
      this._drag = null;
      this._main.classList.remove("sorting");
      row.classList.remove("held", "settle");
      rows.forEach((r) => this._shiftRow(r, 0));
      const ids = this._state.devices.map((d) => d.id);
      const id = row.querySelector("[data-id]").dataset.id;
      const at = ids.indexOf(id);
      if (to === from || at < 0) this.update();
      else {
        ids.splice(to, 0, ids.splice(at, 1)[0]);
        this._reorder(ids);
      }
    }, 150);
  }

  _reorder(ids) {
    this._apply((state) => state.devices.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)), {
      type: "optimum_watt/reorder_devices",
      device_ids: ids,
    });
  }

  _onClick(e) {
    this._pressedUntil = 0;
    if (Date.now() < this._ignoreClickUntil) return; // the end of a drag
    // A tap next to the sheet closes it, dragging out of a field doesn't.
    if (e.target === this._dialog && this._pressedOn === this._dialog) {
      this._dialog.close();
      return;
    }
    const button = e.target.closest?.("[data-a]");
    if (!button || button.disabled) return;
    // Not every browser moves the focus on a tap. Leaving the field first
    // saves what was typed there.
    if (this._root.activeElement !== button) button.focus({ preventScroll: true });
    this[`_on_${button.dataset.a}`](button.dataset);
  }

  _onInput(e) {
    if (e.target.dataset.hours) this._hours = e.target.valueAsNumber;
    if (!e.target.dataset.name) return;
    const name = e.target.value;
    if (this._sheet.page === "new") {
      this._draft.name = name;
      this._refreshCreate();
    } else if (name.trim()) {
      this._change(this._sheet.id, { name: name.trim() });
    }
  }

  _onChange(e) {
    const { deadline, time } = e.target.dataset;
    const value = e.target.value;
    if (deadline && value) this._change(this._sheet.id, { min_runtime_s: this._device.min_runtime_s, min_runtime_deadline: value });
    if (time) this._schedule[time] = value;
  }

  _commitNumber(input) {
    if (this._typing === null) return;
    const { scope, key } = input.dataset;
    const field = (scope === "settings" ? SETTING_FIELDS : DEVICE_FIELDS)[key];
    this._typing = null;
    const value = input.valueAsNumber;
    if (Number.isFinite(value)) {
      this._setNumber(scope, key, Math.round(Math.min(field.max, Math.max(field.min || 0, value)) * (field.factor || 1)));
    }
  }

  _numberValue(scope, key) {
    if (scope === "draft") return this._draft[key];
    return (scope === "settings" ? this._settings : this._device)[key] || 0;
  }

  _setNumber(scope, key, value) {
    if (value === this._numberValue(scope, key)) return;
    if (scope === "draft") {
      this._draft[key] = value;
      this.update();
      return;
    }
    const fields = { [key]: value };
    // The daily minimum only works together with a time of day.
    if (key === "min_runtime_s") fields.min_runtime_deadline = value ? this._device.min_runtime_deadline || "18:00" : "";
    this._change(scope, fields);
  }

  _on_step({ scope, key, dir }) {
    const field = (scope === "settings" ? SETTING_FIELDS : DEVICE_FIELDS)[key];
    this._setNumber(scope, key, steppedValue(field, this._numberValue(scope, key), Number(dir)));
  }

  _on_type({ scope, key }) {
    this._typing = `${scope}:${key}`;
    this.update();
    const input = this._root.querySelector("[data-number]");
    input?.focus();
    input?.select();
  }

  _on_menu() {
    this._host._openMenu();
  }

  _on_tab({ tab }) {
    this._tab = tab;
    this.update();
  }

  _on_auto() {
    const enabled = !this._state.auto_mode;
    this._apply((state) => (state.auto_mode = enabled), { type: "optimum_watt/set_auto_mode", enabled });
  }

  _on_cascade({ value }) {
    this._change("settings", { cascade_mode: value });
  }

  _on_design() {
    this._send({ type: "optimum_watt/set_settings", new_design: false }).then((ok) => ok && this._host._render());
  }

  _on_open({ id }) {
    this._openSheet(id);
  }

  _on_close() {
    this._dialog.close();
  }

  _on_page({ page }) {
    this._openSheet(this._sheet.id, page);
  }

  _setMode(id, mode) {
    this._apply((state) => {
      const device = state.devices.find((d) => d.id === id);
      Object.assign(device, { mode, boost_until: null, remaining_seconds: null, wait_reason: null });
      if (!device.schedule_active) device.mode_effective = mode;
    }, { type: "optimum_watt/update_device", device_id: id, mode });
  }

  _on_toggle({ id }) {
    this._setMode(id, this._state.devices.find((d) => d.id === id).active ? "off" : "on");
  }

  _on_release({ id }) {
    this._setMode(id, "auto");
  }

  _on_mode({ value }) {
    this._setMode(this._sheet.id, value);
  }

  _on_boost({ value }) {
    if (value === "custom") {
      this._customBoost = !this._customBoost;
      this._hours = 3;
      this.update();
      return;
    }
    this._boost(Number(value));
  }

  _on_boostcustom() {
    const minutes = Math.round(this._hours * 60);
    if (minutes >= 1 && minutes <= 1440) this._boost(minutes);
    else this._showError("Bitte eine Zahl zwischen 0,1 und 24 eingeben.");
  }

  _boost(minutes) {
    const { id } = this._sheet;
    this._customBoost = false;
    this._apply((state) => {
      const boost_until = new Date(Date.now() + minutes * 60000).toISOString();
      Object.assign(state.devices.find((d) => d.id === id), { mode: "auto", boost_until, remaining_seconds: null, wait_reason: null });
    }, { type: "optimum_watt/boost_device", device_id: id, minutes });
  }

  _on_move({ dir }) {
    const ids = this._state.devices.map((d) => d.id);
    const from = ids.indexOf(this._sheet.id);
    const to = from + Number(dir);
    if (to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to], ids[from]];
    this._reorder(ids);
  }

  _on_basis({ value }) {
    this._change(this._sheet.id, { threshold_basis: value });
  }

  _on_schedule({ index }) {
    this._scheduleIndex = Number(index);
    const existing = this._device.schedules?.[this._scheduleIndex];
    this._schedule = existing
      ? { ...existing, days: [...existing.days] }
      : { id: Math.random().toString(36).slice(2, 10), start: "10:00", end: "14:00", days: [0, 1, 2, 3, 4, 5, 6], action: "on" };
    this._openSheet(this._sheet.id, "schedule");
  }

  _on_day({ value }) {
    const day = Number(value);
    const { days } = this._schedule;
    this._schedule.days = days.includes(day) ? days.filter((d) => d !== day) : [...days, day].sort((a, b) => a - b);
    this.update();
  }

  _on_action({ value }) {
    this._schedule.action = value;
    this.update();
  }

  _on_scheduledone() {
    const { start, end, days } = this._schedule;
    if (!days.length || !start || !end || start === end) {
      this._showError(days.length ? "Von und Bis müssen sich unterscheiden." : "Wähle mindestens einen Tag.");
      return;
    }
    const list = [...(this._device.schedules || [])];
    if (this._scheduleIndex >= 0) list[this._scheduleIndex] = this._schedule;
    else list.push(this._schedule);
    this._change(this._sheet.id, { schedules: list });
    this._openSheet(this._sheet.id, "schedules");
  }

  _on_scheduledelete() {
    this._change(this._sheet.id, { schedules: this._device.schedules.filter((_, i) => i !== this._scheduleIndex) });
    this._openSheet(this._sheet.id, "schedules");
  }

  _on_sensorremove({ index }) {
    this._change(this._sheet.id, { info_entities: this._device.info_entities.filter((_, i) => i !== Number(index)) });
  }

  _on_remove() {
    if (!this._confirmDelete) {
      this._confirmDelete = true;
      this.update();
      return;
    }
    const { id } = this._sheet;
    delete this._pending[id];
    this._dialog.close();
    this._send({ type: "optimum_watt/remove_device", device_id: id }).then(() => this.update());
  }

  _on_add() {
    this._draft = { name: "", entity_id: "", power_w: 1000 };
    this._openSheet(null, "new");
  }

  async _on_create() {
    const { name, entity_id, power_w } = this._draft;
    const known = new Set(this._state.devices.map((d) => d.id));
    if (!(await this._send({ type: "optimum_watt/add_device", name: name.trim(), entity_id, power_w }))) return;
    const created = this._state.devices.find((d) => !known.has(d.id));
    if (created && this._sheet?.page === "new") this._openSheet(created.id);
    this.update();
  }
}

class OptimumWattCard extends HTMLElement {
  setConfig(config) {
    this._config = config || {};
    this._built = false;
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._built) {
      this._modern?.close();
      this._modern = null;
      this._buildStaticShell();
      this._built = true;
      if (this._latestState) this._render();
      else if (designHint()) applyDesign(this, true, this._root, false);
    }
    this._subscribe();
    this._modern?.update();
    if (this._root) {
      this._root.querySelectorAll("ha-entity-picker").forEach((p) => {
        p.hass = hass;
      });
    }
  }

  getCardSize() {
    const deviceCount = this._latestState?.devices?.length ?? 2;
    return 3 + deviceCount + (this._formOpen() ? 2 : 0);
  }

  connectedCallback() {
    if (this._built && this._hass && !this._subscribed) this._subscribe();
  }

  disconnectedCallback() {
    unsubscribeCard(this);
    this._modern?.close();
  }

  _formOpen() {
    return (
      (this._editingId !== null && this._editingId !== undefined) ||
      this._addingNew ||
      this._editingPriorityId !== null && this._editingPriorityId !== undefined
    );
  }

  _subscribe() {
    subscribeCard(this, () => this._renderError("Keine Optimum-Watt-Instanz gefunden."));
  }

  async _callWS(payload) {
    return this._hass.connection.sendMessagePromise({ entry_id: this._entryId, ...payload });
  }

  _renderError(message) {
    if (!this._els) return;
    this._modern?.showMessage(message);
    this._els.devices.innerHTML = `<div class="em-empty">${escapeHtml(message)}</div>`;
  }

  // -- Actions -----------------------------------------------------------

  _toggleAuto() {
    if (!this._latestState) return;
    const enabled = !this._latestState.auto_mode;
    // Optimistic: reflect the click instantly, the next push confirms it.
    this._latestState.auto_mode = enabled;
    this._render();
    this._callWS({ type: "optimum_watt/set_auto_mode", enabled });
  }

  _setMode(deviceId, mode) {
    const device = this._latestState?.devices.find((d) => d.id === deviceId);
    if (device) {
      // Optimistic: flip the button state instantly instead of waiting for
      // the round trip (which may include an actual switch call to real
      // hardware and would otherwise make the button feel unresponsive).
      device.mode = mode;
      device.remaining_seconds = null;
      device.wait_reason = null;
      device.boost_until = null;
      if (mode === "disabled") device.status = "disabled";
      else if (mode === "on") device.status = "manual_on";
      else if (mode === "off") device.status = "manual_off";
      else device.status = device.active ? "auto_on" : "auto_off";
      this._render();
    }
    this._callWS({ type: "optimum_watt/update_device", device_id: deviceId, mode });
  }

  _moveDevice(deviceId, direction) {
    const ids = this._latestState.devices.map((d) => d.id);
    const idx = ids.indexOf(deviceId);
    const swapIdx = idx + direction;
    if (swapIdx < 0 || swapIdx >= ids.length) return;
    [ids[idx], ids[swapIdx]] = [ids[swapIdx], ids[idx]];
    this._callWS({ type: "optimum_watt/reorder_devices", device_ids: ids });
  }

  _setDevicePosition(deviceId, newPosition) {
    const ids = this._latestState.devices.map((d) => d.id);
    const idx = ids.indexOf(deviceId);
    if (idx === -1) return;
    const target = Math.max(0, Math.min(ids.length - 1, Math.round(newPosition) - 1));
    if (target === idx) return;
    ids.splice(idx, 1);
    ids.splice(target, 0, deviceId);
    this._callWS({ type: "optimum_watt/reorder_devices", device_ids: ids });
  }

  _startEditPriority(deviceId) {
    if (this._addingNew || (this._editingId !== null && this._editingId !== undefined)) return;
    this._editingPriorityId = deviceId;
    this._renderDevicesWithForm();
  }

  _commitPriority(deviceId, rawValue) {
    this._editingPriorityId = null;
    const value = Number(rawValue);
    if (Number.isFinite(value) && value > 0) {
      this._setDevicePosition(deviceId, value);
    }
    this._render();
  }

  _deleteDevice(deviceId, name) {
    if (!window.confirm(`Gerät "${name}" wirklich löschen?`)) return;
    this._callWS({ type: "optimum_watt/remove_device", device_id: deviceId });
  }

  _openAdd() {
    this._addingNew = true;
    this._editingId = null;
    this._draft = {
      name: "",
      entity_id: "",
      power_w: "500",
      on_delay_min: "5",
      off_delay_min: "5",
      hysteresis_w: "0",
      threshold_basis: "surplus",
      min_soc_percent: "",
      min_runtime_minutes: "",
      min_runtime_deadline: "",
      min_on_duration_min: "",
      info_entities: [],
      schedules: [],
    };
    this._renderDevicesWithForm();
  }

  _openEdit(device) {
    this._editingId = device.id;
    this._addingNew = false;
    this._draft = {
      name: device.name,
      entity_id: device.entity_id,
      power_w: String(device.power_w),
      on_delay_min: String(device.on_delay_s / 60),
      off_delay_min: String(device.off_delay_s / 60),
      hysteresis_w: String(device.hysteresis_w),
      threshold_basis: device.threshold_basis || "surplus",
      min_soc_percent: device.min_soc_percent ? String(device.min_soc_percent) : "",
      min_runtime_minutes: device.min_runtime_s ? String(device.min_runtime_s / 60) : "",
      min_runtime_deadline: device.min_runtime_deadline || "",
      min_on_duration_min: device.min_on_duration_s ? String(device.min_on_duration_s / 60) : "",
      info_entities: [...(device.info_entities || [])],
      schedules: (device.schedules || []).map((s) => ({ ...s, days: [...(s.days || [])] })),
    };
    this._renderDevicesWithForm();
  }

  _cancelForm() {
    this._closeScheduleEditor();
    this._addingNew = false;
    this._editingId = null;
    this._draft = null;
    this._render();
  }

  _draftPayload() {
    const d = this._draft;
    const minutes = Number(d.min_runtime_minutes);
    const useMinRuntime = d.min_runtime_minutes !== "" && minutes > 0 && d.min_runtime_deadline;
    return {
      name: d.name.trim(),
      entity_id: d.entity_id.trim(),
      power_w: Number(d.power_w),
      hysteresis_w: d.hysteresis_w === "" ? 0 : Number(d.hysteresis_w),
      threshold_basis: d.threshold_basis || "surplus",
      min_soc_percent:
        d.min_soc_percent !== "" && Number(d.min_soc_percent) > 0
          ? Math.max(0, Math.min(100, Number(d.min_soc_percent)))
          : 0,
      on_delay_s: Math.round(Number(d.on_delay_min) * 60),
      off_delay_s: Math.round(Number(d.off_delay_min) * 60),
      min_runtime_s: useMinRuntime ? Math.round(minutes * 60) : 0,
      min_runtime_deadline: useMinRuntime ? d.min_runtime_deadline : "",
      min_on_duration_s:
        d.min_on_duration_min !== "" && Number(d.min_on_duration_min) > 0
          ? Math.round(Number(d.min_on_duration_min) * 60)
          : 0,
      info_entities: (d.info_entities || []).map((s) => (s || "").trim()).filter(Boolean),
      schedules: (d.schedules || [])
        .filter((s) => s.start && s.end && Array.isArray(s.days) && s.days.length)
        .map((s) => ({
          id: s.id || Math.random().toString(36).slice(2, 10),
          start: s.start,
          end: s.end,
          days: [...s.days].sort((a, b) => a - b),
          action: s.action || "auto",
        })),
    };
  }

  async _saveForm() {
    const d = this._draft;
    const hasMinutes = d.min_runtime_minutes !== "" && Number(d.min_runtime_minutes) > 0;
    const hasDeadline = !!d.min_runtime_deadline;
    if (hasMinutes !== hasDeadline) {
      window.alert("Für die Mindestlaufzeit bitte sowohl Minuten als auch Uhrzeit angeben (oder beide leer lassen).");
      return;
    }
    // Number("") is 0, so an emptied field has to be caught explicitly.
    const delays = [d.on_delay_min, d.off_delay_min];
    if (delays.some((v) => v === "" || !(Number(v) >= 0))) {
      window.alert("Bitte Ein- und Ausschaltverzögerung angeben (0 = sofort).");
      return;
    }
    const payload = this._draftPayload();
    if (!payload.name || !payload.entity_id || !(payload.power_w > 0)) {
      window.alert("Bitte Name, Schalter und Leistungsbedarf (größer als 0 W) ausfüllen.");
      return;
    }
    const saveBtn = this._els.devices.querySelector("#em-f-save");
    saveBtn.disabled = true;
    try {
      await this._callWS(
        this._addingNew
          ? { type: "optimum_watt/add_device", ...payload }
          : { type: "optimum_watt/update_device", device_id: this._editingId, ...payload }
      );
    } catch (err) {
      // Keep the form open so nothing typed is lost.
      saveBtn.disabled = false;
      window.alert(`Speichern fehlgeschlagen: ${err?.message || "unbekannter Fehler"}`);
      return;
    }
    // Cancelled (or another form opened) while the request was under way.
    if (this._draft !== d) return;
    this._cancelForm();
  }

  // -- Rendering -----------------------------------------------------------

  _buildStaticShell() {
    const style = document.createElement("style");
    style.textContent = `
      ha-card { padding: 16px; }
      .em-in-panel > ha-card { padding: 0; border: none; background: none; box-shadow: none; }
      .em-design { display: flex; align-items: center; gap: 12px; min-height: 48px; margin-top: 8px; cursor: pointer; }
      .em-design input { width: 22px; height: 22px; flex-shrink: 0; accent-color: var(--primary-color); }
      .em-design small { display: block; color: var(--secondary-text-color); }
      .em-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; }
      .em-title { font-size: 1.1em; font-weight: 500; }
      .em-logo { display: flex; align-items: center; gap: 10px; }
      .em-logo-mark { width: 52px; height: 52px; flex-shrink: 0; }
      .em-logo-word { font-size: 1.3em; font-weight: 700; letter-spacing: -0.01em; color: var(--primary-text-color); }
      .em-header-right { display: flex; align-items: center; gap: 10px; }
      .em-active-count { color: var(--secondary-text-color); font-size: 0.9em; }
      .em-auto-toggle { cursor: pointer; }
      .em-surplus { display: flex; align-items: baseline; gap: 8px; margin-bottom: 8px; }
      .em-surplus .value { font-size: 2em; font-weight: 600; }
      .em-surplus .label { color: var(--secondary-text-color); font-size: 0.9em; }
      .em-extra-readings { color: var(--secondary-text-color); font-size: 0.85em; margin: -4px 0 8px; }
      .em-alert { display: flex; align-items: flex-start; gap: 8px; background: var(--error-color, #d32f2f); color: white; padding: 10px 12px; border-radius: 8px; margin-bottom: 12px; font-size: 0.85em; font-weight: 500; }
      .em-alert[hidden] { display: none; }
      .em-alert ha-icon { --mdc-icon-size: 20px; flex-shrink: 0; }
      .em-legend { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 4px 10px; margin: 0 0 14px; }
      .em-legend-item { display: flex; align-items: center; gap: 4px; font-size: 0.72em; color: var(--secondary-text-color); white-space: nowrap; }
      .em-legend-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
      .em-legend-dot.on { background: var(--success-color, #43a047); }
      .em-legend-dot.pending { background: var(--warning-color, #fb8c00); }
      .em-legend-dot.catchup { background: var(--info-color, #3b6fd4); }
      .em-legend-dot.disabled { background: var(--disabled-text-color, #9e9e9e); }
      .em-device { border-radius: 10px; padding: 10px 12px; margin-bottom: 8px; background: var(--secondary-background-color, #f2f2f2); display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
      .em-device.on { background: var(--success-color, #43a047); color: white; }
      .em-device.pending { background: var(--warning-color, #fb8c00); color: white; }
      .em-device.catchup { background: var(--info-color, #3b6fd4); color: white; }
      .em-device.unreachable { background: var(--error-color, #db4437); color: white; }
      .em-device.disabled { opacity: 0.55; }
      .em-device ha-icon { --mdc-icon-size: 24px; flex-shrink: 0; }
      .em-device-order { display: flex; flex-direction: column; align-items: center; gap: 2px; }
      .em-device-num { font-size: 0.72em; font-weight: 600; opacity: 0.75; line-height: 1; cursor: pointer; padding: 2px 4px; border-radius: 4px; }
      .em-device-num:hover { background: rgba(127,127,127,0.2); }
      .em-device-num-input { width: 30px; font-size: 0.72em; font-weight: 600; text-align: center; padding: 1px 0; border-radius: 4px; border: 1px solid var(--divider-color, #ccc); background: var(--card-background-color); color: var(--primary-text-color); }
      .em-device-main { flex: 1 1 140px; min-width: 140px; }
      .em-device-name { font-weight: 500; overflow-wrap: break-word; word-break: break-word; }
      .em-device-sub { font-size: 0.82em; opacity: 0.85; overflow-wrap: break-word; word-break: break-word; }
      .em-device-info { display: flex; flex-wrap: wrap; gap: 4px 12px; margin-top: 3px; font-size: 0.82em; }
      .em-info-item { font-weight: 600; white-space: nowrap; }
      .em-modes { display: flex; flex-wrap: wrap; gap: 4px; flex-shrink: 0; margin-left: auto; }
      .em-modes button { border: none; border-radius: 6px; padding: 4px 7px; font-size: 0.72em; cursor: pointer; background: rgba(0,0,0,0.12); color: inherit; white-space: nowrap; }
      .em-modes button.active { background: rgba(255,255,255,0.9); color: #222; font-weight: 600; }
      .em-icon-btn { border: none; background: rgba(0,0,0,0.1); color: inherit; border-radius: 6px; width: 28px; height: 28px; font-size: 0.85em; cursor: pointer; flex-shrink: 0; }
      .em-icon-btn:disabled { opacity: 0.3; cursor: default; }
      .em-add-btn { width: 100%; margin-top: 6px; padding: 10px; border-radius: 10px; border: 1px dashed var(--divider-color, #ccc); background: transparent; color: var(--primary-color); font-weight: 500; cursor: pointer; }
      .em-empty { color: var(--secondary-text-color); text-align: center; padding: 16px 0; }
      .em-form { border-radius: 12px; padding: 14px; margin-bottom: 8px; background: var(--card-background-color); border: 1px solid var(--divider-color, #ddd); min-width: 0; }
      .em-fsec { margin-bottom: 16px; }
      .em-fsec:last-of-type { margin-bottom: 0; }
      .em-fsec-h { font-size: 0.68em; font-weight: 700; letter-spacing: 0.07em; text-transform: uppercase; color: var(--secondary-text-color); padding-bottom: 6px; margin-bottom: 12px; border-bottom: 1px solid var(--divider-color, #333); }
      details.em-fsec > summary { list-style: none; cursor: pointer; font-size: 0.68em; font-weight: 700; letter-spacing: 0.07em; text-transform: uppercase; color: var(--secondary-text-color); padding: 8px 0; border-bottom: 1px solid var(--divider-color, #333); display: flex; align-items: center; gap: 7px; }
      details.em-fsec > summary::-webkit-details-marker { display: none; }
      details.em-fsec > summary::before { content: "\\25B8"; font-size: 1.2em; transition: transform 0.15s; }
      details.em-fsec[open] > summary::before { transform: rotate(90deg); }
      details.em-fsec[open] > summary { margin-bottom: 12px; }
      details.em-fsec > *:not(summary) { margin-top: 12px; }
      .em-fsec-badge { margin-left: auto; background: var(--primary-color); color: var(--text-primary-color, #fff); border-radius: 10px; min-width: 18px; text-align: center; padding: 1px 6px; font-size: 0.95em; font-weight: 700; letter-spacing: 0; }
      .em-form-row { display: flex; flex-direction: column; gap: 5px; margin-bottom: 12px; min-width: 0; }
      .em-form-row:last-child { margin-bottom: 0; }
      .em-form-row.two { flex-direction: row; gap: 10px; flex-wrap: wrap; }
      .em-form-row.two > div { flex: 1 1 130px; min-width: 0; display: flex; flex-direction: column; gap: 5px; }
      .em-form-row label { font-size: 0.82em; color: var(--primary-text-color); display: flex; align-items: center; gap: 5px; overflow-wrap: break-word; }
      .em-req { color: var(--primary-color); font-weight: 700; }
      .em-info { border: none; background: none; color: var(--secondary-text-color); cursor: pointer; font-size: 0.95em; line-height: 1; padding: 0; opacity: 0.65; }
      .em-info:hover { opacity: 1; }
      .em-form-row input, .em-form-row select { border-radius: 8px; border: 1px solid var(--divider-color, #ccc); padding: 8px 10px; background: var(--card-background-color); color: var(--primary-text-color); width: 100%; box-sizing: border-box; min-width: 0; font-size: 0.95em; }
      .em-hint { font-size: 0.78em; line-height: 1.45; color: var(--secondary-text-color); margin: 1px 0 0; padding: 7px 9px; background: rgba(127,127,127,0.12); border-radius: 6px; }
      .em-hint[hidden] { display: none; }
      #em-f-entity-wrap, #em-f-entity-wrap ha-entity-picker { width: 100%; box-sizing: border-box; }
      #em-f-sensors, #em-f-schedules { display: flex; flex-direction: column; gap: 6px; }
      .em-sensor-row, .em-sched-row { display: flex; gap: 6px; align-items: center; background: rgba(127,127,127,0.1); border-radius: 8px; padding: 5px 6px 5px 10px; }
      .em-sensor-row > *:first-child { flex: 1 1 auto; min-width: 0; }
      .em-sched-summary { flex: 1 1 auto; min-width: 0; font-size: 0.85em; overflow-wrap: anywhere; }
      .em-sub-add { align-self: flex-start; padding: 6px 12px; font-size: 0.8em; border: 1px dashed var(--divider-color, #666); border-radius: 8px; background: transparent; color: var(--primary-color); font-weight: 500; cursor: pointer; }
      .em-modal-backdrop { position: fixed; inset: 0; z-index: 9; background: rgba(0,0,0,0.55); display: flex; align-items: center; justify-content: center; padding: 16px; box-sizing: border-box; }
      .em-modal-backdrop[hidden] { display: none; }
      .em-modal { background: var(--ha-card-background, var(--card-background-color, #1e1e1e)); color: var(--primary-text-color); border-radius: 12px; padding: 18px; width: 100%; max-width: 360px; box-sizing: border-box; box-shadow: 0 10px 40px rgba(0,0,0,0.5); }
      .em-modal-title { margin: 0 0 12px; font-size: 1.05em; }
      .em-sched-days { display: flex; flex-wrap: wrap; gap: 6px; }
      .em-sched-days button { border: 1px solid var(--divider-color, #555); background: transparent; color: inherit; border-radius: 16px; padding: 5px 11px; font-size: 0.82em; cursor: pointer; }
      .em-sched-days button.active { background: var(--primary-color); color: var(--text-primary-color, #fff); border-color: var(--primary-color); }
      .em-form-hint { font-size: 0.76em; color: var(--secondary-text-color); margin: 3px 0 0; line-height: 1.4; }
      .em-form-actions { display: flex; gap: 8px; justify-content: flex-end; }
      .em-btn-primary { background: var(--primary-color); color: var(--text-primary-color, white); border: 1px solid var(--primary-color); border-radius: 8px; padding: 8px 16px; cursor: pointer; font-weight: 600; }
      .em-btn-secondary { background: rgba(127,127,127,0.16); color: var(--primary-text-color); border: 1px solid var(--divider-color, #555); border-radius: 8px; padding: 8px 16px; cursor: pointer; font-weight: 500; }
      .em-btn-secondary:hover { background: rgba(127,127,127,0.28); }
      .em-settings { margin-top: 14px; border-top: 1px solid var(--divider-color, #ddd); padding-top: 10px; }
      .em-settings summary { cursor: pointer; font-weight: 500; color: var(--primary-text-color); }
      .em-settings-feedback { font-size: 0.82em; align-self: center; margin-right: auto; }
      .em-settings-version { font-size: 0.76em; color: var(--secondary-text-color); margin: 12px 0 0; text-align: right; }
    `;

    const titleHtml = this._config.title
      ? `<div class="em-title">${escapeHtml(this._config.title)}</div>`
      : `
        <div class="em-logo" aria-label="Optimum Watt">
          <svg class="em-logo-mark" viewBox="0 0 100 100" role="img" aria-hidden="true">
            <defs>
              <linearGradient id="em-logo-wave" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stop-color="#3B82C4"/>
                <stop offset="100%" stop-color="#3FAE72"/>
              </linearGradient>
            </defs>
            <rect width="100" height="100" rx="20" fill="#1C2126"/>
            <circle cx="26" cy="54" r="11.9" fill="none" stroke="url(#em-logo-wave)" stroke-width="5.5" stroke-linecap="round"/>
            <g transform="translate(34.3,20.9) scale(0.6)">
              <path d="M13.50 29.00 L25.50 75.00 L37.00 44.00 L48.50 75.00 L58.50 29.00 L58.78 28.28 L59.05 27.57 L59.33 26.88 L59.61 26.21 L59.89 25.58 L60.16 24.99 L60.44 24.45 L60.72 23.95 L61.00 23.50 L61.27 23.11 L61.55 22.78 L61.83 22.51 L62.10 22.30 L62.38 22.16 L62.66 22.09 L62.94 22.08 L63.21 22.14 L63.49 22.26 L63.77 22.45 L64.05 22.69 L64.32 22.99 L64.60 23.34 L64.88 23.75 L65.15 24.19 L65.43 24.68 L65.71 25.21 L65.99 25.76 L66.26 26.34 L66.54 26.94 L66.82 27.55 L67.10 28.17 L67.37 28.78 L67.65 29.40 L67.93 30.00 L68.20 30.58 L68.48 31.15 L68.76 31.68 L69.04 32.19 L69.31 32.66 L69.59 33.09 L69.87 33.47 L70.15 33.81 L70.42 34.10 L70.70 34.34 L70.98 34.52 L71.25 34.65 L71.53 34.73 L71.81 34.75 L72.09 34.71 L72.36 34.62 L72.64 34.48 L72.92 34.29 L73.20 34.06 L73.47 33.77 L73.75 33.45 L74.03 33.09 L74.30 32.69 L74.58 32.27 L74.86 31.82 L75.14 31.35 L75.41 30.86 L75.69 30.36 L75.97 29.86 L76.25 29.35 L76.52 28.85 L76.80 28.36 L77.08 27.88 L77.35 27.42 L77.63 26.98 L77.91 26.56 L78.19 26.18 L78.46 25.82 L78.74 25.51 L79.02 25.23 L79.30 24.98 L79.57 24.79 L79.85 24.63 L80.13 24.52 L80.40 24.45 L80.68 24.43 L80.96 24.45 L81.24 24.51 L81.51 24.61 L81.79 24.76 L82.07 24.94 L82.35 25.16 L82.62 25.41 L82.90 25.69 L83.18 25.99 L83.45 26.32 L83.73 26.67 L84.01 27.04 L84.29 27.42 L84.56 27.81 L84.84 28.20 L85.12 28.59 L85.40 28.98 L85.67 29.36 L85.95 29.73 L86.23 30.09 L86.50 30.43 L86.78 30.75 L87.06 31.05 L87.34 31.32 L87.61 31.57 L87.89 31.78 L88.17 31.97 L88.45 32.12 L88.72 32.24 L89.00 32.33" fill="none" stroke="url(#em-logo-wave)" stroke-width="9.17" stroke-linecap="round" stroke-linejoin="round"/>
            </g>
          </svg>
          <span class="em-logo-word">Optimum Watt</span>
        </div>
      `;

    const card = document.createElement("ha-card");
    card.innerHTML = `
      <div class="em-header">
        ${titleHtml}
        <div class="em-header-right">
          <span class="em-active-count" id="em-active-count"></span>
          <ha-icon class="em-auto-toggle" id="em-auto-icon"></ha-icon>
        </div>
      </div>
      <div class="em-surplus">
        <div class="value" id="em-surplus-value">–</div>
        <div class="label">Überschuss aktuell</div>
      </div>
      <div class="em-extra-readings" id="em-extra-readings" hidden></div>
      <div class="em-alert" id="em-alert" hidden>
        <ha-icon icon="mdi:alert"></ha-icon>
        <span id="em-alert-text"></span>
      </div>
      <div class="em-legend">
        <span class="em-legend-item"><span class="em-legend-dot on"></span>An</span>
        <span class="em-legend-item"><span class="em-legend-dot pending"></span>Wartet</span>
        <span class="em-legend-item"><span class="em-legend-dot catchup"></span>Pflichtlauf</span>
        <span class="em-legend-item"><span class="em-legend-dot disabled"></span>Regelung aus</span>
      </div>
      <div id="em-devices"></div>
      <button class="em-add-btn" id="em-add-btn">+ Gerät hinzufügen</button>
      <details class="em-settings" id="em-settings">
        <summary>Einstellungen</summary>
        <label class="em-design">
          <input type="checkbox" id="em-settings-design" />
          <span>Neues Design ausprobieren<small>Gilt für beide Karten. Zurück geht es dort unter „Einstellungen“.</small></span>
        </label>
        <div class="em-form-row" style="margin-top: 8px;">
          <label>Verzögerungen</label>
          <select id="em-settings-cascade-mode">
            <option value="parallel">Parallel (empfohlen)</option>
            <option value="sequential">Nacheinander (klassisch)</option>
          </select>
        </div>
        <p class="em-form-hint" id="em-settings-cascade-mode-hint"></p>
        <div class="em-form-row" style="margin-top: 8px;">
          <label>Zeit zwischen Schaltungen (s)</label>
          <input type="number" id="em-settings-stagger" min="1" step="1" placeholder="10" />
        </div>
        <p class="em-form-hint">
          Geschaltet wird immer nur ein Gerät nach dem anderen, mit mindestens
          dieser Pause dazwischen – so kommt zwischen zwei Schaltungen ein
          frischer Messwert rein, und ein Gerät, das sich dadurch erledigt hat,
          wird nicht mehr unnötig geschaltet.
        </p>
        <div class="em-form-row" style="margin-top: 8px;">
          <label>Sensor-Timeout (min)</label>
          <input type="number" id="em-settings-timeout" min="0" step="1" placeholder="leer = aus" />
        </div>
        <p class="em-form-hint" id="em-settings-timeout-hint"></p>
        <div class="em-form-row" style="margin-top: 8px;">
          <label>Max. Netz-Ladung des Speichers (W)</label>
          <input type="number" id="em-settings-grid-charge" min="0" step="10" placeholder="0 = aus" />
        </div>
        <p class="em-form-hint">
          Lädt der Speicher mehr als diesen Wert aus dem Netz, wird das nicht als
          Überschuss gewertet – Geräte mit Basis „Überschuss vor Speicherladung"
          schalten dann ab. 0 = aus (jede Speicherladung zählt als Überschuss).
        </p>
        <div class="em-form-row" style="margin-top: 8px;">
          <label>Max. Entladung des Speichers (W)</label>
          <input type="number" id="em-settings-discharge" min="0" step="10" placeholder="0 = aus" />
        </div>
        <p class="em-form-hint">
          Gibt der Speicher mehr als diesen Wert ab, zählt das wie fehlender
          Überschuss – Geräte mit Basis „Überschuss (Netzeinspeisung)" laufen
          dann nicht aus dem Speicher weiter. 0 = aus (Entladung wird ignoriert).
          Braucht den Speicherleistungs-Sensor.
        </p>
        <div class="em-form-actions">
          <span class="em-settings-feedback" id="em-settings-feedback"></span>
          <button class="em-btn-primary" id="em-settings-save">Speichern</button>
        </div>
        <p class="em-settings-version" id="em-settings-version"></p>
      </details>

      <div class="em-modal-backdrop" id="em-sched-backdrop" hidden>
        <div class="em-modal" role="dialog" aria-modal="true">
          <h3 class="em-modal-title">Schaltzeit</h3>
          <div class="em-form-row two">
            <div><label>Von</label><input type="time" id="em-sched-start" /></div>
            <div><label>Bis</label><input type="time" id="em-sched-end" /></div>
          </div>
          <div class="em-form-row">
            <label>Aktive Tage</label>
            <div class="em-sched-days" id="em-sched-days">
              <button type="button" data-day="0">Mo</button>
              <button type="button" data-day="1">Di</button>
              <button type="button" data-day="2">Mi</button>
              <button type="button" data-day="3">Do</button>
              <button type="button" data-day="4">Fr</button>
              <button type="button" data-day="5">Sa</button>
              <button type="button" data-day="6">So</button>
            </div>
          </div>
          <div class="em-form-row">
            <label>Schalteraktion</label>
            <select id="em-sched-action">
              <option value="auto">Auto</option>
              <option value="on">An</option>
              <option value="off">Aus</option>
              <option value="disabled">Regelung aus</option>
            </select>
          </div>
          <div class="em-form-actions">
            <button type="button" class="em-btn-secondary" id="em-sched-cancel">Abbrechen</button>
            <button type="button" class="em-btn-primary" id="em-sched-save">Speichern</button>
          </div>
        </div>
      </div>
    `;

    this._root = document.createElement("div");
    // On its own page the card needs no frame around everything.
    if (this._openMenu) this._root.className = "em-in-panel";
    this._root.appendChild(style);
    this._root.appendChild(card);

    this.innerHTML = "";
    this.appendChild(this._root);

    this._els = {
      autoIcon: card.querySelector("#em-auto-icon"),
      surplusValue: card.querySelector("#em-surplus-value"),
      extraReadings: card.querySelector("#em-extra-readings"),
      activeCount: card.querySelector("#em-active-count"),
      devices: card.querySelector("#em-devices"),
      addBtn: card.querySelector("#em-add-btn"),
      alert: card.querySelector("#em-alert"),
      alertText: card.querySelector("#em-alert-text"),
      settingsDesign: card.querySelector("#em-settings-design"),
      settingsCascadeMode: card.querySelector("#em-settings-cascade-mode"),
      settingsCascadeModeHint: card.querySelector("#em-settings-cascade-mode-hint"),
      settingsStagger: card.querySelector("#em-settings-stagger"),
      settingsTimeout: card.querySelector("#em-settings-timeout"),
      settingsTimeoutHint: card.querySelector("#em-settings-timeout-hint"),
      settingsGridCharge: card.querySelector("#em-settings-grid-charge"),
      settingsDischarge: card.querySelector("#em-settings-discharge"),
      settingsSave: card.querySelector("#em-settings-save"),
      settingsFeedback: card.querySelector("#em-settings-feedback"),
      settingsVersion: card.querySelector("#em-settings-version"),
      schedModal: card.querySelector("#em-sched-backdrop"),
      schedStart: card.querySelector("#em-sched-start"),
      schedEnd: card.querySelector("#em-sched-end"),
      schedAction: card.querySelector("#em-sched-action"),
    };

    this._els.autoIcon.addEventListener("click", () => this._toggleAuto());
    this._els.addBtn.addEventListener("click", () => this._openAdd());
    this._els.settingsSave.addEventListener("click", () => this._saveSettings());
    this._els.settingsDesign.addEventListener("change", () => this._showNewDesign());
    this._els.settingsCascadeMode.addEventListener("change", () => this._updateCascadeModeHint());

    card.querySelector("#em-sched-cancel").addEventListener("click", () => this._closeScheduleEditor());
    card.querySelector("#em-sched-save").addEventListener("click", () => this._saveScheduleEditor());
    card.querySelectorAll("#em-sched-days button").forEach((btn) => {
      btn.addEventListener("click", () => btn.classList.toggle("active"));
    });
    this._els.schedModal.addEventListener("click", (e) => {
      if (e.target === this._els.schedModal) this._closeScheduleEditor();
    });
  }

  async _showNewDesign() {
    try {
      this._latestState = await this._callWS({ type: "optimum_watt/set_settings", new_design: true });
      this._render();
    } catch (err) {
      this._els.settingsDesign.checked = false;
      this._showSettingsFeedback("Fehler beim Speichern", true);
    }
  }

  _showSettingsFeedback(text, isError) {
    const el = this._els.settingsFeedback;
    el.textContent = text;
    el.style.color = isError ? "var(--error-color, #d32f2f)" : "var(--success-color, #43a047)";
    clearTimeout(this._settingsFeedbackTimeout);
    this._settingsFeedbackTimeout = setTimeout(() => {
      el.textContent = "";
    }, 3000);
  }

  _updateCascadeModeHint() {
    this._els.settingsCascadeModeHint.textContent =
      this._els.settingsCascadeMode.value === "sequential"
        ? "Ein Gerät bekommt erst dann eine eigene Verzögerung, wenn die " +
          "höher- (beim Einschalten) bzw. niedriger priorisierten (beim " +
          "Ausschalten) Geräte bereits mit eingerechnet sind - es laufen also " +
          "nie mehr Verzögerungen gleichzeitig, als der Überschuss gerade hergibt."
        : "Jedes Gerät zählt seine eigene Verzögerung unabhängig von den " +
          "anderen herunter - mehrere Geräte können also gleichzeitig warten. " +
          "Geschaltet wird trotzdem weiterhin nur eines nach dem anderen (siehe unten).";
  }

  async _saveSettings() {
    const raw = this._els.settingsTimeout.value;
    const minutes = Number(raw);
    const sensor_timeout_s = raw !== "" && minutes > 0 ? Math.round(minutes * 60) : 0;
    const gcRaw = this._els.settingsGridCharge.value;
    const max_grid_charge_w = gcRaw !== "" && Number(gcRaw) > 0 ? Math.round(Number(gcRaw)) : 0;
    const dcRaw = this._els.settingsDischarge.value;
    const max_discharge_w = dcRaw !== "" && Number(dcRaw) > 0 ? Math.round(Number(dcRaw)) : 0;
    const stRaw = this._els.settingsStagger.value;
    const cascade_stagger_s = stRaw !== "" && Number(stRaw) > 0 ? Math.round(Number(stRaw)) : 10;
    const cascade_mode = this._els.settingsCascadeMode.value || "parallel";
    this._els.settingsSave.disabled = true;
    try {
      await this._callWS({
        type: "optimum_watt/set_settings",
        sensor_timeout_s,
        max_grid_charge_w,
        max_discharge_w,
        cascade_stagger_s,
        cascade_mode,
      });
      this._showSettingsFeedback("Gespeichert ✓", false);
    } catch (err) {
      this._showSettingsFeedback("Fehler beim Speichern", true);
    } finally {
      this._els.settingsSave.disabled = false;
    }
  }

  _render() {
    const state = this._latestState;
    if (!state) return;
    rememberDesign(state.new_design);
    if (applyDesign(this, !!state.new_design, this._root, false)) return;

    this._els.surplusValue.textContent = fmtPower(state.surplus_w);
    const extraParts = [];
    if (state.has_pv_production_entity) extraParts.push(`Produktion ${fmtPower(state.production_w)}`);
    if (state.has_storage_entity) extraParts.push(`Speicher ${fmtPower(state.storage_w)}`);
    if (state.has_storage_soc_entity) {
      const soc = state.storage_soc;
      extraParts.push(`SoC ${soc === null || soc === undefined ? "–" : Math.round(soc) + "%"}`);
    }
    this._els.extraReadings.hidden = extraParts.length === 0;
    this._els.extraReadings.textContent = extraParts.join(" · ");
    this._els.activeCount.textContent = `${state.regulated_count} / ${state.devices.length} geregelt`;
    this._els.autoIcon.setAttribute(
      "icon",
      state.auto_mode ? "mdi:toggle-switch" : "mdi:toggle-switch-off-outline"
    );
    this._els.autoIcon.style.color = state.auto_mode
      ? "var(--success-color, #43a047)"
      : "var(--disabled-text-color, #9e9e9e)";

    const evalStalled = state.evaluate_age_s !== null && state.evaluate_age_s !== undefined && state.evaluate_age_s > 45;
    this._els.alert.hidden = !state.sensor_stale && !evalStalled;
    this._els.alertText.textContent = state.sensor_stale
      ? `Kein neuer Wert von einem Leistungs-Sensor seit über ${fmtMinutes(state.sensor_timeout_s)} min – ` +
        "aktive Geräte werden sicherheitshalber nacheinander abgeschaltet."
      : evalStalled
      ? `Die Regelung reagiert seit ${Math.round(state.evaluate_age_s)} s nicht mehr. ` +
        `Falls das anhält: Optimum Watt in den Integrationseinstellungen neu laden.`
      : "";

    this._els.settingsDesign.checked = false;

    // Don't stomp on the field while the user is actively editing it.
    const staggerS = state.cascade_stagger_s || 10;
    if (document.activeElement !== this._els.settingsCascadeMode) {
      this._els.settingsCascadeMode.value = state.cascade_mode === "sequential" ? "sequential" : "parallel";
    }
    this._updateCascadeModeHint();
    if (document.activeElement !== this._els.settingsStagger) {
      this._els.settingsStagger.value = String(staggerS);
    }
    if (document.activeElement !== this._els.settingsTimeout) {
      this._els.settingsTimeout.value = state.sensor_timeout_s
        ? String(state.sensor_timeout_s / 60)
        : "";
    }
    this._els.settingsTimeoutHint.textContent =
      `Meldet der Einspeise-Sensor so lange nichts (oder fällt ein anderer Sensor aus), werden alle aktiven ` +
      `Schalter (außer „Regelung aus") sicherheitshalber nacheinander im ` +
      `${staggerS}-Sekunden-Takt abgeschaltet. Deutlich länger wählen als den Abstand, in dem der Sensor meldet.`;
    if (document.activeElement !== this._els.settingsGridCharge) {
      this._els.settingsGridCharge.value = state.max_grid_charge_w
        ? String(state.max_grid_charge_w)
        : "";
    }
    if (document.activeElement !== this._els.settingsDischarge) {
      this._els.settingsDischarge.value = state.max_discharge_w
        ? String(state.max_discharge_w)
        : "";
    }

    const verParts = [];
    if (state.version) verParts.push(`v${state.version}`);
    if (state.build) verParts.push(`build ${state.build}`);
    this._els.settingsVersion.textContent = verParts.length
      ? `Optimum Watt ${verParts.join(" · ")}`
      : "";

    // Skip rebuilding the device list while a form is open, so a live push
    // (every few seconds) doesn't rip focus out of an input the user is
    // still typing in. The form itself always reflects the latest draft.
    if (this._formOpen()) return;

    this._els.devices.innerHTML = "";

    state.devices.forEach((device, idx) => {
      this._els.devices.appendChild(this._renderDeviceRow(device, idx, state.devices.length));
    });

    if (state.devices.length === 0) {
      const empty = document.createElement("div");
      empty.className = "em-empty";
      empty.textContent = "Noch keine Geräte angelegt.";
      this._els.devices.appendChild(empty);
    }
  }

  _renderDevicesWithForm() {
    // Called right after opening the add/edit form, so it appears immediately
    // instead of waiting for the next live push.
    const state = this._latestState;
    if (!state) return;
    this._els.devices.innerHTML = "";
    state.devices.forEach((device, idx) => {
      if (this._editingId === device.id) {
        this._els.devices.appendChild(this._renderForm());
        return;
      }
      this._els.devices.appendChild(this._renderDeviceRow(device, idx, state.devices.length));
    });
    if (this._addingNew) {
      this._els.devices.appendChild(this._renderForm());
    }
  }

  _renderDeviceRow(device, idx, total) {
    const el = document.createElement("div");
    el.className = "em-device";
    const pending = device.remaining_seconds !== null && device.remaining_seconds !== undefined;
    if (device.mode === "disabled") el.classList.add("disabled");
    else if (device.switch_unreachable) el.classList.add("unreachable");
    else if (device.catchup_active) el.classList.add("catchup");
    else if (device.active) el.classList.add("on");
    else if (pending) el.classList.add("pending");

    let sub = `${STATUS_LABELS[device.status] || device.status} · ${fmtPower(device.power_w)}`;
    if (device.threshold_basis && device.threshold_basis !== "surplus") {
      const basisOpt = THRESHOLD_BASIS_OPTIONS.find((o) => o.value === device.threshold_basis);
      if (basisOpt) sub += ` · Basis: ${basisOpt.label}`;
    }
    if (
      device.wait_reason?.code !== "grid_charging" &&
      device.threshold_basis === "surplus_pre_storage" &&
      this._latestState &&
      this._latestState.pre_storage_grid_blocked
    ) {
      sub += ` · ⏸ Speicher lädt aus Netz`;
    }
    if (device.min_soc_percent) {
      sub += ` · ab ${Math.round(device.min_soc_percent)}% Speicher`;
    }
    if (device.switch_unreachable) {
      sub += ` · ⚠ Schalter nicht erreichbar`;
    } else {
      const next = nextStepText(device);
      if (next) sub += ` · ${next}`;
    }
    if (device.min_runtime_s && this._latestState.auto_mode && device.mode_effective === "auto") {
      sub += ` · ${fmtMinutes(device.runtime_today_s)}/${fmtMinutes(device.min_runtime_s)} min bis ${device.min_runtime_deadline}`;
    } else if (device.runtime_today_s >= 60) {
      sub += ` · heute ${fmtRuntime(device.runtime_today_s)}`;
    }
    if (device.schedule_active) {
      sub += ` · ⏱ Schaltzeit`;
    }

    const infoItems = (device.info_readings || []).map((r) => {
      const bad = r.state === null || r.state === "unavailable" || r.state === "unknown";
      const val = bad ? "–" : `${r.state}${r.unit ? " " + r.unit : ""}`;
      return `<span class="em-info-item">${escapeHtml(val)}</span>`;
    });
    const infoHtml = infoItems.length ? `<div class="em-device-info">${infoItems.join("")}</div>` : "";

    const editingPriority = this._editingPriorityId === device.id;
    const numHtml = editingPriority
      ? `<input type="number" class="em-device-num-input" min="1" max="${total}" step="1" value="${idx + 1}" />`
      : `<span class="em-device-num" title="Klicken, um Position direkt einzugeben">${idx + 1}</span>`;

    el.innerHTML = `
      <div class="em-device-order">
        <button class="em-icon-btn" data-action="up" ${idx === 0 ? "disabled" : ""} title="Höhere Priorität">▲</button>
        ${numHtml}
        <button class="em-icon-btn" data-action="down" ${idx === total - 1 ? "disabled" : ""} title="Niedrigere Priorität">▼</button>
      </div>
      <ha-icon icon="mdi:power-socket-eu"></ha-icon>
      <div class="em-device-main">
        <div class="em-device-name">${escapeHtml(device.name)}</div>
        <div class="em-device-sub">${escapeHtml(sub)}</div>
        ${infoHtml}
      </div>
      <div class="em-modes">
        <button data-mode="auto" class="${device.mode === "auto" && !device.boost_until ? "active" : ""}">Auto</button>
        <button data-mode="on" class="${device.mode === "on" ? "active" : ""}">An</button>
        <button data-mode="off" class="${device.mode === "off" ? "active" : ""}">Aus</button>
        <button data-mode="disabled" class="${device.mode === "disabled" ? "active" : ""}" title="Optimum Watt fasst diesen Schalter nicht an">Regelung aus</button>
        <button data-action="boost" class="${device.boost_until ? "active" : ""}" title="Für eine bestimmte Zeit einschalten">⏱</button>
      </div>
      <button class="em-icon-btn" data-action="edit" title="Bearbeiten">✎</button>
      <button class="em-icon-btn" data-action="delete" title="Löschen">🗑</button>
    `;

    el.querySelector('[data-action="up"]').addEventListener("click", () => this._moveDevice(device.id, -1));
    el.querySelector('[data-action="down"]').addEventListener("click", () => this._moveDevice(device.id, 1));
    el.querySelector('[data-action="edit"]').addEventListener("click", () => this._openEdit(device));
    el.querySelector('[data-action="delete"]').addEventListener("click", () => this._deleteDevice(device.id, device.name));
    el.querySelector('[data-action="boost"]').addEventListener("click", () => {
      this._boostMenuId = this._boostMenuId === device.id ? null : device.id;
      this._render();
    });
    if (this._boostMenuId === device.id) {
      const menu = boostMenu(this, device, (msg) => this._callWS(msg));
      menu.classList.add("em-modes");
      el.appendChild(menu);
    }
    el.querySelectorAll(".em-modes button[data-mode]").forEach((btn) => {
      btn.addEventListener("click", () => this._setMode(device.id, btn.getAttribute("data-mode")));
    });

    if (editingPriority) {
      const input = el.querySelector(".em-device-num-input");
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") input.blur();
      });
      input.addEventListener("blur", () => this._commitPriority(device.id, input.value));
      requestAnimationFrame(() => {
        input.focus();
        input.select();
      });
    } else {
      el.querySelector(".em-device-num").addEventListener("click", () => this._startEditPriority(device.id));
    }

    return el;
  }

  _renderForm() {
    const d = this._draft;
    const isAdd = this._addingNew;
    const wrap = document.createElement("div");
    wrap.className = "em-form";
    const nSensors = (d.info_entities || []).length;
    const nSched = (d.schedules || []).length;
    const advSet =
      (d.min_soc_percent !== "" && Number(d.min_soc_percent) > 0) ||
      (d.hysteresis_w !== "" && Number(d.hysteresis_w) > 0) ||
      (d.min_runtime_minutes !== "" && Number(d.min_runtime_minutes) > 0) ||
      (d.min_on_duration_min !== "" && Number(d.min_on_duration_min) > 0);
    wrap.innerHTML = `
      <div class="em-fsec">
        <div class="em-fsec-h">Grunddaten</div>
        <div class="em-form-row">
          <label>Name <span class="em-req">*</span></label>
          <input type="text" id="em-f-name" value="${escapeHtml(d.name)}" placeholder="z. B. Boiler Stufe 1" />
        </div>
        <div class="em-form-row">
          <label>Schalter <span class="em-req">*</span> <button type="button" class="em-info" data-hint="sw" title="Info">&#9432;</button></label>
          <div id="em-f-entity-wrap"></div>
          <p class="em-hint" data-hint-for="sw" hidden>Erlaubt sind <code>switch</code>, <code>input_boolean</code>, <code>light</code> und <code>fan</code> – die Entität, die Optimum Watt ein-/ausschaltet.</p>
        </div>
      </div>

      <div class="em-fsec">
        <div class="em-fsec-h">Schwelle &amp; Regelung</div>
        <div class="em-form-row">
          <label>Leistungsbedarf (W) <span class="em-req">*</span> <button type="button" class="em-info" data-hint="pw" title="Info">&#9432;</button></label>
          <input type="number" id="em-f-power" value="${escapeHtml(d.power_w)}" min="0" step="10" />
          <p class="em-hint" data-hint-for="pw" hidden>Ist zugleich die Einschaltschwelle: so viel Überschuss (bzw. Produktion) muss anliegen, damit das Gerät zuschaltet.</p>
        </div>
        <div class="em-form-row">
          <label>Einschaltschwelle bezieht sich auf <button type="button" class="em-info" data-hint="basis" title="Info">&#9432;</button></label>
          <select id="em-f-basis"></select>
          <p class="em-hint" data-hint-for="basis" id="em-f-basis-hint" hidden></p>
        </div>
        <div class="em-form-row two">
          <div>
            <label>Einschaltverzögerung (min)</label>
            <input type="number" id="em-f-on-delay" value="${escapeHtml(d.on_delay_min)}" min="0" step="1" />
          </div>
          <div>
            <label>Ausschaltverzögerung (min)</label>
            <input type="number" id="em-f-off-delay" value="${escapeHtml(d.off_delay_min)}" min="0" step="1" />
          </div>
        </div>
      </div>

      <details class="em-fsec" ${nSensors ? "open" : ""}>
        <summary>Zusätzliche Sensoren <span class="em-fsec-badge" id="em-f-sensors-badge" ${nSensors ? "" : "hidden"}>${nSensors}</span></summary>
        <div id="em-f-sensors"></div>
        <button type="button" class="em-sub-add" id="em-f-add-sensor">+ Sensor</button>
        <p class="em-form-hint">Nur Info neben dem Gerät (z. B. Temperatur, Leistung) – kein Einfluss auf die Regelung.</p>
      </details>

      <details class="em-fsec" ${nSched ? "open" : ""}>
        <summary>Schaltzeiten <span class="em-fsec-badge" id="em-f-sched-badge" ${nSched ? "" : "hidden"}>${nSched}</span></summary>
        <div id="em-f-schedules"></div>
        <button type="button" class="em-sub-add" id="em-f-add-schedule">+ Schaltzeit</button>
        <p class="em-form-hint">Zeitfenster mit fester Aktion (Auto / An / Aus / Regelung aus). Überschreibt in dieser Zeit den Modus.</p>
      </details>

      <details class="em-fsec" ${advSet ? "open" : ""}>
        <summary>Erweitert</summary>
        <div class="em-form-row">
          <label>Mindest-Speicher-Ladestand (%) <button type="button" class="em-info" data-hint="soc" title="Info">&#9432;</button></label>
          <input type="number" id="em-f-min-soc" value="${escapeHtml(d.min_soc_percent)}" min="0" max="100" step="1" placeholder="leer = keine Einschränkung" />
          <p class="em-hint" data-hint-for="soc" id="em-f-min-soc-hint" hidden></p>
        </div>
        <div class="em-form-row">
          <label>Hysterese (W) <button type="button" class="em-info" data-hint="hys" title="Info">&#9432;</button></label>
          <input type="number" id="em-f-hysteresis" value="${escapeHtml(d.hysteresis_w)}" min="0" step="10" />
          <p class="em-hint" data-hint-for="hys" hidden>Abstand zwischen Ein- und Ausschaltschwelle – verhindert Flattern bei schwankendem Überschuss.</p>
        </div>
        <div class="em-form-row two">
          <div>
            <label>Mindestlaufzeit / Tag (min)</label>
            <input type="number" id="em-f-min-runtime" value="${escapeHtml(d.min_runtime_minutes)}" min="0" step="5" placeholder="leer = aus" />
          </div>
          <div>
            <label>… bis Uhrzeit</label>
            <input type="time" id="em-f-min-runtime-deadline" value="${escapeHtml(d.min_runtime_deadline)}" />
          </div>
        </div>
        <p class="em-form-hint">Wird die Zeit sonst nicht erreicht, schaltet Optimum Watt notfalls auch ohne Überschuss ein – rechtzeitig vor der Uhrzeit.</p>
        <div class="em-form-row">
          <label>Mindestlaufzeit / Aktivierung (min)</label>
          <input type="number" id="em-f-min-on-duration" value="${escapeHtml(d.min_on_duration_min)}" min="0" step="1" placeholder="leer = aus" />
          <p class="em-form-hint">Einmal an, läuft das Gerät mindestens so lange weiter – auch wenn der Überschuss vorher wegfällt.</p>
        </div>
      </details>

      ${isAdd ? "" : `<p class="em-form-hint">Geräte-ID: <code style="user-select:all">${escapeHtml(this._editingId)}</code> – für Services in Automationen, dort geht auch der Name.</p>`}
      <div class="em-form-actions">
        <button class="em-btn-secondary" id="em-f-cancel">Abbrechen</button>
        <button class="em-btn-primary" id="em-f-save">${isAdd ? "Hinzufügen" : "Speichern"}</button>
      </div>
    `;

    wrap.querySelectorAll(".em-info").forEach((btn) => {
      btn.addEventListener("click", () => {
        const h = wrap.querySelector(`.em-hint[data-hint-for="${btn.dataset.hint}"]`);
        if (h) h.hidden = !h.hidden;
      });
    });

    wrap.querySelector("#em-f-name").addEventListener("input", (e) => (this._draft.name = e.target.value));
    wrap.querySelector("#em-f-power").addEventListener("input", (e) => (this._draft.power_w = e.target.value));
    wrap.querySelector("#em-f-on-delay").addEventListener("input", (e) => (this._draft.on_delay_min = e.target.value));
    wrap.querySelector("#em-f-off-delay").addEventListener("input", (e) => (this._draft.off_delay_min = e.target.value));
    wrap.querySelector("#em-f-hysteresis").addEventListener("input", (e) => (this._draft.hysteresis_w = e.target.value));
    const socInput = wrap.querySelector("#em-f-min-soc");
    socInput.addEventListener("input", (e) => {
      this._draft.min_soc_percent = e.target.value;
      this._renderMinSocHint(wrap);
    });
    socInput.addEventListener("change", (e) => {
      if (e.target.value !== "") {
        const v = Math.max(0, Math.min(100, Math.round(Number(e.target.value) || 0)));
        e.target.value = String(v);
        this._draft.min_soc_percent = e.target.value;
      }
    });
    this._renderBasisSelect(wrap);
    this._renderMinSocHint(wrap);
    wrap.querySelector("#em-f-min-runtime").addEventListener("input", (e) => (this._draft.min_runtime_minutes = e.target.value));
    wrap.querySelector("#em-f-min-on-duration").addEventListener("input", (e) => (this._draft.min_on_duration_min = e.target.value));
    wrap.querySelector("#em-f-min-runtime-deadline").addEventListener("input", (e) => (this._draft.min_runtime_deadline = e.target.value));
    wrap.querySelector("#em-f-save").addEventListener("click", () => this._saveForm());
    wrap.querySelector("#em-f-cancel").addEventListener("click", () => this._cancelForm());

    const switchDomains = ["switch", "input_boolean", "light", "fan"];
    const entityWrap = wrap.querySelector("#em-f-entity-wrap");
    if (customElements.get("ha-entity-picker")) {
      const picker = document.createElement("ha-entity-picker");
      picker.hass = this._hass;
      picker.value = d.entity_id;
      picker.includeDomains = switchDomains;
      picker.allowCustomEntity = true;
      picker.addEventListener("value-changed", (e) => {
        this._draft.entity_id = e.detail.value || "";
      });
      entityWrap.appendChild(picker);
    } else {
      const input = document.createElement("input");
      input.type = "text";
      input.placeholder = "switch.beispiel / input_boolean.test";
      input.value = d.entity_id;
      input.setAttribute("list", "em-switch-entities");
      input.addEventListener("input", (e) => (this._draft.entity_id = e.target.value));
      entityWrap.appendChild(input);

      const datalist = document.createElement("datalist");
      datalist.id = "em-switch-entities";
      Object.keys(this._hass.states)
        .filter((eid) => switchDomains.some((dm) => eid.startsWith(dm + ".")))
        .forEach((eid) => {
          const opt = document.createElement("option");
          opt.value = eid;
          datalist.appendChild(opt);
        });
      entityWrap.appendChild(datalist);
    }

    this._renderSensorPickers(wrap);
    wrap.querySelector("#em-f-add-sensor").addEventListener("click", () => {
      this._draft.info_entities = [...(this._draft.info_entities || []), ""];
      this._renderSensorPickers(wrap);
    });

    this._renderScheduleRows(wrap);
    wrap.querySelector("#em-f-add-schedule").addEventListener("click", () => {
      this._openScheduleEditor(null);
    });

    return wrap;
  }

  _renderScheduleRows(wrap) {
    const host = wrap.querySelector("#em-f-schedules");
    if (!host) return;
    host.innerHTML = "";
    const list = this._draft.schedules || [];
    const dayShort = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];
    const actionLabel = { auto: "Auto", on: "An", off: "Aus", disabled: "Regelung aus" };
    list.forEach((s, i) => {
      const row = document.createElement("div");
      row.className = "em-sched-row";
      const days = [...(s.days || [])].sort((a, b) => a - b);
      const daysText = days.length === 7 ? "täglich" : days.map((d) => dayShort[d]).join(" ");
      const summary = document.createElement("span");
      summary.className = "em-sched-summary";
      summary.textContent = `${s.start}–${s.end} · ${daysText} · ${actionLabel[s.action] || s.action}`;
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "em-icon-btn";
      edit.textContent = "✎";
      edit.addEventListener("click", () => this._openScheduleEditor(i));
      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "em-icon-btn";
      rm.textContent = "✕";
      rm.addEventListener("click", () => {
        this._draft.schedules.splice(i, 1);
        this._renderScheduleRows(wrap);
      });
      row.append(summary, edit, rm);
      host.appendChild(row);
    });
    this._updateFsecBadge(wrap, "em-f-sched-badge", list.length);
  }

  _updateFsecBadge(wrap, id, count) {
    const badge = wrap.querySelector(`#${id}`);
    if (!badge) return;
    badge.textContent = count || "";
    badge.hidden = !count;
  }

  _openScheduleEditor(index) {
    this._scheduleEditIndex = index;
    const src =
      index === null || index === undefined
        ? { start: "", end: "", days: [0, 1, 2, 3, 4, 5, 6], action: "auto" }
        : this._draft.schedules[index];
    this._els.schedStart.value = src.start || "";
    this._els.schedEnd.value = src.end || "";
    this._els.schedAction.value = src.action || "auto";
    this._els.schedModal.querySelectorAll(".em-sched-days button").forEach((btn) => {
      btn.classList.toggle("active", (src.days || []).includes(Number(btn.dataset.day)));
    });
    this._els.schedModal.hidden = false;
  }

  _closeScheduleEditor() {
    this._els.schedModal.hidden = true;
    this._scheduleEditIndex = undefined;
  }

  _saveScheduleEditor() {
    const start = this._els.schedStart.value;
    const end = this._els.schedEnd.value;
    const action = this._els.schedAction.value;
    const days = Array.from(this._els.schedModal.querySelectorAll(".em-sched-days button"))
      .filter((b) => b.classList.contains("active"))
      .map((b) => Number(b.dataset.day))
      .sort((a, b) => a - b);
    if (!start || !end) {
      window.alert("Bitte Von- und Bis-Zeit angeben.");
      return;
    }
    if (start === end) {
      window.alert("Von- und Bis-Zeit dürfen nicht gleich sein.");
      return;
    }
    if (!days.length) {
      window.alert("Bitte mindestens einen Tag auswählen.");
      return;
    }
    const i = this._scheduleEditIndex;
    const existing = i === null || i === undefined ? null : this._draft.schedules[i];
    const entry = {
      id: existing?.id || Math.random().toString(36).slice(2, 10),
      start,
      end,
      days,
      action,
    };
    if (!this._draft.schedules) this._draft.schedules = [];
    if (existing) this._draft.schedules[i] = entry;
    else this._draft.schedules.push(entry);
    this._closeScheduleEditor();
    const formWrap = this._els.devices.querySelector(".em-form");
    if (formWrap) this._renderScheduleRows(formWrap);
  }

  _renderSensorPickers(wrap) {
    const host = wrap.querySelector("#em-f-sensors");
    host.innerHTML = "";
    const list = this._draft.info_entities || [];
    const hasPicker = !!customElements.get("ha-entity-picker");
    list.forEach((value, i) => {
      const row = document.createElement("div");
      row.className = "em-sensor-row";
      if (hasPicker) {
        const picker = document.createElement("ha-entity-picker");
        picker.hass = this._hass;
        picker.value = value || "";
        picker.allowCustomEntity = true;
        picker.addEventListener("value-changed", (e) => {
          this._draft.info_entities[i] = e.detail.value || "";
        });
        row.appendChild(picker);
      } else {
        const input = document.createElement("input");
        input.type = "text";
        input.placeholder = "sensor.beispiel";
        input.value = value || "";
        input.setAttribute("list", "em-info-entities");
        input.addEventListener("input", (e) => (this._draft.info_entities[i] = e.target.value));
        row.appendChild(input);
      }
      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "em-icon-btn";
      rm.textContent = "✕";
      rm.title = "Sensor entfernen";
      rm.addEventListener("click", () => {
        this._draft.info_entities.splice(i, 1);
        this._renderSensorPickers(wrap);
      });
      row.appendChild(rm);
      host.appendChild(row);
    });
    if (!hasPicker && !wrap.querySelector("#em-info-entities")) {
      const datalist = document.createElement("datalist");
      datalist.id = "em-info-entities";
      Object.keys(this._hass.states)
        .filter((eid) => /^(sensor|number|binary_sensor|climate)\./.test(eid))
        .forEach((eid) => {
          const opt = document.createElement("option");
          opt.value = eid;
          datalist.appendChild(opt);
        });
      host.appendChild(datalist);
    }
    this._updateFsecBadge(wrap, "em-f-sensors-badge", list.length);
  }

  _renderBasisSelect(wrap) {
    const select = wrap.querySelector("#em-f-basis");
    const hint = wrap.querySelector("#em-f-basis-hint");
    const state = this._latestState || {};
    select.innerHTML = THRESHOLD_BASIS_OPTIONS.map(
      (opt) => `<option value="${opt.value}">${escapeHtml(opt.label)}</option>`
    ).join("");
    select.value = this._draft.threshold_basis;

    const updateHint = () => {
      const opt = THRESHOLD_BASIS_OPTIONS.find((o) => o.value === select.value) || THRESHOLD_BASIS_OPTIONS[0];
      const unavailable = opt.needs && !state[opt.needs];
      hint.textContent = unavailable
        ? `${opt.hint} ⚠ Dafür ist noch kein passender Sensor in den Integrationseinstellungen hinterlegt.`
        : opt.hint;
      if (unavailable) hint.hidden = false;
    };
    updateHint();

    select.addEventListener("change", (e) => {
      this._draft.threshold_basis = e.target.value;
      updateHint();
    });
  }

  _renderMinSocHint(wrap) {
    const hint = wrap.querySelector("#em-f-min-soc-hint");
    const state = this._latestState || {};
    const base =
      "Springt erst an, wenn der Speicher so weit geladen ist (0/leer = keine Einschränkung). Wird ohnehin schon ins Netz eingespeist und deckt das die Schwelle, gilt das Limit nicht.";
    const inUse = this._draft.min_soc_percent !== "" && Number(this._draft.min_soc_percent) > 0;
    if (state.has_storage_soc_entity) {
      hint.textContent = base;
    } else {
      hint.textContent = `${base} ⚠ Dafür ist noch kein Speicher-Ladestand-Sensor in den Integrationseinstellungen hinterlegt.`;
      if (inUse) hint.hidden = false;
    }
  }

  static getStubConfig() {
    return { type: "custom:optimum-watt-card" };
  }
}

defineOnce("optimum-watt-card", OptimumWattCard);

pushCard({
  type: "optimum-watt-card",
  name: "Optimum Watt",
  description: "PV-Überschuss-Kaskadensteuerung: Geräte anlegen, priorisieren und live steuern.",
});

/**
 * Compact quick-control card: one row per device with Auto / An / Aus
 * (and optionally "Regelung aus"), plus the global automatic switch. No
 * editing - meant for everyday dashboards next to the full card.
 *
 * Config: title (string), entry_id (string), show_disabled (bool, default
 * false), show_auto_switch (bool, default true), show_power (bool, default
 * false: shows the device's current consumption next to its name, taken
 * from its first additional sensor that reports W or kW), show_surplus (bool,
 * default false: shows the current surplus in the header), show_controls (bool,
 * default true; false = display only: no mode buttons, the automatic badge
 * is not clickable).
 */
class OptimumWattControlCard extends HTMLElement {
  setConfig(config) {
    this._config = config || {};
    this._built = false;
  }

  _applyDesign(modern) {
    return applyDesign(this, modern, this.querySelector("ha-card"), true);
  }

  getCardSize() {
    return 2 + (this._latestState?.devices?.length ?? 2);
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._built) {
      this._modern?.close();
      this._modern = null;
      this.innerHTML = `
        <ha-card>
          <style>
            .ow-head { display:flex; align-items:center; gap:8px; padding:12px 16px 4px; }
            .ow-title { flex:1; font-size:1.1em; font-weight:500; }
            .ow-surplus { font-size:0.9em; color:var(--secondary-text-color); white-space:nowrap; }
            .ow-surplus b { color:var(--primary-text-color); font-weight:600; }
            .ow-auto { border:none; border-radius:14px; padding:4px 12px; cursor:pointer; font-size:0.8em; background:var(--secondary-background-color); color:var(--primary-text-color); }
            .ow-auto.active { background:var(--primary-color); color:var(--text-primary-color, #fff); }
            .ow-list { padding:4px 16px 12px; }
            .ow-row { display:flex; align-items:center; gap:10px; padding:8px 0; flex-wrap:wrap; }
            .ow-row + .ow-row { border-top:1px solid var(--divider-color); }
            .ow-dot { width:10px; height:10px; border-radius:50%; background:var(--disabled-text-color); flex-shrink:0; }
            .ow-dot.on { background:var(--success-color, #4caf50); }
            .ow-dot.pending { background:var(--warning-color, #ffa726); }
            .ow-dot.bad { background:var(--error-color, #db4437); }
            .ow-main { flex:1; min-width:120px; }
            .ow-name { font-weight:500; }
            .ow-power { font-weight:400; font-size:0.85em; margin-left:8px; color:var(--secondary-text-color); }
            .ow-sub { font-size:0.8em; color:var(--secondary-text-color); }
            .ow-modes { display:flex; gap:4px; }
            .ow-modes button { border:none; border-radius:6px; padding:6px 10px; cursor:pointer; background:var(--secondary-background-color); color:var(--primary-text-color); font-size:0.85em; }
            .ow-modes button.active { background:var(--primary-color); color:var(--text-primary-color, #fff); font-weight:600; }
            .ow-empty { padding:16px; color:var(--secondary-text-color); }
          </style>
          <div class="ow-head"><div class="ow-title"></div><div class="ow-surplus" hidden></div><button class="ow-auto" hidden></button></div>
          <div class="ow-list"></div>
        </ha-card>`;
      this._titleEl = this.querySelector(".ow-title");
      this._autoBtn = this.querySelector(".ow-auto");
      this._surplusEl = this.querySelector(".ow-surplus");
      this._list = this.querySelector(".ow-list");
      this._autoBtn.addEventListener("click", () => this._toggleAuto());
      this._titleEl.textContent = this._config.title ?? "Optimum Watt";
      this._built = true;
      if (this._latestState) this._render();
      else if (designHint()) this._applyDesign(true);
    }
    this._subscribe();
    this._modern?.update();
  }

  connectedCallback() {
    if (this._built && this._hass && !this._subscribed) this._subscribe();
  }

  disconnectedCallback() {
    unsubscribeCard(this);
    this._modern?.close();
  }

  _subscribe() {
    subscribeCard(this, () => {
      this._list.innerHTML = '<div class="ow-empty">Keine Optimum-Watt-Instanz gefunden.</div>';
      this._modern?.showMessage("Keine Optimum-Watt-Instanz gefunden.");
    });
  }

  _call(payload) {
    return this._hass.connection.sendMessagePromise({ entry_id: this._entryId, ...payload });
  }

  _toggleAuto() {
    const state = this._latestState;
    if (!state) return;
    state.auto_mode = !state.auto_mode;
    this._render();
    this._call({ type: "optimum_watt/set_auto_mode", enabled: state.auto_mode });
  }

  _setMode(device, mode) {
    // Optimistic update; the next pushed state confirms it.
    device.mode = mode;
    device.remaining_seconds = null;
    device.wait_reason = null;
    device.boost_until = null;
    if (mode === "disabled") device.status = "disabled";
    else if (mode === "on") device.status = "manual_on";
    else if (mode === "off") device.status = "manual_off";
    else device.status = device.active ? "auto_on" : "auto_off";
    this._render();
    this._call({ type: "optimum_watt/update_device", device_id: device.id, mode });
  }

  _render() {
    const state = this._latestState;
    if (!state || !this._list) return;
    rememberDesign(state.new_design);
    if (this._applyDesign(!!state.new_design)) return;
    const showAuto = this._config.show_auto_switch !== false;
    this._autoBtn.hidden = !showAuto;
    this._autoBtn.textContent = state.auto_mode ? "Automatik an" : "Automatik aus";
    this._autoBtn.classList.toggle("active", !!state.auto_mode);
    this._surplusEl.hidden = !this._config.show_surplus;
    if (this._config.show_surplus) {
      this._surplusEl.innerHTML = `Überschuss <b>${escapeHtml(fmtPower(state.surplus_w))}</b>`;
    }
    const controls = this._config.show_controls !== false;
    this._autoBtn.disabled = !controls;
    this._autoBtn.style.cursor = controls ? "pointer" : "default";

    const modes = [["auto", "Auto"], ["on", "An"], ["off", "Aus"]];
    if (this._config.show_disabled) modes.push(["disabled", "Regelung aus"]);

    this._list.innerHTML = "";
    if (!state.devices.length) {
      this._list.innerHTML = '<div class="ow-empty">Noch keine Geräte angelegt.</div>';
      return;
    }
    state.devices.forEach((device) => {
      const row = document.createElement("div");
      row.className = "ow-row";
      const pending = device.remaining_seconds !== null && device.remaining_seconds !== undefined;
      let dot = "";
      if (device.switch_unreachable) dot = "bad";
      else if (device.mode === "disabled") dot = "";
      else if (device.active) dot = "on";
      else if (pending) dot = "pending";
      let sub = STATUS_LABELS[device.status] || device.status;
      if (device.switch_unreachable) sub = "⚠ Schalter nicht erreichbar";
      else {
        const next = nextStepText(device);
        if (next) sub += ` · ${next}`;
      }
      let powerHtml = "";
      if (this._config.show_power) {
        const reading = (device.info_readings || []).find(
          (r) => (r.unit === "W" || r.unit === "kW") && Number.isFinite(parseFloat(r.state))
        );
        if (reading) {
          // Show the sensor's own value and precision, no rounding.
          powerHtml = `<span class="ow-power">${escapeHtml(`${reading.state} ${reading.unit}`)}</span>`;
        }
      }
      row.innerHTML = `
        <span class="ow-dot ${dot}"></span>
        <div class="ow-main">
          <div class="ow-name">${escapeHtml(device.name)}${powerHtml}</div>
          <div class="ow-sub">${escapeHtml(sub)}</div>
        </div>
        ${controls ? `<div class="ow-modes">
          ${modes.map(([m, label]) => `<button data-mode="${m}" class="${device.mode === m && !(m === "auto" && device.boost_until) ? "active" : ""}">${label}</button>`).join("")}
          <button data-action="boost" class="${device.boost_until ? "active" : ""}" title="Für eine bestimmte Zeit einschalten">⏱</button>
        </div>` : ""}`;
      row.querySelector('[data-action="boost"]')?.addEventListener("click", () => {
        this._boostMenuId = this._boostMenuId === device.id ? null : device.id;
        this._render();
      });
      if (controls && this._boostMenuId === device.id) {
        const menu = boostMenu(this, device, (msg) => this._call(msg));
        menu.classList.add("ow-modes");
        row.appendChild(menu);
      }
      row.querySelectorAll(".ow-modes button[data-mode]").forEach((btn) => {
        btn.addEventListener("click", () => this._setMode(device, btn.getAttribute("data-mode")));
      });
      this._list.appendChild(row);
    });
  }

  static getConfigElement() {
    return document.createElement("optimum-watt-control-card-editor");
  }

  static getStubConfig() {
    return { type: "custom:optimum-watt-control-card", title: "Geräte" };
  }
}

defineOnce("optimum-watt-control-card", OptimumWattControlCard);

/** Visual editor for the quick-control card, built on HA's own ha-form. */
class OptimumWattControlCardEditor extends HTMLElement {
  static SCHEMA = [
    { name: "title", selector: { text: {} } },
    { name: "show_surplus", selector: { boolean: {} } },
    { name: "show_power", selector: { boolean: {} } },
    { name: "show_controls", selector: { boolean: {} } },
    { name: "show_auto_switch", selector: { boolean: {} } },
    { name: "show_disabled", selector: { boolean: {} } },
  ];

  static LABELS = {
    title: "Titel",
    show_surplus: "Aktuellen Überschuss in der Kopfzeile anzeigen",
    show_power: "Verbrauch hinter dem Namen anzeigen",
    show_controls: "Bedien-Buttons anzeigen (aus = nur Anzeige)",
    show_auto_switch: "Automatik-Umschalter anzeigen",
    show_disabled: "Button „Regelung aus“ anzeigen",
  };

  setConfig(config) {
    this._config = config || {};
    this._update();
  }

  set hass(hass) {
    this._hass = hass;
    this._update();
  }

  _update() {
    if (!this._hass || !this._config) return;
    if (!this._form) {
      this._form = document.createElement("ha-form");
      this._form.schema = OptimumWattControlCardEditor.SCHEMA;
      this._form.computeLabel = (item) => OptimumWattControlCardEditor.LABELS[item.name] || item.name;
      this._form.addEventListener("value-changed", (ev) => {
        ev.stopPropagation();
        this._config = { ...this._config, ...ev.detail.value };
        this.dispatchEvent(
          new CustomEvent("config-changed", {
            detail: { config: this._config },
            bubbles: true,
            composed: true,
          })
        );
      });
      this.appendChild(this._form);
    }
    this._form.hass = this._hass;
    this._form.data = {
      title: "Optimum Watt",
      show_surplus: false,
      show_power: false,
      show_controls: true,
      show_auto_switch: true,
      show_disabled: false,
      ...this._config,
    };
  }
}

defineOnce("optimum-watt-control-card-editor", OptimumWattControlCardEditor);
pushCard({
  type: "optimum-watt-control-card",
  name: "Optimum Watt – Schnellsteuerung",
  description: "Kompakte Karte: Geräte manuell auf Auto / An / Aus stellen.",
});

/**
 * Full-page wrapper around optimum-watt-card, used as the sidebar panel so the
 * interface is reachable with a single click without building a dashboard.
 */
class OptimumWattPanel extends HTMLElement {
  set hass(hass) {
    this._hass = hass;
    if (!this._card) {
      // A panel_custom element gets no automatic toolbar or sidebar-toggle
      // from Home Assistant - those only exist on built-in panels that
      // include their own <app-toolbar>. Without our own menu button here,
      // there is no way to bring the sidebar back on a narrow/mobile screen
      // once it's closed. Fill exactly the allocated area and scroll
      // internally - a 100vh host pushes our own header off-screen too.
      this.style.display = "block";
      this.style.height = "100%";
      this.style.boxSizing = "border-box";
      this.style.overflow = "auto";
      this.style.background = "var(--primary-background-color)";

      const header = document.createElement("div");
      header.style.cssText =
        "display:flex;align-items:center;gap:8px;padding:8px 12px;position:sticky;top:0;z-index:1;background:var(--app-header-background-color, var(--primary-background-color));";
      const menuBtn = document.createElement("button");
      menuBtn.setAttribute("aria-label", "Menü");
      menuBtn.title = "Menü";
      menuBtn.style.cssText =
        "border:none;background:transparent;color:var(--primary-text-color);cursor:pointer;width:40px;height:40px;border-radius:50%;display:flex;align-items:center;justify-content:center;";
      const menuIcon = document.createElement("ha-icon");
      menuIcon.setAttribute("icon", "mdi:menu");
      menuBtn.appendChild(menuIcon);
      const openMenu = () => {
        this.dispatchEvent(new CustomEvent("hass-toggle-menu", { bubbles: true, composed: true }));
      };
      menuBtn.addEventListener("click", openMenu);
      header.appendChild(menuBtn);

      const wrap = document.createElement("div");
      wrap.style.margin = "0 auto";

      this._card = document.createElement("optimum-watt-card");
      this._card._openMenu = openMenu;
      // The new design fills the page and has the menu button in its title.
      this._card._onDesign = (modern) => {
        header.style.display = modern ? "none" : "flex";
        wrap.style.maxWidth = modern ? "none" : "680px";
        wrap.style.padding = modern ? "0" : "4px 12px 16px";
      };
      this._card._onDesign(false);
      this._card.setConfig({});
      wrap.appendChild(this._card);
      this.appendChild(header);
      this.appendChild(wrap);
    }
    this._card.hass = hass;
  }

  set panel(panel) {}

  set narrow(narrow) {}

  set route(route) {}
}

defineOnce("optimum-watt-panel", OptimumWattPanel);
