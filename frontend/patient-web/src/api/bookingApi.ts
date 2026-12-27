import { patientGet, patientPost } from '../shared/lib/http';
import { PatientApiError } from '../shared/lib/errors';
import type {
  AppointmentTicketDetail,
  BookingAttemptDetail,
  BookingOperationProgress,
  BookingProgress,
  CancelRefundPreview,
  DoctorDaySlotSummary,
  DoctorRankOption,
  DoctorSearchItem,
  DoctorSearchPage,
  HoldBookingRequest,
  HoldResult,
  PaymentStarted,
  PatientAppointmentItem,
  RescheduleOption,
  SpecialtyOption,
  ReturnVerifyState,
  VnpayCheckoutResult,
  VnpayReturnVerifyResult,
} from '../types/booking';
import type { PublicDisplayBoardDto } from '../types/assistant';

/**
 * Scheduling & Booking API (Patient Web).
 * Các endpoint W1 nối trực tiếp contract `docs/api/scheduling.md`;
 * Các endpoint W2/W3 đánh dấu `// TODO: nối contract thật` và chạy đầy đủ qua MSW.
 */
/** Khóa sessionStorage giữ PaymentIntent đang chờ, để màn Return URL hỏi lại trạng thái từ Backend. */
export const PENDING_PAYMENT_KEY = 'patient_pending_payment';
/** Khóa sessionStorage giữ tóm tắt lịch khám (không chứa thông tin nhạy cảm) gắn theo paymentIntentId. */
export const PENDING_PAYMENT_SUMMARY_KEY = 'patient_pending_payment_summary';

interface StoredPendingPaymentSummary {
  paymentIntentId: string;
  summary: Partial<{
    patientId: string;
    patientName: string;
    specialtyName: string;
    doctorId: string;
    doctorName: string;
    doctorRankName: string;
    roomName: string;
    serviceDate: string;
    amount: number;
  }>;
}

export function savePendingPaymentSummary(
  paymentIntentId: string,
  summary: StoredPendingPaymentSummary['summary'] | null | undefined,
): void {
  if (!paymentIntentId || !summary) {
    sessionStorage.removeItem(PENDING_PAYMENT_SUMMARY_KEY);
    return;
  }
  const safeSummary: StoredPendingPaymentSummary['summary'] = {
    patientId: summary.patientId,
    patientName: summary.patientName,
    specialtyName: summary.specialtyName,
    doctorId: summary.doctorId,
    doctorName: summary.doctorName,
    doctorRankName: summary.doctorRankName,
    roomName: summary.roomName,
    serviceDate: summary.serviceDate,
    amount: summary.amount,
  };
  sessionStorage.setItem(
    PENDING_PAYMENT_SUMMARY_KEY,
    JSON.stringify({ paymentIntentId, summary: safeSummary } satisfies StoredPendingPaymentSummary),
  );
}

export function loadPendingPaymentSummary(
  paymentIntentId: string,
): StoredPendingPaymentSummary['summary'] | null {
  if (!paymentIntentId) return null;
  try {
    const raw = sessionStorage.getItem(PENDING_PAYMENT_SUMMARY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredPendingPaymentSummary> | null;
    if (!parsed || parsed.paymentIntentId !== paymentIntentId || !parsed.summary) return null;
    return parsed.summary;
  } catch {
    return null;
  }
}

export function clearPendingPaymentSummary(): void {
  sessionStorage.removeItem(PENDING_PAYMENT_SUMMARY_KEY);
}

// Dạng thật của `GET /api/scheduling/patient/doctors` (`docs/api/scheduling.md` §4.3).
interface ApiDoctorItem {
  doctorId: string;
  fullName: string;
  doctorRankId: string;
  specialtyId: string;
  availableSlots: number;
  examFee: number;
  totalSlots?: number;
  doctorRankName?: string | null;
  specialtyName?: string | null;
}

interface ApiDoctorPage {
  serviceDate: string;
  page: number;
  pageSize: number;
  hasMore: boolean;
  items: ApiDoctorItem[];
}

// Dạng thật của lịch hẹn (`docs/api/scheduling.md` §4.5, §4.7).
interface ApiAppointment {
  appointmentId: string;
  appointmentNumber: string;
  status: 'Scheduled' | 'CheckedIn' | 'Completed' | 'Cancelled' | 'Absent' | 'Rescheduled';
  patientId: string;
  doctorId: string;
  doctorName: string | null;
  serviceDate: string;
  assignedRoomId: string;
  appliedConsultationFee: number;
  currency: string;
}

const APPOINTMENT_STATUS: Record<ApiAppointment['status'], PatientAppointmentItem['status']> = {
  Scheduled: 'Confirmed',
  CheckedIn: 'CheckedIn',
  Completed: 'Completed',
  Cancelled: 'Cancelled',
  Absent: 'NoShow',
  Rescheduled: 'Cancelled',
};

const toAppointmentItem = (x: ApiAppointment): PatientAppointmentItem => {
  const open = x.status === 'Scheduled';
  return {
    id: x.appointmentId,
    appointmentCode: x.appointmentNumber,
    patientProfileId: x.patientId,
    patientName: '',
    doctorId: x.doctorId,
    doctorName: x.doctorName ?? '',
    doctorRankName: '',
    specialtyName: '',
    roomName: '',
    serviceDate: x.serviceDate,
    consultationFee: x.appliedConsultationFee,
    status: APPOINTMENT_STATUS[x.status] ?? 'Cancelled',
    canReschedule: open,
    canCancel: open,
    rescheduleBlockedReason: open ? undefined : 'Lịch khám không còn ở trạng thái chờ khám.',
    cancelBlockedReason: open ? undefined : 'Lịch khám không còn ở trạng thái chờ khám.',
  };
};

const getAppointment = (appointmentId: string) =>
  patientGet<ApiAppointment>(`/api/scheduling/patient/appointments/${appointmentId}`);

const PAYMENT_STATES = ['Pending', 'Processing', 'Succeeded', 'Failed', 'Unknown', 'Expired', 'Cancelled'] as const;
type PaymentStateName = (typeof PAYMENT_STATES)[number];

interface ApiPaymentStatus {
  paymentIntentId: string;
  intentNumber: string;
  amount: number;
  // Billing đang ghi enum PaymentState ra JSON dạng số (0..6); nhận cả hai dạng.
  status: PaymentStateName | number;
  paidAtUtc: string | null;
}

const toDoctorItem = (x: ApiDoctorItem, serviceDate: string): DoctorSearchItem => ({
  doctorId: x.doctorId,
  fullName: x.fullName,
  doctorRankId: x.doctorRankId,
  doctorRankName: x.doctorRankName ?? '',
  specialtyId: x.specialtyId,
  specialtyName: x.specialtyName ?? '',
  consultationFee: x.examFee,
  serviceDate,
  roomCode: '',
  roomName: '',
  totalSlots: x.totalSlots ?? x.availableSlots,
  remainingSlots: x.availableSlots,
  // Backend chỉ trả phiên còn nhận đặt; hết suất là availableSlots = 0.
  status: x.availableSlots > 0 ? 'Open' : 'Full',
});

const RETURN_STATES: Record<PaymentStateName, { state: ReturnVerifyState; message: string }> = {
  Pending: { state: 'Verifying', message: 'Hệ thống đang chờ kết quả từ cổng thanh toán VNPAY.' },
  Processing: { state: 'Verifying', message: 'Hệ thống đang xác minh giao dịch với cổng thanh toán VNPAY.' },
  Succeeded: { state: 'Paid', message: 'Thanh toán thành công. Lịch khám sẽ hiện trong mục Lịch của tôi sau khi được xác nhận.' },
  Failed: { state: 'Failed', message: 'Giao dịch thanh toán không thành công.' },
  Cancelled: { state: 'Failed', message: 'Giao dịch thanh toán đã bị hủy.' },
  Expired: { state: 'Expired', message: 'Giao dịch đã quá thời gian thanh toán.' },
  Unknown: { state: 'Unknown', message: 'Chưa xác định được trạng thái giao dịch. Vui lòng kiểm tra lại sau ít phút.' },
};

async function searchDoctors(params: {
  serviceDate: string;
  specialtyId?: string;
  doctorRankId?: string;
  page?: number;
  pageSize?: number;
}): Promise<DoctorSearchPage> {
  const res = await patientGet<ApiDoctorPage>('/api/scheduling/patient/doctors', { params });
  return {
    page: res.page,
    pageSize: res.pageSize,
    hasMore: res.hasMore,
    items: res.items.map((x) => toDoctorItem(x, res.serviceDate)),
  };
}

export const bookingApi = {
  // `docs/api/identity.md`: PatientOnly, chỉ mục đang hoạt động
  listSpecialties: () => patientGet<SpecialtyOption[]>('/api/patient/specialties'),
  listDoctorRanks: () => patientGet<DoctorRankOption[]>('/api/patient/doctor-ranks'),

  // Real W1 Contract (`docs/api/scheduling.md`)
  searchDoctors,

  // shortcut: Backend chưa có route chi tiết ngày của bác sĩ, tìm trong 50 bác sĩ đầu của ngày; đổi khi có route riêng
  getDoctorDayDetail: async (doctorId: string, serviceDate: string): Promise<DoctorDaySlotSummary> => {
    const page = await searchDoctors({ serviceDate, pageSize: 50 });
    const doctor = page.items.find((x) => x.doctorId === doctorId);
    if (!doctor) {
      throw new PatientApiError(404, 'NOT_FOUND', 'Bác sĩ không còn nhận đặt lịch trong ngày đã chọn.');
    }
    return {
      doctorId: doctor.doctorId,
      fullName: doctor.fullName,
      doctorRankName: doctor.doctorRankName,
      specialtyName: doctor.specialtyName,
      serviceDate: doctor.serviceDate,
      roomName: doctor.roomName,
      consultationFee: doctor.consultationFee,
      totalSlots: doctor.totalSlots,
      remainingSlots: doctor.remainingSlots,
      onlineBookedCount: doctor.totalSlots - doctor.remainingSlots,
      walkInReservedNote: `${doctor.totalSlots} suất/ngày dùng chung cho đặt online và đăng ký trực tiếp tại quầy.`,
      status: doctor.status,
      sameDayBookedByProfileIds: [],
    };
  },

  // `docs/api/scheduling.md` §4.5: tạo tiến trình đặt lịch cho một hồ sơ
  createAttempt: (patientId: string, serviceDate: string, idempotencyKey: string) =>
    patientPost<{ bookingAttemptId: string }, { patientId: string; serviceDate: string }>(
      '/api/scheduling/patient/booking-attempts',
      { patientId, serviceDate },
      { idempotencyKey },
    ),

  // `docs/api/scheduling.md` §4.4: giữ chỗ 5 phút với Idempotency-Key
  createHold: (bookingAttemptId: string, body: HoldBookingRequest, idempotencyKey: string) =>
    patientPost<HoldResult, HoldBookingRequest>(
      `/api/scheduling/patient/booking-attempts/${bookingAttemptId}/hold`,
      body,
      { idempotencyKey },
    ),

  getBookingAttempt: (bookingAttemptId: string) =>
    patientGet<BookingProgress>(`/api/scheduling/patient/booking-attempts/${bookingAttemptId}`),

  getOperationProgress: (operationId: string) =>
    patientGet<BookingOperationProgress>(`/api/scheduling/patient/operations/${operationId}`),

  // `docs/api/scheduling.md` §4.5: tạo yêu cầu thanh toán phí khám (gọi lại trả cùng yêu cầu), rồi lấy liên kết VNPAY ở Billing
  createVnpayCheckout: async (bookingAttemptId: string): Promise<VnpayCheckoutResult & { paymentIntentId: string }> => {
    const payment = await patientPost<PaymentStarted>(
      `/api/scheduling/patient/booking-attempts/${bookingAttemptId}/payment`,
    );
    const checkout = await patientPost<{ paymentUrl: string; expiresAtUtc: string }>(
      `/api/billing/patient/payments/${payment.paymentIntentId}/checkout`,
    );
    return {
      paymentIntentId: payment.paymentIntentId,
      paymentUrl: checkout.paymentUrl,
      vnpTxnRef: '',
      expiresAt: checkout.expiresAtUtc,
    };
  },

  // Trạng thái thanh toán do Backend ghi nhận (IPN là nguồn sự thật), không đọc kết quả từ query string
  verifyVnpayReturn: async (paymentIntentId: string): Promise<VnpayReturnVerifyResult> => {
    const res = await patientGet<ApiPaymentStatus>(`/api/billing/patient/payments/${paymentIntentId}`);
    const status = typeof res.status === 'number' ? PAYMENT_STATES[res.status] : res.status;
    const mapped = RETURN_STATES[status] ?? RETURN_STATES.Unknown;
    return {
      state: mapped.state,
      vnpTxnRef: res.intentNumber,
      amount: res.amount,
      paidAt: res.paidAtUtc ?? undefined,
      message: mapped.message,
      retryAllowed: mapped.state === 'Failed' || mapped.state === 'Unknown',
    };
  },

  // `docs/api/scheduling.md` §4.7: khôi phục tiến trình đặt lịch đang dang dở
  listRecoverableAttempts: async (): Promise<BookingAttemptDetail[]> => {
    const res = await patientGet<BookingAttemptDetail[] | { items: BookingAttemptDetail[] }>(
      '/api/scheduling/patient/booking-attempts/recoverable',
    );
    return Array.isArray(res) ? res : (res?.items ?? []);
  },

  // `docs/api/scheduling.md` §4.7. Backend chỉ phân trang, lọc trạng thái làm phía web trong trang đã tải.
  listMyAppointments: async (params?: { status?: string; page?: number; pageSize?: number }) => {
    const [res, profiles] = await Promise.all([
      patientGet<{ items: ApiAppointment[]; hasMore: boolean }>('/api/scheduling/patient/appointments', {
        params: { page: params?.page, pageSize: params?.pageSize },
      }),
      patientGet<{ patientId?: string; id?: string; fullName: string }[]>('/api/patient/profiles').catch(() => []),
    ]);
    const nameMap = new Map(profiles.map((p) => [p.patientId ?? p.id ?? '', p.fullName]));
    const items = res.items.map((x) => ({
      ...toAppointmentItem(x),
      patientName: nameMap.get(x.patientId) ?? '',
    }));
    return { items: params?.status ? items.filter((a) => a.status === params.status) : items, hasMore: res.hasMore };
  },

  getAppointmentItem: async (appointmentId: string): Promise<PatientAppointmentItem> => {
    const [a, profiles] = await Promise.all([
      getAppointment(appointmentId),
      patientGet<{ patientId?: string; id?: string; fullName: string }[]>('/api/patient/profiles').catch(() => []),
    ]);
    return {
      ...toAppointmentItem(a),
      patientName: profiles.find((p) => (p.patientId ?? p.id) === a.patientId)?.fullName ?? '',
    };
  },

  // Không có route vé riêng (scheduling.md v0.12): mã QR là appointmentNumber; tên người khám lấy từ hồ sơ của tài khoản.
  getAppointmentTicket: async (appointmentId: string): Promise<AppointmentTicketDetail> => {
    const [a, profiles] = await Promise.all([
      getAppointment(appointmentId),
      patientGet<{ patientId: string; fullName: string }[]>('/api/patient/profiles'),
    ]);
    const item = toAppointmentItem(a);
    return {
      appointmentId: item.id,
      appointmentCode: item.appointmentCode,
      qrPayload: item.appointmentCode,
      patientName: profiles.find((p) => p.patientId === a.patientId)?.fullName ?? '',
      doctorName: item.doctorName,
      specialtyName: item.specialtyName,
      serviceDate: item.serviceDate,
      roomName: item.roomName,
      status: item.status,
      queueNumber: null,
      checkInInstruction: 'Số thứ tự được cấp khi tiếp tân check-in tại quầy.',
    };
  },

  // Không có route reschedule-options: lấy bác sĩ ngày mới; chỉ bác sĩ cùng mức phí đổi được (server vẫn kiểm `DifferentFee`).
  listRescheduleOptions: async (appointmentId: string, targetDate: string): Promise<RescheduleOption[]> => {
    const [a, page] = await Promise.all([getAppointment(appointmentId), searchDoctors({ serviceDate: targetDate, pageSize: 50 })]);
    // Chỉ đổi trong cùng khoa. Lịch hẹn không trả khoa nên lấy theo bác sĩ của lịch cũ, ở ngày đích rồi ngày khám cũ.
    const isOldDoctor = (d: DoctorSearchItem) => d.doctorId === a.doctorId;
    const old =
      page.items.find(isOldDoctor) ??
      (await searchDoctors({ serviceDate: a.serviceDate, pageSize: 50 })).items.find(isOldDoctor);
    return page.items
      .filter((d) => d.remainingSlots > 0 && d.specialtyId === old?.specialtyId)
      .map((d) => ({
        doctorId: d.doctorId,
        doctorName: d.fullName,
        doctorRankName: d.doctorRankName,
        specialtyName: d.specialtyName,
        serviceDate: d.serviceDate,
        roomName: d.roomName,
        consultationFee: d.consultationFee,
        remainingSlots: d.remainingSlots,
        sameFeeEligible: d.consultationFee === a.appliedConsultationFee,
      }));
  },

  rescheduleAppointment: (
    appointmentId: string,
    body: { targetDoctorId: string; targetServiceDate: string },
    idempotencyKey: string,
  ) =>
    patientPost<PatientAppointmentItem, { targetDoctorId: string; targetServiceDate: string }>(
      `/api/scheduling/patient/appointments/${appointmentId}/reschedule`,
      body,
      { idempotencyKey },
    ),

  // `docs/api/scheduling.md` §4.7: refund Full/None; trạng thái không hủy được trả 409 (trang hiện lỗi).
  previewCancelRefund: async (appointmentId: string): Promise<CancelRefundPreview> => {
    const [preview, a] = await Promise.all([
      patientGet<{ appointmentId: string; refund: 'Full' | 'None'; refundAmount: number; refundCutoffUtc: string }>(
        `/api/scheduling/patient/appointments/${appointmentId}/cancellation-preview`,
      ),
      getAppointment(appointmentId),
    ]);
    const cutoff = new Date(preview.refundCutoffUtc).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
    return {
      appointmentId: preview.appointmentId,
      originalAmount: a.appliedConsultationFee,
      refundAmount: preview.refundAmount,
      refundRatePercent: preview.refund === 'Full' ? 100 : 0,
      policyExplanation:
        preview.refund === 'Full'
          ? `Hủy trước ${cutoff} được hoàn toàn bộ phí khám, nhận tiền mặt tại quầy.`
          : `Đã qua mốc ${cutoff} nên không được hoàn phí khám.`,
      eligibleToCancel: true,
    };
  },

  // 202 khi xử lý nền thì chưa có số tiền: trả 0, danh sách lịch cập nhật sau.
  cancelAppointment: async (appointmentId: string, reason: string, idempotencyKey: string) => {
    const res = await patientPost<{ refundAmount?: number; operationId?: string | null }, { reason: string }>(
      `/api/scheduling/patient/appointments/${appointmentId}/cancel`,
      { reason },
      { idempotencyKey },
    );
    return { appointmentId, refundAmount: res.refundAmount ?? 0, operationId: res.operationId ?? undefined };
  },

  // TV01 màn gọi số công khai (`docs/api/scheduling.md` §4.6): không chứa PII, chỉ số vé của phòng.
  getPublicDisplayBoard: async (roomId?: string, roomLabel?: string): Promise<PublicDisplayBoardDto> => {
    const res = await patientGet<
      | PublicDisplayBoardDto
      | { tickets: { ticketNumber: string; sequenceNumber: number; displayNumber?: string | null }[] }
    >('/api/scheduling/public/display', { params: roomId ? { roomId } : undefined });
    if ('rooms' in res) return res;
    const numbers = res.tickets.map((t) => t.displayNumber || t.ticketNumber);
    const codePrefix = numbers[0]?.includes('-') ? numbers[0].split('-')[0] : 'PHÒNG';
    return {
      hospitalName: 'Smart Healthcare',
      generatedAt: new Date().toISOString(),
      rooms: [
        {
          roomCode: codePrefix,
          roomName: roomLabel || `Bảng gọi số phòng ${codePrefix}`,
          stationType: 'Clinic',
          currentTicketNumber: numbers[0] ?? null,
          waitingTicketNumbers: numbers.slice(1),
          updatedAt: new Date().toISOString(),
        },
      ],
    };
  },
};
