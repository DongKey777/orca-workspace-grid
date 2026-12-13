export type RichCommand =
  | "bold"
  | "italic"
  | "strike"
  | "code"
  | "bulletList"
  | "orderedList"
  | "heading2";
export type RichEditor = {
  focus(): void;
  destroy(): void;
  command(name: RichCommand): void;
  active(name: RichCommand): boolean;
};
export function createRich(
  host: HTMLElement,
  text: string,
  onChange: (text: string) => void,
): RichEditor | null;
