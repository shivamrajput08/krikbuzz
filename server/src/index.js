import http from 'node:http';
import { config } from './config.js';
import { createDatabase } from './db.js';
import { seedAdminUser } from './auth.js';
import { seedMatches } from './cricket.js';
import { createPubSub } from './pubsub.js';
import { createWsHub } from './wsHub.js';
import { createMatchEngine } from './simulator.js';
import { createApp } from './app.js';

export async function startServer({
  port = config.port,
  host = config.host,
  dbPath = config.dbPath,
  redisUrl = config.redisUrl,
  simAutoStart = config.simAutoStart,
  simIntervalMs = config.simIntervalMs,
} = {}) {
  const db = createDatabase(dbPath);
  seedAdminUser(db);
  seedMatches(db);

  const pubsub = await createPubSub(redisUrl);
  const engine = createMatchEngine({ db, pubsub });
  const server = http.createServer();
  const wsHub = createWsHub({ server, db, pubsub });
  const app = createApp({ db, pubsub, engine, wsHub });

  server.on('request', app);

  await new Promise((resolve) => server.listen(port, host, resolve));
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;

  if (simAutoStart) {
    engine.startDemoSimulator('demo', simIntervalMs);
  }

  async function stop() {
    engine.stopAll();
    wsHub.close();
    await pubsub.close();
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }

  return { server, app, db, pubsub, engine, wsHub, port: actualPort, stop };
}

// Run directly when executed via `node server/src/index.js`
if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('index.js')) {
  startServer()
    .then(({ port, pubsub }) => {
      console.log(`
  🏏 Krikbuzz Live server running!
     HTTP:   http://localhost:${port}
     WS:     ws://localhost:${port}/ws?matchId=demo&since=0
     PubSub: ${pubsub.mode}
     Admin:  ${config.adminEmail}
      `);
    })
    .catch((err) => {
      console.error('Failed to start server:', err);
      process.exit(1);
    });
}
