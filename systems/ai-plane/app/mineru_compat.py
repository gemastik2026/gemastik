from collections.abc import Mapping

from lightrag.parser.external.mineru.client import MinerURawClient

_ORIGINAL_LOCAL_FORM_DATA = MinerURawClient._local_form_data
_PATCH_MARKER = "_gemastik_fast_effort"


def force_fast_effort(form: Mapping[str, str]) -> dict[str, str]:
    return {**form, "effort": "medium"}


def enforce_mineru_high_effort() -> None:
    current = MinerURawClient._local_form_data
    if getattr(current, _PATCH_MARKER, False):
        return

    def local_form_data(client: MinerURawClient) -> dict[str, str]:
        return force_fast_effort(_ORIGINAL_LOCAL_FORM_DATA(client))

    setattr(local_form_data, _PATCH_MARKER, True)
    MinerURawClient._local_form_data = local_form_data
