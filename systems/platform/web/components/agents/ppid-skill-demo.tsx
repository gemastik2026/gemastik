"use client";

import { useMemo, useState } from "react";
import {
  AlertCircleIcon,
  ArchiveIcon,
  ArrowLeftIcon,
  CheckIcon,
  CircleIcon,
  CopyIcon,
  EyeIcon,
  MoreHorizontalIcon,
  PlusIcon,
  RotateCcwIcon,
  ZapIcon,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { FileEditor } from "@/components/skill-studio/file-editor";
import { FileTree } from "@/components/skill-studio/file-tree";
import { McpReferencePanel } from "@/components/skill-studio/mcp-reference-panel";
import { projectSkillMarkdown } from "@/lib/skills/skill-md";
import type { SkillPackageFile } from "@/lib/skills/types";
import {
  createBlankPpidSkill,
  PPID_SKILL_DEMO_ITEMS,
  type PpidSkillDemoItem,
  type PpidSkillStatus,
} from "./ppid-skill-demo-data";

type CollectionFilter = "all" | PpidSkillStatus;

export function PpidSkillDemo() {
  const [skills, setSkills] = useState(PPID_SKILL_DEMO_ITEMS);
  const [filter, setFilter] = useState<CollectionFilter>("all");
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<PpidSkillDemoItem | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const visibleSkills = useMemo(() => {
    const query = search.trim().toLowerCase();
    return skills.filter((skill) => {
      if (filter !== "all" && skill.status !== filter) return false;
      return (
        !query ||
        skill.name.toLowerCase().includes(query) ||
        skill.description.toLowerCase().includes(query)
      );
    });
  }, [filter, search, skills]);

  const editSkill = (skill: PpidSkillDemoItem) => {
    setEditing(structuredClone(skill));
    setIsNew(false);
    setNotice(null);
  };

  const addSkill = () => {
    setEditing(createBlankPpidSkill());
    setIsNew(true);
    setNotice(null);
  };

  const saveSkill = (skill: PpidSkillDemoItem) => {
    const saved = { ...skill, updatedAt: "Baru saja" };
    setSkills((current) => {
      if (isNew) return [saved, ...current];
      return current.map((item) => (item.id === saved.id ? saved : item));
    });
    setEditing(null);
    setIsNew(false);
    setFilter("all");
    setNotice(`${saved.name} berhasil disimpan.`);
  };

  const duplicateSkill = (skill: PpidSkillDemoItem) => {
    setSkills((current) => [
      {
        ...structuredClone(skill),
        id: `${skill.id}-copy-${String(Date.now())}`,
        name: `${skill.name} (Salinan)`,
        status: "draft",
        updatedAt: "Baru saja",
      },
      ...current,
    ]);
    setNotice(`${skill.name} berhasil diduplikasi.`);
  };

  const toggleArchive = (skill: PpidSkillDemoItem) => {
    const nextStatus = skill.status === "archived" ? "draft" : "archived";
    setSkills((current) =>
      current.map((item) =>
        item.id === skill.id ? { ...item, status: nextStatus, updatedAt: "Baru saja" } : item,
      ),
    );
    setNotice(
      nextStatus === "archived"
        ? `${skill.name} diarsipkan.`
        : `${skill.name} dipulihkan sebagai draf.`,
    );
  };

  const togglePublication = (skill: PpidSkillDemoItem) => {
    const nextStatus = skill.status === "published" ? "draft" : "published";
    setSkills((current) =>
      current.map((item) =>
        item.id === skill.id ? { ...item, status: nextStatus, updatedAt: "Baru saja" } : item,
      ),
    );
    setNotice(
      nextStatus === "published"
        ? `${skill.name} berhasil diaktifkan.`
        : `${skill.name} dijadikan draf.`,
    );
  };

  if (editing) {
    return (
      <PpidSkillEditor
        value={editing}
        isNew={isNew}
        onBack={() => {
          setEditing(null);
        }}
        onSave={saveSkill}
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="mb-2">
        <h1 className="text-2xl font-semibold text-[#101214]">Skills</h1>
        <p className="mt-1 text-base text-[#505258]">
          Kelola kemampuan Gov Agent untuk mendukung seluruh alur layanan informasi publik PPID.
        </p>
      </div>

      {notice ? (
        <div
          className="flex items-center justify-between border border-[#b7b9be] bg-white px-3 py-2 text-sm text-[#292a2e]"
          role="status"
        >
          <span className="flex items-center gap-2">
            <CheckIcon className="size-4 text-[#1868db]" />
            {notice}
          </span>
          <button
            className="text-[#1868db] hover:underline"
            onClick={() => {
              setNotice(null);
            }}
          >
            Tutup
          </button>
        </div>
      ) : null}

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Input
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
          }}
          placeholder="Cari Skill..."
          aria-label="Cari Skill"
          className="max-w-xs rounded-[3px]"
        />
        <Button className="rounded-full bg-[#1868db] hover:bg-[#1558bc]" onClick={addSkill}>
          <PlusIcon data-icon="inline-start" />
          Tambah Skill
        </Button>
      </div>

      <Tabs
        value={filter}
        onValueChange={(value) => {
          setFilter(value as CollectionFilter);
        }}
      >
        <TabsList>
          <TabsTrigger value="all">Semua</TabsTrigger>
          <TabsTrigger value="published">Aktif</TabsTrigger>
          <TabsTrigger value="draft">Draf</TabsTrigger>
          <TabsTrigger value="archived">Arsip</TabsTrigger>
        </TabsList>
      </Tabs>

      <div className="overflow-hidden rounded-[3px] border border-[#dddee1] bg-white">
        <Table>
          <TableHeader>
            <TableRow className="bg-[#f7f8f9] hover:bg-[#f7f8f9]">
              <TableHead>Nama</TableHead>
              <TableHead>Deskripsi</TableHead>
              <TableHead>Tool</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Terakhir diperbarui</TableHead>
              <TableHead>
                <span className="sr-only">Tindakan</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visibleSkills.map((skill) => (
              <TableRow key={skill.id}>
                <TableCell>
                  <button
                    className="font-medium text-[#101214] hover:text-[#1868db] hover:underline"
                    onClick={() => {
                      editSkill(skill);
                    }}
                  >
                    {skill.name}
                  </button>
                </TableCell>
                <TableCell className="max-w-sm text-[#505258]">
                  <span className="line-clamp-2">{skill.description}</span>
                </TableCell>
                <TableCell className="text-[#505258]">{skill.tools.length} tool</TableCell>
                <TableCell>
                  <StatusBadge status={skill.status} />
                </TableCell>
                <TableCell className="whitespace-nowrap text-[#505258]">
                  {skill.updatedAt}
                </TableCell>
                <TableCell>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Buka tindakan ${skill.name}`}
                        />
                      }
                    >
                      <MoreHorizontalIcon />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem
                        onClick={() => {
                          editSkill(skill);
                        }}
                      >
                        <EyeIcon />
                        Buka
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() => {
                          duplicateSkill(skill);
                        }}
                      >
                        <CopyIcon />
                        Duplikasi
                      </DropdownMenuItem>
                      {skill.status !== "archived" ? (
                        <DropdownMenuItem
                          onClick={() => {
                            togglePublication(skill);
                          }}
                        >
                          <ZapIcon />
                          {skill.status === "published" ? "Jadikan draf" : "Aktifkan"}
                        </DropdownMenuItem>
                      ) : null}
                      <DropdownMenuItem
                        onClick={() => {
                          toggleArchive(skill);
                        }}
                      >
                        {skill.status === "archived" ? <RotateCcwIcon /> : <ArchiveIcon />}
                        {skill.status === "archived" ? "Pulihkan" : "Arsipkan"}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </TableCell>
              </TableRow>
            ))}
            {visibleSkills.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="py-10 text-center text-[#505258]">
                  Tidak ada Skill yang ditemukan.
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: PpidSkillStatus }) {
  if (status === "published") {
    return <Badge className="border-[#b3d4ff] bg-[#e9f2fe] text-[#1558bc]">Aktif</Badge>;
  }
  if (status === "archived") return <Badge variant="outline">Diarsipkan</Badge>;
  return <Badge variant="secondary">Draf</Badge>;
}

function PpidSkillEditor({
  value,
  isNew,
  onBack,
  onSave,
}: {
  value: PpidSkillDemoItem;
  isNew: boolean;
  onBack: () => void;
  onSave: (value: PpidSkillDemoItem) => void;
}) {
  const [files, setFiles] = useState<SkillPackageFile[]>(() => createSkillFiles(value));
  const [selectedPath, setSelectedPath] = useState("SKILL.md");
  const [dirty, setDirty] = useState(false);
  const [validation, setValidation] = useState<"idle" | "valid" | "invalid">("idle");
  const activeFile = files.find((file) => file.path === selectedPath);
  const hasSkillMd = files.some((file) => file.path === "SKILL.md" && file.text?.trim());
  const mcpConnections = [
    {
      id: "ppid-adapter",
      name: "PPID Adapter",
      health: "healthy" as const,
      owner: {
        ownerScope: "institution" as const,
        institutionId: "00000000-0000-4000-8000-000000000002",
        institutionSlug: "demo-ppid",
        institutionName: "Instansi Demo",
        institutionStatus: "active" as const,
      },
      tools: value.tools.map((tool) => ({
        id: tool.name,
        name: tool.name,
        description: describeMcpTool(tool.name),
        inputSchema: inputSchemaForMcpTool(tool.name),
      })),
    },
  ];

  const updateText = (text: string) => {
    setFiles((current) =>
      current.map((file) =>
        file.path === selectedPath
          ? { ...file, text, byteSize: new TextEncoder().encode(text).byteLength }
          : file,
      ),
    );
    setDirty(true);
    setValidation("idle");
  };

  const validate = () => {
    const skillMd = files.find((file) => file.path === "SKILL.md")?.text;
    if (!skillMd) {
      setValidation("invalid");
      return;
    }
    try {
      projectSkillMarkdown(skillMd);
      setValidation("valid");
    } catch {
      setValidation("invalid");
    }
  };

  const save = () => {
    const skillMd = files.find((file) => file.path === "SKILL.md")?.text;
    if (!skillMd) {
      setValidation("invalid");
      return;
    }
    try {
      const projection = projectSkillMarkdown(skillMd);
      const heading = /^#\s+(.+)$/m.exec(skillMd)?.[1]?.trim();
      onSave({
        ...value,
        name: heading || projection.name,
        description: projection.description,
        instructions: projection.instructions,
        packageFiles: files.flatMap((file) =>
          file.isText && file.text !== null ? [{ path: file.path, text: file.text }] : [],
        ),
      });
    } catch {
      setValidation("invalid");
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-3 border-b border-[#dddee1] pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon" onClick={onBack} aria-label="Kembali ke daftar Skill">
            <ArrowLeftIcon />
          </Button>
          <div>
            <h2 className="text-lg font-semibold text-[#101214]">
              {isNew ? "Tambah Skill" : "Skill Studio"}
            </h2>
            <p className="text-sm text-[#505258]">
              {isNew ? "Susun paket Skill baru untuk layanan PPID." : value.name}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 self-end sm:self-auto">
          <StatusBadge status={value.status} />
        </div>
      </div>

      {validation === "invalid" ? (
        <Alert variant="destructive">
          <AlertCircleIcon />
          <AlertTitle>SKILL.md belum valid</AlertTitle>
          <AlertDescription>
            Pastikan frontmatter berisi nama dan deskripsi yang valid.
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[240px_minmax(0,1fr)]">
        <div>
          <FileTree
            files={files}
            activePath={selectedPath}
            onSelect={setSelectedPath}
            onAdd={() => {
              const path = window.prompt("Nama file baru:");
              if (!path || files.some((file) => file.path === path)) return;
              setFiles((current) => [
                ...current,
                textFile(`${value.id}-${String(Date.now())}`, path, ""),
              ]);
              setSelectedPath(path);
              setDirty(true);
            }}
            onRename={(from, to) => {
              setFiles((current) =>
                current.map((file) => (file.path === from ? { ...file, path: to } : file)),
              );
              if (selectedPath === from) setSelectedPath(to);
              setDirty(true);
            }}
            onDelete={(path) => {
              setFiles((current) => current.filter((file) => file.path !== path));
              if (selectedPath === path) setSelectedPath("SKILL.md");
              setDirty(true);
            }}
          />
          <div className="mt-4 border border-[#dddee1] bg-white p-3 text-xs leading-5 text-[#505258]">
            <strong className="block text-[#101214]">Paket Skill</strong>
            `SKILL.md` menjadi panduan utama. Simpan alur dan referensi pendukung di dalam folder
            `references/`.
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          {activeFile ? (
            <FileEditor file={activeFile} onTextChange={updateText} />
          ) : (
            <div className="border border-[#dddee1] p-8 text-center text-sm text-[#505258]">
              Pilih file untuk mulai menyunting.
            </div>
          )}
          <McpReferencePanel initialConnections={mcpConnections} onRefresh={() => undefined} />
        </div>
      </div>

      <div className="management-sticky-action sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 border-t border-[#dddee1] bg-white/95 py-4 backdrop-blur">
        <div className="flex items-center gap-3">
          <p role="status" className="flex items-center gap-2 text-sm text-[#505258]">
            {dirty ? (
              <>
                <CircleIcon className="size-3.5" />
                Belum disimpan
              </>
            ) : (
              <>
                <CheckIcon className="size-3.5" />
                Tersimpan
              </>
            )}
          </p>
          {validation === "valid" ? (
            <span className="text-xs text-[#4c6b1f]">Validasi berhasil</span>
          ) : null}
          <Button variant="outline" size="sm" className="rounded-full" onClick={validate}>
            Validasi
          </Button>
        </div>
        <Button
          className="rounded-full bg-[#1868db] hover:bg-[#1558bc]"
          disabled={!hasSkillMd}
          onClick={save}
        >
          Simpan Skill
        </Button>
      </div>
    </div>
  );
}

function createSkillFiles(skill: PpidSkillDemoItem): SkillPackageFile[] {
  if (skill.packageFiles?.length) {
    return skill.packageFiles.map((file, index) =>
      textFile(`${skill.id}-saved-${String(index)}`, file.path, file.text),
    );
  }

  const slug = normalizeName(skill.name || "skill-baru");
  const displayName = skill.name || "Skill Baru";
  const body = skill.instructions.trimStart().startsWith("# ")
    ? skill.instructions.trim()
    : `# ${displayName}

${skill.instructions}

## Referensi

- Baca \`references/alur-layanan.md\` untuk urutan pelayanan.
- Baca \`references/data-dan-tool.md\` untuk data yang dibutuhkan dan tool MCP.`;
  const skillMd = `---
name: ${slug}
description: ${JSON.stringify(skill.description || "Jelaskan kapan Skill ini harus digunakan.")}
---
${body}
`;
  const flow = `# Alur layanan

${skill.steps.map((step, index) => `${String(index + 1)}. **${step.title}** — ${step.description}${step.tool ? `\n   - Tool: \`${step.tool}\`` : ""}`).join("\n")}
`;
  const dataAndTools = `# Data dan Tool

## Data yang dikumpulkan

${skill.fields.map((field) => `- ${field}`).join("\n")}

## Tool MCP

${skill.tools.map((tool) => `- \`${tool.name}\` (${tool.mode})`).join("\n")}
`;
  return [
    textFile(`${skill.id}-skill`, "SKILL.md", skillMd),
    textFile(`${skill.id}-flow`, "references/alur-layanan.md", flow),
    textFile(`${skill.id}-tools`, "references/data-dan-tool.md", dataAndTools),
  ];
}

function textFile(id: string, path: string, text: string): SkillPackageFile {
  return {
    id,
    path,
    mimeType: "text/markdown",
    byteSize: new TextEncoder().encode(text).byteLength,
    checksum: "0".repeat(64),
    isText: true,
    text,
    stagedFileToken: null,
  };
}

function normalizeName(name: string) {
  return (
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "skill-baru"
  );
}

function describeMcpTool(name: string) {
  const descriptions: Record<string, string> = {
    "ppid.validate_information_request": "Memeriksa kelengkapan data permohonan informasi.",
    "ppid.create_information_request": "Meregistrasi permohonan informasi setelah dikonfirmasi.",
    "ppid.lookup_status": "Mengambil status terbaru berdasarkan nomor registrasi.",
    "ppid.reconcile_information_request": "Mencocokkan permohonan dengan data layanan PPID.",
    "ppid.create_objection": "Mendaftarkan pengajuan keberatan kepada Atasan PPID.",
    "ppid.search_public_information": "Mencari dokumen pada katalog informasi publik.",
    "ppid.get_service_statistics": "Mengambil statistik agregat layanan PPID.",
  };
  return descriptions[name] ?? "Tool layanan PPID.";
}

function inputSchemaForMcpTool(name: string): Record<string, unknown> {
  if (name === "ppid.lookup_status" || name === "ppid.reconcile_information_request") {
    return {
      type: "object",
      properties: {
        registration_number: { type: "string", description: "Nomor registrasi permohonan" },
      },
      required: ["registration_number"],
    };
  }
  if (name === "ppid.search_public_information") {
    return {
      type: "object",
      properties: {
        query: { type: "string", description: "Topik informasi yang dicari" },
        year: { type: "integer", description: "Tahun informasi" },
      },
      required: ["query"],
    };
  }
  return {
    type: "object",
    properties: {
      request_data: { type: "object", description: "Data layanan yang sudah dikonfirmasi" },
    },
    required: ["request_data"],
  };
}
