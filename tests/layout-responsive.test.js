#!/usr/bin/env node
/**
 * 320px·390px 레이아웃 회귀 테스트.
 *
 * 실제 Chromium으로 index.html을 렌더링해 다음을 검사합니다.
 *  - 비용 목록: 공매도 대차료·시장 충격 행의 라벨/금액 겹침, 가로 넘침
 *  - 부동산: 개발 안내문·개발 버튼의 가로 넘침과 겹침, 하단 바에 영구히 가리는지
 *  - 기업: 인수 시너지(+150%) 문구와 경쟁사 카드 헤더의 겹침·가로 넘침
 *  - 대시보드·포트폴리오(9개 탭)·경제·공매도: 카드/행/버튼의 가로 넘침과 겹침,
 *    하단 바가 마지막 내용을 가리는지
 *  - 나머지 주요 메뉴(주식·금융상품·리더보드·환생·도움말·설정): 가로 넘침과 빈 화면 여부
 *  - 모바일 온보딩·모달·토스트(최대 5개)와 고정 거래 바·스티키 독의 실제 겹침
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
// 실제 한국어 글리프로 측정하기 위한 Noto Sans KR(가변 폰트).
// 숫자·영문은 기존처럼 Arial을 쓰고, 한글만 Noto Sans KR로 대체되도록
// 한글 서브셋 @font-face만 추려서 제공합니다.
const FONT_DIR = path.join(ROOT, 'node_modules', '@fontsource-variable', 'noto-sans-kr');
const FONT_CSS = fs.readFileSync(path.join(FONT_DIR, 'index.css'), 'utf8')
  .split(/(?=@font-face)/)
  .filter(block => /src: url\(\.\/files\/noto-sans-kr-\d+-wght-normal\.woff2\)/.test(block))
  .join('')
  .replaceAll("'Noto Sans KR Variable'", "'Noto Sans KR'");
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
    if (req.url === '/layout-font/index.css') {
      res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
      res.end(FONT_CSS);
      return;
    }
    if (req.url.startsWith('/layout-font/files/')) {
      const name = path.basename(req.url);
      if (!/^noto-sans-kr-\d+-wght-normal\.woff2$/.test(name)) { res.writeHead(404); res.end(); return; }
      const file = path.join(FONT_DIR, 'files', name);
      if (!fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': 'font/woff2', 'Cache-Control': 'public, max-age=3600' });
      res.end(fs.readFileSync(file));
      return;
    }
    res.writeHead(204);
    res.end();
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// 페이지가 한국어 폰트를 실제로 사용하도록 CSS를 넣고, 모든 한글 음절을
// 미리 로드해 화면을 바꿀 때마다 폴백 폭으로 측정되는 일이 없게 합니다.
async function installKoreanFont(page) {
  await page.addStyleTag({ url: '/layout-font/index.css' });
  await page.evaluate(async () => {
    const allHangul = Array.from({ length: 11172 }, (_, i) => String.fromCharCode(0xAC00 + i)).join('');
    await document.fonts.load('16px "Noto Sans KR"', allHangul);
    await document.fonts.ready;
  });
  await page.waitForTimeout(100);
  const font = await page.evaluate(() => {
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.font = '16px "Noto Sans KR"';
    return {
      loaded: document.fonts.check('16px "Noto Sans KR"', '총자산'),
      width: ctx.measureText('총자산').width,
      family: getComputedStyle(document.body).fontFamily
    };
  });
  if (!font.loaded || font.width < 30) throw new Error(`한국어 폰트 로드 실패: ${JSON.stringify(font)}`);
  return font;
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

// 새 화면 검사용 데이터. 실제 화면에서 긴 이름·큰 금액·여러 행이 들어와도
// 320px에서 넘치지 않는지 확인하기 위해 일부러 넉넉한 값을 넣습니다.
const SCREEN_SEED = `
  state.cash = 5123456789012;
  state.loan = 1234567890123;
  state.news = ['아주 긴 속보 제목이 들어왔을 때 좁은 화면에서도 넘치지 않는지 확인하는 문장입니다.', '두 번째 속보도 충분히 길게 작성해 레이아웃을 확인합니다.', '세 번째 속보'];
  state.logs = Array.from({ length: 30 }, (_, i) => '아주 긴 거래 로그 기록입니다 '.repeat(3) + i);
  state.targetGoal = 100000000000000;
  state.riskCap = 5;
  const seededStock = stocks.find(s => !isIndexFund(s));
  if (seededStock) {
    seededStock.name = '대한민국초장기성장배당우선주';
    seededStock.ticker = 'LONGTICKER';
    seededStock.theme = '아주 긴 테마 이름';
    seededStock.own = 123456;
    seededStock.avgBuy = seededStock.price * 0.7;
  }
  if (products[0]) { products[0].amount = 1234567890123; products[0].name = '초장기 고금리 정기예금 상품'; }
  const seededEstate = ESTATES[0];
  state.estate[seededEstate.id] = { qty: 1234, avgBuy: estatePrice(seededEstate.id) * 0.9 };
  state.metals.gold = { qty: 123456, avg: metalPrice('gold') * 0.9 };
  state.shorts = Array.from({ length: 3 }, (_, i) => ({ id: 'layout-short-' + i, stockId: seededStock ? seededStock.id : stocks[0].id, qty: 100 + i, entry: (seededStock ? seededStock.price : stocks[0].price) * 1.1, margin: (seededStock ? seededStock.price : stocks[0].price) * 30, at: 0 }));
  state.company = { name: '대한민국초장기복합금융그룹', level: 5, valuation: 9123456789012, book: 8000000000000, revenue: 1000000000000, profit: 200000000000, payout: 0.3, risk: 0.1, upkeep: 1000000000, acquired: {} };
  state.ui = Object.assign({}, state.ui, { assetTab: 'overview', dashMore: true });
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

  // 4) 대시보드·포트폴리오·경제·공매도, 그리고 나머지 주요 메뉴.
  await page.evaluate(`(() => { ${PAGE_HELPERS} setup(); ${SCREEN_SEED} })()`);
  await page.waitForTimeout(120);

  const snapshot = async id => page.evaluate(`(() => {
    ${PAGE_HELPERS}
    const root = document.getElementById('${id}');
    if (!root) return { missing: true };
    const overlapSelectors = '.holding-row,.breakdown-row,.snap-row,.metric,.kpi,.page-head,.section-head,.button-row,.subtabs,.inline-form,.company-head,.card .top';
    const overlaps = [];
    for (const row of root.querySelectorAll(overlapSelectors)) {
      const kids = [...row.children].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }).map(rect);
      for (let i = 0; i < kids.length; i++) for (let j = i + 1; j < kids.length; j++) {
        if (intersects(kids[i], kids[j])) overlaps.push(((row.innerText || row.className || row.tagName) + '').trim().slice(0, 45));
      }
    }
    const activePanel = root.querySelector('.atab-panel:not([hidden])');
    const more = root.querySelector('.dash-more');
    const content = root.innerText.trim();
    const docScrollWidth = document.documentElement.scrollWidth;
    const overflowingElements = overflowing(root, innerWidth);
    window.scrollTo(0, document.documentElement.scrollHeight);
    const bar = document.getElementById('bottomBar');
    const visibleChildren = [...root.children].filter(e => e.getBoundingClientRect().height > 0);
    const last = visibleChildren[visibleChildren.length - 1];
    return {
      missing: false, content, contentLength: content.length, activeText: activePanel ? activePanel.innerText : content,
      moreVisible: more ? !more.hidden && more.getBoundingClientRect().height > 0 : null,
      scrollWidth: docScrollWidth, innerWidth, overflowing: overflowingElements,
      overlaps: [...new Set(overlaps)].slice(0, 8),
      lastBottom: last ? last.getBoundingClientRect().bottom : 0,
      barTop: bar ? bar.getBoundingClientRect().top : innerHeight
    };
  })()`);

  const assertScreen = (label, s, minContent = 100) => {
    check(`${label} 화면이 비어 있지 않음`, !s.missing && s.contentLength >= minContent, JSON.stringify({ missing: s.missing, length: s.contentLength }));
    check(`${label} 가로 넘침이 없음`, !s.missing && s.scrollWidth <= s.innerWidth + 1 && s.overflowing.length === 0, JSON.stringify({ scrollWidth: s.scrollWidth, innerWidth: s.innerWidth, overflowing: s.overflowing }));
    check(`${label} 카드·행·버튼이 겹치지 않음`, !s.missing && s.overlaps.length === 0, (s.overlaps || []).join(' / '));
    check(`${label} 하단 바가 마지막 내용을 가리지 않음`, !s.missing && s.lastBottom <= s.barTop + 1, `${Math.round(s.lastBottom || 0)} <= ${Math.round(s.barTop || 0)}`);
  };

  // 공모주 화면: 실제로 나올 수 있는 가장 긴 이름이 좁은 화면에서 넘치지 않고 카드 안에서 줄바꿈되는지 봅니다.
  const ipoLayout = await page.evaluate(`(() => {
    const byLen = arr => arr.slice().sort((x, y) => y.length - x.length)[0];
    const mod = byLen(IPO_SERIES_MODS);
    const cand = IPO_POOL.map(b => ({ base: b, name: b.name + ' ' + mod + ' ' + byLen(IPO_SERIES_HEADS[b.id] || IPO_SERIES_HEADS_FALLBACK) }));
    const pick = cand.sort((x, y) => y.name.length - x.name.length)[0];
    state.ipo = { offer: { id: 'ipo_layout_probe', name: pick.name, ticker: 'LAYOUT', theme: pick.base.theme, qty: 100000, price: 25000, closeAtMs: dayClockMs() + 600000, subscribed: 0, mine: 0, lastAction: null }, nextAt: 0, history: [] };
    show('ipo'); window.scrollTo(0, 0);
    const root = document.getElementById('ipo');
    const head = root.querySelector('.company-head');
    const h2 = head ? head.querySelector('h2') : null;
    if (!h2) return { missing: true };
    const hr = head.getBoundingClientRect(), nr = h2.getBoundingClientRect();
    const style = getComputedStyle(h2);
    return {
      missing: false,
      name: pick.name,
      docOverflow: document.documentElement.scrollWidth - innerWidth,
      rootOverflow: root.scrollWidth - root.clientWidth,
      h2Clipped: h2.scrollWidth - h2.clientWidth,
      insideCard: nr.right <= hr.right + 1 && nr.left >= hr.left - 1,
      lines: Math.round(nr.height / (parseFloat(style.lineHeight) || 22)),
      headChildrenOverlap: (() => {
        const kids = [...head.children].map(e => e.getBoundingClientRect()).filter(r => r.width > 0 && r.height > 0);
        for (let i = 0; i < kids.length; i++) for (let j = i + 1; j < kids.length; j++) {
          const a = kids[i], b = kids[j];
          if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) return true;
        }
        return false;
      })()
    };
  })()`);
  check(`[${width}] 가장 긴 공모주 이름이 화면을 넘치지 않음`, !ipoLayout.missing && ipoLayout.docOverflow <= 1 && ipoLayout.rootOverflow <= 1, JSON.stringify({ name: ipoLayout.name, doc: ipoLayout.docOverflow, root: ipoLayout.rootOverflow }));
  check(`[${width}] 긴 공모주 이름이 카드 안에서 줄바꿈됨`, !ipoLayout.missing && ipoLayout.h2Clipped <= 1 && ipoLayout.insideCard && !ipoLayout.headChildrenOverlap, JSON.stringify({ clipped: ipoLayout.h2Clipped, inside: ipoLayout.insideCard, lines: ipoLayout.lines, overlap: ipoLayout.headChildrenOverlap }));

  await page.evaluate("show('dashboard'); window.scrollTo(0, 0);");
  await page.waitForTimeout(100);
  const dashboard = await snapshot('dashboard');
  check(`[${width}] 대시보드 펼침 영역과 주요 섹션이 표시됨`, dashboard.moreVisible === true && dashboard.content.includes('자산 구성') && dashboard.content.includes('시장 스냅샷') && dashboard.content.includes('생활비 벌기'), JSON.stringify({ more: dashboard.moreVisible, length: dashboard.contentLength }));
  assertScreen(`[${width}] 대시보드`, dashboard, 500);

  await page.evaluate("show('portfolio'); window.scrollTo(0, 0);");
  const portfolioTabs = [
    ['overview', '자산배분 코치'], ['stocks', '대한민국초장기성장배당우선주'], ['finance', '초장기 고금리 정기예금 상품'],
    ['estate', '부동산'], ['metals', '실물자산'], ['company', '대한민국초장기복합금융그룹'],
    ['journal', '성과 분석'], ['growth', '오늘의 미션'], ['risk', '리스크']
  ];
  const portfolioOverflow = [], portfolioOverlaps = [], portfolioCovered = [], portfolioEmpty = [];
  for (const [tab, expected] of portfolioTabs) {
    await page.evaluate(`state.ui.assetTab = '${tab}'; portfolio(); window.scrollTo(0, 0);`);
    await page.waitForTimeout(80);
    const s = await snapshot('portfolio');
    if (s.missing || !s.activeText.includes(expected)) portfolioEmpty.push(tab);
    if (s.scrollWidth > s.innerWidth + 1 || s.overflowing.length) portfolioOverflow.push(tab);
    if (s.overlaps.length) portfolioOverlaps.push(`${tab}:${s.overlaps[0]}`);
    if (s.lastBottom > s.barTop + 1) portfolioCovered.push(`${tab}(${Math.round(s.lastBottom)}>${Math.round(s.barTop)})`);
  }
  check(`[${width}] 포트폴리오 9개 탭이 모두 내용을 표시함`, portfolioEmpty.length === 0, portfolioEmpty.join(','));
  check(`[${width}] 포트폴리오 9개 탭이 가로로 넘치지 않음`, portfolioOverflow.length === 0, portfolioOverflow.join(','));
  check(`[${width}] 포트폴리오 9개 탭의 카드·행·버튼이 겹치지 않음`, portfolioOverlaps.length === 0, portfolioOverlaps.join(' / '));
  check(`[${width}] 포트폴리오 9개 탭의 마지막 내용이 하단 바에 가리지 않음`, portfolioCovered.length === 0, portfolioCovered.join(','));

  await page.evaluate("show('economy'); window.scrollTo(0, 0);");
  await page.waitForTimeout(100);
  const economy = await snapshot('economy');
  check(`[${width}] 경제 화면의 KPI·목표 섹션이 표시됨`, economy.content.includes('경제 현황') && economy.content.includes('내 자산 목표') && (economy.activeText.match(/경기 국면/g) || []).length >= 1, `length ${economy.contentLength}`);
  assertScreen(`[${width}] 경제`, economy, 500);

  await page.evaluate("show('short'); window.scrollTo(0, 0);");
  await page.waitForTimeout(100);
  const short = await snapshot('short');
  const shortRows = await page.evaluate("document.querySelectorAll('#short .holding-row.compact').length");
  check(`[${width}] 공매도 포지션·위험 설정이 표시됨`, short.content.includes('공매도 실행') && short.content.includes('총노출') && short.content.includes('최대 노출 설정') && shortRows >= 3, `${shortRows}개 포지션`);
  assertScreen(`[${width}] 공매도`, short, 500);

  const otherScreens = [['domestic', '국내 주식'], ['banking', '금융상품'], ['leaderboard', '리더보드'], ['rebirth', '환생'], ['guide', '게임 방법'], ['settings', '설정']];
  const otherIssues = [];
  for (const [id, expected] of otherScreens) {
    await page.evaluate(`show('${id}'); window.scrollTo(0, 0);`);
    await page.waitForTimeout(80);
    const s = await snapshot(id);
    if (s.missing || !s.content.includes(expected)) otherIssues.push(`${id}:내용`);
    if (s.scrollWidth > s.innerWidth + 1 || s.overflowing.length) otherIssues.push(`${id}:넘침`);
    if (s.overlaps.length) otherIssues.push(`${id}:겹침`);
    if (s.lastBottom > s.barTop + 1) otherIssues.push(`${id}:가림`);
  }
  check(`[${width}] 나머지 주요 메뉴도 넘침·겹침·가림이 없음`, otherIssues.length === 0, otherIssues.join(' / '));

  // 5) 온보딩·모달·토스트와 스크롤 중 고정 바·스티키 매도 바.
  await setup("show('dashboard'); window.scrollTo(0, 0);");
  await page.evaluate("startTutorial(true);");
  await page.waitForTimeout(500);
  const tutorialOverlay = async () => page.evaluate(`(() => {
    ${PAGE_HELPERS}
    const card = document.querySelector('.tutorial-card');
    const bottomBar = document.getElementById('bottomBar');
    const mobileBar = document.getElementById('mobileTradeBar');
    const c = card ? rect(card) : null;
    const b = rect(bottomBar);
    const mobileOn = !!mobileBar && mobileBar.classList.contains('on') && rect(mobileBar).width > 0;
    const m = mobileOn ? rect(mobileBar) : null;
    const buttons = card ? [...card.querySelectorAll('button,input')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }).map(rect) : [];
    const buttonOverlap = [];
    for (let i = 0; i < buttons.length; i++) for (let j = i + 1; j < buttons.length; j++) {
      if (intersects(buttons[i], buttons[j])) buttonOverlap.push(i + '-' + j);
    }
    return {
      exists: !!card, card: c, bottomBar: b, mobileBar: m, mobileOn,
      buttonOverlap,
      overflowing: card ? overflowing(card, innerWidth) : [],
      scrollWidth: document.documentElement.scrollWidth, innerWidth,
      viewportHeight: innerHeight
    };
  })()`);

  const tutorialFirst = await tutorialOverlay();
  check(`[${width}] 온보딩 카드가 뷰포트 안에 표시됨`, tutorialFirst.exists && tutorialFirst.card.left >= -1 && tutorialFirst.card.right <= tutorialFirst.innerWidth + 1 && tutorialFirst.card.top >= -1 && tutorialFirst.card.bottom <= tutorialFirst.viewportHeight + 1, JSON.stringify(tutorialFirst.card));
  check(`[${width}] 온보딩 카드가 하단 바를 가리지 않음`, tutorialFirst.exists && tutorialFirst.card.bottom <= tutorialFirst.bottomBar.top + 1, `${Math.round(tutorialFirst.card && tutorialFirst.card.bottom)} <= ${Math.round(tutorialFirst.bottomBar.top)}`);
  check(`[${width}] 온보딩 카드 내부 버튼이 겹치지 않고 가로로 넘치지 않음`, tutorialFirst.exists && tutorialFirst.buttonOverlap.length === 0 && tutorialFirst.overflowing.length === 0 && tutorialFirst.scrollWidth <= tutorialFirst.innerWidth + 1, JSON.stringify({ overlap: tutorialFirst.buttonOverlap, overflow: tutorialFirst.overflowing }));

  await page.evaluate("tutorialNext();");
  await page.waitForTimeout(500);
  const tutorialDomestic = await tutorialOverlay();
  check(`[${width}] 주식 화면 온보딩이 모바일 거래 바를 가리지 않음`, tutorialDomestic.exists && tutorialDomestic.mobileOn && tutorialDomestic.card.bottom <= tutorialDomestic.mobileBar.top + 1 && tutorialDomestic.card.bottom <= tutorialDomestic.bottomBar.top + 1, JSON.stringify({ card: tutorialDomestic.card, mobile: tutorialDomestic.mobileBar, bottom: tutorialDomestic.bottomBar }));
  check(`[${width}] 주식 화면 온보딩 카드도 뷰포트 안에 들어옴`, tutorialDomestic.exists && tutorialDomestic.card.left >= -1 && tutorialDomestic.card.right <= tutorialDomestic.innerWidth + 1 && tutorialDomestic.card.top >= -1 && tutorialDomestic.card.bottom <= tutorialDomestic.viewportHeight + 1 && tutorialDomestic.buttonOverlap.length === 0 && tutorialDomestic.overflowing.length === 0, JSON.stringify({ card: tutorialDomestic.card, overlap: tutorialDomestic.buttonOverlap, overflow: tutorialDomestic.overflowing }));

  // 안내가 3줄 이상으로 늘어난 경우에도 측정된 바 높이만큼 온보딩을 올립니다.
  await page.evaluate(() => {
    const info = document.getElementById('mobileTradeInfo');
    if (info) {
      info.style.display = 'block';
      info.innerHTML = '<div>연금저축 · 매수 가능 123,456주 · 매도 가능 123,456주</div><div>예상 세금 123,456,789원 · 세후 987,654,321원</div><div>세금 안내 세 번째 줄도 바 높이에 포함합니다.</div>';
    }
  });
  await page.waitForTimeout(120);
  const tutorialLongInfo = await tutorialOverlay();
  check(`[${width}] 거래 바 안내 3줄에서도 온보딩이 바를 가리지 않음`, tutorialLongInfo.exists && tutorialLongInfo.mobileOn && tutorialLongInfo.mobileBar.height > 80 && tutorialLongInfo.card.bottom <= tutorialLongInfo.mobileBar.top + 1 && tutorialLongInfo.card.bottom <= tutorialLongInfo.bottomBar.top + 1 && tutorialLongInfo.card.top >= -1 && tutorialLongInfo.card.bottom <= tutorialLongInfo.viewportHeight + 1, JSON.stringify({ card: tutorialLongInfo.card, mobile: tutorialLongInfo.mobileBar }));
  await page.evaluate(() => {
    const info = document.getElementById('mobileTradeInfo');
    if (info) info.style.display = '';
    renderMobileTradeInfo();
  });
  await page.waitForTimeout(80);
  await page.evaluate("skipTutorial();");
  await page.waitForTimeout(80);

  const modalOverlay = async () => page.evaluate(`(() => {
    ${PAGE_HELPERS}
    const root = document.getElementById('modalRoot');
    const box = root.querySelector('.modal-box');
    const bottomBar = document.getElementById('bottomBar');
    const close = box ? box.querySelector('.modal-close') : null;
    const buttons = box ? [...box.querySelectorAll('button,input,select')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }).map(rect) : [];
    const buttonOverlap = [];
    for (let i = 0; i < buttons.length; i++) for (let j = i + 1; j < buttons.length; j++) {
      if (intersects(buttons[i], buttons[j])) buttonOverlap.push(i + '-' + j);
    }
    const b = box ? rect(box) : null;
    const cr = close ? rect(close) : null;
    return {
      on: root.classList.contains('on'), box: b, close: cr,
      closeInside: !!b && !!cr && cr.left >= b.left - 1 && cr.right <= b.right + 1 && cr.top >= b.top - 1 && cr.bottom <= b.bottom + 1,
      bottomBar: rect(bottomBar),
      buttonOverlap,
      overflowing: box ? overflowing(box, innerWidth) : [],
      scrollWidth: document.documentElement.scrollWidth, innerWidth, viewportHeight: innerHeight,
      scrollHeight: box ? box.scrollHeight : 0, clientHeight: box ? box.clientHeight : 0,
      overflowY: box ? getComputedStyle(box).overflowY : ''
    };
  })()`);

  await page.evaluate("openNotifModal();");
  await page.waitForTimeout(80);
  const notif = await modalOverlay();
  check(`[${width}] 알림 모달이 뷰포트 안에 표시됨`, notif.on && notif.box && notif.box.left >= -1 && notif.box.right <= notif.innerWidth + 1 && notif.box.top >= -1 && notif.box.bottom <= notif.viewportHeight + 1, JSON.stringify(notif.box));
  check(`[${width}] 알림 모달의 닫기·내부 버튼이 겹치지 않고 모달 안에 있음`, notif.closeInside && notif.buttonOverlap.length === 0 && notif.overflowing.length === 0 && notif.scrollWidth <= notif.innerWidth + 1, JSON.stringify({ close: notif.closeInside, overlap: notif.buttonOverlap, overflow: notif.overflowing }));
  check(`[${width}] 알림 모달이 하단 바 위에 표시됨`, notif.box && notif.box.bottom <= notif.bottomBar.top + 1, `${Math.round(notif.box && notif.box.bottom)} <= ${Math.round(notif.bottomBar.top)}`);
  await page.evaluate("closeModal();");

  await page.evaluate(() => openModal('아주 긴 알림', '<p>' + '아주 긴 알림 내용이 좁은 화면에서도 넘치지 않고 모달 안에서 스크롤되는지 확인합니다. '.repeat(40) + '</p><div class="button-row"><button class="ghost">나중에</button><button class="buy">확인</button></div>'));
  await page.waitForTimeout(80);
  const longModal = await modalOverlay();
  check(`[${width}] 긴 모달이 뷰포트 안에서 내부 스크롤됨`, longModal.on && longModal.box && longModal.box.top >= -1 && longModal.box.bottom <= longModal.viewportHeight + 1 && longModal.scrollHeight > longModal.clientHeight + 1 && /auto|scroll/.test(longModal.overflowY), JSON.stringify({ box: longModal.box, scrollHeight: longModal.scrollHeight, clientHeight: longModal.clientHeight, overflowY: longModal.overflowY }));
  check(`[${width}] 긴 모달의 버튼이 가로로 넘치거나 겹치지 않음`, longModal.box && longModal.closeInside && longModal.buttonOverlap.length === 0 && longModal.overflowing.length === 0 && longModal.scrollWidth <= longModal.innerWidth + 1, JSON.stringify({ overlap: longModal.buttonOverlap, overflow: longModal.overflowing }));
  await page.evaluate(`(() => {
    const box = document.querySelector('.modal-box');
    if (box) box.scrollTop = box.scrollHeight;
  })()`);
  const longModalBottom = await page.evaluate(`(() => {
    ${PAGE_HELPERS}
    const box = document.querySelector('.modal-box');
    const row = box && box.querySelector('.button-row');
    const b = box ? rect(box) : null;
    const r = row ? rect(row) : null;
    const buttons = row ? [...row.querySelectorAll('button')].map(rect) : [];
    return { box: b, row: r, buttons, overflowing: box ? overflowing(box, innerWidth) : [] };
  })()`);
  check(`[${width}] 긴 모달 하단 버튼이 모달 안에서 보임`, longModalBottom.box && longModalBottom.row && longModalBottom.row.left >= longModalBottom.box.left - 1 && longModalBottom.row.right <= longModalBottom.box.right + 1 && longModalBottom.row.bottom <= longModalBottom.box.bottom + 1 && longModalBottom.overflowing.length === 0, JSON.stringify(longModalBottom));
  await page.evaluate("closeModal();");

  await setup("show('domestic'); window.scrollTo(0, 0); renderMobileTradeBar(); state.notify.toastMax = 5; document.getElementById('toastWrap').innerHTML = ''; for (let i = 0; i < 5; i++) showToast('긴 알림 제목 ' + i, '아주 긴 토스트 내용이 좁은 화면에서도 넘치지 않고 고정 바와 겹치지 않는지 확인합니다. '.repeat(2));");
  await page.waitForTimeout(100);
  const toast = await page.evaluate(`(() => {
    ${PAGE_HELPERS}
    const wrap = document.getElementById('toastWrap');
    const mobileBar = document.getElementById('mobileTradeBar');
    const bottomBar = document.getElementById('bottomBar');
    const items = [...wrap.querySelectorAll('.toast')].map(rect);
    const pairOverlap = [];
    for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
      if (intersects(items[i], items[j])) pairOverlap.push(i + '-' + j);
    }
    const w = rect(wrap), m = rect(mobileBar), b = rect(bottomBar);
    return {
      count: items.length, wrap: w, items, mobileBar: m, bottomBar: b,
      mobileOn: mobileBar.classList.contains('on'),
      pairOverlap,
      coversBottom: intersects(w, b), coversMobile: intersects(w, m),
      itemCoversBottom: items.some(r => intersects(r, b)),
      itemCoversMobile: items.some(r => intersects(r, m)),
      overflowing: overflowing(wrap, innerWidth),
      scrollWidth: document.documentElement.scrollWidth, innerWidth, viewportHeight: innerHeight
    };
  })()`);
  check(`[${width}] 토스트 5개가 모바일 거래 바·하단 바를 가리지 않음`, toast.mobileOn && toast.count === 5 && !toast.coversMobile && !toast.coversBottom && !toast.itemCoversMobile && !toast.itemCoversBottom, JSON.stringify({ wrap: toast.wrap, mobile: toast.mobileBar, bottom: toast.bottomBar, count: toast.count }));
  check(`[${width}] 토스트가 뷰포트 안에서 서로 겹치지 않음`, toast.wrap.left >= -1 && toast.wrap.right <= toast.innerWidth + 1 && toast.wrap.top >= -1 && toast.wrap.bottom <= toast.viewportHeight + 1 && toast.items.every(r => r.left >= -1 && r.right <= toast.innerWidth + 1 && r.top >= -1 && r.bottom <= toast.viewportHeight + 1) && toast.pairOverlap.length === 0 && toast.overflowing.length === 0 && toast.scrollWidth <= toast.innerWidth + 1, JSON.stringify({ wrap: toast.wrap, pairOverlap: toast.pairOverlap, overflow: toast.overflowing }));
  await page.evaluate("document.getElementById('toastWrap').innerHTML = ''; state.notify.toastMax = 3;");

  // 안내가 3줄일 때도 토스트가 바 위에 머무는지 확인합니다.
  await setup("show('domestic'); window.scrollTo(0, 0); renderMobileTradeBar(); document.getElementById('toastWrap').innerHTML = '';");
  await page.evaluate(() => {
    const info = document.getElementById('mobileTradeInfo');
    if (info) {
      info.style.display = 'block';
      info.innerHTML = '<div>연금저축 · 매수 가능 123,456주 · 매도 가능 123,456주</div><div>예상 세금 123,456,789원 · 세후 987,654,321원</div><div>세금 안내 세 번째 줄도 바 높이에 포함합니다.</div>';
    }
    for (let i = 0; i < 3; i++) showToast('안내 3줄 토스트 ' + i, '거래 바 안내가 길어져도 토스트가 바와 겹치지 않는지 확인합니다. '.repeat(2));
  });
  await page.waitForTimeout(120);
  const toastLongInfo = await page.evaluate(`(() => {
    ${PAGE_HELPERS}
    const wrap = document.getElementById('toastWrap');
    const mobileBar = document.getElementById('mobileTradeBar');
    const bottomBar = document.getElementById('bottomBar');
    const items = [...wrap.querySelectorAll('.toast')].map(rect);
    return {
      count: items.length, wrap: rect(wrap), mobileBar: rect(mobileBar), bottomBar: rect(bottomBar),
      mobileOn: mobileBar.classList.contains('on'),
      itemCoversMobile: items.some(r => intersects(r, rect(mobileBar))),
      itemCoversBottom: items.some(r => intersects(r, rect(bottomBar))),
      coversMobile: intersects(wrap, mobileBar), coversBottom: intersects(wrap, bottomBar),
      overflowing: overflowing(wrap, innerWidth), innerWidth, viewportHeight: innerHeight
    };
  })()`);
  check(`[${width}] 거래 바 안내 3줄에서도 토스트가 바를 가리지 않음`, toastLongInfo.mobileOn && toastLongInfo.mobileBar.height > 80 && toastLongInfo.count === 3 && !toastLongInfo.coversMobile && !toastLongInfo.coversBottom && !toastLongInfo.itemCoversMobile && !toastLongInfo.itemCoversBottom && toastLongInfo.wrap.top >= -1 && toastLongInfo.wrap.bottom <= toastLongInfo.viewportHeight + 1 && toastLongInfo.overflowing.length === 0, JSON.stringify({ wrap: toastLongInfo.wrap, mobile: toastLongInfo.mobileBar, count: toastLongInfo.count }));
  await page.evaluate("document.getElementById('toastWrap').innerHTML = ''; document.getElementById('mobileTradeInfo').style.display = ''; renderMobileTradeInfo();");

  // 안내 3줄과 토스트 5개를 동시에 띄운 조합도 확인합니다.
  await setup("show('domestic'); window.scrollTo(0, 0); renderMobileTradeBar(); document.getElementById('toastWrap').innerHTML = '';");
  await page.evaluate(() => {
    const info = document.getElementById('mobileTradeInfo');
    if (info) {
      info.style.display = 'block';
      info.innerHTML = '<div>연금저축 · 매수 가능 123,456주 · 매도 가능 123,456주</div><div>예상 세금 123,456,789원 · 세후 987,654,321원</div><div>세금 안내 세 번째 줄도 바 높이에 포함합니다.</div>';
    }
    state.notify.toastMax = 5;
    for (let i = 0; i < 5; i++) showToast('안내 3줄 토스트 ' + i, '거래 바 안내가 3줄이고 토스트가 5개여도 겹치지 않는지 확인합니다. '.repeat(2));
  });
  await page.waitForTimeout(250);
  const toastLongInfo5 = await page.evaluate(`(() => {
    ${PAGE_HELPERS}
    const wrap = document.getElementById('toastWrap');
    const mobileBar = document.getElementById('mobileTradeBar');
    const bottomBar = document.getElementById('bottomBar');
    const w = rect(wrap), m = rect(mobileBar), b = rect(bottomBar);
    const items = [...wrap.querySelectorAll('.toast')].map(rect);
    const visibleParts = items.map(r => {
      const left = Math.max(r.left, w.left), right = Math.min(r.right, w.right);
      const top = Math.max(r.top, w.top), bottom = Math.min(r.bottom, w.bottom);
      return { left, right, top, bottom, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
    }).filter(r => r.width > 1 && r.height > 1);
    const pairOverlap = [];
    for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
      if (intersects(items[i], items[j])) pairOverlap.push(i + '-' + j);
    }
    return {
      count: items.length, wrap: w, mobileBar: m, bottomBar: b,
      mobileOn: mobileBar.classList.contains('on'),
      coversMobile: intersects(w, m), coversBottom: intersects(w, b),
      itemCoversMobile: visibleParts.some(r => intersects(r, m)),
      itemCoversBottom: visibleParts.some(r => intersects(r, b)),
      pairOverlap,
      overflowing: overflowing(wrap, innerWidth), innerWidth, viewportHeight: innerHeight,
      overflowY: getComputedStyle(wrap).overflowY
    };
  })()`);
  check(`[${width}] 거래 바 안내 3줄 + 토스트 5개도 바와 겹치지 않음`, toastLongInfo5.mobileOn && toastLongInfo5.mobileBar.height > 80 && toastLongInfo5.count === 5 && !toastLongInfo5.coversMobile && !toastLongInfo5.coversBottom && !toastLongInfo5.itemCoversMobile && !toastLongInfo5.itemCoversBottom && toastLongInfo5.wrap.left >= -1 && toastLongInfo5.wrap.right <= toastLongInfo5.innerWidth + 1 && toastLongInfo5.wrap.top >= -1 && toastLongInfo5.wrap.bottom <= toastLongInfo5.viewportHeight + 1 && toastLongInfo5.pairOverlap.length === 0 && toastLongInfo5.overflowing.length === 0 && toastLongInfo5.overflowY === 'auto', JSON.stringify({ wrap: toastLongInfo5.wrap, mobile: toastLongInfo5.mobileBar, count: toastLongInfo5.count, pairOverlap: toastLongInfo5.pairOverlap, overflowY: toastLongInfo5.overflowY }));
  await page.evaluate("document.getElementById('toastWrap').innerHTML = ''; state.notify.toastMax = 3; document.getElementById('mobileTradeInfo').style.display = ''; renderMobileTradeInfo();");

  // 스크롤 위치로 겹침을 피하지 않고, 카드를 중앙에 둔 상태와 스티키 독이
  // 하단에 붙은 상태를 그대로 검사합니다.
  await setup("show('domestic'); window.scrollTo(0, 0); renderMobileTradeBar();");
  const scrollChrome = await page.evaluate(`(() => {
    ${PAGE_HELPERS}
    const cards = [...document.querySelectorAll('#domestic .card')];
    const mobileBar = document.getElementById('mobileTradeBar');
    const bottomBar = document.getElementById('bottomBar');
    const m = rect(mobileBar), b = rect(bottomBar);
    const dockStates = [];
    const measureDock = (card, index, mode) => {
      const dock = card.querySelector('.trade-dock');
      if (!dock) { dockStates.push({ index, mode, missing: true }); return; }
      const d = rect(dock);
      const visible = d.width > 0 && d.top < innerHeight && d.bottom > 0;
      const controls = [...dock.querySelectorAll('input,button')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }).map(e => ({ label: (e.innerText || e.ariaLabel || e.tagName || '').trim(), ...rect(e) }));
      dockStates.push({
        index, mode, visible, dock: d,
        stuck: Math.abs(d.bottom - (m.top - 8)) <= 2,
        hitsMobile: intersects(d, m), hitsBottom: intersects(d, b),
        outside: d.left < -1 || d.right > innerWidth + 1 || d.top < -1 || d.bottom > innerHeight + 1,
        controlOutside: controls.filter(r => r.left < d.left - 1 || r.right > d.right + 1 || r.top < d.top - 1 || r.bottom > d.bottom + 1).map(r => r.label),
        controlCovered: controls.filter(r => intersects(r, m) || intersects(r, b)).map(r => r.label)
      });
    };
    for (let i = 0; i < cards.length; i++) {
      const card = cards[i];
      // ① 카드를 화면 중앙에 둔 상태
      const c0 = card.getBoundingClientRect();
      window.scrollTo(0, Math.max(0, window.scrollY + c0.top + c0.height / 2 - innerHeight / 2));
      measureDock(card, i, 'center');
      // ② 카드 하단이 화면 아래로 80px 내려가 스티키 독이 하단에 붙은 상태
      // (독이 카드 위쪽 끝에 걸리지 않도록 카드의 위쪽 여유도 남겨 둡니다.)
      const c1 = card.getBoundingClientRect();
      window.scrollTo(0, Math.max(0, window.scrollY + c1.bottom - innerHeight - 80));
      measureDock(card, i, 'stuck');
    }
    const barControls = [...mobileBar.querySelectorAll('select,input,button')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }).map(rect);
    const barControlsOutside = barControls.filter(r => r.left < m.left - 1 || r.right > m.right + 1 || r.top < m.top - 1 || r.bottom > m.bottom + 1);
    const barControlOverlap = [];
    for (let i = 0; i < barControls.length; i++) for (let j = i + 1; j < barControls.length; j++) {
      if (intersects(barControls[i], barControls[j])) barControlOverlap.push(i + '-' + j);
    }
    return { cards: cards.length, dockStates, mobileBar: m, bottomBar: b, barsOverlap: intersects(m, b), barControls, barControlsOutside, barControlOverlap };
  })()`);
  const centerStates = scrollChrome.dockStates.filter(s => s.mode === 'center');
  const stuckStates = scrollChrome.dockStates.filter(s => s.mode === 'stuck');
  const centerIssues = centerStates.flatMap(s => [
    s.missing ? `#${s.index}:독없음` : null,
    !s.visible ? `#${s.index}:안보임` : null,
    s.hitsMobile ? `#${s.index}:모바일거래바` : null,
    s.hitsBottom ? `#${s.index}:하단바` : null,
    s.outside ? `#${s.index}:뷰포트` : null,
    ...(s.controlOutside || []).map(x => `#${s.index}:밖:${x}`),
    ...(s.controlCovered || []).map(x => `#${s.index}:가림:${x}`)
  ].filter(Boolean));
  check(`[${width}] 카드를 중앙에 둔 상태에서도 매도 독과 입력·버튼이 고정 바에 가리지 않음`, centerStates.length === scrollChrome.cards && centerIssues.length === 0, JSON.stringify({ issues: centerIssues, states: centerStates.map(s => ({ index: s.index, dock: s.dock, stuck: s.stuck })) }));
  const stuckIssues = stuckStates.flatMap(s => [
    s.missing ? `#${s.index}:독없음` : null,
    !s.visible ? `#${s.index}:안보임` : null,
    !s.stuck ? `#${s.index}:하단에붙지않음(${Math.round((s.dock && s.dock.bottom) || 0)}/${Math.round(scrollChrome.mobileBar.top - 8)})` : null,
    s.hitsMobile ? `#${s.index}:모바일거래바` : null,
    s.hitsBottom ? `#${s.index}:하단바` : null,
    s.outside ? `#${s.index}:뷰포트` : null,
    ...(s.controlOutside || []).map(x => `#${s.index}:밖:${x}`),
    ...(s.controlCovered || []).map(x => `#${s.index}:가림:${x}`)
  ].filter(Boolean));
  check(`[${width}] 스티키 독이 하단에 붙은 상태에서도 입력·버튼이 고정 바에 가리지 않음`, stuckStates.length === scrollChrome.cards && stuckIssues.length === 0, JSON.stringify({ issues: stuckIssues, mobile: scrollChrome.mobileBar, bottom: scrollChrome.bottomBar }));
  check(`[${width}] 모바일 거래 바가 하단 바에 겹치지 않음`, !scrollChrome.barsOverlap, JSON.stringify({ mobile: scrollChrome.mobileBar, bottom: scrollChrome.bottomBar }));
  check(`[${width}] 모바일 거래 바의 입력·버튼이 바 안에서 겹치지 않음`, scrollChrome.barControls.length > 0 && scrollChrome.barControlsOutside.length === 0 && scrollChrome.barControlOverlap.length === 0, JSON.stringify({ controls: scrollChrome.barControls.length, outside: scrollChrome.barControlsOutside, overlap: scrollChrome.barControlOverlap }));

  const bottom = await page.evaluate(`(() => {
    const bar = document.getElementById('bottomBar');
    const rects = [...bar.querySelectorAll('button')].map(b => { const r = b.getBoundingClientRect(); return { text: b.innerText.trim(), left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width }; });
    const overlaps = [];
    for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i], b = rects[j];
      if (a.width > 0 && b.width > 0 && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) overlaps.push(a.text + ' <> ' + b.text);
    }
    const r = bar.getBoundingClientRect();
    return { right: r.right, innerWidth, overlaps, buttons: rects.length };
  })()`);
  check(`[${width}] 하단 바 버튼이 화면 안에서 겹치지 않음`, bottom.right <= bottom.innerWidth + 1 && bottom.overlaps.length === 0 && bottom.buttons > 0, JSON.stringify(bottom));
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
        const font = await installKoreanFont(page);
        check(`[${width}] 한국어 폰트가 실제 글리프로 로드됨`, font.loaded && font.width >= 30 && font.family.includes('Noto Sans KR'), JSON.stringify(font));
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
