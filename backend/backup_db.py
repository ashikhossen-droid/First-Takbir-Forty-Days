import os
import sqlite3
from datetime import datetime, timedelta, timezone

from db import DATA_DIR, DB_PATH, init_db

BACKUP_DIR = os.path.join(DATA_DIR, "backups")
BD_TZ = timezone(timedelta(hours=6))


def create_backup(keep_last: int = 10) -> str:
    """Create an online consistent SQLite backup and rotate older snapshots."""
    init_db()
    os.makedirs(BACKUP_DIR, exist_ok=True)
    ts = datetime.now(BD_TZ).strftime("%Y%m%d_%H%M%S")
    dest_path = os.path.join(BACKUP_DIR, f"first_takbir_backup_{ts}.db")

    src = sqlite3.connect(DB_PATH)
    dst = sqlite3.connect(dest_path)
    try:
        src.backup(dst)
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


def optimize_db() -> None:
    """Run SQLite PRAGMA optimize and VACUUM cleanly."""
    init_db()
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute("PRAGMA optimize;")
        conn.execute("VACUUM;")
        conn.commit()
    finally:
        conn.close()


if __name__ == "__main__":
    optimize_db()
    out = create_backup()
    print("Database optimized and backed up to:", out)
