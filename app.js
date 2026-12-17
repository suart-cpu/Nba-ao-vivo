'use strict';

/* NBA Ao Vivo — front-end.
 * Atualiza sozinho a cada 1 segundo na tela de jogos de hoje e no detalhe
 * de um jogo ao vivo/pré-jogo, sem precisar clicar em nada. */

const $ = (sel) => document.querySelector(sel);
// Se algum valor vier como objeto { value, displayValue } (placar da ESPN),
// mostra o número, nunca "[object Object]".
const esc = (v) => String(
  v && typeof v === 'object' ? (v.displayValue ?? v.value ?? '') : (v ?? ''),
).replace(/[&<>"']/g, (c) => ({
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
  sortDir: -1, // -1 maior primeiro, 1 menor primeiro
  compareMode: false,
  compareIds: [],
  sheet: null, // { type: 'player' | 'team' | 'compare', id }
  selectedPlayId: null,
  chartTip: '',
  playsFilter: 'all', // all | scoring
  expandedPlayer: null,
  timer: null,
  refreshing: false,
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
  const time = new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'America/Manaus' });
  const texto = `atualizado às ${time} · tempo real`;
  if (el.textContent !== texto) el.textContent = texto;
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
    timeZone: 'America/Manaus',
  });
}
function formatTime(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Manaus' });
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
    return `<span class="live"><span class="live-dot-sm"></span>AO VIVO · ${esc(period)} · ${esc(s.clock)}</span>`;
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
    <div class="team-row ${loser ? 'loser' : ''} ${finished && team.winner ? 'winner' : ''}">
      <img src="${esc(team.logo)}" alt="" loading="lazy" decoding="async" onerror="this.style.visibility='hidden'" />
      <div class="team-name">${esc(team.name)}<small>${esc(team.record)}</small></div>
      <div class="team-score">${game.status.state === 'pre' ? '' : esc(team.score)}</div>
    </div>`;
}

const skeletonCards = (n = 3) => Array.from({ length: n }, () =>
  '<div class="skeleton-card" aria-hidden="true"><span class="sk-line w40"></span><span class="sk-line w70"></span><span class="sk-line w55"></span></div>').join('');
let lastGamesSignature = '';
let lastGamesDay = null;
const lastScores = new Map();
function renderGames() {
  const box = $('#gamesList');
  if (!state.games.length) {
    if (lastGamesSignature !== 'empty') box.innerHTML = '<p class="empty">Nenhum jogo da NBA nesse dia.</p>';
    lastGamesSignature = 'empty';
    return;
  }
  // Polling de 1s: se nada mudou, não reconstrói nada. Se mudou, mexe
  // só nos cards cujo placar/status mudou (sem recriar a lista inteira
  // nem recarregar logos a cada segundo).
  const signature = state.games.map((g) => `${g.id}:${g.status.state}:${g.status.period}:${g.status.clock}:${g.away.score}-${g.home.score}`).join('|');
  if (signature === lastGamesSignature) return;
  const dayChanged = lastGamesDay !== state.dayOffset;
  const mesmosJogos = !dayChanged && box.children.length === state.games.length
    && state.games.every((g, i) => box.children[i]?.dataset?.gameId === String(g.id));
  lastGamesSignature = signature;
  lastGamesDay = state.dayOffset;
  if (mesmosJogos) {
    state.games.forEach((game, i) => {
      const card = box.children[i];
      const scoreKey = `${game.away.score}-${game.home.score}`;
      const mudouPlacar = lastScores.has(game.id) && lastScores.get(game.id) !== scoreKey
        && game.status.state === 'in';
      const meta = card.querySelector('.game-meta span');
      const statusHtml = gameStatusText(game);
      if (meta && meta.innerHTML !== statusHtml) meta.innerHTML = statusHtml;
      const scores = card.querySelectorAll('.team-score');
      const novos = game.status.state === 'pre' ? ['', ''] : [String(game.away.score), String(game.home.score)];
      scores.forEach((el, j) => { if (el.textContent !== novos[j]) el.textContent = novos[j]; });
      card.className = `game-card state-${game.status.state}${mudouPlacar ? ' score-flash' : ''}`;
      const finished = game.status.state === 'post';
      card.querySelectorAll('.team-row').forEach((row, j) => {
        const team = j === 0 ? game.away : game.home;
        row.classList.toggle('winner', finished && Boolean(team.winner));
        row.classList.toggle('loser', finished && !team.winner);
      });
      lastScores.set(game.id, scoreKey);
    });
    return;
  }
  box.innerHTML = state.games.map((game, i) => {
    const scoreKey = `${game.away.score}-${game.home.score}`;
    const changed = lastScores.has(game.id) && lastScores.get(game.id) !== scoreKey
      && game.status.state === 'in';
    lastScores.set(game.id, scoreKey);
    return `
    <button class="game-card state-${esc(game.status.state)}${dayChanged ? ' enter' : ''}${changed ? ' score-flash' : ''}" style="--i:${Math.min(i, 8)}" data-game-id="${esc(game.id)}">
      <div class="game-meta">
        <span>${gameStatusText(game)}</span>
        <span>${esc(game.broadcasts.join(' · '))}</span>
      </div>
      ${teamRow(game.away, game)}
      ${teamRow(game.home, game)}
      ${game.venue ? `<div class="muted small" style="margin-top:8px">${esc(game.venue)}</div>` : ''}
    </button>`;
  }).join('');
  box.querySelectorAll('[data-game-id]').forEach((card) => {
    card.addEventListener('click', () => openGame(card.dataset.gameId));
    // Pré-busca ao encostar o dedo: quando o clique completa, o jogo já
    // está a caminho (ou pronto), então a tela abre quase na hora.
    card.addEventListener('pointerdown', () => prefetchGame(card.dataset.gameId), { passive: true });
  });
}

/* ---------------- Tabela ---------------- */
async function loadStandings() {
  if (!state.standings) $('#standingsBox').innerHTML = skeletonCards();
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
              <td><span class="standing-team">${i + 1}. <img src="${esc(e.logo)}" alt="" loading="lazy" decoding="async" onerror="this.style.visibility='hidden'" /> ${esc(e.team)}</span></td>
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
  if (!state.leaders) $('#leadersBox').innerHTML = skeletonCards();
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
        <div class="leader-row rank-${i + 1}">
          <img class="avatar" src="${esc(l.headshot)}" alt="" loading="lazy" decoding="async" onerror="this.style.visibility='hidden'" />
          <div><strong><span class="rank-badge">${i + 1}</span>${esc(l.name)}</strong><div class="muted small">${esc(l.team)}</div></div>
          <strong>${esc(l.value)}</strong>
        </div>`).join('')}
    </div>`).join('') || '<p class="empty">Líderes indisponíveis agora.</p>';
}

/* ---------------- Desfalques ---------------- */
async function loadInjuries() {
  if (!state.injuries) $('#injuriesBox').innerHTML = skeletonCards();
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
        <h3><span class="standing-team"><img src="${esc(t.logo)}" alt="" loading="lazy" decoding="async" onerror="this.style.visibility='hidden'" /> ${esc(t.team)}</span></h3>
        ${t.players.map((p) => `
          <div class="injury-row">
            <img class="avatar" src="${esc(p.headshot)}" alt="" loading="lazy" decoding="async" onerror="this.style.visibility='hidden'" />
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
  if (!state.news) $('#newsBox').innerHTML = skeletonCards();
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
      <img src="${esc(a.image)}" alt="" loading="lazy" decoding="async" onerror="this.style.visibility='hidden'" />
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
  state.compareMode = false;
  state.compareIds = [];
  state.sheet = null;
  state.selectedPlayId = null;
  state.chartTip = '';
  closeSheet();
  lastGameSignature = '';
  lastRenderedViewKey = '';
  lastContentSignature = '';
  showView('game');
  $('#gameDetail').innerHTML = `<div class="skeleton-card tall" aria-hidden="true"><span class="sk-line w40"></span><span class="sk-line w70 big"></span><span class="sk-line w55"></span></div>${skeletonCards(2)}`;
  await loadGameDetail();
  startPolling();
}

const prefetchCache = new Map(); // id -> { at, promise }
function prefetchGame(id) {
  if (!id || prefetchCache.has(id)) return;
  const promise = api(`/api/game/${id}?lite=1`).catch(() => null);
  prefetchCache.set(id, { at: Date.now(), promise });
  setTimeout(() => prefetchCache.delete(id), 5000);
}

async function loadGameDetail() {
  if (!state.gameId) return;
  const lite = state.gameTab !== 'plays';
  try {
    let data = null;
    const pre = prefetchCache.get(state.gameId);
    if (lite && pre && Date.now() - pre.at < 5000) {
      data = await pre.promise;
      prefetchCache.delete(state.gameId);
    }
    if (!data) data = await api(`/api/game/${state.gameId}${lite ? '?lite=1' : ''}`);
    state.gameDetail = data;
    markUpdated(data.updatedAt);
    renderGameDetail();
    if (state.sheet) renderSheet(true);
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

function timeoutBars(team, side) {
  if (team.timeoutsRemaining == null) return '';
  const remaining = Math.max(0, Math.min(7, Number(team.timeoutsRemaining) || 0));
  const bars = Array.from({ length: 7 }, (_, i) =>
    `<span class="to-bar ${i < remaining ? 'on' : ''}"></span>`).join('');
  return `<div class="timeouts ${side}">${side === 'left' ? '<span class="to-label">TO</span>' : ''}${bars}${side === 'right' ? '<span class="to-label">TO</span>' : ''}</div>`;
}

function scoreboardClock(g) {
  const s = g.status;
  if (s.state === 'in') {
    const period = s.period > 4 ? `Pror.${s.period - 4}` : `Q${s.period}`;
    return `<span class="clock-live">${esc(s.clock)} ${period}</span>`;
  }
  if (s.state === 'post') return 'Encerrado';
  return formatDateTime(g.date);
}

/* Estabilidade da tela do jogo no polling de 1s (correção 16/12/2026):
 * antes, cada atualização recriava a tela inteira e zerava a rolagem
 * lateral da tabela — quem arrastava pra ver REB/AST era jogado de volta
 * pra NOTA/PTS a cada segundo. Agora: (1) se os dados não mudaram, não
 * re-renderiza; (2) a rolagem lateral das tabelas e das abas é guardada
 * e restaurada; (3) enquanto o dedo está arrastando a tela, a
 * atualização espera ele soltar. */
let lastGameSignature = '';
let lastRenderedViewKey = '';
let draggingGame = false;
let pendingGameRender = false;

function gameViewKey() {
  return [state.gameId, state.gameTab, state.teamFilter, state.detailed,
    state.sortKey, state.sortDir, state.playsFilter, state.expandedPlayer,
    state.compareMode, state.compareIds.join(','), state.selectedPlayId].join('|');
}

let lastContentSignature = '';
function boxscoreHash(d) {
  let h = 0;
  for (const group of d.boxscore || []) {
    for (const a of group.athletes || []) {
      h = (h * 31 + (a.pts || 0) * 7 + (a.reb || 0) * 3 + (a.ast || 0) * 5
        + (parseFloat(a.minutes) || 0) + (a.to || 0) * 11 + (a.stl || 0) * 13
        + (a.blk || 0) * 17 + (a.active ? 1 : 0)) % 1000000007;
    }
  }
  return h;
}
function contentSignature(d) {
  const g = d.game;
  const base = [state.gameTab, d.extrasPending ? 1 : 0,
    Object.keys(d.playerForm || {}).length,
    (d.lastFive?.home || []).length, (d.lastFive?.away || []).length,
    (d.news || []).length].join('|');
  if (state.gameTab === 'score') return `${base}|${boxscoreHash(d)}|${state.teamFilter}|${state.detailed}|${state.sortKey}|${state.sortDir}|${state.compareMode}|${state.compareIds.join(',')}`;
  if (state.gameTab === 'stats') {
    let th = 0;
    for (const t of d.teamStats || []) for (const st of t.statistics || []) th = (th * 31 + (parseFloat(String(st.value).replace(',', '.')) || 0)) % 1000000007;
    return `${base}|${th}|${state.expandedPlayer}|${(d.formPlayers || []).length}`;
  }
  if (state.gameTab === 'plays') return `${base}|${d.playsTotal}|${d.plays?.[0]?.id || ''}|${state.playsFilter}|${d.playsLite ? 1 : 0}`;
  return `${base}|${g.away.linescores.join(',')}|${g.home.linescores.join(',')}|${d.court?.lastPlay?.text || ''}|${state.selectedPlayId}|${state.chartTip}|${(d.seasonSeries || []).length}|${(d.injuries || []).length}|${boxscoreHash(d)}`;
}

function renderGameDetail(force = false) {
  const d = state.gameDetail;
  if (!d) return;
  if (draggingGame && !force) { pendingGameRender = true; return; }
  const g0 = d.game;
  // Assinatura barata (sem transformar o jogo inteiro em texto a cada 1s).
  const signature = [g0.id, g0.status.state, g0.status.period, g0.status.clock,
    g0.away.score, g0.home.score, d.playsTotal, d.plays?.[0]?.id || '',
    boxscoreHash(d), d.extrasPending ? 1 : 0,
    Object.keys(d.playerForm || {}).length].join('|');
  if (!force && signature === lastGameSignature) return;
  lastGameSignature = signature;
  const viewKey = gameViewKey();
  const sameView = viewKey === lastRenderedViewKey;
  const contentSig = contentSignature(d);
  // Só o relógio/placar mudou e a aba continua igual: atualiza só os
  // textos do placar, sem recriar a tela (tabela, fotos, gráfico...).
  if (!force && sameView && contentSig === lastContentSignature) {
    const big = document.querySelector('#gameDetail .big-score');
    const status = document.querySelector('#gameDetail .score-status');
    if (big && status) {
      const novoPlacar = g0.status.state === 'pre' ? 'x' : `${g0.away.score} - ${g0.home.score}`;
      if (big.textContent !== novoPlacar) big.textContent = novoPlacar;
      const novoStatus = scoreboardClock(g0);
      if (status.innerHTML !== novoStatus) status.innerHTML = novoStatus;
      return;
    }
  }
  lastContentSignature = contentSig;
  const wrapScrolls = sameView
    ? [...document.querySelectorAll('#gameDetail .table-wrap')].map((el) => el.scrollLeft)
    : [];
  const tabsScroll = document.querySelector('#gameDetail .game-tabs')?.scrollLeft || 0;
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
        <div class="scoreboard-team tappable" data-team-open="away" role="button" tabindex="0" aria-label="Abrir tela do time ${esc(g.away.name)}">
          <img src="${esc(g.away.logo)}" alt="" decoding="async" onerror="this.style.visibility='hidden'" />
          <strong>${esc(g.away.short || g.away.name)}</strong><small>${esc(g.away.record)}</small>
        </div>
        <div>
          <div class="big-score">${g.status.state === 'pre' ? 'x' : `${esc(g.away.score)} - ${esc(g.home.score)}`}</div>
          <div class="score-status ${live ? 'live' : ''}">${scoreboardClock(g)}</div>
        </div>
        <div class="scoreboard-team tappable" data-team-open="home" role="button" tabindex="0" aria-label="Abrir tela do time ${esc(g.home.name)}">
          <img src="${esc(g.home.logo)}" alt="" decoding="async" onerror="this.style.visibility='hidden'" />
          <strong>@ ${esc(g.home.short || g.home.name)}</strong><small>${esc(g.home.record)}</small>
        </div>
      </div>
      ${g.status.state !== 'pre' ? `<div class="timeouts-row">
        ${timeoutBars(g.away, 'left')}
        <span class="muted small">${g.away.fouls != null && g.home.fouls != null ? `faltas no quarto: ${esc(g.away.fouls)} - ${esc(g.home.fouls)}` : ''}</span>
        ${timeoutBars(g.home, 'right')}
      </div>` : ''}
      ${g.venue || g.broadcasts.length ? `<div class="muted small" style="margin-top:10px">${esc([g.venue, g.broadcasts.join(' · ')].filter(Boolean).join(' · '))}</div>` : ''}
    </div>
    <nav class="game-tabs">
      ${tabs.map(([key, label]) => `<button data-game-tab="${key}" class="${state.gameTab === key ? 'active' : ''}">${label}</button>`).join('')}
    </nav>
    <div id="gameTabContent">${renderGameTab()}</div>`;

  document.querySelectorAll('[data-game-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.gameTab = btn.dataset.gameTab;
      renderGameDetail(true);
      if (state.gameTab === 'plays' && state.gameDetail?.playsLite) loadGameDetail();
    });
  });
  bindGameTabEvents();
  // Restaura a rolagem lateral de onde o usuário estava (REB/AST etc.).
  document.querySelectorAll('#gameDetail .table-wrap').forEach((el, i) => {
    if (wrapScrolls[i]) el.scrollLeft = wrapScrolls[i];
  });
  const tabsEl = document.querySelector('#gameDetail .game-tabs');
  if (tabsEl && tabsScroll) tabsEl.scrollLeft = tabsScroll;
  lastRenderedViewKey = viewKey;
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
  const periods = Math.max(g.away.linescores.length, g.home.linescores.length, g.status.state === 'pre' ? 0 : 4);
  if (!periods) return '';
  const current = g.status.state === 'in' ? g.status.period : 0;
  const head = Array.from({ length: periods }, (_, i) =>
    `<th class="${i + 1 === current ? 'current-period' : ''}">${i < 4 ? `Q${i + 1}` : `Pror.${i - 3}`}</th>`).join('');
  const row = (team) => `<tr>
    <td class="partial-team"><img src="${esc(team.logo)}" alt="" decoding="async" onerror="this.style.visibility='hidden'" /> ${esc(team.abbr)}</td>
    ${Array.from({ length: periods }, (_, i) =>
      `<td class="${i + 1 === current ? 'current-period' : ''}">${esc(team.linescores[i] ?? '-')}</td>`).join('')}
    <td class="partial-total">${esc(team.score)}</td></tr>`;
  return `<div class="card partials-card"><div class="table-wrap"><table class="partials">
    <thead><tr><th></th>${head}<th>Total</th></tr></thead>
    <tbody>${row(g.away)}${row(g.home)}</tbody></table></div></div>`;
}

/* Quadra vista de cima com os jogadores em quadra.
 * A ESPN não fornece rastreamento dos jogadores: as posições são
 * ilustrativas, por função (armador, alas, pivô). O que é dado real é o
 * local do último lance (coordenada da ESPN): a bola e o nome de quem
 * fez o lance ficam nesse ponto. */
const POSITION_ORDER = { PG: 0, G: 1, SG: 2, SF: 3, F: 4, PF: 5, C: 6 };
const COURT_SPOTS_LEFT = [
  [310, 250], // armador, no topo
  [185, 80], // ala-armador, canto
  [185, 420], // ala, outro canto
  [120, 345], // ala-pivô, perto do garrafão
  [105, 175], // pivô, do outro lado do garrafão
];

function courtPlayers(players, team, side, lastPlay) {
  const ordered = [...players]
    .sort((a, b) => (POSITION_ORDER[a.position] ?? 4) - (POSITION_ORDER[b.position] ?? 4))
    .slice(0, 5);
  return ordered.map((p, i) => {
    let [x, y] = COURT_SPOTS_LEFT[i] || [250, 250];
    if (side === 'right') x = 940 - x;
    const isLast = lastPlay && lastPlay.playerId && lastPlay.playerId === p.id && lastPlay.coordinate;
    if (isLast) {
      // Coordenada real do último lance: x da ESPN é a largura (0-50),
      // y é a distância da linha de fundo da cesta atacada.
      const cy = Math.max(35, Math.min(465, (lastPlay.coordinate.x / 50) * 500));
      const dist = Math.max(25, Math.min(445, lastPlay.coordinate.y * 10));
      x = side === 'left' ? dist : 940 - dist;
      y = cy;
    }
    const label = isLast && lastPlay.playerName
      ? `<text class="court-name" x="${x}" y="${y + 48}" text-anchor="middle">${esc(lastPlay.playerName)}</text>
         <circle class="court-ball" cx="${x + 24}" cy="${y + 16}" r="11" />`
      : '';
    return `<g>
      <circle class="court-player" cx="${x}" cy="${y}" r="27" fill="${esc(team.color || '#888')}" />
      <text class="court-jersey" x="${x}" y="${y + 8}" text-anchor="middle">${esc(p.jersey || '')}</text>
      ${label}
    </g>`;
  }).join('');
}

function courtCard(d) {
  const g = d.game;
  const court = d.court || {};
  const away = court.away || [];
  const home = court.home || [];
  if (g.status.state === 'pre' || (!away.length && !home.length)) return '';
  const lastPlay = court.lastPlay;
  // Se quem fez o último lance não está entre os em quadra, marca só a bola.
  const lastInCourt = lastPlay && [...away, ...home].some((p) => p.id === lastPlay.playerId);
  let ballOnly = '';
  if (lastPlay?.coordinate && !lastInCourt) {
    const side = lastPlay.teamId === g.home.id ? 'right' : 'left';
    const cy = Math.max(35, Math.min(465, (lastPlay.coordinate.x / 50) * 500));
    const dist = Math.max(25, Math.min(445, lastPlay.coordinate.y * 10));
    const cx = side === 'left' ? dist : 940 - dist;
    ballOnly = `<circle class="court-ball" cx="${cx}" cy="${cy}" r="13" />
      ${lastPlay.playerName ? `<text class="court-name" x="${cx}" y="${cy + 42}" text-anchor="middle">${esc(lastPlay.playerName)}</text>` : ''}`;
  }
  return `<div class="card court-card">
    <div class="court-head">
      <span><img src="${esc(g.away.logo)}" alt="" decoding="async" onerror="this.style.visibility='hidden'" /> ${esc(g.away.abbr)}</span>
      <span class="muted small">em quadra agora</span>
      <span>${esc(g.home.abbr)} <img src="${esc(g.home.logo)}" alt="" decoding="async" onerror="this.style.visibility='hidden'" /></span>
    </div>
    <svg class="court" viewBox="0 0 940 500" role="img" aria-label="Quadra com os jogadores em quadra">
      <defs>
        <linearGradient id="wood" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#e8c39a" /><stop offset=".5" stop-color="#dfae7d" /><stop offset="1" stop-color="#e8c39a" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="936" height="496" rx="14" fill="url(#wood)" stroke="#8a5a33" stroke-width="4" />
      <g fill="none" stroke="#ffffff" stroke-width="4" opacity=".9">
        <line x1="470" y1="4" x2="470" y2="496" />
        <circle cx="470" cy="250" r="60" />
        <rect x="4" y="170" width="190" height="160" fill="#2b5ea7" opacity=".85" />
        <rect x="746" y="170" width="190" height="160" fill="#2b5ea7" opacity=".85" />
        <circle cx="194" cy="250" r="60" />
        <circle cx="746" cy="250" r="60" />
        <path d="M4 30 L140 30 A237 237 0 0 1 140 470 L4 470" />
        <path d="M936 30 L800 30 A237 237 0 0 0 800 470 L936 470" />
      </g>
      <g stroke="#333" stroke-width="5">
        <line x1="40" y1="220" x2="40" y2="280" /><line x1="900" y1="220" x2="900" y2="280" />
      </g>
      <circle cx="58" cy="250" r="13" fill="none" stroke="#d35400" stroke-width="5" />
      <circle cx="882" cy="250" r="13" fill="none" stroke="#d35400" stroke-width="5" />
      ${courtPlayers(away, g.away, 'left', lastPlay)}
      ${courtPlayers(home, g.home, 'right', lastPlay)}
      ${ballOnly}
      ${shotDots(d, g)}
    </svg>
    <p class="muted small" style="margin:8px 0 0">Pontinhos = onde saíram as últimas cestas. Toque num ponto pra ver o lance.</p>
    ${selectedPlayInfo(d)}
    ${lastPlay?.text ? `<p class="muted small" style="margin:8px 0 0">Último lance (${lastPlay.period > 4 ? `Pror.${lastPlay.period - 4}` : `Q${lastPlay.period}`} ${esc(lastPlay.clock)}): ${esc(lastPlay.text)}</p>` : ''}
    <p class="muted small" style="margin:4px 0 0">Posições ilustrativas por função — a ESPN não rastreia os jogadores. A bola marca onde foi o último lance.</p>
  </div>`;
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
    ${courtCard(d)}
    ${linescoreTable(g)}
    ${evolutionCard(d)}
    ${starters.length ? `<div class="card"><h3>Titulares</h3>
      ${starters.map((s) => `<p style="margin:6px 0"><strong>${esc(s.team.abbr)}:</strong>
        ${s.players.map((p) => esc(p.shortName || p.name)).join(', ')}</p>`).join('')}
    </div>` : ''}
    <div class="card"><h3>Quem joga e quem não joga</h3>
      ${injuries.length ? injuries.map((t) => `
        <p style="margin:10px 0 4px"><strong>${esc(t.team)}</strong></p>
        ${t.players.map((p) => `
          <div class="injury-row">
            <img class="avatar" src="${esc(p.headshot)}" alt="" loading="lazy" decoding="async" onerror="this.style.visibility='hidden'" />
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
    ${d.extrasPending ? `<div class="card"><h3>Últimos jogos e notícias</h3>${skeletonCards(1)}</div>` : ''}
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
  players.sort((a, b) => (sortValue(a) - sortValue(b)) * (state.sortDir === 1 ? 1 : -1));

  const head = (key, label) => `<th class="sortable ${state.sortKey === key ? 'active' : ''}" data-sort="${key}">${label}${state.sortKey === key ? ` <span class="sort-arrow ${state.sortDir === 1 ? 'asc' : ''}"></span>` : ''}</th>`;
  const detailedHead = state.detailed
    ? '<th>MIN</th><th>FG</th><th>3PT</th><th>FT</th><th>TO</th><th>STL</th><th>BLK</th><th>+/-</th>' : '';
  const detailedCells = (p) => state.detailed
    ? `<td>${esc(p.minutes)}</td><td>${esc(p.fg)}</td><td>${esc(p.three)}</td><td>${esc(p.ft)}</td>
       <td>${esc(p.to)}</td><td>${esc(p.stl)}</td><td>${esc(p.blk)}</td><td>${esc(p.plusMinus)}</td>` : '';

  return `
    <div class="team-selector">
      <button data-team-filter="away" class="${state.teamFilter === 'away' ? 'active' : ''}">
        <img src="${esc(g.away.logo)}" alt="" decoding="async" onerror="this.style.visibility='hidden'" /> ${esc(g.away.abbr)}</button>
      <button data-team-filter="both" class="${state.teamFilter === 'both' ? 'active' : ''}">
        <img src="${esc(g.away.logo)}" alt="" decoding="async" onerror="this.style.visibility='hidden'" /> +
        <img src="${esc(g.home.logo)}" alt="" decoding="async" onerror="this.style.visibility='hidden'" /></button>
      <button data-team-filter="home" class="${state.teamFilter === 'home' ? 'active' : ''}">
        <img src="${esc(g.home.logo)}" alt="" decoding="async" onerror="this.style.visibility='hidden'" /> ${esc(g.home.abbr)}</button>
    </div>
    <div class="card">
      <div class="toggle-row">
        <span>Visão detalhada</span>
        <label class="switch"><input type="checkbox" id="detailedToggle" ${state.detailed ? 'checked' : ''} /><span></span></label>
      </div>
      <div class="score-tools">
        <button id="compareToggle" class="tool-btn ${state.compareMode ? 'active' : ''}">${state.compareMode ? 'Cancelar comparação' : 'Comparar jogadores'}</button>
        <span class="muted small">${state.compareMode
          ? (state.compareIds.length ? `Escolha mais ${2 - state.compareIds.length} jogador(es)` : 'Toque em 2 jogadores pra comparar')
          : 'Toque num jogador pra abrir a ficha dele'}</span>
      </div>
      ${players.length ? `<div class="table-wrap score-wrap"><table class="score-table ${state.detailed ? 'detailed' : 'compact'}">
        <thead><tr><th>Jogador</th>${head('rating', 'NOTA')}${head('pts', 'PTS')}${head('reb', 'REB')}${head('ast', 'AST')}${detailedHead}</tr></thead>
        <tbody>
          ${players.map((p) => `
            <tr class="player-row ${state.compareIds.includes(p.id) ? 'compare-selected' : ''}" data-player-id="${esc(p.id)}" tabindex="0">
              <td><div class="player-cell">
                <span class="player-photo-wrap">
                  <img class="player-photo" src="${esc(p.headshot)}" alt="" loading="lazy" decoding="async" onerror="this.style.visibility='hidden'" />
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
        <p class="muted small" style="margin:12px 0 0">Legenda: a NOTA é calculada aqui, dos números do jogo (pontos, rebotes, assistências, roubos, tocos, erros e +/-). Nome em vermelho = está em quadra. Toque em NOTA/PTS/REB/AST pra ordenar (de novo pra inverter). Toque num jogador pra ver a ficha.</p>`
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
            <img class="avatar" src="${esc(p.headshot)}" alt="" loading="lazy" decoding="async" onerror="this.style.visibility='hidden'" />
            <div><strong>${esc(p.shortName || p.name)}</strong>
              <div class="muted small">toque pra ver jogo a jogo ${expanded ? '<span class="chev open"></span>' : '<span class="chev"></span>'}</div></div>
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
      ${keys.map((k) => {
        const num = (v) => { const n = parseFloat(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? Math.abs(n) : 0; };
        const total = num(a[k]) + num(h[k]);
        const leftPct = total ? Math.round((num(a[k]) / total) * 100) : 50;
        return `<div class="compare-block">
        <div class="compare-row">
          <span class="left">${esc(a[k] ?? '-')}</span>
          <span class="label">${esc(TEAM_STAT_LABELS[k])}</span>
          <span class="right">${esc(h[k] ?? '-')}</span>
        </div>
        <div class="compare-bars" aria-hidden="true"><span style="width:${leftPct}%"></span></div>
      </div>`;
      }).join('')}
    </div>` : '<div class="card"><p class="empty">As estatísticas aparecem quando o jogo começar.</p></div>'}
    ${d.extrasPending && !formCards ? `<div class="card"><h3>Médias nos últimos 5 jogos</h3>${skeletonCards(1)}</div>` : ''}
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
    btn.addEventListener('click', () => { state.teamFilter = btn.dataset.teamFilter; renderGameDetail(true); });
  });
  document.querySelectorAll('[data-sort]').forEach((th) => {
    th.addEventListener('click', () => {
      if (state.sortKey === th.dataset.sort) state.sortDir = state.sortDir === 1 ? -1 : 1;
      else { state.sortKey = th.dataset.sort; state.sortDir = -1; }
      renderGameDetail(true);
    });
  });
  const toggle = $('#detailedToggle');
  if (toggle) toggle.addEventListener('change', () => { state.detailed = toggle.checked; renderGameDetail(true); });
  document.querySelectorAll('[data-plays-filter]').forEach((btn) => {
    btn.addEventListener('click', () => { state.playsFilter = btn.dataset.playsFilter; renderGameDetail(true); });
  });
  const compareBtn = $('#compareToggle');
  if (compareBtn) compareBtn.addEventListener('click', () => {
    state.compareMode = !state.compareMode;
    if (!state.compareMode) state.compareIds = [];
    renderGameDetail(true);
  });
  document.querySelectorAll('[data-player-id]').forEach((row) => {
    row.addEventListener('click', () => {
      const id = row.dataset.playerId;
      if (!state.compareMode) { openSheet({ type: 'player', id }); return; }
      state.compareIds = state.compareIds.includes(id)
        ? state.compareIds.filter((x) => x !== id)
        : [...state.compareIds, id].slice(-2);
      if (state.compareIds.length === 2) {
        state.compareMode = false;
        renderGameDetail(true);
        openSheet({ type: 'compare', id: state.compareIds.join(',') });
      } else renderGameDetail(true);
    });
  });
  document.querySelectorAll('[data-team-open]').forEach((el) => {
    el.addEventListener('click', () => openSheet({ type: 'team', id: el.dataset.teamOpen }));
  });
  document.querySelectorAll('[data-court-play]').forEach((dot) => {
    dot.addEventListener('click', () => {
      state.selectedPlayId = dot.dataset.courtPlay;
      renderGameDetail(true);
    });
  });
  document.querySelectorAll('[data-chart-tip]').forEach((dot) => {
    dot.addEventListener('click', () => {
      state.chartTip = dot.dataset.chartTip;
      const tip = $('#chartTip');
      if (tip) tip.textContent = state.chartTip;
    });
  });
  document.querySelectorAll('[data-player-form]').forEach((row) => {
    row.addEventListener('click', () => {
      const id = row.dataset.playerForm;
      state.expandedPlayer = state.expandedPlayer === id ? null : id;
      renderGameDetail(true);
    });
  });
}

/* ---------------- Telas interativas (16/12/2026) ----------------
 * Ficha do jogador, tela do time e comparação lado a lado num painel
 * que sobe de baixo (bottom sheet), gráfico de evolução do placar por
 * quarto e pontos tocáveis das últimas cestas na quadra. Tudo com os
 * dados ESPN que o site já busca. O painel fica fora da tela do jogo,
 * então a atualização de 1s atualiza os números sem fechar o painel. */

function findPlayer(id) {
  for (const group of state.gameDetail?.boxscore || []) {
    const p = group.athletes.find((a) => a.id === String(id));
    if (p) return { ...p, teamAbbr: group.team.abbr, teamName: group.team.name };
  }
  return null;
}

function openSheet(sheet) {
  state.sheet = sheet;
  renderSheet(false);
  $('#sheetBackdrop').classList.remove('hidden');
  document.body.classList.add('sheet-open');
}
function closeSheet() {
  state.sheet = null;
  const bd = $('#sheetBackdrop');
  if (bd) bd.classList.add('hidden');
  document.body.classList.remove('sheet-open');
}

function statGrid(items) {
  return `<div class="stat-grid">${items.map(([label, value]) => `
    <div class="stat-box"><strong>${esc(value)}</strong><span>${esc(label)}</span></div>`).join('')}</div>`;
}

function playerSheetHtml(p) {
  const form = state.gameDetail.playerForm?.[p.id];
  return `
    <div class="sheet-head">
      <img class="sheet-photo" src="${esc(p.headshot)}" alt="" decoding="async" onerror="this.style.visibility='hidden'" />
      <div>
        <h3>${esc(p.name)}</h3>
        <p class="muted small">${esc(p.teamName || p.teamAbbr)} · ${esc(p.jersey)} · ${esc(POSITION_PT[p.position] || p.position)}${p.starter ? ' · Titular' : ''}${p.active && !p.didNotPlay ? ' · em quadra agora' : ''}</p>
      </div>
      ${ratingBadge(p.rating)}
    </div>
    <h4>Números neste jogo</h4>
    ${statGrid([['PTS', p.pts], ['REB', p.reb], ['AST', p.ast], ['MIN', p.minutes || '-'],
      ['FG', p.fg || '-'], ['3PT', p.three || '-'], ['FT', p.ft || '-'], ['STL', p.stl],
      ['BLK', p.blk], ['TO', p.to], ['+/-', p.plusMinus]])}
    ${form ? `<h4>Médias nos últimos 5 jogos</h4>
      ${statGrid([['PTS', form.averages.pts], ['REB', form.averages.reb], ['AST', form.averages.ast]])}
      ${form.games.map((m) => `
        <div class="mini-game"><span>${esc(m.result)} vs ${esc(m.opponent)}
          <span class="muted small">${esc(formatDateTime(m.date))}</span></span>
          <span>${m.pts} pts · ${m.reb} reb · ${m.ast} ast</span></div>`).join('')}`
    : '<p class="muted small">Médias dos últimos 5 jogos aparecem pros principais jogadores de cada time.</p>'}
    <button class="tool-btn sheet-action" id="sheetCompare">Comparar com outro jogador</button>`;
}

function teamSheetHtml(side) {
  const d = state.gameDetail;
  const g = d.game;
  const team = side === 'home' ? g.home : g.away;
  const lastFive = (side === 'home' ? d.lastFive.home : d.lastFive.away) || [];
  const formGroup = (d.formPlayers || []).find((x) => x.team.id === team.id)
    || (d.formPlayers || [])[side === 'home' ? 1 : 0];
  const injuries = (d.injuries || []).find((t) => t.team === team.name);
  return `
    <div class="sheet-head">
      <img class="sheet-logo" src="${esc(team.logo)}" alt="" decoding="async" onerror="this.style.visibility='hidden'" />
      <div>
        <h3>${esc(team.name)}</h3>
        <p class="muted small">Campanha: ${esc(team.record || '-')} · neste jogo: ${esc(team.score)} pts</p>
      </div>
    </div>
    ${lastFive.length ? `<h4>Últimos 5 jogos</h4>
      ${lastFive.map((m) => `
        <div class="mini-game"><span><span class="${m.won ? 'win' : 'loss'}">${m.won ? 'V' : 'D'}</span>
          ${m.home ? 'vs' : '@'} ${esc(m.opponent)}
          <span class="muted small">${esc(formatDateTime(m.date))}</span></span>
          <strong>${esc(m.scoreFor)} - ${esc(m.scoreAgainst)}</strong></div>`).join('')}` : ''}
    ${formGroup?.players?.length ? `<h4>Principais jogadores · médias últimos 5</h4>
      ${formGroup.players.filter((p) => d.playerForm[p.id]).map((p) => {
        const f = d.playerForm[p.id];
        return `<div class="form-row tappable" data-sheet-player="${esc(p.id)}">
          <img class="avatar" src="${esc(p.headshot)}" alt="" loading="lazy" decoding="async" onerror="this.style.visibility='hidden'" />
          <div><strong>${esc(p.shortName || p.name)}</strong><div class="muted small">toque pra abrir a ficha</div></div>
          <strong>${f.averages.pts} pts · ${f.averages.reb} reb · ${f.averages.ast} ast</strong>
        </div>`;
      }).join('')}` : ''}
    ${injuries?.players?.length ? `<h4>Desfalques</h4>
      ${injuries.players.map((p) => `
        <div class="injury-row">
          <img class="avatar" src="${esc(p.headshot)}" alt="" loading="lazy" decoding="async" onerror="this.style.visibility='hidden'" />
          <div><strong>${esc(p.name)}</strong><div class="muted small">${esc(p.detail)}</div></div>
          ${statusBadge(p.status)}
        </div>`).join('')}` : ''}
    <button class="tool-btn sheet-action" id="sheetTeamTable">Ver jogadores na tabela de pontuação</button>`;
}

function compareSheetHtml(ids) {
  const [a, b] = ids.map(findPlayer);
  if (!a || !b) return '<p class="empty">Jogadores não encontrados agora.</p>';
  const metrics = [['NOTA', (p) => p.rating ?? 0, (p) => (p.rating == null ? '-' : p.rating.toFixed(1).replace('.', ','))],
    ['PTS', (p) => p.pts], ['REB', (p) => p.reb], ['AST', (p) => p.ast],
    ['STL', (p) => p.stl], ['BLK', (p) => p.blk], ['TO', (p) => p.to], ['+/-', (p) => p.plusMinus]];
  const head = (p) => `<div class="compare-player">
      <img class="sheet-photo" src="${esc(p.headshot)}" alt="" decoding="async" onerror="this.style.visibility='hidden'" />
      <strong>${esc(p.shortName || p.name)}</strong>
      <span class="muted small">${esc(p.teamAbbr)} · ${esc(POSITION_PT[p.position] || p.position)}</span>
    </div>`;
  return `
    <h3 class="sheet-title">Comparando neste jogo</h3>
    <div class="compare-head">${head(a)}<span class="compare-vs">x</span>${head(b)}</div>
    ${metrics.map(([label, get, fmt]) => {
      const va = get(a); const vb = get(b);
      const total = Math.abs(va) + Math.abs(vb);
      const pct = total ? Math.round((Math.abs(va) / total) * 100) : 50;
      return `<div class="compare-block">
        <div class="compare-row">
          <span class="left">${esc(fmt ? fmt(a) : va)}</span>
          <span class="label">${label}</span>
          <span class="right">${esc(fmt ? fmt(b) : vb)}</span>
        </div>
        <div class="compare-bars" aria-hidden="true"><span style="width:${pct}%"></span></div>
      </div>`;
    }).join('')}`;
}

let lastSheetSignature = '';
function renderSheet(keepScroll) {
  if (!state.sheet || !state.gameDetail) return;
  if (keepScroll) {
    const sig = `${state.sheet.type}|${state.sheet.id}|${boxscoreHash(state.gameDetail)}|${Object.keys(state.gameDetail.playerForm || {}).length}|${state.gameDetail.extrasPending ? 1 : 0}`;
    if (sig === lastSheetSignature) return;
    lastSheetSignature = sig;
  } else lastSheetSignature = '';
  const box = $('#sheetContent');
  const sheetEl = $('#sheetBox');
  const scroll = keepScroll ? sheetEl.scrollTop : 0;
  const { type, id } = state.sheet;
  if (type === 'player') {
    const p = findPlayer(id);
    box.innerHTML = p ? playerSheetHtml(p) : '<p class="empty">Jogador não encontrado agora.</p>';
    const btn = $('#sheetCompare');
    if (btn) btn.addEventListener('click', () => {
      state.compareMode = true;
      state.compareIds = [String(id)];
      state.gameTab = 'score';
      closeSheet();
      renderGameDetail(true);
    });
  } else if (type === 'team') {
    box.innerHTML = teamSheetHtml(id);
    box.querySelectorAll('[data-sheet-player]').forEach((row) => {
      row.addEventListener('click', () => openSheet({ type: 'player', id: row.dataset.sheetPlayer }));
    });
    const btn = $('#sheetTeamTable');
    if (btn) btn.addEventListener('click', () => {
      state.teamFilter = id;
      state.gameTab = 'score';
      closeSheet();
      renderGameDetail(true);
    });
  } else if (type === 'compare') {
    box.innerHTML = compareSheetHtml(String(id).split(','));
  }
  sheetEl.scrollTop = scroll;
}

/* Gráfico de evolução do placar, quarto a quarto (acumulado).
 * Toque num ponto pra ver o placar daquele quarto. */
function evolutionCard(d) {
  const g = d.game;
  const periods = Math.max(g.away.linescores.length, g.home.linescores.length);
  if (g.status.state === 'pre' || !periods) return '';
  const cumulative = (team) => {
    let total = 0;
    return [0, ...Array.from({ length: periods }, (_, i) => (total += Number(team.linescores[i] || 0)))];
  };
  const awayPts = cumulative(g.away);
  const homePts = cumulative(g.home);
  const max = Math.max(...awayPts, ...homePts, 10);
  const W = 640; const H = 240; const padX = 46; const padTop = 26; const padBottom = 36;
  const x = (i) => padX + (i / periods) * (W - padX * 2);
  const y = (v) => H - padBottom - (v / max) * (H - padTop - padBottom);
  const line = (pts, cls) => `<polyline class="evo-line ${cls}" points="${pts.map((v, i) => `${x(i)},${y(v)}`).join(' ')}" />`;
  const dots = (pts, team, cls) => pts.map((v, i) => {
    const label = i === 0 ? 'Início' : (i <= 4 ? `Q${i}` : `Pror.${i - 4}`);
    return `<circle class="evo-dot ${cls}" cx="${x(i)}" cy="${y(v)}" r="13"
      data-chart-tip="${esc(team.abbr)} · ${label}: ${v} pts acumulados"><title>${esc(team.abbr)} ${label}: ${v}</title></circle>
      <text class="evo-value" x="${x(i)}" y="${y(v) - 16}" text-anchor="middle">${i === 0 ? '' : v}</text>`;
  }).join('');
  const labels = Array.from({ length: periods + 1 }, (_, i) =>
    `<text class="evo-label" x="${x(i)}" y="${H - 12}" text-anchor="middle">${i === 0 ? 'Início' : (i <= 4 ? `Q${i}` : `Pror.${i - 4}`)}</text>`).join('');
  return `<div class="card">
    <h3>Evolução do placar</h3>
    <div class="evo-legend">
      <span><i class="evo-key away"></i>${esc(g.away.abbr)} ${esc(g.away.score)}</span>
      <span><i class="evo-key home"></i>${esc(g.home.abbr)} ${esc(g.home.score)}</span>
    </div>
    <svg class="evo-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Gráfico de evolução do placar por quarto">
      ${line(awayPts, 'away')}${line(homePts, 'home')}
      ${dots(awayPts, g.away, 'away')}${dots(homePts, g.home, 'home')}
      ${labels}
    </svg>
    <p class="muted small" id="chartTip" style="margin:6px 0 0">${esc(state.chartTip || 'Toque num ponto do gráfico pra ver o placar do quarto.')}</p>
  </div>`;
}

/* Pontos das últimas cestas na quadra (coordenada real da ESPN). */
function shotDots(d, g) {
  const shots = (d.plays || []).filter((p) => p.scoring && p.coordinate).slice(0, 12);
  return shots.map((p, i) => {
    const side = p.teamId === g.home.id ? 'right' : 'left';
    const cy = Math.max(35, Math.min(465, (p.coordinate.x / 50) * 500));
    const dist = Math.max(25, Math.min(445, p.coordinate.y * 10));
    const cx = side === 'left' ? dist : 940 - dist;
    const selected = state.selectedPlayId === p.id;
    return `<circle class="shot-dot ${side} ${i === 0 ? 'latest' : ''} ${selected ? 'selected' : ''}"
      cx="${cx}" cy="${cy}" r="${selected ? 20 : 15}" data-court-play="${esc(p.id)}" />`;
  }).join('');
}

function selectedPlayInfo(d) {
  if (!state.selectedPlayId) return '';
  const p = (d.plays || []).find((x) => x.id === state.selectedPlayId);
  if (!p) return '';
  return `<p class="shot-info">${p.period > 4 ? `Pror.${p.period - 4}` : `Q${p.period}`} ${esc(p.clock)} — ${esc(p.text)}${p.scoreAway != null ? ` <strong>(${esc(p.scoreAway)} - ${esc(p.scoreHome)})</strong>` : ''}</p>`;
}

/* ---------------- Navegação e atualização automática ---------------- */
function showView(name) {
  ['games', 'standings', 'leaders', 'injuries', 'news', 'game'].forEach((v) => {
    $(`#view-${v}`).classList.toggle('hidden', v !== name);
  });
  // Na tela do jogo, some a barra principal (Jogos, Tabela, Estatísticas,
  // Desfalques, Notícias): fica só o jogo aberto e as abas dele. Ao voltar
  // pros jogos (ou pra qualquer outra seção), a barra reaparece.
  $('#mainTabs').classList.toggle('hidden', name === 'game');
  document.querySelectorAll('#mainTabs button').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === name);
  });
  state.tab = name;
}

function startPolling() {
  clearInterval(state.timer);
  state.timer = setInterval(async () => {
    // A cada 1 segundo, mas sem empilhar: se a busca anterior ainda não
    // voltou (internet lenta), espera ela terminar antes de buscar de novo.
    if (document.hidden || state.refreshing) return;
    state.refreshing = true;
    try {
      if (state.tab === 'games' && state.dayOffset === 0) await loadGames();
      else if (state.tab === 'game') await loadGameDetail();
    } finally {
      state.refreshing = false;
    }
  }, 1000);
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

/* Enquanto o dedo arrasta a tela do jogo (rolando a tabela pro lado ou a
 * página pra baixo), segura a atualização de 1s pra ela não brigar com o
 * gesto nem zerar a rolagem. Toque simples não segura nada. */
(function holdRenderWhileDragging() {
  const box = $('#gameDetail');
  let startX = 0; let startY = 0; let down = false;
  box.addEventListener('pointerdown', (e) => { down = true; startX = e.clientX; startY = e.clientY; });
  box.addEventListener('pointermove', (e) => {
    if (down && (Math.abs(e.clientX - startX) > 8 || Math.abs(e.clientY - startY) > 8)) {
      draggingGame = true;
    }
  });
  const release = () => {
    down = false;
    if (!draggingGame) return;
    draggingGame = false;
    if (pendingGameRender) { pendingGameRender = false; renderGameDetail(); }
  };
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);
}());

$('#sheetClose').addEventListener('click', closeSheet);
$('#sheetBackdrop').addEventListener('click', (e) => {
  if (e.target.id === 'sheetBackdrop') closeSheet();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });

/* Fundo com efeito leve (v5): aparelho fraco ganha versão lite (sem
 * brilho seguindo o toque, blobs parados), o brilho só atualiza a cada
 * ~90ms e tudo pausa enquanto a página rola ou a aba está escondida. */
(function bgFx() {
  const fraco = (navigator.hardwareConcurrency || 8) <= 4
    || (navigator.deviceMemory || 8) <= 4;
  if (fraco) document.body.classList.add('lite');
  let scrollTimer = null;
  window.addEventListener('scroll', () => {
    document.body.classList.add('bg-paused');
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      if (!document.hidden) document.body.classList.remove('bg-paused');
    }, 160);
  }, { passive: true });
  document.addEventListener('visibilitychange', () => {
    document.body.classList.toggle('bg-paused', document.hidden);
  });
  if (fraco || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  let raf = null;
  let ultimo = 0;
  const move = (x, y) => {
    const agora = performance.now();
    if (raf || agora - ultimo < 90) return;
    ultimo = agora;
    raf = requestAnimationFrame(() => {
      raf = null;
      document.documentElement.style.setProperty('--mx', `${x}px`);
      document.documentElement.style.setProperty('--my', `${y}px`);
    });
  };
  window.addEventListener('pointermove', (e) => move(e.clientX, e.clientY), { passive: true });
  window.addEventListener('pointerdown', (e) => move(e.clientX, e.clientY), { passive: true });
}());

loadGames();
startPolling();

/* Pré-carrega as outras abas em segundo plano (uma por vez, com folga),
 * pra troca de aba ser instantânea. Só guarda os dados; não muda a tela. */
(function prefetchTabs() {
  const jobs = [
    ['standings', '/api/standings', (d) => { state.standings = d.conferences; }],
    ['leaders', '/api/leaders', (d) => { state.leaders = d.categories; }],
    ['injuries', '/api/injuries', (d) => { state.injuries = d.teams; }],
    ['news', '/api/news', (d) => { state.news = d.articles; }],
  ];
  let i = 0;
  const next = () => {
    if (i >= jobs.length) return;
    const [key, path, save] = jobs[i];
    i += 1;
    if (state[key]) return next();
    api(path).then((d) => { if (!state[key]) save(d); }).catch(() => {})
      .finally(() => setTimeout(next, 600));
  };
  if ('requestIdleCallback' in window) requestIdleCallback(() => setTimeout(next, 1200), { timeout: 4000 });
  else setTimeout(next, 2500);
}());

/* Presença silenciosa: avisa o servidor que este navegador está com o
 * site aberto, para o admin ver quantos estão online. Não mostra nada
 * na tela e não manda nenhum dado pessoal — só um ID aleatório gerado
 * aqui e guardado neste navegador. */
(function presencePing() {
  let visitorId = '';
  try {
    visitorId = localStorage.getItem('nba-visitor-id') || '';
    if (!visitorId) {
      visitorId = (window.crypto?.randomUUID
        ? window.crypto.randomUUID()
        : `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`)
        .replace(/[^A-Za-z0-9_-]/g, '');
      localStorage.setItem('nba-visitor-id', visitorId);
    }
  } catch {
    // Sem localStorage (aba anônima etc.): usa um ID só desta visita.
    visitorId = `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
  }
  const ping = () => {
    if (document.hidden) return;
    fetch('/api/presence', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: visitorId }),
      keepalive: true,
    }).catch(() => { /* presença é opcional: nunca quebra o site */ });
  };
  ping();
  setInterval(ping, 10000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) ping(); });
}());
