#!/usr/bin/env node
/**
 * 1조 도달 회귀: 고정 시나리오(pair/contra, 16시간 상한 · 10~14시간 밴드)가 1조원에 도달하는지
 * 매 테스트 실행마다 검사합니다. 전략별 전체 표는 `npm run trillion:matrix`로 따로 봅니다.
 * 실행: node tests/trillion-regression.test.js
 */
'use strict';
const path = require('path');
const { spawnSync } = require('child_process');

let pass = 0, fail = 0;
function check(name, ok, detail) {
  if (ok) { pass++; console.log(`PASS ${name}${detail !== undefined ? `  [${detail}]` : ''}`); }
  else { fail++; console.log(`FAIL ${name}${detail !== undefined ? `  [${detail}]` : ''}`); }
}

const res = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'check-trillion.js')], {
  cwd: path.join(__dirname, '..'),
  encoding: 'utf8',
  timeout: 300000,
  maxBuffer: 10 * 1024 * 1024
});
const out = `${res.stdout || ''}${res.stderr || ''}`;
check('1조 측정 기준 시나리오 통과', res.status === 0 && out.includes('PASS pair/contra'), out.trim().split('\n').slice(-3).join(' | '));

const list = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'check-trillion.js'), '--list'], {
  cwd: path.join(__dirname, '..'), encoding: 'utf8', timeout: 10000
});
const listOut = `${list.stdout || ''}${list.stderr || ''}`;
check('전략 역할 목록이 목표·비교군을 구분', list.status === 0 && listOut.includes('1조 목표') && listOut.includes('방향성·비교군') && listOut.includes('고위험·비교군'), listOut.trim().split('\n')[0]);

console.log(`\n== ${pass}/${pass + fail} passed ==`);
if (fail) process.exit(1);
