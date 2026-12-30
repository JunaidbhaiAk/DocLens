import { cn } from "@/lib/utils";

export type InspectorTab = "sources" | "scope" | "checks";

interface InspectorHeaderProps {
  tab: InspectorTab;
  onSelectTab: (tab: InspectorTab) => void;
  sourceCount: number;
  activeScopeCount: number;
}

export function InspectorHeader({
  tab,
  onSelectTab,
  sourceCount,
  activeScopeCount,
}: InspectorHeaderProps) {
  const tabs: Array<{ id: InspectorTab; label: string; count?: number }> = [
    { id: "sources", label: "Sources", count: sourceCount },
    { id: "scope", label: "In scope", count: activeScopeCount },
    { id: "checks", label: "Checks" },
  ];

  return (
    <div className="border-b border-border px-4 pt-3 pb-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <p className="text-[13.5px] font-semibold text-foreground">Chat context</p>
          <span className="rounded-full bg-highlight px-2 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums text-foreground">
            {activeScopeCount} on
          </span>
        </div>
        {sourceCount > 1 && tab === "sources" ? (
          <span className="text-[11px] text-muted-foreground">
            <kbd className="rounded border border-border-strong bg-card px-1 font-mono text-[10px]">
              [
            </kbd>{" "}
            <kbd className="rounded border border-border-strong bg-card px-1 font-mono text-[10px]">
              ]
            </kbd>
          </span>
        ) : null}
      </div>

      <div
        role="tablist"
        aria-label="Context inspector views"
        className="mt-2.5 grid grid-cols-3 gap-1 rounded-[10px] border border-border bg-muted/60 p-1"
      >
        {tabs.map((item) => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onSelectTab(item.id)}
              className={cn(
                "flex h-7 items-center justify-center gap-1.5 rounded-[7px] text-xs transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                active
                  ? "bg-card font-semibold text-foreground shadow-pill"
                  : "font-medium text-muted-foreground hover:text-foreground",
              )}
            >
              <span>{item.label}</span>
              {item.count !== undefined && item.count > 0 ? (
                <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground">
                  {item.count}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}
