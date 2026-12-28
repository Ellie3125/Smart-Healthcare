import React, { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowDown, ArrowUp, Bot, CalendarPlus, PhoneCall, RotateCcw } from 'lucide-react';
import { assistantApi, type ChatTurnBody } from '../../api/assistantApi';
import { patientGet } from '../../shared/lib/http';
import { Banner, Button, Select, Skeleton, useToast } from '../../shared/ui';
import { extractPatientError } from '../../shared/lib/errors';
import { loadChat, saveChat, withResult } from './chatStorage';
import { EncounterResult } from './EncounterResult';
import { ProposalCard } from './ProposalCard';
import type { ChatMessage, ChatOption, ChatProposal, ChatSuggestionCode, ChatTurnReply } from '../../types/assistant';

interface ProfileMini {
  patientId: string;
  fullName: string;
  relationship: string;
}

/** Nhãn nút gợi ý; mã trùng intent của chatbot (contract §6.2). */
const SUGGESTION_LABELS: Record<ChatSuggestionCode, string> = {
  SEARCH_SLOTS: 'Tìm lịch khám',
  NEXT_STEP: 'Giờ tôi phải làm gì',
  VIEW_APPOINTMENTS: 'Xem lịch của tôi',
  VIEW_TICKET: 'Xem vé',
  VIEW_EXAM_PAYMENT: 'Thanh toán khám',
  VIEW_VISIT_HISTORY: 'Xem kết quả khám',
  RESCHEDULE: 'Đổi lịch',
  CANCEL: 'Hủy lịch',
  SUGGEST_SPECIALTY: 'Tôi nên khám khoa nào',
};
const ALL_SUGGESTIONS = Object.keys(SUGGESTION_LABELS) as ChatSuggestionCode[];
const PAGE_PATHS = { TODAY_JOURNEY: '/today-journey', CLS_PAYMENTS: '/cls-payments' };
const TEXT_MAX_LENGTH = 1000;

const WELCOME =
  'Xin chào! Mình là trợ lý Smart Healthcare. Bạn cứ gõ như nói chuyện, ví dụ “da liễu sớm nhất tuần này, dưới 200 nghìn”, ' +
  '“đặt khám cho con tôi ngày mai”, “giờ tôi phải làm gì”. Mình cũng giúp đổi, hủy lịch, xem vé, phí khám, kết quả khám và gợi ý chuyên khoa. ' +
  'Mình không chẩn đoán bệnh; lịch chỉ thay đổi khi bạn bấm nút trên thẻ xác nhận.';
const UNAVAILABLE_REPLY =
  'Trợ lý đang tạm ngưng. Bạn vẫn có thể đặt lịch và tra cứu trực tiếp trên web, hoặc thử lại sau ít phút.';

/** API chat chỉ trả mã lỗi (title = code); câu hiển thị do web giữ. */
const CHAT_ERROR_MESSAGES: Record<string, string> = {
  TOOMANYREQUESTS: 'Bạn gửi tin nhắn quá nhanh. Vui lòng thử lại sau ít phút.',
  PROFILENOTFOUND: 'Không tìm thấy hồ sơ bệnh nhân hoặc bạn không còn quyền đặt lịch cho hồ sơ này.',
  INVALIDINPUT: 'Tin nhắn không hợp lệ (tối đa 1000 ký tự).',
  SESSIONEXPIRED: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.',
};
const chatErrorMessage = (err: unknown) => {
  const error = extractPatientError(err);
  return { code: error.code, message: CHAT_ERROR_MESSAGES[error.code] ?? error.message };
};

let messageSeq = 0;
const nextId = (prefix: string) => `${prefix}-${Date.now()}-${++messageSeq}`;
const welcomeMessage = (): ChatMessage => ({ id: nextId('welcome'), role: 'assistant', content: WELCOME });

/**
 * P25 — Trợ lý trên web bệnh nhân (contract docs/api/chatbot.md §3, §6):
 * - Gọi API chat của .NET; mỗi cuộc trò chuyện gắn với một hồ sơ, đổi hồ sơ là mở cuộc mới
 * - `status.available=false` -> báo tạm ngưng, khóa ô nhập; nút gợi ý vẫn bấm được (đường tắt không cần model)
 * - Rời trang (thanh toán, xem vé) rồi quay lại vẫn còn cuộc trò chuyện (chatStorage)
 * - Đặt, đổi, hủy: thẻ xác nhận ngay trong khung chat (ProposalCard); chuyên khoa hỏi tiếp lịch khám
 * - Câu có dấu hiệu cấp cứu: hiện nút gọi 115, TUYỆT ĐỐI KHÔNG hiện nút đặt lịch
 */
export const ChatbotWorkspace: React.FC<{ compact?: boolean }> = ({ compact = false }) => {
  const { pushToast } = useToast();
  const [inputText, setInputText] = useState('');
  const [saved] = useState(loadChat);
  const [selectedProfileId, setSelectedProfileId] = useState(saved?.conversation.patientId ?? '');
  const [generation, setGeneration] = useState(0);
  const [messages, setMessages] = useState<ChatMessage[]>(() => saved?.messages ?? [welcomeMessage()]);
  const shownConversationId = useRef(saved?.conversation.conversationId);
  const keepMessages = useRef(false); // cuộc cũ hết hạn phía máy chủ: mở cuộc mới nhưng giữ nội dung đang hiện
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [atBottom, setAtBottom] = useState(true);

  const statusQuery = useQuery({
    queryKey: ['patient', 'chat-status'],
    queryFn: () => assistantApi.getChatStatus(),
    refetchInterval: 30_000,
  });

  const profilesQuery = useQuery({
    queryKey: ['patient', 'profiles'],
    queryFn: () => patientGet<ProfileMini[]>('/api/patient/profiles'),
  });
  const profiles = profilesQuery.data ?? [];
  const activeProfileId = (profiles.find((p) => p.patientId === selectedProfileId) ?? profiles[0])?.patientId ?? '';

  const conversationQuery = useQuery({
    queryKey: ['patient', 'chat-conversation', activeProfileId, generation],
    queryFn: () => assistantApi.openConversation(activeProfileId),
    enabled: Boolean(activeProfileId),
    initialData: generation === 0 && saved?.conversation.patientId === activeProfileId ? saved.conversation : undefined,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const conversationId = conversationQuery.data?.conversationId;

  // Cuộc trò chuyện mới (đổi hồ sơ hoặc bấm "Cuộc mới"): bắt đầu lại khung chat.
  useEffect(() => {
    if (!conversationId || conversationId === shownConversationId.current) return;
    shownConversationId.current = conversationId;
    if (!keepMessages.current) setMessages([welcomeMessage()]);
    keepMessages.current = false;
  }, [conversationId]);

  const conversation = conversationQuery.data;
  useEffect(() => {
    if (conversation) saveChat({ conversation, messages });
  }, [conversation, messages]);

  // Thẻ đặt lịch chuyển trang ngay khi xong, nên ghi cả vào bộ nhớ của tab chứ không chỉ vào state.
  const markDone = (messageId: string, proposal: ChatProposal, result: string) => {
    setMessages((prev) => withResult(prev, messageId, proposal, result));
    const stored = loadChat();
    if (stored) saveChat({ ...stored, messages: withResult(stored.messages, messageId, proposal, result) });
  };

  const loading = conversationQuery.isLoading || profilesQuery.isLoading;
  const scrollToBottom = () => {
    const box = scrollRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  };
  const isNewChat = !compact && messages.every((m) => m.id.startsWith('welcome'));
  // `loading`: quay lại trang thì khung chat chỉ có sau khi tải xong hồ sơ.
  useEffect(() => {
    if (!isNewChat) scrollToBottom();
  }, [messages, loading, isNewChat]);

  // Ô nhập cao dần theo nội dung.
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 160)}px`;
  }, [inputText]);

  const isUnavailable = statusQuery.data?.available === false;

  const startNewConversation = () => {
    if (conversationId) void assistantApi.closeConversation(conversationId).catch(() => undefined);
    setGeneration((g) => g + 1);
  };

  const sendMutation = useMutation({
    mutationFn: ({ body }: { body: ChatTurnBody; display: string }) =>
      assistantApi.sendChatTurn(conversationId!, body),
    onMutate: ({ display }) => {
      setMessages((prev) => [...prev, { id: nextId('u'), role: 'user', content: display }]);
    },
    onSuccess: (reply: ChatTurnReply, { body }) => {
      setMessages((prev) => [
        ...prev,
        {
          id: nextId('a'),
          role: 'assistant',
          content: reply.reply,
          patientId: body.patientId,
          proposal: reply.proposal,
          options: reply.options,
          suggestions: reply.suggestions,
          emergency: reply.emergency === true,
        },
      ]);
    },
    onError: (err) => {
      const error = chatErrorMessage(err);
      if (error.code === 'CHATBOTUNAVAILABLE') {
        setMessages((prev) => [...prev, { id: nextId('a'), role: 'assistant', content: UNAVAILABLE_REPLY }]);
        void statusQuery.refetch();
        return;
      }
      if (error.code === 'CONVERSATIONNOTFOUND') {
        pushToast('Cuộc trò chuyện đã hết hạn, đã mở cuộc mới. Bạn gửi lại giúp mình nhé.', 'info');
        keepMessages.current = true;
        setGeneration((g) => g + 1);
        return;
      }
      if (error.code === 'PROFILENOTFOUND') void profilesQuery.refetch();
      pushToast(error.message, 'danger');
    },
  });

  const canSend = Boolean(conversationId) && !sendMutation.isPending;

  // typed=false: câu do web tạo khi bấm lựa chọn (chuyên khoa, đổi lịch), đi đường tắt nên gửi được cả khi model tạm ngưng.
  const sendText = (text: string, typed = true) => {
    const trimmed = text.trim().slice(0, TEXT_MAX_LENGTH);
    if (!trimmed || !canSend || (typed && isUnavailable)) return;
    sendMutation.mutate({ body: { patientId: activeProfileId, text: trimmed }, display: trimmed });
    setInputText('');
  };

  const sendSuggestion = (code: ChatSuggestionCode) => {
    if (!canSend) return;
    sendMutation.mutate({ body: { patientId: activeProfileId, suggestion: code }, display: SUGGESTION_LABELS[code] });
  };

  const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
  // Vừa cảnh báo cấp cứu: không mời đặt lịch.
  const chips = (lastAssistant?.suggestions?.length ? lastAssistant.suggestions : ALL_SUGGESTIONS).filter(
    (code) => !(lastAssistant?.emergency && code === 'SEARCH_SLOTS'),
  );

  if (profilesQuery.isSuccess && profiles.length === 0) {
    return (
      <Banner tone="info" title="Chưa có hồ sơ bệnh nhân">
        Bạn cần tạo hồ sơ trước khi dùng trợ lý. <Link to="/profiles/new" className="font-semibold underline">Tạo hồ sơ</Link>
      </Banner>
    );
  }

  const column = compact ? '' : 'mx-auto w-full max-w-5xl px-4 sm:px-6';

  const suggestionButtons = (
    <div className={`flex gap-2 p-0.5 ${isNewChat ? 'flex-wrap justify-center' : compact ? 'flex-wrap' : 'overflow-x-auto sm:flex-wrap'}`}>
      {chips.map((code) => (
        <button
          key={code}
          type="button"
          disabled={!canSend}
          onClick={() => sendSuggestion(code)}
          className="shrink-0 rounded-full bg-surface-container-lowest px-3.5 py-2 text-xs font-medium text-on-surface ring-1 ring-outline-variant/40 transition-colors hover:bg-surface-container-low hover:text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-50"
        >
          {SUGGESTION_LABELS[code] ?? code}
        </button>
      ))}
    </div>
  );

  return (
    <div className={compact ? 'flex flex-col gap-3' : 'flex min-h-0 flex-1 flex-col'}>
      <div className={`flex flex-wrap items-center gap-2 ${compact ? '' : 'border-b border-outline-variant/20 px-4 py-2.5 sm:px-6'}`}>
        {compact ? null : (
          <h1 className="sr-only sm:not-sr-only sm:mr-auto sm:flex sm:items-center sm:gap-2 sm:text-base sm:font-semibold sm:text-on-surface">
            <Bot className="h-5 w-5 text-primary" aria-hidden="true" />
            Trợ lý hỗ trợ khám bệnh
          </h1>
        )}
        {profiles.length > 1 ? (
          <div className={`flex min-w-0 flex-1 items-center gap-2 ${compact ? '' : 'sm:flex-none'}`}>
            <span className={`whitespace-nowrap text-sm text-on-surface-variant ${compact ? 'hidden' : 'hidden sm:inline'}`} aria-hidden="true">
              Hỏi cho
            </span>
            <Select
              aria-label="Hỏi cho hồ sơ"
              value={activeProfileId}
              onChange={(e) => {
                setSelectedProfileId(e.target.value);
                setGeneration((g) => g + 1);
              }}
              options={profiles.map((p) => ({ value: p.patientId, label: `${p.fullName} (${p.relationship})` }))}
            />
          </div>
        ) : null}
        <Button
          size="sm"
          variant="outline"
          leftIcon={<RotateCcw className="h-4 w-4" />}
          onClick={startNewConversation}
          disabled={!conversationId || sendMutation.isPending}
        >
          Cuộc mới
        </Button>
      </div>

      {isUnavailable || conversationQuery.isError ? (
        <div className={`space-y-2 ${column} ${compact ? '' : 'pt-3'}`}>
          {isUnavailable ? (
            <Banner tone="warning" title="Trợ lý ảo tạm thời ngưng phục vụ">
              Trợ lý chỉ trả lời các nút gợi ý bên dưới. Bạn vẫn có thể đặt lịch trực tiếp qua danh sách bác sĩ.
            </Banner>
          ) : null}
          {conversationQuery.isError ? (
            <Banner tone="danger" title="Không mở được cuộc trò chuyện">
              {chatErrorMessage(conversationQuery.error).message}
            </Banner>
          ) : null}
        </div>
      ) : null}

      <div className={`relative ${compact ? '' : 'min-h-0 flex-1'}`}>
        <div
          ref={scrollRef}
          onScroll={(e) => {
            const box = e.currentTarget;
            setAtBottom(box.scrollHeight - box.scrollTop - box.clientHeight < 80);
          }}
          className={`overflow-y-auto overscroll-contain ${compact ? 'max-h-80' : 'h-full'}`}
          aria-live="polite"
        >
          <div className={`${column} ${compact ? 'space-y-4' : 'space-y-7 py-6'} ${isNewChat ? 'flex min-h-full flex-col justify-center' : ''}`}>
            {loading ? (
              <Skeleton rows={4} />
            ) : isNewChat ? (
              <div className="space-y-6 text-center">
                <h2 className="text-xl font-bold tracking-tight text-on-surface sm:text-3xl">Mình giúp gì được cho bạn?</h2>
                <p className="mx-auto max-w-2xl text-sm leading-6 text-on-surface-variant sm:text-[15px] sm:leading-7">{messages[0]?.content}</p>
                {suggestionButtons}
              </div>
            ) : (
              messages.map((msg) => (
                <MessageBubble
                  key={msg.id}
                  message={msg}
                  compact={compact}
                  nameOf={(patientId) => profiles.find((p) => p.patientId === patientId)?.fullName ?? ''}
                  onAsk={(text) => sendText(text, false)}
                  onDone={(proposal, result) => markDone(msg.id, proposal, result)}
                  disabled={!canSend}
                  modelUnavailable={isUnavailable}
                />
              ))
            )}
            {sendMutation.isPending ? (
              <p className="text-sm text-on-surface-variant motion-safe:animate-pulse" role="status">
                Trợ lý đang trả lời...
              </p>
            ) : null}
          </div>
        </div>
        {!compact && !atBottom ? (
          <button
            type="button"
            onClick={scrollToBottom}
            aria-label="Xuống tin mới nhất"
            className="absolute bottom-3 left-1/2 flex h-9 w-9 -translate-x-1/2 items-center justify-center rounded-full bg-surface-container-lowest text-primary shadow-md ring-1 ring-outline-variant/40 hover:bg-surface-container-low focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <ArrowDown className="h-4 w-4" aria-hidden="true" />
          </button>
        ) : null}
      </div>

      <div className={`space-y-2.5 ${column} ${compact ? '' : 'pb-4 pt-2'}`}>
        {isNewChat ? null : suggestionButtons}
        <form
          className="flex items-end gap-2 rounded-[1.75rem] bg-surface-container-lowest p-2 pl-5 shadow-sm ring-1 ring-outline-variant/50 focus-within:ring-2 focus-within:ring-primary"
          onSubmit={(e) => {
            e.preventDefault();
            sendText(inputText);
          }}
        >
          <label htmlFor={compact ? 'chat-input-widget' : 'chat-input-page'} className="sr-only">
            Nhập triệu chứng hoặc câu hỏi
          </label>
          <textarea
            ref={inputRef}
            id={compact ? 'chat-input-widget' : 'chat-input-page'}
            rows={1}
            disabled={isUnavailable || !conversationId}
            value={inputText}
            maxLength={TEXT_MAX_LENGTH}
            onChange={(e) => setInputText(e.target.value)}
            onKeyDown={(e) => {
              // isComposing: bộ gõ tiếng Việt đang ghép chữ, Enter lúc này chưa phải là gửi.
              if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              sendText(inputText);
            }}
            placeholder={isUnavailable ? 'Trợ lý đang bảo trì...' : 'Mô tả triệu chứng hoặc hỏi lịch khám...'}
            className={`min-w-0 flex-1 resize-none border-0 bg-transparent px-0 py-2 leading-6 text-on-surface outline-none placeholder:text-on-surface-variant focus:outline-none focus:ring-0 disabled:cursor-not-allowed ${compact ? 'text-sm' : 'text-base'}`}
          />
          <button
            type="submit"
            aria-label="Gửi"
            disabled={isUnavailable || !inputText.trim() || !canSend}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary text-white transition-colors hover:bg-[#005231] focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ArrowUp className="h-5 w-5" aria-hidden="true" />
          </button>
        </form>
      </div>
    </div>
  );
};

const MessageBubble: React.FC<{
  message: ChatMessage;
  compact: boolean;
  nameOf: (patientId: string) => string;
  onAsk: (text: string) => void;
  onDone: (proposal: ChatProposal, result: string) => void;
  disabled: boolean;
  modelUnavailable: boolean;
}> = ({ message, compact, nameOf, onAsk, onDone, disabled, modelUnavailable }) => {
  const isUser = message.role === 'user';
  const renderCard = (proposal: ChatProposal) => {
    const patientId = proposal.patientId ?? message.patientId ?? '';
    return (
      <ProposalCard
        proposal={proposal}
        patientId={patientId}
        patientName={nameOf(patientId)}
        onDone={(result) => onDone(proposal, result)}
      />
    );
  };
  const textSize = compact ? 'text-sm' : 'text-[15px] leading-7';
  if (isUser) {
    return (
      <div className="flex justify-end">
        <p className={`max-w-[80%] whitespace-pre-wrap break-words rounded-3xl bg-primary px-4 py-2.5 text-white ${textSize}`}>
          {message.content}
        </p>
      </div>
    );
  }
  return (
    <div className="flex gap-3">
      {compact ? null : (
        <span className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface-container-low text-primary sm:flex" aria-hidden="true">
          <Bot className="h-4 w-4" />
        </span>
      )}
      <div
        className={`min-w-0 flex-1 text-on-surface ${textSize} ${
          message.emergency ? 'rounded-2xl border-2 border-error bg-error-container px-4 py-3 text-[#93000a]' : ''
        }`}
      >
        {message.emergency ? (
          <div className="mb-2 flex items-center gap-2 font-bold text-[#93000a]">
            <AlertTriangle className="h-5 w-5 shrink-0" aria-hidden="true" />
            <span>CẢNH BÁO CẤP CỨU — GỌI NGAY 115</span>
          </div>
        ) : null}

        <p className="whitespace-pre-wrap break-words">{message.content}</p>

        {message.emergency ? (
          <div className="mt-3">
            <a
              href="tel:115"
              className="inline-flex items-center gap-2 rounded-xl bg-[#b6171e] px-4 py-2 text-xs font-semibold text-white"
            >
              <PhoneCall className="h-4 w-4" aria-hidden="true" />
              Gọi cấp cứu 115 ngay
            </a>
          </div>
        ) : message.proposal ? (
          renderCard(message.proposal)
        ) : message.options?.length ? (
          <ul className={`mt-3 grid items-start gap-2 ${compact ? '' : 'md:grid-cols-2'}`}>
            {message.options.map((option, i) => (
              <li key={`${option.kind}-${i}`}>
                <OptionCard
                  option={option}
                  renderCard={renderCard}
                  onAsk={onAsk}
                  disabled={disabled}
                  modelUnavailable={modelUnavailable}
                />
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
};

const linkClass =
  'inline-flex items-center gap-1 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#005231]';
const ghostLinkClass =
  'inline-flex items-center rounded-lg px-3 py-1.5 text-xs font-semibold text-primary ring-1 ring-primary/30 hover:bg-primary-container';

/** Lựa chọn trên khung chat. Nút đặt, đổi, hủy mở thẻ xác nhận tại chỗ; chưa gọi API nào thay đổi dữ liệu (BOT-05). */
const OptionCard: React.FC<{
  option: ChatOption;
  renderCard: (proposal: ChatProposal) => React.ReactNode;
  onAsk: (text: string) => void;
  disabled: boolean;
  modelUnavailable: boolean;
}> = ({ option, renderCard, onAsk, disabled, modelUnavailable }) => {
  const { proposal } = option;
  const [open, setOpen] = useState(Boolean(proposal?.result)); // thẻ đã thực hiện: hiện lại kết quả
  if (option.kind === 'Doctor' && option.doctorId) {
    return (
      <div className="rounded-xl bg-surface-container-low/80 p-3 text-sm leading-6">
        <p>{option.label}</p>
        {proposal && open ? (
          renderCard(proposal)
        ) : proposal ? (
          <button type="button" onClick={() => setOpen(true)} className={`mt-2 ${linkClass}`}>
            <CalendarPlus className="h-3.5 w-3.5" aria-hidden="true" />
            {proposal.action === 'Reschedule' ? 'Đổi sang lịch này' : 'Đặt lịch'}
          </button>
        ) : null}
      </div>
    );
  }
  if (option.kind === 'Appointment' && option.appointmentId) {
    return (
      <div className="rounded-xl bg-surface-container-low/80 p-3 text-sm leading-6">
        <p>{option.label}</p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          <Link to={`/appointments/${option.appointmentId}/ticket`} className={linkClass}>
            Xem vé
          </Link>
          {/* Đổi lịch cần gõ ngày mới; model tạm ngưng thì ô nhập bị khóa nên mở trang đổi lịch. */}
          {proposal && modelUnavailable ? (
            <Link to={`/appointments/${option.appointmentId}/reschedule`} className={ghostLinkClass}>
              Đổi lịch
            </Link>
          ) : proposal ? (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onAsk(`đổi lịch ${proposal.appointmentNumber}`)}
              className={ghostLinkClass}
            >
              Đổi lịch
            </button>
          ) : null}
          {proposal && !open ? (
            <button type="button" onClick={() => setOpen(true)} className={ghostLinkClass}>
              Hủy lịch
            </button>
          ) : null}
        </div>
        {proposal && open ? renderCard(proposal) : null}
      </div>
    );
  }
  if (option.kind === 'Encounter' && option.encounterId) {
    return (
      <div className="rounded-xl bg-surface-container-low/80 p-3 text-sm leading-6">
        <p>{option.label}</p>
        {open ? (
          <EncounterResult encounterId={option.encounterId} />
        ) : (
          <button type="button" onClick={() => setOpen(true)} className={`mt-2 ${linkClass}`}>
            Xem kết quả
          </button>
        )}
      </div>
    );
  }
  if (option.kind === 'Page' && option.page) {
    return (
      <Link to={PAGE_PATHS[option.page]} className={linkClass}>
        {option.label}
      </Link>
    );
  }
  if (option.kind === 'Profile') {
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={() => onAsk(`đặt lịch cho ${option.label}`)}
        className="w-full rounded-xl bg-surface-container-low/80 p-3 text-left text-sm leading-6 transition-colors hover:bg-primary-container disabled:cursor-not-allowed disabled:opacity-60"
      >
        {option.label}
      </button>
    );
  }
  if (option.kind === 'Specialty') {
    const name = option.label.split(':')[0].trim();
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={() => onAsk(`tôi muốn khám ${name.toLowerCase()}`)}
        className="w-full rounded-xl bg-surface-container-low/80 p-3 text-left text-sm leading-6 transition-colors hover:bg-primary-container disabled:cursor-not-allowed disabled:opacity-60"
      >
        {option.label}
      </button>
    );
  }
  return <p className="text-sm">{option.label}</p>;
};

/** Khung chat cao gần hết màn hình: trừ header, khoảng đệm của PatientLayout và thanh điều hướng dưới trên điện thoại. */
export const ChatbotPage: React.FC = () => (
  <div className="-mb-[5.5rem] flex h-[calc(100dvh-11rem)] min-h-[420px] flex-col overflow-hidden rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/20 md:mb-0 md:h-[calc(100dvh-9rem)]">
    <ChatbotWorkspace />
  </div>
);
