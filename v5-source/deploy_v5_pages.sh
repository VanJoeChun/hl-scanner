#!/bin/bash
# v5 방향 판단 관찰 화면을 GitHub Pages의 /v5/ 경로에만 배포한다. 루트(v4)·v1~v4·예약 수집기는 건드리지 않는다.
# 주문·지갑·인증 기능 없음. 배포 대상: VanJoeChun/hl-scanner (main)
set -euo pipefail
R="${RELEASE_DIR:-$HOME/trading/codex_scratch/hl_pages_v4_20261207}"
SRC="${SRC_DIR:-$HOME/trading/hl_scanner/v5}"
RES="${RES_DIR:-$HOME/trading/codex_scratch/v5_research}"
cd "$R"
if [ "$(git remote get-url origin)" != "https://github.com/VanJoeChun/hl-scanner.git" ] && [ -z "${ALLOW_OTHER_REMOTE:-}" ]; then echo "배포 저장소가 VanJoeChun/hl-scanner 가 아닙니다. 중단합니다."; exit 1; fi
if [ -n "$(git status --porcelain)" ]; then echo "배포 폴더에 커밋 안 된 변경이 있어 중단합니다:"; git status --short; exit 1; fi
git fetch origin
git checkout -q -B v5-observation-release origin/main
( cd "$SRC" && node build_standalone.cjs >/dev/null && for t in test_*.cjs; do node --test "$t" >/dev/null 2>&1 || { echo "v5 검사 실패: $t"; exit 1; }; done )
( cd "$RES" && node --test test_research.cjs >/dev/null 2>&1 ) || { echo "연구 코드 검사 실패"; exit 1; }
mkdir -p v5 v5-source codex_scratch/v5_research
cp "$SRC/mobile.html" v5/index.html
for f in "$SRC"/*.js "$SRC"/*.cjs "$SRC"/*.json "$SRC"/index.html "$SRC"/README_KO.md "$SRC"/deploy_v5_pages.sh; do cp "$f" v5-source/; done
cp "$RES"/research.cjs "$RES"/test_research.cjs "$RES"/PREREG_001.md "$RES"/PREREG_001.sha256 codex_scratch/v5_research/
[ -f "$RES/REPORT_001.md" ] && cp "$RES/REPORT_001.md" codex_scratch/v5_research/
python3 - <<'PY'
import json,hashlib,pathlib
m=pathlib.Path('release-manifest.json');d=json.loads(m.read_text())
files=[p for p in sorted(pathlib.Path('.').rglob('*')) if p.is_file() and (str(p).startswith(('v5/','v5-source/','codex_scratch/v5_research/')))]
d['v5_observation']={'id':'hl-v5-direction-C1-obs-001','path':'/v5/','root_unchanged':True,'default_recommendation':'v4 (unchanged)',
  'files':{str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in files},
  'note':'관찰 전용. 미사용 구간 검증에서 v4 대비 개선 확인 안 됨. 실제 주문 기능 없음.'}
m.write_text(json.dumps(d,ensure_ascii=False,indent=2)+'\n')
r=pathlib.Path('README.md');s=r.read_text()
line='- [v5 방향 판단 관찰](https://vanjoechun.github.io/hl-scanner/v5/) — v4 추천에 관찰용 방향 판단(근거·반대 근거·유보 사유)을 덧붙여 기록. 기본 추천은 v4 그대로.'
if line not in s: r.write_text(s.rstrip('\n')+'\n\n'+line+'\n')
PY
git add v5 v5-source codex_scratch/v5_research release-manifest.json README.md
if git diff --cached --quiet; then echo "변경 사항이 없습니다. 이미 배포된 상태입니다."; exit 0; fi
git commit -q -m "Add v5 direction observation page at /v5/ (root v4 unchanged)

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_016fyCNmtfhUzu3UHbMrX3qv"
if [ "${NO_PUSH:-0}" = "1" ]; then echo "[시험 모드] push 생략"; git log --oneline -2; git show --stat HEAD | tail -8; exit 0; fi
git push origin v5-observation-release:main
echo "배포 완료: 1~2분 뒤 https://vanjoechun.github.io/hl-scanner/v5/ 를 여세요. 루트(v4)는 그대로입니다."
