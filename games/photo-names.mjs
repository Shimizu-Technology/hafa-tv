// What the TV is told about a family photo. The rules name a photo by its ID in the list and say how sharp it
// may be now. On its way to the TV that becomes a made-up name for this round and an address for this one
// picture, both random. The next step's address doesn't exist until the round is there, so nothing the TV was
// sent says where a sharper picture is. The address works for as long as the step is on the TV, also twice.

import { randomBytes } from 'node:crypto'

export const PHOTO_ADDRESS = /^\/photos\/([0-9a-f]{32})$/

export function createPhotoNames(random = () => randomBytes(16).toString('hex')) {
  let shown = null // { id, step, name, file }

  return {
    // The TV's view with those two in place of the photo's ID, or as it is when no family photo is in it.
    rename(view, hasPhotos) {
      const { photoId: id, photoStep: step } = view.panel ?? {}
      if (!hasPhotos || typeof id !== 'string') {
        shown = null
        return view
      }
      if (shown?.id !== id || step < shown.step) shown = { id, step: null, name: random(), file: null }
      if (shown.step !== step) shown = { ...shown, step, file: random() }
      return {
        ...view,
        panel: { ...view.panel, photoId: shown.name },
        photo: { id: shown.name, step, src: `/photos/${shown.file}` },
      }
    },
    find: file => (file === shown?.file ? { id: shown.id, step: shown.step } : null),
  }
}
