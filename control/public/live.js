import { photoImagePath } from './photo-changes.js'
import { showingAlbumsText } from './photos-page.js'

// Where the live picture gets its news. The frame asks this address again and again while the picture shows (`pulse`
// in control.js), and keeps what `hear` makes of the answer for all screens. `playing` reads it back.
export const liveNews = {
  path: '/api/photos',
  hear: list => ({ list }),
  playing: ({ list }) => list && { photos: list.shown.filter(photo => photo.onTV), words: whatPlays(list) }
}

// What's on the TV now, as a picture with a line of words: big on Home, small at the foot of the side column.
// update(news) takes what the frame knows (control.js, `news`). `failed` is why there's nothing newer.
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

  function update(news) {
    const { failed } = news
    const now = failed ? null : liveNews.playing(news)
    const photos = now?.photos ?? []
    if (!now && !failed) say('Looking at the TV…', '')
    else if (failed) say('Can’t see the TV right now', small ? '' : failed.reason ?? 'It shows here again by itself.')
    else if (!photos.length) say('No photo on the TV right now', '')
    else say('On the TV now', now.words)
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
