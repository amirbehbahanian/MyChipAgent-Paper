/**
 * A drag handle between two panels. It reports a new size; the shell decides
 * where it goes and persists it.
 */
import { useRef, useState } from 'react'

interface Props {
  axis: 'x' | 'y'
  value: number
  min: number
  max: number
  /** Dragging towards the start of the axis grows a panel pinned to the far side. */
  invert?: boolean
  onChange(value: number): void
  label: string
}

export function Gutter({ axis, value, min, max, invert, onChange, label }: Props) {
  const [active, setActive] = useState(false)
  const start = useRef<{ pos: number; value: number } | null>(null)

  function down(e: React.PointerEvent<HTMLDivElement>) {
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    start.current = { pos: axis === 'x' ? e.clientX : e.clientY, value }
    setActive(true)
    document.body.classList.add(`resizing-${axis}`)
  }
  function move(e: React.PointerEvent<HTMLDivElement>) {
    if (!start.current) return
    const pos = axis === 'x' ? e.clientX : e.clientY
    const delta = (pos - start.current.pos) * (invert ? -1 : 1)
    onChange(Math.round(Math.min(max, Math.max(min, start.current.value + delta))))
  }
  function up(e: React.PointerEvent<HTMLDivElement>) {
    if (!start.current) return
    start.current = null
    setActive(false)
    document.body.classList.remove(`resizing-${axis}`)
    e.currentTarget.releasePointerCapture(e.pointerId)
  }

  return (
    <div
      className={`gutter ${axis} ${active ? 'active' : ''}`}
      role="separator"
      aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
    />
  )
}
