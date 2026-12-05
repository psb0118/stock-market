#!/usr/bin/env node
/**
 * 하루 단위 시세 테스트
 *  - 게임 10분(600초)마다 하루가 지나고, 전일 종가에 새 일일 변동률이 복리로 적용되는지
 *  - 카드에 오늘(전일 종가 대비) 변동률만 표시되는지
 *  - 하루 -30%~+50% 제한, 시작가 대비 -60%~+200% 장기 범위, 일차·다음 날 카운트다운
 *  - 원하는 수량 매수·매도, 공모주 강제 알림, 저장·복원, ETF, 토스트 미리보기
 * 실행: node tests/daily-market.test.js
 */
'use strict';
const harness = require('./harness');

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const source = /<script>([\s\S]*?)<\/script>/.exec(html)[1];

let pass = 0, fail = 0;
function check(name, ok, detail) {
  if (ok) { pass++; console.log(`PASS ${name}${detail !== undefined ? `  [${detail}]` : ''}`); }
  else { fail++; console.log(`FAIL ${name}${detail !== undefined ? `  [${detail}]` : ''}`); }
}

function makeElement(id) {
  const classes = new Set();
  return {
    id, tagName: 'DIV', value: '', textContent: '', innerHTML: '', disabled: false, className: '', style: {},
    checked: false, children: [],
    classList: {
      add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c),
      toggle: c => (classes.has(c) ? classes.delete(c) : classes.add(c))
    },
    appendChild(child) { this.children.push(child); return child; },
    removeChild(child) { this.children = this.children.filter(c => c !== child); return child; },
    contains: () => false, addEventListener() {}
  };
}

function createGame(seed = 7) {
  const h = harness.createGame({ Math: harness.seededMath(seed) });
  // 카드 갱신을 확인할 수 있게 data-change 조회를 가로챕니다.
  h.run(`
    window.__ce={textContent:'',className:''};
    window.__ceId=null;
    document.querySelectorAll=sel=>{
      if(window.__ceId && sel.indexOf('data-change="'+window.__ceId+'"')>=0) return [window.__ce];
      return [];
    };
    1`);
  return h;
}


const DOMESTIC = 'stocks.findIndex(s=>s.group==="domestic" && !s.indexPower)';

// ── 하루 길이 ──────────────────────────────────
{
  const g = createGame();
  check('하루 = 실제 24시간', g.run('REAL_DAY_MS') === 86400000);
  check('날짜 경계는 한국 자정', g.run('marketDayIndex(dayStartMs(5))') === 5 && g.run('marketDayIndex(dayStartMs(5)+REAL_DAY_MS-1)') === 5 && g.run('marketDayIndex(dayStartMs(5)+REAL_DAY_MS)') === 6,
    `${g.run('marketDayIndex(dayStartMs(5))')}/${g.run('marketDayIndex(dayStartMs(5)+REAL_DAY_MS)')}`);
  check('날짜는 플레이 시간과 무관하게 실제 시각으로 계산',
    g.run('marketDayIndex(Date.UTC(2026,0,2)-9*3600*1000)') === 1 && g.run('marketDayIndex(Date.UTC(2026,0,2)-9*3600*1000+86399999)') === 1,
    g.run('marketDayIndex(Date.UTC(2026,0,2)-9*3600*1000)'));
}

// ── 첫날 -90% 요청도 -30% 상한 → 다음 날은 떨어진 값 기준으로 새 변동률 ─────
{
  const g = createGame();
  g.run(`dailyMarketReturn=()=>0; dailyStockReturn=()=>-0.9; setDayClock(dayStartMs(1)+1000);
    { const s=stocks[${DOMESTIC}]; s.start=100000; s.price=100000; s.dayIndex=0; s.dayOpen=100000; s.prevClose=100000; }
    1`);
  g.run('tickMarket(); 1');
  const s1 = g.run(`{ const s=stocks[${DOMESTIC}]; ({price:s.price, prev:s.prevClose, ret:s.dayRet, open:s.dayOpen, idx:s.dayIndex}); }`);
  check('첫날 -90%는 -30%로 제한(70,000원)', s1.price === 70000, s1.price);
  check('첫날 종가가 다음 날 기준가로 기록', s1.prev === 100000 && Math.abs(s1.ret + 0.3) < 1e-9 && s1.open === 70000 && s1.idx === 1, JSON.stringify(s1));

  g.run(`dailyStockReturn=()=>0.50; setDayClock(dayStartMs(2)+1000); 1`);
  g.run('tickMarket(); 1');
  const s2 = g.run(`{ const s=stocks[${DOMESTIC}]; ({price:s.price, prev:s.prevClose, dayC:dayChangePct(s), base:(s.price-s.start)/s.start}); }`);
  check('다음 날 +50%는 +50%로 제한(105,000원)', s2.price === 105000, s2.price);
  check('전일 종가 대비 오늘 변동률 +50%', Math.abs(s2.dayC - 0.50) < 1e-9, s2.dayC);
  check('시작가(100,000원) 대비 누적 +5%', Math.abs(s2.base - 0.05) < 1e-9, s2.base);
  check('하루 상한 +50%·하한 -30%', g.run('MAX_DAILY_GAIN') === 0.50 && g.run('MAX_DAILY_LOSS') === 0.30);
  const strict = g.run(`(()=>{ const s={group:"domestic",prevClose:15,price:15,start:15}; return [clampDailyPrice(s,100),clampDailyPrice(s,0.01)]; })()`);
  check('호가 단위와 무관하게 +50%·-30%를 넘지 않음', strict[0] <= 22.5 && strict[1] >= 10.5, strict.join('/'));
  g.run(`{ const s=stocks[${DOMESTIC}]; s.price=100000; s.prevClose=100000; window.__up=clampDailyPrice(s,90000); window.__down=clampDailyPrice(s,-90000); } 1`);
  check('장중 가격도 상한·하한을 지킴', g.run('window.__up') <= 150000 && g.run('window.__down') >= 70000, `${g.run('window.__up')}/${g.run('window.__down')}`);
  const fxLimit = g.run(`(()=>{ const s={group:"foreign",prevClose:.5,price:.5,start:.5}; return [clampDailyPrice(s,10),clampDailyPrice(s,.001)]; })()`);
  check('해외 주식도 센트 단위로 -30%~+50% 제한', fxLimit[0] <= .75 && fxLimit[1] >= .35, fxLimit.join('/'));
}

// ── 카드 표시: 오늘(전일 종가)만 ─────────────────
{
  const g = createGame();
  g.run(`dailyMarketReturn=()=>0; dailyStockReturn=()=>-0.5; setDayClock(dayStartMs(1)+1000); window.__ceId=stocks[${DOMESTIC}].id; 1`);
  g.run('tickMarket(); update(); 1');
  const text = g.run('window.__ce.textContent');
  check('카드에 오늘 변동률만 표시', /오늘 -?\d+\.\d+%/.test(text) && /전일 종가 기준/.test(text) && !/시작가 대비/.test(text), text);
  check('하락이면 하락 색상', g.run('window.__ce.className') === 'down', g.run('window.__ce.className'));
}

// ── 하루 안에서는 새 변동률을 뽑지 않음 ──────────────
{
  const g = createGame();
  g.run('window.__calls=0; dailyStockReturn=s=>{window.__calls++; return 0.01}; dailyMarketReturn=()=>0; setDayClock(dayStartMs(1)+1000); tickMarket(); 1');
  const first = g.run('window.__calls');
  for (let i = 0; i < 5; i++) g.run('state.marketSeconds++; tickMarket(); 1');
  check('하루 안(5틱)에는 추가 변동률 없음', g.run('window.__calls') === first && first >= 1, `${first} → ${g.run('window.__calls')}`);
  g.run('setDayClock(dayStartMs(2)+1000); tickMarket(); 1');
  check('하루가 지나면 새 변동률 적용', g.run('window.__calls') > first, g.run('window.__calls'));
}

// ── 장중 가격은 오늘 시가 근처에서 움직임 ─────────────
{
  const g = createGame();
  g.run('dailyMarketReturn=()=>0; dailyStockReturn=()=>0; setDayClock(dayStartMs(1)+1000); tickMarket(); 1');
  for (let i = 0; i < 40; i++) g.run('state.marketSeconds++; tickMarket(); 1');
  const r = g.run(`{ const s=stocks[${DOMESTIC}]; s.price/s.dayOpen; }`);
  check('장중 등락은 시가 대비 ±15% 이내', r > 0.85 && r < 1.15, r.toFixed(4));
}

// ── 장중 가격도 모든 플레이어에게 같음 ───────────────
{
  const a = createGame(71), b = createGame(72);
  const setup = 'dailyMarketReturn=()=>0; dailyStockReturn=()=>0; setDayClock(dayStartMs(3)+1000); tickMarket(); 1';
  a.run(setup); b.run(setup);
  // 플레이 시간이 다른 두 사람(2분 vs 9분)을 흉내냅니다.
  a.run('for(let i=0;i<24;i++){state.marketSeconds++; tickMarket();} 1');
  b.run('for(let i=0;i<108;i++){state.marketSeconds++; tickMarket();} 1');
  const prices = 'JSON.stringify(stocks.map(s=>[s.id,s.price,s.dayRet]))';
  check('플레이 시간이 달라도 장중 가격·오늘 변동률이 같음', a.run(prices) === b.run(prices));

  // 한쪽 가격을 엉뚱하게 바꿔도 날짜가 바뀌면 공유 종가로 다시 맞춰집니다.
  a.run("const s=stock('future_ai'); s.own=10; s.avgBuy=12345; stocks[0].price=12345; 1");
  a.run('setDayClock(dayStartMs(4)+1000); tickMarket(); 1');
  b.run('setDayClock(dayStartMs(4)+1000); tickMarket(); 1');
  const snap = 'JSON.stringify(stocks.map(s=>[s.id,s.price,s.prevClose]))';
  const snapA = a.run(snap);
  check('날짜가 바뀌면 모두 공유 종가로 맞춰짐', snapA === b.run(snap));
  const shared = a.run(`JSON.stringify(stocks.filter(s=>!isIndexFund(s)&&!s.ipo).map(s=>[s.id,sharedDayClose(s,marketDayIndex())]))`);
  const own = a.run(`JSON.stringify(stocks.filter(s=>!isIndexFund(s)&&!s.ipo).map(s=>[s.id,s.price]))`);
  check('스냅 가격이 그날의 공유 종가와 같음', shared === own, shared.slice(0, 60));
  check('스냅해도 보유 수량·평단은 유지', a.run("stock('future_ai').own===10 && stock('future_ai').avgBuy===12345"));

  const slots = a.run(`(()=>{ const s=stocks.find(x=>!isIndexFund(x)); const day=marketDayIndex(); const start=Math.floor(dayStartMs(day)/SHARED_TICK_MS); const vals=[]; for(let k=0;k<30;k++) vals.push(sharedIntradayPrice(s,day,start+1000+k)); return {same:vals[0]===sharedIntradayPrice(s,day,start+1000), distinct:new Set(vals).size}; })()`);
  check('같은 시각 슬롯이면 항상 같은 장중 가격', slots.same === true);
  check('장중 가격은 슬롯에 따라 움직임', slots.distinct > 1, slots.distinct);
}

// ── 하한·상한 없이 복리 하락/상승 ─────────────
{
  const g = createGame();
  g.run(`dailyMarketReturn=()=>0; dailyStockReturn=()=>-0.6; 1`);
  g.run(`{ const s=stocks[${DOMESTIC}]; s.start=100000; s.price=100000; s.dayIndex=0; s.dayOpen=100000; s.prevClose=100000; } 1`);
  const prices = [];
  for (let d = 1; d <= 8; d++) {
    g.run(`setDayClock(dayStartMs(${d})+1000); tickMarket(); 1`);
    prices.push(g.run(`stocks[${DOMESTIC}].price`));
  }
  check('하루 -30%가 반복되어도 시작가의 40% 하한을 지킴', prices[2] === 40000 && prices[7] === 40000, prices.join(' → '));
  check('복리 하락은 매일 전일 종가 기준이며 하한에서 멈춤', prices[0] === 70000 && prices[1] === 49000 && prices[2] === 40000, `${prices[0]}/${prices[1]}/${prices[2]}`);

  const g2 = createGame();
  g2.run(`dailyMarketReturn=()=>0; dailyStockReturn=()=>0.6; 1`);
  g2.run(`{ const s=stocks[${DOMESTIC}]; s.start=100000; s.price=100000; s.dayIndex=0; s.dayOpen=100000; s.prevClose=100000; } 1`);
  const ups = [];
  for (let d = 1; d <= 7; d++) {
    g2.run(`setDayClock(dayStartMs(${d})+1000); tickMarket(); 1`);
    ups.push(g2.run(`stocks[${DOMESTIC}].price`));
  }
  check('상승도 하루 +50%씩 적용되다 시작가의 300% 상한에서 멈춤', ups[2] === 300000 && ups[6] === 300000, ups.join(' → '));
  check('모든 종목 가격이 유효한 양수', g2.run('stocks.every(s=>Number.isFinite(s.price)&&s.price>0)') === true);
  check('국내 저가주는 시작가의 40% 아래로 내려가지 않음', g2.run('clampStockPrice({group:"domestic",start:100000},0.1)') === 40000);
  check('국내 고가주는 시작가의 300% 위로 올라가지 않음', g2.run('clampStockPrice({group:"domestic",start:100000},1000000)') === 300000);
}

// ── 장기 범위와 하루 등락의 분산 ───────────────────
{
  const g = createGame();
  g.run('dailyMarketReturn=()=>-0.08; dailyStockReturn=()=>-0.9; 1');
  for (let d = 1; d <= 30; d++) g.run(`setDayClock(dayStartMs(${d})+1000); tickMarket(); 1`);
  const ratios = g.run('stocks.filter(s=>!isIndexFund(s)).map(s=>s.price/s.start)');
  check('30일 연속 하락에도 -60%보다 아래로 내려가지 않음', Math.min(...ratios) >= 0.4 - 1e-9, Math.min(...ratios));
  check('30일 연속 하락에도 -99%가 나오지 않음', ratios.every(r => r > 0.39), Math.min(...ratios));

  const g2 = createGame();
  g2.run('dailyMarketReturn=()=>0.08; dailyStockReturn=()=>0.9; 1');
  for (let d = 1; d <= 30; d++) g2.run(`setDayClock(dayStartMs(${d})+1000); tickMarket(); 1`);
  const ratios2 = g2.run('stocks.filter(s=>!isIndexFund(s)).map(s=>s.price/s.start)');
  check('30일 연속 상승에도 +200% 위로 올라가지 않음', Math.max(...ratios2) <= 3 + 1e-9, Math.max(...ratios2));
  check('30일 연속 상승에도 +2,300%가 나오지 않음', ratios2.every(r => r < 3.01), Math.max(...ratios2));
}

// ── 플레이어별 보정 없이 공유 종가만 사용 ───────────
// 예전 ensureDailyBreadth는 틱 끝에 일부 종목 가격을 바꿨지만, 다음 틱의 공유
// 장중 가격이 덮어써 실제로는 남지 않았습니다. 지금은 그 보정 자체를 없앴습니다.
{
  const g = createGame();
  g.run('dailyMarketReturn=()=>0; dailyStockReturn=()=>-0.5; setDayClock(dayStartMs(1)+1000); tickMarket(); 1');
  const ok = g.run(`(()=>{ const d=marketDayIndex(); return stocks.filter(s=>!isIndexFund(s)).every(s=>{ const prev=+s.prevClose, close=sharedDayClose(s,d); const want=prev>0?(close-prev)/prev:0; return Math.abs(s.dayRet-want)<1e-12 && s.price===close; }); })()`);
  check('플레이어별 일일 보정 없이 공유 종가만 사용', ok === true);
}

// ── 며칠째인지 · 다음 날까지 남은 시간 ────────────
{
  const g = createGame();
  g.run('setDayClock(dayStartMs(3)+2*3600*1000); state.paused=false; state.speed=1; 1');
  check('시장 일차는 실제 날짜 기준', g.run('marketDayNumber()') === 4, g.run('marketDayNumber()'));
  check('다음 날(한국 자정)까지 실제 시간', g.run('marketDaySecondsLeft()') === 22*3600, g.run('marketDaySecondsLeft()'));
  check('시계 문자열', g.run('clockText(550)') === '9분 10초' && g.run('clockTextLong(22*3600)') === '22시간 0분', g.run('clockTextLong(22*3600)'));
  const text = g.run('marketDayText()');
  check('주식 화면 문구에 날짜·일차·남은 시간', /2026-01-04/.test(text) && /시장 4일차/.test(text) && /22시간 0분/.test(text) && /실제 1일 = 하루/.test(text), text);
  g.run('state.speed=5; 1');
  check('배속을 바꿔도 날짜·남은 시간은 그대로', /시장 4일차/.test(g.run('marketDayText()')) && /22시간 0분/.test(g.run('marketDayText()')), g.run('marketDayText()'));
  g.run('state.paused=true; 1');
  check('일시정지 중에도 날짜·남은 시간 유지', /시장 4일차/.test(g.run('marketDayText()')) && /22시간 0분/.test(g.run('marketDayText()')) && /일시정지/.test(g.run('marketDayText()')), g.run('marketDayText()'));
  g.run('state.paused=false; 1');
  check('주식 화면에 일차 표시 영역', /data-market-day/.test(g.run('marketDayBarHTML()')) === true, g.run('marketDayBarHTML()'));
}

// ── 원하는 수량만큼 매수·매도 ────────────────────
{
  const g = createGame();
  g.run(`state.cash=10000000; state.marketOpen=true; state.settings.confirmTrades=false;
    state.achievements={}; ACHIEVEMENTS.forEach(a=>{ state.achievements[a.id]=true; });
    { const s=stocks.find(x=>x.id==="future_ai"); s.price=1000; s.own=0; s.avgBuy=0; }
    document.getElementById("qty-future_ai").value="7"; 1`);
  g.run('buyQty("future_ai"); 1');
  check('입력한 7주만큼 매수', g.run('stock("future_ai").own') === 7, g.run('stock("future_ai").own'));
  check('매수 후 현금이 수수료 포함 차감', g.run('state.cash') < 10000000 && g.run('state.cash') > 9900000, Math.round(g.run('state.cash')));

  g.run('document.getElementById("qty-future_ai").value="3"; sellQty("future_ai"); 1');
  check('입력한 3주만큼 매도', g.run('stock("future_ai").own') === 4, g.run('stock("future_ai").own'));

  g.run('document.getElementById("qty-future_ai").value="99"; sellQty("future_ai"); 1');
  check('보유량보다 많이 매도하면 거부', g.run('stock("future_ai").own') === 4, g.run('stock("future_ai").own'));

  g.run('setTradeQty("future_ai","max"); 1');
  const maxQty = g.run('maxBuyQty(stock("future_ai"))');
  check('최대 매수 버튼이 최대 수량을 채움', g.run('document.getElementById("qty-future_ai").value') === String(maxQty) && maxQty > 0, `${maxQty}`);
  g.run('setTradeQty("future_ai","own"); 1');
  check('보유 전량 버튼이 보유 수량을 채움', g.run('document.getElementById("qty-future_ai").value') === '4', g.run('document.getElementById("qty-future_ai").value'));
  check('큰 수량은 만 단위로 짧게 표시', g.run('qtyText(148974)') === '14.9만주', g.run('qtyText(148974)'));
}

// ── 공모주 알림은 설정과 무관하게 반드시 표시 ────────
{
  const g = createGame();
  g.run('setNotify("master",true); state.notify.toast=false; state.ipo={offer:null,nextAt:0,history:[]}; setDayClock(dayStartMs(marketDayIndex())+10*3600*1000); 1');
  g.run('tickIPO(); 1');
  const wrap = g.el('toastWrap');
  const offer = g.run('state.ipo.offer && state.ipo.offer.name');
  check('알림을 모두 꺼도 공모주 시작 알림 표시', wrap.children.length >= 1 && /공모주 청약 시작/.test(wrap.children[0].innerHTML), wrap.children[0] && wrap.children[0].innerHTML);
  check('공모주 알림에 종목명·청약 안내', !!offer && wrap.children[0].innerHTML.includes(offer) && /청약/.test(wrap.children[0].innerHTML), offer);
  check('공모주 토스트는 클릭으로 청약 화면 이동', typeof wrap.children[0].onclick === 'function', typeof wrap.children[0].onclick);

  g.run('setNotifyNum("toastMax",1); showToast("일반 알림","테스트"); 1');
  check('공모주 알림은 일반 토스트에 밀리지 않음', wrap.children.some(c=>/공모주 청약 시작/.test(c.innerHTML)), wrap.children.map(c=>c.innerHTML).join(" / "));

  g.run('setDayClock(state.ipo.offer.closeAtMs-20000); tickIPO(); 1');
  check('마감 30초 전 알림도 강제 표시', /마감 임박/.test(wrap.children[wrap.children.length - 1].innerHTML), wrap.children[wrap.children.length - 1].innerHTML);
}

// ── 알림은 문서 흐름을 밀지 않는 오버레이 ────────────
{
  check('시황 속보가 fixed 오버레이', /\.breaking\{[^}]*position:fixed/.test(html) === true);
  check('토스트도 fixed 오버레이', /\.toast-wrap\{[^}]*position:fixed/.test(html) === true);
}

// ── ETF도 전일 종가·시가를 가짐 ─────────────────
{
  const g = createGame();
  g.run('setDayClock(dayStartMs(1)+1000); tickMarket(); 1');
  const r = g.run('{ const e=stocks.find(s=>s.id==="market_etf"); ({prev:e.prevClose, open:e.dayOpen, ret:e.dayRet, idx:e.dayIndex, price:e.price}); }');
  check('ETF: 전일 종가·시가·일차 기록', r.prev > 0 && r.open > 0 && r.ret === 0 && r.idx === 1, JSON.stringify(r));
}

// ── 저장·복원 ──────────────────────────────────
{
  const g = createGame();
  g.run('dailyMarketReturn=()=>0; dailyStockReturn=()=>-0.4; setDayClock(dayStartMs(1)+1000); tickMarket(); 1');
  const saved = g.run(`{ const s=stocks[${DOMESTIC}]; ({prev:s.prevClose, open:s.dayOpen, ret:s.dayRet, idx:s.dayIndex, price:s.price, id:s.id}); }`);
  const data = g.run('JSON.stringify(buildSaveData())');
  check('세이브에 일일 시세 4개 필드 포함', /"prevClose":/.test(data) && /"dayOpen":/.test(data) && /"dayRet":/.test(data) && /"dayIndex":/.test(data));

  const g2 = createGame();
  g2.run(`applySaveData(${data}); 1`);
  const back = g2.run(`{ const s=stocks.find(x=>x.id===${JSON.stringify(saved.id)}); ({prev:s.prevClose, open:s.dayOpen, ret:s.dayRet, idx:s.dayIndex, price:s.price}); }`);
  check('복원 후 전일 종가·시가 동일', back.prev === saved.prev && back.open === saved.open && back.price === saved.price, JSON.stringify(back));
  check('복원 후 일일 변동률 동일', Math.abs(back.ret - saved.ret) < 1e-12, back.ret);
}

// ── 구버전 세이브(필드 없음) 호환 ─────────────────
{
  const g = createGame();
  const oldId = g.run('stocks[0].id');
  const old = JSON.stringify({
    costBasisIncludesFee: true,
    state: g.run('JSON.parse(JSON.stringify(state))'),
    fx: { usd: 1300, anchor: 1300 },
    stocks: [{ id: oldId, own: 0, price: 12345, avgBuy: 0, realizedProfit: 0, lastMove: 0, revenue: 0, opProfit: 0 }],
    products: []
  });
  g.run(`applySaveData(${old}); 1`);
  const r = g.run(`{ const s=stocks.find(x=>x.id===${JSON.stringify(oldId)}); ({price:s.price, prev:s.prevClose, open:s.dayOpen, ret:s.dayRet, idx:s.dayIndex}); }`);
  const expected = g.run(`(()=>{ const s=stocks.find(x=>x.id===${JSON.stringify(oldId)}); return clampStockPrice(s,0); })()`);
  check('구버전 세이브: 극단 가격을 장기 범위로 보정', r.price === expected && r.prev === expected && r.open === expected && r.ret === 0, `${JSON.stringify(r)} / expected ${expected}`);
  check('구버전 세이브: 일차는 현재 게임 시간', Number.isFinite(r.idx), r.idx);
}

// ── 초기화 ─────────────────────────────────────
{
  const g = createGame();
  g.run('dailyMarketReturn=()=>0; dailyStockReturn=()=>0.3; setDayClock(dayStartMs(1)+1000); tickMarket(); clearGame(true); 1');
  const r = g.run(`(()=>{ const d=marketDayIndex(); return stocks.filter(s=>!isIndexFund(s)).every(s=>s.dayIndex===d && s.price===sharedDayClose(s,d) && s.prevClose===(d>0?sharedDayClose(s,d-1):s.start)) && stocks.filter(s=>isIndexFund(s)).every(s=>s.dayIndex===d && s.price>0 && s.prevClose>0); })()`);
  check('게임 초기화 시 오늘의 공유 시세로 초기화', r === true);
}

// ── 토스트 미리보기 ────────────────────────────
{
  const g = createGame();
  const htmlSettings = g.run('setNotifyNum("toastMax",2); setNotifyNum("toastMs",6000); settingsPage(); document.getElementById("settings").innerHTML');
  check('설정에 토스트 미리보기 버튼', /토스트 미리보기/.test(g.run('document.getElementById("settings").innerHTML')) || /토스트 미리보기/.test(htmlSettings));
  check('버튼에 현재 설정 표시', /미리보기 \(6초 · 2개\)/.test(htmlSettings), /미리보기[^<]*/.exec(htmlSettings));

  const n = g.run('previewToasts()');
  const wrap = g.el('toastWrap');
  check('미리보기는 현재 최대 개수만큼 표시', n === 2 && wrap.children.length === 2, `${n}/${wrap.children.length}`);
  check('미리보기 문구에 설정값 안내', /6초/.test(wrap.children[0].innerHTML) && /2개/.test(wrap.children[0].innerHTML), wrap.children[0].innerHTML);

  g.run('setNotifyNum("toastMax",5); setNotifyNum("toastMs",2000); previewToasts(); 1');
  check('5개·2초 설정도 반영', g.el('toastWrap').children.length === 5, g.el('toastWrap').children.length);

  g.run('setNotify("master",true); 1');
  const n2 = g.run('previewToasts()');
  check('알림을 모두 꺼도 미리보기는 동작', n2 === 5, n2);
  check('라벨에 현재 값 노출', g.run('toastPreviewLabel()') === '2초 · 5개', g.run('toastPreviewLabel()'));
}

// ── 공유 뉴스·공시 이벤트 ────────────────────
{
  const g = createGame();
  const r = g.run(`(()=>{
    const d=marketDayIndex();
    const plan=sharedEventPlan(d);
    const again=sharedEventPlan(d);
    const ev=plan.list.find(e=>e.kind==='disclosure')||plan.list.find(e=>e.kind==='earnings')||plan.list.find(e=>e.kind==='news');
    const s=ev&&ev.stockId?stock(ev.stockId):stocks.find(x=>!isIndexFund(x));
    const before=sharedEventShock(s,d,ev.slot-1), after=sharedEventShock(s,d,ev.slot);
    return {count:plan.list.length,stable:again.list.length===plan.list.length&&again.list[0].slot===plan.list[0].slot,
      sorted:plan.list.every((e,i,a)=>i===0||a[i-1].slot<=e.slot),ratio:after/before,pct:ev.pct};
  })()`);
  check('하루 공유 이벤트 테이프가 고정 생성', r.count >= 20 && r.stable && r.sorted, `${r.count}개`);
  check('이벤트 슬롯부터 해당 종목에 가격 충격 반영', r.ratio !== 1 && Math.sign(r.ratio - 1) === Math.sign(r.pct), `${r.ratio.toFixed(4)} vs ${r.pct}`);

  const other = createGame();
  const body = `(()=>{ state.news=[]; state.disclosures=[]; _sharedNewsCursor={day:-1,upTo:-1}; const d=marketDayIndex(); const plan=sharedEventPlan(d).list; const ev=plan.find(e=>e.kind==='disclosure')||plan[0]; publishSharedMarketNews(d,Math.floor(dayStartMs(d)/SHARED_TICK_MS)+ev.slot); return {news:state.news[0]||'',disc:state.disclosures[0]||null}; })()`;
  const n1 = g.run(body), n2 = other.run(body);
  check('같은 슬롯이면 뉴스·공시 문구도 동일', n1.news === n2.news && n1.news.length > 0, n1.news.slice(0, 40));
  check('공유 공시는 공시 기록에도 남음', !!n1.disc && n1.disc.text.length > 0 && n1.disc.title.length > 0, n1.disc && n1.disc.title);

  const playback = g.run(`(()=>{ const d=marketDayIndex(); const ev=sharedEventPlan(d).list.find(e=>e.scope==='stock')||sharedEventPlan(d).list[0]; const s=ev.stockId?stock(ev.stockId):stocks.find(x=>!isIndexFund(x)); const start=Math.floor(dayStartMs(d)/SHARED_TICK_MS); return {a:sharedIntradayPrice(s,d,start+ev.slot-1),b:sharedIntradayPrice(s,d,start+ev.slot)}; })()`);
  check('장중 공유 가격에도 이벤트가 반영됨', playback.a !== playback.b, `${playback.a}→${playback.b}`);
}

// ── 시황 속보·대형 경제 기류도 공유 슬롯으로 발행 ──
{
  const a = createGame(21), b = createGame(22);
  b.run('state.marketSeconds=7200; 1'); // 플레이 시간이 다른 플레이어
  const step = extra => `(()=>{
    var sharedTestSlot=20000;
    sharedIntradaySlot=()=>Math.floor(dayStartMs(marketDayIndex())/SHARED_TICK_MS)+sharedTestSlot;
    state.news=[]; tickIPO=()=>{};
    for(let i=0;i<${extra};i++) tickMarket();
    tickMarket();                 // 현재 버킷으로 커서 초기화
    sharedTestSlot+=120; tickMarket(); // 시황 속보 버킷 경과
    sharedTestSlot+=540; tickMarket(); // 산업 뉴스 버킷 경과
    return state.news;
  })()`;
  const newsA = a.run(step(1)), newsB = b.run(step(40));
  check('같은 시각이면 뉴스 목록이 완전히 동일', JSON.stringify(newsA) === JSON.stringify(newsB), `${newsA.length}건 / ${newsB.length}건`);
  check('시황 속보가 공유 슬롯으로 발행됨', newsA.some(n => n.includes('[시황 속보]')), newsA.find(n => n.includes('시황 속보')) || '');
  check('공유 테이프 이벤트가 뉴스에 포함됨', newsA.some(n => /\[(🌟|📈|📉|🏭|📰|📑|📊)/.test(n)), newsA.length);

  const macroDay = a.run(`(()=>{ for(let d=0;d<400;d++){ const ev=sharedEventPlan(d).list.find(e=>e.kind==='macro'); if(ev) return {d,slot:ev.slot,scope:ev.scope,pct:ev.pct}; } return null; })()`);
  check('대형 경제 기류가 공유 이벤트 테이프에 있음', !!macroDay && macroDay.scope === 'market' && Math.abs(macroDay.pct) >= .02, macroDay && `day ${macroDay.d} · ${(macroDay.pct * 100).toFixed(1)}%`);
}

// ── 공모주도 같은 날·같은 창이면 같은 종목·공모가 ──
{
  const a = createGame(31), b = createGame(32);
  b.run('state.marketSeconds=5000; 1');
  const step = g => g.run(`(()=>{
    state.ipo={offer:null,nextAt:0,history:[]};
    setDayClock(dayStartMs(0)+10*3600*1000); tickIPO();
    const o=state.ipo.offer;
    const snap=o&&{id:o.id,name:o.name,price:o.price,close:o.closeAtMs};
    setDayClock(dayStartMs(0)+12*3600*1000+5000); tickIPO();
    const s=o?stock(o.id):null;
    return {snap, start:s&&s.start, open:s&&s.price};
  })()`);
  const oa = step(a), ob = step(b);
  check('같은 시각이면 공모주 종목·공모가 동일', !!oa.snap && JSON.stringify(oa.snap) === JSON.stringify(ob.snap), JSON.stringify(oa.snap));
  check('같은 시각이면 상장 시초가도 동일', oa.start === ob.start && oa.open === ob.open && oa.start > 0, `${oa.start} → ${oa.open}`);
}

// ── 7종목이 모두 상장된 뒤에도 공모주가 계속 열리는지 ──
{
  const g = createGame(41);
  const r = g.run(`(()=>{
    const listWin = (d, win) => { setDayClock(dayStartMs(d)+win*3600*1000+10*60*1000); state.ipo.offer=null; tickIPO(); const o=state.ipo.offer; setDayClock(dayStartMs(d)+win*3600*1000+21*60*1000); tickIPO(); return o; };
    for(let win=0; win<7; win++) listWin(0, win);
    const afterPool = stocks.filter(s=>s.ipo).length;
    const probes = [];
    for(const [d,w] of [[0,8],[0,12],[1,0],[1,7],[2,3]]){
      const o = listWin(d, w);
      probes.push({d, w, id:o&&o.id, name:o&&o.name, price:o&&o.price});
    }
    const ids = [];
    for(let i=0;i<24;i++) ids.push(sharedIpoDayDef(1,i).def.id);
    return { afterPool, probes, listed: stocks.filter(s=>s.ipo).length, unique: new Set(ids).size, ids };
  })()`);
  check('7종목 상장 뒤에도 다음 창에 공모주가 열림', r.afterPool === 7 && r.probes.every(p => !!p.id), r.probes.map(p => `${p.d}일${p.w}시:${p.name || '없음'}`).join(' / '));
  check('새 공모주는 이미 상장된 id와 겹치지 않음', r.probes.every(p => !['ipo_med','ipo_game','ipo_food','ipo_robot','ipo_energy','ipo_fin','ipo_cloud'].includes(p.id)), r.probes.map(p=>p.id).join(','));
  check('하루 24개 창이 서로 다른 공모주를 가짐', r.unique === 24, `${r.unique}/24`);

  const a = createGame(42), b = createGame(43);
  b.run('state.marketSeconds=9000; 1');
  check('같은 창이면 두 플레이어가 같은 공모주', a.run('JSON.stringify(sharedIpoDayDef(3,4))') === b.run('JSON.stringify(sharedIpoDayDef(3,4))'));
}

// ── 상장 종목 상한 유지 ──
{
  const g = createGame(44);
  const r = g.run(`(()=>{
    const listWin = (d, win) => { setDayClock(dayStartMs(d)+win*3600*1000+10*60*1000); state.ipo.offer=null; tickIPO(); if(!state.ipo.offer) return null; setDayClock(dayStartMs(d)+win*3600*1000+21*60*1000); tickIPO(); return true; };
    let listed = 0;
    for(let win=0; win<22; win++) if(listWin(0, win)) listed++;
    return { listed, ipoStocks: stocks.filter(s=>s.ipo).length, max: IPO_MAX_LISTED, idsTracked: state.listedIds.length };
  })()`);
  check('상장 종목 수가 상한 이하로 유지', r.listed > r.max && r.ipoStocks === r.max && r.idsTracked === r.max, `${r.listed}회 상장 → ${r.ipoStocks}종목`);

  const owned = createGame(45);
  const keep = owned.run(`(()=>{
    const listWin = (d, win) => { setDayClock(dayStartMs(d)+win*3600*1000+10*60*1000); state.ipo.offer=null; tickIPO(); const o=state.ipo.offer; setDayClock(dayStartMs(d)+win*3600*1000+21*60*1000); tickIPO(); return o; };
    const first = listWin(0, 0);
    const held = stock(first.id); held.own = 1;
    for(let win=1; win<22; win++) listWin(0, win);
    return { heldStill: !!stock(first.id), ipoStocks: stocks.filter(s=>s.ipo).length, max: IPO_MAX_LISTED };
  })()`);
  check('보유 중인 상장 종목은 정리되지 않음', keep.heldStill === true, `${keep.ipoStocks}종목 (상한 ${keep.max})`);
}

// ── 공모주 이름 규칙·다음 공모주 안내 ──
{
  const g = createGame(51);
  const names = g.run(`(()=>{ const out=[]; for(let i=0;i<20;i++){ const p=sharedIpoDayDef(0,i); out.push({id:p.def.id,name:p.def.name,ticker:p.def.ticker}); } return out; })()`);
  check('공모주 상장 id는 창마다 고유', new Set(names.map(n => n.id)).size === 20, `${new Set(names.map(n => n.id)).size}/20`);
  check('세대 이름이 읽기 쉬운 시리즈명으로 표시', names.every(n => !n.name.includes('호') && !/\d/.test(n.name)), names.filter(n => n.id.includes('_g')).slice(0, 4).map(n => n.name).join(' / '));
  const seriesNames = names.filter(n => n.id.startsWith('ipo_med')).map(n => n.name);
  check('같은 종목의 세대별 이름이 서로 다름', seriesNames.length === 3 && new Set(seriesNames).size === 3, seriesNames.join(' / '));

  const themed = g.run(`(()=>{ const bad=[]; for(let i=0;i<80;i++){ const p=sharedIpoDayDef(0,i); const m=/^(.+?)_g\\d+$/.exec(p.def.id); if(!m) continue; const base=IPO_POOL.find(b=>b.id===m[1]); const words=(IPO_SERIES_HEADS[m[1]]||IPO_SERIES_HEADS_FALLBACK).concat(IPO_SERIES_MODS); const suffix=p.def.name.slice(base.name.length+1).split(' '); if(!suffix.every(w=>words.includes(w))) bad.push(p.def.name); } return bad; })()`);
  check('세대 이름이 종목 테마 단어로만 구성', themed.length === 0, themed.slice(0, 3).join(' / ') || '테마 단어만 사용');

  const order = g.run(`(()=>{ const bad=[]; for(let g2=30;g2<=200;g2++){ const base=IPO_POOL[0]; const d=ipoDefForCycle(g2*IPO_POOL.length); const parts=d.name.slice(base.name.length+1).split(' '); if(parts.length!==2||!IPO_SERIES_MODS.includes(parts[0])||!IPO_SERIES_HEADS[base.id].includes(parts[1])) bad.push(d.name); } return bad; })()`);
  check('2단어 이름은 수식어 + 업종 명사 순서', order.length === 0, order.slice(0, 3).join(' / ') || '모두 수식어+명사');

  const variety = g.run(`(()=>{ const modOf=n=>{ const p=n.split(' '); return p.length>2?p[1]:null; }; const mods=[]; for(let i=0;i<1000;i++) mods.push(modOf(ipoDefForCycle(340*24+i).name)); let sameNext=0, longest=1, run=1; for(let i=1;i<mods.length;i++){ if(mods[i]&&mods[i]===mods[i-1]){ sameNext++; run++; longest=Math.max(longest,run); } else run=1; } const day=new Set(mods.slice(0,24).filter(Boolean)); const first=mods.slice(0,6); return {sameNext, longest, day:day.size, first}; })()`);
  check('연속된 공모주 창마다 수식어가 달라짐', variety.sameNext === 0 && variety.longest === 1, `연속 1,000창 이웃 중복 ${variety.sameNext}건 · 최장 동일 ${variety.longest}창 · 예: ${variety.first.join(' / ')}`);
  check('하루(24창) 동안 수식어가 충분히 다양함', variety.day >= 16, `서로 다른 수식어 ${variety.day}/24개`);

  const many = g.run(`(()=>{ const seen=new Set(); let dup=0, numbered=0, maxWords=0; for(let g2=1;g2<=1200;g2++){ const d=ipoDefForCycle(g2*IPO_POOL.length); if(seen.has(d.name)) dup++; seen.add(d.name); if(d.name.split(' ').some(w=>/\\d/.test(w)||w==='호')) numbered++; maxWords=Math.max(maxWords, d.name.split(' ').length); } return {total:seen.size, dup, numbered, maxWords, last:ipoDefForCycle(1200*IPO_POOL.length).name, today:ipoDefForCycle(336*24+3).name}; })()`);
  check('같은 종목 이름이 1,200세대 동안 반복되지 않음', many.dup === 0 && many.total === 1200, `고유 ${many.total}/1200 · 마지막 ${many.last}`);
  check('높은 세대에서도 이름에 번호가 붙지 않음', many.numbered === 0, `번호 붙은 이름 ${many.numbered}건`);
  check('이름은 종목명 포함 세 단어 이하', many.maxWords <= 3, `최대 ${many.maxWords}단어 · 오늘 예시 ${many.today}`);

  const high = g.run(`(()=>{ const base=IPO_POOL[0]; const space=ipoSeriesSpace(base); let worst=0; for(let k=0;k<space+50;k++){ worst=Math.max(worst, ipoSeriesLabel(base,k).split(' ').length); } return {worst, space, last:ipoSeriesLabel(base,space-1), wrapped:ipoSeriesLabel(base,space), first:ipoSeriesLabel(base,0)}; })()`);
  check('이름 공간을 다 써도 이름이 두 단어를 넘지 않음', high.worst <= 2, `최대 ${high.worst}단어 · 마지막 ${high.last}`);
  check('이름 공간을 다 쓰면 처음부터 다시 시작', high.wrapped === high.first, `${high.wrapped} == ${high.first} (공간 ${high.space})`);
  check('이름 공간이 5,100가지 이상(약 4.1년) 유지', high.space >= 5100, `공간 ${high.space}가지 · 약 ${(high.space*7/8760).toFixed(2)}년 · 마지막 ${high.last}`);

  const sweep = g.run(`(()=>{ const dup=[],clash=[],long=[]; let total=0; Object.keys(IPO_SERIES_HEADS).forEach(id=>{ const base=IPO_POOL.find(b=>b.id===id); const space=ipoSeriesSpace(base); const seen=new Set(); for(let k=0;k<space;k++){ total++; const n=ipoSeriesLabel(base,k); if(seen.has(n)) dup.push(base.name+' '+n); seen.add(n); const parts=n.split(' '); if(parts.length>2) long.push(n); else if(parts.length===2&&(ipoSeriesClash(parts[0],parts[1])||ipoSeriesBaseClash(base.name,parts[0]))) clash.push(base.name+' '+n); else if(parts.length===1&&ipoSeriesBaseClash(base.name,n)) clash.push(base.name+' '+n); } }); return {total, dup:dup.length, clashCount:clash.length, long:long.length, sample:clash.slice(0,3)}; })()`);
  check('전수 점검: 모든 이름이 중복 없이 생성됨', sweep.dup === 0, `이름 ${sweep.total}개 · 중복 ${sweep.dup}건`);
  check('전수 점검: 어색한 음절 조합·세 단어 이름이 없음', sweep.clashCount === 0 && sweep.long === 0, `음절겹침 ${sweep.clashCount}건 · 3단어 ${sweep.long}건 · ${sweep.sample.join(',')}`);

  const pools = g.run(`(()=>{ const bad=[]; if(new Set(IPO_SERIES_MODS).size!==IPO_SERIES_MODS.length) bad.push('수식어 중복'); if(IPO_SERIES_MODS.length<200) bad.push('수식어 '+IPO_SERIES_MODS.length+'개'); const modSet=new Set(IPO_SERIES_MODS); Object.keys(IPO_SERIES_HEADS).forEach(id=>{ const w=IPO_SERIES_HEADS[id]; if(w.length<26) bad.push(id+':'+w.length+'개'); if(new Set(w).size!==w.length) bad.push(id+':중복'); if(w.some(x=>modSet.has(x))) bad.push(id+':수식어와 겹침'); }); return bad; })()`);
  check('수식어 200·테마 명사 26개 풀이 중복 없이 준비됨', pools.length === 0, pools.join(' / ') || '7종목 × 26명사 + 수식어 200');

  const overlap = g.run(`(()=>{ const bad=[]; Object.keys(IPO_SERIES_HEADS).forEach(id=>{ const base=IPO_POOL.find(b=>b.id===id); if(!base) { bad.push(id+':풀 없음'); return; } IPO_SERIES_HEADS[id].concat(IPO_SERIES_MODS).forEach(w=>{ if(base.name.includes(w)) bad.push(base.name+':'+w); }); }); return bad; })()`);
  check('종목 이름과 겹치는 테마 단어가 없음', overlap.length === 0, overlap.join(' / ') || '겹침 없음');

  const awkward = g.run(`(()=>{ const banned=['레드','블루','골든','실버','화이트','블랙','브라운','인디고','바이올렛','오렌지','민트','코랄','크림','탑','베스트','슈퍼','울트라','메가','프리미엄','로열','이노','에이스','마스터','챔프','스타','위너','파이오니어','리딩','유니크','스페셜','에센셜','어드밴스','시니어']; return banned.filter(w=>IPO_SERIES_MODS.includes(w)); })()`);
  check('색채·상표형 수식어를 쓰지 않음', awkward.length === 0, awkward.join(',') || '없음');

  const legacyLoad = g.run(`(()=>{
    const base=IPO_POOL.find(b=>b.id==="ipo_fin");
    const gen=1150, id="ipo_fin_g"+gen, old=base.name+" "+gen+"호";
    const fresh=ipoDefForCycle(IPO_POOL.indexOf(base)+gen*IPO_POOL.length).name;
    const migrated=migrateSaveData({version:SAVE_VERSION-1,state:{ipo:{offer:{id,name:old,ticker:"X",price:1000,qty:1,mine:0},nextAt:0,
      history:[{id,name:old,price:21600,open:21400,alloc:0,at:0}],
      lastResult:{name:old,price:21600,open:21400,alloc:0,mine:0,refund:0,at:0}}}});
    state.ipo=migrated.state.ipo;
    const renamed={offer:state.ipo.offer.name,hist:state.ipo.history[0].name,last:state.ipo.lastResult.name};
    document.querySelectorAll(".page").forEach(p=>p.classList.remove("on"));
    const el=document.getElementById("ipo"); if(el) el.classList.add("on");
    ipoPage();
    const html=(document.getElementById("ipo")||{}).innerHTML||"";
    const orphanData=migrateSaveData({version:SAVE_VERSION-1,state:{ipo:{offer:null,nextAt:0,history:[],
      lastResult:{name:base.name+" 777호",price:1,open:1,alloc:0,mine:0,refund:0,at:0}}}});
    const orphan=orphanData.state.ipo.lastResult.name;
    const orphanExpected=ipoDefForCycle(IPO_POOL.indexOf(base)+776*IPO_POOL.length).name;
    state.ipo={offer:null,nextAt:0,history:[]};
    return {baseName:base.name, fresh, old, renamed, orphan, orphanExpected, html, version:migrated.version,
      legacyLeft:[renamed.offer,renamed.hist,renamed.last].some(n=>ipoLegacyName(n)),
      shown:html.includes(fresh)&&!html.includes(old)};
  })()`);
  check('저장 마이그레이션이 옛 번호 이름을 새 규칙 이름으로 정리', legacyLoad.renamed.offer === legacyLoad.fresh && legacyLoad.renamed.hist === legacyLoad.fresh && legacyLoad.renamed.last === legacyLoad.fresh && !legacyLoad.legacyLeft && legacyLoad.version === 5, `${legacyLoad.old} → ${legacyLoad.fresh} (v${legacyLoad.version})`);
  check('저장된 id가 없어도 이름의 번호로 세대를 되살림', legacyLoad.orphan === legacyLoad.orphanExpected && !/\d+호/.test(legacyLoad.orphan), `${legacyLoad.baseName} 777호 → ${legacyLoad.orphan}`);

  const listedFirst = g.run(`(()=>{
    const base=IPO_POOL.find(b=>b.id==="ipo_med");
    const gen=4, id="ipo_med_g"+gen, old=base.name+" "+gen+"호";
    const def=ipoDefById(id), recomputed=def.name;
    const listedName="노바헬스 상장 당시 이름";
    const live=ensureListedStock(def, 1000); live.name=listedName;
    const migrated=migrateSaveData({version:SAVE_VERSION-1,
      state:{ipo:{offer:{id,name:old,ticker:"X",price:1000,qty:1,mine:0},nextAt:0,
        history:[{id,name:old,price:1,open:1,alloc:0,at:0}],
        lastResult:{name:old,price:1,open:1,alloc:0,mine:0,refund:0,at:0}}}});
    const out={recomputed, listedName, offer:migrated.state.ipo.offer.name, hist:migrated.state.ipo.history[0].name, last:migrated.state.ipo.lastResult.name};
    stocks=stocks.filter(s=>s.id!==id); state.listedIds=state.listedIds.filter(x=>x!==id);
    return out;
  })()`);
  check('게임에 이미 상장된 종목이 있으면 재계산보다 그 종목 이름을 먼저 씀', listedFirst.hist === listedFirst.listedName && listedFirst.last === listedFirst.listedName && listedFirst.offer === listedFirst.listedName && listedFirst.listedName !== listedFirst.recomputed, `종목명 ${listedFirst.listedName} (재계산 ${listedFirst.recomputed})`);

  const legacyOfferTicker = g.run(`(()=>{
    const base=IPO_POOL.find(b=>b.id==="ipo_fin");
    const gen=1150, id="ipo_fin_g"+gen, oldName=base.name+" "+(gen+1)+"호", oldTick=base.ticker+(gen+1);
    const freshDef=ipoDefForCycle(IPO_POOL.indexOf(base)+gen*IPO_POOL.length);
    const offer={id,name:oldName,ticker:oldTick,price:21600,qty:100,mine:0,closeAtMs:dayClockMs()+600000};
    const migrated=migrateSaveData({version:SAVE_VERSION-1,state:{ipo:{offer,nextAt:0,history:[]}}});
    const noId=migrateSaveData({version:SAVE_VERSION-1,state:{ipo:{offer:{name:oldName,ticker:oldTick,price:1,qty:1,mine:0},nextAt:0,history:[]}}}).state.ipo.offer.ticker;
    const foreign=migrateSaveData({version:SAVE_VERSION-1,state:{ipo:{offer:{name:"x",ticker:"ZZZ9",price:1,qty:1,mine:0},nextAt:0,history:[]}}}).state.ipo.offer.ticker;
    state.ipo=migrated.state.ipo;
    document.querySelectorAll(".page").forEach(p=>p.classList.remove("on"));
    const el=document.getElementById("ipo"); if(el) el.classList.add("on");
    ipoPage();
    const html=(document.getElementById("ipo")||{}).innerHTML||"";
    state.ipo={offer:null,nextAt:0,history:[]};
    return {freshTick:freshDef.ticker,oldTick,oldName,tick:migrated.state.ipo.offer.ticker,name:migrated.state.ipo.offer.name,noId,foreign,html};
  })()`);
  check('청약 중인 공모주의 옛 티커도 새 규칙으로 정리',
    legacyOfferTicker.tick === legacyOfferTicker.freshTick && legacyOfferTicker.noId === legacyOfferTicker.freshTick,
    `${legacyOfferTicker.oldTick} → ${legacyOfferTicker.freshTick} (id 없이 ${legacyOfferTicker.noId})`);
  check('청약 화면에 옛 티커 대신 새 티커가 보임',
    legacyOfferTicker.html.includes(legacyOfferTicker.freshTick) && !legacyOfferTicker.html.includes(legacyOfferTicker.oldTick),
    `${legacyOfferTicker.freshTick} 표시`);
  check('공모주 풀에 없는 티커는 그대로 둠', legacyOfferTicker.foreign === "ZZZ9", legacyOfferTicker.foreign);

  const idTickerRefresh = g.run(`(()=>{
    const base=IPO_POOL.find(b=>b.id==="ipo_fin");
    const oldTick=base.ticker+"A"; // 옛 규칙의 27세대 티커 = 새 규칙 1세대 티커
    const def27=ipoDefById("ipo_fin_g27");
    const migrated=migrateSaveData({version:SAVE_VERSION-1,state:{ipo:{offer:{id:"ipo_fin_g27",name:def27.name,ticker:oldTick,price:1,qty:1,mine:0,closeAtMs:dayClockMs()+600000},nextAt:0,history:[]}}});
    const noId=migrateSaveData({version:SAVE_VERSION-1,state:{ipo:{offer:{name:"x",ticker:oldTick,price:1,qty:1,mine:0},nextAt:0,history:[]}}}).state.ipo.offer.ticker;
    const baseTick=migrateSaveData({version:SAVE_VERSION-1,state:{ipo:{offer:{id:"ipo_med",name:"노바헬스",ticker:"NVHLA",price:1,qty:1,mine:0},nextAt:0,history:[]}}}).state.ipo.offer.ticker;
    state.ipo=migrated.state.ipo;
    document.querySelectorAll(".page").forEach(p=>p.classList.remove("on"));
    const el=document.getElementById("ipo"); if(el) el.classList.add("on");
    ipoPage();
    const html=(document.getElementById("ipo")||{}).innerHTML||"";
    state.ipo={offer:null,nextAt:0,history:[]};
    return {oldTick,newTick:migrated.state.ipo.offer.ticker,defTick:def27.ticker,gen1:ipoDefForCycle(IPO_POOL.indexOf(base)+IPO_POOL.length).ticker,noId,baseTick,
      shown:html.includes(">"+def27.ticker+"<"),shownOld:html.includes(">"+oldTick+"<")};
  })()`);
  check('청약 중인 공모주는 저장된 id가 있으면 그 세대의 지금 티커로 맞춤(옛 글자 꼬리말도 교체)',
    idTickerRefresh.newTick === idTickerRefresh.defTick && idTickerRefresh.defTick === idTickerRefresh.gen1 + "A" && idTickerRefresh.newTick !== idTickerRefresh.oldTick,
    `id ipo_fin_g27 · ${idTickerRefresh.oldTick} → ${idTickerRefresh.newTick} (겹치던 1세대 ${idTickerRefresh.gen1})`);
  check('청약 화면에도 겹치지 않는 새 티커가 보임',
    idTickerRefresh.shown === true && idTickerRefresh.shownOld === false,
    `${idTickerRefresh.defTick} 표시 · 옛 ${idTickerRefresh.oldTick} 없음=${!idTickerRefresh.shownOld}`);
  check('저장된 id도 이름도 없는 글자 티커는 그대로 둠',
    idTickerRefresh.noId === idTickerRefresh.oldTick, idTickerRefresh.noId);
  check('1세대(기본 종목) 청약도 저장된 id 기준 티커로 맞춤', idTickerRefresh.baseTick === "NVHL", idTickerRefresh.baseTick);

  const nameTickerRefresh = g.run(`(()=>{
    const base=IPO_POOL.find(b=>b.id==="ipo_fin");
    const def27=ipoDefById("ipo_fin_g27"), oldTick=base.ticker+"A";
    const freshName=def27.name;
    const migrated=migrateSaveData({version:SAVE_VERSION-1,state:{ipo:{offer:{name:freshName,ticker:oldTick,price:1,qty:1,mine:0,closeAtMs:dayClockMs()+600000},nextAt:0,history:[]}}});
    const legacyName=base.name+" 28호"; // 옛 규칙의 27세대 이름
    const migratedOld=migrateSaveData({version:SAVE_VERSION-1,state:{ipo:{offer:{name:legacyName,ticker:oldTick,price:1,qty:1,mine:0,closeAtMs:dayClockMs()+600000},nextAt:0,history:[]}}});
    const baseOffer=migrateSaveData({version:SAVE_VERSION-1,state:{ipo:{offer:{name:"노바헬스",ticker:"NVHLZ",price:1,qty:1,mine:0},nextAt:0,history:[]}}}).state.ipo.offer.ticker;
    state.ipo=migrated.state.ipo;
    document.querySelectorAll(".page").forEach(p=>p.classList.remove("on"));
    const el=document.getElementById("ipo"); if(el) el.classList.add("on");
    ipoPage();
    const html=(document.getElementById("ipo")||{}).innerHTML||"";
    state.ipo={offer:null,nextAt:0,history:[]};
    return {oldTick,freshName,freshTick:def27.ticker,gen1:ipoDefForCycle(IPO_POOL.indexOf(base)+IPO_POOL.length).ticker,
      tick:migrated.state.ipo.offer.ticker,name:migrated.state.ipo.offer.name,legacyName,
      oldName:migratedOld.state.ipo.offer.name,oldTick2:migratedOld.state.ipo.offer.ticker,baseTick:baseOffer,
      shown:html.includes(">"+def27.ticker+"<"),shownOld:html.includes(">"+oldTick+"<")};
  })()`);
  check('저장된 id가 없어도 이름으로 세대를 되살려 티커를 지금 규칙으로 맞춤',
    nameTickerRefresh.tick === nameTickerRefresh.freshTick && nameTickerRefresh.tick !== nameTickerRefresh.gen1 && nameTickerRefresh.name === nameTickerRefresh.freshName,
    `${nameTickerRefresh.oldTick} → ${nameTickerRefresh.tick} (1세대 ${nameTickerRefresh.gen1})`);
  check('id가 없고 이름이 옛 번호 형식이어도 이름·티커를 함께 정리',
    nameTickerRefresh.oldName === nameTickerRefresh.freshName && nameTickerRefresh.oldTick2 === nameTickerRefresh.freshTick,
    `${nameTickerRefresh.legacyName}(${nameTickerRefresh.oldTick}) → ${nameTickerRefresh.oldName}(${nameTickerRefresh.oldTick2})`);
  check('청약 화면에 이름으로 되살린 새 티커가 보임',
    nameTickerRefresh.shown === true && nameTickerRefresh.shownOld === false,
    `${nameTickerRefresh.freshTick} 표시 · 옛 ${nameTickerRefresh.oldTick} 없음=${!nameTickerRefresh.shownOld}`);
  check('이름으로 세대를 알 수 있는 1세대 청약도 기본 티커로 맞춤', nameTickerRefresh.baseTick === "NVHL", nameTickerRefresh.baseTick);

  // 규칙(수식어·명사 목록, 충돌 필터, 정렬)을 바꾸면 아래 고정값이 달라집니다. 그때는
  // SAVE_VERSION을 올리고 마이그레이션 단계를 추가한 뒤 이 표를 갱신하세요(README '공모주 이름·티커 규칙').
  const IPO_GOLDEN = [
    ["ipo_med_g1", "노바헬스 메디컬", "NVHLA"],
    ["ipo_med_g2", "노바헬스 바이오", "NVHLB"],
    ["ipo_med_g27", "노바헬스 글로벌 메디컬", "NVHLAA"],
    ["ipo_med_g701", "노바헬스 서한 바이오", "NVHLZY"],
    ["ipo_med_g702", "노바헬스 중앙 메디컬", "NVHLZZ"],
    ["ipo_med_g703", "노바헬스 프라임 유전자", "NVHLAAA"],
    ["ipo_game_g1", "픽셀게임즈 스튜디오", "PXGMA"],
    ["ipo_game_g2", "픽셀게임즈 인터랙티브", "PXGMB"],
    ["ipo_game_g27", "픽셀게임즈 영덕 리그", "PXGMAA"],
    ["ipo_game_g701", "픽셀게임즈 김포 리그", "PXGMZY"],
    ["ipo_game_g702", "픽셀게임즈 노던 아레나", "PXGMZZ"],
    ["ipo_game_g703", "픽셀게임즈 서던 퍼즐", "PXGMAAA"],
    ["ipo_food_g1", "한상푸드 키친", "HSFDA"],
    ["ipo_food_g2", "한상푸드 테이블", "HSFDB"],
    ["ipo_food_g27", "한상푸드 함안 소스", "HSFDAA"],
    ["ipo_food_g701", "한상푸드 유나이티드 한식", "HSFDZY"],
    ["ipo_food_g702", "한상푸드 태평양 다이닝", "HSFDZZ"],
    ["ipo_food_g703", "한상푸드 한빛 수산", "HSFDAAA"],
    ["ipo_robot_g1", "로봇테크 로보틱스", "RBTKA"],
    ["ipo_robot_g2", "로봇테크 모션", "RBTKB"],
    ["ipo_robot_g27", "로봇테크 임실 센서", "RBTKAA"],
    ["ipo_robot_g701", "로봇테크 새한 메카", "RBTKZY"],
    ["ipo_robot_g702", "로봇테크 동방 오토메이션", "RBTKZZ"],
    ["ipo_robot_g703", "로봇테크 서한 모션", "RBTKAAA"],
    ["ipo_energy_g1", "그린파워 솔라", "GRPWA"],
    ["ipo_energy_g2", "그린파워 에너지", "GRPWB"],
    ["ipo_energy_g27", "그린파워 화순 청정", "GRPWAA"],
    ["ipo_energy_g701", "그린파워 퍼스트 하이드로", "GRPWZY"],
    ["ipo_energy_g702", "그린파워 안산 리뉴", "GRPWZZ"],
    ["ipo_energy_g703", "그린파워 시흥 에코", "GRPWAAA"],
    ["ipo_fin_g1", "세움캐피탈 인베스트", "SWCPA"],
    ["ipo_fin_g2", "세움캐피탈 파트너스", "SWCPB"],
    ["ipo_fin_g27", "세움캐피탈 봉화 리스", "SWCPAA"],
    ["ipo_fin_g701", "세움캐피탈 로얄 크레딧", "SWCPZY"],
    ["ipo_fin_g702", "세움캐피탈 유나이티드 리츠", "SWCPZZ"],
    ["ipo_fin_g703", "세움캐피탈 태평양 트러스트", "SWCPAAA"],
    ["ipo_cloud_g1", "클라우드원 데이터", "CLDWA"],
    ["ipo_cloud_g2", "클라우드원 서버", "CLDWB"],
    ["ipo_cloud_g27", "클라우드원 산청 웍스", "CLDWAA"],
    ["ipo_cloud_g701", "클라우드원 모던 웍스", "CLDWZY"],
    ["ipo_cloud_g702", "클라우드원 클래식 링크", "CLDWZZ"],
    ["ipo_cloud_g703", "클라우드원 로얄 엣지", "CLDWAAA"]
  ];
  const golden = g.run(`(()=>{
    const gold=${JSON.stringify(IPO_GOLDEN)};
    const bad=[], seen=new Set();
    gold.forEach(([id,name,ticker])=>{ const d=ipoDefById(id);
      if(!d){ bad.push(id+'→없음'); return; }
      if(d.name!==name||d.ticker!==ticker) bad.push(id+'→'+d.name+'/'+d.ticker);
      seen.add(d.id);
    });
    return {total:gold.length,ids:seen.size,bad};
  })()`);
  check('고정값: 대표 세대의 이름·티커가 표와 똑같이 유지됨',
    golden.bad.length === 0 && golden.total === 42 && golden.ids === 42,
    golden.bad.slice(0, 3).join(', ') || `7종목 × 1·2·27·701·702·703세대 ${golden.total}개 고정값 일치`);

  // 이름으로 세대를 되살리는 조회가 이름 공간의 마지막 세대까지 정확히 돌아오는지 전수 확인합니다.
  const nameRoundTrip = g.run(`(()=>{
    const out={total:0,badName:0,badTick:0,badId:0,missing:0,spaces:{},sample:[]};
    IPO_POOL.forEach(base=>{
      const idx=IPO_POOL.indexOf(base);
      const space=ipoSeriesSpace(base);
      out.spaces[base.ticker]=space;
      for(let k=0;k<space;k++){
        const def=ipoDefForCycle(idx+(k+1)*IPO_POOL.length);
        const back=ipoDefByName(def.name);
        out.total++;
        if(!back){ out.missing++; if(out.sample.length<3) out.sample.push(def.name+'→없음'); continue; }
        if(back.name!==def.name){ out.badName++; if(out.sample.length<3) out.sample.push(def.name+'→'+back.name); }
        if(back.ticker!==def.ticker){ out.badTick++; if(out.sample.length<3) out.sample.push(def.ticker+'→'+back.ticker); }
        if(back.id!==def.id){ out.badId++; if(out.sample.length<3) out.sample.push(def.id+'→'+back.id); }
      }
    });
    const base=IPO_POOL[0], idx=IPO_POOL.indexOf(base), space=ipoSeriesSpace(base);
    const gen1=ipoDefForCycle(idx+IPO_POOL.length);
    const wrapped=ipoDefForCycle(idx+(space+1)*IPO_POOL.length);
    const backWrapped=ipoDefByName(wrapped.name);
    return Object.assign(out,{space,gen1:gen1.ticker,gen1Id:gen1.id,wrapped:wrapped.ticker,wrappedName:wrapped.name,
      back:backWrapped&&backWrapped.ticker,backId:backWrapped&&backWrapped.id,nameSame:wrapped.name===gen1.name});
  })()`);
  const spaceTotal = Object.keys(nameRoundTrip.spaces).reduce((a,k)=>a+nameRoundTrip.spaces[k],0);
  check('전수 점검: 이름으로 세대를 되살리는 조회가 모든 세대에서 같은 id·이름·티커로 돌아옴',
    nameRoundTrip.total === spaceTotal && spaceTotal >= 36000 && nameRoundTrip.missing === 0 && nameRoundTrip.badName === 0 && nameRoundTrip.badTick === 0 && nameRoundTrip.badId === 0,
    `7종목 ${nameRoundTrip.total}세대 · 없음 ${nameRoundTrip.missing} · 이름 ${nameRoundTrip.badName} · 티커 ${nameRoundTrip.badTick} · id ${nameRoundTrip.badId}${nameRoundTrip.sample.length?' · '+nameRoundTrip.sample.join(', '):''}`);
  check('전수 점검: 이름 공간을 넘긴 세대는 첫 세대의 티커를 돌려줌(이름은 공간마다 반복)',
    nameRoundTrip.nameSame === true && nameRoundTrip.back === nameRoundTrip.gen1 && nameRoundTrip.backId === nameRoundTrip.gen1Id && nameRoundTrip.wrapped !== nameRoundTrip.gen1,
    `공간 ${nameRoundTrip.space} · ${nameRoundTrip.wrappedName} ${nameRoundTrip.wrapped} → 조회 ${nameRoundTrip.back} (1세대 ${nameRoundTrip.gen1})`);

  // 기본 이름끼리 접두사 관계가 생기면 이름 조회가 섞입니다. 지금 없다는 것과,
  // 생기더라도 가장 긴 기본 이름을 고른다는 것을 함께 확인합니다.
  const basePrefix = g.run(`(()=>{
    const bad=[];
    IPO_POOL.forEach(a=>IPO_POOL.forEach(b=>{
      if(a.id!==b.id&&(b.name===a.name||b.name.startsWith(a.name+" "))) bad.push(a.name+'→'+b.name);
    }));
    return {count:IPO_POOL.length,bad};
  })()`);
  check('기본 종목 이름끼리 접두사 관계가 없음',
    basePrefix.bad.length === 0,
    basePrefix.bad.slice(0, 3).join(', ') || `${basePrefix.count}종목 모두 서로의 접두사가 아님`);

  const longestBase = g.run(`(()=>{
    const normal=ipoDefByName("노바헬스 메디컬");
    const probe=Object.assign({},IPO_POOL.find(b=>b.id==="ipo_med"),{id:"ipo_probe",name:"노바헬스 메디컬",ticker:"PRBX"});
    IPO_POOL.push(probe);
    let hit=null;
    try{ const d=ipoDefByName("노바헬스 메디컬"); hit=d&&d.id; }
    finally{ IPO_POOL.pop(); }
    const after=ipoDefByName("노바헬스 메디컬");
    return {normal:normal&&normal.id,hit,after:after&&after.id};
  })()`);
  check('기본 이름이 겹치면 가장 긴 기본 이름을 먼저 씀',
    longestBase.normal === "ipo_med_g1" && longestBase.hit === "ipo_probe" && longestBase.after === "ipo_med_g1",
    `겹치기 전 ${longestBase.normal} · 겹친 뒤 ${longestBase.hit} · 되돌린 뒤 ${longestBase.after}`);

  const tickerSweep = g.run(`(()=>{
    const dup=[],digit=[],prefixBad=[],marketClash=[];
    const seen=new Map(); let total=0,maxLen=0;
    const marketTickers=new Set(stocks.map(s=>s.ticker).filter(Boolean));
    IPO_POOL.forEach(base=>{
      for(let gen=1; gen<=2000; gen++){
        const d=ipoDefForCycle(IPO_POOL.indexOf(base)+gen*IPO_POOL.length);
        total++; maxLen=Math.max(maxLen,d.ticker.length);
        if(seen.has(d.ticker)) dup.push(d.ticker+'('+seen.get(d.ticker)+'/'+d.id+')'); else seen.set(d.ticker,d.id);
        if(/\\d$/.test(d.ticker)) digit.push(d.ticker);
        if(!String(d.ticker).startsWith(base.ticker)) prefixBad.push(d.ticker);
        if(marketTickers.has(d.ticker)) marketClash.push(d.ticker);
      }
    });
    const at=gen=>ipoDefForCycle(IPO_POOL.indexOf(IPO_POOL[0])+gen*IPO_POOL.length).ticker;
    return {total,unique:seen.size,dup:dup.slice(0,3),dupCount:dup.length,digit:digit.slice(0,3),prefixBad:prefixBad.slice(0,3),
      maxLen,marketClash:marketClash.slice(0,3),at25:at(25),at26:at(26),at27:at(27),at28:at(28),at701:at(701),at702:at(702),at703:at(703),at2000:at(2000)};
  })()`);
  check('전수 점검: 7종목 × 2,000세대 티커가 모두 서로 다름',
    tickerSweep.dupCount === 0 && tickerSweep.unique === tickerSweep.total,
    `티커 ${tickerSweep.total}개 · 중복 ${tickerSweep.dupCount}건 · ${tickerSweep.dup.join(',') || '중복 없음'}`);
  check('전수 점검: 티커가 기본 티커로 시작하고 숫자로 끝나지 않음',
    tickerSweep.prefixBad.length === 0 && tickerSweep.digit.length === 0 && tickerSweep.maxLen <= 7,
    `최대 ${tickerSweep.maxLen}자 · ${tickerSweep.prefixBad.concat(tickerSweep.digit).slice(0,3).join(',') || '규칙 유지'}`);
  check('전수 점검: 일반 종목 티커와 겹치는 공모주 티커 없음', tickerSweep.marketClash.length === 0, tickerSweep.marketClash.join(',') || '겹침 없음');
  check('26세대 경계(25~28세대)·3글자 꼬리말 경계(701~703세대)에서 티커가 반복되지 않음',
    new Set([tickerSweep.at25,tickerSweep.at26,tickerSweep.at27,tickerSweep.at28,tickerSweep.at701,tickerSweep.at702,tickerSweep.at703]).size === 7,
    `${tickerSweep.at25} / ${tickerSweep.at26} / ${tickerSweep.at27} / ${tickerSweep.at28} · ${tickerSweep.at701} / ${tickerSweep.at702} / ${tickerSweep.at703} / ${tickerSweep.at2000}`);

  const heldGenerations = g.run(`(()=>{
    const base=IPO_POOL[0];
    const d1=ipoDefForCycle(IPO_POOL.indexOf(base)+1*IPO_POOL.length);
    const d27=ipoDefForCycle(IPO_POOL.indexOf(base)+27*IPO_POOL.length);
    const s1=ensureListedStock(d1,1000); s1.own=100;
    const s27=ensureListedStock(d27,1000); s27.own=100;
    const ipoStocks=stocks.filter(s=>s.ipo);
    const ticks=ipoStocks.map(s=>s.ticker);
    const out={d1:d1.ticker,d27:d27.ticker,n1:d1.name,n27:d27.name,ticks,total:ticks.length,unique:new Set(ticks).size};
    stocks=stocks.filter(s=>!s.ipo); state.listedIds=[];
    return out;
  })()`);
  check('보유 중인 1세대와 27세대가 목록에 같이 남아도 티커가 겹치지 않음',
    heldGenerations.d1 !== heldGenerations.d27 && heldGenerations.total === 2 && heldGenerations.unique === heldGenerations.total,
    `${heldGenerations.n1}(${heldGenerations.d1}) / ${heldGenerations.n27}(${heldGenerations.d27})`);

  const staleAreas = g.run(`(()=>{
    const base=IPO_POOL.find(b=>b.id==="ipo_fin");
    const gen=1150, id="ipo_fin_g"+gen, old=base.name+" "+(gen+1)+"호", oldTick=base.ticker+(gen+1);
    const freshDef=ipoDefForCycle(IPO_POOL.indexOf(base)+gen*IPO_POOL.length);
    const fresh=freshDef.name, freshTick=freshDef.ticker;
    const migrated=migrateSaveData({version:SAVE_VERSION-1,
      stocks:[{id,ipo:true,price:21600}],
      state:{
      journal:[{at:1,side:"buy",name:old,qty:1,valueKRW:1,fee:0,profit:0}],
      logs:["📈 신규 상장: "+old+"("+oldTick+") 공모가 21,600원", "버스 3호선 탑승", "S&P500 지수 상승"],
      news:["[📈 신규 상장] "+old+"("+oldTick+") 상장 · 공모가 21,600원"],
      alerts:[{title:"📢 공모주 청약 시작",text:old+"("+oldTick+") · 공모가 21,600원 · 19분 58초 남음"}]
    }});
    const s=migrated.stocks.find(x=>x.id===id);
    return {fresh,freshTick,old,oldTick,stockKeys:Object.keys(s).sort().join(","),journal:migrated.state.journal[0].name,logs:migrated.state.logs,news:migrated.state.news[0],alert:migrated.state.alerts[0].text};
  })()`);
  check('저장 파일의 stocks에는 이름·티커가 없어 마이그레이션이 건드리지 않음', staleAreas.stockKeys === 'id,ipo,price', staleAreas.stockKeys);
  check('일지·뉴스·앰림·로그의 옛 번호 이름을 새 이름으로 정리',
    staleAreas.journal === staleAreas.fresh && staleAreas.news.includes(staleAreas.fresh) && staleAreas.alert.includes(staleAreas.fresh) && staleAreas.logs[0].includes(staleAreas.fresh) && [staleAreas.journal, staleAreas.news, staleAreas.alert, staleAreas.logs[0]].every(x => !x.includes(staleAreas.old)),
    `${staleAreas.old} → ${staleAreas.fresh}`);
  check('띄어 쓴 일반 문구(3호선·S&P500)는 그대로 둠', staleAreas.logs[1] === '버스 3호선 탑승' && staleAreas.logs[2] === 'S&P500 지수 상승', `${staleAreas.logs[1]} / ${staleAreas.logs[2]}`);
  check('뉴스·앰림·로그 문구 안의 옛 번호 티커도 새 티커로 정리',
    staleAreas.news.includes(staleAreas.freshTick) && staleAreas.alert.includes(staleAreas.freshTick) && staleAreas.logs[0].includes(staleAreas.freshTick) && [staleAreas.news, staleAreas.alert, staleAreas.logs[0]].every(x => !x.includes(staleAreas.oldTick)),
    `${staleAreas.oldTick} → ${staleAreas.freshTick}`);
  check('청약 화면에 옛 번호 이름 대신 새 이름이 보임', legacyLoad.shown, legacyLoad.shown ? `${legacyLoad.fresh} 표시` : '옛 이름이 남아 있음');

  const onceOnly = g.run(`(()=>{
    const base=IPO_POOL.find(b=>b.id==="ipo_fin");
    const old=base.name+" 1151호", oldTick=base.ticker+"1151";
    const before="📈 신규 상장: "+old+"("+oldTick+") 공모가 21,600원";
    const upgraded=migrateSaveData({version:SAVE_VERSION-1,state:{logs:[before],news:[before],alerts:[{title:"📢 공모주 청약 시작",text:before}],ipo:{offer:null,nextAt:0,history:[]}}});
    const clean=upgraded.state.logs[0];
    const stamped=migrateSaveData({version:SAVE_VERSION,state:{logs:[before],news:[],alerts:[]}});
    return {version:upgraded.version,before,clean,changed:clean!==before,alreadyStamped:stamped.state.logs[0],news:upgraded.state.news[0],alert:upgraded.state.alerts[0].text,oldTick};
  })()`);
  check('옛 이름·티커 정리는 저장 마이그레이션에서 한 번만 돌고, 이후 불러오기에서는 다시 훑지 않음',
    onceOnly.version === 5 && onceOnly.changed && !onceOnly.clean.includes('1151호') && !onceOnly.clean.includes(onceOnly.oldTick) && onceOnly.news === onceOnly.clean && onceOnly.alert === onceOnly.clean && onceOnly.alreadyStamped === onceOnly.before,
    `v${onceOnly.version} · ${onceOnly.clean} · 이후 불러오기 그대로=${onceOnly.alreadyStamped === onceOnly.before}`);

  const left = g.run(`(()=>{ const d=0; const at=(h,m)=>{ setDayClock(dayStartMs(d)+h*3600*1000+m*60*1000); return ipoWindowSecondsLeft(); }; return {a:at(10,5), b:at(10,25), c:at(10,59)}; })()`);
  check('다음 공모주까지 남은 시간 계산', left.a === 55 * 60 && left.b === 35 * 60 && left.c === 60, `${left.a}/${left.b}/${left.c}`);

  const ui = g.run(`(()=>{
    setDayClock(dayStartMs(0)+10*3600*1000+25*60*1000);
    state.ipo={offer:null,nextAt:0,history:[]};
    ipoPage();
    const empty=document.getElementById('ipo').innerHTML;
    setDayClock(dayStartMs(0)+11*3600*1000+5*60*1000); tickIPO(); ipoPage();
    const withOffer=document.getElementById('ipo').innerHTML;
    return {emptyNext: empty.includes('다음 공모주까지') && empty.includes('id="ipoNext"'), emptyBody: (empty.match(/다음 공모주까지[\s\S]{0,90}/)||[''])[0], offer: withOffer.includes('청약하기')};
  })()`);
  check('공모주 없는 시간대에 다음 공모주까지 남은 시간 표시', ui.emptyNext === true, ui.emptyBody.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 48));
  check('공모주가 열리면 청약 화면으로 표시', ui.offer === true);
}

console.log(`\n${pass}/${pass + fail} 통과`);
process.exit(fail ? 1 : 0);
