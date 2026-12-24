import { useEffect, useRef, useState, useCallback } from 'react';

export function useMatchSocket(matchId, callbacksRef) {
  const [status, setStatus] = useState('connecting'); // connecting | live | reconnecting | offline
  const [lastSeq, setLastSeq] = useState(0);
  const [replayedCount, setReplayedCount] = useState(0);
  const [pubsubMode, setPubsubMode] = useState('memory');
  const lastSeqRef = useRef(0);
  const socketRef = useRef(null);
  const reconnectTimerRef = useRef(null);
  const retryRef = useRef(0);
  const unmountedRef = useRef(false);

  const resetSeq = useCallback(() => {
    lastSeqRef.current = 0;
    setLastSeq(0);
  }, []);

  useEffect(() => {
    unmountedRef.current = false;
    lastSeqRef.current = 0;
    setLastSeq(0);
    setReplayedCount(0);

    function connect() {
      if (unmountedRef.current) return;

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${protocol}//${window.location.host}/ws?matchId=${encodeURIComponent(matchId)}&since=${lastSeqRef.current}`;

      setStatus(retryRef.current > 0 ? 'reconnecting' : 'connecting');

      const ws = new WebSocket(url);
      socketRef.current = ws;

      ws.onopen = () => {
        retryRef.current = 0;
        setStatus('live');
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'connected') {
            setPubsubMode(msg.pubsubMode || 'memory');
            if (msg.replayCount > 0) setReplayedCount((c) => c + msg.replayCount);
            callbacksRef.current?.onConnected?.(msg);
          } else if (msg.type === 'ball') {
            if (typeof msg.seq === 'number' && msg.seq > lastSeqRef.current) {
              lastSeqRef.current = msg.seq;
              setLastSeq(msg.seq);
            }
            callbacksRef.current?.onBall?.(msg);
          } else if (msg.type === 'commentary') {
            callbacksRef.current?.onCommentary?.(msg);
          } else if (msg.type === 'chat') {
            callbacksRef.current?.onChat?.(msg.message);
          } else if (msg.type === 'leaderboard') {
            callbacksRef.current?.onLeaderboard?.(msg.leaderboard);
          } else if (msg.type === 'prediction_update') {
            callbacksRef.current?.onPredictionUpdate?.(msg);
          } else if (msg.type === 'innings_summary') {
            callbacksRef.current?.onInningsSummary?.(msg.summary);
          } else if (msg.type === 'match_reset') {
            callbacksRef.current?.onMatchReset?.(msg);
          }
        } catch {
          // Ignore malformed JSON frames
        }
      };

      ws.onerror = () => {
        // onclose handles reconnect backoff
      };

      ws.onclose = () => {
        if (unmountedRef.current) return;
        setStatus(navigator.onLine ? 'reconnecting' : 'offline');
        const delay = Math.min(8000, 600 * Math.pow(1.6, retryRef.current));
        retryRef.current += 1;
        reconnectTimerRef.current = setTimeout(connect, delay);
      };
    }

    const handleOnline = () => {
      if (socketRef.current?.readyState !== WebSocket.OPEN) {
        clearTimeout(reconnectTimerRef.current);
        retryRef.current = 0;
        connect();
      }
    };
    const handleOffline = () => setStatus('offline');

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    connect();

    return () => {
      unmountedRef.current = true;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      clearTimeout(reconnectTimerRef.current);
      if (socketRef.current) {
        try {
          socketRef.current.close();
        } catch {
          // ignore
        }
      }
    };
  }, [matchId, callbacksRef]);

  return { status, lastSeq, replayedCount, pubsubMode, resetSeq };
}
