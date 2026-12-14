import { assert, test } from "orca/testing";
import { cardsFor } from "./queue-model.mjs";

const sessionId = "chat_id_01";
const sample = {
  messageId: "draft-1",
  position: 3,
  state: "waiting",
  body: {
    kind: "message",
    role: "user",
    blocks: [{ type: "text", text: "  안녕\n세계 🎁" }],
    typedBy: { name: "Sample" },
  },
};

test("queue cards preserve order and original text without leaking author or attachment metadata", () => {
  const withImage = {
    ...sample,
    messageId: "img",
    position: 1,
    body: {
      ...sample.body,
      blocks: [...sample.body.blocks, { type: "image-ref", path: "private.jpg" }],
    },
  };
  const cards = cardsFor([sample, withImage], sessionId);
  assert.deepEqual(
    cards.map((c) => c.id),
    ["img", "draft-1"],
  );
  assert.equal(cards[0].images, 1);
  assert.equal(JSON.stringify(cards).includes("private.jpg"), false);
  assert.deepEqual(cards[1], {
    id: "draft-1",
    text: sample.body.blocks[0].text,
  });
});
test("hand-offs disappear, returned cards and rejected submissions stay visible", () => {
  const queue = [
    sample,
    { ...sample, messageId: "retry", position: 4, state: "returned" },
    { ...sample, messageId: "no", position: 5 },
  ];
  const submissions = [
    { queuedMessageId: "draft-1" },
    { queuedMessageId: "retry" },
    { queuedMessageId: "no", dispatchState: "rejected" },
  ];
  const cards = cardsFor(queue, sessionId, { submissions });
  assert.deepEqual(
    cards.map((c) => c.id),
    ["retry", "no"],
  );
  assert.equal(cards[0].status, "보내지 못함");
});

test("missing queue, duplicate identities and terminal identifiers fail closed", () => {
  assert.deepEqual(cardsFor(null, sessionId), []);
  assert.throws(() => cardsFor(undefined, sessionId), { code: "unavailable" });
  assert.throws(() => cardsFor([sample, sample], sessionId), { code: "unavailable" });
  assert.throws(() => cardsFor([sample], "term_00000"), { code: "invalid_params" });
});

test("paused messages show attachment names and image counts without exposing their paths", () => {
  const path = "/home/test/agent-session-attachments/12345678-1234-1234-1234-123456789abc/note.txt";
  const blocks = [
    { type: "text", text: "사진\n[Image #1] @" + path },
    { type: "image-ref", path: "/home/test/photo.png" },
  ];
  const [photo] = cardsFor(
    [{ ...sample, paused: true, body: { ...sample.body, blocks } }],
    sessionId,
  );
  assert.deepEqual(photo, {
    id: "draft-1",
    text: "사진",
    files: ["note.txt"],
    images: 1,
    status: "일시 중지됨",
  });
});

test("automation cards use the automation name and never include the underlying task", () => {
  const body = {
    ...sample.body,
    origin: "automation-run",
    automationRun: { automation: { name: "매일 보고" } },
  };
  assert.deepEqual(cardsFor([{ ...sample, body }], sessionId), [
    { id: "draft-1", text: "매일 보고" },
  ]);
});
