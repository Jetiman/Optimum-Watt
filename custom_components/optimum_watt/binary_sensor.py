"""Fault indicator for Optimum Watt, meant as a trigger for notifications."""
from __future__ import annotations

from homeassistant.components.binary_sensor import BinarySensorDeviceClass, BinarySensorEntity
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .const import DOMAIN
from .coordinator import OptimumWattCoordinator
from .entity import OptimumWattEntity


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    coordinator: OptimumWattCoordinator = hass.data[DOMAIN][entry.entry_id]
    async_add_entities([FaultSensor(coordinator)])


class FaultSensor(OptimumWattEntity, BinarySensorEntity):
    """On while a sensor has failed or a controlled switch is unreachable."""

    _attr_name = "Störung"
    _attr_device_class = BinarySensorDeviceClass.PROBLEM

    def __init__(self, coordinator: OptimumWattCoordinator) -> None:
        super().__init__(coordinator)
        self._attr_unique_id = f"{coordinator.entry.entry_id}_fault"

    @property
    def is_on(self) -> bool:
        return bool(self.coordinator.faults)

    @property
    def extra_state_attributes(self) -> dict:
        return {"probleme": self.coordinator.faults}
