"""Phase 8 upload idempotency.

Revision ID: 8f4c2d1a9b70
Revises: cf2926626625
"""

from alembic import op
import sqlalchemy as sa

revision = "8f4c2d1a9b70"
down_revision = "cf2926626625"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("ticket") as batch_op:
        batch_op.add_column(sa.Column("client_capture_id", sa.String(), nullable=True))
        batch_op.create_index("ix_ticket_client_capture_id", ["client_capture_id"], unique=False)
        batch_op.create_unique_constraint("uq_ticket_client_capture_id", ["client_capture_id"])


def downgrade() -> None:
    with op.batch_alter_table("ticket") as batch_op:
        batch_op.drop_constraint("uq_ticket_client_capture_id", type_="unique")
        batch_op.drop_index("ix_ticket_client_capture_id")
        batch_op.drop_column("client_capture_id")
