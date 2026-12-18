import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'

export type Lang = 'kr' | 'en'

const STORAGE_KEY = 'molply_lang'

const MESSAGES = {
  // Navigation & Top Toolbar
  navEditor: { kr: 'Table', en: 'Table' },
  navLayout: { kr: 'Layout', en: 'Layout' },
  navSynergy: { kr: 'Matrix', en: 'Matrix' },
  navScatter: { kr: 'Scatter', en: 'Scatter' },
  file: { kr: '파일', en: 'File' },
  newTable: { kr: '새 테이블', en: 'New table' },
  sampleEllipsis: { kr: '샘플…', en: 'Sample…' },
  importCsvXlsx: { kr: 'CSV/XLSX 불러오기', en: 'Import CSV/XLSX' },
  openProject: { kr: '프로젝트 열기', en: 'Open project' },
  saveProject: { kr: '프로젝트 저장', en: 'Save project' },
  analysis: { kr: '분석', en: 'Analysis' },
  export: { kr: '내보내기', en: 'Export' },
  copyGraph: { kr: '복사', en: 'Copy' },
  copied: { kr: '복사됨!', en: 'Copied!' },
  copyTransparentTip: { kr: '투명 배경 PNG로 클립보드에 복사', en: 'Copy graph to clipboard (transparent PNG)' },
  resultsCsv: { kr: '결과 CSV', en: 'Results CSV' },
  addToLayout: { kr: '+ 레이아웃 추가', en: '+ Add to Layout' },
  addedToLayout: { kr: '✓ 레이아웃 추가됨', en: '✓ Added to Layout' },

  // Table (Editor) Workspace
  dataTable: { kr: '데이터 테이블', en: 'Data table' },
  createGraph: { kr: '그래프 생성', en: 'Create Graph' },
  createGraphSub: {
    kr: '왼쪽 데이터 테이블을 입력·편집하고 위에서 분석 모델을 선택한 뒤 Plot Graph를 누르세요.',
    en: 'Enter or paste data on the left, pick your analysis model above, then click Plot Graph.',
  },
  plotGraph: { kr: '그래프 그리기', en: 'Plot Graph' },
  graphSetup: { kr: '그래프 설정', en: 'Graph setup' },
  engineReady: {
    kr: '✓ 분석 엔진 준비 완료 — 클릭하면 즉시 그려집니다',
    en: '✓ Analysis engine ready — click to plot instantly',
  },
  results: { kr: '분석 결과', en: 'Results' },
  pasteHintEditor: {
    kr: 'Excel 복사·붙여넣기(미리보기/Blank 지원) · 방향키 셀 이동 · 우클릭 값 제외',
    en: 'Paste from Excel (preview & Blank) · Arrow keys to navigate · Right-click to exclude',
  },

  // Drag & Drop Overlay
  dropTitle: {
    kr: 'Excel (.xlsx) / CSV 파일을 여기에 놓으세요',
    en: 'Drop Excel (.xlsx) or CSV/TSV file here',
  },
  dropSubSynergy: {
    kr: 'Matrix 모드: 시트 선택(Replicate 추가) 및 데이터 영역·Blank 미리보기가 열립니다',
    en: 'Matrix mode: opens sheet selector (Replicates) & data/Blank region preview',
  },
  dropSubEditor: {
    kr: 'Table 모드: 여러 시트 선택, Input Data 형식 확인 및 영역·Blank 미리보기가 열립니다',
    en: 'Table mode: opens multi-sheet selector, input format & data/Blank region preview',
  },

  // Matrix (Synergy) Workspace
  model: { kr: '모델', en: 'Model' },
  input: { kr: '입력 형식', en: 'Input' },
  blank: { kr: 'Blank', en: 'Blank' },
  grid: { kr: '크기', en: 'Grid' },
  apply: { kr: '적용', en: 'Apply' },
  clear: { kr: '초기화', en: 'Clear' },
  singleData: { kr: '단일 데이터', en: 'Single data' },
  average: { kr: '평균', en: 'Average' },
  vertDrug: { kr: '세로축 약물 (↓)', en: 'Vertical drug (↓)' },
  horizDrug: { kr: '가로축 약물 (→)', en: 'Horizontal drug (→)' },
  unit: { kr: '단위', en: 'Unit' },
  swapDrugs: { kr: '⇄ 축 이름 바꾸기', en: '⇄ Swap' },
  swapDrugsTip: { kr: '세로축 약물과 가로축 약물 이름·단위 맞바꾸기', en: 'Swap vertical and horizontal drug names & units' },
  plates: { kr: '플레이트:', en: 'Plates:' },
  addRep: { kr: '+ Rep 추가', en: '+ Rep' },
  synergyHint: {
    kr: 'Excel에서 복사·붙여넣기(Ctrl+V)하거나 .xlsx 파일을 드래그앤드롭하면 미리보기에서 영역과 Blank 행/열을 지정할 수 있습니다. 방향키로 셀 이동 가능.',
    en: 'Paste (Ctrl+V) or drag-and-drop .xlsx/CSV to preview & set data/Blank row or column. Use arrow keys to navigate cells.',
  },
  synergyEmptyTitle: {
    kr: '데이터를 입력하거나 Excel에서 복사·붙여넣기(Ctrl+V) / 파일 드래그앤드롭하세요',
    en: 'Enter data, paste from Excel (Ctrl+V), or drag-and-drop an .xlsx/CSV file',
  },
  synergyEmptySub: {
    kr: '미리보기에서 데이터 영역과 Blank 행/열을 지정할 수 있습니다. 상단의 업로드 또는 왼쪽 예시를 사용할 수 있습니다.',
    en: 'You can pick the data range and Blank row/column in the preview. Or use Upload above / Examples on the left.',
  },
  fixDrug: { kr: '고정 약물', en: 'Fix drug' },
  doseVsZero: { kr: '비교 농도 (vs 0)', en: 'Dose (vs 0)' },
  normZero: { kr: '0 농도 = 100% 정규화', en: 'Normalize at 0 = 100%' },
  errorBar: { kr: '오차막대', en: 'Error' },
  autoMaxShift: { kr: '자동 (최대 shift)', en: 'Auto (max shift)' },
  smoothSurface: { kr: '부드러운 곡면', en: 'Smooth curved surface' },
  reset: { kr: '초기화', en: 'Reset' },

  // Layout Workspace
  columns: { kr: '열 수', en: 'Columns' },
  labels: { kr: '패널 라벨', en: 'Labels' },
  figureTitle: { kr: '전체 제목', en: 'Figure title' },
  panelIn: { kr: '패널 크기 (in)', en: 'Panel (in)' },
  loadSampleLayout: { kr: '샘플 레이아웃', en: 'Load sample layout' },
  clearAll: { kr: '전체 삭제', en: 'Clear all' },

  // Import Wizard Modal
  importTitleEditor: { kr: 'Table 데이터 불러오기', en: 'Table Data Import' },
  importTitleSynergy: { kr: 'Matrix 데이터 불러오기', en: 'Matrix Data Import' },
  selectSheetEditor: { kr: '1. 불러올 시트 선택', en: '1. Select sheets to import' },
  allNonEmpty: { kr: '빈 시트 제외 전체', en: 'All non-empty' },
  editorFormatHead: { kr: 'Input Data 형식 & Blank 설정', en: 'Input Data Format & Blank' },
  synergyOptHead: { kr: 'Matrix 데이터 영역 & Blank 설정', en: 'Matrix Region & Blank' },
  useAboveColDoses: { kr: '선택 영역 바로 위 행을 가로축(→) 농도로 사용', en: 'Use row above as horizontal (→) doses' },
  useLeftRowDoses: { kr: '선택 영역 바로 왼쪽 열을 세로축(↓) 농도로 사용', en: 'Use column left as vertical (↓) doses' },
  blankNone: { kr: 'None (사용 안 함)', en: 'None' },
  blankColOpt: { kr: 'Column 선택 (열)', en: 'Select Column' },
  blankRowOpt: { kr: 'Row 선택 (행)', en: 'Select Row' },
  blankClickTip: {
    kr: '미리보기에서 열 머리글(A, B…) 또는 행 번호(1, 2…)를 클릭해도 Blank를 바로 지정/해제할 수 있습니다.',
    en: 'Click any column header (A, B…) or row number (1, 2…) in the preview to set/clear Blank.',
  },
  previewTitle: { kr: '데이터 영역 미리보기', en: 'Data Region Preview' },
  previewHint: {
    kr: '(셀 드래그/Shift+클릭 = 데이터 영역 · 열/행 헤더 클릭 = Blank 지정)',
    en: '(Drag/Shift+click = data range · Click col/row header = Blank)',
  },
  autoDetect: { kr: '자동 감지', en: 'Auto-detect' },
  cancel: { kr: '취소', en: 'Cancel' },
  confirmEditor: { kr: '확인 및 데이터 적용', en: 'Confirm & Load' },

  // MolPly-LCMS-unified header, sidebar & interactive layout controls
  uploadMenu: { kr: '업로드', en: 'Upload' },
  exportMenu: { kr: '내보내기', en: 'Export' },
  examplesSec: { kr: '예시', en: 'Examples' },
  dataSheetsSec: { kr: '데이터 시트', en: 'Data Sheets' },
  addSheet: { kr: '+ 시트 추가', en: '+ Sheet' },
  tableSetupSec: { kr: '테이블 설정', en: 'Table Setup' },
  analysisSec: { kr: '분석 설정', en: 'Analysis' },
  synergySettingsSec: { kr: '시너지 설정', en: 'Synergy Settings' },
  drugsAxesSec: { kr: '약물 · 축 정보', en: 'Drugs & Axes' },
  platesSec: { kr: '플레이트', en: 'Plates' },
  layoutSettingsSec: { kr: '레이아웃 설정', en: 'Layout Settings' },
  privacyNotice: {
    kr: '100% 브라우저 로컬 처리 — 입력한 데이터는 외부 서버로 전송되지 않습니다.',
    en: '100% Local in Browser — Your data never leaves your computer.',
  },
  dragElementsHint: {
    kr: '제목·막대 클릭 → 길이·두께·글씨 편집 / 드래그·방향키 이동 (휠: 3D 그래프만 확대·축소)',
    en: 'Click title/bar to edit length, width & font · Drag/arrows to move (wheel zooms 3D only)',
  },
  resetElementPos: { kr: '편집 초기화', en: 'Reset style' },
  peakPosSynergy: { kr: '평균 시너지 최대', en: 'Max Avg Synergy' },
  maxIc50Shift: { kr: '최대 IC50 shift', en: 'Max IC50 shift' },
  graphWidth: { kr: '가로', en: 'Width' },
  graphHeight: { kr: '세로', en: 'Height' },
  fontSize: { kr: '글씨 크기', en: 'Font size' },
  autoSize: { kr: '자동', en: 'Auto' },
  dropSubScatter: {
    kr: 'Scatter 모드: Volcano Plot 또는 FACS Dot Plot CSV/XLSX 데이터를 바로 불러옵니다',
    en: 'Scatter mode: imports CSV/XLSX directly into Volcano Plot or FACS Dot Plot',
  },
  matrixMode: { kr: '매트릭스 유형', en: 'Matrix Mode' },
  synergyMode: { kr: 'Synergy', en: 'Synergy' },
  generalMatrixMode: { kr: 'General Heatmap', en: 'General Heatmap' },
} as const

export type MessageKey = keyof typeof MESSAGES

interface I18nCtx {
  lang: Lang
  setLang: (l: Lang) => void
  t: (k: MessageKey) => string
}

const Ctx = createContext<I18nCtx>({
  lang: 'kr',
  setLang: () => {},
  t: (k) => MESSAGES[k].kr,
})

function detectInitialLang(): Lang {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (saved === 'kr' || saved === 'en') return saved
  } catch { /* ignore */ }
  return typeof navigator !== 'undefined' && /^ko/i.test(navigator.language) ? 'kr' : 'kr'
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(detectInitialLang)

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, lang) } catch { /* ignore */ }
    document.documentElement.lang = lang === 'kr' ? 'ko' : 'en'
  }, [lang])

  const setLang = (l: Lang) => setLangState(l)
  const t = (k: MessageKey) => MESSAGES[k][lang]

  return <Ctx.Provider value={{ lang, setLang, t }}>{children}</Ctx.Provider>
}

export function useI18n() {
  return useContext(Ctx)
}
