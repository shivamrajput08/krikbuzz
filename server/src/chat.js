import { config } from './config.js';

/**
 * Sliding-window rate limiter: max 5 messages per 10 seconds per user.
 */
export function createChatRateLimiter({
  max = config.chatRateLimitMax,
  windowMs = config.chatRateLimitWindowMs,
} = {}) {
  const buckets = new Map();

  function peek(userId, now = Date.now()) {
    const key = String(userId);
    const cutoff = now - windowMs;
    const timestamps = (buckets.get(key) || []).filter((ts) => ts > cutoff);

    if (timestamps.length >= max) {
      const oldest = timestamps[0];
      const retryAfterMs = Math.max(250, oldest + windowMs - now);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      };
    }

    return {
      allowed: true,
      remaining: Math.max(0, max - timestamps.length),
      retryAfterSeconds: 0,
    };
  }

  function record(userId, now = Date.now()) {
    const key = String(userId);
    const cutoff = now - windowMs;
    const timestamps = (buckets.get(key) || []).filter((ts) => ts > cutoff);
    timestamps.push(now);
    buckets.set(key, timestamps);
    return Math.max(0, max - timestamps.length);
  }

  function check(userId, now = Date.now()) {
    const res = peek(userId, now);
    if (!res.allowed) return res;
    const remaining = record(userId, now);
    return { allowed: true, remaining, retryAfterSeconds: 0 };
  }

  function reset() {
    buckets.clear();
  }

  return { check, peek, record, reset };
}

// Fast, deterministic local moderation rules (catches clear abuse, hate, threats, slurs, spam)
const ABUSIVE_PATTERNS = [
  { regex: /\b(kill yourself|kys|i will kill|gonna kill|murder you|die in a fire|go die)\b/i, reason: 'Threat or self-harm encouragement detected' },
  { regex: /\b(idiot|moron|stupid bastard|bastard|asshole|arsehole|dumbass|motherfucker|fucker|fuck you|fuck off|shithead|bitch|slut|whore|cunt|dickhead|prick|retard|retarded)\b/i, reason: 'Abusive or profane language detected' },
  { regex: /\b(f+u+c+k+|s+h+i+t+|b+i+t+c+h+|a+s+s+h+o+l+e+|m+a+d+a+r+c+h+o+d+|b+h+e+n+c+h+o+d+|c+h+u+t+i+y+a+)\b/i, reason: 'Abusive or profane language detected' },
  { regex: /\b(f[\s._*-]*[u*][\s._*-]*c[\s._*-]*k|s[\s._*-]*h[\s._*-]*[i*][\s._*-]*t|b[\s._*-]*[i*][\s._*-]*t[\s._*-]*c[\s._*-]*h)\b/i, reason: 'Abusive or profane language detected' },
  { regex: /\b(nigger|nigga|faggot|kike|chink|paki|spic)\b/i, reason: 'Hate speech or slur detected' },
  { regex: /\b(hate all|scum of the earth|subhuman|go back to your country)\b/i, reason: 'Hate speech or harassment detected' },
  { regex: /\b(you are trash|loser idiot|shut up idiot|worthless scum|kill him|beat him up)\b/i, reason: 'Harassment or abusive language detected' },
  { regex: /\b(fix the match|scam link|free crypto|click here for money|whatsapp \+?\d{7,})\b/i, reason: 'Spam or scam message detected' },
];

export function normalizeLeetspeak(text) {
  return text
    .toLowerCase()
    .replace(/@/g, 'a')
    .replace(/0/g, 'o')
    .replace(/1/g, 'i')
    .replace(/3/g, 'e')
    .replace(/4/g, 'a')
    .replace(/5/g, 's')
    .replace(/\$/g, 's')
    .replace(/\*/g, '')
    .replace(/([a-z])\1{2,}/g, '$1$1');
}

export function runHeuristicModeration(text) {
  const cleaned = String(text || '').trim();
  if (!cleaned) {
    return { allowed: false, reason: 'Message cannot be empty', source: 'validation' };
  }
  if (cleaned.length > 300) {
    return { allowed: false, reason: 'Message must be 300 characters or fewer', source: 'validation' };
  }

  const normalized = normalizeLeetspeak(cleaned);
  for (const rule of ABUSIVE_PATTERNS) {
    if (rule.regex.test(cleaned) || rule.regex.test(normalized)) {
      return { allowed: false, reason: rule.reason, source: 'heuristic' };
    }
  }

  return { allowed: true, reason: null, source: 'heuristic' };
}

export function getRecentChatMessages(db, matchId, limit = 50) {
  const rows = db
    .prepare(
      `SELECT id, match_id, user_id, user_name, user_role, text, created_at
       FROM chat_messages
       WHERE match_id = ?
       ORDER BY id DESC
       LIMIT ?`
    )
    .all(matchId, limit)
    .reverse();

  return rows.map((r) => ({
    id: r.id,
    matchId: r.match_id,
    userId: r.user_id,
    userName: r.user_name,
    userRole: r.user_role,
    text: r.text,
    createdAt: r.created_at,
  }));
}

export function saveChatMessage(db, { matchId, user, text }) {
  const info = db
    .prepare(
      `INSERT INTO chat_messages (match_id, user_id, user_name, user_role, text)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(matchId, user.id, user.name, user.role, text.trim());

  const row = db
    .prepare(
      `SELECT id, match_id, user_id, user_name, user_role, text, created_at
       FROM chat_messages WHERE id = ?`
    )
    .get(Number(info.lastInsertRowid));

  return {
    id: row.id,
    matchId: row.match_id,
    userId: row.user_id,
    userName: row.user_name,
    userRole: row.user_role,
    text: row.text,
    createdAt: row.created_at,
  };
}
