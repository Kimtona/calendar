# 동기화·공유 서버 설정

> 이 문서는 원본 사이트(`kimtona.github.io/calendar`)의 설정 기록입니다. 자신의 캘린더를 운영하려면 [직접 운영하기 가이드](SELF_HOSTING.ko.md)([English](SELF_HOSTING.md))를 따르세요.

Cloud sync와 공유는 [Supabase](https://supabase.com) 프로젝트 하나와 Google 로그인을 사용합니다. 둘 다 무료 범위로 충분합니다.
순서대로 하면 됩니다. Google과 Supabase가 서로의 값을 필요로 해서 두 사이트를 한 번 오갑니다.

> `sb_secret_`으로 시작하는 키, 데이터베이스 비밀번호, Google **Client secret**, Turnstile **Secret key**는 저장소나 채팅 어디에도 올리지 마세요. 앱에 필요한 값은 5단계의 세 개뿐입니다.

## 1. Supabase 프로젝트 만들기

1. [supabase.com/dashboard](https://supabase.com/dashboard) → **New project**. 지역은 `Northeast Asia (Seoul)`을 권장합니다.
2. 왼쪽 **SQL Editor**에 [`supabase/migrations`](../supabase/migrations)의 SQL 파일을 이름 순서대로 하나씩 붙여넣고 **Run**. 이미 실행한 파일은 다시 실행하지 않습니다. 파일마다 하는 일은 [마이그레이션 문서](../supabase/README.md)에 있습니다.
3. 같은 곳에서 Cloud sync를 쓸 Google 주소를 등록합니다. **이 목록에 있는 계정만** 서버에 캘린더를 저장할 수 있습니다. 주소는 소문자로 쓰고, 저장소에는 올리지 마세요.

   ```sql
   insert into private.cloud_users (email) values ('내주소@gmail.com');
   ```

## 2. Google 로그인 준비하기

[Google Cloud Console](https://console.cloud.google.com/auth/overview)에서 새 프로젝트를 만들고 **Google Auth Platform**을 설정합니다.

1. **Branding**: 앱 이름 `Mini Calendar`와 본인 이메일. 로그인 화면에 이 이름을 띄우는 방법은 [7단계](#7-google-로그인-화면에-앱-이름-띄우기)에 있습니다.
2. **Audience**: `External`을 고릅니다. 상태는 **Testing**으로 두어도 됩니다. 이메일과 프로필만 요청하는 앱에는 [Test users 제한이 적용되지 않으므로](https://support.google.com/cloud/answer/15549945), Testing은 다른 사람의 로그인을 막지 못합니다. 막는 일은 1단계의 허용 목록과 3단계의 Hook이 합니다.
3. **Data Access**: `openid`를 직접 추가하고 `userinfo.email`, `userinfo.profile`이 있는지 확인합니다. Google 캘린더 권한은 필요 없습니다.
4. **Clients → Create client → Web application**
   - **Authorized JavaScript origins**: `https://kimtona.github.io`
   - **Authorized redirect URIs**: `https://<프로젝트 ID>.supabase.co/auth/v1/callback` (정확한 주소는 3단계의 Google 설정 화면에 나옵니다)
5. 만들어진 **Client ID**와 **Client secret**을 복사해 둡니다.

## 3. Supabase 로그인 설정하기

**Authentication**에서 설정합니다.

1. [**Sign In / Providers**](https://supabase.com/dashboard/project/_/auth/providers)
   - **Google**: 켜고 Client ID와 Client secret을 붙여넣기
   - **Allow anonymous sign-ins**: 켜기 (공유 링크를 여는 사람용)
   - **Email**: 끄기
2. [**URL Configuration**](https://supabase.com/dashboard/project/_/auth/url-configuration): **Site URL**과 **Redirect URLs**에 모두 `https://kimtona.github.io/calendar/`
3. [**Hooks**](https://supabase.com/dashboard/project/_/auth/hooks) → **Before User Created** → 종류는 SQL(Postgres 함수), 스키마 `public`, 함수 `check_new_user` → 켜기.
   **빠뜨리면 안 되는 단계입니다.** 이것이 없으면 모르는 사람이 캘린더를 저장하지는 못해도 빈 계정은 만들 수 있습니다.
4. **Rate Limits**: 익명 로그인은 기본으로 IP당 시간당 30회입니다. 학교처럼 여러 명이 한 네트워크에서 링크를 연다면 늘리세요.

## 4. 실시간 연결 잠그기

[**Realtime → Settings**](https://supabase.com/dashboard/project/_/realtime/settings)에서 **Allow public access**를 끕니다.

## 5. 앱에 연결하기

**Settings → API Keys**의 **Publishable key**와 프로젝트 주소, 그리고 [Cloudflare Turnstile](https://dash.cloudflare.com/?to=/:account/turnstile) 위젯(Managed, hostname `kimtona.github.io`)의 **Site key**를 `server.json`에 넣습니다. 세 값은 공개되어도 됩니다.
비밀 키를 넣으면 빌드가 실패합니다.

```json
{
  "url": "https://xxxx.supabase.co",
  "publishableKey": "sb_publishable_...",
  "turnstileSiteKey": "0x4..."
}
```

## 6. CAPTCHA 켜기

**앱을 배포한 뒤에** 켭니다. 먼저 켜면 배포할 때까지 공유 링크를 처음 여는 사람이 들어올 수 없습니다.

[**Authentication → Bot and Abuse Protection**](https://supabase.com/dashboard/project/_/auth/protection)에서 **Enable CAPTCHA protection**을 켜고, 제공자로 Turnstile을 고른 뒤 Turnstile의 **Secret key**를 입력합니다.

익명 계정을 새로 만들 때만 적용됩니다. Google 로그인, 자동 동기화, 이미 링크를 연 브라우저에는 영향이 없습니다.
문제가 생기면 여기서 끄면 됩니다. 앱은 켜져 있을 때와 꺼져 있을 때 모두 작동합니다.

## 7. Google 로그인 화면에 앱 이름 띄우기

인증(Brand Verification)을 받기 전에는 로그인 화면에 앱 이름 대신 Supabase 주소가 나옵니다. 로그인 기능에는 영향이 없습니다.

[**Branding**](https://console.cloud.google.com/auth/branding)에 넣을 값입니다.

| 항목 | 값 |
| --- | --- |
| App name | `Mini Calendar` (소개 페이지의 이름과 같아야 함) |
| App logo | [`docs/google-logo.png`](google-logo.png) (120×120) |
| Application home page | `https://kimtona.github.io/calendar/about.html` |
| Application privacy policy link | `https://kimtona.github.io/calendar/privacy.html` |
| Application terms of service link | `https://kimtona.github.io/calendar/terms.html` |
| Authorized domains | `kimtona.github.io` (`github.io`가 아님) |

캘린더 주소를 홈페이지로 넣지 마세요. [홈페이지는 앱을 설명하고 개인정보처리방침으로 연결되어야 합니다](https://support.google.com/cloud/answer/13807376).

1. [Search Console](https://search.google.com/search-console)에서 Google Cloud 프로젝트 소유자와 **같은 계정**으로 `https://kimtona.github.io/`와 `https://kimtona.github.io/calendar/`를 **URL prefix** 속성으로 추가하고 HTML 파일로 인증합니다. 파일은 각각 `Kimtona.github.io` 저장소의 루트와 이 저장소의 `public/`에 넣고 지우지 않습니다.
2. **Audience → Publish app**으로 In production으로 바꿉니다. 인증은 이 상태에서만 받을 수 있습니다.
3. **Branding → Verify Branding**을 누르고, 통과하면 7일 안에 **Publish branding**을 누릅니다.

**`github.io` 주소로는 통과하지 못할 수 있습니다.** Google은 도메인을 [DNS로 인증하라고](https://support.google.com/cloud/answer/13804266) 하는데 `github.io`의 DNS는 바꿀 수 없습니다. 2026년 10월과 12월에 같은 구성이 막혔다는 글([1](https://discuss.google.dev/t/google-oauth-domain-not-found-for-verified-github-pages-domain/404025), [2](https://discuss.google.dev/t/oauth-verification-stuck-homepage-website-is-not-registered-to-you-despite-search-console-verification-github-io-no-trust-safety-email-received/422342))이 있습니다. 확실한 방법은 직접 소유한 도메인에 이 세 페이지를 두는 것입니다.

## 다른 사람이 용량을 쓰지 못하게 하는 방법

| 단계 | 막는 것 |
| --- | --- |
| 앱 | 로그인하지 않은 사람의 데이터는 전송하지 않음 |
| 가입 전 검사 (`check_new_user`) | 허용 목록에 없는 계정, 유효한 공유 링크가 없는 익명 계정 생성 |
| CAPTCHA (Turnstile) | 프로그램으로 익명 계정을 대량 생성 |
| DB 함수 | 매 요청마다 확인. 허용된 Google 계정만 캘린더와 링크를 만들 수 있음 |
| 한도 | 편집 링크로 들어온 사람도 캘린더당 일정 5,000개, 글자 100만 자, 링크당 200명까지 |

편집 링크를 받은 사람은 위 한도 안에서 그 캘린더에 일정을 쓸 수 있습니다. 문제가 생기면 링크를 끄면 됩니다.
허용한 계정을 빼려면 `delete from private.cloud_users where email = '...'`을 실행하세요. 바로 적용됩니다.

## 권한 구조

- 모든 테이블은 직접 읽거나 쓸 수 없습니다. 권한을 확인하는 DB 함수로만 접근합니다.
- 소유자는 Google이 확인한 계정으로 구분합니다. 그래서 별도의 복구 링크가 없습니다. 새 기기에서도 로그인하면 소유자입니다.
- 받는 사람의 권한은 **들어온 링크**에 있습니다. 링크의 권한, 날짜, 메모 설정을 바꾸거나 끄면 그 링크를 쓴 모두에게 바로 적용됩니다.
- 날짜 범위와 메모 설정은 서버가 응답을 만들 때 적용합니다. 범위 밖의 일정은 있다는 사실도 알리지 않습니다. 다만 "캘린더가 바뀌었다"는 신호는 범위 밖의 변경에도 갑니다.
- `Shared`로 만든 Mode는 일정을 복제하지 않고 어떤 일정이 들어 있는지만 `selected_events`에 저장합니다. 본인의 Mode에 있는 일정만 넣을 수 있고, 링크는 보기 전용입니다.
- 일정 하나를 여러 Mode에 넣을 때도 같은 표를 씁니다. 일정은 처음 넣은 Mode에 한 번만 저장되고, 나머지 Mode는 가리키기만 합니다. 처음 넣은 Mode에서 빼면 일정은 다음 Mode로 옮겨집니다.
- 이런 일정은 링크마다 다른 id와 HEX 색으로 나가서, 다른 Mode에도 있다는 것을 알 수 없습니다. 편집 링크로 고치면 원본이 바뀌고, 삭제하면 그 Mode에서만 빠집니다. 1시간 안에는 링크로 되돌릴 수 있습니다.
- 일정이 다른 Mode로 옮겨지면 id가 새로 생기고, 원래 자리에는 어디로 갔는지(`moved_to`, `moved_id`)가 남습니다. 다른 기기는 이것을 보고 아직 보내지 않은 수정을 새 자리로 옮깁니다. 이 정보는 주인에게만 보내고, 삭제한 일정과 함께 30일 뒤 지워집니다.
- Mode 삭제는 `delete_calendar`가 처리합니다. 다른 Mode에도 있는 일정은 삭제하기 전에 서버가 그 Mode로 옮기므로, 앱이 그 사실을 몰랐더라도 사라지지 않습니다.
- `Shared` 링크로는 선택한 일정만 나갑니다. 원래 Mode의 이름, id, 팔레트, 표시 순서 값은 보내지 않고, 일정 id도 새로 만든 값으로 바꿉니다. 색은 HEX로 바꾸는데, `src/colors.ts`의 프리셋을 고치면 DB 함수 `private.hex`도 새 SQL 파일로 고쳐야 합니다.
- 링크는 256비트 난수입니다. 소유자의 다른 기기에서도 복사할 수 있도록 서버에 보관합니다.
- 실시간 신호에는 버전 번호만 들어 있고, 내용은 매번 권한 검사를 거쳐 받아 갑니다.

- Turnstile은 캘린더 페이지가 아니라 별도의 [`captcha.html`](../public/captcha.html)에서 실행합니다. Turnstile 스크립트는 자신이 있는 페이지의 주소를 Cloudflare로 보내는데, 캘린더 주소에는 공유 링크의 토큰이 들어 있을 수 있기 때문입니다.

## 로컬에서 개발하고 테스트하기

Docker가 필요합니다.

```sh
npx supabase start    # 로컬 서버. 주소와 키가 출력됩니다
CALENDAR_SERVER_URL=http://127.0.0.1:54321 CALENDAR_SERVER_KEY=sb_publishable_... npm run dev
SUPABASE_KEY=sb_publishable_... SUPABASE_SECRET=sb_secret_... npm run test:server    # 권한 우회 시도 테스트
```

CAPTCHA까지 확인하려면 `CALENDAR_SITE_KEY`에 [Cloudflare 테스트 키](https://developers.cloudflare.com/turnstile/troubleshooting/testing/)를 넣습니다. 위의 두 Supabase 키는 로컬 서버의 것입니다. 실제 프로젝트에는 이 테스트를 실행하지 마세요.

## 무료 플랜에서 알아 둘 점

- 일주일 동안 사용이 적으면 [프로젝트가 정지될 수 있습니다](https://supabase.com/docs/guides/platform/free-project-pausing). 미리 메일이 오고, 1년 안에 대시보드에서 복구할 수 있습니다. 정지 중에도 각자의 기기에 있는 사본은 보이고 수정도 할 수 있습니다.
- 자동 백업이 없습니다. 중요한 캘린더는 가끔 Export JSON으로 저장해 두세요.
