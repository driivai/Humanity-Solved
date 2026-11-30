"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "./cn";

export interface NavItem {
  href: string;
  label: string;
  external?: boolean;
}

/** Header nav with aria-current on the active section. Scrolls horizontally on narrow phones. */
export function NavLinks({ items, className }: { items: NavItem[]; className?: string }) {
  const pathname = usePathname() ?? "/";
  return (
    <ul className={cn("no-scrollbar flex items-center overflow-x-auto", className)}>
      {items.map((item) => {
        const active = !item.external && (pathname === item.href || pathname.startsWith(`${item.href}/`));
        const cls = cn(
          "relative inline-flex min-h-11 items-center whitespace-nowrap rounded px-2.5 font-mono text-sm transition-colors",
          active ? "text-fg" : "text-muted hover:text-fg",
        );
        return (
          <li key={item.href}>
            {item.external ? (
              <a href={item.href} className={cls} rel="noopener noreferrer">
                {item.label}
              </a>
            ) : (
              <Link href={item.href} className={cls} aria-current={active ? "page" : undefined}>
                {item.label}
                {active && <span aria-hidden="true" className="absolute inset-x-2.5 bottom-1.5 h-px bg-primary" />}
              </Link>
            )}
          </li>
        );
      })}
    </ul>
  );
}
