import React from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import {
  MOCK_RANKS,
  MOCK_SPECIALTIES,
  patientApiMock,
} from './patientTestFixtures';
import { AuthProvider } from '../contexts/AuthContext';
import { useAuth } from '../hooks/useAuth';
import { ToastProvider } from '../shared/ui';
import { BookingDoctorsPage } from '../pages/booking/BookingDoctorsPage';

function createAppQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        refetchOnWindowFocus: false,
      },
    },
  });
}

function renderWithClient(client: QueryClient, ui: React.ReactElement, initialUrl = '/booking?step=3&specialtyId=spec-1') {
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter initialEntries={[initialUrl]}>
          <Routes>
            <Route path="/booking" element={ui} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

const LogoutTrigger: React.FC = () => {
  const { logout } = useAuth();
  return (
    <button type="button" onClick={logout}>
      Đăng xuất
    </button>
  );
};

describe('Patient Web catalog query cache', () => {
  beforeEach(() => {
    patientApiMock.reset();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('caches specialties and doctor-ranks across remounts, while never caching /patient/doctors', async () => {
    let specialtiesCalls = 0;
    let ranksCalls = 0;
    const doctorQueries: string[] = [];

    patientApiMock.override('GET', '/api/patient/specialties', () => {
      specialtiesCalls += 1;
      return { data: MOCK_SPECIALTIES };
    });

    patientApiMock.override('GET', '/api/patient/doctor-ranks', () => {
      ranksCalls += 1;
      return { data: MOCK_RANKS };
    });

    patientApiMock.override('GET', '/api/scheduling/patient/doctors', (_url, _body, _params, query) => {
      doctorQueries.push(query?.toString() ?? '');
      return {
        data: {
          serviceDate: query?.get('serviceDate') || '2026-12-05',
          page: Number(query?.get('page') || 1),
          pageSize: Number(query?.get('pageSize') || 12),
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
          ],
        },
      };
    });

    const client = createAppQueryClient();

    // Lần mount 1
    const first = renderWithClient(client, <BookingDoctorsPage />);
    expect(await screen.findByText(/BS\.CKI Trần Quốc Khánh/i)).toBeInTheDocument();
    expect(await screen.findByRole('option', { name: 'Bác sĩ CKI' })).toBeInTheDocument();
    expect(specialtiesCalls).toBe(1);
    expect(ranksCalls).toBe(1);
    expect(doctorQueries).toHaveLength(1);
    first.unmount();

    // Lần mount 2 trong thời gian staleTime: danh mục tĩnh lấy từ cache, bác sĩ có availableSlots vẫn gọi lại API
    const second = renderWithClient(client, <BookingDoctorsPage />);
    expect(await screen.findByText(/BS\.CKI Trần Quốc Khánh/i)).toBeInTheDocument();
    await waitFor(() => expect(doctorQueries).toHaveLength(2));
    expect(specialtiesCalls).toBe(1);
    expect(ranksCalls).toBe(1);

    // Đổi bộ lọc học hàm tạo query key riêng và gọi API với tham số mới
    const rankSelect = screen.getByLabelText(/Học hàm \/ Học vị/i);
    fireEvent.change(rankSelect, { target: { value: 'rank-2' } });
    await waitFor(() => expect(doctorQueries).toHaveLength(3));
    expect(doctorQueries[2]).toContain('doctorRankId=rank-2');
    expect(specialtiesCalls).toBe(1);
    expect(ranksCalls).toBe(1);

    second.unmount();
  });

  it('clears QueryClient cache on logout so subsequent user sees fresh data', async () => {
    let specialtiesCalls = 0;
    let ranksCalls = 0;

    patientApiMock.override('GET', '/api/patient/specialties', () => {
      specialtiesCalls += 1;
      return { data: MOCK_SPECIALTIES };
    });

    patientApiMock.override('GET', '/api/patient/doctor-ranks', () => {
      ranksCalls += 1;
      return { data: MOCK_RANKS };
    });

    sessionStorage.setItem('patient_token', 'fake-patient-token');
    sessionStorage.setItem(
      'patient_user',
      JSON.stringify({ userId: 'u-patient-1', userName: 'nguyenvana', role: 'Patient' }),
    );

    const client = createAppQueryClient();
    const view = renderWithClient(
      client,
      <AuthProvider>
        <LogoutTrigger />
        <BookingDoctorsPage />
      </AuthProvider>,
    );

    expect(await screen.findByRole('option', { name: 'Bác sĩ CKI' })).toBeInTheDocument();
    expect(specialtiesCalls).toBe(1);
    expect(ranksCalls).toBe(1);
    expect(client.getQueryCache().getAll().length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'Đăng xuất' }));

    await waitFor(() => {
      expect(client.getQueryCache().getAll()).toHaveLength(0);
    });
    expect(sessionStorage.getItem('patient_token')).toBeNull();
    expect(localStorage.getItem('patient_token')).toBeNull();
    view.unmount();

    // Người dùng sau mở lại trang phải gọi API mới thay vì đọc cache cũ
    const nextView = renderWithClient(client, <BookingDoctorsPage />);
    expect(await screen.findByRole('option', { name: 'Bác sĩ CKI' })).toBeInTheDocument();
    expect(specialtiesCalls).toBe(2);
    expect(ranksCalls).toBe(2);
    nextView.unmount();
  });
});
