import { createHash, createHmac, randomBytes } from "node:crypto";
import { basename, isAbsolute } from "node:path";
import { readRasterImageDimensions } from "./raster.mjs";

const PART = 512 * 1024;
const MAX_REFS = 2048;
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_DATA = Math.ceil(MAX_BYTES / 3) * 4;
const types = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp"]);
const mime = (value) => value?.toLowerCase().replace(/^image\/jpg$/, "image/jpeg");
function fail(code = "unavailable", message = code) {
  throw Object.assign(new Error(message), { code });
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
    if (m) {
      try {
        return raster(url.slice(m[0].length).replace(/\s/g, ""), mime(m[1]));
      } catch (error) {
        if (!path) throw error;
      }
    } else if (!path) fail("not_permitted");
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
  let preview;
  try {
    preview = attachment
      ? await call(target.runtimeId, "agentSessionAttachment.read", { path }, signal)
      : await call(
          target.runtimeId,
          "files.readChatImage",
          { worktree: "id:" + target.worktreeId, path },
          signal,
        );
  } catch (error) {
    // The local host hides filesystem error details. Never expose the path.
    if (error?.code === "action_failed") fail("action_failed", "image_unavailable");
    throw error;
  }
  if (preview?.isImage !== true || preview.isBinary !== true) fail("not_permitted");
  return raster(preview.content, mime(preview.mimeType));
}

// A viewed image can be a temporary file. Retain validated bytes for that
// message, separately from permission to read it. No disk or session-log access.
function recentImages() {
  const recent = new Map();
  let bytes = 0;
  function remove(key) {
    const prior = recent.get(key);
    if (!prior) return;
    bytes -= prior.content.length;
    recent.delete(key);
  }
  function put(key, image) {
    remove(key);
    recent.set(key, image);
    bytes += image.content.length;
    while (recent.size > 100 || bytes > 32 * 1024 * 1024) remove(recent.keys().next().value);
  }
  function get(key) {
    const image = recent.get(key);
    if (image) put(key, image);
    return image;
  }
  return { get, put, remove };
}

// Match the editor's prepend and overlap logic. When the tail advances, an
// expanded transcript still displays the prefix that just left the tail.
function grantWindow(previous, page, earlier, refs) {
  let rows = page.entries.map((row) => ({
    id: row.itemId,
    keys: row.images?.map((image) => image.key),
  }));
  let expanded = earlier;
  if (earlier) {
    const ids = new Set(previous?.rows.map((row) => row.id));
    rows = [...rows.filter((row) => row.id && !ids.has(row.id)), ...(previous?.rows ?? [])];
  } else if (previous?.expanded && rows[0]?.id) {
    const overlap = previous.rows.findIndex((row) => row.id === rows[0].id);
    if (overlap >= 0) {
      rows = [...previous.rows.slice(0, overlap), ...rows];
      expanded = true;
    }
  }
  const queue = earlier
    ? (previous?.queue ?? [])
    : (page.queue?.cards ?? []).flatMap((card) => card.imageRefs?.map((ref) => ref.key) ?? []);
  // Keep the recent overlap anchors and older rows with a live image reference.
  // Plain history must not evict the page the user just scrolled to.
  if (rows.length > MAX_REFS * 2) {
    const tail = rows.length - MAX_REFS;
    rows = rows.filter((row, index) => index >= tail || row.keys?.some((key) => refs.has(key)));
  }
  const keys = new Set(queue);
  for (const row of rows) for (const key of row.keys ?? []) keys.add(key);
  return { rows, keys, queue, expanded, scope: page.scope };
}

export function imageService(call, targetFor) {
  const secret = randomBytes(32);
  const refs = new Map();
  const grants = new Map();
  const flights = new Map();
  const transfers = new Map();
  const recent = recentImages();
  let refBytes = 0;
  function bind(target, id, epoch) {
    return (block, item) => {
      const path =
        typeof block.path === "string" && block.path.length <= 8192 ? block.path : undefined;
      const url =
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
            item?.itemId,
            item?.revision,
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
      refs.set(key, { target, id, path, url, size, cacheable: !!(path && item?.itemId) });
      refBytes += size;
      while (refs.size > MAX_REFS || refBytes > 16 * 1024 * 1024) {
        const oldest = refs.keys().next().value;
        refBytes -= refs.get(oldest).size;
        refs.delete(oldest);
        recent.remove(oldest);
        clearTimeout(transfers.get(oldest)?.timer);
        transfers.delete(oldest);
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
    const same = previous?.scope === page.scope ? previous : undefined;
    const next = grantWindow(same, page, earlier, refs);
    grants.delete(slot);
    if (next.keys.size || next.expanded || page.older || next.rows.length) grants.set(slot, next);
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
    if (signal?.aborted || !grants.get(slot)?.keys.has(key)) fail("cancelled");
    let image = recent.get(key) ?? transfers.get(key)?.image;
    if (!offset && !image) {
      let pending = flights.get(key);
      if (!pending) {
        if (flights.size >= 6) fail("rate_limited");
        pending = readPreview(call, source).finally(() => flights.delete(key));
        flights.set(key, pending);
      }
      image = await pending;
    } else if (offset && (!image || image.digest !== digest || offset >= image.content.length)) {
      fail("conflict");
    }
    if (signal?.aborted || !grants.get(slot)?.keys.has(key)) fail("cancelled");
    if (!refs.has(key)) fail("conflict");
    if (!offset && source.cacheable) recent.put(key, image);
    // Pin all six admitted multi-part reads until completion, even if the
    // recent-image budget is exhausted by other panels.
    clearTimeout(transfers.get(key)?.timer);
    transfers.delete(key);
    if (offset + PART < image.content.length) {
      if (transfers.size >= 6) {
        const oldest = transfers.keys().next().value;
        clearTimeout(transfers.get(oldest).timer);
        transfers.delete(oldest);
      }
      const timer = setTimeout(() => transfers.delete(key), 60000);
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
