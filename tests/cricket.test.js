import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatOvers,
  calculateRunRate,
  computeInningsState,
  DEMO_TEAM1,
  DEMO_TEAM2,
} from '../server/src/cricket.js';
import {
  getBucketForRuns,
  calculatePredictionPoints,
} from '../server/src/predictions.js';
import {
  createChatRateLimiter,
  runHeuristicModeration,
} from '../server/src/chat.js';
import {
  collectAllowedNumbers,
  verifyNumbersGrounded,
  answerMatchQuestion,
  generateInningsSummary,
} from '../server/src/ai.js';

const mockMatch = {
  id: 'test-match',
  title: 'Mumbai Strikers vs Bengaluru Royals',
  format: 'T5',
  totalOvers: 5,
  team1: DEMO_TEAM1,
  team2: DEMO_TEAM2,
  status: 'live',
  currentEdition: 1,
  currentInnings: 1,
  target: null,
};

function makeBall(overrides) {
  return {
    seq: 1,
    matchId: 'test-match',
    edition: 1,
    innings: 1,
    over: 1,
    ballInOver: 1,
    legalBallNum: 1,
    isLegal: true,
    batter: DEMO_TEAM1.players[0],
    nonStriker: DEMO_TEAM1.players[1],
    bowler: DEMO_TEAM2.players[6],
    runsOffBat: 0,
    extras: 0,
    extraType: null,
    totalRuns: 0,
    isWicket: false,
    wicketType: null,
    dismissedBatter: null,
    label: '0',
    overLabel: '0.1',
    ...overrides,
  };
}

describe('Cricket scoring engine', () => {
  it('formats legal overs accurately', () => {
    assert.equal(formatOvers(0), '0.0');
    assert.equal(formatOvers(5), '0.5');
    assert.equal(formatOvers(6), '1.0');
    assert.equal(formatOvers(14), '2.2');
    assert.equal(formatOvers(30), '5.0');
  });

  it('calculates run rate safely including zero balls', () => {
    assert.equal(calculateRunRate(0, 0), 0);
    assert.equal(calculateRunRate(12, 6), 12);
    assert.equal(calculateRunRate(15, 9), 10);
    assert.equal(calculateRunRate(25, 14), 10.71);
  });

  it('excludes wides and no-balls from legal ball count and over progress', () => {
    const balls = [
      makeBall({ seq: 1, runsOffBat: 4, totalRuns: 4, label: '4', ballInOver: 1, legalBallNum: 1 }),
      makeBall({ seq: 2, isLegal: false, extras: 1, extraType: 'WD', totalRuns: 1, label: 'WD', ballInOver: 1, legalBallNum: 1 }),
      makeBall({ seq: 3, isLegal: false, runsOffBat: 1, extras: 1, extraType: 'NB', totalRuns: 2, label: 'NB+1', ballInOver: 1, legalBallNum: 1 }),
      makeBall({ seq: 4, runsOffBat: 6, totalRuns: 6, label: '6', ballInOver: 2, legalBallNum: 2 }),
    ];

    const state = computeInningsState(mockMatch, balls, 1);
    assert.equal(state.runs, 13);
    assert.equal(state.legalBalls, 2);
    assert.equal(state.overs, '0.2');
    assert.equal(state.extras, 2);
    assert.equal(state.extrasBreakdown.wides, 1);
    assert.equal(state.extrasBreakdown.noBalls, 1);
    assert.equal(state.runRate, 39);
  });

  it('rotates strike on odd runs and tracks wickets and bowler figures', () => {
    const balls = [
      makeBall({ seq: 1, runsOffBat: 1, totalRuns: 1, label: '1', batter: 'Arjun Verma', nonStriker: 'Kabir Gill' }),
      makeBall({ seq: 2, isWicket: true, wicketType: 'bowled', dismissedBatter: 'Kabir Gill', batter: 'Kabir Gill', nonStriker: 'Arjun Verma', label: 'W', ballInOver: 2, legalBallNum: 2 }),
    ];
    const state = computeInningsState(mockMatch, balls, 1);
    assert.equal(state.wickets, 1);
    assert.equal(state.fallOfWickets.length, 1);
    assert.equal(state.fallOfWickets[0].batter, 'Kabir Gill');
    assert.equal(state.bowlers[0].wickets, 1);
    assert.equal(state.nextStriker, 'Dev Sharma');
    assert.equal(state.nextNonStriker, 'Arjun Verma');
  });
});

describe('Prediction buckets and scoring', () => {
  it('maps runs to correct buckets', () => {
    assert.equal(getBucketForRuns(0), '0-5');
    assert.equal(getBucketForRuns(5), '0-5');
    assert.equal(getBucketForRuns(6), '6-10');
    assert.equal(getBucketForRuns(10), '6-10');
    assert.equal(getBucketForRuns(11), '11+');
    assert.equal(getBucketForRuns(24), '11+');
  });

  it('awards 10 for exact, 3 for adjacent, 0 for opposite bucket', () => {
    assert.equal(calculatePredictionPoints('0-5', 4).points, 10);
    assert.equal(calculatePredictionPoints('0-5', 8).points, 3);
    assert.equal(calculatePredictionPoints('0-5', 14).points, 0);
    assert.equal(calculatePredictionPoints('6-10', 2).points, 3);
    assert.equal(calculatePredictionPoints('6-10', 9).points, 10);
    assert.equal(calculatePredictionPoints('6-10', 18).points, 3);
    assert.equal(calculatePredictionPoints('11+', 3).points, 0);
    assert.equal(calculatePredictionPoints('11+', 10).points, 3);
    assert.equal(calculatePredictionPoints('11+', 15).points, 10);
  });
});

describe('Chat rate limiter & moderation', () => {
  it('enforces 5 messages per 10 seconds sliding window', () => {
    const limiter = createChatRateLimiter({ max: 5, windowMs: 10_000 });
    const t0 = 1_000_000;
    for (let i = 0; i < 5; i += 1) {
      assert.equal(limiter.check('user-1', t0 + i * 500).allowed, true);
    }
    const sixth = limiter.check('user-1', t0 + 3000);
    assert.equal(sixth.allowed, false);
    assert.ok(sixth.retryAfterSeconds >= 1);

    // Other user is independent
    assert.equal(limiter.check('user-2', t0 + 3000).allowed, true);

    // After window slides past first message, user-1 is allowed again
    assert.equal(limiter.check('user-1', t0 + 10_001).allowed, true);
  });

  it('blocks abusive messages while allowing passionate cricket cheers', () => {
    assert.equal(runHeuristicModeration('What a massive SIX!! Go Mumbai!').allowed, true);
    assert.equal(runHeuristicModeration('You are a total idiot').allowed, false);
    assert.equal(runHeuristicModeration('fuck off mate').allowed, false);
    assert.equal(runHeuristicModeration('f*ck you').allowed, false);
  });
});

describe('AI grounding guardrails', () => {
  it('rejects hallucinated numbers not present in ground-truth facts', () => {
    const allowed = collectAllowedNumbers({ runs: 42, wickets: 2, overs: '3.2', runRate: 12.6 });
    assert.equal(verifyNumbersGrounded('Score is 42/2 in 3.2 overs at RR 12.6', allowed), true);
    assert.equal(verifyNumbersGrounded('Score is 99/2 in 3.2 overs', allowed), false);
    assert.equal(verifyNumbersGrounded('He bowled at 148 km/h', allowed), false);
  });

  it('refuses out-of-scope questions and answers grounded match questions', async () => {
    const balls = [
      makeBall({ seq: 1, runsOffBat: 6, totalRuns: 6, label: '6', batter: 'Arjun Verma', ballInOver: 1, legalBallNum: 1 }),
      makeBall({ seq: 2, runsOffBat: 4, totalRuns: 4, label: '4', batter: 'Arjun Verma', ballInOver: 2, legalBallNum: 2 }),
    ];
    const inn1 = computeInningsState(mockMatch, balls, 1);
    const inn2 = computeInningsState(mockMatch, balls, 2);
    const scorecard = {
      status: 'live',
      currentInnings: 1,
      target: null,
      runsNeeded: null,
      requiredRunRate: null,
      winner: null,
      resultText: null,
      battingTeam: inn1.battingTeam,
      bowlingTeam: inn1.bowlingTeam,
      runs: inn1.runs,
      wickets: inn1.wickets,
      overs: inn1.overs,
      runRate: inn1.runRate,
      striker: inn1.batters[0],
      nonStriker: inn1.batters[1],
      bowler: inn1.bowlers[0],
      innings1: inn1,
      innings2: inn2,
    };

    const topRes = await answerMatchQuestion('Who is the top scorer?', mockMatch, scorecard, balls);
    assert.equal(topRes.refused, false);
    assert.match(topRes.answer, /Arjun Verma/);
    assert.match(topRes.answer, /10 runs/);

    const weatherRes = await answerMatchQuestion('What is the weather in Mumbai today?', mockMatch, scorecard, balls);
    assert.equal(weatherRes.refused, true);
    assert.match(weatherRes.answer, /can't answer/i);

    const summary = await generateInningsSummary(mockMatch, inn1);
    assert.equal(summary.highlights.length, 3);
    assert.match(summary.summary, /10\/0/);
  });
});
