import os
import sqlite3
from datetime import datetime, timedelta, timezone

from db import DATA_DIR, DB_PATH, init_db

BACKUP_DIR = (
    os.path.join(os.path.dirname(os.path.abspath(DB_PATH)), "backups")
    if "FT_DB_PATH" in os.environ
    else os.path.join(DATA_DIR, "backups")
)
BD_TZ = timezone(timedelta(hours=6))


class DatabaseBusyError(RuntimeError):
    """Raised when SQLite is locked or busy during maintenance."""


def create_backup(keep_last: int = 10) -> str:
    """Create an online consistent SQLite backup and rotate older snapshots."""
    init_db()
    os.makedirs(BACKUP_DIR, exist_ok=True)
    ts = datetime.now(BD_TZ).strftime("%Y%m%d_%H%M%S")
    dest_path = os.path.join(BACKUP_DIR, f"first_takbir_backup_{ts}.db")

    src = sqlite3.connect(DB_PATH, timeout=5.0)
    dst = sqlite3.connect(dest_path, timeout=5.0)
    try:
        src.execute("PRAGMA busy_timeout = 5000;")
        src.backup(dst)
    except sqlite3.OperationalError as exc:
        if "locked" in str(exc).lower() or "busy" in str(exc).lower():
            raise DatabaseBusyError("Database is currently busy; please retry backup shortly.") from exc
        raise
    finally:
        dst.close()
        src.close()

    # Rotate old backups
    files = sorted(
        [f for f in os.listdir(BACKUP_DIR) if f.endswith(".db")],
        reverse=True,
    )
    for old_name in files[keep_last:]:
        try:
            os.remove(os.path.join(BACKUP_DIR, old_name))
        except OSError:
            pass
    return dest_path


def optimize_database() -> None:
    """Checkpoint WAL and run SQLite PRAGMA optimize and VACUUM cleanly."""
    init_db()
    conn = sqlite3.connect(DB_PATH, timeout=5.0)
    try:
        conn.execute("PRAGMA busy_timeout = 5000;")
        res = conn.execute("PRAGMA wal_checkpoint(TRUNCATE);").fetchone()
        if res and res[0] == 1:
            raise DatabaseBusyError("Database WAL checkpoint is blocked by an active connection.")
        conn.execute("PRAGMA optimize;")
        conn.commit()
        conn.execute("VACUUM;")
        conn.commit()
    except sqlite3.OperationalError as exc:
        if "locked" in str(exc).lower() or "busy" in str(exc).lower():
            raise DatabaseBusyError("Database is busy during optimization; please try again.") from exc
        raise
    finally:
        conn.close()


optimize_db = optimize_database


if __name__ == "__main__":
    optimize_database()
    out = create_backup()
    print("Database optimized and backed up to:", out)
