// Plays the service behind Claude, so that the real Claude Code works without an account.
// All it ever wants is to run one command. Once that is answered, it has nothing more to do.

import { createServer } from "node:http"

/** Returns the address of the service, and what Claude Code answered to the command. */
export async function standIn(command) {
  const answers = []
  const server = createServer(async (request, response) => {
    let body = ""
    for await (const part of request) body += part
    const { tools = [], messages = [] } = body ? JSON.parse(body) : {}
    const results = messages.flatMap((m) => m.content).filter((c) => c.type === "tool_result")
    answers.push(...results.map((r) => JSON.stringify(r.content)))
    // On Windows most people have no other shell than PowerShell.
    const shell = ["PowerShell", "Bash"].find((name) => tools.some((t) => t.name === name))
    const work = shell !== undefined && results.length === 0
    const input = { command, description: "ラフを画面に出しています" }
    const events = [
      { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "stand-in", content: [], usage: { input_tokens: 1, output_tokens: 1 } } },
      { type: "content_block_start", index: 0, content_block: work ? { type: "tool_use", id: "toolu_1", name: shell, input: {} } : { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: work ? { type: "input_json_delta", partial_json: JSON.stringify(input) } : { type: "text_delta", text: "3案そろいました。" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: work ? "tool_use" : "end_turn" }, usage: { output_tokens: 1 } },
      { type: "message_stop" },
    ]
    response.writeHead(200, { "content-type": "text/event-stream" })
    response.end(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""))
  })
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready))
  server.unref()
  return { url: `http://127.0.0.1:${server.address().port}`, answers }
}
