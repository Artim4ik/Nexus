/**
 * Viral TikTok & Shorts Video Templates, Moment Scoring & Non-Destructive Revisions.
 *
 * Implements:
 * 1. "TikTok Hook (3s hook + 3 highlights + CTA)"
 * 2. "Update Trailer (30s rapid-fire action)"
 * 3. "Meme Edit (punch-in zoom + freeze frame + slow-mo)"
 * 4. Moment & Virality Scoring (0-100) combining motion & audio loudness.
 * 5. Non-destructive revision history with Undo.
 */
import { randomUUID } from 'node:crypto'
import type { TimelineClip, VideoAsset, VideoProject, SceneBoundary, ProjectRevision, CaptionCue } from '@nexus/shared'

export type ViralTemplateType = 'tiktok_hook' | 'trailer_30s' | 'meme_edit'

export interface ScoredMoment {
  startSec: number
  endSec: number
  viralityScore: number // 0..100
  reason: string
}

/**
 * Score timeline moments based on visual scene transitions and audio action peaks.
 */
export function scoreMoments(
  scenes: SceneBoundary[],
  loudnessPeaks: number[],
  assetDurationSec: number,
): ScoredMoment[] {
  if (scenes.length === 0) {
    // Generate fallback candidate segments every 4 seconds
    const moments: ScoredMoment[] = []
    for (let t = 0; t < assetDurationSec; t += 4) {
      const end = Math.min(t + 4, assetDurationSec)
      if (end - t < 1) continue
      moments.push({
        startSec: t,
        endSec: end,
        viralityScore: 50,
        reason: 'Interval candidate',
      })
    }
    return moments
  }

  return scenes.map((s) => {
    let score = Math.round(s.score * 50) // Scene change motion component: 0..50

    // Count loudness peaks inside or near this scene
    const peaksInside = loudnessPeaks.filter((p) => p >= s.startSec - 0.2 && p <= s.endSec + 0.2).length
    score += Math.min(50, peaksInside * 15) // Loudness component: 0..50

    // Penalize scenes that are too short (< 0.8s) or too long (> 8s)
    const dur = s.endSec - s.startSec
    if (dur < 0.8) score = Math.max(10, score - 20)
    if (dur > 8) score = Math.max(15, score - 15)

    const finalScore = Math.max(1, Math.min(100, score))
    return {
      startSec: s.startSec,
      endSec: s.endSec,
      viralityScore: finalScore,
      reason: peaksInside > 0 ? `Loudness peak + motion (${peaksInside} sound spikes)` : 'Visual motion transition',
    }
  }).sort((a, b) => b.viralityScore - a.viralityScore)
}

/**
 * Snapshot current timeline into revision history before non-destructive edits.
 */
export function recordRevision(project: VideoProject, label: string): VideoProject {
  const rev: ProjectRevision = {
    id: randomUUID(),
    label,
    timestamp: new Date().toISOString(),
    clips: JSON.parse(JSON.stringify(project.clips)),
  }
  return {
    ...project,
    revisions: [rev, ...(project.revisions || [])].slice(0, 10), // keep last 10
  }
}

/**
 * Revert project timeline to a previous revision.
 */
export function revertRevision(project: VideoProject, revisionId: string): VideoProject {
  const target = project.revisions?.find((r) => r.id === revisionId)
  if (!target) return project

  const savedRevision = recordRevision(project, `Before undo to "${target.label}"`)
  return {
    ...savedRevision,
    clips: JSON.parse(JSON.stringify(target.clips)),
    updatedAt: new Date().toISOString(),
  }
}

/**
 * Apply viral templates non-destructively to a project.
 */
export function applyTemplate(
  project: VideoProject,
  assets: Map<string, VideoAsset>,
  template: ViralTemplateType,
  loudnessPeaks: number[] = [],
): { project: VideoProject; note: string } {
  const primaryAssetId = project.assetIds[0]
  const asset = primaryAssetId ? assets.get(primaryAssetId) : undefined
  if (!primaryAssetId || !asset) {
    throw new Error('Project has no video footage')
  }

  // 1. Snapshot revision before modification
  let working = recordRevision(project, `Before template: ${template}`)

  const scored = scoreMoments(project.scenes, loudnessPeaks, asset.durationSec)
  const newClips: TimelineClip[] = []
  const newCaptions: CaptionCue[] = [...project.captions]

  if (template === 'tiktok_hook') {
    // 3s Hook + 3 Highlights + CTA
    const hookCandidate = scored[0] ?? { startSec: 0, endSec: 3, viralityScore: 90 }
    const hookStart = hookCandidate.startSec
    const hookEnd = Math.min(hookStart + 3, asset.durationSec)

    newClips.push({
      id: randomUUID(),
      assetId: primaryAssetId,
      startSec: Number(hookStart.toFixed(3)),
      endSec: Number(hookEnd.toFixed(3)),
      kind: 'highlight' as const,
      zoom: 1.35, // High impact opening punch-in
      viralityScore: hookCandidate.viralityScore,
      label: '3s Hook',
    })

    // Next 3 distinct highlights
    const remaining = scored.filter(
      (m) => Math.abs(m.startSec - hookStart) > 2,
    ).slice(0, 3)

    let clipTime = hookEnd - hookStart
    for (let i = 0; i < remaining.length; i++) {
      const m = remaining[i]!
      const start = m.startSec
      const end = Math.min(start + 4.5, asset.durationSec)
      newClips.push({
        id: randomUUID(),
        assetId: primaryAssetId,
        startSec: Number(start.toFixed(3)),
        endSec: Number(end.toFixed(3)),
        kind: 'highlight' as const,
        zoom: i % 2 === 1 ? 1.2 : 1.0,
        viralityScore: m.viralityScore,
        label: `Highlight #${i + 1}`,
      })
      clipTime += end - start
    }

    // Add CTA outro caption
    newCaptions.push({
      id: randomUUID(),
      startSec: Math.max(0, clipTime - 2.5),
      endSec: clipTime,
      text: 'FOLLOW FOR PART 2! 🚀',
      style: 'pop',
    })

    working = {
      ...working,
      clips: newClips,
      captions: newCaptions,
      exportFormat: 'tiktok',
      appliedTemplate: 'tiktok_hook',
      updatedAt: new Date().toISOString(),
    }

    return { project: working, note: `Применён шаблон «TikTok Hook»: хук 3 сек с зумом ×1.35 + 3 хайлайта + CTA (${newClips.length} клипов, ~${clipTime.toFixed(1)}с)` }
  }

  if (template === 'trailer_30s') {
    // High-tempo 30s trailer
    let totalSec = 0
    let idx = 0
    const zooms = [1.0, 1.25, 1.0, 1.3, 1.15, 1.35]

    for (const m of scored) {
      if (totalSec >= 29) break
      const dur = Math.min(2.5, Math.max(1.5, m.endSec - m.startSec))
      const end = Math.min(m.startSec + dur, asset.durationSec)

      newClips.push({
        id: randomUUID(),
        assetId: primaryAssetId,
        startSec: Number(m.startSec.toFixed(3)),
        endSec: Number(end.toFixed(3)),
        kind: 'highlight' as const,
        zoom: zooms[idx % zooms.length]!,
        viralityScore: m.viralityScore,
        label: `Action Beat #${idx + 1}`,
      })

      totalSec += end - m.startSec
      idx++
    }

    newCaptions.push({
      id: randomUUID(),
      startSec: Math.max(0, totalSec - 3),
      endSec: totalSec,
      text: 'PLAY NOW ON ROBLOX! 🎮',
      style: 'pop',
    })

    working = {
      ...working,
      clips: newClips,
      captions: newCaptions,
      exportFormat: 'shorts',
      appliedTemplate: 'trailer_30s',
      updatedAt: new Date().toISOString(),
    }

    return { project: working, note: `Применён шаблон «Update Trailer 30s»: динамичный монтаж из ${newClips.length} клипов с битом (~${totalSec.toFixed(1)}с)` }
  }

  if (template === 'meme_edit') {
    // Meme edit: punch-in zoom + freeze frame / slow-mo on loudest peak
    const topMoment = scored[0] ?? { startSec: 0, endSec: 4, viralityScore: 99 }
    const start = topMoment.startSec
    const mid = start + Math.min(2.0, (topMoment.endSec - start) / 2)
    const end = Math.min(start + 4.5, asset.durationSec)

    // Segment 1: normal speed leading in
    newClips.push({
      id: randomUUID(),
      assetId: primaryAssetId,
      startSec: Number(start.toFixed(3)),
      endSec: Number(mid.toFixed(3)),
      kind: 'keep' as const,
      zoom: 1.0,
      viralityScore: topMoment.viralityScore,
      label: 'Setup',
    })

    // Segment 2: intense punch-in slow-mo reaction
    newClips.push({
      id: randomUUID(),
      assetId: primaryAssetId,
      startSec: Number(mid.toFixed(3)),
      endSec: Number(end.toFixed(3)),
      kind: 'highlight' as const,
      zoom: 1.5, // Extreme punch-in
      speed: 0.5, // Slow-mo
      effect: 'shake',
      viralityScore: 100,
      label: 'Meme Punchline',
    })

    newCaptions.push({
      id: randomUUID(),
      startSec: mid,
      endSec: end,
      text: 'BRUH MOMENT 💀',
      style: 'pop',
    })

    working = {
      ...working,
      clips: newClips,
      captions: newCaptions,
      exportFormat: 'tiktok',
      appliedTemplate: 'meme_edit',
      updatedAt: new Date().toISOString(),
    }

    return { project: working, note: `Применён шаблон «Meme Edit»: зум ×1.5, замедление 0.5× и эффект шейка на пиковом моменте` }
  }

  return { project: working, note: 'Неизвестный шаблон' }
}
