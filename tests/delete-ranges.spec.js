import { expect, test } from '@playwright/test';

const paragraphId = '00112211';
const fieldValue = 'Approved';
const original = 'Audit status: Approved remains on file.';

async function openSample(page, baseURL, enabled) {
  await page.goto(new URL('?sample=small', baseURL).href);
  await expect(page.locator('#guard-enabled')).toBeEnabled();
  if (!enabled) await page.locator('#guard-enabled').uncheck();
}

async function placeCaret(page, offset) {
  const result = await page.evaluate(async ({ paragraphId, offset }) => {
    window.demoEditor.focus();
    const point = { kind: 'text', blockId: paragraphId, offset };
    return window.demoSuperdoc.ui.selection.applyAndWait({ kind: 'selection', start: point, end: point });
  }, { paragraphId, offset });
  expect(result.ok).toBe(true);
  await expect.poll(() => page.evaluate(() => {
    const point = window.demoSuperdoc.ui.selection.current()?.selectionTarget?.start;
    return point?.kind === 'text' ? [point.blockId, point.offset] : null;
  })).toEqual([paragraphId, offset]);
}

async function values(page) {
  return page.evaluate(async paragraphId => {
    const { doc } = window.demoEditor;
    const [control, block] = await Promise.all([
      doc.contentControls.get({ target: { kind: 'inline', nodeType: 'sdt', nodeId: '6101' } }),
      doc.getNode({ kind: 'block', nodeType: 'paragraph', nodeId: paragraphId }),
    ]);
    return {
      field: control?.text,
      paragraph: block.node.paragraph.inlines.map(inline => inline.run?.text ?? '').join(''),
    };
  }, paragraphId);
}

const start = original.indexOf(fieldValue);
const end = start + fieldValue.length;
const scenarios = [
  { title: 'Backspace after the trailing space', key: 'Backspace', offset: end + 1 },
  { title: 'Backspace at the field end', key: 'Backspace', offset: end },
  { title: 'Backspace inside the field', key: 'Backspace', offset: end - 1 },
  { title: 'Delete before the leading space', key: 'Delete', offset: start - 1 },
  { title: 'Delete at the field start', key: 'Delete', offset: start },
  { title: 'Delete inside the field', key: 'Delete', offset: start + 1 },
  { title: 'Command–Backspace across the trailing space', key: 'Meta+Backspace', offset: end + 1, mac: true },
  { title: 'Command–Backspace in preceding punctuation', key: 'Meta+Backspace', offset: start - 1, mac: true },
  { title: 'Option–Backspace across the trailing space', key: 'Alt+Backspace', offset: end + 1, mac: true },
  { title: 'Option–Backspace after the following word', key: 'Alt+Backspace', offset: original.indexOf(' on file'), mac: true },
  { title: 'Option–Delete across the leading space', key: 'Alt+Delete', offset: start - 1, mac: true },
  { title: 'Option–Delete inside preceding punctuation', key: 'Alt+Delete', offset: start - 2, mac: true },
];

for (const scenario of scenarios) {
  test(scenario.title + ' matches SuperDoc', async ({ page, context, baseURL }) => {
    await openSample(page, baseURL, true);
    test.skip(scenario.mac && !(await page.evaluate(() => navigator.platform.startsWith('Mac'))), 'This shortcut is for the Mac editor.');

    const reference = await context.newPage();
    try {
      await openSample(reference, baseURL, false);
      await placeCaret(reference, scenario.offset);
      await reference.keyboard.press(scenario.key);
      // The public selection read waits for the key the browser just submitted.
      await reference.evaluate(() => window.demoEditor.doc.selection.current());
      const nativeResult = await values(reference);

      await page.bringToFront();
      await placeCaret(page, scenario.offset);
      await page.keyboard.press(scenario.key);
      const status = page.locator('#status');
      await page.evaluate(() => window.demoEditor.doc.selection.current());
      const guardedResult = await values(page);
      test.info().annotations.push({
        type: 'observed deletion',
        description: JSON.stringify({ nativeResult, guardedResult, guard: await status.textContent() }),
      });

      if (nativeResult.paragraph === original) {
        expect(guardedResult).toEqual(nativeResult);
      } else if (nativeResult.field === fieldValue) {
        test.fail(scenario.key === 'Alt+Delete' && scenario.offset === start - 1,
          'The guard currently blocks a safe forward delete of the space before the field.');
        await expect(status).toHaveText('Allowed · This edit leaves linked values intact.');
        await expect.poll(() => values(page)).toEqual(nativeResult);
      } else {
        await expect(status).toHaveText('Blocked · This edit would change “Approved”.');
        await expect.poll(() => values(page)).toEqual({ field: fieldValue, paragraph: original });
      }
    } finally {
      await reference.close();
    }
  });
}
