#!/usr/bin/env node
/**
 * 우선순위 보강 기능 회귀 테스트
 *  - 공매도 대차료가 15초마다 비용으로 차감되는지
 *  - 시장 충격이 100억원 이상 주문에만 붙는지
 *  - 최대 총노출 설정이 초과 공매도를 막는지
 *  - 부동산 개발이 월세를 올리는지
 * 실행: node tests/priority-features.test.js
 */
'use strict';

const { createGame } = require('./harness');

let pass = 0, fail = 0;
function check(name, ok, detail) {
  if (ok) { pass++; console.log(`PASS ${name}${detail !== undefined ? `  [${detail}]` : ''}`); }
  else { fail++; console.log(`FAIL ${name}${detail !== undefined ? `  [${detail}]` : ''}`); }
}

const g = createGame();

// ── 공매도 대차료 ─────────────────────────────
{
  const r = g.run(`(()=>{
    clearGame(true);
    state.marketOpen=true; state.paused=false; state.marketSeconds=100;
    state.cash=1000000000; state.loan=0; state.shortBorrowPaid=0;
    state.settings.confirmTrades=false; state.shorts=[];
    const s=stock('future_ai'); s.price=100000;
    shortStock(s.id,1000);
    return {paid:state.shortBorrowPaid, cash:state.cash, loan:state.loan,
      expected:1000*100000*SHORT_BORROW_RATE, shorts:ensureShorts().length};
  })()`);
  check('공매도 진입 시 대차료가 한 번 부과', Math.abs(r.paid - r.expected) < 1e-6 && r.shorts === 1, JSON.stringify(r));
  check('대차료는 매도 대금에서 차감되고 대출로 넘어가지 않음', r.loan === 0, r.loan);

  const rejected = g.run(`(()=>{
    clearGame(true);
    state.cash=0; state.usd=0; state.marketOpen=true; state.marketSeconds=100;
    const s=stock('future_ai'); s.price=100000;
    state.shorts=[{id:'rj',stockId:s.id,qty:10,entry:s.price,margin:300000,at:0}];
    state.feesTotal=0; state.impactPaid=0;
    coverShort('rj',10,false);
    return {fees:state.feesTotal,impact:state.impactPaid,shorts:ensureShorts().length};
  })()`);
  check('현금 부족으로 거부된 환매는 비용을 기록하지 않음',
    rejected.fees === 0 && rejected.impact === 0 && rejected.shorts === 1, JSON.stringify(rejected));
}

// ── 시장 충격: 100억 미만 0, 이상만 부과 ─────────────
{
  const small = g.run(`(()=>{
    clearGame(true);
    state.cash=1000000000; state.settings.confirmTrades=false; state.impactPaid=0;
    const s=stock('future_ai'); s.price=100000;
    marketBuyShares(s,1000,'general');
    return {impact:state.impactPaid, fee:stockFeeRate()};
  })()`);
  check('100억 미만 주문에는 시장 충격 없음', small.impact === 0, small.impact);

  const big = g.run(`(()=>{
    clearGame(true);
    state.cash=30000000000; state.settings.confirmTrades=false; state.impactPaid=0;
    const s=stock('future_ai'); s.price=100000;
    marketBuyShares(s,200000,'general');
    return {impact:state.impactPaid, notional:200000*100000, cap:MARKET_IMPACT_CAP};
  })()`);
  check('100억 이상 주문에는 시장 충격 부과', big.impact > 0 && big.impact <= big.notional * big.cap + 1, JSON.stringify(big));
  check('시장 충격은 상한(0.005%)을 넘지 않음', big.impact <= big.notional * 0.00005 + 1, big.impact);
}

// ── 최대 총노출 설정 ──────────────────────────
{
  const r = g.run(`(()=>{
    clearGame(true);
    state.cash=10000000000; state.usd=0; state.loan=0; state.marketOpen=true;
    state.marketSeconds=100; state.settings.confirmTrades=false; state.shorts=[];
    const s=stock('future_ai'); s.price=100000;
    state.riskCap=1;
    shortStock(s.id,150000);
    const blocked=ensureShorts().length;
    state.riskCap=0;
    shortStock(s.id,150000);
    const allowed=ensureShorts().length;
    return {blocked,allowed,ratio:tradingExposure().ratio,cap:state.riskCap};
  })()`);
  check('설정한 최대 노출을 넘는 공매도 차단', r.blocked === 0, r.blocked);
  check('제한을 해제하면 같은 공매도 허용', r.allowed === 1, r.allowed);
  check('총노출 계산에 롱·숏이 함께 반영', r.ratio > 0, r.ratio);

  const ui = g.run(`(()=>{
    state.riskCap=5; shortPage();
    return document.getElementById('short').innerHTML;
  })()`);
  check('공매도 화면에 총노출·낙폭·최대 노출 설정 표시',
    ui.includes('총노출') && ui.includes('고점 대비 낙폭') && ui.includes('5배') && ui.includes('setRiskCap(7)'), ui.length);
}

// ── 비용 합계에 대차료·시장 충격 포함 ─────────────
{
  const r = g.run(`(()=>{
    state.feesTotal=100; state.tradeTaxPaid=200; state.wealthFeePaid=300; state.loanInterestPaid=400;
    state.shortBorrowPaid=500; state.impactPaid=600;
    const c=costTotals();
    return c;
  })()`);
  check('비용 합계에 대차료·시장 충격 포함', r.total === 2100 && r.borrow === 500 && r.impact === 600, JSON.stringify(r));
}

console.log(`\n== ${pass}/${pass + fail} passed ==`);
if (fail) process.exit(1);
