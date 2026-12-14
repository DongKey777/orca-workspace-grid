import { WorkingCopy, snapshot, type Snapshot, type WorkspaceSource } from "./file-edit";
import { saveAs } from "./pane-actions";
import { FileRecovery, sameOriginal, type FileDraft } from "./pane-recovery";
import { loadSideFile, type SideFile, type FileSource } from "./side-file";

export function matchesFile(a: FileSource, b: FileSource, pathA: string, pathB: string) {
  if ("key" in a || "key" in b) return "key" in a && "key" in b && a.key === b.key;
  return pathA === pathB;
}

export class PaneDocument {
  copy?: WorkingCopy;
  draft?: FileDraft;
  private exported?: string;
  private release?: FileRecovery;
  private checked = 0;
  private generation = 0;
  private resuming?: string;
  private disposed = false;
  private composing = false;
  busy = false;
  problem = "";
  constructor(
    public source: FileSource,
    public file: SideFile,
    private handlers: {
      notify: () => void;
      reload: () => void;
    },
  ) {}
  get modified() {
    return !!this.draft || !!this.copy?.dirty;
  }
  get dirty() {
    return this.modified && this.text !== this.exported;
  }
  get warning() {
    return this.problem || (this.dirty ? this.release?.warning : "") || "";
  }
  get text() {
    return this.copy?.text ?? (this.file.kind === "text" ? this.file.text : "");
  }

  async start(board: string) {
    this.checked = Date.now();
    if (!("href" in this.source)) return;
    const base = snapshot(this.file);
    if (!base) return;
    if (board) {
      this.release = new FileRecovery(board, this.file.path, this.handlers.notify);
      this.draft = await this.release.read();
    }
    this.bind(this.source, base);
  }
  async recover(board: string) {
    this.release = new FileRecovery(board, this.file.path, this.handlers.notify);
    const draft = await this.release.read();
    if (!draft || this.disposed) return false;
    this.draft = draft;
    this.source = draft.source;
    this.file = { ...this.file, kind: "text", text: draft.text };
    return true;
  }

  private bind(source: WorkspaceSource, base: Snapshot) {
    this.source = source;
    this.problem = "";
    const draft = this.draft;
    this.draft = undefined;
    if (!draft) this.exported = undefined;
    const copy = new WorkingCopy(source, base, () => {
      if (this.disposed || this.copy !== copy) return;
      if (copy.text === this.exported) void this.release?.clear();
      else this.release?.capture(copy);
      this.handlers.notify();
    });
    this.copy = copy;
    if (draft) {
      if (draft.text === base.text) void this.release?.clear();
      else copy.restore(draft.text, sameOriginal(draft, base));
    }
  }

  composition(active: boolean) {
    this.composing = active;
  }

  async saveCopy() {
    if (this.busy || this.disposed || this.file.kind !== "text") return "cancelled";
    const text = this.text;
    this.busy = true;
    this.handlers.notify();
    try {
      const result = await saveAs(this.file.relative.split("/").at(-1)!, text);
      if (result !== "saved") return result;
      if (this.text === text && this.modified) {
        this.exported = text;
        await this.release?.clear();
      }
      return this.text === text ? "saved" : "changed";
    } finally {
      this.busy = false;
      if (!this.disposed) this.handlers.notify();
    }
  }

  async discard() {
    await this.release?.clear();
  }
  async flush() {
    await this.release?.flush();
  }
  stop() {
    this.disposed = true;
    this.generation++;
    void this.flush();
  }

  update(source: WorkspaceSource, file: SideFile, explicitReload = false) {
    if (file.path !== this.file.path || this.busy || this.disposed) return;
    const base = snapshot(file);
    if (!base) return;
    this.generation++;
    this.checked = Date.now();
    this.problem = "";
    this.source = source;
    this.file = file;
    if (!this.copy || explicitReload) {
      if (explicitReload) {
        this.draft = undefined;
        void this.release?.clear();
      }
      this.bind(source, base);
      return "reload";
    }
    const state = this.copy.observeDisk(base, source);
    if (state === "reload") this.bind(source, base);
    return state;
  }

  async check(scope?: string) {
    if (this.disposed || this.busy || this.composing || !("href" in this.source)) return;
    if (scope) {
      if (
        !this.draft ||
        scope === this.resuming ||
        (this.problem && Date.now() - this.checked < 12000)
      )
        return;
      this.resuming = scope;
    } else if (!this.copy || Date.now() - this.checked < 1800) return;
    this.checked = Date.now();
    const generation = ++this.generation;
    const source = { ...this.source, ...(scope ? { scope } : {}) };
    const previous = this.copy?.base;
    const current = () =>
      generation === this.generation &&
      !this.disposed &&
      !this.busy &&
      !this.composing &&
      previous === this.copy?.base;
    try {
      const disk = await loadSideFile(source);
      if (!current()) return;
      if (disk.path !== this.file.path || !snapshot(disk)) throw Error();
      const state = this.update(source, {
        ...disk,
        line: this.file.line,
        column: this.file.column,
      });
      if (state === "reload") this.handlers.reload();
      else this.handlers.notify();
    } catch {
      if (!current()) return;
      this.problem = "원본 파일을 확인하지 못했어요. 채팅에서 파일을 다시 여세요.";
      this.handlers.notify();
    } finally {
      if (this.resuming === scope) this.resuming = undefined;
    }
  }
}
