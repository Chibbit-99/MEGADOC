const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

const fixture = {
  docTitle: 'Project notebook',
  activeTabId: 'root',
  roots: ['root', 'archive'],
  expanded: ['root'],
  tabs: {
    root: {
      id: 'root', title: 'Projects', children: ['ten', 'two', 'source'],
      content: '<p>Hello <b>world</b> &amp; earth.</p><p><a href="https://example.com/reference">Reference</a> · <a href="#" data-megadoc-tab-target="source" data-megadoc-heading-index="0" data-megadoc-heading-id="shared" data-megadoc-heading-text="Project details">Project details</a></p><ul class="checklist"><li><input type="checkbox" contenteditable="false" checked> Existing task</li></ul>',
    },
    ten: { id: 'ten', title: 'Task 10', parentId: 'root' },
    two: { id: 'two', title: 'Task 2', parentId: 'root' },
    source: {
      id: 'source', title: 'Notes', parentId: 'root', children: ['nested'],
      content: '<h2 id="shared">Project details</h2><p><a href="mailto:test@example.com">Contact</a> <a href="#md-note-f1" id="md-ref-f1" data-megadoc-footnote="f1" data-footnote-number="1" data-footnote-text="Read this note">[1]</a></p><ul class="checklist"><li><input type="checkbox" contenteditable="false"> Ship notes</li></ul><table data-megadoc-toc="1"><tbody><tr><td><a href="#shared" data-megadoc-toc-index="0" data-megadoc-toc-id="shared">Contents entry</a></td></tr></tbody></table>',
      history: [{ t: 1, content: '<p>Older draft</p>' }], comments: [{ id: 'c1', text: 'Keep this' }], extra: { preserve: true },
    },
    nested: {
      id: 'nested', title: 'Nested', parentId: 'source',
      content: '<p><a href="#" data-megadoc-tab-target="archive" data-megadoc-bookmark-target="archive-mark">Archive marker</a> <a href="#" data-megadoc-tab-target="missing">Stale tab link</a></p><script type="application/json">{"fixture":"must not appear in HTML"}</script>',
    },
    archive: {
      id: 'archive', title: 'Archive', children: [],
      content: '<h2 id="shared">Archive index</h2><p><a href="#shared">Jump to index</a> <a href="#" data-megadoc-bookmark="archive-mark">Marker</a></p>',
    },
  },
};

async function openMenu(page, menu, command) {
  await page.locator('#menubar').getByRole('button', { name: menu, exact: true }).click();
  await page.locator('#menuDropdown').getByRole('button', { name: command, exact: true }).click();
}

async function download(page, command) {
  const [file] = await Promise.all([page.waitForEvent('download'), openMenu(page, 'File', command)]);
  const chunks = [];
  for await (const chunk of await file.createReadStream()) chunks.push(chunk);
  return { filename: file.suggestedFilename(), buffer: Buffer.concat(chunks) };
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox'] });
  const baseUrl = process.env.MEGADOC_URL || 'http://localhost:8000';
  const p = await browser.newPage({ viewport: { width: 1400, height: 900 }, timezoneId: 'Australia/Sydney' });
  const errors = [];
  p.on('pageerror', error => errors.push(error.stack));
  const tab = id => p.locator(`#tabsTree .tab-row[data-id="${id}"]`);
  const editor = p.locator('#page');
  const close = () => p.locator('#modalClose').click();
  const menu = (name, command) => openMenu(p, name, command);

  try {
    await p.goto(baseUrl);
    await p.evaluate(value => localStorage.setItem('megadoc-v2', JSON.stringify(value)), fixture);
    await p.reload();

    await editor.locator('p').first().evaluate(el => {
      el.closest('#page').focus();
      const range = document.createRange();
      range.setStart(el.firstChild, 0);
      range.setEnd(el.querySelector('b').firstChild, 5);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await menu('Tools', 'Word count');
    assert.equal(await p.locator('#writingScope').inputValue(), 'selection');
    assert.deepEqual((await p.locator('#writingStats .num').allTextContents()).slice(0, 3), ['2', '11', '10']);
    await p.locator('#writingScope').selectOption('tab');
    const tabWords = Number(await p.locator('#writingStats .num').first().innerText());
    assert.ok(tabWords > 2);
    await p.locator('#writingScope').selectOption('all');
    assert.ok(Number(await p.locator('#writingStats .num').first().innerText()) > tabWords);
    await close();

    await tab('two').click({ button: 'right' });
    await p.locator('#contextMenu [data-a=sort]').click();
    assert.deepEqual(await p.locator('#tabsTree .tab-row').evaluateAll(rows => rows.map(row => row.dataset.id)),
      ['root', 'source', 'two', 'ten', 'archive']);
    await tab('source').click({ button: 'right' });
    await p.locator('#contextMenu [data-a=move]').click();
    assert.equal(await p.locator('#moveTabParent option').filter({ hasText: 'Nested' }).count(), 0);
    await p.locator('#moveTabParent').selectOption({ label: 'Archive' });
    await p.locator('#mOk').click();
    assert.equal(await p.locator('#tabsTree [data-id="archive"] + .tab-children > [data-id="source"]').count(), 1);

    await tab('source').click();
    await p.keyboard.press('Control+s');
    await p.reload();
    await menu('View', 'Recent tabs…');
    assert.deepEqual(await p.locator('[data-recent-index]').allTextContents(), ['Archive › Notes', 'Projects']);
    await p.locator('[data-recent-index="1"]').click();
    assert.match(await editor.innerText(), /^Hello world/);

    await menu('Tools', 'Checklist overview…');
    assert.match(await p.locator('#modal .modal-body').innerText(), /1 of 2 tasks completed/);
    await p.locator('#checklistFilter').selectOption('open');
    assert.deepEqual(await p.locator('#tabItems strong').allTextContents(), ['Ship notes']);
    await p.locator('#tabItems button').click();
    assert.equal(await p.locator('#statusTab').innerText(), 'Tab: Notes');
    await editor.locator('.checklist input').click();
    await menu('Tools', 'Checklist overview…');
    assert.match(await p.locator('#modal .modal-body').innerText(), /2 of 2 tasks completed/);
    await p.locator('#checklistFilter').selectOption('open');
    assert.equal(await p.locator('#tabItems button').count(), 0);
    await close();

    await menu('Tools', 'Link directory…');
    await p.locator('#linkDirectoryKind').selectOption('external');
    await p.locator('#linkDirectorySearch').fill('example.com');
    assert.deepEqual(await p.locator('#tabItems strong').allTextContents(), ['Reference', 'Contact']);
    await p.locator('#linkDirectoryKind').selectOption('internal');
    await p.locator('#linkDirectorySearch').fill('missing destination');
    assert.deepEqual(await p.locator('#tabItems strong').allTextContents(), ['Stale tab link']);
    await p.locator('#tabItems button').click();
    assert.equal(await p.locator('#statusTab').innerText(), 'Tab: Nested');

    await menu('File', 'New tab from template…');
    await p.locator('#tabTemplate').selectOption({ label: 'Project plan' });
    await p.locator('#templateTitle').fill('Phase 2');
    await p.locator('#templateLocation').selectOption('child');
    await p.locator('#mOk').click();
    assert.deepEqual(await editor.locator('h2').allTextContents(), ['Goal', 'Scope', 'Milestones', 'Next steps']);
    assert.match(await p.locator('#crumbs').innerText(), /Nested[\s\S]*Phase 2/);

    await editor.locator('p').last().click();
    await menu('Insert', 'Date and time…');
    await p.locator('#dateTimeFormat').selectOption({ label: 'ISO date' });
    const iso = await p.locator('#dateTimePreview').innerText();
    assert.match(iso, /^\d{4}-\d{2}-\d{2}$/);
    await p.locator('#mOk').click();
    assert.equal(await editor.locator('p').last().innerText(), iso);
    await p.keyboard.press('Control+z');
    assert.doesNotMatch(await editor.innerText(), new RegExp(iso));

    await editor.locator('p').last().click();
    await menu('Insert', 'Writing snippets…');
    await p.locator('#snippetName').fill('Sign-off');
    await p.locator('#snippetText').fill('Thanks <team>\nSee you soon');
    await p.locator('#snippetSave').click();
    await p.locator('#snippetInsert').click();
    assert.match(await editor.innerText(), /Thanks <team>\n+See you soon/);
    assert.equal(await editor.locator('team').count(), 0);
    await p.keyboard.press('Control+s');
    await p.reload();
    await editor.locator('p').last().click();
    await menu('Insert', 'Writing snippets…');
    await p.locator('#snippetChoice').selectOption({ label: 'Sign-off' });
    assert.equal(await p.locator('#snippetText').inputValue(), 'Thanks <team>\nSee you soon');
    await p.locator('#snippetName').fill('Closing note');
    await p.locator('#snippetSave').click();
    assert.equal(await p.locator('#snippetChoice option', { hasText: 'Closing note' }).count(), 1);
    await close();

    const backup = await download(p, 'Export as JSON');
    const saved = JSON.parse(backup.buffer);
    assert.deepEqual(saved.tabs.root.children, ['two', 'ten']);
    assert.deepEqual(saved.tabs.archive.children, ['source']);
    assert.equal(saved.tabs.source.parentId, 'archive');
    assert.deepEqual(saved.tabs.source.children, ['nested']);
    assert.deepEqual(saved.tabs.source.extra, { preserve: true });
    assert.equal(saved.tabs.source.history[0].content, '<p>Older draft</p>');
    assert.equal(saved.tabs.source.comments[0].text, 'Keep this');
    assert.equal(saved.writingSnippets[0].name, 'Closing note');
    assert.equal(saved.recentTabIds.length, new Set(saved.recentTabIds).size);

    const html = await download(p, 'Export all tabs as HTML');
    assert.equal(html.filename, 'Project notebook.html');
    const exported = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await exported.setContent(html.buffer.toString());
    assert.equal(await exported.locator('nav a').count(), Object.keys(saved.tabs).length);
    assert.equal(await exported.locator('script, [contenteditable]').count(), 0);
    assert.equal(await exported.locator('input[type=checkbox]:checked:disabled').count(), 2);
    const target = link => exported.evaluate(text => {
      const a = [...document.links].find(el => el.textContent.trim() === text);
      return a?.hash && document.getElementById(a.hash.slice(1))?.textContent.trim();
    }, link);
    assert.equal(await target('Project details'), 'Project details');
    assert.equal(await target('Contents entry'), 'Project details');
    assert.equal(await target('Archive marker'), 'Marker');
    assert.equal(await target('Jump to index'), 'Archive index');
    assert.match(await target('[1]'), /Read this note/);
    assert.equal(await exported.getByText('Stale tab link').getAttribute('href'), null);
    assert.equal(await exported.locator('[id]').evaluateAll(nodes => new Set(nodes.map(node => node.id)).size), await exported.locator('[id]').count());

    await p.setViewportSize({ width: 390, height: 844 });
    await p.reload();
    await p.locator('#panelReopen').click();
    await p.locator('#recentTabs').click();
    await p.locator('[data-recent-index]').filter({ hasText: 'Projects' }).click();
    assert.equal(await p.locator('#panelReopen').getAttribute('aria-expanded'), 'false');
    assert.match(await editor.innerText(), /^Hello world/);
    await p.locator('#importFile').setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: backup.buffer });
    await p.waitForFunction(() => document.querySelector('#statusTab').textContent === 'Tab: Phase 2');
    assert.match(await editor.innerText(), /Thanks <team>/);
    await p.locator('#panelReopen').click();
    const templateId = saved.tabs.nested.children[0];
    await tab(templateId).locator('.tab-dots').click();
    await p.locator('#contextMenu [data-a=move]').click();
    await p.locator('#moveTabParent').selectOption({ label: 'Top level' });
    await p.locator('#mOk').click();
    assert.equal(await p.locator('#crumbs .crumb').count(), 1);
    assert.equal(await p.locator('#crumbs .crumb').getAttribute('title'), 'Phase 2');
    assert.deepEqual(errors, []);
    console.log('Ten productivity features passed, including nested tabs, downloads, native undo, JSON preservation and mobile navigation');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
