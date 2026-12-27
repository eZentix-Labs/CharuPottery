import React, { useState } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import toast from 'react-hot-toast';
import { authErrorMessage } from '../api/firebase';
import GoogleButton from '../components/auth/GoogleButton';
import PhoneOtp from '../components/auth/PhoneOtp';
import { returnPath } from '../utils/authRedirect';
import './AuthPage.css';

export default function EmailLoginPage() {
  const { loginWithEmail, signInWithFirebaseToken, firebaseEnabled } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const from = returnPath(location);
  const [method, setMethod] = useState(location.state?.method === 'phone' ? 'phone' : 'email'); // email | phone
  const [form, setForm] = useState({ email: location.state?.email || '', password: '' });
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState({});
  const [unverified, setUnverified] = useState(null); // { resend }
  const [notice, setNotice] = useState(location.state?.notice || '');

  const done = (user) => {
    toast.success(`Welcome back, ${user.name}!`);
    // Admins use the separate admin app; the storefront login keeps them on the store.
    navigate(from, { replace: true });
  };

  const validate = () => {
    const e = {};
    if (!form.email) e.email = 'Email is required';
    if (!form.password) e.password = 'Password is required';
    return e;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const e2 = validate();
    if (Object.keys(e2).length) { setErrors(e2); return; }
    setLoading(true);
    setUnverified(null);
    setNotice('');
    try {
      done(await loginWithEmail(form.email.trim(), form.password));
    } catch (err) {
      if (err.code === 'EMAIL_NOT_VERIFIED') {
        setUnverified({ resend: err.resend });
      } else {
        toast.error(authErrorMessage(err, 'Login failed'));
      }
    } finally {
      setLoading(false);
    }
  };

  const resend = async () => {
    try {
      await unverified.resend();
      setUnverified(null);
      setNotice(`We've sent a new verification link to ${form.email}. Open it, then sign in here.`);
    } catch (err) {
      toast.error(authErrorMessage(err, 'Could not resend the email. Please try again later.'));
    }
  };

  const set = (key, val) => { setForm({ ...form, [key]: val }); setErrors({ ...errors, [key]: '' }); };

  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="auth-header">
          <span className="auth-logo display">🏺</span>
          <h1 className="auth-title display">Welcome back</h1>
          <p className="auth-sub">Sign in to your CHARU account</p>
        </div>

        {notice && <div className="auth-notice" role="status">{notice}</div>}
        {unverified && (
          <div className="auth-notice" role="alert">
            Please verify your email address first. Check your inbox for the verification link.{' '}
            <button type="button" className="link-button" onClick={resend}>Resend link</button>
          </div>
        )}

        {firebaseEnabled && (
          <>
            <GoogleButton onSignedIn={done} />
            <div className="auth-divider">or</div>
            <div className="auth-tabs" role="tablist" aria-label="Sign-in method">
              <button type="button" role="tab" className="auth-tab" aria-selected={method === 'email'} onClick={() => setMethod('email')}>Email</button>
              <button type="button" role="tab" className="auth-tab" aria-selected={method === 'phone'} onClick={() => setMethod('phone')}>Mobile OTP</button>
            </div>
          </>
        )}

        {method === 'phone' && firebaseEnabled ? (
          <PhoneOtp submitLabel="Verify & sign in" onVerified={async (idToken) => done(await signInWithFirebaseToken(idToken))} />
        ) : (
          <form onSubmit={handleSubmit} className="auth-form" noValidate>
            <div className="form-group">
              <label className="form-label" htmlFor="login-email">Email</label>
              <input
                id="login-email"
                type="email"
                autoComplete="email"
                className={`form-input${errors.email ? ' error' : ''}`}
                placeholder="you@example.com"
                value={form.email}
                onChange={(e) => set('email', e.target.value)}
              />
              {errors.email && <span className="form-error">{errors.email}</span>}
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="login-password">Password</label>
              <input
                id="login-password"
                type="password"
                autoComplete="current-password"
                className={`form-input${errors.password ? ' error' : ''}`}
                placeholder="••••••••"
                value={form.password}
                onChange={(e) => set('password', e.target.value)}
              />
              {errors.password && <span className="form-error">{errors.password}</span>}
            </div>
            <div className="auth-forgot">
              <Link to="/forgot-password">Forgot password?</Link>
            </div>
            <button type="submit" className="btn btn-primary auth-submit" disabled={loading}>
              {loading ? 'Signing in…' : 'Sign In'}
            </button>
          </form>
        )}
        <p className="auth-switch">
          Don't have an account? <Link to="/register">Create one</Link>
        </p>
      </div>
    </div>
  );
}
