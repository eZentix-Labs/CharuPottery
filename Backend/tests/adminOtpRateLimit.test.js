// The limiters are created when the routes load, so the override must be set first.
process.env.ADMIN_OTP_LIMIT_OVERRIDE = '3';

const request = require('supertest');
const { createApp } = require('../app');

const app = createApp();
const ADMIN_PHONE = '+919800000001';

beforeAll(() => {
  process.env.ADMIN_AUTH_MODE = 'both';
  process.env.ADMIN_PHONE_NUMBER = ADMIN_PHONE;
});
afterAll(() => {
  delete process.env.ADMIN_AUTH_MODE;
  delete process.env.ADMIN_PHONE_NUMBER;
  delete process.env.ADMIN_OTP_LIMIT_OVERRIDE;
});

describe('strict rate limits on admin OTP endpoints', () => {
  test('eligibility checks are cut off after the limit (429), before any SMS can be requested', async () => {
    const codes = [];
    for (let i = 0; i < 5; i += 1) {
      codes.push((await request(app).post('/api/v1/auth/admin/phone/eligibility').send({ phone: ADMIN_PHONE })).status);
    }
    expect(codes.slice(0, 3)).toEqual([200, 200, 200]);
    expect(codes.slice(3)).toEqual([429, 429]);
  });

  test('the cut-off response reveals nothing about the configured number', async () => {
    const r = await request(app).post('/api/v1/auth/admin/phone/eligibility').send({ phone: ADMIN_PHONE });
    expect(r.status).toBe(429);
    expect(JSON.stringify(r.body)).not.toContain('9800000001');
  });
});
