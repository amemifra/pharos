"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { FILM_SHELVES, FILM_MAX_PAGE, searchFilms, shelfFilms } from "@/lib/films";
import FilmCard from "@/components/FilmCard";
import SurfaceState from "@/components/SurfaceState";

/**
 * /films — public-domain film browse surface (archive.org movies).
 *
 * Statically exported like every other shell route: no server, all data is
 * fetched client-side at runtime through lib/films.js. Lives inside the shell
 * layout, so the player island and PlayerProvider are untouched.
 *
 * Surfaces: a URL-addressable search (q + page in the address, read-once on
 * mount so back/refresh/shared links restore the same results) and one shelf
 * per FILM_SHELVES entry. Every list pages explicitly ("Load more", bounded by
 * FILM_MAX_PAGE) and dedupes by identifier. Loading / empty / error / rate-
 * limited states report the real outcome of the request — never a blank screen.
 * The page renders exactly what searchFilms / shelfFilms return and adds no
 * metadata of its own (unknown title/director/year stay unknown).
 */

/** Human message for a FilmsError (or any thrown value). */
function errorTitle(e) {
  switch (e?.code) {
    case "rate_limited": return "archive.org is rate limiting requests — try again shortly.";
    case "network": return "archive.org could not be reached.";
    default: return "Could not load films from archive.org.";
  }
}

/**
 * Paged list state over one adapter call (search or shelf).
 * @param {(page: number) => Promise<{items: any[], page: number, total: number, hasMore: boolean}>|null} fetchPage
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
        // Dedup by id: repeated loads never duplicate a card.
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
        <div className="h-24 w-36 rounded bg-zinc-800/70 animate-pulse" />
        <div className="flex-1 space-y-2 pt-1">
          <div className="h-3 w-3/4 rounded bg-zinc-800/70 animate-pulse" />
          <div className="h-3 w-1/2 rounded bg-zinc-800/50 animate-pulse" />
        </div>
      </div>
    ))}
  </div>
);

/** One paged list of films with its own honest state slot. */
function FilmList({ list, emptyTitle, emptyHint }) {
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
          onClick={list.more}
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
    <section data-testid={`film-shelf-${shelf.id}`} aria-labelledby={`shelf-h-${shelf.id}`} className="mb-10">
      <h2 id={`shelf-h-${shelf.id}`} className="mb-3 text-lg font-semibold tracking-tight">{shelf.label}</h2>
      <FilmList list={list} emptyTitle="No films on this shelf right now." />
    </section>
  );
}

export default function FilmsPage() {
  const router = useRouter();
  const params = useSearchParams();
  const [booted, setBooted] = useState(false);
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);

  // Read-once, hydration-safe: URL is the addressable state — on mount, replay
  // the q + page it describes. Back, refresh and shared links restore results.
  useEffect(() => {
    const q = params.get("q") ?? "";
    const p = Math.max(1, Math.min(FILM_MAX_PAGE, Number(params.get("page")) || 1));
    setBooted(true);
    if (!q) return;
    setDraft(q);
    setQuery(q);
    setPage(p);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** URL is the addressable state: replace (no history spam) on each change. */
  const syncUrl = (q, p) => {
    const sp = new URLSearchParams();
    if (q) sp.set("q", q);
    if (p > 1) sp.set("page", String(p));
    router.replace(`/films${sp.toString() ? `?${sp}` : ""}`, { scroll: false });
  };

  const fetchSearch = useCallback((p) => searchFilms(query, { page: p }), [query, page]);

  const submit = (e) => {
    e?.preventDefault();
    const q = draft.trim();
    setQuery(q);
    setPage(1);
    syncUrl(q, 1);
  };

  const results = usePagedFilms(query ? fetchSearch : null);

  const loadMore = () => {
    const next = Math.min(FILM_MAX_PAGE, page + 1);
    setPage(next);
    syncUrl(query, next);
  };

  // When the URL page moves past 1 via loadMore, fetch that appended page.
  const didPageRef = useRef(1);
  useEffect(() => {
    if (!query) return;
    if (page > 1 && page !== didPageRef.current) {
      didPageRef.current = page;
      results.more();
    }
    if (page === 1) didPageRef.current = 1;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, query]);

  return (
    <main className="mx-auto max-w-6xl px-4 md:px-8 pt-6 md:pt-10" data-testid="films-page">
      <h1 className="mb-2 text-2xl font-bold tracking-tight md:text-3xl">Films</h1>
      <p className="mb-6 text-sm text-zinc-500">Public-domain films from archive.org&apos;s curated movie collections.</p>
      <p role="note" className="-mt-4 mb-6 text-xs text-zinc-600" data-testid="films-source-note">
        Playback opens on archive.org: Pharos keeps no copy of any film and adds no metadata of its own.
      </p>

      <form
        role="search"
        onSubmit={submit}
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
          <FilmList list={results} emptyTitle={`No films found for “${query}”.`} emptyHint="Only lawfully public films from the curated collections are listed." />
        </section>
      )}

      {FILM_SHELVES.map((s) => <Shelf key={s.id} shelf={s} />)}
    </main>
  );
}
