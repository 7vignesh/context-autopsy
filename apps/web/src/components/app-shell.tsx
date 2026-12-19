import { GitBranch } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import type { SourceInfo } from "@/lib/data/index.js";
import { dateText } from "@/lib/format";
import { Wordmark } from "./brand";
import { NavLinks } from "./nav-links";
import { Pill } from "./ui";

export const REPO_URL = "https://github.com/7vignesh/context-autopsy";

/** The frame around every page: brand, navigation, evidence mode, and a consistent page width. */
export function AppShell({ info, children }: { info: SourceInfo; children: ReactNode }) {
  return (
    <>
      <a
        href="#main"
        tabIndex={0}
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded focus:bg-raised focus:px-3 focus:py-2 focus:text-ink"
      >
        Skip to content
      </a>
      <header className="sticky top-0 z-30 border-b border-line bg-bg/95 backdrop-blur-sm">
        <div className="mx-auto flex w-full max-w-[1180px] flex-wrap items-center justify-between gap-x-6 px-4 pt-2 sm:flex-nowrap sm:px-6 sm:pt-0">
          <div className="flex items-center gap-7">
            <Link
              href="/"
              aria-label="Context Autopsy, open the featured investigation"
              className="py-3"
            >
              <Wordmark />
            </Link>
            <div className="hidden sm:block">
              <NavLinks />
            </div>
          </div>
          <div className="flex items-center gap-3">
            <Pill tone={info.mode === "demo" ? "accent" : "neutral"} title={info.note}>
              <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
              {info.mode === "demo" ? "Demo data" : "Local database"}
              <span className="text-faint">·</span>
              {info.mode === "demo" ? "SIMULATED" : "read-only"}
            </Pill>
            <a
              href={REPO_URL}
              target="_blank"
              rel="noreferrer noopener"
              className="flex items-center gap-1.5 text-[13px] text-mute hover:text-ink"
            >
              <GitBranch size={15} aria-hidden="true" />
              <span className="hidden md:inline">GitHub</span>
              <span className="sr-only md:hidden">GitHub repository</span>
            </a>
          </div>
          <div className="-mx-1 w-full border-t border-line sm:hidden">
            <NavLinks />
          </div>
        </div>
      </header>
      <main id="main" className="mx-auto w-full max-w-[1180px] px-4 pb-16 pt-6 sm:px-6">
        {children}
      </main>
      <footer className="mx-auto w-full max-w-[1180px] border-t border-line px-4 py-5 text-[12px] text-faint sm:px-6">
        {info.note}
        {info.generatedAt === null ? null : <> Dataset generated {dateText(info.generatedAt)}.</>}
      </footer>
    </>
  );
}
