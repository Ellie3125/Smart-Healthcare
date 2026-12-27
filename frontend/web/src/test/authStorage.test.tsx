import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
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

describe('Staff cross-tab logout (UI-014)', () => {
  beforeEach(() => {
    staffApiMock.reset();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('writes only a logout timestamp to localStorage on logout without token or user info', async () => {
    renderProbe();
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'));

    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập giả' }));
    expect(Number(sessionStorage.getItem('shc_staff_login_at'))).toBeGreaterThan(0);
    expect(localStorage.getItem('shc_staff_logout_at')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Đăng xuất' }));

    const logoutAt = localStorage.getItem('shc_staff_logout_at');
    expect(logoutAt).not.toBeNull();
    expect(Number(logoutAt)).toBeGreaterThan(0);
    expect(logoutAt).not.toContain('staff-session-jwt');
    expect(logoutAt).not.toContain('letan01');
    expect(logoutAt).not.toContain('u-staff-1');
    expect(sessionStorage.getItem('shc_staff_login_at')).toBeNull();
  });

  it('clears session and React Query cache on logout storage event without re-broadcasting', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    queryClient.setQueryData(['staff', 'queue'], [{ id: 'ticket-1' }]);

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <AuthProvider>
            <SessionProbe />
          </AuthProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'));

    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập giả' }));
    expect(screen.getByTestId('auth')).toHaveTextContent('true');
    expect(queryClient.getQueryCache().getAll().length).toBeGreaterThan(0);

    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
    const incomingLogoutAt = String(Date.now() + 1000);

    try {
      act(() => {
        window.dispatchEvent(
          new StorageEvent('storage', {
            key: 'shc_staff_logout_at',
            newValue: incomingLogoutAt,
          }),
        );
      });

      await waitFor(() => expect(screen.getByTestId('auth')).toHaveTextContent('false'));
      expect(sessionStorage.getItem('token')).toBeNull();
      expect(sessionStorage.getItem('user')).toBeNull();
      expect(sessionStorage.getItem('shc_staff_login_at')).toBeNull();
      expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
      expect(setItemSpy).not.toHaveBeenCalledWith('shc_staff_logout_at', expect.anything());
    } finally {
      setItemSpy.mockRestore();
    }
  });

  it('ignores storage events for unrelated keys', async () => {
    renderProbe();
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'));

    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập giả' }));
    expect(screen.getByTestId('auth')).toHaveTextContent('true');

    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'shc_browser_device_id',
          newValue: 'WEB-OTHER99',
        }),
      );
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'unrelated_key',
          newValue: '12345',
        }),
      );
    });

    expect(screen.getByTestId('auth')).toHaveTextContent('true');
    expect(screen.getByTestId('user')).toHaveTextContent('letan01');
    expect(sessionStorage.getItem('token')).toBe('staff-session-jwt');
  });

  it('clears stale session on startup without calling /me when login time is older than logout time or missing', async () => {
    let meCalls = 0;
    staffApiMock.override('GET', '/me', () => {
      meCalls += 1;
      return {
        data: { userId: 'u-staff-1', userName: 'letan01', role: 'Receptionist', doctorId: null, roomId: null },
      };
    });

    sessionStorage.setItem('token', 'stale-staff-jwt');
    sessionStorage.setItem('user', JSON.stringify({ userId: 'u-staff-1', userName: 'letan01', role: 'Receptionist' }));
    sessionStorage.setItem('shc_staff_login_at', '1000');
    localStorage.setItem('shc_staff_logout_at', '2000');

    const first = renderProbe();
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'));

    expect(meCalls).toBe(0);
    expect(screen.getByTestId('auth')).toHaveTextContent('false');
    expect(sessionStorage.getItem('token')).toBeNull();
    expect(sessionStorage.getItem('user')).toBeNull();
    expect(sessionStorage.getItem('shc_staff_login_at')).toBeNull();
    first.unmount();

    // Missing login timestamp with an existing logout timestamp must also invalidate the session.
    sessionStorage.setItem('token', 'legacy-no-login-at-jwt');
    sessionStorage.setItem('user', JSON.stringify({ userId: 'u-staff-1', userName: 'letan01', role: 'Receptionist' }));

    const second = renderProbe();
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'));

    expect(meCalls).toBe(0);
    expect(screen.getByTestId('auth')).toHaveTextContent('false');
    expect(sessionStorage.getItem('token')).toBeNull();
    second.unmount();
  });

  it('keeps session after reload when user logs out and logs back in', async () => {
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
    fireEvent.click(screen.getByRole('button', { name: 'Đăng xuất' }));
    expect(localStorage.getItem('shc_staff_logout_at')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập giả' }));
    expect(screen.getByTestId('auth')).toHaveTextContent('true');
    first.unmount();

    const reloaded = renderProbe();
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'));

    expect(meCalls).toBe(1);
    expect(screen.getByTestId('auth')).toHaveTextContent('true');
    expect(screen.getByTestId('user')).toHaveTextContent('letan01');
    expect(sessionStorage.getItem('token')).toBe('staff-session-jwt');
    reloaded.unmount();
  });

  it('does not broadcast logout signal on 401, /me failure, or SessionReplacedPage', async () => {
    // 1) 401 response via apiClient
    sessionStorage.setItem('token', 'expired-staff-jwt');
    sessionStorage.setItem('user', JSON.stringify({ userId: 'u-staff-1', userName: 'letan01', role: 'Receptionist' }));
    window.history.pushState({}, '', '/login');

    await expect(
      apiClient.request({
        url: '/me',
        method: 'GET',
        adapter: async (config) => {
          throw Object.assign(new Error('Unauthorized'), {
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
        },
      }),
    ).rejects.toThrow('Unauthorized');

    expect(localStorage.getItem('shc_staff_logout_at')).toBeNull();

    // 2) /me failure on startup
    sessionStorage.setItem('token', 'broken-me-jwt');
    sessionStorage.setItem('user', JSON.stringify({ userId: 'u-staff-1', userName: 'letan01', role: 'Receptionist' }));
    sessionStorage.setItem('shc_staff_login_at', String(Date.now()));
    staffApiMock.override('GET', '/me', () => {
      throw new Error('Network error');
    });

    const probe = renderProbe();
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'));
    expect(screen.getByTestId('auth')).toHaveTextContent('false');
    expect(sessionStorage.getItem('token')).toBeNull();
    expect(localStorage.getItem('shc_staff_logout_at')).toBeNull();
    probe.unmount();

    // 3) SessionReplacedPage
    sessionStorage.setItem('token', 'replaced-room-jwt');
    sessionStorage.setItem('user', JSON.stringify({ userId: 'u-room-1', userName: 'phong_xq1', role: 'RoomAccount' }));
    const replaced = render(
      <MemoryRouter>
        <SessionReplacedPage />
      </MemoryRouter>,
    );
    expect(sessionStorage.getItem('token')).toBeNull();
    expect(localStorage.getItem('shc_staff_logout_at')).toBeNull();
    replaced.unmount();
  });
});
