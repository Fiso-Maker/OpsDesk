# OpsDesk

사내 운영 요청을 등록하고 다른 담당자가 승인하거나 반려하는 로컬 포트폴리오입니다. 요청 한 건에 최종 결정 한 건만 남고, 누가 언제 결정했는지 감사 기록으로 추적할 수 있습니다. 모든 계정과 업무 자료는 합성 데이터입니다.

![승인자 계정으로 운영 요청을 처리한 실제 화면](docs/images/requests.png)

**최초 승인 워크플로 검증** · Windows에서 PostgreSQL 17.12와 NestJS HTTP API를 대상으로 Jest 통합 테스트 17개를 실행했습니다. 초안은 16개 통과·1개 실패였고, 감사 로그의 시각을 수정한 뒤 17개가 통과했습니다. 실패 시각, 해당 커밋과 재현 방법은 [AI 코드 검증 기록](docs/ai-verification.md)에 있습니다.

**감사 로그 검색** · 승인자와 감사자는 누가, 언제, 어떤 결정을 내렸는지 검색할 수 있습니다. 합성 로그 360,003건에서 특정 담당자의 일주일치 반려 기록을 조회한 API p95는 인덱스 적용 전 67.211ms, 적용 후 3.578ms였습니다. 같은 로컬 실험에서 필터 없는 최신 목록의 p95는 2.849ms에서 3.585ms로 늘었습니다. [측정 조건과 실행 계획](docs/audit-search-performance.md)

2026.12.08 로컬에서 전체 Jest 테스트 **23/23**이 통과했습니다. 기존 17개에 검색 테스트 5개와 기존 데이터베이스의 업그레이드 테스트 1개를 추가했습니다.

## 실행

프로젝트 루트에서 아래 명령을 실행합니다. Node.js 22.12 이상과 npm이 필요합니다. 처음 설치할 때 npm이 해당 OS용 PostgreSQL 바이너리를 받습니다. Windows PowerShell에서 실행 정책이 `npm.ps1`을 막으면 `npm.cmd`를 사용합니다.

```sh
npm ci
npm run demo
```

[http://127.0.0.1:3000](http://127.0.0.1:3000)에서 역할을 고르고 로그인합니다. 의존성이 이미 설치된 폴더에서는 `npm run demo`만 실행하면 됩니다. 최초 시작 시 데모 계정 4개와 대기 요청 3건을 만들며, 이후에는 `.local/demo`의 데이터를 이어서 사용합니다. 터미널에서 Ctrl+C를 누르거나 같은 프로젝트의 다른 터미널에서 `npm run demo:stop`으로 종료합니다. 다른 앱이 3000번을 쓰면 PowerShell에서 `$env:PORT='3100'`을 설정하고 실행할 수 있습니다.

Docker 환경에서는 다음 명령 하나로 같은 주소에서 앱을 엽니다. Compose는 DB를 내부 네트워크에 두고 브라우저용 포트만 루프백에 공개합니다. `docker compose down`으로 종료하며, 데이터는 Compose 볼륨에 보존합니다. Node 실행과 Compose 실행 중 하나를 선택합니다.

```sh
docker compose up --build
```

## 3분 시연

1. **요청자**로 로그인해 **요청 등록**에서 ‘테스트 통계 조회 권한’을 등록합니다. 같은 화면에서 요청 번호와 대기 상태를 확인합니다.
2. 로그아웃한 뒤 **승인자 A**로 들어가 같은 요청을 선택합니다. 사유를 입력하고 **승인**을 누르면 처리자·결정 시각·사유가 표시됩니다. 반려는 사유가 필요합니다.
3. **감사자**로 바꿔 **감사 로그**를 엽니다. 같은 요청 번호에 등록과 승인이 각각 한 번 기록되었는지 확인합니다. 담당자를 **데모 승인자 A**, 기간을 **오늘(한국 시간)**, 승인 결과를 **승인**으로 선택해 검색하면 방금 내린 승인만 좁혀 볼 수 있습니다.
4. 자기 승인 차단도 확인하려면 승인자 A로 새 요청을 등록합니다. A의 상세 화면에는 다른 승인자가 처리해야 한다는 안내가 나타납니다. 승인자 B로 바꾸면 처리할 수 있습니다.

| 역할 / 데모 ID | 등록 | 요청 목록·상세 | 승인·반려 | 감사 로그 |
| --- | --- | --- | --- | --- |
| 요청자 `requester` | 가능 | 본인 요청 | — | — |
| 승인자 `approver`, `approver2` | 가능 | 전체 | 타인의 대기 요청 | 가능 |
| 감사자 `auditor` | — | 전체 | — | 가능 |

공통 데모 비밀번호는 `OpsDesk-demo1!`입니다. 화면의 역할 선택은 이 계정들로 로그인하는 단축 동작입니다. 서버는 세션으로 사용자와 역할을 다시 조회합니다. 실제 조직에 배포하기 위한 계정 관리·SSO·운영 비밀 관리 범위는 포함하지 않았습니다.

## 승인 한 건을 처리하는 과정

```mermaid
sequenceDiagram
  participant U as React 관리 화면
  participant A as NestJS API
  participant P as PostgreSQL
  U->>A: 세션 쿠키와 승인 요청
  A->>P: 세션·역할 조회
  A->>P: BEGIN
  A->>P: 타인의 PENDING 행만 UPDATE
  alt 1건 변경
    A->>P: 결정 행의 담당자·결과·시각으로 감사 로그 INSERT
    alt 기록 성공
      A->>P: COMMIT
      A-->>U: 200 처리 결과
    else 기록 실패
      A->>P: ROLLBACK
      A-->>U: 500 (상태·감사 기록 원복)
    end
  else 이미 처리된 타인의 요청
    A->>P: ROLLBACK
    A-->>U: 409 (상세 정보 새로 조회)
  end
```

- **승인 경합** · 조건부 `UPDATE … WHERE id = $1 AND status = 'PENDING' AND requester_id <> $3`가 결정권을 갖습니다. 같은 행을 갱신하는 두 번째 트랜잭션은 먼저 처리한 쪽이 커밋되면 조건을 다시 평가합니다. 이미 종결된 요청은 409, 본인 요청은 403을 반환합니다.
- **원자성** · 상태 변경과 감사 로그를 하나의 DB 연결과 트랜잭션에서 처리합니다. 등록 시에도 요청과 등록 로그를 함께 커밋합니다. 요청별 결정 로그에는 부분 유일 인덱스가 있어 중복 기록을 한 번 더 막습니다. Redis 없이 상태를 보유한 PostgreSQL 하나에서 경합과 롤백을 검증할 수 있습니다.
- **서버 인가** · 전역 가드가 인증을 기본으로 요구하며, 역할 검사와 요청 소유자 조건을 서버에서 적용합니다. 세션은 8시간 동안 유효하고 로그아웃하면 DB에서 폐기합니다. 브라우저에는 HttpOnly·SameSite=Strict 쿠키를, DB에는 토큰 해시를 저장합니다. 비밀번호는 계정별 salt와 scrypt로 검증합니다.
- **감사 시각** · 등록 사건과 최종 결정 사건을 기록합니다. 결정 로그는 같은 트랜잭션에서 결정 행의 저장 시각을 직접 읽으므로 두 기록이 일치합니다. 일반 조회·인증 실패까지 기록하는 보안 이벤트 수집기는 범위 밖입니다.
- **페이지네이션** · 요청과 감사 목록을 ID 내림차순으로 읽고, 마지막 ID보다 작은 행을 다음 페이지로 가져옵니다. 새 요청이 목록 앞에 추가돼도 이전 페이지 경계가 밀리지 않습니다. 현재 데이터를 읽는 방식이므로 필터 조건에 맞는 행이 중간에 달라질 수 있으며 전체 내보내기의 시점 고정은 보장하지 않습니다.

## HTTP 인터페이스

JSON 요청과 세션 쿠키를 사용합니다. ID는 10진 문자열이며, 목록의 응답은 `{ items, nextCursor }`입니다. `nextCursor: null`이면 마지막 페이지입니다.

| 메서드와 경로 | 입력 또는 동작 |
| --- | --- |
| `GET /api/health` | DB 연결 확인 |
| `POST /api/auth/login` | `{ username, password }` |
| `GET /api/auth/me` · `POST /api/auth/logout` | 로그인 사용자 조회 · 세션 종료 |
| `POST /api/requests` | `{ title, description }` → 201 |
| `GET /api/requests` | `status`, `cursor`, `limit` 선택 |
| `GET /api/requests/:id` | 상세 조회, 요청자에게 다른 소유자의 요청은 404 |
| `POST /api/requests/:id/decision` | `{ decision: "APPROVED" 또는 "REJECTED", reason }` |
| `GET /api/audit` | `actorId`, `from`, `to`, `result`, `cursor`, `limit` 선택. 기본 20건, 최대 100건 |
| `GET /api/audit/actors` | 승인자·감사자 전용 담당자 선택 목록. 요청을 등록하거나 처리할 수 있는 계정의 ID·표시 이름 |

감사 로그의 담당자는 해당 이벤트를 실행한 사람입니다. `result=APPROVED` 또는 `REJECTED`를 지정하면 해당 결정만 조회합니다. 결과를 생략하면 등록 이벤트도 조회합니다. 시작일과 종료일은 각각 생략할 수 있으며, `YYYY-MM-DD` 한국 시간(UTC+09:00) 기준으로 양쪽 날짜를 모두 포함합니다. 예를 들어 `GET /api/audit?result=REJECTED&from=2026-12-01&to=2026-12-08`은 12월 1일부터 8일까지의 반려 기록을 조회합니다. 다음 페이지를 호출할 때는 같은 검색 조건에 응답의 `nextCursor`를 추가합니다.

## 검증 및 코드 위치

```sh
npm run build
npm run test:local
```

`test:local`은 실행마다 빈 PostgreSQL 클러스터와 `opsdesk_test` DB를 만들고 종료 후 정리합니다. 롤백 테스트가 감사 로그 INSERT를 일부러 실패시키므로 서버 로그에 `Synthetic audit insertion failure`가 한 번 보이는 것이 정상입니다. 이때 반환된 500과 DB에 남은 상태를 함께 검사합니다.

| 확인할 내용 | 파일 |
| --- | --- |
| 권한과 세션 | [auth.ts](api/src/auth.ts) |
| 결정 조건, 감사 기록, 페이지 조회 | [requests.ts](api/src/requests.ts) |
| 감사 로그 검색 쿼리·한국 날짜 경계·담당자 목록 | [audit.ts](api/src/audit.ts) |
| 스키마·제약조건·트랜잭션·데모 데이터 | [database.ts](api/src/database.ts) |
| 경합·롤백·인가를 검증하는 HTTP 통합 테스트 | [workflow.test.js](test/workflow.test.js) |
| 감사 검색 권한·날짜 경계·필터 조합·페이지네이션 | [audit-search.test.js](test/audit-search.test.js) |
| 이전 버전의 요청·결정·감사 이력 보존과 재시작 | [audit-migration.test.js](test/audit-migration.test.js) |
| localhost 실행기 · CI에서 PostgreSQL 서비스와 검증 | [local.mjs](scripts/local.mjs) · [verify.yml](.github/workflows/verify.yml) |

GitHub Actions는 Ubuntu에서 앱을 빌드하고 PostgreSQL 17을 상대로 같은 통합 테스트를 실행합니다. 이어서 Docker Compose로 데모를 기동하고 브라우저 진입 페이지와 DB 상태 API를 확인합니다. 커밋별 성공 여부와 로그는 [공개 CI 실행 기록](https://github.com/Fiso-Maker/OpsDesk/actions/workflows/verify.yml)에서 볼 수 있습니다.

## 프로젝트 배경

나인아크에서 3년 2개월간 에버소울 서버와 운영툴을 개발한 경험을 바탕으로, 내부 도구의 권한 검사와 작업 이력 추적을 독립적인 승인 업무에 적용한 개인 프로젝트입니다. 과거 현업에서는 AI 코딩 도구를 사용하지 않았습니다. 이 저장소의 AI 구현·검증 사례는 OpsDesk 작업 중에 수집한 기록이며, 회사 코드·업무 데이터나 채용 대상 회사의 내부 시스템을 사용하지 않았습니다.
