import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

async function refreshHarness() {
  const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = source.indexOf('const PAGE_REFRESH_MS');
  const end = source.lastIndexOf('\nroute();');
  let now = 1000;
  let timer;
  let requests = 0;
  let renders = 0;
  let fail = false;
  let pending;
  let scroll;
  const events = {};
  const oldNode = {};
  const app = {
    childNodes: [oldNode],
    contains: () => false,
    querySelector: () => null,
    querySelectorAll: () => [],
    replaceChildren: (...nodes) => { app.childNodes = nodes; }
  };
  const document = {
    hidden: false,
    title: 'Explorer',
    activeElement: null,
    addEventListener: (name, callback) => { events[name] = callback; }
  };
  const context = vm.createContext({
    app, document, Event, Map,
    Date: { now: () => now },
    pageApiPaths: new Set(['/api/status']),
    refreshResponses: null,
    pageGeneration: 1,
    location: { href: 'https://explorer.42-coin.org/?page=2', reload: () => assert.fail('Must not reload the document') },
    window: { scrollX: 0, scrollY: 625, scrollTo: (x, y) => { scroll = [x, y]; } },
    setInterval: (callback, delay) => { timer = { callback, delay }; },
    requestPageData: async () => {
      requests++;
      if (pending) await pending;
      if (fail) throw new Error('Temporary outage');
      return { blocks: 123 };
    },
    route: async background => {
      assert.equal(background, true);
      assert.equal(vm.runInContext('refreshResponses.get("/api/status").blocks', context), 123);
      renders++;
      app.childNodes = [{}];
    }
  });
  vm.runInContext(source.slice(start, end), context);
  return {
    timer, document, app, oldNode, events,
    requests: () => requests,
    renders: () => renders,
    scroll: () => scroll,
    advance: amount => { now += amount; },
    fail: () => { fail = true; },
    wait: promise => { pending = promise; }
  };
}

test('keeps existing content visible while fetching, then refreshes without document navigation', async () => {
  const h = await refreshHarness();
  h.timer.callback();
  assert.equal(h.requests(), 0);
  let resolve;
  h.wait(new Promise(done => { resolve = done; }));
  h.advance(120000);
  const update = h.timer.callback();
  assert.equal(h.requests(), 1);
  assert.equal(h.renders(), 0);
  assert.equal(h.app.childNodes[0], h.oldNode);
  resolve();
  await update;
  assert.equal(h.renders(), 1);
  assert.deepEqual(h.scroll(), [0, 625]);
});

test('failed data requests retain the previous view', async () => {
  const h = await refreshHarness();
  h.advance(120000);
  h.fail();
  await h.timer.callback();
  assert.equal(h.renders(), 0);
  assert.equal(h.app.childNodes[0], h.oldNode);
});

test('hidden tabs and focused page controls defer updates', async () => {
  const h = await refreshHarness();
  h.advance(120000);
  h.document.hidden = true;
  await h.timer.callback();
  assert.equal(h.requests(), 0);
  h.document.hidden = false;
  h.app.contains = () => true;
  await h.timer.callback();
  assert.equal(h.requests(), 0);
  h.app.contains = () => false;
  await h.events.visibilitychange();
  assert.equal(h.requests(), 1);
});

test('overlapping timer ticks share a single update', async () => {
  const h = await refreshHarness();
  let resolve;
  h.wait(new Promise(done => { resolve = done; }));
  h.advance(120000);
  const first = h.timer.callback();
  await h.timer.callback();
  assert.equal(h.requests(), 1);
  resolve();
  await first;
  assert.equal(h.renders(), 1);
});
