import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { startServer } from '../server/src/index.js';
import { config } from '../server/src/config.js';

let srv;
let baseUrl;
let wsBase;

async function jsonReq(path, options = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

function connectWs(path) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsBase}${path}`);
    const messages = [];
    ws.on('message', (raw) => {
      try {
        messages.push(JSON.parse(String(raw)));
      } catch {
        // ignore
      }
    });
    ws.on('open', () => resolve({ ws, messages }));
    ws.on('error', reject);
  });
}

async function waitFor(predicate, timeoutMs = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return false;
}

describe('Krikbuzz Live API & WebSocket contract', () => {
  before(async () => {
    srv = await startServer({
      port: 0,
      host: '127.0.0.1',
      dbPath: ':memory:',
      redisUrl: '',
      simAutoStart: false,
    });
    baseUrl = `http://127.0.0.1:${srv.port}`;
    wsBase = `ws://127.0.0.1:${srv.port}`;
  });

  after(async () => {
    await srv.stop();
  });

  let fanToken;
  let adminToken;
  let fan2Token;

  it('GET /api/health returns { status: "ok" }', async () => {
    const { status, body } = await jsonReq('/api/health');
    assert.equal(status, 200);
    assert.equal(body.status, 'ok');
  });

  it('supports signup, login, and ignores spoofed admin role on signup', async () => {
    const signup = await jsonReq('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({
        email: 'fan1@test.com',
        password: 'password123',
        name: 'Aarav',
        role: 'admin', // attempted privilege escalation must be ignored!
      }),
    });
    assert.equal(signup.status, 201);
    assert.ok(signup.body.token);
    assert.equal(signup.body.user.role, 'fan');
    fanToken = signup.body.token;

    const fan2 = await jsonReq('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({
        email: 'fan2@test.com',
        password: 'password123',
        name: 'Diya',
      }),
    });
    assert.equal(fan2.status, 201);
    fan2Token = fan2.body.token;

    const login = await jsonReq('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'fan1@test.com', password: 'password123' }),
    });
    assert.equal(login.status, 200);
    assert.ok(login.body.token);

    const adminLogin = await jsonReq('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: config.adminEmail, password: config.adminPassword }),
    });
    assert.equal(adminLogin.status, 200);
    assert.equal(adminLogin.body.user.role, 'admin');
    adminToken = adminLogin.body.token;
  });

  it('enforces admin-only POST /api/matches/:id/simulate', async () => {
    const unauth = await jsonReq('/api/matches/demo/simulate', { method: 'POST', body: '{}' });
    assert.equal(unauth.status, 401);

    const fanAttempt = await jsonReq('/api/matches/demo/simulate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}` },
      body: '{}',
    });
    assert.equal(fanAttempt.status, 403);
  });

  it('handles predictions locking, duplicate rejection, scoring, and leaderboard', async () => {
    // Predict innings 1 over 1 BEFORE over starts
    const p1 = await jsonReq('/api/matches/demo/predictions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ innings: 1, over: 1, bucket: '6-10' }),
    });
    assert.equal(p1.status, 201);

    // Duplicate prediction rejected with 409
    const dup = await jsonReq('/api/matches/demo/predictions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ innings: 1, over: 1, bucket: '0-5' }),
    });
    assert.equal(dup.status, 409);

    // Fan 2 predicts 11+ (adjacent to 6-10)
    const p2 = await jsonReq('/api/matches/demo/predictions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fan2Token}` },
      body: JSON.stringify({ innings: 1, over: 1, bucket: '11+' }),
    });
    assert.equal(p2.status, 201);

    // Admin bowls first ball (4 runs) — over 1 is now LOCKED
    const ball1 = await jsonReq('/api/matches/demo/simulate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ outcome: '4' }),
    });
    assert.equal(ball1.status, 200);

    const latePred = await jsonReq('/api/matches/demo/predictions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ innings: 1, over: 1, bucket: '0-5' }),
    });
    assert.equal(latePred.status, 409);

    // Bowl remaining 5 balls of over 1: 1, 1, 2, 0, 0 -> total = 8 runs (bucket 6-10)
    for (const outcome of ['1', '1', '2', '0', '0']) {
      await jsonReq('/api/matches/demo/simulate', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ outcome }),
      });
    }

    const lb = await jsonReq('/api/matches/demo/leaderboard');
    assert.equal(lb.status, 200);
    assert.equal(lb.body.leaderboard.length, 2);
    assert.equal(lb.body.leaderboard[0].name, 'Aarav');
    assert.equal(lb.body.leaderboard[0].points, 10);
    assert.equal(lb.body.leaderboard[1].name, 'Diya');
    assert.equal(lb.body.leaderboard[1].points, 3);
  });

  it('supports GET /api/matches/:id/balls?since=<seq> and WS reconnect replay', async () => {
    const allBalls = await jsonReq('/api/matches/demo/balls?since=0');
    assert.equal(allBalls.status, 200);
    assert.equal(allBalls.body.balls.length, 6);

    const sinceSeq = allBalls.body.balls[2].seq; // 3rd ball
    const missed = await jsonReq(`/api/matches/demo/balls?since=${sinceSeq}`);
    assert.equal(missed.body.balls.length, 3);
    assert.ok(missed.body.balls.every((b) => b.seq > sinceSeq));

    // Connect WS with since=sinceSeq and verify replay in strict order before live ball
    const { ws, messages } = await connectWs(`/ws?matchId=demo&since=${sinceSeq}`);
    const replayed = await waitFor(
      () => messages.filter((m) => m.type === 'ball').length >= 3
    );
    assert.equal(replayed, true);
    const replaySeqs = messages.filter((m) => m.type === 'ball').map((m) => m.seq);
    assert.deepEqual(
      replaySeqs,
      missed.body.balls.map((b) => b.seq)
    );

    // Trigger live ball and ensure WS receives it with strictly increasing seq
    await jsonReq('/api/matches/demo/simulate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ outcome: '6' }),
    });
    const gotLive = await waitFor(
      () => messages.filter((m) => m.type === 'ball').length >= 4
    );
    assert.equal(gotLive, true);
    const finalSeqs = messages.filter((m) => m.type === 'ball').map((m) => m.seq);
    assert.equal(finalSeqs.length, 4);
    for (let i = 1; i < finalSeqs.length; i += 1) {
      assert.ok(finalSeqs[i] > finalSeqs[i - 1]);
    }
    ws.close();
  });

  it('enforces chat AI moderation (422) and rate limit (5 per 10s -> 429)', async () => {
    // Abusive message -> 422
    const bad = await jsonReq('/api/matches/demo/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ text: 'You are an idiot!' }),
    });
    assert.equal(bad.status, 422);

    // 5 valid messages succeed, 6th returns 429
    for (let i = 1; i <= 5; i += 1) {
      const ok = await jsonReq('/api/matches/demo/chat', {
        method: 'POST',
        headers: { Authorization: `Bearer ${fanToken}` },
        body: JSON.stringify({ text: `Great shot #${i}!` }),
      });
      assert.equal(ok.status, 201);
    }

    const throttled = await jsonReq('/api/matches/demo/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ text: 'One too many!' }),
    });
    assert.equal(throttled.status, 429);
  });

  it('answers grounded Ask the Match questions and refuses unanswerable ones', async () => {
    const score = await jsonReq('/api/matches/demo/ask', {
      method: 'POST',
      body: JSON.stringify({ question: 'Who is the top scorer?' }),
    });
    assert.equal(score.status, 200);
    assert.ok(score.body.answer.length > 0);
    assert.equal(score.body.grounded, true);
    assert.equal(score.body.refused, false);

    const refusal = await jsonReq('/api/matches/demo/ask', {
      method: 'POST',
      body: JSON.stringify({ question: 'What is the pitch temperature and weather?' }),
    });
    assert.equal(refusal.status, 200);
    assert.equal(refusal.body.refused, true);
  });
});
