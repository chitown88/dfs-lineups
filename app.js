// Weekly DFS lineups page: downloads + live scoring from ESPN.
{
  const ESPN = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl';
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = x => (Math.round(x * 10) / 10).toFixed(1);

  let rules = null, weeks = [], week = null, lineups = [], view = 'L', scope = 'S', open = new Set();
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
    $('week').innerHTML = weeks.map(w =>
      `<option value="${esc(w.id)}">${w.season} week ${w.week} · ${esc(w.source)} ${esc(w.slate)}</option>`).join('');
    const fromHash = weeks.find(w => '#' + w.id === location.hash);
    await loadWeek((fromHash || weeks[0])?.id);
  }

  async function loadWeek(id) {
    week = weeks.find(w => w.id === id);
    if (!week) { showError('No weeks published yet.'); return; }
    $('week').value = id;
    if (location.hash !== '#' + id) history.replaceState(null, '', '#' + id);
    $('title').innerHTML = `Week ${week.week} <span>${esc(week.source)} ${esc(week.slate)}</span>`;
    const nSub = week.submitted ?? week.lineups;
    $('meta').textContent = nSub < week.lineups
      ? `${nSub} submitted of ${week.lineups} built · ${week.generated}`
      : `${week.lineups} lineups · built ${week.generated}`;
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
          return { id: ev.id, state: 'pre', detail: ev.status?.type?.shortDetail || '', teams, players: [], fgs: [], tds: {} };
        }
        const g = Scoring.parseGame(await getJSON(`${ESPN}/summary?event=${ev.id}`));
        if (g.state === 'post') finished[ev.id] = g;
        return g;
      }));
      games = parsed;
      showError('');
      $('sUpd').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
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
    return `<thead><tr><th>#</th><th>Lineup</th><th class="n">Live</th><th class="n">Proj</th><th class="n">Ceiling</th><th class="n">In play</th><th class="n">To play</th></tr></thead><tbody>` +
      rows.map((r, i) => {
        const names = r.players.map(p => p.pos === 'DST' ? p.team + ' D' : surname(p.name)).join(', ');
        const detail = open.has(r.n) ? `<tr class="detail"><td colspan="7"><div class="pl">${
          [...r.players].sort((a, b) => SLOT_ORDER.indexOf(a.slot) - SLOT_ORDER.indexOf(b.slot)).map(playerLine).join('')}</div></td></tr>` : '';
        const mark = scope === 'A' && r.submitted;
        return `<tr class="lu${mark ? ' sub' : ''}" data-n="${r.n}" tabindex="0" aria-expanded="${open.has(r.n)}"><td>${i + 1}</td>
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
    const order = ['QB', 'RB', 'WR', 'TE', 'K', 'DST'];
    const list = Object.values(by).sort((a, b) => order.indexOf(a.pos) - order.indexOf(b.pos) || b.count - a.count);
    return `<thead><tr><th>Pos</th><th>Player</th><th class="n">In lineups</th><th class="n">Salary</th><th class="n">Proj</th><th class="n">Live</th></tr></thead><tbody>` +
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
  $('board').addEventListener('click', e => { const tr = e.target.closest('tr.lu'); if (tr) toggle(tr); });
  $('board').addEventListener('keydown', e => {
    const tr = e.target.closest('tr.lu');
    if (tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggle(tr); }
  });
  $('week').addEventListener('change', e => loadWeek(e.target.value));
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
