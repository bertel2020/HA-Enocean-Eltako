"""Sensors from decoded telegram values."""

from __future__ import annotations

import contextlib
import logging
from collections.abc import Callable
from dataclasses import dataclass, replace
from datetime import datetime
from typing import Any, TypedDict, cast

from homeassistant.components.sensor import (
    RestoreSensor,
    SensorDeviceClass,
    SensorEntity,
    SensorEntityDescription,
    SensorStateClass,
)
from homeassistant.const import (
    LIGHT_LUX,
    PERCENTAGE,
    SIGNAL_STRENGTH_DECIBELS_MILLIWATT,
    EntityCategory,
    Platform,
    UnitOfDensity,
    UnitOfElectricPotential,
    UnitOfEnergy,
    UnitOfPower,
    UnitOfRatio,
    UnitOfSpeed,
    UnitOfTemperature,
    UnitOfTime,
    UnitOfVolume,
    UnitOfVolumeFlowRate,
)
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
from homeassistant.helpers.restore_state import RestoreEntity
from homeassistant.util import dt as dt_util

from . import EnOceanEltakoConfigEntry
from .catalog import (
    CUSTOM,
    GENERIC_EEP,
    GROUP_VIRTUAL,
    OPT_CHANNEL,
    OPT_FIELDS,
    OPT_INVERT,
    custom_definition,
    custom_key,
    generic_entries,
)
from .const import CONF_DEVICE, CONF_MODEL, CONF_PROXY_REPLAY, DOMAIN
from .custom_devices import CustomDevice
from .device import EnOceanDevice
from .entity import EnOceanEntity
from .gateway_entity import GATEWAY_SENSORS, GatewaySensor
from .protocol.eep.eltako.sensors import format_meter_serial
from .protocol.ids import format_id
from .protocol.models import MODELS
from .thermostat_entities import thermostat_sensors, wanted
from .virtual import CONTACT_CLOSED, CONTACT_OPEN, MOTION, NO_MOTION

_LOGGER = logging.getLogger(__name__)

PARALLEL_UPDATES = 0

HANDLE_POSITIONS = {0xF0: "closed", 0xC0: "open", 0xE0: "open", 0xD0: "tilted"}
# a handle fitted the other way up: its closed and tilted positions are exchanged, open stays
HANDLE_UPSIDE_DOWN = {"closed": "tilted", "tilted": "closed", "open": "open"}


@dataclass(frozen=True, kw_only=True)
class EnOceanSensorDescription(SensorEntityDescription):
    value_fn: Callable[[dict[str, Any]], Any]
    monotonic: bool = False  # meter readings: a step backwards is dropped, not a reset
    # a second source of the same value (e.g. D2-01 next to A5-12-01); used only as long as
    # value_fn never produced a value, so two sources do not fight over the state
    fallback_value_fn: Callable[[dict[str, Any]], Any] | None = None


def _field(name: str, ndigits: int | None = 1) -> Callable[[dict[str, Any]], Any]:
    def get(values: dict[str, Any]) -> Any:
        value = values.get(name)
        if value is None or ndigits is None:
            return value
        return round(value, ndigits)

    return get


def _meter(data_type: int, tariff: int) -> Callable[[dict[str, Any]], Any]:
    def get(values: dict[str, Any]) -> Any:
        if values.get("DT") != data_type or values.get("TI") != tariff:
            return None
        return round(values["MR"], 3)

    return get


# D2-01 measurement (command 7): unit UN 0 Ws, 1 Wh, 2 kWh, 3 W, 4 kW, value MV
_VLD_TO_KWH = {0: 1 / 3_600_000, 1: 1 / 1000, 2: 1.0}
_VLD_TO_WATT = {3: 1.0, 4: 1000.0}


def _vld_energy(values: dict[str, Any]) -> Any:
    factor = _VLD_TO_KWH.get(values.get("UN", -1)) if values.get("CMD") == 7 else None
    return None if factor is None else round(values["MV"] * factor, 3)


def _vld_power(values: dict[str, Any]) -> Any:
    factor = _VLD_TO_WATT.get(values.get("UN", -1)) if values.get("CMD") == 7 else None
    return None if factor is None else round(values["MV"] * factor, 1)


def _any_tariff_power(values: dict[str, Any]) -> Any:
    return round(values["MR"], 1) if values.get("DT") == 1 else None


def _handle(values: dict[str, Any]) -> Any:
    return HANDLE_POSITIONS.get(values.get("WIN", -1))


class _Preset(TypedDict):
    """Keyword arguments shared by many sensor descriptions (typed for **unpacking)."""

    device_class: SensorDeviceClass
    native_unit_of_measurement: str
    state_class: SensorStateClass


TEMPERATURE: _Preset = {
    "device_class": SensorDeviceClass.TEMPERATURE,
    "native_unit_of_measurement": UnitOfTemperature.CELSIUS,
    "state_class": SensorStateClass.MEASUREMENT,
}
HUMIDITY: _Preset = {
    "device_class": SensorDeviceClass.HUMIDITY,
    "native_unit_of_measurement": PERCENTAGE,
    "state_class": SensorStateClass.MEASUREMENT,
}
ILLUMINANCE: _Preset = {
    "device_class": SensorDeviceClass.ILLUMINANCE,
    "native_unit_of_measurement": LIGHT_LUX,
    "state_class": SensorStateClass.MEASUREMENT,
}

SUN_MIN_LX = 2000  # below this on every side there is no sun worth the name
SUN_SIDES = (("south", "SNS"), ("east", "SNE"), ("west", "SNW"))  # the first wins a tie


def _sun_side(values: dict[str, Any]) -> str | None:
    """The side the sun shines on most (levels are in klx), or "none" in the shade."""
    levels = [(side, values[field]) for side, field in SUN_SIDES if field in values]
    if not levels:
        return None
    side, klx = max(levels, key=lambda level: level[1])
    return side if klx * 1000 >= SUN_MIN_LX else "none"


# F6-02-01 rocker action R1/R2: 0 = A1, 1 = A0, 2 = B1, 3 = B0 (as in event.py)
ROCKER_BUTTONS = ("a1", "a0", "b1", "b0")
# two rockers pressed at once (the two halves of one rocker cannot be): in this order
LAST_BUTTON_OPTIONS = ["a0", "a1", "b0", "b1", "a0_b0", "a0_b1", "a1_b0", "a1_b1"]


def _last_button(values: dict[str, Any]) -> str | None:
    """The button(s) pressed ("a1", or "a1_b1" for two at once); None on release."""
    if values.get("EB") != 1 or values.get("R1") is None:
        return None
    buttons = [ROCKER_BUTTONS[values["R1"]]]
    if values.get("SA") == 1 and values.get("R2") is not None:
        buttons.append(ROCKER_BUTTONS[values["R2"]])
    value = "_".join(sorted(buttons))
    return value if value in LAST_BUTTON_OPTIONS else None


LAST_BUTTON = EnOceanSensorDescription(
    key="last_button",
    translation_key="last_button",
    device_class=SensorDeviceClass.ENUM,
    options=LAST_BUTTON_OPTIONS,
    entity_category=EntityCategory.DIAGNOSTIC,
    entity_registry_enabled_default=False,
    value_fn=_last_button,
)

SENSORS: dict[str, tuple[EnOceanSensorDescription, ...]] = {
    "rocker": (LAST_BUTTON,),
    "rocker_contact": (LAST_BUTTON,),
    "window_handle": (
        EnOceanSensorDescription(
            key="handle",
            translation_key="handle",
            device_class=SensorDeviceClass.ENUM,
            options=["closed", "open", "tilted"],
            value_fn=_handle,
        ),
    ),
    "meter": (
        EnOceanSensorDescription(
            key="energy",
            device_class=SensorDeviceClass.ENERGY,
            native_unit_of_measurement=UnitOfEnergy.KILO_WATT_HOUR,
            state_class=SensorStateClass.TOTAL_INCREASING,
            monotonic=True,
            value_fn=_meter(0, 0),
        ),
        EnOceanSensorDescription(
            key="energy_tariff_1",
            translation_key="energy_night",
            device_class=SensorDeviceClass.ENERGY,
            native_unit_of_measurement=UnitOfEnergy.KILO_WATT_HOUR,
            state_class=SensorStateClass.TOTAL_INCREASING,
            entity_registry_enabled_default=False,
            monotonic=True,
            value_fn=_meter(0, 1),
        ),
        EnOceanSensorDescription(
            key="power",
            device_class=SensorDeviceClass.POWER,
            native_unit_of_measurement=UnitOfPower.WATT,
            state_class=SensorStateClass.MEASUREMENT,
            value_fn=_any_tariff_power,
        ),
        EnOceanSensorDescription(
            key="active_tariff",
            translation_key="active_tariff",
            entity_registry_enabled_default=False,
            value_fn=lambda v: v.get("TI") if v.get("DT") == 1 else None,
        ),
    ),
    "temp_humidity": (
        EnOceanSensorDescription(key="temperature", **TEMPERATURE, value_fn=_field("TMP")),
        EnOceanSensorDescription(key="humidity", **HUMIDITY, value_fn=_field("HUM")),
    ),
    "temp_humidity_solar": (
        EnOceanSensorDescription(key="temperature", **TEMPERATURE, value_fn=_field("TMP")),
        EnOceanSensorDescription(key="humidity", **HUMIDITY, value_fn=_field("HUM")),
        EnOceanSensorDescription(
            key="voltage",
            device_class=SensorDeviceClass.VOLTAGE,
            native_unit_of_measurement=UnitOfElectricPotential.VOLT,
            state_class=SensorStateClass.MEASUREMENT,
            entity_category=EntityCategory.DIAGNOSTIC,
            suggested_display_precision=1,
            value_fn=_field("supply_voltage", 2),
        ),
    ),
    "fbh": (
        EnOceanSensorDescription(key="illuminance", **ILLUMINANCE, value_fn=_field("ILL", 0)),
        EnOceanSensorDescription(
            key="voltage",
            device_class=SensorDeviceClass.VOLTAGE,
            native_unit_of_measurement=UnitOfElectricPotential.VOLT,
            entity_category=EntityCategory.DIAGNOSTIC,
            suggested_display_precision=1,
            value_fn=_field("SVC", 2),
        ),
    ),
    # Thermokon SR-MDS (standard A5-08-01): only the "Temp" variant has a temperature sensor, the
    # others send a fixed value there, so the sensor is off until the user switches it on
    "enocean_motion": (
        EnOceanSensorDescription(
            key="temperature",
            **TEMPERATURE,
            entity_registry_enabled_default=False,
            value_fn=_field("TMP"),
        ),
    ),
    "brightness": (
        EnOceanSensorDescription(
            key="illuminance", **ILLUMINANCE, value_fn=_field("illuminance", 0)
        ),
    ),
    "brightness_voltage": (
        EnOceanSensorDescription(
            key="illuminance", **ILLUMINANCE, value_fn=_field("illuminance", 0)
        ),
        EnOceanSensorDescription(
            key="voltage",
            device_class=SensorDeviceClass.VOLTAGE,
            native_unit_of_measurement=UnitOfElectricPotential.VOLT,
            entity_category=EntityCategory.DIAGNOSTIC,
            suggested_display_precision=1,
            value_fn=_field("supply_voltage", 2),
        ),
    ),
    "co2": (
        EnOceanSensorDescription(
            key="co2",
            device_class=SensorDeviceClass.CO2,
            native_unit_of_measurement=UnitOfRatio.PARTS_PER_MILLION,
            state_class=SensorStateClass.MEASUREMENT,
            value_fn=_field("Conc", 0),
        ),
        EnOceanSensorDescription(key="temperature", **TEMPERATURE, value_fn=_field("TMP")),
        EnOceanSensorDescription(key="humidity", **HUMIDITY, value_fn=_field("HUM")),
    ),
    "room_controller": (
        EnOceanSensorDescription(key="temperature", **TEMPERATURE, value_fn=_field("temperature")),
        EnOceanSensorDescription(
            key="setpoint",
            translation_key="setpoint",
            device_class=SensorDeviceClass.TEMPERATURE,
            native_unit_of_measurement=UnitOfTemperature.CELSIUS,
            value_fn=_field("setpoint"),
        ),
        EnOceanSensorDescription(
            key="night_setback",
            translation_key="night_setback",
            native_unit_of_measurement="K",
            value_fn=_field("night_setback", 0),
        ),
    ),
    "futh": (  # on top of those of the room controller: the other IDs of the FUTH
        EnOceanSensorDescription(key="humidity", **HUMIDITY, value_fn=_field("humidity")),
        EnOceanSensorDescription(
            key="hygrostat_temperature",
            translation_key="hygrostat_temperature",
            **TEMPERATURE,
            entity_registry_enabled_default=False,
            value_fn=_field("hygrostat_temperature"),
        ),
        EnOceanSensorDescription(
            key="heating_mode",
            translation_key="heating_mode",
            device_class=SensorDeviceClass.ENUM,
            options=["normal", "night_setback", "setback", "off"],
            value_fn=lambda v: v.get("heating_mode"),
        ),
    ),
    "weather": (
        EnOceanSensorDescription(
            key="dawn",
            translation_key="dawn",
            **ILLUMINANCE,
            suggested_display_precision=0,
            value_fn=lambda v: round(v["DWS"]) if "DWS" in v else None,
        ),
        EnOceanSensorDescription(key="temperature", **TEMPERATURE, value_fn=_field("TMP")),
        EnOceanSensorDescription(
            key="wind_speed",
            device_class=SensorDeviceClass.WIND_SPEED,
            native_unit_of_measurement=UnitOfSpeed.METERS_PER_SECOND,
            state_class=SensorStateClass.MEASUREMENT,
            suggested_display_precision=1,
            value_fn=_field("WND"),
        ),
        *(
            EnOceanSensorDescription(
                key=f"sun_{side}",
                translation_key=f"sun_{side}",
                **ILLUMINANCE,
                suggested_display_precision=0,
                value_fn=(lambda f: lambda v: round(v[f] * 1000) if f in v else None)(field),
            )
            for side, field in (("west", "SNW"), ("south", "SNS"), ("east", "SNE"))
        ),
        EnOceanSensorDescription(
            key="sun_side",
            translation_key="sun_side",
            device_class=SensorDeviceClass.ENUM,
            options=["south", "east", "west", "none"],
            value_fn=_sun_side,
        ),
    ),
}


SENSORS["heating_actuator"] = (
    EnOceanSensorDescription(
        key="heating_mode",
        translation_key="heating_mode",
        device_class=SensorDeviceClass.ENUM,
        options=["normal", "night_setback", "setback", "off"],
        value_fn=lambda v: v.get("mode"),
    ),
)


def _volume_sensors(device_class: SensorDeviceClass) -> tuple[EnOceanSensorDescription, ...]:
    """A5-12-02 gas / A5-12-03 water: counter in m3 (DT 0), flow in l/s (DT 1)."""
    return (
        EnOceanSensorDescription(
            key="volume",
            device_class=device_class,
            native_unit_of_measurement=UnitOfVolume.CUBIC_METERS,
            state_class=SensorStateClass.TOTAL_INCREASING,
            monotonic=True,
            value_fn=_meter(0, 0),
        ),
        EnOceanSensorDescription(
            key="flow",
            device_class=SensorDeviceClass.VOLUME_FLOW_RATE,
            native_unit_of_measurement=UnitOfVolumeFlowRate.LITERS_PER_SECOND,
            state_class=SensorStateClass.MEASUREMENT,
            value_fn=lambda v: round(v["MR"], 3) if v.get("DT") == 1 else None,
        ),
    )


# A5-09-05/0C scale multiplier SCM: 0 = x0.01, 1 = x0.1, 2 = x1, 3 = x10
VOC_SCALE = {0: 0.01, 1: 0.1, 2: 1.0, 3: 10.0}


def _voc(unit: int) -> Callable[[dict[str, Any]], float | None]:
    """VOC concentration in ppb (unit 0) or ug/m3 (unit 1, A5-09-0C only)."""

    def get(values: dict[str, Any]) -> float | None:
        if "Conc" not in values or values.get("Unit", 0) != unit:
            return None
        return round(float(values["Conc"]) * VOC_SCALE.get(values.get("SCM", 2), 1.0), 2)

    return get


VOC_PPB = EnOceanSensorDescription(
    key="voc",
    device_class=SensorDeviceClass.VOLATILE_ORGANIC_COMPOUNDS_PARTS,
    native_unit_of_measurement=UnitOfRatio.PARTS_PER_BILLION,
    state_class=SensorStateClass.MEASUREMENT,
    value_fn=_voc(0),
)
SENSORS["voc"] = (VOC_PPB,)
SENSORS["tvoc"] = (
    VOC_PPB,
    EnOceanSensorDescription(
        key="voc_mass",
        device_class=SensorDeviceClass.VOLATILE_ORGANIC_COMPOUNDS,
        native_unit_of_measurement=UnitOfDensity.MICROGRAMS_PER_CUBIC_METER,
        state_class=SensorStateClass.MEASUREMENT,
        value_fn=_voc(1),
    ),
)


def _d2_14(
    keys: tuple[str, str], limit: int, scale: Callable[[int], float]
) -> Callable[[dict[str, Any]], float | None]:
    """D2-14-40/41 value (the two profiles name their fields differently); None if invalid."""

    def get(values: dict[str, Any]) -> float | None:
        raw = next((values[k] for k in keys if k in values), None)
        return None if raw is None or raw > limit else round(scale(raw), 2)

    return get


def _acceleration(axis: str) -> EnOceanSensorDescription:
    return EnOceanSensorDescription(
        key=f"acceleration_{axis.lower()}",
        translation_key=f"acceleration_{axis.lower()}",
        native_unit_of_measurement="g",
        state_class=SensorStateClass.MEASUREMENT,
        entity_registry_enabled_default=False,
        value_fn=_d2_14((f"ACC_{axis}", f"Acceleration {axis}"), 1000, lambda r: r / 200 - 2.5),
    )


SENSORS["multisensor"] = SENSORS["multisensor_contact"] = (
    EnOceanSensorDescription(
        key="temperature",
        **TEMPERATURE,
        value_fn=_d2_14(("TMP10", "temperature"), 1000, lambda r: r / 10 - 40),
    ),
    EnOceanSensorDescription(
        key="humidity", **HUMIDITY, value_fn=_d2_14(("HUM", "humidity"), 200, lambda r: r / 2)
    ),
    EnOceanSensorDescription(
        key="illuminance",
        **ILLUMINANCE,
        value_fn=_d2_14(("ILL", "Illumination"), 100000, float),
    ),
    *(_acceleration(axis) for axis in ("X", "Y", "Z")),
)
SENSORS["digital_inputs"] = (
    EnOceanSensorDescription(key="temperature", **TEMPERATURE, value_fn=_field("TMP")),
)

SENSORS["gas_meter"] = _volume_sensors(SensorDeviceClass.GAS)
SENSORS["water_meter"] = _volume_sensors(SensorDeviceClass.WATER)


def _psc_sensor(description: EnOceanSensorDescription) -> EnOceanSensorDescription:
    """The PSC reports energy and power twice: D2-01 (full resolution, ESP3 gateways only: ESP2
    cuts the telegram) and A5-12-01. Energy comes preferably from D2-01 (every few seconds,
    in Wh; the A5 counter only every 10 minutes), power from A5-12-01 (every ~3 s)."""
    if description.key == "energy":
        return replace(description, value_fn=_vld_energy, fallback_value_fn=description.value_fn)
    return replace(description, fallback_value_fn=_vld_power)


# D2-01 actuators report their measurement (command 7) per output channel
SENSORS["vld_switch"] = (
    EnOceanSensorDescription(
        key="energy",
        device_class=SensorDeviceClass.ENERGY,
        native_unit_of_measurement=UnitOfEnergy.KILO_WATT_HOUR,
        state_class=SensorStateClass.TOTAL_INCREASING,
        monotonic=True,
        value_fn=_vld_energy,
    ),
    EnOceanSensorDescription(
        key="power",
        device_class=SensorDeviceClass.POWER,
        native_unit_of_measurement=UnitOfPower.WATT,
        state_class=SensorStateClass.MEASUREMENT,
        value_fn=_vld_power,
    ),
)

SENSORS["psc"] = tuple(
    _psc_sensor(d) for d in SENSORS["meter"] if d.key not in ("energy_tariff_1", "active_tariff")
)


_NO_UNIT = {"N/A", "1"}
_CUMULATIVE = {"kWh", "m³", "A.h"}  # a meter reading that only grows
_UNIT_CLASS = {"kWh": SensorDeviceClass.ENERGY, "W": SensorDeviceClass.POWER}


def _when(
    condition: tuple[str, int], read: Callable[[dict[str, Any]], Any]
) -> Callable[[dict[str, Any]], Any]:
    """The value only from telegrams where the condition field has the given value."""
    name, wanted = condition

    def get(values: dict[str, Any]) -> Any:
        return read(values) if values.get(name) == wanted else None

    return get


def generic_descriptions(eep: str) -> tuple[EnOceanSensorDescription, ...]:
    """One sensor per field of a standard profile, named and unitized as in the EEP."""
    descriptions = []
    for key, f, condition in generic_entries(eep):
        scaled = f.scale is not None or f.scale_ref is not None
        unit = None if f.unit in _NO_UNIT else f.unit
        value_fn = _field(f.shortcut, 2 if scaled else None)
        if condition is not None:  # a reading in this unit only (A5-12: kWh or W by DT)
            value_fn = _when(condition, value_fn)
        descriptions.append(
            EnOceanSensorDescription(
                key=key,
                name=f.name if condition is None else f"{f.name} ({f.unit})",
                device_class=_UNIT_CLASS.get(unit or "") if condition is not None else None,
                native_unit_of_measurement=unit,
                state_class=(
                    SensorStateClass.TOTAL_INCREASING
                    if condition is not None and unit in _CUMULATIVE
                    else SensorStateClass.MEASUREMENT
                    if scaled
                    else None
                ),
                value_fn=value_fn,
            )
        )
    return tuple(descriptions)


def custom_descriptions(definition: CustomDevice) -> tuple[EnOceanSensorDescription, ...]:
    """I8: the sensors of the user's definition; unit from the EEP unless given."""
    descriptions = []
    for sensor in definition.sensors:
        f = sensor.field
        scaled = f.scale is not None or f.scale_ref is not None
        unit = sensor.unit or (None if f.unit in _NO_UNIT else f.unit)
        state_class = sensor.state_class or (SensorStateClass.MEASUREMENT if scaled else None)
        descriptions.append(
            EnOceanSensorDescription(
                key=custom_key(f.shortcut),
                name=sensor.name,
                device_class=SensorDeviceClass(sensor.device_class)
                if sensor.device_class
                else None,
                native_unit_of_measurement=unit,
                state_class=SensorStateClass(state_class) if state_class else None,
                value_fn=_field(f.shortcut, 2 if scaled else None),
            )
        )
    return tuple(descriptions)


def _vld_channel(values: dict[str, Any], channel: int) -> bool:
    """Whether a D2-01 telegram is about this output channel (I/O 0...29)."""
    return values.get("I/O") == channel


def _on_channel(description: EnOceanSensorDescription, channel: int) -> EnOceanSensorDescription:
    """The description reads only the measurement of one output channel."""
    value_fn = description.value_fn
    return replace(
        description,
        value_fn=lambda values: value_fn(values) if _vld_channel(values, channel) else None,
    )


def model_descriptions(device: EnOceanDevice) -> tuple[EnOceanSensorDescription, ...]:
    """Sensor descriptions of a device: by kind, by EEP, or by the user's definition."""
    model = device.model
    if model.kind == CUSTOM and (definition := custom_definition(device.options)) is not None:
        return custom_descriptions(definition)
    if model.kind == GENERIC_EEP and model.receive is not None:
        descriptions = generic_descriptions(model.receive.eep)
        if (chosen := device.options.get(OPT_FIELDS)) is not None:
            descriptions = tuple(d for d in descriptions if d.key in chosen)
        return descriptions
    if model.kind == "vld_switch":  # one device per output channel: its own measurement only
        channel = int(device.options.get(OPT_CHANNEL, 0))
        return tuple(_on_channel(d, channel) for d in SENSORS["vld_switch"])
    return SENSORS.get(model.kind, ()) + (SENSORS.get(model.id, ()) if model.base else ())


async def async_setup_entry(
    hass: HomeAssistant,
    entry: EnOceanEltakoConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    bus = MODELS[entry.data[CONF_MODEL]].bus
    tcp = entry.data[CONF_DEVICE].get("type") == "tcp"
    proxy = bool(entry.options.get(CONF_PROXY_REPLAY))
    async_add_entities(
        [
            GatewaySensor(entry, d)
            for d in GATEWAY_SENSORS
            if (bus or not d.bus_only) and (tcp or not d.tcp_only) and (proxy or not d.proxy_only)
        ]
    )
    for subentry_id, device in entry.runtime_data.devices.items():
        # E5/I7 diagnostics for every device
        if device.model.group == GROUP_VIRTUAL:  # sends only: no radio statistics
            virtual: list[SensorEntity] = [SenderIdSensor(device, p) for p in device.senders]
            if device.virtual is not None:
                virtual += [VirtualValueSensor(device), VirtualLastSentSensor(device)]
            async_add_entities(virtual, config_subentry_id=subentry_id)
            continue
        diagnostics: list[SensorEntity] = [
            LastSeenSensor(device),
            RssiSensor(device),
            EnOceanIdSensor(device),
            *(SenderIdSensor(device, profile) for profile in device.senders),
        ]
        if device.senders:
            diagnostics.append(CommandSuccessSensor(device))
        if device.model.kind == "cover":
            diagnostics.append(PositionAccuracySensor(device))
        if device.model.kind in (GENERIC_EEP, CUSTOM):
            diagnostics.append(RawDataSensor(device))
        async_add_entities(diagnostics, config_subentry_id=subentry_id)
        if device.model.kind == "cover":  # the actuator's confirmation telegrams
            async_add_entities(
                [CoverStateSensor(device), CoverDrivenTimeSensor(device)],
                config_subentry_id=subentry_id,
            )
        if wanted(device):  # the optional thermostat's readings
            async_add_entities(thermostat_sensors(device), config_subentry_id=subentry_id)
        if Platform.SENSOR not in device.model.platforms:
            continue
        descriptions = model_descriptions(device)
        entities: list[SensorEntity] = [EnOceanSensor(device, d) for d in descriptions]
        if device.model.kind == "meter":
            entities.append(MeterTotalSensor(device))
        async_add_entities(entities, config_subentry_id=subentry_id)
        if (
            device.model.receive is not None
            and device.model.receive.variant == "eltako"
            and device.model.receive.eep.startswith("A5-12-")
        ):
            _add_meter_serial(hass, entry, async_add_entities, subentry_id, device)


# A meter reading this far above the last one is held back until a second telegram carries the same
# value: a single corrupt telegram must not make the sensor drop every real reading after it.
_JUMP_LIMIT: dict[Any, float] = {
    UnitOfEnergy.KILO_WATT_HOUR: 50.0,
    UnitOfVolume.CUBIC_METERS: 5.0,
}


class EnOceanSensor(EnOceanEntity, RestoreSensor):
    entity_description: EnOceanSensorDescription

    def __init__(self, device: EnOceanDevice, description: EnOceanSensorDescription) -> None:
        super().__init__(device, description.key)
        self.entity_description = description
        self._primary_seen = False
        self._upside_down = description.key == "handle" and bool(device.options.get(OPT_INVERT))
        self._pending_jump: Any = None

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        if (last := await self.async_get_last_sensor_data()) is not None:
            self._attr_native_value = last.native_value

    def _apply(self, values: dict[str, Any]) -> bool:
        value = self.entity_description.value_fn(values)
        if value is not None:
            self._primary_seen = True
        elif self.entity_description.fallback_value_fn is not None and not self._primary_seen:
            value = self.entity_description.fallback_value_fn(values)
        if self._upside_down and value is not None:
            value = HANDLE_UPSIDE_DOWN[value]
        if self.entity_description.monotonic:
            _LOGGER.debug(
                "%s: values %s -> %s (current %s)",
                self.entity_id,
                values,
                value,
                self._attr_native_value,
            )
        if value is None or value == self._attr_native_value:
            return False
        if self.entity_description.monotonic and _decreases(self._attr_native_value, value):
            _LOGGER.warning(
                "%s: meter reading %s below %s dropped",
                self.entity_id,
                value,
                self._attr_native_value,
            )
            return False
        if self.entity_description.monotonic and self._jump_unconfirmed(value):
            return False
        self._pending_jump = None
        self._attr_native_value = value
        return True

    def _jump_unconfirmed(self, value: Any) -> bool:
        """True for a reading far above the last one that no second telegram has confirmed yet."""
        limit = _JUMP_LIMIT.get(self.entity_description.native_unit_of_measurement)
        if limit is None or self._attr_native_value is None:
            return False
        try:
            step = float(value) - float(cast(Any, self._attr_native_value))
        except (TypeError, ValueError):
            return False
        if _jump_confirmed(self._pending_jump, value, limit, step):
            return False
        self._pending_jump = value
        _LOGGER.warning(
            "%s: meter reading %s is %s above %s, waiting for confirmation",
            self.entity_id,
            value,
            round(step, 3),
            self._attr_native_value,
        )
        return True


def _jump_confirmed(pending: Any, value: Any, limit: float, step: float) -> bool:
    """A reading is taken when its step is small, or when it follows the held reading.

    The follow-up may be the same value or a slightly higher one (a meter that keeps counting
    after a long gap); a lower or far higher one is another outlier and is held again.
    """
    if step <= limit:
        return True
    if pending is None:
        return False
    try:
        return bool(0 <= float(value) - float(pending) <= limit)
    except (TypeError, ValueError):
        return bool(pending == value)


def _decreases(current: Any, new: Any) -> bool:
    try:
        return current is not None and float(new) < float(current)
    except (TypeError, ValueError):
        return False


@callback
def _add_meter_serial(
    hass: HomeAssistant,
    entry: EnOceanEltakoConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
    subentry_id: str,
    device: EnOceanDevice,
) -> None:
    """Only meters that send a serial number get the sensor: at once when it exists already
    (restored value), else with the first serial telegram."""
    unique_id = f"{device.entity_prefix}_serial_number"
    if er.async_get(hass).async_get_entity_id("sensor", DOMAIN, unique_id):
        async_add_entities([MeterSerialSensor(device)], config_subentry_id=subentry_id)
        return

    removed = False

    @callback
    def stop() -> None:
        nonlocal removed
        if not removed:
            removed = True
            remove()

    @callback
    def on_values(values: dict[str, Any]) -> None:
        if "serial_part" not in values:
            return
        stop()
        sensor = MeterSerialSensor(device)
        sensor.feed(values)  # the telegram that created the sensor must not get lost
        async_add_entities([sensor], config_subentry_id=subentry_id)

    remove = device.add_listener(on_values)
    entry.async_on_unload(stop)


class MeterSerialSensor(EnOceanEntity, RestoreSensor):
    """E7: serial number S-AABBCC of the Eltako meters FWZ12, FWZ14, FSDG14 and DSZ14(W)DRS.

    Sent every 10 minutes in two telegrams (AA, then BB CC). Other meters and actuators never
    send it, so the sensor is only created once such a telegram arrives (see async_setup_entry).
    """

    _attr_translation_key = "serial_number"
    _attr_entity_category = EntityCategory.DIAGNOSTIC
    _attr_entity_registry_enabled_default = False  # never changes: switched on when wanted

    def __init__(self, device: EnOceanDevice) -> None:
        super().__init__(device, "serial_number")
        self._parts: dict[int, bytes] = {}

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        if (last := await self.async_get_last_sensor_data()) is not None:
            self._attr_native_value = last.native_value

    def feed(self, values: dict[str, Any]) -> None:
        """Take a telegram that came in before the entity was added."""
        self._apply(values)

    def _apply(self, values: dict[str, Any]) -> bool:
        if "serial_part" not in values:
            return False
        self._parts[values["serial_part"]] = values["serial_bytes"]
        if len(self._parts) < 2:
            return False
        serial = format_meter_serial(self._parts[0] + self._parts[1])
        if serial is None or serial == self._attr_native_value:
            return False
        self._attr_native_value = serial
        return True


class MeterTotalSensor(EnOceanEntity, RestoreSensor):
    """E7: sum of both tariffs, for meters with a day and a night tariff."""

    _attr_translation_key = "energy_total"
    _attr_device_class = SensorDeviceClass.ENERGY
    _attr_native_unit_of_measurement = UnitOfEnergy.KILO_WATT_HOUR
    _attr_state_class = SensorStateClass.TOTAL_INCREASING
    _attr_entity_registry_enabled_default = False

    def __init__(self, device: EnOceanDevice) -> None:
        super().__init__(device, "energy_total")
        self._tariffs: dict[int, float] = {}
        self._pending: dict[int, float] = {}  # a far-too-high reading per tariff, held back

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        if (last := await self.async_get_last_state()) is not None:
            self._tariffs = {
                int(k): float(v) for k, v in last.attributes.get("tariffs", {}).items()
            }
            if self._tariffs:
                self._attr_native_value = round(sum(self._tariffs.values()), 3)

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        return {"tariffs": {str(k): v for k, v in self._tariffs.items()}}

    def _apply(self, values: dict[str, Any]) -> bool:
        if values.get("DT") != 0 or values.get("TI") not in (0, 1):
            return False
        tariff, reading = values["TI"], round(values["MR"], 3)
        last = self._tariffs.get(tariff)
        if last is not None and reading < last:
            return False
        if last is not None:
            limit = _JUMP_LIMIT[UnitOfEnergy.KILO_WATT_HOUR]
            if not _jump_confirmed(self._pending.get(tariff), reading, limit, reading - last):
                self._pending[tariff] = reading
                _LOGGER.warning(
                    "%s: tariff %s reading %s is far above %s, waiting for confirmation",
                    self.entity_id,
                    tariff,
                    reading,
                    last,
                )
                return False
        self._pending.pop(tariff, None)
        self._tariffs[tariff] = reading
        total = round(sum(self._tariffs.values()), 3)
        if total == self._attr_native_value:
            return False
        self._attr_native_value = total
        return True


class _WrittenOnChange(SensorEntity):
    """Values read from elsewhere (statistics, what was sent): written only when they change."""

    _written: tuple[Any, Any] | None = None

    @callback
    def _write_if_changed(self) -> None:
        current = (self.native_value, self.extra_state_attributes)
        if current != self._written:
            self._written = current
            self.async_write_ha_state()


class _StatsSensor(EnOceanEntity, _WrittenOnChange):
    """Diagnostic sensor fed from the device's radio statistics, not from decoded values."""

    _attr_entity_category = EntityCategory.DIAGNOSTIC

    @callback
    def _availability_changed(self) -> None:
        self._write_if_changed()

    @property
    def available(self) -> bool:
        return True

    def _apply(self, values: dict[str, Any]) -> bool:
        return False


class RawDataSensor(_StatsSensor):
    """I8: the last telegram's data bytes, to check or extend a definition."""

    _attr_translation_key = "raw_data"
    _attr_entity_registry_enabled_default = False

    def __init__(self, device: EnOceanDevice) -> None:
        super().__init__(device, "raw_data")

    @property
    def native_value(self) -> str | None:
        telegram = self._device.last_telegram
        return telegram.data.hex(" ").upper() if telegram is not None else None

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        telegram = self._device.last_telegram
        return {"rorg": f"{telegram.rorg:02X}" if telegram is not None else None}


class EnOceanIdSensor(EnOceanEntity, SensorEntity):
    """The device's EnOcean ID as a value for templates and automations."""

    _attr_translation_key = "enocean_id"
    _attr_entity_category = EntityCategory.DIAGNOSTIC
    _attr_entity_registry_enabled_default = False

    def __init__(self, device: EnOceanDevice) -> None:
        super().__init__(device, "enocean_id")
        self._attr_native_value = format_id(device.device_id)
        self._attr_extra_state_attributes = {"decimal": device.device_id}

    @property
    def available(self) -> bool:
        return True

    def _apply(self, values: dict[str, Any]) -> bool:
        return False


class SenderIdSensor(EnOceanEntity, SensorEntity):
    """Sender ID Home Assistant commands the device with, one per configured profile."""

    _attr_entity_category = EntityCategory.DIAGNOSTIC

    def __init__(self, device: EnOceanDevice, profile: str) -> None:
        super().__init__(device, f"sender_id_{profile}")
        self._attr_translation_key = f"sender_id_{profile}"
        self._attr_native_value = format_id(device.senders[profile])
        self._attr_extra_state_attributes = {"decimal": device.senders[profile]}

    @property
    def available(self) -> bool:
        return True

    def _apply(self, values: dict[str, Any]) -> bool:
        return False


class LastSeenSensor(_StatsSensor, RestoreEntity):
    _attr_translation_key = "last_seen"
    _attr_device_class = SensorDeviceClass.TIMESTAMP
    # changes with every telegram and would flood the logbook; silence is reported by the
    # repair issue and the "unavailable when silent" option instead
    _attr_entity_registry_enabled_default = False

    def __init__(self, device: EnOceanDevice) -> None:
        super().__init__(device, "last_seen")

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        last = await self.async_get_last_state()
        if last is not None and self._device.stats.last_seen is None:
            restored = dt_util.parse_datetime(last.state)
            if restored is not None:
                self._device.stats.last_seen = restored.timestamp()

    @property
    def native_value(self) -> datetime | None:
        seen = self._device.stats.last_seen
        return dt_util.utc_from_timestamp(seen) if seen is not None else None

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        gateway = self.hass.config_entries.async_get_entry(self._device.stats.gateway or "")
        return {
            "gateway": gateway.title if gateway else None,
            "telegrams": self._device.stats.telegrams,
            "silent": self._device.silent,
        }


class RssiSensor(_StatsSensor):
    _attr_translation_key = "rssi"
    _attr_device_class = SensorDeviceClass.SIGNAL_STRENGTH
    _attr_native_unit_of_measurement = SIGNAL_STRENGTH_DECIBELS_MILLIWATT
    _attr_state_class = SensorStateClass.MEASUREMENT
    _attr_entity_registry_enabled_default = False

    def __init__(self, device: EnOceanDevice) -> None:
        super().__init__(device, "rssi")

    @property
    def native_value(self) -> int | None:
        return self._device.stats.rssi

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        stats = self._device.stats
        return {"min": stats.rssi_min, "max": stats.rssi_max, "repeat_count": stats.repeat_count}


class CommandSuccessSensor(_StatsSensor):
    _attr_translation_key = "command_success"
    _attr_native_unit_of_measurement = PERCENTAGE
    _attr_entity_registry_enabled_default = False

    def __init__(self, device: EnOceanDevice) -> None:
        super().__init__(device, "command_success")

    @property
    def native_value(self) -> float | None:
        return self._device.stats.success_rate

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        stats = self._device.stats
        return {"commands": stats.commands, "confirmed": stats.confirmed}


class PositionAccuracySensor(_StatsSensor):
    """I6: inaccuracy of the tracked cover position in percentage points."""

    _attr_translation_key = "position_accuracy"
    _attr_native_unit_of_measurement = PERCENTAGE

    def __init__(self, device: EnOceanDevice) -> None:
        super().__init__(device, "position_accuracy")

    @property
    def native_value(self) -> float | None:
        cover = self._device.cover_entity
        return round(cover.position.inaccuracy, 1) if cover is not None else None


COVER_STATES = ["opening", "closing", "open", "closed", "stopped"]


class CoverStateSensor(EnOceanEntity, SensorEntity, RestoreEntity):
    """What the FSB confirmed last: a run started (up / down), an end position reached (its
    status, or a driven time of a full run), or the run stopped in between."""

    _attr_translation_key = "cover_state"
    _attr_device_class = SensorDeviceClass.ENUM
    _attr_options = COVER_STATES

    def __init__(self, device: EnOceanDevice) -> None:
        super().__init__(device, "cover_state")

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        if (last := await self.async_get_last_state()) is not None and last.state in COVER_STATES:
            self._attr_native_value = last.state

    def _apply(self, values: dict[str, Any]) -> bool:
        state = values.get("state")
        if state is None and "driven_time" in values:
            # a run with a run time of ours ends with the driven time, not 0x70/0x50: a full run
            # anchors the cover, so it stands at the end position
            up = values["direction"] == "up"
            cover = self._device.cover_entity
            full = cover is not None and cover.position.reaches_end(values["driven_time"], up)
            state = ("open" if up else "closed") if full else "stopped"
        if state is None or state == self._attr_native_value:
            return False
        self._attr_native_value = state
        return True


class CoverDrivenTimeSensor(EnOceanEntity, SensorEntity, RestoreEntity):
    """The FSB's report after a stop: how long the last run took, in which direction. The
    attributes keep the last full run (end position reached) per direction, to compare with the
    configured travel times."""

    _attr_translation_key = "driven_time"
    _attr_device_class = SensorDeviceClass.DURATION
    _attr_native_unit_of_measurement = UnitOfTime.SECONDS
    _attr_suggested_display_precision = 1
    _attr_entity_category = EntityCategory.DIAGNOSTIC

    def __init__(self, device: EnOceanDevice) -> None:
        super().__init__(device, "driven_time")
        self._direction: str | None = None
        self._last_full: dict[str, float | None] = {"up": None, "down": None}

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        return {
            "direction": self._direction,
            "last_full_up": self._last_full["up"],
            "last_full_down": self._last_full["down"],
        }

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        if (last := await self.async_get_last_state()) is not None:
            with contextlib.suppress(ValueError):
                self._attr_native_value = float(last.state)
                self._direction = last.attributes.get("direction")
            for way in ("up", "down"):
                with contextlib.suppress(TypeError, ValueError):
                    self._last_full[way] = float(last.attributes[f"last_full_{way}"])

    def _apply(self, values: dict[str, Any]) -> bool:
        if "driven_time" not in values:
            return False
        driven, direction = values["driven_time"], values["direction"]
        changed = (driven, direction) != (self._attr_native_value, self._direction)
        self._attr_native_value = driven
        self._direction = direction
        cover = self._device.cover_entity
        if (
            cover is not None
            and cover.position.reaches_end(driven, direction == "up")
            and self._last_full[direction] != driven
        ):
            self._last_full[direction] = driven
            changed = True
        return changed


class _VirtualSensorEntity(EnOceanEntity, _WrittenOnChange):
    """I9: what a virtual sensor sent last."""

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        self.async_on_remove(self._device.virtual.add_listener(self._write_if_changed))

    def _apply(self, values: dict[str, Any]) -> bool:
        return False


class VirtualValueSensor(_VirtualSensorEntity):
    _attr_translation_key = "sent_value"

    def __init__(self, device: EnOceanDevice) -> None:
        super().__init__(device, "sent_value")
        if device.model.kind == "virtual_temperature":
            self._attr_device_class = SensorDeviceClass.TEMPERATURE
            self._attr_native_unit_of_measurement = UnitOfTemperature.CELSIUS
        elif device.model.kind == "virtual_brightness":
            self._attr_device_class = SensorDeviceClass.ILLUMINANCE
            self._attr_native_unit_of_measurement = LIGHT_LUX
        elif device.model.kind == "virtual_weather":
            pass  # a summary text: "21.5 °C, 3.2 m/s, dry, 12000 lx"
        else:
            self._attr_device_class = SensorDeviceClass.ENUM
            self._attr_translation_key = f"sent_{device.model.kind.removeprefix('virtual_')}"
            self._attr_options = (
                [CONTACT_OPEN, CONTACT_CLOSED]
                if device.model.kind == "virtual_contact"
                else [MOTION, NO_MOTION]
            )

    @property
    def native_value(self) -> Any:
        return self._device.virtual.sent_value


class VirtualLastSentSensor(_VirtualSensorEntity):
    _attr_translation_key = "last_sent"
    _attr_device_class = SensorDeviceClass.TIMESTAMP
    _attr_entity_category = EntityCategory.DIAGNOSTIC

    def __init__(self, device: EnOceanDevice) -> None:
        super().__init__(device, "last_sent")

    @property
    def native_value(self) -> datetime | None:
        last = self._device.virtual.last_sent
        return dt_util.utc_from_timestamp(last) if last is not None else None
