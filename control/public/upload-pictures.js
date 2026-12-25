// The small pictures of photos that were just chosen, made on the phone from the photos themselves. There may be
// hundreds of big ones, so only what somebody looks at is made, two at a time, and kept while it's near the screen.
//   of(id, file)   an <img> for that photo, or null when it isn't a kind of photo we know. The same one each time, so
//                  moving it never makes it flicker.
//   forget(id)     lets go of it, and clear() of all
// When the browser can't open the photo, `none(image)` puts something else in its place.
// The file itself is never shown: opened on its own it would be a page of Hafa TV's, and a drawing (SVG) can hold a script.
const PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'])
const SIDE = 240
const MOST_AT_ONCE = 2

export function chosenPictures({ node, none }) {
  const pictures = new Map() // By photo: { image, file, wanted, made, url }
  let working = 0
  const seen = typeof IntersectionObserver === 'function' ? new IntersectionObserver(changes => {
    for (const { target, isIntersecting } of changes) {
      const picture = pictures.get(target.dataset.photo)
      if (!picture) continue
      picture.wanted = isIntersecting
      if (!isIntersecting) letGo(picture) // It's made again when somebody comes back to it.
    }
    makeNext()
  }, { rootMargin: '600px' }) : null

  function letGo(picture) {
    if (!picture.url) return
    URL.revokeObjectURL(picture.url)
    picture.image.removeAttribute('src')
    picture.url = undefined
    picture.made = false
  }

  function makeNext() {
    while (working < MOST_AT_ONCE) {
      const next = [...pictures.values()].find(picture => picture.wanted && !picture.made)
      if (!next) return
      next.made = true
      working++
      void make(next.file).catch(() => null).then(blob => {
        working--
        if (![...pictures.values()].includes(next)) return makeNext()
        if (blob && !next.wanted) next.made = false // Gone from the screen meanwhile.
        else if (blob) next.image.src = next.url = URL.createObjectURL(blob)
        else {
          next.none = true
          none(next.image)
        }
        makeNext()
      })
    }
  }

  async function make(file) {
    // Some browsers don't know the size yet that it should have.
    const whole = await createImageBitmap(file, { resizeWidth: SIDE * 2, resizeQuality: 'medium' }).catch(() => createImageBitmap(file))
    const canvas = node('canvas')
    canvas.width = canvas.height = SIDE
    const side = Math.min(whole.width, whole.height)
    canvas.getContext('2d').drawImage(whole, (whole.width - side) / 2, (whole.height - side) / 2, side, side, 0, 0, SIDE, SIDE)
    whole.close?.()
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', .75))
    canvas.width = canvas.height = 0 // A phone keeps the memory of a canvas for a while otherwise.
    return blob
  }

  function forget(id) {
    const picture = pictures.get(id)
    if (!picture) return
    pictures.delete(id)
    seen?.unobserve(picture.image)
    letGo(picture)
  }

  return {
    of(id, file) {
      if (!PHOTO_TYPES.has(file.type)) return null
      if (!pictures.has(id)) {
        const image = node('img')
        image.alt = ''
        image.dataset.photo = id
        pictures.set(id, { image, file })
        seen?.observe(image)
      }
      const picture = pictures.get(id)
      return picture.none ? null : picture.image
    },
    forget,
    clear() { for (const id of [...pictures.keys()]) forget(id) }
  }
}
