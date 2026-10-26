#!/usr/bin/env node
/**
 * NEXUS Flokzy CLI tool.
 *
 * Provides inspection, querying, and knowledge retrieval from Flokzy
 * for developers and AI agents.
 */
import { FlokzyClient, FlokzyApiError } from './client.js'

export interface CliOptions {
  stdout?: (msg: string) => void
  stderr?: (msg: string) => void
  client?: FlokzyClient
}

function priorityToString(priority?: number): string {
  switch (priority) {
    case 1:
      return 'urgent'
    case 2:
      return 'high'
    case 3:
      return 'medium'
    case 4:
      return 'low'
    default:
      return 'none'
  }
}

export function printUsage(out: (msg: string) => void): void {
  out(`
nexus-flokzy — NEXUS × Flokzy Integration CLI

USAGE:
  nexus-flokzy <command> [arguments] [options]

COMMANDS:
  status                                          Check connection, authenticated user, scopes & stats
  projects                                        List all workspace projects with status & progress
  tasks [--project <id>] [--limit <n>]            List workspace tasks (optionally filtered by project)
  knowledge search <query> [--limit <n>]          Search knowledge pages by query string
  knowledge get <idOrSlug>                        Fetch and print full markdown body and metadata
  knowledge context [--project <id>] [--task <id>] Assemble bounded knowledge context for LLM agents

OPTIONS:
  --json                                          Output machine-readable JSON
  --help, -h                                      Show this help message

EXAMPLES:
  nexus-flokzy status
  nexus-flokzy projects
  nexus-flokzy tasks --limit 10
  nexus-flokzy tasks --project 63fe7bd2-0c6a-41ab-99c6-e0a8c454261c
  nexus-flokzy knowledge search "architecture"
  nexus-flokzy knowledge get project-brief
  nexus-flokzy knowledge context --project 63fe7bd2-0c6a-41ab-99c6-e0a8c454261c
`)
}

export async function runCli(argv: string[], options: CliOptions = {}): Promise<number> {
  const out = options.stdout ?? ((msg: string) => process.stdout.write(msg + '\n'))
  const err = options.stderr ?? ((msg: string) => process.stderr.write(msg + '\n'))
  const client = options.client ?? new FlokzyClient()

  const isJson = argv.includes('--json')
  const cleanArgs = argv.filter((a) => a !== '--json')

  const command = cleanArgs[0]?.toLowerCase()

  if (!command || cleanArgs.includes('--help') || cleanArgs.includes('-h') || command === 'help') {
    printUsage(out)
    return 0
  }

  try {
    switch (command) {
      case 'status': {
        const config = client.getConfig()
        const [whoami, projects, knowledgePages] = await Promise.all([
          client.whoami(),
          client.listProjects().catch(() => []),
          client.searchKnowledge('', 1).catch(() => []),
        ])

        if (isJson) {
          out(JSON.stringify({ config, whoami, projectCount: projects.length, knowledgeHits: knowledgePages.length }, null, 2))
          return 0
        }

        const lines = [
          '================================================================================',
          '                         FLOKZY CONNECTION STATUS                               ',
          '================================================================================',
          `Status:       Connected`,
          `User:         ${whoami.name || 'Unknown'} (${whoami.email})`,
          `User ID:      ${whoami.userId}`,
          `Org ID:       ${whoami.organizationId}`,
          `Auth Source:  ${whoami.source || 'api_key'} (credential source: ${config.source || 'manual'})`,
          `API URL:      ${config.baseUrl}`,
          `Web URL:      ${config.webUrl}`,
          `Projects:     ${projects.length} workspace project(s)`,
          `Knowledge:    Ready (${knowledgePages.length} hit probe)`,
          `Scopes:       ${whoami.scopes?.join(', ') || 'none'}`,
          '================================================================================',
        ]
        out(lines.join('\n'))
        return 0
      }

      case 'projects': {
        const projects = await client.listProjects()

        if (isJson) {
          out(JSON.stringify(projects, null, 2))
          return 0
        }

        if (projects.length === 0) {
          out('No projects found.')
          return 0
        }

        const header = `${'ID'.padEnd(38)} ${'NAME'.padEnd(42)} ${'STATUS'.padEnd(14)} PROGRESS`
        out(header)
        out('-'.repeat(header.length + 10))

        for (const p of projects) {
          const total = p.totalTasks || 0
          const completed = p.completedTasks || 0
          const pct = total > 0 ? Math.round((completed / total) * 100) : 0
          const progressStr = total > 0 ? `${completed}/${total} (${pct}%)` : '0/0'

          const idStr = p.id.padEnd(38)
          const nameStr = (p.name.length > 40 ? p.name.slice(0, 37) + '...' : p.name).padEnd(42)
          const statusStr = (p.status || 'unknown').padEnd(14)
          out(`${idStr} ${nameStr} ${statusStr} ${progressStr}`)
        }
        return 0
      }

      case 'tasks': {
        let projectId: string | undefined
        let limit: number | undefined

        for (let i = 1; i < cleanArgs.length; i++) {
          const arg = cleanArgs[i]
          if ((arg === '--project' || arg === '-p') && i + 1 < cleanArgs.length) {
            projectId = cleanArgs[++i]
          } else if ((arg === '--limit' || arg === '-l' || arg === '-n') && i + 1 < cleanArgs.length) {
            const val = cleanArgs[++i]
            if (val) limit = parseInt(val, 10)
          }
        }

        const tasks = await client.listTasks({ projectId, limit })

        if (isJson) {
          out(JSON.stringify(tasks, null, 2))
          return 0
        }

        if (tasks.length === 0) {
          out('No tasks found.')
          return 0
        }

        const header = `${'IDENTIFIER'.padEnd(14)} ${'TITLE'.padEnd(44)} ${'STATUS'.padEnd(14)} ${'PRIORITY'.padEnd(10)} ASSIGNEE`
        out(header)
        out('-'.repeat(header.length + 15))

        for (const t of tasks) {
          const idStr = (t.identifier || t.id).padEnd(14)
          const titleStr = (t.title.length > 42 ? t.title.slice(0, 39) + '...' : t.title).padEnd(44)
          const statusStr = (t.statusCategory || t.statusId || '').padEnd(14)
          const priorityStr = priorityToString(t.priority).padEnd(10)
          const assigneeStr = t.assignee?.name || t.assignee?.email || 'Unassigned'
          out(`${idStr} ${titleStr} ${statusStr} ${priorityStr} ${assigneeStr}`)
        }
        return 0
      }

      case 'knowledge': {
        const subCommand = cleanArgs[1]?.toLowerCase()

        if (subCommand === 'search') {
          const query = cleanArgs[2]
          if (!query) {
            err('Error: search query required. Usage: nexus-flokzy knowledge search <query>')
            return 1
          }

          let limit: number | undefined
          for (let i = 3; i < cleanArgs.length; i++) {
            if ((cleanArgs[i] === '--limit' || cleanArgs[i] === '-l') && i + 1 < cleanArgs.length) {
              const val = cleanArgs[++i]
              if (val) limit = parseInt(val, 10)
            }
          }

          const results = await client.searchKnowledge(query, limit)

          if (isJson) {
            out(JSON.stringify(results, null, 2))
            return 0
          }

          if (results.length === 0) {
            out(`No knowledge pages found matching "${query}".`)
            return 0
          }

          const header = `${'ID'.padEnd(38)} ${'SLUG'.padEnd(28)} ${'TITLE'.padEnd(34)} TAGS`
          out(header)
          out('-'.repeat(header.length + 10))

          for (const item of results) {
            const idStr = item.id.padEnd(38)
            const slugStr = (item.slug || '').slice(0, 26).padEnd(28)
            const titleStr = (item.title.length > 32 ? item.title.slice(0, 29) + '...' : item.title).padEnd(34)
            const tagsStr = item.tags.join(', ') || 'none'
            out(`${idStr} ${slugStr} ${titleStr} ${tagsStr}`)
          }
          return 0
        }

        if (subCommand === 'get') {
          const idOrSlug = cleanArgs[2]
          if (!idOrSlug) {
            err('Error: Page ID or slug required. Usage: nexus-flokzy knowledge get <idOrSlug>')
            return 1
          }

          const detail = await client.getKnowledgePage(idOrSlug)

          if (isJson) {
            out(JSON.stringify(detail, null, 2))
            return 0
          }

          const lines = [
            `# ${detail.page.title}`,
            `ID:       ${detail.page.id}`,
            `Slug:     ${detail.page.slug}`,
            `Status:   ${detail.page.status}`,
            `Version:  ${detail.page.version}`,
            `Tags:     ${detail.page.tags.join(', ') || 'none'}`,
            `Author:   ${detail.page.authorName || 'unknown'}`,
            `Updated:  ${detail.page.updatedAt || 'unknown'}`,
            `URL:      ${detail.page.url || `/app/knowledge?page=${detail.page.id}`}`,
          ]

          if (detail.outgoing && detail.outgoing.length > 0) {
            lines.push('\nOutgoing Relations:')
            for (const edge of detail.outgoing) {
              lines.push(`  - [${edge.kind}] -> ${edge.targetTitle || edge.targetId} (${edge.targetType})`)
            }
          }

          if (detail.backlinks && detail.backlinks.length > 0) {
            lines.push('\nBacklinks:')
            for (const backlink of detail.backlinks) {
              lines.push(`  - [${backlink.kind}] <- ${backlink.sourceTitle || backlink.sourceId}`)
            }
          }

          if (detail.linkedTasks && detail.linkedTasks.length > 0) {
            lines.push('\nLinked Tasks:')
            for (const task of detail.linkedTasks) {
              lines.push(`  - ${task.identifier}: ${task.title} [${task.statusName || task.statusCategory}]`)
            }
          }

          lines.push('\n' + '='.repeat(80))
          lines.push(detail.body)
          lines.push('='.repeat(80))

          out(lines.join('\n'))
          return 0
        }

        if (subCommand === 'context') {
          let project: string | undefined
          let task: string | undefined
          let budget: number | undefined

          for (let i = 2; i < cleanArgs.length; i++) {
            const arg = cleanArgs[i]
            if ((arg === '--project' || arg === '-p') && i + 1 < cleanArgs.length) {
              project = cleanArgs[++i]
            } else if ((arg === '--task' || arg === '-t') && i + 1 < cleanArgs.length) {
              task = cleanArgs[++i]
            } else if (arg === '--budget' && i + 1 < cleanArgs.length) {
              const val = cleanArgs[++i]
              if (val) budget = parseInt(val, 10)
            }
          }

          if (!project && !task) {
            err('Error: Either --project <id> or --task <id> must be specified. Usage: nexus-flokzy knowledge context [--project <id>] [--task <id>]')
            return 1
          }

          const ctx = await client.getKnowledgeContext({ project, task, budget })

          if (isJson) {
            out(JSON.stringify(ctx, null, 2))
            return 0
          }

          const lines = [
            `================================================================================`,
            `KNOWLEDGE CONTEXT: [${ctx.kind}] ${ctx.refTitle} (${ctx.refId})`,
            `Generated: ${ctx.generatedAt || 'now'}`,
            `================================================================================`,
            '',
            `OVERVIEW:`,
            ctx.overview || '(None provided)',
            '',
          ]

          if (ctx.pages && ctx.pages.length > 0) {
            lines.push(`RELEVANT PAGES (${ctx.pages.length}):`)
            for (const p of ctx.pages) {
              lines.push(`  - ${p.title} (${p.id})`)
              if (p.excerpt) {
                lines.push(`    Excerpt: ${p.excerpt.slice(0, 160)}...`)
              }
            }
            lines.push('')
          }

          if (ctx.decisions && ctx.decisions.length > 0) {
            lines.push(`DECISIONS (${ctx.decisions.length}):`)
            for (const d of ctx.decisions) {
              lines.push(`  - ${d.title}: ${d.excerpt}`)
            }
            lines.push('')
          }

          if (ctx.tasks && ctx.tasks.length > 0) {
            lines.push(`LINKED TASKS (${ctx.tasks.length}):`)
            for (const t of ctx.tasks) {
              lines.push(`  - ${t.identifier}: ${t.title} [${t.statusName || t.statusCategory}]`)
            }
            lines.push('')
          }

          if (ctx.knownUncertainties && ctx.knownUncertainties.length > 0) {
            lines.push(`KNOWN UNCERTAINTIES:`)
            for (const u of ctx.knownUncertainties) {
              lines.push(`  - ${u}`)
            }
            lines.push('')
          }

          out(lines.join('\n'))
          return 0
        }

        err(`Error: Unknown knowledge sub-command "${subCommand}". Supported: search, get, context`)
        return 1
      }

      default: {
        err(`Error: Unknown command "${command}". Run "nexus-flokzy --help" for available commands.`)
        return 1
      }
    }
  } catch (caught: unknown) {
    if (caught instanceof FlokzyApiError) {
      err(`Flokzy API Error [${caught.status}]: ${caught.detail}`)
      return 1
    }
    const message = caught instanceof Error ? caught.message : String(caught)
    err(`Error: ${message}`)
    return 1
  }
}

// When invoked directly from node / tsx
if (typeof process !== 'undefined' && process.argv && process.argv[1]) {
  const isDirectRun =
    process.argv[1].endsWith('cli.ts') ||
    process.argv[1].endsWith('cli.js') ||
    process.argv[1].endsWith('nexus-flokzy')
  if (isDirectRun) {
    runCli(process.argv.slice(2)).then((code) => {
      if (code !== 0) {
        process.exit(code)
      }
    })
  }
}
