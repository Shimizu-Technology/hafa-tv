// The photos among what was dropped on the page, also from folders. From a folder only what looks like a photo or a
// video comes along: a phone's or a Mac's folder also holds other files, which nobody wants to hear about.
// It has to be called within the drop, for the browser forgets what was dropped right after.
//   files      what can be sent
//   unopened   how many folders or files couldn't be opened
const LOOKS_LIKE_PHOTO = /\.(?:jpe?g|png|webp|hei[cf]|gif|avif|tiff?|bmp|dng|cr[23]|nef|arw|raf|mov|mp4|m4v|3gp)$/i
const isWanted = file => (/^(?:image|video)\//.test(file.type) && file.type !== 'image/svg+xml') || LOOKS_LIKE_PHOTO.test(file.name)

// A phone may let go of a chosen photo's file after a while, and a folder can't be read as a file.
export async function canRead(file) {
  if (!file.slice) return true
  try {
    await file.slice(0, 1).arrayBuffer()
    return true
  } catch { return false }
}

export async function droppedPhotos(data) {
  const found = Array.from(data.items ?? []).filter(item => item.kind === 'file')
    .map(item => ({ entry: item.webkitGetAsEntry?.(), file: item.getAsFile?.() }))
  if (!found.length) found.push(...Array.from(data.files, file => ({ file })))
  const files = []
  let unopened = 0

  async function open(folder) {
    try {
      const reader = folder.createReader()
      const inside = []
      for (;;) { // It gives a part at a time, and an empty one at the end.
        const part = await new Promise((resolve, reject) => reader.readEntries(resolve, reject))
        if (!part.length) break
        inside.push(...part)
      }
      inside.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))
      for (const entry of inside) {
        if (entry.name.startsWith('.')) continue // Hidden, such as an app's own small copies.
        if (entry.isDirectory) await open(entry)
        else {
          const file = await new Promise((resolve, reject) => entry.file(resolve, reject)).catch(() => null)
          if (!file) unopened++
          else if (isWanted(file)) files.push(file)
        }
      }
    } catch { unopened++ }
  }

  for (const { entry, file } of found) {
    if (entry?.isDirectory) await open(entry)
    else if (file && (entry || await canRead(file))) files.push(file)
    else unopened++
  }
  return { files, unopened }
}
