import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cors from 'cors';
import { config } from './config.js';
import {
  hashPassword,
  verifyPassword,
  signToken,
  sanitizeUser,
  createAuthMiddleware,
} from './auth.js';
import { parseMatchRow, computeScorecard } from './cricket.js';
import {
  placePrediction,
  getLeaderboard,
  getUserPredictions,
  getNextOpenOver,
  getPredictionCounts,
} from './predictions.js';
import {
  createChatRateLimiter,
  getRecentChatMessages,
  saveChatMessage,
} from './chat.js';
import {
  moderateChatMessage,
  answerMatchQuestion,
  getActiveAiProvider,
} from './ai.js';
import { getMatchBalls, getInningsSummaries } from './simulator.js';

export function createApp({ db, pubsub, engine, wsHub }) {
  const app = express();
  const { optionalAuth, requireAuth, requireRole } = createAuthMiddleware(db);
  const chatRateLimiter = createChatRateLimiter();
  const chatFloodLimiter = createChatRateLimiter({ max: 20, windowMs: 10_000 });

  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  // --- Health ---
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      instance: config.instanceId,
      pubsub: pubsub.mode,
      aiProvider: getActiveAiProvider().name,
      wsConnections: wsHub ? wsHub.getStats().totalConnections : 0,
    });
  });

  // --- Auth (M1) ---
  app.post('/api/auth/signup', (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const name = String(req.body?.name || '').trim();

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'Valid email is required' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }
    if (name.length < 2) {
      return res.status(400).json({ error: 'Name must be at least 2 characters' });
    }

    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existing) {
      return res.status(409).json({ error: 'An account with this email already exists' });
    }

    // Security: signup ALWAYS assigns 'fan' role regardless of client payload
    const info = db
      .prepare('INSERT INTO users (email, password_hash, name, role) VALUES (?, ?, ?, ?)')
      .run(email, hashPassword(password), name.slice(0, 60), 'fan');

    const userRow = db
      .prepare('SELECT id, email, name, role, created_at FROM users WHERE id = ?')
      .get(Number(info.lastInsertRowid));
    const user = sanitizeUser(userRow);
    const token = signToken({ sub: user.id, email: user.email, role: user.role });

    return res.status(201).json({ token, user });
  });

  app.post('/api/auth/login', (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const userRow = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    if (!userRow || !verifyPassword(password, userRow.password_hash)) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const user = sanitizeUser(userRow);
    const token = signToken({ sub: user.id, email: user.email, role: user.role });
    return res.json({ token, user });
  });

  app.get('/api/auth/me', requireAuth, (req, res) => {
    res.json({ user: req.user });
  });

  // --- Matches & Live Feed (M2) ---
  app.get('/api/matches', (_req, res) => {
    const rows = db.prepare('SELECT * FROM matches ORDER BY is_demo DESC, id ASC').all();
    const matches = rows.map((row) => {
      const match = parseMatchRow(row);
      const balls = getMatchBalls(db, match.id, { edition: match.currentEdition });
      const scorecard = computeScorecard(match, balls);
      return {
        ...match,
        scorecard,
      };
    });
    res.json({ matches });
  });

  app.get('/api/matches/:id', optionalAuth, (req, res) => {
    const matchRow = db.prepare('SELECT * FROM matches WHERE id = ?').get(req.params.id);
    if (!matchRow) {
      return res.status(404).json({ error: 'Match not found' });
    }
    const match = parseMatchRow(matchRow);
    const balls = getMatchBalls(db, match.id, { edition: match.currentEdition });
    const scorecard = computeScorecard(match, balls);
    const nextOpenOver = getNextOpenOver(db, matchRow);
    const summaries = getInningsSummaries(db, match.id, match.currentEdition);
    const crowdSplit = nextOpenOver
      ? getPredictionCounts(db, match.id, match.currentEdition, nextOpenOver.innings, nextOpenOver.over)
      : null;

    res.json({
      match,
      scorecard,
      nextOpenOver,
      crowdSplit,
      summaries,
      myPredictions: req.user ? getUserPredictions(db, match.id, req.user.id, match.currentEdition) : [],
      aiProvider: getActiveAiProvider().name,
    });
  });

  // Contract: GET /api/matches/:id/balls?since=<seq> -> { "balls": [...] }
  app.get('/api/matches/:id/balls', (req, res) => {
    const matchRow = db.prepare('SELECT * FROM matches WHERE id = ?').get(req.params.id);
    if (!matchRow) {
      return res.status(404).json({ error: 'Match not found' });
    }

    const sinceParam = req.query.since;
    const since = sinceParam != null && sinceParam !== '' ? Number(sinceParam) : 0;
    if (!Number.isFinite(since) || since < 0) {
      return res.status(400).json({ error: 'since must be a non-negative integer' });
    }

    const balls = getMatchBalls(db, matchRow.id, {
      edition: since > 0 ? null : matchRow.current_edition,
      since: since > 0 ? Math.floor(since) : null,
    });

    res.json({ balls });
  });

  app.get('/api/matches/:id/summaries', (req, res) => {
    const matchRow = db.prepare('SELECT * FROM matches WHERE id = ?').get(req.params.id);
    if (!matchRow) return res.status(404).json({ error: 'Match not found' });
    res.json({ summaries: getInningsSummaries(db, matchRow.id, matchRow.current_edition) });
  });

  // --- Predictions & Leaderboard (M4) ---
  app.post('/api/matches/:id/predictions', requireAuth, async (req, res) => {
    const matchRow = db.prepare('SELECT * FROM matches WHERE id = ?').get(req.params.id);
    if (!matchRow) {
      return res.status(404).json({ error: 'Match not found' });
    }

    try {
      const prediction = placePrediction(db, {
        matchRow,
        userId: req.user.id,
        innings: req.body?.innings,
        over: req.body?.over,
        bucket: req.body?.bucket,
      });
      const crowdSplit = getPredictionCounts(
        db,
        matchRow.id,
        matchRow.current_edition,
        prediction.innings,
        prediction.over
      );
      await pubsub.emitEvent(matchRow.id, {
        type: 'prediction_update',
        action: 'placed',
        innings: prediction.innings,
        over: prediction.over,
        crowdSplit,
      });

      res.status(201).json({ prediction, crowdSplit });
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message, code: err.code || undefined });
    }
  });

  app.get('/api/matches/:id/predictions/me', requireAuth, (req, res) => {
    const matchRow = db.prepare('SELECT * FROM matches WHERE id = ?').get(req.params.id);
    if (!matchRow) return res.status(404).json({ error: 'Match not found' });
    res.json({
      predictions: getUserPredictions(db, matchRow.id, req.user.id),
      nextOpenOver: getNextOpenOver(db, matchRow),
    });
  });

  app.get('/api/matches/:id/leaderboard', optionalAuth, (req, res) => {
    const matchRow = db.prepare('SELECT * FROM matches WHERE id = ?').get(req.params.id);
    if (!matchRow) return res.status(404).json({ error: 'Match not found' });

    const leaderboard = getLeaderboard(db, matchRow.id);
    const me = req.user ? leaderboard.find((e) => e.userId === req.user.id) || null : null;
    res.json({ leaderboard, me });
  });

  // --- Fan Chat (M5) ---
  app.get('/api/matches/:id/chat', (req, res) => {
    const matchRow = db.prepare('SELECT * FROM matches WHERE id = ?').get(req.params.id);
    if (!matchRow) return res.status(404).json({ error: 'Match not found' });
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 50)));
    res.json({ messages: getRecentChatMessages(db, matchRow.id, limit) });
  });

  app.post('/api/matches/:id/chat', requireAuth, async (req, res) => {
    const matchRow = db.prepare('SELECT * FROM matches WHERE id = ?').get(req.params.id);
    if (!matchRow) return res.status(404).json({ error: 'Match not found' });

    const text = String(req.body?.text || '').trim();
    if (!text) {
      return res.status(400).json({ error: 'Message text is required' });
    }
    if (text.length > 300) {
      return res.status(400).json({ error: 'Message must be 300 characters or fewer' });
    }

    // Anti-flood guard before moderation + strict 5/10s limiter for posted messages
    const flood = chatFloodLimiter.check(req.user.id);
    if (!flood.allowed) {
      res.set('Retry-After', String(flood.retryAfterSeconds));
      return res.status(429).json({
        error: `Too many chat attempts. Try again in ${flood.retryAfterSeconds}s.`,
        retryAfterSeconds: flood.retryAfterSeconds,
      });
    }

    const ratePeek = chatRateLimiter.peek(req.user.id);
    if (!ratePeek.allowed) {
      res.set('Retry-After', String(ratePeek.retryAfterSeconds));
      return res.status(429).json({
        error: `Rate limit exceeded (max ${config.chatRateLimitMax} messages per ${config.chatRateLimitWindowMs / 1000}s). Try again in ${ratePeek.retryAfterSeconds}s.`,
        retryAfterSeconds: ratePeek.retryAfterSeconds,
      });
    }

    // AI / heuristic moderation -> HTTP 422 on abuse (doesn't consume valid quota slot)
    const moderation = await moderateChatMessage(text);
    if (!moderation.allowed) {
      return res.status(422).json({
        error: 'Message blocked by moderation',
        reason: moderation.reason,
        flagged: true,
        source: moderation.source,
      });
    }

    const remainingInWindow = chatRateLimiter.record(req.user.id);
    const message = saveChatMessage(db, {
      matchId: matchRow.id,
      user: req.user,
      text,
    });

    await pubsub.emitEvent(matchRow.id, { type: 'chat', message });
    res.status(201).json({ message, remainingInWindow });
  });

  // --- Ask the Match (M6b) ---
  app.post('/api/matches/:id/ask', optionalAuth, async (req, res) => {
    const matchRow = db.prepare('SELECT * FROM matches WHERE id = ?').get(req.params.id);
    if (!matchRow) return res.status(404).json({ error: 'Match not found' });

    const question = String(req.body?.question || '').trim();
    if (!question) {
      return res.status(400).json({ error: 'question is required' });
    }

    const match = parseMatchRow(matchRow);
    const balls = getMatchBalls(db, match.id, { edition: match.currentEdition });
    const scorecard = computeScorecard(match, balls);
    const summaries = getInningsSummaries(db, match.id, match.currentEdition);

    const result = await answerMatchQuestion(question, match, scorecard, balls, summaries);
    res.json(result);
  });

  // --- Admin Simulate (M1 + Contract) ---
  app.post('/api/matches/:id/simulate', requireAuth, requireRole('admin'), async (req, res) => {
    const matchRow = db.prepare('SELECT * FROM matches WHERE id = ?').get(req.params.id);
    if (!matchRow) return res.status(404).json({ error: 'Match not found' });

    try {
      const action = req.body?.action;
      if (action === 'reset') {
        const result = await engine.resetMatch(matchRow.id);
        return res.json({ action: 'reset', ...result });
      }
      if (action === 'pause') {
        engine.setPaused(true);
        return res.json({ action: 'pause', paused: true });
      }
      if (action === 'resume') {
        engine.setPaused(false);
        return res.json({ action: 'resume', paused: false });
      }
      if (action === 'next_over') {
        const results = [];
        for (let i = 0; i < 6; i += 1) {
          const cur = db.prepare('SELECT status FROM matches WHERE id = ?').get(matchRow.id);
          if (cur.status === 'completed') break;
          results.push(await engine.recordDelivery(matchRow.id, { outcome: req.body?.outcome }));
        }
        return res.json({
          action: 'next_over',
          count: results.length,
          balls: results.map((r) => r.ball),
          scorecard: results[results.length - 1]?.scorecard || null,
        });
      }

      const count = Math.min(12, Math.max(1, Number(req.body?.count || 1)));
      const outcome = req.body?.outcome || null;
      const results = [];
      for (let i = 0; i < count; i += 1) {
        results.push(await engine.recordDelivery(matchRow.id, { outcome }));
      }
      return res.json({
        ball: results[results.length - 1].ball,
        balls: results.map((r) => r.ball),
        scorecard: results[results.length - 1].scorecard,
      });
    } catch (err) {
      return res.status(err.status || 400).json({ error: err.message });
    }
  });

  // --- Serve built React PWA client in production ---
  if (fs.existsSync(config.clientDistDir)) {
    app.use(express.static(config.clientDistDir));
    app.get(/^(?!\/api|\/ws).*/, (_req, res) => {
      res.sendFile(path.join(config.clientDistDir, 'index.html'));
    });
  }

  // --- Error handler ---
  app.use((err, _req, res, _next) => {
    console.error('[express] error:', err);
    res.status(err.status || 500).json({ error: err.message || 'Internal server error' });
  });

  return app;
}
