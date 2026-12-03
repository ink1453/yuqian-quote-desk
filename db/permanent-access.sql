LOCK TABLE quote_desk.assistant_access IN SHARE ROW EXCLUSIVE MODE;
UPDATE quote_desk.assistant_access SET session_expires_at = NULL
 WHERE session_hash IS NOT NULL AND revoked_at IS NULL AND session_expires_at > CURRENT_TIMESTAMP;
