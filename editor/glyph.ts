export const fileIcon = "M14 2H5v20h14V7L14 2zM14 2v6h5M9 12h6M9 16h4";
export const replyIcon = "m9 17-5-5 5-5M4 12h10a6 6 0 0 1 6 6v1";

export function glyph(d: string, css = "") {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  if (css) svg.setAttribute("class", css);
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", d);
  svg.append(path);
  return svg;
}
