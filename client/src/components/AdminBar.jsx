import React, { useState } from 'react';
import { Zap, RotateCcw, FastForward } from 'lucide-react';
import { api } from '../api.js';

const QUICK_OUTCOMES = [
  { code: null, label: 'Auto' },
  { code: '4', label: '4' },
  { code: '6', label: '6' },
  { code: 'W', label: 'W' },
  { code: 'WD', label: 'WD' },
];

export default function AdminBar({ matchId }) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState(null);

  async function trigger(payload, label) {
    setBusy(true);
    setStatus(null);
    try {
      await api.simulate(matchId, payload);
      setStatus(`Triggered: ${label}`);
    } catch (err) {
      setStatus(`Error: ${err.message}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-2 text-xs font-bold text-amber-300">
        <Zap className="h-3.5 w-3.5" />
        <span>Admin Simulator</span>
        {status && <span className="text-[11px] font-normal text-amber-100/80">{status}</span>}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {QUICK_OUTCOMES.map((o) => (
          <button
            key={o.label}
            type="button"
            disabled={busy}
            onClick={() => trigger(o.code ? { outcome: o.code } : {}, o.label)}
            className="rounded-lg border border-amber-400/40 bg-slate-900/80 px-2 py-1 text-[11px] font-bold text-amber-200 hover:bg-amber-500/20 disabled:opacity-40"
          >
            +{o.label}
          </button>
        ))}
        <button
          type="button"
          disabled={busy}
          onClick={() => trigger({ action: 'next_over' }, 'Next Over')}
          className="inline-flex items-center gap-1 rounded-lg border border-amber-400/40 bg-slate-900/80 px-2 py-1 text-[11px] font-bold text-amber-200 hover:bg-amber-500/20 disabled:opacity-40"
        >
          <FastForward className="h-3 w-3" /> Over
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => trigger({ action: 'reset' }, 'Reset')}
          className="inline-flex items-center gap-1 rounded-lg border border-rose-400/40 bg-slate-900/80 px-2 py-1 text-[11px] font-bold text-rose-200 hover:bg-rose-500/20 disabled:opacity-40"
        >
          <RotateCcw className="h-3 w-3" /> Reset
        </button>
      </div>
    </div>
  );
}
