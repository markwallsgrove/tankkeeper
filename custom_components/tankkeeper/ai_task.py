"""TankKeeper's Cloud AI task entity: review comments and photo checks through TankKeeper Cloud."""

from json import JSONDecodeError
from typing import override

from homeassistant.components import ai_task, conversation
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
from homeassistant.util.json import json_loads

from .cloud import CloudLink
from .cloud_llm import CloudLLMEntity, cloud_error
from .const import CONF_CLOUD, DOMAIN
from .service import TankkeeperService

PARALLEL_UPDATES = 0
# The cloud's ledger shows each call by feature. A task TankKeeper does not name is "task".
FEATURES = {f"{DOMAIN} review": "review", f"{DOMAIN} photo check": "photo_check"}


async def async_setup_entry(
    hass: HomeAssistant,
    entry: ConfigEntry[TankkeeperService],
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Add the Cloud AI task entity while TankKeeper Cloud is linked."""
    if (link := CloudLink.from_json(entry.data.get(CONF_CLOUD))) is not None:
        async_add_entities([CloudTaskEntity(entry, link)])


class CloudTaskEntity(ai_task.AITaskEntity, CloudLLMEntity):
    """Generates data through TankKeeper Cloud, on the review model."""

    _attr_translation_key = "cloud_task"
    _attr_supported_features = (
        ai_task.AITaskEntityFeature.GENERATE_DATA | ai_task.AITaskEntityFeature.SUPPORT_ATTACHMENTS
    )

    def __init__(self, entry: ConfigEntry[TankkeeperService], link: CloudLink) -> None:
        """Bind the entity to the tank and its link."""
        CloudLLMEntity.__init__(self, entry, link, "cloud_task")

    @override
    async def _async_generate_data(
        self, task: ai_task.GenDataTask, chat_log: conversation.ChatLog
    ) -> ai_task.GenDataTaskResult:
        """Answer the task, as JSON when it has a structure."""
        model = self._service.claude().review_model
        answer = await self._async_answer(chat_log, FEATURES.get(task.name, "task"), model, task.structure)
        text = answer.content or ""
        if task.structure is None:
            return ai_task.GenDataTaskResult(conversation_id=chat_log.conversation_id, data=text)
        try:
            data = json_loads(text)
        except JSONDecodeError as err:
            raise cloud_error("Claude's answer is not JSON") from err
        return ai_task.GenDataTaskResult(conversation_id=chat_log.conversation_id, data=data)
