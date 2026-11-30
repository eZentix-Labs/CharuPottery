const path = require('path');
const { execFileSync } = require('child_process');
const os = require('os');
const fs = require('fs');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const { MongoClient } = require('mongodb');

// Runs the real migration script against a throwaway DB shaped like the
// current production users collection (non-partial unique email_1).
let rs;
let client;
beforeAll(async () => {
  const dbPath = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-mig-'));
  rs = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' }, instanceOpts: [{ dbPath }] });
  client = await MongoClient.connect(rs.getUri());
});
afterAll(async () => {
  await client.close();
  await rs.stop({ doCleanup: true, force: true });
});

const run = (args) =>
  execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'migrate-firebase-auth-indexes.js'), ...args], {
    env: { ...process.env, MONGO_URI: rs.getUri('mig_test'), NODE_ENV: 'test' },
    encoding: 'utf8',
  });

test('dry run changes nothing; apply makes email partial-unique and keeps data', async () => {
  const users = client.db('mig_test').collection('users');
  await users.createIndex({ email: 1 }, { unique: true, name: 'email_1' });
  await users.insertMany([{ name: 'A', email: 'a@x.com' }, { name: 'B', email: 'b@x.com' }]);

  const dry = run([]);
  expect(dry).toMatch(/DRY RUN/);
  expect((await users.indexes()).find((i) => i.name === 'email_1').partialFilterExpression).toBeUndefined();

  const out = run(['--apply']);
  expect(out).toMatch(/partial unique index/);
  const idx = await users.indexes();
  expect(idx.find((i) => i.name === 'email_1').partialFilterExpression).toEqual({ email: { $type: 'string' } });
  expect(idx.find((i) => i.name === 'firebase_uid_unique')).toBeTruthy();
  expect(idx.find((i) => i.name === 'email_partial_tmp')).toBeUndefined();
  expect(await users.countDocuments({})).toBe(2);

  // Phone-only customers (no email) now coexist; duplicate emails still fail.
  await users.insertOne({ name: 'P1' });
  await users.insertOne({ name: 'P2' });
  await expect(users.insertOne({ name: 'dup', email: 'a@x.com' })).rejects.toThrow(/E11000/);
  await users.insertOne({ name: 'F1', firebaseIdentities: [{ uid: 'u1', provider: 'phone' }] });
  await expect(users.insertOne({ name: 'F2', firebaseIdentities: [{ uid: 'u1', provider: 'phone' }] })).rejects.toThrow(/E11000/);

  // Idempotent.
  expect(run(['--apply'])).toMatch(/already partial/);
});

test('refuses to migrate when duplicate emails exist', async () => {
  const users = client.db('mig_dupes').collection('users');
  await users.insertMany([{ email: 'd@x.com' }, { email: 'd@x.com' }]);
  expect(() =>
    execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'migrate-firebase-auth-indexes.js'), '--apply'], {
      env: { ...process.env, MONGO_URI: rs.getUri('mig_dupes'), NODE_ENV: 'test' },
      encoding: 'utf8',
      stdio: 'pipe',
    })
  ).toThrow(/Duplicate emails exist/);
});
