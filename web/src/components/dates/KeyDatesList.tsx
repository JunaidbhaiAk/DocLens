"use client";

import type { GroupedKeyDates } from "@/lib/keyDates";
import type { KeyDateDto } from "@/lib/types";
import { KeyDateGroup } from "./KeyDateGroup";

interface KeyDatesListProps {
  grouped: GroupedKeyDates;
  onSelectItem: (item: KeyDateDto) => void;
}

export function KeyDatesList({ grouped, onSelectItem }: KeyDatesListProps) {
  return (
    <div className="space-y-6">
      <KeyDateGroup
        id="dates-next-30"
        title="Next 30 days"
        entries={grouped.next30}
        onSelectItem={onSelectItem}
      />
      <KeyDateGroup
        id="dates-later"
        title="Later"
        entries={grouped.later}
        onSelectItem={onSelectItem}
      />
      <KeyDateGroup
        id="dates-undated"
        title="No exact date"
        entries={grouped.undated.map((item) => ({ item, daysLeft: null }))}
        onSelectItem={onSelectItem}
      />
      <KeyDateGroup
        id="dates-past"
        title="Past"
        entries={grouped.past}
        collapsible
        defaultOpen={false}
        onSelectItem={onSelectItem}
      />
    </div>
  );
}
