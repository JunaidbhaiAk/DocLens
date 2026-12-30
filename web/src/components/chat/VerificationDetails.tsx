import type { CitationDto, FlaggedNumberItem } from "@/lib/types";

export function VerificationDetails({
  items,
  citationByMarker,
  onSelectCitation,
}: {
  items: FlaggedNumberItem[];
  citationByMarker: Map<number, CitationDto>;
  onSelectCitation: (citation: CitationDto) => void;
}) {
  return (
    <ul className="studio-view space-y-2 rounded-[12px] border border-warn/30 bg-warn-soft/40 p-3 font-sans text-xs">
      {items.map((item, idx) => {
        const firstMarker = item.citationMarkers[0];
        const targetCit =
          firstMarker !== undefined ? citationByMarker.get(firstMarker) : undefined;
        return (
          <li key={`${item.raw}-${idx}`} className="space-y-0.5">
            <p>
              <span className="font-semibold text-warn">{item.raw}</span>
              <span className="text-foreground">{` ${item.reason}`}</span>
              {targetCit ? (
                <button
                  type="button"
                  onClick={() => onSelectCitation(targetCit)}
                  className="ml-2 text-brand-strong hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  Show source
                </button>
              ) : null}
            </p>
            <p className="truncate text-muted-foreground">{item.excerpt}</p>
          </li>
        );
      })}
    </ul>
  );
}
