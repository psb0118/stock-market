#!/usr/bin/env node
'use strict';
/**
 * 1조 측정 회귀 검사.
 * 기본은 pair/contra 기준 시나리오의 도달 여부와 도달 시간을 검사합니다.
 * `--matrix`를 주면 롱온리·숏온리·모멘텀 전략도 같은 조건으로 측정해 표로 보여 줍니다.
 * 실행: npm run trillion:check  /  npm run trillion:matrix
 */
const path = require('path');
const { spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, 'simulate-trillion.js');
const BASELINE = { name: 'pair/contra', args: ['12', '300', '60', 'pair', 'contra'], minSeconds: 8 * 3600, maxSeconds: 11.5 * 3600 };
const MATRIX = [
  BASELINE,
  { name: 'pair/momentum', args: ['12', '300', '60', 'pair', 'momentum'] },
  { name: 'long/contra', args: ['12', '300', '60', 'long', 'contra'] },
  { name: 'short/contra', args: ['12', '300', '60', 'short', 'contra'] }
];

function runScenario(scenario) {
  const res = spawnSync(process.execPath, [SCRIPT, ...scenario.args], {
    cwd: path.join(__dirname, '..'),
    encoding: 'utf8',
    env: Object.assign({}, process.env, { TRILLION_JSON: '1' }),
    timeout: 240000,
    maxBuffer: 20 * 1024 * 1024
  });
  const out = `${res.stdout || ''}${res.stderr || ''}`;
  const line = out.split('\n').find(x => x.startsWith('TRILLION_JSON '));
  if (res.error) throw new Error(`${scenario.name}: ${res.error.message}`);
  if (!line) throw new Error(`${scenario.name}: JSON 결과를 찾지 못했습니다.\n${out.slice(-1200)}`);
  return JSON.parse(line.slice('TRILLION_JSON '.length));
}

function fmtTime(sec) {
  if (sec == null || !Number.isFinite(+sec)) return '미도달';
  const s = Math.round(+sec);
  return `${Math.floor(s / 3600)}시간 ${Math.floor(s % 3600 / 60)}분 ${s % 60}초`;
}

const matrix = process.argv.includes('--matrix');
const scenarios = matrix ? MATRIX : [BASELINE];
let failed = 0;
const rows = [];
for (const scenario of scenarios) {
  try {
    const result = runScenario(scenario);
    rows.push({ scenario, result });
    const total = Math.round(+((result.end || {}).total || 0));
    if (!Number.isFinite(total)) {
      failed++;
      console.log(`FAIL ${scenario.name}: 순자산이 유효하지 않습니다 (${total})`);
    }
    if (scenario === BASELINE) {
      if (!result.reached) {
        failed++;
        console.log(`FAIL ${scenario.name}: 1조원에 도달하지 못했습니다 (최종 ${(total / 1e12).toFixed(3)}조)`);
      } else if (result.seconds < scenario.minSeconds || result.seconds > scenario.maxSeconds) {
        failed++;
        console.log(`FAIL ${scenario.name}: 도달 시간이 허용 범위를 벗어났습니다 (${fmtTime(result.seconds)})`);
      } else {
        console.log(`PASS ${scenario.name}: ${fmtTime(result.seconds)} · 최종 ${(total / 1e12).toFixed(3)}조`);
      }
    } else {
      console.log(`${result.reached ? 'REACH' : 'MISS '} ${scenario.name}: ${fmtTime(result.seconds)} · 최종 ${(total / 1e12).toFixed(3)}조`);
    }
  } catch (e) {
    failed++;
    console.log(`FAIL ${scenario.name}: ${e.message}`);
  }
}

if (matrix && rows.length) {
  console.log('\n전략별 요약');
  for (const { scenario, result } of rows) {
    const total = +((result.end || {}).total || 0);
    console.log(`- ${scenario.name}: ${result.reached ? fmtTime(result.seconds) : '12시간 내 미도달'} · ${(total / 1e12).toFixed(3)}조`);
  }
}
if (failed) {
  console.log(`\n${failed}개 검사 실패`);
  process.exit(1);
}
console.log('\n1조 측정 회귀 통과');
