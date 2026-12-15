import { readdir, readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { embedMany } from "ai";
import { google } from "@ai-sdk/google";

const DOCS_DIR = path.join(process.cwd(), "docs");
const OUT_FILE = path.join(process.cwd(), "data", "index.json");
const CHUNK_WORDS = 150;

type Chunk = {
  id: string;
  source: string;
  text: string;
  embedding: number[];
};

// Split text into paragraphs, then pack whole paragraphs into chunks of about
// CHUNK_WORDS words. Paragraphs longer than the target are split by words.
function chunkText(text: string): string[] {
  const paragraphs = text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  let current: string[] = [];
  let count = 0;

  const flush = () => {
    if (current.length) chunks.push(current.join("\n\n"));
    current = [];
    count = 0;
  };

  for (const para of paragraphs) {
    const words = para.split(/\s+/);

    if (words.length > CHUNK_WORDS) {
      flush();
      for (let i = 0; i < words.length; i += CHUNK_WORDS) {
        chunks.push(words.slice(i, i + CHUNK_WORDS).join(" "));
      }
      continue;
    }

    if (count + words.length > CHUNK_WORDS) flush();
    current.push(para);
    count += words.length;
  }
  flush();

  return chunks;
}

async function main() {
  if (!process.env.GOOGLE_GENERATIVE_AI_API_KEY) {
    throw new Error("GOOGLE_GENERATIVE_AI_API_KEY is empty. Set it in .env.local.");
  }

  const files = (await readdir(DOCS_DIR)).filter((f) => f.endsWith(".md")).sort();
  const pending: { id: string; source: string; text: string }[] = [];

  for (const file of files) {
    const text = await readFile(path.join(DOCS_DIR, file), "utf8");
    chunkText(text).forEach((chunk, i) => {
      pending.push({ id: `${file}#${i}`, source: file, text: chunk });
    });
  }

  console.log(`Read ${files.length} files, made ${pending.length} chunks. Embedding...`);

  const { embeddings } = await embedMany({
    model: google.embedding("gemini-embedding-001"),
    values: pending.map((c) => c.text),
  });

  const chunks: Chunk[] = pending.map((c, i) => ({ ...c, embedding: embeddings[i] }));

  await mkdir(path.dirname(OUT_FILE), { recursive: true });
  await writeFile(OUT_FILE, JSON.stringify(chunks, null, 2));

  console.log(`Saved ${chunks.length} chunks to ${path.relative(process.cwd(), OUT_FILE)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
