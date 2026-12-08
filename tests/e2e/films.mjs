/**
 * E2E: films browse journey — Films page → shelves → search → detail link.
 *
 * Deterministic part: archive.org is stubbed with page.route() fixtures
 * (advancedsearch, metadata, thumbnails), so assertions never depend on live
 * network timing. Covers the honest empty and error states produced by the
 * adapter (lib/films.js), URL state (?q=, ?page=) and pagination.
 *
 * Run: node tests/e2e/films.mjs   (dev server on :3000, or BASE_URL=…)
 * Also invoked by tests/e2e/journeys.mjs (same `npm run e2e` command).
 */

import { pathToFileURL } from "node:url";

/* —— Fixtures ———————————————————————————————————————————————————————— */

const SHELF_DOCS = [
  { identifier: "shelf-film-one", title: "Night of the Living Dead", director: "George A. Romero", year: "1968", date: "1968", mediatype: "movies", collection: ["feature_films"], downloads: 1200 },
  { identifier: "shelf-film-two", title: "Detour", director: "Edgar G. Ulmer", year: "1945", date: "1945", mediatype: "movies", collection: ["film_noir"], downloads: 900 },
];

const SEARCH_DOCS = [
  { identifier: "nosferatu-fixture", title: "Nosferatu", director: "F. W. Murnau", year: "1922", date: "1922", mediatype: "movies", collection: ["feature_films"], downloads: 5000 },
  // Sparse doc: no director, no year — the UI must not invent them.
  { identifier: "sparse-film-fixture", title: "An Anonymous Reel", mediatype: "movies", collection: ["moviesandfilms"] },
];

const METADATA = {
  "nosferatu-fixture": {
    metadata: { identifier: "nosferatu-fixture", mediatype: "movies", title: "Nosferatu", director: "F. W. Murnau", year: "1922", description: "<p>A silent vampire film.</p>", collection: ["feature_films"] },
    files: [{ name: "nosferatu.mp4", format: "h.264", size: "1048576" }],
  },
};

const isShelfQuery = (q) => /collection:\(feature_films OR film_noir OR moviesandfilms OR prelinger\)/.test(q);

/**
 * Installs archive.org stubs on a page. `state.search` is read per request so
 * a test can flip it (e.g. error → results) before clicking Retry.
 * @param {import("playwright").Page} page
 * @param {{search: "results"|"empty"|"error"}} state
 */
async function stubArchive(page, state) {
  await page.route("https://archive.org/advancedsearch.php**", (route) => {
    const url = new URL(route.request().url());
    const q = url.searchParams.get("q") ?? "";
    const pageNum = Number(url.searchParams.get("page") ?? "1");
    if (isShelfQuery(q)) {
      return route.fulfill({ json: { response: { numFound: SHELF_DOCS.length, docs: SHELF_DOCS } } });
    }
    if (state.search === "error") return route.fulfill({ status: 503, body: "Service Unavailable" });
    if (state.search === "empty") return route.fulfill({ json: { response: { numFound: 0, docs: [] } } });
    // Two pages of search results so pagination can be exercised: page 2
    // repeats one id (dedupe check) and adds one new film.
    const docs = pageNum === 1
      ? SEARCH_DOCS
      : [...SEARCH_DOCS.slice(0, 1), { identifier: "page2-film-fixture", title: "Second Page Film", director: "Second Director", year: "1950", mediatype: "movies", collection: ["feature_films"], downloads: 10 }];
    return route.fulfill({ json: { response: { numFound: 49, docs } } });
  });
  await page.route("https://archive.org/metadata/**", (route) => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop());
    const body = METADATA[id];
    return body ? route.fulfill({ json: body }) : route.fulfill({ json: {} });
  });
  await page.route("https://archive.org/services/img/**", (route) => route.fulfill({ status: 404, body: "" }));
}

/* —— Helpers ————————————————————————————————————————————————————————— */

const FILMS_URL = /\/films\/?(\?.*)?$/;
const DETAIL_URL = /\/films\/detail\/?\?id=/;

/** Search via the browse form, with one hydration-race retry (see journeys.mjs). */
async function searchFor(page, text) {
  const form = page.getByRole("search");
  const submit = async () => {
    await form.getByPlaceholder("Search films").fill(text);
    await form.getByRole("button", { name: "Search" }).click();
  };
  await submit();
  try {
    await page.locator("[data-testid='film-results'] [data-testid='films-state']:not([data-state='loading'])").first().waitFor({ timeout: 8_000 });
  } catch {
    await submit();
  }
}

const resultsState = (page, s) =>
  page.locator(`[data-testid='film-results'] [data-testid='films-state'][data-state='${s}']`).first();

async function timed(name, browser, fn) {
  const t0 = Date.now();
  // serviceWorkers: "block" — the PWA worker would otherwise serve fetches
  // itself after the first load, bypassing the page.route() fixtures.
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: "block" });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 120)));
  try {
    const src = await fn(page, errors);
    return { name, ok: true, ms: Date.now() - t0, src: src ?? "ok" };
  } catch (e) {
    return { name, ok: false, ms: Date.now() - t0, err: String(e.message ?? e).slice(0, 140) };
  } finally {
    await ctx.close();
  }
}

/* —— Journeys ———————————————————————————————————————————————————————— */

/**
 * Runs every film journey and returns one result row per journey.
 * @param {{BASE: string, chromium: import("playwright").BrowserType}} opts
 * @returns {Promise<{name: string, ok: boolean, ms: number, src?: string, err?: string, skipped?: boolean}[]>}
 */
export async function runFilmsJourneys({ BASE, chromium }) {
  const browser = await chromium.launch({ args: ["--disable-gpu", "--mute-audio"] });
  const results = [];
  try {
    // 1) Happy path: shelves render, search shows cards, card links carry the id.
    results.push(await timed("Films · shelves → search → card links", browser, async (page, errors) => {
      await stubArchive(page, { search: "results" });
      await page.goto(`${BASE}/films/`, { waitUntil: "domcontentloaded" });
      await page.locator("[data-testid='films-page']").waitFor({ timeout: 15_000 });

      // All four curated shelves are represented.
      for (const id of ["feature_films", "film_noir", "moviesandfilms", "prelinger"]) {
        await page.locator(`[data-testid='film-shelf-${id}']`).waitFor({ timeout: 15_000 });
      }
      await page.locator("[data-testid^='film-shelf-'] [data-testid='film-card']").first().waitFor({ timeout: 15_000 });

      await searchFor(page, "nosferatu");
      const cards = page.locator("[data-testid='film-results'] [data-testid='film-card']");
      await cards.first().waitFor({ timeout: 15_000 });
      if ((await cards.count()) !== SEARCH_DOCS.length) throw new Error(`expected ${SEARCH_DOCS.length} result cards, got ${await cards.count()}`);
      // Sparse card: no invented year or director.
      const sparseText = await cards.filter({ hasText: "An Anonymous Reel" }).first().textContent();
      if (/\b1[0-9]{3}\b/.test(sparseText ?? "")) throw new Error("sparse card shows an invented year");
      if (/F\. W\. Murnau/.test(sparseText ?? "")) throw new Error("sparse card shows an invented director");
      // Every card links to the detail route with the film id.
      const hrefs = await cards.evaluateAll((as) => as.map((a) => a.getAttribute("href")));
      if (!hrefs.every((h) => h.startsWith("/films/detail/?id="))) throw new Error(`bad card links: ${hrefs.join(", ")}`);

      await cards.filter({ hasText: "Nosferatu" }).first().click();
      await page.waitForURL(DETAIL_URL, { timeout: 15_000 });
      if (!new URL(page.url()).searchParams.get("id")) throw new Error("detail URL carries no ?id=");
      return `${SEARCH_DOCS.length} results, 4 shelves, detail link carries ?id=`;
    }));

    // 2) URL state: ?q= and ?page= restore the same results on a fresh load.
    results.push(await timed("Films · URL state (?q=, ?page=)", browser, async (page) => {
      await stubArchive(page, { search: "results" });
      await page.goto(`${BASE}/films/?q=nosferatu`, { waitUntil: "domcontentloaded" });
      await page.locator("[data-testid='film-results'] [data-testid='film-card']").first().waitFor({ timeout: 15_000 });
      const draft = await page.getByPlaceholder("Search films").inputValue();
      if (draft !== "nosferatu") throw new Error(`search box not restored from ?q= (got "${draft}")`);
      // Load more → ?page=2 in the URL, no duplicates.
      await page.locator("[data-testid='film-results'] [data-testid='films-load-more']").click();
      await page.waitForURL(/page=2/, { timeout: 15_000 });
      const ids = await page.locator("[data-testid='film-results'] [data-testid='film-card']").evaluateAll((as) => as.map((a) => a.dataset.filmId));
      if (new Set(ids).size !== ids.length) throw new Error("duplicate cards after Load more");
      if (!ids.includes("page2-film-fixture")) throw new Error("page 2 film missing after Load more");
      // A fresh load of the shared URL restores the same grid.
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.locator("[data-testid='film-results'] [data-testid='film-card']").first().waitFor({ timeout: 15_000 });
      const ids2 = await page.locator("[data-testid='film-results'] [data-testid='film-card']").evaluateAll((as) => as.map((a) => a.dataset.filmId));
      if (ids2.join(",") !== ids.join(",")) throw new Error("reload did not restore the same results");
      return "?q= and ?page= restored on reload, no duplicates";
    }));

    // 3) Honest empty state.
    results.push(await timed("Films · empty search state", browser, async (page) => {
      await stubArchive(page, { search: "empty" });
      await page.goto(`${BASE}/films/`, { waitUntil: "domcontentloaded" });
      await searchFor(page, "zzzz-no-such-film");
      await resultsState(page, "empty").waitFor({ timeout: 15_000 });
      const text = await page.locator("[data-testid='film-results']").textContent();
      if (!/No films found/.test(text ?? "")) throw new Error("empty state text missing");
      if (await page.locator("[data-testid='film-results'] [data-testid='film-card']").count()) throw new Error("cards shown for an empty result");
      return "empty state reported";
    }));

    // 4) Honest error state + Retry recovers.
    results.push(await timed("Films · error state + retry", browser, async (page) => {
      const state = { search: "error" };
      await stubArchive(page, state);
      await page.goto(`${BASE}/films/`, { waitUntil: "domcontentloaded" });
      await searchFor(page, "nosferatu");
      await resultsState(page, "error").waitFor({ timeout: 15_000 });
      if (await page.locator("[data-testid='film-results'] [data-testid='film-card']").count()) throw new Error("cards shown alongside an error");
      state.search = "results";
      await page.locator("[data-testid='film-results']").getByRole("button", { name: "Retry" }).click();
      await page.locator("[data-testid='film-results'] [data-testid='film-card']").first().waitFor({ timeout: 15_000 });
      return "503 → error, Retry → results";
    }));
  } finally {
    await browser.close();
  }
  return results;
}

/* —— Standalone ——————————————————————————————————————————————————————— */

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { chromium } = await import("playwright");
  const BASE = process.env.BASE_URL ?? "http://localhost:3000";
  const results = await runFilmsJourneys({ BASE, chromium });
  console.log("\n═══ Films E2E ═══");
  let failed = 0;
  for (const r of results) {
    console.log(`${r.ok ? (r.skipped ? "↷" : "✓") : "✗"} ${r.name} — ${r.ok ? r.src : r.err}`);
    if (!r.ok) failed++;
  }
  console.log(`═══ ${results.length - failed}/${results.length} OK ═══`);
  process.exit(failed ? 1 : 0);
}
