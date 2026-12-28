# 나만의 Mini Calendar 직접 운영하기

[English](SELF_HOSTING.md)

Mini Calendar 전체를 자신의 무료 계정으로 운영하는 방법입니다. 캘린더, 기기 간 동기화, Google 로그인, 공유 링크를 모두 쓸 수 있습니다. 이렇게 만든 캘린더는 원본 사이트의 자원을 전혀 쓰지 않고, 원본 개발자는 내 데이터를 볼 수 없습니다.

모든 작업은 브라우저에서 합니다. 프로그램을 설치하거나 코드를 작성할 필요가 없습니다.

> [!CAUTION]
> **1. 갓 만든 Fork는 원본 개발자의 서버를 가리킵니다.** `server.json`에 원본의 주소가 들어 있습니다. 배포를 켜기 **전에** 먼저 비우세요([2단계](#2-원본-서버와-연결-끊기)).
>
> **2. 비밀 값은 절대 저장소에 넣지 마세요.** Fork는 누구나 볼 수 있고, 파일의 예전 내용도 모두 공개됩니다. 저장소에 넣어도 되는 값은 `server.json`의 세 개뿐입니다. [공개해도 되는 값과 비밀 값](#공개해도-되는-값과-비밀-값)을 확인하세요.

**목차**

- [시작하기 전에](#시작하기-전에)
- 1부, 캘린더: [1. Fork](#1-저장소-fork하기) · [2. 연결 끊기](#2-원본-서버와-연결-끊기) · [3. 배포](#3-캘린더-배포하기)
- 2부, 동기화와 공유: [4. Supabase](#4-supabase-프로젝트-만들기) · [5. 데이터베이스](#5-데이터베이스-준비하기) · [6. Google](#6-google-로그인-준비하기) · [7. 로그인 설정](#7-supabase에서-로그인-설정하기) · [8. Turnstile](#8-turnstile-위젯-만들기) · [9. 연결](#9-앱을-내-서버에-연결하기) · [10. 운영자 정보](#10-운영자-정보-바꾸기) · [11. 확인](#11-모두-작동하는지-확인하기) · [12. CAPTCHA](#12-captcha-켜기)
- 그 뒤: [접근 권한](#접근-권한) · [업데이트](#원본의-업데이트-받기) · [무료 플랜의 한도](#무료-플랜의-한도) · [비밀 값이 유출되었을 때](#비밀-값이-유출되었을-때) · [문제 해결](#문제-해결)

## 시작하기 전에

무료 계정 네 개가 필요합니다.

| 계정 | 하는 일 |
| --- | --- |
| [GitHub](https://github.com/signup) | 코드 보관, 웹페이지 제공 |
| [Supabase](https://supabase.com/dashboard) | 데이터베이스, 로그인, 실시간 반영 |
| [Google Cloud](https://console.cloud.google.com/) | Google 로그인 |
| [Cloudflare](https://dash.cloudflare.com/sign-up) | 공유 링크를 봇으로부터 보호하는 Turnstile |

유료 플랜이 필요한 단계는 없습니다. 결제 수단을 입력하라고 나오면 유료 플랜이나 체험판을 고른 것이니 뒤로 돌아가세요.

기기 하나에서만 쓸 캘린더라면 GitHub 계정만으로 1~3단계까지 하면 됩니다.

### 이 문서에 쓰인 이름

아래 이름이 나오면 자신의 것으로 바꿔 쓰세요.

| 이 문서에서 | 바꿀 내용 |
| --- | --- |
| `YOUR-ID` | 내 GitHub 사용자 이름, 소문자로 |
| `calendar` | Fork할 때 이름을 바꿨다면 그 저장소 이름. 대소문자를 구분합니다 |
| `PROJECT-ID` | 내 Supabase 프로젝트의 ID. `https://PROJECT-ID.supabase.co`에 있는 영문 20자 |

내 캘린더의 주소는 `https://YOUR-ID.github.io/calendar/`가 됩니다.

### 공개해도 되는 값과 비밀 값

| 값 | 형태 | 넣는 곳 |
| --- | --- | --- |
| Supabase 프로젝트 주소 | `https://PROJECT-ID.supabase.co` | `server.json` (공개) |
| Supabase **Publishable key** | `sb_publishable_…` | `server.json` (공개) |
| Turnstile **Site key** | `0x4…`, 24자 | `server.json` (공개) |
| Google **Client ID** | `….apps.googleusercontent.com` | Supabase에만 (비밀은 아니지만 앱에는 필요 없음) |
| Supabase **Secret key** | `sb_secret_…` | 🔒 아무 데도 넣지 않음. 앱이 쓰지 않습니다 |
| Supabase `service_role` 키 | `eyJ…` | 🔒 아무 데도 넣지 않음. 앱이 쓰지 않습니다 |
| Supabase 데이터베이스 비밀번호 | | 🔒 비밀번호 관리자 |
| Google **Client secret** | `GOCSPX-…` | 🔒 Supabase에만 |
| Turnstile **Secret key** | `0x4…`, Site key보다 긺 | 🔒 Supabase에만 |

🔒 표시가 있는 값은 저장소, Issue, 채팅, 스크린샷 어디에도 올리지 마세요. 사용을 허용한 사람의 이메일 주소와 내보낸 캘린더 파일(`calendar-….json`)도 저장소에 넣지 않습니다.

`server.json`에 다른 종류의 키를 넣으면 빌드가 멈춥니다. **하지만 그것으로 키가 보호되지는 않습니다.** 커밋한 순간부터 누구나 볼 수 있습니다. 그런 경우에는 [비밀 값이 유출되었을 때](#비밀-값이-유출되었을-때)를 따르세요.

---

# 1부. 캘린더

## 1. 저장소 Fork하기

1. 선택 사항이지만 권장합니다. GitHub의 [이메일 설정](https://github.com/settings/emails)에서 **Keep my email addresses private**를 켜세요. 켜지 않으면 파일을 고칠 때 내 이메일 주소가 공개될 수 있습니다.
2. [github.com/Kimtona/calendar](https://github.com/Kimtona/calendar)를 열고 오른쪽 위의 **Fork**를 누릅니다.
3. 이름은 `calendar` 그대로 두고 **Create fork**를 누릅니다.

이제 `github.com/YOUR-ID/calendar`가 생겼습니다. **여기부터는 모두 원본이 아닌 내 Fork에서 하세요.**

## 2. 원본 서버와 연결 끊기

1. 내 Fork에서 `server.json`을 열고 연필 아이콘을 누릅니다.
2. 내용을 모두 지우고 아래로 바꿉니다.

   ```json
   {
     "url": "",
     "publishableKey": "",
     "turnstileSiteKey": ""
   }
   ```

3. **Commit changes**를 누릅니다.

값이 비어 있으면 앱은 서버 없이 작동합니다. 로그인, 동기화, 공유가 없고 어디에도 접속하지 않습니다. 일정은 브라우저에만 저장됩니다.

## 3. 캘린더 배포하기

1. **Settings → Pages → Build and deployment → Source**에서 **GitHub Actions**를 고릅니다.
2. **Actions** 탭을 엽니다. [새 Fork에서는 워크플로가 꺼져 있으므로](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflows-in-forked-repositories) 화면의 안내에 따라 켭니다.
3. 왼쪽에서 **Deploy**를 고르고 **Run workflow → Run workflow**를 누릅니다.
4. 초록색 체크 표시가 나오면 `https://YOUR-ID.github.io/calendar/`를 엽니다.

이제부터는 `main`에 커밋할 때마다 자동으로 배포됩니다.

**연결이 끊겼는지 확인하세요.** 오른쪽 아래의 팔레트 메뉴를 엽니다. **Import JSON**과 **Export JSON**은 있고 **Cloud sync**는 없어야 합니다. **Cloud sync**가 보이면 아직 원본 서버를 쓰고 있는 것이니 2단계를 다시 하세요.

---

# 2부. 동기화와 공유

## 4. Supabase 프로젝트 만들기

1. [Supabase 대시보드](https://supabase.com/dashboard)를 엽니다. 조직(Organization)이 없다면 **Free** 플랜으로 만듭니다.
2. **New project**를 누르고 입력합니다.
   - **Name**: 원하는 이름
   - **Database password**: 자동으로 만들어 비밀번호 관리자에 저장합니다. 앱에는 필요 없습니다.
   - **Region**: 가까운 지역. 한국이라면 `Northeast Asia (Seoul)`
   - **Enable Data API**는 앱에 필요하므로 켜진 채로 둡니다. 나머지는 그대로 두어도 됩니다.
3. 프로젝트가 준비되면 위쪽의 **Connect**를 눌러 프로젝트 주소를 확인합니다. `.supabase.co` 앞부분이 내 `PROJECT-ID`입니다.

## 5. 데이터베이스 준비하기

데이터베이스에 필요한 내용은 SQL 파일 세 개에 있습니다. 아래 순서대로 한 번씩만 실행합니다.

1. 내 Fork에서 [`supabase/migrations`](../supabase/migrations)를 열고 첫 번째 파일 `20261227000000_sync_and_sharing.sql`로 들어갑니다. 복사 아이콘(**Copy raw file**)으로 전체를 복사합니다.
2. Supabase 프로젝트의 [**SQL Editor**](https://supabase.com/dashboard/project/_/sql/new)에 붙여넣고 **Run**을 누릅니다. 데이터 삭제에 관한 경고가 나오면 계속해도 됩니다. 스크립트에 정리 규칙이 들어 있어서 나오는 것이고, 데이터베이스는 아직 비어 있습니다.

   결과로 `schedule` 아래에 숫자 하나가 나오면 성공입니다. 이 파일은 다시 실행하지 마세요. 두 번째 실행은 `relation "cloud_users" already exists`라는 오류로 멈추고 아무것도 바꾸지 않습니다.

3. 두 번째 파일 `20261228000000_selections.sql`과 세 번째 파일 `20261228120000_several_modes.sql`도 각각 새 쿼리에서 같은 방법으로 실행합니다. 둘 다 **Success. No rows returned**가 나오면 성공입니다.
4. 새 쿼리를 열고 아래 확인용 SQL을 실행합니다. 모든 줄이 `true`여야 합니다.

   ```sql
   select 'Tables are locked' as "check",
          count(*) = 7 and bool_and(relrowsecurity) and not bool_or(
            has_table_privilege('anon', oid, 'select, insert, update, delete') or
            has_table_privilege('authenticated', oid, 'select, insert, update, delete')) as ok
   from pg_class
   where oid in ('private.cloud_users'::regclass, 'public.calendars'::regclass, 'public.events'::regclass,
                 'public.share_links'::regclass, 'public.members'::regclass, 'public.applied_ops'::regclass,
                 'public.selected_events'::regclass)
   union all
   select 'Sign-up check is installed',
          has_function_privilege('supabase_auth_admin', 'public.check_new_user(jsonb)', 'execute')
   union all
   select 'Clean-up runs every day',
          exists (select 1 from cron.job where jobname = 'clean-up-calendars' and active)
   union all
   select 'All files were run',
          to_regprocedure('private.picked_events(public.share_links)') is not null;
   ```

5. 내 Google 계정을 허용합니다. 주소는 소문자로 쓰고, 여기에서만 실행하세요. 저장소에는 넣지 않습니다.

   ```sql
   insert into private.cloud_users (email) values ('you@gmail.com');
   ```

   이 목록에 있는 계정만 로그인하고 캘린더를 저장할 수 있습니다. 허용할 사람마다 한 줄씩 추가하세요. 모두 내 무료 용량을 함께 씁니다.

## 6. Google 로그인 준비하기

[Google Cloud 콘솔](https://console.cloud.google.com/auth/overview)에서 새 프로젝트를 만들고 **Google Auth Platform**을 엽니다.

1. **Get started**
   - **App name**: 자신만의 이름. 예: `My Calendar`
   - **User support email**: 로그인하는 사람에게 보이는 주소입니다
   - **Audience**: **External**
   - **Contact information**: 내 이메일 주소
2. **Data Access → Add or remove scopes**: `openid`, `…/auth/userinfo.email`, `…/auth/userinfo.profile`을 고르고 저장합니다. 다른 권한은 필요 없습니다. Google 캘린더 권한도 필요 없습니다.
3. **Clients → Create client → Web application**
   - **Authorized JavaScript origins**: `https://YOUR-ID.github.io` (`/calendar/` 없이)
   - **Authorized redirect URIs**: `https://PROJECT-ID.supabase.co/auth/v1/callback`
4. **Client ID**와 **Client secret**을 복사합니다. Client secret은 [지금만 볼 수 있으므로](https://support.google.com/cloud/answer/15549257) 바로 7단계로 가거나 비밀번호 관리자에 저장하세요.

앱 상태는 **Testing**으로 두어도 됩니다. 이메일과 프로필만 요청하는 앱에서는 테스트 사용자 목록이 [로그인할 수 있는 사람을 제한하지 않습니다](https://support.google.com/cloud/answer/15549945). 사람을 제한하는 일은 5단계의 허용 목록과 7단계의 Hook이 합니다.

Google 로그인 화면에는 앱 이름 대신 `PROJECT-ID.supabase.co`가 나옵니다. Google의 인증을 받지 않은 앱에서는 정상이며 로그인에는 영향이 없습니다.

## 7. Supabase에서 로그인 설정하기

마지막 항목을 빼고 모두 **Authentication** 메뉴에 있습니다.

1. [**Sign In / Providers**](https://supabase.com/dashboard/project/_/auth/providers)

   | 설정 | 값 |
   | --- | --- |
   | **Allow new users to sign up** | 켜기. 누구를 들일지는 3번의 Hook이 정합니다 |
   | **Allow anonymous sign-ins** | 켜기. 공유 링크를 여는 사람에게 필요합니다 |
   | **Email** | 끄기 |
   | **Google** | 켜고 6단계의 Client ID와 Client secret 입력 |

   Google 설정에 나오는 **Callback URL**이 6단계에 넣은 redirect URI와 같아야 합니다.

2. [**URL Configuration**](https://supabase.com/dashboard/project/_/auth/url-configuration): **Site URL**과 **Redirect URLs**에 모두 `https://YOUR-ID.github.io/calendar/`를 넣습니다. 끝의 `/`까지 정확히 입력하세요.

3. [**Hooks**](https://supabase.com/dashboard/project/_/auth/hooks): **Before User Created** Hook을 추가합니다. 종류는 Postgres, 스키마는 `public`, 함수는 `check_new_user`로 하고 켭니다.

   > ⚠️ **Hook을 빠뜨리지 마세요.** 허용 목록에 없고 유효한 공유 링크도 없는 사람을 돌려보내는 역할을 합니다. Hook이 없으면 모르는 사람이 캘린더를 저장하지는 못해도 빈 계정으로 프로젝트를 채울 수 있습니다.

4. [**Realtime → Settings**](https://supabase.com/dashboard/project/_/realtime/settings): **Allow public access**를 끕니다.

## 8. Turnstile 위젯 만들기

1. Cloudflare에서 [**Turnstile**](https://dash.cloudflare.com/?to=/:account/turnstile)을 열고 **Add widget**을 누릅니다.
2. 이름은 자유입니다. **Hostname**은 `YOUR-ID.github.io`로, `https://`와 `/calendar/` 없이 넣습니다. **Widget mode**는 **Managed**입니다. 지역을 물으면 **Rest of World**를 고릅니다.
3. **Create**를 누르면 키 두 개가 나옵니다. **Site key**는 다음 단계에서 `server.json`에 넣습니다. **Secret key**는 12단계에서 Supabase에만 넣습니다. 둘 다 나중에 위젯 설정에서 다시 볼 수 있습니다.

## 9. 앱을 내 서버에 연결하기

1. Supabase의 [**Settings → API Keys**](https://supabase.com/dashboard/project/_/settings/api-keys/)에서 **Publishable key**를 복사합니다. **Secret key**를 복사하면 안 됩니다.
2. 내 Fork에서 `server.json`을 다시 열어 세 값을 넣습니다.

   ```json
   {
     "url": "https://PROJECT-ID.supabase.co",
     "publishableKey": "sb_publishable_...",
     "turnstileSiteKey": "0x4..."
   }
   ```

   예시 값 세 개를 모두 바꾸고, 주소 끝에는 `/`를 붙이지 않습니다. 저장하기 전에 키를 한 번 더 확인하세요. 반드시 `sb_publishable_`로 시작해야 합니다.

3. **Commit changes**를 누르고 **Actions** 탭에서 초록색 체크 표시를 기다립니다.
4. 캘린더를 열고 새로고침합니다. 이전 화면이 최대 10분 동안 캐시에 남아 있을 수 있습니다.

## 10. 운영자 정보 바꾸기

서버를 연결하면 팔레트 메뉴에 **About**과 **Privacy** 링크가 생깁니다. 이 페이지들에는 아직 원본 개발자가 운영자로 적혀 있습니다. **이 캘린더의 운영자는 나이므로 다른 사람이 쓰기 전에 바꾸세요.**

| 파일 | 바꿀 내용 |
| --- | --- |
| `public/privacy.html` | 운영자(`Kimtona`와 링크), 시행일, **Contact**(연락처)의 링크. 영문과 한글 부분 모두 |
| `public/terms.html` | 운영자와 시행일. 영문과 한글 부분 모두 |
| `public/about.html` | 꼭 바꿀 내용은 없습니다. **Source code** 옆에 내 저장소 링크를 추가해도 됩니다 |

연필 아이콘으로 열고 `Kimtona`를 검색하면 됩니다. 바꾼 뒤에는 두 글을 한 번 읽어 보세요. 수정하지 않은 앱의 동작을 설명한 글이므로, 앱이 데이터를 다루는 방식을 바꾸면 글도 고쳐야 합니다.

- 연락처로 GitHub Issues를 쓰려면 **Settings → General → Features → Issues**를 먼저 켜세요. 새 Fork에서는 꺼져 있습니다.
- 앱 이름을 다르게 정했다면 세 파일의 `Mini Calendar`도 바꿉니다.
- `LICENSE` 파일은 그대로 두세요. MIT 라이선스는 원래의 저작권 표시를 유지하도록 요구합니다.
- 선택 사항: `src/server.ts`의 `const HOME = 'https://kimtona.github.io/calendar/'`를 내 주소로 바꿀 수 있습니다. 페이지를 파일로 저장해서 열고 거기서 공유 링크를 복사할 때만 쓰입니다. 웹에서는 항상 그 페이지의 주소를 씁니다.

## 11. 모두 작동하는지 확인하기

**내 서버만 쓰는지**

- [ ] 캘린더를 열고 페이지 소스를 봅니다(Windows: `Ctrl+U`, Mac Chrome: `⌥⌘U`). 원본 프로젝트의 ID인 `xjxycxyxtramxrdulwxe`를 검색하면 **결과가 없어야** 합니다. 이어서 내 `PROJECT-ID`를 검색하면 나와야 합니다.
- [ ] `https://PROJECT-ID.supabase.co/auth/v1/settings?apikey=YOUR-PUBLISHABLE-KEY`를 엽니다. `"google":true`, `"anonymous_users":true`, `"email":false`, `"disable_signup":false`가 있어야 합니다.

**로그인과 동기화**

- [ ] 팔레트 메뉴 → **Cloud sync** → **Continue with Google**. 내 주소로 돌아오고, 오른쪽 아래에 생긴 구름 아이콘을 누르면 나오는 **Cloud sync** 창에 **Everything is up to date**가 표시됩니다.
- [ ] Supabase의 **Authentication → Users**에 내 계정이 있습니다.
- [ ] 다른 기기에서도 로그인합니다. 한쪽에서 추가한 일정이 다른 쪽에 나타납니다.
- [ ] 허용 목록에 없는 Google 계정이 있다면 시크릿 창에서 로그인해 봅니다. **This Google account can’t use cloud sync here**가 나오고, **Authentication → Users**에 그 계정이 **없어야** 합니다. 있다면 7단계의 Hook이 꺼져 있는 것입니다.

**공유**

- [ ] 위쪽에서 Mode 하나를 고르고(**All** 제외) 오른쪽 위의 공유 아이콘 → **+ New link**를 누릅니다. **Permission**은 **Can view**, **Date range**는 **Custom date range**로 정하고 **Create link** → **Copy**를 누릅니다.
- [ ] 시크릿 창에서 링크를 엽니다. 그 기간의 일정만 보이고 수정할 수 없어야 합니다.
- [ ] 원래 창에서 그 기간의 일정을 고칩니다. 시크릿 창에도 반영됩니다.
- [ ] **Can edit** 링크도 만들어, 그 링크로 고친 내용이 내 캘린더에 반영되는지 확인합니다.
- [ ] 링크를 **Turn off**로 끕니다. 열려 있던 시크릿 창에는 그 Mode가 **is no longer shared with you**라고 나옵니다. 링크를 다시 열면 **This link doesn’t work any more**가 나옵니다.

## 12. CAPTCHA 켜기

9단계의 배포가 **끝난 뒤에** 켜세요. 앱이 Site key를 알기 전에 켜면 처음 온 사람이 공유 링크를 열 수 없습니다.

1. Supabase에서 [**Authentication → Bot and Abuse Protection**](https://supabase.com/dashboard/project/_/auth/protection)을 엽니다.
2. **Enable CAPTCHA protection**을 켜고 **Turnstile**을 고른 뒤 8단계의 **Secret key**를 넣습니다.
3. 공유 링크를 새로 만들어 **새** 시크릿 창에서 엽니다. 전과 똑같이 열려야 합니다. 대부분 화면에 아무것도 나타나지 않습니다.

이 확인은 브라우저가 공유 링크를 처음 열 때만 실행됩니다. 문제가 생기면 같은 곳에서 끄세요. 앱은 켜져 있을 때와 꺼져 있을 때 모두 작동합니다.

**여기까지 하면 끝입니다.** 다른 주소에서 쓰던 일정을 가져오려면 그곳에서 **Export JSON**, 여기에서 **Import JSON**을 하세요. 브라우저는 주소마다 데이터를 따로 저장하므로 저절로 옮겨지지 않습니다.

---

# 그 뒤

## 접근 권한

5단계의 SQL 파일들이 모두 설정합니다. 직접 설정할 것은 없습니다.

| 누가 | 할 수 있는 일 |
| --- | --- |
| 로그인하지 않은 사람 | 브라우저 안에서 캘린더 사용. 서버에는 아무것도 저장하지 않음 |
| 허용 목록의 Google 계정 | 자신의 캘린더 저장, 링크 만들기와 끄기 |
| 공유 링크를 가진 사람 | 그 링크가 허용한 범위만 보기 또는 편집 |
| 그 밖의 사람 | 계정도 만들 수 없음 |
| Supabase 대시보드를 쓰는 나 | **프로젝트에 저장된 모든 내용을 볼 수 있음.** 허용한 사람들에게 알려 주세요 |

- 모든 테이블에 **Row Level Security(RLS)** 가 켜져 있고 정책은 하나도 없습니다. 의도한 구조입니다. 테이블을 직접 읽거나 고칠 수 없고, 앱은 매번 권한을 확인하는 함수만 호출할 수 있습니다.
- 유일한 정책은 `realtime.messages`에 있습니다. 캘린더가 바뀌었다는 신호를 누가 들을 수 있는지 정합니다. 신호에는 일정 내용이 없습니다.
- 날짜 범위, 숨긴 메모, 보기 전용 권한은 화면만이 아니라 데이터베이스가 지킵니다.

> [!WARNING]
> Supabase의 **Security Advisor**는 이 구조에 대해 `rls_enabled_no_policy`와 `authenticated_security_definer_function_executable`을 표시합니다. 둘 다 정상입니다. 이를 없애려고 정책을 추가하거나, 테이블 권한을 주거나, RLS를 끄지 마세요. `private` 스키마를 Exposed schemas에 추가해서도 안 됩니다. 어느 것이든 캘린더가 노출될 수 있습니다.

허용한 사람을 빼려면 아래를 실행합니다. 바로 적용되고, 그 사람의 기기에 있는 내용은 그대로 남습니다.

```sql
delete from private.cloud_users where email = 'someone@gmail.com';
```

허용된 사람을 보려면 `select * from private.cloud_users;`를 실행하세요.

## 원본의 업데이트 받기

내 Fork는 직접 업데이트하기 전까지 바뀌지 않습니다.

1. 캘린더에서 **Export JSON**으로 사본을 저장합니다.
2. [원본의 migrations 폴더](https://github.com/Kimtona/calendar/tree/main/supabase/migrations)를 봅니다. 아직 실행하지 않은 파일이 있으면 SQL Editor에서 오래된 것부터 한 번씩만 실행합니다. 이미 실행한 파일은 다시 실행하지 마세요. 실수로 `20261228000000_selections.sql`을 다시 실행했다면 `20261228120000_several_modes.sql`을 한 번 더 실행하세요. 데이터를 바꾸지 않고 함수를 현재 내용으로 되돌립니다. 버전마다 달라진 점은 [변경 기록](../CHANGELOG.md)에 있습니다.
3. 내 Fork에서 **Sync fork → Update branch**를 누릅니다.

   > ⛔ **Discard commits는 절대 누르지 마세요.** 내가 바꾼 내용이 사라지고 `server.json`에 원본 서버가 다시 들어갑니다.

4. 충돌(conflict)이 있다고 나오면 **Open pull request**를 누르고 거기서 해결합니다. `server.json`은 **항상 내 값 세 개를 남기세요.** `public/privacy.html`과 `public/terms.html`은 내 정보를 남깁니다.
5. 내 Fork의 `server.json`을 열어 내 값이 들어 있는지 확인합니다.
6. **Actions** 탭에서 초록색 체크 표시를 기다립니다. 실행이 시작되지 않았다면 **Deploy → Run workflow**를 누르세요. 그런 다음 [11단계](#11-모두-작동하는지-확인하기)의 첫 번째 확인을 다시 합니다.

**Discard commits를 눌러 버렸다면** `server.json`에 내 값 세 개를 다시 넣고 커밋하세요. 캘린더는 내 Supabase 프로젝트에 그대로 있습니다. 10단계도 다시 해야 합니다.

## 무료 플랜의 한도

2026년 12월에 확인한 내용입니다. 최신 수치는 링크에서 확인하세요.

| 서비스 | 한도 | 의미 |
| --- | --- | --- |
| Supabase | [일주일 정도 사용이 적으면 정지](https://supabase.com/docs/guides/platform/free-project-pausing) | 먼저 메일이 옵니다. 1년 안에 대시보드에서 **Resume project**로 되살릴 수 있습니다. 그동안 기기에 있는 캘린더는 계속 쓸 수 있지만 동기화와 링크는 멈춥니다 |
| Supabase | [활성 프로젝트 2개, 데이터베이스 500MB, 전송량 5GB, 월 사용자 50,000명](https://supabase.com/pricing) | 몇 명이 쓰기에는 넉넉합니다 |
| Supabase | [동시 실시간 연결 200개](https://supabase.com/docs/guides/realtime/limits) | 모든 사람이 열어 둔 캘린더를 합한 수입니다 |
| Supabase | 자동 백업 없음 | 가끔 **Export JSON**으로 저장하세요. 모든 Mode가 들어 있지만 링크는 들어 있지 않습니다 |
| Supabase | [한 네트워크에서 새 방문자 시간당 30명](https://supabase.com/dashboard/project/_/auth/rate-limits) | 한 반이 동시에 링크를 연다면 익명 로그인 한도를 늘리세요 |
| Google | [6개월 동안 쓰지 않은 로그인 클라이언트는 삭제](https://support.google.com/cloud/answer/15549257) | 로그인된 채로 쓰는 것은 사용으로 치지 않습니다. 몇 달에 한 번 시크릿 창에서 로그인하세요. 삭제 30일 전에 메일이 옵니다 |
| Cloudflare | [위젯 20개, 확인 횟수 무제한](https://developers.cloudflare.com/turnstile/plans/) | 위젯은 하나면 충분합니다 |
| GitHub Pages | [월 전송량 100GB, 상업용 서비스 금지](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits) | 무료 계정에서는 저장소를 공개로 두어야 합니다 |

앱 자체의 한도도 있습니다. Mode마다 일정 5,000개와 글자 1,000,000자, 링크 20개까지이고, 링크마다 200명까지입니다. 다른 Mode의 일정도 Mode마다 5,000개까지 함께 넣을 수 있고, **Shared**로 만든 Mode도 같습니다.

무료 플랜을 유지하는 한 한도를 넘어도 요금이 청구되지 않고 서비스가 제한됩니다.

`YOUR-ID.github.io` 아래의 모든 페이지는 브라우저 저장 공간을 함께 씁니다. 같은 GitHub 계정에 이 앱을 하나 더 배포하지 말고, 믿을 수 없는 코드도 배포하지 마세요.

## 비밀 값이 유출되었을 때

파일이나 커밋을 지우는 것으로는 부족합니다. 예전 내용이 계속 남기 때문입니다. **먼저 비밀 값을 교체하세요.** 처음 세 가지는 앱이 쓰지 않으므로 교체해도 아무것도 멈추지 않습니다.

| 유출된 값 | 할 일 |
| --- | --- |
| Supabase **Secret key** | [**Settings → API Keys**](https://supabase.com/dashboard/project/_/settings/api-keys/)에서 삭제합니다. 앱에는 필요 없습니다 |
| Supabase `service_role` 키 | 같은 화면에서 legacy API key를 비활성화합니다 |
| 데이터베이스 비밀번호 | **Database → Settings**에서 재설정합니다 |
| Google **Client secret** | Google Cloud **Clients** → 내 클라이언트 → **Add secret**. 새 값을 Supabase에 넣은 뒤 이전 값을 비활성화하고 삭제합니다 |
| Turnstile **Secret key** | 위젯 → **Settings → Rotate Secret Key**. 새 값을 Supabase에 넣습니다. 이전 값은 [두 시간 동안 유효합니다](https://developers.cloudflare.com/turnstile/troubleshooting/rotate-secret-key/) |
| 공유 링크 | 캘린더에서 **Reset link** 또는 **Turn off** |

## 문제 해결

| 증상 | 원인 |
| --- | --- |
| **Actions** 탭에서 아무 일도 일어나지 않음 | Fork의 워크플로가 아직 꺼져 있습니다. 3단계를 보세요 |
| `configure-pages`에서 실패 | **Settings → Pages → Source**가 **GitHub Actions**가 아닙니다 |
| `server.json must hold the publishable key` | `server.json`에 다른 키가 있습니다. 비밀 키라면 [비밀 값이 유출되었을 때](#비밀-값이-유출되었을-때)를 보세요 |
| `server.json must hold the site key of Turnstile` | Site key가 잘렸거나 Secret key를 넣었습니다 |
| `… in JSON at position …` | `server.json`에 따옴표나 쉼표가 빠졌습니다 |
| 메뉴에 **Cloud sync**가 없음 | `url`이 비어 있거나 브라우저에 이전 화면이 남아 있습니다. 10분 뒤 새로고침하세요 |
| Google에서 `redirect_uri_mismatch` | 6단계의 redirect URI가 Supabase에 나오는 **Callback URL**과 정확히 같지 않습니다 |
| 로그인하면 `kimtona.github.io`로 이동 | 아직 원본 서버를 쓰고 있습니다. **내 값으로** 9단계를 다시 하세요 |
| 로그인하면 `localhost`나 없는 페이지로 이동 | **URL Configuration**의 주소가 잘못되었습니다. 7단계를 보세요 |
| **This Google account can’t use cloud sync here** | 허용 목록에 없는 주소이거나 다른 계정을 골랐습니다. 5단계를 보세요 |
| **Couldn’t confirm that you are human** | Turnstile의 Hostname이 틀렸거나, Supabase에 넣은 Secret key가 다른 위젯의 것이거나, 콘텐츠 차단기가 켜져 있습니다 |
| 방금 만든 링크인데 **This link doesn’t work any more** | 링크가 일부만 복사되었거나, 꺼졌거나, 재발급되었습니다 |
| **Couldn’t reach the server** | Supabase 프로젝트가 정지되었거나 프로젝트 주소가 틀렸습니다 |

원본 코드에 관한 질문은 원본의 [Issues](https://github.com/Kimtona/calendar/issues)에 남겨 주세요. 누구나 볼 수 있으니 키, 이메일 주소, 공유 링크는 적지 마세요. 원본 개발자는 내 Supabase 프로젝트를 보거나 고칠 수 없습니다.
