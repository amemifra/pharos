"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { fetchFilm, FilmsError } from "@/lib/films";
import SurfaceState from "@/components/SurfaceState";

/**
 * /films/detail/?id=<archive id> — one film's real metadata and inline
 * playback of its playable files (archive.org).
 *
 * Static export: the id travels in the query string (no dynamic segment, no
 * server), read client-side via useSearchParams inside a Suspense boundary.
 * Every field archive.org did not return is shown as "Unknown", never filled
 * in. Playback is a native <video> on the first playable file (video/mp4
 * preferred); the remaining playable files are offered as format choices.
 * Restricted/lending items are refused with an honest error state — no video
 * element and no file links. The player island is untouched.
 */

const UNKNOWN = "Unknown";

/** Human messages per FilmsError code (lib/films.js). */
const ERROR_TITLES = {
  not_found: "Film not found.",
  restricted: "This film is not publicly available — it is lending-only or access-restricted on archive.org, so it cannot be played here.",
  rate_limited: "archive.org is rate limiting requests — try again shortly.",
  network: "archive.org could not be reached.",
  http: "archive.org returned an error.",
  parse: "archive.org returned an unreadable response.",
};

/** Bytes → "1.2 MB"; null → "size unknown". */
function formatSize(bytes) {
  if (!Number.isFinite(bytes)) return "size unknown";
  const units = ["B", "KB", "MB", "GB"];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${i === 0 ? v : v.toFixed(1)} ${units[i]}`;
}

/** One metadata row; null/empty values render the literal "Unknown". */
function Field({ label, value }) {
  const empty = value == null || value === "" || (Array.isArray(value) && value.length === 0);
  return (
    <div className="flex gap-3 py-1.5 text-sm">
      <dt className="w-28 shrink-0 text-zinc-500">{label}</dt>
      <dd className={empty ? "text-zinc-600 italic" : "text-zinc-200"}>
        {empty ? UNKNOWN : Array.isArray(value) ? value.join(", ") : String(value)}
      </dd>
    </div>
  );
}

function DetailSkeleton() {
  return (
    <div className="flex w-full flex-col gap-6 md:flex-row">
      <div className="aspect-video w-full shrink-0 animate-pulse rounded-lg bg-zinc-900 md:w-96" />
      <div className="flex-1 space-y-3">
        <div className="h-7 w-2/3 animate-pulse rounded bg-zinc-900" />
        <div className="h-4 w-1/3 animate-pulse rounded bg-zinc-900" />
        <div className="h-4 w-1/2 animate-pulse rounded bg-zinc-900" />
      </div>
    </div>
  );
}

function FilmDetailInner() {
  const id = useSearchParams().get("id");
  const [state, setState] = useState(id ? "loading" : "empty");
  const [film, setFilm] = useState(null);
  const [error, setError] = useState(null);
  const [posterOk, setPosterOk] = useState(true);
  const [selected, setSelected] = useState(0);

  const load = useCallback(async (signal) => {
    if (!id) { setState("empty"); return; }
    setState("loading");
    setError(null);
    try {
      const detail = await fetchFilm(id);
      if (signal?.cancelled) return;
      setFilm(detail);
      setPosterOk(true);
      setSelected(0);
      setState("ready");
    } catch (e) {
      if (signal?.cancelled) return;
      setError(e);
      setState("error");
    }
  }, [id]);

  useEffect(() => {
    const signal = { cancelled: false };
    load(signal);
    return () => { signal.cancelled = true; };
  }, [load]);

  const playable = film?.files ?? [];
  const current = playable[selected] ?? null;

  return (
    <main className="mx-auto max-w-4xl px-4 md:px-8 pt-6 md:pt-10" data-testid="film-detail">
      <Link href="/films" className="mb-6 inline-flex items-center gap-1 text-sm text-zinc-400 hover:text-emerald-400 transition-colors">
        Back to films
      </Link>

      <div data-testid="film-detail-state" data-state={state}>
        {state === "loading" && <SurfaceState state="loading" skeleton={<DetailSkeleton />} />}
        {state === "empty" && (
          <SurfaceState
            state="empty"
            title="No film selected."
            hint="Open a film from the catalogue to see its details."
            emptyAction={{ label: "Browse films", href: "/films" }}
          />
        )}
        {state === "error" && (
          <SurfaceState
            state="error"
            title={ERROR_TITLES[error?.code] ?? "Could not load this film."}
            hint={error?.code === "rate_limited" && error?.retryAfter != null
              ? `${error.message} — archive.org asks you to retry after ${error.retryAfter} second${error.retryAfter === 1 ? "" : "s"}.`
              : error?.message}
            onRetry={error?.code === "not_found" || error?.code === "restricted" ? undefined : () => load()}
          />
        )}
        {state === "ready" && film && (
          <article className="flex flex-col gap-6">
            {current ? (
              <video
                key={current.url}
                controls
                preload="metadata"
                poster={posterOk ? film.posterUrl : undefined}
                onError={() => setPosterOk(false)}
                data-testid="film-video"
                className="aspect-video w-full rounded-lg bg-black"
              >
                <source src={current.url} type={current.mimeType} />
                Your browser cannot play this video.
              </video>
            ) : (
              posterOk && (
                <img
                  src={film.posterUrl}
                  alt={film.title ? `Poster of ${film.title}` : "Film poster"}
                  loading="lazy"
                  decoding="async"
                  onError={() => setPosterOk(false)}
                  className="aspect-video w-full rounded-lg bg-zinc-900 object-cover"
                />
              )
            )}

            <div className="min-w-0 flex-1">
              <h1 className="text-2xl font-bold tracking-tight md:text-3xl">{film.title ?? "Untitled (unknown title)"}</h1>
              <p className="mt-1 text-sm text-zinc-400">{film.director ?? UNKNOWN}</p>

              <dl className="mt-6 divide-y divide-zinc-800/60">
                <Field label="Director" value={film.director} />
                <Field label="Cast" value={film.cast} />
                <Field label="Year" value={film.year} />
                <Field label="Runtime" value={film.runtime} />
                {film.downloads == null ? null : <Field label="Downloads" value={film.downloads.toLocaleString()} />}
              </dl>

              <section className="mt-8">
                <h2 className="mb-3 text-xs font-semibold uppercase tracking-widest text-zinc-600">Play</h2>
                {playable.length === 0 ? (
                  <p className="text-sm text-zinc-500">
                    No playable video file is listed for this item — use the archive.org details page below.
                  </p>
                ) : (
                  <ul data-testid="film-formats" className="divide-y divide-zinc-800/60 rounded-xl bg-zinc-900/50">
                    {playable.map((f, i) => (
                      <li key={f.name}>
                        <button
                          type="button"
                          onClick={() => setSelected(i)}
                          aria-pressed={i === selected}
                          className={`flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm transition-colors ${i === selected ? "bg-zinc-800/60" : "hover:bg-zinc-800/60"}`}
                        >
                          <span className="w-32 shrink-0 font-medium text-emerald-400">{f.format}</span>
                          <span className="min-w-0 flex-1 truncate text-zinc-300">{f.name}</span>
                          <span className="shrink-0 tabular-nums text-xs text-zinc-500">{formatSize(f.size)}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <a
                  href={film.detailsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-4 inline-flex items-center gap-2 rounded-full border border-zinc-700 px-4 py-2 text-sm font-medium text-zinc-200 hover:border-emerald-600 hover:text-emerald-400 transition-colors"
                >
                  View on archive.org
                </a>
              </section>

              <section className="mt-8">
                <h2 className="mb-3 text-xs font-semibold uppercase tracking-widest text-zinc-600">Description</h2>
                <p className={`whitespace-pre-line text-sm leading-relaxed ${film.description ? "text-zinc-300" : "italic text-zinc-600"}`}>
                  {film.description ?? UNKNOWN}
                </p>
              </section>
            </div>
          </article>
        )}
      </div>
    </main>
  );
}

/**
 * Static export wrapper: useSearchParams() requires a Suspense boundary
 * during prerender (Next.js requirement for output: "export").
 */
export default function FilmDetailPage() {
  return (
    <Suspense fallback={<main className="mx-auto max-w-4xl px-4 py-10" data-testid="film-detail"><p className="text-sm text-zinc-500">Loading…</p></main>}>
      <FilmDetailInner />
    </Suspense>
  );
}
