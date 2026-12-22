"use client";

import { useRef } from "react";
import { flushSync } from "react-dom";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { formatDateOnly } from "@/lib/keyDates";
import type { KeyDateDto } from "@/lib/types";
import { DayEvents } from "./DayList";
import { CardDateLine, EventCard } from "./EventCard";
import type { CalendarEvents } from "./events";
import type { useEventCard } from "./useEventCard";

interface EventCardHostProps {
  card: ReturnType<typeof useEventCard>;
  events: CalendarEvents;
  today: string;
  isPhone: boolean;
  onViewSource: (item: KeyDateDto) => void;
}

interface CardView {
  date: string;
  items: KeyDateDto[];
  item: KeyDateDto | null;
  lastId: string | null;
  fromList: boolean;
}

/** Null when nothing is open, or when a rescan removed what was open. */
function resolveCard({ card, events }: EventCardHostProps): CardView | null {
  const { target } = card;
  if (!target) return null;
  const items = events.byDate.get(target.date) ?? [];
  const item = items.find((entry) => entry.id === target.itemId) ?? null;
  if (items.length === 0 || (target.itemId !== null && !item)) return null;
  return { ...target, items, item };
}

/** Popover beside the event on wide screens, bottom sheet on phones; same content in both. */
export function EventCardHost(props: EventCardHostProps) {
  const { card, today, isPhone } = props;
  const view = resolveCard(props);
  // The closing animation still needs something to show.
  const lastView = useRef(view);
  if (view) lastView.current = view;
  const shown = lastView.current;

  const viewSource = (item: KeyDateDto) => {
    // Close first and focus the event: the source panel returns focus to whatever had it.
    card.handedOff.current = true;
    flushSync(card.close);
    card.anchorRef.current?.focus();
    props.onViewSource(item);
  };

  const returnFocus = (event: Event) => {
    event.preventDefault();
    if (card.handedOff.current) return;
    const anchor = card.anchorRef.current;
    if (anchor?.isConnected) anchor.focus();
    else document.querySelector<HTMLElement>('[data-calendar] [tabindex="0"]')?.focus();
  };

  const label = shown ? (shown.item?.title ?? `Dates on ${formatDateOnly(shown.date, "long")}`) : "";
  const body = shown ? (
    <div className="space-y-3">
      <div className={isPhone ? "pr-8" : undefined}>
        <CardDateLine date={shown.date} today={today} />
      </div>
      {shown.item ? (
        <EventCard item={shown.item} onBack={shown.fromList ? card.back : null} onViewSource={viewSource} />
      ) : (
        <DayEvents
          items={shown.items}
          past={shown.date < today}
          focusId={shown.lastId}
          onChoose={(item) => card.choose(item.id)}
        />
      )}
    </div>
  ) : null;
  const onOpenChange = (open: boolean) => !open && card.close();

  if (isPhone) {
    return (
      <Sheet open={view !== null} onOpenChange={onOpenChange}>
        <SheetContent
          side="bottom"
          aria-describedby={undefined}
          onCloseAutoFocus={returnFocus}
          className="max-h-[85dvh] overflow-y-auto rounded-t-[14px] p-5"
        >
          <SheetTitle className="sr-only">{label}</SheetTitle>
          {body}
        </SheetContent>
      </Sheet>
    );
  }

  return (
    <Popover modal open={view !== null} onOpenChange={onOpenChange}>
      <PopoverAnchor virtualRef={card.anchorRef as React.RefObject<HTMLElement>} />
      <PopoverContent
        align="start"
        collisionPadding={12}
        aria-label={label}
        onCloseAutoFocus={returnFocus}
        className="max-h-(--radix-popover-content-available-height) w-[22rem] max-w-[calc(100vw-1.5rem)] overflow-y-auto"
      >
        {body}
      </PopoverContent>
    </Popover>
  );
}
