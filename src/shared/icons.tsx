// Rundown icon style: 24px grid, 1.75 stroke, round caps, and a soft tone fill
// under each icon's main shape. Sized by the caller.
import type { ReactNode } from 'react'

type P = { size?: number; className?: string }

const S = ({ size = 16, className, children }: P & { children: ReactNode }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
    {children}
  </svg>
)
const T = ({ d }: { d: string }) => <path d={d} fill="currentColor" fillOpacity={0.16} stroke="none" />
const Dot = ({ cx, cy, r = 1.4 }: { cx: number; cy: number; r?: number }) => <circle cx={cx} cy={cy} r={r} fill="currentColor" stroke="none" />

export const Mic = (p: P) => <S {...p}><T d="M9 6a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0Z" /><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" /></S>
export const MicOff = (p: P) => <S {...p}><path d="M3 3l18 18M9 9v2a3 3 0 0 0 5.1 2.1M15 9.3V6a3 3 0 0 0-5.7-1.3" /><path d="M5.5 11a6.5 6.5 0 0 0 10.7 5M18.5 11a6.5 6.5 0 0 1-.5 2.5M12 17.5V21" /></S>
export const Camera = (p: P) => <S {...p}><T d="M3 8.5A2.5 2.5 0 0 1 5.5 6h8A2.5 2.5 0 0 1 16 8.5v7a2.5 2.5 0 0 1-2.5 2.5h-8A2.5 2.5 0 0 1 3 15.5Z" /><rect x="3" y="6" width="13" height="12" rx="2.5" /><path d="m16 10.5 4.2-2.6a.5.5 0 0 1 .8.4v7.4a.5.5 0 0 1-.8.4L16 13.5" /><Dot cx={7} cy={9.5} r={1.1} /></S>
export const CameraOff = (p: P) => <S {...p}><path d="M3 3l18 18M9 6h4.5A2.5 2.5 0 0 1 16 8.5v3M16 16v-.5a2.5 2.5 0 0 1-2.5 2.5h-8A2.5 2.5 0 0 1 3 15.5v-7A2.5 2.5 0 0 1 5 6.05" /><path d="m16 10.5 4.2-2.6a.5.5 0 0 1 .8.4v7.4a.5.5 0 0 1-.8.4" /></S>
export const User = (p: P) => <S {...p}><T d="M12 4a4 4 0 1 1 0 8 4 4 0 0 1 0-8Z" /><circle cx="12" cy="8" r="4" /><path d="M4.5 20.5a7.5 7.5 0 0 1 15 0" /></S>
export const Link = (p: P) => <S {...p}><path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1" /><path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" /></S>
export const Folder = (p: P) => <S {...p}><T d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5v7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5Z" /><path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2h7.5A2.5 2.5 0 0 1 21 9.5v7a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5Z" /></S>
export const Film = (p: P) => <S {...p}><T d="M3 6.5A2.5 2.5 0 0 1 5.5 4h13A2.5 2.5 0 0 1 21 6.5v11a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5Z" /><rect x="3" y="4" width="18" height="16" rx="2.5" /><path d="M7.5 4v16M16.5 4v16M3 9h4.5M16.5 9H21M3 15h4.5M16.5 15H21" /></S>
export const Leave = (p: P) => <S {...p}><T d="M5 6.5A2.5 2.5 0 0 1 7.5 4H13v16H7.5A2.5 2.5 0 0 1 5 17.5Z" /><path d="M13 4H7.5A2.5 2.5 0 0 0 5 6.5v11A2.5 2.5 0 0 0 7.5 20H13M16 8l4 4-4 4M20 12H10" /></S>
export const ShieldCheck = (p: P) => <S {...p}><T d="M12 3 5 6v6c0 4 3 7.5 7 9 4-1.5 7-5 7-9V6Z" /><path d="M12 3 5 6v6c0 4 3 7.5 7 9 4-1.5 7-5 7-9V6l-7-3Z" /><path d="m9 12 2 2 4-4" /></S>
export const Chevron = (p: P) => <S {...p}><path d="m7 10 5 5 5-5" /></S>
