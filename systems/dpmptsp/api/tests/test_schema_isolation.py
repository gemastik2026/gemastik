from sqlmodel import SQLModel

from systems.dpmptsp.api.app import models as dpmptsp_models


def test_dpmptsp_tables_are_prefixed_and_do_not_overlap_dukcapil():
    own = {dpmptsp_models.Application.__tablename__, dpmptsp_models.ApplicationEvent.__tablename__}
    assert own == {"dpmptsp_applications", "dpmptsp_application_events"}
    assert all(name.startswith("dpmptsp_") for name in own)
    assert "dukcapil_applications" not in own
    assert "dukcapil_application_events" not in own
    assert all(
        name.startswith("dukcapil_") or name.startswith("dpmptsp_")
        for name in SQLModel.metadata.tables
    )
