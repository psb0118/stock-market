#!/usr/bin/env node
/**
 * 부동산·기업·인수 밸런스 회귀 테스트
 *  - 상가 기대 임대수익·공실 위험·회수 기간
 *  - 부동산 개발 5단계의 비용/가치 차익
 *  - 인수 기업의 30% 배당 현금흐름·통합 시너지·유지비
 *  - 실제 acquireRival 트랜잭션(현금·가치·장부가·업적 보상 분리)
 *  - 오프라인 인수 기업 정산
 *  - 5배속·1배속·오프라인 자동 수익 정책
 * 실행: node tests/balance-economy.test.js
 */
'use strict';

const { createGame } = require('./harness');

let pass = 0, fail = 0;
function check(name, ok, detail) {
  if (ok) { pass++; console.log(`PASS ${name}${detail !== undefined ? `  [${detail}]` : ''}`); }
  else { fail++; console.log(`FAIL ${name}${detail !== undefined ? `  [${detail}]` : ''}`); }
}

const g = createGame();
const ALL_ACHIEVEMENTS = 'state.achievements=Object.fromEntries(ACHIEVEMENTS.map(a=>[a.id,true]));';
const ALL_SPECIAL = 'state.special=Object.fromEntries(SPECIAL_MISSIONS.map(m=>[m.id,true]));';

// ── 상가 기대 임대수익·공실 위험 ─────────────────────────────
{
  const shop = g.run(`(()=>{
    const e=ESTATES.find(x=>x.id==='shop');
    const rent=e.rent*estateVacancyMultiplier(e,true);
    const net=rent-e.upkeep;
    return {rent,net,paybackHours:60/net/3600};
  })()`);
  check('상가 기대 순임대수익률이 0.06~0.07%/60초', shop.net > 0.0006 && shop.net < 0.0007, (shop.net * 100).toFixed(4) + '%');
  check('상가 기대 회수 기간이 25~27시간', shop.paybackHours > 25 && shop.paybackHours < 27, shop.paybackHours.toFixed(2) + '시간');

  const tick = g.run(`(()=>{
    clearGame(true);
    state.cash=0; state.loan=0; state.estateDev={};
    state.estate={shop:{qty:1,avgBuy:ESTATES.find(x=>x.id==='shop').price}};
    state.altPrices={shop:ESTATES.find(x=>x.id==='shop').price};
    state.company=null; state.marketSeconds=60;
    ${ALL_SPECIAL}
    state.rewardedGrade=gradeIndex(currentGrade());
    state.autoIncome={mode:'auto',pending:0,detail:{},skipped:0};
    const e=ESTATES.find(x=>x.id==='shop');
    const realEstatePrice=estatePrice, realVacancy=estateVacancyMultiplier;
    estatePrice=()=>e.price; estateVacancyMultiplier=()=>1;
    try{ tickAlt(); }
    finally{ estatePrice=realEstatePrice; estateVacancyMultiplier=realVacancy; }
    return {cash:state.cash,expected:Math.round(e.price*(e.rent-e.upkeep))};
  })()`);
  check('상가 임대료·유지비 실제 정산이 순수익과 일치', Math.abs(tick.cash - tick.expected) < 1, `${Math.round(tick.cash)} / ${tick.expected}`);

  const vacancies = g.run(`(()=>{
    const e=ESTATES.find(x=>x.id==='shop'); let hits=0,sum=0;
    for(let t=0;t<1000;t++){ state.marketSeconds=t; const m=estateVacancyMultiplier(e); if(m<1) hits++; sum+=m; }
    return {hits,avg:sum/1000,rate:SHOP_VACANCY_RATE,mult:SHOP_VACANCY_MULT};
  })()`);
  check('상가 공실이 5% 안팎으로 발생하고 월세가 절반', vacancies.hits > 25 && vacancies.hits < 75 && Math.abs(vacancies.avg - .975) < .02, JSON.stringify(vacancies));

  const ui = g.run(`(()=>{
    clearGame(true); state.cash=0; state.estate={}; realestatePage();
    return document.getElementById('realestate').innerHTML;
  })()`);
  check('부동산 화면에 상가 기대 회수 기간·공실 위험 표시',
    ui.includes('회수 기간') && ui.includes('26.1시간') && ui.includes('공실 위험') && ui.includes('5% · 월세 50%'),
    ui.includes('26.1시간'));
}

// ── 부동산 개발 ROI ─────────────────────────────────────────
{
  const dev = g.run(`(()=>{
    clearGame(true);
    state.cash=2000000000; state.loan=0; state.settings.confirmTrades=false;
    const e=ESTATES.find(x=>x.id==='shop');
    state.altPrices={shop:e.price}; state.estateDev={}; state.estate={shop:{qty:1,avgBuy:e.price}};
    ${ALL_ACHIEVEMENTS}
    state.rewardedGrade=99;
    const beforeCash=state.cash, beforeValue=estatePrice('shop');
    for(let i=0;i<5;i++) developEstate('shop');
    return {lv:estateDevLevel('shop'),cost:beforeCash-state.cash,gain:estatePrice('shop')-beforeValue,price:estatePrice('shop')};
  })()`);
  check('부동산 개발 5단계 비용이 가치 상승보다 큼', dev.lv === 5 && dev.cost > dev.gain && dev.cost > 0, JSON.stringify(dev));
  check('개발 후 가치가 기준가의 160%', dev.price === 288000000, dev.price);
  const rent = g.run(`(()=>{
    const e=ESTATES.find(x=>x.id==='shop'), price=e.price;
    state.estateDev={}; const base=estateRentIncome(e,1,price,1,true);
    state.estateDev={shop:5}; const dev=estateRentIncome(e,1,price,1,true);
    return {base,dev,ratio:dev/base};
  })()`);
  check('부동산 개발 5단계가 월세를 25% 올림', Math.abs(rent.ratio - 1.25) < 1e-9, `${rent.base}→${rent.dev}`);
}

// ── 인수 기업의 30% 배당·통합 시너지 ─────────────────────────
{
  const margins = g.run(`RIVALS.map(r=>{const profit=Math.round(r.profit*(1+RIVAL_SYNERGY));return {id:r.id,profit,upkeep:r.upkeep,net30:profit*.3-r.upkeep};})`);
  check('모든 경쟁사가 통합 시너지 후 기본 배당 30%로 유지비를 덮음',
    margins.every(r => r.net30 > 0),
    margins.map(r => `${r.id}:${r.net30}`).join(' '));

  const tick = g.run(`(()=>{
    clearGame(true);
    state.cash=0; state.loan=0; state.estate={}; state.altPrices={};
    const base=COMPANY_LEVELS[0];
    const totalProfit=base.profit+RIVALS.reduce((a,r)=>a+Math.round(r.profit*(1+RIVAL_SYNERGY)),0);
    const totalUpkeep=RIVALS.reduce((a,r)=>a+r.upkeep,0);
    const totalRevenue=base.revenue+RIVALS.reduce((a,r)=>a+r.rev,0);
    const book=base.val+RIVALS.reduce((a,r)=>a+r.boost,0);
    state.company={name:'인수통합',level:1,valuation:book,book,revenue:totalRevenue,profit:totalProfit,payout:.3,upkeep:totalUpkeep,risk:0,listed:null,acquired:Object.fromEntries(RIVALS.map(r=>[r.id,true]))};
    state.marketSeconds=30;
    ${ALL_SPECIAL}
    state.rewardedGrade=gradeIndex(currentGrade());
    state.economy.cycleLeft=99;
    state.autoIncome={mode:'auto',pending:0,detail:{},skipped:0};
    tickAlt();
    return {cash:state.cash,profit:totalProfit,upkeep:totalUpkeep,expected:Math.round(totalProfit*.3)-totalUpkeep};
  })()`);
  check('모든 경쟁사 인수 후에도 30% 배당이 30초 현금흐름 흑자',
    tick.expected > 0 && Math.abs(tick.cash - tick.expected) < 1,
    `${Math.round(tick.cash)} / ${tick.expected} (이익 ${tick.profit}, 유지비 ${tick.upkeep})`);
}

// ── 실제 acquireRival 트랜잭션 ───────────────────────────────
{
  const acq = g.run(`(()=>{
    clearGame(true);
    state.cash=2000000000; state.loan=0; state.settings.confirmTrades=false;
    ${ALL_ACHIEVEMENTS}
    state.rewardedGrade=99;
    state.company={name:'테스트',level:1,valuation:50000000,book:50000000,revenue:2000000,profit:600000,payout:.3,upkeep:0,risk:0,listed:null,acquired:{}};
    const before=state.cash;
    acquireRival('r1');
    const c=state.company;
    return {cashDelta:state.cash-before,valuation:c.valuation,book:c.book,profit:c.profit,upkeep:c.upkeep,payout:c.payout,acquired:c.acquired,ui:companyPage(),html:document.getElementById('company').innerHTML};
  })()`);
  check('r1 인수 비용·가치·장부가 반영', acq.cashDelta === -165000000 && acq.valuation === 200000000 && acq.book === 200000000, JSON.stringify({cash: acq.cashDelta, val: acq.valuation, book: acq.book}));
  check('r1 통합 시너지·유지비 반영', acq.profit === 2850000 && acq.upkeep === 45000 && acq.payout === .3, `${acq.profit}/${acq.upkeep}`);
  check('r1 인수 후 30% 배당 순현금 흑자', Math.round(acq.profit * acq.payout) - acq.upkeep > 0, Math.round(acq.profit * acq.payout) - acq.upkeep);
  check('인수 화면에 프리미엄·통합 시너지 표시', acq.html.includes('+150%') && acq.html.includes('통합 시너지 +150%'), acq.html.slice(0, 200));
}

// ── 인수 프리미엄 ───────────────────────────────────────────
{
  const premiums = g.run(`RIVALS.map(r=>({id:r.id,cost:r.cost,boost:r.boost,premium:r.cost/r.boost-1,instant:r.boost-r.cost}))`);
  check('모든 인수 가격이 기업 가치보다 높음', premiums.every(r => r.cost > r.boost),
    premiums.map(r => `${r.id}:${(r.premium * 100).toFixed(0)}%`).join(' '));
  check('인수 프리미엄이 5~15% 범위', premiums.every(r => r.premium >= .05 && r.premium <= .15),
    premiums.map(r => `${r.id}:${(r.premium * 100).toFixed(0)}%`).join(' '));
  check('인수 직후 공짜 순자산 증가가 없음', premiums.every(r => r.instant < 0),
    premiums.map(r => `${r.id}:${r.instant}`).join(' '));
}

// ── 오프라인 인수 기업 정산 ─────────────────────────────────
{
  const offline = g.run(`(()=>{
    clearGame(true); state.cash=0; state.usd=0; state.loan=0;
    stocks.forEach(s=>{s.own=0;}); products.forEach(p=>{p.amount=0;p.rate=0;p.startedAt=null;p.matured=false;});
    state.estate={}; state.metals={gold:{qty:0,avg:0},silver:{qty:0,avg:0}}; state.bonds={qty:0,avg:0};
    ${ALL_ACHIEVEMENTS} ${ALL_SPECIAL}
    state.rewardedGrade=99; state.marketSeconds=0;
    state.autoIncome={mode:'auto',pending:0,detail:{},skipped:0};
    state.company={name:'인수',level:1,valuation:200000000,book:200000000,revenue:5000000,profit:1590000,payout:.3,upkeep:135000,risk:.02,listed:null,acquired:{r1:true}};
    const rep=offlineSettle(600,{idxBefore:marketIndex(),fxBefore:fx.usd,heldBefore:{}});
    return {pay:rep.companyPay,upkeep:rep.upkeep,expectedPay:Math.round(1590000*.3*600/30),expectedUpkeep:135000*20};
  })()`);
  check('오프라인 기업 배당이 30%로 한 번만 정산', Math.abs(offline.pay - offline.expectedPay) < 1, `${offline.pay}/${offline.expectedPay}`);
  check('오프라인 인수 유지비가 한 번만 정산', Math.abs(offline.upkeep - offline.expectedUpkeep) < 1, `${offline.upkeep}/${offline.expectedUpkeep}`);
}

// ── 5배속·1배속·오프라인 자동 수익 정책 ─────────────────────
{
  const speed = g.run(`(()=>{
    function run(speed){
      clearGame(true); state.cash=0; state.loan=0; state.estateDev={};
      state.settings.confirmTrades=false; state.speed=speed; state.paused=false;
      ${ALL_ACHIEVEMENTS} ${ALL_SPECIAL}
      state.rewardedGrade=99; state.economy.cycleLeft=999999;
      state.autoIncome={mode:'auto',pending:0,detail:{},skipped:0};
      state.altPrices={shop:180000000};
      state.estate={shop:{qty:1,avgBuy:180000000}};
      state.company={name:'t',level:1,valuation:50000000,book:50000000,revenue:2000000,profit:600000,payout:.3,upkeep:0,risk:0,listed:null,acquired:{}};
      const realPrice=estatePrice, realVac=estateVacancyMultiplier;
      estatePrice=()=>180000000; estateVacancyMultiplier=()=>1;
      try{
        for(let i=0;i<600;i++){ state.marketSeconds+=speed; if(state.marketSeconds%15===0) tickAlt(); }
        return state.cash;
      } finally { estatePrice=realPrice; estateVacancyMultiplier=realVac; }
    }
    const one=run(1), five=run(5);
    clearGame(true); state.cash=0; state.usd=0; state.loan=0;
    stocks.forEach(s=>{s.own=0;}); products.forEach(p=>{p.amount=0;p.rate=0;p.startedAt=null;p.matured=false;});
    state.estate={shop:{qty:1,avgBuy:180000000}}; state.altPrices={shop:180000000};
    state.company={name:'t',level:1,valuation:50000000,book:50000000,revenue:2000000,profit:600000,payout:.3,upkeep:0,risk:0,listed:null,acquired:{}};
    ${ALL_ACHIEVEMENTS} ${ALL_SPECIAL}
    state.rewardedGrade=99; state.marketSeconds=0;
    state.autoIncome={mode:'auto',pending:0,detail:{},skipped:0};
    const realPrice=estatePrice, realVac=estateVacancyMultiplier;
    estatePrice=()=>180000000; estateVacancyMultiplier=()=>1;
    let rep;
    try{ rep=offlineSettle(600,{idxBefore:marketIndex(),fxBefore:fx.usd,heldBefore:{}}); }
    finally{ estatePrice=realPrice; estateVacancyMultiplier=realVac; }
    return {one,five,offline:{rent:rep.rent,upkeep:rep.upkeep,pay:rep.companyPay}};
  })()`);
  check('5배속 자동 수익이 1배속의 5배', Math.abs(speed.five - speed.one * 5) < 100, JSON.stringify(speed));
  check('오프라인 600초 자동 수익이 1배속 600초와 동일', speed.offline.rent > 0 && speed.offline.pay > 0 && Math.abs((speed.offline.rent - speed.offline.upkeep + speed.offline.pay) - speed.one) < 100, JSON.stringify(speed.offline));
}

console.log(`\n== ${pass}/${pass + fail} passed ==`);
if (fail) process.exit(1);
