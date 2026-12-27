import { CHAT_KEY } from '../../shared/lib/authStorage';
import type { ChatConversation, ChatMessage, ChatProposal } from '../../types/assistant';

const MAX_MESSAGES = 50;

export interface SavedChat {
  conversation: ChatConversation;
  messages: ChatMessage[];
}

/**
 * Giữ khung chat khi rời trang (thanh toán VNPAY, mở vé...) rồi quay lại. Chỉ nằm trong tab này; đóng tab, đăng xuất
 * hoặc hết phiên là mất.
 */
export function loadChat(): SavedChat | null {
  try {
    return JSON.parse(sessionStorage.getItem(CHAT_KEY) ?? 'null') as SavedChat | null;
  } catch {
    return null;
  }
}

export function saveChat(chat: SavedChat): void {
  try {
    sessionStorage.setItem(CHAT_KEY, JSON.stringify({ ...chat, messages: chat.messages.slice(-MAX_MESSAGES) }));
  } catch {
    // Trình duyệt chặn hoặc đầy bộ nhớ: chat vẫn dùng được, chỉ không giữ lại khi rời trang.
  }
}

/** Ghi kết quả vào thẻ đã thực hiện, để khi quay lại thẻ không còn nút bấm lần nữa. */
export function withResult(messages: ChatMessage[], messageId: string, done: ChatProposal, result: string): ChatMessage[] {
  const mark = <T extends ChatProposal | null | undefined>(p: T): T =>
    p && p.action === done.action && p.summary === done.summary ? { ...p, result } : p;
  return messages.map((m) =>
    m.id !== messageId
      ? m
      : { ...m, proposal: mark(m.proposal), options: m.options?.map((o) => ({ ...o, proposal: mark(o.proposal) })) },
  );
}
