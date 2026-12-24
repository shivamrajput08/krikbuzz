import React, { useState } from 'react';
import { Target, Lock, CheckCircle2, Sparkles } from 'lucide-react';
import { api } from '../api.js';

const BUCKETS = [
  { id: '0-5', label: '0 – 5 runs', desc: 'Tight over / wickets', tone: 'hover:border-sky-400/70' },
  { id: '6-10', label: '6 – 10 runs', desc: 'Balanced over', tone: 'hover:border-emerald-400/70' },
  { id: '11+', label: '11+ runs', desc: 'Big hitting over', tone: 'hover:border-violet-400/70' },
];

export default function PredictionsPanel({
  matchId,
  nextOpenOver,
  crowdSplit,
  myPredictions,
  user,
  onRequireAuth,
  onPredictionPlaced,
}) {
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const alreadyPredicted =
    nextOpenOver &&
    myPredictions?.find(
      (p) => p.innings === nextOpenOver.innings && p.over === nextOpenOver.over
    );

  async function handlePredict(bucket) {
    if (!user) {
      onRequireAuth();
      return;
    }
    if (!nextOpenOver || submitting) return;

    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await api.placePrediction(matchId, {
        innings: nextOpenOver.innings,
        over: nextOpenOver.over,
        bucket,
      });
      setFeedback({ type: 'success', text: `Locked in ${bucket} runs for Innings ${nextOpenOver.innings}, Over ${nextOpenOver.over}!` });
      onPredictionPlaced?.(res.prediction, res.crowdSplit);
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    } finally {
      setSubmitting(false);
    }
  }

  const totalCrowd = crowdSplit?.total || 0;

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-800 bg-[#0e1926] p-4">
        <div className="flex items-start justify-between gap-2 mb-3">
          <div>
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Target className="h-4 w-4 text-emerald-400" />
              Predict Next Over
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              10 pts exact bucket • 3 pts adjacent bucket • Locks at ball 1 of the over
            </p>
          </div>
          {nextOpenOver ? (
            <span className="rounded-full bg-emerald-500/15 border border-emerald-500/35 px-2.5 py-1 text-[11px] font-bold text-emerald-300 shrink-0 tabular-nums">
              Inn {nextOpenOver.innings} • Over {nextOpenOver.over}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full bg-slate-800 px-2.5 py-1 text-[11px] font-semibold text-slate-400">
              <Lock className="h-3 w-3" /> All locked
            </span>
          )}
        </div>

        {!nextOpenOver ? (
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 text-center text-xs text-slate-400">
            All overs in this match have started. Predictions reopen automatically on the next match round!
          </div>
        ) : alreadyPredicted ? (
          <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-4 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <CheckCircle2 className="h-5 w-5 text-emerald-400 shrink-0" />
              <div>
                <p className="text-sm font-bold text-emerald-200">
                  Your pick: {alreadyPredicted.bucket} runs
                </p>
                <p className="text-xs text-emerald-300/80">
                  Innings {alreadyPredicted.innings}, Over {alreadyPredicted.over} — waiting to lock &amp; score.
                </p>
              </div>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            {BUCKETS.map((b) => {
              const count = crowdSplit?.[b.id] || 0;
              const pct = totalCrowd > 0 ? Math.round((count / totalCrowd) * 100) : 0;
              return (
                <button
                  key={b.id}
                  type="button"
                  disabled={submitting}
                  onClick={() => handlePredict(b.id)}
                  className={`group relative overflow-hidden rounded-xl border border-slate-700/80 bg-slate-900/70 p-3.5 text-left transition active:scale-[0.98] disabled:opacity-50 ${b.tone}`}
                >
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-base font-extrabold text-white">{b.label}</span>
                    {totalCrowd > 0 && (
                      <span className="text-[11px] text-slate-400 tabular-nums">{pct}%</span>
                    )}
                  </div>
                  <p className="text-xs text-slate-400">{b.desc}</p>
                  {totalCrowd > 0 && (
                    <div className="mt-2.5 h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                      <div
                        className="h-full bg-emerald-400/80 transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        )}

        {!user && nextOpenOver && (
          <p className="mt-3 text-xs text-slate-400">
            <button
              type="button"
              onClick={onRequireAuth}
              className="text-emerald-400 font-semibold hover:underline"
            >
              Sign in or create a free fan account
            </button>{' '}
            to lock in predictions and climb the live leaderboard.
          </p>
        )}

        {feedback && (
          <div
            role="status"
            className={`mt-3 rounded-xl px-3 py-2 text-xs font-medium ${
              feedback.type === 'success'
                ? 'bg-emerald-500/15 border border-emerald-500/35 text-emerald-200'
                : 'bg-rose-500/15 border border-rose-500/35 text-rose-200'
            }`}
          >
            {feedback.text}
          </div>
        )}
      </div>

      {/* Prediction history */}
      <div className="rounded-2xl border border-slate-800 bg-[#0e1926] p-4">
        <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-3 flex items-center gap-1.5">
          <Sparkles className="h-3.5 w-3.5 text-amber-400" />
          My Predictions
        </h4>
        {myPredictions?.length > 0 ? (
          <div className="space-y-2">
            {myPredictions.map((p) => (
              <div
                key={p.id}
                className="flex items-center justify-between rounded-xl border border-slate-800/80 bg-slate-900/60 px-3 py-2 text-xs tabular-nums"
              >
                <div>
                  <span className="font-semibold text-slate-200">
                    Inn {p.innings}, Over {p.over}
                  </span>
                  <span className="mx-2 text-slate-600">•</span>
                  <span className="text-emerald-300 font-bold">{p.bucket}</span>
                </div>
                {p.scored ? (
                  <div className="flex items-center gap-2">
                    <span className="text-slate-400">
                      Actual {p.actualRuns} ({p.actualBucket})
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 font-bold ${
                        p.points === 10
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : p.points === 3
                          ? 'bg-amber-500/20 text-amber-300'
                          : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      +{p.points} pts
                    </span>
                  </div>
                ) : (
                  <span className="rounded-full bg-sky-500/15 px-2 py-0.5 text-sky-300 font-medium">
                    Pending
                  </span>
                )}
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-slate-500">
            No predictions yet for this match round. Pick a bucket above before the next over begins!
          </p>
        )}
      </div>
    </div>
  );
}
