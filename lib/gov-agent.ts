export type TopicId =
  | "ktp"
  | "usaha"
  | "bansos"
  | "kesehatan"
  | "pajak"
  | "pengaduan";

export type MessageRole = "assistant" | "user";

export type ChatMessage = {
  id: string;
  role: MessageRole;
  text: string;
};

export type ServiceTopic = {
  id: TopicId;
  title: string;
  description: string;
  prompt: string;
  icon: "id-card" | "briefcase" | "heart" | "health" | "receipt" | "chat";
  tone: "blue" | "green" | "red" | "teal" | "orange" | "purple";
};

export const SERVICE_TOPICS: readonly ServiceTopic[] = [
  {
    id: "ktp",
    title: "Persyaratan KTP",
    description: "Syarat dan cara membuat KTP",
    prompt: "Apa saja persyaratan untuk membuat KTP?",
    icon: "id-card",
    tone: "blue",
  },
  {
    id: "usaha",
    title: "Perizinan Usaha",
    description: "Informasi izin usaha dan NIB",
    prompt: "Bagaimana cara mengurus perizinan usaha dan NIB?",
    icon: "briefcase",
    tone: "green",
  },
  {
    id: "bansos",
    title: "Cek Bansos",
    description: "Cek status bantuan sosial",
    prompt: "Bagaimana cara memeriksa status bantuan sosial?",
    icon: "heart",
    tone: "red",
  },
  {
    id: "kesehatan",
    title: "Layanan Kesehatan",
    description: "Fasilitas dan layanan kesehatan",
    prompt: "Saya membutuhkan informasi layanan kesehatan.",
    icon: "health",
    tone: "teal",
  },
  {
    id: "pajak",
    title: "Pajak Daerah",
    description: "Informasi pajak dan retribusi",
    prompt: "Bagaimana cara mengecek atau membayar pajak daerah?",
    icon: "receipt",
    tone: "orange",
  },
  {
    id: "pengaduan",
    title: "Laporan & Pengaduan",
    description: "Sampaikan laporan atau keluhan",
    prompt: "Saya ingin menyampaikan laporan atau pengaduan.",
    icon: "chat",
    tone: "purple",
  },
] as const;

const TOPIC_RESPONSES: Record<TopicId, string> = {
  ktp: "Untuk pengurusan KTP elektronik, siapkan Kartu Keluarga dan pastikan data kependudukan Anda sudah benar. Saya dapat membantu menjelaskan tahap layanan Dukcapil; verifikasi dan keputusan akhir tetap dilakukan petugas berwenang.",
  usaha:
    "Untuk memulai perizinan usaha, Anda biasanya perlu menyiapkan NIK, data usaha, alamat, dan bidang kegiatan sebelum mendaftar NIB. Saya dapat memandu informasi awal; penerbitan izin tetap mengikuti verifikasi sistem dan petugas berwenang.",
  bansos:
    "Pengecekan bantuan sosial memerlukan identitas dan wilayah domisili yang sesuai dengan data resmi. Saya dapat membantu menunjukkan kanal pengecekan dan dokumen yang perlu disiapkan; penetapan penerima tetap menjadi kewenangan instansi terkait.",
  kesehatan:
    "Saya dapat membantu menemukan puskesmas, layanan kesehatan, atau informasi administrasi BPJS yang sesuai kebutuhan Anda. Untuk kondisi darurat, segera hubungi layanan darurat atau fasilitas kesehatan terdekat; keputusan medis tetap berada pada tenaga kesehatan.",
  pajak:
    "Untuk informasi pajak daerah atau PBB, siapkan nomor objek pajak atau identitas wajib pajak bila tersedia. Saya dapat membantu menjelaskan kanal pengecekan dan pembayaran; validasi tagihan tetap dilakukan sistem serta petugas pajak daerah.",
  pengaduan:
    "Silakan jelaskan lokasi, waktu, kronologi singkat, dan hasil yang Anda harapkan. Saya akan membantu merapikan laporan agar mudah ditindaklanjuti; pemeriksaan dan keputusan penyelesaian tetap dilakukan petugas berwenang.",
};

const TOPIC_KEYWORDS: readonly [TopicId, RegExp][] = [
  ["ktp", /\b(ktp|dukcapil|kependudukan)\b/i],
  ["usaha", /\b(usaha|nib|izin|perizinan|umkm)\b/i],
  ["bansos", /\b(bansos|bantuan sosial|bantuan)\b/i],
  ["kesehatan", /\b(kesehatan|puskesmas|bpjs|rumah sakit)\b/i],
  ["pajak", /\b(pajak|pbb|retribusi)\b/i],
  ["pengaduan", /\b(lapor|laporan|aduan|pengaduan|keluhan)\b/i],
];

let messageSequence = 0;

function createMessage(role: MessageRole, text: string): ChatMessage {
  messageSequence += 1;
  return {
    id: `${role}-${messageSequence}`,
    role,
    text: text.trim(),
  };
}

export function createUserMessage(text: string): ChatMessage {
  return createMessage("user", text);
}

export function getSimulatedReply(
  text: string,
  topicId?: TopicId,
): ChatMessage {
  const inferredTopic =
    topicId ?? TOPIC_KEYWORDS.find(([, pattern]) => pattern.test(text))?.[0];

  if (inferredTopic) {
    return createMessage("assistant", TOPIC_RESPONSES[inferredTopic]);
  }

  return createMessage(
    "assistant",
    "Saya siap membantu menemukan informasi dan layanan publik yang sesuai. Ceritakan kebutuhan, lokasi, atau dokumen yang ingin Anda urus; keputusan administratif akhir tetap dilakukan petugas berwenang.",
  );
}
