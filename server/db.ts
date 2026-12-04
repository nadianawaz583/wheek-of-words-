import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const dataDir = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

export const db = new DatabaseSync(path.join(dataDir, 'wheelofwords.db'));

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
`);

export function initDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS auth_accounts (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      email_verified INTEGER NOT NULL DEFAULT 0,
      verification_code TEXT,
      reset_token TEXT,
      reset_expires_at TEXT,
      two_factor_secret TEXT,
      two_factor_enabled INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS app_secrets (
      key TEXT PRIMARY KEY,
      value_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS profiles (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      bio TEXT NOT NULL DEFAULT '',
      website TEXT NOT NULL DEFAULT '',
      avatar_url TEXT NOT NULL DEFAULT '',
      cover_url TEXT NOT NULL DEFAULT '',
      is_private INTEGER NOT NULL DEFAULT 0,
      is_verified INTEGER NOT NULL DEFAULT 0,
      is_suspended INTEGER NOT NULL DEFAULT 0,
      role TEXT NOT NULL DEFAULT 'user',
      email_verified INTEGER NOT NULL DEFAULT 0,
      two_factor_enabled INTEGER NOT NULL DEFAULT 0,
      last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS user_settings (
      user_id TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
      theme TEXT NOT NULL DEFAULT 'dark',
      show_online_status INTEGER NOT NULL DEFAULT 1,
      show_last_seen INTEGER NOT NULL DEFAULT 1,
      allow_message_requests INTEGER NOT NULL DEFAULT 1,
      push_notifications INTEGER NOT NULL DEFAULT 1,
      story_privacy TEXT NOT NULL DEFAULT 'everyone',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS admin_roles (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'admin',
      granted_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS follows (
      id TEXT PRIMARY KEY,
      follower_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      following_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'accepted',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(follower_id, following_id)
    );

    CREATE TABLE IF NOT EXISTS blocks (
      id TEXT PRIMARY KEY,
      blocker_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      blocked_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(blocker_id, blocked_id)
    );

    CREATE TABLE IF NOT EXISTS close_friends (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      friend_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(user_id, friend_id)
    );

    CREATE TABLE IF NOT EXISTS posts (
      id TEXT PRIMARY KEY,
      author_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      caption TEXT NOT NULL DEFAULT '',
      location TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'creative',
      repost_of_id TEXT REFERENCES posts(id) ON DELETE SET NULL,
      is_archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS post_media (
      id TEXT PRIMARY KEY,
      post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      media_url TEXT NOT NULL,
      media_type TEXT NOT NULL DEFAULT 'image',
      filter_name TEXT NOT NULL DEFAULT 'normal',
      aspect_ratio TEXT NOT NULL DEFAULT '4:5',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS likes (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      post_id TEXT REFERENCES posts(id) ON DELETE CASCADE,
      reel_id TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(user_id, post_id),
      UNIQUE(user_id, reel_id)
    );

    CREATE TABLE IF NOT EXISTS comments (
      id TEXT PRIMARY KEY,
      author_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      post_id TEXT REFERENCES posts(id) ON DELETE CASCADE,
      reel_id TEXT,
      parent_id TEXT REFERENCES comments(id) ON DELETE CASCADE,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS hashtags (
      id TEXT PRIMARY KEY,
      tag TEXT NOT NULL UNIQUE,
      usage_count INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS post_hashtags (
      post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      hashtag_id TEXT NOT NULL REFERENCES hashtags(id) ON DELETE CASCADE,
      PRIMARY KEY(post_id, hashtag_id)
    );

    CREATE TABLE IF NOT EXISTS mentions (
      id TEXT PRIMARY KEY,
      mentioned_user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      actor_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      post_id TEXT REFERENCES posts(id) ON DELETE CASCADE,
      comment_id TEXT REFERENCES comments(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS saved_posts (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      post_id TEXT REFERENCES posts(id) ON DELETE CASCADE,
      reel_id TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(user_id, post_id),
      UNIQUE(user_id, reel_id)
    );

    CREATE TABLE IF NOT EXISTS stories (
      id TEXT PRIMARY KEY,
      author_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      media_url TEXT NOT NULL,
      media_type TEXT NOT NULL DEFAULT 'image',
      caption TEXT NOT NULL DEFAULT '',
      music_title TEXT NOT NULL DEFAULT '',
      overlays_json TEXT NOT NULL DEFAULT '[]',
      poll_question TEXT NOT NULL DEFAULT '',
      poll_options_json TEXT NOT NULL DEFAULT '[]',
      question_prompt TEXT NOT NULL DEFAULT '',
      privacy TEXT NOT NULL DEFAULT 'everyone',
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS story_views (
      id TEXT PRIMARY KEY,
      story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
      viewer_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      viewed_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(story_id, viewer_id)
    );

    CREATE TABLE IF NOT EXISTS story_reactions (
      id TEXT PRIMARY KEY,
      story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      emoji TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS story_poll_votes (
      id TEXT PRIMARY KEY,
      story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      option_index INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(story_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS story_question_answers (
      id TEXT PRIMARY KEY,
      story_id TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      answer_text TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS story_highlights (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      cover_url TEXT NOT NULL DEFAULT '',
      story_ids_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS reels (
      id TEXT PRIMARY KEY,
      author_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      video_url TEXT NOT NULL,
      poster_url TEXT NOT NULL DEFAULT '',
      caption TEXT NOT NULL DEFAULT '',
      sound_name TEXT NOT NULL DEFAULT 'Original Audio',
      trim_start REAL NOT NULL DEFAULT 0,
      trim_end REAL NOT NULL DEFAULT 0,
      duration_seconds REAL NOT NULL DEFAULT 15,
      views_count INTEGER NOT NULL DEFAULT 0,
      reposts_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS reel_views (
      id TEXT PRIMARY KEY,
      reel_id TEXT NOT NULL REFERENCES reels(id) ON DELETE CASCADE,
      viewer_id TEXT,
      viewed_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      is_group INTEGER NOT NULL DEFAULT 0,
      title TEXT NOT NULL DEFAULT '',
      avatar_url TEXT NOT NULL DEFAULT '',
      disappearing_seconds INTEGER NOT NULL DEFAULT 0,
      created_by TEXT REFERENCES profiles(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS conversation_members (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'member',
      is_pinned INTEGER NOT NULL DEFAULT 0,
      is_archived INTEGER NOT NULL DEFAULT 0,
      is_muted INTEGER NOT NULL DEFAULT 0,
      is_request INTEGER NOT NULL DEFAULT 0,
      last_read_at TEXT NOT NULL DEFAULT (datetime('now')),
      joined_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(conversation_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      sender_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      reply_to_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
      message_type TEXT NOT NULL DEFAULT 'text',
      body TEXT NOT NULL DEFAULT '',
      is_edited INTEGER NOT NULL DEFAULT 0,
      is_deleted INTEGER NOT NULL DEFAULT 0,
      delivered_at TEXT NOT NULL DEFAULT (datetime('now')),
      expires_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS message_attachments (
      id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      file_url TEXT NOT NULL,
      file_name TEXT NOT NULL DEFAULT '',
      mime_type TEXT NOT NULL DEFAULT '',
      size_bytes INTEGER NOT NULL DEFAULT 0,
      duration_ms INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS message_reactions (
      id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      emoji TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(message_id, user_id, emoji)
    );

    CREATE TABLE IF NOT EXISTS calls (
      id TEXT PRIMARY KEY,
      conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
      caller_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      callee_id TEXT REFERENCES profiles(id) ON DELETE CASCADE,
      call_type TEXT NOT NULL DEFAULT 'audio',
      status TEXT NOT NULL DEFAULT 'ringing',
      started_at TEXT NOT NULL DEFAULT (datetime('now')),
      ended_at TEXT,
      duration_seconds INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      recipient_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      actor_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
      type TEXT NOT NULL,
      entity_id TEXT,
      title TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL DEFAULT '',
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY,
      reporter_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS live_streams (
      id TEXT PRIMARY KEY,
      host_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'creative',
      thumbnail_url TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'live',
      peak_viewers INTEGER NOT NULL DEFAULT 1,
      saved_reel_id TEXT,
      started_at TEXT NOT NULL DEFAULT (datetime('now')),
      ended_at TEXT
    );

    CREATE TABLE IF NOT EXISTS live_viewers (
      id TEXT PRIMARY KEY,
      stream_id TEXT NOT NULL REFERENCES live_streams(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      is_guest INTEGER NOT NULL DEFAULT 0,
      joined_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(stream_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS live_chat_messages (
      id TEXT PRIMARY KEY,
      stream_id TEXT NOT NULL REFERENCES live_streams(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS moderation_actions (
      id TEXT PRIMARY KEY,
      admin_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      action TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_posts_created ON posts(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_notifications_recipient ON notifications(recipient_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_stories_expires ON stories(expires_at DESC);
  `);

  seedInitialShowcaseData();
}

function seedInitialShowcaseData() {
  const countRow = db.prepare('SELECT COUNT(*) as cnt FROM profiles').get() as { cnt: number };
  if (countRow.cnt > 0) return;

  // Showcase public creator profiles (no auth credentials — purely public showcase content)
  const creators = [
    {
      id: 'creator_charlotte',
      username: 'charlotte_ava',
      display_name: 'Charlotte Ava',
      bio: 'Portrait filmmaker & natural light storyteller. Capturing warm twilight frames.',
      website: 'https://wheelofwords.app/charlotte',
      avatar_url: '/src/assets/images/creator_portrait_warm_1796320567636.jpg',
      cover_url: '/src/assets/images/campfire_twilight_lake_1796320568751.jpg',
      is_verified: 1,
      role: 'creator',
    },
    {
      id: 'creator_eleanor',
      username: 'eleanor_rosie',
      display_name: 'Eleanor Rosie',
      bio: 'Videomaker & photographer. Analog grain, city nights, and quiet mornings.',
      website: 'https://wheelofwords.app/eleanor',
      avatar_url: '/src/assets/images/duo_candlelight_editorial_1796320568544.jpg',
      cover_url: '/src/assets/images/artisan_cafe_table_1796320569589.jpg',
      is_verified: 1,
      role: 'creator',
    },
    {
      id: 'creator_olivia',
      username: 'olivia_kaira',
      display_name: 'Olivia Kaira',
      bio: 'Street fashion & nocturnal cinema in Tokyo & Seoul.',
      website: 'https://wheelofwords.app/olivia',
      avatar_url: '/src/assets/images/urban_night_fashion_1796320569472.jpg',
      cover_url: '/src/assets/images/urban_night_fashion_1796320569472.jpg',
      is_verified: 1,
      role: 'creator',
    },
    {
      id: 'creator_mark',
      username: 'mark07_wild',
      display_name: 'Mark Holloway',
      bio: 'Backcountry campfire journals & ambient soundscapes.',
      website: 'https://wheelofwords.app/mark',
      avatar_url: '/src/assets/images/campfire_twilight_lake_1796320568751.jpg',
      cover_url: '/src/assets/images/campfire_twilight_lake_1796320568751.jpg',
      is_verified: 0,
      role: 'creator',
    },
  ];

  const insertProfile = db.prepare(`
    INSERT INTO profiles (id, username, display_name, bio, website, avatar_url, cover_url, is_verified, role, email_verified)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `);
  const insertSettings = db.prepare(`INSERT INTO user_settings (user_id) VALUES (?)`);

  for (const c of creators) {
    insertProfile.run(c.id, c.username, c.display_name, c.bio, c.website, c.avatar_url, c.cover_url, c.is_verified, c.role);
    insertSettings.run(c.id);
  }

  // Initial showcase posts with real hashtags
  const posts = [
    {
      id: 'post_showcase_1',
      author_id: 'creator_charlotte',
      caption: 'Golden rim light behind crimson velvet curtains — shot on 35mm without modifiers. #portrait #goldenhour #analogfilm',
      location: 'Lisbon, Portugal',
      category: 'Photography',
      media: [
        { url: '/src/assets/images/creator_portrait_warm_1796320567636.jpg', type: 'image', filter: 'cinematic' },
        { url: '/src/assets/images/botanical_cat_sunlight_1796320569639.jpg', type: 'image', filter: 'warm' },
      ],
    },
    {
      id: 'post_showcase_2',
      author_id: 'creator_eleanor',
      caption: 'Late autumn cabin conversations by candlelight. Always carry a spare notebook. #editorial #candlelight #storytelling',
      location: 'Bergen, Norway',
      category: 'Art',
      media: [
        { url: '/src/assets/images/duo_candlelight_editorial_1796320568544.jpg', type: 'image', filter: 'vintage' },
      ],
    },
    {
      id: 'post_showcase_3',
      author_id: 'creator_olivia',
      caption: 'After midnight neon reflections on wet pavement. New street series dropping this week. #streetstyle #nightcinema #tokyo',
      location: 'Shinjuku, Tokyo',
      category: 'Cinema',
      media: [
        { url: '/src/assets/images/urban_night_fashion_1796320569472.jpg', type: 'image', filter: 'cinematic' },
      ],
    },
    {
      id: 'post_showcase_4',
      author_id: 'creator_mark',
      caption: 'Embers against cobalt water at dusk. Recorded 18 minutes of lakeside crackle for tonight’s soundscape. #wilderness #campfire #travel',
      location: 'Banff, Canada',
      category: 'Travel',
      media: [
        { url: '/src/assets/images/campfire_twilight_lake_1796320568751.jpg', type: 'image', filter: 'normal' },
        { url: '/src/assets/images/artisan_cafe_table_1796320569589.jpg', type: 'image', filter: 'warm' },
      ],
    },
  ];

  const insertPost = db.prepare(`
    INSERT INTO posts (id, author_id, caption, location, category, created_at)
    VALUES (?, ?, ?, ?, ?, datetime('now', ?))
  `);
  const insertMedia = db.prepare(`
    INSERT INTO post_media (id, post_id, media_url, media_type, filter_name, sort_order)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const upsertTag = db.prepare(`
    INSERT INTO hashtags (id, tag, usage_count) VALUES (?, ?, 1)
    ON CONFLICT(tag) DO UPDATE SET usage_count = usage_count + 1
  `);
  const linkTag = db.prepare(`INSERT OR IGNORE INTO post_hashtags (post_id, hashtag_id) VALUES (?, ?)`);

  posts.forEach((p, idx) => {
    insertPost.run(p.id, p.author_id, p.caption, p.location, p.category, `-${(idx + 1) * 45} minutes`);
    p.media.forEach((m, mIdx) => {
      insertMedia.run(`pm_${p.id}_${mIdx}`, p.id, m.url, m.type, m.filter, mIdx);
    });
    const tags = Array.from(new Set((p.caption.match(/#([a-zA-Z0-9_]+)/g) || []).map((t) => t.slice(1).toLowerCase())));
    for (const tag of tags) {
      const tagId = `tag_${tag}`;
      upsertTag.run(tagId, tag);
      linkTag.run(p.id, tagId);
    }
  });

  // Showcase stories expiring in 24h
  const insertStory = db.prepare(`
    INSERT INTO stories (id, author_id, media_url, media_type, caption, music_title, poll_question, poll_options_json, question_prompt, privacy, expires_at)
    VALUES (?, ?, ?, 'image', ?, ?, ?, ?, ?, 'everyone', datetime('now', '+24 hours'))
  `);
  insertStory.run(
    'story_1',
    'creator_charlotte',
    '/src/assets/images/creator_portrait_warm_1796320567636.jpg',
    'Backstage lighting test before tonight’s premiere',
    'Velvet Horizon — Studio Mix',
    '35mm or 50mm for tonight?',
    JSON.stringify(['35mm Classic', '50mm Portrait']),
    'Drop a city I should shoot next!',
  );
  insertStory.run(
    'story_2',
    'creator_eleanor',
    '/src/assets/images/artisan_cafe_table_1796320569589.jpg',
    'Morning espresso & pistachio tart before editing',
    'Quiet Mornings — Lo-Fi',
    '',
    '[]',
    '',
  );
  insertStory.run(
    'story_3',
    'creator_olivia',
    '/src/assets/images/urban_night_fashion_1796320569472.jpg',
    'Midnight stroll in Shinjuku',
    'Neon Rain — Synth',
    'Color grade pick?',
    JSON.stringify(['Amber Tungsten', 'Deep Indigo']),
    '',
  );

  // Showcase reels / shorts (with canvas/image-backed or playable fallback loops + poster)
  const insertReel = db.prepare(`
    INSERT INTO reels (id, author_id, video_url, poster_url, caption, sound_name, duration_seconds, views_count, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now', ?))
  `);
  insertReel.run(
    'reel_1',
    'creator_olivia',
    '',
    '/src/assets/images/urban_night_fashion_1796320569472.jpg',
    'How I expose for neon reflections at f/1.4 without blowing highlights. #nightcinema #filmmaking',
    'Midnight Pulse — Olivia Kaira',
    18,
    24800,
    '-3 hours',
  );
  insertReel.run(
    'reel_2',
    'creator_mark',
    '',
    '/src/assets/images/campfire_twilight_lake_1796320568751.jpg',
    'Sixty seconds of alpine twilight and campfire sparks. Put headphones on. #ambient #nature',
    'Lakeside Embers — Field Audio',
    24,
    18400,
    '-5 hours',
  );
  insertReel.run(
    'reel_3',
    'creator_eleanor',
    '',
    '/src/assets/images/botanical_cat_sunlight_1796320569639.jpg',
    'Golden hour visitor on the balcony rail. #cats #goldenhour #documentary',
    'Sunbeam — Acoustic Sketch',
    14,
    12900,
    '-8 hours',
  );

  // Showcase highlights on Eleanor's profile
  db.prepare(`
    INSERT INTO story_highlights (id, user_id, title, cover_url, story_ids_json)
    VALUES (?, ?, ?, ?, ?)
  `).run('hl_1', 'creator_eleanor', 'Café Mornings', '/src/assets/images/artisan_cafe_table_1796320569589.jpg', JSON.stringify(['story_2']));

  // Showcase live stream
  db.prepare(`
    INSERT INTO live_streams (id, host_id, title, category, thumbnail_url, status, peak_viewers)
    VALUES (?, ?, ?, ?, ?, 'live', 42)
  `).run(
    'live_1',
    'creator_mark',
    'Campfire Q&A & Color Grading Breakdown',
    'Travel',
    '/src/assets/images/campfire_twilight_lake_1796320568751.jpg',
  );

  // Showcase follows so profiles have baseline social graph
  const insertFollow = db.prepare(`INSERT OR IGNORE INTO follows (id, follower_id, following_id, status) VALUES (?, ?, ?, 'accepted')`);
  insertFollow.run(crypto.randomUUID(), 'creator_charlotte', 'creator_eleanor');
  insertFollow.run(crypto.randomUUID(), 'creator_olivia', 'creator_eleanor');
  insertFollow.run(crypto.randomUUID(), 'creator_mark', 'creator_eleanor');
  insertFollow.run(crypto.randomUUID(), 'creator_eleanor', 'creator_charlotte');
  insertFollow.run(crypto.randomUUID(), 'creator_eleanor', 'creator_olivia');
}
