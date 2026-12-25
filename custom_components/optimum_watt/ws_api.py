"""WebSocket API used by the Optimum Watt dashboard card.

All device management (add/edit/remove/reorder) happens through these
commands so the card can offer a live, app-like interface without round
trips through the config-entry options flow.
"""
from __future__ import annotations

from typing import Any

import voluptuous as vol

from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect

from .const import (
    BOOST_MINUTES_SCHEMA,
    CASCADE_MODES,
    DELAY_SCHEMA,
    DOMAIN,
    MODE_AUTO,
    MODE_DISABLED,
    MODE_OFF,
    MODE_ON,
    POWER_SCHEMA,
    SIGNAL_ENTRY_READY,
    THRESHOLD_BASES,
)
from .coordinator import OptimumWattCoordinator

# Local "HH:MM" time of day, e.g. "19:00" - the deadline for a device's
# daily minimum runtime. The card always sends this field, using "" to mean
# "no deadline / min-runtime disabled", so that must validate too.
DEADLINE_SCHEMA = vol.Any(vol.Match(r"^([01]\d|2[0-3]):[0-5]\d$"), "")


def _get_coordinator(
    hass: HomeAssistant, entry_id: str
) -> OptimumWattCoordinator | None:
    return hass.data.get(DOMAIN, {}).get(entry_id)


@websocket_api.websocket_command(
    {
        vol.Required("type"): "optimum_watt/list_devices",
        vol.Required("entry_id"): str,
    }
)
@websocket_api.async_response
async def ws_list_devices(hass, connection, msg):
    coordinator = _get_coordinator(hass, msg["entry_id"])
    if coordinator is None:
        connection.send_error(msg["id"], "not_found", "Unbekannte entry_id")
        return
    connection.send_result(msg["id"], coordinator.state_dict())


@websocket_api.websocket_command(
    {
        vol.Required("type"): "optimum_watt/add_device",
        vol.Required("entry_id"): str,
        vol.Required("name"): str,
        vol.Required("entity_id"): str,
        vol.Required("power_w"): POWER_SCHEMA,
        vol.Optional("hysteresis_w"): vol.Coerce(float),
        vol.Optional("on_delay_s"): DELAY_SCHEMA,
        vol.Optional("off_delay_s"): DELAY_SCHEMA,
        vol.Optional("threshold_basis"): vol.In(THRESHOLD_BASES),
        vol.Optional("min_soc_percent"): vol.Coerce(float),
        vol.Optional("min_runtime_s"): vol.Coerce(int),
        vol.Optional("min_runtime_deadline"): DEADLINE_SCHEMA,
        vol.Optional("min_on_duration_s"): vol.Coerce(int),
        vol.Optional("info_entities"): [str],
        vol.Optional("schedules"): list,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_add_device(hass, connection, msg):
    coordinator = _get_coordinator(hass, msg["entry_id"])
    if coordinator is None:
        connection.send_error(msg["id"], "not_found", "Unbekannte entry_id")
        return
    await coordinator.async_add_device(
        name=msg["name"],
        entity_id=msg["entity_id"],
        power_w=msg["power_w"],
        hysteresis_w=msg.get("hysteresis_w"),
        on_delay_s=msg.get("on_delay_s"),
        off_delay_s=msg.get("off_delay_s"),
        threshold_basis=msg.get("threshold_basis"),
        min_soc_percent=msg.get("min_soc_percent"),
        min_runtime_s=msg.get("min_runtime_s"),
        min_runtime_deadline=msg.get("min_runtime_deadline"),
        min_on_duration_s=msg.get("min_on_duration_s"),
        info_entities=msg.get("info_entities"),
        schedules=msg.get("schedules"),
    )
    connection.send_result(msg["id"], coordinator.state_dict())


@websocket_api.websocket_command(
    {
        vol.Required("type"): "optimum_watt/update_device",
        vol.Required("entry_id"): str,
        vol.Required("device_id"): str,
        vol.Optional("name"): str,
        vol.Optional("entity_id"): str,
        vol.Optional("power_w"): POWER_SCHEMA,
        vol.Optional("hysteresis_w"): vol.Coerce(float),
        vol.Optional("on_delay_s"): DELAY_SCHEMA,
        vol.Optional("off_delay_s"): DELAY_SCHEMA,
        vol.Optional("mode"): vol.In([MODE_AUTO, MODE_ON, MODE_OFF, MODE_DISABLED]),
        vol.Optional("threshold_basis"): vol.In(THRESHOLD_BASES),
        vol.Optional("min_soc_percent"): vol.Coerce(float),
        vol.Optional("min_runtime_s"): vol.Coerce(int),
        vol.Optional("min_runtime_deadline"): DEADLINE_SCHEMA,
        vol.Optional("min_on_duration_s"): vol.Coerce(int),
        vol.Optional("info_entities"): [str],
        vol.Optional("schedules"): list,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_update_device(hass, connection, msg):
    coordinator = _get_coordinator(hass, msg["entry_id"])
    if coordinator is None:
        connection.send_error(msg["id"], "not_found", "Unbekannte entry_id")
        return
    fields = {
        key: value
        for key, value in msg.items()
        if key not in ("type", "id", "entry_id", "device_id")
    }
    try:
        await coordinator.async_update_device(msg["device_id"], **fields)
    except KeyError:
        connection.send_error(msg["id"], "not_found", "Unbekannte device_id")
        return
    connection.send_result(msg["id"], coordinator.state_dict())


@websocket_api.websocket_command(
    {
        vol.Required("type"): "optimum_watt/boost_device",
        vol.Required("entry_id"): str,
        vol.Required("device_id"): str,
        vol.Required("minutes"): BOOST_MINUTES_SCHEMA,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_boost_device(hass, connection, msg):
    coordinator = _get_coordinator(hass, msg["entry_id"])
    if coordinator is None:
        connection.send_error(msg["id"], "not_found", "Unbekannte entry_id")
        return
    try:
        await coordinator.async_boost_device(msg["device_id"], msg["minutes"])
    except KeyError:
        connection.send_error(msg["id"], "not_found", "Unbekannte device_id")
        return
    connection.send_result(msg["id"], coordinator.state_dict())


@websocket_api.websocket_command(
    {
        vol.Required("type"): "optimum_watt/remove_device",
        vol.Required("entry_id"): str,
        vol.Required("device_id"): str,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_remove_device(hass, connection, msg):
    coordinator = _get_coordinator(hass, msg["entry_id"])
    if coordinator is None:
        connection.send_error(msg["id"], "not_found", "Unbekannte entry_id")
        return
    try:
        await coordinator.async_remove_device(msg["device_id"])
    except KeyError:
        connection.send_error(msg["id"], "not_found", "Unbekannte device_id")
        return
    connection.send_result(msg["id"], coordinator.state_dict())


@websocket_api.websocket_command(
    {
        vol.Required("type"): "optimum_watt/reorder_devices",
        vol.Required("entry_id"): str,
        vol.Required("device_ids"): [str],
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_reorder_devices(hass, connection, msg):
    coordinator = _get_coordinator(hass, msg["entry_id"])
    if coordinator is None:
        connection.send_error(msg["id"], "not_found", "Unbekannte entry_id")
        return
    try:
        await coordinator.async_reorder_devices(msg["device_ids"])
    except ValueError:
        connection.send_error(
            msg["id"], "invalid_format", "device_ids passt nicht zu den vorhandenen Geräten"
        )
        return
    connection.send_result(msg["id"], coordinator.state_dict())


@websocket_api.websocket_command(
    {
        vol.Required("type"): "optimum_watt/set_auto_mode",
        vol.Required("entry_id"): str,
        vol.Required("enabled"): bool,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_set_auto_mode(hass, connection, msg):
    coordinator = _get_coordinator(hass, msg["entry_id"])
    if coordinator is None:
        connection.send_error(msg["id"], "not_found", "Unbekannte entry_id")
        return
    await coordinator.async_set_auto_mode(msg["enabled"])
    connection.send_result(msg["id"], coordinator.state_dict())


@websocket_api.websocket_command(
    {
        vol.Required("type"): "optimum_watt/set_settings",
        vol.Required("entry_id"): str,
        vol.Optional("sensor_timeout_s"): vol.Coerce(int),
        vol.Optional("max_grid_charge_w"): vol.Coerce(int),
        vol.Optional("max_discharge_w"): vol.Coerce(int),
        vol.Optional("cascade_stagger_s"): vol.Coerce(int),
        vol.Optional("cascade_mode"): vol.In(CASCADE_MODES),
        vol.Optional("new_design"): bool,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def ws_set_settings(hass, connection, msg):
    coordinator = _get_coordinator(hass, msg["entry_id"])
    if coordinator is None:
        connection.send_error(msg["id"], "not_found", "Unbekannte entry_id")
        return
    await coordinator.async_set_settings(
        sensor_timeout_s=msg.get("sensor_timeout_s"),
        max_grid_charge_w=msg.get("max_grid_charge_w"),
        max_discharge_w=msg.get("max_discharge_w"),
        cascade_stagger_s=msg.get("cascade_stagger_s"),
        cascade_mode=msg.get("cascade_mode"),
        new_design=msg.get("new_design"),
    )
    connection.send_result(msg["id"], coordinator.state_dict())


@websocket_api.websocket_command(
    {
        vol.Required("type"): "optimum_watt/subscribe",
        vol.Required("entry_id"): str,
    }
)
@websocket_api.async_response
async def ws_subscribe(hass, connection, msg):
    entry_id = msg["entry_id"]
    if _get_coordinator(hass, entry_id) is None:
        connection.send_error(msg["id"], "not_found", "Unbekannte entry_id")
        return

    remove_listener = None

    @callback
    def _push() -> None:
        coordinator = _get_coordinator(hass, entry_id)
        if coordinator is not None:
            connection.send_message(
                websocket_api.event_message(msg["id"], coordinator.state_dict())
            )

    @callback
    def _attach() -> None:
        """Listen to the entry's current coordinator - a reload creates a new one."""
        nonlocal remove_listener
        if remove_listener is not None:
            remove_listener()
        remove_listener = _get_coordinator(hass, entry_id).async_add_listener(_push)
        _push()

    remove_signal = async_dispatcher_connect(
        hass, SIGNAL_ENTRY_READY.format(entry_id), _attach
    )

    @callback
    def _unsubscribe() -> None:
        remove_signal()
        remove_listener()

    connection.subscriptions[msg["id"]] = _unsubscribe
    connection.send_result(msg["id"])
    _attach()


def async_register_websocket_commands(hass: HomeAssistant) -> None:
    """Register all optimum_watt/* websocket commands, once per hass instance."""
    websocket_api.async_register_command(hass, ws_list_devices)
    websocket_api.async_register_command(hass, ws_add_device)
    websocket_api.async_register_command(hass, ws_update_device)
    websocket_api.async_register_command(hass, ws_boost_device)
    websocket_api.async_register_command(hass, ws_remove_device)
    websocket_api.async_register_command(hass, ws_reorder_devices)
    websocket_api.async_register_command(hass, ws_set_auto_mode)
    websocket_api.async_register_command(hass, ws_set_settings)
    websocket_api.async_register_command(hass, ws_subscribe)
