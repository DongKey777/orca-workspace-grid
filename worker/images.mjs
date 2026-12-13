import { createHash, createHmac, randomBytes } from "node:crypto";
import { basename, isAbsolute } from "node:path";
import { readRasterImageDimensions } from "./raster.mjs";

const PART = 512 * 1024;
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_DATA = Math.ceil(MAX_BYTES / 3) * 4;
const types = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp"]);
const mime = (value) => value?.toLowerCase().replace(/^image\/jpg$/, "image/jpeg");
function fail(code = "unavailable") {
  throw Object.assign(new Error(code), { code });
}

// Only host-typed image references participate. Never treat prose, shell
// commands or arbitrary Markdown links as requests for files.
export function toolImages(body) {
  if (body.state !== "completed") return [];
  const sources = new Set();
  for (const value of Array.isArray(body.outputImagePaths) ? body.outputImagePaths : [])
    if (typeof value === "string" && isAbsolute(value)) sources.add(value);
  if (!body.mcpIdentity && /^(read|read_file|view_file|view_image)$/i.test(body.name)) {
    const args = body.input;
    const path = args?.file_path ?? args?.filePath ?? args?.path ?? args?.absolute_path;
    if (
      typeof path === "string" &&
      isAbsolute(path) &&
      /\.(png|jpe?g|gif|webp|bmp)$/i.test(path) &&
      !args.command &&
      !args.cmd
    )
      sources.add(path);
  }
  return Array.from(sources, (path) => ({ path }));
}

function raster(content, type) {
  if (
    !types.has(type) ||
    typeof content !== "string" ||
    !content ||
    content.length > MAX_DATA ||
    content.length % 4 !== 0
  )
    fail();
  const data = Buffer.from(content, "base64");
  if (data.length > MAX_BYTES || data.toString("base64") !== content) fail();
  const dimensions = readRasterImageDimensions(data);
  if (
    !dimensions ||
    dimensions.width > 32768 ||
    dimensions.height > 32768 ||
    dimensions.width * dimensions.height > 32 * 1024 * 1024
  )
    fail("too_large");
  return { type, content, digest: createHash("sha256").update(data).digest("hex") };
}

async function readPreview(call, source, signal) {
  const { target, path, url } = source;
  if (url) {
    const m = /^data:(image\/(?:png|jpeg|jpg|gif|webp|bmp));base64,/i.exec(url);
    if (!m) fail("not_permitted");
    return raster(url.slice(m[0].length).replace(/\s/g, ""), mime(m[1]));
  }
  if (
    !path ||
    !isAbsolute(path) ||
    path.includes("\0") ||
    path.startsWith("//") ||
    !target.worktreeId
  )
    fail("not_permitted");
  const attachment = path.split("/").includes("agent-session-attachments");
  const preview = attachment
    ? await call(target.runtimeId, "agentSessionAttachment.read", { path }, signal)
    : await call(
        target.runtimeId,
        "files.readChatImage",
        { worktree: "id:" + target.worktreeId, path },
        signal,
      );
  if (preview?.isImage !== true || preview.isBinary !== true) fail("not_permitted");
  return raster(preview.content, mime(preview.mimeType));
}

export function imageService(call, targetFor) {
  const secret = randomBytes(32);
  const refs = new Map();
  const grants = new Map();
  const flights = new Map();
  const transfers = new Map();
  let refBytes = 0;
  function bind(target, id, epoch) {
    return (block) => {
      const path =
        typeof block.path === "string" && block.path.length <= 8192 ? block.path : undefined;
      const url =
        !path &&
        typeof block.url === "string" &&
        /^data:image\//i.test(block.url) &&
        block.url.length <= MAX_DATA
          ? block.url
          : undefined;
      const key = createHmac("sha256", secret)
        .update(
          JSON.stringify([
            target.runtimeId,
            id,
            target.sessionId,
            target.worktreeId,
            epoch,
            path,
            url,
          ]),
        )
        .digest("hex");
      const size = (path?.length ?? 0) + (url?.length ?? 0);
      const existing = refs.get(key);
      if (existing) {
        refs.delete(key);
        refBytes -= existing.size;
      }
      refs.set(key, { target, id, path, url, size });
      refBytes += size;
      while (refs.size > 2048 || refBytes > 16 * 1024 * 1024) {
        const oldest = refs.keys().next().value;
        refBytes -= refs.get(oldest).size;
        refs.delete(oldest);
      }
      const alt =
        typeof block.alt === "string" && block.alt.trim()
          ? block.alt
          : path
            ? basename(path)
            : "이미지";
      return { key, alt: alt.slice(0, 180) };
    };
  }

  // Each editor may load only references returned by its own latest history pages.
  function grant(caller, page, earlier = false) {
    if (!caller) return;
    const slot = JSON.stringify([caller, page.id]);
    const previous = grants.get(slot);
    if (earlier && previous && previous.scope !== page.scope) return;
    grants.delete(slot);
    const keys = new Set(page.entries.flatMap((e) => e.images?.map((i) => i.key) ?? []));
    for (const card of page.queue?.cards ?? [])
      for (const ref of card.imageRefs ?? []) keys.add(ref.key);
    const older = previous && previous.scope === page.scope ? previous.older : new Set();
    if (earlier) for (const key of keys) older.add(key);
    if (earlier && previous) for (const key of previous.keys) keys.add(key);
    for (const key of older) {
      if (!refs.has(key)) older.delete(key);
      else keys.add(key);
    }
    if (!keys.size) return;
    grants.set(slot, { keys, older, scope: page.scope });
    while (grants.size > 64) grants.delete(grants.keys().next().value);
  }
  async function read(input, signal, caller) {
    const { key, offset, digest } = input;
    if (
      typeof key !== "string" ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset % PART !== 0 ||
      offset >= MAX_DATA ||
      (offset && typeof digest !== "string")
    )
      fail("invalid_params");
    const source = refs.get(key);
    if (!caller || !source || !call) fail("not_permitted");
    const slot = JSON.stringify([caller, source.id]);
    if (!grants.get(slot)?.keys.has(key)) fail("not_permitted");
    const current = await targetFor(source.id, signal);
    if (
      !current ||
      current.runtimeId !== source.target.runtimeId ||
      current.sessionId !== source.target.sessionId ||
      current.worktreeId !== source.target.worktreeId
    )
      fail("conflict");
    let image;
    if (offset === 0) {
      let pending = flights.get(key);
      if (!pending) {
        if (flights.size >= 6) fail("rate_limited");
        pending = readPreview(call, source).finally(() => flights.delete(key));
        flights.set(key, pending);
      }
      image = await pending;
    } else {
      image = transfers.get(key)?.image;
      if (!image || image.digest !== digest || offset >= image.content.length) fail("conflict");
    }
    if (signal?.aborted || !grants.get(slot)?.keys.has(key)) fail("cancelled");
    if (image.content.length > PART && !offset) {
      clearTimeout(transfers.get(key)?.timer);
      transfers.delete(key);
      if (transfers.size >= 4) {
        const oldest = transfers.keys().next().value;
        clearTimeout(transfers.get(oldest).timer);
        transfers.delete(oldest);
      }
      const timer = setTimeout(() => transfers.delete(key), 30000);
      timer.unref?.();
      transfers.set(key, { image, timer });
    }
    return {
      key,
      offset,
      digest: image.digest,
      type: image.type,
      total: image.content.length,
      content: image.content.slice(offset, offset + PART),
    };
  }
  return { bind, grant, read };
}
