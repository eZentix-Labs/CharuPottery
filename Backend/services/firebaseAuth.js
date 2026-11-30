/**
 * Firebase sign-in → Charu Pottery customer account.
 *
 * The browser signs in with Firebase (email/password, Google or phone OTP)
 * and sends the resulting Firebase ID token. This service verifies the token
 * with the Admin SDK and resolves it to exactly one MongoDB customer, which
 * then receives the app's existing JWT session (utils/generateToken). All
 * existing customer data (orders, addresses, wishlist, loyalty) stays on the
 * same User document — nothing is copied or recreated.
 *
 * Linking rules (security-critical, see docs/charu-pottery/firebase-auth.md):
 *  1. A Firebase uid already linked to a customer always maps to that customer.
 *  2. Otherwise, a token whose email Firebase has VERIFIED (Google, or an
 *     email/password account after clicking the verification link) is linked
 *     to the existing customer with the same email. Unverified emails never
 *     link — that would let anyone claim someone else's account.
 *  3. Phone numbers are NOT used to auto-link: phone numbers stored on legacy
 *     accounts were never verified. A signed-in customer can link a verified
 *     phone explicitly (linkIdentityToUser).
 *  4. Admin/artisan accounts are never linked or signed in through Firebase;
 *     they keep using the separate admin sign-in.
 *  5. Email/password Firebase accounts must verify their email before they
 *     get an app session.
 */
const User = require('../models/User');
const ApiError = require('../utils/ApiError');
const { getFirebaseAuth } = require('../config/firebaseAdmin');
const logger = require('../utils/logger');

const SUPPORTED_PROVIDERS = ['password', 'google.com', 'phone'];
const INDIAN_MOBILE = /^\+91[6-9][0-9]{9}$/;
const LINK_MAX_AUTH_AGE_SECONDS = 5 * 60;

function requireFirebase() {
  const auth = getFirebaseAuth();
  if (!auth) throw new ApiError('Firebase sign-in is not available right now. Please use email and password.', 503, { code: 'FIREBASE_DISABLED' });
  return auth;
}

/** Verifies a Firebase ID token (signature, project, expiry and revocation). */
async function verifyFirebaseIdToken(idToken) {
  if (typeof idToken !== 'string' || idToken.length < 20 || idToken.length > 4096) {
    throw new ApiError('A valid Firebase ID token is required.', 400);
  }
  const auth = requireFirebase();
  try {
    return await auth.verifyIdToken(idToken, true);
  } catch (err) {
    const code = err && err.code;
    if (code === 'auth/id-token-revoked' || code === 'auth/user-disabled') {
      throw new ApiError('Your session has ended. Please sign in again.', 401, { code: 'FIREBASE_SESSION_REVOKED' });
    }
    logger.warn('firebase.verify_failed', { code: code || 'unknown' });
    throw new ApiError('Sign-in could not be verified. Please try again.', 401, { code: 'FIREBASE_TOKEN_INVALID' });
  }
}

/** Extracts and validates the facts we rely on from a verified token. */
function readClaims(decoded) {
  const provider = decoded.firebase && decoded.firebase.sign_in_provider;
  if (!SUPPORTED_PROVIDERS.includes(provider)) {
    throw new ApiError('This sign-in method is not supported.', 400, { code: 'FIREBASE_PROVIDER_UNSUPPORTED' });
  }
  const email = typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : '';
  const emailVerified = decoded.email_verified === true && !!email;
  const phone = typeof decoded.phone_number === 'string' ? decoded.phone_number : '';

  if (provider === 'password' && !emailVerified) {
    throw new ApiError('Please verify your email address first. Check your inbox for the verification link.', 403, { code: 'EMAIL_NOT_VERIFIED' });
  }
  if (provider === 'phone' && !INDIAN_MOBILE.test(phone)) {
    throw new ApiError('Only Indian mobile numbers (+91) are supported.', 400, { code: 'PHONE_NOT_SUPPORTED' });
  }
  return { uid: decoded.uid, provider, email, emailVerified, phone, displayName: decoded.name };
}

function assertCustomer(user) {
  if (!user.isActive) throw new ApiError('This account has been deactivated. Contact support.', 403);
  if (user.role !== 'user') {
    // Never let a social/phone login reach an admin or artisan account.
    throw new ApiError('This account must use the admin sign-in.', 403, { code: 'NON_CUSTOMER_ACCOUNT' });
  }
}

function cleanName(...candidates) {
  for (const c of candidates) {
    if (typeof c === 'string') {
      const n = c.replace(/[<>]/g, '').trim().slice(0, 50);
      if (n) return n;
    }
  }
  return 'Charu Customer';
}

/** Applies verified facts from the token to the customer (never downgrades). */
function applyVerifiedFacts(user, claims) {
  if (claims.emailVerified && user.email === claims.email) user.isEmailVerified = true;
  if (claims.provider === 'phone' && claims.phone) {
    user.phone = claims.phone;
    user.isPhoneVerified = true;
  }
}

function addIdentity(user, claims) {
  const list = user.firebaseIdentities || [];
  if (!list.some((i) => i.uid === claims.uid)) {
    list.push({ uid: claims.uid, provider: claims.provider, linkedAt: new Date() });
    user.firebaseIdentities = list;
  }
}

const isDuplicateKey = (err, field) =>
  err && err.code === 11000 && (!field || JSON.stringify(err.keyPattern || err.keyValue || {}).includes(field));

/**
 * Resolves a verified Firebase token to a customer, linking or creating as
 * allowed by the rules above. `profile` (name, phone, whatsappOptIn) is used
 * ONLY when a brand-new customer is created.
 * @returns {{ user: import('mongoose').Document, created: boolean, linked: boolean }}
 */
async function resolveCustomer(decoded, profile = {}) {
  const claims = readClaims(decoded);

  // 1. Already linked.
  let user = await User.findOne({ 'firebaseIdentities.uid': claims.uid });
  if (user) {
    assertCustomer(user);
    applyVerifiedFacts(user, claims);
    if (user.isModified()) await user.save({ validateBeforeSave: false });
    return { user, created: false, linked: false };
  }

  // 2. Verified email → existing customer.
  if (claims.emailVerified) {
    user = await User.findOne({ email: claims.email });
    if (user) {
      assertCustomer(user);
      addIdentity(user, claims);
      applyVerifiedFacts(user, claims);
      await user.save({ validateBeforeSave: false });
      logger.info('auth.firebase_linked', { userId: String(user._id), provider: claims.provider, rule: 'verified_email' });
      return { user, created: false, linked: true };
    }
  }

  // 3. New customer.
  const phoneFromProfile =
    typeof profile.phone === 'string' && /^(\+91)?[6-9][0-9]{9}$/.test(profile.phone.replace(/[\s-]/g, ''))
      ? profile.phone.replace(/[\s-]/g, '')
      : '';
  const phone = claims.provider === 'phone' ? claims.phone : phoneFromProfile;
  const doc = {
    name: cleanName(profile.name, claims.displayName),
    ...(claims.emailVerified && { email: claims.email, isEmailVerified: true }),
    phone,
    isPhoneVerified: claims.provider === 'phone',
    firebaseIdentities: [{ uid: claims.uid, provider: claims.provider, linkedAt: new Date() }],
    ...(profile.whatsappOptIn === true && phone && {
      marketingConsent: { whatsapp: { optedIn: true, optedInAt: new Date(), source: 'register' } },
    }),
  };
  try {
    user = await User.create(doc);
    logger.info('auth.firebase_customer_created', { userId: String(user._id), provider: claims.provider });
    return { user, created: true, linked: false };
  } catch (err) {
    if (isDuplicateKey(err, 'firebaseIdentities')) {
      // Concurrent first sign-in with the same uid: the other request won.
      const existing = await User.findOne({ 'firebaseIdentities.uid': claims.uid });
      if (existing) {
        assertCustomer(existing);
        return { user: existing, created: false, linked: false };
      }
    }
    if (isDuplicateKey(err, 'email')) {
      if (!doc.email) {
        // Old non-partial email index still present (migration not run).
        logger.error('auth.email_index_not_migrated', {});
        throw new ApiError('Phone sign-up is temporarily unavailable. Please sign in with email or Google.', 503, { code: 'EMAIL_INDEX_NOT_MIGRATED' });
      }
      // Concurrent verified-email sign-in created/linked it first: retry once.
      return resolveCustomer(decoded, profile);
    }
    throw err;
  }
}

/**
 * Links a freshly verified Firebase identity (typically a phone number proven
 * by OTP) to the customer who is ALREADY signed in. Requires a recent sign-in
 * so an old leaked token cannot be used to attach an identity.
 */
async function linkIdentityToUser(user, decoded) {
  const claims = readClaims(decoded);
  assertCustomer(user);
  const authTime = Number(decoded.auth_time) || 0;
  if (Date.now() / 1000 - authTime > LINK_MAX_AUTH_AGE_SECONDS) {
    throw new ApiError('Please verify again — that confirmation is too old.', 401, { code: 'FIREBASE_REAUTH_REQUIRED' });
  }
  const owner = await User.findOne({ 'firebaseIdentities.uid': claims.uid }).select('_id');
  if (owner && String(owner._id) !== String(user._id)) {
    throw new ApiError('This sign-in is already linked to another Charu account.', 409, { code: 'IDENTITY_IN_USE' });
  }
  if (claims.emailVerified && user.email && user.email !== claims.email) {
    throw new ApiError('That email does not match your account email.', 409, { code: 'EMAIL_MISMATCH' });
  }
  addIdentity(user, claims);
  applyVerifiedFacts(user, claims);
  if (claims.emailVerified && !user.email) {
    const taken = await User.exists({ email: claims.email, _id: { $ne: user._id } });
    if (taken) throw new ApiError('That email belongs to another Charu account.', 409, { code: 'EMAIL_IN_USE' });
    user.email = claims.email;
    user.isEmailVerified = true;
  }
  try {
    await user.save({ validateBeforeSave: false });
  } catch (err) {
    if (isDuplicateKey(err)) throw new ApiError('This sign-in is already linked to another Charu account.', 409, { code: 'IDENTITY_IN_USE' });
    throw err;
  }
  logger.info('auth.firebase_linked', { userId: String(user._id), provider: claims.provider, rule: 'signed_in_user' });
  return user;
}

/** Best-effort: ends Firebase sessions of every identity linked to the customer. */
async function revokeFirebaseSessions(user) {
  const auth = getFirebaseAuth();
  const ids = (user.firebaseIdentities || []).map((i) => i.uid);
  if (!auth || !ids.length) return;
  await Promise.all(
    ids.map((uid) =>
      auth.revokeRefreshTokens(uid).catch((err) => logger.warn('firebase.revoke_failed', { code: err && err.code }))
    )
  );
}

module.exports = { verifyFirebaseIdToken, resolveCustomer, linkIdentityToUser, revokeFirebaseSessions, readClaims };
