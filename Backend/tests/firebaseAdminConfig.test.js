const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Uses the REAL firebase-admin package with a throwaway, locally generated
// key (never a real credential) to check how configuration is loaded.
const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const fakeServiceAccount = (projectId) => ({
  type: 'service_account',
  project_id: projectId,
  private_key_id: 'test',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  client_email: `test@${projectId}.iam.gserviceaccount.com`,
  client_id: '1',
});

const ENV_KEYS = ['FIREBASE_PROJECT_ID', 'FIREBASE_SERVICE_ACCOUNT_BASE64', 'GOOGLE_APPLICATION_CREDENTIALS'];
let saved;
beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  ENV_KEYS.forEach((k) => delete process.env[k]);
});
afterEach(() => ENV_KEYS.forEach((k) => (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]))));

const load = () => {
  let mod;
  jest.isolateModules(() => { mod = require('../config/firebaseAdmin'); });
  return mod.getFirebaseAuth();
};

test('not configured → null (Firebase endpoints answer 503)', () => {
  expect(load()).toBeNull();
});

test('project id without a credential → null', () => {
  process.env.FIREBASE_PROJECT_ID = 'charu-pottery-baa35';
  expect(load()).toBeNull();
});

test('credential for a different project is refused', () => {
  process.env.FIREBASE_PROJECT_ID = 'charu-pottery-baa35';
  process.env.FIREBASE_SERVICE_ACCOUNT_BASE64 = Buffer.from(JSON.stringify(fakeServiceAccount('someone-else'))).toString('base64');
  expect(load()).toBeNull();
});

test('base64 credential loads; real verifyIdToken rejects a forged token', async () => {
  process.env.FIREBASE_PROJECT_ID = 'charu-pottery-baa35';
  process.env.FIREBASE_SERVICE_ACCOUNT_BASE64 = Buffer.from(JSON.stringify(fakeServiceAccount('charu-pottery-baa35'))).toString('base64');
  const auth = load();
  expect(auth).toBeTruthy();
  const forged = [
    Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url'),
    Buffer.from(JSON.stringify({ aud: 'charu-pottery-baa35', sub: 'x' })).toString('base64url'),
    '',
  ].join('.');
  await expect(auth.verifyIdToken(forged, false)).rejects.toMatchObject({ code: 'auth/argument-error' });
});

test('credential file path (Render Secret File style) loads', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-fb-'));
  const file = path.join(dir, 'firebase-admin.json');
  fs.writeFileSync(file, JSON.stringify(fakeServiceAccount('charu-pottery-baa35')));
  process.env.FIREBASE_PROJECT_ID = 'charu-pottery-baa35';
  process.env.GOOGLE_APPLICATION_CREDENTIALS = file;
  expect(load()).toBeTruthy();
  fs.rmSync(dir, { recursive: true, force: true });
});
