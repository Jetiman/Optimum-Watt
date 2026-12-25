"""Core cascade control logic for the Optimum Watt integration.

As long as enough power is being fed into the grid for a sustained period,
devices are switched on one after another in priority order (list order).
As soon as the surplus drops away for a sustained period, the most
recently activated device is switched off again (LIFO), with hysteresis
to avoid short-cycling the relays. Each device's own power requirement
doubles as the surplus threshold needed to switch it on.
"""
from __future__ import annotations

import hashlib
import logging
import math
import re
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

from homeassistant.const import ATTR_UNIT_OF_MEASUREMENT, UnitOfPower
from homeassistant.core import HomeAssistant, State, callback
from homeassistant.config_entries import ConfigEntry
from homeassistant.loader import async_get_integration
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.event import async_track_state_change_event
from homeassistant.helpers.restore_state import RestoreEntity
from homeassistant.helpers.storage import Store
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator
import homeassistant.util.dt as dt_util
from homeassistant.util.unit_conversion import PowerConverter

from .const import (
    CASCADE_MODE_PARALLEL,
    CASCADE_MODES,
    DEFAULT_CASCADE_MODE,
    DEFAULT_CASCADE_STAGGER_S,
    CONF_GRID_POWER_ENTITY,
    CONF_INVERT,
    CONF_PV_PRODUCTION_ENTITY,
    CONF_STORAGE_INVERT,
    CONF_STORAGE_POWER_ENTITY,
    CONF_STORAGE_SOC_ENTITY,
    DEFAULT_HYSTERESIS_W,
    DEFAULT_ON_DELAY_S,
    DEFAULT_OFF_DELAY_S,
    DEFAULT_MAX_DISCHARGE_W,
    DEFAULT_MAX_GRID_CHARGE_W,
    DEFAULT_SENSOR_TIMEOUT_S,
    DEFAULT_THRESHOLD_BASIS,
    DOMAIN,
    FAULT_DELAY_S,
    FRESH_READING_MAX_WAIT_S,
    MODE_AUTO,
    MODE_DISABLED,
    MODE_OFF,
    MODE_ON,
    RESET_GRACE_S,
    RUNTIME_SAVE_INTERVAL_S,
    STORAGE_VERSION,
    THRESHOLD_BASIS_PRODUCTION,
    THRESHOLD_BASIS_SURPLUS_PRE_STORAGE,
    UPDATE_INTERVAL,
)

_LOGGER = logging.getLogger(__name__)


def _parse_number(state: State | None) -> float | None:
    """The state's value as a finite number, or None if it has none."""
    if state is None:
        return None
    try:
        value = float(state.state)
    except (ValueError, TypeError):
        return None
    return value if math.isfinite(value) else None


def _parse_power_w(state: State | None) -> float | None:
    """Like _parse_number, converted to watts if the unit is e.g. kW.

    Without a (known) power unit the value is taken as watts.
    """
    value = _parse_number(state)
    if value is None:
        return None
    unit = state.attributes.get(ATTR_UNIT_OF_MEASUREMENT)
    if unit == UnitOfPower.WATT or unit not in PowerConverter.VALID_UNITS:
        return value
    return PowerConverter.convert(value, unit, UnitOfPower.WATT)


def _storage_key(entry_id: str) -> str:
    return f"{DOMAIN}_{entry_id}_devices"


_TIME_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
_SCHEDULE_ACTIONS = (MODE_AUTO, MODE_ON, MODE_OFF, MODE_DISABLED)


def _normalize_schedule(raw: Any) -> dict[str, Any] | None:
    """Validate one raw schedule entry, or return None to drop it.

    A schedule is a recurring time window that overrides a device's mode:
    {id, start "HH:MM", end "HH:MM", days [0-6, Mon=0], action}.
    """
    if not isinstance(raw, dict):
        return None
    start = str(raw.get("start", ""))
    end = str(raw.get("end", ""))
    action = raw.get("action")
    if not _TIME_RE.match(start) or not _TIME_RE.match(end):
        return None
    if action not in _SCHEDULE_ACTIONS:
        return None
    try:
        days = sorted({int(d) for d in raw.get("days", []) if 0 <= int(d) <= 6})
    except (TypeError, ValueError):
        return None
    if not days:
        return None
    return {
        "id": str(raw.get("id") or uuid.uuid4().hex[:8]),
        "start": start,
        "end": end,
        "days": days,
        "action": action,
    }


def _schedule_active_at(schedule: dict[str, Any], now_local: datetime) -> bool:
    """Whether a schedule window covers this local moment.

    An end <= start wraps past midnight (e.g. 22:00-06:00), and the wrapped
    early-morning part still belongs to the *start* day.
    """
    sh, sm = (int(x) for x in schedule["start"].split(":"))
    eh, em = (int(x) for x in schedule["end"].split(":"))
    start_min = sh * 60 + sm
    end_min = eh * 60 + em
    now_min = now_local.hour * 60 + now_local.minute
    days = schedule["days"]
    if start_min == end_min:
        return False
    if start_min < end_min:
        return now_local.weekday() in days and start_min <= now_min < end_min
    if now_local.weekday() in days and now_min >= start_min:
        return True
    return (now_local.weekday() - 1) % 7 in days and now_min < end_min


def _compute_build_hash() -> str:
    """Short hash over this package's Python + card source.

    Lets a specific build be identified in the UI even when the manifest
    version string hasn't changed - e.g. between rolling beta pushes. Any
    code change to a .py or .js file flips it.
    """
    pkg = Path(__file__).parent
    digest = hashlib.sha256()
    for path in sorted(pkg.rglob("*")):
        if path.is_file() and path.suffix in (".py", ".js"):
            digest.update(path.name.encode())
            digest.update(path.read_bytes())
    return digest.hexdigest()[:7]


@dataclass
class Device:
    """A single PV-surplus controlled consumer."""

    id: str
    name: str
    entity_id: str
    power_w: float
    hysteresis_w: float = DEFAULT_HYSTERESIS_W
    on_delay_s: int = DEFAULT_ON_DELAY_S
    off_delay_s: int = DEFAULT_OFF_DELAY_S
    mode: str = MODE_AUTO

    # What the threshold below is measured against - see THRESHOLD_BASIS_*
    # in const.py. Defaults to "surplus" (grid feed-in), matching every
    # device created before this setting existed.
    threshold_basis: str = DEFAULT_THRESHOLD_BASIS

    # Extra gate on top of the threshold basis above: the device may only
    # switch ON while the battery is at least this charged. 0 = no gate.
    # Doesn't affect switching off - a running device isn't forced off by
    # the battery level dropping.
    min_soc_percent: float = 0.0

    # Daily minimum runtime guarantee ("Mindestlaufzeit"): if the device
    # hasn't accumulated min_runtime_s of runtime today by the deadline,
    # it gets forced on regardless of surplus so it still makes it.
    min_runtime_s: int = 0
    min_runtime_deadline: str | None = None  # local "HH:MM", e.g. "19:00"
    runtime_today_s: float = 0.0
    runtime_date: str | None = None  # ISO date the counter above applies to

    # Minimum runtime per activation ("Mindestlaufzeit pro Aktivierung"):
    # once switched on, the device stays on for at least this long even if
    # the surplus disappears again right away.
    min_on_duration_s: int = 0

    # Extra entities shown read-only next to this device on the card - e.g.
    # a temperature or a live power sensor. Purely informational, never
    # part of the cascade logic.
    info_entities: list[str] = field(default_factory=list)

    # Recurring time windows that override `mode` while active - each is
    # {id, start "HH:MM", end "HH:MM", days [0-6, Mon=0], action}. Empty by
    # default, so a device without schedules behaves exactly as before.
    schedules: list[dict[str, Any]] = field(default_factory=list)

    # "On for X hours": forced on until then, ahead of mode and schedules.
    # Afterwards the device is back in auto mode. Stays set past its end
    # until _finish_boosts has dealt with it.
    boost_until: datetime | None = None

    active: bool = False
    # `mode` resolved against `schedules` for the current tick, plus whether
    # a schedule is doing the overriding right now. Not persisted - the
    # cascade recomputes it every evaluation.
    mode_effective: str = MODE_AUTO
    schedule_active: bool = False
    surplus_since: datetime | None = None
    deficit_since: datetime | None = None
    # Start of the stretch of runtime not yet in runtime_today_s. Moves to
    # midnight's tick on a day change, unlike activated_at.
    last_on_at: datetime | None = None
    # When the device was switched on, for min_on_duration_s.
    activated_at: datetime | None = None
    catchup_active: bool = False  # forced on right now to meet min_runtime_s
    # Last switch.turn_on/off service call for this device failed (switch
    # entity unavailable or missing). Purely informational for the card.
    switch_unreachable: bool = False

    # How long a running on/off timer has currently seen the *opposite*
    # condition (e.g. a battery/storage regulation blip briefly pushing the
    # surplus reading the wrong way). Only once this persists for
    # RESET_GRACE_S does the timer above actually get cleared - a single
    # bad reading can no longer wipe out an almost-complete delay.
    insufficient_since: datetime | None = None
    recovered_since: datetime | None = None
    # Whether the raw surplus/deficit condition is met on the *current*
    # tick - independent of whether a grace-protected timer above is still
    # running. Used to keep the countdown shown to the user (and its
    # "pending" styling) honest: a timer surviving a brief blip shouldn't
    # be displayed as "switches in 0s" while the device very much isn't
    # about to switch, because right now it doesn't qualify at all.
    surplus_met: bool = False
    deficit_met: bool = False
    # Why a device in auto mode is currently off, for display only:
    # {"code": ..., plus values}. None while it's on or just counting down.
    wait_reason: dict[str, Any] | None = None

    def __post_init__(self) -> None:
        # Give mode_effective a sane value before the first cascade tick.
        self.mode_effective = self.mode

    def resolve_mode(self, now_local: datetime) -> None:
        """Set mode_effective / schedule_active from schedules for this moment.

        Later entries in the list win when two windows overlap.
        """
        if self.boost_active(now_local):
            self.mode_effective = MODE_ON
            self.schedule_active = False
            return
        for schedule in reversed(self.schedules):
            if _schedule_active_at(schedule, now_local):
                self.mode_effective = schedule["action"]
                self.schedule_active = True
                return
        self.mode_effective = self.mode
        self.schedule_active = False

    def boost_active(self, now: datetime) -> bool:
        return self.boost_until is not None and now < self.boost_until

    @property
    def on_threshold_w(self) -> float:
        return self.power_w

    @property
    def off_threshold_w(self) -> float:
        return max(self.power_w - self.hysteresis_w, 0)

    def status_text(self) -> str:
        mode = self.mode_effective
        if self.boost_active(dt_util.utcnow()):
            return "boost"
        if mode == MODE_DISABLED:
            return "disabled"
        if mode == MODE_ON:
            return "manual_on"
        if mode == MODE_OFF:
            return "manual_off"
        if self.catchup_active:
            return "catchup"
        return "auto_on" if self.active else "auto_off"

    def to_storage(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "entity_id": self.entity_id,
            "power_w": self.power_w,
            "hysteresis_w": self.hysteresis_w,
            "on_delay_s": self.on_delay_s,
            "off_delay_s": self.off_delay_s,
            "mode": self.mode,
            "threshold_basis": self.threshold_basis,
            "min_soc_percent": self.min_soc_percent,
            "min_runtime_s": self.min_runtime_s,
            "min_runtime_deadline": self.min_runtime_deadline,
            "runtime_today_s": self.runtime_today_s,
            "runtime_date": self.runtime_date,
            "min_on_duration_s": self.min_on_duration_s,
            "info_entities": list(self.info_entities),
            "schedules": [dict(s) for s in self.schedules],
            "boost_until": self.boost_until.isoformat() if self.boost_until else None,
        }

    def to_dict(
        self,
        remaining_seconds: int | None,
        runtime_today_s: float,
        info_readings: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        data = self.to_storage()
        if not self.boost_active(dt_util.utcnow()):
            data["boost_until"] = None
        data.update(
            {
                "active": self.active,
                "status": self.status_text(),
                "on_threshold_w": self.on_threshold_w,
                "off_threshold_w": self.off_threshold_w,
                "remaining_seconds": remaining_seconds,
                "runtime_today_s": runtime_today_s,
                "catchup_active": self.catchup_active,
                "switch_unreachable": self.switch_unreachable,
                "info_readings": info_readings or [],
                "mode_effective": self.mode_effective,
                "schedule_active": self.schedule_active,
                "wait_reason": self.wait_reason,
            }
        )
        return data

    @classmethod
    def from_storage(cls, data: dict[str, Any]) -> "Device":
        return cls(
            id=data["id"],
            name=data["name"],
            entity_id=data["entity_id"],
            power_w=data["power_w"],
            hysteresis_w=data.get("hysteresis_w", DEFAULT_HYSTERESIS_W),
            on_delay_s=data.get("on_delay_s", DEFAULT_ON_DELAY_S),
            off_delay_s=data.get("off_delay_s", DEFAULT_OFF_DELAY_S),
            mode=data.get("mode", MODE_AUTO),
            threshold_basis=data.get("threshold_basis", DEFAULT_THRESHOLD_BASIS),
            min_soc_percent=max(0.0, min(100.0, float(data.get("min_soc_percent", 0.0) or 0.0))),
            min_runtime_s=data.get("min_runtime_s", 0),
            min_runtime_deadline=data.get("min_runtime_deadline"),
            runtime_today_s=data.get("runtime_today_s", 0.0),
            runtime_date=data.get("runtime_date"),
            min_on_duration_s=data.get("min_on_duration_s", 0),
            info_entities=[str(e) for e in data.get("info_entities", []) if e],
            schedules=[
                s for s in (_normalize_schedule(r) for r in data.get("schedules", [])) if s
            ],
            boost_until=dt_util.parse_datetime(data.get("boost_until") or ""),
        )


class OptimumWattCoordinator(DataUpdateCoordinator[None]):
    """Coordinates surplus readings and drives the device cascade."""

    def __init__(self, hass: HomeAssistant, entry: ConfigEntry) -> None:
        super().__init__(
            hass,
            _LOGGER,
            name=DOMAIN,
            update_interval=UPDATE_INTERVAL,
        )
        self.entry = entry
        self.grid_power_entity: str = entry.data[CONF_GRID_POWER_ENTITY]
        self.invert: bool = entry.data.get(CONF_INVERT, False)
        # Optional: raw PV production and battery power, so devices can key
        # their threshold off something other than grid feed-in.
        self.pv_production_entity: str | None = entry.data.get(CONF_PV_PRODUCTION_ENTITY)
        self.storage_power_entity: str | None = entry.data.get(CONF_STORAGE_POWER_ENTITY)
        self.storage_invert: bool = entry.data.get(CONF_STORAGE_INVERT, False)
        self.storage_soc_entity: str | None = entry.data.get(CONF_STORAGE_SOC_ENTITY)

        self.auto_mode: bool = True
        self.version: str = ""  # integration version, filled in async_setup
        self.build: str = ""  # short source hash, filled in async_setup
        # When the cascade last ran to completion. If this stops advancing
        # while HA is up, evaluation is wedged (see the card's warning).
        self._last_evaluate_at: datetime | None = None
        self.current_power_w: float | None = None
        # Raw PV production (W) and battery power, normalized so positive =
        # charging / negative = discharging. None while unconfigured.
        self.production_w: float | None = None
        self.storage_w: float | None = None
        # Battery state of charge (%). None while unconfigured.
        self.storage_soc: float | None = None
        self.devices: list[Device] = []
        self._last_cascade_on_at: datetime | None = None
        self._last_cascade_off_at: datetime | None = None
        self._last_turn_on_at: datetime | None = None
        self._last_save_at: datetime | None = None
        # Current problems as display texts, and since when each has lasted.
        self.faults: list[str] = []
        self._fault_since: dict[str, datetime] = {}

        # Instance-level safety setting: shut every switch down (staggered)
        # if any configured power sensor stops reporting a fresh value. 0 = off.
        self.sensor_timeout_s: int = DEFAULT_SENSOR_TIMEOUT_S
        # See DEFAULT_MAX_GRID_CHARGE_W. Guards the "surplus before storage"
        # basis against counting grid-sourced battery charging as surplus.
        self.max_grid_charge_w: int = DEFAULT_MAX_GRID_CHARGE_W
        # See DEFAULT_MAX_DISCHARGE_W. Keeps devices on the "surplus" basis
        # from running on the battery.
        self.max_discharge_w: int = DEFAULT_MAX_DISCHARGE_W
        # See DEFAULT_CASCADE_STAGGER_S.
        self.cascade_stagger_s: int = DEFAULT_CASCADE_STAGGER_S
        # See CASCADE_MODE_PARALLEL / CASCADE_MODE_SEQUENTIAL above.
        self.cascade_mode: str = DEFAULT_CASCADE_MODE
        # Which of the two designs both cards show.
        self.new_design: bool = False
        self._power_last_seen: datetime | None = None
        self._production_last_seen: datetime | None = None
        self._storage_last_seen: datetime | None = None
        self._storage_soc_last_seen: datetime | None = None

        self._store = Store[dict[str, Any]](hass, STORAGE_VERSION, _storage_key(entry.entry_id))
        self._remove_power_listener = None
        self._remove_production_listener = None
        self._remove_storage_listener = None
        self._remove_storage_soc_listener = None

    async def async_setup(self) -> None:
        """Load persisted devices/settings and start listening to the grid power sensor."""
        try:
            self.version = str((await async_get_integration(self.hass, DOMAIN)).version or "")
        except Exception:  # noqa: BLE001 - version is cosmetic, never fatal
            self.version = ""
        self.build = await self.hass.async_add_executor_job(_compute_build_hash)

        stored = await self._store.async_load() or {}
        self.devices = [Device.from_storage(d) for d in stored.get("devices", [])]
        settings = stored.get("settings", {})
        self.sensor_timeout_s = settings.get("sensor_timeout_s", DEFAULT_SENSOR_TIMEOUT_S)
        self.max_grid_charge_w = settings.get("max_grid_charge_w", DEFAULT_MAX_GRID_CHARGE_W)
        self.max_discharge_w = settings.get("max_discharge_w", DEFAULT_MAX_DISCHARGE_W)
        self.cascade_stagger_s = settings.get("cascade_stagger_s", DEFAULT_CASCADE_STAGGER_S)
        stored_mode = settings.get("cascade_mode", DEFAULT_CASCADE_MODE)
        self.cascade_mode = stored_mode if stored_mode in CASCADE_MODES else DEFAULT_CASCADE_MODE
        self.new_design = settings.get("new_design") is True

        stored_auto = settings.get("auto_mode")
        self.auto_mode = (
            stored_auto if isinstance(stored_auto, bool) else await self._restored_auto_mode()
        )
        self._last_save_at = dt_util.utcnow()

        # Start the staleness clock at startup, even if the sensor's first
        # reading turns out invalid - a sensor that's broken from the start
        # must still eventually trip the timeout instead of never starting.
        self._power_last_seen = dt_util.utcnow()
        self._update_power_from_state(self.hass.states.get(self.grid_power_entity))

        @callback
        def _power_changed(event) -> None:
            self._update_power_from_state(event.data.get("new_state"))
            self.hass.async_create_task(self.async_request_refresh())

        self._remove_power_listener = async_track_state_change_event(
            self.hass, [self.grid_power_entity], _power_changed
        )

        if self.pv_production_entity:
            self._production_last_seen = dt_util.utcnow()
            self._update_production_from_state(self.hass.states.get(self.pv_production_entity))

            @callback
            def _production_changed(event) -> None:
                self._update_production_from_state(event.data.get("new_state"))
                self.hass.async_create_task(self.async_request_refresh())

            self._remove_production_listener = async_track_state_change_event(
                self.hass, [self.pv_production_entity], _production_changed
            )

        if self.storage_power_entity:
            self._storage_last_seen = dt_util.utcnow()
            self._update_storage_from_state(self.hass.states.get(self.storage_power_entity))

            @callback
            def _storage_changed(event) -> None:
                self._update_storage_from_state(event.data.get("new_state"))
                self.hass.async_create_task(self.async_request_refresh())

            self._remove_storage_listener = async_track_state_change_event(
                self.hass, [self.storage_power_entity], _storage_changed
            )

        if self.storage_soc_entity:
            self._storage_soc_last_seen = dt_util.utcnow()
            self._update_storage_soc_from_state(self.hass.states.get(self.storage_soc_entity))

            @callback
            def _storage_soc_changed(event) -> None:
                self._update_storage_soc_from_state(event.data.get("new_state"))
                self.hass.async_create_task(self.async_request_refresh())

            self._remove_storage_soc_listener = async_track_state_change_event(
                self.hass, [self.storage_soc_entity], _storage_soc_changed
            )

    async def _restored_auto_mode(self) -> bool:
        """Automatic mode as last shown by the switch entity.

        Up to v0.4.9 it was only kept there, not in our own storage.
        """
        entity_id = er.async_get(self.hass).async_get_entity_id(
            "switch", DOMAIN, f"{self.entry.entry_id}_auto_mode"
        )
        if entity_id is None:
            return True
        # Ask the way an entity would: where Home Assistant keeps the states
        # is internal and changed with 2026.12.
        entity = RestoreEntity()
        entity.hass = self.hass
        entity.entity_id = entity_id
        state = await entity.async_get_last_state()
        return state is None or state.state != "off"

    @callback
    def async_unload(self) -> None:
        if self._remove_power_listener:
            self._remove_power_listener()
            self._remove_power_listener = None
        if self._remove_production_listener:
            self._remove_production_listener()
            self._remove_production_listener = None
        if self._remove_storage_listener:
            self._remove_storage_listener()
            self._remove_storage_listener = None
        if self._remove_storage_soc_listener:
            self._remove_storage_soc_listener()
            self._remove_storage_soc_listener = None

    @staticmethod
    async def async_remove_storage(hass: HomeAssistant, entry_id: str) -> None:
        """Delete the persisted device list when the config entry is removed."""
        await Store(hass, STORAGE_VERSION, _storage_key(entry_id)).async_remove()

    @callback
    def _update_power_from_state(self, state: State | None) -> None:
        value = _parse_power_w(state)
        if value is None:
            self.current_power_w = None
            return
        self.current_power_w = -value if self.invert else value
        self._power_last_seen = dt_util.utcnow()

    @callback
    def _update_production_from_state(self, state: State | None) -> None:
        value = _parse_power_w(state)
        if value is None:
            self.production_w = None
            return
        self.production_w = value
        self._production_last_seen = dt_util.utcnow()

    @callback
    def _update_storage_from_state(self, state: State | None) -> None:
        """Normalize so positive = charging, negative = discharging."""
        value = _parse_power_w(state)
        if value is None:
            self.storage_w = None
            return
        self.storage_w = -value if self.storage_invert else value
        self._storage_last_seen = dt_util.utcnow()

    @callback
    def _update_storage_soc_from_state(self, state: State | None) -> None:
        value = _parse_number(state)
        if value is None:
            self.storage_soc = None
            return
        self.storage_soc = value
        self._storage_soc_last_seen = dt_util.utcnow()

    @property
    def surplus_pre_storage_w(self) -> float | None:
        """Production minus house consumption, before battery charging is deducted.

        Equal to grid feed-in plus whatever is currently charging into the
        battery (or minus whatever it's discharging) - see THRESHOLD_BASIS_
        SURPLUS_PRE_STORAGE in const.py.
        """
        if self.current_power_w is None or self.storage_w is None:
            return None
        return self.current_power_w + self.storage_w

    @property
    def grid_charge_w(self) -> float:
        """How many watts of the battery's charging come from the grid.

        When the battery charges (storage_w > 0) *and* the grid is
        importing (current_power_w < 0), that overlap is grid power going
        into the battery - not surplus.
        """
        if self.current_power_w is None or self.storage_w is None:
            return 0.0
        charging = max(self.storage_w, 0.0)
        importing = max(-self.current_power_w, 0.0)
        return min(charging, importing)

    @property
    def pre_storage_grid_blocked(self) -> bool:
        """Whether the 'surplus before storage' basis is currently paused
        because the battery is charging from the grid.

        Import caused by our own running devices doesn't count: they are
        meant to outrank the battery, so one that pushes the house into
        import next to a battery charging at a fixed rate must not switch
        itself off again.
        """
        if self.max_grid_charge_w <= 0:
            return False
        if self.current_power_w is None or self.storage_w is None:
            return False
        own_load = sum(
            d.power_w for d in self.devices if d.active and d.mode_effective != MODE_DISABLED
        )
        importing = max(-self.current_power_w - own_load, 0.0)
        return min(max(self.storage_w, 0.0), importing) > self.max_grid_charge_w

    @property
    def excess_discharge_w(self) -> float:
        """How many watts the battery discharges beyond the allowed limit.

        Without a battery reading this is 0: the sensor is optional, and its
        failure must not switch off devices that only need the grid reading.
        """
        if self.max_discharge_w <= 0 or self.storage_w is None:
            return 0.0
        return max(-self.storage_w - self.max_discharge_w, 0.0)

    def _basis_value(self, basis: str) -> float | None:
        if basis == THRESHOLD_BASIS_PRODUCTION:
            return self.production_w
        if basis == THRESHOLD_BASIS_SURPLUS_PRE_STORAGE:
            value = self.surplus_pre_storage_w
            if value is None:
                return None
            if self.pre_storage_grid_blocked:
                # Battery is grid-charging: its charge power isn't surplus,
                # so devices on this basis must switch off, not stay on.
                return -1_000_000.0
            return value
        if self.current_power_w is None:
            return None
        # Power out of the battery is missing surplus, just like grid import.
        return self.current_power_w - self.excess_discharge_w

    async def _async_update_data(self) -> None:
        await self._evaluate()

    def _notify_and_reeval(self) -> None:
        """Push current state to listeners now, then re-evaluate in the background.

        Evaluation can call out to real switch entities, which must never
        make a button in the UI feel like it hung.
        """
        self.async_update_listeners()
        self.hass.async_create_task(self.async_request_refresh())

    # -- Device CRUD -----------------------------------------------------

    async def _async_save_state(self) -> None:
        self._last_save_at = dt_util.utcnow()
        await self._store.async_save(
            {
                "devices": [
                    {**d.to_storage(), "runtime_today_s": self._effective_runtime_today_s(d)}
                    for d in self.devices
                ],
                "settings": {
                    "auto_mode": self.auto_mode,
                    "sensor_timeout_s": self.sensor_timeout_s,
                    "max_grid_charge_w": self.max_grid_charge_w,
                    "max_discharge_w": self.max_discharge_w,
                    "cascade_stagger_s": self.cascade_stagger_s,
                    "cascade_mode": self.cascade_mode,
                    "new_design": self.new_design,
                },
            }
        )

    async def async_save_runtime(self) -> None:
        """Persist the runtime counters, e.g. right before a restart or reload."""
        await self._async_save_state()

    def _get_device(self, device_id: str) -> Device:
        for device in self.devices:
            if device.id == device_id:
                return device
        raise KeyError(device_id)

    def resolve_device_id(self, reference: str) -> str:
        """The id of the device with this id or (case-insensitive) name.

        Raises KeyError if there is none, ValueError if a name is ambiguous.
        """
        if any(d.id == reference for d in self.devices):
            return reference
        wanted = reference.strip().casefold()
        matches = [d.id for d in self.devices if d.name.strip().casefold() == wanted]
        if not matches:
            raise KeyError(reference)
        if len(matches) > 1:
            raise ValueError(reference)
        return matches[0]

    async def async_add_device(
        self,
        *,
        name: str,
        entity_id: str,
        power_w: float,
        hysteresis_w: float | None = None,
        on_delay_s: int | None = None,
        off_delay_s: int | None = None,
        threshold_basis: str | None = None,
        min_soc_percent: float | None = None,
        min_runtime_s: int | None = None,
        min_runtime_deadline: str | None = None,
        min_on_duration_s: int | None = None,
        info_entities: list[str] | None = None,
        schedules: list[dict[str, Any]] | None = None,
    ) -> Device:
        device = Device(
            id=uuid.uuid4().hex[:8],
            name=name,
            entity_id=entity_id,
            power_w=float(power_w),
            hysteresis_w=float(hysteresis_w) if hysteresis_w is not None else DEFAULT_HYSTERESIS_W,
            on_delay_s=int(on_delay_s) if on_delay_s is not None else DEFAULT_ON_DELAY_S,
            off_delay_s=int(off_delay_s) if off_delay_s is not None else DEFAULT_OFF_DELAY_S,
            threshold_basis=threshold_basis or DEFAULT_THRESHOLD_BASIS,
            min_soc_percent=max(0.0, min(100.0, float(min_soc_percent))) if min_soc_percent else 0.0,
            min_runtime_s=int(min_runtime_s) if min_runtime_s else 0,
            min_runtime_deadline=min_runtime_deadline or None,
            min_on_duration_s=int(min_on_duration_s) if min_on_duration_s else 0,
            info_entities=[str(e) for e in (info_entities or []) if e],
            schedules=[s for s in (_normalize_schedule(r) for r in (schedules or [])) if s],
        )
        self.devices.append(device)
        await self._async_save_state()
        self._notify_and_reeval()
        return device

    async def async_update_device(self, device_id: str, **fields: Any) -> Device:
        device = self._get_device(device_id)
        for key in (
            "name",
            "entity_id",
            "power_w",
            "hysteresis_w",
            "on_delay_s",
            "off_delay_s",
            "mode",
            "threshold_basis",
            "min_soc_percent",
            "min_runtime_s",
            "min_runtime_deadline",
            "min_on_duration_s",
        ):
            if key in fields and fields[key] is not None:
                setattr(device, key, fields[key])
        device.min_soc_percent = max(0.0, min(100.0, float(device.min_soc_percent)))
        if "info_entities" in fields and fields["info_entities"] is not None:
            device.info_entities = [str(e) for e in fields["info_entities"] if e]
        if "schedules" in fields and fields["schedules"] is not None:
            device.schedules = [
                s for s in (_normalize_schedule(r) for r in fields["schedules"]) if s
            ]
        if "mode" in fields and fields["mode"] is not None:
            # Avoid a stale timer instantly firing if the device returns to auto later.
            self._clear_timers(device)
            # Choosing a mode ends a running boost - for auto the same way as
            # if its time was up (see _finish_boosts).
            if device.boost_until is not None:
                device.boost_until = dt_util.utcnow() if device.mode == MODE_AUTO else None
            device.resolve_mode(dt_util.now())
        await self._async_save_state()
        self._notify_and_reeval()
        return device

    async def async_boost_device(self, device_id: str, minutes: int) -> None:
        """Force a device on for a while, then hand it back to auto mode."""
        device = self._get_device(device_id)
        device.mode = MODE_AUTO
        device.boost_until = dt_util.utcnow() + timedelta(minutes=minutes)
        self._clear_timers(device)
        device.resolve_mode(dt_util.now())
        await self._async_save_state()
        self._notify_and_reeval()

    async def async_remove_device(self, device_id: str) -> None:
        device = self._get_device(device_id)
        self.devices.remove(device)
        await self._async_save_state()
        self._notify_and_reeval()

    async def async_reorder_devices(self, device_ids: list[str]) -> None:
        by_id = {d.id: d for d in self.devices}
        if set(device_ids) != set(by_id):
            raise ValueError("device_ids must match the existing device set")
        self.devices = [by_id[i] for i in device_ids]
        await self._async_save_state()
        self._notify_and_reeval()

    async def async_set_auto_mode(self, enabled: bool) -> None:
        self.auto_mode = enabled
        await self._async_save_state()
        self._notify_and_reeval()

    async def async_set_settings(
        self,
        *,
        sensor_timeout_s: int | None = None,
        max_grid_charge_w: int | None = None,
        max_discharge_w: int | None = None,
        cascade_stagger_s: int | None = None,
        cascade_mode: str | None = None,
        new_design: bool | None = None,
    ) -> None:
        if sensor_timeout_s is not None:
            self.sensor_timeout_s = max(int(sensor_timeout_s), 0)
        if max_grid_charge_w is not None:
            self.max_grid_charge_w = max(int(max_grid_charge_w), 0)
        if max_discharge_w is not None:
            self.max_discharge_w = max(int(max_discharge_w), 0)
        if cascade_stagger_s is not None:
            # At least 1s - a gap of 0 would switch every expired device in
            # the same instant, defeating the point of staggering at all.
            self.cascade_stagger_s = max(int(cascade_stagger_s), 1)
        if cascade_mode is not None and cascade_mode in CASCADE_MODES:
            self.cascade_mode = cascade_mode
        if new_design is not None:
            self.new_design = new_design
        await self._async_save_state()
        self._notify_and_reeval()

    # -- Cascade evaluation ------------------------------------------------

    def _refresh_last_seen(self, now: datetime) -> None:
        """Advance the "last good value" timestamps from the current states.

        PV production, battery power and SoC can legitimately sit at the
        same value for hours (0 W all night, 100 %), and some integrations
        don't write anything to Home Assistant while a value is unchanged.
        For those a valid current state therefore counts as alive.

        Grid power practically never stands still, so there the time the
        value was last *reported* counts (unchanged reports included).
        That also catches a sensor frozen on an old, still valid value.
        """
        grid = self.hass.states.get(self.grid_power_entity)
        if _parse_number(grid) is not None and (
            self._power_last_seen is None or grid.last_reported > self._power_last_seen
        ):
            self._power_last_seen = grid.last_reported
        if self.pv_production_entity and self.production_w is not None:
            self._production_last_seen = now
        if self.storage_power_entity and self.storage_w is not None:
            self._storage_last_seen = now
        if self.storage_soc_entity and self.storage_soc is not None:
            self._storage_soc_last_seen = now

    def _stale_sensors(self, now: datetime) -> list[str]:
        """The configured sensors that have gone stale.

        Covers the grid sensor plus, if set up, the PV production and
        battery sensors - a device relying on either of those for its
        threshold is just as blind to a dead one as the cascade normally
        is to a dead grid sensor.
        """
        if self.sensor_timeout_s <= 0:
            return []
        self._refresh_last_seen(now)
        last_seen = [
            (self.grid_power_entity, self._power_last_seen),
            (self.pv_production_entity, self._production_last_seen),
            (self.storage_power_entity, self._storage_last_seen),
            (self.storage_soc_entity, self._storage_soc_last_seen),
        ]
        return [
            entity_id
            for entity_id, seen in last_seen
            if entity_id
            and (seen is None or (now - seen).total_seconds() >= self.sensor_timeout_s)
        ]

    def _update_faults(self, now: datetime, stale: list[str]) -> None:
        """Collect what needs the user's attention, for the fault entity."""
        current: dict[str, str] = {
            entity_id: f"Sensor meldet nichts Neues: {entity_id}" for entity_id in stale
        }
        for entity_id, value in (
            (self.grid_power_entity, self.current_power_w),
            (self.pv_production_entity, self.production_w),
            (self.storage_power_entity, self.storage_w),
            (self.storage_soc_entity, self.storage_soc),
        ):
            if entity_id and value is None:
                current[entity_id] = f"Sensor ohne Messwert: {entity_id}"
        for device in self.devices:
            if device.switch_unreachable and device.mode_effective != MODE_DISABLED:
                current[device.id] = (
                    f"Schalter nicht erreichbar: {device.name} ({device.entity_id})"
                )
        self._fault_since = {key: self._fault_since.get(key, now) for key in current}
        self.faults = [
            text
            for key, text in current.items()
            # A stale sensor has already used up its own timeout.
            if key in stale or (now - self._fault_since[key]).total_seconds() >= FAULT_DELAY_S
        ]

    def _reading_covers_last_switch_on(self, basis: str, now: datetime) -> bool:
        """Whether the readings behind `basis` are newer than the last switch-on.

        Until then they still show the surplus the last device has already
        claimed, and the next one would be switched on against it too. Raw
        production doesn't depend on our own load. After
        FRESH_READING_MAX_WAIT_S we go ahead anyway: some sensors write
        nothing while their value is unchanged.
        """
        if basis == THRESHOLD_BASIS_PRODUCTION or self._last_turn_on_at is None:
            return True
        if (now - self._last_turn_on_at).total_seconds() >= FRESH_READING_MAX_WAIT_S:
            return True
        entity_ids = [self.grid_power_entity]
        if basis == THRESHOLD_BASIS_SURPLUS_PRE_STORAGE and self.storage_power_entity:
            entity_ids.append(self.storage_power_entity)
        return all(
            (state := self.hass.states.get(entity_id)) is not None
            and state.last_reported > self._last_turn_on_at
            for entity_id in entity_ids
        )

    async def _run_stale_sensor_shutdown(self, now: datetime) -> None:
        """Safety fallback for a stuck/dead power sensor.

        We can no longer trust it to drive the cascade, so every switch
        (except ones set to "Regelung aus") gets shut down regardless of
        mode, one every cascade_stagger_s so they don't all drop at once.
        An unreachable switch is passed over (and retried once it's back)
        so it can't keep the others running.
        """
        candidates = [
            d
            for d in reversed(self.devices)
            if d.mode_effective != MODE_DISABLED and d.active and not d.switch_unreachable
        ]
        if not candidates:
            return
        if (
            self._last_cascade_off_at is not None
            and (now - self._last_cascade_off_at).total_seconds() < self.cascade_stagger_s
        ):
            return
        _LOGGER.warning(
            "Optimum Watt: a configured power sensor is stale for %ss, switching %s off as a safety fallback",
            self.sensor_timeout_s,
            candidates[0].entity_id,
        )
        if await self._turn_off(candidates[0]):
            self._last_cascade_off_at = now

    async def _evaluate(self) -> None:
        now = dt_util.utcnow()
        now_local = dt_util.now()
        self._last_evaluate_at = now

        self._sync_active_from_states()

        for device in self.devices:
            device.resolve_mode(now_local)
            device.wait_reason = None
            self._roll_over_runtime(device, now_local)
            if device.mode_effective != MODE_AUTO:
                # A timer kept from before e.g. a schedule window would fire
                # the moment the device returns to auto.
                self._clear_timers(device)

        stale_sensors = self._stale_sensors(now)
        self._update_faults(now, stale_sensors)

        await self._finish_boosts(now)

        if (
            self._last_save_at is None
            or (now - self._last_save_at).total_seconds() >= RUNTIME_SAVE_INTERVAL_S
        ) and any(d.active for d in self.devices):
            await self._async_save_state()

        if stale_sensors:
            for device in self.devices:
                self._clear_timers(device)
            await self._run_stale_sensor_shutdown(now)
            return

        for device in self.devices:
            await self._sync_manual_mode(device)

        if not self.auto_mode:
            for device in self.devices:
                self._clear_timers(device)
                device.catchup_active = False
                if device.mode_effective == MODE_AUTO and not device.active:
                    device.wait_reason = {"code": "auto_off"}
            return

        for device in self.devices:
            await self._evaluate_min_runtime(device, now_local)

        # Turn ON: every inactive device in auto mode that currently fits
        # its own threshold basis gets its own on-delay timer. In
        # cascade_mode "parallel" (default) each device is evaluated purely
        # on its own, independent of what any other device is doing, so any
        # number of them can count down at once. In "sequential" mode a
        # device's timer only starts once the higher-priority devices ahead
        # of it in the list - the ones that would claim their share of a
        # shared pool first - are themselves already accounted for
        # (`reserved_w`), so at most as many timers run at once as the
        # surplus currently covers. Either way, the actual switch-on
        # actions are still spaced at least cascade_stagger_s apart below,
        # one device per tick where that gap has elapsed, in priority
        # (list) order - never two at once. That gap gives the
        # grid/production sensor time to report the previous switch-on's
        # real draw before the next device is even considered again: if
        # that reduces the remaining surplus below what a lower-priority
        # device still waiting needs, its `met` flips false next tick and
        # its timer resets via the debounce grace below, so it never fires
        # off a stale reading. A device that no longer fits has its timer
        # cleared here too, which also prevents the stale-timer bug where a
        # device that once briefly qualified kept counting down in the
        # background and fired instantly (stuck "0s") once it qualified
        # again. A running timer survives a brief dip below threshold via
        # _debounced_still_qualifies (see there) so a single noisy reading
        # can't wipe out an almost-complete wait. A missing reading or an
        # unreachable switch counts as "not met" the same way, so neither
        # can hold up the devices behind it or leave an old timer running.
        sequential_on = self.cascade_mode != CASCADE_MODE_PARALLEL
        reserved_w = 0.0
        for d in self.devices:
            if d.mode_effective != MODE_AUTO or d.active:
                continue
            basis_value = self._basis_value(d.threshold_basis)
            met = False
            if basis_value is None:
                d.wait_reason = {"code": "no_reading"}
            elif not d.switch_unreachable:
                available = (
                    basis_value
                    if not sequential_on or d.threshold_basis == THRESHOLD_BASIS_PRODUCTION
                    else basis_value - reserved_w
                )
                met = available >= d.on_threshold_w
                if not met:
                    d.wait_reason = (
                        {"code": "grid_charging"}
                        if d.threshold_basis == THRESHOLD_BASIS_SURPLUS_PRE_STORAGE
                        and self.pre_storage_grid_blocked
                        else {
                            "code": "power",
                            "missing_w": math.ceil(d.on_threshold_w - available),
                        }
                    )
            if met and d.min_soc_percent > 0:
                # Extra gate: normally won't switch on until the battery
                # itself is charged enough - but only actually applies while
                # this device would be competing with the battery for power
                # (i.e. it only qualifies via the surplus_pre_storage boost).
                # If the grid is already exporting enough on its own (e.g.
                # production exceeds the battery's max charge rate, so some
                # is spilling to the grid regardless of SoC), the device
                # isn't taking anything away from charging and the gate is
                # waived. Fails closed - no SoC reading, no switch-on.
                grid_alone = self.current_power_w
                grid_covers_it = (
                    grid_alone is not None
                    and grid_alone - (reserved_w if sequential_on else 0) >= d.on_threshold_w
                )
                if not grid_covers_it:
                    met = self.storage_soc is not None and self.storage_soc >= d.min_soc_percent
                    if not met:
                        d.wait_reason = {
                            "code": "soc",
                            "soc": self.storage_soc,
                            "required": d.min_soc_percent,
                        }
            d.surplus_met = met
            qualifies, d.insufficient_since = self._debounced_still_qualifies(
                now, met, d.surplus_since, d.insufficient_since
            )
            if not qualifies:
                d.surplus_since = None
                continue
            if sequential_on and not d.switch_unreachable:
                reserved_w += d.power_w
            if d.surplus_since is None:
                d.surplus_since = now
            elif met and now - d.surplus_since >= timedelta(seconds=d.on_delay_s):
                if (
                    self._last_cascade_on_at is not None
                    and (now - self._last_cascade_on_at).total_seconds() < self.cascade_stagger_s
                ):
                    d.wait_reason = {"code": "stagger"}
                elif not self._reading_covers_last_switch_on(d.threshold_basis, now):
                    d.wait_reason = {"code": "new_reading"}
                elif await self._turn_on(d, now):
                    self._last_cascade_on_at = now

        # Turn OFF: every active device in auto mode mirrors the ON cascade
        # above - whether its own threshold basis still covers it if it
        # were off (own power added back, see below) gets checked. In
        # cascade_mode "parallel" (default) that check is purely per
        # device, so several can count their own off-delay down at once. In
        # "sequential" mode it additionally credits the power of
        # lower-priority devices already queued to turn off ahead of it
        # (`freed_w`), the classic LIFO behaviour where a device only gets
        # a timer once it would still be short even after those are gone.
        # Either way, the actual switch-off actions happen one at a time,
        # in reverse priority order (LIFO - the lowest-priority, last-in-
        # list device first), spaced at least cascade_stagger_s apart
        # below: once the lowest-priority expired device actually switches
        # off, the next tick's fresh sensor reading may already cover a
        # higher-priority one that was also counting down, clearing its
        # timer before its turn comes. A device that's forced on for its
        # daily minimum runtime, or hasn't yet run its minimum time per
        # activation, has its timer cleared here too. A running timer
        # survives a brief spike back above threshold the same way the ON
        # cascade does - e.g. a battery or storage system regulating and
        # briefly overshooting into positive surplus shouldn't cancel an
        # almost-complete off-delay wait.
        sequential_off = self.cascade_mode != CASCADE_MODE_PARALLEL
        freed_w = 0.0
        for d in reversed(self.devices):
            if d.mode_effective != MODE_AUTO or not d.active:
                continue
            if d.catchup_active or not self._min_on_duration_satisfied(d, now):
                d.deficit_since = None
                d.recovered_since = None
                d.deficit_met = False
                continue
            basis_value = self._basis_value(d.threshold_basis)
            # A running device's own draw is already subtracted from the
            # shared pool (grid feed-in etc.), so add it back: the question
            # is whether the device would still be covered if it were off.
            # Without it, a running device turned off whenever the reading
            # stayed below its own threshold, and came back on right after.
            met = False
            if basis_value is not None:
                available = (
                    basis_value
                    if d.threshold_basis == THRESHOLD_BASIS_PRODUCTION
                    else basis_value + (freed_w if sequential_off else 0) + d.power_w
                )
                met = available < d.off_threshold_w
            d.deficit_met = met
            qualifies, d.recovered_since = self._debounced_still_qualifies(
                now, met, d.deficit_since, d.recovered_since
            )
            if not qualifies:
                d.deficit_since = None
                continue
            if sequential_off and not d.switch_unreachable:
                freed_w += d.power_w
            if d.deficit_since is None:
                d.deficit_since = now
            elif (
                met
                and not d.switch_unreachable
                and now - d.deficit_since >= timedelta(seconds=d.off_delay_s)
            ) and (
                self._last_cascade_off_at is None
                or (now - self._last_cascade_off_at).total_seconds() >= self.cascade_stagger_s
            ):
                if await self._turn_off(d):
                    self._last_cascade_off_at = now

    def _sync_active_from_states(self) -> None:
        """Reconcile our tracked state with the real switch (restart, manual toggle)."""
        now = dt_util.utcnow()
        for device in self.devices:
            live_state = self.hass.states.get(device.entity_id)
            if live_state is None or live_state.state not in ("on", "off"):
                # Can't read the relay this tick - flag it, but keep our last
                # known active state so the card doesn't flicker.
                device.switch_unreachable = True
                continue
            # We can see the relay again - clear any stale unreachable flag,
            # even for devices we're currently just holding (never re-call
            # _call_switch for), which is how the flag used to get stuck on.
            device.switch_unreachable = False
            was_active = device.active
            device.active = live_state.state == "on"
            if device.active != was_active:
                # Flipped outside our own _turn_on/_turn_off (physical button,
                # boiler thermostat, another automation): any running timer
                # belongs to the old state and would otherwise be shown -
                # and counted down - forever, e.g. an off-delay left over on
                # a device that is already off.
                self._clear_timers(device)
            if device.active and device.last_on_at is None:
                # Restored from a restart, or turned on outside our own _turn_on.
                device.last_on_at = now
                device.activated_at = now
            if was_active and not device.active:
                # Turned off externally (physical button, another automation) -
                # still credit the runtime it accumulated before we noticed.
                if device.last_on_at is not None:
                    device.runtime_today_s += max((now - device.last_on_at).total_seconds(), 0)
                device.last_on_at = None
                device.activated_at = None
                device.catchup_active = False

    async def _finish_boosts(self, now: datetime) -> None:
        """Wrap up every "on for X hours" whose time is up.

        With the cascade running, the device simply goes on in auto mode:
        it stays on if the surplus covers it, or else runs into its
        off-delay. With automatic mode off nobody would ever switch it off
        again, so that has to happen here - retried while the switch is
        unreachable.
        """
        changed = False
        for device in self.devices:
            if device.boost_until is None or device.boost_active(now):
                continue
            if not self.auto_mode and device.mode_effective == MODE_AUTO:
                if device.switch_unreachable:
                    continue
                if device.active and not await self._turn_off(device):
                    continue
            device.boost_until = None
            changed = True
        if changed:
            await self._async_save_state()

    async def _sync_manual_mode(self, device: Device) -> None:
        """Force the relay to match a manual / scheduled override, independent of surplus."""
        if device.mode_effective == MODE_ON and not device.active:
            await self._turn_on(device, dt_util.utcnow())
        elif device.mode_effective == MODE_OFF and device.active:
            await self._turn_off(device)

    def _roll_over_runtime(self, device: Device, now_local: datetime) -> None:
        """Reset the daily runtime counter at the start of a new local day."""
        today_str = now_local.date().isoformat()
        if device.runtime_date != today_str:
            device.runtime_date = today_str
            device.runtime_today_s = 0.0
            if device.active:
                # Don't credit yesterday's running time to the new day.
                device.last_on_at = dt_util.utcnow()

    def _effective_runtime_today_s(self, device: Device) -> float:
        """Today's accumulated runtime, including the currently running session."""
        live_session = 0.0
        if device.active and device.last_on_at is not None:
            live_session = max((dt_util.utcnow() - device.last_on_at).total_seconds(), 0)
        return device.runtime_today_s + live_session

    @staticmethod
    def _min_on_duration_satisfied(device: Device, now: datetime) -> bool:
        """Whether the device has been on long enough to be allowed off again."""
        if device.min_on_duration_s <= 0 or device.activated_at is None:
            return True
        return (now - device.activated_at).total_seconds() >= device.min_on_duration_s

    @staticmethod
    def _debounced_still_qualifies(
        now: datetime, met: bool, timer_since: datetime | None, break_since: datetime | None
    ) -> tuple[bool, datetime | None]:
        """Whether a device with a running on/off-delay timer still qualifies.

        A running timer (`timer_since` set) survives a brief interruption of
        `met` - e.g. a battery/storage regulation blip briefly pushing the
        surplus reading the wrong way - instead of being wiped by a single
        bad reading. Only once the interruption has lasted at least
        RESET_GRACE_S does it count as a real, sustained change and the
        timer actually gets cleared. Returns (still_qualifies, updated
        break_since) - the caller is expected to store break_since back
        onto the device.
        """
        if met:
            return True, None
        if timer_since is None:
            return False, None
        if break_since is None:
            break_since = now
        if (now - break_since).total_seconds() >= RESET_GRACE_S:
            return False, None
        return True, break_since

    @staticmethod
    def _deadline_today(deadline_str: str, now_local: datetime) -> datetime | None:
        try:
            hour_str, minute_str = deadline_str.split(":", 1)
            hour, minute = int(hour_str), int(minute_str)
        except (ValueError, AttributeError):
            return None
        if not (0 <= hour <= 23 and 0 <= minute <= 59):
            return None
        return now_local.replace(hour=hour, minute=minute, second=0, microsecond=0)

    async def _evaluate_min_runtime(self, device: Device, now_local: datetime) -> None:
        """Force a device on if it's running out of time to meet its daily minimum."""
        if (
            device.mode_effective != MODE_AUTO
            or device.min_runtime_s <= 0
            or not device.min_runtime_deadline
        ):
            device.catchup_active = False
            return

        deadline_dt = self._deadline_today(device.min_runtime_deadline, now_local)
        if deadline_dt is None or now_local >= deadline_dt:
            device.catchup_active = False
            return

        remaining_needed = device.min_runtime_s - self._effective_runtime_today_s(device)
        if remaining_needed <= 0:
            device.catchup_active = False
            return

        time_left = (deadline_dt - now_local).total_seconds()
        if time_left <= remaining_needed:
            device.catchup_active = True
            if not device.active:
                _LOGGER.debug(
                    "Optimum Watt: forcing %s ON to meet daily minimum runtime before %s",
                    device.entity_id,
                    device.min_runtime_deadline,
                )
                await self._turn_on(device, dt_util.utcnow())
        else:
            device.catchup_active = False

    async def _call_switch(self, device: Device, action: str) -> bool:
        """Turn a device's entity on/off via homeassistant.turn_on/turn_off.

        The generic ``homeassistant`` domain dispatches to the entity's own
        platform, so this works for a ``switch``, an ``input_boolean``, a
        ``light``, a ``fan`` - anything toggleable - not just ``switch.*``.

        The call is fired **non-blocking**: it returns the moment HA has
        queued the service, never waiting on the device to actually
        respond. A slow or wedged relay (a Shelly mid-reboot, say) used to
        be able to hang a blocking call indefinitely - not even
        ``asyncio.timeout`` reliably broke it - which stalled the whole
        cascade for every device, silently, with no error logged. The next
        tick's `_sync_active_from_states` reconciles what really happened.

        Returns False if the entity is missing or unavailable (nothing to
        talk to) so the caller leaves its state untouched and retries.
        """
        _LOGGER.debug("Optimum Watt: %s %s", action, device.entity_id)
        state = self.hass.states.get(device.entity_id)
        if state is None or state.state in ("unavailable", "unknown"):
            _LOGGER.warning(
                "Optimum Watt: %s is %s, cannot %s",
                device.entity_id,
                "missing" if state is None else state.state,
                action,
            )
            device.switch_unreachable = True
            return False
        device.switch_unreachable = False
        try:
            await self.hass.services.async_call(
                "homeassistant", action, {"entity_id": device.entity_id}, blocking=False
            )
        except Exception as err:  # noqa: BLE001 - HA raises several types here
            _LOGGER.warning(
                "Optimum Watt: could not %s %s: %s", action, device.entity_id, err
            )
            device.switch_unreachable = True
            return False
        return True

    async def _turn_on(self, device: Device, now: datetime) -> bool:
        """Switch a device on. Returns whether the command could be sent."""
        if not await self._call_switch(device, "turn_on"):
            return False
        device.active = True
        self._clear_timers(device)
        device.last_on_at = now
        device.activated_at = now
        self._last_turn_on_at = now
        return True

    @staticmethod
    def _clear_timers(device: Device) -> None:
        """Drop every running on/off-delay timer of a device."""
        device.surplus_since = None
        device.deficit_since = None
        device.insufficient_since = None
        device.recovered_since = None
        device.surplus_met = False
        device.deficit_met = False

    async def _turn_off(self, device: Device) -> bool:
        """Switch a device off. Returns whether the command could be sent."""
        if not await self._call_switch(device, "turn_off"):
            return False
        now = dt_util.utcnow()
        if device.last_on_at is not None:
            device.runtime_today_s += max((now - device.last_on_at).total_seconds(), 0)
        device.active = False
        device.last_on_at = None
        device.activated_at = None
        self._clear_timers(device)
        device.catchup_active = False
        return True

    def device_seconds_remaining(self, device: Device) -> int | None:
        """Seconds left until this device's pending on/off action fires.

        Only shown while the underlying condition is actually met right
        now - a timer kept alive through a brief reading blip (see
        _debounced_still_qualifies) isn't about to fire, so it shouldn't
        display a misleading "switches in 0s" countdown while power very
        much doesn't support it.
        """
        now = dt_util.utcnow()
        if not device.active and device.surplus_since is not None and device.surplus_met:
            remaining = device.on_delay_s - (now - device.surplus_since).total_seconds()
            return max(int(remaining), 0)
        if device.active and device.deficit_since is not None and device.deficit_met:
            remaining = device.off_delay_s - (now - device.deficit_since).total_seconds()
            return max(int(remaining), 0)
        return None

    def _info_readings(self, device: Device) -> list[dict[str, Any]]:
        """Resolve a device's info entities to current display values."""
        readings: list[dict[str, Any]] = []
        for entity_id in device.info_entities:
            state = self.hass.states.get(entity_id)
            if state is None:
                readings.append(
                    {"entity_id": entity_id, "name": entity_id, "state": None, "unit": None}
                )
                continue
            readings.append(
                {
                    "entity_id": entity_id,
                    "name": state.attributes.get("friendly_name") or entity_id,
                    "state": state.state,
                    "unit": state.attributes.get("unit_of_measurement"),
                }
            )
        return readings

    @property
    def regulated_device_count(self) -> int:
        """How many devices are under active cascade control (mode auto).

        Deliberately not a count of devices currently drawing power: a
        device that is off because there isn't enough surplus right now is
        still being regulated, while a "Regelung aus" device never is.
        """
        return sum(1 for d in self.devices if d.mode == MODE_AUTO)

    def state_dict(self) -> dict[str, Any]:
        """Full serialized state, used by the websocket API and card."""
        return {
            "auto_mode": self.auto_mode,
            "version": self.version,
            "build": self.build,
            "evaluate_age_s": (
                round((dt_util.utcnow() - self._last_evaluate_at).total_seconds(), 1)
                if self._last_evaluate_at is not None
                else None
            ),
            "surplus_w": self.current_power_w,
            "production_w": self.production_w,
            "storage_w": self.storage_w,
            "surplus_pre_storage_w": self.surplus_pre_storage_w,
            "storage_soc": self.storage_soc,
            "has_pv_production_entity": bool(self.pv_production_entity),
            "has_storage_entity": bool(self.storage_power_entity),
            "has_storage_soc_entity": bool(self.storage_soc_entity),
            "regulated_count": self.regulated_device_count,
            "sensor_timeout_s": self.sensor_timeout_s,
            "sensor_stale": bool(self._stale_sensors(dt_util.utcnow())),
            "max_grid_charge_w": self.max_grid_charge_w,
            "max_discharge_w": self.max_discharge_w,
            "cascade_stagger_s": self.cascade_stagger_s,
            "cascade_mode": self.cascade_mode,
            "new_design": self.new_design,
            "grid_charge_w": self.grid_charge_w,
            "pre_storage_grid_blocked": self.pre_storage_grid_blocked,
            "devices": [
                d.to_dict(
                    self.device_seconds_remaining(d),
                    self._effective_runtime_today_s(d),
                    self._info_readings(d),
                )
                for d in self.devices
            ],
        }
