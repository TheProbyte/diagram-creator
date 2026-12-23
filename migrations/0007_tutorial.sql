-- When each person finished or skipped the tutorial. Empty: it is offered the next time they open the site.
ALTER TABLE users ADD COLUMN tour_at INTEGER;
