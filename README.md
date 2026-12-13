# Orca Workspace Grid

여러 프로젝트의 Orca 채팅을 한 화면에서 최대 6개까지 열고 답할 수 있습니다.

![세 프로젝트의 채팅을 나란히 연 화면](docs/grid.png)

## 설치

macOS용 비공식 플러그인입니다. Orca 1.4.305 이상과 Orca CLI가 필요합니다.

[최신 릴리스](https://github.com/DongKey777/orca-workspace-grid/releases/latest)에서 `Workspace-Grid-Plugin-버전.zip`을 내려받아 압축을 푸세요. `orca-plugin.json`이 있는 폴더에서 터미널을 열고 실행하세요.

```sh
orca plugin inspect .
orca plugin install .
```

Grid는 이 Mac의 사용자 계정 권한으로 실행됩니다. [요청 권한](SECURITY.md)을 확인한 뒤 Orca가 안내하는 승인 명령을 실행하세요.

## 사용

1. 상태바의 **⊞ Grid**를 누르거나 **⌘⌥G**를 누릅니다.
2. **최근 채팅 열기**를 누르거나 빈 칸에서 **세션 선택**을 누릅니다.
3. **⌘⌥G**를 다시 누르면 원래 작업으로 돌아갑니다.

처음 열 때 **실시간 연결**을 켜면 답변이 작성되는 동안 바로 볼 수 있습니다. **나중에**를 눌러도 바로 채팅할 수 있습니다.

[사용법과 업데이트](docs/guide.md) · [연결 방식](STREAMING.md) · [라이선스](LICENSE)
