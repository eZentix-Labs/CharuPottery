const request = require('supertest');
const cloudinary = require('../config/cloudinary');
const { createApp } = require('../app');
const db = require('./helpers/db');
const Category = require('../models/Category');
const { createUser } = require('./helpers/fixtures');

const app = createApp();
const PNG = Buffer.from('89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000D49444154789C6360000002000154A24F5D0000000049454E44AE426082', 'hex');
const KEYS = ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET'];

let uploads;
const fakeCloudinary = ({ fail = false } = {}) =>
  jest.spyOn(cloudinary.uploader, 'upload_stream').mockImplementation((options, cb) => ({
    end: () => {
      uploads.push(options);
      if (fail) return cb({ message: 'boom' });
      const id = `${options.folder}/abc${uploads.length}`;
      return cb(undefined, { public_id: id, secure_url: `https://res.cloudinary.com/demo/image/upload/v1/${id}.png` });
    },
  }));

beforeAll(db.connectReplSet);
afterAll(db.disconnect);
beforeEach(async () => {
  await db.clearDb();
  uploads = [];
  KEYS.forEach((k) => { process.env[k] = 'test-value'; });
});
afterEach(() => {
  jest.restoreAllMocks();
  KEYS.forEach((k) => { delete process.env[k]; });
  process.env.NODE_ENV = 'test';
});

async function createWithImages(...files) {
  const admin = await createUser('admin');
  const cat = await Category.create({ name: 'Vases' });
  let req = request(app).post('/api/v1/products').set(admin.auth)
    .field('name', 'Vase').field('description', 'A vase').field('price', '100')
    .field('category', String(cat._id)).field('stock', '1');
  for (const f of files) req = req.attach('images', f, { filename: 'a.png', contentType: 'image/png' });
  return req;
}

describe('Cloudinary media storage', () => {
  test('product images are uploaded to Cloudinary and saved as absolute URLs', async () => {
    fakeCloudinary();
    const r = await createWithImages(PNG, PNG);
    expect(r.status).toBe(201);
    expect(r.body.data.images.map((i) => i.url)).toEqual([
      'https://res.cloudinary.com/demo/image/upload/f_auto,q_auto,c_limit,w_1600/v1/charu-pottery/products/abc1.png',
      'https://res.cloudinary.com/demo/image/upload/f_auto,q_auto,c_limit,w_1600/v1/charu-pottery/products/abc2.png',
    ]);
    expect(uploads[0]).toEqual({ folder: 'charu-pottery/products', resource_type: 'image' });
  });

  test('nothing is uploaded when any file is not a real image', async () => {
    fakeCloudinary();
    const r = await createWithImages(PNG, Buffer.from('<html>not an image</html>'));
    expect(r.status).toBe(400);
    expect(uploads).toHaveLength(0);
  });

  test('a Cloudinary failure is reported and no product is created', async () => {
    fakeCloudinary({ fail: true });
    const r = await createWithImages(PNG);
    expect(r.status).toBe(502);
    expect((await request(app).get('/api/v1/products')).body.total).toBe(0);
  });

  test('production refuses uploads when Cloudinary is not configured', async () => {
    const spy = fakeCloudinary();
    KEYS.forEach((k) => { delete process.env[k]; });
    process.env.NODE_ENV = 'production';
    const r = await createWithImages(PNG);
    expect(r.status).toBe(503);
    expect(spy).not.toHaveBeenCalled();
  });
});
