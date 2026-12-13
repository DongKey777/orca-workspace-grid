# 개발과 배포 전 확인

저장소 루트에서 실행합니다. Orca CLI가 설치된 Mac이 필요합니다. 플러그인의 단위 테스트도 사용자 계정 권한으로 코드를 실행하므로 소스를 먼저 확인하세요.

```sh
node tools/vendor/worker.mjs --check
orca plugin types .
orca plugin validate .
orca plugin check .
orca plugin test .
node tools/vendor/verify.mjs
node tools/vendor/monaco.mjs
node tools/vendor/rich.mjs
node tools/vendor/md-verify.mjs
python3 -B -m unittest tools.test_release
python3 -B tools/release.py --check
```

[스트리밍 코드](vendor.md), [Monaco](monaco.md), [Markdown 편집기](rich.md) 문서에서 원본 버전과 빌드 방법을 확인할 수 있습니다. `.orca/` 안의 타입 정의는 Orca가 생성하며 저장소에 포함하지 않습니다.

[워커 재빌드](worker.md) 절차에 따라 소스와 실행 파일이 일치하는지 확인하세요.

## 화면 테스트

`tools/ui-smoke.cjs`는 모의 세션을 사용합니다. 브라우저 네트워크를 차단한 상태에서 연결 건너뛰기, 세션 선택, 파일 열기, 첨부 미리보기, 한글 조합 중 전송 방지와 배치 복원을 확인합니다.

```sh
npm install --no-save --package-lock=false playwright@1.64.1 esbuild@0.28.2
npx playwright install chromium
node tools/ui-smoke.cjs
node tools/composer-input.test.cjs
```

이미 Chromium이 설치돼 있다면 `CHROME_PATH`에 실행 파일을 지정할 수 있습니다. 실제 Orca에서 확인할 때는 빈 테스트 프로필과 테스트용 세션을 사용하세요. 프로젝트별로 같은 이름의 파일을 만들고 각 칸에서 올바른 파일과 줄이 열리는지, Grid로 돌아온 뒤 배치가 유지되는지 확인하세요.

## 설치용 압축 파일

```sh
python3 -B tools/release.py
(cd dist && shasum -a 256 -c *.zip.sha256)
```

도구가 Git 인덱스와 작업 파일에서 개인 경로, 인증 정보로 보이는 문자열, 심볼릭 링크를 검사합니다. 검사만으로 모든 민감한 정보를 찾을 수는 없습니다. 공개 전에 실제 변경 사항과 이미지도 직접 검토하세요. 압축 파일에는 편집기와 워커, 테스트, 문서, 라이선스를 담습니다. 검증 도구와 빌드에 사용한 원본 코드는 저장소에서 확인할 수 있습니다.
