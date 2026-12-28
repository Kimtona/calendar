# 데이터베이스 마이그레이션

[`migrations`](migrations)의 SQL 파일을 **이름 순서대로, 한 번씩만** 실행합니다. 실행하는 방법은 [직접 운영하기 가이드 5단계](../docs/SELF_HOSTING.ko.md#5-데이터베이스-준비하기)에 있습니다.

*Run the files in the order of their names, each only once. The [English guide](../docs/SELF_HOSTING.md#5-set-up-the-database) shows how. Never run the second file again after the third: it would bring back older functions. If you did, run the third once more.*

| 순서 | 파일 | 추가하는 것 | 성공했을 때의 결과 | 사용하는 앱 |
| --- | --- | --- | --- | --- |
| 1 | `20261227000000_sync_and_sharing.sql` | 허용 목록, 캘린더, 일정, 공유 링크, 가입 전 검사, 실시간 신호, 매일 정리 | `schedule` 아래에 숫자 하나 | `faccfe0`부터 |
| 2 | `20261228000000_selections.sql` | `Shared`: 다른 Mode의 일정을 가리키는 표 `selected_events` | `Success. No rows returned` | `230a1a4`부터 |
| 3 | `20261228120000_several_modes.sql` | 일정 하나를 여러 Mode에 넣기, 옮겨진 일정의 새 위치, 안전한 Mode 삭제 | `Success. No rows returned` | `v0.9.0`부터 |

`v0.9.0`에는 세 파일이 모두 필요합니다. 업데이트할 때는 **SQL을 먼저 실행하고 앱을 배포합니다.** 2번과 3번은 기존 데이터를 바꾸지 않고, 이전 버전의 앱도 SQL을 실행한 뒤에 그대로 작동합니다.

모두 실행했는지는 가이드 5단계의 확인용 SQL로 볼 수 있습니다. 네 줄이 모두 `true`여야 합니다.

## 다시 실행하면

| 파일 | 결과 |
| --- | --- |
| 1 | `relation "cloud_users" already exists` 오류로 멈추고 아무것도 바꾸지 않습니다. |
| 2 | **3번을 실행한 뒤에는 다시 실행하지 마세요.** 데이터는 그대로지만 함수 다섯 개가 이전 내용으로 돌아갑니다. |
| 3 | 데이터를 바꾸지 않고, 이 파일에 있는 함수를 `v0.9.0`의 내용으로 되돌립니다. |

2번을 실수로 다시 실행했다면 바로 3번을 한 번 더 실행하세요. 가이드의 확인용 SQL은 이 상태를 알아내지 못합니다.

## 새 파일을 추가할 때

- 이미 실행한 파일은 고치지 않고 `날짜시각_이름.sql`로 새 파일을 만듭니다.
- 열, 표, 함수는 추가만 합니다. 기존 함수의 이름, 인자, 응답을 유지해야 이전 버전의 앱으로 돌아갈 수 있습니다.
- 삭제나 데이터 변환처럼 되돌릴 수 없는 변경은 앱 변경과 분리하고, 실행하기 전에 백업합니다.
- 로컬 서버에서 두 번 실행해 데이터가 그대로인지 보고, `npm run test:server`로 권한을 확인합니다. 실제 프로젝트에는 이 테스트를 실행하지 않습니다.
- 위의 표와 [변경 기록](../CHANGELOG.md), 두 언어의 가이드에 파일을 추가합니다.
