-- When each person last used the site, shown to managers on the People page.
ALTER TABLE users ADD COLUMN last_seen_at INTEGER;
UPDATE users SET last_seen_at = (SELECT max(created_at) FROM sessions WHERE sessions.user_id = users.id);
