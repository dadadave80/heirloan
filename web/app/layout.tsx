import "./global.css";
import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Heirloan",
  description: "Sponsor-backed credit for agents on Hedera testnet.",
};

export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="en"><body><a className="skip" href="#main">Skip to main content</a>{children}</body></html>;
}
