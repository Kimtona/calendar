# 공유 서버 설정

공유 기능은 [Supabase](https://supabase.com) 프로젝트 하나를 사용합니다. 무료 플랜으로 충분합니다.

## 프로젝트 만들기

1. [supabase.com/dashboard](https://supabase.com/dashboard)에서 **New project**를 만듭니다. 지역은 `Northeast Asia (Seoul)`을 권장합니다. 데이터베이스 비밀번호는 만들어서 본인만 보관하세요. 앱에는 필요 없습니다.
2. **SQL Editor**에 [`supabase/migrations`](../supabase/migrations)의 SQL 파일 내용을 붙여넣고 실행합니다.
3. **Authentication → Sign In / Providers**에서 **Allow anonymous sign-ins**를 켭니다. Email 로그인은 쓰지 않으니 꺼도 됩니다.
4. **Authentication → Rate Limits**에서 익명 로그인 한도를 늘립니다. 기본값은 IP당 시간당 30회라서, 학교처럼 여러 명이 같은 네트워크를 쓰면 부족할 수 있습니다.
5. **Realtime → Settings**에서 **Allow public access**를 끕니다.
6. **Settings → API Keys**의 **Publishable key**와 프로젝트 주소를 `server.json`에 넣습니다.

```json
{
  "url": "https://xxxx.supabase.co",
  "publishableKey": "sb_publishable_..."
}
```

이 두 값은 공개되어도 됩니다. `sb_secret_`으로 시작하는 키와 데이터베이스 비밀번호는 저장소 어디에도 넣지 마세요. 다른 종류의 키를 넣으면 빌드가 실패합니다.

## 권한 구조

- 읽기는 RLS(행 단위 접근 규칙)로 제한하고, 테이블 직접 쓰기는 모두 막혀 있습니다. 변경은 권한을 확인하는 DB 함수로만 할 수 있습니다.
- 권한은 사람이 아니라 **들어온 링크**에 있습니다. 그래서 링크를 바꾸거나 끄면 그 링크를 쓴 모두에게 바로 적용됩니다.
- 링크는 256비트 난수이고, 서버에는 SHA-256 해시와 복구 링크로 암호화한 사본만 저장됩니다.
- 실시간 신호에는 버전 번호만 들어 있고, 내용은 매번 권한 검사를 거쳐 받아 갑니다.
- 삭제된 일정은 30일 뒤에 지워집니다.

## 로컬에서 개발하고 테스트하기

Docker가 필요합니다.

```sh
npx supabase start    # 로컬 서버. 주소와 키가 출력됩니다
CALENDAR_SERVER_URL=http://127.0.0.1:54321 CALENDAR_SERVER_KEY=sb_publishable_... npm run dev
SUPABASE_KEY=sb_publishable_... npm run test:server    # 권한 우회 시도 테스트
```

## 무료 플랜에서 알아 둘 점

- 일주일 동안 사용이 적으면 [프로젝트가 정지될 수 있습니다](https://supabase.com/docs/guides/platform/free-project-pausing). 미리 메일이 오고, 1년 안에 대시보드에서 복구할 수 있습니다. 정지 중에도 각자의 기기에 있는 사본은 보이고 수정도 할 수 있습니다.
- 자동 백업이 없습니다. 중요한 캘린더는 가끔 Export JSON으로 저장해 두세요.
