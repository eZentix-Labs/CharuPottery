const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');

const addressSchema = new mongoose.Schema({
  label: { type: String, default: 'Home' }, // Home, Work, Other
  street: { type: String, required: true },
  city: { type: String, required: true },
  state: { type: String, required: true },
  postalCode: { type: String, required: true },
  country: { type: String, required: true, default: 'India' },
  phone: { type: String, required: true },
  isDefault: { type: Boolean, default: false },
});

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Please provide your name'],
      trim: true,
      maxlength: [50, 'Name cannot exceed 50 characters'],
    },
    // Required for legacy (email/password) accounts. Accounts created through
    // Firebase phone sign-in may have no email. Uniqueness is enforced by the
    // partial `email_1` index declared below (only documents that HAVE an email).
    email: {
      type: String,
      required: [function () { return !hasFirebaseIdentity(this); }, 'Please provide your email'],
      lowercase: true,
      trim: true,
      match: [
        // Accepts modern TLDs (.store, .online, …); the old pattern allowed only 2–3 letters.
        /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)*\.[A-Za-z]{2,24}$/,
        'Please provide a valid email',
      ],
    },
    // Legacy bcrypt password. Firebase-linked accounts authenticate with
    // Firebase and may have no local password.
    password: {
      type: String,
      required: [function () { return !hasFirebaseIdentity(this); }, 'Please provide a password'],
      minlength: [6, 'Password must be at least 6 characters'],
      select: false,
    },
    phone: {
      type: String,
      default: '',
    },
    avatar: {
      url: { type: String, default: '' },
      public_id: { type: String, default: '' },
    },
    role: {
      type: String,
      enum: ['user', 'admin', 'artisan'],
      default: 'user',
    },
    addresses: [addressSchema],
    wishlist: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Product',
      },
    ],
    isActive: {
      type: Boolean,
      default: true,
    },
    isEmailVerified: {
      type: Boolean,
      default: false,
    },
    isPhoneVerified: {
      type: Boolean,
      default: false,
    },
    // Firebase Authentication identities linked to this customer. One customer
    // can have several (e.g. Google + phone). A Firebase uid can belong to at
    // most one customer (unique partial index below). `default: undefined`
    // keeps legacy documents free of an empty array.
    firebaseIdentities: {
      type: [
        new mongoose.Schema(
          {
            uid: { type: String, required: true },
            provider: { type: String, enum: ['password', 'google.com', 'phone'], required: true },
            linkedAt: { type: Date, default: Date.now },
          },
          { _id: false }
        ),
      ],
      default: undefined,
    },
    refreshToken: {
      type: String,
      select: false,
    },
    // Incremented on logout / password change to invalidate refresh tokens.
    tokenVersion: { type: Number, default: 0 },
    // Marketing consent (DEC-07). Logging in is NOT consent; this records an
    // explicit opt-in with time and source, and any later opt-out.
    marketingConsent: {
      whatsapp: {
        optedIn: { type: Boolean, default: false },
        optedInAt: Date,
        optedOutAt: Date,
        source: String,
      },
      email: {
        optedIn: { type: Boolean, default: false },
        optedInAt: Date,
        optedOutAt: Date,
        source: String,
      },
    },
    // Prime Collection: number of rewards already redeemed. Earned rewards are
    // always recomputed from qualifying orders on the server.
    loyalty: {
      redeemedCount: { type: Number, default: 0, min: 0 },
    },
    resetPasswordToken: String,
    resetPasswordExpire: Date,
  },
  { timestamps: true }
);

function hasFirebaseIdentity(doc) {
  return Array.isArray(doc.firebaseIdentities) && doc.firebaseIdentities.length > 0;
}

// Same name as the original `email_1` index. On an existing database the old
// (non-partial) index must be replaced once with
// `node scripts/migrate-firebase-auth-indexes.js --apply` before phone-only
// customers (no email) can be created; until then Mongoose logs an index
// conflict and the old index keeps protecting email uniqueness.
userSchema.index(
  { email: 1 },
  { name: 'email_1', unique: true, partialFilterExpression: { email: { $type: 'string' } } }
);
userSchema.index(
  { 'firebaseIdentities.uid': 1 },
  { name: 'firebase_uid_unique', unique: true, partialFilterExpression: { 'firebaseIdentities.uid': { $exists: true } } }
);

// Hash password before saving
userSchema.pre('save', async function (next) {
  if (!this.isModified('password') || !this.password) return next();
  const salt = await bcrypt.genSalt(12);
  this.password = await bcrypt.hash(this.password, salt);
  next();
});

// Compare entered password with hashed password
userSchema.methods.matchPassword = async function (enteredPassword) {
  if (!this.password || typeof enteredPassword !== 'string') return false;
  return await bcrypt.compare(enteredPassword, this.password);
};

// Generate password reset token
userSchema.methods.getResetPasswordToken = function () {
  const resetToken = crypto.randomBytes(20).toString('hex');

  this.resetPasswordToken = crypto
    .createHash('sha256')
    .update(resetToken)
    .digest('hex');

  this.resetPasswordExpire = Date.now() + 10 * 60 * 1000; // 10 minutes

  return resetToken;
};

module.exports = mongoose.model('User', userSchema);
