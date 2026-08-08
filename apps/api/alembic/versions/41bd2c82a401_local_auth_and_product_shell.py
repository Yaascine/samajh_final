"""Local authentication, account administration, and session archiving.

Revision ID: 41bd2c82a401
Revises: 8f4c2d1a9b70
"""

from alembic import op
import sqlalchemy as sa

revision = "41bd2c82a401"
down_revision = "8f4c2d1a9b70"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Create the auth schema, tolerating old startup create_all drift.

    Builds briefly containing the new SQLModel metadata could create these
    tables before Alembic ran. Recognising that exact additive state is safe;
    no existing table or row is replaced.
    """
    tables = set(sa.inspect(op.get_bind()).get_table_names())

    if "user_account" not in tables:
        op.create_table(
            "user_account",
            sa.Column("id", sa.Integer(), nullable=False),
            sa.Column("username", sa.String(), nullable=False),
            sa.Column("password_hash", sa.String(), nullable=False),
            sa.Column("role", sa.Enum("TEACHER", "ADMIN", name="accountrole"), nullable=False),
            sa.Column("teacher_id", sa.Integer(), nullable=True),
            sa.Column("is_active", sa.Boolean(), nullable=False),
            sa.Column("must_change_password", sa.Boolean(), nullable=False),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.Column("updated_at", sa.DateTime(), nullable=False),
            sa.Column("last_login_at", sa.DateTime(), nullable=True),
            sa.ForeignKeyConstraint(["teacher_id"], ["teacher.id"]),
            sa.PrimaryKeyConstraint("id"),
            sa.UniqueConstraint("username", name="uq_user_account_username"),
        )
        op.create_index("ix_user_account_username", "user_account", ["username"])
        op.create_index("ix_user_account_role", "user_account", ["role"])
        op.create_index("ix_user_account_teacher_id", "user_account", ["teacher_id"])
        op.create_index("ix_user_account_is_active", "user_account", ["is_active"])

    if "login_session" not in tables:
        op.create_table(
            "login_session",
            sa.Column("id", sa.Integer(), nullable=False),
            sa.Column("user_id", sa.Integer(), nullable=False),
            sa.Column("token_hash", sa.String(), nullable=False),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.Column("expires_at", sa.DateTime(), nullable=False),
            sa.Column("last_seen_at", sa.DateTime(), nullable=False),
            sa.ForeignKeyConstraint(["user_id"], ["user_account.id"]),
            sa.PrimaryKeyConstraint("id"),
            sa.UniqueConstraint("token_hash", name="uq_login_session_token_hash"),
        )
        op.create_index("ix_login_session_user_id", "login_session", ["user_id"])
        op.create_index("ix_login_session_token_hash", "login_session", ["token_hash"])
        op.create_index("ix_login_session_expires_at", "login_session", ["expires_at"])

    if "audit_event" not in tables:
        op.create_table(
            "audit_event",
            sa.Column("id", sa.Integer(), nullable=False),
            sa.Column("actor_user_id", sa.Integer(), nullable=True),
            sa.Column("event_type", sa.String(), nullable=False),
            sa.Column("target_type", sa.String(), nullable=True),
            sa.Column("target_id", sa.String(), nullable=True),
            sa.Column("detail_json", sa.JSON(), nullable=True),
            sa.Column("ip_address", sa.String(), nullable=True),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.ForeignKeyConstraint(["actor_user_id"], ["user_account.id"]),
            sa.PrimaryKeyConstraint("id"),
        )
        op.create_index("ix_audit_event_actor_user_id", "audit_event", ["actor_user_id"])
        op.create_index("ix_audit_event_event_type", "audit_event", ["event_type"])
        op.create_index("ix_audit_event_created_at", "audit_event", ["created_at"])

    if "system_setting" not in tables:
        op.create_table(
            "system_setting",
            sa.Column("key", sa.String(), nullable=False),
            sa.Column("value", sa.String(), nullable=False),
            sa.Column("updated_by_user_id", sa.Integer(), nullable=True),
            sa.Column("updated_at", sa.DateTime(), nullable=False),
            sa.ForeignKeyConstraint(["updated_by_user_id"], ["user_account.id"]),
            sa.PrimaryKeyConstraint("key"),
        )

    session_columns = {column["name"] for column in sa.inspect(op.get_bind()).get_columns("class_session")}
    if "archived_at" not in session_columns:
        with op.batch_alter_table("class_session") as batch_op:
            batch_op.add_column(sa.Column("archived_at", sa.DateTime(), nullable=True))
            batch_op.create_index("ix_class_session_archived_at", ["archived_at"])


def downgrade() -> None:
    with op.batch_alter_table("class_session") as batch_op:
        batch_op.drop_index("ix_class_session_archived_at")
        batch_op.drop_column("archived_at")
    op.drop_table("system_setting")
    op.drop_table("audit_event")
    op.drop_table("login_session")
    op.drop_table("user_account")
