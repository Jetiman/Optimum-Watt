"""Cascade logic: order, timers, unreachable switches, sensor problems."""
from __future__ import annotations

from datetime import timedelta

import homeassistant.util.dt as dt_util
import pytest

from custom_components.optimum_watt.coordinator import OptimumWattCoordinator

from .conftest import make_device

BOTH_MODES = pytest.mark.parametrize("cascade_mode", ["parallel", "sequential"])


@BOTH_MODES
async def test_switches_in_priority_order(rig, cascade_mode):
    rig.switches(a="off", b="off")
    c = await rig.start([make_device("a"), make_device("b", 200)], 1000)
    c.cascade_mode = cascade_mode
    await rig.run(120)
    assert rig.calls == [("a", "turn_on"), ("b", "turn_on")]
    rig.calls.clear()
    rig.grid(-3000)
    await rig.run(120)
    assert rig.calls == [("b", "turn_off"), ("a", "turn_off")]


@BOTH_MODES
async def test_unreachable_device_does_not_block_switch_on(rig, cascade_mode):
    rig.switches(a="unavailable", b="off")
    c = await rig.start([make_device("a"), make_device("b")], 800)
    c.cascade_mode = cascade_mode
    await rig.run(120)
    assert rig.calls == [("b", "turn_on")]


@BOTH_MODES
async def test_unreachable_device_does_not_block_switch_off(rig, cascade_mode):
    rig.switches(a="on", b="on")
    c = await rig.start([make_device("a"), make_device("b")], 0)
    c.cascade_mode = cascade_mode
    await rig.run(10)
    rig.switches(b="unavailable")
    # Sequential mode would otherwise wait for b's 500 W to become free.
    rig.grid(-300)
    await rig.run(120)
    assert rig.calls == [("a", "turn_off")]


async def test_unreachable_device_does_not_block_safety_shutdown(rig):
    rig.switches(a="on", b="on")
    c = await rig.start([make_device("a"), make_device("b")], 0)
    c.sensor_timeout_s = 60
    await rig.run(10)
    rig.switches(b="unavailable")
    rig.grid("unavailable")
    await rig.run(120)
    assert rig.calls == [("a", "turn_off")]
    rig.switches(b="on")
    await rig.run(20)
    assert rig.calls[-1] == ("b", "turn_off")


async def test_timer_restarts_after_auto_mode_was_off(rig):
    rig.switches(a="off")
    c = await rig.start([make_device("a")], 1000)
    await rig.run(30)
    c.auto_mode = False
    await rig.run(300)
    assert c.device_seconds_remaining(c.devices[0]) is None
    c.auto_mode = True
    assert await rig.run_until_call(300) == 60


async def test_timer_restarts_after_schedule_window(rig):
    rig.switches(a="off")
    start = dt_util.now()

    def at(minutes: int) -> str:
        return (start + timedelta(minutes=minutes)).strftime("%H:%M")

    window = {"id": "x", "start": at(2), "end": at(30), "days": list(range(7)), "action": "off"}
    await rig.start([make_device("a", on_delay_s=300, schedules=[window])], 1000)
    assert await rig.run_until_call(3600) == 30 * 60 + 300


async def test_timer_restarts_after_sensor_outage(rig):
    rig.switches(a="off")
    c = await rig.start([make_device("a")], 1000)
    await rig.run(30)
    rig.grid("unavailable")
    c._update_power_from_state(rig.hass.states.get("sensor.grid"))
    await rig.run(300)
    rig.grid(1000)
    c._update_power_from_state(rig.hass.states.get("sensor.grid"))
    assert await rig.run_until_call(300) == 60


async def test_timer_survives_short_sensor_blip(rig):
    rig.switches(a="off")
    c = await rig.start([make_device("a")], 1000)
    await rig.run(30)
    c._update_power_from_state(None)
    await rig.run(10)
    c._update_power_from_state(rig.hass.states.get("sensor.grid"))
    assert await rig.run_until_call(300) == 20


async def test_min_on_duration_is_not_restarted_at_midnight(rig):
    rig.freezer.move_to(dt_util.start_of_local_day() + timedelta(hours=23, minutes=30))
    rig.switches(a="on")
    await rig.start([make_device("a", min_on_duration_s=3600)], -2000)
    assert await rig.run_until_call(3 * 3600) == 3600 + 60


async def test_runtime_survives_restart(rig):
    rig.switches(a="on")
    c = await rig.start([], 1000)
    await c.async_add_device(name="a", entity_id="switch.a", power_w=500)
    await rig.run(3600)
    # No orderly shutdown: only the periodic save counts.
    restarted = OptimumWattCoordinator(rig.hass, rig.entry)
    await restarted.async_setup()
    assert restarted.devices[0].runtime_today_s >= 3600 - 310


async def test_frozen_grid_sensor_triggers_safety_shutdown(rig):
    rig.switches(a="on")
    c = await rig.start([make_device("a")], 1000)
    c.sensor_timeout_s = 300
    await rig.run(600)
    assert rig.calls == []
    rig.reporting = False
    assert 290 <= await rig.run_until_call(600) <= 310


async def test_unchanged_soc_does_not_trigger_safety_shutdown(rig):
    rig.hass.states.async_set("sensor.soc", "100")
    rig.switches(a="on")
    c = await rig.start([make_device("a")], 1000, storage_soc_entity="sensor.soc")
    c.sensor_timeout_s = 300
    rig.reporting = False
    for _ in range(120):
        rig.grid(1000)
        await rig.run(10)
    assert rig.calls == []


async def test_waits_for_new_reading_before_next_switch_on(rig):
    rig.switches(a="off", b="off")
    await rig.start([make_device("a"), make_device("b")], 600)
    rig.reporting = False
    await rig.run(120)
    assert rig.calls == [("a", "turn_on")]
    rig.grid(600)
    await rig.run(20)
    assert rig.calls == [("a", "turn_on"), ("b", "turn_on")]


async def test_silent_sensor_does_not_block_next_switch_on_forever(rig):
    rig.switches(a="off", b="off")
    await rig.start([make_device("a"), make_device("b")], 5000)
    rig.reporting = False
    await rig.run(60 + 120 + 20)
    assert rig.calls == [("a", "turn_on"), ("b", "turn_on")]


async def test_own_load_is_not_mistaken_for_grid_charging(rig):
    # 3000 W PV, battery charging at a fixed 3000 W: our 500 W are imported.
    rig.hass.states.async_set("sensor.battery", "3000")
    rig.switches(a="on")
    c = await rig.start(
        [make_device("a", threshold_basis="surplus_pre_storage")],
        -500,
        storage_power_entity="sensor.battery",
    )
    await rig.run(300)
    assert rig.calls == []
    assert not c.pre_storage_grid_blocked


async def test_real_grid_charging_still_switches_off(rig):
    rig.hass.states.async_set("sensor.battery", "3000")
    rig.switches(a="on")
    await rig.start(
        [make_device("a", threshold_basis="surplus_pre_storage")],
        -3500,
        storage_power_entity="sensor.battery",
    )
    await rig.run(120)
    assert rig.calls == [("a", "turn_off")]


def _reason(coordinator, index=0):
    return coordinator.devices[index].wait_reason


async def test_wait_reason_missing_power(rig):
    rig.switches(a="off", b="off")
    c = await rig.start([make_device("a"), make_device("b", 300)], 99.5)
    await rig.run(10)
    assert _reason(c) == {"code": "power", "missing_w": 401}
    rig.grid(600)
    c._update_power_from_state(rig.hass.states.get("sensor.grid"))
    await rig.run(10)
    assert _reason(c) is None  # just counting down
    c.cascade_mode = "sequential"
    await rig.run(10)
    assert _reason(c, 1) == {"code": "power", "missing_w": 200}


async def test_wait_reason_soc_and_grid_charging(rig):
    rig.hass.states.async_set("sensor.battery", "3000")
    rig.hass.states.async_set("sensor.soc", "62")
    rig.switches(a="off")
    c = await rig.start(
        [make_device("a", threshold_basis="surplus_pre_storage", min_soc_percent=80)],
        0,
        storage_power_entity="sensor.battery",
        storage_soc_entity="sensor.soc",
    )
    await rig.run(10)
    assert _reason(c) == {"code": "soc", "soc": 62.0, "required": 80}
    c.current_power_w = -2000
    await rig.run(10)
    assert _reason(c) == {"code": "grid_charging"}


async def test_wait_reason_after_delay_and_when_it_does_not_apply(rig):
    rig.switches(a="off", b="off", c="off")
    c = await rig.start([make_device("a"), make_device("b"), make_device("c", mode="off")], 5000)
    rig.reporting = False
    await rig.run(70)
    assert _reason(c, 0) is None
    assert _reason(c, 1) == {"code": "stagger"}
    await rig.run(10)
    assert _reason(c, 1) == {"code": "new_reading"}
    assert _reason(c, 2) is None
    c.current_power_w = None
    await rig.run(10)
    assert _reason(c, 1) == {"code": "no_reading"}
    c.auto_mode = False
    await rig.run(10)
    assert [_reason(c, i) for i in range(3)] == [None, {"code": "auto_off"}, None]


async def _boost(rig, coordinator, minutes):
    await coordinator.async_boost_device("a", minutes)
    await rig.run(10)
    assert rig.calls == [("a", "turn_on")]
    assert coordinator.devices[0].status_text() == "boost"
    rig.calls.clear()


async def test_boost_returns_to_auto_and_switches_off_without_surplus(rig):
    rig.switches(a="off")
    c = await rig.start([make_device("a")], -800)
    await _boost(rig, c, 60)
    # The full hour plus the normal off-delay of 60 s.
    assert await rig.run_until_call(7200) == 3600 - 10 + 60
    assert rig.calls == [("a", "turn_off")]
    assert c.devices[0].boost_until is None


async def test_boost_keeps_running_afterwards_with_surplus(rig):
    rig.switches(a="off")
    c = await rig.start([make_device("a")], 100)
    await _boost(rig, c, 30)
    await rig.run(3600)
    assert rig.calls == []
    assert c.devices[0].status_text() == "auto_on"


async def test_boost_overrides_schedule(rig):
    rig.switches(a="off")
    window = {"id": "x", "start": "00:00", "end": "23:59", "days": list(range(7)), "action": "off"}
    c = await rig.start([make_device("a", schedules=[window])], 0)
    await _boost(rig, c, 30)
    assert await rig.run_until_call(3600) == 1800 - 10


async def test_boost_switches_off_when_auto_mode_is_off(rig):
    rig.switches(a="off")
    c = await rig.start([make_device("a")], 5000)
    c.auto_mode = False
    await _boost(rig, c, 30)
    await rig.run(1700)
    rig.switches(a="unavailable")
    await rig.run(600)
    assert rig.calls == []
    rig.switches(a="on")
    await rig.run(10)
    assert rig.calls == [("a", "turn_off")]


@pytest.mark.parametrize("mode", ["auto", "off"])
async def test_choosing_a_mode_ends_the_boost(rig, mode):
    rig.switches(a="off")
    c = await rig.start([make_device("a")], 0)
    c.auto_mode = False
    await _boost(rig, c, 30)
    await c.async_update_device("a", mode=mode)
    await rig.run(10)
    assert rig.calls == [("a", "turn_off")]
    assert c.devices[0].boost_until is None


async def test_boost_survives_restart(rig):
    rig.switches(a="off")
    c = await rig.start([make_device("a")], 0)
    await _boost(rig, c, 30)
    restarted = OptimumWattCoordinator(rig.hass, rig.entry)
    await restarted.async_setup()
    assert restarted.devices[0].boost_until == c.devices[0].boost_until


async def _set_grid(rig, value, unit=None):
    rig.hass.states.async_set("sensor.grid", value, {"unit_of_measurement": unit} if unit else {})
    await rig.hass.async_block_till_done()


@pytest.mark.parametrize(
    ("value", "unit", "watts"),
    [("3.2", "kW", 3200), ("-0.5", "kW", -500), ("750", "W", 750), ("750", None, 750)],
)
async def test_power_units_are_converted(rig, value, unit, watts):
    c = await rig.start([], 0)
    await _set_grid(rig, value, unit)
    assert c.current_power_w == pytest.approx(watts)


async def test_faults_are_reported_after_a_delay(rig):
    rig.switches(a="off", b="off", c="unavailable")
    c = await rig.start(
        [make_device("a"), make_device("b"), make_device("c", mode="disabled")], 0
    )
    rig.switches(a="unavailable")
    await rig.run(120)
    assert c.faults == []
    await rig.run(10)
    assert c.faults == ["Schalter nicht erreichbar: a (switch.a)"]
    rig.switches(a="off")
    await _set_grid(rig, "unavailable")
    await rig.run(130)
    assert c.faults == ["Sensor ohne Messwert: sensor.grid"]
    await _set_grid(rig, "0")
    await rig.run(10)
    assert c.faults == []


async def test_frozen_sensor_is_a_fault(rig):
    c = await rig.start([], 0)
    c.sensor_timeout_s = 300
    rig.reporting = False
    await rig.run(290)
    assert c.faults == []
    await rig.run(30)
    assert c.faults == ["Sensor meldet nichts Neues: sensor.grid"]


async def test_devices_are_found_by_id_or_unique_name(rig):
    c = await rig.start([make_device("a"), make_device("b"), make_device("c")], 0)
    c.devices[0].name = "Boiler"
    c.devices[1].name = c.devices[2].name = "Pumpe"
    assert c.resolve_device_id("a") == "a"
    assert c.resolve_device_id(" boiler ") == "a"
    with pytest.raises(ValueError):
        c.resolve_device_id("Pumpe")
    with pytest.raises(KeyError):
        c.resolve_device_id("Sauna")


STORAGE = "sensor.storage"


async def start_with_storage(rig, devices, grid, storage, **data):
    rig.hass.states.async_set(STORAGE, str(storage))
    return await rig.start(devices, grid, storage_power_entity=STORAGE, **data)


@BOTH_MODES
async def test_device_does_not_keep_running_on_the_battery(rig, cascade_mode):
    rig.switches(a="on")
    c = await start_with_storage(rig, [make_device("a", 2000)], 0, -2000)
    c.cascade_mode = cascade_mode
    assert await rig.run_until_call(300) == 60
    assert rig.calls == [("a", "turn_off")]


@pytest.mark.parametrize(
    ("limit", "storage"),
    [(100, -100), (0, -2000), (3000, -2000), (100, 1500), (100, "unavailable")],
    ids=["within-limit", "limit-off", "higher-limit", "charging", "no-reading"],
)
async def test_battery_limit_leaves_device_running(rig, limit, storage):
    rig.switches(a="on")
    c = await start_with_storage(rig, [make_device("a", 2000)], 0, storage)
    c.max_discharge_w = limit
    await rig.run(600)
    assert rig.calls == []


async def test_battery_limit_only_drops_as_many_devices_as_needed(rig):
    rig.switches(a="on", b="on")
    c = await start_with_storage(rig, [make_device("a", 500), make_device("b", 1000)], 0, -800)
    while not rig.calls:
        await rig.run(10)
    assert rig.calls == [("b", "turn_off")]
    # b's 1000 W are gone: the battery stops discharging, 200 W are left over.
    rig.hass.states.async_set(STORAGE, "0")
    rig.grid(200)
    await rig.run(600)
    assert rig.calls == [("b", "turn_off")]
    assert c.devices[0].active


async def test_battery_feeding_the_grid_is_not_surplus(rig):
    rig.switches(a="off")
    c = await start_with_storage(rig, [make_device("a", 500)], 800, -800)
    await rig.run(300)
    assert rig.calls == []
    assert c.devices[0].wait_reason == {"code": "power", "missing_w": 400}


async def test_battery_limit_does_not_touch_other_bases(rig):
    rig.switches(a="on")
    rig.hass.states.async_set("sensor.pv", "3000")
    await start_with_storage(
        rig,
        [make_device("a", 2000, threshold_basis="production")],
        0,
        -2000,
        pv_production_entity="sensor.pv",
    )
    await rig.run(600)
    assert rig.calls == []


async def test_battery_limit_is_saved(rig):
    c = await start_with_storage(rig, [], 0, 0)
    assert c.state_dict()["max_discharge_w"] == 100
    await c.async_set_settings(max_discharge_w=250)
    again = OptimumWattCoordinator(rig.hass, rig.entry)
    await again.async_setup()
    assert again.max_discharge_w == 250
    await again.async_shutdown()


@pytest.mark.parametrize(("mode", "started"), [("off", False), ("auto", True)])
async def test_minimum_runtime_leaves_a_device_off_that_was_switched_off_by_hand(
    rig, mode, started
):
    rig.switches(a="off")
    device = make_device("a", mode=mode, min_runtime_s=86400, min_runtime_deadline="23:59")
    await rig.start([device], 0)
    await rig.run(600)
    assert bool(rig.calls) is started
