// Folds a reply's stream events into a message list. Pure: the host keeps each live conversation with it, and the
// webview applies the same events to what it shows, so both always agree.
import type { Message, StreamEvent } from "./protocol";

/** Applies `event` to `messages` in place; a part for a message it does not hold is ignored. */
export function applyStreamEvent(messages: Message[], event: StreamEvent): void {
  if (event.type === "message") {
    messages.push(event.message);
    return;
  }
  const message = messages.find((m) => m.id === event.messageId);
  if (message) message.parts[event.index] = event.part;
}
