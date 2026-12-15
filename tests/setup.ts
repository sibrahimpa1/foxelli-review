// Imported first, before any module reads the config: retries wait milliseconds, not seconds, in tests.
process.env.REVIEW_RETRY_BASE_MS ??= "3";
