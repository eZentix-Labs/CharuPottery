const asyncHandler = require('express-async-handler');
const cloudinary = require('../config/cloudinary');
const ApiError = require('../utils/ApiError');
const User = require('../models/User');
const { storeMedia, storeAll, removeAvatar } = require('../services/mediaStorage');

// @desc    Upload one or more product images
// @route   POST /api/v1/upload/products
// @access  Private/Admin
exports.uploadProductImages = asyncHandler(async (req, res) => {
  if (!req.files || req.files.length === 0) {
    throw new ApiError('Please attach at least one image.', 400);
  }

  const stored = await storeAll(req.files, { folder: 'products', allow: ['image'], prefix: 'product' });
  const images = stored.map(({ url, public_id }) => ({ url, public_id }));

  res.status(200).json({ success: true, data: images });
});

// @desc    Upload user avatar
// @route   POST /api/v1/upload/avatar
// @access  Private
exports.uploadAvatar = asyncHandler(async (req, res) => {
  if (!req.file) {
    throw new ApiError('Please attach an image.', 400);
  }

  // Verifies the real file type (never trust the client's filename/extension).
  const stored = await storeMedia(req.file.buffer, { folder: 'avatars', allow: ['image'], maxImageBytes: 3 * 1024 * 1024, prefix: 'avatar' });
  const previous = req.user.avatar?.public_id;

  const user = await User.findByIdAndUpdate(
    req.user.id,
    { avatar: { url: stored.url, public_id: stored.public_id } },
    { new: true }
  );
  await removeAvatar(previous);

  res.status(200).json({ success: true, data: user });
});

// @desc    Delete an uploaded image from Cloudinary
// @route   DELETE /api/v1/upload/:publicId
// @access  Private/Admin
exports.deleteImage = asyncHandler(async (req, res) => {
  const publicId = decodeURIComponent(req.params.publicId);
  await cloudinary.uploader.destroy(publicId);

  res.status(200).json({ success: true, message: 'Image deleted successfully.' });
});
