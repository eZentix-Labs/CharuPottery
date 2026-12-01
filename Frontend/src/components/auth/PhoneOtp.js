import React, { useEffect, useRef, useState } from 'react';
import { loadFirebaseAuth, toIndianE164, authErrorMessage } from '../../api/firebase';

const RESEND_SECONDS = 30;

/**
 * Two-step mobile verification with Firebase phone auth (invisible reCAPTCHA).
 * Calls onVerified(idToken) once the SMS code is confirmed; the parent decides
 * whether that token signs in (POST /auth/firebase) or links (…/firebase/link).
 * onVerified may throw — its message is shown here.
 */
export default function PhoneOtp({ submitLabel = 'Verify & continue', initialPhone = '', onVerified, beforeSend }) {
  const [step, setStep] = useState('phone'); // phone | code
  const [phone, setPhone] = useState(initialPhone.replace(/^\+91/, ''));
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [wait, setWait] = useState(0);
  const confirmation = useRef(null);
  const verifier = useRef(null);
  const holder = useRef(null);

  useEffect(() => {
    if (!wait) return undefined;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  // Clear the reCAPTCHA widget when leaving the page.
  useEffect(() => () => { try { verifier.current?.clear(); } catch {} verifier.current = null; }, []);

  const resetVerifier = () => {
    try { verifier.current?.clear(); } catch {}
    verifier.current = null;
  };

  const sendCode = async (e) => {
    e?.preventDefault();
    setError('');
    const e164 = toIndianE164(phone);
    if (!e164) { setError('Please enter a valid 10-digit Indian mobile number.'); return; }
    setBusy(true);
    try {
      // Optional gate (admin sign-in): the server must approve this number
      // BEFORE Firebase sends an SMS. A throw here stops the send.
      if (beforeSend) await beforeSend(e164);
      const { auth, sdk } = await loadFirebaseAuth();
      if (!verifier.current) {
        // A fresh element each time: a cleared verifier cannot reuse its container.
        holder.current.innerHTML = '';
        const el = document.createElement('div');
        holder.current.appendChild(el);
        verifier.current = new sdk.RecaptchaVerifier(auth, el, { size: 'invisible' });
      }
      confirmation.current = await sdk.signInWithPhoneNumber(auth, e164, verifier.current);
      setStep('code');
      setCode('');
      setWait(RESEND_SECONDS);
    } catch (err) {
      resetVerifier();
      setError(authErrorMessage(err, 'Could not send the code. Please try again.'));
    } finally {
      setBusy(false);
    }
  };

  const confirmCode = async (e) => {
    e.preventDefault();
    setError('');
    if (!/^[0-9]{6}$/.test(code)) { setError('Please enter the 6-digit code from the SMS.'); return; }
    setBusy(true);
    try {
      const cred = await confirmation.current.confirm(code);
      const idToken = await cred.user.getIdToken();
      await onVerified(idToken);
    } catch (err) {
      setError(authErrorMessage(err, 'Verification failed. Please try again.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="phone-otp">
      {step === 'phone' ? (
        <form onSubmit={sendCode} className="auth-form" noValidate>
          <div className="form-group">
            <label className="form-label" htmlFor="otp-phone">Mobile number</label>
            <div className="phone-input">
              <span className="phone-prefix" aria-hidden="true">+91</span>
              <input
                id="otp-phone"
                type="tel"
                inputMode="numeric"
                autoComplete="tel-national"
                className={`form-input${error ? ' error' : ''}`}
                placeholder="10-digit mobile number"
                value={phone}
                onChange={(ev) => { setPhone(ev.target.value); setError(''); }}
                aria-describedby={error ? 'otp-error' : undefined}
              />
            </div>
          </div>
          {error && <span className="form-error" id="otp-error" role="alert">{error}</span>}
          <button type="submit" className="btn btn-primary auth-submit" disabled={busy}>
            {busy ? 'Sending code…' : 'Send OTP'}
          </button>
        </form>
      ) : (
        <form onSubmit={confirmCode} className="auth-form" noValidate>
          <p className="auth-note">
            We sent a 6-digit code to <strong>+91 {toIndianE164(phone).slice(3)}</strong>.{' '}
            <button type="button" className="link-button" onClick={() => { setStep('phone'); setError(''); resetVerifier(); }}>Change number</button>
          </p>
          <div className="form-group">
            <label className="form-label" htmlFor="otp-code">Verification code</label>
            <input
              id="otp-code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              className={`form-input otp-code${error ? ' error' : ''}`}
              placeholder="••••••"
              value={code}
              onChange={(ev) => { setCode(ev.target.value.replace(/\D/g, '')); setError(''); }}
              aria-describedby={error ? 'otp-error' : undefined}
              autoFocus
            />
          </div>
          {error && <span className="form-error" id="otp-error" role="alert">{error}</span>}
          <button type="submit" className="btn btn-primary auth-submit" disabled={busy}>
            {busy ? 'Verifying…' : submitLabel}
          </button>
          <p className="auth-note">
            Didn't get it?{' '}
            {wait > 0 ? <span>Resend in {wait}s</span> : <button type="button" className="link-button" onClick={sendCode} disabled={busy}>Resend code</button>}
          </p>
        </form>
      )}
      <div ref={holder} />
    </div>
  );
}
