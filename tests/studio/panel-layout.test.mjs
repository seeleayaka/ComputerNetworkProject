import assert from 'node:assert/strict';
import test from 'node:test';
import { panelLayout } from '../../studio/src/panel-layout.js';

test('窄窗口为画布保留空间，恢复宽屏后仍采用偏好宽度', () => {
  const preferred = Object.freeze({ left: 400, right: 550 });
  for (const viewport of [761, 820, 1024, 1280, 1920]) {
    const { left, right } = panelLayout(viewport, true, true, 50, preferred);
    for (const pane of [left, right]) assert.ok(pane.min <= pane.width && pane.width <= pane.max);
    const room = viewport - 50;
    assert.ok(room - left.width - right.width >= Math.min(420, Math.round(room * .36)));
  }
  const wide = panelLayout(1920, true, true, 50, preferred);
  assert.equal(wide.left.width, preferred.left);
  assert.equal(wide.right.width, preferred.right);
});

test('收起任意一栏会释放空间，拖动范围受另一栏实际宽度约束', () => {
  const preferred = { left: 350, right: 500 };
  const both = panelLayout(1024, true, true, 50, preferred);
  const one = panelLayout(1024, false, true, 0, preferred);
  assert.equal(one.left, false);
  assert.ok(one.right.width > both.right.width);
  assert.equal(one.right.width, 500);
  assert.ok(panelLayout(1024, true, false, 50, preferred).left.max > both.left.max);
  const small = panelLayout(1440, true, true, 50, { left: -1, right: 0 });
  const defaults = panelLayout(1440, true, true, 50, {});
  assert.ok(small.left.width < defaults.left.width);
  assert.ok(small.right.width < defaults.right.width);
});
