"use client";

import { useCallback, useEffect, useState } from "react";
import { isEpisodeSaved, listSavedEpisodes, saveEpisode } from "@/lib/subscribe";

const LISTEN_LATER_CHANGED = "pf:listen-later-changed";

/** Save an episode without involving the player. The visible state always
 * comes back from pf.listenLater, never from an optimistic click. */
export default function ListenLaterButton({ episode, showTitle, showImage, className = "" }) {
  const feedUrl = episode?.feedUrl;
  const guid = episode?.guid;
  const [saved, setSaved] = useState(false);
  const [status, setStatus] = useState("");

  const refresh = useCallback(() => {
    setSaved(Boolean(feedUrl && guid && isEpisodeSaved(feedUrl, guid)));
  }, [feedUrl, guid]);

  useEffect(() => {
    refresh();
    const onStorage = (event) => {
      if (event.key === "pf.listenLater" || event.key === null) refresh();
    };
    const onFocus = () => refresh();
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", onFocus);
    window.addEventListener(LISTEN_LATER_CHANGED, refresh);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener(LISTEN_LATER_CHANGED, refresh);
    };
  }, [refresh]);

  const save = () => {
    setStatus("");
    saveEpisode(episode, showTitle, showImage);
    // Read the persisted records back: a resolved click is not proof that
    // storage accepted the write (private mode, quota, or invalid episode).
    const expectedTitle = showTitle ?? episode?.showTitle ?? "";
    const expectedImage = showImage ?? episode?.showImage ?? null;
    const persisted = listSavedEpisodes().some((item) =>
      item.feedUrl === feedUrl && item.guid === guid &&
      item.showTitle === expectedTitle && item.showImage === expectedImage);
    setSaved(persisted);
    if (persisted) {
      window.dispatchEvent(new Event(LISTEN_LATER_CHANGED));
    } else {
      setStatus("Could not save this episode. Please try again.");
    }
  };

  const label = saved ? "Saved" : "Save for later";
  return (
    <span className={`inline-flex shrink-0 flex-col items-start gap-1 ${className}`}>
      <button
        type="button"
        onClick={save}
        aria-pressed={saved}
        aria-label={`${label}: ${episode?.title ?? "episode"}`}
        className={`rounded-full border px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
          saved
            ? "border-emerald-600 bg-emerald-600/15 text-emerald-400"
            : "border-zinc-700 text-zinc-300 hover:border-zinc-500 hover:text-white"
        }`}
      >
        {label}
      </button>
      {status && <span role="status" className="max-w-48 text-[11px] text-amber-400">{status}</span>}
    </span>
  );
}
