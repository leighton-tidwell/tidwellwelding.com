import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import { GeistSerif } from "geist/font/serif";
import type { ReactNode } from "react";

/* The console's faces, from Vercel's `geist` package, which wraps each file in
   next/font/local, so Next self-hosts and preloads them like any next/font.
   - Geist for text.
   - Geist Mono for record numbers and the drawing-style labels.
   - Geist Serif only for page titles.
   The package is used instead of next/font/google because Google Fonts has no
   Geist Serif. */
export default function AdminLayout({ children }: { children: ReactNode }) {
  return (
    <div
      className={`${GeistSans.variable} ${GeistMono.variable} ${GeistSerif.variable}`}
    >
      {children}
    </div>
  );
}
