#!/usr/bin/env node
/**
 * 320px·390px 레이아웃 회귀 테스트.
 *
 * 실제 Chromium으로 index.html을 렌더링해 다음을 검사합니다.
 *  - 비용 목록: 공매도 대차료·시장 충격 행의 라벨/금액 겹침, 가로 넘침
 *  - 부동산: 개발 안내문·개발 버튼의 가로 넘침과 겹침, 하단 바에 영구히 가리는지
 *  - 기업: 인수 시너지(+150%) 문구와 경쟁사 카드 헤더의 겹침·가로 넘침
 *
 * 브라우저는 @sparticuz/chromium(번들 lib 포함)을 사용하므로 별도 시스템 패키지 설치가 필요 없습니다.
 * 실행: node tests/layout-responsive.test.js
 */
'use strict';

// @sparticuz/chromium이 /tmp/al2023/lib를 LD_LIBRARY_PATH에 넣고 압축을 풀도록
// Lambda Node 20 환경으로 인식시킵니다. require보다 먼저 설정해야 합니다.
process.env.AWS_LAMBDA_JS_RUNTIME = 'nodejs20.x';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium: playwrightChromium } = require('playwright-core');
const chromium = require('@sparticuz/chromium');

const ROOT = path.join(__dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'index.html'));
let pass = 0, fail = 0;

function check(name, ok, detail) {
  if (ok) { pass++; console.log(`PASS ${name}${detail !== undefined ? `  [${detail}]` : ''}`); }
  else { fail++; console.log(`FAIL ${name}${detail !== undefined ? `  [${detail}]` : ''}`); }
}

const WIDTHS = [
  { width: 320, height: 720 },
  { width: 390, height: 844 }
];

function startServer() {
  const server = http.createServer((req, res) => {
    if (req.url === '/' || req.url.startsWith('/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(HTML);
      return;
    }
    res.writeHead(204);
    res.end();
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// 페이지 안에서 공통으로 쓰는 레이아웃 유틸입니다. evaluate 안에서만 사용합니다.
const PAGE_HELPERS = `
  const rect = e => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
  const intersects = (a, b) => a.width > 0 && b.width > 0 && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
  const overflowing = (root, limit) => [...root.querySelectorAll('*')].filter(e => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && (r.right > limit + 1 || r.left < -1);
  }).slice(0, 8).map(e => ({ tag: e.tagName, cls: String(e.className).slice(0, 40), text: (e.innerText || '').trim().slice(0, 30), right: Math.round(e.getBoundingClientRect().right) }));
  const setup = () => {
    state.onboard.dismissed = true; state.onboard.done = true; state.onboard.tutorialDone = true;
    const tr = document.getElementById('tutorialRoot'); if (tr) tr.remove();
    if (typeof closeModal === 'function') closeModal();
    const mr = document.getElementById('modalRoot'); if (mr) mr.innerHTML = '';
    state.paused = true;
    state.cash = 5000000000;
    state.feesTotal = 1234567890123; state.tradeTaxPaid = 987654321098; state.wealthFeePaid = 12345678901;
    state.loanInterestPaid = 23456789012; state.shortBorrowPaid = 34567890123; state.impactPaid = 45678901234;
  };
`;

async function inspect(page, width) {
  const setup = async fn => {
    await page.evaluate(`(() => { ${PAGE_HELPERS} setup(); ${fn} })()`);
    await page.waitForTimeout(120);
  };

  // 1) 비용 목록
  await setup("show('tax');");
  const tax = await page.evaluate(`(() => {
    ${PAGE_HELPERS}
    const root = document.getElementById('tax');
    const list = root.querySelector('.cost-list');
    const rows = [...list.querySelectorAll('.cost-row')].map(r => {
      const label = r.querySelector('span'), value = r.querySelector('b');
      return { text: r.innerText.replace(/\\n/g, ' '), label: rect(label), value: rect(value), row: rect(r) };
    });
    return {
      innerWidth, scrollWidth: document.documentElement.scrollWidth,
      rows, listRight: rect(list).right,
      labelOverlap: rows.filter(x => intersects(x.label, x.value)).map(x => x.text),
      overflowing: overflowing(root, innerWidth)
    };
  })()`);
  check(`[${width}] 비용 목록이 공매도 대차료·시장 충격 행을 포함`, tax.rows.length >= 7 && tax.rows.some(r => r.text.includes('공매도 대차료')) && tax.rows.some(r => r.text.includes('시장 충격')), `${tax.rows.length}행`);
  check(`[${width}] 비용 목록 라벨·금액이 겹치지 않음`, tax.labelOverlap.length === 0, tax.labelOverlap.join(' / '));
  check(`[${width}] 비용 목록이 가로로 넘치지 않음`, tax.scrollWidth <= tax.innerWidth + 1 && tax.overflowing.length === 0, JSON.stringify({ scrollWidth: tax.scrollWidth, innerWidth: tax.innerWidth, overflowing: tax.overflowing }));
  check(`[${width}] 비용 행이 목록 폭 안에 들어옴`, tax.rows.every(r => r.row.right <= tax.listRight + 1 && r.value.right <= tax.innerWidth + 1), tax.rows.map(r => Math.round(r.row.right)).join(','));

  // 2) 부동산 개발 안내·버튼
  await setup("show('realestate');");
  const estate = await page.evaluate(`(() => {
    ${PAGE_HELPERS}
    const root = document.getElementById('realestate');
    const notice = [...root.querySelectorAll('.panel')].find(p => p.textContent.includes('개발은 단계마다'));
    const card = root.querySelector('.asset-card');
    const buttons = card ? [...card.querySelectorAll('.button-row button')] : [];
    const buttonRects = buttons.map(b => ({ text: b.innerText.trim(), ...rect(b) }));
    const buttonOverlap = buttonRects.filter((a, i) => buttonRects.some((b, j) => j > i && intersects(a, b))).map(x => x.text);
    const before = {
      notice: notice ? rect(notice) : null,
      noticeRight: notice ? rect(notice).right : 0,
      cardRight: card ? rect(card).right : 0,
      buttonOverlap,
      buttonsOutside: buttonRects.filter(b => card && b.right > rect(card).right + 1),
      overflowing: overflowing(root, innerWidth)
    };
    window.scrollTo(0, document.documentElement.scrollHeight);
    const bar = document.getElementById('bottomBar');
    const after = {
      noticeBottom: notice ? rect(notice).bottom : 0,
      barTop: bar ? rect(bar).top : innerHeight
    };
    return { innerWidth, scrollWidth: document.documentElement.scrollWidth, ...before, after };
  })()`);
  check(`[${width}] 부동산 개발 안내문이 표시됨`, estate.notice !== null && estate.noticeRight <= estate.innerWidth + 1, JSON.stringify(estate.notice));
  check(`[${width}] 부동산 개발 버튼이 카드 안에서 겹치지 않음`, estate.buttonOverlap.length === 0 && estate.buttonsOutside.length === 0, `${estate.buttonOverlap.join(' / ')} / ${estate.buttonsOutside.length}개 밖`);
  check(`[${width}] 부동산 화면이 가로로 넘치지 않음`, estate.scrollWidth <= estate.innerWidth + 1 && estate.overflowing.length === 0, JSON.stringify({ scrollWidth: estate.scrollWidth, innerWidth: estate.innerWidth, overflowing: estate.overflowing }));
  check(`[${width}] 개발 안내문이 하단 바에 영구히 가려지지 않음`, estate.after.noticeBottom <= estate.after.barTop + 1, `${Math.round(estate.after.noticeBottom)} <= ${Math.round(estate.after.barTop)}`);

  // 3) 인수 시너지
  await setup("show('company'); window.scrollTo(0, 0);");
  const company = await page.evaluate(`(() => {
    ${PAGE_HELPERS}
    const root = document.getElementById('company');
    const section = [...root.querySelectorAll('section')].find(s => s.textContent.includes('인수합병'));
    const heads = section ? [...section.querySelectorAll('.company-head')] : [];
    const headOverlap = [];
    for (const head of heads) {
      const kids = [...head.children].map(rect);
      if (kids.some((a, i) => kids.some((b, j) => j > i && intersects(a, b)))) headOverlap.push(head.innerText.trim().slice(0, 40));
    }
    return {
      innerWidth, scrollWidth: document.documentElement.scrollWidth,
      hasSection: !!section,
      hasSynergy: !!section && section.textContent.includes('통합 시너지 +150%'),
      hasRows: !!section && section.querySelectorAll('.panel').length >= 2,
      headOverlap,
      overflowing: section ? overflowing(section, innerWidth) : []
    };
  })()`);
  check(`[${width}] 인수합병 섹션과 +150% 시너지 문구가 표시됨`, company.hasSection && company.hasSynergy && company.hasRows, JSON.stringify({ section: company.hasSection, synergy: company.hasSynergy, rows: company.hasRows }));
  check(`[${width}] 경쟁사 카드 헤더가 겹치지 않음`, company.headOverlap.length === 0, company.headOverlap.join(' / '));
  check(`[${width}] 인수 화면이 가로로 넘치지 않음`, company.scrollWidth <= company.innerWidth + 1 && company.overflowing.length === 0, JSON.stringify({ scrollWidth: company.scrollWidth, innerWidth: company.innerWidth, overflowing: company.overflowing }));
}

(async () => {
  let server;
  try {
    server = await startServer();
    const port = server.address().port;
    // 이전 실행이 중단돼 바이너리만 남고 lib 번들이 없으면 다시 추출합니다.
    if (fs.existsSync('/tmp/chromium') && !fs.existsSync('/tmp/al2023/lib')) {
      fs.rmSync('/tmp/chromium', { force: true });
    }
    const executablePath = await chromium.executablePath();
    // @sparticuz Chromium은 --single-process로 뜨기 때문에 페이지를 닫으면 브라우저도 종료될 수 있습니다.
    // 너비마다 새 브라우저를 띄워 320px/390px를 서로 독립적으로 검사합니다.
    for (const { width, height } of WIDTHS) {
      const browser = await playwrightChromium.launch({ executablePath, args: chromium.args });
      try {
        const page = await browser.newPage({ viewport: { width, height } });
        page.on('pageerror', e => console.log(`  (page error ${width}px: ${e.message})`));
        await page.goto(`http://127.0.0.1:${port}/index.html`, { waitUntil: 'load' });
        await page.waitForTimeout(250);
        await inspect(page, width);
      } finally {
        await browser.close().catch(() => {});
      }
    }
  } catch (e) {
    fail++;
    console.log(`FAIL 레이아웃 브라우저 실행/측정: ${e.message.split('\n')[0]}`);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
  }
  console.log(`\n== ${pass}/${pass + fail} passed ==`);
  if (fail) process.exit(1);
})();
