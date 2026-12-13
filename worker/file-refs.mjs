// Mirrors Orca's formatNativeChatFileReference, including names with both quote types.
export function formatFile(path) {
  if (!/[\s@]/.test(path) && !/^["']/.test(path)) return "@" + path;
  if (!path.includes('"')) return '@"' + path + '"';
  if (!path.includes("'")) return "@'" + path + "'";
  return '@"' + path.replaceAll('"', '\\"') + '"';
}

const upload = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function inCode(body) {
  let fence;
  for (const line of body.split(/\r?\n/)) {
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!mark) continue;
    const [, run, suffix] = mark;
    if (!fence) {
      if (run[0] !== "`" || !suffix.includes("`")) fence = run;
    } else if (run.startsWith(fence) && !suffix.trim()) fence = undefined;
  }
  return !!fence;
}

// Uploads append one dedicated line. Leave the whole line in the draft if any token is ambiguous.
export function splitFiles(text, imageCount = 0) {
  const original = { text, files: [] };
  const start = text.lastIndexOf("\n") + 1;
  const row = text.slice(start);
  // A stripped leading image marker leaves its separator in the upload line.
  let cursor = 0;
  while (cursor < imageCount && row[cursor] === " ") cursor++;
  if (row[cursor] !== "@" || !row.includes("/agent-session-attachments/")) return original;
  const body = start ? text.slice(0, start - 1).replace(/\r$/, "") : "";
  if (inCode(body)) return original;
  const token = /@(?:"((?:\\"|[^"\\])*)"|'([^']*)'|(\/\S+))(?= +|$)/y;
  const files = [];
  while (cursor < row.length) {
    token.lastIndex = cursor;
    const match = token.exec(row);
    if (!match) return original;
    const mention = match[0];
    const path = match[1]?.replaceAll('\\"', '"') ?? match[2] ?? match[3];
    if (
      !path.startsWith("/") ||
      path.length > 4096 ||
      /[\\\x00-\x1f\x7f]/.test(path) ||
      formatFile(path) !== mention
    )
      return original;
    const parts = path.slice(1).split("/");
    const name = parts.at(-1);
    if (
      parts.at(-3) !== "agent-session-attachments" ||
      !upload.test(parts.at(-2)) ||
      parts.some((p) => !p || p === "." || p === "..") ||
      !name.trim() ||
      name === ".upload.part" ||
      Buffer.byteLength(name) > 200
    )
      return original;
    files.push({ name, mention });
    cursor = token.lastIndex;
    // Interleaved image markers, already stripped, may leave more than one space.
    while (row[cursor] === " ") cursor++;
  }
  return { text: body, files };
}
