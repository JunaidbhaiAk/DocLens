import { StreamingMarkdown } from "@/components/chat/AnswerMarkdown";
import { ChatSteps } from "@/components/chat/ChatSteps";
import type { SseStatusPayload } from "@/lib/types";

export function StreamingAnswer({ text, steps }: { text: string; steps: SseStatusPayload[] }) {
  return (
    <div className="studio-view mt-4 space-y-2">
      <ChatSteps steps={steps} />
      {text.length > 0 ? <StreamingMarkdown content={text} /> : null}
    </div>
  );
}
