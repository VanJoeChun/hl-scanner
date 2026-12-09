# H4 가격×OI×공격 체결 흐름 · 별도 관찰 수집 (PREREG_SELECT_003)

**상태: 배포 완료·클라우드 관찰 중.** 실제 활성화 시각과 원격 실행 근거는 `DEPLOYED_001.json`을 기준으로 한다. 기존 운영 수집(v4, T1 선별, v4/v6 전진)은 건드리지 않는다.

## 파일
- `flow_core.cjs` — 구독 세션·20초 무수신 공백·스냅샷 체결 제외·(coin,time,tid) 중복 제거·분 단위 공격 매수/매도 명목·OI(코인 단위)·mark 표본·H4 판정. 검사 `test_flow_core.cjs` 9개.
- `observer.cjs` — Node 22 WebSocket으로 거래대금 ≥1M 종목 trades·activeAssetCtx 구독, 1분마다 `minutes/YYYY-MM-DD/HH.jsonl.gz`(종목별 buy/sell/n/oi/mark/커버리지) 추가, `latest.json` 상태(구독 수·재접속·중복·스냅샷 제외 수·메모리). REST는 유니버스 갱신 1시간 1회뿐. 검사 `test_observer.cjs` 2개(가짜 WebSocket).
- `evaluate_h4.cjs` — 분 기록 + T1 `latest.json`(v4 추천·현행/후보 결과 연결)로 H4 판정 후 SELECT002 구조(무작위 대조 2종·유지−건너뜀·0R 대비)를 003 보정 수준으로 계산. 검사 `test_evaluate_h4.cjs` 3개.
- `hl-flow-oi-observe.yml.draft` — 배포 초안(공개 표준 runner, 315분 연쇄, 새 데이터 브랜치 `hl-flow-oi-data-001`).
- `hl-flow-oi-observe.yml` — 배포용 실행 설정. 새 데이터 worktree·고정 경로만 커밋하며, 취소 후 재시작과 빠른 실패 반복을 차단한다. 첫 짧은 검증 실행 뒤 후속 실행은315분이다.
- `publication.cjs` — 실행 폴더와 Git 데이터 폴더를 분리해 완전한 gzip·JSON 자료만5분마다/종료 때 커밋한다. 원시 로그 artifact는 올리지 않는다.
- `deployment_control.cjs` — 이 저장소의 새 H4 워크플로만 조회·후속 dispatch하는 임시 GitHub 토큰 제어. 거래소 인증은 사용하지 않는다.

## 배포 전 정합성 보완

사전등록003의60분 창·임계값은 수정하지 않는다. 분 경계가 아닌 추천 시각도 재현하도록 서버 시각과 수신 시각별 체결 집계·세부 context 표본을 보존하고, 추천 이후 수신한 자료를 제외한다. 세션 종료 직전의20초 초과 무수신과 재시작 중복/부분 분도 검사한다. 기존 시험의 분 집계만으로 정확한 특징을 재현할 수 없는 경우는 판단불가로 남긴다. 정밀 근거를 추가했으므로 아래 옛 집계 전용 저장량 추정은 운영 용량 보장이 아니며 새 실제 커밋 크기를 확인해야 한다.

## 운영 제어

저장소 변수 `HL_FLOW_OI_ENABLED=true`일 때만 새 작업을 시작하고 `HL_FLOW_OI_PAUSED=true`이면 보류한다. 즉시 정지하려면 **새 `hl-flow-oi-observe.yml`만 비활성화하고 그 실행·대기 작업을 취소**한다. 기존 v4/T1/v4-v6 워크플로는 중지하지 않는다. GitHub 실행 교대/장애의 공백은 실제로 보존하며24시간 무중단을 미리 보장하지 않는다. 기기 화면이나 Mac 전원과는 독립적이다.

## 수집 가능성 결론
- 공격 체결 흐름: 과거 복원 불가(`recentTrades` 10건뿐) → 실시간 구독만 가능. 구독 직후 받은 과거 체결 묶음은 제외.
- OI: 공개 API 현재값만, 단위는 실측상 코인 단위. 과거값 없음.
- 청산: 전체 사용자 공개 스트림 없음 → 청산이라고 단정하지 않음.
- 비용: 공개 표준 runner 실행시간(현재 정책 무료). 저장량: Mac 70분 실측 164KB(61종목) → 약 3.4MB/일, 90일 약 300MB를 데이터 브랜치 이력에 누적(초기 추정 1~2MB/일보다 큼). 계정 전체 결제·저장 예산은 미확인.
- 기존 수집과 간섭: 별도 runner(별도 IP)·WebSocket 사용, REST 1시간 1회 → 기존 REST 예산을 거의 쓰지 않음. 같은 저장소 Actions 동시 실행 수는 늘어남.

## 아직 안 한 것
- 옛 분 집계 구현의 Mac 70분 실측(smoke_h4_20261209/, 2026-12-09 18:59~20:09Z): 61종목 구독, 메시지341,534, 재접속0, 오류0, 중복 제거6, 구독 직후 과거 체결 제외1,566, 메모리RSS153MB. 이 결과는 당시 연결·집계 동작의 참고이며, 정밀 근거가 없는 옛 파일로 임의 추천 시각의 H4를 확정하지 않는다. 시험 자료는 평가 표본에서 제외한다.
- 사용자가 배포를 승인했다. 배포 활성화 시각은 최초 운영 dispatch의 GitHub `created_at`으로 정의하고 `DEPLOYED_001.json`에 고정한다. 이 시각이 PREREG_SELECT_003의 평가 시작이며, 코드 게시 시각·관찰 프로세스 시작 시각은 별도로 기록한다. 사전등록 원문은 수정하지 않는다.

## 재현
```bash
node --test codex_scratch/flow_oi_research/test_*.cjs
node codex_scratch/flow_oi_research/observer.cjs --data-dir /tmp/h4 --minutes 70   # Mac 에서 짧은 실측
node codex_scratch/flow_oi_research/evaluate_h4.cjs --minutes-dir DATA/minutes --latest T1_latest.json --deployed ISO
```
