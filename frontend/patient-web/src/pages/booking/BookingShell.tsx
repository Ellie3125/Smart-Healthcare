import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Calendar,
  ChevronDown,
  ChevronUp,
  Info,
  LogOut,
  MapPin,
  RotateCcw,
  Stethoscope,
  User,
  UserCheck,
} from 'lucide-react';
import { Banner, Button, Card, DateTimeText, MoneyText, Stepper } from '../../shared/ui';
import type { BookingAttemptDetail } from '../../types/booking';
import { BOOKING_STEPS } from './bookingFlow';

export interface BookingSummarySidebarData {
  patientName?: string;
  specialtyName?: string;
  serviceDate?: string;
  doctorName?: string;
  doctorRankName?: string;
  roomName?: string;
  consultationFee?: number | null;
}

export interface BookingShellProps {
  currentStepIndex: number;
  readOnlySteps?: boolean;
  onStepClick?: (idx: number) => void;
  onReset?: () => void;
  activeHold?: BookingAttemptDetail;
  activeHoldDoctorName?: string;
  stepTitle: string;
  stepSubtitle?: string;
  stepHeaderActions?: React.ReactNode;
  summary: BookingSummarySidebarData;
  footerLeft?: React.ReactNode;
  footerRight?: React.ReactNode;
  mobilePrimaryAction?: React.ReactNode;
  children: React.ReactNode;
}

export const BookingShell: React.FC<BookingShellProps> = ({
  currentStepIndex,
  readOnlySteps = false,
  onStepClick,
  onReset,
  activeHold,
  activeHoldDoctorName,
  stepTitle,
  stepSubtitle,
  stepHeaderActions,
  summary,
  footerLeft,
  footerRight,
  mobilePrimaryAction,
  children,
}) => {
  const [mobileSummaryExpanded, setMobileSummaryExpanded] = useState(false);

  const filledCount = [
    Boolean(summary.patientName),
    Boolean(summary.specialtyName),
    Boolean(summary.serviceDate),
    Boolean(summary.doctorName),
  ].filter(Boolean).length;

  const currentStep = BOOKING_STEPS[currentStepIndex] ?? BOOKING_STEPS[0];

  const summaryRows = (
    <dl className="space-y-3 text-sm">
      <div className="flex items-start gap-2.5">
        <User className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <dt className="text-xs text-on-surface-variant">Người khám</dt>
          <dd className={summary.patientName ? 'font-semibold text-on-surface' : 'italic text-on-surface-variant/80'}>
            {summary.patientName || 'Chưa chọn người khám'}
          </dd>
        </div>
      </div>

      <div className="flex items-start gap-2.5">
        <Stethoscope className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <dt className="text-xs text-on-surface-variant">Chuyên khoa</dt>
          <dd className={summary.specialtyName ? 'font-semibold text-on-surface' : 'italic text-on-surface-variant/80'}>
            {summary.specialtyName || 'Chưa chọn chuyên khoa'}
          </dd>
        </div>
      </div>

      <div className="flex items-start gap-2.5">
        <Calendar className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <dt className="text-xs text-on-surface-variant">Ngày khám</dt>
          <dd className={summary.serviceDate ? 'font-semibold text-on-surface' : 'italic text-on-surface-variant/80'}>
            {summary.serviceDate ? <DateTimeText value={summary.serviceDate} mode="date" /> : 'Chưa chọn ngày khám'}
          </dd>
        </div>
      </div>

      <div className="flex items-start gap-2.5">
        <UserCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <dt className="text-xs text-on-surface-variant">Bác sĩ</dt>
          <dd className={summary.doctorName ? 'font-semibold text-on-surface' : 'italic text-on-surface-variant/80'}>
            {summary.doctorName || 'Chưa chọn bác sĩ'}
            {summary.doctorRankName ? (
              <span className="block text-xs font-normal text-on-surface-variant">{summary.doctorRankName}</span>
            ) : null}
          </dd>
        </div>
      </div>

      {summary.roomName ? (
        <div className="flex items-start gap-2.5">
          <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <dt className="text-xs text-on-surface-variant">Phòng khám</dt>
            <dd className="font-semibold text-on-surface">{summary.roomName}</dd>
          </div>
        </div>
      ) : null}

      <div className="border-t border-surface-container-low pt-3 flex items-center justify-between">
        <span className="text-xs font-medium text-on-surface-variant">Phí dự kiến</span>
        {typeof summary.consultationFee === 'number' && summary.consultationFee > 0 ? (
          <MoneyText amount={summary.consultationFee} className="text-lg font-bold text-primary" />
        ) : (
          <span className="text-sm font-medium text-on-surface-variant">—</span>
        )}
      </div>
    </dl>
  );

  return (
    <div className="space-y-5 pb-36 md:pb-0">
      {/* Top header bar */}
      <div className="rounded-2xl border border-surface-container-highest/70 bg-surface-container-lowest px-4 py-3.5 sm:px-6 shadow-[0_1px_10px_rgba(15,31,24,0.04)]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <h1 className="text-lg sm:text-xl font-bold text-on-surface tracking-tight">Đặt lịch khám</h1>
            <span className="inline-flex items-center rounded-full bg-secondary-container/75 px-2.5 py-0.5 text-xs font-semibold text-[#005231]">
              Trực tuyến
            </span>
          </div>

          <div className="hidden md:block">
            <Stepper
              steps={BOOKING_STEPS}
              currentStepIndex={currentStepIndex}
              onStepClick={readOnlySteps ? undefined : onStepClick}
            />
          </div>

          <div className="flex items-center gap-2">
            {onReset ? (
              <Button
                variant="ghost"
                size="sm"
                leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
                onClick={onReset}
              >
                Làm mới
              </Button>
            ) : null}
            <Link to="/appointments">
              <Button variant="outline" size="sm" leftIcon={<LogOut className="h-3.5 w-3.5" />}>
                Thoát
              </Button>
            </Link>
          </div>
        </div>

        {/* Mobile compact stepper */}
        <div className="mt-2.5 flex items-center justify-between border-t border-surface-container-low pt-2.5 text-xs md:hidden">
          <span className="font-semibold text-primary">
            Bước {currentStepIndex + 1}/{BOOKING_STEPS.length} · {currentStep.label}
          </span>
          <span className="tabular-nums text-on-surface-variant">{filledCount}/4 thông tin</span>
        </div>
      </div>

      {activeHold ? (
        <Banner
          tone="warning"
          title="Bạn đang có giữ chỗ chưa hoàn tất thanh toán"
          action={
            <Link to={`/booking/attempt/${activeHold.bookingAttemptId}`}>
              <Button size="sm" variant="warning">
                Tiếp tục thanh toán
              </Button>
            </Link>
          }
        >
          Phiên giữ chỗ
          {activeHoldDoctorName ? (
            <>
              {' '}cho bác sĩ <strong>{activeHoldDoctorName}</strong>
            </>
          ) : null}{' '}
          ngày <DateTimeText value={activeHold.serviceDate} mode="date" /> đang chờ hoàn tất.
        </Banner>
      ) : null}

      {/* Main 2-column layout (lg: 8/4; md: stacked) */}
      <div className="grid gap-6 lg:grid-cols-12 items-start">
        <div className="lg:col-span-8 space-y-4 min-w-0">
          <Card
            title={
              <span className="inline-flex items-center gap-2.5">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-bold text-white">
                  {currentStepIndex + 1}
                </span>
                <span>{stepTitle}</span>
              </span>
            }
            subtitle={stepSubtitle}
            actions={stepHeaderActions}
          >
            {children}
          </Card>

          {(footerLeft || footerRight) ? (
            <div className="hidden md:flex items-center justify-between gap-3">
              <div>{footerLeft}</div>
              <div>{footerRight}</div>
            </div>
          ) : null}
        </div>

        <aside className="hidden md:block lg:col-span-4 lg:sticky lg:top-24 space-y-4">
          <Card
            title="Thông tin đặt lịch"
            actions={
              <span className="rounded-full bg-surface-container-low px-2.5 py-0.5 text-xs font-semibold tabular-nums text-primary">
                {filledCount}/4
              </span>
            }
          >
            {summaryRows}
          </Card>

          <Card
            title={
              <span className="inline-flex items-center gap-1.5 text-base">
                <Info className="h-4 w-4 text-primary" aria-hidden="true" />
                Lưu ý quan trọng
              </span>
            }
          >
            <ul className="space-y-2 text-xs text-on-surface-variant list-disc pl-4 leading-relaxed">
              <li>Có mặt trước giờ làm thủ tục 15–30 phút và mang theo bản gốc CCCD/VNeID.</li>
              <li>Số thứ tự khám được cấp khi tiếp tân check-in tại quầy.</li>
              <li>Miễn phí đổi lịch hoặc hủy hoàn 100% viện phí trước 05:00 sáng ngày khám.</li>
            </ul>
          </Card>
        </aside>
      </div>

      {/* Mobile sticky summary bar (<768px), đặt ngay trên thanh bottom nav của PatientLayout (bottom-16) */}
      <div className="fixed bottom-16 inset-x-0 z-30 border-t border-surface-container-highest bg-surface-container-lowest/95 backdrop-blur px-4 py-3 shadow-[0_-4px_16px_rgba(15,31,24,0.08)] md:hidden">
        {mobileSummaryExpanded ? (
          <div className="mb-3 max-h-[50vh] overflow-y-auto border-b border-surface-container-low pb-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-semibold text-on-surface">Thông tin đặt lịch</span>
              <span className="rounded-full bg-surface-container-low px-2 py-0.5 text-xs font-semibold tabular-nums text-primary">
                {filledCount}/4
              </span>
            </div>
            {summaryRows}
          </div>
        ) : null}

        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setMobileSummaryExpanded((v) => !v)}
            className="flex min-w-0 flex-1 items-center gap-2 text-left"
            aria-expanded={mobileSummaryExpanded}
          >
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-semibold text-on-surface">
                {summary.doctorName || summary.specialtyName || summary.patientName || 'Thông tin đặt lịch'}
              </p>
              <p className="truncate text-xs text-on-surface-variant">
                {summary.serviceDate ? <DateTimeText value={summary.serviceDate} mode="date" /> : 'Chưa chọn ngày'}
                {typeof summary.consultationFee === 'number' && summary.consultationFee > 0 ? (
                  <>
                    {' '}• <MoneyText amount={summary.consultationFee} className="text-primary" />
                  </>
                ) : null}
              </p>
            </div>
            {mobileSummaryExpanded ? (
              <ChevronDown className="h-4 w-4 shrink-0 text-on-surface-variant" aria-hidden="true" />
            ) : (
              <ChevronUp className="h-4 w-4 shrink-0 text-on-surface-variant" aria-hidden="true" />
            )}
          </button>

          <div className="flex items-center gap-2 shrink-0">
            {footerLeft}
            {mobilePrimaryAction ?? footerRight}
          </div>
        </div>
      </div>
    </div>
  );
};
