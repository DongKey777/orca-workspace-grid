import { backupFor, listBackups } from "./backup";
import type { Snapshot, WorkingCopy, WorkspaceSource } from "./file-edit";

export type FileDraft = {
  text: string;
  source: WorkspaceSource;
  original?: string;
};

export function backupPaths(board: string, identities: string[]) {
  const paths = new Set<string>();
  for (const identity of identities) {
    try {
      const fields = JSON.parse(identity);
      if (
        Array.isArray(fields) &&
        fields.length === 2 &&
        fields[0] === board &&
        typeof fields[1] === "string" &&
        fields[1].startsWith("/") &&
        !fields[1].includes("\0")
      )
        paths.add(fields[1]);
    } catch {}
  }
  return [...paths];
}

export async function storedPaths(board: string) {
  return backupPaths(board, await listBackups("file"));
}

export function parseDraft(metadata: string | undefined, text: string): FileDraft | undefined {
  try {
    const data = JSON.parse(metadata ?? "");
    if (
      data &&
      typeof data.id === "string" &&
      data.id &&
      typeof data.href === "string" &&
      data.href &&
      (data.original === undefined ||
        (typeof data.original === "string" && /^[a-f0-9]{64}$/.test(data.original)))
    )
      // Neither a prior panel's revision token nor a stale chat scope authorizes a write.
      return { text, source: { id: data.id, href: data.href, scope: "" }, original: data.original };
  } catch {}
}

export function sameOriginal(draft: FileDraft, base: Snapshot) {
  return !!draft.original && draft.original === base.contentHash;
}

export class FileRecovery {
  private box: ReturnType<typeof backupFor>;
  private sequence = 0;
  private last?: string;
  private metadata?: string;
  private available = false;
  issue = "";
  constructor(
    board: string,
    path: string,
    private report: () => void,
  ) {
    this.box = backupFor("file", JSON.stringify([board, path]));
  }

  get warning() {
    return (
      this.issue ||
      (!this.box.persistent ? "암호화 저장소에 연결할 수 없어 앱을 종료하면 복구할 수 없어요." : "")
    );
  }

  async read() {
    try {
      const text = await this.box.read();
      const draft = text === undefined ? undefined : parseDraft(this.box.metadata, text);
      if (text !== undefined && !draft) throw Error();
      this.available = true;
      this.last = text;
      this.metadata = this.box.metadata;
      return draft;
    } catch {
      this.issue = "저장된 복구본을 읽지 못했어요. 닫기 전에 파일을 저장하세요.";
    }
  }

  private failed(sequence: number, err: unknown) {
    if (this.sequence !== sequence) return;
    this.last = undefined;
    this.metadata = undefined;
    const code = (err as { code?: string })?.code;
    this.issue =
      code === "conflict"
        ? "다른 창의 복구본을 유지했어요. 이 창의 편집 내용은 따로 저장하세요."
        : code === "too_large"
          ? "복구본의 저장 한도를 넘었어요. 사본을 저장하세요."
          : "변경사항을 백업할 수 없어요. 닫기 전에 파일을 저장하세요.";
    this.report();
  }

  capture(copy: WorkingCopy) {
    if (!this.available) return;
    if (!copy.dirty && !copy.pending) {
      if (this.last !== undefined) void this.clear();
      return;
    }
    const metadata = JSON.stringify({
      id: copy.source.id,
      href: copy.source.href,
      original: copy.conflict ? undefined : copy.base.contentHash,
    });
    if (copy.text === this.last && this.metadata === metadata) return;
    this.last = copy.text;
    this.metadata = metadata;
    const seq = ++this.sequence;
    void this.box.write(copy.text, metadata).then(
      () => {
        if (this.sequence === seq && this.issue) {
          this.issue = "";
          this.report();
        }
      },
      (err) => this.failed(seq, err),
    );
  }

  async clear() {
    if (!this.available) return;
    const seq = ++this.sequence;
    this.last = undefined;
    this.metadata = undefined;
    try {
      const write = this.box.write(undefined);
      await Promise.all([write, this.box.flush()]);
    } catch (err) {
      this.failed(seq, err);
    }
  }

  async flush() {
    if (!this.available) return;
    const seq = this.sequence;
    try {
      await this.box.flush();
    } catch (err) {
      this.failed(seq, err);
    }
  }
}
