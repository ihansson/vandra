/** Small defaults for slots that several screens draw. */
import { EmptyState } from '@vandracms/ui'
import type { StudioSlotProps } from '../slots.js'

/** The `EmptyState` slot's default: a sentence, and the action that fills the region. */
export function StudioEmptyState({ title, children, action }: StudioSlotProps['EmptyState']) {
  return (
    <EmptyState title={title} action={action}>
      {children}
    </EmptyState>
  )
}
