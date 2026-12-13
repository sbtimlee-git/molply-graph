# MolPly-Graph

스프레드시트 데이터를 GraphPad Prism 스타일 그래프로 그리고 추세선(회귀)을 피팅하는 웹앱입니다.
이후 Tauri로 감싸 데스크톱 앱으로 전환할 수 있도록 **엔진 / API / UI** 를 분리했습니다.

**▶ Live demo: https://sbtimlee-git.github.io/molply-graph/** (설치·서버 불필요, 순수 TypeScript 엔진으로 **1초 미만** 즉시 실행)

### 실행 엔진
| 모드 | 빌드 | 동작 |
|---|---|---|
| `ts` (공개 웹 기본) | `VITE_ENGINE=ts` | 브라우저 네이티브 순수 TypeScript 엔진 (`frontend/src/engine/`) → GitHub Pages 무서버 즉시 실행 (< 1초) |
| `http` (로컬/데스크톱) | `npm run dev` | React → FastAPI → `molply_graph_core` (Python `scipy`/`statsmodels` 교차검증 레퍼런스) |

배포: `./scripts/deploy-pages.sh` (gh-pages 브랜치로 푸시)

```
backend/
  molply_graph_core/ ← 순수 Python 분석 엔진 (UI 무관, 웹·데스크톱 공통)
    models.py       모델 정의 + 초기값 자동 추정 (Linear, Poly2/3, 4PL, Binding, Enzyme, Biphasic, Exp)
    fitting.py      curve_fit 래퍼: 파라미터 ± SE, 95% CI, R², Sy.x, 신뢰/예측대
    data.py         CSV/TSV/XLSX 읽기, 반복값 mean/SD/SEM, log10 변환
    analysis.py     XY 파이프라인 (반복값 → 요약 → 피팅)
    plotting.py     Prism 테마 matplotlib 내보내기 (PNG/SVG/PDF, 멀티 그래프 레이아웃)
  api/main.py       FastAPI (계산 코드 없음, core 호출만)
  tests/            pytest
frontend/           React + TypeScript + Vite + Plotly
  src/project.ts    프로젝트 JSON 형식 (저장/열기, 웹·데스크톱 공통)
  src/components/   DataGrid, GraphView, ResultsTable
```

## 실행

```bash
# 백엔드
cd backend
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/uvicorn api.main:app --port 8000
.venv/bin/pytest -q            # 테스트

# 프론트엔드 (다른 터미널)
cd frontend
npm install
npm run dev                    # http://localhost:5173 (/api 는 8000으로 프록시)
```

## 사용법
1. **New table** → 설정 바에서 `Format`, `Data sets`(항목 수), `Columns / set`(항목당 열 수), `Rows` 입력 후 **Apply**
   - 기존 값은 들어갈 자리가 있으면 그대로 유지됩니다.
2. 테이블 형식 (Prism XY 테이블과 동일)
   | Format | 항목당 열 | 그래프 오차막대 | 피팅 대상 |
   |---|---|---|---|
   | Replicate values | Y1…Yn (직접 지정) | 반복값의 SD/SEM | 모든 반복 점 |
   | Mean, SD, N | 3 (고정) | 입력한 SD, 또는 SEM = SD/√N | 평균값 |
   | Mean, SEM, N | 3 (고정) | 입력한 SEM, 또는 SD = SEM·√N | 평균값 |
3. **Import CSV/XLSX**: 첫 열 = X. `A_1, A_2, A_3` → 반복값 항목 `A`, `A Mean, A SD, A N` → Mean/SD/N 형식으로 자동 인식
4. Excel에서 복사해 셀에 붙여넣기, 셀 **우클릭 = 값 제외/포함** (Prism의 exclude)
5. 모델 선택 → 데이터 수정 시 자동 재계산
6. PNG/SVG/PDF(300 dpi, SVG 텍스트 편집 가능), Results CSV, 프로젝트 JSON 저장

## 로드맵
- ~~v0.2: 축 범위/로그축/스타일 패널, 잔차 플롯~~ ✅ (Graph style 패널, Residual plot, [X] vs response 4PL)
- ~~v0.3: Column/Grouped 테이블, t-test·ANOVA, 유의성 표시~~ ✅
  - Column: unpaired/Welch/paired t, Mann-Whitney, one-way ANOVA (Tukey·Dunnett·Šídák), Kruskal-Wallis
  - Grouped: two-way ANOVA (Type III, 불균형 OK) + 행별 Šídák/Tukey
  - Raw values 또는 Mean/SD(SEM)/N 입력, bar / scatter-dot, 유의성 브래킷(* ~ ****, ns)
  - 통계값은 scipy·statsmodels와 교차검증 (`backend/tests`)
- ~~v0.4: 모델 비교 (F-test/AICc), 사용자 정의 수식~~ ✅
  - Compare: 두 모델 비교(extra sum-of-squares F test — nested일 때, AICc + 각 모델이 맞을 확률), “한 곡선이 모든 데이터셋에 맞는가?” (shared vs separate)
  - User-defined equation: `Y = Span*exp(-K*X) + Plateau` 처럼 입력, X 외의 이름은 자동으로 파라미터, 초기값 지정 가능 (AST 화이트리스트로 안전하게 평가)
  - F/P 값은 statsmodels `anova_lm`과 교차검증
- ~~v0.5: Dunn's 사후검정, Box/Violin 플롯, 파라미터 공유 Global fit~~ ✅
  - Kruskal-Wallis 사후검정으로 Dunn's multiple comparisons (동점 보정 + Bonferroni, `scikit-posthocs`와 교차검증) 및 유의성 브래킷
  - Column/Grouped 그래프에 Box & whiskers (Min–Max / Tukey 1.5×IQR) 및 Violin plot 추가 (프리뷰·내보내기 동일 형상)
  - Compare: “특정 파라미터가 모든 데이터셋에서 같은가?” (예: LogEC50 공유 global fit, 공유값 ± SE/95% CI, F-test/AICc, 점선 귀무가설 곡선)
- ~~v0.6: 추가 생물·약리 회귀 모델 & 멀티 그래프 레이아웃~~ ✅
  - 수용체 결합 4종(One-site specific, Total & nonspecific, Competitive 1-site / 2-site), 효소 동역학·저해 3종(Substrate inhibition, Allosteric sigmoidal, log[Inhibitor] IC50), Biphasic dose–response 추가 (카테고리별 `<optgroup>` 분류)
  - Multi-Graph Layout 빌더: 여러 XY·Column·Grouped 그래프를 그리드(1~4열)로 배치, 패널 라벨(`A/B/C`·`a/b/c`), 순서 이동/편집/복제, 통합 300 dpi Figure PNG/SVG/PDF 내보내기
- ~~v0.7: 순수 TypeScript 초고속 엔진 & 약물 병용 시너지(Synergy) 분석~~ ✅
  - Pyodide 제거, 100% 브라우저 네이티브 TypeScript 엔진으로 전면 전환 (초기 로딩 29.6초 → 0.49초)
  - **Synergy** 워크스페이스: Raw 플레이트 데이터 + Blank 제거(행별/평균/고정값) → % Viability 정규화 → **Bliss / HSA / Loewe / ZIP** 시너지 스코어 계산, 2D 히트맵 · 3D 서피스 · 300 dpi PNG/SVG/PDF/CSV 내보내기
- Desktop: Tauri + PyInstaller sidecar (`VITE_API_BASE` 를 로컬 sidecar 주소로)



