# ClearView Optical Booking Agent

An AI agent that answers clinic questions from documents with sources and checks free appointment slots. It books only after the customer confirms.

ClearView Optical is a fictional clinic, and all documents, slots and bookings are made-up demo data.

## Tech

- Next.js
- TypeScript
- Vercel AI SDK
- Gemini
- Embeddings
- zod

## How it works

- **Documents and retrieval:** the clinic's documents are split into chunks and turned into embeddings, and each question is matched to the closest chunks.
- **Three tools:** `searchDocs` finds information, `checkAvailability` lists free slots, and `bookAppointment` makes the booking.
- **Agent loop:** the model chooses a tool, reads the result and decides what to do next, with a limit of 6 steps per reply.
- **Confirm first:** the agent repeats the booking details and asks "Shall I book this?" before booking.
- **Bookings saved to a file:** confirmed bookings are written to `data/bookings.json`.

## Safety

- **Confirm first:** the agent is told to wait for a clear yes, and `bookAppointment` refuses to book unless its `confirmed` field is true.
- **Errors do not crash the app:** the tools return an error message that the agent can explain to the customer.
- **Slots come from a file:** the agent is told to offer only slots from the slots file, and the booking tool rejects any slot that is not in it.

## Tests

13 of 13 eval cases pass.

```bash
npm run evals
```

The evals call Gemini with your API key and use temporary copies of the bookings and slots files. The model's answers can vary between runs.

## How to run it

1. Install the packages:

   ```bash
   npm install
   ```

2. Create a file called `.env.local` and add your Gemini API key:

   ```
   GOOGLE_GENERATIVE_AI_API_KEY=your-key-here
   ```

3. Build the search index from the documents:

   ```bash
   npm run ingest
   ```

4. Start the app, then open http://localhost:3000:

   ```bash
   npm run dev
   ```

## Screenshot

![A chat where the agent offers eye exam times, asks for confirmation and then shows a confirmed booking](level3-screenshot.png)

## Limits

- Bookings are saved in a local file, not a database.
- The `confirmed` field is filled in by the model, so a real Approve button would be stronger.
- The slots file covers 14 days, so slots run out after that.
- The terminal logs print customer names and phone numbers, so this logging must be removed before real use.
