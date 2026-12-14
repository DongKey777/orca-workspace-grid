import type { SideFile, FileSource } from "./side-file";

export type WorkspaceSource = Extract<FileSource, { href: string }>;
export type Snapshot = { text: string; contentHash: string };

export function snapshot(file: SideFile): Snapshot | undefined {
  return file.kind === "text" && file.contentHash
    ? { text: file.text.replace(/\r\n/g, "\n"), contentHash: file.contentHash }
    : undefined;
}

export class WorkingCopy {
  text: string;
  conflict?: Snapshot;

  constructor(
    public source: WorkspaceSource,
    public base: Snapshot,
    private readonly notify: () => void,
  ) {
    this.text = base.text;
  }

  get dirty() {
    return this.text !== this.base.text;
  }

  update(text: string) {
    if (this.text === text) return;
    this.text = text;
    this.notify();
  }

  restore(text: string, sameOriginal: boolean) {
    if (this.dirty || text === this.base.text) return;
    if (!sameOriginal) this.conflict = this.base;
    this.update(text);
  }

  observeDisk(fresh: Snapshot, source: WorkspaceSource) {
    if (!this.dirty && fresh.text !== this.text) return "reload";
    this.source = source;
    if (fresh.text === this.text) {
      const changed = this.dirty || this.conflict;
      this.base = fresh;
      this.conflict = undefined;
      if (changed) this.notify();
      return "unchanged";
    }
    if (!this.conflict && fresh.text === this.base.text) {
      this.base = fresh;
      return "unchanged";
    }
    const changed = this.conflict?.contentHash !== fresh.contentHash;
    this.conflict = fresh;
    if (changed) this.notify();
    return "conflict";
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
