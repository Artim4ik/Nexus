# OpenCode GPT Orchestrator + Blender MCP (Windows)

This integration creates **actual OpenCode CLI sessions** for the NEXUS orchestrator and independently scheduled NEXUS workers. It does not create or send messages in consumer ChatGPT Free browser chats. Tool availability is local to each OpenCode invocation and must be verified in the correct project directory.

## Preflight

In **PowerShell on the user's Windows PC**, open the NEXUS project's Blender working directory:

```powershell
opencode --version
opencode auth list
opencode auth login openai
opencode models openai
```

Use `opencode` interactively to select a GPT model. OpenCode offers ChatGPT Plus/Pro sign-in where supported; a ChatGPT Free plan does not guarantee access. Credentials remain in OpenCode's own store. NEXUS never reads or copies them. Optionally launch NEXUS with `NEXUS_OPENCODE_MODEL=provider/model` to choose a concrete model (otherwise uses project/global OpenCode selection).

## Explicit Blender MCP setup

In Blender: `3D Viewport → N → MCP for Blender → Start MCP Server`. Local endpoint should be `127.0.0.1:9876`. Check:

```powershell
Test-NetConnection 127.0.0.1 -Port 9876
uvx --version
```

Add this under the project's `opencode.json` **without overwriting other project MCP settings**:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "blender": {
      "type": "local",
      "command": ["uvx", "mcp-for-blender"],
      "environment": {
        "BLENDER_HOST": "127.0.0.1",
        "BLENDER_PORT": "9876",
        "BLENDER_MCP_SAFE_MODE": "1"
      }
    }
  }
}
```

Confirm in the same project directory: `opencode mcp list`, then make a **read-only** tool inspection first. Check `tools/list` and then an actual tool call such as scene information (tool names differ across Blender MCP versions). A PowerShell relay proving `Get-Date` works is **not** a Blender MCP connection. Avoid asserting Blender access until the tool list and scene probe are observed.

## NEXUS

Open `Command Center → Choose Master Orchestrator → CLI`. Choose **OpenCode** for `Orchestrator CLI`; optionally choose OpenCode for Research/Implementation/QA roles. `Plan & run agents` produces an approved dependency DAG, then dispatches separate CLI sessions with scoped prompts and evidence. NEXUS uses `opencode run --agent plan` for read-only work, `--agent build` for writable work, without `--auto` or permission bypass. Local project OpenCode MCP settings govern Blender access. Preserve separate Blender collections and versioned .blend backups; read-only planning does not modify Blender. Approval of Blender edits is not implied by submitting the NEXUS plan.

## What this does not do

- Does not launch consumer ChatGPT Free messages through an official API.
- Does not remotely provision OpenCode or authorize Windows prompts.
- Does not prove physical Blender MCP E2E until tests are run on the user machine.
- OpenCode JSON streaming can be incomplete in some versions. NEXUS treats an empty result as failed, never success.
