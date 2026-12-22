// Weekly DFS lineups page: downloads + live scoring from ESPN.
{
  const ESPN = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl';
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = x => (Math.round(x * 10) / 10).toFixed(1);
  const PLAYOFF_NAMES = { 19: 'Wild Card', 20: 'Divisional', 21: 'Conference', 22: 'Super Bowl' };
  const weekLabel = w => PLAYOFF_NAMES[w] || `Week ${w}`;

  // times in the viewer's own time zone, 12-hour: '2:05pm'
  const clock = d => d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', hour12: true })
    .replace(/\s*([ap])\.?\s*m\.?/i, (_, a) => a.toLowerCase() + 'm');
  const day = d => d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  const zone = d => (new Intl.DateTimeFormat(undefined, { timeZoneName: 'short' })
    .formatToParts(d).find(p => p.type === 'timeZoneName') || {}).value || '';
  const when = d => `${day(d)}, ${clock(d)} ${zone(d)}`.trim();

  let rules = null, weeks = [], week = null, lineups = [], view = 'L', scope = 'S', open = new Set();
  // column sorting per table: key + direction (1 = ascending, -1 = descending)
  const sort = { L: { key: 'rank', dir: 1 }, P: { key: 'pos', dir: 1 } };
  const TEXT_KEYS = new Set(['rank', 'n', 'name', 'pos', 'team']);
  const POS_ORDER = ['QB', 'RB', 'WR', 'TE', 'K', 'DST'];

  // header cell with a sort button
  function th(label, key, numeric = true) {
    const s = sort[view], on = s.key === key;
    const arrow = on ? (s.dir === 1 ? ' ▲' : ' ▼') : '';
    const aria = on ? (s.dir === 1 ? 'ascending' : 'descending') : 'none';
    return `<th class="${numeric ? 'n' : ''}" aria-sort="${aria}"><button class="sort" data-sort="${key}">${label}${arrow}</button></th>`;
  }

  function sortRows(rows, getters) {
    const { key, dir } = sort[view];
    const get = getters[key];
    if (!get) return rows;
    return [...rows].sort((a, b) => {
      const x = get(a), y = get(b);
      if (x == null && y == null) return 0;
      if (x == null) return 1;                       // blanks last either way
      if (y == null) return -1;
      return (typeof x === 'string' ? x.localeCompare(y) : x - y) * dir;
    });
  }
  let games = [], finished = {}, timer = null;

  async function getJSON(url) {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error(`${r.status} for ${url}`);
    return r.json();
  }

  function showError(msg) { const e = $('err'); e.textContent = msg; e.style.display = msg ? 'block' : 'none'; }

  async function start() {
    try {
      [rules, weeks] = await Promise.all([getJSON('rules.json'), getJSON('weeks.json').then(d => d.weeks)]);
    } catch (e) { showError(`Couldn't load the site data: ${e.message}`); return; }
    // first dropdown: seasons, newest first (weeks.json is already newest first)
    const seasons = [...new Set(weeks.map(w => w.season))];
    $('season').innerHTML = seasons.map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join('');
    const fromHash = weeks.find(w => '#' + w.id === location.hash);
    await loadWeek((fromHash || weeks[0])?.id);
  }

  async function loadWeek(id) {
    week = weeks.find(w => w.id === id);
    if (!week) { showError('No weeks published yet.'); return; }
    // season -> its weeks -> that week's platform + slate entries
    $('season').value = String(week.season);
    const inSeason = weeks.filter(w => w.season === week.season);
    const wks = [...new Set(inSeason.map(w => w.week))];
    $('week').innerHTML = wks.map(k => `<option value="${esc(k)}">${esc(weekLabel(k))}</option>`).join('');
    $('week').value = String(week.week);
    $('slate').innerHTML = inSeason.filter(w => w.week === week.week)
      .map(w => `<option value="${esc(w.id)}">${esc(w.source)} ${esc(w.slate)}</option>`).join('');
    $('slate').value = id;
    if (location.hash !== '#' + id) history.replaceState(null, '', '#' + id);
    $('title').innerHTML = `${esc(weekLabel(week.week))} <span>${esc(week.source)} ${esc(week.slate)}</span>`;
    const nSub = week.submitted ?? week.lineups;
    const built = week.generated_utc ? when(new Date(week.generated_utc)) : week.generated;
    $('meta').textContent = nSub < week.lineups
      ? `${nSub} submitted of ${week.lineups} built · ${built}`
      : `${week.lineups} lineups · built ${built}`;
    $('files').innerHTML = week.files.map(f =>
      `<a class="btn" href="weeks/${encodeURIComponent(week.id)}/${encodeURIComponent(f.file)}" download>${esc(f.label)}</a>`).join('');
    lineups = (await getJSON(`weeks/${encodeURIComponent(id)}/lineups.json`)).lineups
      .map(l => ({ ...l, submitted: l.submitted ?? true }));
    const hasExtra = lineups.some(l => !l.submitted);
    $('scopeS').parentElement.style.display = hasExtra ? '' : 'none';
    if (!hasExtra) setScope('S', false);
    games = []; finished = {}; open = new Set();
    render();
    refresh();
  }

  // ---- ESPN --------------------------------------------------------------
  async function refresh() {
    clearTimeout(timer);
    if (!week) return;
    $('status').textContent = 'Updating…';
    const slateTeams = new Set(lineups.flatMap(l => l.players.map(p => Scoring.team(p.team))));
    try {
      const e = week.espn;
      const sb = await getJSON(`${ESPN}/scoreboard?seasontype=${e.seasontype}&week=${e.week}&dates=${e.season}`);
      const events = (sb.events || []).filter(ev =>
        (ev.competitions?.[0]?.competitors || []).some(c => slateTeams.has(Scoring.team(c.team?.abbreviation))));
      const parsed = await Promise.all(events.map(async ev => {
        if (finished[ev.id]) return finished[ev.id];
        const state = ev.status?.type?.state;
        if (state === 'pre') {
          const teams = {};
          (ev.competitions?.[0]?.competitors || []).forEach(c => { teams[Scoring.team(c.team?.abbreviation)] = { score: 0 }; });
          const kick = ev.date ? new Date(ev.date) : null;           // kickoff in the viewer's time zone
          const detail = kick && !isNaN(kick) ? `${kick.toLocaleDateString(undefined, { weekday: 'short' })} ${clock(kick)}`
                                             : (ev.status?.type?.shortDetail || '');
          return { id: ev.id, state: 'pre', detail, teams, players: [], fgs: [], tds: {} };
        }
        const g = Scoring.parseGame(await getJSON(`${ESPN}/summary?event=${ev.id}`));
        if (g.state === 'post') finished[ev.id] = g;
        return g;
      }));
      games = parsed;
      showError('');
      $('sUpd').textContent = clock(new Date());
    } catch (err) {
      showError(`Couldn't reach ESPN for live scores (${err.message}). Downloads still work; try Refresh in a minute.`);
    }
    render();
    const live = games.some(g => g.state === 'in');
    const toPlay = games.some(g => g.state === 'pre');
    $('status').textContent = live ? 'Games live: updating every minute' : toPlay ? 'Waiting for kickoff: checking every 5 minutes' : 'All games final';
    if (live || toPlay) timer = setTimeout(refresh, live ? 60000 : 300000);
  }

  // ---- scoring + render ----------------------------------------------------
  function scored() {
    const cache = {};
    const score = p => (cache[p.id] ??= Scoring.scorePlayer(p, games, rules));
    return lineups.filter(l => scope === 'A' || l.submitted).map(l => {
      const ps = l.players.map(p => ({ ...p, live: score(p) }));
      return { ...l, players: ps,
        live: ps.reduce((a, p) => a + p.live.pts, 0),
        inPlay: ps.filter(p => p.live.state === 'in').length,
        toPlay: ps.filter(p => p.live.state === 'pre').length };
    }).sort((a, b) => b.live - a.live || (b.ceiling ?? b.proj) - (a.ceiling ?? a.proj));
  }

  function render() {
    const rows = scored();
    const counts = { in: 0, post: 0, pre: 0 };
    games.forEach(g => counts[g.state] = (counts[g.state] || 0) + 1);
    $('sGames').textContent = games.length ? `${counts.in} / ${counts.post} / ${counts.pre}` : '–';
    $('sBest').textContent = rows.length ? fmt(rows[0].live) : '–';
    $('sAvg').textContent = rows.length ? fmt(rows.reduce((a, r) => a + r.live, 0) / rows.length) : '–';
    $('board').innerHTML = view === 'L' ? lineupTable(rows) : playerTable(rows);
  }

  const SLOT_ORDER = ['QB', 'RB', 'WR', 'TE', 'FLEX', 'DEF'];
  const surname = name => {
    const parts = String(name).split(' ');
    while (parts.length > 1 && /^(jr|sr|ii|iii|iv|v)\.?$/i.test(parts[parts.length - 1])) parts.pop();
    return parts[parts.length - 1];
  };
  function playerLine(p) {
    const st = p.live.state;
    return `<span class="slot">${esc(p.slot)}</span>
      <span><span class="dot ${st}"></span>${esc(p.name)} <span class="ln">${esc(p.team)}${p.live.line ? ' · ' + esc(p.live.line) : ''}${st !== 'post' && p.live.detail ? ' · ' + esc(p.live.detail) : ''}</span></span>
      <span class="ln">proj ${p.proj != null ? fmt(p.proj) : '–'}</span>
      <span class="pts">${fmt(p.live.pts)}</span>`;
  }

  function lineupTable(rows) {
    const ranked = rows.map((r, i) => ({ ...r, rank: i + 1 }));
    const sorted = sortRows(ranked, {
      rank: r => r.rank, n: r => r.n, live: r => r.live, proj: r => r.proj,
      ceiling: r => r.ceiling, inPlay: r => r.inPlay, toPlay: r => r.toPlay,
    });
    return `<thead><tr>${th('#', 'rank', false)}${th('Lineup', 'n', false)}${th('Live', 'live')}${th('Proj', 'proj')}` +
      `${th('Ceiling', 'ceiling')}${th('In play', 'inPlay')}${th('To play', 'toPlay')}</tr></thead><tbody>` +
      sorted.map(r => {
        const names = r.players.map(p => p.pos === 'DST' ? p.team + ' D' : surname(p.name)).join(', ');
        const detail = open.has(r.n) ? `<tr class="detail"><td colspan="7"><div class="pl">${
          [...r.players].sort((a, b) => SLOT_ORDER.indexOf(a.slot) - SLOT_ORDER.indexOf(b.slot)).map(playerLine).join('')}</div></td></tr>` : '';
        const mark = scope === 'A' && r.submitted;
        return `<tr class="lu${mark ? ' sub' : ''}" data-n="${r.n}" tabindex="0" aria-expanded="${open.has(r.n)}"><td>${r.rank}</td>
          <td>Lineup ${r.n}${mark ? '<span class="badge">Submitted</span>' : ''} <span class="left">· ${esc(names)}</span></td>
          <td class="n pts">${fmt(r.live)}</td><td class="n">${fmt(r.proj)}</td>
          <td class="n">${r.ceiling != null ? fmt(r.ceiling) : '–'}</td><td class="n${r.inPlay ? ' pts' : ' left'}">${r.inPlay}</td><td class="n left">${r.toPlay}</td></tr>${detail}`;
      }).join('') + '</tbody>';
  }

  function playerTable(rows) {
    const by = {};
    rows.forEach(r => r.players.forEach(p => {
      by[p.id] ??= { ...p, count: 0 };
      by[p.id].count += 1;
    }));
    const base = Object.values(by).sort((a, b) => POS_ORDER.indexOf(a.pos) - POS_ORDER.indexOf(b.pos) || b.count - a.count);
    const list = sortRows(base.map((p, i) => ({ ...p, posRank: i })), {
      pos: p => p.posRank, name: p => p.name, count: p => p.count, salary: p => p.salary,
      proj: p => p.proj, live: p => p.live.pts,
    });
    return `<thead><tr>${th('Pos', 'pos', false)}${th('Player', 'name', false)}${th('In lineups', 'count')}` +
      `${th('Salary', 'salary')}${th('Proj', 'proj')}${th('Live', 'live')}</tr></thead><tbody>` +
      list.map(p => `<tr><td>${esc(p.pos)}</td>
        <td><span class="dot ${p.live.state}"></span>${esc(p.name)} <span class="left">${esc(p.team)}${p.live.line ? ' · ' + esc(p.live.line) : ''}</span></td>
        <td class="n">${p.count} <span class="left">(${Math.round(100 * p.count / rows.length)}%)</span></td>
        <td class="n">${p.salary != null ? '$' + p.salary.toLocaleString() : '–'}</td>
        <td class="n">${p.proj != null ? fmt(p.proj) : '–'}</td><td class="n pts">${fmt(p.live.pts)}</td></tr>`).join('') + '</tbody>';
  }

  // ---- events --------------------------------------------------------------
  function toggle(tr) {
    const n = Number(tr.dataset.n);
    open.has(n) ? open.delete(n) : open.add(n);
    render();
  }
  $('board').addEventListener('click', e => {
    const btn = e.target.closest('button.sort');
    if (btn) {
      const key = btn.dataset.sort, s = sort[view];
      if (s.key === key) s.dir = -s.dir;
      else { s.key = key; s.dir = TEXT_KEYS.has(key) ? 1 : -1; }   // numbers start high-to-low
      render();
      document.querySelector(`button.sort[data-sort="${key}"]`)?.focus();
      return;
    }
    const tr = e.target.closest('tr.lu');
    if (tr) toggle(tr);
  });
  $('board').addEventListener('keydown', e => {
    const tr = e.target.closest('tr.lu');
    if (tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggle(tr); }
  });
  $('season').addEventListener('change', e => {
    const first = weeks.find(w => String(w.season) === e.target.value);   // latest week, newest slate
    if (first) loadWeek(first.id);
  });
  $('week').addEventListener('change', e => {
    const first = weeks.find(w => w.season === week.season && String(w.week) === e.target.value);
    if (first) loadWeek(first.id);
  });
  $('slate').addEventListener('change', e => loadWeek(e.target.value));
  $('refresh').addEventListener('click', refresh);
  for (const [id, v] of [['tabL', 'L'], ['tabP', 'P']]) {
    $(id).addEventListener('click', () => {
      view = v;
      $('tabL').setAttribute('aria-selected', v === 'L');
      $('tabP').setAttribute('aria-selected', v === 'P');
      render();
    });
  }
  function setScope(v, redraw = true) {
    scope = v;
    $('scopeS').setAttribute('aria-selected', v === 'S');
    $('scopeA').setAttribute('aria-selected', v === 'A');
    if (redraw) render();
  }
  $('scopeS').addEventListener('click', () => setScope('S'));
  $('scopeA').addEventListener('click', () => setScope('A'));
  addEventListener('hashchange', () => { const id = location.hash.slice(1); if (id && id !== week?.id) loadWeek(id); });

  start();
}
