"use client";

import { FileCode2, FileText, Moon, Sun } from "lucide-react";
import Link from "next/link";
import { useTheme } from "next-themes";
import { useEffect, useState, type ReactNode } from "react";

interface AuthSplitShellProps {
  title: string;
  switchPrompt: string;
  switchLabel: string;
  switchHref: string;
  children: ReactNode;
}

function BrandGlyph() {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      className="size-4 shrink-0 text-foreground"
    >
      <rect x="2.5" y="2.5" width="15" height="15" rx="3" stroke="currentColor" strokeWidth="1.6" />
      <circle cx="10" cy="10" r="3" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

export function AuthSplitShell({
  title,
  switchPrompt,
  switchLabel,
  switchHref,
  children,
}: AuthSplitShellProps) {
  const { resolvedTheme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  return (
    <main className="grid min-h-screen bg-background lg:grid-cols-2">
      <section
        aria-label="Product overview"
        className="relative hidden flex-col justify-between overflow-hidden border-r border-border bg-zinc-50 p-10 dark:bg-zinc-950 lg:flex"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-[0.45] dark:opacity-[0.22]"
          style={{
            backgroundImage:
              "linear-gradient(to right, var(--border) 1px, transparent 1px), linear-gradient(to bottom, var(--border) 1px, transparent 1px)",
            backgroundSize: "44px 44px",
            maskImage: "radial-gradient(ellipse 85% 75% at 50% 45%, black 35%, transparent 100%)",
          }}
        />

        <div className="relative z-10 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <BrandGlyph />
            <span className="text-[14px] font-semibold tracking-tight text-foreground">
              DocLens
            </span>
          </div>
          <span className="font-mono text-xs text-muted-foreground">PRIVATE WORKSPACE</span>
        </div>

        <div className="relative z-10 my-auto max-w-lg space-y-6">
          <div className="space-y-2">
            <h2 className="text-2xl font-semibold tracking-tight text-foreground">
              Answers pinned to the exact passage.
            </h2>
            <p className="text-sm leading-relaxed text-muted-foreground">
              Organize manuals, policies, and notes into folders. Search semantically and verify
              every line against the underlying page.
            </p>
          </div>

          <div className="overflow-hidden rounded-lg border border-border bg-background shadow-xs">
            <div className="flex items-center justify-between border-b border-border bg-muted/40 px-3.5 py-2 text-xs text-muted-foreground">
              <span className="truncate font-medium text-foreground">
                Policies / Benefits &amp; Leave
              </span>
              <span className="font-mono text-[11px] tabular-nums">2 docs</span>
            </div>

            <div className="space-y-4 p-4">
              <div className="flex justify-end">
                <div className="rounded-lg bg-primary px-3 py-1.5 text-[13px] text-primary-foreground">
                  What is the annual leave and carryover rule?
                </div>
              </div>

              <div className="space-y-2 text-[13px] leading-relaxed text-foreground">
                <p>
                  Full-time employees receive <strong>15 days</strong> of annual leave per year{" "}
                  <span className="inline-flex items-center rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-[11px] font-medium text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300">
                    [1]
                  </span>
                  , with up to <strong>5 unused days</strong> carrying into Q1{" "}
                  <span className="inline-flex items-center rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-[11px] font-medium text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300">
                    [2]
                  </span>
                  .
                </p>
              </div>

              <div className="overflow-hidden rounded-md border border-border bg-card">
                <div className="divide-y divide-border">
                  <div className="flex h-9 items-center justify-between gap-3 px-3 text-xs">
                    <span className="flex min-w-0 items-center gap-2">
                      <FileText className="size-3.5 shrink-0 text-red-500 dark:text-red-400" />
                      <span className="truncate font-medium text-foreground">
                        Benefits Handbook
                      </span>
                    </span>
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                      PDF · v2 · p.1
                    </span>
                  </div>
                  <div className="flex h-9 items-center justify-between gap-3 px-3 text-xs">
                    <span className="flex min-w-0 items-center gap-2">
                      <FileCode2 className="size-3.5 shrink-0 text-zinc-500 dark:text-zinc-400" />
                      <span className="truncate font-medium text-foreground">
                        acme leave policy
                      </span>
                    </span>
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                      MD · v2 · Sec 3
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-4 border-t border-border pt-5">
            <div>
              <p className="text-[13px] font-medium text-foreground">Scoped</p>
              <p className="mt-0.5 text-xs text-muted-foreground">Folder &amp; doc isolation</p>
            </div>
            <div>
              <p className="text-[13px] font-medium text-foreground">Cited</p>
              <p className="mt-0.5 text-xs text-muted-foreground">Verbatim passage sheet</p>
            </div>
            <div>
              <p className="text-[13px] font-medium text-foreground">Versioned</p>
              <p className="mt-0.5 text-xs text-muted-foreground">Atomic v2 swaps</p>
            </div>
          </div>
        </div>

        <div className="relative z-10 flex items-center justify-between text-xs text-muted-foreground">
          <span>PDF · DOCX · MD · TXT</span>
          <span className="font-mono tabular-nums">pgvector + FTS</span>
        </div>
      </section>

      <section className="flex flex-col justify-between p-6 sm:p-10">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 lg:invisible">
            <BrandGlyph />
            <span className="text-[14px] font-semibold tracking-tight text-foreground">
              DocLens
            </span>
          </div>

          <div className="flex items-center gap-3">
            <span className="text-[13px] text-muted-foreground">
              {switchPrompt}{" "}
              <Link
                href={switchHref}
                className="font-medium text-indigo-600 transition-colors duration-[120ms] hover:underline dark:text-indigo-400"
              >
                {switchLabel}
              </Link>
            </span>

            {mounted ? (
              <button
                type="button"
                aria-label="Toggle theme"
                onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
                className="flex size-8 items-center justify-center rounded-md border border-border text-muted-foreground transition-colors duration-[120ms] hover:bg-zinc-100 hover:text-foreground dark:hover:bg-zinc-800/60"
              >
                {resolvedTheme === "dark" ? (
                  <Sun className="size-3.5" />
                ) : (
                  <Moon className="size-3.5" />
                )}
              </button>
            ) : null}
          </div>
        </div>

        <div className="mx-auto w-full max-w-[340px] space-y-6">
          <h1 className="text-xl font-semibold tracking-tight text-foreground">{title}</h1>
          {children}
        </div>

        <div className="text-center text-xs text-muted-foreground lg:text-left">
          Private document retrieval workspace
        </div>
      </section>
    </main>
  );
}
