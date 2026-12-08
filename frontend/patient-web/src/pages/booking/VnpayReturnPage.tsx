import React, { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { AlertCircle, Check, CheckCircle2, Clock, Copy, Info, RefreshCw } from 'lucide-react';
import {
  bookingApi,
  clearPendingPaymentSummary,
  loadPendingPaymentSummary,
  PENDING_PAYMENT_KEY,
} from '../../api/bookingApi';
import {
  Banner,
  Button,
  Card,
  DateTimeText,
  MoneyText,
  StatusPill,
} from '../../shared/ui';
import { extractPatientError } from '../../shared/lib/errors';
import { usePatientHubEvent } from '../../shared/lib/signalr';

const APPOINTMENT_LOOKUP_INTERVAL_MS = 2000;
const APPOINTMENT_LOOKUP_TIMEOUT_MS = 30000;

/**
 * P10 — Màn Return URL VNPAY.
 * Luôn khởi đầu ở trạng thái "Đang xác minh" (Verifying) và tự động hỏi Backend.
 * Tuyệt đối KHÔNG khẳng định thành công từ query string trình duyệt và KHÔNG có nút đánh dấu đã trả.
 */
export const VnpayReturnPage: React.FC = () => {
  // Yêu cầu thanh toán được ghi lại trước khi chuyển sang VNPAY; query string của Return URL không được dùng làm kết quả.
  const paymentIntentId = sessionStorage.getItem(PENDING_PAYMENT_KEY) ?? '';
  // Giữ tóm tắt trong state để sau khi dọn sessionStorage vẫn hiển thị đủ chuyên khoa/phòng trên màn hiện tại.
  const [savedSummary] = useState(() => loadPendingPaymentSummary(paymentIntentId));
  const [copied, setCopied] = useState(false);
  const [lookupTimedOut, setLookupTimedOut] = useState(false);

  const verifyQuery = useQuery({
    queryKey: ['patient', 'vnpay-return', paymentIntentId],
    queryFn: () => bookingApi.verifyVnpayReturn(paymentIntentId),
    enabled: Boolean(paymentIntentId),
    refetchInterval: (query) => {
      const state = query.state.data?.state;
      return !state || state === 'Verifying' ? 2000 : false;
    },
  });

  // Worker xác nhận lịch sau khi thanh toán ghi nhận: nhận AppointmentsUpdated rồi đọc chi tiết lịch.
  const [confirmedId, setConfirmedId] = useState<string | null>(null);
  usePatientHubEvent(
    'AppointmentsUpdated',
    (payload) => {
      const p = payload as { appointmentId?: string; kind?: string } | null;
      if (p?.kind === 'AppointmentConfirmed' && p.appointmentId) setConfirmedId(p.appointmentId);
    },
    () => {
      verifyQuery.refetch();
    },
  );

  const result = verifyQuery.data;
  const directAppointmentId = result?.appointmentId ?? confirmedId;
  const currentState = result?.state ?? (paymentIntentId ? 'Verifying' : 'Unknown');
  const isSuccess = currentState === 'Paid' || currentState === 'AlreadyProcessed';

  const canLookupBySummary = Boolean(
    savedSummary?.patientId && savedSummary?.doctorId && savedSummary?.serviceDate,
  );

  // Giới hạn thời gian dò lịch hẹn tối đa 30 giây khi IPN đã xong trước lúc trình duyệt quay về.
  useEffect(() => {
    if (!isSuccess || directAppointmentId || !canLookupBySummary || lookupTimedOut) return;
    const timer = window.setTimeout(() => setLookupTimedOut(true), APPOINTMENT_LOOKUP_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [isSuccess, directAppointmentId, canLookupBySummary, lookupTimedOut]);

  const lookupQuery = useQuery({
    queryKey: [
      'patient',
      'vnpay-return-lookup',
      paymentIntentId,
      savedSummary?.patientId,
      savedSummary?.doctorId,
      savedSummary?.serviceDate,
    ],
    queryFn: async () => {
      const page = await bookingApi.listMyAppointments({ page: 1, pageSize: 20 });
      const targetDate = (savedSummary?.serviceDate ?? '').slice(0, 10);
      return (
        page.items.find(
          (a) =>
            a.status !== 'Cancelled' &&
            a.patientProfileId === savedSummary?.patientId &&
            a.doctorId === savedSummary?.doctorId &&
            a.serviceDate.slice(0, 10) === targetDate,
        ) ?? null
      );
    },
    enabled: isSuccess && !directAppointmentId && canLookupBySummary && !lookupTimedOut,
    refetchInterval: (query) => (query.state.data || lookupTimedOut ? false : APPOINTMENT_LOOKUP_INTERVAL_MS),
  });

  const matchedAppointment = lookupQuery.data ?? null;
  const appointmentId = directAppointmentId ?? matchedAppointment?.id ?? null;

  const appointmentQuery = useQuery({
    queryKey: ['patient', 'appointment-item', directAppointmentId],
    queryFn: () => bookingApi.getAppointmentItem(directAppointmentId!),
    enabled: Boolean(directAppointmentId) && isSuccess,
  });

  const appointment = appointmentQuery.data ?? matchedAppointment;

  // Dọn khóa tóm tắt khi đã tìm thấy lịch hoặc khi thanh toán thất bại/hết hạn.
  useEffect(() => {
    if (appointmentId || currentState === 'Failed' || currentState === 'Expired') {
      clearPendingPaymentSummary();
    }
  }, [appointmentId, currentState]);

  const displayCode = appointment?.appointmentCode || result?.vnpTxnRef || '';
  const displayPatientName = appointment?.patientName || savedSummary?.patientName || '';
  const displayServiceDate = appointment?.serviceDate || savedSummary?.serviceDate || '';
  const displaySpecialtyName = appointment?.specialtyName || savedSummary?.specialtyName || '';
  const displayDoctorName = appointment?.doctorName || savedSummary?.doctorName || '';
  const displayRoomName = appointment?.roomName || savedSummary?.roomName || '';
  const displayFee = appointment?.consultationFee ?? savedSummary?.amount ?? result?.amount;

  const handleCopyCode = async () => {
    if (!displayCode) return;
    try {
      await navigator.clipboard?.writeText(displayCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  if (isSuccess) {
    const showDelayedSyncBanner = !appointment && (!canLookupBySummary || lookupTimedOut);

    return (
      <div className="mx-auto max-w-2xl space-y-5">
        <Card>
          <div className="space-y-6">
            {/* Hero success header */}
            <div className="flex flex-col items-center text-center gap-2.5 pt-2">
              <div className="flex h-16 w-16 items-center justify-center rounded-full bg-secondary-container text-primary shadow-sm">
                <CheckCircle2 className="h-9 w-9" aria-hidden="true" />
              </div>
              <h1 className="text-2xl font-bold text-on-surface tracking-tight">Đặt lịch thành công</h1>
              <p className="text-sm text-on-surface-variant max-w-md">
                {result?.message || 'Thanh toán đã được hệ thống xác nhận.'}
              </p>
            </div>

            {/* Booking code + copy button */}
            {displayCode ? (
              <div className="rounded-2xl border border-primary/25 bg-secondary-container/35 px-5 py-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-medium text-[#005231]">
                    {appointment?.appointmentCode ? 'Mã lịch khám' : 'Mã tham chiếu giao dịch'}
                  </p>
                  <p className="mt-0.5 font-mono text-lg font-bold tracking-wider text-on-surface">
                    {displayCode}
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  leftIcon={copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                  onClick={handleCopyCode}
                >
                  {copied ? 'Đã sao chép' : 'Sao chép'}
                </Button>
              </div>
            ) : null}

            {currentState === 'AlreadyProcessed' ? (
              <Banner tone="info">
                Giao dịch đã được hệ thống xử lý trước đó nên bạn không bị trừ tiền lần hai.
              </Banner>
            ) : null}

            {/* Chi tiết lịch khám 2 cột */}
            <div className="space-y-3">
              <h2 className="text-sm font-bold uppercase tracking-wide text-on-surface-variant">
                Chi tiết lịch khám
              </h2>
              <dl className="grid gap-3 sm:grid-cols-2 text-sm">
                <div className="rounded-xl bg-surface-container-low/75 p-3.5">
                  <dt className="text-xs text-on-surface-variant">Người khám</dt>
                  <dd className="mt-0.5 font-semibold text-on-surface">{displayPatientName || '—'}</dd>
                </div>
                <div className="rounded-xl bg-surface-container-low/75 p-3.5">
                  <dt className="text-xs text-on-surface-variant">Ngày khám</dt>
                  <dd className="mt-0.5 font-semibold text-on-surface">
                    {displayServiceDate ? (
                      <DateTimeText value={displayServiceDate} mode="date" />
                    ) : (
                      'Đang đồng bộ'
                    )}
                  </dd>
                </div>
                <div className="rounded-xl bg-surface-container-low/75 p-3.5">
                  <dt className="text-xs text-on-surface-variant">Chuyên khoa</dt>
                  <dd className="mt-0.5 font-semibold text-on-surface">{displaySpecialtyName || '—'}</dd>
                </div>
                <div className="rounded-xl bg-surface-container-low/75 p-3.5">
                  <dt className="text-xs text-on-surface-variant">Bác sĩ</dt>
                  <dd className="mt-0.5 font-semibold text-on-surface">{displayDoctorName || '—'}</dd>
                </div>
                <div className="rounded-xl bg-surface-container-low/75 p-3.5">
                  <dt className="text-xs text-on-surface-variant">Phòng khám</dt>
                  <dd className="mt-0.5 font-semibold text-on-surface">
                    {displayRoomName || 'Thông báo khi check-in'}
                  </dd>
                </div>
                <div className="rounded-xl bg-secondary-container/45 p-3.5">
                  <dt className="text-xs text-[#005231]">Phí khám</dt>
                  <dd className="mt-0.5 text-base font-bold text-primary">
                    {typeof displayFee === 'number' ? <MoneyText amount={displayFee} /> : '—'}
                  </dd>
                </div>
              </dl>
            </div>

            {showDelayedSyncBanner ? (
              <Banner
                tone="info"
                action={
                  <Link to="/appointments">
                    <Button size="sm" variant="primary">
                      Xem lịch khám
                    </Button>
                  </Link>
                }
              >
                Lịch khám sẽ hiện trong Lịch của tôi sau ít phút.
              </Banner>
            ) : !appointment ? (
              <Banner tone="info">Đang xác nhận lịch khám, vui lòng đợi vài giây.</Banner>
            ) : null}

            {/* Khối trạng thái số thứ tự */}
            <div className="rounded-2xl border border-[#bdd4fb] bg-[#e8f0fe] px-4 py-3.5 text-sm text-[#0b57d0] flex items-start gap-2.5">
              <Info className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
              <div>
                <p className="font-semibold">Số thứ tự sẽ cấp khi check-in tại quầy</p>
                <p className="mt-0.5 text-xs">
                  Xuất trình mã lịch khám hoặc vé QR tại quầy tiếp tân khi đến viện để nhận số thứ tự vào phòng khám.
                </p>
              </div>
            </div>

            {/* Lưu ý quan trọng */}
            <div className="rounded-2xl bg-surface-container-low/70 p-4 text-xs text-on-surface-variant space-y-1.5">
              <p className="font-semibold text-on-surface">Lưu ý khi đến khám</p>
              <ul className="list-disc pl-4 space-y-1 leading-relaxed">
                <li>Có mặt trước giờ làm thủ tục 15–30 phút.</li>
                <li>Mang theo bản gốc CCCD/VNeID (hoặc giấy khai sinh đối với trẻ em).</li>
                <li>Hồ sơ đang chờ xác minh cần đối chiếu giấy tờ tại quầy tiếp tân khi đến khám.</li>
                <li>Miễn phí đổi lịch hoặc hủy hoàn 100% viện phí trước 05:00 sáng ngày khám.</li>
              </ul>
            </div>

            {/* 3 nút hành động */}
            <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-surface-container-low">
              <Link to="/booking">
                <Button variant="outline">Đặt lịch khác</Button>
              </Link>
              <Link to="/appointments">
                <Button variant="secondary">Xem lịch khám</Button>
              </Link>
              {appointmentId ? (
                <Link to={`/appointments/${appointmentId}/ticket`}>
                  <Button variant="primary">Xem phiếu khám</Button>
                </Link>
              ) : null}
            </div>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <Card
        title="Kết quả giao dịch thanh toán"
        subtitle={`Mã tham chiếu: ${result?.vnpTxnRef || 'Đang kiểm tra'}`}
        actions={<StatusPill status={currentState} />}
      >
        {verifyQuery.isError ? (
          <Banner tone="danger" title="Không thể xác minh giao dịch lúc này">
            {extractPatientError(verifyQuery.error).message}
          </Banner>
        ) : null}

        {!paymentIntentId ? (
          <Banner
            tone="warning"
            title="Không tìm thấy giao dịch đang chờ trên trình duyệt này"
            action={
              <Link to="/appointments">
                <Button size="sm" variant="primary">
                  Về lịch khám của tôi
                </Button>
              </Link>
            }
          >
            Nếu bạn đã thanh toán, lịch khám sẽ hiện trong mục Lịch của tôi sau khi hệ thống xác nhận.
          </Banner>
        ) : null}

        {currentState === 'Verifying' ? (
          <div aria-live="polite" className="flex flex-col items-center gap-3 py-6 text-center">
            <Clock className="h-10 w-10 text-[#0b57d0]" aria-hidden="true" />
            <h3 className="text-lg font-semibold text-[#0f1f18]">Đang xác minh thanh toán với VNPAY</h3>
            <p className="max-w-md text-sm text-[#3e4941]">
              Hệ thống đang đối chiếu kết quả thực tế từ máy chủ thanh toán. Vui lòng không đóng trình duyệt trong giây lát.
            </p>
          </div>
        ) : null}

        {result && currentState !== 'Verifying' ? (
          <div className="space-y-4">
            <div className="flex items-start gap-3 rounded-2xl bg-surface-container-low/75 p-4">
              <AlertCircle className="mt-0.5 h-6 w-6 shrink-0 text-[#ba1a1a]" aria-hidden="true" />
              <div className="space-y-1 text-sm">
                <p className="font-semibold text-[#0f1f18]">{result.message}</p>
                {result.amount ? (
                  <p className="text-[#3e4941]">
                    Số tiền: <MoneyText amount={result.amount} />
                  </p>
                ) : null}
                {result.paidAt ? (
                  <p className="text-[#3e4941]">
                    Thời gian ghi nhận: <DateTimeText value={result.paidAt} />
                  </p>
                ) : null}
              </div>
            </div>

            {currentState === 'Expired' ? (
              <Banner tone="warning">
                Phiên thanh toán đã hết hạn. Nếu tiền chưa bị trừ, bạn có thể tạo phiên đặt lịch mới.
              </Banner>
            ) : null}

            {currentState === 'Unknown' ? (
              <Banner tone="warning">
                Hệ thống chưa nhận được phản hồi cuối cùng từ cổng VNPAY. Bạn có thể bấm kiểm tra lại sau ít giây.
              </Banner>
            ) : null}

            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <Button
                variant="outline"
                leftIcon={<RefreshCw className="h-4 w-4" />}
                onClick={() => verifyQuery.refetch()}
                loading={verifyQuery.isFetching}
              >
                Kiểm tra lại trạng thái
              </Button>
              <Link to="/booking">
                <Button variant="secondary">Đặt lịch khác</Button>
              </Link>
              <Link to="/appointments">
                <Button variant="primary">Xem lịch khám</Button>
              </Link>
            </div>
          </div>
        ) : null}
      </Card>
    </div>
  );
};
