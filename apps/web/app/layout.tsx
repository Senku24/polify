import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Market Analyzer",
  description: "Research a Polymarket or Kalshi contract and evaluate both sides at executable prices.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
