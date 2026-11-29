#!/usr/bin/env node
/**
 * 부채 스트레스·파산 처리 회귀 테스트
 *  - 부채가 자기자본 대비 작으면 아무 일도 일어나지 않는지
 *  - 부채가 순자산의 10배를 넘으면 롱 자산을 팔아 대출을 상환하는지(마진콜)
 *  - 순자산이 0 이하이면 파산해 부채를 탕감하고 소액으로 재시작하는지
 *  - 파산 후 반복 호출로 기록이 중복되지 않는지
 * 실행: node tests/bankruptcy.test.js
 */
'use strict';

const { createGame } = require('./harness');

let pass = 0, fail = 0;
function check(name, ok, detail) {
  if (ok) { pass++; console.log(`PASS ${name}${detail !== undefined ? `  [${detail}]` : ''}`); }
  else { fail++; console.log(`FAIL ${name}${detail !== undefined ? `  [${detail}]` : ''}`); }
}

const g = createGame();

// ── 정상 상태에서는 개입하지 않음 ─────────────────────
{
  const r = g.run(`(()=>{
    clearGame(true);
    state.marketOpen=true; state.paused=true;
    state.cash=100000000; state.loan=1000000; state.loanRate=0.08;
    checkDebtStress();
    return {cash:state.cash, loan:state.loan, bankruptcies:state.bankruptcies};
  })()`);
  check('부채가 자기자본 대비 작으면 마진콜 없음',
    r.cash === 100000000 && r.loan === 1000000 && r.bankruptcies === 0, JSON.stringify(r));
}

// ── 부채 10배 초과: 롱 자산 매도 → 대출 상환 ───────────
{
  const r = g.run(`(()=>{
    clearGame(true);
    state.marketOpen=true; state.paused=true; state.settings.confirmTrades=false;
    const s=stocks.find(x=>x.group==='domestic'&&!isIndexFund(x));
    state.cash=10000000;
    const qty=Math.floor(state.cash/(s.price*(1+stockFeeRate())));
    marketBuyShares(s,qty,state.tax.mode);
    const assets=state.cash+stockValueKRW();
    state.loan=Math.round(assets*0.95); state.loanRate=0.08;
    const before={assets,loan:state.loan,net:netAssetsKRW(),ratio:state.loan/netAssetsKRW()};
    checkDebtStress();
    return {before, loan:state.loan, bankruptcies:state.bankruptcies,
      owned:stocks.reduce((a,x)=>a+(x.own||0),0), cash:state.cash};
  })()`);
  check('부채가 순자산의 10배를 넘으면 마진콜 발동', r.before.ratio > 10, r.before.ratio.toFixed(1) + '배');
  check('마진콜이 롱 자산을 팔아 대출을 전액 상환', r.loan === 0 && r.owned === 0, JSON.stringify({ loan: r.loan, owned: r.owned }));
  check('상환이 끝나면 파산하지 않음', r.bankruptcies === 0 && r.cash > 0, JSON.stringify({ bankruptcies: r.bankruptcies, cash: r.cash }));
}

// ── 순자산 0 이하: 파산 처리 ──────────────────────────
{
  const r = g.run(`(()=>{
    clearGame(true);
    state.marketOpen=true; state.paused=true;
    state.cash=0; state.loan=1000000000; state.loanRate=0.08;
    state.achievements={keep:true};
    state.estate={shop:{qty:1,avgBuy:100000000}};
    state.metals={gold:{qty:5,avg:80000},silver:{qty:0,avg:0}};
    state.usd=5000;
    state.autoIncome={mode:'manual',pending:12000000,detail:{'기업 배당':12000000},skipped:0};
    products[0].amount=50000000; products[0].rate=0.03; products[0].startedAt=0; products[0].matured=true;
    state.orders=[{id:'o1',stockId:stocks[0].id,qty:1}];
    state.ipo={offer:{id:'ipo1',name:'테스트',price:1000,qty:100,mine:0,subscribed:0},nextAt:0,history:[]};
    const before=netAssetsKRW();
    checkDebtStress();
    const after={loan:state.loan, cash:state.cash, usd:state.usd, bankruptcies:state.bankruptcies,
      debt:state.lastBankruptDebt, net:state.lastBankruptNet,
      estate:Object.keys(state.estate).length, gold:(state.metals.gold||{}).qty,
      deposits:products.reduce((a,p)=>a+(+p.amount||0),0), pending:state.autoIncome.pending,
      orders:state.orders.length, ipo:!!(state.ipo&&state.ipo.offer),
      keep:!!state.achievements.keep};
    checkDebtStress();
    after.bankruptciesAgain=state.bankruptcies;
    return {before, after};
  })()`);
  check('순자산 0 이하이면 파산 기록', r.after.bankruptcies === 1 && r.after.debt === 1000000000, JSON.stringify(r.after));
  check('파산 시 부채 탕감·자산 정리·소액 재시작',
    r.after.loan === 0 && r.after.cash === 100000 && r.after.estate === 0 && r.after.gold === 0, JSON.stringify(r.after));
  check('파산 시 달러 현금도 정리', r.after.usd === 0, r.after.usd);
  check('파산 시 예적금 잔액도 정리', r.after.deposits === 0, r.after.deposits);
  check('파산 시 미수령 자동수익도 정리', r.after.pending === 0, r.after.pending);
  check('파산 시 예약 주문·공모주 청약도 정리', r.after.orders === 0 && r.after.ipo === false, JSON.stringify({ orders: r.after.orders, ipo: r.after.ipo }));
  check('파산해도 업적은 유지', r.after.keep === true, r.after.keep);
  check('파산 후 재검사로 중복 기록되지 않음', r.after.bankruptciesAgain === 1, r.after.bankruptciesAgain);
}

// ── 마진콜: 일반·ISA·연금 계좌 모두 정리 ─────────────
{
  const r = g.run(`(()=>{
    clearGame(true);
    state.marketOpen=true; state.paused=true; state.settings.confirmTrades=false;
    const s=stocks.find(x=>x.group==='domestic'&&!isIndexFund(x));
    state.cash=50000000;
    marketBuyShares(s,100,'general');
    marketBuyShares(s,100,'isa');
    marketBuyShares(s,100,'pension');
    const assets=state.cash+stockValueKRW();
    state.loan=Math.round(assets*0.95); state.loanRate=0.08;
    checkDebtStress();
    return {general:accountQty(s,'general'), isa:accountQty(s,'isa'), pension:accountQty(s,'pension'),
      loan:state.loan, bankruptcies:state.bankruptcies};
  })()`);
  check('마진콜이 일반·ISA·연금 계좌를 모두 정리',
    r.general === 0 && r.isa === 0 && r.pension === 0, JSON.stringify(r));
  check('세 계좌 정리 후 대출 상환', r.loan === 0 && r.bankruptcies === 0, JSON.stringify(r));
}

// ── 시장 틱에서 자동으로 검사되는지 ──────────────────
{
  const r = g.run(`(()=>{
    clearGame(true);
    state.marketOpen=true; state.paused=true;
    state.cash=0; state.loan=5000000; state.loanRate=0.08;
    tickMarket();
    return {bankruptcies:state.bankruptcies, loan:state.loan};
  })()`);
  check('시장 틱이 부채 스트레스를 검사', r.bankruptcies === 1 && r.loan === 0, JSON.stringify(r));
}

console.log(`\n== ${pass}/${pass + fail} passed ==`);
if (fail) process.exit(1);
