/* DOVOD · api/marks.js · v1.0 · 2026-12-24
   Отметки читателя Лаборатории («интересно / читаю / прочитано») на сервере - чтобы не терялись при чистке браузера
   и были общими на телефоне и компьютере. Регистрации нет: личный код (12 знаков) создаётся в браузере при первой отметке,
   перенос на другое устройство - ссылкой lab.html#sync=<код>. Хранилище - тот же Upstash Redis, что у api/social.js.

   GET  /api/marks?c=<код>            → {m:{id:mark}, t:<время последней записи, мс>}   (нет записи → {m:{}, t:0})
   POST /api/marks  {c, m, t}         → {ok:1, t}   пишет всю карту отметок целиком (последняя запись побеждает)

   Ключ Redis: lm:<код> (JSON {m,t}), хранится 2 года с последней записи. Антиспам: не чаще 40 записей в минуту с одного адреса. */
export const config = { runtime: 'edge' };

const CODE = /^[a-z0-9]{12}$/;
const DOC = /^[a-z]{1,4}\d{1,4}$/;
const MARK = ['want', 'read', 'done'];
const TTL = 60 * 60 * 24 * 730;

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

export default async function handler(req) {
  const E = env();
  if (!E) return J({ off: 1 }, 503);
  try {
    if (req.method === 'GET') {
      const c = new URL(req.url).searchParams.get('c') || '';
      if (!CODE.test(c)) return J({ err: 'c' }, 400);
      const [raw] = await redis(E, [['GET', `lm:${c}`]]);
      let o = null; try { o = raw ? JSON.parse(raw) : null; } catch (e) {}
      return J({ m: (o && o.m) || {}, t: (o && o.t) || 0 });
    }
    if (req.method !== 'POST') return J({ err: 'method' }, 405);
    const b = await req.json().catch(() => ({}));
    const c = String(b.c || '');
    if (!CODE.test(c) || !b.m || typeof b.m !== 'object' || Array.isArray(b.m)) return J({ err: 'bad' }, 400);
    const m = {}; let n = 0;
    for (const k of Object.keys(b.m)) {
      if (n >= 300) break;
      if (DOC.test(k) && MARK.includes(b.m[k])) { m[k] = b.m[k]; n++; }
    }
    const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'x';
    const [cnt] = await redis(E, [['INCR', `rlm:${ip}`], ['EXPIRE', `rlm:${ip}`, 60, 'NX']]);
    if (cnt > 40) return J({ err: 'rate' }, 429);
    const t = Date.now();
    await redis(E, [['SET', `lm:${c}`, JSON.stringify({ m, t }), 'EX', TTL]]);
    return J({ ok: 1, t });
  } catch (e) {
    return J({ err: 'store' }, 502);
  }
}
