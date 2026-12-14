const request = require('supertest');
const jwt = require('jsonwebtoken');
const { createApp } = require('../app');
const db = require('./helpers/db');
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const { createUser } = require('./helpers/fixtures');
const { setFirebaseAuthForTests } = require('../config/firebaseAdmin');

const app = createApp();

// Throwaway fake number — never a real person's phone.
const ADMIN_PHONE = '+919800000001';
const ADMIN_DIGITS = '9800000001';
const OTHER_PHONE = '+919800000002';
const H12 = 12 * 60 * 60;

/** Fake Admin SDK (same contract as the real verifyIdToken). Never calls Firebase. */
const tokens = new Map();
const revokeCalls = [];
const fakeAuth = {
  async verifyIdToken(token) {
    const d = tokens.get(token);
    if (!d) { const e = new Error('bad'); e.code = 'auth/argument-error'; throw e; }
    return d;
  },
  async revokeRefreshTokens(uid) { revokeCalls.push(uid); },
};
let n = 0;
function mint(claims, authTimeOffset = 0) {
  n += 1;
  const token = `fake.firebase.idtoken.${n}.${'x'.repeat(30)}`;
  tokens.set(token, { auth_time: Math.floor(Date.now() / 1000) + authTimeOffset, ...claims });
  return token;
}
const phoneToken = (uid, phone_number, offset) => mint({ uid, phone_number, firebase: { sign_in_provider: 'phone' } }, offset);
const googleToken = (uid, email) => mint({ uid, email, email_verified: true, firebase: { sign_in_provider: 'google.com' } });

const setMode = (m) => { if (m === undefined) delete process.env.ADMIN_AUTH_MODE; else process.env.ADMIN_AUTH_MODE = m; };
const phoneLogin = (idToken) => request(app).post('/api/v1/auth/admin/phone/login').send({ idToken });
const eligibility = (phone) => request(app).post('/api/v1/auth/admin/phone/eligibility').send({ phone });
const adminGet = (token) => request(app).get('/api/v1/admin/dashboard').set('Authorization', `Bearer ${token}`);
const cookieOf = (res, name) => (res.headers['set-cookie'] || []).find((c) => c.startsWith(`${name}=`));
const makeAdmin = (extra = {}) => createUser('admin', { phone: ADMIN_PHONE, ...extra });

beforeAll(async () => {
  await db.connectReplSet();
  process.env.ADMIN_PHONE_NUMBER = ADMIN_PHONE;
});
afterAll(async () => {
  setFirebaseAuthForTests(null);
  delete process.env.ADMIN_PHONE_NUMBER;
  setMode(undefined);
  await db.disconnect();
});
beforeEach(async () => {
  await db.clearDb();
  tokens.clear();
  revokeCalls.length = 0;
  setFirebaseAuthForTests(fakeAuth);
  setMode('both');
});
afterEach(() => jest.restoreAllMocks());

describe('mode and eligibility (before any SMS is requested)', () => {
  test('mode endpoint reports the mode and never the number', async () => {
    setMode(undefined);
    let r = await request(app).get('/api/v1/auth/admin/mode');
    expect(r.body).toEqual({ success: true, mode: 'legacy', phoneEnabled: false });
    setMode('both');
    r = await request(app).get('/api/v1/auth/admin/mode');
    expect(r.body).toEqual({ success: true, mode: 'both', phoneEnabled: true });
    expect(JSON.stringify(r.body)).not.toContain(ADMIN_DIGITS);
    setMode('nonsense'); // invalid value fails safe to legacy
    expect((await request(app).get('/api/v1/auth/admin/mode')).body.mode).toBe('legacy');
  });

  test('legacy mode: phone sign-in is fully disabled', async () => {
    setMode('legacy');
    expect((await eligibility(ADMIN_PHONE)).status).toBe(403);
    await makeAdmin();
    expect((await phoneLogin(phoneToken('u1', ADMIN_PHONE))).status).toBe(403);
  });

  test.each(['9800000001', '919800000001', '+919800000001', '+91 98000-00001'])('configured number is eligible as %s', async (fmt) => {
    const r = await eligibility(fmt);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ success: true, eligible: true });
  });

  test('any other number gets one generic refusal that reveals nothing', async () => {
    const a = await eligibility(OTHER_PHONE);
    const b = await eligibility('not a number');
    const c = await eligibility(undefined);
    for (const r of [a, b, c]) {
      expect(r.status).toBe(403);
      expect(r.body.message).toBe('Phone sign-in is not available for this number.');
      expect(JSON.stringify(r.body)).not.toContain(ADMIN_DIGITS);
    }
    expect(a.body).toEqual(b.body);
  });

  test('no configured number: nobody is eligible', async () => {
    delete process.env.ADMIN_PHONE_NUMBER;
    try {
      expect((await eligibility(ADMIN_PHONE)).status).toBe(403);
    } finally {
      process.env.ADMIN_PHONE_NUMBER = ADMIN_PHONE;
    }
  });
});

describe('admin phone sign-in', () => {
  test('success: verified OTP token → admin session capped at 12h, never linking or creating users', async () => {
    const { user } = await makeAdmin();
    const usersBefore = await User.countDocuments();
    const before = Math.floor(Date.now() / 1000);
    const r = await phoneLogin(phoneToken('uid-admin', ADMIN_PHONE));
    expect(r.status).toBe(200);
    expect(r.body.user.role).toBe('admin');
    expect(String(r.body.user._id)).toBe(String(user._id));

    const access = jwt.decode(r.body.accessToken);
    expect(access.amr).toBe('phone');
    expect(access.asx).toBeGreaterThanOrEqual(before + H12);
    expect(access.asx).toBeLessThanOrEqual(before + H12 + 5);
    expect(access.exp).toBeLessThanOrEqual(access.asx);

    const refresh = jwt.decode(cookieOf(r, 'refreshToken').split(';')[0].split('=')[1]);
    expect(refresh.exp).toBe(refresh.asx); // refresh token dies exactly at the absolute expiry
    expect(refresh.asx).toBe(access.asx);

    expect((await adminGet(r.body.accessToken)).status).toBe(200);
    expect(await User.countDocuments()).toBe(usersBefore);
    const fresh = await User.findById(user._id);
    expect(fresh.firebaseIdentities || []).toHaveLength(0);
    expect(await AuditLog.countDocuments({ action: 'auth.admin_phone_login' })).toBe(1);
    expect(revokeCalls).toHaveLength(0);
  });

  test('works in phone mode too (and the stored phone may be the 10-digit form)', async () => {
    setMode('phone');
    await makeAdmin({ phone: ADMIN_DIGITS });
    expect((await phoneLogin(phoneToken('u', ADMIN_PHONE))).status).toBe(200);
  });

  test.each([
    ['91 prefix without +', (d) => `91${d}`],
    ['leading 0', (d) => `0${d}`],
    ['spaces', (d) => `+91 ${d.slice(0, 5)} ${d.slice(5)}`],
    ['dash', (d) => `${d.slice(0, 5)}-${d.slice(5)}`],
  ])('stored admin phone in another format still matches (%s)', async (_label, fmt) => {
    await makeAdmin({ phone: fmt(ADMIN_DIGITS) });
    expect((await phoneLogin(phoneToken('u', ADMIN_PHONE))).status).toBe(200);
  });

  test('an admin whose stored phone merely contains the number is not matched', async () => {
    await makeAdmin({ phone: `1${ADMIN_DIGITS}` });
    expect((await phoneLogin(phoneToken('u', ADMIN_PHONE))).status).toBe(401);
  });

  test('wrong number, wrong provider, stale or future auth_time and forged tokens are all refused alike', async () => {
    await makeAdmin();
    const bad = [
      phoneToken('u', OTHER_PHONE),
      googleToken('g', 'someone@example.com'),
      phoneToken('u', ADMIN_PHONE, -(5 * 60 + 30)), // OTP older than 5 minutes
      phoneToken('u', ADMIN_PHONE, 3600), // auth_time in the future
      mint({ uid: 'u', firebase: { sign_in_provider: 'phone' } }), // no phone_number
    ];
    for (const t of bad) {
      const r = await phoneLogin(t);
      expect([401, 403]).toContain(r.status);
      expect(r.body.accessToken).toBeUndefined();
      expect(JSON.stringify(r.body)).not.toContain(ADMIN_DIGITS);
    }
    expect((await phoneLogin('x'.repeat(40))).status).toBe(401); // unknown/forged token
    expect((await phoneLogin(undefined)).status).toBe(400);
  });

  test('a customer can never obtain an admin session this way', async () => {
    const { user: customer } = await createUser('user', { phone: ADMIN_PHONE }); // same number, role user
    const r = await phoneLogin(phoneToken('uid-c', ADMIN_PHONE));
    expect(r.status).toBe(401);
    expect(r.body.accessToken).toBeUndefined();
    expect((await User.findById(customer._id)).role).toBe('user');
  });

  test('no admin, ambiguous admins or an inactive admin → refused, and nobody is created', async () => {
    expect((await phoneLogin(phoneToken('u1', ADMIN_PHONE))).status).toBe(401);
    await makeAdmin();
    await makeAdmin();
    expect((await phoneLogin(phoneToken('u2', ADMIN_PHONE))).status).toBe(401);
    await User.deleteMany({});
    await makeAdmin({ isActive: false });
    expect((await phoneLogin(phoneToken('u3', ADMIN_PHONE))).status).toBe(401);
    expect(await User.countDocuments()).toBe(1);
  });

  test('the configured number never appears in logs or audit records', async () => {
    process.env.LOG_IN_TESTS = 'true';
    const out = [];
    jest.spyOn(console, 'error').mockImplementation((...a) => out.push(a.join(' ')));
    jest.spyOn(console, 'log').mockImplementation((...a) => out.push(a.join(' ')));
    try {
      await makeAdmin();
      await phoneLogin(phoneToken('u', OTHER_PHONE)); // rejected path logs
      await phoneLogin(phoneToken('u', ADMIN_PHONE)); // success path audits
      await eligibility(ADMIN_PHONE);
    } finally {
      delete process.env.LOG_IN_TESTS;
    }
    expect(out.join('\n')).not.toContain(ADMIN_DIGITS);
    expect(JSON.stringify(await AuditLog.find().lean())).not.toContain(ADMIN_DIGITS);
  });
});

describe('absolute 12-hour admin session', () => {
  let nowSpy;
  afterEach(() => nowSpy && nowSpy.mockRestore());
  const at = (offsetSeconds) => {
    nowSpy && nowSpy.mockRestore();
    const real = Date.now();
    nowSpy = jest.spyOn(Date, 'now').mockReturnValue(real + offsetSeconds * 1000);
  };

  async function signedInAdmin() {
    await makeAdmin();
    const r = await phoneLogin(phoneToken('u', ADMIN_PHONE));
    expect(r.status).toBe(200);
    return { access: r.body.accessToken, refresh: cookieOf(r, 'refreshToken').split(';')[0].split('=')[1], asx: jwt.decode(r.body.accessToken).asx };
  }
  const refresh = (token) => request(app).post('/api/v1/auth/refresh-token').set('Cookie', `refreshToken=${token}`);

  test('refreshing never extends the original expiry, and the access token is capped at it', async () => {
    const s = await signedInAdmin();
    at(60 * 60); // 1h in
    let r = await refresh(s.refresh);
    expect(r.status).toBe(200);
    let c = jwt.decode(r.body.accessToken);
    expect(c.asx).toBe(s.asx); // carried over, not recomputed
    expect(c.amr).toBe('phone');

    at(H12 - 5 * 60); // 5 minutes before the limit: a normal 15m token would overrun it
    r = await refresh(s.refresh);
    expect(r.status).toBe(200);
    c = jwt.decode(r.body.accessToken);
    expect(c.asx).toBe(s.asx);
    expect(c.exp).toBe(s.asx); // capped, not now+15m
    expect((await adminGet(r.body.accessToken)).status).toBe(200);
  });

  test('after 12h the access token, refresh token and a new refresh all fail → fresh OTP required', async () => {
    const s = await signedInAdmin();
    at(H12 + 10);
    expect((await adminGet(s.access)).status).toBe(401);
    expect((await refresh(s.refresh)).status).toBe(401);
    // Re-authenticating needs a NEW phone token (fresh auth_time); the old one is stale by then.
    expect([401, 403]).toContain((await phoneLogin(phoneToken('u', ADMIN_PHONE, -(H12 + 10)))).status);
  });
});

describe('mode enforcement and regression', () => {
  test('both: password admins still sign in but get the same 12h cap', async () => {
    const { user } = await makeAdmin();
    const r = await request(app).post('/api/v1/auth/login').send({ email: user.email, password: 'Passw0rd!' });
    expect(r.status).toBe(200);
    const c = jwt.decode(r.body.accessToken);
    expect(c.amr).toBe('password');
    expect(c.asx - Math.floor(Date.now() / 1000)).toBeLessThanOrEqual(H12);
    expect((await adminGet(r.body.accessToken)).status).toBe(200);
  });

  test('phone: admin password login is refused; a password-session token is refused on admin routes', async () => {
    const { user, token: legacyToken } = await makeAdmin(); // fixture token has no asx claim
    setMode('both');
    const bothLogin = await request(app).post('/api/v1/auth/login').send({ email: user.email, password: 'Passw0rd!' });
    setMode('phone');
    const r = await request(app).post('/api/v1/auth/login').send({ email: user.email, password: 'Passw0rd!' });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('ADMIN_PHONE_REQUIRED');
    expect(r.body.accessToken).toBeUndefined();
    expect((await adminGet(bothLogin.body.accessToken)).status).toBe(403); // amr=password
    expect((await adminGet(legacyToken)).status).toBe(401); // no absolute expiry
    // …but the phone route still works
    expect((await phoneLogin(phoneToken('u', ADMIN_PHONE))).status).toBe(200);
  });

  test('switching to a non-legacy mode invalidates old long-lived admin tokens', async () => {
    const { token } = await makeAdmin();
    setMode('legacy');
    expect((await adminGet(token)).status).toBe(200); // legacy behaviour unchanged
    setMode('both');
    const r = await adminGet(token);
    expect(r.status).toBe(401);
    expect(r.body.code).toBe('ADMIN_SESSION_EXPIRED');
  });

  test('legacy mode is byte-for-byte today: password login, no asx/amr claims, 30-day refresh', async () => {
    setMode('legacy');
    const { user } = await makeAdmin();
    const r = await request(app).post('/api/v1/auth/login').send({ email: user.email, password: 'Passw0rd!' });
    expect(r.status).toBe(200);
    const c = jwt.decode(r.body.accessToken);
    expect(c.asx).toBeUndefined();
    expect(c.amr).toBeUndefined();
    const rt = jwt.decode(cookieOf(r, 'refreshToken').split(';')[0].split('=')[1]);
    expect(rt.exp - rt.iat).toBe(30 * 24 * 3600);
    expect((await adminGet(r.body.accessToken)).status).toBe(200);
  });

  test('customers are unaffected in every mode and can never reach admin routes', async () => {
    for (const mode of ['legacy', 'both', 'phone']) {
      setMode(mode);
      const { user, token } = await createUser('user');
      const r = await request(app).post('/api/v1/auth/login').send({ email: user.email, password: 'Passw0rd!' });
      expect(r.status).toBe(200);
      expect(r.body.user.role).toBe('user');
      expect(jwt.decode(r.body.accessToken).asx).toBeUndefined();
      expect((await adminGet(token)).status).toBe(403);
      expect((await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`)).status).toBe(200);
    }
  });

  test('customer Firebase sign-in (phone/Google) still works in phone mode', async () => {
    setMode('phone');
    const r = await request(app).post('/api/v1/auth/firebase').send({ idToken: googleToken('gc', 'cust@example.com') });
    expect([200, 201]).toContain(r.status);
    expect(r.body.user.role).toBe('user');
  });

  test('a Firebase sign-in can never open an admin account (existing rule preserved)', async () => {
    await makeAdmin({ email: 'boss@example.com' });
    const r = await request(app).post('/api/v1/auth/firebase').send({ idToken: googleToken('gb', 'boss@example.com') });
    expect(r.status).toBe(403);
    expect(r.body.accessToken).toBeUndefined();
  });
});
