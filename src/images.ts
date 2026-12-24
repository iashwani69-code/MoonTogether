import { View } from 'image-size/types/view'
import { GIF } from 'image-size/types/gif'
import { JPG } from 'image-size/types/jpg'
import { PNG } from 'image-size/types/png'
import { WEBP } from 'image-size/types/webp'

// Inspect headers before handing untrusted data to a browser image decoder.
export function acceptImage(uri: string): boolean {
  if (uri.length > 400032) return false
  const match = /^data:image\/(gif|jpeg|png|webp);base64,/.exec(uri)
  if (!match) return false
  try {
    const encoded = uri.slice(match[0].length)
    const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))
    if (bytes.length > 300000) return false
    const view = View.from(bytes)
    const format = { gif: GIF, jpeg: JPG, png: PNG, webp: WEBP }[match[1]]
    if (!format || !format.validate(view)) return false
    const { width, height } = format.calculate(view)
    return (
      width > 0 &&
      height > 0 &&
      width <= 4096 &&
      height <= 4096 &&
      width * height <= 4194304
    )
  } catch {
    return false
  }
}
