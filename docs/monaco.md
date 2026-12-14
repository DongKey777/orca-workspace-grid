# Monaco 편집기 검증

오른쪽 편집기는 [Monaco Editor 0.55.1](https://github.com/microsoft/monaco-editor/tree/v0.55.1)을 사용합니다. [Orca 1.4.308에서 적용한 패치](https://github.com/stablyai/orca/blob/793dd75aa78902f328be633ec0dff17550b74cb3/config/patches/monaco-editor%400.55.1.patch)도 포함합니다.

`editor/monaco-local.mjs`에는 편집기와 구문 강조 기능이, `editor/monaco-assets.mjs`에는 스타일, 아이콘 글꼴과 웹 워커가 들어 있습니다. Orca가 두 파일의 코드를 모두 검사할 수 있도록 각각 8MiB 미만으로 나눴습니다. 소스 경로 주석은 `esm/` 폴더를 기준으로 표시합니다. 워커는 브라우저에서 로컬 Blob으로 실행됩니다. 편집기를 불러올 때 CDN이나 외부 언어 서버에 연결하지 않습니다. 타입 정의는 `editor/monaco-local.d.mts`, 라이선스와 출처는 [MONACO-NOTICES.txt](../MONACO-NOTICES.txt)에 있습니다.

## 배포 파일 확인

저장소 루트에서 네 파일의 SHA-256을 확인합니다.

```sh
node tools/vendor/monaco.mjs
```

## 원본과 비교

[Orca v1.4.308](https://github.com/stablyai/orca/tree/793dd75aa78902f328be633ec0dff17550b74cb3)을 체크아웃하고 저장소의 의존성을 설치한 경로를 지정하세요.

```sh
node tools/vendor/monaco.mjs ../orca-1.4.308
```

검증 도구는 패치와 원본 파일 1,076개의 해시를 검사합니다. 이어서 esbuild 0.28.2로 메모리에서 다시 빌드해 편집기 코드, 타입 정의와 라이선스 고지를 배포 파일과 바이트 단위로 비교합니다. 기존 파일은 바뀌지 않습니다.
