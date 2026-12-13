export function render(
  source: string,
  options: {
    links: false;
    images: false;
    fontFamily: string;
    maxEdges: number;
    limit: number;
    outputLimit: number;
    idPrefix: string;
  },
): { svg: string; width: number; height: number };
export function forgetTextWidths(): void;
