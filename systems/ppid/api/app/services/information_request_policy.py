from __future__ import annotations

import re

_PURPOSE_RULES: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("pengkajian", ("pengkajian", "kajian")),
    ("analisis", ("analisis", "analisa")),
    ("pengawasan", ("pengawasan", "supervisi", "monitoring", "pemantauan")),
    ("kontrol sosial", ("kontrol sosial", "pengawasan sosial")),
    ("penelitian", ("penelitian", "riset")),
    (
        "pengumpulan data",
        ("pengumpulan data", "pendataan", "survei", "survey", "sensus"),
    ),
    ("pendampingan", ("pendampingan", "asistensi", "advokasi")),
    (
        "tugas akhir dan sejenisnya",
        (
            "tugas akhir",
            "skripsi",
            "tesis",
            "disertasi",
            "proyek akhir",
            "project akhir",
            "karya akhir",
            "karya ilmiah",
            "desain teknik",
        ),
    ),
)
_NEGATION_TERMS = {"bukan", "tidak", "tanpa"}
_CONTRAST_TERMS = {"melainkan", "tetapi", "namun", "justru"}


def _normalize(value: str) -> str:
    normalized = value.casefold().replace("_", " ")
    return re.sub(r"[^\w\s]", " ", normalized, flags=re.UNICODE).strip()


def _tokens(value: str) -> list[str]:
    return [token for token in _normalize(value).split() if token]


def _contains_unnegated_term(tokens: list[str], term: str) -> bool:
    term_tokens = _tokens(term)
    if not term_tokens or len(term_tokens) > len(tokens):
        return False

    width = len(term_tokens)
    for index in range(len(tokens) - width + 1):
        if tokens[index : index + width] != term_tokens:
            continue
        preceding = tokens[max(0, index - 4) : index]
        last_contrast = max(
            (
                preceding_index
                for preceding_index, token in enumerate(preceding)
                if token in _CONTRAST_TERMS
            ),
            default=-1,
        )
        if not any(token in _NEGATION_TERMS for token in preceding[last_contrast + 1 :]):
            return True
    return False


def information_request_tor_categories(purpose: str) -> tuple[str, ...]:
    purpose_tokens = _tokens(purpose)
    categories: list[str] = []
    for category, terms in _PURPOSE_RULES:
        if any(_contains_unnegated_term(purpose_tokens, term) for term in terms):
            categories.append(category)
    return tuple(categories)


def tor_required_for_purpose(purpose: str) -> bool:
    return bool(information_request_tor_categories(purpose))


TOR_REQUIRED_MESSAGE = (
    "ToR wajib diunggah karena tujuan penggunaan termasuk pengkajian, analisis, "
    "pengawasan, kontrol sosial, penelitian, pengumpulan data, pendampingan, "
    "tugas akhir, atau kegiatan sejenisnya."
)
