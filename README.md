<img src="public/icon.svg" width="88" alt="Calendar 아이콘" />

# Calendar

심플하고 감성적인 개인용 월간 캘린더. 서버도, 로그인도, 비용도 없이 브라우저에서 바로 쓸 수 있습니다.

**→ [kimtona.github.io/calendar](https://kimtona.github.io/calendar/)**

![2027년 1월 화면](docs/screenshot.png)

## 주요 기능

- 월 경계 없이 주 단위로 이어지는 수직 스크롤 캘린더
- 여러 날에 걸친 일정을 하나의 연속된 막대로 표시
- 드래그로 일정 생성, 이동, 기간 조정, 순서 변경
- Me, Work, School처럼 원하는 만큼 만드는 독립적인 Mode와 모두 모아 보는 All
- 일정마다 선택 사항으로 메모 추가, 메모 속 URL은 링크로 표시
- 팔레트 3종(Lavender, Muted Vintage, Soft Candy)과 HEX 직접 입력
- 배경색에 어울리는 글자색 자동 설정
- 자동 저장, JSON import/export
- 앱으로 설치 가능, 오프라인 지원

## 사용법

| 하고 싶은 일 | 방법 |
| --- | --- |
| 일정 추가 | 날짜를 클릭하거나 범위를 드래그 |
| 다른 달 보기 | 위아래로 스크롤, 또는 이전 달·다음 달 버튼 |
| 날짜 이동 | 막대를 좌우로 드래그. 시작한 뒤에는 다른 주로도 이동 가능 |
| 표시 순서 변경 | 막대를 위아래로 드래그. 터치 화면에서는 길게 누른 뒤 드래그 |
| 기간 조정 | 막대의 양 끝을 드래그 |
| 수정, 삭제 | 막대를 클릭 |
| 저장, 취소 | 편집창 바깥 클릭은 저장, Esc는 취소 |
| 메모 | 제목 아래 칸에 입력. Enter는 줄바꿈, ⌘/Ctrl+Enter는 저장 |
| Mode 전환, 추가, 수정, 삭제 | 위쪽의 Mode 이름을 클릭. 목록의 `···`에서 이름과 색 변경, 삭제 |
| 일정을 다른 Mode로 이동 | 편집창의 Mode에서 선택 |
| 새 일정의 기본색 | 왼쪽 아래 색상 원 |
| 팔레트, import/export | 오른쪽 아래 팔레트 버튼 |

팔레트 색을 쓴 일정은 팔레트를 바꾸면 함께 바뀌고, HEX를 직접 입력한 일정은 그대로 유지됩니다.

새 일정은 보고 있는 Mode에 등록됩니다. All에서는 마지막으로 선택한 Mode에 등록되며, 그 이름이 오른쪽 아래에 표시됩니다.
팔레트는 Mode마다 따로 정할 수 있고, Mode 이름 옆의 색은 일정 색과 관계가 없습니다.

### 앱으로 설치

- **macOS Safari**: 파일 → Dock에 추가
- **macOS Chrome**: 주소창 오른쪽의 설치 아이콘
- **iPhone, iPad**: Safari 공유 버튼 → 홈 화면에 추가
- **Android**: Chrome 메뉴 → 홈 화면에 추가

## 데이터와 개인정보

일정은 사용 중인 브라우저의 LocalStorage에만 저장되고 어디로도 전송되지 않습니다. 외부 서버 연결은 브라우저 정책(CSP)으로도 막아 두었습니다.
그래서 브라우저, 기기, 주소, 설치한 앱마다 데이터가 따로일 수 있고, 브라우저 데이터를 지우면 일정도 사라집니다.
옮기거나 백업할 때는 **Export JSON**으로 저장한 뒤 새 위치에서 **Import JSON**을 하세요.
Import는 기존 일정을 지우지 않고 합치며, id가 같은 일정만 파일 내용으로 바뀝니다.
Export 파일에는 모든 Mode가 들어 있습니다. Mode가 없던 버전의 파일은 현재 Mode로 가져옵니다.
일정의 표시 순서는 JSON의 `events` 순서로 저장되며, 이전 버전에서 내보낸 파일도 그대로 가져올 수 있습니다.

## 개발

React, TypeScript, Vite로 만들었습니다.

```sh
npm install
npm run dev     # 개발 서버
npm run build   # dist/에 빌드
```

`main`에 push하면 GitHub Actions가 빌드해서 GitHub Pages에 배포합니다.

## 라이선스

[MIT](LICENSE)
