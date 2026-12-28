# 개발 상태와 인수인계

**2026-12-29 기준.** 개발은 일단 마쳤고 실제로 사용하는 단계입니다. 남은 일은 Google OAuth 브랜딩 인증과 `v1.0.0` 정식 릴리스뿐입니다. 사용자가 따로 요청하지 않으면 새 기능을 만들지 않습니다.

구조와 개발 원칙은 [CLAUDE.md](../CLAUDE.md)에 있습니다.

## 현재 버전

| | |
| --- | --- |
| 안정 버전 | 태그 `v0.9.0` (커밋 `874124c`) |
| 배포된 앱 | `e384874`. `v0.9.0`에 [`Event font size`](#event-font-size)를 더한 것. 이후의 커밋은 문서만 변경 |
| 배포된 `index.html`의 SHA-256 | `8b7b2fc6368a5dc2e2c3dfdc5095e234afaedb4e3d268e0b371a8e64d270e434` |
| 주소 | https://kimtona.github.io/calendar/ |
| 데이터베이스 | SQL 파일 세 개를 모두 적용. `v0.9.0` 이후 변경 없음 |
| 저장 데이터 | 버전 3~6. `v0.9.0` 이후 변경 없음 |
| GitHub 릴리스 | 없음. `v1.0.0`부터 만들 예정 |

`v0.9.0`으로 되돌려야 하면 [ROLLBACK.md](ROLLBACK.md)를 따릅니다. DB는 그대로 두고 앱만 되돌리면 됩니다.

## 구현한 기능

- **캘린더**: 이어지는 세로 스크롤, 오늘이 있는 주에서 시작, 드래그로 만들기·이동·기간 조정·순서 변경, 메모와 링크, 팔레트, Import/Export, 오프라인, 앱 설치
- **Mode**: 독립적인 Mode와 `All`, 일정 하나를 여러 Mode에 넣기
- **동기화**: 허용된 Google 계정의 기기 간 자동 동기화
- **공유**: 권한, 날짜 범위, 메모 포함 여부를 정하는 링크. `Shared`로 고른 일정만 공유
- **문서**: 영어와 한국어의 직접 운영하기 가이드, 소개, 개인정보처리방침, 약관

사용법은 [README](../README.md), 버전별 변경은 [CHANGELOG](../CHANGELOG.md)에 있습니다.

### Event font size

일정 제목을 더 길게 보여주려고 가장 최근에 추가했습니다. 오른쪽 아래 팔레트 메뉴에서 고릅니다.

| | Small | Medium (기본) | Large (`v0.9.0`의 크기) |
| --- | --- | --- | --- |
| 데스크톱 | 10px | 11.5px | 14px |
| 휴대폰 (너비 640px 이하) | 8px | 9px | 11px |

- 화면 크기가 기기마다 다르므로 **기기별로** LocalStorage의 `calendar.event-size`에 저장합니다. 동기화하거나 Export하지 않습니다.
- `<main>`의 `data-event-size`가 CSS 변수 `--event-size`를 바꿉니다. 막대의 높이와 다른 글자는 바뀌지 않습니다.
- 막대의 좌우 여백도 함께 줄였습니다. 이 여백은 고른 크기와 관계없이 같습니다.

## 확인한 것

### 자동 테스트

| 대상 | 결과 |
| --- | --- |
| 서버 권한 (`npm run test:server`, 로컬 서버) | 44개 통과 |
| 화면 (Chromium·WebKit, 데스크톱·휴대폰 크기) | 드래그, 편집, 스크롤, Mode, Import, 이전 버전의 데이터 통과 |
| 동기화와 공유 (로컬 서버) | 첫 연결, 여러 Mode, `Shared`, 링크 권한, 오프라인 통과 |
| 두 기기와 손님의 무작위 동시 수정 280회 | 소유자의 기기 사이에서 유실과 중복 없음 |
| 두 창의 동시 저장 183회 | 누락 없음 |
| 배포된 사이트 | 글자 크기, 여러 Mode, `v0.9.0` 데이터 유지, 오프라인 통과 |

화면과 동기화 테스트는 임시 스크립트로 실행했고 저장소에는 없습니다. 다시 확인할 항목은 [CLAUDE.md](../CLAUDE.md#화면-테스트)에 정리했습니다.

### 사용자가 직접 확인한 항목

MacBook과 iPhone에서 여러 Mode, `Shared`, 일정 수정과 삭제, 동기화, 링크 공유, `Event font size`가 모두 정상입니다. 디자인과 기능에도 만족했습니다.

## 알려진 한계

목록은 [CHANGELOG](../CHANGELOG.md#알려진-한계)에 있습니다. 사용자가 개인용으로 받아들일 만하다고 판단했으므로, 요청 없이 고치지 않습니다. 다시 살펴볼 때 필요한 배경만 적습니다.

- **30일 넘게 오프라인이던 기기**: 일정이 어디로 옮겨졌는지에 관한 기록을 서버가 30일 뒤 지우기 때문입니다.
- **손님이 되살리는 순간 소유자가 그 Mode에서 빼면 두 개가 됨**: 하나로 합치려면 그 일정이 다른 Mode에 있다는 사실을 손님에게 알려야 해서 그대로 두었습니다.
- **같은 제목이나 날짜를 동시에 수정**: 나중에 도착한 쪽이 남습니다.
- **두 기기가 같은 일정을 서로 다른 Mode에서 동시에 뺌**: 둘 다 반영하면 일정이 사라지므로 한쪽에 남깁니다.
- **무료 플랜**: 서버 자동 백업이 없고, 오래 쓰지 않으면 Supabase 프로젝트가 정지되거나 Google 로그인 클라이언트가 삭제될 수 있습니다. 기한과 예방 방법은 [가이드](SELF_HOSTING.ko.md#무료-플랜의-한도)에 있습니다.

## 데이터베이스

실제 Supabase 프로젝트에 세 파일을 순서대로 적용했습니다.

1. `20261227000000_sync_and_sharing.sql`
2. `20261228000000_selections.sql`
3. `20261228120000_several_modes.sql`

**지금 실행할 SQL은 없습니다.** 특히 2번을 다시 실행하면 함수 다섯 개가 이전 내용으로 돌아갑니다. 실수로 실행했다면 3번을 한 번 더 실행합니다. 데이터는 바뀌지 않습니다. 자세한 내용은 [supabase/README.md](../supabase/README.md#다시-실행하면)에 있습니다.

## Google OAuth 브랜딩 인증

인증이 끝나지 않아도 로그인과 동기화는 정상입니다. 로그인 화면에 앱 이름 대신 Supabase 주소가 나올 뿐입니다.

| 단계 | 상태 |
| --- | --- |
| 소개, 개인정보처리방침, 약관 페이지와 로고 | 완료, 배포됨 |
| Google Cloud의 Branding 값 입력 | 완료 |
| `https://kimtona.github.io/`의 소유권 확인 파일 | `Kimtona.github.io` 저장소의 루트에 배포됨 |
| Search Console 확인, Publish app, Verify Branding | 어디까지 진행했는지 사용자에게 확인 |
| 인증 통과와 Publish branding | **아직 완료되지 않음** |

- 입력값과 순서는 [server.md 7단계](server.md#7-google-로그인-화면에-앱-이름-띄우기)에 있습니다. 통과한 뒤 7일 안에 **Publish branding**을 눌러야 합니다.
- `github.io`는 DNS로 소유권을 확인할 수 없어 통과하지 못할 수 있습니다. 막히면 **View issues**의 문구부터 확인합니다. 개인 도메인은 비용이 들므로 사용자의 결정이 필요합니다.
- `Kimtona.github.io`의 `main`은 다른 프로젝트의 빌드 결과입니다. 그 사이트를 다시 배포하면 소유권 확인 파일이 지워질 수 있으므로, 원본 프로젝트의 `public/`에도 파일을 넣어야 합니다.
- 인증이 끝날 때까지 안내 페이지, 로고, `public/screenshot.png`를 바꾸지 않습니다.

## `v1.0.0` 정식 릴리스

브랜딩 인증이 끝나고 **사용자가 진행하라고 한 뒤에** 시작합니다. 인증이 끝내 통과하지 않으면 그 상태로 릴리스할지 사용자에게 묻습니다.

1. 사용자가 시크릿 창에서 **Continue with Google**을 눌러 로그인 화면에 `Mini Calendar`가 나오는지 확인합니다.
2. 버전을 바꿉니다. `npm version 1.0.0 --no-git-tag-version`은 `package.json`과 `package-lock.json`만 고칩니다.
3. 문서를 고칩니다.
   - `CHANGELOG.md`: `[Unreleased]`를 `[1.0.0]`과 날짜로 바꾸고, 구성별 버전 표와 맨 아래 링크를 추가
   - `README.md`: 현재 안정 버전
   - `docs/ROLLBACK.md`: 되돌릴 기준을 `v1.0.0`으로 바꿀지 결정하고, 바꾼다면 SHA-256과 명령의 태그도 함께 수정
   - `docs/server.md` 7단계와 이 문서: 인증 결과와 현재 버전
4. `npm ci && npm run build`를 실행하고 비밀 값과 개인정보가 없는지 확인합니다. 앱 코드가 그대로라면 `dist/index.html`의 SHA-256도 위의 표와 같습니다.
5. 커밋하고 `main`에 push합니다. 배포된 파일의 SHA-256이 빌드와 같은지 확인합니다.
6. 배포를 확인한 커밋에 태그와 릴리스를 만듭니다. 릴리스 본문은 CHANGELOG의 해당 부분을 씁니다.

   ```sh
   git tag -a v1.0.0 -m "Mini Calendar 1.0.0"
   git push origin v1.0.0
   gh release create v1.0.0 --verify-tag --title "Mini Calendar 1.0.0" --notes-file <본문 파일>
   ```

`v0.9.0` 태그는 그대로 둡니다.

## 다음 세션에서 먼저 할 일

1. [CLAUDE.md](../CLAUDE.md)와 이 문서를 읽습니다.
2. 저장소와 배포 상태가 이 문서와 같은지 봅니다.

   ```sh
   git fetch && git status -sb && git log --oneline -5 && git tag
   git diff --stat e384874 origin/main    # 문서만 나와야 함
   gh run list -L 3
   curl -s https://kimtona.github.io/calendar/ | shasum -a 256
   ```

3. 사용자에게 다음을 확인합니다. 저장소에서는 알 수 없습니다.
   - 브랜딩 인증이 어디까지 진행되었는지
   - Supabase, Google Cloud, Cloudflare의 설정이 [server.md](server.md)의 1~6단계와 같은지
   - 실제로 쓰면서 불편하거나 이상했던 점이 있는지
4. 요청받은 일만 진행하고, 상태가 달라지면 이 문서를 고칩니다.
