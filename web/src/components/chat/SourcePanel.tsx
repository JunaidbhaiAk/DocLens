"use client";

import { useRef } from "react";
import { SourceDetail } from "@/components/chat/SourceDetail";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import type { CitationDto } from "@/lib/types";

export { DesktopProofPane } from "@/components/chat/DesktopProofPane";
export { SourceDetail };

interface SourcePanelProps {
  citation: CitationDto | null;
  titleLabel?: string;
  showInlinePdf?: boolean;
  onClose: () => void;
  onOpenPdf: (citation: CitationDto) => void;
}

export function SourcePanel({
  citation,
  titleLabel,
  showInlinePdf = false,
  onClose,
  onOpenPdf,
}: SourcePanelProps) {
  // The sheet has no Radix trigger, so Radix has nowhere to return focus to on close.
  const openerRef = useRef<HTMLElement | null>(null);

  return (
    <Sheet open={citation !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="right"
        className="flex w-full flex-col p-0 sm:max-w-lg"
        onOpenAutoFocus={() => {
          openerRef.current =
            document.activeElement instanceof HTMLElement ? document.activeElement : null;
        }}
        onCloseAutoFocus={(event) => {
          const opener = openerRef.current;
          if (!opener?.isConnected) return;
          event.preventDefault();
          opener.focus();
        }}
      >
        <SheetHeader className="border-b border-border px-6 py-4">
          <SheetTitle className="text-[13px] font-semibold text-muted-foreground">
            {titleLabel ?? `Source [${citation?.marker}]`}
          </SheetTitle>
        </SheetHeader>

        {!citation ? null : (
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <div className="p-6">
              <SourceDetail
                citation={citation}
                showInlinePdf={showInlinePdf}
                onOpenPdf={onOpenPdf}
              />
            </div>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
