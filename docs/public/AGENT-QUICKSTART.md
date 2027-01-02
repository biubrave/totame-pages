# Use TOTAME as an agent tool

TOTAME compares expected and observed statuses in the anonymised CSV you supply.
It does not query a CRM or establish that a write happened independently. Start
with the synthetic sample. Obtain the user's authorisation before sending their
own anonymised CSV to the public HTTPS API.

## Choose the connection your host supports

| Host | Connection | Current boundary |
| --- | --- | --- |
| Codex local app/CLI | Local stdio MCP or the [local plugin](https://github.com/biubrave/totame-mcp/tree/main/plugin) | Needs uv/uvx and a local Python runtime |
| VS Code with MCP support | Local stdio MCP | Uses `servers`, not Claude/Cursor's `mcpServers` key |
| Claude Desktop / Cursor | Local stdio MCP | [Pinned macOS/Linux/Windows examples](https://github.com/biubrave/totame-mcp#readme) |
| Claude Code | Native local plugin or direct stdio MCP | [TOTAME repository marketplace](https://github.com/biubrave/totame-mcp/tree/main/plugin#claude-code); needs uv/uvx |
| An agent runtime with a local MCP client | Start the pinned stdio process | Discover and call the three public tools |
| A server-side HTTP tool | HTTPS multipart request | Use the [OpenAPI contract](openapi.json) and [request examples](QUICKSTART.md#2-call-the-https-api-with-curl) |
| ChatGPT cloud / Responses API remote MCP tool | A hosted remote MCP server, or a separately configured supported secure tunnel | No hosted MCP URL or verified tunnel is provided by this package |

The source plugin catalog is separate from official directory review. A local
installation alone does not make a stdio process available to a cloud or mobile host.
Do not register `https://api.totame.com/api/v1/audits` as a remote MCP URL.
OpenAI documents secure tunnels for local/private MCP servers; connecting one
is a separate host setup and is not an automatic feature of this source package.

## Codex direct MCP

Install uv and confirm `uvx --version` works. Add the server with the CLI:

```sh
codex mcp add totame-lead-outcome-audit -- uvx totame-lead-outcome-audit-mcp@0.1.6
codex mcp list
```

The equivalent entry in the Codex MCP configuration is TOML:

```toml
[mcp_servers.totame-lead-outcome-audit]
command = "uvx"
args = ["totame-lead-outcome-audit-mcp@0.1.6"]
```

Use the absolute path to `uvx` if a GUI host cannot find it. In a Windows client,
use the [Windows launcher example](https://github.com/biubrave/totame-mcp#claude-desktop-and-cursor-configuration)
and the host's own configuration format. Choose either this direct MCP entry
or the local plugin to avoid duplicate tool names.

## Claude Code plugin

Install uv and confirm `uvx --version` works, then run:

```sh
claude plugin marketplace add biubrave/totame-mcp
claude plugin install totame-lead-outcome-audit@totame-tools
```

Restart Claude Code and inspect `/mcp`. After trusting your working directory,
check the plugin's connection and ask it to run the synthetic TOTAME sample.
The plugin includes `/totame-lead-outcome-audit:lead-outcome-audit` and reuses
the pinned MCP 0.1.6 configuration. Choose the plugin or a direct registration
to avoid duplicate tools. This is TOTAME's source marketplace, not an official
Anthropic directory approval. Claude Desktop uses the separate configuration
linked above.

## VS Code MCP

Merge this entry into `.vscode/mcp.json`; review the trust/start prompt:

```json
{
  "servers": {
    "totame-lead-outcome-audit": {
      "type": "stdio",
      "command": "uvx",
      "args": ["totame-lead-outcome-audit-mcp@0.1.6"]
    }
  }
}
```

The first launch may download Python or the package. The wrapper's
`--self-check` diagnoses the installed process without an API call; do not put
that flag in MCP configuration because it exits instead of serving tools.

## Verify the useful behaviour

1. Discover `totame_health`, `totame_sample_audit` and `totame_audit_csv`.
2. Call `totame_health` with `{}` to check current API health and engine version.
3. Call `totame_sample_audit` with `{}`. Its two synthetic rows yield one received
   observation and one declared missing observation with an unconfirmed
   notification. The browser sample has 12 rows and is a different fixture.
4. Inspect `isError`. Decode `structuredContent`, or the JSON text in
   `content[0].text`, and require `summary` plus `findings` before reporting an
   audit. Errors preserve the API's bounded `issues` and `truncated` fields.

For an authorised anonymised file, pass its complete text as `csv_text`. The
tool does not accept a file path. Required columns are
`event_id,expected_status,observed_status`; optional columns are
`duplicate_of,notification_status,event_time`. See the [field mapping](field_mapping.md).

Report unknown observations as **Unverifiable**, distinct from declared
missing. Summary observation counters can overlap. Multiple receipts mean
**multiple events; meaning unresolved** until their operation and attempt
semantics are established. Hashes bind supplied bytes and results; they do not
prove source authenticity, complete exports or a CRM write. The public wrapper
does not include the separate private offline engine/verifier.

## Reuse established integration patterns

The [Playwright MCP maintainers](https://github.com/microsoft/playwright-mcp)
provide distinct configurations for different clients. The
[GitHub MCP Server maintainers](https://github.com/github/github-mcp-server)
document local and remote servers separately. TOTAME follows those small
patterns: publish the actual executable, pin its version, use the client's
configuration shape and test the installed process. This is not a claim that
either project endorses TOTAME.

Client contracts: [Codex MCP](https://developers.openai.com/codex/mcp),
[VS Code MCP servers](https://code.visualstudio.com/docs/copilot/customization/mcp-servers),
[OpenAI remote MCP](https://developers.openai.com/api/docs/guides/tools-remote-mcp/)
and [Python Agents SDK MCP integration](https://openai.github.io/openai-agents-python/mcp/).
Client UI workflows may change; protocol and installed-package checks do not
replace an interactive installation check in every client.
