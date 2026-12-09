import { createContext, useContext, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

/**
 * A mount point in the app bar for the lead search box (ol-design §3.2 / §5).
 * Lead list screens portal into it so the box sits with the bar's right-hand
 * tools, ahead of the funnel switcher and New lead.
 */
const TopbarSearchSlotContext = createContext<HTMLElement | null>(null)

export function TopbarSearchSlotProvider({
  slot,
  children,
}: {
  slot: HTMLElement | null
  children: ReactNode
}) {
  return <TopbarSearchSlotContext.Provider value={slot}>{children}</TopbarSearchSlotContext.Provider>
}

/**
 * Renders children into the app-bar search slot when the shell mounted one.
 * Without a slot (unit tests that render LeadList alone) children stay in place.
 */
export function TopbarSearchPortal({ children }: { children: ReactNode }) {
  const slot = useContext(TopbarSearchSlotContext)
  if (slot === null) return children
  return createPortal(children, slot)
}
