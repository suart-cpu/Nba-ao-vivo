'use strict';

/*
 * NBA Ao Vivo — servidor único (Express).
 * Serve o front-end estático (index.html, styles.css e app.js na raiz
 * do repositório ou na pasta public/, os dois jeitos funcionam) e rotas
 * /api/* que buscam os dados públicos da ESPN com cache curto, para
 * vários amigos poderem acessar ao mesmo tempo sem estourar limite de
 * requisições. Sem banco de dados. O site público não usa senha; só a
 * página separada do admin (/admin.html) pede o PIN definido na
 * variável de ambiente ADMIN_PIN. A presença online guarda só IDs
 * anônimos em memória por alguns segundos, sem dado pessoal.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const zlib = require('zlib');

const app = express();
const PORT = process.env.PORT || 3000;

const ESPN = 'https://site.web.api.espn.com/apis/site/v2/sports/basketball/nba';
const ESPN_V2 = 'https://site.web.api.espn.com/apis/v2/sports/basketball/nba';
const ESPN_COMMON = 'https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba';

app.disable('x-powered-by');
app.use(express.json({ limit: '1kb' }));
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
/* Compressão gzip (zlib do próprio Node, sem dependência nova):
 * JSON da API e arquivos estáticos vão bem menores pro celular. */
const gzipCache = new Map(); // arquivo -> { mtimeMs, size, body }
function aceitaGzip(req) { return /\bgzip\b/.test(req.headers['accept-encoding'] || ''); }
app.use((req, res, next) => {
  res.json = (obj) => {
    const texto = JSON.stringify(obj);
    if (aceitaGzip(req) && texto.length > 1024) {
      const corpo = zlib.gzipSync(texto);
      res.set({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' });
      return res.send(corpo);
    }
    res.set('Content-Type', 'application/json; charset=utf-8');
    return res.send(texto);
  };
  next();
});
function servirArquivo(req, res, alvo, arquivo) {
  const stat = fs.statSync(alvo);
  const etag = `"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
  // HTML sem cache (atualização aparece na hora); JS/CSS com ?v=N são
  // imutáveis (o endereço muda a cada versão), sem ?v= cache de 1h.
  const cacheControl = arquivo.endsWith('.html') ? 'no-cache'
    : req.query.v ? 'public, max-age=31536000, immutable'
    : 'public, max-age=3600';
  res.set({ 'Cache-Control': cacheControl, ETag: etag, Vary: 'Accept-Encoding' });
  if (req.headers['if-none-match'] === etag) return res.status(304).end();
  const tipo = arquivo.endsWith('.html') ? 'text/html; charset=utf-8'
    : arquivo.endsWith('.css') ? 'text/css; charset=utf-8'
    : 'application/javascript; charset=utf-8';
  res.set('Content-Type', tipo);
  if (aceitaGzip(req)) {
    let hit = gzipCache.get(alvo);
    if (!hit || hit.mtimeMs !== stat.mtimeMs || hit.size !== stat.size) {
      hit = { mtimeMs: stat.mtimeMs, size: stat.size, body: zlib.gzipSync(fs.readFileSync(alvo)) };
      gzipCache.set(alvo, hit);
    }
    res.set('Content-Encoding', 'gzip');
    return res.send(hit.body);
  }
  return res.sendFile(alvo);
}
for (const arquivo of ['index.html', 'styles.css', 'app.js', 'admin.html']) {
  app.get('/' + arquivo, (req, res, next) => {
    const alvo = arquivoFront(arquivo);
    if (!alvo) return next();
    return servirArquivo(req, res, alvo, arquivo);
  });
}
// A raiz "/" sempre serve o index.html válido (raiz primeiro).
app.get('/', (req, res, next) => {
  const alvo = arquivoFront('index.html');
  if (!alvo) return next();
  return servirArquivo(req, res, alvo, 'index.html');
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
  live: 1200, // placar e detalhe: cache de 1,2s (a tela atualiza a cada 1s; metade das buscas cai no cache e o dado atrasa no máximo ~1s, menos que o atraso da própria ESPN)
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
      .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
      .slice(0, 5)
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
      // Fora a pré-temporada: as médias são dos jogos oficiais recentes.
      // A ESPN manda os jogos do mais recente pro mais antigo, agrupados
      // por mês (dezembro, novembro, outubro...) e com a pré-temporada no
      // fim da lista — pegar os "últimos 5" da lista trazia outubro.
      const seasonName = `${season.displayName || ''} ${season.name || ''}`;
      if (/preseason|pré-temporada|pre-temporada/i.test(seasonName)) continue;
      for (const cat of season.categories || []) {
        if (/preseason|pré-temporada|pre-temporada/i.test(cat.displayName || cat.name || '')) continue;
        for (const ev of cat.events || []) {
          const stats = ev.stats || [];
          rows.push({
            eventId: String(ev.eventId || ''),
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
    // 5 jogos oficiais mais recentes, do mais recente pro mais antigo,
    // ordenando pela data de verdade (sem confiar na ordem da ESPN),
    // sem repetir o mesmo jogo e sem jogo futuro/sem minutos.
    const seen = new Set();
    const last = rows
      .filter((r) => {
        const when = Date.parse(r.date);
        if (!Number.isFinite(when) || when > Date.now() || r.min <= 0) return false;
        if (r.eventId && seen.has(r.eventId)) return false;
        if (r.eventId) seen.add(r.eventId);
        return true;
      })
      .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
      .slice(0, 5);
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
// versao: marcador para confirmar que o deploy novo entrou no ar
// (abrir /api/health e conferir). Subir este arquivo é o que corrige
// as datas antigas da aba Estatísticas e o visual novo com a tabela estável.
app.get('/api/health', (req, res) => res.json({ ok: true, app: 'nba-ao-vivo', versao: 'otimizado-v5' }));

/* ------------------------------------------------------------------ */
/* Presença online + sistema admin separado (sem banco, sem dados     */
/* pessoais)                                                           */
/* ------------------------------------------------------------------ */
// Cada navegador gera um ID aleatório e anônimo (guardado no próprio
// navegador) e manda um ping silencioso a cada 10 segundos. O servidor
// guarda em memória só esse ID, os horários e o aparelho/navegador de
// forma genérica (ex.: "Celular Android · Chrome"): quem não pinga há
// mais de 30 segundos sai da conta de online. Não guarda nome, IP,
// localização nem qualquer dado pessoal, e o site público não mostra
// contador nenhum. Quem vê os números é só o admin, na página separada
// /admin.html, protegida pelo PIN da variável de ambiente ADMIN_PIN.
// Como é memória, tudo zera quando o Render dorme ou reinicia.
const PRESENCE_WINDOW_MS = Math.min(
  5 * 60 * 1000,
  Math.max(1000, Number(process.env.PRESENCE_WINDOW_MS) || 30 * 1000),
);
const onlineVisitors = new Map(); // id anônimo -> { firstSeen, lastSeen, device }
const MAX_ONLINE_TRACKED = 10000;
const MAX_RECENT_ACCESSES = 100;
const recentAccesses = []; // { at, code, device } — mais novo primeiro

// "Hoje" no fuso de Manaus, para o total de acessos do dia virar à
// meia-noite de lá, não no fuso do servidor do Render.
function manausDayKey(now = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Manaus', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(now));
}
let accessDay = manausDayKey();
const visitorsToday = new Set(); // ids anônimos vistos hoje
let entrancesToday = 0; // entradas de hoje (voltar depois de sair conta de novo)

function rollAccessDay(now = Date.now()) {
  const today = manausDayKey(now);
  if (today !== accessDay) {
    accessDay = today;
    visitorsToday.clear();
    entrancesToday = 0;
  }
}

function pruneOnline(now = Date.now()) {
  for (const [id, visitor] of onlineVisitors) {
    if (now - visitor.lastSeen > PRESENCE_WINDOW_MS) onlineVisitors.delete(id);
  }
  return onlineVisitors.size;
}
// Limpeza periódica para a memória não guardar IDs velhos à toa.
setInterval(() => pruneOnline(), 30 * 1000).unref();

// Aparelho/navegador de forma genérica, a partir do User-Agent. Não
// identifica a pessoa: é só "Celular Android · Chrome" e afins.
function deviceLabel(userAgent) {
  const ua = String(userAgent || '');
  let device = 'Aparelho desconhecido';
  if (/iPhone/i.test(ua)) device = 'iPhone';
  else if (/iPad/i.test(ua)) device = 'iPad';
  else if (/Android/i.test(ua)) device = /Mobile/i.test(ua) ? 'Celular Android' : 'Tablet Android';
  else if (/Windows/i.test(ua)) device = 'Computador Windows';
  else if (/Macintosh|Mac OS/i.test(ua)) device = 'Computador Mac';
  else if (/Linux/i.test(ua)) device = 'Computador Linux';
  let browser = '';
  if (/SamsungBrowser/i.test(ua)) browser = 'Samsung Internet';
  else if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/OPR\/|Opera/i.test(ua)) browser = 'Opera';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/CriOS|Chrome\//i.test(ua)) browser = 'Chrome';
  else if (/Safari\//i.test(ua)) browser = 'Safari';
  return browser ? `${device} · ${browser}` : device;
}

// Ping silencioso do site público. A resposta não traz contagem
// nenhuma: o contador não é público, é só do admin.
app.post('/api/presence', (req, res) => {
  const id = typeof req.body?.id === 'string' ? req.body.id : '';
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(id)) {
    return res.status(400).json({ error: 'ID de visitante inválido.' });
  }
  const now = Date.now();
  rollAccessDay(now);
  pruneOnline(now); // limpa expirados antes de registrar
  const known = onlineVisitors.get(id);
  if (known || onlineVisitors.size < MAX_ONLINE_TRACKED) {
    const device = deviceLabel(req.get('user-agent'));
    if (!known) {
      // Entrada nova: primeira vez, ou voltou depois de ficar offline.
      entrancesToday += 1;
      recentAccesses.unshift({
        at: new Date(now).toISOString(),
        code: id.slice(-4).toUpperCase(),
        device,
      });
      if (recentAccesses.length > MAX_RECENT_ACCESSES) recentAccesses.length = MAX_RECENT_ACCESSES;
    }
    visitorsToday.add(id);
    onlineVisitors.set(id, {
      firstSeen: known?.firstSeen || now,
      lastSeen: now,
      // Um ping sem aparelho identificável não apaga o já conhecido.
      device: device === 'Aparelho desconhecido' && known?.device ? known.device : device,
    });
  }
  res.set('Cache-Control', 'no-store');
  return res.json({ ok: true });
});

/* Admin: PIN definido na variável de ambiente ADMIN_PIN do Render.
 * Sem ADMIN_PIN definido, o admin fica desligado e nenhum dado é
 * mostrado — não existe PIN padrão no código (o repositório é público,
 * então um PIN padrão seria conhecido por qualquer pessoa). */
const ADMIN_PIN = String(process.env.ADMIN_PIN || '').trim();
let adminFailures = []; // horários das tentativas erradas recentes

function pinMatches(candidate) {
  const given = Buffer.from(String(candidate || ''));
  const expected = Buffer.from(ADMIN_PIN);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

function requireAdmin(req, res, next) {
  res.set('Cache-Control', 'no-store');
  if (ADMIN_PIN.length < 4) {
    return res.status(503).json({
      error: 'Admin desligado: defina a variável ADMIN_PIN (um PIN de pelo menos 4 dígitos) no Render e faça um novo deploy.',
      code: 'admin_not_configured',
    });
  }
  const now = Date.now();
  adminFailures = adminFailures.filter((at) => now - at < 10 * 60 * 1000);
  if (adminFailures.length >= 10) {
    return res.status(429).json({ error: 'Muitas tentativas erradas. Espera alguns minutos e tenta de novo.' });
  }
  if (!pinMatches(req.get('x-admin-pin'))) {
    adminFailures.push(now);
    return res.status(401).json({ error: 'PIN incorreto.' });
  }
  return next();
}

// Números do admin: online agora, acessos de hoje e últimos acessos.
app.get('/api/admin/stats', requireAdmin, (req, res) => {
  const now = Date.now();
  rollAccessDay(now);
  const online = [...onlineVisitors.entries()]
    .filter(([, visitor]) => now - visitor.lastSeen <= PRESENCE_WINDOW_MS)
    .sort((a, b) => b[1].lastSeen - a[1].lastSeen)
    .map(([id, visitor]) => ({
      code: id.slice(-4).toUpperCase(),
      device: visitor.device,
      since: new Date(visitor.firstSeen).toISOString(),
      lastSeen: new Date(visitor.lastSeen).toISOString(),
    }));
  res.json({
    onlineNow: online.length,
    visitorsToday: visitorsToday.size,
    entrancesToday,
    online,
    recentAccesses,
    updatedAt: new Date(now).toISOString(),
  });
});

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
// Otimização v5: a parte pesada (últimos 5 jogos dos times, médias dos
// jogadores, notícias traduzidas, confrontos) é montada em segundo plano
// e fica em cache por 60s. A resposta principal (placar, tabela, lances)
// volta na hora, sem esperar 14 buscas na ESPN; quando os extras ficam
// prontos, a próxima atualização de 1s já traz tudo. Com ?lite=1 (abas
// que não são Lance a lance) vão só as cestas com coordenada da quadra,
// em vez de todos os lances — payload bem menor a cada segundo.
const gameExtras = new Map(); // id -> { expiresAt, data, promise }
const EXTRAS_VAZIO = {
  seasonSeries: [], lastFive: { home: [], away: [] },
  playerForm: {}, formPlayers: [], news: [],
};
async function montarExtras(id, summary, game, boxscore) {
  const seasonSeries = (summary?.seasonseries || []).flatMap((x) => x.events || [])
    .filter((e) => String(e.id) !== id)
    .map((e) => gameOf(e))
    .filter((m) => m.status.completed);
  const newsPromise = translateNews(cleanNews(summary?.news?.articles || summary?.news || []))
    .catch(() => []);
  const [homeLastFive, awayLastFive] = await Promise.all([
    lastFiveGames(game.home.id),
    lastFiveGames(game.away.id),
  ]);
  const form = {};
  const formPlayers = [];
  const jobs = [];
  const addFormPlayer = (player) => {
    jobs.push(playerRecentForm(player.id).then((f) => { if (f) form[player.id] = f; }).catch(() => {}));
  };
  if (boxscore.some((group) => group.athletes.length)) {
    for (const group of boxscore) {
      const top = group.athletes
        .filter((a) => a.id && !a.didNotPlay)
        .sort((a, b) => b.pts - a.pts)
        .slice(0, 6);
      formPlayers.push({
        team: group.team,
        players: top.map((pl) => ({ id: pl.id, name: pl.name, shortName: pl.shortName, headshot: pl.headshot })),
      });
      top.forEach(addFormPlayer);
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
        top.forEach(addFormPlayer);
      }
    } catch { /* sem médias no pré-jogo; o resto continua normal */ }
  }
  await Promise.all(jobs);
  return {
    seasonSeries,
    lastFive: { home: homeLastFive, away: awayLastFive },
    playerForm: form,
    formPlayers,
    news: await newsPromise,
  };
}
function extrasDoJogo(id, summary, game, boxscore) {
  const hit = gameExtras.get(id);
  if (hit && hit.data && hit.expiresAt > Date.now()) return { data: hit.data, pending: false };
  if (!hit || !hit.promise) {
    const promise = montarExtras(id, summary, game, boxscore)
      .then((data) => {
        gameExtras.set(id, { data, expiresAt: Date.now() + 60 * 1000 });
        return data;
      })
      .catch(() => {
        const atual = gameExtras.get(id);
        if (atual) delete atual.promise;
        return EXTRAS_VAZIO;
      });
    gameExtras.set(id, { ...(hit || {}), promise });
  }
  // Enquanto monta (ou renova), devolve o último pronto, se tiver.
  return { data: hit?.data || EXTRAS_VAZIO, pending: !hit?.data };
}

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
    const playCoordinate = (pl) => {
      const c = pl?.coordinate;
      if (!c || !Number.isFinite(c.x) || !Number.isFinite(c.y)) return null;
      if (c.x < 0 || c.x > 50 || c.y < -5 || c.y > 47) return null;
      return { x: c.x, y: c.y };
    };
    const rawPlays = summary?.plays || [];
    const mapPlay = (pl) => ({
      id: String(pl.id || ''),
      period: pl.period?.number || 0,
      clock: pl.clock?.displayValue || '',
      text: translatePlay(pl.text || ''),
      scoring: Boolean(pl.scoringPlay),
      scoreAway: pl.awayScore ?? null,
      scoreHome: pl.homeScore ?? null,
      teamId: String(pl.team?.id || ''),
      coordinate: playCoordinate(pl),
      playerId: String(pl.participants?.[0]?.athlete?.id || ''),
    });
    const lite = req.query.lite === '1';
    let plays;
    if (lite) {
      // Só o que a aba Detalhes usa: últimas cestas com coordenada (quadra).
      plays = [];
      for (let i = rawPlays.length - 1; i >= 0 && plays.length < 12; i -= 1) {
        if (rawPlays[i].scoringPlay && playCoordinate(rawPlays[i])) plays.push(mapPlay(rawPlays[i]));
      }
    } else {
      plays = rawPlays.slice().reverse().map(mapPlay);
    }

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
    const lastRaw = [...rawPlays].reverse().find((pl) => playCoordinate(pl));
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

    const extras = extrasDoJogo(id, summary, game, boxscore);
    res.json({
      game,
      boxscore,
      court,
      teamStats: parseTeamStats(summary),
      plays,
      playsLite: lite,
      playsTotal: rawPlays.length,
      injuries: parseGameInjuries(summary),
      ...extras.data,
      extrasPending: extras.pending,
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    res.status(502).json({ error: 'Não consegui buscar esse jogo agora. Tenta de novo em instantes.' });
  }
});

// Tabela Leste/Oeste
app.get('/api/standings', async (req, res) => {
  res.set('Cache-Control', 'private, max-age=30');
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
  res.set('Cache-Control', 'private, max-age=30');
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
  res.set('Cache-Control', 'private, max-age=30');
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
  res.set('Cache-Control', 'private, max-age=30');
  try {
    const data = await fetchJson(`${ESPN}/injuries`, TTL.medium);
    res.json({ teams: parseInjuries(data), updatedAt: new Date().toISOString() });
  } catch (err) {
    res.status(502).json({ error: 'Não consegui buscar os desfalques agora.' });
  }
});

// Rota /api/* desconhecida é erro de verdade, não a página principal.
app.use('/api', (req, res) => res.status(404).json({ error: 'Rota não encontrada.' }));

// Qualquer outra rota devolve a página principal (site de página única).
app.get('*', (req, res) => {
  const alvo = arquivoFront('index.html');
  if (!alvo) return res.status(404).send('Página não encontrada.');
  res.set('Cache-Control', 'no-cache');
  res.sendFile(alvo);
});

/* Cache quente: tabela, líderes, notícias e desfalques são buscados na
 * ESPN ao ligar e renovados a cada 45s, pra primeira troca de aba já
 * responder da memória, sem esperar a rede. */
const LEADER_SORTS = ['offensive.avgPoints', 'general.avgRebounds', 'offensive.avgAssists', 'defensive.avgSteals', 'defensive.avgBlocks'];
async function aquecerCache() {
  const urls = [
    `${ESPN_V2}/standings`,
    `${ESPN}/news?lang=pt&region=br&limit=30`,
    `${ESPN}/injuries`,
    ...LEADER_SORTS.map((sort) => `${ESPN_COMMON}/statistics/byathlete?limit=10&isqualified=true&sort=${encodeURIComponent(`${sort}:desc`)}`),
  ];
  await Promise.allSettled(urls.map((url) => fetchJson(url, TTL.medium)));
}
aquecerCache().catch(() => {});
setInterval(() => aquecerCache().catch(() => {}), 45 * 1000).unref();

app.listen(PORT, () => {
  console.log(`NBA Ao Vivo rodando na porta ${PORT}`);
});
