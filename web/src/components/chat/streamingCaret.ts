interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

const CARET_CONTAINERS = new Set([
  "ul", "ol", "li", "blockquote", "table", "thead", "tbody", "tr", "td", "th",
  "p", "pre", "code", "h1", "h2", "h3", "h4", "h5", "h6",
]);

function isBlank(node: HastNode): boolean {
  return node.type === "text" && !node.value?.trim();
}

/** Rehype plugin: puts the blinking caret right after the last word, however deeply it is nested. */
export function rehypeStreamingCaret() {
  return (tree: HastNode) => {
    let parent = tree;
    for (;;) {
      const last = parent.children?.findLast((child) => !isBlank(child));
      if (last?.type !== "element" || !CARET_CONTAINERS.has(last.tagName ?? "")) break;
      parent = last;
    }
    parent.children?.push({
      type: "element",
      tagName: "span",
      properties: {
        ariaHidden: "true",
        className: ["animate-caret", "ml-0.5", "inline-block", "h-4", "w-1", "align-middle", "bg-brand"],
      },
      children: [],
    });
  };
}
