#!/usr/bin/env node
'use strict';
/**
 * 1조 측정 회귀 검사.
 * 기본은 pair/contra 기준 시나리오의 도달 여부와 도달 시간을 검사합니다.
 * `--matrix`를 주면 롱온리·숏온리·모멘텀 전략도 같은 조건으로 측정해 표로 보여 줍니다.
 * `--list`는 시뮬레이션 없이 각 전략의 역할만 출력합니다.
 *
 * 1조 목표는 고위험 시장중립(pair/contra)만 대상입니다. 방향성 전략은
 * 위험·수익 비교용 벤치마크이며 16시간 내 미도달이 정상입니다.
 * 자세한 근거는 scripts/trillion-strategy.md를 참고하세요.
 * 실행: npm run trillion:check  /  npm run trillion:matrix
 */
const path = require('path');
const { spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, 'simulate-trillion.js');
const BASELINE = {
  name: 'pair/contra',
  args: ['16', '300', '60', 'pair', 'contra'],
  baseline: true,
  role: '고위험·목표',
  note: '시장중립 2-leg · 공매도 30% 증거금 + 롱',
  // 공모주를 벽시계 창(매시 00~20분)으로 옮기면서 도달 시점이 10시간 48분 → 12시간 18분으로
  // 밀렸고, 국내 상장 종목을 5개에서 12개로 늘린 뒤 다시 10시간 28분으로 당겨졌습니다
  // (측정 근거: scripts/trillion-strategy.md). 상한을 늘려 통과시키는 대신 측정값 주변의
  // 9~13시간 밴드로 검사해, 더 느려지거나 더 쉬워지는 변화를 모두 잡습니다.
  minSeconds: 9 * 3600,
  maxSeconds: 13 * 3600
};
const MATRIX = [
  BASELINE,
  {
    name: 'pair/momentum',
    args: ['12', '300', '60', 'pair', 'momentum'],
    role: '고위험·대조군',
    note: '모멘텀 반대 신호 · 손실 대조군'
  },
  {
    name: 'long/contra',
    args: ['12', '300', '60', 'long', 'contra'],
    role: '방향성·비교군',
    note: '현금 롱 1배 · 레버리지 없음'
  },
  {
    name: 'short/contra',
    args: ['12', '300', '60', 'short', 'contra'],
    role: '고위험·비교군',
    note: '공매도 약 3.3배 · 12시간 목표 대상 아님'
  }
];

function listScenarios() {
  for (const scenario of MATRIX) {
    const target = scenario.baseline ? ' · 1조 목표' : '';
    console.log(`${scenario.name}\t${scenario.role}\t${scenario.note}${target}`);
  }
}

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

function fmtMoney(n) {
  n = Math.round(+n || 0);
  if (Math.abs(n) >= 1e12) return `${(n / 1e12).toFixed(3)}조`;
  if (Math.abs(n) >= 1e8) return `${(n / 1e8).toFixed(1)}억`;
  if (Math.abs(n) >= 1e4) return `${Math.round(n / 1e4).toLocaleString('ko-KR')}만`;
  return `${n.toLocaleString('ko-KR')}원`;
}

function fmtTotals(result) {
  const total = +((result.end || {}).total || 0);
  const peak = +result.peak || 0;
  return `최종 ${fmtMoney(total)} · 고점 ${fmtMoney(peak)} · 거래 ${result.trades || 0}회`;
}

function fmtExposure(result) {
  const ratio = +((result.exposure || {}).ratio || 0);
  return ratio > 0 ? `${ratio.toFixed(2)}배` : '-';
}

function fmtDrawdown(result) {
  const dd = +result.maxDrawdown;
  if (!Number.isFinite(dd) || dd <= 0) return '-';
  // 순자산이 0 이하로 내려가면 고점 대비 100%를 넘는 숫자가 되므로 "100%+"로 줄여 씁니다.
  if (dd >= 1) return '100%+';
  return `${(dd * 100).toFixed(1)}%`;
}

function fmtUnderwater(sec) {
  if (!Number.isFinite(+sec)) return '-';
  const s = Math.max(0, Math.round(+sec));
  return `${Math.floor(s / 3600)}시간 ${Math.floor(s % 3600 / 60)}분`;
}

// 한글·전각 문자는 터미널에서 2칸을 차지하므로 그 기준으로 너비를 맞춥니다.
function printTable(header, body) {
  const width = s => [...s].reduce((n, ch) => n + (/[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/.test(ch) ? 2 : 1), 0);
  const widths = header.map((h, i) => Math.max(width(h), ...body.map(r => width(r[i]))));
  const line = cells => cells.map((c, i) => c + ' '.repeat(widths[i] - width(c))).join('  ').trimEnd();
  console.log(line(header));
  console.log(widths.map(w => '-'.repeat(w)).join('  '));
  for (const row of body) console.log(line(row));
}

if (process.argv.includes('--list')) {
  listScenarios();
  process.exit(0);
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
    if (scenario.baseline) {
      if (!result.reached) {
        failed++;
        console.log(`FAIL ${scenario.name}: 1조원에 도달하지 못했습니다 (최종 ${(total / 1e12).toFixed(3)}조)`);
      } else if (result.seconds < scenario.minSeconds || result.seconds > scenario.maxSeconds) {
        failed++;
        console.log(`FAIL ${scenario.name}: 도달 시간이 허용 범위를 벗어났습니다 (${fmtTime(result.seconds)})`);
      } else {
        console.log(`PASS ${scenario.name} [${scenario.role}]: ${fmtTime(result.seconds)} · ${fmtTotals(result)} · 노출 ${fmtExposure(result)} · 낙폭 ${fmtDrawdown(result)}`);
      }
    } else {
      console.log(`${result.reached ? 'REACH' : 'BENCH'} ${scenario.name} [${scenario.role}]: ${result.reached ? fmtTime(result.seconds) : '12시간 내 미도달'} · ${fmtTotals(result)} · 노출 ${fmtExposure(result)} · 낙폭 ${fmtDrawdown(result)}`);
    }
  } catch (e) {
    failed++;
    console.log(`FAIL ${scenario.name}: ${e.message}`);
  }
}

if (matrix && rows.length) {
  console.log('\n전략별 요약');
  printTable(
    ['전략', '역할', '도달', '최종 순자산', '고점', '총노출', '최대낙폭', '거래'],
    rows.map(({ scenario, result }) => [
      scenario.name,
      scenario.role,
      result.reached ? fmtTime(result.seconds) : '12시간 내 미도달',
      fmtMoney(+((result.end || {}).total || 0)),
      fmtMoney(result.peak),
      fmtExposure(result),
      fmtDrawdown(result),
      `${result.trades || 0}회`
    ])
  );
  console.log('\n전략별 비용·회복');
  printTable(
    ['전략', '수수료', '거래세', '관리수수료', '대출이자', '대차·충격', '비용 합계', '최종 대비', '최장 수중', '파산'],
    rows.map(({ scenario, result }) => {
      const costs = result.costs || {};
      const total = +(costs.total || 0);
      const final = +((result.end || {}).total || 0);
      return [
        scenario.name,
        fmtMoney(costs.fees),
        fmtMoney(costs.tradeTax),
        fmtMoney(costs.wealthFee),
        fmtMoney(costs.loanInterest),
        fmtMoney((+costs.borrow || 0) + (+costs.impact || 0)),
        fmtMoney(total),
        final > 0 ? `${(total / final * 100).toFixed(2)}%` : '-',
        fmtUnderwater(result.maxUnderwater),
        `${((result.end || {}).bankruptcies || 0)}회`
      ];
    })
  );
  console.log('\n※ 총노출 = 첫 진입 시 (롱 평가액 + 공매도 명목가) ÷ 순자산. 최대낙폭 = 고점 대비 최대 하락률.');
  console.log('   낙폭 100%+ = 고점 대비 순자산이 0 이하로 내려간 경우입니다.');
  console.log('※ 최장 수중 = 고점을 회복하지 못한 채 머문 최장 시간. 비용 = 수수료 + 거래세 + 관리수수료 + 대출이자 + 대차료 + 시장 충격.');
  console.log('※ 1조 목표는 고위험 시장중립 pair/contra 전용입니다.');
  console.log('   long/short/momentum은 위험·수익 비교용 벤치마크이며, 12시간 내 미도달이 정상입니다.');
}
if (failed) {
  console.log(`\n${failed}개 검사 실패`);
  process.exit(1);
}
console.log('\n1조 측정 회귀 통과');
