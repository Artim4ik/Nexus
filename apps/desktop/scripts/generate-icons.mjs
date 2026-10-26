import { PNG } from 'pngjs'
import { writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { execSync } from 'node:child_process'

const BUILD_DIR = join(process.cwd(), 'apps/desktop/build')
mkdirSync(BUILD_DIR, { recursive: true })

/**
 * Render a high-resolution 1024x1024 NEXUS icon
 */
function renderNexusIcon(size) {
  const png = new PNG({ width: size, height: size })
  const cx = size / 2
  const cy = size / 2
  const radius = size * 0.46
  const cornerRadius = size * 0.22

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (size * y + x) << 2

      // Rounded squircle distance
      const dx = Math.abs(x - cx)
      const dy = Math.abs(y - cy)
      const maxD = Math.max(dx, dy)
      const cornerD = Math.hypot(
        Math.max(0, dx - (size / 2 - cornerRadius)),
        Math.max(0, dy - (size / 2 - cornerRadius)),
      )

      const isInside = (dx <= size / 2 - cornerRadius && dy <= size / 2) ||
                       (dy <= size / 2 - cornerRadius && dx <= size / 2) ||
                       cornerD <= cornerRadius

      if (!isInside) {
        png.data[idx + 0] = 0
        png.data[idx + 1] = 0
        png.data[idx + 2] = 0
        png.data[idx + 3] = 0
        continue
      }

      // Base background: dark cyber gradient #0B0F19 to #07090E
      const gradT = (y / size + x / size) * 0.5
      let r = 11 * (1 - gradT * 0.4)
      let g = 15 * (1 - gradT * 0.4)
      let b = 25 * (1 - gradT * 0.3)
      let a = 255

      // Cyber border highlight (outer 3% rim)
      const borderDist = cornerRadius - cornerD
      if (cornerD > 0 && borderDist < size * 0.02) {
        r += 40
        g += 60
        b += 100
      }

      // Normalized coordinates from center (-1 to 1)
      const nx = (x - cx) / (size * 0.38)
      const ny = (y - cy) / (size * 0.38)

      // Hexagonal outer ring
      const q2x = Math.abs(nx)
      const q2y = Math.abs(ny)
      const hexDist = Math.max(q2x * 0.866025 + q2y * 0.5, q2y)
      if (hexDist > 0.82 && hexDist < 0.96) {
        // Glowing cyan/violet border
        const ringAngle = Math.atan2(ny, nx)
        const t = (Math.sin(ringAngle * 2) + 1) * 0.5
        r = Math.min(255, r + 20 + t * 40)
        g = Math.min(255, g + 160 * (1 - t) + 40)
        b = Math.min(255, b + 240)
      }

      // Stylized "N" / Quantum Nexus core:
      // Left vertical pillar: nx between -0.55 and -0.32, ny between -0.65 and 0.65
      const inLeftPillar = nx >= -0.52 && nx <= -0.32 && ny >= -0.62 && ny <= 0.62
      // Right vertical pillar: nx between 0.32 and 0.52, ny between -0.62 and 0.62
      const inRightPillar = nx >= 0.32 && nx <= 0.52 && ny >= -0.62 && ny <= 0.62

      // Diagonal beam connecting left top to right bottom
      // Line: y = m*x -> ny = 1.2 * nx
      const diagDist = Math.abs(ny - 1.2 * nx) / Math.sqrt(1 + 1.2 * 1.2)
      const inDiagonal = diagDist < 0.13 && nx >= -0.45 && nx <= 0.45 && ny >= -0.62 && ny <= 0.62

      if (inLeftPillar || inRightPillar || inDiagonal) {
        // Gradient from bright electric cyan (#00F0FF) on left/top to neon violet (#A855F7) on right/bottom
        const progress = ((nx + 0.5) * 0.5 + (ny + 0.6) * 0.4)
        const pClamped = Math.max(0, Math.min(1, progress))
        
        // Cyan: (0, 240, 255) -> Purple: (168, 85, 247)
        r = Math.round(0 * (1 - pClamped) + 168 * pClamped)
        g = Math.round(240 * (1 - pClamped) + 85 * pClamped)
        b = Math.round(255 * (1 - pClamped) + 247 * pClamped)

        // Specular core along center line of shapes
        let centerHighlight = 0
        if (inLeftPillar) centerHighlight = 1 - Math.abs(nx - (-0.42)) / 0.10
        if (inRightPillar) centerHighlight = 1 - Math.abs(nx - 0.42) / 0.10
        if (inDiagonal) centerHighlight = 1 - diagDist / 0.13
        if (centerHighlight > 0.6) {
          const boost = (centerHighlight - 0.6) / 0.4 * 60
          r = Math.min(255, r + boost)
          g = Math.min(255, g + boost)
          b = Math.min(255, b + boost)
        }
      }

      // Center glowing node (nexus point) at (0, 0)
      const distFromCenter = Math.hypot(nx, ny)
      if (distFromCenter < 0.22) {
        const glow = Math.max(0, 1 - distFromCenter / 0.22)
        r = Math.min(255, Math.round(r + glow * 100))
        g = Math.min(255, Math.round(g + glow * 220))
        b = Math.min(255, Math.round(b + glow * 255))
      }

      png.data[idx + 0] = Math.round(r)
      png.data[idx + 1] = Math.round(g)
      png.data[idx + 2] = Math.round(b)
      png.data[idx + 3] = a
    }
  }

  return PNG.sync.write(png)
}

console.log('Generating NEXUS branding icon assets...')

// 1. Generate 512x512 main icon.png
const png512 = renderNexusIcon(512)
writeFileSync(join(BUILD_DIR, 'icon.png'), png512)
console.log('✓ Created build/icon.png (512x512)')

// 2. Generate Linux icon set in build/icons/
const ICONS_DIR = join(BUILD_DIR, 'icons')
mkdirSync(ICONS_DIR, { recursive: true })
const linuxSizes = [16, 32, 48, 64, 128, 256, 512]
const pngBuffers = new Map()

for (const s of linuxSizes) {
  const buf = renderNexusIcon(s)
  pngBuffers.set(s, buf)
  writeFileSync(join(ICONS_DIR, `${s}x${s}.png`), buf)
}
console.log('✓ Created build/icons/{16..512}.png')

// 3. Generate Windows .ico file with embedded PNG frames
function buildIco(sizes) {
  const count = sizes.length
  // Header: 6 bytes
  // Directory entries: 16 bytes each
  let offset = 6 + count * 16
  const entries = []
  const dataChunks = []

  for (const s of sizes) {
    const pngData = pngBuffers.get(s)
    const entry = Buffer.alloc(16)
    entry.writeUInt8(s >= 256 ? 0 : s, 0) // width (0 = 256)
    entry.writeUInt8(s >= 256 ? 0 : s, 1) // height (0 = 256)
    entry.writeUInt8(0, 2) // color count
    entry.writeUInt8(0, 3) // reserved
    entry.writeUInt16LE(1, 4) // color planes
    entry.writeUInt16LE(32, 6) // bits per pixel
    entry.writeUInt32LE(pngData.length, 8) // image size in bytes
    entry.writeUInt32LE(offset, 12) // offset in file
    entries.push(entry)
    dataChunks.push(pngData)
    offset += pngData.length
  }

  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0) // reserved
  header.writeUInt16LE(1, 2) // type 1 = ICO
  header.writeUInt16LE(count, 4) // number of images

  return Buffer.concat([header, ...entries, ...dataChunks])
}

const icoBuf = buildIco([16, 32, 48, 64, 128, 256])
writeFileSync(join(BUILD_DIR, 'icon.ico'), icoBuf)
console.log('✓ Created build/icon.ico (Windows multi-resolution)')

// 4. Generate macOS .icns using iconutil
const iconsetDir = join(BUILD_DIR, 'icon.iconset')
mkdirSync(iconsetDir, { recursive: true })

const macMap = [
  { file: 'icon_16x16.png', size: 16 },
  { file: 'icon_16x16@2x.png', size: 32 },
  { file: 'icon_32x32.png', size: 32 },
  { file: 'icon_32x32@2x.png', size: 64 },
  { file: 'icon_128x128.png', size: 128 },
  { file: 'icon_128x128@2x.png', size: 256 },
  { file: 'icon_256x256.png', size: 256 },
  { file: 'icon_256x256@2x.png', size: 512 },
  { file: 'icon_512x512.png', size: 512 },
  { file: 'icon_512x512@2x.png', size: 1024 },
]

for (const m of macMap) {
  let buf = pngBuffers.get(m.size)
  if (!buf) {
    buf = renderNexusIcon(m.size)
    pngBuffers.set(m.size, buf)
  }
  writeFileSync(join(iconsetDir, m.file), buf)
}

try {
  execSync(`iconutil -c icns "${iconsetDir}" -o "${join(BUILD_DIR, 'icon.icns')}"`)
  console.log('✓ Created build/icon.icns (macOS Retina bundle)')
  // cleanup iconset
  execSync(`rm -rf "${iconsetDir}"`)
} catch (err) {
  console.warn('iconutil skipped or failed:', err.message)
}

console.log('All NEXUS icon assets successfully generated in apps/desktop/build/')
