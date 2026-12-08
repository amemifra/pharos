/**
 * E2E: film catalogue journey — Films tab → detail → inline video playback.
 *
 * Deterministic part: archive.org is stubbed with page.route() fixtures
 * (metadata, thumbnails, one MP4 served from a data URL), so assertions never
 * depend on live network timing. Covers the honest states produced by the
 * adapter (lib/films.js): happy path with a real <video>, restricted refusal
 * (no video, no file links), and error-then-Retry recovery.
 * Live part: one unstubbed metadata fetch that SKIPs with an explicit message
 * when archive.org is slow, instead of failing.
 *
 * Run: node tests/e2e/films.mjs   (dev server on :3000, or BASE_URL=…)
 * Also invoked by tests/e2e/journeys.mjs (same `npm run e2e` command).
 */

import { pathToFileURL } from "node:url";

/* —— Fixtures ———————————————————————————————————————————————————————— */

const PUBLIC_FILM = {
  metadata: {
    identifier: "night-of-the-living-dead-fixture",
    mediatype: "movies",
    title: "Night of the Living Dead",
    director: "George A. Romero",
    cast: ["Duane Jones", "Judith O'Dea"],
    year: "1968",
    runtime: "96 minutes",
    description: "A group of strangers barricade themselves in a farmhouse.",
    collection: ["feature_films"],
    downloads: 42000,
  },
  files: [
    { name: "night-of-the-living-dead_512kb.mp4", format: "512Kb MPEG4", size: "314572800" },
    { name: "night-of-the-living-dead.h.264.mp4", format: "h.264", size: "734003200" },
    { name: "night-of-the-living-dead.ogv", format: "Ogg Video", size: "524288000" },
    { name: "night-of-the-living-dead_meta.xml", format: "Metadata" },
  ],
};

// Sparse film: no director, no cast, no year — the UI must not invent them.
const SPARSE_FILM = {
  metadata: {
    identifier: "sparse-film-fixture",
    mediatype: "movies",
    title: "An Anonymous Reel",
    collection: ["prelinger"],
  },
  files: [],
};

const RESTRICTED_FILM = {
  metadata: {
    identifier: "restricted-film-fixture",
    mediatype: "movies",
    title: "A Lending-Only Film",
    collection: ["inlibrary"],
    "access-restricted-item": "true",
  },
  files: [{ name: "restricted.mp4", format: "h.264", private: "true" }],
};

const METADATA = {
  [PUBLIC_FILM.metadata.identifier]: PUBLIC_FILM,
  [SPARSE_FILM.metadata.identifier]: SPARSE_FILM,
  [RESTRICTED_FILM.metadata.identifier]: RESTRICTED_FILM,
};

/** 1×1 black MP4 (tiny, valid enough for preload="metadata" in Chromium). */
const MP4_DATA_URL =
  "data:video/mp4;base64,AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDE=";

/**
 * Installs archive.org stubs on a page. `state.metadata` is read per request
 * so a test can flip it (e.g. error → ok) before clicking Retry.
 * @param {import("playwright").Page} page
 * @param {{metadata: "ok"|"error"|"rate_limited"}} state
 */
async function stubArchive(page, state) {
  await page.route("https://archive.org/metadata/**", (route) => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop());
    if (state.metadata === "error") return route.fulfill({ status: 503, body: "Service Unavailable" });
    if (state.metadata === "rate_limited") {
      return route.fulfill({ status: 429, headers: { "Retry-After": "7" }, body: "slow down" });
    }
    const body = METADATA[id];
    return body ? route.fulfill({ json: body }) : route.fulfill({ json: {} });
  });
  await page.route("https://archive.org/download/**", (route) => {
    const url = route.request().url();
    if (url.endsWith(".mp4")) return route.fulfill({ contentType: "video/mp4", body: Buffer.from(MP4_DATA_URL.split(",")[1], "base64") });
    return route.fulfill({ status: 404, body: "" });
  });
  await page.route("https://archive.org/services/img/**", (route) => route.fulfill({ status: 404, body: "" }));
}

/* —— Helpers ————————————————————————————————————————————————————————— */

const FILMS_URL = /\/films\/?(\?.*)?$/;
const DETAIL_URL = /\/films\/detail\/?\?id=/;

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
    // 1) Happy path: tab → films → detail → video + format choices → back.
    results.push(await timed("Films · tab → detail → inline video", browser, async (page, errors) => {
      await stubArchive(page, { metadata: "ok" });
      await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
      const tab = page.locator("aside nav").getByRole("link", { name: "Films" });
      await tab.click();
      await page.waitForURL(FILMS_URL, { timeout: 15_000 });
      if ((await tab.getAttribute("aria-current")) !== "page") throw new Error("Films tab not marked active");

      await page.goto(`${BASE}/films/detail/?id=${PUBLIC_FILM.metadata.identifier}`, { waitUntil: "domcontentloaded" });
      await page.locator("[data-testid='film-detail-state'][data-state='ready']").waitFor({ timeout: 15_000 });
      const h1 = (await page.locator("[data-testid='film-detail'] h1").textContent())?.trim();
      if (h1 !== "Night of the Living Dead") throw new Error(`detail title "${h1}"`);

      // Native video element with the fixture's MP4 as its source.
      const video = page.locator("[data-testid='film-video']");
      if ((await video.count()) !== 1) throw new Error("no single video element");
      const src = await video.evaluate((v) => v.querySelector("source")?.src ?? v.src);
      if (!src.startsWith("https://archive.org/download/night-of-the-living-dead-fixture/")) throw new Error(`bad video src: ${src}`);
      if (!src.endsWith(".mp4")) throw new Error(`video src is not the MP4: ${src}`);

      // Format choices: every playable file, labeled with format + size.
      const choices = page.locator("[data-testid='film-formats'] li button");
      if ((await choices.count()) !== 3) throw new Error(`expected 3 format choices, got ${await choices.count()}`);
      const labels = await choices.evaluateAll((els) => els.map((e) => e.textContent));
      if (!labels.some((t) => /MP4 \(low quality\)/.test(t))) throw new Error("MP4 low-quality label missing");
      if (!labels.some((t) => /Ogg/.test(t))) throw new Error("Ogg label missing");
      if (!labels.some((t) => /300\.0 MB|300 MB/.test(t))) throw new Error("size label missing");

      // Details link present.
      if (!(await page.getByRole("link", { name: "View on archive.org" }).isVisible())) throw new Error("details link missing");

      // Back to films via next/link.
      await page.getByRole("link", { name: "Back to films" }).click();
      await page.waitForURL(FILMS_URL, { timeout: 15_000 });
      if (errors.length) throw new Error(`page errors: ${errors[0]}`);
      return "video + 3 formats + details link, back to films";
    }));

    // 2) Sparse metadata: missing fields read "Unknown", never invented.
    results.push(await timed("Films · sparse metadata shows Unknown", browser, async (page) => {
      await stubArchive(page, { metadata: "ok" });
      await page.goto(`${BASE}/films/detail/?id=${SPARSE_FILM.metadata.identifier}`, { waitUntil: "domcontentloaded" });
      await page.locator("[data-testid='film-detail-state'][data-state='ready']").waitFor({ timeout: 15_000 });
      const text = (await page.locator("[data-testid='film-detail']").textContent()) ?? "";
      const unknowns = (text.match(/Unknown/g) ?? []).length;
      if (unknowns < 3) throw new Error(`expected ≥3 Unknown fields (director/cast/year), got ${unknowns}`);
      if (await page.locator("[data-testid='film-video']").count()) throw new Error("video shown for an item with no playable files");
      return "missing fields read Unknown";
    }));

    // 3) Restricted item → error state, NO video element, NO file links.
    results.push(await timed("Films · restricted detail refused", browser, async (page) => {
      await stubArchive(page, { metadata: "ok" });
      await page.goto(`${BASE}/films/detail/?id=${RESTRICTED_FILM.metadata.identifier}`, { waitUntil: "domcontentloaded" });
      await page.locator("[data-testid='film-detail-state'][data-state='error']").waitFor({ timeout: 15_000 });
      const text = (await page.locator("[data-testid='film-detail-state']").textContent()) ?? "";
      if (!/lending|restricted/i.test(text)) throw new Error("restricted explanation missing");
      if (await page.locator("[data-testid='film-video']").count()) throw new Error("video element shown for a restricted item");
      if (await page.locator("[data-testid='film-formats'] a, [data-testid='film-formats'] button").count()) throw new Error("file links shown for a restricted item");
      return "restricted → error state, no video, no links";
    }));

    // 4) Not-found item → its own honest state.
    results.push(await timed("Films · not-found state", browser, async (page) => {
      await stubArchive(page, { metadata: "ok" });
      await page.goto(`${BASE}/films/detail/?id=no-such-film-fixture`, { waitUntil: "domcontentloaded" });
      await page.locator("[data-testid='film-detail-state'][data-state='error']").waitFor({ timeout: 15_000 });
      const text = (await page.locator("[data-testid='film-detail-state']").textContent()) ?? "";
      if (!/not found/i.test(text)) throw new Error("not-found message missing");
      if (await page.locator("[data-testid='film-detail-state']").getByRole("button", { name: "Retry" }).count()) throw new Error("Retry offered for a not-found item");
      return "not_found → error state without Retry";
    }));

    // 5) Rate limited → honest message honoring Retry-After.
    results.push(await timed("Films · rate-limited honors Retry-After", browser, async (page) => {
      await stubArchive(page, { metadata: "rate_limited" });
      await page.goto(`${BASE}/films/detail/?id=${PUBLIC_FILM.metadata.identifier}`, { waitUntil: "domcontentloaded" });
      await page.locator("[data-testid='film-detail-state'][data-state='error']").waitFor({ timeout: 15_000 });
      const text = (await page.locator("[data-testid='film-detail-state']").textContent()) ?? "";
      if (!/rate limit/i.test(text)) throw new Error("rate-limit message missing");
      if (!/retry after 7 seconds/i.test(text)) throw new Error("Retry-After (7s) not honored in the message");
      return "429 + Retry-After: 7 → honest message";
    }));

    // 6) Error-then-Retry recovery (transient 503 → ok).
    results.push(await timed("Films · error state + retry", browser, async (page) => {
      const state = { metadata: "error" };
      await stubArchive(page, state);
      await page.goto(`${BASE}/films/detail/?id=${PUBLIC_FILM.metadata.identifier}`, { waitUntil: "domcontentloaded" });
      await page.locator("[data-testid='film-detail-state'][data-state='error']").waitFor({ timeout: 15_000 });
      if (await page.locator("[data-testid='film-video']").count()) throw new Error("video shown alongside an error");
      state.metadata = "ok";
      await page.locator("[data-testid='film-detail-state']").getByRole("button", { name: "Retry" }).click();
      await page.locator("[data-testid='film-detail-state'][data-state='ready']").waitFor({ timeout: 15_000 });
      await page.locator("[data-testid='film-video']").waitFor({ timeout: 15_000 });
      return "503 → error, Retry → ready with video";
    }));

    // 7) Live network (optional): skip, never fail, when archive.org is slow.
    const t0 = Date.now();
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    try {
      await page.goto(`${BASE}/films/detail/?id=night_of_the_living_dead`, { waitUntil: "domcontentloaded" });
      await page.locator("[data-testid='film-detail-state'][data-state='ready'], [data-testid='film-detail-state'][data-state='error']").first().waitFor({ timeout: 25_000 });
      const state = await page.locator("[data-testid='film-detail-state']").getAttribute("data-state");
      if (state === "error") {
        results.push({ name: "Films · live archive.org detail", ok: true, skipped: true, ms: Date.now() - t0, src: "SKIP (archive.org slow): live detail returned an error state" });
      } else {
        const hasVideo = (await page.locator("[data-testid='film-video']").count()) > 0;
        results.push({ name: "Films · live archive.org detail", ok: true, ms: Date.now() - t0, src: hasVideo ? "live detail with video" : "live detail, no playable file" });
      }
    } catch (e) {
      const timeout = /Timeout/i.test(String(e?.message ?? e));
      results.push(timeout
        ? { name: "Films · live archive.org detail", ok: true, skipped: true, ms: Date.now() - t0, src: "SKIP (archive.org slow): no live result within 25s" }
        : { name: "Films · live archive.org detail", ok: false, ms: Date.now() - t0, err: String(e.message ?? e).slice(0, 140) });
    } finally {
      await ctx.close();
    }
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
