import { photoImagePath } from './photo-changes.js'
import { showingAlbumsText } from './photos-page.js'

// What's on the TV now, as a picture with a line of words: big on Home, small at the foot of the side column.
// update(news) takes what the frame knows (control.js, `news`). The list of photos says which ones the TV shows.
// `thumb()` says whether the small file is enough, such as over mobile data.
export function liveCard({ node, small = false, thumb = () => small }) {
  const element = node('figure', '', 'live' + (small ? ' live-small' : ''))
  const picture = node('div', '', 'live-picture')
  const caption = node('figcaption', '', 'live-words')
  const title = node('strong')
  const line = node('span', '', 'details')
  caption.append(title, line)
  element.append(picture, caption)
  let drawn = ''

  function say(words, more) {
    if (title.textContent !== words) title.textContent = words
    if (line.textContent !== more) line.textContent = more
    line.hidden = !more
  }

  function update({ list, failed }) {
    const photos = failed || !list ? [] : list.shown.filter(photo => photo.onTV)
    if (!list && !failed) say('Looking at the TV…', '')
    else if (failed) say('Can’t see the TV right now', small ? '' : failed.reason ?? 'It shows here again by itself.')
    else if (!photos.length) say('No photo on the TV right now', '')
    else say('On the TV now', whatPlays(list))
    const paths = photos.map(photo => photoImagePath(photo, thumb() ? 'thumb' : 'full'))
    if (paths.join() === drawn) return
    drawn = paths.join()
    // Two upright photos share the TV.
    picture.replaceChildren(...paths.map((path, index) => {
      const image = node('img')
      image.alt = index ? '' : 'The photo on the TV now'
      image.src = path
      return image
    }))
  }

  return { element, update }
}

export function whatPlays(list) {
  return list?.choice?.mode === 'albums' ? showingAlbumsText(list) ?? 'Chosen albums' : 'All photos'
}
