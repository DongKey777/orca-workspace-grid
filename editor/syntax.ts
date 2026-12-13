// Tokenize fenced code as plain text. Keep large outputs cheap and copyable.
const languages = new Set(
  "js jsx ts tsx javascript typescript java kotlin kt scala go golang rs rust c cpp cs csharp swift python py ruby rb php sql bash sh shell zsh json jsonc yaml yml css html xml vue svelte toml dockerfile".split(
    " ",
  ),
);
const keywords = new Set(
  "abstract and as async await break case catch class const continue data def default do else elif enum export extends false final finally fn for foreach from func function fun if implements import in instanceof interface is lambda let match mut namespace new none null of or package private protected public record return static struct switch this throw throws true try type typeof undefined use val var void when where while with yield select join left inner outer right group by order insert update create table into values not delete set limit having on distinct echo then fi done".split(
    " ",
  ),
);
const tokens =
  /(?:\/\/|#|--)[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?|`(?:\\.|[^`\\\n])*`?|\b(?:0x[\da-fA-F]+|\d+(?:\.\d+)?)\b|[a-zA-Z_$][\w$]*/g;

export function highlight(code: HTMLElement, source: string, language: string) {
  const lang = language.toLowerCase();
  if (!languages.has(lang) || source.length > 32000) {
    code.textContent = source;
    return;
  }
  let cursor = 0,
    count = 0;
  for (const match of source.matchAll(tokens)) {
    const word = match[0];
    const offset = match.index!;
    let token = "";
    if (/^(?:\/\/|#|--|\/\*)/.test(word)) token = "comment";
    else if (/^["'`]/.test(word)) token = "string";
    else if (/^\d/.test(word)) token = "number";
    else if (keywords.has(word.toLowerCase())) token = "key";
    else if (source[offset + word.length] === "(" || /^[A-Z]/.test(word)) token = "name";
    if (!token) continue;
    if (++count > 1200) break;
    const span = document.createElement("span");
    span.className = "syntax-" + token;
    span.textContent = word;
    code.append(source.slice(cursor, offset), span);
    cursor = offset + word.length;
  }
  code.append(source.slice(cursor));
}
