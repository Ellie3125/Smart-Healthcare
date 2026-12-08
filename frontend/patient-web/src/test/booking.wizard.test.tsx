import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { patientApiMock } from './patientTestFixtures';
import { ToastProvider } from '../shared/ui';
import { BookingDoctorsPage } from '../pages/booking/BookingDoctorsPage';
import { DoctorDayPage } from '../pages/booking/DoctorDayPage';
import { BookingConfirmPage } from '../pages/booking/BookingConfirmPage';
import { VnpayReturnPage } from '../pages/booking/VnpayReturnPage';
import { MyAppointmentsPage } from '../pages/appointments/MyAppointmentsPage';
import { bookingApi, PENDING_PAYMENT_KEY } from '../api/bookingApi';
import { getVNDateISO } from '../shared/lib/datetime';
import { addDaysISO, formatCalendarBadge, getNext7VNDays } from '../pages/booking/bookingFlow';

const LocationProbe: React.FC = () => {
  const loc = useLocation();
  return <div data-testid="location-probe">{`${loc.pathname}${loc.search}`}</div>;
};

function renderBookingApp(initialEntries: string[]) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter initialEntries={initialEntries}>
          <LocationProbe />
          <Routes>
            <Route path="/booking" element={<BookingDoctorsPage />} />
            <Route path="/booking/doctors/:doctorId" element={<DoctorDayPage />} />
            <Route path="/booking/attempt/:bookingAttemptId" element={<BookingConfirmPage />} />
            <Route path="/payment/vnpay-return" element={<VnpayReturnPage />} />
            <Route path="/appointments" element={<MyAppointmentsPage />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe('UI-008 Booking Wizard & UX Pipeline (B0–B7)', () => {
  beforeEach(() => {
    patientApiMock.reset();
    sessionStorage.clear();
  });

  it('B0: handles empty profiles, rejected Self, Pending-only banner, and hides Rejected/Revoked profiles', async () => {
    // 1. Không có hồ sơ -> hướng dẫn 3 bước + nút Tạo hồ sơ của tôi
    patientApiMock.override('GET', '/api/patient/profiles', () => ({ data: [] }));
    renderBookingApp(['/booking']);
    expect(await screen.findByText(/Bạn cần tạo hồ sơ bệnh nhân trước khi đặt lịch khám/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Tạo hồ sơ của tôi/i })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Tiếp theo/i })[0]).toBeDisabled();

    // 2. Chỉ có Self Rejected -> hiện lý do + nút Xem và gửi lại hồ sơ
    cleanup();
    patientApiMock.override('GET', '/api/patient/profiles', () => ({
      data: [
        {
          patientId: 'prof-rej',
          fullName: 'Nguyễn Minh Tâm',
          dateOfBirth: '1992-04-18',
          gender: 'Male',
          phoneNumber: '0901234567',
          address: 'Hà Nội',
          relationship: 'Self',
          verificationStatus: 'Rejected',
          rejectionReason: 'CCCD bị mờ góc trái',
          isActive: true,
        },
      ],
    }));
    renderBookingApp(['/booking']);
    expect(await screen.findByText(/CCCD bị mờ góc trái/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Xem và gửi lại hồ sơ/i })).toHaveAttribute('href', '/profiles');

    // 3. Chỉ có Pending + 1 Rejected + 1 Revoked -> đặt được, có banner Pending, ẩn Rejected/Revoked
    cleanup();
    patientApiMock.override('GET', '/api/patient/profiles', () => ({
      data: [
        {
          patientId: 'prof-pend',
          fullName: 'Nguyễn Văn Chờ',
          dateOfBirth: '1995-01-01',
          gender: 'Male',
          phoneNumber: '0901234567',
          address: 'Hà Nội',
          relationship: 'Self',
          verificationStatus: 'Pending',
          isActive: true,
        },
        {
          patientId: 'prof-rej-2',
          fullName: 'Hồ Sơ Bị Từ Chối',
          dateOfBirth: '1990-01-01',
          gender: 'Male',
          phoneNumber: '0901234567',
          address: 'Hà Nội',
          relationship: 'Other',
          verificationStatus: 'Rejected',
          isActive: true,
        },
        {
          patientId: 'prof-rev-2',
          fullName: 'Hồ Sơ Đã Thu Hồi',
          dateOfBirth: '1990-01-01',
          gender: 'Female',
          phoneNumber: '0901234567',
          address: 'Hà Nội',
          relationship: 'Other',
          verificationStatus: 'Revoked',
          isActive: true,
        },
      ],
    }));
    renderBookingApp(['/booking']);
    expect(await screen.findByText(/Hồ sơ đang chờ xác minh, vẫn đặt được/i)).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Nguyễn Văn Chờ/i })).toBeInTheDocument();
    expect(screen.queryByText(/Hồ Sơ Bị Từ Chối/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Hồ Sơ Đã Thu Hồi/i)).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Tiếp theo/i })[0]).toBeEnabled();
  });

  it('B1: creates relative in modal, selects it while preserving URL params, and displays 409 error inside modal', async () => {
    let postedBody: unknown = null;
    let shouldConflict = true;
    const profilesList: Record<string, unknown>[] = [
      {
        patientId: 'prof-self',
        fullName: 'Nguyễn Minh Tâm',
        dateOfBirth: '1992-04-18',
        gender: 'Male',
        phoneNumber: '0901234567',
        address: 'Hà Nội',
        relationship: 'Self',
        verificationStatus: 'Verified',
        isActive: true,
      },
    ];
    patientApiMock.override('GET', '/api/patient/profiles', () => ({ data: [...profilesList] }));
    patientApiMock.override('POST', '/api/patient/profiles', (_url, body) => {
      postedBody = body;
      if (shouldConflict) {
        return { status: 409, data: { detail: 'Số CCCD đã tồn tại cho hồ sơ khác.' } };
      }
      const created = {
        patientId: 'prof-new-child',
        ...(body as Record<string, unknown>),
        verificationStatus: 'Pending',
        isActive: true,
      };
      profilesList.push(created);
      return {
        status: 201,
        data: created,
      };
    });

    renderBookingApp(['/booking?step=1&specialtyId=spec-2']);
    const addBtn = await screen.findByRole('button', { name: /Thêm người thân/i });
    fireEvent.click(addBtn);

    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/Họ và tên đầy đủ người thân/i), {
      target: { value: 'Nguyễn Gia Bảo' },
    });
    fireEvent.change(within(dialog).getByLabelText(/Ngày sinh/i), { target: { value: '2019-05-10' } });
    fireEvent.change(within(dialog).getByLabelText(/Số điện thoại liên hệ/i), { target: { value: '0912345678' } });
    fireEvent.change(within(dialog).getByLabelText(/Địa chỉ thường trú/i), { target: { value: '123 Cầu Giấy, Hà Nội' } });

    // Bước 1 -> Bước 2 (Quan hệ) -> Bước 3 (Xác nhận)
    fireEvent.click(within(dialog).getByRole('button', { name: /^Tiếp theo$/i }));
    fireEvent.click(within(dialog).getByRole('radio', { name: /Con ruột/i }));
    fireEvent.click(within(dialog).getByRole('button', { name: /^Tiếp theo$/i }));

    // Lần 1: 409 hiện ngay trong modal
    fireEvent.click(within(dialog).getByRole('button', { name: /Xác nhận thêm/i }));
    expect(await within(dialog).findByText(/Số CCCD đã tồn tại cho hồ sơ khác/i)).toBeInTheDocument();

    // Lần 2: 201 thành công -> hiện màn "Đã thêm ... vào gia đình" + Xong
    shouldConflict = false;
    fireEvent.click(within(dialog).getByRole('button', { name: /Xác nhận thêm/i }));
    expect(await within(dialog).findByText(/Đã thêm Nguyễn Gia Bảo vào gia đình/i)).toBeInTheDocument();
    expect(postedBody).toMatchObject({
      fullName: 'Nguyễn Gia Bảo',
      relationship: 'Child',
      phoneNumber: '0912345678',
    });

    fireEvent.click(within(dialog).getByRole('button', { name: /^Xong$/i }));

    await waitFor(() => {
      const locText = screen.getByTestId('location-probe').textContent ?? '';
      expect(locText).toContain('patientId=prof-new-child');
      expect(locText).toContain('specialtyId=spec-2');
    });
    expect(screen.getByRole('radio', { name: /Nguyễn Gia Bảo/i })).toHaveAttribute('aria-checked', 'true');
  });

  it('B2: filters specialties accent-insensitively ("ho hap" -> "Hô hấp") and updates URL + summary', async () => {
    patientApiMock.override('GET', '/api/patient/specialties', () => ({
      data: [
        { id: 'spec-1', code: 'NOI', name: 'Nội tổng quát' },
        { id: 'spec-5', code: 'HOHAP', name: 'Hô hấp' },
      ],
    }));

    renderBookingApp(['/booking?step=2&patientId=prof-self']);
    expect(await screen.findByRole('radio', { name: /Hô hấp/i })).toBeInTheDocument();

    const search = screen.getByLabelText(/Tìm chuyên khoa/i);
    fireEvent.change(search, { target: { value: 'ho hap' } });

    expect(screen.getByRole('radio', { name: /Hô hấp/i })).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: /Nội tổng quát/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: /Hô hấp/i }));
    await waitFor(() => {
      expect(screen.getByTestId('location-probe').textContent).toContain('specialtyId=spec-5');
    });
    expect(screen.getByText('2/4')).toBeInTheDocument();
  });

  it('B3: changing day chip refetches searchDoctors, disables full doctor, and blocks same-day duplicate profile', async () => {
    const requestedDates: string[] = [];
    const today = getVNDateISO();
    const tomorrow = addDaysISO(today, 1);

    patientApiMock.override('GET', '/api/scheduling/patient/doctors', (_url, _body, _params, query) => {
      const sd = query?.get('serviceDate') || today;
      requestedDates.push(sd);
      return {
        data: {
          serviceDate: sd,
          page: 1,
          pageSize: 12,
          hasMore: false,
          items: [
            {
              doctorId: 'doc-1',
              fullName: 'BS.CKI Trần Quốc Khánh',
              doctorRankId: 'rank-1',
              specialtyId: 'spec-1',
              availableSlots: 5,
              examFee: 150000,
              totalSlots: 30,
              doctorRankName: 'Bác sĩ CKI',
              specialtyName: 'Nội tổng quát',
            },
            {
              doctorId: 'doc-full',
              fullName: 'PGS.TS Lê Hoàng Nam',
              doctorRankId: 'rank-3',
              specialtyId: 'spec-1',
              availableSlots: 0,
              examFee: 350000,
              totalSlots: 30,
              doctorRankName: 'PGS.TS. Bác sĩ',
              specialtyName: 'Nội tổng quát',
            },
          ],
        },
      };
    });

    const detailSpy = vi.spyOn(bookingApi, 'getDoctorDayDetail').mockResolvedValue({
      doctorId: 'doc-1',
      fullName: 'BS.CKI Trần Quốc Khánh',
      doctorRankName: 'Bác sĩ CKI',
      specialtyName: 'Nội tổng quát',
      serviceDate: tomorrow,
      roomName: 'Phòng khám P201',
      consultationFee: 150000,
      totalSlots: 30,
      remainingSlots: 5,
      onlineBookedCount: 25,
      walkInReservedNote: '30 suất/ngày',
      status: 'Open',
      sameDayBookedByProfileIds: ['prof-self'],
    });

    try {
      renderBookingApp([`/booking?step=3&patientId=prof-self&specialtyId=spec-1&date=${today}`]);
      expect(await screen.findByText(/BS\.CKI Trần Quốc Khánh/i)).toBeInTheDocument();
      expect(screen.getByRole('radio', { name: /PGS\.TS Lê Hoàng Nam/i })).toBeDisabled();

      // Đổi sang chip Ngày mai
      fireEvent.click(screen.getByRole('button', { name: /Ngày mai/i }));
      await waitFor(() => expect(requestedDates).toContain(tomorrow));

      // Chọn BS.CKI Trần Quốc Khánh -> trùng ngày -> khóa nút Tiếp theo
      const doctorRadio = await screen.findByRole('radio', { name: /BS\.CKI Trần Quốc Khánh/i });
      fireEvent.click(doctorRadio);
      expect(await screen.findByText(/Hồ sơ đã có lịch trong ngày này/i)).toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: /Tiếp theo/i })[0]).toBeDisabled();
    } finally {
      detailSpy.mockRestore();
    }
  });

  it('B4 (Q1): confirm modal shows 6 fields, calls 4 APIs in order, handles Full -> step 3, and checkout error -> /booking/attempt/:id', async () => {
    const today = getVNDateISO();
    const callOrder: string[] = [];

    patientApiMock.override('POST', '/api/scheduling/patient/booking-attempts', () => {
      callOrder.push('createAttempt');
      return { status: 201, data: { bookingAttemptId: 'att-q1' } };
    });
    patientApiMock.override('POST', '/api/scheduling/patient/booking-attempts/:id/hold', () => {
      callOrder.push('createHold');
      return {
        status: 200,
        data: { operationId: 'op-1', reservationId: 'res-1', expiresAtUtc: new Date(Date.now() + 300000).toISOString() },
      };
    });
    patientApiMock.override('POST', '/api/scheduling/patient/booking-attempts/:id/payment', () => {
      callOrder.push('payment');
      return { status: 200, data: { paymentIntentId: 'pi-q1', amount: 150000, currency: 'VND', expiresAtUtc: new Date(Date.now() + 300000).toISOString() } };
    });
    patientApiMock.override('POST', '/api/billing/patient/payments/:id/checkout', () => {
      callOrder.push('checkout');
      return { status: 200, data: { paymentUrl: '/payment/vnpay-return', expiresAtUtc: new Date(Date.now() + 300000).toISOString() } };
    });

    renderBookingApp([`/booking?step=4&patientId=prof-self&specialtyId=spec-1&date=${today}&doctorId=doc-1`]);
    const openModalBtn = await screen.findAllByRole('button', { name: /Xác nhận đặt lịch/i });
    await waitFor(() => expect(openModalBtn[0]).toBeEnabled());
    fireEvent.click(openModalBtn[0]);

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Người khám')).toBeInTheDocument();
    expect(within(dialog).getByText('Chuyên khoa')).toBeInTheDocument();
    expect(within(dialog).getByText('Bác sĩ')).toBeInTheDocument();
    expect(within(dialog).getByText('Ngày khám')).toBeInTheDocument();
    expect(within(dialog).getByText('Phòng khám')).toBeInTheDocument();
    expect(within(dialog).getByText('Phí dự kiến')).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: /^Xác nhận$/i }));

    await waitFor(() => expect(screen.getByTestId('location-probe').textContent).toBe('/payment/vnpay-return'));
    expect(callOrder).toEqual(['createAttempt', 'createHold', 'payment', 'checkout']);
    expect(sessionStorage.getItem(PENDING_PAYMENT_KEY)).toBe('pi-q1');

    // Lỗi Full khi giữ chỗ -> quay về bước 3 cùng ngày
    cleanup();
    patientApiMock.override('POST', '/api/scheduling/patient/booking-attempts/:id/hold', () => ({
      status: 409,
      data: { code: 'Full', detail: 'Bác sĩ đã hết suất.' },
    }));
    renderBookingApp([`/booking?step=4&patientId=prof-self&specialtyId=spec-1&date=${today}&doctorId=doc-1`]);
    const openBtn2 = await screen.findAllByRole('button', { name: /Xác nhận đặt lịch/i });
    await waitFor(() => expect(openBtn2[0]).toBeEnabled());
    fireEvent.click(openBtn2[0]);
    const dialog2 = await screen.findByRole('dialog');
    fireEvent.click(within(dialog2).getByRole('button', { name: /^Xác nhận$/i }));
    await waitFor(() => expect(screen.getByTestId('location-probe').textContent).toContain('step=3'));

    // Lỗi checkout sau khi đã giữ chỗ -> chuyển sang /booking/attempt/:id
    cleanup();
    patientApiMock.override('POST', '/api/scheduling/patient/booking-attempts/:id/hold', () => ({
      status: 200,
      data: { operationId: 'op-2', reservationId: 'res-2', expiresAtUtc: new Date(Date.now() + 300000).toISOString() },
    }));
    patientApiMock.override('POST', '/api/billing/patient/payments/:id/checkout', () => ({
      status: 503,
      data: { code: 'SERVICE_UNAVAILABLE', detail: 'Cổng thanh toán bận' },
    }));
    renderBookingApp([`/booking?step=4&patientId=prof-self&specialtyId=spec-1&date=${today}&doctorId=doc-1`]);
    const openBtn3 = await screen.findAllByRole('button', { name: /Xác nhận đặt lịch/i });
    await waitFor(() => expect(openBtn3[0]).toBeEnabled());
    fireEvent.click(openBtn3[0]);
    const dialog3 = await screen.findByRole('dialog');
    fireEvent.click(within(dialog3).getByRole('button', { name: /^Xác nhận$/i }));
    await waitFor(() => expect(screen.getByTestId('location-probe').textContent).toBe('/booking/attempt/att-q1'));
  });

  it('BookingShell summary counter x/4, stepper click back, and /booking/doctors/:id redirect', async () => {
    const today = getVNDateISO();
    // 1. /booking/doctors/:id?date= chuyển hướng sang wizard với bác sĩ + ngày chọn sẵn
    renderBookingApp([`/booking/doctors/doc-1?date=${today}`]);
    await waitFor(() => {
      const loc = screen.getByTestId('location-probe').textContent ?? '';
      expect(loc).toContain('/booking?step=1');
      expect(loc).toContain('doctorId=doc-1');
      expect(loc).toContain(`date=${today}`);
    });

    // Bấm Tiếp theo ở bước 1 khi đã có sẵn bác sĩ + ngày -> nhảy thẳng bước 4
    const nextBtn = await screen.findAllByRole('button', { name: /Tiếp theo/i });
    await waitFor(() => expect(nextBtn[0]).toBeEnabled());
    fireEvent.click(nextBtn[0]);
    await waitFor(() => expect(screen.getByTestId('location-probe').textContent).toContain('step=4'));
    expect(screen.getByText('4/4')).toBeInTheDocument();

    // Bấm bước đã xong trên Stepper ("Chuyên khoa") -> quay lại bước 2
    fireEvent.click(screen.getByRole('button', { name: /Chuyên khoa/i }));
    await waitFor(() => expect(screen.getByTestId('location-probe').textContent).toContain('step=2'));
  });

  it('B5/B6/B7: expired hold banner, success page with copy & check-in note, and MyAppointments calendar badge + queue block', async () => {
    // B5: giữ chỗ hết hạn
    patientApiMock.override('GET', '/api/scheduling/patient/booking-attempts/:id', () => ({
      data: {
        bookingAttemptId: 'att-exp',
        status: 'NeedsReselection',
        currentStep: 'DoctorSelection',
        expiresAtUtc: null,
        allowedActions: [],
      },
    }));
    renderBookingApp(['/booking/attempt/att-exp']);
    expect(await screen.findByText(/Phiên giữ chỗ đã hết hạn/i)).toBeInTheDocument();

    // B6: trang thành công có mã lịch khám, nút sao chép, câu số thứ tự khi check-in
    cleanup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    sessionStorage.setItem(PENDING_PAYMENT_KEY, 'pi-ok');
    patientApiMock.override('GET', '/api/billing/patient/payments/:id', () => ({
      data: {
        paymentIntentId: 'pi-ok',
        intentNumber: 'PI-OK-01',
        amount: 150000,
        status: 'Succeeded',
        paidAtUtc: '2026-12-08T03:00:00Z',
      },
    }));
    renderBookingApp(['/payment/vnpay-return']);
    expect(await screen.findByText(/Đặt lịch thành công/i)).toBeInTheDocument();
    expect(screen.getByText('PI-OK-01')).toBeInTheDocument();
    expect(screen.getByText(/Số thứ tự sẽ cấp khi check-in tại quầy/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Sao chép/i }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('PI-OK-01'));

    // B7: thẻ lịch khám gọn hiện dòng STT và giữ nhãn UI-007
    cleanup();
    renderBookingApp(['/appointments']);
    expect(await screen.findByText('SH-261112-008')).toBeInTheDocument();
    expect(screen.getAllByText(/STT: cấp khi check-in/i).length).toBeGreaterThan(0);
  });

  it('UI-011: groups consecutive same-day appointments under one date heading, shows STT 12 when checked-in with number, and hides Reschedule/Cancel on Cancelled', async () => {
    const listSpy = vi.spyOn(bookingApi, 'listMyAppointments').mockResolvedValue({
      hasMore: false,
      items: [
        {
          id: 'a1',
          appointmentCode: 'LH261208-001',
          patientProfileId: 'prof-self',
          patientName: 'Nguyễn Minh Tâm',
          doctorId: 'doc-1',
          doctorName: 'BS.CKI Trần Quốc Khánh',
          doctorRankName: 'Bác sĩ CKI',
          specialtyName: 'Nội tổng quát',
          roomName: '',
          serviceDate: '2026-12-08',
          consultationFee: 150000,
          status: 'CheckedIn',
          queueNumber: 12,
          canReschedule: false,
          canCancel: false,
        },
        {
          id: 'a2',
          appointmentCode: 'LH261208-002',
          patientProfileId: 'prof-mom',
          patientName: 'Lê Thị Hoa',
          doctorId: 'doc-2',
          doctorName: 'ThS.BS Phạm Thu Hà',
          doctorRankName: 'ThS. Bác sĩ',
          specialtyName: 'Tim mạch',
          roomName: '',
          serviceDate: '2026-12-08',
          consultationFee: 200000,
          status: 'Confirmed',
          queueNumber: null,
          canReschedule: true,
          canCancel: true,
        },
        {
          id: 'a3',
          appointmentCode: 'LH261208-003',
          patientProfileId: 'prof-pending',
          patientName: 'Nguyễn Bảo Khang',
          doctorId: 'doc-4',
          doctorName: 'BS.CKI Võ Ngọc Linh',
          doctorRankName: 'Bác sĩ CKI',
          specialtyName: 'Nhi khoa',
          roomName: '',
          serviceDate: '2026-12-08',
          consultationFee: 150000,
          status: 'Cancelled',
          queueNumber: null,
          canReschedule: false,
          canCancel: false,
        },
        {
          id: 'a4',
          appointmentCode: 'LH261207-001',
          patientProfileId: 'prof-self',
          patientName: 'Nguyễn Minh Tâm',
          doctorId: 'doc-1',
          doctorName: 'BS.CKI Trần Quốc Khánh',
          doctorRankName: 'Bác sĩ CKI',
          specialtyName: 'Nội tổng quát',
          roomName: '',
          serviceDate: '2026-12-07',
          consultationFee: 150000,
          status: 'Completed',
          queueNumber: null,
          canReschedule: false,
          canCancel: false,
        },
      ],
    });

    try {
      renderBookingApp(['/appointments']);
      expect(await screen.findByText('LH261208-001')).toBeInTheDocument();

      // 3 lịch ngày 08/12/2026 gom chung đúng 1 tiêu đề "Thứ Ba, 08/12/2026"; lịch 07/12/2026 có tiêu đề thứ hai "Thứ Hai, 07/12/2026"
      const dateHeadings = screen.getAllByRole('heading', { level: 2 });
      expect(dateHeadings).toHaveLength(2);
      expect(dateHeadings[0]).toHaveTextContent(/Thứ Ba,\s*08\/12\/2026/);
      expect(dateHeadings[1]).toHaveTextContent(/Thứ Hai,\s*07\/12\/2026/);

      // Lịch check-in có queueNumber=12 hiện "STT 12"
      const cards = screen.getAllByTestId('appointment-card');
      expect(cards).toHaveLength(4);
      expect(within(cards[0]).getByText(/STT/i)).toHaveTextContent('STT 12');

      // Lịch Cancelled không có nút Đổi lịch / Hủy lịch
      expect(within(cards[2]).queryByRole('button', { name: /Đổi lịch/i })).not.toBeInTheDocument();
      expect(within(cards[2]).queryByRole('button', { name: /Hủy lịch/i })).not.toBeInTheDocument();
      expect(within(cards[2]).getByRole('button', { name: /Vé QR/i })).toBeInTheDocument();
    } finally {
      listSpy.mockRestore();
    }
  });

  it('UI-009: computes weekdays independently of browser timezone for day chips and calendar badges', () => {
    // 2026-12-07 là Thứ Hai (T2) -> 2026-12-09 là Thứ Tư (T4) -> 2026-12-13 là Chủ Nhật (CN)
    const chips = getNext7VNDays('2026-12-07');
    expect(chips).toEqual([
      { iso: '2026-12-07', topLabel: 'Hôm nay', bottomLabel: '07/12' },
      { iso: '2026-12-08', topLabel: 'Ngày mai', bottomLabel: '08/12' },
      { iso: '2026-12-09', topLabel: 'T4', bottomLabel: '09/12' },
      { iso: '2026-12-10', topLabel: 'T5', bottomLabel: '10/12' },
      { iso: '2026-12-11', topLabel: 'T6', bottomLabel: '11/12' },
      { iso: '2026-12-12', topLabel: 'T7', bottomLabel: '12/12' },
      { iso: '2026-12-13', topLabel: 'CN', bottomLabel: '13/12' },
    ]);

    expect(formatCalendarBadge('2026-12-07')).toEqual({ weekday: 'T2', day: '07', monthYear: 'Thg 12, 2026' });
    expect(formatCalendarBadge('2026-12-09')).toEqual({ weekday: 'T4', day: '09', monthYear: 'Thg 12, 2026' });
    expect(formatCalendarBadge('2026-12-13')).toEqual({ weekday: 'CN', day: '13', monthYear: 'Thg 12, 2026' });
  });
});
