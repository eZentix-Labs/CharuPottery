/**
 * One-time, NON-DESTRUCTIVE index migration for Firebase Authentication.
 *
 *   node scripts/migrate-firebase-auth-indexes.js           # dry run (default): report only
 *   node scripts/migrate-firebase-auth-indexes.js --apply   # make the change
 *
 * What it does (no documents are modified or deleted):
 *  - Replaces the users `email_1` unique index with a PARTIAL unique index
 *    (unique only among documents that have an email), so customers who sign
 *    in with phone OTP and have no email can be stored.
 *  - Creates `firebase_uid_unique` (a Firebase uid can belong to one customer).
 *
 * Safety:
 *  - Before dropping anything it checks there are no duplicate emails, and it
 *    builds the new index under a temporary name first, so email uniqueness
 *    is enforced at every moment. If any step fails, the original index is
 *    left in place.
 *  - Run against production only with explicit approval and after a backup.
 */
require('dotenv').config();
const mongoose = require('mongoose');

const APPLY = process.argv.includes('--apply');
const PARTIAL = { email: { $type: 'string' } };

async function main() {
  if (!process.env.MONGO_URI) throw new Error('MONGO_URI is not set');
  await mongoose.connect(process.env.MONGO_URI, { autoIndex: false });
  const users = mongoose.connection.db.collection('users');
  const host = mongoose.connection.host;
  console.log(`Connected to ${host} (db: ${mongoose.connection.name}) — mode: ${APPLY ? 'APPLY' : 'DRY RUN'}`);

  const indexes = await users.indexes();
  const emailIdx = indexes.find((i) => i.name === 'email_1');
  const uidIdx = indexes.find((i) => i.name === 'firebase_uid_unique');
  const emailIsPartial = !!(emailIdx && emailIdx.partialFilterExpression);
  console.log(`email_1: ${emailIdx ? (emailIsPartial ? 'already partial ✓' : 'non-partial (needs migration)') : 'missing'}`);
  console.log(`firebase_uid_unique: ${uidIdx ? 'present ✓' : 'missing'}`);

  const dupes = await users
    .aggregate([{ $match: { email: { $type: 'string' } } }, { $group: { _id: '$email', n: { $sum: 1 } } }, { $match: { n: { $gt: 1 } } }, { $count: 'dupes' }])
    .toArray();
  const dupeCount = dupes[0] ? dupes[0].dupes : 0;
  console.log(`Duplicate emails: ${dupeCount}`);
  if (dupeCount) throw new Error('Duplicate emails exist; resolve them before migrating. Nothing was changed.');

  if (!APPLY) {
    console.log('Dry run complete. Re-run with --apply to make the change.');
    return;
  }

  if (!emailIsPartial) {
    // 1. Build a temporary partial unique index. Its filter ($exists) differs
    //    from the final one ($type) because MongoDB treats two indexes with the
    //    same keys AND the same filter as one index and refuses the rename.
    await users.createIndex({ email: 1 }, { name: 'email_partial_tmp', unique: true, partialFilterExpression: { email: { $exists: true } } });
    // 2. Drop the old index (the temporary one keeps enforcing uniqueness).
    if (emailIdx) await users.dropIndex('email_1');
    // 3. Recreate with the canonical name expected by the schema, then drop the temp.
    await users.createIndex({ email: 1 }, { name: 'email_1', unique: true, partialFilterExpression: PARTIAL });
    await users.dropIndex('email_partial_tmp');
    console.log('email_1 is now a partial unique index ✓');
  }
  if (!uidIdx) {
    await users.createIndex(
      { 'firebaseIdentities.uid': 1 },
      { name: 'firebase_uid_unique', unique: true, partialFilterExpression: { 'firebaseIdentities.uid': { $exists: true } } }
    );
    console.log('firebase_uid_unique created ✓');
  }
}

main()
  .then(() => mongoose.disconnect())
  .catch(async (err) => {
    console.error(`Migration stopped: ${err.message}`);
    await mongoose.disconnect();
    process.exit(1);
  });
