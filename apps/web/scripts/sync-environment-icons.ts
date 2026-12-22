import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import process from 'node:process'
import { icons } from '@iconify-json/logos'
import { technologyIcons } from '../../shared/technology-icons'

// Embed only the shared registry's full-color SVG Logos (Gil Barbara, CC0-1.0).
// Commit the generated resources so standalone SwiftPM builds need no JS dependencies.
const directory = new URL('../../macos/Sources/CraftHubMac/Resources/EnvironmentIcons/', import.meta.url)
const check = process.argv.includes('--check')
if (!check)
  await mkdir(directory, { recursive: true })
const existing = new Set((await readdir(directory)).filter(file => file.endsWith('.svg')))
for (const [id, iconId] of Object.entries(technologyIcons)) {
  const [collection, key] = iconId.split(':')
  if (collection !== icons.prefix || !key)
    throw new Error(`Unsupported technology icon: ${iconId}`)
  const icon = icons.icons[key]
  if (!icon)
    throw new Error(`Missing Iconify logo: ${key}`)
  const width = icon.width ?? icons.width ?? 16
  const height = icon.height ?? icons.height ?? 16
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${icon.body}</svg>\n`
  existing.delete(`${id}.svg`)
  const file = new URL(`${id}.svg`, directory)
  if (!check)
    await writeFile(file, svg)
  else if (await readFile(file, 'utf8') !== svg)
    throw new Error(`Stale ${id} logo. Run pnpm icons:environment.`)
}
if (existing.size)
  throw new Error(`Remove unused environment icons: ${[...existing].join(', ')}`)
