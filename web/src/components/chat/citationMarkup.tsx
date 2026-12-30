import { Children, cloneElement, isValidElement, type ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { FlaggedNumberItem } from "@/lib/types";

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function markInlineNumbers(
  text: string,
  unambiguousByRaw: Map<string, FlaggedNumberItem>,
  keyPrefix: string,
): ReactNode {
  if (unambiguousByRaw.size === 0) {
    return text;
  }

  const sortedTokens = Array.from(unambiguousByRaw.keys()).sort((a, b) => b.length - a.length);
  const pattern = new RegExp(
    `(?<!\\d)(${sortedTokens.map(escapeRegExp).join("|")})(?!\\d)`,
    "g",
  );

  const out: ReactNode[] = [];
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let pieceIdx = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIdx) {
      out.push(text.slice(lastIdx, match.index));
    }
    const token = match[0];
    const item = unambiguousByRaw.get(token);
    if (item) {
      out.push(
        <Tooltip key={`${keyPrefix}-flag-${pieceIdx++}`}>
          <TooltipTrigger asChild>
            <span
              tabIndex={0}
              className="cursor-help underline decoration-warn decoration-wavy decoration-2 underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {token}
            </span>
          </TooltipTrigger>
          <TooltipContent side="top" className="max-w-xs text-xs">
            {item.reason}
          </TooltipContent>
        </Tooltip>,
      );
    } else {
      out.push(token);
    }
    lastIdx = match.index + token.length;
  }

  if (lastIdx === 0) return text;
  if (lastIdx < text.length) out.push(text.slice(lastIdx));
  return out;
}

/** Replaces `[n]` markers and flagged numbers inside rendered Markdown text. */
export function injectCitationsAndFlags(
  node: ReactNode,
  renderMarker: (marker: number, key: string) => ReactNode,
  unambiguousByRaw: Map<string, FlaggedNumberItem>,
): ReactNode {
  return Children.map(node, (child, cIdx) => {
    if (typeof child === "string") {
      const parts = child.split(/(\[\d+\])/g);
      return parts.map((part, idx) => {
        const match = /^\[(\d+)\]$/.exec(part);
        if (!match || !match[1]) {
          return markInlineNumbers(part, unambiguousByRaw, `${cIdx}-${idx}`);
        }
        const marker = Number(match[1]);
        return renderMarker(marker, `${marker}-${idx}`);
      });
    }

    if (isValidElement<{ children?: ReactNode }>(child) && child.props.children !== undefined) {
      return cloneElement(child, {
        ...child.props,
        children: injectCitationsAndFlags(child.props.children, renderMarker, unambiguousByRaw),
      });
    }

    return child;
  });
}
