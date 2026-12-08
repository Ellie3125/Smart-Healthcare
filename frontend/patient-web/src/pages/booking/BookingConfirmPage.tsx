import React, { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { CreditCard, ShieldCheck } from 'lucide-react';
import { bookingApi, PENDING_PAYMENT_KEY, savePendingPaymentSummary } from '../../api/bookingApi';
import type { BookingSummary } from '../../types/booking';
import {
  Banner,
  Button,
  Card,
  Countdown,
  ErrorState,
  MoneyText,
  Skeleton,
  StatusPill,
  useToast,
} from '../../shared/ui';
import { extractPatientError } from '../../shared/lib/errors';
import { BookingShell } from './BookingShell';

function buildRetryBookingUrl(summary: BookingSummary | null): string {
  if (!summary || (!summary.specialtyId && !summary.serviceDate && !summary.patientId)) {
    return '/booking';
  }
  const params = new URLSearchParams();
  params.set('step', '3');
  if (summary.patientId) params.set('patientId', summary.patientId);
  if (summary.specialtyId) params.set('specialtyId', summary.specialtyId);
  if (summary.serviceDate) params.set('date', summary.serviceDate);
  if (summary.rankId) params.set('rankId', summary.rankId);
  return `/booking?${params.toString()}`;
}

export const BookingConfirmPage: React.FC = () => {
  const { bookingAttemptId = '' } = useParams<{ bookingAttemptId: string }>();
  const navigate = useNavigate();
  const { pushToast } = useToast();
  const [expired, setExpired] = useState(false);
  // Thông tin đã chọn ở màn trước; mất khi mở lại trực tiếp vì Backend chưa trả đủ trong tiến trình.
  const summary = (useLocation().state as BookingSummary | null) ?? null;

  const attemptQuery = useQuery({
    queryKey: ['patient', 'booking-attempt', bookingAttemptId],
    queryFn: () => bookingApi.getBookingAttempt(bookingAttemptId),
    enabled: Boolean(bookingAttemptId),
  });

  const checkoutMutation = useMutation({
    mutationFn: () => bookingApi.createVnpayCheckout(bookingAttemptId),
    onSuccess: (res) => {
      sessionStorage.setItem(PENDING_PAYMENT_KEY, res.paymentIntentId);
      savePendingPaymentSummary(res.paymentIntentId, summary);
      if (res.paymentUrl.startsWith('/')) {
        navigate(res.paymentUrl);
      } else {
        window.location.assign(res.paymentUrl);
      }
    },
    onError: (err) => {
      const parsed = extractPatientError(err);
      const codeUpper = parsed.code.toUpperCase();
      if (
        codeUpper === 'HOLDEXPIRED' ||
        codeUpper === 'HOLD_EXPIRED' ||
        codeUpper === 'INVALIDATTEMPTSTATE' ||
        codeUpper === 'INVALID_ATTEMPT_STATE'
      ) {
        setExpired(true);
      }
      pushToast(parsed.message, 'danger');
    },
  });

  const retryUrl = buildRetryBookingUrl(summary);

  if (attemptQuery.isLoading) {
    return (
      <Card title="Đang tải thông tin giữ chỗ">
        <Skeleton rows={4} />
      </Card>
    );
  }

  if (attemptQuery.isError || !attemptQuery.data) {
    return (
      <ErrorState
        message={extractPatientError(attemptQuery.error).message}
        onRetry={() => attemptQuery.refetch()}
      />
    );
  }

  const attempt = attemptQuery.data;
  const isPaid = attempt.status === 'Confirming' || attempt.status === 'Confirmed';
  const isHoldExpired = !isPaid && (expired || (attempt.status !== 'Held' && attempt.status !== 'WaitingPayment'));
  const pillStatus = isPaid
    ? 'Confirmed'
    : isHoldExpired
      ? 'Expired'
      : attempt.status === 'Held'
        ? 'Hold'
        : 'PendingPayment';

  return (
    <BookingShell
      currentStepIndex={3}
      readOnlySteps
      stepTitle="Hoàn tất thanh toán giữ chỗ"
      stepSubtitle={`Mã phiên giữ chỗ: ${attempt.bookingAttemptId}`}
      stepHeaderActions={
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill status={pillStatus} />
          {isPaid || !attempt.expiresAtUtc ? null : (
            <Countdown
              expiresAt={attempt.expiresAtUtc}
              label="Giữ chỗ còn"
              onExpire={() => setExpired(true)}
            />
          )}
        </div>
      }
      summary={{
        patientName: summary?.patientName,
        specialtyName: summary?.specialtyName,
        serviceDate: summary?.serviceDate,
        doctorName: summary?.doctorName,
        doctorRankName: summary?.doctorRankName,
        roomName: summary?.roomName,
        consultationFee: summary?.amount,
      }}
      footerLeft={
        <Link to={retryUrl}>
          <Button variant="outline" disabled={checkoutMutation.isPending}>
            Chọn lại lịch
          </Button>
        </Link>
      }
      footerRight={
        <Button
          variant="primary"
          leftIcon={<CreditCard className="h-4 w-4" />}
          disabled={isHoldExpired || isPaid}
          loading={checkoutMutation.isPending}
          onClick={() => checkoutMutation.mutate()}
        >
          Thanh toán qua VNPAY
        </Button>
      }
    >
      <div className="space-y-4">
        {isPaid ? (
          <Banner
            tone="success"
            title="Lịch khám đã được thanh toán"
            action={
              <Link to="/appointments">
                <Button size="sm" variant="primary">
                  Xem lịch của tôi
                </Button>
              </Link>
            }
          >
            Hệ thống đã ghi nhận thanh toán cho phiên đặt lịch này.
          </Banner>
        ) : null}

        {isHoldExpired ? (
          <Banner
            tone="danger"
            title="Phiên giữ chỗ đã hết hạn"
            action={
              <Link to={retryUrl}>
                <Button size="sm" variant="primary">
                  Chọn lại lịch
                </Button>
              </Link>
            }
          >
            Thời gian giữ chỗ 5 phút đã kết thúc. Vui lòng quay lại để chọn suất khám mới.
          </Banner>
        ) : null}

        {summary && summary.amount > 0 ? (
          <div className="rounded-2xl bg-secondary-container/50 p-4 flex items-center justify-between">
            <span className="text-sm font-medium text-[#005231]">Số tiền thanh toán</span>
            <MoneyText amount={summary.amount} className="text-2xl font-bold text-primary" />
          </div>
        ) : (
          <p className="text-sm text-on-surface-variant">
            Số tiền phí khám và chi tiết phiên sẽ hiển thị trên trang thanh toán VNPAY.
          </p>
        )}

        <div className="rounded-xl bg-surface-container-low/75 p-3.5 flex items-start gap-2.5 text-xs text-on-surface-variant">
          <ShieldCheck className="h-4 w-4 text-primary shrink-0 mt-0.5" aria-hidden="true" />
          <span>Giao dịch được xác thực qua cổng VNPAY và bảo vệ chống nhấn trùng bằng Idempotency-Key.</span>
        </div>
      </div>
    </BookingShell>
  );
};
