const jwt = require('jsonwebtoken');
const { ADMIN_SESSION_MAX_SECONDS, getAdminAuthMode } = require('../config/adminAuth');

/**
 * Admin sessions (ADMIN_AUTH_MODE != legacy) carry two extra claims:
 *   asx  absolute session expiry, epoch seconds, fixed at sign-in
 *   amr  how the admin signed in: 'phone' | 'password'
 * Access tokens never outlive `asx`; the refresh token's own `exp` IS `asx`
 * and refreshing never issues a new refresh token, so a refresh can never
 * extend the original 12-hour limit.
 */
const newAdminSession = (amr) => ({ amr, asx: Math.floor(Date.now() / 1000) + ADMIN_SESSION_MAX_SECONDS });

// Short-lived access token
const generateAccessToken = (id, session) => {
  const payload = { id };
  if (session && session.asx) {
    payload.amr = session.amr;
    payload.asx = session.asx;
  }
  const token = jwt.sign(payload, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRE || '15m',
  });
  if (session && session.asx && jwt.decode(token).exp > session.asx) {
    // Cap at the absolute session expiry.
    return jwt.sign({ ...payload, exp: session.asx }, process.env.JWT_SECRET);
  }
  return token;
};

// Longer-lived refresh token
// `tv` (token version) lets logout / password change revoke refresh tokens.
const generateRefreshToken = (id, tokenVersion = 0, session) => {
  if (session && session.asx) {
    return jwt.sign({ id, tv: tokenVersion, amr: session.amr, asx: session.asx, exp: session.asx }, process.env.JWT_REFRESH_SECRET);
  }
  return jwt.sign({ id, tv: tokenVersion }, process.env.JWT_REFRESH_SECRET, {
    expiresIn: process.env.JWT_REFRESH_EXPIRE || '30d',
  });
};

// Sends access token as httpOnly cookie + JSON response, refresh token as httpOnly cookie
// `session` (optional) makes it an absolute-lifetime admin session, see above.
const sendTokenResponse = (user, statusCode, res, session) => {
  // Any admin session issued outside legacy mode gets the absolute 12h cap
  // (fail closed even for paths that did not ask for it, e.g. password reset).
  if (!session && user.role === 'admin' && getAdminAuthMode() !== 'legacy') session = newAdminSession('password');
  const accessToken = generateAccessToken(user._id, session);
  const refreshToken = generateRefreshToken(user._id, user.tokenVersion || 0, session);

  const cookieExpire = process.env.JWT_COOKIE_EXPIRE || 7;

  const cookieOptions = {
    expires: session && session.asx ? new Date(session.asx * 1000) : new Date(Date.now() + cookieExpire * 24 * 60 * 60 * 1000),
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
  };

  res
    .status(statusCode)
    .cookie('accessToken', accessToken, cookieOptions)
    .cookie('refreshToken', refreshToken, {
      ...cookieOptions,
      expires: session && session.asx ? new Date(session.asx * 1000) : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    })
    .json({
      success: true,
      accessToken,
      user: {
        _id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        avatar: user.avatar,
      },
    });
};

module.exports = { generateAccessToken, generateRefreshToken, sendTokenResponse, newAdminSession };
