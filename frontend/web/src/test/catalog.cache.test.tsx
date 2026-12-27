import React from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { MOCK_DRUGS, staffApiMock } from './staffTestFixtures';
import { AuthProvider } from '../contexts/AuthContext';
import { useAuth } from '../hooks/useAuth';
import { ToastProvider } from '../shared/ui';
import { MedicalServicesPage } from '../pages/admin/MedicalServicesPage';
import { ServiceStationsPage } from '../pages/admin/ServiceStationsPage';
import { PriceListsPage } from '../pages/admin/PriceListsPage';
import { RoomsTab } from '../pages/admin/RoomsTab';
import { DoctorPage } from '../pages/doctor/DoctorPage';
import { WalkInRegisterPage } from '../pages/reception/WalkInRegisterPage';
import { drugCatalogQueryOptions } from '../api/clinicalStaffApi';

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

function renderWithClient(client: QueryClient, ui: React.ReactElement) {
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter initialEntries={['/']}>
          <Routes>
            <Route path="*" element={ui} />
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

const DrugLookupProbe: React.FC<{ q: string }> = ({ q }) => {
  const query = useQuery(drugCatalogQueryOptions(q));
  return <div>{query.data?.map((d) => d.name).join(', ') ?? 'loading'}</div>;
};

describe('Staff Web catalog query cache', () => {
  beforeEach(() => {
    staffApiMock.reset();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('caches medical services, rooms, stations, price lists, doctor CLS services, and drug lookups within staleTime', async () => {
    let adminMedicalServicesCalls = 0;
    let roomsCalls = 0;
    let stationsCalls = 0;
    let priceListsCalls = 0;
    let staffMedicalServicesCalls = 0;
    let doctorQueuesCalls = 0;
    let staffDoctorsCalls = 0;
    const drugQueries: string[] = [];

    const rooms = [
      { id: 'room-1', roomNumber: 'P201', roomName: 'Phòng X-Quang 1', roomType: 'XRay', departmentName: 'CĐHA', isActive: true },
    ];
    const services = [
      {
        id: 'svc-1',
        serviceCode: 'XQ-PHOI',
        serviceName: 'Chụp X-Quang ngực thẳng',
        serviceCategory: 'Radiology',
        defaultRoomId: 'room-1',
        isActive: true,
        rooms: [{ roomId: 'room-1', isActive: true }],
      },
    ];
    const stations = [
      { id: 'st-1', roomId: 'room-1', stationCode: 'Q01', stationName: 'Quầy tiếp đón 1', isActive: true },
    ];
    const priceLists = [
      {
        id: 'pl-1',
        code: 'BG-2026',
        name: 'Bảng giá chuẩn',
        effectiveFrom: '2026-01-01',
        isActive: true,
        consultationPrices: [{ rankName: 'Bác sĩ CKI', price: 150000 }],
      },
    ];

    staffApiMock.override('GET', '/api/staff/admin/rooms', () => {
      roomsCalls += 1;
      return { data: rooms };
    });
    staffApiMock.override('GET', '/api/scheduling/admin/medical-services', () => {
      adminMedicalServicesCalls += 1;
      return { data: { items: services } };
    });
    staffApiMock.override('GET', '/api/scheduling/admin/service-stations', () => {
      stationsCalls += 1;
      return { data: { items: stations } };
    });
    staffApiMock.override('GET', '/api/billing/admin/price-lists', () => {
      priceListsCalls += 1;
      return { data: { items: priceLists } };
    });
    staffApiMock.override('GET', '/api/scheduling/staff/medical-services', () => {
      staffMedicalServicesCalls += 1;
      return { data: { items: services } };
    });
    staffApiMock.override('GET', '/me', () => ({
      data: { userId: 'u-doc-1', userName: 'bskhanh', role: 'Doctor', doctorId: 'doc-1', roomId: 'room-1' },
    }));
    staffApiMock.override('GET', '/api/scheduling/staff/rooms/:roomId/queue', () => {
      doctorQueuesCalls += 1;
      return { data: { items: [] } };
    });
    staffApiMock.override('GET', '/api/scheduling/staff/doctors', (_url, _body, _params, query) => {
      staffDoctorsCalls += 1;
      return {
        data: {
          serviceDate: query?.get('serviceDate') ?? '2026-12-05',
          page: 1,
          pageSize: 50,
          hasMore: false,
          items: [
            {
              doctorId: 'doc-1',
              fullName: 'BS.CKI Trần Quốc Khánh',
              doctorRankId: 'rank-1',
              specialtyId: 'spec-1',
              availableSlots: 8,
              totalSlots: 30,
              examFee: 150000,
              doctorRankName: 'Bác sĩ CKI',
              specialtyName: 'Nội tổng quát',
            },
          ],
        },
      };
    });
    staffApiMock.override('GET', '/api/medication-catalog/staff/drugs', (_url, _body, _params, query) => {
      const q = query?.get('q') ?? '';
      drugQueries.push(q);
      return { data: MOCK_DRUGS.filter((d) => d.name.toLowerCase().includes(q.toLowerCase())) };
    });

    const client = createAppQueryClient();

    // 1. MedicalServicesPage mount 1 & 2
    const ms1 = renderWithClient(client, <MedicalServicesPage />);
    expect(await screen.findByText(/Chụp X-Quang ngực thẳng/i)).toBeInTheDocument();
    expect(adminMedicalServicesCalls).toBe(1);
    const roomsCallsAfterMs1 = roomsCalls;
    ms1.unmount();

    const ms2 = renderWithClient(client, <MedicalServicesPage />);
    expect(await screen.findByText(/Chụp X-Quang ngực thẳng/i)).toBeInTheDocument();
    expect(adminMedicalServicesCalls).toBe(1);
    expect(roomsCalls).toBe(roomsCallsAfterMs1);
    ms2.unmount();

    // 2. ServiceStationsPage mount 1 & 2
    const ss1 = renderWithClient(client, <ServiceStationsPage />);
    expect(await screen.findByText(/Quầy tiếp đón 1/i)).toBeInTheDocument();
    expect(stationsCalls).toBe(1);
    ss1.unmount();

    const ss2 = renderWithClient(client, <ServiceStationsPage />);
    expect(await screen.findByText(/Quầy tiếp đón 1/i)).toBeInTheDocument();
    expect(stationsCalls).toBe(1);
    ss2.unmount();

    // 3. PriceListsPage mount 1 & 2
    const pl1 = renderWithClient(client, <PriceListsPage />);
    expect(await screen.findByText(/Bảng giá chuẩn/i)).toBeInTheDocument();
    expect(priceListsCalls).toBe(1);
    pl1.unmount();

    const pl2 = renderWithClient(client, <PriceListsPage />);
    expect(await screen.findByText(/Bảng giá chuẩn/i)).toBeInTheDocument();
    expect(priceListsCalls).toBe(1);
    pl2.unmount();

    // 4. DoctorPage mount 1 & 2: CLS services cached, queues always refetched
    const dr1 = renderWithClient(client, <DoctorPage />);
    await waitFor(() => expect(staffMedicalServicesCalls).toBe(1));
    expect(doctorQueuesCalls).toBe(1);
    dr1.unmount();

    const dr2 = renderWithClient(client, <DoctorPage />);
    await waitFor(() => expect(doctorQueuesCalls).toBe(2));
    expect(staffMedicalServicesCalls).toBe(1);
    dr2.unmount();

    // 5. WalkInRegisterPage mount 1 & 2: /staff/doctors có availableSlots nên KHÔNG cache
    const wi1 = renderWithClient(client, <WalkInRegisterPage />);
    await waitFor(() => expect(staffDoctorsCalls).toBe(1));
    wi1.unmount();

    const wi2 = renderWithClient(client, <WalkInRegisterPage />);
    await waitFor(() => expect(staffDoctorsCalls).toBe(2));
    wi2.unmount();

    // 6. Drug catalog lookup caches per query parameter q
    const dg1 = renderWithClient(client, <DrugLookupProbe q="Para" />);
    expect(await screen.findByText(/Paracetamol 500mg/i)).toBeInTheDocument();
    expect(drugQueries).toEqual(['Para']);
    dg1.unmount();

    const dg2 = renderWithClient(client, <DrugLookupProbe q="Para" />);
    expect(await screen.findByText(/Paracetamol 500mg/i)).toBeInTheDocument();
    expect(drugQueries).toEqual(['Para']);
    dg2.unmount();

    const dg3 = renderWithClient(client, <DrugLookupProbe q="Amlo" />);
    expect(await screen.findByText(/Amlodipin 5mg/i)).toBeInTheDocument();
    expect(drugQueries).toEqual(['Para', 'Amlo']);
    dg3.unmount();
  });

  it('invalidates cached catalogs immediately after admin mutations', async () => {
    let adminMedicalServicesCalls = 0;
    let staffMedicalServicesCalls = 0;
    let stationsCalls = 0;
    let priceListsCalls = 0;
    let roomsCalls = 0;

    const rooms = [
      { id: 'room-1', roomNumber: 'P201', roomName: 'Phòng X-Quang 1', roomType: 'XRay', departmentName: 'CĐHA', isActive: true },
    ];
    const services = [
      {
        id: 'svc-1',
        serviceCode: 'XQ-PHOI',
        serviceName: 'Chụp X-Quang ngực thẳng',
        serviceCategory: 'Radiology',
        defaultRoomId: 'room-1',
        isActive: true,
        rooms: [{ roomId: 'room-1', isActive: true }],
      },
    ];
    const stations = [
      { id: 'st-1', roomId: 'room-1', stationCode: 'Q01', stationName: 'Quầy tiếp đón 1', isActive: true },
    ];
    const priceLists = [
      {
        id: 'pl-1',
        code: 'BG-2026',
        name: 'Bảng giá chuẩn',
        effectiveFrom: '2026-01-01',
        isActive: true,
        consultationPrices: [{ rankName: 'Bác sĩ CKI', price: 150000 }],
      },
    ];

    staffApiMock.override('GET', '/api/staff/admin/rooms', () => {
      roomsCalls += 1;
      return { data: [...rooms] };
    });
    staffApiMock.override('POST', '/api/staff/admin/rooms', (_url, body: any) => {
      rooms.push({
        id: 'room-2',
        roomNumber: body.roomNumber,
        roomName: body.roomName,
        roomType: body.roomType,
        departmentName: body.departmentName,
        isActive: true,
      });
      return { status: 201, data: rooms[rooms.length - 1] };
    });
    staffApiMock.override('GET', '/api/scheduling/admin/medical-services', () => {
      adminMedicalServicesCalls += 1;
      return { data: { items: [...services] } };
    });
    staffApiMock.override('POST', '/api/scheduling/admin/medical-services', (_url, body: any) => {
      services.push({
        id: 'svc-2',
        serviceCode: body.serviceCode,
        serviceName: body.serviceName,
        serviceCategory: body.serviceCategory,
        defaultRoomId: body.defaultRoomId,
        isActive: true,
        rooms: [{ roomId: body.defaultRoomId, isActive: true }],
      });
      return { status: 201, data: services[services.length - 1] };
    });
    staffApiMock.override('GET', '/api/scheduling/staff/medical-services', () => {
      staffMedicalServicesCalls += 1;
      return { data: { items: [...services] } };
    });
    staffApiMock.override('GET', '/api/scheduling/admin/service-stations', () => {
      stationsCalls += 1;
      return { data: { items: [...stations] } };
    });
    staffApiMock.override('POST', '/api/scheduling/admin/service-stations', (_url, body: any) => {
      stations.push({
        id: 'st-2',
        roomId: body.roomId,
        stationCode: body.stationCode,
        stationName: body.stationName,
        isActive: true,
      });
      return { status: 201, data: stations[stations.length - 1] };
    });
    staffApiMock.override('GET', '/api/billing/admin/price-lists', () => {
      priceListsCalls += 1;
      return { data: { items: [...priceLists] } };
    });
    staffApiMock.override('POST', '/api/billing/admin/price-lists', (_url, body: any) => {
      priceLists.push({ id: 'pl-2', ...body });
      return { status: 201, data: priceLists[priceLists.length - 1] };
    });

    const client = createAppQueryClient();

    // Prime doctor CLS cache first to verify cross-page invalidation from MedicalServicesPage
    const drView = renderWithClient(client, <DoctorPage />);
    await waitFor(() => expect(staffMedicalServicesCalls).toBe(1));
    drView.unmount();

    // 1. MedicalServicesPage mutation invalidates admin + doctor CLS services
    const msView = renderWithClient(client, <MedicalServicesPage />);
    expect(await screen.findByText(/Chụp X-Quang ngực thẳng/i)).toBeInTheDocument();
    expect(adminMedicalServicesCalls).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: /Thêm dịch vụ CLS/i }));
    fireEvent.change(screen.getByLabelText(/Mã dịch vụ/i), { target: { value: 'SA-BUNG' } });
    fireEvent.change(screen.getByLabelText(/Tên dịch vụ/i), { target: { value: 'Siêu âm ổ bụng' } });
    fireEvent.change(screen.getByLabelText(/Phòng thực hiện mặc định/i), { target: { value: 'room-1' } });
    fireEvent.click(screen.getByRole('button', { name: /Lưu dịch vụ/i }));

    expect(await screen.findByText(/Siêu âm ổ bụng/i)).toBeInTheDocument();
    expect(adminMedicalServicesCalls).toBe(2);
    msView.unmount();

    const drView2 = renderWithClient(client, <DoctorPage />);
    await waitFor(() => expect(staffMedicalServicesCalls).toBe(2));
    drView2.unmount();

    // 2. ServiceStationsPage mutation invalidates stations cache
    const ssView = renderWithClient(client, <ServiceStationsPage />);
    expect(await screen.findByText(/Quầy tiếp đón 1/i)).toBeInTheDocument();
    expect(stationsCalls).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: /Thêm quầy mới/i }));
    fireEvent.change(screen.getByLabelText(/Mã quầy/i), { target: { value: 'Q02' } });
    fireEvent.change(screen.getByLabelText(/Tên quầy/i), { target: { value: 'Quầy tiếp đón 2' } });
    fireEvent.change(screen.getByLabelText(/^Phòng/i), { target: { value: 'room-1' } });
    fireEvent.click(screen.getByRole('button', { name: /Lưu quầy/i }));

    expect(await screen.findByText(/Quầy tiếp đón 2/i)).toBeInTheDocument();
    expect(stationsCalls).toBe(2);
    ssView.unmount();

    // 3. PriceListsPage mutation invalidates price-lists cache
    const plView = renderWithClient(client, <PriceListsPage />);
    expect(await screen.findByText(/Bảng giá chuẩn/i)).toBeInTheDocument();
    expect(priceListsCalls).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: /Tạo bảng giá/i }));
    fireEvent.change(screen.getByLabelText(/Mã bảng giá/i), { target: { value: 'BG-2027' } });
    fireEvent.change(screen.getByLabelText(/Tên bảng giá/i), { target: { value: 'Bảng giá 2027' } });
    fireEvent.click(screen.getByRole('button', { name: /Lưu bảng giá/i }));

    expect(await screen.findByText(/Bảng giá 2027/i)).toBeInTheDocument();
    expect(priceListsCalls).toBe(2);
    plView.unmount();

    // 4. RoomsTab mutation invalidates rooms & dependent catalogs
    const roomsBefore = roomsCalls;
    const servicesBefore = adminMedicalServicesCalls;
    const rtView = renderWithClient(client, <RoomsTab />);
    expect(await screen.findByText(/Phòng X-Quang 1/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Tạo Phòng Mới/i }));
    fireEvent.change(screen.getByPlaceholderText(/P101, P102, LAB01/i), { target: { value: 'P202' } });
    fireEvent.change(screen.getByPlaceholderText(/Phòng Khám Nội 1/i), { target: { value: 'Phòng Siêu Âm 2' } });
    const saveRoomBtn = screen.getByRole('button', { name: /Lưu Phòng/i });
    fireEvent.submit(saveRoomBtn.closest('form')!);

    expect(await screen.findByText(/Tạo mới phòng P202/i)).toBeInTheDocument();
    rtView.unmount();

    const msViewAfterRoom = renderWithClient(client, <MedicalServicesPage />);
    await waitFor(() => expect(adminMedicalServicesCalls).toBe(servicesBefore + 1));
    expect(roomsCalls).toBeGreaterThan(roomsBefore + 1);
    msViewAfterRoom.unmount();
  });

  it('clears QueryClient cache on staff logout', async () => {
    let priceListsCalls = 0;

    staffApiMock.override('GET', '/api/billing/admin/price-lists', () => {
      priceListsCalls += 1;
      return {
        data: {
          items: [
            {
              id: 'pl-1',
              code: 'BG-2026',
              name: 'Bảng giá chuẩn',
              effectiveFrom: '2026-01-01',
              isActive: true,
              consultationPrices: [{ rankName: 'Bác sĩ CKI', price: 150000 }],
            },
          ],
        },
      };
    });

    sessionStorage.setItem('token', 'fake-admin-token');
    sessionStorage.setItem(
      'user',
      JSON.stringify({ userId: 'u-admin-1', userName: 'admin', role: 'Admin' }),
    );

    const client = createAppQueryClient();
    const view = renderWithClient(
      client,
      <AuthProvider>
        <LogoutTrigger />
        <PriceListsPage />
      </AuthProvider>,
    );

    expect(await screen.findByText(/Bảng giá chuẩn/i)).toBeInTheDocument();
    expect(priceListsCalls).toBe(1);
    expect(client.getQueryCache().getAll().length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'Đăng xuất' }));

    await waitFor(() => {
      expect(client.getQueryCache().getAll()).toHaveLength(0);
    });
    expect(sessionStorage.getItem('token')).toBeNull();
    expect(localStorage.getItem('token')).toBeNull();
    view.unmount();

    const nextView = renderWithClient(client, <PriceListsPage />);
    expect(await screen.findByText(/Bảng giá chuẩn/i)).toBeInTheDocument();
    expect(priceListsCalls).toBe(2);
    nextView.unmount();
  });
});
