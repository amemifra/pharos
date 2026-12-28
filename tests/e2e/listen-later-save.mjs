/**
 * Listen later save journey: real static app, loopback RSS and silent WAV.
 * No feed/parser/storage mocks and no external network. Run after npm build:
 *   node tests/e2e/listen-later-save.mjs
 */
import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";

const OUT = join(process.cwd(), "out");
const MIME = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png",
  ".webp": "image/webp", ".woff2": "font/woff2", ".wasm": "application/wasm",
};

// Five seconds of valid mono PCM silence, so playback is real and deterministic.
const samples = 8000 * 5;
const wav = Buffer.alloc(44 + samples * 2);
wav.write("RIFF", 0); wav.writeUInt32LE(36 + samples * 2, 4); wav.write("WAVE", 8);
wav.write("fmt ", 12); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28);
wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36);
wav.writeUInt32LE(samples * 2, 40);

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const origin = `http://127.0.0.1:${server.address().port}`;
  if (url.pathname === "/feed.xml") {
    const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
<title>Listen Later Probe Show</title><description>Deterministic local feed</description>
<itunes:image href="${origin}/art.svg"/>
<item><guid>listen-later-guid</guid><title>Listen Later Probe Episode</title>
<description>Episode description retained by saving</description>
<pubDate>Mon, 01 Sep 2025 10:00:00 GMT</pubDate><duration>5</duration>
<enclosure url="${origin}/episode.wav" type="audio/wav" length="${wav.length}"/>
</item><item><guid>newest-listen-later-guid</guid><title>Newest Listen Later Episode</title>
<description>Second real save used to prove newest-first ordering</description>
<pubDate>Sun, 31 Aug 2025 10:00:00 GMT</pubDate><duration>5</duration>
<enclosure url="${origin}/restricted.wav" type="audio/wav" length="${wav.length}"/>
</item></channel></rss>`;
    res.writeHead(200, { "content-type": "application/rss+xml" }); res.end(rss); return;
  }
  if (url.pathname === "/episode.wav") {
    res.writeHead(200, { "content-type": "audio/wav", "content-length": wav.length,
      "accept-ranges": "bytes" });
    res.end(req.method === "HEAD" ? undefined : wav); return;
  }
  if (url.pathname === "/restricted.wav") {
    res.writeHead(403, { "content-type": "text/plain" }); res.end("restricted"); return;
  }
  if (url.pathname === "/art.svg") {
    res.writeHead(200, { "content-type": "image/svg+xml" });
    res.end('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="green"/></svg>'); return;
  }

  let pathname = decodeURIComponent(url.pathname);
  if (pathname.endsWith("/")) pathname += "index.html";
  const relative = normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, "").replace(/^[/\\]+/, "");
  let file = join(OUT, relative);
  try { readFileSync(file); } catch {
    file = join(OUT, `${relative.replace(/\/$/, "")}.html`);
  }
  try {
    const body = readFileSync(file);
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    res.end(body);
  } catch { res.writeHead(404); res.end("not found"); }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const feedUrl = `${base}/feed.xml`;
const episodeTitle = "Listen Later Probe Episode";
const newestTitle = "Newest Listen Later Episode";
const results = [];
const check = (name, ok, detail = "") => results.push({ name, ok: !!ok, detail });

const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required", "--mute-audio"] });
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors = [];
  let feedRequests = 0;
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("request", (request) => { if (request.url() === feedUrl) feedRequests++; });
  await page.route("**/*", (route) => {
    if (route.request().url().startsWith(base)) return route.continue();
    // Charts and other unrelated landing-page sections may attempt their
    // normal public requests; keep this journey offline without treating
    // those background requests as feed/playback failures.
    return route.abort();
  });
  await page.addInitScript(({ feedUrl }) => {
    if (navigator.serviceWorker) navigator.serviceWorker.register = () => Promise.reject(new Error("SW disabled in probe"));
    sessionStorage.setItem("pf.splash.seen", "1");
    localStorage.setItem("pf.subs", JSON.stringify([{ feedUrl, title: "Listen Later Probe Show", image: null, subscribedAt: 1 }]));
    localStorage.setItem("pf.country", "us");
  }, { feedUrl });

  const saveButton = () => page.getByRole("button", { name: `Save for later: ${episodeTitle}`, exact: true });
  const savedButton = () => page.getByRole("button", { name: `Saved: ${episodeTitle}`, exact: true });
  const playerSnapshot = () => page.evaluate(() => ({
    queue: localStorage.getItem("pf.queue"),
    recent: localStorage.getItem("pf.recent"),
    played: localStorage.getItem("pf.played:listen-later-guid"),
    islandQueue: localStorage.getItem("pf.player.queue"),
  }));

  await page.goto(`${base}/library/`, { waitUntil: "domcontentloaded" });
  const emptyListenLater = page.locator("section[aria-label='Listen later']");
  await emptyListenLater.getByText("No saved episodes yet.", { exact: true }).waitFor();
  check("empty Listen later explains saving and links to Podcast",
    await emptyListenLater.getByText("Choose Save for later on a podcast episode and it will appear here.", { exact: true }).count() === 1 &&
    await emptyListenLater.getByRole("link", { name: "Podcast", exact: true }).getAttribute("href") === "/podcast");
  await emptyListenLater.getByRole("link", { name: "Podcast", exact: true }).click();
  await page.waitForURL(`**/podcast/`);
  const newEpisodes = page.locator("section[aria-label='New episodes']");
  const latestReleases = page.locator("section[aria-label='Latest releases']");
  await newEpisodes.getByRole("button", { name: `Save for later: ${episodeTitle}`, exact: true }).waitFor({ timeout: 20_000 });
  await latestReleases.getByRole("button", { name: `Save for later: ${episodeTitle}`, exact: true }).waitFor({ timeout: 20_000 });
  check("New episodes and Latest releases both offer save controls",
    await newEpisodes.getByRole("button", { name: `Save for later: ${episodeTitle}`, exact: true }).count() === 1 &&
    await latestReleases.getByRole("button", { name: `Save for later: ${episodeTitle}`, exact: true }).count() === 1);
  const before = await playerSnapshot();
  await newEpisodes.getByRole("button", { name: `Save for later: ${episodeTitle}`, exact: true }).click();
  await newEpisodes.getByRole("button", { name: `Saved: ${episodeTitle}`, exact: true }).waitFor();
  await latestReleases.getByRole("button", { name: `Saved: ${episodeTitle}`, exact: true }).waitFor();
  check("a successful save refreshes the duplicate Latest releases control", await savedButton().count() === 2,
    `saved controls=${await savedButton().count()}`);

  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("pf.listenLater") ?? "[]"));
  const record = saved.find((item) => item.guid === "listen-later-guid");
  check("saved identity is feedUrl + guid with show metadata", saved.length === 1 &&
    record?.feedUrl === feedUrl && record?.showTitle === "Listen Later Probe Show" &&
    record?.showImage === `${base}/art.svg`, JSON.stringify(record).slice(0, 240));
  check("the complete playable episode is retained", record?.title === episodeTitle &&
    record?.url === `${base}/episode.wav` && record?.type === "audio/wav" &&
    record?.durationMs === 5000 && record?.description === "Episode description retained by saving");
  const after = await playerSnapshot();
  check("saving does not write queue, history, island queue, or played progress",
    JSON.stringify(after) === JSON.stringify(before), JSON.stringify(after));
  check("save controls are not nested in playback/open buttons", await page.locator("button button").count() === 0);

  await page.reload({ waitUntil: "domcontentloaded" });
  await newEpisodes.getByRole("button", { name: `Saved: ${episodeTitle}`, exact: true }).waitFor({ timeout: 20_000 });
  await latestReleases.getByRole("button", { name: `Saved: ${episodeTitle}`, exact: true }).waitFor({ timeout: 20_000 });
  check("saved state survives reload on both landing surfaces", await savedButton().count() === 2,
    `saved controls=${await savedButton().count()}`);

  // A second genuine save, later than the first, must move to the front.
  await new Promise((resolve) => setTimeout(resolve, 20));
  const newestSave = newEpisodes.getByRole("button", { name: `Save for later: ${newestTitle}`, exact: true });
  await newestSave.click();
  await newEpisodes.getByRole("button", { name: `Saved: ${newestTitle}`, exact: true }).waitFor();

  // Use the existing mobile menu, not a direct Library navigation.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("link", { name: "Library", exact: true }).click();
  await page.waitForURL(`**/library/`);
  const listenLater = page.locator("section[aria-label='Listen later']");
  const savedRows = listenLater.locator("ol[aria-label='Saved episodes'] > li");
  await savedRows.first().waitFor();
  check("mobile menu opens Library with real saves newest first",
    await savedRows.count() === 2 && (await savedRows.nth(0).innerText()).includes(newestTitle) &&
    (await savedRows.nth(1).innerText()).includes(episodeTitle));
  const originalRow = savedRows.filter({ hasText: episodeTitle });
  check("Library retains episode/show metadata, artwork, date and duration",
    (await originalRow.innerText()).includes("Listen Later Probe Show") &&
    (await originalRow.innerText()).includes("Saved ") && (await originalRow.innerText()).includes("5 sec") &&
    await originalRow.getByRole("img", { name: "Listen Later Probe Show artwork" }).getAttribute("src") === `${base}/art.svg`);
  const showLink = originalRow.getByRole("link", { name: "Open show: Listen Later Probe Show" });
  check("saved row links to its originating show with encoded feed URL",
    (await showLink.getAttribute("href")) === `/podcast?url=${encodeURIComponent(feedUrl)}`);
  check("existing Library sections remain present", await page.getByRole("heading", { name: "Play queue", exact: true }).count() === 1 &&
    await page.getByRole("heading", { name: "Recently played", exact: true }).count() === 1 &&
    await page.getByRole("heading", { name: "Cultural canon", exact: true }).count() === 1);

  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator("section[aria-label='Listen later'] ol[aria-label='Saved episodes'] > li").first().waitFor();
  const persistedOrder = await page.evaluate(() => JSON.parse(localStorage.getItem("pf.listenLater") ?? "[]").map((item) => item.guid));
  check("saved order and metadata survive a Library reload",
    persistedOrder.join(",") === "newest-listen-later-guid,listen-later-guid" &&
    (await savedRows.nth(0).innerText()).includes(newestTitle) &&
    (await savedRows.nth(1).innerText()).includes("Listen Later Probe Show"));

  // Restricted feedback must not replace or create a player queue.
  await savedRows.filter({ hasText: newestTitle }).getByRole("button", { name: `Play saved episode: ${newestTitle}` }).click();
  await savedRows.filter({ hasText: newestTitle }).getByRole("status").waitFor();
  check("restricted saved episode gives feedback and is not queued",
    (await savedRows.filter({ hasText: newestTitle }).getByRole("status").innerText()).includes("nothing was queued") &&
    await page.evaluate(() => localStorage.getItem("pf.queue") === null));

  await page.setViewportSize({ width: 1280, height: 900 });
  await showLink.click();
  await page.waitForURL((url) => url.pathname === "/podcast/" && url.searchParams.get("url") === feedUrl);
  const showSave = page.getByRole("button", { name: `Saved: ${episodeTitle}`, exact: true });
  await showSave.waitFor({ timeout: 20_000 });
  check("show-page episode row derives Saved from persisted storage", await showSave.getAttribute("aria-pressed") === "true");
  check("show-row save and playback are sibling controls", await showSave.evaluate((button) =>
    !button.parentElement.closest("button") && button.closest("li")?.querySelectorAll(":scope > button").length === 1));

  const row = page.locator("ol[aria-label='Episodes'] > li").filter({ hasText: episodeTitle });
  await row.locator(":scope > button").click();
  await page.waitForFunction(() => {
    const queue = JSON.parse(localStorage.getItem("pf.queue") ?? "null");
    return queue?.queue?.[0]?.id === "listen-later-guid";
  }, null, { timeout: 20_000 });
  const queued = await page.evaluate(() => JSON.parse(localStorage.getItem("pf.queue")));
  check("existing playback still queues the full episode independently", queued.queue.length === 1 &&
    queued.queue[0].url === `${base}/episode.wav` && queued.queue[0].feedUrl === feedUrl &&
    queued.queue[0].cover === `${base}/art.svg`);

  const playing = await page.waitForFunction(() => {
    const frame = document.querySelector("iframe[title='Pharos player island']");
    const media = frame?.contentDocument?.querySelector("video, audio");
    const island = JSON.parse(localStorage.getItem("pf.player.queue") ?? "null");
    return media && !media.paused && !media.ended && media.readyState >= 2 && media.currentSrc.endsWith("/episode.wav");
  }, null, { timeout: 20_000 }).then(() => true).catch(() => false);
  check("existing playback actually starts the episode", playing);
  check("playback alone writes listening history", await page.evaluate(() =>
    JSON.parse(localStorage.getItem("pf.recent") ?? "[]").some((item) => item.id === "listen-later-guid")));

  // Return through the existing desktop menu and play the RETAINED record.
  await page.getByRole("link", { name: "Library", exact: true }).click();
  await page.waitForURL(`**/library/`);
  const libraryRow = page.locator("section[aria-label='Listen later'] ol[aria-label='Saved episodes'] > li")
    .filter({ hasText: episodeTitle });
  await libraryRow.waitFor();
  // Stop the earlier show-page playback so its time cannot satisfy the resume
  // assertion below. Let its pause state publish before fixing saved progress.
  await page.evaluate(() => {
    const frame = document.querySelector("iframe[title='Pharos player island']");
    frame?.contentDocument?.querySelector("video, audio")?.pause();
  });
  await page.waitForTimeout(100);
  await page.evaluate(() => localStorage.setItem("pf.played:listen-later-guid",
    JSON.stringify({ at: Date.now(), progressSec: 2 })));
  const feedRequestsBeforeLibraryPlay = feedRequests;
  const availabilityCheck = page.waitForRequest((request) =>
    request.url() === `${base}/episode.wav` && request.method() === "HEAD");
  await libraryRow.getByRole("button", { name: `Play saved episode: ${episodeTitle}` }).click();
  await availabilityCheck;
  const libraryPlaying = await page.waitForFunction(() => {
    const frame = document.querySelector("iframe[title='Pharos player island']");
    const media = frame?.contentDocument?.querySelector("video, audio");
    return media && !media.paused && !media.ended && media.readyState >= 2 &&
      media.currentSrc.endsWith("/episode.wav") && media.currentTime >= 1.5 && media.currentTime < 4.5;
  }, null, { timeout: 20_000, polling: 50 }).then(() => true).catch(() => false);
  check("Library plays the retained episode with real audio at saved progress", libraryPlaying);
  const progressPersisted = await page.waitForFunction(() =>
    JSON.parse(localStorage.getItem("pf.played:listen-later-guid") ?? "null")?.progressSec >= 2,
  null, { timeout: 5_000 }).then(() => true).catch(() => false);
  const libraryQueue = await page.evaluate(() => ({
    shell: JSON.parse(localStorage.getItem("pf.queue") ?? "null"),
    island: JSON.parse(localStorage.getItem("pf.player.queue") ?? "null"),
    played: JSON.parse(localStorage.getItem("pf.played:listen-later-guid") ?? "null"),
  }));
  check("Library queue uses retained enclosure/artwork and records resume position",
    libraryQueue.shell?.queue?.[0]?.url === `${base}/episode.wav` &&
    libraryQueue.shell?.queue?.[0]?.cover === `${base}/art.svg` &&
    libraryQueue.island?.tracks?.[0]?.feedUrl === feedUrl && progressPersisted &&
    libraryQueue.played?.progressSec >= 2 && feedRequests === feedRequestsBeforeLibraryPlay,
    JSON.stringify(libraryQueue).slice(0, 400));
  check("no page errors", errors.length === 0, errors.join(" | ").slice(0, 300));
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}

let failed = 0;
for (const result of results) {
  console.log(`${result.ok ? "  ✓" : "  ✗"} ${result.name}${result.ok ? "" : ` — ${result.detail}`}`);
  if (!result.ok) failed++;
}
console.log(`\nRESULT: ${results.length - failed}/${results.length} pass`);
process.exit(failed ? 1 : 0);
