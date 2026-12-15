import {
  convertToModelMessages,
  createUIMessageStreamResponse,
  isStepCount,
  streamText,
  toUIMessageStream,
  type UIMessage,
} from "ai";
import { google } from "@ai-sdk/google";
import { tools } from "@/lib/tools";

// A chunk's source is only shown if its cosine similarity is above this.
// Provisional value: check the "[tool]" scores in the terminal and adjust.
const SOURCE_THRESHOLD = 0.6;

const MAX_STEPS = 6;

const INSTRUCTION =
  "You are the booking assistant for ClearView Optical. Answer questions about the clinic only by using the searchDocs tool; if the answer is not in the documents, say you don't have that information and tell the customer to contact the clinic. To book, first ask for the type of appointment and a preferred date, use checkAvailability and offer only slots it returns, then ask for the customer's full name and phone number. Before booking, repeat the day, time, type and name and ask: Shall I book this? Only call bookAppointment with confirmed true after the customer clearly says yes. Never invent times or details. Keep answers short.";

// The model doesn't know today's date, so it needs it to understand "tomorrow" or "Friday".
function today() {
  const now = new Date();
  const weekday = now.toLocaleDateString("en-GB", { weekday: "long" });
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${weekday}, ${now.getFullYear()}-${month}-${day}`;
}

function textOf(message: UIMessage): string {
  return message.parts
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("")
    .trim();
}

export async function POST(req: Request) {
  const { messages }: { messages: UIMessage[] } = await req.json();

  const lastUserMessage = [...messages].reverse().find((m) => m.role === "user");
  if (!lastUserMessage || !textOf(lastUserMessage)) {
    return Response.json({ error: "No question provided." }, { status: 400 });
  }

  // Source file names found by searchDocs while answering this message.
  const sources = new Set<string>();

  const result = streamText({
    model: google("gemini-3.5-flash-lite"),
    instructions: `${INSTRUCTION}\n\nToday is ${today()}.`,
    messages: await convertToModelMessages(messages, { tools }),
    tools,
    stopWhen: isStepCount(MAX_STEPS),
    // Added up over every step of this reply.
    onEnd({ usage }) {
      console.log(`[usage] input tokens: ${usage.inputTokens}, output tokens: ${usage.outputTokens}`);
    },
    // Temporary: print each tool call while testing. This includes names and phone numbers.
    onToolExecutionStart({ toolCall }) {
      console.log(`[tool] ${toolCall.toolName}`, JSON.stringify(toolCall.input));
    },
    onToolExecutionEnd({ toolCall, toolOutput }) {
      if (toolOutput.type === "tool-error") {
        console.log(`[tool] ${toolCall.toolName} failed:`, toolOutput.error);
        return;
      }
      // Search results are long, so print only file names and scores.
      const output = toolOutput.output as {
        chunks?: { source: string; score: number }[];
      };
      console.log(
        `[tool] ${toolCall.toolName} ->`,
        JSON.stringify(
          output.chunks?.map((c) => `${c.score.toFixed(4)} ${c.source}`) ?? output,
        ),
      );
    },
  });

  return createUIMessageStreamResponse({
    stream: toUIMessageStream({
      stream: result.stream,
      originalMessages: messages,
      // Collect sources as search results arrive, then send them to the chat screen.
      messageMetadata: ({ part }) => {
        if (part.type === "tool-result" && part.toolName === "searchDocs") {
          const { chunks = [] } = part.output as {
            chunks?: { source: string; score: number }[];
          };
          for (const chunk of chunks) {
            if (chunk.score > SOURCE_THRESHOLD) sources.add(chunk.source);
          }
          return { sources: [...sources] };
        }
      },
    }),
  });
}
