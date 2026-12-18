// Live FanDuel scoring from ESPN's public game summaries.
// Rules come from rules.json (written from config.FANTASY_SCORING_RULES['fanduel'] by publish_site.py).
// Works in the browser (window.Scoring) and in Node (module.exports) for testing.
(function (root) {
  const TEAM_FIX = { WSH: 'WAS', LA: 'LAR', JAC: 'JAX', OAK: 'LV', SD: 'LAC', STL: 'LAR' };
  const SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv', 'v']);

  function team(abbr) {
    const a = String(abbr || '').toUpperCase();
    return TEAM_FIX[a] || a;
  }

  // same idea as dfs.normalise_name: 'D.J. Moore Jr.' -> 'dj moore'
  function normName(name) {
    if (!name) return '';
    const s = String(name).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[.'`’]/g, '').replace(/[^a-z ]/g, ' ');
    return s.split(/\s+/).filter(p => p && !SUFFIXES.has(p)).join(' ');
  }
  const lastName = n => normName(n).split(' ').slice(-1)[0] || '';

  function num(v) {
    const x = parseFloat(String(v).replace(/,/g, ''));
    return Number.isFinite(x) ? x : 0;
  }

  // ESPN category rows -> {'passing.passingYards': 250, 'passing.completions': 20, ...}
  function athleteStats(category, row) {
    const out = {};
    (category.keys || []).forEach((key, i) => {
      const val = (row.stats || [])[i];
      if (key.includes('/') || key.includes('-')) {      // 'completions/passingAttempts' -> '20/30'
        const ks = key.split(/[\/-]/), vs = String(val ?? '').split(/[\/-]/);
        ks.forEach((k, j) => { out[`${category.name}.${k}`] = num(vs[j]); });
      } else {
        out[`${category.name}.${key}`] = num(val);
      }
    });
    return out;
  }

  // scoring play type -> what it means for the team that scored
  const DEF_TD = /(interception|fumble) return touchdown|defensive|fumble recovery.*touchdown/i;
  const ST_TD = /(kickoff|punt|missed field goal|blocked (punt|field goal|fg)).*(return )?touchdown|blocked.*touchdown/i;

  // One game summary -> players, teams, field goals, status
  function parseGame(summary) {
    const comp = summary.header?.competitions?.[0] || {};
    const state = comp.status?.type?.state || 'pre';             // pre / in / post
    const detail = comp.status?.type?.shortDetail || comp.status?.type?.detail || '';
    const teams = {};
    (comp.competitors || []).forEach(c => {
      teams[team(c.team?.abbreviation)] = { score: num(c.score), homeAway: c.homeAway };
    });
    const abbrs = Object.keys(teams);
    abbrs.forEach(t => { teams[t].opp = abbrs.find(o => o !== t); });

    const players = [];                       // {name, team, stats}
    (summary.boxscore?.players || []).forEach(side => {
      const t = team(side.team?.abbreviation);
      const byId = {};
      (side.statistics || []).forEach(cat => {
        (cat.athletes || []).forEach(row => {
          const id = row.athlete?.id || row.athlete?.displayName;
          byId[id] = byId[id] || { name: row.athlete?.displayName || '', team: t, stats: {} };
          Object.assign(byId[id].stats, athleteStats(cat, row));
        });
      });
      players.push(...Object.values(byId));
    });

    // field goals by distance, defensive / return TDs and safeties, from scoring plays
    const fgs = [];                           // {kicker, team, yards}
    const tds = {};                           // team -> {dst_td, st_td, safeties, pts_from_def_tds}
    abbrs.forEach(t => { tds[t] = { dst_td: 0, st_td: 0, def_safeties: 0, conceded_non_def: 0 }; });
    let prev = { home: 0, away: 0 };
    (summary.scoringPlays || []).forEach(p => {
      const t = team(p.team?.abbreviation);
      const typ = `${p.type?.text || ''} ${p.text || ''}`;
      const home = num(p.homeScore), away = num(p.awayScore);
      const pts = teams[t]?.homeAway === 'home' ? home - prev.home : away - prev.away;
      prev = { home, away };
      const fg = /^(.+?)\s+(\d+)\s*Yd\s+Field Goal/i.exec(p.text || '');
      if (fg && /field goal/i.test(p.type?.text || 'field goal')) {
        fgs.push({ kicker: fg[1], team: t, yards: num(fg[2]) });
      }
      if (!tds[t]) return;
      if (/safety/i.test(p.type?.text || '')) tds[t].def_safeties += 1;
      else if (DEF_TD.test(p.type?.text || '')) tds[t].dst_td += 1;
      else if (ST_TD.test(p.type?.text || '')) tds[t].st_td += 1;
      // points this team scored that don't count against the other defence
      if (/safety/i.test(p.type?.text || '') || DEF_TD.test(p.type?.text || '')) {
        tds[t].conceded_non_def += Math.max(pts, 0);
      }
    });

    return { id: summary.header?.id, state, detail, teams, players, fgs, tds };
  }

  function bonus(value, rule) { return rule && value >= rule[0] ? rule[1] : 0; }

  function offencePoints(s, R) {
    const o = R.gamePlayerStatsOffense;
    const g = k => s[k] || 0;
    return g('passing.passingYards') * o.passing_yards
      + g('passing.passingTouchdowns') * o.passing_tds
      + g('passing.interceptions') * o.passing_interceptions
      + g('rushing.rushingYards') * o.rushing_yards
      + g('rushing.rushingTouchdowns') * o.rushing_tds
      + g('receiving.receptions') * o.receptions
      + g('receiving.receivingYards') * o.receiving_yards
      + g('receiving.receivingTouchdowns') * o.receiving_tds
      + g('fumbles.fumblesLost') * o.rushing_fumbles_lost
      + bonus(g('passing.passingYards'), o.passing_yards_bonus)
      + bonus(g('rushing.rushingYards'), o.rushing_yards_bonus)
      + bonus(g('receiving.receivingYards'), o.receiving_yards_bonus);
  }

  function fgPoints(yards, K) {
    if (yards >= 60) return K.fg_made_60_;
    if (yards >= 50) return K.fg_made_50_59;
    if (yards >= 40) return K.fg_made_40_49;
    if (yards >= 30) return K.fg_made_30_39;
    if (yards >= 20) return K.fg_made_20_29;
    return K.fg_made_0_19;
  }

  function kickerPoints(player, game, R) {
    const K = R.gamePlayerStatsKicking;
    const mine = game.fgs.filter(f => f.team === player.team &&
      (normName(f.kicker) === normName(player.name) || lastName(f.kicker) === lastName(player.name)));
    let pts = mine.reduce((a, f) => a + fgPoints(f.yards, K), 0);
    const made = player.stats['kicking.fieldGoalsMade'] || 0;
    if (made > mine.length) pts += (made - mine.length) * K.fg_made_30_39;   // distance unknown
    return pts + (player.stats['kicking.extraPointsMade'] || 0) * K.pat_made;
  }

  function pointsAllowedScore(pa, tiers) {
    for (const [band, pts] of Object.entries(tiers)) {
      const [lo, hi] = band.includes('-') ? band.split('-').map(Number) : [Number(band), Number(band)];
      if (pa >= lo && pa <= hi) return pts;
    }
    return 0;
  }

  function dstPoints(t, game, R) {
    const D = R.gameTeamStatsDefense;
    const opp = game.teams[t]?.opp;
    const oppRows = game.players.filter(p => p.team === opp);
    const sum = k => oppRows.reduce((a, p) => a + (p.stats[k] || 0), 0);
    const sacks = sum('passing.sacks');
    const ints = sum('passing.interceptions');
    const fumRec = sum('fumbles.fumblesLost');
    const td = game.tds[t] || {};
    const oppNonDef = game.tds[opp]?.conceded_non_def || 0;
    const pa = Math.max((game.teams[opp]?.score || 0) - oppNonDef, 0);
    const parts = {
      sacks, ints, fumRec, dst_td: td.dst_td || 0, st_td: td.st_td || 0,
      safeties: td.def_safeties || 0, points_allowed: pa,
    };
    const pts = sacks * D.def_sacks + ints * D.def_interceptions + fumRec * D.fumble_recovery_opp
      + parts.dst_td * D.dst_td + parts.st_td * D.st_td + parts.safeties * D.def_safeties
      + pointsAllowedScore(pa, D.dst_points_allowed);
    return { pts, parts };
  }

  // Points for every lineup player from a list of parsed games.
  // player: {name, pos, team}. Returns {pts, state, detail, line} (state 'pre' if game not found)
  function scorePlayer(player, games, R) {
    const t = team(player.team);
    const game = games.find(g => g.teams[t]);
    if (!game) return { pts: 0, state: 'pre', detail: '', line: '' };
    const base = { state: game.state, detail: game.detail };
    if (game.state === 'pre') return { ...base, pts: 0, line: '' };
    if (player.pos === 'DST' || player.pos === 'D') {
      const d = dstPoints(t, game, R);
      const p = d.parts;
      return { ...base, pts: d.pts,
        line: `PA ${p.points_allowed}, ${p.sacks} sk, ${p.ints} int, ${p.fumRec} fr` +
              (p.dst_td + p.st_td ? `, ${p.dst_td + p.st_td} td` : '') };
    }
    const key = normName(player.name);
    const rows = game.players.filter(p => p.team === t);
    let row = rows.find(p => normName(p.name) === key);
    if (!row) {                                                // nickname / initials: unique last name
      const same = rows.filter(p => lastName(p.name) === lastName(player.name));
      if (same.length === 1) row = same[0];
    }
    if (!row) return { ...base, pts: 0, line: 'no stats yet' };
    if (player.pos === 'K') return { ...base, pts: kickerPoints(row, game, R), line: '' };
    const s = row.stats, bits = [];
    if (s['passing.passingYards']) bits.push(`${s['passing.passingYards']} pass yd`);
    if (s['rushing.rushingYards']) bits.push(`${s['rushing.rushingYards']} rush yd`);
    if (s['receiving.receptions']) bits.push(`${s['receiving.receptions']}-${s['receiving.receivingYards'] || 0} rec`);
    const td = (s['passing.passingTouchdowns'] || 0) + (s['rushing.rushingTouchdowns'] || 0) + (s['receiving.receivingTouchdowns'] || 0);
    if (td) bits.push(`${td} td`);
    return { ...base, pts: offencePoints(s, R), line: bits.join(', ') };
  }

  const api = { team, normName, parseGame, scorePlayer, offencePoints, dstPoints, kickerPoints, pointsAllowedScore };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Scoring = api;
})(this);
