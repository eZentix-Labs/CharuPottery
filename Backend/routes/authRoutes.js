const express = require('express');
const rateLimit = require('express-rate-limit');
const c = require('../controllers/authController');
const { protect } = require('../middleware/authMiddleware');
const { registerValidation, loginValidation, addressValidation, passwordRule, validate } = require('../middleware/validators');

const router = express.Router();

// Brute-force protection for credential endpoints.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === 'test' ? 100000 : 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many attempts. Please try again in 15 minutes.' },
});

// Firebase sign-in exchange (email/password, Google, phone OTP). Separate
// limiter so OTP/Google retries don't lock out legacy password logins.
const firebaseLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === 'test' ? 100000 : 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many sign-in attempts. Please try again in 15 minutes.' },
});
router.post('/firebase', firebaseLimiter, c.firebaseSignIn);
router.post('/firebase/link', firebaseLimiter, protect, c.firebaseLink);

// Admin phone OTP. Eligibility is checked before Firebase sends any SMS, so
// these limits are what stop SMS abuse through our UI: a per-IP limit plus a
// global one (a spray from many IPs still cannot exceed it). Firebase's own
// SMS quota / App Check remain the backstop for direct Firebase calls.
// ADMIN_OTP_LIMIT_OVERRIDE exists only so tests can exercise the limiters.
const noTestLimit = (n) => (process.env.ADMIN_OTP_LIMIT_OVERRIDE ? Number(process.env.ADMIN_OTP_LIMIT_OVERRIDE) : process.env.NODE_ENV === 'test' ? 100000 : n);
// Separate limiter instances (separate counters) per endpoint: a single
// sign-in hits eligibility AND login, so a shared counter locked the admin out
// after ~2 genuine attempts.
const adminOtpIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: noTestLimit(10),
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many attempts. Please try again later.' },
});
// The login exchange needs a Firebase-verified ID token (no SMS is sent here),
// so only failed exchanges count toward the limit.
const adminPhoneLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: noTestLimit(10),
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many attempts. Please try again later.' },
});
const adminOtpGlobalLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: noTestLimit(20),
  keyGenerator: () => 'admin-otp-global',
  skipFailedRequests: true, // only eligible (SMS-triggering) checks count, so strangers cannot use it to lock the admin out
  standardHeaders: false,
  legacyHeaders: false,
  message: { success: false, message: 'Too many attempts. Please try again later.' },
});
router.get('/admin/mode', c.adminAuthMode);
router.post('/admin/phone/eligibility', adminOtpGlobalLimiter, adminOtpIpLimiter, c.adminPhoneEligibility);
router.post('/admin/phone/login', adminPhoneLoginLimiter, c.adminPhoneLogin);

router.post('/register', authLimiter, registerValidation, validate, c.register);
router.post('/login', authLimiter, loginValidation, validate, c.login);
router.post('/logout', protect, c.logout);
router.post('/refresh-token', c.refreshToken);
router.post('/forgot-password', authLimiter, c.forgotPassword);
router.put('/reset-password/:resetToken', authLimiter, passwordRule('password'), validate, c.resetPassword);

router.get('/me', protect, c.getMe);
router.put('/update-profile', protect, c.updateProfile);
router.put('/update-password', protect, passwordRule('newPassword'), validate, c.updatePassword);

router.post('/addresses', protect, addressValidation, validate, c.addAddress);
router.put('/addresses/:addressId', protect, c.updateAddress);
router.delete('/addresses/:addressId', protect, c.deleteAddress);

router.get('/wishlist', protect, c.getWishlist);
router.put('/wishlist/:productId', protect, c.toggleWishlist);

module.exports = router;
