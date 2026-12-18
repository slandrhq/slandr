/*
 * What a picture is, by its first bytes, before sharp is shown it (0.9.21). libvips picks its loader by the file's own
 * bytes and parses it before Slandr asks what format it was, so a file of any kind it reads (an SVG through librsvg,
 * and every other loader) would be parsed first. Only the formats Slandr keeps as pictures reach sharp; everything else
 * is refused (an avatar, an icon, a poster) or kept as a file without being read (an attachment). serverCard's own
 * SVGs are drawn by Slandr and never pass through here.
 */

const at = (data: Buffer, offset: number, ascii: string) => data.length >= offset + ascii.length && data.toString('latin1', offset, offset + ascii.length) === ascii

/** A JPEG, PNG, GIF or WebP: the pictures avatars, icons, banners, emoji, badges and posters are made from. */
export function webPicture(data: Buffer): 'jpeg' | 'png' | 'gif' | 'webp' | null {
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'jpeg'
  if (data.length >= 8 && data.readUInt32BE(0) === 0x89504e47 && data.readUInt32BE(4) === 0x0d0a1a0a) return 'png'
  if (at(data, 0, 'GIF87a') || at(data, 0, 'GIF89a')) return 'gif'
  if (at(data, 0, 'RIFF') && at(data, 8, 'WEBP')) return 'webp'
  return null
}

/**
 * Any picture an attachment is re-encoded from (imageEncode's IMAGE_FORMATS): those four, a TIFF (BigTIFF too), an ISO
 * media file (HEIF, HEIC, AVIF: an `ftyp` box of a real size first; what's in it is libheif's to say), a JPEG XL and a
 * JPEG 2000.
 */
export function pictureFormat(data: Buffer): string | null {
  const web = webPicture(data)
  if (web) return web
  if (at(data, 0, 'II*\0') || at(data, 0, 'MM\0*') || at(data, 0, 'II+\0') || at(data, 0, 'MM\0+')) return 'tiff'
  // The ftyp box's size a real one's (16 bytes to 4 KB): its first bytes then hold zeros, which libvips' SVG sniff never
  // takes, where a size read from text ('<!--ftyp…') would let an SVG through
  if (data.length >= 16 && at(data, 4, 'ftyp') && data.readUInt32BE(0) >= 16 && data.readUInt32BE(0) <= 4096) return 'heif'
  if ((data.length >= 2 && data[0] === 0xff && data[1] === 0x0a) || (data.length >= 12 && data.readUInt32BE(0) === 12 && at(data, 4, 'JXL \r\n\x87\n'))) return 'jxl'
  if ((data.length >= 4 && data.readUInt32BE(0) === 0xff4fff51) || (data.length >= 12 && data.readUInt32BE(0) === 12 && at(data, 4, 'jP  \r\n\x87\n'))) return 'jp2'
  return null
}
