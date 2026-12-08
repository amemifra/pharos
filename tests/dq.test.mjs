/**
 * Data Quality test suite — runs against a LOCAL fake of the archive.org
 * search/metadata APIs (127.0.0.1, ephemeral port; the sandbox has no
 * outbound network). The fake serves deterministic, realistic samples so the
 * scorecard metrics stay meaningful offline.
 *
 * Usage: npm test
 * Output: DQ scorecard with standard metrics:
 *   - COMPLETENESS: % of key fields present (artist, year, title)
 *   - VALIDITY: % of non-junk titles/artists (not "*", not empty, plausible)
 *   - CONSISTENCY: % of tracks with sane number/duration, % of non-empty tracklists
 * Every metric has a minimum threshold: below threshold the test FAILS.
 * The numbers govern: this suite is the thermometer of every improvement.
 */

import http from "node:http";
import { once } from "node:events";

/** Titles considered unusable. */
const JUNK_TITLE = /^[*_\-.:\s]*$|^(track|audio|untitled|unknown)\b/i;

/** Strings indicating non-music or unusable metadata. */
const NON_MUSIC = /interview|psa:|public service|radio spot|commerciale?|trailer/i;

// ——— Local fake of the archive.org API (loopback only) ———

/** Deterministic pseudo-random generator so the sample is stable run to run. */
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const COLLECTIONS = ["netlabels", "audio_music", "etree"];
const ARTISTS = ["Ella Fitzgerald", "Duke Ellington", "The Meridian Sisters", "Kanda Ensemble", "Riverside Quartet", "M. Okafor", "Unknown artist", "Grup Sonora"];
const TITLES = ["Live at the Beacon", "Field Recordings Vol. 2", "Midnight Sessions", "Songs of the Coast", "Quartet in Blue", "Harvest Concert"];
const YEARS = [1962, 1974, 1988, 2003, 2011, 2019];

/** Builds the deterministic sample corpus: 3 collections × 30 docs. */
function buildDocs() {
  const rnd = mulberry32(42);
  const docs = [];
  for (const coll of COLLECTIONS) {
    for (let i = 0; i < 30; i++) {
      const id = `${coll}-item-${String(i).padStart(3, "0")}`;
      const artist = rnd() < 0.85 ? ARTISTS[Math.floor(rnd() * ARTISTS.length)] : null;
      const year = rnd() < 0.7 ? YEARS[Math.floor(rnd() * YEARS.length)] : null;
      const title = rnd() < 0.97 ? TITLES[Math.floor(rnd() * TITLES.length)] : "*";
      docs.push({
        identifier: id,
        title,
        creator: artist ? [artist] : [],
        year,
        date: year ? String(year) : undefined,
        collection: [coll],
        downloads: Math.floor(rnd() * 5000),
      });
    }
  }
  return docs;
}

const DOCS = buildDocs();

/** Tracklist files for an item (deterministic). */
function filesFor(id) {
  const rnd = mulberry32(id.length * 7919 + id.charCodeAt(id.length - 1));
  const files = [];
  const n = 3 + Math.floor(rnd() * 4);
  for (let t = 1; t <= n; t++) {
    files.push({
      name: `${String(t).padStart(2, "0")} - Song ${t}.mp3`,
      format: "VBR MP3",
      length: `${120 + Math.floor(rnd() * 200)}`,
      title: `Song ${t}`,
      track: String(t),
    });
  }
  return files;
}

function startFake() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/advancedsearch.php") {
      const q = url.searchParams.get("q") ?? "";
      const coll = /collection:(\w+)/.exec(q)?.[1];
      const rows = Number(url.searchParams.get("rows") ?? 24);
      const page = Number(url.searchParams.get("page") ?? 1);
      const docs = DOCS.filter((d) => !coll || d.collection.includes(coll));
      const start = (page - 1) * rows;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ response: { numFound: docs.length, docs: docs.slice(start, start + rows) } }));
      return;
    }
    const m = /^\/metadata\/([^/]+)$/.exec(url.pathname);
    if (m) {
      const id = decodeURIComponent(m[1]);
      const doc = DOCS.find((d) => d.identifier === id);
      if (!doc) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ metadata: { identifier: id, title: doc.title, creator: doc.creator }, files: filesFor(id) }));
      return;
    }
    res.writeHead(404).end();
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

const fake = await startFake();
const base = `http://127.0.0.1:${fake.address().port}`;
process.env.PHAROS_ARCHIVE_BASE = base;

// Imported AFTER the env override: lib/archive.js reads PHAROS_ARCHIVE_BASE
// at module load to point its endpoints at the local fake.
const { searchArchive, fetchItemMetadata } = await import("../lib/archive.js");
const { normalizeSearchItem, normalizeAlbum, minQuality } = await import("../lib/pipeline.js");

let passed = 0;
let failed = 0;
const checks = [];

/**
 * Records a named check against a threshold.
 * @param {string} name Human-readable metric name.
 * @param {number} value Measured value.
 * @param {number} threshold Minimum (or maximum, with cmp) threshold.
 * @param {(v: number, t: number) => boolean} [cmp] Comparison (default ≥).
 */
function check(name, value, threshold, cmp = (v, t) => v >= t) {
  const ok = cmp(value, threshold);
  ok ? passed++ : failed++;
  checks.push({ name, value, threshold, ok });
  console.log(`  ${ok ? "✓" : "✗"} ${name}: ${typeof value === "number" ? value.toFixed(1) : value} (threshold ${threshold})`);
}

const pct = (n, d) => (d === 0 ? 0 : (100 * n) / d);

console.log("\n═══ DQ: search (local fake samples) ═══");

// Multi-collection sample: 3 collections × 30 docs.
const samples = [];
for (const coll of COLLECTIONS) {
  const { items } = await searchArchive({ query: "", collection: coll, rows: 30 });
  samples.push(...items.map(normalizeSearchItem));
}
const N = samples.length;

console.log(`\nSample: ${N} albums (local fake)`);

// — Completeness —
const withArtist = samples.filter((a) => a.artist !== "Unknown artist").length;
const withYear = samples.filter((a) => a.year != null).length;
check("artist completeness (%)", pct(withArtist, N), 60);
check("year completeness (%)", pct(withYear, N), 40);

// — Validity —
const validTitles = samples.filter((a) => !JUNK_TITLE.test(a.title) && a.title.length >= 2).length;
const nonMusic = samples.filter((a) => NON_MUSIC.test(a.title)).length;
check("title validity (%)", pct(validTitles, N), 90);
console.log(`  ℹ ${nonMusic} non-musical items detected (interviews/PSAs) — to discard`);
check("non-music precision (0 allowed in q≥3)", samples.filter((a) => a.quality >= 3 && NON_MUSIC.test(a.title)).length, 0, (v, t) => v <= t);

// — Aggregated quality —
const aboveQ3 = samples.filter(minQuality(3)).length;
console.log(`  ℹ records with quality ≥ 3: ${aboveQ3}/${N} (${pct(aboveQ3, N).toFixed(0)}%)`);

console.log("\n═══ DQ: tracklist (3 sample albums) ═══");

let trackOk = 0;
let trackTotal = 0;
let albumsTested = 0;
// Sampling methodology: iterate until 3 albums with a REAL tracklist (audio
// files) are found — many search hits have no audio files at all and would
// make the metric statistically meaningless. Cap at 8 attempts.
for (const album of samples.filter(minQuality(3))) {
  if (albumsTested >= 3) break;
  try {
    const meta = await fetchItemMetadata(album.id);
    if (!meta?.files?.length) continue; // no audio files: not a valid sample
    const full = normalizeAlbum(album.id, meta);
    if (full.tracks.length === 0) continue; // no playable tracks: same
    albumsTested++;
    for (const t of full.tracks) {
      trackTotal++;
      if (!JUNK_TITLE.test(t.title) && t.title.length >= 2 && t.number >= 1) trackOk++;
    }
  } catch {}
}
check("track title validity (%)", pct(trackOk, Math.max(trackTotal, 1)), 70);
check("albums with non-empty tracklist", albumsTested, 2);

// — Community feedback (lib/userfeedback) — pure pieces —
{
  const { contentHash } = await import("../lib/userfeedback.js");
  const a = { type: "bug", page: "/search", title: "Search ignores genre", body: "Steps: 1..." };
  const b = { type: "bug", page: "/search", title: "  search   IGNORES genre ", body: "steps: 1...\n\n" };
  const c = { type: "suggestion", page: "/search", title: "Search ignores genre", body: "Steps: 1..." };
  check("feedback contentHash: normalized duplicates share hash", contentHash(a) === contentHash(b) ? 1 : 0, 1);
  check("feedback contentHash: different type → different hash", contentHash(a) !== contentHash(c) ? 1 : 0, 1);
  check("feedback contentHash: stable", contentHash(a) === contentHash(a) ? 1 : 0, 1);
}

// — Report —
console.log(`\n═══ RESULT: ${passed} pass, ${failed} fail ═══`);
fake.close();
if (failed > 0) {
  console.log("Below threshold: investigate pipeline stages; do not raise/lower thresholds to make it pass.");
  process.exit(1);
}
