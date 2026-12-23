"""Shared fixtures for EnOcean Eltako tests."""

from unittest.mock import PropertyMock, patch

import pytest
from homeassistant.data_entry_flow import FlowManager


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(enable_custom_integrations):
    """Enable loading of custom_components."""


@pytest.fixture(autouse=True)
def fold_fields_like_the_form(monkeypatch):
    """Tests give a device form's fields flat; the form has the rarer ones in a section.

    The frontend always sends that section, so it is sent here too, with its fields moved in.
    """
    original = FlowManager.async_configure

    async def configure(self, flow_id, user_input=None):
        flow = self._progress.get(flow_id)
        schema = ((flow and flow.cur_step) or {}).get("data_schema")
        if user_input is not None and schema is not None and "next_step_id" not in user_input:
            for key, value in schema.schema.items():
                if str(key) == "more_settings" and str(key) not in user_input:
                    inner = {str(k) for k in value.schema.schema}
                    user_input = {
                        **{k: v for k, v in user_input.items() if k not in inner},
                        str(key): {k: v for k, v in user_input.items() if k in inner},
                    }
        return await original(self, flow_id, user_input)

    monkeypatch.setattr(FlowManager, "async_configure", configure)


@pytest.fixture
def enable_all_entities():
    """Also set up the entities that are disabled by default."""
    with patch(
        "homeassistant.helpers.entity.Entity.entity_registry_enabled_default",
        new_callable=PropertyMock,
        return_value=True,
    ):
        yield
