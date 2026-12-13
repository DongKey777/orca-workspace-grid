import { assert, test } from "orca/testing";
import { cardsFor, queueParams } from "./queue-model.mjs";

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
// Native renderer and host digests for this fixture, including leading spaces and Unicode.
const expectedBodyFingerprint = "94f1fc00c3e2c3309c706c6d1c423800fb899ecd418ffea47fd4a5dd4baab3c6";
const clientOperationId = "1797111222333-0123456789abcdef0123456789abcdef";
const card = cardsFor([sample], sessionId)[0];
const target = { sessionId, card, runtimeFence: 25, clientOperationId };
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
  assert.equal(cards[0].editable, false);
  assert.equal(cards[0].images, 1);
  assert.equal(JSON.stringify(cards).includes("private.jpg"), false);
  assert.deepEqual(cards[1], {
    id: "draft-1",
    text: sample.body.blocks[0].text,
    fingerprint: expectedBodyFingerprint,
    editable: true,
    removable: true,
  });
  assert.notEqual(cardsFor([sample], "chat_id_02")[0].fingerprint, expectedBodyFingerprint);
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
test("edit holds use their own identity and only acquisition compares the draft", () => {
  for (const action of ["acquire", "renew", "release"]) {
    const r = queueParams({ action, sessionId, card, editId: "hold_1" });
    assert.equal(r.method, "agentSession.queuedMessageEditHold");
    assert.deepEqual(r.params, {
      action,
      sessionId,
      messageId: card.id,
      editId: "hold_1",
      ...(action === "acquire" ? { expectedBodyFingerprint } : {}),
    });
  }
});
test("native edit and withdrawal have different fenced payloads and neither sends a message", () => {
  const text = "수정 2 🐟";
  const common = { sessionId, expectedRuntimeFence: 25, clientOperationId };
  assert.deepEqual(queueParams({ ...target, action: "update", text }), {
    method: "agentSession.queuedMessageUpdate",
    params: {
      messageId: card.id,
      expectedBodyFingerprint,
      text,
      envelope: {
        ...common,
        payloadFingerprint: "9d815b4c4fd625b28adabf9ae264b15da18d53baecd83fd88a2a86267546f86a",
      },
    },
  });
  assert.deepEqual(queueParams({ ...target, action: "delete" }), {
    method: "agentSession.queuedMessageDelete",
    params: {
      messageId: card.id,
      envelope: {
        ...common,
        payloadFingerprint: "99d1d004ea3d9b4e33704f85f07f3a938fed618e71870213f70cb2c7dea043b3",
      },
    },
  });
});
test("a plain text replacement cannot drop commands, attachments or selected skills", () => {
  for (const extra of [
    { command: { name: "compact" } },
    { skills: [{ name: "build", path: "task" }] },
    { blocks: [{ type: "image-ref", path: "photo.png" }] },
    { origin: "automation-run" },
    { from: { title: "other" } },
  ]) {
    const [special] = cardsFor([{ ...sample, body: { ...sample.body, ...extra } }], sessionId);
    assert.equal(special.editable, false);
    assert.throws(
      () => queueParams({ ...target, card: special, action: "update", text: "replace" }),
      /not_permitted/,
    );
  }
});
test("missing queue, duplicate identities, bad fences and unknown operations fail closed", () => {
  assert.deepEqual(cardsFor(null, sessionId), []);
  assert.throws(() => cardsFor(undefined, sessionId), /unavailable/);
  assert.throws(() => cardsFor([sample, sample], sessionId), /unavailable/);
  assert.throws(
    () => queueParams({ ...target, action: "delete", sessionId: "term_00000" }),
    /invalid_params/,
  );
  assert.throws(() => queueParams({ ...target, action: "delete", runtimeFence: 0 }), /conflict/);
  assert.throws(() => queueParams({ ...target, action: "send" }), /not_permitted/);
  assert.throws(() => queueParams({ ...target, action: "unknown" }), /invalid_params/);
  assert.throws(() => queueParams({ ...target, action: "update", text: "  " }), /invalid_params/);
  assert.throws(
    () => queueParams({ ...target, action: "update", text: "🎁".repeat(65537) }),
    /too_large/,
  );
});

test("editing a personal attachment preserves the original image unless explicitly changed", () => {
  const attachment = {
    type: "image-ref",
    path: "/home/test/agent-session-attachments/file/image.png",
  };
  const [photo] = cardsFor(
    [
      {
        ...sample,
        body: { ...sample.body, blocks: [{ type: "text", text: "photo [Image #1]" }, attachment] },
      },
    ],
    sessionId,
  );
  assert.equal(photo.text, "photo");
  assert.equal(photo.editable, true);
  const save = (params) =>
    queueParams({ ...target, action: "update", card: photo, ...params }).params;
  const edited = save({ text: "다시" });
  assert.equal(edited.text, "다시\n[Image #1]");
  assert.ok(!Object.hasOwn(edited, "images"));
  assert.deepEqual(save({ text: "첨부 제거", images: [] }).images, []);
  assert.equal(save({ text: "", images: [attachment] }).text, "[Image #1]");
  assert.throws(() => save({ text: "", images: [] }), /invalid_params/);
});
