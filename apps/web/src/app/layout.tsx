import type { Metadata, Viewport } from "next";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import { connection } from "next/server";
import type { ReactNode } from "react";
import { AppShell } from "@/components/app-shell";
import { getDataSource } from "@/lib/data/index.js";
import { isStaticExport } from "@/lib/static-export";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Context Autopsy", template: "%s · Context Autopsy" },
  description:
    "A forensic debugger for AI coding-agent context failures: what the agent received, what failed, and what changed when the context did.",
};

export const viewport: Viewport = { colorScheme: "dark", themeColor: "#0e0e10" };

export default async function RootLayout({ children }: { children: ReactNode }) {
  // The server build reads its data source per request so local mode reflects the database then.
  // A static GitHub Pages export is generated once from the committed public-demo dataset.
  if (!isStaticExport(process.env)) await connection();
  const source = await getDataSource();
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body>
        <AppShell info={source.info()}>{children}</AppShell>
      </body>
    </html>
  );
}
