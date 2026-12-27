import React from 'react';
import { useAuth } from '../context/AuthContext';
import PhoneGoogleAuth from '../components/auth/PhoneGoogleAuth';
import EmailLoginPage from './EmailLoginPage';

export default function LoginPage() {
  const { firebaseEnabled } = useAuth();
  // Google and OTP need Firebase; without it (local development) use email.
  return firebaseEnabled ? <PhoneGoogleAuth mode="login" /> : <EmailLoginPage />;
}
