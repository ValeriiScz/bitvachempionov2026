/* DOVOD · api/cab.js · v0.4 · 2026-12-30
   Кабинеты MAFGAME 2027: организатор, ВП региона, совет, администратор (страница mg2027-cab.html).
   Права проверяются здесь, а не на странице: чего человеку не положено видеть, то в ответ не попадает.

   Кто вошёл: 1) сессия после входа через MafGame (api/auth.js, cookie dvs); 2) пока CAB_LIVE не равно 1 - тестовый стенд:
   пароль раздела (x-mg-pass) + кем смотреть (x-cab-as). Стенд хранит свои данные (ключи cab:t:*), рабочий план mg27:* только читает.
   Любой POST обязан нести заголовок x-cab: 1 (чужой сайт такой запрос с cookie отправить не сможет).

   GET  /api/cab → {test, me, rows, reqs, msgs, feed, users, seen}
   POST /api/cab {op, ...} → то же, что GET. op: apply, edit, withdraw, claim, move, cancel, link, answer, msg, seen, ask - организатор;
        decide, req, slot, drop, change - ВП своего региона и администратор; role, invite - доступы; reset - стенд заново из рабочего плана.
   Полная страница плана для ВП, совета и администратора (mg2027-vp.html): GET ?plan=1 (с версиями; plan=2 - без них) и любой POST с plan:1 отвечают в формате api/grid.js + cab.
        op: batch (правки плана, права на каждую строку), ver (версия, администратор), open (показать слот организаторам), stop (отменить турнир), mdel (своё сообщение совету).
   Подготовка турнира (rd у строки): ready - организатор отмечает помещение, состав и просит помощь; helped - помощь закрыта (ВП или сам организатор).
   Дорожная карта (ck у строки): ck - отметить пункт или «не нужно», cka / ckd - свой пункт; шаблон списка общий - Redis tpl, правит администратор (tpl, tplreset), «Начать заново» его не стирает.
   Redis (префикс cab:t: на стенде, cab: в работе): rows, reqs, msgs, users, seen, ver, dec (HASH), lock:all, sv (версия стенда), rl:<uid>. */
export const config = { runtime: 'edge' };

const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const S = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0009\u000b-\u001f]/g, ' ').trim().slice(0, n);
const DATE = /^2027-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const LIVE = () => process.env.CAB_LIVE === '1', NS = () => LIVE() ? 'cab:' : 'cab:t:';
class No extends Error { constructor(m, s = 400) { super(m); this.s = s; } }

function env() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL, tok = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && tok ? { url, tok } : null;
}
async function redis(E, cmds) {
  const r = await fetch(E.url.replace(/\/$/, '') + '/pipeline', { method: 'POST', headers: { authorization: 'Bearer ' + E.tok, 'content-type': 'application/json' }, body: JSON.stringify(cmds) });
  if (!r.ok) throw new Error('redis ' + r.status);
  return (await r.json()).map(x => { if (x.error) throw new Error('redis: ' + x.error); return x.result; });
}
const hash = h => { const o = {}; for (let i = 0; i + 1 < (h || []).length; i += 2) try { o[h[i]] = JSON.parse(h[i + 1]); } catch (e) {} return o; };
const sha = async s => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, '0')).join('');
const nid = p => p + Date.now().toString(36) + [...crypto.getRandomValues(new Uint8Array(4))].map(b => (b % 36).toString(36)).join('');
function same(a, b) { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }

/* ---------- справочники ---------- */
const REG = {
  'Центр': ['Польша', 'Чехия', 'Словакия', 'Венгрия', 'Австрия', 'Литва', 'Латвия', 'Эстония', 'Словения'],
  'Запад': ['Германия', 'Нидерланды', 'Бельгия', 'Франция', 'Швейцария', 'Великобритания', 'Ирландия', 'Люксембург', 'Дания', 'Швеция', 'Норвегия', 'Финляндия'],
  'Юг': ['Испания', 'Португалия', 'Италия'],
  'Средиземноморье': ['Кипр', 'Израиль', 'Турция', 'Греция', 'Египет', 'Мальта'],
  'Восток': ['Молдова', 'Румыния', 'Сербия', 'Болгария', 'Черногория', 'Хорватия', 'Украина'],
  'Америка': ['США', 'Канада'], 'Прочее': ['Грузия', 'Армения', 'Казахстан', 'Другая страна']
};
const regOf = c => Object.keys(REG).find(r => REG[r].includes(c)) || '';
const TYPES = ['опен', 'командный', 'закрытый', 'финал серии', 'этап Four Seasons'];
const ROLES = ['new', 'org', 'vp', 'council', 'admin'];
const TEST = [
  { uid: 't-o1', nick: 'Организатор из Молдовы', role: 'org', regions: [] }, { uid: 't-o2', nick: 'Организатор из Дортмунда', role: 'org', regions: [] },
  { uid: 't-vpe', nick: 'ВП Восток', role: 'vp', regions: ['Восток'] }, { uid: 't-vpw', nick: 'ВП Запад', role: 'vp', regions: ['Запад'] },
  { uid: 't-vpx', nick: 'ВП Центр, Юг, Средиземноморье', role: 'vp', regions: ['Центр', 'Юг', 'Средиземноморье'] },
  { uid: 't-sov', nick: 'Член совета', role: 'council', regions: [] }, { uid: 't-adm', nick: 'Администратор', role: 'admin', regions: [] },
  { uid: 't-new', nick: 'Новый человек', role: 'new', regions: [] }
];
const addD = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const M = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const fr = (s, e) => { if (!s) return 'без даты'; const a = s.split('-'), b = (e || s).split('-'); return s === (e || s) ? +a[2] + ' ' + M[a[1] - 1] : a[1] === b[1] ? +a[2] + '-' + +b[2] + ' ' + M[a[1] - 1] : +a[2] + ' ' + M[a[1] - 1] + ' - ' + +b[2] + ' ' + M[b[1] - 1]; };
const st = n => +n ? n + '★' : 'без звёзд';

/* ---------- права ---------- */
const isAll = u => ['admin', 'council', 'vp'].includes(u.role);                              // видит план целиком
const canDec = (u, r) => u.role === 'admin' || (u.role === 'vp' && !(+r.stars >= 5) && r.owner !== u.uid && !!r.region && (u.regions || []).includes(r.region)); // решает; свой турнир ВП сам себе не одобряет
const own = (u, r) => !!r.owner && r.owner === u.uid;
const OPEN = ['слот', 'заявка', 'предварительно', 'утверждён', 'проведён'];
const pick = (r, k) => { const o = {}; for (const x of k) if (r[x] !== undefined && r[x] !== '') o[x] = r[x]; return o; };
const BASE = ['id', 'start', 'end', 'stars', 'city', 'country', 'region', 'type', 'status'];
const MINE = BASE.concat(['name', 'club', 'org', 'players', 'mg', 'mgs', 'mis', 'offer', 'wait', 'owner', 'text', 'alt', 'why', 'was', 'rd', 'ck']);
/* что из турнира видит человек; null - ничего */
function view(u, r) {
  if (r.status === 'удалён') return null;
  if (isAll(u)) return Object.assign({}, r, { dec: canDec(u, r) ? 1 : 0, own: own(u, r) ? 1 : 0 });
  if (own(u, r)) return Object.assign(pick(r, MINE), { own: 1 });
  if (r.status === 'идея' || (r.status === 'слот' && !r.open)) return r.start ? { id: 'x' + r.start + r.region, start: r.start, end: r.end, region: r.region, stars: r.stars, status: 'резерв', big: +r.stars >= 5 || /winter cyprus/i.test(r.name || '') ? 1 : undefined } : null;
  if (!OPEN.includes(r.status)) return null;
  if (r.status === 'слот') return pick(r, BASE.concat(['name', 'text', 'alt']));
  if (!r.start) return null;
  return pick(r, BASE.concat(r.status === 'заявка' ? [] : ['name', 'was'], ['утверждён', 'проведён'].includes(r.status) ? ['org', 'mg'] : []));
}

/* ---------- данные ---------- */
async function readAll(E) {
  const n = NS(), [a, b, c, d, e, src, sv, tp] = await redis(E, [['HGETALL', n + 'rows'], ['HGETALL', n + 'reqs'], ['HGETALL', n + 'msgs'], ['HGETALL', n + 'users'], ['HGETALL', n + 'seen'], ['HMGET', 'mg27:src', 'mg', 'mp'], ['GET', n + 'sv'], ['GET', n + 'tpl']]);
  const items = k => { try { return JSON.parse((src || [])[k] || '{}').items || []; } catch (x) { return []; } };
  const A = {}, P = {}; items(0).forEach(x => { A[x.mid] = x; }); items(1).forEach(x => { P[x.mid] = x; });
  const rows = hash(a); for (const k in rows) eff(rows[k], A, P);
  let tpl = TPL0; try { const x = JSON.parse(tp || 'null'); if (Array.isArray(x) && x.length) tpl = x; } catch (x) {}
  return { sv, tpl, own0: tpl === TPL0, rows, reqs: hash(b), msgs: hash(c), users: hash(d), seen: hash(e) };
}
/* турнир создан на mafgame.org: одобрен там с той же датой и звёздами - у нас «утверждён» сам */
function eff(r, A, P) {
  delete r.mis; delete r.mgs; if (!r.mg) return r;
  const a = A[r.mg], p = P[r.mg]; r.mgs = a ? 'approved' : p ? 'wait' : 'none';
  const x = a || p; if (x && r.start && (x.start !== r.start || String(x.stars || '') !== String(r.stars || ''))) r.mis = { start: x.start, end: x.end, stars: x.stars || '' };
  if (a && !r.mis && ['заявка', 'предварительно'].includes(r.status)) r.status = 'утверждён';
  return r;
}
async function seed(E) {
  const n = NS(), [raw, xs, dc] = await redis(E, [['GET', 'mg27:data'], ['HGETALL', 'mg27:x'], ['HGETALL', 'mg27:dec']]), X = hash(xs);
  let src = []; try { src = JSON.parse(raw || '{}').rows || []; } catch (e) {}
  const put = {}; let i = 0;
  for (const x0 of src) { const x = Object.assign({}, x0, X[x0.id] || {});
    if (!x.id || x.status === 'удалён') continue;
    const mg = (String(x.comment || '').match(/mafgame #(\d+)/) || String(x.id).match(/^M27-(\d+)$/) || [])[1] || '';
    const r = Object.assign(pick(x, ['id', 'start', 'end', 'name', 'stars', 'type', 'city', 'country', 'region', 'club', 'org', 'players', 'status', 'alt', 'comment', 'source', 'ask', 'told', 'app', 'ser', 'fact']), { mg, owner: x.country === 'Молдова' && x.status !== 'слот' ? 't-o1' : x.city === 'Дортмунд' ? 't-o2' : '' });
    put[r.id] = r;
  }
  const ex = [
    { id: 'EX-1', name: 'Опен в Румынии (пример)', start: '2027-04-24', end: '2027-04-25', stars: '3', type: 'опен', city: '', country: 'Румыния', region: 'Восток', status: 'слот', open: 1, text: 'Нужен весенний турнир в Румынии на 30-40 игроков. Город на выбор организатора.' },
    { id: 'EX-2', name: 'Опен в Австрии или Словакии (пример)', start: '2027-07-10', end: '2027-07-11', stars: '2', type: 'опен', city: '', country: 'Австрия', region: 'Центр', status: 'слот', open: 1, text: 'Летом в регионе пусто. Подойдёт небольшой турнир на 20-30 игроков.' },
    { id: 'EX-3', name: 'Кубок Дуная (пример)', start: '2027-08-14', end: '2027-08-15', stars: '2', type: 'опен', city: 'Кишинёв', country: 'Молдова', region: 'Восток', status: 'заявка', owner: 't-o1', org: 'Организатор из Молдовы', players: '30', text: 'Зал на 3 стола, судей двое своих.' }
  ]; ex.forEach(r => { put[r.id] = r; });
  const t = Date.now(), m = [{ row: 'EX-3', ch: 'org', uid: 't-o1', nick: 'Организатор из Молдовы', text: 'Подал заявку: 14-15 авг, 2★', ev: 1, t: t - 7200000 }, { row: 'EX-3', ch: 'org', uid: 't-o1', nick: 'Организатор из Молдовы', text: 'Если август не подходит, могу 21-22.', t: t - 7100000 }, { row: 'EX-3', ch: 'in', uid: 't-sov', nick: 'Член совета', text: 'Август пустой, я за.', t: t - 3600000 }];
  const cmds = [['DEL', n + 'rows', n + 'reqs', n + 'msgs', n + 'seen', n + 'users', n + 'ver', n + 'dec'], ['SET', n + 'sv', '3'], ['HSET', n + 'users', ...TEST.flatMap(u => [u.uid, JSON.stringify(u)])], ['HSET', n + 'msgs', ...m.flatMap(x => { const c = 'm' + (i++); return [c, JSON.stringify(Object.assign({ c }, x))]; })]];
  if ((dc || []).length) cmds.push(['HSET', n + 'dec', ...dc]);
  const K = Object.keys(put); for (let k = 0; k < K.length; k += 40) cmds.push(['HSET', n + 'rows', ...K.slice(k, k + 40).flatMap(q => [q, JSON.stringify(put[q])])]);
  cmds.push(...ex4(n, t)); await redis(E, cmds);
}
function answer(D, u) {
  const rows = [], vis = {}; for (const k in D.rows) { const v = view(u, D.rows[k]); if (v) { rows.push(v); if (v.id === k) vis[k] = D.rows[k]; } }
  const reqs = Object.values(D.reqs).filter(q => { const r = D.rows[q.row]; return r && (q.uid === u.uid || isAll(u)); });
  const msgs = [], feed = [];
  for (const m of Object.values(D.msgs)) {
    const r = D.rows[m.row]; if (!r) continue;
    if (m.pub && vis[m.row]) feed.push({ t: m.t, row: m.row, text: m.pub, city: r.city, country: r.country, name: r.name || '' });
    if (m.ch === 'in' ? isAll(u) : isAll(u) || m.to === u.uid || (own(u, r) && !m.to)) msgs.push(pick(m, ['c', 'row', 'ch', 'uid', 'nick', 'text', 't', 'ev']));
  }
  msgs.sort((a, b) => a.t - b.t); feed.sort((a, b) => b.t - a.t);
  const open = u.role === 'admin' ? Object.values(D.users) : u.role === 'vp' ? Object.values(D.users).filter(x => ['org', 'new'].includes(x.role)) : [];
  return { test: !LIVE(), me: pick(u, ['uid', 'nick', 'avatar', 'role', 'regions', 'ask']), rows, reqs, msgs, feed: feed.slice(0, 80), seen: D.seen[u.uid] || {}, users: open.map(x => pick(x, ['uid', 'nick', 'avatar', 'role', 'regions', 'ask', 'first', 'last'])), reg: REG, types: TYPES, tpl: D.tpl, tpl0: D.own0 ? 1 : 0, tests: LIVE() ? undefined : TEST.map(x => pick(D.users[x.uid] || x, ['uid', 'nick', 'role'])) };
}

/* ---------- дорожная карта ---------- */
/* k - ключ, p - этап 0-5, n - название, d - дней до старта (минус) или после конца (плюс), 0 - день старта, s - от скольких звёзд, r - обязательный, a - отмечается само */
const TPL0 = [
  ['venue', 0, 'Помещение подтверждено', -90, 0, 1, 'venue'], ['format', 0, 'Формат, число игроков, взнос и призовые', -90], ['judges', 0, 'Главный судья и судьи столов', -90, 0, 1], ['site', 0, 'Турнир открыт на mafgame.org', -75, 0, 1, 'site'],
  ['poster', 1, 'Афиша', -60], ['chat', 1, 'Канал или чат турнира', -60], ['post', 1, 'Пост с датой, ценой и ссылкой на запись', -60], ['fedpost', 1, 'Анонс в канале федерации', -55], ['invite', 1, 'Личные приглашения игрокам', -50],
  ['half', 2, 'Половина состава записана', -30, 0, 0, 'crew'], ['fees', 2, 'Взносы собраны, есть список замен', -21], ['travel', 2, 'Гостям отправлено, как доехать и где жить', -30, 3], ['who', 2, 'Посты о том, кто едет', -21, 3],
  ['roster', 3, 'Состав закрыт, рассадка готова', -5, 0, 1], ['info', 3, 'Расписание и адрес отправлены игрокам', -4], ['gear', 3, 'Столы, маски, карты, таймеры, вода', -3], ['stream', 3, 'Трансляция или запись проверена', -2, 3], ['medals', 3, 'Медали, кубки, призы', -3],
  ['open', 4, 'Регистрация и открытие', 0], ['results', 4, 'Результаты вносятся после каждого тура', 0], ['photo', 4, 'Фото столов, победителей и общее фото', 0],
  ['close', 5, 'Результаты проверены, турнир закрыт на mafgame.org', 2, 0, 1], ['money', 5, 'Призовые выплачены, сервисный сбор перечислен', 7, 0, 1], ['winners', 5, 'Пост с победителями и фото, пост в канале федерации', 2], ['video', 5, 'Записи игр выложены', 7, 3], ['thanks', 5, 'Спасибо судьям и игрокам, короткий опрос', 5], ['retro', 5, 'Итоги с ВП: что повторить, что исправить', 14],
].map(x => ({ k: x[0], p: x[1], n: x[2], d: x[3], s: x[4] || 0, r: x[5] || 0, a: x[6] || '' }));
function tplClean(L) {
  if (!Array.isArray(L) || !L.length || L.length > 80) throw new No('В списке должно быть от 1 до 80 пунктов');
  const seen = {}; return L.map(x => { const k = S(x && x.k, 24).replace(/[^a-z0-9_]/gi, ''), n = S(x && x.n, 90), p = Math.round(+x.p), d = Math.round(+x.d), s = Math.round(+x.s || 0); if (!n) throw new No('У пункта нет названия'); if (!k || seen[k]) throw new No('Два пункта с одним ключом'); seen[k] = 1; if (!(p >= 0 && p <= 5) || !(d >= -365 && d <= 120) || !(s >= 0 && s <= 6)) throw new No('Проверьте этап и срок: ' + n); return { k, p, n, d, s, r: x.r ? 1 : 0, a: ['venue', 'site', 'crew'].includes(x.a) ? x.a : '' }; });
}

/* ---------- подготовка турнира ---------- */
const VEN = { look: 'помещение ищет', talk: 'о помещении договаривается', ok: 'помещение есть', bad: 'с помещением проблема' };
const CREW = { no: 'запись ещё не открыта', go: 'состав собирается по плану', slow: 'состав собирается медленно', full: 'состав собран', bad: 'состав не собирается' };
const HELP = ['помещение', 'игроки', 'судьи', 'реклама', 'бюджет', 'другое'];
const EX4 = { id: 'EX-4', name: 'Осенний кубок (пример)', start: '2027-10-30', end: '2027-10-31', stars: '2', type: 'опен', city: 'Бухарест', country: 'Румыния', region: 'Восток', status: 'предварительно', owner: 't-o1', org: 'Организатор из Молдовы', players: '30', text: '' };
function ex4(n, t) {
  const r = Object.assign({}, EX4, { rd: { v: 'ok', c: 'bad', n: 9, t: t - 5400000, help: { w: ['игроки', 'реклама'], text: 'Записалось 9 человек, местных мало. Кто может позвать игроков из соседних стран?', t: t - 5400000 } } });
  const m = { c: 'mex4', row: 'EX-4', ch: 'org', uid: 't-o1', nick: r.org, ev: 1, t: t - 5400000, text: 'Нужна помощь: игроки, реклама. ' + r.rd.help.text };
  return [['HSET', n + 'rows', r.id, JSON.stringify(r)], ['HSET', n + 'msgs', m.c, JSON.stringify(m)], ['SET', n + 'sv', '3']];
}

/* ---------- действия ---------- */
function dates(b, need) {
  const start = S(b.start, 10); if (!start && !need) return { start: '', end: '' };
  if (!DATE.test(start) || isNaN(new Date(start)) || addD(start, 0) !== start) throw new No('Выберите дату в 2027 году');
  const days = Math.min(4, Math.max(1, +b.days || 2)); return { start, end: addD(start, days - 1) };
}
function form(b, u) {
  const o = { name: S(b.name, 120), city: S(b.city, 60), country: S(b.country, 40), type: TYPES.includes(b.type) ? b.type : 'опен', players: S(b.players, 4).replace(/\D/g, ''), text: S(b.text, 800), stars: S(b.stars, 1) };
  if (!o.name) throw new No('Напишите название турнира'); if (!o.city) throw new No('Укажите город');
  o.region = regOf(o.country); if (!o.region) throw new No('Выберите страну из списка');
  if (!/^[1-6]$/.test(o.stars)) throw new No('Выберите звёзды'); if (+o.stars > 4 && u.role !== 'admin') throw new No('Турниры 5★ и 6★ ставит федерация');
  o.alt = (Array.isArray(b.alt) ? b.alt : []).map(d => S(d, 10)).filter(d => DATE.test(d) && d !== b.start).slice(0, 3).join(',');
  return Object.assign(o, dates(b, true));
}
async function act(E, D, u, b) {
  const n = NS(), W = [], t = Date.now(), op = S(b.op, 20), id = S(b.id, 40);
  const put = r => { const x = Object.assign({}, r); delete x.mis; delete x.mgs; x.upd = t; W.push(['HSET', n + 'rows', r.id, JSON.stringify(x)]); };
  const say = (row, text, o) => { const c = nid('m'); W.push(['HSET', n + 'msgs', c, JSON.stringify(Object.assign({ c, row, ch: 'org', uid: u.uid, nick: u.nick, text, t: t + W.length }, o))]); };
  const row = () => { const r = D.rows[id]; if (!r || r.status === 'удалён' || !view(u, r) || view(u, r).id !== id) throw new No('Турнир не найден', 404); return r; };
  const mineR = () => { const r = row(); if (!own(u, r)) throw new No('Это не ваш турнир', 403); return r; };
  const decR = () => { const r = row(); if (!canDec(u, r)) throw new No('Это решает ВП региона' + (r.region ? ' ' + r.region : ''), 403); return r; };
  const reqs = r => Object.values(D.reqs).filter(q => q.row === r.id && q.st === 'open');
  const close = (q, st0, why) => W.push(['HSET', n + 'reqs', q.q, JSON.stringify(Object.assign({}, q, { st: st0, why: why || '', by: u.nick, dt: t }))]);
  const org = () => { if (u.role === 'new') throw new No('Доступ организатора ещё не открыт', 403); };
  const why = S(b.text, 800), ev = { ev: 1 };

  if (op === 'ask') { if (u.role !== 'new') throw new No('Доступ уже открыт'); if (!why) throw new No('Напишите, где и что хотите провести'); W.push(['HSET', n + 'users', u.uid, JSON.stringify(Object.assign({}, u, { ask: { text: why, country: S(b.country, 40), region: regOf(S(b.country, 40)), t } }))]); }

  else if (op === 'apply') {
    org(); const o = form(b, u); const k = Object.values(D.rows).filter(r => own(u, r) && r.status === 'заявка').length; if (k >= 12) throw new No('У вас уже 12 заявок без ответа. Дождитесь решения или отзовите лишнюю');
    const r = Object.assign({ id: nid('A'), status: 'заявка', owner: u.uid, org: u.nick, club: S(b.club, 80) }, o); put(r); say(r.id, 'Подал заявку: ' + fr(r.start, r.end) + ', ' + st(r.stars), ev); }
  else if (op === 'edit') { const r = mineR(); if (r.status !== 'заявка' || r.wait) throw new No('После ответа ВП дату и звёзды меняют через «Попросить перенос»'); const o = form(b, u), was = fr(r.start, r.end) + ', ' + st(r.stars), now = fr(o.start, o.end) + ', ' + st(o.stars); Object.assign(r, o); delete r.offer; put(r); say(id, was === now ? 'Поправил заявку' : 'Изменил заявку: ' + was + ' → ' + now, ev); }
  else if (op === 'withdraw') { const r = mineR(); if (r.status !== 'заявка') throw new No('Отозвать можно только заявку'); r.status = 'отменён'; r.why = 'Организатор отозвал заявку'; delete r.offer; delete r.wait; put(r); say(id, 'Отозвал заявку', ev); }
  else if (op === 'answer') { const r = mineR(); if (!r.offer) throw new No('Предложения уже нет'); const f = r.offer; delete r.offer; if (b.yes) { const was = fr(r.start, r.end); r.start = f.start; r.end = f.end; if (f.stars) r.stars = f.stars; if (+r.stars >= 4 && !f.adm) r.wait = 'council'; else r.status = 'предварительно'; put(r); say(id, 'Согласился: ' + was + ' → ' + fr(r.start, r.end) + ', ' + st(r.stars), ev); } else { put(r); say(id, 'Предложенная дата не подходит' + (why ? ': ' + why : ''), ev); } }
  else if (op === 'claim') { org(); const r = row(); if (r.status !== 'слот') throw new No('Организатора уже нашли'); if (!r.open) throw new No('Этот запрос ещё не открыт'); if (reqs(r).some(q => q.uid === u.uid)) throw new No('Вы уже откликнулись'); if (!why) throw new No('Напишите пару слов: где и как проведёте'); const q = nid('q'); W.push(['HSET', n + 'reqs', q, JSON.stringify({ q, row: id, kind: 'claim', uid: u.uid, nick: u.nick, city: S(b.city, 60), text: why, st: 'open', t })]); say(id, 'Хочет провести' + (S(b.city, 60) ? ' (' + S(b.city, 60) + ')' : '') + ': ' + why, { ev: 1, to: u.uid }); }
  else if (op === 'move') { const r = mineR(); if (!['предварительно', 'утверждён'].includes(r.status)) throw new No('Заявку можно изменить самому'); if (reqs(r).some(q => q.kind !== 'claim')) throw new No('Прошлая просьба ещё без ответа'); const d = dates(b, true), s0 = /^[1-4]$/.test(b.stars) ? b.stars : r.stars; if (d.start === r.start && d.end === r.end && s0 === r.stars) throw new No('Выберите новую дату или звёзды'); if (!why) throw new No('Напишите причину переноса'); const q = nid('q'); W.push(['HSET', n + 'reqs', q, JSON.stringify(Object.assign({ q, row: id, kind: 'move', uid: u.uid, nick: u.nick, stars: s0, text: why, st: 'open', t }, d))]); say(id, 'Просит перенос: ' + fr(r.start, r.end) + ' → ' + fr(d.start, d.end) + (s0 !== r.stars ? ', ' + st(r.stars) + ' → ' + st(s0) : '') + '. ' + why, ev); }
  else if (op === 'cancel') { const r = mineR(); if (!['предварительно', 'утверждён'].includes(r.status)) throw new No('Заявку можно просто отозвать'); if (reqs(r).some(q => q.kind !== 'claim')) throw new No('Прошлая просьба ещё без ответа'); if (!why) throw new No('Напишите причину'); const q = nid('q'); W.push(['HSET', n + 'reqs', q, JSON.stringify({ q, row: id, kind: 'cancel', uid: u.uid, nick: u.nick, text: why, st: 'open', t })]); say(id, 'Просит отменить турнир. ' + why, ev); }
  else if (op === 'link') { const r = row(); if (!own(u, r) && !canDec(u, r)) throw new No('Это не ваш турнир', 403); if (!['предварительно', 'утверждён'].includes(r.status)) throw new No('Сначала дождитесь ответа ВП'); const m = S(b.url, 200).match(/^(?:https?:\/\/)?(?:www\.)?mafgame\.org\/(?:[a-z]{2}\/)?tournaments\/(\d{1,7})(?:[/?#]|$)/); if (!m) throw new No('Нужна ссылка вида mafgame.org/tournaments/123'); if (Object.values(D.rows).some(x => x.id !== id && x.mg === m[1] && x.status !== 'удалён')) throw new No('Эта ссылка уже стоит у другого турнира'); r.mg = m[1]; put(r); say(id, 'Создал турнир на mafgame.org: №' + m[1], ev); }
  else if (op === 'ready') { const r = mineR(); if (!['предварительно', 'утверждён'].includes(r.status)) throw new No('Подготовку отмечают, когда место закреплено');
    const v = S(b.v, 5), c = S(b.c, 5); if (!VEN[v]) throw new No('Отметьте, что с помещением'); if (!CREW[c]) throw new No('Отметьте, как собирается состав');
    const k = S(b.n, 3).replace(/\D/g, ''), w = (Array.isArray(b.w) ? b.w : []).filter(x => HELP.includes(x)), hp = !!b.help; if (hp && !w.length) throw new No('Отметьте, с чем нужна помощь'); if (hp && !why) throw new No('Напишите пару слов, чтобы стало понятно, чем помочь');
    const old = r.rd && r.rd.help; r.rd = { v, c, n: k ? +k : '', t }; if (hp) r.rd.help = { w, text: why, t: old ? old.t : t }; put(r);
    say(id, (hp ? 'Нужна помощь: ' + w.join(', ') + '. ' + why + ' ' : old ? 'Помощь больше не нужна. ' : '') + 'Подготовка: ' + VEN[v] + ', ' + CREW[c] + (k ? ', записалось ' + k + (r.players ? ' из ' + r.players : '') : '') + '.' + (!hp && why ? ' ' + why : ''), ev); }
  else if (op === 'ck' || op === 'cka' || op === 'ckd') { const r = row(); if (!own(u, r) && !canDec(u, r)) throw new No('Список ведёт организатор турнира', 403); if (!r.owner || !['предварительно', 'утверждён', 'проведён'].includes(r.status)) throw new No('Чек-лист открывается, когда место закреплено');
    const c = r.ck = r.ck || {}, k = S(b.k, 24); c.done = c.done || {}; c.skip = c.skip || {}; c.own = c.own || [];
    if (op === 'cka') { const p = Math.round(+b.p); if (!why) throw new No('Напишите, что нужно сделать'); if (!(p >= 0 && p <= 5)) throw new No('Выберите этап'); if (c.own.length >= 30) throw new No('Своих пунктов уже 30'); c.own.push({ k: nid('u'), n: S(why, 90), p }); }
    else if (op === 'ckd') { if (!c.own.some(x => x.k === k)) throw new No('Убрать можно только свой пункт'); c.own = c.own.filter(x => x.k !== k); delete c.done[k]; }
    else { const x = D.tpl.find(z => z.k === k) || c.own.find(z => z.k === k); if (!x) throw new No('Такого пункта уже нет, обновите страницу'); if (x.a) throw new No('Этот пункт отмечается сам'); if (b.s === 'skip' && x.r) throw new No('Это обязательный пункт'); delete c.done[k]; delete c.skip[k]; if (b.s === 'done') c.done[k] = own(u, r) ? { t } : { t, by: u.nick, vp: 1 }; else if (b.s === 'skip') c.skip[k] = 1; }
    put(r); }
  else if (op === 'tpl') { if (u.role !== 'admin') throw new No('Общий список правит администратор', 403); W.push(['SET', n + 'tpl', JSON.stringify(tplClean(b.items))]); }
  else if (op === 'tplreset') { if (u.role !== 'admin') throw new No('Общий список правит администратор', 403); W.push(['DEL', n + 'tpl']); }
  else if (op === 'helped') { const r = row(); if (!own(u, r) && !canDec(u, r)) throw new No('Это закрывает ВП региона или сам организатор', 403); if (!r.rd || !r.rd.help) throw new No('Просьбу уже закрыли'); if (!own(u, r) && !why) throw new No('Напишите организатору, чем помогли'); delete r.rd.help; put(r); say(id, 'Вопрос решён.' + (why ? ' ' + why : ''), ev); }
  else if (op === 'msg') { const r = row(), ch = b.ch === 'in' ? 'in' : 'org'; if (!why) throw new No('Пустое сообщение'); if (ch === 'in' ? !isAll(u) : !(own(u, r) || canDec(u, r) || reqs(r).some(q => q.uid === u.uid))) throw new No('Сюда писать нельзя', 403); let to = r.status === 'слот' && !own(u, r) && ch === 'org' ? (canDec(u, r) ? S(b.to, 40) : u.uid) : ''; say(id, why, to ? { ch, to } : { ch }); }
  else if (op === 'seen') { const s = D.seen[u.uid] || {}; row(); s[id] = t; W.push(['HSET', n + 'seen', u.uid, JSON.stringify(s)]); D.quiet = 1; }

  else if (op === 'decide') {
    const r = decR(), a = S(b.act, 10); if (r.status !== 'заявка') throw new No('По этой заявке уже решили');
    if (a === 'ok') { if (+r.stars >= 4 && u.role !== 'admin') { if (r.wait) throw new No('Ждём решения совета'); r.wait = 'council'; put(r); say(id, 'ВП за. Турнир 4★, поэтому нужно ещё решение совета', ev); } else { delete r.wait; delete r.offer; r.status = 'предварительно'; put(r); say(id, 'Место за вами: ' + fr(r.start, r.end) + ', ' + st(r.stars) + '. Теперь создайте турнир на mafgame.org и вставьте ссылку здесь.' + (why ? ' ' + why : ''), Object.assign({ pub: 'Новый турнир в плане: ' + fr(r.start, r.end) + ', ' + st(r.stars) }, ev)); } }
    else if (a === 'offer') { const d = dates(b, true), s0 = /^[1-4]$/.test(b.stars) ? b.stars : ''; if (d.start === r.start && (!s0 || s0 === r.stars)) throw new No('Предложите другую дату или звёзды'); delete r.wait; r.offer = Object.assign({ text: why, adm: u.role === 'admin' ? 1 : 0, by: u.nick, stars: s0 && s0 !== r.stars ? s0 : '' }, d); put(r); say(id, 'Предлагает ' + fr(d.start, d.end) + (r.offer.stars ? ', ' + st(s0) : '') + (why ? '. ' + why : ''), ev); }
    else if (a === 'no') { if (!why) throw new No('Напишите организатору причину'); r.status = 'отклонён'; r.why = why; delete r.offer; delete r.wait; put(r); say(id, 'Отказано. ' + why, ev); }
    else throw new No('Неизвестное решение'); }
  else if (op === 'req') {
    const q = D.reqs[S(b.q, 40)]; if (!q || q.st !== 'open') throw new No('Эту просьбу уже закрыли'); const r = D.rows[q.row]; if (!r || !canDec(u, r)) throw new No('Это решает ВП региона', 403); const yes = !!b.yes; if (!yes && !why) throw new No('Напишите причину');
    if (q.kind === 'claim') { if (r.status !== 'слот') throw new No('Организатора уже нашли'); if (yes) { r.status = 'предварительно'; r.owner = q.uid; r.org = q.nick; if (q.city) r.city = q.city; put(r); close(q, 'yes'); say(r.id, 'Проводит ' + q.nick + ': ' + fr(r.start, r.end) + '. Теперь создайте турнир на mafgame.org и вставьте ссылку здесь.', { ev: 1, to: q.uid, pub: 'Нашли организатора: ' + fr(r.start, r.end) }); reqs(r).filter(x => x.q !== q.q).forEach(x => { close(x, 'no', 'Выбрали другого организатора'); say(r.id, 'Выбрали другого организатора', { ev: 1, to: x.uid }); }); } else { close(q, 'no', why); say(r.id, 'Отклик не приняли. ' + why, { ev: 1, to: q.uid }); } }
    else if (q.kind === 'move') { if (yes) { if (+q.stars >= 4 && +r.stars < 4 && u.role !== 'admin') throw new No('Повысить до 4★ может только совет', 403); const was = fr(r.start, r.end), ws = r.stars; r.was = { start: r.start, end: r.end, stars: r.stars }; r.start = q.start; r.end = q.end; r.stars = q.stars; put(r); close(q, 'yes'); say(r.id, 'Перенос согласован: ' + was + ' → ' + fr(r.start, r.end) + (ws !== r.stars ? ', ' + st(ws) + ' → ' + st(r.stars) : '') + (r.mg ? '. Поменяйте дату и на mafgame.org' : ''), { ev: 1, pub: was + ' → ' + fr(r.start, r.end) + (ws !== r.stars ? ', ' + st(ws) + ' → ' + st(r.stars) : '') }); } else { close(q, 'no', why); say(r.id, 'Перенос не согласован. ' + why, ev); } }
    else { if (yes) { const was = fr(r.start, r.end); r.status = 'отменён'; r.why = q.text; put(r); close(q, 'yes'); say(r.id, 'Турнир отменён', { ev: 1, pub: 'Отменён, стоял на ' + was }); } else { close(q, 'no', why); say(r.id, 'Отмена не согласована. ' + why, ev); } } }
  else if (op === 'slot') { if (!['admin', 'vp'].includes(u.role)) throw new No('Запросы создаёт ВП региона', 403); const c = S(b.country, 40), r = { id: nid('S'), status: 'слот', country: c, region: regOf(c), city: S(b.city, 60), name: S(b.name, 120) || 'Ищем организатора', type: TYPES.includes(b.type) ? b.type : 'опен', stars: /^[1-6]$/.test(b.stars) ? S(b.stars, 1) : '', text: why, owner: '', open: 1 }; Object.assign(r, dates(b, false)); if (!r.region) throw new No('Выберите страну'); if (!canDec(u, r)) throw new No('Это не ваш регион', 403); if (!r.stars) throw new No('Выберите звёзды'); if (+r.stars > 3 && u.role !== 'admin') throw new No('Запрос на 4★ и выше открывает совет', 403); put(r); say(r.id, 'Открыл запрос: ищем организатора', ev); }
  else if (op === 'drop') { const r = decR(); if (r.status !== 'слот') throw new No('Убрать можно только запрос без организатора'); r.status = 'отменён'; put(r); reqs(r).forEach(q => { close(q, 'no', 'Запрос сняли'); say(id, 'Запрос сняли', { ev: 1, to: q.uid }); }); }
  else if (op === 'change') { const r = decR(); if (!['предварительно', 'утверждён'].includes(r.status)) throw new No('Решите сначала по заявке'); const d = dates(b, true), s0 = /^[1-6]$/.test(b.stars) ? S(b.stars, 1) : r.stars; if (+s0 >= 4 && +s0 > +r.stars && u.role !== 'admin') throw new No('Повысить до ' + st(s0) + ' может только совет', 403); if (d.start === r.start && d.end === r.end && s0 === r.stars) throw new No('Ничего не изменилось'); if (!why) throw new No('Напишите причину, её увидит организатор'); const was = fr(r.start, r.end), ws = r.stars; r.was = { start: r.start, end: r.end, stars: r.stars }; Object.assign(r, d, { stars: s0 }); put(r); const tx = was + ' → ' + fr(r.start, r.end) + (ws !== s0 ? ', ' + st(ws) + ' → ' + st(s0) : ''); reqs(r).forEach(q => close(q, 'no', 'ВП поставил другую дату')); say(id, 'Изменил: ' + tx + '. ' + why + (r.mg ? ' Поменяйте и на mafgame.org.' : ''), { ev: 1, pub: tx }); }

  else if (op === 'open') { const r = decR(); if (r.status !== 'слот') throw new No('Показывать можно только слот'); if (b.on) { if (!r.start) throw new No('Сначала поставьте дату'); if (!why) throw new No('Напишите, какой турнир нужен'); r.open = 1; r.text = why; put(r); say(id, 'Открыл запрос: ищем организатора', ev); } else { delete r.open; put(r); reqs(r).forEach(q => { close(q, 'no', 'Запрос сняли'); say(id, 'Запрос сняли', { ev: 1, to: q.uid }); }); } }
  else if (op === 'stop') { const r = decR(); if (!['предварительно', 'утверждён'].includes(r.status)) throw new No('Этот турнир не стоит в плане'); if (!why) throw new No('Напишите причину, её увидит организатор'); const was = fr(r.start, r.end); r.status = 'отменён'; r.why = why; put(r); reqs(r).forEach(q => close(q, 'no', 'Турнир отменён')); say(id, 'Турнир отменён. ' + why, { ev: 1, pub: 'Отменён, стоял на ' + was }); }
  else if (op === 'mdel') { const m = D.msgs[S(b.c, 40)]; if (!m || m.ev || m.ch !== 'in' || m.uid !== u.uid) throw new No('Удалить можно только своё сообщение совету', 403); W.push(['HDEL', n + 'msgs', m.c]); }
  else if (op === 'ver') { if (u.role !== 'admin') throw new No('Версии сохраняет администратор', 403); verCmd(W, D, u, S(b.name, 80) || 'Версия', S(b.note, 400), b.auto ? 1 : 0); }
  else if (op === 'batch') {
    if (!['vp', 'admin'].includes(u.role)) throw new No('План меняет ВП региона или администратор', 403);
    const list = (Array.isArray(b.rows) ? b.rows : []).slice(0, 12); D.conf = [];
    for (const q of list) {
      const x = tidy((q && q.row) || {}), was = q && q.was ? tidy(q.was) : null, k = S(q && q.row && q.row.id, 40).replace(/[^A-Za-z0-9_.:-]/g, ''), cur = D.rows[k]; if (!k || !x.name) throw new No('У турнира нет названия');
      const nx = Object.assign({}, cur || { id: k, owner: '' }), busy = [], live = cur && cur.status !== 'удалён';
      for (const f of FK) { const v = x[f], w = was ? was[f] : null, z = S(cur && cur[f], 700); if (live && was && v === w) continue; if (live && z !== v && (!was || z !== w)) busy.push(f); else nx[f] = v; }
      if (busy.length) { D.conf.push({ id: k, name: cur.name, by: cur.by || '', f: busy }); continue; }
      if (nx.start && !DATE.test(nx.start)) throw new No('Дата должна быть в 2027 году');
      const no = deny(u, live ? cur : null, nx); if (no) throw new No(no, 403);
      if (!nx.mg) { const m = (String(nx.comment || '').match(/mafgame #(\d+)/) || k.match(/^M27-(\d+)$/) || [])[1]; if (m && !Object.values(D.rows).some(r => r.id !== k && r.mg === m && r.status !== 'удалён')) nx.mg = m; }
      if (nx.status !== 'слот') delete nx.open; nx.by = u.nick;
      const a = live ? cur : {}, moved = a.start && nx.start && (a.start !== nx.start || a.end !== nx.end), star = a.id && S(a.stars, 1) !== S(nx.stars, 1), on = PLAN.includes(a.status), now = PLAN.includes(nx.status), T0 = [];
      if (moved) T0.push(fr(a.start, a.end) + ' → ' + fr(nx.start, nx.end)); if (star) T0.push(st(a.stars) + ' → ' + st(nx.stars));
      if (moved && on) nx.was = { start: a.start, end: a.end, stars: a.stars };
      const pub = on && nx.status === 'отменён' ? 'Отменён, стоял на ' + fr(a.start, a.end) : !on && now && nx.status !== 'проведён' && nx.start ? 'Новый турнир в плане: ' + fr(nx.start, nx.end) + ', ' + st(nx.stars) : on && now && T0.length ? T0.join(', ') : '';
      if (a.id && a.status !== nx.status) T0.push('статус ' + a.status + ' → ' + nx.status);
      put(nx); if (T0.length || !a.id) say(k, a.id ? 'Изменил: ' + T0.join(', ') : 'Добавил в план', Object.assign({ ev: 1 }, pub ? { pub } : {}));
      if (a.status === 'слот' && nx.status !== 'слот') reqs(nx).forEach(z => { close(z, 'no', 'Запрос сняли'); say(k, 'Запрос сняли', { ev: 1, to: z.uid }); });
    }
    const dc = b.dec && typeof b.dec === 'object' ? Object.keys(b.dec).slice(0, 200) : []; for (const k of dc) { const v = b.dec[k], key = S(k, 90); W.push(v ? ['HSET', n + 'dec', key, JSON.stringify({ sig: S(v.sig, 60), by: u.nick, t })] : ['HDEL', n + 'dec', key]); }
    if (list.length) { const day = new Date(t).toISOString().slice(0, 10), [first] = await redis(E, [['SET', n + 'auto:' + day, '1', 'NX', 'EX', 172800]]); if (first) verCmd(W, D, u, 'Автокопия ' + day.split('-').reverse().join('.'), 'План до первой правки этого дня', 1); }
  }

  else if (op === 'role') { const x = D.users[S(b.uid, 40)]; if (!x) throw new No('Человек не найден', 404); const role = S(b.role, 10); if (!ROLES.includes(role)) throw new No('Нет такой роли'); if (u.role === 'vp') { if (!['new', 'org'].includes(x.role) || !['new', 'org'].includes(role)) throw new No('ВП открывает и закрывает доступ только организаторам', 403); if (x.role === 'new' && x.ask && x.ask.region && !(u.regions || []).includes(x.ask.region)) throw new No('Этот организатор из другого региона', 403); if (x.role === 'org' && role === 'new' && Object.values(D.rows).some(r => r.owner === x.uid && !canDec(u, r) && OPEN.includes(r.status))) throw new No('У организатора есть турниры в другом регионе, решает администратор', 403); } else if (u.role !== 'admin') throw new No('Доступы выдаёт администратор', 403); if (x.uid === u.uid && role !== 'admin') throw new No('Себя лишить прав нельзя'); const o = Object.assign({}, x, { role, by: u.nick }); if (u.role === 'admin') o.regions = role === 'vp' ? (Array.isArray(b.regions) ? b.regions : []).filter(r => REG[r]) : []; if (role !== 'new') delete o.ask; W.push(['HSET', n + 'users', x.uid, JSON.stringify(o)]); }
  else if (op === 'invite') { if (u.role !== 'admin' && u.role !== 'vp') throw new No('Нет прав', 403); const m = S(b.url, 200).match(/^(?:https?:\/\/)?(?:www\.)?mafgame\.org\/(?:[a-z]{2}\/)?user\/(\d{1,8})(?:[/?#]|$)/); if (!m) throw new No('Нужна ссылка на профиль: mafgame.org/user/123/view'); if (D.users['mg' + m[1]]) throw new No('Этот человек уже в списке'); W.push(['HSET', n + 'users', 'mg' + m[1], JSON.stringify({ uid: 'mg' + m[1], nick: S(b.nick, 40) || 'Профиль ' + m[1], role: 'org', regions: [], by: u.nick })]); }
  else throw new No('Неизвестное действие');
  if (W.length) await redis(E, W);
}

/* ---------- полная страница плана: ВП, совет, администратор ---------- */
const FK = ['start', 'end', 'name', 'stars', 'type', 'city', 'country', 'region', 'club', 'org', 'players', 'status', 'source', 'comment', 'ask', 'told', 'alt', 'app', 'ser', 'fact'];
const LEN = { start: 10, end: 10, stars: 1, name: 120, comment: 500, ask: 300, alt: 700, app: 90, status: 24, players: 16, fact: 6 }, PLAN = ['предварительно', 'утверждён', 'проведён'];
const STAT = ['слот', 'идея', 'заявка', 'предварительно', 'утверждён', 'проведён', 'отменён', 'отклонён', 'удалён'];
function tidy(r) { const o = {}; for (const f of FK) o[f] = S(r[f], LEN[f] || 80); if (o.start && !o.end) o.end = o.start; if (!STAT.includes(o.status)) o.status = 'идея'; return o; }
/* почему человек не может записать такую строку; пусто - может */
function deny(u, a, b) {
  if (a && a.owner && (a.start !== b.start || a.end !== b.end || S(a.stars, 1) !== S(b.stars, 1) || (a.status !== b.status && b.status !== 'проведён'))) return 'У турнира есть организатор: дату, звёзды и статус меняют кнопками в карточке, чтобы он увидел причину';
  if (u.role === 'admin') return '';
  if (+b.stars >= 5 || (a && +a.stars >= 5)) return 'Турниры 5★ и 6★ ставит федерация, это делает администратор';
  if (a && !canDec(u, a)) return a.region ? 'Это решает ВП региона ' + a.region : 'У турнира нет региона, решает администратор';
  if (!b.region) return 'Выберите регион'; if (!(u.regions || []).includes(b.region)) return 'Регион ' + b.region + ' не ваш';
  if (+b.stars >= 4 && !['идея', 'заявка', 'отменён', 'отклонён', 'удалён'].includes(b.status) && !(a && +a.stars >= 4 && (a.status === b.status || PLAN.includes(a.status)))) return 'Турнир 4★ ставит в план совет. Оставьте статус «заявка» и нажмите «Я за, передать совету»';
  return '';
}
function verCmd(W, D, u, name, note, auto) {
  const t = Date.now(), id = 'v' + t.toString(36) + nid('').slice(-3);
  W.push(['HSET', NS() + 'ver', id, JSON.stringify({ id, name, note, by: u.nick, t, auto, rows: Object.values(D.rows).filter(r => r.status !== 'удалён').map(r => Object.assign(tidy(r), { id: r.id })) })]);
}
async function planAns(E, D, u, vers) {
  if (!isAll(u)) throw new No('Полный план видят ВП, совет и администратор', 403);
  const n = NS(), [raw, dc, v0, v1] = await redis(E, [['GET', 'mg27:data'], ['HGETALL', n + 'dec']].concat(vers ? [['HGETALL', 'mg27:ver'], ['HGETALL', n + 'ver']] : []));
  let d = {}; try { d = JSON.parse(raw || '{}'); } catch (e) {}
  const cab = answer(D, u), rows = cab.rows; delete cab.rows;
  const o = { rows, dec: hash(dc), ref: d.ref || [], ext: d.ext || [], cfg: {}, src: 'cab', bridge: { on: false, sheet: '' }, t: Date.now(), cab }; if (D.conf) o.conf = D.conf;
  if (vers) o.vers = Object.values(hash(v0)).concat(Object.values(hash(v1))).sort((a, b) => a.t - b.t);
  return o;
}

/* ---------- кто пришёл ---------- */
async function who(E, req, D) {
  const c = (req.headers.get('cookie') || '').match(/(?:^|;\s*)dvs=([A-Za-z0-9_-]{40,64})/);
  if (c) { const [uid] = await redis(E, [['GET', 'cab:s:' + await sha(c[1])]]); if (uid) { const u = D.users[uid]; if (u) return u; } }
  if (!LIVE()) { const P = process.env.MG27_PASS || ''; if (P && same(req.headers.get('x-mg-pass') || '', P)) return D.users[S(req.headers.get('x-cab-as'), 20)] || D.users['t-o1']; }
  return null;
}
export default async function handler(req) {
  const E = env(); if (!E) return J({ msg: 'Хранилище не подключено' }, 503);
  try {
    let D = await readAll(E);
    if (!LIVE() && (!D.users['t-adm'] || !['2', '3'].includes(D.sv))) { if (!same(req.headers.get('x-mg-pass') || '', process.env.MG27_PASS || '\u0000')) return J({ msg: 'Войдите', login: !!process.env.MG_OAUTH_ID, test: !LIVE() }, 401); await seed(E); D = await readAll(E); }
    if (!LIVE() && D.sv === '2') { await redis(E, ex4(NS(), Date.now())); D = await readAll(E); }
    let u = await who(E, req, D); if (!u) return J({ msg: 'Войдите', login: !!process.env.MG_OAUTH_ID, test: !LIVE() }, 401);
    const full = new URL(req.url).searchParams.get('plan'); if (req.method === 'GET') return J(full ? await planAns(E, D, u, full === '1') : answer(D, u));
    if (req.method !== 'POST' || req.headers.get('x-cab') !== '1') return J({ msg: 'Так нельзя' }, 405);
    const raw = await req.text(); if (raw.length > 90000) return J({ msg: 'Слишком длинно' }, 413); let b; try { b = JSON.parse(raw); } catch (e) { return J({ msg: 'Плохой запрос' }, 400); }
    const [n, , ] = await redis(E, [['INCR', NS() + 'rl:' + u.uid], ['EXPIRE', NS() + 'rl:' + u.uid, 60]]); if (n > 90) return J({ msg: 'Слишком часто. Подождите минуту' }, 429);
    if (b.op === 'reset') { if (LIVE() || u.role !== 'admin') return J({ msg: 'Нет прав' }, 403); await seed(E); D = await readAll(E); return J(b.plan ? await planAns(E, D, u, 1) : answer(D, u)); }
    /* план одновременно меняет один человек: запись занимает доли секунды, остальные ждут */
    const lk = NS() + 'lock:all', tok = nid('k'), quick = b.op === 'seen'; let got = quick;
    for (let i = 0; i < 24 && !got; i++) { [got] = await redis(E, [['SET', lk, tok, 'NX', 'PX', 6000]]); if (!got) await new Promise(r => setTimeout(r, 90 + Math.random() * 90)); }
    if (!got) return J({ msg: 'План сейчас меняет другой человек. Повторите' }, 409);
    let conf; try { if (!quick) { D = await readAll(E); u = D.users[u.uid] || u; } await act(E, D, u, b); conf = D.conf; } finally { if (!quick) { const [cur] = await redis(E, [['GET', lk]]); if (cur === tok) await redis(E, [['DEL', lk]]); } }
    D = await readAll(E); u = D.users[u.uid] || u; D.conf = conf; return J(b.plan ? await planAns(E, D, u, b.op === 'ver') : answer(D, u));
  } catch (e) { return e instanceof No ? J({ msg: e.message }, e.s) : J({ msg: 'Сервер не ответил, попробуйте ещё раз' }, 500); }
}
