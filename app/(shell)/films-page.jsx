"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { FILM_MAX_PAGE, FILM_SHELVES, searchFilms, shelfFilms } from "@/lib/films";
import SurfaceState from "@/components/SurfaceState";

/**
 * /films — public-domain film browse surface (archive.org movies).
 *
 * Mirrors the books catalogue contract (app/(shell)/books/page.jsx) with two
 * additions the spec requires: the search text (?q=) and the search result
 * page (?page=) live in the URL, so a search is shareable and the back
 * button, a refresh and a pasted link restore the same results. Shelves page
 * internally like the books shelves; the search grid pages through the URL.
 *
 * Statically exported like every other shell route: no server, all data is
 * fetched client-side at runtime through lib/films.js (which is not modified
 * here). Every list dedupes by identifier, honours the adapter's hasMore and
 * FILM_MAX_PAGE, and shows honest loading / empty / error states.
 */

/** Human message for a FilmsError (or any thrown value). */
function errorTitle(e) {
  switch (e?.code) {
    case "rate_limited": return "archive.org is rate limiting requests — try again shortly.";
    case "network": return "archive.org could not be reached.";
    default: return "Could not load films from archive.org.";
  }
}

const clampPage = (page) => Math.min(FILM_MAX_PAGE, Math.max(1, Math.floor(Number(page) || 1)));

/**
 * One film card: poster, title, year, director — only what archive.org
 * returned, nothing invented. Links to the detail route with ?id=.
 */
function FilmCard({ film }) {
  const [posterOk, setPosterOk] = useState(true);
  const title = film.title ?? "Untitled (unknown title)";
  return (
    <Link
      href={`/films/detail/?id=${encodeURIComponent(film.id)}`}
      data-testid="film-card"
      data-film-id={film.id}
      className="group flex gap-3 rounded-lg p-2 transition-colors hover:bg-zinc-900 focus-visible:bg-zinc-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-500"
    >
      <span className="flex h-24 w-16 shrink-0 items-center justify-center overflow-hidden rounded bg-zinc-800/70 text-[10px] text-zinc-600">
        {posterOk ? (
          <img
            src={film.posterUrl}
            alt=""
            loading="lazy"
            decoding="async"
            onError={() => setPosterOk(false)}
            className="h-full w-full object-cover"
          />
        ) : (
          "No poster"
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 text-sm font-medium text-zinc-100 group-hover:text-white">{title}</span>
        <span className="mt-0.5 block truncate text-xs text-zinc-400">
          {film.director ? film.director : "Unknown director"}
        </span>
        <span className="mt-0.5 block text-xs text-zinc-500">
          {film.year ?? "Year unknown"}
        </span>
      </span>
    </Link>
  );
}

/**
 * Paged list state over one adapter call (search or shelf).
 * @param {(page: number) => Promise<import("@/lib/films").FilmPage>} fetchPage
 *   Stable per key; null disables the list.
 */
function usePagedFilms(fetchPage) {
  const [state, setState] = useState({ status: "idle", items: [], page: 0, hasMore: false, total: 0, error: null, loadingMore: false });
  const token = useRef(0);

  const load = useCallback(async (page) => {
    if (!fetchPage) return;
    const my = ++token.current;
    setState((s) => (page === 1 ? { status: "loading", items: [], page: 0, hasMore: false, total: 0, error: null, loadingMore: false } : { ...s, loadingMore: true, error: null }));
    try {
      const r = await fetchPage(page);
      if (my !== token.current) return;
      setState((s) => {
        const seen = new Set(page === 1 ? [] : s.items.map((f) => f.id));
        const fresh = r.items.filter((f) => (seen.has(f.id) ? false : (seen.add(f.id), true)));
        const items = page === 1 ? fresh : [...s.items, ...fresh];
        return { status: items.length ? "ready" : "empty", items, page: r.page, hasMore: r.hasMore, total: r.total, error: null, loadingMore: false };
      });
    } catch (e) {
      if (my !== token.current) return;
      // A failed "load more" keeps the cards already shown and reports the error.
      setState((s) => (page === 1 || !s.items.length
        ? { status: "error", items: [], page: 0, hasMore: false, total: 0, error: e, loadingMore: false }
        : { ...s, loadingMore: false, error: e }));
    }
  }, [fetchPage]);

  useEffect(() => {
    if (fetchPage) load(1);
    else { token.current++; setState({ status: "idle", items: [], page: 0, hasMore: false, total: 0, error: null, loadingMore: false }); }
  }, [fetchPage, load]);

  return { ...state, retry: () => load(1), more: () => load(state.page + 1) };
}

const skeleton = (
  <div className="grid w-full grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3" aria-hidden="true">
    {Array.from({ length: 6 }, (_, i) => (
      <div key={i} className="flex gap-3 p-2">
        <div className="h-24 w-16 rounded bg-zinc-800/70 animate-pulse" />
        <div className="flex-1 space-y-2 pt-1">
          <div className="h-3 w-3/4 rounded bg-zinc-800/70 animate-pulse" />
          <div className="h-3 w-1/2 rounded bg-zinc-800/50 animate-pulse" />
        </div>
      </div>
    ))}
  </div>
);

/** One paged list of films with its own honest state slot. */
function FilmList({ list, emptyTitle, emptyHint, onMore }) {
  const stateName = list.status === "idle" ? "loading" : list.status;
  return (
    <>
      <div data-testid="films-state" data-state={stateName}>
        {list.status === "ready" ? (
          <ul className="grid grid-cols-1 gap-1 sm:grid-cols-2 lg:grid-cols-3">
            {list.items.map((f) => (
              <li key={f.id}><FilmCard film={f} /></li>
            ))}
          </ul>
        ) : list.status === "error" ? (
          <SurfaceState state="error" title={errorTitle(list.error)} hint={list.error?.message} onRetry={list.retry} />
        ) : list.status === "empty" ? (
          <SurfaceState state="empty" title={emptyTitle} hint={emptyHint} />
        ) : (
          <SurfaceState state="loading" skeleton={skeleton} />
        )}
      </div>
      {list.status === "ready" && list.error && (
        <p role="alert" className="mt-3 text-xs text-red-400">{errorTitle(list.error)} The films above are still shown.</p>
      )}
      {list.status === "ready" && list.hasMore && (
        <button
          type="button"
          data-testid="films-load-more"
          onClick={onMore ?? list.more}
          disabled={list.loadingMore}
          className="mt-4 rounded-full border border-zinc-700 px-4 py-2 text-sm font-medium text-zinc-200 transition-colors hover:border-emerald-600 hover:text-emerald-400 disabled:opacity-50"
        >
          {list.loadingMore ? "Loading…" : "Load more"}
        </button>
      )}
    </>
  );
}

function Shelf({ shelf }) {
  const fetchPage = useCallback((page) => shelfFilms(shelf.id, { page }), [shelf.id]);
  const list = usePagedFilms(fetchPage);
  return (
    <section data-testid={`film-shelf-${shelf.id}`} aria-labelledby={`film-shelf-h-${shelf.id}`} className="mb-10">
      <h2 id={`film-shelf-h-${shelf.id}`} className="mb-3 text-lg font-semibold tracking-tight">{shelf.label}</h2>
      <FilmList list={list} emptyTitle="No films on this shelf right now." />
    </section>
  );
}

/**
 * Search results driven by the URL: ?q= is the query, ?page= how many pages
 * are accumulated (pages 1..N are fetched and deduped so a shared deep link
 * restores the same grid). A per-key cache avoids refetching when the URL
 * changes only to record an appended page.
 */
function useUrlSearchResults(query, urlPage, onPage) {
  const [state, setState] = useState({ status: "idle", items: [], page: 0, hasMore: false, total: 0, error: null, loadingMore: false });
  const cache = useRef(new Map());
  const token = useRef(0);
  const [nonce, setNonce] = useState(0);
  const key = `${query}#${urlPage}`;

  useEffect(() => {
    const my = ++token.current;
    const cached = cache.current.get(key);
    if (cached) { setState({ ...cached, error: null, loadingMore: false }); return; }
    if (!query) { setState({ status: "idle", items: [], page: 0, hasMore: false, total: 0, error: null, loadingMore: false }); return; }
    setState({ status: "loading", items: [], page: 0, hasMore: false, total: 0, error: null, loadingMore: false });
    (async () => {
      try {
        let items = [];
        let last = null;
        const seen = new Set();
        for (let p = 1; p <= urlPage; p++) {
          const r = await searchFilms(query, { page: p });
          if (my !== token.current) return;
          for (const f of r.items) if (!seen.has(f.id)) { seen.add(f.id); items.push(f); }
          last = r;
          if (!r.hasMore && p < urlPage) break; // archive ran out early: stop honestly
        }
        if (my !== token.current) return;
        const next = { status: items.length ? "ready" : "empty", items, page: last?.page ?? urlPage, hasMore: last?.hasMore ?? false, total: last?.total ?? 0, error: null, loadingMore: false };
        cache.current.set(key, next);
        setState(next);
      } catch (e) {
        if (my !== token.current) return;
        setState({ status: "error", items: [], page: 0, hasMore: false, total: 0, error: e, loadingMore: false });
      }
    })();
  }, [key, query, urlPage, nonce]);

  // Retry: drop the cached failure and re-run the effect via the nonce.
  const retry = useCallback(() => { cache.current.delete(key); token.current++; setNonce((n) => n + 1); }, [key]);
  const more = useCallback(async () => {
    if (!query || state.status !== "ready" || !state.hasMore) return;
    const nextPage = clampPage(state.page + 1);
    if (nextPage > FILM_MAX_PAGE) return;
    setState((s) => ({ ...s, loadingMore: true }));
    try {
      const r = await searchFilms(query, { page: nextPage });
      const seen = new Set(state.items.map((f) => f.id));
      const fresh = r.items.filter((f) => (seen.has(f.id) ? false : (seen.add(f.id), true)));
      const next = { status: [...state.items, ...fresh].length ? "ready" : "empty", items: [...state.items, ...fresh], page: r.page, hasMore: r.hasMore, total: r.total, error: null, loadingMore: false };
      cache.current.set(`${query}#${nextPage}`, next);
      setState(next);
      onPage(query, nextPage);
    } catch (e) {
      setState((s) => ({ ...s, loadingMore: false, error: e }));
    }
  }, [query, state, onPage]);
  return { ...state, retry, more };
}

function FilmsPageInner() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const query = params.get("q") ?? "";
  const urlPage = clampPage(params.get("page"));
  const [draft, setDraft] = useState(query);

  // Keep the draft in step when the URL changes (back button, shared link).
  useEffect(() => { setDraft(query); }, [query]);

  const setUrl = useCallback((nextQuery, nextPage) => {
    const usp = new URLSearchParams();
    if (nextQuery) usp.set("q", nextQuery);
    if (nextQuery && nextPage > 1) usp.set("page", String(nextPage));
    const qs = usp.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }, [router, pathname]);

  const results = useUrlSearchResults(query, urlPage, setUrl);

  return (
    <main className="mx-auto max-w-6xl px-4 md:px-8 pt-6 md:pt-10" data-testid="films-page">
      <h1 className="mb-2 text-2xl font-bold tracking-tight md:text-3xl">Films</h1>
      <p className="mb-6 text-sm text-zinc-500">Public-domain and openly licensed films from archive.org.</p>
      <p role="note" className="-mt-4 mb-6 text-xs text-zinc-600" data-testid="films-source-note">
        Playback opens on archive.org: Pharos keeps no copy of any film.
      </p>

      <form
        role="search"
        onSubmit={(e) => { e.preventDefault(); setUrl(draft.trim(), 1); }}
        className="mb-8 flex gap-2"
      >
        <input
          type="search"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Search films"
          aria-label="Search films"
          className="min-w-0 flex-1 rounded-full border border-zinc-700 bg-zinc-900 px-4 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-600 focus:outline-none"
        />
        <button
          type="submit"
          className="rounded-full bg-emerald-500 px-4 py-2 text-sm font-bold text-black transition-colors hover:bg-emerald-400"
        >
          Search
        </button>
      </form>

      {query && (
        <section data-testid="film-results" aria-labelledby="film-results-h" className="mb-12">
          <h2 id="film-results-h" className="mb-3 text-lg font-semibold tracking-tight">
            Results for “{query}”
            {results.status === "ready" && <span className="ml-2 text-xs font-normal text-zinc-500">{results.total.toLocaleString()} matches on archive.org</span>}
          </h2>
          <FilmList
            list={results}
            emptyTitle={`No films found for “${query}”.`}
            emptyHint="Only public-domain and openly licensed films are listed."
            onMore={results.more}
          />
        </section>
      )}

      {FILM_SHELVES.map((s) => <Shelf key={s.id} shelf={s} />)}
    </main>
  );
}

/**
 * Static export wrapper: useSearchParams() requires a Suspense boundary
 * during prerender (Next.js requirement for output: "export").
 */
export default function FilmsPage() {
  return (
    <Suspense fallback={<main className="mx-auto max-w-6xl px-4 py-10" data-testid="films-page"><p className="text-sm text-zinc-500">Loading…</p></main>}>
      <FilmsPageInner />
    </Suspense>
  );
}
