/* DOVOD · api/grid.js · v1.5 · 2026-12-30 (v1.5: fast=1 - вход без ожидания таблицы; v1.4: batch - правки пачкой с защитой от затирания, общие решения по заявкам, версии плана, автокопия раз в день; v1.3: поле alt - другие возможные даты; v1.2: обсуждения турниров cget/cadd/cdel; v1.1: поля «просьба к оргу» и «сообщили оргу»; что заявил орг и что меняем считает мост)
   Закрытый раздел MAFGAME 2027: планирование турнирной сетки (страница mg2027.html).
   Источник правды - Google-таблица «Сетка MAFGAME 2027 - рабочая копия». Сайт ходит в неё через «мост»:
   веб-приложение Apps Script, привязанное к таблице (код - Obsidian, «Федерация MafGame/_scripts/grid_bridge_v1.0.gs»).
   Пока мост не подключён, работает режим «черновик»: данные лежат в Redis (тот же Upstash, что у api/social.js),
   правки помечаются и уходят в таблицу при подключении моста.

   Пароль раздела - переменная окружения MG27_PASS (в репо паролей нет). Приходит в заголовке x-mg-pass.

   GET  /api/grid                         → {rows, ref, ext, cfg, src:'sheet'|'cache'|'draft', bridge, t, err?}
   GET  /api/grid?fast=1                  → то же из кэша, без обращения к таблице (fast:1)
   POST /api/grid {op:'upsert', row, who} → то же, что GET, после записи
   POST /api/grid {op:'delete', id, who}  → строка получает статус «удалён» (из таблицы ничего не стираем)
   POST /api/grid {op:'cfg', cfg, who}    → параметры (лимиты, пороги)
   POST /api/grid {op:'seed', data}       → первичная заливка черновика (только пока мост не подключён)
   POST /api/grid {op:'bridge', url, token} → подключить мост: проверка, выгрузка правок черновика в таблицу
   POST /api/grid {op:'unbridge'}         → отключить мост (данные остаются в таблице и в кэше)

   POST /api/grid {op:'batch', rows:[{row, was}], dec, who} → правки новой страницы. was - строка, какой её видел автор: чужие правки
          других полей сохраняются, одно и то же поле, изменённое двумя людьми, не пишется и возвращается в conf
   POST /api/grid {op:'ver', name, note, auto, rows?, t?, who} → сохранить версию (без rows - снимок таблицы сейчас)
   В ответах GET, batch, ver есть vers (версии с составом) и dec (решения по заявкам).

   POST /api/grid {op:'cget'}             → {cm:[{c, id, name, who, text, t, my}]} - обсуждения турниров, в таблицу не ходит
   POST /api/grid {op:'cadd', id, name, text, who, key} → то же, что cget
   POST /api/grid {op:'cdel', c, key}     → удалить своё сообщение (key - случайный код браузера автора)

   Ключи Redis: mg27:ver (HASH версий), mg27:dec (HASH решений), mg27:x (HASH id → {app, ser, fact}: поля, которых нет в таблице), mg27:auto:<дата>, mg27:cm (HASH: код сообщения → JSON), mg27:data (JSON), mg27:bridge (JSON {url, token}), rlg:<ip> (защита от перебора пароля). */
export const config = { runtime: 'edge' };

const DATE = /^(\d{4}-\d{2}-\d{2})?$/;

function env() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const tok = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && tok ? { url, tok } : null;
}
async function redis(E, cmds) {
  const r = await fetch(E.url.replace(/\/$/, '') + '/pipeline', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + E.tok, 'content-type': 'application/json' },
    body: JSON.stringify(cmds)
  });
  if (!r.ok) throw new Error('redis ' + r.status);
  return (await r.json()).map(x => x.result);
}
const J = (o, s = 200) => new Response(JSON.stringify(o), {
  status: s, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
});
function same(a, b) {
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
const S = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
function clean(row) {
  const o = {};
  o.id = S(row.id, 24).replace(/[^A-Za-z0-9-]/g, '');
  o.start = S(row.start, 10); o.end = S(row.end, 10); o.mstart = S(row.mstart, 10); o.mend = S(row.mend, 10);
  for (const k of ['start', 'end', 'mstart', 'mend']) if (!DATE.test(o[k])) o[k] = '';
  if (o.start && !o.end) o.end = o.start;
  if (o.mstart && !o.mend) o.mend = o.mstart;
  o.name = S(row.name, 120); o.stars = S(row.stars, 1).replace(/[^0-6]/g, '');
  o.type = S(row.type, 40); o.city = S(row.city, 60); o.country = S(row.country, 40); o.region = S(row.region, 30);
  o.club = S(row.club, 80); o.org = S(row.org, 80); o.players = S(row.players, 16);
  o.status = S(row.status, 24) || 'идея'; o.source = S(row.source, 60); o.comment = S(row.comment, 500);
  o.ask = S(row.ask, 300); o.told = S(row.told, 3) === 'да' ? 'да' : '';
  if (row.alt !== undefined) o.alt = S(row.alt, 700).split(',').filter(d => d && DATE.test(d)).slice(0, 52).join(',');
  return o;
}
const XK = { app: 90, ser: 80, fact: 6 };
const extra = r => { const o = {}; for (const k in XK) if (r[k]) o[k] = S(r[k], XK[k]); return o; };
const hash = h => { const o = {}; for (let i = 0; i + 1 < (h || []).length; i += 2) try { o[h[i]] = JSON.parse(h[i + 1]); } catch (e) {} return o; };
const F3 = ['start', 'end', 'name', 'stars', 'type', 'city', 'country', 'region', 'club', 'org', 'players', 'status', 'source', 'comment', 'ask', 'told', 'alt'];
/* общие данные новой страницы поверх таблицы */
async function plus(E, out) {
  const [x, v, d] = await redis(E, [['HGETALL', 'mg27:x'], ['HGETALL', 'mg27:ver'], ['HGETALL', 'mg27:dec']]), X = hash(x);
  out.rows = (out.rows || []).map(r => Object.assign({}, r, X[r.id] || {}));
  out.vers = Object.values(hash(v)).sort((a, b) => a.t - b.t); out.dec = hash(d); return out;
}
async function putVer(E, v, rows, who) {
  const t = +v.t || Date.now(), id = 'v' + t.toString(36) + Math.random().toString(36).slice(2, 5);
  const o = { id, name: S(v.name, 80) || 'Версия', note: S(v.note, 400), by: who, t, auto: v.auto ? 1 : 0, rows: rows.slice(0, 800).map(r => Object.assign(clean(r), extra(r))) };
  const all = Object.values(hash((await redis(E, [['HGETALL', 'mg27:ver']]))[0])), old = all.filter(x => x.auto).sort((a, b) => b.t - a.t).slice(14).map(x => x.id);
  if (all.filter(x => !x.auto).length >= 60 && !v.auto) throw new Error('слишком много версий');
  await redis(E, [['HSET', 'mg27:ver', id, JSON.stringify(o)]].concat(old.length ? [['HDEL', 'mg27:ver', ...old]] : []));
  return id;
}
async function callBridge(B, body) {
  const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch(B.url, {
      method: 'POST', redirect: 'follow', signal: ctl.signal,
      headers: { 'content-type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(Object.assign({ token: B.token }, body))
    });
    const txt = await r.text();
    let o = null; try { o = JSON.parse(txt); } catch (e) {}
    if (!o) throw new Error('мост ответил не данными (' + r.status + ')');
    if (o.err) throw new Error('мост: ' + o.err);
    return o;
  } finally { clearTimeout(tm); }
}
const pack = (d, src, B, extra) => Object.assign({
  rows: d.rows || [], ref: d.ref || [], ext: d.ext || [], cfg: d.cfg || {}, src,
  bridge: { on: !!B, sheet: d.sheet || '' }, t: d.t || 0
}, extra || {});

export default async function handler(req) {
  const E = env();
  if (!E) return J({ off: 1 }, 503);
  const PASS = process.env.MG27_PASS || '';
  if (!PASS) return J({ off: 1, err: 'pass' }, 503);
  try {
    const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'x';
    const got = req.headers.get('x-mg-pass') || '';
    if (!same(got, PASS)) {
      const [cnt] = await redis(E, [['INCR', `rlg:${ip}`], ['EXPIRE', `rlg:${ip}`, 300, 'NX']]);
      return J({ err: cnt > 12 ? 'rate' : 'auth' }, cnt > 12 ? 429 : 401);
    }
    let b = null;
    if (req.method === 'POST') {
      b = await req.json().catch(() => ({})) || {};
      if (/^c(get|add|del)$/.test(b.op)) {
        const key = S(b.key, 40);
        if (b.op === 'cadd') {
          const text = String(b.text == null ? '' : b.text).replace(/\r/g, '').replace(/[\u0000-\u0009\u000b-\u001f]/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, 1000);
          const id = S(b.id, 40).replace(/[^A-Za-z0-9_.:-]/g, ''), who = S(b.who, 40);
          if (!text || !id || !who || key.length < 16) return J({ err: 'bad' }, 400);
          const [n] = await redis(E, [['HLEN', 'mg27:cm']]);
          if (n >= 3000) return J({ err: 'full' }, 409);
          const c = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
          await redis(E, [['HSET', 'mg27:cm', c, JSON.stringify({ id, name: S(b.name, 120), who, text, t: Date.now(), key })]]);
        }
        if (b.op === 'cdel') {
          const c = S(b.c, 24), [raw] = await redis(E, [['HGET', 'mg27:cm', c]]);
          let m = null; try { m = raw ? JSON.parse(raw) : null; } catch (e) {}
          if (m && (key.length < 16 || !same(m.key || '', key))) return J({ err: 'own' }, 403);
          if (m) await redis(E, [['HDEL', 'mg27:cm', c]]);
        }
        const [all] = await redis(E, [['HGETALL', 'mg27:cm']]), cm = [];
        for (let i = 0; i + 1 < (all || []).length; i += 2) {
          try { const m = JSON.parse(all[i + 1]); cm.push({ c: all[i], id: m.id, name: m.name, who: m.who, text: m.text, t: m.t, my: key.length >= 16 && m.key === key ? 1 : 0 }); } catch (e) {}
        }
        return J({ cm: cm.sort((x, y) => x.t - y.t) });
      }
    }
    const [rawD, rawB] = await redis(E, [['GET', 'mg27:data'], ['GET', 'mg27:bridge']]);
    let D = {}; try { D = rawD ? JSON.parse(rawD) : {}; } catch (e) {}
    let B = null; try { B = rawB ? JSON.parse(rawB) : null; } catch (e) {}
    const save = async d => { d.t = Date.now(); await redis(E, [['SET', 'mg27:data', JSON.stringify(d)]]); return d; };
    const fromSheet = async o => save({ rows: o.rows || [], ref: (o.ref && o.ref.length ? o.ref : D.ref) || [], ext: o.ext || [], cfg: o.cfg || {}, sheet: o.sheet || D.sheet || '' });

    if (req.method === 'GET') {
      if (!B) return J(await plus(E, pack(D, 'draft', B)));
      /* быстрый вход: последний сохранённый план без ожидания таблицы; страница сразу после этого сверяется */
      if ((D.rows || []).length && new URL(req.url).searchParams.get('fast')) return J(await plus(E, pack(D, 'cache', B, { fast: 1 })));
      try { return J(await plus(E, pack(await fromSheet(await callBridge(B, { op: 'all' })), 'sheet', B))); }
      catch (e) { return J(await plus(E, pack(D, 'cache', B, { err: String(e.message || e) }))); }
    }
    if (req.method !== 'POST') return J({ err: 'method' }, 405);
    const who = S(b.who, 40) || 'сайт';
    const today = new Date().toISOString().slice(0, 10);

    if (b.op === 'ver' || b.op === 'batch') {
      let now = B ? await fromSheet(await callBridge(B, { op: 'all' })) : D;
      const X = hash((await redis(E, [['HGETALL', 'mg27:x']]))[0]), full = (now.rows || []).map(r => Object.assign({}, r, X[r.id] || {}));
      if (b.op === 'ver') {
        const vid = await putVer(E, b, Array.isArray(b.rows) ? b.rows : full, who);
        return J(await plus(E, pack(now, B ? 'sheet' : 'draft', B, { vid })));
      }
      const list = (Array.isArray(b.rows) ? b.rows : []).slice(0, 12), conf = [], put = [], cmds = [];
      for (const q of list) {
        const row = clean((q && q.row) || {}), cur = full.find(r => r.id === row.id), was = q && q.was ? clean(q.was) : null;
        if (!row.id || !row.name) return J({ err: 'bad' }, 400);
        if (cur) {
          const c = clean(cur), busy = [];
          for (const f of F3) {
            const n = row[f] || '', w = was ? was[f] || '' : null, z = c[f] || '';
            if (was && n === w) row[f] = z;
            else if (z !== n && (was ? z !== w : cur.status !== 'удалён')) busy.push(f);
          }
          if (busy.length) { conf.push({ id: row.id, name: c.name, by: S(cur.by, 40), f: busy }); continue; }
          for (const f of ['mstart', 'mend']) row[f] = c[f];
        }
        row.updated = today; row.by = who; put.push(row);
        const x = extra(q.row); cmds.push(Object.keys(x).length ? ['HSET', 'mg27:x', row.id, JSON.stringify(x)] : ['HDEL', 'mg27:x', row.id]);
      }
      const dc = b.dec && typeof b.dec === 'object' ? Object.keys(b.dec).slice(0, 200) : [];
      for (const k of dc) { const v = b.dec[k], key = S(k, 90); cmds.push(v ? ['HSET', 'mg27:dec', key, JSON.stringify({ sig: S(v.sig, 60), by: who, t: Date.now() })] : ['HDEL', 'mg27:dec', key]); }
      if (put.length) {
        const [first] = await redis(E, [['SET', 'mg27:auto:' + today, '1', 'NX', 'EX', 172800]]);
        if (first) await putVer(E, { name: 'Автокопия ' + today.split('-').reverse().join('.'), note: 'План до первой правки этого дня', auto: 1 }, full, 'сайт');
        if (B) now = await fromSheet(await callBridge(B, { op: 'upsert', rows: put, who }));
        else { const rows = D.rows || []; put.forEach(r => { r.dirty = 1; const i = rows.findIndex(x => x.id === r.id); if (i >= 0) rows[i] = r; else rows.push(r); }); D.rows = rows; now = await save(D); }
      }
      if (cmds.length) await redis(E, cmds);
      return J(await plus(E, pack(now, B ? 'sheet' : 'draft', B, { conf, done: put.map(r => r.id) })));
    }

    if (b.op === 'bridge') {
      const url = S(b.url, 300), token = S(b.token, 80);
      if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url) || token.length < 16) return J({ err: 'bad' }, 400);
      const nb = { url, token };
      const ping = await callBridge(nb, { op: 'ping' });
      const dirty = (D.rows || []).filter(r => r.dirty).map(r => { const c = clean(r); c.updated = r.updated || today; c.by = r.by || who; return c; });
      let o = dirty.length ? await callBridge(nb, { op: 'upsert', rows: dirty, who }) : null;
      if (D.cfgDirty) o = await callBridge(nb, { op: 'cfg', cfg: D.cfg || {}, who });
      if ((D.ref || []).length && !ping.refRows) o = await callBridge(nb, { op: 'seedRef', rows: D.ref });
      if (!o) o = await callBridge(nb, { op: 'all' });
      await redis(E, [['SET', 'mg27:bridge', JSON.stringify(nb)]]);
      return J(pack(await fromSheet(o), 'sheet', nb, { pushed: dirty.length }));
    }
    if (b.op === 'unbridge') {
      await redis(E, [['DEL', 'mg27:bridge']]);
      return J(pack(D, 'draft', null));
    }
    if (b.op === 'seed') {
      if (B) return J({ err: 'bridged' }, 409);
      if ((D.rows || []).length && !b.force) return J({ err: 'exists' }, 409);
      const d = b.data || {};
      return J(pack(await save({
        rows: (d.rows || []).slice(0, 800).map(r => { const c = clean(r); c.updated = S(r.updated, 10); c.by = S(r.by, 40); return c; }),
        ref: (d.ref || []).slice(0, 800).map(r => clean(r)),
        ext: (d.ext || []).slice(0, 300).map(r => ({ id: S(r.id, 24), start: S(r.start, 10), end: S(r.end, 10), name: S(r.name, 120), fed: S(r.fed, 30), city: S(r.city, 60), country: S(r.country, 40), region: S(r.region, 30), prec: S(r.prec, 30), comment: S(r.comment, 300) })),
        cfg: d.cfg || {}, sheet: S(d.sheet, 200)
      }), 'draft', B));
    }
    if (b.op === 'upsert') {
      const row = clean(b.row || {});
      if (!row.name) return J({ err: 'name' }, 400);
      if (!row.id) row.id = 'N27-' + Date.now().toString(36).toUpperCase();
      row.updated = today; row.by = who;
      if (B) return J(pack(await fromSheet(await callBridge(B, { op: 'upsert', rows: [row], who })), 'sheet', B, { id: row.id }));
      row.dirty = 1;
      const rows = D.rows || []; const i = rows.findIndex(r => r.id === row.id);
      if (i >= 0) rows[i] = row; else rows.push(row);
      D.rows = rows;
      return J(pack(await save(D), 'draft', B, { id: row.id }));
    }
    if (b.op === 'delete') {
      const id = S(b.id, 24);
      if (B) return J(pack(await fromSheet(await callBridge(B, { op: 'delete', id, who })), 'sheet', B));
      const r = (D.rows || []).find(x => x.id === id);
      if (r) { r.status = 'удалён'; r.updated = today; r.by = who; r.dirty = 1; }
      return J(pack(await save(D), 'draft', B));
    }
    if (b.op === 'cfg') {
      const cfg = {}; let n = 0;
      for (const k of Object.keys(b.cfg || {})) { if (n++ > 40) break; cfg[S(k, 40)] = S(b.cfg[k], 40); }
      if (B) return J(pack(await fromSheet(await callBridge(B, { op: 'cfg', cfg, who })), 'sheet', B));
      D.cfg = cfg; D.cfgDirty = 1;
      return J(pack(await save(D), 'draft', B));
    }
    return J({ err: 'op' }, 400);
  } catch (e) {
    return J({ err: 'srv', msg: String(e.message || e).slice(0, 200) }, 500);
  }
}
