import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const require = createRequire(import.meta.url);
const date = "2026-11-27";

function createSourceLoader(hooks = {}) {
  const loaded = new Map();
  function load(file) {
    if (loaded.has(file)) return loaded.get(file);
    const source = readFileSync(new URL("../" + file, import.meta.url), "utf8");
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
      },
    });
    const sourceModule = { exports: {} };
    const importModule = (name) => {
      if (name === "server-only") return {};
      if (name === "next/cache") return { unstable_cache: (callback) => callback };
      if (name === "react" && file.endsWith("use-sportscore-overview.ts")) return hooks;
      if (name === "@/lib/sportscore-request") return load("src/lib/sportscore-request.ts");
      if (name.startsWith("@/")) return load("src/" + name.slice(2) + ".ts");
      return require(name);
    };
    new Function("require", "module", "exports", outputText)(importModule, sourceModule, sourceModule.exports);
    loaded.set(file, sourceModule.exports);
    return sourceModule.exports;
  }
  return load;
}

// This harness models effects and state without a browser or provider connection.
function createHookHarness(t) {
  let now = Date.UTC(2026, 10, 27, 10);
  let index = 0;
  let timerId = 0;
  let pendingEffects = [];
  const slots = [];
  const timers = new Map();
  const requests = [];

  t.mock.method(Date, "now", () => now);
  const originalWindow = globalThis.window;
  globalThis.window = {
    setTimeout(callback, delay) {
      timers.set(++timerId, { callback, at: now + delay });
      return timerId;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
  };
  t.after(() => {
    for (const slot of slots) slot?.cleanup?.();
    assert.equal(timers.size, 0);
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  });
  t.mock.method(globalThis, "fetch", (url, { signal }) => new Promise((resolve) => {
    requests.push({ url, signal, resolve });
  }));

  const load = createSourceLoader({
    useRef(value) {
      return slots[index++] ??= { current: value };
    },
    useState(value) {
      const slot = slots[index++] ??= { value };
      return [slot.value, (next) => { slot.value = typeof next === "function" ? next(slot.value) : next; }];
    },
    useEffect(effect, deps) {
      const slot = slots[index++] ??= {};
      if (!slot.deps || deps.some((value, i) => !Object.is(value, slot.deps[i]))) {
        pendingEffects.push(() => {
          slot.cleanup?.();
          slot.deps = deps;
          slot.cleanup = effect();
        });
      }
    },
  });
  const { useSportScoreOverview: runOverview } = load("src/components/use-sportscore-overview.ts");
  const { SportScoreFeedNotice } = load("src/components/sportscore-feed-notice.tsx");
  return {
    requests,
    snapshot(retryAt = null) {
      return { date, matches: [{ status: "live" }], feed: { state: "available", fetchedAt: now, retryAt } };
    },
    render(sport, initial, selectedDate = date, competition = null) {
      index = 0;
      const result = runOverview(sport, initial, selectedDate, competition);
      const effects = pendingEffects;
      pendingEffects = [];
      for (const effect of effects) effect();
      return result;
    },
    markup(state) {
      return renderToStaticMarkup(createElement(SportScoreFeedNotice, {
        ...state, fetchedAt: state.overview.feed.fetchedAt,
      }));
    },
    advance(ms) {
      now += ms;
      for (const [id, timer] of timers) {
        if (timer.at <= now) {
          timers.delete(id);
          timer.callback();
        }
      }
    },
  };
}

const settle = () => new Promise(setImmediate);

test("open Football turns stale at 120 seconds and exposes manual refresh", async (t) => {
  const h = createHookHarness(t);
  const initial = h.snapshot();
  assert.equal(h.render("football", initial).stale, false);
  h.advance(119_999);
  assert.equal(h.render("football", initial).stale, false);
  h.advance(1);
  const stale = h.render("football", initial);
  assert.equal(stale.stale, true);
  assert.equal(h.requests.length, 0);
  assert.match(h.markup(stale), /Showing stale SportScore data/);
  assert.doesNotMatch(h.markup(stale), /disabled=""/);
  stale.retry();
  h.render("football", initial);
  assert.equal(h.requests.length, 1);
  h.requests[0].resolve(Response.json(h.snapshot()));
  await settle();
  assert.equal(h.render("football", initial).stale, false);
});

test("fresh Cricket shows cooldown, keeps Retry visible after expiry and resumes polling after manual recovery", async (t) => {
  const h = createHookHarness(t);
  const initial = h.snapshot(Date.now() + 30_000);
  const paused = h.render("cricket", initial);
  assert.equal(paused.stale, false);
  assert.match(h.markup(paused), /Retry available at .*Dhaka/);
  assert.match(h.markup(paused), /disabled=""/);
  h.advance(30_000);
  const ready = h.render("cricket", initial);
  assert.equal(h.requests.length, 0);
  assert.match(h.markup(ready), /You can retry now/);
  assert.doesNotMatch(h.markup(ready), /disabled=""/);
  ready.retry();
  h.render("cricket", initial);
  h.requests[0].resolve(Response.json(h.snapshot()));
  await settle();
  assert.equal(h.markup(h.render("cricket", initial)), "");
  h.advance(60_000);
  assert.equal(h.requests.length, 2);
});

test("selection changes hide old data and obsolete responses cannot replace the latest selection", async (t) => {
  const h = createHookHarness(t);
  const initial = h.snapshot();
  h.render("football", initial);
  assert.equal(h.requests.length, 0);
  const nextDate = "2026-11-28";
  assert.deepEqual(h.render("football", initial, nextDate).overview.matches, []);
  h.render("football", initial, nextDate, "league-b");
  assert.equal(h.requests[0].signal.aborted, true);
  h.requests[1].resolve(Response.json({ ...h.snapshot(), date: nextDate, matches: [{ status: "finished" }] }));
  await settle();
  h.requests[0].resolve(Response.json({ ...h.snapshot(), date: nextDate }));
  await settle();
  const current = h.render("football", initial, nextDate, "league-b");
  assert.equal(current.overview.matches[0].status, "finished");
  current.retry();
  h.render("football", initial, nextDate, "league-b");
  h.requests[2].resolve(new Response(null, { status: 502 }));
  await settle();
  assert.equal(h.render("football", initial, nextDate, "league-b").stale, true);
  assert.deepEqual(h.render("football", initial, nextDate, "league-c").overview.matches, []);
});

for (const sport of ["football", "cricket"]) {
  test(sport + " separates zero supported competitions from a verified empty fixture list", async (t) => {
    const load = createSourceLoader();
    const preferred = load("src/lib/" + sport + "/preferred-competitions.ts");
    const nameByQuery = new Map(Object.values(preferred).flat().map((item) => [item.searchQuery, item.label]));
    let hasCoverage = false;
    let fixtureRequests = 0;
    t.mock.method(globalThis, "fetch", async (url) => {
      const endpoint = new URL(url);
      if (endpoint.pathname.includes("/search/")) {
        const name = nameByQuery.get(endpoint.searchParams.get("q"));
        return Response.json({ competitions: hasCoverage ? [{ name, slug: "mock-league" }] : [] });
      }
      fixtureRequests += 1;
      return Response.json({ matches: [] });
    });
    const adapter = load("src/lib/" + sport + "/sportscore.ts");
    const loadOverview = adapter[sport === "football" ? "getFootballOverview" : "getCricketOverview"];
    const limited = await loadOverview(date);
    assert.equal(limited.feed.state, "partial");
    assert.equal(limited.feed.fetchedAt, null);
    assert.equal(limited.diagnostics.completeness, "partial");
    assert.equal(fixtureRequests, 0);
    assert.deepEqual(limited.matches, []);

    hasCoverage = true;
    const competition = Object.values(preferred)[0][0].key;
    const empty = await loadOverview(date, competition);
    assert.equal(empty.feed.state, "available");
    assert.ok(empty.feed.fetchedAt > 0);
    assert.ok(fixtureRequests > 0);
    assert.deepEqual(empty.matches, []);
  });
}
