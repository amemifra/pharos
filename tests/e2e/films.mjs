/**
 * E2E: film catalogue journey — Films tab → catalogue → search.
 *
 * Deterministic part: archive.org is stubbed with page.route() fixtures
 * (advancedsearch, thumbnails), so assertions never depend on live network
 * timing. Covers the honest empty and error states produced by the adapter
 * (lib/films.js). No live-archive leg: the sandbox runs offline and every
 * stubbed route stays on the page, so the whole journey is hermetic.
 *
 * Run: node tests/e2e/films.mjs   (dev server on :3000, or BASE_URL=…)
 * Also invoked by tests/e2e/journeys.mjs (same `npm run e2e` command).
 */

import { pathToFileURL } from "node:url";

/* —— Fixtures ———————————————————————————————————————————————————————— */

const SHELF_DOCS = [
  { identifier: "shelf-film-one", title: "Nosferatu", director: "F. W. Murnau", year: "1922", date: "1922-03-04", runtime: "94 min", mediatype: "movies", collection: ["feature_films"], downloads: 4200 },
  { identifier: "shelf-film-two", title: "Detour", director: "Edgar G. Ulmer", year: "1945", runtime: "68 min", mediatype: "movies", collection: ["film_noir"], downloads: 3100 },
];

const SEARCH_DOCS = [
  { identifier: "film-fixture", title: "Nosferatu", director: "F. W. Murnau", year: "1922", runtime: "94 min", mediatype: "movies", collection: ["feature_films"], downloads: 9000 },
  // Sparse doc: no director, no year — the UI must not invent them.
  { identifier: "sparse-film-fixture", title: "An Anonymous Reel", mediatype: "movies", collection: ["prelinger"], downloads: 40 },
];

/** Docs a lawful public filter must DROP: restricted flag and unknown collection. */
const RESTRICTED_DOCS = [
  { identifier: "restricted-film-fixture", title: "A Lending-Only Film", mediatype: "movies", collection: ["feature_films"], "access-restricted-item": "true" },
  { identifier: "unrelated-fixture", title: "A Text Document", mediatype: "texts", collection: ["gutenberg"], downloads: 10 },
];

const isShelfQuery = (q) => /collection:\(feature_films OR film_noir OR moviesandfilms OR prelinger\)/.test(q);

/**
 * Installs archive.org stubs on a page. `state.search` is read per request so
 * a test can flip it (e.g. error → results) before clicking Retry.
 * @param {import("playwright").Page} page
 * @param {{search: "results"|"empty"|"error"}} state
 */
async function stubArchive(page, state) {
  await page.route("https://archive.org/advancedsearch.php**", (route) => {
    const q = new URL(route.request().url()).searchParams.get("q") ?? "";
    if (isShelfQuery(q)) {
      return route.fulfill({ json: { response: { numFound: SHELF_DOCS.length, docs: SHELF_DOCS } } });
    }
    if (state.search === "error") return route.fulfill({ status: 503, body: "Service Unavailable" });
    const docs = state.search === "empty" ? [] : [...SEARCH_DOCS, ...RESTRICTED_DOCS];
    return route.fulfill({ json: { response: { numFound: docs.length, docs } } });
  });
  await page.route("https://archive.org/services/img/**", (route) => route.fulfill({ status: 404, body: "" }));
}

/* —— Helpers ————————————————————————————————————————————————————————— */

const FILMS_URL = /\/films\/?(\?.*)?$/;

/** Search via the catalogue form, with one hydration-race retry (see journeys.mjs). */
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
 * @returns {Promise<{name: string, ok: boolean, ms: number, src?: string, err?: string}[]>}
 */
export async function runFilmsJourneys({ BASE, chromium }) {
  const browser = await chromium.launch({ args: ["--disable-gpu", "--mute-audio"] });
  const results = [];
  try {
    // 1) Happy path: tab → catalogue → shelves → search (stubbed).
    results.push(await timed("Films · tab → catalogue → shelves → search", browser, async (page, errors) => {
      await stubArchive(page, { search: "results" });
      await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
      const tab = page.locator("aside nav").getByRole("link", { name: "Films" });
      await tab.click();
      await page.waitForURL(FILMS_URL, { timeout: 15_000 });
      await page.locator("[data-testid='films-page']").waitFor({ timeout: 15_000 });
      if ((await tab.getAttribute("aria-current")) !== "page") throw new Error("Films tab not marked active");

      // Shelves render from the (stubbed) adapter.
      await page.locator("[data-testid^='film-shelf-'] [data-testid='film-card']").first().waitFor({ timeout: 15_000 });

      await searchFor(page, "nosferatu");
      const cards = page.locator("[data-testid='film-results'] [data-testid='film-card']");
      await cards.first().waitFor({ timeout: 15_000 });
      // The restricted and non-movie fixtures must be filtered out locally.
      if ((await cards.count()) !== SEARCH_DOCS.length) throw new Error(`expected ${SEARCH_DOCS.length} result cards, got ${await cards.count()}`);
      const sparseText = await cards.filter({ hasText: "An Anonymous Reel" }).first().textContent();
      if (/\b1[0-9]{3}\b/.test(sparseText ?? "")) throw new Error("sparse card shows an invented year");
      if (await cards.filter({ hasText: "A Lending-Only Film" }).count()) throw new Error("restricted item shown");
      if (await cards.filter({ hasText: "A Text Document" }).count()) throw new Error("non-movie mediatype shown");
      if (errors.length) throw new Error(`page errors: ${errors[0]}`);
      return `${SEARCH_DOCS.length} results, ${SHELF_DOCS.length} shelf films, restricted filtered`;
    }));

    // 2) Honest empty state.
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

    // 3) Honest error state + Retry recovers.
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
    console.log(`${r.ok ? "✓" : "✗"} ${r.name} — ${r.ok ? r.src : r.err}`);
    if (!r.ok) failed++;
  }
  console.log(`═══ ${results.length - failed}/${results.length} OK ═══`);
  process.exit(failed ? 1 : 0);
}
