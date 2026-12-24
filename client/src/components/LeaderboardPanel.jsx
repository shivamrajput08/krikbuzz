import React from 'react';
import { Trophy, Medal } from 'lucide-react';

export default function LeaderboardPanel({ leaderboard, user }) {
  if (!leaderboard || leaderboard.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-700 bg-[#0d1724] py-12 px-4 text-center">
        <Trophy className="h-8 w-8 text-amber-400/70 mb-2" />
        <p className="text-sm font-medium text-slate-200">No scores on the board yet</p>
        <p className="text-xs text-slate-400 mt-1">
          Make an over prediction to claim the #1 spot on the live leaderboard!
        </p>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-slate-800 bg-[#0e1926] overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800">
        <h3 className="text-sm font-bold text-white flex items-center gap-2">
          <Trophy className="h-4 w-4 text-amber-400" />
          Live Prediction Leaderboard
        </h3>
        <span className="text-[11px] text-slate-400 tabular-nums">{leaderboard.length} fans</span>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs tabular-nums">
          <thead className="bg-slate-900/70 text-[11px] uppercase tracking-wider text-slate-400">
            <tr>
              <th className="py-2.5 px-3 w-12">Rank</th>
              <th className="py-2.5 px-3">Fan</th>
              <th className="py-2.5 px-3 text-center">Exact</th>
              <th className="py-2.5 px-3 text-center">Close</th>
              <th className="py-2.5 px-3 text-right">Pts</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {leaderboard.map((row) => {
              const isMe = user && row.userId === user.id;
              return (
                <tr key={row.userId} className={isMe ? 'bg-emerald-500/10' : 'hover:bg-slate-800/30'}>
                  <td className="py-2.5 px-3 font-bold">
                    {row.rank <= 3 ? (
                      <Medal
                        className={`h-4 w-4 ${
                          row.rank === 1
                            ? 'text-amber-300'
                            : row.rank === 2
                            ? 'text-slate-300'
                            : 'text-orange-400'
                        }`}
                      />
                    ) : (
                      <span className="text-slate-400">{row.rank}</span>
                    )}
                  </td>
                  <td className="py-2.5 px-3 font-semibold text-slate-100">
                    {row.name}
                    {isMe && (
                      <span className="ml-1.5 rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] text-emerald-300">
                        YOU
                      </span>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-center text-emerald-300 font-medium">
                    {row.exactHits}
                  </td>
                  <td className="py-2.5 px-3 text-center text-amber-300 font-medium">
                    {row.adjacentHits}
                  </td>
                  <td className="py-2.5 px-3 text-right text-sm font-black text-white">
                    {row.points}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
