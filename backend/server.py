import base64
import csv
import io
import json
import math
import mimetypes
import os
from pathlib import Path
import re
import secrets
import smtplib
import sqlite3
from datetime import datetime, timedelta
from email.message import EmailMessage
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, urlparse
import urllib.request

from backup_db import DatabaseBusyError, create_backup, optimize_database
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

MAX_BODY_BYTES = 25 * 1024 * 1024
VALID_WAQTS = ("fajr", "dhuhr", "asr", "maghrib", "isha")
VALID_PRAYER_STATUSES = ("jamaah_takbir", "jamaah_late", "alone", "alone_ontime", "qaza", "missed")
BN_DIGIT_TRANS = str.maketrans("০১২৩৪৫৬৭৮৯", "0123456789")
ZAKAT_NISAB_CACHE = {"ts": 0.0, "data": None}
TROY_OUNCE_GRAMS = 31.1034768


def add_minutes_bd_iso(minutes: int) -> str:
    return (datetime.now(BD_TZ) + timedelta(minutes=minutes)).strftime("%Y-%m-%d %H:%M:%S")


def haversine_meters(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def ip_matches_allowed(client_ip: str, allowed_raw: str) -> bool:
    clean = (client_ip or "").strip()
    rules = [s.strip() for s in (allowed_raw or "").split(",") if s.strip()]
    if not rules:
        return True
    if not clean:
        return False
    return any(clean.startswith(r) if r.endswith(".") else clean == r for r in rules)


def resolve_attendance_policy(conn, batch_id: int) -> dict:
    row = conn.execute(
        """
        SELECT * FROM attendance_policies
        WHERE batch_id IN (?, 0)
        ORDER BY CASE WHEN batch_id = ? THEN 0 ELSE 1 END
        LIMIT 1
        """,
        (batch_id, batch_id),
    ).fetchone()
    if row:
        return dict(row)
    return {
        "batch_id": 0,
        "require_active_session": 0,
        "require_device_lock": 1,
        "center_lat": None,
        "center_lng": None,
        "radius_m": 150,
        "allowed_ip": "",
    }


def get_active_class_session(conn, today: str, batch_id: int, now_iso: str):
    rows = conn.execute(
        """
        SELECT * FROM class_sessions
        WHERE session_date = ? AND is_active = 1 AND (batch_id IS NULL OR batch_id = ?)
        ORDER BY id DESC LIMIT 5
        """,
        (today, batch_id),
    ).fetchall()
    for s in rows:
        exp = s["expires_at"] or ""
        if not exp or exp >= now_iso:
            return s
    return None


def verify_attendance_restrictions(conn, user, policy, sess, code, action, data, client_ip, today, existing_att=None):
    if sess:
        if not code:
            return (400, {"error": "Class access code required", "error_bn": "ক্লাসরুম হাজিরা পিন / কোড লিখুন।"}), None
        if sess["access_code"].upper() != code:
            return (
                403,
                {
                    "error": "Invalid or expired classroom code",
                    "error_bn": "ক্লাসরুম হাজিরা পিন সঠিক নয় অথবা সময় শেষ হয়ে গেছে।",
                },
            ), None
    elif int(policy.get("require_active_session") or 0) == 1:
        return (
            403,
            {
                "error": "No active classroom session",
                "error_bn": "এই মুহূর্তে কোনো সক্রিয় ক্লাস সেশন বা পিন চালু নেই।",
            },
        ), None

    lat = None
    lng = None
    distance_m = None
    if data.get("lat") is not None and data.get("lng") is not None:
        try:
            plat = float(data["lat"])
            plng = float(data["lng"])
            if math.isfinite(plat) and math.isfinite(plng) and -90 <= plat <= 90 and -180 <= plng <= 180:
                lat = plat
                lng = plng
        except (TypeError, ValueError):
            pass

    if policy.get("center_lat") is not None and policy.get("center_lng") is not None:
        if lat is None or lng is None:
            return (
                403,
                {
                    "error": "GPS location required for classroom attendance",
                    "error_bn": "ক্লাসরুমের অবস্থান যাচাই করতে ডিভাইসের Location (GPS) চালু করে অনুমতি দিন।",
                },
            ), None
        distance_m = round(haversine_meters(lat, lng, float(policy["center_lat"]), float(policy["center_lng"])))
        max_r = max(20, int(policy.get("radius_m") or 150))
        if distance_m > max_r:
            return (
                403,
                {
                    "error": f"Outside authorized classroom zone ({distance_m}m away, max {max_r}m)",
                    "error_bn": f"আপনি ক্লাসরুমের অনুমোদিত সীমানার বাইরে আছেন ({distance_m} মিটার দূরে; অনুমোদিত {max_r} মিটার)।",
                },
            ), None

    if policy.get("allowed_ip") and not ip_matches_allowed(client_ip, policy["allowed_ip"]):
        return (
            403,
            {
                "error": "Attendance allowed only from authorized classroom network",
                "error_bn": "শুধুমাত্র অনুমোদিত ক্লাসরুম ওয়াই-ফাই / নেটওয়ার্ক থেকে হাজিরা দেওয়া যাবে।",
            },
        ), None

    device_id = as_str(data.get("device_id"))[:120]
    if int(policy.get("require_device_lock") if policy.get("require_device_lock") is not None else 1) == 1:
        if int(policy.get("require_active_session") or 0) == 1 and not device_id:
            return (
                400,
                {
                    "error": "Device identifier required",
                    "error_bn": "ডিভাইস শনাক্ত করা যায়নি; পেজ রিফ্রেশ করে আবার চেষ্টা করুন।",
                },
            ), None
        if device_id:
            bound_dev = user["bound_device_id"] if "bound_device_id" in user.keys() else ""
            if int(policy.get("require_active_session") or 0) == 1 and bound_dev and bound_dev != device_id:
                return (
                    403,
                    {
                        "error": "Account bound to another authorized device",
                        "error_bn": "আপনার অ্যাকাউন্টটি অন্য একটি অনুমোদিত ডিভাইসে যুক্ত। ডিভাইস বদলালে অ্যাডমিনের মাধ্যমে রিসেট করান।",
                    },
                ), None
            if action == "check-in":
                used_other = conn.execute(
                    "SELECT id FROM class_attendance WHERE session_date = ? AND device_id = ? AND user_id != ? LIMIT 1",
                    (today, device_id, user["id"]),
                ).fetchone()
                if used_other:
                    return (
                        403,
                        {
                            "error": "This device already logged attendance for another student today",
                            "error_bn": "এই ডিভাইস থেকে আজ ইতিমধ্যে অন্য একজনের হাজিরা রেকর্ড হয়েছে; নিজস্ব ডিভাইস ব্যবহার করুন।",
                        },
                    ), None
            elif action == "check-out" and existing_att is not None:
                prev_dev = existing_att["device_id"] if "device_id" in existing_att.keys() else ""
                if prev_dev and prev_dev != device_id:
                    return (
                        403,
                        {
                            "error": "Check-Out must be submitted from the same device used for Check-In",
                            "error_bn": "যে ডিভাইস দিয়ে প্রবেশ (Check-In) করেছেন, সেই একই ডিভাইস দিয়ে প্রস্থান (Check-Out) করতে হবে।",
                        },
                    ), None

    return None, {"device_id": device_id, "lat": lat, "lng": lng, "distance_m": distance_m}


class BadRequestError(ValueError):
    def __init__(self, msg: str, msg_bn: str | None = None):
        super().__init__(msg)
        self.msg_bn = msg_bn or msg


class PayloadTooLargeError(ValueError):
    pass


def as_str(val, default: str = "") -> str:
    if val is None:
        return default
    if isinstance(val, (dict, list)):
        raise BadRequestError("Expected string value", "সঠিক টেক্সট মান দিন।")
    return str(val).strip()


def parse_int(val, default=None, field_name: str = "value") -> int:
    if val is None or (isinstance(val, str) and not val.strip()):
        if default is not None:
            return default
        raise BadRequestError(f"Missing integer for {field_name}", f"{field_name} এর মান দেওয়া আবশ্যক।")
    if isinstance(val, bool):
        raise BadRequestError(f"Invalid integer for {field_name}", f"{field_name} এর মান সঠিক সংখ্যা হতে হবে।")
    if isinstance(val, int):
        return val
    s = str(val).strip().translate(BN_DIGIT_TRANS)
    if not re.fullmatch(r"[+-]?\d+", s):
        raise BadRequestError(f"Invalid integer for {field_name}", f"{field_name} এর মান সঠিক সংখ্যা হতে হবে।")
    return int(s)


def normalize_contact(contact: str) -> str:
    c = (contact or "").strip().lower()
    if "@" not in c:
        c = re.sub(r"[\s\-]", "", c)
    return c


def csv_safe(val) -> str:
    s = "" if val is None else str(val)
    if s and s[0] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + s
    return s


def is_valid_contact(contact: str) -> tuple[bool, str]:
    """Return (valid, contact_type) for Gmail/email or mobile number."""
    c = normalize_contact(contact)
    if re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", c):
        return True, "gmail"
    if re.match(r"^\+?[0-9]{10,15}$", c):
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
    logged_by_day = {}
    non_takbir_by_day = {}
    total_takbir = 0
    for r in prayer_rows:
        d = r["day_number"]
        by_day.setdefault(d, 0)
        logged_by_day.setdefault(d, 0)
        non_takbir_by_day.setdefault(d, 0)
        logged_by_day[d] += 1
        if r["got_first_takbir"] == 1:
            by_day[d] += 1
            total_takbir += 1
        else:
            non_takbir_by_day[d] += 1
    if not logged_by_day:
        return 0, 0

    completed_days = {d for d, cnt in by_day.items() if cnt == 5}
    active_days = sorted(d for d in logged_by_day if logged_by_day[d] > 0)
    highest_day = active_days[-1]

    def count_run_ending_at(end_day: int) -> int:
        run = 0
        k = end_day
        while k >= 1 and by_day.get(k, 0) == 5:
            run += 1
            k -= 1
        return run

    if highest_day in completed_days:
        return count_run_ending_at(highest_day), total_takbir

    if logged_by_day[highest_day] < 5 and non_takbir_by_day[highest_day] == 0:
        if (highest_day - 1) in completed_days:
            return count_run_ending_at(highest_day - 1), total_takbir
        if completed_days:
            max_comp = max(completed_days)
            has_logged_between = any(max_comp < d < highest_day for d in active_days)
            if not has_logged_between:
                return count_run_ending_at(max_comp), total_takbir

    return 0, total_takbir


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
        raw_len = self.headers.get("Content-Length", "0")
        try:
            length = int(raw_len)
        except ValueError as exc:
            raise BadRequestError("Invalid Content-Length") from exc
        if length < 0:
            raise BadRequestError("Invalid Content-Length")
        if length > MAX_BODY_BYTES:
            raise PayloadTooLargeError(f"Request body exceeds limit of {MAX_BODY_BYTES} bytes")
        if length == 0:
            return b""
        return self.rfile.read(length)

    def read_json(self):
        raw = self.read_body()
        if not raw:
            return {}
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise BadRequestError("Invalid JSON payload", "সঠিক JSON ডেটা পাঠান।") from exc
        if not isinstance(data, dict):
            raise BadRequestError("JSON object expected", "JSON অবজেক্ট পাঠানো আবশ্যক।")
        return data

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
            self.send_json(403, {"error": "Admin access required", "error_bn": "শুধুমাত্র অ্যাডমিন বা স্কলার প্রবেশ করতে পারবেন।"})
            return None
        return user

    def require_strict_admin(self, conn):
        user = self.require_user(conn)
        if not user:
            return None
        if user["role"] != "admin":
            self.send_json(403, {"error": "Strict admin access required", "error_bn": "শুধুমাত্র মূল অ্যাডমিন এই কাজটি করতে পারবেন।"})
            return None
        return user

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_cors_headers()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def serve_static_file(self, base_dir: str, rel_path: str):
        clean_rel = rel_path.lstrip("/").split("?")[0]
        if clean_rel == "favicon.ico":
            icon_path = os.path.join(FRONTEND_DIR, "icons", "icon-192.png")
            if os.path.isfile(icon_path):
                with open(icon_path, "rb") as f:
                    self.send_bytes(200, "image/png", f.read(), {"Cache-Control": "public, max-age=86400"})
                return
            self.send_response(204)
            self.send_cors_headers()
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if not clean_rel or clean_rel.endswith("/"):
            clean_rel = "index.html"
        base_abs = os.path.abspath(base_dir)
        target = os.path.abspath(os.path.join(base_abs, clean_rel))
        try:
            if os.path.commonpath([base_abs, target]) != base_abs:
                self.send_json(403, {"error": "Forbidden"})
                return
        except ValueError:
            self.send_json(403, {"error": "Forbidden"})
            return
        if not os.path.isfile(target):
            _, ext = os.path.splitext(clean_rel)
            if ext:
                self.send_json(404, {"error": "File not found"})
                return
            target = os.path.join(base_abs, "index.html")
        if not os.path.isfile(target):
            self.send_json(404, {"error": "Not found"})
            return
        ctype, _ = mimetypes.guess_type(target)
        if not ctype:
            ctype = "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "application/json", "application/xml"):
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

            if path == "/api/tts":
                text_q = (qs.get("q", [""])[0] or "").strip()
                lang = (qs.get("lang", ["ar"])[0] or "ar").strip().lower()
                if lang not in ("ar", "en", "bn"):
                    lang = "ar"
                if not text_q or len(text_q) > 250:
                    self.send_json(400, {"error": "Text query (1-250 chars) required"})
                    return
                tts_url = f"https://translate.googleapis.com/translate_tts?ie=UTF-8&tl={lang}&client=gtx&q={quote(text_q)}"
                try:
                    req = urllib.request.Request(tts_url, headers={"User-Agent": "Mozilla/5.0"})
                    with urllib.request.urlopen(req, timeout=10) as resp:
                        audio_bytes = resp.read()
                    self.send_bytes(
                        200,
                        "audio/mpeg",
                        audio_bytes,
                        {"Cache-Control": "public, max-age=86400"},
                    )
                except Exception as exc:
                    self.send_json(502, {"error": f"TTS unavailable: {exc}"})
                return

            if path == "/api/qari-audio":
                qari = (qs.get("qari", [""])[0] or "").strip().lower()
                if qari not in ("husary", "alafasy", "minshawi"):
                    self.send_json(400, {"error": "Invalid qari (husary, alafasy, minshawi)"})
                    return
                surah = parse_int(qs.get("surah", [None])[0], field_name="surah")
                ayah = parse_int(qs.get("ayah", [None])[0], field_name="ayah")
                gnum = parse_int(qs.get("gnum", ["0"])[0], default=0, field_name="gnum")
                if not (1 <= surah <= 114) or not (1 <= ayah <= 286):
                    self.send_json(400, {"error": "Invalid surah (1-114) or ayah (1-286)"})
                    return
                s3 = f"{surah:03d}"
                a3 = f"{ayah:03d}"
                if qari == "husary":
                    up_urls = [f"https://everyayah.com/data/Husary_Muallim_128kbps/{s3}{a3}.mp3"]
                elif qari == "minshawi":
                    up_urls = [f"https://everyayah.com/data/Minshawy_Murattal_128kbps/{s3}{a3}.mp3"]
                    if 1 <= gnum <= 6236:
                        up_urls.append(f"https://cdn.islamic.network/quran/audio/128/ar.minshawi/{gnum}.mp3")
                else:
                    up_urls = [f"https://everyayah.com/data/Alafasy_128kbps/{s3}{a3}.mp3"]
                    if 1 <= gnum <= 6236:
                        up_urls.append(f"https://cdn.islamic.network/quran/audio/128/ar.alafasy/{gnum}.mp3")

                last_err = None
                for up_url in up_urls:
                    try:
                        req = urllib.request.Request(up_url, headers={"User-Agent": "Mozilla/5.0"})
                        with urllib.request.urlopen(req, timeout=12) as resp:
                            audio_bytes = resp.read()
                        if audio_bytes:
                            self.send_bytes(
                                200,
                                "audio/mpeg",
                                audio_bytes,
                                {"Cache-Control": "public, max-age=86400"},
                            )
                            return
                    except Exception as exc:
                        last_err = exc
                self.send_json(502, {"error": f"Qari audio unavailable: {last_err}"})
                return

            if path == "/api/dua-audio":
                dua_id = parse_int(qs.get("id", [None])[0], field_name="id")
                if not (1 <= dua_id <= 300):
                    self.send_json(400, {"error": "Invalid dua audio id (1-300)"})
                    return
                up_url = f"https://www.hisnmuslim.com/audio/ar/{dua_id}.mp3"
                try:
                    req = urllib.request.Request(up_url, headers={"User-Agent": "Mozilla/5.0"})
                    with urllib.request.urlopen(req, timeout=12) as resp:
                        audio_bytes = resp.read()
                    if not audio_bytes:
                        self.send_json(502, {"error": "Empty dua audio response"})
                        return
                    self.send_bytes(
                        200,
                        "audio/mpeg",
                        audio_bytes,
                        {"Cache-Control": "public, max-age=86400"},
                    )
                except Exception as exc:
                    self.send_json(502, {"error": f"Dua audio unavailable: {exc}"})
                return

            if path == "/api/zakat/nisab":
                import time

                now_ts = time.time()
                cached = ZAKAT_NISAB_CACHE.get("data")
                if cached and (now_ts - ZAKAT_NISAB_CACHE.get("ts", 0.0) < 3600):
                    self.send_json(200, cached)
                    return

                date_str = today_bd_str()
                xau_bdt = 471473.56
                xag_bdt = 5751.54
                live_ok = False
                source_name = "reference-fallback"
                try:
                    req_au = urllib.request.Request(
                        "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/xau.json",
                        headers={"User-Agent": "Mozilla/5.0"},
                    )
                    req_ag = urllib.request.Request(
                        "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/xag.json",
                        headers={"User-Agent": "Mozilla/5.0"},
                    )
                    with urllib.request.urlopen(req_au, timeout=8) as r1:
                        au_json = json.loads(r1.read().decode("utf-8"))
                    with urllib.request.urlopen(req_ag, timeout=8) as r2:
                        ag_json = json.loads(r2.read().decode("utf-8"))
                    au_rate = float(au_json.get("xau", {}).get("bdt") or 0)
                    ag_rate = float(ag_json.get("xag", {}).get("bdt") or 0)
                    if au_rate > 0 and ag_rate > 0:
                        xau_bdt = au_rate
                        xag_bdt = ag_rate
                        date_str = str(ag_json.get("date") or au_json.get("date") or date_str)
                        live_ok = True
                        source_name = "currency-api-live"
                except Exception:
                    pass

                gold_gram_bdt = round(xau_bdt / TROY_OUNCE_GRAMS, 2)
                silver_gram_bdt = round(xag_bdt / TROY_OUNCE_GRAMS, 2)
                payload = {
                    "live": live_ok,
                    "source": source_name,
                    "date": date_str,
                    "today": today_bd_str(),
                    "currency": "BDT",
                    "gold_oz_bdt": round(xau_bdt, 2),
                    "silver_oz_bdt": round(xag_bdt, 2),
                    "gold_gram_bdt": gold_gram_bdt,
                    "silver_gram_bdt": silver_gram_bdt,
                    "silver_595g_bdt": round(silver_gram_bdt * 595),
                    "silver_612g_bdt": round(silver_gram_bdt * 612.36),
                    "gold_85g_bdt": round(gold_gram_bdt * 85),
                    "gold_87g_bdt": round(gold_gram_bdt * 87.48),
                }
                if live_ok:
                    ZAKAT_NISAB_CACHE["ts"] = now_ts
                    ZAKAT_NISAB_CACHE["data"] = payload
                self.send_json(200, payload)
                return

            if path == "/api/batches":
                rows = conn.execute(
                    """
                    SELECT b.id, b.name, b.description, b.start_date, b.is_active, b.require_approval,
                           COUNT(CASE WHEN u.role='student' THEN 1 END) AS student_count
                    FROM batches b
                    LEFT JOIN users u ON u.batch_id = b.id
                    GROUP BY b.id
                    ORDER BY b.id ASC
                    """
                ).fetchall()
                self.send_json(200, {"batches": [dict(r) for r in rows]})
                return

            if path == "/api/attendance/today":
                user = self.require_user(conn)
                if not user:
                    return
                today = today_bd_str()
                now = now_bd_iso()
                sess = get_active_class_session(conn, today, user["batch_id"], now)
                policy = resolve_attendance_policy(conn, user["batch_id"])
                att = conn.execute(
                    "SELECT * FROM class_attendance WHERE user_id = ? AND session_date = ?",
                    (user["id"], today),
                ).fetchone()
                self.send_json(
                    200,
                    {
                        "today": today,
                        "active_session_exists": bool(sess),
                        "session_expires_at": (sess["expires_at"] or "") if sess else "",
                        "policy": {
                            "require_active_session": int(policy.get("require_active_session") or 0) == 1,
                            "require_device_lock": int(policy.get("require_device_lock") if policy.get("require_device_lock") is not None else 1) == 1,
                            "location_required": policy.get("center_lat") is not None and policy.get("center_lng") is not None,
                            "radius_m": int(policy.get("radius_m") or 150),
                            "ip_required": bool(policy.get("allowed_ip")),
                        },
                        "attendance": dict(att) if att else None,
                    },
                )
                return

            if path in ("/api/me", "/api/profile"):
                user = self.require_user(conn)
                if not user:
                    return
                u = dict(user)
                u.pop("password_hash", None)
                u["prayer_times"] = json.loads(u.get("prayer_times_json") or "{}")
                u["avatar_url"] = u.get("avatar_url") or ""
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

            if path == "/api/syllabus":
                division = (qs.get("division", [""])[0] or "").strip().lower()
                want_all = (qs.get("include_locked", [""])[0] or "").strip() == "1"
                u = self.get_auth_user(conn)
                is_staff = bool(u and u["role"] in ("admin", "scholar"))
                include_locked = want_all and is_staff
                where_parts = []
                params = []
                if not include_locked:
                    user_bid = int(u["batch_id"] or 0) if u else 0
                    if user_bid > 0:
                        where_parts.append(
                            """(
                                EXISTS (SELECT 1 FROM syllabus_batch_access a WHERE a.syllabus_id = syllabus_items.id AND a.batch_id = ? AND a.is_locked = 0)
                                OR (
                                    EXISTS (SELECT 1 FROM syllabus_batch_access a WHERE a.syllabus_id = syllabus_items.id AND a.batch_id = 0 AND a.is_locked = 0)
                                    AND NOT EXISTS (SELECT 1 FROM syllabus_batch_access a WHERE a.syllabus_id = syllabus_items.id AND a.batch_id = ? AND a.is_locked = 1)
                                )
                            )"""
                        )
                        params.extend([user_bid, user_bid])
                    else:
                        where_parts.append(
                            "EXISTS (SELECT 1 FROM syllabus_batch_access a WHERE a.syllabus_id = syllabus_items.id AND a.batch_id = 0 AND a.is_locked = 0)"
                        )
                if division in ("general", "alim"):
                    where_parts.append("division = ?")
                    params.append(division)
                where_sql = f"WHERE {' AND '.join(where_parts)}" if where_parts else ""
                rows = conn.execute(
                    f"SELECT * FROM syllabus_items {where_sql} ORDER BY division ASC, folder_serial ASC, part_no ASC, id ASC",
                    tuple(params),
                ).fetchall()
                self.send_json(200, {"items": [dict(r) for r in rows]})
                return

            if path == "/api/admin/syllabus":
                admin = self.require_admin(conn)
                if not admin:
                    return
                division = (qs.get("division", [""])[0] or "").strip().lower()
                if division in ("general", "alim"):
                    rows = conn.execute(
                        "SELECT * FROM syllabus_items WHERE division = ? ORDER BY folder_serial ASC, part_no ASC, id ASC",
                        (division,),
                    ).fetchall()
                else:
                    rows = conn.execute(
                        "SELECT * FROM syllabus_items ORDER BY division ASC, folder_serial ASC, part_no ASC, id ASC"
                    ).fetchall()
                acc_rows = conn.execute("SELECT syllabus_id, batch_id, is_locked FROM syllabus_batch_access").fetchall()
                un_map = {}
                lk_map = {}
                for ar in acc_rows:
                    if ar["is_locked"] == 0:
                        un_map.setdefault(ar["syllabus_id"], []).append(ar["batch_id"])
                    elif ar["batch_id"] > 0:
                        lk_map.setdefault(ar["syllabus_id"], []).append(ar["batch_id"])
                out_items = []
                for r in rows:
                    d = dict(r)
                    d["unlocked_batches"] = un_map.get(d["id"], [])
                    d["locked_batches"] = lk_map.get(d["id"], [])
                    out_items.append(d)
                self.send_json(200, {"items": out_items})
                return

            if path == "/api/syllabus-pdf":
                rel_p = (qs.get("path", [""])[0] or "").strip()
                u = self.get_auth_user(conn)
                is_staff = bool(u and u["role"] in ("admin", "scholar"))
                if not is_staff:
                    user_bid = int(u["batch_id"] or 0) if u else 0
                    if user_bid > 0:
                        unlocked_row = conn.execute(
                            """
                            SELECT s.id FROM syllabus_items s
                            WHERE s.pdf_path = ? AND (
                                EXISTS (SELECT 1 FROM syllabus_batch_access a WHERE a.syllabus_id = s.id AND a.batch_id = ? AND a.is_locked = 0)
                                OR (
                                    EXISTS (SELECT 1 FROM syllabus_batch_access a WHERE a.syllabus_id = s.id AND a.batch_id = 0 AND a.is_locked = 0)
                                    AND NOT EXISTS (SELECT 1 FROM syllabus_batch_access a WHERE a.syllabus_id = s.id AND a.batch_id = ? AND a.is_locked = 1)
                                )
                            ) LIMIT 1
                            """,
                            (rel_p, user_bid, user_bid),
                        ).fetchone()
                    else:
                        unlocked_row = conn.execute(
                            """
                            SELECT s.id FROM syllabus_items s
                            WHERE s.pdf_path = ?
                              AND EXISTS (SELECT 1 FROM syllabus_batch_access a WHERE a.syllabus_id = s.id AND a.batch_id = 0 AND a.is_locked = 0)
                            LIMIT 1
                            """,
                            (rel_p,),
                        ).fetchone()
                    if not unlocked_row:
                        self.send_json(403, {"error": "Locked by admin", "error_bn": "এই পাঠটি আপনার ব্যাচের জন্য বর্তমানে লক করা আছে। অ্যাডমিন আনলক করলে পড়তে পারবেন।"})
                        return
                base_dir = Path("/home/don01/Genarel Pdf 4212").resolve()
                if not rel_p or not base_dir.is_dir():
                    self.send_json(404, {"error": "PDF not found"})
                    return
                target = (base_dir / rel_p).resolve()
                if not str(target).startswith(str(base_dir) + os.sep) or not target.is_file() or target.suffix.lower() != ".pdf":
                    self.send_json(404, {"error": "PDF not found"})
                    return
                data_bytes = target.read_bytes()
                safe_ascii = re.sub(r"[^A-Za-z0-9._-]+", "_", target.name).strip("_") or "document.pdf"
                if not safe_ascii.lower().endswith(".pdf"):
                    safe_ascii += ".pdf"
                self.send_response(200)
                self.send_header("Content-Type", "application/pdf")
                self.send_header("Content-Length", str(len(data_bytes)))
                self.send_header(
                    "Content-Disposition",
                    f'inline; filename="{safe_ascii}"; filename*=UTF-8\'\'{quote(target.name)}',
                )
                self.end_headers()
                self.wfile.write(data_bytes)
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
                        (user["id"], parse_int(month, field_name="month"), parse_int(day, field_name="day")),
                    ).fetchall()
                elif month:
                    rows = conn.execute(
                        "SELECT * FROM checklist_logs WHERE user_id = ? AND month_number = ? ORDER BY day_of_month ASC, item_id ASC",
                        (user["id"], parse_int(month, field_name="month")),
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
                if user["role"] in ("admin", "scholar"):
                    rows = conn.execute(
                        """
                        SELECT n.*, b.name AS batch_name
                        FROM notices n
                        LEFT JOIN batches b ON b.id = n.batch_id
                        ORDER BY n.id DESC
                        """
                    ).fetchall()
                else:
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
                user = self.require_user(conn)
                if not user:
                    return
                parts = path.strip("/").split("/")
                if len(parts) == 4:
                    res_id = parse_int(parts[2], field_name="resource_id")
                    row = conn.execute("SELECT * FROM resources WHERE id = ?", (res_id,)).fetchone()
                    if not row:
                        self.send_json(404, {"error": "Resource not found"})
                        return
                    if user["role"] == "student" and row["batch_id"] is not None and row["batch_id"] != user["batch_id"]:
                        self.send_json(403, {"error": "Access denied for this batch resource", "error_bn": "এই ফাইলটি শুধুমাত্র নির্ধারিত ব্যাচের জন্য।"})
                        return
                    if not row["file_path"] or not os.path.isfile(row["file_path"]):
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
                if len(parts) == 3:
                    quiz_id = parse_int(parts[2], field_name="quiz_id")
                    quiz = conn.execute(
                        """
                        SELECT q.*, r.batch_id
                        FROM quizzes q
                        JOIN resources r ON r.id = q.resource_id
                        WHERE q.id = ?
                        """,
                        (quiz_id,),
                    ).fetchone()
                    if not quiz:
                        self.send_json(404, {"error": "Quiz not found"})
                        return
                    if user["role"] == "student" and quiz["batch_id"] is not None and quiz["batch_id"] != user["batch_id"]:
                        self.send_json(403, {"error": "Access denied for this batch quiz", "error_bn": "এই কুইজটি শুধুমাত্র নির্ধারিত ব্যাচের জন্য।"})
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
                batch_id = parse_int(qs.get("batch_id", [str(user["batch_id"])])[0], field_name="batch_id")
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
                    (batch_id,),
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
                    SELECT b.id, b.name, b.description, b.start_date, b.is_active, b.require_approval,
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

            if path == "/api/admin/batches/summary":
                admin = self.require_admin(conn)
                if not admin:
                    return
                batch_raw = qs.get("batch_id", ["all"])[0]
                today = today_bd_str()
                start_date = as_str(qs.get("start_date", [today])[0]) or today
                end_date = as_str(qs.get("end_date", [start_date])[0]) or start_date
                if not re.match(r"^\d{4}-\d{2}-\d{2}$", start_date) or not re.match(r"^\d{4}-\d{2}-\d{2}$", end_date):
                    self.send_json(400, {"error": "Dates must be YYYY-MM-DD", "error_bn": "সঠিক তারিখ (YYYY-MM-DD) দিন।"})
                    return
                if end_date < start_date:
                    self.send_json(400, {"error": "end_date must be >= start_date", "error_bn": "শেষের তারিখ শুরুর তারিখের আগে হতে পারবে না।"})
                    return
                d1 = datetime.strptime(start_date, "%Y-%m-%d").date()
                d2 = datetime.strptime(end_date, "%Y-%m-%d").date()
                total_days = min(120, max(1, (d2 - d1).days + 1))

                stu_sql = """
                    SELECT u.id, u.name, u.roll, u.batch_id, b.name AS batch_name
                    FROM users u
                    JOIN batches b ON b.id = u.batch_id
                    WHERE u.role = 'student' AND COALESCE(u.approval_status, 'approved') = 'approved'
                """
                stu_params = []
                if batch_raw and batch_raw != "all":
                    stu_sql += " AND u.batch_id = ?"
                    stu_params.append(parse_int(batch_raw, field_name="batch_id"))
                stu_sql += " ORDER BY b.id ASC, u.roll ASC"
                stu_rows = [dict(r) for r in conn.execute(stu_sql, stu_params).fetchall()]
                items = [dict(i) for i in conn.execute("SELECT id, title_bn, title_en, category FROM checklist_items ORDER BY id ASC").fetchall()]

                cl_counts = {}
                cl_rows = conn.execute(
                    """
                    SELECT user_id, item_id, COUNT(DISTINCT log_date) AS done_cnt
                    FROM checklist_logs
                    WHERE completed = 1 AND log_date >= ? AND log_date <= ?
                    GROUP BY user_id, item_id
                    """,
                    (start_date, end_date),
                ).fetchall()
                for r in cl_rows:
                    cl_counts.setdefault(r["user_id"], {})[str(r["item_id"])] = r["done_cnt"]

                pr_counts = {}
                pr_rows = conn.execute(
                    """
                    SELECT user_id,
                           COALESCE(SUM(CASE WHEN got_first_takbir=1 THEN 1 ELSE 0 END), 0) AS takbir_count,
                           COUNT(*) AS prayers_logged
                    FROM prayer_logs
                    WHERE log_date >= ? AND log_date <= ?
                    GROUP BY user_id
                    """,
                    (start_date, end_date),
                ).fetchall()
                for r in pr_rows:
                    pr_counts[r["user_id"]] = {"takbir_count": r["takbir_count"], "prayers_logged": r["prayers_logged"]}

                max_possible = total_days * max(1, len(items))
                summary_students = []
                for st_row in stu_rows:
                    sid = st_row["id"]
                    by_item = cl_counts.get(sid, {})
                    total_done = sum(by_item.values())
                    pinfo = pr_counts.get(sid, {"takbir_count": 0, "prayers_logged": 0})
                    pct = round((total_done / max_possible) * 100) if max_possible else 0
                    summary_students.append({
                        **st_row,
                        "checklist_by_item": by_item,
                        "checklist_total_done": total_done,
                        "takbir_count": pinfo["takbir_count"],
                        "prayers_logged": pinfo["prayers_logged"],
                        "pct": min(100, pct),
                    })
                self.send_json(
                    200,
                    {
                        "batch_id": batch_raw,
                        "start_date": start_date,
                        "end_date": end_date,
                        "total_days": total_days,
                        "items": items,
                        "students": summary_students,
                    },
                )
                return

            if path == "/api/admin/attendance":
                admin = self.require_admin(conn)
                if not admin:
                    return
                target_date = as_str(qs.get("date", [today_bd_str()])[0]) or today_bd_str()
                batch_raw = qs.get("batch_id", ["all"])[0]
                batch_id_num = parse_int(batch_raw, field_name="batch_id") if (batch_raw and batch_raw != "all") else 0
                now = now_bd_iso()
                sessions = [
                    dict(r)
                    for r in conn.execute(
                        """
                        SELECT s.*, b.name AS batch_name
                        FROM class_sessions s
                        LEFT JOIN batches b ON b.id = s.batch_id
                        WHERE s.session_date = ? AND s.is_active = 1 AND (s.expires_at = '' OR s.expires_at IS NULL OR s.expires_at >= ?)
                        ORDER BY s.id DESC
                        """,
                        (target_date, now),
                    ).fetchall()
                ]
                att_sql = """
                    SELECT a.*, u.name AS student_name, u.roll AS student_roll, u.bound_device_id, b.name AS batch_name
                    FROM class_attendance a
                    JOIN users u ON u.id = a.user_id
                    JOIN batches b ON b.id = a.batch_id
                    WHERE a.session_date = ?
                """
                att_params = [target_date]
                if batch_raw and batch_raw != "all":
                    att_sql += " AND a.batch_id = ?"
                    att_params.append(batch_id_num)
                att_sql += " ORDER BY a.check_in_at DESC"
                rows = [dict(r) for r in conn.execute(att_sql, att_params).fetchall()]
                admin_ip = (self.headers.get("X-Forwarded-For") or (self.client_address[0] if self.client_address else "")).split(",")[0].strip()
                policy = resolve_attendance_policy(conn, batch_id_num)
                self.send_json(
                    200,
                    {
                        "date": target_date,
                        "admin_ip": admin_ip,
                        "policy": policy,
                        "sessions": sessions,
                        "attendance": rows,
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
                           u.contact, u.contact_type, u.role, COALESCE(u.approval_status, 'approved') AS approval_status,
                           u.start_date, u.created_at,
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
                    params.append(parse_int(batch_id, field_name="batch_id"))
                query += " GROUP BY u.id ORDER BY CASE WHEN COALESCE(u.approval_status, 'approved')='pending' THEN 0 ELSE 1 END, CASE WHEN u.role='student' THEN 0 ELSE 1 END, b.id ASC, u.roll ASC"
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
                if len(parts) == 4:
                    sid = parse_int(parts[3], field_name="student_id")
                    student = conn.execute(
                        """
                        SELECT u.id, u.name, u.roll, u.batch_id, b.name AS batch_name,
                               u.contact, u.contact_type, u.start_date, u.created_at,
                               COALESCE(u.avatar_url, '') AS avatar_url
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

            if path in ("/api/admin/export/csv", "/api/admin/export"):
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
                    params.append(parse_int(batch_id, field_name="batch_id"))
                query += " GROUP BY u.id ORDER BY CASE WHEN u.role='student' THEN 0 ELSE 1 END, b.id ASC, u.roll ASC"
                rows = conn.execute(query, params).fetchall()
                buf = io.StringIO()
                writer = csv.writer(buf)
                writer.writerow(["Name", "Roll", "Batch", "Contact", "First Takbir Count (40 Days)", "Days Logged", "Checklist Items Completed (4 Months)"])
                for r in rows:
                    writer.writerow([
                        csv_safe(r["name"]),
                        csv_safe(r["roll"]),
                        csv_safe(r["batch_name"]),
                        csv_safe(r["contact"]),
                        r["takbir_count"],
                        r["days_logged"],
                        r["checklist_done"],
                    ])
                csv_bytes = ("\ufeff" + buf.getvalue()).encode("utf-8")
                self.send_bytes(
                    200,
                    "text/csv; charset=utf-8",
                    csv_bytes,
                    {"Content-Disposition": 'attachment; filename="first-takbir-report.csv"'},
                )
                return

            if path == "/api/admin/backup":
                admin = self.require_strict_admin(conn)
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
        except BadRequestError as exc:
            self.send_json(400, {"error": str(exc), "error_bn": exc.msg_bn})
        except DatabaseBusyError as exc:
            self.send_json(503, {"error": str(exc), "error_bn": "ডেটাবেজ ব্যস্ত রয়েছে, কিছুক্ষণ পর চেষ্টা করুন।"})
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
                admin = self.require_strict_admin(conn)
                if not admin:
                    return
                ctype = self.headers.get("Content-Type", "")
                if "multipart/form-data" in ctype:
                    fields, files = parse_multipart_form(ctype, self.read_body())
                    title_bn = fields.get("title_bn", "").strip()
                    title_en = fields.get("title_en", "").strip() or title_bn
                    resource_type = fields.get("resource_type", "pdf")
                    batch_id_raw = fields.get("batch_id", "").strip()
                    batch_id = parse_int(batch_id_raw, field_name="batch_id") if batch_id_raw and batch_id_raw != "all" else None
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
                    raw_bid = data.get("batch_id")
                    batch_id_raw = "" if raw_bid is None else as_str(raw_bid)
                    batch_id = parse_int(batch_id_raw, field_name="batch_id") if batch_id_raw and batch_id_raw != "all" else None
                    content_text = (data.get("content_text") or "").strip()
                    file_name = ""
                    file_path = ""
                    if data.get("file_base64") and data.get("file_name"):
                        safe = sanitize_filename(data["file_name"])
                        file_name = f"{secrets.token_hex(4)}_{safe}"
                        file_path = os.path.join(UPLOAD_DIR, file_name)
                        raw_b64 = data["file_base64"].split(",")[-1]
                        try:
                            decoded = base64.b64decode(raw_b64, validate=True)
                        except Exception as exc:
                            raise BadRequestError("Invalid base64 file payload") from exc
                        with open(file_path, "wb") as out:
                            out.write(decoded)

                if not title_bn:
                    self.send_json(400, {"error": "Title is required", "error_bn": "শিরোনাম দেওয়া আবশ্যক।"})
                    return
                if batch_id is not None and not conn.execute("SELECT id FROM batches WHERE id = ?", (batch_id,)).fetchone():
                    self.send_json(400, {"error": "Invalid batch_id", "error_bn": "সঠিক ব্যাচ নির্বাচন করুন।"})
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
                contact = normalize_contact(data.get("contact") or "")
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

            if path == "/api/auth/forgot-password/send-otp":
                contact = normalize_contact(as_str(data.get("contact")))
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
                if not existing:
                    self.send_json(
                        404,
                        {
                            "error": "No account found with this email or mobile number",
                            "error_bn": "এই জিমেইল বা মোবাইল নম্বর দিয়ে কোনো নিবন্ধিত অ্যাকাউন্ট পাওয়া যায়নি।",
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
                print(f"[{now}] RESET OTP for {contact} ({contact_type}): {otp_code} (smtp_sent={sent_real})")
                payload = {
                    "ok": True,
                    "contact": contact,
                    "contact_type": contact_type,
                    "delivery_mode": "smtp" if sent_real else "local_demo",
                    "message_bn": "আপনার জিমেইলে পাসওয়ার্ড রিসেট কোড পাঠানো হয়েছে।" if sent_real else f"রিসেট OTP কোড হলো {otp_code}",
                    "message_en": "Password reset code sent to your email." if sent_real else f"Reset OTP code: {otp_code}",
                }
                if not sent_real:
                    payload["demo_otp"] = otp_code
                self.send_json(200, payload)
                return

            if path == "/api/auth/forgot-password/reset":
                contact = normalize_contact(as_str(data.get("contact")))
                otp_code = as_str(data.get("otp_code"))
                new_password = as_str(data.get("new_password"))
                if not contact or not otp_code or len(new_password) < 4:
                    self.send_json(
                        400,
                        {
                            "error": "Contact, OTP code, and a new password (min 4 chars) are required",
                            "error_bn": "মোবাইল/জিমেইল, ৬-সংখ্যার OTP এবং নতুন পাসওয়ার্ড (কমপক্ষে ৪ অক্ষর) দেওয়া আবশ্যক।",
                        },
                    )
                    return
                user_row = conn.execute("SELECT id FROM users WHERE contact = ?", (contact,)).fetchone()
                if not user_row:
                    self.send_json(
                        404,
                        {
                            "error": "Account not found",
                            "error_bn": "এই নম্বর/জিমেইলে কোনো অ্যাকাউন্ট পাওয়া যায়নি।",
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
                conn.execute("UPDATE otp_verifications SET verified = 1 WHERE id = ?", (otp_row["id"],))
                conn.execute("UPDATE users SET password_hash = ? WHERE id = ?", (hash_password(new_password), user_row["id"]))
                conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_row["id"],))
                conn.commit()
                self.send_json(
                    200,
                    {
                        "ok": True,
                        "message_bn": "পাসওয়ার্ড সফলভাবে পরিবর্তন হয়েছে! এখন নতুন পাসওয়ার্ড দিয়ে প্রবেশ করুন।",
                        "message_en": "Password updated successfully! Sign in with your new password.",
                    },
                )
                return

            if path == "/api/auth/register":
                name = (data.get("name") or "").strip()
                roll = (data.get("roll") or "").strip()
                batch_id_raw = data.get("batch_id")
                contact = normalize_contact(data.get("contact") or "")
                password = (data.get("password") or "").strip()
                otp_code = (data.get("otp_code") or "").strip()
                if not all([name, roll, batch_id_raw, contact, password, otp_code]):
                    self.send_json(
                        400,
                        {
                            "error": "All fields including verification code are required",
                            "error_bn": "নাম, রোল, ব্যাচ, জিমেইল/মোবাইল, পাসওয়ার্ড এবং ভেরিফিকেশন কোড দেওয়া আবশ্যক।",
                        },
                    )
                    return
                batch_id = parse_int(batch_id_raw, field_name="batch_id")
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
                batch = conn.execute("SELECT id, name, require_approval FROM batches WHERE id = ?", (batch_id,)).fetchone()
                if not batch:
                    self.send_json(400, {"error": "Invalid batch", "error_bn": "সঠিক ব্যাচ নির্বাচন করুন।"})
                    return
                now = now_bd_iso()
                today = today_bd_str()
                default_times = json.dumps(
                    {"fajr": "05:15", "dhuhr": "13:15", "asr": "16:15", "maghrib": "17:25", "isha": "19:30"}
                )
                req_approval = bool(batch["require_approval"])
                approval_status = "pending" if req_approval else "approved"
                conn.execute("UPDATE otp_verifications SET verified = 1 WHERE id = ?", (otp_row["id"],))
                cur = conn.execute(
                    """
                    INSERT INTO users (name, roll, batch_id, contact, contact_type, password_hash, role, is_verified, approval_status, start_date, prayer_times_json, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, 'student', 1, ?, ?, ?, ?)
                    """,
                    (name, roll, batch_id, contact, contact_type, hash_password(password), approval_status, today, default_times, now),
                )
                user_id = cur.lastrowid
                user_row = conn.execute(
                    "SELECT u.*, b.name AS batch_name FROM users u JOIN batches b ON b.id = u.batch_id WHERE u.id = ?",
                    (user_id,),
                ).fetchone()
                u = dict(user_row)
                u.pop("password_hash", None)
                u["prayer_times"] = json.loads(u.get("prayer_times_json") or "{}")
                if req_approval:
                    conn.commit()
                    self.send_json(
                        201,
                        {
                            "ok": True,
                            "pending": True,
                            "message_bn": "রেজিস্ট্রেশন সফল! অ্যাডমিনের অনুমোদনের পর আপনি লগইন করতে পারবেন।",
                            "message_en": "Registered! Your account is awaiting Admin approval before login.",
                            "user": u,
                        },
                    )
                    return
                token = secrets.token_hex(32)
                conn.execute("INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)", (token, user_id, now))
                conn.commit()
                self.send_json(201, {"token": token, "user": u})
                return

            if path == "/api/auth/login":
                contact = normalize_contact(data.get("contact") or "")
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
                app_status = user_row["approval_status"] if "approval_status" in user_row.keys() else "approved"
                if app_status == "pending":
                    self.send_json(
                        403,
                        {
                            "error": "Account pending admin approval",
                            "error_bn": "আপনার অ্যাকাউন্টটি অ্যাডমিনের অনুমোদনের অপেক্ষায় রয়েছে।",
                        },
                    )
                    return
                if app_status == "rejected":
                    self.send_json(
                        403,
                        {
                            "error": "Account registration was rejected",
                            "error_bn": "আপনার নিবন্ধন আবেদনটি অনুমোদিত হয়নি।",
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

            if path == "/api/profile":
                user = self.require_user(conn)
                if not user:
                    return
                name = as_str(data.get("name")) or user["name"]
                roll = as_str(data.get("roll")) or user["roll"]
                if not name or len(name) > 80:
                    self.send_json(400, {"error": "Valid name (1-80 chars) required", "error_bn": "সঠিক নাম (১-৮০ অক্ষর) লিখুন।"})
                    return
                if not roll or len(roll) > 40:
                    self.send_json(400, {"error": "Valid roll/ID (1-40 chars) required", "error_bn": "সঠিক রোল/আইডি (১-৪০ অক্ষর) লিখুন।"})
                    return
                avatar_url = user["avatar_url"] or ""
                if "avatar_url" in data:
                    raw_av = data.get("avatar_url") or ""
                    if not isinstance(raw_av, str):
                        self.send_json(400, {"error": "Invalid avatar_url"})
                        return
                    raw_av = raw_av.strip()
                    if raw_av:
                        allowed_prefixes = (
                            "data:image/png;base64,",
                            "data:image/jpeg;base64,",
                            "data:image/jpg;base64,",
                            "data:image/webp;base64,",
                        )
                        if not raw_av.startswith(allowed_prefixes) or len(raw_av) > 350_000:
                            self.send_json(
                                400,
                                {
                                    "error": "Profile image must be PNG/JPG/WebP under ~250KB",
                                    "error_bn": "ছবি PNG/JPG/WebP হতে হবে এবং আকার ২৫০ KB-এর নিচে হতে হবে।",
                                },
                            )
                            return
                    avatar_url = raw_av
                conn.execute(
                    "UPDATE users SET name = ?, roll = ?, avatar_url = ? WHERE id = ?",
                    (name, roll, avatar_url, user["id"]),
                )
                conn.commit()
                updated = conn.execute(
                    "SELECT u.*, b.name AS batch_name FROM users u JOIN batches b ON b.id = u.batch_id WHERE u.id = ?",
                    (user["id"],),
                ).fetchone()
                u_dict = dict(updated)
                u_dict.pop("password_hash", None)
                u_dict["prayer_times"] = json.loads(u_dict.get("prayer_times_json") or "{}")
                u_dict["avatar_url"] = u_dict.get("avatar_url") or ""
                self.send_json(200, {"ok": True, "user": u_dict})
                return

            if path == "/api/profile/password":
                user = self.require_user(conn)
                if not user:
                    return
                current_pw = as_str(data.get("current_password"))
                new_pw = as_str(data.get("new_password"))
                if not current_pw or len(new_pw) < 4:
                    self.send_json(
                        400,
                        {
                            "error": "Current password and new password (min 4 chars) required",
                            "error_bn": "বর্তমান পাসওয়ার্ড ও নতুন পাসওয়ার্ড (কমপক্ষে ৪ অক্ষর) লিখুন।",
                        },
                    )
                    return
                if not verify_password(current_pw, user["password_hash"]):
                    self.send_json(
                        400,
                        {
                            "error": "Current password is incorrect",
                            "error_bn": "বর্তমান পাসওয়ার্ড সঠিক নয়।",
                        },
                    )
                    return
                conn.execute("UPDATE users SET password_hash = ? WHERE id = ?", (hash_password(new_pw), user["id"]))
                conn.commit()
                self.send_json(200, {"ok": True})
                return

            if path == "/api/attendance/check-in":
                user = self.require_user(conn)
                if not user:
                    return
                code = as_str(data.get("access_code")).upper()
                today = today_bd_str()
                now = now_bd_iso()
                client_ip = (self.headers.get("X-Forwarded-For") or (self.client_address[0] if self.client_address else "")).split(",")[0].strip()
                sess = get_active_class_session(conn, today, user["batch_id"], now)
                policy = resolve_attendance_policy(conn, user["batch_id"])
                err, meta = verify_attendance_restrictions(conn, user, policy, sess, code, "check-in", data, client_ip, today)
                if err:
                    self.send_json(err[0], err[1])
                    return
                verified_code = code if sess else (code or "AUTO")
                ua = (self.headers.get("User-Agent") or "")[:180]
                conn.execute(
                    """
                    INSERT INTO class_attendance (user_id, batch_id, session_date, check_in_at, verified_code, ip_address, user_agent, device_id, check_in_lat, check_in_lng, check_in_distance_m)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(user_id, session_date) DO UPDATE SET
                        verified_code = excluded.verified_code,
                        ip_address = excluded.ip_address,
                        device_id = CASE WHEN excluded.device_id != '' THEN excluded.device_id ELSE class_attendance.device_id END,
                        check_in_lat = COALESCE(excluded.check_in_lat, class_attendance.check_in_lat),
                        check_in_lng = COALESCE(excluded.check_in_lng, class_attendance.check_in_lng),
                        check_in_distance_m = COALESCE(excluded.check_in_distance_m, class_attendance.check_in_distance_m)
                    """,
                    (
                        user["id"],
                        user["batch_id"],
                        today,
                        now,
                        verified_code,
                        client_ip,
                        ua,
                        meta["device_id"],
                        meta["lat"],
                        meta["lng"],
                        meta["distance_m"],
                    ),
                )
                bound_dev = user["bound_device_id"] if "bound_device_id" in user.keys() else ""
                if int(policy.get("require_device_lock") or 1) == 1 and int(policy.get("require_active_session") or 0) == 1 and meta["device_id"] and not bound_dev:
                    conn.execute("UPDATE users SET bound_device_id = ? WHERE id = ?", (meta["device_id"], user["id"]))
                conn.commit()
                att = conn.execute("SELECT * FROM class_attendance WHERE user_id = ? AND session_date = ?", (user["id"], today)).fetchone()
                self.send_json(200, {"ok": True, "attendance": dict(att)})
                return

            if path == "/api/attendance/check-out":
                user = self.require_user(conn)
                if not user:
                    return
                code = as_str(data.get("access_code")).upper()
                today = today_bd_str()
                now = now_bd_iso()
                client_ip = (self.headers.get("X-Forwarded-For") or (self.client_address[0] if self.client_address else "")).split(",")[0].strip()
                att = conn.execute("SELECT * FROM class_attendance WHERE user_id = ? AND session_date = ?", (user["id"], today)).fetchone()
                if not att:
                    self.send_json(400, {"error": "Check-in required first", "error_bn": "আগে ক্লাসে প্রবেশ (Check-In) রেকর্ড করুন।"})
                    return
                sess = get_active_class_session(conn, today, user["batch_id"], now)
                policy = resolve_attendance_policy(conn, user["batch_id"])
                err, meta = verify_attendance_restrictions(conn, user, policy, sess, code, "check-out", data, client_ip, today, att)
                if err:
                    self.send_json(err[0], err[1])
                    return
                conn.execute(
                    """
                    UPDATE class_attendance
                    SET check_out_at = ?, verified_code = ?,
                        check_out_lat = COALESCE(?, check_out_lat),
                        check_out_lng = COALESCE(?, check_out_lng),
                        check_out_distance_m = COALESCE(?, check_out_distance_m)
                    WHERE id = ?
                    """,
                    (
                        now,
                        f"{att['verified_code']}->{code or att['verified_code']}",
                        meta["lat"],
                        meta["lng"],
                        meta["distance_m"],
                        att["id"],
                    ),
                )
                conn.commit()
                updated = conn.execute("SELECT * FROM class_attendance WHERE id = ?", (att["id"],)).fetchone()
                self.send_json(200, {"ok": True, "attendance": dict(updated)})
                return

            if path == "/api/admin/attendance/session":
                admin = self.require_admin(conn)
                if not admin:
                    return
                raw_bid = data.get("batch_id")
                batch_raw = "" if raw_bid is None else as_str(raw_bid)
                batch_id = parse_int(batch_raw, field_name="batch_id") if batch_raw and batch_raw != "all" else None
                session_date = as_str(data.get("session_date")) or today_bd_str()
                mode = as_str(data.get("mode")).lower()
                if batch_id is None:
                    conn.execute("UPDATE class_sessions SET is_active = 0 WHERE session_date = ?", (session_date,))
                else:
                    conn.execute("UPDATE class_sessions SET is_active = 0 WHERE session_date = ? AND batch_id = ?", (session_date, batch_id))
                policy_batch_id = batch_id if batch_id is not None else 0
                now = now_bd_iso()
                if mode == "auto":
                    conn.execute(
                        """
                        INSERT INTO attendance_policies (batch_id, require_active_session, updated_by, updated_at)
                        VALUES (?, 0, ?, ?)
                        ON CONFLICT(batch_id) DO UPDATE SET require_active_session = 0, updated_by = excluded.updated_by, updated_at = excluded.updated_at
                        """,
                        (policy_batch_id, admin["id"], now),
                    )
                    conn.commit()
                    self.send_json(200, {"ok": True, "mode": "auto", "batch_id": batch_id, "session_date": session_date})
                    return
                if mode in ("close", "closed"):
                    conn.execute(
                        """
                        INSERT INTO attendance_policies (batch_id, require_active_session, updated_by, updated_at)
                        VALUES (?, 1, ?, ?)
                        ON CONFLICT(batch_id) DO UPDATE SET require_active_session = 1, updated_by = excluded.updated_by, updated_at = excluded.updated_at
                        """,
                        (policy_batch_id, admin["id"], now),
                    )
                    conn.commit()
                    self.send_json(200, {"ok": True, "mode": "closed", "batch_id": batch_id, "session_date": session_date})
                    return
                dur_raw = data.get("duration_minutes")
                duration_minutes = max(0, min(720, parse_int(dur_raw, default=0, field_name="duration_minutes"))) if (dur_raw is not None and as_str(dur_raw) != "") else 0
                expires_at = add_minutes_bd_iso(duration_minutes) if duration_minutes > 0 else ""
                access_code = as_str(data.get("access_code")).upper() or f"{secrets.randbelow(9000) + 1000}"
                cur = conn.execute(
                    "INSERT INTO class_sessions (batch_id, session_date, access_code, is_active, expires_at, created_by, created_at) VALUES (?, ?, ?, 1, ?, ?, ?)",
                    (batch_id, session_date, access_code, expires_at, admin["id"], now),
                )
                conn.commit()
                self.send_json(201, {"id": cur.lastrowid, "batch_id": batch_id, "session_date": session_date, "access_code": access_code, "expires_at": expires_at})
                return

            if path == "/api/admin/attendance/policy":
                admin = self.require_admin(conn)
                if not admin:
                    return
                raw_bid = data.get("batch_id")
                batch_raw = "" if raw_bid is None else as_str(raw_bid)
                policy_batch_id = parse_int(batch_raw, field_name="batch_id") if (batch_raw and batch_raw not in ("all", "0")) else 0
                require_active = 1 if data.get("require_active_session") else 0
                require_device = 0 if (data.get("require_device_lock") is False or data.get("require_device_lock") == 0) else 1
                raw_lat = data.get("center_lat")
                raw_lng = data.get("center_lng")
                center_lat = None
                center_lng = None
                if raw_lat is not None and as_str(raw_lat) != "" and raw_lng is not None and as_str(raw_lng) != "":
                    try:
                        lat_n = float(raw_lat)
                        lng_n = float(raw_lng)
                    except (TypeError, ValueError):
                        self.send_json(400, {"error": "Invalid GPS coordinates", "error_bn": "সঠিক GPS Latitude এবং Longitude দিন।"})
                        return
                    if not math.isfinite(lat_n) or not math.isfinite(lng_n) or lat_n < -90 or lat_n > 90 or lng_n < -180 or lng_n > 180:
                        self.send_json(400, {"error": "Invalid GPS coordinates", "error_bn": "সঠিক GPS Latitude এবং Longitude দিন।"})
                        return
                    center_lat = lat_n
                    center_lng = lng_n
                rad_raw = data.get("radius_m")
                radius_m = max(20, min(5000, parse_int(rad_raw, default=150, field_name="radius_m"))) if (rad_raw is not None and as_str(rad_raw) != "") else 150
                allowed_ip = as_str(data.get("allowed_ip"))[:250]
                now = now_bd_iso()
                conn.execute(
                    """
                    INSERT INTO attendance_policies (batch_id, require_active_session, require_device_lock, center_lat, center_lng, radius_m, allowed_ip, updated_by, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(batch_id) DO UPDATE SET
                        require_active_session = excluded.require_active_session,
                        require_device_lock = excluded.require_device_lock,
                        center_lat = excluded.center_lat,
                        center_lng = excluded.center_lng,
                        radius_m = excluded.radius_m,
                        allowed_ip = excluded.allowed_ip,
                        updated_by = excluded.updated_by,
                        updated_at = excluded.updated_at
                    """,
                    (policy_batch_id, require_active, require_device, center_lat, center_lng, radius_m, allowed_ip, admin["id"], now),
                )
                conn.commit()
                self.send_json(200, {"ok": True, "policy": resolve_attendance_policy(conn, policy_batch_id)})
                return

            if path.startswith("/api/admin/batches/") and path.endswith("/settings"):
                admin = self.require_strict_admin(conn)
                if not admin:
                    return
                parts = path.strip("/").split("/")
                bid = parse_int(parts[3], field_name="batch_id")
                req_app = 1 if data.get("require_approval") else 0
                cur = conn.execute("UPDATE batches SET require_approval = ? WHERE id = ?", (req_app, bid))
                if cur.rowcount == 0:
                    self.send_json(404, {"error": "Batch not found"})
                    return
                conn.commit()
                self.send_json(200, {"ok": True, "require_approval": req_app})
                return

            if path.startswith("/api/admin/students/") and path.endswith("/approval"):
                admin = self.require_strict_admin(conn)
                if not admin:
                    return
                parts = path.strip("/").split("/")
                sid = parse_int(parts[3], field_name="student_id")
                status = as_str(data.get("status"))
                if status not in ("approved", "rejected", "pending"):
                    self.send_json(400, {"error": "Invalid status"})
                    return
                cur = conn.execute("UPDATE users SET approval_status = ? WHERE id = ? AND role = 'student'", (status, sid))
                if cur.rowcount == 0:
                    self.send_json(404, {"error": "Student not found"})
                    return
                if status != "approved":
                    conn.execute("DELETE FROM sessions WHERE user_id = ?", (sid,))
                conn.commit()
                self.send_json(200, {"ok": True, "approval_status": status})
                return

            if path == "/api/settings/prayer-times":
                user = self.require_user(conn)
                if not user:
                    return
                times = data.get("prayer_times") or {}
                if not isinstance(times, dict):
                    self.send_json(400, {"error": "prayer_times must be an object"})
                    return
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
                day_number = parse_int(data.get("day_number", 1), default=1, field_name="day_number")
                if not (1 <= day_number <= 40):
                    self.send_json(400, {"error": "day_number must be 1..40"})
                    return
                waqt = data.get("waqt", "")
                if waqt not in VALID_WAQTS:
                    self.send_json(400, {"error": "Invalid waqt"})
                    return
                existing_prayer = conn.execute(
                    "SELECT id FROM prayer_logs WHERE user_id = ? AND day_number = ? AND waqt = ?",
                    (user["id"], day_number, waqt),
                ).fetchone()
                if existing_prayer:
                    self.send_json(
                        403,
                        {
                            "error": "Already submitted and locked. Only Admin can edit via student override.",
                            "error_bn": "এই ওয়াক্তের সালাত একবার সংরক্ষণ ও লক হয়ে গেছে। শুধুমাত্র অ্যাডমিন এটি পরিবর্তন করতে পারবেন।",
                        },
                    )
                    return
                prayed_status = (data.get("prayed_status") or "").strip()
                if prayed_status not in VALID_PRAYER_STATUSES:
                    self.send_json(
                        400,
                        {
                            "error": "Invalid prayed_status",
                            "error_bn": "সালাতের সঠিক অবস্থা নির্বাচন করুন।",
                        },
                    )
                    return
                log_date = as_str(data.get("log_date")) or today_bd_str()
                got_first_takbir = 1 if prayed_status == "jamaah_takbir" else 0
                prayed_time = as_str(data.get("prayed_time"))
                dua_after = 1 if data.get("dua_after") else 0
                kalima_tasbih = 1 if data.get("kalima_tasbih") else 0
                description = as_str(data.get("description"))
                now = now_bd_iso()
                conn.execute(
                    """
                    INSERT INTO prayer_logs (user_id, day_number, log_date, waqt, prayed_status, got_first_takbir, prayed_time, dua_after, kalima_tasbih, description, locked, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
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
                self.send_json(200, {"ok": True, "locked": True, "got_first_takbir": got_first_takbir, "updated_at": now})
                return

            if path == "/api/checklist/log":
                user = self.require_user(conn)
                if not user:
                    return
                month_number = parse_int(data.get("month_number", 1), default=1, field_name="month_number")
                day_of_month = parse_int(data.get("day_of_month", 1), default=1, field_name="day_of_month")
                item_id = parse_int(data.get("item_id", 1), default=1, field_name="item_id")
                if not (1 <= month_number <= 4) or not (1 <= day_of_month <= 30):
                    self.send_json(400, {"error": "month_number 1..4 and day_of_month 1..30 required"})
                    return
                if not conn.execute("SELECT id FROM checklist_items WHERE id = ?", (item_id,)).fetchone():
                    self.send_json(400, {"error": "Invalid checklist item_id"})
                    return
                log_date = as_str(data.get("log_date")) or today_bd_str()
                completed = 1 if data.get("completed") else 0
                count_value = parse_int(data.get("count_value", 0), default=0, field_name="count_value")
                if count_value < 0:
                    count_value = 0
                description = as_str(data.get("description"))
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
                log_date = as_str(data.get("log_date")) or today_bd_str()
                fasting_type = as_str(data.get("fasting_type"), "none") or "none"
                fasting_note = as_str(data.get("fasting_note"))
                quran_pages = max(0, parse_int(data.get("quran_pages", 0), default=0, field_name="quran_pages"))
                journal_note = as_str(data.get("journal_note"))
                jumuah_kahf = 1 if data.get("jumuah_kahf") else 0
                jumuah_durood = 1 if data.get("jumuah_durood") else 0
                jumuah_early = 1 if data.get("jumuah_early") else 0
                sunnah_12_json = json.dumps(data.get("sunnah_12") or {})
                sadaqah_done = 1 if data.get("sadaqah_done") else 0
                sadaqah_note = as_str(data.get("sadaqah_note"))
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
                if len(parts) != 4:
                    self.send_json(404, {"error": "Endpoint not found"})
                    return
                quiz_id = parse_int(parts[2], field_name="quiz_id")
                quiz = conn.execute(
                    """
                    SELECT q.*, r.batch_id
                    FROM quizzes q
                    JOIN resources r ON r.id = q.resource_id
                    WHERE q.id = ?
                    """,
                    (quiz_id,),
                ).fetchone()
                if not quiz:
                    self.send_json(404, {"error": "Quiz not found"})
                    return
                if user["role"] == "student" and quiz["batch_id"] is not None and quiz["batch_id"] != user["batch_id"]:
                    self.send_json(403, {"error": "Access denied for this batch quiz", "error_bn": "এই কুইজটি শুধুমাত্র নির্ধারিত ব্যাচের জন্য।"})
                    return
                answers = data.get("answers") or {}
                if not isinstance(answers, dict):
                    self.send_json(400, {"error": "answers must be an object"})
                    return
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
                    chosen_raw = answers.get(qid_str)
                    if chosen_raw is None:
                        chosen_raw = answers.get(q["id"])
                    chosen = parse_int(chosen_raw, field_name="answer") if chosen_raw is not None else None
                    is_correct = chosen is not None and chosen == q["correct_index"]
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

            if path.startswith("/api/qa/") and path.endswith("/answer"):
                admin = self.require_admin(conn)
                if not admin:
                    return
                parts = path.strip("/").split("/")
                qid = parse_int(parts[2], field_name="qa_id")
                answer_text = (data.get("answer_text") or "").strip()
                scholar_verified = 1 if data.get("scholar_verified") else 0
                if not answer_text:
                    self.send_json(400, {"error": "Answer text required"})
                    return
                cur = conn.execute(
                    """
                    UPDATE qa_questions
                    SET answer_text = ?, answered_by = ?, scholar_verified = ?, answered_at = ?
                    WHERE id = ?
                    """,
                    (answer_text, admin["name"], scholar_verified, now_bd_iso(), qid),
                )
                if cur.rowcount == 0:
                    self.send_json(404, {"error": "Question not found"})
                    return
                conn.commit()
                self.send_json(200, {"ok": True})
                return

            # ================= ADMIN POST ROUTES =================
            if path == "/api/admin/backup":
                admin = self.require_strict_admin(conn)
                if not admin:
                    return
                backup_path = create_backup()
                with open(backup_path, "rb") as f:
                    bdata = f.read()
                fname = os.path.basename(backup_path)
                self.send_bytes(
                    200,
                    "application/octet-stream",
                    bdata,
                    {"Content-Disposition": f'attachment; filename="{fname}"'},
                )
                return

            if path == "/api/admin/optimize":
                admin = self.require_strict_admin(conn)
                if not admin:
                    return
                conn.close()
                optimize_database()
                conn = get_conn()
                self.send_json(200, {"ok": True, "message": "Database optimized"})
                return

            if path == "/api/admin/batches":
                admin = self.require_strict_admin(conn)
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
                except sqlite3.IntegrityError:
                    self.send_json(409, {"error": "Batch name already exists"})
                return

            if path == "/api/admin/feedback":
                admin = self.require_strict_admin(conn)
                if not admin:
                    return
                student_id = parse_int(data.get("student_id", 0), default=0, field_name="student_id")
                message = (data.get("message") or "").strip()
                context_type = data.get("context_type", "general")
                context_ref = (data.get("context_ref") or "").strip()
                if not student_id or not message:
                    self.send_json(400, {"error": "student_id and message required"})
                    return
                if not conn.execute("SELECT id FROM users WHERE id = ?", (student_id,)).fetchone():
                    self.send_json(404, {"error": "Student not found"})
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
                admin = self.require_strict_admin(conn)
                if not admin:
                    return
                raw_bid = data.get("batch_id")
                batch_raw = "" if raw_bid is None else as_str(raw_bid)
                batch_id = parse_int(batch_raw, field_name="batch_id") if batch_raw and batch_raw != "all" else None
                if batch_id is not None and not conn.execute("SELECT id FROM batches WHERE id = ?", (batch_id,)).fetchone():
                    self.send_json(400, {"error": "Invalid batch_id"})
                    return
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

            if path == "/api/admin/syllabus":
                admin = self.require_strict_admin(conn)
                if not admin:
                    return
                division = (data.get("division") or "general").strip().lower()
                if division not in ("general", "alim"):
                    self.send_json(400, {"error": "Division must be general or alim"})
                    return
                folder_serial = parse_int(data.get("folder_serial", 0), field_name="folder_serial")
                folder_name = (data.get("folder_name") or "").strip()
                part_no = parse_int(data.get("part_no", 1), field_name="part_no")
                title_bn = (data.get("title_bn") or "").strip()
                title_en = (data.get("title_en") or title_bn).strip()
                summary_bn = (data.get("summary_bn") or "").strip()
                pdf_path = (data.get("pdf_path") or "").strip()
                page_range = (data.get("page_range") or "").strip()
                is_locked = 0 if data.get("is_locked") in (0, False) else 1
                if not folder_name or not title_bn:
                    self.send_json(400, {"error": "Folder name and title required"})
                    return
                dup = conn.execute(
                    "SELECT id FROM syllabus_items WHERE division = ? AND folder_name = ? AND title_bn = ?",
                    (division, folder_name, title_bn),
                ).fetchone()
                if dup:
                    self.send_json(409, {"error": "Duplicate syllabus item"})
                    return
                now_s = now_bd_iso()
                cur = conn.execute(
                    """
                    INSERT INTO syllabus_items (division, folder_serial, folder_name, part_no, title_bn, title_en, summary_bn, pdf_path, page_range, is_locked, created_by, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (division, folder_serial, folder_name, part_no, title_bn, title_en, summary_bn, pdf_path, page_range, is_locked, admin["id"], now_s),
                )
                new_sid = cur.lastrowid
                if is_locked == 0:
                    raw_bid = data.get("batch_id")
                    bid_str = "" if raw_bid is None else as_str(raw_bid).lower()
                    target_bid = 0 if (not bid_str or bid_str == "all") else parse_int(raw_bid, default=0, field_name="batch_id")
                    conn.execute(
                        "INSERT INTO syllabus_batch_access (syllabus_id, batch_id, is_locked, updated_at) VALUES (?, ?, 0, ?)",
                        (new_sid, target_bid, now_s),
                    )
                conn.commit()
                self.send_json(201, {"ok": True, "id": new_sid, "is_locked": is_locked})
                return

            if path == "/api/admin/syllabus/lock":
                admin = self.require_strict_admin(conn)
                if not admin:
                    return
                is_locked = 0 if data.get("is_locked") in (0, False) else 1
                division = (data.get("division") or "").strip().lower()
                folder_name = (data.get("folder_name") or "").strip()
                raw_bids = data.get("batch_ids")
                if isinstance(raw_bids, list) and raw_bids:
                    target_bids = [
                        0 if (b is None or as_str(b).lower() in ("", "all")) else parse_int(b, default=0, field_name="batch_ids")
                        for b in raw_bids
                    ]
                else:
                    raw_bid = data.get("batch_id")
                    bid_str = "" if raw_bid is None else as_str(raw_bid).lower()
                    target_bids = [0 if (not bid_str or bid_str == "all") else parse_int(raw_bid, default=0, field_name="batch_id")]

                if data.get("id") is not None:
                    sid = parse_int(data.get("id"), field_name="syllabus_id")
                    if not conn.execute("SELECT id FROM syllabus_items WHERE id = ?", (sid,)).fetchone():
                        self.send_json(404, {"error": "Syllabus item not found"})
                        return
                    target_ids = [sid]
                elif folder_name:
                    if division in ("general", "alim"):
                        rows = conn.execute(
                            "SELECT id FROM syllabus_items WHERE division = ? AND folder_name = ?",
                            (division, folder_name),
                        ).fetchall()
                    else:
                        rows = conn.execute(
                            "SELECT id FROM syllabus_items WHERE folder_name = ?",
                            (folder_name,),
                        ).fetchall()
                    target_ids = [r["id"] for r in rows]
                elif data.get("all"):
                    if division in ("general", "alim"):
                        rows = conn.execute("SELECT id FROM syllabus_items WHERE division = ?", (division,)).fetchall()
                    else:
                        rows = conn.execute("SELECT id FROM syllabus_items").fetchall()
                    target_ids = [r["id"] for r in rows]
                else:
                    self.send_json(400, {"error": "Provide id, folder_name, or all=true"})
                    return

                now_s = now_bd_iso()
                for sid in target_ids:
                    for bid in target_bids:
                        if is_locked == 1 and bid == 0:
                            conn.execute("DELETE FROM syllabus_batch_access WHERE syllabus_id = ?", (sid,))
                        else:
                            conn.execute(
                                """
                                INSERT INTO syllabus_batch_access (syllabus_id, batch_id, is_locked, updated_at)
                                VALUES (?, ?, ?, ?)
                                ON CONFLICT(syllabus_id, batch_id) DO UPDATE SET is_locked = excluded.is_locked, updated_at = excluded.updated_at
                                """,
                                (sid, bid, is_locked, now_s),
                            )
                    has_un = conn.execute(
                        "SELECT 1 FROM syllabus_batch_access WHERE syllabus_id = ? AND is_locked = 0 LIMIT 1",
                        (sid,),
                    ).fetchone()
                    conn.execute("UPDATE syllabus_items SET is_locked = ? WHERE id = ?", (0 if has_un else 1, sid))
                conn.commit()
                self.send_json(200, {"ok": True, "is_locked": is_locked, "batch_ids": target_bids, "updated": len(target_ids)})
                return

            if path == "/api/admin/syllabus/delete-folder":
                admin = self.require_strict_admin(conn)
                if not admin:
                    return
                division = (data.get("division") or "").strip().lower()
                folder_name = (data.get("folder_name") or "").strip()
                if not folder_name:
                    self.send_json(400, {"error": "folder_name required"})
                    return
                if division in ("general", "alim"):
                    rows = conn.execute(
                        "SELECT id FROM syllabus_items WHERE division = ? AND folder_name = ?",
                        (division, folder_name),
                    ).fetchall()
                else:
                    rows = conn.execute("SELECT id FROM syllabus_items WHERE folder_name = ?", (folder_name,)).fetchall()
                ids = [r["id"] for r in rows]
                for sid in ids:
                    conn.execute("DELETE FROM syllabus_batch_access WHERE syllabus_id = ?", (sid,))
                    conn.execute("DELETE FROM syllabus_items WHERE id = ?", (sid,))
                conn.commit()
                self.send_json(200, {"ok": True, "deleted": len(ids)})
                return

            if path == "/api/admin/quizzes":
                admin = self.require_strict_admin(conn)
                if not admin:
                    return
                resource_id = parse_int(data.get("resource_id", 0), default=0, field_name="resource_id")
                title_bn = (data.get("title_bn") or "").strip()
                title_en = (data.get("title_en") or title_bn).strip()
                questions = data.get("questions")
                if not resource_id or not title_bn or not isinstance(questions, list) or not questions:
                    self.send_json(400, {"error": "resource_id, title_bn and non-empty questions array required"})
                    return
                res_row = conn.execute("SELECT id FROM resources WHERE id = ?", (resource_id,)).fetchone()
                if not res_row:
                    self.send_json(404, {"error": "Resource not found", "error_bn": "সংশ্লিষ্ট রিসোর্সটি পাওয়া যায়নি।"})
                    return

                validated_questions = []
                for idx, q in enumerate(questions, start=1):
                    if not isinstance(q, dict):
                        self.send_json(400, {"error": f"Question {idx} must be an object"})
                        return
                    q_bn = (q.get("question_bn") or q.get("question") or "").strip()
                    q_en = (q.get("question_en") or q_bn).strip()
                    opts = q.get("options") or []
                    if not q_bn or not isinstance(opts, list) or len(opts) < 2 or len(opts) > 4 or any(o is None or not str(o).strip() for o in opts):
                        self.send_json(
                            400,
                            {
                                "error": f"Question {idx} must have text and 2-4 non-empty options",
                                "error_bn": f"প্রশ্ন #{idx}: প্রশ্ন এবং কমপক্ষে ২-৪টি অপশন সঠিকভাবে লিখুন।",
                            },
                        )
                        return
                    clean_opts = [str(o).strip() for o in opts]
                    cidx = parse_int(q.get("correct_index"), field_name=f"questions[{idx}].correct_index")
                    if not (0 <= cidx <= 3) or cidx >= len(clean_opts):
                        self.send_json(
                            400,
                            {
                                "error": f"Question {idx} has invalid correct_index (must be 0..{len(clean_opts) - 1})",
                                "error_bn": f"প্রশ্ন #{idx}: সঠিক উত্তরের নম্বর 0..{len(clean_opts) - 1} এর মধ্যে হতে হবে।",
                            },
                        )
                        return
                    exp_bn = (q.get("explanation_bn") or "").strip()
                    exp_en = (q.get("explanation_en") or exp_bn).strip()
                    validated_questions.append((q_bn, q_en, json.dumps(clean_opts, ensure_ascii=False), cidx, exp_bn, exp_en))

                if not validated_questions:
                    self.send_json(400, {"error": "At least 1 valid question is required"})
                    return

                existing_q = conn.execute("SELECT id FROM quizzes WHERE resource_id = ?", (resource_id,)).fetchone()
                if existing_q:
                    quiz_id = existing_q["id"]
                    conn.execute(
                        "UPDATE quizzes SET title_bn = ?, title_en = ? WHERE id = ?",
                        (title_bn, title_en, quiz_id),
                    )
                else:
                    cur = conn.execute(
                        "INSERT INTO quizzes (resource_id, title_bn, title_en, created_at) VALUES (?, ?, ?, ?)",
                        (resource_id, title_bn, title_en, now_bd_iso()),
                    )
                    quiz_id = cur.lastrowid

                rows_to_insert = [(quiz_id, *vq) for vq in validated_questions]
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
                admin = self.require_strict_admin(conn)
                if not admin:
                    return
                parts = path.strip("/").split("/")
                sid = parse_int(parts[3], field_name="student_id")
                if not conn.execute("SELECT id FROM users WHERE id = ?", (sid,)).fetchone():
                    self.send_json(404, {"error": "Student not found"})
                    return
                day_number = parse_int(data.get("day_number", 1), default=1, field_name="day_number")
                waqt = data.get("waqt", "")
                if not (1 <= day_number <= 40) or waqt not in VALID_WAQTS:
                    self.send_json(400, {"error": "Valid day_number (1..40) and waqt required"})
                    return
                prayed_status = (data.get("prayed_status") or "").strip()
                if prayed_status not in VALID_PRAYER_STATUSES:
                    self.send_json(400, {"error": "Invalid prayed_status"})
                    return
                got_first_takbir = 1 if prayed_status == "jamaah_takbir" else 0
                existing_row = conn.execute(
                    "SELECT dua_after, kalima_tasbih, log_date FROM prayer_logs WHERE user_id = ? AND day_number = ? AND waqt = ?",
                    (sid, day_number, waqt),
                ).fetchone()
                if "dua_after" in data:
                    dua_after = 1 if data.get("dua_after") else 0
                else:
                    dua_after = existing_row["dua_after"] if existing_row else 0
                if "kalima_tasbih" in data:
                    kalima_tasbih = 1 if data.get("kalima_tasbih") else 0
                else:
                    kalima_tasbih = existing_row["kalima_tasbih"] if existing_row else 0
                prayed_time = as_str(data.get("prayed_time"))
                description = as_str(data.get("description"))
                if data.get("log_date"):
                    log_date = as_str(data.get("log_date"))
                elif existing_row:
                    log_date = existing_row["log_date"]
                else:
                    log_date = today_bd_str()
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
                self.send_json(200, {"ok": True, "got_first_takbir": got_first_takbir, "dua_after": dua_after, "kalima_tasbih": kalima_tasbih, "updated_at": now})
                return

            if path.startswith("/api/admin/students/") and path.endswith("/reset-data"):
                admin = self.require_strict_admin(conn)
                if not admin:
                    return
                parts = path.strip("/").split("/")
                sid = parse_int(parts[3], field_name="student_id")
                target = conn.execute("SELECT id, role FROM users WHERE id = ?", (sid,)).fetchone()
                if not target:
                    self.send_json(404, {"error": "Student not found"})
                    return
                if target["role"] == "admin":
                    self.send_json(400, {"error": "Cannot reset admin data", "error_bn": "অ্যাডমিনের ডেটা রিসেট করা যাবে না।"})
                    return
                for tbl, col in (
                    ("prayer_logs", "user_id"),
                    ("checklist_logs", "user_id"),
                    ("daily_extras", "user_id"),
                    ("quiz_attempts", "user_id"),
                    ("admin_feedback", "student_id"),
                    ("qa_questions", "user_id"),
                    ("class_attendance", "user_id"),
                ):
                    conn.execute(f"DELETE FROM {tbl} WHERE {col} = ?", (sid,))
                conn.execute("UPDATE users SET bound_device_id = '' WHERE id = ?", (sid,))
                conn.commit()
                self.send_json(200, {"ok": True})
                return

            if path.startswith("/api/admin/students/") and path.endswith("/reset-device"):
                admin = self.require_admin(conn)
                if not admin:
                    return
                parts = path.strip("/").split("/")
                sid = parse_int(parts[3], field_name="student_id")
                cur = conn.execute("UPDATE users SET bound_device_id = '' WHERE id = ?", (sid,))
                if cur.rowcount == 0:
                    self.send_json(404, {"error": "Student not found"})
                    return
                conn.commit()
                self.send_json(200, {"ok": True})
                return

            if path.startswith("/api/admin/resources/") and path.endswith("/batch"):
                admin = self.require_strict_admin(conn)
                if not admin:
                    return
                parts = path.strip("/").split("/")
                rid = parse_int(parts[3], field_name="resource_id")
                raw_bid = data.get("batch_id")
                batch_raw = "" if raw_bid is None else as_str(raw_bid)
                batch_id = parse_int(batch_raw, field_name="batch_id") if batch_raw and batch_raw != "all" else None
                if batch_id is not None and not conn.execute("SELECT id FROM batches WHERE id = ?", (batch_id,)).fetchone():
                    self.send_json(400, {"error": "Invalid batch_id", "error_bn": "সঠিক ব্যাচ নির্বাচন করুন।"})
                    return
                cur = conn.execute("UPDATE resources SET batch_id = ? WHERE id = ?", (batch_id, rid))
                if cur.rowcount == 0:
                    self.send_json(404, {"error": "Resource not found"})
                    return
                conn.commit()
                self.send_json(200, {"ok": True, "batch_id": batch_id})
                return

            if path == "/api/admin/users":
                admin = self.require_strict_admin(conn)
                if not admin:
                    return
                name = as_str(data.get("name"))
                roll = as_str(data.get("roll")) or "ADM"
                contact = normalize_contact(as_str(data.get("contact")))
                password = as_str(data.get("password"))
                role = as_str(data.get("role")) or "admin"
                batch_raw = as_str(data.get("batch_id"))
                if not name or not contact or len(password) < 4:
                    self.send_json(400, {"error": "Name, valid contact, and password (min 4 chars) required", "error_bn": "নাম, জিমেইল/মোবাইল এবং পাসওয়ার্ড (কমপক্ষে ৪ অক্ষর) লিখুন।"})
                    return
                valid, contact_type = is_valid_contact(contact)
                if not valid:
                    self.send_json(400, {"error": "Invalid Gmail/email or mobile number", "error_bn": "সঠিক জিমেইল অথবা মোবাইল নম্বর দিন।"})
                    return
                if role not in ("student", "scholar", "admin"):
                    self.send_json(400, {"error": "Invalid role"})
                    return
                if conn.execute("SELECT id FROM users WHERE contact = ?", (contact,)).fetchone():
                    self.send_json(409, {"error": "Account already exists", "error_bn": "এই জিমেইল বা মোবাইল নম্বর দিয়ে আগেই অ্যাকাউন্ট রয়েছে।"})
                    return
                batch_id = parse_int(batch_raw, field_name="batch_id") if batch_raw else conn.execute("SELECT id FROM batches ORDER BY id LIMIT 1").fetchone()[0]
                if not conn.execute("SELECT id FROM batches WHERE id = ?", (batch_id,)).fetchone():
                    self.send_json(400, {"error": "Invalid batch_id"})
                    return
                now = now_bd_iso()
                today = today_bd_str()
                default_times = json.dumps({"fajr": "05:15", "dhuhr": "13:15", "asr": "16:15", "maghrib": "17:25", "isha": "19:30"})
                cur = conn.execute(
                    """
                    INSERT INTO users (name, roll, batch_id, contact, contact_type, password_hash, role, is_verified, approval_status, start_date, prayer_times_json, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'approved', ?, ?, ?)
                    """,
                    (name, roll, batch_id, contact, contact_type, hash_password(password), role, today, default_times, now),
                )
                conn.commit()
                self.send_json(201, {"ok": True, "id": cur.lastrowid, "role": role})
                return

            if path.startswith("/api/admin/users/") and path.endswith("/role"):
                admin = self.require_strict_admin(conn)
                if not admin:
                    return
                parts = path.strip("/").split("/")
                uid = parse_int(parts[3], field_name="user_id")
                if uid == admin["id"]:
                    self.send_json(400, {"error": "Cannot modify your own role", "error_bn": "নিজের রোল পরিবর্তন করা যাবে না।"})
                    return
                new_role = (data.get("role") or "").strip()
                if new_role not in ("student", "scholar", "admin"):
                    self.send_json(400, {"error": "Invalid role"})
                    return
                cur = conn.execute("UPDATE users SET role = ? WHERE id = ?", (new_role, uid))
                if cur.rowcount == 0:
                    self.send_json(404, {"error": "User not found"})
                    return
                conn.commit()
                self.send_json(200, {"ok": True, "role": new_role})
                return

            if path.startswith("/api/admin/users/") and path.endswith("/reset-password"):
                admin = self.require_strict_admin(conn)
                if not admin:
                    return
                parts = path.strip("/").split("/")
                uid = parse_int(parts[3], field_name="user_id")
                new_password = as_str(data.get("new_password"))
                if len(new_password) < 4:
                    self.send_json(
                        400,
                        {
                            "error": "Password must be at least 4 characters",
                            "error_bn": "নতুন পাসওয়ার্ড কমপক্ষে ৪ অক্ষরের হতে হবে।",
                        },
                    )
                    return
                cur = conn.execute("UPDATE users SET password_hash = ? WHERE id = ?", (hash_password(new_password), uid))
                if cur.rowcount == 0:
                    self.send_json(404, {"error": "User not found"})
                    return
                conn.execute("DELETE FROM sessions WHERE user_id = ?", (uid,))
                conn.commit()
                self.send_json(200, {"ok": True})
                return

            if path.startswith("/api/admin/qa/") and path.endswith("/delete"):
                admin = self.require_admin(conn)
                if not admin:
                    return
                parts = path.strip("/").split("/")
                qid = parse_int(parts[3], field_name="qa_id")
                cur = conn.execute("DELETE FROM qa_questions WHERE id = ?", (qid,))
                if cur.rowcount == 0:
                    self.send_json(404, {"error": "Question not found"})
                    return
                conn.commit()
                self.send_json(200, {"ok": True})
                return

            if path.startswith("/api/admin/qa/") and path.endswith("/answer"):
                admin = self.require_admin(conn)
                if not admin:
                    return
                parts = path.strip("/").split("/")
                qid = parse_int(parts[3], field_name="qa_id")
                answer_text = (data.get("answer_text") or "").strip()
                scholar_verified = 1 if data.get("scholar_verified") else 0
                if not answer_text:
                    self.send_json(400, {"error": "Answer text required"})
                    return
                cur = conn.execute(
                    """
                    UPDATE qa_questions
                    SET answer_text = ?, answered_by = ?, scholar_verified = ?, answered_at = ?
                    WHERE id = ?
                    """,
                    (answer_text, admin["name"], scholar_verified, now_bd_iso(), qid),
                )
                if cur.rowcount == 0:
                    self.send_json(404, {"error": "Question not found"})
                    return
                conn.commit()
                self.send_json(200, {"ok": True})
                return

            self.send_json(404, {"error": "Endpoint not found"})
        except PayloadTooLargeError as exc:
            self.send_json(413, {"error": str(exc), "error_bn": "ফাইলের আকার অনুমোদিত সীমার (২৫ MB) চেয়ে বেশি।"})
        except BadRequestError as exc:
            self.send_json(400, {"error": str(exc), "error_bn": exc.msg_bn})
        except sqlite3.IntegrityError as exc:
            self.send_json(400, {"error": f"Database constraint error: {exc}", "error_bn": "ডেটাবেজ সংক্রান্ত সঠিক মান দিন।"})
        except DatabaseBusyError as exc:
            self.send_json(503, {"error": str(exc), "error_bn": "ডেটাবেজ ব্যস্ত রয়েছে, কিছুক্ষণ পর চেষ্টা করুন।"})
        except Exception as exc:
            self.send_json(500, {"error": str(exc)})
        finally:
            conn.close()

    def do_DELETE(self):
        parsed = urlparse(self.path)
        path = parsed.path
        conn = get_conn()
        try:
            if path.startswith("/api/admin/students/"):
                admin = self.require_strict_admin(conn)
                if not admin:
                    return
                parts = path.strip("/").split("/")
                if len(parts) == 4:
                    sid = parse_int(parts[3], field_name="student_id")
                    if sid == admin["id"]:
                        self.send_json(400, {"error": "Cannot delete yourself", "error_bn": "নিজের অ্যাকাউন্ট মুছে ফেলা যাবে না।"})
                        return
                    target = conn.execute("SELECT id, role FROM users WHERE id = ?", (sid,)).fetchone()
                    if not target:
                        self.send_json(404, {"error": "Student not found"})
                        return
                    if target["role"] == "admin":
                        self.send_json(400, {"error": "Cannot delete admin user", "error_bn": "অ্যাডমিন অ্যাকাউন্ট মুছে ফেলা যাবে না।"})
                        return
                    conn.execute("DELETE FROM sessions WHERE user_id = ?", (sid,))
                    conn.execute("DELETE FROM admin_feedback WHERE student_id = ? OR admin_id = ?", (sid, sid))
                    conn.execute("DELETE FROM qa_questions WHERE user_id = ?", (sid,))
                    conn.execute("DELETE FROM quiz_attempts WHERE user_id = ?", (sid,))
                    conn.execute("DELETE FROM daily_extras WHERE user_id = ?", (sid,))
                    conn.execute("DELETE FROM checklist_logs WHERE user_id = ?", (sid,))
                    conn.execute("DELETE FROM prayer_logs WHERE user_id = ?", (sid,))
                    conn.execute("DELETE FROM class_attendance WHERE user_id = ?", (sid,))
                    conn.execute("DELETE FROM users WHERE id = ?", (sid,))
                    conn.commit()
                    self.send_json(200, {"ok": True})
                    return

            if path.startswith("/api/admin/notices/"):
                admin = self.require_strict_admin(conn)
                if not admin:
                    return
                parts = path.strip("/").split("/")
                if len(parts) == 4:
                    nid = parse_int(parts[3], field_name="notice_id")
                    cur = conn.execute("DELETE FROM notices WHERE id = ?", (nid,))
                    if cur.rowcount == 0:
                        self.send_json(404, {"error": "Notice not found"})
                        return
                    conn.commit()
                    self.send_json(200, {"ok": True})
                    return

            if path.startswith("/api/admin/syllabus/"):
                admin = self.require_strict_admin(conn)
                if not admin:
                    return
                parts = path.strip("/").split("/")
                if len(parts) == 4:
                    sid = parse_int(parts[3], field_name="syllabus_id")
                    conn.execute("DELETE FROM syllabus_batch_access WHERE syllabus_id = ?", (sid,))
                    cur = conn.execute("DELETE FROM syllabus_items WHERE id = ?", (sid,))
                    if cur.rowcount == 0:
                        self.send_json(404, {"error": "Syllabus item not found"})
                        return
                    conn.commit()
                    self.send_json(200, {"ok": True})
                    return

            if path.startswith("/api/admin/resources/"):
                admin = self.require_strict_admin(conn)
                if not admin:
                    return
                parts = path.strip("/").split("/")
                if len(parts) == 4:
                    rid = parse_int(parts[3], field_name="resource_id")
                    row = conn.execute("SELECT file_path FROM resources WHERE id = ?", (rid,)).fetchone()
                    if not row:
                        self.send_json(404, {"error": "Resource not found"})
                        return
                    conn.execute("DELETE FROM resources WHERE id = ?", (rid,))
                    conn.commit()
                    if row["file_path"] and os.path.isfile(row["file_path"]):
                        try:
                            os.remove(row["file_path"])
                        except OSError:
                            pass
                    self.send_json(200, {"ok": True})
                    return

            if path.startswith("/api/admin/qa/"):
                admin = self.require_admin(conn)
                if not admin:
                    return
                parts = path.strip("/").split("/")
                if len(parts) == 4:
                    qid = parse_int(parts[3], field_name="qa_id")
                    cur = conn.execute("DELETE FROM qa_questions WHERE id = ?", (qid,))
                    if cur.rowcount == 0:
                        self.send_json(404, {"error": "Question not found"})
                        return
                    conn.commit()
                    self.send_json(200, {"ok": True})
                    return

            self.send_json(404, {"error": "Endpoint not found"})
        except BadRequestError as exc:
            self.send_json(400, {"error": str(exc), "error_bn": exc.msg_bn})
        except sqlite3.IntegrityError as exc:
            self.send_json(400, {"error": f"Database constraint error: {exc}"})
        except DatabaseBusyError as exc:
            self.send_json(503, {"error": str(exc), "error_bn": "ডেটাবেজ ব্যস্ত রয়েছে, কিছুক্ষণ পর চেষ্টা করুন।"})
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
