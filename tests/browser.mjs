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
  assert.equal(await p.locator('#globalFontSize').isVisible(), true);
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
    translationStep = null;
  const respond = (r, json, status = 200) => r.fulfill({ json, status });
  await c.route('**/*', async (r) => {
    const req = r.request(),
      url = new URL(req.url());
    if (req.url().startsWith(origin)) return r.continue();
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
      [msHost, ovhHost].includes(url.hostname) &&
      url.pathname === '/v1/chat/completions'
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
      if (status !== 200)
        return respond(
          r,
          { error: { message: 'mock provider error ' + dummy } },
          status,
        ).catch(() => {});
      const rows = payload.translate_these_lines.map(({ i, en }) => ({
        i,
        he: /Captain Arlen/i.test(en)
          ? 'קפטן ארלן שמר על שער השחר.'
          : 'שורת בדיקה בעברית.',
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
    assert.equal(await p.locator('#aiSavedCredential').isVisible(), true);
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
    assert.equal(await p.locator('#aiSavedCredential').isVisible(), false);
    await p.locator('#aiProviderQuick').selectOption('modelscope');
    assert.match(await s.innerText(), /טרם נבדק/);
    p.once('dialog', (d) => d.accept());
    await click(p, 'btnAiRemoveCredential');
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
        k.endsWith(':v1.8.8'),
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
    assert.match(await pp.locator('.ai-free-pill').innerText(), /1\.8\.8/);
    console.log(
      'PASS ordinary transparent padding miss, Escape close, installed service worker and offline reload',
    );
  } finally {
    await cc.close();
  }
}
const tasksToRun = (process.argv[2] || 'srt,ass,keys,continuity,extras').split(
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
  if (tasksToRun.includes('extras')) await extras();
  if (tasksToRun.includes('keys')) await credentials();
  if (tasksToRun.includes('continuity')) await continuity();
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  server.close();
}
