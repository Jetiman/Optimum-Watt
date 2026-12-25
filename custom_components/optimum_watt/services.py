"""Service handlers for Optimum Watt (automation-friendly device control)."""
from __future__ import annotations

import voluptuous as vol

from homeassistant.core import HomeAssistant, ServiceCall
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv

from .const import (
    BOOST_MINUTES_SCHEMA,
    DELAY_SCHEMA,
    DOMAIN,
    MODE_AUTO,
    MODE_DISABLED,
    MODE_OFF,
    MODE_ON,
    POWER_SCHEMA,
    THRESHOLD_BASES,
)
from .coordinator import OptimumWattCoordinator

SERVICE_ADD_DEVICE = "add_device"
SERVICE_REMOVE_DEVICE = "remove_device"
SERVICE_SET_DEVICE_MODE = "set_device_mode"
SERVICE_SET_AUTO_MODE = "set_auto_mode"
SERVICE_TURN_ON_FOR = "turn_on_for"

ATTR_ENTRY_ID = "entry_id"
ATTR_DEVICE_ID = "device_id"
ATTR_NAME = "name"
ATTR_ENTITY_ID = "entity_id"
ATTR_POWER_W = "power_w"
ATTR_HYSTERESIS_W = "hysteresis_w"
ATTR_ON_DELAY_S = "on_delay_s"
ATTR_OFF_DELAY_S = "off_delay_s"
ATTR_THRESHOLD_BASIS = "threshold_basis"
ATTR_MIN_SOC_PERCENT = "min_soc_percent"
ATTR_MODE = "mode"
ATTR_ENABLED = "enabled"
ATTR_MIN_RUNTIME_S = "min_runtime_s"
ATTR_MIN_RUNTIME_DEADLINE = "min_runtime_deadline"
ATTR_MIN_ON_DURATION_S = "min_on_duration_s"
ATTR_INFO_ENTITIES = "info_entities"
ATTR_SCHEDULES = "schedules"
ATTR_MINUTES = "minutes"

DEADLINE_SCHEMA = vol.Any(vol.Match(r"^([01]\d|2[0-3]):[0-5]\d$"), "")

ADD_DEVICE_SCHEMA = vol.Schema(
    {
        vol.Required(ATTR_ENTRY_ID): cv.string,
        vol.Required(ATTR_NAME): cv.string,
        vol.Required(ATTR_ENTITY_ID): cv.entity_id,
        vol.Required(ATTR_POWER_W): POWER_SCHEMA,
        vol.Optional(ATTR_HYSTERESIS_W): vol.Coerce(float),
        vol.Optional(ATTR_ON_DELAY_S): DELAY_SCHEMA,
        vol.Optional(ATTR_OFF_DELAY_S): DELAY_SCHEMA,
        vol.Optional(ATTR_THRESHOLD_BASIS): vol.In(THRESHOLD_BASES),
        vol.Optional(ATTR_MIN_SOC_PERCENT): vol.Coerce(float),
        vol.Optional(ATTR_MIN_RUNTIME_S): vol.Coerce(int),
        vol.Optional(ATTR_MIN_RUNTIME_DEADLINE): DEADLINE_SCHEMA,
        vol.Optional(ATTR_MIN_ON_DURATION_S): vol.Coerce(int),
        vol.Optional(ATTR_INFO_ENTITIES): vol.All(cv.ensure_list, [cv.entity_id]),
        vol.Optional(ATTR_SCHEDULES): vol.All(cv.ensure_list, [dict]),
    }
)

REMOVE_DEVICE_SCHEMA = vol.Schema(
    {
        vol.Required(ATTR_ENTRY_ID): cv.string,
        vol.Required(ATTR_DEVICE_ID): cv.string,
    }
)

SET_DEVICE_MODE_SCHEMA = vol.Schema(
    {
        vol.Required(ATTR_ENTRY_ID): cv.string,
        vol.Required(ATTR_DEVICE_ID): cv.string,
        vol.Required(ATTR_MODE): vol.In([MODE_AUTO, MODE_ON, MODE_OFF, MODE_DISABLED]),
    }
)

TURN_ON_FOR_SCHEMA = vol.Schema(
    {
        vol.Required(ATTR_ENTRY_ID): cv.string,
        vol.Required(ATTR_DEVICE_ID): cv.string,
        vol.Required(ATTR_MINUTES): BOOST_MINUTES_SCHEMA,
    }
)

SET_AUTO_MODE_SCHEMA = vol.Schema(
    {
        vol.Required(ATTR_ENTRY_ID): cv.string,
        vol.Required(ATTR_ENABLED): cv.boolean,
    }
)


def _coordinator(hass: HomeAssistant, entry_id: str) -> OptimumWattCoordinator:
    coordinator = hass.data.get(DOMAIN, {}).get(entry_id)
    if coordinator is None:
        raise ServiceValidationError(f"Unbekannte entry_id: {entry_id}")
    return coordinator


def _device_id(coordinator: OptimumWattCoordinator, reference: str) -> str:
    """Accept a device's name as well as its id."""
    try:
        return coordinator.resolve_device_id(reference)
    except KeyError as err:
        raise ServiceValidationError(f"Unbekanntes Gerät: {reference}") from err
    except ValueError as err:
        raise ServiceValidationError(
            f"Mehrere Geräte heißen {reference} - bitte die Geräte-ID verwenden"
        ) from err


async def async_register_services(hass: HomeAssistant) -> None:
    """Register optimum_watt.* services, once per hass instance."""

    async def handle_add_device(call: ServiceCall) -> None:
        coordinator = _coordinator(hass, call.data[ATTR_ENTRY_ID])
        await coordinator.async_add_device(
            name=call.data[ATTR_NAME],
            entity_id=call.data[ATTR_ENTITY_ID],
            power_w=call.data[ATTR_POWER_W],
            hysteresis_w=call.data.get(ATTR_HYSTERESIS_W),
            on_delay_s=call.data.get(ATTR_ON_DELAY_S),
            off_delay_s=call.data.get(ATTR_OFF_DELAY_S),
            threshold_basis=call.data.get(ATTR_THRESHOLD_BASIS),
            min_soc_percent=call.data.get(ATTR_MIN_SOC_PERCENT),
            min_runtime_s=call.data.get(ATTR_MIN_RUNTIME_S),
            min_runtime_deadline=call.data.get(ATTR_MIN_RUNTIME_DEADLINE),
            min_on_duration_s=call.data.get(ATTR_MIN_ON_DURATION_S),
            info_entities=call.data.get(ATTR_INFO_ENTITIES),
            schedules=call.data.get(ATTR_SCHEDULES),
        )

    async def handle_remove_device(call: ServiceCall) -> None:
        coordinator = _coordinator(hass, call.data[ATTR_ENTRY_ID])
        await coordinator.async_remove_device(
            _device_id(coordinator, call.data[ATTR_DEVICE_ID])
        )

    async def handle_set_device_mode(call: ServiceCall) -> None:
        coordinator = _coordinator(hass, call.data[ATTR_ENTRY_ID])
        await coordinator.async_update_device(
            _device_id(coordinator, call.data[ATTR_DEVICE_ID]), mode=call.data[ATTR_MODE]
        )

    async def handle_turn_on_for(call: ServiceCall) -> None:
        coordinator = _coordinator(hass, call.data[ATTR_ENTRY_ID])
        await coordinator.async_boost_device(
            _device_id(coordinator, call.data[ATTR_DEVICE_ID]), call.data[ATTR_MINUTES]
        )

    async def handle_set_auto_mode(call: ServiceCall) -> None:
        coordinator = _coordinator(hass, call.data[ATTR_ENTRY_ID])
        await coordinator.async_set_auto_mode(call.data[ATTR_ENABLED])

    hass.services.async_register(
        DOMAIN, SERVICE_ADD_DEVICE, handle_add_device, schema=ADD_DEVICE_SCHEMA
    )
    hass.services.async_register(
        DOMAIN, SERVICE_REMOVE_DEVICE, handle_remove_device, schema=REMOVE_DEVICE_SCHEMA
    )
    hass.services.async_register(
        DOMAIN,
        SERVICE_SET_DEVICE_MODE,
        handle_set_device_mode,
        schema=SET_DEVICE_MODE_SCHEMA,
    )
    hass.services.async_register(
        DOMAIN, SERVICE_TURN_ON_FOR, handle_turn_on_for, schema=TURN_ON_FOR_SCHEMA
    )
    hass.services.async_register(
        DOMAIN, SERVICE_SET_AUTO_MODE, handle_set_auto_mode, schema=SET_AUTO_MODE_SCHEMA
    )
