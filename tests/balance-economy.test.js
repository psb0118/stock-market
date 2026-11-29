#!/usr/bin/env node
/**
 * 부동산·기업·인수 밸런스 회귀 테스트
 *  - 상가의 순임대수익률과 회수 기간이 다른 부동산과 비슷한 범위인지
 *  - 기본 배당 성향 30%에서 인수 기업 유지비를 포함해도 현금흐름이 흑자인지
 *  - 인수 가격이 기업 가치보다 높아 인수 직후 순자산이 공짜로 늘지 않는지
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

// ── 상가 임대수익률 ─────────────────────────────────────────
{
  const shop = g.run(`(()=>{
    const e=ESTATES.find(x=>x.id==='shop');
    const net=e.rent-e.upkeep;
    return {price:e.price,rent:e.rent,upkeep:e.upkeep,net,netPay:e.price*net,paybackHours:60/net/3600};
  })()`);
  check('상가 순임대수익률이 0.06~0.07%/60초', shop.net > 0.0006 && shop.net < 0.0007, (shop.net * 100).toFixed(4) + '%');
  check('상가 회수 기간이 24~27시간', shop.paybackHours > 24 && shop.paybackHours < 27, shop.paybackHours.toFixed(2) + '시간');

  const tick = g.run(`(()=>{
    clearGame(true);
    state.cash=0; state.loan=0; state.estateDev={};
    state.estate={shop:{qty:1,avgBuy:ESTATES.find(x=>x.id==='shop').price}};
    state.altPrices={shop:ESTATES.find(x=>x.id==='shop').price};
    state.company=null; state.marketSeconds=60;
    state.special=Object.fromEntries(SPECIAL_MISSIONS.map(m=>[m.id,true]));
    state.rewardedGrade=gradeIndex(currentGrade());
    state.autoIncome={mode:'auto',pending:0,detail:{},skipped:0};
    const e=ESTATES.find(x=>x.id==='shop');
    const realEstatePrice=estatePrice;
    estatePrice=()=>e.price;
    try{ tickAlt(); }
    finally{ estatePrice=realEstatePrice; }
    return {cash:state.cash,expected:Math.round(e.price*(e.rent-e.upkeep))};
  })()`);
  check('상가 임대료·유지비 실제 정산이 순수익과 일치', Math.abs(tick.cash - tick.expected) < 1, `${Math.round(tick.cash)} / ${tick.expected}`);

  const ui = g.run(`(()=>{
    clearGame(true); state.cash=0; state.estate={}; realestatePage();
    return document.getElementById('realestate').innerHTML;
  })()`);
  check('부동산 화면에 상가 회수 기간 표시', ui.includes('회수 기간') && ui.includes('25.3시간'), ui.includes('25.3시간'));
}

// ── 기본 기업 배당 30%와 인수 유지비 ─────────────────────────
{
  const margins = g.run(`RIVALS.map(r=>({id:r.id,profit:r.profit,upkeep:r.upkeep,net30:r.profit*.3-r.upkeep}))`);
  check('모든 경쟁사가 기본 배당 30%로 유지비를 덮음',
    margins.every(r => r.net30 > 0),
    margins.map(r => `${r.id}:${r.net30}`).join(' '));

  const tick = g.run(`(()=>{
    clearGame(true);
    state.cash=0; state.loan=0; state.estate={}; state.altPrices={};
    const base=COMPANY_LEVELS[0];
    const totalProfit=base.profit+RIVALS.reduce((a,r)=>a+r.profit,0);
    const totalUpkeep=RIVALS.reduce((a,r)=>a+r.upkeep,0);
    const totalRevenue=base.revenue+RIVALS.reduce((a,r)=>a+r.rev,0);
    const book=base.val+RIVALS.reduce((a,r)=>a+r.boost,0);
    state.company={
      name:'인수통합',level:1,valuation:book,book,revenue:totalRevenue,
      profit:totalProfit,payout:.3,upkeep:totalUpkeep,risk:0,listed:null,
      acquired:Object.fromEntries(RIVALS.map(r=>[r.id,true]))
    };
    state.marketSeconds=30;
    state.special=Object.fromEntries(SPECIAL_MISSIONS.map(m=>[m.id,true]));
    state.rewardedGrade=gradeIndex(currentGrade());
    state.economy.cycleLeft=99;
    state.autoIncome={mode:'auto',pending:0,detail:{},skipped:0};
    tickAlt();
    return {
      cash:state.cash,profit:totalProfit,upkeep:totalUpkeep,
      expected:Math.round(totalProfit*.3)-totalUpkeep
    };
  })()`);
  check('모든 경쟁사 인수 후에도 30% 배당이 30초 현금흐름 흑자',
    tick.expected > 0 && Math.abs(tick.cash - tick.expected) < 1,
    `${Math.round(tick.cash)} / ${tick.expected} (이익 ${tick.profit}, 유지비 ${tick.upkeep})`);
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

console.log(`\n== ${pass}/${pass + fail} passed ==`);
if (fail) process.exit(1);
