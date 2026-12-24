# Words and questions for the family games

These files hold everything the four games say or ask. They are written for a
family at a party, from four years old to grandparents.

| File | What is in it |
|---|---|
| `fake.json` | 80 strange but true questions with one blank, for the fake answer game |
| `imposter.json` | 25 groups of 10 everyday words, for the word imposter game |
| `charades.json` | 120 things to act out, 40 `easy`, 40 `middle` and 40 `hard` |
| `likely.json` | 100 "Who's most likely to..." lines |
| `sources.json` | Two web pages for every `fake` question, and the Chamorro words to check |
| `words.mjs` | Reads and checks the files once at start |
| `words.test.mjs` | Tests for the files and the checks |

## Using them

```js
import { loadWords } from './words/words.mjs'

const words = loadWords()
// words.fake.questions[0]    { id, about, question, answer, accept, decoys, sources }
// words.imposter.groups[0]   { name, words }
// words.imposter.pictures    { [word]: artKey } (in games/art/)
// words.charades             { pictures, easy, middle, hard }
// words.likely.lines[0]      { text, kids }
// words.localWords           Chamorro words, with sources and whether they are checked
// words.heldBack             [{ file, game, word, text }], see "Chamorro words"
// words.rejectedWords        [{ file, game, code, reason }]
```

Everything returned is frozen. A game whose file is missing or bad is `null`, and
`rejectedWords` says why. `loadWords` never throws because of a bad file, so the
other games and the server keep going.

If the facts in `sources.json` are bad, only `fake` is left out, because nothing
proves its answers. If its list of Chamorro words is bad or the whole file is
missing, all four games are left out: nobody can tell which words were checked.

Games must take their words from `loadWords()`. A game that reads these files, or
a copy of them, by itself skips the checks and can show an unchecked word.

## Fields

- **`fake`**: `question` has one blank, written `___`. `accept` has two or three
  other ways a player might type the true answer. Put its main word there alone, such
  as "ocean": the game then refuses everything with that word in it. `decoys` has four wrong answers
  for when few people play. `about` is `pacific` (Guam, the Marianas and the wider
  Pacific) or `world`. Compare typed answers with `answerKey(text)`, which ignores
  capitals, accents, plurals and small words such as "the".
- **`imposter`**: the imposter may see the group's `name`, and never the word. The
  file has at least 10 words in each group. A loaded group can have fewer, down to
  5, while some of its words are held back, so use `words.length`. `pictures` maps
  words to SVG names in `games/art/` for children who can't read yet.
- **`charades`**: `pictures` names the SVG pictures in `games/art/` that a
  child who can't read yet can act out.
- **`likely`**: `kids` is `true` when the line also works with children voting.

## Rules for new words

- Limits: question 110 letters, answer and decoy 30, group word 24, thing to act
  60, likely line 80. `words.mjs` has them in `LIMITS`.
- Nothing about how people look, what they earn, drink, believe or weigh, and
  nothing that could start a real argument.
- Everything to act must work standing up in a living room with no props.
- Put no "a" before the blank unless every answer and decoy fits after it.

A new `fake` question also needs these:

1. Open two pages on two different websites that both say it. Don't use a wiki,
   and don't trust your memory.
2. Add both to `facts` in `sources.json` under the question's `id`, with the
   page's title, its address and the date you read it. If the website blocks some
   readers, open the Internet Archive's copy too and put that address in `copy`.
3. Leave it out if it is disputed, sad, likely to change soon, or a claim about a
   private person who is alive.
4. Read each decoy again and make sure it is false.

## Chamorro words

Use only place and food names that English speakers on Guam say every day, spelled
the way the Kumisión i Fino' CHamoru spells them. Each one is in `words` in
`sources.json` with its meaning, the entry in the Kumisión's word finder, and a
second source.

`checkedByGrandparents` stays `false` until a grandparent has read the word and
said yes. Until then the word never reaches a game. `loadWords` leaves out the
word in `imposter`, the whole question in `fake`, and the line in `charades` and
`likely`, and lists them in `heldBack`. Change `false` to `true` and restart the
server, and they appear.

The checker finds a missing mark only by the letters å and ñ. Add other Chamorro
words, such as kelaguen, to the list yourself, spelled as the game spells them.
Capitals, accents, apostrophes and a plural "s" don't matter.
