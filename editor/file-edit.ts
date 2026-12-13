import { loadSideFile, type SideFile, type FileSource } from "./side-file";
import { newId } from "./sync";
import { base64 } from "./upload";

export type WorkspaceSource = Extract<FileSource, { href: string }>;
export type Snapshot = { text: string; revision: string };

export function snapshot(file: SideFile): Snapshot | undefined {
  return file.kind === "text" && file.revision
    ? { text: file.text.replace(/\r\n/g, "\n"), revision: file.revision }
    : undefined;
}

const chunkSize = 36 * 1024;
export async function writeText(source: WorkspaceSource, revision: string, text: string) {
  if (text.length > 512 * 1024) throw { code: "too_large" };
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > 512 * 1024) throw { code: "too_large" };
  if (new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes) !== text)
    throw { code: "invalid_params" };
  const nonce = newId();
  for (let offset = 0; offset <= bytes.length; offset += chunkSize) {
    const chunk = bytes.slice(offset, offset + chunkSize);
    const response = await orca.plugin.request("grid.saveFile", {
      ...source,
      revision,
      nonce,
      offset,
      size: bytes.length,
      content: base64(chunk.buffer),
    });
    if (response.received !== offset + chunk.length) throw Error("invalid receipt");
    if (response.received === bytes.length && response.revision) return response.revision;
  }
  throw Error("missing receipt");
}

function saveError(reason: unknown) {
  switch ((reason as { code?: string })?.code) {
    case "conflict":
      return "원본 파일이나 채팅이 바뀌어 저장하지 못했어요.";
    case "too_large":
      return "파일이 커서 저장할 수 없어요. 최대 크기는 512 KiB입니다.";
    case "not_permitted":
      return "이 파일에 쓸 수 없어요. 파일과 작업 공간의 권한을 확인하세요.";
    case "invalid_params":
      return "파일에 저장할 수 없는 문자가 있어요.";
    default:
      return "저장 결과를 확인하지 못했어요. 편집한 내용은 이 탭에 남아 있어요.";
  }
}

// A receipt advances the baseline for the exact snapshot sent. Typing during
// the request always belongs to the next save.
export class WorkingCopy {
  text: string;
  error = "";
  conflict?: Snapshot;
  pending?: Promise<boolean>;
  constructor(
    readonly source: WorkspaceSource,
    readonly path: string,
    public base: Snapshot,
    readonly notify: () => void,
  ) {
    this.text = base.text;
  }
  get dirty() {
    return this.text !== this.base.text;
  }
  update(text: string) {
    const before = this.dirty;
    this.text = text;
    if (before !== this.dirty) this.notify();
  }
  save(overwrite = false): Promise<boolean> {
    if (this.pending) return this.pending;
    if (!this.dirty && !overwrite) return Promise.resolve(true);
    if (this.conflict && !overwrite) return Promise.resolve(false);
    const sent = this.text;
    const revision = overwrite ? this.conflict?.revision : this.base.revision;
    if (!revision) return Promise.resolve(false);
    this.error = "";
    this.pending = writeText(this.source, revision, sent)
      .then((next) => {
        this.base = { text: sent, revision: next };
        this.conflict = undefined;
        return !this.dirty;
      })
      .catch(async (err) => {
        this.error = saveError(err);
        if ((err as { code?: string })?.code === "conflict") {
          this.conflict = undefined;
          const disk = await loadSideFile(this.source).catch(() => undefined);
          const fresh = disk && disk.path === this.path && snapshot(disk);
          if (fresh && fresh.text === sent) {
            this.base = fresh;
            this.error = "";
            return !this.dirty;
          }
          if (fresh) this.conflict = fresh;
        }
        return false;
      })
      .finally(() => {
        this.pending = undefined;
        this.notify();
      });
    this.notify();
    return this.pending;
  }
}

export function confirmFile(title: string, message: string, action: string, discard?: string) {
  return new Promise<"ok" | "discard" | "cancel">((resolve) => {
    const prompt = document.createElement("dialog");
    prompt.className = "file-confirm";
    prompt.setAttribute("aria-label", title);
    const heading = document.createElement("strong");
    heading.textContent = title;
    const description = document.createElement("p");
    description.textContent = message;
    const buttons = document.createElement("div");
    const button = (label: string, value: string) => {
      const node = document.createElement("button");
      node.type = "button";
      node.textContent = label;
      node.dataset.action = value;
      node.onclick = (e) => {
        if (e.isTrusted) prompt.close(value);
      };
      return node;
    };
    buttons.append(button("취소", "cancel"));
    if (discard) buttons.append(button(discard, "discard"));
    buttons.append(button(action, "ok"));
    prompt.append(heading, description, buttons);
    prompt.onclose = () => {
      prompt.remove();
      resolve(
        prompt.returnValue === "ok"
          ? "ok"
          : prompt.returnValue === "discard"
            ? "discard"
            : "cancel",
      );
    };
    document.body.append(prompt);
    prompt.showModal();
  });
}
