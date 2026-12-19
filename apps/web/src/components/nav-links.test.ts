import { createElement } from "react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ pathname: "/investigations" }));

vi.mock("next/navigation", () => ({
  usePathname: () => state.pathname,
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: { href?: string; children?: ReactNode } & Record<string, unknown>) =>
    createElement("a", { href, ...rest }, children),
}));

import { NavLinks } from "./nav-links";

describe("primary navigation server rendering", () => {
  beforeEach(() => {
    state.pathname = "/investigations";
  });

  it("does not render pathname-dependent active state on the server", () => {
    const html = renderToStaticMarkup(createElement(NavLinks));
    for (const label of ["Investigations", "Benchmarks", "Guard analysis"])
      expect(html).toContain(label);
    // A static 404 document is reused for every missing pathname, so any server-rendered active
    // state would differ from the client pathname and fail hydration.
    expect(html).not.toContain('aria-current="page"');
    expect(html).not.toMatch(/ text-ink"/);
    expect(html).not.toContain("bg-accent");
  });
});
