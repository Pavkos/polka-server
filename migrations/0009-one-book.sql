-- One book on several devices: what each of them knows about it (src/one-book.js says the rules).
-- done: 1, this device holds the mark «Прочитано»: only such a device takes it off by saying «reading».
-- back: when this device took the file anew after it had read it (unix time; 0: never): it gets its own place back once.
ALTER TABLE device_books ADD COLUMN done INTEGER NOT NULL DEFAULT 0;
ALTER TABLE device_books ADD COLUMN back INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS device_books_back ON device_books(user_id, device_id) WHERE back > 0;
-- When «Прочитано» was last set or taken off (unix time).
ALTER TABLE books ADD COLUMN done_t INTEGER NOT NULL DEFAULT 0;
-- When the server got the newest of the marks: what marks_since compares.
ALTER TABLE book_marks ADD COLUMN received INTEGER NOT NULL DEFAULT 0;
UPDATE book_marks SET received = MAX(due_t, rating_t, line_t);
-- Every KOReader sends its books once more: a «Прочитано» that another device had wiped comes back.
DELETE FROM user_meta WHERE k IN (SELECT 'books_hash:' || id FROM devices WHERE kind = 'kindle');
UPDATE meta SET v = '9' WHERE k = 'schema' AND v = '8';
