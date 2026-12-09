import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const field = (page, id = '6101') => page.locator('.superdoc-text-run[data-sdt-tag="protected-' + id + '"]');
const status = page => page.locator('#status');

async function peers(browser, baseURL, sample = 'small') {
  const room = randomUUID();
  const contexts = [];
  try {
    const pages = [];
    for (const [user, mode] of [['A', 'create'], ['B', 'join']]) {
      const context = await browser.newContext();
      contexts.push(context);
      const page = await context.newPage();
      const url = new URL(baseURL);
      url.search = new URLSearchParams({ room, user, mode, ...(sample === 'small' ? { sample } : {}) });
      await page.goto(url.href);
      for (let attempt = 0; mode === 'join' && attempt < 2; attempt += 1) {
        await expect(page.locator('#room-status')).toHaveText(/Connected|Could not connect/, { timeout: 15_000 });
        if ((await page.locator('#room-status').textContent()).startsWith('Connected')) break;
        await page.reload();
      }
      await expect(page.locator('#room-status')).toHaveText('Connected as Editor ' + user, { timeout: 25_000 });
      await expect(page.locator('#guard-enabled')).toBeEnabled();
      pages.push(page);
    }
    return { pages, close: () => Promise.all(contexts.map(context => context.close())) };
  } catch (error) {
    await Promise.all(contexts.map(context => context.close()));
    throw error;
  }
}

async function select(page, blockId, offset) {
  const result = await page.evaluate(async ({ blockId, offset }) => {
    window.demoEditor.focus();
    const point = { kind: 'text', blockId, offset };
    const selection = window.demoSuperdoc.ui.selection;
    return selection.applyAndWait({ kind: 'selection', start: point, end: point });
  }, { blockId, offset });
  expect(result.ok).toBe(true);
  await expect.poll(() => page.evaluate(() => {
    const point = window.demoSuperdoc.ui.selection.current()?.selectionTarget?.start;
    return point?.kind === 'text' ? [point.blockId, point.offset] : null;
  })).toEqual([blockId, offset]);
}

async function paragraphText(page, blockId) {
  return page.evaluate(async nodeId => {
    const { node } = await window.demoEditor.doc.getNode({ kind: 'block', nodeType: 'paragraph', nodeId });
    return node.paragraph.inlines.map(inline => inline.run?.text ?? '').join('');
  }, blockId);
}

async function delaySelectionRead(page) {
  await page.evaluate(() => {
    const api = window.demoEditor.doc.selection;
    const read = api.current;
    const gate = new Promise(resolve => { window.releaseSelectionRead = resolve; });
    api.current = async (...args) => {
      await gate;
      return read(...args);
    };
  });
}

test('both peers can type in ordinary text and both guards reject typing into a field', async ({ browser, baseURL }) => {
  const { pages: [a, b], close } = await peers(browser, baseURL);
  try {
    for (const [page, protectedField, label, key] of [[a, '6101', 'Approved', 'x'], [b, '6102', 'John Doe', 'y']]) {
      await field(page, protectedField).click();
      await expect(page.locator('#editor')).not.toHaveAttribute('aria-busy', 'true');
      await page.keyboard.press(key);
      await expect(status(page)).toHaveText('Blocked · This edit would change “' + label + '”.');
    }
    for (const page of [a, b]) {
      await expect(field(page)).toHaveText('Approved');
      await expect(field(page, '6102')).toHaveText('John Doe');
    }

    await select(a, '00112233', 0);
    await a.keyboard.press('a');
    for (const page of [a, b]) {
      await expect.poll(() => paragraphText(page, '00112233')).toBe('aThis ordinary paragraph is fully editable.');
    }

    await select(b, '00112233', 1);
    await b.keyboard.press('b');
    for (const page of [a, b]) {
      await expect.poll(() => paragraphText(page, '00112233')).toBe('abThis ordinary paragraph is fully editable.');
    }
  } finally {
    await close();
  }
});

test('overlapping typing in separate paragraphs produces the expected text on both peers', async ({ browser, baseURL }) => {
  const { pages: [a, b], close } = await peers(browser, baseURL);
  try {
    await Promise.all([select(a, '00112211', 0), select(b, '00112233', 0)]);
    await Promise.all([a.keyboard.type('alpha ', { delay: 75 }), b.keyboard.type('bravo ', { delay: 75 })]);

    for (const page of [a, b]) {
      await expect.poll(() => paragraphText(page, '00112211')).toBe('alpha Audit status: Approved remains on file.');
      await expect.poll(() => paragraphText(page, '00112233')).toBe('bravo This ordinary paragraph is fully editable.');
      await expect(field(page)).toHaveText('Approved');
    }

    // A's ordinary typing moved Approved's offsets on B.
    await select(b, '00112211', 22);
    await b.keyboard.press('x');
    await expect(status(b)).toHaveText('Blocked · This edit would change “Approved”.');
    for (const page of [a, b]) await expect(field(page)).toHaveText('Approved');
  } finally {
    await close();
  }
});

test('a remote edit refreshes only the affected paragraph and keeps other text editable', async ({ browser, baseURL }) => {
  const { pages: [a, b], close } = await peers(browser, baseURL);
  try {
    await b.evaluate(() => {
      const api = window.demoEditor.doc.contentControls;
      const list = api.list;
      const listInRange = api.listInRange;
      const reads = { full: 0, scoped: [] };
      const gate = new Promise(resolve => { reads.release = resolve; });
      api.list = (...args) => {
        reads.full += 1;
        return list(...args);
      };
      api.listInRange = async input => {
        reads.scoped.push([input.startBlockId, input.endBlockId]);
        if (input.startBlockId === '00112211') await gate;
        return listInRange(input);
      };
      window.fieldCacheReads = reads;
    });

    await select(a, '00112211', 0);
    await a.keyboard.press('x');
    await expect.poll(() => b.evaluate(() => window.fieldCacheReads.scoped))
      .toEqual([['00112211', '00112211']]);

    await select(b, '00112233', 0);
    await b.keyboard.press('y');
    await expect(status(b)).toHaveText('Allowed · This edit leaves linked values intact.');
    await expect.poll(() => paragraphText(a, '00112233')).toBe('yThis ordinary paragraph is fully editable.');
    await expect.poll(() => b.evaluate(() => window.fieldCacheReads.scoped))
      .toContainEqual(['00112233', '00112233']);

    await select(b, '00112211', 18);
    await b.keyboard.press('z');
    await expect(status(b)).toHaveText('Linked field positions are refreshing. Try the edit again.');
    await b.evaluate(() => {
      window.fieldCacheReads.release();
    });
    await expect.poll(async () => {
      await b.keyboard.press('z');
      return status(b).textContent();
    }).toBe('Blocked · This edit would change “Approved”.');
    await expect.poll(() => b.evaluate(() => window.fieldCacheReads.full)).toBe(0);
    for (const page of [a, b]) await expect(field(page)).toHaveText('Approved');
  } finally {
    await close();
  }
});

test('the large report preserves protected results during two-peer typing', async ({ browser, baseURL }) => {
  test.setTimeout(100_000);
  const { pages: [a, b], close } = await peers(browser, baseURL, 'large');
  try {
    for (const page of [a, b]) {
      const counts = await page.evaluate(async () => {
        const result = await window.demoEditor.doc.contentControls.list({ limit: 1000 });
        return { total: result.total, locked: result.items.filter(item => item.lockMode === 'sdtLocked').length };
      });
      expect(counts).toEqual({ total: 384, locked: 384 });
    }

    await Promise.all([select(a, '00123001', 0), select(b, '00123002', 0)]);
    await Promise.all([a.keyboard.type('Alex: ', { delay: 100 }), b.keyboard.type('Sam: ', { delay: 100 })]);
    for (const page of [a, b]) {
      await expect.poll(() => paragraphText(page, '00123001')).toBe('Alex: Opening notes. Add a summary here.');
      await expect.poll(() => paragraphText(page, '00123002')).toBe('Sam: Closing notes. Add a follow-up here.');
    }

    for (const [page, tag, label] of [[a, 'ACC-001', 'Approved'], [b, 'ACC-002', 'Pending']]) {
      const target = await page.evaluate(async tag => {
        const { items } = await window.demoEditor.doc.contentControls.list({ limit: 1000 });
        return items.find(item => item.properties.tag === 'protected-' + tag).selectionTarget;
      }, tag);
      await select(page, target.start.blockId, target.start.offset + 2);
      await page.keyboard.press('x');
      await expect(status(page)).toHaveText('Blocked · This edit would change “' + tag + '”.');
      await expect(field(page, tag)).toHaveText(label);
    }
    for (const page of [a, b]) {
      const values = await page.evaluate(async () => {
        const { items } = await window.demoEditor.doc.contentControls.list({ limit: 1000 });
        return Object.fromEntries(items
          .filter(item => ['protected-ACC-001', 'protected-ACC-002'].includes(item.properties.tag))
          .map(item => [item.properties.tag, item.text]));
      });
      expect(values).toEqual({ 'protected-ACC-001': 'Approved', 'protected-ACC-002': 'Pending' });
    }
  } finally {
    await close();
  }
});

test('a key pressed before a click settles cannot change a protected result', async ({ browser, baseURL }) => {
  const { pages: [a, b], close } = await peers(browser, baseURL, 'large');
  try {
    await select(a, '00123001', 5);
    await delaySelectionRead(a);
    await field(a, 'ACC-001').click();
    await expect(a.locator('#editor')).toHaveAttribute('aria-busy', 'true');
    await a.keyboard.press('x');
    await expect(status(a)).toHaveText('The caret is moving. Try the edit again.');

    await a.evaluate(() => window.releaseSelectionRead());
    await expect(a.locator('#editor')).not.toHaveAttribute('aria-busy', 'true');
    await a.keyboard.press('x');
    await expect(status(a)).toHaveText('Blocked · This edit would change “ACC-001”.');
    for (const page of [a, b]) {
      await expect(field(page, 'ACC-001')).toHaveText('Approved');
      await expect.poll(() => paragraphText(page, '00123001')).toBe('Opening notes. Add a summary here.');
    }

    await select(a, '00123001', 0);
    await a.keyboard.press('x');
    for (const page of [a, b]) {
      await expect.poll(() => paragraphText(page, '00123001')).toBe('xOpening notes. Add a summary here.');
    }
  } finally {
    await close();
  }
});

test('immediate Backspace and typing cannot edit a keyboard-selected field', async ({ browser, baseURL }) => {
  const { pages: [a, b], close } = await peers(browser, baseURL, 'large');
  try {
    const control = await a.evaluate(() => window.demoEditor.doc.contentControls.get({
      target: { kind: 'inline', nodeType: 'sdt', nodeId: '12001' },
    }));
    const { blockId, offset } = control.selectionTarget.start;
    await select(a, blockId, offset);
    await delaySelectionRead(a);
    for (let i = 0; i < control.text.length; i += 1) await a.keyboard.press('Shift+ArrowRight');
    await a.keyboard.press('Backspace');
    await expect(status(a)).toHaveText('The keyboard selection is updating. Try the edit again.');
    await a.keyboard.press('x');
    await expect(status(a)).toHaveText('The keyboard selection is updating. Try the edit again.');

    await a.evaluate(() => window.releaseSelectionRead());
    await expect(a.locator('#editor')).not.toHaveAttribute('aria-busy', 'true');
    await expect.poll(() => a.evaluate(() => window.demoSuperdoc.ui.selection.current()?.selectionTarget?.end?.offset))
      .toBe(control.selectionTarget.end.offset);
    for (const key of ['Backspace', 'x']) {
      await a.keyboard.press(key);
      await expect(status(a)).toHaveText('Blocked · This edit would change “ACC-001”.');
    }
    for (const page of [a, b]) {
      expect(await paragraphText(page, blockId)).toBe('Result: Approved');
      expect(await page.evaluate(async target => (await window.demoEditor.doc.contentControls.get({ target })).text, control.target)).toBe('Approved');
    }
  } finally {
    await close();
  }
});

test('typing at the end of a protected value continues outside it', async ({ browser, baseURL }) => {
  const { pages: [a, b], close } = await peers(browser, baseURL, 'large');
  try {
    const control = await a.evaluate(async () => {
      const { items } = await window.demoEditor.doc.contentControls.list({ limit: 1000 });
      return items.find(item => item.properties.tag === 'protected-ACC-001');
    });
    const { blockId, offset } = control.selectionTarget.end;
    await select(a, blockId, offset - 1);
    await a.keyboard.press('ArrowRight');
    await expect.poll(() => a.evaluate(() => window.demoSuperdoc.ui.selection.current()?.selectionTarget?.start?.offset))
      .toBe(offset);
    await a.keyboard.type(',ok');

    for (const page of [a, b]) {
      await expect.poll(() => paragraphText(page, blockId)).toBe('Result: Approved,ok');
      expect(await page.evaluate(async target => (await window.demoEditor.doc.contentControls.get({ target })).text, control.target)).toBe('Approved');
    }
    await expect.poll(() => a.evaluate(() => window.demoSuperdoc.ui.selection.current()?.selectionTarget?.start?.offset))
      .toBe(offset + 3);
    await a.keyboard.press('!');
    for (const page of [a, b]) {
      await expect.poll(() => paragraphText(page, blockId)).toBe('Result: Approved,ok!');
    }
  } finally {
    await close();
  }
});

test('typing at the front of a protected value keeps inserting before it', async ({ browser, baseURL }) => {
  const { pages: [a, b], close } = await peers(browser, baseURL, 'large');
  try {
    const control = await a.evaluate(async () => {
      const { items } = await window.demoEditor.doc.contentControls.list({ limit: 1000 });
      return items.find(item => item.properties.tag === 'protected-ACC-001');
    });
    const { blockId, offset } = control.selectionTarget.start;
    await select(a, blockId, offset + 1);
    await a.keyboard.press('ArrowLeft');
    await expect.poll(() => a.evaluate(() => window.demoSuperdoc.ui.selection.current()?.selectionTarget?.start?.offset))
      .toBe(offset);
    await a.keyboard.type('ok ');
    for (const page of [a, b]) {
      await expect.poll(() => paragraphText(page, blockId)).toBe('Result: ok Approved');
    }
    await expect(status(a)).toHaveText('Allowed · Text inserted before the linked field.');
    await expect.poll(() => a.evaluate(() => window.demoSuperdoc.ui.selection.current()?.selectionTarget?.start?.offset))
      .toBe(offset + 3);
    await a.keyboard.type('then ');
    for (const page of [a, b]) {
      await expect.poll(() => paragraphText(page, blockId)).toBe('Result: ok then Approved');
      expect(await page.evaluate(async target => (await window.demoEditor.doc.contentControls.get({ target })).text, control.target)).toBe('Approved');
    }
  } finally {
    await close();
  }
});
