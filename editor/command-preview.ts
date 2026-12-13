const shell = /^\s*(?:[\w./:\\-]+[\\/])?(?:ba|da|fi|k|z)?sh(?:\.exe)?\s+-[a-zA-Z]*c\s+(?=['"])/;

// Only unwrap a single quoted script. A second argument or trailing operator
// changes what the shell runs, so keep the full command in those cases.
function script(command: string) {
  const prefix = shell.exec(command);
  if (!prefix) return command;
  const word = command.slice(prefix[0].length).trimEnd();
  let quote = "";
  let text = "";
  for (let i = 0; i < word.length; i++) {
    const char = word[i];
    if (char === quote) quote = "";
    else if (!quote && (char === '"' || char === "'")) quote = char;
    else if (char === "\\" && quote !== "'") {
      const next = word[++i];
      if (next === undefined) return command;
      if (next === "\n") continue;
      if (quote && !/[$`"\\]/.test(next)) text += "\\";
      text += next;
    } else if (quote || /[\w@%+=:,./\]-]/.test(char)) text += char;
    else return command;
  }
  return quote ? command : text;
}

export function commandPreview(command: string) {
  const line = script(command).replace(/\s+/g, " ").trim();
  if (line.length <= 80) return line;
  const end = /[\uD800-\uDBFF]/.test(line[78]) ? 78 : 79;
  return line.slice(0, end) + "…";
}
