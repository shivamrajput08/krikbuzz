import React, { useEffect, useRef, useState } from 'react';
import { Send, ShieldAlert, MessageSquare } from 'lucide-react';
import { api } from '../api.js';

export default function ChatPanel({ matchId, messages, user, onRequireAuth, onMessageSent }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const bottomRef = useRef(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length]);

  async function handleSubmit(e) {
    e.preventDefault();
    if (!user) {
      onRequireAuth();
      return;
    }
    const trimmed = text.trim();
    if (!trimmed || sending) return;

    setSending(true);
    setError(null);
    try {
      const res = await api.sendChat(matchId, trimmed);
      setText('');
      onMessageSent?.(res.message);
    } catch (err) {
      if (err.status === 422) {
        setError({ type: 'moderation', text: `Blocked by moderation: ${err.message}` });
      } else if (err.status === 429) {
        setError({ type: 'ratelimit', text: err.message });
      } else {
        setError({ type: 'error', text: err.message });
      }
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="rounded-2xl border border-slate-800 bg-[#0e1926] flex flex-col h-[430px] sm:h-[470px] overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800 shrink-0">
        <div className="flex items-center gap-2">
          <MessageSquare className="h-4 w-4 text-emerald-400" />
          <h3 className="text-sm font-bold text-white">Live Fan Chat</h3>
        </div>
        <span className="text-[11px] text-slate-400">AI moderated • 5 msg / 10s</span>
      </div>

      {/* Message stream */}
      <div
        className="flex-1 overflow-y-auto p-3 space-y-2.5"
        role="log"
        aria-live="polite"
        aria-label="Fan chat messages"
      >
        {messages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center text-xs text-slate-500 px-4">
            <MessageSquare className="h-7 w-7 text-slate-700 mb-2" />
            <p>Start the stadium roar — drop your cheer or hot take!</p>
          </div>
        ) : (
          messages.map((msg) => {
            const isMine = user && msg.userId === user.id;
            return (
              <div
                key={msg.id}
                className={`rounded-xl px-3 py-2 text-xs max-w-[88%] ${
                  isMine
                    ? 'ml-auto bg-emerald-500/20 border border-emerald-500/35 text-emerald-50'
                    : 'bg-slate-900/80 border border-slate-800 text-slate-200'
                }`}
              >
                <div className="flex items-center gap-1.5 mb-0.5">
                  <span className="font-bold text-slate-200">{msg.userName}</span>
                  {msg.userRole === 'admin' && (
                    <span className="rounded bg-amber-500/20 px-1 py-0 text-[9px] font-bold text-amber-300 uppercase">
                      Admin
                    </span>
                  )}
                </div>
                <p className="leading-relaxed break-words">{msg.text}</p>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>

      {error && (
        <div
          role="alert"
          className={`mx-3 mb-2 flex items-start gap-2 rounded-xl border px-3 py-2 text-xs ${
            error.type === 'moderation'
              ? 'bg-rose-500/15 border-rose-500/40 text-rose-200'
              : 'bg-amber-500/15 border-amber-500/40 text-amber-200'
          }`}
        >
          <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{error.text}</span>
        </div>
      )}

      {/* Composer */}
      <form onSubmit={handleSubmit} className="p-3 border-t border-slate-800 flex items-center gap-2 shrink-0">
        <label htmlFor="chat-input" className="sr-only">
          Chat message
        </label>
        <input
          id="chat-input"
          type="text"
          maxLength={300}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={user ? 'Cheer your team…' : 'Sign in to join fan chat…'}
          className="flex-1 rounded-xl border border-slate-700 bg-slate-900/90 px-3 py-2.5 text-sm text-white placeholder-slate-500 focus:border-emerald-400 focus:outline-none"
        />
        <button
          type="submit"
          disabled={sending || (!text.trim() && Boolean(user))}
          className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500 text-slate-950 font-bold hover:bg-emerald-400 transition disabled:opacity-40 shrink-0"
          aria-label="Send message"
        >
          <Send className="h-4 w-4" />
        </button>
      </form>
    </div>
  );
}
