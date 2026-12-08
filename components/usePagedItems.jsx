"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * usePagedItems — paged list state over one stable adapter call.
 * Shared by the /books and /films catalogue pages: page 1 replaces the list,
 * later pages append with dedupe by `id`, and a failed "load more" keeps the
 * cards already shown while reporting the error.
 *
 * @param {((page: number) => Promise<{items: {id: string}[], page: number, hasMore: boolean, total: number}>) | null} fetchPage
 *   Stable per key; null disables the list (resets to idle).
 */
export default function usePagedItems(fetchPage) {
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
        const seen = new Set(page === 1 ? [] : s.items.map((b) => b.id));
        const fresh = r.items.filter((b) => (seen.has(b.id) ? false : (seen.add(b.id), true)));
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
