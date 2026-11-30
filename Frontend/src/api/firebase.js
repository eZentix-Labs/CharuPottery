/**
 * Firebase Authentication — browser side (storefront only).
 *
 * Firebase is used ONLY to prove who the customer is (email/password,
 * Google or phone OTP). The resulting Firebase ID token is exchanged once at
 * POST /auth/firebase for the app's normal session (httpOnly cookies + access
 * token), after which the Firebase user is signed out again. Firebase state is
 * kept in memory only, so no Firebase tokens are left in browser storage.
 *
 * The SDK is loaded lazily (separate chunk) so pages that never sign in do not
 * pay for it. If the REACT_APP_FIREBASE_* variables are missing, Firebase is
 * disabled and the storefront falls back to the legacy email/password API.
 *
 * The web config below is public by design (it identifies the project; it is
 * not a credential). Security comes from server-side token verification.
 */

const config = {
  apiKey: process.env.REACT_APP_FIREBASE_API_KEY,
  authDomain: process.env.REACT_APP_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.REACT_APP_FIREBASE_PROJECT_ID,
  appId: process.env.REACT_APP_FIREBASE_APP_ID,
  messagingSenderId: process.env.REACT_APP_FIREBASE_MESSAGING_SENDER_ID,
};

export const firebaseEnabled = !!(config.apiKey && config.authDomain && config.projectId && config.appId);

let authPromise = null;

/** Returns { auth, sdk } where sdk is the firebase/auth module. */
export function loadFirebaseAuth() {
  if (!firebaseEnabled) return Promise.reject(Object.assign(new Error('Firebase is not configured'), { code: 'app/not-configured' }));
  if (!authPromise) {
    authPromise = Promise.all([import('firebase/app'), import('firebase/auth')])
      .then(([appSdk, sdk]) => {
        const app = appSdk.getApps().find((a) => a.name === 'charu-storefront') || appSdk.initializeApp(config, 'charu-storefront');
        let auth;
        try {
          auth = sdk.initializeAuth(app, {
            persistence: sdk.inMemoryPersistence,
            popupRedirectResolver: sdk.browserPopupRedirectResolver,
          });
        } catch {
          auth = sdk.getAuth(app); // already initialised (hot reload)
        }
        auth.useDeviceLanguage();
        return { auth, sdk };
      })
      .catch((err) => {
        authPromise = null; // allow a retry (e.g. chunk failed to load offline)
        throw err;
      });
  }
  return authPromise;
}

/** Ends the in-memory Firebase session after the app session has been issued. */
export async function firebaseSignOut() {
  if (!firebaseEnabled || !authPromise) return;
  try {
    const { auth, sdk } = await authPromise;
    await sdk.signOut(auth);
  } catch {
    /* best-effort */
  }
}

/** E.164 Indian mobile from user input ("98765 43210", "+919876543210"…), or ''. */
export function toIndianE164(input) {
  const digits = String(input || '').replace(/[\s()-]/g, '');
  const m = digits.match(/^(?:\+91|91|0)?([6-9][0-9]{9})$/);
  return m ? `+91${m[1]}` : '';
}

const MESSAGES = {
  'auth/invalid-email': 'Please enter a valid email address.',
  'auth/missing-password': 'Please enter your password.',
  'auth/weak-password': 'Please choose a stronger password (at least 8 characters, with a letter and a number).',
  'auth/password-does-not-meet-requirements': 'Please choose a stronger password (at least 8 characters, with a letter and a number).',
  'auth/email-already-in-use': 'An account with this email already exists. Please sign in instead.',
  'auth/invalid-credential': 'Incorrect email or password.',
  'auth/wrong-password': 'Incorrect email or password.',
  'auth/user-not-found': 'Incorrect email or password.',
  'auth/user-disabled': 'This account has been disabled. Please contact us.',
  'auth/too-many-requests': 'Too many attempts. Please wait a few minutes and try again.',
  'auth/network-request-failed': 'Network problem. Check your connection and try again.',
  'auth/popup-blocked': 'Your browser blocked the Google sign-in window. Please allow pop-ups for this site and try again.',
  'auth/unauthorized-domain': 'Google sign-in is not enabled for this web address yet.',
  'auth/operation-not-allowed': 'This sign-in method is not enabled yet.',
  'auth/account-exists-with-different-credential': 'This email is already registered with another sign-in method. Please use that method.',
  'auth/invalid-phone-number': 'Please enter a valid 10-digit Indian mobile number.',
  'auth/missing-phone-number': 'Please enter your mobile number.',
  'auth/quota-exceeded': 'We cannot send more codes right now. Please try again later or use email sign-in.',
  'auth/captcha-check-failed': 'Security check failed. Please refresh the page and try again.',
  'auth/invalid-app-credential': 'Security check failed. Please refresh the page and try again.',
  'auth/invalid-verification-code': 'That code is not correct. Please check the SMS and try again.',
  'auth/code-expired': 'That code has expired. Please request a new one.',
  'auth/missing-verification-code': 'Please enter the 6-digit code.',
  'auth/billing-not-enabled': 'SMS sign-in is not available yet. Please use email or Google.',
  'auth/requires-recent-login': 'Please sign in again and retry.',
  'app/not-configured': 'This sign-in method is not available right now.',
};

/** Customer-facing message for a Firebase or API error. Never exposes internals. */
export function authErrorMessage(err, fallback = 'Something went wrong. Please try again.') {
  if (err && err.response) return err.response.data?.message || fallback;
  const code = err && err.code;
  if (code && MESSAGES[code]) return MESSAGES[code];
  if (err && /Loading chunk|ChunkLoadError/.test(String(err.message || err.name))) return 'Network problem. Check your connection and try again.';
  return fallback;
}

/** True for user-initiated cancellations that should not show an error. */
export function isUserCancel(err) {
  const code = err && err.code;
  return code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request' || code === 'auth/user-cancelled';
}
