const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox'] });
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const errors = [];
  p.on('pageerror', error => errors.push(error.stack));
  const menu = name => p.getByRole('button', { name, exact: true }).first().click();
  const editor = p.locator('#page');
  const query = p.locator('#documentSearchInput');
  const results = p.locator('.document-search-result');
  const status = p.locator('#documentSearchStatus');
  const pins = p.locator('#pinnedTabList button');

  try {
    await p.goto(process.env.MEGADOC_URL || 'http://localhost:8000');
    await p.evaluate(() => localStorage.setItem('megadoc-v2', JSON.stringify({
      docTitle: 'Notes', activeTabId: 'root', roots: ['root', 'other'], expanded: [],
      tabs: {
        root: { id: 'root', title: 'Projects', children: ['child'], content: '<p>Current tab</p>' },
        child: { id: 'child', title: 'Archive', parentId: 'root', children: ['nested'], content: '<p>Older notes</p>' },
        nested: {
          id: 'nested', title: 'Release notes', parentId: 'child', children: [],
          content: '<p>First <b>North</b>star &amp; &lt;draft&gt;.</p><p>Second NORTHSTAR.</p><p>left<br>right</p><p><span contenteditable="false">private marker</span></p>',
          history: [{ t: 1, content: 'Original' }], comments: [{ id: 'comment', body: 'Keep me' }], extra: { keep: true },
        },
        other: { id: 'other', title: 'Northstar index', children: [], content: '<p>Group A+B (draft)</p>' },
      },
    })));
    await p.reload();
    assert.equal(await p.locator('#tabsTree [data-id=nested]').count(), 0);

    await p.keyboard.press('Control+Alt+f');
    assert.equal(await query.evaluate(el => document.activeElement === el), true);
    await query.fill('northstar');
    assert.equal(await status.innerText(), '3 matches');
    assert.equal(await results.first().locator('mark').innerText(), 'Northstar');
    assert.match(await results.first().innerText(), /Projects › Archive › Release notes/);
    assert.match(await results.first().innerText(), /& <draft>/);
    assert.match(await results.last().innerText(), /Tab title/);
    await results.nth(1).click();
    assert.equal(await p.evaluate(() => getSelection().toString()), 'NORTHSTAR');
    assert.equal(await p.locator('#tabsTree [data-id=nested].active').count(), 1);

    await p.keyboard.press('Control+f');
    await p.locator('#findInput').fill('northstar');
    assert.equal(await p.locator('#findCount').innerText(), '1 / 2');
    await p.locator('#findClose').click();
    await p.locator('#searchDocument').click();
    await query.press('Tab');
    assert.equal(await p.locator('#modalClose').evaluate(el => el === document.activeElement), true);
    await p.keyboard.press('Escape');
    assert.equal(await p.locator('#searchDocument').evaluate(el => el === document.activeElement), true);
    await p.keyboard.press('Enter');
    for (const term of ['leftright', 'private marker', 'missing']) {
      await query.fill(term);
      assert.equal(await status.innerText(), 'No matches');
    }
    await query.fill('a+b (draft)');
    assert.equal(await results.first().locator('mark').innerText(), 'A+B (draft)');
    await query.press('Enter');
    assert.equal(await p.evaluate(() => getSelection().toString()), 'A+B (draft)');
    assert.equal(await editor.innerText(), 'Group A+B (draft)');

    await p.locator('#tabsTree [data-id=nested]').click({ button: 'right' });
    await p.locator('#contextMenu [data-a=pin]').click();
    assert.equal(await pins.first().innerText(), 'Release notes');
    await pins.first().click();
    assert.equal(await pins.first().getAttribute('aria-current'), 'page');
    await p.locator('#collapseAll').click();
    assert.equal(await p.locator('#tabsTree [data-id=nested]').count(), 0);
    assert.equal(await pins.count(), 1);
    await p.waitForFunction(() => JSON.parse(localStorage.getItem('megadoc-v2')).tabs.nested.tabPinned === true);
    await p.reload();
    assert.equal(await pins.first().getAttribute('aria-current'), 'page');

    await menu('File');
    const [download] = await Promise.all([
      p.waitForEvent('download'), p.locator('#menuDropdown .mi').filter({ hasText: 'Export as JSON' }).click(),
    ]);
    const chunks = [];
    for await (const chunk of await download.createReadStream()) chunks.push(chunk);
    const backup = Buffer.concat(chunks);
    const saved = JSON.parse(backup);
    assert.equal(saved.tabs.nested.tabPinned, true);
    assert.deepEqual(saved.tabs.nested.extra, { keep: true });
    assert.equal(saved.tabs.nested.history[0].content, 'Original');
    assert.equal(saved.tabs.nested.comments[0].body, 'Keep me');
    assert.deepEqual(saved.tabs.child.children, ['nested']);
    await menu('View');
    await p.locator('#menuDropdown .mi').filter({ hasText: 'Pin or unpin current tab' }).click();
    assert.equal(await pins.count(), 0);
    await p.locator('#importFile').setInputFiles({ name: 'notes.json', mimeType: 'application/json', buffer: backup });
    await pins.first().waitFor();

    await p.setViewportSize({ width: 390, height: 844 });
    await p.reload();
    await p.locator('#panelReopen').click();
    await pins.first().click();
    assert.equal(await p.locator('#panelReopen').getAttribute('aria-expanded'), 'false');
    await p.locator('#panelReopen').click();
    await p.locator('#searchDocument').click();
    await query.fill('Northstar index');
    await results.first().click();
    assert.equal(await p.locator('#panelReopen').getAttribute('aria-expanded'), 'false');
    assert.match(await editor.innerText(), /Group A\+B/);
    assert.deepEqual(errors, []);
    console.log('Document search and pinned tab navigation passed on desktop and mobile');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
