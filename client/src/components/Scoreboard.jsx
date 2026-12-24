import React from 'react';
import { Wifi, WifiOff, RefreshCw, Flame, Trophy } from 'lucide-react';

function ballBadgeStyle(label) {
  const l = String(label || '').toUpperCase();
  if (l === 'W') return 'bg-rose-600 text-white border-rose-400/60 shadow-rose-900/40';
  if (l === '6') return 'bg-violet-600 text-white border-violet-400/60 shadow-violet-900/40';
  if (l === '4') return 'bg-emerald-500 text-slate-950 border-emerald-300/70 font-extrabold';
  if (l.startsWith('WD') || l.startsWith('NB')) return 'bg-amber-500/20 text-amber-300 border-amber-400/40';
  if (l === '0') return 'bg-slate-800/80 text-slate-400 border-slate-700';
  return 'bg-slate-700/80 text-slate-100 border-slate-600';
}

export default function Scoreboard({ match, scorecard, wsStatus, lastSeq, replayedCount, offlineCached }) {
  if (!scorecard) {
    return (
      <div className="rounded-2xl border border-slate-800 bg-[#0f1a28] p-6 animate-pulse">
        <div className="h-5 w-40 rounded bg-slate-800 mb-4" />
        <div className="h-12 w-56 rounded bg-slate-800 mb-3" />
        <div className="h-4 w-72 rounded bg-slate-800" />
      </div>
    );
  }

  const isCompleted = scorecard.status === 'completed';
  const isBreak = scorecard.status === 'innings_break';

  const statusPill =
    wsStatus === 'live' ? (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 border border-emerald-500/40 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
        <span className="h-2 w-2 rounded-full bg-emerald-400 animate-live-dot" />
        LIVE
      </span>
    ) : wsStatus === 'offline' ? (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-rose-500/15 border border-rose-500/40 px-2.5 py-0.5 text-[11px] font-semibold text-rose-300">
        <WifiOff className="h-3 w-3" />
        OFFLINE
      </span>
    ) : (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 border border-amber-500/40 px-2.5 py-0.5 text-[11px] font-semibold text-amber-300">
        <RefreshCw className="h-3 w-3 animate-spin" />
        SYNCING
      </span>
    );

  return (
    <section
      aria-label="Live scoreboard"
      className="relative overflow-hidden rounded-2xl border border-slate-800/90 bg-gradient-to-br from-[#102033] via-[#0d1927] to-[#0a131f] shadow-xl shadow-black/30"
    >
      {/* Subtle pitch glow accent */}
      <div className="pointer-events-none absolute -top-20 -right-16 h-48 w-48 rounded-full bg-emerald-500/10 blur-3xl" />

      <div className="p-4 sm:p-5">
        {/* Top meta bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2 min-w-0">
            {statusPill}
            <span className="text-[11px] font-medium uppercase tracking-wider text-slate-400 truncate">
              {match?.format || 'T5'} • Inn {scorecard.currentInnings}
              {match?.edition > 1 || scorecard.edition > 1 ? ` • Round ${scorecard.edition}` : ''}
            </span>
          </div>
          <div className="flex items-center gap-2 text-[11px] text-slate-400 tabular-nums">
            <Wifi className="h-3 w-3 text-slate-500" />
            <span>seq #{lastSeq || scorecard.lastSeq || 0}</span>
            {replayedCount > 0 && (
              <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-sky-300" title="Missed balls replayed on reconnect">
                +{replayedCount} synced
              </span>
            )}
          </div>
        </div>

        {offlineCached && (
          <div className="mb-3 rounded-lg bg-amber-500/10 border border-amber-500/30 px-3 py-1.5 text-xs text-amber-200">
            Showing cached offline scorecard — live updates will catch up automatically when connected.
          </div>
        )}

        {/* Primary score display */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 mb-0.5">
              <span className="rounded-md bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 text-xs font-bold tracking-wide text-emerald-300">
                {scorecard.battingShort}
              </span>
              <h2 className="text-sm sm:text-base font-medium text-slate-200 truncate">
                {scorecard.battingTeam}
              </h2>
            </div>

            <div className="flex items-baseline gap-2.5 tabular-nums">
              <span className="text-4xl sm:text-5xl font-black tracking-tight text-white">
                {scorecard.runs}/{scorecard.wickets}
              </span>
              <span className="text-base sm:text-lg font-semibold text-slate-300">
                ({scorecard.overs} / {scorecard.totalOvers}.0)
              </span>
            </div>
          </div>

          <div className="flex sm:flex-col items-start sm:items-end gap-3 sm:gap-1 tabular-nums">
            <div className="flex items-center gap-3 text-xs sm:text-sm">
              <span className="text-slate-400">
                CRR <strong className="text-emerald-300 font-bold">{scorecard.runRate.toFixed(2)}</strong>
              </span>
              {scorecard.requiredRunRate != null && !isCompleted && (
                <span className="text-slate-400">
                  RRR <strong className="text-amber-300 font-bold">{scorecard.requiredRunRate.toFixed(2)}</strong>
                </span>
              )}
            </div>
            {scorecard.target != null && !isCompleted && (
              <div className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 border border-amber-500/30 px-2.5 py-0.5 text-xs font-semibold text-amber-200">
                <Flame className="h-3.5 w-3.5 text-amber-400" />
                Target {scorecard.target} • Need {scorecard.runsNeeded}
              </div>
            )}
            {isBreak && (
              <div className="rounded-full bg-sky-500/20 border border-sky-400/40 px-2.5 py-0.5 text-xs font-semibold text-sky-200">
                Innings Break • Target {scorecard.target}
              </div>
            )}
            {isCompleted && scorecard.resultText && (
              <div className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/20 border border-emerald-400/50 px-3 py-1 text-xs font-bold text-emerald-200">
                <Trophy className="h-3.5 w-3.5 text-amber-300" />
                {scorecard.resultText}
              </div>
            )}
          </div>
        </div>

        {/* Previous innings summary line when chasing */}
        {scorecard.currentInnings === 2 && scorecard.innings1 && (
          <div className="mt-2 text-xs text-slate-400 tabular-nums">
            {scorecard.innings1.battingShort}: <span className="text-slate-200 font-semibold">{scorecard.innings1.runs}/{scorecard.innings1.wickets}</span> ({scorecard.innings1.overs} ov)
            {' '}• vs {scorecard.bowlingShort}
          </div>
        )}

        {/* Active crease & bowler strip */}
        <div className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-2 border-t border-slate-800/80 pt-3 text-xs tabular-nums">
          <div className="flex items-center justify-between rounded-xl bg-slate-900/70 border border-slate-800/80 px-3 py-2">
            <div className="min-w-0">
              <span className="text-emerald-400 font-semibold mr-1">*</span>
              <span className="font-medium text-slate-100 truncate">{scorecard.striker?.name || '—'}</span>
            </div>
            <span className="font-bold text-white ml-2 shrink-0">
              {scorecard.striker?.runs ?? 0}
              <span className="text-slate-400 font-normal">({scorecard.striker?.balls ?? 0})</span>
            </span>
          </div>

          <div className="flex items-center justify-between rounded-xl bg-slate-900/50 border border-slate-800/60 px-3 py-2">
            <span className="text-slate-300 truncate">{scorecard.nonStriker?.name || '—'}</span>
            <span className="font-semibold text-slate-200 ml-2 shrink-0">
              {scorecard.nonStriker?.runs ?? 0}
              <span className="text-slate-400 font-normal">({scorecard.nonStriker?.balls ?? 0})</span>
            </span>
          </div>

          <div className="flex items-center justify-between rounded-xl bg-slate-900/50 border border-slate-800/60 px-3 py-2">
            <span className="text-slate-300 truncate">
              <span className="text-amber-400 font-semibold mr-1">B</span>
              {scorecard.bowler?.name || '—'}
            </span>
            <span className="font-semibold text-slate-100 ml-2 shrink-0">
              {scorecard.bowler?.wickets ?? 0}/{scorecard.bowler?.runs ?? 0}
              <span className="text-slate-400 font-normal"> ({scorecard.bowler?.overs || '0.0'})</span>
            </span>
          </div>
        </div>

        {/* This Over pill bar */}
        <div className="mt-3 flex items-center gap-2 overflow-x-auto pb-0.5">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 shrink-0">
            Over {scorecard.currentOver}:
          </span>
          {scorecard.currentOverBalls?.length > 0 ? (
            <div className="flex items-center gap-1.5">
              {scorecard.currentOverBalls.map((lbl, idx) => (
                <span
                  key={`${scorecard.currentOver}-${idx}`}
                  className={`inline-flex h-7 min-w-[28px] items-center justify-center rounded-full border px-1.5 text-[11px] font-bold shadow-sm tabular-nums ${ballBadgeStyle(lbl)}`}
                >
                  {lbl}
                </span>
              ))}
            </div>
          ) : (
            <span className="text-xs text-slate-500 italic">Waiting for first ball…</span>
          )}
        </div>
      </div>
    </section>
  );
}
