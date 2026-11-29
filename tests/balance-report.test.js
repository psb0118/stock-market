#!/usr/bin/env node
/** 밸런스 리포트 명령이 부동산·기업·인수 수치를 모두 출력하는지 확인합니다. */
'use strict';
const path = require('path');
const { spawnSync } = require('child_process');

let pass = 0, fail = 0;
function check(name, ok, detail) {
  if (ok) { pass++; console.log(`PASS ${name}${detail !== undefined ? `  [${detail}]` : ''}`); }
  else { fail++; console.log(`FAIL ${name}${detail !== undefined ? `  [${detail}]` : ''}`); }
}

const res = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'balance-report.js')], {
  cwd: path.join(__dirname, '..'), encoding: 'utf8', timeout: 30000
});
const out = `${res.stdout || ''}${res.stderr || ''}`;
check('밸런스 리포트 실행', res.status === 0, out.slice(-300));
check('부동산·기업·인수 표 포함', out.includes('== 부동산 ==') && out.includes('== 기업 ==') && out.includes('통합 시너지'), out.slice(0, 80));
check('상가 공실·회수 기간 표시', out.includes('번화가 상가') && out.includes('26.1h') && out.includes('5%'), out.split('\n').find(x => x.includes('번화가 상가')) || '');

console.log(`\n== ${pass}/${pass + fail} passed ==`);
if (fail) process.exit(1);
