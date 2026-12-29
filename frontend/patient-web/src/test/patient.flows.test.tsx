import React from 'react';
import { describe, expect, it, beforeEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { patientApiMock } from './patientTestFixtures';
import { bookingApi, PENDING_PAYMENT_KEY } from '../api/bookingApi';
import { ToastProvider } from '../shared/ui';
import { VnpayReturnPage } from '../pages/booking/VnpayReturnPage';
import { RescheduleAppointmentPage } from '../pages/appointments/RescheduleAppointmentPage';
import { CancelAppointmentPage } from '../pages/appointments/CancelAppointmentPage';
import { EncounterCostPage } from '../pages/billing/EncounterCostPage';
import { ClsPaymentsPage } from '../pages/billing/ClsPaymentsPage';
import { EncounterHistoryPage } from '../pages/records/EncounterHistoryPage';
import { EncounterDetailPage } from '../pages/records/EncounterDetailPage';
import { PrescriptionDetailPage } from '../pages/records/PrescriptionDetailPage';
import { ChatbotPage } from '../pages/assistant/ChatbotPage';
import { PublicDisplayPage } from '../pages/public/PublicDisplayPage';
import { BookingDoctorsPage } from '../pages/booking/BookingDoctorsPage';
import { NotificationsPage } from '../pages/assistant/NotificationsPage';
import { TodayJourneyPage } from '../pages/journey/TodayJourneyPage';
import { MyAppointmentsPage } from '../pages/appointments/MyAppointmentsPage';
import { AppointmentTicketPage } from '../pages/appointments/AppointmentTicketPage';

// Không còn backend giả: luồng gọi API được kiểm bằng chạy thật với Backend (VNPAY sandbox + seed).
function renderWithProviders(ui: React.ReactElement, initialEntries: string[], pathPattern: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter initialEntries={initialEntries}>
          <Routes>
            <Route path={pathPattern} element={ui} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe('Patient Web', () => {
  beforeEach(() => {
    patientApiMock.reset();
    sessionStorage.clear();
  });

  it('P10: starts VNPAY return in Verifying state without any mark-paid button', async () => {
    sessionStorage.setItem(PENDING_PAYMENT_KEY, 'pi-test-01');
    patientApiMock.override('GET', '/api/billing/patient/payments/:paymentIntentId', () => ({
      status: 200,
      data: { paymentIntentId: 'pi-test-01', intentNumber: 'PI-TEST-01', amount: 150000, status: 'Pending', paidAtUtc: null },
    }));
    renderWithProviders(<VnpayReturnPage />, ['/payment/vnpay-return?vnp_TxnRef=VNP-TEST-01'], '/payment/vnpay-return');
    expect(await screen.findByText(/Đang xác minh thanh toán với VNPAY/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Đánh dấu đã trả/i })).not.toBeInTheDocument();
  });

  it('P10b: maps the numeric payment state of Billing (0 pending, 2 succeeded)', async () => {
    expect((await bookingApi.verifyVnpayReturn('pi-so-01')).state).toBe('Verifying');
    expect(await bookingApi.verifyVnpayReturn('pi-so-01')).toMatchObject({ state: 'Paid', amount: 150000 });
  });

  it('P14: đổi lịch chỉ hiện bác sĩ cùng khoa, khác mức phí thì không chọn được', async () => {
    const doctor = (doctorId: string, fullName: string, specialtyId: string, examFee: number) => ({
      doctorId, fullName, specialtyId, specialtyName: specialtyId, examFee, doctorRankId: 'r', currency: 'VND', availableSlots: 5, totalSlots: 30,
    });
    patientApiMock.override('GET', '/api/scheduling/patient/doctors', (_url, _body, _params, query) => ({
      data: {
        serviceDate: query?.get('serviceDate'), page: 1, pageSize: 50, hasMore: false,
        items: [
          doctor('doc-4', 'BS Nhi Cũ', 'nhi', 150000),
          doctor('doc-5', 'BS Nhi Phí Cao', 'nhi', 300000),
          doctor('doc-1', 'BS Tim Cùng Phí', 'tim', 150000),
        ],
      },
    }));
    renderWithProviders(<RescheduleAppointmentPage />, ['/appointments/apt-2/reschedule'], '/appointments/:id/reschedule');
    expect(await screen.findByText('BS Nhi Cũ')).toBeInTheDocument();
    expect(screen.queryByText('BS Tim Cùng Phí')).not.toBeInTheDocument();
    expect(screen.getAllByText('Khác mức giá')).toHaveLength(1);
    const [same, higher] = screen.getAllByRole('button', { name: 'Chọn bác sĩ này' });
    expect(same).toBeEnabled();
    expect(higher).toBeDisabled();
  });

  it('P15: cancel displays server refund preview', async () => {
    renderWithProviders(<CancelAppointmentPage />, ['/appointments/apt-2/cancel'], '/appointments/:id/cancel');
    expect(await screen.findByText(/Số tiền hoàn dự kiến \(100%\)/i)).toBeInTheDocument();
    expect(screen.getAllByText(/150\.000 ₫/i).length).toBeGreaterThan(0);
  });

  it('P18: shows all 5 encounter cost metrics', async () => {
    renderWithProviders(<EncounterCostPage />, ['/encounters/enc-hist-1/cost'], '/encounters/:encounterId/cost');
    expect(await screen.findByText(/Tổng đã trả/i)).toBeInTheDocument();
    expect(screen.getByText(/Tổng đã duyệt hoàn/i)).toBeInTheDocument();
    expect(screen.getByText(/Còn giữ ròng/i)).toBeInTheDocument();
    expect(screen.getAllByText(/Miễn giảm/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/Hoàn thành công/i)).toBeInTheDocument();
  });

  it('P19: appointment cancellation operates automatically without exposing separate refund channels', async () => {
    renderWithProviders(<CancelAppointmentPage />, ['/appointments/apt-2/cancel'], '/appointments/:id/cancel');
    expect(await screen.findByText(/Số tiền hoàn dự kiến \(100%\)/i)).toBeInTheDocument();
    expect(screen.queryByText(/Chọn kênh nhận tiền/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Chuyển khoản ngân hàng/i)).not.toBeInTheDocument();
  });

  it('P20: blocks encounter history for Pending verification profile', async () => {
    renderWithProviders(<EncounterHistoryPage />, ['/records'], '/records');
    await screen.findByRole('option', { name: /Nguyễn Bảo Khang/i });
    const select = screen.getByLabelText(/Hồ sơ người khám/i);
    fireEvent.change(select, { target: { value: 'prof-pending' } });
    expect(await screen.findByText(/Hồ sơ đang chờ xác minh định danh/i)).toBeInTheDocument();
  });

  it('P21: hides clinical conclusion when encounter is unpublished', async () => {
    renderWithProviders(<EncounterDetailPage />, ['/records/enc-today-1'], '/records/:encounterId');
    expect(await screen.findByText(/Hồ sơ đang trong quá trình khám và hoàn thiện/i)).toBeInTheDocument();
    expect(screen.queryByText(/Kết luận & Hướng dẫn theo dõi/i)).not.toBeInTheDocument();
  });

  it('P22-DOC: renders published CLS attachments with preview and download buttons for concluded encounters', async () => {
    renderWithProviders(<EncounterDetailPage />, ['/records/enc-hist-1'], '/records/:encounterId');
    expect(await screen.findByText(/Kết quả Cận lâm sàng/i)).toBeInTheDocument();
    expect(await screen.findByText(/Phieu-ket-qua-sinh-hoa-20261015\.pdf/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Xem tệp/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Tải về/i })).toBeInTheDocument();
  });

  it('P23: renders read-only prescription with zero online drug store actions', async () => {
    renderWithProviders(<PrescriptionDetailPage />, ['/records/enc-hist-1/prescription'], '/records/:encounterId/prescription');
    expect(await screen.findByText(/Amlodipin 5mg/i)).toBeInTheDocument();
    expect(screen.getByText(/Hệ thống bệnh viện không bán thuốc trực tuyến/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Mua thuốc/i })).not.toBeInTheDocument();
  });

  it('P25: shows 115 red-flag without booking CTA', async () => {
    renderWithProviders(<ChatbotPage />, ['/chatbot'], '/chatbot');
    const input = await screen.findByPlaceholderText(/Mô tả triệu chứng/i);
    await waitFor(() => expect(input).toBeEnabled());
    fireEvent.change(input, { target: { value: 'Tôi bị đau ngực dữ dội và khó thở' } });
    fireEvent.click(screen.getByRole('button', { name: /Gửi/i }));

    expect(await screen.findByText(/CẢNH BÁO CẤP CỨU/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Gọi cấp cứu 115 ngay/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Xác nhận đặt lịch/i })).not.toBeInTheDocument();
  });

  it('P25: disables chatbot input when /health is down', async () => {
    patientApiMock.override('GET', '/api/notifications/patient/chat/status', () => ({
      status: 200,
      data: { available: false },
    }));
    renderWithProviders(<ChatbotPage />, ['/chatbot'], '/chatbot');
    expect(await screen.findByText(/Trợ lý ảo tạm thời ngưng phục vụ/i)).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByPlaceholderText(/Trợ lý đang bảo trì/i)).toBeDisabled();
    });
  });

  it('P17: lists CLS batches of the selected profile from the Billing DTO', async () => {
    const asked: (string | null)[] = [];
    patientApiMock.override('GET', '/api/billing/patient/cls-batches', (_url, _body, _params, query) => {
      const patientId = query?.get('patientId') ?? null;
      asked.push(patientId);
      return {
        data: [
          {
            serviceOrderId: 'so-1',
            encounterId: 'enc-1',
            patientId,
            orderedAtUtc: new Date().toISOString(),
            payByUtc: new Date(Date.now() + 86400000).toISOString(),
            status: 0,
            totalAmount: 250000,
            paidAmount: 0,
            outstanding: 250000,
            currency: 'VND',
            canPay: true,
            items: [
              { chargeId: 'ch-1', serviceOrderItemId: 'soi-1', serviceName: 'Siêu âm ổ bụng', unitPrice: 250000, quantity: 1, totalAmount: 250000, outstanding: 250000, status: 0 },
            ],
          },
        ],
      };
    });
    renderWithProviders(<ClsPaymentsPage />, ['/cls-payments'], '/cls-payments');

    expect(await screen.findByText('Siêu âm ổ bụng')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Thanh toán qua VNPAY/i })).toBeEnabled();
    expect(asked).toContain('prof-self');

    fireEvent.change(screen.getByLabelText(/Hồ sơ người khám/i), { target: { value: 'prof-mom' } });
    await waitFor(() => expect(asked).toContain('prof-mom'));
  });

  it('TV01: renders queue ticket numbers only with zero patient PII', async () => {
    renderWithProviders(<PublicDisplayPage />, ['/display'], '/display');
    expect(await screen.findByText('A-012')).toBeInTheDocument();
    expect(screen.getByText(/Phòng khám P201/i)).toBeInTheDocument();
    expect(screen.queryByText(/Nguyễn Minh Tâm/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Lê Thị Hoa/i)).not.toBeInTheDocument();
  });

  it('TV01b: renders real backend public display payload (?roomId=...) with zero PII', async () => {
    patientApiMock.override('GET', '/api/scheduling/public/display', (_url, _body, _params, query) => {
      expect(query?.get('roomId')).toBe('33333333-3333-3333-3333-333333330011');
      return {
        data: {
          tickets: [
            { ticketNumber: 'q-1', sequenceNumber: 5, displayNumber: 'PK01-005' },
            { ticketNumber: 'q-2', sequenceNumber: 6, displayNumber: 'PK01-006' },
          ],
        },
      };
    });
    renderWithProviders(
      <PublicDisplayPage />,
      ['/display?roomId=33333333-3333-3333-3333-333333330011'],
      '/display',
    );
    expect(await screen.findByText('PK01-005')).toBeInTheDocument();
    expect(screen.getByText('PK01-006')).toBeInTheDocument();
  });

  it('B02: booking doctors page filters out NeedsReselection attempts and shows active Held attempt', async () => {
    patientApiMock.override('GET', '/api/scheduling/patient/booking-attempts/recoverable', () => ({
      data: [
        {
          bookingAttemptId: 'att-expired',
          patientId: 'prof-self',
          serviceDate: '2026-12-07',
          status: 'NeedsReselection',
          currentStep: 'DoctorSelection',
          expiresAtUtc: null,
          allowedActions: ['Hold'],
        },
        {
          bookingAttemptId: 'att-held',
          patientId: 'prof-self',
          doctorId: 'doc-1',
          serviceDate: '2026-12-07',
          status: 'Held',
          currentStep: 'Payment',
          expiresAtUtc: new Date(Date.now() + 240000).toISOString(),
          allowedActions: ['ContinuePayment'],
        },
      ],
    }));
    renderWithProviders(<BookingDoctorsPage />, ['/booking'], '/booking');
    expect(await screen.findByText(/Bạn đang có giữ chỗ chưa hoàn tất thanh toán/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Tiếp tục thanh toán/i })).toHaveAttribute('href', '/booking/attempt/att-held');
  });

  it('B01: booking doctors page omits removed notes, subtitle, and policy box', async () => {
    patientApiMock.override('GET', '/api/scheduling/patient/doctors', () => ({
      data: { serviceDate: '2026-11-27', page: 1, pageSize: 12, hasMore: false, items: [] },
    }));
    renderWithProviders(<BookingDoctorsPage />, ['/booking?step=3&specialtyId=all'], '/booking');
    expect(await screen.findByText(/Không có bác sĩ mở lịch ngày này/i)).toBeInTheDocument();
    expect(screen.queryByText(/Bạn có thể thử chọn ngày khám kế tiếp hoặc bỏ bớt điều kiện lọc chuyên khoa\./i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Lọc nhanh theo lịch mở khám/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Chọn ngày khám, chuyên khoa và bác sĩ phù hợp\. Mỗi bác sĩ phục vụ 30 lượt khám mỗi ngày\./i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Quy trình đặt khám minh bạch/i)).not.toBeInTheDocument();
  });

  it('UI-002: NotificationsPage keeps stable tab counts when switching tabs without mark-read calls', async () => {
    let listCalls = 0;
    let markReadCalls = 0;
    const notifications = [
      {
        id: 'n-1',
        title: 'Đã đến lượt của bạn',
        body: 'Mời vào PK01.',
        category: 'Queue',
        status: 'Sent',
        createdAt: '2026-12-07T01:00:00Z',
      },
      {
        id: 'n-2',
        title: 'Lịch hẹn đã được xác nhận',
        body: 'Xem vé QR.',
        category: 'Appointment',
        status: 'Sent',
        createdAt: '2026-12-07T00:30:00Z',
      },
      {
        id: 'n-3',
        title: 'Kết quả xét nghiệm đã phát hành',
        body: 'Đã có kết quả.',
        category: 'Clinical',
        status: 'Read',
        createdAt: '2026-12-06T23:00:00Z',
      },
    ];

    patientApiMock.override('GET', '/api/notifications/patient/notifications', (_url, _body, _params, query) => {
      listCalls += 1;
      const unreadOnly = query?.get('unreadOnly') === 'true';
      const filtered = unreadOnly ? notifications.filter((n) => n.status === 'Sent') : notifications;
      return {
        data: {
          items: filtered,
          unreadCount: notifications.filter((n) => n.status === 'Sent').length,
          hasMore: false,
        },
      };
    });
    patientApiMock.override('POST', '/api/notifications/patient/notifications/:id/read', (url) => {
      markReadCalls += 1;
      const hit = notifications.find((n) => url.includes(n.id));
      if (hit) hit.status = 'Read';
      return { status: 204, data: null };
    });

    renderWithProviders(<NotificationsPage />, ['/notifications'], '/notifications');
    expect(await screen.findByText('Đã đến lượt của bạn')).toBeInTheDocument();

    const allTab = () => screen.getByRole('tab', { name: /Tất cả/i });
    const unreadTab = () => screen.getByRole('tab', { name: /Chưa đọc/i });
    await waitFor(() => expect(unreadTab()).toHaveTextContent('Chưa đọc2'));
    expect(allTab()).toHaveTextContent('Tất cả3');
    const callsBeforeSwitch = listCalls;

    // Chuyển qua lại 2 tab: không gọi thêm API, không đổi số, không đánh dấu đã đọc
    fireEvent.click(unreadTab());
    expect(screen.queryByText('Kết quả xét nghiệm đã phát hành')).not.toBeInTheDocument();
    expect(allTab()).toHaveTextContent('Tất cả3');
    expect(unreadTab()).toHaveTextContent('Chưa đọc2');

    fireEvent.click(allTab());
    expect(screen.getByText('Kết quả xét nghiệm đã phát hành')).toBeInTheDocument();
    expect(allTab()).toHaveTextContent('Tất cả3');
    expect(unreadTab()).toHaveTextContent('Chưa đọc2');
    expect(listCalls).toBe(callsBeforeSwitch);
    expect(markReadCalls).toBe(0);

    // Đánh dấu 1 thông báo đã đọc -> tổng vẫn 3, chưa đọc giảm còn 1
    fireEvent.click(screen.getAllByRole('button', { name: /Đánh dấu đã đọc/i })[0]);
    await waitFor(() => expect(unreadTab()).toHaveTextContent('Chưa đọc1'));
    expect(allTab()).toHaveTextContent('Tất cả3');
    expect(markReadCalls).toBe(1);
  });

  it('CB-018: đánh dấu một thông báo thì chỉ nút của thông báo đó xoay', async () => {
    const items = ['n-1', 'n-2'].map((id) => ({ id, title: `Tin ${id}`, body: '', category: 'System', status: 'Sent', createdAt: '2026-12-07T01:00:00Z' }));
    patientApiMock.override('GET', '/api/notifications/patient/notifications', () => ({ data: { items, unreadCount: 2, hasMore: false } }));
    let finish: (value: any) => void = () => undefined;
    patientApiMock.override('POST', '/api/notifications/patient/notifications/:id/read', () => new Promise((resolve) => { finish = resolve; }) as any);

    renderWithProviders(<NotificationsPage />, ['/notifications'], '/notifications');
    await screen.findByText('Tin n-1');
    const buttons = () => screen.getAllByRole('button', { name: /Đánh dấu đã đọc/i });
    fireEvent.click(buttons()[0]);
    await waitFor(() => expect(buttons()[0]).toBeDisabled());
    expect(buttons()[1]).toBeEnabled();
    finish({ status: 204, data: null });
    await waitFor(() => expect(buttons()[0]).toBeEnabled());
  });

  it('UI-004: NotificationsPage loads unread tab independently when unread items lie outside newest 30 and supports pagination', async () => {
    let markReadCalls = 0;
    let callsOnUnread = 0;
    const notifications = Array.from({ length: 35 }, (_, idx) => {
      const n = idx + 1;
      const isUnread = n > 30;
      return {
        id: `n-${n}`,
        title: isUnread ? `Thông báo chưa đọc #${n}` : `Thông báo đã đọc #${n}`,
        body: `Nội dung #${n}`,
        category: 'Queue',
        status: isUnread ? ('Sent' as const) : ('Read' as const),
        createdAt: `2026-12-07T00:${String(35 - idx).padStart(2, '0')}:00Z`,
      };
    });

    const requestedQueries: { unreadOnly: boolean; page: number }[] = [];
    patientApiMock.override('GET', '/api/notifications/patient/notifications', (_url, _body, _params, query) => {
      const unreadOnly = query?.get('unreadOnly') === 'true';
      const page = Number(query?.get('page') ?? '1');
      const pageSize = Number(query?.get('pageSize') ?? '30');
      requestedQueries.push({ unreadOnly, page });
      const pool = unreadOnly ? notifications.filter((n) => n.status === 'Sent') : notifications;
      const start = (page - 1) * pageSize;
      const items = pool.slice(start, start + pageSize);
      return {
        data: {
          items,
          unreadCount: notifications.filter((n) => n.status === 'Sent').length,
          hasMore: start + pageSize < pool.length,
        },
      };
    });
    patientApiMock.override('POST', '/api/notifications/patient/notifications/:id/read', () => {
      markReadCalls += 1;
      return { status: 204, data: null };
    });

    renderWithProviders(<NotificationsPage />, ['/notifications'], '/notifications');
    expect(await screen.findByText('Thông báo đã đọc #1')).toBeInTheDocument();

    const allTab = () => screen.getByRole('tab', { name: /Tất cả/i });
    const unreadTab = () => screen.getByRole('tab', { name: /Chưa đọc/i });
    await waitFor(() => expect(unreadTab()).toHaveTextContent('Chưa đọc5'));
    expect(allTab()).toHaveTextContent('Tất cả30');

    const countBeforeSwitch = requestedQueries.length;
    fireEvent.click(unreadTab());
    callsOnUnread = requestedQueries.length;

    // 5 thông báo chưa đọc (#31..#35) nằm ngoài 30 mới nhất vẫn hiện đủ trong tab 'Chưa đọc'
    for (let n = 31; n <= 35; n += 1) {
      expect(screen.getByText(`Thông báo chưa đọc #${n}`)).toBeInTheDocument();
    }
    expect(screen.queryByRole('button', { name: /Xem thêm/i })).not.toBeInTheDocument();
    expect(callsOnUnread).toBe(countBeforeSwitch);
    expect(markReadCalls).toBe(0);

    // Quay về 'Tất cả' và bấm 'Xem thêm' để tải trang 2 (#31..#35)
    fireEvent.click(allTab());
    expect(requestedQueries.length).toBe(countBeforeSwitch);
    fireEvent.click(screen.getByRole('button', { name: /Xem thêm/i }));
    expect(await screen.findByText('Thông báo chưa đọc #31')).toBeInTheDocument();
    expect(allTab()).toHaveTextContent('Tất cả35');
    expect(unreadTab()).toHaveTextContent('Chưa đọc5');
    expect(requestedQueries).toContainEqual({ unreadOnly: false, page: 2 });
  });

  it('UI-005: TodayJourneyPage explains Pending/Rejected/missing Self profile on 404, handles PROFILE_PENDING_VERIFICATION and 500 retry', async () => {
    patientApiMock.override('GET', '/api/clinical/patient/today-journey', () => ({
      status: 404,
      data: { code: 'NotFound', title: 'Không tìm thấy hồ sơ.' },
    }));
    patientApiMock.override('GET', '/api/patient/profiles', () => ({
      data: [
        {
          patientId: 'prof-self',
          fullName: 'Nguyễn Minh Tâm',
          dateOfBirth: '1992-04-18',
          gender: 'Male',
          phoneNumber: '0901234567',
          address: 'Hà Nội',
          relationship: 'Self',
          verificationStatus: 'Pending',
          isActive: true,
        },
      ],
    }));

    renderWithProviders(<TodayJourneyPage />, ['/today-journey'], '/today-journey');
    expect(
      await screen.findByText(/Hồ sơ của bạn chưa được xác minh\. Vui lòng mang CCCD\/giấy tờ tới quầy tiếp nhận để xác minh/i),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Xem trạng thái xác minh/i })).toHaveAttribute(
      'href',
      '/profiles/prof-self/verification',
    );
    expect(screen.queryByText(/Không tìm thấy hồ sơ/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Đã có sự cố xảy ra/i)).not.toBeInTheDocument();

    // Self Rejected
    patientApiMock.override('GET', '/api/patient/profiles', () => ({
      data: [
        {
          patientId: 'prof-self',
          fullName: 'Nguyễn Minh Tâm',
          dateOfBirth: '1992-04-18',
          gender: 'Male',
          phoneNumber: '0901234567',
          address: 'Hà Nội',
          relationship: 'Self',
          verificationStatus: 'Rejected',
          rejectionReason: 'Ảnh mờ không khớp thông tin',
          isActive: true,
        },
      ],
    }));
    renderWithProviders(<TodayJourneyPage />, ['/today-journey'], '/today-journey');
    expect(await screen.findByText(/Hồ sơ chính chủ đã bị từ chối xác minh/i)).toBeInTheDocument();
    expect(screen.getByText(/Ảnh mờ không khớp thông tin/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Đi tới trang xác minh/i })).toHaveAttribute(
      'href',
      '/profiles/prof-self/verification',
    );

    // Không có hồ sơ Self
    patientApiMock.override('GET', '/api/patient/profiles', () => ({
      data: [
        {
          patientId: 'prof-mom',
          fullName: 'Lê Thị Hoa',
          dateOfBirth: '1965-08-12',
          gender: 'Female',
          phoneNumber: '0902345678',
          address: 'Hà Nội',
          relationship: 'Parent',
          verificationStatus: 'Verified',
          isActive: true,
        },
      ],
    }));
    renderWithProviders(<TodayJourneyPage />, ['/today-journey'], '/today-journey');
    expect(await screen.findByText(/Chưa có hồ sơ chính chủ hợp lệ/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Tạo hồ sơ chính chủ/i })).toHaveAttribute('href', '/profiles/new');

    // Self Verified nhưng vẫn 404 (ví dụ nhiều hồ sơ Self hoặc liên kết đổi) -> không nói "chưa ghi nhận lượt khám"
    patientApiMock.override('GET', '/api/clinical/patient/today-journey', () => ({
      status: 404,
      data: { code: 'NotFound', title: 'Không tìm thấy hồ sơ.' },
    }));
    patientApiMock.override('GET', '/api/patient/profiles', () => ({
      data: [
        {
          patientId: 'prof-self-1',
          fullName: 'Nguyễn Minh Tâm',
          dateOfBirth: '1992-04-18',
          gender: 'Male',
          phoneNumber: '0901234567',
          address: 'Hà Nội',
          relationship: 'Self',
          verificationStatus: 'Verified',
          isActive: true,
        },
        {
          patientId: 'prof-self-2',
          fullName: 'Nguyễn Minh Tâm',
          dateOfBirth: '1992-04-18',
          gender: 'Male',
          phoneNumber: '0901234567',
          address: 'Hà Nội',
          relationship: 'Self',
          verificationStatus: 'Verified',
          isActive: true,
        },
      ],
    }));
    renderWithProviders(<TodayJourneyPage />, ['/today-journey'], '/today-journey');
    expect(
      await screen.findByText(/Không xác định được hồ sơ chính chủ để hiển thị hành trình\. Vui lòng liên hệ quầy tiếp nhận\./i),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Tải lại/i })).toBeInTheDocument();

    // Backend trả PROFILE_PENDING_VERIFICATION: không gọi /api/patient/profiles
    let profileCalls = 0;
    patientApiMock.override('GET', '/api/patient/profiles', () => {
      profileCalls += 1;
      return { data: [] };
    });
    patientApiMock.override('GET', '/api/clinical/patient/today-journey', () => ({
      status: 403,
      data: { code: 'PROFILE_PENDING_VERIFICATION', title: 'Chưa xác minh' },
    }));
    renderWithProviders(<TodayJourneyPage />, ['/today-journey'], '/today-journey');
    expect(await screen.findByText(/Hồ sơ của bạn chưa được xác minh/i)).toBeInTheDocument();
    expect(profileCalls).toBe(0);

    // 500 giữ ErrorState có nút Thử lại
    patientApiMock.override('GET', '/api/clinical/patient/today-journey', () => ({
      status: 500,
      data: { code: 'INTERNAL_ERROR', detail: 'Lỗi máy chủ tạm thời' },
    }));
    renderWithProviders(<TodayJourneyPage />, ['/today-journey'], '/today-journey');
    expect(await screen.findByRole('button', { name: /Thử lại/i })).toBeInTheDocument();
  });

  it('UI-005: TodayJourneyPage renders "Chờ kết quả cận lâm sàng" for Deferred return step and keeps "Hoãn lượt" for Deferred CLS step', async () => {
    patientApiMock.override('GET', '/api/clinical/patient/today-journey', () => ({
      data: {
        patientProfileId: 'prof-self',
        patientName: 'Nguyễn Minh Tâm',
        serviceDate: '2026-12-07',
        unpaidClsCount: 0,
        steps: [
          {
            id: 'st-cls',
            title: 'Nội soi dạ dày',
            location: 'Phòng Nội soi 01',
            status: 'Deferred',
          },
          {
            id: 'st-ret',
            title: 'Quay lại bác sĩ',
            location: 'Phòng khám P201',
            status: 'Deferred',
            displayNumber: 'PK01-R001',
          },
        ],
      },
    }));

    renderWithProviders(<TodayJourneyPage />, ['/today-journey'], '/today-journey');
    expect(await screen.findByText('Chờ kết quả cận lâm sàng')).toBeInTheDocument();
    expect(
      screen.getByText('Khi đủ kết quả, hệ thống tự xếp bạn vào hàng chờ gặp lại bác sĩ.'),
    ).toBeInTheDocument();
    expect(screen.getAllByText('Hoãn lượt')).toHaveLength(1);
  });

  it('UI-005: TodayJourneyPage renders server detail once without duplicating fallback waiting text', async () => {
    patientApiMock.override('GET', '/api/clinical/patient/today-journey', () => ({
      data: {
        patientProfileId: 'prof-self',
        patientName: 'Nguyễn Minh Tâm',
        serviceDate: '2026-12-07',
        unpaidClsCount: 0,
        steps: [
          {
            id: 'st-cls',
            title: 'Nội soi dạ dày',
            location: 'Phòng Nội soi 01',
            status: 'Completed',
            resultStatus: 'Draft',
            detail: 'Đã thực hiện, đang chờ trả kết quả.',
          },
          {
            id: 'st-ret',
            title: 'Quay lại bác sĩ',
            location: 'Phòng khám P201',
            status: 'Deferred',
            resultStatus: null,
            displayNumber: 'PK01-R001',
            detail: 'Đang chờ kết quả: Nội soi dạ dày. Khi đủ kết quả, hệ thống tự xếp bạn vào hàng chờ gặp lại bác sĩ.',
          },
        ],
      },
    }));

    renderWithProviders(<TodayJourneyPage />, ['/today-journey'], '/today-journey');
    expect(await screen.findByText('Đã thực hiện, đang chờ trả kết quả.')).toBeInTheDocument();
    expect(screen.getByText('Chờ kết quả cận lâm sàng')).toBeInTheDocument();
    expect(screen.getAllByText(/Khi đủ kết quả/i)).toHaveLength(1);
  });

  it('UI-007: TodayJourneyPage handles FIX-040 real responses and FIX-041 empty steps / past Cancelled ticket cleanly', async () => {
    // 1. FIX-040: 404 SelfProfileNotFound -> fallback ngay cả khi /profiles lỗi hoặc không có Self
    patientApiMock.override('GET', '/api/clinical/patient/today-journey', () => ({
      status: 404,
      data: {
        code: 'SelfProfileNotFound',
        detail: 'Tài khoản chưa có hồ sơ chính chủ. Vui lòng tạo hồ sơ hoặc liên hệ quầy tiếp nhận.',
      },
    }));
    patientApiMock.override('GET', '/api/patient/profiles', () => ({ data: [] }));
    renderWithProviders(<TodayJourneyPage />, ['/today-journey'], '/today-journey');
    expect(await screen.findByText(/Chưa có hồ sơ chính chủ hợp lệ/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Tạo hồ sơ chính chủ/i })).toHaveAttribute('href', '/profiles/new');

    // 2. FIX-040: 404 SelfProfileRejected
    patientApiMock.override('GET', '/api/clinical/patient/today-journey', () => ({
      status: 404,
      data: {
        code: 'SelfProfileRejected',
        detail: 'Hồ sơ chính chủ đã bị từ chối xác minh. Vui lòng liên hệ quầy tiếp nhận.',
      },
    }));
    patientApiMock.override('GET', '/api/patient/profiles', () => ({
      data: [
        {
          patientId: 'prof-self',
          fullName: 'Nguyễn Minh Tâm',
          dateOfBirth: '1992-04-18',
          gender: 'Male',
          phoneNumber: '0901234567',
          address: 'Hà Nội',
          relationship: 'Self',
          verificationStatus: 'Rejected',
          isActive: true,
        },
      ],
    }));
    renderWithProviders(<TodayJourneyPage />, ['/today-journey'], '/today-journey');
    expect(await screen.findByText(/Hồ sơ chính chủ đã bị từ chối xác minh/i)).toBeInTheDocument();

    // 3. FIX-041: 200 với steps rỗng sau khi job cuối ngày đóng lượt cũ -> không hiện như lỗi
    patientApiMock.override('GET', '/api/clinical/patient/today-journey', () => ({
      data: {
        patientProfileId: 'prof-self',
        patientName: 'Nguyễn Minh Tâm',
        serviceDate: '2026-12-08',
        unpaidClsCount: 0,
        steps: [],
      },
    }));
    renderWithProviders(<TodayJourneyPage />, ['/today-journey'], '/today-journey');
    expect(await screen.findByText(/Hôm nay bạn chưa có chặng khám nào đang mở/i)).toBeInTheDocument();
    expect(screen.queryByText(/Đã có sự cố xảy ra/i)).not.toBeInTheDocument();

    // 4. FIX-041: step Cancelled từ ngày khám cũ -> hiện "Vé đã hủy do quá ngày khám"
    patientApiMock.override('GET', '/api/clinical/patient/today-journey', () => ({
      data: {
        patientProfileId: 'prof-self',
        patientName: 'Nguyễn Minh Tâm',
        serviceDate: '2026-12-01',
        unpaidClsCount: 0,
        steps: [
          {
            id: 'st-old',
            title: 'Khám ban đầu',
            location: 'Phòng khám PK01',
            status: 'Cancelled',
            displayNumber: 'PK01-004',
          },
        ],
      },
    }));
    renderWithProviders(<TodayJourneyPage />, ['/today-journey'], '/today-journey');
    expect(await screen.findByText('Vé đã hủy do quá ngày khám')).toBeInTheDocument();
  });

  it('UI-007: EncounterHistoryPage and EncounterDetailPage render Abandoned encounter cleanly', async () => {
    patientApiMock.override('GET', '/api/documents/patient/encounters', () => ({
      data: {
        items: [
          {
            id: 'enc-abandoned-1',
            encounterCode: 'PK-ABAN01',
            serviceDate: '2026-12-01T02:00:00Z',
            patientProfileId: 'prof-self',
            patientName: 'Nguyễn Minh Tâm',
            doctorName: 'GS. BS Nguyễn Văn Giáo Sư',
            specialtyName: 'Tiêu hóa',
            status: 'Abandoned',
            isPublished: false,
            primaryDiagnosis: null,
            hasClsResults: false,
            hasPrescription: false,
          },
        ],
        hasMore: false,
      },
    }));

    renderWithProviders(<EncounterHistoryPage />, ['/records'], '/records');
    expect(await screen.findByText('Lượt khám đã kết thúc do bỏ dở')).toBeInTheDocument();
    expect(screen.getByText('Lượt khám đã kết thúc do bỏ dở cuối ngày')).toBeInTheDocument();
    expect(screen.queryByText(/Đang chờ bác sĩ kết luận/i)).not.toBeInTheDocument();

    patientApiMock.override('GET', '/api/documents/patient/encounters/:id', () => ({
      data: {
        id: 'enc-abandoned-1',
        encounterCode: 'PK-ABAN01',
        serviceDate: '2026-12-01T02:00:00Z',
        patientName: 'Nguyễn Minh Tâm',
        doctorName: 'GS. BS Nguyễn Văn Giáo Sư',
        specialtyName: 'Tiêu hóa',
        status: 'Abandoned',
        isPublished: false,
        version: 1,
        hasPrescription: false,
        clsResults: [],
      },
    }));

    renderWithProviders(<EncounterDetailPage />, ['/records/enc-abandoned-1'], '/records/:encounterId');
    expect(
      await screen.findByText(/Lượt khám này đã được hệ thống tự động đóng vào cuối ngày khám/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Hồ sơ đang trong quá trình khám và hoàn thiện/i)).not.toBeInTheDocument();
  });

  it('UI-015: trạng thái lượt khám đúng tên .NET trả về; trang chi tiết có nhãn dù API không trả status', async () => {
    const row = { serviceDate: '2026-12-29T02:00:00Z', doctorName: 'BS A', specialtyName: 'Da liễu', isPublished: false, hasPrescription: false };
    patientApiMock.override('GET', '/api/documents/patient/encounters', () => ({
      data: {
        items: [
          { ...row, id: 'e1', encounterCode: 'PK-1', status: 'WaitingCLS' },
          { ...row, id: 'e2', encounterCode: 'PK-2', status: 'ReturningDoctor' },
        ],
        hasMore: false,
      },
    }));
    renderWithProviders(<EncounterHistoryPage />, ['/records'], '/records');
    expect(await screen.findByText('Chờ kết quả xét nghiệm / CĐHA')).toBeInTheDocument();
    expect(screen.getByText('Đang quay lại gặp bác sĩ')).toBeInTheDocument();

    patientApiMock.override('GET', '/api/documents/patient/encounters/:id', () => ({
      data: { ...row, id: 'e3', encounterCode: 'PK-3', isPublished: true, version: 1, diagnoses: [], clsResults: [] },
    }));
    renderWithProviders(<EncounterDetailPage />, ['/records/e3'], '/records/:encounterId');
    expect(await screen.findByText('Đã phát hành')).toBeInTheDocument();
  });

  it('UI-007: MyAppointmentsPage and AppointmentTicketPage keep general Cancelled wording for past dates and explain past CheckedIn', async () => {
    patientApiMock.override('GET', '/api/scheduling/patient/appointments', () => ({
      data: {
        page: 1,
        pageSize: 20,
        hasMore: false,
        items: [
          {
            appointmentId: 'apt-old-cancel',
            appointmentNumber: 'SH-261201-001',
            status: 'Cancelled',
            patientId: 'prof-self',
            doctorId: 'doc-1',
            doctorName: 'BS.CKI Trần Quốc Khánh',
            serviceDate: '2026-12-01',
            assignedRoomId: 'room-1',
            appliedConsultationFee: 150000,
            currency: 'VND',
            confirmedAtUtc: '2026-12-01T01:00:00Z',
            checkInDeadlineUtc: null,
            cancelledAtUtc: '2026-12-01T03:00:00Z',
          },
          {
            appointmentId: 'apt-old-checkin',
            appointmentNumber: 'SH-261201-002',
            status: 'CheckedIn',
            patientId: 'prof-self',
            doctorId: 'doc-1',
            doctorName: 'BS.CKI Trần Quốc Khánh',
            serviceDate: '2026-12-01',
            assignedRoomId: 'room-1',
            appliedConsultationFee: 150000,
            currency: 'VND',
            confirmedAtUtc: '2026-12-01T01:00:00Z',
            checkInDeadlineUtc: null,
            cancelledAtUtc: null,
          },
        ],
      },
    }));

    renderWithProviders(<MyAppointmentsPage />, ['/appointments'], '/appointments');
    expect(await screen.findByText('SH-261201-001')).toBeInTheDocument();
    expect(screen.queryByText('Vé đã hủy do quá ngày khám')).not.toBeInTheDocument();
    expect(screen.getByText(/Lượt khám ngày trước đã qua giờ phục vụ/i)).toBeInTheDocument();

    cleanup();
    patientApiMock.override('GET', '/api/scheduling/patient/appointments/:id', () => ({
      data: {
        appointmentId: 'apt-old-cancel',
        appointmentNumber: 'SH-261201-001',
        status: 'Cancelled',
        patientId: 'prof-self',
        doctorId: 'doc-1',
        doctorName: 'BS.CKI Trần Quốc Khánh',
        serviceDate: '2026-12-01',
        assignedRoomId: 'room-1',
        appliedConsultationFee: 150000,
        currency: 'VND',
        confirmedAtUtc: '2026-12-01T01:00:00Z',
        checkInDeadlineUtc: null,
        cancelledAtUtc: '2026-12-01T03:00:00Z',
      },
    }));

    renderWithProviders(<AppointmentTicketPage />, ['/appointments/apt-old-cancel/ticket'], '/appointments/:id/ticket');
    expect(await screen.findByText('Vé khám đã được hủy')).toBeInTheDocument();
    expect(screen.queryByText('Vé đã hủy do quá ngày khám')).not.toBeInTheDocument();
    expect(screen.queryByText(/Chưa cấp số thứ tự/i)).not.toBeInTheDocument();
  });
});
