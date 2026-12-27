const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cloudinary = require('../config/cloudinary');
const ApiError = require('../utils/ApiError');
const logger = require('../utils/logger');
const { detectType } = require('../utils/fileSignature');

const ROOT = path.join(__dirname, '..', 'uploads');
const CLOUD_ROOT = 'charu-pottery';
// Automatic format/quality and a sensible maximum width for delivered images.
const IMAGE_DELIVERY = 'f_auto,q_auto,c_limit,w_1600';
const LOCAL_AVATAR = /^avatar-[\w-]+\.(jpg|png|webp)$/;

const cloudinaryConfigured = () =>
  ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET'].every((k) => process.env[k]);

/** Verify the real file type and size. Returns the detected type. */
function checkFile(buffer, { allow, maxImageBytes = 8 * 1024 * 1024, maxVideoBytes = 25 * 1024 * 1024 }) {
  const t = detectType(buffer);
  if (!t || !allow.includes(t.kind)) throw new ApiError('Unsupported or corrupted file. Please upload a valid image' + (allow.includes('video') ? ' or video.' : '.'), 400);
  if (t.kind === 'image' && buffer.length > maxImageBytes) throw new ApiError(`Images must be at most ${Math.round(maxImageBytes / 1048576)} MB.`, 400);
  if (t.kind === 'video' && buffer.length > maxVideoBytes) throw new ApiError(`Videos must be at most ${Math.round(maxVideoBytes / 1048576)} MB.`, 400);
  return t;
}

function uploadToCloudinary(buffer, { folder, kind }) {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { folder: `${CLOUD_ROOT}/${folder}`, resource_type: kind },
      (error, result) => (result ? resolve(result) : reject(error))
    );
    stream.end(buffer);
  });
}

// Development and tests only. Hosts such as Render erase this disk on every
// restart, so production must use Cloudinary.
function storeOnDisk(buffer, t, { folder, prefix }) {
  const dir = path.join(ROOT, folder);
  fs.mkdirSync(dir, { recursive: true });
  const name = `${prefix}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}${t.ext}`;
  fs.writeFileSync(path.join(dir, name), buffer, { flag: 'wx' });
  return { url: `/uploads/${folder}/${name}`, public_id: name };
}

/**
 * Store an uploaded buffer after verifying its real type: Cloudinary when
 * configured, otherwise the local disk (never in production).
 * @param {Buffer} buffer
 * @param {{folder: string, allow: ('image'|'video')[], maxImageBytes?: number, maxVideoBytes?: number, prefix?: string}} opts
 * @returns {Promise<{url, public_id, kind, mime, size}>}
 */
async function storeMedia(buffer, opts) {
  const { folder, prefix = 'file' } = opts;
  const t = checkFile(buffer, opts);
  const meta = { kind: t.kind, mime: t.mime, size: buffer.length };

  if (!cloudinaryConfigured()) {
    if (process.env.NODE_ENV === 'production') {
      logger.error('media.storage_not_configured', { folder });
      throw new ApiError('Image storage is not set up on the server. Please contact the site administrator.', 503);
    }
    return { ...storeOnDisk(buffer, t, { folder, prefix }), ...meta };
  }

  let result;
  try {
    result = await uploadToCloudinary(buffer, { folder, kind: t.kind });
  } catch (err) {
    logger.error('media.upload_failed', { folder, msg: err && err.message });
    throw new ApiError('The file could not be uploaded. Please try again.', 502);
  }
  const url = t.kind === 'image' ? result.secure_url.replace('/image/upload/', `/image/upload/${IMAGE_DELIVERY}/`) : result.secure_url;
  return { url, public_id: result.public_id, ...meta };
}

/** Store several multer files. All are validated before any is stored. */
async function storeAll(files, opts) {
  const list = files || [];
  list.forEach((f) => checkFile(f.buffer, opts));
  return Promise.all(list.map((f) => storeMedia(f.buffer, opts)));
}

/** Best-effort removal of a replaced avatar (Cloudinary or local). */
async function removeAvatar(publicId) {
  if (!publicId) return;
  if (publicId.startsWith(`${CLOUD_ROOT}/avatars/`)) {
    await cloudinary.uploader.destroy(publicId).catch((err) => logger.warn('media.delete_failed', { msg: err && err.message }));
  } else if (LOCAL_AVATAR.test(publicId)) {
    fs.rm(path.join(ROOT, 'avatars', publicId), { force: true }, () => {});
  }
}

module.exports = { storeMedia, storeAll, removeAvatar, cloudinaryConfigured, UPLOAD_ROOT: ROOT };
