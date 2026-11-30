#!/usr/bin/env node
/**
 * GitHub Pages 하위 경로(/stock-market/) 회귀 테스트.
 *
 * 실제 Chromium으로 GitHub Pages 프로젝트 사이트와 같은 정적 서버를 열어 다음을 검사합니다.
 *  - /stock-market/ 아래에서 manifest·icon·서비스워커가 그 경로 기준으로 로드되는지
 *  - /stock-market/dashboard 같은 직접 주소가 404.html fallback을 거쳐 앱 화면을 여는지
 *  - 탭을 눌렀을 때 주소가 /stock-market/<화면>으로 바뀌고 새로고침해도 유지되는지
 *  - 서로 다른 두 브라우저가 같은 하루 시세(같은 종목 가격)를 보는지
 *
 * 서버는 GitHub Pages의 동작을 흉내 냅니다.
 *  - /stock-market/           → index.html (200)
 *  - /stock-market/<실제 파일> → 파일 (200)
 *  - 그 밖의 /stock-market/*   → index.html 대신 404.html (404)
 *
 * 실행: node tests/pages-subpath.test.js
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
const PREFIX = '/stock-market/';
const FILES = {
  'index.html': 'text/html; charset=utf-8',
  '404.html': 'text/html; charset=utf-8',
  'sw.js': 'text/javascript; charset=utf-8',
  'manifest.webmanifest': 'application/manifest+json',
  'icon.svg': 'image/svg+xml'
};
const ROUTE_PATHS = new Set([
  '/stock-market/dashboard', '/stock-market/assets', '/stock-market/portfolio',
  '/stock-market/stocks/foreign', '/stock-market/stocks/domestic', '/stock-market/realestate'
]);

let pass = 0, fail = 0;
function check(name, ok, detail) {
  if (ok) { pass++; console.log(`PASS ${name}${detail !== undefined ? `  [${detail}]` : ''}`); }
  else { fail++; console.log(`FAIL ${name}${detail !== undefined ? `  [${detail}]` : ''}`); }
}

function startServer() {
  const server = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://127.0.0.1').pathname;
    // GitHub Pages는 /stock-market을 /stock-market/로 넘깁니다.
    if (p === '/stock-market') {
      res.writeHead(301, { Location: PREFIX });
      res.end();
      return;
    }
    if (!p.startsWith(PREFIX)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    const rel = p.slice(PREFIX.length);
    if (!rel || rel === 'index.html') {
      res.writeHead(200, { 'Content-Type': FILES['index.html'], 'Cache-Control': 'no-store' });
      res.end(fs.readFileSync(path.join(ROOT, 'index.html')));
      return;
    }
    if (FILES[rel]) {
      res.writeHead(200, { 'Content-Type': FILES[rel], 'Cache-Control': 'no-store' });
      res.end(fs.readFileSync(path.join(ROOT, rel)));
      return;
    }
    // GitHub Pages는 SPA 경로를 모르므로 404.html을 404 상태로 돌려줍니다.
    res.writeHead(404, { 'Content-Type': FILES['404.html'] });
    res.end(fs.readFileSync(path.join(ROOT, '404.html')));
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function sameOriginFailures(page) {
  const bad = [];
  page.on('response', res => {
    try {
      const url = new URL(res.url());
      if (url.origin !== page.__origin) return;
      if (res.status() < 400) return;
      if (ROUTE_PATHS.has(url.pathname)) return; // SPA 경로의 404는 fallback이 처리합니다.
      if (url.pathname.endsWith('/favicon.ico')) return;
      bad.push(`${res.status()} ${url.pathname}`);
    } catch (e) {}
  });
  return bad;
}

async function openPage(browser, origin, route) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.__origin = origin;
  const errors = [];
  const bad = sameOriginFailures(page);
  page.on('pageerror', e => errors.push(e.message.split('\n')[0]));
  await page.goto(origin + PREFIX + route, { waitUntil: 'load' });
  // 404.html이 index.html을 불러와 앱을 그릴 때까지 기다립니다.
  await page.waitForSelector('.page.on', { timeout: 20000 });
  return { context, page, errors, bad };
}

function visiblePage(page) {
  return page.evaluate(() => {
    const on = document.querySelector('.page.on');
    return on ? on.id : '';
  });
}

function pathname(page) {
  return page.evaluate(() => location.pathname);
}

async function readMarket(launch, origin, route, ticks) {
  const browser = await launch();
  try {
    const { page, errors } = await openPage(browser, origin, route);
    // 플레이 시간이 다른 사용자를 흉내내 장중 가격을 여러 틱 진행합니다.
    // 같은 순간을 비교하기 위해 오늘의 고정 슬롯을 쓰게 합니다(두 브라우저 동일).
    if (ticks) {
      await page.evaluate(n => {
        sharedIntradaySlot = () => Math.floor(dayStartMs(marketDayIndex()) / SHARED_TICK_MS) + 500;
        // 새 공모주가 생기면 종목 목록 자체가 달라지므로 이 비교에서는 막습니다.
        tickIPO = () => {};
        for (let i = 0; i < n; i++) {
          state.marketSeconds++;
          if (state.marketSeconds % 5 === 0) tickMarket();
        }
      }, ticks);
    }
    const market = await page.evaluate(() => ({
      domestic: stocks.filter(s => s.group === 'domestic').map(s => `${s.id}:${s.price}`).join('|'),
      foreign: stocks.filter(s => s.group === 'foreign').map(s => `${s.id}:${s.price}`).join('|'),
      day: marketDayIndex(),
      daily: dailyMarketReturn(marketDayIndex())
    }));
    return { market, errors };
  } finally {
    await browser.close().catch(() => {});
  }
}

(async () => {
  let server;
  try {
    server = await startServer();
    const origin = `http://127.0.0.1:${server.address().port}`;
    if (fs.existsSync('/tmp/chromium') && !fs.existsSync('/tmp/al2023/lib')) {
      fs.rmSync('/tmp/chromium', { force: true });
    }
    const executablePath = await chromium.executablePath();
    // @sparticuz Chromium은 --single-process로 뜨기 때문에 컨텍스트를 여러 개 두면
    // 브라우저가 함께 종료될 수 있습니다. 검사 묶음마다 새 브라우저를 띄웁니다.
    const launch = () => playwrightChromium.launch({ executablePath, args: chromium.args });

    // ── 1. 직접 주소 → 404.html fallback → 앱 화면 ─────────────
    {
      const browser = await launch();
      const first = await openPage(browser, origin, 'dashboard');
      try {
      check('직접 주소가 하위 경로에서 앱 화면을 연다', await visiblePage(first.page) === 'dashboard', await visiblePage(first.page));
      check('직접 주소가 유지된다', await pathname(first.page) === '/stock-market/dashboard', await pathname(first.page));
      check('앱 기준 경로가 /stock-market/', await first.page.evaluate(() => document.getElementById('appBase').getAttribute('href')) === PREFIX);
      check('manifest·icon이 하위 경로 기준으로 해석됨', await first.page.evaluate(() => {
        const m = document.querySelector('link[rel=manifest]').href;
        const i = document.querySelector('link[rel=icon]').href;
        return m.endsWith('/stock-market/manifest.webmanifest') && i.endsWith('/stock-market/icon.svg');
      }));

      // ── 2. 탭 이동 → 주소 변경 → 새로고침 유지 ────────────────
      const navClicked = await first.page.evaluate(() => {
        const btn = document.querySelector('#nav button[data-page="portfolio"]');
        if (!btn) return false;
        btn.click();
        return true;
      });
      check('탭 버튼이 존재한다', navClicked);
      await first.page.waitForFunction(() => document.querySelector('.page.on') && document.querySelector('.page.on').id === 'portfolio', null, { timeout: 10000 });
      check('탭 이동 후 주소가 /stock-market/assets', await pathname(first.page) === '/stock-market/assets', await pathname(first.page));
      check('탭 이동은 프로젝트 밖(/assets)으로 나가지 않음', await first.page.evaluate(() => location.pathname.startsWith('/stock-market/')));

      await first.page.reload({ waitUntil: 'load' });
      await first.page.waitForSelector('#portfolio.on', { timeout: 20000 });
      check('새로고침해도 같은 화면·같은 주소 유지', await visiblePage(first.page) === 'portfolio' && (await pathname(first.page)) === '/stock-market/assets');
      check('탭 이동·새로고침에서 페이지 오류 없음', first.errors.length === 0, first.errors.join(' / '));
      check('탭 이동·새로고침에서 정적 자산 404 없음', first.bad.length === 0, first.bad.join(', '));

      // ── 3. 서비스워커 범위 ──────────────────────────────────
      const scope = await first.page.evaluate(async () => {
        if (!('serviceWorker' in navigator)) return 'unsupported';
        const reg = await navigator.serviceWorker.getRegistration();
        return reg ? reg.scope : '';
      });
      check('서비스워커 범위가 /stock-market/', scope === `${origin}${PREFIX}`, scope);
      } finally {
        await browser.close().catch(() => {});
      }
    }

    // ── 4. 다른 직접 주소 ────────────────────────────────────
    {
      const browser = await launch();
      try {
        const foreign = await openPage(browser, origin, 'stocks/foreign');
        check('/stock-market/stocks/foreign 직접 주소가 해외 주식 화면을 연다', await visiblePage(foreign.page) === 'foreign', await visiblePage(foreign.page));
        check('중첩 직접 주소도 그대로 유지됨', await pathname(foreign.page) === '/stock-market/stocks/foreign', await pathname(foreign.page));
        check('중첩 직접 주소에서 페이지 오류 없음', foreign.errors.length === 0, foreign.errors.join(' / '));
      } finally {
        await browser.close().catch(() => {});
      }
    }

    // ── 5. 모두에게 같은 하루 시세 ───────────────────────────
    {
      const a = await readMarket(launch, origin, '', 25);
      const b = await readMarket(launch, origin, 'dashboard', 125);
      check('서로 다른 브라우저가 같은 날짜·같은 하루 시세를 본다', a.market.day === b.market.day && a.market.daily === b.market.daily, `${a.market.day}/${a.market.daily} vs ${b.market.day}/${b.market.daily}`);
      check('같은 시각 슬롯이면 플레이 시간과 무관하게 국내 주식 가격이 같음', a.market.domestic === b.market.domestic && a.market.domestic.length > 0);
      check('같은 시각 슬롯이면 플레이 시간과 무관하게 해외 주식 가격이 같음', a.market.foreign === b.market.foreign && a.market.foreign.length > 0);
    }
  } catch (e) {
    fail++;
    console.log(`FAIL 하위 경로 브라우저 실행/측정: ${e.message.split('\n')[0]}`);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
  }
  console.log(`\n== ${pass}/${pass + fail} passed ==`);
  if (fail) process.exit(1);
})();
