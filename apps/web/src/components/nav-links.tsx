"use client";

import clsx from "clsx";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

const ITEMS = [
  { href: "/investigations", label: "Investigations" },
  { href: "/benchmarks", label: "Benchmarks" },
  { href: "/guards", label: "Guard analysis" },
] as const;

export function NavLinks() {
  const pathname = usePathname();
  // The static 404 document is rendered once for every missing URL, so a path-dependent
  // aria-current on first render would not match it during hydration. Apply it after mount.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return (
    <nav aria-label="Primary" className="-mb-px flex gap-0.5 overflow-x-auto sm:gap-1">
      {ITEMS.map((item) => {
        const active = mounted && (pathname === item.href || pathname.startsWith(`${item.href}/`));
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={clsx(
              "relative whitespace-nowrap px-2 py-2.5 text-[12px] transition-colors sm:px-2.5 sm:text-[13px]",
              active ? "text-ink" : "text-mute hover:text-ink",
            )}
          >
            {item.label}
            {active ? (
              <span className="absolute inset-x-2.5 bottom-0 h-px bg-accent" aria-hidden="true" />
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}
