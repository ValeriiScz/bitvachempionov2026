/* ============================================================================
   live.js — LIVE-движок MafgameStat. Единая точка получения игр по турниру.
   API: window.loadGames(id) -> Promise<{tournament_id,games_played,games_total,games,live?}>
   Логика:
   1) Читает tournament_{id}.json.in_progress. Если true (турнир идёт):
      fetch('/mafgame/tournaments/{id}/game_results')  (Vercel rewrite -> mafgame.org),
      парсит Inertia-данные -> convertInertia() -> {games:[{title,stage,tables:[{table_num,judge,winner,seats}]}]}.
   2) ЗАЩИТА ДАННЫХ: сравнивает свежий парс с сохранённым в localStorage снимком
      (snapScore/notRegression) — НЕ затирает хорошие данные пустыми/обнулёнными/
      пропавшими (частый глюк mafgame при обновлении таблицы). live-фейл -> отдаёт снимок.
   3) Не in_progress (скоро/завершён): отдаёт локальный data/games_{id}_current.json (заморожен).
   Прочее: normRole (роли), convertInertia (парсер), applyAccent (тема), injectRefresh
   (плавающая кнопка «Обновить», #__refbtn), авто-reload раз в 10 мин.
   winner стола берётся из официального поля results mafgame (red_win/black_win), НЕ из очков.
   НЕ ломать защиту снимка — это ключевая гарантия «ничего не терять».
   ============================================================================ */
// MafgameStat · data/live.js · v3.4 · 2026-12-15 · флаг __DV_FORCE_FINAL для турнира из одной стадии-финала с коэффициентом (по умолчанию выключен, поведение прежнее) · v3.3 · 2026-11-14 · Ci по ходу турнира: B от всех игр игрока на дистанции по рассадке (было — от сыгранных, Ci завышался) · v3.2 · 2026-11-14 · турнир из одной стадии (GMC 664) больше не называется «Финал» — эфиры столов, сила столов и подписи игр работают · v3.1 · 2026-11-05 · вне окна live, турнир не закрыт и нет замороженного файла — игры с mafgame один раз (страница не пустеет до закрытия) · v3.0 · 2026-10-26 · тихий live: liveWatch(id,cb) опрашивает результаты каждые 15 с без перезагрузки страницы (страница ставит window.__liveSoft=1); запрос идёт через кэширующий прокси /api/mg (CDN 10 с), при сбое — старый rewrite /mafgame/ · v2.7 · 2026-10-11 · скрытые результаты: исход из game_outcomes + плашка «таблица по победам, неофициально» · v2.6 · 2026-10-09 · имя стадии и коэф. финала из part_data платформы (МД-673) · v2.2 · 2026-09-10 · окно live по датам: tournament_{id}.json live_from/live_to (Прага) включают подтяжку с mafgame автоматически в дни турнира (ЧМ-710: 12–13.09), без ручного in_progress; window.__forceLocal — отладочный выключатель · v2.1 · 2026-08-23 · коэффициент финала (tournament_{id}.json final_coef, напр. 1.3): в протоколах mafgame сырые баллы, в офиц. таблицу баллы финальных игр входят с коэффициентом — live-таблица финала занижала Σ (урок 694; уточнение урока 702: коэффициент действует на ВСЕ баллы финала — WPTS/допы/штрафы/ЛХ/Ci) · v2.0 · 2026-08-22 · CEC-694 (финал серийника, Прага): стадия 1 всегда «Квалификация», стадия 2 — «Финал»; стадии 3+ (пустые заглушки 15 серий в данных mafgame) игнорируются · v1.9 · 2026-07-18 · фикс дня 1 ЧЕ: пока в снимке одна стадия, она звалась «Игры» и ce634 группировал её как «Финал» — для 634 стадия 1 всегда «Квалификация» · v1.8 · 2026-07-16 · ЧЕ-634: стадии Квалификация/Полуфинал/Финал (3 стадии) + ЗАЩИТА «держим последний топ-снимок» (localStorage): не затираем хорошие данные пустыми/обнулёнными/пропавшими (snapScore/notRegression); live-фейл → отдаём сохранённый снимок. · v1.7 · 2026-07-04 · кнопка «Обновить» перенесена в левый нижний угол (не налезает на «Наверх»);  · 2026-06-25 · пропуск пустых слотов/столов/игр (финал до посева не плодит «null»-игрока, ломавшего карточки); winner стола берётся из g.results (стадия-игра-стол → black/red); фикс парных турниров, где у победителей game_points=0 → раньше winner оставался unknown и таблицы не считались. v1.4 · 2026-06-19 · LIVE для идущих турниров (tournament_{t}.json in_progress:true): подтяжка game_results с mafgame через прокси /mafgame/* при каждом открытии + авто-reload 10 мин + плавающая кнопка «Обновить». Завершённые/скоро — из локальных JSON (заморожены). Generic-парсер: стадия 2 = Финал.
window.normRole = function(r){
  if(r==null) return null;
  const map={'citizen':'Citizen','sheriff':'Sheriff','mafia':'Mafia','don':'Don',
             '1':'Citizen','2':'Sheriff','3':'Mafia','4':'Don','red':'Citizen','black':'Mafia'};
  return map[String(r).toLowerCase()]||null;
};
window.convertInertia = function(g, t, fc){
  if(!g||!g.seats) return null;
  /* v2.4 (12.09.2026): балл за победу.
     Официальная сетка mafgame даёт за победу 0.75 — проверено на 634/694/702/766:
     в seats.game_points ровно два значения, 0 и 0.75, и сумма по игроку совпадает
     с официальной таблицей (total_score = 0.75×победы + допы + ЛХ − штрафы + Ci,
     финальные игры ×final_coef; сверено на дне 3 ЧЕ-634 — 10 строк из 10 до цента).
     НО платформа проставляет game_points только при пересчёте результатов: на идущем ЧМ
     у всех 550 мест ноль, хотя победители столов уже известны. Поэтому: если победа стола
     известна, а баллы за победу на столе не проставлены — начисляем 0.75 сами.
     Как только mafgame проставит свои — берём их (условие «все нули» перестанет выполняться). */
  const WIN_PTS = 0.75;
  /* v2.5 (12.09.2026): бонус первому убитому за запись чёрных — 0.25 за двоих, 0.4 за троих.
     `best_move` = сколько чёрных записал игрок, убитый первой ночью; проверено на ЧЕ-634:
     пересчитанный бонус совпал с `best_move_bonus` платформы у всех 44 игроков.
     Платформа, как и баллы за победу, проставляет его только при пересчёте турнира,
     поэтому на живом турнире считаем сами — по тому же условию «стол ещё не посчитан». */
  const BM_BONUS = m => (m >= 3 ? 0.4 : (m === 2 ? 0.25 : 0));
  let winSelf = false;
  fc=+fc||1; // коэффициент финала: офиц. таблица mafgame умножает баллы финальных игр (напр. x1.3)
  const stages={};
  for(const k in g.seats){
    const p=k.split('-').map(Number);
    if(p.length!==4) continue;
    const [st,gm,tb,seat]=p, s=g.seats[k];
    if(!s.original_nickname) continue; // пропускаем незаполненные слоты (напр. финал до посева)
    if(String(t)==='694'&&st>2) continue; // 694: стадии 3-17 — заглушки серий, в финале их быть не должно
    const role=normRole(s.role);
    const bonus=(s.game_bonus||0)+(s.best_move_bonus||0);
    const minus=s.penalty||0;
    const ci=s.Ci||0;
    const wpts=s.game_points||0;
    (((stages[st]=stages[st]||{})[gm]=stages[st][gm]||{})[tb]=stages[st][gm][tb]||[])[seat-1]={
      seat,name:s.original_nickname,role,
      marker:s.killed_first?'first_killed':(bonus-minus>0?'beige':null),
      aps:+(bonus-minus).toFixed(4),wpts,ci:+ci.toFixed(4),kf:+s.killed_first||0,bm:+s.best_move||0,bmb:+s.best_move_bonus||0,
      sigma:+(wpts+bonus-minus+ci).toFixed(4),result:null};
  }
  const stKeys=Object.keys(stages).map(Number).sort((a,b)=>a-b);
  const multi=stKeys.length>1;
  const maxStage=stKeys[stKeys.length-1];
  const three=String(t)==='634'; // v1.9: ЧЕ — всегда 3 стадии, даже пока заполнена одна (иначе день 1 звался «Игры» → группировка кидала в «Финал»)
  const two=String(t)==='694';   // v2.0: CEC-694 — всегда 2 стадии (1=Квалификация, 2=Финал), даже пока заполнена одна
  const wc=String(t)==='710';    // v2.3 (12.09.2026): ЧМ-2026 — всегда 3 стадии. Пока заполнена только первая, стадия 1 звалась «Игры»,
                                 // и всё, что фильтрует по 'Квалификация' (сила столов, рассадка, плашки, судьи), схлопывалось в ноль.
  /* v2.6 (09.10.2026, МД-673): имя стадии и коэффициент берём из part_data платформы, если она его отдала.
     Это снимает граблю ЧМ «пока сыграна одна стадия, она зовётся Игры» для ЛЮБОГО будущего турнира без правки кода:
     part_data[st] = {name, is_final, tour_koef}. Хардкоды 634/694/710 ниже остаются как запасной путь для старых снимков. */
  const PD=(g.part_data&&typeof g.part_data==='object')?g.part_data:null;
  const pdOne=PD&&Object.values(PD).filter(p=>p&&(+p.sessions>0||+p.tables>0)&&!+p.serial_child_tournament).length===1; /* у GMC в part_data ещё 28 «стадий»-серий отбора без игр — не считаем */ /* v3.2 (14.11): одна стадия (финал GMC 664 — 18 игр без финального стола, mafgame помечает её is_final) — это не «Финал», а обычные игры */
  const pdName=(st)=>{const p=PD&&PD[st];if(!p)return null;if(pdOne)return 'Квалификация';if(+p.is_final===1||/финал/i.test(p.name||'')&&!/полу/i.test(p.name||''))return 'Финал';if(/полу/i.test(p.name||''))return 'Полуфинал';if(st===1||/квал/i.test(p.name||''))return 'Квалификация';return p.name||null;};
  const stageName=(st)=>{
    if(window.__DV_FORCE_FINAL) return 'Финал'; /* v3.4 (15.12): турнир из одной стадии «Финал» с коэффициентом (Benelux 740) - флаг ставит freeze_tournament.js по tournament_{id}.json.single_stage_final */
    const _pn=pdName(st); if(_pn) return _pn;
    if(st===1) return (multi||three||two||wc)?'Квалификация':'Игры';
    if(two) return st===2?'Финал':'Стадия '+st;
    if(three||wc||maxStage>=3) return st===2?'Полуфинал':(st===3?'Финал':'Стадия '+st); // 3 стадии: квал/полуфинал/финал (ЧЕ)
    return 'Финал'; // 2 стадии: квал/финал (766/702/667)
  };
  const out=[];
  stKeys.forEach(st=>{
    const label = stageName(st);
    const _pk=PD&&PD[st]&&+PD[st].tour_koef; const k=(label==='Финал'&&fc!==1)?fc:((label==='Финал'&&_pk>1)?_pk:1); // финал — с офиц. коэффициентом (v2.6: или tour_koef из part_data)
    Object.keys(stages[st]).map(Number).sort((a,b)=>a-b).forEach(gm=>{
      const tables=[];
      Object.keys(stages[st][gm]).map(Number).sort((a,b)=>a-b).forEach(tb=>{
        const seats=stages[st][gm][tb].filter(Boolean).map(x=>k===1?x:{...x,aps:+(x.aps*k).toFixed(4),wpts:+(x.wpts*k).toFixed(4),ci:+(x.ci*k).toFixed(4),sigma:+(x.sigma*k).toFixed(4)});
        if(!seats.length) return; // пустой стол не показываем
        const hasRoles=seats.length>=6&&seats.every(x=>x.role);
        let winner='unknown';
        const _k=st+'-'+gm+'-'+tb;const _rv=(g.results&&/^(red|black)$/.test(g.results[_k]))?g.results[_k]:(g.game_outcomes&&g.game_outcomes[_k]); /* v2.7: организаторы скрыли результаты (results='hidden') — исход берём из game_outcomes */
        if(_rv==='black'||_rv==='red'){ winner=_rv==='black'?'black_win':'red_win'; }
        else if(hasRoles){
          const blackW=seats.some(x=>(x.role==='Mafia'||x.role==='Don')&&x.wpts>0);
          const redW=seats.some(x=>(x.role==='Citizen'||x.role==='Sheriff')&&x.wpts>0);
          winner=blackW?'black_win':(redW?'red_win':'unknown');
        }
        let selfTable = false; // этот стол платформа ещё не считала — баллы за победу и бонус записи ставим сами
        if(winner!=='unknown'&&hasRoles){
          seats.forEach(x=>{const black=(x.role==='Mafia'||x.role==='Don');x.result=((winner==='black_win')===black)?'W':'L';});
          if(seats.every(x=>!x.wpts)){
            selfTable = true; winSelf = true;
            seats.forEach(x=>{ if(x.result==='W'){ x.wpts=+(WIN_PTS*k).toFixed(4); } });
          }
        }
        if(selfTable&&seats.every(x=>!x.bmb)){ // платформа ещё не считала стол — начисляем бонус за запись сами
          seats.forEach(x=>{ if(x.kf){ const b=BM_BONUS(x.bm); if(b){ x.bmb=+(b*k).toFixed(4); x.aps=+(x.aps+x.bmb).toFixed(4); } } });
        }
        seats.forEach(x=>{ x.sigma=+(x.wpts+x.aps+x.ci).toFixed(4); });
        tables.push({table_num:tb,winner,seats,comment:(g.game_comments&&g.game_comments[st+'-'+gm+'-'+tb])||null});
      });
      if(tables.length) out.push({title:(st===1?'Game ':stageName(st)+' ')+gm,stage:label,tables}); // игру без столов пропускаем
    });
  });
  /* ── Ci: компенсация за отстрелы в первую ночь ─────────────────────────────
     Регламент 7.5.1–7.5.2 + РАСШИФРОВАНО по данным платформы 12.09.2026.
     Точное правило (совпало с Ci самой mafgame на 191 месте из 191 — турниры
     634, 694, 702, 766, ноль расхождений):
       · дистанция = всё до финала вместе (квалификация + полуфинал), финал — отдельно;
       · i  = сколько раз игрока убили первой ночью за красного или шерифа на дистанции,
              считаются ВСЕ такие игры, в том числе выигранные красными;
       · B  = round(0.4 × игр, сыгранных игроком на дистанции);
       · величина = min(0.4, i × 0.4 / B) — одинаковая для всех его отстрелов;
       · НАЧИСЛЯЕТСЯ только за те отстрелы, где красные проиграли (7.5.1), за
         остальные ноль. Именно это и давало «нули при тех же вводных».
     Если платформа свой Ci уже проставила (турнир пересчитан) — не вмешиваемся. */
  let ciSelf = false;
  (function(){
    const dist = {};   // 'Q' — до финала, 'F' — финал
    out.forEach(g => {
      const key = (g.stage === 'Финал') ? 'F' : 'Q';
      (dist[key] = dist[key] || []).push(g);
    });
    Object.keys(dist).forEach(key => {
      const games = dist[key];
      if (games.some(g => g.tables.some(t => t.seats.some(x => x.ci)))) return;  // платформа посчитала
      const stat = {};
      /* v3.3 (14.11): B считается от ВСЕХ игр игрока на дистанции по опубликованной рассадке, а не от уже сыгранных.
         Иначе по ходу турнира Ci завышен: у KEX на GMC после 3 игр B=round(0.4×3)=1 → по 0.4 за каждый отстрел,
         хотя по итогу дистанции из 18 игр B=round(0.4×18)=7 → 0.4/7≈0.057 за отстрел. Платформа сама Ci ставит в конце. */
      games.forEach(g => g.tables.forEach(t => t.seats.forEach(x => {
        if (!x || !x.name) return;
        const a0 = stat[x.name] = stat[x.name] || { games: 0, planned: 0, hits: [], lost: [] };
        a0.planned++;
      })));
      games.forEach(g => g.tables.forEach(t => t.seats.forEach(x => {
        if (!x || !x.name || !x.result) return;          // несыгранную игру не считаем
        const a = stat[x.name];
        a.games++;
        const red = (x.role === 'Citizen' || x.role === 'Sheriff');
        if (x.kf && red) { a.hits.push(x); if (x.result === 'L') a.lost.push(x); }
      })));
      Object.keys(stat).forEach(n => {
        const a = stat[n], i = a.hits.length;
        if (!i || !a.lost.length) return;
        const B = Math.round(0.4 * Math.max(a.games, a.planned));
        let ci = (B > 0 && i <= B) ? (i * 0.4 / B) : 0.4;
        if (key === 'F' && fc !== 1) ci *= fc;            // на финале коэффициент бьёт по всем баллам
        a.lost.forEach(x => {
          x.ci = +ci.toFixed(4);
          x.sigma = +(x.wpts + x.aps + x.ci).toFixed(4);
        });
        ciSelf = true;
      });
    });
  })();
  if(ciSelf) window.__ciSelf = true;
  /* v2.7: скрытые результаты — допов и штрафов в данных нет, таблица только по победам; показываем плашку */
  if(PD&&Object.values(PD).some(p=>+p.hide_results===1)) window.__hiddenPts = true;
  if(window.__hiddenPts) injectHiddenNote();
  if(!out.length) return null;
  const played=out.filter(x=>x.tables.length&&x.tables.every(t=>t.winner!=='unknown')).length;
  if(winSelf) window.__winSelf = true;
  return {tournament_id:+t,games_played:played,games_total:out.length,games:out,live:true,win_self:winSelf};
};
function injectHiddenNote(){
  const add=()=>{ if(document.getElementById('__hidnote')||!document.body) return;
    const d=document.createElement('div'); d.id='__hidnote';
    d.textContent='Организаторы скрыли допы и штрафы на mafgame — таблица здесь считается только по победам и бонусу первого убитого, она неофициальная.';
    d.style.cssText='position:relative;z-index:61;margin:0;padding:8px 14px;font:600 12px/1.4 Inter,system-ui,sans-serif;color:#f5ff35;background:#14140a;border-bottom:1px solid rgba(245,255,53,.35)';
    const c=document.querySelector('.dv-crumb'); if(c&&c.parentNode) c.parentNode.insertBefore(d,c.nextSibling); else document.body.insertBefore(d,document.body.firstChild); };
  if(document.body) add(); else document.addEventListener('DOMContentLoaded',add);
}
function injectRefresh(){
  if(document.getElementById('__refbtn')) return;
  const add=()=>{
    if(document.getElementById('__refbtn')||!document.body) return;
    const b=document.createElement('button');
    b.id='__refbtn'; b.textContent='⟳ Обновить';
    b.title='Подтянуть свежие результаты с mafgame';
    b.style.cssText='position:fixed;left:16px;bottom:16px;z-index:9999;padding:11px 16px;border-radius:24px;border:1px solid #ffb84d;background:#1a1d2e;color:#ffb84d;font-weight:800;font-size:13px;cursor:pointer;box-shadow:0 4px 16px rgba(0,0,0,.5);';
    b.onclick=()=>{ b.textContent='Обновляю…'; if(window.__liveTick) window.__liveTick(true); else location.reload(); };
    document.body.appendChild(b);
  };
  if(document.body) add(); else document.addEventListener('DOMContentLoaded',add);
}
window.applyAccent = async function(t){ try{const r=await fetch('data/tournament_'+t+'.json',{cache:'no-store'});if(r.ok){const j=await r.json();if(j&&j.accent)document.documentElement.style.setProperty('--accent',j.accent);}}catch(e){} };
// «Качество» снимка: чем больше доигранных игр и суммарной статистики — тем ценнее.
// Нужно, чтобы НЕ затирать хорошие данные пустыми/обнулёнными (правило: держим последний топ-снимок).
window.snapScore = function(conv){
  if(!conv||!conv.games) return {played:0,sum:0,games:0};
  let sum=0, seats=0;
  conv.games.forEach(g=>g.tables.forEach(tb=>tb.seats.forEach(s=>{ sum+=Math.abs(s.sigma||0)+Math.abs(s.wpts||0); if(s.role) seats++; })));
  return {played:conv.games_played||0, sum:+sum.toFixed(3), games:conv.games.length, seats};
};
// не регресс, если новый снимок не хуже сохранённого (не меньше доигранных игр и не «схлопнулась» статистика)
window.notRegression = function(fresh, saved){
  if(!saved) return true;
  const a=snapScore(fresh), b=snapScore(saved);
  if(a.played < b.played) return false;               // стало меньше доигранных игр → таблицу закрыли/подрезали
  if(b.sum>0 && a.sum < b.sum*0.5) return false;       // была статистика, а стала почти нулевая → обнуление допов
  if(a.games < b.games) return false;                  // пропали игры целиком
  return true;
};
window.loadGames = async function(t){
  let inprog=false, fcoef=1, tclosed=false;
  try{const tr=await fetch('data/tournament_'+t+'.json',{cache:'no-store'});if(tr.ok){const tj=await tr.json();inprog=!!tj.in_progress;fcoef=+tj.final_coef||1;tclosed=!!tj.closed;
    /* v2.2: окно live по датам (live_from/live_to, Прага) — включается само в дни турнира, не держим in_progress заранее */
    if(!inprog&&tj.live_from&&!tj.closed){const now=Date.now(),a=new Date(tj.live_from+'T00:00:00+02:00').getTime(),b=new Date((tj.live_to||tj.live_from)+'T23:59:59+02:00').getTime();if(now>=a&&now<=b)inprog=true;}
    if(inprog&&window.__forceLocal)inprog=false;}}catch(e){}
  window.__liveOn=inprog;
  const LSK='mgs_lastgood_'+t;
  let saved=null;
  try{ const raw=localStorage.getItem(LSK); if(raw) saved=JSON.parse(raw); }catch(e){}
  if(inprog){
    try{
      const html=await mgFetch('tournaments/'+t+'/game_results');
      if(html){
        const m=html.match(/data-page="([^"]+)"/);
        if(m){
          const dp=JSON.parse(m[1].replace(/&quot;/g,'"').replace(/&amp;/g,'&').replace(/&#039;/g,"'"));
          const conv=convertInertia(dp.props&&dp.props.games, t, fcoef);
          if(conv){
            injectRefresh(); if(!window._autoref&&!window.__liveSoft){window._autoref=1;setTimeout(()=>location.reload(),120000);/* v2.3: старые страницы без liveWatch — перезагрузка раз в 2 мин */}
            // защита: принимаем свежий снимок только если он НЕ регресс относительно последнего хорошего
            if(notRegression(conv, saved)){
              try{ localStorage.setItem(LSK, JSON.stringify(conv)); }catch(e){}
              return conv;
            } else {
              console.warn('live '+t+': свежий снимок хуже сохранённого (таблицу закрыли/обнулили) — держим последние топ-данные');
              if(saved) return saved;
              return conv; // сохранённого нет — отдаём что есть
            }
          }
        }
      }
      // live не отдал данных — падаем на последний хороший снимок, если он есть
      if(saved) { injectRefresh(); return saved; }
    }catch(e){ console.warn('live '+t+' недоступен, беру сохранённый/локальный',e); if(saved){ injectRefresh(); return saved; } }
  }
  try{
    const r2=await fetch('data/games_'+t+'_current.json'+(inprog?'?cb='+Date.now():''),{cache:inprog?'no-store':'default'});
    if(r2.ok){
      const local=await r2.json();
      // если сохранённый снимок «богаче» замороженного локального — предпочитаем его
      if(saved && snapScore(saved).played > snapScore(local).played) return saved;
      return local;
    }
  }catch(e){console.warn('нет локального файла игр для '+t,e);}
  /* v3.1 (05.11.2026): окно live уже закончилось (или ещё не началось), турнир НЕ закрыт и замороженного файла нет —
     берём игры с mafgame один раз (через кэш /api/mg), чтобы страница не оставалась пустой до ручного закрытия.
     (MGP-687, 02.11: после live_to страница стояла без игр, пока протоколы не заморозили вручную.) */
  if(!inprog&&!tclosed&&!saved){
    try{const html=await mgFetch('tournaments/'+t+'/game_results');const m=html&&html.match(/data-page="([^"]+)"/);
      if(m){const dp=JSON.parse(m[1].replace(/&quot;/g,'"').replace(/&amp;/g,'&').replace(/&#039;/g,"'"));const conv=convertInertia(dp.props&&dp.props.games,t,fcoef);if(conv)return conv;}}catch(e){}
  }
  return saved||null;
};

/* v3.0: запрос к mafgame — сначала кэширующий прокси /api/mg (CDN 10 с), при сбое — прямой rewrite /mafgame/ */
async function mgFetch(path){
  try{const r=await fetch('/api/mg?p='+encodeURIComponent(path));if(r.ok){const h=await r.text();if(h.indexOf('data-page=')>=0)return h;}}catch(e){}
  try{const r=await fetch('/mafgame/'+path,{cache:'no-store'});if(r.ok)return await r.text();}catch(e){}
  return null;
}
window.mgFetch=mgFetch;
/* v3.0: тихий live. Страница вызывает liveWatch(id, cb) после первой загрузки. Пока идёт окно турнира
   (window.__liveOn), раз в ms (по умолчанию 15 с) перечитываем игры; изменилось — cb(games).
   Вкладка в фоне не опрашивает. Кнопка «⟳» внизу слева — опрос сразу. */
window.liveWatch=function(t,cb,ms,init){
  ms=ms||15000;let last=null,busy=false;
  const sig=g=>!g||!g.games?'':g.games.map(x=>x.tables.map(tb=>tb.winner+':'+tb.seats.length+':'+tb.seats.reduce((a,s)=>a+(+s.sigma||0),0).toFixed(2)).join(',')).join('|');
  const mark=()=>{const b=document.getElementById('__refbtn');if(b){const d=new Date();b.textContent='⟳ live · '+d.toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit',second:'2-digit'});}};
  const tick=async(force)=>{
    if(busy||(!force&&document.hidden)||!window.__liveOn)return;busy=true;
    try{const g=await window.loadGames(t);const s=sig(g);if(g&&s&&s!==last){last=s;cb(g);}mark();}catch(e){}
    busy=false;
  };
  if(init&&init.games)last=sig(init);
  window.__liveTick=tick;
  tick(false);
  setInterval(()=>tick(false),ms);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)tick(false);});
};
