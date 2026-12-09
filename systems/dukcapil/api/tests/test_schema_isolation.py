from sqlmodel import SQLModel

from systems.dukcapil.api.app import models as dukcapil_models


def test_dukcapil_tables_are_prefixed_and_do_not_overlap_dpmptsp():
    own = {
        dukcapil_models.Application.__tablename__,
        dukcapil_models.ApplicationEvent.__tablename__,
    }
    assert own == {"dukcapil_applications", "dukcapil_application_events"}
    assert all(name.startswith("dukcapil_") for name in own)
    assert "dpmptsp_applications" not in own
    assert "dpmptsp_application_events" not in own
    assert all(
        name.startswith("dukcapil_") or name.startswith("dpmptsp_")
        for name in SQLModel.metadata.tables
    )
