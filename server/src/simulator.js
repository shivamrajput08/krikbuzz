import { withTransaction } from './db.js';
import {
  parseMatchRow,
  formatBallRow,
  computeInningsState,
  computeScorecard,
  OUTCOME_PRESETS,
  pickRandomDelivery,
} from './cricket.js';
import { scoreOverPredictions, getLeaderboard, getNextOpenOver } from './predictions.js';
import { generateBallCommentary, generateInningsSummary } from './ai.js';
import { config } from './config.js';

export function getMatchBalls(db, matchId, { edition = null, since = null } = {}) {
  if (since != null && since > 0) {
    return db
      .prepare('SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC')
      .all(matchId, since)
      .map(formatBallRow);
  }
  if (edition != null) {
    return db
      .prepare('SELECT * FROM balls WHERE match_id = ? AND edition = ? ORDER BY seq ASC')
      .all(matchId, edition)
      .map(formatBallRow);
  }
  const matchRow = db.prepare('SELECT current_edition FROM matches WHERE id = ?').get(matchId);
  if (!matchRow) return [];
  return db
    .prepare('SELECT * FROM balls WHERE match_id = ? AND edition = ? ORDER BY seq ASC')
    .all(matchId, matchRow.current_edition)
    .map(formatBallRow);
}

export function getInningsSummaries(db, matchId, edition) {
  return db
    .prepare(
      `SELECT * FROM innings_summaries
       WHERE match_id = ? AND edition = ?
       ORDER BY innings ASC`
    )
    .all(matchId, edition)
    .map((r) => ({
      id: r.id,
      matchId: r.match_id,
      edition: r.edition,
      innings: r.innings,
      battingTeam: r.batting_team,
      runs: r.runs,
      wickets: r.wickets,
      overs: r.overs,
      summary: r.summary,
      highlights: JSON.parse(r.highlights_json),
      provider: r.provider,
      createdAt: r.created_at,
    }));
}

export function createMatchEngine({ db, pubsub }) {
  const demoTimers = new Map();
  let paused = false;

  /**
   * Core atomic pipeline for recording a delivery:
   *  1. Compute exact pre-ball batter/bowler/over state
   *  2. Insert ball with strictly monotonic seq inside a transaction
   *  3. Lock/score predictions if over or innings completed
   *  4. Update match status (innings break / completed / result text)
   *  5. Broadcast ball + scorecard IMMEDIATELY (<10ms!) via PubSub
   *  6. Asynchronously generate AI commentary & G2 innings summary (NEVER blocking live feed!)
   */
  async function recordDelivery(matchId, { outcome = null } = {}) {
    const txResult = withTransaction(db, () => {
      const matchRow = db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId);
      if (!matchRow) {
        const err = new Error(`Match "${matchId}" not found`);
        err.status = 404;
        throw err;
      }

      if (matchRow.status === 'completed') {
        if (!matchRow.is_demo) {
          const err = new Error('Match is already completed. Use action="reset" to restart.');
          err.status = 409;
          throw err;
        }
      }

      // If in innings break, advance to innings 2
      let workingMatch = matchRow;
      if (workingMatch.status === 'innings_break') {
        db.prepare(
          `UPDATE matches SET status = 'live', current_innings = 2, updated_at = datetime('now') WHERE id = ?`
        ).run(matchId);
        workingMatch = db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId);
      }

      const match = parseMatchRow(workingMatch);
      const editionBalls = db
        .prepare('SELECT * FROM balls WHERE match_id = ? AND edition = ? ORDER BY seq ASC')
        .all(matchId, match.currentEdition)
        .map(formatBallRow);

      const currentInningsNum = match.currentInnings;
      const preInningsState = computeInningsState(match, editionBalls, currentInningsNum);
      const isChaseUrgent =
        currentInningsNum === 2 &&
        match.target != null &&
        preInningsState.remainingBalls > 0 &&
        ((match.target - preInningsState.runs) / preInningsState.remainingBalls) * 6 >= 10;

      // Resolve delivery outcome (explicit admin preset OR realistic simulator pick)
      let delivery;
      if (outcome && OUTCOME_PRESETS[String(outcome).toUpperCase()]) {
        delivery = { ...OUTCOME_PRESETS[String(outcome).toUpperCase()] };
        if (delivery.isWicket) delivery.wicketType = 'caught';
      } else {
        delivery = pickRandomDelivery(preInningsState, isChaseUrgent);
      }

      const overNum = preInningsState.currentOver;
      const ballInOverAfter = delivery.isLegal
        ? preInningsState.currentBallInOver + 1
        : preInningsState.currentBallInOver;
      const legalBallNumAfter = delivery.isLegal
        ? preInningsState.legalBalls + 1
        : preInningsState.legalBalls;
      const totalRuns = delivery.runsOffBat + delivery.extras;
      const isFirstBallOfOver = preInningsState.currentOverBalls.length === 0;

      const info = db
        .prepare(
          `INSERT INTO balls (
            match_id, edition, innings, over_num, ball_in_over, legal_ball_num,
            is_legal, batter, non_striker, bowler, runs_off_bat, extras, extra_type,
            total_runs, is_wicket, wicket_type, dismissed_batter, label
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          matchId,
          match.currentEdition,
          currentInningsNum,
          overNum,
          ballInOverAfter,
          legalBallNumAfter,
          delivery.isLegal ? 1 : 0,
          preInningsState.nextStriker,
          preInningsState.nextNonStriker,
          preInningsState.nextBowler,
          delivery.runsOffBat,
          delivery.extras,
          delivery.extraType || null,
          totalRuns,
          delivery.isWicket ? 1 : 0,
          delivery.isWicket ? delivery.wicketType || 'caught' : null,
          delivery.isWicket ? preInningsState.nextStriker : null,
          delivery.label
        );

      const seq = Number(info.lastInsertRowid);
      const insertedRow = db.prepare('SELECT * FROM balls WHERE seq = ?').get(seq);
      const ball = formatBallRow(insertedRow);

      // Recompute post-ball scorecard
      const updatedBalls = [...editionBalls, ball];
      const postInningsState = computeInningsState(match, updatedBalls, currentInningsNum);
      const overCompleted = delivery.isLegal && ballInOverAfter === 6;
      const inningsCompleted = postInningsState.completed;

      let matchStatus = 'live';
      let target = match.target;
      let winner = null;
      let resultText = null;
      let inningsEnded = false;

      if (inningsCompleted && currentInningsNum === 1) {
        matchStatus = 'innings_break';
        target = postInningsState.runs + 1;
        inningsEnded = true;
        db.prepare(
          `UPDATE matches
           SET status = 'innings_break', target = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).run(target, matchId);
      } else if (inningsCompleted && currentInningsNum === 2) {
        matchStatus = 'completed';
        inningsEnded = true;
        const inn1 = computeInningsState(match, updatedBalls, 1);
        const inn2 = postInningsState;
        if (inn2.runs >= inn1.runs + 1) {
          winner = inn2.battingTeam;
          resultText = `${inn2.battingTeam} won by ${10 - inn2.wickets} wicket${10 - inn2.wickets === 1 ? '' : 's'}`;
        } else if (inn1.runs > inn2.runs) {
          winner = inn1.battingTeam;
          resultText = `${inn1.battingTeam} won by ${inn1.runs - inn2.runs} run${inn1.runs - inn2.runs === 1 ? '' : 's'}`;
        } else {
          winner = 'Tie';
          resultText = 'Match tied!';
        }
        db.prepare(
          `UPDATE matches
           SET status = 'completed', winner = ?, result_text = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).run(winner, resultText, matchId);
      } else {
        db.prepare(`UPDATE matches SET updated_at = datetime('now') WHERE id = ?`).run(matchId);
      }

      const freshMatch = parseMatchRow(db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId));
      const scorecard = computeScorecard(freshMatch, updatedBalls);
      const nextOpenOver = getNextOpenOver(db, db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId));

      return {
        ball,
        freshMatch,
        scorecard,
        postInningsState,
        overNum,
        currentInningsNum,
        isFirstBallOfOver,
        overCompleted,
        inningsEnded,
        nextOpenOver,
      };
    });

    const {
      ball,
      freshMatch,
      scorecard,
      postInningsState,
      overNum,
      currentInningsNum,
      isFirstBallOfOver,
      overCompleted,
      inningsEnded,
      nextOpenOver,
    } = txResult;

    // 5. Broadcast ball IMMEDIATELY (never waits on AI!)
    await pubsub.emitEvent(matchId, {
      type: 'ball',
      ...ball,
      scorecard,
      nextOpenOver,
    });

    // Notify lock status when an over begins
    if (isFirstBallOfOver) {
      await pubsub.emitEvent(matchId, {
        type: 'prediction_update',
        action: 'locked',
        innings: currentInningsNum,
        over: overNum,
        nextOpenOver,
      });
    }

    // Score predictions when an over completes (or innings ends mid-over)
    if (overCompleted || inningsEnded) {
      const overSummary = postInningsState.oversSummary.find((o) => o.over === overNum);
      const overRuns = overSummary ? overSummary.runs : 0;
      const scored = scoreOverPredictions(
        db,
        matchId,
        freshMatch.currentEdition,
        currentInningsNum,
        overNum,
        overRuns
      );
      const leaderboard = getLeaderboard(db, matchId);
      await pubsub.emitEvent(matchId, {
        type: 'prediction_update',
        action: 'scored',
        innings: currentInningsNum,
        over: overNum,
        actualRuns: overRuns,
        actualBucket: scored.actualBucket,
        scoredCount: scored.scoredCount,
        nextOpenOver,
      });
      await pubsub.emitEvent(matchId, {
        type: 'leaderboard',
        leaderboard,
      });
    }

    // 6. Async AI commentary (fire-and-forget — never blocks the live ball!)
    generateBallCommentary(ball, {
      runs: scorecard.runs,
      wickets: scorecard.wickets,
      battingShort: scorecard.battingShort,
      bowlingShort: scorecard.bowlingShort,
    })
      .then(async ({ commentary, provider }) => {
        db.prepare(`UPDATE balls SET commentary = ?, commentary_provider = ? WHERE seq = ?`).run(
          commentary,
          provider,
          ball.seq
        );
        await pubsub.emitEvent(matchId, {
          type: 'commentary',
          seq: ball.seq,
          innings: ball.innings,
          over: ball.over,
          ballInOver: ball.ballInOver,
          commentary,
          provider,
        });
      })
      .catch((err) => console.error('[ai-commentary] error:', err.message));

    // G2: Async AI innings summary with 3 highlights when innings ends
    if (inningsEnded) {
      generateInningsSummary(freshMatch, postInningsState)
        .then(async ({ summary, highlights, provider }) => {
          db.prepare(
            `INSERT OR REPLACE INTO innings_summaries (
              match_id, edition, innings, batting_team, runs, wickets, overs,
              summary, highlights_json, provider
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            matchId,
            freshMatch.currentEdition,
            currentInningsNum,
            postInningsState.battingTeam,
            postInningsState.runs,
            postInningsState.wickets,
            postInningsState.overs,
            summary,
            JSON.stringify(highlights),
            provider
          );
          await pubsub.emitEvent(matchId, {
            type: 'innings_summary',
            summary: {
              matchId,
              edition: freshMatch.currentEdition,
              innings: currentInningsNum,
              battingTeam: postInningsState.battingTeam,
              runs: postInningsState.runs,
              wickets: postInningsState.wickets,
              overs: postInningsState.overs,
              summary,
              highlights,
              provider,
            },
          });
        })
        .catch((err) => console.error('[ai-summary] error:', err.message));
    }

    return { ball, scorecard };
  }

  /**
   * Reset a match to a new edition while keeping ball `seq` strictly monotonic forever!
   */
  async function resetMatch(matchId) {
    const matchRow = db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId);
    if (!matchRow) {
      const err = new Error(`Match "${matchId}" not found`);
      err.status = 404;
      throw err;
    }

    const nextEdition = matchRow.current_edition + 1;
    db.prepare(
      `UPDATE matches
       SET current_edition = ?, current_innings = 1, status = 'live',
           target = NULL, winner = NULL, result_text = NULL, updated_at = datetime('now')
       WHERE id = ?`
    ).run(nextEdition, matchId);

    const freshMatch = parseMatchRow(db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId));
    const scorecard = computeScorecard(freshMatch, []);
    const nextOpenOver = { innings: 1, over: 1 };

    await pubsub.emitEvent(matchId, {
      type: 'match_reset',
      matchId,
      edition: nextEdition,
      scorecard,
      nextOpenOver,
    });

    return { match: freshMatch, scorecard };
  }

  /**
   * Always-live demo match loop (at least 1 ball every 3s, looping forever).
   */
  function startDemoSimulator(matchId = 'demo', intervalMs = config.simIntervalMs) {
    if (demoTimers.has(matchId)) return;

    // Seed initial opening over if demo match is brand new so first screen load feels alive
    const existingCount = db
      .prepare('SELECT COUNT(*) AS cnt FROM balls WHERE match_id = ?')
      .get(matchId)?.cnt;
    if (existingCount === 0) {
      const seedSeq = ['4', '1', '0', '6', '2', 'W', '1', '4'];
      (async () => {
        for (const outcome of seedSeq) {
          await recordDelivery(matchId, { outcome });
        }
      })().catch((err) => console.error('[simulator-seed] error:', err.message));
    }

    let pauseTicksRemaining = 0;

    const timer = setInterval(async () => {
      if (paused) return;
      try {
        const matchRow = db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId);
        if (!matchRow) return;

        // Brief dramatic pause during innings break (2 ticks = ~5s) and after result (3 ticks = ~7.5s)
        if (matchRow.status === 'innings_break') {
          if (pauseTicksRemaining <= 0) {
            pauseTicksRemaining = 2;
            return;
          }
          pauseTicksRemaining -= 1;
          if (pauseTicksRemaining > 0) return;
        } else if (matchRow.status === 'completed') {
          if (pauseTicksRemaining <= 0) {
            pauseTicksRemaining = 3;
            return;
          }
          pauseTicksRemaining -= 1;
          if (pauseTicksRemaining > 0) return;
          await resetMatch(matchId);
          return;
        }

        await recordDelivery(matchId);
      } catch (err) {
        console.error(`[simulator:${matchId}] tick error:`, err.message);
      }
    }, Math.min(intervalMs, 2900));

    timer.unref?.();
    demoTimers.set(matchId, timer);
  }

  function stopAll() {
    for (const timer of demoTimers.values()) clearInterval(timer);
    demoTimers.clear();
  }

  return {
    recordDelivery,
    resetMatch,
    startDemoSimulator,
    stopAll,
    setPaused: (v) => {
      paused = Boolean(v);
    },
    isPaused: () => paused,
  };
}
