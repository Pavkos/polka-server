-- «Полка» — the shared server's database (Cloudflare D1 / SQLite), schema 8.
-- Every reader has a library card (users.id is its number). Every row of reading
-- data belongs to one card (user_id); every query filters by it.
-- Everything the Kindle sends is upserted, so a repeated sync never doubles anything.

CREATE TABLE IF NOT EXISTS meta (          -- server-wide values (schema version, daily counters, the APNs token in use)
  k TEXT PRIMARY KEY,
  v TEXT
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,    -- the library card number; never reused
  created INTEGER NOT NULL,
  pw_hash TEXT,                            -- pbkdf2$<iterations>$<salt>$<hash>
  fail_n INTEGER NOT NULL DEFAULT 0,       -- failed logins in the current 15 minutes
  fail_t INTEGER NOT NULL DEFAULT 0,
  files TEXT                               -- KV key prefix; NULL means 'u<id>/' ('' for card 1, from before cards)
);

CREATE TABLE IF NOT EXISTS user_meta (     -- per-card values: last_sync, books_hash, device, device_settings, daily_cache
  user_id INTEGER NOT NULL,
  k TEXT NOT NULL,
  v TEXT,
  PRIMARY KEY (user_id, k)
);

CREATE TABLE IF NOT EXISTS devices (       -- readers (Kindles, Xteinks) and phones with the app (the key itself is never stored)
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'kindle',     -- kindle | xteink (readers) | iphone
  hw TEXT,                                 -- the device's own stable id (a phone: its install id): pairing or logging in again replaces its old key
  token_hash TEXT NOT NULL UNIQUE,         -- sha256 of the device's key
  model TEXT,
  polka TEXT,                              -- our software on it: the plugin, the firmware, the app
  koreader TEXT,                           -- reader software version (KOReader on a Kindle, firmware on an Xteink, iOS on an iPhone)
  created INTEGER NOT NULL,
  seen INTEGER,
  via_device TEXT,                         -- a phone that logged in with a reader's code: that reader (removing it removes the phone)
  push_token TEXT,                         -- a phone's APNs device token (hex); NULL: no notifications
  push_env TEXT,                           -- sandbox | production: which APNs the token is for
  tz INTEGER,                              -- the phone's time zone, minutes east of UTC (Almaty: 300)
  notify TEXT,                             -- JSON: the notifications the phone wants, {"delivery":true,"streak":true}
  streak_day INTEGER                       -- the phone's local day (days since 1970) it was last reminded of its streak
);
CREATE INDEX IF NOT EXISTS devices_user ON devices(user_id);
CREATE INDEX IF NOT EXISTS devices_push ON devices(push_token) WHERE push_token IS NOT NULL;

CREATE TABLE IF NOT EXISTS device_books (  -- which device has which book file, and where
  user_id INTEGER NOT NULL,
  device_id TEXT NOT NULL,
  book_id TEXT NOT NULL,
  path TEXT,
  shelf TEXT,
  file_id TEXT,
  added INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, device_id, book_id)
);
CREATE INDEX IF NOT EXISTS device_books_book ON device_books(user_id, book_id, device_id);

CREATE TABLE IF NOT EXISTS positions (     -- the last place in a book on each device
  user_id INTEGER NOT NULL,
  book_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  t INTEGER NOT NULL,                      -- when the reader was there (unix time)
  percent REAL,
  spine INTEGER,                           -- 0-based spine item (EPUB chapter file) ...
  frac REAL,                               -- ... and how far into it (0..1): what both devices understand
  xp TEXT,                                 -- KOReader xpointer (exact on Kindle)
  cp TEXT,                                 -- CrossPoint position (exact on Xteink)
  received INTEGER NOT NULL DEFAULT 0,     -- when the server got it (unix time): what positions_since compares
  PRIMARY KEY (user_id, book_id, device_id)
);
CREATE INDEX IF NOT EXISTS positions_t ON positions(user_id, t);
CREATE INDEX IF NOT EXISTS positions_received ON positions(user_id, received);

CREATE TABLE IF NOT EXISTS pairings (      -- a Kindle waiting to be connected: code on its screen, link in the QR
  code_hash TEXT PRIMARY KEY,              -- sha256('c:' + 6-digit code)
  link_hash TEXT NOT NULL UNIQUE,          -- sha256('l:' + the long secret in the QR link)
  poll_hash TEXT NOT NULL UNIQUE,          -- sha256('p:' + the Kindle's own polling secret)
  created INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  info TEXT,                               -- JSON: model, polka, koreader
  user_id INTEGER,                         -- set when a card claims it on the site
  claimed INTEGER
);

CREATE TABLE IF NOT EXISTS login_codes (   -- one-time codes a device shows to log in on the site
  code_hash TEXT PRIMARY KEY,              -- sha256('lc:<card>:<6-digit code>')
  user_id INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  device_id TEXT                           -- the device that showed it
);

CREATE TABLE IF NOT EXISTS hits (          -- rate limits: a counter per key and window
  k TEXT PRIMARY KEY,
  n INTEGER NOT NULL,
  reset INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS trash (         -- KV keys to delete in the background (account deletion, stale uploads)
  k TEXT PRIMARY KEY,
  t INTEGER NOT NULL
);

-- Books: the Kindle's library (one row per file) plus books only known from
-- the reading statistics (read before, file gone). id = KOReader's partial md5
-- when known, otherwise "p:" + a hash of the file's path.
CREATE TABLE IF NOT EXISTS books (
  user_id INTEGER NOT NULL,
  id TEXT NOT NULL,
  md5 TEXT,
  path TEXT,
  shelf TEXT,
  title TEXT,
  authors TEXT,
  series TEXT,
  lang TEXT,
  fmt TEXT,
  size INTEGER,
  pages INTEGER,
  status TEXT,             -- new | reading | complete | abandoned
  percent REAL,
  finished TEXT,           -- YYYY-MM-DD, when marked as read
  last_open INTEGER,       -- unix time
  added INTEGER,           -- unix time the file appeared (or was uploaded)
  in_library INTEGER NOT NULL DEFAULT 1,
  cover INTEGER NOT NULL DEFAULT 0,       -- 1: an image is stored in KV
  cover_tries INTEGER NOT NULL DEFAULT 0,
  cover_at INTEGER,        -- when the Kindle sent its cover (a daily budget of KV writes)
  source TEXT,             -- kindle | site
  updated INTEGER,
  folder TEXT,
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS books_last_open ON books(user_id, last_open);
CREATE INDEX IF NOT EXISTS books_cover_at ON books(user_id, cover_at);

-- Reading sessions, built on the Kindle from the statistics plugin's page rows.
CREATE TABLE IF NOT EXISTS sessions (
  user_id INTEGER NOT NULL,
  book_id TEXT NOT NULL,
  start INTEGER NOT NULL,  -- unix time
  stop INTEGER NOT NULL,
  seconds INTEGER NOT NULL,
  pages INTEGER NOT NULL,
  first_page INTEGER,
  last_page INTEGER,
  total_pages INTEGER,
  device_id TEXT,
  PRIMARY KEY (user_id, book_id, start)
);
CREATE INDEX IF NOT EXISTS sessions_start ON sessions(user_id, start);

-- Highlights and notes from the books' sidecars.
CREATE TABLE IF NOT EXISTS highlights (
  user_id INTEGER NOT NULL,
  id TEXT NOT NULL,
  book_id TEXT NOT NULL,
  text TEXT NOT NULL,
  note TEXT,
  chapter TEXT,
  page INTEGER,
  created TEXT,            -- "YYYY-MM-DD HH:MM:SS", the Kindle's local time
  ord INTEGER,
  updated INTEGER,
  device_id TEXT,          -- the device it came from: each device's list replaces only its own
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS highlights_book ON highlights(user_id, book_id);
CREATE INDEX IF NOT EXISTS highlights_created ON highlights(user_id, created);

-- Books uploaded on the site, waiting for (or delivered to) the reader's devices.
-- The file itself sits in KV as part:<id>:<n> parts; retained uploads stay available after delivery.
CREATE TABLE IF NOT EXISTS inbox (
  id TEXT PRIMARY KEY,     -- random, unique across cards
  user_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  title TEXT,
  authors TEXT,
  fmt TEXT,
  size INTEGER NOT NULL,
  parts INTEGER NOT NULL DEFAULT 0,
  shelf TEXT,
  status TEXT NOT NULL,    -- uploading | ready | delivered | failed | cancelled | expired
  created INTEGER NOT NULL,
  delivered INTEGER,
  path TEXT,
  book_id TEXT,
  cover INTEGER NOT NULL DEFAULT 0,
  got INTEGER NOT NULL DEFAULT 0,  -- bit n set: part n is in KV
  error TEXT,
  targets TEXT,            -- JSON list of device ids to deliver to; NULL: the first device that asks
  delivered_to TEXT NOT NULL DEFAULT '[]',
  retained INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS inbox_user ON inbox(user_id, status);
CREATE INDEX IF NOT EXISTS inbox_library ON inbox(user_id, retained, book_id);

-- Browser sessions (the cookie holds the token, the table its hash).
CREATE TABLE IF NOT EXISTS web_sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  created INTEGER NOT NULL,
  seen INTEGER NOT NULL,
  agent TEXT,              -- not kept any more (always NULL)
  via TEXT,                -- password | code | new
  device_id TEXT           -- for a login by a device's code: that device (its removal ends the session)
);
CREATE INDEX IF NOT EXISTS web_sessions_user ON web_sessions(user_id);

CREATE TABLE IF NOT EXISTS book_aliases (
  user_id INTEGER NOT NULL,
  file_id TEXT NOT NULL,
  book_id TEXT NOT NULL,
  PRIMARY KEY (user_id, file_id)
);
CREATE INDEX IF NOT EXISTS book_aliases_book ON book_aliases(user_id, book_id);

CREATE TABLE IF NOT EXISTS book_marks (  -- what the reader says about a book; each value with the time it last changed
  user_id INTEGER NOT NULL,
  book_id TEXT NOT NULL,
  due TEXT,                -- YYYY-MM-DD: «срок возврата», the day to finish it by
  due_p REAL,              -- how far the reader was (0..1) when the date was set
  due_t INTEGER NOT NULL DEFAULT 0,
  rating INTEGER,          -- 1..5
  rating_t INTEGER NOT NULL DEFAULT 0,
  line TEXT,               -- «строчка себе», shown again a year after the book was finished
  line_t INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, book_id)
);

-- «Читаем вместе»: several cards read the same book and see how far the others are.
-- Each reader keeps their own copy (their own book id); only a name, the share read and the
-- day of the last reading are shown to the others.
CREATE TABLE IF NOT EXISTS circles (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,               -- the secret in the invitation link /t/<code>
  title TEXT NOT NULL,
  authors TEXT,
  owner INTEGER NOT NULL,                  -- the card that started it
  created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS circle_members (
  circle_id TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  name TEXT NOT NULL,                      -- how the others see this reader
  book_id TEXT,                            -- this reader's own copy; NULL: not found on the card yet
  joined INTEGER NOT NULL,
  PRIMARY KEY (circle_id, user_id)
);
CREATE INDEX IF NOT EXISTS circle_members_user ON circle_members(user_id);
-- Telegram: a private chat with the bot, linked to a card. Files and links sent to the bot
-- become books and articles of the card.
CREATE TABLE IF NOT EXISTS telegram_chats (
  chat_id INTEGER PRIMARY KEY,             -- Telegram's id of the chat
  user_id INTEGER NOT NULL,
  name TEXT,                               -- the Telegram name, shown in «Билет»
  created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS telegram_chats_user ON telegram_chats(user_id);
CREATE TABLE IF NOT EXISTS telegram_codes ( -- one-time codes of «Подключить Telegram»
  code_hash TEXT PRIMARY KEY,              -- sha256('tg:' + code)
  user_id INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
INSERT OR IGNORE INTO meta (k, v) VALUES ('schema', '8');
