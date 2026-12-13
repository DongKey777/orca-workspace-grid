import { assert, test } from "orca/testing";
import { parseReply, quoteReply, replyExcerpt } from "./reply";

test("native replies round-trip multiline quotes while preserving draft line endings", () => {
  const quote = { author: "assistant" as const, label: "Codex", excerpt: "첫 문장\n\n다음 문장" };
  const rest = "\r\n  이어서\r\n질문 ";
  const sent = quoteReply(rest, quote);
  assert.equal(
    sent,
    "> Replying to the earlier message from Codex:\n> 첫 문장\n>\n> 다음 문장\n\n" + rest,
  );
  assert.deepEqual(parseReply(sent), { ...quote, rest });
  assert.equal(replyExcerpt(sent), "이어서\n질문");
});

test("user replies, bare quote lines and invalid headers", () => {
  const quote = { author: "user" as const, label: null, excerpt: "" };
  assert.equal(quoteReply("", quote), "> Replying to my earlier message:\n>");
  assert.deepEqual(parseReply("> Replying to my earlier message:\r\n>\r\n\r\n답장"), {
    ...quote,
    rest: "답장",
  });
  for (const s of [
    "> Replying to my earlier message:",
    "> Replying to someone:\n> x",
    "> Replying to my earlier message:\nplain",
    "본문",
  ])
    assert.equal(parseReply(s), null);
});

test("reply excerpts skip fences, trim markdown markers and cap at 500 Unicode characters", () => {
  assert.equal(
    replyExcerpt("# 제목\n> 인용\n~~~js\nlet x=1\n~~~\n - 끝"),
    "제목\n인용\nlet x=1\n끝",
  );
  assert.equal(replyExcerpt("🚗".repeat(500)), "🚗".repeat(500));
  assert.equal(replyExcerpt("🚗".repeat(501)), "🚗".repeat(499) + "…");
});
