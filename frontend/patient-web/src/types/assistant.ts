export interface PatientNotificationItem {
  id: string;
  title: string;
  body: string;
  category: 'Appointment' | 'Queue' | 'Payment' | 'Clinical' | 'System';
  status: 'Sent' | 'Read';
  createdAt: string;
  targetPath?: string;
}

/** Contract docs/api/chatbot.md §3 (API chat của .NET, E4). */
export interface ChatStatus {
  available: boolean;
}

export interface ChatConversation {
  conversationId: string;
  patientId: string;
  available: boolean;
}

/** Mã nút gợi ý (contract §6.2); nhãn hiển thị do web giữ. */
export type ChatSuggestionCode =
  | 'SEARCH_SLOTS'
  | 'VIEW_APPOINTMENTS'
  | 'VIEW_TICKET'
  | 'VIEW_EXAM_PAYMENT'
  | 'VIEW_VISIT_HISTORY'
  | 'NEXT_STEP'
  | 'RESCHEDULE'
  | 'CANCEL'
  | 'SUGGEST_SPECIALTY';

/** Thẻ xác nhận (contract §4): chatbot dựng từ dữ liệu Backend, web chỉ gọi API khi người dùng bấm nút trên thẻ. */
export interface ChatProposal {
  action: 'Book' | 'Reschedule' | 'Cancel';
  summary: string;
  doctorId: string;
  doctorName?: string | null;
  doctorRankName?: string | null;
  specialtyName?: string | null;
  serviceDate: string;
  fee: number;
  currency: string;
  appointmentId?: string | null;
  appointmentNumber?: string | null;
  /** Đặt cho người nhà: hồ sơ khác hồ sơ đang chat. Không có thì dùng hồ sơ của lúc gửi câu hỏi. */
  patientId?: string | null;
  /** Chỉ có ở web: câu kết quả sau khi lệnh trên thẻ đã chạy xong. */
  result?: string;
}

/** Lựa chọn bấm được: bác sĩ (đặt lịch), lịch hẹn, chuyên khoa, lần khám đã công bố kết quả, hồ sơ người nhà, trang có sẵn. Số suất trong nhãn chỉ để tham khảo. */
export interface ChatOption {
  kind: 'Doctor' | 'Appointment' | 'Specialty' | 'Encounter' | 'Profile' | 'Page';
  label: string;
  specialtyCode?: string | null;
  doctorId?: string | null;
  serviceDate?: string | null;
  appointmentId?: string | null;
  encounterId?: string | null;
  page?: 'TODAY_JOURNEY' | 'CLS_PAYMENTS' | null;
  /** Có thì nút trên lựa chọn mở thẻ này; lịch không đổi/hủy được thì không có. */
  proposal?: ChatProposal | null;
}

export interface ChatTurnReply {
  reply: string;
  suggestions: ChatSuggestionCode[];
  proposal: ChatProposal | null;
  options: ChatOption[];
  /** Câu có dấu hiệu cấp cứu (chatbot gắn khi intent EMERGENCY): hiện nút gọi 115, không hiện nút đặt lịch. */
  emergency?: boolean;
}

/** Tin nhắn hiển thị trên khung chat (chỉ giữ trong tab của trình duyệt, pages/assistant/chatStorage.ts). */
export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  /** Hồ sơ của lúc gửi câu hỏi: thẻ xác nhận thực hiện cho đúng hồ sơ này dù người dùng đã đổi hồ sơ. */
  patientId?: string;
  options?: ChatOption[];
  proposal?: ChatProposal | null;
  suggestions?: ChatSuggestionCode[];
  emergency?: boolean;
}

export interface DisplayQueueCard {
  roomCode: string;
  roomName: string;
  stationType: 'Reception' | 'Vitals' | 'Clinic' | 'Cls';
  currentTicketNumber: string | null;
  waitingTicketNumbers: string[];
  updatedAt: string;
}

export interface PublicDisplayBoardDto {
  hospitalName: string;
  generatedAt: string;
  rooms: DisplayQueueCard[];
}
