"""Config flow for the EnOcean Eltako integration: one entry per gateway."""

from __future__ import annotations

import logging
import time
from collections.abc import Mapping
from typing import Any
from uuid import uuid4

import aiohttp
import probatio as vol
from homeassistant.config_entries import (
    SOURCE_HASSIO,
    SOURCE_RECONFIGURE,
    ConfigEntry,
    ConfigEntryState,
    ConfigFlow,
    ConfigFlowResult,
    ConfigSubentryFlow,
    OptionsFlow,
)
from homeassistant.const import CONF_HOST, CONF_PORT
from homeassistant.core import callback
from homeassistant.helpers import discovery_flow
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.selector import (
    BooleanSelector,
    NumberSelector,
    NumberSelectorConfig,
    NumberSelectorMode,
    SelectOptionDict,
    SelectSelector,
    SelectSelectorConfig,
    SelectSelectorMode,
    SerialPortSelector,
    TextSelector,
)
from homeassistant.helpers.service_info.hassio import HassioServiceInfo
from homeassistant.helpers.service_info.zeroconf import ZeroconfServiceInfo

from .catalog import DeviceModel
from .const import (
    BAUDRATES,
    CONF_BASE_ID,
    CONF_BAUDRATE,
    CONF_BUS_GROUP,
    CONF_CONFIRM_RENAME,
    CONF_DEVICE,
    CONF_DEVICE_ID,
    CONF_DISCOVERY,
    CONF_ENTITY_PREFIX,
    CONF_FORGET_DAYS,
    CONF_GATEWAY_NUMBER,
    CONF_MESSAGE_DELAY,
    CONF_MODE,
    CONF_MODEL,
    CONF_NAME,
    CONF_PATH,
    CONF_PROXY_REPLAY,
    CONF_REPEATER,
    DEFAULT_FORGET_DAYS,
    DEFAULT_MESSAGE_DELAY,
    DOMAIN,
    MODE_ALWAYS,
    MODE_ON_DEMAND,
    PROXY_APP_URL,
    REPEATER_LEVELS,
    REPEATER_UNCHANGED,
)
from .discovery import async_set_hidden, card_title, card_unique_id, pending, sender_options
from .entity_ids import free_gateway_number, planned_renames, rename_entities
from .protocol.gateway import Gateway
from .protocol.ids import format_id, is_valid_base_id, parse_id
from .protocol.models import MODELS, GatewayModel, Protocol
from .protocol.transport import Connection, SerialConnection, TcpConnection
from .proxy_status import CONF_PROXY_STATUS_PORT, DEFAULT_STATUS_PORT, TIMEOUT
from .subentry_flow import (
    CONF_HIDE,
    SUBENTRY_FLOWS,
    DeviceForm,
)
from .usage import async_usage

_LOGGER = logging.getLogger(__name__)

NEW_BUS_GROUP = "new"


def _normal_host(host: object) -> str:
    """A host as written for a comparison: no case, no trailing dot of a DNS name."""
    return str(host or "").strip().lower().rstrip(".")


def _announced_names(info: ZeroconfServiceInfo) -> set[str]:
    """Every name a discovered gateway can be configured by: its address and its host name
    (an entry set up by hand as mgw.local is the same gateway as 192.168.1.5)."""
    return {
        _normal_host(info.host),
        _normal_host(info.hostname),
        *(_normal_host(address) for address in info.ip_addresses),
    } - {""}


class CannotConnect(Exception):
    """The gateway could not be opened."""


async def probe_gateway(model: GatewayModel, connection: Connection) -> int | None:
    """Open the gateway and read its base ID if the model supports it."""
    gateway = Gateway(model.protocol, connection)
    try:
        await gateway.connect(timeout=5)
    except (OSError, TimeoutError) as err:
        raise CannotConnect(str(err)) from err
    try:
        return await gateway.read_base_id() if model.reads_base_id else None
    finally:
        await gateway.close()


def _base_part(entry: ConfigEntry) -> str:
    """The base ID of a gateway entry; a second gateway with the same ID has a "#2" suffix."""
    return (entry.unique_id or "").split("#")[0]


def _is_connected(entry: ConfigEntry) -> bool:
    """A running gateway did not move: a second one with its base ID is another gateway."""
    runtime = getattr(entry, "runtime_data", None)
    return entry.state is ConfigEntryState.LOADED and bool(runtime and runtime.gateway.connected)


class EnOceanEltakoConfigFlow(DeviceForm, ConfigFlow, domain=DOMAIN):
    """Add a gateway: model, connection, connection test, base ID. Also confirms
    discovered devices (discovery.py) and adds them to the gateway that heard them."""

    VERSION = 1
    MINOR_VERSION = (
        8  # 1.2: senders (2); 1.3: rocker buttons (3); 1.4: model name (4); 1.5: routing;
        # 1.6: meter under an actuator (6); 1.7: thermostat of a switching actuator (7);
        # 1.8: gateway number for every gateway
    )

    def __init__(self) -> None:
        self._model: GatewayModel | None = None
        self._connection: Connection | None = None
        self._base_id = 0
        self._same_base_id_ok = False  # the user confirmed a second gateway with this base ID
        self._data: dict[str, Any] = {}
        self._options: dict[str, Any] = {}
        self._suggested: dict[str, Any] = {}  # reconfigure: the current connection
        self._proxy: dict[str, Any] | None = None  # gateway announced by a proxy app
        self._proxy_gateways: dict[str, Any] = {}  # reconfigure: the app's status
        self._gateway_entry: ConfigEntry | None = None  # the discovery card's gateway
        self._device_model: DeviceModel | None = None

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """How the gateway is reached: through the Device Proxy app or connected directly."""
        return self.async_show_menu(step_id="user", menu_options=["proxy_app", "direct"])

    async def async_step_direct(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """A gateway connected directly (USB or network): pick its model."""
        if user_input is not None:
            self._model = MODELS[user_input[CONF_MODEL]]
            if self._model.usb:
                return await self.async_step_connection()
            return await self.async_step_tcp()
        return self.async_show_form(
            step_id="direct",
            data_schema=vol.Schema(
                {
                    vol.Required(CONF_MODEL): SelectSelector(
                        SelectSelectorConfig(
                            options=list(MODELS),
                            translation_key=CONF_MODEL,
                            mode=SelectSelectorMode.DROPDOWN,
                        )
                    )
                }
            ),
        )

    async def async_step_proxy_app(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Through the Device Proxy app: where it runs; its status lists the gateways."""
        errors: dict[str, str] = {}
        if user_input is not None and await self._async_read_proxy_app(user_input, errors):
            return await self.async_step_proxy_app_gateway()
        return self._proxy_app_form("proxy_app", user_input, errors, {})

    async def async_step_reconfigure(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Change the gateway: through the Device Proxy app or connected directly.

        The base ID must stay the same. Bus gateways only swap among themselves: the bus
        group belongs to the entry. Swapping the proxy's main and fallback gateway is done in
        the app and needs nothing here.
        """
        entry = self._get_reconfigure_entry()
        return self.async_show_menu(
            step_id="reconfigure",
            menu_options=["reconfigure_proxy", "reconfigure_direct"],
            description_placeholders={
                "model": MODELS[entry.data[CONF_MODEL]].name,
                "base_id": _base_part(entry) or entry.data[CONF_BASE_ID],
            },
        )

    async def async_step_reconfigure_direct(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """A gateway connected directly (USB or network): pick its model."""
        entry = self._get_reconfigure_entry()
        current = MODELS[entry.data[CONF_MODEL]]
        if user_input is not None:
            self._model = MODELS[user_input[CONF_MODEL]]
            device = entry.data[CONF_DEVICE]
            if self._model is not current or self._through_proxy(entry):
                self._suggested = {}
            elif device.get("type") == "serial":
                self._suggested = {
                    CONF_PATH: device["path"],
                    CONF_BAUDRATE: str(device["baudrate"]),
                }
            else:
                self._suggested = {CONF_HOST: device["host"], CONF_PORT: device["port"]}
            if self._model.usb:
                return await self.async_step_connection()
            return await self.async_step_tcp()
        return self.async_show_form(
            step_id="reconfigure_direct",
            data_schema=vol.Schema(
                {
                    vol.Required(CONF_MODEL, default=current.key): SelectSelector(
                        SelectSelectorConfig(
                            options=[k for k, m in MODELS.items() if m.bus == current.bus],
                            translation_key=CONF_MODEL,
                            mode=SelectSelectorMode.DROPDOWN,
                        )
                    )
                }
            ),
            description_placeholders={
                "model": current.name,
                "base_id": _base_part(entry) or entry.data[CONF_BASE_ID],
            },
        )

    @staticmethod
    def _through_proxy(entry: ConfigEntry) -> bool:
        return bool(entry.options.get(CONF_PROXY_REPLAY)) or CONF_PROXY_STATUS_PORT in entry.data

    async def async_step_reconfigure_proxy(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Through the Device Proxy app: where it runs; its status lists the gateways."""
        entry = self._get_reconfigure_entry()
        errors: dict[str, str] = {}
        if user_input is not None and await self._async_read_proxy_app(user_input, errors):
            return await self.async_step_reconfigure_proxy_gateway()
        return self._proxy_app_form(
            "reconfigure_proxy",
            user_input,
            errors,
            {"model": MODELS[entry.data[CONF_MODEL]].name},
            first=entry,
        )

    async def _async_read_proxy_app(
        self, user_input: dict[str, Any], errors: dict[str, str]
    ) -> bool:
        """Read the app's gateways into self._proxy_gateways; False with an error otherwise."""
        host = str(user_input[CONF_HOST]).strip()
        status_port = int(user_input[CONF_PROXY_STATUS_PORT])
        gateways = await self._async_proxy_gateways(host, status_port)
        if gateways and self.source != SOURCE_RECONFIGURE:
            # a gateway that is already an entry is not offered again
            configured = {
                (
                    entry.data.get(CONF_DEVICE, {}).get(CONF_HOST),
                    entry.data.get(CONF_DEVICE, {}).get(CONF_PORT),
                )
                for entry in self._async_current_entries(include_ignore=False)
            }
            free = [g for g in gateways if (host, g["port"]) not in configured]
            if not free:
                errors["base"] = "proxy_all_configured"
                return False
            gateways = free
        if gateways:
            self._proxy_gateways = {"host": host, "status_port": status_port, "list": gateways}
            return True
        errors["base"] = "proxy_unreachable" if gateways is None else "proxy_no_gateways"
        return False

    def _proxy_app_form(
        self,
        step_id: str,
        user_input: dict[str, Any] | None,
        errors: dict[str, str],
        placeholders: dict[str, str],
        first: ConfigEntry | None = None,
    ) -> ConfigFlowResult:
        """Host and status port of the app; an entry that already goes through it suggests them."""
        known = next(
            (
                e
                for e in [
                    *([first] if first else []),
                    *self._async_current_entries(include_ignore=False),
                ]
                if self._through_proxy(e) and e.data.get(CONF_DEVICE, {}).get(CONF_HOST)
            ),
            None,
        )
        suggested = user_input or {
            CONF_HOST: known.data[CONF_DEVICE][CONF_HOST] if known else "",
            CONF_PROXY_STATUS_PORT: (known.data.get(CONF_PROXY_STATUS_PORT) if known else None)
            or DEFAULT_STATUS_PORT,
        }
        schema = vol.Schema(
            {
                vol.Required(CONF_HOST): TextSelector(),
                vol.Required(CONF_PROXY_STATUS_PORT): NumberSelector(
                    NumberSelectorConfig(min=1, max=65535, mode=NumberSelectorMode.BOX)
                ),
            }
        )
        return self.async_show_form(
            step_id=step_id,
            data_schema=self.add_suggested_values_to_schema(schema, suggested),
            errors=errors,
            description_placeholders=placeholders,
        )

    async def _async_proxy_gateways(
        self, host: str, status_port: int
    ) -> list[dict[str, Any]] | None:
        """The gateways the app lists; None when its status cannot be read."""
        url = f"http://{host}:{status_port}/api/status"
        try:
            async with async_get_clientsession(self.hass).get(url, timeout=TIMEOUT) as response:
                response.raise_for_status()
                status = await response.json()
            return [
                {**g, "port": int(g["port"])}
                for g in status["gateways"]
                if isinstance(g, dict) and "port" in g
            ]
        except (aiohttp.ClientError, TimeoutError, KeyError, TypeError, ValueError):
            return None

    async def async_step_reconfigure_proxy_gateway(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Which gateway of the app (its port) this entry talks to."""
        device = self._get_reconfigure_entry().data.get(CONF_DEVICE, {})
        found = self._proxy_gateways
        current = str(device.get(CONF_PORT)) if device.get(CONF_HOST) == found["host"] else None
        return await self._async_proxy_gateway("reconfigure_proxy_gateway", user_input, current)

    async def async_step_proxy_app_gateway(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Which gateway of the app (its port) the new entry talks to."""
        return await self._async_proxy_gateway("proxy_app_gateway", user_input, None)

    async def _async_proxy_gateway(
        self, step_id: str, user_input: dict[str, Any] | None, current: str | None
    ) -> ConfigFlowResult:
        found = self._proxy_gateways
        gateways = {str(g["port"]): g for g in found["list"]}
        if user_input is not None:
            gateway = gateways[user_input[CONF_PORT]]
            self._proxy = {
                "host": found["host"],
                "status_port": found["status_port"],
                "replay": True,
                **gateway,
            }
            self._connection = TcpConnection(found["host"], gateway["port"])
            model = MODELS.get(str(gateway.get("model", "")))
            if model is not None and model.protocol.value == (gateway.get("protocol") or "esp2"):
                return await self.async_step_proxy_confirm({CONF_MODEL: model.key})
            return await self.async_step_proxy_confirm()
        options = [
            SelectOptionDict(
                value=port,
                label=" · ".join(
                    str(part)
                    for part in (g["port"], g.get("name") or found["host"], g.get("base_id"))
                    if part
                ),
            )
            for port, g in gateways.items()
        ]
        return self.async_show_form(
            step_id=step_id,
            data_schema=vol.Schema(
                {
                    vol.Required(
                        CONF_PORT, default=current if current in gateways else options[0]["value"]
                    ): SelectSelector(
                        SelectSelectorConfig(options=options, mode=SelectSelectorMode.LIST)
                    )
                }
            ),
        )

    async def async_step_zeroconf(self, discovery_info: ZeroconfServiceInfo) -> ConfigFlowResult:
        """A PioTek MGW-ETH announced itself (_bsc-sc-socket._tcp)."""
        model = MODELS["mgw_eth"]
        host = discovery_info.host
        port = discovery_info.port or model.default_port or 0
        names = _announced_names(discovery_info)
        for entry in self._async_current_entries(include_ignore=False):
            device = entry.data.get(CONF_DEVICE, {})
            if device.get("type") == "tcp" and _normal_host(device.get(CONF_HOST)) in names:
                return self.async_abort(reason="already_configured")
        # the MGW-ETH serves one connection: one the Device Proxy app holds is not offered again
        if any(
            e.data.get(CONF_MODEL) == model.key
            and (e.options.get(CONF_PROXY_REPLAY) or CONF_PROXY_STATUS_PORT in e.data)
            for e in self._async_current_entries(include_ignore=False)
        ):
            return self.async_abort(reason="already_configured")
        # until the base ID is known, the host identifies the discovery (and its "ignore")
        await self.async_set_unique_id(f"zeroconf_{host}")
        self._abort_if_unique_id_configured()
        connection = TcpConnection(host, port)
        known = [
            e
            for e in self._async_current_entries(include_ignore=False)
            if e.data.get(CONF_MODEL) == model.key
        ]
        if (moved := await self._async_moved_gateway(model, connection, known)) is not None:
            return moved
        self._model = model
        self._connection = connection
        self.context["title_placeholders"] = {"name": f"{model.name} ({host})"}
        return await self.async_step_zeroconf_confirm()

    async def _async_moved_gateway(
        self,
        model: GatewayModel,
        connection: TcpConnection,
        candidates: list[ConfigEntry],
        data_updates: dict[str, Any] | None = None,
    ) -> ConfigFlowResult | None:
        """discovery-update-info: a known gateway at a new address updates its entry.

        Reads the base ID at the announced address; when it is a configured gateway's, that
        entry gets the new address (and data_updates) and reloads, no confirmation needed.
        """
        if not candidates or not model.reads_base_id:
            return None
        try:
            base_id = await probe_gateway(model, connection)
        except (CannotConnect, TimeoutError):
            return None
        if base_id is None or not is_valid_base_id(base_id):
            return None
        for entry in candidates:
            if _base_part(entry) == format_id(base_id) and not _is_connected(entry):
                _LOGGER.info("%s moved to %s", entry.title, connection)
                new = {CONF_DEVICE: connection.as_dict(), **(data_updates or {})}
                return self._async_update_and_reload(
                    entry, data={**entry.data, **new}, reason="already_configured"
                )
        return None

    async def async_step_hassio(self, discovery_info: HassioServiceInfo) -> ConfigFlowResult:
        """The Device Proxy app announced its gateways.

        Each gateway carries name, port, protocol and optionally the model key ("fam_usb" ...).

        The Supervisor keeps one message per app and service, so the app lists all gateways
        in one message; this flow takes the first unconfigured one and starts a flow of its
        own for each further one. A gateway that was set up through the app before and now
        comes under another address (the app installed again, from another repository) keeps
        its entry: it is found by its base ID and gets the new address.
        """
        config = dict(discovery_info.config)
        try:
            host = str(config["host"])
            gateways = [{**g, "port": int(g["port"])} for g in config.pop("gateways", [])]
            status_port = int(config["status_port"]) if config.get("status_port") else None
        except (KeyError, TypeError, ValueError):
            return self.async_abort(reason="invalid_discovery_info")
        configured = {
            (
                entry.data.get(CONF_DEVICE, {}).get(CONF_HOST),
                entry.data.get(CONF_DEVICE, {}).get(CONF_PORT),
            )
            for entry in self._async_current_entries(include_ignore=False)
        }
        gateways = [g for g in gateways if (host, g["port"]) not in configured]
        if not gateways:
            return self.async_abort(reason="already_configured")
        for extra in gateways[1:]:
            discovery_flow.async_create_flow(
                self.hass,
                DOMAIN,
                {"source": SOURCE_HASSIO},
                HassioServiceInfo(
                    config={**config, "gateways": [extra]},
                    name=discovery_info.name,
                    slug=discovery_info.slug,
                    uuid=discovery_info.uuid,
                ),
            )
        gateway = gateways[0]
        port = gateway["port"]
        await self.async_set_unique_id(f"proxy_{host}_{port}")
        self._abort_if_unique_id_configured()
        # a gateway of the app on another port (the app's port options changed), or one
        # that came through the app under another address before
        through_app = [
            e
            for e in self._async_current_entries(include_ignore=False)
            if e.data.get(CONF_DEVICE, {}).get(CONF_HOST) == host
            or e.options.get(CONF_PROXY_REPLAY)
            or CONF_PROXY_STATUS_PORT in e.data
        ]
        probe = next(
            (
                m
                for m in MODELS.values()
                if m.reads_base_id and m.protocol == (gateway.get("protocol") or "esp2")
            ),
            None,
        )
        if probe is None:  # a protocol this version does not know
            return self.async_abort(reason="invalid_discovery_info")
        connection = TcpConnection(host, port)
        updates = {CONF_PROXY_STATUS_PORT: status_port} if status_port else {}
        moved = await self._async_moved_gateway(probe, connection, through_app, updates)
        if moved is not None:
            return moved
        self._proxy = {**config, **gateway}
        self._connection = TcpConnection(host, port)
        self.context["title_placeholders"] = {"name": f"{gateway.get('name', host)} (Device Proxy)"}
        # an app that names the model needs no question; a model of the other protocol is ignored
        model = MODELS.get(str(gateway.get("model", "")))
        if model is not None and model.protocol.value == (gateway.get("protocol") or "esp2"):
            return await self.async_step_proxy_confirm({CONF_MODEL: model.key})
        return await self.async_step_proxy_confirm()

    async def async_step_integration_discovery(
        self, discovery_info: dict[str, Any]
    ) -> ConfigFlowResult:
        """The card of a gateway that heard unknown senders (discovery.py)."""
        entry = self.hass.config_entries.async_get_entry(discovery_info["entry_id"])
        if entry is None or getattr(entry, "runtime_data", None) is None or not pending(entry):
            return self.async_abort(reason="no_discovered")
        await self.async_set_unique_id(card_unique_id(entry))
        self._abort_if_unique_id_configured()
        self._gateway_entry = entry
        self.context["title_placeholders"] = {
            "name": card_title(self.hass, entry, len(pending(entry)))
        }
        return await self.async_step_discovered_senders()

    async def async_step_discovered_senders(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Pick a heard sender or hide it; a picked sender waits for "Add device" at the gateway."""
        entry = self._gateway_entry
        assert entry is not None
        if getattr(entry, "runtime_data", None) is None:
            return self.async_abort(reason="no_discovered")
        heard, options = sender_options(self.hass, entry)
        if not heard:
            return self.async_abort(reason="no_discovered")
        gateway_page = f"/config/integrations/integration/{DOMAIN}#config_entry={entry.entry_id}"
        hub = entry.runtime_data.hub
        if user_input is not None:
            picked = heard.get(user_input[CONF_DEVICE_ID])
            if picked is None:
                return self.async_abort(reason="no_discovered")
            if user_input.get(CONF_HIDE):
                hidden = hub.hidden.get(entry.entry_id, set())
                # no card refresh while the list is open: it would replace this very dialog
                await async_set_hidden(
                    self.hass, entry, {*hidden, picked.sender}, refresh=len(heard) == 1
                )
                if len(heard) > 1:
                    return await self.async_step_discovered_senders()
                return self.async_abort(reason="sender_hidden")
            # the same hand-over as the panel's "add as device": "Add device" goes straight to it
            hub.handed_over = (picked.sender, time.monotonic())
            return self.async_abort(
                reason="discovered_picked",
                description_placeholders={
                    "name": entry.title,
                    "url": gateway_page,
                    "sender": format_id(picked.sender),
                },
            )
        mode = SelectSelectorMode.LIST if len(options) <= 6 else SelectSelectorMode.DROPDOWN
        return self.async_show_form(
            step_id="discovered_senders",
            data_schema=vol.Schema(
                {
                    vol.Required(CONF_DEVICE_ID, default=options[0]["value"]): SelectSelector(
                        SelectSelectorConfig(options=options, mode=mode)
                    ),
                    vol.Required(CONF_HIDE, default=False): BooleanSelector(),
                }
            ),
            description_placeholders={"name": entry.title, "count": str(len(heard))},
        )

    async def async_step_proxy_confirm(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Which gateway model sits behind the proxy (its protocol narrows the choice)."""
        assert self._proxy is not None and self._connection is not None
        errors: dict[str, str] = {}
        if user_input is not None:
            self._model = MODELS[user_input[CONF_MODEL]]
            result = await self._async_test_connection(errors)
            if result is not None:
                return result
        announced = self._proxy.get("protocol")
        if announced in ("esp2", "esp3"):
            protocol = Protocol.ESP3 if announced == "esp3" else Protocol.ESP2
            models = [key for key, model in MODELS.items() if model.protocol is protocol]
        elif self.source == SOURCE_RECONFIGURE:  # the app's status does not name the protocol
            bus = MODELS[self._get_reconfigure_entry().data[CONF_MODEL]].bus
            models = [key for key, model in MODELS.items() if model.bus == bus]
        else:
            models = [key for key, model in MODELS.items() if model.protocol is Protocol.ESP2]
        name = str(self._proxy.get("name", "")).lower().replace("-", "").replace(" ", "")
        guess = next((k for k in models if k.replace("_", "") in name), models[0])
        return self.async_show_form(
            step_id="proxy_confirm",
            data_schema=vol.Schema(
                {
                    vol.Required(CONF_MODEL, default=guess): SelectSelector(
                        SelectSelectorConfig(
                            options=models,
                            translation_key=CONF_MODEL,
                            mode=SelectSelectorMode.DROPDOWN,
                        )
                    )
                }
            ),
            errors=errors,
            description_placeholders={
                "name": str(self._proxy.get("name", "")),
                "connection": str(self._connection),
            },
        )

    async def async_step_zeroconf_confirm(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        assert self._model is not None and self._connection is not None
        errors: dict[str, str] = {}
        if user_input is not None:
            result = await self._async_test_connection(errors)
            if result is not None:
                return result
        return self.async_show_form(
            step_id="zeroconf_confirm",
            errors=errors,
            description_placeholders={
                "model": self._model.name,
                "connection": str(self._connection),
            },
        )

    async def async_step_connection(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """USB gateways: direct or via ser2net."""
        return self.async_show_menu(
            step_id="connection",
            menu_options=["serial", "tcp"],
            description_placeholders={"proxy_url": PROXY_APP_URL},
        )

    async def async_step_serial(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        assert self._model is not None
        errors: dict[str, str] = {}
        if user_input is not None:
            baudrate = self._model.baudrate or int(user_input[CONF_BAUDRATE])
            self._connection = SerialConnection(user_input[CONF_PATH], baudrate)
            result = await self._async_test_connection(errors)
            if result is not None:
                return result
        schema: dict[Any, Any] = {vol.Required(CONF_PATH): SerialPortSelector()}
        if self._model.baudrate is None:
            schema[vol.Required(CONF_BAUDRATE, default="57600")] = SelectSelector(
                SelectSelectorConfig(options=[str(b) for b in BAUDRATES])
            )
        return self.async_show_form(
            step_id="serial",
            data_schema=self.add_suggested_values_to_schema(
                vol.Schema(schema), user_input or self._suggested
            ),
            errors=errors,
            description_placeholders={"model": self._model.name},
        )

    async def async_step_tcp(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        assert self._model is not None
        errors: dict[str, str] = {}
        if user_input is not None:
            self._connection = TcpConnection(user_input[CONF_HOST], int(user_input[CONF_PORT]))
            result = await self._async_test_connection(errors)
            if result is not None:
                return result
        port_key = (
            vol.Required(CONF_PORT, default=self._model.default_port)
            if self._model.default_port
            else vol.Required(CONF_PORT)
        )
        schema = vol.Schema(
            {
                vol.Required(CONF_HOST): TextSelector(),
                port_key: NumberSelector(
                    NumberSelectorConfig(min=1, max=65535, mode=NumberSelectorMode.BOX)
                ),
            }
        )
        baudrate = self._model.baudrate or 57600
        return self.async_show_form(
            step_id="tcp" if self._model.usb else "network",
            data_schema=self.add_suggested_values_to_schema(schema, user_input or self._suggested),
            errors=errors,
            description_placeholders={"model": self._model.name, "baudrate": str(baudrate)},
        )

    async def async_step_network(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Network gateways (MGW-ETH, Symcon) use the TCP step under their own wording."""
        return await self.async_step_tcp(user_input)

    async def async_step_base_id(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        assert self._model is not None
        errors: dict[str, str] = {}
        if user_input is not None:
            try:
                base_id = parse_id(user_input[CONF_BASE_ID])
            except ValueError:
                base_id = None
            if base_id is not None and is_valid_base_id(base_id):
                return await self._async_create(base_id)
            errors[CONF_BASE_ID] = "invalid_base_id"
        return self.async_show_form(
            step_id="base_id",
            data_schema=self.add_suggested_values_to_schema(
                vol.Schema({vol.Required(CONF_BASE_ID): TextSelector()}), user_input
            ),
            errors=errors,
            description_placeholders={"model": self._model.name},
        )

    async def _async_test_connection(self, errors: dict[str, str]) -> ConfigFlowResult | None:
        assert self._model is not None and self._connection is not None
        try:
            base_id = await probe_gateway(self._model, self._connection)
        except CannotConnect as err:
            _LOGGER.debug("Cannot connect to %s: %s", self._connection, err)
            errors["base"] = "cannot_connect"
            return None
        if base_id is None or not is_valid_base_id(base_id):
            base_id = await self._async_proxy_base_id() or base_id
        if base_id is not None and is_valid_base_id(base_id):
            return await self._async_create(base_id)
        if self.source == SOURCE_RECONFIGURE:  # FAM14 or silent: keep the stored base ID
            return self._async_update_connection()
        if base_id is not None:
            _LOGGER.warning("%s reported an invalid base ID %s", self._model.name, hex(base_id))
        return await self.async_step_base_id()

    async def _async_proxy_base_id(self) -> int | None:
        """A gateway behind the Device Proxy that did not answer the read: the app knows it."""
        if self._proxy is None:
            return None
        port = self._proxy.get("status_port") or DEFAULT_STATUS_PORT
        url = f"http://{self._proxy['host']}:{port}/api/status"
        try:
            async with async_get_clientsession(self.hass).get(url, timeout=TIMEOUT) as response:
                status = await response.json()
            gateway = next(g for g in status["gateways"] if g["port"] == self._proxy["port"])
            base_id = parse_id(str(gateway["base_id"]))
        except (aiohttp.ClientError, TimeoutError, KeyError, TypeError, ValueError, StopIteration):
            return None
        return base_id if is_valid_base_id(base_id) else None

    async def _async_create(self, base_id: int) -> ConfigFlowResult:
        assert self._model is not None
        if self.source == SOURCE_RECONFIGURE:
            if _base_part(self._get_reconfigure_entry()) != format_id(base_id):
                return self.async_abort(reason="wrong_gateway")
            return self._async_update_connection()
        self._base_id = base_id
        same = [
            e
            for e in self._async_current_entries(include_ignore=False)
            if _base_part(e) == format_id(base_id)
        ]
        if same and not self._same_base_id_ok:
            return await self.async_step_same_base_id()
        # a second gateway with the same base ID gets "<base ID>#2", "#3" ...
        taken = {e.unique_id for e in self._async_current_entries()}
        unique_id, number = format_id(base_id), 2
        while unique_id in taken:
            unique_id = f"{format_id(base_id)}#{number}"
            number += 1
        await self.async_set_unique_id(unique_id, raise_on_progress=False)
        self._abort_if_unique_id_configured()
        if self._model.bus:
            return await self.async_step_bus_group()
        return self._async_create_entry()

    async def async_step_same_base_id(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Another gateway already has this base ID: add this one anyway (e.g. a second radio)."""
        if user_input is not None:
            self._same_base_id_ok = True
            return await self._async_create(self._base_id)
        others = ", ".join(
            e.title
            for e in self._async_current_entries(include_ignore=False)
            if _base_part(e) == format_id(self._base_id)
        )
        return self.async_show_form(
            step_id="same_base_id",
            data_schema=vol.Schema({}),
            description_placeholders={"base_id": format_id(self._base_id), "gateways": others},
        )

    @callback
    def _async_update_connection(self) -> ConfigFlowResult:
        """Through the app the entry gets its proxy settings, connected directly it loses them."""
        assert self._connection is not None and self._model is not None
        entry = self._get_reconfigure_entry()
        data = {k: v for k, v in entry.data.items() if k != CONF_PROXY_STATUS_PORT}
        options = {k: v for k, v in entry.options.items() if k != CONF_PROXY_REPLAY}
        data |= {CONF_MODEL: self._model.key, CONF_DEVICE: self._connection.as_dict()}
        if self._proxy is not None:
            data[CONF_PROXY_STATUS_PORT] = int(self._proxy["status_port"])
            options[CONF_PROXY_REPLAY] = True  # telegrams missed during restarts
        return self._async_update_and_reload(entry, data=data, options=options)

    @callback
    def _async_update_and_reload(
        self,
        entry: ConfigEntry,
        *,
        data: Mapping[str, Any],
        options: Mapping[str, Any] | None = None,
        reason: str | None = None,
    ) -> ConfigFlowResult:
        """Update the entry and reload it once, also when nothing changed.

        A loaded entry has the update listener that reloads it on every change; Home Assistant
        does not want a reload from the flow beside it. Without one (setup failed or retries)
        the flow reloads.
        """
        kwargs: dict[str, Any] = {"data": data}
        if options is not None:
            kwargs["options"] = options
        if reason is not None:
            kwargs["reason"] = reason
        if not entry.update_listeners:
            return self.async_update_reload_and_abort(entry, **kwargs)
        unchanged = entry.data == data and (options is None or entry.options == options)
        result = self.async_update_and_abort(entry, **kwargs)
        if unchanged:  # the listener only hears of changes
            self.hass.config_entries.async_schedule_reload(entry.entry_id)
        return result

    async def async_step_bus_group(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Bus gateways: on the same RS485 bus as an existing one?"""
        groups = self._bus_groups()
        if user_input is None and groups:
            options = [
                SelectOptionDict(value=key, label=", ".join(titles))
                for key, titles in groups.items()
            ]
            options.append(SelectOptionDict(value=NEW_BUS_GROUP, label=NEW_BUS_GROUP))
            return self.async_show_form(
                step_id="bus_group",
                data_schema=vol.Schema(
                    {
                        vol.Required(CONF_BUS_GROUP, default=next(iter(groups))): SelectSelector(
                            SelectSelectorConfig(
                                options=options,
                                translation_key=CONF_BUS_GROUP,
                                mode=SelectSelectorMode.LIST,
                            )
                        )
                    }
                ),
            )
        choice = (user_input or {}).get(CONF_BUS_GROUP, NEW_BUS_GROUP)
        if choice == NEW_BUS_GROUP:
            return self._async_create_entry(bus_group=uuid4().hex[:8], joins_group=False)
        return self._async_create_entry(bus_group=choice, joins_group=True)

    def _bus_groups(self) -> dict[str, list[str]]:
        groups: dict[str, list[str]] = {}
        for entry in self._async_current_entries(include_ignore=False):
            if group := entry.data.get(CONF_BUS_GROUP):
                groups.setdefault(group, []).append(entry.title)
        return groups

    @callback
    def _async_create_entry(
        self, bus_group: str | None = None, joins_group: bool = False
    ) -> ConfigFlowResult:
        assert self._model is not None and self._connection is not None
        self._data = {
            CONF_MODEL: self._model.key,
            CONF_DEVICE: self._connection.as_dict(),
            CONF_BASE_ID: format_id(self._base_id),
        }
        self._options = {
            CONF_MESSAGE_DELAY: DEFAULT_MESSAGE_DELAY,
            CONF_GATEWAY_NUMBER: free_gateway_number(self.hass, None),
        }
        if self._proxy is not None and self._proxy.get("replay"):
            self._options[CONF_PROXY_REPLAY] = True  # telegrams missed during restarts
        if self._proxy is not None and self._proxy.get("status_port"):
            self._data[CONF_PROXY_STATUS_PORT] = int(self._proxy["status_port"])
        if bus_group is not None:
            self._data[CONF_BUS_GROUP] = bus_group
            # A FAM14 next to another bus gateway is only needed for failover and import.
            on_demand = self._model.key == "fam14" and joins_group
            self._options[CONF_MODE] = MODE_ON_DEMAND if on_demand else MODE_ALWAYS
        return self._async_show_name()

    def _model_name(self) -> str:
        assert self._model is not None
        return self._model.name

    def _default_name(self) -> str:
        """Behind the Device Proxy the hardware can be swapped (main/fallback), so its model
        must not end up in device name and entity IDs: a neutral, numbered name instead."""
        if self._proxy is None:
            return self._model_name()
        taken = {e.title for e in self._async_current_entries(include_ignore=False)}
        name, number = "EnOcean Gateway", 1
        while name in taken:
            number += 1
            name = f"EnOcean Gateway {number}"
        return name

    @callback
    def _async_show_name(self) -> ConfigFlowResult:
        return self.async_show_form(
            step_id="name",
            data_schema=vol.Schema(
                {vol.Required(CONF_NAME, default=self._default_name()): TextSelector()}
            ),
            description_placeholders={"base_id": format_id(self._base_id)},
        )

    async def async_step_name(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """Last step: the gateway's name, shown on the integration page and its device."""
        if user_input is None:
            return self._async_show_name()
        return self.async_create_entry(
            title=user_input[CONF_NAME].strip() or self._default_name(),
            data=self._data,
            options=self._options,
        )

    @staticmethod
    @callback
    def async_get_options_flow(config_entry: ConfigEntry) -> EnOceanEltakoOptionsFlow:
        return EnOceanEltakoOptionsFlow()

    @classmethod
    @callback
    def async_get_supported_subentry_types(
        cls, config_entry: ConfigEntry
    ) -> dict[str, type[ConfigSubentryFlow]]:
        return dict(SUBENTRY_FLOWS)


class EnOceanEltakoOptionsFlow(OptionsFlow):
    """Settings (send spacing, discovery; bus gateways always vs on demand; ESP3 repeater;
    gateway prefix in entity IDs).

    Sender IDs, the takeover from the old eltako integration and after how many days unknown
    senders are forgotten live in the panel.

    No OptionsFlowWithReload: the entry's update listener reloads it on every change
    (subentries as well), and Home Assistant refuses the two together.
    """

    async def async_step_init(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        return self.async_show_menu(step_id="init", menu_options=["settings", "rename"])

    async def async_step_rename(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """Rename the gateway's entities to the scheme of the settings, after a preview."""
        errors: dict[str, str] = {}
        options = dict(self.config_entry.options)
        planned = planned_renames(self.hass, self.config_entry, options)
        if not planned:
            return self.async_abort(reason="nothing_to_rename")
        if user_input is not None:
            if user_input[CONF_CONFIRM_RENAME]:
                rename_entities(self.hass, self.config_entry, options)
                return self.async_create_entry(data=options)
            errors[CONF_CONFIRM_RENAME] = "confirm_rename"
        usage = await async_usage(self.hass, [old for old, _new in planned])
        places = {
            kind: sorted({str(p["name"]) for found in usage.values() for p in found[kind]})
            for kind in ("automation", "script", "scene", "dashboard")
        }
        return self.async_show_form(
            step_id="rename",
            data_schema=vol.Schema(
                {vol.Required(CONF_CONFIRM_RENAME, default=False): BooleanSelector()}
            ),
            errors=errors,
            description_placeholders={
                "count": str(len(planned)),
                "gateway": self.config_entry.title,
                "examples": "\n".join(f"- `{old}` → `{new}`" for old, new in planned[:3]),
                **{f"{kind}s": str(len(names)) for kind, names in places.items()},
                "places": ", ".join(n for names in places.values() for n in names) or "-",
            },
        )

    async def async_step_settings(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            data = {
                **user_input,
                CONF_MESSAGE_DELAY: int(user_input[CONF_MESSAGE_DELAY]),
                # set in the panel, kept as it is
                CONF_FORGET_DAYS: self.config_entry.options.get(
                    CONF_FORGET_DAYS, DEFAULT_FORGET_DAYS
                ),
                # assigned once (setup or migration), not editable
                CONF_GATEWAY_NUMBER: self.config_entry.options.get(
                    CONF_GATEWAY_NUMBER, free_gateway_number(self.hass, self.config_entry)
                ),
            }
            return self.async_create_entry(data=data)
        schema: dict[Any, Any] = {
            vol.Required(CONF_MESSAGE_DELAY, default=DEFAULT_MESSAGE_DELAY): NumberSelector(
                NumberSelectorConfig(
                    min=0, max=1000, step=1, unit_of_measurement="ms", mode=NumberSelectorMode.BOX
                )
            )
        }
        schema[vol.Required(CONF_DISCOVERY, default=True)] = BooleanSelector()
        if self.config_entry.data.get(CONF_DEVICE, {}).get("type") == "tcp":
            schema[vol.Required(CONF_PROXY_REPLAY, default=False)] = BooleanSelector()
        if MODELS[self.config_entry.data[CONF_MODEL]].bus:
            schema[vol.Required(CONF_MODE, default=MODE_ALWAYS)] = SelectSelector(
                SelectSelectorConfig(
                    options=[MODE_ALWAYS, MODE_ON_DEMAND],
                    translation_key=CONF_MODE,
                    mode=SelectSelectorMode.LIST,
                )
            )
        if MODELS[self.config_entry.data[CONF_MODEL]].protocol is Protocol.ESP3:
            schema[vol.Required(CONF_REPEATER, default=REPEATER_UNCHANGED)] = SelectSelector(
                SelectSelectorConfig(
                    options=[REPEATER_UNCHANGED, *REPEATER_LEVELS],
                    translation_key=CONF_REPEATER,
                    mode=SelectSelectorMode.LIST,
                )
            )
        schema[vol.Required(CONF_ENTITY_PREFIX, default=False)] = BooleanSelector()
        suggested = {**self.config_entry.options, **(user_input or {})}
        return self.async_show_form(
            step_id="settings",
            data_schema=self.add_suggested_values_to_schema(vol.Schema(schema), suggested),
            errors=errors,
        )
