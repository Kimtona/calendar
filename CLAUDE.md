# Mini Calendar 개발 안내

이 저장소에서 작업하는 Claude와 개발자를 위한 문서입니다. 지금의 배포 상태와 남은 일은 [docs/HANDOFF.md](docs/HANDOFF.md)에 있습니다. 작업을 시작하기 전에 함께 읽으세요.

## 먼저 지킬 것

- **`main`에 push하면 바로 배포됩니다.** 커밋, push, 배포는 사용자가 요청했을 때만 합니다.
- **공개 저장소입니다.** 비밀 키, 실제 일정, 메일 주소, 개인 컴퓨터의 경로를 커밋하지 않습니다. 커밋 작성자도 GitHub noreply 주소를 씁니다.
- **실제 Supabase 프로젝트는 사용자가 직접 관리합니다.** SQL과 대시보드 설정은 사용자에게 안내하고, 비밀 값을 채팅으로 요구하지 않습니다.
- **일정 데이터의 보존이 기능보다 우선입니다.** 되돌릴 수 없는 DB 변경은 실행 전에 확인받습니다.
- 요청받지 않은 기능 추가, 리팩토링, 의존성 업데이트를 하지 않습니다.
- 이미 push한 태그, 릴리스, Git 히스토리를 바꾸지 않습니다.
- 사용자에게는 한국어로 답합니다.

## 목적과 디자인 철학

개인이 매일 쓰는 월간 캘린더입니다. 기능의 수보다 **단순함과 디자인 완성도**가 먼저입니다.

- 넣지 않기로 정한 것: 시간 단위 일정, Todo, AI, 사이드바, 대시보드, 그림자, 그라데이션, 장식.
- 약속 시간을 맞추는 When2meet 같은 기능은 나중에 따로 설계하기로 했으므로 먼저 만들지 않습니다.
- Local-first입니다. 로그인 없이 모든 기본 기능을 쓸 수 있고, 동기화나 공유를 쓰지 않는 사람에게 관련 UI나 로그인을 요구하지 않습니다.
- 유료 서비스를 쓰지 않습니다. GitHub Pages, Supabase, Turnstile의 무료 범위 안에서 운영합니다.
- 화면의 문구, 코드 주석, 커밋 메시지는 영어입니다. 문서는 한국어이고, 직접 운영하기 가이드와 `public/`의 안내 페이지는 두 언어입니다.

## 기술 스택과 구조

React 19, TypeScript, Vite. 서버는 Supabase(PostgreSQL, Auth, Realtime)이고 `@supabase/supabase-js` 외에 다른 런타임 라이브러리는 없습니다. 빌드 결과는 파일로도 열리는 `dist/index.html` 하나입니다(`vite-plugin-singlefile`).

| 위치 | 내용 |
| --- | --- |
| `src/data.ts` | 데이터 모델, 저장 형식의 버전, 읽기와 쓰기, 3-way 병합(`rebase`), Undo(`revert`), Import |
| `src/storage.ts` | LocalStorage 저장, 여러 창의 동시 저장, 화면 설정 |
| `src/merge.ts` | 서버와의 차이 계산과 병합. 네트워크와 화면을 다루지 않는 순수 함수 |
| `src/selections.ts` | `Shared`와 `picks`의 차이 계산과 병합 |
| `src/sync.ts` | 언제 보내고 받을지 정하는 동기화 엔진 |
| `src/server.ts` | Supabase 호출, 로그인, 링크. 서버와 통신하는 유일한 파일 |
| `src/Root.tsx` | 내 캘린더와 공유 링크 화면 중 무엇을 열지 결정 |
| `src/App.tsx` | 화면 상태와 사용자의 동작 |
| `src/CalendarGrid.tsx`, `axis.ts`, `layout.ts` | 이어지는 세로 스크롤, 드래그, 막대 배치 |
| `src/EventEditor.tsx`, `ModePick.tsx` | 일정 편집, Mode 선택 |
| `src/ModeMenu.tsx`, `ShareMenu.tsx`, `CloudMenu.tsx`, `Settings.tsx` | 메뉴 |
| `src/styles.css` | 모든 스타일. 휴대폰은 `max-width: 640px` |
| `src/captcha.ts`, `public/captcha.html` | 사람인지 확인(Turnstile). 별도 페이지에서 실행 |
| `public/sw.js` | 오프라인용 서비스 워커 |
| `public/about.html`, `privacy.html`, `terms.html` | Google 브랜딩 인증에도 쓰는 안내 페이지 |
| `server.json` | 공개해도 되는 서버 주소와 키. 비밀 키를 넣으면 빌드가 실패함 |
| `supabase/migrations`, `supabase/tests` | 데이터베이스 SQL, 권한 테스트 |

## 개발, 테스트, 배포

```sh
npm ci
npm run dev      # 개발 서버
npm run build    # 타입 검사와 빌드. CI도 같은 명령을 씀
```

- `npm run dev`도 `server.json`을 읽으므로 **실제 서버**에 연결된 빌드입니다. 동기화와 공유를 개발할 때는 로컬 Supabase를 켜고 `CALENDAR_SERVER_URL`과 `CALENDAR_SERVER_KEY`를 지정합니다. 명령은 [docs/server.md](docs/server.md#로컬에서-개발하고-테스트하기)에 있습니다.
- `npm run test:server`는 권한 우회를 시도하는 테스트입니다. Docker와 로컬 서버가 필요하고, **실제 프로젝트에는 절대 실행하지 않습니다.**
- LocalStorage는 주소마다 따로입니다. 개발 서버, `file://`, 배포 주소의 일정은 서로 보이지 않습니다.
- `main`에 push하면 GitHub Actions(`.github/workflows/deploy.yml`)가 1분 안팎에 배포합니다. 태그를 push해도 배포되지 않습니다.
- 빌드는 재현됩니다. 배포를 확인할 때는 두 값이 같은지 봅니다.

  ```sh
  curl -s https://kimtona.github.io/calendar/ | shasum -a 256
  shasum -a 256 dist/index.html
  ```

### 화면 테스트

저장소에는 자동 화면 테스트가 없습니다. 지금까지는 임시 Playwright 스크립트로 확인했습니다. 화면이나 데이터 코드를 바꾸면 Chromium과 WebKit, 데스크톱과 휴대폰 크기에서 관련 항목을 확인하세요.

- 일정 만들기, 이동, 기간 조정, 순서 변경(마우스와 터치), 편집, 메모, Undo
- 스크롤, `Today`, 다시 열었을 때의 위치
- 이전 버전에서 저장한 데이터로 열기, Import와 Export
- 두 창에서 동시에 저장하기
- 두 기기의 동시 수정, 오프라인 수정 뒤 재연결, Mode 삭제와 이동이 겹치는 경우
- 공유 링크: 보기, 편집, 날짜 범위, 숨긴 메모, 링크 끄기
- 서비스 워커 설치 뒤 오프라인으로 열기

로그인이 필요한 시나리오는 로컬 Supabase의 테스트용 복사본에서 Google 대신 다른 OIDC 제공자를 가짜 로그인 서버에 연결해 확인했습니다. 배포된 사이트를 자동으로 테스트할 때는 실제 Supabase로 가는 요청을 막습니다.

## 데이터 모델

모든 데이터는 `CalendarData` 하나입니다(`src/data.ts`).

| 항목 | 내용 |
| --- | --- |
| `modes` | Mode 목록. `me`는 항상 있음 |
| `events` | 모든 Mode의 일정을 담은 목록 하나. **배열 순서가 화면의 표시 순서** |
| `selections` | `Shared`로 만든 공유용 Mode |
| `removals` | 서버에서 아직 삭제하거나 되살려야 하는 캘린더 |

### Mode의 종류

**일정은 언제나 하나만 저장하고, 나머지는 id로 가리킵니다.** 복제하지 않습니다.

| | 일반 Mode | 여러 Mode에 넣은 일정 | `Shared` (선택 목록) | 링크로 받은 Mode |
| --- | --- | --- | --- | --- |
| 저장 방식 | `event.mode`가 그 Mode | 원본은 `event.mode` 한 곳, 다른 Mode는 `Mode.picks`에 id | `selections[].picks`에 id | `mode.sync.link`가 있음 |
| 새 일정 만들기 | 가능 | 편집창에서 Mode를 여러 개 선택 | 불가. 기존 일정을 고르기만 함 | 편집 권한이 있을 때 |
| 색 | Mode의 팔레트 | 원본 Mode의 팔레트 | 원본 Mode의 팔레트 | 소유자의 팔레트 |
| 여기서 빼면 | 다른 Mode에도 있으면 그중 첫 Mode로 원본이 옮겨짐 | `picks`에서만 빠짐 | `picks`에서만 빠짐 | 빼기는 없고 삭제만 가능 |
| 공유 링크 | 보기, 편집 | 해당 Mode의 일정으로 보임 | 보기 전용 | 소유자만 만들 수 있음 |

- `All`은 저장된 Mode가 아니라 전체를 모아 보는 화면입니다.
- `Remove from …`은 그 Mode에서만 빼고, `Delete`는 일정 자체를 삭제합니다.
- Mode를 삭제해도 다른 Mode에 있는 일정은 남습니다.
- 다른 사람이 공유한 일정은 내 Mode나 `Shared`에 함께 넣을 수 없습니다.
- 팔레트 색을 쓴 일정은 색이 숫자(팔레트 칸), 직접 입력한 색은 HEX 문자열입니다.

일정을 옮기거나 id를 바꿀 때는 `moveToMode`, `settle`, `mapEvents`, `leaveMode`, `deleteMode`를 씁니다. `events`를 직접 바꾸면 `picks`의 참조가 끊어질 수 있습니다.

### 브라우저 저장소

| LocalStorage 키 | 내용 |
| --- | --- |
| `calendar.v3` | 캘린더 전체 |
| `calendar`, `calendar.v2` | Mode가 생기기 전의 데이터와 가져온 기록. 백업이므로 지우지 않음 |
| `calendar.before-sync` | 처음 동기화하기 직전의 사본 |
| `calendar.visit.…` | 링크로 열어 보는 캘린더. 내 일정과 섞이지 않게 따로 저장 |
| `calendar.view`, `calendar.event-size` | 마지막으로 본 Mode, 일정 글자 크기. 이 기기에만 저장하고 동기화하거나 Export하지 않음 |
| `calendar.account`, `calendar.session` | Google 로그인, 공유 링크용 익명 로그인 |

저장 형식은 버전 3~6이고, 쓰는 기능에 필요한 **가장 낮은 버전**으로 저장합니다. 앱은 자신이 모르는 새 버전의 데이터를 보여주기만 하고 덮어쓰지 않습니다. 형식을 바꾸면 `NEWEST_VERSION`을 올리고, 이전 버전을 계속 읽어야 합니다.

## 서버와 동기화

### 데이터베이스

| 테이블 | 내용 |
| --- | --- |
| `private.cloud_users` | 동기화를 쓸 수 있는 계정의 허용 목록 |
| `calendars` | Mode와 `Shared`(`is_selection`). `rev`는 변경할 때마다 커짐 |
| `events` | 일정. 삭제하면 표시만 해 두고 30일 뒤에 지움. 옮겨졌으면 `moved_to`, `moved_id`에 새 위치를 기록 |
| `selected_events` | 다른 캘린더의 일정을 가리키는 참조. `picks`와 `Shared`가 함께 씀 |
| `share_links`, `members` | 링크의 권한, 날짜 범위, 메모 포함 여부와 링크로 들어온 사람 |
| `applied_ops` | 이미 처리한 묶음. 같은 것을 다시 보내도 한 번만 반영 |

테이블은 직접 읽거나 쓸 수 없고, 권한을 확인하는 DB 함수로만 접근합니다. 권한 구조와 지켜야 할 이유는 [docs/server.md](docs/server.md#권한-구조)에 있습니다.

### 동기화 방식

- Mode마다 서버가 마지막으로 확인한 상태(`sync.base`)를 보관하고, 화면의 상태와 비교한 **차이**를 보냅니다. 따로 관리하는 대기열이 없으므로 오프라인에서 고친 내용도 저장된 데이터에 그대로 들어 있습니다.
- 보내기 전에 묶음과 고유 id를 먼저 저장합니다(`sync.sending`). 응답을 받지 못하면 같은 묶음을 다시 보냅니다.
- 실시간 신호에는 버전 번호만 있습니다. 내용은 매번 권한 검사를 거쳐 받습니다. 신호가 끊기면 1분마다 확인합니다.
- 여러 창이 동시에 동기화하지 않도록 Web Locks를 씁니다.
- 처음 로그인하면 기기와 서버의 일정을 합칩니다. 똑같은 일정은 하나로, 다른 일정은 둘 다 남깁니다.
- 앱은 네트워크 우선 서비스 워커로 오프라인에서도 열립니다. 일정은 서비스 워커가 아니라 LocalStorage에 있습니다.

### 충돌 처리

| 상황 | 결과 |
| --- | --- |
| 같은 일정의 서로 다른 항목을 고침 | 모두 반영. 시작일과 종료일은 한 항목으로 취급 |
| 같은 항목을 고침 | 나중에 도착한 쪽. 메모는 두 내용을 모두 남김 |
| 한쪽은 고치고 한쪽은 삭제 | 삭제가 우선이고, 고친 사람에게 `Restore`를 제안 |
| 고치는 동안 다른 기기에서 일정을 옮김 | 고친 내용이 새 위치를 따라감 |
| 다른 Mode에 있는 줄 모르고 Mode를 삭제 | 서버가 그 일정을 다른 Mode로 옮긴 뒤 삭제 |
| 권한이나 공유 범위가 줄어 보낼 수 없게 됨 | 보내지 못한 내용을 개인 Mode에 사본으로 남김 |
| 한 브라우저의 두 창이 동시에 저장 | 저장 기록(`savedBy`, `saves`)으로 빠진 변경을 찾아 다시 합침 |

## 반드시 지킬 개발 원칙

### 데이터 손실 방지

1. 사용자가 입력한 내용을 알리지 않고 버리지 않습니다. 합칠 수 없으면 둘 다 남깁니다.
2. 한 Mode에서 한 일이 다른 Mode의 일정을 지우면 안 됩니다. 기기의 정보는 오래되었을 수 있으므로 **서버에서도 보장**합니다.
3. 상태를 통째로 덮어쓰지 않습니다. 동시에 바뀔 수 있는 값은 `rebase`, `mergeContent`, `mergePicks`처럼 이전 값과 비교해 합칩니다.
4. 읽지 못한 저장 데이터는 `<키>.backup`에 남깁니다. 옛 키와 백업을 정리하지 않습니다.
5. 요청은 여러 번 도착해도 결과가 같아야 합니다.
6. 이전 버전의 앱이 열려 있는 창과 기기를 항상 고려합니다. 새 앱과 옛 앱, 새 DB와 옛 DB의 조합이 모두 데이터를 지켜야 합니다.
7. `merge.ts`, `selections.ts`, `sync.ts`, `storage.ts`, SQL을 바꾸면 순서를 무작위로 섞은 동시 수정으로 유실과 중복을 검사합니다. 남은 한계는 숨기지 말고 보고합니다.

### 개인정보와 권한

- 권한, 날짜 범위, 숨긴 메모는 화면이 아니라 서버가 지킵니다. 다른 Mode에 관한 정보는 존재 여부도 링크로 나가면 안 됩니다.
- 로그인하지 않고 링크도 열지 않은 사람의 브라우저는 서버에 접속하지 않습니다.
- 페이지가 연결할 수 있는 곳은 CSP로 제한합니다(`index.html`, `vite.config.ts`). 외부 스크립트, 글꼴, 분석 도구를 추가하지 않습니다. 공유 링크의 토큰이 주소에 있으므로 Turnstile도 본문 페이지에 넣지 않습니다.
- 저장하거나 전송하는 데이터가 달라지면 `public/privacy.html`도 두 언어 모두 고칩니다.

### 기존 기능과 디자인 유지

- 요청받은 부분만 바꾸고, 그 밖의 글자 크기, 여백, 색, 배치가 그대로인지 전후를 비교합니다.
- 새 화면 요소보다 기존 부품(`Popover`, `Pick`, `HexInput`)과 `styles.css`의 변수를 먼저 씁니다.
- iPhone과 MacBook 모두에서 확인합니다. 터치와 마우스의 동작이 다릅니다.
- 팔레트 프리셋(`src/colors.ts`)은 DB 함수 `private.hex`에도 있습니다. 바꾸려면 새 SQL 파일이 필요합니다.
- 앱 이름은 `Mini Calendar`입니다. `about.html`, Google 로그인 화면의 이름과 같아야 합니다.
- `public/`의 안내 페이지와 `docs/google-logo.png`는 Google 브랜딩 인증에 쓰이므로 요청 없이 바꾸지 않습니다.

## 데이터베이스 변경과 배포 순서

순서, 다시 실행했을 때의 결과, 새 파일을 만드는 규칙은 [supabase/README.md](supabase/README.md)에 있습니다. 특히 다음을 지킵니다.

- 이미 실행한 SQL 파일은 고치지 않고 새 파일을 추가합니다. 열, 표, 함수는 추가만 합니다.
- **사용자가 SQL을 먼저 실행하고, 성공을 확인한 뒤 앱을 배포합니다.** 새 앱은 SQL을 실행하기 전의 서버에서도 나머지 기능이 작동해야 합니다.
- `20261228000000_selections.sql`은 다시 실행하지 않습니다.
- 배포 뒤에는 파일의 SHA-256과 실제 사이트의 동작을 확인하고, 로그인이 필요한 기능은 사용자가 실제 기기에서 확인합니다.

## 문서

| 문서 | 언제 보나 |
| --- | --- |
| [docs/HANDOFF.md](docs/HANDOFF.md) | 지금의 상태, 남은 일, 릴리스 절차 |
| [README.md](README.md) | 기능과 사용법. 동작의 기준 |
| [CHANGELOG.md](CHANGELOG.md) | 버전별 변경과 알려진 한계 |
| [supabase/README.md](supabase/README.md) | SQL 파일의 순서와 규칙 |
| [docs/server.md](docs/server.md) | 원본 사이트의 서버 설정, 권한 구조, 로컬 서버, 브랜딩 입력값 |
| [docs/ROLLBACK.md](docs/ROLLBACK.md) | 안정 버전으로 되돌리기 |
| [docs/SELF_HOSTING.ko.md](docs/SELF_HOSTING.ko.md), [영어](docs/SELF_HOSTING.md) | 다른 사람이 직접 운영하는 방법 |

같은 내용을 여러 문서에 적지 말고 링크합니다. 기능을 바꾸면 README와 CHANGELOG를, SQL이나 `server.json`, 화면 문구, Supabase 설정을 바꾸면 두 언어의 가이드도 고칩니다. 배포하거나 상태가 달라지면 HANDOFF를 고칩니다.
