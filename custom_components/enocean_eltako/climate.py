"""Climate (E8).

Switching actuator with a thermostat (thermostat.py): Home Assistant regulates a room temperature
around a setpoint and switches the relay; "heating" means the meter on the same load takes power.

Room controller on site (FUTH, FTR): read only; setpoint, temperature and night setback come
from its telegrams and it is operated locally.

Heating actuator (FHK14, FAE14, F4HK14, FHK61) with Home Assistant as room controller: the
entity sends setpoint and room temperature (from a chosen sensor) every send interval, at
most every 10 min, also without changes. Without telegrams for more than 1 h the actuator
falls back to its fault mode, the safe fallback when Home Assistant is down; a repair issue
appears when a channel could not send for 45 min. "Off" sends setpoint 0 degC: the actuator
stops heating and keeps its own frost protection.
"""

from __future__ import annotations

import time
from datetime import timedelta
from typing import Any

from homeassistant.components.climate import (
    ClimateEntity,
    ClimateEntityFeature,
    HVACAction,
    HVACMode,
)
from homeassistant.const import ATTR_TEMPERATURE, UnitOfTemperature
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
from homeassistant.helpers.event import async_track_time_interval
from homeassistant.helpers.restore_state import RestoreEntity

from . import EnOceanEltakoConfigEntry
from .catalog import (
    COOLING_PRESS,
    COOLING_SWITCH,
    OPT_SEND_INTERVAL,
    OPT_TEMPERATURE_SENSOR,
    OPT_THERMOSTAT_ATTRS,
)
from .const import DOMAIN
from .device import EnOceanDevice
from .entity import EnOceanEntity
from .numeric import finite_float
from .protocol.eep.eltako import heating
from .protocol.send_queue import Priority
from .thermostat import Status, ThermostatController, controller_for, enabled

PARALLEL_UPDATES = 0

DEFAULT_SEND_INTERVAL = 60
MAX_SEND_INTERVAL = 600  # the actuators need a telegram at least every 10 min
SILENCE_REPAIR = 45 * 60  # seconds without a successful send before the repair issue
COOLING_REPEAT = 600  # s between cooling switch presses; switch inputs repeat every 15 min
DEFAULT_SETPOINT = 21.0


async def async_setup_entry(
    hass: HomeAssistant,
    entry: EnOceanEltakoConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    for subentry_id, device in entry.runtime_data.devices.items():
        if device.model.kind == "room_controller":
            async_add_entities([RoomControllerClimate(device)], config_subentry_id=subentry_id)
        elif device.model.kind == "heating_actuator":
            async_add_entities([HeatingClimate(device)], config_subentry_id=subentry_id)
        elif enabled(device):
            async_add_entities([ThermostatClimate(device)], config_subentry_id=subentry_id)


# Home Assistant 2026.12 renamed the temperature members to native_*; the old names are deprecated
NATIVE_TEMPERATURES = hasattr(ClimateEntity, "native_current_temperature")


class CelsiusClimate(ClimateEntity):
    """The native_* temperature members of Home Assistant 2026.12, for older releases as well.

    The old names may only exist there: from 2026.12 on, providing them at all is reported.
    """

    _attr_native_current_temperature: float | None = None
    _attr_native_target_temperature: float | None = None

    if NATIVE_TEMPERATURES:
        _attr_native_temperature_unit = UnitOfTemperature.CELSIUS
    else:
        _attr_temperature_unit = UnitOfTemperature.CELSIUS

        @property
        def native_current_temperature(self) -> float | None:
            return self._attr_native_current_temperature

        @property
        def native_target_temperature(self) -> float | None:
            return self._attr_native_target_temperature

        @property
        def current_temperature(self) -> float | None:
            return self.native_current_temperature

        @property
        def target_temperature(self) -> float | None:
            return self.native_target_temperature


class RoomControllerClimate(EnOceanEntity, CelsiusClimate, RestoreEntity):
    """Read-only image of a controller operated on site."""

    _attr_name = None
    _attr_hvac_modes = [HVACMode.HEAT]
    _attr_hvac_mode = HVACMode.HEAT
    # the feature shows the setpoint; setting it is refused (operated on site)
    _attr_supported_features = ClimateEntityFeature.TARGET_TEMPERATURE

    def __init__(self, device: EnOceanDevice) -> None:
        super().__init__(device, "climate")

    async def async_set_temperature(self, **kwargs: Any) -> None:
        raise HomeAssistantError(
            translation_domain=DOMAIN, translation_key="room_controller_read_only"
        )

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        if (last := await self.async_get_last_state()) is not None:
            self._attr_native_current_temperature = last.attributes.get("current_temperature")
            self._attr_native_target_temperature = last.attributes.get(ATTR_TEMPERATURE)
            self._attr_current_humidity = last.attributes.get("current_humidity")

    async def async_set_hvac_mode(self, hvac_mode: HVACMode) -> None:
        """Only heating; the controller is operated on site."""

    def _apply(self, values: dict[str, Any]) -> bool:
        before = (
            self._attr_native_current_temperature,
            self._attr_native_target_temperature,
            self._attr_current_humidity,
        )
        if "humidity" in values:  # a FUTH: its hygrostat
            self._attr_current_humidity = values["humidity"]
        if "temperature" in values:
            self._attr_native_current_temperature = values["temperature"]
        if "setpoint" in values:
            self._attr_native_target_temperature = values["setpoint"]
        return before != (
            self._attr_native_current_temperature,
            self._attr_native_target_temperature,
            self._attr_current_humidity,
        )


class HeatingClimate(EnOceanEntity, CelsiusClimate, RestoreEntity):
    """Home Assistant as room controller for an Eltako heating actuator."""

    _attr_name = None
    _attr_hvac_modes = [HVACMode.HEAT, HVACMode.OFF]
    _attr_supported_features = (
        ClimateEntityFeature.TARGET_TEMPERATURE
        | ClimateEntityFeature.TURN_ON
        | ClimateEntityFeature.TURN_OFF
    )
    _attr_min_temp = 5
    _attr_max_temp = 30
    _attr_target_temperature_step = 0.5

    def __init__(self, device: EnOceanDevice) -> None:
        super().__init__(device, "climate")
        self._cooling = device.has_sender(COOLING_SWITCH.id)
        if self._cooling:
            self._attr_hvac_modes = [HVACMode.HEAT, HVACMode.COOL, HVACMode.OFF]
        self._last_cooling_press: float | None = None
        self._sensor: str | None = device.options.get(OPT_TEMPERATURE_SENSOR)
        interval = int(device.options.get(OPT_SEND_INTERVAL) or DEFAULT_SEND_INTERVAL)
        self._interval = max(10, min(MAX_SEND_INTERVAL, interval))
        self._attr_hvac_mode = HVACMode.HEAT
        self._attr_native_target_temperature = DEFAULT_SETPOINT
        self._last_ok = time.monotonic()
        self._issue_id = f"climate_silent_{device.unique_prefix}"

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        if (last := await self.async_get_last_state()) is not None:
            if last.state in self._attr_hvac_modes:
                self._attr_hvac_mode = HVACMode(last.state)
            if (target := last.attributes.get(ATTR_TEMPERATURE)) is not None:
                self._attr_native_target_temperature = float(target)
        self._read_sensor()
        # unload, reload or the device removed: the issue goes, the next setup checks again
        self.async_on_remove(lambda: ir.async_delete_issue(self.hass, DOMAIN, self._issue_id))
        self.async_on_remove(
            async_track_time_interval(
                self.hass, self._async_cycle, timedelta(seconds=self._interval)
            )
        )
        self._send()

    async def async_set_temperature(self, **kwargs: Any) -> None:
        if (target := kwargs.get(ATTR_TEMPERATURE)) is not None:
            self._attr_native_target_temperature = float(target)
        self._send()
        self.async_write_ha_state()

    async def async_set_hvac_mode(self, hvac_mode: HVACMode) -> None:
        self._attr_hvac_mode = hvac_mode
        self._last_cooling_press = None  # entering cooling: press the switch at once
        self._send()
        self.async_write_ha_state()

    @callback
    def _async_cycle(self, _now: Any) -> None:
        before = self._attr_native_current_temperature
        self._read_sensor()
        self._send()
        self._check_silence()
        if self._attr_native_current_temperature != before:
            self.async_write_ha_state()

    def _read_sensor(self) -> None:
        """No temperature while the sensor has none: nothing is sent, so the actuator falls
        back to its fault mode instead of heating to a frozen value."""
        if self._sensor is None:
            return
        state = self.hass.states.get(self._sensor)
        self._attr_native_current_temperature = (
            finite_float(state.state) if state is not None else None
        )

    @callback
    def _send(self) -> None:
        if self._sensor is not None and self._attr_native_current_temperature is None:
            return  # no room temperature; the actuator keeps its last values
        setpoint = (
            0.0
            if self._attr_hvac_mode == HVACMode.OFF
            else self._attr_native_target_temperature or 0
        )
        try:
            self._device.send(
                # without an entity the actuator's own thermostat measures (setpoint only)
                heating.encode_controller(
                    setpoint, self._attr_native_current_temperature if self._sensor else None
                ),
                priority=Priority.AUTOMATION,
                key="controller",
                confirm=False,
            )
        except HomeAssistantError:  # gateway offline: retried next cycle
            return
        self._last_ok = time.monotonic()
        ir.async_delete_issue(self.hass, DOMAIN, self._issue_id)
        self._keep_cooling()

    def _keep_cooling(self) -> None:
        """Cooling: repeat the cooling switch press, as a real switch input would."""
        if not self._cooling or self._attr_hvac_mode != HVACMode.COOL:
            return
        now = time.monotonic()
        if self._last_cooling_press is not None and now - self._last_cooling_press < COOLING_REPEAT:
            return
        try:
            self._device.press(COOLING_SWITCH.id, COOLING_PRESS, confirm=False)
        except HomeAssistantError:
            return
        self._last_cooling_press = now

    def _check_silence(self) -> None:
        if time.monotonic() - self._last_ok >= SILENCE_REPAIR:
            ir.async_create_issue(
                self.hass,
                DOMAIN,
                self._issue_id,
                is_fixable=False,
                severity=ir.IssueSeverity.WARNING,
                translation_key="climate_silent",
                translation_placeholders={"name": self._device.subentry.title},
            )

    def _apply(self, values: dict[str, Any]) -> bool:
        if "mode" not in values:
            # the actuator's acknowledgement: its thermostat's temperature, if HA has none
            temperature = values.get("temperature")
            if self._sensor is not None or temperature in (
                None,
                self._attr_native_current_temperature,
            ):
                return False
            self._attr_native_current_temperature = temperature
            return True
        if values["mode"] == "off":
            action = HVACAction.OFF
        elif self._attr_hvac_mode == HVACMode.COOL:
            action = HVACAction.COOLING
        else:
            action = HVACAction.HEATING
        if action == self._attr_hvac_action:
            return False
        self._attr_hvac_action = action
        return True


class ThermostatClimate(EnOceanEntity, CelsiusClimate, RestoreEntity):
    """A switching actuator channel with its own thermostat (Home Assistant regulates)."""

    _attr_translation_key = "thermostat"
    _written: tuple[Any, ...] | None = None
    _attr_hvac_modes = [HVACMode.HEAT, HVACMode.OFF]
    _attr_supported_features = (
        ClimateEntityFeature.TARGET_TEMPERATURE
        | ClimateEntityFeature.TURN_ON
        | ClimateEntityFeature.TURN_OFF
    )

    def __init__(self, device: EnOceanDevice) -> None:
        super().__init__(device, "thermostat")
        self._ctl: ThermostatController = controller_for(device.hass, device)
        settings = self._ctl.settings
        self._attr_min_temp = settings.setpoint_min
        self._attr_max_temp = settings.setpoint_max
        self._attr_target_temperature_step = settings.step
        self._attr_precision = settings.precision
        self._with_attributes = bool(device.options.get(OPT_THERMOSTAT_ATTRS, True))
        self._issue_ids = {
            Status.BLOCKED: f"thermostat_blocked_{device.unique_prefix}",
            Status.SENSOR_STALE: f"thermostat_stale_{device.unique_prefix}",
        }

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        self._ctl.start()
        if (last := await self.async_get_last_state()) is not None:
            target = last.attributes.get(ATTR_TEMPERATURE)
            self._ctl.restore(
                float(target) if target is not None else None,
                None if last.state not in ("heat", "off") else last.state == "heat",
            )
        else:
            self._ctl.restore(None, None)
        self.async_on_remove(self._ctl.stop)
        self.async_on_remove(self._ctl.add_listener(self._changed))
        self.async_on_remove(self._drop_issues)
        self._sync_issues()  # the controller judged the situation before this listener existed

    @callback
    def _drop_issues(self) -> None:
        for issue_id in self._issue_ids.values():
            ir.async_delete_issue(self.hass, DOMAIN, issue_id)

    def _shown(self) -> tuple[Any, ...]:
        return (self.state, self.available, self.state_attributes, self.extra_state_attributes)

    @callback
    def _async_write_ha_state(self) -> None:
        # async_write_ha_state is final: this is what it calls. Whatever wrote the state, this
        # is what Home Assistant has now
        self._written = self._shown()
        super()._async_write_ha_state()

    @callback
    def _changed(self) -> None:
        self._sync_issues()
        if self._shown() != self._written:  # else: the controller changed something not shown
            self.async_write_ha_state()

    @callback
    def _sync_issues(self) -> None:
        for status, issue_id in self._issue_ids.items():
            if self._ctl.status == status:
                ir.async_create_issue(
                    self.hass,
                    DOMAIN,
                    issue_id,
                    is_fixable=False,
                    severity=ir.IssueSeverity.WARNING,
                    translation_key=f"thermostat_{status.value}",
                    translation_placeholders={"name": self._device.subentry.title},
                )
            else:
                ir.async_delete_issue(self.hass, DOMAIN, issue_id)

    @property
    def hvac_mode(self) -> HVACMode:
        return HVACMode.HEAT if self._ctl.heating else HVACMode.OFF

    @property
    def hvac_action(self) -> HVACAction:
        if not self._ctl.heating:
            return HVACAction.OFF
        return HVACAction.HEATING if self._ctl.status == Status.HEATING else HVACAction.IDLE

    @property
    def native_target_temperature(self) -> float:
        return self._ctl.setpoint

    @property
    def native_current_temperature(self) -> float | None:
        if (temperature := self._ctl.temperature) is None:
            return None
        precision = self._attr_precision or 0.1
        return round(round(temperature / precision) * precision, 2)

    @property
    def current_humidity(self) -> float | None:
        return self._ctl.humidity

    @property
    def extra_state_attributes(self) -> dict[str, Any] | None:
        if not self._with_attributes:
            return None
        attributes: dict[str, Any] = {
            "status": self._ctl.status.value,
            "run_minutes": self._ctl.run_minutes,
            "cooldown_remaining": self._ctl.cooldown_remaining,
            "on_hours_today": self._ctl.on_hours_today,
        }
        if self._ctl.power is not None:
            attributes["power"] = self._ctl.power
        return attributes

    async def async_set_temperature(self, **kwargs: Any) -> None:
        if (target := kwargs.get(ATTR_TEMPERATURE)) is not None:
            self._ctl.set_setpoint(float(target))

    async def async_set_hvac_mode(self, hvac_mode: HVACMode) -> None:
        self._ctl.set_heating(hvac_mode == HVACMode.HEAT)

    def _apply(self, values: dict[str, Any]) -> bool:
        return False  # the controller follows the relay itself
