"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePlayer } from "@/components/PlayerProvider";
import { thumbUrl } from "@/lib/archive";
import { detectCulture, setCulture, applyCulturalCanon, CULTURAL_CANON } from "@/lib/culture";
import { bigArt, isPlayable } from "@/lib/podcast";
import { episodesToTracks, listSavedEpisodes, markPlayed, playedInfo, resumeSeconds } from "@/lib/subscribe";
import AlbumCard from "@/components/AlbumCard";
import SurfaceState from "@/components/SurfaceState";
import Icon from "@/components/Icon";

const RECENT_KEY = "pf.recent";

const readRecent = () => {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]"); } catch { return []; }
};

const savedDate = (ms) => {
  if (!(Number(ms) > 0)) return "";
  const date = new Date(Number(ms));
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString();
};

const episodeDuration = (ms) => {
  if (!(Number(ms) > 0)) return "";
  const seconds = Math.round(Number(ms) / 1000);
  return seconds < 60 ? `${seconds} sec` : `${Math.round(seconds / 60)} min`;
};

/**
 * /library — saved + history (phase 2, spec §3.1).
 * Sections:
 *   - Play queue: the live island queue (jump to any track, "Playing Next" simplified)
 *   - Recently played: last 20 tracks started, from pf.recent (written by PlayerProvider)
 * No backend features: everything is localStorage + island state, per contract.
 */
export default function LibraryPage() {
  const { queue, index, current, playing, toggle, playQueue } = usePlayer();
  const [recent, setRecent] = useState([]);
  const [savedEpisodes, setSavedEpisodes] = useState([]);
  const [checking, setChecking] = useState(null);
  const [unavailable, setUnavailable] = useState({});

  useEffect(() => { setRecent(readRecent()); }, [current?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const refresh = () => setSavedEpisodes(listSavedEpisodes());
    refresh();
    const onStorage = (event) => {
      if (event.key === "pf.listenLater" || event.key === null) refresh();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", refresh);
    window.addEventListener("pf:listen-later-changed", refresh);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pf:listen-later-changed", refresh);
    };
  }, []);

  /** Jump to a queue position (island re-load + play). */
  const jumpTo = (i) => playQueue(queue, i);

  /** Play the retained episode, not a freshly fetched feed entry. */
  const playSaved = async (episode) => {
    const key = `${episode.feedUrl}:${episode.guid}`;
    if (checking) return;
    setChecking(key);
    setUnavailable((map) => ({ ...map, [key]: false }));
    try {
      if (!(await isPlayable(episode))) {
        setUnavailable((map) => ({ ...map, [key]: true }));
        return;
      }
      const resumeAt = resumeSeconds(playedInfo(episode.guid), episode.durationMs);
      markPlayed(episode.guid, resumeAt);
      playQueue(episodesToTracks([episode], episode.showImage ?? null), 0, { position: resumeAt });
    } finally {
      setChecking(null);
    }
  };

  return (
    <main className="mx-auto max-w-6xl px-4 md:px-8 pt-6 md:pt-10">
      <h1 className="mb-8 text-2xl font-bold tracking-tight md:text-3xl">Library</h1>

      {/* —— Listen later: retained pf.listenLater episodes, newest first —— */}
      <section className="mb-12" aria-label="Listen later">
        <h2 className="mb-3 text-xs font-semibold uppercase tracking-widest text-zinc-600">Listen later</h2>
        {savedEpisodes.length === 0 ? (
          <SurfaceState
            state="empty"
            title="No saved episodes yet."
            hint="Choose Save for later on a podcast episode and it will appear here."
            emptyAction={{ label: "Podcast", href: "/podcast" }}
          />
        ) : (
          <ol aria-label="Saved episodes" className="divide-y divide-zinc-800/60 rounded-xl bg-zinc-900/50">
            {savedEpisodes.map((episode) => {
              const key = `${episode.feedUrl}:${episode.guid}`;
              const showTitle = episode.showTitle || "Podcast show";
              const duration = episodeDuration(episode.durationMs);
              const date = savedDate(episode.savedAt);
              return (
                <li key={key} className="flex items-center gap-3 px-3 py-3">
                  <Link
                    href={`/podcast?url=${encodeURIComponent(episode.feedUrl)}`}
                    aria-label={`Open show: ${showTitle}`}
                    className="flex min-w-0 flex-1 items-center gap-3 rounded-lg hover:bg-zinc-800/60"
                  >
                    <span className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-zinc-800">
                      {episode.showImage ? (
                        /* eslint-disable-next-line @next/next/no-img-element */
                        <img
                          src={bigArt(episode.showImage) ?? episode.showImage}
                          alt={`${showTitle} artwork`}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <Icon name="podcast" className="h-7 w-7 text-zinc-600" />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{episode.title}</span>
                      <span className="block truncate text-xs text-zinc-500">{showTitle}</span>
                      <span className="mt-0.5 block text-xs text-zinc-600">
                        {date ? `Saved ${date}` : "Saved"}{duration ? ` · ${duration}` : ""}
                      </span>
                    </span>
                  </Link>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <button
                      type="button"
                      onClick={() => playSaved(episode)}
                      disabled={checking !== null}
                      aria-label={`Play saved episode: ${episode.title}`}
                      className="inline-flex items-center gap-2 rounded-full border border-zinc-700 px-3 py-1.5 text-xs font-semibold text-zinc-200 hover:border-emerald-500 hover:text-emerald-400 disabled:opacity-50"
                    >
                      <Icon name="play" className="h-3.5 w-3.5" />
                      {checking === key ? "Checking…" : "Play"}
                    </button>
                    {unavailable[key] && (
                      <span role="status" className="max-w-56 text-right text-[11px] text-amber-400">
                        Unavailable — restricted or could not be reached; nothing was queued.
                      </span>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </section>

      {/* —— Play queue —— */}
      <section className="mb-12">
        <h2 className="mb-3 text-xs font-semibold uppercase tracking-widest text-zinc-600">Play queue</h2>
        {queue.length === 0 ? (
          <SurfaceState
            state="empty"
            title="The queue is empty."
            hint="Play an album and it will show up here."
            emptyAction={{ label: "Search music", href: "/search" }}
          />
        ) : (
          <ol className="divide-y divide-zinc-800/60 rounded-xl bg-zinc-900/50">
            {queue.map((t, i) => {
              const isCurrent = i === index;
              return (
                <li key={`${t.id}-${i}`}>
                  <button
                    onClick={() => (isCurrent ? toggle() : jumpTo(i))}
                    className="flex w-full items-center gap-4 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-zinc-800/60"
                  >
                    <span className={`w-6 text-right text-xs tabular-nums ${isCurrent ? "text-emerald-400" : "text-zinc-600"}`}>
                      {isCurrent && playing ? <Icon name="pause" className="inline h-3.5 w-3.5" /> : i + 1}
                    </span>
                    <span className={`flex-1 truncate text-sm ${isCurrent ? "font-medium text-emerald-400" : ""}`}>{t.title}</span>
                    {t.__albumArtist && <span className="hidden truncate text-xs text-zinc-500 sm:block">{t.__albumArtist}</span>}
                  </button>
                </li>
              );
            })}
          </ol>
        )}
      </section>

      {/* —— Recently played —— */}
      <section className="mb-12">
        <h2 className="mb-3 text-xs font-semibold uppercase tracking-widest text-zinc-600">Recently played</h2>
        {recent.length === 0 ? (
          <SurfaceState state="empty" title="No history yet." hint="Albums you play are listed here (local only)." />
        ) : (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-5">
            {recent.map((e) => (
              <Link
                key={e.id}
                href={`/album?id=${encodeURIComponent(e.albumId)}&n=${encodeURIComponent(e.artist || "artist")}`}
                className="group flex items-center gap-3 rounded-xl bg-zinc-900 p-2.5 transition-colors hover:bg-zinc-800"
              >
                <div className="h-12 w-12 shrink-0 overflow-hidden rounded-md bg-zinc-800">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={thumbUrl(e.albumId)}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    className="h-full w-full object-cover"
                    onError={(ev) => { ev.currentTarget.style.opacity = 0.2; }}
                  />
                </div>
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{e.title}</p>
                  <p className="truncate text-xs text-zinc-500">{e.artist}</p>
                </div>
              </Link>
            ))}
          </div>
        )}
      </section>

      {/* —— Albums touched on this device (from history, deduped) —— */}
      {recent.length > 0 && (
        <section className="mb-12">
          <h2 className="mb-3 text-xs font-semibold uppercase tracking-widest text-zinc-600">Albums on this device</h2>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-5">
            {[...new Map(recent.map((e) => [e.albumId, e])).values()].slice(0, 10).map((e) => (
              <AlbumCard
                key={e.albumId}
                album={{ id: e.albumId, title: e.albumId.split("/").pop().replace(/[-_]/g, " "), artist: e.artist, quality: 3, downloads: 0 }}
              />
            ))}
          </div>
        </section>
      )}

      {/* —— Cultural canon (#30): the explicit choice wins over detection —
          setCulture was dead code; this small select wires it honestly. */}
      <CultureSelect />
    </main>
  );
}

/**
 * Cultural-canon selector (#30): the ranking prior (lib/culture.js) follows
 * the chosen canon; applies immediately (applyCulturalCanon) and persists
 * (pf.culture). Honest scope: this only re-ORDERS proposals, never invents
 * artists (anti-hallucination scope in lib/culture.js).
 */
function CultureSelect() {
  const [culture, setLocal] = useState(null);
  useEffect(() => { setLocal(detectCulture()); }, []);
  if (!culture) return null;
  const pick = (c) => {
    setCulture(c);
    applyCulturalCanon(c);
    setLocal(c);
  };
  return (
    <section className="mb-12">
      <h2 className="mb-3 text-xs font-semibold uppercase tracking-widest text-zinc-600">Cultural canon</h2>
      <label className="flex items-center gap-3 text-sm text-zinc-400">
        Weight suggestions by
        <select
          value={culture}
          onChange={(e) => pick(e.target.value)}
          className="rounded-full bg-zinc-900 border border-zinc-800 px-4 py-2 text-sm text-zinc-300"
          aria-label="Cultural canon"
        >
          {Object.keys(CULTURAL_CANON).map((c) => (
            <option key={c} value={c}>{c.toUpperCase()}</option>
          ))}
        </select>
      </label>
    </section>
  );
}
