import React from 'react';
import { useAuth } from '../context/AuthContext';
import PhoneGoogleAuth from '../components/auth/PhoneGoogleAuth';
import EmailRegisterPage from './EmailRegisterPage';

export default function RegisterPage() {
  const { firebaseEnabled } = useAuth();
  return firebaseEnabled ? <PhoneGoogleAuth mode="register" /> : <EmailRegisterPage />;
}
