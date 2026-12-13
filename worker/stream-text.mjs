// Orca v1.4.308 src/shared/agent-session/view/live-read/agent-session-text-append.ts
var MAX_REPLY_APPEND_BASES = 8;
var MAX_TEXT_APPEND_BASES = 16;
function growingText(item, rules) {
  const { body } = item;
  if (item.shortened) {
    return null;
  }
  if (body.kind === "tool-call") {
    return rules.toolOutputAppend === 1 && body.output ? body.output.head : null;
  }
  if (body.kind !== "message" || body.role !== "assistant" && body.role !== "reasoning" || body.blocks.length !== 1 || body.blocks[0]?.type !== "text") {
    return null;
  }
  return body.blocks[0].text;
}
function isFinished(item) {
  const { body } = item;
  return body.kind === "tool-call" ? body.state !== "running" : body.kind === "message" && body.completedAt !== void 0;
}
function isTextAppendItem(item) {
  if (!("textAppend" in item)) {
    return false;
  }
  const append = item.textAppend;
  return typeof append === "object" && append !== null && "from" in append && typeof append.from === "number" && "text" in append && typeof append.text === "string";
}
function withText(item, text) {
  const { body } = item;
  if (body.kind === "tool-call" && body.output) {
    return { ...item, body: { ...body, output: { ...body.output, head: text } } };
  }
  if (body.kind !== "message" || body.blocks[0]?.type !== "text") {
    return item;
  }
  return { ...item, body: { ...body, blocks: [{ ...body.blocks[0], text }] } };
}
function textAppendStream(rules, mapItem) {
  const bases = /* @__PURE__ */ new Map();
  const turnOf = /* @__PURE__ */ new Map();
  let epoch = null;
  const note = (item) => {
    bases.delete(item.itemId);
    turnOf.delete(item.itemId);
    const text = growingText(item, rules);
    if (text === null || isFinished(item)) {
      return;
    }
    bases.set(item.itemId, text);
    if (item.turnScope?.kind === "turn") {
      turnOf.set(item.itemId, item.turnScope.turnItemId);
    }
    const limit = rules.toolOutputAppend === 1 ? MAX_TEXT_APPEND_BASES : MAX_REPLY_APPEND_BASES;
    const oldest = bases.size > limit ? bases.keys().next().value : void 0;
    if (oldest !== void 0) {
      bases.delete(oldest);
      turnOf.delete(oldest);
    }
  };
  const stream = (event) => {
    if (event.type === "end") {
      return event;
    }
    if (event.type === "snapshot" || event.type === "reset") {
      bases.clear();
      turnOf.clear();
      epoch = event.page.epoch;
      event.page.items.forEach(note);
      return event;
    }
    if (event.batch.cursor.epoch !== epoch) {
      bases.clear();
      turnOf.clear();
      epoch = event.batch.cursor.epoch;
    }
    for (const itemId of event.batch.removedItemIds) {
      bases.delete(itemId);
      turnOf.delete(itemId);
    }
    let changed = false;
    const items = [];
    for (const item of event.batch.items) {
      const mapped = mapItem(bases.get(item.itemId) ?? void 0, item);
      if (mapped === null) {
        return null;
      }
      changed ||= mapped !== item;
      items.push(mapped);
      note("textAppend" in mapped ? item : mapped);
    }
    return changed ? { ...event, batch: { ...event.batch, items } } : event;
  };
  return Object.assign(stream, {
    holds: (itemId) => {
      const base = bases.get(itemId);
      return base === null ? null : base !== void 0;
    },
    release: (turnItemIds) => {
      for (const itemId of bases.keys()) {
        const turn = turnOf.get(itemId);
        if (!turnItemIds || turn !== void 0 && turnItemIds.has(turn)) {
          bases.set(itemId, null);
          turnOf.delete(itemId);
        }
      }
    }
  });
}
function createAgentSessionTextAppendReader(rules) {
  return textAppendStream(rules, (base, item) => {
    if (!("textAppend" in item)) {
      return item;
    }
    if (!isTextAppendItem(item)) {
      return null;
    }
    const { textAppend, ...rest } = item;
    if (base === void 0 || base.length !== textAppend.from || growingText(rest, rules) !== "") {
      return null;
    }
    return withText(rest, base + textAppend.text);
  });
}
export {
  createAgentSessionTextAppendReader
};
