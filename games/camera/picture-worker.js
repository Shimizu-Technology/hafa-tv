// Makes the TV's small picture out of the camera's. It keeps nothing: the big one is closed here, and the small one
// goes back to the page.
import { drawPicture } from './rotation.mjs'

let canvas = null

onmessage = async ({ data: { picture, number, turn } }) => {
  let jpeg = null
  try {
    const tall = turn ? picture.width >= picture.height : picture.height >= picture.width
    const [width, height] = tall ? [240, 320] : [320, 240]
    if (canvas?.width !== width) canvas = new OffscreenCanvas(width, height)
    // All of it, whatever its shape: the TV hears how wide it was and draws it that way.
    drawPicture(canvas.getContext('2d', { alpha: false }), picture, width, height, turn)
    jpeg = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.55 })
  } catch {
    // Then the TV has the outline alone.
  } finally {
    picture.close()
  }
  postMessage({ number, jpeg })
}
