import { describe, expect, it, vi } from 'vitest'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { HarnessObservability, type HarnessObservabilityProps } from '../src/components/HarnessObservability.js'

const render = (props: HarnessObservabilityProps = {}) =>
  renderToStaticMarkup(createElement(HarnessObservability, props))

describe('HarnessObservability', () => {
  it('renders accessible empty dashboard and unavailable controls', () => {
    const html = render()
    expect(html).toContain('aria-label="Harness observability"')
    expect(html).toContain('No workers to display.')
    expect(html).toContain('No provider telemetry available.')
    expect(html).toContain('No log entries yet.')
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Pause harness<\/button>/)
    expect(html).toContain('Total: 0')
  })

  it('shows loading and error states accessibly', () => {
    const html = render({ loading: true, error: 'Connection lost' })
    expect(html).toContain('role="status"')
    expect(html).toContain('role="alert"')
    expect(html).toContain('Connection lost')
  })

  it('counts workers, tracks DAG edges, locks, providers, logs and evidence', () => {
    const html = render({
      workers: [
        { id: 'a', label: 'Research', status: 'done' },
        { id: 'b', label: 'Implementation', status: 'running', provider: 'Codex',
          dependsOn: ['a', 'external-id'], resourceLocks: ['src/ui'], attempts: 2,
          evidence: [{ label: 'Test report', url: 'https://example.test/report', verdict: 'PASS' }] },
        { id: 'c', label: 'QA', status: 'queued', dependsOn: ['b'] },
      ],
      providers: [{ id: 'codex', label: 'Codex CLI', active: 1, capacity: 3, health: 'healthy' }],
      logs: [{ id: 'l1', timestamp: '12:00', message: 'worker started', workerId: 'b' }],
    })
    expect(html).toContain('Total: 3')
    expect(html).toContain('Running: 1')
    expect(html).toContain('Done: 1')
    expect(html).toContain('Queued: 1')
    expect(html).toContain('Waiting or blocked: 1')
    expect(html).toContain('Provider slots: 1/3')
    expect(html).toContain('external-id (external)')
    expect(html).toContain('src/ui')
    expect(html).toContain('Test report')
    expect(html).toContain('noopener noreferrer')
    expect(html).toContain('worker started')
    expect(html).toContain('12:00')
  })

  it('escapes telemetry and ignores unsafe evidence hyperlinks', () => {
    const html = render({
      workers: [{ id: '1', label: '<script>alert(1)</script>', status: 'failed',
        evidence: [{ label: 'unsafe', url: 'javascript:alert(1)' }] }],
      logs: [{ id: 'log', timestamp: 'now', message: '<img src=x>' }],
    })
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('href="javascript:')
    expect(html).not.toContain('<img src=x>')
    expect(html).toContain('&lt;img')
  })

  it('wires pause and resume callbacks without executing them on render', () => {
    const pause = vi.fn()
    const resume = vi.fn()
    const paused = HarnessObservability({ paused: true, onResume: resume, onPause: pause }) as ReactElement
    const active = HarnessObservability({ paused: false, onResume: resume, onPause: pause }) as ReactElement
    function findButton(element: ReactElement, label: string): ReactElement | undefined {
      const children = (element.props as { children?: unknown }).children
      const inspect = (node: unknown): ReactElement | undefined => {
        if (Array.isArray(node)) return node.map(inspect).find(Boolean)
        if (!node || typeof node !== 'object' || !('props' in node)) return undefined
        const item = node as ReactElement<{ children?: unknown; onClick?: () => void }>
        if (item.type === 'button' && item.props.children === label) return item
        return inspect(item.props.children)
      }
      return inspect(children)
    }
    const resumeButton = findButton(paused, 'Resume harness')
    const pauseButton = findButton(active, 'Pause harness')
    expect(resumeButton).toBeDefined()
    expect(pauseButton).toBeDefined()
    expect(pause).not.toHaveBeenCalled()
    expect(resume).not.toHaveBeenCalled()
    ;(pauseButton!.props as { onClick: () => void }).onClick()
    ;(resumeButton!.props as { onClick: () => void }).onClick()
    expect(pause).toHaveBeenCalledOnce()
    expect(resume).toHaveBeenCalledOnce()
  })

  it('represents 200 logical workers without limiting render capacity', () => {
    const html = render({ workers: Array.from({ length: 200 }, (_, i) =>
      ({ id: String(i), label: 'Worker ' + i, status: 'queued' as const })) })
    expect(html).toContain('Total: 200')
    expect(html).toContain('Queued: 200')
    expect(html).toContain('Worker 199')
  })
})
