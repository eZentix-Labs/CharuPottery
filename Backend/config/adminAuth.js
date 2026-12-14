/**
 * Admin sign-in policy (read from the environment on every call, so tests and
 * a Render restart behave predictably).
 *
 *   ADMIN_AUTH_MODE    legacy (default) | both | phone
 *       legacy  today's behaviour — admins use email + password, nothing else
 *               changes (sessions keep their current lifetime).
 *       both    admins may use email + password OR Firebase phone OTP; every
 *               admin session is capped at 12 hours absolute.
 *       phone   admins may ONLY use Firebase phone OTP; email/password admin
 *               sessions are refused. 12 hours absolute.
 *   ADMIN_PHONE_NUMBER the one E.164 number allowed for admin OTP sign-in
 *                      (e.g. +919876543210). Never returned by any API,
 *                      never logged.
 *
 * An invalid ADMIN_AUTH_MODE falls back to `legacy` (fail safe: no change).
 */
const crypto = require('crypto');

const MODES = ['legacy', 'both', 'phone'];
const ADMIN_SESSION_MAX_SECONDS = 12 * 60 * 60; // absolute, never extended by refresh
const ADMIN_OTP_MAX_AUTH_AGE_SECONDS = 5 * 60; // Firebase auth_time must be this recent
const E164_INDIA = /^\+91[6-9][0-9]{9}$/;

function getAdminAuthMode() {
  const m = String(process.env.ADMIN_AUTH_MODE || 'legacy').trim().toLowerCase();
  return MODES.includes(m) ? m : 'legacy';
}

/** Accepts 9876543210, 919876543210 or +91 98765-43210; returns +91XXXXXXXXXX or ''. */
function normalizeIndianPhone(input) {
  if (typeof input !== 'string') return '';
  const digits = input.replace(/[\s-]/g, '');
  let e164 = '';
  if (/^[6-9][0-9]{9}$/.test(digits)) e164 = `+91${digits}`;
  else if (/^91[6-9][0-9]{9}$/.test(digits)) e164 = `+${digits}`;
  else if (E164_INDIA.test(digits)) e164 = digits;
  return e164;
}

/** The configured admin number in E.164, or '' when unset/invalid. */
function getConfiguredAdminPhone() {
  return normalizeIndianPhone(process.env.ADMIN_PHONE_NUMBER || '');
}

/** Phone sign-in is usable only in both|phone mode with a valid configured number. */
function phoneLoginEnabled() {
  return getAdminAuthMode() !== 'legacy' && !!getConfiguredAdminPhone();
}

/** Constant-time comparison of a candidate number with the configured one. */
function isConfiguredAdminPhone(candidate) {
  const configured = getConfiguredAdminPhone();
  const given = normalizeIndianPhone(candidate);
  if (!configured || !given) return false;
  const a = crypto.createHash('sha256').update(configured).digest();
  const b = crypto.createHash('sha256').update(given).digest();
  return crypto.timingSafeEqual(a, b);
}

/** Phone formats an admin user document may store for the same number. */
function phoneVariants(e164) {
  return e164 ? [e164, e164.slice(3)] : [];
}

/**
 * Anchored regex matching the SAME 10-digit number however it was typed into
 * the user's profile: +919876543210, 919876543210, 09876543210, 9876543210,
 * "+91 98765 43210", "98765-43210". Built only from digits (no injection).
 */
function phoneMatchRegex(e164) {
  if (!e164) return null;
  const digits = e164.slice(3).split('').join('[\\s-]*');
  return new RegExp(`^\\s*(?:\\+?\\s*91|0)?[\\s-]*${digits}\\s*$`);
}

module.exports = {
  MODES,
  ADMIN_SESSION_MAX_SECONDS,
  ADMIN_OTP_MAX_AUTH_AGE_SECONDS,
  getAdminAuthMode,
  normalizeIndianPhone,
  getConfiguredAdminPhone,
  phoneLoginEnabled,
  isConfiguredAdminPhone,
  phoneVariants,
  phoneMatchRegex,
};
