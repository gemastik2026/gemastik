"use client";

import Image from "next/image";
import { ChevronDown, Menu, Search, X } from "lucide-react";
import { useState } from "react";
import { t } from "@/lib/i18n";

type NavItem = {
  label: string;
  href: string;
  active?: boolean | undefined;
  dropdown?: boolean | undefined;
};

const NAV_ITEMS: readonly NavItem[] = [
  { label: "Beranda", href: "#beranda", active: true },
  { label: "Berita", href: "#berita" },
  { label: "Profil", href: "#profil", dropdown: true },
  { label: "Informasi", href: "#informasi", dropdown: true },
  { label: "Agenda", href: "#agenda", dropdown: true },
  { label: "Regulasi", href: "#regulasi", dropdown: true },
  { label: "Media Center", href: "#media", dropdown: true },
  { label: "Web GIS City", href: "#gis", dropdown: true },
  { label: "ID/EN", href: "#bahasa", dropdown: true },
] as const;

export function SiteHeader() {
  const [isMenuOpen, setIsMenuOpen] = useState(false);

  return (
    <header className="site-header">
      <div className="site-header__inner">
        <a className="site-brand" href="#beranda" aria-label="Pemkab Bojonegoro">
          <Image
            src="/images/pemkab-logo.png"
            alt="Lambang Kabupaten Bojonegoro"
            width={403}
            height={599}
            preload
          />
          <span>{t("ui.pemkab-bojonegoro.0eacdaff")}</span>
        </a>

        <nav
          className={`site-nav${isMenuOpen ? " site-nav--open" : ""}`}
          aria-label="Navigasi utama"
        >
          {NAV_ITEMS.map((item) => (
            <a
              key={item.label}
              className={`site-nav__link${item.active ? " site-nav__link--active" : ""}`}
              href={item.href}
              aria-current={item.active ? "page" : undefined}
              onClick={() => {
                setIsMenuOpen(false);
              }}
            >
              <span>{item.label}</span>
              {item.dropdown ? (
                <ChevronDown aria-hidden="true" size={14} strokeWidth={2.4} />
              ) : null}
            </a>
          ))}
          <button className="site-nav__search" type="button" aria-label="Cari">
            <Search aria-hidden="true" size={25} strokeWidth={2.5} />
          </button>
        </nav>

        <button
          className="site-header__menu"
          type="button"
          aria-label={isMenuOpen ? "Tutup menu" : "Buka menu"}
          aria-expanded={isMenuOpen}
          onClick={() => {
            setIsMenuOpen((current) => !current);
          }}
        >
          {isMenuOpen ? <X aria-hidden="true" /> : <Menu aria-hidden="true" />}
        </button>
      </div>
    </header>
  );
}
