"use client";

import { useState } from "react";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type InferUITools, type UIMessage } from "ai";
import type { tools } from "@/lib/tools";

// Matches the sources metadata and the tools used by the route.
type ChatMessage = UIMessage<{ sources?: string[] }, never, InferUITools<typeof tools>>;

const TOOL_MESSAGES: Record<string, string> = {
  "tool-checkAvailability": "Checking available times...",
  "tool-searchDocs": "Looking up clinic information...",
  "tool-bookAppointment": "Booking your appointment...",
};

// "2026-12-11" -> "Friday 11 December"
function formatDay(date: string) {
  return new Date(`${date}T12:00`).toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
}

export default function Page() {
  const { messages, sendMessage, status, error } = useChat<ChatMessage>({
    transport: new DefaultChatTransport({ api: "/api/chat" }),
  });
  const [input, setInput] = useState("");

  const busy = status === "submitted" || status === "streaming";

  return (
    <main style={{ maxWidth: 640, margin: "0 auto", padding: 24, fontFamily: "sans-serif" }}>
      <h1>ClearView Optical</h1>
      <p>Ask about opening hours, bookings, exam prices, glasses or contact lenses.</p>

      <div>
        {messages.map((message) => {
          const sources = message.metadata?.sources ?? [];
          return (
            <div key={message.id} style={{ margin: "16px 0" }}>
              <strong>{message.role === "user" ? "You" : "ClearView"}:</strong>{" "}
              {message.parts.map((part, i) => {
                if (part.type === "text") return <span key={i}>{part.text}</span>;

                // A tool part with no output yet means the tool is still running.
                if (
                  busy &&
                  "state" in part &&
                  (part.state === "input-streaming" || part.state === "input-available")
                ) {
                  return (
                    <div key={i} style={{ fontSize: 13, color: "#888", margin: "4px 0" }}>
                      {TOOL_MESSAGES[part.type]}
                    </div>
                  );
                }

                if (
                  part.type === "tool-bookAppointment" &&
                  part.state === "output-available" &&
                  part.output.success
                ) {
                  const { date, time, type, customerName } = part.output.booking;
                  return (
                    <div key={i} style={{ border: "1px solid #ccc", padding: 12, margin: "8px 0" }}>
                      <strong>Booking confirmed</strong>
                      <div>Day: {formatDay(date)}</div>
                      <div>Time: {time}</div>
                      <div>Type: {type}</div>
                      <div>Name: {customerName}</div>
                    </div>
                  );
                }

                return null;
              })}
              {message.role === "assistant" && sources.length > 0 && (
                <div style={{ fontSize: 12, color: "#666", marginTop: 4 }}>
                  Sources: {sources.join(", ")}
                </div>
              )}
            </div>
          );
        })}

        {status === "submitted" && <p style={{ color: "#666" }}>Thinking...</p>}
        {error && <p style={{ color: "#b00020" }}>The AI is busy right now. Please try again in a minute.</p>}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (input.trim() && !busy) {
            sendMessage({ text: input });
            setInput("");
          }
        }}
        style={{ display: "flex", gap: 8, marginTop: 16 }}
      >
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          disabled={busy}
          placeholder="Type your question..."
          style={{ flex: 1, padding: 8 }}
        />
        <button type="submit" disabled={busy}>
          Send
        </button>
      </form>
    </main>
  );
}
