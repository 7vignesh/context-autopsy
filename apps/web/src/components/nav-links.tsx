"use client";

import clsx from "clsx";
import Link from "next/link";
import { usePathname } from "next/navigation";

const ITEMS = [
  { href: "/investigations", label: "Investigations" },
  { href: "/benchmarks", label: "Benchmarks" },
  { href: "/guards", label: "Guard analysis" },
] as const;

export function NavLinks() {
  const pathname = usePathname();
  return (
    <nav aria-label="Primary" className="-mb-px flex gap-1 overflow-x-auto">
      {ITEMS.map((item) => {
        const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={clsx(
              "relative whitespace-nowrap px-2.5 py-2.5 text-[13px] transition-colors",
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
