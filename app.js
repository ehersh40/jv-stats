'use strict';
/* =========================================================================
   JV Stats — basketball stat tracker (PWA)
   Everything is stored on the device in localStorage.
   Games store a list of events; every stat is calculated from those events,
   which makes Undo and corrections simple and always accurate.
   ========================================================================= */

const STORE_KEY = 'jvstats.v1';

// Stat buttons shown on the pad, in order
const STATS = {
  '2PM': { label: '2PT made',     btn: '2PT ✓', cls: 'make', pts: 2 },
  '3PM': { label: '3PT made',     btn: '3PT ✓', cls: 'make', pts: 3 },
  'FTM': { label: 'FT made',      btn: 'FT ✓',  cls: 'make', pts: 1 },
  '2PX': { label: '2PT missed',   btn: '2PT ✗', cls: 'miss' },
  '3PX': { label: '3PT missed',   btn: '3PT ✗', cls: 'miss' },
  'FTX': { label: 'FT missed',    btn: 'FT ✗',  cls: 'miss' },
  'OREB': { label: 'Off. rebound', btn: 'OREB' },
  'DREB': { label: 'Def. rebound', btn: 'DREB' },
  'AST':  { label: 'Assist',       btn: 'AST' },
  'STL':  { label: 'Steal',        btn: 'STL' },
  'BLK':  { label: 'Block',        btn: 'BLK' },
  'TO':   { label: 'Turnover',     btn: 'TO' },
  'PF':   { label: 'Foul',         btn: 'FOUL', cls: 'foul' },
};
const OPP = { OPP1: 1, OPP2: 2, OPP3: 3 };   // opponent scoring
const PERIODS = ['Q1', 'Q2', 'Q3', 'Q4', 'OT'];
const TEAM_FOUL_BONUS = 5;                    // highlight team fouls at this count per quarter
const COURT_SIZE = 5;                         // players on the floor at once
const ROLES = { PG: 'Point guard', F: 'Forward', U: 'Utility' };
const MIN_PG = 1;                             // the rotation planner keeps at least this many point guards on
const GRADES = ['3', '4', '5', '6', '7', '8', '9', '10', '11', '12'];
// Court positions by lineup slot, and which roster roles suit each one (best first)
const POSITIONS = ['PG', 'F', 'F', 'C', 'IG'];
const SLOT_PREFS = { PG: ['PG', 'U', 'F'], F: ['F', 'U', 'PG'], C: ['U', 'F', 'PG'], IG: ['U', 'PG', 'F'] };

/* ---------- Storage ---------- */
// gradeMix: the least number of players from each grade in every planned group, e.g. { 9: 2, 10: 2 }
// rotation: Auto-fill options — useStarters puts the roster's ★ starters in Q1's starting five,
// anchor keeps one player from each quarter's starting five on through the mid-quarter change
function defaultDB() { return { version: 1, teamName: 'JV Girls', roster: [], games: [], gradeMix: {}, rotation: {} }; }
function load() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) return Object.assign(defaultDB(), JSON.parse(raw));
  } catch (e) { /* fall through */ }
  return defaultDB();
}
function save() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(db)); }
  catch (e) { toast('⚠️ Could not save — phone storage may be full'); }
}
let db = load();

const state = { view: 'games', gameId: null, sub: 'track', selected: null, posPick: null, seasonMode: 'avg' };

/* ---------- Helpers ---------- */
const $app = document.getElementById('app');
const $modal = document.getElementById('modal');
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const today = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const fmtDate = iso => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); };
const pct = (m, a) => a ? Math.round((m / a) * 100) + '%' : '–';
const byNumber = (a, b) => (parseInt(a.num, 10) || 0) - (parseInt(b.num, 10) || 0) || a.name.localeCompare(b.name);
const getGame = id => db.games.find(g => g.id === id);
const playerLabel = p => `#${p.num} ${p.name}`;
// Roles come from the roster (so a change applies right away), falling back to the game's copy for imported players
function roleOf(g, id) {
  const r = db.roster.find(x => x.id === id) || g.players.find(x => x.id === id);
  return r && ROLES[r.role] ? r.role : '';
}
const roleTag = role => role ? `<span class="role role-${role}">${role}</span>` : '';
const roleSelect = (cur = '') => `<select name="role"><option value="">—</option>${Object.entries(ROLES).map(([k, v]) =>
  `<option value="${k}" ${cur === k ? 'selected' : ''}>${v}</option>`).join('')}</select>`;
// Grades work like roles: from the roster first, then the game's copy for imported players
function gradeOf(g, id) {
  const r = db.roster.find(x => x.id === id) || g.players.find(x => x.id === id);
  return r && GRADES.includes(r.grade) ? r.grade : '';
}
const gradeName = gr => gr + (gr === '3' ? 'rd' : 'th');
const gradeTag = gr => gr ? `<span class="grade">${gradeName(gr)}</span>` : '';
const gradeSelect = (cur = '') => `<select name="grade"><option value="">—</option>${GRADES.map(gr =>
  `<option value="${gr}" ${cur === gr ? 'selected' : ''}>${gradeName(gr)} grade</option>`).join('')}</select>`;
const tags = (g, id) => roleTag(roleOf(g, id)) + gradeTag(gradeOf(g, id))
  + (db.roster.some(r => r.id === id && r.starter) ? '<span class="star" title="Starter">★</span>' : '');
const gamePlayer = p => ({ id: p.id, num: p.num, name: p.name, role: p.role || '', grade: p.grade || '' });

// The rules every planned group of 5 should meet: a point guard, plus the grade mix.
// Each need is capped at how many dressed players can meet it, so a short-handed night never asks the impossible.
function groupRules(g) {
  const avail = g.players.filter(p => !fouledOut(g, p.id));
  const rules = [{ test: id => roleOf(g, id) === 'PG', need: MIN_PG, label: () => 'No point guard' }];
  Object.entries(db.gradeMix || {}).forEach(([gr, n]) => {
    if (n > 0) rules.push({ test: id => gradeOf(g, id) === gr, need: n, label: have => `Only ${have} of ${n} ${gradeName(gr)} graders` });
  });
  rules.forEach(r => { r.need = Math.min(r.need, avail.filter(p => r.test(p.id)).length); });
  return rules.filter(r => r.need > 0);
}
// What a full group of 5 is missing, as short warnings
function groupWarnings(g, ids) {
  if (ids.length < COURT_SIZE) return [];
  return groupRules(g).map(r => {
    const have = ids.filter(r.test).length;
    return have < r.need ? r.label(have) : '';
  }).filter(Boolean);
}
const warnHTML = (list, prefix = '') => list.length ? `<span class="pg-warn">⚠ ${prefix}${list.join(' · ')}</span>` : '';
const fouledOut = (g, id) => g.events.filter(e => e.p === id && e.s === 'PF').length >= 5;

// Each game keeps a lineup per period: g.lineups = { Q1: [playerId, …], Q2: … }
// A player's index in the lineup is her slot, so lineup[0] plays POSITIONS[0] (PG), and so on.
// Until a quarter starts (its first stat or opponent basket, or a planned mid-quarter sub) its lineup
// follows the plan; changing it by hand on the Track tab "pins" it so the plan stops overriding it.
function onCourt(g) {
  const ids = (g.lineups && g.lineups[g.period]) || [];
  return ids.map(id => g.players.find(p => p.id === id)).filter(Boolean);
}
const isStarted = (g, q = g.period) => !!(g.started && g.started[q]) || g.events.some(e => e.q === q);
const isPinned = (g, q = g.period) => !!(g.pinned && g.pinned[q]);
// Writes who played, and where, for a period's current lineup
function recordCourt(g, q = g.period) {
  const ids = (g.lineups && g.lineups[q]) || [];
  g.played = g.played || {};   // everyone who has been on the court in each period
  g.played[q] = [...new Set([...(g.played[q] || []), ...ids])];
  if (ids.length < COURT_SIZE) return;
  g.pos = g.pos || {};         // positions each player has played in each period: g.pos.Q1[id] = ['PG', …]
  const qp = g.pos[q] = g.pos[q] || {};
  ids.forEach((id, i) => { qp[id] = qp[id] || []; if (!qp[id].includes(POSITIONS[i])) qp[id].push(POSITIONS[i]); });
}
function startQuarter(g, q = g.period) {
  if (isStarted(g, q)) return;
  g.started = g.started || {}; g.started[q] = true;
  recordCourt(g, q);
}
// A lineup change made on the Track tab
function setCourt(g, ids) {
  g.lineups = g.lineups || {}; g.lineups[g.period] = ids;
  g.pinned = g.pinned || {}; g.pinned[g.period] = true;
  if (isStarted(g)) recordCourt(g);
}
function prevLineup(g, q) {
  for (let i = PERIODS.indexOf(q) - 1; i >= 0; i--) {
    const ids = g.lineups && g.lineups[PERIODS[i]];
    if (ids && ids.length) return ids;
  }
  return [];
}
// Brings a not-yet-started quarter in line with its plan, or else the five from the quarter before
function syncLineup(g) {
  const q = g.period;
  if (isStarted(g, q) || isPinned(g, q)) return;
  const prev = prevLineup(g, q), planned = planFor(g, q, 'start');
  const cur = (g.lineups && g.lineups[q]) || [];
  g.lineups = g.lineups || {};
  g.lineups[q] = planned.length === COURT_SIZE ? [...planned]   // a full plan already has its positions
    : planned.length ? placeLineup(g, planned, prev) : prev.length ? [...prev] : cur;
}
// Orders players into slots: anyone in `keep` stays in her old slot, the rest fill open slots by role
function placeLineup(g, ids, keep = []) {
  const n = Math.min(ids.length, COURT_SIZE), slots = new Array(n).fill(null);
  const left = new Set(ids.slice(0, COURT_SIZE));
  keep.forEach((id, i) => { if (i < n && left.has(id)) { slots[i] = id; left.delete(id); } });
  for (let i = 0; i < n; i++) {
    if (slots[i]) continue;
    const prefs = SLOT_PREFS[POSITIONS[i]];
    const rank = id => { const r = prefs.indexOf(roleOf(g, id)); return r < 0 ? prefs.length : r; };
    slots[i] = [...left].sort((a, b) => rank(a) - rank(b))[0];
    left.delete(slots[i]);
  }
  return slots;
}

// Pre-game rotation plan: g.plan = { Q1: { start: [ids], sub: [ids] }, … }
const PLAN_QS = ['Q1', 'Q2', 'Q3', 'Q4'];
const SHIFTS = { start: 'Start of quarter', sub: 'Mid-quarter' };
const shiftOrder = () => PLAN_QS.flatMap(q => Object.keys(SHIFTS).map(part => [q, part]));
function planFor(g, q, part) {
  const ids = (g.plan && g.plan[q] && g.plan[q][part]) || [];
  return ids.filter(id => g.players.some(p => p.id === id));
}
function setPlan(g, q, part, ids) { g.plan = g.plan || {}; g.plan[q] = g.plan[q] || {}; g.plan[q][part] = ids; }
// The group just before this one in game order (Q1 start, Q1 mid, Q2 start, …)
function prevGroup(g, q, part) {
  const order = shiftOrder(), i = order.findIndex(([a, b]) => a === q && b === part);
  return i > 0 ? planFor(g, ...order[i - 1]) : [];
}
// A full planned group is kept in position order (PG, F, F, C, IG), the same as Track uses, so the plan shows
// exactly where everyone will play. Players in `keep` stay in their spots; everyone else is placed by role.
function arrangeGroup(g, q, part, ids, keep = prevGroup(g, q, part)) {
  return ids.length === COURT_SIZE ? placeLineup(g, ids, keep) : ids;
}
// Plans made before positions were planned: put each full group into position order once
function ensurePlanOrder(g) {
  if (g.planOrdered) return;
  shiftOrder().forEach(([q, part]) => setPlan(g, q, part, arrangeGroup(g, q, part, planFor(g, q, part))));
  g.planOrdered = true;
}
function planCounts(g) {
  const c = {}; g.players.forEach(p => { c[p.id] = 0; });
  shiftOrder().forEach(([q, part]) => planFor(g, q, part).forEach(id => { c[id]++; }));
  return c;
}
function quartersPlayed(g) {
  const c = {}; g.players.forEach(p => { c[p.id] = 0; });
  PERIODS.forEach(q => {
    const ids = new Set([...((g.played && g.played[q]) || []), ...g.events.filter(e => e.q === q && e.p).map(e => e.p)]);
    ids.forEach(id => { if (id in c) c[id]++; });
  });
  return c;
}
// Quarters each player has played in every other game, so extra shifts rotate across the season
function seasonQuarters(g) {
  const c = {};
  db.games.filter(x => x.id !== g.id).forEach(x => {
    const qp = quartersPlayed(x);
    Object.keys(qp).forEach(id => { c[id] = (c[id] || 0) + qp[id]; });
  });
  return c;
}
// Ranks players by fewest planned shifts, then those who sat out the previous shift, then fewest quarters
// this season; then takes them in that order, skipping anyone whose spot is needed to meet the group rules
// `forced` players go in first (starters, or the player staying on), and the rest are chosen around them.
function suggestShift(g, q, part, season = seasonQuarters(g), forced = []) {
  const order = shiftOrder();
  const i = order.findIndex(([a, b]) => a === q && b === part);
  const prev = new Set(i > 0 ? planFor(g, ...order[i - 1]) : []);
  const counts = planCounts(g);
  planFor(g, q, part).forEach(id => { counts[id]--; });
  const pick = forced.filter(id => g.players.some(p => p.id === id) && !fouledOut(g, id)).slice(0, COURT_SIZE);
  const ranked = g.players.filter(p => !fouledOut(g, p.id) && !pick.includes(p.id)).map(p => p.id)
    .sort((a, b) => counts[a] - counts[b] || prev.has(a) - prev.has(b)
      || (season[a] || 0) - (season[b] || 0) || byNumber(g.players.find(p => p.id === a), g.players.find(p => p.id === b)));
  const rules = groupRules(g);
  const shortfall = ids => rules.reduce((s, r) => s + Math.max(0, r.need - ids.filter(r.test).length), 0);
  for (const id of ranked) {
    if (pick.length === COURT_SIZE) break;
    if (shortfall([...pick, id]) <= COURT_SIZE - pick.length - 1) pick.push(id);
  }
  // Rules that can't all be met together: fill any open spots in ranked order
  ranked.forEach(id => { if (pick.length < COURT_SIZE && !pick.includes(id)) pick.push(id); });
  return pick;
}

const rotationOpts = () => Object.assign({ useStarters: false, anchor: false }, db.rotation);
const isStarter = id => db.roster.some(r => r.id === id && r.starter);
// Tonight's ★ starters who are dressed and not fouled out
const starterIds = g => g.players.filter(p => isStarter(p.id) && !fouledOut(g, p.id)).map(p => p.id).slice(0, COURT_SIZE);
// Who stays on for the whole quarter: from the quarter's starting five, someone who hasn't stayed on yet this game,
// a point guard first (so the ball-handler carries over), then the fewest planned shifts
function chooseAnchor(g, q) {
  const start = planFor(g, q, 'start');
  if (!start.length) return null;
  const stayed = {};
  PLAN_QS.filter(x => x !== q).forEach(x => {
    const mid = new Set(planFor(g, x, 'sub'));
    planFor(g, x, 'start').forEach(id => { if (mid.has(id)) stayed[id] = (stayed[id] || 0) + 1; });
  });
  const counts = planCounts(g);
  return start.filter(id => !fouledOut(g, id)).sort((a, b) => (stayed[a] || 0) - (stayed[b] || 0)
    || (roleOf(g, b) === 'PG') - (roleOf(g, a) === 'PG') || counts[a] - counts[b])[0] || null;
}
// The players Auto-fill and Suggest must include in a group, from the rotation options
function forcedFor(g, q, part, opts = rotationOpts()) {
  if (q === 'Q1' && part === 'start' && opts.useStarters) return starterIds(g);
  if (part === 'sub' && opts.anchor) { const a = chooseAnchor(g, q); return a ? [a] : []; }
  return [];
}
// How a game's plan handled the mid-quarter change: 'stay' (someone stayed on every quarter),
// 'line' (whole line changed every quarter), 'mixed', or null when the plan isn't filled in
function rotationStyle(g) {
  const overlaps = PLAN_QS.map(q => {
    const start = planFor(g, q, 'start'), mid = planFor(g, q, 'sub');
    if (start.length < COURT_SIZE || mid.length < COURT_SIZE) return null;
    return mid.some(id => start.includes(id));
  });
  if (overlaps.includes(null)) return null;
  return overlaps.every(Boolean) ? 'stay' : overlaps.some(Boolean) ? 'mixed' : 'line';
}

let toastTimer;
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 1600);
}
function buzz() { try { navigator.vibrate && navigator.vibrate(15); } catch (e) {} }

/* ---------- Stat math ---------- */
function emptyLine() { return { PTS: 0, FGM: 0, FGA: 0, TPM: 0, TPA: 0, FTM: 0, FTA: 0, OREB: 0, DREB: 0, AST: 0, STL: 0, BLK: 0, TO: 0, PF: 0 }; }
function apply(L, s) {
  switch (s) {
    case '2PM': L.FGM++; L.FGA++; L.PTS += 2; break;
    case '2PX': L.FGA++; break;
    case '3PM': L.FGM++; L.FGA++; L.TPM++; L.TPA++; L.PTS += 3; break;
    case '3PX': L.FGA++; L.TPA++; break;
    case 'FTM': L.FTM++; L.FTA++; L.PTS++; break;
    case 'FTX': L.FTA++; break;
    default: if (s in L) L[s]++;
  }
}
function box(game) {
  const lines = {};
  game.players.forEach(p => { lines[p.id] = emptyLine(); });
  const team = emptyLine();
  const byQ = {};
  PERIODS.forEach(q => { byQ[q] = { us: 0, them: 0, fouls: 0 }; });
  let opp = 0;
  for (const e of game.events) {
    const q = byQ[e.q] || byQ.Q1;
    if (e.s in OPP) { opp += OPP[e.s]; q.them += OPP[e.s]; continue; }
    if (!lines[e.p]) lines[e.p] = emptyLine();
    apply(lines[e.p], e.s);
    apply(team, e.s);
    if (STATS[e.s] && STATS[e.s].pts) q.us += STATS[e.s].pts;
    if (e.s === 'PF') q.fouls++;
  }
  return { lines, team, opp, byQ };
}
function result(game, b) {
  if (!game.final) return null;
  return b.team.PTS > b.opp ? 'W' : b.team.PTS < b.opp ? 'L' : 'T';
}
function periodsPlayed(game, b) {
  return PERIODS.filter(q => q !== 'OT' || b.byQ.OT.us || b.byQ.OT.them || game.period === 'OT');
}

/* ---------- Rendering ---------- */
function render() {
  document.body.classList.toggle('in-game', state.view === 'game');
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.view === state.view));
  const views = { games: viewGames, season: viewSeason, roster: viewRoster, settings: viewSettings, game: viewGame };
  $app.innerHTML = (views[state.view] || viewGames)();
  if (state.view === 'game' && state.sub === 'track') requestWakeLock(); else releaseWakeLock();
  const img = document.getElementById('stats-img');
  if (img) img.src = statsImage(getGame(state.gameId)).toDataURL('image/png');
  const simg = document.getElementById('season-img');
  if (simg) simg.src = seasonImage().toDataURL('image/png');
}

function viewGames() {
  const games = [...db.games].sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.created - a.created);
  const list = games.map(g => {
    const b = box(g);
    const r = result(g, b);
    const badge = g.final ? `<span class="badge ${r === 'W' ? 'w' : r === 'L' ? 'l' : ''}">${r}</span>` : '<span class="badge live">LIVE</span>';
    return `<button class="card game-card" data-action="open-game" data-id="${g.id}">
      <div class="grow">
        <div style="font-weight:700">${g.home ? 'vs' : '@'} ${esc(g.opponent)}</div>
        <div class="muted small">${fmtDate(g.date)}</div>
      </div>
      <div class="score num">${b.team.PTS}–${b.opp}</div>
      ${badge}
    </button>`;
  }).join('');
  const w = db.games.filter(g => result(g, box(g)) === 'W').length;
  const l = db.games.filter(g => result(g, box(g)) === 'L').length;
  return `
    <div class="row spread"><h1>${esc(db.teamName)}</h1><span class="muted num">${w}–${l}</span></div>
    <button class="btn-primary btn-block btn-big" data-action="new-game">+ New Game</button>
    <button class="btn-ghost btn-block" style="margin-top:8px" data-action="import-game">⬆️ Import game file…</button>
    <input id="import-file" type="file" accept=".json,application/json" multiple hidden>
    <h2>Games</h2>
    ${list || `<div class="empty">No games yet.${db.roster.length ? '' : '<br>Start by adding players on the <b>Roster</b> tab.'}</div>`}
  `;
}

function viewRoster() {
  const items = [...db.roster].sort(byNumber).map(p => `
    <div class="roster-item">
      <div class="jersey num">${esc(p.num)}</div>
      <div class="grow">${esc(p.name)} ${roleTag(ROLES[p.role] ? p.role : '')}${gradeTag(GRADES.includes(p.grade) ? p.grade : '')}</div>
      <button class="star-btn ${p.starter ? 'on' : ''}" data-action="starter" data-id="${p.id}" aria-label="Starter">${p.starter ? '★' : '☆'}</button>
      <button class="btn-ghost" data-action="edit-player" data-id="${p.id}">Edit</button>
    </div>`).join('');
  const starters = db.roster.filter(p => p.starter).length;
  return `
    <h1>Roster</h1>
    <form class="card" data-form="add-player" autocomplete="off">
      <div class="row">
        <label class="field" style="width:90px;margin:0"><span>Number</span>
          <input name="num" type="text" inputmode="numeric" maxlength="3" required></label>
        <label class="field grow" style="margin:0"><span>Name</span>
          <input name="name" type="text" maxlength="30" required></label>
      </div>
      <div class="row">
        <label class="field grow" style="margin-bottom:0"><span>Role</span>${roleSelect()}</label>
        <label class="field grow" style="margin-bottom:0"><span>Grade</span>${gradeSelect()}</label>
      </div>
      <button class="btn-primary btn-block" style="margin-top:10px" type="submit">Add Player</button>
    </form>
    ${db.roster.length ? `<p class="muted small" style="margin:0 2px 8px">Tap ☆ to mark your starters (<b>${starters}/${COURT_SIZE}</b>). With <b>Start Q1 with my starters</b> turned on in a game's Plan tab, Auto-fill puts them in Q1.</p>` : ''}
    <div class="card">${items || '<div class="muted">No players yet.</div>'}</div>
  `;
}

function viewSettings() {
  return `
    <h1>Settings</h1>
    <div class="card">
      <form data-form="team-name"><label class="field"><span>Team name</span>
        <input name="teamName" type="text" maxlength="30" value="${esc(db.teamName)}"></label>
        <button class="btn-block" type="submit">Save name</button></form>
    </div>
    <h2>Backup &amp; restore</h2>
    <div class="card stack">
      <p class="muted small" style="margin:0">Your roster and games live only on this phone. Back up now and then, or to move everything to a new phone.</p>
      <button data-action="backup">⬇️ Back up all data</button>
      <button data-action="restore">⬆️ Restore from backup…</button>
      <input id="restore-file" type="file" accept=".json,application/json" hidden>
    </div>
    <h2>Danger zone</h2>
    <div class="card"><button class="btn-danger btn-block" data-action="wipe">Delete all data</button></div>
    <p class="muted small" style="text-align:center">JV Stats · ${db.games.length} games · ${db.roster.length} players</p>
  `;
}

/* ---------- Season stats: every game added together ---------- */
// A game counts toward the season once it's under way (any stat or score) or marked final, so a game
// planned ahead of time doesn't drag down per-game averages
const gamePlayed = g => g.final || g.events.length > 0;
function seasonStats() {
  const players = {}, team = emptyLine();
  let opp = 0, w = 0, l = 0, t = 0;
  const add = (A, B) => Object.keys(A).forEach(k => { A[k] += B[k] || 0; });
  const list = db.games.filter(gamePlayed);
  list.forEach(g => {
    const b = box(g), qp = quartersPlayed(g), r = result(g, b);
    if (r === 'W') w++; else if (r === 'L') l++; else if (r === 'T') t++;
    add(team, b.team); opp += b.opp;
    g.players.forEach(p => {
      const L = b.lines[p.id] || emptyLine();
      const s = players[p.id] = players[p.id] || { p, gp: 0, qtrs: 0, L: emptyLine() };
      s.p = db.roster.find(x => x.id === p.id) || p;    // current name and number when she's still on the roster
      if (qp[p.id] || Object.values(L).some(v => v)) s.gp++;
      s.qtrs += qp[p.id] || 0;
      add(s.L, L);
    });
  });
  return { players: Object.values(players).filter(s => s.gp), team, opp, games: list.length, list, w, l, t };
}
function viewSeason() {
  const S = seasonStats();
  if (!S.games) return `<h1>Season</h1><div class="empty">No games played yet. Season stats add up here as you play.</div>`;
  const avg = state.seasonMode === 'avg';
  const per = (v, gp) => gp ? (v / gp).toFixed(1) : '0.0';
  const live = S.list.filter(g => !g.final).length;
  const T = S.team, G = S.games;
  const cols = ['GP', 'Qtrs', 'PTS', 'FG', 'FG%', '3PT', 'FT', 'FT%', 'REB', 'OR', 'AST', 'STL', 'BLK', 'TO', 'PF'];
  const cells = (L, gp, qtrs) => {
    const v = x => avg ? per(x, gp) : x;
    return [gp, v(qtrs), v(L.PTS), `${v(L.FGM)}-${v(L.FGA)}`, pct(L.FGM, L.FGA), `${v(L.TPM)}-${v(L.TPA)}`, `${v(L.FTM)}-${v(L.FTA)}`,
      pct(L.FTM, L.FTA), v(L.OREB + L.DREB), v(L.OREB), v(L.AST), v(L.STL), v(L.BLK), v(L.TO), v(L.PF)];
  };
  const rows = [...S.players].sort((a, b) => (b.L.PTS / b.gp) - (a.L.PTS / a.gp) || byNumber(a.p, b.p));
  const top = Math.max(...rows.map(s => s.L.PTS / s.gp));
  const body = rows.map(s => `<tr><td class="name">${esc(playerLabel(s.p))}</td>${cells(s.L, s.gp, s.qtrs).map((c, i) =>
    `<td class="${i === 2 && top > 0 && s.L.PTS / s.gp === top ? 'hi' : ''}">${c}</td>`).join('')}</tr>`).join('');
  const stat = (label, val) => `<div class="kpi"><div class="kpi-v num">${val}</div><div class="kpi-l">${label}</div></div>`;
  return `
    <div class="row spread"><h1>Season</h1><span class="muted num">${S.w}–${S.l}${S.t ? `–${S.t}` : ''}</span></div>
    <div class="kpis">
      ${stat('Points / game', per(T.PTS, G))}${stat('Allowed / game', per(S.opp, G))}
      ${stat('FG%', pct(T.FGM, T.FGA))}${stat('3PT%', pct(T.TPM, T.TPA))}${stat('FT%', pct(T.FTM, T.FTA))}
      ${stat('Rebounds / game', per(T.OREB + T.DREB, G))}${stat('Assists / game', per(T.AST, G))}
      ${stat('Steals / game', per(T.STL, G))}${stat('Turnovers / game', per(T.TO, G))}
    </div>
    <div class="segmented">
      <button class="${avg ? 'on' : ''}" data-action="season-mode" data-mode="avg">Per game</button>
      <button class="${avg ? '' : 'on'}" data-action="season-mode" data-mode="tot">Totals</button>
    </div>
    <div class="table-wrap"><table>
      <tr><th class="name">Player</th>${cols.map(c => `<th>${c}</th>`).join('')}</tr>
      ${body}
      <tr class="total"><td class="name">Team</td>${cells(T, G, 0).map((c, i) => `<td>${i === 1 ? '' : c}</td>`).join('')}</tr>
    </table></div>
    <p class="muted small">${G} game${G === 1 ? '' : 's'}${live ? `, including ${live} still in progress` : ''}. GP counts games a player got on the court; per-game numbers divide by her GP. Swipe the table sideways for every column.</p>
    ${rotationCompare()}
    <h2>For parents</h2>
    <button class="btn-primary btn-big btn-block" data-action="share-season-image">📸 Share season image</button>
    <p class="muted small">Games played, quarters played and quarters per game for every player, plus points, rebounds, assists and steals. Turnovers and fouls stay off.</p>
    <img class="stats-img" id="season-img" alt="Season image preview">
    <button class="btn-block" style="margin-top:12px" data-action="share-season">📤 Share season CSV</button>
  `;
}
// Finished games grouped by how the plan handled the mid-quarter change, to see which works better
function rotationCompare() {
  const STYLES = { stay: '1+ player stays on', line: 'Full line change', mixed: 'Mixed' };
  const rows = {};
  db.games.filter(g => g.final).forEach(g => {
    const k = rotationStyle(g); if (!k) return;
    const b = box(g), r = rows[k] = rows[k] || { n: 0, w: 0, l: 0, t: 0, pf: 0, pa: 0 };
    r.n++; r.pf += b.team.PTS; r.pa += b.opp;
    const res = result(g, b); if (res === 'W') r.w++; else if (res === 'L') r.l++; else r.t++;
  });
  if (!Object.keys(rows).length) return '';
  const per = (v, n) => (v / n).toFixed(1);
  const body = Object.keys(STYLES).filter(k => rows[k]).map(k => {
    const r = rows[k], m = (r.pf - r.pa) / r.n;
    return `<tr><td class="name">${STYLES[k]}</td><td>${r.n}</td><td>${r.w}–${r.l}${r.t ? `–${r.t}` : ''}</td>
      <td>${per(r.pf, r.n)}</td><td>${per(r.pa, r.n)}</td><td class="${m > 0 ? 'good' : m < 0 ? 'bad' : ''}">${m > 0 ? '+' : ''}${m.toFixed(1)}</td></tr>`;
  }).join('');
  return `
    <h2>Rotation styles</h2>
    <div class="table-wrap"><table>
      <tr><th class="name">Plan</th><th>Games</th><th>Record</th><th>Pts</th><th>Allowed</th><th>Margin</th></tr>
      ${body}
    </table></div>
    <p class="muted small">Finished games, grouped by whether the plan kept someone on through each mid-quarter change. A handful of games can swing a lot, so give it time before deciding.</p>`;
}
function seasonCSV() {
  const S = seasonStats();
  const cp = (m, a) => a ? Math.round((m / a) * 100) + '%' : '';
  const per = (v, gp) => gp ? (v / gp).toFixed(1) : '';
  const rows = [['Team', db.teamName], ['Record', `${S.w}-${S.l}${S.t ? `-${S.t}` : ''}`], ['Games', S.games], [],
    ['#', 'Player', 'GP', 'Quarters', 'PTS', 'PPG', 'FGM', 'FGA', 'FG%', '3PM', '3PA', '3P%', 'FTM', 'FTA', 'FT%',
      'OREB', 'DREB', 'REB', 'RPG', 'AST', 'APG', 'STL', 'BLK', 'TO', 'PF']];
  const line = (num, name, gp, qtrs, L) => [num, name, gp, qtrs, L.PTS, per(L.PTS, gp), L.FGM, L.FGA, cp(L.FGM, L.FGA),
    L.TPM, L.TPA, cp(L.TPM, L.TPA), L.FTM, L.FTA, cp(L.FTM, L.FTA), L.OREB, L.DREB, L.OREB + L.DREB,
    per(L.OREB + L.DREB, gp), L.AST, per(L.AST, gp), L.STL, L.BLK, L.TO, L.PF];
  [...S.players].sort((a, b) => byNumber(a.p, b.p)).forEach(s => rows.push(line(s.p.num, s.p.name, s.gp, s.qtrs, s.L)));
  rows.push(line('', 'TEAM', S.games, '', S.team));
  return rows.map(r => r.map(csvCell).join(',')).join('\r\n');
}

function viewGame() {
  const g = getGame(state.gameId);
  if (!g) { state.view = 'games'; return viewGames(); }
  ensurePlanOrder(g);
  const b = box(g);
  const header = `
    <div class="row spread" style="margin-bottom:8px">
      <button class="btn-ghost" data-action="nav" data-view="games">‹ Games</button>
      <span class="muted small">${fmtDate(g.date)}${g.final ? ' · Final' : ''}</span>
      <button class="btn-ghost" data-action="game-menu">⋯</button>
    </div>
    <div class="scoreboard">
      <div><div class="team">${esc(db.teamName)}</div><div class="pts num">${b.team.PTS}</div></div>
      <div class="mid">${g.final ? 'FINAL' : esc(g.period)}<br>${g.home ? 'vs' : '@'}</div>
      <div class="right"><div class="team">${esc(g.opponent)}</div><div class="pts num">${b.opp}</div></div>
    </div>
    <div class="subtabs">
      ${['plan', 'track', 'box', 'share'].map(s => `<button class="${state.sub === s ? 'on' : ''}" data-action="sub" data-sub="${s}">${{ track: 'Track', plan: 'Plan', box: 'Box Score', share: 'Share' }[s]}</button>`).join('')}
    </div>`;
  const body = state.sub === 'box' ? viewBox(g, b) : state.sub === 'share' ? viewShare(g, b)
    : state.sub === 'plan' ? viewPlan(g) : viewTrack(g, b);
  return header + body;
}

function viewTrack(g, b) {
  if (g.final) {
    return `<div class="empty">This game is final.<br><br><button data-action="reopen">Reopen to edit stats</button></div>`;
  }
  syncLineup(g); save();
  const qFouls = b.byQ[g.period].fouls;
  const periods = `<div class="segmented">${PERIODS.map(q => `<button class="${g.period === q ? 'on' : ''}" data-action="period" data-q="${q}">${q}</button>`).join('')}</div>`;
  const court = onCourt(g);
  const tiles = court.map((p, i) => {
    const L = b.lines[p.id] || emptyLine();
    const fcls = L.PF >= 5 ? 'f5' : L.PF >= 4 ? 'f4' : '';
    const pos = court.length === COURT_SIZE ? `<span class="pos ${state.posPick === p.id ? 'on' : ''}" data-action="pos" data-id="${p.id}">${POSITIONS[i]}</span>` : '';
    return `<button class="tile ${state.selected === p.id ? 'sel' : ''} ${fcls}" data-action="select" data-id="${p.id}">
      ${pos}<span class="fouls">${L.PF ? L.PF + 'F' : ''}</span>
      <span class="n num">${esc(p.num)}</span>
      <span class="nm">${esc(p.name)}</span>
      <span class="pp num">${L.PTS} pt${L.PTS === 1 ? '' : 's'}</span>
    </button>`;
  }).join('');
  const subTile = `<button class="tile sub-tile" data-action="sub-modal">
      <span class="n">⇄</span><span class="nm">${court.length < COURT_SIZE ? `Set lineup (${court.length}/${COURT_SIZE})` : 'Sub'}</span></button>`;
  const sel = court.find(p => p.id === state.selected);
  const moving = court.length === COURT_SIZE && court.find(p => p.id === state.posPick);
  const posRow = moving ? `
    <div class="pos-row"><span class="small">Move <b>${esc(moving.name)}</b> to</span>
      ${court.map((p, i) => `<button class="${p.id === moving.id ? 'on' : ''}" data-action="pos-to" data-i="${i}">${POSITIONS[i]}</button>`).join('')}
      <button class="btn-ghost" data-action="pos-cancel" aria-label="Cancel">✕</button></div>` : '';
  const pad = Object.entries(STATS).map(([k, v]) =>
    `<button class="${v.cls || ''}" data-action="stat" data-s="${k}" ${sel ? '' : 'disabled'}>${v.btn}</button>`).join('');
  const recent = g.events.slice(-8).reverse().map(e => `
    <div class="log-item"><span class="muted small num" style="width:28px">${e.q}</span>
      <span class="grow">${describe(g, e)}</span>
      <button class="x" data-action="del-event" data-id="${e.id}" aria-label="Delete">✕</button></div>`).join('');
  return `
    ${periods}
    <div class="row spread small muted" style="margin:-2px 2px 8px">
      <span>Team fouls ${g.period}: <b style="color:${qFouls >= TEAM_FOUL_BONUS ? 'var(--bad)' : 'var(--text)'}">${qFouls}</b>${qFouls >= TEAM_FOUL_BONUS ? ' · opponent in bonus' : ''}</span>
    </div>
    ${g.players.length ? '' : '<div class="empty" style="margin-bottom:8px">No players in this game. Use ⋯ → Players dressed.</div>'}
    <div class="players">${tiles}${g.players.length ? subTile : ''}</div>
    ${posRow}
    <div class="pad-head">${sel ? `Recording for <span style="color:var(--accent)">${esc(playerLabel(sel))}</span>` : '<span class="muted">Tap a player, then a stat</span>'}</div>
    <div class="pad">${pad}</div>
    <div class="opp-row">
      <span class="lbl">${esc(g.opponent)}<br>scored</span>
      <button data-action="opp" data-s="OPP1">+1</button>
      <button data-action="opp" data-s="OPP2">+2</button>
      <button data-action="opp" data-s="OPP3">+3</button>
    </div>
    <div class="row" style="margin-top:14px">
      <button class="grow" data-action="undo" ${g.events.length ? '' : 'disabled'}>↶ Undo last</button>
      <button class="grow btn-ghost" data-action="end-game">End game</button>
    </div>
    ${recent ? `<div class="log"><div class="muted small">Recent (tap ✕ to remove)</div>${recent}</div>` : ''}
  `;
}

function toggleRow(key, label, note) {
  const on = rotationOpts()[key];
  return `<div class="mix-item"><span class="grow">${label}<br><span class="muted small">${note}</span></span>
    <button class="toggle ${on ? 'on' : ''}" data-action="rot-opt" data-k="${key}" aria-pressed="${on}">${on ? 'On' : 'Off'}</button></div>`;
}
function viewPlan(g) {
  const players = [...g.players].sort(byNumber);
  if (!players.length) return '<div class="empty">No players in this game. Use ⋯ → Players dressed.</div>';
  const counts = planCounts(g), played = quartersPlayed(g);
  const vals = players.map(p => counts[p.id]);
  const max = Math.max(...vals);
  const time = players.map(p => `
    <div class="pt-item ${max - counts[p.id] >= 2 ? 'low' : ''}">
      <b class="num" style="width:34px">#${esc(p.num)}</b><span class="grow">${esc(p.name)} ${tags(g, p.id)}</span>
      <span class="num c">${counts[p.id]}</span><span class="num c muted">${played[p.id]}</span></div>`).join('');
  const shift = (q, part) => {
    const ids = planFor(g, q, part), on = new Set(ids);
    const full = ids.length === COURT_SIZE;   // full groups show in position order
    const five = full ? ids.map(id => g.players.find(p => p.id === id)) : ids.map(id => g.players.find(p => p.id === id)).sort(byNumber);
    const bench = players.filter(p => !on.has(p.id));
    // ⚓ marks a mid-quarter player who was also in the quarter's starting five: she stays on all quarter
    const stays = new Set(part === 'sub' ? planFor(g, q, 'start') : []);
    return `<button class="plan-shift" data-action="plan-edit" data-q="${q}" data-part="${part}">
      <span class="small muted">${SHIFTS[part]}${ids.length < COURT_SIZE ? ` · ${ids.length}/${COURT_SIZE}` : ''} ${warnHTML(groupWarnings(g, ids))}</span>
      <span class="plan-five">${five.map((p, i) => `<span class="pchip ${stays.has(p.id) ? 'stays' : ''}">${full ? `<b class="pos-txt">${POSITIONS[i]}</b> ` : ''}#${esc(p.num)} ${esc(p.name)}${tags(g, p.id)}${stays.has(p.id) ? ' <span class="anchor" title="Stays on all quarter">⚓ stays on</span>' : ''}</span>`).join('') || '<span class="muted">Tap to pick 5</span>'}</span>
      ${ids.length ? `<span class="small muted">Bench: ${bench.map(p => esc(p.name)).join(', ') || '—'}</span>` : ''}
    </button>`;
  };
  const qNote = q => isStarted(g, q) ? '<span class="muted small">In progress — use ⇄ Sub on Track to change who’s on</span>'
    : isPinned(g, q) && planFor(g, q, 'start').length ? `<span class="muted small">Track lineup changed by hand · <span class="link" data-action="plan-use" data-q="${q}">Use plan</span></span>` : '';
  const cards = PLAN_QS.map(q => `<div class="card"><div class="row spread"><b>${q}</b>${qNote(q)}</div>${Object.keys(SHIFTS).map(part => shift(q, part)).join('')}</div>`).join('');
  // Grade mix: one stepper per grade among tonight's players
  const grades = GRADES.filter(gr => players.some(p => gradeOf(g, p.id) === gr));
  const mix = db.gradeMix || {};
  const mixRow = grades.length ? grades.map(gr => {
    const n = mix[gr] || 0, dressed = players.filter(p => gradeOf(g, p.id) === gr).length;
    return `<div class="mix-item"><span class="grow">${gradeName(gr)} grade <span class="muted small">(${dressed} here)</span></span>
      <button data-action="mix" data-gr="${gr}" data-d="-1" ${n ? '' : 'disabled'} aria-label="Fewer">−</button>
      <b class="num">${n}</b>
      <button data-action="mix" data-gr="${gr}" data-d="1" aria-label="More">+</button></div>`;
  }).join('') : '<p class="muted small" style="margin:0">Add each player’s grade on the Roster tab to set a grade mix.</p>';
  return `
    <div class="row">
      <button class="grow btn-primary" data-action="plan-auto">✨ Auto-fill fair rotation</button>
      <button class="btn-ghost" data-action="plan-clear">Clear</button>
    </div>
    <button class="btn-block" style="margin-top:8px" data-action="print-game">🖨 Print roster &amp; lineups</button>
    <p class="muted small">Plan a starting five and a mid-quarter group for each quarter. A quarter’s planned five is on the court until it starts, and ⇄ Sub offers the planned change with one tap.</p>
    <div class="card">
      <b>Every group of 5 needs at least</b>
      <div class="mix-item"><span class="grow">Point guard <span class="muted small">(${players.filter(p => roleOf(g, p.id) === 'PG').length} here)</span></span><b class="num">${MIN_PG}</b></div>
      ${mixRow}
      <b style="display:block;margin-top:14px">Options</b>
      ${toggleRow('useStarters', 'Start Q1 with my starters',
        starterIds(g).length ? `${starterIds(g).length} ★ starter${starterIds(g).length === 1 ? '' : 's'} here` : 'mark ★ starters on the Roster tab')}
      ${toggleRow('anchor', 'Keep 1 player on for the whole quarter', 'the rest of the line changes mid-quarter')}
      <p class="muted small" style="margin:8px 0 0">Auto-fill and ✨ Suggest follow these, then even out playing time. Applies to every game.</p>
    </div>
    <h2>Playing time</h2>
    <div class="card pt">
      <div class="pt-item small muted"><span class="grow">Player</span><span class="c">Planned<br>shifts</span><span class="c">Quarters<br>played</span></div>
      ${time}
    </div>
    ${cards}`;
}

function describe(g, e) {
  if (e.s in OPP) return `<span class="muted">${esc(g.opponent)} +${OPP[e.s]}</span>`;
  const p = g.players.find(x => x.id === e.p);
  return `<b>${esc(p ? playerLabel(p) : '?')}</b> · ${STATS[e.s] ? STATS[e.s].label : e.s}`;
}

function viewBox(g, b) {
  const cols = ['PTS', 'FG', 'FG%', '3PT', 'FT', 'REB', 'OR', 'DR', 'AST', 'STL', 'BLK', 'TO', 'PF'];
  const cells = L => [L.PTS, `${L.FGM}-${L.FGA}`, pct(L.FGM, L.FGA), `${L.TPM}-${L.TPA}`, `${L.FTM}-${L.FTA}`,
    L.OREB + L.DREB, L.OREB, L.DREB, L.AST, L.STL, L.BLK, L.TO, L.PF];
  const players = [...g.players].sort(byNumber);
  const top = players.reduce((m, p) => Math.max(m, (b.lines[p.id] || emptyLine()).PTS), 0);
  const rows = players.map(p => {
    const L = b.lines[p.id] || emptyLine();
    return `<tr><td class="name">${esc(playerLabel(p))}</td>${cells(L).map((c, i) => `<td class="${i === 0 && top > 0 && L.PTS === top ? 'hi' : ''}">${c}</td>`).join('')}</tr>`;
  }).join('');
  const qs = periodsPlayed(g, b);
  return `
    <button class="btn-block" style="margin-bottom:10px" data-action="share-image">📸 Share stats image for parents</button>
    <div class="table-wrap"><table>
      <tr><th class="name">Player</th>${cols.map(c => `<th>${c}</th>`).join('')}</tr>
      ${rows}
      <tr class="total"><td class="name">Team</td>${cells(b.team).map(c => `<td>${c}</td>`).join('')}</tr>
    </table></div>
    <h2>By quarter</h2>
    <div class="table-wrap"><table>
      <tr><th class="name"></th>${qs.map(q => `<th>${q}</th>`).join('')}<th>T</th></tr>
      <tr><td class="name">${esc(db.teamName)}</td>${qs.map(q => `<td>${b.byQ[q].us}</td>`).join('')}<td><b>${b.team.PTS}</b></td></tr>
      <tr><td class="name">${esc(g.opponent)}</td>${qs.map(q => `<td>${b.byQ[q].them}</td>`).join('')}<td><b>${b.opp}</b></td></tr>
    </table></div>
    ${positionsTable(g, qs)}
    <p class="muted small">FG includes 2s and 3s. Swipe the table sideways to see every column.</p>
  `;
}
function positionsTable(g, qs) {
  const pos = g.pos || {};
  if (!qs.some(q => pos[q] && Object.keys(pos[q]).length)) return '';
  const rows = [...g.players].sort(byNumber).map(p => `<tr><td class="name">${esc(playerLabel(p))}</td>${qs.map(q =>
    `<td>${((pos[q] && pos[q][p.id]) || []).join('/') || '<span class="muted">–</span>'}</td>`).join('')}</tr>`).join('');
  return `
    <h2>Positions</h2>
    <div class="table-wrap"><table>
      <tr><th class="name">Player</th>${qs.map(q => `<th>${q}</th>`).join('')}</tr>
      ${rows}
    </table></div>`;
}

function viewShare(g, b) {
  return `
    <h2 style="margin-top:0">For parents</h2>
    <div class="stack">
      <button class="btn-primary btn-big" data-action="share-image">📸 Share stats image</button>
      <p class="muted small" style="margin:0">Opens your phone's share menu: pick <b>TeamSnap ONE</b>, or <b>Save Image</b> and attach it in a TeamSnap message or post. It shows points, shooting, rebounds, assists, steals and blocks. Turnovers and fouls stay off.</p>
      <img class="stats-img" id="stats-img" alt="Stats image preview">
    </div>
    <h2>Other ways to share</h2>
    <div class="stack">
      <button data-action="share-csv">📤 Share CSV file</button>
      <button data-action="share-text">💬 Share text summary</button>
      <button data-action="copy-text">📋 Copy text summary</button>
      <button class="btn-ghost" data-action="download-csv">⬇️ Download CSV</button>
    </div>
    <h2>Send to another coach</h2>
    <div class="stack">
      <button data-action="share-game">📦 Share game file</button>
      <p class="muted small" style="margin:0">A game file can be imported into another phone's JV Stats with <b>Games → Import game file</b>. It includes every stat, so the box score comes out identical.</p>
    </div>
    <h2>Preview</h2>
    <pre class="summary">${esc(summaryText(g, b))}</pre>
  `;
}

/* ---------- Export ---------- */
function summaryText(g, b = box(g)) {
  const r = result(g, b);
  const lines = [];
  lines.push(`${db.teamName} ${g.home ? 'vs' : '@'} ${g.opponent}${r ? ` — ${r}` : ''} ${b.team.PTS}-${b.opp}${g.final ? '' : ' (in progress)'}`);
  lines.push(fmtDate(g.date));
  lines.push('By quarter: ' + periodsPlayed(g, b).map(q => `${q} ${b.byQ[q].us}-${b.byQ[q].them}`).join(' | '));
  const T = b.team;
  lines.push(`Team: FG ${T.FGM}-${T.FGA} (${pct(T.FGM, T.FGA)}), 3PT ${T.TPM}-${T.TPA}, FT ${T.FTM}-${T.FTA} (${pct(T.FTM, T.FTA)}), REB ${T.OREB + T.DREB}, AST ${T.AST}, STL ${T.STL}, TO ${T.TO}`);
  lines.push('');
  const players = [...g.players].sort((a, c) => (b.lines[c.id] || emptyLine()).PTS - (b.lines[a.id] || emptyLine()).PTS || byNumber(a, c));
  for (const p of players) {
    const L = b.lines[p.id] || emptyLine();
    const parts = [`${L.PTS} pt${L.PTS === 1 ? '' : 's'}`];
    if (L.FGA) parts.push(`${L.FGM}-${L.FGA} FG`);
    if (L.TPA) parts.push(`${L.TPM}-${L.TPA} 3PT`);
    if (L.FTA) parts.push(`${L.FTM}-${L.FTA} FT`);
    if (L.OREB + L.DREB) parts.push(`${L.OREB + L.DREB} reb`);
    if (L.AST) parts.push(`${L.AST} ast`);
    if (L.STL) parts.push(`${L.STL} stl`);
    if (L.BLK) parts.push(`${L.BLK} blk`);
    if (L.TO) parts.push(`${L.TO} to`);
    if (L.PF) parts.push(`${L.PF} pf`);
    lines.push(`${playerLabel(p)}: ${parts.join(', ')}`);
  }
  return lines.join('\n');
}

/* ---------- Printing: page 1 is the dressed roster for the scorer, page 2 the quarter lineups ---------- */
function printSheets(g) {
  const head = `<div class="ph"><div class="ph-t">${esc(db.teamName)} ${g.home ? 'vs' : '@'} ${esc(g.opponent)}</div><div>${fmtDate(g.date)}</div></div>`;
  const roster = [...g.players].sort(byNumber).map(p =>
    `<tr><td class="p-num">${esc(p.num)}</td><td>${esc(p.name)}</td></tr>`).join('');
  let anyStays = false;
  const group = (q, part) => {
    const ids = planFor(g, q, part), full = ids.length === COURT_SIZE;
    const stays = new Set(part === 'sub' ? planFor(g, q, 'start') : []);
    const rows = ids.map((id, i) => {
      const p = g.players.find(x => x.id === id);
      if (stays.has(id)) anyStays = true;
      return `<tr><td class="p-pos">${full ? POSITIONS[i] : ''}</td><td class="p-num">${esc(p.num)}</td><td>${esc(p.name)}${stays.has(id) ? ' ⚓' : ''}</td></tr>`;
    }).join('');
    return `<div class="p-part">${part === 'start' ? 'Start' : 'Mid-quarter'}</div>
      <table class="p-line">${rows || '<tr><td class="p-empty">—</td></tr>'}</table>`;
  };
  const quarters = PLAN_QS.map(q => `<div class="p-q"><div class="p-qh">${q}</div>${group(q, 'start')}${group(q, 'sub')}</div>`).join('');
  const planned = shiftOrder().some(([q, part]) => planFor(g, q, part).length);
  return `
    <section class="print-page">
      ${head}
      <h2>Roster</h2>
      <table class="p-roster"><tr><th>#</th><th>Player</th></tr>${roster}</table>
      <p class="p-foot">${g.players.length} players</p>
    </section>
    ${planned ? `<section class="print-page">
      ${head}
      <h2>Lineups</h2>
      <div class="p-qs">${quarters}</div>
      ${anyStays ? '<p class="p-foot">⚓ stays on for the whole quarter</p>' : ''}
    </section>` : ''}`;
}

function csvCell(v) { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }
function gameCSV(g) {
  const b = box(g);
  const rows = [];
  rows.push(['Team', db.teamName], ['Opponent', g.opponent], ['Date', g.date], ['Location', g.home ? 'Home' : 'Away'],
    ['Final score', `${b.team.PTS}-${b.opp}`], ['Status', g.final ? 'Final' : 'In progress'], []);
  rows.push(['#', 'Player', 'PTS', 'FGM', 'FGA', 'FG%', '3PM', '3PA', '3P%', 'FTM', 'FTA', 'FT%', 'OREB', 'DREB', 'REB', 'AST', 'STL', 'BLK', 'TO', 'PF']);
  const cp = (m, a) => a ? Math.round((m / a) * 100) + '%' : '';
  const line = (num, name, L) => [num, name, L.PTS, L.FGM, L.FGA, cp(L.FGM, L.FGA), L.TPM, L.TPA, cp(L.TPM, L.TPA),
    L.FTM, L.FTA, cp(L.FTM, L.FTA), L.OREB, L.DREB, L.OREB + L.DREB, L.AST, L.STL, L.BLK, L.TO, L.PF];
  [...g.players].sort(byNumber).forEach(p => rows.push(line(p.num, p.name, b.lines[p.id] || emptyLine())));
  rows.push(line('', 'TEAM', b.team), []);
  const qs = periodsPlayed(g, b);
  rows.push(['Quarter', ...qs, 'Total']);
  rows.push([db.teamName, ...qs.map(q => b.byQ[q].us), b.team.PTS]);
  rows.push([g.opponent, ...qs.map(q => b.byQ[q].them), b.opp]);
  const pos = g.pos || {};
  if (qs.some(q => pos[q] && Object.keys(pos[q]).length)) {
    rows.push([], ['Positions', ...qs]);
    [...g.players].sort(byNumber).forEach(p => rows.push([playerLabel(p), ...qs.map(q => ((pos[q] && pos[q][p.id]) || []).join('/'))]));
  }
  return rows.map(r => r.map(csvCell).join(',')).join('\r\n');
}
function csvFileName(g, ext = 'csv') {
  const opp = g.opponent.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'game';
  return `${g.date}_${g.home ? 'vs' : 'at'}_${opp}.${ext}`;
}

/* ---------- Game files (send a game to another coach) ---------- */
const GAME_FILE = 'jvstats-game';
function gameFile(g) {
  return JSON.stringify({ format: GAME_FILE, version: 1, exported: Date.now(), teamName: db.teamName, game: g }, null, 2);
}
// Validates an imported game and links its players to this phone's roster (by number + name, then number).
// IDs end up inside the app's HTML, so an imported ID must be plain letters, numbers, - or _
const safeId = v => typeof v === 'string' && /^[\w-]{1,40}$/.test(v) ? v : null;
function cleanImportedGame(raw) {
  const g = raw && raw.game;
  if (!g || !Array.isArray(g.players) || !Array.isArray(g.events) || typeof g.opponent !== 'string') return null;
  const idMap = {}, used = new Set();
  const players = g.players.filter(p => p && p.id).map(p => {
    const num = String(p.num ?? '').trim(), name = String(p.name ?? '').trim();
    const open = db.roster.filter(r => !used.has(r.id));
    const mine = open.find(r => r.num === num && r.name.toLowerCase() === name.toLowerCase())
      || (open.filter(r => r.num === num).length === 1 ? open.find(r => r.num === num) : null);
    idMap[p.id] = mine ? mine.id : safeId(p.id) || uid();
    used.add(idMap[p.id]);
    return { id: idMap[p.id], num, name, role: ROLES[p.role] ? p.role : '', grade: GRADES.includes(p.grade) ? p.grade : '' };
  });
  const remap = ids => Array.isArray(ids) ? ids.map(id => idMap[id]).filter(Boolean) : [];   // drops anyone not in the game
  const lineups = {}, played = {}, plan = {}, pos = {}, started = {}, pinned = {};
  PERIODS.forEach(q => {
    if (g.started && g.started[q]) started[q] = true;
    if (g.pinned && g.pinned[q]) pinned[q] = true;
    if (g.lineups && Array.isArray(g.lineups[q])) lineups[q] = remap(g.lineups[q]);
    if (g.played && Array.isArray(g.played[q])) played[q] = remap(g.played[q]);
    if (g.pos && g.pos[q] && typeof g.pos[q] === 'object') {
      pos[q] = Object.fromEntries(Object.entries(g.pos[q]).filter(([id]) => idMap[id]).map(([id, list]) =>
        [idMap[id], Array.isArray(list) ? list.filter(x => POSITIONS.includes(x)) : []]));
    }
  });
  PLAN_QS.forEach(q => { if (g.plan && g.plan[q]) plan[q] = { start: remap(g.plan[q].start), sub: remap(g.plan[q].sub) }; });
  return {
    id: safeId(g.id) || uid(),
    created: Number(g.created) || Date.now(),
    opponent: g.opponent.trim() || 'Opponent',
    date: /^\d{4}-\d{2}-\d{2}$/.test(g.date) ? g.date : today(),
    home: !!g.home,
    period: PERIODS.includes(g.period) ? g.period : 'Q1',
    final: !!g.final,
    players, lineups, played, plan, pos, started, pinned, planOrdered: !!g.planOrdered,
    events: g.events.filter(e => e && (e.s in STATS || e.s in OPP)).map(e => ({
      id: safeId(e.id) || uid(), p: (e.p && idMap[e.p]) || null,
      s: e.s, q: PERIODS.includes(e.q) ? e.q : 'Q1', t: Number(e.t) || 0,
    })),
    importedFrom: typeof raw.teamName === 'string' ? raw.teamName : '',
    imported: Date.now(),
  };
}
async function importGameFiles(files) {
  let added = 0, lastId = null;
  for (const file of files) {
    let data;
    try { data = JSON.parse(await file.text()); } catch (e) { data = null; }
    if (data && Array.isArray(data.games) && Array.isArray(data.roster)) {
      toast('That is a full backup — use Settings → Restore'); continue;
    }
    const g = data && data.format === GAME_FILE ? cleanImportedGame(data) : null;
    if (!g) { toast(`${file.name} isn't a JV Stats game file`); continue; }
    const label = `${g.home ? 'vs' : '@'} ${g.opponent} (${fmtDate(g.date)})`;
    const same = db.games.find(x => x.id === g.id);
    if (same) {
      if (!confirm(`You already have the game ${label}. Replace it with the imported copy?`)) continue;
      db.games = db.games.filter(x => x.id !== g.id);
    } else if (db.games.some(x => x.date === g.date && x.opponent.toLowerCase() === g.opponent.toLowerCase())
      && !confirm(`You already have a game ${label}. Import this one as a separate game?`)) continue;
    db.games.push(g); added++; lastId = g.id;
  }
  if (!added) return;
  save();
  if (added === 1) {
    Object.assign(state, { view: 'game', gameId: lastId, sub: 'box', selected: null });
    window.scrollTo(0, 0);
  }
  render(); toast(added === 1 ? 'Game imported' : `${added} games imported`);
}
function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
async function shareFile(name, text, type) {
  const file = new File([text], name, { type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); }
    catch (e) { if (e.name !== 'AbortError') { download(name, text, type); toast('Sharing failed — downloaded instead'); } }
  } else {
    download(name, text, type);
    toast('Sharing files not supported here — downloaded instead');
  }
}
const shareCSV = g => shareFile(csvFileName(g), gameCSV(g), 'text/csv');
const shareGame = g => shareFile(csvFileName(g, 'json'), gameFile(g), 'application/json');
async function shareText(g) {
  const text = summaryText(g);
  if (navigator.share) {
    try { await navigator.share({ text }); } catch (e) { if (e.name !== 'AbortError') copyText(text); }
  } else copyText(text);
}
/* ---------- Share images for parents (TeamSnap, texts) ---------- */
// Draws a card: a colored header, an optional score-by-quarter block, then a stats table.
// cols: [[heading, cell(row)]], rows: [{ num, name, bold, hi }], hiCol: column whose top value is highlighted.
function cardImage({ title, sub, big, badge, badgeColor, quarters, cols, rows, notes = [] }) {
  const pad = 48, numW = 76, nameW = 280, colW = 104, rowH = 62, font = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
  const W = Math.max(1080, pad * 2 + numW + nameW + cols.length * colW);
  const headH = 250, qH = quarters ? 3 * 56 + 40 : 0, tableH = (rows.length + 1) * rowH + 30, footH = 50 + notes.length * 36;
  const H = headH + qH + tableH + footH;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const x = c.getContext('2d');
  const txt = (s, X, Y, size, o = {}) => {
    x.font = `${o.weight || 400} ${size}px ${font}`;
    x.fillStyle = o.color || '#111827';
    x.textAlign = o.align || 'left';
    x.textBaseline = 'middle';
    let str = String(s);
    if (o.max) while (str.length > 1 && x.measureText(str).width > o.max) str = str.slice(0, -2) + '…';
    x.fillText(str, X, Y);
  };
  x.fillStyle = '#fff'; x.fillRect(0, 0, W, H);
  // Header
  x.fillStyle = '#1e3a8a'; x.fillRect(0, 0, W, headH);
  txt(title, pad, 62, 40, { weight: 800, color: '#fff', max: W - pad * 2 });
  txt(sub, pad, 112, 28, { color: '#c7d2fe', max: W - pad * 2 });
  txt(big, pad, 186, 76, { weight: 800, color: '#fff' });
  if (badge) txt(badge, W - pad, 186, 40, { weight: 800, align: 'right', color: badgeColor || '#e5e7eb' });
  // Score by quarter
  let y = headH + 40;
  if (quarters) {
    const { qs, teams } = quarters, qX = i => pad + nameW + 60 + i * 110;
    qs.forEach((q, i) => txt(q, qX(i), y, 26, { weight: 700, color: '#6b7280', align: 'center' }));
    txt('Final', qX(qs.length), y, 26, { weight: 700, color: '#6b7280', align: 'center' });
    teams.forEach(([name, byQ, tot], j) => {
      const ry = y + 56 * (j + 1);
      txt(name, pad, ry, 30, { weight: 600, max: nameW + 40 });
      byQ.forEach((v, i) => txt(v, qX(i), ry, 30, { align: 'center' }));
      txt(tot, qX(qs.length), ry, 32, { weight: 800, align: 'center' });
    });
  }
  // Stats table
  y = headH + qH + 20;
  const colX = i => pad + numW + nameW + i * colW + colW / 2;
  x.fillStyle = '#f3f4f6'; x.fillRect(0, y, W, rowH);
  txt('#', pad + numW / 2, y + rowH / 2, 24, { weight: 700, color: '#6b7280', align: 'center' });
  txt('Player', pad + numW, y + rowH / 2, 24, { weight: 700, color: '#6b7280' });
  cols.forEach(([h], i) => txt(h, colX(i), y + rowH / 2, 24, { weight: 700, color: '#6b7280', align: 'center' }));
  rows.forEach(r => {
    y += rowH;
    if (r.bold) { x.fillStyle = '#e0e7ff'; x.fillRect(0, y, W, rowH); }
    x.fillStyle = '#e5e7eb'; x.fillRect(pad, y + rowH - 1, W - pad * 2, 1);
    const cy = y + rowH / 2;
    txt(r.num ?? '', pad + numW / 2, cy, 30, { weight: 800, align: 'center' });
    txt(r.name, pad + numW, cy, 30, { weight: r.bold ? 800 : 500, max: nameW - 12 });
    cols.forEach(([, f], i) => {
      const hi = r.hi && r.hi.includes(i);
      txt(f(r), colX(i), cy, 30, { weight: r.bold || hi ? 800 : 400, color: hi ? '#1d4ed8' : '#111827', align: 'center' });
    });
  });
  y += rowH + 20;
  notes.forEach(n => { y += 36; txt(n, pad, y - 18, 22, { color: '#6b7280', max: W - pad * 2 - 140 }); });
  txt('JV Stats', W - pad, H - 30, 22, { color: '#9ca3af', align: 'right' });
  return c;
}
// One game: leaves out turnovers and fouls on purpose.
function statsImage(g) {
  const b = box(g), r = result(g, b), T = b.team;
  const cols = [['PTS', s => s.L.PTS], ['FG', s => `${s.L.FGM}-${s.L.FGA}`]];
  if (T.TPA) cols.push(['3PT', s => `${s.L.TPM}-${s.L.TPA}`]);
  cols.push(['FT', s => `${s.L.FTM}-${s.L.FTA}`], ['REB', s => s.L.OREB + s.L.DREB], ['AST', s => s.L.AST], ['STL', s => s.L.STL]);
  if (T.BLK) cols.push(['BLK', s => s.L.BLK]);
  const players = [...g.players].sort(byNumber);
  const top = players.reduce((m, p) => Math.max(m, (b.lines[p.id] || emptyLine()).PTS), 0);
  const rows = players.map(p => {
    const L = b.lines[p.id] || emptyLine();
    return { num: p.num, name: p.name, L, hi: top > 0 && L.PTS === top ? [0] : [] };
  });
  rows.push({ name: 'Team', L: T, bold: true });
  const qs = periodsPlayed(g, b);
  return cardImage({
    title: `${db.teamName} ${g.home ? 'vs' : '@'} ${g.opponent}`, sub: fmtDate(g.date),
    big: `${T.PTS} – ${b.opp}`,
    badge: r === 'W' ? 'WIN' : r === 'L' ? 'LOSS' : r === 'T' ? 'TIE' : 'IN PROGRESS',
    badgeColor: r === 'W' ? '#86efac' : r === 'L' ? '#fca5a5' : '#e5e7eb',
    quarters: { qs, teams: [[db.teamName, qs.map(q => b.byQ[q].us), T.PTS], [g.opponent, qs.map(q => b.byQ[q].them), b.opp]] },
    cols, rows,
  });
}
// The season: playing time first (games and quarters played), then a few stats. No turnovers or fouls.
function seasonImage() {
  const S = seasonStats(), T = S.team;
  const avgQ = s => s.bold ? '' : s.gp ? (s.qtrs / s.gp).toFixed(1) : '0.0';
  const cols = [['GP', s => s.gp], ['QTRS', s => s.qtrs], ['Q/G', avgQ],
    ['PTS', s => s.L.PTS], ['PPG', s => s.gp ? (s.L.PTS / s.gp).toFixed(1) : '0.0'],
    ['REB', s => s.L.OREB + s.L.DREB], ['AST', s => s.L.AST], ['STL', s => s.L.STL]];
  const rows = [...S.players].sort((a, b) => byNumber(a.p, b.p)).map(s => ({ num: s.p.num, name: s.p.name, ...s }));
  rows.push({ name: 'Team', gp: S.games, qtrs: '', L: T, bold: true });
  const live = S.list.filter(g => !g.final).length;
  return cardImage({
    title: `${db.teamName} · Season`, sub: `${S.games} game${S.games === 1 ? '' : 's'} through ${fmtDate(S.list.map(g => g.date).sort().pop())}`,
    big: `${S.w}–${S.l}${S.t ? `–${S.t}` : ''}`, badge: 'RECORD', badgeColor: '#c7d2fe',
    cols, rows,
    notes: ['GP = games played · QTRS = quarters on the court · Q/G = quarters per game played',
      ...(live ? [`Includes ${live} game${live === 1 ? '' : 's'} still in progress.`] : [])],
  });
}
const imageName = g => csvFileName(g, 'png');
async function shareImage(canvas, name) {
  const blob = await new Promise(res => canvas.toBlob(res, 'image/png'));
  const file = new File([blob], name, { type: 'image/png' });
  const save = () => {
    const url = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); }
    catch (e) { if (e.name !== 'AbortError') { save(); toast('Sharing failed — saved the image instead'); } }
  } else { save(); toast('Image saved — attach it in TeamSnap'); }
}
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('Copied — paste into a text'); }
  catch (e) { toast('Could not copy on this device'); }
}

/* ---------- Modals ---------- */
function openModal(html) { $modal.innerHTML = html; $modal.showModal(); }
function closeModal() { $modal.close(); $modal.innerHTML = ''; }

function newGameModal() {
  if (!db.roster.length) { toast('Add players to your roster first'); state.view = 'roster'; render(); return; }
  const checks = [...db.roster].sort(byNumber).map(p => `
    <label><input type="checkbox" name="p" value="${p.id}" checked> <span class="num" style="width:36px;font-weight:700">#${esc(p.num)}</span> ${esc(p.name)}</label>`).join('');
  openModal(`
    <form data-form="new-game" autocomplete="off">
      <h2 style="margin-top:0">New game</h2>
      <label class="field"><span>Opponent</span><input name="opponent" type="text" maxlength="30" required></label>
      <div class="row">
        <label class="field grow"><span>Date</span><input name="date" type="date" value="${today()}" required></label>
        <label class="field grow"><span>Location</span><select name="home"><option value="1">Home</option><option value="0">Away</option></select></label>
      </div>
      <div class="field"><span class="muted small">Players dressed (uncheck anyone who isn't playing)</span></div>
      <div class="check-list">${checks}</div>
      <div class="row" style="margin-top:14px">
        <button type="button" class="grow btn-ghost" data-action="close-modal">Cancel</button>
        <button type="submit" class="grow btn-primary">Start game</button>
      </div>
    </form>`);
}

function editPlayerModal(id) {
  const p = db.roster.find(x => x.id === id); if (!p) return;
  openModal(`
    <form data-form="edit-player" data-id="${p.id}" autocomplete="off">
      <h2 style="margin-top:0">Edit player</h2>
      <div class="row">
        <label class="field" style="width:90px"><span>Number</span><input name="num" type="text" inputmode="numeric" maxlength="3" value="${esc(p.num)}" required></label>
        <label class="field grow"><span>Name</span><input name="name" type="text" maxlength="30" value="${esc(p.name)}" required></label>
      </div>
      <div class="row">
        <label class="field grow"><span>Role</span>${roleSelect(p.role)}</label>
        <label class="field grow"><span>Grade</span>${gradeSelect(p.grade)}</label>
      </div>
      <p class="muted small">Name and number changes apply to future games; past box scores keep the ones used at the time. Role and grade changes apply to rotation plans right away.</p>
      <div class="row">
        <button type="button" class="btn-danger" data-action="delete-player" data-id="${p.id}">Remove</button>
        <span class="grow"></span>
        <button type="button" class="btn-ghost" data-action="close-modal">Cancel</button>
        <button type="submit" class="btn-primary">Save</button>
      </div>
    </form>`);
}

function gameMenuModal() {
  const g = getGame(state.gameId); if (!g) return;
  openModal(`
    <h2 style="margin-top:0">${g.home ? 'vs' : '@'} ${esc(g.opponent)}</h2>
    <div class="stack">
      <button data-action="game-players">👥 Players dressed…</button>
      <button data-action="game-details">✏️ Edit opponent / date…</button>
      ${g.final ? '<button data-action="reopen">🔓 Reopen game</button>' : '<button data-action="end-game">🏁 End game</button>'}
      <button class="btn-danger" data-action="delete-game">🗑 Delete game</button>
      <button class="btn-ghost" data-action="close-modal">Close</button>
    </div>`);
}

function gamePlayersModal() {
  const g = getGame(state.gameId); if (!g) return;
  const inGame = new Set(g.players.map(p => p.id));
  const used = new Set(g.events.map(e => e.p));
  const all = [...g.players, ...db.roster.filter(p => !inGame.has(p.id))].sort(byNumber);
  const checks = all.map(p => {
    const locked = used.has(p.id);
    return `<label><input type="checkbox" name="p" value="${p.id}" ${inGame.has(p.id) ? 'checked' : ''} ${locked ? 'disabled' : ''}>
      <span class="num" style="width:36px;font-weight:700">#${esc(p.num)}</span> ${esc(p.name)} ${locked ? '<span class="muted small">(has stats)</span>' : ''}</label>`;
  }).join('');
  openModal(`
    <form data-form="game-players">
      <h2 style="margin-top:0">Players dressed</h2>
      <div class="check-list">${checks}</div>
      <div class="row" style="margin-top:14px">
        <button type="button" class="grow btn-ghost" data-action="close-modal">Cancel</button>
        <button type="submit" class="grow btn-primary">Save</button>
      </div>
    </form>`);
}

// Pending picks inside the Sub sheet; a swap happens once both sides are picked
let subPick = { out: null, in: null, last: '' };
function subModal() {
  const g = getGame(state.gameId); if (!g) return;
  const b = box(g);
  const court = onCourt(g);
  const onIds = new Set(court.map(p => p.id));
  const bench = g.players.filter(p => !onIds.has(p.id)).sort(byNumber);
  const chip = (p, side, slot) => {
    const L = b.lines[p.id] || emptyLine();
    const fcls = L.PF >= 5 ? 'f5' : L.PF >= 4 ? 'f4' : '';
    const pos = slot != null && court.length === COURT_SIZE ? `<span class="pos-txt">${POSITIONS[slot]}</span> ` : '';
    return `<button class="sub-chip ${subPick[side] === p.id ? 'sel' : ''} ${fcls}" data-action="sub-pick" data-side="${side}" data-id="${p.id}">
      <span>${pos}<b class="num">#${esc(p.num)}</b> ${esc(p.name)} ${tags(g, p.id)}</span>
      <span class="muted small num">${L.PTS} pt${L.PTS === 1 ? '' : 's'}${L.PF ? ` · <span class="fouls-txt">${L.PF}F</span>` : ''}</span></button>`;
  };
  const names = ids => ids.map(id => esc(g.players.find(p => p.id === id).name)).join(', ');
  const planned = Object.keys(SHIFTS).map(part => {
    const ids = planFor(g, g.period, part);
    const goingIn = ids.filter(id => !onIds.has(id)), goingOut = court.map(p => p.id).filter(id => !ids.includes(id));
    if (ids.length !== COURT_SIZE || !goingIn.length) return '';
    return `<button class="btn-block plan-go" data-action="sub-plan" data-part="${part}">
      ▶ Planned ${esc(g.period)} ${part === 'start' ? 'start' : 'sub'}<br>
      <span class="small">In: ${names(goingIn)}${goingOut.length ? ` · Out: ${names(goingOut)}` : ''}</span>
      ${groupWarnings(g, ids).length ? `<br><span class="small">${warnHTML(groupWarnings(g, ids))}</span>` : ''}</button>`;
  }).join('');
  const full = court.length >= COURT_SIZE;
  const hint = !full && !subPick.out ? `Tap bench players to put them on the court (${court.length}/${COURT_SIZE}).`
    : 'Tap who’s coming out, then who’s going in.';
  const html = `
    <h2 style="margin-top:0">Substitution · ${esc(g.period)}</h2>
    <p class="muted small" style="margin-top:-4px">${hint}</p>
    ${groupWarnings(g, [...onIds]).length ? `<p class="small" style="margin-top:-4px">${warnHTML(groupWarnings(g, [...onIds]), 'On the court: ')}</p>` : ''}
    ${planned}
    <div class="sub-cols">
      <div><div class="sub-h">On court <span class="muted num">${court.length}/${COURT_SIZE}</span></div>
        ${court.map((p, i) => chip(p, 'out', i)).join('') || '<div class="muted small">Nobody yet</div>'}</div>
      <div><div class="sub-h">Bench</div>
        ${bench.map(p => chip(p, 'in')).join('') || '<div class="muted small">Nobody on the bench</div>'}</div>
    </div>
    <div class="sub-last small">${subPick.last}</div>
    <button class="btn-primary btn-block" data-action="close-modal">Done</button>`;
  if ($modal.open) $modal.innerHTML = html; else openModal(html);
}

// Which planned shift is being edited: { q, part, msg }
let planEdit = null;
function planModal() {
  const g = getGame(state.gameId); if (!g || !planEdit) return;
  const { q, part } = planEdit;
  const order = planFor(g, q, part), on = new Set(order);
  const slots = order.length === COURT_SIZE ? `
    <div class="sub-h">Positions <span class="muted small" style="font-weight:400">— tap two players to swap</span></div>
    <div class="slot-list">${order.map((id, i) => {
      const p = g.players.find(x => x.id === id);
      return `<button class="slot ${planEdit.slot === i ? 'sel' : ''}" data-action="plan-slot" data-i="${i}">
        <b class="pos-txt">${POSITIONS[i]}</b> <span>#${esc(p.num)} ${esc(p.name)} ${tags(g, id)}</span></button>`;
    }).join('')}</div>
    <div class="sub-h" style="margin-top:12px">Players</div>` : '';
  const counts = planCounts(g), lines = box(g).lines;
  const list = [...g.players].sort(byNumber).map(p => {
    const pf = (lines[p.id] || emptyLine()).PF;
    return `<button class="sub-chip ${on.has(p.id) ? 'sel' : ''} ${pf >= 5 ? 'f5' : ''}" data-action="plan-toggle" data-id="${p.id}">
      <span><b class="num">#${esc(p.num)}</b> ${esc(p.name)} ${tags(g, p.id)}</span>
      <span class="muted small">${counts[p.id]} shift${counts[p.id] === 1 ? '' : 's'} planned</span></button>`;
  }).join('');
  const html = `
    <h2 style="margin-top:0">${q} · ${SHIFTS[part]}</h2>
    <p class="muted small" style="margin-top:-4px">${planEdit.msg || `Tap players to pick ${COURT_SIZE} (${on.size}/${COURT_SIZE}).`}</p>
    ${groupWarnings(g, [...on]).length ? `<p class="small" style="margin-top:-4px">${warnHTML(groupWarnings(g, [...on]))}</p>` : ''}
    ${slots}
    <div class="plan-pick">${list}</div>
    <div class="row" style="margin-top:12px">
      <button class="grow" data-action="plan-suggest">✨ Suggest</button>
      <button class="grow btn-primary" data-action="close-modal">Done</button>
    </div>`;
  if ($modal.open) $modal.innerHTML = html; else openModal(html);
}

function gameDetailsModal() {
  const g = getGame(state.gameId); if (!g) return;
  openModal(`
    <form data-form="game-details" autocomplete="off">
      <h2 style="margin-top:0">Game details</h2>
      <label class="field"><span>Opponent</span><input name="opponent" type="text" maxlength="30" value="${esc(g.opponent)}" required></label>
      <div class="row">
        <label class="field grow"><span>Date</span><input name="date" type="date" value="${g.date}" required></label>
        <label class="field grow"><span>Location</span><select name="home">
          <option value="1" ${g.home ? 'selected' : ''}>Home</option><option value="0" ${g.home ? '' : 'selected'}>Away</option></select></label>
      </div>
      <div class="row" style="margin-top:6px">
        <button type="button" class="grow btn-ghost" data-action="close-modal">Cancel</button>
        <button type="submit" class="grow btn-primary">Save</button>
      </div>
    </form>`);
}

/* ---------- Actions ---------- */
function record(g, s, p) {
  startQuarter(g);   // the first stat of a quarter locks in who started it
  g.events.push({ id: uid(), p: p || null, s, q: g.period, t: Date.now() });
  save(); buzz();
}

const actions = {
  nav: el => { closeModalIfOpen(); state.view = el.dataset.view; state.selected = null; render(); window.scrollTo(0, 0); },
  'new-game': () => newGameModal(),
  'open-game': el => {
    state.gameId = el.dataset.id; state.view = 'game'; state.selected = null;
    state.sub = getGame(el.dataset.id).final ? 'box' : 'track';
    render(); window.scrollTo(0, 0);
  },
  'close-modal': () => closeModal(),
  'edit-player': el => editPlayerModal(el.dataset.id),
  'delete-player': el => {
    const p = db.roster.find(x => x.id === el.dataset.id);
    if (!p || !confirm(`Remove ${playerLabel(p)} from the roster? Past games are not affected.`)) return;
    db.roster = db.roster.filter(x => x.id !== p.id); save(); closeModal(); render();
  },
  sub: el => { state.sub = el.dataset.sub; render(); },
  period: el => {
    const g = getGame(state.gameId);
    g.period = el.dataset.q;
    syncLineup(g);
    if (!onCourt(g).some(p => p.id === state.selected)) state.selected = null;
    save(); render();
  },
  'sub-modal': () => {
    const g = getGame(state.gameId);
    const sel = onCourt(g).some(p => p.id === state.selected) ? state.selected : null;
    subPick = { out: sel, in: null, last: '' };
    subModal();
  },
  'sub-pick': el => {
    const g = getGame(state.gameId);
    const side = el.dataset.side, id = el.dataset.id;
    subPick[side] = subPick[side] === id ? null : id;
    const court = onCourt(g).map(p => p.id);
    const name = pid => esc(playerLabel(g.players.find(p => p.id === pid)));
    if (subPick.out && subPick.in) {
      setCourt(g, court.map(x => x === subPick.out ? subPick.in : x));
      subPick.last = `⇄ <b>${name(subPick.in)}</b> in for ${name(subPick.out)}`;
      if (state.selected === subPick.out) state.selected = null;
      subPick.out = subPick.in = null;
      save(); buzz(); render();
    } else if (subPick.in && court.length < COURT_SIZE) {
      setCourt(g, placeLineup(g, [...court, subPick.in]));   // still forming the five: arrange by role
      subPick.last = `+ <b>${name(subPick.in)}</b> on the court`;
      subPick.in = null;
      save(); buzz(); render();
    }
    subModal();
  },
  'sub-plan': el => {
    const g = getGame(state.gameId);
    if (el.dataset.part === 'sub') startQuarter(g);   // a mid-quarter change means the quarter is under way
    const planned = planFor(g, g.period, el.dataset.part);
    setCourt(g, planned.length === COURT_SIZE ? [...planned] : placeLineup(g, planned, onCourt(g).map(p => p.id)));
    if (!onCourt(g).some(p => p.id === state.selected)) state.selected = null;
    subPick = { out: null, in: null, last: `✓ Planned ${el.dataset.part === 'start' ? 'start' : 'sub'} is on the court` };
    save(); buzz(); render(); subModal();
  },
  'plan-edit': el => { planEdit = { q: el.dataset.q, part: el.dataset.part }; planModal(); },
  'plan-toggle': el => {
    const g = getGame(state.gameId);
    const { q, part } = planEdit;
    const ids = planFor(g, q, part), id = el.dataset.id;
    planEdit.msg = ''; planEdit.slot = null;
    if (ids.includes(id)) {
      if (ids.length === COURT_SIZE) planEdit.lastFull = ids;   // so a swap keeps everyone else in her spot
      setPlan(g, q, part, ids.filter(x => x !== id));
    } else if (ids.length >= COURT_SIZE) planEdit.msg = `Already ${COURT_SIZE} picked — tap someone to take them off first.`;
    else setPlan(g, q, part, arrangeGroup(g, q, part, [...ids, id], planEdit.lastFull || prevGroup(g, q, part)));
    unpinForPlan(g, q, part);
    save(); render(); planModal();
  },
  'plan-slot': el => {
    const g = getGame(state.gameId);
    const ids = planFor(g, planEdit.q, planEdit.part), i = Number(el.dataset.i), j = planEdit.slot;
    if (j == null || j === i) { planEdit.slot = j === i ? null : i; planModal(); return; }
    [ids[i], ids[j]] = [ids[j], ids[i]];
    setPlan(g, planEdit.q, planEdit.part, ids);
    planEdit.slot = null; planEdit.lastFull = ids;
    planEdit.msg = `${esc(g.players.find(p => p.id === ids[i]).name)} → ${POSITIONS[i]}, ${esc(g.players.find(p => p.id === ids[j]).name)} → ${POSITIONS[j]}`;
    unpinForPlan(g, planEdit.q, planEdit.part);
    save(); render(); planModal();
  },
  'plan-suggest': () => {
    const g = getGame(state.gameId);
    const { q, part } = planEdit, cur = planFor(g, q, part);
    planEdit.slot = null;
    const forced = forcedFor(g, q, part);
    setPlan(g, q, part, arrangeGroup(g, q, part, suggestShift(g, q, part, seasonQuarters(g), forced),
      cur.length === COURT_SIZE ? cur : prevGroup(g, q, part)));
    unpinForPlan(g, planEdit.q, planEdit.part);
    planEdit.msg = 'Suggested the players with the fewest planned shifts who fit the group rules'
      + (forced.length ? ` (keeping ${forced.map(id => esc(g.players.find(p => p.id === id).name)).join(', ')}).` : '.');
    save(); render(); planModal();
  },
  'plan-auto': () => {
    const g = getGame(state.gameId);
    const hasPlan = shiftOrder().some(([q, part]) => planFor(g, q, part).length);
    if (hasPlan && !confirm('Replace your current plan with an evenly balanced rotation?')) return;
    g.plan = {};
    const season = seasonQuarters(g), opts = rotationOpts();
    shiftOrder().forEach(([q, part]) => {
      setPlan(g, q, part, arrangeGroup(g, q, part, suggestShift(g, q, part, season, forcedFor(g, q, part, opts))));
      unpinForPlan(g, q, part);
    });
    save(); render(); toast('Rotation filled — tap any line to adjust');
  },
  'plan-use': el => { const g = getGame(state.gameId); unpinForPlan(g, el.dataset.q, 'start'); save(); render(); },
  mix: el => {
    db.gradeMix = db.gradeMix || {};
    const gr = el.dataset.gr, n = (db.gradeMix[gr] || 0) + Number(el.dataset.d);
    const others = Object.entries(db.gradeMix).reduce((s, [k, v]) => s + (k === gr ? 0 : v), 0);
    if (n < 0 || n + others > COURT_SIZE) { toast(`A group only has ${COURT_SIZE} spots`); return; }
    db.gradeMix[gr] = n; save(); render();
    toast('Tap Auto-fill to apply the new mix');
  },
  'rot-opt': el => {
    db.rotation = rotationOpts();
    db.rotation[el.dataset.k] = !db.rotation[el.dataset.k];
    save(); render(); toast('Tap Auto-fill to apply');
  },
  starter: el => {
    const p = db.roster.find(x => x.id === el.dataset.id); if (!p) return;
    if (!p.starter && db.roster.filter(x => x.starter).length >= COURT_SIZE) { toast(`You already have ${COURT_SIZE} starters — tap a ★ to remove one first`); return; }
    p.starter = !p.starter; save(); render();
  },
  'season-mode': el => { state.seasonMode = el.dataset.mode; render(); },
  'share-season': () => shareFile(`${today()}_${db.teamName.replace(/[^a-z0-9]+/gi, '-')}_season.csv`, seasonCSV(), 'text/csv'),
  'print-game': () => {
    document.getElementById('print').innerHTML = printSheets(getGame(state.gameId));
    window.print();
  },
  'plan-clear': () => {
    if (!confirm('Clear the whole plan?')) return;
    getGame(state.gameId).plan = {}; save(); render();
  },
  select: el => { state.selected = state.selected === el.dataset.id ? null : el.dataset.id; state.posPick = null; render(); },
  pos: el => { state.posPick = state.posPick === el.dataset.id ? null : el.dataset.id; render(); },
  'pos-cancel': () => { state.posPick = null; render(); },
  'pos-to': el => {
    const g = getGame(state.gameId);
    const ids = onCourt(g).map(p => p.id);
    const from = ids.indexOf(state.posPick), to = Number(el.dataset.i);
    state.posPick = null;
    if (from < 0 || from === to) { render(); return; }
    // A position fix is a correction, so the two players drop the positions they're leaving this quarter
    const qp = (g.pos && g.pos[g.period]) || {};
    [[ids[from], POSITIONS[from]], [ids[to], POSITIONS[to]]].forEach(([id, old]) => {
      if (qp[id]) qp[id] = qp[id].filter(x => x !== old);
    });
    [ids[from], ids[to]] = [ids[to], ids[from]];
    setCourt(g, ids); save(); render();
    toast(`${g.players.find(p => p.id === ids[to]).name} → ${POSITIONS[to]}`);
  },
  stat: el => {
    const g = getGame(state.gameId);
    const p = g.players.find(x => x.id === state.selected);
    if (!p) return;
    record(g, el.dataset.s, p.id);
    const L = box(g).lines[p.id];
    state.selected = null;
    render();
    let msg = `✓ ${playerLabel(p)} · ${STATS[el.dataset.s].label}`;
    if (el.dataset.s === 'PF') msg = L.PF >= 5 ? `⛔ ${playerLabel(p)} has 5 fouls — OUT` : L.PF === 4 ? `⚠️ ${playerLabel(p)} has 4 fouls` : msg;
    toast(msg);
  },
  opp: el => { const g = getGame(state.gameId); record(g, el.dataset.s); render(); toast(`${g.opponent} +${OPP[el.dataset.s]}`); },
  undo: () => {
    const g = getGame(state.gameId); const e = g.events.pop();
    if (e) { save(); render(); toast('Undid: ' + (e.s in OPP ? `${g.opponent} +${OPP[e.s]}` : STATS[e.s].label)); }
  },
  'del-event': el => {
    const g = getGame(state.gameId);
    g.events = g.events.filter(e => e.id !== el.dataset.id); save(); render(); toast('Removed');
  },
  'game-menu': () => gameMenuModal(),
  'game-players': () => gamePlayersModal(),
  'game-details': () => gameDetailsModal(),
  'end-game': () => {
    if (!confirm('End this game and mark it final? You can reopen it later.')) return;
    const g = getGame(state.gameId); g.final = true; save(); closeModalIfOpen();
    state.sub = 'share'; state.selected = null; render(); window.scrollTo(0, 0);
  },
  reopen: () => { const g = getGame(state.gameId); g.final = false; save(); closeModalIfOpen(); state.sub = 'track'; render(); },
  'delete-game': () => {
    const g = getGame(state.gameId);
    if (!confirm(`Delete the game ${g.home ? 'vs' : '@'} ${g.opponent}? This can't be undone.`)) return;
    db.games = db.games.filter(x => x.id !== g.id); save(); closeModal(); state.view = 'games'; render();
  },
  'share-csv': () => shareCSV(getGame(state.gameId)),
  'share-game': () => shareGame(getGame(state.gameId)),
  'import-game': () => document.getElementById('import-file').click(),
  'share-text': () => shareText(getGame(state.gameId)),
  'share-image': () => { const g = getGame(state.gameId); shareImage(statsImage(g), imageName(g)); },
  'share-season-image': () => shareImage(seasonImage(), `${today()}_${db.teamName.replace(/[^a-z0-9]+/gi, '-')}_season.png`),
  'copy-text': () => copyText(summaryText(getGame(state.gameId))),
  'download-csv': () => { const g = getGame(state.gameId); download(csvFileName(g), gameCSV(g), 'text/csv'); },
  backup: () => download(`jv-stats-backup_${today()}.json`, JSON.stringify(db, null, 2), 'application/json'),
  restore: () => document.getElementById('restore-file').click(),
  wipe: () => {
    if (!confirm('Delete ALL players and games from this phone?')) return;
    if (!confirm('Are you sure? Consider backing up first.')) return;
    db = defaultDB(); save(); render(); toast('All data deleted');
  },
};
function closeModalIfOpen() { if ($modal.open) closeModal(); }
// Editing a quarter's planned start is the newest intent, so a not-yet-started quarter goes back to following the plan
function unpinForPlan(g, q, part) {
  if (part === 'start' && g.pinned && !isStarted(g, q)) delete g.pinned[q];
}

const forms = {
  'add-player': (f, fd) => {
    const num = fd.get('num').trim(), name = fd.get('name').trim();
    if (!num || !name) return;
    if (db.roster.some(p => p.num === num) && !confirm(`#${num} is already on the roster. Add anyway?`)) return;
    db.roster.push({ id: uid(), num, name, role: fd.get('role') || '', grade: fd.get('grade') || '' }); save(); render();
    const input = $app.querySelector('[data-form="add-player"] input[name="num"]'); if (input) input.focus();
    toast(`Added #${num} ${name}`);
  },
  'edit-player': (f, fd) => {
    const p = db.roster.find(x => x.id === f.dataset.id); if (!p) return;
    p.num = fd.get('num').trim(); p.name = fd.get('name').trim(); p.role = fd.get('role') || ''; p.grade = fd.get('grade') || '';
    save(); closeModal(); render();
  },
  'new-game': (f, fd) => {
    const ids = new Set(fd.getAll('p'));
    const players = db.roster.filter(p => ids.has(p.id)).map(gamePlayer);
    if (!players.length) { toast('Pick at least one player'); return; }
    const g = { id: uid(), created: Date.now(), opponent: fd.get('opponent').trim(), date: fd.get('date'),
      home: fd.get('home') === '1', period: 'Q1', final: false, players, lineups: {}, events: [] };
    db.games.push(g); save(); closeModal();
    // Start on the Plan tab to work out the lineup first
    Object.assign(state, { view: 'game', gameId: g.id, sub: 'plan', selected: null }); render(); window.scrollTo(0, 0);
  },
  'game-players': (f, fd) => {
    const g = getGame(state.gameId);
    const keep = new Set([...fd.getAll('p'), ...g.events.map(e => e.p).filter(Boolean)]);
    const existing = g.players.filter(p => keep.has(p.id));
    const have = new Set(existing.map(p => p.id));
    const added = db.roster.filter(p => keep.has(p.id) && !have.has(p.id)).map(gamePlayer);
    g.players = [...existing, ...added]; save(); closeModal(); render();
  },
  'game-details': (f, fd) => {
    const g = getGame(state.gameId);
    g.opponent = fd.get('opponent').trim(); g.date = fd.get('date'); g.home = fd.get('home') === '1';
    save(); closeModal(); render();
  },
  'team-name': (f, fd) => { db.teamName = fd.get('teamName').trim() || 'JV Girls'; save(); render(); toast('Saved'); },
};

/* ---------- Event wiring ---------- */
document.addEventListener('click', e => {
  const el = e.target.closest('[data-action]');
  if (!el || el.disabled) return;
  const fn = actions[el.dataset.action];
  if (fn) { e.preventDefault(); fn(el); }
});
document.addEventListener('submit', e => {
  const f = e.target.closest('form[data-form]');
  if (!f) return;
  e.preventDefault();
  const fn = forms[f.dataset.form];
  if (fn) fn(f, new FormData(f));
});
document.addEventListener('change', async e => {
  if (e.target.id === 'import-file' && e.target.files.length) {
    const files = [...e.target.files]; e.target.value = '';
    await importGameFiles(files); return;
  }
  if (e.target.id !== 'restore-file' || !e.target.files[0]) return;
  try {
    const data = JSON.parse(await e.target.files[0].text());
    if (!Array.isArray(data.roster) || !Array.isArray(data.games)) throw new Error('bad file');
    if (!confirm(`Restore ${data.games.length} games and ${data.roster.length} players? This replaces what's on this phone.`)) return;
    db = Object.assign(defaultDB(), data); save(); render(); toast('Restored');
  } catch (err) { toast("That doesn't look like a JV Stats backup"); }
  e.target.value = '';
});
$modal.addEventListener('click', e => { if (e.target === $modal) closeModal(); }); // tap outside to close

/* ---------- Keep screen awake while tracking (where supported) ---------- */
let wakeLock = null;
async function requestWakeLock() {
  if (wakeLock || !('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
  try { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); }
  catch (e) { wakeLock = null; }
}
function releaseWakeLock() { if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; } }
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.view === 'game' && state.sub === 'track') requestWakeLock();
});

/* ---------- Offline support ---------- */
if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;   // first install: no reload needed
    reloading = true;                             // new version installed: reload once, back to the same screen
    try { sessionStorage.setItem(RESUME_KEY, JSON.stringify({ view: state.view, gameId: state.gameId, sub: state.sub, scroll: scrollY })); } catch (e) {}
    location.reload();
  });
  window.addEventListener('load', () => { navigator.serviceWorker.register('sw.js').catch(() => {}); });
}
// Ask the browser not to clear our data when space is low
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

// After an update reload, pick up on the screen the coach was using
const RESUME_KEY = 'jvstats.resume';
try {
  const r = JSON.parse(sessionStorage.getItem(RESUME_KEY) || 'null');
  sessionStorage.removeItem(RESUME_KEY);
  if (r && (r.view !== 'game' || getGame(r.gameId))) {
    Object.assign(state, { view: r.view, gameId: r.gameId, sub: r.sub });
    render(); window.scrollTo(0, r.scroll || 0);
  } else render();
} catch (e) { render(); }
