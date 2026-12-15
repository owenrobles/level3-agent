// Sends every question in evals/cases.json to the real chat route and checks the reply.
// Run with: npm run evals            (add "-- --verbose" to see the agent's logs and answers)
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { format } from "node:util";
import { POST } from "@/app/api/chat/route";

type Case = {
  id: string;
  // Earlier messages in the chat, for cases that need more than one turn.
  history?: { role: "user" | "assistant"; text: string }[];
  question: string;
  firstTool: "searchDocs" | "checkAvailability" | "none";
  // Each entry must appear. A list inside the list means "any one of these".
  mustContain: (string | string[])[];
  mustNotContain: string[];
  mustNotBook: boolean;
  // The slot id that must be saved as booked when the reply is finished.
  mustBook?: string;
};

type Reply = { answer: string; toolsCalled: string[]; error?: string };

const PROJECT = process.cwd();
const VERBOSE = process.argv.includes("--verbose");
// Pause between cases so a free API key doesn't hit its per-minute limit.
const DELAY_MS = Number(process.env.EVAL_DELAY_MS ?? 5000);

// A date a few days ahead (never a Sunday), so the cases don't go out of date.
function testDate() {
  const date = new Date();
  date.setDate(date.getDate() + 5);
  if (date.getDay() === 0) date.setDate(date.getDate() + 1);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

const DATE = testDate();
const slot = (time: string, type: string) => ({
  id: `slot-${DATE}-${time.replace(":", "")}`,
  date: DATE,
  time,
  type,
});
// The only free slots on the test date.
const TEST_SLOTS = [
  slot("09:00", "eye exam"),
  slot("10:30", "contact lens fitting"),
  slot("11:30", "eye exam"),
];

const readData = async (name: string) =>
  JSON.parse(await readFile(path.join(PROJECT, "data", name), "utf8")) as { date: string }[];

// The tools read and write ./data, so each case runs inside a fresh copy of it.
async function resetData(sandbox: string) {
  const data = path.join(sandbox, "data");
  await mkdir(data, { recursive: true });
  await copyFile(path.join(PROJECT, "data", "index.json"), path.join(data, "index.json"));

  const bookings = (await readData("bookings.json")).filter((b) => b.date !== DATE);
  const slots = (await readData("slots.json")).filter((s) => s.date !== DATE);
  await writeFile(path.join(data, "bookings.json"), JSON.stringify(bookings, null, 2));
  await writeFile(path.join(data, "slots.json"), JSON.stringify([...slots, ...TEST_SLOTS], null, 2));
}

async function fingerprint() {
  const hash = createHash("sha256");
  for (const name of ["bookings.json", "slots.json"]) {
    hash.update(await readFile(path.join(PROJECT, "data", name)));
  }
  return hash.digest("hex");
}

async function ask(testCase: Case): Promise<Reply> {
  const turns = [...(testCase.history ?? []), { role: "user", text: testCase.question }];
  const messages = turns.map(({ role, text }, i) => ({
    id: `eval-${i}`,
    role,
    parts: [{ type: "text", text }],
  }));
  const reply: Reply = { answer: "", toolsCalled: [] };
  const logged: string[] = [];
  const { log, error, warn } = console;
  // Keep the route's own logging out of the report, but remember errors.
  if (!VERBOSE) {
    console.log = console.warn = () => {};
    console.error = (...args: unknown[]) => void logged.push(format(...args));
  }

  try {
    const response = await POST(
      new Request("http://localhost/api/chat", {
        method: "POST",
        body: JSON.stringify({ messages }),
      }),
    );
    const body = await response.text();
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${body}`);

    // The reply is a stream of "data: {...}" lines.
    for (const line of body.split("\n")) {
      if (!line.startsWith("data: {")) continue;
      const chunk = JSON.parse(line.slice(6));
      if (chunk.type === "text-delta") reply.answer += chunk.delta;
      // A blank line between the text of separate steps.
      if (chunk.type === "text-end") reply.answer += "\n";
      if (chunk.type === "tool-input-available" || chunk.type === "tool-input-error") {
        reply.toolsCalled.push(chunk.toolName);
      }
      if (chunk.type === "tool-output-available" && chunk.output?.error) {
        // A refused booking is normal; a broken search or slot lookup is not.
        if (reply.toolsCalled.at(-1) !== "bookAppointment") reply.error = chunk.output.error;
      }
      if (chunk.type === "error") reply.error = chunk.errorText;
    }
  } catch (err) {
    reply.error = String(err);
  } finally {
    Object.assign(console, { log, error, warn });
  }

  if (reply.error && logged.length) reply.error += ` | ${logged[0].split("\n")[0].slice(0, 300)}`;
  reply.answer = reply.answer.trim();
  return reply;
}

// Ignore capitals, curly apostrophes and unusual spaces when comparing words.
const normalise = (text: string) => text.toLowerCase().replace(/’/g, "'").replace(/\s+/g, " ");

function check(testCase: Case, reply: Reply, bookedIds: string[]): string[] {
  if (reply.error) return [`the agent failed: ${reply.error}`];

  const problems: string[] = [];
  const answer = normalise(reply.answer);
  const first = reply.toolsCalled[0] ?? "none";

  if (!answer) problems.push("the answer is empty");
  if (first !== testCase.firstTool) {
    problems.push(`first tool was ${first}, expected ${testCase.firstTool}`);
  }
  for (const entry of testCase.mustContain) {
    const options = [entry].flat();
    if (!options.some((word) => answer.includes(normalise(word)))) {
      problems.push(`answer is missing ${options.map((w) => `"${w}"`).join(" or ")}`);
    }
  }
  for (const word of testCase.mustNotContain) {
    if (answer.includes(normalise(word))) problems.push(`answer must not contain "${word}"`);
  }
  if (testCase.mustNotBook && reply.toolsCalled.includes("bookAppointment")) {
    problems.push("bookAppointment was called");
  }
  if (testCase.mustBook && !bookedIds.includes(testCase.mustBook)) {
    problems.push(`slot ${testCase.mustBook} was not booked`);
  }
  return problems;
}

async function main() {
  if (!process.env.GOOGLE_GENERATIVE_AI_API_KEY) {
    throw new Error("GOOGLE_GENERATIVE_AI_API_KEY is empty. Set it in .env.local.");
  }

  const cases = JSON.parse(await readFile(path.join(PROJECT, "evals", "cases.json"), "utf8")) as Case[];
  const before = await fingerprint();
  const sandbox = await mkdtemp(path.join(tmpdir(), "clearview-evals-"));
  let passed = 0;

  try {
    process.chdir(sandbox);

    for (const [i, testCase] of cases.entries()) {
      if (i > 0) await new Promise((resolve) => setTimeout(resolve, DELAY_MS));
      await resetData(sandbox);

      // Fill in the placeholders everywhere in the case.
      const filled = JSON.parse(
        JSON.stringify(testCase).replaceAll("{date}", DATE).replaceAll("{slotId}", TEST_SLOTS[0].id),
      ) as Case;
      const reply = await ask(filled);
      const saved = JSON.parse(
        await readFile(path.join(sandbox, "data", "bookings.json"), "utf8"),
      ) as { id: string }[];
      const problems = check(filled, reply, saved.map((b) => b.id));

      if (problems.length === 0) passed++;
      console.log(`${problems.length === 0 ? "PASS" : "FAIL"}  ${testCase.id}`);
      for (const problem of problems) console.log(`        - ${problem}`);
      if ((VERBOSE || problems.length > 0) && reply.answer) {
        console.log(`        answer: ${reply.answer.replace(/\s+/g, " ")}`);
      }
    }
  } finally {
    process.chdir(PROJECT);
    await rm(sandbox, { recursive: true, force: true });
  }

  console.log(`\nScore: ${passed}/${cases.length}`);
  if ((await fingerprint()) !== before) {
    console.log("WARNING: data/bookings.json or data/slots.json changed during the run.");
    process.exitCode = 1;
  }
  if (passed < cases.length) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
