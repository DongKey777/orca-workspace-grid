export function render(
  tex: string,
  target: HTMLElement,
  options: {
    trust: false;
    displayMode: boolean;
    throwOnError: true;
    strict: "ignore";
    maxExpand: number;
    maxSize: number;
    output: "mathml";
  },
): void;
