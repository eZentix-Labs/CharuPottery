/**
 * Firebase Admin SDK — used ONLY to verify Firebase ID tokens sent by the
 * storefront and to revoke Firebase sessions on logout. The Admin SDK never
 * runs in the browser and its credentials never leave the server.
 *
 * Configuration (first match wins; see docs/charu-pottery/firebase-auth.md):
 *   1. FIREBASE_SERVICE_ACCOUNT_BASE64  base64 of the service-account JSON
 *   2. GOOGLE_APPLICATION_CREDENTIALS   path to the JSON file, kept OUTSIDE the
 *                                       repository (Render: a Secret File, e.g.
 *                                       /etc/secrets/firebase-admin.json)
 * FIREBASE_PROJECT_ID is required and must match the credential's project_id,
 * so a key for the wrong project is refused at start-up instead of silently
 * accepting another project's tokens.
 *
 * If Firebase is not configured the API still runs (legacy email/password
 * login keeps working) and the Firebase endpoints answer 503.
 */
const fs = require('fs');
const logger = require('../utils/logger');

let cachedAuth; // undefined = not initialised yet, null = not configured
let override = null; // test seam

function loadServiceAccount() {
  if (process.env.FIREBASE_SERVICE_ACCOUNT_BASE64) {
    const json = Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_BASE64, 'base64').toString('utf8');
    return JSON.parse(json);
  }
  const p = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (p) {
    if (!fs.existsSync(p)) throw new Error('GOOGLE_APPLICATION_CREDENTIALS points to a file that does not exist.');
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  }
  return null;
}

function initFirebaseAuth() {
  const projectId = process.env.FIREBASE_PROJECT_ID;
  if (!projectId) return null;

  // Required lazily so that environments without Firebase pay no cost.
  // eslint-disable-next-line global-require
  const { initializeApp, getApps, cert } = require('firebase-admin/app');
  // eslint-disable-next-line global-require
  const { getAuth } = require('firebase-admin/auth');

  const sa = loadServiceAccount();
  if (!sa) {
    throw new Error('FIREBASE_PROJECT_ID is set but no service-account credential was provided.');
  }
  if (sa.project_id !== projectId) {
    throw new Error('The Firebase service-account belongs to a different project than FIREBASE_PROJECT_ID.');
  }
  const existing = getApps().find((a) => a.name === 'charu-auth');
  const app = existing || initializeApp({ credential: cert(sa), projectId }, 'charu-auth');
  return getAuth(app);
}

/** Returns the Firebase Auth admin client, or null when Firebase is not configured. */
function getFirebaseAuth() {
  if (override) return override;
  if (cachedAuth !== undefined) return cachedAuth;
  try {
    cachedAuth = initFirebaseAuth();
    if (cachedAuth) logger.info('firebase.admin_ready', { projectId: process.env.FIREBASE_PROJECT_ID });
  } catch (err) {
    // Never log the credential itself — only the reason.
    logger.error('firebase.admin_init_failed', { reason: err.message });
    cachedAuth = null;
  }
  return cachedAuth;
}

/** Test seam: inject a fake { verifyIdToken, revokeRefreshTokens }. Pass null to reset. */
function setFirebaseAuthForTests(fake) {
  if (process.env.NODE_ENV !== 'test') throw new Error('setFirebaseAuthForTests is for tests only');
  override = fake;
  cachedAuth = undefined;
}

module.exports = { getFirebaseAuth, setFirebaseAuthForTests };
