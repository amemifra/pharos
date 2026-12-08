"use client";

import Link from "next/link";
import { useState } from "react";

/**
 * FilmCard — one dense catalogue entry (poster, title, director, year, runtime).
 * Shows only what archive.org returned: unknown title/director/year are
 * labelled "Unknown", never filled in. Internal navigation via next/link so
 * the shell (and the player island) is never re-mounted.
 *
 * @param {{ film: { id: string, title: string|null, director: string|null, year: number|null, runtime: string|null } }} props
 */
export default function FilmCard({ film }) {
  const [posterOk, setPosterOk] = useState(true);
  const title = film.title ?? "Untitled (unknown title)";
  return (
    <Link
      href={`/films/detail/?id=${encodeURIComponent(film.id)}`}
      data-testid="film-card"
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
          {film.director ?? "Unknown director"}
        </span>
        <span className="mt-0.5 block text-xs text-zinc-500">
          {film.year ?? "Year unknown"}
          {film.runtime ? ` · ${film.runtime}` : ""}
        </span>
      </span>
    </Link>
  );
}
