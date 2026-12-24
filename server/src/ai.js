import { config } from './config.js';
import { runHeuristicModeration } from './chat.js';

/**
 * Determine which optional LLM provider is configured.
 * If none is set, Krikbuzz uses its fast, deterministic grounded engine.
 */
export function getActiveAiProvider() {
  if (config.geminiApiKey) return { name: 'gemini', model: config.geminiModel };
  if (config.groqApiKey) return { name: 'groq', model: config.groqModel };
  if (config.openRouterApiKey) return { name: 'openrouter', model: config.openRouterModel };
  if (config.openaiApiKey) return { name: 'openai', model: config.openaiModel };
  return { name: 'grounded-local', model: 'deterministic-v1' };
}

async function callLlm(systemPrompt, userPrompt, { maxTokens = 160, temperature = 0.2 } = {}) {
  const provider = getActiveAiProvider();
  if (provider.name === 'grounded-local') return null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.aiTimeoutMs);

  try {
    if (provider.name === 'gemini') {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(provider.model)}:generateContent?key=${encodeURIComponent(config.geminiApiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: { temperature, maxOutputTokens: maxTokens },
        }),
      });
      if (!res.ok) return null;
      const data = await res.json();
      const text = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
      return text ? { text, provider: `gemini:${provider.model}` } : null;
    }

    // OpenAI-compatible providers (Groq, OpenRouter, OpenAI)
    let endpoint = 'https://api.openai.com/v1/chat/completions';
    let apiKey = config.openaiApiKey;
    if (provider.name === 'groq') {
      endpoint = 'https://api.groq.com/openai/v1/chat/completions';
      apiKey = config.groqApiKey;
    } else if (provider.name === 'openrouter') {
      endpoint = 'https://openrouter.ai/api/v1/chat/completions';
      apiKey = config.openRouterApiKey;
    }

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: provider.model,
        temperature,
        max_tokens: maxTokens,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const text = data?.choices?.[0]?.message?.content?.trim();
    return text ? { text, provider: `${provider.name}:${provider.model}` } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Guardrail: collect every numeric value that appears in a ground-truth object
 * so LLM output can be verified not to invent any statistics.
 */
export function collectAllowedNumbers(value, set = new Set(['0', '1', '2', '3', '4', '6'])) {
  if (value === null || value === undefined) return set;
  if (typeof value === 'number' && Number.isFinite(value)) {
    set.add(String(value));
    if (Number.isInteger(value)) {
      set.add(value.toFixed(1));
      set.add(value.toFixed(2));
    } else {
      set.add(String(Math.round(value)));
      set.add(value.toFixed(1));
      set.add(value.toFixed(2));
    }
    return set;
  }
  if (typeof value === 'string') {
    const nums = value.match(/\d+(?:\.\d+)?/g);
    if (nums) {
      for (const n of nums) set.add(n);
    }
    return set;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectAllowedNumbers(item, set);
    return set;
  }
  if (typeof value === 'object') {
    for (const v of Object.values(value)) collectAllowedNumbers(v, set);
  }
  return set;
}

export function verifyNumbersGrounded(text, allowedNumbers) {
  if (!text) return false;
  // Strip over notations like "2.3" into components already present or exact token
  const tokens = text.match(/\b\d+(?:\.\d+)?\b/g) || [];
  for (const token of tokens) {
    if (allowedNumbers.has(token)) continue;
    // Also allow normalized float (e.g. 8.0 vs 8)
    const num = Number(token);
    if (Number.isFinite(num) && (allowedNumbers.has(String(num)) || allowedNumbers.has(num.toFixed(1)))) {
      continue;
    }
    return false;
  }
  return true;
}

/**
 * M5: Chat moderation (heuristic first, then LLM moderation if configured).
 */
export async function moderateChatMessage(text) {
  const heuristic = runHeuristicModeration(text);
  if (!heuristic.allowed) return heuristic;

  const provider = getActiveAiProvider();
  if (provider.name === 'grounded-local') {
    return { allowed: true, reason: null, source: 'grounded-local' };
  }

  const system =
    'You are a strict live-cricket fan chat moderator. Reply ONLY with JSON: {"allowed": true} or {"allowed": false, "reason": "short reason"}. Block harassment, abuse, hate speech, threats, slurs, profanity, or spam. Allow normal passionate sports banter.';
  const result = await callLlm(system, `Message: "${text}"`, { maxTokens: 60, temperature: 0 });
  if (!result) return { allowed: true, reason: null, source: 'heuristic-fallback' };

  try {
    const jsonMatch = result.text.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]);
      if (parsed.allowed === false) {
        return {
          allowed: false,
          reason: String(parsed.reason || 'Flagged by AI moderation'),
          source: result.provider,
        };
      }
    }
  } catch {
    // If LLM response is malformed, fall back to passing heuristic check
  }

  return { allowed: true, reason: null, source: result.provider };
}

/**
 * M6a: Generate one crisp line of commentary from ball data ONLY.
 * Never blocks the live WS fan-out — called asynchronously after ball commit.
 */
function deterministicCommentary(ball, context) {
  const overTag = `${ball.overLabel}`;
  const bowler = ball.bowler;
  const batter = ball.batter;
  const score = `${context.runs}/${context.wickets}`;

  if (ball.isWicket) {
    const lines = [
      `${overTag} WICKET! ${bowler} strikes — ${ball.dismissedBatter || batter} is ${ball.wicketType || 'out'}! Score ${score}.`,
      `${overTag} Huge breakthrough for ${context.bowlingShort}! ${ball.dismissedBatter || batter} departs (${ball.wicketType || 'out'}) off ${bowler}, ${score}.`,
      `${overTag} Gone! ${bowler} removes ${ball.dismissedBatter || batter} (${ball.wicketType || 'out'}). ${context.battingShort} now ${score}.`,
    ];
    return lines[ball.seq % lines.length];
  }
  if (ball.extraType === 'WD') {
    return `${overTag} Wide from ${bowler} — ${ball.extras} extra added, ${context.battingShort} ${score}.`;
  }
  if (ball.extraType === 'NB') {
    return `${overTag} No-ball from ${bowler}! ${ball.runsOffBat} off the bat plus 1 extra, ${score}.`;
  }
  if (ball.extraType === 'LB' || ball.extraType === 'B') {
    const kind = ball.extraType === 'LB' ? 'leg bye' : 'bye';
    return `${overTag} ${ball.extras} ${kind} off ${bowler}, ${batter} keeps things ticking at ${score}.`;
  }
  if (ball.runsOffBat === 6) {
    const lines = [
      `${overTag} SIX! ${batter} launches ${bowler} clean over the ropes! ${score}.`,
      `${overTag} MAXIMUM! ${batter} sends ${bowler} deep into the stands — ${context.battingShort} ${score}.`,
      `${overTag} Massive hit! ${batter} hammers ${bowler} for 6. Score moves to ${score}.`,
    ];
    return lines[ball.seq % lines.length];
  }
  if (ball.runsOffBat === 4) {
    const lines = [
      `${overTag} FOUR! ${batter} pierces the gap off ${bowler} for a boundary. ${score}.`,
      `${overTag} Cracked for 4! ${batter} finds the rope against ${bowler}, ${score}.`,
      `${overTag} Crisp boundary by ${batter} off ${bowler}! ${context.battingShort} ${score}.`,
    ];
    return lines[ball.seq % lines.length];
  }
  if (ball.runsOffBat === 3) {
    return `${overTag} Great running! ${batter} takes 3 off ${bowler}. ${context.battingShort} ${score}.`;
  }
  if (ball.runsOffBat === 2) {
    return `${overTag} ${batter} works ${bowler} into the gap for 2 runs. Score ${score}.`;
  }
  if (ball.runsOffBat === 1) {
    return `${overTag} Single for ${batter} off ${bowler} to keep the strike moving. ${score}.`;
  }
  const dotLines = [
    `${overTag} Dot ball. ${bowler} keeps ${batter} quiet at ${score}.`,
    `${overTag} Tight delivery from ${bowler}, no run for ${batter}. ${score}.`,
    `${overTag} Solid defence from ${batter} against ${bowler}. Still ${score}.`,
  ];
  return dotLines[ball.seq % dotLines.length];
}

export async function generateBallCommentary(ball, context) {
  const facts = {
    over: ball.overLabel,
    batter: ball.batter,
    bowler: ball.bowler,
    runsOffBat: ball.runsOffBat,
    extras: ball.extras,
    extraType: ball.extraType,
    isWicket: ball.isWicket,
    wicketType: ball.wicketType,
    score: `${context.runs}/${context.wickets}`,
    battingShort: context.battingShort,
    bowlingShort: context.bowlingShort,
  };

  const fallbackText = deterministicCommentary(ball, context);
  const provider = getActiveAiProvider();
  if (provider.name === 'grounded-local') {
    return { commentary: fallbackText, provider: 'grounded-local' };
  }

  const system =
    'Write ONE punchy cricket commentary sentence (max 22 words) using ONLY the provided ball JSON. Never invent shot types, speeds, fielder names, stadium facts, or numbers not in the JSON.';
  const llm = await callLlm(system, JSON.stringify(facts), { maxTokens: 60, temperature: 0.4 });
  if (!llm) return { commentary: fallbackText, provider: 'grounded-local' };

  const oneLine = llm.text.replace(/\s+/g, ' ').trim();
  const allowed = collectAllowedNumbers(facts);
  if (!verifyNumbersGrounded(oneLine, allowed)) {
    return { commentary: fallbackText, provider: 'grounded-local-guardrail' };
  }
  return { commentary: oneLine, provider: llm.provider };
}

/**
 * G2: Innings summary with 3 grounded highlights when an innings ends.
 */
export async function generateInningsSummary(match, inningsState) {
  const topBatters = [...inningsState.batters]
    .sort((a, b) => b.runs - a.runs || a.balls - b.balls)
    .slice(0, 2);
  const topBowlers = [...inningsState.bowlers]
    .sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)
    .slice(0, 2);
  const bestOver = [...inningsState.oversSummary].sort((a, b) => b.runs - a.runs)[0] || null;

  const h1 = topBatters[0]
    ? `${topBatters[0].name} led the batting with ${topBatters[0].runs} off ${topBatters[0].balls} balls (${topBatters[0].fours}x4, ${topBatters[0].sixes}x6, SR ${topBatters[0].strikeRate}).`
    : `${inningsState.battingTeam} posted ${inningsState.runs}/${inningsState.wickets} in ${inningsState.overs} overs.`;

  const h2 = topBowlers[0]
    ? `${topBowlers[0].name} topped the bowling chart with ${topBowlers[0].wickets}/${topBowlers[0].runs} in ${topBowlers[0].overs} overs (Econ ${topBowlers[0].economy}).`
    : `${inningsState.bowlingTeam} took ${inningsState.wickets} wickets with ${inningsState.extras} extras conceded.`;

  const h3 = bestOver
    ? `Over ${bestOver.over} was the most productive, yielding ${bestOver.runs} runs (${inningsState.boundaries.fours} fours and ${inningsState.boundaries.sixes} sixes overall).`
    : `The innings included ${inningsState.boundaries.fours} fours, ${inningsState.boundaries.sixes} sixes, and ${inningsState.extras} extras.`;

  const highlights = [h1, h2, h3];
  const summaryText = `${inningsState.battingTeam} finished Innings ${inningsState.innings} at ${inningsState.runs}/${inningsState.wickets} in ${inningsState.overs} overs (RR ${inningsState.runRate}).`;

  const facts = {
    innings: inningsState.innings,
    battingTeam: inningsState.battingTeam,
    bowlingTeam: inningsState.bowlingTeam,
    runs: inningsState.runs,
    wickets: inningsState.wickets,
    overs: inningsState.overs,
    runRate: inningsState.runRate,
    extras: inningsState.extras,
    boundaries: inningsState.boundaries,
    topBatters,
    topBowlers,
    bestOver,
  };

  const provider = getActiveAiProvider();
  if (provider.name === 'grounded-local') {
    return { summary: summaryText, highlights, provider: 'grounded-local' };
  }

  const system =
    'Create an innings summary JSON with keys "summary" (1 sentence) and "highlights" (array of EXACTLY 3 concise strings). Use ONLY numbers and names from the provided JSON. Do not invent any statistic.';
  const llm = await callLlm(system, JSON.stringify(facts), { maxTokens: 220, temperature: 0.2 });
  if (llm) {
    try {
      const jsonMatch = llm.text.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        if (
          typeof parsed.summary === 'string' &&
          Array.isArray(parsed.highlights) &&
          parsed.highlights.length === 3
        ) {
          const combined = [parsed.summary, ...parsed.highlights].join(' ');
          if (verifyNumbersGrounded(combined, collectAllowedNumbers(facts))) {
            return {
              summary: parsed.summary.trim(),
              highlights: parsed.highlights.map((h) => String(h).trim()),
              provider: llm.provider,
            };
          }
        }
      }
    } catch {
      // fall through to deterministic grounded summary
    }
  }

  return { summary: summaryText, highlights, provider: 'grounded-local' };
}

/**
 * M6b: Grounded "Ask the match" Q&A — Compute-then-Verbalize + Refusal + Numeric Guardrail.
 */
function buildGroundTruth(match, scorecard, balls, summaries) {
  const allBatters = [...scorecard.innings1.batters, ...scorecard.innings2.batters];
  const allBowlers = [...scorecard.innings1.bowlers, ...scorecard.innings2.bowlers];
  const active = scorecard.currentInnings === 2 ? scorecard.innings2 : scorecard.innings1;

  const topBatter = [...allBatters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0] || null;
  const topBowler = [...allBowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0] || null;
  const activeTopBatter = [...active.batters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0] || null;
  const activeTopBowler = [...active.bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0] || null;

  return {
    matchTitle: match.title,
    venue: match.venue,
    format: match.format,
    totalOvers: match.totalOvers,
    status: scorecard.status,
    currentInnings: scorecard.currentInnings,
    target: scorecard.target,
    runsNeeded: scorecard.runsNeeded,
    requiredRunRate: scorecard.requiredRunRate,
    winner: scorecard.winner,
    resultText: scorecard.resultText,
    totalBallsRecorded: balls.length,
    current: {
      battingTeam: scorecard.battingTeam,
      bowlingTeam: scorecard.bowlingTeam,
      runs: scorecard.runs,
      wickets: scorecard.wickets,
      overs: scorecard.overs,
      runRate: scorecard.runRate,
      striker: scorecard.striker,
      nonStriker: scorecard.nonStriker,
      bowler: scorecard.bowler,
    },
    innings1: {
      battingTeam: scorecard.innings1.battingTeam,
      runs: scorecard.innings1.runs,
      wickets: scorecard.innings1.wickets,
      overs: scorecard.innings1.overs,
      runRate: scorecard.innings1.runRate,
      extras: scorecard.innings1.extras,
      extrasBreakdown: scorecard.innings1.extrasBreakdown,
      boundaries: scorecard.innings1.boundaries,
      batters: scorecard.innings1.batters,
      bowlers: scorecard.innings1.bowlers,
      fallOfWickets: scorecard.innings1.fallOfWickets,
      oversSummary: scorecard.innings1.oversSummary,
    },
    innings2: {
      battingTeam: scorecard.innings2.battingTeam,
      runs: scorecard.innings2.runs,
      wickets: scorecard.innings2.wickets,
      overs: scorecard.innings2.overs,
      runRate: scorecard.innings2.runRate,
      extras: scorecard.innings2.extras,
      extrasBreakdown: scorecard.innings2.extrasBreakdown,
      boundaries: scorecard.innings2.boundaries,
      batters: scorecard.innings2.batters,
      bowlers: scorecard.innings2.bowlers,
      fallOfWickets: scorecard.innings2.fallOfWickets,
      oversSummary: scorecard.innings2.oversSummary,
    },
    topBatter,
    topBowler,
    activeTopBatter,
    activeTopBowler,
    lastBall: balls.length > 0 ? balls[balls.length - 1] : null,
    summaries: summaries || [],
  };
}

const OUT_OF_SCOPE_PATTERNS = [
  { regex: /\b(weather|rain|temperature|humidity|wind|dew|pitch report|grass)\b/i, topic: 'weather or pitch conditions' },
  { regex: /\b(who will win|predict the winner|win probability|odds|betting|guarantee|future)\b/i, topic: 'future match outcomes or win predictions' },
  { regex: /\b(career|all[- ]?time|world cup|test match|ipl history|centuries in career|ranking|net worth|salary|age|wife|girlfriend|birthday|height)\b/i, topic: 'player personal info or career history' },
  { regex: /\b(umpire|referee|commentator|attendance|crowd size|ticket price|speed|km\/h|mph|swing|spin rpm|ball speed)\b/i, topic: 'officials, crowd, or tracking data' },
  { regex: /\b(toss|coin toss|chose to bat|chose to bowl|president|prime minister|recipe|capital of|stock price|weather)\b/i, topic: 'information outside the stored match ball data' },
];

function deterministicAnswer(question, facts) {
  const q = String(question || '').trim().toLowerCase();
  if (!q) {
    return {
      answer: 'Please ask a question about the current match (for example: "Who is the top scorer?" or "What is the run rate?").',
      refused: false,
      sources: ['validation'],
    };
  }

  for (const rule of OUT_OF_SCOPE_PATTERNS) {
    if (rule.regex.test(q)) {
      return {
        answer: `I can't answer about ${rule.topic} because that isn't in the stored match data. I can answer live score, run rate, batters, bowlers, wickets, boundaries, extras, overs, and ball-by-ball stats.`,
        refused: true,
        sources: ['guardrail-refusal'],
      };
    }
  }

  if (facts.totalBallsRecorded === 0) {
    return {
      answer: `No deliveries have been bowled yet in ${facts.matchTitle}, so there are no match stats to report yet.`,
      refused: true,
      sources: ['balls=0'],
    };
  }

  // Player-specific lookup (match by first or full name)
  const allBatters = [...facts.innings1.batters, ...facts.innings2.batters];
  const allBowlers = [...facts.innings1.bowlers, ...facts.innings2.bowlers];
  const matchedBatter = allBatters.find((b) => {
    const parts = b.name.toLowerCase().split(' ');
    return q.includes(b.name.toLowerCase()) || parts.some((p) => p.length >= 4 && q.includes(p));
  });
  const matchedBowler = allBowlers.find((bw) => {
    const parts = bw.name.toLowerCase().split(' ');
    return q.includes(bw.name.toLowerCase()) || parts.some((p) => p.length >= 4 && q.includes(p));
  });

  if (matchedBatter && /(how many|runs|score|batting|stats|strike rate|four|six|out|dismiss)/.test(q)) {
    const status = matchedBatter.isOut ? `out (${matchedBatter.dismissal})` : 'not out';
    return {
      answer: `${matchedBatter.name} has scored ${matchedBatter.runs} runs off ${matchedBatter.balls} balls (${matchedBatter.fours} fours, ${matchedBatter.sixes} sixes, SR ${matchedBatter.strikeRate}) and is ${status}.`,
      refused: false,
      sources: [`batter:${matchedBatter.name}`],
    };
  }
  if (matchedBowler && /(wicket|bowl|economy|econ|concede|figures|stats)/.test(q)) {
    return {
      answer: `${matchedBowler.name} has bowled ${matchedBowler.overs} overs, conceding ${matchedBowler.runs} runs for ${matchedBowler.wickets} wickets (Econ ${matchedBowler.economy}, dots ${matchedBowler.dots}).`,
      refused: false,
      sources: [`bowler:${matchedBowler.name}`],
    };
  }

  // Top scorer / leading batter
  if (/(top|highest|best|leading).*(scorer|run|batter|batsman)|who.*scored.*most|most runs/.test(q)) {
    const top = facts.topBatter;
    if (!top) return { answer: 'No batter data is available yet.', refused: true, sources: ['batters=empty'] };
    return {
      answer: `The top scorer in the match is ${top.name} with ${top.runs} runs off ${top.balls} balls (${top.fours} fours, ${top.sixes} sixes, SR ${top.strikeRate}).`,
      refused: false,
      sources: [`batter:${top.name}`],
    };
  }

  // Best bowler / most wickets
  if (/(top|best|leading).*(bowler|wicket)|most wickets|who.*took.*most/.test(q)) {
    const top = facts.topBowler;
    if (!top) return { answer: 'No bowler data is available yet.', refused: true, sources: ['bowlers=empty'] };
    return {
      answer: `The leading wicket-taker is ${top.name} with ${top.wickets} wickets for ${top.runs} runs in ${top.overs} overs (Econ ${top.economy}).`,
      refused: false,
      sources: [`bowler:${top.name}`],
    };
  }

  // Target / required rate / chase
  if (/(target|need|chase|required|rrr)/.test(q)) {
    if (facts.target == null) {
      return {
        answer: `No target is set yet — Innings 1 is still in progress (${facts.current.battingTeam} ${facts.current.runs}/${facts.current.wickets} in ${facts.current.overs} overs).`,
        refused: false,
        sources: ['scorecard'],
      };
    }
    if (facts.status === 'completed' && facts.resultText) {
      return { answer: `${facts.resultText} Target was ${facts.target}.`, refused: false, sources: ['scorecard'] };
    }
    return {
      answer: `The target is ${facts.target}. ${facts.innings2.battingTeam} need ${facts.runsNeeded} more runs in ${facts.current.overs} overs played so far (CRR ${facts.current.runRate}${facts.requiredRunRate != null ? `, RRR ${facts.requiredRunRate}` : ''}).`,
      refused: false,
      sources: ['scorecard'],
    };
  }

  // Run rate
  if (/(run rate|crr|scoring rate)/.test(q)) {
    return {
      answer: `${facts.current.battingTeam}'s current run rate is ${facts.current.runRate} (${facts.current.runs}/${facts.current.wickets} in ${facts.current.overs} overs).`,
      refused: false,
      sources: ['scorecard'],
    };
  }

  // Current score / match status / summary
  if (/(score|status|happening|summary|winning|result|who won)/.test(q)) {
    if (facts.status === 'completed' && facts.resultText) {
      return {
        answer: `${facts.resultText} (${facts.innings1.battingTeam} ${facts.innings1.runs}/${facts.innings1.wickets} in ${facts.innings1.overs} ov; ${facts.innings2.battingTeam} ${facts.innings2.runs}/${facts.innings2.wickets} in ${facts.innings2.overs} ov).`,
        refused: false,
        sources: ['scorecard'],
      };
    }
    const base = `${facts.current.battingTeam} are ${facts.current.runs}/${facts.current.wickets} in ${facts.current.overs} overs (RR ${facts.current.runRate}).`;
    const extra = facts.target != null ? ` Target is ${facts.target}, needing ${facts.runsNeeded} runs.` : '';
    return { answer: `${base}${extra}`, refused: false, sources: ['scorecard'] };
  }

  // Boundaries
  if (/(six|four|boundar)/.test(q)) {
    const f1 = facts.innings1.boundaries;
    const f2 = facts.innings2.boundaries;
    const total4 = f1.fours + f2.fours;
    const total6 = f1.sixes + f2.sixes;
    return {
      answer: `There have been ${total4} fours and ${total6} sixes in the match so far (${facts.innings1.battingTeam}: ${f1.fours}x4, ${f1.sixes}x6; ${facts.innings2.battingTeam}: ${f2.fours}x4, ${f2.sixes}x6).`,
      refused: false,
      sources: ['boundaries'],
    };
  }

  // Extras
  if (/(extra|wide|no[- ]?ball|bye)/.test(q)) {
    const e1 = facts.innings1.extrasBreakdown;
    const e2 = facts.innings2.extrasBreakdown;
    const totalExtras = facts.innings1.extras + facts.innings2.extras;
    return {
      answer: `Total extras conceded so far: ${totalExtras} (${facts.innings1.battingTeam} innings: ${facts.innings1.extras} — ${e1.wides}wd, ${e1.noBalls}nb, ${e1.byes}b, ${e1.legByes}lb; ${facts.innings2.battingTeam} innings: ${facts.innings2.extras} — ${e2.wides}wd, ${e2.noBalls}nb, ${e2.byes}b, ${e2.legByes}lb).`,
      refused: false,
      sources: ['extras'],
    };
  }

  // Fall of wickets
  if (/(wicket|fall of|dismiss|who got out|how many out)/.test(q)) {
    const activeFow = facts.currentInnings === 2 ? facts.innings2.fallOfWickets : facts.innings1.fallOfWickets;
    if (activeFow.length === 0) {
      return {
        answer: `No wickets have fallen in Innings ${facts.currentInnings} yet (${facts.current.battingTeam} ${facts.current.runs}/${facts.current.wickets}).`,
        refused: false,
        sources: ['fallOfWickets'],
      };
    }
    const list = activeFow.map((w) => `${w.batter} (${w.wicketType} b ${w.bowler}, ${w.runs}/${w.wicket} at ${w.overs})`).join('; ');
    return {
      answer: `Innings ${facts.currentInnings} fall of wickets (${activeFow.length}): ${list}.`,
      refused: false,
      sources: ['fallOfWickets'],
    };
  }

  // Highest / best over
  if (/(highest|best|biggest|most runs).*(over)|expensive over/.test(q)) {
    const overs = [...facts.innings1.oversSummary, ...facts.innings2.oversSummary];
    if (overs.length === 0) return { answer: 'No overs have started yet.', refused: true, sources: ['overs=empty'] };
    const best = overs.sort((a, b) => b.runs - a.runs)[0];
    return {
      answer: `The highest-scoring over so far is Over ${best.over} with ${best.runs} runs (${best.balls.join(' ')}).`,
      refused: false,
      sources: [`over:${best.over}`],
    };
  }

  // Last ball
  if (/(last ball|previous ball|latest ball|just happened|recent ball)/.test(q)) {
    const b = facts.lastBall;
    return {
      answer: b.commentary || `Last ball (${b.overLabel}): ${b.bowler} to ${b.batter} — ${b.label}.`,
      refused: false,
      sources: [`ball:${b.seq}`],
    };
  }

  // Currently batting / bowling
  if (/(who is batting|on strike|creases|crease|current batter|current batsman|striker)/.test(q)) {
    const s = facts.current.striker;
    const ns = facts.current.nonStriker;
    if (!s || !ns) return { answer: 'Current batter info is not available.', refused: true, sources: ['scorecard'] };
    return {
      answer: `At the crease: ${s.name} ${s.runs} (${s.balls}) on strike and ${ns.name} ${ns.runs} (${ns.balls}) at the non-striker end. ${facts.current.bowler.name} is bowling.`,
      refused: false,
      sources: ['scorecard'],
    };
  }
  if (/(who is bowling|current bowler)/.test(q)) {
    const bw = facts.current.bowler;
    return {
      answer: `${bw.name} is the current bowler with figures of ${bw.wickets}/${bw.runs} in ${bw.overs} overs (Econ ${bw.economy}).`,
      refused: false,
      sources: ['scorecard'],
    };
  }

  // Explicit refusal if the question asks something we cannot ground
  return {
    answer: `I can't verify that from the stored match data. I can answer questions about the current score (${facts.current.runs}/${facts.current.wickets}), top scorer, best bowler, run rate, target, wickets, boundaries, extras, overs, or specific players in ${facts.matchTitle}.`,
    refused: true,
    sources: ['guardrail-unmatched'],
  };
}

export async function answerMatchQuestion(question, match, scorecard, balls, summaries = []) {
  const facts = buildGroundTruth(match, scorecard, balls, summaries);
  const deterministic = deterministicAnswer(question, facts);

  // Never let an LLM override a guardrail refusal on out-of-scope questions
  if (deterministic.refused) {
    return {
      answer: deterministic.answer,
      grounded: true,
      refused: true,
      sources: deterministic.sources,
      provider: 'grounded-guardrail',
    };
  }

  const provider = getActiveAiProvider();
  if (provider.name === 'grounded-local') {
    return {
      answer: deterministic.answer,
      grounded: true,
      refused: false,
      sources: deterministic.sources,
      provider: 'grounded-local',
    };
  }

  const system =
    'You are Krikbuzz Live Match Analyst. Answer the fan question concisely (1-2 sentences) using ONLY the JSON match data provided. NEVER invent, estimate, or round any number that is not present in the JSON. If the JSON does not contain the answer, politely refuse.';
  const userPrompt = `Match Data JSON:\n${JSON.stringify(facts)}\n\nQuestion: ${question}`;
  const llm = await callLlm(system, userPrompt, { maxTokens: 120, temperature: 0 });

  if (!llm) {
    return {
      answer: deterministic.answer,
      grounded: true,
      refused: false,
      sources: deterministic.sources,
      provider: 'grounded-local',
    };
  }

  const allowed = collectAllowedNumbers(facts);
  if (!verifyNumbersGrounded(llm.text, allowed)) {
    // Reject hallucinated number and fall back to verified deterministic answer
    return {
      answer: deterministic.answer,
      grounded: true,
      refused: false,
      sources: [...deterministic.sources, 'numeric-guardrail-override'],
      provider: 'grounded-local-guardrail',
    };
  }

  return {
    answer: llm.text,
    grounded: true,
    refused: false,
    sources: deterministic.sources,
    provider: llm.provider,
  };
}
