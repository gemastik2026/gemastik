from app.services.information_request_policy import (
    information_request_tor_categories,
    tor_required_for_purpose,
)


def test_tor_is_required_for_official_purpose_categories_and_examples() -> None:
    purposes = [
        "pengkajian kebutuhan jalan",
        "analisa anggaran",
        "pengawasan proyek",
        "kontrol sosial terhadap layanan publik",
        "penelitian untuk tugas akhir",
        "pengumpulan data lapangan",
        "pendampingan masyarakat",
        "skripsi tentang proyek jalan",
        "desain teknik untuk tugas akhir",
    ]

    for purpose in purposes:
        assert tor_required_for_purpose(purpose), purpose


def test_tor_remains_optional_for_other_purposes() -> None:
    assert tor_required_for_purpose("Untuk informasi pribadi keluarga") is False


def test_negated_category_does_not_trigger_without_another_category() -> None:
    assert tor_required_for_purpose("Bukan untuk penelitian, hanya informasi pribadi") is False
    assert tor_required_for_purpose("Bukan untuk penelitian, melainkan skripsi") is True


def test_categories_are_available_for_validation_audit() -> None:
    assert information_request_tor_categories("penelitian dan pengumpulan data") == (
        "penelitian",
        "pengumpulan data",
    )
