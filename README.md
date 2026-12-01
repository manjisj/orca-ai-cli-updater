# AI CLI Updater for Orca

**English summary.** An Orca plugin for Windows that updates your installed **Codex** and **Claude Code** CLIs once a day by running their own official `update` commands. It starts no model session, shows a per-day result panel (before/after version, status, reason), and also offers a manual "run now". Automatic updating is **off by default**. It is an unofficial, personal-use tool and is not affiliated with OpenAI, Anthropic, or Orca.

---

Orca 안에서 설치된 Codex·Claude Code CLI를 **하루 한 번** 공식 `update` 명령으로 업데이트하고, 날짜별 결과를 오른쪽 패널에 보여 주는 플러그인입니다. 업데이트를 위해 모델 대화 세션을 만들지 않습니다.

> 비공식 개인용 도구입니다. OpenAI, Anthropic, Orca 및 각 제품과 무관합니다. 제품명은 호환 대상을 가리키는 용도로만 씁니다.

## 하는 일

- 설치된 Codex와 Claude Code를 각각의 공식 자기 업데이트 명령(`<cli> update`)으로 업데이트합니다.
- 패널에 날짜마다 최신 결과 한 건과 CLI별 업데이트 전후 버전·판정(`업데이트됨` / `변경 없음` / `건너뜀` / `실패`)·이유를 표시합니다.
- **지금 실행**(수동)과 **새로고침**(저장된 결과만 다시 읽기, 업데이트 안 함)을 제공합니다.
- 설정 **하루 한 번 자동 업데이트**는 **기본값이 꺼짐**입니다. 켜면 Orca가 실행 중인 동안 하루 한 번 처리하고, 실패한 날도 자동으로 반복하지 않습니다.

## 하지 않는 일

- 강제 교체·재설치·롤백, 실행 중인 에이전트 종료는 하지 않습니다. 교체·거부 판단은 각 CLI의 공식 업데이트 명령에 맡깁니다.
- 로그인·인증 정보, 대화, 모델 설정을 읽거나 저장하지 않습니다. 명령의 원시 출력은 저장하지 않고 판정된 결과만 기록합니다.
- 전역 PATH·실행 정책·사용자 설정을 바꾸지 않습니다.

## 요구 사항

- Windows (Windows 전용입니다.)
- Orca 1.4.248 이상 (`orca-plugin.json`의 `engines.orca`)
- 네이티브 설치된 CLI. 설치 위치와 공급자 서명이 일치하는 경우에만 업데이트합니다.
  - Codex: `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe` 또는 `%USERPROFILE%\.codex\packages\standalone\current\bin\codex.exe`
  - Claude Code: `%USERPROFILE%\.local\bin\claude.exe`
- 설치되지 않은 CLI는 건너뜁니다. 앱 번들 안의 바이너리나 다른 방식(npm 등)의 설치는 업데이트하지 않습니다.

## 설치

```powershell
# GitHub 저장소에서 (저장소 주소로 바꿔 쓰세요)
orca plugin install manjisj/orca-ai-cli-updater

# 또는 받아 둔 폴더에서
orca plugin install <이 폴더의 절대 경로>
```

이 플러그인은 `trusted-worker`로 동작합니다(아래 보안 참고). 설치할 때 Orca가 요구 권한과 지문을 보여 주며, 내용을 확인한 뒤 `--approve <지문>`으로 다시 실행해야 설치됩니다.

## 보안과 신뢰

- `trusted-worker`는 **내 Windows 계정 권한**으로 별도 Node.js 프로세스를 실행합니다. 코드를 읽어 보고 신뢰할 때만 설치하세요. 코드는 `runtime/`(실행기)와 `src/`(워커·패널)뿐이며 모두 이 저장소에 있습니다.
- 실행하는 외부 명령은 서명이 확인된 Codex·Claude Code의 `update`와 버전 조회뿐이며, 인수는 고정 배열로 전달하고 셸을 거치지 않습니다. 업데이트마다 180초·출력 64KiB 제한이 있습니다.
- 자식 프로세스에는 Windows 기본 경로·사용자 홈·임시 폴더 등 **최소 환경**만 전달합니다. API 키 등 비밀 환경 변수와 `CODEX_HOME`·`CLAUDE_CONFIG_DIR`는 전달하지 않습니다.
- 상태와 로그는 `%LOCALAPPDATA%\OrcaPersonalTools\AiCliUpdater\`에 저장합니다. 폴더 이름은 이 도구의 원래 개발 환경에서 온 것이며 코드에 고정돼 있습니다.

## 알려진 한계

- 공급자 CLI의 업데이트 출력 문구를 **엄격하게** 해석합니다. 공급자가 문구를 바꾸면 실제로는 성공해도 `실패`로 표시될 수 있습니다. (예: Claude Code 2.1.326에서 진행 줄 끝이 `...`에서 `…`로 바뀌어 한 번 수정했습니다.) 이런 경우 이슈로 알려 주세요.
- 확인한 버전은 Codex 0.167.0, Claude Code 2.1.327(2026년 11월)입니다. 다른 버전은 확인하지 않았습니다.
- 패널 시험은 모의 응답으로 합니다. 실제 업데이트를 실행하는 자동 시험은 없습니다.

## 개발과 확인

```powershell
# 실행기 단위 시험 (Node 24 이상)
node --test tests/*.test.mjs

# 플러그인 시험·패널 화면 확인 (실제 업데이트는 실행하지 않음)
orca plugin validate .
orca plugin test . --json
orca plugin check . --json
```

`runtime/`은 검증된 실행기의 복사본이고 `runtime-manifest.json`에 파일별 바이트 수와 SHA-256이 적혀 있습니다. 설치된 플러그인은 개발 폴더를 참조하지 않고 이 `runtime/`을 그대로 사용합니다. `.gitattributes`의 `* -text`는 Git이 줄바꿈을 바꿔 해시가 달라지는 것을 막습니다.

## 라이선스

[MIT](LICENSE)
