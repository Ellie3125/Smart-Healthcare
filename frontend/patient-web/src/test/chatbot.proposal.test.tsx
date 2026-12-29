import React from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { patientApiMock } from './patientTestFixtures';
import { ToastProvider } from '../shared/ui';
import { ChatbotPage } from '../pages/assistant/ChatbotPage';
import { ProposalCard } from '../pages/assistant/ProposalCard';
import { clearPatientSession } from '../shared/lib/authStorage';
import type { ChatProposal } from '../types/assistant';

const CANCEL: ChatProposal = {
  action: 'Cancel', summary: 'Hủy lịch LH-1.', doctorId: 'doc-4', serviceDate: '2026-12-30', fee: 150000, currency: 'VND',
  appointmentId: 'apt-2', appointmentNumber: 'LH-1',
};
const RESCHEDULE: ChatProposal = { ...CANCEL, action: 'Reschedule', summary: 'Đổi lịch LH-1.', doctorId: 'doc-7' };
const BOOK: ChatProposal = {
  action: 'Book', summary: 'Đặt lịch khám BS A.', doctorId: 'doc-1', doctorName: 'BS A', serviceDate: '2026-12-30', fee: 200000, currency: 'VND',
};

const ATTEMPTS = '/api/scheduling/patient/booking-attempts';
const HOLD = `${ATTEMPTS}/:id/hold`;
const CANCEL_URL = '/api/scheduling/patient/appointments/:id/cancel';
const CONVERSATIONS = '/api/notifications/patient/chat/conversations';
const PREVIEW_URL = '/api/scheduling/patient/appointments/:id/cancellation-preview';
const RESCHEDULE_URL = '/api/scheduling/patient/appointments/:id/reschedule';

/** Ghi lại body của mọi lần gọi một route. */
function record(method: string, url: string, respond: () => { status?: number; data: unknown }) {
  const calls: { url: string; body: any }[] = [];
  patientApiMock.override(method, url, (rawUrl: string, body: any) => {
    calls.push({ url: rawUrl, body });
    return respond();
  });
  return calls;
}
const preview = (refundAmount: number) => ({
  data: { appointmentId: 'apt-2', refund: refundAmount ? 'Full' : 'None', refundAmount, currency: 'VND', refundCutoffUtc: '2026-12-29T22:00:00Z' },
});

const PaymentStub: React.FC = () => {
  const { pathname, state } = useLocation();
  return <p>{`${pathname} ${JSON.stringify(state)}`}</p>;
};
function renderApp(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter initialEntries={['/chatbot']}>
          <Routes>
            <Route path="/chatbot" element={ui} />
            <Route path="/booking/attempt/:id" element={<PaymentStub />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}
const card = (proposal: ChatProposal) => <ProposalCard proposal={proposal} patientId="prof-mom" patientName="Trần Thị Mẹ" />;

describe('Thẻ xác nhận của chatbot', () => {
  beforeEach(() => {
    patientApiMock.reset();
    sessionStorage.clear();
  });

  it('Đặt: giữ chỗ cho đúng hồ sơ của thẻ rồi mở trang thanh toán; bấm hai lần chỉ một lệnh', async () => {
    const attempts = record('POST', ATTEMPTS, () => ({ status: 201, data: { bookingAttemptId: 'att-1' } }));
    const holds = record('POST', HOLD, () => ({ data: { operationId: 'op-1', reservationId: 'r-1', expiresAtUtc: '2026-12-30T00:05:00Z' } }));
    renderApp(card(BOOK));
    const button = screen.getByRole('button', { name: 'Giữ chỗ và thanh toán' });
    fireEvent.click(button);
    fireEvent.click(button);

    const page = await screen.findByText(/^\/booking\/attempt\/att-1/);
    expect(page.textContent).toContain('"patientName":"Trần Thị Mẹ"');
    expect(page.textContent).toContain('"amount":200000');
    expect(attempts.map((c) => c.body)).toEqual([{ patientId: 'prof-mom', serviceDate: '2026-12-30' }]);
    expect(holds.map((c) => c.body)).toEqual([{ doctorId: 'doc-1', serviceDate: '2026-12-30' }]);
  });

  it('Đặt: hết suất thì báo lỗi, không chuyển trang, bấm lại được', async () => {
    record('POST', ATTEMPTS, () => ({ status: 201, data: { bookingAttemptId: 'att-1' } }));
    record('POST', HOLD, () => ({ status: 409, data: { code: 'Full', title: 'Full' } }));
    renderApp(card(BOOK));
    fireEvent.click(screen.getByRole('button', { name: 'Giữ chỗ và thanh toán' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('hết suất');
    expect(screen.getByRole('button', { name: 'Giữ chỗ và thanh toán' })).toBeEnabled();
  });

  it('Hủy: hiện tiền hoàn trước, chỉ gọi hủy khi bấm, xong thì khóa thẻ', async () => {
    const cancels = record('POST', CANCEL_URL, () => ({ data: { appointmentId: 'apt-2', status: 'Cancelled', refundAmount: 150000, operationId: 'op' } }));
    renderApp(card(CANCEL));
    expect(await screen.findByText('150.000 ₫')).toBeInTheDocument();
    expect(cancels).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận hủy lịch' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Đã hủy lịch. Nhận hoàn 150.000 ₫ tiền mặt tại quầy.');
    expect(cancels).toHaveLength(1);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('Hủy: tiền hoàn đổi giữa chừng thì chưa hủy, phải bấm lại', async () => {
    let refund = 150000;
    record('GET', PREVIEW_URL, () => preview(refund));
    const cancels = record('POST', CANCEL_URL, () => ({ data: { appointmentId: 'apt-2', status: 'Cancelled', refundAmount: 0 } }));
    renderApp(card(CANCEL));
    await screen.findByText('150.000 ₫');
    refund = 0;
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận hủy lịch' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Số tiền hoàn vừa thay đổi');
    expect(await screen.findByText('0 ₫')).toBeInTheDocument();
    expect(cancels).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận hủy lịch' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('không được hoàn phí khám'));
    expect(cancels).toHaveLength(1);
  });

  it('Hủy: không đọc được tiền hoàn thì không cho bấm', async () => {
    record('GET', PREVIEW_URL, () => ({ status: 409, data: { code: 'InvalidAppointmentState' } }));
    renderApp(card(CANCEL));
    expect(await screen.findByRole('alert')).toHaveTextContent('không còn ở trạng thái chờ khám');
    expect(screen.getByRole('button', { name: 'Xác nhận hủy lịch' })).toBeDisabled();
  });

  it('Đổi: gửi đúng bác sĩ và ngày mới; quá mốc 05:00 thì báo lỗi', async () => {
    const calls = record('POST', RESCHEDULE_URL, () => ({ status: 409, data: { code: 'RescheduleCutoffPassed' } }));
    renderApp(card(RESCHEDULE));
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận đổi lịch' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('05:00');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain('/apt-2/reschedule');
    expect(calls[0].body).toEqual({ targetDoctorId: 'doc-7', targetServiceDate: '2026-12-30' });
  });

  it('Đổi: thành công theo phản hồi API; 202 thì không báo đã đổi', async () => {
    record('POST', RESCHEDULE_URL, () => ({ data: { appointmentId: 'apt-new' } }));
    const first = renderApp(card(RESCHEDULE));
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận đổi lịch' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Đã đổi sang ngày 30/12/2026');
    first.unmount();

    record('POST', RESCHEDULE_URL, () => ({ status: 202, data: { operationId: 'op-1' } }));
    renderApp(card(RESCHEDULE));
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận đổi lịch' }));
    expect(await screen.findByRole('status')).toHaveTextContent('đang được xử lý');
  });

  it('Khung chat: lịch đổi/hủy được có nút mở thẻ tại chỗ, lịch đã check-in chỉ xem vé', async () => {
    const messages: any[] = [];
    renderApp(<ChatbotPage />);
    const suggestion = await screen.findByRole('button', { name: /Xem lịch của tôi/i });
    await waitFor(() => expect(suggestion).toBeEnabled());
    fireEvent.click(suggestion);
    await screen.findByText(/Bạn có 1 lịch hẹn sắp tới/i);

    expect(screen.getAllByRole('link', { name: 'Xem vé' })).toHaveLength(2);
    // Nút gợi ý dưới khung chat cũng tên "Đổi lịch"/"Hủy lịch": chỉ tìm trong danh sách.
    const list = within(screen.getByRole('list'));
    expect(list.getAllByRole('button', { name: 'Hủy lịch' })).toHaveLength(1);
    fireEvent.click(list.getByRole('button', { name: 'Hủy lịch' }));
    expect(await screen.findByRole('region', { name: 'Xác nhận hủy lịch' })).toBeInTheDocument();

    patientApiMock.override('POST', '/api/notifications/patient/chat/conversations/:id/messages', (_url: string, body: any) => {
      messages.push(body);
      return { data: { reply: 'Bạn muốn đổi sang ngày nào?', suggestions: [], proposal: null, options: [] } };
    });
    fireEvent.click(list.getByRole('button', { name: 'Đổi lịch' }));
    await screen.findByText('Bạn muốn đổi sang ngày nào?');
    expect(messages[0].text).toBe('đổi lịch SH-261112-008');
  });

  it('Khung chat: đổi hồ sơ khi đang chờ trả lời thì thẻ vẫn đặt cho hồ sơ lúc hỏi', async () => {
    const attempts = record('POST', ATTEMPTS, () => ({ status: 201, data: { bookingAttemptId: 'att-1' } }));
    record('POST', HOLD, () => ({ data: { operationId: 'op-1' } }));
    const asked: string[] = [];
    patientApiMock.override('POST', '/api/notifications/patient/chat/conversations', (_url: string, body: any) => {
      asked.push(body.patientId);
      return { status: 201, data: { conversationId: `conv-${asked.length}`, patientId: body.patientId, available: true } };
    });
    let reply: (value: any) => void = () => undefined;
    patientApiMock.override(
      'POST',
      '/api/notifications/patient/chat/conversations/:id/messages',
      () => new Promise((resolve) => { reply = resolve; }) as any,
    );

    renderApp(<ChatbotPage />);
    const suggestion = await screen.findByRole('button', { name: /Tìm lịch khám/i });
    await waitFor(() => expect(suggestion).toBeEnabled());
    fireEvent.click(suggestion);
    await screen.findByText('Trợ lý đang trả lời...');

    const select = screen.getByLabelText(/Hỏi cho hồ sơ/i) as HTMLSelectElement;
    const [first, second] = [...select.options].map((o) => o.value);
    expect(asked).toEqual([first]);
    const firstName = select.options[0].text.split(' (')[0];
    fireEvent.change(select, { target: { value: second } });
    await waitFor(() => expect(asked).toEqual([first, second]));
    // Chờ khung chat mới thật sự mở (lúc đang tải thì câu cũ cũng tạm biến mất).
    await waitFor(() => expect(sessionStorage.getItem('patient_chat')).toContain('conv-2'));
    await waitFor(() => expect(sessionStorage.getItem('patient_chat')).not.toContain('Tìm lịch khám'));

    // Câu trả lời của hồ sơ cũ tới sau khi đã sang hồ sơ mới.
    reply({ data: { reply: 'Thẻ của bạn', suggestions: [], proposal: BOOK, options: [] } });
    const region = await screen.findByRole('region', { name: 'Xác nhận đặt lịch' });
    expect(region).toHaveTextContent(`Người khám: ${firstName}`);
    fireEvent.click(within(region).getByRole('button', { name: 'Giữ chỗ và thanh toán' }));
    await waitFor(() => expect(attempts.map((c) => c.body.patientId)).toEqual([first]));
  });

  it('Khung chat: model tạm ngưng thì "Đổi lịch" mở trang đổi lịch, "Hủy lịch" vẫn mở thẻ', async () => {
    patientApiMock.override('GET', '/api/notifications/patient/chat/status', () => ({ data: { available: false } }));
    renderApp(<ChatbotPage />);
    await screen.findByText(/Trợ lý ảo tạm thời ngưng phục vụ/i);
    const suggestion = await screen.findByRole('button', { name: /Xem lịch của tôi/i });
    await waitFor(() => expect(suggestion).toBeEnabled());
    fireEvent.click(suggestion);
    await screen.findByText(/Bạn có 1 lịch hẹn sắp tới/i);
    const list = within(screen.getByRole('list'));
    expect(list.getByRole('link', { name: 'Đổi lịch' })).toHaveAttribute('href', '/appointments/apt-2/reschedule');
    expect(list.getByRole('button', { name: 'Hủy lịch' })).toBeInTheDocument();
  });

  it('Khung chat: đi thanh toán rồi quay lại vẫn còn cuộc trò chuyện, thẻ đã dùng không bấm lại được', async () => {
    const attempts = record('POST', ATTEMPTS, () => ({ status: 201, data: { bookingAttemptId: 'att-1' } }));
    record('POST', HOLD, () => ({ data: { operationId: 'op-1' } }));
    const opened = record('POST', CONVERSATIONS, () => ({ status: 201, data: { conversationId: 'conv-1', patientId: 'prof-self', available: true } }));
    const turns = record('POST', `${CONVERSATIONS}/:id/messages`, () => ({
      data: { reply: 'Các bác sĩ còn suất', suggestions: [], proposal: null, options: [{ kind: 'Doctor', label: 'BS A', doctorId: 'doc-1', proposal: BOOK }] },
    }));

    const first = renderApp(<ChatbotPage />);
    const suggestion = await screen.findByRole('button', { name: /Tìm lịch khám/i });
    await waitFor(() => expect(suggestion).toBeEnabled());
    fireEvent.click(suggestion);
    fireEvent.click(await screen.findByRole('button', { name: 'Đặt lịch' }));
    fireEvent.click(screen.getByRole('button', { name: 'Giữ chỗ và thanh toán' }));
    await screen.findByText(/^\/booking\/attempt\/att-1/);
    await waitFor(() => expect(sessionStorage.getItem('patient_chat')).toContain('Đã giữ chỗ từ thẻ này'));
    first.unmount(); // sang trang VNPAY: cả ứng dụng bị tải lại

    renderApp(<ChatbotPage />);
    expect(await screen.findByText('Các bác sĩ còn suất')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Đã giữ chỗ từ thẻ này');
    expect(screen.queryByRole('button', { name: 'Giữ chỗ và thanh toán' })).not.toBeInTheDocument();

    // Nhắn tiếp vào đúng cuộc trò chuyện cũ.
    const again = screen.getByRole('button', { name: /Tìm lịch khám/i });
    await waitFor(() => expect(again).toBeEnabled());
    fireEvent.click(again);
    await waitFor(() => expect(turns).toHaveLength(2));
    expect(turns[1].url).toContain('/conv-1/');
    expect(opened).toHaveLength(1);
    expect(attempts).toHaveLength(1);
  });

  it('Khung chat: đăng xuất hoặc bấm "Cuộc mới" thì không còn nội dung cũ', async () => {
    let n = 0;
    record('POST', CONVERSATIONS, () => ({ status: 201, data: { conversationId: `conv-${++n}`, patientId: 'prof-self', available: true } }));
    renderApp(<ChatbotPage />);
    const suggestion = await screen.findByRole('button', { name: /Xem lịch của tôi/i });
    await waitFor(() => expect(suggestion).toBeEnabled());
    fireEvent.click(suggestion);
    await screen.findByText(/Bạn có 1 lịch hẹn sắp tới/i);
    expect(sessionStorage.getItem('patient_chat')).toContain('Bạn có 1 lịch hẹn sắp tới');

    fireEvent.click(screen.getByRole('button', { name: 'Cuộc mới' }));
    await waitFor(() => expect(screen.queryByText(/Bạn có 1 lịch hẹn sắp tới/i)).not.toBeInTheDocument());
    await waitFor(() => expect(sessionStorage.getItem('patient_chat')).not.toContain('Bạn có 1 lịch hẹn sắp tới'));

    clearPatientSession();
    expect(sessionStorage.getItem('patient_chat')).toBeNull();
  });

  it('Khung chat: cuộc trò chuyện hết hạn thì mở cuộc mới nhưng vẫn giữ nội dung đang hiện', async () => {
    let n = 0;
    record('POST', CONVERSATIONS, () => ({ status: 201, data: { conversationId: `conv-${++n}`, patientId: 'prof-self', available: true } }));
    renderApp(<ChatbotPage />);
    const suggestion = await screen.findByRole('button', { name: /Xem lịch của tôi/i });
    await waitFor(() => expect(suggestion).toBeEnabled());
    fireEvent.click(suggestion);
    await screen.findByText(/Bạn có 1 lịch hẹn sắp tới/i);

    record('POST', `${CONVERSATIONS}/:id/messages`, () => ({ status: 404, data: { code: 'ConversationNotFound' } }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'ngày mai' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi' }));
    await waitFor(() => expect(n).toBe(2));
    await waitFor(() => expect(sessionStorage.getItem('patient_chat')).toContain('conv-2'));
    expect(screen.getByText(/Bạn có 1 lịch hẹn sắp tới/i)).toBeInTheDocument();
  });

  it('Khung chat: Enter gửi, Shift+Enter và Enter khi bộ gõ đang ghép chữ thì chưa gửi', async () => {
    const turns = record('POST', `${CONVERSATIONS}/:id/messages`, () => ({ data: { reply: 'Đã nhận', suggestions: [], options: [] } }));
    renderApp(<ChatbotPage />);
    const input = screen.queryByRole('textbox') ?? (await screen.findByRole('textbox'));
    await waitFor(() => expect(input).toBeEnabled());
    fireEvent.change(input, { target: { value: 'ngày mai' } });
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(input).toHaveValue('ngày mai');
    fireEvent.keyDown(input, { key: 'Enter' });
    await screen.findByText('Đã nhận');
    expect(turns).toHaveLength(1);
    expect(input).toHaveValue('');
  });

  const openResult = async () => {
    const turns = record('POST', `${CONVERSATIONS}/:id/messages`, () => ({
      data: { reply: 'Các lần khám gần đây', suggestions: [], options: [{ kind: 'Encounter', label: '15/10/2026 – BS Hà', encounterId: 'enc-hist-1' }] },
    }));
    renderApp(<ChatbotPage />);
    const suggestion = await screen.findByRole('button', { name: 'Xem kết quả khám' });
    await waitFor(() => expect(suggestion).toBeEnabled());
    fireEvent.click(suggestion);
    fireEvent.click(await screen.findByRole('button', { name: 'Xem kết quả' }));
    return turns;
  };

  it('Khung chat: xem lại kết quả đọc thẳng từ .NET, nội dung bệnh án không lưu cùng đoạn chat', async () => {
    const turns = await openResult();
    const region = await screen.findByRole('region', { name: 'Kết quả khám' });
    expect(region).toHaveTextContent('Tăng huyết áp vô căn (nguyên phát) (I10), chẩn đoán chính');
    expect(region).toHaveTextContent('Glucose máu lúc đói 5.4 mmol/L');
    expect(within(region).getByRole('link', { name: /Xem đầy đủ/ })).toHaveAttribute('href', '/records/enc-hist-1');
    expect(within(region).getByRole('link', { name: 'Xem đơn thuốc' })).toHaveAttribute('href', '/records/enc-hist-1/prescription');
    expect(turns.map((t) => t.body.suggestion)).toEqual(['VIEW_VISIT_HISTORY']);
    expect(sessionStorage.getItem('patient_chat')).toContain('Các lần khám gần đây');
    expect(sessionStorage.getItem('patient_chat')).not.toContain('huyết áp');
  });

  it('Khung chat: không mở được kết quả thì báo lỗi, không hiện nội dung', async () => {
    record('GET', '/api/documents/patient/encounters/:id', () => ({ status: 403, data: { title: 'AccessDenied' } }));
    await openResult();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Kết quả khám' })).not.toBeInTheDocument();
  });

  it('Khung chat: thẻ đặt cho người nhà ghi đúng tên và giữ chỗ cho hồ sơ đó', async () => {
    const attempts = record('POST', ATTEMPTS, () => ({ status: 201, data: { bookingAttemptId: 'att-1' } }));
    record('POST', HOLD, () => ({ data: { operationId: 'op-1' } }));
    record('POST', `${CONVERSATIONS}/:id/messages`, () => ({
      data: { reply: 'Tìm lịch khám cho người nhà', suggestions: [], options: [], proposal: { ...BOOK, patientId: 'prof-pending' } },
    }));
    renderApp(<ChatbotPage />);
    const suggestion = await screen.findByRole('button', { name: 'Tìm lịch khám' });
    await waitFor(() => expect(suggestion).toBeEnabled());
    fireEvent.click(suggestion);
    const region = await screen.findByRole('region', { name: 'Xác nhận đặt lịch' });
    expect(region).toHaveTextContent('Người khám: Nguyễn Bảo Khang');
    fireEvent.click(within(region).getByRole('button', { name: 'Giữ chỗ và thanh toán' }));
    await waitFor(() => expect(attempts.map((c) => c.body.patientId)).toEqual(['prof-pending']));
  });

  it('Khung chat: chọn hồ sơ gửi câu tiếp, việc cần làm mở đúng trang', async () => {
    const turns = record('POST', `${CONVERSATIONS}/:id/messages`, () => ({
      data: {
        reply: 'Lựa chọn', suggestions: [], proposal: null,
        options: [
          { kind: 'Profile', label: 'Nguyễn Bảo Khang' },
          { kind: 'Page', label: 'Thanh toán cận lâm sàng', page: 'CLS_PAYMENTS' },
          { kind: 'Page', label: 'Xem hành trình hôm nay', page: 'TODAY_JOURNEY' },
        ],
      },
    }));
    renderApp(<ChatbotPage />);
    const suggestion = await screen.findByRole('button', { name: 'Giờ tôi phải làm gì' });
    await waitFor(() => expect(suggestion).toBeEnabled());
    fireEvent.click(suggestion);
    expect(await screen.findByRole('link', { name: 'Thanh toán cận lâm sàng' })).toHaveAttribute('href', '/cls-payments');
    expect(screen.getByRole('link', { name: 'Xem hành trình hôm nay' })).toHaveAttribute('href', '/today-journey');
    fireEvent.click(screen.getByRole('button', { name: 'Nguyễn Bảo Khang' }));
    await waitFor(() => expect(turns.map((t) => t.body.suggestion ?? t.body.text)).toEqual(['NEXT_STEP', 'đặt lịch cho Nguyễn Bảo Khang']));
  });

  it('Khung chat: sau cảnh báo cấp cứu không có nút tìm lịch khám', async () => {
    record('POST', `${CONVERSATIONS}/:id/messages`, () => ({
      data: { reply: 'Hãy gọi 115 ngay.', emergency: true, suggestions: [], options: [] },
    }));
    renderApp(<ChatbotPage />);
    const suggestion = await screen.findByRole('button', { name: 'Tìm lịch khám' });
    await waitFor(() => expect(suggestion).toBeEnabled());
    fireEvent.click(suggestion);
    await screen.findByRole('link', { name: /Gọi cấp cứu 115/i });
    expect(screen.queryByRole('button', { name: 'Tìm lịch khám' })).not.toBeInTheDocument();
  });
});
