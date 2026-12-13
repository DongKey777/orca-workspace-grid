import { Editor, Mark, Node } from "@tiptap/core";
import { Markdown } from "@tiptap/markdown";
import { StarterKit } from "@tiptap/starter-kit";

// Keep link destinations as data. Only Grid may authorize navigation or read a local image.
const Link = Mark.create({
  name: "link",
  inclusive: false,
  addAttributes: () => ({ href: { default: "" }, title: { default: null } }),
  parseMarkdown(token, helpers) {
    return helpers.applyMark("link", helpers.parseInline(token.tokens ?? []), {
      href: token.href,
      title: token.title ?? null,
    });
  },
  renderMarkdown(node, helpers) {
    const { href, title } = node.attrs;
    return (
      "[" + helpers.renderChildren(node) + "](" + href + (title ? ' "' + title + '"' : "") + ")"
    );
  },
  renderHTML({ mark }) {
    return ["span", { "data-local-link": mark.attrs.href }, 0];
  },
});

const Image = Node.create({
  name: "image",
  group: "block",
  atom: true,
  addAttributes: () => ({
    src: { default: "" },
    alt: { default: "" },
    title: { default: null },
  }),
  parseMarkdown(token, helpers) {
    return helpers.createNode("image", {
      src: token.href,
      alt: token.text,
      title: token.title ?? null,
    });
  },
  renderMarkdown(node) {
    const { src, alt, title } = node.attrs;
    return "![" + alt + "](" + src + (title ? ' "' + title + '"' : "") + ")";
  },
  renderHTML({ node }) {
    const { src, alt } = node.attrs;
    const local = src && !/^(?:[a-z][a-z0-9+.-]*:|[~/\\])/i.test(src) && !/[\\\x00-\x1f]/.test(src);
    return ["span", local ? { "data-local-image": src } : { "data-remote-image": "" }, alt || src];
  },
});

const commands = {
  bold: (chain) => chain.toggleBold(),
  italic: (chain) => chain.toggleItalic(),
  strike: (chain) => chain.toggleStrike(),
  code: (chain) => chain.toggleCode(),
  bulletList: (chain) => chain.toggleBulletList(),
  orderedList: (chain) => chain.toggleOrderedList(),
  heading2: (chain) => chain.toggleHeading({ level: 2 }),
};

export function createRich(host, text, onChange) {
  // Markdown imports can fall back to HTML parsing. Leave those documents in source mode.
  if (text.length > 128 * 1024 || /\r|<[a-z!?/]/i.test(text)) return null;
  const root = document.createElement("div");
  const finalBreak = text.endsWith("\n") ? "\n" : "";
  let editor;
  try {
    editor = new Editor({
      element: root,
      extensions: [
        StarterKit.configure({
          link: false,
          underline: false,
          trailingNode: false,
          dropcursor: false,
        }),
        Link,
        Image,
        Markdown,
      ],
      content: text,
      contentType: "markdown",
      injectCSS: false,
      enablePasteRules: false,
      editorProps: {
        attributes: {
          role: "textbox",
          "aria-label": "Markdown 편집",
          "aria-multiline": "true",
          spellcheck: "false",
          style:
            "outline:none;white-space:pre-wrap;white-space:break-spaces;overflow-wrap:anywhere;min-height:3em",
        },
        transformPastedHTML: () => "",
        handleDOMEvents: {
          paste(view, event) {
            event.preventDefault();
            const value = event.clipboardData?.getData("text/plain");
            if (value)
              view.dispatch(
                view.state.tr.insertText(value.replace(/\r\n?/g, "\n")).scrollIntoView(),
              );
            return true;
          },
          drop(_view, event) {
            event.preventDefault();
            return true;
          },
        },
      },
    });
    const serialize = () => editor.getMarkdown() + finalBreak;
    if (serialize() !== text) {
      editor.destroy();
      return null;
    }
    host.append(root);
    editor.on("update", () => onChange(serialize()));
  } catch {
    editor?.destroy();
    root.remove();
    return null;
  }
  return {
    focus() {
      editor.view.focus();
    },
    destroy() {
      editor.destroy();
      root.remove();
    },
    command(name) {
      if (Object.hasOwn(commands, name)) commands[name](editor.chain().focus()).run();
    },
    active(name) {
      return name === "heading2" ? editor.isActive("heading", { level: 2 }) : editor.isActive(name);
    },
  };
}
