import { useI18n } from '../i18n'

interface Props {
  width: number // 0 = auto fit container
  height: number
  fontSize: number
  defaultHeight?: number
  defaultFontSize?: number
  onChange: (patch: { width?: number; height?: number; fontSize?: number }) => void
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

/** Compact single-row bar for resizing overall graph dimensions (W × H) and global font size. */
export function GraphSizeBar({
  width,
  height,
  fontSize,
  defaultHeight = 420,
  defaultFontSize = 13,
  onChange,
}: Props) {
  const { t, lang } = useI18n()
  const isModified = width !== 0 || height !== defaultHeight || fontSize !== defaultFontSize

  return (
    <div className="graph-size-bar" role="toolbar" aria-label={lang === 'kr' ? '그래프 크기 및 글씨 크기 조절' : 'Graph size and font size'}>
      <label className="gsb-item" title={lang === 'kr' ? '그래프 가로 크기 (px)' : 'Graph width (px)'}>
        <span>{t('graphWidth')}</span>
        <input
          type="range"
          min={320}
          max={960}
          step={10}
          value={width > 0 ? width : 560}
          onChange={(e) => onChange({ width: Number(e.target.value) })}
          aria-label={t('graphWidth')}
        />
        <span className="gsb-val">{width > 0 ? `${width}px` : t('autoSize')}</span>
      </label>

      <label className="gsb-item" title={lang === 'kr' ? '그래프 세로 크기 (px)' : 'Graph height (px)'}>
        <span>{t('graphHeight')}</span>
        <input
          type="range"
          min={260}
          max={760}
          step={10}
          value={height}
          onChange={(e) => onChange({ height: Number(e.target.value) })}
          aria-label={t('graphHeight')}
        />
        <span className="gsb-val">{height}px</span>
      </label>

      <div className="gsb-item gsb-font" title={lang === 'kr' ? '전체 글씨 크기 (제목 · 축 · 눈금 · 범례)' : 'Global font size (title, axes, ticks, legend)'}>
        <span>{t('fontSize')}</span>
        <span className="gsb-stepper">
          <button
            type="button"
            onClick={() => onChange({ fontSize: clamp(fontSize - 1, 8, 24) })}
            title={lang === 'kr' ? '글씨 축소' : 'Decrease font size'}
            aria-label="Decrease font size"
          >
            A−
          </button>
          <input
            type="range"
            min={8}
            max={24}
            step={1}
            value={fontSize}
            onChange={(e) => onChange({ fontSize: Number(e.target.value) })}
            aria-label={t('fontSize')}
          />
          <span className="gsb-val">{fontSize}px</span>
          <button
            type="button"
            onClick={() => onChange({ fontSize: clamp(fontSize + 1, 8, 24) })}
            title={lang === 'kr' ? '글씨 확대' : 'Increase font size'}
            aria-label="Increase font size"
          >
            A+
          </button>
        </span>
      </div>

      {isModified && (
        <button
          type="button"
          className="gsb-reset"
          onClick={() => onChange({ width: 0, height: defaultHeight, fontSize: defaultFontSize })}
        >
          {t('reset')}
        </button>
      )}
    </div>
  )
}
