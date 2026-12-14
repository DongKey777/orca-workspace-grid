// node --test worker/grid.test.mjs uses an in-memory fake, never a real Orca profile.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createGrid, failure } from "./grid.mjs";

const a = "session_A",
  b = "session_B",
  term = "session_T";
const row = (id, updatedAt) => ({
  kind: "chat",
  orcaSessionId: id,
  title: "Same title",
  agent: "codex",
  workspace: "main",
  updatedAt,
  state: "working",
  lastAssistantMessage: "private",
  worktreeId: "/secret/path",
});
const list = () => ({
  agents: [row(a, 30), row(b, 40), row(a, 1), { ...row(term, 50), kind: "terminal" }],
});
const accepted = (id) => ({
  status: "accepted",
  receipt: { kind: "chat", orcaSessionId: id, requestId: "request-id" },
});
const message = () => ({ id: a, text: "--now=1\n$(echo ignored) 오르카", nonce: randomUUID() });

test("only addressable chats, newest first, deduplicated and no extra CLI fields", async () => {
  const g = createGrid(list);
  const { sessions } = await g.list({});
  assert.deepEqual(
    sessions.map((s) => [s.id, s.updatedAt]),
    [
      [b, 40],
      [a, 30],
    ],
  );
  assert.doesNotMatch(JSON.stringify(sessions), /private|secret/);
});
test("coalesces list and same-session reads, retaining chronological entries and pending flags", async () => {
  const calls = [];
  const g = createGrid((args) => {
    calls.push(args);
    return args[0] === "list"
      ? list()
      : {
          kind: "chat",
          orcaSessionId: a,
          entries: [
            { kind: "message", role: "user", text: "hello" },
            { kind: "tool", name: "tool", state: "running" },
            { kind: "approval", text: "review", pending: true },
            { kind: "question", text: "q", pending: false },
            { kind: "error", text: "cancelled", shortened: true },
          ],
        };
  });
  const [r] = await Promise.all([g.read({ id: a }), g.read({ id: a }), g.list({})]);
  assert.deepEqual(calls, [["list"], ["read", "orca_session_id:" + a, "--limit", "100"]]);
  assert.deepEqual(
    r.entries.map((e) => e.kind),
    ["message", "tool", "approval", "question", "error"],
  );
  assert.equal(r.entries[2].pending, true);
  assert.equal(r.entries[3].pending, false);
  assert.equal(r.truncated, true);
});
test("wrong-session CLI responses never reach the caller", async () => {
  const g = createGrid((args) =>
    args[0] === "list"
      ? list()
      : args[0] === "read"
        ? { kind: "chat", orcaSessionId: b, entries: [] }
        : accepted(b),
  );
  await assert.rejects(g.read({ id: a }), { code: "conflict" });
  await assert.rejects(g.send(message()), { code: "conflict" });
});
test("never sends to a terminal, a disappeared session, or a syntactically invalid target", async () => {
  let current = list();
  const g = createGrid((args) => {
    assert.equal(args[0], "list");
    return current;
  });
  await g.list();
  await assert.rejects(g.send({ ...message(), id: term }), { code: "not_permitted" });
  current = { agents: [] };
  await assert.rejects(g.send(message()), { code: "not_permitted" });
  await assert.rejects(g.send({ ...message(), id: "--text=bad" }), { code: "invalid_params" });
  await assert.rejects(g.send({ ...message(), text: "\0" }), { code: "invalid_params" });
  await assert.rejects(g.send({ ...message(), text: "🤖".repeat(9000) }), { code: "too_large" });
  await assert.rejects(g.send({ ...message(), command: "launch" }), { code: "invalid_params" });
});
test("double submit is one send, flag-like text remains one value, nonce cannot be retargeted", async () => {
  const sends = [];
  const g = createGrid((args) => {
    if (args[0] === "list") return list();
    sends.push(args);
    return accepted(a);
  });
  const x = message();
  const [r, other] = await Promise.all([g.send(x), g.send({ ...x })]);
  assert.equal(r.accepted, true);
  assert.equal(r.requestId, "request-id");
  assert.deepEqual(r, other);
  await g.send(x);
  await assert.rejects(g.send({ ...x, id: b }), { code: "conflict" });
  await assert.rejects(g.send({ ...x, text: "mutated" }), { code: "conflict" });
  assert.deepEqual(sends, [["send", "orca_session_id:" + a, "--text=" + x.text]]);
});
test("no implicit retries after a send with uncertain outcome", async () => {
  let calls = 0;
  const g = createGrid((args) => {
    if (args[0] === "list") return list();
    calls++;
    throw failure("timeout");
  });
  const x = message();
  for (let i = 0; i < 2; i++) await assert.rejects(g.send(x), { code: "timeout" });
  assert.equal(calls, 1);
});
test("cancelling while validating does not start a send", async () => {
  const abort = new AbortController();
  const g = createGrid((args) => {
    assert.equal(args[0], "list");
    abort.abort();
    return list();
  });
  await assert.rejects(g.send(message(), abort.signal), { code: "cancelled" });
});
test("large replies keep newest entries and stay within IPC limit", async () => {
  const g = createGrid((args) =>
    args[0] === "list"
      ? list()
      : {
          kind: "chat",
          orcaSessionId: a,
          entries: [
            ...Array(12).fill({ kind: "message", role: "assistant", text: "가".repeat(120000) }),
            { kind: "message", role: "user", text: "latest" },
          ],
        },
  );
  const r = await g.read({ id: a });
  assert.ok(Buffer.byteLength(JSON.stringify(r)) < 1024 ** 2);
  assert.equal(r.truncated, true);
  assert.equal(r.entries.at(-1).text, "latest");
});
test("simultaneous reads of six sessions do not launch unbounded processes", async () => {
  const ids = Array.from({ length: 6 }, (_, n) => "session_" + n);
  let peak = 0,
    active = 0;
  const g = createGrid(async (args) => {
    if (args[0] === "list") return { agents: ids.map(row) };
    active++;
    peak = Math.max(active, peak);
    await new Promise((resolve) => setImmediate(resolve));
    active--;
    return { kind: "chat", orcaSessionId: args[1].split(":")[1], entries: [] };
  });
  const pages = await Promise.all(ids.map((id) => g.read({ id })));
  assert.deepEqual(
    pages.map((x) => x.id),
    ids,
  );
  assert.ok(peak <= 3);
});

test("unchanged reads skip retransmission per caller and include every visible status in the version", async () => {
  const page = {
    kind: "chat",
    orcaSessionId: a,
    state: "working",
    entries: [
      { kind: "message", role: "system", text: "New context" },
      { kind: "approval", text: "Confirm", pending: true },
      { kind: "tool", name: "shell", state: "running" },
    ],
  };
  const g = createGrid((args) => (args[0] === "list" ? list() : page));
  const original = await g.read({ id: a });
  assert.equal(original.entries[0].role, "system");
  const [same, first] = await Promise.all([
    g.read({ id: a, ifVersion: original.version }),
    g.read({ id: a }),
  ]);
  assert.deepEqual(same, { id: a, version: original.version, unchanged: true });
  assert.deepEqual(first, original);
  let before = original.version;
  for (const change of [
    () => (page.entries[2].state = "failed"),
    () => (page.entries[1].pending = false),
    () => (page.state = "done"),
    () => (page.entries[0].text = "Context was cleared"),
    () => (page.limited = true),
  ]) {
    change();
    const next = await g.read({ id: a, ifVersion: before });
    assert.ok(next.entries);
    assert.notEqual(next.version, before);
    before = next.version;
  }
  await assert.rejects(g.read({ id: a, ifVersion: {} }), { code: "invalid_params" });
});

test("a forced inventory refresh removes closed chats from the allowed set immediately", async () => {
  let open = true;
  const g = createGrid((args) => {
    assert.equal(args[0], "list");
    return open ? list() : { agents: [] };
  });
  await g.list();
  open = false;
  assert.deepEqual(await g.list({ fresh: true }), { sessions: [] });
  await assert.rejects(g.read({ id: a }), { code: "not_permitted" });
});

test("older listings show the project without leaking worktree paths or truncating branch labels", async () => {
  const g = createGrid(() => ({
    agents: [
      {
        ...row(a, 2),
        worktreeId: "repo-id::/Users/example/orca/workspaces/samples/feature",
        workspace: "feature/foo",
      },
      {
        ...row(b, 1),
        repo: "C:\\Users\\example\\custom",
        workspace: "/Users/example/custom/checkout",
      },
    ],
  }));
  const { sessions } = await g.list();
  assert.deepEqual(
    sessions.map((s) => [s.project, s.workspace]),
    [
      ["samples", "feature/foo"],
      ["custom", "checkout"],
    ],
  );
  assert.ok(!JSON.stringify(sessions).includes("example"));
});

test("report a host queue receipt and discard its private routing details", async () => {
  const response = accepted(a);
  response.receipt.delivery = "admitted_queued";
  response.receipt.chat = { epoch: "private" };
  const g = createGrid((args) => (args[0] === "list" ? list() : response));
  assert.deepEqual(await g.send(message()), {
    id: a,
    accepted: true,
    requestId: "request-id",
    delivery: "admitted_queued",
  });
});

test("completion checks accept only a receipt issued here for this exact session", async () => {
  const calls = [];
  const grid = createGrid((args) => {
    calls.push(args[0]);
    if (args[0] === "list") return list();
    if (args[0] === "send") return accepted(a);
    return { requestId: "request-id", orcaSessionId: a, status: "done", outcome: "success" };
  });
  const input = { id: a, requestId: "request-id" };
  await assert.rejects(grid.wait(input), { code: "not_permitted" });
  await grid.send(message());
  await assert.rejects(grid.wait({ ...input, id: b }), { code: "not_permitted" });
  assert.deepEqual(await grid.wait(input), { id: a, done: true, outcome: "success" });
  await assert.rejects(grid.wait(input), { code: "not_permitted" });
  assert.deepEqual(calls, ["list", "send", "wait"]);
});

test("distinguish identical workspace labels across projects without leaking routes; report an incomplete listing", async () => {
  const g = createGrid(() => ({
    truncated: true,
    agents: [
      { ...row(a, 31), repo: "app", worktreeId: "repoA::/private/checkout-a" },
      { ...row(b, 21), repo: "app", worktreeId: "repoB::/private/checkout-b" },
    ],
  }));
  const data = await g.list();
  assert.equal(data.partial, true);
  const [left, right] = data.sessions;
  assert.notEqual(left.projectId, right.projectId);
  assert.notEqual(left.disambiguator, right.disambiguator);
  assert.doesNotMatch(JSON.stringify(data), /private|repoA|checkout-/);
});

test("only an explicit steer adds --now, and retries cannot switch modes", async () => {
  const sends = [];
  const grid = createGrid((args) => {
    if (args[0] === "list") return list();
    sends.push(args);
    return accepted(a);
  });
  const input = { ...message(), text: "> 원문\n\n--now\n한글 '인용'\n" };
  for (const steer of ["true", null, 1, {}])
    await assert.rejects(grid.send({ ...input, steer }), { code: "invalid_params" });
  await assert.rejects(grid.send({ ...input, attachments: ["file"] }), { code: "invalid_params" });
  await grid.send(input);
  await grid.send({ ...input, steer: false });
  await assert.rejects(grid.send({ ...input, steer: true }), { code: "conflict" });
  const immediate = { ...input, nonce: randomUUID(), steer: true };
  await grid.send(immediate);
  await assert.rejects(grid.send({ ...immediate, steer: false }), { code: "conflict" });
  assert.deepEqual(sends, [
    ["send", "orca_session_id:" + a, "--text=" + input.text],
    ["send", "orca_session_id:" + a, "--text=" + input.text, "--now"],
  ]);
});

test("send refuses a visible id whose owner changed during the final inventory check", async () => {
  const data = list();
  const grid = createGrid(([verb]) => {
    assert.equal(verb, "list");
    return data;
  });
  await grid.list();
  data.runtimeId = "another_runtime";
  await assert.rejects(grid.send(message()), { code: "conflict" });
});
