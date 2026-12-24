export const DEMO_TEAM1 = {
  name: 'Mumbai Strikers',
  short: 'MUM',
  players: [
    'Arjun Verma',
    'Kabir Gill',
    'Dev Sharma',
    'Rohan Iyer',
    'Vikram Nair',
    'Sameer Khan',
    'Aditya Rao',
    'Pranav Joshi',
    'Nikhil Das',
    'Tarun Patel',
    'Yash Kulkarni',
  ],
};

export const DEMO_TEAM2 = {
  name: 'Bengaluru Royals',
  short: 'BLR',
  players: [
    'Karthik Menon',
    'Siddharth Bose',
    'Manav Deshmukh',
    'Varun Shetty',
    'Harish Reddy',
    'Akash Choudhary',
    'Deepanshu Sinha',
    'Raghav Kapoor',
    'Kunal Bhatia',
    'Mohan Kumar',
    'Vivek Pillai',
  ],
};

export const CLASSIC_TEAM1 = {
  name: 'Chennai Chargers',
  short: 'CHE',
  players: [
    'Rituraj Sengupta',
    'Dinesh Krishnan',
    'Ashwin Murthy',
    'Surya Subramanian',
    'Rajesh Gopal',
    'Venkat Sundaram',
    'Shankar Balan',
    'Sandeep Raju',
    'Pramod Mani',
    'Gaurav Pillai',
    'Naveen Karthik',
  ],
};

export const CLASSIC_TEAM2 = {
  name: 'Kolkata Knights',
  short: 'KOL',
  players: [
    'Shubham Banerjee',
    'Rinku Chatterjee',
    'Sourav Mukherjee',
    'Anirban Ghosh',
    'Dipak Mondal',
    'Tushar Roy',
    'Suman Dutta',
    'Arnab Sen',
    'Koushik Pal',
    'Abhishek Dey',
    'Pradip Saha',
  ],
};

export function seedMatches(db) {
  const upsert = db.prepare(`
    INSERT OR IGNORE INTO matches (
      id, title, format, total_overs,
      team1_name, team1_short, team1_players,
      team2_name, team2_short, team2_players,
      venue, status, is_demo, current_edition, current_innings
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1)
  `);

  upsert.run(
    'demo',
    'Mumbai Strikers vs Bengaluru Royals',
    'T5',
    5,
    DEMO_TEAM1.name,
    DEMO_TEAM1.short,
    JSON.stringify(DEMO_TEAM1.players),
    DEMO_TEAM2.name,
    DEMO_TEAM2.short,
    JSON.stringify(DEMO_TEAM2.players),
    'Wankhede Stadium, Mumbai',
    'live',
    1
  );

  upsert.run(
    'classic-01',
    'Chennai Chargers vs Kolkata Knights',
    'T5',
    5,
    CLASSIC_TEAM1.name,
    CLASSIC_TEAM1.short,
    JSON.stringify(CLASSIC_TEAM1.players),
    CLASSIC_TEAM2.name,
    CLASSIC_TEAM2.short,
    JSON.stringify(CLASSIC_TEAM2.players),
    'M. A. Chidambaram Stadium, Chennai',
    'live',
    0
  );
}

export function formatOvers(legalBalls) {
  const completed = Math.floor(legalBalls / 6);
  const rem = legalBalls % 6;
  return `${completed}.${rem}`;
}

export function calculateRunRate(runs, legalBalls) {
  if (!legalBalls || legalBalls <= 0) return 0;
  return Number(((runs / legalBalls) * 6).toFixed(2));
}

export function parseMatchRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    format: row.format,
    totalOvers: row.total_overs,
    team1: {
      name: row.team1_name,
      short: row.team1_short,
      players: JSON.parse(row.team1_players),
    },
    team2: {
      name: row.team2_name,
      short: row.team2_short,
      players: JSON.parse(row.team2_players),
    },
    venue: row.venue,
    status: row.status,
    isDemo: Boolean(row.is_demo),
    currentEdition: row.current_edition,
    currentInnings: row.current_innings,
    target: row.target,
    winner: row.winner,
    resultText: row.result_text,
    updatedAt: row.updated_at,
  };
}

export function formatBallRow(row) {
  return {
    seq: row.seq,
    matchId: row.match_id,
    edition: row.edition,
    innings: row.innings,
    over: row.over_num,
    ballInOver: row.ball_in_over,
    legalBallNum: row.legal_ball_num,
    isLegal: Boolean(row.is_legal),
    batter: row.batter,
    nonStriker: row.non_striker,
    bowler: row.bowler,
    runsOffBat: row.runs_off_bat,
    extras: row.extras,
    extraType: row.extra_type || null,
    totalRuns: row.total_runs,
    isWicket: Boolean(row.is_wicket),
    wicketType: row.wicket_type || null,
    dismissedBatter: row.dismissed_batter || null,
    label: row.label,
    commentary: row.commentary || null,
    commentaryProvider: row.commentary_provider || null,
    createdAt: row.created_at,
    // Convenience over notation (1-based display: e.g. 0.1 -> over 1 ball 1)
    overLabel: `${row.over_num - 1}.${row.ball_in_over}`,
  };
}

/**
 * Pure domain computation: computes complete innings & match scorecard from ordered balls.
 */
export function computeInningsState(match, balls, inningsNum) {
  const battingTeam = inningsNum === 1 ? match.team1 : match.team2;
  const bowlingTeam = inningsNum === 1 ? match.team2 : match.team1;
  const inningsBalls = balls.filter((b) => b.innings === inningsNum);

  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  let extrasTotal = 0;
  const extrasBreakdown = { wides: 0, noBalls: 0, byes: 0, legByes: 0 };

  const battersMap = new Map();
  const bowlersMap = new Map();
  const fallOfWickets = [];
  const overSummariesMap = new Map();

  function getBatter(name) {
    if (!battersMap.has(name)) {
      battersMap.set(name, {
        name,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        isOut: false,
        dismissal: null,
        strikeRate: 0,
      });
    }
    return battersMap.get(name);
  }

  function getBowler(name) {
    if (!bowlersMap.has(name)) {
      bowlersMap.set(name, {
        name,
        legalBalls: 0,
        overs: '0.0',
        runs: 0,
        wickets: 0,
        wides: 0,
        noBalls: 0,
        dots: 0,
        economy: 0,
      });
    }
    return bowlersMap.get(name);
  }

  // Track striker, non-striker, next batter index for upcoming ball projection
  let striker = battingTeam.players[0];
  let nonStriker = battingTeam.players[1];
  let nextBatterIdx = 2;

  for (const ball of inningsBalls) {
    runs += ball.totalRuns;
    extrasTotal += ball.extras;
    if (ball.isLegal) legalBalls += 1;

    if (ball.extraType === 'WD') extrasBreakdown.wides += ball.extras;
    if (ball.extraType === 'NB') extrasBreakdown.noBalls += ball.extras;
    if (ball.extraType === 'B') extrasBreakdown.byes += ball.extras;
    if (ball.extraType === 'LB') extrasBreakdown.legByes += ball.extras;

    // Batter stats
    const bat = getBatter(ball.batter);
    getBatter(ball.nonStriker);
    if (ball.extraType !== 'WD') {
      bat.balls += 1;
    }
    bat.runs += ball.runsOffBat;
    if (ball.runsOffBat === 4) bat.fours += 1;
    if (ball.runsOffBat === 6) bat.sixes += 1;

    // Bowler stats (byes/leg-byes don't count against bowler)
    const bowl = getBowler(ball.bowler);
    if (ball.isLegal) bowl.legalBalls += 1;
    if (ball.extraType === 'B' || ball.extraType === 'LB') {
      // no bowler runs charged
    } else {
      bowl.runs += ball.totalRuns;
    }
    if (ball.extraType === 'WD') bowl.wides += 1;
    if (ball.extraType === 'NB') bowl.noBalls += 1;
    if (ball.isLegal && ball.totalRuns === 0 && !ball.isWicket) bowl.dots += 1;

    // Wicket handling
    if (ball.isWicket) {
      wickets += 1;
      const outName = ball.dismissedBatter || ball.batter;
      const outBat = getBatter(outName);
      outBat.isOut = true;
      outBat.dismissal = `${ball.wicketType || 'caught'} b ${ball.bowler}`;
      if (ball.wicketType !== 'run out') {
        bowl.wickets += 1;
      }
      fallOfWickets.push({
        wicket: wickets,
        runs,
        overs: formatOvers(legalBalls),
        batter: outName,
        bowler: ball.bowler,
        wicketType: ball.wicketType || 'caught',
      });
    }

    // Over summary tracking
    if (!overSummariesMap.has(ball.over)) {
      overSummariesMap.set(ball.over, {
        over: ball.over,
        runs: 0,
        wickets: 0,
        legalBalls: 0,
        balls: [],
        completed: false,
      });
    }
    const ov = overSummariesMap.get(ball.over);
    ov.runs += ball.totalRuns;
    if (ball.isWicket) ov.wickets += 1;
    if (ball.isLegal) ov.legalBalls += 1;
    ov.balls.push(ball.label);
    if (ov.legalBalls === 6) ov.completed = true;

    // Update striker/non-striker state after this ball
    striker = ball.batter;
    nonStriker = ball.nonStriker;
    if (ball.isWicket) {
      const incoming = battingTeam.players[nextBatterIdx];
      nextBatterIdx += 1;
      if (incoming) {
        if (ball.dismissedBatter === nonStriker) {
          nonStriker = incoming;
        } else {
          striker = incoming;
        }
      }
    }
    // Rotate strike on odd runs off bat (or odd byes/leg-byes)
    const runSwap = ball.extraType === 'B' || ball.extraType === 'LB' ? ball.extras : ball.runsOffBat;
    if (runSwap % 2 === 1) {
      [striker, nonStriker] = [nonStriker, striker];
    }
    // Rotate strike at end of over
    if (ball.isLegal && ball.ballInOver === 6) {
      [striker, nonStriker] = [nonStriker, striker];
    }
  }

  // Finalize derived metrics
  const batters = Array.from(battersMap.values()).map((b) => ({
    ...b,
    strikeRate: b.balls > 0 ? Number(((b.runs / b.balls) * 100).toFixed(1)) : 0,
  }));
  const bowlers = Array.from(bowlersMap.values()).map((bw) => ({
    ...bw,
    overs: formatOvers(bw.legalBalls),
    economy: calculateRunRate(bw.runs, bw.legalBalls),
  }));

  const currentOverCompleted = Math.floor(legalBalls / 6);
  const currentBallInOver = legalBalls % 6;
  const activeOverNum = currentOverCompleted + 1;
  const totalBallsLimit = match.totalOvers * 6;
  const remainingBalls = Math.max(0, totalBallsLimit - legalBalls);

  const bowlersPool = bowlingTeam.players.slice(6); // Last 5 players bowl
  const bowlerIdx = currentOverCompleted % bowlersPool.length;
  const nextBowler = bowlersPool[bowlerIdx] || bowlingTeam.players[bowlingTeam.players.length - 1];

  const oversSummary = Array.from(overSummariesMap.values()).sort((a, b) => a.over - b.over);
  const currentOverSummary = overSummariesMap.get(activeOverNum) || {
    over: activeOverNum,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    balls: [],
    completed: false,
  };

  // Ensure current batters appear even before first ball
  if (inningsBalls.length === 0) {
    getBatter(striker);
    getBatter(nonStriker);
  }

  const completed =
    legalBalls >= totalBallsLimit ||
    wickets >= 10 ||
    (inningsNum === 2 && match.target != null && runs >= match.target);

  return {
    innings: inningsNum,
    battingTeam: battingTeam.name,
    battingShort: battingTeam.short,
    bowlingTeam: bowlingTeam.name,
    bowlingShort: bowlingTeam.short,
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    totalOvers: match.totalOvers,
    remainingBalls,
    runRate: calculateRunRate(runs, legalBalls),
    extras: extrasTotal,
    extrasBreakdown,
    batters,
    bowlers,
    fallOfWickets,
    oversSummary,
    currentOver: activeOverNum,
    currentBallInOver,
    currentOverBalls: currentOverSummary.balls,
    currentOverRuns: currentOverSummary.runs,
    nextStriker: striker,
    nextNonStriker: nonStriker,
    nextBowler,
    completed,
    ballCount: inningsBalls.length,
    boundaries: {
      fours: batters.reduce((s, b) => s + b.fours, 0),
      sixes: batters.reduce((s, b) => s + b.sixes, 0),
    },
    lastBall: inningsBalls.length > 0 ? inningsBalls[inningsBalls.length - 1] : null,
  };
}

export function computeScorecard(match, balls) {
  const innings1 = computeInningsState(match, balls, 1);
  const innings2 = computeInningsState(match, balls, 2);
  const activeInnings = match.currentInnings === 2 ? innings2 : innings1;

  const target = match.currentInnings === 2 || innings1.completed ? innings1.runs + 1 : null;
  let requiredRunRate = null;
  let runsNeeded = null;
  if (target != null && match.currentInnings === 2) {
    runsNeeded = Math.max(0, target - innings2.runs);
    if (innings2.remainingBalls > 0 && runsNeeded > 0) {
      requiredRunRate = calculateRunRate(runsNeeded, innings2.remainingBalls);
    }
  }

  return {
    matchId: match.id,
    edition: match.currentEdition,
    status: match.status,
    currentInnings: match.currentInnings,
    totalOvers: match.totalOvers,
    target,
    runsNeeded,
    requiredRunRate,
    winner: match.winner,
    resultText: match.resultText,
    runs: activeInnings.runs,
    wickets: activeInnings.wickets,
    overs: activeInnings.overs,
    legalBalls: activeInnings.legalBalls,
    runRate: activeInnings.runRate,
    battingTeam: activeInnings.battingTeam,
    battingShort: activeInnings.battingShort,
    bowlingTeam: activeInnings.bowlingTeam,
    bowlingShort: activeInnings.bowlingShort,
    currentOver: activeInnings.currentOver,
    currentBallInOver: activeInnings.currentBallInOver,
    currentOverBalls: activeInnings.currentOverBalls,
    striker: activeInnings.batters.find((b) => b.name === activeInnings.nextStriker) || null,
    nonStriker: activeInnings.batters.find((b) => b.name === activeInnings.nextNonStriker) || null,
    bowler: activeInnings.bowlers.find((b) => b.name === activeInnings.nextBowler) || {
      name: activeInnings.nextBowler,
      overs: '0.0',
      runs: 0,
      wickets: 0,
      economy: 0,
    },
    innings1,
    innings2,
    lastSeq: balls.length > 0 ? balls[balls.length - 1].seq : 0,
  };
}

export const OUTCOME_PRESETS = {
  '0': { runsOffBat: 0, extras: 0, extraType: null, isLegal: true, isWicket: false, label: '0' },
  '1': { runsOffBat: 1, extras: 0, extraType: null, isLegal: true, isWicket: false, label: '1' },
  '2': { runsOffBat: 2, extras: 0, extraType: null, isLegal: true, isWicket: false, label: '2' },
  '3': { runsOffBat: 3, extras: 0, extraType: null, isLegal: true, isWicket: false, label: '3' },
  '4': { runsOffBat: 4, extras: 0, extraType: null, isLegal: true, isWicket: false, label: '4' },
  '6': { runsOffBat: 6, extras: 0, extraType: null, isLegal: true, isWicket: false, label: '6' },
  WD: { runsOffBat: 0, extras: 1, extraType: 'WD', isLegal: false, isWicket: false, label: 'WD' },
  NB: { runsOffBat: 1, extras: 1, extraType: 'NB', isLegal: false, isWicket: false, label: 'NB+1' },
  LB: { runsOffBat: 0, extras: 1, extraType: 'LB', isLegal: true, isWicket: false, label: '1lb' },
  W: { runsOffBat: 0, extras: 0, extraType: null, isLegal: true, isWicket: true, label: 'W' },
};

const WICKET_TYPES = ['caught', 'bowled', 'lbw', 'caught behind', 'run out', 'stumped'];

export function pickRandomDelivery(inningsState, isChaseUrgent = false) {
  // Exciting realistic T20/T5 scoring weights
  const r = Math.random();
  let code = '0';
  if (isChaseUrgent) {
    if (r < 0.16) code = '0';
    else if (r < 0.36) code = '1';
    else if (r < 0.46) code = '2';
    else if (r < 0.66) code = '4';
    else if (r < 0.84) code = '6';
    else if (r < 0.92) code = 'W';
    else if (r < 0.96) code = 'WD';
    else code = 'NB';
  } else {
    if (r < 0.24) code = '0';
    else if (r < 0.52) code = '1';
    else if (r < 0.63) code = '2';
    else if (r < 0.65) code = '3';
    else if (r < 0.79) code = '4';
    else if (r < 0.89) code = '6';
    else if (r < 0.95) code = 'W';
    else if (r < 0.975) code = 'WD';
    else if (r < 0.99) code = 'NB';
    else code = 'LB';
  }

  // Prevent impossible 11th wicket or keep drama high
  if (code === 'W' && inningsState.wickets >= 9 && Math.random() < 0.5) code = '1';

  const preset = { ...OUTCOME_PRESETS[code] };
  if (preset.isWicket) {
    preset.wicketType = WICKET_TYPES[Math.floor(Math.random() * WICKET_TYPES.length)];
  }
  return preset;
}
