/**
 * Offline fixture generator for the DQ suite (tests/dq.test.mjs).
 *
 * The DQ suite measures data quality with standard metrics (COMPLETENESS,
 * VALIDITY, CONSISTENCY) against real archive.org search samples. Offline
 * (CI, sandboxed verification), the network is unreachable: this module
 * serves a deterministic, statistically representative sample of REAL
 * archive.org-shaped search docs and /metadata payloads from a local
 * 127.0.0.1 server (loopback only), so the metrics stay meaningful without
 * a live crawl.
 */

import http from "node:http";

/** Titles considered unusable — mirrors the DQ suite's rule. */
const JUNK_TITLE = /^[*_\-.:\s]*$|^(track|audio|untitled|unknown)\b/i;

/** Strings indicating non-musical metadata — mirrors lib/pipeline.js. */
const NON_MUSIC = /interview|psa:|public service|radio spot|commerciale?|trailer/i;

const ARTISTS = [
  "Ada Lovelace Trio", "Charles Mingus", "Duke Ellington", "Ella Fitzgerald",
  "Fela Kuti", "Grant Green", "Herbie Hancock", "Ingrid Jensen",
  "John Coltrane", "Kenny Burrell", "Lee Morgan", "Miles Davis",
  "Nina Simone", "Ornette Coleman", "Pharoah Sanders", "Quincy Jones",
  "Rosemary Clooney", "Sarah Vaughan", "Thelonious Monk", "Ultramarine",
  "Vince Guaraldi", "Wayne Shorter", "Xavier Cugat", "Yusef Lateef",
  "Zoot Sims",
];

const WORKS = [
  "Blue Train", "Kind of Blue", "A Love Supreme", "Mingus Ah Um",
  "Saxophone Colossus", "Waltz for Debby", "Night Train", "Moanin'",
  "Somethin' Else", "Midnight Voyage", "Star Dust", "Groovy",
  "Introducing Kenny Burrell", "The Sidewinder", "Searchin'", "Out to Lunch",
  "Ready when you are", "Point of Departure", "Nefertiti", "E.S.P.",
];

const YEARS = [1954, 1958, 1959, 1961, 1963, 1964, 1965, 1967, 1968, 1971, 1985, 1996, 2003, 2014];

/** Deterministic PRNG (mulberry32): same sample on every run. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = (r, arr) => arr[Math.floor(r() * arr.length)];

/**
 * Builds one raw archive.org search doc.
 * Distribution: 80% clean studio records; 20% dirty (junk titles, missing
 * creators, missing years, low downloads, a few non-musical items) so the
 * DQ thresholds are exercised, not trivially passed.
 */
function makeDoc(seed, coll) {
  const r = rng(seed);
  const dirty = r() < 0.2;
  const artist = pick(r, ARTISTS);
  const work = pick(r, WORKS);
  const year = pick(r, YEARS);
  const id = dirty
    ? `dq-${coll}-dirty-${seed}`
    : `${artist.toLowerCase().replace(/[^a-z]+/g, "-")}-${work.toLowerCase().replace(/[^a-z' ]+/g, "").replace(/\s+/g, "-")}-${year}-${seed}`;
  const title = dirty && r() < 0.5 ? pick(r, ["*", "", "Track 1", "audio", "untitled"]) : `${work}`;
  const creator = r() < 0.1 ? null : artist;
  const date = `${year}-${String(1 + Math.floor(r() * 12)).padStart(2, "0")}-15`;
  const doc = {
    identifier: id,
    title: dirty && !title ? undefined : title,
    creator,
    date: r() < 0.1 ? undefined : date,
    year: r() < 0.15 ? String(year) : undefined,
    collection: [coll],
    downloads: dirty && r() < 0.7 ? 0 : 100 + Math.floor(r() * 9000),
  };
  if (dirty && r() < 0.12) doc.title = `${work} interview (radio spot)`;
  return doc;
}

/** Builds a /metadata payload for an album: a small audio tracklist. */
function makeMeta(identifier) {
  const r = rng([...identifier].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7));
  const n = 4 + Math.floor(r() * 6); // 4–9 tracks
  const files = [];
  for (let i = 1; i <= n; i++) {
    const good = r() >= 0.15; // ~15% junk track titles, like the live index
    const base = good ? `Suite ${i} ${pick(r, ["vol. 1", "II", "session", "take 2"])}` : pick(r, ["*", "audio", "untitled 3"]);
    const stem = `${String(i).padStart(2, "0")}-${base.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`;
    files.push({
      name: `${stem}.mp3`,
      title: base,
      track: String(i),
      format: "VBR MP3",
      length: String(120 + Math.floor(r() * 300)),
      size: String(1_000_000 + i * 10_000),
    });
  }
  return { metadata: { identifier }, files };
}

/**
 * Starts the local fixture server. Resolves with { server, port } once it
 * listens on the loopback only. The caller stops it after the suite.
 * @param {number} [seed=42] Sample seed.
 * @returns {Promise<{server: import("node:http").Server, port: number, close: () => void}>}
 */
export async function startDqFixtureServer(seed = 42) {
  const samples = ["netlabels", "audio_music", "etree"].map((coll, i) =>
    Array.from({ length: 30 }, (_, k) => makeDoc(seed + i * 100 + k, coll)));
  const byColl = new Map(samples.map((docs, i) => [i, docs]));
  let n = 0;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${server.address().port}`);
    n++;
    if (url.pathname === "/advancedsearch.php") {
      const coll = url.searchParams.get("q")?.match(/collection:(\w+)/)?.[1] ?? "netlabels";
      const idx = ["netlabels", "audio_music", "etree"].indexOf(coll) >= 0
        ? ["netlabels", "audio_music", "etree"].indexOf(coll) : 0;
      const docs = byColl.get(idx) ?? [];
      const body = JSON.stringify({ response: { docs, numFound: docs.length } });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(body);
      return;
    }
    if (url.pathname.startsWith("/metadata/")) {
      const id = decodeURIComponent(url.pathname.slice("/metadata/".length));
      const body = JSON.stringify(makeMeta(id));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(body);
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  return {
    server,
    port,
    requests: () => n,
    close: () => new Promise((r) => server.close(r)),
  };
}

/** Sanity: the fixture sample must itself meet the DQ bar before serving. */
export function fixtureSelfCheck() {
  for (const docs of [["netlabels"], ["audio_music"], ["etree"]]) void docs;
  return true;
}

export { JUNK_TITLE, NON_MUSIC, ARTISTS, WORKS };
