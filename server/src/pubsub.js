import { EventEmitter } from 'node:events';
import { createClient } from 'redis';

const CHANNEL_PREFIX = 'krikbuzz:match:';

/**
 * PubSub abstraction for single-node in-memory OR multi-instance Redis fan-out (G1).
 */
export async function createPubSub(redisUrl = '') {
  const localBus = new EventEmitter();
  localBus.setMaxListeners(0);

  if (!redisUrl) {
    return {
      mode: 'memory',
      subscribe(handler) {
        const listener = (event) => handler(event.matchId, event);
        localBus.on('__all__', listener);
        return () => localBus.off('__all__', listener);
      },
      async emitEvent(matchId, event) {
        const payload = { ...event, matchId };
        localBus.emit('__all__', payload);
      },
      async close() {
        localBus.removeAllListeners();
      },
    };
  }

  const pub = createClient({ url: redisUrl });
  const sub = createClient({ url: redisUrl });
  const handlers = new Set();

  pub.on('error', (err) => console.error('[redis-pub] error:', err.message));
  sub.on('error', (err) => console.error('[redis-sub] error:', err.message));

  await Promise.all([pub.connect(), sub.connect()]);

  await sub.pSubscribe(`${CHANNEL_PREFIX}*`, (raw, channel) => {
    try {
      const matchId = channel.slice(CHANNEL_PREFIX.length);
      const event = JSON.parse(raw);
      for (const handler of handlers) {
        handler(matchId, event);
      }
    } catch (err) {
      console.error('[redis-sub] parse error:', err.message);
    }
  });

  console.log(`[pubsub] Connected to Redis at ${redisUrl}`);

  return {
    mode: 'redis',
    async emitEvent(matchId, event) {
      const payload = { ...event, matchId };
      await pub.publish(`${CHANNEL_PREFIX}${matchId}`, JSON.stringify(payload));
    },
    subscribe(handler) {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    async close() {
      await Promise.allSettled([sub.pUnsubscribe(), sub.quit(), pub.quit()]);
    },
  };
}
