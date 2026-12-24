import React, { useState, useRef } from 'react';
import { Sparkles, Send, Mic, MicOff, Volume2, ShieldCheck } from 'lucide-react';
import { api } from '../api.js';

const SUGGESTIONS = [
  'Who is the top scorer?',
  'Who is the best bowler?',
  'What is the run rate?',
  'How many fours and sixes?',
  'What is the weather?',
];

export default function AskPanel({ matchId }) {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceEnabled, setVoiceEnabled] = useState(false);
  const [history, setHistory] = useState([]);
  const [error, setError] = useState(null);
  const recognitionRef = useRef(null);

  const speechSupported =
    typeof window !== 'undefined' &&
    Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);

  function speak(text) {
    if (!voiceEnabled || typeof window === 'undefined' || !window.speechSynthesis) return;
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.rate = 1.05;
      window.speechSynthesis.speak(utter);
    } catch {
      // ignore speech synthesis errors
    }
  }

  async function askQuestion(qText) {
    const cleaned = String(qText || '').trim();
    if (!cleaned || loading) return;

    setLoading(true);
    setError(null);
    try {
      const res = await api.askMatch(matchId, cleaned);
      setHistory((prev) => [
        {
          id: Date.now(),
          question: cleaned,
          answer: res.answer,
          refused: res.refused,
          provider: res.provider,
          sources: res.sources || [],
        },
        ...prev,
      ]);
      setQuestion('');
      speak(res.answer);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  function toggleVoiceInput() {
    if (!speechSupported) {
      setError('Voice input is not supported in this browser (try Chrome or Edge).');
      return;
    }

    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }

    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    const rec = new SpeechRecognition();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.maxAlternatives = 1;

    rec.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript || '';
      if (transcript) {
        setQuestion(transcript);
        askQuestion(transcript);
      }
    };
    rec.onerror = () => {
      setListening(false);
    };
    rec.onend = () => {
      setListening(false);
    };

    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  }

  return (
    <div className="rounded-2xl border border-slate-800 bg-[#0e1926] p-4 space-y-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-emerald-400" />
            Ask the Match
          </h3>
          <p className="text-xs text-slate-400 mt-0.5 flex items-center gap-1">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
            Grounded strictly in stored ball-by-ball data — zero invented stats.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setVoiceEnabled((v) => !v)}
          className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold transition ${
            voiceEnabled
              ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-300'
              : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200'
          }`}
          title="Read answers aloud"
        >
          <Volume2 className="h-3.5 w-3.5" />
          Voice
        </button>
      </div>

      {/* Suggestion chips */}
      <div className="flex flex-wrap gap-1.5">
        {SUGGESTIONS.map((s) => (
          <button
            key={s}
            type="button"
            disabled={loading}
            onClick={() => askQuestion(s)}
            className="rounded-full border border-slate-700 bg-slate-900/80 px-2.5 py-1 text-[11px] text-slate-300 hover:border-emerald-400/60 hover:text-emerald-200 transition"
          >
            {s}
          </button>
        ))}
      </div>

      {/* Input row with mic button (Bonus: Voice Ask) */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          askQuestion(question);
        }}
        className="flex items-center gap-2"
      >
        <label htmlFor="ask-input" className="sr-only">
          Ask a question about the match
        </label>
        <input
          id="ask-input"
          type="text"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Ask about score, batters, bowlers, run rate…"
          className="flex-1 rounded-xl border border-slate-700 bg-slate-900/90 px-3 py-2.5 text-sm text-white placeholder-slate-500 focus:border-emerald-400 focus:outline-none"
        />
        <button
          type="button"
          onClick={toggleVoiceInput}
          aria-label={listening ? 'Stop voice input' : 'Ask with voice'}
          title="Voice Ask the match"
          className={`inline-flex h-10 w-10 items-center justify-center rounded-xl border transition shrink-0 ${
            listening
              ? 'border-rose-400 bg-rose-500/20 text-rose-300 animate-pulse'
              : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-emerald-400/60'
          }`}
        >
          {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
        </button>
        <button
          type="submit"
          disabled={loading || !question.trim()}
          className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500 text-slate-950 hover:bg-emerald-400 transition disabled:opacity-40 shrink-0"
          aria-label="Ask question"
        >
          <Send className="h-4 w-4" />
        </button>
      </form>

      {error && (
        <div role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* Answers */}
      <div className="space-y-3">
        {loading && (
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3 text-xs text-slate-400 animate-pulse">
            Checking stored match data…
          </div>
        )}
        {history.map((item) => (
          <div
            key={item.id}
            className={`rounded-xl border p-3.5 space-y-1.5 ${
              item.refused
                ? 'border-amber-500/35 bg-amber-500/10'
                : 'border-emerald-500/25 bg-slate-900/70'
            }`}
          >
            <p className="text-xs font-semibold text-slate-400">Q: {item.question}</p>
            <p className="text-sm text-slate-100 leading-relaxed">{item.answer}</p>
            <div className="flex flex-wrap items-center gap-2 pt-1 text-[10px] text-slate-500">
              <span className="rounded bg-slate-800 px-1.5 py-0.5 uppercase tracking-wider">
                {item.refused ? 'Guardrail refusal' : 'Verified stats'}
              </span>
              <span>{item.provider}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
