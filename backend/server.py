import base64
import csv
import io
import json
import mimetypes
import os
import re
import secrets
import smtplib
from datetime import datetime, timedelta
from email.message import EmailMessage
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from backup_db import create_backup, optimize_db
from db import (
    BASE_DIR,
    BD_TZ,
    UPLOAD_DIR,
    get_conn,
    hash_password,
    init_db,
    now_bd_iso,
    today_bd_str,
    verify_password,
)


def is_valid_contact(contact: str) -> tuple[bool, str]:
    """Return (valid, contact_type) for Gmail/email or mobile number."""
    c = contact.strip().lower()
    if re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", c):
        return True, "gmail"
    cleaned_phone = re.sub(r"[\s\-]", "", c)
    if re.match(r"^\+?[0-9]{10,15}$", cleaned_phone):
        return True, "mobile"
    return False, ""


def try_send_email_otp(recipient: str, otp_code: str) -> bool:
    host = os.environ.get("SMTP_HOST", "").strip()
    user = os.environ.get("SMTP_USER", "").strip()
    pwd = os.environ.get("SMTP_PASS", "").strip()
    port = int(os.environ.get("SMTP_PORT", "587"))
    if not (host and user and pwd):
        return False
    try:
        msg = EmailMessage()
        msg["Subject"] = "First Takbir 40 Days — Verification Code"
        msg["From"] = user
        msg["To"] = recipient
        msg.set_content(f"Your verification code for First Takbir 40 Days is: {otp_code} (valid for 10 minutes).")
        with smtplib.SMTP(host, port, timeout=10) as s:
            s.starttls()
            s.login(user, pwd)
            s.send_message(msg)
        return True
    except Exception:
        return False

ROOT_DIR = os.path.dirname(BASE_DIR)
FRONTEND_DIR = os.path.join(ROOT_DIR, "frontend")
ADMIN_DIR = os.path.join(ROOT_DIR, "admin-panel")


def parse_multipart_form(content_type: str, body: bytes):
    """Parse multipart/form-data cleanly without relying on deprecated cgi module."""
    match = re.search(r'boundary=([^;]+)', content_type)
    if not match:
        return {}, {}
    boundary = match.group(1).strip().strip('"').encode("utf-8")
    parts = body.split(b"--" + boundary)
    fields = {}
    files = {}
    for part in parts:
        if not part or part in (b"--\r\n", b"--", b"\r\n"):
            continue
        if part.startswith(b"\r\n"):
            part = part[2:]
        if part.endswith(b"\r\n"):
            part = part[:-2]
        if part.endswith(b"--"):
            continue
        header_end = part.find(b"\r\n\r\n")
        if header_end == -1:
            continue
        raw_headers = part[:header_end].decode("utf-8", errors="replace")
        content = part[header_end + 4 :]
        disp_match = re.search(r'name="([^"]+)"', raw_headers)
        if not disp_match:
            continue
        field_name = disp_match.group(1)
        file_match = re.search(r'filename="([^"]*)"', raw_headers)
        if file_match and file_match.group(1):
            files[field_name] = {
                "filename": os.path.basename(file_match.group(1)),
                "data": content,
            }
        else:
            fields[field_name] = content.decode("utf-8", errors="replace")
    return fields, files


def sanitize_filename(name: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9._-]", "_", name)
    return cleaned or f"resource_{secrets.token_hex(4)}.pdf"


def calculate_streak(prayer_rows) -> tuple[int, int]:
    """Return (current_day_streak_of_5_takbir, total_takbir_count)."""
    by_day = {}
    total_takbir = 0
    for r in prayer_rows:
        d = r["day_number"]
        by_day.setdefault(d, 0)
        if r["got_first_takbir"] == 1:
            by_day[d] += 1
            total_takbir += 1
    if not by_day:
        return 0, 0
    max_day = max(by_day.keys())
    streak = 0
    for d in range(max_day, 0, -1):
        if by_day.get(d, 0) == 5:
            streak += 1
        elif d == max_day and by_day.get(d, 0) > 0:
            # Today in progress: keep checking previous completed days
            continue
        else:
            break
    return streak, total_takbir


class AppHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format, *args):
        # Clean concise logging
        print(f"[{now_bd_iso()}] {self.address_string()} - {format % args}")

    def send_cors_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")

    def send_json(self, status: int, payload):
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_cors_headers()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def send_bytes(self, status: int, content_type: str, data: bytes, extra_headers=None):
        self.send_response(status)
        self.send_cors_headers()
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def read_body(self) -> bytes:
        length = int(self.headers.get("Content-Length", 0))
        if length <= 0:
            return b""
        return self.rfile.read(length)

    def read_json(self):
        raw = self.read_body()
        if not raw:
            return {}
        return json.loads(raw.decode("utf-8"))

    def get_auth_user(self, conn):
        auth = self.headers.get("Authorization", "")
        token = ""
        if auth.startswith("Bearer "):
            token = auth[7:].strip()
        if not token:
            parsed = urlparse(self.path)
            qs = parse_qs(parsed.query)
            token = qs.get("token", [""])[0]
        if not token:
            return None
        row = conn.execute(
            """
            SELECT u.*, b.name AS batch_name
            FROM sessions s
            JOIN users u ON u.id = s.user_id
            JOIN batches b ON b.id = u.batch_id
            WHERE s.token = ?
            """,
            (token,),
        ).fetchone()
        return row

    def require_user(self, conn):
        user = self.get_auth_user(conn)
        if not user:
            self.send_json(401, {"error": "Authentication required", "error_bn": "দয়া করে আগে লগইন করুন।"})
            return None
        return user

    def require_admin(self, conn):
        user = self.require_user(conn)
        if not user:
            return None
        if user["role"] not in ("admin", "scholar"):
            self.send_json(403, {"error": "Admin access required", "error_bn": "শুধুমাত্র অ্যাডমিন প্রবেশ করতে পারবেন।"})
            return None
        return user

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_cors_headers()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def serve_static_file(self, base_dir: str, rel_path: str):
        clean_rel = rel_path.lstrip("/").split("?")[0]
        if not clean_rel or clean_rel.endswith("/"):
            clean_rel = "index.html"
        target = os.path.abspath(os.path.join(base_dir, clean_rel))
        if not target.startswith(os.path.abspath(base_dir)):
            self.send_json(403, {"error": "Forbidden"})
            return
        if not os.path.isfile(target):
            target = os.path.join(base_dir, "index.html")
        if not os.path.isfile(target):
            self.send_json(404, {"error": "Not found"})
            return
        ctype, _ = mimetypes.guess_type(target)
        if not ctype:
            ctype = "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
            ctype = f"{ctype}; charset=utf-8"
        with open(target, "rb") as f:
            self.send_bytes(200, ctype, f.read(), {"Cache-Control": "no-cache"})

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)

        # Static routes for convenience
        if not path.startswith("/api/"):
            if path == "/admin" or path.startswith("/admin/"):
                sub = path[len("/admin") :]
                if not sub or sub == "/":
                    sub = "/index.html"
                self.serve_static_file(ADMIN_DIR, sub)
                return
            self.serve_static_file(FRONTEND_DIR, path)
            return

        conn = get_conn()
        try:
            if path == "/api/health":
                self.send_json(200, {"status": "ok", "time": now_bd_iso(), "today": today_bd_str()})
                return

            if path == "/api/batches":
                rows = conn.execute(
                    """
                    SELECT b.id, b.name, b.description, b.start_date, b.is_active,
                           COUNT(CASE WHEN u.role='student' THEN 1 END) AS student_count
                    FROM batches b
                    LEFT JOIN users u ON u.batch_id = b.id
                    GROUP BY b.id
                    ORDER BY b.id ASC
                    """
                ).fetchall()
                self.send_json(200, {"batches": [dict(r) for r in rows]})
                return

            if path == "/api/me":
                user = self.require_user(conn)
                if not user:
                    return
                u = dict(user)
                u.pop("password_hash", None)
                u["prayer_times"] = json.loads(u.get("prayer_times_json") or "{}")
                self.send_json(200, {"user": u})
                return

            if path == "/api/checklist/items":
                items = conn.execute("SELECT * FROM checklist_items ORDER BY id ASC").fetchall()
                self.send_json(200, {"items": [dict(i) for i in items]})
                return

            if path == "/api/duas":
                duas = conn.execute("SELECT * FROM duas ORDER BY id ASC").fetchall()
                self.send_json(200, {"duas": [dict(d) for d in duas]})
                return

            if path == "/api/hadith-of-the-day":
                hadiths = conn.execute("SELECT * FROM hadiths ORDER BY id ASC").fetchall()
                if not hadiths:
                    self.send_json(200, {"hadith": None})
                    return
                day_ordinal = int(today_bd_str().replace("-", ""))
                chosen = dict(hadiths[day_ordinal % len(hadiths)])
                self.send_json(200, {"hadith": chosen, "all": [dict(h) for h in hadiths]})
                return

            if path == "/api/prayers":
                user = self.require_user(conn)
                if not user:
                    return
                rows = conn.execute(
                    "SELECT * FROM prayer_logs WHERE user_id = ? ORDER BY day_number ASC, id ASC",
                    (user["id"],),
                ).fetchall()
                rows_list = [dict(r) for r in rows]
                streak, total_takbir = calculate_streak(rows_list)
                self.send_json(
                    200,
                    {
                        "logs": rows_list,
                        "stats": {
                            "streak": streak,
                            "total_takbir": total_takbir,
                            "max_takbir": 200,
                            "total_logged": len(rows_list),
                        },
                    },
                )
                return

            if path == "/api/checklist":
                user = self.require_user(conn)
                if not user:
                    return
                month = qs.get("month", [None])[0]
                day = qs.get("day", [None])[0]
                if month and day:
                    rows = conn.execute(
                        "SELECT * FROM checklist_logs WHERE user_id = ? AND month_number = ? AND day_of_month = ?",
                        (user["id"], int(month), int(day)),
                    ).fetchall()
                elif month:
                    rows = conn.execute(
                        "SELECT * FROM checklist_logs WHERE user_id = ? AND month_number = ? ORDER BY day_of_month ASC, item_id ASC",
                        (user["id"], int(month)),
                    ).fetchall()
                else:
                    rows = conn.execute(
                        "SELECT * FROM checklist_logs WHERE user_id = ? ORDER BY month_number ASC, day_of_month ASC, item_id ASC",
                        (user["id"],),
                    ).fetchall()
                self.send_json(200, {"logs": [dict(r) for r in rows]})
                return

            if path == "/api/extras":
                user = self.require_user(conn)
                if not user:
                    return
                rows = conn.execute(
                    "SELECT * FROM daily_extras WHERE user_id = ? ORDER BY log_date DESC",
                    (user["id"],),
                ).fetchall()
                self.send_json(200, {"extras": [dict(r) for r in rows]})
                return

            if path == "/api/feedback":
                user = self.require_user(conn)
                if not user:
                    return
                rows = conn.execute(
                    """
                    SELECT f.*, a.name AS admin_name
                    FROM admin_feedback f
                    JOIN users a ON a.id = f.admin_id
                    WHERE f.student_id = ?
                    ORDER BY f.id DESC
                    """,
                    (user["id"],),
                ).fetchall()
                self.send_json(200, {"feedback": [dict(r) for r in rows]})
                return

            if path == "/api/notices":
                user = self.require_user(conn)
                if not user:
                    return
                rows = conn.execute(
                    """
                    SELECT n.*, b.name AS batch_name
                    FROM notices n
                    LEFT JOIN batches b ON b.id = n.batch_id
                    WHERE n.batch_id IS NULL OR n.batch_id = ?
                    ORDER BY n.id DESC
                    """,
                    (user["batch_id"],),
                ).fetchall()
                self.send_json(200, {"notices": [dict(r) for r in rows]})
                return

            if path == "/api/resources":
                user = self.require_user(conn)
                if not user:
                    return
                if user["role"] in ("admin", "scholar"):
                    rows = conn.execute(
                        """
                        SELECT r.*, b.name AS batch_name,
                               (SELECT COUNT(*) FROM quizzes q WHERE q.resource_id = r.id) AS quiz_count,
                               (SELECT q.id FROM quizzes q WHERE q.resource_id = r.id LIMIT 1) AS quiz_id,
                               (SELECT COUNT(*) FROM quiz_questions qq JOIN quizzes q ON q.id = qq.quiz_id WHERE q.resource_id = r.id) AS question_count
                        FROM resources r
                        LEFT JOIN batches b ON b.id = r.batch_id
                        ORDER BY r.id DESC
                        """
                    ).fetchall()
                else:
                    rows = conn.execute(
                        """
                        SELECT r.*, b.name AS batch_name,
                               (SELECT COUNT(*) FROM quizzes q WHERE q.resource_id = r.id) AS quiz_count,
                               (SELECT q.id FROM quizzes q WHERE q.resource_id = r.id LIMIT 1) AS quiz_id,
                               (SELECT COUNT(*) FROM quiz_questions qq JOIN quizzes q ON q.id = qq.quiz_id WHERE q.resource_id = r.id) AS question_count
                        FROM resources r
                        LEFT JOIN batches b ON b.id = r.batch_id
                        WHERE r.batch_id IS NULL OR r.batch_id = ?
                        ORDER BY r.id DESC
                        """,
                        (user["batch_id"],),
                    ).fetchall()
                self.send_json(200, {"resources": [dict(r) for r in rows]})
                return

            if path.startswith("/api/resources/") and path.endswith("/download"):
                parts = path.strip("/").split("/")
                if len(parts) == 4 and parts[2].isdigit():
                    res_id = int(parts[2])
                    row = conn.execute("SELECT * FROM resources WHERE id = ?", (res_id,)).fetchone()
                    if not row or not row["file_path"] or not os.path.isfile(row["file_path"]):
                        self.send_json(404, {"error": "File not found"})
                        return
                    with open(row["file_path"], "rb") as f:
                        data = f.read()
                    self.send_bytes(
                        200,
                        "application/pdf",
                        data,
                        {"Content-Disposition": f'inline; filename="{row["file_name"]}"'},
                    )
                    return

            if path.startswith("/api/quizzes/"):
                user = self.require_user(conn)
                if not user:
                    return
                parts = path.strip("/").split("/")
                if len(parts) == 3 and parts[2].isdigit():
                    quiz_id = int(parts[2])
                    quiz = conn.execute("SELECT * FROM quizzes WHERE id = ?", (quiz_id,)).fetchone()
                    if not quiz:
                        self.send_json(404, {"error": "Quiz not found"})
                        return
                    qs_rows = conn.execute(
                        "SELECT id, question_bn, question_en, options_json, correct_index, explanation_bn, explanation_en FROM quiz_questions WHERE quiz_id = ? ORDER BY id ASC",
                        (quiz_id,),
                    ).fetchall()
                    questions = []
                    for r in qs_rows:
                        d = dict(r)
                        d["options"] = json.loads(d.pop("options_json"))
                        if user["role"] == "student":
                            # Keep correct_index out until submitted; grading returns full answers
                            d.pop("correct_index", None)
                        questions.append(d)
                    attempts = conn.execute(
                        "SELECT id, score, total_questions, created_at FROM quiz_attempts WHERE quiz_id = ? AND user_id = ? ORDER BY id DESC",
                        (quiz_id, user["id"]),
                    ).fetchall()
                    self.send_json(
                        200,
                        {
                            "quiz": dict(quiz),
                            "questions": questions,
                            "attempts": [dict(a) for a in attempts],
                        },
                    )
                    return

            if path == "/api/qa":
                user = self.require_user(conn)
                if not user:
                    return
                rows = conn.execute(
                    """
                    SELECT q.*, u.name AS student_name, u.roll AS student_roll, b.name AS batch_name
                    FROM qa_questions q
                    JOIN users u ON u.id = q.user_id
                    JOIN batches b ON b.id = q.batch_id
                    ORDER BY q.id DESC
                    """
                ).fetchall()
                self.send_json(200, {"questions": [dict(r) for r in rows]})
                return

            if path == "/api/leaderboard":
                user = self.require_user(conn)
                if not user:
                    return
                batch_id = qs.get("batch_id", [str(user["batch_id"])])[0]
                rows = conn.execute(
                    """
                    SELECT u.id, u.name, u.roll, b.name AS batch_name,
                           COALESCE(SUM(CASE WHEN p.got_first_takbir = 1 THEN 1 ELSE 0 END), 0) AS takbir_count,
                           COALESCE((SELECT COUNT(*) FROM checklist_logs c WHERE c.user_id = u.id AND c.completed = 1), 0) AS checklist_count
                    FROM users u
                    JOIN batches b ON b.id = u.batch_id
                    LEFT JOIN prayer_logs p ON p.user_id = u.id
                    WHERE u.role = 'student' AND u.batch_id = ?
                    GROUP BY u.id
                    ORDER BY takbir_count DESC, checklist_count DESC, u.roll ASC
                    LIMIT 25
                    """,
                    (int(batch_id),),
                ).fetchall()
                self.send_json(200, {"leaderboard": [dict(r) for r in rows]})
                return

            # ================= ADMIN ROUTES =================
            if path == "/api/admin/overview":
                admin = self.require_admin(conn)
                if not admin:
                    return
                batches = conn.execute(
                    """
                    SELECT b.id, b.name, b.description, b.start_date, b.is_active,
                           COUNT(CASE WHEN u.role='student' THEN 1 END) AS student_count
                    FROM batches b
                    LEFT JOIN users u ON u.batch_id = b.id
                    GROUP BY b.id
                    ORDER BY b.id ASC
                    """
                ).fetchall()
                total_students = conn.execute("SELECT COUNT(*) FROM users WHERE role='student'").fetchone()[0]
                total_takbir = conn.execute("SELECT COUNT(*) FROM prayer_logs WHERE got_first_takbir=1").fetchone()[0]
                total_checklist = conn.execute("SELECT COUNT(*) FROM checklist_logs WHERE completed=1").fetchone()[0]
                unanswered_qa = conn.execute("SELECT COUNT(*) FROM qa_questions WHERE answer_text = ''").fetchone()[0]
                recent_reasons = conn.execute(
                    """
                    SELECT p.user_id, u.name AS student_name, u.roll AS student_roll, b.name AS batch_name,
                           p.day_number, p.waqt, p.prayed_status, p.description, p.updated_at
                    FROM prayer_logs p
                    JOIN users u ON u.id = p.user_id
                    JOIN batches b ON b.id = u.batch_id
                    WHERE p.description != ''
                    ORDER BY p.updated_at DESC
                    LIMIT 15
                    """
                ).fetchall()
                needs_attention = conn.execute(
                    """
                    SELECT u.id, u.name, u.roll, b.name AS batch_name,
                           COALESCE(SUM(CASE WHEN p.got_first_takbir=1 THEN 1 ELSE 0 END), 0) AS takbir_count,
                           MAX(p.updated_at) AS last_active
                    FROM users u
                    JOIN batches b ON b.id = u.batch_id
                    LEFT JOIN prayer_logs p ON p.user_id = u.id
                    WHERE u.role = 'student'
                    GROUP BY u.id
                    HAVING takbir_count = 0 OR last_active IS NULL
                    ORDER BY u.id DESC
                    LIMIT 15
                    """
                ).fetchall()
                self.send_json(
                    200,
                    {
                        "batches": [dict(b) for b in batches],
                        "summary": {
                            "total_batches": len(batches),
                            "total_students": total_students,
                            "total_takbir_logs": total_takbir,
                            "total_checklist_done": total_checklist,
                            "unanswered_qa": unanswered_qa,
                        },
                        "recent_reasons": [dict(r) for r in recent_reasons],
                        "needs_attention": [dict(r) for r in needs_attention],
                    },
                )
                return

            if path == "/api/admin/students":
                admin = self.require_admin(conn)
                if not admin:
                    return
                batch_id = qs.get("batch_id", [None])[0]
                search = qs.get("search", [""])[0].strip().lower()
                query = """
                    SELECT u.id, u.name, u.roll, u.batch_id, b.name AS batch_name,
                           u.contact, u.contact_type, u.role, u.start_date, u.created_at,
                           COALESCE(SUM(CASE WHEN p.got_first_takbir=1 THEN 1 ELSE 0 END), 0) AS takbir_count,
                           COALESCE(COUNT(DISTINCT p.day_number), 0) AS days_logged,
                           COALESCE((SELECT COUNT(*) FROM checklist_logs c WHERE c.user_id = u.id AND c.completed=1), 0) AS checklist_done,
                           COALESCE((SELECT COUNT(*) FROM quiz_attempts qa WHERE qa.user_id = u.id), 0) AS quizzes_taken
                    FROM users u
                    JOIN batches b ON b.id = u.batch_id
                    LEFT JOIN prayer_logs p ON p.user_id = u.id
                    WHERE 1=1
                """
                params = []
                if batch_id and batch_id != "all":
                    query += " AND u.batch_id = ?"
                    params.append(int(batch_id))
                query += " GROUP BY u.id ORDER BY CASE WHEN u.role='student' THEN 0 ELSE 1 END, b.id ASC, u.roll ASC"
                rows = [dict(r) for r in conn.execute(query, params).fetchall()]
                if search:
                    rows = [
                        r
                        for r in rows
                        if search in r["name"].lower()
                        or search in r["roll"].lower()
                        or search in r["contact"].lower()
                    ]
                self.send_json(200, {"students": rows})
                return

            if path.startswith("/api/admin/students/") and not path.endswith("/export"):
                admin = self.require_admin(conn)
                if not admin:
                    return
                parts = path.strip("/").split("/")
                if len(parts) == 4 and parts[3].isdigit():
                    sid = int(parts[3])
                    student = conn.execute(
                        """
                        SELECT u.id, u.name, u.roll, u.batch_id, b.name AS batch_name,
                               u.contact, u.contact_type, u.start_date, u.created_at
                        FROM users u
                        JOIN batches b ON b.id = u.batch_id
                        WHERE u.id = ? AND u.role = 'student'
                        """,
                        (sid,),
                    ).fetchone()
                    if not student:
                        self.send_json(404, {"error": "Student not found"})
                        return
                    prayers = [
                        dict(r)
                        for r in conn.execute(
                            "SELECT * FROM prayer_logs WHERE user_id = ? ORDER BY day_number ASC, id ASC",
                            (sid,),
                        ).fetchall()
                    ]
                    streak, total_takbir = calculate_streak(prayers)
                    checklist = [
                        dict(r)
                        for r in conn.execute(
                            """
                            SELECT c.*, i.title_bn, i.title_en
                            FROM checklist_logs c
                            JOIN checklist_items i ON i.id = c.item_id
                            WHERE c.user_id = ?
                            ORDER BY c.month_number ASC, c.day_of_month ASC, c.item_id ASC
                            """,
                            (sid,),
                        ).fetchall()
                    ]
                    extras = [
                        dict(r)
                        for r in conn.execute(
                            "SELECT * FROM daily_extras WHERE user_id = ? ORDER BY log_date DESC",
                            (sid,),
                        ).fetchall()
                    ]
                    feedback = [
                        dict(r)
                        for r in conn.execute(
                            """
                            SELECT f.*, a.name AS admin_name
                            FROM admin_feedback f
                            JOIN users a ON a.id = f.admin_id
                            WHERE f.student_id = ?
                            ORDER BY f.id DESC
                            """,
                            (sid,),
                        ).fetchall()
                    ]
                    quiz_attempts = [
                        dict(r)
                        for r in conn.execute(
                            """
                            SELECT qa.*, q.title_bn, q.title_en
                            FROM quiz_attempts qa
                            JOIN quizzes q ON q.id = qa.quiz_id
                            WHERE qa.user_id = ?
                            ORDER BY qa.id DESC
                            """,
                            (sid,),
                        ).fetchall()
                    ]
                    self.send_json(
                        200,
                        {
                            "student": dict(student),
                            "stats": {"streak": streak, "total_takbir": total_takbir},
                            "prayers": prayers,
                            "checklist": checklist,
                            "extras": extras,
                            "feedback": feedback,
                            "quiz_attempts": quiz_attempts,
                        },
                    )
                    return

            if path == "/api/admin/export/csv":
                admin = self.require_admin(conn)
                if not admin:
                    return
                batch_id = qs.get("batch_id", ["all"])[0]
                query = """
                    SELECT u.name, u.roll, b.name AS batch_name, u.contact,
                           COALESCE(SUM(CASE WHEN p.got_first_takbir=1 THEN 1 ELSE 0 END), 0) AS takbir_count,
                           COALESCE(COUNT(DISTINCT p.day_number), 0) AS days_logged,
                           COALESCE((SELECT COUNT(*) FROM checklist_logs c WHERE c.user_id = u.id AND c.completed=1), 0) AS checklist_done
                    FROM users u
                    JOIN batches b ON b.id = u.batch_id
                    LEFT JOIN prayer_logs p ON p.user_id = u.id
                    WHERE u.role = 'student'
                """
                params = []
                if batch_id != "all":
                    query += " AND u.batch_id = ?"
                    params.append(int(batch_id))
                query += " GROUP BY u.id ORDER BY CASE WHEN u.role='student' THEN 0 ELSE 1 END, b.id ASC, u.roll ASC"
                rows = conn.execute(query, params).fetchall()
                buf = io.StringIO()
                writer = csv.writer(buf)
                writer.writerow(["Name", "Roll", "Batch", "Contact", "First Takbir Count (40 Days)", "Days Logged", "Checklist Items Completed (4 Months)"])
                for r in rows:
                    writer.writerow([r["name"], r["roll"], r["batch_name"], r["contact"], r["takbir_count"], r["days_logged"], r["checklist_done"]])
                csv_bytes = ("\ufeff" + buf.getvalue()).encode("utf-8")
                self.send_bytes(
                    200,
                    "text/csv; charset=utf-8",
                    csv_bytes,
                    {"Content-Disposition": 'attachment; filename="first-takbir-report.csv"'},
                )
                return

            if path == "/api/admin/backup":
                admin = self.require_admin(conn)
                if not admin:
                    return
                backup_path = create_backup()
                with open(backup_path, "rb") as f:
                    data = f.read()
                fname = os.path.basename(backup_path)
                self.send_bytes(
                    200,
                    "application/octet-stream",
                    data,
                    {"Content-Disposition": f'attachment; filename="{fname}"'},
                )
                return

            if path == "/api/admin/quiz-attempts":
                admin = self.require_admin(conn)
                if not admin:
                    return
                rows = conn.execute(
                    """
                    SELECT qa.*, u.name AS student_name, u.roll AS student_roll, b.name AS batch_name,
                           q.title_bn, q.title_en
                    FROM quiz_attempts qa
                    JOIN users u ON u.id = qa.user_id
                    JOIN batches b ON b.id = u.batch_id
                    JOIN quizzes q ON q.id = qa.quiz_id
                    ORDER BY qa.id DESC
                    LIMIT 100
                    """
                ).fetchall()
                self.send_json(200, {"attempts": [dict(r) for r in rows]})
                return

            self.send_json(404, {"error": "Endpoint not found"})
        except Exception as exc:
            self.send_json(500, {"error": str(exc)})
        finally:
            conn.close()

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path
        conn = get_conn()
        try:
            # Handle multipart upload for PDF resources
            if path == "/api/admin/resources":
                admin = self.require_admin(conn)
                if not admin:
                    return
                ctype = self.headers.get("Content-Type", "")
                if "multipart/form-data" in ctype:
                    fields, files = parse_multipart_form(ctype, self.read_body())
                    title_bn = fields.get("title_bn", "").strip()
                    title_en = fields.get("title_en", "").strip() or title_bn
                    resource_type = fields.get("resource_type", "pdf")
                    batch_id_raw = fields.get("batch_id", "").strip()
                    batch_id = int(batch_id_raw) if batch_id_raw and batch_id_raw != "all" else None
                    content_text = fields.get("content_text", "").strip()
                    file_name = ""
                    file_path = ""
                    if "file" in files:
                        finfo = files["file"]
                        safe = sanitize_filename(finfo["filename"])
                        file_name = f"{secrets.token_hex(4)}_{safe}"
                        file_path = os.path.join(UPLOAD_DIR, file_name)
                        with open(file_path, "wb") as out:
                            out.write(finfo["data"])
                else:
                    data = self.read_json()
                    title_bn = (data.get("title_bn") or "").strip()
                    title_en = (data.get("title_en") or title_bn).strip()
                    resource_type = data.get("resource_type", "hadith")
                    batch_id_raw = str(data.get("batch_id") or "").strip()
                    batch_id = int(batch_id_raw) if batch_id_raw and batch_id_raw != "all" else None
                    content_text = (data.get("content_text") or "").strip()
                    file_name = ""
                    file_path = ""
                    if data.get("file_base64") and data.get("file_name"):
                        safe = sanitize_filename(data["file_name"])
                        file_name = f"{secrets.token_hex(4)}_{safe}"
                        file_path = os.path.join(UPLOAD_DIR, file_name)
                        raw_b64 = data["file_base64"].split(",")[-1]
                        with open(file_path, "wb") as out:
                            out.write(base64.b64decode(raw_b64))

                if not title_bn:
                    self.send_json(400, {"error": "Title is required", "error_bn": "শিরোনাম দেওয়া আবশ্যক।"})
                    return
                now = now_bd_iso()
                cur = conn.execute(
                    """
                    INSERT INTO resources (title_bn, title_en, resource_type, batch_id, content_text, file_name, file_path, created_by, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (title_bn, title_en, resource_type, batch_id, content_text, file_name, file_path, admin["id"], now),
                )
                conn.commit()
                self.send_json(201, {"id": cur.lastrowid, "message": "Resource published"})
                return

            data = self.read_json()

            if path == "/api/auth/send-otp":
                contact = (data.get("contact") or "").strip().lower()
                if "@" not in contact:
                    contact = re.sub(r"[\s\-]", "", contact)
                valid, contact_type = is_valid_contact(contact)
                if not valid:
                    self.send_json(
                        400,
                        {
                            "error": "Enter a valid Gmail/email or 10-15 digit mobile number.",
                            "error_bn": "সঠিক জিমেইল/ইমেইল অথবা মোবাইল নম্বর (যেমন 017xxxxxxxx) লিখুন।",
                        },
                    )
                    return
                existing = conn.execute("SELECT id FROM users WHERE contact = ?", (contact,)).fetchone()
                if existing:
                    self.send_json(
                        409,
                        {
                            "error": "Account already exists",
                            "error_bn": "এই জিমেইল বা মোবাইল নম্বর দিয়ে আগেই অ্যাকাউন্ট তৈরি করা আছে।",
                        },
                    )
                    return
                otp_code = f"{secrets.randbelow(900000) + 100000}"
                now_dt = datetime.now(BD_TZ)
                now = now_dt.strftime("%Y-%m-%d %H:%M:%S")
                expires_at = (now_dt + timedelta(minutes=10)).strftime("%Y-%m-%d %H:%M:%S")
                conn.execute(
                    """
                    INSERT INTO otp_verifications (contact, contact_type, otp_code, verified, expires_at, created_at)
                    VALUES (?, ?, ?, 0, ?, ?)
                    """,
                    (contact, contact_type, otp_code, expires_at, now),
                )
                conn.commit()
                sent_real = False
                if contact_type == "gmail":
                    sent_real = try_send_email_otp(contact, otp_code)
                print(f"[{now}] OTP for {contact} ({contact_type}): {otp_code} (smtp_sent={sent_real})")
                payload = {
                    "ok": True,
                    "contact": contact,
                    "contact_type": contact_type,
                    "delivery_mode": "smtp" if sent_real else "local_demo",
                    "message_bn": "আপনার জিমেইলে ভেরিফিকেশন কোড পাঠানো হয়েছে।" if sent_real else f"লোকাল টেস্ট মোড: ভেরিফিকেশন কোড হলো {otp_code}",
                    "message_en": "Verification code sent to your email." if sent_real else f"Local verification mode: Your OTP code is {otp_code}",
                }
                if not sent_real:
                    payload["demo_otp"] = otp_code
                self.send_json(200, payload)
                return

            if path == "/api/auth/register":
                name = (data.get("name") or "").strip()
                roll = (data.get("roll") or "").strip()
                batch_id = data.get("batch_id")
                contact = (data.get("contact") or "").strip().lower()
                if "@" not in contact:
                    contact = re.sub(r"[\s\-]", "", contact)
                password = (data.get("password") or "").strip()
                otp_code = (data.get("otp_code") or "").strip()
                if not all([name, roll, batch_id, contact, password, otp_code]):
                    self.send_json(
                        400,
                        {
                            "error": "All fields including verification code are required",
                            "error_bn": "নাম, রোল, ব্যাচ, জিমেইল/মোবাইল, পাসওয়ার্ড এবং ভেরিফিকেশন কোড দেওয়া আবশ্যক।",
                        },
                    )
                    return
                valid, contact_type = is_valid_contact(contact)
                if not valid:
                    self.send_json(
                        400,
                        {
                            "error": "Invalid email or mobile number",
                            "error_bn": "সঠিক ইমেইল অথবা মোবাইল নম্বর দিন।",
                        },
                    )
                    return
                existing = conn.execute("SELECT id FROM users WHERE contact = ?", (contact,)).fetchone()
                if existing:
                    self.send_json(
                        409,
                        {
                            "error": "Account already exists",
                            "error_bn": "এই জিমেইল বা মোবাইল নম্বর দিয়ে আগেই অ্যাকাউন্ট তৈরি করা আছে।",
                        },
                    )
                    return
                otp_row = conn.execute(
                    """
                    SELECT * FROM otp_verifications
                    WHERE contact = ? AND verified = 0
                    ORDER BY id DESC LIMIT 1
                    """,
                    (contact,),
                ).fetchone()
                if not otp_row or otp_row["otp_code"] != otp_code or otp_row["expires_at"] < now_bd_iso():
                    self.send_json(
                        400,
                        {
                            "error": "Invalid or expired verification code",
                            "error_bn": "ভেরিফিকেশন কোডটি সঠিক নয় বা মেয়াদ শেষ হয়েছে।",
                        },
                    )
                    return
                batch = conn.execute("SELECT id, name FROM batches WHERE id = ?", (int(batch_id),)).fetchone()
                if not batch:
                    self.send_json(400, {"error": "Invalid batch", "error_bn": "সঠিক ব্যাচ নির্বাচন করুন।"})
                    return
                now = now_bd_iso()
                today = today_bd_str()
                default_times = json.dumps(
                    {"fajr": "05:15", "dhuhr": "13:15", "asr": "16:15", "maghrib": "17:25", "isha": "19:30"}
                )
                conn.execute("UPDATE otp_verifications SET verified = 1 WHERE id = ?", (otp_row["id"],))
                cur = conn.execute(
                    """
                    INSERT INTO users (name, roll, batch_id, contact, contact_type, password_hash, role, is_verified, start_date, prayer_times_json, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, 'student', 1, ?, ?, ?)
                    """,
                    (name, roll, int(batch_id), contact, contact_type, hash_password(password), today, default_times, now),
                )
                user_id = cur.lastrowid
                token = secrets.token_hex(32)
                conn.execute("INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)", (token, user_id, now))
                conn.commit()
                user_row = conn.execute(
                    "SELECT u.*, b.name AS batch_name FROM users u JOIN batches b ON b.id = u.batch_id WHERE u.id = ?",
                    (user_id,),
                ).fetchone()
                u = dict(user_row)
                u.pop("password_hash", None)
                u["prayer_times"] = json.loads(u.get("prayer_times_json") or "{}")
                self.send_json(201, {"token": token, "user": u})
                return

            if path == "/api/auth/login":
                contact = (data.get("contact") or "").strip().lower()
                password = (data.get("password") or "").strip()
                user_row = conn.execute(
                    "SELECT u.*, b.name AS batch_name FROM users u JOIN batches b ON b.id = u.batch_id WHERE u.contact = ?",
                    (contact,),
                ).fetchone()
                if not user_row or not verify_password(password, user_row["password_hash"]):
                    self.send_json(
                        401,
                        {
                            "error": "Invalid credentials",
                            "error_bn": "জিমেইল/মোবাইল অথবা পাসওয়ার্ড সঠিক নয়।",
                        },
                    )
                    return
                token = secrets.token_hex(32)
                conn.execute(
                    "INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)",
                    (token, user_row["id"], now_bd_iso()),
                )
                conn.commit()
                u = dict(user_row)
                u.pop("password_hash", None)
                u["prayer_times"] = json.loads(u.get("prayer_times_json") or "{}")
                self.send_json(200, {"token": token, "user": u})
                return

            if path == "/api/auth/logout":
                auth = self.headers.get("Authorization", "")
                if auth.startswith("Bearer "):
                    token = auth[7:].strip()
                    conn.execute("DELETE FROM sessions WHERE token = ?", (token,))
                    conn.commit()
                self.send_json(200, {"ok": True})
                return

            if path == "/api/settings/prayer-times":
                user = self.require_user(conn)
                if not user:
                    return
                times = data.get("prayer_times") or {}
                conn.execute(
                    "UPDATE users SET prayer_times_json = ? WHERE id = ?",
                    (json.dumps(times), user["id"]),
                )
                conn.commit()
                self.send_json(200, {"prayer_times": times})
                return

            if path == "/api/prayers/log":
                user = self.require_user(conn)
                if not user:
                    return
                day_number = int(data.get("day_number", 1))
                if not (1 <= day_number <= 40):
                    self.send_json(400, {"error": "day_number must be 1..40"})
                    return
                waqt = data.get("waqt", "")
                if waqt not in ("fajr", "dhuhr", "asr", "maghrib", "isha"):
                    self.send_json(400, {"error": "Invalid waqt"})
                    return
                existing_prayer = conn.execute(
                    "SELECT id FROM prayer_logs WHERE user_id = ? AND day_number = ? AND waqt = ?",
                    (user["id"], day_number, waqt),
                ).fetchone()
                if existing_prayer and user["role"] == "student":
                    self.send_json(
                        403,
                        {
                            "error": "Already submitted and locked. Only Admin can edit.",
                            "error_bn": "এই ওয়াক্তের সালাত একবার সংরক্ষণ ও লক হয়ে গেছে। শুধুমাত্র অ্যাডমিন এটি পরিবর্তন করতে পারবেন।",
                        },
                    )
                    return
                log_date = data.get("log_date") or today_bd_str()
                prayed_status = data.get("prayed_status", "jamaah_takbir")
                got_first_takbir = 1 if data.get("got_first_takbir") else 0
                prayed_time = (data.get("prayed_time") or "").strip()
                dua_after = 1 if data.get("dua_after") else 0
                kalima_tasbih = 1 if data.get("kalima_tasbih") else 0
                description = (data.get("description") or "").strip()
                now = now_bd_iso()
                conn.execute(
                    """
                    INSERT INTO prayer_logs (user_id, day_number, log_date, waqt, prayed_status, got_first_takbir, prayed_time, dua_after, kalima_tasbih, description, locked, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
                    ON CONFLICT(user_id, day_number, waqt) DO UPDATE SET
                        log_date = excluded.log_date,
                        prayed_status = excluded.prayed_status,
                        got_first_takbir = excluded.got_first_takbir,
                        prayed_time = excluded.prayed_time,
                        dua_after = excluded.dua_after,
                        kalima_tasbih = excluded.kalima_tasbih,
                        description = excluded.description,
                        locked = 1,
                        updated_at = excluded.updated_at
                    """,
                    (
                        user["id"],
                        day_number,
                        log_date,
                        waqt,
                        prayed_status,
                        got_first_takbir,
                        prayed_time,
                        dua_after,
                        kalima_tasbih,
                        description,
                        now,
                    ),
                )
                conn.commit()
                self.send_json(200, {"ok": True, "locked": True, "updated_at": now})
                return

            if path == "/api/checklist/log":
                user = self.require_user(conn)
                if not user:
                    return
                month_number = int(data.get("month_number", 1))
                day_of_month = int(data.get("day_of_month", 1))
                item_id = int(data.get("item_id", 1))
                if not (1 <= month_number <= 4) or not (1 <= day_of_month <= 30):
                    self.send_json(400, {"error": "month_number 1..4 and day_of_month 1..30 required"})
                    return
                log_date = data.get("log_date") or today_bd_str()
                completed = 1 if data.get("completed") else 0
                count_value = int(data.get("count_value", 0))
                description = (data.get("description") or "").strip()
                now = now_bd_iso()
                conn.execute(
                    """
                    INSERT INTO checklist_logs (user_id, month_number, day_of_month, log_date, item_id, completed, count_value, description, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(user_id, month_number, day_of_month, item_id) DO UPDATE SET
                        log_date = excluded.log_date,
                        completed = excluded.completed,
                        count_value = excluded.count_value,
                        description = excluded.description,
                        updated_at = excluded.updated_at
                    """,
                    (
                        user["id"],
                        month_number,
                        day_of_month,
                        log_date,
                        item_id,
                        completed,
                        count_value,
                        description,
                        now,
                    ),
                )
                conn.commit()
                self.send_json(200, {"ok": True, "updated_at": now})
                return

            if path == "/api/extras/log":
                user = self.require_user(conn)
                if not user:
                    return
                log_date = data.get("log_date") or today_bd_str()
                fasting_type = data.get("fasting_type", "none")
                fasting_note = (data.get("fasting_note") or "").strip()
                quran_pages = int(data.get("quran_pages", 0))
                journal_note = (data.get("journal_note") or "").strip()
                jumuah_kahf = 1 if data.get("jumuah_kahf") else 0
                jumuah_durood = 1 if data.get("jumuah_durood") else 0
                jumuah_early = 1 if data.get("jumuah_early") else 0
                sunnah_12_json = json.dumps(data.get("sunnah_12") or {})
                sadaqah_done = 1 if data.get("sadaqah_done") else 0
                sadaqah_note = (data.get("sadaqah_note") or "").strip()
                now = now_bd_iso()
                conn.execute(
                    """
                    INSERT INTO daily_extras (user_id, log_date, fasting_type, fasting_note, quran_pages, journal_note, jumuah_kahf, jumuah_durood, jumuah_early, sunnah_12_json, sadaqah_done, sadaqah_note, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(user_id, log_date) DO UPDATE SET
                        fasting_type = excluded.fasting_type,
                        fasting_note = excluded.fasting_note,
                        quran_pages = excluded.quran_pages,
                        journal_note = excluded.journal_note,
                        jumuah_kahf = excluded.jumuah_kahf,
                        jumuah_durood = excluded.jumuah_durood,
                        jumuah_early = excluded.jumuah_early,
                        sunnah_12_json = excluded.sunnah_12_json,
                        sadaqah_done = excluded.sadaqah_done,
                        sadaqah_note = excluded.sadaqah_note,
                        updated_at = excluded.updated_at
                    """,
                    (
                        user["id"],
                        log_date,
                        fasting_type,
                        fasting_note,
                        quran_pages,
                        journal_note,
                        jumuah_kahf,
                        jumuah_durood,
                        jumuah_early,
                        sunnah_12_json,
                        sadaqah_done,
                        sadaqah_note,
                        now,
                    ),
                )
                conn.commit()
                self.send_json(200, {"ok": True, "updated_at": now})
                return

            if path.startswith("/api/quizzes/") and path.endswith("/submit"):
                user = self.require_user(conn)
                if not user:
                    return
                parts = path.strip("/").split("/")
                quiz_id = int(parts[2])
                answers = data.get("answers") or {}
                qs_rows = conn.execute(
                    "SELECT * FROM quiz_questions WHERE quiz_id = ? ORDER BY id ASC",
                    (quiz_id,),
                ).fetchall()
                if not qs_rows:
                    self.send_json(404, {"error": "Quiz questions not found"})
                    return
                score = 0
                review = []
                for q in qs_rows:
                    qid_str = str(q["id"])
                    chosen = answers.get(qid_str)
                    if chosen is None:
                        chosen = answers.get(q["id"])
                    is_correct = chosen is not None and int(chosen) == q["correct_index"]
                    if is_correct:
                        score += 1
                    review.append(
                        {
                            "question_id": q["id"],
                            "question_bn": q["question_bn"],
                            "question_en": q["question_en"],
                            "options": json.loads(q["options_json"]),
                            "chosen_index": chosen,
                            "correct_index": q["correct_index"],
                            "is_correct": is_correct,
                            "explanation_bn": q["explanation_bn"],
                            "explanation_en": q["explanation_en"],
                        }
                    )
                now = now_bd_iso()
                conn.execute(
                    """
                    INSERT INTO quiz_attempts (quiz_id, user_id, score, total_questions, answers_json, created_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (quiz_id, user["id"], score, len(qs_rows), json.dumps(answers), now),
                )
                conn.commit()
                self.send_json(
                    200,
                    {
                        "score": score,
                        "total_questions": len(qs_rows),
                        "percentage": round((score / len(qs_rows)) * 100, 1),
                        "review": review,
                    },
                )
                return

            if path == "/api/qa":
                user = self.require_user(conn)
                if not user:
                    return
                title = (data.get("title") or "").strip()
                question_text = (data.get("question_text") or "").strip()
                if not title or not question_text:
                    self.send_json(400, {"error": "Title and question required", "error_bn": "প্রশ্নের বিষয় এবং বিস্তারিত লিখুন।"})
                    return
                cur = conn.execute(
                    """
                    INSERT INTO qa_questions (user_id, batch_id, title, question_text, created_at)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (user["id"], user["batch_id"], title, question_text, now_bd_iso()),
                )
                conn.commit()
                self.send_json(201, {"id": cur.lastrowid})
                return

            # ================= ADMIN POST ROUTES =================
            if path == "/api/admin/optimize":
                admin = self.require_admin(conn)
                if not admin:
                    return
                conn.close()
                optimize_db()
                conn = get_conn()
                self.send_json(200, {"ok": True, "message": "Database optimized"})
                return

            if path == "/api/admin/batches":
                admin = self.require_admin(conn)
                if not admin:
                    return
                name = (data.get("name") or "").strip()
                description = (data.get("description") or "").strip()
                start_date = (data.get("start_date") or today_bd_str()).strip()
                if not name:
                    self.send_json(400, {"error": "Batch name required"})
                    return
                try:
                    cur = conn.execute(
                        "INSERT INTO batches (name, description, start_date, created_at) VALUES (?, ?, ?, ?)",
                        (name, description, start_date, now_bd_iso()),
                    )
                    conn.commit()
                    self.send_json(201, {"id": cur.lastrowid, "name": name})
                except Exception:
                    self.send_json(409, {"error": "Batch name already exists"})
                return

            if path == "/api/admin/feedback":
                admin = self.require_admin(conn)
                if not admin:
                    return
                student_id = int(data.get("student_id", 0))
                message = (data.get("message") or "").strip()
                context_type = data.get("context_type", "general")
                context_ref = (data.get("context_ref") or "").strip()
                if not student_id or not message:
                    self.send_json(400, {"error": "student_id and message required"})
                    return
                cur = conn.execute(
                    """
                    INSERT INTO admin_feedback (student_id, admin_id, context_type, context_ref, message, created_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (student_id, admin["id"], context_type, context_ref, message, now_bd_iso()),
                )
                conn.commit()
                self.send_json(201, {"id": cur.lastrowid})
                return

            if path == "/api/admin/notices":
                admin = self.require_admin(conn)
                if not admin:
                    return
                batch_raw = str(data.get("batch_id") or "").strip()
                batch_id = int(batch_raw) if batch_raw and batch_raw != "all" else None
                title_bn = (data.get("title_bn") or "").strip()
                title_en = (data.get("title_en") or title_bn).strip()
                body_bn = (data.get("body_bn") or "").strip()
                body_en = (data.get("body_en") or body_bn).strip()
                if not title_bn or not body_bn:
                    self.send_json(400, {"error": "Notice title and body required"})
                    return
                cur = conn.execute(
                    """
                    INSERT INTO notices (batch_id, title_bn, title_en, body_bn, body_en, created_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (batch_id, title_bn, title_en, body_bn, body_en, now_bd_iso()),
                )
                conn.commit()
                self.send_json(201, {"id": cur.lastrowid})
                return

            if path == "/api/admin/quizzes":
                admin = self.require_admin(conn)
                if not admin:
                    return
                resource_id = int(data.get("resource_id", 0))
                title_bn = (data.get("title_bn") or "").strip()
                title_en = (data.get("title_en") or title_bn).strip()
                questions = data.get("questions") or []
                if not resource_id or not title_bn or not questions:
                    self.send_json(400, {"error": "resource_id, title_bn and questions array required"})
                    return
                # Check if quiz already exists for resource; if so append questions, else create
                existing_q = conn.execute("SELECT id FROM quizzes WHERE resource_id = ?", (resource_id,)).fetchone()
                if existing_q:
                    quiz_id = existing_q["id"]
                else:
                    cur = conn.execute(
                        "INSERT INTO quizzes (resource_id, title_bn, title_en, created_at) VALUES (?, ?, ?, ?)",
                        (resource_id, title_bn, title_en, now_bd_iso()),
                    )
                    quiz_id = cur.lastrowid

                rows_to_insert = []
                for q in questions:
                    q_bn = (q.get("question_bn") or q.get("question") or "").strip()
                    q_en = (q.get("question_en") or q_bn).strip()
                    opts = q.get("options") or []
                    cidx = int(q.get("correct_index", 0))
                    exp_bn = (q.get("explanation_bn") or "").strip()
                    exp_en = (q.get("explanation_en") or exp_bn).strip()
                    if q_bn and len(opts) >= 2:
                        rows_to_insert.append(
                            (quiz_id, q_bn, q_en, json.dumps(opts, ensure_ascii=False), cidx, exp_bn, exp_en)
                        )
                conn.executemany(
                    """
                    INSERT INTO quiz_questions (quiz_id, question_bn, question_en, options_json, correct_index, explanation_bn, explanation_en)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    rows_to_insert,
                )
                conn.commit()
                self.send_json(201, {"quiz_id": quiz_id, "added_questions": len(rows_to_insert)})
                return

            if path.startswith("/api/admin/students/") and path.endswith("/prayer"):
                admin = self.require_admin(conn)
                if not admin:
                    return
                parts = path.strip("/").split("/")
                sid = int(parts[3])
                day_number = int(data.get("day_number", 1))
                waqt = data.get("waqt", "")
                if not (1 <= day_number <= 40) or waqt not in ("fajr", "dhuhr", "asr", "maghrib", "isha"):
                    self.send_json(400, {"error": "Valid day_number (1..40) and waqt required"})
                    return
                prayed_status = data.get("prayed_status", "jamaah_takbir")
                got_first_takbir = 1 if (data.get("got_first_takbir") or prayed_status == "jamaah_takbir") else 0
                if "got_first_takbir" in data:
                    got_first_takbir = 1 if data.get("got_first_takbir") else 0
                prayed_time = (data.get("prayed_time") or "").strip()
                dua_after = 1 if data.get("dua_after") else 0
                kalima_tasbih = 1 if data.get("kalima_tasbih") else 0
                description = (data.get("description") or "").strip()
                log_date = (data.get("log_date") or today_bd_str()).strip()
                now = now_bd_iso()
                conn.execute(
                    """
                    INSERT INTO prayer_logs (user_id, day_number, log_date, waqt, prayed_status, got_first_takbir, prayed_time, dua_after, kalima_tasbih, description, locked, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
                    ON CONFLICT(user_id, day_number, waqt) DO UPDATE SET
                        log_date = excluded.log_date,
                        prayed_status = excluded.prayed_status,
                        got_first_takbir = excluded.got_first_takbir,
                        prayed_time = excluded.prayed_time,
                        dua_after = excluded.dua_after,
                        kalima_tasbih = excluded.kalima_tasbih,
                        description = excluded.description,
                        locked = 1,
                        updated_at = excluded.updated_at
                    """,
                    (sid, day_number, log_date, waqt, prayed_status, got_first_takbir, prayed_time, dua_after, kalima_tasbih, description, now),
                )
                conn.commit()
                self.send_json(200, {"ok": True, "updated_at": now})
                return

            if path.startswith("/api/admin/users/") and path.endswith("/role"):
                admin = self.require_admin(conn)
                if not admin:
                    return
                parts = path.strip("/").split("/")
                uid = int(parts[3])
                new_role = (data.get("role") or "").strip()
                if new_role not in ("student", "scholar", "admin"):
                    self.send_json(400, {"error": "Invalid role"})
                    return
                conn.execute("UPDATE users SET role = ? WHERE id = ?", (new_role, uid))
                conn.commit()
                self.send_json(200, {"ok": True, "role": new_role})
                return

            if path.startswith("/api/admin/qa/") and path.endswith("/delete"):
                admin = self.require_admin(conn)
                if not admin:
                    return
                parts = path.strip("/").split("/")
                qid = int(parts[3])
                conn.execute("DELETE FROM qa_questions WHERE id = ?", (qid,))
                conn.commit()
                self.send_json(200, {"ok": True})
                return

            if path.startswith("/api/admin/qa/") and path.endswith("/answer"):
                admin = self.require_admin(conn)
                if not admin:
                    return
                parts = path.strip("/").split("/")
                qid = int(parts[3])
                answer_text = (data.get("answer_text") or "").strip()
                scholar_verified = 1 if data.get("scholar_verified") else 0
                if not answer_text:
                    self.send_json(400, {"error": "Answer text required"})
                    return
                conn.execute(
                    """
                    UPDATE qa_questions
                    SET answer_text = ?, answered_by = ?, scholar_verified = ?, answered_at = ?
                    WHERE id = ?
                    """,
                    (answer_text, admin["name"], scholar_verified, now_bd_iso(), qid),
                )
                conn.commit()
                self.send_json(200, {"ok": True})
                return

            self.send_json(404, {"error": "Endpoint not found"})
        except Exception as exc:
            self.send_json(500, {"error": str(exc)})
        finally:
            conn.close()


def run_server(port: int = 8000):
    init_db()
    server = ThreadingHTTPServer(("0.0.0.0", port), AppHandler)
    print(f"First Takbir 40 Days Server running on http://0.0.0.0:{port}")
    print(f"  Student Portal: http://localhost:{port}/")
    print(f"  Admin Panel:    http://localhost:{port}/admin/")
    server.serve_forever()


if __name__ == "__main__":
    import sys

    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    run_server(port)
