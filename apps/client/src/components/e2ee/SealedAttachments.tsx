import type { AttachmentInfo } from '@slandr/shared'
import { SealedPlaceholder } from './NotShown'
import type { SealedFile } from '../../lib/e2ee/files'

/** An encrypted message's files (0.9.2): in this version (1.0.0) nothing sealed is opened, so each is a placeholder. */
export function SealedAttachments({ files }: { files: SealedFile[]; caption?: string; stored?: AttachmentInfo[] }) {
  if (!files.length) return null
  return (
    <div className="flex min-w-0 max-w-full flex-col items-start gap-1.5">
      {files.map((f) => <SealedPlaceholder key={f.id} kind="file" />)}
    </div>
  )
}
