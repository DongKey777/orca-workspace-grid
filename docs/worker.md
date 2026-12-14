# 워커 빌드와 검증

Orca는 [호스트 API 호출 검사](https://github.com/stablyai/orca/blob/793dd75aa78902f328be633ec0dff17550b74cb3/src/shared/plugins/authoring/plugin-host-call-checks.ts)에서 워커와 편집기가 불러오는 파일을 합쳐 최대 64개까지 읽습니다. Grid는 이 범위 안에서 검사할 수 있도록 워커의 실행 코드를 묶습니다. 원본은 `worker/main.mjs`와 이 파일이 가져오는 모듈입니다.

Orca는 생성된 `worker/entry.mjs`를 실행합니다. 생성된 파일은 원본 모듈의 위치를 주석에 표시하고 코드 압축을 사용하지 않습니다. Node.js 내장 모듈만 번들 밖에서 가져옵니다.

## 빠른 검사

소스 저장소의 루트에서 다음 명령을 실행하세요. Node.js만 있으면 됩니다.

```sh
node tools/vendor/worker.mjs --check
```

워커 원본과 빌드 도구의 SHA-256, 실행 코드의 SHA-256을 생성 파일 상단의 기록과 대조합니다. 이 검사는 빌드 누락이나 파일 변경을 찾는 용도입니다. 원본에서 같은 코드가 생성되는지 확인하려면 다시 빌드하세요.

## 원본으로 재검증

[Orca v1.4.308](https://github.com/stablyai/orca/tree/793dd75aa78902f328be633ec0dff17550b74cb3) 체크아웃에 설치된 esbuild 0.28.2를 사용합니다.

```sh
node tools/vendor/worker.mjs ../orca-1.4.308
```

이 명령은 메모리에서 빌드하고 배포 파일과 바이트 단위로 비교합니다. 소스나 빌드 도구를 수정한 경우에만 아래 명령으로 갱신하세요.

```sh
node tools/vendor/worker.mjs ../orca-1.4.308 --write
node tools/vendor/worker.mjs --check
orca plugin check .
orca plugin test .
```
