import { recordRequestError } from './problemDetails'
import { i18n } from './i18n'

const BASE_URL = import.meta.env.VITE_API_URL ?? ''

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    // The whole error body, for routes that say more (a voice refusal's reason)
    public body: Record<string, unknown> = {},
    // A 429's Retry-After, in seconds, when it said one (0.10.0: a background refresh asks once more after it)
    public retryAfter?: number,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

/**
 * (0.10.0 E3-4 fix round 6, R7-S3) A 429 from the instance's ceiling on every request (the account's, `apiAccount`, or an
 * address's), which it says with `code: 'TOO_MANY_REQUESTS'`; any other 429 is one route's own limit
 */
export const accountLimited = (err: unknown): boolean => err instanceof ApiError && err.status === 429 && err.body?.code === 'TOO_MANY_REQUESTS'

// A request came back 401 (authStore sets this: it asks whether the session ended).
let unauthorized: (() => void) | null = null
export const whenUnauthorized = (fn: () => void) => { unauthorized = fn }

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const method = init?.method ?? 'GET'
  // No answer at all, or the server's own failure (a 5xx): kept for Report a problem (0.9.19, part eleven), by route only
  const response = await fetch(`${BASE_URL}${path}`, {
    ...init,
    credentials: 'include',
    // Only declare JSON when there is a JSON body — Fastify rejects an empty
    // body sent with Content-Type: application/json (FST_ERR_CTP_EMPTY_JSON_BODY),
    // and a FormData upload sets its own multipart type.
    headers: {
      // The app's language (0.9.20): the server answers in it, before sign-in too
      'Accept-Language': i18n.language || 'en',
      ...(typeof init?.body === 'string' && { 'Content-Type': 'application/json' }),
      ...init?.headers,
    },
  }).catch((err: unknown) => {
    if (!(err instanceof DOMException && err.name === 'AbortError')) recordRequestError(method, path, null)
    throw err
  })
  if (!response.ok) {
    if (response.status >= 500) recordRequestError(method, path, response.status)
    if (response.status === 401) unauthorized?.()
    // A proxy in front of the API refuses a file that's too large with a page of its own, not JSON.
    const body = await response.json().catch(() => ({ message: response.status === 413 ? i18n.t('That file is too large.') : i18n.t('Unknown error') }))
    const wait = Number(response.headers.get('Retry-After'))
    throw new ApiError(response.status, body.message ?? body.error ?? i18n.t('Request failed'), body, Number.isFinite(wait) && wait > 0 ? wait : undefined)
  }
  // 204 No Content (DELETE routes) has no body to parse.
  if (response.status === 204) return undefined as T
  return response.json()
}

export const api = {
  // (`signal`: 0.10.0 E3-4, the encryption engine's requests made while it holds a lock, which wait at most so long)
  get: <T>(path: string, init?: { signal?: AbortSignal }) => request<T>(path, init),
  // (headers: the sign-up check's answer on the Admins' reset request, 0.10.0 k4c3)
  post: <T>(path: string, body?: unknown, headers?: Record<string, string>, init?: { signal?: AbortSignal }) =>
    request<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body), ...(headers && { headers }), ...init }),
  // A small POST that should still arrive if the page is left or reloaded
  // right after (read receipts, a dismissed tip).
  send: (path: string, body?: unknown) =>
    request<void>(path, { method: 'POST', keepalive: true, body: body === undefined ? undefined : JSON.stringify(body) }),
  patch: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'PATCH', body: body === undefined ? undefined : JSON.stringify(body) }),
  put: <T>(path: string, body?: unknown, init?: { signal?: AbortSignal }) =>
    request<T>(path, { method: 'PUT', body: body === undefined ? undefined : JSON.stringify(body), ...init }),
  delete: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'DELETE', body: body === undefined ? undefined : JSON.stringify(body) }),
  // One image, as multipart form data (field "file")
  upload: <T>(path: string, file: Blob) => {
    const form = new FormData()
    form.append('file', file, 'image.png')
    return request<T>(path, { method: 'POST', body: form })
  },
  // A file with form fields first (0.7.7: an emoji's name); PUT for one that replaces a picture (0.9.19: a badge's)
  uploadForm: <T>(path: string, fields: Record<string, string>, file: Blob, method: 'POST' | 'PUT' = 'POST') => {
    const form = new FormData()
    for (const [k, v] of Object.entries(fields)) form.append(k, v)
    form.append('file', file, file instanceof File ? file.name : 'image')
    return request<T>(path, { method, body: form })
  },
  // An image and where to crop it (0.7.7): the server crops, so animation survives.
  uploadImage: <T>(path: string, image: { file: Blob; crop: { x: number; y: number; w: number; h: number } }) => {
    const form = new FormData()
    form.append('crop', JSON.stringify(image.crop))
    form.append('file', image.file, image.file instanceof File ? image.file.name : 'image')
    return request<T>(path, { method: 'POST', body: form })
  },
}

/**
 * Run a background load whose failure needs no handling: the old data stays
 * on screen. Requests cut off by a reload or sign-out reject too, and would
 * otherwise surface as unhandled rejections.
 */
export function inBackground(promise: Promise<unknown>) {
  promise.catch(() => {})
}
