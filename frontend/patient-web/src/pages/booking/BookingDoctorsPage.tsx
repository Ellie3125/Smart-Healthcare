import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Calendar, Search, Stethoscope, Clock } from 'lucide-react';
import { bookingApi } from '../../api/bookingApi';
import {
  Banner,
  Button,
  Card,
  DatePicker,
  DateTimeText,
  EmptyState,
  ErrorState,
  FormField,
  MoneyText,
  PaginationBar,
  Select,
  Skeleton,
  StatusPill,
} from '../../shared/ui';
import { extractPatientError } from '../../shared/lib/errors';
import { getVNDateISO } from '../../shared/lib/datetime';
import { CATALOG_CACHE_OPTIONS } from '../../shared/api/cacheTimes';

export const BookingDoctorsPage: React.FC = () => {
  const [serviceDate, setServiceDate] = useState<string>(getVNDateISO());
  const [specialtyId, setSpecialtyId] = useState<string>('');
  const [doctorRankId, setDoctorRankId] = useState<string>('');
  const [page, setPage] = useState<number>(1);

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
    queryKey: ['patient', 'doctors', { serviceDate, specialtyId, doctorRankId, page, pageSize: 12 }],
    queryFn: () =>
      bookingApi.searchDoctors({
        serviceDate,
        specialtyId: specialtyId || undefined,
        doctorRankId: doctorRankId || undefined,
        page,
        pageSize: 12,
      }),
  });

  const doctors = doctorsQuery.data?.items ?? [];
  const recoverable = recoverableQuery.data ?? [];
  const activeHold = recoverable.find((a) => {
    const exp = a.expiresAtUtc ?? a.expiresAt;
    const isHeld =
      a.status === 'Held' || a.status === 'WaitingPayment' || a.status === 'Hold' || a.status === 'PendingPayment';
    return isHeld && (!exp || Date.parse(exp) > Date.now());
  });
  const activeHoldDoctorName =
    activeHold?.doctorName || (activeHold?.doctorId ? doctors.find((d) => d.doctorId === activeHold.doctorId)?.fullName : undefined);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-secondary-container/75 px-3 py-0.5 text-xs font-semibold text-[#005231] mb-2">
            Đặt lịch ngoại trú trực tuyến
          </span>
          <h1 className="text-2xl sm:text-3xl font-bold text-on-surface tracking-tight">Đặt lịch khám bệnh</h1>
        </div>
        <Link to="/appointments">
          <Button variant="outline" size="sm">
            Xem lịch của tôi
          </Button>
        </Link>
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

      <div className="grid gap-6 lg:grid-cols-12 items-start">
        {/* Left Filter Sidebar matching Stitch 1c9bdd66 */}
        <aside className="lg:col-span-4 xl:col-span-3 lg:sticky lg:top-24">
          <Card title="Bộ lọc tìm bác sĩ">
            <div className="space-y-4">
              <FormField label="Ngày khám" required>
                {(props) => (
                  <DatePicker
                    {...props}
                    min={getVNDateISO()}
                    value={serviceDate}
                    onChange={(e) => {
                      setServiceDate(e.target.value);
                      setPage(1);
                    }}
                  />
                )}
              </FormField>

              <FormField label="Chuyên khoa">
                {(props) => (
                  <Select
                    {...props}
                    placeholder="Tất cả chuyên khoa"
                    value={specialtyId}
                    onChange={(e) => {
                      setSpecialtyId(e.target.value);
                      setPage(1);
                    }}
                    options={(specialtiesQuery.data ?? []).map((s) => ({
                      value: s.id,
                      label: s.name,
                    }))}
                  />
                )}
              </FormField>

              <FormField label="Học hàm / Học vị">
                {(props) => (
                  <Select
                    {...props}
                    placeholder="Tất cả mức phí"
                    value={doctorRankId}
                    onChange={(e) => {
                      setDoctorRankId(e.target.value);
                      setPage(1);
                    }}
                    options={(ranksQuery.data ?? []).map((r) => ({
                      value: r.id,
                      label: r.name,
                    }))}
                  />
                )}
              </FormField>

              {(specialtyId || doctorRankId) ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className="w-full"
                  onClick={() => {
                    setSpecialtyId('');
                    setDoctorRankId('');
                    setPage(1);
                  }}
                >
                  Đặt lại bộ lọc chuyên khoa
                </Button>
              ) : null}
            </div>
          </Card>
        </aside>

        {/* Right 2-column Doctor Results */}
        <div className="lg:col-span-8 xl:col-span-9 space-y-5">
          {doctorsQuery.isLoading ? (
            <div className="grid gap-4 md:grid-cols-2">
              <Card><Skeleton rows={4} /></Card>
              <Card><Skeleton rows={4} /></Card>
            </div>
          ) : doctorsQuery.isError ? (
            <ErrorState
              message={extractPatientError(doctorsQuery.error).message}
              onRetry={() => doctorsQuery.refetch()}
            />
          ) : doctors.length === 0 ? (
            <EmptyState
              title="Không có bác sĩ mở lịch trong ngày đã chọn"
              icon={<Search className="h-6 w-6" />}
            />
          ) : (
            <>
              <div className="grid gap-4 md:grid-cols-2">
                {doctors.map((doc) => {
                  const disabled = doc.status !== 'Open' || doc.remainingSlots <= 0;
                  return (
                    <Card
                      key={`${doc.doctorId}-${doc.serviceDate}`}
                      className="hover:border-primary/40 hover:shadow-md transition-all"
                    >
                      <div className="flex flex-col justify-between gap-4 h-full">
                        <div className="space-y-3">
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex items-start gap-3">
                              <div className="w-11 h-11 rounded-xl bg-secondary-container/75 text-[#005231] flex items-center justify-center font-bold text-base shrink-0">
                                {doc.fullName.split(' ').pop()?.charAt(0) ?? 'B'}
                              </div>
                              <div>
                                {doc.specialtyName ? (
                                  <span className="inline-flex items-center gap-1 rounded-full bg-surface-container-low px-2.5 py-0.5 text-xs font-medium text-[#005231]">
                                    <Stethoscope className="h-3.5 w-3.5" aria-hidden="true" />
                                    {doc.specialtyName}
                                  </span>
                                ) : null}
                                <h3 className="mt-1.5 text-lg font-semibold text-on-surface leading-snug">
                                  {doc.fullName}
                                </h3>
                                <p className="text-sm text-on-surface-variant">{doc.doctorRankName}</p>
                              </div>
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

                          {doc.bio ? <p className="text-sm text-on-surface-variant line-clamp-2">{doc.bio}</p> : null}

                          <div className="flex flex-wrap items-center gap-4 rounded-xl bg-surface-container-low/70 px-3.5 py-2.5 text-sm text-on-surface-variant">
                            <span className="inline-flex items-center gap-1.5 font-medium text-on-surface">
                              <Calendar className="h-4 w-4 text-primary" aria-hidden="true" />
                              <DateTimeText value={doc.serviceDate} mode="date" />
                            </span>
                            {doc.roomName ? (
                              <span className="inline-flex items-center gap-1.5">
                                <Clock className="h-4 w-4 text-primary" aria-hidden="true" />
                                {doc.roomName}
                              </span>
                            ) : null}
                          </div>
                        </div>

                        <div className="flex items-center justify-between border-t border-surface-container-low pt-3.5">
                          <div>
                            <p className="text-xs text-on-surface-variant">Phí khám dự kiến</p>
                            <MoneyText amount={doc.consultationFee} className="text-lg font-bold text-primary" />
                          </div>
                          {disabled ? (
                            <Button variant="outline" disabled>
                              Hết suất khám
                            </Button>
                          ) : (
                            <Link to={`/booking/doctors/${doc.doctorId}?date=${doc.serviceDate}`}>
                              <Button variant="primary">Xem suất & Chọn lịch</Button>
                            </Link>
                          )}
                        </div>
                      </div>
                    </Card>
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
        </div>
      </div>
    </div>
  );
};
