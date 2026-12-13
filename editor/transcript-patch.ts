import type { Entry } from "./transcript";

type Input = Pick<Entry, "name" | "output" | "detail" | "changed" | "shortened" | "hostTruncated">;
export type FilePatch = { text: string; added: number; removed: number; partial: boolean };

const maxChars = 96000;
const maxLines = 2000;

function lines(text: string) {
  if (!text) return [];
  const rows = text.split(/\r?\n/);
  if (rows.at(-1) === "") rows.pop();
  return rows;
}

function summary(rows: string[], partial: boolean): FilePatch {
  const shown = rows.slice(0, maxLines);
  return {
    text: shown.join("\n"),
    added: shown.filter((row) => row.startsWith("+")).length,
    removed: shown.filter((row) => row.startsWith("-")).length,
    partial: partial || rows.length > shown.length,
  };
}

function header(line: string, prefix: string) {
  const name = line.slice(4).split("\t", 1)[0];
  if (name === "/dev/null") return "";
  return name.startsWith(prefix) ? name.slice(2) : name;
}

// An edit can be named by the provider's original path or by its move destination.
function unified(entry: Input, path: string): FilePatch | undefined {
  const text = entry.output;
  if (!text) return;
  const source = lines(text.slice(0, maxChars));
  const single = entry.changed?.length === 1 || (!entry.changed && entry.detail === path);
  let match = single,
    hunk = false;
  const rows: string[] = [];
  for (let i = 0; i < source.length; i++) {
    const line = source[i];
    if (line.startsWith("diff --git ")) {
      const split = line.lastIndexOf(" b/");
      match =
        split >= 0 &&
        (line.slice(11, split).replace(/^a\//, "") === path || line.slice(split + 3) === path);
      hunk = false;
    } else if (
      line.startsWith("--- ") &&
      source[i + 1]?.startsWith("+++ ") &&
      (!hunk || source[i + 2]?.startsWith("@@"))
    ) {
      const old = header(line, "a/"),
        next = header(source[++i], "b/");
      match = old === path || next === path;
      hunk = false;
    } else if (line.startsWith("@@")) {
      hunk = true;
      if (match) rows.push(line);
    } else if (hunk && match && /^[+\- \\]/.test(line)) {
      rows.push(line);
    }
  }
  if (!rows.some((row) => row.startsWith("+") || row.startsWith("-"))) return;
  return summary(rows, !!(entry.shortened || entry.hostTruncated) || text.length > maxChars);
}

// Compare actual lines, including repeated lines in the middle of a replacement.
// Cap the LCS table so a tool argument cannot stall transcript rendering.
function compare(before: string, after: string): string[] | undefined {
  const a = lines(before),
    b = lines(after);
  let start = 0,
    endA = a.length,
    endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (start < endA && start < endB && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const width = endB - start + 1;
  const cells = (endA - start + 1) * width;
  if (cells > 200000) return;
  const table = new Uint32Array(cells);
  const index = (i: number, j: number) => (i - start) * width + j - start;
  for (let i = endA - 1; i >= start; i--)
    for (let j = endB - 1; j >= start; j--) {
      const k = index(i, j);
      table[k] =
        a[i] === b[j] ? table[k + width + 1] + 1 : Math.max(table[k + width], table[k + 1]);
    }
  const rows = a.slice(Math.max(0, start - 3), start).map((row) => " " + row);
  let i = start,
    j = start;
  while (i < endA || j < endB) {
    const k = index(i, j);
    if (i < endA && j < endB && a[i] === b[j]) {
      rows.push(" " + a[i++]);
      j++;
    } else if (j === endB || (i < endA && table[k + width] >= table[k + 1]))
      rows.push("-" + a[i++]);
    else rows.push("+" + b[j++]);
  }
  return rows.concat(a.slice(endA, endA + 3).map((row) => " " + row));
}

function snippets(entry: Input, path: string) {
  if (
    !entry.detail ||
    entry.detail.length > maxChars ||
    !/^(?:edit|multiedit|str_replace|write_to_file|write_file|edit_file|replace_file_content|write)$/i.test(
      entry.name ?? "",
    )
  )
    return;
  let input;
  try {
    input = JSON.parse(entry.detail);
  } catch {
    return;
  }
  if ((input?.file_path ?? input?.filePath ?? input?.path ?? input?.absolute_path) !== path) return;
  const edits = Array.isArray(input.edits) ? input.edits : [input];
  const rows: string[] = [];
  for (const edit of edits) {
    const before = edit?.old_string ?? edit?.oldString;
    const after = edit?.new_string ?? edit?.newString ?? edit?.content ?? edit?.file_text;
    if (
      typeof after !== "string" ||
      (before === undefined && !/^(write|write_file|write_to_file)$/i.test(entry.name ?? ""))
    )
      return;
    if (before !== undefined && typeof before !== "string") return;
    const changes = compare(before ?? "", after);
    if (!changes) return;
    if (rows.length) rows.push("@@");
    rows.push(...changes.slice(0, maxLines + 1));
    if (rows.length > maxLines) break;
  }
  if (rows.length) return summary(rows, !!(entry.shortened || entry.hostTruncated));
}

export function patchFor(entry: Input, path: string): FilePatch | undefined {
  if (!path || (entry.changed && !entry.changed.some((file) => file.path === path))) return;
  return entry.name?.toLowerCase() === "diff" ? unified(entry, path) : snippets(entry, path);
}
