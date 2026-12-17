import type { KeyboardEvent } from 'react'

/**
 * Excel-style arrow key & Enter cell navigation for any table whose editable <input> elements
 * carry `data-nav="r:c"` attributes.
 */
export function handleGridKeyNav(
  e: KeyboardEvent<HTMLInputElement>,
  tableEl: HTMLTableElement | null,
  r: number,
  c: number,
) {
  if (!tableEl) return
  const inp = e.currentTarget
  let dr = 0
  let dc = 0
  if (e.key === 'ArrowUp') dr = -1
  else if (e.key === 'ArrowDown' || e.key === 'Enter') dr = 1
  else if (e.key === 'ArrowLeft') {
    if (inp.value !== '' && !(inp.selectionStart === 0 && inp.selectionEnd === 0)) return
    dc = -1
  } else if (e.key === 'ArrowRight') {
    const len = inp.value.length
    if (inp.value !== '' && !(inp.selectionStart === len && inp.selectionEnd === len)) return
    dc = 1
  } else {
    return
  }

  for (let step = 1; step <= 3; step++) {
    const target = tableEl.querySelector<HTMLInputElement>(
      `input[data-nav="${r + dr * step}:${c + dc * step}"]`,
    )
    if (target) {
      e.preventDefault()
      target.focus()
      target.select()
      return
    }
  }
}
