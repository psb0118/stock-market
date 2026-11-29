#!/usr/bin/env node
'use strict';
/**
 * 부동산·기업·인수 밸런스 수치를 한 번에 출력합니다.
 * 실행: npm run balance:report
 */
const { createGame } = require('../tests/harness');

const g = createGame();
const data = g.run(`(()=>{
  const estates=ESTATES.map(e=>{
    const expectedRent=e.rent*estateVacancyMultiplier(e,true);
    const net=expectedRent-e.upkeep;
    let devCost=0;
    for(let lv=0;lv<5;lv++) devCost+=Math.round(e.price*(1+ESTATE_DEV_VALUE_RATE*lv)*ESTATE_DEV_COST_RATE);
    return {id:e.id,name:e.name,rent:e.rent,upkeep:e.upkeep,net,netPay:e.price*net,payback:net>0?60/net/3600:Infinity,devCost,devValue:e.price*ESTATE_DEV_VALUE_RATE*5,devRent:e.price*e.rent*ESTATE_DEV_RENT_RATE*5*(1-(e.id==="shop"?SHOP_VACANCY_RATE*(1-SHOP_VACANCY_MULT):0)),vacancy:e.id==="shop"?SHOP_VACANCY_RATE:0};
  });
  let cumulative=0;
  const levels=COMPANY_LEVELS.map((d,i)=>{
    cumulative+=d.cost;
    const pay=d.profit*.3;
    return {lv:i+1,cost:d.cost,cumulative,profit:d.profit,pay,payback:pay>0?d.cost/pay/120:Infinity};
  });
  const rivals=RIVALS.map(r=>{
    const integratedProfit=Math.round(r.profit*(1+RIVAL_SYNERGY));
    const pay=integratedProfit*.3;
    const net=pay-r.upkeep;
    return {id:r.id,cost:r.cost,boost:r.boost,premium:r.cost/r.boost-1,profit:integratedProfit,upkeep:r.upkeep,pay,net,payback:net>0?r.cost/net/120:Infinity};
  });
  return {estates,levels,rivals,synergy:RIVAL_SYNERGY};
})()`);

const won = n => {
  n = Math.round(+n || 0);
  if (Math.abs(n) >= 1e8) return `${(n / 1e8).toFixed(2)}억`;
  if (Math.abs(n) >= 1e4) return `${Math.round(n / 1e4).toLocaleString('ko-KR')}만`;
  return n.toLocaleString('ko-KR');
};
const hours = h => Number.isFinite(h) ? `${h.toFixed(1)}h` : '-';
console.log('== 부동산 ==');
console.log('자산              순수익/60초   회수      개발5단계 비용/가치상승/월세증가   공실');
for (const e of data.estates) {
  console.log(`${e.name.padEnd(12)} ${won(e.netPay).padStart(9)}  ${hours(e.payback).padStart(7)}  ${won(e.devCost).padStart(8)} / ${won(e.devValue).padEnd(8)} / ${won(e.devRent).padEnd(8)} ${e.vacancy ? `${Math.round(e.vacancy * 100)}%` : '-'}`);
}
console.log('\n== 기업 ==');
console.log('레벨  비용          누적비용      순이익/30초   30%배당/30초  회수');
for (const l of data.levels) {
  console.log(`Lv.${l.lv}   ${won(l.cost).padStart(9)}  ${won(l.cumulative).padStart(10)}  ${won(l.profit).padStart(10)}  ${won(l.pay).padStart(11)}  ${hours(l.payback)}`);
}
console.log(`\n== 인수 (통합 시너지 +${Math.round(data.synergy * 100)}%) ==`);
console.log('ID  인수가격      가치상승     프리미엄  통합이익/30초  유지비/30초  순현금/30초  회수');
for (const r of data.rivals) {
  console.log(`${r.id.padEnd(3)} ${won(r.cost).padStart(9)}  ${won(r.boost).padStart(9)}  ${(r.premium * 100).toFixed(0).padStart(6)}%  ${won(r.profit).padStart(12)}  ${won(r.upkeep).padStart(10)}  ${won(r.net).padStart(10)}  ${hours(r.payback)}`);
}
