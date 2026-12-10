/** Line icons in the same visual language as the frontend demo. */
import type { ReactNode } from 'react'

export interface IconProps {
  className?: string
}

const icon =
  (children: ReactNode) =>
  ({ className }: IconProps) => (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      {children}
    </svg>
  )

export const LogoMark = icon(
  <>
    <path d="M12 2.6l7.2 4.2v8.4L12 19.4 4.8 15.2V6.8z" />
    <path d="M15 9.4A3.8 3.8 0 1 0 15 14.6" />
  </>,
)
export const Files = icon(
  <>
    <path d="M14 3H7a1.5 1.5 0 0 0-1.5 1.5v15A1.5 1.5 0 0 0 7 21h10a1.5 1.5 0 0 0 1.5-1.5V7.5z" />
    <path d="M14 3v4.5h4.5" />
  </>,
)
export const Search = icon(
  <>
    <circle cx="11" cy="11" r="6.5" />
    <path d="M20 20l-4.2-4.2" />
  </>,
)
export const GitBranch = icon(
  <>
    <circle cx="6" cy="5" r="2" />
    <circle cx="6" cy="19" r="2" />
    <circle cx="18" cy="8" r="2" />
    <path d="M6 7v10M18 10c0 4-12 3-12 7" />
  </>,
)
export const Gear = icon(
  <>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
  </>,
)
export const Folder = icon(<path d="M3.5 6.5A1.5 1.5 0 0 1 5 5h4.2l2 2H19a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z" />)
export const Doc = icon(
  <>
    <path d="M14 3H7a1.5 1.5 0 0 0-1.5 1.5v15A1.5 1.5 0 0 0 7 21h10a1.5 1.5 0 0 0 1.5-1.5V7.5z" />
    <path d="M14 3v4.5h4.5M9 12h6M9 15.5h6" />
  </>,
)
export const Image = icon(
  <>
    <rect x="3.5" y="4.5" width="17" height="15" rx="1.5" />
    <circle cx="9" cy="9.5" r="1.6" />
    <path d="M20 16l-4.5-4.5-6 6" />
  </>,
)
export const ChevronRight = icon(<path d="M9 6l6 6-6 6" />)
export const ChevronDown = icon(<path d="M6 9l6 6 6-6" />)
export const Close = icon(<path d="M6 6l12 12M18 6L6 18" />)
export const Sparkle = icon(
  <>
    <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" />
    <path d="M18.5 16.5l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z" />
  </>,
)
export const Send = icon(<path d="M4 12l16-8-6 8 6 8z" />)
export const Stop = icon(<rect x="7" y="7" width="10" height="10" rx="1.5" />)
export const Check = icon(
  <>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M8.5 12.2l2.4 2.4 4.6-5" />
  </>,
)
export const Warn = icon(
  <>
    <path d="M12 4l9 16H3z" />
    <path d="M12 10v4.5M12 17.5v.5" />
  </>,
)
export const Wrench = icon(<path d="M14.5 6.5a4 4 0 0 0 4.9 4.9L9.5 21.3a2 2 0 0 1-2.8-2.8l9.8-9.8z" />)
export const Cube = icon(
  <>
    <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" />
    <path d="M12 12l8-4.5M12 12v9M12 12L4 7.5" />
  </>,
)
export const Refresh = icon(<path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v4.5h-4.5" />)
export const Key = icon(
  <>
    <circle cx="8" cy="14" r="4" />
    <path d="M11 11l9-9M16 6l2.5 2.5M13.5 8.5L16 11" />
  </>,
)
export const Terminal = icon(
  <>
    <rect x="3" y="4.5" width="18" height="15" rx="1.5" />
    <path d="M7 9l3 3-3 3M12 15h5" />
  </>,
)

export const KicadMark = icon(
  <>
    <rect x="4" y="4" width="16" height="16" rx="1.5" />
    <circle cx="9" cy="9" r="1.6" />
    <circle cx="15" cy="15" r="1.6" />
    <path d="M9 10.6V15h4.4" />
  </>,
)
export const FreecadMark = icon(
  <>
    <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" />
    <path d="M12 12l8-4.5M12 12v9M12 12L4 7.5" />
  </>,
)
export const NgspiceMark = icon(<path d="M3 12h3l2-6 3 12 3-9 2 3h5" />)
export const ElmerMark = icon(
  <path d="M12 3c1 3.5 5 5 5 10a5 5 0 0 1-10 0c0-2 1-3 1.5-4.5C9.5 10 11 11 11 12.5 12 10 12.5 6 12 3z" />,
)
export const OpenemsMark = icon(
  <>
    <circle cx="12" cy="12" r="2" />
    <path d="M7.5 7.5a6.4 6.4 0 0 0 0 9M16.5 7.5a6.4 6.4 0 0 1 0 9M4.5 4.5a10.6 10.6 0 0 0 0 15M19.5 4.5a10.6 10.6 0 0 1 0 15" />
  </>,
)
