"use client";

import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { buildCalendarDownloadUrl } from "@/lib/keyDates";

interface AddToCalendarDialogProps {
  open: boolean;
  today: string;
  onOpenChange: (open: boolean) => void;
}

export function AddToCalendarDialog({
  open,
  today,
  onOpenChange,
}: AddToCalendarDialogProps) {
  const downloadUrl = buildCalendarDownloadUrl(today);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add to calendar</DialogTitle>
          <DialogDescription>
            Download a calendar file for your exact dates from today on.
          </DialogDescription>
        </DialogHeader>

        <ul className="list-disc space-y-2 pl-5 text-[13px] leading-relaxed text-foreground">
          <li>DocLens cannot remove these events from your calendar later.</li>
          <li>Dates are for the current document versions.</li>
          <li>Each event has a reminder 7 days before. Some calendar apps ignore it.</li>
        </ul>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button asChild variant="brand">
            <a
              href={downloadUrl}
              download="doclens-key-dates.ics"
              onClick={() => onOpenChange(false)}
            >
              <Download aria-hidden="true" className="size-4" />
              Download .ics
            </a>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
