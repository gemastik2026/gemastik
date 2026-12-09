"""Add the isolated Dukcapil admin identity and audit actor."""

from alembic import op
import sqlalchemy as sa

revision = "0002_admin_auth"
down_revision = "0001_initial"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "dukcapil_admin_users",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column("username", sa.String(length=100), nullable=False),
        sa.Column("hashed_password", sa.String(length=255), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("username"),
    )
    op.create_index(
        "ix_dukcapil_admin_users_username", "dukcapil_admin_users", ["username"], unique=True
    )
    op.add_column(
        "dukcapil_application_events",
        sa.Column("actor_admin_id", sa.String(length=36), nullable=True),
    )
    op.create_index(
        "ix_dukcapil_application_events_actor_admin_id",
        "dukcapil_application_events",
        ["actor_admin_id"],
    )


def downgrade() -> None:
    op.drop_index(
        "ix_dukcapil_application_events_actor_admin_id", table_name="dukcapil_application_events"
    )
    op.drop_column("dukcapil_application_events", "actor_admin_id")
    op.drop_index("ix_dukcapil_admin_users_username", table_name="dukcapil_admin_users")
    op.drop_table("dukcapil_admin_users")
