#!/usr/bin/env node
/**
 * 장기 목표·등급 확장과 비용 카운터 회귀 테스트
 *  - 1조 목표가 목표 목록에 있고 도달 시 보상이 지급되는지
 *  - 1,000억(타이쿤)·1조(재벌) 등급이 기존 레전드 위에 붙는지
 *  - 새 최상위 등급 승급이 현금 보상을 주지 않는지(1조 측정 기준 보존)
 *  - 대출 이자가 비용 카운터(state.loanInterestPaid)에 누적·저장되는지
 * 실행: node tests/progression-goals.test.js
 */
'use strict';

const { createGame } = require('./harness');

let pass = 0, fail = 0;
function check(name, ok, detail) {
  if (ok) { pass++; console.log(`PASS ${name}${detail !== undefined ? `  [${detail}]` : ''}`); }
  else { fail++; console.log(`FAIL ${name}${detail !== undefined ? `  [${detail}]` : ''}`); }
}

const g = createGame();

// ── 장기 목표 ─────────────────────────────────────────
{
  const goals = g.run('MILESTONES.map(m=>({id:m.id,target:m.target,reward:m.reward}))');
  const last = goals[goals.length - 1];
  check('목표 목록 마지막이 1조원', last.target === 1e12, last.target);
  check('장기 목표 4개가 10억·100억·1,000억·1조를 덮음',
    [1e9, 1e10, 1e11, 1e12].every(t => goals.some(m => m.target === t)),
    goals.map(m => m.target).join(', '));

  const reached = g.run(`(()=>{
    clearGame(true);
    const expected=MILESTONES.reduce((a,m)=>a+m.reward,0);
    state.cash=1000000000000;
    state.goals={};
    checkGoals();
    return {paid:state.cash-1000000000000, done:!!state.goals.m1jo, expected};
  })()`);
  check('1조 도달 시 목표 달성 표시', reached.done === true, JSON.stringify(reached));
  check('1조 도달 시 목표 보상 전액 지급', Math.abs(reached.paid - reached.expected) < 1,
    `${Math.round(reached.paid)} / ${reached.expected}`);
}

// ── 최상위 등급 확장 ──────────────────────────────────
{
  const grades = g.run(`(()=>{
    clearGame(true);
    const at=v=>{ state.cash=v; return currentGrade(); };
    const legend=at(10000000000);
    const nextFromLegend=nextGradeInfo();
    const tycoon=at(100000000000);
    const chaebol=at(1000000000000);
    return {legend, nextFromLegend, tycoon, chaebol, atTop:nextGradeInfo()};
  })()`);
  check('100억은 기존 레전드', grades.legend === '레전드', grades.legend);
  check('레전드 다음 등급은 타이쿤', grades.nextFromLegend && grades.nextFromLegend.grade === '타이쿤',
    JSON.stringify(grades.nextFromLegend));
  check('1,000억은 타이쿤', grades.tycoon === '타이쿤', grades.tycoon);
  check('1조는 재벌', grades.chaebol === '재벌', grades.chaebol);
  check('최상위 등급에서는 다음 등급이 없음', grades.atTop === null, JSON.stringify(grades.atTop));

  const promo = g.run(`(()=>{
    clearGame(true);
    state.cash=100000000000;
    state.rewardedGrade=7;
    state.achievements=Object.fromEntries(ACHIEVEMENTS.map(a=>[a.id,true]));
    state.special=Object.fromEntries(SPECIAL_MISSIONS.map(m=>[m.id,true]));
    const before=state.cash;
    tickAlt();
    return {delta:state.cash-before, grade:currentGrade(), rewarded:state.rewardedGrade};
  })()`);
  check('타이쿤 승급은 현금 보상 없이 등급만 갱신',
    promo.grade === '타이쿤' && promo.rewarded === 8 && promo.delta === 0,
    JSON.stringify(promo));
}

// ── 비용 카운터: 대출 이자 ────────────────────────────
{
  const charged = g.run(`(()=>{
    clearGame(true);
    state.cash=0; state.loan=100000000; state.loanRate=0.08; state.loanInterestPaid=0;
    interest();
    return {paid:state.loanInterestPaid, loan:state.loan};
  })()`);
  const expected = 100000000 * 0.08 * 0.015;
  check('대출 이자가 비용 카운터에 누적', Math.abs(charged.paid - expected) < 1, charged.paid);
  check('현금이 없으면 이자가 대출 잔액에 가산', Math.abs(charged.loan - (100000000 + expected)) < 1, charged.loan);

  const saved = g.run(`(()=>{
    clearGame(true);
    state.loanInterestPaid=12345;
    saveGame();
    state.loanInterestPaid=0;
    loadGame();
    return state.loanInterestPaid;
  })()`);
  check('대출 이자 누적 저장·복원', saved === 12345, saved);
}

console.log(`\n== ${pass}/${pass + fail} passed ==`);
if (fail) process.exit(1);
