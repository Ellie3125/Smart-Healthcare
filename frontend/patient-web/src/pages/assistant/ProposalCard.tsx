import React, { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { bookingApi } from '../../api/bookingApi';
import { formatDateVN } from '../../shared/lib/datetime';
import { extractPatientError } from '../../shared/lib/errors';
import { createIdempotencyKey, formatVND } from '../../shared/lib/money';
import { Button } from '../../shared/ui';
import type { ChatProposal } from '../../types/assistant';
import type { BookingSummary } from '../../types/booking';

const ACTIONS: Record<ChatProposal['action'], { title: string; button: string }> = {
  Book: { title: 'Xác nhận đặt lịch', button: 'Giữ chỗ và thanh toán' },
  Reschedule: { title: 'Xác nhận đổi lịch', button: 'Xác nhận đổi lịch' },
  Cancel: { title: 'Xác nhận hủy lịch', button: 'Xác nhận hủy lịch' },
};

/** Mã lỗi của lệnh đổi/hủy (docs/api/scheduling.md §4.7) chưa có câu trong shared/lib/errors. */
const CHANGE_ERRORS: Record<string, string> = {
  APPOINTMENTNOTFOUND: 'Không tìm thấy lịch hẹn, hoặc bạn không còn quyền với hồ sơ này.',
  INVALIDAPPOINTMENTSTATE: 'Lịch hẹn không còn ở trạng thái chờ khám nên không đổi hoặc hủy được.',
  RESCHEDULECUTOFFPASSED: 'Đã quá mốc 05:00 sáng ngày khám nên không thể đổi lịch.',
  DIFFERENTFEE: 'Chỉ đổi được sang bác sĩ có cùng mức phí khám.',
  DOCTORNOTFOUND: 'Bác sĩ này không còn nhận lịch khám. Vui lòng chọn bác sĩ khác.',
  DAYNOTFOUND: 'Bác sĩ không nhận lịch trong ngày này. Vui lòng chọn ngày khác.',
  SAMEDAY: 'Lịch mới trùng với lịch hiện tại. Vui lòng chọn ngày hoặc bác sĩ khác.',
};
const errorMessage = (err: unknown) => {
  const error = extractPatientError(err);
  return CHANGE_ERRORS[error.code.toUpperCase()] ?? error.message;
};

/**
 * Thẻ xác nhận của chatbot (contract docs/api/chatbot.md §4). Chatbot chỉ dựng thẻ; lệnh chỉ chạy khi người dùng bấm nút,
 * gọi API có sẵn bằng phiên của họ và chỉ báo xong theo phản hồi API (BOT-05).
 * `patientId` là người nhà ghi trên thẻ, hoặc hồ sơ của lúc gửi tin nhắn; không phải hồ sơ đang chọn.
 */
export const ProposalCard: React.FC<{
  proposal: ChatProposal;
  patientId: string;
  patientName: string;
  onDone?: (result: string) => void;
}> = ({ proposal, patientId, patientName, onDone }) => {
  const { action, doctorId, serviceDate } = proposal;
  const appointmentId = proposal.appointmentId ?? '';
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // Mỗi thẻ một bộ khóa: bấm lại sau lỗi mạng vẫn là cùng một lệnh.
  const [keys] = useState(() => ({ attempt: createIdempotencyKey(), command: createIdempotencyKey('chat') }));

  const previewKey = ['patient', 'cancel-preview', appointmentId];
  const previewQuery = useQuery({
    queryKey: previewKey,
    queryFn: () => bookingApi.previewCancelRefund(appointmentId),
    enabled: action === 'Cancel' && !proposal.result,
  });
  const shownRefund = previewQuery.data?.refundAmount;

  const running = useRef(false); // isPending chỉ đổi ở lần vẽ sau, không chặn được bấm đúp
  const mutation = useMutation({
    mutationFn: async (): Promise<{ done: boolean; message: string }> => {
      if (action === 'Book') {
        const { bookingAttemptId } = await bookingApi.createAttempt(patientId, serviceDate, keys.attempt);
        await bookingApi.createHold(bookingAttemptId, { doctorId, serviceDate }, keys.command);
        const summary: BookingSummary = {
          patientId,
          patientName,
          doctorId,
          doctorName: proposal.doctorName ?? '',
          doctorRankName: proposal.doctorRankName ?? '',
          specialtyName: proposal.specialtyName ?? '',
          serviceDate,
          amount: proposal.fee,
        };
        navigate(`/booking/attempt/${bookingAttemptId}`, { state: summary });
        return { done: true, message: 'Đã giữ chỗ từ thẻ này. Lịch chỉ được xác nhận sau khi bạn thanh toán.' };
      }

      if (action === 'Reschedule') {
        const res = await bookingApi.rescheduleAppointment(
          appointmentId,
          { targetDoctorId: doctorId, targetServiceDate: serviceDate },
          keys.command,
        );
        // 202 { operationId }: lệnh cùng khóa còn đang chạy, chưa có lịch mới.
        return 'appointmentId' in res
          ? { done: true, message: `Đã đổi sang ngày ${formatDateVN(serviceDate)}.` }
          : { done: true, message: 'Yêu cầu đổi lịch đang được xử lý. Bạn xem kết quả ở Lịch của tôi.' };
      }

      // Mốc 05:00 có thể đã qua từ lúc hiện thẻ: đọc lại, số tiền khác thì cho xem lại trước khi hủy.
      const fresh = await bookingApi.previewCancelRefund(appointmentId);
      if (fresh.refundAmount !== shownRefund) {
        queryClient.setQueryData(previewKey, fresh);
        return { done: false, message: 'Số tiền hoàn vừa thay đổi. Bạn kiểm tra lại rồi bấm xác nhận lần nữa.' };
      }
      const res = await bookingApi.cancelAppointment(appointmentId, 'Bệnh nhân hủy qua trợ lý', keys.command);
      if (res.refundAmount !== fresh.refundAmount) {
        return { done: true, message: 'Yêu cầu hủy đã được ghi nhận. Bạn xem kết quả ở Lịch của tôi.' };
      }
      return {
        done: true,
        message: res.refundAmount > 0
          ? `Đã hủy lịch. Nhận hoàn ${formatVND(res.refundAmount)} tiền mặt tại quầy.`
          : 'Đã hủy lịch. Lịch này không được hoàn phí khám.',
      };
    },
    onSettled: () => {
      running.current = false;
    },
    onSuccess: ({ done, message }) => {
      if (!done) return;
      onDone?.(message);
      void queryClient.invalidateQueries({ queryKey: ['patient', 'appointments'] });
    },
  });

  const done = mutation.data?.done === true || Boolean(proposal.result);
  const message = mutation.data?.message ?? proposal.result;
  const previewFailed = action === 'Cancel' && previewQuery.isError;

  return (
    <section
      aria-label={ACTIONS[action].title}
      className="mt-3 rounded-xl bg-surface-container-low/80 p-3 text-xs ring-1 ring-primary/30"
    >
      <h3 className="font-semibold text-on-surface">{ACTIONS[action].title}</h3>
      <p className="mt-1">{proposal.summary}</p>
      {patientName ? <p className="mt-1">Người khám: {patientName}</p> : null}
      {action === 'Cancel' && previewQuery.isLoading ? <p className="mt-1">Đang tính số tiền hoàn...</p> : null}
      {action === 'Cancel' && previewQuery.data ? (
        <p className="mt-1">
          Hoàn phí: <strong>{formatVND(previewQuery.data.refundAmount, { showZero: true })}</strong>.{' '}
          {previewQuery.data.policyExplanation}
        </p>
      ) : null}
      {action === 'Book' && !done ? <p className="mt-1">Chỗ được giữ 5 phút để bạn thanh toán qua VNPAY.</p> : null}

      {message ? (
        <p role="status" className="mt-2 font-medium">
          {message}
        </p>
      ) : null}
      {mutation.isError || previewFailed ? (
        <p role="alert" className="mt-2 font-medium text-error">
          {errorMessage(mutation.error ?? previewQuery.error)}
        </p>
      ) : null}

      {done ? (
        <Link to="/appointments" className="mt-2 inline-block font-semibold text-primary underline">
          Lịch của tôi
        </Link>
      ) : (
        <Button
          size="sm"
          className="mt-2"
          variant={action === 'Cancel' ? 'danger' : 'primary'}
          loading={mutation.isPending}
          disabled={action === 'Cancel' && shownRefund === undefined}
          onClick={() => {
            if (running.current) return;
            running.current = true;
            mutation.mutate();
          }}
        >
          {ACTIONS[action].button}
        </Button>
      )}
    </section>
  );
};
