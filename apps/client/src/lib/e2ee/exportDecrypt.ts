/*
 * The data export's second file (0.9.18 to 0.10.2): encrypted conversations opened on the device. Encrypted messages
 * aren't in this version (1.0.0): nothing is opened, so there's no second file. The instance's export still lists
 * each encrypted message as encrypted. What's left is the shape Your data still names, answering "nothing to open".
 */
export interface ExportConversation { channelId: string; title: string; group: boolean; with: string[]; count: number; first: string; last: string }
export interface ExportState { conversation: string; doneHere: number; totalHere: number; doneAll: number; totalAll: number }
export interface ExportResult { blob: Blob; conversations: number; messages: number; read: number; unreadable: { title: string; count: number }[]; notShown: { title: string; count: number }[] }

/** No run is ever left partway in this version */
export const pausedRun = async (): Promise<{ done: number; startedAt: string } | null> => null
export const forgetRun = async () => {}
/** Nothing for this device to open */
export const encryptedConversations = async (): Promise<ExportConversation[]> => []
export const decryptConversations = async (_onState: (s: ExportState) => void, _stopped: () => boolean, _instanceName: string): Promise<ExportResult | null> => null
