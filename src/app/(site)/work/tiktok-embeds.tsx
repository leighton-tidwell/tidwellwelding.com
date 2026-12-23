"use client";

import type { CSSProperties } from "react";
import { useEffect, useRef, useState } from "react";
import { TIKTOK_URL } from "@/lib/business";

// Real TikTok players on purpose: viewers play the clip on the card, and the
// player's Like, Comment, Share and profile links open the post on TikTok in
// a new tab. Each tile is TikTok's own player page in an iframe, mounted
// only when the row nears the viewport (or after 4 seconds), so the players
// are not requested with the first paint.
//
// We frame the player directly instead of loading TikTok's embed.js: that
// script fetches a second file from a TikTok CDN path that began returning
// 404, which left all three tiles as bare links. A plain iframe has no loader
// to break, and it keeps third-party script out of our own page.
const EMBEDS = [
  { id: "7470163669494566186", title: "Pipeline weld in a tight spot" },
  { id: "7253502143955471658", title: "Heavy wall pipe practice" },
  { id: "7343271323164069166", title: "Back at it on some 12 in" },
] as const;

// rel=0 asks the player not to line up other accounts' videos when ours ends.
const playerUrl = (id: string) =>
  `https://www.tiktok.com/player/v1/${id}?description=1&music_info=1&rel=0`;
const postUrl = (id: string) => `${TIKTOK_URL}/video/${id}`;

// What the player gets: scripts, its own tiktok.com origin (allow-same-origin
// gives a cross-origin frame its own cookies and storage, never ours), new
// tabs for the Like / Comment / Share links, and allow-presentation for
// casting. No top-navigation and no forms, so the frame can never move or
// replace our page. tiktok-embeds.test.tsx pins this exact list.
const PLAYER_SANDBOX =
  "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-presentation";

// The player is a 9:16 portrait column, at most 325px wide; the chamfered
// plate frames it instead of cropping it, so every button stays tappable.
const plateStyle: CSSProperties = {
  background: "#0d0e0f",
  border: "1px solid rgba(255,255,255,.1)",
  borderTop: "3px solid #c90314",
  clipPath:
    "polygon(12px 0, 100% 0, 100% calc(100% - 12px), calc(100% - 12px) 100%, 0 100%, 0 12px)",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: 10,
};

// One box for the placeholder and the player, so nothing below the row moves
// when the players mount.
const tileStyle: CSSProperties = {
  maxWidth: 325,
  width: "100%",
  aspectRatio: "9 / 16",
  background: "#050505",
};

export default function TikTokEmbeds() {
  const wallRef = useRef<HTMLDivElement | null>(null);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    if (mounted) return;
    const wall = wallRef.current;
    if (!wall) return;

    let cancelled = false;
    const show = () => {
      if (!cancelled) setMounted(true);
    };

    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          show();
          io.disconnect();
        }
      },
      { rootMargin: "600px" },
    );
    io.observe(wall);
    const idle = window.setTimeout(show, 4000);
    return () => {
      cancelled = true;
      io.disconnect();
      window.clearTimeout(idle);
    };
  }, [mounted]);

  return (
    <div ref={wallRef} className="tt-wall">
      {/* A column is at most as wide as the page, so the row never makes the
          page scroll sideways. The plate's padding is here, not inline, so
          narrow phones can trim it and give the player the room. */}
      <style>{`
        .tt-wall{display:grid;gap:20px;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr))}
        .tt-plate{padding:20px 16px 16px}
        @media (max-width:359px){.tt-plate{padding:20px 8px 16px}}
      `}</style>
      {EMBEDS.map((e) => (
        <div key={e.id} className="tt-plate" style={plateStyle}>
          {mounted ? (
            // A content security policy added later has to allow this frame:
            // frame-src https://www.tiktok.com
            <iframe
              src={playerUrl(e.id)}
              title={`${e.title} — TikTok video`}
              sandbox={PLAYER_SANDBOX}
              allow="encrypted-media; fullscreen; picture-in-picture"
              referrerPolicy="strict-origin-when-cross-origin"
              loading="lazy"
              style={{ ...tileStyle, border: 0, display: "block" }}
            />
          ) : (
            <div
              aria-hidden="true"
              style={{
                ...tileStyle,
                display: "grid",
                placeItems: "center",
                fontFamily: "var(--font-mono)",
                fontSize: 11,
                letterSpacing: "0.16em",
                textTransform: "uppercase",
                color: "rgba(255,255,255,.55)",
              }}
            >
              Loading the feed…
            </div>
          )}
          {/* Always there, so the post is reachable before the player
              mounts and when TikTok is blocked or slow. */}
          <a
            target="_blank"
            rel="noopener noreferrer"
            href={postUrl(e.id)}
            // As wide as the player, and tall enough to tap.
            style={{
              width: "100%",
              maxWidth: tileStyle.maxWidth,
              minHeight: 44,
              padding: "6px 0",
              fontFamily: "var(--font-mono)",
              fontSize: 12,
              letterSpacing: "0.12em",
              textTransform: "uppercase",
              color: "rgba(255,255,255,.6)",
            }}
          >
            {e.title} — watch on TikTok
            <span className="sr-only"> (opens a new tab)</span>
          </a>
        </div>
      ))}
    </div>
  );
}
