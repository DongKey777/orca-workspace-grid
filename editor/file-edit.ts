import { requestSlot } from "./requests";
import { loadSideFile, type SideFile, type FileSource } from "./side-file";
import { newId } from "./sync";
import { base64 } from "./upload";

export type WorkspaceSource = Extract<FileSource, { href: string }>;
export type Snapshot = { text: string; revision: string; contentHash?: string };

function savedText(text: string, { revision, contentHash }: Partial<Snapshot>): Snapshot {
  if (!revision) throw Error("missing receipt");
  return { text, revision, ...(contentHash ? { contentHash } : {}) };
}

export function snapshot(file: SideFile): Snapshot | undefined {
  return file.kind === "text" && file.revision
    ? savedText(file.text.replace(/\r\n/g, "\n"), file)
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
    await requestSlot();
    const response = await orca.plugin.request("grid.saveFile", {
      ...source,
      revision,
      nonce,
      offset,
      size: bytes.length,
      content: base64(chunk.buffer),
    });
    if (response.received !== offset + chunk.length) throw Error("invalid receipt");
    if (response.received === bytes.length) return savedText(text, response);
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

// The base records the last confirmed disk text, normalized for editing.
// Only save() updates the requested snapshot. Later keystrokes stay in text.
export class WorkingCopy {
  text: string;
  error = "";
  conflict?: Snapshot;
  pending?: Promise<boolean>;
  private requested?: string;

  constructor(
    public source: WorkspaceSource,
    readonly path: string,
    public base: Snapshot,
    readonly notify: () => void,
    private readonly io = { write: writeText, read: loadSideFile },
  ) {
    this.text = base.text;
  }

  get dirty() {
    return this.text !== this.base.text;
  }

  get canSave() {
    return !this.conflict && this.text !== (this.requested ?? this.base.text);
  }

  update(text: string) {
    if (this.text === text) return;
    this.text = text;
    this.notify();
  }

  restore(text: string, sameOriginal: boolean) {
    if (this.pending || this.dirty || text === this.base.text) return;
    if (!sameOriginal) this.conflict = this.base;
    this.update(text);
  }

  // The caller checks that the new grant belongs to this physical file.
  // Adopt its source and revision together, never during a save.
  observeDisk(fresh: Snapshot, source = this.source) {
    if (this.pending) return "busy";
    if (!this.dirty && fresh.text !== this.text) return "reload";
    this.source = source;
    if (fresh.text === this.text) {
      const changed = this.dirty || this.conflict || this.error;
      this.base = fresh;
      this.conflict = undefined;
      this.error = "";
      if (changed) this.notify();
      return "unchanged";
    }
    if (!this.conflict && fresh.text === this.base.text) {
      this.base = fresh;
      return "unchanged";
    }
    const changed = this.conflict?.revision !== fresh.revision;
    this.conflict = fresh;
    if (changed) this.notify();
    return "conflict";
  }

  save(overwrite = false): Promise<boolean> {
    if (this.pending) {
      if (this.canSave && !overwrite) {
        this.requested = this.text;
        this.notify();
      }
      return this.pending;
    }
    if (!this.dirty && !overwrite) return Promise.resolve(true);
    if (this.conflict && !overwrite) return Promise.resolve(false);
    const revision = overwrite ? this.conflict?.revision : this.base.revision;
    if (!revision) return Promise.resolve(false);
    this.error = "";
    const sent = this.text;
    this.requested = sent;
    this.pending = Promise.resolve().then(() => this.drain(sent, revision));
    this.notify();
    return this.pending;
  }

  private async drain(sent: string, revision: string): Promise<boolean> {
    try {
      for (;;) {
        this.base = await this.io.write(this.source, revision, sent);
        this.conflict = undefined;
        if (this.requested === undefined || this.requested === sent) return !this.dirty;
        sent = this.requested;
        revision = this.base.revision;
        this.notify();
      }
    } catch (err) {
      // An ambiguous result must not write any queued snapshot. Read back
      // conflicts so a save whose receipt was lost can still be recognized.
      this.error = saveError(err);
      if ((err as { code?: string })?.code === "conflict") {
        this.conflict = undefined;
        const disk = await this.io.read(this.source).catch(() => undefined);
        const fresh = disk && disk.path === this.path && snapshot(disk);
        if (fresh && fresh.text === sent) {
          this.base = fresh;
          this.error = "";
          return !this.dirty;
        }
        if (fresh) this.conflict = fresh;
      }
      return false;
    } finally {
      this.pending = undefined;
      this.requested = undefined;
      this.notify();
    }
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
