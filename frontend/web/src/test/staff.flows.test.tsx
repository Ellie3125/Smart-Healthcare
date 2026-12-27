import React from 'react';
import { describe, expect, it, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { staffApiMock } from './staffTestFixtures';
import { ToastProvider } from '../shared/ui';
import { SessionReplacedPage } from '../pages/common/SessionReplacedPage';
import { NurseQueuePage } from '../pages/nurse/NurseQueuePage';
import { DoctorDayQuotasPage } from '../pages/admin/DoctorDayQuotasPage';
import { PaymentReconcilePage } from '../pages/admin/PaymentReconcilePage';
import { AuditLogsPage } from '../pages/admin/AuditLogsPage';
import { ReceptionCheckInPage } from '../pages/reception/ReceptionCheckInPage';
import { ReceptionPage } from '../pages/reception/ReceptionPage';
import { ReceptionCashierPage } from '../pages/reception/ReceptionCashierPage';
import { ReceptionCancelPage } from '../pages/reception/ReceptionCancelPage';
import { ReceptionShiftReconcilePage } from '../pages/reception/ReceptionShiftReconcilePage';
import { NursePage } from '../pages/nurse/NursePage';
import { DoctorPage } from '../pages/doctor/DoctorPage';
import { DoctorRecordsPage } from '../pages/doctor/DoctorRecordsPage';
import { RoomResultUploadPage } from '../pages/room/RoomResultUploadPage';
import { RoomResultsPage } from '../pages/room/RoomResultsPage';
import { ROLE_MENUS } from '../layouts/menus';
import { clinicalStaffApi } from '../api/clinicalStaffApi';

// Không còn backend giả: các màn gọi API được kiểm bằng chạy thật với Backend + seed.
function renderStaff(ui: React.ReactElement, initialEntries: string[] = ['/']) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter initialEntries={initialEntries}>
          <Routes>
            <Route path="*" element={ui} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe('Staff Web', () => {
  beforeEach(() => {
    staffApiMock.reset();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('S04b: clears local token and informs user when RoomAccount session is replaced', () => {
    sessionStorage.setItem('token', 'old-room-token');
    sessionStorage.setItem('user', '{"role":"RoomAccount"}');
    renderStaff(<SessionReplacedPage />);
    expect(screen.getByText(/Phiên phòng máy đã bị thay thế/i)).toBeInTheDocument();
    expect(sessionStorage.getItem('token')).toBeNull();
    expect(sessionStorage.getItem('user')).toBeNull();
    expect(localStorage.getItem('token')).toBeNull();
  });

  it('AD06, AD13, AD15: quotas, querydr reconcile without mark-paid button, and AuditLog PII masking keeping last 3 chars', async () => {
    renderStaff(<DoctorDayQuotasPage />);
    expect(await screen.findByText(/BS\.CKI Trần Quốc Khánh/i)).toBeInTheDocument();

    renderStaff(<PaymentReconcilePage />);
    expect(await screen.findByText(/VNP-20261111-8891/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Đánh dấu đã trả/i })).not.toBeInTheDocument();

    renderStaff(<AuditLogsPage />);
    expect((await screen.findAllByText(/CCCD: \*{9}789/)).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/SĐT: \*{7}321/).length).toBeGreaterThan(0);
  });

  it('RC03: check-in ID gate & deadline block', async () => {
    renderStaff(<ReceptionCheckInPage />);
    expect(await screen.findByText(/Quá hạn CheckInDeadline/i)).toBeInTheDocument();
    const checkInBtn = screen.getByRole('button', { name: /Xác nhận Check-in/i });
    expect(checkInBtn).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox'));
    expect(checkInBtn).toBeEnabled();
  });

  it('RC04: cashier uses read-only fixed amounts with no editable number inputs', async () => {
    const { container } = renderStaff(<ReceptionCashierPage />);
    await screen.findByText(/CLS-BATCH-09/i);
    expect(container.querySelector('input[type="number"]')).toBeNull();
  });

  it('RC07: requires reason when cancelling CheckedIn appointment', async () => {
    renderStaff(<ReceptionCancelPage />);
    await screen.findByText(/SH-261111-001/i);
    const cancelBtns = screen.getAllByRole('button', { name: /^Hủy lịch$/i });
    fireEvent.click(cancelBtns[0]); // SH-261111-001 is CheckedIn
    expect(await screen.findByText(/Bệnh nhân ĐÃ CHECK-IN/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Xác nhận hủy/i })).toBeDisabled();
  });

  it('RC09: detects cash shift difference and disables close button without reconciliation note', async () => {
    renderStaff(<ReceptionShiftReconcilePage />);
    const actualInput = await screen.findByLabelText(/Tiền mặt thực đếm/i);
    fireEvent.change(actualInput, { target: { value: '1200000' } });
    expect(screen.getByText(/Phát hiện chênh lệch tiền mặt/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Xác nhận chốt ca/i })).toBeDisabled();
  });

  it('NU02: prompts confirmation on empty fields, shows threshold warning, and shows 409 dialog on conflict', async () => {
    renderStaff(<NursePage />, ['/nurse?encounterId=enc-nurse-2']);
    const finishBtn = await screen.findByRole('button', { name: /Hoàn tất & Lưu sinh hiệu/i });
    const spo2Input = screen.getByLabelText(/SpO2/i);
    fireEvent.change(spo2Input, { target: { value: '89' } });
    expect(await screen.findByText(/SpO2 thấp/i)).toBeInTheDocument();

    fireEvent.click(finishBtn);
    expect(await screen.findByText(/Vẫn còn chỉ số sinh hiệu để trống/i)).toBeInTheDocument();

    staffApiMock.override('POST', '/api/clinical/staff/nurse/encounters/:encounterId/vitals', () => ({
      status: 409,
      data: { code: 'VERSION_CONFLICT', currentVersion: 5, detail: 'Xung đột' },
    }));
    fireEvent.click(screen.getByRole('button', { name: /^Xác nhận$/i }));
    expect(await screen.findByText(/Xung đột phiên bản dữ liệu \(409\)/i)).toBeInTheDocument();
  });

  it('NU01: lists the nurse room queue read-only without calling numbers', async () => {
    renderStaff(<NurseQueuePage />);
    expect(await screen.findByText(/^\d+ bệnh nhân trong hàng chờ$/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Gọi người tiếp theo/i })).not.toBeInTheDocument();
    expect((await screen.findAllByRole('button', { name: /Đo sinh hiệu/i })).length).toBeGreaterThan(0);
  });

  it('DR01, DR06, DR07, DR10: single Call Next button without queue cards, no drug stock UI, 409 conflict dialog', async () => {
    renderStaff(<DoctorPage />);
    expect(await screen.findByText(/Ca đang xử lý:/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Gọi bệnh nhân tiếp theo/i })).toBeDisabled();
    expect(screen.queryByText(/Hàng đợi Khám đầu/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Hàng đợi Quay lại sau CLS/i)).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Gọi bệnh nhân tiếp theo/i })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /Mua thuốc/i })).not.toBeInTheDocument();

    staffApiMock.override('PUT', '/api/clinical/staff/doctor/encounters/:encounterId/draft', () => ({
      status: 409,
      data: { code: 'VERSION_CONFLICT', currentVersion: 9, detail: 'Đã sửa nơi khác' },
    }));
    const saveBtn = screen.getByRole('button', { name: /Lưu nháp/i });
    await waitFor(() => expect(saveBtn).toBeEnabled());
    fireEvent.click(saveBtn);
    expect(await screen.findByText(/Xung đột phiên bản dữ liệu \(409\)/i)).toBeInTheDocument();
  });

  it('UI-001: empty queue enables Call Next, shows 15-min notice on 204/QUEUE_EMPTY, updates on QueueUpdated, re-enables after finish', async () => {
    let items: unknown[] = [];
    staffApiMock.override('GET', '/api/scheduling/staff/rooms/:roomId/queue', () => ({ data: { items } }));
    staffApiMock.override('POST', '/api/scheduling/staff/rooms/:roomId/call-next', () => ({ status: 204, data: '' }));
    staffApiMock.override('POST', '/api/scheduling/staff/tickets/:ticketId/finish', () => {
      items = [];
      return { status: 200, data: { queueTicketId: 'qt-auto-1', ticketNumber: 't-auto-1' } };
    });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ToastProvider>
          <MemoryRouter>
            <DoctorPage />
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>,
    );

    const callBtn = await screen.findByRole('button', { name: /Gọi bệnh nhân tiếp theo/i });
    expect(callBtn).toBeEnabled();
    fireEvent.click(callBtn);

    expect(
      (await screen.findAllByText('Chưa có bệnh nhân chờ. Hệ thống sẽ tự gọi người đầu tiên vào hàng trong 15 phút.')).length,
    ).toBeGreaterThan(0);

    // Giả lập Worker phát QueueUpdated -> StaffLayout làm mới ['staff']
    items = [
      {
        queueTicketId: 'qt-auto-1',
        ticketNumber: 't-auto-1',
        displayNumber: 'PK01-009',
        sequenceNumber: 9,
        ticketType: 'InitialConsultation',
        queueStatus: 'InProgress',
        calledAtUtc: '2026-12-07T00:00:00Z',
        encounterId: 'enc-doc-1',
        serviceOrderItemId: null,
        patientName: 'Phạm Hoàng Quân',
      },
    ];
    await client.invalidateQueries({ queryKey: ['staff'] });

    expect(await screen.findByText(/Ca đang xử lý: PK01-009 — Phạm Hoàng Quân/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Gọi bệnh nhân tiếp theo/i })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: /Xong lượt tại phòng/i }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Gọi bệnh nhân tiếp theo/i })).toBeEnabled());
  });

  it('DR02: saves the draft in the backend shape and keeps the loaded record fields', async () => {
    let sent: Record<string, unknown> | undefined;
    staffApiMock.override('PUT', '/api/clinical/staff/doctor/encounters/:encounterId/draft', (_url, body) => {
      sent = typeof body === 'string' ? JSON.parse(body) : (body as Record<string, unknown>);
      return { status: 200, data: {} };
    });
    renderStaff(<DoctorPage />);
    const saveBtn = screen.getByRole('button', { name: /Lưu nháp/i });
    await waitFor(() => expect(saveBtn).toBeEnabled());
    fireEvent.click(saveBtn);
    await waitFor(() => expect(sent).toBeDefined());
    expect(sent).toMatchObject({
      version: 'AAAAAAAAB9E=',
      symptoms: 'Đau đầu nhẹ vùng chẩm, hồi hộp buổi sáng.',
      clinicalExaminationNotes: 'Nhịp tim đều, không tiếng thổi bệnh lý.',
    });
    expect(sent).toHaveProperty('chiefComplaint');
    expect((sent!.diagnoses as { icd10Code: string; diagnosisType: string }[])[0]).toMatchObject({ diagnosisType: 'Initial' });
    expect(sent).not.toHaveProperty('prescriptionItems');
  });

  it('CL04: locks viewing after CLS result is Published', async () => {
    staffApiMock.override('GET', '/api/clinical/staff/room/results/:id', () => ({
      status: 200,
      data: {
        orderItemId: 'cls-ord-1',
        ticketNumber: 'CLS-021',
        patientName: 'Nguyễn Minh Tâm',
        serviceCode: 'XN-CTM',
        serviceName: 'Tổng phân tích tế bào máu',
        resultStatus: 'Published',
        summaryText: '',
        technicalConclusion: '',
        readingDoctorName: 'BS.CKII Đỗ Văn Hùng',
        availableShiftDoctors: ['BS.CKII Đỗ Văn Hùng'],
        version: 3,
        draftFiles: [],
      },
    }));
    renderStaff(<RoomResultUploadPage />, ['/room/upload?orderItemId=cls-ord-1']);
    await waitFor(() => {
      expect(screen.getByText(/Kết quả đã phát hành — Đã khóa xem tại phòng thực hiện/i)).toBeInTheDocument();
    });
  });

  it('DOC-W3: ResultFileUploader shows the ticket to match, allows file selection and lists draft files', async () => {
    staffApiMock.override('GET', '/api/clinical/staff/room/results/:id', () => ({
      status: 200,
      data: {
        resultId: 'res-1',
        orderItemId: 'cls-ord-draft',
        queueTicketId: 'qt-sa-1',
        resultStatus: 'Draft',
        summaryText: '',
        technicalConclusion: '',
        version: 'AAAAAAAAB9E=',
        readingDoctorId: 'doc-1',
        readingDoctors: [{ doctorId: 'doc-1', fullName: 'BS.CKI Trần Quốc Khánh' }],
      },
    }));
    staffApiMock.override('GET', '/api/documents/staff/room/results/:id/files', () => ({
      status: 200,
      data: [
        {
          id: 'file-sa-1',
          clsResultId: 'cls-ord-draft',
          queueTicketId: 'cls-ord-draft',
          encounterId: 'enc-1',
          patientId: 'p-1',
          fileName: 'SieuAm-OB-TranThiMai.png',
          contentType: 'image/png',
          sizeBytes: 1048576,
          sha256Hash: 'a1b2c3d4e5f6',
          attachmentVersion: 1,
          uploadStatus: 'Uploaded',
          isPublished: false,
          uploadedAtUtc: '2026-11-16T10:00:00Z',
        },
      ],
    }));

    renderStaff(<RoomResultUploadPage />, ['/room/upload?orderItemId=cls-ord-draft']);
    expect(await screen.findByText(/Mã vé: CLS-088/i)).toBeInTheDocument();
    expect(await screen.findByText(/SieuAm-OB-TranThiMai\.png/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Chọn tệp từ máy/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Xóa/i })).toBeInTheDocument();
  });

  it('CL-MENU: RoomAccount menu has "Danh sách kết quả đã chẩn đoán" and not "Nhập & Upload kết quả"', () => {
    const titles = ROLE_MENUS.RoomAccount.map((m) => m.title);
    expect(titles).toContain('Danh sách kết quả đã chẩn đoán');
    expect(titles).not.toContain('Nhập & Upload kết quả');
  });

  it('CL-RESULTS: RoomResultsPage renders diagnosed results list', async () => {
    renderStaff(<RoomResultsPage />, ['/room/results']);
    expect(await screen.findByText('Danh sách kết quả đã chẩn đoán')).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Tìm theo mã vé, tên bệnh nhân/i)).toBeInTheDocument();
  });

  it('CL-DIRECT-PUBLISH: allows publishing directly without clicking save draft', async () => {
    staffApiMock.override('GET', '/api/clinical/staff/room/results/:id', () => ({
      status: 200,
      data: {
        resultId: 'res-1',
        orderItemId: 'cls-ord-direct-pub',
        queueTicketId: 'qt-sa-1',
        resultStatus: 'Draft',
        summaryText: '',
        technicalConclusion: '',
        version: 'AAAAAAAAB9E=',
        readingDoctorId: 'doc-1',
        readingDoctors: [{ doctorId: 'doc-1', fullName: 'BS.CKI Trần Quốc Khánh' }],
        draftFiles: [],
      },
    }));

    renderStaff(<RoomResultUploadPage />, ['/room/upload?orderItemId=cls-ord-direct-pub']);
    expect(await screen.findByRole('button', { name: /Xuất bản kết quả ngay/i })).toBeDisabled();

    // Nhập mô tả kết quả
    fireEvent.change(screen.getByLabelText(/Mô tả chi tiết kết quả/i), { target: { value: 'Gan đồng nhất, không có khối u' } });
    const publishBtn = screen.getByRole('button', { name: /Xuất bản kết quả ngay/i });
    expect(publishBtn).toBeEnabled();

    // Nhấn xuất bản trực tiếp mà không cần bấm lưu nháp trước
    fireEvent.click(publishBtn);
    expect(await screen.findByText('Xác nhận xuất bản kết quả CLS')).toBeInTheDocument();
  });

  it('UI-002: DoctorPage shows Bắt đầu khám and Chỉ định & KQ CLS after Call Next, allows CLS order and resets cleanly on finish', async () => {
    let status: 'Waiting' | 'Called' | 'InProgress' | 'Finished' = 'Waiting';
    let orderedCls: unknown[] = [];

    staffApiMock.override('GET', '/api/scheduling/staff/rooms/:roomId/queue', () => ({
      data: {
        hasMore: false,
        items:
          status === 'Finished'
            ? []
            : [
                {
                  queueTicketId: 'qt-ui2-1',
                  ticketNumber: 't-ui2-1',
                  displayNumber: 'PK01-012',
                  sequenceNumber: 12,
                  ticketType: 'InitialConsultation',
                  queueStatus: status,
                  calledAtUtc: status === 'Waiting' ? null : '2026-12-07T01:00:00Z',
                  encounterId: 'enc-doc-1',
                  serviceOrderItemId: null,
                  patientName: 'Lê Minh Tuấn',
                },
              ],
      },
    }));
    staffApiMock.override('POST', '/api/scheduling/staff/rooms/:roomId/call-next', () => {
      if (status === 'Waiting') {
        status = 'Called';
        return {
          status: 200,
          data: { queueTicketId: 'qt-ui2-1', ticketNumber: 't-ui2-1', displayNumber: 'PK01-012' },
        };
      }
      return { status: 204, data: '' };
    });
    staffApiMock.override('POST', '/api/scheduling/staff/tickets/:ticketId/start', () => {
      status = 'InProgress';
      return { status: 200, data: { queueTicketId: 'qt-ui2-1', ticketNumber: 't-ui2-1' } };
    });
    staffApiMock.override('POST', '/api/scheduling/staff/tickets/:ticketId/finish', () => {
      status = 'Finished';
      return { status: 200, data: { queueTicketId: 'qt-ui2-1', ticketNumber: 't-ui2-1' } };
    });
    staffApiMock.override('GET', '/api/scheduling/staff/medical-services', () => ({
      data: {
        items: [
          {
            id: 'svc-cls-1',
            serviceCode: 'XN-CTM',
            serviceName: 'Tổng phân tích tế bào máu',
            serviceCategory: 'Laboratory',
            defaultRoomId: 'room-003',
            isActive: true,
            rooms: [{ roomId: 'room-003', isActive: true }],
          },
        ],
        page: 1,
        pageSize: 100,
      },
    }));
    staffApiMock.override('GET', '/api/clinical/staff/doctor/encounters/:encounterId/service-orders', () => ({
      data: orderedCls,
    }));
    staffApiMock.override('POST', '/api/clinical/staff/doctor/encounters/:encounterId/service-orders', () => {
      orderedCls = [
        {
          items: [
            {
              id: 'soi-1',
              serviceNameSnapshot: 'Tổng phân tích tế bào máu',
              itemStatus: 'Ordered',
              result: null,
            },
          ],
        },
      ];
      return { status: 201, data: {} };
    });

    renderStaff(<DoctorPage />);
    const callBtn = await screen.findByRole('button', { name: /Gọi bệnh nhân tiếp theo/i });
    expect(callBtn).toBeEnabled();
    expect(screen.queryByText(/Hàng đợi Khám đầu/i)).not.toBeInTheDocument();

    fireEvent.click(callBtn);
    expect(await screen.findByText(/Ca đang xử lý: PK01-012 — Lê Minh Tuấn/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Bắt đầu khám/i })).toBeInTheDocument();

    const clsTab = screen.getByRole('tab', { name: /Chỉ định & KQ CLS/i });
    expect(clsTab).toBeInTheDocument();
    fireEvent.click(clsTab);
    const checkbox = (await screen.findAllByRole('checkbox'))[0];
    fireEvent.click(checkbox);
    fireEvent.click(screen.getByRole('button', { name: /Tạo chỉ định CLS \(1\)/i }));
    expect(await screen.findByText(/Tổng phân tích tế bào máu/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Bắt đầu khám/i }));
    const finishBtn = screen.getByRole('button', { name: /Xong lượt tại phòng/i });
    await waitFor(() => expect(finishBtn).toBeEnabled());
    fireEvent.click(finishBtn);

    expect(await screen.findByText('Chưa có bệnh nhân')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Bắt đầu khám/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Xong lượt tại phòng/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Lưu nháp/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Phát hành hồ sơ/i })).toBeDisabled();
    expect(screen.getByLabelText(/Triệu chứng cơ năng/i)).toBeDisabled();
    expect(screen.getByRole('tab', { name: /Khám & ICD-10/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Chỉ định & KQ CLS/i })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: /Gọi bệnh nhân tiếp theo/i })).toBeEnabled());

    // Bấm gọi lại khi hàng trống vẫn giữ thông báo 15 phút và giữ nguyên bố cục hai cột cố định
    fireEvent.click(screen.getByRole('button', { name: /Gọi bệnh nhân tiếp theo/i }));
    expect(
      (await screen.findAllByText('Chưa có bệnh nhân chờ. Hệ thống sẽ tự gọi người đầu tiên vào hàng trong 15 phút.')).length,
    ).toBeGreaterThan(0);
    expect(screen.getByText('Chưa có bệnh nhân')).toBeInTheDocument();
  });

  it('UI-003: renders fixed two-column layout with disabled encounter controls when room is empty', async () => {
    staffApiMock.override('GET', '/api/scheduling/staff/rooms/:roomId/queue', () => ({
      data: { hasMore: false, items: [] },
    }));
    renderStaff(<DoctorPage />);
    expect(await screen.findByText('Chưa có bệnh nhân')).toBeInTheDocument();
    expect(screen.getByText('Điều phối phòng khám')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Gọi bệnh nhân tiếp theo/i })).toBeEnabled();
    expect(screen.getByRole('button', { name: /Bắt đầu khám/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Xong lượt tại phòng/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Lưu nháp/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Phát hành hồ sơ/i })).toBeDisabled();
    expect(screen.getByLabelText(/Triệu chứng cơ năng/i)).toBeDisabled();
    expect(screen.getByRole('tab', { name: /Khám & ICD-10/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Chỉ định & KQ CLS/i })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Kê đơn thuốc/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Đơn thuốc/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Lịch sử bổ sung/i })).not.toBeInTheDocument();
  });

  it('UI-004: callNextDoctorPatient does not fall back to another Called/InProgress ticket when queueTicketId is missing', async () => {
    staffApiMock.override('POST', '/api/scheduling/staff/rooms/:roomId/call-next', () => ({
      status: 200,
      data: {
        queueTicketId: 'qt-missing',
        ticketNumber: 'PK01-099',
        displayNumber: 'PK01-099',
      },
    }));
    staffApiMock.override('GET', '/api/scheduling/staff/rooms/:roomId/queue', () => ({
      status: 200,
      data: {
        items: [
          {
            queueTicketId: 'qt-other-room-or-patient',
            ticketNumber: 'PK01-001',
            displayNumber: 'PK01-001',
            sequenceNumber: 1,
            ticketType: 'InitialConsultation',
            queueStatus: 'InProgress',
            calledAtUtc: '2026-12-07T00:00:00Z',
            encounterId: 'enc-other-patient',
            serviceOrderItemId: null,
            patientName: 'Bệnh nhân khác',
          },
        ],
      },
    }));

    const result = await clinicalStaffApi.callNextDoctorPatient('Initial');
    expect(result).toEqual({ encounterId: '', ticketNumber: 'PK01-099' });
  });

  it('UI-005: ReceptionPage check-in shows ActiveEncounterExists and InvalidAppointmentState server detail clearly', async () => {
    renderStaff(<ReceptionPage />, ['/reception']);
    fireEvent.click(screen.getByRole('button', { name: /Tiếp đón khám bệnh/i }));

    const checkboxes = await screen.findAllByRole('checkbox');
    fireEvent.click(checkboxes[0]);

    // 409 ActiveEncounterExists
    staffApiMock.override('POST', '/api/scheduling/staff/appointments/:id/check-in', () => ({
      status: 409,
      data: { code: 'ActiveEncounterExists', title: 'Không thể xử lý lịch hẹn.' },
    }));
    fireEvent.click(screen.getAllByRole('button', { name: /Xác nhận Check-in/i })[0]);
    expect(
      await screen.findByText(
        /Bệnh nhân đang có lượt khám chưa kết thúc \(còn phòng khám\/cận lâm sàng chưa xong\)\. Phải hoàn tất lượt đó trước khi tiếp nhận lịch khác\./i,
      ),
    ).toBeInTheDocument();

    // 409 InvalidAppointmentState có detail -> hiện đúng detail
    staffApiMock.override('POST', '/api/scheduling/staff/appointments/:id/check-in', () => ({
      status: 409,
      data: {
        code: 'InvalidAppointmentState',
        title: 'Không thể xử lý lịch hẹn.',
        detail: 'Lịch hẹn đã bị hủy lúc 08:00 sáng nay.',
      },
    }));
    fireEvent.click(screen.getAllByRole('button', { name: /Xác nhận Check-in/i })[0]);
    expect(await screen.findByText('Lịch hẹn đã bị hủy lúc 08:00 sáng nay.')).toBeInTheDocument();

    // Mã lạ không có detail -> hiện title
    staffApiMock.override('POST', '/api/scheduling/staff/appointments/:id/check-in', () => ({
      status: 409,
      data: { code: 'CustomCheckInError', title: 'Lý do cụ thể từ server' },
    }));
    fireEvent.click(screen.getAllByRole('button', { name: /Xác nhận Check-in/i })[0]);
    expect(await screen.findByText('Lý do cụ thể từ server')).toBeInTheDocument();
  });

  it('UI-005: DoctorPage removes Lịch sử bổ sung and Backend chưa có API kê đơn, shows Đơn thuốc only when encounter has prescriptions', async () => {
    // 1. Lượt không có đơn thuốc: ẩn tab Đơn thuốc và Lịch sử bổ sung
    renderStaff(<DoctorPage />);
    expect(await screen.findByRole('tab', { name: /Khám & ICD-10/i })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Lịch sử bổ sung/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Kê đơn thuốc/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Đơn thuốc/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/Backend chưa có API kê đơn/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Chưa có bổ sung nào sau phát hành/i)).not.toBeInTheDocument();

    // 2. Lượt có đơn thuốc: hiện tab Đơn thuốc (chỉ xem), giữ banner info, không có banner warning
    staffApiMock.override('GET', '/api/clinical/staff/doctor/encounters/:encounterId/prescriptions', () => ({
      data: [
        {
          items: [
            {
              medicationId: 'drug-1',
              medicationNameSnapshot: 'Amlodipin 5mg',
              activeIngredientSnapshot: 'Amlodipine',
              dosage: '1 viên/lần',
              frequency: '1 lần/ngày',
              durationDays: 30,
              quantity: 30,
              usageInstructions: 'Uống buổi sáng',
            },
          ],
        },
      ],
    }));

    renderStaff(<DoctorPage />);
    const rxTab = await screen.findByRole('tab', { name: /Đơn thuốc/i });
    fireEvent.click(rxTab);
    expect(await screen.findByText(/Amlodipin 5mg \(Amlodipine\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Hệ thống chỉ lập đơn, không bán hay cấp phát thuốc/i)).toBeInTheDocument();
    expect(screen.queryByText(/Backend chưa có API kê đơn/i)).not.toBeInTheDocument();
  });

  it('UI-007: ReceptionCheckInPage maps 409 ActiveEncounterExists and ReceptionPage/DoctorRecordsPage render Abandoned & Cancelled clearly', async () => {
    // 1. ReceptionCheckInPage nhận 409 ActiveEncounterExists từ FIX-039
    staffApiMock.override('POST', '/api/scheduling/staff/appointments/:id/check-in', () => ({
      status: 409,
      data: {
        code: 'ActiveEncounterExists',
        title: 'Không thể xử lý lịch hẹn.',
        detail: 'Bệnh nhân còn lượt khám chưa kết thúc.',
      },
    }));
    renderStaff(<ReceptionCheckInPage />);
    expect(await screen.findByText(/SH-261111-014/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /Xác nhận Check-in/i }));
    expect(
      await screen.findByText(
        /Bệnh nhân đang có lượt khám chưa kết thúc \(còn phòng khám\/cận lâm sàng chưa xong\)\. Phải hoàn tất lượt đó trước khi tiếp nhận lịch khác\./i,
      ),
    ).toBeInTheDocument();

    // 2. ReceptionPage hiển thị trạng thái Cancelled / Completed / Abandoned bằng tiếng Việt rõ ràng
    staffApiMock.override('GET', '/api/scheduling/staff/appointments/today', () => ({
      data: {
        page: 1,
        pageSize: 50,
        hasMore: false,
        items: [
          {
            appointmentId: 'apt-can-1',
            appointmentNumber: 'SH-261208-101',
            patientId: 'pat-101',
            doctorId: 'doc-1',
            assignedRoomId: 'room-001',
            serviceDate: '2026-12-08',
            status: 'Cancelled',
            checkInDeadlineUtc: '2026-12-08T04:00:00Z',
          },
          {
            appointmentId: 'apt-ab-1',
            appointmentNumber: 'SH-261208-102',
            patientId: 'pat-102',
            doctorId: 'doc-1',
            assignedRoomId: 'room-001',
            serviceDate: '2026-12-08',
            status: 'Abandoned',
            checkInDeadlineUtc: '2026-12-08T04:00:00Z',
          },
        ],
      },
    }));
    renderStaff(<ReceptionPage />, ['/reception']);
    fireEvent.click(screen.getByRole('button', { name: /Tiếp đón khám bệnh/i }));
    expect((await screen.findAllByText('Đã hủy')).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Lượt khám đã kết thúc do bỏ dở')).toBeInTheDocument();
    expect(screen.queryByText(/Vắng mặt \(Trễ\)/i)).not.toBeInTheDocument();

    // 3. DoctorRecordsPage hiển thị Abandoned bằng tiếng Việt dễ hiểu
    staffApiMock.override('GET', '/api/clinical/staff/doctor/records', () => ({
      data: {
        items: [
          {
            id: 'enc-old-aban',
            patientName: 'Nguyễn Minh Tâm',
            serviceDate: '2026-12-01',
            diagnosis: 'Chưa kết luận',
            status: 'Abandoned',
          },
        ],
      },
    }));
    renderStaff(<DoctorRecordsPage />, ['/doctor/records']);
    expect(await screen.findByText('Lượt khám đã kết thúc do bỏ dở')).toBeInTheDocument();
  });
});
