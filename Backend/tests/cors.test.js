const request = require('supertest');
const { createApp, allowedOrigins } = require('../app');

const WWW = 'https://www.charupottery.com';
const APEX = 'https://charupottery.com';
const VERCEL = 'https://charu-pottery.vercel.app';
const ENV_KEYS = ['CLIENT_URL', 'ADMIN_URL', 'CORS_ORIGINS'];

describe('CORS allow-list', () => {
  const saved = {};
  let app;

  beforeAll(() => {
    ENV_KEYS.forEach((k) => { saved[k] = process.env[k]; });
    process.env.CLIENT_URL = WWW;
    delete process.env.ADMIN_URL;
    process.env.CORS_ORIGINS = ` ${APEX}/ , ${VERCEL} `; // spaces and trailing slash are normalised
    app = createApp(); // origins are read once, when the app is created
  });

  afterAll(() => {
    ENV_KEYS.forEach((k) => {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    });
  });

  const preflight = (origin) =>
    request(app)
      .options('/api/v1/auth/firebase')
      .set('Origin', origin)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type');

  test('allowedOrigins() combines CLIENT_URL and CORS_ORIGINS as exact origins', () => {
    expect(allowedOrigins()).toEqual([WWW, APEX, VERCEL]);
  });

  test.each([
    ['CLIENT_URL', WWW],
    ['CORS_ORIGINS', APEX],
    ['CORS_ORIGINS', VERCEL],
  ])('allows %s origin %s on preflight with credentials', async (_src, origin) => {
    const res = await preflight(origin);
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe(origin);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
    expect(res.headers['access-control-allow-headers']).toMatch(/Content-Type/);
  });

  test('allows an actual (non-preflight) request from an allowed origin', async () => {
    const res = await request(app).get('/api/v1/nonexistent-route').set('Origin', APEX);
    expect(res.headers['access-control-allow-origin']).toBe(APEX);
  });

  test.each([
    'https://evil.example.com',
    'https://charupottery.com.evil.example',
    'http://www.charupottery.com', // wrong scheme
    'https://www.charupottery.com:8443', // wrong port
  ])('rejects unknown origin %s (no CORS headers)', async (origin) => {
    const res = await preflight(origin);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    expect(res.headers['access-control-allow-credentials']).toBeUndefined();
  });

  test('never returns a wildcard origin', async () => {
    for (const origin of [WWW, APEX, VERCEL, 'https://evil.example.com', 'null']) {
      const res = await preflight(origin);
      expect(res.headers['access-control-allow-origin']).not.toBe('*');
    }
  });

  test('a "*" entry in CORS_ORIGINS does not become a wildcard', async () => {
    const prev = process.env.CORS_ORIGINS;
    process.env.CORS_ORIGINS = '*';
    try {
      const wild = createApp();
      const res = await request(wild)
        .options('/api/v1/auth/firebase')
        .set('Origin', 'https://evil.example.com')
        .set('Access-Control-Request-Method', 'POST');
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    } finally {
      process.env.CORS_ORIGINS = prev;
    }
  });
});
