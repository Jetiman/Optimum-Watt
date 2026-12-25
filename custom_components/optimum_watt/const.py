"""Constants for the Optimum Watt integration."""
from __future__ import annotations

from datetime import timedelta

import voluptuous as vol

DOMAIN = "optimum_watt"

# Config entry data keys
CONF_GRID_POWER_ENTITY = "grid_power_entity"
CONF_INVERT = "invert"
# Optional: raw PV production and battery power, so a device's switch-on
# threshold can be based on something other than grid feed-in (see
# THRESHOLD_BASIS_* below). Both optional - existing setups keep working
# unchanged with just the grid sensor.
CONF_PV_PRODUCTION_ENTITY = "pv_production_entity"
CONF_STORAGE_POWER_ENTITY = "storage_power_entity"
CONF_STORAGE_INVERT = "storage_invert"
# Optional: battery state of charge (%), so a device can additionally
# require the battery to already be charged enough before switching on -
# see Device.min_soc_percent in coordinator.py.
CONF_STORAGE_SOC_ENTITY = "storage_soc_entity"

# Defaults for a newly added device
DEFAULT_HYSTERESIS_W = 0
DEFAULT_ON_DELAY_S = 300
DEFAULT_OFF_DELAY_S = 300

UPDATE_INTERVAL = timedelta(seconds=10)

# Default minimum gap between two switch actions (two devices switching on,
# or two switching off) - see Coordinator.cascade_stagger_s. Every device
# whose own delay has elapsed counts as ready at the same time; they are
# still switched one at a time, this many seconds apart, so a fresh sensor
# reading can come in between two actions and the cascade can re-evaluate
# whether the next one is still needed before it fires.
DEFAULT_CASCADE_STAGGER_S = 10

# How the on/off-delay timers of several candidate devices relate to each
# other - see Coordinator.cascade_mode and the ON/OFF loops in _evaluate().
#   parallel   - every device's timer runs purely off its own threshold,
#                independent of the others, so several can count down at
#                once. The actual switch actions are still serialized,
#                DEFAULT_CASCADE_STAGGER_S apart (see above).
#   sequential - the classic behaviour: a device's timer only starts once
#                enough of its higher-priority (ON) or lower-priority (OFF)
#                neighbours have already claimed/freed their share, so at
#                most as many timers run at once as the surplus currently
#                covers.
CASCADE_MODE_PARALLEL = "parallel"
CASCADE_MODE_SEQUENTIAL = "sequential"
CASCADE_MODES = [CASCADE_MODE_PARALLEL, CASCADE_MODE_SEQUENTIAL]
DEFAULT_CASCADE_MODE = CASCADE_MODE_PARALLEL

# How long the opposite condition must persist before an on/off delay timer
# actually gets reset, so a brief reading blip (e.g. a battery/storage
# regulating and briefly overshooting the threshold) doesn't wipe out an
# almost-complete wait.
RESET_GRACE_S = 30

# After a switch-on, the next device normally waits for a reading taken since
# then (see Coordinator._reading_covers_last_switch_on) - but at most this
# long, because some sensors stay silent while their value is unchanged.
FRESH_READING_MAX_WAIT_S = 120

# How often the runtime counters are written to disk while a device is on.
# They are also saved on shutdown and reload; this covers a crash.
RUNTIME_SAVE_INTERVAL_S = 300

# How long a sensor has to be without a value, or a switch unreachable, before
# it counts as a fault - so a restart or a short WiFi dropout stays silent.
FAULT_DELAY_S = 120

# Default instance-level setting: 0 = disabled (opt-in). If > 0, all
# switches get shut down (staggered by CASCADE_STAGGER_S) once the grid
# power sensor hasn't reported a fresh value for this many seconds - a
# safety fallback for a stuck/dead sensor.
DEFAULT_SENSOR_TIMEOUT_S = 0

# Default instance-level setting for the "surplus before storage" basis:
# if the battery is pulling more than this many watts from the grid to
# charge, that charge power is not real surplus, so devices on that basis
# are paused. 0 = off (treat all battery charging as available surplus,
# the old behaviour).
DEFAULT_MAX_GRID_CHARGE_W = 100

# Default instance-level setting for the "surplus" basis: how many watts the
# battery may discharge before that counts as missing surplus. Without it a
# running device could be fed from the battery all evening, because the grid
# reading stays at 0 W. 0 = off (battery discharge is ignored).
DEFAULT_MAX_DISCHARGE_W = 100

# Input limits shared by the websocket API and the services. A power of 0 W
# would be a threshold that is practically always met.
POWER_SCHEMA = vol.All(vol.Coerce(float), vol.Range(min=0, min_included=False))
DELAY_SCHEMA = vol.All(vol.Coerce(int), vol.Range(min=0))
# "On for a while" (see Device.boost_until): one minute up to a day.
BOOST_MINUTES_SCHEMA = vol.All(vol.Coerce(int), vol.Range(min=1, max=1440))

# Device mode
MODE_AUTO = "auto"
MODE_ON = "on"
MODE_OFF = "off"
MODE_DISABLED = "disabled"  # "Regelung aus": Optimum Watt does not touch this device at all
DEVICE_MODES = [MODE_AUTO, MODE_ON, MODE_OFF, MODE_DISABLED]

# What a device's on/off threshold is measured against.
#   surplus             - grid feed-in (Überschuss), the default: what's left
#                          over after the house and a charging battery.
#   production          - raw PV production, regardless of house consumption
#                          or battery state. E.g. "always on once the panels
#                          make at least 50W".
#   surplus_pre_storage  - production minus house consumption, *before* a
#                          charging battery is subtracted (surplus + whatever
#                          currently goes into the battery). Lets a device
#                          outrank battery charging in the priority order.
THRESHOLD_BASIS_SURPLUS = "surplus"
THRESHOLD_BASIS_PRODUCTION = "production"
THRESHOLD_BASIS_SURPLUS_PRE_STORAGE = "surplus_pre_storage"
THRESHOLD_BASES = [
    THRESHOLD_BASIS_SURPLUS,
    THRESHOLD_BASIS_PRODUCTION,
    THRESHOLD_BASIS_SURPLUS_PRE_STORAGE,
]
DEFAULT_THRESHOLD_BASIS = THRESHOLD_BASIS_SURPLUS

# Dispatcher signal (per entry_id) sent once a (re)loaded entry is ready, so
# open cards can follow to the new coordinator.
SIGNAL_ENTRY_READY = f"{DOMAIN}_entry_ready_{{}}"

PLATFORMS = ["binary_sensor", "sensor", "switch"]

STORAGE_VERSION = 1
