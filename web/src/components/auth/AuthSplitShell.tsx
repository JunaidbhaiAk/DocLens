"use client";

import { FileCode2, FileText, Lock, Moon, Sun } from "lucide-react";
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

function BrandMark() {
  return (
    <span
      aria-hidden="true"
      className="inline-block h-[18px] w-3 shrink-0 -skew-x-[14deg] rounded-[3px] bg-brand"
    />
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
        className="relative hidden flex-col justify-between overflow-hidden border-r border-border bg-sidebar p-10 lg:flex"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-[0.4] dark:opacity-[0.2]"
          style={{
            backgroundImage:
              "linear-gradient(to right, var(--border) 1px, transparent 1px), linear-gradient(to bottom, var(--border) 1px, transparent 1px)",
            backgroundSize: "44px 44px",
            maskImage: "radial-gradient(ellipse 85% 75% at 50% 45%, black 35%, transparent 100%)",
          }}
        />

        <div className="relative z-10 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <BrandMark />
            <span className="text-[17px] font-bold tracking-tight text-foreground">DocLens</span>
          </div>
          <span className="text-xs font-medium text-muted-foreground">Private workspace</span>
        </div>

        <div className="relative z-10 my-auto max-w-lg space-y-6">
          <div className="space-y-2">
            <h2 className="font-serif text-[30px] font-medium leading-[1.18] tracking-[-0.02em] text-foreground">
              Answers you can check on the page.
            </h2>
            <p className="text-sm leading-relaxed text-muted-foreground">
              Organize manuals, policies, and notes into folders. Search across them and inspect
              every highlighted line directly in the source document.
            </p>
          </div>

          <div className="overflow-hidden rounded-[14px] border border-border bg-card shadow-sheet">
            <div className="flex items-center justify-between border-b border-border bg-muted/60 px-4 py-2 text-xs text-muted-foreground">
              <span className="truncate font-medium text-foreground">
                Policies / Benefits &amp; Leave
              </span>
              <span className="font-mono text-[11px] tabular-nums">2 docs</span>
            </div>

            <div className="space-y-4 p-4">
              <p className="font-sans text-[15px] font-semibold text-foreground">
                What is the annual leave and carryover rule?
              </p>

              <p className="font-serif text-[16px] leading-[1.65] text-foreground">
                Full-time employees receive <strong>15 days</strong> of annual leave per year{" "}
                <span className="inline-flex items-center rounded-[4px] bg-highlight px-1.5 py-0.5 font-sans text-xs font-semibold text-foreground">
                  [1]
                </span>
                , with up to <strong>5 unused days</strong> carrying into Q1{" "}
                <span className="inline-flex items-center rounded-[4px] bg-highlight px-1.5 py-0.5 font-sans text-xs font-semibold text-foreground">
                  [2]
                </span>
                .
              </p>

              <div className="rounded-[6px] border border-border bg-sheet p-3 shadow-sheet">
                <div className="mb-2 flex items-center justify-between text-xs text-muted-foreground">
                  <span className="flex items-center gap-1.5 font-medium text-foreground">
                    <FileText className="size-3.5 text-brand-strong" />
                    Benefits Handbook
                  </span>
                  <span className="font-mono text-[11px] tabular-nums">Page 2 · v2</span>
                </div>
                <p className="rounded-[6px] border border-brand/30 bg-highlight px-2.5 py-1.5 font-serif text-[13px] leading-relaxed text-foreground">
                  Full-time employees accrue 15 days of paid annual leave each calendar year.
                </p>
                <div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
                  <FileCode2 className="size-3.5" />
                  <span>acme leave policy · Sec 3</span>
                </div>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-4 border-t border-border pt-5">
            <div>
              <p className="text-[13px] font-semibold text-foreground">Scoped</p>
              <p className="mt-0.5 text-xs text-muted-foreground">Folder &amp; doc isolation</p>
            </div>
            <div>
              <p className="text-[13px] font-semibold text-foreground">Verified</p>
              <p className="mt-0.5 text-xs text-muted-foreground">Numbers &amp; PDF highlights</p>
            </div>
            <div>
              <p className="text-[13px] font-semibold text-foreground">Versioned</p>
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
          <div className="flex items-center gap-2.5 lg:invisible">
            <BrandMark />
            <span className="text-[17px] font-bold tracking-tight text-foreground">DocLens</span>
          </div>

          <div className="flex items-center gap-3">
            <span className="text-[13px] text-muted-foreground">
              {switchPrompt}{" "}
              <Link
                href={switchHref}
                className="font-semibold text-brand-strong transition-colors duration-[120ms] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {switchLabel}
              </Link>
            </span>

            {mounted ? (
              <button
                type="button"
                aria-label="Toggle theme"
                onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
                className="flex size-8 items-center justify-center rounded-[10px] border border-border bg-card text-muted-foreground transition-colors duration-[120ms] hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
          <h1 className="font-serif text-[26px] font-medium tracking-[-0.02em] text-foreground">
            {title}
          </h1>
          {children}
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Lock className="size-3.5 shrink-0" />
            <span>Your documents stay private to your account.</span>
          </p>
        </div>

        <div className="text-center text-xs text-muted-foreground lg:text-left">
          Private document retrieval workspace
        </div>
      </section>
    </main>
  );
}
