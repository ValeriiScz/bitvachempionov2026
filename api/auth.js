/* DOVOD · api/auth.js · v0.1 · 2026-12-30
   Вход через аккаунт MafGame (Laravel Passport: authorization code + PKCE, scope user-info). Пароль человек вводит на mafgame.org, сюда он не попадает.
   Включается переменными Vercel: MG_OAUTH_ID (обязательно), MG_OAUTH_SECRET (если клиент с секретом), MG_OAUTH_URL (по умолчанию https://mafgame.org),
   MG_ADMIN_IDS - номера профилей mafgame через запятую, которые сразу получают права администратора.
   GET /api/auth?op=login&ret=/mg2027-cab.html → на mafgame.org; /auth/callback (rewrite → op=cb) → сессия на 30 дней, cookie dvs; POST ?op=logout → выход.
   Храним: номер профиля, ник, аватар, даты входа. Почту и токен MafGame не сохраняем. Формат ответа /api/oauth/user сверить с живым сайтом. */
export const config = { runtime: 'edge' };
const b64 = a => btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const rnd = n => b64(crypto.getRandomValues(new Uint8Array(n)));
const dig = async s => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
const hex = a => [...a].map(b => b.toString(16).padStart(2, '0')).join('');
const S = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, n);
const RET = p => /^\/(?!\/)[A-Za-z0-9_./#?=&-]{0,120}$/.test(p || '') ? p : '/mg2027-cab.html';
const ck = (k, v, age) => `${k}=${v}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`;
const go = (to, cookies) => { const h = new Headers({ location: to, 'cache-control': 'no-store' }); (cookies || []).forEach(c => h.append('set-cookie', c)); return new Response(null, { status: 302, headers: h }); };
const cookie = (req, k) => ((req.headers.get('cookie') || '').match(new RegExp('(?:^|;\\s*)' + k + '=([^;]+)')) || [])[1] || '';
async function redis(cmds) {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL, tok = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  const r = await fetch(url.replace(/\/$/, '') + '/pipeline', { method: 'POST', headers: { authorization: 'Bearer ' + tok, 'content-type': 'application/json' }, body: JSON.stringify(cmds) });
  if (!r.ok) throw new Error('redis'); return (await r.json()).map(x => x.result);
}
export default async function handler(req) {
  const U = new URL(req.url), op = U.searchParams.get('op') || '', ID = process.env.MG_OAUTH_ID || '', MG = (process.env.MG_OAUTH_URL || 'https://mafgame.org').replace(/\/$/, '');
  const back = (process.env.MG_OAUTH_BACK || 'https://dovod-mafia.com') + '/auth/callback', fail = c => go('/mg2027-cab.html?login=' + c, [ck('mgo', '', 0)]);
  if (op === 'logout') {
    if (req.method !== 'POST' || req.headers.get('x-cab') !== '1') return new Response(null, { status: 405 });
    const s = cookie(req, 'dvs'); if (s) await redis([['DEL', 'cab:s:' + hex(await dig(s))]]).catch(() => {});
    return new Response('{}', { headers: { 'content-type': 'application/json', 'set-cookie': ck('dvs', '', 0) } });
  }
  if (!ID) return fail('off');
  if (op === 'login') {
    const state = rnd(18), ver = rnd(48), q = new URLSearchParams({ client_id: ID, redirect_uri: back, response_type: 'code', scope: 'user-info', state, code_challenge: b64(await dig(ver)), code_challenge_method: 'S256' });
    return go(MG + '/oauth/authorize?' + q, [ck('mgo', [state, ver, encodeURIComponent(RET(U.searchParams.get('ret'))).replace(/\./g, '%2E')].join('.'), 600)]);
  }
  if (op === 'cb') {
    const [state, ver, ret] = cookie(req, 'mgo').split('.'), code = U.searchParams.get('code') || '';
    if (U.searchParams.get('error')) return fail('denied');
    if (!state || !code || U.searchParams.get('state') !== state) return fail('state');
    try {
      const f = new URLSearchParams({ grant_type: 'authorization_code', client_id: ID, redirect_uri: back, code, code_verifier: ver }); if (process.env.MG_OAUTH_SECRET) f.set('client_secret', process.env.MG_OAUTH_SECRET);
      const t = await fetch(MG + '/oauth/token', { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body: f }), tk = await t.json(); if (!t.ok || !tk.access_token) return fail('token');
      const r = await fetch(MG + '/api/oauth/user', { headers: { accept: 'application/json', authorization: 'Bearer ' + tk.access_token } }), o = await r.json(), p = o.data || o.user || o; if (!r.ok || !/^\d{1,9}$/.test(String(p.id))) return fail('user');
      const uid = 'mg' + p.id, ns = process.env.CAB_LIVE === '1' ? 'cab:' : 'cab:t:', now = Date.now(), nick = S(p.nickname || p.nick || p.display_name || p.name, 40) || 'Профиль ' + p.id, av = String(p.avatar || p.avatar_url || ''), adm = (process.env.MG_ADMIN_IDS || '').split(',').map(x => x.trim()).includes(String(p.id));
      const [raw] = await redis([['HGET', ns + 'users', uid]]); let u = null; try { u = JSON.parse(raw); } catch (e) {}
      u = Object.assign({ uid, role: 'new', regions: [], first: now }, u || {}, { nick, avatar: /^https:\/\//.test(av) ? av.slice(0, 300) : '', last: now }); if (adm) u.role = 'admin';
      const sid = rnd(32); await redis([['HSET', ns + 'users', uid, JSON.stringify(u)], ['SET', 'cab:s:' + hex(await dig(sid)), uid, 'EX', 2592000]]);
      return go(RET(decodeURIComponent(ret || '')), [ck('dvs', sid, 2592000), ck('mgo', '', 0)]);
    } catch (e) { return fail('net'); }
  }
  return fail('off');
}
