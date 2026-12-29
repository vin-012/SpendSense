/*
 * Safe, opt-in migration script for Stage F4 Budget index upgrade.
 *
 * DEFAULT MODE IS DRY-RUN (read-only). It will NOT modify or drop any index unless run with:
 *   node scripts/migrateBudgetIndexes.js --apply --confirm-drop-legacy-index
 *
 * Never deletes, overwrites, or backfills budget documents (preserves all 6 legacy Dec 2026 budgets).
 */
const { MongoClient } = require('mongodb');
const env = require('../src/config/env');
const { resolveBudgetPeriod } = require('../src/utils/date');

const LEGACY_INDEX_NAME = 'user_1_category_1_month_1';
const NEW_INDEX_NAME = 'user_1_category_1_startDate_1_endDate_1';

const NEW_INDEX_KEY = { user: 1, category: 1, startDate: 1, endDate: 1 };
const NEW_INDEX_OPTIONS = {
  name: NEW_INDEX_NAME,
  unique: true,
  partialFilterExpression: {
    startDate: { $type: 'string' },
    endDate: { $type: 'string' },
  },
};

async function run() {
  const args = new Set(process.argv.slice(2));
  const shouldApply = args.has('--apply') && args.has('--confirm-drop-legacy-index');

  const client = new MongoClient(env.mongoUri, { serverSelectionTimeoutMS: 8000 });
  try {
    await client.connect();
    const db = client.db();
    const col = db.collection('budgets');

    const indexes = await col.indexes();
    const docs = await col.find({}).toArray();

    console.log(`[migrate] Connected to DB: ${db.databaseName}`);
    console.log(`[migrate] Mode: ${shouldApply ? 'APPLY (explicitly confirmed)' : 'DRY-RUN (read-only)'}`);
    console.log(`[migrate] Existing budgets count: ${docs.length}`);
    console.log('[migrate] Existing indexes:', indexes.map((i) => i.name).join(', '));

    // Check for any potential duplicate conflicts under resolved (user, category, startDate, endDate).
    const seen = new Map();
    const conflicts = [];
    let legacyMonthlyCount = 0;

    for (const doc of docs) {
      const resolved = resolveBudgetPeriod(doc);
      if (!resolved) continue;
      if (resolved.isLegacyMonthly) legacyMonthlyCount += 1;
      const key = `${String(doc.user)}|${doc.category}|${resolved.startDate}|${resolved.endDate}`;
      if (seen.has(key)) {
        conflicts.push({ existingId: String(seen.get(key)), duplicateId: String(doc._id), key });
      } else {
        seen.set(key, doc._id);
      }
    }

    console.log(`[migrate] Legacy monthly budgets preserved untouched: ${legacyMonthlyCount}`);
    console.log(`[migrate] Duplicate date-range conflicts detected: ${conflicts.length}`);
    if (conflicts.length > 0) {
      console.error('[migrate] Aborting due to conflicts:', JSON.stringify(conflicts, null, 2));
      process.exitCode = 1;
      return;
    }

    const hasLegacyIndex = indexes.some((i) => i.name === LEGACY_INDEX_NAME);
    const hasNewIndex = indexes.some((i) => i.name === NEW_INDEX_NAME);
    console.log(`[migrate] Has legacy index (${LEGACY_INDEX_NAME}): ${hasLegacyIndex}`);
    console.log(`[migrate] Has new partial index (${NEW_INDEX_NAME}): ${hasNewIndex}`);

    if (!shouldApply) {
      console.log('[migrate] Dry-run complete. No indexes or documents were changed.');
      return;
    }

    if (hasLegacyIndex) {
      await col.dropIndex(LEGACY_INDEX_NAME);
      console.log(`[migrate] Dropped legacy index: ${LEGACY_INDEX_NAME}`);
    }
    if (!hasNewIndex) {
      await col.createIndex(NEW_INDEX_KEY, NEW_INDEX_OPTIONS);
      console.log(`[migrate] Created partial unique index: ${NEW_INDEX_NAME}`);
    }
    console.log('[migrate] Index migration completed successfully. All budget documents preserved.');
  } finally {
    await client.close();
  }
}

run().catch((err) => {
  console.error('[migrate] Failed:', err.message);
  process.exit(1);
});
