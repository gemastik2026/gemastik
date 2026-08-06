"use client";

import {
  Check,
  CheckCircle2,
  Clock3,
  Database,
  ExternalLink,
  FileText,
  ServerCog,
} from "lucide-react";
import { Fragment, useEffect, useRef, useState } from "react";
import { Message } from "./message";

const FAQ_URL = "https://ppid.bojonegorokab.go.id/faq-publik";
const REQUEST_DRAFT = `Berikut draf permohonan informasi Anda:

- **Nama pemohon:** Budi Santoso
- **NIK:** 3522••••••••0001
- **Alamat:** Kecamatan Bojonegoro, Kabupaten Bojonegoro
- **Pekerjaan:** Peneliti
- **Nomor telepon:** 0812••••7890
- **Email:** budi.santoso@example.com
- **Informasi yang diminta:** Data produksi padi, luas panen, dan produktivitas per kecamatan tahun 2022–2025 dalam format tabel
- **Tujuan penggunaan:** Analisis akademik perubahan produktivitas pertanian dan ketahanan pangan daerah
- **Cara memperoleh:** Memperoleh salinan
- **Cara menerima salinan:** Email
- **Dokumen:** identitas-pemohon.pdf

Silakan periksa kembali draf tersebut sebelum permohonan dikirim ke PPID.`;

const OBJECTION_DRAFT = `Berikut draf keberatan informasi Anda:

- **Nomor permohonan:** 009/PPID/VII/2026
- **Nama pemohon:** Budi Santoso
- **Jenis keberatan:** Tidak ditanggapinya permintaan informasi
- **Alasan keberatan:** Permohonan belum memperoleh tanggapan hingga melewati batas waktu layanan.
- **Kasus posisi:** Permohonan data produksi padi, luas panen, dan produktivitas per kecamatan tahun 2022–2025 diajukan pada 5 Juli 2026. Hingga 20 Juli 2026, belum ada tanggapan atau pemberitahuan perpanjangan dari PPID.

Silakan periksa kembali draf tersebut sebelum keberatan dikirim kepada Atasan PPID.`;

const PPID_FORM_DIALOGUE = [
  {
    key: "rincian_informasi",
    question: "Informasi apa yang Anda perlukan? Jelaskan secara spesifik.",
    answer:
      "Data produksi padi, luas panen, dan produktivitas per kecamatan tahun 2022–2025 dalam format tabel.",
  },
  {
    key: "tujuan_penggunaan",
    question: "Untuk tujuan apa informasi tersebut akan digunakan?",
    answer:
      "Analisis akademik perubahan produktivitas pertanian dan ketahanan pangan daerah.",
  },
  {
    key: "nama_lengkap",
    question: "Baik. Siapa nama lengkap pemohon?",
    answer: "Budi Santoso",
  },
  {
    key: "nik",
    question: "Berapa NIK pemohon? Masukkan 16 digit tanpa spasi.",
    answer: "3522••••••••0001",
  },
  {
    key: "alamat",
    question: "Apa alamat lengkap pemohon?",
    answer: "Kecamatan Bojonegoro, Kabupaten Bojonegoro.",
  },
  {
    key: "pekerjaan",
    question: "Apa pekerjaan pemohon?",
    answer: "Peneliti",
  },
  {
    key: "no_telpon",
    question: "Berapa nomor telepon yang dapat dihubungi?",
    answer: "0812••••7890",
  },
  {
    key: "email",
    question: "Apa alamat email aktif pemohon?",
    answer: "budi.santoso@example.com",
  },
  {
    key: "cara_memperoleh",
    question:
      "Bagaimana Anda ingin memperoleh informasinya: melihat atau membaca, mendengarkan, atau memperoleh salinan?",
    answer: "Memperoleh salinan.",
  },
  {
    key: "cara_mendapatkan_salinan",
    question:
      "Bagaimana Anda ingin menerima salinan: mengambil langsung, email, pos, atau kurir?",
    answer: "Melalui email.",
  },
] as const;

const OBJECTION_FORM_DIALOGUE = [
  {
    key: "jenis_keberatan",
    question:
      "Jenis keberatan apa yang akan Anda ajukan? Pilih alasan yang paling sesuai.",
    answer: "Tidak ditanggapinya permintaan informasi.",
  },
  {
    key: "alasan_keberatan",
    question: "Apa alasan keberatan Anda?",
    answer:
      "Permohonan belum memperoleh tanggapan hingga melewati batas waktu layanan.",
  },
  {
    key: "kasus_posisi",
    question:
      "Ceritakan secara singkat kronologi atau kasus posisi keberatan Anda.",
    answer:
      "Permohonan diajukan pada 5 Juli 2026. Hingga 20 Juli 2026, belum ada tanggapan atau pemberitahuan perpanjangan dari PPID.",
  },
] as const;

function ToolReceipt({
  tool,
  detail,
}: {
  tool: string;
  detail: string;
}) {
  return (
    <div className="ppid-demo-tool" role="status">
      <span className="ppid-demo-tool__icon" aria-hidden="true">
        <ServerCog size={17} />
      </span>
      <span>
        <small>Terhubung ke layanan PPID</small>
        <strong aria-label={tool}>
          {tool.split(/([._])/).map((part, index) => (
            <span key={`${part}-${index}`}>
              {part}
              {part === "." || part === "_" ? <wbr /> : null}
            </span>
          ))}
        </strong>
        <em>{detail}</em>
      </span>
      <Check aria-hidden="true" size={16} />
    </div>
  );
}

function DemoUserMessage({ children }: { children: React.ReactNode }) {
  return (
    <div className="message message--user ppid-demo-message">
      <p>{children}</p>
    </div>
  );
}

export function PpidDemoScenario() {
  const [stage, setStage] = useState<1 | 2 | 3 | 4>(1);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, [stage]);

  return (
    <div className="ppid-demo" data-testid="ppid-demo-scenario">
      <DemoUserMessage>
        Berapa lama permohonan informasi diproses oleh PPID?
      </DemoUserMessage>
      <div className="message message--assistant ppid-demo-message ppid-demo-message--wide">
        <div className="message__markdown">
          <p>
            Permohonan lengkap diproses paling lama <strong>10 hari kerja</strong>.
            Jika diperlukan, PPID dapat memperpanjang hingga <strong>7 hari kerja</strong>{" "}
            dengan pemberitahuan alasan kepada pemohon.
          </p>
        </div>
        <p className="ppid-demo-reference">
          Sumber:{" "}
          <a href={FAQ_URL} target="_blank" rel="noreferrer">
            Buka FAQ PPID Kabupaten Bojonegoro
            <ExternalLink aria-hidden="true" size={12} />
          </a>
        </p>
      </div>

      {stage === 1 ? (
        <div className="ppid-demo__next">
          <button type="button" onClick={() => setStage(2)}>
            Lanjut ke panduan permohonan
          </button>
        </div>
      ) : null}

      {stage >= 2 ? (
        <>
          <DemoUserMessage>
            Saya ingin mengajukan permohonan informasi.
          </DemoUserMessage>

          {PPID_FORM_DIALOGUE.map((field) => (
            <Fragment key={field.key}>
              <div className="message message--assistant ppid-demo-message ppid-demo-message--wide">
                <p>{field.question}</p>
              </div>
              <DemoUserMessage>{field.answer}</DemoUserMessage>
            </Fragment>
          ))}

          <div className="message message--assistant ppid-demo-message ppid-demo-message--wide">
            <p>
              Terima kasih. Silakan unggah KTP atau identitas yang masih berlaku.
              KAK/ToR dapat dilampirkan bila tersedia.
            </p>
          </div>
          <DemoUserMessage>
            Saya lampirkan identitas pemohon dalam format PDF.
          </DemoUserMessage>
          <div className="ppid-demo-upload" role="status">
            <span className="ppid-demo-upload__icon" aria-hidden="true">
              <FileText size={20} />
            </span>
            <span>
              <strong>identitas-pemohon.pdf</strong>
              <small>PDF · 824 KB</small>
            </span>
            <span className="ppid-demo-upload__status">
              <CheckCircle2 aria-hidden="true" size={15} />
              Unggahan selesai
            </span>
          </div>
          <Message
            message={{
              id: "ppid-request-draft",
              role: "assistant",
              content: REQUEST_DRAFT,
              status: "committed",
              citations: [],
              attachments: [],
            }}
            error={null}
          />
        </>
      ) : null}

      {stage === 2 ? (
        <div className="ppid-demo__next">
          <button type="button" onClick={() => setStage(3)}>
            Kirim permohonan
          </button>
        </div>
      ) : null}

      {stage >= 3 ? (
        <>
          <DemoUserMessage>Kirim permohonan ini.</DemoUserMessage>
          <ToolReceipt
            tool="ppid.submit_information_request"
            detail="Permohonan dikirim ke sistem internal PPID"
          />
          <div className="message message--assistant ppid-demo-message ppid-demo-message--wide">
            <p>
              Permohonan berhasil dikirim dengan nomor registrasi{" "}
              <strong>009/PPID/VII/2026</strong>. Bukti registrasi telah dikirim ke
              email Anda.
            </p>
          </div>
        </>
      ) : null}

      {stage === 3 ? (
        <div className="ppid-demo__next">
          <button type="button" onClick={() => setStage(4)}>
            Cek status permohonan
          </button>
        </div>
      ) : null}

      {stage >= 4 ? (
        <>
          <DemoUserMessage>
            Cek status permohonan 009/PPID/VII/2026.
          </DemoUserMessage>
          <ToolReceipt
            tool="ppid.lookup_status"
            detail="Status diterima dari layanan internal PPID"
          />
          <div className="message message--assistant ppid-demo-message ppid-demo-message--wide">
            <div className="ppid-demo-status">
              <div className="ppid-demo-status__heading">
                <span>
                  <small>Nomor permohonan</small>
                  <strong>009/PPID/VII/2026</strong>
                </span>
                <span className="ppid-demo-status__badge ppid-demo-status__badge--pending">
                  <Clock3 aria-hidden="true" size={15} />
                  Belum ditanggapi
                </span>
              </div>
              <dl>
                <div>
                  <dt>Informasi</dt>
                  <dd>
                    Data produksi padi, luas panen, dan produktivitas per kecamatan
                    tahun 2022–2025 dalam format tabel.
                  </dd>
                </div>
                <div>
                  <dt>Diajukan</dt>
                  <dd>5 Juli 2026</dd>
                </div>
                <div>
                  <dt>Batas tanggapan</dt>
                  <dd>17 Juli 2026</dd>
                </div>
                <div>
                  <dt>Status terakhir</dt>
                  <dd>Belum ada tanggapan</dd>
                </div>
              </dl>
              <blockquote>
                “Batas tanggapan telah terlewati. Anda dapat mengajukan keberatan
                kepada Atasan PPID.”
              </blockquote>
            </div>
          </div>

          <DemoUserMessage>
            Saya ingin mengajukan keberatan atas permohonan ini.
          </DemoUserMessage>
          <div className="message message--assistant ppid-demo-message ppid-demo-message--wide">
            <p>
              Baik, saya akan membantu menyiapkan keberatan atas permohonan yang
              belum ditanggapi ini. Mari lengkapi beberapa informasi berikut.
            </p>
          </div>
          {OBJECTION_FORM_DIALOGUE.map((field) => (
            <Fragment key={field.key}>
              <div className="message message--assistant ppid-demo-message ppid-demo-message--wide">
                <p>{field.question}</p>
              </div>
              <DemoUserMessage>{field.answer}</DemoUserMessage>
            </Fragment>
          ))}
          <Message
            message={{
              id: "ppid-objection-draft",
              role: "assistant",
              content: OBJECTION_DRAFT,
              status: "committed",
              citations: [],
              attachments: [],
            }}
            error={null}
          />
          <DemoUserMessage>Kirim keberatan ini.</DemoUserMessage>
          <ToolReceipt
            tool="ppid.create_objection"
            detail="Keberatan dikirim ke sistem internal PPID"
          />
          <div className="message message--assistant ppid-demo-message ppid-demo-message--wide">
            <p>
              Keberatan berhasil dikirim dengan nomor registrasi{" "}
              <strong>001/KEB/PPID/VII/2026</strong>. Bukti registrasi telah dikirim
              ke email Anda.
            </p>
          </div>
        </>
      ) : null}
      <div ref={endRef} />
    </div>
  );
}

export function PpidDemoLauncher({ onStart }: { onStart: () => void }) {
  return (
    <button
      className="ppid-demo-launcher"
      type="button"
      aria-label="Mulai layanan PPID terpadu"
      onClick={onStart}
    >
      <span className="ppid-demo-launcher__icon" aria-hidden="true">
        <Database size={22} />
      </span>
      <span className="ppid-demo-launcher__copy">
        <strong>Layanan PPID Terpadu</strong>
        <small>
          Dapatkan panduan permohonan dan periksa status melalui Gov-Agent.
        </small>
      </span>
      <span className="ppid-demo-launcher__path" aria-hidden="true">
        FAQ
        <span>→</span>
        MCP
        <span>→</span>
        PPID
      </span>
    </button>
  );
}
