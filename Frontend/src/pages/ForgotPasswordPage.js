import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { useAuth } from '../context/AuthContext';
import { authErrorMessage } from '../api/firebase';
import './AuthPage.css';

export default function ForgotPasswordPage() {
  const { requestPasswordReset } = useAuth();
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!email) { toast.error('Enter your email'); return; }
    setLoading(true);
    try {
      // Sends the reset email from whichever system holds this account's
      // password (Firebase or the original sign-in). Never both.
      await requestPasswordReset(email.trim());
      setSent(true);
    } catch (err) {
      toast.error(authErrorMessage(err, 'Failed. Try again.'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="auth-header">
          <span className="auth-logo display">🏺</span>
          <h1 className="auth-title display">{sent ? 'Email sent!' : 'Reset password'}</h1>
          <p className="auth-sub">
            {sent
              ? `If an account exists for ${email}, we've sent it a reset link. If you signed up with Google or your mobile number, sign in that way instead.`
              : "Enter your email and we'll send a reset link"}
          </p>
        </div>
        {!sent && (
          <form onSubmit={handleSubmit} className="auth-form">
            <div className="form-group">
              <label className="form-label">Email</label>
              <input type="email" className="form-input" placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            <button type="submit" className="btn btn-primary auth-submit" disabled={loading}>
              {loading ? 'Sending…' : 'Send Reset Link'}
            </button>
          </form>
        )}
        <p className="auth-switch"><Link to="/login/email">Back to Sign In</Link></p>
      </div>
    </div>
  );
}
