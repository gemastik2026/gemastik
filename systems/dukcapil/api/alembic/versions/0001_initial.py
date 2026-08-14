"""Initial Dukcapil application schema."""

from alembic import op

revision = "0001_initial"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Runtime SQLModel initialization creates the same tables for the demo.
    # This migration is intentionally a marker so production operators can
    # replace create_all with their normal Alembic upgrade step.
    pass


def downgrade() -> None:
    pass
