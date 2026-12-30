import type { MessageDto } from "@/lib/types";

interface RenderTurn {
  userMsg: MessageDto | null;
  assistantMsg: MessageDto | null;
}

/** Pairs USER + ASSISTANT turns and pulls re-asked turns directly below their original answer (FR6.2). */
export function orderTurns(
  messages: MessageDto[],
  messagesById: Map<string, MessageDto>,
): Array<RenderTurn & { isReask?: boolean }> {
  const rawTurns: RenderTurn[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]!;
    if (m.role === "USER") {
      const next = messages[i + 1];
      if (next && next.role === "ASSISTANT") {
        rawTurns.push({ userMsg: m, assistantMsg: next });
        i += 1;
      } else {
        rawTurns.push({ userMsg: m, assistantMsg: null });
      }
    } else {
      rawTurns.push({ userMsg: null, assistantMsg: m });
    }
  }

  const reaskChildrenByParent = new Map<string, RenderTurn[]>();
  const mainTurns: RenderTurn[] = [];
  for (const turn of rawTurns) {
    const parentId = turn.assistantMsg?.reaskedFromMessageId;
    if (parentId && messagesById.has(parentId)) {
      const list = reaskChildrenByParent.get(parentId) ?? [];
      list.push(turn);
      reaskChildrenByParent.set(parentId, list);
    } else {
      mainTurns.push(turn);
    }
  }

  const flattened: Array<RenderTurn & { isReask?: boolean }> = [];
  const appendWithChildren = (turn: RenderTurn, isReask = false) => {
    flattened.push({ ...turn, isReask });
    if (turn.assistantMsg) {
      const children = reaskChildrenByParent.get(turn.assistantMsg.id) ?? [];
      for (const child of children) {
        appendWithChildren(child, true);
      }
    }
  };
  for (const turn of mainTurns) {
    appendWithChildren(turn);
  }
  return flattened;
}
