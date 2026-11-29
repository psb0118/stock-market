#!/usr/bin/env node
/**
 * 확정 버그 회귀 테스트
 *  1) 5배속에서도 노동 컨디션 자연 회복은 실제 15초당 +2
 *  2) 자산관리 수수료·기업/부동산 유지비는 현금 부족분을 대출로 전환
 *  3) 오프라인 정산에도 자산관리 수수료를 부과
 *  4) 공매도 증거금은 기존 증거금·환매 부채를 제외한 여유 현금으로만 허용
 * 실행: node tests/bugfixes.test.js
 */
'use strict';
const { createGame } = require('./harness');

let pass = 0, fail = 0;
function check(name, ok, detail) {
  if (ok) { pass++; console.log(`PASS ${name}${detail !== undefined ? `  [${detail}]` : ''}`); }
  else { fail++; console.log(`FAIL ${name}${detail !== undefined ? `  [${detail}]` : ''}`); }
}

const g = createGame();

// 1. 노동 컨디션 회복: 게임 배속이 아니라 실제 경과 시간 기준
{
  const r = g.run(`(()=>{
    clearGame(true);
    const l=ensureLabor();
    l.stamina=50; l.skills={focus:0,stamina:0,service:0}; l.recoverAt=1000000;
    const before=l.stamina;
    const early=recoverLaborCondition(1014999);   // 아직 15초가 안 지남
    const first=recoverLaborCondition(1015000);   // 정확히 15초
    const later=recoverLaborCondition(1045000);   // 추가 30초
    return {before,early,first,later,stamina:l.stamina,recoverAt:l.recoverAt};
  })()`);
  check('15초 미만은 회복하지 않음', r.early === 0 && r.stamina === 56, JSON.stringify(r));
  check('실제 15초마다 +2', r.first === 2 && r.later === 4 && r.stamina === 56, JSON.stringify(r));

  const speed = g.run(`(()=>{
    clearGame(true);
    const l=ensureLabor(); l.stamina=50; l.skills={focus:0,stamina:0,service:0};
    // 같은 실제 15초 경과를 1배속과 5배속의 tickSeconds로 각각 재현
    state.speed=1; state.marketSeconds=14; l.recoverAt=Date.now()-15000; tickSeconds(); const one={stamina:l.stamina};
    l.stamina=50; state.speed=5; state.marketSeconds=14; l.recoverAt=Date.now()-15000; tickSeconds(); const five={stamina:l.stamina};
    return {one,five};
  })()`);
  check('1배속·5배속 노동 컨디션 회복량 동일', speed.one.stamina === speed.five.stamina && speed.one.stamina === 52, JSON.stringify(speed));
}

// 2. 자산관리 수수료 현금 부족분 → 대출
{
  const r = g.run(`(()=>{
    clearGame(true);
    state.cash=0; state.loan=0; state.loanRate=0;
    state.company={name:'x',level:5,valuation:1000000000000,book:1000000000000,revenue:0,profit:0,payout:0,upkeep:0,risk:0,listed:null,acquired:{}};
    state.estate={}; state.shorts=[]; state.rewardedGrade=99;
    const due=wealthFeeDue();
    const paid=chargeWealthFee();
    return {due,paid,cash:state.cash,loan:state.loan,rate:state.loanRate,unpaid:state.wealthFeeUnpaid};
  })()`);
  check('현금 0원이면 수수료 전액이 대출로 전환', r.due > 0 && r.paid === 0 && r.loan === r.due && r.unpaid === r.due, JSON.stringify(r));
  check('현금 부족 수수료도 8% 대출 금리 적용', r.rate === 0.08, JSON.stringify(r));
}

// 3. 기업·부동산 유지비 현금 부족분 → 대출
{
  const r = g.run(`(()=>{
    clearGame(true);
    state.cash=1000000; state.loan=0; state.loanRate=0; state.rewardedGrade=99;
    state.company={name:'x',level:1,valuation:10000000,book:10000000,revenue:0,profit:0,payout:0,upkeep:5000000,risk:0,listed:null,acquired:{}};
    state.marketSeconds=30; tickAlt();
    return {cash:state.cash,loan:state.loan,rate:state.loanRate};
  })()`);
  check('기업 유지비 부족분이 대출로 전환', r.loan === 4000000 && r.rate === 0.08, JSON.stringify(r));

  const e = g.run(`(()=>{
    clearGame(true);
    state.cash=0; state.loan=0; state.loanRate=0; state.rewardedGrade=99;
    state.estate={shop:{qty:1,avgBuy:180000000}}; state.altPrices={shop:180000000};
    state.autoIncome={mode:'off',pending:0,detail:{},skipped:0};
    state.marketSeconds=60;
    const real=estatePrice; estatePrice=()=>180000000;
    tickAlt();
    estatePrice=real;
    return {cash:state.cash,loan:state.loan,expected:180000000*.00024};
  })()`);
  check('부동산 유지비 부족분이 대출로 전환', Math.abs(e.loan - e.expected) < 1, JSON.stringify(e));
}

// 4. 오프라인 자산관리 수수료
{
  const r = g.run(`(()=>{
    clearGame(true);
    state.cash=0; state.loan=0; state.loanRate=0; state.rewardedGrade=99;
    state.company={name:'x',level:5,valuation:1000000000000,book:1000000000000,revenue:0,profit:0,payout:0,upkeep:0,risk:0,listed:null,acquired:{}};
    state.estate={}; stocks.forEach(s=>{s.own=0;});
    const rep=offlineSettle(3600,{idxBefore:marketIndex(),fxBefore:fx.usd,heldBefore:{}});
    return {fee:rep.wealthFee,paid:rep.wealthFeePaid,unpaid:rep.wealthFeeUnpaid,loan:state.loan,cash:state.cash};
  })()`);
  check('오프라인 1시간에도 수수료 부과', r.fee > 0, JSON.stringify(r));
  check('현금이 없으면 오프라인 수수료도 대출로 전환', r.paid === 0 && r.unpaid === r.fee && r.loan === r.fee, JSON.stringify(r));
}

// 5. 공매도 증거금: 기존 증거금·환매 부채를 뺀 여유 현금만 사용
{
  const r = g.run(`(()=>{
    clearGame(true);
    state.cash=100000000; state.usd=0; state.loan=0; state.marketOpen=true;
    state.marketSeconds=100; state.settings.confirmTrades=false; state.shorts=[];
    const s=stock('future_ai'); s.price=100000;
    shortStock(s.id,3333); // 3.333억 포지션, 증거금 9,999만원
    const first={qty:ensureShorts().reduce((a,p)=>a+p.qty,0),cash:state.cash};
    shortStock(s.id,1); // 여유 증거금이 없으므로 거부되어야 함
    const second={qty:ensureShorts().reduce((a,p)=>a+p.qty,0),cash:state.cash};
    return {first,second,liability:shortLiabilityKRW(),margin:shortMarginHeldKRW(),available:availableShortMarginKRW()};
  })()`);
  check('첫 공매도는 허용', r.first.qty === 3333, JSON.stringify(r.first));
  check('공매도 대금을 다시 증거금으로 사용할 수 없음', r.second.qty === r.first.qty, JSON.stringify(r.second));
  check('증거금 차감 후 여유 증거금 0', r.available === 0, JSON.stringify(r));
}

// 6. 일부 환매 시 잠긴 증거금도 남은 수량만큼 해제
{
  const r = g.run(`(()=>{
    clearGame(true);
    state.cash=100000000; state.usd=0; state.loan=0; state.marketOpen=true;
    state.marketSeconds=100; state.settings.confirmTrades=false; state.shorts=[];
    const s=stock('future_ai'); s.price=100000;
    shortStock(s.id,1000); // 1억 포지션, 증거금 3,000만원
    const id=ensureShorts()[0].id;
    const before={qty:ensureShorts()[0].qty,margin:ensureShorts()[0].margin};
    coverShort(id,400);
    const after={qty:ensureShorts()[0].qty,margin:ensureShorts()[0].margin,held:shortMarginHeldKRW()};
    return {before,after};
  })()`);
  check('부분 환매 후 수량 감소', r.after.qty === 600 && r.before.qty === 1000, JSON.stringify(r));
  check('부분 환매 후 증거금 비례 해제', Math.abs(r.after.margin - r.before.margin * 0.6) < 1 && Math.abs(r.after.held - r.after.margin) < 1, JSON.stringify(r));
}

// 7. 오프라인·일시정지 중에도 실제 시간 기준으로 노동 컨디션 회복
{
  const r = g.run(`(()=>{
    clearGame(true);
    const l=ensureLabor(); l.stamina=50; l.skills={focus:0,stamina:0,service:0}; l.recoverAt=Date.now()-60000;
    const rep=offlineSettle(60,{idxBefore:marketIndex(),fxBefore:fx.usd,heldBefore:{}});
    return {stamina:l.stamina,recovered:rep.laborRecovered,recoverAt:l.recoverAt};
  })()`);
  check('오프라인 정산에 노동 컨디션 회복 반영', r.recovered === 8 && r.stamina === 58, JSON.stringify(r));

  const paused = g.run(`(()=>{
    clearGame(true);
    const l=ensureLabor(); l.stamina=50; l.skills={focus:0,stamina:0,service:0}; l.recoverAt=Date.now()-15000;
    state.paused=true; refreshLaborUI();
    return {stamina:l.stamina,recovered:l.stamina-50};
  })()`);
  check('일시정지 중 UI 갱신으로 노동 컨디션 회복', paused.recovered === 2 && paused.stamina === 52, JSON.stringify(paused));
}

console.log(`\n== ${pass}/${pass + fail} passed ==`);
if (fail) process.exit(1);
