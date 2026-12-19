import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AuthProvider } from '../contexts/AuthContext';
import { LoginPage } from '../pages/LoginPage';
import { RegisterPage } from '../pages/RegisterPage';
import { VerifyEmailPage, VerifyEmailPendingPage } from '../pages/VerifyEmailPage';
import { patientApiMock } from './patientTestFixtures';

function open(path: string) {
  return render(<StrictMode><MemoryRouter initialEntries={[path]}><AuthProvider><Routes>
    <Route path="/register" element={<RegisterPage />} />
    <Route path="/login" element={<LoginPage />} />
    <Route path="/verify-email" element={<VerifyEmailPage />} />
    <Route path="/verify-email-pending" element={<VerifyEmailPendingPage />} />
    <Route path="/booking" element={<p>Đã đăng nhập</p>} />
  </Routes></AuthProvider></MemoryRouter></StrictMode>);
}

function fill(label: RegExp, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

describe('Xác nhận email bệnh nhân', () => {
  beforeEach(() => {
    patientApiMock.reset();
    localStorage.clear();
    sessionStorage.clear();
  });

  it.each([true, false])('register routes according to requiresEmailVerification=%s', async requiresEmailVerification => {
    const email = 'patient@example.com';
    patientApiMock.override('POST', '/auth/patient/register', () => ({ status: 201, data: requiresEmailVerification
      ? { email, accessToken: null, requiresEmailVerification }
      : { role: 'Patient', userId: 'u', userName: 'patient', accessToken: 'jwt', requiresEmailVerification } }));
    open('/register');
    fireEvent.click(screen.getByLabelText(/Tạo hồ sơ ngay/i));
    fill(/Tên đăng nhập/i, 'patient');
    if (requiresEmailVerification) fill(/Địa chỉ Email/i, email);
    else fill(/Số điện thoại liên hệ/i, '0912345678');
    fill(/^Mật khẩu/i, 'password-123');
    fill(/Xác nhận lại mật khẩu/i, 'password-123');
    fireEvent.click(screen.getByRole('button', { name: /Hoàn Tất Đăng Ký/i }));
    if (requiresEmailVerification) {
      expect(await screen.findByRole('heading', { name: 'Chờ xác nhận email' })).toBeInTheDocument();
      expect(screen.getByLabelText('Email đã đăng ký')).toHaveValue(email);
      expect(screen.getByRole('button', { name: /Gửi lại email xác nhận/ })).toBeDisabled();
      expect(sessionStorage.getItem('patient_token')).toBeNull();
      expect(localStorage.getItem('patient_token')).toBeNull();
    } else {
      expect(await screen.findByText('Đã đăng nhập')).toBeInTheDocument();
      expect(sessionStorage.getItem('patient_token')).toBe('jwt');
      expect(localStorage.getItem('patient_token')).toBeNull();
    }
  });

  it('submits once on click under StrictMode and offers login on success', async () => {
    const verify = vi.fn(() => ({ status: 204 }));
    patientApiMock.override('POST', '/auth/patient/email/verify', verify);
    open('/verify-email?token=sample');
    expect(verify).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận địa chỉ email' }));
    expect(await screen.findByText(/Email đã được xác nhận/)).toBeInTheDocument();
    expect(verify).toHaveBeenCalledTimes(1);
    expect(verify.mock.calls[0]).toContainEqual({ token: 'sample' });
    expect(screen.getByRole('link', { name: 'Về đăng nhập' })).toHaveAttribute('href', '/login');
  });

  it('offers resend for expired links and starts a cooldown', async () => {
    patientApiMock.override('POST', '/auth/patient/email/verify', () => ({ status: 400, data: { code: 'InvalidOrExpiredVerificationToken' } }));
    patientApiMock.override('POST', '/auth/patient/email/resend-verification', () => ({}));
    open('/verify-email?token=expired');
    fireEvent.click(screen.getByRole('button', { name: 'Xác nhận địa chỉ email' }));
    await screen.findByRole('alert');
    fill(/Email đã đăng ký/, 'patient@example.com');
    fireEvent.click(screen.getByRole('button', { name: /Gửi lại email/ }));
    expect(await screen.findByText(/Nếu tài khoản cần xác nhận/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Gửi lại email/ })).toBeDisabled();
  });

  it('offers resend after login receives EmailNotConfirmed', async () => {
    patientApiMock.override('POST', '/auth/patient/login', () => ({ status: 403, data: { code: 'EmailNotConfirmed' } }));
    open('/login');
    fill(/Tên đăng nhập/, 'patient');
    fill(/Mật khẩu/, 'password-123');
    fireEvent.click(screen.getByRole('button', { name: /Đăng nhập/ }));
    fireEvent.click(await screen.findByRole('link', { name: /Gửi lại email/ }));
    expect(await screen.findByLabelText('Email đã đăng ký')).toBeInTheDocument();
  });
});
