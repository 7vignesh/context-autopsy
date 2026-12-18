import type { Metadata, Viewport } from "next";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import type { ReactNode } from "react";
import { AppShell } from "@/components/app-shell";
import { getDataSource } from "@/lib/data/index.js";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Context Autopsy", template: "%s · Context Autopsy" },
  description:
    "A forensic debugger for AI coding-agent context failures: what the agent received, what failed, and what changed when the context did.",
};

export const viewport: Viewport = { colorScheme: "dark", themeColor: "#0e0e10" };

// The data source depends on the server's environment, so pages are rendered per request.
export const dynamic = "force-dynamic";

export default async function RootLayout({ children }: { children: ReactNode }) {
  const source = await getDataSource();
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body>
        <AppShell info={source.info()}>{children}</AppShell>
      </body>
    </html>
  );
}
