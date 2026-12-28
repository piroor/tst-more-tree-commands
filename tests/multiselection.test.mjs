/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

// Evaluate the background module with just its browser/TST boundary mocked.
const source = readFileSync(new URL('../background/background.js', import.meta.url), 'utf8')
  .replace(/import\s*\{[^}]+\}\s*from '\/common\/common\.js';/, '');

function setup(parents, selected, active = selected[0]) {
  const parentOf = new Map(parents);
  const listeners = {};
  const calls = [];
  // Stable tab-bar order, updated after each TST subtree operation.
  let order = Array.from(parentOf.keys());

  const selectedTabs = selected.map(id => ({
    id,
    highlighted: true,
    windowId:    1,
    index:       Array.from(parentOf.keys()).indexOf(id),
  }));
  const tab = id => ({
    id,
    highlighted: selected.includes(id),
    windowId:    1,
    index:       order.indexOf(id),
  });
  function ancestorsOf(id) {
    const ancestors = [];
    while (parentOf.get(id) != null) {
      id = parentOf.get(id);
      ancestors.push(id);
    }
    return ancestors;
  }
  function moveSubtreeAfter(id, reference) {
    const subtree = order.filter(t => t === id || ancestorsOf(t).includes(id));
    if (subtree.includes(reference))
      return;
    order = order.filter(t => !subtree.includes(t));
    const at = order.indexOf(reference);
    order.splice(at + 1, 0, ...subtree);
  }
  function lastDescendantOrSelf(id) {
    return order.filter(t => t === id || ancestorsOf(t).includes(id)).at(-1);
  }
  async function callTSTAPI(message) {
    if (message.type === 'register-self')
      return;
    if (message.type === 'get-tree')
      return Array.from(message.tabs, id => ({ id, ancestorTabIds: ancestorsOf(id) }));
    calls.push(JSON.parse(JSON.stringify(message)));
    for (const id of message.tabs || [message.tab]) {
      const parent = parentOf.get(id);
      if (message.type === 'indent') {
        const preceding = order.slice(0, order.indexOf(id)).filter(t => parentOf.get(t) === parent).at(-1);
        if (preceding == null)
          continue;
        const last = lastDescendantOrSelf(preceding);
        parentOf.set(id, preceding);
        moveSubtreeAfter(id, last);
      }
      else if (message.type === 'outdent' && parent != null) {
        const last = lastDescendantOrSelf(parent);
        parentOf.set(id, parentOf.get(parent));
        if (last !== id)
          moveSubtreeAfter(id, last);
      }
    }
  }
  vm.runInNewContext(source, {
    console,
    configs: {},
    TST_ID:  'tst',
    WS_ID:   'ws',
    callTSTAPI,
    browser: {
      runtime: { onMessageExternal: { addListener() {} } },
      i18n:    { getMessage: id => id },
      menus:   {
        create() {},
        onShown:   { addListener() {} },
        onClicked: { addListener: callback => { listeners.menu = callback; } },
      },
      commands: {
        onCommand: { addListener: callback => { listeners.command = callback; } },
      },
      tabs: {
        query: async filter => filter.active ? (active == null ? [] : [tab(active)]) : selectedTabs,
      },
    },
  });
  return {
    calls,
    parentOf,
    getOrder: () => order.slice(),
    menu:     (command, id = active) => listeners.menu({ menuItemId: command }, tab(id)),
    command:  command => listeners.command(command),
  };
}

test('context menu indents all selected siblings in tab order', async () => {
  const ui = setup([[1, null], [2, null], [3, null], [4, null]], [2, 3, 4]);
  await ui.menu('indent');
  assert.deepEqual(Array.from(ui.parentOf.values()), [null, 1, 1, 1]);
  assert.deepEqual(ui.getOrder(), [1, 2, 3, 4]);
  assert.deepEqual(ui.calls.map(call => call.tab), [2, 3, 4]);
});

test('keyboard outdent keeps the sibling order and moves all selected tabs', async () => {
  const ui = setup([[1, null], [2, 1], [3, 1], [4, 1], [5, null]], [2, 3, 4]);
  await ui.command('outdent');
  assert.deepEqual(Array.from(ui.parentOf.values()), [null, null, null, null, null]);
  assert.deepEqual(ui.getOrder(), [1, 2, 3, 4, 5]);
  assert.deepEqual(ui.calls.map(call => call.tab), [4, 3, 2]);
});

test('selected descendants follow their selected parent once', async () => {
  const ui = setup([[1, null], [2, null], [3, 2], [4, null]], [2, 3, 4]);
  await ui.menu('topLevel_indent');
  assert.deepEqual(Array.from(ui.parentOf.values()), [null, 1, 2, 1]);
  assert.deepEqual(ui.getOrder(), [1, 2, 3, 4]);
});

test('keyboard outdent does not detach a selected child from its selected parent', async () => {
  const ui = setup([[1, null], [2, 1], [3, 2], [4, 1]], [2, 3, 4]);
  await ui.command('outdent');
  assert.deepEqual(Array.from(ui.parentOf.values()), [null, null, 2, null]);
  assert.deepEqual(ui.getOrder(), [1, 2, 3, 4]);
});

test('selection order cannot reverse the tab-bar order', async () => {
  const ui = setup([[1, null], [2, null], [3, null], [4, null]], [4, 2, 3]);
  await ui.command('indent');
  assert.deepEqual(Array.from(ui.parentOf.values()), [null, 1, 1, 1]);
  assert.deepEqual(ui.getOrder(), [1, 2, 3, 4]);
});

test('unselected context tab retains single-tab behavior', async () => {
  const ui = setup([[1, null], [2, null], [3, null]], [2]);
  await ui.menu('indent', 3);
  assert.deepEqual(Array.from(ui.parentOf.values()), [null, null, 2]);
});

test('an empty keyboard selection does not send a tree operation', async () => {
  const ui = setup([[1, null]], []);
  await ui.command('outdent');
  assert.deepEqual(ui.calls, []);
});
