import {
  ArrowUpRight,
  BriefcaseBusiness,
  Building2,
  HeartHandshake,
  Hospital,
  IdCard,
  MessagesSquare,
  ShieldCheck,
  Sparkles,
  TimerReset,
} from "lucide-react";

const SERVICES = [
  {
    title: "KTP Elektronik",
    description: "Informasi perekaman, perubahan data, dan penggantian KTP.",
    icon: IdCard,
    tone: "blue",
  },
  {
    title: "KK Online",
    description: "Panduan pengajuan dan pembaruan Kartu Keluarga.",
    icon: Building2,
    tone: "cyan",
  },
  {
    title: "Perizinan Berusaha",
    description: "Temukan alur NIB serta perizinan untuk usaha Anda.",
    icon: BriefcaseBusiness,
    tone: "green",
  },
  {
    title: "Cek Bansos",
    description: "Akses informasi program dan status bantuan sosial.",
    icon: HeartHandshake,
    tone: "red",
  },
  {
    title: "Layanan Kesehatan",
    description: "Cari fasilitas dan informasi layanan kesehatan terdekat.",
    icon: Hospital,
    tone: "teal",
  },
  {
    title: "Pengaduan Warga",
    description: "Sampaikan laporan dengan konteks yang mudah ditindaklanjuti.",
    icon: MessagesSquare,
    tone: "purple",
  },
] as const;

export function ServiceSections() {
  return (
    <>
      <section className="popular-services" id="layanan" aria-labelledby="service-title">
        <div className="section-container">
          <div className="section-heading">
            <div>
              <h2 id="service-title">Layanan Populer</h2>
              <p>Akses cepat layanan yang paling sering digunakan warga.</p>
            </div>
            <a href="#semua-layanan">
              Lihat semua layanan <ArrowUpRight aria-hidden="true" size={18} />
            </a>
          </div>

          <div className="service-grid">
            {SERVICES.map(({ title, description, icon: Icon, tone }) => (
              <a
                key={title}
                className="service-card"
                data-testid="popular-service"
                href="#gov-agent"
              >
                <span className={`service-card__icon service-card__icon--${tone}`}>
                  <Icon aria-hidden="true" size={26} strokeWidth={2.1} />
                </span>
                <span>
                  <strong>{title}</strong>
                  <small>{description}</small>
                </span>
                <ArrowUpRight className="service-card__arrow" aria-hidden="true" size={19} />
              </a>
            ))}
          </div>
        </div>
      </section>

      <section className="service-promise" aria-labelledby="promise-title">
        <div className="section-container service-promise__inner">
          <div className="service-promise__copy">
            <h2 id="promise-title">Layanan publik dalam satu percakapan</h2>
            <p>
              Mulai dari kebutuhan Anda. Gov-Agent membantu menemukan informasi dan alur layanan
              yang relevan dengan bahasa yang mudah dipahami.
            </p>
          </div>
          <div className="promise-list">
            <div>
              <span>
                <Sparkles aria-hidden="true" />
              </span>
              <strong>Bahasa sederhana</strong>
              <small>Tak perlu hafal istilah birokrasi.</small>
            </div>
            <div>
              <span>
                <TimerReset aria-hidden="true" />
              </span>
              <strong>Akses lebih cepat</strong>
              <small>Mulai layanan dari satu pintu.</small>
            </div>
            <div>
              <span>
                <ShieldCheck aria-hidden="true" />
              </span>
              <strong>Tetap terkendali</strong>
              <small>Keputusan akhir tetap pada petugas.</small>
            </div>
          </div>
        </div>
      </section>

      <footer className="site-footer">
        <div className="section-container site-footer__inner">
          <div>
            <strong>Pemkab Bojonegoro × Gov-Agent</strong>
            <span>Prototipe layanan publik digital.</span>
          </div>
          <p>Prototipe tidak menyimpan data pribadi atau mengirim percakapan ke server.</p>
        </div>
      </footer>
    </>
  );
}
