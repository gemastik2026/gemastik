import http from "node:http";

const PORT = Number(process.env.EVALUATION_MCP_PORT ?? "11436");

const server = http.createServer((req, res) => {
  res.setHeader("Content-Type", "application/json");

  if (req.method === "GET" && req.url === "/health") {
    res.end(JSON.stringify({ status: "ok" }));
    return;
  }

  if (req.method === "GET" && req.url === "/tools") {
    res.end(JSON.stringify({
      tools: [
        {
          name: "get_ppid_status",
          description: "Cek status permohonan PPID",
          inputSchema: {
            type: "object",
            properties: {
              ticketNumber: { type: "string" },
            },
          },
        },
        {
          name: "lookup_public_info",
          description: "Cari informasi publik",
          inputSchema: {
            type: "object",
            properties: {
              query: { type: "string" },
            },
          },
        },
      ],
    }));
    return;
  }

  if (req.method === "POST" && req.url === "/call") {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      try {
        const parsed = JSON.parse(body);
        const { toolName, arguments: args } = parsed;
        if (!toolName) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: "toolName required" }));
          return;
        }
        res.end(JSON.stringify({
          result: {
            status: "success",
            output: `Executed ${toolName} with args: ${JSON.stringify(args)}`,
          },
        }));
      } catch {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "invalid request" }));
      }
    });
    return;
  }

  res.statusCode = 404;
  res.end(JSON.stringify({ error: "not found" }));
});

server.listen(PORT, "127.0.0.1", () => {
  process.stdout.write(`Evaluation MCP mock listening on http://127.0.0.1:${PORT}\n`);
});
