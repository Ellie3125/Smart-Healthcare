import React, { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Calendar,
  Check,
  Clock,
  Info,
  MessageSquare,
  Search,
  ShieldAlert,
  Stethoscope,
  UserPlus,
} from 'lucide-react';
import { bookingApi, PENDING_PAYMENT_KEY, savePendingPaymentSummary } from '../../api/bookingApi';
import { patientGet } from '../../shared/lib/http';
import { CATALOG_CACHE_OPTIONS } from '../../shared/api/cacheTimes';
import { getVNDateISO } from '../../shared/lib/datetime';
import { extractPatientError } from '../../shared/lib/errors';
import { createIdempotencyKey } from '../../shared/lib/money';
import {
  Banner,
  Button,
  DatePicker,
  DateTimeText,
  Dialog,
  EmptyState,
  ErrorState,
  MoneyText,
  PaginationBar,
  Select,
  Skeleton,
  StatusPill,
  useToast,
} from '../../shared/ui';
import type { BookingSummary } from '../../types/booking';
import type { PatientProfileDto } from '../../types/patient';
import { BookingShell } from './BookingShell';
import { ProfileFormModal } from './ProfileFormModal';
import {
  addDaysISO,
  formatRelationshipLabel,
  getNext7VNDays,
  isBookableProfile,
  isSelfRelationship,
  normalizeVietnamese,
} from './bookingFlow';

const BACK_TO_STEP3_CODES = new Set([
  'FULL',
  'SLOT_FULL',
  'QUOTA_EXCEEDED',
  'ALREADYCLAIMED',
  'ALREADY_CLAIMED',
  'DAYCLOSED',
  'DAY_CLOSED',
  'CUTOFFPASSED',
  'CUTOFF_PASSED',
]);

const BACK_TO_STEP1_CODES = new Set(['PATIENTNOTFOUND', 'PATIENT_NOT_FOUND']);

export const BookingDoctorsPage: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { pushToast } = useToast();

  // Trạng thái lựa chọn chính đọc từ query string để Back/F5/chia sẻ giữ đúng bước.
  const rawStep = Number(searchParams.get('step') || '1');
  const step = rawStep >= 1 && rawStep <= 4 ? rawStep : 1;
  const patientIdParam = searchParams.get('patientId') || '';
  const specialtyId = searchParams.get('specialtyId') || '';
  const dateParam = searchParams.get('date') || '';
  const rankId = searchParams.get('rankId') || '';
  const doctorId = searchParams.get('doctorId') || '';

  const [page, setPage] = useState(1);
  const [specialtySearch, setSpecialtySearch] = useState('');
  const [doctorSearch, setDoctorSearch] = useState('');
  const [showOtherDate, setShowOtherDate] = useState(false);
  const [profileModalMode, setProfileModalMode] = useState<'self' | 'relative' | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const todayIso = getVNDateISO();
  const effectiveDate = dateParam || todayIso;

  const updateParams = (patch: Record<string, string | null | undefined>, replace = false) => {
    const next = new URLSearchParams(searchParams);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === undefined || v === '') {
        next.delete(k);
      } else {
        next.set(k, v);
      }
    }
    setSearchParams(next, { replace });
  };

  // --- Queries ---
  const profilesQuery = useQuery({
    queryKey: ['patient', 'profiles'],
    queryFn: () => patientGet<PatientProfileDto[]>('/api/patient/profiles'),
  });

  const specialtiesQuery = useQuery({
    queryKey: ['patient', 'specialties'],
    queryFn: () => bookingApi.listSpecialties(),
    ...CATALOG_CACHE_OPTIONS.CATALOG_STATIC,
  });

  const ranksQuery = useQuery({
    queryKey: ['patient', 'doctor-ranks'],
    queryFn: () => bookingApi.listDoctorRanks(),
    ...CATALOG_CACHE_OPTIONS.CATALOG_STATIC,
  });

  const recoverableQuery = useQuery({
    queryKey: ['patient', 'recoverable-attempts'],
    queryFn: () => bookingApi.listRecoverableAttempts(),
  });

  const doctorsQuery = useQuery({
    // Response chứa availableSlots (số chỗ còn lại) nên giữ staleTime = 0, không cache.
    queryKey: [
      'patient',
      'doctors',
      {
        serviceDate: effectiveDate,
        specialtyId: specialtyId && specialtyId !== 'all' ? specialtyId : '',
        doctorRankId: rankId,
        page,
        pageSize: 12,
      },
    ],
    queryFn: () =>
      bookingApi.searchDoctors({
        serviceDate: effectiveDate,
        specialtyId: specialtyId && specialtyId !== 'all' ? specialtyId : undefined,
        doctorRankId: rankId || undefined,
        page,
        pageSize: 12,
      }),
    enabled: step === 3 || step === 4,
  });

  const doctorDetailQuery = useQuery({
    queryKey: ['patient', 'doctor-day', doctorId, effectiveDate],
    queryFn: () => bookingApi.getDoctorDayDetail(doctorId, effectiveDate),
    enabled: Boolean(doctorId) && (step === 1 || step === 3 || step === 4),
  });

  // --- Derived data ---
  const profiles = profilesQuery.data ?? [];
  const bookableProfiles = useMemo(() => profiles.filter(isBookableProfile), [profiles]);
  const selfProfile = useMemo(() => profiles.find((p) => isSelfRelationship(p.relationship)), [profiles]);
  const rejectedSelf =
    selfProfile && (selfProfile.verificationStatus === 'Rejected' || selfProfile.verificationStatus === 'Revoked')
      ? selfProfile
      : undefined;
  const onlyPendingBookable =
    bookableProfiles.length > 0 && bookableProfiles.every((p) => p.verificationStatus === 'Pending');

  const selectedProfile = useMemo(() => {
    if (bookableProfiles.length === 0) return undefined;
    const byUrl = patientIdParam ? bookableProfiles.find((p) => p.patientId === patientIdParam) : undefined;
    if (byUrl) return byUrl;
    const bookableSelf = bookableProfiles.find((p) => isSelfRelationship(p.relationship));
    return bookableSelf ?? bookableProfiles[0];
  }, [bookableProfiles, patientIdParam]);

  const activePatientId = selectedProfile?.patientId ?? '';

  const specialties = specialtiesQuery.data ?? [];
  const filteredSpecialties = useMemo(() => {
    const q = normalizeVietnamese(specialtySearch);
    if (!q) return specialties;
    return specialties.filter((s) => normalizeVietnamese(s.name).includes(q));
  }, [specialties, specialtySearch]);

  const showAllSpecialtyCard = useMemo(() => {
    const q = normalizeVietnamese(specialtySearch);
    return !q || normalizeVietnamese('Tất cả chuyên khoa').includes(q);
  }, [specialtySearch]);

  const doctors = doctorsQuery.data?.items ?? [];
  // shortcut: chỉ lọc trong trang hiện tại, cần query tên phía server nếu danh sách lớn
  const visibleDoctors = useMemo(() => {
    const q = normalizeVietnamese(doctorSearch);
    if (!q) return doctors;
    return doctors.filter(
      (d) =>
        normalizeVietnamese(d.fullName).includes(q) ||
        normalizeVietnamese(d.specialtyName).includes(q),
    );
  }, [doctors, doctorSearch]);

  const selectedDoctorFromList = doctors.find((d) => d.doctorId === doctorId);
  const selectedDoctorDetail = doctorDetailQuery.data;

  const selectedDoctorName = selectedDoctorFromList?.fullName || selectedDoctorDetail?.fullName || '';
  const selectedDoctorRankName =
    selectedDoctorFromList?.doctorRankName || selectedDoctorDetail?.doctorRankName || '';
  const selectedDoctorRoomName = selectedDoctorFromList?.roomName || selectedDoctorDetail?.roomName || '';
  const selectedDoctorFee =
    selectedDoctorFromList?.consultationFee ?? selectedDoctorDetail?.consultationFee ?? null;
  const selectedSpecialtyLabel =
    specialtyId === 'all'
      ? 'Tất cả chuyên khoa'
      : specialties.find((s) => s.id === specialtyId)?.name ||
        selectedDoctorFromList?.specialtyName ||
        selectedDoctorDetail?.specialtyName ||
        '';

  const isDuplicateSameDay = Boolean(
    activePatientId && selectedDoctorDetail?.sameDayBookedByProfileIds?.includes(activePatientId),
  );

  const recoverable = recoverableQuery.data ?? [];
  const activeHold = recoverable.find((a) => {
    const exp = a.expiresAtUtc ?? a.expiresAt;
    const isHeld =
      a.status === 'Held' || a.status === 'WaitingPayment' || a.status === 'Hold' || a.status === 'PendingPayment';
    return isHeld && (!exp || Date.parse(exp) > Date.now());
  });
  const activeHoldDoctorName =
    activeHold?.doctorName ||
    (activeHold?.doctorId ? doctors.find((d) => d.doctorId === activeHold.doctorId)?.fullName : undefined);

  const dayChips = useMemo(() => getNext7VNDays(todayIso), [todayIso]);
  const isDateIn7Days = dayChips.some((d) => d.iso === effectiveDate);

  // Khóa chống lặp gắn theo bộ (người khám, bác sĩ, ngày khám).
  const idempotencyKeys = useMemo(
    () => ({ attempt: createIdempotencyKey(), hold: createIdempotencyKey() }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activePatientId, doctorId, effectiveDate],
  );

  // --- Q1 Mutation: createAttempt -> createHold -> payment -> checkout -> VNPAY ---
  const confirmMutation = useMutation({
    mutationFn: async () => {
      const attempt = await bookingApi.createAttempt(activePatientId, effectiveDate, idempotencyKeys.attempt);
      await bookingApi.createHold(
        attempt.bookingAttemptId,
        { doctorId, serviceDate: effectiveDate },
        idempotencyKeys.hold,
      );
      try {
        const checkout = await bookingApi.createVnpayCheckout(attempt.bookingAttemptId);
        return { bookingAttemptId: attempt.bookingAttemptId, checkout };
      } catch (checkoutErr) {
        throw { phase: 'checkout' as const, bookingAttemptId: attempt.bookingAttemptId, cause: checkoutErr };
      }
    },
    onSuccess: ({ checkout }) => {
      sessionStorage.setItem(PENDING_PAYMENT_KEY, checkout.paymentIntentId);
      savePendingPaymentSummary(checkout.paymentIntentId, {
        patientId: activePatientId,
        patientName: selectedProfile?.fullName ?? '',
        specialtyName: selectedSpecialtyLabel,
        doctorId,
        doctorName: selectedDoctorName,
        doctorRankName: selectedDoctorRankName,
        roomName: selectedDoctorRoomName,
        serviceDate: effectiveDate,
        amount: selectedDoctorFee ?? 0,
      });
      setConfirmOpen(false);
      if (checkout.paymentUrl.startsWith('/')) {
        navigate(checkout.paymentUrl);
      } else {
        window.location.assign(checkout.paymentUrl);
      }
    },
    onError: (err: unknown) => {
      const maybeWrapped = err as { phase?: string; bookingAttemptId?: string; cause?: unknown };
      if (maybeWrapped?.phase === 'checkout' && maybeWrapped.bookingAttemptId) {
        pushToast(extractPatientError(maybeWrapped.cause).message, 'danger');
        setConfirmOpen(false);
        const summaryState: BookingSummary = {
          doctorId,
          doctorName: selectedDoctorName,
          doctorRankName: selectedDoctorRankName,
          specialtyId: specialtyId || undefined,
          specialtyName: selectedSpecialtyLabel,
          roomName: selectedDoctorRoomName,
          patientId: activePatientId,
          patientName: selectedProfile?.fullName ?? '',
          serviceDate: effectiveDate,
          amount: selectedDoctorFee ?? 0,
          rankId: rankId || undefined,
        };
        navigate(`/booking/attempt/${maybeWrapped.bookingAttemptId}`, { state: summaryState });
        return;
      }

      const parsed = extractPatientError(err);
      const codeUpper = parsed.code.toUpperCase();
      pushToast(parsed.message, 'danger');

      if (BACK_TO_STEP3_CODES.has(codeUpper)) {
        setConfirmOpen(false);
        queryClient.invalidateQueries({ queryKey: ['patient', 'doctors'] });
        updateParams({ step: '3', date: effectiveDate, doctorId: null });
        return;
      }

      if (BACK_TO_STEP1_CODES.has(codeUpper)) {
        setConfirmOpen(false);
        queryClient.invalidateQueries({ queryKey: ['patient', 'profiles'] });
        updateParams({ step: '1', patientId: null });
      }
    },
  });

  // --- Navigation handlers ---
  const handleReset = () => {
    setPage(1);
    setSpecialtySearch('');
    setDoctorSearch('');
    setShowOtherDate(false);
    setSearchParams(new URLSearchParams({ step: '1' }));
  };

  const handleStepClick = (targetIdx: number) => {
    if (targetIdx < step - 1) {
      updateParams({ step: String(targetIdx + 1) });
    }
  };

  const handleStep1Next = () => {
    if (!activePatientId) return;
    // Nếu đến từ link chatbot `/booking/doctors/:id?date=` đã có sẵn bác sĩ + ngày → nhảy thẳng bước 4.
    if (doctorId && dateParam) {
      updateParams({
        step: '4',
        patientId: activePatientId,
        specialtyId: specialtyId || 'all',
        date: dateParam,
      });
      return;
    }
    updateParams({ step: '2', patientId: activePatientId });
  };

  const handleStep2Next = () => {
    if (!specialtyId) return;
    updateParams({
      step: '3',
      patientId: activePatientId || undefined,
      date: effectiveDate,
    });
  };

  const handleStep3Next = () => {
    if (!doctorId || isDuplicateSameDay) return;
    updateParams({
      step: '4',
      patientId: activePatientId || undefined,
      date: effectiveDate,
      doctorId,
    });
  };

  const handleProfileCreated = (created: PatientProfileDto) => {
    setProfileModalMode(null);
    queryClient.setQueryData<PatientProfileDto[]>(['patient', 'profiles'], (old) => {
      const list = old ?? [];
      if (list.some((p) => p.patientId === created.patientId)) return list;
      return [...list, created];
    });
    queryClient.invalidateQueries({ queryKey: ['patient', 'profiles'] });
    updateParams({ patientId: created.patientId }, true);
  };

  // --- Summary sidebar ---
  const summaryDate = step >= 3 || Boolean(dateParam) ? effectiveDate : undefined;
  const summaryData = {
    patientName: selectedProfile?.fullName,
    specialtyName: selectedSpecialtyLabel || undefined,
    serviceDate: summaryDate,
    doctorName: selectedDoctorName || undefined,
    doctorRankName: selectedDoctorRankName || undefined,
    roomName: selectedDoctorRoomName || undefined,
    consultationFee: selectedDoctorFee,
  };

  const stepMeta: Record<number, { title: string; subtitle?: string; headerActions?: React.ReactNode }> = {
    1: {
      title: 'Chọn người đi khám',
      subtitle: 'Chọn hồ sơ bản thân hoặc người thân cần đặt lịch khám.',
      headerActions:
        bookableProfiles.length > 0 ? (
          <Button
            variant="outline"
            size="sm"
            leftIcon={<UserPlus className="h-4 w-4" />}
            onClick={() => setProfileModalMode('relative')}
          >
            Thêm người thân
          </Button>
        ) : undefined,
    },
    2: {
      title: 'Chọn chuyên khoa',
      subtitle: selectedProfile ? `Đặt lịch khám cho: ${selectedProfile.fullName}` : undefined,
      headerActions: (
        <div className="relative w-full sm:w-64">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-on-surface-variant"
            aria-hidden="true"
          />
          <input
            type="search"
            aria-label="Tìm chuyên khoa"
            value={specialtySearch}
            onChange={(e) => setSpecialtySearch(e.target.value)}
            placeholder="Tìm chuyên khoa (VD: hô hấp)"
            className="h-9 w-full rounded-xl border border-outline-variant/75 bg-surface-container-low/55 pl-9 pr-3 text-xs sm:text-sm text-on-surface placeholder:text-on-surface-variant/70 focus:border-primary focus:bg-white focus:outline-none focus:ring-2 focus:ring-primary/20"
          />
        </div>
      ),
    },
    3: {
      title: 'Chọn ngày khám & bác sĩ',
      subtitle: selectedProfile ? `Đặt lịch khám cho: ${selectedProfile.fullName}` : undefined,
    },
    4: {
      title: 'Xác nhận thông tin đặt lịch',
      subtitle: selectedProfile ? `Đặt lịch khám cho: ${selectedProfile.fullName}` : undefined,
    },
  };

  const currentMeta = stepMeta[step] ?? stepMeta[1];

  // --- Footer buttons ---
  const footerLeft =
    step > 1 ? (
      <Button
        variant="outline"
        leftIcon={<ArrowLeft className="h-4 w-4" />}
        onClick={() => updateParams({ step: String(step - 1) })}
      >
        Quay lại
      </Button>
    ) : null;

  const footerRight =
    step === 1 ? (
      <Button
        variant="primary"
        disabled={!activePatientId}
        onClick={handleStep1Next}
      >
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
          Tiếp theo
          <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
        </span>
      </Button>
    ) : step === 2 ? (
      <Button
        variant="primary"
        disabled={!specialtyId}
        onClick={handleStep2Next}
      >
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
          Tiếp theo
          <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
        </span>
      </Button>
    ) : step === 3 ? (
      <Button
        variant="primary"
        disabled={!doctorId || isDuplicateSameDay}
        onClick={handleStep3Next}
      >
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
          Tiếp theo
          <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
        </span>
      </Button>
    ) : (
      <Button
        variant="primary"
        disabled={!activePatientId || !doctorId || isDuplicateSameDay || !selectedDoctorName}
        onClick={() => setConfirmOpen(true)}
      >
        <span className="whitespace-nowrap">Xác nhận đặt lịch</span>
      </Button>
    );

  // --- Step contents ---
  const renderStep1 = () => {
    if (profilesQuery.isLoading) {
      return <Skeleton rows={4} />;
    }
    if (profilesQuery.isError) {
      return (
        <ErrorState
          message={extractPatientError(profilesQuery.error).message}
          onRetry={() => profilesQuery.refetch()}
        />
      );
    }

    // B0 — Cổng hồ sơ khi chưa có hồ sơ đặt được
    if (bookableProfiles.length === 0) {
      if (rejectedSelf) {
        return (
          <div className="space-y-4">
            <Banner tone="danger" title="Hồ sơ bản thân đã bị từ chối xác minh">
              <p>
                {rejectedSelf.rejectionReason
                  ? `Lý do: ${rejectedSelf.rejectionReason}`
                  : 'Vui lòng kiểm tra lại thông tin hồ sơ và gửi lại yêu cầu xác minh.'}
              </p>
            </Banner>
            <div className="flex flex-wrap gap-3 pt-1">
              <Link to="/profiles">
                <Button variant="primary">Xem và gửi lại hồ sơ</Button>
              </Link>
              <Button variant="outline" onClick={() => setProfileModalMode('relative')}>
                Đặt cho người thân
              </Button>
            </div>
          </div>
        );
      }

      return (
        <div className="space-y-5">
          <div className="rounded-2xl border border-dashed border-primary/40 bg-secondary-container/25 p-5 space-y-4">
            <div>
              <h3 className="text-base font-bold text-on-surface">
                Bạn cần tạo hồ sơ bệnh nhân trước khi đặt lịch khám
              </h3>
              <p className="mt-1 text-sm text-on-surface-variant">
                Chỉ mất 1 phút để tạo hồ sơ ngay tại đây và tiếp tục đặt lịch mà không cần nhập lại.
              </p>
            </div>
            <ol className="grid gap-2.5 sm:grid-cols-3 text-xs sm:text-sm">
              <li className="rounded-xl bg-surface-container-lowest p-3 border border-surface-container-highest/60">
                <span className="font-bold text-primary">1. Tạo hồ sơ</span>
                <p className="mt-0.5 text-on-surface-variant">Nhập thông tin theo CCCD</p>
              </li>
              <li className="rounded-xl bg-surface-container-lowest p-3 border border-surface-container-highest/60">
                <span className="font-bold text-primary">2. Đặt lịch</span>
                <p className="mt-0.5 text-on-surface-variant">Chọn khoa, ngày &amp; bác sĩ</p>
              </li>
              <li className="rounded-xl bg-surface-container-lowest p-3 border border-surface-container-highest/60">
                <span className="font-bold text-primary">3. Xác minh tại quầy</span>
                <p className="mt-0.5 text-on-surface-variant">Mang CCCD khi đến khám</p>
              </li>
            </ol>
            <div className="flex flex-wrap gap-3 pt-1">
              <Button variant="primary" onClick={() => setProfileModalMode('self')}>
                Tạo hồ sơ của tôi
              </Button>
              <Button variant="outline" onClick={() => setProfileModalMode('relative')}>
                Đặt cho người thân
              </Button>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="space-y-4">
        {onlyPendingBookable ? (
          <Banner tone="info" title="Hồ sơ đang chờ xác minh">
            Hồ sơ đang chờ xác minh, vẫn đặt được; mang CCCD tới quầy khi đến khám.
          </Banner>
        ) : null}

        <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label="Chọn hồ sơ người khám">
          {bookableProfiles.map((p) => {
            const isSelected = p.patientId === activePatientId;
            const isSelf = isSelfRelationship(p.relationship);
            return (
              <button
                key={p.patientId}
                type="button"
                role="radio"
                aria-checked={isSelected}
                onClick={() => updateParams({ patientId: p.patientId }, true)}
                className={`relative flex flex-col items-start gap-2 rounded-2xl border p-4 text-left transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
                  isSelected
                    ? 'border-primary bg-secondary-container/40 ring-2 ring-primary/20'
                    : 'border-outline-variant/75 bg-surface-container-lowest hover:border-primary/40'
                }`}
              >
                <div className="flex w-full items-start justify-between gap-2">
                  <div>
                    <p className="font-semibold text-on-surface">{p.fullName}</p>
                    <p className="text-xs text-on-surface-variant mt-0.5">
                      {formatRelationshipLabel(p.relationship)}
                    </p>
                  </div>
                  <span
                    className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border ${
                      isSelected
                        ? 'border-primary bg-primary text-white'
                        : 'border-outline-variant bg-white text-transparent'
                    }`}
                    aria-hidden="true"
                  >
                    <Check className="h-3.5 w-3.5" />
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {isSelf ? (
                    <span className="rounded-full bg-secondary-container px-2.5 py-0.5 text-[11px] font-semibold text-[#005231]">
                      Chủ tài khoản
                    </span>
                  ) : null}
                  {p.verificationStatus === 'Pending' ? (
                    <span className="rounded-full bg-[#fef3c7] px-2.5 py-0.5 text-[11px] font-semibold text-[#9a5b00]">
                      Chờ xác minh
                    </span>
                  ) : null}
                </div>
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  const renderStep2 = () => {
    if (specialtiesQuery.isLoading) return <Skeleton rows={4} />;
    if (specialtiesQuery.isError) {
      return (
        <ErrorState
          message={extractPatientError(specialtiesQuery.error).message}
          onRetry={() => specialtiesQuery.refetch()}
        />
      );
    }

    const noMatches = !showAllSpecialtyCard && filteredSpecialties.length === 0;

    return (
      <div className="space-y-4">
        {noMatches ? (
          <EmptyState
            title="Không tìm thấy chuyên khoa phù hợp"
            description="Thử từ khóa khác hoặc chọn tất cả chuyên khoa để xem toàn bộ bác sĩ."
            action={
              <Button variant="outline" size="sm" onClick={() => setSpecialtySearch('')}>
                Xóa từ khóa tìm kiếm
              </Button>
            }
          />
        ) : (
          <div
            className="grid gap-3 grid-cols-1 md:grid-cols-2 lg:grid-cols-3 max-h-[420px] overflow-y-auto pr-1"
            role="radiogroup"
            aria-label="Danh sách chuyên khoa"
          >
            {showAllSpecialtyCard ? (
              <button
                type="button"
                role="radio"
                aria-checked={specialtyId === 'all'}
                onClick={() => {
                  setPage(1);
                  updateParams({ specialtyId: 'all', doctorId: null }, true);
                }}
                className={`flex items-center justify-between gap-2 rounded-2xl border p-4 text-left transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
                  specialtyId === 'all'
                    ? 'border-primary bg-secondary-container/45 ring-2 ring-primary/20'
                    : 'border-outline-variant/75 bg-surface-container-lowest hover:border-primary/40'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <Stethoscope className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                  <span className="font-semibold text-sm text-on-surface truncate">Tất cả chuyên khoa</span>
                </div>
                {specialtyId === 'all' ? (
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary text-white">
                    <Check className="h-3 w-3" aria-hidden="true" />
                  </span>
                ) : null}
              </button>
            ) : null}

            {filteredSpecialties.map((s) => {
              const selected = specialtyId === s.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => {
                    setPage(1);
                    updateParams({ specialtyId: s.id, doctorId: null }, true);
                  }}
                  className={`flex items-center justify-between gap-2 rounded-2xl border p-4 text-left transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
                    selected
                      ? 'border-primary bg-secondary-container/45 ring-2 ring-primary/20'
                      : 'border-outline-variant/75 bg-surface-container-lowest hover:border-primary/40'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Stethoscope className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                    <span className="font-semibold text-sm text-on-surface">{s.name}</span>
                  </div>
                  {selected ? (
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary text-white">
                      <Check className="h-3 w-3" aria-hidden="true" />
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        )}

        <div className="rounded-xl bg-surface-container-low/75 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm">
          <span className="inline-flex items-center gap-2 text-on-surface-variant">
            <MessageSquare className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
            Chưa rõ nên khám khoa nào?
          </span>
          <Link to="/chatbot" className="font-semibold text-primary hover:underline">
            Hỏi trợ lý
          </Link>
        </div>
      </div>
    );
  };

  const renderStep3 = () => (
    <div className="space-y-5">
      {/* Dải chip 7 ngày + Ngày khác */}
      <div className="space-y-2.5">
        <p className="text-xs font-semibold uppercase tracking-wide text-on-surface-variant">Chọn ngày khám</p>
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          {dayChips.map((chip) => {
            const selected = effectiveDate === chip.iso;
            return (
              <button
                key={chip.iso}
                type="button"
                aria-pressed={selected}
                onClick={() => {
                  setShowOtherDate(false);
                  setPage(1);
                  updateParams({ date: chip.iso, doctorId: null }, true);
                }}
                className={`flex min-w-[78px] shrink-0 flex-col items-center rounded-xl border px-3 py-2 text-center transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
                  selected
                    ? 'border-primary bg-primary text-white shadow-sm'
                    : 'border-outline-variant/75 bg-surface-container-lowest text-on-surface hover:border-primary/40'
                }`}
              >
                <span className={`text-[11px] font-medium ${selected ? 'text-white/90' : 'text-on-surface-variant'}`}>
                  {chip.topLabel}
                </span>
                <span className="mt-0.5 text-sm font-bold tabular-nums">{chip.bottomLabel}</span>
              </button>
            );
          })}

          <button
            type="button"
            aria-pressed={showOtherDate || !isDateIn7Days}
            onClick={() => setShowOtherDate((v) => !v)}
            className={`flex min-w-[88px] shrink-0 flex-col items-center justify-center rounded-xl border px-3 py-2 text-center transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
              showOtherDate || !isDateIn7Days
                ? 'border-primary bg-secondary-container/60 text-[#005231]'
                : 'border-dashed border-outline-variant bg-surface-container-low/50 text-on-surface-variant hover:border-primary/40'
            }`}
          >
            <Calendar className="h-4 w-4" aria-hidden="true" />
            <span className="mt-0.5 text-xs font-semibold">Ngày khác</span>
          </button>
        </div>

        {(showOtherDate || !isDateIn7Days) ? (
          <div className="max-w-xs pt-1">
            <DatePicker
              aria-label="Chọn ngày khám khác"
              min={todayIso}
              value={effectiveDate}
              onChange={(e) => {
                if (!e.target.value) return;
                setPage(1);
                updateParams({ date: e.target.value, doctorId: null }, true);
              }}
            />
          </div>
        ) : null}
      </div>

      {/* Hàng lọc: Học hàm + Tìm tên bác sĩ */}
      <div className="grid gap-3 sm:grid-cols-2">
        <Select
          aria-label="Học hàm / Học vị"
          placeholder="Tất cả học hàm / mức phí"
          value={rankId}
          onChange={(e) => {
            setPage(1);
            updateParams({ rankId: e.target.value || null, doctorId: null }, true);
          }}
          options={(ranksQuery.data ?? []).map((r) => ({ value: r.id, label: r.name }))}
        />

        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-on-surface-variant"
            aria-hidden="true"
          />
          <input
            type="search"
            aria-label="Tìm tên bác sĩ"
            value={doctorSearch}
            onChange={(e) => setDoctorSearch(e.target.value)}
            placeholder="Tìm theo tên bác sĩ..."
            className="h-11 w-full rounded-xl border border-outline-variant/75 bg-surface-container-low/55 pl-9 pr-3 text-sm text-on-surface placeholder:text-on-surface-variant/70 focus:border-primary focus:bg-white focus:outline-none focus:ring-2 focus:ring-primary/20"
          />
        </div>
      </div>

      {/* Danh sách thẻ bác sĩ */}
      {doctorsQuery.isLoading ? (
        <div className="grid gap-3 md:grid-cols-2">
          <Skeleton rows={4} />
          <Skeleton rows={4} />
        </div>
      ) : doctorsQuery.isError ? (
        <ErrorState
          message={extractPatientError(doctorsQuery.error).message}
          onRetry={() => doctorsQuery.refetch()}
        />
      ) : visibleDoctors.length === 0 ? (
        <EmptyState
          title="Không có bác sĩ mở lịch ngày này"
          icon={<Search className="h-6 w-6" />}
          action={
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                setDoctorSearch('');
                setPage(1);
                updateParams({ date: addDaysISO(effectiveDate, 1), doctorId: null }, true);
              }}
            >
              Xem ngày kế tiếp
            </Button>
          }
        />
      ) : (
        <>
          <div
            className="grid gap-3 md:grid-cols-2 max-h-[440px] overflow-y-auto pr-1"
            role="radiogroup"
            aria-label="Danh sách bác sĩ"
          >
            {visibleDoctors.map((doc) => {
              const disabled = doc.status !== 'Open' || doc.remainingSlots <= 0;
              const selected = !disabled && doctorId === doc.doctorId;
              return (
                <button
                  key={`${doc.doctorId}-${doc.serviceDate}`}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={disabled}
                  onClick={() => updateParams({ doctorId: doc.doctorId }, true)}
                  className={`flex flex-col justify-between gap-3 rounded-2xl border p-4 text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
                    disabled
                      ? 'border-outline-variant/50 bg-surface-container-low/50 opacity-60 cursor-not-allowed'
                      : selected
                        ? 'border-primary bg-secondary-container/40 ring-2 ring-primary/20 cursor-pointer'
                        : 'border-outline-variant/75 bg-surface-container-lowest hover:border-primary/40 cursor-pointer'
                  }`}
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-semibold text-on-surface leading-snug">{doc.fullName}</p>
                        <p className="text-xs text-on-surface-variant mt-0.5">
                          {[doc.doctorRankName, doc.specialtyName].filter(Boolean).join(' • ')}
                        </p>
                      </div>
                      <StatusPill
                        status={doc.remainingSlots > 0 && doc.status === 'Open' ? 'Open' : 'Closed'}
                        labelOverride={
                          doc.remainingSlots > 0
                            ? `Còn ${doc.remainingSlots}/${doc.totalSlots} suất`
                            : 'Đã hết suất'
                        }
                        toneOverride={doc.remainingSlots > 0 ? 'success' : 'danger'}
                      />
                    </div>

                    {doc.roomName ? (
                      <p className="inline-flex items-center gap-1.5 text-xs text-on-surface-variant">
                        <Clock className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                        {doc.roomName}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex items-center justify-between border-t border-surface-container-low pt-2.5">
                    <span className="text-xs text-on-surface-variant">Phí khám</span>
                    <MoneyText amount={doc.consultationFee} className="text-base font-bold text-primary" />
                  </div>
                </button>
              );
            })}
          </div>

          <PaginationBar
            page={page}
            hasMore={Boolean(doctorsQuery.data?.hasMore)}
            onPageChange={setPage}
            loading={doctorsQuery.isFetching}
          />
        </>
      )}

      {isDuplicateSameDay ? (
        <Banner tone="warning" title="Hồ sơ đã có lịch trong ngày này">
          <div className="flex items-start gap-2">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              Hồ sơ <strong>{selectedProfile?.fullName}</strong> đã giữ hoặc có một lịch khám trong ngày{' '}
              <DateTimeText value={effectiveDate} mode="date" />. Vui lòng chọn ngày khác hoặc hồ sơ người thân khác.
            </span>
          </div>
        </Banner>
      ) : null}
    </div>
  );

  const renderStep4 = () => {
    if (!selectedDoctorName && (doctorDetailQuery.isLoading || doctorsQuery.isLoading)) {
      return <Skeleton rows={5} />;
    }
    if (!selectedDoctorName && doctorDetailQuery.isError) {
      return (
        <ErrorState
          message={extractPatientError(doctorDetailQuery.error).message}
          onRetry={() => doctorDetailQuery.refetch()}
        />
      );
    }

    return (
      <div className="space-y-4">
        {isDuplicateSameDay ? (
          <Banner tone="warning" title="Hồ sơ đã có lịch trong ngày này">
            Hồ sơ <strong>{selectedProfile?.fullName}</strong> đã có lịch trong ngày{' '}
            <DateTimeText value={effectiveDate} mode="date" />. Vui lòng quay lại chọn ngày hoặc hồ sơ khác.
          </Banner>
        ) : null}

        <dl className="grid gap-3 sm:grid-cols-2 text-sm">
          <div className="rounded-xl bg-surface-container-low/75 p-3.5">
            <dt className="text-xs text-on-surface-variant">Người khám</dt>
            <dd className="mt-0.5 font-semibold text-on-surface">{selectedProfile?.fullName || '—'}</dd>
          </div>
          <div className="rounded-xl bg-surface-container-low/75 p-3.5">
            <dt className="text-xs text-on-surface-variant">Chuyên khoa</dt>
            <dd className="mt-0.5 font-semibold text-on-surface">{selectedSpecialtyLabel || '—'}</dd>
          </div>
          <div className="rounded-xl bg-surface-container-low/75 p-3.5">
            <dt className="text-xs text-on-surface-variant">Bác sĩ</dt>
            <dd className="mt-0.5 font-semibold text-on-surface">
              {selectedDoctorName || '—'}
              {selectedDoctorRankName ? (
                <span className="block text-xs font-normal text-on-surface-variant">{selectedDoctorRankName}</span>
              ) : null}
            </dd>
          </div>
          <div className="rounded-xl bg-surface-container-low/75 p-3.5">
            <dt className="text-xs text-on-surface-variant">Ngày khám</dt>
            <dd className="mt-0.5 font-semibold text-on-surface">
              <DateTimeText value={effectiveDate} mode="date" />
            </dd>
          </div>
          <div className="rounded-xl bg-surface-container-low/75 p-3.5">
            <dt className="text-xs text-on-surface-variant">Phòng khám</dt>
            <dd className="mt-0.5 font-semibold text-on-surface">
              {selectedDoctorRoomName || 'Sẽ thông báo khi check-in'}
            </dd>
          </div>
          <div className="rounded-xl bg-secondary-container/50 p-3.5">
            <dt className="text-xs text-[#005231]">Phí dự kiến</dt>
            <dd className="mt-0.5 text-lg font-bold text-primary">
              {selectedDoctorFee !== null ? <MoneyText amount={selectedDoctorFee} /> : '—'}
            </dd>
          </div>
        </dl>

        <div className="rounded-xl bg-surface-container-low/70 p-4 text-xs text-on-surface-variant space-y-1">
          <p className="font-semibold text-on-surface">Chính sách đổi lịch &amp; hoàn tiền</p>
          <p>
            Miễn phí đổi lịch hoặc hủy hoàn 100% viện phí trước 05:00 sáng cùng ngày khám qua cổng bệnh nhân. Hoàn tiền
            nhận tiền mặt tại quầy.
          </p>
        </div>

        <div className="rounded-xl bg-[#e8f0fe] px-4 py-3 text-xs text-[#0b57d0] flex items-start gap-2">
          <Info className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>Bấm Xác nhận để giữ suất 5 phút và chuyển sang cổng thanh toán VNPAY.</span>
        </div>
      </div>
    );
  };

  return (
    <>
      <BookingShell
        currentStepIndex={step - 1}
        onStepClick={handleStepClick}
        onReset={handleReset}
        activeHold={activeHold}
        activeHoldDoctorName={activeHoldDoctorName}
        stepTitle={currentMeta.title}
        stepSubtitle={currentMeta.subtitle}
        stepHeaderActions={currentMeta.headerActions}
        summary={summaryData}
        footerLeft={footerLeft}
        footerRight={footerRight}
      >
        {step === 1 ? renderStep1() : step === 2 ? renderStep2() : step === 3 ? renderStep3() : renderStep4()}
      </BookingShell>

      <ProfileFormModal
        open={profileModalMode !== null}
        mode={profileModalMode ?? 'relative'}
        onClose={() => setProfileModalMode(null)}
        onCreated={handleProfileCreated}
      />

      <Dialog
        open={confirmOpen}
        onClose={confirmMutation.isPending ? () => undefined : () => setConfirmOpen(false)}
        title="Xác nhận đặt lịch khám"
        description="Vui lòng kiểm tra lại thông tin trước khi giữ suất 5 phút và chuyển sang VNPAY."
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirmOpen(false)} disabled={confirmMutation.isPending}>
              Huỷ
            </Button>
            <Button variant="primary" loading={confirmMutation.isPending} onClick={() => confirmMutation.mutate()}>
              Xác nhận
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <dl className="grid gap-3 sm:grid-cols-2 text-sm">
            <div className="rounded-xl bg-surface-container-low/75 p-3">
              <dt className="text-xs text-on-surface-variant">Người khám</dt>
              <dd className="font-semibold text-on-surface">{selectedProfile?.fullName || '—'}</dd>
            </div>
            <div className="rounded-xl bg-surface-container-low/75 p-3">
              <dt className="text-xs text-on-surface-variant">Chuyên khoa</dt>
              <dd className="font-semibold text-on-surface">{selectedSpecialtyLabel || '—'}</dd>
            </div>
            <div className="rounded-xl bg-surface-container-low/75 p-3">
              <dt className="text-xs text-on-surface-variant">Bác sĩ</dt>
              <dd className="font-semibold text-on-surface">{selectedDoctorName || '—'}</dd>
            </div>
            <div className="rounded-xl bg-surface-container-low/75 p-3">
              <dt className="text-xs text-on-surface-variant">Ngày khám</dt>
              <dd className="font-semibold text-on-surface">
                <DateTimeText value={effectiveDate} mode="date" />
              </dd>
            </div>
            <div className="rounded-xl bg-surface-container-low/75 p-3">
              <dt className="text-xs text-on-surface-variant">Phòng khám</dt>
              <dd className="font-semibold text-on-surface">
                {selectedDoctorRoomName || 'Sẽ thông báo khi check-in'}
              </dd>
            </div>
            <div className="rounded-xl bg-secondary-container/50 p-3">
              <dt className="text-xs text-[#005231]">Phí dự kiến</dt>
              <dd className="font-bold text-primary">
                {selectedDoctorFee !== null ? <MoneyText amount={selectedDoctorFee} /> : '—'}
              </dd>
            </div>
          </dl>

          <div className="rounded-xl bg-[#fef3c7]/70 p-3.5 text-xs text-[#9a5b00] space-y-1">
            <p className="font-semibold">Lưu ý quan trọng</p>
            <p>
              Suất khám được giữ tối đa 5 phút để hoàn tất thanh toán VNPAY. Số thứ tự khám sẽ được cấp khi check-in tại
              quầy.
            </p>
          </div>
        </div>
      </Dialog>
    </>
  );
};
