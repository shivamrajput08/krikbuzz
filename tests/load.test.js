import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { startServer } from '../server/src/index.js';
import { config } from '../server/src/config.js';

const CLIENT_COUNT = 50;
const BALL_COUNT = 5;

async function runLoadTest() {
  const srv = await startServer({
    port: 0,
    host: '127.0.0.1',
    dbPath: ':memory:',
    redisUrl: '',
    simAutoStart: false,
  });

  const baseUrl = `http://127.0.0.1:${srv.port}`;
  const wsUrl = `ws://127.0.0.1:${srv.port}/ws?matchId=demo&since=0`;

  try {
    // Login as admin to drive balls deterministically
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: config.adminEmail, password: config.adminPassword }),
    });
    const { token: adminToken } = await loginRes.json();

    // Connect 50 WebSocket fan clients concurrently
    const clients = await Promise.all(
      Array.from({ length: CLIENT_COUNT }, (_, idx) => {
        return new Promise((resolve, reject) => {
          const ws = new WebSocket(wsUrl);
          const received = new Map(); // seq -> receivedAtMs
          ws.on('message', (raw) => {
            const msg = JSON.parse(String(raw));
            if (msg.type === 'ball') {
              received.set(msg.seq, Date.now());
            }
          });
          ws.on('open', () => resolve({ idx, ws, received }));
          ws.on('error', reject);
        });
      })
    );

    const maxLatencies = [];

    for (let i = 0; i < BALL_COUNT; i += 1) {
      const sentAt = Date.now();
      const simRes = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ outcome: ['4', '6', '1', 'W', '2'][i] }),
      });
      const { ball } = await simRes.json();

      // Wait until ALL 50 clients receive this exact seq
      const deadline = sentAt + 1000;
      while (Date.now() < deadline) {
        if (clients.every((c) => c.received.has(ball.seq))) break;
        await new Promise((r) => setTimeout(r, 10));
      }

      let maxLatency = 0;
      for (const c of clients) {
        assert.ok(c.received.has(ball.seq), `Client ${c.idx} missed seq ${ball.seq}`);
        const latency = c.received.get(ball.seq) - sentAt;
        if (latency > maxLatency) maxLatency = latency;
      }
      assert.ok(maxLatency < 1000, `Max fan-out latency ${maxLatency}ms exceeded 1000ms!`);
      maxLatencies.push(maxLatency);
    }

    // Reconnect replay test on 1 client missing the last 3 balls
    const allRes = await fetch(`${baseUrl}/api/matches/demo/balls?since=0`);
    const { balls } = await allRes.json();
    const missedSince = balls[1].seq; // should replay 3 balls
    const replayClient = await new Promise((resolve, reject) => {
      const ws = new WebSocket(`${wsUrl.replace('since=0', `since=${missedSince}`)}`);
      const seqs = [];
      ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'ball') seqs.push(msg.seq);
      });
      ws.on('open', () => resolve({ ws, seqs }));
      ws.on('error', reject);
    });
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(
      replayClient.seqs,
      balls.slice(2).map((b) => b.seq),
      'Reconnecting client did not receive exact missed balls in order'
    );
    replayClient.ws.close();

    // Cleanup
    for (const c of clients) c.ws.close();

    console.log(
      `✅ Load test PASSED: ${CLIENT_COUNT} clients × ${BALL_COUNT} balls | max latencies (ms): [${maxLatencies.join(', ')}] | worst=${Math.max(...maxLatencies)}ms (<1000ms) | reconnect replay verified!`
    );
  } finally {
    await srv.stop();
  }
}

runLoadTest().catch((err) => {
  console.error('❌ Load test FAILED:', err);
  process.exit(1);
});
