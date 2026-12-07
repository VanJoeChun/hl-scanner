# Hyperliquid mobile scanner

기존 주소에서 탐색 버튼 한 번으로 롱/숏 후보 한 개와 진입·손절·익절 가격을 확인합니다.

- [모바일 화면](https://vanjoechun.github.io/hl-scanner/)
- [보존한 원본](https://vanjoechun.github.io/hl-scanner/original/)
- [v2 모의 검증](https://vanjoechun.github.io/hl-scanner/v2/)

기본 탐색 범위는 거래대금 100만 달러 이상인 기본 무기한 선물 전체이며, 설정에서 상위 20개 또는 50개로 줄일 수 있습니다.
적합한 후보가 없으면 진입 대기로 표시합니다. 선정 순위는 수익 확률을 추정한 값이 아닙니다.
기본 무기한 선물만 조회하며 HIP-3 별도 DEX는 포함하지 않습니다.

완료봉·공개 호가만 사용하며 실제 주문·지갑 연결·서명 기능은 없습니다.
v2의 모의 관찰은 페이지가 열려 있고 탭이 보이는 동안만 동작합니다.
원본과 v2 파일은 변경 없이 별도 경로에 보존했습니다.

`main` 브랜치의 루트를 GitHub Pages로 제공합니다. 모바일 화면은 외부 JS 의존성이 없는 단일 HTML입니다.
이전 루트의 기준 커밋과 파일 해시는 `release-manifest.json`에 기록합니다.
