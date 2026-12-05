import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "Leppy",
  description: "Leppy is FreshyMart's operations assistant. It lives in your texts.",
  robots: { index: false },
  icons: { icon: "/leppy-avatar.jpg", apple: "/leppy-avatar.jpg" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f5f9f4" },
    { media: "(prefers-color-scheme: dark)", color: "#0e1410" },
  ],
};

export default function RootLayout({ children }: { readonly children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <link rel="preload" href="/fonts/AlloVariableFriendly.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
      </head>
      <body>{children}</body>
    </html>
  );
}
