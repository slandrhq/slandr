/*
 * Which of a picture's two files the viewer shows (0.10.2, D4). A picture over 1280 px on its long edge is kept with
 * a 1280 px copy (the server's imageEncode), which the grid, chat and the Media view already show, so it is usually
 * in the browser's cache. The viewer opens on that copy and fetches the stored file only when the screen needs more
 * than the copy has: the picture shown over 1.25 times the copy's long edge in device pixels (about 1600). A phone
 * (374 CSS px at 3x = 1122) and a 1080 x 1920 window keep the copy; a large picture on a 2x laptop gets the file.
 * Download and Open the original always give the stored file.
 */

/** The copy's long edge, as the server makes it (imageEncode's PREVIEW_SIDE). */
export const COPY_SIDE = 1280
/** How far past the copy the shown size must go before the stored file is fetched. */
export const PAST_COPY = 1.25

/** The address the viewer opens a picture on: its copy, or the file itself when there's none. */
export const firstUrl = (a: { url: string; previewUrl: string | null }) => a.previewUrl ?? a.url

/**
 * Whether the stored file should replace the copy on screen. `stored`: the picture's long edge as stored (null when
 * unknown); `copy`: the copy's long edge (from the stored size, or the loaded copy's own when that's unknown; null
 * until it's known); `shown`: the long edge on screen in device pixels.
 */
export function needsFile({ stored, copy, shown }: { stored: number | null; copy: number | null; shown: number }): boolean {
  if (!copy || !(shown > 0)) return false
  // The copy is the whole picture: nothing larger to fetch
  if (stored ? stored <= copy : copy < COPY_SIDE) return false
  return shown > copy * PAST_COPY
}

/** The copy's long edge for a picture of a known size: the copy is made only past COPY_SIDE. */
export const copySide = (width: number | null, height: number | null) => {
  const long = Math.max(width ?? 0, height ?? 0)
  return long ? Math.min(long, COPY_SIDE) : null
}

/**
 * The picture's frame in the viewer, sized before anything loads (so it never grows once the picture comes): as large
 * as fits the stage, a size container (`100cqw` less the ← and → buttons, `--viewer-nav`), never past the picture's
 * own size, which is how large the stored file shows. Null for a picture whose size isn't known.
 */
export function frameSize(width: number | null, height: number | null): { aspectRatio: string; width: string } | null {
  if (!width || !height || width < 1 || height < 1) return null
  const ratio = Math.round((width / height) * 10000) / 10000
  return { aspectRatio: `${width} / ${height}`, width: `min(${Math.round(width)}px, 100cqw - var(--viewer-nav, 0px), 100cqh * ${ratio})` }
}
