type TopicId = "ktp" | "usaha" | "bansos" | "kesehatan" | "pajak" | "pengaduan";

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
