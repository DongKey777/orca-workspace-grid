# 스트리밍 코드의 출처와 검증

Workspace Grid는 Orca의 통신 코드 두 개를 미리 빌드해 배포합니다. 설치하거나 사용할 때는 아래 절차가 필요 없습니다. 검증하려면 Workspace Grid 소스 저장소의 루트에서 명령을 실행하세요.

기준 소스는 [Orca v1.4.308](https://github.com/stablyai/orca/tree/793dd75aa78902f328be633ec0dff17550b74cb3)입니다. 검증을 위해 실행 중인 Orca의 버전을 바꿀 필요는 없습니다.

| 배포 파일 | 역할과 변경점 |
| --- | --- |
| `worker/stream-runtime.mjs` | 페어링, 암호화된 요청과 실시간 구독을 처리합니다. 빌드 중 [WebSocket 연결 옵션](https://github.com/stablyai/orca/blob/793dd75aa78902f328be633ec0dff17550b74cb3/src/shared/remote-runtime/remote-runtime-connect-bound.ts)에 `agent: false`와 `followRedirects: false`를 적용합니다. |
| `worker/stream-text.mjs` | 새로 도착한 글자를 기존 응답에 이어 붙이는 [텍스트 증분 처리 모듈](https://github.com/stablyai/orca/blob/793dd75aa78902f328be633ec0dff17550b74cb3/src/shared/agent-session/view/live-read/agent-session-text-append.ts)에서 `createAgentSessionTextAppendReader`를 내보냅니다. |

## 저장소 파일 확인

```sh
node tools/vendor/verify.mjs
```

Node.js 내장 모듈로 두 배포 파일과 `vendor/orca-1.4.308/sources.json`의 SHA-256을 검사합니다. 이어서 목록에 있는 Orca 원본 TypeScript 파일 105개와 라이선스의 해시를 확인합니다. 경로가 허용 범위를 벗어나거나 심볼릭 링크가 있거나 파일이 추가 또는 누락되면 실패합니다.

이 검사는 저장소 안의 파일과 검증값이 서로 맞는지 확인합니다. 원본에서 동일한 결과가 나오는지 확인하려면 다음 단계까지 진행하세요.

## 원본에서 다시 빌드해 비교

저장소에는 최종 출력에 포함된 Orca 소스만 들어 있습니다. 전체 빌드에는 타입 정의와 외부 의존성도 필요합니다. Node.js 24와 pnpm 12.18.0을 준비하세요. 이미 해당 커밋과 의존성이 있는 신뢰할 수 있는 체크아웃이 있다면 마지막 명령에 그 경로만 지정하면 됩니다.

```sh
git clone --depth 1 --branch v1.4.308 https://github.com/stablyai/orca.git ../orca-1.4.308
(cd ../orca-1.4.308 && pnpm install --frozen-lockfile --ignore-scripts)
node tools/vendor/verify.mjs ../orca-1.4.308
```

검증 도구는 커밋과 원본 파일을 대조하고 해당 체크아웃의 esbuild 0.28.2로 메모리에서 빌드합니다. 두 결과물은 배포 파일과 바이트 단위로 일치해야 합니다. esbuild가 출력에 포함한 Orca 입력 파일 목록과 의존성의 라이선스 고지도 확인합니다. 기존 파일은 덮어쓰지 않습니다.

사용한 라이브러리는 ws 8.23.1, tweetnacl 1.0.3, zod 4.6.7입니다. ws에는 [Orca의 패치](https://github.com/stablyai/orca/blob/793dd75aa78902f328be633ec0dff17550b74cb3/config/patches/ws%408.23.1.patch)가 적용됩니다. 라이선스는 [STREAM-NOTICES.txt](../STREAM-NOTICES.txt)에 있습니다.

## 검토용 원본 추출

```sh
node tools/vendor/verify.mjs ../orca-1.4.308 --sources ../grid-orca-sources
```

검증에 성공하면 두 저장소 바깥의 새 폴더에 해당 커밋의 원본 파일, 라이선스와 해시 목록을 기록합니다. 출력 폴더의 상위 디렉터리는 미리 존재해야 합니다.
