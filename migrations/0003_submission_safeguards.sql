-- Submission safeguards: a keyed network hash for the daily cap (never the address),
-- a coarse location bucket, and the newer plan that replaced this one from the same browser.
-- Existing rows keep NULL in all three columns; a NULL area is read as 'unknown'.
ALTER TABLE submissions ADD COLUMN network_hash TEXT;
ALTER TABLE submissions ADD COLUMN area TEXT CHECK (area IS NULL OR area IN ('local', 'state', 'outside', 'unknown'));
ALTER TABLE submissions ADD COLUMN superseded_by TEXT;
CREATE INDEX IF NOT EXISTS submissions_network ON submissions(network_hash, submitted_at);
