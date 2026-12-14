# Markdown 편집기

Grid는 Tiptap 3.31.3으로 Markdown의 제목, 목록, 링크, 코드 블록을 편집합니다. 문서를 열 때 편집기가 변환한 Markdown과 원문이 일치하는지 확인합니다. 형식이 바뀌거나 HTML 태그가 포함된 문서는 소스 편집기로 엽니다.

붙여넣기는 일반 텍스트만 받습니다. 편집기는 링크와 이미지를 텍스트로 표시하고 외부 주소를 자동으로 열지 않습니다. 상대 경로 이미지를 표시할 때는 Grid가 작업 공간 안의 파일인지 확인합니다.

## 배포 파일 검증

저장소의 편집기 소스 `tools/vendor/rich-entry.mjs`와 의존성을 esbuild 0.28.2로 묶어 로컬에서 실행합니다. 설치 후 별도 패키지를 받지 않습니다. [라이선스 고지](../RICH-NOTICES.txt)에서 포함된 라이브러리와 버전을 확인할 수 있습니다.

저장소 루트에서 첫 명령은 배포 파일과 라이선스의 SHA-256을 검사합니다. 두 번째 명령은 [Orca v1.4.308 체크아웃](https://github.com/stablyai/orca/tree/793dd75aa78902f328be633ec0dff17550b74cb3)에 설치된 의존성으로 두 파일을 메모리에서 다시 만들어 비교합니다.

```sh
node tools/vendor/rich.mjs
node tools/vendor/rich.mjs ../orca-1.4.308
```
