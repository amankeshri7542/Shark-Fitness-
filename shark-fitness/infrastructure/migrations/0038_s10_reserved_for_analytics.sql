-- S10 builder B placeholder. Builder A (feat/s10-analytics) owns 0038_s10_analytics; this file only keeps the
-- Drizzle journal and snapshot chain whole so 0039_s10_franchise can be generated and migrated on this branch.
-- It changes nothing in the database. Dropped at the merge, where 0039 is re-chained after builder A's 0038.
SELECT 1;
