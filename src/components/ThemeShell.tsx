"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import type { Theme } from "@/lib/themes";

interface ThemeShellProps {
  projectThemes: Record<string, Theme>;
  children: ReactNode;
}

/**
 * Wraps the whole page (nav + main + footer) and tags it with the theme for the
 * current route, so every colour / font token can be driven from CSS. Resolved
 * from the pathname during SSR too, so there is no flash on first paint.
 */
export default function ThemeShell({ projectThemes, children }: ThemeShellProps) {
  const pathname = usePathname() ?? "/";
  const match = pathname.match(/^\/projects\/([^/]+)/);
  const theme: Theme = (match && projectThemes[decodeURIComponent(match[1])]) || "paper";
  const page = pathname === "/" ? "home" : match ? "project" : "page";

  return (
    <div className="theme-root" data-theme={theme} data-page={page}>
      {children}
    </div>
  );
}
