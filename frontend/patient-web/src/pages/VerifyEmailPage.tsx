import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import axios from 'axios';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { apiClient } from '../api/client';

const buttonClass = 'rounded-xl bg-primary px-4 py-3 text-sm font-semibold text-white disabled:opacity-50';

function VerificationCard({ title, children }: { title: string; children: ReactNode }) {
  return <main className="min-h-screen bg-surface grid place-items-center p-5">
    <section className="w-full max-w-md rounded-2xl bg-white border border-outline-variant/50 p-7 shadow-sm space-y-5">
      <h1 className="text-2xl font-bold text-on-surface">{title}</h1>
      {children}
      <Link className="block text-sm text-primary font-semibold underline" to="/login">Về đăng nhập</Link>
    </section>
  </main>;
}

function ResendForm({ initialEmail = '', resendAfter = 0 }) {
  const [email, setEmail] = useState(initialEmail);
  const [until, setUntil] = useState(resendAfter);
  const [now, setNow] = useState(Date.now);
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState('');
  const remaining = Math.max(0, Math.ceil((until - now) / 1000));
  const coolingDown = remaining > 0;

  useEffect(() => {
    if (!coolingDown) return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [coolingDown]);

  async function resend(event: FormEvent) {
    event.preventDefault();
    if (sending || coolingDown) return;
    setSending(true);
    setMessage('');
    try {
      await apiClient.post('/auth/patient/email/resend-verification', { email: email.trim() });
      const sentAt = Date.now();
      setNow(sentAt);
      setUntil(sentAt + 60_000);
      setMessage('Nếu tài khoản cần xác nhận, bạn sẽ nhận được email hướng dẫn.');
    } catch (error) {
      setMessage(axios.isAxiosError(error) && error.response?.status === 429
        ? 'Bạn đã gửi nhiều yêu cầu. Vui lòng thử lại sau một phút.'
        : 'Chưa thể gửi yêu cầu. Vui lòng thử lại.');
    } finally {
      setSending(false);
    }
  }

  return <form onSubmit={resend} className="space-y-3">
    <label className="block text-sm font-semibold" htmlFor="verificationEmail">Email đã đăng ký</label>
    <input id="verificationEmail" className="w-full rounded-xl border border-outline-variant px-3 py-2"
      type="email" autoComplete="email" maxLength={256} required value={email} onChange={e => setEmail(e.target.value)} />
    <button className={buttonClass} disabled={sending || coolingDown}>
      {sending ? 'Đang gửi…' : 'Gửi lại email xác nhận'}{coolingDown && ` (${remaining}s)`}
    </button>
    {message && <p role="status">{message}</p>}
  </form>;
}

export function VerifyEmailPendingPage() {
  const { state } = useLocation();
  return <VerificationCard title="Chờ xác nhận email">
    <p>Kiểm tra hộp thư đến và mục Spam trong Gmail{state?.email ? ` của ${state.email}` : ''}.
      {' '}Mở thư từ Smart Healthcare để xác nhận tài khoản.</p>
    <ResendForm initialEmail={state?.email} resendAfter={state?.resendAfter} />
  </VerificationCard>;
}

export function VerifyEmailPage() {
  const [params] = useSearchParams();
  const token = params.get('token');
  return <VerifyToken key={token} token={token} />;
}

function VerifyToken({ token }: { token: string | null }) {
  const [status, setStatus] = useState<'ready' | 'verifying' | 'success' | 'invalid' | 'error'>(token ? 'ready' : 'invalid');
  async function verify() {
    setStatus('verifying');
    try {
      await apiClient.post('/auth/patient/email/verify', { token });
      setStatus('success');
    } catch (error) {
      const invalid = axios.isAxiosError(error) &&
        error.response?.data?.code === 'InvalidOrExpiredVerificationToken';
      setStatus(invalid ? 'invalid' : 'error');
    }
  }

  return <VerificationCard title="Xác nhận email">
    {status === 'invalid' ? <>
      <p role="alert">Liên kết đã hết hạn hoặc không còn hiệu lực. Bạn có thể yêu cầu liên kết mới.</p>
      <ResendForm />
    </> : status === 'success' ? <p role="status">Email đã được xác nhận. Bạn có thể đăng nhập ngay.</p> : <>
      <p role="status">{status === 'error' ? 'Chưa thể kết nối tới máy chủ. Vui lòng thử lại.'
        : 'Nhấn nút bên dưới để xác nhận email cho tài khoản bệnh nhân của bạn.'}</p>
      <button className={buttonClass} onClick={verify} disabled={status === 'verifying'}>
        {status === 'verifying' ? 'Đang xác nhận…' : 'Xác nhận địa chỉ email'}
      </button>
    </>}
  </VerificationCard>;
}
