"""Set-up, reload, persistence and input checks through Home Assistant itself."""
from __future__ import annotations

from unittest.mock import AsyncMock, patch

import pytest
import voluptuous as vol
from homeassistant.const import EVENT_HOMEASSISTANT_STOP
from homeassistant.core import State
from homeassistant.exceptions import ServiceValidationError
from homeassistant.setup import async_setup_component
from pytest_homeassistant_custom_component.common import MockConfigEntry, mock_restore_cache

import custom_components.optimum_watt as integration

DOMAIN = "optimum_watt"
DEVICE = {"id": "a", "name": "a", "entity_id": "switch.a", "power_w": 500}


@pytest.fixture(autouse=True)
def _no_frontend():
    with patch.object(integration, "_async_register_frontend", AsyncMock()):
        yield


@pytest.fixture
def switch_calls(hass):
    calls = []

    async def handle(call) -> None:
        calls.append((call.data["entity_id"], call.service))

    for service in ("turn_on", "turn_off"):
        hass.services.async_register("homeassistant", service, handle)
    return calls


async def _setup(hass, hass_storage, **stored):
    assert await async_setup_component(hass, "websocket_api", {})
    for component in ("frontend", "panel_custom"):
        hass.config.components.add(component)
    hass.states.async_set("sensor.grid", "0")
    entry = MockConfigEntry(
        domain=DOMAIN, title="OW", data={"grid_power_entity": "sensor.grid"}
    )
    entry.add_to_hass(hass)
    key = f"{DOMAIN}_{entry.entry_id}_devices"
    hass_storage[key] = {"version": 1, "key": key, "data": {"devices": [DEVICE], **stored}}
    # The entity already exists from an earlier start.
    from homeassistant.helpers import entity_registry as er

    er.async_get(hass).async_get_or_create(
        "switch", DOMAIN, f"{entry.entry_id}_auto_mode", suggested_object_id="ow_automatik"
    )
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry, key


async def test_auto_mode_off_applies_from_the_first_tick(
    hass, hass_storage, switch_calls, freezer
):
    """Also covers the upgrade: the setting is only in the restore cache."""
    freezer.move_to("2026-06-10 18:00:00+00:00")
    mock_restore_cache(hass, [State("switch.ow_automatik", "off")])
    hass.states.async_set("switch.a", "off")
    catchup = {**DEVICE, "min_runtime_s": 80000, "min_runtime_deadline": "23:59"}
    entry, _ = await _setup(hass, hass_storage, devices=[catchup])
    assert hass.data[DOMAIN][entry.entry_id].auto_mode is False
    assert hass.states.get("switch.ow_automatik").state == "off"
    assert switch_calls == []


async def test_auto_mode_is_stored(hass, hass_storage):
    entry, key = await _setup(hass, hass_storage)
    await hass.services.async_call(
        "switch", "turn_off", {"entity_id": "switch.ow_automatik"}, blocking=True
    )
    assert hass_storage[key]["data"]["settings"]["auto_mode"] is False
    assert await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    assert hass.states.get("switch.ow_automatik").state == "off"


async def test_runtime_is_saved_on_stop_and_reload(hass, hass_storage, freezer):
    freezer.move_to("2026-06-10 18:00:00+00:00")
    hass.states.async_set("switch.a", "on")
    entry, key = await _setup(hass, hass_storage)
    freezer.tick(100)
    hass.bus.async_fire(EVENT_HOMEASSISTANT_STOP)
    await hass.async_block_till_done()
    assert hass_storage[key]["data"]["devices"][0]["runtime_today_s"] == 100
    freezer.tick(100)
    assert await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    device = hass.data[DOMAIN][entry.entry_id].devices[0]
    assert device.runtime_today_s == 200


async def test_subscription_follows_a_reload(hass, hass_storage, hass_ws_client):
    entry, _ = await _setup(hass, hass_storage)
    ws = await hass_ws_client(hass)
    await ws.send_json({"id": 1, "type": f"{DOMAIN}/subscribe", "entry_id": entry.entry_id})
    assert (await ws.receive_json())["success"]
    assert (await ws.receive_json())["type"] == "event"

    assert await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done()
    assert (await ws.receive_json())["type"] == "event"

    coordinator = hass.data[DOMAIN][entry.entry_id]
    listeners = len(coordinator._listeners)
    await coordinator.async_set_auto_mode(False)
    assert (await ws.receive_json())["event"]["auto_mode"] is False
    await hass.async_block_till_done()

    await ws.send_json({"id": 2, "type": "unsubscribe_events", "subscription": 1})
    while (await ws.receive_json())["type"] != "result":
        pass
    assert len(coordinator._listeners) == listeners - 1


@pytest.mark.parametrize("bad", [{"power_w": 0}, {"power_w": 500, "on_delay_s": -1}])
async def test_unusable_values_are_rejected(hass, hass_storage, hass_ws_client, bad):
    entry, _ = await _setup(hass, hass_storage)
    data = {"entry_id": entry.entry_id, "name": "x", "entity_id": "switch.x", **bad}
    with pytest.raises(vol.Invalid):
        await hass.services.async_call(DOMAIN, "add_device", data, blocking=True)
    ws = await hass_ws_client(hass)
    await ws.send_json({"id": 1, "type": f"{DOMAIN}/add_device", **data})
    assert (await ws.receive_json())["error"]["code"] == "invalid_format"
    assert len(hass.data[DOMAIN][entry.entry_id].devices) == 1


async def test_turn_on_for_service(hass, hass_storage, switch_calls):
    hass.states.async_set("switch.a", "off")
    entry, _ = await _setup(hass, hass_storage)
    data = {"entry_id": entry.entry_id, "device_id": "a"}
    with pytest.raises(vol.Invalid):
        await hass.services.async_call(
            DOMAIN, "turn_on_for", {**data, "minutes": 1441}, blocking=True
        )
    await hass.services.async_call(DOMAIN, "turn_on_for", {**data, "minutes": 90}, blocking=True)
    await hass.data[DOMAIN][entry.entry_id].async_refresh()
    await hass.async_block_till_done()
    assert switch_calls[0] == ("switch.a", "turn_on")


async def test_services_accept_the_device_name(hass, hass_storage):
    entry, _ = await _setup(hass, hass_storage, devices=[{**DEVICE, "name": "Boiler"}])
    data = {"entry_id": entry.entry_id, "device_id": "boiler", "mode": "off"}
    await hass.services.async_call(DOMAIN, "set_device_mode", data, blocking=True)
    assert hass.data[DOMAIN][entry.entry_id].devices[0].mode == "off"
    with pytest.raises(ServiceValidationError, match="Sauna"):
        await hass.services.async_call(
            DOMAIN, "set_device_mode", {**data, "device_id": "Sauna"}, blocking=True
        )


async def test_fault_entity(hass, hass_storage):
    entry, _ = await _setup(hass, hass_storage)
    entity_id = "binary_sensor.ow_storung"
    assert hass.states.get(entity_id).state == "off"
    coordinator = hass.data[DOMAIN][entry.entry_id]
    coordinator.faults = ["Sensor ohne Messwert: sensor.grid"]
    coordinator.async_update_listeners()
    state = hass.states.get(entity_id)
    assert state.state == "on"
    assert state.attributes["probleme"] == ["Sensor ohne Messwert: sensor.grid"]


async def test_design_switch_is_off_until_chosen(hass, hass_storage, hass_ws_client):
    entry, _ = await _setup(hass, hass_storage)
    assert hass.data[DOMAIN][entry.entry_id].state_dict()["new_design"] is False
    ws = await hass_ws_client(hass)
    command = {"type": f"{DOMAIN}/set_settings", "entry_id": entry.entry_id}
    await ws.send_json({"id": 1, **command, "new_design": True})
    assert (await ws.receive_json())["result"]["new_design"] is True
    # Saving something else leaves it alone, and so does a restart.
    await ws.send_json({"id": 2, **command, "max_discharge_w": 50})
    assert (await ws.receive_json())["result"]["new_design"] is True
    await hass.config_entries.async_reload(entry.entry_id)
    assert hass.data[DOMAIN][entry.entry_id].new_design is True
