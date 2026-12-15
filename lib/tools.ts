import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { cosineSimilarity, embed, tool } from "ai";
import { google } from "@ai-sdk/google";
import { z } from "zod";

type IndexedChunk = {
  id: string;
  source: string;
  text: string;
  embedding: number[];
};

type Slot = {
  id: string;
  date: string;
  time: string;
  type: "eye exam" | "contact lens fitting";
};

type Booking = Slot & {
  customerName: string;
  phone: string;
  bookedAt: string;
};

const TOP_K = 3;

// Must match the model used in scripts/ingest.ts, or the numbers won't be comparable.
const EMBEDDING_MODEL = google.embedding("gemini-embedding-001");

function dataFile(name: string) {
  return path.join(process.cwd(), "data", name);
}

// An error whose message is safe to pass on to the model.
class ToolError extends Error {}

async function readJson<T>(name: string, label: string): Promise<T> {
  try {
    return JSON.parse(await readFile(dataFile(name), "utf8")) as T;
  } catch (cause) {
    throw new ToolError(`The ${label} file could not be read.`, { cause });
  }
}

async function writeJson(name: string, label: string, value: unknown) {
  try {
    await writeFile(dataFile(name), JSON.stringify(value, null, 2) + "\n");
  } catch (cause) {
    throw new ToolError(`The ${label} file could not be saved.`, { cause });
  }
}

// Log the full error for us, and give the model a short message instead of crashing.
function errorMessage(err: unknown, fallback: string) {
  console.error("[tools]", err);
  return err instanceof ToolError ? err.message : fallback;
}

// Run bookings one at a time, so two requests can't both take the same slot.
// This only works while the app runs as a single server process.
let bookingQueue: Promise<unknown> = Promise.resolve();

function oneAtATime<T>(job: () => Promise<T>): Promise<T> {
  const result = bookingQueue.then(job);
  bookingQueue = result.catch(() => {});
  return result;
}

export const searchDocs = tool({
  description:
    "Searches the clinic's documents (opening hours, location, prices, booking and cancellation policy, glasses and contact lens FAQ) and returns the most relevant passages with their file names. Use this before answering any question about the clinic. Do not use it to find free appointment times.",
  inputSchema: z.object({
    question: z.string().trim().min(1).describe("The customer's question"),
  }),
  execute: async ({ question }) => {
    try {
      const index = await readJson<IndexedChunk[]>("index.json", "search index");
      const { embedding } = await embed({ model: EMBEDDING_MODEL, value: question });

      const chunks = index
        .map((chunk) => ({ chunk, score: cosineSimilarity(embedding, chunk.embedding) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, TOP_K)
        .map(({ chunk, score }) => ({ source: chunk.source, text: chunk.text, score }));

      return { chunks };
    } catch (err) {
      return { error: errorMessage(err, "The documents could not be searched.") };
    }
  },
});

export const checkAvailability = tool({
  description:
    "Lists the free appointment slots, with their ids, for one date and appointment type. Use this before offering any appointment time, and again if the customer changes the date or type. Never suggest a time this tool has not returned.",
  inputSchema: z.object({
    date: z.iso.date().describe("The date, as YYYY-MM-DD"),
    type: z.enum(["eye exam", "contact lens fitting"]).describe("The appointment type"),
  }),
  execute: async ({ date, type }) => {
    try {
      // Temporary: set BREAK_SLOTS=true to test how the agent handles a failure.
      if (process.env.BREAK_SLOTS === "true") {
        throw new ToolError("The slots file could not be read.");
      }

      const slots = await readJson<Slot[]>("slots.json", "slots");
      const free = slots.filter((s) => s.date === date && s.type === type);

      if (free.length === 0) {
        return {
          slots: free,
          message: `There are no free ${type} slots on ${date}. Offer to check another day.`,
        };
      }
      return { slots: free };
    } catch (err) {
      return { error: errorMessage(err, "Availability could not be checked.") };
    }
  },
});

export const bookAppointment = tool({
  description:
    "Books one free slot and saves the customer's name and phone number. Use this only after checkAvailability has returned the slot, you have repeated the date, time, type, name and phone number back to the customer, and they have said yes. Do not use it to check or hold a time.",
  inputSchema: z.object({
    slotId: z.string().min(1).describe("The id of a slot returned by checkAvailability"),
    customerName: z.string().trim().min(2).max(100).describe("The customer's full name"),
    phone: z
      .string()
      .trim()
      .regex(/^\+?[\d\s()-]+$/, "Use digits, spaces, brackets, hyphens and a leading +")
      .refine((value) => {
        const digits = value.replace(/\D/g, "").length;
        return digits >= 7 && digits <= 15;
      }, "A phone number needs 7 to 15 digits")
      .describe("The customer's phone number"),
    confirmed: z
      .boolean()
      .describe("True only if the customer has explicitly said yes to these exact details"),
  }),
  execute: async ({ slotId, customerName, phone, confirmed }) => {
    if (confirmed !== true) {
      return {
        success: false as const,
        error: "The customer has not confirmed. Ask them to confirm the details first.",
      };
    }

    return oneAtATime(async () => {
      try {
        const slots = await readJson<Slot[]>("slots.json", "slots");
        const bookings = await readJson<Booking[]>("bookings.json", "bookings");

        const slot = slots.find((s) => s.id === slotId);
        if (!slot || bookings.some((b) => b.id === slotId)) {
          return { success: false as const, error: "That slot is not available." };
        }

        const booking: Booking = { ...slot, customerName, phone, bookedAt: new Date().toISOString() };

        // Save the booking first: if the second write fails, the check above
        // still stops the slot from being booked twice.
        await writeJson("bookings.json", "bookings", [...bookings, booking]);

        try {
          await writeJson("slots.json", "slots", slots.filter((s) => s.id !== slotId));
        } catch (err) {
          // The booking is saved, so don't tell the customer it failed.
          console.error("[tools]", err);
        }

        return { success: true as const, booking };
      } catch (err) {
        return {
          success: false as const,
          error: errorMessage(err, "The booking could not be made."),
        };
      }
    });
  },
});

export const tools = { searchDocs, checkAvailability, bookAppointment };
