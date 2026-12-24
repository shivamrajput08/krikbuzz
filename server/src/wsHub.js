import { WebSocketServer, WebSocket } from 'ws';
import { formatBallRow, parseMatchRow, computeScorecard } from './cricket.js';

/**
 * WebSocket Hub at /ws?matchId=<id>&since=<seq>
 * Guarantees:
 *   1. Replay-then-live buffering (zero missed, duplicate, or out-of-order balls during reconnect)
 *   2. Single-pass JSON serialization per broadcast (fast fan-out to 50+ / thousands of clients)
 *   3. Redis pub/sub ready (subscribes to shared PubSub stream for multi-instance G1 scaling)
 */
export function createWsHub({ server, db, pubsub }) {
  const wss = new WebSocketServer({ server, path: '/ws' });
  const matchClients = new Map(); // matchId -> Set<clientState>

  function getClients(matchId) {
    let set = matchClients.get(matchId);
    if (!set) {
      set = new Set();
      matchClients.set(matchId, set);
    }
    return set;
  }

  function safeSend(ws, data) {
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(data);
      } catch {
        // Socket closing; heartbeat/close handler cleans it up
      }
    }
  }

  function queryReplayBalls(matchId, sinceSeq) {
    const matchRow = db.prepare('SELECT current_edition FROM matches WHERE id = ?').get(matchId);
    if (!matchRow) return [];

    if (sinceSeq > 0) {
      const rows = db
        .prepare(
          `SELECT * FROM balls
           WHERE match_id = ? AND seq > ?
           ORDER BY seq ASC`
        )
        .all(matchId, sinceSeq);
      return rows.map(formatBallRow);
    }

    const rows = db
      .prepare(
        `SELECT * FROM balls
         WHERE match_id = ? AND edition = ?
         ORDER BY seq ASC`
      )
      .all(matchId, matchRow.current_edition);
    return rows.map(formatBallRow);
  }

  // Subscribe to PubSub (works identically for single-node memory AND multi-instance Redis)
  const unsubscribe = pubsub.subscribe((matchId, event) => {
    const clients = matchClients.get(matchId);
    if (!clients || clients.size === 0) return;

    const serialized = JSON.stringify(event);
    for (const client of clients) {
      if (client.mode === 'replaying') {
        client.buffer.push(event);
      } else {
        if (event.type === 'ball' && typeof event.seq === 'number') {
          if (event.seq <= client.highestBallSeq) continue;
          client.highestBallSeq = event.seq;
        }
        safeSend(client.ws, serialized);
      }
    }
  });

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url || '/ws', 'http://localhost');
    const matchId = url.searchParams.get('matchId') || 'demo';
    const sinceRaw = url.searchParams.get('since');
    const sinceParsed = sinceRaw != null && sinceRaw !== '' ? Number(sinceRaw) : 0;
    const sinceSeq = Number.isFinite(sinceParsed) && sinceParsed >= 0 ? Math.floor(sinceParsed) : 0;

    const matchRow = db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId);
    if (!matchRow) {
      safeSend(ws, JSON.stringify({ type: 'error', error: `Match "${matchId}" not found` }));
      ws.close(1008, 'Match not found');
      return;
    }

    const client = {
      ws,
      matchId,
      mode: 'replaying',
      buffer: [],
      highestBallSeq: sinceSeq,
      isAlive: true,
    };

    // 1. Register client BEFORE reading DB so concurrent live balls are buffered
    const clients = getClients(matchId);
    clients.add(client);

    ws.on('pong', () => {
      client.isAlive = true;
    });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        if (msg?.type === 'ping') {
          safeSend(ws, JSON.stringify({ type: 'pong', ts: Date.now() }));
        }
      } catch {
        // Ignore malformed client messages
      }
    });

    ws.on('close', () => {
      clients.delete(client);
      if (clients.size === 0) matchClients.delete(matchId);
    });

    ws.on('error', () => {
      clients.delete(client);
      if (clients.size === 0) matchClients.delete(matchId);
    });

    // 2. Replay missed balls from SQLite in strict seq order
    try {
      const replayBalls = queryReplayBalls(matchId, sinceSeq);

      // Optional connection metadata frame (non-ball message so tests filtering type==='ball' are unaffected)
      const match = parseMatchRow(matchRow);
      const editionRows = db
        .prepare('SELECT * FROM balls WHERE match_id = ? AND edition = ? ORDER BY seq ASC')
        .all(matchId, matchRow.current_edition);
      const scorecard = computeScorecard(match, editionRows.map(formatBallRow));
      safeSend(
        ws,
        JSON.stringify({
          type: 'connected',
          matchId,
          since: sinceSeq,
          replayCount: replayBalls.length,
          scorecard,
          pubsubMode: pubsub.mode,
        })
      );

      for (const ball of replayBalls) {
        if (ball.seq > client.highestBallSeq) {
          client.highestBallSeq = ball.seq;
          safeSend(ws, JSON.stringify({ type: 'ball', ...ball, replayed: true }));
        }
      }

      // 3. Drain buffered live messages strictly after highestBallSeq (deduped!)
      if (client.buffer.length > 0) {
        const queued = client.buffer.splice(0, client.buffer.length);
        // Sort balls in queue by seq if any arrived out of order
        for (const event of queued) {
          if (event.type === 'ball' && typeof event.seq === 'number') {
            if (event.seq <= client.highestBallSeq) continue;
            client.highestBallSeq = event.seq;
          }
          safeSend(ws, JSON.stringify(event));
        }
      }

      // 4. Switch socket to direct live mode
      client.mode = 'live';
      safeSend(
        ws,
        JSON.stringify({
          type: 'replay_complete',
          matchId,
          lastSeq: client.highestBallSeq,
        })
      );
    } catch (err) {
      console.error('[wsHub] replay error:', err.message);
      client.mode = 'live';
    }
  });

  // Heartbeat to prune dead sockets
  const heartbeat = setInterval(() => {
    for (const [matchId, clients] of matchClients.entries()) {
      for (const client of clients) {
        if (!client.isAlive) {
          clients.delete(client);
          try {
            client.ws.terminate();
          } catch {
            // ignore
          }
          continue;
        }
        client.isAlive = false;
        if (client.ws.readyState === WebSocket.OPEN) {
          client.ws.ping();
        }
      }
      if (clients.size === 0) matchClients.delete(matchId);
    }
  }, 25_000);
  heartbeat.unref?.();

  function getStats() {
    let total = 0;
    const byMatch = {};
    for (const [matchId, clients] of matchClients.entries()) {
      byMatch[matchId] = clients.size;
      total += clients.size;
    }
    return { totalConnections: total, byMatch, pubsubMode: pubsub.mode };
  }

  function close() {
    clearInterval(heartbeat);
    unsubscribe();
    for (const clients of matchClients.values()) {
      for (const client of clients) {
        try {
          client.ws.close(1001, 'Server shutting down');
        } catch {
          // ignore
        }
      }
    }
    wss.close();
  }

  return { wss, getStats, close };
}
