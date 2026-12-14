import fs from "node:fs";
import path from "node:path";
import {
  composeSpokenQuestionText,
  getCategoryLabel,
  inferQuestionCategory,
  isQuestionCategory,
} from "../src/shared/categories.js";
import { QUESTION_CATEGORIES } from "../src/shared/types.js";
import type { QuestionCategory } from "../src/shared/types.js";
import { parseAndValidateQuestions } from "../src/shared/validation.js";

interface CliOptions {
  filePath: string;
  write: boolean;
  overwrite: boolean;
  showIntro: boolean;
}

function printUsage(): void {
  console.log(
    [
      "Usage: npm run categorize -- <path/to/questions.json> [--write] [--overwrite] [--show-intro]",
      "",
      "Inspects a question bank JSON file and prints the resolved/inferred category for each question ID.",
      "",
      "Options:",
      "  --write       Write inferred categories back into the JSON file for questions missing `category`.",
      "                All existing fields (including private metadata like subject_person, source_url, notes) are preserved.",
      "  --overwrite   With --write, also overwrite existing `category` fields with freshly inferred values.",
      "  --show-intro  Also print the composed spoken intro + prompt for each question.",
      "  -h, --help    Show this help message.",
      "",
      `Valid categories: ${QUESTION_CATEGORIES.join(", ")}`,
    ].join("\n"),
  );
}

function parseArgs(argv: string[]): CliOptions | null {
  let filePath = "";
  let write = false;
  let overwrite = false;
  let showIntro = false;

  for (const arg of argv) {
    if (arg === "-h" || arg === "--help") {
      printUsage();
      return null;
    }
    if (arg === "--write") {
      write = true;
      continue;
    }
    if (arg === "--overwrite") {
      overwrite = true;
      continue;
    }
    if (arg === "--show-intro") {
      showIntro = true;
      continue;
    }
    if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    }
    if (!filePath) {
      filePath = arg;
    } else {
      throw new Error(`Unexpected extra positional argument: ${arg}`);
    }
  }

  if (!filePath) {
    printUsage();
    process.exitCode = 1;
    return null;
  }

  if (overwrite && !write) {
    throw new Error("--overwrite requires --write.");
  }

  return { filePath, write, overwrite, showIntro };
}

function truncate(text: string, maxLen: number): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  if (singleLine.length <= maxLen) return singleLine;
  return `${singleLine.slice(0, maxLen - 1)}…`;
}

function main(): void {
  let opts: CliOptions | null;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
    return;
  }
  if (!opts) return;

  const resolvedPath = path.resolve(opts.filePath);
  if (!fs.existsSync(resolvedPath)) {
    console.error(`File not found: ${resolvedPath}`);
    process.exitCode = 1;
    return;
  }

  const rawJson = fs.readFileSync(resolvedPath, "utf-8");
  const validation = parseAndValidateQuestions(rawJson);
  if (!validation.ok) {
    console.error(`Validation failed for ${resolvedPath}:`);
    for (const err of validation.errors) {
      console.error(`  - ${err}`);
    }
    process.exitCode = 1;
    return;
  }

  const rawRecords = JSON.parse(rawJson) as Record<string, unknown>[];
  const counts = new Map<QuestionCategory, number>();
  for (const cat of QUESTION_CATEGORIES) {
    counts.set(cat, 0);
  }

  let updatedCount = 0;

  for (let i = 0; i < validation.questions.length; i++) {
    const q = validation.questions[i]!;
    const raw = rawRecords[i]!;
    const inferred = inferQuestionCategory(q.type, q.prompt);
    const hasExplicit = typeof q.category === "string" && isQuestionCategory(q.category);
    const effective: QuestionCategory =
      hasExplicit && !opts.overwrite ? q.category! : inferred;
    const sourceTag = hasExplicit && !opts.overwrite ? "explicit" : "inferred";

    counts.set(effective, (counts.get(effective) ?? 0) + 1);

    const idCol = q.id.padEnd(10);
    const catCol = effective.padEnd(17);
    const srcCol = `(${sourceTag})`.padEnd(11);
    const labelCol = `[${getCategoryLabel(effective)}]`.padEnd(19);
    console.log(`${idCol} ${catCol} ${srcCol} ${labelCol} ${truncate(q.prompt, 72)}`);

    if (opts.showIntro) {
      const spoken = composeSpokenQuestionText({ ...q, category: effective });
      console.log(`           -> ${spoken}`);
    }

    if (opts.write && (!hasExplicit || opts.overwrite)) {
      if (raw["category"] !== effective) {
        raw["category"] = effective;
        updatedCount += 1;
      }
    }
  }

  console.log("");
  console.log(`Summary (${validation.questions.length} questions):`);
  for (const cat of QUESTION_CATEGORIES) {
    const count = counts.get(cat) ?? 0;
    console.log(`  ${cat.padEnd(17)} ${String(count).padStart(4)}  (${getCategoryLabel(cat)})`);
  }

  if (opts.write) {
    fs.writeFileSync(resolvedPath, `${JSON.stringify(rawRecords, null, 2)}\n`, "utf-8");
    console.log("");
    console.log(`Wrote ${resolvedPath} (${updatedCount} question${updatedCount === 1 ? "" : "s"} updated).`);
  }
}

main();
