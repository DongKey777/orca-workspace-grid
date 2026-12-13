const location = /(?::[1-9]\d*(?::[1-9]\d*)?|#L[1-9]\d*(?:C[1-9]\d*)?(?:-L?[1-9]\d*)?)$/i;
const namedFile =
  /^(?:README|LICENSE|NOTICE|Dockerfile|Containerfile|Makefile|Gemfile|Rakefile|Procfile|Jenkinsfile|CMakeLists\.txt|\.gitignore|\.gitattributes|\.editorconfig)$/i;
const extension = /\.[\p{L}][\p{L}\p{N}_+-]{0,18}$/u;
const common =
  /\.(?:mdx?|markdown|txt|rst|[cm]?[tj]sx?|html?|css|scss|jsonc?|jsonl|xml|toml|ya?ml|csv|tsv|ipynb|sql|sh|py|go|rb|rs|kt[s]?|java|swift|vue|svelte|c|h|cpp|hpp|png|jpe?g|webp|gif|svg|pdf|diff|patch)$/i;

// Only recognise likely paths here. The worker resolves the selected file against
// the current conversation on click. Rendering chat never looks up local files.
export function fileHref(raw: string, source: "link" | "code" | "prose" | "tool") {
  const href = raw.trim();
  if (!href || href.length > 4096 || /[\\\x00-\x1f\x7f]|%2f/i.test(href)) return;
  const uri = /^file:\/\/\/(?!\/)/i.test(href);
  let path = href.replace(location, "");
  const position = path !== href;
  if (uri) path = path.slice(7);
  if (/[?#]/.test(path)) return;
  try {
    path = decodeURIComponent(path);
  } catch {
    return;
  }
  if (
    !path ||
    /[:\\\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]|\/\/|\/$/.test(path) ||
    path.split("/").includes("..") ||
    path.includes("/agent-session-attachments/")
  )
    return;
  const leaf = path.split("/").at(-1)!;
  if (!leaf || leaf === "." || leaf === "~") return;
  if (uri || source === "tool") return href;
  const qualified = path.includes("/");
  if (source !== "link" && !qualified && /\s/.test(path)) return;
  if (source === "link" && (qualified || extension.test(leaf))) return href;
  if (
    namedFile.test(leaf) ||
    common.test(leaf) ||
    (qualified && (position || extension.test(leaf)))
  )
    return href;
  if (source === "code" && position && extension.test(leaf)) return href;
}

export function openFileError(error: unknown) {
  const { message, code } = (error ?? {}) as { message?: string; code?: string };
  if (message === "file_unregistered")
    return "파일이 있는 폴더를 Orca 작업 공간에 추가한 뒤 다시 열어 주세요.";
  if (message === "file_outside") return "이 채팅의 작업 공간 밖에 있는 파일이에요.";
  if (message === "file_missing") return "파일을 찾을 수 없어요. 경로를 확인하세요.";
  if (message === "file_unsupported") return "이 파일은 선택한 앱으로 열 수 없어요.";
  if (code === "rate_limited") return "요청이 많아요. 잠시 후 파일을 다시 열어 주세요.";
  if (code === "timeout") return "파일 확인 시간이 초과됐어요. 다시 열어 주세요.";
  if (code === "unavailable") return "Orca에 연결한 뒤 파일을 다시 열어 주세요.";
  if (code === "conflict") return "대화가 바뀌었어요. 파일을 다시 선택하세요.";
  if (code === "not_permitted") return "이 Mac에서 실행 중인 채팅에서만 파일을 열 수 있어요.";
  if (code === "invalid_params") return "파일 경로나 줄 번호를 확인하세요.";
  return "Orca에서 파일을 열지 못했어요.";
}
