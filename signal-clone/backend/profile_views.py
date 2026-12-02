"""Record a signed-in visitor once per profile or view type."""
from sqlalchemy.dialects.postgresql import insert as postgres_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from models import db


def record_unique_view(model, **identity):
    table = model.__table__
    insert = postgres_insert if db.engine.dialect.name == 'postgresql' else sqlite_insert
    statement = insert(table).values(**identity).on_conflict_do_nothing(
        index_elements=list(table.primary_key.columns),
    )
    return db.session.execute(statement).rowcount == 1
