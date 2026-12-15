import { defineStudioPlugin, type StudioPlugin } from '@vandra/core'
import type { SlotOverride } from '@vandra/studio'
import type { ComponentType } from 'react'

/** The document actions without Delete. The Studio's own component still draws them. */
const DocumentActions: SlotOverride<'DocumentActions'> = ({ Default, ...props }) => (
  <Default {...props} actions={props.actions.filter((action) => action.id !== 'delete')} />
)

export const noDelete: StudioPlugin<ComponentType<any>> = defineStudioPlugin<ComponentType<any>>({
  name: 'no-delete',
  components: { DocumentActions },
})
