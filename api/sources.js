/* DOVOD · api/sources.js · v1.2 · 2026-12-30 (v1.2: mafgame.org - снова только со звёздами, сетка рейтинговая, решение Валерия)
   Источники раздела MAFGAME 2027: что откуда скачано, когда, кем и что изменилось. Страница mg2027.html, вкладка «Источники».
   Пароль раздела - заголовок x-mg-pass (env MG27_PASS), как у api/grid.js. План не меняет: только складывает снимки источников.

   GET  /api/sources                    → {src:{mg,org,eg,im}, log:[...]}
   POST /api/sources {op:'pull', src, who} → то же после скачивания; src: mg | org | eg | im

   mg  - mafgame.org, публичный список сезона 2027 (туда попадают только одобренные турниры; заявки на согласовании видны после входа)
   org - таблица заявок организаторов, читает мост Apps Script (op 'orgs', мост v1.2)
   eg  - emotion.games, запланированные офлайн-турниры
   im  - imafia.org, запланированные офлайн-турниры
   Ошибка скачивания прежний снимок не портит: пишется err и время попытки.
   Ключи Redis: mg27:src (HASH: источник → JSON), mg27:srclog (LIST, последние 60), mg27:srclock:<src> (20 с), rlg:<ip>. */
export const config = { runtime: 'edge', maxDuration: 60 };

function env() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const tok = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && tok ? { url, tok } : null;
}
async function redis(E, cmds) {
  const r = await fetch(E.url.replace(/\/$/, '') + '/pipeline', { method: 'POST', headers: { authorization: 'Bearer ' + E.tok, 'content-type': 'application/json' }, body: JSON.stringify(cmds) });
  if (!r.ok) throw new Error('redis ' + r.status);
  return (await r.json()).map(x => x.result);
}
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
function same(a, b) { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }
const S = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const Y = 2027, UA = { 'user-agent': 'DOVOD-site (+https://dovod-mafia.com)' };
async function get(url, json) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), 15000);
  try {
    const r = await fetch(url, { headers: Object.assign({ accept: json ? 'application/json' : 'text/html' }, UA), signal: c.signal });
    if (!r.ok) throw new Error('сайт ответил ' + r.status);
    return json ? await r.json() : await r.text();
  } catch (e) { throw new Error(e && e.name === 'AbortError' ? 'сайт не ответил за 15 секунд' : String(e.message || e)); } finally { clearTimeout(t); }
}
async function each(L, n, f) { const out = []; for (let i = 0; i < L.length; i += n) out.push(...await Promise.all(L.slice(i, i + n).map(f))); return out; }

/* города, страны, регионы */
const CITY = { dortmund: 'Дортмунд', frankfurt: 'Франкфурт', 'frankfurt am main': 'Франкфурт', 'франкфурт на майне': 'Франкфурт', utrecht: 'Утрехт', basel: 'Базель', brussels: 'Брюссель', 'city of brussels': 'Брюссель', 'бпюссель': 'Брюссель', 'кишинев': 'Кишинёв', chisinau: 'Кишинёв', amsterdam: 'Амстердам', porto: 'Порту', prague: 'Прага', madrid: 'Мадрид', torrevieja: 'Торревьеха', 'novi sad': 'Нови-Сад', krakow: 'Краков', tbilisi: 'Тбилиси', limassol: 'Лимассол', warsaw: 'Варшава', netanya: 'Нетания', haifa: 'Хайфа', hadera: 'Хадера', 'ramat gan': 'Рамат-Ган', cologne: 'Кёльн', 'köln': 'Кёльн', berlin: 'Берлин', lisbon: 'Лиссабон', barcelona: 'Барселона', valencia: 'Валенсия', vienna: 'Вена', budapest: 'Будапешт', bratislava: 'Братислава', belgrade: 'Белград', bucharest: 'Бухарест', iasi: 'Яссы', vaslui: 'Васлуй', bonn: 'Бонн', vinnytsia: 'Винница', london: 'Лондон', chicago: 'Чикаго', berne: 'Берн', bern: 'Берн', zurich: 'Цюрих', wroclaw: 'Вроцлав', gdansk: 'Гданьск', lodz: 'Лодзь', poznan: 'Познань', riga: 'Рига', vilnius: 'Вильнюс', tallinn: 'Таллин', paris: 'Париж', rome: 'Рим', milan: 'Милан', nicosia: 'Никосия', paphos: 'Пафос', larnaca: 'Ларнака', 'tel aviv': 'Тель-Авив', munich: 'Мюнхен', hamburg: 'Гамбург', leipzig: 'Лейпциг', chemnitz: 'Хемниц', kyiv: 'Киев', lviv: 'Львов', odesa: 'Одесса', khmelnytskyi: 'Хмельницкий', 'хмельницький': 'Хмельницкий' };
const COUNTRY = { germany: 'Германия', spain: 'Испания', cyprus: 'Кипр', portugal: 'Португалия', poland: 'Польша', netherlands: 'Нидерланды', 'the netherlands': 'Нидерланды', belgium: 'Бельгия', moldova: 'Молдова', 'republic of moldova': 'Молдова', 'czech republic': 'Чехия', czechia: 'Чехия', serbia: 'Сербия', georgia: 'Грузия', switzerland: 'Швейцария', israel: 'Израиль', 'united states': 'США', usa: 'США', 'the uk': 'Великобритания', 'united kingdom': 'Великобритания', ukraine: 'Украина', austria: 'Австрия', italy: 'Италия', france: 'Франция', romania: 'Румыния', bulgaria: 'Болгария', greece: 'Греция', turkey: 'Турция', canada: 'Канада', lithuania: 'Литва', latvia: 'Латвия', estonia: 'Эстония', slovakia: 'Словакия', hungary: 'Венгрия', sweden: 'Швеция', montenegro: 'Черногория', croatia: 'Хорватия' };
const CC = { 'Дортмунд': 'Германия', 'Франкфурт': 'Германия', 'Кёльн': 'Германия', 'Берлин': 'Германия', 'Мюнхен': 'Германия', 'Гамбург': 'Германия', 'Бонн': 'Германия', 'Утрехт': 'Нидерланды', 'Амстердам': 'Нидерланды', 'Базель': 'Швейцария', 'Берн': 'Швейцария', 'Цюрих': 'Швейцария', 'Брюссель': 'Бельгия', 'Кишинёв': 'Молдова', 'Порту': 'Португалия', 'Лиссабон': 'Португалия', 'Прага': 'Чехия', 'Мадрид': 'Испания', 'Торревьеха': 'Испания', 'Барселона': 'Испания', 'Валенсия': 'Испания', 'Нови-Сад': 'Сербия', 'Белград': 'Сербия', 'Краков': 'Польша', 'Варшава': 'Польша', 'Вроцлав': 'Польша', 'Тбилиси': 'Грузия', 'Лимассол': 'Кипр', 'Вена': 'Австрия', 'Винница': 'Украина', 'Хмельницкий': 'Украина', 'Лондон': 'Великобритания', 'Чикаго': 'США', 'Васлуй': 'Румыния', 'Яссы': 'Румыния', 'Бухарест': 'Румыния' };
const REG = { 'Центр': 'Польша Чехия Словакия Венгрия Австрия Литва Латвия Эстония', 'Запад': 'Германия Нидерланды Бельгия Франция Швейцария Великобритания', 'Юг': 'Испания Португалия Италия', 'Средиземноморье': 'Кипр Израиль Турция Греция', 'Восток': 'Молдова Румыния Сербия Болгария', 'Америка': 'США Канада' };
const city = v => { const s = S(v, 60); return CITY[s.toLowerCase()] || s; }, country = v => { const s = S(v, 40); return COUNTRY[s.toLowerCase()] || s; };
const region = c => { for (const k in REG) if (REG[k].split(' ').includes(c)) return k; return c ? 'Прочее' : ''; };
const addD = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const kind = (n, team) => team || /команд|team/i.test(n) ? 'командный' : /four seasons|^fs\b/i.test(n) ? 'этап Four Seasons' : 'опен';

/* mafgame.org */
const page = h => { const m = h.match(/data-page="([^"]+)"/); if (!m) throw new Error('страница mafgame.org изменилась, список не читается'); return JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')).props; };
async function mg() {
  let L = [], last = 1;
  for (let p = 1; p <= last && p <= 30; p++) { const r = page(await get(`https://mafgame.org/tournaments?s=all&y=${Y}&page=${p}`)).search_results; if (!r || !Array.isArray(r.data)) throw new Error('в ответе mafgame.org нет списка'); last = r.last_page || 1; L.push(...r.data); }
  const all = L.length, L0 = L.filter(x => !(x.no_of_stars > 0) && !x.serial && !x.online && String(x.start_date).startsWith(Y + '-')).length, SL = L.filter(x => x.serial && !x.online && String(x.start_date).startsWith(Y + '-')).slice(0, 400), names = {}; L.forEach(x => { if (x.serial && !x.parent_tournament_id) names[x.id] = S(x.name, 120); }); L = L.filter(x => x.no_of_stars > 0 && !x.online && !x.serial && String(x.start_date).startsWith(Y + '-'));
  const items = await each(L, 5, async x => {
    let v = {}; try { v = page(await get(`https://mafgame.org/tournaments/${x.id}/view`)).tournament || {}; } catch (e) {}
    const start = S(v.start_date || x.start_date, 10), co = country(x.country);
    return { k: 'm_' + x.id, src: 'site', mid: x.id, start, end: addD(start, Math.max(1, v.days || 2) - 1), name: S(x.name, 120), stars: x.no_of_stars ? String(x.no_of_stars) : '', st: 'approved', city: city(x.city), country: co, region: region(co), row: '', type: x.no_of_stars >= 6 ? 'финал года' : kind(x.name, x.teams), club: S(v.club && v.club.name, 80), org: S(v.organizer && (v.organizer.nickname || v.organizer.display_name), 80), players: S(x.expected_participants, 8) };
  });
  /* серии: запись без parent_tournament_id - сама серия, её дата = финал; с ним - этап этой серии */
  for (const id of [...new Set(SL.map(x => x.parent_tournament_id).filter(i => i && !names[i]))].slice(0, 40)) try { names[id] = S(page(await get(`https://mafgame.org/tournaments/${id}/view`)).tournament.name, 120); } catch (e) { names[id] = 'Серия ' + id; }
  const cl = v => S(String(v).replace(/[\p{Extended_Pictographic}\uFE0F]/gu, ' '), 120), sn = v => cl(v).replace(/^финал( года)?[:\s-]+/i, '') || cl(v); const series = SL.map(x => { const par = x.parent_tournament_id, start = S(x.start_date, 10), co = country(x.country); return { k: 'm_' + x.id, mid: x.id, start, end: par ? start : addD(start, 1), name: cl(x.name), stars: x.no_of_stars ? String(x.no_of_stars) : '', type: par ? 'серия' : 'финал серии', ser: sn(names[par || x.id]), sid: par || x.id, city: city(x.city), country: co, region: region(co), players: S(x.expected_participants, 8) }; });
  const fin = series.filter(x => x.type !== 'серия').length;
  return { items, series, note: `всего в списке сайта ${all}, со звёздами офлайн ${items.filter(x => x.stars).length}, без звёзд ${L0} (не берём), серий ${new Set(series.map(x => x.sid)).size}: этапов ${series.length - fin}, финалов ${fin}` };
}
/* таблица заявок организаторов */
const MM = ['январ', 'феврал', 'март', 'апрел', 'ма', 'июн', 'июл', 'август', 'сентябр', 'октябр', 'ноябр', 'декабр'];
export function dates(v) {
  const s = S(v, 60).toLowerCase().replace(/[–—]/g, '-'), z = n => ('0' + n).slice(-2), ok = (m, d) => m >= 1 && m <= 12 && d >= 1 && d <= 31; let m, mo, a, b;
  const mon = w => { const i = MM.findIndex(x => w.startsWith(x)); return i < 0 ? 0 : i + 1; };
  if ((m = s.match(/^(\d{1,2})\.(\d{1,2})(?:\.\d{4})?\s*-\s*(\d{1,2})\.(\d{1,2})/))) { a = [+m[2], +m[1]]; b = [+m[4], +m[3]]; }
  else if ((m = s.match(/^(\d{1,2})\s*-\s*(\d{1,2})[.\s]+(\d{1,2})(?!\d)/))) { a = [+m[3], +m[1]]; b = [+m[3], +m[2]]; }
  else if ((m = s.match(/^(\d{1,2})\s*-\s*(\d{1,2})\.?\s*([а-яё]+)/)) && (mo = mon(m[3]))) { a = [mo, +m[1]]; b = [mo, +m[2]]; }
  else if ((m = s.match(/^(\d{1,2})\.(\d{1,2})(?!\d)/))) { a = b = [+m[2], +m[1]]; }
  else if ((m = s.match(/^(\d{1,2})\.?\s*([а-яё]+)/)) && (mo = mon(m[2]))) { a = b = [mo, +m[1]]; }
  if (!a || !ok(...a) || !ok(...b)) return null;
  const x = `${Y}-${z(a[0])}-${z(a[1])}`, y = `${Y}-${z(b[0])}-${z(b[1])}`; return y < x ? null : [x, y];
}
async function org(E) {
  const [raw] = await redis(E, [['GET', 'mg27:bridge']]); if (!raw) throw new Error('таблица плана не подключена к сайту');
  const B = JSON.parse(raw), c = new AbortController(), t = setTimeout(() => c.abort(), 25000); let o;
  try { const r = await fetch(B.url, { method: 'POST', redirect: 'follow', signal: c.signal, headers: { 'content-type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ token: B.token, op: 'orgs' }) }); const x = await r.text(); try { o = JSON.parse(x); } catch (e) { throw new Error('мост к таблице ответил не данными (' + r.status + ')'); } }
  catch (e) { throw new Error(e && e.name === 'AbortError' ? 'таблица не ответила за 25 секунд' : String(e.message || e)); } finally { clearTimeout(t); }
  if (o.err === 'op') throw new Error('мост к таблице старой версии, его нужно обновить до v1.2');
  if (o.err) throw new Error('мост: ' + o.err);
  const V = o.values || [], H = (V[0] || []).map(x => S(x, 40).toLowerCase()), at = w => H.findIndex(h => h.startsWith(w));
  const I = { d: at('дата'), s: at('звез'), p: at('количество'), n: at('турнир'), c: at('город'), cl: at('клуб'), o: at('организатор') }; if (I.d < 0 || I.n < 0) throw new Error('в файле организаторов не нашёл колонки «Дата» и «Турнир»');
  const items = [], bad = [], seen = {};
  V.slice(1).forEach(r => {
    const g = i => i < 0 ? '' : S(r[i], 120), name = g(I.n), ci = city(g(I.c)); if (!name || name === 'Название') return;
    const d = dates(g(I.d)); if (!d) { bad.push(name); return; }
    const co = CC[ci] || '', st = (g(I.s).match(/[1-6]/) || [''])[0]; let k = 'o_' + (ci + '_' + name).toLowerCase().replace(/[^a-zа-яё0-9]+/g, '_').slice(0, 60); if (seen[k]) k += '_' + ++seen[k]; else seen[k] = 1;
    items.push({ k, src: 'file', mid: '', start: d[0], end: d[1], name, stars: st, st: '', city: ci, country: co, region: region(co), row: '', type: kind(name), club: g(I.cl), org: g(I.o), players: (g(I.p).match(/\d+/) || [''])[0] });
  });
  return { items, note: bad.length ? 'не разобрал дату: ' + bad.slice(0, 5).join(', ') : '' };
}
/* другие федерации */
async function eg() {
  const j = await get('https://api-v1.emotion.games/tournament/tournaments?status=planned', true), L = Array.isArray(j) ? j : j.results || j.data || j.tournaments; if (!Array.isArray(L)) throw new Error('в ответе Emotion Games нет списка');
  return { items: L.filter(t => !t.online && String(t.start_date).startsWith(Y + '-')).map(t => { const s = String(t.start_date).slice(0, 10), n = v => v && v.name || v; return { id: 'EG-' + t.id, fed: 'EG', name: S(n(t.name), 120), start: s, end: addD(s, Math.max(1, +t.time_duration || 2) - 1), city: city(n(t.city)), country: country(n(t.country)), lvl: t.rank ? t.rank + '★' : '', n: +t.participants || 0, big: 1, url: 'https://emotion.games/ru/tournament/' + t.id }; }), note: '' };
}
async function im() {
  const h = await get('https://imafia.org/tournaments?f[date]=future&f[place_type]=1'), un = s => S(s.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&nbsp;/g, ' '), 140);
  const parts = h.split(/<a[^>]+href="\/tournament\//).slice(1), L = [];
  parts.forEach(p => { const id = (p.match(/^\d+/) || [])[0], f = c => un((p.match(new RegExp('class="[^"]*' + c + '[^"]*"[^>]*>([\\s\\S]*?)</div>')) || [])[1] || ''), d = f('tournaments_item_date').match(/(\d\d)\.(\d\d)\.(\d\d)/), name = f('tournaments_item_name'); if (id && d && name && !L.some(x => x.id === id)) L.push({ id, name, start: `20${d[3]}-${d[2]}-${d[1]}`, loc: f('tournaments_item_location'), n: parseInt(f('tournaments_item_subname'), 10) || 0 }); });
  if (!L.length) throw new Error('на странице iMafia не нашёл турниров');
  const items = await each(L.filter(x => x.start.startsWith(Y + '-')), 4, async x => {
    let t = ''; try { t = un2(await get('https://imafia.org/tournament/' + x.id)); } catch (e) {}
    const m = t.match(/(\d\d)\.(\d\d)\.(20\d\d)\s*-\s*(\d\d)\.(\d\d)\.(20\d\d)/), lvl = ((m ? t.slice(m.index, m.index + 400) : t).match(/\b(Bronze|Silver|Gold|Platinum|Diamond)\b/) || [])[1] || '', c = city(x.loc.split(',')[0]);
    return { id: 'IM-' + x.id, fed: 'iMafia', name: x.name, start: x.start, end: m ? `${m[6]}-${m[5]}-${m[4]}` : x.start, city: c, country: CC[c] || '', lvl: lvl || 'без рейтинга', n: x.n, big: lvl ? 1 : 0, url: 'https://imafia.org/tournament/' + x.id };
  });
  return { items, note: `рейтинговых ${items.filter(x => x.big).length}, без рейтинга ${items.filter(x => !x.big).length} (на план не выводим)` };
}
const un2 = s => s.replace(/<(script|style)[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');

const PULL = { mg, org, eg, im };
function diff(a, b) {
  const key = x => x.k || x.id, A = {}, o = { add: [], mod: [], del: [] }; (a || []).forEach(x => { A[key(x)] = x; });
  b.forEach(x => { const y = A[key(x)]; if (!y) o.add.push(x.name); else if (['start', 'end', 'stars', 'city', 'name', 'st'].some(f => String(y[f] || '') !== String(x[f] || ''))) o.mod.push(x.name); delete A[key(x)]; });
  o.del = Object.values(A).map(x => x.name); for (const k in o) o[k] = o[k].slice(0, 20); return o;
}
export default async function handler(req) {
  const E = env(), PASS = process.env.MG27_PASS || ''; if (!E || !PASS) return J({ off: 1 }, 503);
  try {
    const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'x';
    if (!same(req.headers.get('x-mg-pass') || '', PASS)) { const [c] = await redis(E, [['INCR', `rlg:${ip}`], ['EXPIRE', `rlg:${ip}`, 300, 'NX']]); return J({ err: c > 12 ? 'rate' : 'auth' }, c > 12 ? 429 : 401); }
    const state = async () => { const [h, l] = await redis(E, [['HGETALL', 'mg27:src'], ['LRANGE', 'mg27:srclog', 0, 29]]), src = {}; for (let i = 0; i + 1 < (h || []).length; i += 2) try { src[h[i]] = JSON.parse(h[i + 1]); } catch (e) {} return { src, log: (l || []).map(x => { try { return JSON.parse(x); } catch (e) { return null; } }).filter(Boolean) }; };
    if (req.method === 'GET') return J(await state());
    if (req.method !== 'POST') return J({ err: 'method' }, 405);
    const b = await req.json().catch(() => ({})) || {}, k = S(b.src, 8), who = S(b.who, 40) || 'сайт';
    /* календарь mafgame.org вместе с заявками на согласовании виден только после входа: его снимают в браузере и кладут сюда */
    if (b.op === 'put' && k === 'mp') {
      const items = (Array.isArray(b.items) ? b.items : []).slice(0, 300).map(x => {
        const mid = +x.mid || 0, ci = city(x.city), co = CC[ci] || country(x.country), nm = S(String(x.name).replace(/[\p{Extended_Pictographic}\uFE0F]/gu, ' '), 120), ser = x.serial ? 1 : 0;
        return { k: 's' + mid, src: 'site', mid, start: S(x.start, 10), end: S(x.end, 10), name: nm, stars: S(x.stars, 1), st: ['approved', 'regional', 'final'].includes(x.st) ? x.st : 'regional', city: ci, country: co, region: region(co), row: '', type: ser ? 'финал серии' : +x.stars >= 6 ? 'финал года' : kind(nm, x.teams), ser: ser ? nm : '', org: S(x.org, 80), club: S(x.club, 80), players: S(x.players, 8) };
      }).filter(x => x.mid && x.name && /^2027-\d\d-\d\d$/.test(x.start) && /^\d{4}-\d\d-\d\d$/.test(x.end));
      if (!items.length) return J({ err: 'bad' }, 400);
      const [raw] = await redis(E, [['HGET', 'mg27:src', 'mp']]); let old = null; try { old = raw ? JSON.parse(raw) : null; } catch (e) {}
      const ch = old && old.items ? diff(old.items, items) : null, t = Date.now(), pend = items.filter(x => x.st !== 'approved').length;
      await redis(E, [['HSET', 'mg27:src', 'mp', JSON.stringify({ t, by: who, n: items.length, note: 'ждут согласования ' + pend, ch, items, err: '' })], ['LPUSH', 'mg27:srclog', JSON.stringify({ t, by: who, src: 'mp', n: items.length, ch: ch ? { add: ch.add.length, mod: ch.mod.length, del: ch.del.length } : null })], ['LTRIM', 'mg27:srclog', 0, 59]]);
      return J(await state());
    }
    if (b.op !== 'pull' || !Object.prototype.hasOwnProperty.call(PULL, k)) return J({ err: 'op' }, 400);
    const [free, raw] = await redis(E, [['SET', 'mg27:srclock:' + k, '1', 'NX', 'EX', 20], ['HGET', 'mg27:src', k]]);
    if (!free) return J(Object.assign({ busy: 1 }, await state()));
    let old = null; try { old = raw ? JSON.parse(raw) : null; } catch (e) {}
    const t = Date.now(); let rec, lg;
    try { const r = await PULL[k](E), ch = old && old.items ? diff(old.items, r.items) : null; rec = { t, by: who, n: r.items.length, note: r.note, ch, items: r.items, series: r.series, err: '' }; lg = { t, by: who, src: k, n: r.items.length, ch: ch ? { add: ch.add.length, mod: ch.mod.length, del: ch.del.length } : null }; }
    catch (e) { const er = S(e.message || e, 160); rec = Object.assign({}, old || {}, { err: er, te: t }); lg = { t, by: who, src: k, err: er }; }
    await redis(E, [['HSET', 'mg27:src', k, JSON.stringify(rec)], ['LPUSH', 'mg27:srclog', JSON.stringify(lg)], ['LTRIM', 'mg27:srclog', 0, 59]]);
    return J(await state());
  } catch (e) { return J({ err: 'srv', msg: S(e.message || e, 200) }, 500); }
}
