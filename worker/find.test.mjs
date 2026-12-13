import { assert, test } from "orca/testing";
import { chatScope } from "./native-chat.mjs";
import { createFind } from "./find.mjs";

function fixture() {
  const target = { sessionId: "native-session", runtimeId: "host", worktreeId: "project" };
  const state = { epoch: "first", calls: [], target };
  const input = {
    id: "example-1",
    scope: chatScope(target, state.epoch),
    query: "답변",
    before: 61,
  };
  const text = (itemId, sequence, value) => ({
    itemId,
    sequence,
    body: { kind: "message", role: "assistant", blocks: [{ type: "text", text: value }] },
  });
  const find = createFind(
    async (runtime, method, args) => {
      assert.equal(runtime, target.runtimeId);
      assert.equal(args.sessionId, target.sessionId);
      state.calls.push(method);
      if (method === "agentSession.find") {
        assert.deepEqual(args.range, { from: 61, to: 61 });
        if (state.after) state.epoch = state.after;
        return {
          complete: true,
          totalMatches: 5,
          before: 2,
          match: { itemId: "a", sequence: state.match ?? 5, occurrence: 1, index: 1 },
        };
      }
      assert.equal(method, "agentSession.history");
      const page = {
        sessionId: target.sessionId,
        epoch: state.epoch,
        direction: args.direction,
        items: [],
      };
      if (args.direction === "before") {
        assert.deepEqual(args.cursor, { epoch: "first", sequence: 6 });
        page.items = [
          text("u", 1, "앞의 질문"),
          { ...text("b", 2, "ignored"), agentId: "child" },
          text("a", 5, "답변 그리고 답변"),
        ];
      }
      return { ok: true, page };
    },
    async () => state.target,
  );
  return { find, input, state };
}

test("find counts only older history and opens the selected row in a bounded window", async () => {
  const { find, input, state } = fixture();
  assert.deepEqual(await find(input), { count: 2 });
  assert.deepEqual(await find({ ...input, index: 1 }), {
    count: 2,
    window: {
      itemId: "a",
      occurrence: 1,
      entries: [
        { itemId: "u", role: "assistant", text: "앞의 질문" },
        { itemId: "a", role: "assistant", text: "답변 그리고 답변" },
      ],
    },
  });
  assert.deepEqual(await find({ ...input, index: 2 }), { count: 2 });
  assert.equal(state.calls.filter((m) => m === "agentSession.find").length, 3);
});

test("find rejects replaced scopes, abandoned requests and history mismatches", async () => {
  const { find, input, state } = fixture();
  await assert.rejects(find(input, AbortSignal.abort()), /cancelled/);
  await assert.rejects(find({ ...input, query: "한".repeat(900) }), /too_large/);
  await assert.rejects(find({ ...input, sessionId: "forged" }), /invalid_params/);
  await assert.rejects(find({ ...input, scope: "f".repeat(64) }), /conflict/);
  state.match = 61;
  await assert.rejects(find({ ...input, index: 1 }), /conflict/);
  state.after = "second";
  await assert.rejects(find(input), /conflict/);
  state.target = null;
  await assert.rejects(find(input), /not_permitted/);
});
