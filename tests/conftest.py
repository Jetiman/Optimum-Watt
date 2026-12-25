"""Shared fixtures: a coordinator driven tick by tick against fake switches."""
from __future__ import annotations

import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.optimum_watt.coordinator import Device, OptimumWattCoordinator

GRID = "sensor.grid"


@pytest.fixture(autouse=True)
def _custom_integrations(enable_custom_integrations):
    yield


def make_device(name: str, power_w: float = 500, **kwargs) -> Device:
    kwargs.setdefault("on_delay_s", 60)
    kwargs.setdefault("off_delay_s", 60)
    return Device(id=name, name=name, entity_id=f"switch.{name}", power_w=power_w, **kwargs)


class Rig:
    def __init__(self, hass, freezer) -> None:
        self.hass = hass
        self.freezer = freezer
        self.calls: list[tuple[str, str]] = []
        # Whether the sensors re-report their (unchanged) value every tick.
        self.reporting = True

    def switches(self, **states: str) -> None:
        for name, state in states.items():
            self.hass.states.async_set(f"switch.{name}", state)

    def grid(self, value) -> None:
        self.hass.states.async_set(GRID, str(value))

    async def start(self, devices, grid, **data) -> OptimumWattCoordinator:
        self.grid(grid)

        async def handle(call) -> None:
            entity_id = call.data["entity_id"]
            self.calls.append((entity_id.removeprefix("switch."), call.service))
            self.hass.states.async_set(entity_id, call.service.removeprefix("turn_"))

        for service in ("turn_on", "turn_off"):
            self.hass.services.async_register("homeassistant", service, handle)
        self.entry = MockConfigEntry(
            domain="optimum_watt", data={"grid_power_entity": GRID, **data}
        )
        self.entry.add_to_hass(self.hass)
        self.coordinator = OptimumWattCoordinator(self.hass, self.entry)
        await self.coordinator.async_setup()
        self.coordinator.devices = devices
        return self.coordinator

    async def run(self, seconds: int) -> None:
        for _ in range(seconds // 10):
            if self.reporting:
                for state in self.hass.states.async_all("sensor"):
                    self.hass.states.async_set(state.entity_id, state.state)
            await self.coordinator._evaluate()
            await self.hass.async_block_till_done()
            self.freezer.tick(10)

    async def run_until_call(self, limit_s: int) -> int:
        """Run until a switch is operated; returns the seconds that took."""
        for elapsed in range(0, limit_s, 10):
            await self.run(10)
            if self.calls:
                return elapsed
        raise AssertionError(f"nothing switched within {limit_s} s")


@pytest.fixture
async def rig(hass, freezer):
    freezer.move_to("2026-06-10 18:00:00+00:00")
    rig = Rig(hass, freezer)
    yield rig
    await rig.coordinator.async_shutdown()
