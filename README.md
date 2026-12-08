# v6 · 단기 방향과 추세 재개를 확인하는 한 종목

[메인 화면](https://vanjoechun.github.io/hl-scanner/) · [v6](https://vanjoechun.github.io/hl-scanner/v6/) · [보존한 v4 메인](https://vanjoechun.github.io/hl-scanner/v4-main-before-v6/) · [v6 설명](v6-source/README_KO.md)

사용자 요청으로 메인을 v6로 변경했습니다. 기존 6개 조건에 완료 1분봉 기반 BTC·종목 5분/30분 방향, 15분 추세 재개, 이 기기에서 직접 기록한 같은 방향 손절 후 유보를 추가합니다. 조건 불일치·자료 공백은 관망하며 승률 수치를 임의 추정하지 않습니다. 새 조건은 실험적이며 정확도·수익 개선은 아직 입증되지 않았습니다. 기존 v4/v5와 예약 수집기는 보존했습니다. 예약 수집은 계속 v4이며 v6 기록과 혼합하지 않습니다.

아래는 v4 배포 당시 설명입니다. v4 화면과 기록은 기존 경로에서 확인할 수 있습니다.

---

# v4 BTC 추세와 동일 추천 비교 관찰

[사이트](https://vanjoechun.github.io/hl-scanner/) · [변경 전 v4](https://vanjoechun.github.io/hl-scanner/v4-before-claude50/) · [v3](https://vanjoechun.github.io/hl-scanner/v3/) · [v2](https://vanjoechun.github.io/hl-scanner/v2/) · [원본](https://vanjoechun.github.io/hl-scanner/original/)

완료 UTC BTC 일봉 종가와 EMA50을 비교해 상단에 표시하고 반대 방향 추천에 경고합니다. 기존 여섯 조건·롱/숏 허용·순위는 유지합니다. BTC 롱은 기존 상대강도 조건으로 계속 제외되며, BTC만 별도 면제하는 규칙은 아직 적용하지 않았습니다.

화면 관찰 시작 후 같은 추천마다 현행 0.75 ATR/8h와 후보 1.5 ATR/24h의 독립 그림자 원장을 쌓습니다. 독립200 USDC 실험이므로 합산 포트폴리오 수익률이 아닙니다. 브라우저는5초 호가 관찰이며 닫으면 공백을 표시합니다.

화면 없이 쌓이는15분봉 모형은 [별도 데이터 브랜치](https://github.com/VanJoeChun/hl-scanner/tree/hl-v4-candle-data-001), [Actions 실행](https://github.com/VanJoeChun/hl-scanner/actions/workflows/hl-v4-observe.yml)에서 확인합니다. 08·23·38·53분 UTC 예약은 지연·누락될 수 있습니다. 기존 호가 모의 결과와 합산하지 않습니다. 모든 봉 모형 결과는 잠정입니다.

[수집 규칙과 실행](codex_scratch/v4_scheduled/README_KO.md) · [브라우저 원장 설명](v4/README_KO.md) · [변경 검토](review/v4-update-20261207.md).

이 저장소에는 공개 시세 조회와 가상 관찰만 있습니다. 실제 주문·지갑·서명·거래소 인증 기능은 없습니다.

실제 확인: [첫 수집](https://github.com/VanJoeChun/hl-scanner/actions/runs/47979288273)과 [체크포인트 복원](https://github.com/VanJoeChun/hl-scanner/actions/runs/47980182780)이 성공했습니다. revision1→2·캐시146세트 재사용·이전 추천 보존을 확인했습니다. 아직 종료 거래 표본은 없습니다. 검사137항목과 기존 엔진 별도16개 시나리오가 통과했고, 공개 화면과 보존 버전5개 파일 해시가 일치했습니다. 화면 캡처는 브라우저 연결 부재로 확인하지 못했습니다.

- [v5 방향 판단 관찰](https://vanjoechun.github.io/hl-scanner/v5/) — v4 추천에 관찰용 방향 판단(근거·반대 근거·유보 사유)을 덧붙여 기록. 기본 추천은 v4 그대로.
