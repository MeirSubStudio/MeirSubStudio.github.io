import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const out = process.env.PROOF || path.join(process.cwd(), 'test-screenshots');
await fs.mkdir(out, { recursive: true });
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..'),
  fixtures = path.join(here, 'fixtures');
const routes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
};
const server = http.createServer(async (req, res) => {
  const name = new URL(req.url, 'http://localhost').pathname;
  try {
    const p = path.resolve(root, '.' + (name === '/' ? '/index.html' : name));
    if (!p.startsWith(root + path.sep)) {
      res.writeHead(404).end();
      return;
    }
    res
      .writeHead(200, {
        'Content-Type': routes[path.extname(p)] || 'application/octet-stream',
      })
      .end(await fs.readFile(p));
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  executablePath: process.env.CHROME || '/usr/bin/google-chrome',
  headless: false,
  args: [
    '--no-sandbox',
    '--window-size=1440,950',
    '--disable-background-networking',
    '--disable-sync',
    '--disable-features=Translate',
  ],
});
const errors = [];
const watch = (p) => {
  p.on('pageerror', (e) => errors.push(String(e)));
  p.on('console', (m) => {
    if (m.type() === 'error' && /JASSUB|WASM/i.test(m.text()))
      errors.push(m.text());
  });
};
const flags = {
  viewport: null,
  acceptDownloads: true,
  serviceWorkers: 'allow',
};
const press = async (p, k) => p.keyboard.press(k);
const check = async (p, fn) =>
  await p.waitForFunction(fn, undefined, { timeout: 4000 });
const click = async (p, id) => p.locator('#' + id).click({ timeout: 4000 });
const ff = (p) => p.locator('#fullscreenSubtitleDialog');
const shots = (p, n) =>
  p.screenshot({ path: path.join(out, n + '.png'), timeout: 4000 });
async function openContext(appMode = false, mobile = false) {
  const c = await browser.newContext({
    ...flags,
    ...(mobile
      ? {
          hasTouch: true,
          isMobile: true,
          viewport: { width: 870, height: 450 },
        }
      : {}),
  });
  await c.route('**/*', (r) =>
    r.request().url().startsWith(origin) ? r.continue() : r.abort(),
  );
  if (appMode)
    await c.addInitScript(() => {
      Object.defineProperty(Element.prototype, 'requestFullscreen', {
        value: undefined,
      });
    });
  const p = await c.newPage();
  p.setDefaultTimeout(4500);
  watch(p);
  await p.goto(origin);
  await p.waitForFunction(
    () => document.querySelector('#btnFullscreen').onclick,
  );
  return [c, p];
}
async function prepare(p, kind) {
  await p
    .locator('#fileInputVideo')
    .setInputFiles(path.join(fixtures, 'test-wide.webm'));
  await check(p, () => document.querySelector('#videoPlayer').readyState >= 2);
  await p.locator('#expAssTypography').evaluate((n) => {
    n.value = 'source';
    n.dispatchEvent(new Event('change'));
  });
  await p
    .locator('#fileInputSubs')
    .setInputFiles(path.join(fixtures, `hits.${kind}`));
  await check(
    p,
    () => +document.querySelector('#cueCountBadge').textContent > 0,
  );
  await p.locator('#videoPlayer').evaluate((v) => {
    v.currentTime = 4;
    v.pause();
  });
}
async function full(p) {
  await click(p, 'btnFullscreen');
  await check(p, () =>
    document.querySelector('#playerShell').classList.contains('is-full-view'),
  );
}
async function isClosed(p) {
  assert.equal(await ff(p).evaluate((d) => d.open), false);
  assert.equal(await p.locator('#fullscreenControls').count(), 0);
  assert.equal(await p.locator('.player-controls').isVisible(), false);
}
async function hoverSweep(p, kind, mode) {
  const bounds = await p.locator('#videoStage').boundingBox();
  await p.mouse.move(5, 3);
  await p.mouse.move(bounds.width / 2, 9);
  await p.mouse.move(bounds.width / 2, bounds.height / 2);
  await p.mouse.move(bounds.width * 0.88, bounds.height - 3);
  await p.mouse.move(bounds.width / 2, 5);
  await p.waitForTimeout(190);
  await isClosed(p);
  for (const k of ['Tab', 'e', 'l']) await press(p, k);
  await isClosed(p);
  await p.mouse.move(bounds.width / 2, 7);
  await p.waitForTimeout(800);
  await shots(p, `${mode}-${kind}-clean`);
}
async function activeText(p) {
  return p.locator('#oveTextInput').inputValue();
}
async function ordinary(p, mode) {
  await prepare(p, 'srt');
  await full(p);
  assert.equal(
    await p.evaluate(() => document.fullscreenElement?.id || 'app'),
    mode === 'native' ? 'playerShell' : 'app',
  );
  await check(p, () => document.querySelectorAll('.sub-live-box').length === 2);
  await hoverSweep(p, 'srt', mode);
  await p.mouse.click(20, 8);
  await isClosed(p);
  await p.locator('#videoPlayer').evaluate((v) => v.pause());
  await p.getByRole('button', { name: /Second ordinary cue/ }).click();
  assert.equal(await activeText(p), 'Second ordinary cue');
  await p.locator('#fullscreenCueList summary').click();
  await check(
    p,
    () => document.querySelectorAll('#drawerCueList .cue-card').length === 3,
  );
  assert.equal(await p.getByRole('textbox', { name: 'זמן התחלה, שורה 1' }).count(), 1);
  assert.equal(await p.getByRole('textbox', { name: 'זמן סיום, שורה 1' }).count(), 1);
  assert.equal(await p.getByRole('textbox', { name: 'טקסט כתובית, שורה 1' }).count(), 1);
  assert.equal(await p.locator('#drawerCueList .cue-card').count(), 3);
  await shots(p, `${mode}-srt-editor`);
  await click(p, 'btnDrawerFindReplace');
  await check(
    p,
    () => !document.querySelector('#utilityModal').classList.contains('hidden'),
  );
  await press(p, 'Escape');
  await check(p, () =>
    document.querySelector('#utilityModal').classList.contains('hidden'),
  );
  await p.locator('#drawerSearchInput').fill('Later');
  await check(
    p,
    () => document.querySelectorAll('#drawerCueList .cue-card').length === 1,
  );
  assert.equal(await p.locator('#drawerCueList .cue-card').count(), 1);
  await p.locator('[data-open-ove]').click();
  assert.equal(await activeText(p), 'Later ordinary cue');
  await p.locator('#oveTextInput').fill('Later updated from editor');
  await click(p, 'btnCloseFullscreenSubtitles');
  await isClosed(p);
  await p.getByRole('button', { name: /Later ordinary cue/ }).click();
  assert.equal(await activeText(p), 'Later updated from editor');
  await click(p, 'btnOveSaveResume');
  await isClosed(p);
  await p.waitForFunction(() => !document.querySelector('video').paused);
  await p.locator('#videoPlayer').evaluate((v) => v.pause());
  await p.getByRole('button', { name: /Later updated/ }).click();
  await p.locator('#fullscreenStyle > summary').click();
  assert.equal(await p.getByRole('slider', { name: 'גודל כתובית:' }).isVisible(), true);
  await p.locator('#fullscreenTracks summary').click();
  assert.equal(await p.locator('#audioTrackSelect').isVisible(), true);
  await p.locator('#editorPlayback summary').click();
  assert.equal(await p.locator('#videoScrubber').isVisible(), true);
  await click(p, 'btnExitFullscreenEditor');
  await check(
    p,
    () =>
      !document
        .querySelector('#playerShell')
        .classList.contains('is-full-view'),
  );
  assert.equal(
    await p.locator('.player-controls #videoScrubber').isVisible(),
    true,
  );
  assert.equal(await ff(p).evaluate((d) => d.open), false);
}
async function sampleAss(p, left, top, right, bottom, expect = true) {
  return p.locator('.JASSUB canvas').evaluate(
    (c, { left, top, right, bottom, expect }) => {
      const r = c.getBoundingClientRect(),
        x1 = Math.floor((left * c.width) / 960),
        y1 = Math.floor((top * c.height) / 408),
        x2 = Math.floor((right * c.width) / 960),
        y2 = Math.floor((bottom * c.height) / 408),
        ctx = c.getContext('2d'),
        data = ctx.getImageData(x1, y1, x2 - x1, y2 - y1).data,
        w = x2 - x1;
      let best = 0,
        ans;
      for (let y = 2; y < y2 - y1 - 2; y++)
        for (let x = 2; x < w - 2; x++) {
          const i = (y * w + x) * 4;
          const score = Math.min(
            data[i + 3],
            data[i - 4 + 3],
            data[i + 4 + 3],
            data[i - 4 * w + 3],
            data[i + 4 * w + 3],
          );
          if (score > best) {
            best = score;
            ans = {
              x: r.left + ((x + x1 + 0.5) * r.width) / c.width,
              y: r.top + ((y + y1 + 0.5) * r.height) / c.height,
            };
          }
        }
      return expect
        ? ans
        : {
            best,
            x: r.left + (((left + right) / 2) * r.width) / 960,
            y: r.top + (((top + bottom) / 2) * r.height) / 408,
          };
    },
    { left, top, right, bottom, expect },
  );
}
async function ass(p, mode) {
  await prepare(p, 'ass');
  await full(p);
  assert.equal(
    await p.evaluate(() => document.fullscreenElement?.id || 'app'),
    mode === 'native' ? 'playerShell' : 'app',
  );
  await check(
    p,
    () =>
      document.querySelector('.JASSUB:not(.ass-hidden) canvas') &&
      document.querySelector('#activeSubDisplay').classList.contains('hidden'),
  );
  let pt;
  for (let i = 0; i < 15 && !pt; i++) {
    await p.waitForTimeout(150);
    pt = await sampleAss(p, 673, 48, 915, 129);
  }
  assert(pt, 'ASS rendered right title pixels');
  await hoverSweep(p, 'ass', mode);
  let layout = await p.locator('.JASSUB canvas').boundingBox();
  assert(layout.y > 10, 'test verifies letterbox');
  for (const [name, region, idx] of [
    ['LEFT TITLE', [116, 91, 300, 140], 2],
    ['RIGHT TITLE', [673, 48, 915, 129], 3],
    ['MAIN CAPTION', [348, 334, 614, 377], 7],
    ['MOVING LABEL', [314, 301, 584, 350], 8],
    ['TRIMMED CAPTION', [500, 226, 650, 270], 5],
  ]) {
    const hit = await sampleAss(p, ...region);
    assert(hit, `${name} rendered`);
    await p.mouse.click(hit.x, hit.y);
    assert.equal(await activeText(p), name);
    assert.equal(await p.locator('#oveCueBadge').innerText(), '#' + idx);
    if (name === 'RIGHT TITLE') await shots(p, `${mode}-ass-editor`);
    await click(p, 'btnCloseFullscreenSubtitles');
    await p.waitForTimeout(150);
    await isClosed(p);
  }
  for (const region of [
    [30, 30, 60, 50],
    [362, 189, 387, 213],
    [363, 229, 430, 255],
    [435, 167, 516, 181],
  ]) {
    const hit = await sampleAss(p, ...region, false);
    await p.mouse.click(hit.x, hit.y);
    await isClosed(p);
    await p.locator('video').evaluate((v) => {
      v.pause();
      v.currentTime = 4;
    });
    await p.waitForTimeout(90);
  }
  await p.mouse.click(80, 11);
  await isClosed(p);
  await p.locator('video').evaluate((v) => {
    v.pause();
    v.currentTime = 15;
  });
  await p.waitForTimeout(160);
  const gone = await sampleAss(p, 115, 92, 299, 140, false);
  assert.equal(gone.best, 0);
  await p.mouse.click(gone.x, gone.y);
  await isClosed(p);
  await press(p, 'f');
  await check(
    p,
    () =>
      !document
        .querySelector('#playerShell')
        .classList.contains('is-full-view'),
  );
}
const ms = ['Qwen/Qwen3.8-27B', 'Qwen/Qwen3.6-Plus', 'Qwen/Qwen3.6-35B-A3B'];
const ovh = 'DeepSeek-V4.1-Flash-1017',
  msHost = 'api-inference.modelscope.cn',
  ovhHost = 'oai.endpoints.kepler.ai.cloud.ovh.net';
const orHost = 'openrouter.ai', orModel = 'z-ai/glm-5.3:free', orKey = 'sk-or-v1-synthetic-mask-test-9236';
const settingsKey = 'meir_substudio_settings_free_v1';
const dummy = ['fixture', 'saved', 'alpha'].join('-'),
  replacement = ['fixture', 'new', 'beta'].join('-'),
  typed = ['fixture', 'unsaved', 'gamma'].join('-');
async function aiPage(initial = {}) {
  const c = await browser.newContext({ ...flags, serviceWorkers: 'block' });
  const p = await c.newPage();
  p.setDefaultTimeout(4500);
  watch(p);
  let gate = null,
    next = 200,
    hold = false,
    calls = [],
    sampleCount = 0,
    translationStep = null,
    replyFor = null;
  const respond = (r, json, status = 200) => r.fulfill({ json, status });
  await c.route('**/*', async (r) => {
    const req = r.request(),
      url = new URL(req.url());
    if (req.url().startsWith(origin)) return r.continue();
    if (url.hostname === orHost && url.pathname === '/api/v1/models') {
      assert.equal(req.headers().authorization, undefined);
      const entry = { architecture: { input_modalities: ['text'], output_modalities: ['text'] }, pricing: { prompt: '0', completion: '0' } };
      return respond(r, { data: [{...entry, id: orModel}, {...entry, id: 'z-ai/glm-5.3'}, {...entry, id: 'example/paid:free', pricing: { prompt: '1', completion: '0' }}] });
    }
    if (url.hostname === orHost && url.pathname === '/api/v1/key') {
      assert.equal(req.headers().authorization, `Bearer ${orKey}`);
      return respond(r, { data: { is_free_tier: true, is_management_key: false, is_provisioning_key: false, byok_usage: 0 } });
    }
    if (url.hostname === msHost && url.pathname === '/v1/models')
      return respond(r, { data: ms.map((id) => ({ id, owned_by: 'system' })) });
    if (url.hostname === ovhHost && url.pathname === '/v1/models')
      return respond(r, { data: [{ id: ovh, max_completion_tokens: 2000 }] });
    if (url.hostname === 'catalog.endpoints.ai.ovh.net')
      return respond(r, [
        {
          id: ovh,
          available: true,
          category: 'Reasoning LLM',
          metadata: {
            usage_information: {
              rate_limit: {
                rate_limit_api_anonymous: [
                  { rate_limit_unit: 'req/m', rate_limit_value: 1 },
                ],
              },
            },
          },
        },
      ]);
    if (
      ([msHost, ovhHost].includes(url.hostname) && url.pathname === '/v1/chat/completions') ||
      (url.hostname === orHost && url.pathname === '/api/v1/chat/completions')
    ) {
      const body = req.postDataJSON(),
        payload = JSON.parse(body.messages[1].content),
        request = {
          host: url.hostname,
          key: req.headers().authorization,
          body,
          payload,
        };
      calls.push(request);
      const sample = payload.translate_these_lines.some((x) =>
        x.en?.startsWith('Piece of cake'),
      );
      if (sample) sampleCount++;
      const status = sample ? next : (translationStep?.(request) ?? 200);
      if (sample && hold) {
        await new Promise((resolve) => (gate = resolve));
        gate = null;
      }
      if (status === 'network') return r.abort().catch(() => {});
      if (status === 'badjson')
        return respond(r, {
          choices: [{ message: { content: 'definitely not json' } }],
        }).catch(() => {});
      if (status === 'badkey')
        return respond(
          r,
          { error: { code: 'API_KEY_INVALID', message: 'the api key is not valid' } },
          401,
        ).catch(() => {});
      if (status !== 200)
        return respond(
          r,
          { error: { message: 'mock provider error ' + dummy } },
          status,
        ).catch(() => {});
      const rows = payload.translate_these_lines.map(({ i, en }) => ({
        i,
        he:
          replyFor?.(en) ??
          (/Captain Arlen/i.test(en)
            ? 'קפטן ארלן שמר על שער עלות השחר.'
            : 'שורת בדיקה בעברית.'),
      }));
      return respond(r, {
        choices: [{ message: { content: JSON.stringify(rows) } }],
      }).catch(() => {});
    }
    return r.abort();
  });
  if (Object.keys(initial).length)
    await c.addInitScript(
      ({ settingsKey, initial }) => {
        if (!localStorage.getItem(settingsKey))
          localStorage.setItem(settingsKey, JSON.stringify(initial));
      },
      { settingsKey, initial },
    );
  await p.goto(origin);
  await check(p, () => document.querySelector('#btnOpenAiModal').onclick);
  await click(p, 'btnOpenAiModal');
  return {
    c,
    p,
    calls,
    sampleCount: () => sampleCount,
    setNext: (x) => {
      next = x;
    },
    hold: (x) => {
      hold = x;
    },
    release: () => gate?.(),
    setTranslation: (x) => {
      translationStep = x;
    },
    setReply: (f) => {
      replyFor = f;
    },
  };
}
async function credentials() {
  const x = await aiPage(),
    { p, c, calls } = x;
  try {
    const k = p.locator('#setModelScopeKey'),
      b = p.locator('#btnQuickAiTest'),
      s = p.locator('#aiQuickResult');
    assert.equal(await b.isDisabled(), true);
    assert.match(await p.locator('#aiAccessBadge').innerText(), /לא שמור/);
    await k.fill(dummy);
    assert.equal(
      await k.evaluate((n) => getComputedStyle(n).webkitTextSecurity),
      'disc',
    );
    assert.equal(await b.isDisabled(), true);
    await click(p, 'btnSaveSettings');
    assert.equal(await k.inputValue(), '');
    assert.equal(await p.locator('#aiCredentialList').isVisible(), true);
    assert.equal(await p.locator('.ai-credential-row').count(), 1);
    assert.match(await s.innerText(), /טרם נבדק/);
    assert.equal(calls.length, 0);
    assert.equal(
      await p
        .locator('#aiTranslateModal')
        .innerText()
        .then((t) => t.includes(dummy)),
      false,
    );
    await shots(p, 'api-saved-untested');
    await k.fill(typed);
    x.hold(true);
    await b.click();
    await check(
      p,
      () =>
        document.querySelector('#aiQuickResult').dataset.state === 'testing',
    );
    assert.equal(await b.isDisabled(), true);
    await shots(p, 'api-testing');
    await p.waitForTimeout(160);
    x.release();
    x.hold(false);
    await check(
      p,
      () => document.querySelector('#aiQuickResult').dataset.state === 'passed',
    );
    assert.match(await s.innerText(), /בדיקה אחרונה עברה/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].key, `Bearer ${dummy}`);
    assert.equal(
      calls[0].body.model,
      await p.locator('#aiModelQuick').inputValue(),
    );
    await k.fill('');
    await shots(p, 'api-passed');
    await p.locator('[data-close-modal="aiTranslateModal"]').click();
    await click(p, 'btnOpenAiModal');
    assert.match(await s.innerText(), /בדיקה אחרונה עברה/);
    await k.fill(replacement);
    await click(p, 'btnSaveSettings');
    assert.equal(await k.inputValue(), '');
    assert.match(await s.innerText(), /טרם נבדק/);
    for (const [result, re] of [
      [401, /נדחה או פג/],
      [403, /לא אישר גישה/],
      [429, /מגבלת בקשות/],
      ['network', /לא התקבלה תשובה/],
    ]) {
      x.setNext(result);
      await b.click();
      await check(
        p,
        () =>
          document.querySelector('#aiQuickResult').dataset.state === 'failed',
      );
      assert.match(await s.innerText(), re);
      assert.doesNotMatch(await s.innerText(), new RegExp(dummy));
      if (result === 429) {
        await s.scrollIntoViewIfNeeded();
        await shots(p, 'api-failed-quota');
      }
    }
    assert.equal(calls.length, 5);
    assert(calls.slice(1).every((x) => x.key === `Bearer ${replacement}`));
    x.setNext(200);
    await b.click();
    await check(
      p,
      () => document.querySelector('#aiQuickResult').dataset.state === 'passed',
    );
    const changed = await p
      .locator('#aiModelQuick option')
      .evaluateAll(
        (ns) => ns.find((n) => !n.selected && n.value.includes('/')).value,
      );
    await p.locator('#aiModelQuick').selectOption(changed);
    assert.match(await s.innerText(), /טרם נבדק/);
    x.hold(true);
    await b.click();
    await p.waitForTimeout(160);
    await p.locator('#aiProviderQuick').selectOption('pollinations');
    x.release();
    x.hold(false);
    await p.waitForTimeout(160);
    assert.equal(await b.isDisabled(), true);
    assert.equal(await p.locator('#aiCredentialList').isVisible(), false);
    await p.locator('#aiProviderQuick').selectOption('modelscope');
    assert.match(await s.innerText(), /טרם נבדק/);
    // Two credentials are saved at this point (the first save plus the added
    // replacement). Remove both through their row buttons.
    for (let i = 0; i < 2; i++) {
      p.once('dialog', (d) => d.accept());
      await p.locator('[data-cred-action="remove"]').first().click();
    }
    assert.equal(await p.locator('.ai-credential-row').count(), 0);
    assert.equal(await b.isDisabled(), true);
    assert.equal(await k.inputValue(), '');
    assert.match(await p.locator('#aiAccessBadge').innerText(), /לא שמור/);
    await p.locator('#aiProviderQuick').selectOption('ovh');
    assert.equal(await b.isDisabled(), false);
    assert.equal(
      await p.locator('#aiNoKeyTestSlot #btnQuickAiTest').isVisible(),
      true,
    );
    assert.equal(await b.innerText(), 'בדוק מודל יחיד');
    console.log(
      'PASS key status absent, saved, pending, success, failures 401/403/429/network, saved-key-only send, replacement/model/provider/removal invalidation, stale completion abort',
    );
  } finally {
    await c.close();
  }
}
async function openRouter() {
  const {p, c, calls, setNext} = await aiPage();
  try {
    const select = p.locator('#aiProviderQuick'), field = p.locator('#setOpenRouterKey');
    const button = p.locator('#btnQuickAiTest'), order = p.locator('#aiOrderList > li');
    const initialCount = await order.count();
    await select.selectOption('openrouter');
    assert.equal(await field.getAttribute('type'), 'password');
    assert.equal(await button.isDisabled(), true);
    await field.fill(orKey);
    await click(p, 'btnSaveSettings');
    assert.equal(await field.inputValue(), '');
    assert.equal(await p.locator('.ai-credential-mask').innerText(), '••••9236');
    assert.equal(calls.length, 0);
    await click(p, 'btnLoadModelsQuick');
    await check(p, () => document.querySelector('#aiCatalogStatus').textContent.includes('1'));
    const modelOptions = await p.locator('#aiModelQuick option').allTextContents();
    assert(modelOptions.some(t => t.includes(orModel)));
    assert(!modelOptions.some(t => /example\/paid|glm-5\.3(?!:free)/.test(t)));
    assert.equal(await order.count(), initialCount);
    await button.click();
    await check(p, () => document.querySelector('#aiQuickResult').dataset.state === 'passed');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].key, `Bearer ${orKey}`);
    assert.equal(calls[0].body.model, orModel);
    assert.deepEqual(calls[0].body.provider, {allow_fallbacks:false,max_price:{prompt:0,completion:0,request:0,image:0}});
    assert(calls[0].body.plugins.every(x => x.enabled === false));
    assert.equal(calls[0].payload.translate_these_lines.length, 1);
    await shots(p, 'openrouter-mock-test-passed');
    setNext(402);
    await button.click();
    await check(p, () => document.querySelector('#aiQuickResult').dataset.state === 'failed');
    assert.equal(calls.length, 2);
    assert.match(await p.locator('#aiQuickResult').innerText(), /לא הופעל גיבוי/);
    await shots(p, 'openrouter-mock-billing-stopped');
    await select.selectOption('ovh');
    assert.equal(await field.isVisible(), false);
    await select.selectOption('openrouter');
    assert.equal(await field.inputValue(), '');
    assert.equal(await p.locator('.ai-credential-mask').innerText(), '••••9236');
    console.log('PASS OpenRouter masked credential, filtered catalog, zero-price test payload, billing stop, settings and default ranked order');
  } finally { await c.close(); }
}
async function continuity() {
  const x = await aiPage({
      provider: 'modelscope',
      modelscopeKey: dummy,
      rankedMode: true,
      crossCloudV182: true,
      autoFallback: true,
      modelOrder: [
        { provider: 'modelscope', model: ms[0] },
        { provider: 'ovh', model: ovh },
      ],
    }),
    { p, c, calls } = x;
  try {
    const time = (n) =>
      '0:' +
      String(Math.floor(n / 60)).padStart(2, '0') +
      ':' +
      String(n % 60).padStart(2, '0') +
      '.00';
    const header = (
      await fs.readFile(path.join(fixtures, 'hits.ass'), 'utf8')
    ).split('[Events]')[0];
    const line = (t, text, name = 'Narrator') =>
      `Dialogue: 0,${time(t)},${time(t + 3)},Default,${name},0,0,0,,${text}`;
    const lastLine =
      'I am ready, Captain Arlen. Are you ready to open the Dawn Gate? Did the queen finish?';
    const fixture =
      header +
      '[Events]\nFormat: Layer, Start, End, Style, Actor, MarginL, MarginR, MarginV, Effect, Text\n' +
      [
        line(0, 'I saw Captain Arlen. He guarded the Dawn Gate.', 'Mira'),
        line(1, 'I am the older sister in this family.', 'Mira'),
        line(4, '{\\an8\\pos(470,30)\\k35}Kimi no hikari', 'OP Karaoke'),
        ...Array.from({ length: 18 }, (_, i) =>
          line(
            6 + i * 4,
            `A separate ordinary sentence number ${i} is ending.`,
          ),
        ),
        line(110, lastLine, 'Mira'),
      ].join('\n');
    await p.locator('#fileInputSubs').setInputFiles({
      name: 'continuity.ass',
      mimeType: 'text/plain',
      buffer: Buffer.from(fixture),
    });
    await check(
      p,
      () => +document.querySelector('#cueCountBadge').textContent === 22,
    );
    const gloss =
      'Dawn Gate = שער עלות השחר\nCaptain Arlen = קפטן ארלן (זכר)\nMira = מירה (נקבה)';
    await p.locator('#aiInstructionsSection > summary').click();
    await p.locator('#aiGlossaryInput').fill(gloss);
    await p.locator('#aiBatchSize').selectOption('20');
    const prompts = [];
    let allow = true;
    p.on('dialog', (d) => {
      prompts.push(d.message());
      return allow ? d.accept() : d.dismiss();
    });
    x.setTranslation(({ host, payload }) =>
      host === msHost && payload.translate_these_lines[0].en === lastLine
        ? 401
        : 200,
    );
    await click(p, 'btnAiStartRun');
    await check(p, () => !document.querySelector('#btnAiStartRun').disabled);
    assert.equal(
      calls.length,
      3,
      JSON.stringify(
        calls.map((q) => [q.host, q.payload.translate_these_lines.length]),
      ),
    );
    const [first, failed, fallback] = calls;
    assert.equal(first.payload.translate_these_lines.length, 20);
    assert.equal(failed.host, msHost);
    assert.equal(fallback.host, ovhHost);
    assert.equal(fallback.key, undefined);
    assert.deepEqual(failed.payload, fallback.payload);
    assert.equal(fallback.payload.glossary, gloss);
    assert(
      fallback.payload.continuity_examples.some(
        (row) =>
          row.en.includes('He guarded the Dawn Gate') &&
          row.he.includes('קפטן ארלן') &&
          row.recurring.includes('captain arlen'),
      ),
    );
    assert(
      fallback.body.messages[0].content.includes('explicit glossary first'),
    );
    assert(
      calls.every((q) => !JSON.stringify(q.payload).includes('Kimi no hikari')),
    );
    assert(prompts.some((m) => m.includes('תרגומים שכבר נשמרו')));
    assert.equal(fallback.payload.translate_these_lines[0].speaker, 'Mira');
    assert(
      fallback.payload.character_context.some(
        (row) => row.speaker === 'Mira' && row.en.includes('He guarded'),
      ),
    );
    assert.match(
      fallback.body.messages[0].content,
      /independently for the speaker.*addressee.*referenced character/,
    );
    assert.match(
      fallback.body.messages[0].content,
      /a name alone is not evidence/,
    );
    assert.match(
      fallback.body.messages[0].content,
      /natural Hebrew that does not assert an unknown gender/,
    );
    await p.locator('[data-close-modal="aiTranslateModal"]').click();
    await click(p, 'btnToggleDrawer');
    const last = p.locator('#drawerCueList .cue-edit-area').last();
    await last.fill(lastLine);
    await last.press('Tab');
    await click(p, 'btnOpenAiModal');
    allow = false;
    const oldCount = calls.length;
    await click(p, 'btnAiResumeRun');
    await check(p, () => !document.querySelector('#btnAiResumeRun').disabled);
    assert.equal(calls.length, oldCount + 1);
    const resumed = calls.at(-1);
    assert.equal(resumed.host, msHost);
    assert.equal(resumed.payload.translate_these_lines.length, 1);
    assert.deepEqual(
      resumed.payload.continuity_examples,
      fallback.payload.continuity_examples,
    );
    assert.deepEqual(
      resumed.payload.character_context,
      fallback.payload.character_context,
    );
    assert.match(await p.locator('#aiProgressLog').innerText(), /התרגום נעצר/);
    await p.locator('#aiProgressLog').scrollIntoViewIfNeeded();
    await shots(p, 'ai-resume-triggered');
    console.log(
      'PASS browser failover and resume, distant saved alignment, glossary first, no retranslating saved rows, no karaoke, no disclosure after denial',
    );
  } finally {
    await c.close();
  }
}
async function extras() {
  const [c, p] = await openContext(true, true);
  try {
    await prepare(p, 'srt');
    await full(p);
    const bg = await p.locator('#videoStage').boundingBox();
    await p.touchscreen.tap(24, bg.height / 2);
    await isClosed(p);
    await p.getByRole('button', { name: /Second ordinary cue/ }).tap();
    assert.equal(await activeText(p), 'Second ordinary cue');
    await p.locator('#btnCloseFullscreenSubtitles').tap();
    await isClosed(p);
    await p.touchscreen.tap(22, bg.height / 2);
    await p.touchscreen.tap(23, bg.height / 2);
    await check(
      p,
      () =>
        !document
          .querySelector('#playerShell')
          .classList.contains('is-full-view'),
    );
    console.log('PASS touch click-only editor and double-tap fullscreen exit');
  } finally {
    await c.close();
  }
  const [cc, pp] = await openContext(true);
  try {
    await prepare(pp, 'srt');
    await pp.locator('#globalBgBoxCheck').uncheck();
    await full(pp);
    const pt = await pp
      .getByRole('button', { name: /First ordinary cue/ })
      .evaluate((n) => {
        const r = n.getBoundingClientRect();
        return { x: r.left + 2, y: r.top + r.height / 2 };
      });
    await pp.mouse.click(pt.x, pt.y);
    await isClosed(pp);
    await pp.locator('video').evaluate((v) => v.pause());
    await pp.getByRole('button', { name: /First ordinary cue/ }).click();
    assert.equal(await activeText(pp), 'First ordinary cue');
    await press(pp, 'Escape');
    await isClosed(pp);
    await pp.waitForFunction(
      () => navigator.serviceWorker.controller !== null,
      undefined,
      { timeout: 10000 },
    );
    assert(
      (await pp.evaluate(() => caches.keys())).some((k) =>
        k.endsWith(':v1.8.18'),
      ),
    );
    await cc.unrouteAll();
    await cc.setOffline(true);
    await pp.reload();
    await check(
      pp,
      () =>
        typeof document.querySelector('#btnOpenAiModal').onclick === 'function',
    );
    await click(pp, 'btnOpenAiModal');
    assert.match(await pp.locator('.ai-free-pill').innerText(), /1\.8\.18/);
    console.log(
      'PASS ordinary transparent padding miss, Escape close, installed service worker and offline reload',
    );
  } finally {
    await cc.close();
  }
}
async function multkeys() {
  const keys = ['fixture-alpha-0001', 'fixture-beta-0002', 'fixture-gamma-0003'];
  const loadSrt = async (p, name, count) => {
    const srt = Array.from(
      { length: count },
      (_, n) =>
        `${n + 1}\n00:00:${String(n + 1).padStart(2, '0')},000 --> 00:00:${String(n + 2).padStart(2, '0')},500\nOrdinary test line ${n + 1}.\n`,
    ).join('\n');
    await p.locator('#fileInputSubs').setInputFiles({
      name,
      mimeType: 'text/plain',
      buffer: Buffer.from(srt),
    });
    await p.waitForFunction(
      (n) => +document.querySelector('#cueCountBadge').textContent === n,
      count,
      { timeout: 4000 },
    );
  };
  const savedKeys = (p) =>
    p.evaluate(
      (sk) => JSON.parse(localStorage.getItem(sk)).modelscopeKeys,
      settingsKey,
    );
  const activeKey = (p) =>
    p.evaluate(
      (sk) => JSON.parse(localStorage.getItem(sk)).modelscopeKey,
      settingsKey,
    );

  // Part 1: masked multi-key management, then a run whose active credential is
  // explicitly rejected (401) retries the same batch, same model, next saved key.
  const x = await aiPage({
      provider: 'modelscope',
      modelscopeKeys: keys,
      modelscopeKey: keys[0],
      rankedMode: true,
      crossCloudV182: true,
      autoFallback: true,
      modelOrder: [
        { provider: 'modelscope', model: ms[0] },
        { provider: 'ovh', model: ovh },
      ],
    }),
    { p, c, calls } = x;
  try {
    assert.equal(await p.locator('.ai-credential-row').count(), 3);
    assert.match(await p.locator('#aiAccessBadge').innerText(), /3 מפתחות/);
    const masks = await p.locator('.ai-credential-mask').allInnerTexts();
    assert.deepEqual(masks, keys.map((k) => '••••' + k.slice(-4)));
    const modalText = await p.locator('#aiTranslateModal').innerText();
    for (const k of keys) assert.equal(modalText.includes(k), false, k);
    assert.equal(await p.locator('.ai-credential-row .badge-ok').count(), 1);
    await shots(p, 'multi-key-list');
    // Add a fourth credential: it is stored and becomes active.
    const added = 'fixture-delta-0004';
    await p.locator('#setModelScopeKey').fill(added);
    await click(p, 'btnSaveSettings');
    assert.equal(await p.locator('.ai-credential-row').count(), 4);
    assert.equal(await activeKey(p), added);
    assert.deepEqual(await savedKeys(p), [added, ...keys]);
    // Activate the first key again, then remove the extra one.
    await p.locator('[data-cred-action="activate"]').first().click();
    assert.equal(await activeKey(p), keys[0]);
    p.once('dialog', (d) => d.accept());
    await p.locator('[data-cred-action="remove"]').nth(1).click();
    assert.deepEqual(await savedKeys(p), keys);
    assert.equal(await activeKey(p), keys[0]);
    assert.equal(
      modalText.includes(added) ||
        (await p.locator('#aiTranslateModal').innerText()).includes(added),
      false,
    );
    await shots(p, 'multi-key-managed');

    await loadSrt(p, 'multi.srt', 3);
    p.on('dialog', (d) => d.accept());
    let rejected = false;
    x.setTranslation((req) => {
      if (!rejected && req.key === `Bearer ${keys[0]}`) {
        rejected = true;
        return 'badkey';
      }
      return 200;
    });
    await click(p, 'btnAiStartRun');
    await check(p, () => !document.querySelector('#btnAiStartRun').disabled);
    assert.equal(calls.length, 2, JSON.stringify(calls.map((q) => [q.host, q.key])));
    assert.equal(calls[0].host, msHost);
    assert.equal(calls[0].key, `Bearer ${keys[0]}`);
    assert.equal(calls[1].host, msHost);
    assert.equal(calls[1].key, `Bearer ${keys[1]}`);
    assert.equal(calls[0].body.model, calls[1].body.model);
    assert.deepEqual(calls[0].payload, calls[1].payload);
    assert.match(await p.locator('#aiFallbackList').innerText(), /דחה את המפתח/);
    assert.match(await p.locator('#aiProgressLog').innerText(), /תורגמו 3 שורות/);
    await p.locator('#aiProgressLog').scrollIntoViewIfNeeded();
    await shots(p, 'multi-key-rotation');
    console.log(
      'PASS masked multi-key add/activate/remove, 401 rotates credential on same model, no key text in DOM',
    );
  } finally {
    await c.close();
  }

  // Part 2: a shared 429 is not credential-specific: no other saved key is
  // tried; the run respects the block and uses the approved fallback provider.
  const y = await aiPage({
      provider: 'modelscope',
      modelscopeKeys: keys,
      modelscopeKey: keys[0],
      rankedMode: true,
      crossCloudV182: true,
      autoFallback: true,
      modelOrder: [
        { provider: 'modelscope', model: ms[0] },
        { provider: 'ovh', model: ovh },
      ],
    }),
    { p: p2, c: c2, calls: calls2 } = y;
  try {
    await loadSrt(p2, 'multi.srt', 1);
    p2.on('dialog', (d) => d.accept());
    y.setTranslation((req) => (req.host === msHost ? 429 : 200));
    await click(p2, 'btnAiStartRun');
    await check(p2, () => !document.querySelector('#btnAiStartRun').disabled);
    assert.equal(calls2.length, 2, JSON.stringify(calls2.map((q) => [q.host, q.key])));
    assert.equal(calls2[0].host, msHost);
    assert.equal(calls2[0].key, `Bearer ${keys[0]}`);
    assert.equal(calls2[1].host, ovhHost);
    assert.equal(calls2[1].key, undefined);
    assert(
      calls2.every((q) => q.key !== `Bearer ${keys[1]}` && q.key !== `Bearer ${keys[2]}`),
      'a shared 429 must not rotate credentials',
    );
    assert.match(await p2.locator('#aiFallbackList').innerText(), /429/);
    await shots(p2, 'multi-key-no-rotation-on-429');

    // A generic 401 without explicit invalid-credential evidence is ambiguous:
    // no other saved key is tried either; the approved fallback provider runs.
    calls2.length = 0;
    await loadSrt(p2, 'multi2.srt', 2);
    y.setTranslation((req) => (req.host === msHost ? 401 : 200));
    await click(p2, 'btnAiStartRun');
    await check(p2, () => !document.querySelector('#btnAiStartRun').disabled);
    assert.equal(calls2.length, 2, JSON.stringify(calls2.map((q) => [q.host, q.key])));
    assert.equal(calls2[0].host, msHost);
    assert.equal(calls2[0].key, `Bearer ${keys[0]}`);
    assert.equal(calls2[1].host, ovhHost);
    assert(
      calls2.every((q) => q.key !== `Bearer ${keys[1]}` && q.key !== `Bearer ${keys[2]}`),
      'a generic 401 must not rotate credentials',
    );
    assert.match(await p2.locator('#aiFallbackList').innerText(), /נדחה או שאין הרשאה/);
    await shots(p2, 'multi-key-no-rotation-generic-401');
    console.log('PASS no credential rotation on shared 429 or generic 401, approved provider fallback');
  } finally {
    await c2.close();
  }

  // Part 3: a malformed reply splits the batch into smaller groups on the same
  // model and credential until every cue completes; validated rows are never
  // re-requested.
  const z = await aiPage({
      provider: 'modelscope',
      modelscopeKeys: keys,
      modelscopeKey: keys[0],
      rankedMode: true,
      autoFallback: true,
      modelOrder: [{ provider: 'modelscope', model: ms[0] }],
    }),
    { p: p3, c: c3, calls: calls3 } = z;
  try {
    await loadSrt(p3, 'multi3.srt', 4);
    p3.on('dialog', (d) => d.accept());
    z.setTranslation((req) =>
      req.payload.translate_these_lines.length > 2 ? 'badjson' : 200,
    );
    await click(p3, 'btnAiStartRun');
    await check(p3, () => !document.querySelector('#btnAiStartRun').disabled);
    assert.equal(calls3.length, 3, JSON.stringify(calls3.map((q) => [q.host, q.payload.translate_these_lines.length])));
    assert(calls3.every((q) => q.key === `Bearer ${keys[0]}` && q.host === msHost));
    assert.equal(calls3[0].payload.translate_these_lines.length, 4);
    const requested = calls3
      .slice(1)
      .flatMap((q) => q.payload.translate_these_lines.map((l) => l.i))
      .sort((a, b) => a - b);
    assert.deepEqual(requested, [0, 1, 2, 3], 'each row validated exactly once');
    assert.match(await p3.locator('#aiProgressLog').innerText(), /תורגמו 4 שורות/);
    assert.equal(await p3.locator('#aiProgressPct').innerText(), '100%');
    await p3.locator('#aiProgressLog').scrollIntoViewIfNeeded();
    await shots(p3, 'multi-key-split-recovery');
    console.log('PASS malformed reply splits to smaller groups on same model, 100% only after full completion');
  } finally {
    await c3.close();
  }

  // Part 4: exhaustion - a lone cue that keeps returning malformed replies is
  // retried once on the same model and credential, then the run stops with an
  // actionable diagnosis, no false 100%, and resume completes it afterwards.
  const w = await aiPage({
      provider: 'modelscope',
      modelscopeKeys: keys,
      modelscopeKey: keys[0],
      rankedMode: true,
      autoFallback: true,
      modelOrder: [{ provider: 'modelscope', model: ms[0] }],
    }),
    { p: p4, c: c4, calls: calls4 } = w;
  try {
    await loadSrt(p4, 'multi4.srt', 1);
    p4.on('dialog', (d) => d.accept());
    w.setTranslation(() => 'badjson');
    await click(p4, 'btnAiStartRun');
    await check(p4, () => !document.querySelector('#btnAiStartRun').disabled);
    assert.equal(calls4.length, 2, JSON.stringify(calls4.map((q) => [q.host, q.key])));
    assert(calls4.every((q) => q.key === `Bearer ${keys[0]}`));
    const log = await p4.locator('#aiProgressLog').innerText();
    assert.match(log, /התרגום נעצר/);
    assert.match(log, /לא תורגמו/);
    assert.notEqual(await p4.locator('#aiProgressPct').innerText(), '100%');
    await shots(p4, 'multi-key-exhaustion');
    w.setTranslation(() => 200);
    await click(p4, 'btnAiResumeRun');
    await check(p4, () => !document.querySelector('#btnAiResumeRun').disabled);
    assert.equal(calls4.length, 3);
    assert.match(await p4.locator('#aiProgressLog').innerText(), /תורגמו 1 שורות/);
    await shots(p4, 'multi-key-resume-after-exhaustion');
    console.log('PASS exhaustion stops with diagnosis and no false 100%, resume completes the remaining cue');
  } finally {
    await c4.close();
  }
}
// A point between two painted runs on the same scanline of an ASS region.
async function gapInAss(p, left, top, right, bottom) {
  return p.locator('.JASSUB canvas').evaluate(
    (c, { left, top, right, bottom }) => {
      const r = c.getBoundingClientRect(),
        x1 = Math.floor((left * c.width) / 960),
        x2 = Math.floor((right * c.width) / 960),
        y1 = Math.floor((top * c.height) / 408),
        y2 = Math.floor((bottom * c.height) / 408),
        ctx = c.getContext('2d');
      for (let y = y1 + 2; y < y2 - 2; y++) {
        const data = ctx.getImageData(x1, y, x2 - x1, 1).data,
          runs = [];
        let s = -1;
        for (let i = 0; i < data.length / 4; i++) {
          if (data[i * 4 + 3] > 16) { if (s < 0) s = i; }
          else if (s >= 0) { runs.push([s, i - 1]); s = -1; }
        }
        if (s >= 0) runs.push([s, data.length / 4 - 1]);
        for (let i = 0; i + 1 < runs.length; i++) {
          const g0 = runs[i][1] + 1, g1 = runs[i + 1][0] - 1;
          if (g1 - g0 >= 3)
            return {
              x: r.left + ((x1 + (g0 + g1) / 2 + 0.5) * r.width) / c.width,
              y: r.top + ((y + 0.5) * r.height) / c.height,
            };
        }
      }
      return null;
    },
    { left, top, right, bottom },
  );
}
// The point between two adjacent words of one rendered caption line.
async function wordGap(p, name, line = 0) {
  return p.getByRole('button', { name }).evaluate((n, line) => {
    const text = n.children[line]?.firstChild;
    if (!text) return null;
    const words = [...text.textContent.matchAll(/\S+/gu)];
    if (words.length < 2) return null;
    const range = document.createRange(),
      rectOf = (m) => {
        range.setStart(text, m.index);
        range.setEnd(text, m.index + m[0].length);
        return range.getClientRects()[0];
      };
    const r1 = rectOf(words[0]), r2 = rectOf(words[1]);
    const lo = r1.left <= r2.left ? r1 : r2, hi = r1.left <= r2.left ? r2 : r1;
    return { x: (lo.right + hi.left) / 2, y: lo.top + lo.height / 2 };
  }, line);
}
async function hitfill(p, mode, kind) {
  await prepare(p, kind);
  // Transparent captions: with no visible backdrop, only the line itself counts.
  await p.locator('#globalBgBoxCheck').uncheck();
  if (mode === 'app' && kind === 'srt') {
    // Windowed playback: clicking a word gap in the displayed subtitle opens
    // the same on-video editor; clicking plain video keeps toggling playback.
    const gap = await wordGap(p, /Second ordinary cue/);
    await p.mouse.click(gap.x, gap.y);
    await check(p, () => !document.querySelector('#onVideoEditor').classList.contains('hidden'));
    assert.equal(await p.locator('#fullscreenSubtitleDialog').evaluate((d) => d.open), false);
    assert.equal(await activeText(p), 'Second ordinary cue');
    assert.equal(await p.locator('#btnOveAiOnce').isVisible(), true);
    await click(p, 'btnOveCancel');
    await check(p, () => document.querySelector('#onVideoEditor').classList.contains('hidden'));
    const vb = await p.locator('#videoPlayer').boundingBox();
    await p.mouse.click(vb.x + vb.width / 2, vb.y + vb.height / 2);
    await p.waitForFunction(() => !document.querySelector('video').paused);
    await p.locator('video').evaluate((v) => { v.pause(); v.currentTime = 4; });
    await p.waitForTimeout(90);
    await shots(p, 'windowed-line-fill');
    console.log('PASS windowed line fill opens same editor, outside subtitles keeps playback toggle');
  }
  await full(p);
  if (kind === 'srt') {
    // LTR: the gap between two words of the visible line selects its cue.
    const gap = await wordGap(p, /Second ordinary cue/);
    assert(gap, 'word gap point exists');
    await p.mouse.click(gap.x, gap.y);
    assert.equal(await activeText(p), 'Second ordinary cue');
    await click(p, 'btnCloseFullscreenSubtitles');
    await isClosed(p);
    await p.locator('#videoPlayer').evaluate((v) => { v.pause(); v.currentTime = 4; });

    // RTL + multiline: gap between words on the second line selects the cue.
    await p.locator('#fileInputSubs').setInputFiles({
      name: 'rtl.srt',
      mimeType: 'text/plain',
      buffer: Buffer.from(
        '1\n00:00:00,000 --> 00:00:10,000\nשורה ראשונה בעברית כאן\nשורה שנייה עם מילים נוספות\n',
      ),
    });
    await check(p, () => +document.querySelector('#cueCountBadge').textContent === 1);
    await p.locator('#videoPlayer').evaluate((v) => { v.pause(); v.currentTime = 4; });
    await p.waitForTimeout(120);
    const rtlGap = await wordGap(p, /שורה ראשונה/, 1);
    assert(rtlGap, 'RTL second-line gap point exists');
    await shots(p, `${mode}-rtl-line`);
    await p.mouse.click(rtlGap.x, rtlGap.y);
    assert.match(await activeText(p), /שורה שנייה עם מילים נוספות/);
    await click(p, 'btnCloseFullscreenSubtitles');
    await isClosed(p);
    await p.locator('#videoPlayer').evaluate((v) => { v.pause(); v.currentTime = 4; });

    // Just under the last line's text (button padding) is not the line: no
    // editor opens; the click does what a plain video click does.
    const pad = await p.getByRole('button', { name: /שורה ראשונה/ }).evaluate((n) => {
      const rows = [...n.querySelectorAll('span')];
      const range = document.createRange();
      range.selectNodeContents(rows.at(-1).firstChild);
      const r = range.getClientRects()[0];
      return { x: r.left + r.width / 2, y: r.bottom + 1.5 };
    });
    await p.mouse.click(pad.x, pad.y);
    await p.waitForTimeout(150);
    assert.equal(await p.locator('#onVideoEditor').evaluate((n) => n.classList.contains('hidden')), true);
    assert.equal(await ff(p).evaluate((d) => d.open), false);
    await p.waitForFunction(() => !document.querySelector('video').paused);
    await p.locator('#videoPlayer').evaluate((v) => { v.pause(); v.currentTime = 4; });
    await p.waitForTimeout(90);

    // Outside click: closes the editor window, continues playback, keeps the
    // unsaved edit as a draft without committing it; no click-through/reopen.
    const openRtl = await wordGap(p, /שורה ראשונה/, 0);
    await p.mouse.click(openRtl.x, openRtl.y);
    assert.match(await activeText(p), /שורה ראשונה בעברית כאן/);
    assert.equal(await p.locator('#btnOveAiOnce').isVisible(), true);
    await p.locator('#oveTextInput').fill('טיוטה לא שמורה');
    const box = await ff(p).boundingBox();
    const bx = box.x > 14 ? box.x - 8 : box.x + box.width + 8;
    await shots(p, `${mode}-srt-editor-open`);
    await p.mouse.click(bx, box.y + 40);
    await check(p, () => !document.querySelector('#fullscreenSubtitleDialog').open);
    await isClosed(p);
    await p.waitForFunction(() => !document.querySelector('video').paused);
    assert.match(
      await p.getByRole('button', { name: /שורה ראשונה/ }).first().getAttribute('aria-label'),
      /שורה ראשונה בעברית כאן/,
    );
    assert.equal(
      await p.getByRole('button', { name: /טיוטה לא שמורה/ }).count(),
      0,
      'unsaved text must not be committed to the cue',
    );
    await p.locator('#videoPlayer').evaluate((v) => { v.pause(); v.currentTime = 4; });
    await p.waitForTimeout(90);
    const reopen = await wordGap(p, /שורה ראשונה/, 0);
    await p.mouse.click(reopen.x, reopen.y);
    assert.equal(await activeText(p), 'טיוטה לא שמורה', 'draft restored on reopen');
    await click(p, 'btnCloseFullscreenSubtitles');
    await isClosed(p);
    await shots(p, `${mode}-srt-draft-restored`);
  } else {
    await check(
      p,
      () =>
        document.querySelector('.JASSUB:not(.ass-hidden) canvas') &&
        document.querySelector('#activeSubDisplay').classList.contains('hidden'),
    );
    let gap = null;
    for (let i = 0; i < 15 && !gap; i++) {
      await p.waitForTimeout(150);
      gap = await gapInAss(p, 348, 334, 614, 377);
    }
    assert(gap, 'ASS internal line gap found');
    await shots(p, `${mode}-ass-line`);
    await p.mouse.click(gap.x, gap.y);
    assert.equal(await activeText(p), 'MAIN CAPTION');
    assert.equal(await p.locator('#oveCueBadge').innerText(), '#7');
    await click(p, 'btnCloseFullscreenSubtitles');
    await isClosed(p);
    await p.locator('video').evaluate((v) => { v.pause(); v.currentTime = 4; });
    await p.waitForTimeout(90);
  }
  console.log('PASS', mode, kind, 'line fill hit-testing');
}
async function onces() {
  const x = await aiPage({
      provider: 'modelscope',
      modelscopeKey: dummy,
      modelscopeModel: ms[0],
      rankedMode: true,
      autoFallback: true,
      modelOrder: [{ provider: 'modelscope', model: ms[0] }],
    }),
    { p, c, calls } = x;
  try {
    await p.locator('[data-close-modal="aiTranslateModal"]').click();
    await p.locator('#fileInputSubs').setInputFiles({
      name: 'once.srt',
      mimeType: 'text/plain',
      buffer: Buffer.from(
        '1\n00:00:01,000 --> 00:00:03,000\nFirst source line.\n\n2\n00:00:04,000 --> 00:00:06,000\nSecond source line.\n',
      ),
    });
    await check(p, () => +document.querySelector('#cueCountBadge').textContent === 2);
    p.on('dialog', (d) => d.accept());
    await click(p, 'btnToggleDrawer');
    await p.locator('[data-open-ove]').first().click();
    assert.equal(await activeText(p), 'First source line.');
    // Missing-history states on a fresh cue.
    assert.equal(await p.locator('#btnOveRestorePrev').isDisabled(), true);
    assert.equal(await p.locator('#btnOveRevertSource').isDisabled(), true);
    // One-time retranslation with a different provider+model, approved once.
    const before = await p.evaluate((sk) => localStorage.getItem(sk), settingsKey);
    await p.locator('#oveOnceModel').selectOption(`ovh|${ovh}`);
    await click(p, 'btnOveAiOnce');
    await check(p, () => document.querySelector('#oveTextInput').value === 'שורת בדיקה בעברית.');
    assert.equal(calls.length, 1, JSON.stringify(calls.map((q) => [q.host, q.key])));
    assert.equal(calls[0].host, ovhHost);
    assert.equal(calls[0].key, undefined);
    assert.equal(calls[0].payload.translate_these_lines.length, 1);
    // No global mutation: settings, ranked order and route are untouched.
    assert.equal(await p.evaluate((sk) => localStorage.getItem(sk), settingsKey), before);
    assert.equal(await p.locator('#btnOveRevertSource').isDisabled(), false);
    await shots(p, 'once-retranslation');
    // Successive edits: manual edit pushes the AI text to previous history.
    await p.locator('#oveTextInput').fill('עריכה ידנית זמנית');
    await p.locator('#oveTextInput').press('Tab');
    assert.equal(await p.locator('#btnOveRestorePrev').isDisabled(), false);
    await click(p, 'btnOveRestorePrev');
    assert.equal(await activeText(p), 'שורת בדיקה בעברית.');
    // Revert all the way to the English source, then restore again.
    await click(p, 'btnOveRevertSource');
    assert.equal(await activeText(p), 'First source line.');
    assert.equal(await p.locator('#btnOveRevertSource').isDisabled(), true);
    await click(p, 'btnOveRestorePrev');
    assert.equal(await activeText(p), 'שורת בדיקה בעברית.');
    // Failure never overwrites the current text.
    x.setTranslation(() => 500);
    await click(p, 'btnOveAiOnce');
    await check(p, () => document.querySelector('#oveAiRunStatus').textContent.length > 0);
    assert.equal(await activeText(p), 'שורת בדיקה בעברית.');
    assert.equal(calls.length, 2);
    console.log('PASS one-time model retranslation, no settings mutation, successive restore/revert, failure keeps text');

    // The reported failure mode on the actual editor: a contaminated name
    // (מאסאטו for an explicit Takeru-sama) is rejected before saving; the
    // corrective retry runs on the same model; a faithful reply then saves.
    await p.locator('#fileInputSubs').setInputFiles({
      name: 'takeru.srt',
      mimeType: 'text/plain',
      buffer: Buffer.from(
        '1\n00:00:01,000 --> 00:00:04,000\nTakeru-sama, you have to be patient until your Maken is found.\n',
      ),
    });
    await check(p, () => +document.querySelector('#cueCountBadge').textContent === 1);
    await p.locator('[data-open-ove]').first().click();
    assert.equal(
      await activeText(p),
      'Takeru-sama, you have to be patient until your Maken is found.',
    );
    x.setReply(() => 'מאסאטו-סאמה, צריך להתאזר בסבלנות עד שהמאקו שלך יימצא.');
    await p.locator('#oveOnceModel').selectOption(`ovh|${ovh}`);
    x.setTranslation(() => 200);
    let callsBefore = calls.length;
    await click(p, 'btnOveAiOnce');
    await check(p, () =>
      document.querySelector('#oveAiRunStatus').textContent.includes('Takeru'),
    );
    assert.equal(
      await activeText(p),
      'Takeru-sama, you have to be patient until your Maken is found.',
      'a contaminated reply never replaces the cue text',
    );
    assert.equal(calls.length, callsBefore + 2, 'initial attempt plus one corrective retry');
    assert.match(await p.locator('#oveAiRunStatus').innerText(), /לא נשמרה/);
    await shots(p, 'once-name-rejected');
    x.setReply(() => 'טאקרו-סאמה, צריך להתאזר בסבלנות עד שהמאקו שלך יימצא.');
    callsBefore = calls.length;
    await click(p, 'btnOveAiOnce');
    await check(
      p,
      () =>
        document.querySelector('#oveTextInput').value ===
        'טאקרו-סאמה, צריך להתאזר בסבלנות עד שהמאקו שלך יימצא.',
    );
    assert.equal(calls.length, callsBefore + 1, 'a faithful reply needs no retry');
    assert.equal(
      await activeText(p),
      'טאקרו-סאמה, צריך להתאזר בסבלנות עד שהמאקו שלך יימצא.',
    );
    await shots(p, 'once-name-saved');
    console.log('PASS one-row name rejection before save, corrective retry, faithful save');
  } finally {
    await c.close();
  }
}
async function fonts() {
  const [c, p] = await openContext(true);
  try {
    await prepare(p, 'srt');
    // Template mode (may) without an available Narkisim: the app must say so.
    await p.locator('#expAssTypography').evaluate((n) => {
      n.value = 'may';
      n.dispatchEvent(new Event('change'));
    });
    await p.locator('#fileInputSubs').setInputFiles({
      name: 'hebrew.srt',
      mimeType: 'text/plain',
      buffer: Buffer.from(
        '1\n00:00:01,000 --> 00:00:09,000\nזוהי שורת בדיקה עברית לגופן\n',
      ),
    });
    await check(p, () => +document.querySelector('#cueCountBadge').textContent === 1);
    await p.locator('#videoPlayer').evaluate((v) => { v.pause(); v.currentTime = 4; });
    // Availability signal: visible warning while Narkisim is unavailable.
    await click(p, 'btnOpenExportModal');
    const avail = p.locator('#assFontAvailability');
    assert.equal(await avail.isVisible(), true);
    assert.match(await avail.innerText(), /אינו זמין/);
    assert.match(await p.locator('#toastContainer').innerText(), /גופן חלופי/);
    await shots(p, 'font-fallback-signaled');
    // A user-loaded local font is name-sniffed and registered for playback.
    await p.locator('#fileAssPreviewFonts').setInputFiles('/usr/share/fonts/truetype/noto/NotoSerifHebrew-Regular.ttf');
    await check(p, () => document.fonts.check('700 16px "Noto Serif Hebrew"'));
    assert.match(await p.locator('#assPreviewFontStatus').innerText(), /נטענו 1/);
    // Still honest about Narkisim itself.
    assert.match(await p.locator('#assFontAvailability').innerText(), /אינו זמין/);
    await p.locator('[data-close-modal="exportModal"]').first().click();
    // Opening the editor forces the DOM overlay renderer even when ASS is ready.
    await click(p, 'btnToggleDrawer');
    await p.locator('[data-open-ove]').first().click();
    await check(p, () => !document.querySelector('#onVideoEditor').classList.contains('hidden'));
    const style = await p.locator('.sub-live-box').first().evaluate((n) => {
      const cs = getComputedStyle(n);
      return { family: cs.fontFamily, weight: cs.fontWeight };
    });
    assert.match(style.family, /Narkisim/);
    assert.equal(style.weight, '800', 'template playback renders bold');
    // Actual pixels: switch the rendered cue to the loaded family and compare.
    const crop = p.locator('.sub-live-box').first();
    const before = await crop.screenshot();
    await p.locator('.sub-live-box').first().evaluate((n) => {
      n.style.fontFamily = '"Noto Serif Hebrew", serif';
    });
    await p.waitForTimeout(250);
    const after = await crop.screenshot();
    assert.notDeepEqual(Buffer.compare(before, after), 0, 'loaded font must change rendered pixels');
    await shots(p, 'font-loaded-pixels');
    // And the renderer receives the raw font for the ASS canvas too.
    await click(p, 'btnOveCancel');
    await check(p, () => document.querySelector('.JASSUB:not(.ass-hidden) canvas'));
    await shots(p, 'font-jassub-canvas');
    console.log('PASS typography: bold template playback, fallback signaled, local font registered for overlay and ASS renderer');
  } finally {
    await c.close();
  }
}
// Fractional display scaling (125%) made the worker report a fractional frame
// size while the canvas backing stays integer; subtitle hit-testing must still
// open the editor in windowed and fullscreen playback.
async function dpr() {
  const c = await browser.newContext({
    ...flags,
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1.25,
  });
  const p = await c.newPage();
  p.setDefaultTimeout(4500);
  watch(p);
  try {
    await p.goto(origin);
    await prepare(p, 'ass');
    await p.locator('#videoPlayer').evaluate((v) => { v.pause(); v.currentTime = 4; });
    await check(p, () => document.querySelectorAll('.toast').length === 0);
    await p.waitForTimeout(300);
    let pt;
    for (let i = 0; i < 15 && !pt; i++) {
      await p.waitForTimeout(150);
      pt = await sampleAss(p, 116, 91, 300, 140);
    }
    assert(pt, 'ASS rendered caption pixels at 1.25 DPR');
    await p.mouse.click(pt.x, pt.y);
    await check(p, () => !document.querySelector('#onVideoEditor').classList.contains('hidden'));
    assert.match(await activeText(p), /LEFT TITLE/);
    await click(p, 'btnOveCancel');
    await check(p, () => document.querySelector('#onVideoEditor').classList.contains('hidden'));
    await full(p);
    await p.waitForTimeout(600);
    let pt2;
    for (let i = 0; i < 15 && !pt2; i++) {
      await p.waitForTimeout(150);
      pt2 = await sampleAss(p, 673, 48, 915, 129);
    }
    assert(pt2, 'ASS rendered in fullscreen at 1.25 DPR');
    await p.mouse.click(pt2.x, pt2.y);
    assert.match(await activeText(p), /RIGHT TITLE/);
    await click(p, 'btnCloseFullscreenSubtitles');
    await isClosed(p);
    console.log('PASS fractional DPR windowed and fullscreen subtitle clicks');
  } finally {
    await c.close();
  }
}
// Total painted alpha pixels on the ASS canvas: which font actually rendered
// changes this count for the same cue text.
async function canvasInk(p) {
  return p.locator('.JASSUB canvas').evaluate((c) => {
    const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 16) n++;
    return n;
  });
}
async function waitAssInk(p, min = 50) {
  let ink = 0;
  for (let i = 0; i < 25 && ink < min; i++) {
    await p.waitForTimeout(200);
    ink = await canvasInk(p);
  }
  return ink;
}
// Local Narkisim: the installed-fonts button (Local Font Access), IndexedDB
// persistence across reloads, the clear control, weight-range registration,
// and the ASS renderer really using the loaded font. The font is the
// documented test double from fixtures/FONTS.txt, never real Narkisim.
async function fontsys() {
  const c = await browser.newContext({
    ...flags,
    viewport: { width: 1440, height: 900 },
  });
  await c.route('**/*', (r) =>
    r.request().url().startsWith(origin) ? r.continue() : r.abort(),
  );
  await c.addInitScript(() => {
    // Stand-in for the Local Font Access API, served by the test server.
    window.queryLocalFonts = async () => {
      const bytes = await (
        await fetch('/tests/fixtures/font-standin-regular.ttf')
      ).arrayBuffer();
      return [
        {
          family: 'Narkisim',
          fullName: 'Narkisim test double Regular',
          postscriptName: 'NarkisimTestDouble-Regular',
          style: 'Regular',
          blob: async () => new Blob([bytes]),
        },
      ];
    };
  });
  const p = await c.newPage();
  p.setDefaultTimeout(6000);
  watch(p);
  try {
    await p.goto(origin);
    await p.waitForFunction(
      () => document.querySelector('#btnFullscreen').onclick,
    );
    await prepare(p, 'srt');
    await p.locator('#expAssTypography').evaluate((n) => {
      n.value = 'may';
      n.dispatchEvent(new Event('change'));
    });
    await p.locator('#fileInputSubs').setInputFiles({
      name: 'hebrew.srt',
      mimeType: 'text/plain',
      buffer: Buffer.from(
        '1\n00:00:01,000 --> 00:00:09,000\nזוהי שורת בדיקה עברית לגופן\n',
      ),
    });
    await check(
      p,
      () => +document.querySelector('#cueCountBadge').textContent === 1,
    );
    await p
      .locator('#videoPlayer')
      .evaluate((v) => {
        v.pause();
        v.currentTime = 4;
      });
    await click(p, 'btnOpenExportModal');
    // Honest signal while nothing is loaded.
    assert.match(
      await p.locator('#assFontAvailability').innerText(),
      /אינו זמין/,
    );
    // Installed-fonts button: finds and loads the (stubbed) system Narkisim.
    await click(p, 'btnUseInstalledFonts');
    await p.waitForFunction(
      () =>
        /נמצאו ונטענו 1 גופני Narkisim/.test(
          document.querySelector('#assPreviewFontStatus').textContent,
        ),
    );
    await p.waitForFunction(
      () =>
        [...document.fonts].some((f) => f.family === 'Narkisim'),
    );
    assert.match(
      await p.locator('#assFontAvailability').innerText(),
      /זמין/,
    );
    // Weight range: bold text selects the loaded family, not a fallback.
    assert.equal(
      await p.evaluate(
        () => [...document.fonts].find((f) => f.family === 'Narkisim')?.weight,
      ),
      '1 1000',
      'bold weight registered for the loaded font',
    );
    await p.locator('[data-close-modal="exportModal"]').first().click();
    // The ASS renderer paints the May-template caption with the loaded font.
    await check(
      p,
      () => document.querySelector('.JASSUB:not(.ass-hidden) canvas'),
    );
    const inkWithFont = await waitAssInk(p);
    assert(inkWithFont > 50, 'ASS caption painted with the loaded font');
    await shots(p, 'fontsys-ass-loaded');
    // Regular vs bold style with only a regular font loaded: libass either
    // synthesizes bold or honestly renders regular. Both are acceptable; the
    // check records which one happens and never falls back to another family.
    await p.locator('#expAssTypography').evaluate((n) => {
      n.value = 'source';
      n.dispatchEvent(new Event('change'));
    });
    const boldAss = [
      '[Script Info]',
      'ScriptType: v4.00+',
      'PlayResX: 960',
      'PlayResY: 408',
      '',
      '[V4+ Styles]',
      'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
      'Style: R,Narkisim,60,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,2,0,2,20,20,20,1',
      'Style: B,Narkisim,60,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,2,0,2,20,20,20,1',
      '',
      '[Events]',
      'Format: Layer, Start, End, Style, Actor, MarginL, MarginR, MarginV, Effect, Text',
      'Dialogue: 0,0:00:01.00,0:00:05.00,R,,0,0,0,,זוהי שורת בדיקה עברית לגופן',
      'Dialogue: 0,0:00:06.00,0:00:09.00,B,,0,0,0,,זוהי שורת בדיקה עברית לגופן',
    ].join('\n');
    await p.locator('#fileInputSubs').setInputFiles({
      name: 'bold.ass',
      mimeType: 'text/plain',
      buffer: Buffer.from(boldAss),
    });
    await check(
      p,
      () => +document.querySelector('#cueCountBadge').textContent === 2,
    );
    await p
      .locator('#videoPlayer')
      .evaluate((v) => {
        v.pause();
        v.currentTime = 2;
      });
    const inkRegular = await waitAssInk(p);
    assert(inkRegular > 50, 'regular-weight caption painted');
    await shots(p, 'fontsys-regular-style');
    await p
      .locator('#videoPlayer')
      .evaluate((v) => {
        v.pause();
        v.currentTime = 7;
      });
    let inkBold = 0;
    for (let i = 0; i < 25 && !inkBold; i++) {
      await p.waitForTimeout(200);
      const n = await canvasInk(p);
      if (Math.abs(n - inkRegular) > inkRegular * 0.02 || n > 50) inkBold = n;
    }
    assert(inkBold > 50, 'bold-style caption painted with the same family');
    console.log(
      `INFO regular-vs-bold ink ${inkRegular} vs ${inkBold}: ` +
        (inkBold > inkRegular * 1.02
          ? 'bold is synthesized/emboldened'
          : 'bold style renders regular weight with the same family'),
    );
    await shots(p, 'fontsys-bold-style');
    // Back to the template mode before the reload checks.
    await p.locator('#expAssTypography').evaluate((n) => {
      n.value = 'may';
      n.dispatchEvent(new Event('change'));
    });
    // Persistence: a reload in the same profile restores the stored fonts.
    await p.reload();
    await p.waitForFunction(
      () =>
        /שוחזרו 1 קובצי גופן/.test(
          document.querySelector('#assPreviewFontStatus')?.textContent || '',
        ),
    );
    await click(p, 'btnOpenExportModal');
    assert.match(
      await p.locator('#assFontAvailability').innerText(),
      /זמין/,
    );
    await shots(p, 'fontsys-restored');
    // The clear control removes them from the device for good.
    await click(p, 'btnClearPreviewFonts');
    await p.waitForFunction(
      () =>
        /הוסרו/.test(
          document.querySelector('#assPreviewFontStatus').textContent,
        ),
    );
    await p.reload();
    await p.waitForFunction(
      () => document.querySelector('#btnFullscreen').onclick,
    );
    await p.waitForTimeout(400);
    await click(p, 'btnOpenExportModal');
    assert(
      await p.evaluate(
        () => ![...document.fonts].some((f) => f.family === 'Narkisim'),
      ),
      'cleared fonts stay cleared after reload',
    );
    assert.match(
      await p.locator('#assFontAvailability').innerText(),
      /אינו זמין/,
    );
    console.log(
      'PASS local Narkisim: installed-fonts button, real ASS rendering, persistence across reload, clear control, bold registration',
    );
  } finally {
    await c.close();
  }
}
async function fullscreenCursor(mode) {
  const [c, p] = await openContext(mode === 'app');
  const cursorAt = (x, y) => p.evaluate(([x, y]) =>
    getComputedStyle(document.elementFromPoint(x, y)).cursor, [x, y]);
  const idle = async (x, y) => p.waitForFunction(([x, y]) =>
    getComputedStyle(document.elementFromPoint(x, y)).cursor === 'none', [x, y]);
  try {
    await prepare(p, 'srt');
    await full(p);
    assert.equal(await p.evaluate(() => document.fullscreenElement?.id || 'app'),
      mode === 'native' ? 'playerShell' : 'app');
    const cue = p.getByRole('button', { name: /Second ordinary cue/ });
    await cue.waitFor({ state: 'visible' });
    const r = await cue.boundingBox();
    const x = Math.round(r.x + r.width / 2), y = Math.round(r.y + r.height / 2);
    await p.mouse.move(x, y - 1);
    const started = Date.now();
    await p.waitForTimeout(2000);
    await p.mouse.move(x, y);
    assert.equal(await cursorAt(x, y), 'pointer', 'visible over caption on movement');
    await p.waitForTimeout(1400);
    assert.equal(await cursorAt(x, y), 'pointer', 'idle timer restarts on movement');
    await idle(x, y);
    assert(Date.now() - started >= 4900, 'roughly three seconds after last movement');
    await p.mouse.move(x + 1, y);
    assert.equal(await cursorAt(x + 1, y), 'pointer', 'immediately restored on mouse move');
    await idle(x + 1, y);
    // Dispatch a click at the same point without mouse movement while hidden.
    await p.mouse.down();
    await p.mouse.up();
    assert.equal(await activeText(p), 'Second ordinary cue');
    await p.locator('#editorPlayback summary').click();
    const vol = await p.locator('#playerVolume').boundingBox();
    const vx = Math.round(vol.x + vol.width / 2), vy = Math.round(vol.y + vol.height / 2);
    await p.mouse.move(vx, vy);
    await p.waitForTimeout(3150);
    assert.equal(await cursorAt(vx, vy), 'pointer', 'stays visible on the editor playback controls');
    await click(p, 'btnCloseFullscreenSubtitles');
    await p.mouse.move(x, y);
    await idle(x, y);
    await press(p, 'f');
    await check(p, () => !document.querySelector('#playerShell').classList.contains('is-full-view'));
    const winCue = await cue.boundingBox();
    const wx = Math.round(winCue.x + winCue.width / 2), wy = Math.round(winCue.y + winCue.height / 2);
    await p.mouse.move(wx, wy);
    await p.waitForTimeout(3150);
    assert.equal(await cursorAt(wx, wy), 'pointer', 'windowed cursor never hides');
    console.log('PASS', mode, 'fullscreen cursor timeout, reset, instant reveal, hidden caption click, editor controls, windowed cursor');
  } finally { await c.close(); }
}
async function savedQa() {
  const [c,p] = await openContext();
  try {
    await p.locator('#fileInputVideo').setInputFiles(path.join(fixtures, 'test-wide.webm'));
    await check(p, () => document.querySelector('video').readyState >= 2);
    const buffer = Buffer.from('1\n00:00:02,000 --> 00:00:05,000\nTakeru-sama, wait here!\n\n2\n00:00:07,000 --> 00:00:10,000\nזה ממש awkward.\n\n3\n00:00:12,000 --> 00:00:15,000\nחבר USB עכשיו.\n\n4\n00:00:17,000 --> 00:00:20,000\nStay with me.\n');
    await p.locator('#fileInputSubs').setInputFiles({ name: 'qa-sample.srt', mimeType: 'text/plain', buffer });
    await check(p, () => document.querySelector('#cueCountBadge').textContent === '4');
    await click(p,'btnOpenQaModal');
    const originalRow = p.locator('#qaIssueList details').filter({hasText:'Takeru-sama'});
    await originalRow.locator('summary').click();
    await originalRow.locator('[data-qa-jump]').click();
    await p.locator('#oveTextInput').fill('מאסאטו, חכה כאן!');
    await click(p,'btnOveSaveResume');
    await p.locator('video').evaluate((v) => v.pause());
    await click(p,'btnOpenAiModal');
    // Fill the real project glossary (there are no model calls).
    await p.locator('#aiGlossaryInput').evaluate((input) => {
      input.value = 'Takeru = טאקרו';
      input.dispatchEvent(new Event('change', {bubbles:true}));
    });
    await p.locator('[data-close-modal="aiTranslateModal"]').click();
    await click(p,'btnOpenExportModal');
    await p.locator('#expBaseName').fill('qa-sample-out');
    const download = async () => {
      const pending = p.waitForEvent('download');
      await click(p,'btnExportSrt');
      const file = await pending;
      assert.equal(file.suggestedFilename(),'qa-sample-out.srt');
      return fs.readFile(await file.path(), 'utf8');
    };
    await shots(p,'qa-export-entry');
    const before = await download(); // Export never requires QA.
    await click(p,'btnQaFromExport');
    assert.equal(await p.locator('#exportModal').isVisible(),false);
    const rows = p.locator('#qaIssueList .qa-row');
    assert.equal(await rows.count(),3);
    assert.match(await rows.nth(0).textContent(), /לפי המילון כדאי לבדוק:.*takeru.*טאקרו/is);
    assert.match(await rows.nth(1).textContent(), /אותיות לטיניות לצד עברית:.*awkward/s);
    assert.match(await rows.nth(2).textContent(), /הטקסט עדיין זהה למקור האנגלי/);
    await shots(p,'qa-saved-results');
    await click(p,'btnQaBackToExport');
    assert.equal(await p.locator('#qaModal').isVisible(),false);
    assert.equal(await download(),before);
    assert.match(before,/מאסאטו, חכה כאן!/);
    assert.match(before,/זה ממש awkward\./);
    await click(p,'btnQaFromExport');
    await rows.nth(1).locator('summary').click();
    await rows.nth(1).locator('[data-qa-jump]').click();
    await check(p,() => Math.abs(document.querySelector('video').currentTime - 7.02) < 0.02);
    assert.equal(await p.locator('#onVideoEditor').isVisible(),true);
    assert.equal(await activeText(p),'זה ממש awkward.');
    await shots(p,'qa-cue-jump');
    console.log('PASS saved QA warnings, optional export navigation, byte-identical SRT before/after QA, real cue seek and editor');
  } finally { await c.close(); }
}
async function qaFixes() {
  const [c,p] = await openContext();
  const long = 'באקדמיית טנבי יש קבוצת תלמידים שמייצגת את כל הכיתה שלנו.';
  const lines = [
    ['02,000','05,090','אני כבר חוזר.'], ['05,000','05,670','אוי!'],
    ['07,000','14,800',long], ['16,000','16,200','הכתובית הזאת מופיעה מהר מדי!'],
    ...Array.from({length: 15},(_,i) => [`${String(20+i*2).padStart(2,'0')},000`,`${21+i*2},800`,`שלום , מה נשמע ? ${i % 2 ? 'היי!' : 'שוב!'}`]),
    ['50,000','55,600','בינתיים נבדוק שזה באמת עובד.'], ['53,000','55,000','פעם נוספת.'],
  ];
  const buffer = Buffer.from(lines.map(([a,b,text],i) => `${i+1}\n00:00:${a} --> 00:00:${b}\n${text}`).join('\n\n'));
  const load = async (page) => {
    await page.locator('#fileInputVideo').setInputFiles(path.join(fixtures, 'test-wide.webm'));
    await check(page, () => document.querySelector('video').readyState >= 2);
    await page.locator('#fileInputSubs').setInputFiles({ name: 'qa-check.srt', mimeType: 'text/plain', buffer });
    await check(page, () => document.querySelector('#cueCountBadge').textContent === '21');
  };
  try {
    await load(p);
    const exportSrt = async () => {
      const pending = p.waitForEvent('download');
      await click(p,'btnExportSrt');
      return fs.readFile(await (await pending).path(), 'utf8');
    };
      const reportRows = p.locator('#qaIssueList .qa-row');
    const preview = p.locator('#qaFixPreview');
    const compare = p.locator('#qaFixList .qa-compare');
    await click(p,'btnOpenExportModal');
    const baseline = await exportSrt();
    await click(p,'btnQaFromExport');
    await p.locator('.qa-guide summary').click();
    assert.equal(await p.locator('#qaMetricHelp dt').count(), 7);
    await p.locator('.qa-guide summary').click();
    assert.match(await p.locator('#qaResultsLimit').innerText(), /מתוך 19/);
    assert.equal(await reportRows.count(),12);
    await click(p,'btnQaNextPage');
    assert.equal(await reportRows.count(),7);
    await click(p,'btnQaPrevPage');
    await p.locator('#qaIssueFilter').selectOption('overlap');
    assert.equal(await reportRows.count(),2);
    const overlapRow = reportRows.first();
    await overlapRow.locator('summary').click();
    assert.match(await overlapRow.innerText(), /0\.09/);
    assert.match(await overlapRow.innerText(), /משך קצר מדי \(0\.67 שנ׳\)/);
    assert.equal(await overlapRow.locator('[data-qa-proposal="overlap"]').count(), 1);
    await p.locator('#qaModal .modal-body').evaluate((el) => el.scrollTop = 0);
    await p.waitForTimeout(100);
    await shots(p,'qa-report-details');
    await overlapRow.locator('[data-qa-proposal="overlap"]').click();
    assert.equal(await preview.isVisible(),true);
    assert.match(await compare.innerText(), /05,090/);
    assert.match(await compare.innerText(), /04,960/);
    await shots(p,'qa-preview-timing');
    await press(p,'Escape');
    assert.equal(await preview.isVisible(),false);
    await click(p,'btnQaBackToExport');
    assert.equal(await exportSrt(),baseline,'canceling preview cannot change exported text');
    await click(p,'btnQaFromExport');
    await click(p,'btnQaPeak');
    assert.equal(await p.locator('#qaIssueFilter').inputValue(),'speed');
    assert.match(await p.locator('#qaIssueList details[open]').innerText(), /הכתובית הזאת מופיעה מהר מדי/);
    await click(p,'btnQaFixPunct');
    assert.equal(await p.locator('#btnQaApplyFixes').isDisabled(),true);
    assert.equal(await compare.count(),8);
    await p.locator('#qaFixList input').first().check();
    await click(p,'btnQaNextFixPage');
    assert.equal(await compare.count(),7);
    await p.locator('#qaFixList input').first().check();
    await click(p,'btnQaPrevFixPage');
    assert.equal(await p.locator('#qaFixList input').first().isChecked(),true);
    await shots(p,'qa-preview-text');
    await click(p,'btnQaApplyFixes');
    assert.equal(await p.locator('#btnQaUndoFix').isVisible(),true);
    assert.match(await p.locator('#qaNotice').innerText(), /הוחלו 2 תיקונים/);
    await shots(p,'qa-undo');
    await click(p,'btnQaBackToExport');
    const selected = await exportSrt();
    const replacements = (selected.match(/שלום, מה נשמע\?/g) || []).length;
    assert.equal(replacements,2,'only the selected rows change, including across pages');
    await click(p,'btnQaFromExport');
    await click(p,'btnQaUndoFix');
    await click(p,'btnQaBackToExport');
    assert.equal(await exportSrt(), baseline, 'SHA-equivalent source after dedicated undo');
    await click(p,'btnQaFromExport');
    await click(p,'btnQaWrapLines');
    assert.equal(await compare.count(),1);
    const after = await compare.locator(':scope > div').nth(1).locator('.qa-text').innerText();
    assert.equal(after.replace('\n',' '),long);
    assert.equal(after.split('\n').length,2);
    await p.locator('#qaFixList input').check();
    await click(p,'btnQaApplyFixes');
    await click(p,'btnQaBackToExport');
    assert.notEqual(await exportSrt(), baseline);
    await click(p,'btnQaFromExport');
    await click(p,'btnQaUndoFix');
    await click(p,'btnQaFixOverlaps');
    assert.equal(await compare.count(),1,'the long collision is not proposed');
    await p.locator('#qaFixList input').check();
    await click(p,'btnQaApplyFixes');
    await click(p,'btnQaBackToExport');
    assert.match(await exportSrt(), /00:00:02,000 --> 00:00:04,960/);
    await click(p,'btnQaFromExport');
    await click(p,'btnQaUndoFix');
    await click(p,'btnQaBackToExport');
    assert.equal(await exportSrt(),baseline);
    await click(p,'btnQaFromExport');
    await p.locator('#qaIssueFilter').selectOption('overlap');
    await reportRows.first().locator('summary').click();
    await reportRows.first().getByRole('button',{name:'פתח זמנים של #1',exact:true}).click();
    assert.equal(await p.locator('#drawerCueList [data-time-end]').first().evaluate((el) => document.activeElement === el),true);
    assert.equal(await p.locator('#drawerCueList [data-time-end]').first().inputValue(),'00:00:05,090');
    await p.locator('#drawerCueList [data-time-end]').first().fill('00:00:04,900');
    await press(p,'Tab');
    await click(p,'btnOpenQaModal');
    assert.equal(await p.locator('#btnQaFixOverlaps').isDisabled(),true);
    console.log('PASS QA metrics and details, filter/pagination, timing and text before/after, cancel, cross-page selection, exact SRT apply/undo, manual timing link');
  } finally { await c.close(); }
  const mobile = await browser.newContext({ ...flags, viewport: {width:390,height:844}, hasTouch: true, isMobile: true });
  try {
    const page = await mobile.newPage();
    watch(page);
    await page.goto(origin);
    await load(page);
    await click(page,'btnOpenQaModal');
    await click(page,'btnQaWrapLines');
    assert.equal(await page.locator('#qaModal .modal-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),true);
    await page.locator('#qaFixList input').check();
    await shots(page,'qa-mobile-preview');
  } finally { await mobile.close(); }
}

const tasksToRun = (process.argv[2] || 'srt,ass,keys,continuity,multkeys,hitfill,onces,fonts,extras,dpr,fontsys,cursor,qa,qafix,openrouter').split(
  ',',
);
try {
  for (const mode of ['app', 'native'])
    for (const kind of ['srt', 'ass']) {
      if (!tasksToRun.includes(kind)) continue;
      const [c, p] = await openContext(mode === 'app');
      try {
        await (kind === 'srt' ? ordinary(p, mode) : ass(p, mode));
        console.log('PASS', mode, kind);
      } finally {
        await c.close();
      }
    }
  if (tasksToRun.includes('qa')) await savedQa();
  if (tasksToRun.includes('qafix')) await qaFixes();
  if (tasksToRun.includes('cursor'))
    for (const mode of ['app', 'native']) await fullscreenCursor(mode);
  if (tasksToRun.includes('extras')) await extras();
  if (tasksToRun.includes('hitfill'))
    for (const mode of ['app', 'native'])
      for (const kind of ['srt', 'ass']) {
        const [c, p] = await openContext(mode === 'app');
        try {
          await hitfill(p, mode, kind);
        } finally {
          await c.close();
        }
      }
  if (tasksToRun.includes('onces')) await onces();
  if (tasksToRun.includes('fonts')) await fonts();
  if (tasksToRun.includes('keys')) await credentials();
  if (tasksToRun.includes('openrouter')) await openRouter();
  if (tasksToRun.includes('continuity')) await continuity();
  if (tasksToRun.includes('multkeys')) await multkeys();
  if (tasksToRun.includes('dpr')) await dpr();
  if (tasksToRun.includes('fontsys')) await fontsys();
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  server.close();
}
