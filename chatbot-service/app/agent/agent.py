"""Agent cho câu tự do (Giải pháp kỹ thuật §8.7, §11.3, §11.4): LangChain create_agent với model nền qua Ollama trên Colab.

Không tự dựng graph LangGraph. Bốn lớp ánh xạ vào tham số có sẵn: Data Schema = DTO của công cụ, State Schema = AgentChatState,
Context Schema = ChatContext (runtime context, không lưu checkpoint), Short-term Memory = checkpointer SQLite theo thread_id =
conversationId cùng cửa sổ ShortTermWindow.

Model lỗi kết nối, 401 của ngrok hoặc quá OLLAMA_TIMEOUT_SECONDS → ChatbotUnavailable: lượt dừng, không đổi dữ liệu (công cụ chỉ đọc).
Token hết hạn trong lúc gọi công cụ → SessionExpired sau khi lượt kết thúc gọn (lịch sử không bị dở dang).
"""

from __future__ import annotations

import asyncio
import logging
from typing import NotRequired

from langchain.agents import AgentState, create_agent
from langchain_core.language_models import BaseChatModel
from langchain_core.messages import AIMessage, HumanMessage
from langgraph.checkpoint.base import BaseCheckpointSaver

from app.agent.memory import ShortTermWindow
from app.agent.prompt import SYSTEM_PROMPT
from app.backend import SessionExpired
from app.config_tables import Tables
from app.schemas import ChatContext, ChatState, Intent, Stage, TurnResponse
from app.textnorm import Message
from app.turns import ChatbotUnavailable

log = logging.getLogger("chatbot.agent")

MAX_OPTIONS = 5
# Không gọi công cụ thì model chỉ được hỏi lại, từ chối, hoặc trả lời ngắn về kết quả đã có. Câu dài hơn ngưỡng này (thơ, bài viết,
# kiến thức chung) là đã ra ngoài phạm vi: thay bằng câu từ chối cố định. Chỉnh ngưỡng theo bộ kịch bản (§11.2).
MAX_FREE_REPLY_CHARS = 280
MAX_FREE_REPLY_LINES = 3


class AgentChatState(AgentState):
    """State Schema (§11.3.2) trên state của agent. Hội thoại của đường tắt lưu riêng ở ConversationStore."""

    intent: NotRequired[Intent]
    stage: NotRequired[Stage]
    slots: NotRequired[dict]
    missing_slots: NotRequired[list[str]]
    choices: NotRequired[list[dict]]


class LangChainAgent:
    def __init__(self, model: BaseChatModel, tools: list, checkpointer: BaseCheckpointSaver, timeout_seconds: float,
                 max_messages: int, tables: Tables) -> None:
        self._checkpointer = checkpointer
        self._timeout = timeout_seconds
        self._tables = tables
        self._fallback = tables.template("not_understood")
        self._graph = create_agent(
            model=model,
            tools=tools,
            system_prompt=SYSTEM_PROMPT,
            middleware=[ShortTermWindow(max_messages)],
            state_schema=AgentChatState,
            context_schema=ChatContext,
            checkpointer=checkpointer,
        )

    async def run(self, context: ChatContext, state: ChatState, text: str) -> tuple[TurnResponse, ChatState]:
        context.turn.previous = state
        try:
            result = await asyncio.wait_for(
                self._graph.ainvoke(
                    {"messages": [HumanMessage(text)]},
                    config={"configurable": {"thread_id": context.conversation_id}},
                    context=context,
                ),
                timeout=self._timeout,
            )
        except SessionExpired:
            raise
        except Exception as error:  # model/ngrok/Colab: không đoán, dừng lượt (§11.7.5)
            log.info("Model không trả lời: %s", type(error).__name__)
            raise ChatbotUnavailable from error

        turn = context.turn
        if turn.session_expired:
            raise SessionExpired(401)

        # Công cụ return_direct: bệnh nhân nhận câu mẫu của công cụ (không qua model lần hai). Không gọi công cụ: lời của model.
        # Model trả rỗng (model nhỏ không hiểu câu): câu "chưa hiểu" kèm gợi ý, không đoán.
        free_text = "" if turn.replies else _last_ai_text(result["messages"])
        if free_text and (len(free_text) > MAX_FREE_REPLY_CHARS or free_text.count("\n") >= MAX_FREE_REPLY_LINES):
            log.info("Thay câu trả lời dài không qua công cụ (%d ký tự) bằng câu từ chối", len(free_text))
            free_text = self._tables.template("out_of_scope_free")
        about_record = Message.of(free_text).any(self._tables.record_words)
        if about_record:
            log.info("Thay lời model nói về chẩn đoán hoặc kết quả bằng câu mẫu")
            free_text = self._tables.template("record_free")
        reply = "\n".join(turn.replies) or free_text or self._fallback
        intent = turn.intents[-1] if turn.intents else None
        suggestions = []
        if about_record:
            suggestions = ["VIEW_VISIT_HISTORY"]
        elif reply == self._fallback:
            suggestions = ["SEARCH_SLOTS", "VIEW_APPOINTMENTS", "SUGGEST_SPECIALTY"]
        response = TurnResponse(reply=reply, intent=intent, options=turn.options[:MAX_OPTIONS], proposal=turn.proposal,
                                suggestions=suggestions)
        # Không gọi công cụ (hỏi thêm về danh sách vừa hiện): giữ State để "chọn 2" ở lượt sau vẫn hiểu được.
        new_state: ChatState = turn.state or state
        return response, new_state

    async def forget(self, conversation_id: str) -> None:
        """Xóa Short-term Memory khi cuộc trò chuyện bị đóng hoặc hết hạn (§11.4.1)."""
        await self._checkpointer.adelete_thread(conversation_id)


def _last_ai_text(messages: list) -> str:
    for message in reversed(messages):
        if isinstance(message, AIMessage) and not message.tool_calls:
            content = message.content if isinstance(message.content, str) else ""
            return content.strip()
    return ""
