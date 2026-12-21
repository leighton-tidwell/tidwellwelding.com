"use client";

import type { CSSProperties } from "react";
import { useEffect, useRef, useState } from "react";

// Real TikTok players on purpose: viewers can play, like, comment, and
// follow @__tdaddy__ from the card. Each tile is TikTok's own player page in
// an iframe, mounted lazily so it never touches the LCP path.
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

const playerUrl = (id: string) =>
  `https://www.tiktok.com/player/v1/${id}?description=1&music_info=1`;
const postUrl = (id: string) =>
  `https://www.tiktok.com/@__tdaddy__/video/${id}`;

// The least the player needs: its own scripts and cookies, and new tabs for
// the Like / Comment / Share links. No top-navigation and no forms, so the
// frame can never move or replace our page.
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
  padding: "20px 16px 16px",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: 10,
  minHeight: 620,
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
      {/* Columns never drop below the player's 288px floor plus plate
          padding, or the page scrolls sideways. */}
      <style>{`
        .tt-wall{display:grid;gap:20px;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr))}
        .tt-plate{overflow-x:auto}
        @media (max-width:359px){.tt-plate{padding-left:8px;padding-right:8px;align-items:flex-start}}
      `}</style>
      {EMBEDS.map((e) => (
        <div key={e.id} className="tt-plate" style={plateStyle}>
          {mounted ? (
            <>
              <iframe
                src={playerUrl(e.id)}
                title={`${e.title} — TikTok video`}
                sandbox={PLAYER_SANDBOX}
                allow="encrypted-media; fullscreen; picture-in-picture"
                referrerPolicy="strict-origin-when-cross-origin"
                style={{
                  maxWidth: 325,
                  minWidth: "min(288px, 100%)",
                  width: "100%",
                  aspectRatio: "9 / 16",
                  border: 0,
                  display: "block",
                  background: "#050505",
                }}
              />
              {/* Still reaches the post if TikTok is blocked or slow. */}
              <a
                target="_blank"
                rel="noopener noreferrer"
                href={postUrl(e.id)}
                style={{
                  fontFamily: "var(--font-mono)",
                  fontSize: 12,
                  letterSpacing: "0.12em",
                  textTransform: "uppercase",
                  color: "rgba(255,255,255,.6)",
                }}
              >
                {e.title} — watch on TikTok
              </a>
            </>
          ) : (
            <div
              aria-hidden="true"
              style={{
                width: "100%",
                maxWidth: 325,
                flex: 1,
                background: "#050505",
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
        </div>
      ))}
    </div>
  );
}
