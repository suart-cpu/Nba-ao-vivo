'use strict';

/*
 * NBA Ao Vivo — servidor único (Express).
 * Serve o front-end estático (index.html, styles.css e app.js na raiz
 * do repositório ou na pasta public/, os dois jeitos funcionam) e rotas
 * /api/* que buscam os dados públicos da ESPN com cache curto, para
 * vários amigos poderem acessar ao mesmo tempo sem estourar limite de
 * requisições. Sem banco de dados e sem nenhuma chave/senha.
 */

const fs = require('fs');
const path = require('path');
const express = require('express');

const app = express();
const PORT = process.env.PORT || 3000;

const ESPN = 'https://site.web.api.espn.com/apis/site/v2/sports/basketball/nba';
const ESPN_V2 = 'https://site.web.api.espn.com/apis/v2/sports/basketball/nba';
const ESPN_COMMON = 'https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba';

app.disable('x-powered-by');
// Front-end na raiz do repositório (sem pasta) ou na pasta public/:
// os dois jeitos funcionam, para facilitar subir pelo celular.
// Arquivo vazio/quase vazio (ex.: criado sem conteúdo pelo editor do
// GitHub) é ignorado, para nunca servir uma página em branco.
function arquivoFront(arquivo) {
  for (const alvo of [path.join(__dirname, arquivo), path.join(__dirname, 'public', arquivo)]) {
    try {
      if (fs.statSync(alvo).size > 200) return alvo;
    } catch { /* arquivo não existe: tenta o próximo */ }
  }
  return null;
}
for (const arquivo of ['index.html', 'styles.css', 'app.js']) {
  app.get('/' + arquivo, (req, res, next) => {
    const alvo = arquivoFront(arquivo);
    if (!alvo) return next();
    // HTML sem cache (para atualização aparecer na hora); JS/CSS com
    // cache curto e versão no endereço (?v=N) para furar o cache.
    res.set('Cache-Control', arquivo === 'index.html' ? 'no-cache' : 'public, max-age=3600');
    res.sendFile(alvo);
  });
}
// A raiz "/" sempre serve o index.html válido (raiz primeiro). Sem isto,
// o express.static serviria um public/index.html vazio e a tela ficaria
// em branco mesmo com os arquivos certos na raiz.
app.get('/', (req, res, next) => {
  const alvo = arquivoFront('index.html');
  if (!alvo) return next();
  res.set('Cache-Control', 'no-cache');
  res.sendFile(alvo);
});
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h', index: false }));

/* ------------------------------------------------------------------ */
/* Cache curto + junção de requisições iguais ao mesmo tempo           */
/* ------------------------------------------------------------------ */
const cache = new Map(); // url -> { expiresAt, data, promise }

async function fetchJson(url, ttlMs) {
  const now = Date.now();
  const hit = cache.get(url);
  if (hit && hit.data !== undefined && hit.expiresAt > now) return hit.data;
  if (hit && hit.promise) return hit.promise;

  const promise = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; NBA-Ao-Vivo/1.0)',
          Accept: 'application/json',
        },
      });
      if (!res.ok) throw new Error(`ESPN respondeu ${res.status}`);
      const data = await res.json();
      cache.set(url, { data, expiresAt: Date.now() + ttlMs });
      return data;
    } catch (err) {
      // Se a ESPN falhar, devolve o último dado bom que tiver em cache.
      const stale = cache.get(url);
      if (stale && stale.data !== undefined) return stale.data;
      throw err;
    } finally {
      clearTimeout(timer);
      const entry = cache.get(url);
      if (entry && entry.promise === promise) delete entry.promise;
    }
  })();

  cache.set(url, { ...(hit || {}), promise });
  return promise;
}

const TTL = {
  live: 800, // placar e detalhe do jogo: cache de 0,8s (a tela atualiza a cada 1s; requisições iguais simultâneas são juntadas numa só)
  medium: 60 * 1000, // tabela, notícias, desfalques, líderes
  long: 10 * 60 * 1000, // últimos jogos e médias recentes dos jogadores
};

/* ------------------------------------------------------------------ */
/* Ajudantes                                                           */
/* ------------------------------------------------------------------ */
const num = (v) => {
  // Na ESPN o placar às vezes vem como objeto { value, displayValue }
  // (calendário do time e confrontos) e às vezes como texto (placar ao vivo).
  const bruto = v && typeof v === 'object' ? (v.value ?? v.displayValue) : v;
  const n = parseFloat(String(bruto ?? '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
};

// Placar sempre como texto simples, nunca como objeto.
const scoreText = (v) => {
  if (v == null) return '';
  if (typeof v === 'object') return String(v.displayValue ?? v.value ?? '');
  return String(v);
};

function teamOf(competitor) {
  const t = competitor?.team || {};
  return {
    id: String(t.id || ''),
    name: t.displayName || t.name || 'Time',
    short: t.shortDisplayName || t.name || '',
    abbr: t.abbreviation || '',
    logo: t.logo || t.logos?.[0]?.href || '',
    color: t.color ? `#${t.color}` : '#888',
    score: scoreText(competitor?.score),
    record: competitor?.records?.find((r) => r.type === 'total')?.summary || competitor?.records?.[0]?.summary || '',
    homeAway: competitor?.homeAway || '',
    winner: Boolean(competitor?.winner),
    timeoutsRemaining: competitor?.timeoutsRemaining ?? null,
    timeoutsUsed: competitor?.timeoutsUsed ?? null,
    fouls: competitor?.fouls?.teamFoulsCurrent ?? null,
    possession: Boolean(competitor?.possession),
    linescores: (competitor?.linescores || []).map((l) => scoreText(l?.value ?? l?.displayValue ?? l ?? '')),
  };
}

function statusOf(event) {
  // Formatos da ESPN: status.type.state (placar/calendário) ou
  // statusType.state + status como texto (confrontos da temporada).
  const s = event?.statusType
    || event?.competitions?.[0]?.status
    || (typeof event?.status === 'object' ? event.status : {});
  return {
    state: s.type?.state || s.state || (typeof event?.status === 'string' ? event.status : 'pre'), // pre | in | post
    detail: s.type?.shortDetail || s.type?.detail || s.shortDetail || s.detail || '',
    period: s.period || 0,
    clock: s.displayClock || '',
    completed: Boolean(s.type?.completed ?? s.completed),
  };
}

function gameOf(event) {
  const comp = event?.competitions?.[0] || {};
  // Nos confrontos da temporada os times vêm direto no evento, sem competitions.
  const competitors = comp.competitors || event?.competitors || [];
  const home = competitors.find((c) => c.homeAway === 'home') || competitors[0];
  const away = competitors.find((c) => c.homeAway === 'away') || competitors[1];
  return {
    id: String(event.id),
    date: event.date,
    name: event.name || '',
    status: statusOf(event),
    home: teamOf(home),
    away: teamOf(away),
    venue: comp.venue?.fullName || '',
    broadcasts: (comp.broadcasts || []).flatMap((b) => b.names || []),
  };
}

// Remove qualquer notícia de aposta/palpite/odds da lista.
const BETTING_WORDS = /\b(odds?|aposta|apostas|palpite|palpites|over\/under|spread|handicap|betting|bets?|wagers?|parlay|moneyline)\b/i;
function cleanNews(articles) {
  return (articles || [])
    .filter((a) => a && a.headline && !BETTING_WORDS.test(`${a.headline} ${a.description || ''}`))
    .map((a) => ({
      headline: a.headline,
      description: a.description || '',
      published: a.published || a.lastModified || '',
      image: a.images?.[0]?.url || '',
      link: a.links?.web?.href || a.links?.mobile?.href || '',
    }));
}

/* Tradução automática dos títulos de notícia em inglês para português.
 * As notícias dos times dentro do jogo vêm da ESPN dos EUA (em inglês);
 * a aba Notícias já vem em português da ESPN Brasil. Aqui só o título é
 * traduzido, o link continua o original. Se a tradução falhar, mostra o
 * título original. Resultado fica em cache para não traduzir de novo a
 * cada atualização de 1 segundo. */
const translationCache = new Map(); // título -> { text, expiresAt }

async function translateHeadline(text) {
  const original = String(text || '').trim();
  if (!original) return original;
  const hit = translationCache.get(original);
  if (hit && hit.expiresAt > Date.now()) return hit.text;
  // Até 2 tentativas: o serviço gratuito às vezes limita chamadas seguidas.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const url = 'https://translate.googleapis.com/translate_a/single'
        + `?client=gtx&sl=en&tl=pt-BR&dt=t&q=${encodeURIComponent(original)}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      let data;
      try {
        const res = await fetch(url, {
          signal: controller.signal,
          headers: {
            'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
            Accept: 'application/json',
          },
        });
        if (!res.ok) throw new Error(`Tradução respondeu ${res.status}`);
        data = await res.json();
      } finally {
        clearTimeout(timer);
      }
      const translated = (data?.[0] || []).map((seg) => seg?.[0] || '').join('').trim();
      if (!translated) throw new Error('Tradução vazia');
      translationCache.set(original, { text: translated, expiresAt: Date.now() + 24 * 60 * 60 * 1000 });
      return translated;
    } catch {
      if (attempt === 0) await new Promise((resolve) => { setTimeout(resolve, 600); });
    }
  }
  // Falhou: mostra o original e só tenta de novo depois de 5 minutos,
  // para não ficar chamando a tradução a cada 1 segundo.
  translationCache.set(original, { text: original, expiresAt: Date.now() + 5 * 60 * 1000 });
  return original;
}

async function translateNews(articles) {
  // Um título por vez (não em paralelo) para não estourar o limite do
  // serviço gratuito de tradução; depois fica tudo em cache.
  const list = articles || [];
  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    out.push(i < 10 ? { ...list[i], headline: await translateHeadline(list[i].headline) } : list[i]);
  }
  return out;
}

/* Tradução simples do lance a lance (mantém os nomes dos jogadores). */
const PLAY_TRANSLATIONS = [
  [/\bmakes\b/gi, 'acerta'],
  [/\bmisses\b/gi, 'erra'],
  [/\bthree point jumper\b/gi, 'arremesso de 3'],
  [/\bthree point shot\b/gi, 'arremesso de 3'],
  [/\btwo point shot\b/gi, 'arremesso de 2'],
  [/\bjump shot\b/gi, 'arremesso'],
  [/\bfree throw\b/gi, 'lance livre'],
  [/\blayup\b/gi, 'bandeja'],
  [/\bdunk\b/gi, 'enterrada'],
  [/\bdriving\b/gi, 'infiltrando,'],
  [/\bpullup\b/gi, 'parando e arremessando,'],
  [/\bstep back\b/gi, 'step-back'],
  [/\bfadeaway\b/gi, 'fadeaway'],
  [/\bhook shot\b/gi, 'gancho'],
  [/\btip shot\b/gi, 'tapinha'],
  [/\bdefensive rebound\b/gi, 'rebote defensivo'],
  [/\boffensive rebound\b/gi, 'rebote ofensivo'],
  [/\brebound\b/gi, 'rebote'],
  [/\bassist\b/gi, 'assistência'],
  [/\bsteal\b/gi, 'roubo de bola'],
  [/\bblock\b/gi, 'toco'],
  [/\bturnover\b/gi, 'perde a bola'],
  [/\bfoul\b/gi, 'falta'],
  [/\bpersonal foul\b/gi, 'falta pessoal'],
  [/\bshooting foul\b/gi, 'falta no arremesso'],
  [/\btechnical foul\b/gi, 'falta técnica'],
  [/\bflagrant foul\b/gi, 'falta flagrante'],
  [/\bsubstitution\b/gi, 'substituição'],
  [/\benters the game for\b/gi, 'entra no lugar de'],
  [/\btimeout\b/gi, 'tempo pedido'],
  [/\bout of bounds\b/gi, 'bola fora'],
  [/\bjump ball\b/gi, 'bola ao alto'],
  [/\bviolation\b/gi, 'violação'],
  [/\btraveling\b/gi, 'andou com a bola'],
  [/\bgoaltending\b/gi, 'interferência'],
  [/\bend of the\b/gi, 'fim do'],
  [/\bstart of the\b/gi, 'começo do'],
  [/\bquarter\b/gi, 'quarto'],
  [/\bhalf\b/gi, 'tempo'],
  [/\bovertime\b/gi, 'prorrogação'],
  [/\b1st\b/gi, '1º'],
  [/\b2nd\b/gi, '2º'],
  [/\b3rd\b/gi, '3º'],
  [/\b4th\b/gi, '4º'],
  [/\bwon the tip\b/gi, 'venceu a bola ao alto'],
  [/\blost ball\b/gi, 'bola perdida'],
  [/\bdouble dribble\b/gi, 'dois dribles'],
  [/\bshot clock\b/gi, 'relógio de arremesso'],
  [/\b alley oop\b/gi, ' alley-oop'],
];
function translatePlay(text) {
  let out = String(text || '');
  for (const [re, pt] of PLAY_TRANSLATIONS) out = out.replace(re, pt);
  return out;
}

/* Nota do jogador calculada dos números do jogo (não é nota de outro site). */
function rating(stats) {
  if (!stats || stats.minutes === '0' || stats.minutes === '' || stats.minutes == null) return null;
  const value =
    6 +
    stats.pts * 0.08 +
    stats.reb * 0.06 +
    stats.ast * 0.08 +
    stats.stl * 0.15 +
    stats.blk * 0.15 -
    stats.to * 0.12 +
    stats.plusMinus * 0.02;
  return Math.max(4, Math.min(10, Math.round(value * 10) / 10));
}

function statIndex(names, wanted) {
  return (names || []).findIndex((n) => wanted.includes(String(n).toLowerCase()));
}

function parseBoxscore(summary) {
  const players = summary?.boxscore?.players || [];
  return players.map((group) => {
    const statsBlock = group.statistics?.[0] || {};
    const names = statsBlock.names || statsBlock.labels || [];
    const idx = {
      min: statIndex(names, ['min', 'minutes']),
      pts: statIndex(names, ['pts', 'points']),
      reb: statIndex(names, ['reb', 'rebounds', 'totreb']),
      ast: statIndex(names, ['ast', 'assists']),
      stl: statIndex(names, ['stl', 'steals']),
      blk: statIndex(names, ['blk', 'blocks']),
      to: statIndex(names, ['to', 'turnovers']),
      fg: statIndex(names, ['fg', 'fieldgoalsmade-fieldgoalsattempted']),
      three: statIndex(names, ['3pt', 'threepointfieldgoalsmade-threepointfieldgoalsattempted']),
      ft: statIndex(names, ['ft', 'freethrowsmade-freethrowsattempted']),
      plusMinus: statIndex(names, ['+/-', 'plusminus']),
    };
    const athletes = (statsBlock.athletes || []).map((row) => {
      const s = row.stats || [];
      const get = (i) => (i >= 0 ? s[i] : undefined);
      const parsed = {
        minutes: get(idx.min) ?? '',
        pts: num(get(idx.pts)),
        reb: num(get(idx.reb)),
        ast: num(get(idx.ast)),
        stl: num(get(idx.stl)),
        blk: num(get(idx.blk)),
        to: num(get(idx.to)),
        fg: get(idx.fg) || '',
        three: get(idx.three) || '',
        ft: get(idx.ft) || '',
        plusMinus: num(get(idx.plusMinus)),
      };
      const a = row.athlete || {};
      return {
        id: String(a.id || ''),
        name: a.displayName || a.shortName || 'Jogador',
        shortName: a.shortName || a.displayName || '',
        jersey: a.jersey || '',
        position: a.position?.abbreviation || '',
        headshot: a.headshot?.href || '',
        starter: Boolean(row.starter),
        active: Boolean(row.active),
        didNotPlay: Boolean(row.didNotPlay),
        reason: row.reason || '',
        ...parsed,
        rating: row.didNotPlay ? null : rating(parsed),
      };
    });
    return {
      team: {
        id: String(group.team?.id || ''),
        name: group.team?.displayName || '',
        abbr: group.team?.abbreviation || '',
        logo: group.team?.logo || group.team?.logos?.[0]?.href || '',
      },
      athletes,
      totals: statsBlock.totals || [],
      labels: statsBlock.labels || names,
    };
  });
}

function parseTeamStats(summary) {
  const teams = summary?.boxscore?.teams || [];
  return teams.map((t) => ({
    id: String(t.team?.id || ''),
    name: t.team?.displayName || '',
    abbr: t.team?.abbreviation || '',
    logo: t.team?.logo || t.team?.logos?.[0]?.href || '',
    statistics: (t.statistics || []).map((s) => ({
      name: s.name || '',
      label: s.label || s.displayName || s.name || '',
      value: s.displayValue ?? s.value ?? '',
    })),
  }));
}

function parseInjuries(raw) {
  // Formato da liga: { injuries: [{ id, displayName, logo, injuries: [...] }] }
  const groups = raw?.injuries || [];
  return groups.map((g) => ({
    teamId: String(g.id || ''),
    team: g.displayName || g.name || '',
    logo: g.logo || '',
    players: (g.injuries || []).map((i) => ({
      name: i.athlete?.displayName || i.athlete?.shortName || 'Jogador',
      position: i.athlete?.position?.abbreviation || '',
      headshot: i.athlete?.headshot?.href || '',
      status: i.status || '',
      detail: i.details?.detail || i.details?.type || i.type || '',
      returnDate: i.details?.returnDate || '',
      comment: i.longComment || i.shortComment || '',
    })),
  })).filter((g) => g.players.length);
}

function parseGameInjuries(summary) {
  // Formato do resumo do jogo: { injuries: [{ team, injuries: [...] }] }
  const groups = summary?.injuries || [];
  return groups.map((g) => ({
    teamId: String(g.team?.id || ''),
    team: g.team?.displayName || '',
    logo: g.team?.logo || g.team?.logos?.[0]?.href || '',
    players: (g.injuries || []).map((i) => ({
      name: i.athlete?.displayName || i.athlete?.shortName || 'Jogador',
      position: i.athlete?.position?.abbreviation || '',
      headshot: i.athlete?.headshot?.href || '',
      status: i.status || '',
      detail: i.details?.detail || i.details?.type || i.type || '',
      returnDate: i.details?.returnDate || '',
    })),
  }));
}

/* Últimos 5 jogos de um time (resultados já encerrados). */
async function lastFiveGames(teamId) {
  if (!teamId) return [];
  try {
    const data = await fetchJson(`${ESPN}/teams/${teamId}/schedule`, TTL.long);
    const events = data?.events || [];
    return events
      .filter((e) => e.competitions?.[0]?.status?.type?.completed)
      .slice(-5)
      .reverse()
      .map((e) => {
        const g = gameOf(e);
        const mine = g.home.id === String(teamId) ? g.home : g.away;
        const other = g.home.id === String(teamId) ? g.away : g.home;
        return {
          id: g.id,
          date: g.date,
          opponent: other.name,
          opponentAbbr: other.abbr,
          opponentLogo: other.logo,
          home: g.home.id === String(teamId),
          scoreFor: mine.score,
          scoreAgainst: other.score,
          won: num(mine.score) > num(other.score),
        };
      });
  } catch {
    return [];
  }
}

/* Médias do jogador nos últimos 5 jogos (gamelog da ESPN). */
async function playerRecentForm(athleteId) {
  if (!athleteId) return null;
  try {
    const data = await fetchJson(`${ESPN_COMMON}/athletes/${athleteId}/gamelog`, TTL.long);
    const labels = data?.labels || data?.names || [];
    const idx = {
      pts: statIndex(labels, ['pts', 'points']),
      reb: statIndex(labels, ['reb', 'rebounds']),
      ast: statIndex(labels, ['ast', 'assists']),
      min: statIndex(labels, ['min', 'minutes']),
    };
    const rows = [];
    for (const season of data?.seasonTypes || []) {
      for (const cat of season.categories || []) {
        for (const ev of cat.events || []) {
          const stats = ev.stats || [];
          rows.push({
            date: ev.eventDate || data?.events?.[ev.eventId]?.gameDate || '',
            opponent: data?.events?.[ev.eventId]?.opponent?.abbreviation || '',
            result: data?.events?.[ev.eventId]?.gameResult || '',
            pts: num(stats[idx.pts]),
            reb: num(stats[idx.reb]),
            ast: num(stats[idx.ast]),
            min: num(stats[idx.min]),
          });
        }
      }
    }
    const last = rows.filter((r) => r.min > 0).slice(-5).reverse();
    if (!last.length) return null;
    const avg = (key) => Math.round((last.reduce((sum, r) => sum + r[key], 0) / last.length) * 10) / 10;
    return { games: last, averages: { pts: avg('pts'), reb: avg('reb'), ast: avg('ast') } };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Rotas da API                                                        */
/* ------------------------------------------------------------------ */
app.get('/api/health', (req, res) => res.json({ ok: true, app: 'nba-ao-vivo' }));

// Jogos de um dia: /api/games?date=YYYYMMDD (sem date = hoje)
app.get('/api/games', async (req, res) => {
  try {
    const date = /^\d{8}$/.test(req.query.date || '') ? req.query.date : '';
    const url = `${ESPN}/scoreboard?limit=50${date ? `&dates=${date}` : ''}`;
    const data = await fetchJson(url, TTL.live);
    res.json({
      date: date || null,
      games: (data?.events || []).map(gameOf),
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    res.status(502).json({ error: 'Não consegui buscar os jogos agora. Tenta de novo em instantes.' });
  }
});

// Detalhe de um jogo: /api/game/:id
app.get('/api/game/:id', async (req, res) => {
  try {
    const id = String(req.params.id).replace(/[^\d]/g, '');
    if (!id) return res.status(400).json({ error: 'Jogo inválido.' });
    const summary = await fetchJson(`${ESPN}/summary?event=${id}`, TTL.live);

    const headerComp = summary?.header?.competitions?.[0] || {};
    const fakeEvent = {
      id,
      date: headerComp.date || summary?.header?.season?.year,
      name: summary?.header?.name || '',
      status: headerComp.status,
      competitions: [headerComp],
    };
    const game = gameOf(fakeEvent);
    game.venue = summary?.gameInfo?.venue?.fullName || game.venue;
    game.broadcasts = (headerComp.broadcasts || []).flatMap((b) => b.names || b.media?.shortName || []);

    const boxscore = parseBoxscore(summary);
    // Coordenada do lance na ESPN: x = posição na largura da quadra (0 a 50),
    // y = distância da linha de fundo da cesta atacada. Valores absurdos
    // (sentinela) significam "sem coordenada". É o local do evento
    // (arremesso, rebote, falta), não rastreamento dos jogadores.
    const playCoordinate = (p) => {
      const c = p?.coordinate;
      if (!c || !Number.isFinite(c.x) || !Number.isFinite(c.y)) return null;
      if (c.x < 0 || c.x > 50 || c.y < -5 || c.y > 47) return null;
      return { x: c.x, y: c.y };
    };
    const rawPlays = summary?.plays || [];
    const plays = rawPlays.slice().reverse().map((p) => ({
      id: String(p.id || ''),
      period: p.period?.number || 0,
      clock: p.clock?.displayValue || '',
      text: translatePlay(p.text || ''),
      scoring: Boolean(p.scoringPlay),
      scoreAway: p.awayScore ?? null,
      scoreHome: p.homeScore ?? null,
      teamId: String(p.team?.id || ''),
      coordinate: playCoordinate(p),
      playerId: String(p.participants?.[0]?.athlete?.id || ''),
    }));

    // Jogadores em quadra agora (boxscore marca quem está ativo) e o
    // último lance com coordenada, para desenhar a quadra na aba Detalhes.
    const onCourtOf = (teamId) => {
      const group = boxscore.find((x) => x.team.id === String(teamId));
      return (group?.athletes || [])
        .filter((a) => a.active && !a.didNotPlay)
        .map((a) => ({
          id: a.id, name: a.name, shortName: a.shortName,
          jersey: a.jersey, position: a.position, headshot: a.headshot,
        }));
    };
    const nameById = new Map();
    for (const group of boxscore) {
      for (const a of group.athletes) if (a.id) nameById.set(a.id, a.shortName || a.name);
    }
    const lastRaw = [...rawPlays].reverse().find((p) => playCoordinate(p));
    const lastPlay = lastRaw ? {
      text: translatePlay(lastRaw.text || ''),
      period: lastRaw.period?.number || 0,
      clock: lastRaw.clock?.displayValue || '',
      teamId: String(lastRaw.team?.id || ''),
      playerId: String(lastRaw.participants?.[0]?.athlete?.id || ''),
      playerName: nameById.get(String(lastRaw.participants?.[0]?.athlete?.id || '')) || '',
      coordinate: playCoordinate(lastRaw),
    } : null;
    const court = {
      away: onCourtOf(game.away.id),
      home: onCourtOf(game.home.id),
      lastPlay,
    };

    // Últimos confrontos entre os dois times (série da temporada, já encerrados).
    const seasonSeries = (summary?.seasonseries || []).flatMap((s) => s.events || [])
      .filter((e) => String(e.id) !== id)
      .map((e) => gameOf(e))
      .filter((m) => m.status.completed);

    const [homeLastFive, awayLastFive] = await Promise.all([
      lastFiveGames(game.home.id),
      lastFiveGames(game.away.id),
    ]);

    // Médias recentes dos principais jogadores de cada time (até 6 por time).
    // Com o jogo rolando, os principais vêm da tabela de pontuação; antes do
    // jogo começar, vêm dos maiores pontuadores da temporada de cada time.
    const form = {};
    const formPlayers = [];
    const jobs = [];
    const addFormPlayer = (team, player) => {
      jobs.push(playerRecentForm(player.id).then((f) => { if (f) form[player.id] = f; }));
    };
    if (boxscore.some((group) => group.athletes.length)) {
      for (const group of boxscore) {
        const top = group.athletes
          .filter((a) => a.id && !a.didNotPlay)
          .sort((a, b) => b.pts - a.pts)
          .slice(0, 6);
        formPlayers.push({
          team: group.team,
          players: top.map((p) => ({ id: p.id, name: p.name, shortName: p.shortName, headshot: p.headshot })),
        });
        top.forEach((player) => addFormPlayer(group.team, player));
      }
    } else {
      try {
        const leadersUrl = `${ESPN_COMMON}/statistics/byathlete?limit=300&isqualified=true&sort=${encodeURIComponent('offensive.avgPoints:desc')}`;
        const leadersData = await fetchJson(leadersUrl, TTL.medium);
        const ABBR_ALIASES = {
          NY: ['NY', 'NYK'], GS: ['GS', 'GSW'], NO: ['NO', 'NOP'],
          WSH: ['WSH', 'WAS'], UTAH: ['UTAH', 'UTA'], SA: ['SA', 'SAS'],
        };
        for (const team of [game.away, game.home]) {
          const aliases = ABBR_ALIASES[team.abbr] || [team.abbr];
          const top = (leadersData?.athletes || [])
            .map((row) => row.athlete || {})
            .filter((a) => aliases.includes(a.teamShortName))
            .slice(0, 6)
            .map((a) => ({
              id: String(a.id || ''),
              name: a.displayName || '',
              shortName: a.shortName || a.displayName || '',
              headshot: a.headshot?.href || (a.id ? `https://a.espncdn.com/i/headshots/nba/players/full/${a.id}.png` : ''),
            }));
          formPlayers.push({
            team: { id: team.id, name: team.name, abbr: team.abbr, logo: team.logo },
            players: top,
          });
          top.forEach((player) => addFormPlayer(team, player));
        }
      } catch {
        // Sem médias recentes no pré-jogo; o resto do detalhe continua normal.
      }
    }
    await Promise.all(jobs);

    res.json({
      game,
      boxscore,
      court,
      teamStats: parseTeamStats(summary),
      plays,
      injuries: parseGameInjuries(summary),
      seasonSeries,
      lastFive: { home: homeLastFive, away: awayLastFive },
      playerForm: form,
      formPlayers,
      news: await translateNews(cleanNews(summary?.news?.articles || summary?.news || [])),
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    res.status(502).json({ error: 'Não consegui buscar esse jogo agora. Tenta de novo em instantes.' });
  }
});

// Tabela Leste/Oeste
app.get('/api/standings', async (req, res) => {
  try {
    const data = await fetchJson(`${ESPN_V2}/standings`, TTL.medium);
    const conferences = (data?.children || []).map((conf) => ({
      name: conf.name || conf.abbreviation || '',
      entries: (conf.standings?.entries || []).map((e) => {
        const stat = (name) => e.stats?.find((s) => s.name === name)?.displayValue ?? '';
        return {
          teamId: String(e.team?.id || ''),
          team: e.team?.displayName || '',
          abbr: e.team?.abbreviation || '',
          logo: e.team?.logos?.[0]?.href || e.team?.logo || '',
          wins: stat('wins'),
          losses: stat('losses'),
          winPercent: stat('winPercent'),
          gamesBehind: stat('gamesBehind'),
          streak: stat('streak'),
          home: stat('home'),
          road: stat('road'),
          lastTen: stat('lastTenGames'),
        };
      }),
    }));
    res.json({ conferences, updatedAt: new Date().toISOString() });
  } catch (err) {
    res.status(502).json({ error: 'Não consegui buscar a tabela agora.' });
  }
});

// Líderes da temporada (pontos, rebotes, assistências, roubos, tocos)
app.get('/api/leaders', async (req, res) => {
  try {
    const wanted = [
      { name: 'pointsPerGame', label: 'Pontos por jogo', sort: 'offensive.avgPoints', category: 'offensive', stat: 'avgPoints' },
      { name: 'reboundsPerGame', label: 'Rebotes por jogo', sort: 'general.avgRebounds', category: 'general', stat: 'avgRebounds' },
      { name: 'assistsPerGame', label: 'Assistências por jogo', sort: 'offensive.avgAssists', category: 'offensive', stat: 'avgAssists' },
      { name: 'stealsPerGame', label: 'Roubos por jogo', sort: 'defensive.avgSteals', category: 'defensive', stat: 'avgSteals' },
      { name: 'blocksPerGame', label: 'Tocos por jogo', sort: 'defensive.avgBlocks', category: 'defensive', stat: 'avgBlocks' },
    ];
    const categories = await Promise.all(wanted.map(async (w) => {
      const url = `${ESPN_COMMON}/statistics/byathlete?limit=10&isqualified=true&sort=${encodeURIComponent(`${w.sort}:desc`)}`;
      const data = await fetchJson(url, TTL.medium);
      const catDef = (data?.categories || []).find((c) => c.name === w.category);
      const statIdx = (catDef?.names || []).indexOf(w.stat);
      return {
        name: w.name,
        label: w.label,
        leaders: (data?.athletes || []).slice(0, 10).map((row) => {
          const a = row.athlete || {};
          const cat = (row.categories || []).find((c) => c.name === w.category);
          return {
            name: a.displayName || a.shortName || '',
            team: a.teamShortName || a.team?.abbreviation || '',
            headshot: a.headshot?.href || (a.id ? `https://a.espncdn.com/i/headshots/nba/players/full/${a.id}.png` : ''),
            value: statIdx >= 0 ? (cat?.totals?.[statIdx] ?? '') : '',
          };
        }).filter((l) => l.name),
      };
    }));
    res.json({ categories: categories.filter((c) => c.leaders.length), updatedAt: new Date().toISOString() });
  } catch (err) {
    res.status(502).json({ error: 'Não consegui buscar os líderes agora.' });
  }
});

// Notícias em português
app.get('/api/news', async (req, res) => {
  try {
    let data = await fetchJson(`${ESPN}/news?lang=pt&region=br&limit=30`, TTL.medium);
    let articles = cleanNews(data?.articles || []);
    if (!articles.length) {
      // Sem notícias em português: usa as em inglês, com título traduzido.
      data = await fetchJson(`${ESPN}/news?limit=30`, TTL.medium);
      articles = await translateNews(cleanNews(data?.articles || []));
    }
    res.json({ articles, updatedAt: new Date().toISOString() });
  } catch (err) {
    res.status(502).json({ error: 'Não consegui buscar as notícias agora.' });
  }
});

// Desfalques da liga inteira
app.get('/api/injuries', async (req, res) => {
  try {
    const data = await fetchJson(`${ESPN}/injuries`, TTL.medium);
    res.json({ teams: parseInjuries(data), updatedAt: new Date().toISOString() });
  } catch (err) {
    res.status(502).json({ error: 'Não consegui buscar os desfalques agora.' });
  }
});

// Qualquer outra rota devolve a página principal (site de página única).
app.get('*', (req, res) => {
  const alvo = arquivoFront('index.html');
  if (!alvo) return res.status(404).send('Página não encontrada.');
  res.set('Cache-Control', 'no-cache');
  res.sendFile(alvo);
});

app.listen(PORT, () => {
  console.log(`NBA Ao Vivo rodando na porta ${PORT}`);
});
