import React from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { useAuth } from '../../context/AuthContext';
import { returnPath } from '../../utils/authRedirect';
import GoogleButton from './GoogleButton';
import PhoneOtp from './PhoneOtp';
import '../../pages/AuthPage.css';

const COPY = {
  register: {
    title: 'Create account', sub: 'Sign up with Google or your mobile number', otp: 'Verify & sign up',
    greet: (u) => `Welcome, ${u.name}!`, question: 'Already have an account?', link: '/login', linkText: 'Log in',
  },
  login: {
    title: 'Welcome back', sub: 'Log in with Google or your mobile number', otp: 'Verify & log in',
    greet: (u) => `Welcome back, ${u.name}!`, question: "Don't have an account?", link: '/register', linkText: 'Sign up',
  },
};

/** Storefront sign-up and log-in: Google or mobile OTP, then back to the previous page. */
export default function PhoneGoogleAuth({ mode }) {
  const { signInWithFirebaseToken } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const copy = COPY[mode];

  const done = (user) => {
    toast.success(copy.greet(user));
    navigate(returnPath(location), { replace: true });
  };

  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="auth-header">
          <span className="auth-logo display">🏺</span>
          <h1 className="auth-title display">{copy.title}</h1>
          <p className="auth-sub">{copy.sub}</p>
        </div>
        <GoogleButton onSignedIn={done} />
        <div className="auth-divider">or</div>
        <PhoneOtp submitLabel={copy.otp} onVerified={async (idToken) => done(await signInWithFirebaseToken(idToken))} />
        <p className="auth-switch">{copy.question} <Link to={copy.link} state={location.state}>{copy.linkText}</Link></p>
      </div>
    </div>
  );
}
