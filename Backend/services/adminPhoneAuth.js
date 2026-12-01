/**
 * Admin sign-in with a Firebase phone OTP.
 *
 * Security properties:
 *  - The Firebase ID token is verified server-side (signature, project,
 *    expiry, revocation) by firebaseAuth.verifyFirebaseIdToken.
 *  - The sign-in provider must be `phone`, the verified phone_number must be
 *    exactly ADMIN_PHONE_NUMBER, and auth_time must be recent, so an old
 *    token cannot be replayed.
 *  - It only ever resolves to an EXISTING, active user with role `admin`
 *    whose stored phone equals that number. It never creates, links or
 *    promotes anyone, so a customer cannot become an admin through it.
 *  - Every failure returns the same generic 401/403 message; the configured
 *    number is never included in a response or a log line.
 */
const User = require('../models/User');
const ApiError = require('../utils/ApiError');
const logger = require('../utils/logger');
const firebaseAuth = require('./firebaseAuth');
const cfg = require('../config/adminAuth');

const DENIED = () => new ApiError('Phone sign-in is not available for this number.', 403, { code: 'ADMIN_PHONE_DENIED' });
const FAILED = () => new ApiError('Admin sign-in could not be verified.', 401, { code: 'ADMIN_PHONE_FAILED' });

/** True when OTP may be requested for `phone` (mode + configured number match). */
function isEligible(phone) {
  return cfg.phoneLoginEnabled() && cfg.isConfiguredAdminPhone(phone);
}

/** Throws unless OTP may be requested for `phone`. Generic message on every failure. */
function assertEligible(phone) {
  if (!isEligible(phone)) throw DENIED();
}

/**
 * Verifies the OTP-derived Firebase ID token and returns the admin User.
 * @throws ApiError 403 when phone sign-in is disabled, 401 on any verification failure.
 */
async function verifyAdminPhoneLogin(idToken) {
  if (!cfg.phoneLoginEnabled()) throw DENIED();

  const decoded = await firebaseAuth.verifyFirebaseIdToken(idToken); // 400/401/503 as usual

  const provider = decoded.firebase && decoded.firebase.sign_in_provider;
  const phone = typeof decoded.phone_number === 'string' ? decoded.phone_number : '';
  const now = Math.floor(Date.now() / 1000);
  const authTime = Number(decoded.auth_time);
  const recent = Number.isFinite(authTime) && authTime <= now + 60 && now - authTime <= cfg.ADMIN_OTP_MAX_AUTH_AGE_SECONDS;

  if (provider !== 'phone' || !cfg.isConfiguredAdminPhone(phone) || !recent) {
    logger.warn('admin.phone_login_rejected', { reason: provider !== 'phone' ? 'provider' : !recent ? 'stale' : 'number' });
    throw FAILED();
  }

  const variants = cfg.phoneVariants(cfg.getConfiguredAdminPhone());
  const admins = await User.find({ role: 'admin', isActive: true, phone: { $in: variants } }).limit(2);
  if (admins.length !== 1) {
    logger.warn('admin.phone_login_rejected', { reason: admins.length === 0 ? 'no_admin' : 'ambiguous' });
    throw FAILED();
  }
  return admins[0];
}

module.exports = { isEligible, assertEligible, verifyAdminPhoneLogin };
