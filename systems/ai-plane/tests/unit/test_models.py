from app.models import model_profile, normalize_reference


def test_model_profile_assigns_all_roles() -> None:
    profile = model_profile()
    assert profile == {
        "extract": {"model": "gemma4:31b", "thinking": False, "num_ctx": 32768},
        "query": {"model": "gemma4:31b", "thinking": True, "num_ctx": 32768},
        "keyword": {"model": "qwen3:8b", "thinking": False, "num_ctx": 32768},
        "vlm": {"model": "gemma4:31b", "thinking": False, "num_ctx": 32768},
        "embedding": {"model": "bge-m3", "dimensions": 1024, "prefix_policy": "none"},
        "reranker": {"model": "BAAI/bge-reranker-v2-m3"},
    }


def test_reference_projection_strips_parser_hint_and_extension() -> None:
    key = "a" * 64
    assert normalize_reference(f"/data/{key}.[mineru-iteP].pdf") == key
    assert normalize_reference(key) == key
