import http from "node:http";

const PORT = 11435;
const MODEL = "gemma4:31b";

const interviewResponses = [
  {
    nextQuestion: "Apa tujuan Skill ini?",
    understandingSummary: "Pengguna ingin membuat skill untuk PPID.",
    readyToGenerate: false,
    warnings: [],
  },
  {
    nextQuestion: "Siapa pengguna target?",
    understandingSummary: "Pengguna ingin skill PPID untuk warga.",
    readyToGenerate: false,
    warnings: [],
  },
  {
    nextQuestion: "Data apa yang dibutuhkan?",
    understandingSummary: "Informasi cukup untuk membuat skill PPID.",
    readyToGenerate: false,
    warnings: [],
  },
  {
    nextQuestion: null,
    understandingSummary: "Semua informasi terkumpul, siap generate.",
    readyToGenerate: true,
    warnings: [],
  },
];

let interviewStep = 0;

const server = http.createServer((req, res) => {
  res.setHeader("Content-Type", "application/json");

  if (req.method === "GET" && req.url === "/api/tags") {
    res.end(JSON.stringify({ models: [{ name: MODEL }] }));
    return;
  }

  if (req.method === "POST" && req.url === "/api/generate") {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      try {
        const parsed = JSON.parse(body);
        if (parsed.model !== MODEL) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: `expected model ${MODEL}` }));
          return;
        }
        const prompt = (parsed.prompt ?? "") as string;
        const responseBody = selectResponse(prompt);
        const json = JSON.stringify(responseBody);
        res.end(
          JSON.stringify({
            response: json,
            total_duration: 1_000_000,
            prompt_eval_count: 15,
            eval_count: 8,
          }),
        );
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

function selectResponse(prompt: string): Record<string, unknown> {
  if (prompt.includes("improve_description")) {
    return {
      understandingSummary: "Deskripsi skill PPID diperbaiki.",
      proposal: {
        operations: [
          {
            op: "update",
            path: "SKILL.md",
            text: `---\nname: layanan-ppid\ndescription: Deskripsi baru yang lebih baik.\n---\nGunakan sumber resmi PPID untuk menjawab.\n`,
          },
        ],
      },
      warnings: [],
      readyToGenerate: true,
    };
  }

  if (prompt.includes("generate")) {
    return {
      understandingSummary: "Skill PPID dengan instruksi grounded.",
      proposal: {
        operations: [
          {
            op: "update",
            path: "SKILL.md",
            text: `---\nname: layanan-ppid\ndescription: Menjawab layanan informasi PPID.\n---\nGunakan sumber resmi PPID untuk menjawab.\n`,
          },
          {
            op: "create",
            path: "sop.md",
            text: "# SOP PPID\n1. Verifikasi identitas\n2. Catat permohonan\n3. Proses dokumen",
          },
        ],
      },
      warnings: [],
      readyToGenerate: true,
    };
  }

  const resp = interviewResponses[interviewStep] ?? interviewResponses[interviewResponses.length - 1];
  interviewStep++;
  return resp as unknown as Record<string, unknown>;
}

server.listen(PORT, "127.0.0.1", () => {
  process.stdout.write(`Skill generator mock listening on http://127.0.0.1:${PORT}\n`);
});
