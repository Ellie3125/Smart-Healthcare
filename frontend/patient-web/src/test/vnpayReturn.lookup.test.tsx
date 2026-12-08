import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { patientApiMock } from './patientTestFixtures';
import {
  PENDING_PAYMENT_KEY,
  PENDING_PAYMENT_SUMMARY_KEY,
  savePendingPaymentSummary,
} from '../api/bookingApi';
import { ToastProvider } from '../shared/ui';

vi.mock('../shared/lib/signalr', () => ({
  usePatientHubEvent: () => {},
}));

import { VnpayReturnPage } from '../pages/booking/VnpayReturnPage';

function renderReturnPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter initialEntries={['/payment/vnpay-return']}>
          <Routes>
            <Route path="/payment/vnpay-return" element={<VnpayReturnPage />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe('UI-010 VnpayReturnPage summary fallback and appointment lookup', () => {
  beforeEach(() => {
    patientApiMock.reset();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows saved summary immediately on Paid, polls listMyAppointments until matched, then shows LH code and clears storage', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    sessionStorage.setItem(PENDING_PAYMENT_KEY, 'pi-ui010-1');
    savePendingPaymentSummary('pi-ui010-1', {
      patientId: 'prof-self',
      patientName: 'Nguyễn Minh Tâm',
      specialtyName: 'Nội tổng quát',
      doctorId: 'doc-1',
      doctorName: 'BS.CKI Trần Quốc Khánh',
      roomName: 'Phòng khám P201',
      serviceDate: '2026-12-09',
      amount: 150000,
    });

    patientApiMock.override('GET', '/api/billing/patient/payments/:id', () => ({
      data: {
        paymentIntentId: 'pi-ui010-1',
        intentNumber: 'PI-UI010-1',
        amount: 150000,
        status: 'Succeeded',
        paidAtUtc: '2026-12-08T04:00:00Z',
      },
    }));

    let listCalls = 0;
    patientApiMock.override('GET', '/api/scheduling/patient/appointments', () => {
      listCalls += 1;
      if (listCalls === 1) {
        return { data: { page: 1, pageSize: 20, hasMore: false, items: [] } };
      }
      return {
        data: {
          page: 1,
          pageSize: 20,
          hasMore: false,
          items: [
            {
              appointmentId: 'apt-matched-1',
              appointmentNumber: 'LH261209-ABC123',
              status: 'Scheduled',
              patientId: 'prof-self',
              doctorId: 'doc-1',
              doctorName: 'BS.CKI Trần Quốc Khánh',
              serviceDate: '2026-12-09',
              assignedRoomId: 'room-1',
              appliedConsultationFee: 150000,
              currency: 'VND',
            },
          ],
        },
      };
    });

    renderReturnPage();

    // Lần render đầu đã có ngay thông tin từ tóm tắt (không còn "—"/"Đang đồng bộ")
    expect(await screen.findByText('Nguyễn Minh Tâm')).toBeInTheDocument();
    expect(screen.getByText('Nội tổng quát')).toBeInTheDocument();
    expect(screen.getByText('BS.CKI Trần Quốc Khánh')).toBeInTheDocument();
    expect(screen.getByText('Phòng khám P201')).toBeInTheDocument();
    expect(screen.getByText('09/12/2026')).toBeInTheDocument();
    expect(screen.getByText('PI-UI010-1')).toBeInTheDocument();

    // Tiến 2 giây -> poll lần 2 thấy lịch khớp -> hiện mã LH... + nút Xem phiếu khám + dọn khóa tóm tắt
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });

    expect(await screen.findByText('LH261209-ABC123')).toBeInTheDocument();
    const ticketLink = screen.getByRole('link', { name: /Xem phiếu khám/i });
    expect(ticketLink).toHaveAttribute('href', '/appointments/apt-matched-1/ticket');
    expect(screen.getByText('Nội tổng quát')).toBeInTheDocument();
    expect(sessionStorage.getItem(PENDING_PAYMENT_SUMMARY_KEY)).toBeNull();
  });

  it('ignores non-matching appointments (different doctor, different date, or Cancelled)', async () => {
    sessionStorage.setItem(PENDING_PAYMENT_KEY, 'pi-ui010-2');
    savePendingPaymentSummary('pi-ui010-2', {
      patientId: 'prof-self',
      patientName: 'Nguyễn Minh Tâm',
      specialtyName: 'Nội tổng quát',
      doctorId: 'doc-1',
      doctorName: 'BS.CKI Trần Quốc Khánh',
      serviceDate: '2026-12-09',
      amount: 150000,
    });

    patientApiMock.override('GET', '/api/billing/patient/payments/:id', () => ({
      data: {
        paymentIntentId: 'pi-ui010-2',
        intentNumber: 'PI-UI010-2',
        amount: 150000,
        status: 'Succeeded',
        paidAtUtc: '2026-12-08T04:00:00Z',
      },
    }));

    patientApiMock.override('GET', '/api/scheduling/patient/appointments', () => ({
      data: {
        page: 1,
        pageSize: 20,
        hasMore: false,
        items: [
          {
            appointmentId: 'apt-other-doc',
            appointmentNumber: 'LH-OTHER-DOC',
            status: 'Scheduled',
            patientId: 'prof-self',
            doctorId: 'doc-99',
            doctorName: 'BS Khác',
            serviceDate: '2026-12-09',
            assignedRoomId: 'room-1',
            appliedConsultationFee: 150000,
            currency: 'VND',
          },
          {
            appointmentId: 'apt-other-date',
            appointmentNumber: 'LH-OTHER-DATE',
            status: 'Scheduled',
            patientId: 'prof-self',
            doctorId: 'doc-1',
            doctorName: 'BS.CKI Trần Quốc Khánh',
            serviceDate: '2026-12-10',
            assignedRoomId: 'room-1',
            appliedConsultationFee: 150000,
            currency: 'VND',
          },
          {
            appointmentId: 'apt-cancelled',
            appointmentNumber: 'LH-CANCELLED',
            status: 'Cancelled',
            patientId: 'prof-self',
            doctorId: 'doc-1',
            doctorName: 'BS.CKI Trần Quốc Khánh',
            serviceDate: '2026-12-09',
            assignedRoomId: 'room-1',
            appliedConsultationFee: 150000,
            currency: 'VND',
          },
        ],
      },
    }));

    renderReturnPage();
    expect(await screen.findByText('PI-UI010-2')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/Đang xác nhận lịch khám/i)).toBeInTheDocument());
    expect(screen.queryByText('LH-OTHER-DOC')).not.toBeInTheDocument();
    expect(screen.queryByText('LH-OTHER-DATE')).not.toBeInTheDocument();
    expect(screen.queryByText('LH-CANCELLED')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Xem phiếu khám/i })).not.toBeInTheDocument();
  });

  it('stops polling after 30s and shows delayed-sync banner with Xem lịch khám button', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    sessionStorage.setItem(PENDING_PAYMENT_KEY, 'pi-ui010-3');
    savePendingPaymentSummary('pi-ui010-3', {
      patientId: 'prof-self',
      patientName: 'Nguyễn Minh Tâm',
      specialtyName: 'Tim mạch',
      doctorId: 'doc-2',
      doctorName: 'ThS.BS Phạm Thu Hà',
      serviceDate: '2026-12-09',
      amount: 200000,
    });

    patientApiMock.override('GET', '/api/billing/patient/payments/:id', () => ({
      data: {
        paymentIntentId: 'pi-ui010-3',
        intentNumber: 'PI-UI010-3',
        amount: 200000,
        status: 'Succeeded',
        paidAtUtc: '2026-12-08T04:00:00Z',
      },
    }));

    let listCalls = 0;
    patientApiMock.override('GET', '/api/scheduling/patient/appointments', () => {
      listCalls += 1;
      return { data: { page: 1, pageSize: 20, hasMore: false, items: [] } };
    });

    renderReturnPage();
    expect(await screen.findByText('ThS.BS Phạm Thu Hà')).toBeInTheDocument();
    expect(listCalls).toBeGreaterThanOrEqual(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30500);
    });

    expect(await screen.findByText(/Lịch khám sẽ hiện trong Lịch của tôi sau ít phút/i)).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /Xem lịch khám/i }).length).toBeGreaterThan(0);

    const callsAfterTimeout = listCalls;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(listCalls).toBe(callsAfterTimeout);
  });

  it('skips appointment lookup and shows delayed-sync banner immediately when summary is absent', async () => {
    sessionStorage.setItem(PENDING_PAYMENT_KEY, 'pi-ui010-4');

    patientApiMock.override('GET', '/api/billing/patient/payments/:id', () => ({
      data: {
        paymentIntentId: 'pi-ui010-4',
        intentNumber: 'PI-UI010-4',
        amount: 150000,
        status: 'Succeeded',
        paidAtUtc: '2026-12-08T04:00:00Z',
      },
    }));

    let listCalls = 0;
    patientApiMock.override('GET', '/api/scheduling/patient/appointments', () => {
      listCalls += 1;
      return { data: { page: 1, pageSize: 20, hasMore: false, items: [] } };
    });

    renderReturnPage();
    expect(await screen.findByText(/Lịch khám sẽ hiện trong Lịch của tôi sau ít phút/i)).toBeInTheDocument();
    expect(listCalls).toBe(0);
  });
});
