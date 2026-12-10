import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Question, QuestionSource } from "../shared/types.js";
import { parseAndValidateQuestions } from "../shared/validation.js";

export interface QuestionBank {
  id: string;
  name: string;
  source: QuestionSource;
  filePath?: string;
  questions: Question[];
}

export interface LoadedQuestionBanks {
  banks: QuestionBank[];
  source: QuestionSource;
}

function resolveDefaultSamplePath(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(process.cwd(), "questions.sample.json"),
    path.resolve(currentDir, "../../questions.sample.json"),
    path.resolve(currentDir, "../../../questions.sample.json"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0]!;
}

export function formatBankNameFromFilename(filePath: string): string {
  const base = path.basename(filePath, path.extname(filePath));
  const cleaned = base
    .replace(/\.sample$/i, " (Sample)")
    .replace(/\.private$/i, "")
    .replace(/[-_]+/g, " ")
    .trim();
  if (!cleaned) return "Questions";
  return cleaned.replace(/\b\w/g, (c) => c.toUpperCase());
}

function makeUniqueBankId(baseId: string, used: Set<string>): string {
  const slug = baseId
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "bank";
  if (!used.has(slug)) {
    used.add(slug);
    return slug;
  }
  let n = 2;
  while (used.has(`${slug}-${n}`)) {
    n += 1;
  }
  const unique = `${slug}-${n}`;
  used.add(unique);
  return unique;
}

function loadBankFromFile(
  filePath: string,
  source: QuestionSource,
  usedIds: Set<string>,
): QuestionBank {
  if (!fs.existsSync(filePath)) {
    throw new Error(
      `Questions file not found at "${filePath}" (source: ${source}). ` +
        (source === "file"
          ? "Check that QUESTIONS_PATH points to readable JSON file(s) or a directory."
          : "Ensure questions.sample.json exists."),
    );
  }

  const rawJson = fs.readFileSync(filePath, "utf-8");
  const result = parseAndValidateQuestions(rawJson);
  if (!result.ok) {
    throw new Error(
      `Invalid questions in "${filePath}":\n  - ${result.errors.join("\n  - ")}`,
    );
  }

  const baseName = path.basename(filePath, path.extname(filePath));
  const id = makeUniqueBankId(baseName, usedIds);
  const name = formatBankNameFromFilename(filePath);

  return {
    id,
    name,
    source,
    filePath,
    questions: result.questions,
  };
}

/**
 * Load question banks from QUESTIONS_PATH.
 * Supports:
 * - null/empty -> fallback to questions.sample.json
 * - a single .json file path
 * - a directory containing one or more .json files (sorted alphabetically)
 * - a comma-separated list of file paths and/or directories
 */
export function loadInitialQuestionBanks(questionsPath: string | null): LoadedQuestionBanks {
  const usedIds = new Set<string>();

  if (!questionsPath || questionsPath.trim().length === 0) {
    const samplePath = resolveDefaultSamplePath();
    const bank = loadBankFromFile(samplePath, "sample", usedIds);
    return { banks: [bank], source: "sample" };
  }

  const rawEntries = questionsPath
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  const filePaths: string[] = [];
  for (const entry of rawEntries) {
    const resolved = path.resolve(entry);
    if (!fs.existsSync(resolved)) {
      throw new Error(
        `QUESTIONS_PATH entry not found: "${resolved}". Check that every path exists and is readable.`,
      );
    }
    const stat = fs.statSync(resolved);
    if (stat.isDirectory()) {
      const jsonFiles = fs
        .readdirSync(resolved)
        .filter((f) => f.toLowerCase().endsWith(".json") && !f.startsWith("."))
        .sort((a, b) => a.localeCompare(b))
        .map((f) => path.join(resolved, f));
      if (jsonFiles.length === 0) {
        throw new Error(`QUESTIONS_PATH directory "${resolved}" contains no .json question files.`);
      }
      filePaths.push(...jsonFiles);
    } else {
      filePaths.push(resolved);
    }
  }

  const banks = filePaths.map((fp) => loadBankFromFile(fp, "file", usedIds));
  return { banks, source: "file" };
}
