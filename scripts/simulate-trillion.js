#!/usr/bin/env node
'use strict';
/**
 * 0원 → 1조원 실제 게임 루프 측정.
 *
 * - index.html의 gameLoop()를 5배속으로 실제 호출합니다(1회 = 실제 1초 = 게임 5초).
 * - 실제 시간 Date도 1초씩 흐르게 해 노동 쿨다운·컨디션 회복·날짜 경계를 게임과 같게 맞춥니다.
 * - 초반에는 실제 노동 미니게임을 성공 처리해 종잣돈을 만들고, 이후에는
 *   실제 시세·수수료·세금·공매도 증거금·강제청산·자산관리 수수료를 그대로 쓴 고위험 롱숏을 합니다.
 *
 * 실행: node scripts/simulate-trillion.js [최대실제시간=24] [간격초=60] [룩백초=60]
 */
const { createGame } = require('../tests/harness');

const MAX_HOURS = Math.max(0.1, Math.min(72, +(process.argv[2] || 24)));
const INTERVAL = Math.max(5, Math.min(1800, Math.floor(+(process.argv[3] || 60))));
const LOOKBACK = Math.max(INTERVAL, Math.min(1800, Math.floor(+(process.argv[4] || 60))));
const MODE = ['pair', 'long', 'short'].includes(process.argv[5]) ? process.argv[5] : 'pair';
const SIGNAL = process.argv[6] === 'momentum' ? 'momentum' : 'contra';
const TARGET = 1e12;
const SPEED = 5;
const JSON_OUT = process.env.TRILLION_JSON === "1";
const LABOR_TARGET = 1_000_000;
const START_MS = Date.UTC(2025, 11, 31, 15, 0, 30); // 2026-01-01 00:00:30 KST

let nowMs = START_MS;
class SimDate extends Date {
  constructor(...args) { if (args.length === 0) super(nowMs); else super(...args); }
  static now() { return nowMs; }
}

const g = createGame({ Date: SimDate });
g.run(`
  setDayClock(null); // 실제 날짜 경계가 흐르게 합니다.
  state.speed=${SPEED}; state.paused=false;
  state.auto.enabled=false;
  state.settings.confirmTrades=false;
  state.marketOpen=true;
  state.goals=Object.fromEntries(MILESTONES.map(m=>[m.id,true]));
  state.special=Object.fromEntries(SPECIAL_MISSIONS.map(m=>[m.id,true]));
  state.achievements=Object.fromEntries(ACHIEVEMENTS.map(a=>[a.id,true]));
  state.rewardedGrade=gradeIndex(currentGrade());
  // 화면·저장은 게임 규칙에 영향을 주지 않으므로 측정에서만 생략합니다.
  renderMarketBar=()=>{}; update=()=>{}; publishBreakingNews=()=>{}; saveGame=()=>{};
  addLog=()=>{}; notify=()=>{}; updateFX=()=>{};
  1;
`);

// ── 노동: 실제 쿨다운과 컨디션을 지키며 가장 높은 일자리를 성공 처리 ──
function workIfPossible() {
  if (g.run('totalAssetsKRW()') >= LABOR_TARGET) return false;
  const r = g.run(`(()=>{
    const l=ensureLabor();
    const jobs=LABOR_JOBS.filter(j=>laborCareerLevel()>=j.req);
    const job=jobs[jobs.length-1];
    if(!job) return {worked:false};
    const remain=laborRemaining(job);
    if(remain>0) return {worked:false,wait:remain};
    if(l.stamina<20 && Date.now()>=(+l.restAt||0)+30000){ restLabor(); }
    laborSession={job,round:0,results:[{grade:'perfect'},{grade:'perfect'},{grade:'perfect'}],paid:false,accepting:true};
    laborFinishShift();
    return {worked:true,pay:state.cash,shifts:l.shifts};
  })()`);
  return !!r.worked;
}

function closeAll() {
  return g.run(`(()=>{
    let sold=0;
    stocks.forEach(s=>{ const q=accountQty(s,state.tax.mode); if(q>0&&marketSellShares(s,q,state.tax.mode)) sold++; });
    // 리밸런싱 때는 반드시 전량 청산합니다. 현금이 부족해 일반 환매가 거부되면
    // 강제 청산 경로로 부족분을 대출로 넘겨, 열린 포지션이 다음 전략과 섞이지 않게 합니다.
    ensureShorts().slice().forEach(p=>coverShort(p.id,p.qty,true));
    return {sold,shorts:ensureShorts().length,cash:state.cash};
  })()`);
}

function choosePair() {
  return g.run(`(()=>{
    const list=stocks.filter(s=>!isIndexFund(s)&&s.group==='domestic'&&Array.isArray(s.hist)&&s.hist.length>10);
    if(list.length<2) return null;
    const rows=list.map(s=>{const at=Math.max(0,s.hist.length-1-${LOOKBACK});return {id:s.id,name:s.name,ret:s.price/s.hist[at]-1,price:s.price};});
    rows.sort((a,b)=>a.ret-b.ret);
    return ${SIGNAL === 'momentum'
      ? "{long:rows[rows.length-1],short:rows[0]}"
      : "{long:rows[0],short:rows[rows.length-1]}"};
  })()`);
}

function enterPair(pair) {
  return g.run(`(()=>{
    if(!state.marketOpen) return {skipped:'closed'};
    const long=stock('${pair.long.id}'), short=stock('${pair.short.id}');
    if(!long||!short) return {skipped:'missing'};
    let q=0;
    if('${MODE}'!=='long'){
      // 숏을 먼저 열어 대금을 확보한 뒤, 그 현금으로 롱을 삽니다. 둘 다 실제 주문 경로입니다.
      const avail=availableShortMarginKRW();
      q=Math.floor(avail/(short.price*0.3));
      if(q<=0) return {skipped:'margin'};
      shortStock(short.id,q);
    }
    let qty=0;
    if('${MODE}'!=='short'){
      const cash=Math.max(0,state.cash);
      qty=Math.floor(cash/(long.price*(1+stockFeeRate())));
      if(qty>0) marketBuyShares(long,qty,state.tax.mode);
    }
    return {long:long.name,longRet:${pair.long.ret},short:short.name,shortRet:${pair.short.ret},qty,shortQty:q,cash:state.cash};
  })()`);
}

// 총노출 = (롱 평가액 + 공매도 명목가) / 순자산.
// 전략의 구조적 레버리지를 비교하는 값이라 차입·강제청산이 섞이기 전 첫 진입에서 한 번만 잡습니다.
// (이후에는 증거금 대출로 배수가 수십 배까지 튀어 전략 비교가 무의미해집니다.)
function measureExposure() {
  return g.run(`(()=>{
    const equity=Math.max(1,totalAssetsKRW());
    const long=stockValueKRW();
    const short=ensureShorts().reduce((a,p)=>{
      const s=stock(p.stockId)||stock(p.id);
      return a+(s?s.price*p.qty*(isForeignStock(s)?fx.usd:1):0);
    },0);
    return {long,short,ratio:(long+short)/equity};
  })()`);
}

let total = 0;
let last = 0;
let peak = 0;
let maxDrawdown = 0;
let maxUnderwater = 0;   // 고점 아래에 머문 최장 시간(초)
let underwaterSince = 0;
let exposure = { ratio: 0, long: 0, short: 0 };
let trades = 0;
let laborMinutes = 0;
let reachedAt = null;

// 순자산을 갱신하며 고점 대비 최대 낙폭과 수중 기간(고점 미회복 시간)을 함께 기록합니다.
function trackTotal(at) {
  total = g.run('totalAssetsKRW()');
  if (total >= peak) {
    if (underwaterSince) { maxUnderwater = Math.max(maxUnderwater, at - underwaterSince); underwaterSince = 0; }
    peak = total;
  } else if (!underwaterSince) {
    underwaterSince = at;
  }
  if (peak > 0) maxDrawdown = Math.max(maxDrawdown, (peak - total) / peak);
  return total;
}
const started = Date.now();
const maxLoops = Math.round(MAX_HOURS * 3600);

for (let i = 1; i <= maxLoops; i++) {
  nowMs += 1000;
  g.run('gameLoop(); 1');

  // 초반 종잣돈: 100만원에 닿을 때까지만 노동합니다.
  if (total < LABOR_TARGET && i % 1 === 0) workIfPossible();

  // 목표 돌파는 1초 단위로 확인합니다(포지션 평가액 포함).
  if (i % 5 === 0) {
    if (trackTotal(i) >= TARGET) { reachedAt = i; break; }
  }

  if (i % INTERVAL === 0 && g.run('state.marketOpen')) {
    closeAll();
    const pair = choosePair();
    if (pair) {
      const result = enterPair(pair);
      if (!result.skipped) {
        trades++;
        if (!exposure.ratio) exposure = measureExposure();
      }
    }
    trackTotal(i);
  }

  if (i % 600 === 0) {
    trackTotal(i);
    const mins = i / 60;
    if (mins - last >= 10 || total >= TARGET) {
      console.log(`${String(Math.floor(mins/60)).padStart(2,'0')}:${String(Math.floor(mins%60)).padStart(2,'0')}  순자산 ${fmt(total)}  거래 ${trades}  고점 ${fmt(peak)}`);
      last = mins;
    }
  }
}

// 목표에 닿지 않은 비교 전략은 마지막에 전량 청산해 미청산 공매도 부채가
// 최종 순자산에 섞이지 않게 합니다. 목표 도달 시점의 평가액은 그대로 보존합니다.
if (!reachedAt) {
  closeAll();
  trackTotal(maxLoops);
}
if (underwaterSince) maxUnderwater = Math.max(maxUnderwater, (reachedAt || maxLoops) - underwaterSince);

// 실행 중 실제로 나간 비용. 수수료는 매수·매도·공매도·환매 모두 기록됩니다.
const costs = g.run(`({
  fees:+(state.feesTotal||0),
  tradeTax:+(state.tradeTaxPaid||0),
  wealthFee:+(state.wealthFeePaid||0),
  loanInterest:+(state.loanInterestPaid||0),
  borrow:+(state.shortBorrowPaid||0),
  impact:+(state.impactPaid||0)
})`);
costs.total = costs.fees + costs.tradeTax + costs.wealthFee + costs.loanInterest + costs.borrow + costs.impact;

const end = g.run(`({total:totalAssetsKRW(),cash:state.cash,stock:stockValueKRW(),shorts:ensureShorts().length,shortPnl:shortValueKRW(),loan:state.loan||0,labor:state.labor.shifts,grade:currentGrade(),bankruptcies:state.bankruptcies||0})`);
function fmtTime(sec) {
  const s = Math.max(0, Math.round(+sec || 0));
  return `${Math.floor(s / 3600)}시간 ${Math.floor(s % 3600 / 60)}분`;
}
function fmt(n) {
  n = Math.round(+n || 0);
  if (Math.abs(n) >= 1e12) return (n/1e12).toFixed(3) + '조';
  if (Math.abs(n) >= 1e8) return (n/1e8).toFixed(1) + '억';
  if (Math.abs(n) >= 1e4) return Math.round(n/1e4).toLocaleString('ko-KR') + '만';
  return n.toLocaleString('ko-KR');
}
console.log('---');
console.log(`설정: 최대 ${MAX_HOURS}시간 · ${SPEED}배속 · ${INTERVAL}초 간격 · ${LOOKBACK}초 룩백 · ${MODE}/${SIGNAL} · 목표 ${fmt(TARGET)}`);
console.log(`노동 ${end.labor}회 · 롱숏 진입 ${trades}회 · 대출 ${fmt(end.loan)} · 등급 ${end.grade}${end.bankruptcies ? ` · 파산 ${end.bankruptcies}회` : ''}`);
console.log(`최종 순자산 ${fmt(end.total)} (현금 ${fmt(end.cash)} · 주식 ${fmt(end.stock)} · 공매도 평가 ${fmt(end.shortPnl)})`);
console.log(`첫 진입 총노출 ${exposure.ratio.toFixed(2)}배 (롱 ${fmt(exposure.long)} · 숏 ${fmt(exposure.short)}) · 최대 낙폭 ${maxDrawdown >= 1 ? '100%+' : (maxDrawdown * 100).toFixed(1) + '%'} · 최장 수중 ${fmtTime(maxUnderwater)}`);
console.log(`비용: 수수료 ${fmt(costs.fees)} · 거래세 ${fmt(costs.tradeTax)} · 관리수수료 ${fmt(costs.wealthFee)} · 대출이자 ${fmt(costs.loanInterest)} · 대차료 ${fmt(costs.borrow)} · 시장충격 ${fmt(costs.impact)} · 합계 ${fmt(costs.total)} (최종의 ${(costs.total / Math.max(1, Math.abs(end.total)) * 100).toFixed(1)}%)`);
if (reachedAt) {
  const sec = reachedAt;
  console.log(`도달: 실제 ${Math.floor(sec/3600)}시간 ${Math.floor(sec%3600/60)}분 ${sec%60}초 (${(sec/3600).toFixed(2)}시간)`);
} else {
  console.log('도달 실패');
}
if (JSON_OUT) {
  console.log('TRILLION_JSON ' + JSON.stringify({
    scenario: { maxHours: MAX_HOURS, interval: INTERVAL, lookback: LOOKBACK, mode: MODE, signal: SIGNAL, speed: SPEED, target: TARGET },
    reached: !!reachedAt, seconds: reachedAt, peak, trades, maxDrawdown, maxUnderwater, exposure, costs, end
  }));
}
