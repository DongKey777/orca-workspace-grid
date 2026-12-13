// Adapted from Orca v1.4.308 native-chat-sent-image-prompt-markers.ts and agent-image-paste.ts (MIT, see LICENSE).
const NATIVE_CHAT_QUOTED_FILE_REFERENCE = /@"(?:\\"|[^"])*"|@'[^']*'/;

const IMAGE_PROMPT_MARKER = /\[Image #\d+\]/;
const SENT_MARKER_OR_PROTECTED_TOKEN = new RegExp(
  `(\`+)|(${NATIVE_CHAT_QUOTED_FILE_REFERENCE.source})|\\[Image #(\\d+)\\]`,
  "g",
);
const BACKTICKS = /`+/g;
const BLANK_LINE_BREAK = /\r?\n[ \t]*\r?\n/;
const FENCE_OPEN = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const IMAGE_PROMPT_MARKER_AT_START = /^[^\S\r\n]*\[Image #\d+\]/;
const IMAGE_PROMPT_MARKER_AT_END = /\[Image #\d+\][^\S\r\n]*$/;
const HORIZONTAL_WHITESPACE_START = /^[^\S\r\n]+/;
const HORIZONTAL_WHITESPACE_END = /[^\S\r\n]+$/;
function indexBacktickRuns(text) {
  const byLength = /* @__PURE__ */ new Map();
  const runParagraphByStart = /* @__PURE__ */ new Map();
  let paragraph = 0;
  let prevEnd = 0;
  BACKTICKS.lastIndex = 0;
  for (let match = BACKTICKS.exec(text); match !== null; match = BACKTICKS.exec(text)) {
    const start = match.index;
    const length = match[0].length;
    if (prevEnd > 0 && BLANK_LINE_BREAK.test(text.slice(prevEnd, start))) {
      paragraph += 1;
    }
    prevEnd = start + length;
    runParagraphByStart.set(start, paragraph);
    let bucket = byLength.get(length);
    if (!bucket) {
      bucket = { starts: [], paragraphs: [], cursor: 0 };
      byLength.set(length, bucket);
    }
    bucket.starts.push(start);
    bucket.paragraphs.push(paragraph);
  }
  return {
    findClosing(openStart, length) {
      const openParagraph = runParagraphByStart.get(openStart);
      const bucket = byLength.get(length);
      if (openParagraph === void 0 || !bucket) {
        return -1;
      }
      const { starts, paragraphs } = bucket;
      while (bucket.cursor < starts.length && starts[bucket.cursor] <= openStart) {
        bucket.cursor += 1;
      }
      if (bucket.cursor >= starts.length || paragraphs[bucket.cursor] !== openParagraph) {
        return -1;
      }
      return starts[bucket.cursor] + length;
    },
  };
}
function replaceMarkersOutsideInlineCode(text, replace) {
  const backtickRuns = text.includes("`") ? indexBacktickRuns(text) : null;
  let out = "";
  let last = 0;
  SENT_MARKER_OR_PROTECTED_TOKEN.lastIndex = 0;
  for (
    let match = SENT_MARKER_OR_PROTECTED_TOKEN.exec(text);
    match !== null;
    match = SENT_MARKER_OR_PROTECTED_TOKEN.exec(text)
  ) {
    const [token, ticks, fileReference, number] = match;
    if (ticks !== void 0) {
      const closeEnd = backtickRuns?.findClosing(match.index, ticks.length) ?? -1;
      if (closeEnd !== -1) {
        SENT_MARKER_OR_PROTECTED_TOKEN.lastIndex = closeEnd;
      }
      continue;
    }
    if (fileReference !== void 0 || number === void 0) {
      continue;
    }
    out += text.slice(last, match.index) + replace(Number(number), token);
    last = match.index + token.length;
  }
  return last === 0 ? text : out + text.slice(last);
}
function replaceSentImagePromptMarkers(text, replace) {
  if (!IMAGE_PROMPT_MARKER.test(text)) {
    return text;
  }
  const out = [];
  let proseLines = [];
  let fence = null;
  const flushProse = () => {
    if (proseLines.length > 0) {
      out.push(replaceMarkersOutsideInlineCode(proseLines.join("\n"), replace));
      proseLines = [];
    }
  };
  for (const line of text.split("\n")) {
    const bare = line.replace(/\r$/, "");
    if (fence !== null) {
      out.push(line);
      const closer = FENCE_CLOSE.exec(bare)?.[1];
      if (closer && closer[0] === fence[0] && closer.length >= fence.length) {
        fence = null;
      }
      continue;
    }
    const opener = FENCE_OPEN.exec(bare)?.[1];
    if (opener) {
      flushProse();
      fence = opener;
      out.push(line);
      continue;
    }
    proseLines.push(line);
  }
  flushProse();
  return out.join("\n");
}
function stripSentImagePromptMarkers(text, imageCount) {
  return withoutStrippedMarkerSpace(
    text,
    replaceSentImagePromptMarkers(text, (number, marker) =>
      number >= 1 && number <= imageCount ? "" : marker,
    ),
  );
}
function withoutStrippedMarkerSpace(text, stripped) {
  if (stripped === text) {
    return text;
  }
  let result = IMAGE_PROMPT_MARKER_AT_START.test(text)
    ? stripped.replace(HORIZONTAL_WHITESPACE_START, "")
    : stripped;
  if (IMAGE_PROMPT_MARKER_AT_END.test(text)) {
    result = result.replace(HORIZONTAL_WHITESPACE_END, "");
  }
  return result;
}
export { stripSentImagePromptMarkers };
