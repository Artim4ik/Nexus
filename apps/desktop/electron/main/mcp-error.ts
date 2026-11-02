/**
 * Diagnostic messages for stdio MCP child process failures.
 * A subprocess may print credentials, private paths or arbitrary text to stderr.
 * Do not echo those bytes directly into the NEXUS renderer.
 */
export function describeNexusMcpFailure(error: unknown, stderr = ''): string {
  const combined = String(error instanceof Error ? error.message : error) + '\n' + stderr
  if (/ELECTRON_RUN_AS_NODE|NEXUS_KNOWLEDGE_DB|NEXUS_WORKSPACE_ID.*required/i.test(combined)) {
    return 'NEXUS MCP launcher environment is missing; restart NEXUS and re-register its MCP client.'
  }
  if (/ERR_DLOPEN_FAILED|NODE_MODULE_VERSION|was compiled against a different Node|not a valid Win32 application|better_sqlite3\.node/i.test(combined)) {
    return 'NEXUS MCP native SQLite binding failed to load; reinstall the latest matching Windows build.'
  }
  if (/Cannot find module|ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND/i.test(combined)) {
    return 'NEXUS MCP server dependency or built entry is missing; reinstall a complete NEXUS build.'
  }
  if (/SQLITE_CANTOPEN|unable to open database file|readonly database/i.test(combined)) {
    return 'NEXUS MCP cannot open its local knowledge database; check the NEXUS user-data folder permissions.'
  }
  if (/ENOENT|not found|spawn /i.test(combined)) {
    return 'NEXUS MCP launcher or resource cannot be found; check the installed app and restart.'
  }
  if (/Connection closed|MCP server exited|transport closed/i.test(combined)) {
    return 'NEXUS MCP subprocess closed before responding; check the installed build and native dependencies.'
  }
  return 'NEXUS MCP startup/handshake failed; check the installed build, local app logs and file permissions.'
}
