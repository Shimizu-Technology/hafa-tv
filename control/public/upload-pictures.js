// The small pictures of photos that were just chosen, made on the phone from the photos themselves. There may be
// hundreds of big ones, so only what somebody looks at is made, two at a time, and only the small result is kept.
//   of(id, file)   an <img> for that photo. The same one each time, so moving it never makes it flicker.
//   forget(id)     lets go of it, and clear() of all
// An image without a picture says so: `dataset.none` is there when the browser can't open the photo.
const SIDE = 240
const MOST_AT_ONCE = 2

export function chosenPictures({ node }) {
  const pictures = new Map() // By photo: { image, file, wanted, made, url }
  let working = 0
  const seen = typeof IntersectionObserver === 'function' ? new IntersectionObserver(changes => {
    for (const { target, isIntersecting } of changes) {
      const picture = pictures.get(target.dataset.photo)
      if (picture) picture.wanted = isIntersecting
    }
    makeNext()
  }, { rootMargin: '300px' }) : null

  function makeNext() {
    while (working < MOST_AT_ONCE) {
      const next = [...pictures.values()].find(picture => picture.wanted && !picture.made)
      if (!next) return
      next.made = true
      working++
      void make(next.file).catch(() => null).then(blob => {
        working--
        if (![...pictures.values()].includes(next)) return makeNext()
        if (blob) next.image.src = next.url = URL.createObjectURL(blob)
        else next.image.dataset.none = ''
        next.file = null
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
    if (picture.url) URL.revokeObjectURL(picture.url)
  }

  return {
    of(id, file) {
      if (!pictures.has(id)) {
        const image = node('img')
        image.alt = ''
        image.dataset.photo = id
        pictures.set(id, { image, file })
        seen?.observe(image)
      }
      return pictures.get(id).image
    },
    forget,
    clear() { for (const id of [...pictures.keys()]) forget(id) }
  }
}
