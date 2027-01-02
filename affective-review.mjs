import fs from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

async function loadEnv(file) {
  try {
    const text = await fs.readFile(file, "utf8");
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(
        /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/,
      );
      if (!m || process.env[m[1]] !== undefined) continue;
      let value = m[2];
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      )
        value = value.slice(1, -1);
      process.env[m[1]] = value;
    }
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
}
async function main() {
  const { values: v } = parseArgs({
    options: {
      env: { type: "string", default: ".env" },
      runs: { type: "string", default: "round-two-nojev" },
      out: { type: "string", default: "affective-method-review.md" },
    },
  });
  await loadEnv(path.resolve(v.env));
  const key = process.env.AFFECTIVE_API_KEY,
    base = (process.env.AFFECTIVE_BASE_URL || "").replace(/\/$/, ""),
    model = process.env.AFFECTIVE_MODEL;
  if (!key || !base || !model || key === "replace-me")
    throw Error(
      "Set AFFECTIVE_BASE_URL, AFFECTIVE_MODEL, and AFFECTIVE_API_KEY in .env",
    );
  const files = ["bright.js", "capabilities.js", "isolate.js", "suite.js"];
  const source = await Promise.all(
    files.map(
      async (file) =>
        `### ${file}\n${(await fs.readFile(file, "utf8")).slice(0, 30000)}`,
    ),
  );
  const summaries = [];
  try {
    for (const name of await fs.readdir(path.resolve(v.runs))) {
      const f = path.join(
        path.resolve(v.runs),
        name,
        `${name}-isolation-summary.json`,
      );
      try {
        summaries.push(JSON.parse(await fs.readFile(f, "utf8")));
      } catch {}
    }
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  const prompt = {
    goal: "Review the deterministic BRIGHT retrieval code and results using the Affective Method. Recommend concrete experiments that improve deterministic retrieval without adding any model to runtime or changing benchmark inputs.",
    constraints: [
      "Do not rewrite, normalize, or transform benchmark queries or documents.",
      "Do not propose runtime model calls.",
      "Do not claim an improvement without evidence.",
      "Keep suggestions implementable as isolated code arms and cheap smoke tests.",
    ],
    code: source.join("\n\n"),
    run_summaries: summaries,
  };
  const response = await fetch(`${base}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      temperature: Number(process.env.AFFECTIVE_TEMPERATURE || 0),
      max_tokens: Number(process.env.AFFECTIVE_MAX_TOKENS || 6000),
      reasoning_effort: "none",
      messages: [
        {
          role: "system",
          content:
            "You are an engineering reviewer applying the Affective Method. First identify the real engineering question, then inspect the supplied code and results. Return a concise Markdown review with: real question, evidence from code/results, 3-5 deterministic experiment proposals ordered by expected value, risks/confounders, and a small smoke-test plan. Be precise; distinguish observation from hypothesis.",
        },
        { role: "user", content: JSON.stringify(prompt) },
      ],
    }),
  });
  const body = await response.json();
  if (!response.ok)
    throw Error(
      `Model HTTP ${response.status}: ${JSON.stringify(body).slice(0, 500)}`,
    );
  const choice = body.choices?.[0],
    review = choice?.message?.content;
  if (typeof review !== "string" || !review.trim())
    throw Error(
      `Model returned no final review (finish_reason=${choice?.finish_reason ?? "missing"}, usage=${JSON.stringify(body.usage ?? {})})`,
    );
  const output = path.resolve(v.out);
  await fs.writeFile(
    output,
    `# Affective Method engineering review\n\nModel: ${model}\nGenerated: ${new Date().toISOString()}\n\n${review.trim()}\n`,
  );
  console.log(`Wrote ${output}`);
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  main().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
