import { WorkingCopy, snapshot, type Snapshot, type WorkspaceSource } from "./file-edit";
import { FileRecovery, sameOriginal, type FileDraft } from "./pane-recovery";
import { loadSideFile, type SideFile, type FileSource } from "./side-file";

export function matchesFile(a: FileSource, b: FileSource, pathA: string, pathB: string) {
  if ("key" in a || "key" in b) return "key" in a && "key" in b && a.key === b.key;
  return pathA === pathB;
}

// The path owns editor identity. Only a fresh authorized read grants save access.
export class PaneDocument {
  copy?: WorkingCopy;
  draft?: FileDraft;
  private timer?: ReturnType<typeof setTimeout>;
  private release?: FileRecovery;
  private checked = 0;
  private generation = 0;
  private resuming?: string;
  private disposed = false;
  private composing = false;
  private inputDuringComposition = false;
  problem = "";
  constructor(
    public source: FileSource,
    public file: SideFile,
    private handlers: {
      notify: () => void;
      reload: () => void;
      save: () => void;
      autosave: () => boolean;
    },
  ) {}
  get dirty() {
    return !!this.draft || !!this.copy?.dirty;
  }
  get warning() {
    return this.problem || (this.dirty ? this.release?.warning : "") || "";
  }
  get busy() {
    return !!this.copy?.pending;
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
    this.cancelAutosave();
    this.source = source;
    this.problem = "";
    const draft = this.draft;
    this.draft = undefined;
    let previous = draft?.text ?? base.text;
    const copy = new WorkingCopy(source, this.file.path, base, () => {
      if (this.disposed || this.copy !== copy) return;
      const edited = previous !== copy.text;
      previous = copy.text;
      this.release?.capture(copy);
      if (edited) {
        if (this.composing) this.inputDuringComposition = true;
        else this.schedule();
      }
      this.handlers.notify();
    });
    this.copy = copy;
    if (draft) {
      if (draft.text === base.text) void this.release?.clear();
      else copy.restore(draft.text, sameOriginal(draft, base));
    }
  }

  cancelAutosave() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
  composition(active: boolean) {
    this.composing = active;
    if (active) {
      this.inputDuringComposition = false;
      this.cancelAutosave();
    } else if (this.inputDuringComposition) {
      this.inputDuringComposition = false;
      this.schedule();
    }
  }
  private schedule() {
    this.cancelAutosave();
    if (
      this.composing ||
      this.problem ||
      !this.handlers.autosave() ||
      !this.copy?.canSave ||
      this.copy.error
    )
      return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (
        !this.disposed &&
        this.handlers.autosave() &&
        this.copy?.canSave &&
        !this.copy.error &&
        !this.problem &&
        !this.composing
      )
        this.handlers.save();
    }, 1000);
  }
  async discard() {
    this.cancelAutosave();
    await this.release?.clear();
  }
  async flush() {
    await this.release?.flush();
  }
  stop() {
    this.disposed = true;
    this.generation++;
    this.cancelAutosave();
    void this.flush();
  }

  // An existing tab can be re-granted through a new local chat but never via
  // a symlink, a read-only result or a path that changed under the request.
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
      this.resuming = undefined;
      this.problem =
        "원본 파일을 확인하지 못했어요. 채팅에서 파일을 다시 열거나 사본을 저장하세요.";
      this.handlers.notify();
    }
  }
}
