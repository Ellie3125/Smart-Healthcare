import React from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AuthProvider, useAuth } from '../contexts/AuthContext';
import { apiClient } from '../api/client';
import { LoginPage } from '../pages/LoginPage';
import { SessionReplacedPage } from '../pages/common/SessionReplacedPage';
import { staffApiMock } from './staffTestFixtures';

const SessionProbe: React.FC = () => {
  const { user, token, isAuthenticated, isLoading, login, logout } = useAuth();
  return (
    <div>
      <span data-testid="loading">{String(isLoading)}</span>
      <span data-testid="auth">{String(isAuthenticated)}</span>
      <span data-testid="user">{user?.userName ?? ''}</span>
      <span data-testid="has-token">{String(Boolean(token))}</span>
      <button
        type="button"
        onClick={() =>
          login({
            accessToken: 'staff-session-jwt',
            userId: 'u-staff-1',
            userName: 'letan01',
            role: 'Receptionist',
            doctorId: null,
            roomId: null,
          })
        }
      >
        Đăng nhập giả
      </button>
      <button type="button" onClick={logout}>
        Đăng xuất
      </button>
    </div>
  );
};

function renderProbe() {
  return render(
    <MemoryRouter>
      <AuthProvider>
        <SessionProbe />
      </AuthProvider>
    </MemoryRouter>,
  );
}

describe('Staff sessionStorage auth (UI-013)', () => {
  beforeEach(() => {
    staffApiMock.reset();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('stores token and profile in sessionStorage on login, never localStorage', async () => {
    renderProbe();
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'));

    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập giả' }));

    expect(screen.getByTestId('auth')).toHaveTextContent('true');
    expect(sessionStorage.getItem('token')).toBe('staff-session-jwt');
    expect(sessionStorage.getItem('user')).toContain('letan01');
    expect(localStorage.getItem('token')).toBeNull();
    expect(localStorage.getItem('user')).toBeNull();
  });

  it('clears legacy localStorage keys on startup without migrating them, keeping shc_browser_device_id', async () => {
    localStorage.setItem('token', 'legacy-staff-jwt');
    localStorage.setItem('user', JSON.stringify({ userId: 'u-old', userName: 'oldstaff', role: 'Doctor' }));
    localStorage.setItem('shc_browser_device_id', 'WEB-KEEP1234');

    renderProbe();
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'));

    expect(localStorage.getItem('token')).toBeNull();
    expect(localStorage.getItem('user')).toBeNull();
    expect(localStorage.getItem('shc_browser_device_id')).toBe('WEB-KEEP1234');
    expect(sessionStorage.getItem('token')).toBeNull();
    expect(sessionStorage.getItem('user')).toBeNull();
    expect(screen.getByTestId('auth')).toHaveTextContent('false');
  });

  it('keeps session across page reload when sessionStorage still holds the token', async () => {
    let meCalls = 0;
    staffApiMock.override('GET', '/me', () => {
      meCalls += 1;
      return {
        data: { userId: 'u-staff-1', userName: 'letan01', role: 'Receptionist', doctorId: null, roomId: null },
      };
    });

    const first = renderProbe();
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'));
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập giả' }));
    expect(screen.getByTestId('auth')).toHaveTextContent('true');
    first.unmount();

    const reloaded = renderProbe();
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'));
    expect(meCalls).toBe(1);
    expect(screen.getByTestId('auth')).toHaveTextContent('true');
    expect(screen.getByTestId('user')).toHaveTextContent('letan01');
    expect(sessionStorage.getItem('token')).toBe('staff-session-jwt');
    expect(localStorage.getItem('token')).toBeNull();
    reloaded.unmount();
  });

  it('clears sessionStorage on logout while preserving shc_browser_device_id in localStorage', async () => {
    localStorage.setItem('shc_browser_device_id', 'WEB-KEEP5678');

    renderProbe();
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'));

    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập giả' }));
    expect(sessionStorage.getItem('token')).toBe('staff-session-jwt');

    fireEvent.click(screen.getByRole('button', { name: 'Đăng xuất' }));

    expect(screen.getByTestId('auth')).toHaveTextContent('false');
    expect(sessionStorage.getItem('token')).toBeNull();
    expect(sessionStorage.getItem('user')).toBeNull();
    expect(localStorage.getItem('shc_browser_device_id')).toBe('WEB-KEEP5678');
  });

  it('attaches Bearer token from sessionStorage and clears sessionStorage on 401 response', async () => {
    sessionStorage.setItem('token', 'expired-staff-jwt');
    sessionStorage.setItem('user', JSON.stringify({ userId: 'u-staff-1', userName: 'letan01', role: 'Receptionist' }));
    window.history.pushState({}, '', '/login');

    let capturedAuthHeader: string | undefined;
    await expect(
      apiClient.request({
        url: '/me',
        method: 'GET',
        adapter: async (config) => {
          capturedAuthHeader = String(config.headers?.Authorization ?? '');
          const err = Object.assign(new Error('Unauthorized'), {
            isAxiosError: true,
            config,
            response: {
              status: 401,
              statusText: 'Unauthorized',
              headers: {},
              config,
              data: { title: 'Chưa xác thực', status: 401 },
            },
          });
          throw err;
        },
      }),
    ).rejects.toThrow('Unauthorized');

    expect(capturedAuthHeader).toBe('Bearer expired-staff-jwt');
    expect(sessionStorage.getItem('token')).toBeNull();
    expect(sessionStorage.getItem('user')).toBeNull();
  });

  it('clears sessionStorage on SessionReplacedPage without removing shc_browser_device_id', () => {
    sessionStorage.setItem('token', 'replaced-room-jwt');
    sessionStorage.setItem('user', JSON.stringify({ userId: 'u-room-1', userName: 'phong_xq1', role: 'RoomAccount' }));
    localStorage.setItem('shc_browser_device_id', 'WEB-ROOM01');

    render(
      <MemoryRouter>
        <SessionReplacedPage />
      </MemoryRouter>,
    );

    expect(sessionStorage.getItem('token')).toBeNull();
    expect(sessionStorage.getItem('user')).toBeNull();
    expect(localStorage.getItem('shc_browser_device_id')).toBe('WEB-ROOM01');
  });

  it('does not render the Remember Me checkbox on LoginPage', () => {
    render(
      <MemoryRouter>
        <AuthProvider>
          <LoginPage />
        </AuthProvider>
      </MemoryRouter>,
    );

    expect(screen.queryByLabelText(/Ghi nhớ đăng nhập/i)).not.toBeInTheDocument();
  });
});
