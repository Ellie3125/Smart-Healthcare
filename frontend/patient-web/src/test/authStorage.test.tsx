import React from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AuthProvider, useAuth } from '../contexts/AuthContext';
import { apiClient } from '../api/client';
import { patientApiMock } from './patientTestFixtures';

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
            accessToken: 'patient-session-jwt',
            userId: 'u-patient-1',
            userName: 'nguyenvana',
            role: 'Patient',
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

describe('Patient sessionStorage auth (UI-012)', () => {
  beforeEach(() => {
    patientApiMock.reset();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('stores token and profile in sessionStorage on login, never localStorage', async () => {
    renderProbe();
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'));

    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập giả' }));

    expect(screen.getByTestId('auth')).toHaveTextContent('true');
    expect(sessionStorage.getItem('patient_token')).toBe('patient-session-jwt');
    expect(sessionStorage.getItem('patient_user')).toContain('nguyenvana');
    expect(localStorage.getItem('patient_token')).toBeNull();
    expect(localStorage.getItem('patient_user')).toBeNull();
  });

  it('clears legacy localStorage keys on startup without migrating them into a session', async () => {
    localStorage.setItem('patient_token', 'legacy-jwt');
    localStorage.setItem(
      'patient_user',
      JSON.stringify({ userId: 'u-old', userName: 'olduser', role: 'Patient' }),
    );
    localStorage.setItem('unrelated_key', 'keep-me');

    renderProbe();
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'));

    expect(localStorage.getItem('patient_token')).toBeNull();
    expect(localStorage.getItem('patient_user')).toBeNull();
    expect(localStorage.getItem('unrelated_key')).toBe('keep-me');
    expect(sessionStorage.getItem('patient_token')).toBeNull();
    expect(sessionStorage.getItem('patient_user')).toBeNull();
    expect(screen.getByTestId('auth')).toHaveTextContent('false');
  });

  it('keeps session across page reload when sessionStorage still holds the token', async () => {
    let meCalls = 0;
    patientApiMock.override('GET', '/me', () => {
      meCalls += 1;
      return { data: { userId: 'u-patient-1', userName: 'nguyenvana', role: 'Patient' } };
    });

    const first = renderProbe();
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'));
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập giả' }));
    expect(screen.getByTestId('auth')).toHaveTextContent('true');
    first.unmount();

    // Simulate reload within same tab (sessionStorage preserved)
    const reloaded = renderProbe();
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'));
    expect(meCalls).toBe(1);
    expect(screen.getByTestId('auth')).toHaveTextContent('true');
    expect(screen.getByTestId('user')).toHaveTextContent('nguyenvana');
    expect(sessionStorage.getItem('patient_token')).toBe('patient-session-jwt');
    expect(localStorage.getItem('patient_token')).toBeNull();
    reloaded.unmount();
  });

  it('clears sessionStorage on logout', async () => {
    renderProbe();
    await waitFor(() => expect(screen.getByTestId('loading')).toHaveTextContent('false'));

    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập giả' }));
    expect(sessionStorage.getItem('patient_token')).toBe('patient-session-jwt');

    fireEvent.click(screen.getByRole('button', { name: 'Đăng xuất' }));

    expect(screen.getByTestId('auth')).toHaveTextContent('false');
    expect(sessionStorage.getItem('patient_token')).toBeNull();
    expect(sessionStorage.getItem('patient_user')).toBeNull();
  });

  it('attaches Bearer token from sessionStorage and clears sessionStorage on 401 response', async () => {
    sessionStorage.setItem('patient_token', 'expired-jwt');
    sessionStorage.setItem(
      'patient_user',
      JSON.stringify({ userId: 'u-patient-1', userName: 'nguyenvana', role: 'Patient' }),
    );
    window.history.pushState({}, '', '/login');

    let capturedAuthHeader: string | undefined;
    await expect(
      apiClient.request({
        url: '/api/patient/profiles',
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

    expect(capturedAuthHeader).toBe('Bearer expired-jwt');
    expect(sessionStorage.getItem('patient_token')).toBeNull();
    expect(sessionStorage.getItem('patient_user')).toBeNull();
  });
});
