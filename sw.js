/* ============================================================================
   MafgameStat · sw.js (Service Worker для PWA) · v1.18 · 2026-11-28 (страницы онлайн грузит браузер напрямую, воркер — только офлайн) · v1.17 · 2026-11-28 (сбой сети больше не подменяет страницу главной: свой кэш → повтор → заглушка «нет связи» на том же адресе) · v1.16 · 2026-10-29 (data/*.js — network-first: свежие цифры с первого захода) · v1.15 · 2026-10-20 (HTML network-first — фикс «пароль не подошёл» на закрытых страницах после деплоя) · v1.14 · 2026-08-27 (кэш v19.3: ФИКС — медиа и Range-запросы мимо воркера (из-за 206 не открывался ролик-анонс); v19.2: календарь с городами в клетках и карточками серий, кнопка «наверх»; v19.1: карточки победителей 9 серий из канала, финал золотым в календаре; MCL разрезан на 4 страницы — mcl2026/mcl-standings/mcl-series/mcl-lab + data/mcl2026.js в прекэше; видео не кэшируем)
   Назначение: офлайн-кэш ОБОЛОЧКИ сайта (html/js/иконки) + установка как
   приложение. Данные турниров НЕ замораживаются кэшем.

   Стратегии:
   1) /mafgame/*  → ТОЛЬКО сеть (bypass, никакого кэша). Live-данные всегда
      свежие; при офлайне fetch падает → live.js сам отдаёт снимок из
      localStorage (snapScore/notRegression). Защиту снимка НЕ трогаем.
   2) data/*.json → network-first: сеть, при фейле — кэш (офлайн-просмотр
      завершённых турниров), успешные ответы кладём в кэш данных.
   3) Оболочка (html/js/svg/png/jpg, google-fonts) → stale-while-revalidate:
      мгновенно из кэша + фоновое обновление. Даже если забыли поднять
      CACHE_VERSION при деплое, новый код подтянется со 2-го открытия.

   ДЕПЛОЙ: поднять CACHE_VERSION (…-v11.24, -v11.25…) при каждом релизе —
   старые кэши удаляются на activate.
   ============================================================================ */
'use strict';

const CACHE_VERSION = 'dovod-v787';
const SHELL_CACHE = CACHE_VERSION + '-shell';
const DATA_CACHE  = CACHE_VERSION + '-data';

/* Ядро оболочки — докачивается при установке (без постеров: они тяжёлые,
   докэшируются на лету при первом просмотре). */
const PRECACHE = [
  'index.html',
  'tournaments.html',
  'series.html',
  'season.html',
  'data/season.js',
  'data/meta.js',
  'data/results3.js',
  'lab.html',
  'wc2026.html',
  'wc2026-cards.html',
  'wc2026-tournament.html',
  'wc2026-fans.html',
  'ce634.html',
  'ce694.html',
  'mcl2026.html',
  'mcl-standings.html',
  'mcl-series.html',
  'mcl-lab.html',
  'data/mcl2026.js',
  'gmc2026.html',
  'calendar.html',
  'assets/mcl/logo-white.png',
  'assets/mcl/hero.jpg',
  'tournament.html',
  'participants.html',
  'data/tournaments.js',
  'data/live.js',
  'data/streams.js',
  'assets/favicon.svg',
  'assets/icons/icon-192.png',
  'assets/icons/icon-512.png',
  'manifest.json',
  'manifest-wc2026.json',
  'manifest-wc2026-tournament.json',
  'manifest-wc2026-fans.json'
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(SHELL_CACHE)
      .then(c => c.addAll(PRECACHE))
      .catch(() => null) /* частичный фейл прекэша не блокирует установку */
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(
      keys.filter(k => !k.startsWith(CACHE_VERSION)).map(k => caches.delete(k))
    )).then(() => self.clients.claim())
  );
});

function offlinePage(){
  const html='<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
    '<title>Нет связи · DOVOD</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#07080c;color:#eef;font:16px/1.5 system-ui,sans-serif;text-align:center;padding:24px}'+
    'button{margin-top:16px;padding:12px 22px;font:700 15px system-ui;background:#f5ff35;color:#111;border:0;border-radius:10px}</style></head><body><div>'+
    '<div style="font-size:40px">📶</div><h2 style="margin:8px 0">Нет связи с сайтом</h2><p style="opacity:.75;margin:0">Страница откроется сама, как только появится интернет.</p>'+
    '<button onclick="location.reload()">Обновить</button></div><script>setTimeout(function(){location.reload()},5000)<\/script></body></html>';
  return new Response(html, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return; /* не-GET не трогаем */
  const url = new URL(req.url);

  /* 0) МЕДИА И RANGE-ЗАПРОСЫ — мимо воркера.
     Видео браузер тянет кусками (Range → ответ 206 Partial Content), а 206
     нельзя положить в Cache API: cache.put бросает исключение, respondWith
     отдаёт ошибку и ролик не открывается вообще. Поэтому не трогаем. */
  if (req.headers.has('range') ||
      /\.(mp4|webm|m4v|mov|ogv|mp3|m4a|ogg|wav)$/i.test(url.pathname)) return;

  /* 0.5) v1.17 (29.10.2026): /api/* (прокси mafgame, реакции и комментарии) — только сеть, мимо кэша */
  if (url.pathname.startsWith('/api/')) return;

  /* 1) live-прокси mafgame — только сеть, никакого кэша */
  if (url.pathname.startsWith('/mafgame/')) return;

  /* 2) данные турниров (*.json) — network-first с кэш-фолбэком */
  /* v1.16 (29.10.2026): data/*.js (календарь, MCL, турниры) — тоже network-first: раньше шли как оболочка
     (stale-while-revalidate) и первый заход после обновления показывал вчерашние цифры */
  if (url.origin === location.origin && ((url.pathname.endsWith('.json') && url.pathname !== '/manifest.json') || (url.pathname.startsWith('/data/') && url.pathname.endsWith('.js')))) {
    e.respondWith(
      fetch(req).then(res => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(DATA_CACHE).then(c => c.put(req, copy));
        }
        return res;
      }).catch(() => caches.match(req))
    );
    return;
  }

  /* 2.5) v1.15 (20.10.2026): HTML-страницы — network-first. Раньше html шёл stale-while-revalidate:
     после деплоя первый заход отдавал СТАРУЮ страницу из кэша вместе с НОВЫМИ данными (vault/race.json —
     network-first) → закрытая страница падала и гейт писал «пароль не подошёл». */
  /* v1.18 (28.11.2026): страницы при живом интернете грузит САМ браузер, воркер не вмешивается.
     В Амстердаме у Валерия загрузка страницы турнира через воркер падала (сначала подменялась главной, потом
     заглушкой «нет связи»), хотя сайт отвечал 200 за 0.1 с. Воркер подхватывает страницу, только если
     телефон офлайн (navigator.onLine === false) - тогда отдаём сохранённую копию. */
  if (url.origin === location.origin && (req.mode === 'navigate' || url.pathname.endsWith('.html') || url.pathname === '/') && self.navigator && self.navigator.onLine !== false) {
    return;
  }
  if (url.origin === location.origin && (req.mode === 'navigate' || url.pathname.endsWith('.html') || url.pathname === '/')) {
    e.respondWith(
      fetch(req).then(res => {
        if (res && res.status === 200) { const copy = res.clone(); caches.open(SHELL_CACHE).then(c => c.put(req, copy)).catch(() => {}); }
        return res;
      }).catch(() => caches.match(req, { ignoreSearch: true }).then(c => c ||
        /* v1.17 (28.11.2026): раньше при сбое сети ЛЮБАЯ страница подменялась главной (index.html) —
           на турнире в Амстердаме страница турнира «выбрасывала на главную». Теперь: свой кэш этой страницы →
           повтор запроса через 1.5 с → маленькая заглушка «нет связи» на ЭТОМ ЖЕ адресе с автоповтором.
           Главная отдаётся только на запрос самой главной. */
        new Promise(r => setTimeout(r, 1500)).then(() => fetch(req)).catch(() =>
          (url.pathname === '/' || /\/index\.html$/.test(url.pathname)) ? caches.match('index.html').then(i => i || offlinePage()) : offlinePage())))
    );
    return;
  }

  /* 3) оболочка (same-origin + google fonts) — stale-while-revalidate */
  const isFonts = url.hostname.endsWith('gstatic.com') || url.hostname.endsWith('googleapis.com');
  if (url.origin !== location.origin && !isFonts) return; /* прочий кросс-домен не трогаем */

  e.respondWith(
    caches.open(SHELL_CACHE).then(cache =>
      cache.match(req).then(cached => {
        const fresh = fetch(req).then(res => {
          /* в кэш кладём только полные ответы (200) и opaque; put может бросить — гасим */
          if (res && (res.status === 200 || res.type === 'opaque')) {
            cache.put(req, res.clone()).catch(() => {});
          }
          return res;
        }).catch(() => cached); /* офлайн → отдаём кэш (или undefined) */
        return cached || fresh;
      })
    )
  );
});
