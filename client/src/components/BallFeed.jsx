import React from 'react';
import { Sparkles, Trophy, Radio } from 'lucide-react';

function chipClass(ball) {
  if (ball.isWicket) return 'bg-rose-600 text-white border-rose-400/60';
  if (ball.runsOffBat === 6) return 'bg-violet-600 text-white border-violet-400/60';
  if (ball.runsOffBat === 4) return 'bg-emerald-500 text-slate-950 border-emerald-300/70';
  if (ball.extraType === 'WD' || ball.extraType === 'NB') {
    return 'bg-amber-500/20 text-amber-300 border-amber-400/50';
  }
  if (ball.totalRuns === 0) return 'bg-slate-800 text-slate-400 border-slate-700';
  return 'bg-slate-700 text-white border-slate-600';
}

export default function BallFeed({ balls, summaries }) {
  const reversed = [...balls].reverse();

  return (
    <div className="space-y-4">
      {/* G2: Innings Summaries with 3 highlights */}
      {summaries?.length > 0 && (
        <div className="space-y-3">
          {summaries.map((sum) => (
            <div
              key={`${sum.edition}-${sum.innings}`}
              className="rounded-2xl border border-amber-500/35 bg-gradient-to-br from-amber-500/10 via-[#101c2b] to-[#0c1522] p-4"
            >
              <div className="flex items-center justify-between gap-2 mb-2">
                <div className="flex items-center gap-2 text-amber-300 font-bold text-sm">
                  <Trophy className="h-4 w-4" />
                  <span>Innings {sum.innings} Summary — {sum.battingTeam}</span>
                </div>
                <span className="text-xs font-bold text-white tabular-nums">
                  {sum.runs}/{sum.wickets} ({sum.overs})
                </span>
              </div>
              <p className="text-xs sm:text-sm text-slate-200 mb-2.5">{sum.summary}</p>
              <ul className="space-y-1.5">
                {sum.highlights?.map((h, i) => (
                  <li key={i} className="flex items-start gap-2 text-xs text-slate-300">
                    <Sparkles className="h-3.5 w-3.5 text-amber-400 mt-0.5 shrink-0" />
                    <span>{h}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}

      {/* Ball-by-ball timeline */}
      {reversed.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-700 bg-[#0d1724] py-12 px-4 text-center">
          <Radio className="h-8 w-8 text-emerald-400 mb-2 animate-pulse" />
          <p className="text-sm font-medium text-slate-200">Waiting for the next delivery…</p>
          <p className="text-xs text-slate-400 mt-1">
            Live balls and AI commentary appear here within a second.
          </p>
        </div>
      ) : (
        <ul className="space-y-2" aria-label="Ball by ball commentary">
          {reversed.map((ball, idx) => (
            <li
              key={ball.seq}
              className={`rounded-xl border border-slate-800/80 bg-[#0e1926] p-3 flex items-start gap-3 ${
                idx === 0 ? 'animate-ball-in ring-1 ring-emerald-500/25' : ''
              }`}
            >
              <div className="flex flex-col items-center shrink-0 w-12">
                <span
                  className={`inline-flex h-8 min-w-[34px] items-center justify-center rounded-full border px-1.5 text-xs font-extrabold tabular-nums ${chipClass(
                    ball
                  )}`}
                >
                  {ball.label}
                </span>
                <span className="mt-1 text-[10px] font-medium text-slate-500 tabular-nums">
                  {ball.overLabel}
                </span>
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center justify-between gap-1 text-xs mb-1">
                  <span className="font-semibold text-slate-200 truncate">
                    {ball.bowler} <span className="text-slate-500 font-normal">to</span> {ball.batter}
                  </span>
                  <span className="text-[10px] text-slate-500 tabular-nums">
                    Inn {ball.innings} • #{ball.seq}
                  </span>
                </div>

                {ball.commentary ? (
                  <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                    {ball.commentary}
                  </p>
                ) : (
                  <p className="text-xs text-slate-500 italic flex items-center gap-1">
                    <Sparkles className="h-3 w-3 text-emerald-400 animate-pulse" />
                    Generating AI commentary…
                  </p>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
