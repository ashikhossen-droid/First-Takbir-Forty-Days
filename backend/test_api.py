import base64
import json
import os
import tempfile
import threading
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer


def req(base_url, path, method="GET", body=None, token=None):
    headers = {}
    data = None
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if body is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(body).encode("utf-8")
    r = urllib.request.Request(f"{base_url}{path}", data=data, headers=headers, method=method)
    with urllib.request.urlopen(r) as resp:
        raw = resp.read()
        ctype = resp.headers.get("Content-Type", "")
        if "application/json" in ctype:
            return resp.status, ctype, json.loads(raw.decode("utf-8"))
        return resp.status, ctype, raw


def expect_http_error(expected_code, base_url, path, method="GET", body=None, token=None):
    try:
        req(base_url, path, method=method, body=body, token=token)
        raise AssertionError(f"Expected HTTP {expected_code} for {method} {path}, but succeeded")
    except urllib.error.HTTPError as e:
        assert e.code == expected_code, f"Expected {expected_code} for {method} {path}, got {e.code}"
        return e


def main():
    with tempfile.TemporaryDirectory() as tmpdir:
        test_db = os.path.join(tmpdir, "test_first_takbir.db")
        os.environ["FT_DB_PATH"] = test_db

        # Import after setting FT_DB_PATH so live DB is never touched
        from db import DB_PATH, init_db
        from server import AppHandler, calculate_streak

        assert os.path.abspath(DB_PATH) == os.path.abspath(test_db), "Test must use isolated FT_DB_PATH"
        init_db()

        # Unit check for out-of-order streak calculation
        streak_rows = (
            [{"day_number": 1, "got_first_takbir": 1} for _ in range(5)]
            + [{"day_number": 2, "got_first_takbir": 1} for _ in range(5)]
            + [{"day_number": 10, "got_first_takbir": 1}]
        )
        s_val, t_val = calculate_streak(streak_rows)
        assert s_val == 2 and t_val == 11, f"Expected streak 2, total 11; got {s_val}, {t_val}"

        server = ThreadingHTTPServer(("127.0.0.1", 0), AppHandler)
        port = server.server_address[1]
        base_url = f"http://127.0.0.1:{port}"
        th = threading.Thread(target=server.serve_forever, daemon=True)
        th.start()

        try:
            # 1. Static & PWA asset serving checks
            st, _, html = req(base_url, "/")
            assert st == 200 and b"First Takbir 40 Days" in html
            st, _, admin_html = req(base_url, "/admin/")
            assert st == 200 and b"First Takbir 40 Days" in admin_html
            st, _, icon_data = req(base_url, "/icons/icon-192.png")
            assert st == 200 and icon_data.startswith(b"\x89PNG")
            st, _, mf_data = req(base_url, "/manifest.json")
            assert st == 200 and mf_data["name"] == "First Takbir 40 Days" and any(
                "icon-512.png" in ic["src"] for ic in mf_data["icons"]
            )
            # /favicon.ico and missing .js must NOT fall back to index.html
            st, fav_ctype, fav_data = req(base_url, "/favicon.ico")
            assert st in (200, 204) and b"<!DOCTYPE html>" not in fav_data
            assert "text/html" not in fav_ctype
            expect_http_error(404, base_url, "/does-not-exist-123.js")

            # 2. Batches list
            st, _, batches = req(base_url, "/api/batches")
            assert st == 200 and len(batches["batches"]) >= 3
            batch1_id = batches["batches"][0]["id"]
            batch2_id = batches["batches"][1]["id"]

            # 3. Formatted mobile login works identically to normalized mobile
            st, _, fmt_login = req(
                base_url,
                "/api/auth/login",
                method="POST",
                body={"contact": "01700-000001", "password": "123456"},
            )
            assert st == 200 and fmt_login["token"] and fmt_login["user"]["contact"] == "01700000001"

            # 4. Student registration requires OTP verification
            expect_http_error(
                400,
                base_url,
                "/api/auth/register",
                method="POST",
                body={
                    "name": "Tariqul Islam",
                    "roll": "205",
                    "batch_id": batch1_id,
                    "contact": "tariqul@gmail.com",
                    "password": "secret",
                },
            )

            st, _, otp_res = req(
                base_url,
                "/api/auth/send-otp",
                method="POST",
                body={"contact": "tariqul@gmail.com"},
            )
            assert st == 200 and otp_res["demo_otp"]

            st, _, reg = req(
                base_url,
                "/api/auth/register",
                method="POST",
                body={
                    "name": "Tariqul Islam",
                    "roll": "205",
                    "batch_id": batch1_id,
                    "contact": "tariqul@gmail.com",
                    "otp_code": otp_res["demo_otp"],
                    "password": "secret",
                },
            )
            assert st == 201 and reg.get("pending") is True and not reg.get("token")
            expect_http_error(
                403,
                base_url,
                "/api/auth/login",
                method="POST",
                body={"contact": "tariqul@gmail.com", "password": "secret"},
            )
            _, _, adm_pre = req(
                base_url,
                "/api/auth/login",
                method="POST",
                body={"contact": "admin@firsttakbir.org", "password": "admin123"},
            )
            pre_a_token = adm_pre["token"]
            st, _, _ = req(
                base_url,
                f"/api/admin/students/{reg['user']['id']}/approval",
                method="POST",
                token=pre_a_token,
                body={"status": "approved"},
            )
            assert st == 200
            st, _, s_login = req(
                base_url,
                "/api/auth/login",
                method="POST",
                body={"contact": "tariqul@gmail.com", "password": "secret"},
            )
            assert st == 200 and s_login["token"]
            s_token = s_login["token"]

            # Register a second student in batch 1 (later promoted to scholar) and approve via Admin
            _, _, otp2 = req(base_url, "/api/auth/send-otp", method="POST", body={"contact": "scholar@gmail.com"})
            _, _, reg2 = req(
                base_url,
                "/api/auth/register",
                method="POST",
                body={
                    "name": "Ustad Scholar",
                    "roll": "206",
                    "batch_id": batch1_id,
                    "contact": "scholar@gmail.com",
                    "otp_code": otp2["demo_otp"],
                    "password": "secret",
                },
            )
            scholar_uid = reg2["user"]["id"]
            st, _, _ = req(
                base_url,
                f"/api/admin/students/{scholar_uid}/approval",
                method="POST",
                token=pre_a_token,
                body={"status": "approved"},
            )
            assert st == 200
            _, _, sch_login = req(
                base_url,
                "/api/auth/login",
                method="POST",
                body={"contact": "scholar@gmail.com", "password": "secret"},
            )
            scholar_token = sch_login["token"]

            # Switch batch 2 to auto-approve and register student with CSV formula name
            st, _, _ = req(
                base_url,
                f"/api/admin/batches/{batch2_id}/settings",
                method="POST",
                token=pre_a_token,
                body={"require_approval": 0},
            )
            assert st == 200
            _, _, otp3 = req(base_url, "/api/auth/send-otp", method="POST", body={"contact": "01811-223344"})
            _, _, reg3 = req(
                base_url,
                "/api/auth/register",
                method="POST",
                body={
                    "name": "=CMD|'/C calc'!A0",
                    "roll": "207",
                    "batch_id": batch2_id,
                    "contact": "01811-223344",
                    "otp_code": otp3["demo_otp"],
                    "password": "secret",
                },
            )
            b2_token = reg3["token"]
            assert b2_token

            # 5. Log First Takbir prayer + verify lock + server-side got_first_takbir + validation
            st, _, pray_res = req(
                base_url,
                "/api/prayers/log",
                method="POST",
                token=s_token,
                body={
                    "day_number": 1,
                    "waqt": "fajr",
                    "prayed_status": "jamaah_takbir",
                    "got_first_takbir": 0,  # should be computed server-side as 1
                    "prayed_time": "05:15",
                    "dua_after": 1,
                    "kalima_tasbih": 1,
                    "description": "Alhamdulillah caught first takbir",
                },
            )
            assert st == 200 and pray_res["locked"] is True and pray_res["got_first_takbir"] == 1

            # Student CANNOT overwrite locked prayer
            expect_http_error(
                403,
                base_url,
                "/api/prayers/log",
                method="POST",
                token=s_token,
                body={"day_number": 1, "waqt": "fajr", "prayed_status": "missed"},
            )

            # Invalid prayed_status & invalid int return 400 (not 500)
            expect_http_error(
                400,
                base_url,
                "/api/prayers/log",
                method="POST",
                token=s_token,
                body={"day_number": 2, "waqt": "fajr", "prayed_status": "invalid_status"},
            )
            expect_http_error(
                400,
                base_url,
                "/api/prayers/log",
                method="POST",
                token=s_token,
                body={"day_number": "not_an_int", "waqt": "fajr", "prayed_status": "missed"},
            )
            # Bengali numerals + server-side got_first_takbir = 0 when missed + non-string field returns 400 (not 500)
            st, _, pray_bn = req(
                base_url,
                "/api/prayers/log",
                method="POST",
                token=s_token,
                body={
                    "day_number": "২",
                    "waqt": "dhuhr",
                    "prayed_status": "missed",
                    "got_first_takbir": 1,  # client lie must be ignored
                },
            )
            assert st == 200 and pray_bn["got_first_takbir"] == 0
            expect_http_error(
                400,
                base_url,
                "/api/prayers/log",
                method="POST",
                token=s_token,
                body={"day_number": 2, "waqt": "asr", "prayed_status": "alone_ontime", "log_date": ["bad"]},
            )
            st, _, pray_alone = req(
                base_url,
                "/api/prayers/log",
                method="POST",
                token=s_token,
                body={"day_number": 2, "waqt": "asr", "prayed_status": "alone_ontime", "got_first_takbir": 1},
            )
            assert st == 200 and pray_alone["got_first_takbir"] == 0

            # 6. Checklist log + invalid item_id returns 400 (not 500)
            st, _, _ = req(
                base_url,
                "/api/checklist/log",
                method="POST",
                token=s_token,
                body={
                    "month_number": 4,
                    "day_of_month": 15,
                    "item_id": 3,
                    "completed": 1,
                    "count_value": 100,
                    "description": "Completed 100x Istighfar after Asr",
                },
            )
            assert st == 200
            expect_http_error(
                400,
                base_url,
                "/api/checklist/log",
                method="POST",
                token=s_token,
                body={"month_number": 1, "day_of_month": 1, "item_id": 99999, "completed": 1},
            )

            st, _, _ = req(
                base_url,
                "/api/extras/log",
                method="POST",
                token=s_token,
                body={
                    "fasting_type": "mon_thu",
                    "quran_pages": 4,
                    "journal_note": "Alhamdulillah productive day",
                    "sunnah_12": {"fajr_2": 1, "dhuhr_4": 1, "dhuhr_2": 1},
                    "sadaqah_done": 1,
                    "sadaqah_note": "Helped a neighbor",
                },
            )
            assert st == 200

            # 7. Admin login, backup, optimize, student inspection
            st, _, adm = req(
                base_url,
                "/api/auth/login",
                method="POST",
                body={"contact": "admin@firsttakbir.org", "password": "admin123"},
            )
            assert st == 200 and adm["user"]["role"] == "admin"
            a_token = adm["token"]
            admin_uid = adm["user"]["id"]

            # Admin cannot bypass /api/prayers/log lock either once submitted
            st, _, _ = req(
                base_url,
                "/api/prayers/log",
                method="POST",
                token=a_token,
                body={"day_number": 1, "waqt": "fajr", "prayed_status": "jamaah_takbir"},
            )
            assert st == 200
            expect_http_error(
                403,
                base_url,
                "/api/prayers/log",
                method="POST",
                token=a_token,
                body={"day_number": 1, "waqt": "fajr", "prayed_status": "missed"},
            )
            # Admin cannot demote themselves
            expect_http_error(
                400,
                base_url,
                f"/api/admin/users/{admin_uid}/role",
                method="POST",
                token=a_token,
                body={"role": "student"},
            )

            st, _, ov = req(base_url, "/api/admin/overview", token=a_token)
            assert st == 200 and ov["summary"]["total_students"] >= 2 and len(ov["recent_reasons"]) >= 1
            assert all("require_approval" in b for b in ov["batches"])
            b2_ov = next(b for b in ov["batches"] if b["id"] == batch2_id)
            assert b2_ov["require_approval"] == 0

            st, _, bkp_bytes = req(base_url, "/api/admin/backup", token=a_token)
            assert st == 200 and bkp_bytes.startswith(b"SQLite format 3")
            st, _, bkp_post_bytes = req(base_url, "/api/admin/backup", method="POST", token=a_token, body={})
            assert st == 200 and bkp_post_bytes.startswith(b"SQLite format 3")
            st, _, opt_res = req(base_url, "/api/admin/optimize", method="POST", token=a_token, body={})
            assert st == 200 and opt_res["ok"] is True

            st, _, sts = req(base_url, f"/api/admin/students?batch_id={batch1_id}", token=a_token)
            assert st == 200 and len(sts["students"]) >= 2
            sid = next(s["id"] for s in sts["students"] if s["contact"] == "tariqul@gmail.com")

            st, _, detail = req(base_url, f"/api/admin/students/{sid}", token=a_token)
            assert st == 200 and len(detail["prayers"]) == 3 and len(detail["checklist"]) == 1

            # Admin overrides locked prayer WITHOUT sending dua_after/kalima_tasbih -> MUST preserve 1, 1!
            st, _, ov_res = req(
                base_url,
                f"/api/admin/students/{sid}/prayer",
                method="POST",
                token=a_token,
                body={
                    "day_number": 1,
                    "waqt": "fajr",
                    "prayed_status": "jamaah_late",
                    "prayed_time": "05:22",
                    "description": "Corrected by admin",
                },
            )
            assert st == 200 and ov_res["got_first_takbir"] == 0
            st, _, detail_after = req(base_url, f"/api/admin/students/{sid}", token=a_token)
            fajr_row = next(p for p in detail_after["prayers"] if p["day_number"] == 1 and p["waqt"] == "fajr")
            assert fajr_row["prayed_status"] == "jamaah_late"
            assert fajr_row["dua_after"] == 1 and fajr_row["kalima_tasbih"] == 1

            # 8. Promote scholar & verify RBAC (scholar allowed read/QA, blocked 403 on strict admin mutations)
            st, _, _ = req(
                base_url,
                f"/api/admin/users/{scholar_uid}/role",
                method="POST",
                token=a_token,
                body={"role": "scholar"},
            )
            assert st == 200

            # Scholar allowed read routes
            st, _, _ = req(base_url, "/api/admin/overview", token=scholar_token)
            assert st == 200
            st, _, _ = req(base_url, "/api/admin/students", token=scholar_token)
            assert st == 200
            st, _, _ = req(base_url, f"/api/admin/students/{sid}", token=scholar_token)
            assert st == 200
            st, _, _ = req(base_url, "/api/admin/export", token=scholar_token)
            assert st == 200

            # Scholar blocked (403) from strict admin routes
            expect_http_error(403, base_url, f"/api/admin/users/{sid}/role", method="POST", token=scholar_token, body={"role": "admin"})
            expect_http_error(403, base_url, "/api/admin/backup", token=scholar_token)
            expect_http_error(403, base_url, "/api/admin/backup", method="POST", token=scholar_token, body={})
            expect_http_error(403, base_url, "/api/admin/optimize", method="POST", token=scholar_token, body={})
            expect_http_error(
                403,
                base_url,
                f"/api/admin/students/{sid}/prayer",
                method="POST",
                token=scholar_token,
                body={"day_number": 1, "waqt": "fajr", "prayed_status": "missed"},
            )
            expect_http_error(403, base_url, "/api/admin/batches", method="POST", token=scholar_token, body={"name": "Rogue"})
            expect_http_error(
                403,
                base_url,
                "/api/admin/notices",
                method="POST",
                token=scholar_token,
                body={"title_bn": "x", "body_bn": "y"},
            )
            expect_http_error(
                403,
                base_url,
                "/api/admin/feedback",
                method="POST",
                token=scholar_token,
                body={"student_id": sid, "message": "hi"},
            )
            expect_http_error(
                403,
                base_url,
                "/api/admin/resources",
                method="POST",
                token=scholar_token,
                body={"title_bn": "x"},
            )

            # 9. Resource PDF auth & batch restriction + quiz bulk validation
            pdf_b64 = base64.b64encode(b"%PDF-1.4\n%test\n").decode("ascii")
            st, _, res_b2 = req(
                base_url,
                "/api/admin/resources",
                method="POST",
                token=a_token,
                body={
                    "title_bn": "ব্যাচ ২ পিডিএফ",
                    "resource_type": "pdf",
                    "batch_id": batch2_id,
                    "file_name": "batch2.pdf",
                    "file_base64": pdf_b64,
                },
            )
            assert st == 201
            b2_res_id = res_b2["id"]

            # Unauthenticated download blocked (401)
            expect_http_error(401, base_url, f"/api/resources/{b2_res_id}/download")
            # Batch 1 student blocked from Batch 2 PDF (403)
            expect_http_error(403, base_url, f"/api/resources/{b2_res_id}/download", token=s_token)
            # Batch 2 student can download Batch 2 PDF (200)
            st, _, pdf_dl = req(base_url, f"/api/resources/{b2_res_id}/download", token=b2_token)
            assert st == 200 and pdf_dl.startswith(b"%PDF-1.4")

            # Quiz validation: reject empty questions, invalid correct_index, missing resource_id
            expect_http_error(
                400,
                base_url,
                "/api/admin/quizzes",
                method="POST",
                token=a_token,
                body={"resource_id": b2_res_id, "title_bn": "Empty", "questions": []},
            )
            expect_http_error(
                400,
                base_url,
                "/api/admin/quizzes",
                method="POST",
                token=a_token,
                body={
                    "resource_id": b2_res_id,
                    "title_bn": "Bad Index",
                    "questions": [{"question_bn": "Q?", "options": ["A", "B"], "correct_index": 5}],
                },
            )
            expect_http_error(
                404,
                base_url,
                "/api/admin/quizzes",
                method="POST",
                token=a_token,
                body={
                    "resource_id": 999999,
                    "title_bn": "Missing Res",
                    "questions": [{"question_bn": "Q?", "options": ["A", "B"], "correct_index": 0}],
                },
            )
            expect_http_error(
                400,
                base_url,
                "/api/admin/quizzes",
                method="POST",
                token=a_token,
                body={
                    "resource_id": b2_res_id,
                    "title_bn": "Null Option",
                    "questions": [{"question_bn": "Q?", "options": ["A", None], "correct_index": 0}],
                },
            )
            expect_http_error(
                400,
                base_url,
                "/api/admin/notices",
                method="POST",
                token=a_token,
                body={"batch_id": 0, "title_bn": "Bad Batch", "body_bn": "Body"},
            )

            # Create batch-restricted quiz on b2_res_id -> Batch 1 student gets 403
            st, _, b2_quiz = req(
                base_url,
                "/api/admin/quizzes",
                method="POST",
                token=a_token,
                body={
                    "resource_id": b2_res_id,
                    "title_bn": "ব্যাচ ২ কুইজ",
                    "questions": [{"question_bn": "Q1", "options": ["A", "B"], "correct_index": 0}],
                },
            )
            assert st == 201
            expect_http_error(403, base_url, f"/api/quizzes/{b2_quiz['quiz_id']}", token=s_token)
            expect_http_error(
                403,
                base_url,
                f"/api/quizzes/{b2_quiz['quiz_id']}/submit",
                method="POST",
                token=s_token,
                body={"answers": {}},
            )

            # Create public resource + 30-question quiz
            st, _, res_pub = req(
                base_url,
                "/api/admin/resources",
                method="POST",
                token=a_token,
                body={"title_bn": "ক্লাস শিট ১", "resource_type": "pdf", "content_text": "PDF notes"},
            )
            assert st == 201
            qs_30 = [
                {
                    "question_bn": f"প্রশ্ন {i}",
                    "options": ["A", "B", "C", "D"],
                    "correct_index": 0,
                }
                for i in range(1, 31)
            ]
            st, _, q_created = req(
                base_url,
                "/api/admin/quizzes",
                method="POST",
                token=a_token,
                body={"resource_id": res_pub["id"], "title_bn": "৩০ প্রশ্নের কুইজ", "questions": qs_30},
            )
            assert st == 201 and q_created["added_questions"] == 30

            # Student takes 30-question quiz
            st, _, q_data = req(base_url, f"/api/quizzes/{q_created['quiz_id']}", token=s_token)
            assert st == 200 and len(q_data["questions"]) == 30
            ans = {str(q["id"]): 0 for q in q_data["questions"]}
            st, _, graded = req(
                base_url,
                f"/api/quizzes/{q_created['quiz_id']}/submit",
                method="POST",
                token=s_token,
                body={"answers": ans},
            )
            assert st == 200 and graded["score"] == 30 and graded["total_questions"] == 30

            # 10. Q&A + Scholar verify + delete notice/resource + CSV formula protection
            st, _, qa_new = req(
                base_url,
                "/api/qa",
                method="POST",
                token=s_token,
                body={"title": "তাকবীরে উলা কখন পাওয়া হয়?", "question_text": "রুকুর আগে পেলে কি হবে?"},
            )
            assert st == 201
            st, _, _ = req(
                base_url,
                f"/api/admin/qa/{qa_new['id']}/answer",
                method="POST",
                token=scholar_token,
                body={"answer_text": "ইমামের তাকবীরে তাহরিমার সাথে শুরু করলে পূর্ণ তাকবীরে উলা পাওয়া যায়।", "scholar_verified": True},
            )
            assert st == 200
            st, _, duas_res = req(base_url, "/api/duas")
            assert st == 200 and len(duas_res["duas"]) >= 9
            st, _, q114 = req(base_url, "/quran114.js")
            assert st == 200 and b"QURAN_114_SURAHS" in q114

            st, _, notice_res = req(
                base_url,
                "/api/admin/notices",
                method="POST",
                token=a_token,
                body={"title_bn": "টেস্ট নোটিশ", "body_bn": "বিস্তারিত"},
            )
            assert st == 201
            expect_http_error(403, base_url, f"/api/admin/notices/{notice_res['id']}", method="DELETE", token=scholar_token)
            st, _, _ = req(base_url, f"/api/admin/notices/{notice_res['id']}", method="DELETE", token=a_token)
            assert st == 200
            expect_http_error(403, base_url, f"/api/admin/resources/{b2_res_id}", method="DELETE", token=scholar_token)
            st, _, _ = req(base_url, f"/api/admin/resources/{b2_res_id}", method="DELETE", token=a_token)
            assert st == 200

            st, _, csv_bytes = req(base_url, "/api/admin/export/csv", token=a_token)
            assert st == 200 and b"Tariqul Islam" in csv_bytes
            assert b"'=CMD|'/C calc'!A0" in csv_bytes, "CSV formula injection must be neutralized"

            st, _, _ = req(
                base_url,
                f"/api/admin/qa/{qa_new['id']}",
                method="DELETE",
                token=scholar_token,
            )
            assert st == 200

            # 11. Forgot Password (OTP reset) & Admin Password Reset regression
            expect_http_error(404, base_url, "/api/auth/forgot-password/send-otp", method="POST", body={"contact": "01999999999"})
            st, _, f_otp = req(base_url, "/api/auth/forgot-password/send-otp", method="POST", body={"contact": "tariqul@gmail.com"})
            assert st == 200 and f_otp.get("demo_otp")
            expect_http_error(
                400,
                base_url,
                "/api/auth/forgot-password/reset",
                method="POST",
                body={"contact": "tariqul@gmail.com", "otp_code": "000000", "new_password": "newpass1"},
            )
            st, _, _ = req(
                base_url,
                "/api/auth/forgot-password/reset",
                method="POST",
                body={"contact": "tariqul@gmail.com", "otp_code": f_otp["demo_otp"], "new_password": "newpass1"},
            )
            assert st == 200
            expect_http_error(401, base_url, "/api/me", token=s_token)
            st, _, relogin = req(base_url, "/api/auth/login", method="POST", body={"contact": "tariqul@gmail.com", "password": "newpass1"})
            assert st == 200 and relogin.get("token")
            s_token_2 = relogin["token"]

            expect_http_error(403, base_url, f"/api/admin/users/{sid}/reset-password", method="POST", token=scholar_token, body={"new_password": "admset99"})
            st, _, _ = req(base_url, f"/api/admin/users/{sid}/reset-password", method="POST", token=a_token, body={"new_password": "admset99"})
            assert st == 200
            expect_http_error(401, base_url, "/api/me", token=s_token_2)
            st, _, relogin2 = req(base_url, "/api/auth/login", method="POST", body={"contact": "tariqul@gmail.com", "password": "admset99"})
            assert st == 200 and relogin2.get("token")
            s_token_3 = relogin2["token"]

            # 12. Expanded Duas/Hadiths, Profile Update/Photo/Password, Resource Batch Switch, Student Reset & Delete
            st, _, duas_res = req(base_url, "/api/duas")
            assert st == 200 and len(duas_res.get("duas", [])) >= 12
            st, _, h_res = req(base_url, "/api/hadith-of-the-day")
            assert st == 200 and len(h_res.get("all", [])) >= 8

            tiny_png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
            expect_http_error(400, base_url, "/api/profile", method="POST", token=s_token_3, body={"avatar_url": "javascript:alert(1)"})
            st, _, prof_up = req(
                base_url,
                "/api/profile",
                method="POST",
                token=s_token_3,
                body={"name": "Tariqul Updated", "roll": "B1-999", "avatar_url": tiny_png},
            )
            assert st == 200 and prof_up["user"]["name"] == "Tariqul Updated" and prof_up["user"]["avatar_url"] == tiny_png
            expect_http_error(400, base_url, "/api/profile/password", method="POST", token=s_token_3, body={"current_password": "wrongpw", "new_password": "userpw22"})
            st, _, _ = req(base_url, "/api/profile/password", method="POST", token=s_token_3, body={"current_password": "admset99", "new_password": "userpw22"})
            assert st == 200

            st, _, b3_res = req(
                base_url,
                "/api/admin/resources",
                method="POST",
                token=a_token,
                body={"title_bn": "Salat Guide Batch 3", "resource_type": "hadith", "batch_id": 3, "content_text": "Note"},
            )
            assert st == 201
            st, _, s_res_before = req(base_url, "/api/resources", token=s_token_3)
            assert not any(r["id"] == b3_res["id"] for r in s_res_before["resources"])
            st, _, _ = req(base_url, f"/api/admin/resources/{b3_res['id']}/batch", method="POST", token=a_token, body={"batch_id": "all"})
            assert st == 200
            st, _, s_res_after = req(base_url, "/api/resources", token=s_token_3)
            assert any(r["id"] == b3_res["id"] for r in s_res_after["resources"])
            st, _, _ = req(base_url, f"/api/admin/resources/{b3_res['id']}", method="DELETE", token=a_token)
            assert st == 200

            # 13. Batch Date-Range Summary Matrix, Qur'an Class Attendance Check-In/Out, and Scholar Library Guides
            from datetime import datetime, timezone, timedelta
            today_str = datetime.now(timezone(timedelta(hours=6))).strftime("%Y-%m-%d")
            st, _, bsum = req(
                base_url,
                f"/api/admin/batches/summary?batch_id={batch1_id}&start_date={today_str}&end_date={today_str}",
                token=a_token,
            )
            assert st == 200 and len(bsum["items"]) == 25 and any(s["id"] == sid for s in bsum["students"])
            expect_http_error(
                400,
                base_url,
                f"/api/admin/batches/summary?batch_id={batch1_id}&start_date=2026-12-10&end_date=2026-12-01",
                token=a_token,
            )

            # Auto attendance works with blank code when no session lock is active, then strict lock works when activated
            st, _, att_auto = req(base_url, "/api/attendance/check-in", method="POST", token=s_token_3, body={"access_code": ""})
            assert st == 200 and att_auto["attendance"]["verified_code"] == "AUTO"

            st, _, sess1 = req(
                base_url,
                "/api/admin/attendance/session",
                method="POST",
                token=a_token,
                body={"batch_id": batch1_id, "access_code": "4821"},
            )
            assert st == 201 and sess1["access_code"] == "4821"
            expect_http_error(403, base_url, "/api/attendance/check-in", method="POST", token=s_token_3, body={"access_code": "9999"})
            st, _, att_in = req(base_url, "/api/attendance/check-in", method="POST", token=s_token_3, body={"access_code": "4821"})
            assert st == 200 and att_in["attendance"]["check_in_at"]
            # Admin rotates session code for Check-Out verification
            st, _, sess2 = req(
                base_url,
                "/api/admin/attendance/session",
                method="POST",
                token=a_token,
                body={"batch_id": batch1_id, "access_code": "7799"},
            )
            assert st == 201
            expect_http_error(403, base_url, "/api/attendance/check-out", method="POST", token=s_token_3, body={"access_code": "4821"})
            st, _, att_out = req(base_url, "/api/attendance/check-out", method="POST", token=s_token_3, body={"access_code": "7799"})
            assert st == 200 and att_out["attendance"]["check_out_at"]
            st, _, att_list = req(base_url, f"/api/admin/attendance?batch_id={batch1_id}", token=a_token)
            assert st == 200 and len(att_list["attendance"]) >= 1

            # Strict Classroom Policy: Closed Session, GPS Geofence (50m vs 150m), and Device Lock
            st, _, pol_res = req(
                base_url,
                "/api/admin/attendance/policy",
                method="POST",
                token=a_token,
                body={
                    "batch_id": batch1_id,
                    "require_active_session": True,
                    "require_device_lock": True,
                    "center_lat": 23.8103,
                    "center_lng": 90.4125,
                    "radius_m": 50,
                },
            )
            assert st == 200 and pol_res["policy"]["radius_m"] == 50
            st, _, _ = req(base_url, "/api/admin/attendance/session", method="POST", token=a_token, body={"batch_id": batch1_id, "mode": "close"})
            assert st == 200
            expect_http_error(403, base_url, "/api/attendance/check-in", method="POST", token=s_token_3, body={"access_code": "7799", "device_id": "dev-stu-3", "lat": 23.8103, "lng": 90.4125})

            st, _, sess_timed = req(
                base_url,
                "/api/admin/attendance/session",
                method="POST",
                token=a_token,
                body={"batch_id": batch1_id, "access_code": "5566", "duration_minutes": 10},
            )
            assert st == 201 and sess_timed["expires_at"]
            expect_http_error(403, base_url, "/api/attendance/check-in", method="POST", token=s_token_3, body={"access_code": "5566", "device_id": "dev-stu-3"})
            expect_http_error(403, base_url, "/api/attendance/check-in", method="POST", token=s_token_3, body={"access_code": "5566", "device_id": "dev-stu-3", "lat": 23.81165, "lng": 90.4125})
            st, _, _ = req(base_url, "/api/attendance/check-in", method="POST", token=s_token_3, body={"access_code": "5566", "device_id": "dev-stu-3", "lat": 23.8104, "lng": 90.4125})
            assert st == 200
            st, _, demo_login = req(base_url, "/api/auth/login", method="POST", body={"contact": "01700000001", "password": "123456"})
            assert st == 200
            expect_http_error(403, base_url, "/api/attendance/check-in", method="POST", token=demo_login["token"], body={"access_code": "5566", "device_id": "dev-stu-3", "lat": 23.8104, "lng": 90.4125})
            expect_http_error(403, base_url, "/api/attendance/check-out", method="POST", token=s_token_3, body={"access_code": "5566", "device_id": "dev-other", "lat": 23.8104, "lng": 90.4125})
            st, _, _ = req(base_url, "/api/attendance/check-out", method="POST", token=s_token_3, body={"access_code": "5566", "device_id": "dev-stu-3", "lat": 23.8104, "lng": 90.4125})
            assert st == 200
            st, _, _ = req(base_url, f"/api/admin/students/{sid}/reset-device", method="POST", token=a_token, body={})
            assert st == 200

            st, _, all_res = req(base_url, "/api/resources", token=s_token_3)
            assert st == 200 and any("শায়খ আহমাদুল্লাহ" in r["title_bn"] for r in all_res["resources"])

            # Direct strict-admin user creation (Admin Panel Create User)
            expect_http_error(
                403,
                base_url,
                "/api/admin/users",
                method="POST",
                token=scholar_token,
                body={"name": "Fake Admin", "contact": "fakeadm@gmail.com", "password": "pass12", "role": "admin"},
            )
            st, _, cu_res = req(
                base_url,
                "/api/admin/users",
                method="POST",
                token=a_token,
                body={"name": "Second Admin", "roll": "ADM-02", "contact": "adm2@gmail.com", "password": "adm2pass", "role": "admin"},
            )
            assert st == 201 and cu_res["role"] == "admin"
            st, _, adm2_login = req(base_url, "/api/auth/login", method="POST", body={"contact": "adm2@gmail.com", "password": "adm2pass"})
            assert st == 200 and adm2_login["user"]["role"] == "admin"

            # TTS + Qari/Dua audio validation + clean Duas + admin notices + Zakat live Nisab
            expect_http_error(400, base_url, "/api/tts?q=")
            expect_http_error(400, base_url, "/api/qari-audio?qari=unknown&surah=1&ayah=1")
            expect_http_error(400, base_url, "/api/qari-audio?qari=husary&surah=115&ayah=1")
            expect_http_error(400, base_url, "/api/dua-audio?id=0")
            expect_http_error(400, base_url, "/api/dua-audio?id=301")

            st, _, duas_res = req(base_url, "/api/duas")
            assert st == 200 and len(duas_res["duas"]) >= 12
            assert "فَاغْفِرْ لِيْ" in duas_res["duas"][0]["arabic_text"]
            assert "(৩ বার)" not in duas_res["duas"][1]["arabic_text"]
            assert "أَطْعَمَنِيْ" in duas_res["duas"][3]["arabic_text"]

            # Admin sees batch-specific notices across batches and can delete them
            st, _, b2_notice = req(
                base_url,
                "/api/admin/notices",
                method="POST",
                token=a_token,
                body={"batch_id": batch2_id, "title_bn": "ব্যাচ ২ নোটিশ", "body_bn": "বিস্তারিত"},
            )
            assert st == 201
            st, _, adm_notices = req(base_url, "/api/notices", token=a_token)
            assert st == 200 and any(n["id"] == b2_notice["id"] for n in adm_notices["notices"])
            st, _, _ = req(base_url, f"/api/admin/notices/{b2_notice['id']}", method="DELETE", token=a_token)
            assert st == 200

            st, _, nisab = req(base_url, "/api/zakat/nisab")
            assert st == 200 and nisab["silver_595g_bdt"] > 0 and nisab["gold_87g_bdt"] > 0

            # Syllabus Lock/Unlock/Delete/PDF Protection parity tests
            st, _, stu_syl_init = req(base_url, "/api/syllabus")
            assert st == 200 and len(stu_syl_init["items"]) == 0
            st, _, adm_syl_all = req(base_url, "/api/admin/syllabus", token=a_token)
            assert st == 200 and len(adm_syl_all["items"]) >= 173
            gen_sample = next(it for it in adm_syl_all["items"] if it["division"] == "general")
            expect_http_error(403, base_url, f"/api/syllabus-pdf?path={urllib.parse.quote(gen_sample['pdf_path'])}")
            st, _, adm_pdf_preview = req(base_url, f"/api/syllabus-pdf?path={urllib.parse.quote(gen_sample['pdf_path'])}", token=a_token)
            assert st == 200 and adm_pdf_preview.startswith(b"%PDF-")
            st, _, lock_res = req(base_url, "/api/admin/syllabus/lock", method="POST", token=a_token, body={"id": gen_sample["id"], "is_locked": 0})
            assert st == 200 and lock_res["updated"] == 1
            st, _, stu_syl_one = req(base_url, "/api/syllabus")
            assert st == 200 and len(stu_syl_one["items"]) == 1
            st, _, stu_pdf_ok = req(base_url, f"/api/syllabus-pdf?path={urllib.parse.quote(gen_sample['pdf_path'])}")
            assert st == 200 and stu_pdf_ok.startswith(b"%PDF-")
            st, _, _ = req(base_url, "/api/admin/syllabus/lock", method="POST", token=a_token, body={"id": gen_sample["id"], "is_locked": 1})
            expect_http_error(403, base_url, f"/api/syllabus-pdf?path={urllib.parse.quote(gen_sample['pdf_path'])}")
            # Batch-specific isolation: Batch 1 sees unlocked item, Batch 2 blocked (403)
            st, _, _ = req(base_url, "/api/admin/syllabus/lock", method="POST", token=a_token, body={"id": gen_sample["id"], "batch_id": batch1_id, "is_locked": 0})
            assert st == 200
            st, _, b1_syl = req(base_url, "/api/syllabus", token=s_token_3)
            assert st == 200 and len(b1_syl["items"]) == 1
            st, _, b2_syl = req(base_url, "/api/syllabus", token=b2_token)
            assert st == 200 and len(b2_syl["items"]) == 0
            st, _, b1_pdf = req(base_url, f"/api/syllabus-pdf?path={urllib.parse.quote(gen_sample['pdf_path'])}", token=s_token_3)
            assert st == 200 and b1_pdf.startswith(b"%PDF-")
            expect_http_error(403, base_url, f"/api/syllabus-pdf?path={urllib.parse.quote(gen_sample['pdf_path'])}", token=b2_token)
            req(base_url, "/api/admin/syllabus/lock", method="POST", token=a_token, body={"all": True, "batch_id": 0, "is_locked": 1})

            # Reset-data clears prayers, quizzes, AND class_attendance
            st, _, att_before_reset = req(base_url, "/api/attendance/today", token=s_token_3)
            assert st == 200 and att_before_reset["attendance"] is not None
            st, _, _ = req(base_url, f"/api/admin/students/{sid}/reset-data", method="POST", token=a_token, body={})
            assert st == 200
            st, _, insp_after_reset = req(base_url, f"/api/admin/students/{sid}", token=a_token)
            assert st == 200 and len(insp_after_reset["prayers"]) == 0 and len(insp_after_reset["quiz_attempts"]) == 0
            st, _, att_after_reset = req(base_url, "/api/attendance/today", token=s_token_3)
            assert st == 200 and att_after_reset["attendance"] is None

            expect_http_error(403, base_url, f"/api/admin/students/{sid}", method="DELETE", token=scholar_token)
            st, _, _ = req(base_url, f"/api/admin/students/{sid}", method="DELETE", token=a_token)
            assert st == 200
            expect_http_error(404, base_url, f"/api/admin/students/{sid}", token=a_token)

            print("ALL E2E & REGRESSION TESTS PASSED SUCCESSFULLY!")
        finally:
            server.shutdown()


if __name__ == "__main__":
    main()
