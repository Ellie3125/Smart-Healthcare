import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { patientApiMock } from './patientTestFixtures';
import { bookingApi, PENDING_PAYMENT_KEY } from '../api/bookingApi';
import { ToastProvider } from '../shared/ui';

// Thay kết nối SignalR thật bằng bộ ghi handler để phát sự kiện trong test.
const hub = vi.hoisted(() => ({
  handlers: new Map<string, (payload: unknown) => void>(),
  onEvent: null as null | ((name: string, payload: unknown) => void),
  onReconnected: null as null | (() => void),
}));
vi.mock('../shared/lib/signalr', () => ({
  usePatientHubEvent: (eventName: string, onEvent: (payload: unknown) => void, onReconnected?: () => void) => {
    hub.handlers.set(eventName, onEvent);
    if (onReconnected) hub.onReconnected = onReconnected;
  },
  createPatientRealtimeConnection: (
    _path: string,
    _token: () => string | null,
    _events: string[],
    handlers: { onStatusChange?: (s: 'connected') => void; onReconnected?: () => void; onEvent: (name: string, payload: unknown) => void },
  ) => {
    hub.onEvent = handlers.onEvent;
    hub.onReconnected = handlers.onReconnected ?? null;
    return {
      start: async () => handlers.onStatusChange?.('connected'),
      stop: async () => {},
    };
  },
}));

import { MyAppointmentsPage } from '../pages/appointments/MyAppointmentsPage';
import { VnpayReturnPage } from '../pages/booking/VnpayReturnPage';
import { TodayJourneyPage } from '../pages/journey/TodayJourneyPage';
import { clinicalApi } from '../api/clinicalApi';

function renderPage(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter>{ui}</MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe('AppointmentsUpdated qua /hubs/patient', () => {
  beforeEach(() => {
    patientApiMock.reset();
    sessionStorage.clear();
    hub.handlers.clear();
  });

  it('trang Lịch khám của tôi tải lại danh sách khi nhận sự kiện, không cần F5', async () => {
    const list = vi.spyOn(bookingApi, 'listMyAppointments');
    renderPage(<MyAppointmentsPage />);
    await waitFor(() => expect(list).toHaveBeenCalledTimes(1));

    act(() => hub.handlers.get('AppointmentsUpdated')!({ appointmentId: 'apt-1', kind: 'AppointmentConfirmed' }));

    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    list.mockRestore();
  });

  it('trang kết quả VNPAY hiện bác sĩ và ngày khám khi lịch được xác nhận', async () => {
    sessionStorage.setItem(PENDING_PAYMENT_KEY, 'pi-test-02');
    patientApiMock.override('GET', '/api/billing/patient/payments/:paymentIntentId', () => ({
      status: 200,
      data: { paymentIntentId: 'pi-test-02', intentNumber: 'PI-TEST-02', amount: 150000, status: 'Succeeded', paidAtUtc: '2026-11-19T10:00:00Z' },
    }));
    renderPage(<VnpayReturnPage />);
    expect(await screen.findByText('Đang xác nhận lịch khám, vui lòng đợi vài giây')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Về lịch khám của tôi/i })).toBeInTheDocument();
    expect(screen.queryByText(/Lịch khám đã được xác nhận/i)).not.toBeInTheDocument();

    // Sự kiện hủy lịch khác không được hiện như lịch vừa xác nhận.
    act(() => hub.handlers.get('AppointmentsUpdated')!({ appointmentId: 'apt-1', kind: 'AppointmentCancelled' }));
    expect(screen.getByText('Đang xác nhận lịch khám, vui lòng đợi vài giây')).toBeInTheDocument();
    act(() => hub.handlers.get('AppointmentsUpdated')!({ appointmentId: 'apt-1', kind: 'AppointmentConfirmed' }));

    expect(await screen.findByText(/Lịch khám đã được xác nhận/i)).toBeInTheDocument();
    expect(screen.queryByText('Đang xác nhận lịch khám, vui lòng đợi vài giây')).not.toBeInTheDocument();
    expect(screen.getByText(/BS.CKI Trần Quốc Khánh/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Xem vé khám QR/i })).toBeInTheDocument();
  });

  it('trang Hành trình hôm nay ẩn badge kết nối và vẫn nhận QueueCalled, JourneyUpdated, tự nối lại', async () => {
    const spy = vi.spyOn(clinicalApi, 'getTodayJourney');
    renderPage(<TodayJourneyPage />);
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(/Đang kết nối trực tiếp|Đang đồng bộ lại/i)).not.toBeInTheDocument();

    act(() => hub.onEvent!('QueueCalled', { ticketNumber: 't-1', displayNumber: 'PK01-001' }));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));

    act(() => hub.onEvent!('JourneyUpdated', { eventId: 'ev-2' }));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(3));

    act(() => hub.onReconnected!());
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(4));
    spy.mockRestore();
  });
});
