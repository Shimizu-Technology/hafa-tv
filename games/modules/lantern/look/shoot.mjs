// The studio from the command line:
//   node shoot.mjs at 3000,5600 prefix      the pier at these milliseconds
//   node shoot.mjs try cells.json out.png   any poses, while working on them
import { readFileSync } from 'node:fs'
import { openStudio, save } from './studio.mjs'

async function run({ page }, [job, ...rest]) {
  if (job === 'try') {
    const started = Date.now()
    save(rest[1], await page.run(`pose(${readFileSync(rest[0], 'utf8')})`))
    console.log(`${rest[1]} in ${Date.now() - started} ms`)
  }
  if (job === 'at') {
    const options = JSON.parse(rest[2] ?? '{}')
    if (!await page.run(`open2(${JSON.stringify(options)})`)) throw new Error('no WebGL 2')
    for (const ms of rest[0].split(',').map(Number).sort((a, b) => a - b)) save(`${rest[1]}-${ms}.png`, await page.run(`until(${ms}, ${JSON.stringify(options)})`))
    console.log(JSON.stringify((await page.run('stats()')).look))
  }
}

const jobs = [], t = { after: job => jobs.push(job), diagnostic: console.log }
try {
  const studio = await openStudio(t)
  try { await run(studio, process.argv.slice(2)) } finally { if (studio.said.length) console.log([...new Set(studio.said)].join('\n').slice(0, 4000)) }
} finally { for (const job of jobs.reverse()) await job() }
