import type { AttachmentInfo } from '@slandr/shared'

/*
 * Files in an encrypted conversation (0.9.2 to 0.10.2) were sealed on the device. Encrypted messages aren't in this
 * version (1.0.0): nothing is sealed here and nothing sealed is opened, so a sealed file shows as a placeholder
 * (components/e2ee/SealedAttachments.tsx). What's left is the shape the screens and the message store still name.
 */

/** A sealed file as an encrypted message carried it. */
export interface SealedFile {
  /** The attachment on the server that holds it */
  id: string
  key: string
  name: string
  type: string
  bytes: number
  width?: number
  height?: number
}

/** What this device sealed and uploaded, by attachment: always empty in this version. */
export const sealedUploads = new Map<string, SealedFile>()

/** Never called in this version (the send gate never says sealed): refused, so nothing goes up sealed or in the clear by it. */
export async function uploadSealed(_channelId: string, _file: File, _onProgress: (done: number) => void, _signal?: AbortSignal): Promise<AttachmentInfo> {
  throw new Error('Encrypted files aren’t in this version of Slandr.') // i18n-english: never shown: the send gate never asks for one
}
