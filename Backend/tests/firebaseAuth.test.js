const request = require('supertest');
const { createApp } = require('../app');
const db = require('./helpers/db');
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const { createUser, createProduct } = require('./helpers/fixtures');
const { setFirebaseAuthForTests } = require('../config/firebaseAdmin');

const app = createApp();

/**
 * Fake Admin SDK: a token string maps to the decoded claims it represents.
 * Mirrors the real verifyIdToken(token, checkRevoked) contract, including the
 * error codes the real SDK throws.
 */
const tokens = new Map();
const revoked = new Set();
const revokeCalls = [];
const fakeAuth = {
  async verifyIdToken(token, checkRevoked) {
    const d = tokens.get(token);
    if (!d) {
      const e = new Error('Decoding Firebase ID token failed');
      e.code = 'auth/argument-error';
      throw e;
    }
    if (checkRevoked && revoked.has(d.uid)) {
      const e = new Error('revoked');
      e.code = 'auth/id-token-revoked';
      throw e;
    }
    return d;
  },
  async revokeRefreshTokens(uid) {
    revokeCalls.push(uid);
    revoked.add(uid);
  },
};

let n = 0;
function mint(claims) {
  n += 1;
  const token = `fake.firebase.idtoken.${n}.${'x'.repeat(30)}`;
  tokens.set(token, { auth_time: Math.floor(Date.now() / 1000), ...claims });
  return token;
}
const google = (uid, email, name = 'Asha G') =>
  mint({ uid, email, email_verified: true, name, firebase: { sign_in_provider: 'google.com' } });
const emailPw = (uid, email, verified) =>
  mint({ uid, email, email_verified: verified, firebase: { sign_in_provider: 'password' } });
const phone = (uid, phone_number) => mint({ uid, phone_number, firebase: { sign_in_provider: 'phone' } });

const signIn = (idToken, extra = {}) => request(app).post('/api/v1/auth/firebase').send({ idToken, ...extra });
const bearer = (res) => ({ Authorization: `Bearer ${res.body.accessToken}` });

beforeAll(db.connectReplSet);
afterAll(async () => {
  setFirebaseAuthForTests(null);
  await db.disconnect();
});
beforeEach(async () => {
  await db.clearDb();
  tokens.clear();
  revoked.clear();
  revokeCalls.length = 0;
  setFirebaseAuthForTests(fakeAuth);
});

describe('configuration and token validation', () => {
  test('503 when Firebase is not configured; legacy login still works', async () => {
    setFirebaseAuthForTests(null); // FIREBASE_PROJECT_ID is not set in tests
    const r = await signIn('x'.repeat(40));
    expect(r.status).toBe(503);
    expect(r.body.code).toBe('FIREBASE_DISABLED');
    const reg = await request(app).post('/api/v1/auth/register').send({ name: 'L', email: 'legacy@x.com', password: 'Clay2026x' });
    expect(reg.status).toBe(201);
  });

  test('missing, malformed and forged tokens are rejected', async () => {
    expect((await signIn(undefined)).status).toBe(400);
    expect((await signIn('short')).status).toBe(400);
    const forged = await signIn('a'.repeat(200));
    expect(forged.status).toBe(401);
    expect(forged.body.code).toBe('FIREBASE_TOKEN_INVALID');
  });

  test('unsupported provider (e.g. anonymous) is rejected', async () => {
    const t = mint({ uid: 'anon1', firebase: { sign_in_provider: 'anonymous' } });
    expect((await signIn(t)).status).toBe(400);
  });
});

describe('Google sign-in', () => {
  test('creates a customer and the session works on protected routes', async () => {
    const r = await signIn(google('g-1', 'Asha@Gmail.com'));
    expect(r.status).toBe(201);
    expect(r.body.accessToken).toBeTruthy();
    expect(r.body.user.role).toBe('user');
    const me = await request(app).get('/api/v1/auth/me').set(bearer(r));
    expect(me.status).toBe(200);
    expect(me.body.data.email).toBe('asha@gmail.com');
    expect(me.body.data.isEmailVerified).toBe(true);
    expect(me.body.data.authMethods).toEqual({ firebaseProviders: ['google.com'], hasLegacyPassword: false });
    expect(me.body.data.password).toBeUndefined();
    expect((await request(app).get('/api/v1/cart').set(bearer(r))).status).toBe(200);
  });

  test('second sign-in maps to the same customer (no duplicates)', async () => {
    await signIn(google('g-2', 'b@gmail.com'));
    const again = await signIn(google('g-2', 'b@gmail.com'));
    expect(again.status).toBe(200);
    expect(await User.countDocuments({})).toBe(1);
  });

  test('concurrent first sign-ins with the same uid create exactly one customer', async () => {
    const results = await Promise.all([1, 2, 3, 4].map(() => signIn(google('g-race', 'race@gmail.com'))));
    results.forEach((r) => expect([200, 201]).toContain(r.status));
    expect(await User.countDocuments({})).toBe(1);
  });

  test('links to an EXISTING legacy customer by verified email and preserves their data', async () => {
    const { user } = await createUser('user', { email: 'meera@charu.store' });
    const product = await createProduct();
    await User.updateOne(
      { _id: user._id },
      { $push: { wishlist: product._id, addresses: { street: '1 Clay St', city: 'Kolkata', state: 'WB', postalCode: '700001', phone: '9876543210' } } }
    );
    const r = await signIn(google('g-meera', 'meera@charu.store'));
    expect(r.status).toBe(200);
    expect(String(r.body.user._id)).toBe(String(user._id));
    const after = await User.findById(user._id).select('+password');
    expect(after.wishlist.map(String)).toEqual([String(product._id)]);
    expect(after.addresses).toHaveLength(1);
    expect(after.password).toBeTruthy(); // legacy login keeps working
    expect(after.firebaseIdentities.map((i) => i.uid)).toEqual(['g-meera']);
    expect(await User.countDocuments({})).toBe(1);
    expect(await AuditLog.countDocuments({ action: 'auth.firebase_identity_linked', entityId: user._id })).toBe(1);
    const legacy = await request(app).post('/api/v1/auth/login').send({ email: 'meera@charu.store', password: 'Passw0rd!' });
    expect(legacy.status).toBe(200);
  });

  test('never signs in or links an admin account', async () => {
    const { user } = await createUser('admin', { email: 'owner@charu.store' });
    const r = await signIn(google('g-admin', 'owner@charu.store'));
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('NON_CUSTOMER_ACCOUNT');
    expect((await User.findById(user._id)).firebaseIdentities).toBeUndefined();
  });

  test('deactivated customer cannot sign in via Firebase', async () => {
    await createUser('user', { email: 'gone@x.com', isActive: false });
    expect((await signIn(google('g-gone', 'gone@x.com'))).status).toBe(403);
  });
});

describe('Email/password (Firebase) sign-in and verification', () => {
  test('unverified email is refused and does NOT link to an existing account', async () => {
    const { user } = await createUser('user', { email: 'victim@x.com' });
    const r = await signIn(emailPw('pw-attacker', 'victim@x.com', false));
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('EMAIL_NOT_VERIFIED');
    expect((await User.findById(user._id)).firebaseIdentities).toBeUndefined();
    expect(await User.countDocuments({})).toBe(1);
  });

  test('verified email creates the customer with the supplied name and optional phone/consent', async () => {
    const r = await signIn(emailPw('pw-1', 'new@x.com', true), { name: 'Riya', phone: '9876543210', whatsappOptIn: true });
    expect(r.status).toBe(201);
    const u = await User.findOne({ email: 'new@x.com' });
    expect(u.name).toBe('Riya');
    expect(u.isEmailVerified).toBe(true);
    expect(u.isPhoneVerified).toBe(false); // typed, not OTP-verified
    expect(u.marketingConsent.whatsapp.optedIn).toBe(true);
  });

  test('role in the request body is ignored', async () => {
    const r = await signIn(emailPw('pw-role', 'role@x.com', true), { role: 'admin' });
    expect(r.body.user.role).toBe('user');
  });
});

describe('Phone OTP sign-in (+91)', () => {
  test('creates customers without email; several phone-only customers can coexist', async () => {
    const a = await signIn(phone('ph-1', '+919876543210'), { name: 'Phone One' });
    const b = await signIn(phone('ph-2', '+919812345678'));
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    const ua = await User.findOne({ 'firebaseIdentities.uid': 'ph-1' });
    expect(ua.email).toBeUndefined();
    expect(ua.phone).toBe('+919876543210');
    expect(ua.isPhoneVerified).toBe(true);
    expect(ua.name).toBe('Phone One');
    expect((await User.findOne({ 'firebaseIdentities.uid': 'ph-2' })).name).toBe('Charu Customer');
    expect((await request(app).get('/api/v1/auth/me').set(bearer(a))).status).toBe(200);
  });

  test('non-Indian numbers are refused', async () => {
    const r = await signIn(phone('ph-us', '+14155550100'));
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('PHONE_NOT_SUPPORTED');
  });

  test('phone sign-in never auto-links to a legacy account that merely lists the same phone', async () => {
    const { user } = await createUser('user', { phone: '9876543210' });
    const r = await signIn(phone('ph-x', '+919876543210'));
    expect(r.status).toBe(201);
    expect(String(r.body.user._id)).not.toBe(String(user._id));
  });

  test('legacy password login cannot be used against a password-less phone account', async () => {
    await signIn(phone('ph-np', '+919800000001'));
    const r = await request(app).post('/api/v1/auth/login').send({ email: '', password: 'anything1' });
    expect(r.status).toBe(400);
  });
});

describe('linking a verified phone to the signed-in customer', () => {
  test('legacy customer links a phone, then can sign in with that phone', async () => {
    const { user, auth } = await createUser('user', { email: 'link@x.com' });
    const r = await request(app).post('/api/v1/auth/firebase/link').set(auth).send({ idToken: phone('ph-link', '+919811111111') });
    expect(r.status).toBe(200);
    expect(r.body.data.isPhoneVerified).toBe(true);
    const viaPhone = await signIn(phone('ph-link', '+919811111111'));
    expect(viaPhone.status).toBe(200);
    expect(String(viaPhone.body.user._id)).toBe(String(user._id));
  });

  test('cannot steal an identity already linked to another customer', async () => {
    await signIn(phone('ph-owned', '+919822222222'));
    const { auth } = await createUser('user');
    const r = await request(app).post('/api/v1/auth/firebase/link').set(auth).send({ idToken: phone('ph-owned', '+919822222222') });
    expect(r.status).toBe(409);
  });

  test('stale confirmations are refused; unauthenticated link is refused', async () => {
    const { auth } = await createUser('user');
    const old = mint({ uid: 'ph-old', phone_number: '+919833333333', auth_time: Math.floor(Date.now() / 1000) - 3600, firebase: { sign_in_provider: 'phone' } });
    expect((await request(app).post('/api/v1/auth/firebase/link').set(auth).send({ idToken: old })).status).toBe(401);
    expect((await request(app).post('/api/v1/auth/firebase/link').send({ idToken: phone('ph-y', '+919844444444') })).status).toBe(401);
  });

  test('admin cannot link Firebase identities', async () => {
    const { auth } = await createUser('admin');
    expect((await request(app).post('/api/v1/auth/firebase/link').set(auth).send({ idToken: phone('ph-adm', '+919855555555') })).status).toBe(403);
  });
});

describe('logout and revocation', () => {
  test('logout revokes Firebase sessions; revoked tokens cannot start a new session', async () => {
    const t = google('g-out', 'out@gmail.com');
    const r = await signIn(t);
    expect((await request(app).post('/api/v1/auth/logout').set(bearer(r))).status).toBe(200);
    expect(revokeCalls).toEqual(['g-out']);
    const again = await signIn(t);
    expect(again.status).toBe(401);
    expect(again.body.code).toBe('FIREBASE_SESSION_REVOKED');
  });

  test('logout still succeeds when Firebase revocation fails', async () => {
    const r = await signIn(google('g-fail', 'fail@gmail.com'));
    setFirebaseAuthForTests({ ...fakeAuth, revokeRefreshTokens: async () => { throw Object.assign(new Error('x'), { code: 'auth/internal-error' }); } });
    expect((await request(app).post('/api/v1/auth/logout').set(bearer(r))).status).toBe(200);
  });
});

describe('forgot password routing', () => {
  test('legacy reset email is skipped for Firebase email/password customers and password-less accounts', async () => {
    await signIn(emailPw('pw-reset', 'reset@x.com', true));
    const r = await request(app).post('/api/v1/auth/forgot-password').send({ email: 'reset@x.com' });
    expect(r.status).toBe(200);
    const u = await User.findOne({ email: 'reset@x.com' });
    expect(u.resetPasswordToken).toBeUndefined();
  });
});

describe('database not yet migrated (old non-partial email index)', () => {
  test('second phone-only sign-up fails safely with 503 instead of a crash', async () => {
    const col = User.collection;
    await col.dropIndex('email_1');
    await col.createIndex({ email: 1 }, { unique: true, name: 'email_1' });
    try {
      expect((await signIn(phone('ph-m1', '+919866666661'))).status).toBe(201);
      const second = await signIn(phone('ph-m2', '+919866666662'));
      expect(second.status).toBe(503);
      expect(second.body.code).toBe('EMAIL_INDEX_NOT_MIGRATED');
      // Google/email customers are unaffected.
      expect((await signIn(google('g-m', 'm@gmail.com'))).status).toBe(201);
    } finally {
      await db.clearDb();
      await col.dropIndex('email_1');
      await User.syncIndexes();
    }
  });
});
