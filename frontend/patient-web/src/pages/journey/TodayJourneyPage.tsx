import React, { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Activity, AlertCircle, CreditCard, ShieldAlert, UserPlus } from 'lucide-react';
import { clinicalApi } from '../../api/clinicalApi';
import { patientGet } from '../../shared/lib/http';
import { createPatientRealtimeConnection } from '../../shared/lib/signalr';
import { getPatientToken } from '../../shared/lib/authStorage';
import {
  Banner,
  Button,
  Card,
  DateTimeText,
  ErrorState,
  Skeleton,
  StatusPill,
} from '../../shared/ui';
import { extractPatientError } from '../../shared/lib/errors';
import { getVNDateISO } from '../../shared/lib/datetime';
import type { PatientProfileDto } from '../../types/patient';

export const TodayJourneyPage: React.FC = () => {
  const queryClient = useQueryClient();
  const [liveAnnouncement, setLiveAnnouncement] = useState<string>('');

  const journeyQuery = useQuery({
    queryKey: ['patient', 'today-journey'],
    queryFn: () => clinicalApi.getTodayJourney(),
  });

  const journeyError = journeyQuery.isError ? extractPatientError(journeyQuery.error) : null;
  const shouldInspectProfiles = Boolean(
    journeyError && !journeyError.isPendingVerification && journeyError.status === 404,
  );

  const profilesQuery = useQuery({
    queryKey: ['patient', 'profiles'],
    queryFn: () => patientGet<PatientProfileDto[]>('/api/patient/profiles'),
    enabled: shouldInspectProfiles,
  });

  useEffect(() => {
    const conn = createPatientRealtimeConnection(
      '/hubs/patient',
      getPatientToken,
      ['JourneyUpdated', 'QueueCalled'],
      {
        onReconnected: () => {
          queryClient.invalidateQueries({ queryKey: ['patient', 'today-journey'] });
        },
        onEvent: (eventName, payload) => {
          const p = (typeof payload === 'object' && payload !== null ? payload : {}) as {
            message?: string;
            displayNumber?: string | null;
            ticketNumber?: string;
          };
          const ticketLabel = p.displayNumber || p.ticketNumber;
          const text = p.message
            ? String(p.message)
            : eventName === 'QueueCalled' && ticketLabel
              ? `Đang mời số ${ticketLabel} vào phòng`
              : `Cập nhật trạng thái khám (${eventName})`;
          setLiveAnnouncement(text);
          queryClient.invalidateQueries({ queryKey: ['patient', 'today-journey'] });
        },
      },
    );
    conn.start();
    return () => {
      conn.stop();
    };
  }, [queryClient]);

  if (journeyQuery.isLoading) {
    return (
      <Card title="Hành trình khám hôm nay">
        <Skeleton rows={5} />
      </Card>
    );
  }

  if (journeyError?.isPendingVerification) {
    return (
      <Card title="Hành trình khám hôm nay">
        <div className="flex flex-col items-start gap-4 rounded-2xl bg-[#fef3c7]/60 p-5 text-sm text-[#92400e]">
          <div className="flex items-start gap-3">
            <ShieldAlert className="h-5 w-5 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1">
              <p className="font-semibold text-[#78350f]">Hồ sơ chưa được xác minh</p>
              <p>
                Hồ sơ của bạn chưa được xác minh. Vui lòng mang CCCD/giấy tờ tới quầy tiếp nhận để xác minh, sau đó trang này sẽ hiện hành trình khám.
              </p>
            </div>
          </div>
          <Link to="/profiles">
            <Button variant="primary" size="sm">
              Đi tới trang hồ sơ &amp; xác minh
            </Button>
          </Link>
        </div>
      </Card>
    );
  }

  if (shouldInspectProfiles) {
    if (profilesQuery.isLoading) {
      return (
        <Card title="Hành trình khám hôm nay">
          <Skeleton rows={3} />
        </Card>
      );
    }

    if (profilesQuery.isError) {
      if (journeyError?.code === 'SELFPROFILENOTFOUND') {
        return (
          <Card title="Hành trình khám hôm nay">
            <div className="flex flex-col items-start gap-4 rounded-2xl bg-surface-container-low p-5 text-sm text-on-surface-variant">
              <div className="flex items-start gap-3">
                <UserPlus className="h-5 w-5 shrink-0 mt-0.5 text-primary" aria-hidden="true" />
                <div className="space-y-1">
                  <p className="font-semibold text-on-surface">Chưa có hồ sơ chính chủ hợp lệ</p>
                  <p>{journeyError.message}</p>
                </div>
              </div>
              <Link to="/profiles/new">
                <Button variant="primary" size="sm">
                  Tạo hồ sơ chính chủ
                </Button>
              </Link>
            </div>
          </Card>
        );
      }
      if (journeyError?.code === 'SELFPROFILEREJECTED') {
        return (
          <Card title="Hành trình khám hôm nay">
            <div className="flex flex-col items-start gap-4 rounded-2xl bg-error-container/70 p-5 text-sm text-[#93000a]">
              <div className="flex items-start gap-3">
                <AlertCircle className="h-5 w-5 shrink-0 mt-0.5" aria-hidden="true" />
                <div className="space-y-1">
                  <p className="font-semibold">Hồ sơ chính chủ đã bị từ chối xác minh</p>
                  <p>{journeyError.message}</p>
                </div>
              </div>
              <Link to="/profiles">
                <Button variant="primary" size="sm">
                  Xem hồ sơ &amp; xác minh
                </Button>
              </Link>
            </div>
          </Card>
        );
      }
      return (
        <ErrorState
          message={extractPatientError(profilesQuery.error).message}
          onRetry={() => {
            void journeyQuery.refetch();
            void profilesQuery.refetch();
          }}
        />
      );
    }

    const profiles = profilesQuery.data ?? [];
    const isSelfRel = (rel: string) => rel === 'Self' || rel === 'Bản thân';
    const selfProfile =
      profiles.find((p) => isSelfRel(p.relationship) && p.isActive !== false && p.isRepresentativeActive !== false) ??
      profiles.find((p) => isSelfRel(p.relationship));
    const isSelfActive = Boolean(
      selfProfile && selfProfile.isActive !== false && selfProfile.isRepresentativeActive !== false,
    );

    if (isSelfActive && selfProfile?.verificationStatus === 'Pending') {
      return (
        <Card title="Hành trình khám hôm nay">
          <div className="flex flex-col items-start gap-4 rounded-2xl bg-[#fef3c7]/60 p-5 text-sm text-[#92400e]">
            <div className="flex items-start gap-3">
              <ShieldAlert className="h-5 w-5 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1">
                <p className="font-semibold text-[#78350f]">Hồ sơ chưa được xác minh</p>
                <p>
                  Hồ sơ của bạn chưa được xác minh. Vui lòng mang CCCD/giấy tờ tới quầy tiếp nhận để xác minh, sau đó trang này sẽ hiện hành trình khám.
                </p>
              </div>
            </div>
            <Link to={`/profiles/${selfProfile.patientId}/verification`}>
              <Button variant="primary" size="sm">
                Xem trạng thái xác minh
              </Button>
            </Link>
          </div>
        </Card>
      );
    }

    if (isSelfActive && selfProfile?.verificationStatus === 'Rejected') {
      return (
        <Card title="Hành trình khám hôm nay">
          <div className="flex flex-col items-start gap-4 rounded-2xl bg-error-container/70 p-5 text-sm text-[#93000a]">
            <div className="flex items-start gap-3">
              <AlertCircle className="h-5 w-5 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1">
                <p className="font-semibold">Hồ sơ chính chủ đã bị từ chối xác minh</p>
                <p>
                  {selfProfile.rejectionReason
                    ? `Lý do: ${selfProfile.rejectionReason}. `
                    : ''}
                  Vui lòng kiểm tra thông tin hồ sơ và gửi lại yêu cầu xác minh tại quầy tiếp nhận.
                </p>
              </div>
            </div>
            <Link to={`/profiles/${selfProfile.patientId}/verification`}>
              <Button variant="primary" size="sm">
                Đi tới trang xác minh
              </Button>
            </Link>
          </div>
        </Card>
      );
    }

    if (!selfProfile || !isSelfActive || selfProfile.verificationStatus === 'Revoked') {
      return (
        <Card title="Hành trình khám hôm nay">
          <div className="flex flex-col items-start gap-4 rounded-2xl bg-surface-container-low p-5 text-sm text-on-surface-variant">
            <div className="flex items-start gap-3">
              <UserPlus className="h-5 w-5 shrink-0 mt-0.5 text-primary" aria-hidden="true" />
              <div className="space-y-1">
                <p className="font-semibold text-on-surface">Chưa có hồ sơ chính chủ hợp lệ</p>
                <p>
                  Tài khoản của bạn chưa có hồ sơ chính chủ (Bản thân) đang hoạt động. Vui lòng tạo hồ sơ chính chủ để theo dõi hành trình khám trong ngày.
                </p>
              </div>
            </div>
            <Link to="/profiles/new">
              <Button variant="primary" size="sm">
                Tạo hồ sơ chính chủ
              </Button>
            </Link>
          </div>
        </Card>
      );
    }

    return (
      <Card title="Hành trình khám hôm nay">
        <div className="flex flex-col items-start gap-4 rounded-2xl bg-surface-container-low p-5 text-sm text-on-surface-variant">
          <p className="font-semibold text-on-surface">Không xác định được hồ sơ chính chủ</p>
          <p>Không xác định được hồ sơ chính chủ để hiển thị hành trình. Vui lòng liên hệ quầy tiếp nhận.</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => journeyQuery.refetch()}>
              Tải lại
            </Button>
            <Link to="/profiles">
              <Button variant="primary" size="sm">
                Xem danh sách hồ sơ
              </Button>
            </Link>
          </div>
        </div>
      </Card>
    );
  }

  if (journeyQuery.isError || !journeyQuery.data) {
    return (
      <ErrorState
        message={journeyError?.message || extractPatientError(journeyQuery.error).message}
        onRetry={() => journeyQuery.refetch()}
      />
    );
  }

  const j = journeyQuery.data;
  const isPastJourneyDate = Boolean(j.serviceDate && j.serviceDate.slice(0, 10) < getVNDateISO());

  return (
    <div className="space-y-6">
      <div>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-secondary-container/75 px-3 py-0.5 text-xs font-semibold text-[#005231] mb-2">
          Theo dõi thời gian thực
        </span>
        <h1 className="text-2xl sm:text-3xl font-bold text-on-surface tracking-tight">Hành trình khám hôm nay</h1>
        <p className="mt-1 text-sm text-on-surface-variant">
          Người khám: <strong className="text-on-surface">{j.patientName}</strong> • Ngày{' '}
          <DateTimeText value={j.serviceDate} mode="date" />
        </p>
      </div>

      <div aria-live="polite" className="rounded-2xl bg-secondary-container/55 p-5 text-sm text-[#005231] shadow-sm">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-primary text-white flex items-center justify-center shrink-0">
            <Activity className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <p className="font-bold text-base">Thông báo lượt gọi hiện tại</p>
            <p className="mt-1">{j.currentCallText || liveAnnouncement || 'Vui lòng theo dõi bảng gọi số tại khu vực chờ.'}</p>
          </div>
        </div>
      </div>

      {j.unpaidClsCount > 0 ? (
        <Banner
          tone="warning"
          title={`Bạn có ${j.unpaidClsCount} dịch vụ cận lâm sàng chờ thanh toán`}
          action={
            <Link to="/cls-payments">
              <Button size="sm" variant="primary" leftIcon={<CreditCard className="h-4 w-4" />}>
                Thanh toán ngay
              </Button>
            </Link>
          }
        >
          Hoàn tất thanh toán trong thời hạn để được gọi vào phòng xét nghiệm / chẩn đoán hình ảnh.
        </Banner>
      ) : null}

      <Card title="Các chặng thực hiện trong ngày" subtitle="Tiến trình khám chữa bệnh tại phòng khám">
        {j.steps.length === 0 ? (
          <div className="rounded-2xl bg-surface-container-low/75 p-5 text-sm text-on-surface-variant space-y-3">
            <p className="font-semibold text-on-surface">Hôm nay bạn chưa có chặng khám nào đang mở</p>
            <p>
              Nếu bạn có lượt khám bỏ dở từ ngày trước, hệ thống đã đóng tự động vào cuối ngày để bạn có thể tiếp nhận hoặc đặt lượt khám mới.
            </p>
            <div className="flex flex-wrap gap-2">
              <Link to="/appointments">
                <Button size="sm" variant="outline">
                  Xem lịch khám của tôi
                </Button>
              </Link>
              <Link to="/booking">
                <Button size="sm" variant="primary">
                  Đặt lịch khám mới
                </Button>
              </Link>
            </div>
          </div>
        ) : (
          <ol className="relative space-y-4">
            {j.steps.map((step, index) => {
              const isWaitingClsReturn = step.title === 'Quay lại bác sĩ' && step.status === 'Deferred';
              const isCancelledPastStep = step.status === 'Cancelled' && isPastJourneyDate;
              return (
                <li
                  key={step.id}
                  className="flex flex-wrap items-start justify-between gap-3 rounded-2xl bg-surface-container-low/75 p-4 transition-colors hover:bg-surface-container-low"
                >
                  <div className="flex items-start gap-3.5">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-bold text-white shadow-sm">
                      {index + 1}
                    </span>
                    <div>
                      <p className="font-semibold text-on-surface">{step.title}</p>
                      <p className="text-sm text-on-surface-variant">{step.location}</p>
                      {step.detail ? (
                        <p className="mt-1 text-xs text-on-surface-variant">{step.detail}</p>
                      ) : isWaitingClsReturn ? (
                        <p className="mt-1 text-xs text-on-surface-variant">
                          Khi đủ kết quả, hệ thống tự xếp bạn vào hàng chờ gặp lại bác sĩ.
                        </p>
                      ) : isCancelledPastStep ? (
                        <p className="mt-1 text-xs text-on-surface-variant">
                          Vé đã được đóng tự động do đã qua ngày khám.
                        </p>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {step.displayNumber || step.queueNumber ? (
                      <span className="rounded-xl bg-surface-container-lowest px-3 py-1 text-xs font-bold tabular-nums text-primary shadow-sm">
                        Số {step.displayNumber || step.queueNumber}
                      </span>
                    ) : null}
                    <StatusPill
                      status={step.status}
                      labelOverride={
                        isWaitingClsReturn
                          ? 'Chờ kết quả cận lâm sàng'
                          : isCancelledPastStep
                            ? 'Vé đã hủy do quá ngày khám'
                            : undefined
                      }
                      toneOverride={isWaitingClsReturn ? 'warning' : isCancelledPastStep ? 'neutral' : undefined}
                    />
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </Card>
    </div>
  );
};
