export const UNREADABLE_ATTACHMENT_MESSAGE = "Maaf, saya tidak bisa membaca file format tersebut.";

export function isUnreadableAttachmentContext(contextState: string): boolean {
  return contextState === "failed" || contextState === "unavailable";
}

const ATTACHMENT_READ_INTENT =
  /\b(?:baca|membaca|bacakan|lihat|melihat|jelaskan|menjelaskan|ringkas|rangkum|rangkuman|isi|kandungan|analisis|menganalisis|ekstrak|ambil|read|summari[sz]e|explain|analy[sz]e|extract)\b/i;
const ATTACHMENT_DELIVERY_INTENT =
  /\b(?:kirim|mengirim|kirimkan|unggah|upload|gunakan|pakai|lampirkan|sertakan|ajukan|submit|send|use)\b/i;

export function isUnreadableAttachmentReadRequest(text: string): boolean {
  return ATTACHMENT_READ_INTENT.test(text) && !ATTACHMENT_DELIVERY_INTENT.test(text);
}
