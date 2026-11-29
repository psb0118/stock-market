#!/usr/bin/env node
/**
 * 자산군별 거래비용·보유비용 정합성.
 * 주식에만 거래비용이 붙고 부동산·기업은 무비용처럼 보이지 않도록,
 * 부동산 매도 3%, 실물자산 매도 1%, 인수 프리미엄 10%, 10억 초과 자산관리 수수료를 고정합니다.
 * 실행: node tests/asset-costs.test.js
 */
'use strict';
const { createGame } = require('./harness');

let pass = 0, fail = 0;
function check(name, ok, detail) {
  if (ok) { pass++; console.log(`PASS ${name}${detail !== undefined ? `  [${detail}]` : ''}`); }
  else { fail++; console.log(`FAIL ${name}${detail !== undefined ? `  [${detail}]` : ''}`); }
}
const g = createGame();

{
  const r = g.run(`(()=>{
    clearGame(true); state.cash=0; state.loan=0; state.settings.confirmTrades=false;
    state.altPrices={shop:180000000};
    state.estate={shop:{qty:1,avgBuy:180000000}};
    sellEstate('shop');
    return {cash:state.cash,expected:Math.round(180000000*0.97)};
  })()`);
  check('부동산 매도 비용 3% 반영', Math.abs(r.cash - r.expected) < 1, `${r.cash}/${r.expected}`);
}
{
  const r = g.run(`(()=>{
    clearGame(true); state.cash=0; state.loan=0; state.settings.confirmTrades=false;
    state.altPrices={gold:100000}; state.metals={gold:{qty:1,avg:100000},silver:{qty:0,avg:0}};
    sellMetal('gold');
    return {cash:state.cash,expected:Math.round(100000*0.99)};
  })()`);
  check('실물자산 매도 비용 1% 반영', Math.abs(r.cash - r.expected) < 1, `${r.cash}/${r.expected}`);
}
{
  const r = g.run(`RIVALS.every(x=>x.cost===Math.round(x.boost*1.1))`);
  check('모든 인수 가격에 10% 프리미엄 포함', r === true, r);
}
{
  const r = g.run(`(()=>{
    clearGame(true); state.cash=1100000000; state.loan=0;
    const due=wealthFeeDue();
    return {gross:grossAssetsKRW(),due,free:WEALTH_FEE.free};
  })()`);
  check('10억 초과 현금에 자산관리 수수료 부과', r.gross > r.free && r.due > 0, JSON.stringify(r));
}

console.log(`\n== ${pass}/${pass + fail} passed ==`);
if (fail) process.exit(1);
