# AI CLI Updater for Orca

**English summary.** An Orca plugin for Windows that updates your installed **Codex** and **Claude Code** CLIs once a day by running their own official `update` commands. It starts no model session, shows a per-day result panel (before/after version, status, reason), and also offers a manual "run now". Automatic updating is **off by default**. It is an unofficial, personal-use tool and is not affiliated with OpenAI, Anthropic, or Orca. Requirements: Windows x64, Orca 1.4.248 or newer, natively installed CLIs, or (since 0.2.5) a single global npm install of the CLI. For npm installs, npm downloads the package and may run its install scripts with your account's permissions; the plugin does not verify package signatures. Since 0.2.7 the plugin also checks, when it starts and then every 24 hours, whether a newer version of itself exists in the `main` branch of its public GitHub repository (one small GET of `orca-plugin.json`; on by default; it never installs anything and can be turned off in the plugin settings). **The plugin UI and this documentation are mostly in Korean.** It runs with your Windows account's permissions (`trusted-worker`), so read the code before approving it.

---

Orca 안에서 설치된 Codex·Claude Code CLI를 **하루 한 번** 공식 `update` 명령으로 업데이트하고, 날짜별 결과를 오른쪽 패널에 보여 주는 플러그인입니다. 업데이트를 위해 모델 대화 세션을 만들지 않습니다.

> 비공식 개인용 도구입니다. OpenAI, Anthropic, Orca 및 각 제품과 무관합니다. 제품명은 호환 대상을 가리키는 용도로만 씁니다.

## 하는 일

- 네이티브로 설치된 Codex와 Claude Code는 각각의 공식 자기 업데이트 명령(`<cli> update`)으로 업데이트합니다.
- npm 전역 설치(`@openai/codex`, `@anthropic-ai/claude-code`)는 서명이 확인된 Node.js의 npm으로 같은 위치에 `@latest`를 설치해 업데이트합니다(0.2.5부터).
- 플러그인이 시작될 때와 이후 24시간마다 이 플러그인의 **새 버전이 있는지 확인**해서 패널에 알려 줍니다(0.2.7부터, 기본값 켜짐, 아래 「플러그인 새 버전 확인」). 설치는 하지 않습니다.
- 패널에 날짜마다 최신 결과 한 건과 CLI별 업데이트 전후 버전·판정(`업데이트됨` / `변경 없음` / `건너뜀` / `실패`)·이유를 표시합니다.
- **지금 실행**(수동)과 **새로고침**(저장된 결과만 다시 읽기, 업데이트 안 함), **자동 실행 켜짐/꺼짐** 토글 버튼을 패널에서 제공합니다.
- 설정 **하루 한 번 자동 업데이트**(패널의 자동 실행 토글과 같은 설정)는 **기본값이 꺼짐**입니다. 켜면 Orca가 실행 중인 동안 하루 한 번 처리하고, 실패한 날도 자동으로 반복하지 않습니다.

## 하지 않는 일

- 강제 교체·재설치·롤백, 실행 중인 에이전트 종료는 하지 않습니다. 교체·거부 판단은 각 CLI의 공식 업데이트 명령에 맡깁니다.
- 로그인·인증 정보, 대화, 모델 설정을 읽거나 저장하지 않습니다. 명령의 원시 출력은 저장하지 않고 판정된 결과만 기록합니다.
- 이 플러그인 자체는 전역 PATH·실행 정책·사용자 설정을 바꾸지 않습니다. 다만 각 CLI의 `update` 명령은 공급자의 자체 설치기를 쓰므로 그 과정에서 사용자 PATH가 바뀔 수 있습니다.

## 요구 사항

- Windows x64 (Windows 전용입니다. Codex 검증이 `x86_64-pc-windows-msvc` 배포만 가정합니다.)
- Orca 1.4.248 이상 (`orca-plugin.json`의 `engines.orca`)
- 자동 실행의 "오늘 Orca 시작" 판단은 Orca가 `%LOCALAPPDATA%\Programs\orca\Orca.exe`에 설치된 경우를 기준으로 합니다. 다른 위치에 설치했다면 자동 실행이 동작하지 않을 수 있습니다(수동 **지금 실행**은 가능).
- 네이티브 설치된 CLI. 설치 위치와 공급자 서명이 일치하는 경우에만 업데이트합니다.
  - Codex: `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe` 또는 `%USERPROFILE%\.codex\packages\standalone\current\bin\codex.exe`
  - Claude Code: `%USERPROFILE%\.local\bin\claude.exe`
- 또는 npm 전역 설치(0.2.5부터). 아래 조건을 모두 만족할 때만 업데이트합니다.
  - 해당 패키지가 npm 전역 폴더(`%APPDATA%\npm\node_modules`) 아래에 정확히 하나 있고, 실행 래퍼(`codex`·`codex.cmd`·`codex.ps1` 또는 `claude`…)가 모두 그 npm 폴더 안에만 있습니다. 네이티브 설치와 npm 설치가 함께 있거나 다른 폴더에 래퍼가 더 있으면 건너뜁니다.
  - PATH에서 찾은 `node.exe`의 서명이 유효하고 서명자가 OpenJS Foundation이며, 같은 폴더의 `node_modules\npm\bin\npm-cli.js`가 있어야 합니다.
  - 해당 CLI가 실행 중이어도 업데이트합니다. npm이 패키지 폴더 이름을 바꿔 교체하므로 실행 중인 세션은 그대로 돌고, 재시작해야 새 버전을 씁니다(임시 폴더의 더미 패키지와 npm 10.9.3으로 확인한 동작이며 실제 Codex·Claude Code 패키지로 교체해 본 것은 아닙니다). 실행 중이라 npm이 지우지 못한 옛 폴더는 같은 위치의 숨김 폴더 `.<패키지명>-<8글자>`로 남습니다(수 GB일 수 있음).
  - **백업 폴더 정리(이름이 아니라 파일 식별 번호로 확인):** 업데이트 직전에 패키지 폴더와 그 상위 폴더의 식별 번호(볼륨 일련번호+파일 인덱스)를 기록합니다. npm은 옛 패키지를 이름 변경으로 옮기고 이름 변경은 식별 번호를 바꾸지 않으므로, npm이 **정상 종료한 뒤** 기록한 식별 번호를 가진 형제 폴더가 그 백업입니다(이름이 겹쳐도 식별 번호가 증명합니다). 그 폴더를 **먼저 장부(`npm-backups.json`)에 기록한 뒤** `.acu-back-<패키지명>-<8글자>`로 이름을 바꾸고(이름 변경이 실패하면 npm 이름 그대로 장부에 둡니다), 그 폴더만 지웁니다. 장부를 쓸 수 없으면 폴더를 건드리지 않습니다. 이름 변경 뒤 장부 갱신이 끊겨도 다음 정리에서 식별 번호로 이름표 폴더를 다시 찾습니다. 지울 때마다 상위 경로가 모두 일반 폴더인지, 식별 번호·상위 폴더 식별 번호·이름 형태가 그대로인지 다시 확인하고, 경로는 장부의 문자열이 아니라 확인한 상위 폴더와 폴더 이름으로 다시 만들어 씁니다. 상위 폴더가 링크(정션·심볼릭)로 바뀌었거나 식별 번호가 다르면 지우지 않습니다. 실행 중이라 못 지우면 장부에 남겨 다음 업데이트 때 다시 시도합니다. 실패·시간 초과로 끝난 실행 뒤에는 npm이 롤백에 쓸 수 있으므로 이름 변경도 정리도 하지 않습니다. 이전부터 있던 비슷한 이름의 폴더와 장부에 없는 `.acu-back-*` 폴더는 소유를 증명할 수 없어 지우지 않고(후자는 개수만 알립니다) 직접 확인해야 합니다. 장부 파일은 어떤 식으로든 이상하면(깨짐, `null`, 한 줄만 불량, 버전 불일치) 쓰지도 덮어쓰지도 않고 아무것도 지우지 않습니다. 이름표 폴더를 식별 번호로 다시 찾는 도중 읽기 오류가 나면(검색이 불완전하면) 장부 줄을 버리지 않고 남겨 다음 정리에서 이어 갑니다. 장부는 최대 1000줄이고, 가득 차면 새 폴더는 옮기지 않고 그대로 둡니다. 장부의 식별 번호는 문자열이어야 하며 형식이 다르면 문서 전체를 거부합니다.
- 설치되지 않은 CLI는 건너뜁니다. 앱 번들 안의 바이너리나 지원하지 않는 방식(pnpm·Yarn·Bun 등)의 설치는 업데이트하지 않습니다.

## 설치

```powershell
# GitHub 저장소에서
orca plugin install manjisj/orca-ai-cli-updater

# 또는 받아 둔 폴더에서
orca plugin install <이 폴더의 절대 경로>
```

이 플러그인은 `trusted-worker`로 동작합니다(아래 보안 참고). 설치할 때 Orca가 요구 권한과 지문을 보여 주며, 내용을 확인한 뒤 `--approve <지문>`으로 다시 실행해야 설치됩니다.

설치 뒤 Orca의 플러그인 설정에서 **하루 한 번 자동 업데이트**를 켜면 자동 실행됩니다(기본은 꺼짐). 하루 한 번, 그날 Orca를 시작했거나 오전 8시가 지난 뒤에 처리합니다. 켜지 않아도 패널의 **지금 실행**으로 수동 업데이트할 수 있습니다.

### 플러그인 새 버전 확인 (0.2.7부터)

- 플러그인이 시작될 때와 이후 24시간마다(그리고 패널의 **업데이트 확인** 버튼을 누를 때) 이 저장소 `main`의 `orca-plugin.json` 한 파일(`raw.githubusercontent.com`)을 가져와 `id`와 `version`만 읽습니다. 응답은 크기·형식을 엄격히 검사하고 리디렉션은 거부하며, 설치 정보·토큰·로컬 데이터는 보내지 않습니다. GitHub는 요청한 IP 주소와 시각을 볼 수 있습니다.
- 새 버전이 있으면 패널에 알려 주기만 합니다. **자동으로 설치하지 않습니다.** 업데이트는 직접 `orca plugin update <플러그인 키>`를 실행하세요(키는 `orca plugin list`로 확인).
- Orca는 권한이 늘지 않는 업데이트를 **추가 승인 없이** 설치합니다. 저장소의 새 코드는 이 플러그인과 같은 계정 권한으로 실행되므로, 업데이트 전에 저장소의 변경 내용을 확인하세요. `orca plugin update`는 설치 방법을 따릅니다: 태그로 설치했다면 **최신 태그**로, 브랜치면 최신 커밋으로 옮기고, 커밋을 지정했다면 그대로 고정되며, 폴더에서 설치했다면 그 폴더를 다시 복사합니다. 특정 버전에 머물고 싶다면 **커밋을 지정해** 설치하세요(태그로 설치하면 `plugin update`가 더 새로운 태그로 옮깁니다).
- 플러그인 설정 **플러그인 새 버전 확인**은 **기본값이 켜짐**입니다. 끄면 자동 확인을 하지 않습니다(버튼은 직접 누른 요청이라 설정을 읽은 뒤에는 계속 동작합니다). 설정을 읽기 전이나 읽지 못했을 때는 자동이든 버튼이든 요청을 보내지 않습니다. 설정이 바뀌었다는 알림이 오면 새 값을 다시 읽는 동안 이전 허용을 쓰지 않고(진행 중인 요청도 취소), 다시 읽지 못하면 계속 멈춘 채로 둡니다. 다시 읽은 값이 이전과 같으면 화면을 되살릴 뿐 새로 확인하지 않습니다. 플러그인을 다시 시작하면 한 번 확인합니다(24시간 주기는 실행 중에만 이어지며 재시작을 넘어 기록하지 않습니다). 설정 변경 때문에 취소된 요청의 늦은 결과는 쓰지 않고, 처음 확인이 끝나기 전에 같은 값이 확인되면 보여 준 것이 없으므로 바로 다시 확인합니다.
- 비공개 포크나 다른 저장소에서 설치했다면 확인 대상은 이 공개 저장소로 고정돼 있어 해당 버전과 맞지 않을 수 있습니다.

### 제거

```powershell
orca plugin list                      # 이 플러그인의 키를 확인
orca plugin uninstall <플러그인 키>
```

기록까지 지우려면 Orca를 종료한 뒤 `%LOCALAPPDATA%\OrcaPersonalTools\AiCliUpdater\` 폴더를 삭제하세요. 이 폴더에는 이 플러그인의 상태와 결과 로그만 있습니다.

## 보안과 신뢰

- `trusted-worker`는 **내 Windows 계정 권한**으로 별도 Node.js 프로세스를 실행합니다. 코드를 읽어 보고 신뢰할 때만 설치하세요. 코드는 `runtime/`(실행기)와 `src/`(워커·패널)뿐이며 모두 이 저장소에 있습니다.
- 실행하는 외부 프로그램은 다음과 같습니다. 인수는 고정 배열로 전달하고 셸을 거치지 않습니다. 업데이트마다 180초·출력 64KiB 제한이 있습니다.
  - 서명이 확인된 Codex·Claude Code의 `update`와 `--version`
  - npm 전역 설치인 경우: 서명이 확인된 `node.exe`로 npm 진입점(`npm-cli.js`)을 실행하는 `install -g --prefix <해당 npm 폴더> <패키지>@latest`(업데이트마다 420초 제한). npm은 레지스트리에서 패키지를 내려받습니다. 이 플러그인 코드 자체는 위의 「플러그인 새 버전 확인」의 요청 하나 외에는 네트워크 통신을 하지 않습니다(업데이트 프로세스인 네이티브 CLI와 npm은 네트워크를 씁니다).
    - **npm 설치 스크립트(`postinstall` 등)가 내 계정 권한으로 실행될 수 있습니다.** 일부 패키지가 설치 스크립트를 필요로 해서 `--ignore-scripts`를 쓰지 않습니다.
    - **네이티브 설치와 달리 npm 패키지 자체의 서명·무결성은 이 플러그인이 검증하지 않습니다.** npm 레지스트리와 내 `.npmrc` 설정을 신뢰하는 구조이고, 판정은 종료 코드와 `package.json` 버전으로만 합니다.
    - 업데이트 대상 패키지는 이름이 고정된 `@openai/codex`, `@anthropic-ai/claude-code` 두 개뿐이고, 설치 위치는 `--prefix`로 현재 설치 폴더에 고정됩니다.
    - npm 설치를 신뢰하지 않거나 이 동작이 싫다면 네이티브 설치를 쓰거나 이 플러그인의 자동 실행을 켜지 마세요.
  - `powershell.exe`(Windows 시스템 폴더): 설치 파일 서명·경로 검사, 로컬 날짜·시간대·Orca 실행 시점 조회, 사용자 폴더 위치 조회
  - `taskkill.exe`(Windows 시스템 폴더): 제한 시간·출력 한도를 넘었을 때 이 플러그인이 시작한 업데이트 프로세스 트리만 종료
- 자식 프로세스에는 Windows 기본 경로·사용자 홈·임시 폴더 등 **최소 환경**만 전달합니다. API 키 등 비밀 환경 변수와 `CODEX_HOME`·`CLAUDE_CONFIG_DIR`는 전달하지 않습니다. `HTTP_PROXY`·`HTTPS_PROXY`도 전달하지 않으므로 프록시가 필요한 환경에서는 업데이트가 실패할 수 있습니다.
- 상태와 로그는 `%LOCALAPPDATA%\OrcaPersonalTools\AiCliUpdater\`에 저장합니다. 폴더 이름은 이 도구의 원래 개발 환경에서 온 것이며 코드에 고정돼 있습니다.

## 알려진 한계

- npm 설치는 완료 문구를 비교하지 않고 종료 코드 0과 디스크에서 다시 읽은 `package.json` 버전(하락·빌드 변경은 실패)으로 판정합니다. 프록시 환경 변수는 전달하지 않으므로 프록시가 필요한 환경에서는 실패할 수 있습니다. 실행 중인 세션이 쓰던 옛 폴더는 그 세션이 끝나야 지워지므로 오래 도는 세션이 있으면 큰 백업 폴더가 한동안 남지만, 다음 업데이트 때 다시 지우려고 시도합니다.
- 네이티브 설치는 공급자 CLI의 업데이트 출력 문구를 **엄격하게** 해석합니다. 공급자가 문구를 바꾸면 실제로는 성공해도 `실패`로 표시될 수 있습니다. (예: Claude Code 2.1.326에서 진행 줄 끝이 `...`에서 `…`로 바뀌어 한 번 수정했습니다.) 이런 경우 이슈로 알려 주세요.
- 확인한 버전은 Codex 0.167.0, Claude Code 2.1.327(2026년 11월)입니다. 다른 버전은 확인하지 않았습니다.
- 패널 시험은 모의 응답으로 합니다. 실제 업데이트를 실행하는 자동 시험은 없습니다.
- 지원하는 방식으로 설치된 CLI가 하나도 없으면 그날은 실패로 기록됩니다.
- 시간 초과나 비정상 종료가 업데이트 도중에 나면 `updater.lock`이나 미완료 시도가 남아 이후 자동·수동 실행이 건너뛰어질 수 있습니다. 아직 패널에 복구 기능이 없습니다. 이때는 `codex`/`claude` 업데이트가 실제로 돌고 있지 않은지 확인한 뒤, Orca를 종료하고 `%LOCALAPPDATA%\OrcaPersonalTools\AiCliUpdater\` 폴더를 삭제하면 처음 상태로 돌아갑니다(기록도 지워집니다). 계속되면 이슈로 알려 주세요.
- 설치·서명·경로·버전 확인이 하나라도 실패하면 이유가 한 문장으로만 표시되어 원인(경로, 서명, 안티바이러스 등)을 가려내기 어렵습니다.
- 화면 문구와 날짜 형식은 한국어(`ko-KR`)로 고정돼 있습니다.
- 새 버전 확인은 알림만 하며, 확인한 버전이 안전한지는 판단하지 않습니다. 확인 대상 저장소와 `main` 브랜치의 변경은 신뢰해야 합니다.
- npm 설치 지원(0.2.5 이후)에는 독립 검수에서 지적된 **미해결 사항**이 있습니다.
  - Node.js·npm 번들을 신뢰하는 근거는 설치 위치와 Node.js 서명뿐이며, npm 코드 자체의 무결성은 확인하지 않습니다.
  - 백업 폴더 정리는 파일 식별 번호로 소유를 확인하지만 확인과 삭제 사이의 아주 짧은 시간차를 완전히 없애지는 못하고, 같은 시각에 같은 패키지를 사용자가 직접 `npm i -g` 하는 등 겹치는 작업도 막지 못합니다. 확인할 수 없는 폴더는 지우지 않고 남깁니다. **장부는 같은 계정 권한으로 쓸 수 있는 일반 파일**이라 이 확인들은 실수(낡은 항목, 바뀐 폴더, 이름이 비슷한 폴더)를 막기 위한 것이며, 같은 계정 권한으로 폴더의 실제 식별 번호를 알아내 장부를 일부러 꾸미는 경우까지 막지는 못합니다(그 권한이면 그 폴더를 직접 지울 수도 있습니다). NTFS 이외의 볼륨(ReFS·FAT·네트워크 드라이브 등)에서의 식별 번호 동작은 확인하지 못했습니다.
  - 실행 중인 CLI도 업데이트하며, 실행 중 감지는 `codex.exe`·`claude.exe` 이름의 프로세스만 대상입니다. 업데이트 중에 새로 시작한 세션은 막지 못합니다.
  - npm 설정에 따라 설치 없이 종료 코드 0이 나올 수 있고, 버전 하락은 적용된 뒤에야 `실패`로 표시됩니다.
  - 이런 점이 걱정되면 네이티브 설치를 쓰거나 자동 실행을 켜지 마세요.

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
