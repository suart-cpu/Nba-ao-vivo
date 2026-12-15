'use strict';

/* NBA Ao Vivo — front-end.
 * Atualiza sozinho a cada 3 segundos na tela de jogos de hoje e no detalhe
 * de um jogo ao vivo/pré-jogo, sem precisar clicar em nada. */

const $ = (sel) => document.querySelector(sel);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

const state = {
  tab: 'games',
  dayOffset: 0,
  games: [],
  standings: null,
  leaders: null,
  injuries: null,
  news: null,
  gameId: null,
  gameDetail: null,
  gameTab: 'details',
  teamFilter: 'both', // away | both | home
  detailed: false,
  sortKey: 'pts',
  playsFilter: 'all', // all | scoring
  expandedPlayer: null,
  timer: null,
};

async function api(path) {
  const res = await fetch(path, { headers: { Accept: 'application/json' } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Erro ao buscar os dados.');
  return data;
}

function markUpdated(iso) {
  const el = $('#updatedAt');
  if (!iso) return;
  const time = new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  el.textContent = `atualizado às ${time} · a cada 3s`;
}

function dateForOffset(offset) {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d;
}
function yyyymmdd(d) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
}
function formatDateTime(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleString('pt-BR', {
    day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
  });
}
function formatTime(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

const STATUS_PT = { Out: 'Fora', Doubtful: 'Dúvida', Questionable: 'Dúvida', Probable: 'Provável', 'Day-To-Day': 'Dia a dia' };
function statusBadge(status) {
  const label = STATUS_PT[status] || status || '—';
  const cls = /out/i.test(status) ? 'out' : /probable/i.test(status) ? 'ok' : 'doubt';
  return `<span class="badge ${cls}">${esc(label)}</span>`;
}

function gameStatusText(game) {
  const s = game.status;
  if (s.state === 'in') {
    const period = s.period > 4 ? `Prorrogação ${s.period - 4}` : `${s.period}º quarto`;
    return `<span class="live">● AO VIVO · ${esc(period)} · ${esc(s.clock)}</span>`;
  }
  if (s.state === 'post') return 'Encerrado';
  return `Hoje às ${formatTime(game.date)}`;
}

/* ---------------- Jogos ---------------- */
async function loadGames() {
  const date = dateForOffset(state.dayOffset);
  const title = state.dayOffset === 0 ? 'Hoje'
    : state.dayOffset === -1 ? 'Ontem'
    : state.dayOffset === 1 ? 'Amanhã'
    : date.toLocaleDateString('pt-BR', { weekday: 'long' });
  $('#dateTitle').textContent = title;
  $('#dateSubtitle').textContent = date.toLocaleDateString('pt-BR', {
    weekday: 'long', day: '2-digit', month: 'long',
  });
  document.querySelectorAll('.day-shortcuts button').forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.offset) === state.dayOffset);
  });

  try {
    const data = await api(`/api/games?date=${yyyymmdd(date)}`);
    state.games = data.games;
    markUpdated(data.updatedAt);
    renderGames();
  } catch (err) {
    $('#gamesList').innerHTML = `<p class="empty error">${esc(err.message)}</p>`;
  }
}

function teamRow(team, game) {
  const finished = game.status.state === 'post';
  const loser = finished && !team.winner;
  return `
    <div class="team-row ${loser ? 'loser' : ''}">
      <img src="${esc(team.logo)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'" />
      <div class="team-name">${esc(team.name)}<small>${esc(team.record)}</small></div>
      <div class="team-score">${game.status.state === 'pre' ? '' : esc(team.score)}</div>
    </div>`;
}

function renderGames() {
  const box = $('#gamesList');
  if (!state.games.length) {
    box.innerHTML = '<p class="empty">Nenhum jogo da NBA nesse dia.</p>';
    return;
  }
  box.innerHTML = state.games.map((game) => `
    <button class="game-card" data-game-id="${esc(game.id)}">
      <div class="game-meta">
        <span>${gameStatusText(game)}</span>
        <span>${esc(game.broadcasts.join(' · '))}</span>
      </div>
      ${teamRow(game.away, game)}
      ${teamRow(game.home, game)}
      ${game.venue ? `<div class="muted small" style="margin-top:8px">${esc(game.venue)}</div>` : ''}
    </button>`).join('');
  box.querySelectorAll('[data-game-id]').forEach((card) => {
    card.addEventListener('click', () => openGame(card.dataset.gameId));
  });
}

/* ---------------- Tabela ---------------- */
async function loadStandings() {
  if (state.standings) return renderStandings();
  try {
    const data = await api('/api/standings');
    state.standings = data.conferences;
    markUpdated(data.updatedAt);
    renderStandings();
  } catch (err) {
    $('#standingsBox').innerHTML = `<p class="empty error">${esc(err.message)}</p>`;
  }
}

function renderStandings() {
  const names = { 'Eastern Conference': 'Conferência Leste', 'Western Conference': 'Conferência Oeste' };
  $('#standingsBox').innerHTML = (state.standings || []).map((conf) => `
    <div class="card">
      <h2>${esc(names[conf.name] || conf.name)}</h2>
      <div class="table-wrap"><table>
        <thead><tr><th># Time</th><th>V</th><th>D</th><th>%</th><th>GB</th><th>Casa</th><th>Fora</th><th>Últ. 10</th><th>Seq.</th></tr></thead>
        <tbody>
          ${conf.entries.map((e, i) => `
            <tr>
              <td><span class="standing-team">${i + 1}. <img src="${esc(e.logo)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'" /> ${esc(e.team)}</span></td>
              <td>${esc(e.wins)}</td><td>${esc(e.losses)}</td><td>${esc(e.winPercent)}</td>
              <td>${esc(e.gamesBehind)}</td><td>${esc(e.home)}</td><td>${esc(e.road)}</td>
              <td>${esc(e.lastTen)}</td><td>${esc(e.streak)}</td>
            </tr>`).join('')}
        </tbody>
      </table></div>
    </div>`).join('') || '<p class="empty">Tabela indisponível agora.</p>';
}

/* ---------------- Líderes ---------------- */
const LEADER_LABELS = {
  pointsPerGame: 'Pontos por jogo', reboundsPerGame: 'Rebotes por jogo',
  assistsPerGame: 'Assistências por jogo', stealsPerGame: 'Roubos por jogo',
  blocksPerGame: 'Tocos por jogo', points: 'Pontos', rebounds: 'Rebotes',
  assists: 'Assistências', steals: 'Roubos', blocks: 'Tocos',
};
async function loadLeaders() {
  if (state.leaders) return renderLeaders();
  try {
    const data = await api('/api/leaders');
    state.leaders = data.categories;
    markUpdated(data.updatedAt);
    renderLeaders();
  } catch (err) {
    $('#leadersBox').innerHTML = `<p class="empty error">${esc(err.message)}</p>`;
  }
}

function renderLeaders() {
  const wanted = ['pointsPerGame', 'reboundsPerGame', 'assistsPerGame', 'stealsPerGame', 'blocksPerGame'];
  const cats = (state.leaders || []).filter((c) => wanted.includes(c.name));
  const list = cats.length ? cats : (state.leaders || []).slice(0, 5);
  $('#leadersBox').innerHTML = list.map((cat) => `
    <div class="card">
      <h2>Líderes · ${esc(LEADER_LABELS[cat.name] || cat.label)}</h2>
      ${cat.leaders.map((l, i) => `
        <div class="leader-row">
          <img class="avatar" src="${esc(l.headshot)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'" />
          <div><strong>${i + 1}. ${esc(l.name)}</strong><div class="muted small">${esc(l.team)}</div></div>
          <strong>${esc(l.value)}</strong>
        </div>`).join('')}
    </div>`).join('') || '<p class="empty">Líderes indisponíveis agora.</p>';
}

/* ---------------- Desfalques ---------------- */
async function loadInjuries() {
  if (state.injuries) return renderInjuries();
  try {
    const data = await api('/api/injuries');
    state.injuries = data.teams;
    markUpdated(data.updatedAt);
    renderInjuries();
  } catch (err) {
    $('#injuriesBox').innerHTML = `<p class="empty error">${esc(err.message)}</p>`;
  }
}

function renderInjuries() {
  const query = ($('#injurySearch').value || '').toLowerCase();
  const teams = (state.injuries || [])
    .map((t) => ({
      ...t,
      players: t.players.filter((p) =>
        !query || p.name.toLowerCase().includes(query) || t.team.toLowerCase().includes(query)),
    }))
    .filter((t) => t.players.length);
  const totalOut = teams.flatMap((t) => t.players).filter((p) => /out/i.test(p.status)).length;
  const totalDoubt = teams.flatMap((t) => t.players).length - totalOut;
  $('#injuriesBox').innerHTML = `
    <p class="muted" style="margin:0 2px 12px">${totalOut} fora · ${totalDoubt} em dúvida ou provável</p>
    ${teams.map((t) => `
      <div class="card">
        <h3><span class="standing-team"><img src="${esc(t.logo)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'" /> ${esc(t.team)}</span></h3>
        ${t.players.map((p) => `
          <div class="injury-row">
            <img class="avatar" src="${esc(p.headshot)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'" />
            <div>
              <strong>${esc(p.name)}</strong> <span class="muted small">${esc(p.position)}</span>
              <div class="muted small">${esc(p.detail)}${p.returnDate ? ` · retorno previsto: ${esc(formatDateTime(p.returnDate))}` : ''}</div>
            </div>
            ${statusBadge(p.status)}
          </div>`).join('')}
      </div>`).join('') || '<p class="empty">Nenhum desfalque encontrado.</p>'}`;
}

/* ---------------- Notícias ---------------- */
async function loadNews() {
  if (state.news) return renderNews();
  try {
    const data = await api('/api/news');
    state.news = data.articles;
    markUpdated(data.updatedAt);
    renderNews();
  } catch (err) {
    $('#newsBox').innerHTML = `<p class="empty error">${esc(err.message)}</p>`;
  }
}

function renderNews() {
  $('#newsBox').innerHTML = (state.news || []).map((a) => `
    <a class="news-card" href="${esc(a.link || '#')}" target="_blank" rel="noopener noreferrer">
      <img src="${esc(a.image)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'" />
      <div>
        <h3>${esc(a.headline)}</h3>
        <p>${esc(a.description)}</p>
        <time>${esc(formatDateTime(a.published))}</time>
      </div>
    </a>`).join('') || '<p class="empty">Nenhuma notícia agora.</p>';
}

/* ---------------- Detalhe do jogo ---------------- */
async function openGame(id) {
  state.gameId = id;
  state.gameTab = 'details';
  state.teamFilter = 'both';
  state.expandedPlayer = null;
  showView('game');
  $('#gameDetail').innerHTML = '<p class="empty">Buscando o jogo…</p>';
  await loadGameDetail();
  startPolling();
}

async function loadGameDetail() {
  if (!state.gameId) return;
  try {
    const data = await api(`/api/game/${state.gameId}`);
    state.gameDetail = data;
    markUpdated(data.updatedAt);
    renderGameDetail();
  } catch (err) {
    if (!state.gameDetail) {
      $('#gameDetail').innerHTML = `<p class="empty error">${esc(err.message)}</p>`;
    }
  }
}

function ratingBadge(rating) {
  if (rating == null) return '<span class="rating none">-</span>';
  const cls = rating >= 8 ? 'high' : rating >= 7 ? 'good' : rating >= 6.5 ? 'mid' : rating >= 6 ? 'low' : 'bad';
  return `<span class="rating ${cls}">${rating.toFixed(1).replace('.', ',')}</span>`;
}

const POSITION_PT = { PG: 'Armador', SG: 'Ala-armador', SF: 'Ala', PF: 'Ala-pivô', C: 'Pivô', G: 'Armador', F: 'Ala' };

function renderGameDetail() {
  const d = state.gameDetail;
  if (!d) return;
  const g = d.game;
  const live = g.status.state === 'in';
  const tabs = [
    ['details', 'Detalhes'],
    ['score', 'Tabela de pontuação'],
    ['stats', 'Estatísticas'],
    ['plays', 'Lance a lance'],
  ];
  $('#gameDetail').innerHTML = `
    <div class="scoreboard">
      <div class="scoreboard-teams">
        <div class="scoreboard-team">
          <img src="${esc(g.away.logo)}" alt="" onerror="this.style.visibility='hidden'" />
          <strong>${esc(g.away.name)}</strong><small>${esc(g.away.record)}</small>
        </div>
        <div>
          <div class="big-score">${g.status.state === 'pre' ? 'x' : `${esc(g.away.score)} - ${esc(g.home.score)}`}</div>
          <div class="score-status ${live ? 'live' : ''}">${gameStatusText(g)}</div>
        </div>
        <div class="scoreboard-team">
          <img src="${esc(g.home.logo)}" alt="" onerror="this.style.visibility='hidden'" />
          <strong>${esc(g.home.name)}</strong><small>${esc(g.home.record)}</small>
        </div>
      </div>
      ${g.venue || g.broadcasts.length ? `<div class="muted small" style="margin-top:10px">${esc([g.venue, g.broadcasts.join(' · ')].filter(Boolean).join(' · '))}</div>` : ''}
    </div>
    <nav class="game-tabs">
      ${tabs.map(([key, label]) => `<button data-game-tab="${key}" class="${state.gameTab === key ? 'active' : ''}">${label}</button>`).join('')}
    </nav>
    <div id="gameTabContent">${renderGameTab()}</div>`;

  document.querySelectorAll('[data-game-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.gameTab = btn.dataset.gameTab;
      renderGameDetail();
    });
  });
  bindGameTabEvents();
}

function renderGameTab() {
  switch (state.gameTab) {
    case 'score': return renderScoreTable();
    case 'stats': return renderGameStats();
    case 'plays': return renderPlays();
    default: return renderGameDetails();
  }
}

function linescoreTable(g) {
  const periods = Math.max(g.away.linescores.length, g.home.linescores.length);
  if (!periods) return '';
  const head = Array.from({ length: periods }, (_, i) => `<th>${i < 4 ? `${i + 1}º` : `Pror.${i - 3}`}</th>`).join('');
  const row = (team) => `<tr><td><span class="standing-team"><img src="${esc(team.logo)}" alt="" onerror="this.style.visibility='hidden'" /> ${esc(team.abbr)}</span></td>
    ${Array.from({ length: periods }, (_, i) => `<td>${esc(team.linescores[i] ?? '-')}</td>`).join('')}
    <td><strong>${esc(team.score)}</strong></td></tr>`;
  return `<div class="card"><h3>Parciais</h3><div class="table-wrap"><table>
    <thead><tr><th>Time</th>${head}<th>Total</th></tr></thead>
    <tbody>${row(g.away)}${row(g.home)}</tbody></table></div></div>`;
}

function miniGames(title, games, teamName) {
  if (!games?.length) return '';
  return `<div class="card"><h3>${esc(title)}</h3>
    ${games.map((m) => `
      <div class="mini-game">
        <span><span class="${m.won ? 'win' : 'loss'}">${m.won ? 'V' : 'D'}</span>
          ${m.home ? 'vs' : '@'} ${esc(m.opponent)}
          <span class="muted small">${esc(formatDateTime(m.date))}</span></span>
        <strong>${esc(m.scoreFor)} - ${esc(m.scoreAgainst)}</strong>
      </div>`).join('')}
  </div>`;
}

function renderGameDetails() {
  const d = state.gameDetail;
  const g = d.game;
  const injuries = (d.injuries || []).filter((t) => t.players.length);
  const starters = (d.boxscore || []).map((group) => ({
    team: group.team,
    players: group.athletes.filter((a) => a.starter),
  })).filter((x) => x.players.length);

  return `
    ${linescoreTable(g)}
    ${starters.length ? `<div class="card"><h3>Titulares</h3>
      ${starters.map((s) => `<p style="margin:6px 0"><strong>${esc(s.team.abbr)}:</strong>
        ${s.players.map((p) => esc(p.shortName || p.name)).join(', ')}</p>`).join('')}
    </div>` : ''}
    <div class="card"><h3>Quem joga e quem não joga</h3>
      ${injuries.length ? injuries.map((t) => `
        <p style="margin:10px 0 4px"><strong>${esc(t.team)}</strong></p>
        ${t.players.map((p) => `
          <div class="injury-row">
            <img class="avatar" src="${esc(p.headshot)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'" />
            <div><strong>${esc(p.name)}</strong>
              <div class="muted small">${esc(p.detail)}${p.returnDate ? ` · retorno previsto: ${esc(formatDateTime(p.returnDate))}` : ''}</div>
            </div>
            ${statusBadge(p.status)}
          </div>`).join('')}`).join('')
      : '<p class="muted">Nenhum desfalque informado pra esse jogo.</p>'}
    </div>
    ${d.seasonSeries?.length ? `<div class="card"><h3>Últimos confrontos entre os dois</h3>
      ${d.seasonSeries.map((m) => `
        <div class="mini-game">
          <span>${esc(m.away.abbr)} @ ${esc(m.home.abbr)}
            <span class="muted small">${esc(formatDateTime(m.date))}</span></span>
          <strong>${m.status.state === 'pre' ? formatTime(m.date) : `${esc(m.away.score)} - ${esc(m.home.score)}`}</strong>
        </div>`).join('')}
    </div>` : ''}
    ${miniGames(`Últimos 5 jogos · ${g.away.name}`, d.lastFive.away)}
    ${miniGames(`Últimos 5 jogos · ${g.home.name}`, d.lastFive.home)}
    ${d.news?.length ? `<div class="card"><h3>Notícias dos times</h3>
      ${d.news.slice(0, 6).map((a) => `
        <p style="margin:8px 0"><a href="${esc(a.link || '#')}" target="_blank" rel="noopener noreferrer" style="color:var(--text)">${esc(a.headline)}</a>
        <span class="muted small"> · ${esc(formatDateTime(a.published))}</span></p>`).join('')}
    </div>` : ''}`;
}

function renderScoreTable() {
  const d = state.gameDetail;
  const g = d.game;
  const groups = d.boxscore || [];
  const awayGroup = groups.find((x) => x.team.id === g.away.id) || groups[0];
  const homeGroup = groups.find((x) => x.team.id === g.home.id) || groups[1];
  let players = [];
  if (state.teamFilter === 'away') players = (awayGroup?.athletes || []).map((p) => ({ ...p, teamAbbr: g.away.abbr }));
  else if (state.teamFilter === 'home') players = (homeGroup?.athletes || []).map((p) => ({ ...p, teamAbbr: g.home.abbr }));
  else players = [
    ...(awayGroup?.athletes || []).map((p) => ({ ...p, teamAbbr: g.away.abbr })),
    ...(homeGroup?.athletes || []).map((p) => ({ ...p, teamAbbr: g.home.abbr })),
  ];
  const sortValue = (p) => state.sortKey === 'rating' ? (p.rating ?? -1) : p[state.sortKey];
  players.sort((a, b) => sortValue(b) - sortValue(a));

  const head = (key, label) => `<th class="sortable ${state.sortKey === key ? 'active' : ''}" data-sort="${key}">${label}${state.sortKey === key ? ' ▾' : ''}</th>`;
  const detailedHead = state.detailed
    ? '<th>MIN</th><th>FG</th><th>3PT</th><th>FT</th><th>TO</th><th>STL</th><th>BLK</th><th>+/-</th>' : '';
  const detailedCells = (p) => state.detailed
    ? `<td>${esc(p.minutes)}</td><td>${esc(p.fg)}</td><td>${esc(p.three)}</td><td>${esc(p.ft)}</td>
       <td>${esc(p.to)}</td><td>${esc(p.stl)}</td><td>${esc(p.blk)}</td><td>${esc(p.plusMinus)}</td>` : '';

  return `
    <div class="team-selector">
      <button data-team-filter="away" class="${state.teamFilter === 'away' ? 'active' : ''}">
        <img src="${esc(g.away.logo)}" alt="" onerror="this.style.visibility='hidden'" /> ${esc(g.away.abbr)}</button>
      <button data-team-filter="both" class="${state.teamFilter === 'both' ? 'active' : ''}">
        <img src="${esc(g.away.logo)}" alt="" onerror="this.style.visibility='hidden'" /> +
        <img src="${esc(g.home.logo)}" alt="" onerror="this.style.visibility='hidden'" /></button>
      <button data-team-filter="home" class="${state.teamFilter === 'home' ? 'active' : ''}">
        <img src="${esc(g.home.logo)}" alt="" onerror="this.style.visibility='hidden'" /> ${esc(g.home.abbr)}</button>
    </div>
    <div class="card">
      <div class="toggle-row">
        <span>Visão detalhada</span>
        <label class="switch"><input type="checkbox" id="detailedToggle" ${state.detailed ? 'checked' : ''} /><span></span></label>
      </div>
      ${players.length ? `<div class="table-wrap"><table>
        <thead><tr><th>Jogador</th>${head('rating', 'NOTA')}${head('pts', 'PTS')}${head('reb', 'REB')}${head('ast', 'AST')}${detailedHead}</tr></thead>
        <tbody>
          ${players.map((p) => `
            <tr>
              <td><div class="player-cell">
                <span class="player-photo-wrap">
                  <img class="player-photo" src="${esc(p.headshot)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'" />
                  ${p.starter ? '<span class="badge starter">Titular</span>' : ''}
                </span>
                <span>
                  <span class="player-name ${p.active && !p.didNotPlay ? 'on-court' : ''}">${esc(p.shortName || p.name)}</span>
                  <span class="player-sub" style="display:block">${esc(p.teamAbbr)} · ${esc(p.jersey)} ${esc(POSITION_PT[p.position] || p.position)}${p.didNotPlay ? ` · não jogou${p.reason ? ` (${esc(p.reason)})` : ''}` : ''}</span>
                </span>
              </div></td>
              <td>${ratingBadge(p.rating)}</td>
              <td><strong>${esc(p.pts)}</strong></td><td>${esc(p.reb)}</td><td>${esc(p.ast)}</td>
              ${detailedCells(p)}
            </tr>`).join('')}
        </tbody></table></div>
        <p class="muted small" style="margin:12px 0 0">Legenda: a NOTA é calculada aqui, dos números do jogo (pontos, rebotes, assistências, roubos, tocos, erros e +/-). Nome em vermelho = está em quadra. Toque em NOTA/PTS/REB/AST pra ordenar.</p>`
      : '<p class="empty">A tabela de pontuação aparece quando o jogo começar.</p>'}
    </div>`;
}

const TEAM_STAT_LABELS = {
  fieldGoalsMade: 'Arremessos certos', fieldGoalPct: 'Aproveitamento de quadra',
  threePointFieldGoalsMade: 'Bolas de 3 certas', threePointFieldGoalPct: 'Aproveitamento de 3',
  freeThrowsMade: 'Lances livres certos', freeThrowPct: 'Aproveitamento de lance livre',
  totalRebounds: 'Rebotes', offensiveRebounds: 'Rebotes ofensivos', defensiveRebounds: 'Rebotes defensivos',
  assists: 'Assistências', steals: 'Roubos', blocks: 'Tocos', turnovers: 'Erros',
  fouls: 'Faltas', pointsInPaint: 'Pontos no garrafão', fastBreakPoints: 'Pontos de contra-ataque',
  largestLead: 'Maior vantagem',
};

function renderGameStats() {
  const d = state.gameDetail;
  const g = d.game;
  const awayStats = d.teamStats.find((t) => t.id === g.away.id) || d.teamStats[0];
  const homeStats = d.teamStats.find((t) => t.id === g.home.id) || d.teamStats[1];
  const statMap = (t) => Object.fromEntries((t?.statistics || []).map((s) => [s.name, s.value]));
  const a = statMap(awayStats);
  const h = statMap(homeStats);
  const keys = Object.keys(TEAM_STAT_LABELS).filter((k) => a[k] !== undefined || h[k] !== undefined);

  const formCards = (d.formPlayers || []).map((group) => {
    const top = group.players.filter((p) => d.playerForm[p.id]);
    if (!top.length) return '';
    return `<div class="card"><h3>Médias nos últimos 5 jogos · ${esc(group.team.name)}</h3>
      ${top.map((p) => {
        const form = d.playerForm[p.id];
        const expanded = state.expandedPlayer === p.id;
        return `
          <div class="form-row" data-player-form="${esc(p.id)}" style="cursor:pointer">
            <img class="avatar" src="${esc(p.headshot)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'" />
            <div><strong>${esc(p.shortName || p.name)}</strong>
              <div class="muted small">toque pra ver jogo a jogo</div></div>
            <strong>${form.averages.pts} pts · ${form.averages.reb} reb · ${form.averages.ast} ast</strong>
          </div>
          ${expanded ? form.games.map((m) => `
            <div class="mini-game"><span>${esc(m.result)} vs ${esc(m.opponent)}
              <span class="muted small">${esc(formatDateTime(m.date))}</span></span>
              <span>${m.pts} pts · ${m.reb} reb · ${m.ast} ast</span></div>`).join('') : ''}`;
      }).join('')}
    </div>`;
  }).join('');

  return `
    ${keys.length ? `<div class="card">
      <h3>Comparação dos times</h3>
      <div class="compare-row"><span class="left">${esc(g.away.abbr)}</span><span class="label"></span><span class="right">${esc(g.home.abbr)}</span></div>
      ${keys.map((k) => `<div class="compare-row">
        <span class="left">${esc(a[k] ?? '-')}</span>
        <span class="label">${esc(TEAM_STAT_LABELS[k])}</span>
        <span class="right">${esc(h[k] ?? '-')}</span>
      </div>`).join('')}
    </div>` : '<div class="card"><p class="empty">As estatísticas aparecem quando o jogo começar.</p></div>'}
    ${formCards}`;
}

function renderPlays() {
  const d = state.gameDetail;
  const plays = (d.plays || []).filter((p) => state.playsFilter === 'all' || p.scoring);
  return `
    <div class="filter-row">
      <button data-plays-filter="all" class="${state.playsFilter === 'all' ? 'active' : ''}">Todos os lances</button>
      <button data-plays-filter="scoring" class="${state.playsFilter === 'scoring' ? 'active' : ''}">Só cestas</button>
    </div>
    <div class="card">
      <h3>Comentários ao vivo</h3>
      ${plays.length ? plays.slice(0, 200).map((p) => `
        <div class="play-row ${p.scoring ? 'scoring' : ''}">
          <span class="play-clock">${p.period > 4 ? `Pror.${p.period - 4}` : `${p.period}º quarto`}<br />${esc(p.clock)}</span>
          <span class="play-text">${esc(p.text)}</span>
          <span class="play-score">${p.scoreAway != null ? `${esc(p.scoreAway)} - ${esc(p.scoreHome)}` : ''}</span>
        </div>`).join('')
      : '<p class="empty">Os comentários aparecem quando o jogo começar.</p>'}
    </div>`;
}

function bindGameTabEvents() {
  document.querySelectorAll('[data-team-filter]').forEach((btn) => {
    btn.addEventListener('click', () => { state.teamFilter = btn.dataset.teamFilter; renderGameDetail(); });
  });
  document.querySelectorAll('[data-sort]').forEach((th) => {
    th.addEventListener('click', () => { state.sortKey = th.dataset.sort; renderGameDetail(); });
  });
  const toggle = $('#detailedToggle');
  if (toggle) toggle.addEventListener('change', () => { state.detailed = toggle.checked; renderGameDetail(); });
  document.querySelectorAll('[data-plays-filter]').forEach((btn) => {
    btn.addEventListener('click', () => { state.playsFilter = btn.dataset.playsFilter; renderGameDetail(); });
  });
  document.querySelectorAll('[data-player-form]').forEach((row) => {
    row.addEventListener('click', () => {
      const id = row.dataset.playerForm;
      state.expandedPlayer = state.expandedPlayer === id ? null : id;
      renderGameDetail();
    });
  });
}

/* ---------------- Navegação e atualização automática ---------------- */
function showView(name) {
  ['games', 'standings', 'leaders', 'injuries', 'news', 'game'].forEach((v) => {
    $(`#view-${v}`).classList.toggle('hidden', v !== name);
  });
  document.querySelectorAll('#mainTabs button').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === name);
  });
  state.tab = name;
}

function startPolling() {
  clearInterval(state.timer);
  state.timer = setInterval(() => {
    if (document.hidden) return;
    if (state.tab === 'games' && state.dayOffset === 0) loadGames();
    else if (state.tab === 'game') loadGameDetail();
  }, 3000);
}

document.querySelectorAll('#mainTabs button').forEach((btn) => {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.tab;
    state.gameId = null;
    showView(tab);
    if (tab === 'games') loadGames();
    if (tab === 'standings') loadStandings();
    if (tab === 'leaders') loadLeaders();
    if (tab === 'injuries') loadInjuries();
    if (tab === 'news') loadNews();
    startPolling();
  });
});

$('#prevDay').addEventListener('click', () => { state.dayOffset -= 1; loadGames(); });
$('#nextDay').addEventListener('click', () => { state.dayOffset += 1; loadGames(); });
document.querySelectorAll('.day-shortcuts button').forEach((btn) => {
  btn.addEventListener('click', () => { state.dayOffset = Number(btn.dataset.offset); loadGames(); });
});
$('#backToGames').addEventListener('click', () => {
  state.gameId = null;
  showView('games');
  loadGames();
  startPolling();
});
$('#injurySearch').addEventListener('input', renderInjuries);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    if (state.tab === 'games' && state.dayOffset === 0) loadGames();
    if (state.tab === 'game') loadGameDetail();
  }
});

loadGames();
startPolling();
