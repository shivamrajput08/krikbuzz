import React, { useEffect, useState, useRef, useCallback } from 'react';
import {
  Activity,
  Target,
  Trophy,
  MessageSquare,
  Sparkles,
  Bell,
  BellOff,
  LogOut,
  User as UserIcon,
} from 'lucide-react';
import { api, getStoredUser, clearAuth, cacheOfflineMatch, readOfflineMatch } from './api.js';
import { useMatchSocket } from './hooks/useMatchSocket.js';
import Scoreboard from './components/Scoreboard.jsx';
import BallFeed from './components/BallFeed.jsx';
import PredictionsPanel from './components/PredictionsPanel.jsx';
import LeaderboardPanel from './components/LeaderboardPanel.jsx';
import ChatPanel from './components/ChatPanel.jsx';
import AskPanel from './components/AskPanel.jsx';
import AuthModal from './components/AuthModal.jsx';
import AdminBar from './components/AdminBar.jsx';

const TABS = [
  { id: 'feed', label: 'Feed', icon: Activity },
  { id: 'predict', label: 'Predict', icon: Target },
  { id: 'board', label: 'Board', icon: Trophy },
  { id: 'chat', label: 'Chat', icon: MessageSquare },
  { id: 'ask', label: 'Ask AI', icon: Sparkles },
];

export default function App() {
  const [matches, setMatches] = useState([]);
  const [matchId, setMatchId] = useState('demo');
  const [match, setMatch] = useState(null);
  const [scorecard, setScorecard] = useState(null);
  const [balls, setBalls] = useState([]);
  const [summaries, setSummaries] = useState([]);
  const [nextOpenOver, setNextOpenOver] = useState({ innings: 1, over: 1 });
  const [crowdSplit, setCrowdSplit] = useState(null);
  const [myPredictions, setMyPredictions] = useState([]);
  const [leaderboard, setLeaderboard] = useState([]);
  const [chatMessages, setChatMessages] = useState([]);
  const [activeTab, setActiveTab] = useState('feed');
  const [user, setUser] = useState(() => getStoredUser());
  const [authOpen, setAuthOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [offlineCached, setOfflineCached] = useState(false);
  const [wicketAlerts, setWicketAlerts] = useState(false);
  const [toast, setToast] = useState(null);
  const toastTimerRef = useRef(null);

  const showToast = useCallback((text, tone = 'wicket') => {
    clearTimeout(toastTimerRef.current);
    setToast({ text, tone });
    toastTimerRef.current = setTimeout(() => setToast(null), 4500);
  }, []);

  const triggerWicketNotification = useCallback(
    (ball) => {
      const body = `${ball.dismissedBatter || ball.batter} (${ball.wicketType || 'out'}) b ${ball.bowler} — ${ball.overLabel}`;
      showToast(`WICKET! ${body}`, 'wicket');
      if (wicketAlerts && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        try {
          new Notification('Krikbuzz Live — WICKET!', {
            body,
            icon: '/icon.svg',
            tag: `wicket-${ball.seq}`,
          });
        } catch {
          // ignore notification errors
        }
      }
    },
    [wicketAlerts, showToast]
  );

  async function toggleWicketAlerts() {
    if (wicketAlerts) {
      setWicketAlerts(false);
      return;
    }
    if (typeof Notification === 'undefined') {
      showToast('In-app wicket alerts enabled (browser push not available).', 'info');
      setWicketAlerts(true);
      return;
    }
    const perm = Notification.permission === 'granted'
      ? 'granted'
      : await Notification.requestPermission();
    setWicketAlerts(true);
    if (perm === 'granted') {
      showToast('Wicket push notifications enabled!', 'info');
    } else {
      showToast('In-app wicket alerts enabled.', 'info');
    }
  }

  // Load initial match list & current match details
  const loadMatchData = useCallback(async (id) => {
    setLoading(true);
    try {
      const [listRes, detailRes, lbRes, chatRes] = await Promise.all([
        api.listMatches(),
        api.getMatch(id),
        api.getLeaderboard(id),
        api.getChat(id),
      ]);
      setMatches(listRes.matches || []);
      setMatch(detailRes.match);
      setScorecard(detailRes.scorecard);
      setSummaries(detailRes.summaries || []);
      setNextOpenOver(detailRes.nextOpenOver || null);
      setCrowdSplit(detailRes.crowdSplit || null);
      setMyPredictions(detailRes.myPredictions || []);
      setLeaderboard(lbRes.leaderboard || []);
      setChatMessages(chatRes.messages || []);
      setOfflineCached(false);
      cacheOfflineMatch(id, {
        match: detailRes.match,
        scorecard: detailRes.scorecard,
        summaries: detailRes.summaries || [],
      });
    } catch {
      const cached = readOfflineMatch(id);
      if (cached) {
        setMatch(cached.match);
        setScorecard(cached.scorecard);
        setSummaries(cached.summaries || []);
        setOfflineCached(true);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setBalls([]);
    loadMatchData(matchId);
  }, [matchId, loadMatchData, user?.id]);

  // WebSocket event callbacks via ref so hook never reconnects unnecessarily
  const callbacksRef = useRef({});
  callbacksRef.current = {
    onConnected: (msg) => {
      if (msg.scorecard) {
        setScorecard(msg.scorecard);
        setOfflineCached(false);
      }
    },
    onBall: (ball) => {
      setBalls((prev) => {
        if (prev.some((b) => b.seq === ball.seq)) return prev;
        return [...prev, ball];
      });
      if (ball.scorecard) {
        setScorecard(ball.scorecard);
        setOfflineCached(false);
        cacheOfflineMatch(matchId, { match, scorecard: ball.scorecard, summaries });
      }
      if (ball.nextOpenOver !== undefined) {
        setNextOpenOver(ball.nextOpenOver);
      }
      if (ball.isWicket && !ball.replayed) {
        triggerWicketNotification(ball);
      }
    },
    onCommentary: (evt) => {
      setBalls((prev) =>
        prev.map((b) =>
          b.seq === evt.seq
            ? { ...b, commentary: evt.commentary, commentaryProvider: evt.provider }
            : b
        )
      );
    },
    onChat: (msg) => {
      setChatMessages((prev) => {
        if (prev.some((m) => m.id === msg.id)) return prev;
        return [...prev, msg];
      });
    },
    onLeaderboard: (lb) => {
      setLeaderboard(lb || []);
    },
    onPredictionUpdate: (evt) => {
      if (evt.nextOpenOver !== undefined) setNextOpenOver(evt.nextOpenOver);
      if (evt.crowdSplit) setCrowdSplit(evt.crowdSplit);
      if (evt.action === 'scored' && user) {
        api
          .getMyPredictions(matchId)
          .then((r) => setMyPredictions(r.predictions || []))
          .catch(() => {});
      }
    },
    onInningsSummary: (summary) => {
      setSummaries((prev) => {
        if (prev.some((s) => s.edition === summary.edition && s.innings === summary.innings)) {
          return prev;
        }
        return [...prev, summary];
      });
    },
    onMatchReset: (evt) => {
      setBalls([]);
      setSummaries([]);
      setMyPredictions([]);
      setCrowdSplit(null);
      if (evt.scorecard) setScorecard(evt.scorecard);
      if (evt.nextOpenOver) setNextOpenOver(evt.nextOpenOver);
      showToast('New match round started!', 'info');
    },
  };

  const { status: wsStatus, lastSeq, replayedCount, pubsubMode } = useMatchSocket(
    matchId,
    callbacksRef
  );

  function handleLogout() {
    clearAuth();
    setUser(null);
    setMyPredictions([]);
  }

  return (
    <div className="min-h-screen bg-[#08101a] text-slate-100 pb-20 sm:pb-8">
      {/* Top sticky header */}
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-[#08101a]/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-2 px-3 sm:px-4 h-14">
          <div className="flex items-center gap-2 min-w-0">
            <img src="/icon.svg" alt="" className="h-7 w-7 rounded-lg shrink-0" />
            <div className="min-w-0">
              <h1 className="text-sm sm:text-base font-black tracking-tight text-white truncate">
                Krikbuzz <span className="text-emerald-400">Live</span>
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2">
            {/* Wicket push alert toggle (Bonus) */}
            <button
              type="button"
              onClick={toggleWicketAlerts}
              aria-label={wicketAlerts ? 'Disable wicket alerts' : 'Enable wicket alerts'}
              title="Wicket Push Notifications"
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-xs font-semibold transition ${
                wicketAlerts
                  ? 'border-rose-500/40 bg-rose-500/15 text-rose-300'
                  : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-white'
              }`}
            >
              {wicketAlerts ? <Bell className="h-3.5 w-3.5" /> : <BellOff className="h-3.5 w-3.5" />}
              <span className="hidden sm:inline">Alerts</span>
            </button>

            {user ? (
              <div className="flex items-center gap-1.5">
                <span className="hidden sm:inline-flex items-center gap-1 rounded-lg bg-slate-900 border border-slate-800 px-2.5 py-1 text-xs font-semibold text-slate-200">
                  <UserIcon className="h-3 w-3 text-emerald-400" />
                  {user.name}
                  {user.role === 'admin' && (
                    <span className="ml-1 rounded bg-amber-500/20 px-1 text-[10px] text-amber-300">
                      ADMIN
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  onClick={handleLogout}
                  aria-label="Log out"
                  title="Log out"
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-300 hover:border-slate-500"
                >
                  <LogOut className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setAuthOpen(true)}
                className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-emerald-400 transition"
              >
                Sign In
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Wicket / status toast */}
      {toast && (
        <div
          role="alert"
          className={`fixed top-16 left-1/2 -translate-x-1/2 z-40 max-w-[92vw] sm:max-w-md rounded-xl border px-4 py-2.5 text-xs sm:text-sm font-bold shadow-2xl animate-ball-in ${
            toast.tone === 'wicket'
              ? 'bg-rose-600/95 border-rose-300/70 text-white'
              : 'bg-emerald-600/95 border-emerald-300/60 text-white'
          }`}
        >
          {toast.text}
        </div>
      )}

      <main className="mx-auto max-w-4xl px-3 sm:px-4 pt-4 space-y-4">
        {/* Match Switcher */}
        {matches.length > 1 && (
          <div className="flex items-center gap-2 overflow-x-auto pb-1" role="tablist" aria-label="Matches">
            {matches.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setMatchId(m.id)}
                className={`shrink-0 rounded-full border px-3 py-1 text-xs font-semibold transition ${
                  matchId === m.id
                    ? 'border-emerald-400/60 bg-emerald-500/15 text-emerald-200'
                    : 'border-slate-800 bg-slate-900/70 text-slate-400 hover:text-slate-200'
                }`}
              >
                {m.team1.short} vs {m.team2.short}
                {m.isDemo ? ' • LIVE' : ''}
              </button>
            ))}
          </div>
        )}

        {/* Admin Simulate Bar */}
        {user?.role === 'admin' && <AdminBar matchId={matchId} />}

        {/* Live Scoreboard */}
        <Scoreboard
          match={match}
          scorecard={scorecard}
          wsStatus={wsStatus}
          lastSeq={lastSeq}
          replayedCount={replayedCount}
          offlineCached={offlineCached}
        />

        {/* Desktop tab rail */}
        <nav
          aria-label="Match sections"
          className="hidden sm:grid grid-cols-5 gap-1.5 rounded-xl border border-slate-800 bg-[#0d1724] p-1"
        >
          {TABS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-bold transition ${
                activeTab === id
                  ? 'bg-emerald-500 text-slate-950 shadow-sm'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          ))}
        </nav>

        {/* Active section content */}
        {loading && !scorecard ? (
          <div className="rounded-2xl border border-slate-800 bg-[#0e1926] p-8 text-center text-sm text-slate-400">
            Loading match centre…
          </div>
        ) : (
          <section aria-live="off">
            {activeTab === 'feed' && <BallFeed balls={balls} summaries={summaries} />}
            {activeTab === 'predict' && (
              <PredictionsPanel
                matchId={matchId}
                nextOpenOver={nextOpenOver}
                crowdSplit={crowdSplit}
                myPredictions={myPredictions}
                user={user}
                onRequireAuth={() => setAuthOpen(true)}
                onPredictionPlaced={(pred, split) => {
                  setMyPredictions((prev) => [pred, ...prev]);
                  if (split) setCrowdSplit(split);
                }}
              />
            )}
            {activeTab === 'board' && <LeaderboardPanel leaderboard={leaderboard} user={user} />}
            {activeTab === 'chat' && (
              <ChatPanel
                matchId={matchId}
                messages={chatMessages}
                user={user}
                onRequireAuth={() => setAuthOpen(true)}
                onMessageSent={(msg) =>
                  setChatMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]))
                }
              />
            )}
            {activeTab === 'ask' && <AskPanel matchId={matchId} />}
          </section>
        )}

        <footer className="text-center text-[11px] text-slate-500 pt-2">
          Krikbuzz Live • WebSocket Hub ({pubsubMode}) • Offline-ready PWA
        </footer>
      </main>

      {/* Mobile bottom tab bar */}
      <nav
        aria-label="Mobile match sections"
        className="sm:hidden fixed bottom-0 inset-x-0 z-30 border-t border-slate-800 bg-[#09121e]/95 backdrop-blur-md grid grid-cols-5 px-1 pb-[env(safe-area-inset-bottom)]"
      >
        {TABS.map(({ id, label, icon: Icon }) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`flex flex-col items-center justify-center gap-0.5 py-2 text-[10px] font-bold transition ${
                active ? 'text-emerald-400' : 'text-slate-400'
              }`}
            >
              <Icon className={`h-4 w-4 ${active ? 'scale-110' : ''} transition-transform`} />
              <span>{label}</span>
            </button>
          );
        })}
      </nav>

      <AuthModal
        open={authOpen}
        onClose={() => setAuthOpen(false)}
        onAuthSuccess={(u) => setUser(u)}
      />
    </div>
  );
}
