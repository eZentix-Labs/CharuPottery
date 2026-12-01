const jwt = require('jsonwebtoken');
const asyncHandler = require('express-async-handler');
const ApiError = require('../utils/ApiError');
const User = require('../models/User');
const { getAdminAuthMode } = require('../config/adminAuth');

/**
 * Admin session policy (ADMIN_AUTH_MODE != legacy). Returns '' when the token
 * is acceptable for this user, otherwise a reason code. Customers are never
 * affected. In `legacy` mode nothing changes.
 *   - an admin token must carry the absolute-expiry claim (older, long-lived
 *     tokens issued before the mode was switched are refused);
 *   - in `phone` mode the admin must have signed in with the phone OTP.
 */
function adminSessionProblem(user, decoded) {
  const mode = getAdminAuthMode();
  if (mode === 'legacy' || !user || user.role !== 'admin') return '';
  const now = Math.floor(Date.now() / 1000);
  if (!decoded || !decoded.asx || decoded.asx <= now) return 'ADMIN_SESSION_EXPIRED';
  if (mode === 'phone' && decoded.amr !== 'phone') return 'ADMIN_PHONE_REQUIRED';
  return '';
}

// Protect routes — verifies JWT and attaches user to req
exports.protect = asyncHandler(async (req, res, next) => {
  let token;

  if (
    req.headers.authorization &&
    req.headers.authorization.startsWith('Bearer')
  ) {
    token = req.headers.authorization.split(' ')[1];
  } else if (req.cookies && req.cookies.accessToken) {
    token = req.cookies.accessToken;
  }

  if (!token) {
    throw new ApiError('Not authorized to access this route. Please log in.', 401);
  }

  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch (error) {
    throw new ApiError('Not authorized, token failed or expired.', 401);
  }
  const user = await User.findById(decoded.id);
  if (!user) {
    throw new ApiError('The user belonging to this token no longer exists.', 401);
  }
  if (!user.isActive) {
    throw new ApiError('This account has been deactivated.', 403);
  }
  const problem = adminSessionProblem(user, decoded);
  if (problem === 'ADMIN_SESSION_EXPIRED') {
    throw new ApiError('Admin session has expired. Please sign in again.', 401, { code: problem });
  }
  if (problem) {
    throw new ApiError('Admin access requires phone verification.', 403, { code: problem });
  }
  req.user = user;
  req.auth = { amr: decoded.amr, asx: decoded.asx };
  next();
});

// Restrict route access to specific roles e.g. authorize('admin')
exports.authorize = (...roles) => {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      throw new ApiError(
        `Role '${req.user && req.user.role}' is not permitted to access this resource.`,
        403
      );
    }
    // Defence in depth: re-check the admin session policy on every admin route.
    if (roles.includes('admin') && req.user.role === 'admin' && adminSessionProblem(req.user, req.auth)) {
      throw new ApiError('Admin session is not valid for this resource. Please sign in again.', 403, { code: 'ADMIN_SESSION_INVALID' });
    }
    next();
  };
};

// Optional auth — attaches user if token present, but doesn't block if absent
exports.optionalAuth = asyncHandler(async (req, res, next) => {
  let token;
  if (
    req.headers.authorization &&
    req.headers.authorization.startsWith('Bearer')
  ) {
    token = req.headers.authorization.split(' ')[1];
  } else if (req.cookies && req.cookies.accessToken) {
    token = req.cookies.accessToken;
  }

  if (token) {
    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      const user = await User.findById(decoded.id);
      req.user = user && user.isActive && !adminSessionProblem(user, decoded) ? user : null;
      if (req.user) req.auth = { amr: decoded.amr, asx: decoded.asx };
    } catch (error) {
      req.user = null;
    }
  }
  next();
});
