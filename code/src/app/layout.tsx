import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
import { headers } from "next/headers";
import { Inter } from "next/font/google";
import { Toaster } from "sonner";
import { NoticeToaster } from "@/components/notice-toaster";
import { SwUpdateBanner } from "@/components/sw-update-banner";
import "./globals.css";

// Brand font, self-hosted at build time (no runtime fetch — Workers-safe).
// globals.css maps Tailwind's `font-sans` to this variable.
const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });

export const viewport: Viewport = {
  // BuPOS teal — matches --surface-accent so the mobile browser
  // chrome + PWA splash tint with the brand colour.
  themeColor: "#0f766e",
};

export const metadata: Metadata = {
  metadataBase: new URL("https://basicuniformpos.com"),
  title: {
    default: "BasicUniformPOS",
    template: "%s | BasicUniformPOS",
  },
  description: "Web-first retail POS for casualwear and uniform stores.",
  alternates: {
    canonical: "/",
  },
  openGraph: {
    title: "BasicUniformPOS",
    description: "Web-first retail POS for casualwear and uniform stores.",
    url: "/",
    siteName: "BasicUniformPOS",
    type: "website",
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
  },
  icons: {
    apple: "/icon-192.png",
  },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html
      lang="en"
      className={`${inter.variable} h-full bg-[var(--surface-app)] text-[var(--text-primary)] antialiased`}
    >
      <head>
        {/*
          R35-P7: FOUC elimination — apply the POS theme class before paint.
          Before this, `register-console-client.tsx` flipped the class in a
          `useEffect` that runs after hydration. A user with the "dark" theme
          saved saw ~200-400ms of light-mode flash on every cold render
          (hard reload of /register, tab reopen, offline re-launch).
          Reading localStorage in a blocking <head> script + mutating
          documentElement classList pre-paint is the standard fix.
          Wrapped in try/catch because localStorage throws in Safari
          private mode. The nonce passes the strict CSP set by the
          edge middleware. Also resolves the register F-key legend
          visibility (bp-fkeys-on, LAY-2 t_24e2933a) BEFORE first paint —
          component-level effect/iife variants fail the strict CSP
          nonce or shift after paint (0.0012 CLS measured).
        */}
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{
            __html:
              "(function(){try{var t=localStorage.getItem('pos-theme');" +
              "if(t==='dark'){document.documentElement.classList.add('dark');}" +
              "else if(t==='high-contrast'){document.documentElement.setAttribute('data-theme','high-contrast');}" +
              "var f=localStorage.getItem('bp_register_show_fkeys');" +
              "if(f==='on'){document.documentElement.classList.add('bp-fkeys-on');}" +
              "}catch(e){}})();",
          }}
        />
      </head>
      <body className="min-h-full font-sans">
        {children}
        <Toaster richColors />
        <Suspense>
          <NoticeToaster />
        </Suspense>
        {/* R40-7: new-SW banner so users explicitly opt into an update
            rather than a `skipWaiting` takeover mid-session. */}
        <SwUpdateBanner />
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{
            __html: `if('serviceWorker' in navigator){navigator.serviceWorker.register('/sw.js').catch(()=>{})}`,
          }}
        />
      </body>
    </html>
  );
}
