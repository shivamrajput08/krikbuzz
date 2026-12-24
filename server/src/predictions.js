import { withTransaction } from './db.js';

export const BUCKETS = ['0-5', '6-10', '11+'];

export function isValidBucket(bucket) {
  return BUCKETS.includes(bucket);
}

export function getBucketForRuns(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export function calculatePredictionPoints(predictedBucket, actualRuns) {
  const actualBucket = getBucketForRuns(actualRuns);
  const predIdx = BUCKETS.indexOf(predictedBucket);
  const actualIdx = BUCKETS.indexOf(actualBucket);
  if (predIdx === -1 || actualIdx === -1) {
    return { actualBucket, points: 0, outcome: 'miss' };
  }
  const diff = Math.abs(predIdx - actualIdx);
  if (diff === 0) return { actualBucket, points: 10, outcome: 'exact' };
  if (diff === 1) return { actualBucket, points: 3, outcome: 'adjacent' };
  return { actualBucket, points: 0, outcome: 'miss' };
}

export function getOverLockState(db, matchRow, innings, overNum) {
  if (!Number.isInteger(innings) || (innings !== 1 && innings !== 2)) {
    return { locked: true, reason: 'Innings must be 1 or 2' };
  }
  if (!Number.isInteger(overNum) || overNum < 1 || overNum > matchRow.total_overs) {
    return { locked: true, reason: `Over must be between 1 and ${matchRow.total_overs}` };
  }
  if (matchRow.status === 'completed') {
    return { locked: true, reason: 'Match is completed' };
  }
  if (matchRow.status === 'innings_break' && innings === 1) {
    return { locked: true, reason: 'Innings 1 has already ended' };
  }
  if (innings < matchRow.current_innings) {
    return { locked: true, reason: `Innings ${innings} has already ended` };
  }

  const startedBall = db
    .prepare(
      `SELECT seq FROM balls
       WHERE match_id = ? AND edition = ? AND innings = ? AND over_num = ?
       LIMIT 1`
    )
    .get(matchRow.id, matchRow.current_edition, innings, overNum);

  if (startedBall) {
    return { locked: true, reason: `Over ${overNum} of innings ${innings} has already started` };
  }

  return { locked: false, reason: null };
}

export function getNextOpenOver(db, matchRow) {
  if (matchRow.status === 'completed') return null;

  const innings = matchRow.status === 'innings_break' ? 2 : matchRow.current_innings;
  for (let over = 1; over <= matchRow.total_overs; over += 1) {
    const state = getOverLockState(db, matchRow, innings, over);
    if (!state.locked) {
      return { innings, over };
    }
  }
  if (innings === 1) {
    return { innings: 2, over: 1 };
  }
  return null;
}

export function placePrediction(db, { matchRow, userId, innings, over, bucket }) {
  if (!isValidBucket(bucket)) {
    const err = new Error('Bucket must be one of: 0-5, 6-10, 11+');
    err.status = 400;
    throw err;
  }
  const inningsNum = Number(innings);
  const overNum = Number(over);
  if (!Number.isInteger(inningsNum) || !Number.isInteger(overNum)) {
    const err = new Error('innings and over must be integers');
    err.status = 400;
    throw err;
  }

  const lockState = getOverLockState(db, matchRow, inningsNum, overNum);
  if (lockState.locked) {
    const err = new Error(lockState.reason);
    err.status = 409;
    err.code = 'OVER_LOCKED';
    throw err;
  }

  try {
    const info = db
      .prepare(
        `INSERT INTO predictions (match_id, edition, user_id, innings, over_num, bucket)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(matchRow.id, matchRow.current_edition, userId, inningsNum, overNum, bucket);

    return {
      id: Number(info.lastInsertRowid),
      matchId: matchRow.id,
      edition: matchRow.current_edition,
      userId,
      innings: inningsNum,
      over: overNum,
      bucket,
      scored: false,
      points: null,
      actualRuns: null,
      actualBucket: null,
    };
  } catch (err) {
    if (String(err.message || '').includes('UNIQUE constraint')) {
      const conflict = new Error(`You already predicted innings ${inningsNum}, over ${overNum}`);
      conflict.status = 409;
      conflict.code = 'DUPLICATE_PREDICTION';
      throw conflict;
    }
    throw err;
  }
}

export function scoreOverPredictions(db, matchId, edition, innings, overNum, actualRuns) {
  return withTransaction(db, () => {
    const pending = db
      .prepare(
        `SELECT id, user_id, bucket FROM predictions
         WHERE match_id = ? AND edition = ? AND innings = ? AND over_num = ? AND scored = 0`
      )
      .all(matchId, edition, innings, overNum);

    if (pending.length === 0) return { scoredCount: 0, actualBucket: getBucketForRuns(actualRuns) };

    const updateStmt = db.prepare(
      `UPDATE predictions
       SET actual_runs = ?, actual_bucket = ?, points = ?, scored = 1
       WHERE id = ?`
    );

    const actualBucket = getBucketForRuns(actualRuns);
    for (const pred of pending) {
      const { points } = calculatePredictionPoints(pred.bucket, actualRuns);
      updateStmt.run(actualRuns, actualBucket, points, pred.id);
    }

    return { scoredCount: pending.length, actualBucket };
  });
}

export function getLeaderboard(db, matchId, limit = 50) {
  const rows = db
    .prepare(
      `SELECT
         u.id AS user_id,
         u.name AS name,
         u.role AS role,
         COALESCE(SUM(CASE WHEN p.scored = 1 THEN p.points ELSE 0 END), 0) AS points,
         COUNT(p.id) AS total_predictions,
         SUM(CASE WHEN p.scored = 1 THEN 1 ELSE 0 END) AS scored_predictions,
         SUM(CASE WHEN p.scored = 1 AND p.points = 10 THEN 1 ELSE 0 END) AS exact_hits,
         SUM(CASE WHEN p.scored = 1 AND p.points = 3 THEN 1 ELSE 0 END) AS adjacent_hits
       FROM predictions p
       JOIN users u ON u.id = p.user_id
       WHERE p.match_id = ?
       GROUP BY u.id
       ORDER BY points DESC, exact_hits DESC, adjacent_hits DESC, u.name ASC
       LIMIT ?`
    )
    .all(matchId, limit);

  return rows.map((row, idx) => ({
    rank: idx + 1,
    userId: row.user_id,
    name: row.name,
    points: Number(row.points),
    totalPredictions: Number(row.total_predictions),
    scoredPredictions: Number(row.scored_predictions),
    exactHits: Number(row.exact_hits),
    adjacentHits: Number(row.adjacent_hits),
    accuracy:
      row.scored_predictions > 0
        ? Math.round((Number(row.exact_hits) / Number(row.scored_predictions)) * 100)
        : 0,
  }));
}

export function getUserPredictions(db, matchId, userId, edition = null) {
  const rows =
    edition != null
      ? db
          .prepare(
            `SELECT * FROM predictions
             WHERE match_id = ? AND user_id = ? AND edition = ?
             ORDER BY innings DESC, over_num DESC, id DESC`
          )
          .all(matchId, userId, edition)
      : db
          .prepare(
            `SELECT * FROM predictions
             WHERE match_id = ? AND user_id = ?
             ORDER BY edition DESC, innings DESC, over_num DESC, id DESC`
          )
          .all(matchId, userId);

  return rows.map((r) => ({
    id: r.id,
    matchId: r.match_id,
    edition: r.edition,
    innings: r.innings,
    over: r.over_num,
    bucket: r.bucket,
    actualRuns: r.actual_runs,
    actualBucket: r.actual_bucket,
    points: r.points,
    scored: Boolean(r.scored),
    createdAt: r.created_at,
  }));
}

export function getPredictionCounts(db, matchId, edition, innings, overNum) {
  const rows = db
    .prepare(
      `SELECT bucket, COUNT(*) AS count
       FROM predictions
       WHERE match_id = ? AND edition = ? AND innings = ? AND over_num = ?
       GROUP BY bucket`
    )
    .all(matchId, edition, innings, overNum);

  const counts = { '0-5': 0, '6-10': 0, '11+': 0, total: 0 };
  for (const r of rows) {
    counts[r.bucket] = Number(r.count);
    counts.total += Number(r.count);
  }
  return counts;
}
