from lightrag.parser.external.mineru.client import MinerURawClient

from app.mineru_compat import enforce_mineru_high_effort, force_high_effort


def test_high_effort_is_injected_without_mutating_other_fields() -> None:
    original = {
        "backend": "hybrid-auto-engine",
        "image_analysis": "true",
        "table_enable": "true",
        "formula_enable": "true",
    }
    result = force_high_effort(original)
    assert result == {**original, "effort": "high"}
    assert "effort" not in original


def test_pinned_lightrag_client_sends_high_effort() -> None:
    client = object.__new__(MinerURawClient)
    client.language = "id"
    client.local_backend = "hybrid-auto-engine"
    client.local_parse_method = "auto"
    client.enable_formula = True
    client.enable_table = True
    client.local_image_analysis = True
    client.local_start_page_id = 0
    client.local_end_page_id = 99999
    enforce_mineru_high_effort()
    enforce_mineru_high_effort()
    assert client._local_form_data()["effort"] == "high"
