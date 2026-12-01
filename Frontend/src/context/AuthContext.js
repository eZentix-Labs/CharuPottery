import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import api from '../api/axios';
import { firebaseEnabled, loadFirebaseAuth, firebaseSignOut } from '../api/firebase';

const AuthContext = createContext(null);

// Sign-up details typed on the register page are kept until the customer has
// verified their email and signs in for the first time (that is when the
// server creates the account). Same browser only; otherwise they can add a
// mobile number later in Profile.
const PENDING_KEY = 'charu.pendingSignup';
const savePending = (v) => { try { localStorage.setItem(PENDING_KEY, JSON.stringify(v)); } catch {} };
const takePending = (email) => {
  try {
    const v = JSON.parse(localStorage.getItem(PENDING_KEY) || 'null');
    if (v && email && v.email === String(email).toLowerCase()) {
      localStorage.removeItem(PENDING_KEY);
      return v;
    }
  } catch {}
  return null;
};

// Firebase "wrong email or password" codes. Customers who registered before
// Firebase was introduced only exist in the legacy API, so these fall back to it.
const FIREBASE_BAD_CREDENTIAL = ['auth/invalid-credential', 'auth/user-not-found', 'auth/wrong-password', 'auth/invalid-login-credentials'];

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  const fetchMe = useCallback(async () => {
    try {
      const { data } = await api.get('/auth/me');
      setUser(data.data);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchMe();
  }, [fetchMe]);

  const startSession = (data) => {
    if (data.accessToken) localStorage.setItem('accessToken', data.accessToken);
    setUser(data.user);
    fetchMe(); // full profile incl. addresses and authMethods
    return data.user;
  };

  // Legacy email/password (also used by the admin sign-in).
  const login = async (email, password) => {
    const { data } = await api.post('/auth/login', { email, password });
    return startSession(data);
  };

  const register = async (name, email, password, extra = {}) => {
    const { data } = await api.post('/auth/register', { name, email, password, ...extra });
    return startSession(data);
  };

  /** Exchanges a Firebase ID token for the app session, then drops the Firebase session. */
  const signInWithFirebaseToken = async (idToken, profile = {}) => {
    try {
      const { data } = await api.post('/auth/firebase', { idToken, ...profile });
      return startSession(data);
    } finally {
      firebaseSignOut();
    }
  };

  /** Admin phone-OTP sign-in: exchanges a verified Firebase phone token for the 12-hour admin session. */
  const signInAdminWithPhoneToken = async (idToken) => {
    try {
      const { data } = await api.post('/auth/admin/phone/login', { idToken });
      return startSession(data);
    } finally {
      firebaseSignOut(); // local Firebase session only; nothing is revoked server-side
    }
  };

  /**
   * Storefront email/password sign-in. Firebase first; if Firebase does not
   * know the email/password, the legacy API is tried (pre-Firebase accounts).
   * Throws { code: 'EMAIL_NOT_VERIFIED', resend() } for unverified Firebase accounts.
   */
  const loginWithEmail = async (email, password) => {
    if (!firebaseEnabled) return login(email, password);
    const { auth, sdk } = await loadFirebaseAuth();
    let cred;
    try {
      cred = await sdk.signInWithEmailAndPassword(auth, email, password);
    } catch (err) {
      if (FIREBASE_BAD_CREDENTIAL.includes(err.code)) return login(email, password);
      throw err;
    }
    if (!cred.user.emailVerified) {
      const fbUser = cred.user;
      const e = new Error('Please verify your email address first. Check your inbox for the verification link.');
      e.code = 'EMAIL_NOT_VERIFIED';
      e.resend = async () => {
        try { await sdk.sendEmailVerification(fbUser); } finally { firebaseSignOut(); }
      };
      throw e;
    }
    const idToken = await cred.user.getIdToken();
    const pending = takePending(cred.user.email);
    return signInWithFirebaseToken(idToken, pending ? { name: pending.name, phone: pending.phone, whatsappOptIn: pending.whatsappOptIn } : {});
  };

  /**
   * Storefront registration. With Firebase: creates the Firebase account and
   * sends the verification email; the app account is created on first
   * sign-in after verification. Returns { verificationSent: true }.
   * Without Firebase: legacy registration (signs in immediately).
   */
  const registerWithEmail = async (name, email, password, extra = {}) => {
    if (!firebaseEnabled) {
      const u = await register(name, email, password, extra);
      return { user: u, verificationSent: false };
    }
    const { auth, sdk } = await loadFirebaseAuth();
    const cred = await sdk.createUserWithEmailAndPassword(auth, email, password);
    try {
      await sdk.updateProfile(cred.user, { displayName: name });
      await sdk.sendEmailVerification(cred.user);
    } finally {
      firebaseSignOut();
    }
    savePending({ email: String(email).toLowerCase(), name, phone: extra.phone, whatsappOptIn: extra.whatsappOptIn === true });
    return { verificationSent: true };
  };

  const loginWithGoogle = async () => {
    const { auth, sdk } = await loadFirebaseAuth();
    const provider = new sdk.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    const cred = await sdk.signInWithPopup(auth, provider);
    const idToken = await cred.user.getIdToken();
    return signInWithFirebaseToken(idToken);
  };

  /** Password reset for both kinds of accounts (only one of them sends an email). */
  const requestPasswordReset = async (email) => {
    const tasks = [api.post('/auth/forgot-password', { email })];
    if (firebaseEnabled) {
      tasks.push(
        loadFirebaseAuth().then(({ auth, sdk }) => sdk.sendPasswordResetEmail(auth, email)).catch((err) => {
          // Unknown email must look identical to a known one (no enumeration).
          if (err.code === 'auth/user-not-found') return null;
          throw err;
        })
      );
    }
    const [legacy, firebase] = await Promise.allSettled(tasks);
    // Firebase answers "ok" even for unknown emails (no enumeration), so its
    // success cannot hide a real server failure: a 5xx/network error from the
    // legacy reset (e.g. email delivery down) is always reported.
    if (legacy.status === 'rejected') {
      const status = legacy.reason?.response?.status;
      if (!status || status >= 500 || !firebase || firebase.status === 'rejected') throw legacy.reason;
    }
    if (firebase && firebase.status === 'rejected') throw firebase.reason;
  };

  /** Links a just-verified Firebase identity (e.g. phone OTP) to the signed-in customer. */
  const linkFirebaseIdentity = async (idToken) => {
    try {
      const { data } = await api.post('/auth/firebase/link', { idToken });
      await fetchMe();
      return data.data;
    } finally {
      firebaseSignOut();
    }
  };

  const logout = async () => {
    try { await api.post('/auth/logout'); } catch {}
    firebaseSignOut();
    localStorage.removeItem('accessToken');
    setUser(null);
  };

  const updateUser = (updated) => setUser((prev) => ({ ...prev, ...updated }));

  return (
    <AuthContext.Provider
      value={{
        user, loading, login, register, logout, updateUser, fetchMe,
        firebaseEnabled, loginWithEmail, registerWithEmail, loginWithGoogle,
        signInWithFirebaseToken, signInAdminWithPhoneToken, linkFirebaseIdentity, requestPasswordReset,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
};
