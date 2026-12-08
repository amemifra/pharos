/**
 * Client for the public archive.org APIs.
 * Native browser fetch only — zero dependencies.
 *
 * Contract: every function here returns raw archive.org documents untouched.
 * All cleaning/normalization belongs to lib/pipeline.js; this module only
 * knows endpoints, query shapes and URL conventions.
 */

import { normalizeSearchItem } from "./pipeline.js";

const SEARCH_URL = process.env.PHAROS_ARCHIVE_BASE
  ? `${process.env.PHAROS_ARCHIVE_BASE}/advancedsearch.php`
  : "https://archive.org/advancedsearch.php";

// Lucene special characters — escape so user input can never inject field
// syntax or boolean operators into a query (400s or rewritten semantics).
// Applied ONLY at user-input interpolation points: internal queries that use
// real Lucene syntax (e.g. "-access-restricted-item:true") must stay untouched.
const LUCENE_SPECIAL = /([+\-!(){}\[\]^"~*?:\\/]|&&|\|\|)/g;
export function escapeLucene(s) {
  return String(s ?? "").replace(LUCENE_SPECIAL, (m) => `\\${m}`);
}
const METADATA_URL = process.env.PHAROS_ARCHIVE_BASE
  ? `${process.env.PHAROS_ARCHIVE_BASE}/metadata`
  : "https://archive.org/metadata";
const DOWNLOAD_BASE = process.env.PHAROS_ARCHIVE_BASE
  ? `${process.env.PHAROS_ARCHIVE_BASE}/download`
  : "https://archive.org/download";

/** Public music collections indexed by the search UI. */
export const COLLECTIONS = [
  { id: "etree", label: "Live Music Archive", hint: "authorized live concerts" },
  { id: "netlabels", label: "Netlabels", hint: "indie music under free licenses" },
  { id: "georgeblood", label: "78rpm", hint: "digitized 78 rpm discs" },
  { id: "audio_music", label: "Music (general)", hint: "all music audio" },
];

/**
 * Two-phase ranked search: fielded query first, general second.
 *
 * Strategy (classic IR, confirmed by E2E journeys): a query like "Ella
 * Fitzgerald" SHOULD prefer items whose creator matches; the generic
 * full-text query drowns them under VOA radio broadcasts. Phase 1 searches
 * creator:"..." (only when no collection filter is set); phase 2 runs the
 * general full-text query. Results are merged, deduped by identifier, then
 * ranked by the learning-to-rank model (lib/ranker.js), whose weights improve
 * from usage feedback (lib/feedback.js).
 *
 * @param {Object} opts
 * @param {string} opts.query Free-text query.
 * @param {string} [opts.collection] Collection id, e.g. "etree".
 * @param {number} [opts.page=1] Page number, 1-based.
 * @param {number} [opts.rows=24] Results per page.
 * @returns {Promise<{items: import("./pipeline.js").Album[], total: number}>} Ranked albums.
 */
export async function searchRanked({ query, collection, page = 1, rows = 24, rawQuery = null }) {
  // rawQuery (#14): pre-built Lucene syntax (genre tiles pass shelf.query
  // like "subject:(jazz)") — NEVER escaped, it is internal syntax, not user
  // input. escapeLucene stays on the user-typed path only.
  const [fielded, general] = await Promise.all([
    !rawQuery && query && !collection
      ? searchArchive({ query: `creator:("${escapeLucene(query)}")`, collection, page, rows })
      : Promise.resolve({ items: [], total: 0 }),
    searchArchive({ query: rawQuery ?? escapeLucene(query), collection, page, rows }),
  ]);

  const seen = new Set();
  const deduped = [...fielded.items, ...general.items].filter((d) =>
    seen.has(d.identifier) ? false : (seen.add(d.identifier), true)
  );

  const { features, predict, loadWeights } = await import("./ranker.js");
  const weights = loadWeights();
  const items = deduped.map(normalizeSearchItem);
  items.sort((a, b) => predict(features(query, b), weights) - predict(features(query, a), weights));

  return { items, total: Math.max(fielded.total, general.total) };
}

/**
 * Runs a full-text search against archive.org.
 * Contract: returns RAW docs (no normalization); never returns fewer fields
 * than requested; throws on HTTP errors so callers can show a retry state.
 * @param {Object} opts
 * @param {string} opts.query Free-text query.
 * @param {string} [opts.collection] Collection id, e.g. "etree".
 * @param {number} [opts.page=1] Page number, 1-based.
 * @param {number} [opts.rows=24] Results per page.
 * @param {string} [opts.sort] archive.org sort, e.g. "downloads desc".
 * @returns {Promise<{items: Object[], total: number}>} Raw docs + total hit count.
 */
export async function searchArchive({ query, collection, page = 1, rows = 24, sort }) {
  // Exclude lending/login-restricted items at the SOURCE: they pollute the
  // index as "audio" but 401 on download. Verified against the live API:
  // "blues" top results were 100% restricted before this filter.
  const parts = ['mediatype:audio', '-access-restricted-item:true'];
  if (collection) parts.push(`collection:${collection}`);
  if (query) parts.push(`(${query})`);

  const params = new URLSearchParams();
  params.set("q", parts.join(" AND "));
  for (const f of ["identifier", "title", "creator", "date", "year", "collection", "downloads"]) {
    params.append("fl[]", f);
  }
  params.set("rows", String(rows));
  params.set("page", String(page));
  params.set("output", "json");
  if (sort) params.append("sort[]", sort);

  const res = await fetch(`${SEARCH_URL}?${params}`);
  if (!res.ok) throw new Error(`archive.org search HTTP ${res.status}`);
  const json = await res.json();
  const docs = json?.response?.docs ?? [];
  return { items: docs, total: json?.response?.numFound ?? 0 };
}

/**
 * Iterates the search pagination and returns ALL matching items (up to
 * maxItems): one `searchArchive` page is a WINDOW, not the result set — an
 * artist with numFound=126 at rows=100 was silently losing 26 items.
 * Contract: sequential pages (polite to archive.org); stops at `total`,
 * maxItems, or the first empty page; throws on HTTP errors like searchArchive.
 * @param {string} query
 * @param {{collection?: string, rows?: number, maxItems?: number, sort?: string}} [opts]
 * @returns {Promise<{items: Object[], total: number}>}
 */
export async function searchArchiveAll({ query, collection, rows = 100, maxItems = 1000, sort }) {
  const items = [];
  let total = 0;
  for (let page = 1; items.length < maxItems; page++) {
    const { items: docs, total: found } = await searchArchive({ query, collection, page, rows, sort });
    total = found;
    if (!docs.length) break;
    items.push(...docs);
    if (items.length >= total) break;
  }
  return { items: items.slice(0, maxItems), total };
}

/**
 * Fetches the raw metadata payload of an item (album).
 * Contract: returns the /metadata payload verbatim; throws on HTTP errors.
 * @param {string} identifier archive.org item identifier.
 * @returns {Promise<Object>} Raw payload of /metadata/{identifier}.
 */
export async function fetchItemMetadata(identifier) {
  const res = await fetch(`${METADATA_URL}/${encodeURIComponent(identifier)}`);
  if (!res.ok) throw new Error(`archive.org metadata HTTP ${res.status}`);
  return res.json();
}

/**
 * Streaming/download URL for a file inside an item.
 * Contract: pure string composition — no network call, never throws.
 * @param {string} identifier Item identifier.
 * @param {string} fileName File name as listed in the item metadata.
 * @returns {string} Direct file URL (supports HTTP Range).
 */
export function fileUrl(identifier, fileName) {
  return `${DOWNLOAD_BASE}/${encodeURIComponent(identifier)}/${encodeURIComponent(fileName)}`;
}

/**
 * Cover-image URL for an item, if the item's file list has one.
 * Contract: purely local scan of the given file list — no network call.
 * @param {string} identifier Item identifier.
 * @param {Object[]} files File list from the item metadata.
 * @returns {string|null} Image URL, or null when no image exists.
 */
export function coverUrl(identifier, files) {
  const img =
    files.find((f) => f.format === "JPEG Thumb") ||
    files.find((f) => /\.(jpe?g|png)$/i.test(f.name ?? "") && !/_surgem/.test(f.name ?? ""));
  return img ? fileUrl(identifier, img.name) : null;
}

/**
 * Official thumbnail URL of an item — always available when the item has any
 * image. Ideal for grid cards: it requires no metadata fetch at all.
 * Contract: pure string composition; the URL may 404 if the item has no image
 * (callers must handle onError).
 * @param {string} identifier Item identifier.
 * @returns {string} Thumbnail URL served by archive.org.
 */
export function thumbUrl(identifier) {
  return `https://archive.org/services/img/${encodeURIComponent(identifier)}`;
}

/**
 * Search by artist (creator field), sorted by downloads — FULL result set:
 * iterates the pagination (searchArchiveAll) instead of stopping at the
 * first page window. Bounded at 1000 items (raw list is a secondary view;
 * crossref matching has its own source set).
 * Contract: returns RAW docs sorted server-side by downloads desc.
 * @param {string} artist Artist name as it appears in the creator field.
 * @returns {Promise<Object[]>} Raw docs; empty array on HTTP error.
 */
export async function searchByArtist(artist) {
  try {
    const { items } = await searchArchiveAll({
      query: `creator:"${escapeLucene(artist)}"`,
      rows: 100,
      maxItems: 1000,
      sort: "downloads desc",
    });
    return items;
  } catch {
    return []; // honest empty on error (same contract as before)
  }
}

/**
 * Per-artist statistics for a collection (input for our popularity ranking).
 * Contract: aggregates downloads/recordings case-insensitively (first creator
 * only); returns empty array on HTTP error instead of throwing.
 * @param {string} [collection="audio_music"] Collection to scan.
 * @param {number} [rows=500] Number of docs scanned (most downloaded first).
 * @returns {Promise<{name: string, recordings: number, downloads: number}[]>}
 */
/**
 * Creator stats with pagination support.
 * @param {string} [collection="audio_music"]
 * @param {number} [rows=300]
 * @param {number} [page=1] 1-based page for the unbounded catalog crawl.
 */
export async function creatorStats(collection = "audio_music", rows = 300, page = 1) {
  const res = await fetch(
    `${SEARCH_URL}?q=${encodeURIComponent(`mediatype:audio AND -access-restricted-item:true AND collection:${collection}`)}` +
      `&fl%5B%5D=creator&fl%5B%5D=downloads&sort%5B%5D=downloads+desc&rows=${rows}&page=${page}&output=json`
  );
  if (!res.ok) return [];
  const json = await res.json();
  const stats = new Map();
  for (const doc of json?.response?.docs ?? []) {
    const c = Array.isArray(doc.creator) ? doc.creator[0] : doc.creator;
    if (typeof c !== "string" || !c.trim()) continue;
    const key = c.toLowerCase();
    const prev = stats.get(key) ?? { name: c, recordings: 0, downloads: 0 };
    prev.recordings += 1;
    prev.downloads += Number(doc.downloads ?? 0);
    stats.set(key, prev);
  }
  return [...stats.values()];
}

/**
 * Classifies an item for the PD registry and the fill scheduler (F1).
 * Contract: pure, no network — the caller supplies the raw search doc (or the
 * /metadata payload fields). Only collections that have ALREADY made the
 * legal determination count as `curated`: the app never crowd-asserts PD.
 * @param {Object} doc Raw archive.org doc (fields: identifier, collection, licenseurl, license…).
 * @returns {{identifier: string, collections: string[], curated: boolean,
 *   pdLikely: boolean, license: string|null, reason: string}}
 */
export function classifyItem(doc) {
  const collections = Array.isArray(doc.collection) ? doc.collection : [doc.collection].filter(Boolean);
  // Curated = the collection's charter already resolved the rights question.
  const CURATED = new Set(["georgeblood", "netlabels", "etree"]);
  // georgeblood (78rpm discs) is public domain by construction.
  const PD_COLLECTIONS = new Set(["georgeblood"]);
  const license =
    typeof doc.licenseurl === "string" ? doc.licenseurl
    : typeof doc.license === "string" ? doc.license : null;
  const curated = collections.some((c) => CURATED.has(c));
  const pdCollection = collections.some((c) => PD_COLLECTIONS.has(c));
  const ccLicense = !!license && /creativecommons\.org\/(licenses|publicdomain)/.test(license);
  const reason = pdCollection ? "curated collection: PD by construction"
    : ccLicense ? "explicit CC/PD license field on the item"
    : curated ? "curated collection (rights-determined, not necessarily PD)"
    : "uncurated";
  return { identifier: doc.identifier, collections, curated, pdLikely: pdCollection || ccLicense, license, reason };
}
