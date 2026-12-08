"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { SHELVES } from "@/lib/catalog";
import { startWarmup } from "@/lib/catalogwarm";
import { applyCulturalCanon } from "@/lib/culture";
import Icon from "@/components/Icon";
import PharosMark from "@/components/PharosMark";
import Manifesto from "@/components/Manifesto";
import FeedbackDialog from "@/components/FeedbackDialog";
import P2PStatus from "@/components/P2PStatus";
import RateLimitBanner from "@/components/RateLimitBanner";
import { bootNotifications } from "@/lib/notify";

const NAV = [
  { href: "/", icon: "home", label: "Home" },
  { href: "/search", icon: "search", label: "Search" },
  { href: "/library", icon: "library", label: "Library" },
  { href: "/podcast", icon: "podcast", label: "Podcast" },
  { href: "/books", icon: "book", label: "Books" },
  { href: "/films", icon: "film", label: "Films" },
];

/**
 * Navigation shell — tabs per the spec (YT Music pattern #1):
 * mobile: fixed bottom tabs (Home / Search / Library / Podcast / Books / Films);
 * desktop: sidebar. The active tab carries aria-current="page".
 * The player lives in the root (island iframe + NowPlayingBar) and keeps
 * playing across page transitions — all internal navigation must use
 * next/link, never <a href>, or a full reload would re-mount the shell.
 */
export default function AppShell({ children }) {
  const pathname = usePathname();
  // P2P catalog warm-up: quiet background population of cross-references for
  // top artists; the badge shows the community catalog growing live.
  const [warm, setWarm] = useState({ artist: null, done: 0, total: 0 });
  useEffect(() => {
    let cancelled = false;
    // Badge resume: the counter starts from the catalog ALREADY on this
    // device (cached crossref records), not from 0 — a reload is a resume,
    // not a restart. Live progress is added on top as the warm-up runs.
    try {
      const mapped = Object.keys(localStorage).filter((k) => k.startsWith("pf.store.crossref:v2:")).length;
      if (mapped > 0 && !cancelled) setWarm({ artist: null, done: mapped, total: mapped });
    } catch {}
    // CULTURAL CANON first: the warm-up (canonNames) and every ranking read
    // the active canon table — the user's own culture must be merged before
    // any proposal is computed (cultural canon, not a global one).
    applyCulturalCanon();
    const kick = () => {
      if (cancelled) return;
      startWarmup({
        batch: 4,
        gapMs: 30_000,
        onProgress: (info) => { if (!cancelled) setWarm(info); },
      });
    };
    // Idle start: never compete with first paint on low-end devices.
    const t = setTimeout(kick, 15_000);
    return () => { cancelled = true; clearTimeout(t); };
  }, []);

  // PWA installable: register the service worker, then — ONLY if the user
  // opted in (pf.notify) — the no-server new-episode check-on-open + the
  // worker-side periodicSync snapshot. Never prompts: see lib/notify.js.
  // The build-update notice is non-looping: at most ONE banner per new build
  // version (state-guarded in lib/notify.js watchForUpdates).
  const [updateNotice, setUpdateNotice] = useState(false);
  useEffect(() => {
    let cancelled = false;
    import("@/lib/notify").then((m) => {
      if (cancelled) return;
      m.onUpdateNotice(() => setUpdateNotice(true));
      m.bootNotifications();
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  // Shared ranker consensus: adopt stronger community evidence on boot,
  // publish our own aggregate after each local training cycle.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const fb = await import("@/lib/feedback");
        fb.trainFromFeedback();
        if (!cancelled) await fb.adoptRankerConsensus();
        if (!cancelled) await fb.publishRankerConsensus();
        // F3: share the per-version aggregates (same P2P consensus layer).
        if (!cancelled) await fb.publishVersionConsensus();
        // Community listening chart: flush any unpublished local artist plays.
        if (!cancelled) await fb.publishArtistListens();
      } catch {}
    })();
    return () => { cancelled = true; };
  }, []);

  /** Active = exact match (tabs are distinct routes, no anchors). */
  const isActive = (href) => (href === "/" ? pathname === "/" : pathname.startsWith(href));

  // Community feedback dialog (owner request): in-app bug reports +
  // suggestions, stored locally + on the P2P catalog (lib/userfeedback.js).
  const [feedbackOpen, setFeedbackOpen] = useState(false);

  return (
    <div className="min-h-screen">
      {/* Desktop sidebar */}
      <aside className="hidden md:flex fixed inset-y-0 left-0 w-60 flex-col bg-zinc-950 border-r border-zinc-800/60 px-4 py-6 z-30">
        <Link href="/" className="flex items-center gap-2.5 px-2 mb-8">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-600/15">
            <PharosMark className="h-6 w-6" />
          </span>
          <span className="text-lg font-bold tracking-tight">
            Phar<span className="text-emerald-500">os</span>
          </span>
        </Link>

        <nav className="space-y-1">
          {NAV.map((item) => {
            const active = isActive(item.href);
            return (
              <Link
                key={item.label}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
                  active ? "bg-zinc-800/70 text-white" : "text-zinc-400 hover:text-white hover:bg-zinc-900"
                }`}
              >
                <Icon name={item.icon} className="h-5 w-5" />
                {item.label}
              </Link>
            );
          })}
        </nav>

        <div className="mt-8">
          <p className="px-3 mb-2 text-[11px] font-semibold uppercase tracking-widest text-zinc-600">Genres</p>
          <nav className="space-y-0.5">
            {SHELVES.slice(0, 6).map((s) => (
              <Link
                key={s.id}
                href={`/#shelf-${s.id}`}
                className="block rounded-lg px-3 py-1.5 text-sm text-zinc-500 hover:text-emerald-400 transition-colors"
              >
                {s.label}
              </Link>
            ))}
          </nav>
        </div>

        <button
          type="button"
          onClick={() => setFeedbackOpen(true)}
          className="mt-8 flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-zinc-400 transition-colors hover:bg-zinc-900 hover:text-white"
        >
          <Icon name="note" className="h-5 w-5" />
          Report an issue
        </button>

        {/* P2P status: right under the feedback entry — quiet, text-free
            (three dots light up as network → peers → shared DB advance). */}
        <div className="mt-1 flex items-center justify-end px-3 py-1">
          <P2PStatus />
        </div>

        <p className="mt-auto flex items-center gap-2 px-3 text-[11px] leading-relaxed text-zinc-700">
          <span>A lighthouse for public culture · archive.org + open sources · zero servers</span>
          <Manifesto align="left" />
          {warm.done > 0 && (
            <span className="mt-2 flex items-center gap-1.5 text-[10px] text-emerald-500/80">
              <span className="inline-block h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" aria-hidden="true" />
              {/* #28: honest label — until P2P replication is verified
                  browser-to-browser, this counter describes the LOCAL catalog. */}
              Local catalog: {warm.done} artists mapped, growing
              {warm.artist ? ` · ${warm.artist}` : ""}
            </span>
          )}
        </p>
      </aside>

      {/* Content */}
      <div className="md:pl-60 pb-40 md:pb-28">
        {/* Truthful upstream rate-limit state (429/Retry-After from the
            provider) — rendered on every page, silent when not limited. */}
        <RateLimitBanner />
        {children}
      </div>

      {/* Build-update notice — appears at most once per new build version
          (lib/notify.js), flat style, honest text, never a prompt loop. */}
      {updateNotice && (
        <div
          role="status"
          data-pharos-update-notice="1"
          className="fixed bottom-16 md:bottom-6 inset-x-0 z-40 flex items-center justify-center gap-4 px-4"
        >
          <div className="flex items-center gap-3 rounded-lg border border-zinc-800 bg-zinc-950 px-4 py-2 text-xs text-zinc-300">
            <span>Pharos has been updated to a new build.</span>
            <button
              type="button"
              onClick={() => {
                // Promote the waiting worker BEFORE the reload so the new
                // build actually takes control and purges the old caches.
                try {
                  navigator.serviceWorker?.getRegistration().then((r) => {
                    r?.waiting?.postMessage({ type: "pharos:skip-waiting" });
                  }).catch(() => {});
                } catch {}
                location.reload();
              }}
              className="rounded-md bg-emerald-500/90 px-2.5 py-1 text-[11px] font-semibold text-zinc-950 hover:bg-emerald-400"
            >
              Reload
            </button>
            <button
              type="button"
              onClick={() => setUpdateNotice(false)}
              className="text-[11px] text-zinc-500 hover:text-zinc-300"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Mobile bottom nav */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 z-30 flex border-t border-zinc-800/80 bg-zinc-950/95 backdrop-blur">
        {NAV.map((item) => (
          <Link
            key={item.label}
            href={item.href}
            aria-current={isActive(item.href) ? "page" : undefined}
            className={`flex flex-1 flex-col items-center gap-1 py-2.5 text-[10px] font-medium transition-colors ${
              isActive(item.href) ? "text-white" : "text-zinc-400 hover:text-white"
            }`}
          >
            <Icon name={item.icon} className="h-5 w-5" />
            {item.label}
          </Link>
        ))}
        {/* Report entry point on mobile too: the sidebar (desktop-only) is
            hidden here, so the bottom nav carries the same control. A <button>
            — not a Link — so opening the dialog never navigates or reloads the
            shell (the player island iframe and any playing audio survive). */}
        <button
          type="button"
          onClick={() => setFeedbackOpen(true)}
          aria-haspopup="dialog"
          className="flex flex-1 flex-col items-center gap-1 py-2.5 text-[10px] font-medium text-zinc-400 transition-colors hover:text-white"
        >
          <Icon name="note" className="h-5 w-5" />
          Report
        </button>
      </nav>

      <FeedbackDialog open={feedbackOpen} onClose={() => setFeedbackOpen(false)} page={pathname} />
    </div>
  );
}
