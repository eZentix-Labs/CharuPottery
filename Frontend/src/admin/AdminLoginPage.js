import React, { useEffect, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import api from '../api/axios';
import { useAuth } from '../context/AuthContext';
import { authErrorMessage } from '../api/firebase';
import PhoneOtp from '../components/auth/PhoneOtp';
import '../pages/AuthPage.css';

/**
 * Admin-only sign in. Customer accounts are refused here.
 *
 * The backend decides which methods are offered (ADMIN_AUTH_MODE):
 *   legacy  email + password (default, unchanged)
 *   both    email + password, or mobile OTP
 *   phone   mobile OTP only
 * The admin types the mobile number; the server approves it BEFORE Firebase
 * sends an SMS and re-verifies everything when the OTP is exchanged for a
 * session. Admin access is always decided server-side by role.
 */
export default function AdminLoginPage() {
  const { user, loginWithEmail, signInAdminWithPhoneToken, logout } = useAuth();
  const navigate = useNavigate();
  const [mode, setMode] = useState(null); // null while loading
  const [method, setMethod] = useState('password');
  const [form, setForm] = useState({ email: '', password: '' });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    api.get('/auth/admin/mode')
      .then(({ data }) => {
        if (!alive) return;
        const m = data.phoneEnabled ? data.mode : 'legacy'; // phone needs a configured number
        setMode(m);
        setMethod(m === 'phone' ? 'phone' : 'password');
      })
      .catch(() => { if (alive) setMode('legacy'); });
    return () => { alive = false; };
  }, []);

  if (user?.role === 'admin') return <Navigate to="/admin" replace />;

  const submit = async (e) => {
    e.preventDefault();
    if (!form.email || !form.password) { setError('Email and password are required'); return; }
    setLoading(true);
    setError('');
    try {
      const u = await loginWithEmail(form.email, form.password);
      if (u?.role !== 'admin') {
        await logout();
        setError('This account does not have admin access.');
        return;
      }
      toast.success('Signed in');
      navigate('/admin', { replace: true });
    } catch (err) {
      setError(err?.code === 'EMAIL_NOT_VERIFIED' ? err.message : authErrorMessage(err, 'Sign in failed'));
    } finally {
      setLoading(false);
    }
  };

  // Server approval of the typed number, before Firebase is asked to send an SMS.
  const approvePhone = async (e164) => { await api.post('/auth/admin/phone/eligibility', { phone: e164 }); };

  const onPhoneVerified = async (idToken) => {
    const u = await signInAdminWithPhoneToken(idToken);
    if (u?.role !== 'admin') { await logout(); throw new Error('This account does not have admin access.'); }
    toast.success('Signed in');
    navigate('/admin', { replace: true });
  };

  const showPassword = mode === 'legacy' || (mode === 'both' && method === 'password');
  const showPhone = mode === 'phone' || (mode === 'both' && method === 'phone');

  return (
    <div className="auth-page admin-auth">
      <div className="auth-card">
        <div className="auth-header">
          <span className="auth-logo display">🏺</span>
          <h1 className="auth-title display">Charu Pottery Admin</h1>
          <p className="auth-sub">Staff sign in</p>
        </div>

        {mode === null && <p className="auth-note" role="status">Loading…</p>}

        {mode === 'both' && (
          <div className="auth-tabs" role="tablist" aria-label="Sign-in method">
            <button type="button" role="tab" className="auth-tab" aria-selected={method === 'password'} onClick={() => { setMethod('password'); setError(''); }}>Password</button>
            <button type="button" role="tab" className="auth-tab" aria-selected={method === 'phone'} onClick={() => { setMethod('phone'); setError(''); }}>Mobile OTP</button>
          </div>
        )}

        {showPassword && (
          <form onSubmit={submit} className="auth-form" noValidate>
            <div className="form-group">
              <label className="form-label" htmlFor="admin-email">Email</label>
              <input id="admin-email" type="email" autoComplete="username" className="form-input" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="admin-password">Password</label>
              <input id="admin-password" type="password" autoComplete="current-password" className="form-input" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
            </div>
            {error && <p className="form-error" role="alert">{error}</p>}
            <button className="btn btn-primary" style={{ width: '100%' }} disabled={loading}>{loading ? 'Signing in…' : 'Sign in'}</button>
          </form>
        )}

        {showPhone && (
          <PhoneOtp submitLabel="Verify & sign in" beforeSend={approvePhone} onVerified={onPhoneVerified} />
        )}
      </div>
    </div>
  );
}
